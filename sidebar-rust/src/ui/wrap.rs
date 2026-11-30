//! Client-side row wrapping.
//!
//! The daemon serves every display client at once and their panes have
//! different widths, so it emits one row per logical field, unwrapped. Each
//! client wraps to its own viewport here. Mirror of Go's `wrapRows` in
//! `sidebar-go/rendering.go` (used by `--dump-render`) — keep the two in step
//! or the same card reads differently in the two renderers.

use crate::state::{KIND_INTENT, KIND_INTENT_CONT, KIND_PREVIEW, Row};
use crate::ui::text::{truncate_to_width, visible_width};

/// Nerd-font brain, leads a task-title row.
const BRAIN: char = '\u{f09d1}';

/// The daemon's `intentPrefix` / `intentContPrefix`. Both are 4 columns wide,
/// so a title line is `TITLE_CONT_INDENT + body`.
const INTENT_PREFIX: &str = "  \u{f09d1} ";
const INTENT_CONT_PREFIX: &str = "    ";

/// Columns either title prefix occupies.
const TITLE_CONT_INDENT: usize = 4;

/// Columns a wrapped preview line indents its continuations by, matching the
/// daemon's `previewPrefix`.
const PREVIEW_CONT_INDENT: usize = 2;

/// Preview rows stop this many columns short of the card wall.
const PREVIEW_RIGHT_PAD: usize = 2;

/// The two `│` walls a card body row is drawn between.
const CARD_WALLS: usize = 2;

#[cfg(test)]
pub fn wrap_rows(rows: &[Row], width: usize) -> Vec<Row> {
    wrap_rows_by(rows, |_| width)
}

pub fn wrap_rows_by(rows: &[Row], width_of: impl Fn(&Row) -> usize) -> Vec<Row> {
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let width = width_of(row);
        if width == 0 {
            out.push(row.clone());
            continue;
        }
        match row.kind.as_str() {
            KIND_INTENT if is_title_row(&row.text) => {
                for (i, line) in wrap_title(&row.text, width.saturating_sub(CARD_WALLS))
                    .into_iter()
                    .enumerate()
                {
                    // Only the leading line keeps the card's status metadata:
                    // the border label and the pane numbering read it off the
                    // one `intent` row per card.
                    let mut next = if i == 0 {
                        row.clone()
                    } else {
                        Row {
                            kind: KIND_INTENT_CONT.to_string(),
                            pane_id: row.pane_id.clone(),
                            session: row.session.clone(),
                            window: row.window.clone(),
                            ..Default::default()
                        }
                    };
                    next.text = line;
                    out.push(next);
                }
            }
            // A live job line ("⚡ …") ends in an age suffix that ticks every
            // second; wrapping it would make the card breathe. Truncate the
            // body instead, and keep the age — a stuck tool is the whole
            // reason the line is there.
            KIND_INTENT => {
                let mut next = row.clone();
                next.text = truncate_job_line(&row.text, width.saturating_sub(CARD_WALLS));
                out.push(next);
            }
            KIND_PREVIEW => {
                let lines = if is_title_row(&row.text) {
                    // Demoted task title: indents like the headline it replaced.
                    wrap_title(&row.text, width.saturating_sub(CARD_WALLS))
                } else {
                    wrap_line(
                        &row.text,
                        width.saturating_sub(PREVIEW_RIGHT_PAD),
                        PREVIEW_CONT_INDENT,
                    )
                };
                for line in lines {
                    let mut next = row.clone();
                    next.text = line;
                    out.push(next);
                }
            }
            _ => out.push(row.clone()),
        }
    }
    out
}

/// A row whose first printing glyph is the brain, i.e. a task title.
fn is_title_row(text: &str) -> bool {
    text.trim_start().starts_with(BRAIN)
}

/// The body of a title row, with the daemon's `intentPrefix` removed.
fn strip_title_prefix(text: &str) -> Option<&str> {
    let rest = text.trim_start_matches(' ').strip_prefix(BRAIN)?;
    Some(rest.trim_start_matches(' '))
}

/// Wraps a task-title row to `text_width` drawable columns — the space between
/// the card walls, not the card width. The other kinds already subtract their
/// own chrome before wrapping; a title that wrapped to the full card width lost
/// its last two columns to the wall, with no ellipsis to show for it.
///
/// The brain prefix is stripped before the word loop
/// and re-applied per line — feeding it through as a word would strand it alone
/// on the leading line whenever the first body word is wider than the budget
/// (any long path, branch name, or CJK title). Mirrors Go's `wrapIntent`.
fn wrap_title(text: &str, text_width: usize) -> Vec<String> {
    let budget = text_width.saturating_sub(TITLE_CONT_INDENT);
    let Some(body) = strip_title_prefix(text) else {
        return vec![text.to_string()];
    };
    if budget == 0 {
        return vec![text.to_string()];
    }

    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_width = 0;

    for word in body.split_whitespace() {
        let word_width = visible_width(word);
        if current.is_empty() {
            current.push_str(word);
            current_width = word_width;
        } else if current_width + 1 + word_width <= budget {
            current.push(' ');
            current.push_str(word);
            current_width += 1 + word_width;
        } else {
            lines.push(title_prefix(lines.is_empty()).to_owned() + &current);
            current = word.to_string();
            current_width = word_width;
        }
    }
    if !current.is_empty() {
        lines.push(title_prefix(lines.is_empty()).to_owned() + &current);
    }
    if lines.is_empty() {
        return vec![text.to_string()];
    }
    lines
}

