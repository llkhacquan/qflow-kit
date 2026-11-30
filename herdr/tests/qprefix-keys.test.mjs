import { test } from "node:test";
import assert from "node:assert/strict";
import { action, BY_CHAR, globalRows, HELP, HELP_LINES, helpSections, navAction, processNames, HINT, LAST_AGENT, OPEN_FORK, PREV_AGENT_KEY, SEND_PREFIX } from "../mods/qprefix/keys.js";
import { PREV_AGENT_KEY as SIDEBAR_KEY } from "../mods/qsidebar/format.js";

const ev = (key, key_char) => ({ key, key_char });

test("tmux window keys map to Herdr tab commands", () => {
  assert.deepEqual(action(ev("c", "c")), ["tab.new"]);
  assert.deepEqual(action(ev("7", "7")), ["tab.select", { index: 7 }]);
  assert.deepEqual(action(ev("n", "n")), ["tab.next"]);
});

test("shifted symbols match by the typed character", () => {
  assert.deepEqual(action(ev("5", "%")), ["pane.split", { direction: "right" }]);
  assert.deepEqual(action(ev("'", '"')), ["pane.split", { direction: "down" }]);
  assert.deepEqual(action(ev("7", "&")), ["tab.close"]);
  assert.deepEqual(action(ev(";", ";")), ["app.palette"]);
  assert.equal(action(ev(";", ":")), null);
});

test("q toggles the side panel", () => {
  assert.deepEqual(action(ev("q", "q")), ["layout.toggle", { id: "panel" }]);
});

test("g opens the Fork app", () => {
  assert.equal(action(ev("g", "g")), OPEN_FORK);
});

test("left/right move between panes, up/down move the sidebar cursor, space passes the prefix through", () => {
  assert.deepEqual(action(ev("left")), ["pane.go", { direction: "left" }]);
  assert.deepEqual(action(ev("up")), ["qsidebar.up"]);
  assert.deepEqual(action(ev("down")), ["qsidebar.down"]);
  assert.equal(action(ev("space", " ")), SEND_PREFIX);
});

test("0, escape and unbound keys do nothing", () => {
  assert.equal(action(ev("0", "0")), null);
  assert.equal(action(ev("escape")), null);
  assert.equal(action(ev("w", "w")), null);
});

test("the hint names every bound key", () => {
  const words = new Set(HINT.flatMap(([keys]) => keys.split(" ")));
  for (const ch of Object.keys(BY_CHAR)) assert.ok(words.has(ch), `hint misses ${ch}`);
  assert.ok(words.has("1-9") && ["←", "→", "↑", "↓"].every((k) => words.has(k)) && words.has("space") && words.has("g"));
});

test("Tab jumps to the next agent that needs you", () => {
  assert.deepEqual(action({ key: "tab" }), ["qsidebar.attn"]);
});

test("prefix twice (ctrl-space or f12) jumps to the last agent", () => {
  assert.equal(action({ key: "f12" }), LAST_AGENT);
  assert.equal(action({ key: "space", key_char: " ", modifiers: { control: true } }), LAST_AGENT);
  assert.equal(action({ key: "space", key_char: " ", modifiers: { control: false } }), SEND_PREFIX);
});

test("qsidebar writes the shared key qprefix reads", () => {
  assert.equal(SIDEBAR_KEY, PREV_AGENT_KEY);
});

test("ctrl-h/j/k/l move to the pane in that direction", () => {
  assert.deepEqual(navAction("go-left", ["zsh"]), { direction: "left" });
  assert.deepEqual(navAction("go-down", []), { direction: "down" });
  assert.deepEqual(navAction("go-right", ["claude"]), { direction: "right" });
});

test("ctrl-h/j/k/l go through when any process of the foreground job is vim, nvim or fzf", () => {
  assert.deepEqual(navAction("go-up", ["bash", "nvim"]), { keys: "ctrl+k" });
  assert.deepEqual(navAction("go-left", ["git", "/usr/bin/vim"]), { keys: "ctrl+h" });
  assert.deepEqual(navAction("go-right", ["zsh", "fzf"]), { keys: "ctrl+l" });
  assert.deepEqual(navAction("go-down", ["NVIMDIFF"]), { keys: "ctrl+j" });
});

test("unknown nav command does nothing", () => {
  assert.equal(navAction("go-back", ["nvim"]), null);
});

test("pgrep -l lines give the process names", () => {
  assert.deepEqual(processNames("39633 bash\n39635 nvim\n"), ["bash", "nvim"]);
  assert.deepEqual(processNames(""), []);
});

test("/ opens the help", () => {
  assert.equal(action(ev("/", "/")), HELP);
});

test("every prefix key has a help line longer than its hint label", () => {
  const hint = new Map(HINT.flatMap(([keys, label]) => keys.split(" ").map((k) => [k, label])));
  for (const ch of Object.keys(BY_CHAR)) {
    assert.ok(HELP_LINES[ch], `help misses ${ch}`);
    assert.ok(HELP_LINES[ch].length > hint.get(ch).length, `help line for ${ch} is not longer than "${hint.get(ch)}"`);
  }
});

test("help lists prefix keys, ctrl-h/j/k/l, the global keys and the palette line", () => {
  const sections = helpSections([
    { section: "global", keys: "cmd-t", action: "tab.new" },
    { section: "terminal", keys: "cmd-f", action: "terminal.search" },
  ]);
  const rows = sections.flatMap((s) => s.rows);
  const keysShown = rows.map(([k]) => k);
  for (const k of [...Object.keys(BY_CHAR), "ctrl-h", "ctrl-j", "ctrl-k", "ctrl-l", "cmd-t", "prefix ;"]) assert.ok(keysShown.includes(k), `help misses ${k}`);
  assert.ok(!keysShown.includes("cmd-f"));
  assert.ok(rows.every(([, line]) => line));
});

test("global keys that select 1 to 9 fold into one row", () => {
  const select = (mod, cmd) => Array.from({ length: 9 }, (_, i) => ({ keys: `${mod}-${i + 1}`, action: `${cmd}:${i + 1}` }));
  assert.deepEqual(globalRows([{ keys: "cmd-0", action: "app.zoom_reset" }, ...select("cmd", "tab.select"), ...select("ctrl", "space.select")]), [
    ["cmd-0", "app.zoom_reset"],
    ["cmd-1..9", "tab.select:1..9"],
    ["ctrl-1..9", "space.select:1..9"],
  ]);
  assert.deepEqual(globalRows([{ keys: "cmd-alt-]", action: "space.next" }]), [["cmd-alt-]", "space.next"]]);
  assert.deepEqual(globalRows([1, 2, 5].map((n) => ({ keys: `cmd-${n}`, action: `tab.select:${n}` }))), [
    ["cmd-1..2", "tab.select:1..2"],
    ["cmd-5", "tab.select:5"],
  ]);
});
