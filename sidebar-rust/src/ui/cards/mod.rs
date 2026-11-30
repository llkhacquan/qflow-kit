use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use ratatui::style::Style;

use crate::state::{Row, StateSnapshot};
use crate::ui::styles::Theme;
use crate::ui::tuner::StyleParams;

// Submodules
pub(crate) mod body;
mod border;
mod layout;
mod pixel;
pub mod spine;
mod widget;

// Public re-exports of commonly used items
pub use layout::ensure_cursor_visible;
pub use pixel::{PixelFrame, ShownCards, request as request_pixel};

pub struct RenderState {
    pub active_pane_id: String,
    pub cursor_pane_id: String,
    pub last_active_pane_id: String,
    pub now_millis: i64,
    pub spin_frame: usize,

    // Derived sets
    pub working: HashSet<String>,
    pub waiting: HashSet<String>,
    pub agents_only: HashSet<String>,
    pub done: HashSet<String>,
    pub asking: HashSet<String>,
    pub status_since: HashMap<String, i64>,
    pub verbs: HashMap<String, String>,
    pub card_range: HashMap<String, (usize, usize)>, // pane_id -> (top_idx, bot_idx)
    pub search_matches: HashSet<usize>,
    pub style_params: StyleParams,
    pub spine: spine::Spine,
    pub rollup: HashMap<String, spine::Rollup>,
    pub open_q: HashMap<String, u32>,
    pub hidden_followers: HashMap<String, Vec<String>>,
}

impl RenderState {
    #[cfg(test)]
    pub fn from_snapshot(
        snap: &StateSnapshot,
        spin_frame: usize,
        style_params: StyleParams,
    ) -> Self {
        Self::from_view(snap, &snap.state.rows, spin_frame, style_params)
    }

    // status from all_rows, not the drawn rows => a folded follower still feeds its leader's dots
    pub fn from_view(
        snap: &StateSnapshot,
        all_rows: &[Row],
        spin_frame: usize,
        style_params: StyleParams,
    ) -> Self {
        let rows = &snap.state.rows;
        let now_millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        let mut working = HashSet::new();
        let mut waiting = HashSet::new();
        let mut agents_only = HashSet::new();
        let mut done = HashSet::new();
        let mut asking = HashSet::new();
        let mut status_since = HashMap::new();
        let mut verbs = HashMap::new();
        let mut open_q = HashMap::new();

        for row in all_rows {
            if row.pane_id.is_empty() {
                continue;
            }
            match row.status.as_str() {
                "running" => {
                    working.insert(row.pane_id.clone());
                }
                "waiting" => {
                    waiting.insert(row.pane_id.clone());
                }
                "done" => {
                    done.insert(row.pane_id.clone());
                }
                _ => {}
            }
            if row.asking {
                asking.insert(row.pane_id.clone());
            }
            if row.agents_only {
                agents_only.insert(row.pane_id.clone());
            }
            if row.open_q != 0 {
                open_q.entry(row.pane_id.clone()).or_insert(row.open_q);
            }
            if row.status_since != 0 {
                status_since
                    .entry(row.pane_id.clone())
                    .or_insert(row.status_since);
            }
            if !row.verb.is_empty() {
                verbs
                    .entry(row.pane_id.clone())
                    .or_insert_with(|| row.verb.clone());
            }
        }

        let card_range = layout::compute_card_ranges(rows);
        let spine = spine::Spine::build(rows, &card_range, &snap.state.pane_roles);

        RenderState {
            active_pane_id: snap.state.active.clone(),
            cursor_pane_id: snap.state.cursor.clone(),
            last_active_pane_id: snap.state.last_active.clone(),
            now_millis,
            spin_frame,
            working,
            waiting,
            agents_only,
            done,
            asking,
            status_since,
            verbs,
            card_range,
            search_matches: HashSet::new(),
            style_params,
            spine,
            rollup: snap.state.rollup.clone(),
            open_q,
            hidden_followers: HashMap::new(),
        }
    }

    pub fn lone_open(&self, pane: &str) -> u32 {
        if self.rollup.contains_key(pane) {
            return 0;
        }
        self.open_q.get(pane).copied().unwrap_or(0)
    }

