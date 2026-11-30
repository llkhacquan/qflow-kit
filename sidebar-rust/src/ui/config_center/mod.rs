use crossterm::event::{KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind};

use crate::config::CardFlags;
use crate::ui::pet::PET_PRESETS;
use crate::ui::tuner::{
    BORDER_WEIGHT_PRESETS, BorderWeight, CARD_MODE_PRESETS, CardMode, DONE_COLOR_PRESETS,
    RAINBOW_PRESETS, SPINNER_PRESETS, StyleParams, TITLE_STYLE_PRESETS, TitleStyle,
    WORKING_COLOR_PRESETS,
};

mod widget;

pub use self::widget::{Areas, ConfigCenterWidget, VALUE_COL, areas, value_width};

#[derive(Clone, PartialEq)]
pub struct Settings {
    pub style: StyleParams,
    pub card: CardFlags,
}

impl Settings {
    pub fn load() -> Self {
        Settings {
            style: crate::config::load_style_params(),
            card: crate::config::load_card_flags(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Param {
    CardMode,
    BorderWeight,
    TitleStyle,
    Pet,
    Spinner,
    WorkingColor,
    DoneColor,
    Rainbow,
    DoneDimHours,
    CometLen,
    ShowGit,
    ShowPr,
    ShowContext,
    ShowIntent,
    ShowShells,
    ShowSubagents,
    ShowLocation,
}

pub const SECTIONS: &[(&str, &[Param])] = &[
    (
        "Look",
        &[
            Param::CardMode,
            Param::BorderWeight,
            Param::TitleStyle,
            Param::Pet,
            Param::Spinner,
        ],
    ),
    (
        "Status colors",
        &[
            Param::WorkingColor,
            Param::DoneColor,
            Param::Rainbow,
            Param::DoneDimHours,
        ],
    ),
    ("Motion", &[Param::CometLen]),
    (
        "Card rows",
        &[
            Param::ShowGit,
            Param::ShowPr,
            Param::ShowContext,
            Param::ShowIntent,
            Param::ShowShells,
            Param::ShowSubagents,
            Param::ShowLocation,
        ],
    ),
];

fn cycle(i: usize, n: usize, d: i32) -> usize {
    (i as i32 + d).rem_euclid(n as i32) as usize
}

fn step(d: i32) -> i32 {
    if d < 0 { -1 } else { 1 }
}

impl Param {
    pub fn all() -> impl Iterator<Item = Param> {
        SECTIONS.iter().flat_map(|(_, ps)| ps.iter().copied())
    }

    pub fn label(self) -> &'static str {
        match self {
            Param::CardMode => "Card mode",
            Param::BorderWeight => "Border weight",
            Param::TitleStyle => "Title style",
            Param::Pet => "Pet",
            Param::Spinner => "Spinner",
            Param::WorkingColor => "Working color",
            Param::DoneColor => "Done color",
            Param::Rainbow => "Gradient",
            Param::DoneDimHours => "Dim done after",
            Param::CometLen => "Comet length",
            Param::ShowGit => "Git branch",
            Param::ShowPr => "PR status",
            Param::ShowContext => "Context bar",
            Param::ShowIntent => "Intent line",
            Param::ShowShells => "Shells",
            Param::ShowSubagents => "Subagents",
            Param::ShowLocation => "Location",
        }
    }

    fn flag_mut(self, s: &mut Settings) -> Option<&mut bool> {
        match self {
            Param::ShowGit => Some(&mut s.card.show_git),
            Param::ShowPr => Some(&mut s.card.show_pr),
            Param::ShowContext => Some(&mut s.card.show_context),
            Param::ShowIntent => Some(&mut s.card.show_intent),
            Param::ShowShells => Some(&mut s.card.show_shells),
            Param::ShowSubagents => Some(&mut s.card.show_subagents),
            Param::ShowLocation => Some(&mut s.card.show_location),
            _ => None,
        }
    }

    /// Pixel cards redraw the whole card as an image, so the text border and
    /// title settings never reach the screen there.
    pub fn applies(self, mode: CardMode) -> bool {
        match self {
            Param::BorderWeight | Param::CometLen | Param::Rainbow => mode == CardMode::Bordered,
            Param::TitleStyle => mode != CardMode::Pixel,
            _ => true,
        }
    }

    pub fn is_toggle(self) -> bool {
        self.flag_mut(&mut Settings {
            style: StyleParams::default(),
            card: CardFlags::default(),
        })
        .is_some()
    }

    pub fn value(self, s: &Settings) -> String {
        let st = &s.style;
        match self {
            Param::CardMode => st.card_mode.name().to_string(),
            Param::BorderWeight => BORDER_WEIGHT_PRESETS[st.border_weight.idx()].to_string(),
            Param::TitleStyle => TITLE_STYLE_PRESETS[st.title_style.idx()].to_string(),
            Param::Pet => st.pet_name().to_string(),
            Param::Spinner => SPINNER_PRESETS[st.spinner_idx % SPINNER_PRESETS.len()]
                .0
                .to_string(),
            Param::WorkingColor => WORKING_COLOR_PRESETS
                [st.working_color_idx % WORKING_COLOR_PRESETS.len()]
            .0
            .to_string(),
            Param::DoneColor => DONE_COLOR_PRESETS[st.done_color_idx % DONE_COLOR_PRESETS.len()]
                .0
                .to_string(),
            Param::Rainbow => RAINBOW_PRESETS[st.rainbow_idx % RAINBOW_PRESETS.len()]
                .0
                .to_string(),
            Param::DoneDimHours => format!("{:.0}h", st.done_dim_hours),
            Param::CometLen => st.comet_seg_len.to_string(),
            _ => {
                let on = self.flag_mut(&mut s.clone()).is_some_and(|b| *b);
                if on { "on" } else { "off" }.to_string()
            }
        }
    }

    pub fn adjust(self, s: &mut Settings, d: i32) {
        if let Some(b) = self.flag_mut(s) {
            *b = !*b;
            return;
        }
        let st = &mut s.style;
        let d = step(d);
        match self {
            Param::CardMode => {
                st.card_mode =
                    CardMode::from_idx(cycle(st.card_mode.idx(), CARD_MODE_PRESETS.len(), d))
            }
            Param::BorderWeight => {
                st.border_weight = BorderWeight::from_idx(cycle(
                    st.border_weight.idx(),
                    BORDER_WEIGHT_PRESETS.len(),
                    d,
                ))
            }
            Param::TitleStyle => {
                st.title_style =
                    TitleStyle::from_idx(cycle(st.title_style.idx(), TITLE_STYLE_PRESETS.len(), d))
            }
            Param::Pet => st.pet_idx = cycle(st.pet_idx, PET_PRESETS.len(), d),
            Param::Spinner => st.spinner_idx = cycle(st.spinner_idx, SPINNER_PRESETS.len(), d),
            Param::WorkingColor => {
                st.working_color_idx = cycle(st.working_color_idx, WORKING_COLOR_PRESETS.len(), d)
            }
            Param::DoneColor => {
                st.done_color_idx = cycle(st.done_color_idx, DONE_COLOR_PRESETS.len(), d)
            }
            Param::Rainbow => st.rainbow_idx = cycle(st.rainbow_idx, RAINBOW_PRESETS.len(), d),
            Param::DoneDimHours => {
                st.done_dim_hours = (st.done_dim_hours + 2.0 * d as f32).clamp(1.0, 48.0)
            }
            Param::CometLen => {
                st.comet_seg_len = (st.comet_seg_len as i32 + 2 * d).clamp(4, 40) as usize
            }
            _ => {}
        }
    }

    pub fn copy(self, from: &Settings, to: &mut Settings) {
        if let Some(v) = self.flag_mut(&mut from.clone()).map(|b| *b) {
            if let Some(b) = self.flag_mut(to) {
                *b = v;
            }
            return;
        }
        let (f, t) = (&from.style, &mut to.style);
        match self {
            Param::CardMode => t.card_mode = f.card_mode,
            Param::BorderWeight => t.border_weight = f.border_weight,
            Param::TitleStyle => t.title_style = f.title_style,
            Param::Pet => t.pet_idx = f.pet_idx,
            Param::Spinner => t.spinner_idx = f.spinner_idx,
            Param::WorkingColor => t.working_color_idx = f.working_color_idx,
            Param::DoneColor => t.done_color_idx = f.done_color_idx,
            Param::Rainbow => t.rainbow_idx = f.rainbow_idx,
            Param::DoneDimHours => t.done_dim_hours = f.done_dim_hours,
            Param::CometLen => t.comet_seg_len = f.comet_seg_len,
            _ => {}
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Continue,
    Save,
    Discard,
}

pub struct ConfigCenter {
    pub saved: Settings,
    pub draft: Settings,
    pub section: usize,
    pub row: usize,
    pub confirm_discard: bool,
    pub frame: usize,
}

impl ConfigCenter {
    pub fn new(saved: Settings) -> Self {
        ConfigCenter {
            draft: saved.clone(),
            saved,
            section: 0,
            row: 0,
            confirm_discard: false,
            frame: 0,
        }
    }

    pub fn params(&self) -> &'static [Param] {
        SECTIONS[self.section].1
    }

    pub fn current(&self) -> Param {
        self.params()[self.row]
    }

    /// Compared by displayed value: a float nudged back to where it started
    /// can differ in the last bit and must not count as a change.
    pub fn changed(&self, p: Param) -> bool {
        p.value(&self.saved) != p.value(&self.draft)
    }

    pub fn changes(&self) -> usize {
        Param::all().filter(|p| self.changed(*p)).count()
    }

    pub fn section_changes(&self, i: usize) -> usize {
        SECTIONS[i].1.iter().filter(|p| self.changed(**p)).count()
    }

    /// Changed params laid over a fresh read of the file, so a setting another
    /// sidebar wrote while the popup was open survives the save.
    pub fn merged_onto(&self, mut fresh: Settings) -> Settings {
        for p in Param::all().filter(|p| self.changed(*p)) {
            p.copy(&self.draft, &mut fresh);
        }
        fresh
    }

    fn select_section(&mut self, i: usize) {
        self.section = i % SECTIONS.len();
        self.row = 0;
    }

    fn move_row(&mut self, d: i32) {
        self.row = cycle(self.row, self.params().len(), d);
    }

    fn adjust(&mut self, d: i32) {
        self.current().adjust(&mut self.draft, d);
        self.confirm_discard = false;
    }

    fn close(&mut self) -> Outcome {
        if self.changes() > 0 && !self.confirm_discard {
            self.confirm_discard = true;
            Outcome::Continue
        } else {
            Outcome::Discard
        }
    }

    pub fn handle_key(&mut self, key: KeyEvent) -> Outcome {
        if key.code == KeyCode::Char('c') && key.modifiers.contains(KeyModifiers::CONTROL) {
            return Outcome::Discard;
        }
        if self.confirm_discard {
            match key.code {
                KeyCode::Char('y') => return Outcome::Discard,
                KeyCode::Char('n') | KeyCode::Esc => self.confirm_discard = false,
                _ => {}
            }
            return Outcome::Continue;
        }
        match key.code {
            KeyCode::Char('j') | KeyCode::Down => self.move_row(1),
            KeyCode::Char('k') | KeyCode::Up => self.move_row(-1),
            KeyCode::Char('l') | KeyCode::Right | KeyCode::Char(' ') => self.adjust(1),
            KeyCode::Char('h') | KeyCode::Left => self.adjust(-1),
            KeyCode::Tab => self.select_section(self.section + 1),
            KeyCode::BackTab => self.select_section(self.section + SECTIONS.len() - 1),
            KeyCode::Char('r') => {
                let p = self.current();
                p.copy(&self.saved, &mut self.draft);
            }
            KeyCode::Enter => return Outcome::Save,
            KeyCode::Esc | KeyCode::Char('q') => return self.close(),
            _ => {}
        }
        Outcome::Continue
    }

    pub fn handle_mouse(&mut self, m: MouseEvent, a: &Areas) -> Outcome {
        let inside = |r: ratatui::layout::Rect| {
            m.column >= r.x && m.column < r.right() && m.row >= r.y && m.row < r.bottom()
        };
        match m.kind {
            MouseEventKind::ScrollDown => self.move_row(1),
            MouseEventKind::ScrollUp => self.move_row(-1),
            MouseEventKind::Down(MouseButton::Left) if self.confirm_discard => {}
            MouseEventKind::Down(MouseButton::Left) if inside(a.sections) => {
                let i = (m.row - a.sections.y) as usize;
                if i < SECTIONS.len() {
                    self.select_section(i);
                }
            }
            MouseEventKind::Down(MouseButton::Left) if inside(a.params) => {
                let i = (m.row - a.params.y) as usize;
                if i >= self.params().len() {
                    return Outcome::Continue;
                }
                self.row = i;
                let p = self.current();
                if p.is_toggle() {
                    self.adjust(1);
                    return Outcome::Continue;
                }
                let left = a.params.x + VALUE_COL;
                let right = left + value_width(p, &self.draft) as u16;
                if (left..left + 2).contains(&m.column) {
                    self.adjust(-1);
                } else if (right.saturating_sub(2)..right).contains(&m.column) {
                    self.adjust(1);
                }
            }
            _ => {}
        }
        Outcome::Continue
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crossterm::event::KeyEventState;

    fn key(c: KeyCode) -> KeyEvent {
        KeyEvent {
            code: c,
            modifiers: KeyModifiers::NONE,
            kind: crossterm::event::KeyEventKind::Press,
            state: KeyEventState::NONE,
        }
    }

    fn center() -> ConfigCenter {
        ConfigCenter::new(Settings {
            style: StyleParams::default(),
            card: CardFlags::default(),
        })
    }

    #[test]
    fn every_param_changes_and_resets() {
        for p in Param::all() {
            let mut cc = center();
            p.adjust(&mut cc.draft, 1);
            assert!(cc.changed(p), "{p:?} did not change");
            assert_eq!(cc.changes(), 1, "{p:?} touched another param");
            p.copy(&cc.saved.clone(), &mut cc.draft);
            assert_eq!(cc.changes(), 0, "{p:?} did not reset");
        }
    }

    #[test]
    fn float_nudged_back_is_not_a_change() {
        let mut cc = center();
        for _ in 0..3 {
            Param::DoneDimHours.adjust(&mut cc.draft, 1);
        }
        for _ in 0..3 {
            Param::DoneDimHours.adjust(&mut cc.draft, -1);
        }
        assert_eq!(cc.changes(), 0);
    }

    #[test]
    fn pixel_mode_marks_text_border_settings_inert() {
        assert!(!Param::BorderWeight.applies(CardMode::Pixel));
        assert!(!Param::TitleStyle.applies(CardMode::Pixel));
        assert!(Param::Spinner.applies(CardMode::Pixel));
        assert!(Param::Pet.applies(CardMode::Pixel));
        assert!(Param::BorderWeight.applies(CardMode::Bordered));
    }

    #[test]
    fn esc_with_changes_asks_first() {
        let mut cc = center();
        assert_eq!(cc.handle_key(key(KeyCode::Char('l'))), Outcome::Continue);
        assert_eq!(cc.handle_key(key(KeyCode::Esc)), Outcome::Continue);
        assert!(cc.confirm_discard);
        assert_eq!(cc.handle_key(key(KeyCode::Char('n'))), Outcome::Continue);
        assert!(!cc.confirm_discard);
        cc.handle_key(key(KeyCode::Esc));
        assert_eq!(cc.handle_key(key(KeyCode::Char('y'))), Outcome::Discard);
    }

    #[test]
    fn esc_without_changes_closes() {
        assert_eq!(center().handle_key(key(KeyCode::Esc)), Outcome::Discard);
    }

    #[test]
    fn tab_wraps_sections_and_resets_row() {
        let mut cc = center();
        cc.handle_key(key(KeyCode::Char('j')));
        cc.handle_key(key(KeyCode::BackTab));
        assert_eq!((cc.section, cc.row), (SECTIONS.len() - 1, 0));
        cc.handle_key(key(KeyCode::Tab));
        assert_eq!(cc.section, 0);
    }

    #[test]
    fn save_keeps_settings_changed_elsewhere() {
        let mut cc = center();
        cc.handle_key(key(KeyCode::Char('l')));
        let mut fresh = cc.saved.clone();
        fresh.style.pet_idx = 3;
        fresh.card.show_git = false;
        let out = cc.merged_onto(fresh);
        assert_eq!(out.style.card_mode, cc.draft.style.card_mode);
        assert_eq!(out.style.pet_idx, 3);
        assert!(!out.card.show_git);
    }
}
