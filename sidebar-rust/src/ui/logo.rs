//! Kitty unicode placeholders: docs/kitty-graphics-in-tmux.md.

use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Logo {
    Claude,
    Zai,
}

const ALL: [Logo; 2] = [Logo::Claude, Logo::Zai];

/// Must stay width 1: two of them hold the logo's 2 columns through truncation.
pub const SLOT: char = '\u{F8FF}';

static ENABLED: AtomicBool = AtomicBool::new(false);

pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
}

pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

impl Logo {
    // ids are global to the terminal; <= 255 => tmux may rewrite the fg color
    fn image_id(self) -> u32 {
        match self {
            Logo::Claude => 0x51_D3_01,
            Logo::Zai => 0x51_D3_02,
        }
    }

    pub fn png(self) -> &'static [u8] {
        match self {
            Logo::Claude => include_bytes!("../../assets/logos/claude.png"),
            Logo::Zai => include_bytes!("../../assets/logos/z-ai.png"),
        }
    }

    /// The 2x1 placeholder text; its fg color must be `fg_rgb()`.
    pub fn placeholder() -> &'static str {
        "\u{10EEEE}\u{0305}\u{0305}\u{10EEEE}\u{0305}\u{030D}"
    }

    pub fn fg_rgb(self) -> (u8, u8, u8) {
        let id = self.image_id();
        ((id >> 16) as u8, (id >> 8) as u8, id as u8)
    }
}

pub fn logo_for_model(name: &str) -> Option<Logo> {
    let first = name.split_whitespace().next()?.to_ascii_lowercase();
    match first.as_str() {
        "opus" | "sonnet" | "haiku" | "fable" | "claude" => Some(Logo::Claude),
        "glm" => Some(Logo::Zai),
        _ => None,
    }
}

pub fn mark_model(text: &str) -> Option<String> {
    let indent = text.len() - text.trim_start().len();
    std::iter::once(indent)
        .chain(text.match_indices(" · ").map(|(i, s)| i + s.len()))
        .find(|&start| logo_for_model(&text[start..]).is_some())
        .map(|start| format!("{}{SLOT}{SLOT} {}", &text[..start], &text[start..]))
}

pub fn model_after_slot(text: &str) -> Option<Logo> {
    let i = text.find(SLOT)?;
    logo_for_model(text[i..].trim_start_matches([SLOT, ' ']))
}

/// Write only while the pane is visible: tmux drops uploads to a hidden pane.
pub fn transmit_all(in_tmux: bool) -> Vec<u8> {
    let mut out = Vec::new();
    for logo in ALL {
        transmit(&mut out, logo.image_id(), logo.png(), (2, 1), in_tmux);
    }
    out
}

pub fn transmit(out: &mut Vec<u8>, id: u32, png: &[u8], (c, r): (u16, u16), in_tmux: bool) {
    let data = base64(png);
    let mut off = 0;
    while off < data.len() {
        let end = (off + 4096).min(data.len());
        let more = u8::from(end < data.len());
        let ctl = if off == 0 {
            format!("a=T,q=2,f=100,i={id},U=1,c={c},r={r},m={more}")
        } else {
            format!("m={more}")
        };
        write_apc(
            out,
            &format!("\x1b_G{ctl};{}\x1b\\", &data[off..end]),
            in_tmux,
        );
        off = end;
    }
}

pub fn delete(out: &mut Vec<u8>, id: u32, in_tmux: bool) {
    write_apc(out, &format!("\x1b_Ga=d,d=I,q=2,i={id}\x1b\\"), in_tmux);
}

fn write_apc(out: &mut Vec<u8>, apc: &str, in_tmux: bool) {
    if in_tmux {
        out.extend_from_slice(b"\x1bPtmux;");
        out.extend_from_slice(apc.replace('\x1b', "\x1b\x1b").as_bytes());
        out.extend_from_slice(b"\x1b\\");
    } else {
        out.extend_from_slice(apc.as_bytes());
    }
}

fn base64(b: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (u32::from(c[0]) << 16)
            | (u32::from(*c.get(1).unwrap_or(&0)) << 8)
            | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= c.len() {
                s.push(T[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                s.push('=');
            }
        }
    }
    s
}

