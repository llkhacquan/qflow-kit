use serde::Deserialize;

use crate::ui::pet::PET_PRESETS;
use crate::ui::pixel::card::{CardState, PixelCfg};
use crate::ui::tuner::{
    BORDER_WEIGHT_PRESETS, BorderWeight, CARD_MODE_PRESETS, CardMode, DONE_COLOR_PRESETS,
    RAINBOW_PRESETS, SPINNER_PRESETS, StyleParams, TITLE_STYLE_PRESETS, TitleStyle,
    WORKING_COLOR_PRESETS,
};

#[derive(Deserialize, Default)]
struct ConfigFile {
    #[serde(default)]
    effects: EffectsRaw,
    #[serde(default)]
    pixel: PixelRaw,
    #[serde(default)]
    card: CardRaw,
}

#[derive(Deserialize, Default)]
struct CardRaw {
    show_git: Option<bool>,
    show_pr: Option<bool>,
    show_context: Option<bool>,
    show_intent: Option<bool>,
    show_shells: Option<bool>,
    show_subagents: Option<bool>,
    show_location: Option<bool>,
}

/// `[card]` row toggles. sidebar-go owns their effect (it builds the rows and
/// reloads on config change); this side only edits them.
#[derive(Clone, Debug, PartialEq)]
pub struct CardFlags {
    pub show_git: bool,
    pub show_pr: bool,
    pub show_context: bool,
    pub show_intent: bool,
    pub show_shells: bool,
    pub show_subagents: bool,
    pub show_location: bool,
}

// matches sidebar-go defaultConfig: a missing key means on
impl Default for CardFlags {
    fn default() -> Self {
        CardFlags {
            show_git: true,
            show_pr: true,
            show_context: true,
            show_intent: true,
            show_shells: true,
            show_subagents: true,
            show_location: true,
        }
    }
}

fn card_flags(raw: &CardRaw) -> CardFlags {
    let d = CardFlags::default();
    CardFlags {
        show_git: raw.show_git.unwrap_or(d.show_git),
        show_pr: raw.show_pr.unwrap_or(d.show_pr),
        show_context: raw.show_context.unwrap_or(d.show_context),
        show_intent: raw.show_intent.unwrap_or(d.show_intent),
        show_shells: raw.show_shells.unwrap_or(d.show_shells),
        show_subagents: raw.show_subagents.unwrap_or(d.show_subagents),
        show_location: raw.show_location.unwrap_or(d.show_location),
    }
}

#[derive(Deserialize, Default)]
struct PixelRaw {
    fps: Option<f32>,
    #[serde(default)]
    border: std::collections::HashMap<String, String>,
    #[serde(default)]
    comet: CometRaw,
    tint: Option<String>,
    group_fill: Option<String>,
    cursor_fill: Option<String>,
    ask_fill: Option<String>,
    ask_tint: Option<String>,
}

#[derive(Deserialize, Default)]
struct CometRaw {
    frames: Option<u32>,
    tail: Option<f32>,
    color: Option<String>,
    dim: Option<f32>,
}

fn parse_hex(s: &str) -> Option<[u8; 3]> {
    let h = s.strip_prefix('#').unwrap_or(s);
    if h.len() != 6 {
        return None;
    }
    let v = u32::from_str_radix(h, 16).ok()?;
    Some([(v >> 16) as u8, (v >> 8) as u8, v as u8])
}

fn pixel_cfg(raw: &PixelRaw) -> PixelCfg {
    let mut c = PixelCfg::default();
    if let Some(v) = raw.fps {
        c.fps = v.clamp(1.0, 60.0);
    }
    for state in CardState::ALL {
        if let Some(name) = raw.border.get(state.name()) {
            c.set_border(state, &name.to_lowercase());
        }
    }
    if let Some(v) = raw.comet.frames {
        c.comet_frames = v.clamp(2, 120);
    }
    if let Some(v) = raw.comet.tail {
        c.comet_tail = v.clamp(0.05, 0.9);
    }
    if let Some(v) = raw.comet.color.as_deref().and_then(parse_hex) {
        c.comet_color = v;
    }
    if let Some(v) = raw.comet.dim {
        c.comet_dim = v.clamp(0.0, 1.0);
    }
    if let Some(v) = raw.tint.as_deref().and_then(parse_hex) {
        c.tint = v;
    }
    if let Some(v) = raw.group_fill.as_deref().and_then(parse_hex) {
        c.group_fill = v;
    }
    if let Some(v) = raw.cursor_fill.as_deref().and_then(parse_hex) {
        c.cursor_fill = v;
    }
    if let Some(v) = raw.ask_fill.as_deref().and_then(parse_hex) {
        c.ask_fill = v;
    }
    if let Some(v) = raw.ask_tint.as_deref().and_then(parse_hex) {
        c.ask_tint = v;
    }
    c
}

