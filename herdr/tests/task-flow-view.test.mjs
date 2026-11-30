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
const qb = (await import("../mods/qboard/views/index.js")).VIEWS["task-flow"];
const qh = (await import("../mods/qheader/views/index.js")).VIEWS["task-flow"];
const { model } = qb;
const t = { border: "B", foreground: "F", dim: "D", muted: "M", accent: "A", input: "I", raised: "R", ansi1: "red", ansi2: "green", ansi3: "yellow", ansi4: "blue" };
const ui = { key: "k", now: 0, spin: false, press() {}, locked: () => false, open() {}, focus() {}, followers: [] };

const full = {
  ticket: "ABC-1234",
  pr: "https://github.com/o/r/pull/1042",
  phases: [
    { label: "ticket", status: "complete", note: "ABC-1234", at: "2026-11-27T10:00:00Z" },
    { label: "work", status: "complete", note: "3 commits", at: "2026-11-27T10:09:30Z" },
    { label: "review 2/4", status: "in_progress", note: "bot round 2", at: "2026-11-27T11:31:00Z" },
    { label: "merge", status: "pending" },
  ],
  gates: [
    { name: "CI", state: "ok", detail: "green, 6/6 checks" },
    { name: "bot", state: "wait", detail: "LGTM with 1 open thread" },
    { name: "human", state: "fail", detail: "changes requested" },
    { name: "conflicts", state: "none", detail: "" },
  ],
  rounds: { n: 2, max: 4 },
  buttons: [{ action: "retry-ci", label: "retry CI", context: { run: "123" } }, { label: "no action" }],
};

test("both mods carry the same task-flow view file", () => {
  assert.equal(readFileSync(new URL("../mods/qboard/views/task-flow.js", import.meta.url), "utf8"), readFileSync(new URL("../mods/qheader/views/task-flow.js", import.meta.url), "utf8"));
});

test("full data: phases with offsets from the first start, current phase, gates, rounds, buttons", () => {
  const m = model(full);
  assert.equal(m.ticket, "ABC-1234");
  assert.deepEqual(m.pr, { label: "#1042", url: full.pr });
  assert.deepEqual(m.phases.map((p) => [p.label, p.status, p.note, p.when]), [
    ["ticket", "complete", "ABC-1234", "0m"],
    ["work", "complete", "3 commits", "9m"],
    ["review 2/4", "in_progress", "bot round 2", "1h31m"],
    ["merge", "pending", "", ""],
  ]);
  assert.equal(m.current, 2);
  assert.equal(m.done, 2);
  assert.deepEqual(m.gates.map((g) => [g.name, g.tone, g.short]), [["CI", "ok", "green"], ["bot", "warn", "LGTM with 1 ope…"], ["human", "error", "changes request…"], ["conflicts", "muted", ""]]);
  assert.deepEqual(m.rounds, { n: 2, max: 4 });
  assert.equal(m.gates[1].detail, "LGTM with 1 open thread");
  assert.equal(model({ pr: 1, gates: [{ name: "CI", detail: "sixteen chars ok, rest" }] }).gates[0].short, "sixteen chars ok");
  assert.deepEqual(m.buttons, [{ action: "retry-ci", label: "retry CI", context: { run: "123" } }]);
});

test("empty and junk data draw as empty, never throw", () => {
  const junkData = [undefined, null, {}, [], "x", 5, { phases: "x", gates: {}, rounds: [], buttons: "x", pr: {}, ticket: {} }];
  for (const junk of junkData) {
    assert.deepEqual(qh.header(t, junk, ui), []);
    assert.deepEqual(qh.chips(t, junk, ui), []);
    assert.equal(qb.side(t, junk, ui).length, 1);
  }
  const empty = { ticket: "", pr: null, phases: [], current: -1, done: 0, gates: [], rounds: null, buttons: [], blocked: {} };
  for (const junk of [undefined, null, {}, [], "x", 5, { phases: "x", gates: {}, rounds: [], buttons: "x", pr: {}, ticket: {} }]) {
    assert.deepEqual(model(junk), empty);
  }
});

test("before a PR: rail only, gates and rounds wait for pr", () => {
  const m = model({ phases: full.phases, gates: full.gates, rounds: full.rounds });
  assert.equal(m.pr, null);
  assert.deepEqual(m.gates, []);
  assert.equal(m.rounds, null);
  assert.equal(m.phases.length, 4);
});

test("partial and bad values: unknown states dim, bad times blank, error phase is current when none runs", () => {
  const m = model({
    pr: 1042,
    phases: [{ label: "work", status: "complete", at: "nope" }, { label: 7, status: "weird", at: 1000 }, null, { label: "gate", status: "error", at: 121000 }],
    gates: [{ name: "CI", state: "green" }, "x", { state: "ok" }],
    rounds: { n: 1, max: 0 },
  });
  assert.deepEqual(m.pr, { label: "#1042", url: null });
  assert.deepEqual(m.phases.map((p) => [p.label, p.status, p.when]), [["work", "complete", ""], ["7", "", "0m"], ["gate", "error", "2m"]]);
  assert.equal(m.current, 2);
  assert.deepEqual(m.gates.map((g) => [g.name, g.tone]), [["CI", null]]);
  assert.deepEqual(m.rounds, { n: 1, max: null });
  assert.equal(model({ pr: "#7" }).pr.label, "#7");
  assert.deepEqual(model({ pr: "https://example.com/x" }).pr, { label: "PR", url: "https://example.com/x" });
  assert.deepEqual(model({ pr: "draft" }).pr, { label: "draft", url: null });
  assert.equal(model({ rounds: { n: "2" }, pr: 1 }).rounds, null);
});

