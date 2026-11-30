import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import * as header from "../mods/qheader/format.js";
import * as board from "../mods/qboard/format.js";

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
const qbViews = (await import("../mods/qboard/views/index.js")).VIEWS;
const qhViews = (await import("../mods/qheader/views/index.js")).VIEWS;
const kit = await import("../mods/qboard/views/kit.js");

const t = { border: "B", foreground: "F", dim: "D", muted: "M", accent: "A", input: "I", raised: "R", ansi1: "red", ansi2: "green", ansi3: "yellow", ansi4: "blue" };
const ui = { key: "k", now: 0, spin: false, press() {}, locked: () => false, open() {}, focus() {}, followers: [] };

test("both mods carry byte-equal kit.js and index.js and the same view names", () => {
  for (const file of ["kit.js", "index.js"]) {
    assert.equal(readFileSync(new URL(`../mods/qboard/views/${file}`, import.meta.url), "utf8"), readFileSync(new URL(`../mods/qheader/views/${file}`, import.meta.url), "utf8"), file);
  }
  assert.deepEqual(Object.keys(qbViews).sort(), Object.keys(qhViews).sort());
});

test("viewModule finds a registered view and nothing for unknown, empty or inherited names", () => {
  assert.equal(board.viewModule(qbViews, "demo"), qbViews.demo);
  assert.equal(header.viewModule(qhViews, "demo"), qhViews.demo);
  for (const name of ["nope", "", null, "constructor", "toString"]) assert.equal(board.viewModule(qbViews, name), null);
});

test("panelOf shows a view-only panel and hides one that holds only history", () => {
  for (const f of [board, header]) {
    assert.equal(f.viewOf(f.panelOf({ panel: { sections: [], view: "demo" } })), "demo");
    assert.equal(f.panelOf({ panel: { sections: [], history: [{ at: "x", state: "idle" }] } }), null);
    assert.equal(f.panelOf({ panel: { sections: [], data: { k: 1 } } }), null);
    assert.equal(f.viewOf({ view: 3 }), null);
  }
});

test("a history change keeps a panel button locked, a content change frees it", () => {
  const panel = { title: "x", sections: [], history: [{ at: "a", state: "working" }] };
  const lock = board.newPanelLock(panel, 1000);
  assert.equal(board.panelLockHeld(lock, { ...panel, history: [...panel.history, { at: "b", state: "idle" }] }, 2000), true);
  assert.equal(board.panelLockHeld(lock, { ...panel, title: "y" }, 2000), false);
});

test("headerParts: a drawn view takes the rows, an unknown view with no sections gets a note", () => {
  assert.deepEqual(header.headerParts({ sections: [{ id: "s", type: "text", text: "x" }], view: "demo" }, true), { badges: null, lines: [], buttons: [], note: null });
  assert.equal(header.headerParts({ sections: [], view: "later" }).note, "view later");
  const withSections = header.headerParts({ sections: [{ id: "s", type: "text", text: "x" }], view: "later" });
  assert.equal(withSections.note, null);
  assert.equal(withSections.lines.length, 1);
});

test("a view that draws nothing falls back to the section lines and buttons", () => {
  const panel = { sections: [{ id: "a", type: "actions", buttons: [{ action: "go", label: "Go" }] }], view: "demo" };
  assert.equal(header.viewDrew({ chips: [], rows: [] }), false);
  assert.equal(header.viewDrew(null), false);
  assert.equal(header.viewDrew({ chips: [], rows: ["r"] }), true);
  assert.equal(header.viewDrew({ chips: ["c"], rows: [] }), true);
  assert.deepEqual(header.headerParts(panel, header.viewDrew({ chips: [], rows: [] })).buttons, [{ action: "go", label: "Go" }]);
});

test("demo model turns raw data into items, progress and buttons, and never throws on junk", () => {
  const m = qbViews.demo.model({ items: [{ label: "build", status: "complete" }, { label: 3 }, null], progress: { value: 3, max: 5, label: "steps" }, buttons: [{ action: "go", label: "go" }, { label: "x" }] });
  assert.deepEqual(m.items, [{ label: "build", status: "complete" }, { label: "3", status: "pending" }, { label: "", status: "pending" }]);
  assert.deepEqual(m.progress, { value: 3, max: 5, label: "steps" });
  assert.deepEqual(m.buttons, [{ action: "go", label: "go" }]);
  for (const junk of [undefined, null, {}, { items: "x", progress: 5, buttons: {} }]) {
    assert.deepEqual(qbViews.demo.model(junk), { items: [], progress: null, buttons: [] });
  }
});

test("demo draws one header row of chips (none without items) and one side block", () => {
  const data = { items: [{ label: "a", status: "complete" }], progress: { value: 1, max: 2 }, buttons: [{ action: "go", label: "go" }] };
  assert.equal(qhViews.demo.header(t, data, ui).length, 1);
  assert.equal(qhViews.demo.header(t, {}, ui).length, 0);
  assert.equal(qbViews.demo.side(t, data, ui).length, 1);
  assert.equal(qbViews.demo.side(t, null, ui).length, 1);
});

