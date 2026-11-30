use std::hash::{DefaultHasher, Hash};
use std::time::Duration;

use tiny_skia::Color;

use super::canvas::{Canvas, FontRole, Rgb, rgba};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Anim {
    pub frames: u32,
    pub fps: f32,
}

impl Anim {
    pub fn t(&self, frame: u32) -> f32 {
        frame as f32 / self.frames.max(1) as f32
    }

    /// Frame from the clock, not a tick counter: a late tick skips frames
    /// instead of slowing the loop.
    pub fn frame_at(&self, elapsed: Duration) -> u32 {
        let n = (elapsed.as_secs_f64() * f64::from(self.fps)) as u64;
        (n % u64::from(self.frames.max(1))) as u32
    }

    pub fn lap(&self) -> Duration {
        Duration::from_secs_f64(f64::from(self.frames) / f64::from(self.fps.max(f32::MIN_POSITIVE)))
    }
}

pub trait Layer: Send + Sync {
    /// `t` is the loop position in 0..1, 0 for static scenes.
    fn paint(&self, c: &mut Canvas, t: f32);
    /// Must cover every field that changes pixels: the hash names the image.
    fn key(&self, h: &mut DefaultHasher);
    fn anim(&self) -> Option<Anim> {
        None
    }
}

/// Positions in cells (fractions allowed), size in cell heights.
#[derive(Clone, Debug)]
pub struct Text {
    pub text: String,
    pub role: FontRole,
    pub size: f32,
    pub x: f32,
    pub baseline: f32,
    pub max_x: f32,
    pub color: Rgb,
}

impl Layer for Text {
    fn paint(&self, c: &mut Canvas, _t: f32) {
        let g = c.geom;
        c.text(
            self.role,
            &self.text,
            g.y(self.size),
            g.x(self.x),
            g.y(self.baseline),
            g.x(self.max_x),
            self.color,
        );
    }

    fn key(&self, h: &mut DefaultHasher) {
        "text".hash(h);
        self.text.hash(h);
        self.role.hash(h);
        for f in [self.size, self.x, self.baseline, self.max_x] {
            f.to_bits().hash(h);
        }
        self.color.hash(h);
    }
}

#[derive(Clone, Debug)]
pub struct Run {
    pub text: String,
    pub role: FontRole,
    pub color: Rgb,
}

/// Runs drawn one after another on one baseline; same units as `Text`.
#[derive(Clone, Debug)]
pub struct Line {
    pub runs: Vec<Run>,
    pub size: f32,
    pub x: f32,
    pub baseline: f32,
    pub max_x: f32,
}

impl Line {
    fn measure(&self, c: &mut Canvas) -> f32 {
        let g = c.geom;
        let mut pen = g.x(self.x);
        for r in &self.runs {
            pen = c.measure(r.role, &r.text, g.y(self.size), pen, g.x(self.max_x));
        }
        pen
    }

    fn draw(&self, c: &mut Canvas) -> f32 {
        let g = c.geom;
        let mut pen = g.x(self.x);
        for r in &self.runs {
            pen = c.text(
                r.role,
                &r.text,
                g.y(self.size),
                pen,
                g.y(self.baseline),
                g.x(self.max_x),
                r.color,
            );
        }
        pen
    }
}

impl Layer for Line {
    fn paint(&self, c: &mut Canvas, _t: f32) {
        self.draw(c);
    }

    fn key(&self, h: &mut DefaultHasher) {
        "line".hash(h);
        for r in &self.runs {
            (&r.text, r.role, r.color).hash(h);
        }
        for f in [self.size, self.x, self.baseline, self.max_x] {
            f.to_bits().hash(h);
        }
    }
}

/// A title sitting on a horizontal line at `y` (rows): the line is cut
/// under the text and the cut filled with `bg` above and below `y`
/// (None = clear), so it must paint after the line.
pub struct Notch {
    pub title: Line,
    pub y: f32,
    pub bg: [Option<Rgb>; 2],
    /// Runs in this color get a comet sweeping over them; adds no frames, so a still scene shows plain base.
    pub rainbow: Option<Rgb>,
}

