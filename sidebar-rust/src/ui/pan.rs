//! Horizontal panning.
//!
//! Cards are wrapped to `pane width + x_offset` (see `InputState::content_width`)
//! and drawn on a canvas that wide, then the column window starting at the
//! offset is copied onto the screen. Card modes, gradient borders and the pet
//! overlay all write absolute columns, so the pan lives here and no renderer has
//! to know about it.

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::widgets::Widget;

/// Renders `widget` on a `content_width`-wide canvas and copies the window
/// `[x_offset, x_offset + area.width)` into `dst` at `area`. `content_width` is
/// `area.width + x_offset`, which keeps a card's right wall on the right edge at
/// every pan.
pub fn render_panned<W: Widget>(
    dst: &mut Buffer,
    widget: W,
    area: Rect,
    x_offset: usize,
    content_width: usize,
) {
    let canvas_area = Rect::new(0, 0, content_width as u16, area.height);
    let mut canvas = Buffer::empty(canvas_area);
    widget.render(canvas_area, &mut canvas);
    for y in 0..area.height {
        for x in 0..area.width {
            let src_x = x as usize + x_offset;
            if src_x >= content_width {
                break;
            }
            dst[(area.x + x, area.y + y)] = canvas[(src_x as u16, y)].clone();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::text::Line;

    /// Draws one row of `text` at the canvas origin, so the rendered content is
    /// wider than the window the test copies out of it.
    struct TextWidget(&'static str);

    impl Widget for TextWidget {
        fn render(self, area: Rect, buf: &mut Buffer) {
            buf.set_line(area.x, area.y, &Line::raw(self.0), area.width);
        }
    }

    fn row_text(buf: &Buffer, y: u16, width: u16) -> String {
        (0..width).map(|x| buf[(x, y)].symbol()).collect()
    }

    #[test]
    fn pan_copies_the_column_window() {
        let area = Rect::new(0, 0, 4, 1);
        let mut dst = Buffer::empty(area);
        render_panned(&mut dst, TextWidget("abcdefgh"), area, 3, 7);
        assert_eq!(row_text(&dst, 0, 4), "defg");
    }

    /// The window can outrun the canvas only if the caller passes a
    /// content_width smaller than area.width + x_offset; the tail stays blank
    /// instead of panicking.
    #[test]
    fn pan_past_the_canvas_leaves_blanks() {
        let area = Rect::new(0, 0, 4, 1);
        let mut dst = Buffer::empty(area);
        render_panned(&mut dst, TextWidget("abcdefgh"), area, 6, 8);
        assert_eq!(row_text(&dst, 0, 4), "gh  ");
    }

    #[test]
    fn pan_honours_the_target_offset() {
        let area = Rect::new(2, 1, 3, 1);
        let mut dst = Buffer::empty(Rect::new(0, 0, 6, 2));
        render_panned(&mut dst, TextWidget("abcdefgh"), area, 2, 5);
        assert_eq!(row_text(&dst, 1, 6), "  cde ");
    }
}
