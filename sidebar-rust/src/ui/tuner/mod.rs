use ratatui::style::Color;

use super::pet::{self, PET_PRESETS, PetStatus};
use super::spinner::MARCH_SEGMENT_LEN;

mod demo;

pub use self::demo::render_demo_card;

pub const DEMO_CARD_HEIGHT: usize = 5;

pub const SPINNER_PRESETS: &[(&str, &[char])] = &[
    (
        // 3-dot-tall snake: a 2x3 braille block (dots 1-6) with the "hole"
        // travelling clockwise around the perimeter. Deliberately avoids the
        // bottom row (dots 7/8) so the glyph is only 3 dots high, not 4.
        "Braille",
        &[
            '\u{283E}', '\u{2837}', '\u{282F}', '\u{281F}', '\u{283B}', '\u{283D}',
        ],
    ),
    (
        "Sparkle",
        &[
            '\u{2726}', '\u{2727}', '\u{2736}', '\u{2737}', '\u{2738}', '\u{2739}', '\u{273A}',
            '\u{2738}', '\u{2737}', '\u{2736}', '\u{2727}',
        ],
    ),
    (
        "Dot",
        &[
            '\u{2801}', '\u{2808}', '\u{2810}', '\u{2820}', '\u{2880}', '\u{2840}', '\u{2804}',
            '\u{2802}',
        ],
    ),
    (
        "Arrow",
        &[
            '\u{2190}', '\u{2196}', '\u{2191}', '\u{2197}', '\u{2192}', '\u{2198}', '\u{2193}',
            '\u{2199}',
        ],
    ),
    (
        "Moon",
        &[
            '\u{1F311}',
            '\u{1F312}',
            '\u{1F313}',
            '\u{1F314}',
            '\u{1F315}',
            '\u{1F316}',
            '\u{1F317}',
            '\u{1F318}',
        ],
    ),
    (
        "Clock",
        &[
            '\u{1F550}',
            '\u{1F551}',
            '\u{1F552}',
            '\u{1F553}',
            '\u{1F554}',
            '\u{1F555}',
            '\u{1F556}',
            '\u{1F557}',
            '\u{1F558}',
            '\u{1F559}',
            '\u{1F55A}',
            '\u{1F55B}',
        ],
    ),
    (
        "Pulse",
        &[
            '\u{22C5}', '\u{2219}', '\u{2022}', '\u{25CF}', '\u{2022}', '\u{2219}',
        ],
    ),
    ("Circle", &['\u{25D0}', '\u{25D3}', '\u{25D1}', '\u{25D2}']),
    (
        "Bounce",
        &[
            '\u{2581}', '\u{2582}', '\u{2583}', '\u{2584}', '\u{2585}', '\u{2586}', '\u{2587}',
            '\u{2588}', '\u{2587}', '\u{2586}', '\u{2585}', '\u{2584}', '\u{2583}', '\u{2582}',
        ],
    ),
];

pub const WORKING_COLOR_PRESETS: &[(&str, &str)] = &[
    ("Green", "#A6E3A1"),
    ("Teal", "#94E2D5"),
    ("Blue", "#89B4FA"),
    ("Lavender", "#B4BEFE"),
    ("Mauve", "#CBA6F7"),
    ("Peach", "#FAB387"),
    ("Yellow", "#F9E2AF"),
    ("Sky", "#89DCEB"),
];

pub const DONE_COLOR_PRESETS: &[(&str, &str)] = &[
    ("Lavender", "#B4BEFE"),
    ("Blue", "#89B4FA"),
    ("Green", "#A6E3A1"),
    ("Mauve", "#CBA6F7"),
    ("Peach", "#FAB387"),
    ("Yellow", "#F9E2AF"),
    ("Teal", "#94E2D5"),
    ("Dim", "#6C7086"),
];

pub const RAINBOW_PRESETS: &[(&str, &[&str])] = &[
    (
        "Catppuccin",
        &[
            "#F38BA8", "#FAB387", "#F9E2AF", "#A6E3A1", "#94E2D5", "#89B4FA", "#CBA6F7",
        ],
    ),
    (
        "Warm",
        &[
            "#F38BA8", "#FAB387", "#F9E2AF", "#E8A2AF", "#F28FAD", "#F5C2E7", "#CBA6F7",
        ],
    ),
    (
        "Cool",
        &[
            "#94E2D5", "#89B4FA", "#74C7EC", "#89DCEB", "#B4BEFE", "#CBA6F7", "#A6E3A1",
        ],
    ),
    (
        "Mono",
        &[
            "#BAC2DE", "#A6ADC8", "#9399B2", "#7F849C", "#6C7086", "#585B70", "#45475A",
        ],
    ),
    (
        "Fire",
        &[
            "#F38BA8", "#FAB387", "#F9E2AF", "#FAB387", "#F38BA8", "#EB6F92", "#C4A7E7",
        ],
    ),
];

fn hex_to_color(hex: &str) -> Color {
    let hex = hex.trim_start_matches('#');
    let r = u8::from_str_radix(&hex[0..2], 16).unwrap_or(0);
    let g = u8::from_str_radix(&hex[2..4], 16).unwrap_or(0);
    let b = u8::from_str_radix(&hex[4..6], 16).unwrap_or(0);
    Color::Rgb(r, g, b)
}

pub const CARD_MODE_PRESETS: &[&str] = &["Bordered", "Pixel"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CardMode {
    #[default]
    Bordered,
    Pixel,
}

impl CardMode {
    pub fn from_idx(idx: usize) -> Self {
        match idx % CARD_MODE_PRESETS.len() {
            1 => CardMode::Pixel,
            _ => CardMode::Bordered,
        }
    }

    pub fn idx(self) -> usize {
        match self {
            CardMode::Bordered => 0,
            CardMode::Pixel => 1,
        }
    }

    pub fn name(self) -> &'static str {
        CARD_MODE_PRESETS[self.idx()]
    }
}

