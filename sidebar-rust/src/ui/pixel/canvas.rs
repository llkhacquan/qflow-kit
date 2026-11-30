use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path as FsPath, PathBuf};
use std::rc::Rc;
use std::sync::OnceLock;

use tiny_skia::{
    BlendMode, Color, FillRule, FilterQuality, Paint, Path, PathBuilder, Pixmap, PixmapPaint, Rect,
    Stroke, StrokeDash, Transform,
};

use super::geom::Geom;

pub type Rgb = [u8; 3];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum FontRole {
    Regular,
    Italic,
    LightItalic,
    Medium,
    SemiBold,
    Bold,
    Icon,
}

pub struct Fonts {
    regular: OutlineFont,
    italic: OutlineFont,
    light_italic: OutlineFont,
    medium: OutlineFont,
    semi_bold: OutlineFont,
    bold: OutlineFont,
    icon: OutlineFont,
    /// Text size and baseline in cell heights.
    pub text: (f32, f32),
}

impl Fonts {
    fn get(&self, role: FontRole) -> &OutlineFont {
        match role {
            FontRole::Regular => &self.regular,
            FontRole::Italic => &self.italic,
            FontRole::LightItalic => &self.light_italic,
            FontRole::Medium => &self.medium,
            FontRole::SemiBold => &self.semi_bold,
            FontRole::Bold => &self.bold,
            FontRole::Icon => &self.icon,
        }
    }
}

const GLYPH_CACHE_CAP: usize = 4096;

struct Glyph {
    xmin: i32,
    ymin: i32,
    width: usize,
    height: usize,
    advance: f32,
    coverage: Vec<u8>,
}

/// outlines parsed per glyph from the mapped file: fontdue's full parse of
/// these 7 faces cost 128 MB per process; mapped pages are shared across sidebars
pub struct OutlineFont {
    face: ttf_parser::Face<'static>,
}

impl OutlineFont {
    fn open(path: &FsPath, index: u32) -> Option<Self> {
        let file = std::fs::File::open(path).ok()?;
        // SAFETY: installers replace by rename (old inode stays mapped); an in-place
        // overwrite (`cp` onto the file) => SIGBUS on the next glyph read
        let map = unsafe { memmap2::Mmap::map(&file) }.ok()?;
        let data: &'static [u8] = Box::leak(Box::new(map));
        let face = ttf_parser::Face::parse(data, index).ok()?;
        Some(OutlineFont { face })
    }

    fn glyph_id(&self, c: char) -> Option<ttf_parser::GlyphId> {
        self.face.glyph_index(c).filter(|g| g.0 != 0)
    }

    /// per thread cache: a 48 frame card set draws 3408 glyphs at ~5 us each uncached
    fn cached(&self, c: char, px: f32) -> Option<Rc<Glyph>> {
        type Key = (usize, char, u32);
        thread_local! {
            static GLYPHS: RefCell<HashMap<Key, Option<Rc<Glyph>>>> = RefCell::new(HashMap::new());
        }
        let key = (std::ptr::from_ref(self) as usize, c, px.to_bits());
        GLYPHS.with_borrow_mut(|m| {
            if let Some(g) = m.get(&key) {
                return g.clone();
            }
            if m.len() >= GLYPH_CACHE_CAP {
                m.clear();
            }
            m.entry(key)
                .or_insert_with(|| self.raster(c, px).map(Rc::new))
                .clone()
        })
    }

    fn kern(&self, left: char, right: char, px: f32) -> Option<f32> {
        let (l, r) = (self.glyph_id(left)?, self.glyph_id(right)?);
        let kern = self.face.tables().kern?;
        let v = kern
            .subtables
            .into_iter()
            .filter(|t| t.horizontal && !t.variable)
            .find_map(|t| t.glyphs_kerning(l, r))?;
        Some(f32::from(v) * px / f32::from(self.face.units_per_em()))
    }

