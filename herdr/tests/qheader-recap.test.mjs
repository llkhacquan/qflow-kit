import { test } from "node:test";
import assert from "node:assert/strict";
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
const { awayTracker, nextLine, parseRecap, projectDir, scriptRecap, stepLine, transcriptTail } = await import("../mods/qheader/recap.js");

const MIN = 60 * 1000;
const T0 = Date.parse("2026-11-28T10:00:00Z");

const taskFlow = {
  title: "abc-120 cache-lock",
  status: "in_progress",
  sections: [],
  view: "task-flow",
  data: {
    pr: "https://github.com/o/r/pull/1083",
    phases: [
      { label: "ticket", status: "complete" },
      { label: "work", status: "complete" },
      { label: "review", status: "in_progress" },
      { label: "merge", status: "pending" },
    ],
    rounds: { n: 2, max: 4 },
    gates: [{ name: "bot", state: "ok", detail: "LGTM" }, { name: "CI", state: "ok", detail: "green, 12 checks" }],
  },
};

const board = (extra = {}) => ({ panel: taskFlow, items: [], links: [], ...extra });

test("task-flow panel with an open question: step facts, then the oldest open question", () => {
  const b = board({
    items: [
      { kind: "q", id: "Q6", text: "newer", status: "open", at: "2026-11-28T10:20:00Z" },
      { kind: "q", id: "Q4", text: "answered", status: "answered", at: "2026-11-28T09:00:00Z" },
      { kind: "q", id: "Q5", text: "Rebase or\nwait?", status: "open", at: "2026-11-28T10:10:00Z" },
    ],
  });
  assert.deepEqual(scriptRecap(b, taskFlow, T0, "idle"), ["review, round 2/4, bot LGTM, CI green", "needs you: Q5 Rebase or wait?"]);
});

test("task-flow panel with no question: newest link added while away, else the status", () => {
  const links = [
    { target: "a", label: "old plan", at: "2026-11-28T09:00:00Z" },
    { target: "b", label: "PR #1083", at: "2026-11-28T10:05:00Z" },
    { target: "c", label: "review report", at: "2026-11-28T10:30:00Z" },
  ];
  assert.equal(scriptRecap(board({ links }), taskFlow, T0, "idle")[1], "new: review report");
  assert.equal(nextLine(board({ links: links.slice(0, 1) }), T0, "working"), "running");
  assert.equal(nextLine(board(), T0, "idle"), "running");
  assert.equal(nextLine({ panel: { status: "complete" } }, T0, "idle"), "done");
  assert.equal(nextLine({}, T0, "blocked"), "needs you");
});

test("no panel: no script recap", () => {
  assert.equal(scriptRecap({ items: [] }, null, T0, "idle"), null);
});

test("step line from plain sections, then the title", () => {
  const panel = {
    title: "bench",
    sections: [
      { type: "steps", items: [{ label: "setup", status: "complete" }, { label: "run 3 of 5", status: "in_progress" }] },
      { type: "kv", rows: [["p50", "31ms"], ["p99", "80ms"]] },
      { type: "badge", items: [{ text: "x" }] },
    ],
  };
  assert.equal(stepLine(panel), "run 3 of 5, p50 31ms, p99 80ms");
  assert.equal(stepLine({ title: "only a title", sections: [] }), "only a title");
  assert.equal(stepLine({ title: "t", sections: [{ type: "progress", label: "sync", value: 3, max: 5 }] }), "sync 3/5");
  assert.equal(stepLine({ title: "t", sections: [{ type: "progress", label: "tlc", value: 3, max: 5, status: "complete" }] }), "tlc done");
  assert.equal(stepLine({ title: "t", sections: [{ type: "progress", label: "tlc", status: "error" }] }), "tlc failed");
});

test("long lines are cut", () => {
  const b = board({ items: [{ kind: "q", id: "Q1", text: "x".repeat(300), status: "open", at: "2026-11-28T10:00:00Z" }] });
  const [, line2] = scriptRecap(b, taskFlow, T0, "idle");
  assert.equal(line2.length, 120);
  assert.ok(line2.endsWith("…"));
});

test("away tracker: a focus after 30+ min away shows the recap once", () => {
  const away = awayTracker();
  assert.equal(away.see("p1", true, T0), null, "first sight never recaps");
  assert.equal(away.see("p1", false, T0 + MIN), null);
  assert.equal(away.see("p1", true, T0 + 31 * MIN), T0 + MIN);
  assert.equal(away.see("p1", true, T0 + 32 * MIN), null, "staying focused does not repeat it");
});

test("away tracker: a gap under 30 min shows nothing", () => {
  const away = awayTracker();
  away.see("p1", true, T0);
  away.see("p1", false, T0 + MIN);
  assert.equal(away.see("p1", true, T0 + 30 * MIN), null);
  away.see("p1", false, T0 + 31 * MIN);
  assert.equal(away.see("p1", true, T0 + 61 * MIN), T0 + 31 * MIN);
});

test("away tracker: no tick for 30+ min while focused counts as away (sleep, closed copy)", () => {
  const away = awayTracker();
  away.see("p3", true, T0);
  assert.equal(away.see("p3", true, T0 + MIN), null);
  assert.equal(away.see("p3", true, T0 + 40 * MIN), T0 + MIN);
  assert.equal(away.see("p3", true, T0 + 40 * MIN + 1000), null);
});

test("away tracker: unfocused ticks keep the first leave time", () => {
  const away = awayTracker();
  away.see("p4", true, T0);
  away.see("p4", false, T0 + MIN);
  away.see("p4", false, T0 + 20 * MIN);
  assert.equal(away.see("p4", true, T0 + 35 * MIN), T0 + MIN);
});

test("away tracker: a pane first seen unfocused counts from first sight", () => {
  const away = awayTracker();
  away.see("p2", false, T0);
  assert.equal(away.see("p2", true, T0 + 45 * MIN), T0);
});

test("transcript tail keeps user and assistant text, drops tools and meta", () => {
  const lines = [
    { type: "user", message: { content: "fix the lock" }, uuid: "u1" },
    { type: "assistant", message: { content: [{ type: "text", text: "Found it." }, { type: "tool_use", name: "Bash" }] }, uuid: "a1" },
    { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] }, uuid: "u2" },
    { type: "user", isMeta: true, message: { content: "meta" }, uuid: "u3" },
    { type: "user", message: { content: "<command-name>/follow</command-name>" }, uuid: "u4" },
    { type: "summary", summary: "x" },
    { type: "assistant", message: { content: [{ type: "text", text: "Landed\nabc123." }] }, uuid: "a2" },
  ].map((l) => JSON.stringify(l)).join("\n") + "\n{broken";
  assert.deepEqual(transcriptTail(lines), [
    { who: "user", text: "fix the lock", uuid: "u1" },
    { who: "assistant", text: "Found it.", uuid: "a1" },
    { who: "assistant", text: "Landed abc123.", uuid: "a2" },
  ]);
  assert.equal(transcriptTail(lines, 1).length, 1);
});

test("haiku reply: 2 lines, list marks stripped, each cut to 70", () => {
  assert.deepEqual(parseRecap(`- Landed the fix\n\n2. Waits on ${"y".repeat(90)}\nthird`), ["Landed the fix", `Waits on ${"y".repeat(60)}…`]);
  assert.deepEqual(parseRecap(""), []);
});

test("project dir follows claude's folder naming", () => {
  assert.equal(projectDir("/home/u/src/qflow/worktree/session-recap"), "-home-u-src-qflow-worktree-session-recap");
  assert.equal(projectDir("/a/b.c_d"), "-a-b-c-d");
});
