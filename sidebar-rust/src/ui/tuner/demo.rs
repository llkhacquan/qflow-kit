use ratatui::buffer::Buffer;
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};

use super::super::spinner::{comet_intensity, perimeter_total};
use super::super::styles::{Theme, lerp_color};
use super::{DEMO_CARD_HEIGHT, DemoCardData, TunerState};

pub fn render_demo_card(
    buf: &mut Buffer,
    x: u16,
    y: u16,
    w: usize,
    theme: &Theme,
    frame: usize,
    tuner: &TunerState,
    demo_data: &DemoCardData,
) -> u16 {
    let params = &tuner.params;

    let rainbow = params.rainbow_colors();
    let n = rainbow.len();
    if n == 0 || w < 8 {
        return y + DEMO_CARD_HEIGHT as u16;
    }

    let card_h = DEMO_CARD_HEIGHT;
    let perim = perimeter_total(w, card_h);
    if perim == 0 {
        return y + card_h as u16;
    }

    let gradient = tuner.preview_active;
    let comet = tuner.preview_working;
    let is_done = tuner.preview_done;
    let is_asking = tuner.preview_asking;

    let bw = params.border_weight;
    let base_corners = ['\u{256D}', '\u{256E}', '\u{256F}', '\u{2570}'];
    let corners: Vec<char> = if gradient {
        base_corners.iter().map(|&c| bw.upgrade_rune(c)).collect()
    } else {
        base_corners.to_vec()
    };
    let h_char = if gradient {
        bw.upgrade_rune('\u{2500}')
    } else {
        '\u{2500}'
    };
    let v_char = if gradient {
        bw.upgrade_rune('\u{2502}')
    } else {
        '\u{2502}'
    };

    let sweep_frames = 20usize;
    let head_pos = (frame % sweep_frames) * perim / sweep_frames;
    let seg = params.comet_seg_len.min(perim);
    let blink_on = (frame / 3).is_multiple_of(2);

    for row in 0..card_h {
        for col in 0..w {
            let is_border = row == 0 || row == card_h - 1 || col == 0 || col == w - 1;
            if !is_border {
                continue;
            }

            let p = perim_pos(row, col, card_h, w);

            // Done dim: continuous dim from done_color toward dim
            let done_base = if is_done {
                lerp_color(params.done_color(), theme.dim, 0.3)
            } else {
                theme.dim
            };

            // Asking: peach blink
            let base_color = if is_asking && blink_on {
                theme.peach
            } else if is_done {
                done_base
            } else {
                theme.dim
            };

            let (final_color, bold) = if comet {
                let offset = (head_pos + perim - p) % perim;
                let intensity = comet_intensity(offset, seg);
                if intensity > 0.05 {
                    let base_idx = frame + offset / 3;
                    let bright = rainbow[base_idx % n];
                    let comet_color = lerp_color(theme.dim, bright, intensity);
                    (
                        lerp_color(base_color, comet_color, intensity.min(1.0)),
                        intensity > 0.7,
                    )
                } else {
                    (base_color, false)
                }
            } else {
                (base_color, gradient)
            };

            let mut style = Style::default().fg(final_color);
            if bold {
                style = style.add_modifier(Modifier::BOLD);
            }
            if is_done && !gradient && !comet && !is_asking {
                style = style.add_modifier(Modifier::DIM);
            }

            let ch = if row == 0 && col == 0 {
                corners[0]
            } else if row == 0 && col == w - 1 {
                corners[1]
            } else if row == card_h - 1 && col == w - 1 {
                corners[2]
            } else if row == card_h - 1 && col == 0 {
                corners[3]
            } else if row == 0 || row == card_h - 1 {
                h_char
            } else {
                v_char
            };

            if let Some(cell) = buf.cell_mut((x + col as u16, y + row as u16)) {
                cell.set_symbol(&ch.to_string());
                cell.set_style(style);
            }
        }
    }

    // Card body: fake intent + location + label
    let body_style = if gradient {
        theme.session
    } else {
        theme.intent_dim
    };
    let label_text = &demo_data.intent;
    let location_text = &demo_data.location;

    // Status label on top border
    let status_label: Option<(String, Style)> = if is_asking {
        Some((" asking ".to_string(), theme.peach_bold))
    } else if comet {
        let spin = params.spinner_frame(frame);
        Some((
            format!(" working {} ", spin),
            Style::default().fg(params.working_color()),
        ))
    } else if is_done {
        let color = lerp_color(params.done_color(), theme.dim, 0.3);
        Some((" done 5m ago ".to_string(), Style::default().fg(color)))
    } else {
        None
    };

    if let Some((label, style)) = status_label {
        let label_len = label.chars().count();
        let label_x = w.saturating_sub(label_len + 2);
        if label_x > 2 {
            set_str(buf, x + label_x as u16, y, &label, style);
        }
    }

    // Body rows
    if card_h > 2 {
        let inner_w = w.saturating_sub(2);
        let wall = if gradient {
            bw.upgrade_rune('\u{2502}')
        } else {
            '\u{2502}'
        };
        let wall_style = if is_asking && blink_on {
            Style::default().fg(theme.peach)
        } else if gradient {
            theme.active_title
        } else if is_done {
            Style::default().fg(lerp_color(params.done_color(), theme.dim, 0.3))
        } else {
            theme.border_dim
        };

        // Row 1: intent
        let intent: String = format!("{:<width$}", label_text, width = inner_w);
        let r1 = Line::from(vec![
            Span::styled(wall.to_string(), wall_style),
            Span::styled(intent, body_style),
            Span::styled(wall.to_string(), wall_style),
        ]);
        buf.set_line(x, y + 1, &r1, w as u16);

        // Row 2: location
        let loc: String = format!("{:<width$}", location_text, width = inner_w);
        let r2 = Line::from(vec![
            Span::styled(wall.to_string(), wall_style),
            Span::styled(loc, theme.location),
            Span::styled(wall.to_string(), wall_style),
        ]);
        buf.set_line(x, y + 2, &r2, w as u16);

        // Row 3: git info (if card_h > 4)
        if card_h > 4 {
            let git_text = &demo_data.git;
            let git: String = format!("{:<width$}", git_text, width = inner_w);
            let r3 = Line::from(vec![
                Span::styled(wall.to_string(), wall_style),
                Span::styled(git, theme.git),
                Span::styled(wall.to_string(), wall_style),
            ]);
            buf.set_line(x, y + 3, &r3, w as u16);
        }
    }

    y + card_h as u16
}

fn perim_pos(row: usize, col: usize, h: usize, w: usize) -> usize {
    if row == 0 {
        col
    } else if col == w - 1 {
        w + row - 1
    } else if row == h - 1 {
        w + h - 2 + (w - 1 - col)
    } else {
        2 * w + 2 * h - 4 - row
    }
}

fn set_str(buf: &mut Buffer, x: u16, y: u16, s: &str, style: Style) {
    for (i, ch) in s.chars().enumerate() {
        if let Some(cell) = buf.cell_mut((x + i as u16, y)) {
            cell.set_symbol(&ch.to_string());
            cell.set_style(style);
        }
    }
}
