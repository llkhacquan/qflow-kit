import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const STUB = `
const el = () => {
  const p = new Proxy(() => p, {
    get: (_, k) => (k === "then" ? undefined : k === "when" ? (c, f) => (c ? f(p) : p) : k === "map" ? (f) => f(p) : k === "child" ? (x) => (typeof x === "string" && globalThis.texts?.push(x), p) : () => p),
  });
  return p;
};
export const div = el, svg = el, image = el, h_flex = el, v_flex = el, Popup = { new: el };
`;
registerHooks({
  resolve: (spec, ctx, next) => (spec === "gpui-kit" || spec === "gpui-base" ? { url: `data:text/javascript,${encodeURIComponent(STUB)}`, shortCircuit: true } : next(spec, ctx)),
});
const view = await import("../mods/qboard/views/pr-babysit.js");
const { model, durLabel } = view;

const t = { border: "B", foreground: "F", dim: "D", muted: "M", accent: "A", background: "G", input: "I", raised: "R", ansi1: "red", ansi2: "green", ansi3: "yellow", ansi4: "blue" };
const ui = { key: "k", now: Date.parse("2026-11-27T10:00:00Z"), spin: false, press() {}, locked: () => false, open() {}, focus() {}, followers: [] };

const full = {
  pr: "acme#1042", head: "4be1c07aa", round: 3, stage: "wait",
  rounds: [{ n: 1, comments: 4, ci_fail: 0, slack: 0 }, { n: 2, comments: 2, ci_fail: 1, slack: 1 }],
  checks: [
    { name: "build", state: "pass", dur: 72 },
    { name: "secscan", state: "skipped", dur: 1, detail: "skipped" },
    { name: "docs", state: "skipped", detail: "neutral" },
    { name: "deploy", state: "pending", dur: 5, detail: "queued" },
    { name: "e2e", state: "pending", dur: 120 },
    { name: "test", state: "fail", dur: 182, log_tail: "noise\n--- FAIL: TestFeeZero (0.00s)\n\nfee_test.go:31: got 1, want 0\nFAIL" },
  ],
  reviewers: [
    { who: "bot", state: "pending", since: "" },
    { who: "dana", state: "commented", since: "2026-11-27T09:40:00Z" },
    { who: "amy", state: "approved", since: "2026-11-27T08:00:00Z" },
    { who: "joe", state: "changes", since: "2026-11-27T09:00:00Z" },
  ],
};

test("both mods carry the same pr-babysit view file", () => {
  assert.equal(readFileSync(new URL("../mods/qboard/views/pr-babysit.js", import.meta.url), "utf8"), readFileSync(new URL("../mods/qheader/views/pr-babysit.js", import.meta.url), "utf8"));
});

test("full data: stage lit, current round added, checks fail first with the failing tail, reviewers with age", () => {
  const m = model(full, ui);
  assert.equal(m.head, "4be1c07");
  assert.deepEqual(m.stages.map((s) => s.live), [true, false, false, false]);
  assert.deepEqual(m.rounds, [
    { n: 1, text: "4 comments", sub: "CI ok", live: false },
    { n: 2, text: "2 comments", sub: "1 CI fail 1 Slack", live: false },
    { n: 3, text: "waiting", sub: "", live: true },
  ]);
  assert.deepEqual(m.checks.map((c) => [c.name, c.tone, c.detail || c.dur]), [["test", "fail", "3m02s"], ["deploy", "running", "queued"], ["e2e", "running", "2m00s so far"], ["build", "pass", "1m12s"]]);
  assert.deepEqual(m.skipped, ["secscan", "docs (neutral)"]);
  view.side(t, full, ui);
  globalThis.texts = [];
  view.side(t, { checks: [{ name: "lint", state: "skipped", detail: "skipped" }, { name: "docs", state: "skipped", detail: "neutral" }] }, ui);
  assert.ok(globalThis.texts.includes("2 skipped: lint, docs (neutral)"), globalThis.texts.join(" | "));
  globalThis.texts = undefined;
  assert.deepEqual(m.failTail, ["--- FAIL: TestFeeZero (0.00s)", "fee_test.go:31: got 1, want 0", "FAIL"]);
  assert.deepEqual(m.reviewers.map((r) => [r.who, r.tone, r.label, r.age]), [
    ["bot", "waiting", "pending", ""], ["dana", "muted", "commented", "20m"], ["amy", "approved", "approved", "2h"],
    ["joe", "changes_requested", "changes requested", "1h"],
  ]);
});

test("empty data draws nothing and never throws", () => {
  const m = model({}, ui);
  assert.deepEqual([m.pr, m.head, m.round, m.stage, m.rounds, m.checks, m.skipped, m.failTail, m.reviewers, m.queue, m.inStep], ["", "", null, null, [], [], [], [], [], [], ""]);
  assert.deepEqual(view.header(t, {}, ui), []);
  assert.equal(view.chips, undefined);
  assert.equal(view.side(t, {}, ui).length, 1);
});

