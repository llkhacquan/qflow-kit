use std::collections::{BTreeSet, HashMap, HashSet};

use crate::protocol::IntentMsg;
use crate::state::FollowerView;
use crate::ui::context_menu::ContextMenu;
use crate::ui::menu::WorkspaceItem;
use crate::ui::tuner::TunerState;

pub enum InputResult {
    None,
    Quit,
    Redraw,
    Intent(IntentMsg),
}

pub struct InputState {
    pub cursor_pane_id: String,
    pub cursor_visible: bool,
    pub viewport_offset: usize,
    // Horizontal pan in columns. Cards are wrapped to `content_width()` (pane
    // width + this), so panning right widens the canvas instead of re-wrapping
    // it — the same text slides under the window rather than reflowing to fit.
    pub viewport_x_offset: usize,
    pub viewport_pinned: bool,
    pub viewport_height: usize,
    pub viewport_width: usize,
    pub scrolloff: usize,
    pub pending_g: bool,
    pub menu_open: bool,
    pub focused: bool,
    pub search_active: bool,
    // Matches are NOT stored: they are row indices into a vector that any
    // snapshot, collapse/hide toggle or resize re-wraps. Derive them per use
    // with `matches_for`.
    pub search_query: String,
    pub workspaces: Vec<WorkspaceItem>,
    pub group_windows: bool,
    pub client_is_rust: bool,
    pub tuner_state: TunerState,
    pub prev_status: HashMap<String, String>,
    pub unread_panes: HashSet<String>,
    // BTreeSet, not HashSet: the menu render and the click-to-unhide index both
    // iterate this set, and it's rebuilt from the daemon snapshot every tick — a
    // HashSet's per-instance random order would reshuffle rows each frame and let
    // a click unhide the wrong pane. Sorted order also matches the daemon's.
    pub hidden_panes: BTreeSet<String>,
    // Collapsed panes: same daemon-owned/fleet-synced model as hidden_panes, but
    // the card stays in the view as a one-line header instead of vanishing.
    pub collapsed_panes: BTreeSet<String>,
    pub follower_views: HashMap<String, FollowerView>,
    pub context_menu: Option<ContextMenu>,
    // Rows the card body occupies. Anything at or below it is the search line
    // or the footer, not a card.
    pub body_height: usize,
    pub footer_row: Option<u16>,
    pub config_col_start: usize,
    // Terminals report no double-click; we derive it from the last click's pane+time.
    pub last_click: Option<(String, std::time::Instant)>,
    pub clock: Box<dyn Fn() -> std::time::Instant>,
}

