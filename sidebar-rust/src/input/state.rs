use std::collections::{BTreeSet, HashMap, HashSet};

use crate::state::{
    FollowerView, KIND_INTENT, KIND_LOCATION, PaneRole, ROLE_FOLLOWER, ROLE_LEADER, Row,
    SharedState, StateSnapshot,
};
use crate::ui::cards::spine::Spine;
use crate::ui::menu::WorkspaceItem;
use crate::ui::wrap::wrap_rows_by;

use super::InputState;
use super::helpers::{
    filter_collapsed_pane_rows, filter_hidden_pane_rows, filter_hidden_rows_pub, find_pane_index,
    pane_rows_for, pill_pane_rows,
};

#[cfg(not(test))]
fn default_clock() -> Box<dyn Fn() -> std::time::Instant> {
    Box::new(std::time::Instant::now)
}

// tests: frozen clock => double-click pairs never straddle the window under load
#[cfg(test)]
fn default_clock() -> Box<dyn Fn() -> std::time::Instant> {
    let t = std::time::Instant::now();
    Box::new(move || t)
}

impl InputState {
    pub fn new() -> Self {
        InputState {
            cursor_pane_id: String::new(),
            cursor_visible: false,
            viewport_offset: 0,
            viewport_x_offset: 0,
            viewport_pinned: false,
            viewport_height: 0,
            body_height: 0,
            viewport_width: 0,
            scrolloff: 0,
            pending_g: false,
            menu_open: false,
            focused: true,
            search_active: false,
            search_query: String::new(),
            workspaces: Vec::new(),
            group_windows: false,
            client_is_rust: true,
            tuner_state: crate::ui::tuner::TunerState::new(),
            prev_status: HashMap::new(),
            unread_panes: HashSet::new(),
            hidden_panes: BTreeSet::new(),
            collapsed_panes: BTreeSet::new(),
            follower_views: HashMap::new(),
            context_menu: None,
            footer_row: None,
            config_col_start: 0,
            last_click: None,
            clock: default_clock(),
        }
    }

    pub fn style_params(&self) -> crate::ui::tuner::StyleParams {
        self.tuner_state.params.clone()
    }

    /// Status sets read the unfiltered rows, so a hidden follower keeps its
    /// asking/working state for the leader's dots.
    pub fn render_view(
        &self,
        snap: &StateSnapshot,
        spin_frame: usize,
    ) -> (StateSnapshot, crate::ui::cards::RenderState) {
        let mut view = snap.clone();
        view.state.rows = self.filtered_rows(&snap.state);
        let mut rs = crate::ui::cards::RenderState::from_view(
            &view,
            &snap.state.rows,
            spin_frame,
            self.style_params(),
        );
        rs.hidden_followers = self.hidden_followers(&snap.state);
        (view, rs)
    }

    /// The pan is shared by every sidebar and pixel cards only draw unpanned.
    pub fn drop_pan_in_pixel_mode(&mut self) {
        if self.tuner_state.params.card_mode == crate::ui::tuner::CardMode::Pixel {
            self.viewport_x_offset = 0;
        }
    }

    pub fn update_from_snapshot(&mut self, snap: &StateSnapshot) {
        // Mirror cursor from daemon only when unfocused (focused instance owns its cursor)
        if self.cursor_pane_id.is_empty() || (!self.focused && !snap.state.cursor.is_empty()) {
            self.cursor_pane_id = snap.state.cursor.clone();
        }
        // Same ownership rule as the cursor: the focused instance owns its
        // viewport (a snapshot echoing an older offset must not fight the wheel),
        // every other one mirrors the daemon so switching tmux window lands on
        // the region the user last scrolled to.
        if !self.focused || self.cursor_pane_id.is_empty() {
            self.viewport_offset = snap.state.view_y_offset.max(0) as usize;
            self.viewport_x_offset = snap.state.view_x_offset.max(0) as usize;
            self.viewport_pinned = snap.state.view_pinned;
        }
        self.drop_pan_in_pixel_mode();
        if snap.state.scrolloff > 0 {
            self.scrolloff = snap.state.scrolloff as usize;
        }
        self.apply_status_transitions(&snap.state.rows);
        self.build_workspaces(snap);
        self.group_windows = snap.state.group_windows.unwrap_or(false);
        // Hidden panes are daemon-owned now (persisted + fleet-synced). Mirror
        // the snapshot set; local Hide/UnhideAll only optimistically pre-apply
        // until the intent round-trips.
        self.hidden_panes = snap.state.hidden_panes.iter().cloned().collect();
        self.collapsed_panes = snap.state.collapsed_panes.iter().cloned().collect();
        self.follower_views = snap
            .state
            .follower_views
            .iter()
            .map(|(g, v)| (g.clone(), FollowerView::parse(v)))
            .collect();

        let filtered = self.filtered_rows(&snap.state);
        let pane_rows = pane_rows_for(&filtered);
        if !pane_rows.is_empty() && !pane_rows.iter().any(|r| r.pane_id == self.cursor_pane_id) {
            // Prefer tmux's active pane (the neighbor it auto-selected on exit)
            let active = &snap.state.active;
            if !active.is_empty() && pane_rows.iter().any(|r| r.pane_id == *active) {
                self.cursor_pane_id = active.clone();
            } else {
                // Clamp: stay at nearest index position
                let old_idx = find_pane_index(&pane_rows, &self.cursor_pane_id);
                let clamped = old_idx.min(pane_rows.len() - 1);
                self.cursor_pane_id = pane_rows[clamped].pane_id.clone();
            }
        }
    }

