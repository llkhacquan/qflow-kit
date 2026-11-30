use std::collections::{BTreeSet, HashMap, HashSet};

use crate::state::{
    KIND_BORDER_BOT, KIND_BORDER_MID, KIND_BORDER_TOP, KIND_INTENT, KIND_PILL, KIND_PILL_PAD,
    PaneRole, ROLE_FOLLOWER, Row,
};

/// Row opening a card. With window grouping on, the daemon merges the border
/// between two same-window cards into one `border_mid`, so that row is both the
/// closing border of the card above and the header of the card below.
pub(super) fn is_card_header(row: &Row) -> bool {
    row.kind == KIND_BORDER_TOP || row.kind == KIND_BORDER_MID
}

/// End (exclusive) of the card opening at `start`. A shared `border_mid` belongs
/// to the next card, a `border_bot` to this one.
fn card_end(rows: &[Row], start: usize) -> usize {
    for (i, row) in rows.iter().enumerate().skip(start + 1) {
        if is_card_header(row) {
            return i;
        }
        if row.kind == KIND_BORDER_BOT {
            return i + 1;
        }
    }
    rows.len()
}

fn filter_hidden_rows<'a>(rows: &[Row], hidden: &HashSet<&'a str>) -> Vec<Row> {
    let mut out = Vec::with_capacity(rows.len());
    let mut i = 0;
    while i < rows.len() {
        if rows[i].kind != KIND_BORDER_TOP {
            if !(rows[i].kind == KIND_SESSION && hidden.contains(rows[i].session.as_str())) {
                out.push(rows[i].clone());
            }
            i += 1;
            continue;
        }
        // Card: scan to closing border, learn session
        let start = i;
        let mut sess = String::new();
        while i < rows.len() {
            if sess.is_empty() && !rows[i].session.is_empty() {
                sess = rows[i].session.clone();
            }
            if rows[i].kind == KIND_BORDER_BOT {
                break;
            }
            i += 1;
        }
        if i >= rows.len() {
            i = rows.len() - 1;
        }
        if !hidden.contains(sess.as_str()) {
            out.extend_from_slice(&rows[start..=i]);
        }
        i += 1;
    }
    out
}

pub(super) fn filter_hidden_rows_pub<'a>(rows: &[Row], hidden: &HashSet<&'a str>) -> Vec<Row> {
    filter_hidden_rows(rows, hidden)
}

pub(super) fn filter_hidden_pane_rows(rows: &[Row], hidden_panes: &BTreeSet<String>) -> Vec<Row> {
    let mut out = Vec::with_capacity(rows.len());
    let mut i = 0;
    // A group must keep exactly one opening border and, if any of it survives,
    // its closing one.
    let mut group_open = false;
    while i < rows.len() {
        if !is_card_header(&rows[i]) {
            out.push(rows[i].clone());
            i += 1;
            continue;
        }
        let start = i;
        let end = card_end(rows, start);
        let card = &rows[start..end];
        let pane_id = first_non_empty(card, |r| &r.pane_id);
        let ends_group = card.last().is_some_and(|r| r.kind == KIND_BORDER_BOT);
        i = end;

        if hidden_panes.contains(&pane_id) {
            if ends_group && group_open {
                out.push(card[card.len() - 1].clone());
                group_open = false;
            }
            continue;
        }
        let mut kept = card.to_vec();
        if !group_open && kept[0].kind == KIND_BORDER_MID {
            kept[0].kind = KIND_BORDER_TOP.to_string();
        }
        out.extend(kept);
        group_open = !ends_group;
    }
    out
}

/// Like `filter_hidden_pane_rows`, but a collapsed card keeps its top border as
/// a one-line header instead of vanishing. The kept border row is tagged with
/// the card's pane id (normal borders carry none) so cursor nav, click
/// hit-testing, and card numbering all still resolve it, and the renderer keys
/// its collapse styling off that same tag.
pub(super) fn filter_collapsed_pane_rows(rows: &[Row], collapsed: &BTreeSet<String>) -> Vec<Row> {
    let mut out = Vec::with_capacity(rows.len());
    let mut i = 0;
    while i < rows.len() {
        if !is_card_header(&rows[i]) {
            out.push(rows[i].clone());
            i += 1;
            continue;
        }
        let start = i;
        let end = card_end(rows, start);
        let card = &rows[start..end];
        let pane_id = first_non_empty(card, |r| &r.pane_id);
        if !collapsed.contains(&pane_id) {
            out.extend_from_slice(card);
            i = end;
            continue;
        }
        // Card status is captured onto the header row we keep. RenderState is
        // built from these filtered rows, so a collapsed card would otherwise
        // lose its status (the INTENT row carrying it gets stripped) and render
        // dimmed instead of asking/working/done.
        let mut top = rows[start].clone();
        top.pane_id = pane_id;
        top.status = first_non_empty(card, |r| &r.status);
        top.verb = first_non_empty(card, |r| &r.verb);
        top.asked = card.iter().any(|r| r.asked);
        top.status_since = card
            .iter()
            .map(|r| r.status_since)
            .find(|s| *s != 0)
            .unwrap_or(0);
        out.push(top);
        // Last card of a window group: its closing border also closes the group,
        // so dropping it would leave the group's box open.
        if rows[start].kind == KIND_BORDER_MID
            && card.last().is_some_and(|r| r.kind == KIND_BORDER_BOT)
        {
            out.push(card[card.len() - 1].clone());
        }
        i = end;
    }
    out
}

