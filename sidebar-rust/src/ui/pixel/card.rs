use std::hash::{DefaultHasher, Hash};

use crate::state::{
    KIND_BORDER_BOT, KIND_BORDER_MID, KIND_BORDER_TOP, KIND_INTENT, KIND_INTENT_CONT, KIND_ROLLUP,
    Row,
};
use crate::ui::cards::body;
use crate::ui::decorators::elide_title;
use crate::ui::logo::{self, Logo};
use crate::ui::text::{truncate_to_width, visible_width};

use super::border::{self, Border, BorderStyle, Comet, Solid};
use super::canvas::{self, Canvas, FontRole, Rgb};
use super::context_bar::{self, ContextBar};
use super::geom::{self, Edges, Geom};
use super::layer::{Anim, Divider, EndNotch, Layer, Line, Notch, Picture, Run};
use super::pet::{self, PetSprite, Pose, Species};
use super::placeholder::MAX_CELLS;
use super::scene::{CardScene, Hole};

const TITLE: Rgb = [0xe6, 0xe8, 0xec];
const BODY: Rgb = [0xc8, 0xcc, 0xd4];
pub const DIM: Rgb = [0x8b, 0x91, 0x9a];
const FAINT: Rgb = [0x5c, 0x62, 0x6b];
const BRANCH: Rgb = [0xa6, 0xd1, 0x89];
const LINE_ACTIVE: Rgb = [0xb4, 0xbe, 0xfe];

const TEXT_X: f32 = 2.0;
const TITLE_SCALE: f32 = 0.85;
/// Baseline below the line, in title sizes: centres lowercase and caps on it.
const TITLE_RISE: f32 = 0.36;
const DIVIDER_TITLE_X: f32 = 3.0;
const BAR_COLS: f32 = 8.0;
const PCT_COLS: f32 = 4.0;
const MIN_COLS: u16 = 12;
const MIN_ROWS: u16 = 3;
const STATUS_ROW: u16 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CardState {
    Idle,
    Working,
    NeedsInput,
    Done,
    Waiting,
}

impl CardState {
    pub const ALL: [CardState; 5] = [
        CardState::Idle,
        CardState::Working,
        CardState::NeedsInput,
        CardState::Done,
        CardState::Waiting,
    ];

