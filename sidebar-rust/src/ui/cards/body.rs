use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

use crate::state::{
    KIND_BORDER_BOT, KIND_BORDER_MID, KIND_BORDER_TOP, KIND_GIT, KIND_INTENT, KIND_INTENT_CONT,
    KIND_LOCATION, KIND_PILL, KIND_PILL_PAD, KIND_PREVIEW, KIND_ROLLUP, KIND_SESSION, KIND_SPACER,
    Row,
};
use crate::ui::logo;
use crate::ui::pixel::context_bar::{self, Tier};
use crate::ui::text::{pad_or_truncate_to_width, truncate_to_width, visible_width};

use super::RenderState;
use super::border::{pick_wall_style, render_border_row};
use super::spine::{ROLLUP, Tone};
use crate::ui::styles::Theme;

pub fn render_row(
    row: &Row,
    idx: usize,
    width: usize,
    st: &RenderState,
    theme: &Theme,
) -> Line<'static> {
    match row.kind.as_str() {
        KIND_SESSION => render_session_row(row, width, st),
        KIND_SPACER | KIND_PILL_PAD => Line::raw(""),
        KIND_PILL => render_pill_row(row, width, st, theme),
        KIND_BORDER_TOP | KIND_BORDER_MID | KIND_BORDER_BOT => {
            render_border_row(row, idx, width, st, theme)
        }
        _ => render_body_row(row, idx, width, st, theme),
    }
}

fn render_session_row(row: &Row, width: usize, st: &RenderState) -> Line<'static> {
    let text = truncate_to_width(&row.text, width);
    Line::from(Span::styled(text, st.session_style()))
}

pub fn render_body_row(
    row: &Row,
    idx: usize,
    width: usize,
    st: &RenderState,
    theme: &Theme,
) -> Line<'static> {
    let is_active = !row.pane_id.is_empty() && row.pane_id == st.active_pane_id;
    let is_cursor = !row.pane_id.is_empty() && row.pane_id == st.cursor_pane_id;
    let is_last = !row.pane_id.is_empty() && row.pane_id == st.last_active_pane_id && !is_active;
    let is_match = st.search_matches.contains(&idx);

    let mut body_style = body_style_for_row(row, is_active, is_cursor, theme, st);
    if is_match {
        body_style = body_style.add_modifier(Modifier::ITALIC);
    }

    let wall_style = pick_wall_style(&row.pane_id, st, theme);
    let inner_width = width.saturating_sub(2);
    let left_wall = if is_active {
        st.style_params.border_weight.upgrade_rune('\u{2502}')
    } else {
        '\u{2502}'
    };
    let right_wall = left_wall;

    if row.kind == KIND_ROLLUP {
        return render_rollup_row(row, width, st, theme, wall_style, left_wall);
    }

    let marked = (row.kind == KIND_PREVIEW && logo::enabled())
        .then(|| logo::mark_model(&row.text))
        .flatten();
    let text_chars: Vec<char> = marked.as_deref().unwrap_or(&row.text).chars().collect();
    let mut inner = pad_or_truncate_to_width(&text_chars, inner_width);

    if marked.is_some() {
        let inner_text: String = inner.iter().collect();
        return Line::from(
            [Span::styled(String::from(left_wall), wall_style)]
                .into_iter()
                .chain(logo_spans(&inner_text, body_style))
                .chain([Span::styled(String::from(right_wall), wall_style)])
                .collect::<Vec<_>>(),
        );
    }

    if is_last && row.kind == KIND_INTENT && !inner.is_empty() {
        let last_idx = inner.len() - 1;
        inner[last_idx] = '\u{25C2}';
    }

    let inner_text: String = inner.iter().collect();

    if is_last && row.kind == KIND_INTENT && width > 3 {
        let main_text: String = inner[..inner.len().saturating_sub(1)].iter().collect();
        Line::from(vec![
            Span::styled(String::from(left_wall), wall_style),
            Span::styled(main_text, body_style),
            Span::styled("\u{25C2}", theme.border_dim),
            Span::styled(String::from(right_wall), wall_style),
        ])
    } else {
        Line::from(vec![
            Span::styled(String::from(left_wall), wall_style),
            Span::styled(inner_text, body_style),
            Span::styled(String::from(right_wall), wall_style),
        ])
    }
}