pub(crate) fn is_pill(row: &Row) -> bool {
    row.kind == KIND_PILL || row.kind == KIND_PILL_PAD
}

/// Each listed pane's card shrinks to one `pill` row carrying its intent and
/// status, plus a blank `pill_pad` row when `tall`. A follower's pill also
/// carries its tmux window name, the task name `wt new` gave it, and shows its
/// branch's PR line in place of the intent when there is one. A card inside
/// a window group keeps its full form: its borders are shared with the cards
/// around it.
pub(super) fn pill_pane_rows(
    rows: &[Row],
    panes: &BTreeSet<String>,
    roles: &HashMap<String, PaneRole>,
    tall: bool,
) -> Vec<Row> {
    let mut out = Vec::with_capacity(rows.len());
    let mut i = 0;
    while i < rows.len() {
        if !is_card_header(&rows[i]) {
            out.push(rows[i].clone());
            i += 1;
            continue;
        }
        let start = i;
        let end = card_end(rows, start);
        let card = &rows[start..end];
        i = end;
        let pane_id = first_non_empty(card, |r| &r.pane_id);
        let own_box = card[0].kind == KIND_BORDER_TOP
            && card.last().is_some_and(|r| r.kind == KIND_BORDER_BOT);
        if !own_box || !panes.contains(&pane_id) {
            out.extend_from_slice(card);
            continue;
        }
        let follower = roles.get(&pane_id).is_some_and(|r| r.role == ROLE_FOLLOWER);
        let pr = if follower {
            first_non_empty(card, |r| &r.pr).trim().to_string()
        } else {
            String::new()
        };
        let text = if pr.is_empty() {
            card.iter()
                .find(|r| r.kind == KIND_INTENT)
                .map(|r| r.text.trim().to_string())
                .unwrap_or_else(|| card[0].title.trim().to_string())
        } else {
            pr
        };
        let window_name = if follower {
            first_non_empty(card, |r| &r.window_name).trim().to_string()
        } else {
            String::new()
        };
        out.push(Row {
            kind: KIND_PILL.to_string(),
            text,
            window_name,
            pane_id,
            status: first_non_empty(card, |r| &r.status),
            verb: first_non_empty(card, |r| &r.verb),
            asked: card.iter().any(|r| r.asked),
            status_since: card
                .iter()
                .map(|r| r.status_since)
                .find(|s| *s != 0)
                .unwrap_or(0),
            context_used: card
                .iter()
                .map(|r| r.context_used)
                .find(|u| *u != 0)
                .unwrap_or(0),
            context_tier: first_non_empty(card, |r| &r.context_tier),
            open_q: card.iter().map(|r| r.open_q).max().unwrap_or(0),
            ..Default::default()
        });
        if tall {
            out.push(Row {
                kind: KIND_PILL_PAD.to_string(),
                pane_id: out.last().map(|r| r.pane_id.clone()).unwrap_or_default(),
                ..Default::default()
            });
        }
    }
    out
}

fn first_non_empty(card: &[Row], field: impl Fn(&Row) -> &String) -> String {
    card.iter()
        .map(&field)
        .find(|v| !v.is_empty())
        .cloned()
        .unwrap_or_default()
}

/// tmux `-F` field separator. Must match `tmuxFS` in sidebar-go/tmux.go: a pane
/// title is free text and can contain any printable delimiter, 0x1f cannot.
pub(super) const TMUX_FS: &str = "\x1f";

/// Mirrors `sidebarTitles` in sidebar-go/config.go. `select-pane -T` writes
/// `sidebarPaneTitle` ("Sidebar", helpers.go) — the old lowercase variants here
/// matched nothing, so focus_main_pane could land on the sidebar itself.
pub(super) fn is_sidebar_title(title: &str) -> bool {
    matches!(title, "Sidebar" | "tmux-sidebar")
}

pub(super) fn pane_rows_for(rows: &[Row]) -> Vec<&Row> {
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for row in rows {
        if !row.pane_id.is_empty() && seen.insert(&row.pane_id) {
            result.push(row);
        }
    }
    result
}

pub(super) fn find_pane_index(pane_rows: &[&Row], pane_id: &str) -> usize {
    pane_rows
        .iter()
        .position(|r| r.pane_id == pane_id)
        .unwrap_or(0)
}

