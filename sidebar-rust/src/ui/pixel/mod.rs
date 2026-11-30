pub mod border;
pub mod canvas;
pub mod card;
pub mod compositor;
pub mod context_bar;
pub mod demo;
pub mod dev;
pub mod geom;
pub mod layer;
pub mod pet;
pub mod placeholder;
pub mod player;
pub mod scene;
pub mod sink;

#[cfg(test)]
mod tests {
    use tiny_skia::Pixmap;

    use super::border::{self, STYLES, Solid};
    use super::canvas::{FontRole, Rgb};
    use super::compositor::{Compositor, DEFAULT_BUDGET};
    use super::demo::{self, FILL_ACTIVE, FILL_IDLE};
    use super::geom::Geom;
    use super::layer::{Anim, Text};
    use super::placeholder::image_id;
    use super::scene::{CardScene, Hole};
    use super::sink::{MemorySink, Uploaded};

    const COLS: [u16; 3] = [20, 40, 80];
    const ROWS: [u16; 3] = [3, 7, 12];
    const CELLS: [(u32, u32); 2] = [(8, 17), (16, 34)];

    fn matrix() -> impl Iterator<Item = Geom> {
        COLS.into_iter().flat_map(|cols| {
            ROWS.into_iter()
                .flat_map(move |rows| CELLS.into_iter().map(move |cell| Geom { cols, rows, cell }))
        })
    }

    fn scene(geom: Geom, style: &str) -> CardScene {
        let mut s = demo::scene(
            geom,
            "quack",
            "~/code/quack",
            FILL_ACTIVE,
            border::by_name(style).unwrap(),
        );
        s.holes.push(Hole { row: 0, cols: 2..6 });
        s
    }

    fn px(pm: &Pixmap, x: u32, y: u32) -> [u8; 4] {
        let c = pm.pixel(x, y).unwrap();
        [c.red(), c.green(), c.blue(), c.alpha()]
    }

    fn hole_cell_is_fill(s: &CardScene, pm: &Pixmap, row: u16, col: u16) -> bool {
        let (cw, ch) = s.geom.cell;
        let want = s.fill.map_or([0; 4], |[r, g, b]| [r, g, b, 255]);
        (0..ch).all(|dy| {
            (0..cw).all(|dx| px(pm, u32::from(col) * cw + dx, u32::from(row) * ch + dy) == want)
        })
    }

    fn sample_frames(s: &CardScene) -> Vec<u32> {
        let n = s.frames();
        let mut ks = vec![0, n / 3, 2 * n / 3, n - 1];
        ks.dedup();
        ks
    }

