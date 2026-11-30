use sidebar_rust::protocol::{Envelope, PROTO_VERSION, WelcomeMsg};
use sidebar_rust::state::StateSnapshot;

#[test]
fn deserialize_real_snapshot() {
    let json = include_str!("fixtures/snapshot_real.json");
    let snap: StateSnapshot =
        serde_json::from_str(json).expect("failed to deserialize real snapshot fixture");

    assert!(!snap.state.cursor.is_empty(), "cursor should be set");
    assert!(!snap.state.active.is_empty(), "active should be set");
    assert!(!snap.state.rows.is_empty(), "rows should not be empty");
    assert!(snap.state.ts > 0, "timestamp should be positive");

    // Verify rows have expected kinds
    let kinds: Vec<&str> = snap.state.rows.iter().map(|r| r.kind.as_str()).collect();
    assert!(kinds.contains(&"border_top"), "should have border_top rows");
    assert!(kinds.contains(&"intent"), "should have intent rows");
    assert!(kinds.contains(&"border_bot"), "should have border_bot rows");

    // Verify usage is populated
    assert!(
        snap.usage.today.input_tokens > 0,
        "today input_tokens should be positive"
    );
    assert!(
        snap.usage.today.cost_usd > 0.0,
        "today cost should be positive"
    );
    assert!(
        snap.usage.today.sessions > 0,
        "today sessions should be positive"
    );
    assert!(
        snap.usage.last7.cost_usd >= snap.usage.today.cost_usd,
        "7d cost >= today"
    );
    assert!(
        snap.usage.last30.cost_usd >= snap.usage.last7.cost_usd,
        "30d cost >= 7d"
    );
}

#[test]
fn deserialize_real_welcome_envelope() {
    let json = include_str!("fixtures/welcome.json");
    let env: Envelope = serde_json::from_str(json).expect("failed to deserialize welcome envelope");
    assert_eq!(env.t, "welcome");

    let welcome: WelcomeMsg = env
        .decode_payload()
        .expect("failed to decode welcome payload");
    assert_eq!(welcome.proto, PROTO_VERSION);
    assert!(welcome.ok);
}

#[test]
fn snapshot_rows_have_valid_pane_ids() {
    let json = include_str!("fixtures/snapshot_real.json");
    let snap: StateSnapshot = serde_json::from_str(json).unwrap();

    for row in &snap.state.rows {
        if !row.pane_id.is_empty() {
            assert!(
                row.pane_id.starts_with('%'),
                "pane_id should start with %%: got {}",
                row.pane_id
            );
        }
    }
}

#[test]
fn snapshot_running_panes_have_verb() {
    let json = include_str!("fixtures/snapshot_real.json");
    let snap: StateSnapshot = serde_json::from_str(json).unwrap();

    for row in &snap.state.rows {
        if row.status == "running" && row.kind == "intent" {
            assert!(
                !row.verb.is_empty(),
                "running intent row for {} should have verb",
                row.pane_id
            );
        }
    }
}
