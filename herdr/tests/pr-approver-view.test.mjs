import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const STUB = `
const el = () => {
  const p = new Proxy(() => p, {
    get: (_, k) => (k === "then" ? undefined : k === "when" ? (c, f) => (c ? f(p) : p) : k === "map" ? (f) => f(p) : () => p),
  });
  return p;
};
export const div = el, svg = el, image = el, h_flex = el, v_flex = el, Popup = { new: el };
`;
registerHooks({
  resolve: (spec, ctx, next) => (spec === "gpui-kit" || spec === "gpui-base" ? { url: `data:text/javascript,${encodeURIComponent(STUB)}`, shortCircuit: true } : next(spec, ctx)),
});
const qb = await import("../mods/qboard/views/pr-approver.js");
const qh = await import("../mods/qheader/views/pr-approver.js");

const t = { border: "B", foreground: "F", dim: "D", muted: "M", accent: "A", input: "I", raised: "R", ansi1: "red", ansi2: "green", ansi3: "yellow", ansi4: "blue" };
const NOW = Date.parse("2026-11-27T01:00:00Z");
const ui = { key: "k", now: NOW, spin: false, press() {}, locked: () => false, open() {}, focus() {}, followers: [] };

const FULL = {
  next_tick_at: "2026-11-27T01:06:00Z",
  today: { approved: 3 },
  open: 45,
  prs: [
    { pr: "acme#2207", bot: "ok", ci: "ok", threads: 0, human: "ok", verdict: "approved" },
    { pr: "widgets#88", bot: "ok", ci: "warn", threads: 2, human: "none", verdict: "CI" },
    { pr: "acme#2210", bot: "ok", ci: "ok", threads: 0, human: "none", verdict: "review" },
  ],
  log: [
    { at: "11-27 00:40", pr: "#2207", what: "APPROVED 4be1c07", tone: "ok" },
    { at: "11-27 00:10", pr: "#2195", what: "nudged bot", tone: "info" },
  ],
  focus: {
    pr: "acme#2210", title: "fix upload size rounding", author: "alice", size: "+40/-3", risk: "data path", head: "abc1234",
    gates: [{ name: "bot LGTM", state: "ok" }, { name: "1 thread", state: "warn" }],
    review: [{ mark: "ok", text: "rounding matches spec" }, { mark: "warn", text: "no test for zero-size upload" }],
  },
  buttons: [{ action: "approve", label: "approve" }, { action: "skip", label: "skip" }],
};

test("both mods carry the same pr-approver view", () => {
  assert.equal(readFileSync(new URL("../mods/qboard/views/pr-approver.js", import.meta.url), "utf8"), readFileSync(new URL("../mods/qheader/views/pr-approver.js", import.meta.url), "utf8"));
});

test("model of full data: countdown, counts, queue marks, log, focus", () => {
  const m = qb.model(FULL, ui);
  assert.equal(m.tick, "6m");
  assert.deepEqual([m.open, m.approved], [45, 1]);
  assert.deepEqual(m.prs[1].marks, [{ state: "ok", text: "" }, { state: "warn", text: "" }, { state: "warn", text: "2" }, { state: "none", text: "" }]);
  assert.deepEqual(m.prs.map((p) => p.tone), ["ok", "warn", "accent"]);
  assert.deepEqual(m.log[0], { time: "00:40", pr: "#2207", what: "APPROVED 4be1c07", tone: "ok" });
  assert.equal(m.focus.pr, "acme#2210");
  assert.deepEqual(m.focus.gates, [{ name: "bot LGTM", tone: "ok" }, { name: "1 thread", tone: "warn" }]);
  assert.deepEqual(m.focus.review.map((r) => r.tone), ["ok", "warn"]);
  assert.deepEqual(m.buttons.map((b) => b.action), ["approve", "skip"]);
});

test("a past tick is due, a missing now or bad time gives no countdown", () => {
  assert.deepEqual(qb.model({ next_tick_at: "2026-11-27T00:59:00Z" }, ui).tick, "due");
  assert.equal(qb.model({ next_tick_at: "soon" }, ui).tick, null);
  assert.equal(qb.model(FULL, {}).tick, null);
});

test("empty data draws empty", () => {
  for (const data of [{}, null, undefined]) {
    const m = qb.model(data, ui);
    assert.deepEqual([m.prs, m.log, m.buttons, m.focus, m.tick, m.more], [[], [], [], null, null, 0]);
    assert.deepEqual([m.open, m.approved], [0, 0]);
  }
});

