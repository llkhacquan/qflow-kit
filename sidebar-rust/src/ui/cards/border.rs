use ratatui::buffer::Buffer;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

use crate::state::{KIND_BORDER_BOT, KIND_BORDER_MID, KIND_BORDER_TOP, Row};
use crate::ui::decorators::{
    done_ago_label, done_dim_factor, elide_title, is_border_fill_rune, spinner_label,
    thicken_border_rune, working_label,
};
use crate::ui::spinner::{comet_intensity, march_phase, perimeter_index, perimeter_total};
use crate::ui::styles::{Theme, lerp_color};
use crate::ui::text::{
    char_width, display_width, split_at_width, truncate_to_width, visible_width,
};

use super::RenderState;
use super::spine::ROLLUP;

struct BorderLabel {
    open: String,
    full: String,
    // Degraded form used when the title leaves no room for `full`.
    short: Option<String>,
    style: Style,
}

pub fn render_border_row(
    row: &Row,
    idx: usize,
    width: usize,
    st: &RenderState,
    theme: &Theme,
) -> Line<'static> {
    let pid = border_row_pane_id_from_state(row, idx, st);
    let is_top = row.kind == KIND_BORDER_TOP;
    let is_active = !pid.is_empty() && pid == st.active_pane_id;
    let base_style = pick_border_style(&pid, st, theme);

    let labelable = (row.kind == KIND_BORDER_TOP || row.kind == KIND_BORDER_MID) && !pid.is_empty();
    let (title, label_info) = if labelable {
        fit_title_and_label(&row.text, width, get_border_label(&pid, st, theme))
    } else {
        (row.text.clone(), None)
    };

    // Daemon text doesn't include corners; add them (mirrors Go's renderRowsBeauty)
    let left_corner = match row.kind.as_str() {
        KIND_BORDER_TOP => '\u{256D}', // ╭
        KIND_BORDER_MID => '\u{251C}', // ├
        KIND_BORDER_BOT => '\u{2570}', // ╰
        _ => '\u{2500}',
    };
    // A collapsed card is a one-line header (tagged top border, pane_id set on the
    // row where normal tops leave it empty). It has no box below, so a ╮ corner
    // would dangle; cap it flat with ╴ so the line reads as self-contained.
    let collapsed_header = is_top && !row.pane_id.is_empty();
    let right_corner = if collapsed_header {
        '\u{2574}' // ╴
    } else {
        match row.kind.as_str() {
            KIND_BORDER_TOP => '\u{256E}', // ╮
            KIND_BORDER_MID => '\u{2524}', // ┤
            KIND_BORDER_BOT => '\u{256F}', // ╯
            _ => '\u{2500}',
        }
    };
    let fill_char = if is_active {
        st.style_params.border_weight.upgrade_rune('\u{2500}')
    } else {
        '\u{2500}'
    };

    let mut chars: Vec<char> = Vec::with_capacity(width);
    chars.push(left_corner);
    chars.extend(title.chars());
    while display_width(&chars) < width.saturating_sub(1) {
        chars.push(fill_char);
    }
    chars.push(right_corner);

    // Truncate to target display width
    let mut w = 0;
    let mut trunc_len = chars.len();
    for (i, &c) in chars.iter().enumerate() {
        w += char_width(c);
        if w > width {
            trunc_len = i;
            break;
        }
    }
    chars.truncate(trunc_len);
    // Ensure right corner is placed at the last position
    if chars.len() > 1 {
        let last = chars.len() - 1;
        chars[last] = right_corner;
    }

    if is_active {
        let bw = st.style_params.border_weight;
        for ch in &mut chars {
            *ch = bw.upgrade_rune(*ch);
        }
    }

    // Top-left collapse button, drawn over the corner rune. A collapsed card's
    // top border carries the pane id (normal borders leave it empty), so that
    // tells the two states apart: filled = collapsed (click to expand), hollow =
    // expanded (click to collapse). Set after the active border-weight upgrade so
    // the glyph isn't rewritten, and it's not a fill rune so gradient/march skip it.
    if (row.kind == KIND_BORDER_TOP || row.kind == KIND_BORDER_MID) && !chars.is_empty() {
        chars[0] = if row.pane_id.is_empty() {
            '\u{25A1}' // □
        } else {
            '\u{25A3}' // ▣
        };
    }

    // Build spans with label injection for top/mid borders
    let mut spans: Vec<Span<'static>> = Vec::new();

    if let Some((open, label, label_style)) = label_info {
        spans = build_labeled_border_spans(
            &chars,
            &open,
            &label,
            label_style,
            base_style,
            width,
            theme,
            &pid,
            is_top,
            st,
        );
    }

    if spans.is_empty() {
        if row.kind == KIND_BORDER_TOP {
            spans = build_spans_with_enter_mark(&chars, base_style, theme);
        } else {
            let text: String = chars.into_iter().collect();
            spans = vec![Span::styled(text, base_style)];
        }
    }

    Line::from(spans)
}

