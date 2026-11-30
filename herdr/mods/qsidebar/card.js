import { View, div, image, svg } from "gpui-kit";
import { Popup, v_flex, h_flex } from "gpui-base";
import { SWEEP_LAP_MS, ago, sweepColor, ageShort, contextInfo, detailOf, diskBadge, effortGlyph, ramBadge, usageTip, modelLogo, modelName, shortPath, toolLabel } from "./format.js";

export const MONO = "JetBrains Mono";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const G = {
  idea: "\u{F1345}",
  brain: "\u{F09D1}",
  tool: "\u{F140C}",
  branch: "\u{F062C}",
  ask: "\u{F0625}",
  meter: "\u{F0F85}",
  ram: "\u{F035B}",
  disk: "\u{F02CA}",
};
const EMOJI = { idea: "💡", brain: "🧠", tool: "⚡", branch: "🌿", ask: "?", meter: "◔", ram: "RAM", disk: "💾" };
const EDGE = 16;
const RADIUS = 9;
const BAR_W = 64;

export function palette(t) {
  return {
    title: t.foreground,
    body: t.foreground,
    dim: t.muted,
    faint: t.dim,
    line: t.border,
    green: t.ansi2,
    amber: t.ansi3,
    red: t.ansi1,
    blue: t.ansi4,
    lav: t.accent,
    cyan: t.ansi6,
    chip: t.raised,
  };
}

const tierColor = (p, tier) => ({ red: p.red, yellow: p.amber })[tier] ?? p.green;

// Nerd Font glyph in its own element: the text font has no such glyphs. No Nerd Font => emoji.
export function glyph(info, key, color, w = 14) {
  return div().w(w).flex_none().text_center().text_color(color)
    .when(Boolean(info.iconFont), (el) => el.font_family(info.iconFont))
    .child(info.iconFont ? G[key] : EMOJI[key]);
}

function edgeLine(color, flex = true) {
  const el = div().h(EDGE / 2).mt(EDGE / 2).border_t(1).border_color(color);
  return flex ? el.flex_1().min_w(4) : el.w(6).flex_none();
}

// Top edge in pieces (corner, label, line, label, corner) so labels sit in a real gap in the line.
function topEdge(color, left, right) {
  return h_flex().h(EDGE).items_start().min_w(0)
    .child(div().w(RADIUS).h(EDGE / 2).mt(EDGE / 2).flex_none().border_t(1).border_l(1).rounded_tl(RADIUS).border_color(color))
    .child(div().px(4).h(EDGE).flex_none().max_w(220).flex().items_center().min_w(0).child(left))
    .child(edgeLine(color))
    .when(Boolean(right), (el) => el.child(div().px(4).h(EDGE).flex().items_center().flex_none().child(right)).child(edgeLine(color, false)))
    .child(div().w(RADIUS).h(EDGE / 2).mt(EDGE / 2).flex_none().border_t(1).border_r(1).rounded_tr(RADIUS).border_color(color));
}

function statusLabel(p, info, a, feed) {
  const label = h_flex().gap(4).items_center().text_size(11);
  if (a.status === "working") {
    return label.text_color(p.green).child(div().child((feed?.verb || "working").toLowerCase())).child(div().frames(SPINNER, 90));
  }
  if (a.status === "blocked") {
    return label.text_color(p.red).font_semibold().loop("opacity", { from: 0.45, to: 1, period: 1400 })
      .child(div().child("asking")).child(glyph(info, "ask", p.red, 12));
  }
  if (info.sleep) return label.italic().text_color(p.cyan).truncate().child(div().child(`❄ hibernating: ${info.sleep.cond}`));
  if (feed?.status === "waiting") return label.text_color(p.lav).child(div().child("w")).when(Boolean(info.since), (el) => el.child(div().italic().child(ago(info.now - info.since))));
  if (!info.since) return null;
  return label.italic().text_color(a.status === "done" ? p.lav : p.faint).child(ago(info.now - info.since));
}

