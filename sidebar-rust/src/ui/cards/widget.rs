use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::Widget;

use crate::state::{
    KIND_BORDER_BOT, KIND_BORDER_MID, KIND_BORDER_TOP, KIND_PILL, KIND_PILL_PAD, Row,
};
use crate::ui::pet::PetStatus;
use crate::ui::styles::Theme;
use crate::ui::text::truncate_to_width;
use crate::ui::tuner::CardMode;

use super::body::render_row;
use super::border::apply_march_overlay;
use super::border::fill_card;
use super::spine::{Gutter, TREE};
use super::{RenderState, SidebarWidget};

fn draw_role_badge(
    buf: &mut Buffer,
    x: u16,
    y: u16,
    width: usize,
    row_idx: usize,
    st: &RenderState,
    theme: &Theme,
) {
    let Some(pid) = st
        .card_range
        .iter()
        .find(|(_, r)| r.0 == row_idx)
        .map(|(p, _)| p)
    else {
        return;
    };
    let Some((glyph, word)) = st.badge_of(pid) else {
        return;
    };
    let badge = format!(" {glyph} {word} ");
    let w = badge.chars().count();
    if width < w + 12 {
        return;
    }
    let at = x + (width - w - 2) as u16;
    buf.set_stringn(at, y, &badge, w, Style::default().fg(theme.lavender));
}

fn draw_trunk_root(
    buf: &mut Buffer,
    (x, y): (u16, u16),
    row_idx: usize,
    kind: &str,
    st: &RenderState,
) {
    let in_lead = st
        .card_range
        .iter()
        .any(|(pid, &(top, bot))| top < row_idx && row_idx <= bot && st.spine.is_lead(pid));
    if !in_lead || kind == KIND_BORDER_TOP || kind == KIND_BORDER_MID {
        return;
    }
    let Some(cell) = buf.cell_mut((x, y)) else {
        return;
    };
    if kind == KIND_BORDER_BOT && st.spine.gutter_at(row_idx + 1).is_some() {
        let weight = st.style_params.border_weight;
        let root = match cell.symbol().chars().next() {
            Some('\u{2570}') => Some(TREE.trunk_root),
            Some(c) if c == weight.upgrade_rune('\u{2570}') => {
                Some(weight.upgrade_rune(TREE.trunk_root))
            }
            _ => None,
        };
        if let Some(root) = root {
            cell.set_char(root);
        }
    }
}

fn draw_spike_join(buf: &mut Buffer, (x, y): (u16, u16), gutter: Option<Gutter>) {
    if !matches!(gutter, Some(Gutter::Branch | Gutter::LastBranch)) {
        return;
    }
    if let Some(cell) = buf.cell_mut((x, y))
        && cell.symbol() == "\u{2502}"
    {
        cell.set_char(TREE.join);
    }
}

impl Widget for SidebarWidget<'_> {
    fn render(self, area: Rect, buf: &mut Buffer) {
        let rows = &self.snapshot.state.rows;
        if rows.is_empty() {
            return;
        }

        let width = area.width as usize;
        let height = area.height as usize;
        if width == 0 || height == 0 {
            return;
        }

        match self.render_state.style_params.card_mode {
            CardMode::Bordered => {
                self.render_bordered(area, buf);
            }
            CardMode::Pixel => {
                let span = self.render_bordered(area, buf);
                if let Some(px) = self.pixel {
                    super::pixel::print(buf, area, px, span, self.render_state, self.theme);
                }
            }
        }
    }
}

