use std::hash::{DefaultHasher, Hash};

use tiny_skia::{Pixmap, PixmapPaint, PremultipliedColorU8, Transform};

use super::canvas::{self, Canvas, Rgb};
use super::layer::{Anim, Layer};

/// One loop of the card scene; matches the comet so a working card keeps one
/// frame set. A run stride takes about one pose per tick and repeats a whole
/// number of times per loop; ask and sleep cycles span the loop.
pub const LOOP_FRAMES: u32 = 48;
/// Share of the pet box the art fills, so its feet clear the bottom border.
pub const FIT: f32 = 0.9;
pub const ROWS: u16 = 2;

/// Art sources: `assets/pets/src/CREDITS.md`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Species {
    Cat,
    Fox,
    Ghost,
    ToonCat,
    ToonDog,
    ToonFox,
    Bunny,
    Bear,
    Duck,
    Plant,
    Hamster,
}

impl Species {
    pub const ALL: [Species; 11] = [
        Species::Cat,
        Species::Fox,
        Species::Ghost,
        Species::ToonCat,
        Species::ToonDog,
        Species::ToonFox,
        Species::Bunny,
        Species::Bear,
        Species::Duck,
        Species::Plant,
        Species::Hamster,
    ];

    /// Width / height of the run frames; the pet box keeps it in every pose.
    pub fn aspect(self) -> f32 {
        let (w, h) = png_size(pngs(self, Pose::Run)[0]);
        w as f32 / h as f32
    }

    pub fn pixel(self) -> bool {
        matches!(self, Species::Fox | Species::Ghost)
    }

    pub fn for_pane(pid: &str) -> Self {
        Self::ALL[pane_hash(pid) % Self::ALL.len()]
    }

    pub fn for_preset(name: &str) -> Option<Self> {
        Some(match name {
            "None" => return None,
            "Fox" => Species::Fox,
            "Ghost" => Species::Ghost,
            "Toon cat" => Species::ToonCat,
            "Toon dog" => Species::ToonDog,
            "Toon fox" => Species::ToonFox,
            "Bunny" => Species::Bunny,
            "Bear" => Species::Bear,
            "Duck" => Species::Duck,
            "Plant" => Species::Plant,
            "Pikachu" => Species::Hamster,
            _ => Species::Cat,
        })
    }
}

fn png_size(png: &[u8]) -> (u32, u32) {
    let be = |i: usize| u32::from_be_bytes([png[i], png[i + 1], png[i + 2], png[i + 3]]);
    (be(16), be(20))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Pose {
    Run,
    Ask,
    Sleep,
}

impl Pose {
    fn frame(self, t: f32, n: usize) -> usize {
        match self {
            Pose::Run => {
                let strides = (LOOP_FRAMES as f32 / n as f32).round().max(1.0);
                (t * strides * n as f32).round() as usize % n
            }
            Pose::Ask | Pose::Sleep => ((t * n as f32) as usize).min(n - 1),
        }
    }
}

macro_rules! frames {
    ($dir:literal, $anim:literal, $($n:literal)+) => {{
        static F: &[&[u8]] = &[$(include_bytes!(concat!(
            "../../../assets/pets/", $dir, "/", $anim, "-", stringify!($n), ".png"
        ))),+];
        F
    }};
}

macro_rules! species_frames {
    ($pose:expr, $run:literal: $($n:literal)+; $rest:literal) => {
        match $pose {
            Pose::Run => frames!($run, "run", $($n)+),
            Pose::Ask => frames!($rest, "ask", 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15),
            Pose::Sleep => frames!(
                $rest, "sleep", 0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23
            ),
        }
    };
}

fn pngs(species: Species, pose: Pose) -> &'static [&'static [u8]] {
    match species {
        Species::Cat => species_frames!(pose, "cat": 0 1 2 3 4 5 6 7 8 9; "cat"),
        Species::Fox => species_frames!(pose, "fox": 0 1 2 3 4 5 6 7; "fox"),
        Species::Ghost => species_frames!(pose, "ghost": 0 1 2 3 4 5; "ghost"),
        Species::ToonCat => species_frames!(pose, "toon-cat": 0 1 2 3 4 5 6 7; "toon-cat"),
        Species::ToonDog => species_frames!(pose, "toon-dog": 0 1 2 3 4 5 6 7; "toon-dog"),
        Species::ToonFox => species_frames!(pose, "toon-fox": 0 1 2 3 4 5 6 7; "toon-fox"),
        Species::Bunny => species_frames!(pose, "toon-bunny": 0 1 2 3 4 5 6 7; "toon-bunny"),
        Species::Bear => species_frames!(pose, "toon-bear": 0 1 2 3 4 5 6 7; "toon-bear"),
        Species::Duck => species_frames!(pose, "toon-duck": 0 1 2 3 4 5 6 7; "toon-duck"),
        Species::Plant => species_frames!(pose, "toon-plant": 0 1 2 3 4 5 6 7; "toon-plant"),
        Species::Hamster => species_frames!(pose, "toon-hamster": 0 1 2 3 4 5 6 7; "toon-hamster"),
    }
}