test("partial data: idle queue with no focus, focus without gates", () => {
  const m = qb.model({ prs: [{ pr: "acme#1" }], focus: { pr: "acme#1" } }, ui);
  assert.deepEqual(m.prs[0], { pr: "acme#1", marks: [{ state: "", text: "" }, { state: "", text: "" }, { state: "none", text: "" }, { state: "", text: "" }], verdict: "", tone: null, links: [] });
  assert.deepEqual(m.focus.gates, []);
  assert.deepEqual(m.focus.review, []);
});

test("bad types never throw and draw empty or dim", () => {
  const bad = { next_tick_at: {}, today: "x", prs: "x", log: [null, 3, { at: 5, tone: "weird" }], focus: { pr: 7, gates: "x" }, buttons: [{ action: 1 }, null] };
  const m = qb.model(bad, ui);
  assert.deepEqual(m.prs, []);
  assert.deepEqual(m.log, [{ time: "", pr: "", what: "", tone: null }]);
  assert.equal(m.focus.pr, "7");
  assert.deepEqual(m.buttons, []);
  assert.deepEqual(qb.model({ focus: { title: "no pr" }, prs: [null, { pr: "a", threads: -1, verdict: "zzz" }] }, ui).focus, null);
  assert.equal(qb.model({ open: -2 }, ui).open, 0);
  assert.equal(qb.model({ open: "9", prs: [{ pr: "a" }] }, ui).open, 1);
});

test("focus on a PR gone from a non-empty queue is stale and dropped", () => {
  assert.equal(qb.model({ prs: [{ pr: "acme#1" }], focus: { pr: "acme#2" } }, ui).focus, null);
  assert.equal(qb.model({ prs: [{ pr: "acme#1" }, { pr: "acme#2" }], focus: { pr: "acme#2" } }, ui).focus.pr, "acme#2");
  assert.equal(qb.model({ prs: [], focus: { pr: "acme#2" } }, ui).focus.pr, "acme#2");
  assert.equal(qb.model({ open: 41, prs: [{ pr: "acme#1" }], focus: { pr: "widgets#9" } }, ui).focus.pr, "widgets#9");
});

test("queue caps at 8 rows and counts the rest", () => {
  const m = qb.model({ prs: Array.from({ length: 11 }, (_, i) => ({ pr: `acme#${i}` })) }, ui);
  assert.equal(m.prs.length, 8);
  assert.equal(m.more, 3);
  assert.equal(qb.model({ open: 45, prs: Array.from({ length: 40 }, (_, i) => ({ pr: `acme#${i}` })) }, ui).more, 37);
});

test("draw functions do not throw on full, empty or bad data", () => {
  for (const data of [FULL, {}, null, { focus: {}, prs: "x", log: "x" }, { ...FULL, focus: null }]) {
    assert.equal(qh.header(t, data, ui).length, 1);
    assert.equal(qb.side(t, data, ui).length, 1);
  }
  assert.equal(qh.chips, undefined);
});

const hookUi = (questions, links) => {
  const calls = { cards: [], links: [], locked: [] };
  return {
    calls,
    ui: {
      ...ui,
      locked: (a) => { calls.locked.push(a); return false; },
      questions,
      links,
      questionCard: (q, opts) => { calls.cards.push([q.id, opts]); return {}; },
      linkButton: (l, opts) => { calls.links.push([l.target, opts]); return {}; },
    },
  };
};

const QUIZ = { id: "Q7", text: "acme#2210 quiz: what closes the fee?", options: ["I'll answer"], lean: 1, sid: "s" };
const OTHER = { id: "Q8", text: "widgets#88 delta looks bad", options: [], lean: null, sid: "s" };
const LINKS = [
  { target: "https://slack.com/archives/C1/p1", label: "acme#2210 bot thread" },
  { target: "https://github.com/acme/acme/pull/2210/files", label: "diff" },
  { target: "https://github.com/acme/acme/pull/2210", label: "PR" },
  { target: "https://github.com/acme/acme/pull/22101", label: "other PR" },
  { target: "https://github.com/acme/widgets/pull/2210", label: "widgets PR" },
];

test("focus finds its own questions by the PR name in the text", () => {
  const { ui: hui } = hookUi([QUIZ, OTHER], LINKS);
  assert.deepEqual(qb.focusQuestions(qb.model(FULL, hui).focus, hui).map((q) => q.id), ["Q7"]);
});

test("side draws no card and no pinned link; approve stays locked while the focus question is open", () => {
  const { ui: hui, calls } = hookUi([QUIZ, OTHER], LINKS);
  qb.side(t, FULL, hui);
  assert.deepEqual([calls.cards, calls.links], [[], []]);
  assert.deepEqual(calls.locked, ["skip"]);
});

