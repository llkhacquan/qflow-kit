import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { ageLabel, buttons, color, gate, list, stateTip, str, tip, toneOf } from "./kit.js";

const QUEUE_ROWS = 8;
const GATES = ["bot", "ci", "threads", "human"];
const VERDICT_TONE = { approved: "ok", review: "accent", author: "error", human: "error", CI: "warn", bot: "info" };
const GATE_TIP = { bot: "bot review verdict", ci: "CI checks", threads: "open review threads", human: "human reviews" };
const VERDICT_TIP = {
  approved: "a human approved this head",
  review: "all gates pass: ready for your review",
  author: "waiting on the author: red CI, bot changes or open threads",
  human: "a human requested changes",
  CI: "CI not green yet: running or no result",
  bot: "bot has no LGTM on this head",
  skipped: "you passed on this head: tick stays quiet about it until the head changes",
};
const TIP = {
  queue: "approved PRs out of the open PRs the watcher tracks",
};
const MARK_TIP = {
  bot: { ok: "LGTM on this head", warn: "LGTM on an older head", error: "no LGTM" },
  human: { ok: "approved", warn: "approved an older head", error: "changes requested" },
};
const ACTION_TIP = {
  approve: "approve the reviewed head (waits for an open quiz on this PR)",
  quiz: "ask me questions about this PR before approving",
  skip: "pass on this PR: ignore this head until it changes",
};
const MARK = { ok: "✓", warn: "!", error: "✕", info: "?" };

const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
const count = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

function tick(at, now) {
  const ms = typeof at === "number" ? at : Date.parse(typeof at === "string" ? at : "");
  if (!Number.isFinite(ms) || typeof now !== "number") return null;
  const left = ms - now;
  return left <= 0 ? "due" : `${Math.ceil(left / 60000)}m`;
}

function threadsMark(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return { state: "none", text: "" };
  return n > 0 ? { state: "warn", text: String(n) } : { state: "ok", text: "" };
}

const timeOf = (at) => str(at).match(/\d{2}:\d{2}/)?.[0] ?? "";

export function model(data, ctx) {
  const d = obj(data) ?? {};
  const prs = list(d.prs).map(obj).filter(Boolean).map((p) => ({
    pr: str(p.pr),
    marks: GATES.map((g) => (g === "threads" ? threadsMark(p.threads) : { state: str(p[g]), text: "" })),
    verdict: str(p.verdict),
    tone: VERDICT_TONE[str(p.verdict)] ?? null,
    links: list(p.links).map(obj).filter((l) => l && /^https?:\/\/\S+$/i.test(str(l.target))).map((l) => ({ label: str(l.label), target: str(l.target) })),
  }));
  const open = typeof d.open === "number" ? count(d.open) : prs.length;
  const f0 = obj(d.focus);
  const f = f0 && (prs.length === 0 || open > prs.length || prs.some((p) => p.pr === str(f0.pr))) ? f0 : null;
  return {
    tick: tick(d.next_tick_at, ctx?.now),
    open,
    approved: prs.filter((p) => p.verdict === "approved").length,
    prs: prs.slice(0, QUEUE_ROWS),
    more: Math.max(Math.max(open, prs.length) - QUEUE_ROWS, 0),
    log: list(d.log).map(obj).filter(Boolean).map((l) => ({ time: timeOf(l.at), pr: str(l.pr), what: str(l.what), tone: toneOf(l.tone) })),
    focus: f && str(f.pr)
      ? {
        pr: str(f.pr),
        row: prs.find((p) => p.pr === str(f.pr)) ?? null,
        title: str(f.title),
        author: str(f.author),
        size: str(f.size),
        risk: str(f.risk),
        head: str(f.head),
        gates: list(f.gates).map(obj).filter(Boolean).map((g) => ({ name: str(g.name), tone: toneOf(g.state) })).filter((g) => g.name),
        review: list(f.review).map(obj).filter(Boolean).map((r) => ({ tone: toneOf(r.mark), text: str(r.text) })).filter((r) => r.text),
      }
      : null,
    buttons: list(d.buttons).filter((b) => typeof b?.action === "string").map((b) => ({ ...b, tip: str(b.tip) || (Object.hasOwn(ACTION_TIP, b.action) ? ACTION_TIP[b.action] : "") })),
  };
}