    /// bitmap = whole pixels around the scaled outline box, `ymin` up from the baseline
    fn raster(&self, c: char, px: f32) -> Option<Glyph> {
        let id = self.glyph_id(c)?;
        let s = px / f32::from(self.face.units_per_em());
        let advance = f32::from(self.face.glyph_hor_advance(id).unwrap_or(0)) * s;
        let mut path = OutlinePath(PathBuilder::new());
        let empty = Glyph {
            xmin: 0,
            ymin: 0,
            width: 0,
            height: 0,
            advance,
            coverage: Vec::new(),
        };
        let Some(bbox) = self.face.outline_glyph(id, &mut path) else {
            return Some(empty);
        };
        let Some(path) = path.0.finish() else {
            return Some(empty);
        };
        let x0 = (f32::from(bbox.x_min) * s).floor();
        let y0 = (f32::from(bbox.y_min) * s).floor();
        let width = ((f32::from(bbox.x_max) * s).ceil() - x0) as u32;
        let height = ((f32::from(bbox.y_max) * s).ceil() - y0) as u32;
        let Some(mut pm) = Pixmap::new(width, height) else {
            return Some(empty);
        };
        let t = Transform::from_row(s, 0.0, 0.0, -s, -x0, height as f32 + y0);
        pm.fill_path(&path, &paint(Color::WHITE), FillRule::Winding, t, None);
        Some(Glyph {
            xmin: x0 as i32,
            ymin: y0 as i32,
            width: width as usize,
            height: height as usize,
            advance,
            coverage: pm.data().chunks_exact(4).map(|p| p[3]).collect(),
        })
    }
}

struct OutlinePath(PathBuilder);

impl ttf_parser::OutlineBuilder for OutlinePath {
    fn move_to(&mut self, x: f32, y: f32) {
        self.0.move_to(x, y);
    }
    fn line_to(&mut self, x: f32, y: f32) {
        self.0.line_to(x, y);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        self.0.quad_to(x1, y1, x, y);
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        self.0.cubic_to(x1, y1, x2, y2, x, y);
    }
    fn close(&mut self) {
        self.0.close();
    }
}

const HELVETICA: &str = "/System/Library/Fonts/HelveticaNeue.ttc";
const HELVETICA_TEXT: (f32, f32) = (0.64, 0.74);
const HACK_NERD: &str = "HackNerdFont-Regular.ttf";
// ghostty's built-in font when the config sets no font-family
const GHOSTTY_DEFAULT_FAMILY: &str = "JetBrains Mono";

fn font_file(name: &str) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Fonts"));
    home.into_iter()
        .chain([PathBuf::from("/Library/Fonts")])
        .map(|dir| dir.join(name))
        .find(|p| p.exists())
}

fn ghostty_family(config: &str) -> Option<String> {
    config.lines().find_map(|l| {
        let (k, v) = l.split_once('=')?;
        let v = v.trim().trim_matches('"');
        (k.trim() == "font-family" && !v.is_empty()).then(|| v.to_string())
    })
}

fn terminal_family() -> String {
    let dir = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")));
    dir.and_then(|d| std::fs::read_to_string(d.join("ghostty/config")).ok())
        .and_then(|c| ghostty_family(&c))
        .unwrap_or_else(|| GHOSTTY_DEFAULT_FAMILY.to_string())
}

/// Faces of an installed family by the "FamilyName-Style.ttf" file
/// convention; a missing optional face falls back to a near one.
fn family_fonts(family: &str, icon: OutlineFont) -> Option<Fonts> {
    let stem: String = family.split_whitespace().collect();
    let read = |style: &str| OutlineFont::open(&font_file(&format!("{stem}-{style}.ttf"))?, 0);
    let regular = read("Regular")?;
    let text = cell_text(&regular)?;
    Some(Fonts {
        italic: read("Italic").or_else(|| read("Regular"))?,
        light_italic: read("LightItalic")
            .or_else(|| read("Italic"))
            .or_else(|| read("Regular"))?,
        medium: read("Medium").or_else(|| read("Regular"))?,
        semi_bold: read("SemiBold").or_else(|| read("Bold"))?,
        bold: read("Bold")?,
        regular,
        icon,
        text,
    })
}

/// Size and baseline that match the terminal's own text: the terminal sizes
/// its cell from the same line metrics.
fn cell_text(font: &OutlineFont) -> Option<(f32, f32)> {
    let f = &font.face;
    let (ascent, line_gap) = (f32::from(f.ascender()), f32::from(f.line_gap()));
    let new_line = ascent - f32::from(f.descender()) + line_gap;
    (new_line > 0.0).then(|| {
        let size = f32::from(f.units_per_em()) / new_line;
        (
            size,
            (ascent + line_gap / 2.0) / f32::from(f.units_per_em()) * size,
        )
    })
}

/// None when a font is missing: callers fall back to text cards.
pub fn fonts() -> Option<&'static Fonts> {
    static F: OnceLock<Option<Fonts>> = OnceLock::new();
    F.get_or_init(|| {
        let icon = || OutlineFont::open(&font_file(HACK_NERD)?, 0);
        if let Some(f) = family_fonts(&terminal_family(), icon()?) {
            return Some(f);
        }
        let helvetica = |index| OutlineFont::open(FsPath::new(HELVETICA), index);
        Some(Fonts {
            regular: helvetica(0)?,
            italic: helvetica(2)?,
            light_italic: helvetica(8)?,
            medium: helvetica(10)?,
            semi_bold: helvetica(1)?,
            bold: helvetica(1)?,
            icon: icon()?,
            text: HELVETICA_TEXT,
        })
    })
    .as_ref()
}

