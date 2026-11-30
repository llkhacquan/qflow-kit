import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, symlinkSync, readlinkSync, lstatSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = new URL("../link-mod", import.meta.url).pathname;

function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

function repo() {
  const root = mkdtempSync(join(tmpdir(), "link-mod-"));
  const main = join(root, "main");
  mkdirSync(join(main, "mod"), { recursive: true });
  writeFileSync(join(main, "mod", "index.js"), "");
  git(main, "init", "-q");
  git(main, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
  return { root, main, src: join(main, "mod"), dst: join(root, "link") };
}

const link = (src, dst) => spawnSync("bash", [SCRIPT, src, dst], { encoding: "utf8" });

test("new link => linked", () => {
  const { src, dst } = repo();
  const r = link(src, dst);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `linked link -> ${src}\n`);
  assert.equal(readlinkSync(dst), src);
});

test("link already at the source => silent and not re-created", () => {
  const { src, dst } = repo();
  symlinkSync(src, dst);
  const before = lstatSync(dst).ino;
  const r = link(src, dst);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
  assert.equal(lstatSync(dst).ino, before);
});

test("link at another folder => retargeted and linked", () => {
  const { root, src, dst } = repo();
  const old = join(root, "old");
  mkdirSync(old);
  symlinkSync(old, dst);
  const r = link(src, dst);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^linked link -> /);
  assert.equal(readlinkSync(dst), src);
});

test("demo link into another worktree => kept, not linked", () => {
  const { root, main, src, dst } = repo();
  const wt = join(root, "wt");
  git(main, "worktree", "add", "-q", wt);
  mkdirSync(join(wt, "mod"));
  symlinkSync(join(wt, "mod"), dst);
  const r = link(src, dst);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^kept demo link/);
  assert.doesNotMatch(r.stdout, /linked/);
  assert.equal(readlinkSync(dst), join(wt, "mod"));
});

test("file link (layout) at the source => silent", () => {
  const { main, dst } = repo();
  const file = join(main, "layout.json");
  writeFileSync(file, "{}");
  symlinkSync(file, dst);
  const r = link(file, dst);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "");
});

test("real folder at the link => refused", () => {
  const { src, dst } = repo();
  mkdirSync(dst);
  const r = link(src, dst);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is not a link/);
});

const linkStamped = (src, dst, stamps) => spawnSync("bash", [SCRIPT, src, dst, stamps], { encoding: "utf8" });

test("right link, no stamp yet => changed once, then silent", () => {
  const { root, src, dst } = repo();
  const stamps = join(root, "stamps");
  symlinkSync(src, dst);
  assert.equal(linkStamped(src, dst, stamps).stdout, "changed link\n");
  assert.equal(linkStamped(src, dst, stamps).stdout, "");
});

test("right link, edited file => changed, link not re-created", () => {
  const { root, src, dst } = repo();
  const stamps = join(root, "stamps");
  symlinkSync(src, dst);
  linkStamped(src, dst, stamps);
  const before = lstatSync(dst).ino;
  writeFileSync(join(src, "index.js"), "export const v = 2;\n");
  const r = linkStamped(src, dst, stamps);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "changed link\n");
  assert.equal(lstatSync(dst).ino, before);
});

test("files herdr writes into the mod => not a change", () => {
  const { root, src, dst } = repo();
  const stamps = join(root, "stamps");
  symlinkSync(src, dst);
  linkStamped(src, dst, stamps);
  writeFileSync(join(src, "gpui-kit.d.ts"), "x");
  writeFileSync(join(src, "jsconfig.json"), "{}");
  writeFileSync(join(src, ".hidden"), "x");
  mkdirSync(join(src, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(src, "node_modules", "dep", "index.js"), "x");
  mkdirSync(join(src, ".cache"));
  writeFileSync(join(src, ".cache", "a"), "x");
  assert.equal(linkStamped(src, dst, stamps).stdout, "");
});

test("new link with stamps => linked only, next run silent", () => {
  const { root, src, dst } = repo();
  const stamps = join(root, "stamps");
  assert.equal(linkStamped(src, dst, stamps).stdout, `linked link -> ${src}\n`);
  assert.equal(linkStamped(src, dst, stamps).stdout, "");
});

test("file link (layout) edited => changed", () => {
  const { root, main, dst } = repo();
  const stamps = join(root, "stamps");
  const file = join(main, "layout.json");
  writeFileSync(file, "{}");
  symlinkSync(file, dst);
  linkStamped(file, dst, stamps);
  writeFileSync(file, '{"a":1}');
  assert.equal(linkStamped(file, dst, stamps).stdout, "changed link\n");
});