function openChip(p, info, n, address) {
  return h_flex().id(`qs-open-${address}`).items_center().gap(2).text_size(11).text_color(p.blue)
    .when(Boolean(info.showBoard), (el) => el.cursor_pointer().hover((s) => s.opacity(0.75))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        info.showBoard();
      }))
    .child(glyph(info, "ask", p.blue, 12)).child(div().child(String(n)));
}

function badge(info, id, color, icon, label, tip) {
  return h_flex().id(id).flex_none().gap(3).items_center().text_size(11).text_color(color)
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .child(glyph(info, icon, color, info.iconFont ? 12 : 24))
    .child(div().child(label));
}

function usageBadges(p, info, a) {
  const ram = ramBadge(info.usage);
  const disk = diskBadge(info.diskKib);
  if (!ram && !disk) return [];
  const idle = (a.status === "idle" || a.status === "done") && info.since ? info.now - info.since : null;
  const tip = usageTip(info.usage, info.diskKib, idle);
  return [
    ...(ram ? [badge(info, `qs-ram-${a.address}`, ram.tier === "crit" ? p.red : p.amber, "ram", ram.text, tip)] : []),
    ...(disk ? [badge(info, `qs-disk-${a.address}`, p.amber, "disk", disk.text, tip)] : []),
  ];
}

function parkedChip(p, n) {
  return div().flex_none().text_size(11).italic().text_color(p.faint).child(`${n} parked`);
}

const DOTS_MAX = 3;

function paneIcon(p, a) {
  const icon = a.program?.icon;
  if (!icon) return div().text_size(9).text_color(p.dim).child((a.program?.name ?? "?").slice(0, 1));
  return a.program.tint ? svg(icon).size(10).flex_none().text_color(p.dim) : image(icon).size(10).flex_none();
}

export const paneLabel = (a) => `${a.pane_name || a.program?.name || a.address}${a.title ? `: ${a.title}` : ""}`;

function paneDots(p, t, info) {
  const panes = info.panes ?? [];
  if (!panes.length) return null;
  const shown = panes.length > DOTS_MAX ? panes.slice(0, DOTS_MAX) : panes;
  const rest = panes.slice(shown.length);
  const focus = (address) => (_e, cx) => {
    cx.stop_propagation();
    info.focusPane(address);
  };
  const dot = (a) => div().id(`qs-pane-${a.address}`).size(16).flex_none().flex().items_center().justify_center()
    .rounded_full().border(1).border_color(a.focused ? p.lav : p.faint).when(a.focused, (el) => el.bg(t.raised))
    .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(paneLabel(a)).on_click(focus(a.address))
    .child(paneIcon(p, a));
  return h_flex().gap(3).items_center().flex_none()
    .children(shown.map(dot))
    .when(rest.length > 0, (el) => el.child(div().id(`qs-pane-more-${shown[0].address}`).flex_none().text_size(10.5).text_color(p.dim)
      .cursor_pointer().hover((s) => s.text_color(p.body)).tooltip(rest.map(paneLabel).join(", ")).on_click(focus(rest[0].address))
      .child(`+${rest.length}`)));
}

function row(...children) {
  return h_flex().h(20).gap(6).items_center().min_w(0).children(children);
}

const text = (s, color) => div().min_w(0).truncate().text_color(color).child(s);

function contextBar(p, ctx) {
  const color = tierColor(p, ctx.tier);
  return h_flex().gap(6).items_center().flex_none()
    .child(div().w(BAR_W).h(5).rounded_full().bg(p.line)
      .child(div().h_full().rounded_full().bg(color).w(Math.max(3, Math.round((BAR_W * Math.min(ctx.percent, 100)) / 100))).transition("width", 400)))
    .child(div().text_size(11).text_color(color).child(`${ctx.percent}%`));
}

function chip(p, mark, label, color) {
  return h_flex().px(6).h(18).gap(5).items_center().rounded(5).bg(p.chip).text_size(11.5)
    .child(mark).child(div().text_color(color).child(label));
}