/// Ghostty/kitty only; in tmux the client terminal decides, passthrough on.
pub fn terminal_supported() -> bool {
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    if env("TMUX").is_empty() {
        return env("TERM_PROGRAM") == "ghostty"
            || !env("KITTY_WINDOW_ID").is_empty()
            || env("TERM").contains("ghostty")
            || env("TERM").contains("kitty");
    }
    let Ok(out) = std::process::Command::new("tmux")
        .args([
            "list-clients",
            "-F",
            "#{client_control_mode}\t#{client_termname}\t#{allow-passthrough}",
        ])
        .output()
    else {
        return false;
    };
    any_graphics_client(&String::from_utf8_lossy(&out.stdout))
}

// a bare `display-message -p` answers for the most recently active client,
// which can be the daemon's `tmux -C` client (termname tmux-256color)
fn any_graphics_client(list_clients: &str) -> bool {
    list_clients.lines().any(|line| {
        let mut f = line.split('\t');
        let (Some(control), Some(term), Some(pass)) = (f.next(), f.next(), f.next()) else {
            return false;
        };
        control != "1"
            && (term.contains("ghostty") || term.contains("kitty"))
            && (pass == "on" || pass == "all")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn graphics_client_skips_control_mode() {
        assert!(any_graphics_client(
            "1\ttmux-256color\ton\n0\txterm-ghostty\ton\n"
        ));
        assert!(!any_graphics_client("1\txterm-ghostty\ton\n"));
        assert!(!any_graphics_client("0\txterm-ghostty\toff\n"));
        assert!(!any_graphics_client("0\txterm-256color\ton\n"));
        assert!(!any_graphics_client(""));
    }

    #[test]
    fn maps_model_names() {
        assert_eq!(logo_for_model("Opus 5.5"), Some(Logo::Claude));
        assert_eq!(logo_for_model("Opus 4.8 (1M context)"), Some(Logo::Claude));
        assert_eq!(logo_for_model("GLM 5.3 (1M)"), Some(Logo::Zai));
        assert_eq!(logo_for_model("@cf/qwen/qwen3"), None);
    }

    #[test]
    fn marks_model_after_separator() {
        let got = mark_model("  🟢 150k/1M · Opus 5.5 ● · $1.20").unwrap();
        assert_eq!(
            got,
            format!("  🟢 150k/1M · {SLOT}{SLOT} Opus 5.5 ● · $1.20")
        );
        assert_eq!(model_after_slot(&got), Some(Logo::Claude));
        let got = mark_model("  GLM 5.3 ● · 🟢 40k/1M").unwrap();
        assert_eq!(got, format!("  {SLOT}{SLOT} GLM 5.3 ● · 🟢 40k/1M"));
        assert_eq!(model_after_slot(&got), Some(Logo::Zai));
        assert_eq!(mark_model("  main · 3 files"), None);
    }

    #[test]
    fn placeholder_and_slot_widths() {
        use ratatui::buffer::Buffer;
        use ratatui::layout::Rect;
        use ratatui::text::Line;
        assert_eq!(crate::ui::text::char_width(SLOT), 1);
        let line = Line::from(format!("a{}b", Logo::placeholder()));
        assert_eq!(line.width(), 4);
        let mut buf = Buffer::empty(Rect::new(0, 0, 4, 1));
        buf.set_line(0, 0, &line, 4);
        assert_eq!(buf[(1, 0)].symbol(), "\u{10EEEE}\u{0305}\u{0305}");
        assert_eq!(buf[(2, 0)].symbol(), "\u{10EEEE}\u{0305}\u{030D}");
        assert_eq!(buf[(3, 0)].symbol(), "b");
    }

    #[test]
    fn base64_matches_rfc4648() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn tmux_upload_is_wrapped_and_chunked() {
        let out = String::from_utf8(transmit_all(true)).unwrap();
        assert!(out.starts_with("\x1bPtmux;\x1b\x1b_Ga=T,q=2,f=100,i="));
        assert!(out.contains("\x1b\x1b_Gm=0;"));
    }
}