    fn apply_status_transitions(&mut self, rows: &[Row]) {
        let mut current: HashMap<String, String> = HashMap::new();
        for row in rows {
            if !row.pane_id.is_empty()
                && (row.kind == KIND_LOCATION || row.kind == KIND_INTENT)
                && !row.status.is_empty()
            {
                current
                    .entry(row.pane_id.clone())
                    .or_insert_with(|| row.status.clone());
            }
        }
        for (pane_id, status) in &current {
            let prev = self
                .prev_status
                .get(pane_id)
                .map(|s| s.as_str())
                .unwrap_or("");
            if prev == "running"
                && status != "running"
                && status != "needs-input"
                && *pane_id != self.cursor_pane_id
            {
                self.unread_panes.insert(pane_id.clone());
            }
        }
        self.prev_status = current;
        self.unread_panes.remove(&self.cursor_pane_id);
        // Clear unread for active tmux pane (user has eyes on it)
        for row in rows {
            if (row.kind == KIND_LOCATION || row.kind == KIND_INTENT) && row.active {
                self.unread_panes.remove(&row.pane_id);
            }
        }
    }

    /// Width of the card canvas: pane width while unpanned, wider once the user
    /// pans right. Widening rather than re-wrapping is what makes a pan reveal
    /// the tail of a long line instead of reflowing it.
    pub fn content_width(&self) -> usize {
        self.viewport_width + self.viewport_x_offset
    }

    /// Furthest pan. Past three pane widths nothing wraps any more, so further
    /// panning would only scroll blank columns into view.
    pub fn max_x_offset(&self) -> usize {
        self.viewport_width * 2
    }

    /// Snapshot rows minus the hidden workspaces, panes and folded followers, wrapped to this
    /// client's canvas width. Everything that addresses a row by index — the
    /// viewport offset, search matches, click-to-row — must agree with what
    /// the renderer draws, so the wrap happens here rather than in the widget.
    pub fn filtered_rows(&self, state: &SharedState) -> Vec<Row> {
        let rows = self.filtered_rows_before_folds(state);
        let folded = self.hidden_follower_panes(&rows, &state.pane_roles);
        let rows = if folded.is_empty() {
            rows
        } else {
            filter_hidden_pane_rows(&rows, &folded)
        };
        let rows = if self.collapsed_panes.is_empty() {
            rows
        } else {
            pill_pane_rows(
                &rows,
                &self.collapsed_panes,
                &state.pane_roles,
                self.tall_pills(),
            )
        };
        let rows = if self.collapsed_panes.is_empty() {
            rows
        } else {
            filter_collapsed_pane_rows(&rows, &self.collapsed_panes)
        };
        let width = self.content_width();
        let spine = Spine::for_rows(&rows, &state.pane_roles);
        wrap_rows_by(&rows, |r| {
            width.saturating_sub(spine.indent_of(&r.pane_id) as usize)
        })
    }

    fn filtered_rows_before_folds(&self, state: &SharedState) -> Vec<Row> {
        let rows = &state.rows;
        let hidden: HashSet<&str> = self
            .workspaces
            .iter()
            .filter(|w| w.hidden)
            .map(|w| w.name.as_str())
            .collect();
        let rows = if hidden.is_empty() {
            rows.to_vec()
        } else {
            filter_hidden_rows_pub(rows, &hidden)
        };
        if self.hidden_panes.is_empty() {
            rows
        } else {
            filter_hidden_pane_rows(&rows, &self.hidden_panes)
        }
    }

