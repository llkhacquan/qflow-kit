use std::collections::HashMap;

use crate::state::{
    KIND_BORDER_BOT, KIND_BORDER_MID, KIND_BORDER_TOP, KIND_PILL, KIND_PILL_PAD, Row,
};

pub fn compute_card_ranges(rows: &[Row]) -> HashMap<String, (usize, usize)> {
    let mut out = HashMap::new();
    let mut open_top: HashMap<String, usize> = HashMap::new();
    for (i, row) in rows.iter().enumerate() {
        match row.kind.as_str() {
            KIND_BORDER_TOP => {
                let pid = border_row_pane_id(row, i, rows);
                if !pid.is_empty() {
                    open_top.insert(pid.to_string(), i);
                }
            }
            KIND_PILL => {
                let pad = rows.get(i + 1).is_some_and(|r| r.kind == KIND_PILL_PAD);
                out.insert(row.pane_id.clone(), (i, i + usize::from(pad)));
            }
            KIND_BORDER_BOT => {
                let pid = border_row_pane_id(row, i, rows);
                if pid.is_empty() {
                    continue;
                }
                if let Some(top) = open_top.remove(pid) {
                    out.insert(pid.to_string(), (top, i));
                }
            }
            // Grouped same-window cards share this separator: it is the bottom
            // border of the pane above and the top border of the pane below.
            KIND_BORDER_MID => {
                let above = border_row_pane_id(row, i, rows); // backward -> pane above
                if !above.is_empty() {
                    if let Some(top) = open_top.remove(above) {
                        out.insert(above.to_string(), (top, i));
                    }
                }
                let below = pane_id_below(i, rows); // forward -> pane below
                if !below.is_empty() {
                    open_top.insert(below.to_string(), i);
                }
            }
            _ => {}
        }
    }
    out
}

// Forward scan for the pane owning the card below a border_mid separator.
fn pane_id_below(idx: usize, rows: &[Row]) -> &str {
    for r in &rows[idx + 1..] {
        if !r.pane_id.is_empty() {
            return &r.pane_id;
        }
        if r.kind == KIND_BORDER_TOP || r.kind == KIND_BORDER_BOT || r.kind == KIND_BORDER_MID {
            break;
        }
    }
    ""
}

fn border_row_pane_id<'a>(row: &'a Row, idx: usize, rows: &'a [Row]) -> &'a str {
    if !row.pane_id.is_empty() {
        return &row.pane_id;
    }
    // Look at adjacent rows to find the card's pane_id
    match row.kind.as_str() {
        KIND_BORDER_TOP => {
            // Forward: next row with pane_id
            for r in &rows[idx + 1..] {
                if !r.pane_id.is_empty() {
                    return &r.pane_id;
                }
                if r.kind == KIND_BORDER_BOT || r.kind == KIND_BORDER_TOP {
                    break;
                }
            }
        }
        KIND_BORDER_BOT | KIND_BORDER_MID => {
            // Backward: previous row with pane_id
            for r in rows[..idx].iter().rev() {
                if !r.pane_id.is_empty() {
                    return &r.pane_id;
                }
                if r.kind == KIND_BORDER_TOP || r.kind == KIND_BORDER_BOT {
                    break;
                }
            }
        }
        _ => {}
    }
    ""
}

pub fn find_cursor_row_index(rows: &[Row], cursor_pane_id: &str) -> Option<usize> {
    if cursor_pane_id.is_empty() {
        return None;
    }
    let mut fallback = None;
    for (i, r) in rows.iter().enumerate() {
        if r.pane_id != cursor_pane_id {
            continue;
        }
        if r.kind == crate::state::KIND_INTENT {
            return Some(i);
        }
        if fallback.is_none() {
            fallback = Some(i);
        }
    }
    fallback
}

pub fn ensure_cursor_visible(
    offset: &mut usize,
    rows: &[Row],
    cursor_pane_id: &str,
    viewport_height: usize,
    pinned: bool,
    scrolloff: usize,
) {
    if pinned || viewport_height == 0 {
        return;
    }
    let Some(idx) = find_cursor_row_index(rows, cursor_pane_id) else {
        return;
    };
    let margin = scrolloff.min(viewport_height.saturating_sub(1) / 2);
    let top = *offset;
    if idx < top + margin {
        *offset = idx.saturating_sub(margin);
    } else if idx >= top + viewport_height - margin {
        *offset = idx.saturating_sub(viewport_height - 1) + margin;
    }
}