function rollupRow(p, info, r) {
  const chips = [];
  if (r.asking) chips.push(chip(p, div().text_color(p.red).child("?"), `${r.asking} asking`, p.red));
  if (r.working) chips.push(chip(p, div().text_color(p.amber).frames(SPINNER, 90), `${r.working} working`, p.amber));
  if (r.waiting) chips.push(chip(p, div().text_color(p.lav).child("w"), `${r.waiting} waiting`, p.dim));
  if (r.hibernating) chips.push(chip(p, div().text_color(p.cyan).child("❄"), `${r.hibernating} hibernating`, p.cyan));
  if (r.idle) chips.push(chip(p, div().text_color(p.faint).child("z"), `${r.idle} idle`, p.dim));
  if (r.open) chips.push(chip(p, glyph(info, "ask", p.blue, 12), `${r.open} open`, p.blue));
  return h_flex().pt(3).gap(6).items_center().flex_wrap().children(chips);
}

function bodyRows(p, info, a, feed) {
  const title = feed?.title || info.sleep?.name || a.title || a.program?.name || a.address;
  const tool = a.status === "working" && feed?.tool?.name ? toolLabel(feed.tool) : "";
  const waitingOn = feed?.status === "waiting" ? feed.waitingOn : "";
  const ctx = contextInfo(feed?.context);
  const model = feed?.model ? modelName(feed.model) : "";
  const logo = model ? modelLogo(model) : null;
  const rows = [];
  if (tool) rows.push(row(glyph(info, "tool", p.amber), text(tool, p.body)));
  if (waitingOn) rows.push(row(div().w(14).flex_none().text_center().text_color(p.lav).child("w"), text(waitingOn, p.lav)));
  const lead = tool || waitingOn;
  rows.push(row(glyph(info, "idea", lead ? p.faint : p.body), text(title, lead ? p.dim : p.body).italic()));
  if (info.branch) {
    rows.push(row(glyph(info, "branch", p.green), text(info.branch, p.green).flex_none().max_w(160),
      ...(info.ahead > 0 ? [text(`· ${info.ahead} unpushed`, p.dim).italic()] : [])));
  }
  if (model) {
    rows.push(row(
      div().w(14).flex_none().flex().justify_center().when(Boolean(logo), (el) => el.child(image(`mods/qsidebar/logos/${logo}.png`).w(13).h(13))),
      text(model, p.dim).flex_none(),
      ...(effortGlyph(feed.effort) ? [div().text_color(p.dim).child(effortGlyph(feed.effort))] : []),
      ...(ctx ? [div().w(4), contextBar(p, ctx)] : []),
    ));
  }
  return rows;
}

const DETAIL_W = 300;

