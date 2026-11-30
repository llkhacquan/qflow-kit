import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { ageLabel, chip, color, list, str, tip } from "./kit.js";

export const needs = ["followers"];

const LIVE = { running: "working", busy: "working", "needs-input": "asking", shell: "waiting", idle: "idle" };
const GROUPS = ["asking", "working", "slot", "failed", "done"];
const IN_WORKING = new Set(["waiting", "idle", "unknown"]);
const TONE = { asking: "info", working: "warn", waiting: "accent", idle: "muted", slot: "accent", done: "ok", failed: "error" };

const TIP = {
  asking: "followers with an open question or a permission prompt for you",
  working: "followers still on their task: working, waiting or idle",
  slot: "follower holding the merge slot",
  done: "followers done",
  failed: "followers that failed",
};
const AGE_TIP = "time since the earliest state change of a live follower (history keeps 24 h)";
const FOCUS_TIP = "click to focus this follower's terminal";
const LINKS_TIP = "this follower's pinned links: click to show or hide them";
const MARK = { asking: "?", working: "◐", waiting: "w", idle: "z", slot: "⇡", failed: "✕", done: "●" };
const BOLD = new Set(["asking", "failed"]);
const DONE_SHOWN = 5;

const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const ms = (at) => (typeof at === "number" ? at : Date.parse(typeof at === "string" ? at : ""));
const hasOpenQuestion = (board) => list(board?.items).some((q) => q?.kind === "q" && q.status === "open");

function history(board) {
  return list(board?.panel?.history)
    .map((h) => ({ at: ms(h?.at), state: str(h?.state) }))
    .filter((h) => Number.isFinite(h.at) && h.state)
    .sort((a, b) => a.at - b.at);
}

function stateOf(f, task, slot, done, failed) {
  if (task && failed.has(task)) return "failed";
  if (task && done.has(task)) return "done";
  if (hasOpenQuestion(f?.board)) return "asking";
  if (task && task === slot) return "slot";
  return LIVE[str(f?.status)] ?? "unknown";
}

const agoLabel = (at, now) => {
  const age = ageLabel(at, now);
  return age && age !== "now" ? `${age} ago` : age;
};

// newest first: a stored finish time wins, else the later spot in data.done (the leader appends)
function capDone(rows, rank) {
  const key = (r) => rank.get(r.task) ?? [-Infinity, -1];
  const sorted = [...rows].sort((a, b) => key(b)[0] - key(a)[0] || key(b)[1] - key(a)[1]);
  return { name: "done", total: rows.length, rows: sorted.slice(0, DONE_SHOWN), more: Math.max(sorted.length - DONE_SHOWN, 0) };
}

export function model(data, ctx) {
  const d = isObj(data) ? data : {};
  const now = typeof ctx?.now === "number" ? ctx.now : Date.now();
  const slot = str(d.slot);
  const failedList = list(d.failed).filter(isObj).map((x) => ({ task: str(x.task), why: str(x.why) }))
    .filter((x, i, all) => x.task && all.findIndex((y) => y.task === x.task) === i);
  const failed = new Set(failedList.map((x) => x.task));
  const why = new Map(failedList.map((x) => [x.task, x.why]));
  const doneList = list(d.done).map((x) => (isObj(x) ? { task: str(x.task), at: ms(x.at) } : { task: str(x), at: NaN }))
    .filter((x, i, all) => x.task && !failed.has(x.task) && all.findLastIndex((y) => y.task === x.task) === i);
  const done = new Set(doneList.map((x) => x.task));
  const doneAge = new Map(doneList.map((x) => [x.task, agoLabel(x.at, now)]));
  const doneRank = new Map(doneList.map((x, i) => [x.task, [Number.isFinite(x.at) ? x.at : -Infinity, i]]));
  const rows = list(ctx?.followers).filter((f) => isObj(f) && f.status !== "ended").map((f) => {
    const task = str(f.task) || str(f.sid).slice(0, 8);
    const hist = history(f.board);
    const state = stateOf(f, task, slot, done, failed);
    const age = hist.length ? ageLabel(hist.at(-1).at, now) : "";
    const sub = state === "done" ? doneAge.get(task) : [IN_WORKING.has(state) ? state : "", age].filter(Boolean).join(" ");
    return { sid: str(f.sid) || null, task, state, text: why.get(task) || str(f.board?.panel?.title), sub };
  }).filter((r) => r.task);
  const seen = new Set(rows.map((r) => r.task));
  for (const task of done) if (!seen.has(task)) rows.push({ sid: null, task, state: "done", text: "", sub: doneAge.get(task) });
  for (const f of failedList) if (!seen.has(f.task)) rows.push({ sid: null, task: f.task, state: "failed", text: f.why, sub: "" });
  const since = Math.min(...list(ctx?.followers).filter((f) => isObj(f) && f.status !== "ended").flatMap((f) => history(f.board).slice(0, 1).map((h) => h.at)));
  const groupOf = (state) => (IN_WORKING.has(state) ? "working" : state);
  return {
    group: str(d.group),
    age: Number.isFinite(since) ? ageLabel(since, now) : "",
    roster: rows,
    groups: GROUPS.map((name) => ({ name, rows: rows.filter((r) => groupOf(r.state) === name) })).filter((g) => g.rows.length)
      .map((g) => (g.name === "done" ? capDone(g.rows, doneRank) : { ...g, more: 0 })),
  };
}