#[derive(Deserialize, Default)]
struct EffectsRaw {
    comet_seg_len: Option<usize>,
    done_dim_hours: Option<f32>,
    idle_dim: Option<bool>,
    border_weight: Option<String>,
    title_style: Option<String>,
    spinner: Option<String>,
    working_color: Option<String>,
    done_color: Option<String>,
    rainbow: Option<String>,
    pet: Option<String>,
    card_mode: Option<String>,
}

fn read_config_file() -> Option<ConfigFile> {
    let path = config_path();
    let data = std::fs::read_to_string(&path).ok()?;
    match toml::from_str(&data) {
        Ok(c) => Some(c),
        Err(e) => {
            eprintln!("config: parse error {}: {}", path, e);
            None
        }
    }
}

pub fn load_card_flags() -> CardFlags {
    read_config_file()
        .map(|c| card_flags(&c.card))
        .unwrap_or_default()
}

pub fn load_style_params() -> StyleParams {
    read_config_file()
        .map(|cfg| style_params(&cfg))
        .unwrap_or_default()
}

fn style_params(cfg: &ConfigFile) -> StyleParams {
    let mut p = StyleParams {
        pixel: pixel_cfg(&cfg.pixel),
        ..StyleParams::default()
    };
    if let Some(v) = cfg.effects.comet_seg_len {
        p.comet_seg_len = v.clamp(4, 40);
    }
    if let Some(v) = cfg.effects.done_dim_hours {
        p.done_dim_hours = v.clamp(1.0, 48.0);
    }
    if let Some(v) = cfg.effects.idle_dim {
        p.idle_dim = v;
    }
    if let Some(ref name) = cfg.effects.border_weight {
        let lower = name.to_lowercase();
        if let Some(idx) = BORDER_WEIGHT_PRESETS
            .iter()
            .position(|n| n.to_lowercase() == lower)
        {
            p.border_weight = BorderWeight::from_idx(idx);
        }
    }
    if let Some(ref name) = cfg.effects.title_style {
        let lower = name.to_lowercase();
        if let Some(idx) = TITLE_STYLE_PRESETS
            .iter()
            .position(|n| n.to_lowercase() == lower)
        {
            p.title_style = TitleStyle::from_idx(idx);
        }
    }
    if let Some(ref name) = cfg.effects.spinner {
        let lower = name.to_lowercase();
        if let Some(idx) = SPINNER_PRESETS
            .iter()
            .position(|(n, _)| n.to_lowercase() == lower)
        {
            p.spinner_idx = idx;
        }
    }
    if let Some(ref name) = cfg.effects.working_color {
        let lower = name.to_lowercase();
        if let Some(idx) = WORKING_COLOR_PRESETS
            .iter()
            .position(|(n, _)| n.to_lowercase() == lower)
        {
            p.working_color_idx = idx;
        }
    }
    if let Some(ref name) = cfg.effects.done_color {
        let lower = name.to_lowercase();
        if let Some(idx) = DONE_COLOR_PRESETS
            .iter()
            .position(|(n, _)| n.to_lowercase() == lower)
        {
            p.done_color_idx = idx;
        }
    }
    if let Some(ref name) = cfg.effects.rainbow {
        let lower = name.to_lowercase();
        if let Some(idx) = RAINBOW_PRESETS
            .iter()
            .position(|(n, _)| n.to_lowercase() == lower)
        {
            p.rainbow_idx = idx;
        }
    }
    if let Some(ref name) = cfg.effects.pet {
        let lower = name.to_lowercase();
        if let Some(idx) = PET_PRESETS
            .iter()
            .position(|p| p.name.to_lowercase() == lower)
        {
            p.pet_idx = idx;
        }
    }
    if let Some(ref name) = cfg.effects.card_mode {
        let lower = name.to_lowercase();
        if let Some(idx) = CARD_MODE_PRESETS
            .iter()
            .position(|n| n.to_lowercase() == lower)
        {
            p.card_mode = CardMode::from_idx(idx);
        }
    }
    p
}

