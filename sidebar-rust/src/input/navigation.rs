use std::collections::HashSet;
use std::process::Command;

use crate::protocol::{ACTION_CURSOR, ACTION_SCROLL, IntentMsg};
use crate::state::{KIND_INTENT, KIND_LOCATION, KIND_PILL, Row, StateSnapshot};
use crate::ui::search::{find_search_matches, find_selected_row_index, next_search_match};

use super::helpers::{find_pane_index, is_card_header, pane_rows_for, write_shared_cursor_active};
use super::{InputResult, InputState};

impl InputState {
    pub fn move_cursor(&mut self, delta: i32, rows: &[Row]) -> Vec<InputResult> {
        let pane_rows = pane_rows_for(rows);
        if pane_rows.is_empty() {
            return vec![InputResult::None];
        }
        self.cursor_visible = true;
        self.viewport_pinned = false;
        let idx = find_pane_index(&pane_rows, &self.cursor_pane_id);
        let n = pane_rows.len() as i32;
        let mut new_idx = ((idx as i32 + delta) % n + n) % n;
        // Collapsed cards and pills are skipped: a pane whose first row is its
        // header is a collapsed one-liner. The bound also handles
        // "every card is collapsed": n steps wrap back to plain idx+delta.
        let step = if delta >= 0 { 1 } else { -1 };
        for _ in 0..n {
            let row = pane_rows[new_idx as usize];
            if !self.collapsed_panes.contains(&row.pane_id)
                && !is_card_header(row)
                && row.kind != KIND_PILL
            {
                break;
            }
            new_idx = ((new_idx + step) % n + n) % n;
        }
        self.cursor_pane_id = pane_rows[new_idx as usize].pane_id.clone();
        self.unread_panes.remove(&self.cursor_pane_id);

        vec![
            InputResult::Redraw,
            InputResult::Intent(IntentMsg {
                action: ACTION_CURSOR.to_string(),
                pane_id: self.cursor_pane_id.clone(),
                ..Default::default()
            }),
        ]
    }

    pub fn jump_to_cursor(&mut self, idx: usize, rows: &[Row]) -> Vec<InputResult> {
        let pane_rows = pane_rows_for(rows);
        if idx >= pane_rows.len() {
            return vec![InputResult::None];
        }
        self.cursor_visible = true;
        self.viewport_pinned = false;
        self.cursor_pane_id = pane_rows[idx].pane_id.clone();
        vec![
            InputResult::Redraw,
            InputResult::Intent(IntentMsg {
                action: ACTION_CURSOR.to_string(),
                pane_id: self.cursor_pane_id.clone(),
                ..Default::default()
            }),
        ]
    }

    /// The one place a scroll intent is built. All three viewport fields travel
    /// together because the daemon stores them verbatim: an intent that left one
    /// out would reset it for every peer.
    pub(super) fn scroll_intent(&self) -> IntentMsg {
        IntentMsg {
            action: ACTION_SCROLL.to_string(),
            y_offset: self.viewport_offset as i32,
            x_offset: self.viewport_x_offset as i32,
            pinned: self.viewport_pinned,
            ..Default::default()
        }
    }

    pub(super) fn scroll_by(&mut self, delta: i32, rows: &[Row]) -> Vec<InputResult> {
        self.viewport_pinned = true;
        if delta > 0 {
            let max = rows.len().saturating_sub(1);
            self.viewport_offset = self.viewport_offset.saturating_add(delta as usize).min(max);
        } else {
            self.viewport_offset = self
                .viewport_offset
                .saturating_sub(delta.unsigned_abs() as usize);
        }
        vec![
            InputResult::Redraw,
            InputResult::Intent(self.scroll_intent()),
        ]
    }

    pub(super) fn half_page_scroll(&mut self, direction: i32, rows: &[Row]) -> Vec<InputResult> {
        let half = if self.viewport_height > 0 {
            self.viewport_height / 2
        } else {
            10
        } as i32;
        self.scroll_by(direction.signum() * half, rows)
    }

    /// Pans horizontally. `delta` in columns; saturates at 0 and `max_x_offset`.
    pub(super) fn pan(&mut self, delta: i32) -> Vec<InputResult> {
        if self.tuner_state.params.card_mode == crate::ui::tuner::CardMode::Pixel {
            return vec![InputResult::None];
        }
        let next = if delta >= 0 {
            self.viewport_x_offset
                .saturating_add(delta as usize)
                .min(self.max_x_offset())
        } else {
            self.viewport_x_offset
                .saturating_sub(delta.unsigned_abs() as usize)
        };
        if next == self.viewport_x_offset {
            return vec![InputResult::None];
        }
        self.viewport_x_offset = next;
        vec![
            InputResult::Redraw,
            InputResult::Intent(self.scroll_intent()),
        ]
    }