impl SidebarWidget<'_> {
    fn render_bordered(&self, area: Rect, buf: &mut Buffer) -> (usize, usize) {
        let rows = &self.snapshot.state.rows;
        let width = area.width as usize;
        let height = area.height as usize;

        let body_height = if self.footer_text.is_empty() {
            height
        } else {
            height.saturating_sub(1)
        };

        let total_rows = rows.len();
        let top = self.viewport_offset.min(total_rows.saturating_sub(1));
        let bottom = (top + body_height).min(total_rows);
        let spine_color = match self.render_state.style_params.card_mode {
            CardMode::Pixel => {
                let [r, g, b] = crate::ui::pixel::border::LINE;
                Color::Rgb(r, g, b)
            }
            CardMode::Bordered => self.theme.dim,
        };

        for (screen_y, row_idx) in (top..bottom).enumerate() {
            let row = &rows[row_idx];
            let y = area.y + screen_y as u16;

            let spine = &self.render_state.spine;
            let indent = spine.indent_at(row_idx).min(area.width);
            let (x, width) = (area.x + indent, width - indent as usize);
            if let Some(g) = spine.gutter_at(row_idx) {
                buf.set_stringn(
                    area.x,
                    y,
                    TREE.cell(g),
                    indent as usize,
                    Style::default().fg(spine_color),
                );
                if matches!(g, Gutter::Branch | Gutter::LastBranch) && indent > 1 {
                    for col in 1..indent {
                        if let Some(cell) = buf.cell_mut((area.x + col, y)) {
                            cell.set_fg(spine_color);
                        }
                    }
                }
            }

            let line = render_row(row, row_idx, width, self.render_state, self.theme);
            buf.set_line(x, y, &line, width as u16);

            if row.kind != KIND_PILL && row.kind != KIND_PILL_PAD {
                fill_card(buf, x, y, row_idx, width, self.render_state, self.theme);
            }
            apply_march_overlay(buf, x, y, row_idx, width, self.render_state, self.theme);
            if row.kind == KIND_BORDER_TOP {
                draw_role_badge(buf, x, y, width, row_idx, self.render_state, self.theme);
            }
            draw_trunk_root(buf, (x, y), row_idx, &row.kind, self.render_state);
            draw_spike_join(buf, (x, y), spine.gutter_at(row_idx));
        }

        if self.render_state.style_params.has_pet() {
            overlay_pet(buf, area, rows, top, bottom, self.render_state, self.theme);
        }

        if !self.footer_text.is_empty() && height > 0 {
            let footer_y = area.y + (height - 1) as u16;
            let footer_line = Line::from(Span::styled(
                truncate_to_width(self.footer_text, width),
                self.theme.footer,
            ));
            buf.set_line(area.x, footer_y, &footer_line, area.width);
        }
        (top, bottom)
    }
}

pub(super) fn overlay_pet(
    buf: &mut Buffer,
    area: Rect,
    rows: &[Row],
    top: usize,
    bottom: usize,
    st: &RenderState,
    theme: &Theme,
) {
    let pid = &st.active_pane_id;
    if pid.is_empty() {
        return;
    }
    let (card_top, card_bot) = match st.card_range.get(pid) {
        Some(&(t, b)) => (t, b),
        None => return,
    };
    if card_bot < top || card_top >= bottom {
        return;
    }

    let pet_status = if st.is_asking(pid) {
        PetStatus::Asking
    } else if st.working.contains(pid) {
        PetStatus::Working
    } else {
        PetStatus::Idle
    };
    let lines = match st.style_params.pet_frame(st.spin_frame, pet_status) {
        Some(l) => l,
        None => return,
    };

    let indent = st.spine.indent_of(pid).min(area.width);
    let area = Rect::new(area.x + indent, area.y, area.width - indent, area.height);
    let width = area.width as usize;
    let max_w = st.style_params.pet_max_width();
    let pet_col = width.saturating_sub(max_w + 2);
    if pet_col < 4 {
        return;
    }

    // card body rows = card_top+1 .. card_bot-1 (excl borders)
    // place 3 pet lines at the bottom of the body
    let body_bot = card_bot.saturating_sub(1);
    let pet_start_row = body_bot.saturating_sub(2);

    // Idle pet breathes in sync with the active-idle border pulse; working/
    // asking keep the steady working color so activity still reads as busy.
    let base_style = if pet_status == PetStatus::Idle {
        theme.active_breathing_style(st.spin_frame)
    } else {
        Style::default().fg(st.style_params.working_color())
    };

    for (li, pet_line) in lines.iter().enumerate() {
        let row_idx = pet_start_row + li;
        if row_idx <= card_top || row_idx >= card_bot {
            continue;
        }
        if row_idx < top || row_idx >= bottom {
            continue;
        }
        // skip border rows
        if rows[row_idx].kind == KIND_BORDER_TOP
            || rows[row_idx].kind == KIND_BORDER_BOT
            || rows[row_idx].kind == KIND_BORDER_MID
        {
            continue;
        }
        let screen_y = area.y + (row_idx - top) as u16;
        let x = area.x + pet_col as u16;
        let line = Line::from(Span::styled((*pet_line).to_string(), base_style));
        let avail = width.saturating_sub(pet_col) as u16;
        buf.set_line(x, screen_y, &line, avail);
    }
}
