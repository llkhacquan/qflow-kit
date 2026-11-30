use std::collections::HashMap;
use std::time::Duration;

use ratatui::buffer::Buffer;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::Line;

use crate::state::{KIND_BORDER_MID, KIND_PILL, Row};
use crate::ui::decorators::{done_ago_label, done_dim_factor, working_label};
use crate::ui::pixel::canvas::Rgb;
use crate::ui::pixel::card::{self, CardState, CardView, HoleText, PixelCfg, Slot};
use crate::ui::pixel::compositor::Compositor;
use crate::ui::pixel::layer::Anim;
use crate::ui::pixel::pet::{self, Species};
use crate::ui::pixel::placeholder;
use crate::ui::pixel::sink::{ImageSink, Uploaded};
use crate::ui::styles::{Theme, lerp_color};
use crate::ui::text::{truncate_to_width, visible_width};

use super::RenderState;
use super::body::rollup_spans;
use super::spine::Gutter;

pub struct PixelCard {
    pub pane: String,
    pub top: usize,
    pub x: u16,
    pub rows: u16,
    pub cols: u16,
    pub fill: Option<Rgb>,
    pub slots: Vec<Slot>,
    pub up: Uploaded,
}

/// The last image each pane showed, kept on screen while its next one renders.
pub struct Shown {
    key: u64,
    rows: u16,
    cols: u16,
    fill: Option<Rgb>,
    slots: Vec<Slot>,
}

pub type ShownCards = HashMap<String, Shown>;

/// Ready cards for one draw; a card missing here is drawn as `Bordered`.
pub struct PixelFrame {
    pub cards: Vec<PixelCard>,
    pub elapsed: Duration,
}

impl PixelFrame {
    pub fn anims(&self) -> impl Iterator<Item = Anim> + '_ {
        self.cards.iter().filter_map(|c| c.up.anim)
    }
}

fn state_of(pid: &str, st: &RenderState) -> CardState {
    if st.is_asking(pid) {
        CardState::NeedsInput
    } else if st.working.contains(pid) || st.agents_only.contains(pid) {
        CardState::Working
    } else if st.waiting.contains(pid) {
        CardState::Waiting
    } else if st.done.contains(pid) {
        CardState::Done
    } else {
        CardState::Idle
    }
}

fn pill_state(pid: &str, st: &RenderState) -> CardState {
    if st.is_asking(pid) {
        CardState::NeedsInput
    } else if st.working.contains(pid) {
        CardState::Working
    } else if st.waiting.contains(pid) {
        CardState::Waiting
    } else {
        CardState::Idle
    }
}

/// Asks the compositor for every card in rows `top..bottom`; rendering ones
/// come back later through its notify.
#[allow(clippy::too_many_arguments)]
pub fn request(
    comp: &mut Compositor,
    shown: &mut ShownCards,
    sink: &mut dyn ImageSink,
    rows: &[Row],
    st: &RenderState,
    cfg: &PixelCfg,
    (top, bottom): (usize, usize),
    cols: u16,
    cell: (u32, u32),
    elapsed: Duration,
    theme: &Theme,
) -> PixelFrame {
    let preset = st.style_params.pet_name();
    let species = Species::for_preset(preset);
    let random = preset == "Random";
    let mut ranges: Vec<(&String, (usize, usize))> =
        st.card_range.iter().map(|(p, r)| (p, *r)).collect();
    ranges.sort_by_key(|(_, r)| r.0);
    let line = Some(crate::ui::pixel::border::LINE);
    let mut cards = Vec::new();
    for (pid, (t, b)) in ranges.iter().copied() {
        let b = if rows.get(b).is_some_and(|r| r.kind == KIND_BORDER_MID) {
            b - 1
        } else {
            b
        };
        if b < top || t >= bottom || b >= rows.len() {
            continue;
        }
        if (t..=b).any(|i| st.search_matches.contains(&i)) {
            continue;
        }
        let active = *pid == st.active_pane_id;
        let x = st.spine.indent_of(pid);
        let cols = cols.saturating_sub(x);
        let pet = if random {
            Some(Species::for_pane(pid))
        } else {
            species
        };
        let badge = st.badge_of(pid);
        let state = state_of(pid, st);
        let age = (state == CardState::Done).then(|| done_notch(pid, st, theme));
        let view = CardView {
            rows: &rows[t..=b],
            state,
            active,
            cursor: *pid == st.cursor_pane_id,
            shadow: !active,
            last: !active && *pid == st.last_active_pane_id,
            pet,
            pet_tint: (pet == Some(Species::Ghost)).then(|| pet::ghost_tint(pid)),
            status_w: match age {
                Some(_) => 0,
                None => status_label_for_pane(pid, st, theme)
                    .map_or(0, |(l, _)| visible_width(&l) as u16),
            },
            open: st.lone_open(pid),
            badge: badge.as_ref().map(|(g, w)| (*g, w.as_str())),
            age: age.as_ref().map(|(text, color)| (text.as_str(), *color)),
            lead_wall: line.filter(|_| st.spine.is_lead(pid)),
            lead_trunk: st.spine.gutter_at(b + 1).is_some(),
            spike: line.and_then(|c| {
                (t..=b)
                    .find(|&r| {
                        matches!(
                            st.spine.gutter_at(r),
                            Some(Gutter::Branch | Gutter::LastBranch)
                        )
                    })
                    .map(|r| ((r - t) as u16, c))
            }),
        };
        let plan = if rows[t].kind == KIND_PILL {
            let since = st
                .status_since
                .get(pid)
                .copied()
                .unwrap_or(rows[t].status_since);
            let age = crate::ui::decorators::elapsed_bucket_string(since, st.now_millis);
            let view = CardView {
                state: pill_state(pid, st),
                ..view
            };
            card::build_pill(&view, &age, cols, cell)
        } else {
            card::build(&view, cols, cell, cfg)
        };
        let Some(plan) = plan else {
            continue;
        };
        let (n, fill, key) = (plan.scene.geom.rows, plan.scene.fill, plan.scene.key());
        if let Some(up) = comp.get(plan.scene, sink) {
            shown.insert(
                pid.clone(),
                Shown {
                    key,
                    rows: n,
                    cols,
                    fill,
                    slots: plan.slots.clone(),
                },
            );
            cards.push(PixelCard {
                pane: pid.clone(),
                top: t,
                x,
                rows: n,
                cols,
                fill,
                slots: plan.slots,
                up,
            });
        } else if let Some(old) = shown.get(pid)
            && (old.rows, old.cols) == (n, cols)
            && let Some(up) = comp.cached(old.key, sink)
        {
            cards.push(PixelCard {
                pane: pid.clone(),
                top: t,
                x,
                rows: n,
                cols,
                fill: old.fill,
                slots: old.slots.clone(),
                up,
            });
        }
    }
    shown.retain(|p, _| st.card_range.contains_key(p));
    PixelFrame { cards, elapsed }
}