fn title_prefix(leading: bool) -> &'static str {
    if leading {
        INTENT_PREFIX
    } else {
        INTENT_CONT_PREFIX
    }
}

/// Trims to `budget` columns, marking the cut with an ellipsis like Go's
/// `truncateLine` does — a silently amputated line reads as real content.
fn truncate_with_ellipsis(text: &str, budget: usize) -> String {
    if visible_width(text) <= budget {
        return text.to_string();
    }
    if budget <= 1 {
        return "\u{2026}".repeat(budget);
    }
    truncate_to_width(text, budget - 1) + "\u{2026}"
}

/// Trims a "⚡ body (3s)" line to `budget` columns by eating the body, so the
/// age suffix survives. Falls back to a plain trim for any other line.
fn truncate_job_line(text: &str, budget: usize) -> String {
    if visible_width(text) <= budget || budget == 0 {
        return text.to_string();
    }
    let Some(cut) = text
        .rfind(" (")
        .filter(|_| text.trim_start().starts_with('\u{26a1}'))
    else {
        return truncate_with_ellipsis(text, budget);
    };
    let (body, suffix) = text.split_at(cut);
    let suffix_width = visible_width(suffix);
    // No room to say anything once the age is placed: drop it and plain-trim.
    if suffix_width + 2 >= budget {
        return truncate_with_ellipsis(text, budget);
    }
    format!(
        "{}\u{2026}{}",
        truncate_to_width(body, budget - suffix_width - 1),
        suffix
    )
}

/// Greedy word wrap to `budget` columns. The first line keeps whatever indent
/// `text` already carries; continuations are indented to `cont_indent`. A word
/// wider than the budget gets its own overlong line rather than being split —
/// the renderer truncates it, same as the daemon used to.
fn wrap_line(text: &str, budget: usize, cont_indent: usize) -> Vec<String> {
    if visible_width(text) <= budget {
        return vec![text.to_string()];
    }
    let indent = text.len() - text.trim_start_matches(' ').len();
    if indent >= budget || cont_indent >= budget {
        return vec![text.to_string()];
    }

    let mut lines = Vec::new();
    let mut current = String::new();
    let mut current_width = 0;
    let mut room = budget - indent;

    for word in text.split_whitespace() {
        let word_width = visible_width(word);
        if current.is_empty() {
            current.push_str(word);
            current_width = word_width;
        } else if current_width + 1 + word_width <= room {
            current.push(' ');
            current.push_str(word);
            current_width += 1 + word_width;
        } else {
            lines.push(indent_of(&lines, indent, cont_indent) + &current);
            current = word.to_string();
            current_width = word_width;
            room = budget - cont_indent;
        }
    }
    if !current.is_empty() {
        lines.push(indent_of(&lines, indent, cont_indent) + &current);
    }
    if lines.is_empty() {
        return vec![text.to_string()];
    }
    lines
}

