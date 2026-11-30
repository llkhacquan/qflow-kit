import { test } from "node:test";
import assert from "node:assert/strict";
import * as header from "../mods/qheader/format.js";
import * as board from "../mods/qboard/format.js";
import { PANEL_BOARD } from "../../claude/mods/qboard/tests/panel-board.mjs";

test("qheader's copied panel helpers match qboard's", () => {
  for (const name of ["viewOf", "viewModule", "panelOf", "toneColor", "listOf", "kvRow", "progressParts", "spinSpot", "panelLockKey", "newPanelLock", "panelLockHeld"]) {
    assert.equal(String(header[name]), String(board[name]), name);
  }
  for (const name of ["LOCK_MS", "STATUS_GLYPH", "STATUS_TONE", "STATUS_TIP"]) {
    assert.deepEqual(header[name], board[name], name);
  }
});

test("every status glyph has a tooltip", () => {
  for (const status of Object.keys(board.STATUS_GLYPH)) {
    assert.ok(board.STATUS_TIP[status], status);
  }
});

test("sidOf picks the newest live feed of the pane's terminal", () => {
  const feeds = [
    { sessionId: "old", hcTerminal: "t1", updatedAt: "2026-11-27T01:00:00Z" },
    { sessionId: "new", hcTerminal: "t1", updatedAt: "2026-11-27T02:00:00Z" },
    { sessionId: "gone", hcTerminal: "t1", updatedAt: "2026-11-27T03:00:00Z", status: "ended" },
    { sessionId: "other", hcTerminal: "t2", updatedAt: "2026-11-27T04:00:00Z" },
    null,
  ];
  assert.equal(header.sidOf(feeds, "t1"), "new");
  assert.equal(header.sidOf(feeds, "t3"), null);
  assert.equal(header.sidOf([], "t1"), null);
});

test("headerParts keeps the first badge, two line kinds and two buttons of the first actions", () => {
  const parts = header.headerParts(PANEL_BOARD.panel);
  assert.equal(parts.badges, null);
  assert.deepEqual(parts.lines.map((x) => x.sec.id), ["phases", "pr"]);
  assert.deepEqual(parts.buttons.map((b) => b.action), ["retry-ci"]);

  const panel = { sections: [
    { id: "b", type: "badge", items: [{ text: "LGTM" }] },
    { id: "s", type: "steps", items: [] },
    { id: "a", type: "actions", buttons: [{ action: "x" }, { action: "y" }, { action: "z" }] },
    { id: "t", type: "text", text: "hi" },
    { id: "p", type: "progress", value: 1 },
    { id: "u", type: "chart" },
    { id: "a2", type: "actions", buttons: [{ action: "w" }] },
  ] };
  const p = header.headerParts(panel);
  assert.equal(p.badges.at, 0);
  assert.deepEqual(p.lines.map((x) => [x.sec.id, x.at]), [["s", 1], ["t", 3]]);
  assert.deepEqual(p.buttons.map((b) => b.action), ["x", "y"]);
  assert.deepEqual(header.headerParts(null), { badges: null, lines: [], buttons: [], note: null });
});

for (const [name, copy] of [["qheader", header], ["qboard", board]]) {
  test(`${name}: a panel button lock holds until the panel changes or 5 minutes pass`, () => {
    const panel = { sections: [{ id: "ci", type: "actions", buttons: [{ action: "retry-ci", label: "retry" }] }] };
    const lock = copy.newPanelLock(panel, 1000);
    assert.equal(copy.panelLockHeld(lock, structuredClone(panel), 2000), true);
    assert.equal(copy.panelLockHeld(lock, { ...panel, title: "x" }, 2000), false);
    assert.equal(copy.panelLockHeld(lock, panel, 1000 + copy.LOCK_MS), false);
    assert.equal(copy.panelLockHeld(undefined, panel, 2000), false);
  });

  test(`${name}: toneColor maps each tone to its theme colour and falls back otherwise`, () => {
    const t = { ansi1: "red", ansi2: "green", ansi3: "yellow", ansi4: "blue", accent: "acc", muted: "mut", foreground: "fg" };
    const want = { ok: "green", warn: "yellow", error: "red", info: "blue", accent: "acc", muted: "mut" };
    for (const [tone, color] of Object.entries(want)) assert.equal(copy.toneColor(t, tone, "fb"), color, tone);
    assert.equal(copy.toneColor(t, "nope", "fb"), "fb");
    assert.equal(copy.toneColor({}, "ok", "fb"), "fb");
  });
}