pub(super) fn resolve_border_pane_id(idx: usize, rows: &[Row]) -> String {
    let row = &rows[idx];
    match row.kind.as_str() {
        // A border_mid carries the label of the card BELOW it (the daemon copies
        // that card's border_top text), so it resolves forward like a top border.
        KIND_BORDER_TOP | KIND_BORDER_MID => {
            for r in &rows[idx + 1..] {
                if !r.pane_id.is_empty() {
                    return r.pane_id.clone();
                }
                if r.kind == KIND_BORDER_BOT || is_card_header(r) {
                    break;
                }
            }
        }
        KIND_BORDER_BOT => {
            for r in rows[..idx].iter().rev() {
                if !r.pane_id.is_empty() {
                    return r.pane_id.clone();
                }
                if is_card_header(r) || r.kind == KIND_BORDER_BOT {
                    break;
                }
            }
        }
        "session" | "spacer" => {
            for r in &rows[idx + 1..] {
                if !r.pane_id.is_empty() {
                    return r.pane_id.clone();
                }
                if r.kind == "border_bot" {
                    break;
                }
            }
        }
        _ => {}
    }
    String::new()
}

pub(crate) fn shared_state_dir() -> std::path::PathBuf {
    if let Ok(d) = std::env::var("TMUX_SIDEBAR_STATE_DIR") {
        return std::path::PathBuf::from(d);
    }
    if let Ok(xdg) = std::env::var("XDG_STATE_HOME") {
        return std::path::PathBuf::from(xdg).join("tmux-sidebar");
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    std::path::PathBuf::from(home)
        .join(".local")
        .join("state")
        .join("tmux-sidebar")
}

pub(super) fn write_shared_cursor_active(cursor: &str, active: &str, active_window: &str) {
    let dir = shared_state_dir();
    let state_path = dir.join("shared-state");
    let lock_path = dir.join("shared-state.lock");

    let lock_file = match std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&lock_path)
    {
        Ok(f) => f,
        Err(_) => return,
    };
    use std::os::unix::io::AsRawFd;
    unsafe { libc::flock(lock_file.as_raw_fd(), libc::LOCK_EX) };

    let data = std::fs::read_to_string(&state_path).unwrap_or_else(|_| "{}".to_string());
    let mut obj: serde_json::Value = serde_json::from_str(&data).unwrap_or(serde_json::json!({}));

    let old_cursor = obj.get("cursor").and_then(|v| v.as_str()).unwrap_or("");
    let old_active = obj.get("active").and_then(|v| v.as_str()).unwrap_or("");
    let old_window = obj
        .get("active_window")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let win_same = active_window.is_empty() || old_window == active_window;
    if old_cursor == cursor && old_active == active && win_same {
        return;
    }
    if active != old_active && !old_active.is_empty() {
        obj["last_active"] = serde_json::json!(old_active);
    }
    obj["cursor"] = serde_json::json!(cursor);
    obj["active"] = serde_json::json!(active);
    if !active_window.is_empty() {
        obj["active_window"] = serde_json::json!(active_window);
    }

    let tmp = state_path.with_extension("tmp");
    let mut wrote = false;
    if let Ok(json) = serde_json::to_string(&obj)
        && std::fs::write(&tmp, &json).is_ok()
    {
        wrote = std::fs::rename(&tmp, &state_path).is_ok();
    }

    // Ring the doorbell outside the flock: Go's sidebarstate.WriteRaw does this on
    // every write, and the daemon's only other cue is its 1s safety tick. Skipping
    // it makes a cursor move look laggy to every other client.
    drop(lock_file);
    if wrote {
        notify_peers();
    }
}

/// Doorbell payload. Must match `sidebarstate.Doorbell` (single zero byte).
const DOORBELL: &[u8] = &[0];

/// Fans a wake-up datagram at every `<pid>.sock` in the shared-state sock dir,
/// skipping our own. Mirrors `sidebarstate.NotifyPeers`.
pub(super) fn notify_peers() {
    let sock_dir = shared_state_dir().join("sock");
    let Ok(entries) = std::fs::read_dir(&sock_dir) else {
        return;
    };
    let Ok(sock) = std::os::unix::net::UnixDatagram::unbound() else {
        return;
    };
    let _ = sock.set_write_timeout(Some(std::time::Duration::from_millis(20)));

    let my_pid = std::process::id();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("sock") {
            continue;
        }
        let Some(Ok(pid)) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::parse::<u32>)
        else {
            continue;
        };
        if pid == my_pid {
            continue;
        }
        if let Err(e) = sock.send_to(DOORBELL, &path) {
            // Only reap when the peer is provably gone. A full receive buffer gives
            // WouldBlock, and unlinking a live listener's socket on that would
            // silently cut it out of the doorbell mesh until it restarts.
            if matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
            ) {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
}

const KIND_SESSION: &str = "session";
