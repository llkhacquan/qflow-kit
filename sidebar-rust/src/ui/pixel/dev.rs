use std::fs::File;
use std::path::{Path, PathBuf};

use tiny_skia::{Pixmap, PixmapPaint, Transform};

use super::border;
use super::canvas::{Rgb, rgba};
use super::demo::{self, FILL_ACTIVE, FILL_IDLE};
use super::geom::{Edges, Geom};
use super::layer::Anim;
use super::sink::{FileSink, ImageSink, encode};

pub const USAGE: &str = "usage: sidebar-rust render-card --out DIR [--cols 40] [--rows 3] \
[--cell 16x34] [--border comet] [--edges single|first|middle|last] [--fps F] [--frames N] [--title T] [--subtitle S]";

const BACKDROP: Rgb = [0x10, 0x12, 0x15];
const SHEET_COLS: u32 = 4;
const SHEET_GAP: u32 = 6;

#[derive(Debug, PartialEq)]
pub struct Opts {
    pub out: PathBuf,
    pub geom: Geom,
    pub border: String,
    pub edges: Edges,
    pub fps: Option<f32>,
    pub frames: Option<u32>,
    pub title: String,
    pub subtitle: String,
}

pub fn parse(args: &[String]) -> Result<Opts, String> {
    let mut o = Opts {
        out: PathBuf::new(),
        geom: Geom {
            cols: 40,
            rows: demo::ROWS,
            cell: (16, 34),
        },
        border: "comet".into(),
        edges: Edges::Single,
        fps: None,
        frames: None,
        title: "quack".into(),
        subtitle: "~/code/quack".into(),
    };
    let mut it = args.iter();
    while let Some(flag) = it.next() {
        let val = it.next().ok_or(format!("{flag} needs a value"))?;
        let num = |v: &str| {
            v.parse::<u32>()
                .map_err(|_| format!("{flag}: bad number {v}"))
        };
        match flag.as_str() {
            "--out" => o.out = PathBuf::from(val),
            "--cols" => o.geom.cols = num(val)? as u16,
            "--rows" => o.geom.rows = num(val)? as u16,
            "--cell" => {
                let (w, h) = val.split_once('x').ok_or("--cell wants WxH")?;
                o.geom.cell = (num(w)?, num(h)?);
            }
            "--border" => o.border = val.clone(),
            "--edges" => {
                o.edges = Edges::by_name(val)
                    .ok_or(format!("--edges: want single|first|middle|last, got {val}"))?
            }
            "--fps" => o.fps = Some(val.parse().map_err(|_| format!("--fps: bad {val}"))?),
            "--frames" => o.frames = Some(num(val)?),
            "--title" => o.title = val.clone(),
            "--subtitle" => o.subtitle = val.clone(),
            _ => return Err(format!("unknown flag {flag}")),
        }
    }
    if o.out.as_os_str().is_empty() {
        return Err("--out is required".into());
    }
    if o.geom.cols == 0 || o.geom.rows == 0 || o.geom.cell.0 == 0 || o.geom.cell.1 == 0 {
        return Err("--cols, --rows and --cell must be > 0".into());
    }
    Ok(o)
}