fn rgb([r, g, b]: Rgb) -> Color {
    Color::Rgb(r, g, b)
}

/// Must match the image pixels under the hole, or a seam shows.
fn hole_bg(fill: Option<Rgb>) -> Color {
    fill.map_or(Color::Reset, rgb)
}

/// Draws over a finished `Bordered` render: placeholders for image cells,
/// then hole text on the card fill.
pub fn print(
    buf: &mut Buffer,
    area: Rect,
    frame: &PixelFrame,
    (top, bottom): (usize, usize),
    st: &RenderState,
    theme: &Theme,
) {
    let screen = |idx: usize| {
        (top..bottom)
            .contains(&idx)
            .then(|| area.y + (idx - top) as u16)
    };
    for card in &frame.cards {
        let img = placeholder::style(card.up.id_at(frame.elapsed));
        let is_hole = |r: u16, c: u16| {
            card.slots
                .iter()
                .any(|s| s.hole.row == r && s.hole.cols.contains(&c))
        };
        for r in 0..card.rows {
            let Some(y) = screen(card.top + r as usize) else {
                continue;
            };
            for c in 0..card.cols.min(area.width.saturating_sub(card.x)) {
                let cell = &mut buf[(area.x + card.x + c, y)];
                cell.reset();
                if is_hole(r, c) {
                    cell.set_bg(hole_bg(card.fill));
                } else {
                    cell.set_symbol(&placeholder::cell(r, c)).set_style(img);
                }
            }
        }
        let pid = card.pane.as_str();
        for s in &card.slots {
            let Some(y) = screen(card.top + s.hole.row as usize) else {
                continue;
            };
            let w = s.hole.cols.len();
            let x = area.x + card.x + s.hole.cols.start;
            let bg = Style::default().bg(hole_bg(card.fill));
            match &s.text {
                HoleText::Status => {
                    let Some((label, style)) = hole_status(pid, st, theme) else {
                        continue;
                    };
                    let label = truncate_to_width(&label, w.saturating_sub(1));
                    let pad = w.saturating_sub(visible_width(&label) + 1);
                    let style = style.patch(bg).add_modifier(Modifier::ITALIC);
                    buf.set_stringn(x + pad as u16, y, &label, w, style);
                }
                HoleText::Open(n) => {
                    let style = bg.fg(theme.blue);
                    buf.set_stringn(x + 1, y, card::open_label(*n), w.saturating_sub(1), style);
                }
                HoleText::Rollup => {
                    let (spans, _) = rollup_spans(pid, w.saturating_sub(1), st, theme, bg);
                    buf.set_line(x + 1, y, &Line::from(spans), w.saturating_sub(1) as u16);
                }
                HoleText::Text {
                    text,
                    color,
                    italic,
                } => {
                    let bg = if *italic {
                        bg.add_modifier(Modifier::ITALIC)
                    } else {
                        bg
                    };
                    let mut at = x + 1;
                    let mut left = w.saturating_sub(1);
                    for (run, c) in card::hole_runs(text, *color) {
                        let run = truncate_to_width(&run, left);
                        let used = visible_width(&run);
                        buf.set_stringn(at, y, &run, left, bg.fg(rgb(c)));
                        at += used as u16;
                        left -= used;
                    }
                }
            }
        }
    }
}

fn hole_status(pid: &str, st: &RenderState, theme: &Theme) -> Option<(String, Style)> {
    let (label, style) = status_label_for_pane(pid, st, theme)?;
    let rainbow = pid == st.active_pane_id && st.working.contains(pid) && !st.is_asking(pid);
    Some((
        label,
        if rainbow {
            theme.rainbow_style(st.spin_frame)
        } else {
            style
        },
    ))
}

