use std::process::Command;

use crossterm::event::{
    Event, KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind,
};

use crate::protocol::{
    ACTION_CURSOR, ACTION_TOGGLE_GROUP_WINDOWS, ACTION_TOGGLE_HIDDEN, IntentMsg,
};
use crate::state::StateSnapshot;
use crate::ui::context_menu::ContextMenu;
use crate::ui::menu::{
    menu_client_toggle_row, menu_group_windows_row, menu_row_to_hidden_pane, menu_row_to_workspace,
};

use super::helpers::{is_sidebar_title, pane_rows_for};
use super::{InputResult, InputState};

/// Columns one `h`/`l` press (or one horizontal wheel notch) pans.
const PAN_STEP: i32 = 4;

/// Rows one vertical wheel notch scrolls.
const WHEEL_LINES: i32 = 3;

/// Two left clicks on the same row within this window count as a double click.
const DOUBLE_CLICK: std::time::Duration = std::time::Duration::from_millis(400);

impl InputState {
    pub fn handle_event(&mut self, event: &Event, snap: &StateSnapshot) -> Vec<InputResult> {
        match event {
            Event::Key(key) => {
                if self.search_active {
                    self.handle_search_key(key, snap)
                } else {
                    self.handle_key(key, snap)
                }
            }
            Event::Mouse(mouse) => self.handle_mouse(mouse, snap),
            Event::FocusLost => {
                // Viewport is not reset here: an unfocused instance mirrors the
                // daemon's (see update_from_snapshot), so clearing it locally
                // would just flicker until the next snapshot puts it back.
                self.focused = false;
                self.cursor_visible = false;
                vec![InputResult::Redraw]
            }
            Event::FocusGained => {
                self.focused = true;
                self.cursor_visible = false;
                vec![InputResult::Redraw]
            }
            _ => vec![InputResult::None],
        }
    }

