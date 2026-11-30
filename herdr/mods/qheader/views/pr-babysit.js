import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { ageLabel, color, dot, gate, list, str, tip, toneOf } from "./kit.js";

const MONO = "JetBrains Mono";
const STAGES = ["wait", "found", "fix", "push"];
const CHECK_ORDER = { fail: 0, pending: 1, pass: 2, skipped: 3 };
const CHECK_TONE = { pass: "pass", fail: "fail", pending: "running", skipped: "skipped" };
const CHECK_TIP = { fail: "failed", pending: "running", pass: "passed", skipped: "skipped" };
const STAGE_TIP = {
  wait: "waiting for review comments and CI",
  found: "result in, reading it",
  fix: "fixing the comments and failures",
  push: "pushed the fix, review runs again",
};
const ROUND_TIP = "review round: wait, found, fix, push, then the next round";
const DECISION_TONE = { fix: "ok", reply: "info", discuss: "warn" };
const DECISION_TIP = { fix: "fix it in code", reply: "answer it, no code change", discuss: "needs your call: the card is in the questions block above" };
const SETTLED = new Set(["fixed", "resolved", "replied", "done"]);
const REVIEWER = {
  approved: { tone: "approved", label: "approved" },
  changes: { tone: "changes_requested", label: "changes requested" },
  commented: { tone: "muted", label: "commented" },
  pending: { tone: "waiting", label: "pending" },
};
const TAIL_LINES = 3;
const Q_TIP = "waits on this question: its card is in the questions block above";

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function durLabel(dur, pending) {
  if (typeof dur === "string") return dur;
  const s = num(dur);
  if (s === null || s < 0) return "";
  const m = Math.floor(s / 60);
  const text = m ? `${m}m${String(Math.floor(s % 60)).padStart(2, "0")}s` : `${Math.floor(s)}s`;
  return pending ? `${text} so far` : text;
}

function roundRow(r, current, stage) {
  const n = num(r?.n);
  const comments = num(r?.comments);
  const ciFail = num(r?.ci_fail);
  const slack = num(r?.slack);
  const live = n !== null && n === current;
  const sub = [ciFail ? `${ciFail} CI fail` : ciFail === 0 ? "CI ok" : "", slack ? `${slack} Slack` : ""].filter(Boolean).join(" ");
  const text = comments !== null ? plural(comments, "comment") : live ? (stage === "wait" ? "waiting" : stage ?? "") : "";
  return { n, text, sub, live };
}

export function model(data, ctx = {}) {
  const now = num(ctx.now) ?? 0;
  const round = num(data?.round);
  const stage = STAGES.includes(data?.stage) ? data.stage : null;
  const rounds = list(data?.rounds).filter((r) => r && typeof r === "object").map((r) => roundRow(r, round, stage));
  if (round !== null && !rounds.some((r) => r.n === round)) rounds.push(roundRow({ n: round }, round, stage));
  const allChecks = list(data?.checks).filter((c) => c && typeof c === "object" && str(c.name)).map((c) => {
    const state = Object.hasOwn(CHECK_TONE, c.state ?? "") ? c.state : null;
    const tail = str(c.log_tail).split("\n").filter((l) => l.trim()).slice(-TAIL_LINES);
    return { name: str(c.name), state, tone: state ? CHECK_TONE[state] : null, detail: str(c.detail), dur: durLabel(c.dur, state === "pending"), tail: state === "fail" ? tail : [] };
  }).sort((a, b) => (CHECK_ORDER[a.state] ?? 4) - (CHECK_ORDER[b.state] ?? 4));
  const checks = allChecks.filter((c) => c.state !== "skipped");
  const skipped = allChecks.filter((c) => c.state === "skipped").map((c) => (c.detail && c.detail !== "skipped" ? `${c.name} (${c.detail})` : c.name));
  const reviewers = list(data?.reviewers).filter((r) => r && typeof r === "object" && str(r.who)).map((r) => {
    const known = Object.hasOwn(REVIEWER, r.state ?? "") ? REVIEWER[r.state] : null;
    return { who: str(r.who), tone: known?.tone ?? null, label: known?.label ?? str(r.state), age: ageLabel(r.since, now) };
  });
  const queue = list(data?.comments).filter((c) => c && typeof c === "object" && (str(c.who) || str(c.text))).map((c) => {
    const decision = Object.hasOwn(DECISION_TONE, c.decision ?? "") ? c.decision : null;
    const state = str(c.state);
    const settled = SETTLED.has(state);
    return { who: str(c.who), where: str(c.where), text: str(c.text), decision, state, q: str(c.q), settled, tone: settled ? "muted" : decision ? DECISION_TONE[decision] : null };
  });
  const sinceMs = typeof data?.since === "number" ? data.since : Date.parse(str(data?.since));
  const cur = stage ? STAGES.indexOf(stage) : -1;
  const asking = queue.some((r) => r.decision === "discuss" && r.q && !r.settled);
  return {
    pr: str(data?.pr),
    head: str(data?.head).slice(0, 7),
    round,
    stage,
    stages: STAGES.map((label, i) => ({ label, live: label === stage, step: i < cur ? "done" : i > cur ? "pending" : asking ? "warn" : "current" })),
    inStep: stage && Number.isFinite(sinceMs) && now ? `${ageLabel(sinceMs, now)} in step` : "",
    queue,
    rounds,
    checks,
    skipped,
    failTail: checks.find((c) => c.tail.length)?.tail ?? [],
    reviewers,
  };
}