const COMET_TAIL: f32 = 6.0;
const COMET_LEAD: f32 = 4.0;
const COMET_PAUSE: f32 = 14.0;

fn palette_at(x: f32) -> Rgb {
    let hex = crate::ui::styles::RAINBOW_HEX;
    let n = hex.len();
    let x = x.rem_euclid(n as f32);
    let i = x as usize;
    let byte = |h: &str, o: usize| u8::from_str_radix(&h[o..o + 2], 16).unwrap_or(0);
    let (a, b) = (hex[i % n], hex[(i + 1) % n]);
    let k = x - i as f32;
    let mix = |o: usize| {
        let (p, q) = (byte(a, o) as f32, byte(b, o) as f32);
        (p + (q - p) * k).round() as u8
    };
    [mix(1), mix(3), mix(5)]
}

fn lerp_rgb(a: Rgb, b: Rgb, k: f32) -> Rgb {
    let mix = |i: usize| (a[i] as f32 + (b[i] as f32 - a[i] as f32) * k).round() as u8;
    [mix(0), mix(1), mix(2)]
}

fn comet_color(i: usize, n: usize, t: f32, base: Rgb) -> Rgb {
    let head = -COMET_LEAD + t * (n as f32 + COMET_PAUSE);
    let d = head - i as f32;
    let k = if d < 0.0 {
        (1.0 + 1.5 * d).max(0.0)
    } else {
        (1.0 - d / COMET_TAIL).max(0.0)
    };
    if k == 0.0 {
        return base;
    }
    let hue = palette_at(i as f32 * 0.5 + t * crate::ui::styles::RAINBOW_HEX.len() as f32);
    lerp_rgb(base, hue, k)
}

const NOTCH_PAD: f32 = 0.4;

impl Layer for Notch {
    fn paint(&self, c: &mut Canvas, t: f32) {
        let g = c.geom;
        let x0 = g.x(self.title.x - NOTCH_PAD);
        let w = self.title.measure(c) + g.x(NOTCH_PAD) - x0;
        let (top, mid) = (g.y(self.y - 0.5), g.y(self.y));
        let color = |bg: Option<Rgb>| bg.map_or(Color::TRANSPARENT, |b| rgba(b, 255));
        c.set_rect(x0, top, w, mid - top, color(self.bg[0]));
        c.set_rect(x0, mid, w, g.y(self.y + 0.5) - mid, color(self.bg[1]));
        match self.rainbow {
            Some(base) => {
                let n: usize = self
                    .title
                    .runs
                    .iter()
                    .filter(|r| r.color == base)
                    .map(|r| r.text.chars().count())
                    .sum();
                let mut title = self.title.clone();
                title.runs.clear();
                let mut i = 0;
                for r in &self.title.runs {
                    if r.color != base {
                        title.runs.push(r.clone());
                        continue;
                    }
                    for ch in r.text.chars() {
                        title.runs.push(Run {
                            text: ch.to_string(),
                            color: comet_color(i, n, t, base),
                            ..r.clone()
                        });
                        i += 1;
                    }
                }
                title.draw(c);
            }
            None => self.title.paint(c, t),
        }
    }

    fn key(&self, h: &mut DefaultHasher) {
        "notch".hash(h);
        self.title.key(h);
        self.y.to_bits().hash(h);
        self.bg.hash(h);
        self.rainbow.hash(h);
    }
}

/// A `Notch` whose text ends at `title.max_x` instead of starting at `title.x`.
pub struct EndNotch(pub Notch);

// a run ending exactly at max_x loses its last glyph to rounding and italic overhang
const END_SLACK: f32 = 0.5;

impl Layer for EndNotch {
    fn paint(&self, c: &mut Canvas, t: f32) {
        let g = c.geom;
        let n = &self.0;
        let w = n.title.measure(c) - g.x(n.title.x);
        let notch = Notch {
            title: Line {
                x: n.title.max_x - w / g.cell.0 as f32,
                max_x: n.title.max_x + END_SLACK,
                ..n.title.clone()
            },
            ..*n
        };
        notch.paint(c, t);
    }

