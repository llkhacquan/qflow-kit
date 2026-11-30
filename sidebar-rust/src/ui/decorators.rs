use crate::ui::text::visible_width;

pub fn elapsed_bucket_string(since: i64, now: i64) -> String {
    if since == 0 {
        return String::new();
    }
    let secs = (now - since) / 1000;
    if secs < 60 {
        return String::new();
    }
    if secs < 3600 {
        format!("{}m", secs / 60)
    } else if secs < 86400 {
        format!("{}h", secs / 3600)
    } else {
        format!("{}d", secs / 86400)
    }
}

pub fn done_ago_label(since: i64, now: i64) -> String {
    if since == 0 {
        return " done ".to_string();
    }
    let dur = elapsed_bucket_string(since, now);
    if !dur.is_empty() {
        return format!(" {dur} ago ");
    }
    " just now ".to_string()
}

pub fn working_label(verb: &str, spin: char) -> String {
    let body = working_verb_token(verb);
    format!(" {body} {spin} ")
}

pub fn spinner_label(spin: char) -> String {
    format!(" {spin} ")
}

/// Shrink a border title (a path) to `max_w` columns by dropping middle
/// segments: ` ~/x/y/z/leaf ` to ` ~/…/z/leaf `. None when even `…/leaf`
/// overflows - caller then sheds label width instead of the title.
pub fn elide_title(text: &str, max_w: usize) -> Option<String> {
    if visible_width(text) <= max_w {
        return Some(text.to_string());
    }
    let core = text.trim();
    let (prefix, path) = match core.strip_prefix("\u{23CE} ") {
        Some(rest) => ("\u{23CE} ", rest),
        None => ("", core),
    };
    let segs: Vec<&str> = path.split('/').collect();
    let n = segs.len();
    let mut candidates: Vec<String> = Vec::new();
    if n > 3 {
        candidates.push(format!("{}/\u{2026}/{}", segs[0], segs[n - 2..].join("/")));
    }
    if n > 2 {
        candidates.push(format!("{}/\u{2026}/{}", segs[0], segs[n - 1]));
    }
    if n > 1 {
        candidates.push(format!("\u{2026}/{}", segs[n - 1]));
    }
    for cand in candidates {
        let padded = format!(" {prefix}{cand} ");
        if visible_width(&padded) <= max_w {
            return Some(padded);
        }
    }
    None
}

fn working_verb_token(verb: &str) -> String {
    if verb.is_empty() {
        return "working".to_string();
    }
    verb.trim_end_matches('\u{2026}')
        .trim_end_matches("...")
        .to_lowercase()
}

// 0.0 = just done, 1.0 = max_hours old
pub fn done_dim_factor(since: i64, now: i64, max_hours: f32) -> f32 {
    if since == 0 {
        return 0.0;
    }
    let elapsed_secs = (now - since) as f32 / 1000.0;
    let max_secs = max_hours * 3600.0;
    (elapsed_secs / max_secs).clamp(0.0, 1.0)
}

// Box-drawing rune maps
pub fn is_border_fill_rune(r: char) -> bool {
    matches!(
        r,
        '\u{2500}'
            | '\u{2502}'
            | '\u{256D}'
            | '\u{256E}'
            | '\u{2570}'
            | '\u{256F}'
            | '\u{251C}'
            | '\u{2524}'
            | '\u{2501}'
            | '\u{2503}'
            | '\u{250F}'
            | '\u{2513}'
            | '\u{2517}'
            | '\u{251B}'
            | '\u{2523}'
            | '\u{252B}'
            | '\u{2550}'
            | '\u{2551}'
            | '\u{2554}'
            | '\u{2557}'
            | '\u{255A}'
            | '\u{255D}'
            | '\u{2560}'
            | '\u{2563}'
    )
}

