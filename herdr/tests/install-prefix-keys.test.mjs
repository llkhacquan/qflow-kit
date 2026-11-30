import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, symlinkSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("../install-prefix-keys", import.meta.url).pathname;

function install(initial) {
  const keys = join(mkdtempSync(join(tmpdir(), "prefix-keys-")), "keys.json");
  if (initial !== undefined) writeFileSync(keys, JSON.stringify(initial));
  const r = spawnSync("bash", [SCRIPT, keys], { encoding: "utf8" });
  const json = existsSync(keys) ? JSON.parse(readFileSync(keys, "utf8")) : undefined;
  return { ...r, json, keys };
}

const NAV = { "ctrl-h": "qprefix.go-left", "ctrl-j": "qprefix.go-down", "ctrl-k": "qprefix.go-up", "ctrl-l": "qprefix.go-right" };

test("adds every key when global is missing, keeps other keys", () => {
  const r = install({ terminal: { "cmd-k": "x" } });
  assert.equal(r.status, 0);
  assert.deepEqual(r.json, {
    terminal: { "cmd-k": "x" },
    "layout:qflow": NAV,
    global: {
      "ctrl-space": "mod.open:qprefix", f12: "mod.open:qprefix", "cmd-shift-b": "layout.toggle:panel",
      "cmd-ctrl-[": "qsidebar.back", "cmd-ctrl-]": "qsidebar.forward",
    },
  });
});

test("never overwrites a key the user bound, and warns", () => {
  const r = install({ global: { "ctrl-space": "tab.new", "cmd-t": "tab.new" } });
  assert.equal(r.status, 0);
  assert.deepEqual(r.json.global, {
    "ctrl-space": "tab.new",
    "cmd-t": "tab.new",
    f12: "mod.open:qprefix",
    "cmd-shift-b": "layout.toggle:panel",
    "cmd-ctrl-[": "qsidebar.back",
    "cmd-ctrl-]": "qsidebar.forward",
  });
  assert.match(r.stderr, /global ctrl-space is bound to tab\.new/);
});

test("keeps a qflow layout ctrl-l the user bound, and warns", () => {
  const r = install({ "layout:qflow": { "ctrl-l": "terminal" } });
  assert.deepEqual(r.json["layout:qflow"], { ...NAV, "ctrl-l": "terminal" });
  assert.match(r.stderr, /layout:qflow ctrl-l is bound to terminal/);
});

test("drops the shipped cmd-n space.new binding", () => {
  const r = install({ global: { "cmd-n": "space.new", "cmd-t": "tab.new" } });
  assert.equal(r.status, 0);
  assert.equal("cmd-n" in r.json.global, false);
  assert.equal(r.json.global["cmd-t"], "tab.new");
});

test("keeps cmd-n when the user bound it to something else", () => {
  const r = install({ global: { "cmd-n": "tab.new" } });
  assert.equal(r.json.global["cmd-n"], "tab.new");
});

test("rerun leaves the file as is", () => {
  const first = install({});
  const again = spawnSync("bash", [SCRIPT, first.keys], { encoding: "utf8" });
  assert.equal(again.status, 0);
  assert.equal(again.stdout, "");
  assert.deepEqual(JSON.parse(readFileSync(first.keys, "utf8")), first.json);
});

test("no keys.json yet: creates nothing", () => {
  const r = install(undefined);
  assert.equal(r.status, 0);
  assert.equal(r.json, undefined);
  assert.match(r.stderr, /start herdr-app once/);
});

test("a symlinked keys.json stays a link and its target gets the keys", () => {
  const dir = mkdtempSync(join(tmpdir(), "prefix-keys-"));
  const target = join(dir, "repo-keys.json");
  const keys = join(dir, "keys.json");
  writeFileSync(target, JSON.stringify({ global: { "cmd-t": "tab.new" } }));
  symlinkSync(target, keys);
  const r = spawnSync("bash", [SCRIPT, keys], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.equal(lstatSync(keys).isSymbolicLink(), true);
  assert.equal(JSON.parse(readFileSync(target, "utf8")).global.f12, "mod.open:qprefix");
});