function detailCard(t, p, info, d) {
  const tone = { green: p.green, red: p.red, cyan: p.cyan, lav: p.lav, faint: p.dim }[d.state.tone];
  const line = (...kids) => h_flex().gap(6).items_center().min_w(0).children(kids);
  const section = (s) => div().pt(4).text_size(10).text_color(p.faint).child(s.toUpperCase());
  const usage = [d.ram && `RAM ${d.ram}`, d.disk && `disk ${d.disk}`, d.up && `up ${d.up}`].filter(Boolean).join(" · ");
  const work = [
    ...(d.branch || d.folder ? [line(
      ...(d.branch ? [glyph(info, "branch", p.green, 12), text(d.branch, p.green).flex_none().max_w(150)] : []),
      ...(d.ahead ? [text(`${d.ahead} unpushed`, p.amber).flex_none()] : []),
      ...(d.folder ? [text(d.folder, p.dim)] : []),
    )] : []),
    ...(d.tool ? [line(glyph(info, "tool", p.amber, 12), text(d.tool, p.dim))] : []),
    ...(d.open ? [line(glyph(info, "ask", p.blue, 12), text(`${d.open} open${d.firstOpen ? `: ${d.firstOpen}` : ""}`, p.blue))] : []),
  ];
  const logo = d.model ? modelLogo(d.model) : null;
  const cost = [
    ...(d.model || d.ctx ? [line(
      ...(logo ? [image(`mods/qsidebar/logos/${logo}.png`).w(12).h(12).flex_none()] : []),
      ...(d.model ? [text(d.model, p.dim).flex_none()] : []),
      ...(d.effort ? [div().text_color(p.dim).child(d.effort)] : []),
      ...(d.ctx ? [contextBar(p, d.ctx), div().text_size(11).text_color(tierColor(p, d.ctx.tier)).child(d.ctx.text)] : []),
    )] : []),
    ...(usage ? [line(text(usage, p.dim))] : []),
  ];
  return v_flex()
    .w(DETAIL_W).px(10).py(8).gap(3)
    .rounded(RADIUS).border(1).border_color(p.line).bg(t.raised).shadow_lg()
    .font_family(MONO).text_size(11.5).text_color(p.body)
    .child(line(text(d.name, p.title).font_semibold(), div().flex_1(),
      div().flex_none().text_color(tone).child(d.age ? `${d.state.label} ${d.age}` : d.state.label)))
    .when(Boolean(d.waitingOn), (el) => el.child(text(d.waitingOn, p.lav)))
    .when(Boolean(d.title), (el) => el.child(text(d.title, p.body).italic()))
    .when(work.length > 0, (el) => el.child(section("work")).children(work))
    .when(cost.length > 0, (el) => el.child(section("cost")).children(cost));
}

function withDetail(t, a, feed, info, el, fill) {
  return Popup.new(`qs-detail-${a.address}`, el)
    .anchor("top_left")
    .flex().flex_col()
    .map((p) => (fill ? p.flex_1().min_w(0) : p.w_full()))
    .when(Boolean(info.detail), (p) => p.content(detailCard(t, palette(t), info, detailOf(a, feed, info))
      .id(`qs-detail-card-${a.address}`)
      .on_hover((on, cx) => info.detail.hover(on, cx))));
}

const isLit = (info) => Boolean(info.cursor || info.hovered);
const hoverable = (el, info) => (typeof info.onHover === "function" ? el.on_hover((on, cx) => info.onHover(on, cx)) : el);

function frameColor(p, t, a, info) {
  if (isLit(info)) return p.amber;
  if (a.focused) return p.lav;
  if (a.status === "blocked") return p.red;
  return p.faint;
}

function cardFill(p, t, a, info) {
  if (isLit(info)) return t.selected;
  if (a.status === "blocked" && p.red.length === 7) return `${p.red}1a`;
  if (a.focused) return t.raised;
  return null;
}

export class SweepView extends View {
  init(props) {
    this.props = props;
  }

  update(props) {
    this.props = props;
  }

  render() {
    const { text, base } = this.props;
    const chars = [...text];
    const t = (Date.now() % SWEEP_LAP_MS) / SWEEP_LAP_MS;
    return div().flex().overflow_hidden().whitespace_nowrap()
      .children(chars.map((ch, i) => div().flex_none().text_color(sweepColor(i, chars.length, t, base)).child(ch)));
  }
}

export const card = (t, a, feed, info) => withDetail(t, a, feed, info, cardEl(t, a, feed, info), Boolean(info.onSpine));