pub const BORDER_WEIGHT_PRESETS: &[&str] = &["Thin", "Thick", "Double"];
pub const TITLE_STYLE_PRESETS: &[&str] = &["Bold", "Normal", "Italic", "Bold+Italic"];

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum TitleStyle {
    #[default]
    Bold,
    Normal,
    Italic,
    BoldItalic,
}

impl TitleStyle {
    pub fn from_idx(idx: usize) -> Self {
        match idx % TITLE_STYLE_PRESETS.len() {
            1 => TitleStyle::Normal,
            2 => TitleStyle::Italic,
            3 => TitleStyle::BoldItalic,
            _ => TitleStyle::Bold,
        }
    }

    pub fn idx(self) -> usize {
        match self {
            TitleStyle::Bold => 0,
            TitleStyle::Normal => 1,
            TitleStyle::Italic => 2,
            TitleStyle::BoldItalic => 3,
        }
    }

    pub fn modifier(self) -> ratatui::style::Modifier {
        use ratatui::style::Modifier;
        match self {
            TitleStyle::Bold => Modifier::BOLD,
            TitleStyle::Normal => Modifier::empty(),
            TitleStyle::Italic => Modifier::ITALIC,
            TitleStyle::BoldItalic => Modifier::BOLD | Modifier::ITALIC,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum BorderWeight {
    #[default]
    Thin,
    Thick,
    Double,
}

impl BorderWeight {
    pub fn from_idx(idx: usize) -> Self {
        match idx % BORDER_WEIGHT_PRESETS.len() {
            1 => BorderWeight::Thick,
            2 => BorderWeight::Double,
            _ => BorderWeight::Thin,
        }
    }

    pub fn idx(self) -> usize {
        match self {
            BorderWeight::Thin => 0,
            BorderWeight::Thick => 1,
            BorderWeight::Double => 2,
        }
    }

    pub fn upgrade_rune(self, r: char) -> char {
        match self {
            BorderWeight::Thin => r,
            BorderWeight::Thick => crate::ui::decorators::thicken_border_rune(r),
            BorderWeight::Double => crate::ui::decorators::active_border_rune(r),
        }
    }
}

#[derive(Clone, PartialEq)]
pub struct StyleParams {
    pub comet_seg_len: usize,
    pub done_dim_hours: f32,
    pub idle_dim: bool,
    pub border_weight: BorderWeight,
    pub title_style: TitleStyle,
    pub spinner_idx: usize,
    pub working_color_idx: usize,
    pub done_color_idx: usize,
    pub rainbow_idx: usize,
    pub pet_idx: usize,
    pub card_mode: CardMode,
    pub pixel: crate::ui::pixel::card::PixelCfg,
}

impl Default for StyleParams {
    fn default() -> Self {
        StyleParams {
            comet_seg_len: MARCH_SEGMENT_LEN,
            done_dim_hours: 24.0,
            idle_dim: true,
            border_weight: BorderWeight::Thick,
            title_style: TitleStyle::Bold,
            spinner_idx: 0,
            working_color_idx: 0,
            done_color_idx: 0,
            rainbow_idx: 0,
            pet_idx: 0,
            card_mode: CardMode::Bordered,
            pixel: Default::default(),
        }
    }
}

impl StyleParams {
    pub fn spinner_frame(&self, frame: usize) -> char {
        let preset = &SPINNER_PRESETS[self.spinner_idx % SPINNER_PRESETS.len()].1;
        preset[frame % preset.len()]
    }

    pub fn working_color(&self) -> Color {
        let idx = self.working_color_idx % WORKING_COLOR_PRESETS.len();
        hex_to_color(WORKING_COLOR_PRESETS[idx].1)
    }

    pub fn done_color(&self) -> Color {
        let idx = self.done_color_idx % DONE_COLOR_PRESETS.len();
        hex_to_color(DONE_COLOR_PRESETS[idx].1)
    }

    pub fn pet_frame(&self, frame: usize, status: PetStatus) -> Option<&'static [&'static str; 3]> {
        pet::pet_frame(self.pet_idx, frame, status)
    }

    pub fn pet_name(&self) -> &'static str {
        PET_PRESETS[self.pet_idx % PET_PRESETS.len()].name
    }

    pub fn has_pet(&self) -> bool {
        pet::pet_has(self.pet_idx)
    }

    pub fn pet_max_width(&self) -> usize {
        pet::pet_max_width(self.pet_idx)
    }

    pub fn rainbow_colors(&self) -> Vec<Color> {
        let idx = self.rainbow_idx % RAINBOW_PRESETS.len();
        RAINBOW_PRESETS[idx]
            .1
            .iter()
            .map(|h| hex_to_color(h))
            .collect()
    }
}

pub struct TunerState {
    pub params: StyleParams,
    pub preview_active: bool,
    pub preview_working: bool,
    pub preview_done: bool,
    pub preview_asking: bool,
}

impl Default for TunerState {
    fn default() -> Self {
        Self::new()
    }
}

impl TunerState {
    pub fn new() -> Self {
        TunerState {
            params: StyleParams::default(),
            preview_active: true,
            preview_working: true,
            preview_done: false,
            preview_asking: false,
        }
    }
}

pub struct DemoCardData {
    pub intent: String,
    pub location: String,
    pub git: String,
}

impl DemoCardData {
    pub fn fallback() -> Self {
        DemoCardData {
            intent: " \u{10E9D1} demo session".to_string(),
            location: "  main:sidebar-rust".to_string(),
            git: "  main \u{e725} sidebar-rust".to_string(),
        }
    }
}
