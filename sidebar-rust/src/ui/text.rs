//! Display-width text helpers.
//!
//! Terminal cells, not chars: a CJK glyph or a wide nerd-font icon occupies two
//! columns, and slicing by `char` count overflows the card border by one cell
//! per wide glyph.

use unicode_width::UnicodeWidthChar;

/// Columns this char occupies. Zero-width (combining marks) and unassigned
/// chars count as 0.
pub fn char_width(c: char) -> usize {
    UnicodeWidthChar::width(c).unwrap_or(0)
}

/// Columns the string occupies.
pub fn visible_width(s: &str) -> usize {
    s.chars().map(char_width).sum()
}

/// Columns the char slice occupies.
pub fn display_width(chars: &[char]) -> usize {
    chars.iter().copied().map(char_width).sum()
}

/// Truncates to at most `max_width` columns, never splitting a wide char in
/// half (a wide char that would straddle the limit is dropped entirely).
pub fn truncate_to_width(s: &str, max_width: usize) -> String {
    let mut result = String::new();
    let mut w = 0;
    for c in s.chars() {
        let cw = char_width(c);
        if w + cw > max_width {
            break;
        }
        result.push(c);
        w += cw;
    }
    result
}

/// Truncates then right-pads with spaces to exactly `target_width` columns.
pub fn pad_or_truncate_to_width(chars: &[char], target_width: usize) -> Vec<char> {
    let mut result = Vec::new();
    let mut w = 0;
    for &c in chars {
        let cw = char_width(c);
        if w + cw > target_width {
            break;
        }
        result.push(c);
        w += cw;
    }
    while w < target_width {
        result.push(' ');
        w += 1;
    }
    result
}

/// Splits at `cols` display columns. A wide char straddling the boundary goes to
/// the tail whole rather than being halved, and the head is blank-padded to
/// exactly `cols` so whatever is drawn after it still lands on the right column.
pub fn split_at_width(s: &str, cols: usize) -> (String, String) {
    let mut head = String::new();
    let mut w = 0;
    for (i, c) in s.char_indices() {
        let cw = char_width(c);
        if w + cw > cols {
            while w < cols {
                head.push(' ');
                w += 1;
            }
            return (head, s[i..].to_string());
        }
        head.push(c);
        w += cw;
    }
    (head, String::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_truncates_by_char() {
        assert_eq!(truncate_to_width("hello", 3), "hel");
        assert_eq!(truncate_to_width("hi", 10), "hi");
    }

    #[test]
    fn wide_chars_count_two_columns() {
        // Three CJK chars = 6 columns; a 4-column budget fits exactly two.
        assert_eq!(visible_width("日本語"), 6);
        assert_eq!(truncate_to_width("日本語", 4), "日本");
    }

    #[test]
    fn wide_char_straddling_limit_is_dropped() {
        // 3 columns can't hold a second 2-column char after the first.
        assert_eq!(truncate_to_width("日本", 3), "日");
        assert_eq!(visible_width(&truncate_to_width("日本", 3)), 2);
    }

    #[test]
    fn pad_reaches_exact_width() {
        let chars: Vec<char> = "日x".chars().collect();
        let out = pad_or_truncate_to_width(&chars, 5);
        assert_eq!(display_width(&out), 5);
        assert_eq!(out.iter().collect::<String>(), "日x  ");
    }

    #[test]
    fn zero_width_chars_do_not_consume_columns() {
        let combining = "e\u{0301}"; // e + combining acute
        assert_eq!(visible_width(combining), 1);
    }

    #[test]
    fn split_at_width_cuts_on_columns() {
        let (head, tail) = split_at_width("ab修复", 4);
        assert_eq!(head, "ab修");
        assert_eq!(tail, "复");
    }

    #[test]
    fn split_at_width_pads_when_a_wide_char_straddles() {
        // Column 3 would land inside "修", so it moves to the tail whole and the
        // head takes a blank instead.
        let (head, tail) = split_at_width("ab修复", 3);
        assert_eq!(head, "ab ");
        assert_eq!(visible_width(&head), 3);
        assert_eq!(tail, "修复");
    }

    #[test]
    fn split_at_width_past_the_end_yields_an_empty_tail() {
        let (head, tail) = split_at_width("ab", 9);
        assert_eq!(head, "ab");
        assert!(tail.is_empty());
    }
}