    pub fn name(self) -> &'static str {
        match self {
            CardState::Idle => "idle",
            CardState::Working => "working",
            CardState::NeedsInput => "needs_input",
            CardState::Done => "done",
            CardState::Waiting => "waiting",
        }
    }

    fn idx(self) -> usize {
        self as usize
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct PixelCfg {
    pub fps: f32,
    /// Border style name per `CardState`, from `border::STYLES`.
    pub border: [&'static str; 5],
    pub comet_frames: u32,
    pub comet_tail: f32,
    pub comet_color: Rgb,
    /// Comet strength on a working card that is not selected.
    pub comet_dim: f32,
    pub tint: Rgb,
    pub cursor_fill: Rgb,
    pub ask_fill: Rgb,
    pub ask_tint: Rgb,
    pub group_fill: Rgb,
}

impl Default for PixelCfg {
    fn default() -> Self {
        PixelCfg {
            fps: 10.0,
            border: ["solid", "comet", "solid", "solid", "solid"],
            comet_frames: 48,
            comet_tail: 0.28,
            comet_color: [0xff, 0xb8, 0x3a],
            comet_dim: 0.4,
            tint: [0x3c, 0x40, 0x50],
            cursor_fill: [0x3e, 0x36, 0x58],
            ask_fill: [0x4a, 0x32, 0x30],
            ask_tint: [0x60, 0x3e, 0x3a],
            group_fill: [0x28, 0x2c, 0x34],
        }
    }
}

impl PixelCfg {
    pub fn border_for(&self, state: CardState, selected: bool) -> Box<dyn BorderStyle> {
        match self.border[state.idx()] {
            "comet" => Box::new(Comet {
                glow: self.comet_color,
                tail: self.comet_tail,
                strength: if selected { 1.0 } else { self.comet_dim },
                anim: Anim {
                    frames: self.comet_frames,
                    fps: self.fps,
                },
                ..Comet::default()
            }),
            name => border::by_name(name).unwrap_or_else(|| Box::new(Solid::default())),
        }
    }

    pub fn set_border(&mut self, state: CardState, name: &str) -> bool {
        match border::STYLES.iter().find(|(n, _)| *n == name) {
            Some((n, _)) => {
                self.border[state.idx()] = n;
                true
            }
            None => false,
        }
    }
}

pub struct CardView<'a> {
    /// Top border through bottom border of one card.
    pub rows: &'a [Row],
    pub state: CardState,
    pub active: bool,
    pub cursor: bool,
    pub shadow: bool,
    pub last: bool,
    /// Drawn in the image over the last two body rows, right end.
    pub pet: Option<Species>,
    pub pet_tint: Option<Rgb>,
    /// Columns of the status label; 0 = no status hole.
    pub status_w: u16,
    pub open: u32,
    pub badge: Option<(char, &'a str)>,
    pub age: Option<(&'a str, Rgb)>,
    pub lead_wall: Option<Rgb>,
    pub lead_trunk: bool,
    pub spike: Option<(u16, Rgb)>,
}

pub fn open_label(n: u32) -> String {
    format!("{}{n}", crate::ui::cards::spine::ROLLUP.open.0)
}

fn open_cols(n: u32) -> u16 {
    visible_width(&open_label(n)) as u16 + 2
}

pub fn hole_runs(text: &str, color: Rgb) -> Vec<(String, Rgb)> {
    runs(text, color, FontRole::Regular, false)
        .into_iter()
        .map(|r| (r.text, r.color))
        .collect()
}

#[derive(Clone, Debug, PartialEq)]
pub enum HoleText {
    Status,
    Open(u32),
    Rollup,
    Text {
        text: String,
        color: Rgb,
        italic: bool,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Slot {
    pub hole: Hole,
    pub text: HoleText,
}

pub struct CardPlan {
    pub scene: CardScene,
    pub slots: Vec<Slot>,
}

/// None when the card has no pixel form (collapsed, a shared border row
/// anywhere but its first row, too narrow or too tall): draw it as `Bordered`.
/// A grouped member starts at its `border_mid` row and, unless last, has no
/// bottom border row.
pub fn build(view: &CardView, cols: u16, cell: (u32, u32), cfg: &PixelCfg) -> Option<CardPlan> {
    let rows = view.rows;
    let n = u16::try_from(rows.len()).ok()?;
    let (first, last) = (rows.first()?, rows.last()?);
    let edges = match (first.kind.as_str(), last.kind.as_str()) {
        (KIND_BORDER_TOP, KIND_BORDER_BOT) => Edges::Single,
        (KIND_BORDER_TOP, k) if !k.starts_with("border") => Edges::First,
        (KIND_BORDER_MID, KIND_BORDER_BOT) => Edges::Last,
        (KIND_BORDER_MID, k) if !k.starts_with("border") => Edges::Middle,
        _ => return None,
    };
    let body_end = if edges.open_bottom() {
        n
    } else {
        n.checked_sub(1)?
    };
    if !(MIN_ROWS..=MAX_CELLS).contains(&n)
        || !(MIN_COLS..=MAX_CELLS).contains(&cols)
        || !first.pane_id.is_empty()
        || rows.iter().skip(1).any(|r| r.kind == KIND_BORDER_MID)
    {
        return None;
    }

    let (size, text_baseline) = canvas::text_metrics();
    let right = f32::from(cols - 1);
    let style = cfg.border_for(view.state, view.active);
    let mut layers: Vec<Box<dyn Layer>> = vec![Box::new(Border { style, edges })];
    if let Some(color) = view.lead_wall {
        layers.push(Box::new(WallLayer {
            color,
            edges,
            trunk: view.lead_trunk,
        }));
    }
    if let Some((row, color)) = view.spike {
        layers.push(Box::new(SpikeLayer { row, color }));
    }
    let mut slots = Vec::new();
    let age_w = |(text, _): (&str, Rgb)| visible_width(text) as u16;
    let age = view.age.filter(|&a| age_w(a) + 2 <= cols / 2);
    let status_w = match (view.age, age) {
        (Some(a), None) => age_w(a),
        _ => view.status_w,
    };

    let mut status_col = cols - 1;
    if view.state == CardState::NeedsInput {
        status_col -= ASK_COLS.min(cols / 3);
        layers.push(Box::new(Blink {
            line: Line {
                runs: vec![Run {
                    text: format!("asking {ASK_GLYPH}"),
                    role: FontRole::Regular,
                    color: RED,
                }],
                size,
                x: f32::from(status_col) + 0.5,
                baseline: f32::from(STATUS_ROW) + text_baseline,
                max_x: right,
            },
            anim: border::Glow::default().pulse,
        }));
    } else if status_w > 0 {
        status_col -= (status_w + 2).min(cols / 3);
        slots.push(Slot {
            hole: Hole {
                row: STATUS_ROW,
                cols: status_col..cols - 1,
            },
            text: HoleText::Status,
        });
    }
    if view.open > 0 && open_cols(view.open) <= cols / 3 {
        let w = open_cols(view.open);
        status_col -= w;
        slots.push(Slot {
            hole: Hole {
                row: STATUS_ROW,
                cols: status_col..status_col + w,
            },
            text: HoleText::Open(view.open),
        });
    }
    let divider = edges.open_top();
    let fill = card_fill(view, edges, cfg);
    let age_cols = age.map_or(0, |a| age_w(a) + 2);
    let badge_cols = view
        .badge
        .map_or(0, |(_, word)| visible_width(word) as u16 + 4);
    let title_cols = cols.saturating_sub(age_cols + badge_cols);
    let label = if divider {
        member_label(&first.text, title_cols)
    } else if first.title.is_empty() {
        card_title(&first.text, title_cols)
    } else {
        card_title(&first.title, title_cols)
    };
    let title_size = size * TITLE_SCALE;
    let x = if divider { DIVIDER_TITLE_X } else { TEXT_X };
    let title_role = if divider {
        FontRole::SemiBold
    } else {
        FontRole::Bold
    };
    let mut title_runs = runs(&label, TITLE, title_role, false);
    if let Some((glyph, word)) = view.badge {
        title_runs.push(Run {
            text: format!("  {glyph}"),
            role: FontRole::Icon,
            color: LINE_ACTIVE,
        });
        title_runs.push(Run {
            text: format!(" {word}"),
            role: title_role,
            color: LINE_ACTIVE,
        });
    }
    let notch_bg = if divider { [fill, fill] } else { [None, fill] };
    let notch = Notch {
        title: Line {
            runs: title_runs,
            size: title_size,
            x,
            baseline: geom::TOP_LINE + TITLE_RISE * title_size,
            max_x: right - 1.0 - f32::from(age_cols),
        },
        y: geom::TOP_LINE,
        bg: notch_bg,
        rainbow: (view.state == CardState::Working).then_some(TITLE),
    };
    let age = age.map(|(text, color)| {
        EndNotch(Notch {
            title: Line {
                runs: vec![Run {
                    text: text.to_string(),
                    role: FontRole::Italic,
                    color,
                }],
                size: title_size,
                x: 0.0,
                baseline: geom::TOP_LINE + TITLE_RISE * title_size,
                max_x: right - 1.0,
            },
            y: geom::TOP_LINE,
            bg: notch_bg,
            rainbow: None,
        })
    });
    layers.push(if divider {
        Box::new(Divider {
            notch,
            color: FAINT,
            start: TEXT_X - 0.5,
            end: f32::from(cols - 2),
        })
    } else {
        Box::new(notch)
    });
    if let Some(age) = age {
        layers.push(Box::new(age));
    }

    let pet_rows = body_end.saturating_sub(pet::ROWS).max(STATUS_ROW + 1)..body_end;
    let pet = view.pet.and_then(|species| {
        let fit = f32::from(pet_rows.len() as u16) * pet::FIT;
        let cols_per_row = cell.1 as f32 * species.aspect() / cell.0 as f32;
        let h = fit.min(f32::from(cols / 3) / cols_per_row);
        let w = (h * cols_per_row).ceil() as u16;
        let col = cols
            .checked_sub(w + 2)
            .filter(|&c| c >= 4 && pet_rows.len() >= 2)?;
        let pose = match view.state {
            CardState::Working => Pose::Run,
            CardState::NeedsInput => Pose::Ask,
            CardState::Idle | CardState::Done | CardState::Waiting => Pose::Sleep,
        };
        layers.push(Box::new(PetSprite {
            species,
            pose,
            color: if view.shadow && !view.last {
                FAINT
            } else {
                view.pet_tint.unwrap_or(LINE_ACTIVE)
            },
            animate: pose == Pose::Run || (!view.shadow && (pose != Pose::Sleep || view.active)),
            fps: cfg.fps,
            outline: view.shadow,
            x: f32::from(col),
            y: f32::from(pet_rows.start) + fit - h,
            w: f32::from(w),
            h,
        }));
        Some(col)
    });

    for (r, row) in rows.iter().enumerate().take(usize::from(body_end)).skip(1) {
        let r = r as u16;
        let end = if r == STATUS_ROW {
            status_col
        } else {
            cols - 1
        };
        let end = match pet {
            Some(col) if pet_rows.contains(&r) => end.min(col),
            _ => end,
        };
        let max_x = (f32::from(end) - 0.3).min(right);
        let baseline = f32::from(r) + text_baseline;
        let text = row.text.trim();
        if row.kind == KIND_ROLLUP {
            slots.push(Slot {
                hole: Hole {
                    row: r,
                    cols: 1..end,
                },
                text: HoleText::Rollup,
            });
            continue;
        }
        if row.kind == KIND_INTENT && view.state == CardState::Working {
            slots.push(Slot {
                hole: Hole {
                    row: r,
                    cols: 1..end,
                },
                text: HoleText::Text {
                    text: text.to_string(),
                    color: BODY,
                    italic: true,
                },
            });
            continue;
        }
        if let Some((logo, name, rest)) = split_model(text) {
            layers.push(Box::new(Picture {
                png: logo.png(),
                x: TEXT_X,
                y: f32::from(r) + 0.15,
                w: 1.4,
                h: 0.7,
            }));
            let mut hole_start = (TEXT_X as u16 + 2 + visible_width(name) as u16).min(end);
            let mut rest = rest.to_string();
            if let Some((usage, left)) = context_bar::split_usage(&rest) {
                let tier = rows
                    .iter()
                    .find(|r| r.kind == KIND_INTENT)
                    .map_or("", |r| &r.context_tier);
                let bar = ContextBar {
                    usage,
                    tier: context_bar::Tier::parse(tier),
                    x: f32::from(hole_start) + 1.0,
                    row: f32::from(r),
                    bar_w: BAR_COLS,
                    pct_w: PCT_COLS,
                    text_size: size,
                    baseline,
                };
                let bar_end = bar.end().ceil() as u16;
                if bar_end <= end
                    && (left.is_empty() || usize::from(end - bar_end) > visible_width(&left))
                {
                    layers.push(Box::new(bar));
                    hole_start = bar_end;
                    rest = left;
                }
            }
            layers.push(Box::new(Line {
                runs: vec![Run {
                    text: name.to_string(),
                    role: FontRole::Regular,
                    color: DIM,
                }],
                size,
                x: TEXT_X + 1.8,
                baseline,
                max_x: f32::from((TEXT_X as u16 + 2 + visible_width(name) as u16).min(end))
                    .min(max_x),
            }));
            if !rest.is_empty() && hole_start < end {
                slots.push(Slot {
                    hole: Hole {
                        row: r,
                        cols: hole_start..end,
                    },
                    text: HoleText::Text {
                        text: rest,
                        color: DIM,
                        italic: false,
                    },
                });
            }
            continue;
        }
        layers.push(Box::new(Line {
            runs: row_runs(&row.kind, text),
            size,
            x: TEXT_X,
            baseline,
            max_x,
        }));
    }

    let geom = Geom {
        cols,
        rows: n,
        cell,
    };
    let holes = slots.iter().map(|s| s.hole.clone()).collect();
    let mut scene = CardScene::new(geom, fill, layers, holes);
    scene.edges = edges;
    Some(CardPlan { scene, slots })
}

const PILL_FILL: Rgb = [0x1b, 0x1e, 0x23];
const PILL_LINE: Rgb = [0x3a, 0x3f, 0x4b];
const PILL_ASK_FILL: Rgb = [0x2a, 0x1e, 0x24];
const PILL_ASK_LINE: Rgb = [0x7a, 0x46, 0x58];
const PILL_ACTIVE_FILL: Rgb = [0x35, 0x3b, 0x52];
const YELLOW: Rgb = [0xf9, 0xe2, 0xaf];
const LAVENDER: Rgb = [0xb4, 0xbe, 0xfe];
const PILL_ROWS: u16 = 2;

/// A collapsed card: one capsule over its `pill` and `pill_pad` rows with
/// status glyph, title and `age` inside. None for any other shape.
pub fn build_pill(view: &CardView, age: &str, cols: u16, cell: (u32, u32)) -> Option<CardPlan> {
    let row = view.rows.first()?;
    if view.rows.len() != usize::from(PILL_ROWS) || !(MIN_COLS..=MAX_CELLS).contains(&cols) {
        return None;
    }
    let rollup = crate::ui::cards::spine::ROLLUP;
    let (glyph, glyph_color): (&[char], Rgb) = match view.state {
        CardState::NeedsInput => (&[rollup.asking.0], RED),
        CardState::Working => (rollup.spinner, YELLOW),
        CardState::Waiting => (&[rollup.waiting.0], LAVENDER),
        CardState::Idle | CardState::Done => (&[rollup.idle.0], FAINT),
    };
    let asking = view.state == CardState::NeedsInput;
    let pill = Pill {
        fill: match (view.active, asking) {
            (true, _) => PILL_ACTIVE_FILL,
            (false, true) => PILL_ASK_FILL,
            (false, false) => PILL_FILL,
        },
        line: match (view.active, asking) {
            (true, _) => LINE_ACTIVE,
            (false, true) => PILL_ASK_LINE,
            (false, false) => PILL_LINE,
        },
        spike: view.spike,
        glyph: (glyph.to_vec(), glyph_color),
        name: row.window_name.clone(),
        title: (
            row.text.trim().to_string(),
            if view.active || view.state == CardState::Working || asking {
                TITLE
            } else {
                DIM
            },
        ),
        age: (age.to_string(), if asking { RED } else { DIM }),
        meter: context_bar::meter(row.context_used, &row.context_tier)
            .map(|(tier, label)| (label, tier.rgb())),
        open: row.open_q,
    };
    let geom = Geom {
        cols,
        rows: PILL_ROWS,
        cell,
    };
    Some(CardPlan {
        scene: CardScene::new(geom, None, vec![Box::new(pill)], Vec::new()),
        slots: Vec::new(),
    })
}

struct Pill {
    fill: Rgb,
    line: Rgb,
    spike: Option<(u16, Rgb)>,
    glyph: (Vec<char>, Rgb),
    name: String,
    title: (String, Rgb),
    age: (String, Rgb),
    meter: Option<(String, Rgb)>,
    open: u32,
}

impl Pill {
    const TOP: f32 = 0.3;
    const GLYPH_X: f32 = 2.0;
    const TITLE_X: f32 = 4.0;
    const END_PAD: f32 = 2.0;
}

impl Layer for Pill {
    fn paint(&self, c: &mut Canvas, t: f32) {
        let g = c.geom;
        let (size, text_baseline) = canvas::text_metrics();
        let px = g.y(size);
        let h = g.y(f32::from(PILL_ROWS) - 2.0 * Self::TOP);
        let shape = geom::Rounded {
            x: g.x(0.5),
            y: g.y(Self::TOP),
            w: g.x(f32::from(g.cols) - 1.0),
            h,
            r: h / 2.0,
            open_top: false,
            open_bottom: false,
            ext_top: 0.0,
            ext_bot: 0.0,
        };
        let width = Solid::default().width * g.unit();
        if let Some((row, color)) = self.spike {
            let mut pb = tiny_skia::PathBuilder::new();
            let y = g.y(f32::from(row) + 0.5);
            pb.move_to(0.0, y);
            pb.line_to(shape.x + shape.r, y);
            if let Some(path) = pb.finish() {
                c.stroke_path(&path, width, canvas::rgba(color, 255));
            }
        }
        if let Some(path) = shape.path() {
            c.fill_path(&path, canvas::rgba(self.fill, 255));
            c.stroke_path(&path, width, canvas::rgba(self.line, 255));
        }

        let baseline = g.y(f32::from(PILL_ROWS) / 2.0 - 0.5 + text_baseline);
        let right = g.x(f32::from(g.cols) - Self::END_PAD);
        let (age, age_color) = &self.age;
        let age_w = c.measure(FontRole::Regular, age, px, 0.0, f32::MAX);
        let age_x = right - age_w;
        c.text(
            FontRole::Regular,
            age,
            px,
            age_x,
            baseline,
            right + 1.0,
            *age_color,
        );
        let (frames, glyph_color) = &self.glyph;
        let n = frames.len().max(1);
        let glyph = frames
            .get((t * n as f32).round() as usize % n)
            .copied()
            .unwrap_or(' ');
        let glyph_x = g.x(Self::GLYPH_X);
        c.text(
            FontRole::Regular,
            &glyph.to_string(),
            px,
            glyph_x,
            baseline,
            g.x(Self::TITLE_X),
            *glyph_color,
        );

        let title_x = g.x(Self::TITLE_X);
        let mut title_end = age_x - g.x(1.0);
        let min_title = g.x(context_bar::METER_MIN_TITLE as f32);
        let mut meter_cut = false;
        if let Some((label, color)) = &self.meter {
            let glyph = context_bar::METER_GLYPH.to_string();
            let full = format!("{glyph} {label}");
            let full_w = c.measure(FontRole::Regular, &full, px, 0.0, f32::MAX);
            let text = if title_end - full_w - g.x(1.0) - title_x >= min_title {
                full
            } else {
                meter_cut = true;
                glyph
            };
            let x = title_end - c.measure(FontRole::Regular, &text, px, 0.0, f32::MAX);
            c.text(
                FontRole::Regular,
                &text,
                px,
                x,
                baseline,
                title_end + 1.0,
                *color,
            );
            title_end = x - g.x(1.0);
        }
        if self.open > 0 && !meter_cut {
            let text = format!("{}{}", crate::ui::cards::spine::ROLLUP.open.0, self.open);
            let w = c.measure(FontRole::Regular, &text, px, 0.0, f32::MAX);
            if title_end - w - g.x(1.0) - title_x >= min_title {
                let x = title_end - w;
                c.text(
                    FontRole::Regular,
                    &text,
                    px,
                    x,
                    baseline,
                    title_end + 1.0,
                    BLUE,
                );
                title_end = x - g.x(1.0);
            }
        }
        let (title, title_color) = &self.title;
        if self.name.is_empty() {
            let text = fit_text(c, title, px, title_x, title_end);
            c.text(
                FontRole::Regular,
                &text,
                px,
                title_x,
                baseline,
                title_end,
                *title_color,
            );
            return;
        }
        let name = fit_text(c, &self.name, px, title_x, title_end);
        c.text(
            FontRole::Regular,
            &name,
            px,
            title_x,
            baseline,
            title_end,
            TITLE,
        );
        let name_end = c.measure(FontRole::Regular, &name, px, title_x, f32::MAX);
        let min = (body::PILL_NAME_SEP.chars().count() + body::PILL_MIN_INTENT) as f32;
        if name == self.name && title_end - name_end >= g.x(min) {
            let rest = format!("{}{title}", body::PILL_NAME_SEP);
            let text = fit_text(c, &rest, px, name_end, title_end);
            c.text(
                FontRole::Regular,
                &text,
                px,
                name_end,
                baseline,
                title_end,
                DIM,
            );
        }
    }

    fn key(&self, h: &mut DefaultHasher) {
        "pill".hash(h);
        (self.fill, self.line, self.spike, &self.glyph).hash(h);
        (&self.name, &self.title, &self.age, &self.meter, self.open).hash(h);
    }

    fn anim(&self) -> Option<Anim> {
        (self.glyph.0.len() > 1).then(|| Anim {
            frames: self.glyph.0.len() as u32,
            fps: 1000.0 / crate::event::TICK_MS_DEFAULT as f32,
        })
    }
}

fn fit_text(c: &mut Canvas, text: &str, px: f32, x: f32, end: f32) -> String {
    let mut out = text.to_string();
    let mut chars: Vec<char> = text.chars().collect();
    while !chars.is_empty() && c.measure(FontRole::Regular, &out, px, x, f32::MAX) > end {
        chars.pop();
        out = format!("{}\u{2026}", chars.iter().collect::<String>().trim_end());
    }
    out
}

const ASK_COLS: u16 = 9;
const ASK_GLYPH: char = '\u{F0625}';

struct WallLayer {
    color: Rgb,
    edges: Edges,
    trunk: bool,
}

impl Layer for WallLayer {
    fn paint(&self, c: &mut Canvas, _t: f32) {
        let f = c.geom.frame();
        let top = if self.edges.open_top() {
            0.0
        } else {
            f.y + f.r
        };
        let bot = if self.edges.open_bottom() || self.trunk {
            c.geom.px().1 as f32
        } else {
            f.y + f.h - f.r
        };
        let mut pb = tiny_skia::PathBuilder::new();
        pb.move_to(f.x, top);
        pb.line_to(f.x, bot);
        if let Some(path) = pb.finish() {
            let w = Solid::default().width * c.geom.unit();
            c.stroke_path(&path, w, canvas::rgba(self.color, 255));
        }
    }

    fn key(&self, h: &mut DefaultHasher) {
        "lead_wall".hash(h);
        self.color.hash(h);
        self.edges.hash(h);
        self.trunk.hash(h);
    }
}

struct SpikeLayer {
    row: u16,
    color: Rgb,
}

impl Layer for SpikeLayer {
    fn paint(&self, c: &mut Canvas, _t: f32) {
        let y = c.geom.y(f32::from(self.row) + 0.5);
        let mut pb = tiny_skia::PathBuilder::new();
        pb.move_to(0.0, y);
        pb.line_to(c.geom.frame().x, y);
        if let Some(path) = pb.finish() {
            let w = Solid::default().width * c.geom.unit();
            c.stroke_path(&path, w, canvas::rgba(self.color, 255));
        }
    }

    fn key(&self, h: &mut DefaultHasher) {
        "spike".hash(h);
        self.row.hash(h);
        self.color.hash(h);
    }
}

struct Blink {
    line: Line,
    anim: Option<Anim>,
}

impl Layer for Blink {
    fn paint(&self, c: &mut Canvas, t: f32) {
        if self.anim.is_none() || border::breath(t) >= 0.4 {
            self.line.paint(c, t);
        }
    }

    fn key(&self, h: &mut DefaultHasher) {
        "blink".hash(h);
        self.line.key(h);
        self.anim.map(|a| a.frames).hash(h);
    }

    fn anim(&self) -> Option<Anim> {
        self.anim
    }
}

fn row_runs(kind: &str, text: &str) -> Vec<Run> {
    let pr = is_pr_text(text);
    if kind == KIND_INTENT || kind == KIND_INTENT_CONT {
        return runs(text, row_color(kind, text), FontRole::Italic, pr);
    }
    if text.starts_with('\u{1F916}') {
        return runs(text, DIM, FontRole::LightItalic, pr);
    }
    if text.starts_with('\u{1F33F}')
        && let Some(i) = text.find(" \u{B7} ")
    {
        let mut out = runs(&text[..i], BRANCH, FontRole::Regular, pr);
        out.extend(runs(&text[i..], DIM, FontRole::LightItalic, pr));
        return out;
    }
    runs(text, row_color(kind, text), FontRole::Regular, pr)
}

fn row_color(kind: &str, text: &str) -> Rgb {
    if kind == KIND_INTENT {
        BODY
    } else if text.starts_with('\u{1F33F}') {
        BRANCH
    } else {
        DIM
    }
}

fn card_fill(view: &CardView, edges: Edges, cfg: &PixelCfg) -> Option<Rgb> {
    if view.state == CardState::NeedsInput {
        Some(if view.active {
            cfg.ask_tint
        } else {
            cfg.ask_fill
        })
    } else if view.active {
        Some(cfg.tint)
    } else if view.cursor {
        Some(cfg.cursor_fill)
    } else if edges != Edges::Single {
        Some(cfg.group_fill)
    } else {
        None
    }
}

fn card_title(text: &str, cols: u16) -> String {
    let text = without_last_mark(text);
    let max = usize::from(cols.saturating_sub(1));
    elide_title(&format!(" {text} "), max).map_or_else(
        || {
            format!(
                "{}\u{2026}",
                truncate_to_width(text.trim(), max.saturating_sub(1))
            )
        },
        |t| t.trim().to_string(),
    )
}

fn member_label(text: &str, cols: u16) -> String {
    let text = without_last_mark(text);
    let last = text.rsplit('/').next().unwrap_or(text).trim();
    card_title(last, cols.saturating_sub(DIVIDER_TITLE_X as u16 + 2))
}

// engine prefixes the last pane's title with ⏎ for text cards; pixel cards draw a pet shadow
fn without_last_mark(text: &str) -> &str {
    let text = text.trim();
    text.strip_prefix('\u{23CE}').map_or(text, str::trim_start)
}

/// Model name and what follows it on a preview row: "Opus 5.5 ◐ · 🟢 40k/1M"
/// => ("Opus 5.5 ◐", "· 🟢 40k/1M").
fn split_model(text: &str) -> Option<(Logo, &str, &str)> {
    let start = std::iter::once(0)
        .chain(text.match_indices(" · ").map(|(i, s)| i + s.len()))
        .find(|&s| logo::logo_for_model(&text[s..]).is_some())?;
    let logo = logo::logo_for_model(&text[start..])?;
    let tail = &text[start..];
    let (name, rest) = match tail.find(" · ") {
        Some(i) => (&tail[..i], tail[i..].trim_start()),
        None => (tail, ""),
    };
    Some((logo, name, rest))
}

struct Icon {
    marker: char,
    glyph: char,
    color: Option<Rgb>,
}

const fn icon(marker: char, glyph: char, color: Option<Rgb>) -> Icon {
    Icon {
        marker,
        glyph,
        color,
    }
}

const GREEN: Rgb = [0xa6, 0xe3, 0xa1];
const RED: Rgb = [0xf3, 0x8b, 0xa8];
const AMBER: Rgb = [0xff, 0xb8, 0x3a];
const BLUE: Rgb = [0x89, 0xb4, 0xfa];
const PURPLE: Rgb = [0xc6, 0xa0, 0xf5];
const MERGED: Rgb = [0xcb, 0xa6, 0xf7];

const ICONS: [Icon; 14] = [
    icon('\u{1F33F}', '\u{F062C}', Some(BRANCH)),
    icon('\u{E725}', '\u{F04C1}', Some(DIM)),
    icon('\u{F09D1}', '\u{F1345}', Some(BODY)),
    icon('\u{26A1}', '\u{F140C}', Some(AMBER)),
    icon('\u{1F41A}', '\u{F018D}', Some(DIM)),
    icon('\u{1F916}', '\u{F167A}', Some(BLUE)),
    icon('\u{23F3}', '\u{F051F}', Some(AMBER)),
    icon('\u{2753}', '\u{F0625}', Some(RED)),
    icon('\u{2705}', '\u{F05E1}', Some(GREEN)),
    icon('\u{274C}', '\u{F015A}', Some(RED)),
    icon('\u{1F44D}', '\u{F0514}', Some(GREEN)),
    icon('\u{270F}', '\u{F0DC9}', Some(AMBER)),
    icon('\u{1F440}', '\u{F06D0}', Some(BLUE)),
    icon('\u{1F7E2}', '\u{25CF}', Some([0x8a, 0xd1, 0x7a])),
];

const DOTS: [(char, Rgb); 3] = [
    ('\u{1F7E1}', [0xe5, 0xc8, 0x70]),
    ('\u{1F7E0}', [0xef, 0x9f, 0x76]),
    ('\u{1F534}', [0xe7, 0x82, 0x84]),
];

const PR_CHECK: Icon = icon('\u{2713}', '\u{F012C}', Some(GREEN));
const PR_FAILED: Icon = icon('\u{2717}', '\u{F0156}', Some(RED));
const PR_ICON: char = '\u{F04C2}';
const PR_CI: char = '\u{F0150}';
const PR_MERGED: char = '\u{F062D}';
const PR_COMMENT: char = '\u{F0182}';

#[cfg(test)]
fn all_glyphs() -> Vec<char> {
    ICONS
        .iter()
        .chain([&PR_CHECK, &PR_FAILED])
        .map(|i| i.glyph)
        .chain([PR_ICON, PR_CI, PR_MERGED, PR_COMMENT])
        .collect()
}

fn is_pr_text(text: &str) -> bool {
    let mut it = text.chars();
    it.next() == Some('#') && it.next().is_some_and(|c| c.is_ascii_digit())
}

fn runs(text: &str, color: Rgb, role: FontRole, pr: bool) -> Vec<Run> {
    let mut out: Vec<Run> = Vec::new();
    let mut push = |s: &str, c: Rgb| match out.last_mut() {
        Some(last) if last.color == c => last.text.push_str(s),
        _ => out.push(Run {
            text: s.to_string(),
            role,
            color: c,
        }),
    };
    let mut i = 0;
    let mut prev = ' ';
    while i < text.len() {
        let rest = &text[i..];
        if pr && let Some(n) = pr_pattern(rest, prev, &mut push) {
            i += n;
            prev = ' ';
            continue;
        }
        let Some(ch) = rest.chars().next() else {
            break;
        };
        i += ch.len_utf8();
        prev = ch;
        let mapped = ICONS
            .iter()
            .find(|ic| ic.marker == ch)
            .map(|ic| (ic.glyph, ic.color))
            .or_else(|| {
                DOTS.iter()
                    .find(|(m, _)| *m == ch)
                    .map(|(_, c)| ('\u{25CF}', Some(*c)))
            })
            .or_else(|| {
                pr.then(|| {
                    [&PR_CHECK, &PR_FAILED]
                        .into_iter()
                        .find(|ic| ic.marker == ch)
                })
                .flatten()
                .map(|ic| (ic.glyph, ic.color))
            });
        match mapped {
            Some((glyph, c)) => push(glyph.encode_utf8(&mut [0; 4]), c.unwrap_or(color)),
            None if ch == '\u{FE0F}' => {}
            None => push(ch.encode_utf8(&mut [0; 4]), color),
        }
    }
    out
}

fn pr_pattern(rest: &str, prev: char, push: &mut impl FnMut(&str, Rgb)) -> Option<usize> {
    let glyph = |g: char| g.to_string();
    let digits = |s: &str| s.len() - s.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    if let Some(after) = rest.strip_prefix('#') {
        let n = digits(after);
        if n > 0 {
            push(&glyph(PR_ICON), PURPLE);
            push(&after[..n], PURPLE);
            return Some(1 + n);
        }
    }
    let word_start = prev == ' ';
    if word_start && rest.starts_with("CI\u{2026}") {
        push(&glyph(PR_CI), AMBER);
        return Some("CI\u{2026}".len());
    }
    if word_start && rest.starts_with("merged") {
        push(&glyph(PR_MERGED), MERGED);
        return Some("merged".len());
    }
    let n = digits(rest);
    let (count, tail) = if n > 0 {
        (&rest[..n], &rest[n..])
    } else {
        ("1", rest)
    };
    let tail = tail.strip_prefix(' ').filter(|_| n > 0).unwrap_or(tail);
    let noun = tail.strip_prefix("new comment")?;
    if n == 0 && !word_start {
        return None;
    }
    let plural = usize::from(noun.starts_with('s'));
    push(&glyph(PR_COMMENT), BODY);
    push(count, BODY);
    Some(rest.len() - noun.len() + plural)
}

#[cfg(test)]
mod tests {
    use super::super::geom;
    use super::*;
    use crate::state::{KIND_GIT, KIND_LOCATION, KIND_PREVIEW, KIND_SESSION};

    const CELL: (u32, u32) = (16, 34);

    fn row(kind: &str, text: &str) -> Row {
        Row {
            kind: kind.into(),
            text: text.into(),
            pane_id: if kind.starts_with("border") {
                String::new()
            } else {
                "%1".into()
            },
            ..Default::default()
        }
    }

    fn fixture() -> Vec<Row> {
        vec![
            row(KIND_BORDER_TOP, " ~//qflow/tmux "),
            row(KIND_INTENT, "  \u{26A1} running cargo test (3s)"),
            row(KIND_PREVIEW, "  \u{1F33F} master \u{B7} 7 unpushed"),
            row(
                KIND_PREVIEW,
                "  Opus 5.5 \u{25D0} \u{B7} \u{1F7E2} 110k/1M \u{B7} $1.36",
            ),
            row(KIND_LOCATION, "  \u{F0FA5} config:qflow"),
            row(KIND_BORDER_BOT, ""),
        ]
    }

    fn view(rows: &[Row], state: CardState) -> CardView<'_> {
        CardView {
            rows,
            state,
            active: false,
            cursor: false,
            shadow: false,
            last: false,
            pet: None,
            pet_tint: None,
            status_w: if state == CardState::Idle { 0 } else { 9 },
            open: 0,
            badge: None,
            age: None,
            lead_wall: None,
            lead_trunk: false,
            spike: None,
        }
    }

    fn plan(rows: &[Row], state: CardState) -> CardPlan {
        build(&view(rows, state), 40, CELL, &PixelCfg::default()).expect("pixel card")
    }

    #[test]
    fn pill_is_one_two_row_image_keyed_by_its_look() {
        let rows = vec![
            Row {
                kind: crate::state::KIND_PILL.into(),
                text: "writing tests".into(),
                pane_id: "%1".into(),
                ..Default::default()
            },
            Row {
                kind: crate::state::KIND_PILL_PAD.into(),
                pane_id: "%1".into(),
                ..Default::default()
            },
        ];
        assert!(build_pill(&view(&rows[..1], CardState::Idle), "1m", 40, CELL).is_none());
        let key = |state, active| {
            let mut v = view(&rows, state);
            v.active = active;
            let p = build_pill(&v, "1m", 40, CELL).expect("pill");
            assert_eq!(p.scene.geom.rows, 2);
            assert!(p.slots.is_empty());
            p.scene.key()
        };
        let keys = [
            key(CardState::Idle, false),
            key(CardState::NeedsInput, false),
            key(CardState::Working, false),
            key(CardState::Idle, true),
        ];
        for (i, a) in keys.iter().enumerate() {
            assert!(keys[i + 1..].iter().all(|b| a != b), "{i}");
        }
        let working = build_pill(&view(&rows, CardState::Working), "1m", 40, CELL).unwrap();
        let spinner = crate::ui::cards::spine::ROLLUP.spinner.len() as u32;
        assert_eq!(
            working.scene.frames(),
            spinner,
            "the spinner turns in the image"
        );
        assert_ne!(
            working.scene.render(0).unwrap().data(),
            working.scene.render(1).unwrap().data()
        );
        let p = build_pill(&view(&rows, CardState::Idle), "1m", 40, CELL).unwrap();
        let px = p.scene.render(0).expect("fonts");
        let mid = px.pixel(20 * CELL.0, CELL.1).unwrap();
        assert_eq!(
            (mid.red(), mid.green(), mid.blue()),
            (0x1b, 0x1e, 0x23),
            "capsule fill"
        );
        assert_eq!(
            px.pixel(2, 2).unwrap().alpha(),
            0,
            "outside the capsule is clear"
        );
    }

    #[test]
    fn follower_pill_draws_bright_name_then_dim_intent_and_drops_intent_when_narrow() {
        let rows = |name: &str, text: &str| {
            vec![
                Row {
                    kind: crate::state::KIND_PILL.into(),
                    text: text.into(),
                    window_name: name.into(),
                    pane_id: "%1".into(),
                    ..Default::default()
                },
                Row {
                    kind: crate::state::KIND_PILL_PAD.into(),
                    pane_id: "%1".into(),
                    ..Default::default()
                },
            ]
        };
        let image = |name: &str, text: &str, cols| {
            let r = rows(name, text);
            let p = build_pill(&view(&r, CardState::Idle), "1m", cols, CELL).unwrap();
            p.scene.render(0).expect("fonts")
        };
        let has_title_ink = |px: &tiny_skia::Pixmap| {
            px.pixels()
                .iter()
                .any(|c| [c.red(), c.green(), c.blue()] == TITLE && c.alpha() == 255)
        };
        assert!(
            !has_title_ink(&image("", "fix the pill", 40)),
            "idle intent stays dim"
        );
        assert!(
            has_title_ink(&image("pill-task", "fix the pill", 40)),
            "name is bright"
        );
        assert_ne!(
            image("pill-task", "fix the pill", 40).data(),
            image("pill-task", "write tests", 40).data(),
            "wide pill shows the intent"
        );
        assert_eq!(
            image("pill-task", "fix the pill", 14).data(),
            image("pill-task", "write tests", 14).data(),
            "narrow pill keeps only the name"
        );
    }

    #[test]
    fn pill_draws_the_context_meter_in_the_tier_color() {
        let rows = |used| {
            let tier = match used {
                212_000 => "red",
                168_000 => "yellow",
                _ => "",
            };
            vec![
                Row {
                    kind: crate::state::KIND_PILL.into(),
                    text: "refactor the sidebar pill renderer".into(),
                    pane_id: "%1".into(),
                    context_used: used,
                    context_tier: tier.into(),
                    ..Default::default()
                },
                Row {
                    kind: crate::state::KIND_PILL_PAD.into(),
                    pane_id: "%1".into(),
                    ..Default::default()
                },
            ]
        };
        let has = |used, cols, tier: context_bar::Tier| {
            let r = rows(used);
            let p = build_pill(&view(&r, CardState::Idle), "1m", cols, CELL).unwrap();
            let px = p.scene.render(0).expect("fonts");
            let [r, g, b] = tier.rgb();
            px.pixels()
                .iter()
                .any(|c| (c.red(), c.green(), c.blue(), c.alpha()) == (r, g, b, 255))
        };
        let key = |used| {
            let r = rows(used);
            build_pill(&view(&r, CardState::Idle), "1m", 40, CELL)
                .unwrap()
                .scene
                .key()
        };
        assert_eq!(key(0), key(150_000), "no meter at 150k");
        assert_ne!(key(150_000), key(168_000));
        assert_ne!(key(168_000), key(212_000));
        assert!(!has(150_000, 40, context_bar::Tier::Yellow));
        assert!(has(168_000, 40, context_bar::Tier::Yellow));
        assert!(has(212_000, 40, context_bar::Tier::Red));
        assert!(
            has(212_000, 16, context_bar::Tier::Red),
            "narrow keeps the glyph"
        );
    }

    #[test]
    fn pill_draws_the_open_count_in_blue_and_drops_it_before_the_meter() {
        let rows = |open_q| {
            vec![
                Row {
                    kind: crate::state::KIND_PILL.into(),
                    text: "refactor the sidebar pill renderer".into(),
                    pane_id: "%1".into(),
                    context_used: 212_000,
                    context_tier: "red".into(),
                    open_q,
                    ..Default::default()
                },
                Row {
                    kind: crate::state::KIND_PILL_PAD.into(),
                    pane_id: "%1".into(),
                    ..Default::default()
                },
            ]
        };
        let ink = |open_q, cols, rgb: Rgb| {
            let r = rows(open_q);
            let p = build_pill(&view(&r, CardState::Idle), "1m", cols, CELL).unwrap();
            let px = p.scene.render(0).expect("fonts");
            px.pixels()
                .iter()
                .any(|c| (c.red(), c.green(), c.blue(), c.alpha()) == (rgb[0], rgb[1], rgb[2], 255))
        };
        let key = |open_q, cols| {
            let r = rows(open_q);
            build_pill(&view(&r, CardState::Idle), "1m", cols, CELL)
                .unwrap()
                .scene
                .key()
        };
        assert!(!ink(0, 40, BLUE), "0 open => nothing");
        assert!(ink(2, 40, BLUE));
        assert!(ink(2, 40, context_bar::Tier::Red.rgb()), "meter stays");
        assert_ne!(key(0, 40), key(2, 40));
        assert_ne!(key(2, 40), key(3, 40));
        assert!(!ink(2, 16, BLUE), "narrow drops the count");
        assert!(
            ink(2, 16, context_bar::Tier::Red.rgb()),
            "narrow keeps the meter glyph"
        );
    }

    #[test]
    fn asking_card_blinks_a_red_label_in_the_image() {
        let rows = fixture();
        let p = plan(&rows, CardState::NeedsInput);
        assert!(
            p.slots.iter().all(|s| s.text != HoleText::Status),
            "the label is drawn, not a hole"
        );
        assert_eq!(
            p.scene.frames(),
            border::Glow::default().pulse.unwrap().frames
        );

        let label_ink = |frame| {
            let px = p.scene.render(frame).expect("fonts");
            let (cw, ch) = (u32::from(CELL.0), u32::from(CELL.1));
            let x0 = u32::from(p.scene.geom.cols - 1 - ASK_COLS) * cw;
            (x0..x0 + u32::from(ASK_COLS) * cw)
                .flat_map(|x| (ch..2 * ch).map(move |y| (x, y)))
                .filter(|&(x, y)| {
                    let p = px.pixel(x, y).unwrap();
                    p.red() > 120 && p.red() > p.green().saturating_add(60)
                })
                .count()
        };
        let mid = p.scene.frames() / 2;
        assert_eq!(label_ink(0), 0, "dark half of the pulse hides it");
        assert!(label_ink(mid) > 0, "bright half shows it");
    }

    #[test]
    fn image_spans_every_row_of_the_card() {
        let rows = fixture();
        let p = plan(&rows, CardState::Idle);
        assert_eq!(p.scene.geom.rows as usize, rows.len());
        assert_eq!(p.scene.geom.cols, 40);
    }

    #[test]
    fn idle_card_holes_only_what_follows_the_context_bar() {
        let rows = fixture();
        let p = plan(&rows, CardState::Idle);
        let holes: Vec<_> = p.slots.iter().map(|s| (&s.hole, &s.text)).collect();
        assert_eq!(holes.len(), 1, "{holes:?}");
        let (hole, text) = holes[0];
        assert_eq!(hole.row, 3);
        assert_eq!(hole.cols, 28..39, "starts where the bar and percent end");
        assert_eq!(
            *text,
            HoleText::Text {
                text: "\u{B7} $1.36".into(),
                color: DIM,
                italic: false,
            }
        );
    }

    #[test]
    fn cramped_model_row_keeps_the_text_tail() {
        let rows = fixture();
        let hole = |cols| {
            build(
                &view(&rows, CardState::Idle),
                cols,
                CELL,
                &PixelCfg::default(),
            )
            .unwrap()
            .slots
            .into_iter()
            .find(|s| s.hole.row == 3)
            .map(|s| s.text)
        };
        let tail = |t: &str| {
            Some(HoleText::Text {
                text: t.into(),
                color: DIM,
                italic: false,
            })
        };
        assert_eq!(hole(30), tail("\u{B7} \u{1F7E2} 110k/1M \u{B7} $1.36"));
        assert_eq!(hole(40), tail("\u{B7} $1.36"));
        let mut no_cost = fixture();
        no_cost[3].text = "  Opus 5.5 \u{25D0} \u{B7} \u{1F7E2} 110k/1M".into();
        let p = build(
            &view(&no_cost, CardState::Idle),
            30,
            CELL,
            &PixelCfg::default(),
        )
        .unwrap();
        assert!(
            p.slots.iter().all(|s| s.hole.row != 3),
            "bar alone needs no hole"
        );
    }

    #[test]
    fn context_bar_is_an_image_that_changes_with_the_percent() {
        let rows = fixture();
        let with = |tail: &str| {
            let mut r = fixture();
            r[3].text = format!("  Opus 5.5 \u{25D0} \u{B7} {tail}");
            plan(&r, CardState::Idle).scene.key()
        };
        assert_eq!(
            with("\u{1F7E2} 110k/1M \u{B7} $1.36"),
            with("\u{1F7E2} 110k/1M \u{B7} $9.99")
        );
        assert_ne!(with("\u{1F7E2} 110k/1M"), with("\u{1F7E2} 120k/1M"));
        assert_ne!(
            with("\u{1F7E2} 110k/1M"),
            with("\u{1F7E2} ?/1M"),
            "unparseable = text tail"
        );
        assert_eq!(
            plan(&rows, CardState::Idle).scene.key(),
            with("\u{1F7E2} 110k/1M \u{B7} $1.36")
        );
    }

    #[test]
    fn context_bar_takes_its_color_from_the_intent_row_tier() {
        let inked = |tier: &str, rgb: Rgb| {
            let mut r = fixture();
            r[1].context_tier = tier.into();
            let px = plan(&r, CardState::Idle).scene.render(0).expect("fonts");
            px.pixels()
                .iter()
                .any(|c| (c.red(), c.green(), c.blue(), c.alpha()) == (rgb[0], rgb[1], rgb[2], 255))
        };
        let red = context_bar::Tier::Red.rgb();
        assert!(inked("", context_bar::Tier::Green.rgb()));
        assert!(!inked("", red));
        assert!(inked("red", red));
        assert!(!inked("red", context_bar::Tier::Green.rgb()));
    }

    #[test]
    fn working_card_holes_status_and_live_intent() {
        let rows = fixture();
        let v = CardView {
            active: true,
            ..view(&rows, CardState::Working)
        };
        let p = build(&v, 40, CELL, &PixelCfg::default()).unwrap();
        let status = p.slots.iter().find(|s| s.text == HoleText::Status).unwrap();
        assert_eq!(status.hole.row, 1, "row 0 holds the frame line");
        assert_eq!(status.hole.cols, 28..39, "label + gap + 1 col");
        let intent = p
            .slots
            .iter()
            .find(|s| s.text != HoleText::Status && s.hole.row == 1)
            .unwrap();
        assert_eq!(intent.hole.cols, 1..28);
        assert!(p.slots.iter().all(|s| s.hole.row != 0));
        assert!(p.scene.anim.is_some(), "working = comet");
    }

    #[test]
    fn status_hole_fits_the_label_and_leaves_the_intent_most_of_the_row() {
        let rows = fixture();
        let status = |cols, status_w| {
            let v = CardView {
                status_w,
                ..view(&rows, CardState::Working)
            };
            build(&v, cols, CELL, &PixelCfg::default())
                .unwrap()
                .slots
                .into_iter()
                .find(|s| s.text == HoleText::Status)
                .map(|s| s.hole.cols)
        };
        assert_eq!(status(30, 6), Some(21..29));
        assert_eq!(status(30, 20), Some(19..29), "capped at a third");
        assert_eq!(status(30, 0), None, "agents-only card has no label");
    }

    #[test]
    fn open_chip_sits_left_of_the_status_and_shrinks_the_intent() {
        let rows = fixture();
        let hole = |state, open, status_w| {
            let v = CardView {
                open,
                status_w,
                ..view(&rows, state)
            };
            build(&v, 40, CELL, &PixelCfg::default())
                .unwrap()
                .slots
                .into_iter()
                .find(|s| matches!(s.text, HoleText::Open(_)))
                .map(|s| s.hole.cols)
        };
        assert_eq!(
            hole(CardState::Working, 0, 9),
            None,
            "no open questions, no chip"
        );
        assert_eq!(
            hole(CardState::Working, 2, 9),
            Some(24..28),
            "left of the 28..39 status hole"
        );
        assert_eq!(
            hole(CardState::Idle, 1, 0),
            Some(35..39),
            "idle card still shows it"
        );
        let narrow = CardView {
            open: 10,
            ..view(&rows, CardState::Idle)
        };
        let p = build(&narrow, 12, CELL, &PixelCfg::default()).unwrap();
        assert!(
            p.slots.iter().all(|s| !matches!(s.text, HoleText::Open(_))),
            "no room for every digit => no chip, never a wrong count"
        );
    }

    #[test]
    fn long_title_drops_middle_segments() {
        let t = " ~/qflow/plans/261111-sidebar-pixel-cards ";
        assert_eq!(card_title(t, 33), "~/\u{2026}/261111-sidebar-pixel-cards");
        assert_eq!(card_title(t, 32), "\u{2026}/261111-sidebar-pixel-cards");
        assert_eq!(card_title(t, 80), t.trim());
        assert_eq!(
            card_title(" ~/a-very-long-single-segment ", 12),
            "~/a-very-l\u{2026}"
        );
    }

    #[test]
    fn state_picks_the_configured_border_style() {
        let rows = fixture();
        let mut cfg = PixelCfg::default();
        let key = |cfg: &PixelCfg| {
            build(&view(&rows, CardState::Done), 40, CELL, cfg)
                .unwrap()
                .scene
                .key()
        };
        let solid = key(&cfg);
        assert!(cfg.set_border(CardState::Done, "glow"));
        assert!(!cfg.set_border(CardState::Done, "nope"));
        assert_ne!(solid, key(&cfg));
        assert!(
            build(&view(&rows, CardState::Done), 40, CELL, &cfg)
                .unwrap()
                .scene
                .anim
                .is_some()
        );
    }

    #[test]
    fn state_shows_in_fill_and_comet_never_in_the_line() {
        let rows = fixture();
        let cfg = PixelCfg::default();
        let inset = (geom::INSET * CELL.1 as f32 / 17.0).round() as u32;
        let near = |a: Rgb, b: Rgb| a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 40);
        for state in CardState::ALL {
            for (active, cursor) in [(false, false), (false, true), (true, false), (true, true)] {
                let v = CardView {
                    active,
                    cursor,
                    ..view(&rows, state)
                };
                let s = build(&v, 40, CELL, &cfg).unwrap().scene;
                let case = format!("{state:?} active={active} cursor={cursor}");
                let anim = s.anim.map(|a| a.frames);
                match state {
                    CardState::Working => assert_eq!(anim, Some(cfg.comet_frames), "{case}"),
                    CardState::NeedsInput => assert!(anim.is_some(), "asking label blinks: {case}"),
                    CardState::Idle | CardState::Done | CardState::Waiting => {
                        assert_eq!(anim, None, "{case}")
                    }
                }
                let want = match (state, active, cursor) {
                    (CardState::NeedsInput, true, _) => Some(cfg.ask_tint),
                    (CardState::NeedsInput, false, _) => Some(cfg.ask_fill),
                    (_, true, _) => Some(cfg.tint),
                    (_, false, true) => Some(cfg.cursor_fill),
                    _ => None,
                };
                assert_eq!(s.fill, want, "{case}");
                if state == CardState::Working {
                    continue;
                }
                let pm = s.render(0).expect("fonts installed");
                let p = pm.pixel(inset, 2 * CELL.1).unwrap();
                let side = [p.red(), p.green(), p.blue()];
                assert!(near(side, border::LINE), "{case}: {side:?}");
            }
        }
        let key = |state, selected| {
            let mut h = DefaultHasher::new();
            cfg.border_for(state, selected).key(&mut h);
            std::hash::Hasher::finish(&h)
        };
        assert_ne!(
            key(CardState::Working, true),
            key(CardState::Working, false),
            "dim and bright comets differ"
        );
        for state in [CardState::Idle, CardState::NeedsInput, CardState::Done] {
            assert_eq!(
                key(state, true),
                key(state, false),
                "{state:?}: border ignores selection"
            );
        }
    }

    #[test]
    fn comet_config_reaches_the_border() {
        let rows = fixture();
        let cfg = PixelCfg {
            comet_frames: 12,
            fps: 10.0,
            ..PixelCfg::default()
        };
        let v = CardView {
            active: true,
            ..view(&rows, CardState::Working)
        };
        let a = build(&v, 40, CELL, &cfg).unwrap().scene.anim.unwrap();
        assert_eq!((a.frames, a.fps), (12, 10.0));
    }

    #[test]
    fn hole_text_changes_keep_the_image() {
        let rows = fixture();
        let mut later = fixture();
        later[1].text = "  \u{26A1} running cargo test (9s)".into();
        later[3].text = "  Opus 5.5 \u{25D0} \u{B7} \u{1F7E2} 110k/1M \u{B7} $2.10".into();
        assert_eq!(
            plan(&rows, CardState::Working).scene.key(),
            plan(&later, CardState::Working).scene.key()
        );
        let mut moved = fixture();
        moved[2].text = "  \u{1F33F} user/other".into();
        assert_ne!(
            plan(&rows, CardState::Working).scene.key(),
            plan(&moved, CardState::Working).scene.key()
        );
    }

    #[test]
    fn pet_is_image_and_text_stops_where_it_starts() {
        let rows = fixture();
        let with = |pet, state| {
            let v = CardView {
                pet,
                ..view(&rows, state)
            };
            build(&v, 40, CELL, &PixelCfg::default()).unwrap()
        };
        let p = with(Some(Species::Cat), CardState::Idle);
        assert!(p.slots.iter().all(|s| s.hole.row != 4), "no pet holes");
        let tail = p
            .slots
            .iter()
            .find(|s| matches!(s.text, HoleText::Text { .. }))
            .unwrap();
        assert_eq!(tail.hole.row, 3);
        assert_eq!(tail.hole.cols.end, 31, "7-col pet + gap at 16x34");
        assert_ne!(p.scene.key(), with(None, CardState::Idle).scene.key());
        assert_eq!(p.scene.frames(), 1, "sleeping pet on a side card is still");
        let focused = CardView {
            pet: Some(Species::Cat),
            active: true,
            ..view(&rows, CardState::Idle)
        };
        assert_eq!(
            build(&focused, 40, CELL, &PixelCfg::default())
                .unwrap()
                .scene
                .frames(),
            pet::LOOP_FRAMES,
            "zzz only on the active card"
        );
        assert_eq!(
            with(Some(Species::Cat), CardState::NeedsInput)
                .scene
                .frames(),
            pet::LOOP_FRAMES
        );
        assert_ne!(
            with(Some(Species::Cat), CardState::Idle).scene.key(),
            with(Some(Species::Fox), CardState::Idle).scene.key()
        );
    }

    #[test]
    fn inactive_card_shows_a_pet_shadow_that_runs_only_while_working() {
        let rows = fixture();
        let card = |shadow, state| {
            let v = CardView {
                pet: Some(Species::Cat),
                shadow,
                ..view(&rows, state)
            };
            build(&v, 40, CELL, &PixelCfg::default()).unwrap().scene
        };
        assert_ne!(
            card(true, CardState::Idle).key(),
            card(false, CardState::Idle).key()
        );
        assert_eq!(card(true, CardState::Working).frames(), pet::LOOP_FRAMES);
        assert_eq!(card(true, CardState::Idle).frames(), 1);
    }

    #[test]
    fn active_card_pet_is_solid_and_inactive_is_a_shadow() {
        let rows = fixture();
        let key = |active, shadow| {
            let v = CardView {
                pet: Some(Species::Cat),
                active,
                shadow,
                ..view(&rows, CardState::Idle)
            };
            build(&v, 40, CELL, &PixelCfg::default())
                .unwrap()
                .scene
                .key()
        };
        let none = build(
            &view(&rows, CardState::Idle),
            40,
            CELL,
            &PixelCfg::default(),
        )
        .unwrap()
        .scene
        .key();
        assert_ne!(key(true, false), key(false, true));
        assert_ne!(key(false, true), none);
    }

    #[test]
    fn last_pane_pet_is_a_lavender_outline_and_active_stays_solid() {
        let rows = fixture();
        let key = |active, shadow, last| {
            let v = CardView {
                pet: Some(Species::Cat),
                active,
                shadow,
                last,
                ..view(&rows, CardState::Idle)
            };
            build(&v, 40, CELL, &PixelCfg::default())
                .unwrap()
                .scene
                .key()
        };
        assert_ne!(key(false, true, true), key(false, true, false));
        assert_ne!(key(false, true, true), key(true, false, false));
        assert_eq!(key(true, false, true), key(true, false, false));
    }

    #[test]
    fn last_pane_mark_is_dropped_from_the_title() {
        let rows = fixture();
        let mut marked = fixture();
        marked[0].text = " \u{23CE} ~//qflow/tmux ".into();
        assert_eq!(
            plan(&rows, CardState::Idle).scene.key(),
            plan(&marked, CardState::Idle).scene.key()
        );
    }

    #[test]
    fn every_pet_leaves_the_text_two_thirds_of_the_card() {
        let rows = fixture();
        for species in Species::ALL {
            for state in [CardState::Working, CardState::NeedsInput, CardState::Idle] {
                let v = CardView {
                    pet: Some(species),
                    ..view(&rows, state)
                };
                let p = build(&v, 40, CELL, &PixelCfg::default()).unwrap();
                let tail = p.slots.iter().find(|s| s.hole.row == 3).unwrap();
                assert!(tail.hole.cols.end >= 40 - 13 - 2, "{species:?} {state:?}");
            }
        }
    }

    #[test]
    fn pet_is_the_same_size_on_short_and_tall_cards() {
        let tall = fixture();
        let mut short = fixture();
        short.retain(|r| r.kind != KIND_LOCATION);
        let pet_end = |rows: &[Row]| {
            let v = CardView {
                pet: Some(Species::Cat),
                status_w: 0,
                open: 0,
                ..view(rows, CardState::Working)
            };
            let p = build(&v, 40, CELL, &PixelCfg::default()).unwrap();
            let end = |row| {
                p.slots
                    .iter()
                    .find(|s| s.hole.row == row)
                    .map(|s| s.hole.cols.end)
            };
            assert_eq!(end(1), Some(39), "status row keeps its full width");
            end(3)
        };
        assert_eq!(pet_end(&short), Some(31), "2-row pet is 7 cols at 16x34");
        assert_eq!(pet_end(&tall), pet_end(&short));
    }

    #[test]
    fn unsupported_cards_fall_back() {
        let cfg = PixelCfg::default();
        let rows = fixture();
        let none =
            |rows: &[Row], cols| build(&view(rows, CardState::Idle), cols, CELL, &cfg).is_none();
        assert!(none(&rows, MIN_COLS - 1));
        assert!(none(&rows, MAX_CELLS + 1));
        let mut collapsed = vec![row(KIND_BORDER_TOP, " ~//qflow ")];
        collapsed[0].pane_id = "%1".into();
        assert!(none(&collapsed, 40));
        let mut grouped = fixture();
        grouped.insert(3, row(KIND_BORDER_MID, " ~//other "));
        assert!(none(&grouped, 40));
        assert!(none(&rows[1..], 40), "no top or shared row to start from");
        assert!(none(&rows[1..rows.len() - 1], 40));
    }

    fn member(first: &str, last: &str) -> Vec<Row> {
        let mut rows = vec![
            row(first, " ~//member "),
            row(KIND_INTENT, "  \u{26A1} running cargo test (3s)"),
            row(KIND_PREVIEW, "  \u{1F33F} master \u{B7} 7 unpushed"),
            row(KIND_LOCATION, "  \u{F0FA5} config:qflow"),
            row(
                KIND_PREVIEW,
                "  Opus 5.5 \u{25D0} \u{B7} \u{1F7E2} 110k/1M \u{B7} $1.36",
            ),
        ];
        if last == KIND_BORDER_BOT {
            rows.push(row(KIND_BORDER_BOT, ""));
        }
        rows
    }

    fn edges_of(first: &str, last: &str) -> [Vec<Row>; 1] {
        [member(first, last)]
    }

    fn alpha_at(pm: &tiny_skia::Pixmap, x: u32, y: u32) -> u8 {
        pm.pixel(x, y).unwrap().alpha()
    }

    fn inked(p: &CardPlan, pm: &tiny_skia::Pixmap, x: u32, y: u32) -> bool {
        let c = pm.pixel(x, y).unwrap();
        match p.scene.fill {
            None => c.alpha() > 0,
            Some(f) => [c.red(), c.green(), c.blue()] != f,
        }
    }

    #[test]
    fn group_members_build_with_their_edges() {
        let cfg = PixelCfg::default();
        for (first, last) in [
            (KIND_BORDER_TOP, KIND_PREVIEW),
            (KIND_BORDER_MID, KIND_PREVIEW),
            (KIND_BORDER_MID, KIND_BORDER_BOT),
        ] {
            let [rows] = edges_of(first, last);
            let p = build(&view(&rows, CardState::Idle), 40, CELL, &cfg).expect(first);
            assert_eq!(p.scene.geom.rows as usize, rows.len(), "{first} {last}");
        }
    }

    #[test]
    fn open_ends_reach_the_image_edge_and_closed_ends_do_not() {
        let cfg = PixelCfg::default();
        let inset = (geom::INSET * CELL.1 as f32 / 17.0) as u32;
        let side = |first, last| {
            let [rows] = edges_of(first, last);
            let p = build(&view(&rows, CardState::Idle), 40, CELL, &cfg).unwrap();
            let pm = p.scene.render(0).expect("fonts installed");
            let h = pm.height();
            (alpha_at(&pm, inset, 0) > 0, alpha_at(&pm, inset, h - 1) > 0)
        };
        assert_eq!(side(KIND_BORDER_TOP, KIND_BORDER_BOT), (false, false));
        assert_eq!(side(KIND_BORDER_TOP, KIND_PREVIEW), (false, true));
        assert_eq!(side(KIND_BORDER_MID, KIND_PREVIEW), (true, true));
        assert_eq!(side(KIND_BORDER_MID, KIND_BORDER_BOT), (true, false));
    }

    #[test]
    fn divider_is_dashed_and_only_on_cards_that_start_at_a_mid_row() {
        let cfg = PixelCfg::default();
        let y = (geom::TOP_LINE * CELL.1 as f32) as u32;
        let covered = |first, last| {
            let [rows] = edges_of(first, last);
            let p = build(&view(&rows, CardState::Idle), 40, CELL, &cfg).unwrap();
            let pm = p.scene.render(0).expect("fonts installed");
            (25 * CELL.0..37 * CELL.0)
                .map(|x| inked(&p, &pm, x, y))
                .collect::<Vec<_>>()
        };
        let solid = covered(KIND_BORDER_TOP, KIND_BORDER_BOT);
        assert!(solid.iter().all(|&c| c), "frame line is unbroken");
        for (first, last) in [
            (KIND_BORDER_MID, KIND_PREVIEW),
            (KIND_BORDER_MID, KIND_BORDER_BOT),
        ] {
            let dashed = covered(first, last);
            assert!(dashed.iter().any(|&c| c) && dashed.iter().any(|&c| !c));
        }
        let first = covered(KIND_BORDER_TOP, KIND_PREVIEW);
        assert!(first.iter().all(|&c| c), "first member keeps its top line");
    }

    #[test]
    fn done_age_sits_in_a_notch_at_the_right_end_of_the_top_line() {
        const GREEN_AGE: Rgb = [0x20, 0xf0, 0x20];
        let cfg = PixelCfg::default();
        for (first, last) in [
            (KIND_BORDER_TOP, KIND_BORDER_BOT),
            (KIND_BORDER_MID, KIND_BORDER_BOT),
        ] {
            let [rows] = edges_of(first, last);
            let green_at = |age| {
                let v = CardView {
                    age,
                    status_w: 0,
                    open: 0,
                    ..view(&rows, CardState::Done)
                };
                let p = build(&v, 40, CELL, &cfg).unwrap();
                assert!(p.slots.iter().all(|s| s.text != HoleText::Status));
                let pm = p.scene.render(0).expect("fonts installed");
                let x = |cols: u16| u32::from(cols) * CELL.0;
                let is_green = |px, py| {
                    let c = pm.pixel(px, py).unwrap();
                    c.green() > 0xa0 && c.red() < 0x80
                };
                let left = (0..x(20)).any(|px| (0..CELL.1).any(|py| is_green(px, py)));
                let right = (x(30)..x(39)).any(|px| (0..CELL.1).any(|py| is_green(px, py)));
                (left, right)
            };
            assert_eq!(
                green_at(Some(("2m ago", GREEN_AGE))),
                (false, true),
                "{first}"
            );
            assert_eq!(green_at(None), (false, false), "{first}");
        }
    }

    #[test]
    fn age_keeps_its_last_glyph() {
        let rows = fixture();
        let ink = |age| {
            let v = CardView {
                age: Some((age, [0x20, 0xf0, 0x20])),
                status_w: 0,
                open: 0,
                ..view(&rows, CardState::Done)
            };
            let p = build(&v, 40, CELL, &PixelCfg::default()).unwrap();
            let pm = p.scene.render(0).expect("fonts installed");
            pm.pixels()
                .iter()
                .filter(|c| c.green() > 0xa0 && c.red() < 0x80)
                .count()
        };
        assert!(ink("just now") > ink("just no"));
    }

    #[test]
    fn badge_survives_a_long_title_next_to_the_age() {
        let mut rows = fixture();
        rows[0].text = " acme \u{B7} abc-121-snap-leader-retry-with-a-long-name ".into();
        let lavender = |badge| {
            let v = CardView {
                badge,
                age: Some(("4m ago", DIM)),
                status_w: 0,
                open: 0,
                ..view(&rows, CardState::Done)
            };
            let p = build(&v, 40, CELL, &PixelCfg::default()).unwrap();
            let pm = p.scene.render(0).expect("fonts installed");
            (0..CELL.0 * 40).any(|x| {
                (0..CELL.1).any(|y| {
                    let c = pm.pixel(x, y).unwrap();
                    c.blue() > 0xe0 && c.red() < 0xc8
                })
            })
        };
        assert!(lavender(Some(('\u{25C7}', "follow"))));
        assert!(!lavender(None));
    }

    #[test]
    fn age_too_wide_for_half_the_card_falls_back_to_the_status_hole() {
        let rows = fixture();
        let status = |cols, age| {
            let v = CardView {
                age: Some((age, DIM)),
                status_w: 0,
                open: 0,
                ..view(&rows, CardState::Done)
            };
            build(&v, cols, CELL, &PixelCfg::default())
                .unwrap()
                .slots
                .into_iter()
                .find(|s| s.text == HoleText::Status)
                .map(|s| s.hole.cols)
        };
        assert_eq!(status(40, "asked 12m ago"), None, "fits in the notch");
        assert_eq!(status(24, "asked 12m ago"), Some(15..23));
        assert_eq!(status(12, "2m ago"), Some(7..11));
    }

    #[test]
    fn title_sits_in_a_notch_cut_into_the_top_line() {
        let cfg = PixelCfg::default();
        let y = (geom::TOP_LINE * CELL.1 as f32) as u32;
        for (first, last) in [
            (KIND_BORDER_TOP, KIND_BORDER_BOT),
            (KIND_BORDER_MID, KIND_BORDER_BOT),
        ] {
            let [rows] = edges_of(first, last);
            let p = build(&view(&rows, CardState::Idle), 40, CELL, &cfg).unwrap();
            let pm = p.scene.render(0).expect("fonts installed");
            let x = |cols: f32| (cols * CELL.0 as f32) as u32;
            let start = if first == KIND_BORDER_TOP {
                TEXT_X
            } else {
                DIVIDER_TITLE_X
            };
            assert!(
                !inked(&p, &pm, x(start - 0.2), y),
                "{first}: line cut before title"
            );
            let ink =
                (x(start)..x(start + 4.0)).any(|px| (0..CELL.1).any(|py| inked(&p, &pm, px, py)));
            assert!(ink, "{first}: title drawn in the notch");
        }
    }

    #[test]
    fn a_group_member_has_the_grey_frame_and_fills_to_its_open_ends() {
        let cfg = PixelCfg::default();
        let [rows] = edges_of(KIND_BORDER_MID, KIND_BORDER_BOT);
        let inset = (geom::INSET * CELL.1 as f32 / 17.0).round() as u32;
        let plain = build(&view(&rows, CardState::Idle), 40, CELL, &cfg)
            .unwrap()
            .scene
            .render(0)
            .expect("fonts installed");
        let p = plain.pixel(inset, 2 * CELL.1).unwrap();
        let near = |a: Rgb, b: Rgb| a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 40);
        assert!(near([p.red(), p.green(), p.blue()], border::LINE));
        let top = plain.pixel(20 * CELL.0, 0).unwrap();
        assert_eq!(
            [top.red(), top.green(), top.blue(), top.alpha()],
            [cfg.group_fill[0], cfg.group_fill[1], cfg.group_fill[2], 255]
        );
    }

    #[test]
    fn lead_wall_is_a_lavender_left_edge_with_its_own_key() {
        let rows = fixture();
        let lavender = [0xb4, 0xbe, 0xfe];
        let lead = CardView {
            lead_wall: Some(lavender),
            ..view(&rows, CardState::Working)
        };
        let cfg = PixelCfg::default();
        let (with, plain) = (
            build(&lead, 40, CELL, &cfg).unwrap(),
            plan(&rows, CardState::Working),
        );
        assert_ne!(with.scene.key(), plain.scene.key());
        let x = (geom::INSET * CELL.1 as f32 / 17.0).round() as u32;
        let px = |p: &CardPlan, x: u32| {
            let c = p
                .scene
                .render(0)
                .expect("fonts installed")
                .pixel(x, 2 * CELL.1)
                .unwrap();
            [c.red(), c.green(), c.blue()]
        };
        assert_eq!(px(&with, x), lavender);
        assert_ne!(px(&plain, x), lavender);
        assert_eq!(
            px(&with, x + 3),
            px(&plain, x + 3),
            "same width as the line"
        );
        let right = 40 * CELL.0 - x - 1;
        assert_eq!(px(&with, right), px(&plain, right), "other edges unchanged");

        let bottom = rows.len() as u32 * CELL.1 - 1;
        let edge = |trunk| {
            let v = CardView {
                lead_trunk: trunk,
                ..lead
            };
            let c = build(&v, 40, CELL, &cfg)
                .unwrap()
                .scene
                .render(0)
                .expect("fonts installed");
            let p = c.pixel(x, bottom).unwrap();
            [p.red(), p.green(), p.blue()]
        };
        assert_eq!(edge(true), lavender, "trunk runs to the image bottom");
        assert_ne!(edge(false), lavender, "no followers, no trunk");
    }

    #[test]
    fn spike_runs_from_the_image_edge_to_the_frame_on_its_row() {
        let rows = fixture();
        let lavender = [0xb4, 0xbe, 0xfe];
        let spiked = CardView {
            spike: Some((2, lavender)),
            ..view(&rows, CardState::Idle)
        };
        let (with, plain) = (
            build(&spiked, 40, CELL, &PixelCfg::default()).unwrap(),
            plan(&rows, CardState::Idle),
        );
        assert_ne!(with.scene.key(), plain.scene.key());
        let pm = with.scene.render(0).expect("fonts installed");
        let rgb = |x, y| {
            let c = pm.pixel(x, y).unwrap();
            [c.red(), c.green(), c.blue()]
        };
        let mid = 2 * CELL.1 + CELL.1 / 2;
        assert_eq!(rgb(0, mid), lavender);
        assert_ne!(rgb(0, CELL.1 + CELL.1 / 2), lavender, "only on its row");
    }

    #[test]
    fn member_label_is_the_last_path_segment() {
        assert_eq!(
            member_label(
                " \u{23CE} ~/\u{E725}/qflow/plans/261111-sidebar-pixel-cards ",
                40
            ),
            "261111-sidebar-pixel-cards"
        );
        assert_eq!(member_label(" ~/a/qflow ", 40), "qflow");
        assert_eq!(member_label(" qflow ", 40), "qflow");
    }

    #[test]
    fn short_title_wins_over_the_path() {
        let mut rows = fixture();
        let path = plan(&rows, CardState::Idle).scene.key();
        rows[0].title = "\u{F0FA5} qflow \u{B7} fix-x".into();
        assert_ne!(plan(&rows, CardState::Idle).scene.key(), path);
        assert_eq!(
            card_title(&rows[0].title, 40),
            "\u{F0FA5} qflow \u{B7} fix-x"
        );
    }

    #[test]
    fn pet_sits_on_the_last_rows_of_an_open_bottom_member() {
        let rows = member(KIND_BORDER_MID, KIND_PREVIEW);
        let v = CardView {
            pet: Some(Species::Cat),
            active: true,
            ..view(&rows, CardState::Idle)
        };
        let p = build(&v, 40, CELL, &PixelCfg::default()).unwrap();
        let last = rows.len() as u16 - 1;
        let tail = p.slots.iter().find(|s| s.hole.row == last).unwrap();
        assert_eq!(tail.hole.cols.end, 31, "text stops at the 7-col pet");
        assert!(
            p.slots
                .iter()
                .all(|s| s.hole.row != 1 || s.text == HoleText::Status)
        );
        assert_eq!(p.scene.frames(), pet::LOOP_FRAMES);
    }

    #[test]
    fn shared_row_anywhere_but_the_first_falls_back() {
        let cfg = PixelCfg::default();
        for first in [KIND_BORDER_TOP, KIND_BORDER_MID] {
            let mut rows = member(first, KIND_PREVIEW);
            rows.insert(3, row(KIND_BORDER_MID, " ~//other "));
            assert!(build(&view(&rows, CardState::Idle), 40, CELL, &cfg).is_none());
        }
        let mut open_top_last = member(KIND_BORDER_TOP, KIND_PREVIEW);
        open_top_last.push(row(KIND_BORDER_TOP, ""));
        assert!(build(&view(&open_top_last, CardState::Idle), 40, CELL, &cfg).is_none());
        let mut collapsed = member(KIND_BORDER_MID, KIND_PREVIEW);
        collapsed[0].pane_id = "%1".into();
        assert!(build(&view(&collapsed, CardState::Idle), 40, CELL, &cfg).is_none());
    }

    #[test]
    fn every_state_renders_across_sizes() {
        let rows = fixture();
        for cols in [MIN_COLS, 20, 40, 80] {
            for cell in [(8, 17), (16, 34)] {
                for state in CardState::ALL {
                    let v = CardView {
                        pet: Some(Species::ToonDog),
                        ..view(&rows, state)
                    };
                    let p = build(&v, cols, cell, &PixelCfg::default()).unwrap();
                    let pm = p.scene.render(0).expect("fonts installed");
                    assert_eq!((pm.width(), pm.height()), p.scene.geom.px());
                    for s in &p.slots {
                        assert!(
                            s.hole.cols.start >= 1 && s.hole.cols.end < cols,
                            "{cols} {s:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn split_model_finds_name_and_tail() {
        let (l, name, rest) = split_model("Opus 5.5 \u{25D0} \u{B7} $1.36").unwrap();
        assert_eq!(
            (l, name, rest),
            (Logo::Claude, "Opus 5.5 \u{25D0}", "\u{B7} $1.36")
        );
        assert_eq!(split_model("glm-5.3").map(|m| m.1), None);
        assert_eq!(split_model("\u{1F33F} master"), None);
    }

    fn flat(r: &[Run]) -> String {
        r.iter().map(|r| r.text.as_str()).collect()
    }

    fn colors(r: &[Run]) -> Vec<(String, Rgb)> {
        r.iter().map(|r| (r.text.clone(), r.color)).collect()
    }

    fn mapped(text: &str, pr: bool) -> Vec<Run> {
        runs(text, DIM, FontRole::Regular, pr)
    }

    #[test]
    fn row_runs_style_intent_git_and_agents() {
        let style = |r: &[Run]| -> Vec<(String, Rgb, FontRole)> {
            r.iter()
                .map(|r| (r.text.clone(), r.color, r.role))
                .collect()
        };
        assert_eq!(
            style(&row_runs(KIND_GIT, "\u{1F33F} master \u{B7} 5 unpushed")),
            vec![
                ("\u{F062C} master".into(), BRANCH, FontRole::Regular),
                (" \u{B7} 5 unpushed".into(), DIM, FontRole::LightItalic),
            ]
        );
        assert_eq!(
            style(&row_runs(KIND_INTENT, "Plan phase 4")),
            vec![("Plan phase 4".into(), BODY, FontRole::Italic)]
        );
        assert!(
            row_runs(KIND_SESSION, "\u{1F916} 2: general-purpose")
                .iter()
                .all(|r| r.role == FontRole::LightItalic)
        );
        assert_eq!(
            style(&row_runs(KIND_LOCATION, "~/x")),
            vec![("~/x".into(), DIM, FontRole::Regular)]
        );
    }

    #[test]
    fn branch_row_text_is_branch_colored() {
        assert_eq!(
            row_color(KIND_PREVIEW, "\u{1F33F} master \u{B7} 7 unpushed"),
            BRANCH
        );
        assert_eq!(row_color(KIND_PREVIEW, "~/code/quack"), DIM);
        assert_eq!(row_color(KIND_INTENT, "\u{1F33F} x"), BODY);
    }

    #[test]
    fn emoji_become_icons() {
        let r = mapped("\u{1F33F} main \u{1F7E2}", false);
        assert_eq!(flat(&r), "\u{F062C} main \u{25CF}");
        assert_eq!(r[0].color, BRANCH);
        assert_eq!(r[1].color, DIM);
    }

    #[test]
    fn every_icon_glyph_is_in_the_bundled_font() {
        for g in all_glyphs() {
            assert!(canvas::has_icon_glyph(g), "U+{:X}", g as u32);
        }
    }

    #[test]
    fn single_markers_map_anywhere() {
        let cases = [
            ("\u{1F33F}", '\u{F062C}', BRANCH),
            ("\u{E725}", '\u{F04C1}', DIM),
            ("\u{F09D1}", '\u{F1345}', BODY),
            ("\u{26A1}", '\u{F140C}', AMBER),
            ("\u{1F41A}", '\u{F018D}', DIM),
            ("\u{1F916}", '\u{F167A}', BLUE),
            ("\u{23F3}", '\u{F051F}', AMBER),
            ("\u{2753}", '\u{F0625}', RED),
            ("\u{2705}", '\u{F05E1}', GREEN),
            ("\u{274C}", '\u{F015A}', RED),
            ("\u{1F44D}", '\u{F0514}', GREEN),
            ("\u{270F}\u{FE0F}", '\u{F0DC9}', AMBER),
            ("\u{1F440}", '\u{F06D0}', BLUE),
        ];
        for (marker, glyph, color) in cases {
            for pr in [false, true] {
                let r = runs(&format!("a {marker} b"), [1, 2, 3], FontRole::Regular, pr);
                assert_eq!(
                    colors(&r),
                    vec![
                        ("a ".into(), [1, 2, 3]),
                        (glyph.to_string(), color),
                        (" b".into(), [1, 2, 3])
                    ],
                    "{marker:?} pr={pr}"
                );
            }
        }
    }

    #[test]
    fn pr_row_patterns_map_only_on_the_pr_row() {
        let line = "#42 \u{2713} \u{1F44D}";
        assert_eq!(
            colors(&mapped(line, true)),
            vec![
                ("\u{F04C2}42".into(), PURPLE),
                (" ".into(), DIM),
                ("\u{F012C}".into(), GREEN),
                (" ".into(), DIM),
                ("\u{F0514}".into(), GREEN),
            ]
        );
        assert_eq!(flat(&mapped("#42 \u{2713}", false)), "#42 \u{2713}");
        let failed = flat(&mapped("#7 build\u{2717} lint\u{2717}", true));
        assert_eq!(failed, "\u{F04C2}7 build\u{F0156} lint\u{F0156}");
        assert_eq!(
            flat(&mapped("#7 CI\u{2026} merged", true)),
            "\u{F04C2}7 \u{F0150} \u{F062D}"
        );
        assert_eq!(
            flat(&mapped("CI\u{2026} merged", false)),
            "CI\u{2026} merged"
        );
        let comments = |t| flat(&mapped(t, true));
        assert_eq!(
            comments("#7 \u{B7} 3 new comments"),
            "\u{F04C2}7 \u{B7} \u{F0182}3"
        );
        assert_eq!(
            comments("#7 \u{B7} new comment"),
            "\u{F04C2}7 \u{B7} \u{F0182}1"
        );
        assert_eq!(
            comments("#7 \u{B7} 1 new comment"),
            "\u{F04C2}7 \u{B7} \u{F0182}1"
        );
        assert_eq!(
            comments("#7 \u{B7} 12 new comments"),
            "\u{F04C2}7 \u{B7} \u{F0182}12"
        );
    }

    #[test]
    fn text_without_markers_is_unchanged() {
        for pr in [false, true] {
            let r = mapped("master \u{B7} 7 unpushed (3s) 100%", pr);
            assert_eq!(
                colors(&r),
                vec![("master \u{B7} 7 unpushed (3s) 100%".into(), DIM)]
            );
        }
        assert!(is_pr_text("#12 \u{2713}"));
        assert!(!is_pr_text("#hash"));
    }

    #[test]
    fn hole_text_uses_the_same_table() {
        let r = hole_runs("\u{26A1} running \u{1F7E1}", BODY);
        assert_eq!(
            r,
            vec![
                ("\u{F140C}".to_string(), AMBER),
                (" running ".to_string(), BODY),
                ("\u{25CF}".to_string(), [0xe5, 0xc8, 0x70]),
            ]
        );
    }

    #[test]
    fn title_marks_become_icons() {
        let rows = fixture();
        let mut r = fixture();
        r[0].text = " ~//qflow/\u{E725}/fast ".into();
        assert_ne!(
            plan(&rows, CardState::Idle).scene.key(),
            plan(&r, CardState::Idle).scene.key()
        );
        let t = runs("~//qflow/\u{E725}/fast", TITLE, FontRole::Bold, false);
        assert_eq!(flat(&t), "~//qflow/\u{F04C1}/fast");
    }

    #[test]
    fn working_title_gets_a_comet_in_the_loop() {
        let rows = fixture();
        let title_ink = |active, frame| {
            let v = CardView {
                active,
                ..view(&rows, CardState::Working)
            };
            let pm = build(&v, 40, CELL, &PixelCfg::default())
                .unwrap()
                .scene
                .render(frame)
                .expect("fonts");
            (2 * CELL.0..10 * CELL.0)
                .flat_map(|x| (0..CELL.1).map(move |y| (x, y)))
                .filter_map(|(x, y)| pm.pixel(x, y))
                .map(|p| [p.red(), p.green(), p.blue()])
                .collect::<Vec<Rgb>>()
        };
        let near = |a: Rgb, b: Rgb| a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 12);
        let mid = PixelCfg::default().comet_frames / 2;
        for active in [true, false] {
            assert!(
                title_ink(active, 0).iter().any(|&c| near(c, TITLE)),
                "frame 0 keeps the plain title"
            );
            assert_ne!(
                title_ink(active, mid),
                title_ink(active, 0),
                "mid sweep is tinted, active={active}"
            );
        }
        let frames = |active, shadow, pet| {
            let v = CardView {
                active,
                shadow,
                pet,
                ..view(&rows, CardState::Working)
            };
            build(&v, 40, CELL, &PixelCfg::default())
                .unwrap()
                .scene
                .frames()
        };
        assert_eq!(frames(false, true, Some(Species::Cat)), pet::LOOP_FRAMES);
        assert_eq!(frames(false, false, None), frames(true, false, None));
    }

    #[test]
    #[ignore]
    fn bench_active_working_frame_set() {
        let rows = fixture();
        let v = CardView {
            active: true,
            pet: Some(Species::Cat),
            ..view(&rows, CardState::Working)
        };
        let mut raster = Vec::new();
        let mut enc = Vec::new();
        let mut bytes = 0;
        for _ in 0..7 {
            let scene = build(&v, 40, CELL, &PixelCfg::default()).unwrap().scene;
            let t0 = std::time::Instant::now();
            let frames = scene.render_all().expect("fonts");
            let t1 = std::time::Instant::now();
            let pngs: Vec<Vec<u8>> = frames
                .iter()
                .map(|pm| super::super::sink::encode(pm).unwrap())
                .collect();
            raster.push((t1 - t0).as_secs_f64() * 1e3);
            enc.push(t1.elapsed().as_secs_f64() * 1e3);
            bytes = pngs.iter().map(Vec::len).sum::<usize>();
            assert_eq!(frames.len() as u32, pet::LOOP_FRAMES);
        }
        raster.sort_by(f64::total_cmp);
        enc.sort_by(f64::total_cmp);
        let (w, h) = (40 * CELL.0, 6 * CELL.1);
        println!(
            "BENCH frames={} raster_ms={:.1} encode_ms={:.1} png_bytes={bytes} decoded_bytes={}",
            pet::LOOP_FRAMES,
            raster[3],
            enc[3],
            pet::LOOP_FRAMES * w * h * 4
        );
    }
}