fn status_label_for_pane(pid: &str, st: &RenderState, theme: &Theme) -> Option<(String, Style)> {
    if st.is_asking(pid) {
        return Some(("asking".to_string(), Style::default().fg(theme.peach)));
    }
    if st.working.contains(pid) {
        let spin = st.style_params.spinner_frame(st.spin_frame);
        let verb = st.verbs.get(pid).map(|s| s.as_str()).unwrap_or("");
        let label = working_label(verb, spin).trim().to_string();
        return Some((label, Style::default().fg(st.style_params.working_color())));
    }
    if st.done.contains(pid) {
        let (label, color, factor) = done_label(pid, st, theme);
        let mut style = Style::default().fg(color);
        if factor > 0.8 {
            style = style.add_modifier(Modifier::DIM);
        }
        return Some((label, style));
    }
    None
}

fn done_label(pid: &str, st: &RenderState, theme: &Theme) -> (String, Color, f32) {
    let since = st.status_since.get(pid).copied().unwrap_or(0);
    let label = done_ago_label(since, st.now_millis).trim().to_string();
    let factor = done_dim_factor(since, st.now_millis, st.style_params.done_dim_hours);
    let color = lerp_color(st.style_params.done_color(), theme.dim, factor);
    (label, color, factor)
}

fn done_notch(pid: &str, st: &RenderState, theme: &Theme) -> (String, Rgb) {
    let (label, color, _) = done_label(pid, st, theme);
    let rgb = match color {
        Color::Rgb(r, g, b) => [r, g, b],
        _ => card::DIM,
    };
    (label, rgb)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{
        KIND_BORDER_BOT, KIND_BORDER_TOP, KIND_INTENT, KIND_PREVIEW, StateSnapshot,
    };
    use crate::ui::cards::SidebarWidget;
    use crate::ui::cards::spine::{ROLLUP, TREE};
    use crate::ui::pixel::compositor::DEFAULT_BUDGET;
    use crate::ui::pixel::sink::MemorySink;
    use crate::ui::tuner::{CardMode, StyleParams};
    use ratatui::widgets::Widget;

    const W: u16 = 30;

    fn snap() -> StateSnapshot {
        let row = |kind: &str, text: &str, pane: &str| Row {
            kind: kind.into(),
            text: text.into(),
            pane_id: pane.into(),
            status: if pane.is_empty() { "" } else { "running" }.into(),
            verb: if pane.is_empty() { "" } else { "Flowing" }.into(),
            ..Default::default()
        };
        let mut s = StateSnapshot::default();
        s.state.rows = vec![
            row(KIND_BORDER_TOP, " ~//qflow ", ""),
            row(KIND_INTENT, "  \u{26A1} running cargo test (3s)", "%1"),
            row(KIND_PREVIEW, "  \u{1F33F} master", "%1"),
            row(KIND_BORDER_BOT, "", ""),
            row(KIND_BORDER_TOP, " ~//quack ", ""),
            row(KIND_INTENT, "  idle card", "%2"),
            row(KIND_BORDER_BOT, "", ""),
        ];
        s.state.rows[5].status.clear();
        s.state.rows[5].verb.clear();
        s
    }

    fn ask(
        c: &mut Compositor,
        shown: &mut ShownCards,
        s: &mut MemorySink,
        snap: &StateSnapshot,
        st: &RenderState,
    ) -> PixelFrame {
        c.begin_frame();
        request(
            c,
            shown,
            s,
            &snap.state.rows,
            st,
            &st.style_params.pixel,
            (0, snap.state.rows.len()),
            W,
            (8, 17),
            Duration::ZERO,
            &Theme::new(),
        )
    }

    #[test]
    fn card_keeps_its_last_image_while_the_new_one_renders() {
        let snap = snap();
        let params = StyleParams {
            card_mode: CardMode::Pixel,
            ..StyleParams::default()
        };
        let mut st = RenderState::from_snapshot(&snap, 0, params);
        let mut comp = Compositor::new(DEFAULT_BUDGET, || {});
        let mut shown = ShownCards::new();
        let mut sink = MemorySink::default();
        ask(&mut comp, &mut shown, &mut sink, &snap, &st);
        comp.wait(&mut sink).unwrap();
        let before = ask(&mut comp, &mut shown, &mut sink, &snap, &st);
        assert_eq!(before.cards.len(), 2);

        st.active_pane_id = "%1".into();
        let during = ask(&mut comp, &mut shown, &mut sink, &snap, &st);
        assert_eq!(comp.pending(), 1, "the newly active card renders");
        assert_eq!(during.cards.len(), 2, "no card falls back to text");
        assert_eq!(during.cards[0].up.ids, before.cards[0].up.ids, "old image");
        assert_eq!(during.cards[0].fill, None, "old fill with the old image");

        comp.wait(&mut sink).unwrap();
        let after = ask(&mut comp, &mut shown, &mut sink, &snap, &st);
        assert_ne!(after.cards[0].up.ids, before.cards[0].up.ids, "new image");
    }

    fn frame(snap: &StateSnapshot, st: &RenderState) -> PixelFrame {
        let mut comp = Compositor::new(DEFAULT_BUDGET, || {});
        let mut shown = ShownCards::new();
        let mut sink = MemorySink::default();
        assert!(
            ask(&mut comp, &mut shown, &mut sink, snap, st)
                .cards
                .is_empty(),
            "first ask only queues"
        );
        while comp.pending() > 0 {
            comp.wait(&mut sink).unwrap();
        }
        ask(&mut comp, &mut shown, &mut sink, snap, st)
    }

    #[test]
    fn done_card_draws_its_age_in_the_image_not_a_status_hole() {
        let snap = snap();
        let params = StyleParams {
            card_mode: CardMode::Pixel,
            ..StyleParams::default()
        };
        let mut st = RenderState::from_snapshot(&snap, 0, params);
        let has_status = |px: &PixelFrame, pane: &str| {
            px.cards
                .iter()
                .find(|c| c.pane == pane)
                .unwrap()
                .slots
                .iter()
                .any(|s| s.text == HoleText::Status)
        };
        assert!(
            has_status(&frame(&snap, &st), "%1"),
            "working keeps its status hole"
        );

        st.working.remove("%1");
        st.done.insert("%1".into());
        st.status_since.insert("%1".into(), st.now_millis - 10_000);
        assert!(
            !has_status(&frame(&snap, &st), "%1"),
            "done age moves to the top notch"
        );
        let theme = Theme::new();
        assert_eq!(done_notch("%1", &st, &theme).0, "just now");
        st.now_millis += 120_000;
        assert_eq!(done_notch("%1", &st, &theme).0, "2m ago");
    }

    #[test]
    fn printer_keeps_rows_and_fills_holes() {
        let snap = snap();
        let params = StyleParams {
            card_mode: CardMode::Pixel,
            ..StyleParams::default()
        };
        let mut st = RenderState::from_snapshot(&snap, 0, params);
        assert_eq!(
            frame(&snap, &st).anims().count(),
            1,
            "a working card runs its comet unselected"
        );
        st.active_pane_id = "%1".into();
        let px = frame(&snap, &st);
        assert_eq!(px.cards.len(), 2);
        assert_eq!(px.anims().count(), 1, "selection does not add animations");

        let area = Rect::new(0, 0, W, snap.state.rows.len() as u16);
        let mut buf = Buffer::empty(area);
        SidebarWidget {
            snapshot: &snap,
            theme: &Theme::new(),
            render_state: &st,
            viewport_offset: 0,
            footer_text: "",
            pixel: Some(&px),
        }
        .render(area, &mut buf);

        let working = &px.cards[0];
        let fill = hole_bg(working.fill);
        assert_eq!(
            fill,
            rgb(PixelCfg::default().tint),
            "active card holes match its solid fill"
        );
        assert_eq!(
            hole_bg(px.cards[1].fill),
            Color::Reset,
            "clear card holes use the terminal bg"
        );
        assert!(buf[(5, 2)].symbol().starts_with('\u{10EEEE}'), "image cell");
        let row1: String = (2..W - 1).map(|x| buf[(x, 1)].symbol()).collect();
        assert!(row1.contains("running"), "live intent hole: {row1:?}");
        assert!(row1.contains("flowing"), "status hole: {row1:?}");
        assert_eq!(buf[(1, 1)].bg, fill);
        assert_eq!(buf[(W - 2, 1)].bg, fill);
        assert!(
            buf[(W - 2, 0)].symbol().starts_with('\u{10EEEE}'),
            "frame row stays image"
        );
        for y in 0..area.height {
            assert!(
                buf[(0, y)].symbol().starts_with('\u{10EEEE}'),
                "row {y} is an image row"
            );
        }
    }

    fn group_snap(members: usize) -> StateSnapshot {
        let row = |kind: &str, text: &str, pane: &str| Row {
            kind: kind.into(),
            text: text.into(),
            pane_id: pane.into(),
            ..Default::default()
        };
        let mut s = StateSnapshot::default();
        let mut rows = vec![row(KIND_BORDER_TOP, " ~//group ", "")];
        for m in 0..members {
            let pane = format!("%{}", m + 1);
            rows.push(row(KIND_INTENT, "  member intent", &pane));
            rows.push(row(KIND_PREVIEW, "  \u{1F33F} master", &pane));
            rows.push(row(
                if m + 1 == members {
                    KIND_BORDER_BOT
                } else {
                    KIND_BORDER_MID
                },
                &format!(" ~//member{} ", m + 2),
                "",
            ));
        }
        s.state.rows = rows;
        s
    }

    #[test]
    fn group_members_are_one_pixel_card_each_and_cover_every_row() {
        for members in [2, 3] {
            let snap = group_snap(members);
            let params = StyleParams {
                card_mode: CardMode::Pixel,
                ..StyleParams::default()
            };
            let st = RenderState::from_snapshot(&snap, 0, params);
            let px = frame(&snap, &st);
            assert_eq!(px.cards.len(), members);
            let mut spans: Vec<_> = px
                .cards
                .iter()
                .map(|c| (c.top, c.top + c.rows as usize))
                .collect();
            spans.sort();
            assert_eq!(spans[0].0, 0);
            for w in spans.windows(2) {
                assert_eq!(w[0].1, w[1].0, "no gap, no shared row: {spans:?}");
            }
            assert_eq!(spans.last().unwrap().1, snap.state.rows.len());
        }
    }

    #[test]
    fn grouped_cards_are_filled_so_the_group_reads_as_one_block() {
        let snap = group_snap(3);
        let params = StyleParams {
            card_mode: CardMode::Pixel,
            ..StyleParams::default()
        };
        let mut st = RenderState::from_snapshot(&snap, 0, params);
        st.active_pane_id = "%2".into();
        let px = frame(&snap, &st);
        let cfg = PixelCfg::default();
        let mut fills: Vec<_> = px.cards.iter().map(|c| (c.top, c.fill)).collect();
        fills.sort_by_key(|f| f.0);
        assert_eq!(
            fills.into_iter().map(|f| f.1).collect::<Vec<_>>(),
            [Some(cfg.group_fill), Some(cfg.tint), Some(cfg.group_fill)]
        );
    }

    #[test]
    fn grouped_rows_print_no_text_border_glyphs() {
        let snap = group_snap(3);
        let params = StyleParams {
            card_mode: CardMode::Pixel,
            ..StyleParams::default()
        };
        let st = RenderState::from_snapshot(&snap, 0, params);
        let px = frame(&snap, &st);
        let area = Rect::new(0, 0, W, snap.state.rows.len() as u16);
        let mut buf = Buffer::empty(area);
        SidebarWidget {
            snapshot: &snap,
            theme: &Theme::new(),
            render_state: &st,
            viewport_offset: 0,
            footer_text: "",
            pixel: Some(&px),
        }
        .render(area, &mut buf);
        for y in 0..area.height {
            for x in 0..W {
                let sym = buf[(x, y)].symbol();
                assert!(
                    !sym.chars().any(|c| {
                        "\u{251C}\u{2524}\u{2502}\u{2570}\u{256D}\u{256E}\u{256F}\u{2500}"
                            .contains(c)
                    }),
                    "({x},{y}) {sym:?}"
                );
            }
        }
    }

    fn spine_snap() -> StateSnapshot {
        let row = |kind: &str, text: &str, pane: &str| Row {
            kind: kind.into(),
            text: text.into(),
            pane_id: pane.into(),
            ..Default::default()
        };
        let mut s = StateSnapshot::default();
        for (i, name) in ["lead", "f1", "f2"].iter().enumerate() {
            let pane = format!("%{}", i + 1);
            s.state.rows.extend([
                row(KIND_BORDER_TOP, &format!(" ~//{name} "), ""),
                row(KIND_INTENT, "  member intent", &pane),
                row(KIND_PREVIEW, "  \u{1F33F} master", &pane),
                row(KIND_BORDER_BOT, "", ""),
            ]);
        }
        for (pane, role) in [("%1", "leader"), ("%2", "follower"), ("%3", "follower")] {
            s.state.pane_roles.insert(
                pane.into(),
                crate::state::PaneRole {
                    role: role.into(),
                    group: "g".into(),
                },
            );
        }
        s
    }

    fn draw(snap: &StateSnapshot, st: &RenderState, px: Option<&PixelFrame>, w: u16) -> Buffer {
        let area = Rect::new(0, 0, w, snap.state.rows.len() as u16);
        let mut buf = Buffer::empty(area);
        SidebarWidget {
            snapshot: snap,
            theme: &Theme::new(),
            render_state: st,
            viewport_offset: 0,
            footer_text: "",
            pixel: px,
        }
        .render(area, &mut buf);
        buf
    }

    #[test]
    fn followers_are_indented_under_a_spine() {
        for w in [48u16, 30] {
            let snap = spine_snap();
            let params = StyleParams {
                card_mode: CardMode::Pixel,
                ..StyleParams::default()
            };
            let st = RenderState::from_snapshot(&snap, 0, params);
            let mut comp = Compositor::new(DEFAULT_BUDGET, || {});
            let mut shown = ShownCards::new();
            let mut sink = MemorySink::default();
            let req = |c: &mut Compositor, sh: &mut ShownCards, sk: &mut MemorySink| {
                c.begin_frame();
                request(
                    c,
                    sh,
                    sk,
                    &snap.state.rows,
                    &st,
                    &st.style_params.pixel,
                    (0, snap.state.rows.len()),
                    w,
                    (8, 17),
                    Duration::ZERO,
                    &Theme::new(),
                )
            };
            req(&mut comp, &mut shown, &mut sink);
            while comp.pending() > 0 {
                comp.wait(&mut sink).unwrap();
            }
            let px = req(&mut comp, &mut shown, &mut sink);
            let geo: Vec<_> = px
                .cards
                .iter()
                .map(|c| (c.pane.as_str(), c.x, c.cols))
                .collect();
            assert!(geo.contains(&("%1", 0, w)), "{geo:?}");
            assert!(geo.contains(&("%2", 2, w - 2)), "{geo:?}");
            assert!(geo.contains(&("%3", 2, w - 2)), "{geo:?}");

            let buf = draw(&snap, &st, Some(&px), w);
            let image = |x: u16, y: u16| buf[(x, y)].symbol().starts_with('\u{10EEEE}');
            assert!((0..4).all(|y| image(0, y)), "leader is full width");
            assert_eq!(
                buf[(0, 4)].symbol(),
                "\u{2502}",
                "trunk runs down to the spike"
            );
            assert_eq!(buf[(0, 5)].symbol(), "\u{251C}", "spike at the card middle");
            assert_eq!(buf[(0, 8)].symbol(), "\u{2502}", "trunk is continuous");
            assert_eq!(buf[(0, 9)].symbol(), "\u{2570}", "last follower closes");
            assert_eq!(buf[(0, 10)].symbol(), " ", "no spine below the last spike");
            assert!(
                (4..12).all(|y| !image(1, y) && image(2, y)),
                "follower image starts at x=2"
            );
            assert_eq!(buf[(0, 5)].fg, Color::Rgb(0x5c, 0x62, 0x6b));
        }
    }

    #[test]
    fn bordered_draws_the_same_spine_and_the_lead_badge() {
        let snap = spine_snap();
        let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        let buf = draw(&snap, &st, None, 48);
        let line = |y: u16| (0..48).map(|x| buf[(x, y)].symbol()).collect::<String>();
        assert!(line(0).contains("\u{25C6} lead"), "{:?}", line(0));
        assert!(!line(4).contains("lead "), "lead badge only on the leader");
        assert!(line(4).contains("\u{25C7} follow"), "{:?}", line(4));
        assert!(line(4).starts_with("\u{2502} "), "{:?}", line(4));
        assert!(
            line(5).starts_with("\u{251C}\u{2500}\u{2524}"),
            "{:?}",
            line(5)
        );
        assert!(line(6).starts_with("\u{2502} \u{2502}"), "{:?}", line(6));
        assert!(
            line(9).starts_with("\u{2570}\u{2500}\u{2524}"),
            "{:?}",
            line(9)
        );
        assert!(line(10).starts_with("  \u{2502}"), "{:?}", line(10));
        assert_ne!(buf[(2, 4)].symbol(), " ", "follower border starts at x=2");
    }

    fn rollup_snap() -> StateSnapshot {
        let mut snap = spine_snap();
        let at = snap
            .state
            .rows
            .iter()
            .position(|r| r.kind == KIND_BORDER_BOT)
            .unwrap();
        snap.state.rows.insert(
            at,
            Row {
                kind: crate::state::KIND_ROLLUP.into(),
                pane_id: "%1".into(),
                ..Default::default()
            },
        );
        for (pane, status) in [("%2", "needs-input"), ("%3", "running")] {
            let row = snap
                .state
                .rows
                .iter_mut()
                .find(|r| r.pane_id == pane && r.kind == KIND_INTENT)
                .unwrap();
            row.status = status.into();
            row.asking = status == "needs-input";
        }
        snap.state.rollup.insert(
            "%1".into(),
            crate::state::Rollup {
                followers: 2,
                asking: 1,
                working: 1,
                ..Default::default()
            },
        );
        snap
    }

    #[test]
    fn bordered_rollup_row_shrinks_with_the_width() {
        let snap = rollup_snap();
        let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        let theme = Theme::new();
        let spin = ROLLUP.spinner[0];
        let chip = |g: char| format!("\u{E0B6}{g}\u{E0B4}");
        let want = [
            (
                60u16,
                format!("{} 1 asking  {} 1 working", chip('?'), chip(spin)),
            ),
            (
                40,
                format!("{} 1 asking  {} 1 working", chip('?'), chip(spin)),
            ),
            (30, format!("{}1 {}1", chip('?'), chip(spin))),
        ];
        for (w, text) in want {
            let buf = draw(&snap, &st, None, w);
            let line = (0..w).map(|x| buf[(x, 3)].symbol()).collect::<String>();
            assert!(line.contains(&text), "{w}: {line:?}");
            assert_eq!(line.chars().count(), usize::from(w), "{w}: wall in place");
            let glyph = |g: char| {
                let x = line.chars().position(|c| c == g).unwrap() as u16;
                buf[(x, 3)].fg
            };
            assert_eq!(glyph('?'), theme.red);
            assert_eq!(glyph(spin), theme.yellow);
        }
    }

    fn hidden_view(mode: CardMode) -> (StateSnapshot, RenderState) {
        let mut snap = rollup_snap();
        snap.state
            .follower_views
            .insert("g".into(), "hidden".into());
        let mut input = crate::input::InputState::new();
        input.viewport_width = 60;
        input.tuner_state.params.card_mode = mode;
        input.update_from_snapshot(&snap);
        input.render_view(&snap, 0)
    }

    #[test]
    fn hidden_followers_fold_into_the_badge_and_one_dot_each() {
        let (view, st) = hidden_view(CardMode::Bordered);
        assert!(
            !view
                .state
                .rows
                .iter()
                .any(|r| r.pane_id == "%2" || r.pane_id == "%3"),
            "follower cards are gone"
        );
        let theme = Theme::new();
        let spin = ROLLUP.spinner[0];
        let buf = draw(&view, &st, None, 60);
        let line = |y: u16| (0..60).map(|x| buf[(x, y)].symbol()).collect::<String>();
        assert!(line(0).contains("lead \u{25B8}2"), "{:?}", line(0));
        let dots = line(3);
        assert!(
            dots.contains(&format!("\u{E0B6}?\u{E0B4} \u{E0B6}{spin}\u{E0B4}")),
            "spine order, one capsule each: {dots:?}"
        );
        let cell = |g: char| &buf[(dots.chars().position(|c| c == g).unwrap() as u16, 3)];
        assert_eq!(
            cell('?').fg,
            theme.red,
            "a drawn-out asking follower still reads asking"
        );
        assert_ne!(cell('?').bg, cell(spin).bg, "asking chip is tinted");
        assert_eq!(cell(spin).fg, theme.yellow);
    }

    #[test]
    fn pixel_leader_draws_the_follower_dots() {
        let (view, st) = hidden_view(CardMode::Pixel);
        let mut comp = Compositor::new(DEFAULT_BUDGET, || {});
        let mut shown = ShownCards::new();
        let mut sink = MemorySink::default();
        comp.begin_frame();
        let px = request(
            &mut comp,
            &mut shown,
            &mut sink,
            &view.state.rows,
            &st,
            &st.style_params.pixel,
            (0, view.state.rows.len()),
            60,
            (8, 17),
            Duration::ZERO,
            &Theme::new(),
        );
        let buf = draw(&view, &st, Some(&px), 60);
        let line = (0..60).map(|x| buf[(x, 3)].symbol()).collect::<String>();
        assert!(
            line.contains(&format!("?\u{E0B4} \u{E0B6}{}", ROLLUP.spinner[0])),
            "{line:?}"
        );
        assert!(!line.contains("asking"), "{line:?}");
    }

    #[test]
    fn pixel_rollup_row_is_terminal_text_so_the_spinner_never_rebuilds_the_image() {
        let snap = rollup_snap();
        let w = 60u16;
        let mut st = RenderState::from_snapshot(
            &snap,
            0,
            StyleParams {
                card_mode: CardMode::Pixel,
                ..StyleParams::default()
            },
        );
        let mut comp = Compositor::new(DEFAULT_BUDGET, || {});
        let mut shown = ShownCards::new();
        let mut sink = MemorySink::default();
        let mut req = |st: &RenderState| {
            comp.begin_frame();
            let px = request(
                &mut comp,
                &mut shown,
                &mut sink,
                &snap.state.rows,
                st,
                &st.style_params.pixel,
                (0, snap.state.rows.len()),
                w,
                (8, 17),
                Duration::ZERO,
                &Theme::new(),
            );
            while comp.pending() > 0 {
                comp.wait(&mut sink).unwrap();
            }
            (px, sink.puts)
        };
        req(&st);
        let (px, puts) = req(&st);
        let leader = px.cards.iter().find(|c| c.pane == "%1").unwrap();
        assert!(
            leader
                .slots
                .iter()
                .any(|s| s.text == HoleText::Rollup && s.hole.row == 3)
        );
        let mut seen = Vec::new();
        for frame in 0..2 {
            st.spin_frame = frame;
            let r = st.rollup.get_mut("%1").unwrap();
            r.working = frame + 1;
            r.followers = r.asking + r.working;
            let (px, now) = req(&st);
            assert_eq!(now, puts, "{frame}: counts and spin reuse the image");
            let buf = draw(&snap, &st, Some(&px), w);
            let line = (0..w).map(|x| buf[(x, 3)].symbol()).collect::<String>();
            let spin = ROLLUP.spinner[frame];
            assert!(
                line.contains(&format!("{spin}\u{E0B4} {} working", frame + 1)),
                "{line:?}"
            );
            seen.push(spin);
        }
        assert_ne!(seen[0], seen[1], "spinner moves with the frame");
    }

    #[test]
    fn bordered_leader_wall_and_spike_join_use_the_border_color() {
        let mut snap = spine_snap();
        snap.state.rows.extend([
            Row {
                kind: KIND_BORDER_TOP.into(),
                text: " ~//plain ".into(),
                ..Default::default()
            },
            Row {
                kind: KIND_INTENT.into(),
                text: "  plain".into(),
                pane_id: "%4".into(),
                ..Default::default()
            },
            Row {
                kind: KIND_BORDER_BOT.into(),
                ..Default::default()
            },
        ]);
        let theme = Theme::new();
        for w in [30u16, 50] {
            for (frame, active) in [(0, false), (0, true), (7, true)] {
                let mut st = RenderState::from_snapshot(&snap, frame, StyleParams::default());
                if active {
                    st.active_pane_id = "%1".into();
                }
                let buf = draw(&snap, &st, None, w);
                let at = |x: u16, y: u16| (buf[(x, y)].symbol().to_string(), buf[(x, y)].fg);
                let plain = draw(
                    &snap,
                    &RenderState::from_snapshot(&snap, frame, StyleParams::default()),
                    None,
                    w,
                );
                for y in 1..4 {
                    assert_eq!(
                        at(0, y).1,
                        theme.border_dim.fg.unwrap(),
                        "w{w} active {active} row {y}"
                    );
                    assert_eq!(at(w - 1, y).1, at(0, y).1, "both walls match");
                }
                let weight = if active {
                    st.style_params
                        .border_weight
                        .upgrade_rune('\u{2502}')
                        .to_string()
                } else {
                    plain[(0, 1)].symbol().to_string()
                };
                assert_eq!(at(0, 1).0, weight, "same weight as the other walls");
                let root = if active {
                    st.style_params.border_weight.upgrade_rune(TREE.trunk_root)
                } else {
                    TREE.trunk_root
                };
                assert_eq!(
                    at(0, 3).0,
                    root.to_string(),
                    "trunk grows out of the corner"
                );
                assert_eq!(at(0, 4).0, "\u{2502}", "trunk below the root");
                assert_eq!(at(2, 5).0, "\u{2524}", "follower wall joins the spike");
                assert_eq!(at(2, 5).1, theme.border_dim.fg.unwrap());
                assert_eq!(
                    at(1, 5).1,
                    theme.border_dim.fg.unwrap(),
                    "spike in the border color"
                );
                assert_eq!(at(0, 13).0, "\u{2502}", "plain card wall");
                assert_ne!(at(0, 13).1, theme.lavender);
            }
        }
    }

    #[test]
    fn search_match_keeps_the_text_card() {
        let snap = snap();
        let mut st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        st.search_matches.insert(5);
        let px = frame(&snap, &st);
        assert_eq!(
            px.cards.iter().map(|c| c.pane.as_str()).collect::<Vec<_>>(),
            ["%1"]
        );
    }

    #[test]
    fn active_working_status_cycles_rainbow_others_keep_working_color() {
        let theme = Theme::new();
        let mut st =
            RenderState::from_snapshot(&StateSnapshot::default(), 0, StyleParams::default());
        st.working.insert("%1".into());
        st.working.insert("%2".into());
        st.active_pane_id = "%1".into();
        let working = Style::default().fg(st.style_params.working_color());
        let mut seen = Vec::new();
        for frame in 0..2 {
            st.spin_frame = frame;
            let (_, active) = hole_status("%1", &st, &theme).unwrap();
            let (_, other) = hole_status("%2", &st, &theme).unwrap();
            assert_eq!(active, theme.rainbow_style(frame));
            assert_eq!(other, working);
            seen.push(active);
        }
        assert_ne!(seen[0], seen[1]);
    }

    #[test]
    fn done_and_asked_pixel_pill_draws_the_asking_pill() {
        let pill_ids = |done_asked: bool| {
            let mut snap = rollup_snap();
            snap.state.collapsed_panes = vec!["%2".into(), "%3".into()];
            if done_asked {
                for row in snap.state.rows.iter_mut().filter(|r| r.pane_id == "%2") {
                    row.status = if row.status.is_empty() { "" } else { "done" }.into();
                    row.asked = true;
                    row.asking = !row.status.is_empty();
                }
            }
            let mut input = crate::input::InputState::new();
            input.viewport_width = usize::from(W);
            input.tuner_state.params.card_mode = CardMode::Pixel;
            input.update_from_snapshot(&snap);
            let (view, st) = input.render_view(&snap, 0);
            let px = frame(&view, &st);
            px.cards
                .into_iter()
                .find(|c| c.pane == "%2")
                .unwrap()
                .up
                .ids
        };
        assert_eq!(pill_ids(true), pill_ids(false));
    }

    #[test]
    fn waiting_follower_counts_and_draws_as_waiting() {
        let mut snap = rollup_snap();
        for row in snap.state.rows.iter_mut().filter(|r| r.pane_id == "%3") {
            row.status = "waiting".into();
        }
        let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        assert_eq!(pill_state("%3", &st), CardState::Waiting);
        assert_eq!(state_of("%3", &st), CardState::Waiting);

        for row in snap.state.rows.iter_mut().filter(|r| r.pane_id == "%3") {
            row.asked = true;
            row.asking = true;
        }
        let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        assert_eq!(pill_state("%3", &st), CardState::NeedsInput);
    }

    #[test]
    fn agents_only_pixel_pill_is_idle() {
        let mut snap = rollup_snap();
        for row in snap.state.rows.iter_mut().filter(|r| r.pane_id == "%3") {
            row.status.clear();
            row.agents_only = true;
        }
        let st = RenderState::from_snapshot(&snap, 0, StyleParams::default());
        assert_eq!(pill_state("%3", &st), CardState::Idle);
    }

    #[test]
    fn collapsed_followers_draw_as_pills_on_the_spine() {
        let mut snap = rollup_snap();
        snap.state.collapsed_panes = vec!["%2".into(), "%3".into()];
        let mut input = crate::input::InputState::new();
        input.viewport_width = 40;
        input.update_from_snapshot(&snap);
        let (view, st) = input.render_view(&snap, 0);
        let buf = draw(&view, &st, None, 40);
        let line =
            |y: u16| -> String { (0..40).map(|x| buf[(x, y)].symbol().to_string()).collect() };
        let (cap_l, cap_r) = ("\u{E0B6}", "\u{E0B4}");
        let spin = ROLLUP.spinner[0];
        for (y, branch, glyph) in [
            (5, TREE.cell(Gutter::Branch), '?'),
            (6, TREE.cell(Gutter::LastBranch), spin),
        ] {
            let l = line(y);
            assert!(
                l.starts_with(&format!("{branch}{cap_l} {glyph} member intent")),
                "{l}"
            );
            assert!(l.ends_with(cap_r), "{l}");
        }
        let ask = buf[(TREE.indent + 1, 5)].bg;
        assert_ne!(
            ask,
            buf[(TREE.indent + 1, 6)].bg,
            "asking pill has its own fill"
        );
        assert_eq!(buf[(TREE.indent, 5)].fg, ask, "cap matches the fill");
    }
}