    pub fn is_asking(&self, pane: &str) -> bool {
        self.asking.contains(pane)
    }

    pub fn badge_of(&self, pane: &str) -> Option<(char, String)> {
        let (glyph, word) = self.spine.badge_of(pane)?;
        Some(match self.hidden_followers.get(pane) {
            Some(f) => (glyph, format!("{word} {}{}", spine::TREE.folded, f.len())),
            None => (glyph, word.to_string()),
        })
    }

    pub fn session_style(&self) -> Style {
        Style::default().add_modifier(self.style_params.title_style.modifier())
    }

    pub(super) fn spin_glyph(&self) -> char {
        self.style_params.spinner_frame(self.spin_frame)
    }
}

pub struct SidebarWidget<'a> {
    pub snapshot: &'a StateSnapshot,
    pub theme: &'a Theme,
    pub render_state: &'a RenderState,
    pub viewport_offset: usize,
    pub footer_text: &'a str,
    pub pixel: Option<&'a PixelFrame>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{
        KIND_BORDER_BOT, KIND_BORDER_MID, KIND_BORDER_TOP, KIND_INTENT, KIND_LOCATION,
    };
    use crate::state::{Row, SharedState};

    fn make_test_snapshot() -> StateSnapshot {
        StateSnapshot {
            state: SharedState {
                cursor: "%1".to_string(),
                active: "%1".to_string(),
                active_window: "@1".to_string(),
                rows: vec![
                    Row {
                        kind: KIND_BORDER_TOP.to_string(),
                        text: " test ".to_string(),
                        ..Default::default()
                    },
                    Row {
                        kind: KIND_INTENT.to_string(),
                        text: "  \u{10E9D1} doing work".to_string(),
                        pane_id: "%1".to_string(),
                        session: "main".to_string(),
                        window: "@1".to_string(),
                        status: "running".to_string(),
                        verb: "Crafting\u{2026}".to_string(),
                        ..Default::default()
                    },
                    Row {
                        kind: KIND_LOCATION.to_string(),
                        text: "  main:dev".to_string(),
                        pane_id: "%1".to_string(),
                        session: "main".to_string(),
                        window: "@1".to_string(),
                        ..Default::default()
                    },
                    Row {
                        kind: KIND_BORDER_BOT.to_string(),
                        text: "".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            ..Default::default()
        }
    }

    #[test]
    fn rollup_and_asking_come_from_the_daemon() {
        let row = |pane: &str, status: &str, asking: bool| Row {
            kind: KIND_INTENT.to_string(),
            pane_id: pane.to_string(),
            status: status.to_string(),
            asking,
            ..Default::default()
        };
        let mut snap = StateSnapshot::default();
        snap.state.rows = vec![
            row("%1", "", false),
            row("%2", "done", true),
            row("%3", "done", false),
        ];
        snap.state.rollup.insert(
            "%1".into(),
            crate::state::Rollup {
                followers: 2,
                asking: 1,
                idle: 1,
                open: 2,
                ..Default::default()
            },
        );
        let rs = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        assert!(
            rs.is_asking("%2"),
            "a done row the daemon marks asking draws as asking"
        );
        assert!(!rs.is_asking("%3"));
        assert_eq!(rs.rollup["%1"].asking, 1);
        let theme = Theme::new();
        let (spans, _) = body::rollup_spans("%1", 80, &rs, &theme, Style::default());
        let open = spans.last().unwrap();
        assert_eq!(open.content, " 2 open");
        assert_eq!(open.style.fg, Some(theme.blue));
    }

    #[test]
    fn render_state_builds_working_set() {
        let snap = make_test_snapshot();
        let rs = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        assert!(rs.working.contains("%1"));
        assert!(!rs.done.contains("%1"));
        assert_eq!(rs.active_pane_id, "%1");
    }

    #[test]
    fn card_ranges_computed() {
        let snap = make_test_snapshot();
        let rs = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        let range = rs.card_range.get("%1");
        assert!(range.is_some());
        let &(top, bot) = range.unwrap();
        assert_eq!(top, 0);
        assert_eq!(bot, 3);
    }

    #[test]
    fn card_ranges_grouped_window_border_mid() {
        // Two same-window cards share a border_mid separator (no pane_id on it).
        let rows = vec![
            Row {
                kind: KIND_BORDER_TOP.to_string(),
                ..Default::default()
            },
            Row {
                kind: KIND_INTENT.to_string(),
                pane_id: "%1".to_string(),
                ..Default::default()
            },
            Row {
                kind: KIND_BORDER_MID.to_string(),
                ..Default::default()
            },
            Row {
                kind: KIND_INTENT.to_string(),
                pane_id: "%2".to_string(),
                ..Default::default()
            },
            Row {
                kind: KIND_BORDER_BOT.to_string(),
                ..Default::default()
            },
        ];
        let ranges = layout::compute_card_ranges(&rows);
        // Above pane closes at the mid; below pane opens at the mid.
        assert_eq!(ranges.get("%1"), Some(&(0, 2)));
        assert_eq!(ranges.get("%2"), Some(&(2, 4)));
    }

    #[test]
    fn border_mid_resolves_to_below_card_stably() {
        // MID separator index equals bot(above) and top(below); it carries the
        // lower card's label so it must resolve to the below pane every frame.
        // card_range is rebuilt (new HashMap seed) each from_snapshot, so loop
        // to catch iteration-order flapping.
        let snap = StateSnapshot {
            state: SharedState {
                active_window: "@1".to_string(),
                rows: vec![
                    Row {
                        kind: KIND_BORDER_TOP.to_string(),
                        ..Default::default()
                    },
                    Row {
                        kind: KIND_INTENT.to_string(),
                        pane_id: "%1".to_string(),
                        window: "@1".to_string(),
                        ..Default::default()
                    },
                    Row {
                        kind: KIND_BORDER_MID.to_string(),
                        ..Default::default()
                    },
                    Row {
                        kind: KIND_INTENT.to_string(),
                        pane_id: "%2".to_string(),
                        window: "@1".to_string(),
                        ..Default::default()
                    },
                    Row {
                        kind: KIND_BORDER_BOT.to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            ..Default::default()
        };
        let mid = Row {
            kind: KIND_BORDER_MID.to_string(),
            ..Default::default()
        };
        for _ in 0..50 {
            let rs = RenderState::from_snapshot(&snap, 0, StyleParams::default());
            assert_eq!(border::border_row_pane_id_from_state(&mid, 2, &rs), "%2");
        }
    }

    #[test]
    fn collapsed_header_caps_right_corner_flat() {
        // A collapsed one-liner (tagged top border) has no box below, so it must
        // end in the flat cap ╴ rather than a dangling ╮ corner.
        let row = Row {
            kind: KIND_BORDER_TOP.to_string(),
            text: " writing tests ".to_string(),
            pane_id: "%2".to_string(),
            ..Default::default()
        };
        let snap = StateSnapshot {
            state: SharedState {
                rows: vec![row.clone()],
                ..Default::default()
            },
            ..Default::default()
        };
        let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        let theme = Theme::new();
        let line = border::render_border_row(&row, 0, 30, &st, &theme);
        let text: String = line.spans.iter().map(|s| s.content.as_ref()).collect();
        assert_eq!(text.chars().last(), Some('\u{2574}')); // ╴ flat cap
        assert!(!text.contains('\u{256E}')); // no dangling ╮
    }

    #[test]
    fn find_cursor_row_prefers_intent() {
        let snap = make_test_snapshot();
        let idx = layout::find_cursor_row_index(&snap.state.rows, "%1");
        assert_eq!(idx, Some(1)); // intent row, not location
    }

    #[test]
    fn ensure_cursor_visible_scrolls_down() {
        let rows: Vec<Row> = (0..20)
            .map(|i| Row {
                kind: KIND_INTENT.to_string(),
                pane_id: format!("%{i}"),
                ..Default::default()
            })
            .collect();
        let mut offset = 0;
        ensure_cursor_visible(&mut offset, &rows, "%15", 10, false, 0);
        assert!(offset > 0);
        assert!(offset + 10 > 15);
    }
}