test("partial data: script keys only, before the model sent a stage", () => {
  const m = model({ head: "abc", checks: [{ name: "lint", state: "pass" }] }, ui);
  assert.equal(m.stage, null);
  assert.deepEqual(m.rounds, []);
  assert.deepEqual(m.checks, [{ name: "lint", state: "pass", tone: "pass", detail: "", dur: "", tail: [] }]);
  assert.deepEqual(view.header(t, { head: "abc", checks: [{ name: "lint", state: "pass" }] }, ui), []);
});

test("bad types and unknown states draw dim, never throw", () => {
  for (const data of [null, undefined, 3, "x", [], { rounds: "x", checks: {}, reviewers: 7, round: "3", stage: "boom", pr: {}, head: 5, comments: 4, since: {} }]) {
    const m = model(data, ui);
    assert.equal(m.stage, null);
    assert.equal(m.round, null);
    view.header(t, data, ui);
    view.side(t, data, ui);
  }
  const m = model({ checks: [null, { name: "x", state: "weird", dur: -1, log_tail: 5 }, { state: "fail" }], reviewers: [{ who: "bob", state: "lost", since: "nope" }, {}], rounds: [null, { n: "1", comments: "3" }], head: 5 }, ui);
  assert.deepEqual(m.checks, [{ name: "x", state: null, tone: null, detail: "", dur: "", tail: [] }]);
  assert.deepEqual(m.reviewers, [{ who: "bob", tone: null, label: "lost", age: "" }]);
  assert.deepEqual(m.rounds, [{ n: null, text: "", sub: "", live: false }]);
  assert.equal(m.head, "5");
});

const queueData = {
  round: 3, stage: "found", since: "2026-11-27T09:54:00Z",
  comments: [
    { who: "bot", where: "fee.go:42", text: "name says gross, value is net", decision: "fix", state: "fixed" },
    { who: "dana", where: "fee.go:88", text: "why banker's rounding here?", decision: "discuss", q: "Q9" },
    { who: "slack", where: "thread", text: "can we ship today?", decision: "reply", state: "draft" },
    null, { decision: "fix" }, { who: "bob", decision: "maybe" },
  ],
};

const askUi = (questions, links = []) => {
  const cards = [];
  const buttons = [];
  return {
    cards, buttons,
    ui: { ...ui, questions, links, questionCard: (q, opts) => (cards.push([q.id, opts]), {}), linkButton: (l, opts) => (buttons.push([l.target, opts]), {}) },
  };
};

test("comment rows: decision tone, settled rows muted, rows without who or text dropped", () => {
  const m = model(queueData, ui);
  assert.deepEqual(m.queue.map((r) => [r.who, r.decision, r.tone, r.settled, r.q]), [
    ["bot", "fix", "muted", true, ""], ["dana", "discuss", "warn", false, "Q9"], ["slack", "reply", "info", false, ""], ["bob", null, null, false, ""],
  ]);
});

test("side draws no card and no link: they sit in the shared blocks; a row waiting on an open question names it", () => {
  const comments = [...queueData.comments, { who: "kim", text: "split this?", decision: "fix", q: "Q12" }];
  const { cards, buttons, ui: u } = askUi([{ id: "Q9", sid: "s" }, { id: "Q11", sid: "s" }, { id: "Q12", sid: "s" }], [{ target: "https://github.com/x/y/pull/1", label: "PR" }]);
  globalThis.texts = [];
  view.side(t, { comments }, u);
  const drawn = globalThis.texts;
  globalThis.texts = undefined;
  assert.deepEqual([cards, buttons], [[], []]);
  assert.ok(drawn.includes("discuss Q9"));
  assert.ok(drawn.includes("Q12"));
  assert.ok(!drawn.includes("Q11"));
});

test("a row naming a closed question gets no marker", () => {
  const { ui: u } = askUi([]);
  globalThis.texts = [];
  view.side(t, { comments: [{ who: "kim", text: "split?", decision: "fix", q: "Q12" }] }, u);
  const drawn = globalThis.texts;
  globalThis.texts = undefined;
  assert.ok(!drawn.includes("Q12"));
});

test("older host without the hook: no claims, side still draws", () => {
  assert.equal(view.side(t, queueData, { ...ui, questions: [{ id: "Q9" }], links: [{ target: "x" }] }).length, 1);
});

test("header: step rail done, current, pending; open discuss marks the step; time in step from since", () => {
  const m = model(queueData, ui);
  assert.deepEqual(m.stages.map((s) => s.step), ["done", "warn", "pending", "pending"]);
  assert.equal(m.inStep, "6m in step");
  assert.deepEqual(model({ ...queueData, comments: [] }, ui).stages.map((s) => s.step), ["done", "current", "pending", "pending"]);
  assert.equal(model({ stage: "fix" }, ui).inStep, "");
  assert.equal(view.header(t, queueData, ui).length, 1);
  assert.equal(view.header(t, { round: 1 }, ui).length, 1);
});

test("durLabel: seconds, strings as given, pending says so far", () => {
  assert.deepEqual([durLabel(34), durLabel(72), durLabel("1m12s"), durLabel(90, true), durLabel(null), durLabel(NaN)], ["34s", "1m12s", "1m12s", "1m30s so far", "", ""]);
});
