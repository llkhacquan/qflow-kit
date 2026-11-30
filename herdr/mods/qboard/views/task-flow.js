import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { linkRole } from "./links.js";
import { ageLabel, bar, buttons, chip, color, dot, gate, list, stateTip, str, tip } from "./kit.js";

const PHASE_STATUS = new Set(["pending", "in_progress", "complete", "error"]);
const GATE_TONE = { ok: "ok", wait: "warn", fail: "error", none: "muted" };
const TIP = {
  merge: "gates the PR must pass before it merges",
};
const PR_NUMBER = /\/pull\/(\d+)/;
const HTTP_URL = /^https?:\/\/\S+$/i;
const SHORT_MAX = 16;
const Q_ID = /^Q\d+$/;

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const timeOf = (at) => (typeof at === "number" ? at : typeof at === "string" ? Date.parse(at) : NaN);

function offsetLabel(ms) {
  const m = Math.floor(Math.max(ms, 0) / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h${m % 60 ? `${m % 60}m` : ""}` : `${Math.floor(h / 24)}d`;
}

function blockedOf(v) {
  if (!isObj(v)) return {};
  return Object.fromEntries(Object.entries(v).filter(([id, at]) => Q_ID.test(id) && typeof at === "string" && at.trim()).map(([id, at]) => [id, at.trim()]));
}

export function blockMarks(m, ids) {
  const fallback = m.current >= 0 ? m.current : m.phases.findIndex((p) => p.status !== "complete");
  const phases = new Map();
  const gates = new Map();
  const add = (map, i, id) => map.set(i, [...(map.get(i) ?? []), id]);
  for (const id of ids) {
    const at = m.blocked[id] ?? "";
    const g = at ? m.gates.findIndex((x) => same(x.name, at)) : -1;
    const p = at ? m.phases.findIndex((x) => same(x.label, at) || x.label.toLowerCase().startsWith(`${at.toLowerCase()} `) || at.toLowerCase().startsWith(`${x.label.toLowerCase()} `)) : -1;
    if (g >= 0) add(gates, g, id);
    else if (p >= 0) add(phases, p, id);
    else if (fallback >= 0) add(phases, fallback, id);
  }
  return { phases, gates };
}

export function mergeGates(gates, auto) {
  const merged = list(gates).filter((g) => isObj(g) && str(g.name));
  for (const g of list(auto).filter((x) => isObj(x) && str(x.name))) {
    const i = merged.findIndex((x) => same(str(x.name), str(g.name)));
    if (i >= 0) merged[i] = g;
    else merged.push(g);
  }
  return merged;
}

function prOf(pr) {
  const s = str(pr).trim();
  if (!s) return null;
  const url = HTTP_URL.test(s) ? s : null;
  const n = url ? PR_NUMBER.exec(s)?.[1] : /^#?(\d+)$/.exec(s)?.[1];
  return { label: n ? `#${n}` : url ? "PR" : s, url };
}

export function model(data) {
  const d = isObj(data) ? data : {};
  const raw = list(d.phases).filter(isObj);
  const times = raw.map((p) => timeOf(p.at));
  const start = Math.min(...times.filter(Number.isFinite));
  const phases = raw.map((p, i) => ({
    label: str(p.label),
    status: PHASE_STATUS.has(p.status) ? p.status : "",
    note: str(p.note),
    when: Number.isFinite(times[i]) ? offsetLabel(times[i] - start) : "",
  }));
  const running = phases.findIndex((p) => p.status === "in_progress");
  const rounds = isObj(d.rounds) && num(d.rounds.n) !== null ? { n: d.rounds.n, max: num(d.rounds.max) > 0 ? d.rounds.max : null } : null;
  const pr = prOf(d.pr);
  return {
    ticket: str(d.ticket),
    pr,
    phases,
    current: running >= 0 ? running : phases.findIndex((p) => p.status === "error"),
    done: phases.filter((p) => p.status === "complete").length,
    gates: pr ? mergeGates(d.gates, d.auto_gates).map((g) => {
      const detail = str(g.detail);
      return { name: str(g.name), tone: Object.hasOwn(GATE_TONE, g.state ?? "") ? GATE_TONE[g.state] : null, detail, short: clip(detail.split(",")[0].trim(), SHORT_MAX) };
    }) : [],
    rounds: pr ? rounds : null,
    buttons: list(d.buttons).filter((b) => typeof b?.action === "string" && b.action),
    blocked: blockedOf(d.blocked),
  };
}

const prTip = (pr) => `Open PR ${pr.label} in the browser: ${pr.url}`;

const prButton = (t, key, pr, ui, iconOnly = false) => tip(t, h_flex().flex_none().h(24).px(8).gap(6).items_center().rounded(6).border_1()
  .border_color(t.input).bg(t.raised).text_size(12).text_color(t.foreground).cursor_pointer().hover((s) => s.opacity(0.85))
  .on_click((_e, cx) => {
    cx.stop_propagation();
    ui.open(pr.url);
  })
  .child(svg("mods/qboard/git-pull-request.svg").size(12).flex_none())
  .when(!iconOnly, (el) => el.child("open PR")), `${key}-tf-pr`, prTip(pr), { icon: "mods/qboard/git-pull-request.svg", fit: (p) => p.flex_none() });

const roundText = (r) => `round ${r.n}${r.max ? `/${r.max}` : ""}`;

const STEP_TIP = { warn: "waits on a person", error: "failed" };

function stepMark(t, p, need) {
  if (need) return div().flex_none().font_semibold().text_color(color(t, "warn", t.foreground)).child("!");
  if (p.status === "error") return div().flex_none().font_semibold().text_color(color(t, "error", t.foreground)).child("×");
  if (p.status === "complete" || p.status === "in_progress") return dot(t, p.status);
  return div().flex_none().size(7).rounded_full().border_1().border_color(t.dim);
}

export function needMarks(m) {
  const marks = blockMarks(m, Object.keys(m.blocked));
  const at = m.current >= 0 ? m.current : m.phases.findIndex((p) => p.status !== "complete");
  return new Set([...marks.phases.keys(), ...(marks.gates.size && at >= 0 ? [at] : [])]);
}

export function stepAge(m, data, now) {
  const p = m.current >= 0 ? list(data?.phases).filter(isObj)[m.current] : null;
  const age = p ? ageLabel(p.at, now) : "";
  return age ? `${age} in step` : "";
}

export function header(t, data, ui) {
  const m = model(data);
  if (!m.phases.length) return [];
  const need = needMarks(m);
  const age = stepAge(m, data, ui.now);
  const parts = m.phases.flatMap((p, i) => {
    const tone = need.has(i) ? "warn" : p.status === "error" ? "error" : null;
    return [
      ...(i > 0 ? [div().flex_none().w(10).h(1).bg(m.phases[i - 1].status === "complete" ? color(t, "ok", t.border) : t.border)] : []),
      h_flex().gap(4).items_center()
        .child(tip(t, stepMark(t, p, need.has(i)), `${ui.key}-r${i}`, STEP_TIP[tone] ?? stateTip(p.status || "pending")))
        .child(div().text_color(tone ? color(t, tone, t.foreground) : i === m.current ? t.foreground : t.dim)
          .when(i === m.current || Boolean(tone), (el) => el.font_semibold())
          .when(i !== m.current, (el) => el.min_w(0).truncate())
          .child(p.label))
        .when(i === m.current, (el) => el.flex_none())
        .when(i !== m.current, (el) => el.min_w(0)),
    ];
  });
  return [h_flex().gap(4).items_center().min_w(0).overflow_hidden().text_size(12)
    .children(parts)
    .when(Boolean(age), (el) => el.child(div().flex_1()).child(div().flex_none().pl(8).text_size(11).text_color(t.dim).child(age)))];
}

export function chips(t, data, ui) {
  const pr = model(data).pr;
  return pr?.url ? [prButton(t, ui.key, pr, ui, true)] : [];
}

const blockChips = (t, ids) => list(ids).map((id) => chip(t, `blocked: ${id}`, "error"));

const stepRow = (t, m, p, i, key, ids) => h_flex().gap(6).items_center().min_w(0)
  .child(tip(t, dot(t, p.status), `${key}-s${i}`, stateTip(p.status || "pending")))
  .child(div().flex_none().w(84).truncate().text_color(i === m.current ? t.foreground : t.dim).when(i === m.current, (el) => el.font_semibold()).child(p.label))
  .children(blockChips(t, ids))
  .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(p.note))
  .child(div().flex_none().text_size(11).text_color(t.dim).child(p.when));

