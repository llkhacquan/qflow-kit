import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const STUB = `
const el = () => {
  const node = { texts: [], kids: [] };
  const add = (x) => (typeof x === "string" ? node.texts.push(x) : node.kids.push(x));
  const p = new Proxy(() => p, {
    get: (_, k) => (k === "then" ? undefined : k === "node" ? node : k === "when" ? (c, f) => (c ? f(p) : p) : k === "map" ? (f) => f(p)
      : k === "child" ? (x) => (add(x), p) : k === "children" ? (xs) => ((Array.isArray(xs) ? xs : [xs]).forEach(add), p) : () => p),
  });
  return p;
};
export const div = el, svg = el, image = el, h_flex = el, v_flex = el, Popup = { new: (_id, inner) => { const p = el(); p.node.kids.push(inner); return p; } };
`;
registerHooks({
  resolve: (spec, ctx, next) => (spec === "gpui-kit" || spec === "gpui-base" ? { url: `data:text/javascript,${encodeURIComponent(STUB)}`, shortCircuit: true } : next(spec, ctx)),
});
const { model, side, header } = await import("../mods/qboard/views/lead.js");

const NOW = Date.parse("2026-11-27T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const ask = { items: [{ kind: "q", id: "Q1", status: "open" }] };
const f = (task, status, board = null) => ({ sid: `sid-${task}`, task, status, board });

test("both mods carry the same lead view", () => {
  assert.equal(readFileSync(new URL("../mods/qboard/views/lead.js", import.meta.url), "utf8"), readFileSync(new URL("../mods/qheader/views/lead.js", import.meta.url), "utf8"));
});

const rowsOf = (m) => Object.fromEntries(m.groups.map((g) => [g.name, g.rows.map((r) => `${r.task}:${r.state}`)]));

test("full data: groups in state order, roster order for the rail, failed rows", () => {
  const followers = [
    f("a", "running", { panel: { title: "clip import", history: [{ at: ago(30), state: "working" }] } }),
    f("b", "busy", ask),
    f("c", "shell"),
    f("d", "idle"),
    f("e", "busy"),
    f("n", "needs-input"),
    f("x", "idle"),
    f("y", "weird"),
  ];
  const m = model({ group: "qflow", slot: "e", done: ["x", "gone"], failed: [{ task: "z", why: "CI red" }] }, { now: NOW, followers });
  assert.equal(m.group, "qflow");
  assert.deepEqual(m.groups.map((g) => g.name), ["asking", "working", "slot", "failed", "done"]);
  assert.deepEqual(rowsOf(m), {
    asking: ["b:asking", "n:asking"], working: ["a:working", "c:waiting", "d:idle", "y:unknown"], slot: ["e:slot"], failed: ["z:failed"], done: ["gone:done", "x:done"],
  });
  assert.deepEqual(m.roster.map((r) => `${r.task}:${r.state}`), ["a:working", "b:asking", "c:waiting", "d:idle", "e:slot", "n:asking", "x:done", "y:unknown", "gone:done", "z:failed"]);
  const a = m.groups[1].rows[0];
  assert.deepEqual([a.text, a.sub], ["clip import", "30m"]);
  assert.equal(m.groups[1].rows[1].sub, "waiting");
  assert.deepEqual(m.groups[3].rows[0], { sid: null, task: "z", state: "failed", text: "CI red", sub: "" });
});

test("empty groups are left out", () => {
  assert.deepEqual(model({ done: ["a"] }, { now: NOW, followers: [f("b", "busy")] }).groups.map((g) => g.name), ["working", "done"]);
});

test("asking beats slot; done and failed beat live state", () => {
  const m = model({ slot: "a", done: ["b"], failed: [{ task: "c", why: "boom" }, { task: "d" }] }, { now: NOW, followers: [f("a", "busy", ask), f("b", "busy", ask), f("c", "busy"), f("d", "busy", { panel: { title: "e2e run" } })] });
  assert.deepEqual(rowsOf(m), { asking: ["a:asking"], failed: ["c:failed", "d:failed"], done: ["b:done"] });
  assert.deepEqual(m.groups[1].rows.map((r) => [r.sid, r.text]), [["sid-c", "boom"], ["sid-d", "e2e run"]]);
});

test("a task both done and failed shows once, as failed", () => {
  const m = model({ done: ["z"], failed: [{ task: "z" }, { task: "z", why: "dup" }] }, { now: NOW, followers: [] });
  assert.equal(m.roster.length, 1);
  assert.deepEqual(rowsOf(m), { failed: ["z:failed"] });
});

test("ended followers drop out; a done one stays through data.done", () => {
  const m = model({ done: ["b"] }, { now: NOW, followers: [f("a", "ended"), f("b", "ended")] });
  assert.deepEqual(m.groups.flatMap((g) => g.rows.map((r) => `${r.task}:${r.state}:${r.sid}`)), ["b:done:null"]);
});

const hostUi = (qs, links, open = new Set()) => {
  const calls = { cards: [], buttons: [], toggled: [], strips: [] };
  return {
    calls,
    ui: {
      key: "k", now: NOW, focus() {},
      followers: [f("a", "busy", ask), f("b", "busy")],
      links: links.own,
      questionsOf: (sid) => qs[sid] ?? [],
      linksOf: (sid) => links[sid] ?? [],
      questionCard: (q, opts) => (calls.cards.push([q.sid, q.id, opts]), {}),
      linkButton: (l, opts) => (calls.buttons.push([l.sid ?? "own", l.target, opts]), {}),
      stripOpen: (sid) => open.has(sid),
      toggleStrip: (sid) => calls.toggled.push(sid),
      linkStrip: (sid) => (calls.strips.push(sid), {}),
    },
  };
};

test("side draws each follower's questions and a link count chip, never the lead's own links", () => {
  const { ui, calls } = hostUi(
    { "sid-a": [{ id: "Q1", sid: "sid-a" }, { id: "Q2", sid: "sid-a" }] },
    { own: [{ target: "/p/plan.html", label: "plan" }], "sid-b": [{ target: "https://x/pr/1", label: "PR", sid: "sid-b" }] },
  );
  side({}, {}, ui);
  assert.deepEqual(calls.cards, [["sid-a", "Q1", undefined], ["sid-a", "Q2", undefined]]);
  assert.deepEqual([calls.buttons, calls.strips], [[], []]);
});

test("an opened follower count chip draws that follower's strip under its row", () => {
  const { ui, calls } = hostUi({}, { "sid-b": [{ target: "https://x/pr/1", label: "PR", sid: "sid-b" }] }, new Set(["sid-b"]));
  side({}, {}, ui);
  assert.deepEqual(calls.strips, ["sid-b"]);
});

test("side on an older host (no question or link hooks) draws rows only and never throws", () => {
  assert.doesNotThrow(() => side({}, {}, { key: "k", now: NOW, focus() {}, followers: [f("a", "busy", ask)], questionsOf: () => [{ id: "Q1" }], links: [{ target: "x" }], linksOf: () => [{ target: "y" }] }));
});

test("rows without a session (done or failed from data) ask the host for nothing", () => {
  const { ui, calls } = hostUi({}, {});
  ui.followers = [];
  side({}, { done: ["x"], failed: [{ task: "y" }] }, ui);
  assert.deepEqual(calls, { cards: [], buttons: [], toggled: [], strips: [] });
});

test("empty and bad data draw empty, never throw", () => {
  for (const [data, ctx] of [[{}, {}], [null, undefined], ["x", { followers: "no" }], [{ done: "x", failed: [null, 3, { why: "w" }], slot: 7 }, { followers: [null, 1, {}] }]]) {
    const m = model(data, ctx);
    assert.ok(Array.isArray(m.groups) && Array.isArray(m.roster));
    assert.doesNotThrow(() => side({}, data, { key: "k", now: NOW, focus() {}, followers: ctx?.followers }));
    assert.doesNotThrow(() => header({}, data, { now: NOW, followers: ctx?.followers }));
  }
  assert.deepEqual(model({}, { now: NOW }).roster, []);
  assert.deepEqual(header({}, {}, { now: NOW, followers: [] }), []);
  const bad = model({ slot: 7 }, { now: NOW, followers: [{ sid: "abcdef0123", board: { panel: { history: [{ at: "nope", state: "working" }, null] } } }] });
  assert.equal(bad.age, "");
  assert.equal(bad.groups[0].rows[0].task, "abcdef01");
  assert.deepEqual(model({}, { now: NOW, followers: [{ status: "busy" }] }).groups, [], "no task and no sid => no row");
});

test("header: one rail row while any follower shows, age from the first follower start", () => {
  const followers = [f("a", "busy", { panel: { history: [{ at: ago(30), state: "working" }, { at: ago(5), state: "idle" }] } }), f("b", "busy", { panel: { history: [{ at: ago(100), state: "working" }] } })];
  assert.equal(model({}, { now: NOW, followers }).age, "1h40m");
  assert.equal(header({}, {}, { key: "k", now: NOW, followers }).length, 1);
  assert.equal(header({}, { done: ["x"] }, { key: "k", now: NOW, followers: [] }).length, 1);
  assert.equal(model({ done: ["x"] }, { now: NOW, followers: [] }).age, "");
  assert.equal(model({}, { now: NOW, followers: [...followers, f("old", "ended", { panel: { history: [{ at: ago(600), state: "working" }] } })] }).age, "1h40m", "ended follower has no step, so no age");
});

const doneGroup = (data, followers = []) => model(data, { now: NOW, followers }).groups.find((g) => g.name === "done");

test("done group keeps the 5 newest and counts the rest", () => {
  const tasks = (n) => Array.from({ length: n }, (_, i) => `t${i}`);
  assert.equal(doneGroup({ done: [] }), undefined);
  for (const [n, shown, more] of [[5, ["t4", "t3", "t2", "t1", "t0"], 0], [6, ["t5", "t4", "t3", "t2", "t1"], 1], [16, ["t15", "t14", "t13", "t12", "t11"], 11]]) {
    const g = doneGroup({ done: tasks(n) });
    assert.deepEqual([g.rows.map((r) => r.task), g.more, g.total], [shown, more, n], `${n} done`);
  }
});

test("done rows order by finish time, untimed ones after, and show how long ago", () => {
  const g = doneGroup({ done: ["old", { task: "b", at: ago(120) }, { task: "a", at: ago(10) }, { task: "c", at: ago(0.5) }, "older"] }, [f("b", "ended"), f("a", "idle")]);
  assert.deepEqual(g.rows.map((r) => [r.task, r.sub]), [["c", "now"], ["a", "10m ago"], ["b", "2h ago"], ["older", ""], ["old", ""]]);
  assert.equal(g.rows[1].sid, "sid-a", "a live done follower keeps its row and focus");
});

test("done entries: a repeated task keeps its last entry, bad ones dropped, a bad time shows no age", () => {
  const g = doneGroup({ done: ["x", { task: "y", at: "nope" }, { task: "x", at: ago(5) }, { at: ago(1) }, null] });
  assert.deepEqual(g.rows.map((r) => [r.task, r.sub]), [["x", "5m ago"], ["y", ""]]);
});

const texts = (p) => (p?.node ? [...p.node.texts, ...p.node.kids.flatMap(texts)] : []);

test("side shows the done total and an 'and N more' row only past the cap", () => {
  const draw = (n) => side({}, { done: Array.from({ length: n }, (_, i) => `t${i}`) }, { key: "k", now: NOW, focus() {}, followers: [] }).flatMap(texts);
  const seven = draw(7);
  assert.ok(seven.includes("done 7") && seven.includes("and 2 more"));
  assert.ok(!seven.includes("t1") && seven.includes("t2"));
  assert.ok(!draw(5).some((x) => x.startsWith("and ")));
});
