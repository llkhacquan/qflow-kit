import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const STUB = `
const el = () => {
  const node = { texts: [], kids: [] };
  const p = new Proxy(() => p, {
    get: (_, k) => {
      if (k === "then") return undefined;
      if (k === "node") return node;
      if (k === "when") return (c, f) => (c ? f(p) : p);
      if (k === "on_click") return (f) => ((node.click = f), p);
      if (k === "child") return (x) => (typeof x === "string" ? node.texts.push(x) : node.kids.push(x), p);
      if (k === "children") return (xs) => ((Array.isArray(xs) ? xs : [xs]).forEach((x) => (typeof x === "string" ? node.texts.push(x) : node.kids.push(x))), p);
      return () => p;
    },
  });
  return p;
};
export const div = el, svg = el, image = el, h_flex = el, v_flex = el, Textarea = { new: el }, Popup = { new: (_id, inner) => { const p = el(); p.node.kids.push(inner); return p; } };
`;
registerHooks({
  resolve: (spec, ctx, next) => (spec === "gpui-kit" || spec === "gpui-base" ? { url: `data:text/javascript,${encodeURIComponent(STUB)}`, shortCircuit: true } : next(spec, ctx)),
});
const { autoRow, card, laterLine, linkButton, panelCard, questionLine } = await import("../mods/qboard/card.js");

const texts = (p) => [...p.node.texts, ...p.node.kids.flatMap((k) => (k?.node ? texts(k) : []))];

const t = { border: "B", foreground: "F", dim: "D", muted: "M", input: "I", raised: "R", background: "K", blocked: "X", solid: "S", solid_foreground: "SF", surface: "U", ansi2: "green", ansi4: "blue" };
const ui = { follower: false, now: 0, locked: false, files: new Map(), press() {}, open() {} };
const q = { kind: "q", id: "Q3", text: "Retry stuck upload?", context: "Upload stuck 2h; a retry sends it again.", options: ["yes", "no"], status: "open", at: "x" };

test("an open card shows the context line under the question", () => {
  const all = texts(card(t, "s1", q, ui));
  assert.ok(all.includes(q.context));
  assert.ok(all.indexOf(q.text) < all.indexOf(q.context));
});

test("a card with no context shows no context line", () => {
  const { context: _c, ...plain } = q;
  const rows = (x) => card(t, "s1", x, ui).node.kids.length;
  assert.equal(rows(q), rows(plain) + 1);
});

test("a compact line shows id, question and lean; clicking the question expands it", () => {
  const got = [];
  const line = questionLine(t, "s1", { ...q, lean: 1 }, { follower: false, locked: false, press: (_cx, kind, n) => got.push([kind, n]), expand: () => got.push(["expand"]) });
  const all = texts(line);
  assert.ok(all.includes("Q3") && all.includes(q.text) && all.includes("1 yes"));
  assert.ok(!all.includes(q.context));
  clicks(line).forEach((f) => f({}, cx));
  assert.deepEqual(got, [["expand"], ["option", 1]]);
});

const clicks = (p) => [...(p.node.click ? [p.node.click] : []), ...p.node.kids.flatMap((k) => (k?.node ? clicks(k) : []))];

const cx = { stop_propagation() {} };

test("a link chip with a remove hook gets an x that unlinks it; without one, or with the x hidden, it only opens", () => {
  const link = { target: "https://x/a", label: "a" };
  const got = [];
  const hooks = { home: "/h", open: (target) => got.push(["open", target]) };
  assert.equal(clicks(linkButton(t, "l", link, hooks)).length, 1);
  const remove = (c, l) => got.push(["remove", l.target]);
  assert.equal(clicks(linkButton(t, "l", link, { ...hooks, remove, showX: false })).length, 1);
  const both = clicks(linkButton(t, "l", link, { ...hooks, remove }));
  assert.equal(both.length, 2);
  both.forEach((f) => f({}, cx));
  assert.deepEqual(got, [["open", "https://x/a"], ["remove", "https://x/a"]]);
});

test("an open card has a Later button before Skip that presses later", () => {
  const got = [];
  const c = card(t, "s1", q, { ...ui, press: (_cx, kind) => got.push(kind) });
  const all = texts(c);
  assert.ok(all.indexOf("Later") >= 0 && all.indexOf("Later") < all.indexOf("Skip"));
  clicks(c).forEach((f) => f({}, cx));
  assert.ok(got.includes("later"));
});

test("the later line lists each parked id; a click brings that one back", () => {
  const got = [];
  const line = laterLine(t, "s1", [{ id: "Q3" }, { id: "Q5" }], { unpark: (_cx, id) => got.push(id) });
  assert.deepEqual(texts(line), ["later:", "Q3", "Q5"]);
  clicks(line).forEach((f) => f({}, cx));
  assert.deepEqual(got, ["Q3", "Q5"]);
});

test("an auto row shows the question text, and its x dismisses without undoing", () => {
  const got = [];
  const picked = { ...q, status: "answered", answer: { option: 1, at: "2026-11-26T11:00:00Z", auto: true } };
  const row = autoRow(t, "s1", picked, { follower: false, now: Date.parse("2026-11-26T12:00:00Z"), locked: false, undo: () => got.push("undo"), dismiss: () => got.push("dismiss") });
  const all = texts(row);
  assert.ok(all.includes("Auto picked 1: yes") && all.includes(q.text));
  clicks(row).forEach((f) => f({}, cx));
  assert.deepEqual(got, ["undo", "dismiss"]);
});

test("an auto row whose undo is in flight has no live x", () => {
  const got = [];
  const picked = { ...q, status: "answered", answer: { option: 1, at: "2026-11-26T11:00:00Z", auto: true } };
  const row = autoRow(t, "s1", picked, { follower: false, now: Date.parse("2026-11-26T12:00:00Z"), locked: true, undo: () => got.push("undo"), dismiss: () => got.push("dismiss") });
  clicks(row).forEach((f) => f({}, cx));
  assert.ok(!got.includes("dismiss"));
});

test("an actions section draws its pill first in the same row as the buttons", () => {
  const got = [];
  const panel = { sections: [{ id: "g", type: "actions", pill: { text: "relax until 20:10", tip: "gate mode" }, buttons: [{ action: "n", label: "gate normal", tip: "back to normal" }, { action: "a", label: "gate afk" }] }] };
  const c = panelCard(t, "s1abcdef", panel, { ...ui, locked: () => false, act: (_cx, action) => got.push(action) });
  assert.deepEqual(texts(c), ["relax until 20:10", "gate normal", "gate afk"]);
  clicks(c).forEach((f) => f({}, cx));
  assert.deepEqual(got, ["n", "a"]);
});

test("an actions section without a pill draws only its buttons", () => {
  const panel = { sections: [{ id: "g", type: "actions", buttons: [{ action: "n", label: "gate normal" }] }] };
  assert.deepEqual(texts(panelCard(t, "s1abcdef", panel, { ...ui, locked: () => false, act() {} })), ["gate normal"]);
});
