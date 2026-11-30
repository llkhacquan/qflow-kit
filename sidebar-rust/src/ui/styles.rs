use ratatui::style::{Color, Modifier, Style};

fn hex_to_color(hex: &str) -> Color {
    let hex = hex.trim_start_matches('#');
    let r = u8::from_str_radix(&hex[0..2], 16).unwrap_or(0);
    let g = u8::from_str_radix(&hex[2..4], 16).unwrap_or(0);
    let b = u8::from_str_radix(&hex[4..6], 16).unwrap_or(0);
    Color::Rgb(r, g, b)
}

// Catppuccin Mocha palette defaults (matching Go's defaultConfig)
pub const PEACH_HEX: &str = "#FAB387";
pub const GREEN_HEX: &str = "#A6E3A1";
pub const YELLOW_HEX: &str = "#F9E2AF";
pub const RED_HEX: &str = "#F38BA8";
pub const BLUE_HEX: &str = "#89B4FA";
pub const MAUVE_HEX: &str = "#CBA6F7";
pub const DIM_HEX: &str = "#6C7086";
pub const LAVENDER_HEX: &str = "#B4BEFE";
pub const SURFACE0_HEX: &str = "#313244";

pub const RAINBOW_HEX: &[&str] = &[
    "#F38BA8", "#FAB387", "#F9E2AF", "#A6E3A1", "#94E2D5", "#89B4FA", "#CBA6F7",
];

pub struct Theme {
    pub peach: Color,
    pub green: Color,
    pub yellow: Color,
    pub red: Color,
    pub blue: Color,
    pub dim: Color,
    pub lavender: Color,
    pub rainbow: Vec<Color>,

    // Pre-built styles
    pub border_dim: Style,
    pub active_title: Style,
    pub border_peach: Style,
    pub border_cursor: Style,
    pub peach_bold: Style,
    pub enter_mark: Style,
    pub border_march: Style,

    pub session: Style,
    pub intent: Style,
    pub intent_dim: Style,
    pub location: Style,
    pub git: Style,
    pub preview: Style,
    pub footer: Style,

    pub cursor_body: Style,
    pub cursor_preview: Style,

    pub menu_title: Style,
    pub menu_visible: Style,
    pub search_prompt: Style,
    pub config_btn: Style,
    pub surface0: Color,
}

impl Default for Theme {
    fn default() -> Self {
        Self::new()
    }
}

impl Theme {
    pub fn new() -> Self {
        let peach = hex_to_color(PEACH_HEX);
        let green = hex_to_color(GREEN_HEX);
        let yellow = hex_to_color(YELLOW_HEX);
        let red = hex_to_color(RED_HEX);
        let blue = hex_to_color(BLUE_HEX);
        let mauve = hex_to_color(MAUVE_HEX);
        let dim = hex_to_color(DIM_HEX);
        let lavender = hex_to_color(LAVENDER_HEX);
        let surface0 = hex_to_color(SURFACE0_HEX);
        let rainbow: Vec<Color> = RAINBOW_HEX.iter().map(|h| hex_to_color(h)).collect();

        Theme {
            peach,
            green,
            yellow,
            red,
            blue,
            dim,
            lavender,
            rainbow: rainbow.clone(),

            border_dim: Style::default().fg(dim),
            active_title: Style::default().fg(blue).add_modifier(Modifier::BOLD),
            border_peach: Style::default().fg(peach),
            border_cursor: Style::default().fg(mauve).add_modifier(Modifier::BOLD),
            peach_bold: Style::default().fg(peach).add_modifier(Modifier::BOLD),
            enter_mark: Style::default().fg(yellow).add_modifier(Modifier::BOLD),
            border_march: Style::default().fg(lavender).add_modifier(Modifier::BOLD),

            session: Style::default().add_modifier(Modifier::BOLD),
            intent: Style::default(),
            intent_dim: Style::default().add_modifier(Modifier::DIM | Modifier::ITALIC),
            location: Style::default().add_modifier(Modifier::DIM),
            git: Style::default().add_modifier(Modifier::DIM),
            preview: Style::default().add_modifier(Modifier::DIM | Modifier::ITALIC),
            footer: Style::default().add_modifier(Modifier::DIM),

            cursor_body: Style::default().fg(mauve),
            cursor_preview: Style::default().fg(mauve).add_modifier(Modifier::ITALIC),

            menu_title: Style::default().fg(lavender).add_modifier(Modifier::BOLD),
            menu_visible: Style::default().fg(green),
            search_prompt: Style::default().fg(mauve),
            config_btn: Style::default().fg(lavender),
            surface0,
        }
    }

    pub fn rainbow_style(&self, frame: usize) -> Style {
        if self.rainbow.is_empty() {
            return self.border_march;
        }
        let idx = frame % self.rainbow.len();
        Style::default().fg(self.rainbow[idx])
    }

    /// Breathing pulse for an active-but-idle card border: the lavender frame
    /// slowly fades between a dimmed and a full-bright shade. Floor keeps it
    /// clearly lavender at the trough so it never reads as an idle card.
    pub fn active_breathing_style(&self, frame: usize) -> Style {
        // ~3s cycle at the ~150ms idle animation tick (~20 frames per cycle).
        const CYCLE_FRAMES: f32 = 20.0;
        let phase = (frame as f32 / CYCLE_FRAMES) * std::f32::consts::TAU;
        // Full-amplitude sine in [0,1]. Trough = muted lavender (clearly dimmer
        // than the bright peak), peak = near-white glow, for a visible swing.
        let t = 0.5 + 0.5 * phase.sin();
        let lo = lerp_color(self.dim, self.lavender, 0.35);
        let hi = Color::Rgb(0xE6, 0xE9, 0xFF);
        let color = lerp_color(lo, hi, t);
        Style::default().fg(color).add_modifier(Modifier::BOLD)
    }
}

pub fn lerp_color(from: Color, to: Color, t: f32) -> Color {
    match (from, to) {
        (Color::Rgb(r1, g1, b1), Color::Rgb(r2, g2, b2)) => Color::Rgb(
            (r1 as f32 + (r2 as f32 - r1 as f32) * t) as u8,
            (g1 as f32 + (g2 as f32 - g1 as f32) * t) as u8,
            (b1 as f32 + (b2 as f32 - b1 as f32) * t) as u8,
        ),
        (_, to) => to,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_parsing() {
        assert_eq!(hex_to_color("#FAB387"), Color::Rgb(0xFA, 0xB3, 0x87));
        assert_eq!(hex_to_color("89B4FA"), Color::Rgb(0x89, 0xB4, 0xFA));
    }

    #[test]
    fn theme_defaults_non_empty_rainbow() {
        let t = Theme::new();
        assert_eq!(t.rainbow.len(), 7);
    }
}