fn indent_of(lines: &[String], first: usize, cont: usize) -> String {
    " ".repeat(if lines.is_empty() { first } else { cont })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn intent(text: &str) -> Row {
        Row {
            kind: KIND_INTENT.to_string(),
            text: text.to_string(),
            pane_id: "%1".to_string(),
            status: "running".to_string(),
            verb: "Crafting".to_string(),
            ..Default::default()
        }
    }

    fn preview(text: &str) -> Row {
        Row {
            kind: KIND_PREVIEW.to_string(),
            text: text.to_string(),
            pane_id: "%1".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn short_title_stays_one_row() {
        let rows = wrap_rows(&[intent("  \u{f09d1} hi")], 40);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].kind, KIND_INTENT);
    }

    #[test]
    fn long_title_splits_and_only_leader_keeps_status() {
        let rows = wrap_rows(&[intent("  \u{f09d1} alpha bravo charlie delta echo")], 20);
        assert!(rows.len() > 1);
        assert_eq!(rows[0].kind, KIND_INTENT);
        assert_eq!(rows[0].status, "running");
        assert_eq!(rows[1].kind, KIND_INTENT_CONT);
        assert!(rows[1].status.is_empty());
        assert_eq!(rows[1].pane_id, "%1");
        assert!(rows[1].text.starts_with("    "));
        for r in &rows {
            // 20 is the card width; the walls eat two of it.
            assert!(
                visible_width(&r.text) <= 20 - CARD_WALLS,
                "{:?} overflows",
                r.text
            );
        }
    }

    #[test]
    fn saturated_title_stops_short_of_the_wall() {
        // The 4-col prefix plus this 12-col body exactly fills a 16-col card, so
        // wrapping to the card width (rather than to the space between its walls)
        // ran the tail under the right wall with no ellipsis to show for it.
        const WIDTH: usize = 16;
        let rows = wrap_rows(&[intent("  \u{f09d1} aaaaa bbbbbb")], WIDTH);
        assert!(rows.len() > 1, "title did not wrap: {rows:?}");
        for r in &rows {
            assert!(
                visible_width(&r.text) <= WIDTH - CARD_WALLS,
                "{:?} reaches the wall",
                r.text
            );
        }
    }

    #[test]
    fn job_line_truncates_instead_of_wrapping_and_keeps_its_age() {
        let rows = wrap_rows(
            &[intent(
                "  \u{26a1} editing a really long file name here (3s)",
            )],
            20,
        );
        assert_eq!(rows.len(), 1);
        assert!(rows[0].text.ends_with(" (3s)"), "{:?}", rows[0].text);
        assert!(rows[0].text.contains('\u{2026}'), "{:?}", rows[0].text);
        assert!(visible_width(&rows[0].text) <= 18, "{:?}", rows[0].text);
    }

    #[test]
    fn waiting_line_keeps_its_head_not_a_parenthesis() {
        let rows = wrap_rows(
            &[intent(
                "  \u{23f3} Wait for PR #123 (approval from reviewers)",
            )],
            30,
        );
        assert_eq!(rows.len(), 1);
        assert!(rows[0].text.contains("PR #123"), "{:?}", rows[0].text);
        assert!(rows[0].text.ends_with('\u{2026}'), "{:?}", rows[0].text);
    }

    #[test]
    fn short_job_line_is_untouched() {
        let src = intent("  \u{26a1} grep (1s)");
        let rows = wrap_rows(std::slice::from_ref(&src), 40);
        assert_eq!(rows[0].text, src.text);
    }

    #[test]
    fn preview_wraps_two_columns_short_of_the_wall() {
        let rows = wrap_rows(&[preview("  alpha bravo charlie delta")], 20);
        assert!(rows.len() > 1);
        for r in &rows {
            assert_eq!(r.kind, KIND_PREVIEW);
            assert!(visible_width(&r.text) <= 18, "{:?} overflows", r.text);
            assert!(r.text.starts_with("  "));
        }
    }

    #[test]
    fn demoted_title_keeps_the_deeper_continuation_indent() {
        let rows = wrap_rows(&[preview("  \u{f09d1} alpha bravo charlie delta")], 20);
        assert!(rows.len() > 1);
        assert_eq!(rows[1].kind, KIND_PREVIEW);
        assert!(rows[1].text.starts_with("    "));
    }

    #[test]
    fn word_wider_than_the_budget_gets_its_own_line() {
        let rows = wrap_rows(
            &[intent(
                "  \u{f09d1} short supercalifragilisticexpialidocious",
            )],
            20,
        );
        assert!(rows.iter().any(|r| r.text.contains("supercal")));
    }

    #[test]
    fn single_word_title_keeps_the_brain_on_its_line() {
        // The body word is wider than the budget. Feeding the brain through the
        // word loop would flush it alone as the leading line.
        let rows = wrap_rows(
            &[intent("  \u{f09d1} refactor-the-authentication-middleware")],
            30,
        );
        assert_eq!(rows.len(), 1, "{rows:?}");
        assert_eq!(
            rows[0].text,
            "  \u{f09d1} refactor-the-authentication-middleware"
        );
    }

    #[test]
    fn cjk_title_keeps_the_brain_on_its_line() {
        // No spaces to break on, and 2 cells per glyph: the whole title is one
        // over-budget word.
        let rows = wrap_rows(
            &[intent("  \u{f09d1} 認証ミドルウェアをリファクタリングする")],
            40,
        );
        assert_eq!(rows.len(), 1, "{rows:?}");
        assert!(
            rows[0].text.starts_with("  \u{f09d1} 認証"),
            "{:?}",
            rows[0].text
        );
    }

    #[test]
    fn job_line_fallback_marks_the_cut() {
        // No " (" suffix to preserve, so the whole line is trimmed — and the
        // trim has to be visible, like Go's truncateLine.
        let rows = wrap_rows(
            &[intent("  \u{26a1} editingaverylongtokenwithnospaces")],
            20,
        );
        assert_eq!(rows.len(), 1);
        assert!(rows[0].text.ends_with('\u{2026}'), "{:?}", rows[0].text);
        assert!(visible_width(&rows[0].text) <= 18, "{:?}", rows[0].text);
    }

    #[test]
    fn zero_width_passes_rows_through() {
        let src = vec![intent("  \u{f09d1} alpha bravo charlie delta echo")];
        assert_eq!(wrap_rows(&src, 0).len(), 1);
    }

    #[test]
    fn borders_pass_through_untouched() {
        let border = Row {
            kind: crate::state::KIND_BORDER_TOP.to_string(),
            text: " a very long border label that exceeds the width ".to_string(),
            ..Default::default()
        };
        let rows = wrap_rows(std::slice::from_ref(&border), 20);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].text, border.text);
    }
}