fn render_rollup_row(
    row: &Row,
    width: usize,
    st: &RenderState,
    theme: &Theme,
    wall_style: Style,
    wall: char,
) -> Line<'static> {
    let inner = width.saturating_sub(2);
    let lead = ROLLUP.lead.chars().count().min(inner);
    let mut spans = vec![
        Span::styled(String::from(wall), wall_style),
        Span::raw(" ".repeat(lead)),
    ];
    let (counts, used) = rollup_spans(&row.pane_id, inner - lead, st, theme, Style::default());
    let used = used + lead;
    spans.extend(counts);
    spans.push(Span::raw(" ".repeat(inner - used)));
    spans.push(Span::styled(String::from(wall), wall_style));
    Line::from(spans)
}

pub(super) fn rollup_spans(
    pane: &str,
    width: usize,
    st: &RenderState,
    theme: &Theme,
    base: Style,
) -> (Vec<Span<'static>>, usize) {
    if let Some(followers) = st.hidden_followers.get(pane) {
        return follower_dots(followers, width, st, theme, base);
    }
    let Some(counts) = st.rollup.get(pane) else {
        return (Vec::new(), 0);
    };
    let frame = if counts.working > 0 { st.spin_frame } else { 0 };
    let spin = ROLLUP.spinner[frame % ROLLUP.spinner.len()];
    let mut spans = Vec::new();
    let mut used = 0;
    for part in counts.parts(width, spin) {
        let color = match part.tone {
            Tone::Dim => theme.dim,
            Tone::Asking => theme.red,
            Tone::Working => theme.yellow,
            Tone::Waiting => theme.lavender,
            Tone::Open => theme.blue,
        };
        let w = part.width();
        if used + w > width {
            break;
        }
        used += w;
        spans.push(Span::styled(part.sep, base));
        if let Some(g) = part.chip {
            let fill = if part.tone == Tone::Asking {
                PILL_ASK_FILL
            } else {
                PILL_FILL
            };
            spans.extend(chip_spans(g, color, fill, base));
        }
        spans.push(Span::styled(part.text, base.fg(color)));
    }
    (spans, used)
}

fn chip_spans(glyph: char, color: Color, fill: Color, base: Style) -> [Span<'static>; 3] {
    [
        Span::styled(PILL_CAPS.0, base.fg(fill)),
        Span::styled(glyph.to_string(), base.bg(fill).fg(color)),
        Span::styled(PILL_CAPS.1, base.fg(fill)),
    ]
}

fn follower_glyph(pane: &str, st: &RenderState, theme: &Theme) -> (char, Color) {
    if st.is_asking(pane) {
        (ROLLUP.asking.0, theme.red)
    } else if st.working.contains(pane) {
        (
            ROLLUP.spinner[st.spin_frame % ROLLUP.spinner.len()],
            theme.yellow,
        )
    } else if st.waiting.contains(pane) {
        (ROLLUP.waiting.0, theme.lavender)
    } else {
        (ROLLUP.idle.0, theme.dim)
    }
}

const PILL_FILL: Color = Color::Rgb(0x2A, 0x2E, 0x38);
const PILL_ASK_FILL: Color = Color::Rgb(0x45, 0x28, 0x34);
const PILL_ACTIVE_FILL: Color = Color::Rgb(0x35, 0x3B, 0x52);
const PILL_TITLE: Color = Color::Rgb(0xE6, 0xE8, 0xEC);
const PILL_CAPS: (&str, &str) = ("\u{E0B6}", "\u{E0B4}");
pub const PILL_NAME_SEP: &str = " \u{00B7} ";
pub const PILL_MIN_INTENT: usize = 4;