/// Where the art sits in its pet box at loop phase `t`: drawn at `scale` of
/// the box, offset by `dx`/`dy` box fractions, mirrored when `flip`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Motion {
    pub scale: f32,
    pub dx: f32,
    pub dy: f32,
    pub flip: bool,
}

const STILL: Motion = Motion {
    scale: 1.0,
    dx: 0.0,
    dy: 0.0,
    flip: false,
};

const GHOST_SCALE: f32 = 0.94;
/// clear columns each side of every ghost run frame, as a fraction of its width
const GHOST_RUN_MARGIN: f32 = 8.0 / 39.0;

pub fn motion(species: Species, pose: Pose, t: f32) -> Motion {
    if species != Species::Ghost {
        return STILL;
    }
    let t = t.rem_euclid(1.0);
    let wave = |k: f32| 0.5 - 0.5 * (t * k * std::f32::consts::TAU).cos();
    let slack = 1.0 - GHOST_SCALE;
    let (dx, dy) = match pose {
        Pose::Run => {
            let margin = GHOST_RUN_MARGIN * GHOST_SCALE;
            (-margin + (slack + 2.0 * margin) * wave(1.0), slack / 2.0)
        }
        Pose::Ask => (slack / 2.0, slack * wave(2.0)),
        Pose::Sleep => (slack / 2.0, 0.03 * wave(1.0)),
    };
    Motion {
        scale: GHOST_SCALE,
        dx,
        dy,
        flip: pose == Pose::Run && t >= 0.5,
    }
}

fn pane_hash(pid: &str) -> usize {
    let digits = pid.trim_start_matches('%');
    digits.parse::<usize>().unwrap_or_else(|_| {
        digits
            .bytes()
            .fold(0usize, |h, b| h.wrapping_mul(31).wrapping_add(b as usize))
    })
}

pub const GHOST_TINTS: [Rgb; 6] = [
    [0xb4, 0xbe, 0xfe],
    [0xa6, 0xe3, 0xa1],
    [0xfa, 0xb3, 0x87],
    [0x89, 0xdc, 0xeb],
    [0xf5, 0xc2, 0xe7],
    [0xcb, 0xa6, 0xf7],
];