const label = (t, text) => div().text_size(10).text_color(t.muted).child(text);

const STEP_TIP = { done: "done", current: "now", warn: "needs you: a discuss question is open", pending: "not yet" };

const stepMark = (t, step) => step === "warn" ? div().flex_none().font_semibold().text_color(color(t, "warn", t.foreground)).child("!")
  : step === "pending" ? div().flex_none().size(7).rounded_full().border_1().border_color(t.dim)
  : step === "current" ? gate(t, "in_progress")
  : dot(t, "complete");

const railStep = (t, s, key) => tip(t, h_flex().flex_none().gap(4).items_center()
  .child(stepMark(t, s.step))
  .child(div().text_color(s.step === "warn" ? color(t, "warn", t.foreground) : s.step === "current" ? t.foreground : t.dim)
    .when(s.step === "current" || s.step === "warn", (el) => el.font_semibold())
    .child(s.label)), `${key}-st-${s.label}`, `${STAGE_TIP[s.label]} (${STEP_TIP[s.step]})`, { fit: (p) => p.flex_none() });

const link = (t, s) => div().flex_none().w(10).h(2).rounded_full().bg(s.step === "pending" ? t.border : color(t, "ok", t.border));

export function header(t, data, ui) {
  const m = model(data, ui);
  if (!m.stage && m.round === null) return [];
  return [h_flex().gap(6).items_center().min_w(0).overflow_hidden()
    .children(m.stages.flatMap((s, i) => (i ? [link(t, s), railStep(t, s, ui.key)] : [railStep(t, s, ui.key)])))
    .when(m.round !== null, (el) => el.child(tip(t, div().flex_none().pl(6).text_color(t.dim).child(`round ${m.round}`), `${ui.key}-round`, ROUND_TIP, { fit: (p) => p.flex_none() })))
    .child(div().flex_1())
    .when(Boolean(m.inStep), (el) => el.child(div().flex_none().text_color(t.dim).child(m.inStep)))];
}

const loopNode = (t, s, key) => tip(t, div().flex_none().size(34).rounded_full().flex().items_center().justify_center()
  .text_size(9).font_semibold().border_1()
  .when(s.live, (el) => el.border_2().border_color(t.accent).text_color(t.accent))
  .when(!s.live, (el) => el.border_color(t.border).text_color(t.dim))
  .child(s.label), `${key}-loop-${s.label}`, STAGE_TIP[s.label], { fit: (p) => p.flex_none() });

const loop = (t, m, key) => v_flex().flex_none().gap(4).items_center()
  .child(h_flex().gap(3).items_center().children(m.stages.flatMap((s, i) => (i ? [div().text_color(t.border).child("›"), loopNode(t, s, key)] : [loopNode(t, s, key)]))))
  .child(tip(t, div().text_size(11).font_semibold().text_color(t.foreground).child(m.round !== null ? `↺ round ${m.round}` : "↺"), `${key}-loop-round`, ROUND_TIP));

const roundList = (t, m) => v_flex().gap(3).min_w(0).child(label(t, "rounds"))
  .children(m.rounds.map((r) => h_flex().gap(6).min_w(0)
    .child(div().flex_none().w(24).text_size(11).text_color(t.dim).child(r.n !== null ? `#${r.n}` : "#?"))
    .child(v_flex().flex_1().min_w(0)
      .child(div().truncate().text_size(11).text_color(r.live && !r.sub ? t.accent : t.foreground).child(r.text))
      .when(Boolean(r.sub), (el) => el.child(div().truncate().text_size(10).text_color(t.dim).child(r.sub))))));