test("header: one step rail row, no gate chips; open PR chip only for a URL", () => {
  assert.equal(qh.header(t, full, ui).length, 1);
  assert.equal(qh.header(t, { phases: full.phases, gates: full.gates }, ui).length, 1);
  assert.equal(qh.header(t, {}, ui).length, 0);
  assert.equal(qh.chips(t, full, ui).length, 1);
  assert.equal(qh.chips(t, { pr: 1042 }, ui).length, 0);
  for (const d of [full, {}, null, { pr: 7, rounds: { n: 1 } }]) assert.equal(qb.side(t, d, ui).length, 1);
});

const fakeUi = (questions, links) => {
  const cards = [];
  const buttonsDrawn = [];
  return {
    ...ui,
    questions,
    links,
    questionCard: (q, opts) => (cards.push([q.id, opts]), q.id),
    linkButton: (l, opts) => (buttonsDrawn.push([l.target, opts]), l.target),
    cards,
    buttonsDrawn,
  };
};

test("side draws no card and no link chip: the shared blocks place them", () => {
  const u = fakeUi([{ id: "Q7", sid: "s" }, { id: "Q8", sid: "s" }], [{ target: "/p/plan.html" }, { target: "https://github.com/o/r/pull/1" }]);
  assert.equal(qb.side(t, full, u).length, 1);
  assert.deepEqual([u.cards, u.buttonsDrawn], [[], []]);
});

test("blocked chip: named gate, named phase, else the current phase", () => {
  const m = model({ ...full, blocked: { Q7: "bot", Q8: "Merge", Q9: "nowhere", Q10: "review", bad: "x", Q11: 3 } });
  assert.deepEqual(m.blocked, { Q7: "bot", Q8: "Merge", Q9: "nowhere", Q10: "review" });
  assert.deepEqual([...qb.blockMarks(model({ ...full, blocked: { Q7: "merge gate" } }), ["Q7"]).phases], [[3, ["Q7"]]]);
  const marks = qb.blockMarks(m, ["Q7", "Q8", "Q9", "Q10", "Q12"]);
  assert.deepEqual([...marks.gates], [[1, ["Q7"]]]);
  assert.deepEqual([...marks.phases], [[3, ["Q8"]], [2, ["Q9", "Q10", "Q12"]]]);
});

test("blocked chip with no running phase: first unfinished phase, none when all done", () => {
  const phases = [{ label: "a", status: "complete" }, { label: "b", status: "pending" }];
  assert.deepEqual([...qb.blockMarks(model({ phases }), ["Q1"]).phases], [[1, ["Q1"]]]);
  assert.deepEqual([...qb.blockMarks(model({ phases: [phases[0]] }), ["Q1"]).phases], []);
});

test("header time in step: from the current phase start", () => {
  const now = Date.parse("2026-11-27T11:37:00Z");
  assert.equal(qb.stepAge(model(full), full, now), "6m in step");
  assert.equal(qb.stepAge(model(full), full, Date.parse("2026-11-27T11:31:20Z")), "now in step");
  const noAt = { phases: [{ label: "a", status: "in_progress" }] };
  assert.equal(qb.stepAge(model(noAt), noAt, now), "");
  const idle = { phases: [{ label: "a", status: "pending", at: "2026-11-27T10:00:00Z" }] };
  assert.equal(qb.stepAge(model(idle), idle, now), "");
});

test("header needs-a-person marks: blocked phase, gate block on the current phase", () => {
  assert.deepEqual([...qb.needMarks(model(full))], []);
  assert.deepEqual([...qb.needMarks(model({ ...full, blocked: { Q7: "merge" } }))], [3]);
  assert.deepEqual([...qb.needMarks(model({ ...full, blocked: { Q7: "bot" } }))], [2]);
  assert.deepEqual([...qb.needMarks(model({ ...full, blocked: { Q7: "elsewhere" } }))], [2]);
  const idle = { ...full, phases: [{ label: "work", status: "complete" }, { label: "merge", status: "pending" }], blocked: { Q7: "bot" } };
  assert.deepEqual([...qb.needMarks(model(idle))], [1]);
});

test("auto gates from the watch script: same name replaces the model row in place, new names append", () => {
  const m = model({
    ...full,
    auto_gates: [{ name: "ci", state: "fail", detail: "1 failed: lint" }, { name: "deploy", state: "wait", detail: "2 running" }, { state: "ok" }],
  });
  assert.deepEqual(m.gates.map((g) => [g.name, g.tone, g.detail]), [
    ["ci", "error", "1 failed: lint"],
    ["bot", "warn", "LGTM with 1 open thread"],
    ["human", "error", "changes requested"],
    ["conflicts", "muted", ""],
    ["deploy", "warn", "2 running"],
  ]);
  assert.deepEqual(model({ pr: 1, auto_gates: [{ name: "CI", state: "ok", detail: "green" }] }).gates.map((g) => g.name), ["CI"]);
  assert.deepEqual(model({ auto_gates: [{ name: "CI", state: "ok" }] }).gates, []);
  assert.deepEqual(model({ ...full, auto_gates: "x" }).gates.length, 4);
});

test("blocked chip on an auto gate name", () => {
  const m = model({ ...full, auto_gates: [{ name: "deploy", state: "wait" }], blocked: { Q7: "Deploy", Q8: "CI" } });
  assert.deepEqual([...qb.blockMarks(m, ["Q7", "Q8"]).gates], [[4, ["Q7"]], [0, ["Q8"]]]);
});
