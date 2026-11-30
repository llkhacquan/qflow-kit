use std::hash::{DefaultHasher, Hash};

use super::canvas::{Canvas, FontRole, Rgb, rgba};
use super::layer::Layer;

pub const SEGMENTS: u32 = 20;
const EMPTY: Rgb = [0x3a, 0x3f, 0x47];
const GREEN: Rgb = [0xa6, 0xe3, 0xa1];
const YELLOW: Rgb = [0xf9, 0xe2, 0xaf];
const RED: Rgb = [0xf3, 0x8b, 0xa8];
const SEGMENT_FILL: f32 = 0.7;
const BAR_TOP: f32 = 0.34;
const BAR_H: f32 = 0.32;
const PCT_GAP: f32 = 0.6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Usage {
    pub used: u64,
    pub size: u64,
}

impl Usage {
    pub fn pct(self) -> u8 {
        if self.size == 0 {
            return 0;
        }
        ((self.used * 100 + self.size / 2) / self.size).min(100) as u8
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Tier {
    Green,
    Yellow,
    Red,
}

impl Tier {
    pub fn parse(wire: &str) -> Self {
        match wire {
            "red" => Tier::Red,
            "yellow" => Tier::Yellow,
            _ => Tier::Green,
        }
    }

    pub fn rgb(self) -> Rgb {
        match self {
            Tier::Green => GREEN,
            Tier::Yellow => YELLOW,
            Tier::Red => RED,
        }
    }
}

pub const METER_GLYPH: char = '\u{F0F85}';
pub const METER_MIN_TITLE: usize = 8;

pub fn meter(used: u64, tier: &str) -> Option<(Tier, String)> {
    let t = Tier::parse(tier);
    if t == Tier::Green {
        return None;
    }
    let label = if used >= 1_000_000 {
        format!("{:.1}M", used as f64 / 1e6)
    } else {
        format!("{}k", used / 1_000)
    };
    Some((t, label))
}

fn tokens(s: &str) -> Option<u64> {
    let (n, unit) = s.split_at(s.len().checked_sub(1)?);
    let n: u64 = n.parse().ok()?;
    match unit {
        "k" => Some(n * 1_000),
        "M" => Some(n * 1_000_000),
        _ => None,
    }
}

fn usage(part: &str) -> Option<Usage> {
    let part = part.trim();
    let part = match part.split_once(' ') {
        Some((dot, rest)) if !dot.is_ascii() => rest,
        _ => part,
    };
    let (used, size) = part.split_once('/')?;
    let size = tokens(size)?;
    (size > 0).then_some(Usage {
        used: tokens(used)?,
        size,
    })
}

pub fn split_usage(rest: &str) -> Option<(Usage, String)> {
    let body = rest.strip_prefix("· ").unwrap_or(rest);
    let parts: Vec<&str> = body.split(" · ").collect();
    let i = parts.iter().position(|p| usage(p).is_some())?;
    let found = usage(parts[i])?;
    let others: Vec<&str> = parts
        .iter()
        .enumerate()
        .filter_map(|(j, p)| (j != i).then_some(*p))
        .collect();
    let left = if others.is_empty() {
        String::new()
    } else {
        format!("· {}", others.join(" · "))
    };
    Some((found, left))
}

#[derive(Clone, Debug)]
pub struct ContextBar {
    pub usage: Usage,
    pub tier: Tier,
    pub x: f32,
    pub row: f32,
    pub bar_w: f32,
    pub pct_w: f32,
    pub text_size: f32,
    pub baseline: f32,
}

impl ContextBar {
    pub fn filled(&self) -> u32 {
        (u32::from(self.usage.pct()) * SEGMENTS + 50) / 100
    }

    pub fn end(&self) -> f32 {
        self.x + self.bar_w + PCT_GAP + self.pct_w
    }

    pub fn segment_color(&self, i: u32) -> Rgb {
        if i < self.filled() {
            self.tier.rgb()
        } else {
            EMPTY
        }
    }
}

impl Layer for ContextBar {
    fn paint(&self, c: &mut Canvas, _t: f32) {
        let g = c.geom;
        let step = g.x(self.bar_w) / SEGMENTS as f32;
        let (y, h) = (g.y(self.row + BAR_TOP), g.y(BAR_H));
        for i in 0..SEGMENTS {
            let x = g.x(self.x) + i as f32 * step;
            c.set_rect(
                x.round(),
                y.round(),
                (step * SEGMENT_FILL).round().max(1.0),
                h.round().max(1.0),
                rgba(self.segment_color(i), 255),
            );
        }
        let x = g.x(self.x + self.bar_w + PCT_GAP);
        c.text(
            FontRole::Medium,
            &format!("{}%", self.usage.pct()),
            g.y(self.text_size),
            x,
            g.y(self.baseline),
            g.x(self.end()),
            self.tier.rgb(),
        );
    }

    fn key(&self, h: &mut DefaultHasher) {
        "context_bar".hash(h);
        (self.usage.pct(), self.tier.rgb()).hash(h);
        for f in [
            self.x,
            self.row,
            self.bar_w,
            self.pct_w,
            self.text_size,
            self.baseline,
        ] {
            f.to_bits().hash(h);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::pixel::geom::Geom;

    fn bar(used: u64, size: u64, tier: Tier) -> ContextBar {
        ContextBar {
            usage: Usage { used, size },
            tier,
            x: 2.0,
            row: 0.0,
            bar_w: 8.0,
            pct_w: 4.0,
            text_size: 0.64,
            baseline: 0.74,
        }
    }

    fn colors(b: &ContextBar) -> (usize, Rgb) {
        let on: Vec<Rgb> = (0..SEGMENTS)
            .map(|i| b.segment_color(i))
            .filter(|c| *c != EMPTY)
            .collect();
        (on.len(), on.first().copied().unwrap_or(EMPTY))
    }

    #[test]
    fn fill_count_follows_percent_and_color_follows_the_tier() {
        assert_eq!(colors(&bar(84_000, 200_000, Tier::Green)), (8, GREEN));
        assert_eq!(colors(&bar(165_000, 200_000, Tier::Yellow)), (17, YELLOW));
        assert_eq!(colors(&bar(180_000, 1_000_000, Tier::Yellow)), (4, YELLOW));
        assert_eq!(colors(&bar(210_000, 1_000_000, Tier::Red)), (4, RED));
        assert_eq!(colors(&bar(0, 200_000, Tier::Green)), (0, EMPTY));
    }

    #[test]
    fn tier_parses_the_daemon_field() {
        assert_eq!(Tier::parse("red"), Tier::Red);
        assert_eq!(Tier::parse("yellow"), Tier::Yellow);
        assert_eq!(Tier::parse(""), Tier::Green);
        assert_eq!(Tier::parse("bogus"), Tier::Green);
    }

    #[test]
    fn meter_shows_only_above_green() {
        assert_eq!(meter(150_000, ""), None);
        assert_eq!(
            meter(168_000, "yellow"),
            Some((Tier::Yellow, "168k".into()))
        );
        assert_eq!(meter(212_000, "red"), Some((Tier::Red, "212k".into())));
        assert_eq!(meter(1_240_000, "red"), Some((Tier::Red, "1.2M".into())));
    }

    #[test]
    fn usage_is_cut_out_of_the_tail() {
        let (u, left) = split_usage("\u{B7} \u{1F7E2} 84k/200k \u{B7} $1.36").unwrap();
        assert_eq!((u.used, u.size, u.pct()), (84_000, 200_000, 42));
        assert_eq!(left, "\u{B7} $1.36");
        let (u, left) = split_usage("\u{B7} \u{1F7E1} 180k/1M").unwrap();
        assert_eq!((u.used, u.size, u.pct()), (180_000, 1_000_000, 18));
        assert_eq!(left, "");
        let (_, left) = split_usage("\u{B7} $2 \u{B7} \u{1F534} 210k/1M \u{B7} 5m").unwrap();
        assert_eq!(left, "\u{B7} $2 \u{B7} 5m");
    }

    #[test]
    fn unparseable_tail_is_left_alone() {
        for t in [
            "",
            "\u{B7} $1.36",
            "\u{B7} \u{1F7E2} ?/200k",
            "\u{B7} 1k/0k",
            "\u{B7} 84/200",
        ] {
            assert_eq!(split_usage(t), None, "{t:?}");
        }
    }

    #[test]
    fn key_changes_with_percent_and_color_only() {
        let key = |b: &ContextBar| {
            let mut h = DefaultHasher::new();
            b.key(&mut h);
            std::hash::Hasher::finish(&h)
        };
        let g = Tier::Green;
        assert_eq!(key(&bar(84_000, 200_000, g)), key(&bar(84_900, 200_000, g)));
        assert_ne!(key(&bar(84_000, 200_000, g)), key(&bar(90_000, 200_000, g)));
        assert_ne!(
            key(&bar(150_000, 1_000_000, g)),
            key(&bar(150_000, 1_000_000, Tier::Yellow))
        );
    }

    #[test]
    fn paints_at_any_cell_size() {
        for cell in [(8, 17), (16, 34), (7, 15)] {
            let geom = Geom {
                cols: 30,
                rows: 1,
                cell,
            };
            let mut c = Canvas::new(geom).expect("fonts installed");
            bar(84_000, 200_000, Tier::Green).paint(&mut c, 0.0);
            let at = |col: f32| {
                let p = c.pm.pixel(geom.x(col) as u32, geom.y(0.5) as u32).unwrap();
                [p.red(), p.green(), p.blue()]
            };
            assert_eq!(at(2.1), GREEN, "first segment {cell:?}");
            assert_eq!(at(9.7), EMPTY, "last segment {cell:?}");
            assert_eq!(at(1.0), [0, 0, 0], "left of the bar {cell:?}");
        }
    }
}
