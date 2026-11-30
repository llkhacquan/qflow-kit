import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";

const TONE_KEY = { ok: "ansi2", warn: "ansi3", error: "ansi1", info: "ansi4", accent: "accent", muted: "muted" };

const STATE_TONE = {
  complete: "ok", ok: "ok", pass: "ok", success: "ok", approved: "ok", done: "ok",
  in_progress: "warn", running: "warn", working: "warn", waiting: "warn", pending: "muted", idle: "muted", skipped: "muted",
  error: "error", fail: "error", failure: "error", failed: "error", blocked: "error", changes_requested: "error",
  asking: "info", info: "info",
};

const STATE_TIP = {
  ok: "passed", pass: "passed", success: "passed", complete: "done", in_progress: "in progress",
  warn: "running or needs a look", error: "failed", fail: "failed", failure: "failed", changes_requested: "changes requested",
  info: "needs an answer", muted: "not started or skipped", none: "no result yet",
};

const TONE_GLYPH = { ok: "✓", warn: "◐", error: "✕", info: "?", muted: "○" };

const VIEWER_FILE = /\.(?:html?|md|svg|png|jpe?g|gif|webp|pdf|txt|json|csv|log)$/i;

export const list = (v) => (Array.isArray(v) ? v : []);

export const str = (v) => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");

export const stateTip = (state) => (typeof state !== "string" || !state ? "" : Object.hasOwn(STATE_TIP, state) ? STATE_TIP[state] : state.replaceAll("_", " "));

const TIP_DELAY_MS = 500;

const hover = { inner: null, area: null, open: null, task: null, shown: new Set() };

const showTip = (id) => {
  hover.open = id;
  if (id !== null) hover.shown.add(id);
};

export const shownTip = () => hover.open;

// cx.notify redraws only its own view => a leave must redraw the view whose tip moved away
export function hoverTip(id, area, on, cx) {
  const slot = area ? "area" : "inner";
  if (on) hover[slot] = id;
  else if (hover[slot] === id) hover[slot] = null;
  hover.task?.cancel();
  hover.task = null;
  const want = hover.inner ?? hover.area;
  const left = !on && hover.shown.delete(id);
  if (want === hover.open) {
    if (left) cx.notify();
    return;
  }
  if (want === null || hover.open !== null) {
    showTip(want);
    cx.notify();
    return;
  }
  hover.task = cx.timer.after(TIP_DELAY_MS, (cx) => {
    hover.task = null;
    showTip(hover.inner ?? hover.area);
    cx.notify();
  });
}

export function dropTip(id, cx) {
  if (hover.inner === id) hover.inner = null;
  if (hover.area === id) hover.area = null;
  hover.task?.cancel();
  hover.task = null;
  if (hover.open !== id) return;
  showTip(null);
  hover.shown.delete(id);
  cx.notify();
}

const tipCard = (t, text, icon) => h_flex().mt(6).max_w(320).gap(6).items_center().px(8).py(4).rounded(6).border_1()
  .border_color(t.border).bg(t.background).text_size(11).text_color(t.foreground)
  .when(Boolean(icon), (el) => el.child(svg(icon).size(12).flex_none().text_color(t.dim)))
  .child(div().min_w(0).child(text));

export function tip(t, el, id, text, { area = false, icon = "", fit = (p) => p.flex_none() } = {}) {
  if (!id) return el;
  if (!text) return el.id(id);
  return Popup.new(`${id}-tip`, el.id(id).on_hover((on, cx) => hoverTip(id, area, on, cx)).on_mouse_down("left", (_e, cx) => dropTip(id, cx))).anchor("top_center")
    .map(fit)
    .when(hover.open === id, (p) => p.content(tipCard(t, text, icon)));
}

export const toneOf = (state) => (typeof state === "string" && Object.hasOwn(STATE_TONE, state) ? STATE_TONE[state] : typeof state === "string" && Object.hasOwn(TONE_KEY, state) ? state : null);

export const color = (t, tone, fallback) => (Object.hasOwn(TONE_KEY, tone ?? "") ? t[TONE_KEY[tone]] : null) ?? fallback;

export function fraction(value, max) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (typeof max !== "number" || !Number.isFinite(max) || max <= 0) return Math.min(Math.max(value, 0), 100) / 100;
  return Math.min(Math.max(value, 0), max) / max;
}

export function ageLabel(at, now) {
  const ms = typeof at === "number" ? at : Date.parse(at ?? "");
  if (!Number.isFinite(ms)) return "";
  const m = Math.floor(Math.max(now - ms, 0) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h${m % 60 ? `${m % 60}m` : ""}` : `${Math.floor(h / 24)}d`;
}

// `open` runs .command, .app and scripts => a non-URL target must be a viewer type
export const openable = (target) => typeof target === "string" && (/^https?:\/\/\S+$/i.test(target) || VIEWER_FILE.test(target));

export const chip = (t, text, tone) => h_flex().flex_none().px(6).h(16).gap(4).items_center().rounded_full().border_1()
  .border_color(color(t, tone, t.border)).text_size(11).text_color(color(t, tone, t.foreground))
  .child(str(text));

export const gate = (t, state) => {
  const tone = toneOf(state);
  return div().flex_none().text_color(color(t, tone, t.dim)).child(TONE_GLYPH[tone] ?? "·");
};

export const dot = (t, state, size = 7) => div().flex_none().size(size).rounded_full().bg(color(t, toneOf(state), t.border));

export const rail = (t, items, key) => h_flex().flex_none().gap(3).items_center().children(list(items).map((it, i) => tip(t, dot(t, it?.status), `${key}-r${i}`, stateTip(it?.status))));

export const steps = (t, items, key) => v_flex().gap(2).children(list(items).map((it, i) => h_flex().gap(6).items_center().min_w(0)
  .child(tip(t, dot(t, it?.status), `${key}-s${i}`, stateTip(it?.status)))
  .child(div().flex_1().min_w(0).truncate().text_color(toneOf(it?.status) === "warn" ? t.foreground : t.dim).child(str(it?.label)))
  .when(Boolean(str(it?.note)), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(str(it.note))))));

export function bar(t, value, max, { w = 80, tone = "accent", label = "" } = {}) {
  const f = fraction(value, max);
  const text = f === null ? "…" : typeof max === "number" && max > 0 ? `${str(value)}/${str(max)}` : `${Math.round(f * 100)}%`;
  return h_flex().flex_none().gap(6).items_center()
    .when(Boolean(label), (el) => el.child(div().flex_none().text_color(t.foreground).child(label)))
    .child(div().flex_none().w(w).h(5).rounded_full().bg(t.border)
      .when(Boolean(f), (el) => el.child(div().h_full().rounded_full().bg(color(t, tone, t.accent)).w(Math.max(3, Math.round(w * f))).transition("width", 400))))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(text));
}

export const actionTip = (label, action) => `${str(label) || str(action)}: sends "${str(action)}" to this session's Claude`;

export const buttons = (t, key, items, ui) => h_flex().flex_wrap().gap(8).children(list(items).map((b, i) => {
  const locked = ui.locked(b?.action);
  return tip(t, h_flex().flex_none().h(24).px(8).items_center().rounded(6).border_1()
    .border_color(t.input).bg(t.raised).text_size(12).text_color(t.foreground)
    .when(locked, (el) => el.opacity(0.45))
    .when(!locked, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => {
      cx.stop_propagation();
      ui.press(b.action, cx);
    }))
    .child(str(b?.label)), `${key}-vb${i}`, str(b?.tip) || actionTip(b?.label, b?.action));
}));
