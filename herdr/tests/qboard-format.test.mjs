import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  LOCK_MS,
  ageLabel,
  autoAnswers,
  autoLeft,
  doneText,
  prChip,
  candidateFiles,
  cardFiles,
  filePaths,
  focusScope,
  followersOf,
  isViewerFile,
  joinFeeds,
  LINK_ICON,
  linkKind,
  lockHeld,
  pendingText,
  newLock,
  openQuestions,
  parseBoard,
  dropEnterBreak,
  pressLine,
  resolvePath,
  sectionBlocks,
  isParked,
  foldParts,
  LATER_SHOWN_MS,
  stripLinks,
  chipLabels,
  orderLinks,
  panelOf,
  progressParts,
  spinSpot,
  kvRow,
  panelIcon,
  toneColor,
  panelLockHeld,
  newPanelLock,
  PANEL_ICON,
  sectionTitle,
  shortTarget,
  unlinkLine,
  relinkLine,
  withRestoring,
  viewerLinks,
} from "../mods/qboard/format.js";

const BOARD = {
  session: "s1",
  next: 4,
  links: [
    { target: "/abs/plans/x/plan.html", label: "qlinks plan", at: "2026-11-24T00:00:00Z" },
    { target: "https://github.com/o/r/pull/12", label: "PR #12", at: "2026-11-24T00:00:00Z" },
    { target: "/abs/run.command", label: "bad", at: "2026-11-24T00:00:00Z" },
  ],
  items: [
    { kind: "q", id: "Q1", text: "Writer?", options: ["CLI", "mod tool"], notes: ["see docs/qboard.md", ""], lean: 2, status: "answered", at: "x", answer: { option: 2, at: "x" } },
    { kind: "q", id: "Q2", text: "Plan in plans/a/plan.html ok?", options: ["yes", "no"], lean: 1, status: "open", at: "x",
      thread: [{ who: "user", text: "and ~/notes/b.md?", at: "x" }] },
    { kind: "q", id: "Q3", text: "Name?", status: "open", at: "x" },
    { kind: "q", id: "Q4", text: "gone", status: "closed", at: "x", closed: { at: "x" } },
  ],
};

const claude = (address, pane) => ({ address, pane, app: "claude-code", program: { key: "claude" } });
const feed = (sessionId, extra) => ({ sessionId, status: "idle", updatedAt: 1, hcTerminal: "", cwd: "", ...extra });

test("parseBoard keeps a board with items and refuses broken text", () => {
  assert.equal(parseBoard(JSON.stringify(BOARD)).items.length, 4);
  assert.equal(parseBoard('{"items": [{"id"'), null);
  assert.equal(parseBoard('{"session": "x"}'), null);
  assert.equal(parseBoard(null), null);
});

test("openQuestions keeps only open q items", () => {
  assert.deepEqual(openQuestions(BOARD).map((q) => q.id), ["Q2", "Q3"]);
  assert.deepEqual(openQuestions(null), []);
});

test("viewerLinks drops targets open would run", () => {
  assert.deepEqual(viewerLinks(BOARD).map((l) => l.label), ["qlinks plan", "PR #12"]);
  assert.equal(isViewerFile("/a/run.command"), false);
  assert.equal(isViewerFile("/a/log.JSON"), true);
});

test("filePaths matches the Claude pane's file types only", () => {
  assert.deepEqual(filePaths("open plans/a/plan.html and ~/x.md, not foo.go or a.html.bak"), ["plans/a/plan.html", "~/x.md"]);
  assert.deepEqual(filePaths("see /tmp/out.log, /tmp/a.json and /tmp/notes.txt"), ["/tmp/notes.txt"]);
});

test("resolvePath handles ~, absolute, relative and ..", () => {
  assert.equal(resolvePath("~/a.md", "/w", "/h"), "/h/a.md");
  assert.equal(resolvePath("/x/./y.md", "/w", "/h"), "/x/y.md");
  assert.equal(resolvePath("../p/a.html", "/w/repo", "/h"), "/w/p/a.html");
});

