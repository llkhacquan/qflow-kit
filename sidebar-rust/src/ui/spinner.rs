// Spinner glyph sets matching Go's tea_model.go
pub const BRAILLE_FRAMES: &[char] = &[
    '\u{280B}', '\u{2819}', '\u{2839}', '\u{2838}', '\u{283C}', '\u{2834}', '\u{2826}', '\u{2827}',
    '\u{2807}', '\u{280F}',
];

pub fn spinner_frame_inactive(frame: usize) -> char {
    BRAILLE_FRAMES[frame % BRAILLE_FRAMES.len()]
}

// March animation constants matching Go's render_march.go
pub const MARCH_CYCLE_FRAMES: usize = 40;
pub const MARCH_SWEEP_FRAMES: usize = 20;
pub const MARCH_SEGMENT_LEN: usize = 16;

pub fn march_phase(spin_frame: usize) -> Option<usize> {
    let p = spin_frame % MARCH_CYCLE_FRAMES;
    if p < MARCH_SWEEP_FRAMES {
        Some(p)
    } else {
        None
    }
}

pub fn perimeter_total(w: usize, h: usize) -> usize {
    if w < 2 || h < 2 {
        return 0;
    }
    2 * w + 2 * h - 4
}

pub fn perimeter_index(row_off: usize, col: usize, h: usize, w: usize) -> Option<usize> {
    if row_off >= h || col >= w {
        return None;
    }
    if row_off == 0 {
        return Some(col);
    }
    if row_off == h - 1 {
        return Some(w + (h - 2) + (w - 1 - col));
    }
    if col == w - 1 {
        return Some(w + (row_off - 1));
    }
    if col == 0 {
        return Some(2 * w + 2 * h - 4 - row_off);
    }
    None // interior cell
}

// 0.0 = tail (invisible), 1.0 = head (brightest)
pub fn comet_intensity(offset: usize, seg_len: usize) -> f32 {
    if seg_len == 0 || offset >= seg_len {
        return 0.0;
    }
    let t = 1.0 - (offset as f32 / seg_len as f32);
    t * t
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn march_phase_sweep_vs_rest() {
        assert_eq!(march_phase(0), Some(0));
        assert_eq!(march_phase(19), Some(19));
        assert_eq!(march_phase(20), None); // rest portion
        assert_eq!(march_phase(39), None);
        assert_eq!(march_phase(40), Some(0)); // next cycle
    }

    #[test]
    fn perimeter_total_calc() {
        assert_eq!(perimeter_total(25, 6), 58); // 2*25 + 2*6 - 4
        assert_eq!(perimeter_total(10, 3), 22);
    }

    #[test]
    fn perimeter_index_corners() {
        let (w, h) = (10, 5);
        assert_eq!(perimeter_index(0, 0, h, w), Some(0)); // top-left
        assert_eq!(perimeter_index(0, 9, h, w), Some(9)); // top-right
        assert_eq!(perimeter_index(4, 9, h, w), Some(13)); // bottom-right
        assert_eq!(perimeter_index(4, 0, h, w), Some(22)); // bottom-left: 2*10+2*5-4-4=22
        assert_eq!(perimeter_index(2, 5, h, w), None); // interior
    }

    #[test]
    fn spinner_frames_non_empty() {
        assert!(!BRAILLE_FRAMES.is_empty());
        assert_ne!(spinner_frame_inactive(0), ' ');
    }
}