function cardEl(t, a, feed, info) {
  const p = palette(t);
  const color = frameColor(p, t, a, info);
  const fill = cardFill(p, t, a, info);
  const titleColor = a.status === "working" ? p.green : a.focused ? p.title : p.dim;
  const sweep = (text, base) => (a.status === "working" && info.sweep?.({ text, base: base.slice(0, 7) })) || text;
  const label = info.lead
    ? h_flex().gap(6).items_center().text_size(11.5).font_semibold()
        .child(div().text_color(p.title).truncate().child(sweep(info.lead.group, p.title)))
        .child(div().text_color(p.lav).child("◆ lead"))
    : div().text_size(11).font_semibold().text_color(titleColor).truncate().child(sweep(shortPath(info.cwd, info.home) || a.address, titleColor));
  const status = statusLabel(p, info, a, feed);
  const open = !info.lead && info.open > 0 ? openChip(p, info, info.open, a.address) : null;
  const parked = !info.lead && info.parked > 0 ? parkedChip(p, info.parked) : null;
  const dots = paneDots(p, t, info);
  const usage = [
    ...(info.lead?.ram ? [badge(info, `qs-group-ram-${a.address}`, p.dim, "ram", info.lead.ram.text, info.lead.ram.tip)] : []),
    ...usageBadges(p, info, a),
  ];
  const right = status || open || parked || dots || usage.length ? h_flex().gap(8).items_center().when(Boolean(dots), (el) => el.child(dots)).children(usage).when(Boolean(parked), (el) => el.child(parked)).when(Boolean(open), (el) => el.child(open)).when(Boolean(status), (el) => el.child(status)) : null;

  const body = v_flex()
    .px(10).pt(2).pb(6)
    .border_l(1).border_r(1).border_b(1).rounded_b(RADIUS).border_color(color)
    .when(Boolean(fill), (el) => el.bg(fill))
    .children(bodyRows(p, info, a, feed))
    .when(Boolean(info.lead?.rollup), (el) => el.child(rollupRow(p, info, info.lead.rollup)));

  return v_flex()
    .id(`card-${a.address}`)
    .when(info.onSpine, (el) => el.flex_1().min_w(0))
    .when(!info.onSpine, (el) => el.mt(8))
    .font_family(MONO)
    .text_size(12.5)
    .cursor_pointer()
    .hover((s) => s.opacity(0.92))
    .map((el) => hoverable(el, info))
    .on_click((e) => info.click(e))
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      info.menu(e);
    })
    .relative()
    .child(topEdge(color, label, right))
    .child(body)
    .when(Boolean(info.lead?.fold), (el) => el.child(foldArrow(t, p, info.lead.fold)));
}

function foldArrow(t, p, fold) {
  return div()
    .id("qs-fold-arrow")
    .absolute().left(0).bottom(-8).w(22).h(16)
    .flex().items_center().justify_center()
    .rounded_full().bg(t.raised).border(1).border_color(p.lav)
    .text_size(10).font_semibold().text_color(p.lav)
    .cursor_pointer().hover((s) => s.bg(p.lav).text_color(t.raised))
    .on_click((_e, cx) => {
      cx.stop_propagation();
      fold.click();
    })
    .child(fold.folded ? "▸" : "▾");
}

function pillGlyph(p, a, feed, sleep) {
  if (a.status === "blocked") return div().text_color(p.red).font_semibold().child("?");
  if (a.status === "working") return div().text_color(p.amber).frames(SPINNER, 90);
  if (sleep) return div().text_color(p.cyan).child("❄");
  if (feed?.status === "waiting") return div().text_color(p.lav).child("w");
  return div().text_color(p.faint).child("z");
}

const PILL_H = 26;
const TICK = 12;

export const pill = (t, a, feed, info) => withDetail(t, a, feed, info, pillEl(t, a, feed, info), true);

