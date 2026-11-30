use serde::{Deserialize, Serialize};

pub const PROTO_VERSION: i32 = 12;

pub const MSG_HELLO: &str = "hello";
pub const MSG_INTENT: &str = "intent";
pub const MSG_BYE: &str = "bye";
pub const MSG_WELCOME: &str = "welcome";
pub const MSG_SNAPSHOT: &str = "snapshot";

pub const ACTION_CURSOR: &str = "cursor";
pub const ACTION_SCROLL: &str = "scroll";
// Wire vocabulary the daemon accepts but this client never sends: clearing a
// done marker is the daemon's call (it deliberately keeps the marker on focus),
// and reload is done by `qflow reload` respawning the pane.
#[allow(dead_code)]
pub const ACTION_CLEAR_DONE: &str = "clear_done";
#[allow(dead_code)]
pub const ACTION_RELOAD: &str = "reload";
pub const ACTION_TOGGLE_HIDDEN: &str = "toggle_hidden";
pub const ACTION_TOGGLE_HIDDEN_PANE: &str = "toggle_hidden_pane";
pub const ACTION_CLEAR_HIDDEN_PANES: &str = "clear_hidden_panes";
pub const ACTION_TOGGLE_COLLAPSED_PANE: &str = "toggle_collapsed_pane";
pub const ACTION_TOGGLE_GROUP_WINDOWS: &str = "toggle_group_windows";
pub const ACTION_SET_FOLLOWER_VIEW: &str = "set_follower_view";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Envelope {
    pub t: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub d: Option<Box<serde_json::value::RawValue>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HelloMsg {
    pub proto: i32,
    pub pid: i32,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pane_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub window_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WelcomeMsg {
    pub proto: i32,
    pub ok: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct IntentMsg {
    pub action: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pane_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub session: String,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub y_offset: i32,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub x_offset: i32,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub group: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub value: String,
}

fn is_zero(v: &i32) -> bool {
    *v == 0
}

fn is_false(v: &bool) -> bool {
    !v
}

impl Envelope {
    pub fn new<T: Serialize>(t: &str, payload: &T) -> serde_json::Result<Self> {
        let raw = serde_json::to_string(payload)?;
        Ok(Envelope {
            t: t.to_string(),
            d: Some(serde_json::value::RawValue::from_string(raw)?),
        })
    }

    pub fn empty(t: &str) -> Self {
        Envelope {
            t: t.to_string(),
            d: None,
        }
    }

    pub fn decode_payload<T: for<'de> Deserialize<'de>>(&self) -> serde_json::Result<T> {
        match &self.d {
            Some(raw) => serde_json::from_str(raw.get()),
            None => serde_json::from_str("null"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_round_trip_hello() {
        let hello = HelloMsg {
            proto: PROTO_VERSION,
            pid: 12345,
            pane_id: "%42".to_string(),
            window_id: "@3".to_string(),
        };
        let env = Envelope::new(MSG_HELLO, &hello).unwrap();
        assert_eq!(env.t, "hello");

        let json = serde_json::to_string(&env).unwrap();
        let parsed: Envelope = serde_json::from_str(&json).unwrap();
        let decoded: HelloMsg = parsed.decode_payload().unwrap();
        assert_eq!(decoded.proto, PROTO_VERSION);
        assert_eq!(decoded.pid, 12345);
        assert_eq!(decoded.pane_id, "%42");
    }

    #[test]
    fn envelope_round_trip_intent() {
        let intent = IntentMsg {
            action: ACTION_CURSOR.to_string(),
            pane_id: "%10".to_string(),
            session: String::new(),
            y_offset: 0,
            x_offset: 0,
            pinned: false,
            ..Default::default()
        };
        let env = Envelope::new(MSG_INTENT, &intent).unwrap();
        let json = serde_json::to_string(&env).unwrap();
        assert!(!json.contains("session"));
        assert!(!json.contains("y_offset"));
        assert!(!json.contains("x_offset"));
        assert!(!json.contains("pinned"));

        let parsed: Envelope = serde_json::from_str(&json).unwrap();
        let decoded: IntentMsg = parsed.decode_payload().unwrap();
        assert_eq!(decoded.action, "cursor");
        assert_eq!(decoded.pane_id, "%10");
    }

    #[test]
    fn envelope_welcome_deserialize() {
        let json = r#"{"t":"welcome","d":{"proto":3,"ok":true}}"#;
        let env: Envelope = serde_json::from_str(json).unwrap();
        assert_eq!(env.t, "welcome");
        let welcome: WelcomeMsg = env.decode_payload().unwrap();
        assert_eq!(welcome.proto, 3);
        assert!(welcome.ok);
    }

    #[test]
    fn intent_omits_zero_fields() {
        let intent = IntentMsg {
            action: ACTION_SCROLL.to_string(),
            pane_id: String::new(),
            session: String::new(),
            y_offset: 5,
            x_offset: 4,
            pinned: true,
            ..Default::default()
        };
        let json = serde_json::to_string(&intent).unwrap();
        assert!(json.contains("y_offset"));
        assert!(json.contains("x_offset"));
        assert!(json.contains("pinned"));
        assert!(!json.contains("pane_id"));
        assert!(!json.contains("session"));
        assert!(!json.contains("group"));
        assert!(!json.contains("value"));
    }

    // literals mirrored in sidebar-go TestFollowerViewWireMatchesRustClient
    #[test]
    fn follower_view_wire_fields() {
        let intent = IntentMsg {
            action: ACTION_SET_FOLLOWER_VIEW.to_string(),
            group: "g".to_string(),
            value: "hidden".to_string(),
            ..Default::default()
        };
        assert_eq!(
            serde_json::to_string(&intent).unwrap(),
            r#"{"action":"set_follower_view","group":"g","value":"hidden"}"#
        );

        let mut state = crate::state::SharedState::default();
        state.follower_views.insert("g".into(), "hidden".into());
        let json = serde_json::to_string(&state).unwrap();
        assert!(
            json.contains(r#""follower_views":{"g":"hidden"}"#),
            "{json}"
        );
    }
}