pub fn thicken_border_rune(r: char) -> char {
    match r {
        '\u{2500}' => '\u{2501}', // - to ━
        '\u{2502}' => '\u{2503}', // │ to ┃
        '\u{256D}' => '\u{250F}', // ╭ to ┏
        '\u{256E}' => '\u{2513}', // ╮ to ┓
        '\u{2570}' => '\u{2517}', // ╰ to ┗
        '\u{256F}' => '\u{251B}', // ╯ to ┛
        '\u{251C}' => '\u{2523}', // ├ to ┣
        '\u{2524}' => '\u{252B}', // ┤ to ┫
        _ => r,
    }
}

pub fn active_border_rune(r: char) -> char {
    match r {
        '\u{2500}' => '\u{2550}', // - to ═
        '\u{2502}' => '\u{2551}', // │ to ║ (not used for active - Go uses double-line set)
        '\u{256D}' => '\u{2554}', // ╭ to ╔
        '\u{256E}' => '\u{2557}', // ╮ to ╗
        '\u{2570}' => '\u{255A}', // ╰ to ╚
        '\u{256F}' => '\u{255D}', // ╯ to ╝
        '\u{251C}' => '\u{2560}', // ├ to ╠
        '\u{2524}' => '\u{2563}', // ┤ to ╣
        _ => r,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn elapsed_bucket_ranges() {
        let now = 1000 * 1000; // 1000 seconds in millis
        assert_eq!(elapsed_bucket_string(0, now), "");
        assert_eq!(elapsed_bucket_string(now, now), ""); // 0s
        assert_eq!(elapsed_bucket_string(now - 30_000, now), ""); // 30s
        assert_eq!(elapsed_bucket_string(now - 120_000, now), "2m"); // 2min
        assert_eq!(elapsed_bucket_string(now - 7200_000, now), "2h"); // 2h
        assert_eq!(elapsed_bucket_string(now - 172800_000, now), "2d"); // 2d
    }

    #[test]
    fn done_ago_label_formats() {
        let now = 1_000_000_000i64; // millis
        assert_eq!(done_ago_label(0, now), " done ");
        assert_eq!(done_ago_label(now - 10_000, now), " just now ");
        assert_eq!(done_ago_label(now - 120_000, now), " 2m ago ");
    }

    #[test]
    fn working_label_format() {
        assert_eq!(
            working_label("Crafting\u{2026}", '\u{28FF}'),
            " crafting \u{28FF} "
        );
        assert_eq!(working_label("", '\u{28FF}'), " working \u{28FF} ");
    }

    #[test]
    fn elide_title_drops_middle_segments() {
        let t = " ~/a/b/qflow/claude/skills/auto-approve ";
        assert_eq!(elide_title(t, 40).unwrap(), t); // fits as-is
        assert_eq!(
            elide_title(t, 30).unwrap(),
            " ~/\u{2026}/skills/auto-approve "
        );
        assert_eq!(elide_title(t, 22).unwrap(), " ~/\u{2026}/auto-approve ");
        assert_eq!(elide_title(t, 16).unwrap(), " \u{2026}/auto-approve ");
        assert_eq!(elide_title(t, 8), None);
    }

    #[test]
    fn elide_title_keeps_enter_mark() {
        let t = " \u{23CE} ~/a/b/c/leaf ";
        assert_eq!(elide_title(t, 14).unwrap(), " \u{23CE} ~/\u{2026}/c/leaf ");
    }

    #[test]
    fn spinner_label_is_bare_glyph() {
        assert_eq!(spinner_label('\u{28FF}'), " \u{28FF} ");
    }

    #[test]
    fn border_rune_maps() {
        assert!(is_border_fill_rune('\u{2500}')); // -
        assert!(!is_border_fill_rune('A'));
        assert_eq!(thicken_border_rune('\u{2500}'), '\u{2501}');
        assert_eq!(active_border_rune('\u{2500}'), '\u{2550}');
        assert_eq!(thicken_border_rune('X'), 'X');
    }
}
