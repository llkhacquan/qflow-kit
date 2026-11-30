use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::Range;

use tiny_skia::{Color, Pixmap};

use super::canvas::{Canvas, Rgb, rgba};
use super::geom::{Edges, Geom};
use super::layer::{Anim, Layer};

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Hole {
    pub row: u16,
    pub cols: Range<u16>,
}

pub struct CardScene {
    pub geom: Geom,
    /// Some => opaque backdrop, hole text sits on this exact color (any alpha
    /// shows a seam). None => clear: holes stay transparent so the terminal's
    /// own default bg (translucent, blurred) shows through image and holes alike.
    pub fill: Option<Rgb>,
    pub layers: Vec<Box<dyn Layer>>,
    pub holes: Vec<Hole>,
    /// Open ends fill to the image edge, like the frame they share.
    pub edges: Edges,
    /// One loop for the whole scene; set from the layers, callers may override.
    pub anim: Option<Anim>,
}

impl CardScene {
    pub fn new(
        geom: Geom,
        fill: Option<Rgb>,
        layers: Vec<Box<dyn Layer>>,
        holes: Vec<Hole>,
    ) -> Self {
        let anim = layers.iter().filter_map(|l| l.anim()).reduce(|a, b| Anim {
            frames: a.frames.max(b.frames),
            fps: a.fps.max(b.fps),
        });
        CardScene {
            geom,
            fill,
            layers,
            holes,
            edges: Edges::Single,
            anim,
        }
    }

    pub fn frames(&self) -> u32 {
        self.anim.map_or(1, |a| a.frames.max(1))
    }

    /// Same key => same pixels. fps is left out: it changes timing, not frames.
    pub fn key(&self) -> u64 {
        let mut h = DefaultHasher::new();
        self.geom.hash(&mut h);
        self.fill.hash(&mut h);
        self.holes.hash(&mut h);
        self.edges.hash(&mut h);
        self.frames().hash(&mut h);
        for l in &self.layers {
            l.key(&mut h);
        }
        h.finish()
    }

    pub fn is_hole(&self, row: u16, col: u16) -> bool {
        self.holes
            .iter()
            .any(|h| h.row == row && h.cols.contains(&col))
    }

    /// None when fonts are missing or the size is zero.
    pub fn render(&self, frame: u32) -> Option<Pixmap> {
        let mut c = Canvas::new(self.geom)?;
        let t = self.anim.map_or(0.0, |a| a.t(frame % self.frames()));
        let frame = self.geom.frame();
        let frame = frame.with_open(self.edges.open_top(), self.edges.open_bottom());
        if let (Some(fill), Some(path)) = (self.fill, frame.fill_path()) {
            c.fill_path(&path, rgba(fill, 255));
        }
        for l in &self.layers {
            l.paint(&mut c, t);
        }
        let hole = self.fill.map_or(Color::TRANSPARENT, |f| rgba(f, 255));
        let (cw, ch) = (self.geom.cell.0 as f32, self.geom.cell.1 as f32);
        for h in &self.holes {
            let w = f32::from(h.cols.end.saturating_sub(h.cols.start)) * cw;
            let (x, y) = (f32::from(h.cols.start) * cw, f32::from(h.row) * ch);
            c.set_rect(x, y, w, ch, hole);
        }
        Some(c.pm)
    }

    pub fn render_all(&self) -> Option<Vec<Pixmap>> {
        (0..self.frames()).map(|k| self.render(k)).collect()
    }
}