    fn handle_key(&mut self, key: &KeyEvent, snap: &StateSnapshot) -> Vec<InputResult> {
        if self.context_menu.is_some() {
            match key.code {
                KeyCode::Char('j') | KeyCode::Down => {
                    self.context_menu.as_mut().unwrap().move_selection(1);
                    return vec![InputResult::Redraw];
                }
                KeyCode::Char('k') | KeyCode::Up => {
                    self.context_menu.as_mut().unwrap().move_selection(-1);
                    return vec![InputResult::Redraw];
                }
                KeyCode::Enter => {
                    let ctx = self.context_menu.take().unwrap();
                    return self.handle_context_action(ctx.current_action(), &ctx);
                }
                _ => {
                    self.context_menu = None;
                    return vec![InputResult::Redraw];
                }
            }
        }
        if self.menu_open {
            match key.code {
                KeyCode::Esc | KeyCode::Char('q') => {
                    self.menu_open = false;
                    return vec![InputResult::Redraw];
                }
                _ => return vec![InputResult::None],
            }
        }

        let frows = self.filtered_rows(&snap.state);
        match (key.code, key.modifiers) {
            (KeyCode::Char('c'), m) if m.contains(KeyModifiers::CONTROL) => {
                vec![InputResult::Quit]
            }
            (KeyCode::Char('q'), _) => vec![InputResult::Quit],

            (KeyCode::Esc, _) => self.handle_focus_main(snap),
            (KeyCode::Char('l'), m) if m.contains(KeyModifiers::CONTROL) => {
                self.handle_focus_main(snap)
            }

            (KeyCode::Char('j'), _) | (KeyCode::Down, _) => {
                self.pending_g = false;
                self.move_cursor(1, &frows)
            }
            (KeyCode::Char('k'), _) | (KeyCode::Up, _) => {
                self.pending_g = false;
                self.move_cursor(-1, &frows)
            }

            (KeyCode::Char('g'), _) => {
                if self.pending_g {
                    self.pending_g = false;
                    self.jump_to_cursor(0, &frows)
                } else {
                    self.pending_g = true;
                    vec![InputResult::None]
                }
            }
            (KeyCode::Char('G'), _) => {
                self.pending_g = false;
                let pane_rows = pane_rows_for(&frows);
                if !pane_rows.is_empty() {
                    self.jump_to_cursor(pane_rows.len() - 1, &frows)
                } else {
                    vec![InputResult::None]
                }
            }

            (KeyCode::Char('d'), m) if m.contains(KeyModifiers::CONTROL) => {
                self.pending_g = false;
                self.half_page_scroll(1, &frows)
            }
            (KeyCode::Char('u'), m) if m.contains(KeyModifiers::CONTROL) => {
                self.pending_g = false;
                self.half_page_scroll(-1, &frows)
            }

            (KeyCode::Char('h'), _) | (KeyCode::Left, _) => {
                self.pending_g = false;
                self.pan(-PAN_STEP)
            }
            (KeyCode::Char('l'), _) | (KeyCode::Right, _) => {
                self.pending_g = false;
                self.pan(PAN_STEP)
            }
            (KeyCode::Char('0'), _) => {
                self.pending_g = false;
                let back = -(self.viewport_x_offset as i32);
                self.pan(back)
            }

            (KeyCode::Enter, _) => {
                self.pending_g = false;
                self.cursor_visible = false;
                self.viewport_pinned = false;
                self.focus_cursor_pane(&snap.state.rows);
                vec![
                    InputResult::Redraw,
                    InputResult::Intent(self.scroll_intent()),
                ]
            }

            (KeyCode::Char('`'), _) => {
                self.pending_g = false;
                self.switch_to_last_active(snap)
            }

            // Without this a card reached collapsed (number jump, search hit)
            // could only be expanded with the mouse.
            (KeyCode::Char('z'), _) => {
                self.pending_g = false;
                if self.cursor_pane_id.is_empty() {
                    return vec![InputResult::None];
                }
                let pid = self.cursor_pane_id.clone();
                self.toggle_collapse(&pid)
            }

            (KeyCode::Char('/'), _) => {
                self.pending_g = false;
                self.begin_search();
                vec![InputResult::Redraw]
            }
            (KeyCode::Char('n'), _) => {
                self.pending_g = false;
                self.walk_match(1, &frows)
            }
            (KeyCode::Char('N'), _) => {
                self.pending_g = false;
                self.walk_match(-1, &frows)
            }

            _ => {
                self.pending_g = false;
                vec![InputResult::None]
            }
        }
    }

    fn handle_search_key(&mut self, key: &KeyEvent, snap: &StateSnapshot) -> Vec<InputResult> {
        let frows = self.filtered_rows(&snap.state);
        match key.code {
            KeyCode::Esc => {
                self.search_active = false;
                self.search_query.clear();
                vec![InputResult::Redraw]
            }
            KeyCode::Enter => {
                self.search_active = false;
                vec![InputResult::Redraw]
            }
            KeyCode::Backspace => {
                self.search_query.pop();
                self.snap_cursor_to_match(&frows);
                vec![InputResult::Redraw]
            }
            KeyCode::Char(c) => {
                self.search_query.push(c);
                self.snap_cursor_to_match(&frows);
                vec![InputResult::Redraw]
            }
            _ => vec![InputResult::None],
        }
    }