function pillEl(t, a, feed, info) {
  const p = palette(t);
  const asking = a.status === "blocked";
  const lit = a.focused || asking || a.status === "working";
  const ctx = contextInfo(feed?.context);
  const meter = ctx && ctx.tier !== "green" ? ctx : null;
  const waitingOn = feed?.status === "waiting" ? feed.waitingOn : "";
  const title = info.sleep ? `hibernating: ${info.sleep.cond}` : waitingOn ? `waiting: ${waitingOn}` : feed?.title || a.title || a.program?.name || "";
  const age = info.since ? ageShort(info.now - info.since) : "";
  const on = isLit(info);
  const border = on ? p.amber : a.focused ? p.lav : asking ? p.red : p.faint;
  return h_flex()
    .id(`pill-${a.address}`)
    .flex_1().min_w(0).h(PILL_H).px(10).gap(6).items_center()
    .rounded_full().border(1).border_color(border)
    .when(on, (el) => el.bg(t.selected))
    .when(a.focused && !on, (el) => el.bg(t.raised))
    .when(asking && !a.focused && !on && p.red.length === 7, (el) => el.bg(`${p.red}1a`))
    .font_family(MONO).text_size(12)
    .cursor_pointer()
    .map((el) => hoverable(el, info))
    .on_click((e) => info.click(e))
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      info.menu(e);
    })
    .child(pillGlyph(p, a, feed, info.sleep))
    .child(div().flex_none().max_w(170).truncate().text_color(p.title).child(info.name || a.address))
    .child(div().text_color(p.faint).child("·"))
    .child(glyph(info, "brain", p.faint, 13))
    .child(div().flex_1().min_w(0).truncate().text_color(lit ? p.body : p.dim).child(title))
    .map((el) => {
      const dots = paneDots(p, t, info);
      return dots ? el.child(dots) : el;
    })
    .when(Boolean(info.lead?.ram), (el) => el.child(badge(info, `qs-group-ram-${a.address}`, p.dim, "ram", info.lead.ram.text, info.lead.ram.tip)))
    .children(usageBadges(p, info, a))
    .when(info.open > 0, (el) => el.child(openChip(p, info, info.open, a.address)))
    .when(info.parked > 0, (el) => el.child(parkedChip(p, info.parked)))
    .when(Boolean(meter), (el) => el.child(meterCell(t, p, a, info, meter)))
    .when(Boolean(age), (el) => el.child(div().flex_none().text_size(11).text_color(asking ? p.red : p.dim).child(age)));
}

const METER_W = 48;
const COMPACT_W = 76;

function meterCell(t, p, a, info, meter) {
  const color = tierColor(p, meter.tier);
  const c = info.compact;
  const shown = Boolean(c?.shown);
  return h_flex().id(`qs-meter-${a.address}`).flex_none().h(18).items_center().justify_end().overflow_hidden()
    .w(shown ? COMPACT_W : METER_W).transition("width", { duration: 180, easing: "ease-out" })
    .when(Boolean(c), (el) => el.on_hover((on, cx) => c.hover(on, cx)))
    .child(shown
      ? div().id(`qs-compact-${a.address}`).flex_none().h(18).px(8).flex().items_center().rounded_full()
          .bg(color).text_color(t.raised).text_size(11).font_semibold().whitespace_nowrap()
          .cursor_pointer().hover((s) => s.opacity(0.85)).tooltip("/wt here: hand this session off to a fresh one")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            if (!c.sent) c.click(cx);
          })
          .child(c.sent ? "sent" : "compact")
      : h_flex().flex_none().gap(2).items_center().text_size(11).text_color(color)
          .child(glyph(info, "meter", color, 12)).child(div().child(meter.used)));
}

export function foldPill(t, group, n, r, info) {
  const p = palette(t);
  const seg = (mark, label, color) => h_flex().gap(3).items_center().flex_none().text_size(11.5).text_color(color).child(mark).child(div().child(label));
  return h_flex()
    .id(`fold-${group}`)
    .flex_1().min_w(0).h(PILL_H).px(10).gap(6).items_center()
    .rounded_full().border(1).border_dashed().border_color(p.faint)
    .font_family(MONO).text_size(12)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click(() => info.click())
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      info.menu(e);
    })
    .child(div().text_color(p.faint).child("▸"))
    .child(div().flex_none().font_semibold().text_color(p.title).child(`${n} followers`))
    .child(div().text_color(p.faint).child("·"))
    .when(r.working > 0, (el) => el.child(seg(div().frames(SPINNER, 90), String(r.working), p.amber)))
    .when(r.waiting > 0, (el) => el.child(seg(div().child("w"), String(r.waiting), p.lav)))
    .when(r.hibernating > 0, (el) => el.child(seg(div().child("❄"), String(r.hibernating), p.cyan)))
    .when(r.idle > 0, (el) => el.child(seg(div().child("z"), String(r.idle), p.faint)))
    .when(r.open > 0, (el) => el.child(seg(glyph(info, "ask", p.blue, 12), String(r.open), p.blue)));
}