const dim = (t, text) => div().flex_none().text_color(t.dim).child(text);

const STEP_GLYPH = { complete: ["●", "ok"], in_progress: ["◐", "accent"], pending: ["○", null], warn: ["!", "warn"], error: ["✕", "error"] };
const STEP_TIP = { complete: "done", in_progress: "in progress", pending: "not started", warn: "needs a person", error: "failed" };
const GATE_STEP = { ok: "complete", warn: "in_progress", error: "error" };

export function flowSteps(m) {
  if (!m.focus) return [];
  const row = m.focus.row;
  const mark = (i) => row?.marks[i] ?? { state: "" };
  const threads = mark(2).state === "warn" ? "warn" : mark(2).state === "ok" ? "complete" : "pending";
  const approved = row?.verdict === "approved";
  return [
    { label: "bot", status: GATE_STEP[mark(0).state] ?? "pending" },
    { label: "CI", status: GATE_STEP[mark(1).state] ?? "pending" },
    { label: "threads", status: threads },
    { label: "my review", status: approved ? "complete" : "in_progress" },
    { label: "approve", status: approved ? "complete" : "pending" },
  ];
}

const step = (t, s, id) => {
  const [g, tone] = STEP_GLYPH[s.status];
  const loud = s.status === "warn" || s.status === "error";
  return tip(t, h_flex().flex_none().gap(4).items_center()
    .child(div().flex_none().when(loud, (e) => e.font_semibold()).text_color(color(t, tone, t.dim)).child(g))
    .child(div().flex_none().when(s.status === "in_progress", (e) => e.font_semibold())
      .text_color(loud ? color(t, tone, t.foreground) : s.status === "in_progress" ? t.foreground : t.dim).child(s.label)), id, `${s.label}: ${STEP_TIP[s.status]}`, { fit: (p) => p.flex_none() });
};

const logRow = (t, l, prW) => h_flex().gap(8).items_center().min_w(0)
  .child(div().flex_none().w(40).text_color(t.dim).child(l.time))
  .child(div().flex_none().w(prW).truncate().text_color(t.foreground).child(l.pr))
  .child(div().flex_1().min_w(0).truncate().text_color(color(t, l.tone, t.dim)).child(l.what));

export function header(t, data, ui) {
  const m = model(data, ui);
  const steps = flowSteps(m);
  const since = m.focus && typeof ui?.now === "number" ? ageLabel(obj(data)?.since, ui.now) : "";
  const right = m.focus ? (since ? `${since} in step` : "") : m.tick ? `next tick ${m.tick}` : "";
  return [h_flex().flex_1().gap(10).items_center().min_w(0)
    .child(h_flex().flex_1().min_w(0).overflow_hidden().gap(10).items_center()
      .when(steps.length > 0, (el) => el.children(steps.map((s, i) => step(t, s, `${ui.key}-fs${i}`))))
      .when(!steps.length, (el) => el.child(tip(t, dim(t, `queue ${m.approved}/${m.open} done`), `${ui.key}-qd`, TIP.queue))))
    .when(Boolean(right), (el) => el.child(dim(t, right)))];
}

const rule = (t) => div().h(1).w_full().bg(t.border);

const kv = (t, k, v, tone) => h_flex().gap(8).min_w(0)
  .child(div().flex_none().w(48).text_color(t.dim).child(k))
  .child(div().flex_1().min_w(0).truncate().text_color(color(t, tone, t.foreground)).child(v));

export function markTip(g, mark) {
  if (g !== "threads") return `${GATE_TIP[g]}: ${MARK_TIP[g]?.[mark.state] ?? stateTip(mark.state || "none")}`;
  return mark.text ? `${mark.text} open review threads` : mark.state === "ok" ? "no open review threads" : "open review threads: no result yet";
}