test("candidateFiles resolves every path in open questions; relative needs a cwd", () => {
  const open = openQuestions(BOARD);
  assert.deepEqual([...candidateFiles(open, "/w", "/h")], [["plans/a/plan.html", "/w/plans/a/plan.html"], ["~/notes/b.md", "/h/notes/b.md"]]);
  assert.deepEqual([...candidateFiles(open, "", "/h")], [["~/notes/b.md", "/h/notes/b.md"]]);
});

test("cardFiles shows existing files once, typed path when base names clash", () => {
  const q = { text: "a/plan.html b/plan.html c.md a/plan.html" };
  const existing = new Map([["a/plan.html", "/w/a/plan.html"], ["b/plan.html", "/w/b/plan.html"]]);
  assert.deepEqual(cardFiles(q, existing), [{ abs: "/w/a/plan.html", label: "a/plan.html" }, { abs: "/w/b/plan.html", label: "b/plan.html" }]);
  assert.deepEqual(cardFiles({ text: "a/plan.html" }, existing), [{ abs: "/w/a/plan.html", label: "plan.html" }]);
});

test("pressLine builds the inbox line for each press", () => {
  assert.deepEqual(pressLine("Q7", "option", 2), { id: "Q7", option: 2 });
  assert.deepEqual(pressLine("Q7", "undo"), { id: "Q7", undo: true });
  assert.deepEqual(pressLine("Q7", "text", "use go"), { id: "Q7", text: "use go" });
  assert.deepEqual(pressLine("Q7", "skip"), { id: "Q7", decline: true });
  assert.deepEqual(pressLine("Q7", "ask", "why?"), { id: "Q7", ask: "why?" });
  assert.deepEqual(pressLine("Q7", "explain"), { id: "Q7", explain: true });
  assert.deepEqual(pressLine("Q7", "discuss"), { id: "Q7", discuss: true, explain: true });
  assert.deepEqual(pressLine("Q7", "later", true), { id: "Q7", later: true });
  assert.deepEqual(pressLine("Q7", "later", false), { id: "Q7", later: false });
  assert.equal(pressLine("Q7", "nope"), null);
});

test("an answer lock holds until the question leaves open or LOCK_MS passes", () => {
  const q = { status: "open", thread: [] };
  const lock = newLock(q, "option", 1000);
  assert.equal(lockHeld(lock, q, 2000), true);
  assert.equal(lockHeld(lock, { ...q, thread: [{}] }, 2000), true);
  assert.equal(lockHeld(lock, { ...q, status: "answered" }, 2000), false);
  assert.equal(lockHeld(lock, null, 2000), false);
  assert.equal(lockHeld(lock, q, 1000 + LOCK_MS), false);
  assert.equal(lockHeld(undefined, q, 2000), false);
});

test("a pending mark on the board holds the card with no lock, past LOCK_MS, until the question leaves open", () => {
  const q = { status: "open", pending: { text: "Q7 2 (blue)", at: "x" } };
  assert.equal(pendingText(q), "Q7 2 (blue)");
  assert.equal(lockHeld(undefined, q, 0), true);
  assert.equal(lockHeld(newLock(q, "option", 0), q, LOCK_MS + 1), true);
  assert.equal(pendingText({ ...q, status: "answered" }), null);
  assert.equal(lockHeld(undefined, { ...q, status: "answered" }, 0), false);
  assert.equal(pendingText({ status: "open" }), null);
});

test("a thread lock clears on claude's reply, not on the user's own line", () => {
  const q = { status: "open", thread: [{ who: "claude", text: "old" }] };
  for (const kind of ["ask", "explain", "discuss"]) {
    const lock = newLock(q, kind, 0);
    const mine = { ...q, thread: [...q.thread, { who: "user", text: "a" }] };
    assert.equal(lockHeld(lock, q, 10), true);
    assert.equal(lockHeld(lock, mine, 10), true);
    assert.equal(lockHeld(lock, { ...q, thread: [...mine.thread, { who: "claude", text: "b" }] }, 10), false);
  }
});