pub fn save_style_params(params: &StyleParams) {
    edit_config(|doc| set_effects(doc, params));
}

pub fn save_settings(params: &StyleParams, card: &CardFlags) {
    edit_config(|doc| {
        set_effects(doc, params);
        set_card(doc, card);
    });
}

fn set_card(doc: &mut toml_edit::DocumentMut, c: &CardFlags) {
    let card = doc
        .entry("card")
        .or_insert_with(|| toml_edit::Item::Table(toml_edit::Table::new()));
    if let Some(tbl) = card.as_table_mut() {
        tbl["show_git"] = toml_edit::value(c.show_git);
        tbl["show_pr"] = toml_edit::value(c.show_pr);
        tbl["show_context"] = toml_edit::value(c.show_context);
        tbl["show_intent"] = toml_edit::value(c.show_intent);
        tbl["show_shells"] = toml_edit::value(c.show_shells);
        tbl["show_subagents"] = toml_edit::value(c.show_subagents);
        tbl["show_location"] = toml_edit::value(c.show_location);
    }
}

fn set_effects(doc: &mut toml_edit::DocumentMut, params: &StyleParams) {
    let effects = doc
        .entry("effects")
        .or_insert_with(|| toml_edit::Item::Table(toml_edit::Table::new()));
    if let Some(tbl) = effects.as_table_mut() {
        tbl["comet_seg_len"] = toml_edit::value(params.comet_seg_len as i64);
        tbl["done_dim_hours"] = toml_edit::value(params.done_dim_hours as f64);
        tbl["idle_dim"] = toml_edit::value(params.idle_dim);
        tbl["border_weight"] = toml_edit::value(BORDER_WEIGHT_PRESETS[params.border_weight.idx()]);
        tbl["title_style"] = toml_edit::value(TITLE_STYLE_PRESETS[params.title_style.idx()]);
        tbl["spinner"] =
            toml_edit::value(SPINNER_PRESETS[params.spinner_idx % SPINNER_PRESETS.len()].0);
        tbl["working_color"] = toml_edit::value(
            WORKING_COLOR_PRESETS[params.working_color_idx % WORKING_COLOR_PRESETS.len()].0,
        );
        tbl["done_color"] = toml_edit::value(
            DONE_COLOR_PRESETS[params.done_color_idx % DONE_COLOR_PRESETS.len()].0,
        );
        tbl["rainbow"] =
            toml_edit::value(RAINBOW_PRESETS[params.rainbow_idx % RAINBOW_PRESETS.len()].0);
        tbl["pet"] = toml_edit::value(PET_PRESETS[params.pet_idx % PET_PRESETS.len()].name);
        tbl["card_mode"] = toml_edit::value(params.card_mode.name());
    }
}

fn edit_config(f: impl FnOnce(&mut toml_edit::DocumentMut)) {
    let path = config_path();
    let content = std::fs::read_to_string(&path).unwrap_or_default();
    let mut doc: toml_edit::DocumentMut = content.parse().unwrap_or_default();
    f(&mut doc);

    if let Some(parent) = std::path::Path::new(&path).parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    // tmp + rename: every other sidebar pane re-reads this file when its mtime
    // changes, and a truncating write hands them a half-file, which parses as
    // "no config" and silently resets that pane's whole theme.
    let tmp = format!("{}.tmp.{}", path, std::process::id());
    if let Err(e) = std::fs::write(&tmp, doc.to_string()) {
        eprintln!("config: write error {}: {}", tmp, e);
        return;
    }
    if let Err(e) = std::fs::rename(&tmp, &path) {
        eprintln!("config: rename error {}: {}", path, e);
        let _ = std::fs::remove_file(&tmp);
    }
}