fn get_border_label(pid: &str, st: &RenderState, theme: &Theme) -> Option<BorderLabel> {
    let open = match st.lone_open(pid) {
        0 => String::new(),
        n => format!(" {}{n}", ROLLUP.open.0),
    };
    let label = status_border_label(pid, st, theme, open.clone());
    match label {
        None if !open.is_empty() => Some(BorderLabel {
            open,
            full: String::new(),
            short: None,
            style: Style::default(),
        }),
        l => l,
    }
}

fn status_border_label(
    pid: &str,
    st: &RenderState,
    theme: &Theme,
    open: String,
) -> Option<BorderLabel> {
    if st.is_asking(pid) {
        return Some(BorderLabel {
            open,
            full: " asking ".to_string(),
            short: None,
            style: theme.peach_bold,
        });
    }
    if st.agents_only.contains(pid) {
        let spin = st.spin_glyph();
        return Some(BorderLabel {
            open,
            full: working_label("agents", spin),
            short: Some(spinner_label(spin)),
            style: Style::default().fg(theme.blue),
        });
    }
    if st.working.contains(pid) {
        let spin = st.spin_glyph();
        let verb = st.verbs.get(pid).map(|s| s.as_str()).unwrap_or("");
        let style = if pid == st.active_pane_id {
            theme.rainbow_style(st.spin_frame)
        } else {
            Style::default().fg(st.style_params.working_color())
        };
        return Some(BorderLabel {
            open,
            full: working_label(verb, spin),
            short: Some(spinner_label(spin)),
            style,
        });
    }
    if st.done.contains(pid) {
        let since = st.status_since.get(pid).copied().unwrap_or(0);
        let label = done_ago_label(since, st.now_millis);
        let factor = done_dim_factor(since, st.now_millis, st.style_params.done_dim_hours);
        let color = lerp_color(st.style_params.done_color(), theme.dim, factor);
        let mut style = Style::default().fg(color);
        if factor > 0.8 {
            style = style.add_modifier(Modifier::DIM);
        }
        return Some(BorderLabel {
            open,
            full: label,
            short: None,
            style,
        });
    }
    None
}

// build_labeled_border_spans wants title_end <= label_start - 2, with
// label_start = width - 3 - label_w and title_end = 1 + width(title).
fn title_budget(width: usize, label_w: usize) -> usize {
    width.saturating_sub(label_w + 6)
}

// Title and label share one border rule. Shed path segments before the verb;
// shed the verb (spinner stays) only when no elision buys enough columns.
fn fit_title_and_label(
    base: &str,
    width: usize,
    label: Option<BorderLabel>,
) -> (String, Option<(String, String, Style)>) {
    let Some(label) = label else {
        return (base.to_string(), None);
    };
    let fits = |open: &str, text: &str| {
        let budget = title_budget(width, visible_width(open) + visible_width(text));
        elide_title(base, budget)
            .map(|t| (t, Some((open.to_string(), text.to_string(), label.style))))
    };
    for open in [label.open.as_str(), ""] {
        if let Some(hit) = fits(open, &label.full) {
            return hit;
        }
    }
    if let Some(short) = &label.short {
        for open in [label.open.as_str(), ""] {
            if let Some(hit) = fits(open, short) {
                return hit;
            }
        }
        let budget = title_budget(width, visible_width(short));
        return (
            truncate_to_width(base, budget),
            Some((String::new(), short.clone(), label.style)),
        );
    }
    (base.to_string(), None)
}

// Column the label starts at, or None when the title leaves no room.
// Columns, not char indices: a wide rune makes chars.len() smaller than the
// column count, so slicing `chars` by a column offset panics (a CJK worktree
// name used to crash the pane every frame).
fn label_column(chars: &[char], label_width: usize, width: usize) -> Option<usize> {
    let mut title_end = 0;
    let mut col = 0;
    for &ch in chars {
        col += char_width(ch);
        if !is_border_fill_rune(ch) {
            title_end = col;
        }
    }
    let label_start = width.saturating_sub(3).saturating_sub(label_width);
    (label_start > title_end + 1).then_some(label_start)
}