#[cfg(test)]
pub fn has_icon_glyph(c: char) -> bool {
    fonts()
        .and_then(|f| f.icon.raster(c, 20.0))
        .is_some_and(|g| g.coverage.iter().any(|&a| a > 0))
}

pub fn text_metrics() -> (f32, f32) {
    fonts().map_or(HELVETICA_TEXT, |f| f.text)
}

pub fn rgba([r, g, b]: Rgb, a: u8) -> Color {
    Color::from_rgba8(r, g, b, a)
}

fn paint(c: Color) -> Paint<'static> {
    let mut p = Paint::default();
    p.set_color(c);
    p.anti_alias = true;
    p
}

/// Scales `img` into the box, keeping its aspect, centered.
pub fn draw_fit(pm: &mut Pixmap, img: &Pixmap, (x, y, w, h): (f32, f32, f32, f32), smooth: bool) {
    let s = (w / img.width() as f32).min(h / img.height() as f32);
    let (dw, dh) = (img.width() as f32 * s, img.height() as f32 * s);
    let t = Transform::from_row(s, 0.0, 0.0, s, x + (w - dw) / 2.0, y + (h - dh) / 2.0);
    let paint = PixmapPaint {
        quality: if smooth {
            FilterQuality::Bicubic
        } else {
            FilterQuality::Nearest
        },
        ..Default::default()
    };
    pm.draw_pixmap(0, 0, img.as_ref(), &paint, t, None);
}

pub struct Canvas {
    pub pm: Pixmap,
    pub geom: Geom,
    fonts: &'static Fonts,
}

impl Canvas {
    pub fn new(geom: Geom) -> Option<Self> {
        let (w, h) = geom.px();
        Some(Canvas {
            pm: Pixmap::new(w, h)?,
            geom,
            fonts: fonts()?,
        })
    }

    pub fn fill_path(&mut self, path: &Path, c: Color) {
        self.pm.fill_path(
            path,
            &paint(c),
            FillRule::Winding,
            Transform::identity(),
            None,
        );
    }

    pub fn stroke_path(&mut self, path: &Path, width: f32, c: Color) {
        let stroke = Stroke {
            width,
            ..Default::default()
        };
        self.pm
            .stroke_path(path, &paint(c), &stroke, Transform::identity(), None);
    }

    pub fn dashed_hline(
        &mut self,
        (x0, x1): (f32, f32),
        y: f32,
        width: f32,
        dash: [f32; 2],
        c: Color,
    ) {
        let mut pb = PathBuilder::new();
        pb.move_to(x0, y);
        pb.line_to(x1, y);
        let Some(path) = pb.finish() else {
            return;
        };
        let stroke = Stroke {
            width,
            dash: StrokeDash::new(dash.to_vec(), 0.0),
            ..Default::default()
        };
        self.pm
            .stroke_path(&path, &paint(c), &stroke, Transform::identity(), None);
    }

    pub fn dot(&mut self, x: f32, y: f32, r: f32, c: Color) {
        if let Some(p) = PathBuilder::from_circle(x, y, r) {
            self.fill_path(&p, c);
        }
    }

    /// Replaces pixels instead of blending, so the rect ends exactly `c`.
    pub fn set_rect(&mut self, x: f32, y: f32, w: f32, h: f32, c: Color) {
        let Some(rect) = Rect::from_xywh(x, y, w, h) else {
            return;
        };
        let mut p = paint(c);
        p.anti_alias = false;
        p.blend_mode = BlendMode::Source;
        self.pm.fill_rect(rect, &p, Transform::identity(), None);
    }

    pub fn image(&mut self, img: &Pixmap, x: f32, y: f32, w: f32, h: f32, smooth: bool) {
        draw_fit(&mut self.pm, img, (x, y, w, h), smooth);
    }

    /// Glyphs that would cross `max_x` are dropped whole, never cut. A glyph
    /// the role font lacks comes from the icon font; one neither has is
    /// skipped. Returns the pen x after the last glyph drawn.
    #[allow(clippy::too_many_arguments)]
    pub fn text(
        &mut self,
        role: FontRole,
        text: &str,
        px: f32,
        x: f32,
        baseline: f32,
        max_x: f32,
        color: Rgb,
    ) -> f32 {
        self.glyphs(role, text, px, x, baseline, max_x, Some(color))
    }