test("focus draws the script links of its row, never the pins", () => {
  const { ui: hui, calls } = hookUi([], LINKS);
  const row = {
    ...FULL.prs[2],
    links: [
      { label: "PR", target: "https://github.com/acme/acme/pull/2210" },
      { label: "PR thread", target: "https://m.slack.com/archives/C2/p2" },
      { label: "ABC-1", target: "https://linear.app/m/issue/ABC-1" },
      { label: "not a url", target: "/tmp/x" },
      null,
    ],
  };
  qb.side(t, { ...FULL, prs: [FULL.prs[0], FULL.prs[1], row] }, hui);
  assert.deepEqual(calls.links.map(([target]) => target), [
    "https://github.com/acme/acme/pull/2210",
    "https://m.slack.com/archives/C2/p2",
    "https://linear.app/m/issue/ABC-1",
  ]);
});

test("script links show without pins, not on other rows", () => {
  const { ui: hui, calls } = hookUi([], []);
  const prs = [{ ...FULL.prs[0], links: [{ label: "PR", target: "https://github.com/acme/acme/pull/2207" }] }, FULL.prs[1], { ...FULL.prs[2], links: [{ label: "PR", target: "https://github.com/acme/acme/pull/2210" }] }];
  qb.side(t, { ...FULL, prs }, hui);
  assert.deepEqual(calls.links.map(([target]) => target), ["https://github.com/acme/acme/pull/2210"]);
});

test("no question on the focus PR leaves approve to the host lock", () => {
  const { ui: hui, calls } = hookUi([OTHER], []);
  qb.side(t, FULL, hui);
  assert.deepEqual(calls.cards, []);
  assert.deepEqual(calls.locked, ["approve", "skip"]);
});

test("no focus or a bad PR name finds no question", () => {
  const { ui: hui, calls } = hookUi([QUIZ], LINKS);
  qb.side(t, { ...FULL, focus: null }, hui);
  assert.deepEqual([calls.cards, calls.links], [[], []]);
  assert.deepEqual(qb.focusQuestions({ pr: "weird pr" }, hui), []);
});

test("a question naming the same number in another repo is not the focus PR", () => {
  const twin = { id: "Q9", text: "widgets#2210 delta looks bad", sid: "s" };
  const { ui: hui } = hookUi([twin, { ...QUIZ, text: "#2210: what closes the fee?" }], []);
  assert.deepEqual(qb.focusQuestions(qb.model(FULL, hui).focus, hui).map((q) => q.id), ["Q7"]);
});

const steps = (data) => qb.flowSteps(qb.model(data, ui)).map((s) => `${s.label}:${s.status}`);

test("header rail follows the focus PR gates from its queue row", () => {
  assert.deepEqual(steps(FULL), ["bot:complete", "CI:complete", "threads:complete", "my review:in_progress", "approve:pending"]);
  const prs = [{ pr: "acme#2210", bot: "warn", ci: "error", threads: 2, human: "none", verdict: "author" }];
  assert.deepEqual(steps({ ...FULL, prs }), ["bot:in_progress", "CI:error", "threads:warn", "my review:in_progress", "approve:pending"]);
  const done = [{ pr: "acme#2210", bot: "ok", ci: "ok", threads: 0, human: "ok", verdict: "approved" }];
  assert.deepEqual(steps({ ...FULL, prs: done }).slice(3), ["my review:complete", "approve:complete"]);
  assert.deepEqual(steps({ open: 40, prs: [{ pr: "acme#1" }], focus: { pr: "widgets#9" } }), ["bot:pending", "CI:pending", "threads:pending", "my review:in_progress", "approve:pending"]);
  assert.deepEqual(steps({ ...FULL, focus: null }), []);
});

test("focus row comes from the whole queue, not only the shown rows", () => {
  const prs = Array.from({ length: 12 }, (_, i) => ({ pr: `acme#${i}`, bot: "ok", verdict: i < 3 ? "approved" : "review" }));
  const m = qb.model({ prs, focus: { pr: "acme#11" } }, ui);
  assert.equal(m.focus.row.pr, "acme#11");
  assert.equal(m.approved, 3);
});

test("queue mark tooltips say what each gate state means", () => {
  assert.equal(qb.markTip("bot", { state: "warn" }), "bot review verdict: LGTM on an older head");
  assert.equal(qb.markTip("human", { state: "error" }), "human reviews: changes requested");
  assert.equal(qb.markTip("ci", { state: "warn" }), "CI checks: running or needs a look");
  assert.equal(qb.markTip("human", { state: "" }), "human reviews: no result yet");
});

test("panel buttons carry a tooltip: the skill's own, else one per known action", () => {
  const m = qb.model({ buttons: [{ action: "approve", label: "approve" }, { action: "skip", label: "pass", tip: "own" }, { action: "zzz", label: "z" }] }, ui);
  assert.match(m.buttons[0].tip, /^approve the reviewed head/);
  assert.deepEqual(m.buttons.slice(1).map((b) => b.tip), ["own", ""]);
});