fn render_pill_row(row: &Row, width: usize, st: &RenderState, theme: &Theme) -> Line<'static> {
    let pane = row.pane_id.as_str();
    let (glyph, glyph_color) = follower_glyph(pane, st, theme);
    let asking = st.is_asking(pane);
    let fill = if pane == st.active_pane_id {
        PILL_ACTIVE_FILL
    } else if asking {
        PILL_ASK_FILL
    } else {
        PILL_FILL
    };
    let body = Style::default().bg(fill);
    let since = st
        .status_since
        .get(pane)
        .copied()
        .unwrap_or(row.status_since);
    let age = crate::ui::decorators::elapsed_bucket_string(since, st.now_millis);
    let idle = !asking && !st.working.contains(pane) && pane != st.active_pane_id;
    let title_color = if idle { theme.dim } else { PILL_TITLE };
    let age_color = if asking { theme.red } else { theme.dim };

    let inner = width.saturating_sub(2);
    let head = format!(" {glyph} ");
    let tail = if age.is_empty() {
        " ".to_string()
    } else {
        format!(" {age} ")
    };
    let room = inner.saturating_sub(visible_width(&head) + visible_width(&tail));
    let mut meter_cut = false;
    let (meter, meter_color) = match context_bar::meter(row.context_used, &row.context_tier) {
        Some((tier, label)) => {
            let full = format!(" {} {label}", context_bar::METER_GLYPH);
            let glyph = format!(" {}", context_bar::METER_GLYPH);
            let text = if room.saturating_sub(visible_width(&full)) >= context_bar::METER_MIN_TITLE
            {
                full
            } else if room >= visible_width(&glyph) {
                meter_cut = true;
                glyph
            } else {
                meter_cut = true;
                String::new()
            };
            let color = if tier == Tier::Red {
                theme.red
            } else {
                theme.yellow
            };
            (text, color)
        }
        None => (String::new(), theme.dim),
    };
    let room = room.saturating_sub(visible_width(&meter));
    let open = match row.open_q {
        0 => String::new(),
        n => format!(" {}{n}", ROLLUP.open.0),
    };
    let open = if !meter_cut
        && room.saturating_sub(visible_width(&open)) >= context_bar::METER_MIN_TITLE
    {
        open
    } else {
        String::new()
    };
    let room = room.saturating_sub(visible_width(&open));
    let fit = |text: &str, cols: usize| -> String {
        pad_or_truncate_to_width(&text.chars().collect::<Vec<_>>(), cols)
            .into_iter()
            .collect()
    };
    let name_w = visible_width(&row.window_name);
    let title = if row.window_name.is_empty() {
        vec![Span::styled(fit(&row.text, room), body.fg(title_color))]
    } else if name_w + visible_width(PILL_NAME_SEP) + PILL_MIN_INTENT <= room {
        vec![
            Span::styled(row.window_name.clone(), body.fg(PILL_TITLE)),
            Span::styled(
                fit(&format!("{PILL_NAME_SEP}{}", row.text), room - name_w),
                body.fg(theme.dim),
            ),
        ]
    } else {
        vec![Span::styled(
            fit(&row.window_name, room),
            body.fg(PILL_TITLE),
        )]
    };
    let mut spans = vec![
        Span::styled(PILL_CAPS.0, Style::default().fg(fill)),
        Span::styled(head, body.fg(glyph_color)),
    ];
    spans.extend(title);
    spans.extend([
        Span::styled(open, body.fg(theme.blue)),
        Span::styled(meter, body.fg(meter_color)),
        Span::styled(tail, body.fg(age_color)),
        Span::styled(PILL_CAPS.1, Style::default().fg(fill)),
    ]);
    Line::from(spans)
}

fn follower_dots(
    followers: &[String],
    width: usize,
    st: &RenderState,
    theme: &Theme,
    base: Style,
) -> (Vec<Span<'static>>, usize) {
    let mut spans = Vec::new();
    let mut used = 0;
    for pane in followers {
        let gap = usize::from(used > 0);
        if used + gap + 3 > width {
            break;
        }
        if gap > 0 {
            spans.push(Span::styled(" ", base));
        }
        let (glyph, color) = follower_glyph(pane, st, theme);
        let fill = if st.is_asking(pane) {
            PILL_ASK_FILL
        } else {
            PILL_FILL
        };
        spans.extend(chip_spans(glyph, color, fill, base));
        used += gap + 3;
    }
    (spans, used)
}