pub fn render_card(args: &[String]) -> Result<String, String> {
    let o = parse(args)?;
    let style = border::by_name(&o.border).ok_or_else(|| {
        let names: Vec<_> = border::STYLES.iter().map(|(n, _)| *n).collect();
        format!("unknown border {}, have: {}", o.border, names.join(", "))
    })?;
    let fill = if o.border == "solid" {
        FILL_IDLE
    } else {
        FILL_ACTIVE
    };
    let mut scene = demo::scene_with_edges(o.geom, &o.title, &o.subtitle, fill, style, o.edges);
    let base = scene.anim.unwrap_or(Anim {
        frames: 1,
        fps: 1.0,
    });
    if o.fps.is_some() || o.frames.is_some() || scene.anim.is_some() {
        scene.anim = Some(Anim {
            frames: o.frames.unwrap_or(base.frames).max(1),
            fps: o.fps.unwrap_or(base.fps),
        });
    }
    let frames = scene
        .render_all()
        .ok_or("render failed: fonts missing (Helvetica Neue, Hack Nerd Font)?")?;
    std::fs::create_dir_all(&o.out).map_err(|e| e.to_string())?;
    let mut sink = FileSink {
        dir: o.out.clone(),
        prefix: "frame".into(),
    };
    let cells = (o.geom.cols, o.geom.rows);
    for (k, pm) in frames.iter().enumerate() {
        sink.put(k as u32, cells, &encode(pm).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    }
    let fps = scene.anim.map_or(1.0, |a| a.fps);
    contact_sheet(&frames)
        .save_png(o.out.join("sheet.png"))
        .map_err(|e| e.to_string())?;
    write_gif(&o.out.join("card.gif"), &frames, fps)?;
    let (w, h) = o.geom.px();
    let timing = scene.anim.map_or("static".to_string(), |a| {
        format!("{fps} fps, lap {:.2}s", a.lap().as_secs_f32())
    });
    Ok(format!(
        "{} frames {w}x{h} px, {timing} -> {}",
        frames.len(),
        o.out.display()
    ))
}

fn on_backdrop(src: &Pixmap, into: &mut Pixmap, x: i32, y: i32) {
    into.draw_pixmap(
        x,
        y,
        src.as_ref(),
        &PixmapPaint::default(),
        Transform::identity(),
        None,
    );
}

fn backdrop(w: u32, h: u32) -> Pixmap {
    let mut pm = Pixmap::new(w.max(1), h.max(1)).expect("non-zero size");
    pm.fill(rgba(BACKDROP, 255));
    pm
}

fn contact_sheet(frames: &[Pixmap]) -> Pixmap {
    let (w, h) = (frames[0].width(), frames[0].height());
    let n = frames.len() as u32;
    let cols = n.min(SHEET_COLS);
    let rows = n.div_ceil(cols);
    let mut sheet = backdrop(
        cols * w + (cols + 1) * SHEET_GAP,
        rows * h + (rows + 1) * SHEET_GAP,
    );
    for (i, f) in frames.iter().enumerate() {
        let (c, r) = (i as u32 % cols, i as u32 / cols);
        let x = SHEET_GAP + c * (w + SHEET_GAP);
        let y = SHEET_GAP + r * (h + SHEET_GAP);
        on_backdrop(f, &mut sheet, x as i32, y as i32);
    }
    sheet
}

fn write_gif(path: &Path, frames: &[Pixmap], fps: f32) -> Result<(), String> {
    let (w, h) = (frames[0].width(), frames[0].height());
    let (gw, gh) = (
        u16::try_from(w).map_err(|_| "image too wide for gif")?,
        u16::try_from(h).map_err(|_| "image too tall for gif")?,
    );
    let file = File::create(path).map_err(|e| e.to_string())?;
    let mut enc = gif::Encoder::new(file, gw, gh, &[]).map_err(|e| e.to_string())?;
    enc.set_repeat(gif::Repeat::Infinite)
        .map_err(|e| e.to_string())?;
    // gif delays are centiseconds; browsers clamp anything under 2 to 10
    let delay = (100.0 / fps.max(0.01)).round().clamp(2.0, 65535.0) as u16;
    for f in frames {
        let mut flat = backdrop(w, h);
        on_backdrop(f, &mut flat, 0, 0);
        let mut data = flat.take();
        let mut frame = gif::Frame::from_rgba_speed(gw, gh, &mut data, 10);
        frame.delay = delay;
        enc.write_frame(&frame).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn parses_flags() {
        let o = parse(&args(
            "--out /x --cols 20 --rows 7 --cell 8x17 --border glow --fps 30 --frames 12 --edges middle",
        ))
        .unwrap();
        assert_eq!(o.edges, Edges::Middle);
        assert_eq!(
            o.geom,
            Geom {
                cols: 20,
                rows: 7,
                cell: (8, 17)
            }
        );
        assert_eq!(
            (o.border.as_str(), o.fps, o.frames),
            ("glow", Some(30.0), Some(12))
        );
    }

    #[test]
    fn rejects_bad_input() {
        assert!(parse(&args("--cols 20")).is_err());
        assert!(parse(&args("--out /x --cell 16")).is_err());
        assert!(parse(&args("--out /x --cols 0")).is_err());
        assert!(parse(&args("--out /x --bogus 1")).is_err());
        assert!(parse(&args("--out /x --edges nope")).is_err());
        assert!(render_card(&args("--out /x --border nope")).is_err());
    }

    #[test]
    fn every_group_member_renders_with_every_border_at_custom_size() {
        for edges in Edges::ALL {
            for (name, _) in border::STYLES {
                let dir = std::env::temp_dir().join(format!(
                    "pixel-dev-{}-{}-{name}",
                    std::process::id(),
                    edges.name()
                ));
                let a = format!(
                    "--out {} --cols 14 --rows 4 --cell 8x17 --border {name} --edges {} --frames 3 --fps 7",
                    dir.display(),
                    edges.name()
                );
                let msg = render_card(&args(&a)).unwrap();
                assert!(msg.contains("112x68 px"), "{msg}");
                std::fs::remove_dir_all(&dir).unwrap();
            }
        }
    }

    #[test]
    fn writes_frames_sheet_and_gif() {
        let dir = std::env::temp_dir().join(format!("pixel-dev-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let a = format!(
            "--out {} --cols 20 --rows 3 --cell 8x17 --border comet --frames 6 --fps 10",
            dir.display()
        );
        let msg = render_card(&args(&a)).unwrap();
        assert!(
            msg.starts_with("6 frames 160x51 px, 10 fps, lap 0.60s"),
            "{msg}"
        );
        let pngs = std::fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("frame-"))
            .count();
        assert_eq!(pngs, 6);
        let sheet = Pixmap::load_png(dir.join("sheet.png")).unwrap();
        assert_eq!(
            (sheet.width(), sheet.height()),
            (4 * 160 + 5 * SHEET_GAP, 2 * 51 + 3 * SHEET_GAP)
        );
        let gif = std::fs::read(dir.join("card.gif")).unwrap();
        assert!(gif.starts_with(b"GIF89a"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
