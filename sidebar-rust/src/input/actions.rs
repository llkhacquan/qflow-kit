use std::process::Command;

use crate::protocol::{
    ACTION_CLEAR_HIDDEN_PANES, ACTION_SET_FOLLOWER_VIEW, ACTION_TOGGLE_COLLAPSED_PANE,
    ACTION_TOGGLE_HIDDEN_PANE, IntentMsg,
};
use crate::state::Row;
use crate::ui::tuner::CardMode;

use super::helpers::{TMUX_FS, is_pill, is_sidebar_title, resolve_border_pane_id};
use super::{InputResult, InputState};

fn open_settings_popup() {
    let exe = std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "sidebar-rust".to_string());
    let spawned = Command::new("tmux")
        .args(["display-popup", "-E", "-w", "100", "-h", "30"])
        .arg(format!("'{exe}' config"))
        .spawn();
    if let Ok(mut child) = spawned {
        std::thread::spawn(move || child.wait());
    }
}

impl InputState {
    pub(super) fn handle_context_action(
        &mut self,
        action: crate::ui::context_menu::ContextAction,
        ctx: &crate::ui::context_menu::ContextMenu,
    ) -> Vec<InputResult> {
        use crate::ui::context_menu::ContextAction;
        let pid = ctx.pane_id.as_str();
        match action {
            ContextAction::Hide => {
                self.hidden_panes.insert(pid.to_string()); // optimistic; snapshot confirms
                vec![
                    InputResult::Redraw,
                    InputResult::Intent(IntentMsg {
                        action: ACTION_TOGGLE_HIDDEN_PANE.to_string(),
                        pane_id: pid.to_string(),
                        ..Default::default()
                    }),
                ]
            }
            ContextAction::Collapse => self.toggle_collapse(pid),
            ContextAction::SetMode(mode) => {
                self.tuner_state.params.card_mode = mode;
                self.drop_pan_in_pixel_mode();
                crate::config::save_style_params(&self.tuner_state.params);
                vec![InputResult::Redraw]
            }
            ContextAction::Settings => {
                open_settings_popup();
                vec![InputResult::Redraw]
            }
            ContextAction::Separator => vec![InputResult::Redraw],
            ContextAction::FollowerView(view) => {
                let Some((group, _)) = &ctx.followers else {
                    return vec![InputResult::Redraw];
                };
                self.follower_views.insert(group.clone(), view); // optimistic; snapshot confirms
                vec![
                    InputResult::Redraw,
                    InputResult::Intent(IntentMsg {
                        action: ACTION_SET_FOLLOWER_VIEW.to_string(),
                        group: group.clone(),
                        value: view.as_str().to_string(),
                        ..Default::default()
                    }),
                ]
            }
            ContextAction::UnhideAll => {
                self.hidden_panes.clear(); // optimistic; snapshot confirms
                vec![
                    InputResult::Redraw,
                    InputResult::Intent(IntentMsg {
                        action: ACTION_CLEAR_HIDDEN_PANES.to_string(),
                        ..Default::default()
                    }),
                ]
            }
        }
    }

    pub(super) fn tall_pills(&self) -> bool {
        self.tuner_state.params.card_mode == CardMode::Pixel
    }

    /// Flip a pane's collapse state. Optimistic local toggle plus an intent so
    /// the daemon persists and fleet-syncs it (snapshot confirms on round-trip).
    pub fn toggle_collapse(&mut self, pid: &str) -> Vec<InputResult> {
        if !self.collapsed_panes.remove(pid) {
            self.collapsed_panes.insert(pid.to_string());
        }
        vec![
            InputResult::Redraw,
            InputResult::Intent(IntentMsg {
                action: ACTION_TOGGLE_COLLAPSED_PANE.to_string(),
                pane_id: pid.to_string(),
                ..Default::default()
            }),
        ]
    }

    /// Pane whose collapse state a double click at this position flips, or empty
    /// when the click is not on a card title.
    pub(super) fn resolve_title_click_pane(&self, mouse_row: u16, frows: &[Row]) -> String {
        let idx = mouse_row as usize + self.viewport_offset;
        match frows.get(idx) {
            // border_mid is the title of a grouped card, not a plain separator.
            Some(row)
                if row.kind == crate::state::KIND_BORDER_TOP
                    || row.kind == crate::state::KIND_BORDER_MID =>
            {
                if row.pane_id.is_empty() {
                    resolve_border_pane_id(idx, frows)
                } else {
                    row.pane_id.clone()
                }
            }
            Some(row) if is_pill(row) && self.collapsed_panes.contains(&row.pane_id) => {
                row.pane_id.clone()
            }
            _ => String::new(),
        }
    }

    pub(super) fn resolve_click_pane(&self, mouse_row: u16, frows: &[Row]) -> String {
        let row_idx = mouse_row as usize + self.viewport_offset;
        if row_idx >= frows.len() {
            return String::new();
        }
        let pid = &frows[row_idx].pane_id;
        if pid.is_empty() {
            resolve_border_pane_id(row_idx, frows)
        } else {
            pid.clone()
        }
    }

    pub(super) fn focus_main_pane(&self) {
        // No `display-message -p #{window_id}` first: bare `list-panes` already
        // resolves to the window holding $TMUX_PANE, which is this pane. Each exec
        // costs ~230ms under endpoint security, so dropping one is the whole point.
        let list_output = Command::new("tmux")
            .args([
                "list-panes",
                "-F",
                &format!("#{{pane_id}}{TMUX_FS}#{{pane_title}}"),
            ])
            .output();
        let raw = match list_output {
            Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
            _ => return,
        };
        for line in raw.lines() {
            let Some((pane_id, title)) = line.split_once(TMUX_FS) else {
                continue;
            };
            if !is_sidebar_title(title) {
                let _ = Command::new("tmux")
                    .args(["select-pane", "-t", pane_id])
                    .status();
                return;
            }
        }
    }
}