    /// Pen x after `text` as `text` would draw it, without drawing.
    pub fn measure(&mut self, role: FontRole, text: &str, px: f32, x: f32, max_x: f32) -> f32 {
        self.glyphs(role, text, px, x, 0.0, max_x, None)
    }

    #[allow(clippy::too_many_arguments)]
    fn glyphs(
        &mut self,
        role: FontRole,
        text: &str,
        px: f32,
        x: f32,
        baseline: f32,
        max_x: f32,
        color: Option<Rgb>,
    ) -> f32 {
        let main = self.fonts.get(role);
        let icon = &self.fonts.icon;
        let (pw, ph) = (self.pm.width() as i32, self.pm.height() as i32);
        let data = self.pm.data_mut();
        let mut pen = x;
        let mut prev = None;
        for c in text.chars() {
            let Some((font, m)) = [main, icon]
                .into_iter()
                .find_map(|f| Some((f, f.cached(c, px)?)))
            else {
                continue;
            };
            let advance = if std::ptr::eq(font, icon) {
                // nerd glyphs ink past their advance
                m.advance.max((m.xmin + m.width as i32) as f32 + 0.1 * px)
            } else {
                m.advance
            };
            pen += prev.and_then(|p| font.kern(p, c, px)).unwrap_or(0.0);
            if pen + advance > max_x || pen + (m.xmin + m.width as i32) as f32 > max_x {
                break;
            }
            let Some([r, g, b]) = color else {
                pen += advance;
                prev = Some(c);
                continue;
            };
            let gx = (pen + m.xmin as f32).round() as i32;
            let gy = (baseline - m.height as f32 - m.ymin as f32).round() as i32;
            for row in 0..m.height as i32 {
                for col in 0..m.width as i32 {
                    let (dx, dy) = (gx + col, gy + row);
                    if dx < 0 || dy < 0 || dx >= pw || dy >= ph {
                        continue;
                    }
                    let a = u32::from(m.coverage[(row * m.width as i32 + col) as usize]);
                    if a == 0 {
                        continue;
                    }
                    let i = ((dy * pw + dx) * 4) as usize;
                    let inv = 255 - a;
                    for (k, src) in [r, g, b, 255].into_iter().enumerate() {
                        let d = u32::from(data[i + k]);
                        data[i + k] = ((u32::from(src) * a + d * inv) / 255) as u8;
                    }
                }
            }
            pen += advance;
            prev = Some(c);
        }
        pen
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ghostty_family_reads_the_first_set_value() {
        let cfg =
            "font-size = 13\nfont-family = \"\"\nfont-family = \"Fira Code\"\nfont-family = Hack\n";
        assert_eq!(ghostty_family(cfg).as_deref(), Some("Fira Code"));
        assert_eq!(ghostty_family("font-size = 13\n"), None);
    }

    fn canvas() -> Canvas {
        let geom = Geom {
            cols: 20,
            rows: 2,
            cell: (16, 34),
        };
        Canvas::new(geom).expect("fonts installed")
    }

    fn inked(c: &Canvas) -> usize {
        c.pm.data().chunks_exact(4).filter(|p| p[3] > 0).count()
    }

    #[test]
    fn glyph_missing_from_the_text_face_comes_from_the_icon_font() {
        let mut c = canvas();
        let branch = '\u{F062C}';
        assert!(fonts().unwrap().regular.glyph_id(branch).is_none());
        let end = c.text(
            FontRole::Regular,
            &branch.to_string(),
            20.0,
            2.0,
            30.0,
            300.0,
            [255; 3],
        );
        assert!(end > 2.0 + 10.0, "{end}");
        assert!(inked(&c) > 20);
    }

    #[test]
    fn glyph_in_no_font_is_skipped() {
        let mut c = canvas();
        let end = c.text(
            FontRole::Regular,
            "\u{10FFFD}",
            20.0,
            2.0,
            30.0,
            300.0,
            [255; 3],
        );
        assert_eq!(end, 2.0);
        assert_eq!(inked(&c), 0);
    }

    #[test]
    fn icon_role_draws_from_the_icon_font() {
        let mut c = canvas();
        let end = c.text(
            FontRole::Icon,
            "\u{F140C}",
            20.0,
            2.0,
            30.0,
            300.0,
            [255; 3],
        );
        assert!(end > 2.0 + 10.0, "{end}");
        assert!(inked(&c) > 20);
    }

    #[test]
    fn terminal_text_fills_most_of_the_cell() {
        let (size, baseline) = text_metrics();
        assert!((0.55..0.9).contains(&size), "{size}");
        assert!(baseline > size * 0.6 && baseline < 1.0, "{baseline}");
    }
}