pub fn ghost_tint(pid: &str) -> Rgb {
    GHOST_TINTS[pane_hash(pid) % GHOST_TINTS.len()]
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Eyes {
    Open { look: i32 },
    Shut,
}

fn ghost_eyes(pose: Pose, t: f32) -> Eyes {
    match pose {
        Pose::Run => Eyes::Open { look: 1 },
        Pose::Ask if (0.4..0.46).contains(&t.rem_euclid(1.0)) => Eyes::Shut,
        Pose::Ask => Eyes::Open { look: 0 },
        Pose::Sleep => Eyes::Shut,
    }
}

const EYE: Rgb = [0xff, 0xd8, 0x4a];
const HOOD: Rgb = [0x11, 0x11, 0x1b];

fn is_eye(p: PremultipliedColorU8) -> bool {
    p.alpha() >= 128 && p.red() > 150 && p.green() > 150 && p.blue() < 120
}

fn is_hood(p: PremultipliedColorU8) -> bool {
    p.alpha() >= 128 && u16::from(p.red()) + u16::from(p.green()) + u16::from(p.blue()) < 120
}

struct Face {
    hood: Vec<usize>,
    eye: (i32, i32),
}

impl Face {
    fn find(src: &Pixmap) -> Option<Face> {
        let w = src.width() as i32;
        let at = |i: usize| (i as i32 % w, i as i32 / w);
        let (ex, ey) = src.pixels().iter().position(|&p| is_eye(p)).map(at)?;
        let hood = src
            .pixels()
            .iter()
            .enumerate()
            .filter(|&(i, &p)| {
                let (x, y) = at(i);
                (ex - 2..=ex + 4).contains(&x)
                    && (ey - 1..=ey + 3).contains(&y)
                    && (is_hood(p) || is_eye(p))
            })
            .map(|(i, _)| i)
            .collect();
        Some(Face {
            hood,
            eye: (ex, ey),
        })
    }

    fn paint(&self, pm: &mut Pixmap, eyes: Eyes) {
        let (w, h) = (pm.width() as i32, pm.height() as i32);
        let rgb = |[r, g, b]: Rgb| PremultipliedColorU8::from_rgba(r, g, b, 255).unwrap();
        let (look, rows) = match eyes {
            Eyes::Open { look } => (look, self.eye.1..=self.eye.1 + 1),
            Eyes::Shut => (0, self.eye.1 + 1..=self.eye.1 + 1),
        };
        let px = pm.pixels_mut();
        for &i in &self.hood {
            let x = i as i32 % w + look;
            if (0..w).contains(&x) {
                px[(i as i32 + look) as usize] = rgb(HOOD);
            }
        }
        let ex = self.eye.0;
        for x0 in [ex - 1, ex + 2] {
            for x in x0 + look..x0 + look + 2 {
                for y in rows.clone() {
                    if (0..w).contains(&x) && (0..h).contains(&y) {
                        px[(y * w + x) as usize] = rgb(EYE);
                    }
                }
            }
        }
    }
}

fn mirror(pm: &mut Pixmap) {
    let w = pm.width() as usize;
    for row in pm.pixels_mut().chunks_mut(w) {
        row.reverse();
    }
}

/// Art is white on clear; scaling each premultiplied channel by the color
/// keeps the anti-aliased edges and the cut-out eyes.
fn tint(pm: &mut Pixmap, [r, g, b]: Rgb) {
    let k = |c: u8, a: u8| (u16::from(c) * u16::from(a) / 255) as u8;
    for p in pm.pixels_mut() {
        let a = p.alpha();
        if let Some(c) = PremultipliedColorU8::from_rgba(k(r, a), k(g, a), k(b, a), a) {
            *p = c;
        }
    }
}

const OUTLINE_ALPHA: u8 = 110;

/// image edge counts as clear => art cut by the box still gets a closed line
fn outline(pm: &mut Pixmap, [r, g, b]: Rgb) {
    let (w, h) = (pm.width() as i64, pm.height() as i64);
    let solid: Vec<bool> = pm
        .pixels()
        .iter()
        .map(|p| p.alpha() >= OUTLINE_ALPHA)
        .collect();
    let on =
        |x: i64, y: i64| (0..w).contains(&x) && (0..h).contains(&y) && solid[(y * w + x) as usize];
    let ink =
        PremultipliedColorU8::from_rgba(r, g, b, 255).unwrap_or(PremultipliedColorU8::TRANSPARENT);
    for (i, p) in pm.pixels_mut().iter_mut().enumerate() {
        let (x, y) = (i as i64 % w, i as i64 / w);
        let edge = on(x, y)
            && (-1..=1).any(|dy| (-1..=1).any(|dx| (dx, dy) != (0, 0) && !on(x + dx, y + dy)));
        *p = if edge {
            ink
        } else {
            PremultipliedColorU8::TRANSPARENT
        };
    }
}

#[derive(Clone, Debug)]
pub struct PetSprite {
    pub species: Species,
    pub pose: Pose,
    pub color: Rgb,
    pub animate: bool,
    pub fps: f32,
    pub outline: bool,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Layer for PetSprite {
    fn paint(&self, c: &mut Canvas, t: f32) {
        let frames = pngs(self.species, self.pose);
        let png = frames[self.pose.frame(t, frames.len())];
        let Ok(mut img) = Pixmap::decode_png(png) else {
            return;
        };
        let g = c.geom;
        let smooth = !self.species.pixel();
        let (x, y, w, h) = (g.x(self.x), g.y(self.y), g.x(self.w), g.y(self.h));
        let m = motion(self.species, self.pose, t);
        let art = (m.dx * w, m.dy * h, m.scale * w, m.scale * h);
        if !self.outline {
            let face = (self.species == Species::Ghost)
                .then(|| Face::find(&img))
                .flatten();
            tint(&mut img, self.color);
            if let Some(face) = face {
                face.paint(&mut img, ghost_eyes(self.pose, t));
            }
            if m.flip {
                mirror(&mut img);
            }
            c.image(&img, x + art.0, y + art.1, art.2, art.3, smooth);
            return;
        }
        if m.flip {
            mirror(&mut img);
        }
        let Some(mut boxed) = Pixmap::new(w.ceil() as u32, h.ceil() as u32) else {
            return;
        };
        canvas::draw_fit(&mut boxed, &img, art, smooth);
        outline(&mut boxed, self.color);
        c.pm.draw_pixmap(
            x.round() as i32,
            y.round() as i32,
            boxed.as_ref(),
            &PixmapPaint::default(),
            Transform::identity(),
            None,
        );
    }

    fn key(&self, h: &mut DefaultHasher) {
        "pet".hash(h);
        (
            self.species,
            self.pose,
            self.color,
            self.animate,
            self.outline,
        )
            .hash(h);
        for f in [self.x, self.y, self.w, self.h] {
            f.to_bits().hash(h);
        }
    }

    fn anim(&self) -> Option<Anim> {
        self.animate.then_some(Anim {
            frames: LOOP_FRAMES,
            fps: self.fps,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_frame_decodes_and_every_pose_shares_the_run_box() {
        for s in Species::ALL {
            let run = png_size(pngs(s, Pose::Run)[0]);
            for p in [Pose::Run, Pose::Ask, Pose::Sleep] {
                for png in pngs(s, p) {
                    let pm = Pixmap::decode_png(png).expect("png");
                    assert_eq!((pm.width(), pm.height()), png_size(png));
                    assert_eq!(png_size(png), run, "{s:?} {p:?}");
                }
            }
        }
    }

    #[test]
    fn run_steps_one_pose_per_loop_frame_and_ask_spans_the_loop() {
        let t = |k: u32| k as f32 / LOOP_FRAMES as f32;
        let run: Vec<usize> = (0..10).map(|k| Pose::Run.frame(t(k), 8)).collect();
        assert_eq!(run, [0, 1, 2, 3, 4, 5, 6, 7, 0, 1]);
        let stride: Vec<usize> = (0..=LOOP_FRAMES)
            .map(|k| Pose::Run.frame(t(k), 10))
            .collect();
        assert_eq!(
            stride.first(),
            stride.last(),
            "10-pose stride loops seamlessly"
        );
        assert!(stride.windows(2).all(|w| (w[1] + 10 - w[0]) % 10 <= 2));
        assert_eq!(Pose::Ask.frame(t(0), 16), 0);
        assert_eq!(Pose::Ask.frame(t(3), 16), 1);
        assert_eq!(Pose::Ask.frame(t(LOOP_FRAMES - 1), 16), 15);
    }

    fn ghost_motion(p: Pose) -> Vec<Motion> {
        (0..=LOOP_FRAMES)
            .map(|k| motion(Species::Ghost, p, k as f32 / LOOP_FRAMES as f32))
            .collect()
    }

    fn solid_columns(png: &[u8]) -> (f32, f32) {
        let pm = Pixmap::decode_png(png).expect("png");
        let w = pm.width() as usize;
        let xs: Vec<usize> = pm
            .pixels()
            .iter()
            .enumerate()
            .filter(|(_, p)| p.alpha() > 0)
            .map(|(i, _)| i % w)
            .collect();
        let (lo, hi) = (xs.iter().min().unwrap(), xs.iter().max().unwrap());
        (*lo as f32 / w as f32, (*hi + 1) as f32 / w as f32)
    }

    #[test]
    fn only_the_ghost_moves() {
        for s in Species::ALL.into_iter().filter(|&s| s != Species::Ghost) {
            for p in [Pose::Run, Pose::Ask, Pose::Sleep] {
                for k in 0..LOOP_FRAMES {
                    assert_eq!(motion(s, p, k as f32 / LOOP_FRAMES as f32), STILL);
                }
            }
        }
    }

    #[test]
    fn ghost_is_one_size_in_every_pose_and_loops_seamlessly() {
        for p in [Pose::Run, Pose::Ask, Pose::Sleep] {
            let ms = ghost_motion(p);
            assert!(ms.iter().all(|m| m.scale == GHOST_SCALE), "{p:?}");
            let (a, b) = (ms[0], ms[LOOP_FRAMES as usize]);
            assert_eq!(a.flip, b.flip, "{p:?}");
            assert!(
                (a.dx - b.dx).abs() < 1e-5 && (a.dy - b.dy).abs() < 1e-5,
                "{p:?}"
            );
        }
    }

    #[test]
    fn ghost_run_only_drifts_sideways_inside_the_box_facing_its_way() {
        let run = ghost_motion(Pose::Run);
        assert!(run.iter().all(|m| m.dy == run[0].dy), "no bob in run");
        assert!(run[0].dy >= 0.0 && run[0].dy + GHOST_SCALE <= 1.0);
        let frames = pngs(Species::Ghost, Pose::Run);
        for (k, m) in run.iter().enumerate() {
            let png = frames[Pose::Run.frame(k as f32 / LOOP_FRAMES as f32, frames.len())];
            let (lo, hi) = solid_columns(png);
            let (lo, hi) = if m.flip {
                (1.0 - hi, 1.0 - lo)
            } else {
                (lo, hi)
            };
            assert!(m.dx + lo * m.scale >= -1e-5, "frame {k} {m:?}");
            assert!(m.dx + hi * m.scale <= 1.0 + 1e-5, "frame {k} {m:?}");
        }
        for w in run.windows(2) {
            if w[1].dx != w[0].dx {
                assert_eq!(
                    w[0].flip,
                    w[1].dx < w[0].dx,
                    "faces the way it drifts: {w:?}"
                );
            }
        }
        assert!(run.iter().any(|m| m.flip) && run.iter().any(|m| !m.flip));
        let xs: Vec<f32> = run.iter().map(|m| m.dx).collect();
        let span = xs.iter().cloned().fold(f32::MIN, f32::max)
            - xs.iter().cloned().fold(f32::MAX, f32::min);
        assert!(span > 0.25, "drifts across the box: {span}");
    }

    #[test]
    fn ghost_ask_and_sleep_bob_in_place_inside_the_box() {
        for p in [Pose::Ask, Pose::Sleep] {
            let ms = ghost_motion(p);
            for m in &ms {
                assert!(!m.flip && m.dx >= 0.0 && m.dy >= 0.0, "{p:?} {m:?}");
                assert!(
                    m.dx + m.scale <= 1.0 + 1e-6 && m.dy + m.scale <= 1.0 + 1e-6,
                    "{p:?} {m:?}"
                );
            }
            assert!(ms.iter().all(|m| m.dx == ms[0].dx), "{p:?}");
            assert!(ms.iter().any(|m| m.dy != ms[0].dy), "{p:?} bobs");
        }
    }

    fn ghost_frame(p: Pose, k: u32, color: Rgb) -> Pixmap {
        let t = k as f32 / LOOP_FRAMES as f32;
        let frames = pngs(Species::Ghost, p);
        let mut pm = Pixmap::decode_png(frames[p.frame(t, frames.len())]).unwrap();
        let face = Face::find(&pm).expect("every ghost frame has eyes");
        tint(&mut pm, color);
        face.paint(&mut pm, ghost_eyes(p, t));
        pm
    }

    fn eye_cells(pm: &Pixmap) -> Vec<(i32, i32)> {
        let w = pm.width() as i32;
        let [r, g, b] = EYE;
        pm.pixels()
            .iter()
            .enumerate()
            .filter(|(_, c)| (c.red(), c.green(), c.blue(), c.alpha()) == (r, g, b, 255))
            .map(|(i, _)| (i as i32 % w, i as i32 / w))
            .collect()
    }

    fn open(cells: &[(i32, i32)]) -> bool {
        cells.iter().any(|&(x, y)| cells.contains(&(x, y + 1)))
    }

    #[test]
    fn ghost_eyes_open_in_run_blink_in_ask_and_shut_in_sleep() {
        let tint = GHOST_TINTS[0];
        for k in 0..LOOP_FRAMES {
            let sleep = eye_cells(&ghost_frame(Pose::Sleep, k, tint));
            assert_eq!(sleep.len(), 4, "two 2x1 lids, frame {k}");
            assert!(!open(&sleep), "sleep frame {k}");
            let run = eye_cells(&ghost_frame(Pose::Run, k, tint));
            assert_eq!(run.len(), 8, "two 2x2 eyes, frame {k}");
            assert!(open(&run), "run frame {k}");
        }
        let ask: Vec<bool> = (0..LOOP_FRAMES)
            .map(|k| open(&eye_cells(&ghost_frame(Pose::Ask, k, tint))))
            .collect();
        let shut = ask.iter().filter(|&&o| !o).count();
        assert!((1..=4).contains(&shut), "short blink: {ask:?}");
    }

    #[test]
    fn ghost_run_eyes_look_the_way_it_faces() {
        let tint = GHOST_TINTS[0];
        let left = |p: Pose, k: u32| {
            eye_cells(&ghost_frame(p, k, tint))
                .iter()
                .map(|c| c.0)
                .min()
                .unwrap()
        };
        let src = Pixmap::decode_png(pngs(Species::Ghost, Pose::Run)[0]).unwrap();
        let ex = Face::find(&src).unwrap().eye.0;
        assert_eq!(
            left(Pose::Run, 0),
            ex,
            "run eyes shift toward the art's facing side"
        );
        let src = Pixmap::decode_png(pngs(Species::Ghost, Pose::Ask)[0]).unwrap();
        assert_eq!(
            left(Pose::Ask, 0),
            Face::find(&src).unwrap().eye.0 - 1,
            "ask eyes centered"
        );
    }

    #[test]
    fn ghost_eyes_ignore_the_body_tint() {
        for p in [Pose::Run, Pose::Ask, Pose::Sleep] {
            let eyes = eye_cells(&ghost_frame(p, 0, GHOST_TINTS[0]));
            for &c in &GHOST_TINTS[1..] {
                assert_eq!(eye_cells(&ghost_frame(p, 0, c)), eyes, "{p:?} {c:?}");
            }
        }
    }

    #[test]
    fn ghost_tint_is_stable_per_pane_and_spreads_over_the_palette() {
        assert_eq!(ghost_tint("%42"), ghost_tint("%42"));
        assert_eq!(ghost_tint("abc"), ghost_tint("abc"));
        let seen: std::collections::HashSet<Rgb> =
            (1..=6).map(|n| ghost_tint(&format!("%{n}"))).collect();
        assert_eq!(seen.len(), GHOST_TINTS.len());
        assert!(
            GHOST_TINTS.contains(&[0xb4, 0xbe, 0xfe]),
            "today's lavender stays"
        );
    }

    #[test]
    fn mirror_reverses_each_row() {
        let mut pm = Pixmap::new(3, 2).unwrap();
        pm.pixels_mut()[0] = PremultipliedColorU8::from_rgba(255, 255, 255, 255).unwrap();
        mirror(&mut pm);
        let alpha: Vec<u8> = pm.pixels().iter().map(|p| p.alpha()).collect();
        assert_eq!(alpha, [0, 0, 255, 0, 0, 0]);
    }

    #[test]
    fn tint_colors_the_art_and_keeps_alpha() {
        let mut pm = Pixmap::new(1, 2).unwrap();
        pm.pixels_mut()[0] = PremultipliedColorU8::from_rgba(128, 128, 128, 128).unwrap();
        tint(&mut pm, [0xb4, 0xbe, 0xfe]);
        let p = pm.pixels()[0];
        assert_eq!(
            (p.red(), p.green(), p.blue(), p.alpha()),
            (90, 95, 127, 128)
        );
        assert_eq!(pm.pixels()[1].alpha(), 0);
    }

    #[test]
    fn outline_keeps_only_solid_pixels_next_to_clear_ones() {
        let mut pm = Pixmap::new(5, 5).unwrap();
        let solid = PremultipliedColorU8::from_rgba(255, 255, 255, 255).unwrap();
        for y in 1..4 {
            for x in 1..4 {
                pm.pixels_mut()[y * 5 + x] = solid;
            }
        }
        outline(&mut pm, [10, 20, 30]);
        let alpha: Vec<u8> = pm.pixels().iter().map(|p| p.alpha()).collect();
        assert_eq!(
            alpha.iter().filter(|&&a| a == 255).count(),
            8,
            "ring of the 3x3 block"
        );
        assert_eq!(alpha[12], 0, "centre cleared");
        let p = pm.pixels()[6];
        assert_eq!((p.red(), p.green(), p.blue()), (10, 20, 30));
    }

    #[test]
    fn for_pane_is_stable_covers_every_species() {
        let seen: std::collections::HashSet<Species> = (1..=11)
            .map(|n| Species::for_pane(&format!("%{n}")))
            .collect();
        assert_eq!(seen.len(), 11);
        assert_eq!(Species::for_pane("%828"), Species::for_pane("%828"));
        assert_eq!(Species::for_pane("abc"), Species::for_pane("abc"));
        assert_eq!(Species::for_pane(""), Species::for_pane(""));
    }

    #[test]
    fn presets_map_to_art() {
        assert_eq!(Species::for_preset("None"), None);
        assert_eq!(Species::for_preset("Fox"), Some(Species::Fox));
        assert_eq!(Species::for_preset("Pikachu"), Some(Species::Hamster));
        assert_eq!(Species::for_preset("Toon fox"), Some(Species::ToonFox));
        for s in Species::ALL {
            let name = crate::ui::pet::PET_PRESETS
                .iter()
                .map(|p| p.name)
                .find(|&n| Species::for_preset(n) == Some(s));
            assert!(name.is_some(), "{s:?} has no preset");
        }
    }
}
