import { test } from "node:test";
import assert from "node:assert/strict";
import { diskBadge, diskTargets, findWorktreeRoot, gbText, groupRam, parseDu, parsePs, ramBadge, sessionPids, sessionUsage, treeUsage, usageTip } from "../mods/qsidebar/format.js";

const MB = 1024;
const GB = 1024 * MB;

test("ram badge: none under 1 GB, amber from 1 GB, red from 2 GB", () => {
  assert.equal(ramBadge({ rss: 999 * MB }), null);
  assert.deepEqual(ramBadge({ rss: GB }), { tier: "hi", text: "1.0G" });
  assert.equal(ramBadge({ rss: 2 * GB - 1 }).tier, "hi");
  assert.deepEqual(ramBadge({ rss: 2 * GB }), { tier: "crit", text: "2.0G" });
  assert.equal(ramBadge(null), null);
});

test("disk badge: none under 1 GB or with no size", () => {
  assert.equal(diskBadge(999 * MB), null);
  assert.equal(diskBadge(undefined), null);
  assert.deepEqual(diskBadge(1.5 * GB), { tier: "hi", text: "1.5G" });
});

const fakeFs = (files, dirs) => ({
  readText: async (path) => {
    if (dirs.has(path)) throw new Error("EISDIR");
    return files[path] ?? null;
  },
  readdir: async (path) => {
    if (!dirs.has(path)) throw new Error("ENOENT");
    return [];
  },
});

test("worktree root: nearest .git wins; only a linked worktree's .git file counts", async () => {
  const fs = fakeFs({
    "/r/worktree/fix/.git": "gitdir: /r/.git/worktrees/fix\n",
    "/r/lib/.git": "gitdir: ../.git/modules/lib\n",
  }, new Set(["/r/.git"]));
  assert.equal(await findWorktreeRoot("/r/worktree/fix/flow/herdr", fs), "/r/worktree/fix");
  assert.equal(await findWorktreeRoot("/r/src", fs), null);
  assert.equal(await findWorktreeRoot("/r/lib/x", fs), null);
  assert.equal(await findWorktreeRoot("/tmp/none", fs), null);
});

const PS = [
  "  100     1 400000   3.4 /usr/local/bin/claude",
  "  200   100 600000  10.0 /home/u/go/bin/gopls",
  "  201   100   1232   0.0 /bin/bash",
  "  300   201 100000   5.5 go",
  "  400     1 900000   1.0 /Applications/Other.app/Contents/MacOS/Other Helper",
  "garbage line",
].join("\n");

test("process tree sums claude and every descendant, not siblings", () => {
  const procs = parsePs(PS);
  assert.equal(procs.get(400).name, "Other Helper");
  const u = treeUsage(procs, 100);
  assert.equal(u.rss, 400000 + 600000 + 1232 + 100000);
  assert.equal(Math.round(u.cpu * 10), 189);
  assert.deepEqual(u.parts.map((p) => p.name), ["gopls", "claude", "go", "bash"]);
  assert.equal(treeUsage(procs, 999), null);
});

test("session usage skips a pid that is no longer claude", () => {
  const usage = sessionUsage(parsePs(PS), new Map([["s1", 100], ["reused", 400], ["gone", 999]]));
  assert.deepEqual([...usage.keys()], ["s1"]);
});

test("process tree survives a ppid cycle", () => {
  const procs = parsePs("10 11 100 0.0 a\n11 10 200 0.0 b");
  assert.equal(treeUsage(procs, 10).rss, 300);
});

test("session pids: newest registry entry per session wins", () => {
  const pids = sessionPids([
    JSON.stringify({ pid: 1, sessionId: "s1", updatedAt: 1 }),
    JSON.stringify({ pid: 2, sessionId: "s1", updatedAt: 5 }),
    JSON.stringify({ pid: 3, sessionId: "s2" }),
    "{bad",
    JSON.stringify({ sessionId: "s3" }),
  ]);
  assert.deepEqual([...pids], [["s1", 2], ["s2", 3]]);
});

test("du output maps path to KiB, paths with spaces kept", () => {
  const sizes = parseDu("699692\t/w/widgets/worktree/a\n12\t/w/my repo/b\ndu: /x: No such file\n");
  assert.equal(sizes.get("/w/widgets/worktree/a"), 699692);
  assert.equal(sizes.get("/w/my repo/b"), 12);
  assert.equal(sizes.size, 2);
});

test("tooltip lists RAM parts, CPU, worktree size and idle time", () => {
  const u = { rss: 1.2 * GB, cpu: 0.4, parts: [{ name: "claude", rss: 0.6 * GB }, { name: "gopls", rss: 0.6 * GB }] };
  assert.equal(usageTip(u, 1.5 * GB, 3 * 3600000), "RAM 1.2 GB (claude 614 MB + gopls 614 MB) · CPU 0% · worktree 1.5 GB · idle 3h");
  assert.equal(usageTip(null, null, null), "");
});

test("group total sums live sessions only", () => {
  assert.deepEqual(groupRam([{ rss: GB }, null, { rss: 3 * GB }]), { text: "4.0G", tip: "group total 4.0 GB · 2 sessions" });
  assert.equal(groupRam([null]), null);
  assert.equal(gbText(12.4 * GB), "12G");
  assert.equal(gbText(1.96 * GB), "1.9G");
  assert.equal(gbText(9.96 * GB), "9.9G");
});

test("disk scan: new worktrees once, then only ones an agent worked in; main checkout never", () => {
  const rootOf = new Map([["/wt/a", "/wt/a"], ["/wt/a/sub", "/wt/a"], ["/wt/b", "/wt/b"], ["/wt/c", "/wt/c"], ["/main", null]]);
  const measured = new Map([["/wt/a", 1], ["/wt/b", 1]]);
  assert.deepEqual(diskTargets(rootOf, measured, new Set(["/wt/a/sub", "/main"])), ["/wt/a", "/wt/c"]);
  assert.deepEqual(diskTargets(rootOf, new Map([...measured, ["/wt/c", 1]]), new Set()), []);
});