const gateRow = (t, g, i, key, ids) => h_flex().gap(6).items_center().min_w(0)
  .child(tip(t, gate(t, g.tone), `${key}-g${i}`, stateTip(g.tone ?? "none")))
  .child(div().flex_none().w(80).truncate().text_color(t.dim).child(g.name))
  .children(blockChips(t, ids))
  .child(div().flex_1().min_w(0).truncate().text_color(g.tone === "warn" || g.tone === "error" ? color(t, g.tone, t.foreground) : t.foreground).child(g.detail));

export function side(t, data, ui) {
  const m = model(data);
  const qs = list(ui.questions).filter((q) => typeof q?.id === "string");
  const marks = blockMarks(m, qs.map((q) => q.id));
  const mergeGate = Boolean(m.pr) && (m.gates.length > 0 || Boolean(m.rounds));
  const prLinked = list(ui.links).some((l) => linkRole(l?.target) === "pr");
  const acts = (m.pr?.url && !prLinked) || m.buttons.length;
  return [v_flex().gap(6).min_w(0)
    .when(m.phases.length > 0, (el) => el.child(v_flex().gap(3).children(m.phases.map((p, i) => stepRow(t, m, p, i, ui.key, marks.phases.get(i))))))
    .when(mergeGate, (el) => el.child(v_flex().gap(3).pt(6).border_t_1().border_color(t.border)
      .child(tip(t, div().text_size(11).text_color(t.dim).child(`merge gate  PR ${m.pr.label}`), `${ui.key}-mg`, TIP.merge))
      .children(m.gates.map((g, i) => gateRow(t, g, i, ui.key, marks.gates.get(i))))
      .when(Boolean(m.rounds?.max), (x) => x.child(bar(t, m.rounds.n, m.rounds.max, { label: "review rounds", w: 120 })))
      .when(Boolean(m.rounds) && !m.rounds.max, (x) => x.child(div().text_size(11).text_color(t.dim).child(roundText(m.rounds))))))
    .when(Boolean(acts), (el) => el.child(h_flex().flex_wrap().gap(8)
      .when(Boolean(m.pr?.url) && !prLinked, (x) => x.child(prButton(t, `tf-${ui.key}`, m.pr, ui)))
      .when(m.buttons.length > 0, (x) => x.child(buttons(t, `tf-${ui.key}`, m.buttons, ui)))))];
}
