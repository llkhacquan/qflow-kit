use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Row {
    pub kind: String,
    #[serde(default)]
    pub text: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pane_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub session: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub window: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub window_name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub pr: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub active: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub status: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub asked: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub verb: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub agents_only: bool,
    #[serde(default, skip_serializing_if = "is_zero_i64")]
    pub status_since: i64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(default, skip_serializing_if = "is_zero_u32")]
    pub open_q: u32,
    #[serde(default, skip_serializing_if = "is_false")]
    pub asking: bool,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub context_used: u64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub context_tier: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SharedState {
    #[serde(default)]
    pub cursor: String,
    #[serde(default)]
    pub active: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub active_window: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub last_active: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rows: Vec<Row>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pane_rows: Vec<Row>,
    #[serde(default)]
    pub scrolloff: i32,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub unread: HashMap<String, bool>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub done_panes: HashMap<String, i64>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub asked_panes: HashMap<String, i64>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub running_panes: HashMap<String, i64>,
    #[serde(default)]
    pub view_y_offset: i32,
    #[serde(default)]
    pub view_x_offset: i32,
    #[serde(default, skip_serializing_if = "is_false")]
    pub view_pinned: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_sessions: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_panes: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub collapsed_panes: Vec<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub follower_views: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_windows: Option<bool>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub pane_roles: HashMap<String, PaneRole>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub rollup: HashMap<String, Rollup>,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub panes_busy: usize,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub panes_total: usize,
    // drawn by the qdesk mod, never by this client => kept opaque
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub desktop_sessions: Vec<serde_json::Value>,
    #[serde(default)]
    pub ts: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rollup {
    #[serde(default)]
    pub followers: usize,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub asking: usize,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub working: usize,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub waiting: usize,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub idle: usize,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub open: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PaneRole {
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub group: String,
}

pub const ROLE_LEADER: &str = "leader";
pub const ROLE_FOLLOWER: &str = "follower";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum FollowerView {
    #[default]
    Normal,
    Compact,
    Hidden,
}

impl FollowerView {
    pub fn parse(s: &str) -> Self {
        match s {
            "compact" => FollowerView::Compact,
            "hidden" => FollowerView::Hidden,
            _ => FollowerView::Normal,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            FollowerView::Normal => "normal",
            FollowerView::Compact => "compact",
            FollowerView::Hidden => "hidden",
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UsageStats {
    #[serde(default)]
    pub input_tokens: i64,
    #[serde(default)]
    pub output_tokens: i64,
    #[serde(default)]
    pub cache_create: i64,
    #[serde(default)]
    pub cache_read: i64,
    #[serde(default)]
    pub cost_usd: f64,
    #[serde(default)]
    pub sessions: i32,
    // Go's UsageStats.Updated has no json tag, so it serializes as "Updated" (capital U)
    #[serde(default, rename = "Updated")]
    pub updated: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UsagePeriods {
    #[serde(default)]
    pub today: UsageStats,
    #[serde(default)]
    pub last7: UsageStats,
    #[serde(default)]
    pub last30: UsageStats,
    #[serde(default)]
    pub updated: String,
}

/// AuthInfo is the account the local Claude Code is logged in as, resolved by
/// the daemon. Empty `method` means unknown; the footer then skips the row.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AuthInfo {
    #[serde(default)]
    pub method: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub org: String,
    #[serde(default)]
    pub tier: String,
}

/// StateSnapshot is the full state pushed by the daemon on every change.
/// Mirrors Go's `StateSnapshot` which embeds `sharedState` + `Usage` + `Auth`.
/// Go's embedding flattens sharedState fields into the top level.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StateSnapshot {
    #[serde(flatten)]
    pub state: SharedState,
    #[serde(default)]
    pub usage: UsagePeriods,
    #[serde(default)]
    pub auth: AuthInfo,
}

// Row kind constants matching Go's tree.go
pub const KIND_SESSION: &str = "session";
pub const KIND_INTENT: &str = "intent";
pub const KIND_INTENT_CONT: &str = "intent_cont";
pub const KIND_LOCATION: &str = "location";
pub const KIND_GIT: &str = "git";
pub const KIND_ROLLUP: &str = "rollup";
pub const KIND_SPACER: &str = "spacer";
pub const KIND_BORDER_TOP: &str = "border_top";
pub const KIND_BORDER_MID: &str = "border_mid";
pub const KIND_BORDER_BOT: &str = "border_bot";
pub const KIND_PREVIEW: &str = "preview";
/// Client-side only: a collapsed card drawn as one line.
pub const KIND_PILL: &str = "pill";
/// Client-side only: second row of a two-row pixel pill, drawn blank.
pub const KIND_PILL_PAD: &str = "pill_pad";

fn is_false(v: &bool) -> bool {
    !v
}

fn is_zero_i64(v: &i64) -> bool {
    *v == 0
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

fn is_zero_usize(v: &usize) -> bool {
    *v == 0
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn row_deserialize_minimal() {
        let json = r#"{"kind":"intent","text":"  󰧑 fixing auth bug"}"#;
        let row: Row = serde_json::from_str(json).unwrap();
        assert_eq!(row.kind, "intent");
        assert!(row.pane_id.is_empty());
        assert!(!row.active);
        assert_eq!(row.status_since, 0);
        assert_eq!(row.open_q, 0);
    }

    #[test]
    fn row_reads_open_q_from_the_wire() {
        let row: Row = serde_json::from_str(r#"{"kind":"intent","open_q":2}"#).unwrap();
        assert_eq!(row.open_q, 2);
    }

    #[test]
    fn row_deserialize_full() {
        let json = r#"{
            "kind": "intent",
            "text": "  󰧑 fixing auth",
            "pane_id": "%42",
            "session": "main",
            "window": "@3",
            "active": true,
            "status": "running",
            "asked": false,
            "verb": "Crafting",
            "status_since": 1719849600000
        }"#;
        let row: Row = serde_json::from_str(json).unwrap();
        assert_eq!(row.pane_id, "%42");
        assert!(row.active);
        assert_eq!(row.verb, "Crafting");
        assert_eq!(row.status_since, 1719849600000);
    }

    #[test]
    fn shared_state_with_maps() {
        let json = r#"{
            "cursor": "%42",
            "active": "%42",
            "active_window": "@3",
            "rows": [{"kind":"session","text":"main"}],
            "scrolloff": 2,
            "unread": {"%10": true},
            "done_panes": {"%10": 1719849600000},
            "asked_panes": {"%10": 1719849600000},
            "running_panes": {"%42": 1719849500000},
            "ts": 1719849600000
        }"#;
        let s: SharedState = serde_json::from_str(json).unwrap();
        assert_eq!(s.cursor, "%42");
        assert_eq!(s.rows.len(), 1);
        assert_eq!(s.rows[0].kind, "session");
        assert!(s.unread.contains_key("%10"));
        assert_eq!(*s.done_panes.get("%10").unwrap(), 1719849600000);
        assert_eq!(*s.running_panes.get("%42").unwrap(), 1719849500000);
    }

    #[test]
    fn state_snapshot_flattened() {
        let json = r#"{
            "cursor": "%42",
            "active": "%42",
            "rows": [],
            "scrolloff": 0,
            "ts": 1719849600000,
            "usage": {
                "today": {"input_tokens": 1000, "output_tokens": 500, "cost_usd": 0.05, "sessions": 3},
                "last7": {"input_tokens": 5000, "output_tokens": 2000, "cost_usd": 0.25, "sessions": 10},
                "last30": {"input_tokens": 20000, "output_tokens": 8000, "cost_usd": 1.0, "sessions": 30},
                "updated": "2026-07-01T12:00:00Z"
            }
        }"#;
        let snap: StateSnapshot = serde_json::from_str(json).unwrap();
        assert_eq!(snap.state.cursor, "%42");
        assert_eq!(snap.state.ts, 1719849600000);
        assert_eq!(snap.usage.today.input_tokens, 1000);
        assert_eq!(snap.usage.today.sessions, 3);
        assert_eq!(snap.usage.last30.cost_usd, 1.0);
    }

    #[test]
    fn state_snapshot_empty_defaults() {
        let json = r#"{}"#;
        let snap: StateSnapshot = serde_json::from_str(json).unwrap();
        assert!(snap.state.cursor.is_empty());
        assert!(snap.state.rows.is_empty());
        assert_eq!(snap.usage.today.input_tokens, 0);
    }

    #[test]
    fn pane_roles_parse() {
        let j = r#"{"cursor":"","active":"","scrolloff":0,"ts":0,"pane_roles":{"%3":{"role":"leader","group":"qflow"}}}"#;
        let s: SharedState = serde_json::from_str(j).unwrap();
        assert_eq!(
            s.pane_roles.get("%3"),
            Some(&PaneRole {
                role: ROLE_LEADER.into(),
                group: "qflow".into()
            })
        );
    }

    #[test]
    fn group_windows_nullable() {
        let with_null = r#"{"cursor":"","active":"","scrolloff":0,"ts":0}"#;
        let s: SharedState = serde_json::from_str(with_null).unwrap();
        assert!(s.group_windows.is_none());

        let with_true = r#"{"cursor":"","active":"","scrolloff":0,"ts":0,"group_windows":true}"#;
        let s: SharedState = serde_json::from_str(with_true).unwrap();
        assert_eq!(s.group_windows, Some(true));

        let with_false = r#"{"cursor":"","active":"","scrolloff":0,"ts":0,"group_windows":false}"#;
        let s: SharedState = serde_json::from_str(with_false).unwrap();
        assert_eq!(s.group_windows, Some(false));
    }
}
