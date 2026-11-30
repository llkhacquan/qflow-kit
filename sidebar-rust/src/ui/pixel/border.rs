use std::f32::consts::TAU;
use std::hash::{DefaultHasher, Hash};

use super::canvas::{Canvas, Rgb, rgba};
use super::geom::{Edges, Rounded};
use super::layer::{Anim, Layer};

/// Lengths in units (see `Geom::unit`), so a style looks the same at any
/// cell size.
pub trait BorderStyle: Send + Sync {
    fn paint(&self, c: &mut Canvas, frame: &Rounded, t: f32);
    fn key(&self, h: &mut DefaultHasher);
    fn anim(&self) -> Option<Anim> {
        None
    }
    /// How far paint reaches past the frame line. Must stay within `MAX_REACH`.
    fn reach(&self) -> f32;
}

pub type MakeStyle = fn() -> Box<dyn BorderStyle>;

pub const STYLES: &[(&str, MakeStyle)] = &[
    ("solid", || Box::new(Solid::default())),
    ("glow", || Box::new(Glow::default())),
    ("comet", || Box::new(Comet::default())),
];

pub fn by_name(name: &str) -> Option<Box<dyn BorderStyle>> {
    STYLES
        .iter()
        .find(|(n, _)| *n == name)
        .map(|(_, make)| make())
}

pub struct Border {
    pub style: Box<dyn BorderStyle>,
    pub edges: Edges,
}

impl Layer for Border {
    fn paint(&self, c: &mut Canvas, t: f32) {
        let frame = c
            .geom
            .frame()
            .with_open(self.edges.open_top(), self.edges.open_bottom());
        self.style.paint(c, &frame, t);
    }

    fn key(&self, h: &mut DefaultHasher) {
        "border".hash(h);
        self.edges.hash(h);
        self.style.key(h);
    }