test("focusScope follows a Claude terminal, marks a plain or unjoined one, keeps the view on a mod pane", () => {
  const joined = new Map([["t1", feed("s1", { hcTerminal: "t1" })]]);
  const last = { sid: "s0", address: "t0" };
  const list = [{ address: "t1" }, { address: "t2" }];
  assert.deepEqual(focusScope({ terminal: "t1" }, joined, last, list), { sid: "s1", address: "t1" });
  assert.deepEqual(focusScope({ terminal: "t2" }, joined, last, list), { unjoined: true });
  assert.deepEqual(focusScope({ terminal: "t9" }, joined, last, list), { plain: true });
  assert.equal(focusScope({ terminal: null }, joined, last, list), last);
  assert.equal(focusScope(null, joined, null, list), null);
});

test("followersOf lists the group's followers only for the leader groups/<group>.json names", () => {
  const members = new Map([
    ["L", { role: "leader", group: "g" }],
    ["old", { role: "leader", group: "g" }],
    ["fb", { role: "follower", group: "g", task: "b-task" }],
    ["fa", { role: "follower", group: "g", task: "a-task" }],
    ["fx", { role: "follower", group: "other" }],
  ]);
  const leaderOf = new Map([["g", "L"]]);
  assert.deepEqual(followersOf("L", members, leaderOf), ["fa", "fb"]);
  assert.deepEqual(followersOf("old", members, leaderOf), []);
  assert.deepEqual(followersOf("fa", members, leaderOf), []);
  assert.deepEqual(followersOf("none", members, leaderOf), []);
});

test("sectionTitle prefers task, then feed title, then short cwd", () => {
  assert.equal(sectionTitle("fix tabs", { title: "T", cwd: "/h/x" }, "/h"), "fix tabs");
  assert.equal(sectionTitle("", { title: "T", cwd: "/h/x" }, "/h"), "T");
  assert.equal(sectionTitle(undefined, { title: "", cwd: "/h/x" }, "/h"), "~/x");
});

test("link labels: kind picks the icon, short target", () => {
  assert.equal(linkKind("https://a.b"), "web");
  assert.equal(linkKind("https://github.com/o/r/pull/1"), "pr");
  assert.equal(linkKind("https://github.com/o/r/issues/2"), "issue");
  assert.equal(linkKind("https://github.com/o/r/commit/abc"), "commit");
  assert.equal(linkKind("https://www.github.com/o/r"), "github");
  assert.equal(linkKind("https://team.slack.com/archives/C1/p2"), "slack");
  assert.equal(linkKind("https://app.datadoghq.eu/logs"), "datadog");
  assert.equal(linkKind("https://grafana.x.io/d/1"), "grafana");
  assert.equal(linkKind("https://linear.app/t/issue/A-1"), "linear");
  assert.equal(linkKind("http://localhost:3000/"), "local");
  assert.equal(linkKind("https://www.notion.so/team/Page-1"), "notion");
  assert.equal(linkKind("https://acme.notion.site/Page"), "notion");
  assert.equal(linkKind("https://docs.google.com/document/d/1/edit"), "gdoc");
  assert.equal(linkKind("https://docs.google.com/spreadsheets/d/1/edit"), "gsheet");
  assert.equal(linkKind("https://docs.google.com/presentation/d/1"), "web");
  assert.equal(linkKind("https://www.youtube.com/watch?v=x"), "youtube");
  assert.equal(linkKind("https://youtu.be/x"), "youtube");
  assert.equal(linkKind("https://m.facebook.com/x"), "facebook");
  assert.equal(linkKind("https://fb.com/x"), "facebook");
  assert.equal(linkKind("https://vm.tiktok.com/x"), "tiktok");
  assert.equal(linkKind("/a/b.HTML"), "page");
  assert.equal(linkKind("/a/b.md"), "doc");
  assert.equal(linkKind("/a/b.png"), "image");
  assert.equal(linkKind("/a/b.pdf"), "file");
  assert.equal(shortTarget("https://github.com/x", "/h"), "github.com/x");
  assert.equal(shortTarget("/h/a/b.html", "/h"), "~/a/b.html");
});

