use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use super::{ConfigCenter, Param, SECTIONS, Settings};
use crate::ui::styles::Theme;
use crate::ui::text::visible_width;
use crate::ui::tuner::{CardMode, DEMO_CARD_HEIGHT, DemoCardData, TunerState, render_demo_card};

const SECTIONS_W: u16 = 16;
const PARAMS_W: u16 = 46;
const PREVIEW_MIN_W: u16 = 30;
pub const VALUE_COL: u16 = 18;

pub struct Areas {
    pub sections: Rect,
    pub params: Rect,
    pub preview: Option<Rect>,
}

/// Shared by render and the mouse hit-test, so a click lands on the row drawn.
pub fn areas(a: Rect) -> Areas {
    let body_y = a.y + 2;
    let body_h = a.height.saturating_sub(4);
    let params_x = a.x + SECTIONS_W + 1;
    let rest = a.width.saturating_sub(SECTIONS_W + 1);
    let params_w = rest.min(PARAMS_W);
    let preview_w = rest.saturating_sub(params_w + 1);
    Areas {
        sections: Rect::new(a.x, body_y, SECTIONS_W, body_h),
        params: Rect::new(params_x, body_y, params_w, body_h),
        preview: (preview_w >= PREVIEW_MIN_W)
            .then(|| Rect::new(params_x + params_w + 1, body_y, preview_w, body_h)),
    }
}

fn swatch(p: Param, s: &Settings) -> Vec<Color> {
    match p {
        Param::WorkingColor => vec![s.style.working_color(); 2],
        Param::DoneColor => vec![s.style.done_color(); 2],
        Param::Rainbow => s.style.rainbow_colors(),
        _ => Vec::new(),
    }
}

pub fn value_width(p: Param, s: &Settings) -> usize {
    let sw = swatch(p, s).len();
    4 + if sw > 0 { sw + 1 } else { 0 } + visible_width(&p.value(s))
}

pub struct ConfigCenterWidget<'a> {
    pub cc: &'a ConfigCenter,
    pub theme: &'a Theme,
    pub path: &'a str,
}

fn fill(buf: &mut Buffer, r: Rect, style: Style) {
    for y in r.y..r.bottom() {
        for x in r.x..r.right() {
            if let Some(c) = buf.cell_mut((x, y)) {
                c.set_symbol(" ");
                c.set_style(style);
            }
        }
    }
}

impl Widget for ConfigCenterWidget<'_> {
    fn render(self, area: Rect, buf: &mut Buffer) {
        if area.width < SECTIONS_W + 30 || area.height < 8 {
            buf.set_string(area.x, area.y, "window too small", self.theme.border_dim);
            return;
        }
        let a = areas(area);
        self.top_bar(area, buf);
        self.footer(area, buf);
        let sep = self.theme.border_dim;
        for y in a.sections.y.saturating_sub(1)..a.sections.bottom() {
            buf.set_string(a.sections.right(), y, "\u{2502}", sep);
            if let Some(p) = a.preview {
                buf.set_string(p.x - 1, y, "\u{2502}", sep);
            }
        }
        self.sections(a.sections, buf);
        self.params(a.params, buf);
        if let Some(p) = a.preview {
            self.preview(p, buf);
        }
    }
}