mod actions;
mod handlers;
mod helpers;
pub(crate) use helpers::shared_state_dir;
mod navigation;
mod state;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{Row, SharedState, StateSnapshot};
    use crossterm::event::{KeyModifiers, MouseButton, MouseEvent, MouseEventKind};

    fn make_snap() -> StateSnapshot {
        StateSnapshot {
            state: SharedState {
                cursor: "%1".into(),
                active: "%1".into(),
                rows: vec![
                    Row {
                        kind: "border_top".into(),
                        text: "\u{256D}".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "intent".into(),
                        text: "  fixing auth".into(),
                        pane_id: "%1".into(),
                        session: "main".into(),
                        window: "@1".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "location".into(),
                        text: "  main:dev".into(),
                        pane_id: "%1".into(),
                        session: "main".into(),
                        window: "@1".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "border_bot".into(),
                        text: "\u{2570}".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "border_top".into(),
                        text: "\u{256D}".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "intent".into(),
                        text: "  writing tests".into(),
                        pane_id: "%2".into(),
                        session: "main".into(),
                        window: "@1".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "location".into(),
                        text: "  main:test".into(),
                        pane_id: "%2".into(),
                        session: "main".into(),
                        window: "@1".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "border_bot".into(),
                        text: "\u{2570}".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "border_top".into(),
                        text: "\u{256D}".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "intent".into(),
                        text: "  deploying auth".into(),
                        pane_id: "%3".into(),
                        session: "work".into(),
                        window: "@2".into(),
                        ..Default::default()
                    },
                    Row {
                        kind: "border_bot".into(),
                        text: "\u{2570}".into(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            ..Default::default()
        }
    }

    #[test]
    fn cursor_wraps_down() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.cursor_pane_id = "%3".into();
        let results = input.move_cursor(1, &snap.state.rows);
        assert_eq!(input.cursor_pane_id, "%1");
        assert!(input.cursor_visible);
        assert!(results.iter().any(|r| matches!(r, InputResult::Redraw)));
    }

    #[test]
    fn cursor_wraps_up() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.cursor_pane_id = "%1".into();
        let results = input.move_cursor(-1, &snap.state.rows);
        assert_eq!(input.cursor_pane_id, "%3");
        assert!(results.iter().any(|r| matches!(r, InputResult::Redraw)));
    }

    #[test]
    fn cursor_skips_collapsed_cards() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.collapsed_panes.insert("%2".into());
        input.cursor_pane_id = "%1".into();
        input.move_cursor(1, &snap.state.rows);
        assert_eq!(input.cursor_pane_id, "%3");
        input.move_cursor(-1, &snap.state.rows);
        assert_eq!(input.cursor_pane_id, "%1");
    }

    #[test]
    fn cursor_still_moves_when_every_card_is_collapsed() {
        let snap = make_snap();
        let mut input = InputState::new();
        for pid in ["%1", "%2", "%3"] {
            input.collapsed_panes.insert(pid.into());
        }
        input.cursor_pane_id = "%1".into();
        input.move_cursor(1, &snap.state.rows);
        assert_eq!(input.cursor_pane_id, "%2");
    }

    #[test]
    fn gg_jumps_to_top() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.cursor_pane_id = "%3".into();
        input.jump_to_cursor(0, &snap.state.rows);
        assert_eq!(input.cursor_pane_id, "%1");
    }

    #[test]
    fn big_g_jumps_to_bottom() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.cursor_pane_id = "%1".into();
        let pane_rows = helpers::pane_rows_for(&snap.state.rows);
        input.jump_to_cursor(pane_rows.len() - 1, &snap.state.rows);
        assert_eq!(input.cursor_pane_id, "%3");
    }

    #[test]
    fn search_snaps_cursor_to_match() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.cursor_pane_id = "%2".into();
        input.search_query = "auth".into();
        input.snap_cursor_to_match(&snap.state.rows);
        // cursor should snap to a pane with "auth"
        assert!(input.cursor_pane_id == "%1" || input.cursor_pane_id == "%3");
    }

    #[test]
    fn walk_match_survives_rows_shrinking() {
        // Repro: search over the full row set, collapse a card (filtered rows get
        // shorter), then press `n`. Stale indices must not index the new vector.
        let snap = make_snap();
        let mut input = InputState::new();
        input.cursor_pane_id = "%1".into();
        input.search_query = "auth".into();
        let frows = input.filtered_rows(&snap.state);
        input.snap_cursor_to_match(&frows);
        input.toggle_collapse("%1");
        input.toggle_collapse("%2");
        let frows = input.filtered_rows(&snap.state);
        input.walk_match(1, &frows);
        assert_eq!(input.cursor_pane_id, "%3");
    }

    #[test]
    fn matches_track_current_rows_after_collapse() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.search_query = "deploying".into();
        // Uncollapsed: "  deploying auth" is row 9.
        let frows = input.filtered_rows(&snap.state);
        assert_eq!(input.matches_for(&frows), HashSet::from([9]));
        // Collapsing %1 and %2 drops 3 rows each, so the same text is row 3 now.
        input.toggle_collapse("%1");
        input.toggle_collapse("%2");
        let frows = input.filtered_rows(&snap.state);
        assert_eq!(input.matches_for(&frows), HashSet::from([3]));
    }

    // Peers converge on the daemon's viewport through the snapshot; before the
    // fix a client adopted it once and then ignored every peer's scroll.
    #[test]
    fn unfocused_instance_mirrors_daemon_viewport() {
        let mut snap = make_snap();
        snap.state.view_y_offset = 7;
        snap.state.view_x_offset = 12;
        snap.state.view_pinned = true;

        let mut input = InputState::new();
        input.viewport_width = 40;
        input.focused = false;
        input.update_from_snapshot(&snap);
        assert_eq!(input.viewport_offset, 7);
        assert_eq!(input.viewport_x_offset, 12);
        assert!(input.viewport_pinned);
        assert_eq!(input.content_width(), 52);
    }

    // The focused instance owns its viewport: a snapshot echoing an older offset
    // must not fight the wheel.
    #[test]
    fn focused_instance_keeps_its_own_viewport() {
        let mut snap = make_snap();
        snap.state.view_y_offset = 7;
        snap.state.view_x_offset = 12;

        let mut input = InputState::new();
        input.cursor_pane_id = "%1".into();
        input.viewport_offset = 3;
        input.viewport_x_offset = 4;
        input.update_from_snapshot(&snap);
        assert_eq!(input.viewport_offset, 3);
        assert_eq!(input.viewport_x_offset, 4);
    }

    #[test]
    fn pan_clamps_and_emits_full_viewport() {
        let mut input = InputState::new();
        input.viewport_width = 20;
        input.viewport_offset = 5;
        input.viewport_pinned = true;

        let r = input.pan(4);
        assert_eq!(input.viewport_x_offset, 4);
        assert!(r.iter().any(|x| matches!(x, InputResult::Intent(m)
            if m.action == crate::protocol::ACTION_SCROLL
                && m.x_offset == 4
                && m.y_offset == 5
                && m.pinned)));

        // Clamped at max_x_offset, and a no-op pan reports no change.
        input.pan(1000);
        assert_eq!(input.viewport_x_offset, input.max_x_offset());
        let r = input.pan(1);
        assert!(r.iter().all(|x| matches!(x, InputResult::None)));

        let back = -(input.viewport_x_offset as i32);
        input.pan(back);
        assert_eq!(input.viewport_x_offset, 0);
        input.pan(-1);
        assert_eq!(input.viewport_x_offset, 0);
    }

    #[test]
    fn pixel_mode_never_pans() {
        let mut snap = make_snap();
        snap.state.view_x_offset = 4;
        let mut input = InputState::new();
        input.viewport_width = 20;
        input.tuner_state.params.card_mode = crate::ui::tuner::CardMode::Pixel;

        input.update_from_snapshot(&snap);
        assert_eq!(input.viewport_x_offset, 0);

        input.cursor_pane_id = "%1".into();
        input.focused = true;
        input.viewport_x_offset = 4;
        input.update_from_snapshot(&snap);
        assert_eq!(input.viewport_x_offset, 0);

        let r = input.pan(4);
        assert!(r.iter().all(|x| matches!(x, InputResult::None)));
        assert_eq!(input.viewport_x_offset, 0);

        input.tuner_state.params.card_mode = crate::ui::tuner::CardMode::Bordered;
        input.pan(4);
        assert_eq!(input.viewport_x_offset, 4);
        input.tuner_state.params.card_mode = crate::ui::tuner::CardMode::Pixel;
        input.drop_pan_in_pixel_mode();
        assert_eq!(input.viewport_x_offset, 0);
    }

    #[test]
    fn horizontal_wheel_does_not_pan() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.viewport_width = 20;
        input.update_from_snapshot(&snap);
        for kind in [MouseEventKind::ScrollLeft, MouseEventKind::ScrollRight] {
            let mouse = MouseEvent {
                kind,
                column: 3,
                row: 3,
                modifiers: KeyModifiers::NONE,
            };
            let r = input.handle_mouse(&mouse, &snap);
            assert!(r.iter().all(|x| matches!(x, InputResult::None)));
            assert_eq!(input.viewport_x_offset, 0);
        }
    }

    #[test]
    fn workspace_build() {
        let snap = make_snap();
        let mut input = InputState::new();
        input.update_from_snapshot(&snap);
        assert_eq!(input.workspaces.len(), 2);
        assert_eq!(input.workspaces[0].name, "main");
        assert_eq!(input.workspaces[0].count, 2);
        assert_eq!(input.workspaces[1].name, "work");
        assert_eq!(input.workspaces[1].count, 1);
    }

    #[test]
    fn right_click_empty_opens_global_menu() {
        let mut input = InputState::new();
        let mouse = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Right),
            column: 5,
            row: 50,
            modifiers: KeyModifiers::empty(),
        };
        let snap = make_snap();
        input.handle_mouse(&mouse, &snap);
        assert!(!input.menu_open);
        assert!(input.context_menu.is_some());
        assert!(input.context_menu.as_ref().unwrap().global);
        // Second right-click dismisses
        input.handle_mouse(&mouse, &snap);
        assert!(input.context_menu.is_none());
    }

    #[test]
    fn right_click_opens_context_menu() {
        let mut input = InputState::new();
        let snap = make_snap();
        let mouse = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Right),
            column: 5,
            row: 5,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&mouse, &snap);
        assert!(!input.menu_open);
        assert!(input.context_menu.is_some());
        let ctx = input.context_menu.as_ref().unwrap();
        assert_eq!(ctx.pane_id, "%2");
        assert_eq!(ctx.row, 5);
        assert_eq!(ctx.col, 5);
    }

    #[test]
    fn context_menu_hide_click() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.context_menu = Some(ContextMenu::new(5, 2, "%2".into()));
        // Click on the first item (Hide) at row 6 (ctx_row + 1 + 0)
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 4,
            row: 6,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        assert!(input.context_menu.is_none());
        assert!(input.hidden_panes.contains("%2"));
    }

    #[test]
    fn filter_collapsed_keeps_only_tagged_top_border() {
        let snap = make_snap();
        let mut collapsed = BTreeSet::new();
        collapsed.insert("%2".to_string());
        let out = helpers::filter_collapsed_pane_rows(&snap.state.rows, &collapsed);
        // %2's card (border_top, intent, location, border_bot) shrinks to one row.
        let two: Vec<&Row> = out.iter().filter(|r| r.pane_id == "%2").collect();
        assert_eq!(two.len(), 1);
        assert_eq!(two[0].kind, "border_top");
        // Other cards untouched.
        assert!(
            out.iter()
                .any(|r| r.pane_id == "%1" && r.kind == "location")
        );
        assert!(out.iter().any(|r| r.pane_id == "%3" && r.kind == "intent"));
    }

    #[test]
    fn filter_collapsed_header_inherits_card_status() {
        // RenderState is built from the filtered rows, so the kept header must
        // carry the card's status/verb/asked/status_since — otherwise a collapsed
        // card renders dimmed instead of asking/working/done.
        let rows = vec![
            Row {
                kind: "border_top".into(),
                text: "\u{256D}".into(),
                ..Default::default()
            },
            Row {
                kind: "intent".into(),
                text: "  writing tests".into(),
                pane_id: "%2".into(),
                status: "needs-input".into(),
                verb: "Editing\u{2026}".into(),
                asked: true,
                status_since: 12345,
                ..Default::default()
            },
            Row {
                kind: "border_bot".into(),
                text: "\u{2570}".into(),
                ..Default::default()
            },
        ];
        let mut collapsed = BTreeSet::new();
        collapsed.insert("%2".to_string());
        let out = helpers::filter_collapsed_pane_rows(&rows, &collapsed);
        let header: Vec<&Row> = out.iter().filter(|r| r.pane_id == "%2").collect();
        assert_eq!(header.len(), 1);
        let h = header[0];
        assert_eq!(h.kind, "border_top");
        assert_eq!(h.status, "needs-input");
        assert_eq!(h.verb, "Editing\u{2026}");
        assert!(h.asked);
        assert_eq!(h.status_since, 12345);
    }

    #[test]
    fn toggle_collapse_roundtrips_set_and_intent() {
        let mut input = InputState::new();
        let r = input.toggle_collapse("%2");
        assert!(input.collapsed_panes.contains("%2"));
        assert!(r.iter().any(|x| matches!(x, InputResult::Intent(m) if m.action == crate::protocol::ACTION_TOGGLE_COLLAPSED_PANE && m.pane_id == "%2")));
        input.toggle_collapse("%2");
        assert!(!input.collapsed_panes.contains("%2"));
    }

    #[test]
    fn context_menu_collapse_click() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.context_menu = Some(ContextMenu::new(5, 2, "%2".into()));
        // Collapse is the 2nd item (row ctx_row + 1 + 1 = 7).
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 4,
            row: 7,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        assert!(input.context_menu.is_none());
        assert!(input.collapsed_panes.contains("%2"));
    }

    // Near an edge the widget shifts the box; the hit-test must follow it.
    #[test]
    fn context_menu_click_follows_the_clamped_origin() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 34;
        input.viewport_height = 20;
        // Right-click at the bottom-right: menu (20 wide, 8 tall) is drawn at
        // col 14, row 12, so its first item is row 13 - above the click.
        input.context_menu = Some(ContextMenu::new(18, 30, "%2".into()));
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 20,
            row: 13,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        assert!(input.context_menu.is_none());
        assert!(input.hidden_panes.contains("%2"));
    }

    #[test]
    fn context_menu_click_below_the_clamped_box_just_closes() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 34;
        input.viewport_height = 20;
        input.context_menu = Some(ContextMenu::new(18, 30, "%2".into()));
        // Row 19 is the drawn bottom border - used to fire Hide.
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 20,
            row: 19,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        assert!(input.context_menu.is_none());
        assert!(!input.hidden_panes.contains("%2"));
    }

    #[test]
    fn collapse_button_moves_with_the_follower_indent() {
        let mut snap = make_snap();
        for (pane, role) in [("%1", "leader"), ("%2", "follower")] {
            snap.state.pane_roles.insert(
                pane.into(),
                crate::state::PaneRole {
                    role: role.into(),
                    group: "g".into(),
                },
            );
        }
        let click = |column| MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column,
            row: 4,
            modifiers: KeyModifiers::empty(),
        };
        let mut input = InputState::new();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.body_height = 30;
        input.handle_mouse(&click(0), &snap);
        assert!(
            input.collapsed_panes.is_empty(),
            "column 0 is the gutter now"
        );

        let mut input = InputState::new();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.body_height = 30;
        input.handle_mouse(&click(crate::ui::cards::spine::TREE.indent), &snap);
        assert!(input.collapsed_panes.contains("%2"));
    }

    #[test]
    fn collapsed_card_is_a_pill_that_double_click_expands() {
        use crate::state::{KIND_PILL, KIND_PILL_PAD};
        use crate::ui::tuner::CardMode;
        let snap = make_snap();
        let mut input = InputState::new();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.body_height = 30;
        input.toggle_collapse("%2");
        let kinds = |input: &InputState| -> Vec<String> {
            input
                .filtered_rows(&snap.state)
                .iter()
                .filter(|r| r.pane_id == "%2")
                .map(|r| r.kind.clone())
                .collect()
        };
        assert_eq!(kinds(&input), [KIND_PILL]);
        input.tuner_state.params.card_mode = CardMode::Pixel;
        assert_eq!(kinds(&input), [KIND_PILL, KIND_PILL_PAD]);

        input.tuner_state.params.card_mode = CardMode::Bordered;
        let row = input
            .filtered_rows(&snap.state)
            .iter()
            .position(|r| r.kind == KIND_PILL)
            .unwrap() as u16;
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 0,
            row,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        assert!(
            input.collapsed_panes.contains("%2"),
            "a pill has no collapse button"
        );
        input.handle_mouse(&click, &snap);
        assert!(input.collapsed_panes.is_empty(), "double-click expands");
    }

    #[test]
    fn follower_title_wraps_inside_the_indented_card() {
        let mut snap = make_snap();
        for (pane, role) in [("%1", "leader"), ("%2", "follower")] {
            snap.state.pane_roles.insert(
                pane.into(),
                crate::state::PaneRole {
                    role: role.into(),
                    group: "g".into(),
                },
            );
        }
        let title = "  \u{f09d1} aa bb cc dd ee ff gg hh ii jj kk ll mm nn oo pp qq rr ss tt";
        for r in snap.state.rows.iter_mut().filter(|r| r.kind == "intent") {
            r.text = title.into();
        }
        let mut input = InputState::new();
        input.viewport_width = 30;
        let widest = |pane: &str| {
            input
                .filtered_rows(&snap.state)
                .iter()
                .filter(|r| r.pane_id == pane && r.kind.starts_with("intent"))
                .map(|r| crate::ui::text::visible_width(&r.text))
                .max()
                .unwrap()
        };
        let walls = 2;
        let indent = crate::ui::cards::spine::TREE.indent as usize;
        assert!(widest("%1") > 30 - walls - indent);
        assert!(widest("%2") <= 30 - walls - indent);
    }

    #[test]
    fn double_click_on_card_title_toggles_collapse() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.body_height = 30;
        // Row 4 is the second card's top border (the title line).
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 10,
            row: 4,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        assert!(input.collapsed_panes.is_empty());
        input.handle_mouse(&click, &snap);
        assert!(input.collapsed_panes.contains("%2"));
        input.handle_mouse(&click, &snap);
        input.handle_mouse(&click, &snap);
        assert!(!input.collapsed_panes.contains("%2"));
    }

    #[test]
    fn double_click_emits_the_collapse_intent() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.body_height = 30;
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 10,
            row: 4,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        let r = input.handle_mouse(&click, &snap);
        assert!(r.iter().any(|x| matches!(x, InputResult::Intent(m)
            if m.action == crate::protocol::ACTION_TOGGLE_COLLAPSED_PANE && m.pane_id == "%2")));
    }

    #[test]
    fn second_click_on_another_card_is_not_a_double_click() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.body_height = 30;
        for row in [4, 0] {
            let click = MouseEvent {
                kind: MouseEventKind::Down(MouseButton::Left),
                column: 10,
                row,
                modifiers: KeyModifiers::empty(),
            };
            input.handle_mouse(&click, &snap);
        }
        assert!(input.collapsed_panes.is_empty());
    }

    // Scrolling between the two clicks puts a different card under the same row.
    #[test]
    fn scrolling_between_clicks_breaks_the_double_click() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.body_height = 30;
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 10,
            row: 4,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        input.viewport_offset = 4;
        input.handle_mouse(&click, &snap);
        assert!(input.collapsed_panes.is_empty());
    }

    #[test]
    fn second_click_after_the_window_is_not_a_double_click() {
        use std::cell::Cell;
        use std::rc::Rc;
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.body_height = 30;
        let t0 = std::time::Instant::now();
        let now = Rc::new(Cell::new(t0));
        let shared = Rc::clone(&now);
        input.clock = Box::new(move || shared.get());
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 10,
            row: 4,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&click, &snap);
        now.set(t0 + std::time::Duration::from_millis(401));
        input.handle_mouse(&click, &snap);
        assert!(input.collapsed_panes.is_empty());
        now.set(t0 + std::time::Duration::from_millis(801));
        input.handle_mouse(&click, &snap);
        assert!(
            input.collapsed_panes.contains("%2"),
            "400 ms after the last click is a double click"
        );
    }

    #[test]
    fn z_toggles_collapse_of_the_cursor_card() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.cursor_pane_id = "%2".into();
        let key = crossterm::event::Event::Key(crossterm::event::KeyEvent::new(
            crossterm::event::KeyCode::Char('z'),
            KeyModifiers::empty(),
        ));
        input.handle_event(&key, &snap);
        assert!(input.collapsed_panes.contains("%2"));
        input.handle_event(&key, &snap);
        assert!(!input.collapsed_panes.contains("%2"));
    }

    fn grouped_rows() -> Vec<Row> {
        vec![
            Row {
                kind: "border_top".into(),
                text: " ~/a ".into(),
                ..Default::default()
            },
            Row {
                kind: "intent".into(),
                pane_id: "%1".into(),
                window: "@1".into(),
                ..Default::default()
            },
            Row {
                kind: "border_mid".into(),
                text: " ~/b ".into(),
                ..Default::default()
            },
            Row {
                kind: "intent".into(),
                pane_id: "%2".into(),
                window: "@1".into(),
                ..Default::default()
            },
            Row {
                kind: "border_bot".into(),
                ..Default::default()
            },
        ]
    }

    #[test]
    fn collapsing_a_grouped_card_leaves_its_neighbours_alone() {
        let rows = grouped_rows();
        let mut collapsed = BTreeSet::new();
        collapsed.insert("%1".to_string());
        let out = helpers::filter_collapsed_pane_rows(&rows, &collapsed);
        let kinds: Vec<&str> = out.iter().map(|r| r.kind.as_str()).collect();
        assert_eq!(kinds, ["border_top", "border_mid", "intent", "border_bot"]);
        assert_eq!(out[0].pane_id, "%1");
        assert_eq!(out[2].pane_id, "%2");
    }

    // The group's closing border belongs to the last card; collapsing that card
    // must not leave the group's box open.
    #[test]
    fn collapsing_the_last_grouped_card_keeps_the_closing_border() {
        let rows = grouped_rows();
        let mut collapsed = BTreeSet::new();
        collapsed.insert("%2".to_string());
        let out = helpers::filter_collapsed_pane_rows(&rows, &collapsed);
        let kinds: Vec<&str> = out.iter().map(|r| r.kind.as_str()).collect();
        assert_eq!(kinds, ["border_top", "intent", "border_mid", "border_bot"]);
        assert_eq!(out[2].pane_id, "%2");
    }

    #[test]
    fn hiding_the_first_grouped_card_promotes_the_next_border_to_a_top() {
        let rows = grouped_rows();
        let mut hidden = BTreeSet::new();
        hidden.insert("%1".to_string());
        let out = helpers::filter_hidden_pane_rows(&rows, &hidden);
        let kinds: Vec<&str> = out.iter().map(|r| r.kind.as_str()).collect();
        assert_eq!(kinds, ["border_top", "intent", "border_bot"]);
        assert_eq!(out[1].pane_id, "%2");
    }

    #[test]
    fn hiding_the_last_grouped_card_keeps_the_closing_border() {
        let rows = grouped_rows();
        let mut hidden = BTreeSet::new();
        hidden.insert("%2".to_string());
        let out = helpers::filter_hidden_pane_rows(&rows, &hidden);
        let kinds: Vec<&str> = out.iter().map(|r| r.kind.as_str()).collect();
        assert_eq!(kinds, ["border_top", "intent", "border_bot"]);
        assert_eq!(out[1].pane_id, "%1");
    }

    #[test]
    fn hiding_a_whole_group_leaves_no_stray_border() {
        let rows = grouped_rows();
        let mut hidden = BTreeSet::new();
        hidden.insert("%1".to_string());
        hidden.insert("%2".to_string());
        assert!(helpers::filter_hidden_pane_rows(&rows, &hidden).is_empty());
    }

    #[test]
    fn collapsing_an_ungrouped_card_keeps_one_header_line() {
        let snap = make_snap();
        let mut collapsed = BTreeSet::new();
        collapsed.insert("%2".to_string());
        let out = helpers::filter_collapsed_pane_rows(&snap.state.rows, &collapsed);
        let card2: Vec<&str> = out
            .iter()
            .filter(|r| r.pane_id == "%2")
            .map(|r| r.kind.as_str())
            .collect();
        assert_eq!(card2, ["border_top"]);
    }

    #[test]
    fn grouped_card_title_click_targets_the_card_below_it() {
        let mut input = InputState::new();
        let rows = grouped_rows();
        assert_eq!(input.resolve_title_click_pane(2, &rows), "%2");
        input.viewport_offset = 0;
        assert_eq!(input.resolve_title_click_pane(0, &rows), "%1");
    }

    #[test]
    fn click_below_the_body_hits_no_pane() {
        let mut input = InputState::new();
        let snap = make_snap();
        input.viewport_width = 40;
        input.viewport_height = 12;
        input.body_height = 10;
        input.cursor_pane_id = "%1".into();
        // Footer row with the config button off to the right: the click is not
        // on the button, and must not select the card one row below the body.
        input.footer_row = Some(11);
        input.config_col_start = 30;
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 2,
            row: 11,
            modifiers: KeyModifiers::empty(),
        };
        let r = input.handle_mouse(&click, &snap);
        assert!(r.iter().all(|x| matches!(x, InputResult::None)));
        assert_eq!(input.cursor_pane_id, "%1");
    }

    #[test]
    fn click_on_the_rollup_row_resolves_to_the_leader() {
        use crate::ui::tuner::CardMode;
        let mut snap = make_snap();
        let at = snap
            .state
            .rows
            .iter()
            .position(|r| r.kind == "border_bot")
            .unwrap();
        snap.state.rows.insert(
            at,
            Row {
                kind: crate::state::KIND_ROLLUP.into(),
                pane_id: "%1".into(),
                ..Default::default()
            },
        );
        for mode in [CardMode::Bordered, CardMode::Pixel] {
            let mut input = InputState::new();
            input.tuner_state.params.card_mode = mode;
            let got = input.resolve_click_pane(at as u16, &snap.state.rows);
            assert_eq!(got, "%1", "{mode:?}");
        }
    }

    #[test]
    fn pane_rows_dedup() {
        let snap = make_snap();
        let pr = helpers::pane_rows_for(&snap.state.rows);
        assert_eq!(pr.len(), 3);
        assert_eq!(pr[0].pane_id, "%1");
        assert_eq!(pr[1].pane_id, "%2");
        assert_eq!(pr[2].pane_id, "%3");
    }

    #[test]
    fn resolve_border_to_pane() {
        let snap = make_snap();
        // border_top at idx 0 should resolve to %1
        assert_eq!(helpers::resolve_border_pane_id(0, &snap.state.rows), "%1");
        // border_bot at idx 3 should resolve to %1
        assert_eq!(helpers::resolve_border_pane_id(3, &snap.state.rows), "%1");
    }

    fn lead_follow_snap(views: &[(&str, &str)]) -> StateSnapshot {
        let mut snap = make_snap();
        for (pane, role, group) in [
            ("%1", "leader", "g"),
            ("%2", "follower", "g"),
            ("%3", "follower", "h"),
        ] {
            snap.state.pane_roles.insert(
                pane.into(),
                crate::state::PaneRole {
                    role: role.into(),
                    group: group.into(),
                },
            );
        }
        for (g, v) in views {
            snap.state
                .follower_views
                .insert(g.to_string(), v.to_string());
        }
        snap
    }

    fn input_for(snap: &StateSnapshot) -> InputState {
        let mut input = InputState::new();
        input.viewport_width = 40;
        input.viewport_height = 30;
        input.update_from_snapshot(snap);
        input
    }

    fn intent_panes(rows: &[Row]) -> Vec<&str> {
        rows.iter()
            .filter(|r| r.kind == "intent")
            .map(|r| r.pane_id.as_str())
            .collect()
    }

    #[test]
    fn hidden_view_drops_the_followers_and_keeps_the_leader_and_other_groups() {
        let snap = lead_follow_snap(&[("g", "hidden")]);
        let input = input_for(&snap);
        let rows = input.filtered_rows(&snap.state);
        assert_eq!(intent_panes(&rows), ["%1", "%3"]);
        assert_eq!(
            input.hidden_followers(&snap.state).get("%1"),
            Some(&vec!["%2".to_string()])
        );
    }

    #[test]
    fn collapsed_follower_pill_keeps_its_status() {
        use crate::ui::tuner::CardMode;
        let mut snap = lead_follow_snap(&[]);
        snap.state.collapsed_panes = vec!["%2".into()];
        let intent = snap
            .state
            .rows
            .iter_mut()
            .find(|r| r.pane_id == "%2" && r.kind == "intent")
            .unwrap();
        intent.status = "needs-input".into();
        intent.status_since = 42;
        intent.open_q = 2;
        intent.context_used = 168_000;
        intent.context_tier = "yellow".into();
        let mut input = input_for(&snap);
        for mode in [CardMode::Bordered, CardMode::Pixel] {
            input.tuner_state.params.card_mode = mode;
            let rows = input.filtered_rows(&snap.state);
            assert_eq!(intent_panes(&rows), ["%1", "%3"], "{}", mode.name());
            let pill: Vec<&Row> = rows.iter().filter(|r| r.pane_id == "%2").collect();
            let kinds: Vec<&str> = pill.iter().map(|r| r.kind.as_str()).collect();
            let want: &[&str] = if mode == CardMode::Pixel {
                &[crate::state::KIND_PILL, crate::state::KIND_PILL_PAD]
            } else {
                &[crate::state::KIND_PILL]
            };
            assert_eq!(kinds, want, "{}", mode.name());
            assert_eq!(pill[0].text, "writing tests");
            assert_eq!(pill[0].context_used, 168_000, "{}", mode.name());
            assert_eq!(pill[0].context_tier, "yellow", "{}", mode.name());
            assert_eq!(pill[0].status, "needs-input");
            assert_eq!(pill[0].status_since, 42);
            assert_eq!(pill[0].open_q, 2, "{}", mode.name());
        }
    }

    #[test]
    fn only_a_follower_pill_carries_its_window_name() {
        let mut snap = lead_follow_snap(&[]);
        snap.state.collapsed_panes = vec!["%1".into(), "%2".into()];
        for r in snap.state.rows.iter_mut().filter(|r| r.kind == "intent") {
            r.window_name = format!("win{}", r.pane_id);
        }
        let rows = input_for(&snap).filtered_rows(&snap.state);
        let pill = |pane: &str| {
            rows.iter()
                .find(|r| r.pane_id == pane && r.kind == crate::state::KIND_PILL)
                .unwrap_or_else(|| panic!("no pill for {pane}"))
        };
        assert_eq!(pill("%2").window_name, "win%2");
        assert_eq!(
            pill("%1").window_name,
            "",
            "leader pill keeps its plain title"
        );
    }

    #[test]
    fn follower_pill_shows_its_pr_line_in_place_of_the_intent() {
        let mut snap = lead_follow_snap(&[]);
        snap.state.collapsed_panes = vec!["%1".into(), "%2".into(), "%3".into()];
        for r in snap.state.rows.iter_mut().filter(|r| r.kind == "intent") {
            r.text = format!("intent{}", r.pane_id);
            if r.pane_id != "%3" {
                r.pr = format!("#12{} CI\u{2026}", r.pane_id);
            }
        }
        let rows = input_for(&snap).filtered_rows(&snap.state);
        let pill = |pane: &str| {
            rows.iter()
                .find(|r| r.pane_id == pane && r.kind == crate::state::KIND_PILL)
                .unwrap_or_else(|| panic!("no pill for {pane}"))
        };
        assert_eq!(pill("%2").text, "#12%2 CI\u{2026}");
        assert_eq!(pill("%3").text, "intent%3", "no PR => intent");
        assert_eq!(pill("%1").text, "intent%1", "leader pill keeps its intent");
    }

    #[test]
    fn followers_show_normal_when_the_leader_card_is_not_in_view() {
        let mut snap = lead_follow_snap(&[("g", "hidden")]);
        snap.state.hidden_panes = vec!["%1".into()];
        let input = input_for(&snap);
        let rows = input.filtered_rows(&snap.state);
        assert_eq!(intent_panes(&rows), ["%2", "%3"]);
        assert!(input.hidden_followers(&snap.state).is_empty());

        let mut gone = lead_follow_snap(&[("g", "hidden")]);
        gone.state.rows.retain(|r| r.pane_id != "%1");
        let input = input_for(&gone);
        assert_eq!(
            intent_panes(&input.filtered_rows(&gone.state)),
            ["%2", "%3"]
        );
    }

    #[test]
    fn followers_show_when_the_leader_card_is_collapsed() {
        let mut snap = lead_follow_snap(&[("g", "hidden")]);
        snap.state.collapsed_panes = vec!["%1".into()];
        let input = input_for(&snap);
        assert_eq!(
            intent_panes(&input.filtered_rows(&snap.state)),
            ["%2", "%3"]
        );
        assert!(input.hidden_followers(&snap.state).is_empty());
    }

    #[test]
    fn menu_cursor_skips_the_separator_after_the_follower_items() {
        use crate::state::FollowerView;
        use crate::ui::context_menu::ContextAction;
        let mut menu = ContextMenu::new(0, 0, "%1".into());
        menu.followers = Some(("g".into(), FollowerView::Normal));
        let items = menu.items();
        let hide = items
            .iter()
            .position(|(a, _)| *a == ContextAction::FollowerView(FollowerView::Hidden))
            .unwrap();
        assert_eq!(items[hide + 1].0, ContextAction::Separator);
        menu.selected = hide;
        menu.move_selection(1);
        assert_eq!(menu.selected, hide + 2);
        menu.move_selection(-1);
        assert_eq!(menu.selected, hide);
    }

    #[test]
    fn a_hidden_follower_sharing_a_window_group_keeps_the_box_closed() {
        let lead = |kind: &str, pane: &str| Row {
            kind: kind.into(),
            pane_id: pane.into(),
            ..Default::default()
        };
        let mut snap = StateSnapshot::default();
        snap.state.rows = vec![
            lead("border_top", ""),
            lead("intent", "%0"),
            lead("border_bot", ""),
        ];
        let mut grouped = grouped_rows();
        grouped.swap(1, 3);
        snap.state.rows.extend(grouped);
        for (pane, role) in [("%0", "leader"), ("%2", "follower")] {
            snap.state.pane_roles.insert(
                pane.into(),
                crate::state::PaneRole {
                    role: role.into(),
                    group: "g".into(),
                },
            );
        }
        snap.state
            .follower_views
            .insert("g".into(), "hidden".into());
        let input = input_for(&snap);
        let rows = input.filtered_rows(&snap.state);
        let kinds: Vec<&str> = rows.iter().map(|r| r.kind.as_str()).collect();
        assert_eq!(
            kinds,
            [
                "border_top",
                "intent",
                "border_bot",
                "border_top",
                "intent",
                "border_bot"
            ]
        );
        assert_eq!(intent_panes(&rows), ["%0", "%1"]);
    }

    #[test]
    fn cursor_skips_collapsed_followers() {
        let mut snap = lead_follow_snap(&[]);
        snap.state.collapsed_panes = vec!["%2".into()];
        let mut input = input_for(&snap);
        input.cursor_pane_id = "%1".into();
        let rows = input.filtered_rows(&snap.state);
        input.move_cursor(1, &rows);
        assert_eq!(input.cursor_pane_id, "%3");
    }

    fn right_click(input: &mut InputState, snap: &StateSnapshot, row: u16) -> Option<ContextMenu> {
        input.context_menu = None;
        let mouse = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Right),
            column: 5,
            row,
            modifiers: KeyModifiers::empty(),
        };
        input.handle_mouse(&mouse, snap);
        input.context_menu.clone()
    }

    fn has_follower_items(menu: &ContextMenu) -> bool {
        menu.items()
            .iter()
            .any(|(a, _)| matches!(a, crate::ui::context_menu::ContextAction::FollowerView(_)))
    }

    #[test]
    fn followers_menu_only_on_a_leader_with_followers() {
        use crate::state::FollowerView;
        let snap = lead_follow_snap(&[("g", "compact")]);
        let mut input = input_for(&snap);
        let lead = right_click(&mut input, &snap, 1).unwrap();
        assert_eq!(
            lead.followers,
            Some(("g".to_string(), FollowerView::Compact))
        );
        assert!(has_follower_items(&lead));

        let follower = right_click(&mut input, &snap, 4).unwrap();
        assert_eq!(follower.pane_id, "%2");
        assert!(!has_follower_items(&follower));
        assert!(
            follower
                .items()
                .iter()
                .any(|(a, _)| matches!(a, crate::ui::context_menu::ContextAction::Collapse)),
            "a follower in a compact group still collapses per card"
        );

        let mut solo = make_snap();
        solo.state.pane_roles.insert(
            "%1".into(),
            crate::state::PaneRole {
                role: "leader".into(),
                group: "s".into(),
            },
        );
        let mut input = input_for(&solo);
        assert!(!has_follower_items(
            &right_click(&mut input, &solo, 1).unwrap()
        ));
        assert!(!has_follower_items(&ContextMenu::new_global(1, 1)));
    }

    #[test]
    fn followers_menu_offers_the_opposite_of_each_current_view() {
        use crate::state::FollowerView;
        use crate::ui::context_menu::{ContextAction, ContextMenuWidget};
        use ratatui::widgets::Widget;
        let labels = |view: FollowerView| -> Vec<(ContextAction, String)> {
            let mut menu = ContextMenu::new(0, 0, "%1".into());
            menu.followers = Some(("g".into(), view));
            menu.items()
                .into_iter()
                .filter(|(a, _)| matches!(a, ContextAction::FollowerView(_)))
                .map(|(a, l)| (a, l.to_string()))
                .collect()
        };
        let compact = ContextAction::FollowerView(FollowerView::Compact);
        let normal = ContextAction::FollowerView(FollowerView::Normal);
        let hidden = ContextAction::FollowerView(FollowerView::Hidden);
        assert_eq!(
            labels(FollowerView::Normal),
            [
                (compact, "\u{25A3} Compact followers".into()),
                (hidden, "\u{2716} Hide followers".into())
            ]
        );
        assert_eq!(
            labels(FollowerView::Compact),
            [
                (normal, "\u{25A1} Expand followers".into()),
                (hidden, "\u{2716} Hide followers".into())
            ]
        );
        assert_eq!(
            labels(FollowerView::Hidden),
            [
                (compact, "\u{25A3} Compact followers".into()),
                (normal, "\u{25C9} Show followers".into())
            ]
        );

        let mut menu = ContextMenu::new(0, 0, "%1".into());
        menu.followers = Some(("g".into(), FollowerView::Normal));
        let area = ratatui::layout::Rect::new(0, 0, 30, 20);
        let mut buf = ratatui::buffer::Buffer::empty(area);
        ContextMenuWidget {
            ctx: &menu,
            area_width: 30,
            area_height: 20,
            hidden_count: 0,
        }
        .render(area, &mut buf);
        let text: String = (0..20)
            .map(|y| {
                (0..30)
                    .map(|x| buf[(x, y)].symbol().to_string())
                    .collect::<String>()
                    + "\n"
            })
            .collect();
        assert!(
            text.contains(" \u{25A3} Compact followers\u{2502}"),
            "{text}"
        );
    }

    #[test]
    fn picking_a_follower_view_sets_it_and_sends_the_intent() {
        use crate::state::FollowerView;
        use crate::ui::context_menu::ContextAction;
        let snap = lead_follow_snap(&[]);
        let mut input = input_for(&snap);
        let menu = right_click(&mut input, &snap, 1).unwrap();
        let idx = menu
            .items()
            .iter()
            .position(|(a, _)| *a == ContextAction::FollowerView(FollowerView::Hidden))
            .unwrap();
        let (_, row) = menu.origin(input.viewport_width, input.viewport_height);
        let click = MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: 7,
            row: (row + 1 + idx) as u16,
            modifiers: KeyModifiers::empty(),
        };
        let out = input.handle_mouse(&click, &snap);
        assert_eq!(input.follower_views.get("g"), Some(&FollowerView::Hidden));
        let intent = out
            .iter()
            .find_map(|r| match r {
                InputResult::Intent(m) => Some(m),
                _ => None,
            })
            .unwrap();
        assert_eq!(intent.action, crate::protocol::ACTION_SET_FOLLOWER_VIEW);
        assert_eq!(
            (intent.group.as_str(), intent.value.as_str()),
            ("g", "hidden")
        );
        assert_eq!(
            intent_panes(&input.filtered_rows(&snap.state)),
            ["%1", "%3"]
        );
    }
}