const step = (t, ui, r, i) => tip(t, h_flex().flex_none().gap(3).items_center()
  .child(div().flex_none().font_semibold().text_color(color(t, TONE[r.state], t.dim)).child(MARK[r.state] ?? "·"))
  .child(div().flex_none().text_color(r.state === "done" ? t.dim : t.foreground).when(BOLD.has(r.state), (el) => el.font_semibold()).child(r.task)), `${ui.key}-ls${i}`, `${r.task}: ${r.state}`, { fit: (p) => p.flex_none() });

export function header(t, data, ui) {
  const m = model(data, ui);
  if (!m.roster.length) return [];
  return [h_flex().gap(8).items_center().min_w(0)
    .child(h_flex().flex_1().min_w(0).gap(10).items_center().overflow_hidden().children(m.roster.map((r, i) => step(t, ui, r, i))))
    .when(Boolean(m.age), (el) => el.child(tip(t, div().flex_none().text_size(11).text_color(t.dim).child(m.age), `${ui.key}-lage`, AGE_TIP, { fit: (p) => p.flex_none() })))];
}

const followerLinks = (ui, r) => (r.sid && typeof ui.linksOf === "function" ? list(ui.linksOf(r.sid)) : []);

function linkCount(t, ui, r, n) {
  if (!n || typeof ui.toggleStrip !== "function") return [];
  return [tip(t, chip(t, `${n} link${n === 1 ? "" : "s"}`, ui.stripOpen?.(r.sid) ? "accent" : null).cursor_pointer().on_click((_e, cx) => {
    cx.stop_propagation();
    ui.toggleStrip(r.sid, cx);
  }), `${ui.key}-ll-${r.sid}`, LINKS_TIP, { fit: (p) => p.flex_none() })];
}

const followerStrip = (ui, r, n) => (n && ui.stripOpen?.(r.sid) && typeof ui.linkStrip === "function" ? [div().pl(16).min_w(0).child(ui.linkStrip(r.sid))] : []);

const followerQuestions = (ui, r) => (r.sid && typeof ui.questionsOf === "function" && typeof ui.questionCard === "function" ? list(ui.questionsOf(r.sid)).map((q) => ui.questionCard(q)) : []);

const row = (t, ui, r) => {
  const n = followerLinks(ui, r).length;
  return v_flex().gap(3).min_w(0)
    .child(h_flex().gap(8).items_center().min_w(0)
      .child(div().flex_none().w(10).text_size(11).font_semibold().text_color(color(t, TONE[r.state], t.dim)).child(MARK[r.state] ?? "·"))
      .child(tip(t, h_flex().flex_1().min_w(0).min_h(20).gap(6).items_center()
        .when(Boolean(r.sid), (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => {
          cx.stop_propagation();
          ui.focus(r.sid);
        }))
        .child(div().flex_none().max_w("60%").truncate().text_size(11).text_color(t.foreground).when(BOLD.has(r.state), (el) => el.font_semibold()).child(r.task))
        .when(Boolean(r.text), (el) => el.child(div().flex_shrink_1().min_w(0).truncate().text_size(10).text_color(r.state === "failed" ? color(t, "error", t.dim) : t.dim).child(r.text)))
        .when(Boolean(r.sub), (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(r.sub))), `${ui.key}-lead-${r.sid || r.task}`, r.sid ? FOCUS_TIP : "", { fit: (p) => p.flex_1().min_w(0) }))
      .children(linkCount(t, ui, r, n)))
    .children(followerStrip(ui, r, n))
    .children(followerQuestions(ui, r).map((q) => div().pl(16).min_w(0).child(q)));
};

export function side(t, data, ui) {
  const m = model(data, ui);
  return [v_flex().gap(6).min_w(0)
    .children(m.groups.map((g) => v_flex().gap(3).min_w(0)
      .child(tip(t, div().text_size(10).font_semibold()
        .text_color(color(t, TONE[g.name], t.foreground)).child(`${g.name} ${g.total ?? g.rows.length}`), `${ui.key}-grp-${g.name}`, TIP[g.name], { fit: (p) => p.flex_none() }))
      .children(g.rows.map((r) => row(t, ui, r)))
      .when(g.more > 0, (el) => el.child(div().pl(18).text_size(10).text_color(t.dim).child(`and ${g.more} more`)))))];
}
