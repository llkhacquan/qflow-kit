use std::hash::{DefaultHasher, Hash, Hasher};

use ratatui::style::{Color, Style};

// kitty gen/rowcolumn-diacritics.txt, first 80: diacritic i = row/col index i
const MARKS: [char; 80] = [
    '\u{0305}', '\u{030D}', '\u{030E}', '\u{0310}', '\u{0312}', '\u{033D}', '\u{033E}', '\u{033F}',
    '\u{0346}', '\u{034A}', '\u{034B}', '\u{034C}', '\u{0350}', '\u{0351}', '\u{0352}', '\u{0357}',
    '\u{035B}', '\u{0363}', '\u{0364}', '\u{0365}', '\u{0366}', '\u{0367}', '\u{0368}', '\u{0369}',
    '\u{036A}', '\u{036B}', '\u{036C}', '\u{036D}', '\u{036E}', '\u{036F}', '\u{0483}', '\u{0484}',
    '\u{0485}', '\u{0486}', '\u{0487}', '\u{0592}', '\u{0593}', '\u{0594}', '\u{0595}', '\u{0597}',
    '\u{0598}', '\u{0599}', '\u{059C}', '\u{059D}', '\u{059E}', '\u{059F}', '\u{05A0}', '\u{05A1}',
    '\u{05A8}', '\u{05A9}', '\u{05AB}', '\u{05AC}', '\u{05AF}', '\u{05C4}', '\u{0610}', '\u{0611}',
    '\u{0612}', '\u{0613}', '\u{0614}', '\u{0615}', '\u{0616}', '\u{0617}', '\u{0657}', '\u{0658}',
    '\u{0659}', '\u{065A}', '\u{065B}', '\u{065D}', '\u{065E}', '\u{06D6}', '\u{06D7}', '\u{06D8}',
    '\u{06D9}', '\u{06DA}', '\u{06DB}', '\u{06DC}', '\u{06DF}', '\u{06E0}', '\u{06E1}', '\u{06E2}',
];

pub const MAX_CELLS: u16 = MARKS.len() as u16;

/// Every cell carries explicit marks: a hole breaks the terminal's col+1 inference.
pub fn cell(row: u16, col: u16) -> String {
    ['\u{10EEEE}', MARKS[row as usize], MARKS[col as usize]]
        .into_iter()
        .collect()
}

pub fn style(id: u32) -> Style {
    Style::default().fg(Color::Rgb((id >> 16) as u8, (id >> 8) as u8, id as u8))
}

/// Ids are global to the terminal and ride in a 24-bit fg color; <= 255
/// would be read as a palette index, which tmux may rewrite.
pub fn image_id(key: u64, frame: u32) -> u32 {
    let mut h = DefaultHasher::new();
    (key, frame).hash(&mut h);
    0x100 + (h.finish() % (0xFF_FFFF - 0xFF)) as u32
}

pub fn cell_px() -> Option<(u32, u32)> {
    if let Ok(ws) = crossterm::terminal::window_size()
        && ws.width > 0
        && ws.columns > 0
        && ws.rows > 0
    {
        return Some((
            u32::from(ws.width / ws.columns),
            u32::from(ws.height / ws.rows),
        ));
    }
    let out = std::process::Command::new("tmux")
        .args([
            "display-message",
            "-p",
            "#{client_cell_width} #{client_cell_height}",
        ])
        .output()
        .ok()?;
    let s = String::from_utf8_lossy(&out.stdout);
    let (w, h) = s.trim().split_once(' ')?;
    Some((w.parse().ok()?, h.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholder_cell_is_one_column() {
        use ratatui::text::Line;
        assert_eq!(Line::from(cell(MAX_CELLS - 1, MAX_CELLS - 1)).width(), 1);
    }

    #[test]
    fn image_ids_fit_a_truecolor_fg() {
        for k in 0..2000u64 {
            let id = image_id(k.wrapping_mul(0x9E37_79B9_7F4A_7C15), (k % 48) as u32);
            assert!((0x100..=0xFF_FFFF).contains(&id), "{id:#x}");
        }
    }
}