    pub fn handle_mouse(&mut self, mouse: &MouseEvent, snap: &StateSnapshot) -> Vec<InputResult> {
        // Moves, drags and button-ups arrive at the raw event rate under
        // EnableMouseCapture and reach no arm below; filtered_rows clones and
        // re-wraps every row, so computing it for them is pure waste.
        if !matches!(
            mouse.kind,
            MouseEventKind::Down(_) | MouseEventKind::ScrollUp | MouseEventKind::ScrollDown
        ) {
            return vec![InputResult::None];
        }
        let frows = self.filtered_rows(&snap.state);
        match mouse.kind {
            MouseEventKind::Down(MouseButton::Right) => {
                if self.context_menu.is_some() {
                    self.context_menu = None;
                    return vec![InputResult::Redraw];
                }
                if self.menu_open {
                    self.menu_open = false;
                    return vec![InputResult::Redraw];
                }
                let pid = self.resolve_click_pane(mouse.row, &frows);
                if !pid.is_empty()
                    && !is_sidebar_title(
                        &frows
                            .iter()
                            .find(|r| r.pane_id == pid)
                            .map(|r| r.text.as_str())
                            .unwrap_or(""),
                    )
                {
                    let mut menu = ContextMenu::new(mouse.row, mouse.column, pid.clone());
                    menu.collapsed = self.collapsed_panes.contains(&pid);
                    menu.followers = self.followers_of(&pid, &snap.state.pane_roles);
                    self.context_menu = Some(menu);
                } else {
                    self.context_menu = Some(ContextMenu::new_global(mouse.row, mouse.column));
                }
                vec![InputResult::Redraw]
            }

            MouseEventKind::Down(MouseButton::Left) if self.context_menu.is_some() => {
                let ctx = self.context_menu.as_ref().unwrap();
                // Clamped origin, not the raw click: the widget shifts the box
                // to keep it on screen.
                let (ctx_col, ctx_row) = ctx.origin(self.viewport_width, self.viewport_height);
                let hit_row = mouse.row as usize;
                let hit_col = mouse.column as usize;
                let menu_w = ContextMenu::WIDTH;
                let items = ctx.items();
                let item_start = ctx_row + 1;
                let item_end = item_start + items.len();
                if hit_row >= item_start
                    && hit_row < item_end
                    && hit_col >= ctx_col
                    && hit_col < ctx_col + menu_w
                {
                    let action = items[hit_row - item_start].0;
                    if !action.selectable() {
                        return vec![InputResult::None];
                    }
                    let ctx = self.context_menu.take().unwrap();
                    self.handle_context_action(action, &ctx)
                } else {
                    self.context_menu = None;
                    vec![InputResult::Redraw]
                }
            }

            MouseEventKind::Down(MouseButton::Left) if self.menu_open => {
                let y = mouse.row as usize;
                if y == menu_group_windows_row(self.workspaces.len()) {
                    self.group_windows = !self.group_windows;
                    vec![
                        InputResult::Redraw,
                        InputResult::Intent(IntentMsg {
                            action: ACTION_TOGGLE_GROUP_WINDOWS.to_string(),
                            ..Default::default()
                        }),
                    ]
                } else if y == menu_client_toggle_row(self.workspaces.len()) {
                    self.client_is_rust = !self.client_is_rust;
                    let val = if self.client_is_rust { "rust" } else { "go" };
                    let _ = Command::new("tmux")
                        .args(["set", "-g", "@tmux_sidebar_client", val])
                        .status();
                    vec![InputResult::Redraw]
                } else if let Some(idx) =
                    menu_row_to_hidden_pane(y, self.workspaces.len(), self.hidden_panes.len())
                {
                    let pids: Vec<String> = self.hidden_panes.iter().cloned().collect();
                    let mut out = vec![InputResult::Redraw];
                    if idx < pids.len() {
                        let pid = pids[idx].clone();
                        self.hidden_panes.remove(&pid); // optimistic; snapshot confirms
                        out.push(InputResult::Intent(IntentMsg {
                            action: crate::protocol::ACTION_TOGGLE_HIDDEN_PANE.to_string(),
                            pane_id: pid,
                            ..Default::default()
                        }));
                    }
                    if self.hidden_panes.is_empty() {
                        self.menu_open = false;
                    }
                    out
                } else if let Some(idx) = menu_row_to_workspace(y) {
                    if idx < self.workspaces.len() {
                        let name = self.workspaces[idx].name.clone();
                        self.workspaces[idx].hidden = !self.workspaces[idx].hidden;
                        vec![
                            InputResult::Redraw,
                            InputResult::Intent(IntentMsg {
                                action: ACTION_TOGGLE_HIDDEN.to_string(),
                                session: name,
                                ..Default::default()
                            }),
                        ]
                    } else {
                        self.menu_open = false;
                        vec![InputResult::Redraw]
                    }
                } else {
                    self.menu_open = false;
                    vec![InputResult::Redraw]
                }
            }

            MouseEventKind::ScrollUp if !self.menu_open => self.scroll_by(-WHEEL_LINES, &frows),

            MouseEventKind::ScrollDown if !self.menu_open => self.scroll_by(WHEEL_LINES, &frows),

            MouseEventKind::Down(MouseButton::Left) if !self.menu_open => {
                if let Some(fr) = self.footer_row {
                    if mouse.row == fr && mouse.column as usize >= self.config_col_start {
                        self.menu_open = true;
                        return vec![InputResult::Redraw];
                    }
                }
                // Clicks on the search line or footer must not fall through to
                // the row math below, which would map them to a card off-screen.
                if self.body_height > 0 && mouse.row as usize >= self.body_height {
                    return vec![InputResult::None];
                }
                // Collapse button: first column of a card's top border, after a
                // follower's spine gutter, toggles collapse.
                // Bordered mode only — that's the only mode that draws the button,
                // and its row index maps straight to viewport_offset + mouse.row.
                // Panned right, column 0 of the canvas is off-screen, so there is
                // no button to hit.
                let button_col =
                    crate::ui::cards::spine::Spine::for_rows(&frows, &snap.state.pane_roles)
                        .indent_at(mouse.row as usize + self.viewport_offset);
                let on_pill = frows
                    .get(mouse.row as usize + self.viewport_offset)
                    .is_some_and(super::helpers::is_pill);
                if mouse.column == button_col && !on_pill && self.viewport_x_offset == 0 {
                    let pid = self.resolve_title_click_pane(mouse.row, &frows);
                    if !pid.is_empty() {
                        self.last_click = None;
                        return self.toggle_collapse(&pid);
                    }
                }
                let title_pid = self.resolve_title_click_pane(mouse.row, &frows);
                if self.take_double_click(&title_pid) {
                    return self.toggle_collapse(&title_pid);
                }
                let pid = self.resolve_click_pane(mouse.row, &frows);
                if pid.is_empty() {
                    return vec![InputResult::None];
                }
                self.cursor_visible = true;
                self.viewport_pinned = false;
                self.cursor_pane_id = pid.clone();
                self.focus_cursor_pane(&snap.state.rows);
                vec![
                    InputResult::Redraw,
                    InputResult::Intent(IntentMsg {
                        action: ACTION_CURSOR.to_string(),
                        pane_id: self.cursor_pane_id.clone(),
                        ..Default::default()
                    }),
                ]
            }

            _ => vec![InputResult::None],
        }
    }