impl ConfigCenterWidget<'_> {
    fn bar_style(&self) -> Style {
        Style::default().bg(self.theme.surface0)
    }

    fn top_bar(&self, area: Rect, buf: &mut Buffer) {
        let bar = self.bar_style();
        fill(buf, Rect::new(area.x, area.y, area.width, 1), bar);
        let home = std::env::var("HOME").unwrap_or_default();
        let path = match self.path.strip_prefix(&home) {
            Some(rest) if !home.is_empty() => format!("~{rest}"),
            _ => self.path.to_string(),
        };
        let left = Line::from(vec![
            Span::styled(
                " \u{2699} Sidebar settings  ",
                bar.add_modifier(Modifier::BOLD),
            ),
            Span::styled(path, bar.fg(self.theme.dim)),
        ]);
        let n = self.cc.changes();
        let (txt, style) = if n > 0 {
            (format!("\u{25CF} {n} unsaved "), bar.fg(self.theme.yellow))
        } else {
            ("no changes ".to_string(), bar.fg(self.theme.dim))
        };
        let right_w = visible_width(&txt) as u16;
        buf.set_line(
            area.x,
            area.y,
            &left,
            area.width.saturating_sub(right_w + 1),
        );
        buf.set_string(area.right().saturating_sub(right_w), area.y, txt, style);
    }

    fn footer(&self, area: Rect, buf: &mut Buffer) {
        let bar = self.bar_style();
        let y = area.bottom() - 1;
        fill(buf, Rect::new(area.x, y, area.width, 1), bar);
        let key = bar.add_modifier(Modifier::BOLD);
        let txt = bar.fg(self.theme.dim);
        let spans: Vec<Span> = if self.cc.confirm_discard {
            let n = self.cc.changes();
            vec![
                Span::styled(
                    format!(" Discard {n} change{}?  ", if n == 1 { "" } else { "s" }),
                    bar.fg(self.theme.yellow),
                ),
                Span::styled("y", key),
                Span::styled(" discard   ", txt),
                Span::styled("n", key),
                Span::styled(" keep editing", txt),
            ]
        } else {
            [
                ("j/k", "move"),
                ("h/l", "change"),
                ("tab", "section"),
                ("r", "reset row"),
                ("enter", "save"),
                ("esc", "close"),
            ]
            .iter()
            .flat_map(|(k, v)| {
                [
                    Span::styled(format!(" {k}"), key),
                    Span::styled(format!(" {v} "), txt),
                ]
            })
            .collect()
        };
        buf.set_line(area.x, y, &Line::from(spans), area.width);
    }

    fn sections(&self, r: Rect, buf: &mut Buffer) {
        for (i, (name, _)) in SECTIONS.iter().enumerate() {
            let y = r.y + i as u16;
            if y >= r.bottom() {
                break;
            }
            let on = i == self.cc.section;
            let base = if on {
                Style::default()
                    .fg(self.theme.surface0)
                    .bg(self.theme.lavender)
                    .add_modifier(Modifier::BOLD)
            } else {
                Style::default()
            };
            fill(buf, Rect::new(r.x, y, r.width, 1), base);
            let n = self.cc.section_changes(i);
            let mut spans = vec![Span::styled(format!(" {name}"), base)];
            if n > 0 {
                let count = if on { base } else { base.fg(self.theme.yellow) };
                spans.push(Span::styled(format!(" {n}"), count));
            }
            buf.set_line(r.x, y, &Line::from(spans), r.width);
        }
    }

    fn params(&self, r: Rect, buf: &mut Buffer) {
        let cc = self.cc;
        let mode = cc.draft.style.card_mode;
        let dim = Style::default().fg(self.theme.dim);
        for (i, p) in cc.params().iter().copied().enumerate() {
            let y = r.y + i as u16;
            if y >= r.bottom() {
                break;
            }
            let on = i == cc.row;
            let live = p.applies(mode);
            let base = if on {
                Style::default().bg(self.theme.surface0)
            } else {
                Style::default()
            };
            let text = if live { base } else { base.fg(self.theme.dim) };
            fill(buf, Rect::new(r.x, y, r.width, 1), base);
            let changed = cc.changed(p);

            let mut label = vec![Span::styled(
                format!(" {}", p.label()),
                if on {
                    text.add_modifier(Modifier::BOLD)
                } else {
                    text
                },
            )];
            if changed {
                label.push(Span::styled(" *", base.fg(self.theme.yellow)));
            }
            buf.set_line(r.x, y, &Line::from(label), VALUE_COL);

            let arrow = base.fg(if on && live {
                self.theme.lavender
            } else {
                self.theme.dim
            });
            let mut val = vec![Span::styled("\u{25C2} ", arrow)];
            let sw = swatch(p, &cc.draft);
            if !sw.is_empty() {
                for c in sw {
                    val.push(Span::styled("\u{2588}", base.fg(c)));
                }
                val.push(Span::styled(" ", base));
            }
            val.push(Span::styled(
                p.value(&cc.draft),
                text.add_modifier(Modifier::BOLD),
            ));
            val.push(Span::styled(" \u{25B8}", arrow));
            if changed {
                val.push(Span::styled("  ", base));
                val.push(Span::styled(
                    p.value(&cc.saved),
                    base.fg(self.theme.dim).add_modifier(Modifier::CROSSED_OUT),
                ));
            }
            buf.set_line(
                r.x + VALUE_COL,
                y,
                &Line::from(val),
                r.width.saturating_sub(VALUE_COL),
            );
        }

        let hint_y = r.y + cc.params().len() as u16 + 1;
        if hint_y < r.bottom() {
            let p = cc.current();
            let hint = if !p.applies(mode) {
                format!(" No effect in {} mode.", mode.name())
            } else if SECTIONS[cc.section].0 == "Card rows" {
                " Rows apply to every card mode.".to_string()
            } else {
                String::new()
            };
            buf.set_stringn(r.x, hint_y, hint, r.width as usize, dim);
        }
    }

    fn preview(&self, r: Rect, buf: &mut Buffer) {
        let cap = Style::default().fg(self.theme.dim);
        buf.set_string(r.x + 1, r.y, "PREVIEW (DRAFT)", cap);
        let mut y = r.y + 2;
        if self.cc.draft.style.card_mode == CardMode::Pixel {
            buf.set_string(r.x + 1, r.y + 1, "pixel cards preview as text", cap);
        }
        let demo = DemoCardData::fallback();
        let w = (r.width.saturating_sub(2) as usize).min(40);
        let states = [
            ("working", true, false, false),
            ("asking", false, false, true),
            ("done", false, true, false),
        ];
        for (label, working, done, asking) in states {
            if y + 1 + DEMO_CARD_HEIGHT as u16 > r.bottom() {
                break;
            }
            buf.set_string(r.x + 1, y, label, cap);
            let mut t = TunerState::new();
            t.params = self.cc.draft.style.clone();
            t.preview_working = working;
            t.preview_done = done;
            t.preview_asking = asking;
            y = render_demo_card(buf, r.x + 1, y + 1, w, self.theme, self.cc.frame, &t, &demo) + 1;
        }
    }
}