    fn key(&self, h: &mut DefaultHasher) {
        "end-notch".hash(h);
        self.0.key(h);
    }
}

/// Top of a grouped card: a faint dashed line from `start` to `end` (cells)
/// with the pane's label in a notch on it.
pub struct Divider {
    pub notch: Notch,
    pub color: Rgb,
    pub start: f32,
    pub end: f32,
}

impl Layer for Divider {
    fn paint(&self, c: &mut Canvas, t: f32) {
        let g = c.geom;
        let unit = g.unit();
        c.dashed_hline(
            (g.x(self.start), g.x(self.end)),
            g.y(self.notch.y),
            1.0 * unit,
            [3.0 * unit, 3.0 * unit],
            rgba(self.color, 255),
        );
        self.notch.paint(c, t);
    }

    fn key(&self, h: &mut DefaultHasher) {
        "divider".hash(h);
        self.notch.key(h);
        self.color.hash(h);
        self.start.to_bits().hash(h);
        self.end.to_bits().hash(h);
    }
}

/// A PNG scaled into a box given in cells.
#[derive(Clone, Debug)]
pub struct Picture {
    pub png: &'static [u8],
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Layer for Picture {
    fn paint(&self, c: &mut Canvas, _t: f32) {
        let Ok(img) = tiny_skia::Pixmap::decode_png(self.png) else {
            return;
        };
        let g = c.geom;
        c.image(
            &img,
            g.x(self.x),
            g.y(self.y),
            g.x(self.w),
            g.y(self.h),
            true,
        );
    }

    fn key(&self, h: &mut DefaultHasher) {
        "picture".hash(h);
        self.png.hash(h);
        for f in [self.x, self.y, self.w, self.h] {
            f.to_bits().hash(h);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_follows_the_clock() {
        let a = Anim {
            frames: 48,
            fps: 20.0,
        };
        let at = |ms| a.frame_at(Duration::from_millis(ms));
        assert_eq!(at(0), 0);
        assert_eq!(at(49), 0);
        assert_eq!(at(50), 1);
        assert_eq!(at(2400), 0);
        assert_eq!(at(2450), 1);
        assert_eq!(a.lap(), Duration::from_millis(2400));
    }

    #[test]
    fn fps_scales_speed_not_frames() {
        let slow = Anim {
            frames: 24,
            fps: 6.0,
        };
        let fast = Anim { fps: 24.0, ..slow };
        let one_s = Duration::from_secs(1);
        assert_eq!(slow.frame_at(one_s), 6);
        assert_eq!(fast.frame_at(one_s), 0);
        assert_eq!(slow.t(12), 0.5);
    }

    const BASE: Rgb = [205, 214, 244];

    #[test]
    fn comet_before_the_title_leaves_every_letter_base() {
        assert!((0..16).all(|i| comet_color(i, 16, 0.0, BASE) == BASE));
    }

    #[test]
    fn comet_head_is_a_palette_color_and_far_tail_is_base() {
        let n = 20;
        let t = 0.5;
        let head = -COMET_LEAD + t * (n as f32 + COMET_PAUSE);
        let i = head as usize;
        let c = comet_color(i, n, t, BASE);
        assert_ne!(c, BASE);
        assert!(comet_color(i - 7, n, t, BASE) == BASE);
        assert!(comet_color(i + 4, n, t, BASE) == BASE);
    }

    #[test]
    fn comet_loop_is_seamless() {
        for i in 0..16 {
            assert_eq!(comet_color(i, 16, 0.0, BASE), comet_color(i, 16, 1.0, BASE));
        }
    }

    #[test]
    fn palette_hits_stops_and_wraps() {
        assert_eq!(palette_at(0.0), [0xf3, 0x8b, 0xa8]);
        assert_eq!(palette_at(7.0), palette_at(0.0));
        assert_eq!(palette_at(3.0), [0xa6, 0xe3, 0xa1]);
    }
}