export function sleepPill(t, group, names, age, open, info, rows = []) {
  const p = palette(t);
  const head = h_flex()
    .id(`sleep-${group}`)
    .min_w(0).h(PILL_H).gap(6).items_center()
    .font_family(MONO).text_size(12)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click(() => info.click())
    .child(div().text_color(p.faint).child(open ? "▾" : "▸"))
    .child(div().flex_none().text_color(p.cyan).child(`❄ ${names.length} hibernating`))
    .child(div().flex_1().min_w(0).truncate().text_color(p.faint).when(!open, (el) => el.child(`· ${names.join(" ")}`)))
    .when(Boolean(age), (el) => el.child(div().flex_none().text_color(p.faint).child(age)));
  if (!open) return head.flex_1().px(10).rounded_full().border(1).border_dashed().border_color(p.faint);
  return v_flex().flex_1().min_w(0).px(4).pb(4).pt(STACK_TOP - 1).gap(4)
    .rounded(RADIUS + 4).border(1).border_dashed().border_color(p.faint)
    .child(head.px(6).rounded_full())
    .children(rows);
}

export function terminalPill(t, a, info) {
  const p = palette(t);
  const icon = a.program?.icon;
  const on = isLit(info);
  const border = on ? p.amber : a.focused ? p.lav : p.faint;
  return h_flex()
    .id(`term-${a.address}`)
    .flex_1().min_w(0).h(PILL_H).px(10).gap(6).items_center()
    .rounded_full().border(1).border_color(border)
    .when(on, (el) => el.bg(t.selected))
    .when(a.focused && !on, (el) => el.bg(t.raised))
    .font_family(MONO).text_size(12)
    .cursor_pointer()
    .map((el) => hoverable(el, info))
    .on_click((e) => info.click(e))
    .when(Boolean(icon), (el) => el.child(a.program.tint ? svg(icon).size(13).flex_none().text_color(p.dim) : image(icon).size(13).flex_none()))
    .child(div().flex_none().max_w(150).truncate().text_color(a.focused ? p.title : p.dim).child(info.name || a.program?.name || a.address))
    .when(Boolean(info.branch), (el) => el.child(glyph(info, "branch", p.green, 13)).child(div().flex_none().max_w(110).truncate().text_color(p.green).child(info.branch)))
    .child(div().flex_1().min_w(0).truncate().text_color(p.faint).child(a.pane_name || a.title || ""));
}

const STACK_TOP = 5;

export function tabStack(t, el, mates, onSpine) {
  return v_flex().px(4).pb(4).rounded(RADIUS + 4).border(1).border_color(palette(t).line)
    .when(onSpine, (s) => s.flex_1().min_w(0).pt(STACK_TOP - 1))
    .when(!onSpine, (s) => s.mt(4))
    .child(el).children(mates);
}

export function spine(t, items) {
  const p = palette(t);
  return v_flex().pl(10).children(items.map(({ el, full, stack }, i) => {
    const last = i === items.length - 1;
    const tick = (stack ? STACK_TOP : 0) + (full ? EDGE / 2 : PILL_H / 2);
    const top = full || stack;
    return h_flex().relative().pt(6).when(top, (r) => r.items_start()).when(!top, (r) => r.items_center())
      .child(div().absolute().left(0).top(0).w(0).border_l(1).border_color(p.faint).when(last, (d) => d.h(6 + tick)).when(!last, (d) => d.bottom(0)))
      .child(div().w(TICK).h(0).flex_none().border_t(1).border_color(p.faint).when(top, (d) => d.mt(tick)))
      .child(el);
  }));
}