fn build_labeled_border_spans(
    chars: &[char],
    open: &str,
    label: &str,
    label_style: Style,
    base_style: Style,
    width: usize,
    theme: &Theme,
    pid: &str,
    is_top: bool,
    st: &RenderState,
) -> Vec<Span<'static>> {
    let label_runes: Vec<char> = label.chars().collect();
    let label_width = display_width(&label_runes) + visible_width(open);
    let text: String = chars.iter().collect();

    let Some(label_start) = label_column(chars, label_width, width) else {
        // No room for label, just render base
        return add_enter_mark_spans(text, base_style, chars, theme, pid, is_top, st);
    };

    let (pre, rest) = split_at_width(&text, label_start);
    // Skip the cells the label covers (may differ from char count for wide glyphs)
    let (_, post) = split_at_width(&rest, label_width);

    let mut spans = vec![Span::styled(pre, base_style)];
    if !open.is_empty() {
        spans.push(Span::styled(
            open.to_string(),
            Style::default().fg(theme.blue),
        ));
    }
    spans.push(Span::styled(
        label_runes.iter().collect::<String>(),
        label_style,
    ));
    if !post.is_empty() {
        spans.push(Span::styled(post, base_style));
    }

    spans
}

fn build_spans_with_enter_mark(
    chars: &[char],
    base_style: Style,
    theme: &Theme,
) -> Vec<Span<'static>> {
    let mut spans = Vec::new();
    let mut run_start = 0;
    for (i, &ch) in chars.iter().enumerate() {
        if ch == '\u{23CE}' {
            // ⏎ mark
            if i > run_start {
                let text: String = chars[run_start..i].iter().collect();
                spans.push(Span::styled(text, base_style));
            }
            spans.push(Span::styled("\u{23CE}", theme.enter_mark));
            run_start = i + 1;
        }
    }
    if run_start < chars.len() {
        let text: String = chars[run_start..].iter().collect();
        spans.push(Span::styled(text, base_style));
    }
    if spans.is_empty() {
        let text: String = chars.iter().collect();
        spans.push(Span::styled(text, base_style));
    }
    spans
}

fn add_enter_mark_spans(
    text: String,
    base_style: Style,
    _chars: &[char],
    _theme: &Theme,
    _pid: &str,
    _is_top: bool,
    _st: &RenderState,
) -> Vec<Span<'static>> {
    vec![Span::styled(text, base_style)]
}

pub fn pick_border_style(_pid: &str, _st: &RenderState, theme: &Theme) -> Style {
    theme.border_dim
}

const COMET_HEAD: Color = Color::Rgb(0xff, 0xe2, 0x9a);
const UNSELECTED_COMET: f32 = 0.45;

/// Comet peak color: bright on the selected card, dim elsewhere.
fn comet_peak(pid: &str, st: &RenderState, theme: &Theme) -> Color {
    let amber = st.style_params.working_color();
    if pid == st.active_pane_id {
        COMET_HEAD
    } else {
        lerp_color(theme.dim, amber, UNSELECTED_COMET)
    }
}

const CURSOR_FILL: Color = Color::Rgb(0x3e, 0x36, 0x58);
const ASK_FILL: Color = Color::Rgb(0x4a, 0x32, 0x30);
const ASK_SELECTED_FILL: Color = Color::Rgb(0x60, 0x3e, 0x3a);

fn card_fill(pid: &str, st: &RenderState, theme: &Theme) -> Option<Color> {
    let selected = pid == st.active_pane_id;
    if st.is_asking(pid) {
        Some(if selected {
            ASK_SELECTED_FILL
        } else {
            ASK_FILL
        })
    } else if selected {
        Some(theme.surface0)
    } else if pid == st.cursor_pane_id {
        Some(CURSOR_FILL)
    } else {
        None
    }
}

pub fn fill_card(
    buf: &mut Buffer,
    x: u16,
    y: u16,
    row_idx: usize,
    width: usize,
    st: &RenderState,
    theme: &Theme,
) {
    let mut owners = st
        .card_range
        .iter()
        .filter(|(_, (top, bot))| (*top..=*bot).contains(&row_idx));
    let Some((pid, _)) = owners
        .clone()
        .find(|(_, (top, _))| *top == row_idx)
        .or_else(|| owners.next())
    else {
        return;
    };
    let Some(bg) = card_fill(pid, st, theme) else {
        return;
    };
    for col in 0..width as u16 {
        if let Some(cell) = buf.cell_mut((x + col, y)) {
            cell.set_bg(bg);
        }
    }
}