    #[test]
    fn size_matrix_every_style() {
        for geom in matrix() {
            for ((style, _), fill) in STYLES
                .iter()
                .flat_map(|st| [(st, Some(FILL_ACTIVE)), (st, None)])
            {
                let mut s = scene(geom, style);
                s.fill = fill;
                let (w, h) = geom.px();
                for k in sample_frames(&s) {
                    let pm = s.render(k).expect("fonts installed");
                    assert_eq!((pm.width(), pm.height()), (w, h));
                    for hole in &s.holes {
                        for col in hole.cols.clone() {
                            assert!(
                                hole_cell_is_fill(&s, &pm, hole.row, col),
                                "{style} {fill:?} {geom:?} frame {k}: hole cell {},{col} not fill",
                                hole.row
                            );
                        }
                    }
                    let edge = (0..w)
                        .flat_map(|x| [(x, 0), (x, h - 1)])
                        .chain((0..h).flat_map(|y| [(0, y), (w - 1, y)]));
                    for (x, y) in edge {
                        let in_hole = s.is_hole((y / geom.cell.1) as u16, (x / geom.cell.0) as u16);
                        assert!(
                            in_hole || px(&pm, x, y)[3] == 0,
                            "{style} {geom:?} frame {k}: paint at image edge {x},{y}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn text_stops_before_max_x() {
        let geom = Geom {
            cols: 30,
            rows: 3,
            cell: (16, 34),
        };
        let text = Text {
            text: "a long title that will never fit in ten columns".into(),
            role: FontRole::Bold,
            size: 0.62,
            x: 1.0,
            baseline: 1.29,
            max_x: 10.0,
            color: [0xff, 0xff, 0xff],
        };
        let fill: Rgb = FILL_IDLE;
        let s = CardScene::new(geom, Some(fill), vec![Box::new(text)], vec![]);
        let pm = s.render(0).unwrap();
        let (cw, ch) = geom.cell;
        let [r, g, b] = fill;
        for x in 10 * cw..20 * cw {
            for y in ch..2 * ch {
                assert_eq!(px(&pm, x, y), [r, g, b, 255], "text past max_x at {x},{y}");
            }
        }
        let inked = (cw..10 * cw).any(|x| (ch..2 * ch).any(|y| px(&pm, x, y)[0] > 0x80));
        assert!(inked, "text before max_x missing");
    }

    #[test]
    fn resize_changes_key_and_ids() {
        let base = Geom {
            cols: 40,
            rows: 3,
            cell: (16, 34),
        };
        let k = |g: Geom| scene(g, "comet").key();
        assert_eq!(k(base), k(base));
        let resized = [
            Geom { cols: 41, ..base },
            Geom { rows: 4, ..base },
            Geom {
                cell: (8, 17),
                ..base
            },
        ];
        for g in resized {
            assert_ne!(k(base), k(g), "{g:?}");
        }
        let mut a = MemorySink::default();
        let mut b = MemorySink::default();
        ready(&mut comp(DEFAULT_BUDGET), &mut a, || scene(base, "solid"));
        ready(&mut comp(DEFAULT_BUDGET), &mut b, || {
            scene(resized[0], "solid")
        });
        assert!(a.live.is_disjoint(&b.live));
    }

    #[test]
    fn fps_is_timing_only_frames_change_pixels() {
        let geom = Geom {
            cols: 20,
            rows: 3,
            cell: (8, 17),
        };
        let base = scene(geom, "comet");
        let mut faster = scene(geom, "comet");
        faster.anim = faster.anim.map(|a| Anim { fps: 60.0, ..a });
        assert_eq!(base.key(), faster.key());
        let mut fewer = scene(geom, "comet");
        fewer.anim = Some(Anim {
            frames: 12,
            fps: 20.0,
        });
        assert_ne!(base.key(), fewer.key());
        assert_eq!(fewer.render_all().unwrap().len(), 12);
    }

    #[test]
    fn swapping_border_style_swaps_image_not_holes() {
        let geom = Geom {
            cols: 30,
            rows: 3,
            cell: (16, 34),
        };
        let idle = scene(geom, "solid");
        let working = scene(geom, "comet");
        assert_ne!(idle.key(), working.key());
        assert_eq!(idle.holes, working.holes);
        let brighter = demo::scene(
            geom,
            "quack",
            "~/code/quack",
            FILL_ACTIVE,
            Box::new(Solid {
                color: [0xff, 0, 0],
                ..Solid::default()
            }),
        );
        assert_ne!(
            demo::scene(
                geom,
                "quack",
                "~/code/quack",
                FILL_ACTIVE,
                Box::new(Solid::default())
            )
            .key(),
            brighter.key()
        );
    }

    #[test]
    fn memory_sink_gets_one_upload_per_frame() {
        let geom = Geom {
            cols: 20,
            rows: 3,
            cell: (8, 17),
        };
        let mut sink = MemorySink::default();
        let mut c = comp(DEFAULT_BUDGET);
        let comet = ready(&mut c, &mut sink, || scene(geom, "comet"));
        assert_eq!(sink.puts, 48);
        assert_eq!(sink.live.len(), 48, "frame ids collide");
        let solid = ready(&mut c, &mut sink, || scene(geom, "solid"));
        assert_eq!(solid.ids.len(), 1);
        assert_eq!(sink.puts, 49);
        let t = std::time::Duration::from_millis(1234);
        assert_eq!(solid.id_at(t), solid.ids[0]);
        assert_eq!(comet.id_at(t), comet.ids[24]);
        for id in &comet.ids {
            use super::sink::ImageSink;
            sink.evict(*id).unwrap();
        }
        assert_eq!(sink.live.len(), 1);
    }

    fn ready(c: &mut Compositor, sink: &mut MemorySink, mk: impl Fn() -> CardScene) -> Uploaded {
        c.begin_frame();
        c.get(mk(), sink);
        c.wait(sink).unwrap();
        c.get(mk(), sink).expect("rendered")
    }

    fn comp(budget: usize) -> Compositor {
        Compositor::new(budget, || {})
    }

    const SMALL: Geom = Geom {
        cols: 20,
        rows: 3,
        cell: (8, 17),
    };

    #[test]
    fn compositor_renders_off_thread_then_serves_from_cache() {
        let mut c = comp(DEFAULT_BUDGET);
        let mut sink = MemorySink::default();
        c.begin_frame();
        assert!(c.get(scene(SMALL, "comet"), &mut sink).is_none());
        assert!(c.get(scene(SMALL, "comet"), &mut sink).is_none());
        assert_eq!(c.pending(), 1, "same key queued once");
        c.wait(&mut sink).unwrap();
        assert_eq!(sink.puts, 48);
        c.begin_frame();
        let up = c.get(scene(SMALL, "comet"), &mut sink).unwrap();
        assert_eq!(up.ids.len(), 48);
        assert_eq!(sink.puts, 48, "cache hit uploads nothing");
        assert_eq!(up.anim.unwrap().frames, 48);
    }

    #[test]
    fn two_scenes_sharing_a_key_upload_once() {
        let mut c = comp(DEFAULT_BUDGET);
        let mut sink = MemorySink::default();
        c.begin_frame();
        c.get(scene(SMALL, "solid"), &mut sink);
        c.get(scene(SMALL, "solid"), &mut sink);
        c.wait(&mut sink).unwrap();
        c.begin_frame();
        let a = c.get(scene(SMALL, "solid"), &mut sink).unwrap();
        let b = c.get(scene(SMALL, "solid"), &mut sink).unwrap();
        assert_eq!(a, b);
        assert_eq!(sink.puts, 1);
    }

    #[test]
    fn lru_evicts_over_budget_but_never_on_screen() {
        let one = SMALL.px().0 as usize * SMALL.px().1 as usize * 4;
        let mut c = comp(2 * one);
        let mut sink = MemorySink::default();
        let geoms: Vec<Geom> = (0..3)
            .map(|i| Geom {
                cols: 20 + i,
                ..SMALL
            })
            .collect();
        let sizes: Vec<usize> = geoms
            .iter()
            .map(|g| (g.px().0 * g.px().1 * 4) as usize)
            .collect();
        assert!(sizes[0] + sizes[1] > 2 * one, "test needs two to overflow");
        for g in &geoms {
            c.begin_frame();
            c.get(scene(*g, "solid"), &mut sink);
            c.wait(&mut sink).unwrap();
        }
        assert_eq!(sink.puts, 3);
        assert_eq!(sink.evicted.len(), 2, "oldest two evicted");
        assert_eq!(sink.live.len(), 1);
        c.begin_frame();
        assert!(c.get(scene(geoms[2], "solid"), &mut sink).is_some());

        let mut tight = comp(0);
        let mut sink = MemorySink::default();
        tight.begin_frame();
        tight.get(scene(SMALL, "solid"), &mut sink);
        tight.wait(&mut sink).unwrap();
        assert!(sink.evicted.is_empty(), "visible this frame");
        tight.begin_frame();
        tight.end_frame(&mut sink).unwrap();
        assert_eq!(sink.evicted.len(), 1, "evicted once off screen");
    }

    #[test]
    fn resize_uploads_new_ids_and_evicts_old() {
        let mut c = comp(0);
        let mut sink = MemorySink::default();
        c.begin_frame();
        c.get(scene(SMALL, "solid"), &mut sink);
        c.wait(&mut sink).unwrap();
        let old = sink.live.clone();
        let wider = Geom { cols: 40, ..SMALL };
        c.begin_frame();
        c.get(scene(wider, "solid"), &mut sink);
        c.wait(&mut sink).unwrap();
        assert_eq!(sink.evicted, old.into_iter().collect::<Vec<_>>());
        assert_eq!(sink.live.len(), 1);
    }

    #[test]
    fn first_frames_are_put_before_any_full_set() {
        let mut c = comp(DEFAULT_BUDGET);
        let mut sink = MemorySink::default();
        let geoms: Vec<Geom> = (0..3)
            .map(|i| Geom {
                cols: 20 + i,
                ..SMALL
            })
            .collect();
        c.begin_frame();
        let keys: Vec<u64> = geoms
            .iter()
            .map(|g| {
                let s = scene(*g, "comet");
                let k = s.key();
                assert!(c.get(s, &mut sink).is_none());
                k
            })
            .collect();
        let solid = scene(SMALL, "solid");
        let solid_id = image_id(solid.key(), 0);
        assert!(c.get(solid, &mut sink).is_none());
        c.wait(&mut sink).unwrap();
        let mut first: Vec<u32> = keys.iter().map(|k| image_id(*k, 0)).collect();
        first.push(solid_id);
        first.sort_unstable();
        let mut got = sink.order[..4].to_vec();
        got.sort_unstable();
        assert_eq!(
            got, first,
            "frame 0s and the static scene come before any full set"
        );
        assert_eq!(sink.puts, 3 * 48 + 1, "frame 0 is not put twice");
        c.begin_frame();
        let up = c.get(scene(geoms[0], "comet"), &mut sink).unwrap();
        assert_eq!(up.ids.len(), 48);
        assert_eq!(up.anim.unwrap().frames, 48);
    }

    #[test]
    fn invalidate_reputs_cached_frames_without_rerender() {
        let mut c = comp(DEFAULT_BUDGET);
        let mut sink = MemorySink::default();
        c.begin_frame();
        c.get(scene(SMALL, "comet"), &mut sink);
        c.wait(&mut sink).unwrap();
        c.invalidate();
        let mut fresh = MemorySink::default();
        c.begin_frame();
        let still = c.get(scene(SMALL, "comet"), &mut fresh).unwrap();
        assert_eq!(fresh.puts, 1, "frame 0 first");
        assert_eq!(still.ids.len(), 1);
        assert!(still.anim.is_none());
        c.end_frame(&mut fresh).unwrap();
        assert_eq!(fresh.puts, 48, "rest put at end of frame");
        assert_eq!(c.pending(), 0);
        c.begin_frame();
        let up = c.get(scene(SMALL, "comet"), &mut fresh).unwrap();
        assert_eq!(up.ids.len(), 48);
        assert_eq!(fresh.puts, 48, "re-put once");
        assert_eq!(fresh.live.len(), 48);
    }

    #[test]
    fn invalidate_refills_one_scene_per_frame() {
        let mut c = comp(DEFAULT_BUDGET);
        let mut sink = MemorySink::default();
        let geoms: Vec<Geom> = (0..2)
            .map(|i| Geom {
                cols: 20 + i,
                ..SMALL
            })
            .collect();
        c.begin_frame();
        for g in &geoms {
            c.get(scene(*g, "comet"), &mut sink);
        }
        c.wait(&mut sink).unwrap();
        c.invalidate();
        let mut fresh = MemorySink::default();
        let mut frame = |c: &mut Compositor, fresh: &mut MemorySink| {
            c.begin_frame();
            let n: Vec<usize> = geoms
                .iter()
                .map(|g| c.get(scene(*g, "comet"), fresh).unwrap().ids.len())
                .collect();
            c.end_frame(fresh).unwrap();
            n
        };
        assert_eq!(frame(&mut c, &mut fresh), [1, 1]);
        assert_eq!(fresh.puts, 2 + 47);
        let mut n = frame(&mut c, &mut fresh);
        n.sort_unstable();
        assert_eq!(n, [1, 48]);
        assert_eq!(fresh.puts, 2 * 48);
        assert_eq!(frame(&mut c, &mut fresh), [48, 48]);
        assert_eq!(fresh.puts, 2 * 48);
    }

    #[test]
    #[ignore]
    fn bench_frame_cost() {
        let geom = Geom {
            cols: 38,
            rows: 3,
            cell: (16, 34),
        };
        for style in ["solid", "comet"] {
            let s = scene(geom, style);
            let _ = s.render(5);
            let n = 200;
            let t = std::time::Instant::now();
            let mut bytes = 0;
            for _ in 0..n {
                let png = s.render(5).unwrap().encode_png().unwrap();
                let mut out = Vec::new();
                crate::ui::logo::transmit(&mut out, 0x1234, &png, (38, 3), true);
                bytes = out.len();
            }
            eprintln!(
                "{style}: {:?} per frame, {bytes} wire bytes",
                t.elapsed() / n
            );
        }
    }
}