const checkList = (t, m, key) => v_flex().gap(3).min_w(0).child(label(t, m.head ? `checks on ${m.head}` : "checks"))
  .children(m.checks.map((c, i) => h_flex().gap(8).items_center().min_w(0)
    .child(tip(t, gate(t, c.tone), `${key}-c${i}`, c.detail || (CHECK_TIP[c.state ?? ""] ?? "unknown state"), { fit: (p) => p.flex_none() }))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(c.name))
    .when(Boolean(c.detail || c.dur), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(c.detail || c.dur)))))
  .when(m.skipped.length > 0, (el) => el.child(h_flex().gap(8).items_center().min_w(0)
    .child(gate(t, "skipped"))
    .child(tip(t, div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(`${m.skipped.length} skipped: ${m.skipped.join(", ")}`),
      `${key}-skipped`, m.skipped.join(", "), { fit: (p) => p.flex_1().min_w(0) }))))
  .when(m.failTail.length > 0, (el) => el.child(v_flex().p(6).rounded(4).border_1().border_color(color(t, "error", t.border))
    .font_family(MONO).text_size(10)
    .children(m.failTail.map((line, i) => div().truncate().text_color(i === 0 ? color(t, "error", t.foreground) : t.dim).child(line)))));

const reviewerList = (t, m) => v_flex().gap(3).min_w(0).child(label(t, "reviewers"))
  .children(m.reviewers.map((r) => h_flex().gap(8).min_w(0).text_size(11)
    .child(div().flex_none().w(72).truncate().text_color(t.foreground).child(r.who))
    .child(div().flex_1().min_w(0).truncate().text_color(color(t, toneOf(r.tone), t.dim)).child(r.age ? `${r.label}, ${r.age}` : r.label))));

const pill = (t, text, tone, id, tipText) => tip(t, div().flex_none().px(6).h(16).flex().items_center().rounded_full().border_1()
  .border_color(color(t, tone, t.border)).text_size(10).text_color(color(t, tone, t.dim)).child(text), id, tipText, { fit: (p) => p.flex_none() });

const queueRow = (t, r, i, key, asking) => v_flex().gap(2).min_w(0)
  .when(asking, (el) => el.p(6).rounded(5).border_1().border_color(color(t, "warn", t.border)))
  .child(h_flex().gap(8).items_center().min_w(0).text_size(11)
    .child(div().flex_none().max_w(80).truncate().font_semibold().text_color(t.foreground).child(r.who))
    .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim).child(r.where))
    .when(Boolean(r.state) && r.decision !== "discuss", (el) => el.child(div().flex_none().text_size(10).text_color(t.dim).child(r.state)))
    .when(Boolean(r.decision), (el) => el.child(pill(t, r.decision === "discuss" && r.q ? `discuss ${r.q}` : r.decision, r.tone, `${key}-d${i}`, DECISION_TIP[r.decision])))
    .when(asking && r.decision !== "discuss", (el) => el.child(pill(t, r.q, "warn", `${key}-q${i}`, Q_TIP))))
  .when(Boolean(r.text), (el) => el.child(div().min_w(0).text_size(11).text_color(r.settled ? t.muted : t.foreground).child(r.text)));

function queueSection(t, m, ui) {
  if (!m.queue.length) return null;
  const open = new Set(list(ui?.questions).map((q) => str(q?.id)).filter(Boolean));
  return v_flex().gap(8).min_w(0)
    .child(label(t, m.round !== null ? `reply queue  round ${m.round}` : "reply queue"))
    .children(m.queue.map((r, i) => queueRow(t, r, i, ui.key, r.q && !r.settled && open.has(r.q))));
}

export function side(t, data, ui) {
  const m = model(data, ui);
  const top = m.stage || m.round !== null || m.rounds.length;
  const queue = queueSection(t, m, ui);
  return [v_flex().gap(10).min_w(0)
    .when(Boolean(queue), (el) => el.child(queue))
    .when(Boolean(top), (el) => el.child(h_flex().gap(12).min_w(0).child(loop(t, m, ui.key)).when(m.rounds.length > 0, (r) => r.child(roundList(t, m)))))
    .when(m.checks.length + m.skipped.length > 0, (el) => el.child(checkList(t, m, ui.key)))
    .when(m.reviewers.length > 0, (el) => el.child(reviewerList(t, m)))];
}