test("link order: ticket, PR, CI, page, then the rest in board order (newest first)", () => {
  const links = [
    { target: "https://example.com/new" },
    { target: "/h/p/plan.html" },
    { target: "https://github.com/o/r/actions/runs/9" },
    { target: "https://github.com/o/r/pull/7" },
    { target: "https://example.com/old" },
    { target: "https://linear.app/x/issue/ABC-1" },
    { target: "" },
  ];
  assert.deepEqual(orderLinks(links).map((l) => l.target), [
    "https://linear.app/x/issue/ABC-1",
    "https://github.com/o/r/pull/7",
    "https://github.com/o/r/actions/runs/9",
    "/h/p/plan.html",
    "https://example.com/new",
    "https://example.com/old",
  ]);
  assert.deepEqual(orderLinks("x"), []);
});

test("the strip shows the first 4 by rank, keeps a fresh link out of +N, shows all when expanded", () => {
  const now = Date.parse("2026-11-29T10:00:00Z");
  const old = "2026-11-29T08:00:00Z";
  const links = ["a", "b", "c", "d", "e"].map((x) => ({ target: `https://example.com/${x}`, at: old }));
  assert.deepEqual(stripLinks(links, now, false).more, 1);
  assert.deepEqual(stripLinks(links, now, false).shown.map((l) => l.target.at(-1)), ["a", "b", "c", "d"]);
  const fresh = [...links.slice(0, 4), { target: "https://example.com/e", at: "2026-11-29T09:55:00Z" }, { target: "https://example.com/f", at: old }];
  assert.deepEqual(stripLinks(fresh, now, false).shown.map((l) => l.target.at(-1)), ["a", "b", "c", "d", "e"]);
  assert.equal(stripLinks(fresh, now, false).more, 1);
  assert.deepEqual(stripLinks(fresh, now, true), { shown: fresh, more: 0 });
});

test("two chips with one label get the part that differs", () => {
  assert.deepEqual(chipLabels([
    { target: "https://github.com/o/r/pull/12", label: "PR" },
    { target: "https://github.com/o/r/pull/13", label: "PR" },
    { target: "/h/a/plan.html", label: "plan" },
    { target: "/h/b/plan.html", label: "plan" },
    { target: "https://example.com/x", label: "solo" },
  ]), ["PR #12", "PR #13", "plan a", "plan b", "solo"]);
});

test("an unlink line names only the target", () => {
  assert.deepEqual(unlinkLine("/h/a.html"), { unlink: "/h/a.html" });
});

test("a relink line carries the link and its old place", () => {
  const link = { target: "/h/a.html", label: "a", at: "2026-11-25T05:33:05Z" };
  assert.deepEqual(relinkLine({ ...link, extra: 1 }, 2), { relink: { ...link, index: 2 } });
});

test("a link being restored shows in its old place until the board has it again", () => {
  const a = { target: "/a" }, b = { target: "/b" }, c = { target: "/c" };
  assert.deepEqual(withRestoring([a, c], [{ link: b, index: 1 }]), [a, b, c]);
  assert.deepEqual(withRestoring([a, b, c], [{ link: b, index: 0 }]), [a, b, c]);
  assert.deepEqual(withRestoring([a], [{ link: c, index: 5 }, { link: b, index: 1 }]), [a, b, c]);
  assert.deepEqual(withRestoring([], []), []);
});

test("dropEnterBreak takes back the break plain Enter inserted at the cursor", () => {
  assert.equal(dropEnterBreak("yes\n", 4), "yes");
  assert.equal(dropEnterBreak("one\n  two\n  ", 12), "one\n  two");
  assert.equal(dropEnterBreak("ab\ncd", 3), "abcd");
  assert.equal(dropEnterBreak("a\nb", 3), "a\nb");
  assert.equal(dropEnterBreak("", 0), "");
});

