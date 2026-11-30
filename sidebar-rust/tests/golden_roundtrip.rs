use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use sidebar_rust::protocol::{Envelope, WelcomeMsg};
use sidebar_rust::state::StateSnapshot;

// Golden files are written by the Go types (sidebar-go/schema_golden_test.go).
fn assert_roundtrip<T: DeserializeOwned + Serialize>(name: &str, json: &str) -> T {
    let input: Value = serde_json::from_str(json).unwrap();
    let typed: T = serde_json::from_str(json)
        .unwrap_or_else(|e| panic!("{name}: Rust types reject the Go golden: {e}"));
    let output = serde_json::to_value(&typed).unwrap();
    assert_eq!(
        output, input,
        "{name}: Go and Rust types differ (field added, renamed or dropped on one side)"
    );
    typed
}

#[test]
fn golden_snapshot_roundtrips() {
    assert_roundtrip::<StateSnapshot>(
        "snapshot.json",
        include_str!("../../schema/testdata/snapshot.json"),
    );
}

#[test]
fn golden_welcome_roundtrips() {
    let json = include_str!("../../schema/testdata/welcome.json");
    let env: Envelope = assert_roundtrip("welcome.json", json);
    let payload: Value = serde_json::from_str(env.d.as_ref().unwrap().get()).unwrap();
    assert_roundtrip::<WelcomeMsg>("welcome.json d", &payload.to_string());
}