pub fn config_path() -> String {
    if let Ok(p) = std::env::var("QMUX_CONFIG") {
        return p;
    }
    if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
        return format!("{}/qmux/config.toml", xdg);
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "~".to_string());
    format!("{}/.config/qmux/config.toml", home)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_effects_section() {
        let toml_str = r#"
[[workspace]]
path = "~/work"
icon = "~/"

[effects]
done_dim_hours = 12.0
comet_seg_len = 20
"#;
        let cfg: ConfigFile = toml::from_str(toml_str).unwrap();
        assert_eq!(cfg.effects.done_dim_hours, Some(12.0));
        assert_eq!(cfg.effects.comet_seg_len, Some(20));
        assert!(cfg.effects.idle_dim.is_none());
    }

    #[test]
    fn parse_pixel_section() {
        let cfg: ConfigFile = toml::from_str(
            r##"
[pixel]
fps = 500

[pixel.border]
idle = "Glow"
working = "solid"
done = "nope"

[pixel.comet]
frames = 24
tail = 0.4
color = "#102030"
dim = 0.25
"##,
        )
        .unwrap();
        let c = pixel_cfg(&cfg.pixel);
        assert_eq!(c.fps, 60.0);
        assert_eq!(c.border, ["glow", "solid", "solid", "solid", "solid"]);
        assert_eq!((c.comet_frames, c.comet_tail), (24, 0.4));
        assert_eq!(c.comet_color, [0x10, 0x20, 0x30]);
        assert_eq!(c.comet_dim, 0.25);
        let none: ConfigFile = toml::from_str("").unwrap();
        assert_eq!(pixel_cfg(&none.pixel), PixelCfg::default());
    }

    #[test]
    fn card_flags_default_on_and_round_trip() {
        let cfg: ConfigFile = toml::from_str("[card]\nshow_git = false\n").unwrap();
        let flags = card_flags(&cfg.card);
        assert!(!flags.show_git);
        assert!(flags.show_pr && flags.show_location);

        let mut doc: toml_edit::DocumentMut = "[[workspace]]\npath = \"~/w\"\n".parse().unwrap();
        let want = CardFlags {
            show_intent: false,
            ..CardFlags::default()
        };
        set_card(&mut doc, &want);
        let back: ConfigFile = toml::from_str(&doc.to_string()).unwrap();
        assert_eq!(card_flags(&back.card), want);
        assert!(doc.to_string().contains("[[workspace]]"));
    }

    #[test]
    fn random_pet_round_trips_by_name() {
        let idx = PET_PRESETS.iter().position(|p| p.name == "Random").unwrap();
        let params = StyleParams {
            pet_idx: idx,
            ..StyleParams::default()
        };
        let mut doc = toml_edit::DocumentMut::new();
        set_effects(&mut doc, &params);
        let back: ConfigFile = toml::from_str(&doc.to_string()).unwrap();
        assert_eq!(back.effects.pet.as_deref(), Some("Random"));
    }

    #[test]
    fn saved_card_mode_names_from_removed_modes_load_as_bordered() {
        let mode = |name: &str| {
            let cfg: ConfigFile =
                toml::from_str(&format!("[effects]\ncard_mode = \"{name}\"\n")).unwrap();
            style_params(&cfg).card_mode
        };
        assert_eq!(mode("Pixel"), CardMode::Pixel);
        assert_eq!(mode("Bordered"), CardMode::Bordered);
        for gone in ["Borderless", "Bar", "Slim", "Dot", "Mixed"] {
            assert_eq!(mode(gone), CardMode::Bordered, "{gone}");
        }
    }

    #[test]
    fn missing_effects_section() {
        let toml_str = r#"
[[workspace]]
path = "~/work"
"#;
        let cfg: ConfigFile = toml::from_str(toml_str).unwrap();
        assert!(cfg.effects.comet_seg_len.is_none());
    }

    #[test]
    fn defaults_when_no_file() {
        unsafe {
            std::env::set_var("QMUX_CONFIG", "/tmp/nonexistent-sidebar-rust-test.toml");
        }
        let p = load_style_params();
        unsafe {
            std::env::remove_var("QMUX_CONFIG");
        }
        assert_eq!(p.comet_seg_len, 16);
    }
}