test("pressLine keeps a multi-line answer as one JSON line", () => {
  const line = JSON.stringify(pressLine("Q7", "text", "one\ntwo"));
  assert.ok(!line.includes("\n"));
  assert.equal(JSON.parse(line).text, "one\ntwo");
});

test("ageLabel counts minutes, hours and days since the item time", () => {
  const now = Date.parse("2026-11-25T12:00:00Z");
  assert.equal(ageLabel("2026-11-25T11:59:40Z", now), "now");
  assert.equal(ageLabel("2026-11-25T11:48:00Z", now), "12m");
  assert.equal(ageLabel("2026-11-25T09:00:00Z", now), "3h");
  assert.equal(ageLabel("2026-11-23T12:00:00Z", now), "2d");
  assert.equal(ageLabel("2026-11-25T12:05:00Z", now), "now");
  assert.equal(ageLabel(undefined, now), "");
  assert.equal(ageLabel("not a date", now), "");
});

test("doneText takes the first done: line of TASK.md", () => {
  assert.equal(doneText("Group: g\n\ntask: t\ndone:  tests green and doc updated  \ndone: second\n"), "tests green and doc updated");
  assert.equal(doneText("Group: g\ntask: t\n"), "");
  assert.equal(doneText("done:\n"), "");
  assert.equal(doneText("  done: indented\n"), "");
  assert.equal(doneText(null), "");
});

test("prChip reads the gh-cache entry for cwd and branch", () => {
  const cache = {
    "/w/a\tdev/a": { n: 1042, st: "open", rev: "approved", ts: 1 },
    "/w/b\tdev/b": { n: 7, st: "merged", rev: "approved", ts: 1 },
    "/w/c\tdev/c": { n: 8, st: "open", rev: "changes_requested", ts: 1 },
    "/w/d\tdev/d": { n: 9, st: "open", ts: 1 },
    "/w/e\tdev/e": { ts: 1 },
    "/w/f\tdev/f": { n: 10, st: "closed", ts: 1 },
  };
  assert.deepEqual(prChip(cache, "/w/a", "dev/a"), { n: 1042, label: "approved" });
  assert.deepEqual(prChip(cache, "/w/b", "dev/b"), { n: 7, label: "merged" });
  assert.deepEqual(prChip(cache, "/w/c", "dev/c"), { n: 8, label: "changes requested" });
  assert.deepEqual(prChip(cache, "/w/d", "dev/d"), { n: 9, label: "open" });
  assert.deepEqual(prChip(cache, "/w/f", "dev/f"), { n: 10, label: "closed" });
  assert.equal(prChip(cache, "/w/e", "dev/e"), null);
  assert.equal(prChip(cache, "/w/a", "other"), null);
  assert.equal(prChip(cache, "/w/a", null), null);
  assert.equal(prChip(null, "/w/a", "dev/a"), null);
});

