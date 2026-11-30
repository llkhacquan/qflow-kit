use std::f32::consts::{FRAC_PI_2, PI};

use tiny_skia::{Path, PathBuilder};

/// Gap between the image edge and the frame line, in units. Every border
/// style's `reach` must stay within `MAX_REACH`, or glow clips at the image
/// edge; the last unit is anti-alias spill on a 17 px cell.
pub const INSET: f32 = 4.0;
pub const MAX_REACH: f32 = INSET - 1.0;
/// The top and bottom edges run through the middle of the first and last
/// rows, so the title and the index can sit in notches on them.
pub const TOP_LINE: f32 = 0.5;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Geom {
    pub cols: u16,
    pub rows: u16,
    pub cell: (u32, u32),
}

impl Geom {
    pub fn px(&self) -> (u32, u32) {
        (
            u32::from(self.cols) * self.cell.0,
            u32::from(self.rows) * self.cell.1,
        )
    }

    pub fn unit(&self) -> f32 {
        self.cell.1 as f32 / 17.0
    }

    pub fn x(&self, cols: f32) -> f32 {
        cols * self.cell.0 as f32
    }

    pub fn y(&self, rows: f32) -> f32 {
        rows * self.cell.1 as f32
    }

    pub fn frame(&self) -> Rounded {
        let (w, h) = self.px();
        let inset = INSET * self.unit();
        let top = self.y(TOP_LINE).max(inset);
        let bot = self.y(TOP_LINE).max(inset);
        let (w, h) = (w as f32 - 2.0 * inset, (h as f32 - top - bot).max(0.0));
        Rounded {
            x: inset,
            y: top,
            w,
            h,
            r: (0.7 * self.cell.1 as f32).min(w / 2.0).min(h / 2.0),
            open_top: false,
            open_bottom: false,
            ext_top: top,
            ext_bot: bot,
        }
    }
}

/// Which ends of a card image carry the rounded frame. A grouped card shares
/// one frame with its neighbours: its open ends run to the image edge so the
/// side lines of stacked images meet.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Edges {
    #[default]
    Single,
    First,
    Middle,
    Last,
}

impl Edges {
    pub const ALL: [Edges; 4] = [Edges::Single, Edges::First, Edges::Middle, Edges::Last];

