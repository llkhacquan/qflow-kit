use std::collections::HashSet;

use crate::state::Row;

pub fn find_search_matches(rows: &[Row], query: &str) -> HashSet<usize> {
    let mut matches = HashSet::new();
    if query.is_empty() {
        return matches;
    }
    let q = query.to_lowercase();
    for (i, row) in rows.iter().enumerate() {
        if row.text.to_lowercase().contains(&q) {
            matches.insert(i);
        }
    }
    matches
}

pub fn find_selected_row_index(rows: &[Row], pane_id: &str) -> Option<usize> {
    if pane_id.is_empty() {
        return None;
    }
    let mut fallback = None;
    for (i, row) in rows.iter().enumerate() {
        if row.pane_id == pane_id {
            if row.kind == "intent" {
                return Some(i);
            }
            if fallback.is_none() {
                fallback = Some(i);
            }
        }
    }
    fallback
}

pub fn next_search_match(
    rows: &[Row],
    selected_pane_id: &str,
    matches: &HashSet<usize>,
    direction: i32,
) -> Option<String> {
    if matches.is_empty() {
        return None;
    }

    struct Target {
        idx: usize,
        pane_id: String,
    }

    let mut seen_panes = HashSet::new();
    let mut targets: Vec<Target> = Vec::new();
    let mut sorted: Vec<usize> = matches.iter().copied().collect();
    sorted.sort_unstable();

    for &i in &sorted {
        // `matches` may outlive the vector it was computed from by one keystroke.
        let Some(row) = rows.get(i) else { continue };
        let mut pane_id = row.pane_id.clone();
        if pane_id.is_empty() {
            for j in (i + 1)..rows.len() {
                if !rows[j].pane_id.is_empty() {
                    pane_id = rows[j].pane_id.clone();
                    break;
                }
            }
        }
        if !pane_id.is_empty() && seen_panes.insert(pane_id.clone()) {
            targets.push(Target { idx: i, pane_id });
        }
    }

    if targets.is_empty() {
        return None;
    }

    let current_idx = rows
        .iter()
        .position(|r| r.pane_id == selected_pane_id)
        .unwrap_or(0);

    if direction > 0 {
        for t in &targets {
            if t.idx > current_idx {
                return Some(t.pane_id.clone());
            }
        }
        Some(targets[0].pane_id.clone())
    } else {
        for t in targets.iter().rev() {
            if t.idx < current_idx {
                return Some(t.pane_id.clone());
            }
        }
        Some(targets.last().unwrap().pane_id.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::Row;

    fn make_rows() -> Vec<Row> {
        vec![
            Row {
                kind: "session".into(),
                text: "main".into(),
                ..Default::default()
            },
            Row {
                kind: "intent".into(),
                text: "  fixing auth bug".into(),
                pane_id: "%1".into(),
                ..Default::default()
            },
            Row {
                kind: "location".into(),
                text: "  main:dev".into(),
                pane_id: "%1".into(),
                ..Default::default()
            },
            Row {
                kind: "intent".into(),
                text: "  writing tests".into(),
                pane_id: "%2".into(),
                ..Default::default()
            },
            Row {
                kind: "location".into(),
                text: "  main:test".into(),
                pane_id: "%2".into(),
                ..Default::default()
            },
            Row {
                kind: "intent".into(),
                text: "  deploying auth".into(),
                pane_id: "%3".into(),
                ..Default::default()
            },
        ]
    }

    #[test]
    fn search_matches_case_insensitive() {
        let rows = make_rows();
        let m = find_search_matches(&rows, "AUTH");
        assert!(m.contains(&1)); // "fixing auth bug"
        assert!(m.contains(&5)); // "deploying auth"
        assert!(!m.contains(&3));
    }

    #[test]
    fn search_matches_empty_query() {
        let rows = make_rows();
        let m = find_search_matches(&rows, "");
        assert!(m.is_empty());
    }

    #[test]
    fn next_match_wraps_forward() {
        let rows = make_rows();
        let m = find_search_matches(&rows, "auth");
        let next = next_search_match(&rows, "%3", &m, 1);
        assert_eq!(next, Some("%1".into())); // wraps to first match
    }

    #[test]
    fn next_match_wraps_backward() {
        let rows = make_rows();
        let m = find_search_matches(&rows, "auth");
        let prev = next_search_match(&rows, "%1", &m, -1);
        assert_eq!(prev, Some("%3".into())); // wraps to last match
    }

    #[test]
    fn out_of_range_matches_are_skipped() {
        let rows = make_rows();
        let m: HashSet<usize> = [1, 99].into_iter().collect();
        assert_eq!(next_search_match(&rows, "%3", &m, 1), Some("%1".into()));
    }

    #[test]
    fn selected_row_prefers_intent() {
        let rows = make_rows();
        assert_eq!(find_selected_row_index(&rows, "%1"), Some(1));
        assert_eq!(find_selected_row_index(&rows, "%2"), Some(3));
    }
}