fn logo_spans(text: &str, style: Style) -> Vec<Span<'static>> {
    let pair: String = [logo::SLOT, logo::SLOT].iter().collect();
    let (Some(at), Some(l)) = (text.find(&pair), logo::model_after_slot(text)) else {
        return vec![Span::styled(text.replace(logo::SLOT, " "), style)];
    };
    let (r, g, b) = l.fg_rgb();
    vec![
        Span::styled(text[..at].to_string(), style),
        Span::styled(logo::Logo::placeholder(), style.fg(Color::Rgb(r, g, b))),
        Span::styled(text[at + pair.len()..].to_string(), style),
    ]
}

pub fn body_style_for_row(
    row: &Row,
    is_active: bool,
    is_cursor: bool,
    theme: &Theme,
    st: &RenderState,
) -> Style {
    match row.kind.as_str() {
        KIND_SESSION => st.session_style(),
        KIND_INTENT | KIND_INTENT_CONT => {
            if is_active {
                st.session_style().add_modifier(Modifier::ITALIC)
            } else if is_cursor {
                theme.border_cursor.add_modifier(Modifier::ITALIC)
            } else {
                theme.intent_dim
            }
        }
        KIND_LOCATION => {
            if is_cursor && !is_active {
                theme.cursor_body
            } else {
                theme.location
            }
        }
        KIND_GIT => {
            if is_cursor && !is_active {
                theme.cursor_body
            } else {
                theme.git
            }
        }
        KIND_PREVIEW => {
            if is_cursor && !is_active {
                theme.cursor_preview
            } else {
                theme.preview
            }
        }
        _ => {
            if is_cursor && !is_active {
                theme.border_cursor
            } else {
                theme.intent
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::StateSnapshot;
    use crate::ui::tuner::StyleParams;

    fn pill(used: u64, width: usize) -> Vec<(String, Color)> {
        pill_q(used, 0, width)
    }

    fn pill_q(used: u64, open_q: u32, width: usize) -> Vec<(String, Color)> {
        let row = Row {
            kind: KIND_PILL.into(),
            text: "refactor the sidebar pill renderer".into(),
            pane_id: "%2".into(),
            context_used: used,
            context_tier: match used {
                212_000 => "red",
                168_000 => "yellow",
                _ => "",
            }
            .into(),
            open_q,
            ..Default::default()
        };
        let st = RenderState::from_snapshot(&StateSnapshot::default(), 0, StyleParams::default());
        render_pill_row(&row, width, &st, &Theme::new())
            .spans
            .into_iter()
            .map(|s| (s.content.into_owned(), s.style.fg.unwrap_or(Color::Reset)))
            .collect()
    }

    fn named_pill(width: usize) -> Vec<(String, Color)> {
        let row = Row {
            kind: KIND_PILL.into(),
            text: "fix multiline".into(),
            window_name: "qboard-ask".into(),
            pane_id: "%2".into(),
            ..Default::default()
        };
        let st = RenderState::from_snapshot(&StateSnapshot::default(), 0, StyleParams::default());
        render_pill_row(&row, width, &st, &Theme::new())
            .spans
            .into_iter()
            .map(|s| (s.content.into_owned(), s.style.fg.unwrap_or(Color::Reset)))
            .collect()
    }

    #[test]
    fn follower_pill_shows_bright_name_then_dim_intent() {
        let theme = Theme::new();
        let spans = named_pill(40);
        assert_eq!(spans[2], ("qboard-ask".to_string(), PILL_TITLE));
        assert_eq!(spans[3].1, theme.dim);
        assert!(
            spans[3].0.starts_with(" \u{00B7} fix multiline"),
            "{:?}",
            spans[3]
        );
        let line: String = spans.iter().map(|s| s.0.as_str()).collect();
        assert_eq!(visible_width(&line), 40);
    }

    #[test]
    fn narrow_follower_pill_keeps_the_name_and_drops_the_intent() {
        for width in 8..=22 {
            let spans = named_pill(width);
            let line: String = spans.iter().map(|s| s.0.as_str()).collect();
            assert_eq!(visible_width(&line), width, "{width}");
            assert!(!line.contains("fix"), "{width}: {line}");
            assert!(spans[2].0.trim_end().len() <= "qboard-ask".len(), "{width}");
            assert_eq!(spans[2].1, PILL_TITLE, "{width}");
        }
        assert!(named_pill(16).iter().any(|s| s.0.contains("qboard-ask")));
    }

    #[test]
    fn waiting_follower_gets_the_waiting_glyph() {
        let theme = Theme::new();
        let row = Row {
            kind: KIND_PILL.into(),
            pane_id: "%2".into(),
            status: "waiting".into(),
            ..Default::default()
        };
        let mut snap = StateSnapshot::default();
        snap.state.rows = vec![row];
        let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        assert_eq!(
            follower_glyph("%2", &st, &theme),
            (ROLLUP.waiting.0, theme.lavender)
        );
        assert_eq!(
            follower_glyph("%9", &st, &theme),
            (ROLLUP.idle.0, theme.dim)
        );
    }

    #[test]
    fn pill_without_a_name_keeps_one_title_span() {
        let spans = pill(0, 40);
        assert_eq!(spans.len(), 7);
        assert!(spans[2].0.starts_with("refactor the sidebar"));
    }

    const GLYPH: char = context_bar::METER_GLYPH;

    #[test]
    fn pill_meter_shows_above_150k_in_the_tier_color() {
        let theme = Theme::new();
        assert_eq!(pill(150_000, 40)[4].0, "");
        assert_eq!(
            pill(168_000, 40)[4],
            (format!(" {GLYPH} 168k"), theme.yellow)
        );
        assert_eq!(pill(212_000, 40)[4], (format!(" {GLYPH} 212k"), theme.red));
    }

    #[test]
    fn narrow_pill_keeps_the_glyph_and_drops_the_number() {
        assert_eq!(pill(212_000, 20)[4].0, format!(" {GLYPH}"));
    }

    #[test]
    fn title_truncates_before_the_meter_and_age() {
        for width in 8..=40 {
            let line: String = pill(212_000, width).iter().map(|s| s.0.as_str()).collect();
            assert_eq!(visible_width(&line), width, "{width}");
        }
        for width in [14, 20, 30, 40] {
            let spans = pill(212_000, width);
            let line: String = spans.iter().map(|s| s.0.as_str()).collect();
            assert_eq!(visible_width(&line), width, "{width}");
            assert!(spans[4].0.contains(GLYPH), "{width}");
            assert!(spans[2].0.chars().count() < "refactor the sidebar pill renderer".len());
        }
    }

    const OPEN: char = '\u{F0625}';

    #[test]
    fn pill_shows_the_open_count_in_blue_left_of_the_meter() {
        let theme = Theme::new();
        let spans = pill_q(212_000, 2, 40);
        assert_eq!(spans[3], (format!(" {OPEN}2"), theme.blue));
        assert_eq!(spans[4].0, format!(" {GLYPH} 212k"));
        assert_eq!(pill_q(0, 0, 40)[3].0, "", "0 open => nothing");
    }

    #[test]
    fn narrow_pill_drops_the_count_before_the_meter() {
        for width in 8..=40 {
            let spans = pill_q(212_000, 2, width);
            let line: String = spans.iter().map(|s| s.0.as_str()).collect();
            assert_eq!(visible_width(&line), width, "{width}");
            let meter = pill(212_000, width)[4].0.clone();
            assert_eq!(
                spans[4].0, meter,
                "the count never costs the meter: {width}"
            );
            if spans[3].0.is_empty() {
                continue;
            }
            assert!(
                spans[2].0.chars().count() >= context_bar::METER_MIN_TITLE,
                "{width}"
            );
        }
        assert!(pill_q(212_000, 2, 40)[3].0.contains(OPEN));
        assert_eq!(
            pill_q(212_000, 2, 20)[3].0,
            "",
            "too narrow: count goes first"
        );
        assert_eq!(pill_q(212_000, 2, 20)[4].0, format!(" {GLYPH}"));
    }
}