    pub fn name(self) -> &'static str {
        match self {
            Edges::Single => "single",
            Edges::First => "first",
            Edges::Middle => "middle",
            Edges::Last => "last",
        }
    }

    pub fn by_name(name: &str) -> Option<Edges> {
        Edges::ALL.into_iter().find(|e| e.name() == name)
    }

    pub fn open_top(self) -> bool {
        matches!(self, Edges::Middle | Edges::Last)
    }

    pub fn open_bottom(self) -> bool {
        matches!(self, Edges::First | Edges::Middle)
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Rounded {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub r: f32,
    pub open_top: bool,
    pub open_bottom: bool,
    /// How far an open end runs past the frame box, to the image edge.
    pub ext_top: f32,
    pub ext_bot: f32,
}

enum Seg {
    Line((f32, f32), (f32, f32)),
    Arc((f32, f32), f32, f32),
}

impl Seg {
    fn len(&self) -> f32 {
        match *self {
            Seg::Line((ax, ay), (bx, by)) => (bx - ax).hypot(by - ay),
            Seg::Arc(_, r, _) => FRAC_PI_2 * r,
        }
    }

    fn start(&self) -> (f32, f32) {
        self.at(0.0)
    }

    fn at(&self, s: f32) -> (f32, f32) {
        match *self {
            Seg::Line((ax, ay), (bx, by)) => {
                let len = self.len();
                let f = if len > 0.0 { s / len } else { 0.0 };
                (ax + (bx - ax) * f, ay + (by - ay) * f)
            }
            Seg::Arc((cx, cy), r, a0) => {
                let a = a0 + s / r;
                (cx + r * a.cos(), cy + r * a.sin())
            }
        }
    }
}

impl Rounded {
    pub fn with_open(self, top: bool, bottom: bool) -> Self {
        Rounded {
            open_top: top,
            open_bottom: bottom,
            ..self
        }
    }

    fn segs(&self) -> Vec<Seg> {
        let Rounded {
            x,
            y,
            w,
            h,
            r,
            ext_top,
            ext_bot,
            ..
        } = *self;
        let (top, bot) = (y - ext_top, y + h + ext_bot);
        let tl = Seg::Arc((x + r, y + r), r, PI);
        let tr = Seg::Arc((x + w - r, y + r), r, -FRAC_PI_2);
        let br = Seg::Arc((x + w - r, y + h - r), r, 0.0);
        let bl = Seg::Arc((x + r, y + h - r), r, FRAC_PI_2);
        match (self.open_top, self.open_bottom) {
            (false, false) => vec![
                Seg::Line((x + r, y), (x + w - r, y)),
                tr,
                Seg::Line((x + w, y + r), (x + w, y + h - r)),
                br,
                Seg::Line((x + w - r, y + h), (x + r, y + h)),
                bl,
                Seg::Line((x, y + h - r), (x, y + r)),
                tl,
            ],
            (false, true) => vec![
                Seg::Line((x, bot), (x, y + r)),
                tl,
                Seg::Line((x + r, y), (x + w - r, y)),
                tr,
                Seg::Line((x + w, y + r), (x + w, bot)),
            ],
            (true, false) => vec![
                Seg::Line((x + w, top), (x + w, y + h - r)),
                br,
                Seg::Line((x + w - r, y + h), (x + r, y + h)),
                bl,
                Seg::Line((x, y + h - r), (x, top)),
            ],
            (true, true) => vec![
                Seg::Line((x + w, top), (x + w, bot)),
                Seg::Line((x, bot), (x, top)),
            ],
        }
    }

    pub fn path(&self) -> Option<Path> {
        const K: f32 = 0.552_285;
        let mut pb = PathBuilder::new();
        let mut cur: Option<(f32, f32)> = None;
        for seg in self.segs() {
            let from = seg.start();
            // arc ends carry cos/sin error => exact compare starts stray subpaths
            if cur.is_none_or(|(x, y)| (x - from.0).hypot(y - from.1) > 0.01) {
                pb.move_to(from.0, from.1);
            }
            cur = Some(match seg {
                Seg::Line(_, to) => {
                    pb.line_to(to.0, to.1);
                    to
                }
                Seg::Arc(_, r, a0) => {
                    let a1 = a0 + FRAC_PI_2;
                    let (p0, p3) = (seg.at(0.0), seg.at(seg.len()));
                    let k = K * r;
                    pb.cubic_to(
                        p0.0 - k * a0.sin(),
                        p0.1 + k * a0.cos(),
                        p3.0 + k * a1.sin(),
                        p3.1 - k * a1.cos(),
                        p3.0,
                        p3.1,
                    );
                    p3
                }
            });
        }
        if !self.open_top && !self.open_bottom {
            pb.close();
        }
        pb.finish()
    }

    /// The area inside the outline; open ends close along the image edge.
    pub fn fill_path(&self) -> Option<Path> {
        if self.open_top && self.open_bottom {
            let rect = tiny_skia::Rect::from_xywh(
                self.x,
                self.y - self.ext_top,
                self.w,
                self.h + self.ext_top + self.ext_bot,
            )?;
            return Some(PathBuilder::from_rect(rect));
        }
        self.path()
    }

    pub fn perimeter(&self) -> f32 {
        self.segs().iter().map(Seg::len).sum()
    }

    /// Point at distance `d` along the outline, clockwise. A closed outline
    /// starts at the top-left end of the top edge. An open one starts at its
    /// first free end: left side for open bottom, right side otherwise.
    pub fn point_at(&self, d: f32) -> (f32, f32) {
        let segs = self.segs();
        let total: f32 = segs.iter().map(Seg::len).sum();
        let mut d = d.rem_euclid(total);
        for seg in &segs {
            if d <= seg.len() {
                return seg.at(d);
            }
            d -= seg.len();
        }
        segs[0].start()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn point_at_walks_the_outline() {
        let f = Rounded {
            x: 0.0,
            y: 0.0,
            w: 100.0,
            h: 40.0,
            r: 10.0,
            ..Rounded::default()
        };
        let close = |(ax, ay): (f32, f32), (bx, by): (f32, f32)| {
            (ax - bx).abs() < 1e-3 && (ay - by).abs() < 1e-3
        };
        assert!(close(f.point_at(0.0), (10.0, 0.0)));
        assert!(close(f.point_at(80.0), (90.0, 0.0)));
        assert!(close(f.point_at(f.perimeter()), (10.0, 0.0)));
        let quarter_arc = FRAC_PI_2 * 10.0;
        assert!(close(f.point_at(80.0 + quarter_arc), (100.0, 10.0)));
    }

    fn close((ax, ay): (f32, f32), (bx, by): (f32, f32)) -> bool {
        (ax - bx).abs() < 1e-3 && (ay - by).abs() < 1e-3
    }

    fn frame(top: bool, bottom: bool) -> (Rounded, f32) {
        let g = Geom {
            cols: 20,
            rows: 4,
            cell: (16, 34),
        };
        (g.frame().with_open(top, bottom), g.px().1 as f32)
    }

    #[test]
    fn open_bottom_runs_from_the_image_bottom_up_and_back_down() {
        let (f, img_h) = frame(false, true);
        assert!(close(f.point_at(0.0), (f.x, img_h)));
        assert!(close(f.point_at(f.perimeter()), (f.x, img_h)));
        assert!(close(
            f.point_at(f.perimeter() - 1e-2),
            (f.x + f.w, img_h - 1e-2)
        ));
        let b = f.path().unwrap().bounds();
        assert!((b.bottom() - img_h).abs() < 1e-3, "{b:?}");
        assert!((b.top() - f.y).abs() < 1e-3, "{b:?}");
    }

    #[test]
    fn open_top_mirrors_open_bottom() {
        let (f, img_h) = frame(true, false);
        assert!(close(f.point_at(0.0), (f.x + f.w, 0.0)));
        assert!(close(f.point_at(f.perimeter()), (f.x + f.w, 0.0)));
        let b = f.path().unwrap().bounds();
        assert!(b.top().abs() < 1e-3, "{b:?}");
        assert!((b.bottom() - (f.y + f.h)).abs() < 1e-3 && b.bottom() < img_h);
    }

    #[test]
    fn both_open_is_two_edge_to_edge_lines() {
        let (f, img_h) = frame(true, true);
        assert!((f.perimeter() - 2.0 * img_h).abs() < 1e-3);
        assert!(close(f.point_at(0.0), (f.x + f.w, 0.0)));
        assert!(close(f.point_at(img_h), (f.x + f.w, img_h)));
        assert!(close(f.point_at(img_h + 1e-3), (f.x, img_h - 1e-3)));
        let b = f.path().unwrap().bounds();
        assert!(b.top().abs() < 1e-3 && (b.bottom() - img_h).abs() < 1e-3);
    }

    #[test]
    fn closed_frame_is_one_subpath_at_any_width() {
        for cols in 10..120 {
            for cell in [(7, 15), (8, 17), (15, 34), (16, 34)] {
                let path = Geom {
                    cols,
                    rows: 4,
                    cell,
                }
                .frame()
                .path()
                .unwrap();
                let moves = path
                    .segments()
                    .filter(|s| matches!(s, tiny_skia::PathSegment::MoveTo(_)))
                    .count();
                assert_eq!(moves, 1, "cols {cols} cell {cell:?}");
            }
        }
    }

    #[test]
    fn edges_name_round_trip() {
        for e in Edges::ALL {
            assert_eq!(Edges::by_name(e.name()), Some(e));
        }
        assert_eq!(Edges::by_name("nope"), None);
        assert!(Edges::Last.open_top() && !Edges::Last.open_bottom());
        assert!(!Edges::First.open_top() && Edges::First.open_bottom());
    }

    #[test]
    fn radius_fits_short_cards() {
        let g = Geom {
            cols: 3,
            rows: 1,
            cell: (8, 17),
        };
        let f = g.frame();
        assert!(f.r <= f.w / 2.0 && f.r <= f.h / 2.0);
    }
}