pub fn pick_wall_style(pid: &str, st: &RenderState, theme: &Theme) -> Style {
    pick_border_style(pid, st, theme)
}

pub(super) fn border_row_pane_id_from_state(row: &Row, idx: usize, st: &RenderState) -> String {
    if !row.pane_id.is_empty() {
        return row.pane_id.clone();
    }
    // A grouped separator (border_mid) is the bottom of the card above AND the
    // top of the card below, so both ranges match its index. It carries the
    // lower card's label (its top edge), so resolve top-edge first. card_range
    // is a HashMap rebuilt each frame; matching `idx == bot` first would pick a
    // nondeterministic pane and flash the label between the two cards.
    match row.kind.as_str() {
        KIND_BORDER_TOP | KIND_BORDER_MID => {
            for (pid, &(top, _bot)) in &st.card_range {
                if idx == top {
                    return pid.clone();
                }
            }
        }
        KIND_BORDER_BOT => {
            for (pid, &(_top, bot)) in &st.card_range {
                if idx == bot {
                    return pid.clone();
                }
            }
        }
        _ => {}
    }
    String::new()
}

pub fn apply_march_overlay(
    buf: &mut Buffer,
    base_x: u16,
    y: u16,
    row_idx: usize,
    width: usize,
    st: &RenderState,
    theme: &Theme,
) {
    let Some(phase) = march_phase(st.spin_frame) else {
        return;
    };
    for (pid, &(top_idx, bot_idx)) in &st.card_range {
        if st.is_asking(pid) {
            continue;
        }
        if !st.working.contains(pid) {
            continue;
        }

        if row_idx < top_idx || row_idx > bot_idx {
            continue;
        }

        let h = bot_idx - top_idx + 1;
        if h < 2 || width < 4 {
            continue;
        }

        let total = perimeter_total(width, h);
        if total == 0 {
            continue;
        }
        let head_pos = phase * total / super::super::spinner::MARCH_SWEEP_FRAMES;
        let row_off = row_idx - top_idx;

        for col in 0..width {
            let Some(p) = perimeter_index(row_off, col, h, width) else {
                continue;
            };
            let offset = (head_pos + total - p) % total;
            let seg_len = st.style_params.comet_seg_len;
            if offset >= seg_len {
                continue;
            }

            let intensity = comet_intensity(offset, seg_len);
            if intensity < 0.05 {
                continue;
            }
            let blended = lerp_color(theme.dim, comet_peak(pid, st, theme), intensity);
            let mut style = Style::default().fg(blended);
            if intensity > 0.7 {
                style = style.add_modifier(Modifier::BOLD);
            }

            let x = base_x + col as u16;
            if let Some(cell) = buf.cell_mut((x, y)) {
                cell.set_style(style);
                // Thicken for done cards
                if st.done.contains(pid) {
                    let ch = cell.symbol().chars().next().unwrap_or(' ');
                    let thick = thicken_border_rune(ch);
                    if thick != ch {
                        cell.set_symbol(&thick.to_string());
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::tuner::StyleParams;

    // Builds the char vector the way render_border_row does: corner, title,
    // fill to width-1, closing corner - then truncated to `width` columns.
    fn border_chars(title: &str, width: usize) -> Vec<char> {
        let mut chars: Vec<char> = vec!['\u{256D}'];
        chars.extend(title.chars());
        while display_width(&chars) < width.saturating_sub(1) {
            chars.push('\u{2500}');
        }
        chars.push('\u{256E}');
        let mut w = 0;
        let mut trunc_len = chars.len();
        for (i, &c) in chars.iter().enumerate() {
            w += char_width(c);
            if w > width {
                trunc_len = i;
                break;
            }
        }
        chars.truncate(trunc_len);
        chars
    }

    fn label_for(agents_only: bool) -> BorderLabel {
        use crate::state::{KIND_INTENT, Row, SharedState, StateSnapshot};
        use crate::ui::tuner::StyleParams;
        let snap = StateSnapshot {
            state: SharedState {
                rows: vec![Row {
                    kind: KIND_INTENT.to_string(),
                    pane_id: "%1".to_string(),
                    status: "running".to_string(),
                    verb: "Crafting\u{2026}".to_string(),
                    agents_only,
                    ..Default::default()
                }],
                ..Default::default()
            },
            ..Default::default()
        };
        let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        get_border_label("%1", &st, &Theme::new()).unwrap()
    }

    #[test]
    fn open_questions_label_an_idle_card_without_a_rollup() {
        let theme = Theme::new();
        let mut st = empty_state();
        assert!(get_border_label("%1", &st, &theme).is_none());
        st.open_q.insert("%1".into(), 2);
        let label = get_border_label("%1", &st, &theme).unwrap();
        assert_eq!(label.open, format!(" {}2", ROLLUP.open.0));
        assert!(label.full.is_empty());
        let (title, fitted) = fit_title_and_label(" ~/work ", 40, Some(label));
        let (open, text, _) = fitted.unwrap();
        assert_eq!((open.as_str(), text.as_str()), (" \u{F0625}2", ""));
        assert_eq!(title, " ~/work ");
    }

    #[test]
    fn done_row_the_daemon_marks_asking_draws_the_asking_label() {
        let theme = Theme::new();
        let label = |asking: bool| {
            let mut snap = crate::state::StateSnapshot::default();
            snap.state.rows = vec![crate::state::Row {
                kind: crate::state::KIND_INTENT.into(),
                pane_id: "%1".into(),
                status: "done".into(),
                asked: asking,
                asking,
                ..Default::default()
            }];
            let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
            get_border_label("%1", &st, &theme).unwrap().full
        };
        assert_eq!(label(true), " asking ");
        assert_eq!(label(false), " done ");
    }

    #[test]
    fn narrow_title_sheds_the_chip_before_the_status_label() {
        let theme = Theme::new();
        let mut st = empty_state();
        st.asking.insert("%1".into());
        let title = " ~/a/b/qflow/claude/skills/auto-approve ";
        let plain = fit_title_and_label(title, 30, get_border_label("%1", &st, &theme));
        st.open_q.insert("%1".into(), 1);
        let with = fit_title_and_label(title, 30, get_border_label("%1", &st, &theme));
        assert_eq!(with.1.as_ref().unwrap().1, " asking ");
        assert_eq!(with.1.unwrap().0, "", "chip dropped, label kept");
        assert_eq!(with.0, plain.0);
    }

    #[test]
    fn open_chip_precedes_the_status_label_in_blue() {
        let theme = Theme::new();
        let mut st = empty_state();
        st.asking.insert("%1".into());
        st.open_q.insert("%1".into(), 1);
        let label = get_border_label("%1", &st, &theme).unwrap();
        assert_eq!(label.full, " asking ");
        let chars: Vec<char> = "\u{256D}\u{2500}".repeat(20).chars().collect();
        let spans = build_labeled_border_spans(
            &chars,
            &label.open,
            &label.full,
            label.style,
            theme.border_dim,
            40,
            &theme,
            "%1",
            true,
            &st,
        );
        let blue = spans
            .iter()
            .find(|s| s.content.contains(ROLLUP.open.0))
            .unwrap();
        assert_eq!(blue.style.fg, Some(theme.blue));
        let text: String = spans.iter().map(|s| s.content.as_ref()).collect();
        assert!(
            text.contains(&format!("{}1 asking ", ROLLUP.open.0)),
            "{text}"
        );
    }

    #[test]
    fn a_leader_with_a_rollup_keeps_its_chip_there_not_on_the_border() {
        let mut st = empty_state();
        st.open_q.insert("%1".into(), 2);
        st.rollup
            .insert("%1".into(), crate::ui::cards::spine::Rollup::default());
        assert_eq!(st.lone_open("%1"), 0);
        assert!(get_border_label("%1", &st, &Theme::new()).is_none());
    }

    fn empty_state() -> RenderState {
        use crate::state::StateSnapshot;
        RenderState::from_snapshot(&StateSnapshot::default(), 0, StyleParams::default())
    }

    #[test]
    fn every_border_has_one_style_in_every_state() {
        let theme = Theme::new();
        for status in ["idle", "done", "working", "asking"] {
            for (selected, cursor) in [(false, false), (true, true), (false, true), (true, false)] {
                let mut st = empty_state();
                match status {
                    "done" => drop(st.done.insert("%1".into())),
                    "working" => drop(st.working.insert("%1".into())),
                    "asking" => drop(st.asking.insert("%1".into())),
                    _ => {}
                }
                if selected {
                    st.active_pane_id = "%1".into();
                }
                if cursor {
                    st.cursor_pane_id = "%1".into();
                }
                assert_eq!(
                    pick_border_style("%1", &st, &theme),
                    theme.border_dim,
                    "{status} {selected} {cursor}"
                );
            }
        }
    }

    #[test]
    fn fill_marks_asking_selected_and_cursor() {
        let theme = Theme::new();
        let fill = |asking, selected, cursor| {
            let mut st = empty_state();
            if asking {
                st.asking.insert("%1".into());
            }
            if selected {
                st.active_pane_id = "%1".into();
            }
            if cursor {
                st.cursor_pane_id = "%1".into();
            }
            card_fill("%1", &st, &theme)
        };
        assert_eq!(fill(false, false, false), None);
        assert_eq!(fill(false, false, true), Some(CURSOR_FILL));
        assert_eq!(fill(false, true, true), Some(theme.surface0));
        assert_eq!(fill(true, false, true), Some(ASK_FILL));
        assert_eq!(fill(true, true, false), Some(ASK_SELECTED_FILL));
    }

    #[test]
    fn fill_covers_only_the_marked_card_rows() {
        let theme = Theme::new();
        let mut st = empty_state();
        st.card_range.insert("%1".into(), (0, 2));
        st.card_range.insert("%2".into(), (2, 5));
        st.active_pane_id = "%2".into();
        let mut buf = Buffer::empty(ratatui::layout::Rect::new(0, 0, 6, 6));
        for row in 0..6 {
            fill_card(&mut buf, 1, row as u16, row, 4, &st, &theme);
        }
        for y in 0..6u16 {
            for x in 0..6u16 {
                let lit = y >= 2 && (1..5).contains(&x);
                assert_eq!(buf[(x, y)].bg == theme.surface0, lit, "({x},{y})");
            }
        }
    }

    #[test]
    fn unselected_comet_is_dimmer_than_the_selected_one() {
        let theme = Theme::new();
        let mut st = empty_state();
        let unselected = comet_peak("%1", &st, &theme);
        st.active_pane_id = "%1".into();
        let selected = comet_peak("%1", &st, &theme);
        let luma = |c: Color| match c {
            Color::Rgb(r, g, b) => u32::from(r) + u32::from(g) + u32::from(b),
            _ => 0,
        };
        assert!(luma(unselected) < luma(selected));
    }

    #[test]
    fn agents_only_card_gets_its_own_label_and_color() {
        let theme = Theme::new();
        let agents = label_for(true);
        assert!(agents.full.starts_with(" agents "), "{:?}", agents.full);
        assert_eq!(agents.style.fg, Some(theme.blue));

        let working = label_for(false);
        assert!(working.full.starts_with(" crafting "), "{:?}", working.full);
        assert_ne!(working.style.fg, Some(theme.blue));
    }

    #[test]
    fn wide_title_label_offset_exceeds_the_char_count() {
        // 12 double-width runes in a 40-column border: 28 chars but 40 columns,
        // and the label starts at column 29 - the offset that used to be used
        // as a char index and panicked.
        let chars = border_chars(" 認証ミドルウェア修復作業 ", 40);
        let label_w = visible_width(" asking ");
        let start = label_column(&chars, label_w, 40).expect("label fits");
        assert_eq!(start, 29);
        assert!(chars.len() < start);
    }

    #[test]
    fn wide_title_span_split_stays_in_bounds() {
        for title in [" 認証ミドルウェア修復作業 ", " 認証 ", " ascii/only "] {
            let chars = border_chars(title, 40);
            let label = " asking ";
            let label_w = visible_width(label);
            let start = label_column(&chars, label_w, 40).expect("label fits");
            let text: String = chars.iter().collect();
            let (pre, rest) = split_at_width(&text, start);
            let (_, post) = split_at_width(&rest, label_w);
            assert_eq!(visible_width(&pre), start, "title {title}");
            assert_eq!(
                visible_width(&pre) + label_w + visible_width(&post),
                40,
                "title {title}"
            );
        }
    }

    #[test]
    fn ascii_title_keeps_the_label_right_aligned() {
        let chars = border_chars(" repo/branch ", 40);
        let label_w = visible_width(" asking ");
        assert_eq!(label_column(&chars, label_w, 40), Some(40 - 3 - label_w));
    }
}
