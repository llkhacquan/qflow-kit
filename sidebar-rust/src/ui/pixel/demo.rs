use super::border::{Border, BorderStyle};
use super::canvas::{FontRole, Rgb};
use super::geom::{Edges, Geom, TOP_LINE};
use super::layer::{Divider, Layer, Line, Notch, Run, Text};
use super::scene::{CardScene, Hole};

pub const HOLE_ROW: u16 = 1;
pub const HOLE_COLS: u16 = 10;
pub const ROWS: u16 = 3;

pub const FILL_ACTIVE: Rgb = [0x26, 0x27, 0x1f];
pub const FILL_IDLE: Rgb = [0x1b, 0x1e, 0x23];

/// The last column holds the right border.
pub fn hole(cols: u16) -> Hole {
    let w = HOLE_COLS.min(cols.saturating_sub(2));
    let start = cols.saturating_sub(w + 1);
    Hole {
        row: HOLE_ROW,
        cols: start..start + w,
    }
}

#[cfg(test)]
pub fn scene(
    geom: Geom,
    title: &str,
    subtitle: &str,
    fill: Rgb,
    border: Box<dyn BorderStyle>,
) -> CardScene {
    scene_with_edges(geom, title, subtitle, fill, border, Edges::Single)
}

pub fn scene_with_edges(
    geom: Geom,
    title: &str,
    subtitle: &str,
    fill: Rgb,
    border: Box<dyn BorderStyle>,
    edges: Edges,
) -> CardScene {
    let hole = hole(geom.cols);
    let pad = 0.6 * geom.cell.1 as f32 / geom.cell.0 as f32;
    let max_x = (f32::from(hole.cols.start) - 0.3 * geom.cell.1 as f32 / geom.cell.0 as f32)
        .min(f32::from(geom.cols) - pad);
    let title = Text {
        text: title.to_string(),
        role: FontRole::Bold,
        size: 0.62,
        x: pad,
        baseline: 1.29,
        max_x,
        color: [0xe6, 0xe8, 0xec],
    };
    let subtitle = Text {
        text: subtitle.to_string(),
        role: FontRole::Regular,
        size: 0.5,
        x: pad,
        baseline: 2.34,
        max_x,
        color: [0x8b, 0x91, 0x9a],
    };
    let mut layers: Vec<Box<dyn Layer>> = vec![Box::new(Border {
        style: border,
        edges,
    })];
    if edges.open_top() {
        layers.push(Box::new(Divider {
            notch: Notch {
                title: Line {
                    runs: vec![Run {
                        text: "member".into(),
                        role: FontRole::Bold,
                        color: [0xe6, 0xe8, 0xec],
                    }],
                    size: 0.55,
                    x: 3.0,
                    baseline: 0.7,
                    max_x: f32::from(geom.cols) - 1.0,
                },
                y: TOP_LINE,
                bg: [Some(fill), Some(fill)],
                rainbow: None,
            },
            color: [0x5c, 0x62, 0x6b],
            start: 1.5,
            end: f32::from(geom.cols.saturating_sub(2)),
        }));
    }
    layers.push(Box::new(title));
    layers.push(Box::new(subtitle));
    CardScene::new(geom, Some(fill), layers, vec![hole])
}