test("kit: tones, fraction, age label and the open guard", () => {
  assert.equal(kit.toneOf("complete"), "ok");
  assert.equal(kit.toneOf("ok"), "ok");
  assert.equal(kit.toneOf("constructor"), null);
  assert.equal(kit.color(t, "error", "x"), "red");
  assert.equal(kit.color(t, undefined, "x"), "x");
  assert.equal(kit.fraction(3, 5), 0.6);
  assert.equal(kit.fraction(150), 1);
  assert.equal(kit.fraction("3", 5), null);
  const now = Date.parse("2026-11-27T10:00:00Z");
  assert.equal(kit.ageLabel("2026-11-27T09:59:40Z", now), "now");
  assert.equal(kit.ageLabel("2026-11-27T08:30:00Z", now), "1h30m");
  assert.equal(kit.ageLabel(now - 3 * 86400000, now), "3d");
  assert.equal(kit.ageLabel("junk", now), "");
  assert.equal(kit.openable("https://x.io/a"), true);
  assert.equal(kit.openable("/tmp/r.html"), true);
  assert.equal(kit.openable("/Applications/X.app"), false);
  assert.equal(kit.openable(undefined), false);
});

test("followers show shell while the registry says shell, unless the feed asks or ended", async () => {
  const sidebar = await import("../mods/qsidebar/format.js");
  assert.equal(board.shellSessions.toString(), sidebar.shellSessions.toString());
  assert.equal(header.shellSessions.toString(), sidebar.shellSessions.toString());
  for (const host of [board, header]) {
    assert.equal(host.followerStatus.toString(), board.followerStatus.toString());
    const shells = host.shellSessions([
      JSON.stringify({ sessionId: "a", status: "shell", updatedAt: 2 }),
      JSON.stringify({ sessionId: "b", status: "busy", updatedAt: 2 }),
      JSON.stringify({ sessionId: "b", status: "shell", updatedAt: 1 }),
      "{",
    ]);
    assert.equal(host.followerStatus("running", shells.has("a")), "shell");
    assert.equal(host.followerStatus("running", shells.has("b")), "running");
    assert.equal(host.followerStatus("needs-input", true), "needs-input");
    assert.equal(host.followerStatus("ended", true), "ended");
    assert.equal(host.followerStatus(undefined, false), null);
  }
});

test("stateTip explains every tone glyph and falls back to the state name", () => {
  for (const tone of ["ok", "warn", "error", "info", "muted"]) {
    assert.ok(kit.stateTip(tone) && kit.stateTip(tone) !== tone, tone);
  }
  assert.equal(kit.stateTip("changes_requested"), "changes requested");
  assert.equal(kit.stateTip("some_state"), "some state");
  assert.equal(kit.stateTip(""), "");
  assert.equal(kit.stateTip(null), "");
});

test("tip opens after the delay, an inner tip beats its area, a leave redraws the view it left", () => {
  const timers = [];
  const cx = (log) => ({ notify: () => log.push("notify"), timer: { after: (ms, f) => { const task = { ms, f, cancelled: false, cancel() { task.cancelled = true; } }; timers.push(task); return task; } } });
  const a = [], b = [];
  kit.hoverTip("area", true, true, cx(a));
  assert.equal(kit.shownTip(), null);
  assert.equal(timers.at(-1).ms, 500);
  kit.hoverTip("btn", false, true, cx(a));
  assert.equal(timers.at(-2).cancelled, true);
  timers.at(-1).f(cx(a));
  assert.equal(kit.shownTip(), "btn");
  kit.hoverTip("other", false, true, cx(b));
  assert.equal(kit.shownTip(), "other", "a shown tip hands over at once");
  a.length = 0;
  kit.hoverTip("btn", false, false, cx(a));
  assert.deepEqual(a, ["notify"], "the view whose tip moved away redraws");
  kit.hoverTip("other", false, false, cx(b));
  assert.equal(kit.shownTip(), "area");
  kit.hoverTip("area", true, false, cx(a));
  assert.equal(kit.shownTip(), null);
});

test("a press drops the tip, so a trigger that removes itself leaves no hover state behind", () => {
  const log = [];
  const cx = { notify: () => log.push("notify"), timer: { after: (_ms, f) => ({ cancel() {}, f }) } };
  kit.hoverTip("bar", true, true, cx);
  kit.hoverTip("undo", false, true, { ...cx, timer: { after: (_ms, f) => (f(cx), { cancel() {} }) } });
  assert.equal(kit.shownTip(), "undo");
  kit.dropTip("undo", cx);
  assert.equal(kit.shownTip(), null);
  kit.hoverTip("bar", true, false, cx);
  kit.hoverTip("bar", true, true, { ...cx, timer: { after: (_ms, f) => (f(cx), { cancel() {} }) } });
  assert.equal(kit.shownTip(), "bar", "the area tip opens again");
});