    pub(super) fn begin_search(&mut self) {
        self.search_active = true;
        self.search_query.clear();
    }

    /// Row indices matching the query, resolved against the row vector in use
    /// right now. Never cache the result: a new snapshot, a collapse/hide toggle
    /// or a resize re-wraps the rows and invalidates every index.
    pub fn matches_for(&self, rows: &[Row]) -> HashSet<usize> {
        find_search_matches(rows, &self.search_query)
    }

    pub fn snap_cursor_to_match(&mut self, rows: &[Row]) {
        let matches = self.matches_for(rows);
        if matches.is_empty() {
            return;
        }
        if let Some(idx) = find_selected_row_index(rows, &self.cursor_pane_id) {
            if !matches.contains(&idx) {
                if let Some(pid) = next_search_match(rows, &self.cursor_pane_id, &matches, 1) {
                    self.cursor_pane_id = pid;
                    self.viewport_pinned = false;
                }
            }
        }
    }

    pub(super) fn walk_match(&mut self, direction: i32, rows: &[Row]) -> Vec<InputResult> {
        let matches = self.matches_for(rows);
        if matches.is_empty() {
            return vec![InputResult::None];
        }
        self.cursor_visible = true;
        self.viewport_pinned = false;
        if let Some(pid) = next_search_match(rows, &self.cursor_pane_id, &matches, direction) {
            self.cursor_pane_id = pid;
        }
        vec![InputResult::Redraw]
    }

    // `rows` must be UNFILTERED: a collapsed card is stripped to its top-border
    // row, so its INTENT/LOCATION rows (which carry session/window) only exist in
    // the full set. Filtered rows would leave session/window empty and skip the
    // switch-client/select-window, so clicking a collapsed cell wouldn't jump.
    pub(super) fn focus_cursor_pane(&self, rows: &[Row]) {
        if self.cursor_pane_id.is_empty() {
            return;
        }
        let mut session = String::new();
        let mut window = String::new();
        for row in rows {
            if row.pane_id == self.cursor_pane_id
                && (row.kind == KIND_INTENT || row.kind == KIND_LOCATION)
            {
                session = row.session.clone();
                window = row.window.clone();
                break;
            }
        }
        let pid = &self.cursor_pane_id;

        let mut args: Vec<&str> = Vec::with_capacity(16);
        args.extend_from_slice(&["set-option", "-g", "@tmux_sidebar_main_pane", pid, ";"]);
        if !session.is_empty() {
            args.extend_from_slice(&["switch-client", "-t", &session, ";"]);
        }
        if !window.is_empty() {
            args.extend_from_slice(&["select-window", "-t", &window, ";"]);
        }
        args.extend_from_slice(&["select-pane", "-t", pid]);
        let _ = Command::new("tmux").args(&args).status();
        write_shared_cursor_active(pid, pid, &window);
    }

    pub(super) fn switch_to_last_active(&mut self, snap: &StateSnapshot) -> Vec<InputResult> {
        let last = &snap.state.last_active;
        if last.is_empty() || last == &snap.state.active {
            return vec![InputResult::None];
        }
        let mut session = String::new();
        let mut window = String::new();
        let mut found = false;
        for row in &snap.state.rows {
            if row.pane_id == *last && (row.kind == KIND_INTENT || row.kind == KIND_LOCATION) {
                session = row.session.clone();
                window = row.window.clone();
                found = true;
                break;
            }
        }
        if !found {
            return vec![InputResult::None];
        }

        let mut args: Vec<&str> = Vec::with_capacity(16);
        args.extend_from_slice(&["set-option", "-g", "@tmux_sidebar_main_pane", last, ";"]);
        if !session.is_empty() {
            args.extend_from_slice(&["switch-client", "-t", &session, ";"]);
        }
        if !window.is_empty() {
            args.extend_from_slice(&["select-window", "-t", &window, ";"]);
        }
        args.extend_from_slice(&["select-pane", "-t", last]);
        let _ = Command::new("tmux").args(&args).status();
        write_shared_cursor_active(last, last, &window);

        self.cursor_pane_id = last.clone();
        self.cursor_visible = false;
        self.viewport_pinned = false;
        vec![
            InputResult::Redraw,
            InputResult::Intent(IntentMsg {
                action: ACTION_CURSOR.to_string(),
                pane_id: self.cursor_pane_id.clone(),
                ..Default::default()
            }),
        ]
    }
}