    /// Whether this click completes a double click on `pane_id`. Keyed on the
    /// pane, not the screen row: scrolling between the two clicks puts a
    /// different card under the same row.
    fn take_double_click(&mut self, pane_id: &str) -> bool {
        if pane_id.is_empty() {
            self.last_click = None;
            return false;
        }
        let now = (self.clock)();
        let hit = matches!(
            self.last_click,
            Some((ref p, t)) if p == pane_id && now.duration_since(t) <= DOUBLE_CLICK
        );
        // Cleared on a hit so a third click starts a fresh pair.
        self.last_click = if hit {
            None
        } else {
            Some((pane_id.to_string(), now))
        };
        hit
    }

    pub(super) fn handle_focus_main(&mut self, snap: &StateSnapshot) -> Vec<InputResult> {
        self.focus_main_pane();
        if !snap.state.active.is_empty() {
            self.cursor_pane_id = snap.state.active.clone();
        }
        self.cursor_visible = false;
        self.viewport_pinned = false;
        vec![
            InputResult::Redraw,
            InputResult::Intent(IntentMsg {
                action: ACTION_CURSOR.to_string(),
                pane_id: self.cursor_pane_id.clone(),
                ..Default::default()
            }),
            InputResult::Intent(self.scroll_intent()),
        ]
    }
}