    fn anim(&self) -> Option<Anim> {
        self.style.anim()
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Solid {
    pub color: Rgb,
    pub width: f32,
}

pub const LINE: Rgb = [0x5c, 0x62, 0x6b];

impl Default for Solid {
    fn default() -> Self {
        Solid {
            color: LINE,
            width: 1.2,
        }
    }
}

impl BorderStyle for Solid {
    fn paint(&self, c: &mut Canvas, frame: &Rounded, _t: f32) {
        if let Some(path) = frame.path() {
            let w = self.width * c.geom.unit();
            c.stroke_path(&path, w, rgba(self.color, 255));
        }
    }

    fn key(&self, h: &mut DefaultHasher) {
        "solid".hash(h);
        self.color.hash(h);
        self.width.to_bits().hash(h);
    }

    fn reach(&self) -> f32 {
        self.width / 2.0
    }
}

pub fn breath(t: f32) -> f32 {
    0.5 - 0.5 * (TAU * t).cos()
}

fn mix(a: Rgb, b: Rgb, f: f32) -> Rgb {
    std::array::from_fn(|i| {
        (f32::from(a[i]) + (f32::from(b[i]) - f32::from(a[i])) * f).round() as u8
    })
}

/// Pulsing: the line fades from its own color to `halo` and back while the
/// halo fades in and out, so the card flashes against its normal look.
#[derive(Clone, Copy, Debug)]
pub struct Glow {
    pub line: Solid,
    pub halo: Rgb,
    pub radius: f32,
    pub pulse: Option<Anim>,
}

impl Default for Glow {
    fn default() -> Self {
        Glow {
            line: Solid::default(),
            halo: [0xf3, 0x8b, 0xa8],
            radius: 2.4,
            pulse: Some(Anim {
                frames: 12,
                fps: 12.0,
            }),
        }
    }
}

impl BorderStyle for Glow {
    fn paint(&self, c: &mut Canvas, frame: &Rounded, t: f32) {
        let Some(path) = frame.path() else {
            return;
        };
        let unit = c.geom.unit();
        let breath = match self.pulse {
            Some(_) => breath(t),
            None => 1.0,
        };
        const STEPS: u32 = 6;
        for i in (1..=STEPS).rev() {
            let f = i as f32 / STEPS as f32;
            let w = (self.line.width + 2.0 * self.radius * f) * unit;
            let a = (70.0 * (1.0 - f).powf(1.5) + 10.0) * breath;
            c.stroke_path(&path, w, rgba(self.halo, a as u8));
        }
        Solid {
            color: mix(self.line.color, self.halo, breath),
            ..self.line
        }
        .paint(c, frame, t);
    }

    fn key(&self, h: &mut DefaultHasher) {
        "glow".hash(h);
        self.line.key(h);
        self.halo.hash(h);
        self.radius.to_bits().hash(h);
        self.pulse.map(|a| a.frames).hash(h);
    }

    fn anim(&self) -> Option<Anim> {
        self.pulse
    }

    fn reach(&self) -> f32 {
        self.radius + self.line.width / 2.0
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Comet {
    pub line: Solid,
    pub glow: Rgb,
    pub core: Rgb,
    pub head: Rgb,
    /// Tail length as a part of the perimeter.
    pub tail: f32,
    /// Scales every glow, core and head alpha: 1 = bright, lower = dim.
    pub strength: f32,
    pub anim: Anim,
}

impl Default for Comet {
    fn default() -> Self {
        Comet {
            line: Solid::default(),
            glow: [0xff, 0xb8, 0x3a],
            core: [0xff, 0xe2, 0x9a],
            head: [0xff, 0xf6, 0xe0],
            tail: 0.28,
            strength: 1.0,
            anim: Anim {
                frames: 48,
                fps: 20.0,
            },
        }
    }
}

impl Comet {
    const GLOW_R: f32 = 2.0;
    const GLOW_GROW: f32 = 1.0;
    const HALO_R: f32 = 3.0;
}

impl BorderStyle for Comet {
    fn paint(&self, c: &mut Canvas, frame: &Rounded, t: f32) {
        self.line.paint(c, frame, t);
        let unit = c.geom.unit();
        let total = frame.perimeter();
        let head = t * total;
        let tail = self.tail * total;
        let a = |alpha: f32| (alpha * self.strength) as u8;
        // 400 low-alpha dots read as a smooth tail; 3.5 ms per 38x3 frame
        const STEPS: u32 = 400;
        for i in (0..STEPS).rev() {
            let f = i as f32 / STEPS as f32;
            let (px, py) = frame.point_at(head - f * tail);
            let fade = (1.0 - f).powf(1.6);
            let r = (Self::GLOW_R + Self::GLOW_GROW * fade) * unit;
            c.dot(px, py, r, rgba(self.glow, a(fade * 12.0)));
            c.dot(
                px,
                py,
                (0.7 + 0.6 * fade) * unit,
                rgba(self.core, a(fade * 90.0)),
            );
        }
        let (hx, hy) = frame.point_at(head);
        c.dot(hx, hy, Self::HALO_R * unit, rgba(self.glow, a(60.0)));
        c.dot(hx, hy, 1.6 * unit, rgba(self.head, a(255.0)));
    }

    fn key(&self, h: &mut DefaultHasher) {
        "comet".hash(h);
        self.line.key(h);
        [self.glow, self.core, self.head].hash(h);
        self.tail.to_bits().hash(h);
        self.strength.to_bits().hash(h);
        self.anim.frames.hash(h);
    }

    fn anim(&self) -> Option<Anim> {
        Some(self.anim)
    }

    fn reach(&self) -> f32 {
        (Self::GLOW_R + Self::GLOW_GROW).max(Self::HALO_R)
    }
}

#[cfg(test)]
mod tests {
    use super::super::geom::MAX_REACH;
    use super::*;

    #[test]
    fn glow_flashes_between_its_line_and_halo_colors() {
        let g = Glow::default();
        assert_eq!(mix(g.line.color, g.halo, breath(0.0)), g.line.color);
        assert_eq!(mix(g.line.color, g.halo, breath(0.5)), g.halo);
    }

    #[test]
    fn registry_builds_every_style_by_name() {
        for (name, _) in STYLES {
            assert!(by_name(name).is_some(), "{name}");
        }
        assert!(by_name("nope").is_none());
    }

    #[test]
    fn edges_change_the_cache_key() {
        let key = |edges| {
            let mut h = DefaultHasher::new();
            Border {
                style: by_name("solid").unwrap(),
                edges,
            }
            .key(&mut h);
            std::hash::Hasher::finish(&h)
        };
        let keys: std::collections::HashSet<_> = Edges::ALL.into_iter().map(key).collect();
        assert_eq!(keys.len(), Edges::ALL.len());
    }

    #[test]
    fn every_style_fits_the_inset() {
        for (name, make) in STYLES {
            assert!(
                make().reach() <= MAX_REACH,
                "{name} reach {}",
                make().reach()
            );
        }
    }
}