const cell = (t, mark, id, text) => tip(t, h_flex().flex_none().w(28).justify_center()
  .child(mark.text ? div().text_color(color(t, mark.state, t.foreground)).child(mark.text) : gate(t, mark.state)), id, text, { fit: (p) => p.flex_none() });

export function focusQuestions(f, ui) {
  const ref = f.pr.match(/^(?:([\w-]+)#)?(\d+)$/);
  if (!ref) return [];
  const inText = new RegExp(`${ref[1] ? `(?:^|[^\\w-])(?:${ref[1]})?` : ""}#${ref[2]}(?!\\d)`);
  return list(ui.questions).filter((q) => inText.test(str(q?.text)));
}

function focusBlock(t, f, m, ui) {
  const meta = [f.author, f.size, f.head].filter(Boolean).join("  ");
  const held = focusQuestions(f, ui);
  const links = f.row?.links ?? [];
  const bui = held.length ? { ...ui, locked: (a) => a === "approve" || ui.locked(a) } : ui;
  return v_flex().gap(4).min_w(0)
    .child(div().text_size(11).text_color(t.dim).child(`now reviewing  ${f.pr}`))
    .when(Boolean(f.title), (el) => el.child(kv(t, "title", f.title)))
    .when(Boolean(meta), (el) => el.child(kv(t, "by", meta)))
    .when(Boolean(f.risk), (el) => el.child(kv(t, "risk", f.risk, "error")))
    .children(f.review.map((r) => h_flex().gap(8).min_w(0)
      .child(div().flex_none().w(12).text_color(color(t, r.tone, t.dim)).child(MARK[r.tone] ?? "·"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.text))))
    .when(links.length > 0 && typeof ui.linkButton === "function", (el) => el.child(h_flex().flex_wrap().gap(8).pt(4).children(links.map((l) => ui.linkButton(l)))))
    .when(m.buttons.length > 0, (el) => el.child(h_flex().flex_wrap().gap(8).pt(4).items_center()
      .child(buttons(t, `${ui.key}-pra`, m.buttons, bui))
      .when(held.length > 0 && m.buttons.some((b) => b.action === "approve"), (e) => e.child(dim(t, `approve unlocks after ${held.map((q) => str(q.id)).join(", ")}`).text_size(11)))));
}

const queue = (t, m, key) => v_flex().gap(3).min_w(0)
  .child(h_flex().items_center().text_size(11).text_color(t.dim)
    .child(div().flex_1().child("queue"))
    .children(["bot", "CI", "thr", "hum"].map((h, i) => tip(t, h_flex().flex_none().w(28).justify_center().child(h), `${key}-qh${i}`, GATE_TIP[GATES[i]], { fit: (p) => p.flex_none() })))
    .child(div().flex_none().w(64)))
  .children(m.prs.map((p, r) => h_flex().items_center().min_w(0)
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p.pr))
    .children(p.marks.map((mk, i) => cell(t, mk, `${key}-q${r}-${i}`, markTip(GATES[i], mk))))
    .child(tip(t, div().flex_none().w(64).truncate().text_size(11).text_color(color(t, p.tone, t.dim)).child(p.verdict), `${key}-q${r}-v`, Object.hasOwn(VERDICT_TIP, p.verdict) ? VERDICT_TIP[p.verdict] : "", { fit: (p) => p.flex_none() }))))
  .when(m.more > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(`+${m.more} more`)));

export function side(t, data, ui) {
  const m = model(data, ui);
  const parts = [];
  if (m.focus) parts.push(focusBlock(t, m.focus, m, ui));
  if (m.prs.length) parts.push(queue(t, m, ui.key));
  else parts.push(div().text_color(t.dim).child(m.tick ? `queue empty, next tick ${m.tick}` : "queue empty"));
  if (m.log.length) parts.push(v_flex().gap(3).min_w(0).child(div().text_size(11).text_color(t.dim).child("log")).children(m.log.slice(0, 3).map((l) => logRow(t, l, 80))));
  return [v_flex().gap(6).min_w(0).children(parts.flatMap((p, i) => (i ? [rule(t), p] : [p])))];
}