    // leader card not in rows or collapsed (no rollup row for the dots) => followers show
    fn anchored_views(
        &self,
        rows: &[Row],
        roles: &HashMap<String, PaneRole>,
    ) -> HashMap<String, (String, FollowerView)> {
        if self.follower_views.is_empty() {
            return HashMap::new();
        }
        let shown: HashSet<&str> = rows.iter().map(|r| r.pane_id.as_str()).collect();
        roles
            .iter()
            .filter(|(pane, r)| {
                r.role == ROLE_LEADER
                    && shown.contains(pane.as_str())
                    && !self.collapsed_panes.contains(pane.as_str())
            })
            .filter_map(|(pane, r)| {
                let view = *self.follower_views.get(&r.group)?;
                (view != FollowerView::Normal).then(|| (r.group.clone(), (pane.clone(), view)))
            })
            .collect()
    }

    fn hidden_follower_panes(
        &self,
        rows: &[Row],
        roles: &HashMap<String, PaneRole>,
    ) -> BTreeSet<String> {
        let views = self.anchored_views(rows, roles);
        roles
            .iter()
            .filter(|(_, r)| {
                r.role == ROLE_FOLLOWER
                    && views
                        .get(&r.group)
                        .is_some_and(|(_, v)| *v == FollowerView::Hidden)
            })
            .map(|(pane, _)| pane.clone())
            .collect()
    }

    pub fn hidden_followers(&self, state: &SharedState) -> HashMap<String, Vec<String>> {
        if !self
            .follower_views
            .values()
            .any(|v| *v == FollowerView::Hidden)
        {
            return HashMap::new();
        }
        let rows = self.filtered_rows_before_folds(state);
        let mut out: HashMap<String, Vec<String>> = self
            .anchored_views(&rows, &state.pane_roles)
            .into_values()
            .filter(|(_, v)| *v == FollowerView::Hidden)
            .map(|(leader, _)| (leader, Vec::new()))
            .collect();
        if out.is_empty() {
            return out;
        }
        let leader_of: HashMap<&str, &str> = state
            .pane_roles
            .iter()
            .filter(|(p, r)| r.role == ROLE_LEADER && out.contains_key(p.as_str()))
            .map(|(p, r)| (r.group.as_str(), p.as_str()))
            .collect();
        let order: HashMap<&str, usize> = pane_rows_for(&state.rows)
            .iter()
            .enumerate()
            .map(|(i, r)| (r.pane_id.as_str(), i))
            .collect();
        let mut followers: Vec<(&String, &PaneRole)> = state
            .pane_roles
            .iter()
            .filter(|(_, r)| r.role == ROLE_FOLLOWER)
            .collect();
        followers.sort_by_key(|(p, _)| (order.get(p.as_str()).copied().unwrap_or(usize::MAX), *p));
        for (pane, r) in followers {
            if let Some(leader) = leader_of.get(r.group.as_str()) {
                out.get_mut(*leader).unwrap().push(pane.clone());
            }
        }
        out
    }

    pub(super) fn followers_of(
        &self,
        pane: &str,
        roles: &HashMap<String, PaneRole>,
    ) -> Option<(String, FollowerView)> {
        let group = &roles.get(pane).filter(|r| r.role == ROLE_LEADER)?.group;
        roles
            .values()
            .any(|r| r.role == ROLE_FOLLOWER && r.group == *group)
            .then(|| {
                let view = self.follower_views.get(group).copied().unwrap_or_default();
                (group.clone(), view)
            })
    }

    fn build_workspaces(&mut self, snap: &StateSnapshot) {
        let hidden_set: HashSet<&str> = snap
            .state
            .hidden_sessions
            .iter()
            .map(|s| s.as_str())
            .collect();
        let mut seen = HashSet::new();
        let mut items = Vec::new();
        for row in &snap.state.rows {
            if row.session.is_empty() || row.kind != KIND_INTENT {
                continue;
            }
            if seen.insert(row.session.clone()) {
                items.push(WorkspaceItem {
                    name: row.session.clone(),
                    count: 0,
                    hidden: hidden_set.contains(row.session.as_str()),
                });
            }
        }
        for row in &snap.state.rows {
            if row.kind == KIND_INTENT && !row.session.is_empty() {
                if let Some(ws) = items.iter_mut().find(|w| w.name == row.session) {
                    ws.count += 1;
                }
            }
        }
        self.workspaces = items;
    }
}
