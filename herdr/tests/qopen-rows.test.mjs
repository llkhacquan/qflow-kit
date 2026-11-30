import { test } from "node:test";
import assert from "node:assert/strict";
import { filterRows, isMarkdown, mdBlocks, parseRows, stripAnsi, windowStart } from "../mods/qopen/rows.js";

const SCRIPT_OUT = [
  "🔗\t@link\t0\thttps://x.io/new\tnew pin\t",
  "📄\t@link\t0\t/r/docs/plan.html\tqlinks plan\t",
  " \t\t\t\t--- session links below ---",
  "🔗\t@typed\t100\thttps://typed.example/1",
  "🎫\t@ticket\t100\tABC-12",
  "📄\t@wrote\t60\t/r/docs/plan.md",
  "",
].join("\n");

const targets = (rows) => rows.map((r) => (r.sep ? "--" : r.target));

test("script rows parse into pins, separator and scan rows", () => {
  const rows = parseRows(SCRIPT_OUT);
  assert.deepEqual(targets(rows), ["https://x.io/new", "/r/docs/plan.html", "--", "https://typed.example/1", "ABC-12", "/r/docs/plan.md"]);
  assert.deepEqual(rows[0], { kind: "🔗", tag: "@link", score: 0, target: "https://x.io/new", label: "new pin" });
  assert.equal(rows[3].label, "");
});

test("empty filter keeps script order", () => {
  assert.deepEqual(targets(filterRows(parseRows(SCRIPT_OUT), "")), targets(parseRows(SCRIPT_OUT)));
});

test("terms are fuzzy, case-blind, and all must match", () => {
  const rows = parseRows(SCRIPT_OUT);
  assert.deepEqual(targets(filterRows(rows, "@tick")), ["ABC-12"]);
  assert.deepEqual(targets(filterRows(rows, "PLN md")), ["/r/docs/plan.md"]);
  assert.deepEqual(targets(filterRows(rows, "qlinks")), ["/r/docs/plan.html"]);
});

test("separator shows only when both pins and scan rows match", () => {
  const rows = parseRows(SCRIPT_OUT);
  assert.deepEqual(targets(filterRows(rows, "plan")), ["/r/docs/plan.html", "--", "/r/docs/plan.md"]);
  assert.deepEqual(targets(filterRows(rows, "@link")), ["https://x.io/new", "/r/docs/plan.html"]);
});

test("no pins => no separator", () => {
  const rows = parseRows("🎫\t@ticket\t100\tABC-1\n");
  assert.deepEqual(targets(filterRows(rows, "")), ["ABC-1"]);
});

test("markdown preview only for .md files", () => {
  const [, html, , url, , md] = parseRows(SCRIPT_OUT);
  assert.equal(isMarkdown(md), true);
  assert.equal(isMarkdown(html), false);
  assert.equal(isMarkdown(url), false);
});

test("ansi colors and osc links are stripped from previews", () => {
  assert.equal(stripAnsi("\x1b[1;35mABC-1\x1b[0m \x1b]8;;https://a\x07link\x1b]8;;\x07"), "ABC-1 link");
});

test("list window follows the selection", () => {
  assert.equal(windowStart(0, 3, 5, 20), 0);
  assert.equal(windowStart(0, 7, 5, 20), 3);
  assert.equal(windowStart(10, 4, 5, 20), 4);
  assert.equal(windowStart(18, 19, 5, 20), 15);
  assert.equal(windowStart(0, 0, 5, 2), 0);
});

test("markdown splits into blocks on blank lines, fences stay whole", () => {
  const md = "# T\n\npara one\nline two\n\n\n````\na\n\nb\n```\n````\n\n- x";
  assert.deepEqual(mdBlocks(md), ["# T", "para one\nline two", "````\na\n\nb\n```\n````", "- x"]);
});

test("markdown front matter is dropped", () => {
  assert.deepEqual(mdBlocks("---\ntitle: x\n---\n# T\n\nbody"), ["# T", "body"]);
});

test("a fence line with an info string does not close an open fence", () => {
  assert.deepEqual(mdBlocks("```\n```js\n\nx\n```\n\nafter"), ["```\n```js\n\nx\n```", "after"]);
});