test("every URL kind of the Claude Code qboard mod has a Herdr link icon, and no extra", () => {
  const core = readFileSync(fileURLToPath(new URL("../../claude/mods/qboard/hooks/core.ts", import.meta.url)), "utf8");
  const union = core.match(/^type UrlKind = (.+)$/m);
  assert.ok(union, "type UrlKind not found in core.ts");
  const modKinds = [...union[1].matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
  const fileKinds = ["page", "doc", "image", "file"];
  const herdrKinds = Object.keys(LINK_ICON).filter((k) => !fileKinds.includes(k)).sort();
  assert.deepEqual(herdrKinds, modKinds);
});

test("the Claude Code qboard mod and the Herdr views rank links the same way", () => {
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const rank = (src) => JSON.parse(src.match(/^const LINK_RANK = (\[.*\]);?$/m)?.[1].replaceAll("'", '"') ?? "null");
  assert.deepEqual(rank(read("../../claude/mods/qboard/hooks/core.ts")), ["ticket", "pr", "ci", "page"]);
  assert.deepEqual(rank(read("../mods/qboard/views/links.js")), ["ticket", "pr", "ci", "page"]);
});

test("every Herdr link icon has its svg file", () => {
  for (const icon of Object.values(LINK_ICON)) {
    assert.ok(existsSync(fileURLToPath(new URL(`../mods/qboard/${icon}.svg`, import.meta.url))), `${icon}.svg missing`);
  }
});

test("autoAnswers keeps auto picks younger than 12 h, autoLeft counts minutes up", () => {
  const now = Date.parse("2026-11-26T12:00:00Z");
  const q = (id, answer, status = "answered") => ({ kind: "q", id, status, at: "x", answer });
  const board = { items: [
    q("Q1", { option: 1, at: "2026-11-26T11:00:00Z", auto: true }),
    q("Q2", { option: 1, at: "2026-11-25T23:00:00Z", auto: true }),
    q("Q3", { option: 1, at: "2026-11-26T11:00:00Z" }),
    q("Q4", undefined, "open"),
    q("Q5", { option: 1, at: "2026-11-26T11:00:00Z", auto: true, dismissed: "2026-11-26T11:30:00Z" }),
  ] };
  assert.deepEqual(autoAnswers(board, now).map((x) => x.id), ["Q1"]);
  assert.equal(autoLeft({ autoAt: "2026-11-26T12:11:30Z" }, now), 12);
  assert.equal(autoLeft({ autoAt: "2026-11-26T11:00:00Z" }, now), 0);
  assert.equal(autoLeft({}, now), 0);
});

test("sectionBlocks orders links, questions, auto rows; empty board gives no blocks", () => {
  const q = { id: "Q1" };
  const a = { id: "Q2" };
  const l = { target: "https://x" };
  assert.deepEqual(sectionBlocks([q], [a], [l], false).map((b) => b.kind), ["links", "question", "auto"]);
  assert.deepEqual(sectionBlocks([], [], [], false), []);
  assert.deepEqual(sectionBlocks([], [], [], true), [{ kind: "links", links: [] }]);
});

test("parked cards make one later block after the auto rows, inside the questions part, before the panel", () => {
  const blocks = sectionBlocks([{ id: "Q1" }], [{ id: "Q2" }], [], false, { title: "x" }, [{ id: "Q3" }, { id: "Q5" }]);
  assert.deepEqual(blocks.map((b) => b.kind), ["question", "auto", "later", "panel"]);
  assert.deepEqual(blocks[2].qs.map((q) => q.id), ["Q3", "Q5"]);
  assert.deepEqual(foldParts(blocks).map((p) => p.key), ["questions", "panel"]);
  assert.deepEqual(sectionBlocks([], [], [], false, null, [{ id: "Q3" }]).map((b) => b.kind), ["later"]);
});

test("isParked: a fresh press wins over the board until the board catches up or it expires", () => {
  assert.equal(isParked({ later: { at: "x" } }, undefined, 0), true);
  assert.equal(isParked({}, undefined, 0), false);
  assert.equal(isParked({}, { later: true, at: 1000 }, 1000 + LATER_SHOWN_MS - 1), true);
  assert.equal(isParked({}, { later: true, at: 1000 }, 1000 + LATER_SHOWN_MS), false);
  assert.equal(isParked({ later: { at: "x" } }, { later: false, at: 1000 }, 2000), false);
});

test("the shared panel fixture parses and its panel goes under the questions", async () => {
  const { PANEL_BOARD } = await import("../../claude/mods/qboard/tests/panel-board.mjs");
  const panel = panelOf(parseBoard(JSON.stringify(PANEL_BOARD)));
  assert.deepEqual(panel.sections.map((s) => s.type), ["steps", "kv", "actions"]);
  assert.deepEqual(sectionBlocks([{ id: "Q1" }], [], [{ target: "https://x" }], false, panel).map((b) => b.kind), ["links", "question", "panel"]);
  assert.equal(panelOf({ items: [] }), null);
  assert.equal(panelOf({ items: [], panel: { title: "x" } }), null);
});

test("progressParts clamps the bar, keeps the real value, is a percent without a usable max, indeterminate without a value", () => {
  assert.deepEqual(progressParts(37, 50), { fraction: 0.74, text: "37/50" });
  assert.deepEqual(progressParts(80), { fraction: 0.8, text: "80%" });
  assert.deepEqual(progressParts(9, 4), { fraction: 1, text: "9/4" });
  assert.deepEqual(progressParts(5, 0), { fraction: 0.05, text: "5%" });
  assert.deepEqual(progressParts(5, "50"), { fraction: 0.05, text: "5%" });
  assert.deepEqual(progressParts(-2, 4), { fraction: 0, text: "-2/4" });
  assert.deepEqual(progressParts(undefined, 4), { fraction: null, text: "…" });
});

test("progressParts draws an ended bar: done is full, failed keeps the fill it reached", () => {
  assert.deepEqual(progressParts(undefined, undefined, "complete"), { fraction: 1, text: "done" });
  assert.deepEqual(progressParts(3, 5, "complete"), { fraction: 1, text: "done" });
  assert.deepEqual(progressParts(4, 5, "error"), { fraction: 0.8, text: "failed" });
  assert.deepEqual(progressParts(undefined, undefined, "error"), { fraction: 0, text: "failed" });
  assert.deepEqual(progressParts(undefined, undefined, "in_progress"), { fraction: null, text: "…" });
});

test("spinSpot picks one spot: the panel title, else the first in_progress step or badge, else an indeterminate bar", () => {
  const steps = (status) => ({ type: "steps", items: [{ label: "a", status: "complete" }, { label: "b", status }] });
  assert.equal(spinSpot({ status: "in_progress", sections: [steps("in_progress")] }), "title");
  assert.equal(spinSpot({ status: "complete", sections: [{ type: "kv", rows: [] }, steps("in_progress"), { type: "badge", items: [{ text: "x", status: "in_progress" }] }] }), "1/1");
  assert.equal(spinSpot({ sections: [steps("pending"), { type: "badge", items: [{ text: "x", status: "in_progress" }] }] }), "1/0");
  assert.equal(spinSpot({ sections: [{ type: "progress", value: 3, max: 4 }, { type: "progress", label: "wait" }] }), "1");
  assert.equal(spinSpot({ sections: [{ type: "progress", label: "tlc", status: "complete" }, { type: "progress", label: "x", status: "error" }] }), null);
  assert.equal(spinSpot({ status: "complete", sections: [steps("pending"), { type: "steps", items: "x" }] }), null);
});

test("kvRow, toneColor and panelIcon fall back safely", () => {
  assert.deepEqual(kvRow(["CI", "green", "ok"]), { key: "CI", value: "green", tone: "ok" });
  assert.equal(kvRow("x"), null);
  const t = { ansi2: "green", foreground: "fg" };
  assert.equal(toneColor(t, "ok", "fg"), "green");
  assert.equal(toneColor(t, "nope", "fg"), "fg");
  assert.equal(toneColor(t, "warn", "fg"), "fg");
  assert.equal(panelIcon("git-commit"), "git-commit-horizontal");
  assert.equal(panelIcon("constructor"), null);
  for (const file of Object.values(PANEL_ICON)) {
    assert.ok(existsSync(fileURLToPath(new URL(`../mods/qboard/${file}.svg`, import.meta.url))), `${file}.svg missing`);
  }
});

test("a panel button lock holds until the panel changes or 5 minutes pass", () => {
  const panel = { sections: [{ id: "ci", type: "actions", buttons: [{ action: "retry-ci", label: "retry" }] }] };
  const lock = newPanelLock(panel, 1000);
  assert.equal(panelLockHeld(lock, structuredClone(panel), 2000), true);
  assert.equal(panelLockHeld(lock, { ...panel, title: "x" }, 2000), false);
  assert.equal(panelLockHeld(lock, panel, 1000 + LOCK_MS), false);
  assert.equal(panelLockHeld(undefined, panel, 2000), false);
});
