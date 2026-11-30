import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { newClaims, questionClaim, unclaimed } from "../mods/qboard/format.js";

const STUB = `
const el = () => {
  const p = new Proxy(() => p, {
    get: (_, k) => (k === "then" ? undefined : k === "when" ? (c, f) => (c ? f(p) : p) : k === "map" ? (f) => f(p) : () => p),
  });
  return p;
};
export const div = el, svg = el, image = el, h_flex = el, v_flex = el, Textarea = { new: el }, Popup = { new: el };
`;
registerHooks({
  resolve: (spec, ctx, next) => (spec === "gpui-kit" || spec === "gpui-base" ? { url: `data:text/javascript,${encodeURIComponent(STUB)}`, shortCircuit: true } : next(spec, ctx)),
});
const { VIEWS } = await import("../mods/qboard/views/index.js");
const { panelCard } = await import("../mods/qboard/card.js");

const t = { border: "B", foreground: "F", dim: "D", muted: "M", accent: "A", input: "I", raised: "R", background: "K", blocked: "X", ansi1: "red", ansi2: "green", ansi3: "yellow", ansi4: "blue" };
const q7 = { id: "Q7", text: "rename?", options: ["a", "b"], lean: 1, sid: "s1" };
const q8 = { id: "Q8", text: "keep?", options: ["y", "n"], sid: "s1" };
const link = { target: "https://x/pr/1", label: "PR" };

function hostUi(claims, sid = "s1") {
  return {
    claims,
    now: 0,
    locked: () => false,
    act() {},
    open() {},
    focus() {},
    followers: () => [],
    questions: [q7, q8].map((q) => ({ ...q, sid })),
    links: [link],
    questionCard: (q) => {
      claims.add(questionClaim(q.sid, q.id));
      return {};
    },
  };
}

function withView(side, fn) {
  VIEWS["claim-test"] = { side };
  try {
    return fn({ title: "x", sections: [], view: "claim-test", data: {} });
  } finally {
    delete VIEWS["claim-test"];
  }
}

test("a claimed question is left out of the shared cards", () => {
  const claims = newClaims();
  withView((_t, _d, ui) => [ui.questionCard(ui.questions[0])], (panel) => panelCard(t, "s1", panel, hostUi(claims)));
  assert.deepEqual(unclaimed("s1", [q7, q8], claims).map((q) => q.id), ["Q8"]);
});

test("a view that draws no question leaves every question shared", () => {
  const claims = newClaims();
  withView(() => [], (panel) => panelCard(t, "s1", panel, hostUi(claims)));
  assert.deepEqual(unclaimed("s1", [q7, q8], claims).map((q) => q.id), ["Q7", "Q8"]);
});

test("a view that throws after claiming drops its claims and does not throw into the host", () => {
  const claims = newClaims();
  const errors = console.error;
  console.error = () => {};
  try {
    withView((_t, _d, ui) => {
      ui.questionCard(ui.questions[0]);
      throw new Error("boom");
    }, (panel) => panelCard(t, "s1", panel, hostUi(claims)));
  } finally {
    console.error = errors;
  }
  assert.deepEqual(unclaimed("s1", [q7, q8], claims).map((q) => q.id), ["Q7", "Q8"]);
});

test("a later view that throws keeps the claims an earlier view made", () => {
  const claims = newClaims();
  claims.run(() => claims.add(questionClaim("lead", "Q1")));
  assert.throws(() => claims.run(() => {
    claims.add(questionClaim("lead", "Q1"));
    claims.add(questionClaim("f1", "Q2"));
    throw new Error("boom");
  }));
  assert.equal(claims.has(questionClaim("lead", "Q1")), true);
  assert.equal(claims.has(questionClaim("f1", "Q2")), false);
});

test("claims are per render and per session", () => {
  const claims = newClaims();
  claims.add(questionClaim("s1", "Q7"));
  assert.deepEqual(unclaimed("s2", [q7], claims).map((q) => q.id), ["Q7"]);
  assert.deepEqual(unclaimed("s1", [q7], newClaims()).map((q) => q.id), ["Q7"]);
});

test("an older host without the hook fields passes undefined, the view must check", () => {
  let seen = null;
  withView((_t, _d, ui) => {
    seen = { card: typeof ui.questionCard, questions: ui.questions, links: ui.links, of: typeof ui.questionsOf };
    return [];
  }, (panel) => panelCard(t, "s1", panel, { now: 0, locked: () => false, act() {}, open() {}, focus() {}, followers: () => [] }));
  assert.deepEqual(seen, { card: "undefined", questions: [], links: [], of: "undefined" });
});

test("fold toggles per session and part, and drops keys of gone sessions", async () => {
  const { FOLD_KEY, foldKey, isFolded, toggleFold } = await import("../mods/qboard/format.js");
  assert.equal(FOLD_KEY, "qboard.folded");
  const live = new Set(["s1", "s2"]);
  let map = toggleFold({ [foldKey("gone", "meta")]: true }, "s1", "links", live);
  assert.deepEqual(map, { [foldKey("s1", "links")]: true });
  assert.equal(isFolded(map, "s1", "links"), true);
  assert.equal(isFolded(map, "s2", "links"), false);
  assert.equal(isFolded(map, "s1", "panel"), false);
  map = toggleFold(map, "s1", "links", live);
  assert.deepEqual(map, {});
  assert.equal(isFolded(undefined, "s1", "links"), false);
});

test("folded summaries: links count, question lean", async () => {
  const { leanOf, plural } = await import("../mods/qboard/format.js");
  assert.equal(plural(3, "link"), "3 links");
  assert.equal(plural(1, "link"), "1 link");
  assert.deepEqual(leanOf(q7), { n: 1, label: "a" });
  assert.equal(leanOf(q8), null);
  assert.equal(leanOf({ lean: 3, options: ["a"] }), null);
});

test("blocks group into foldable parts in draw order", async () => {
  const { foldParts, sectionBlocks } = await import("../mods/qboard/format.js");
  const parts = foldParts(sectionBlocks([q7, q8], [{ id: "Q2" }], [link], false, { title: "x", sections: [] }));
  assert.deepEqual(parts.map((p) => [p.key, p.blocks.length]), [["links", 1], ["questions", 3], ["panel", 1]]);
  assert.deepEqual(foldParts(sectionBlocks([], [], [], true)).map((p) => p.key), ["links"]);
});

test("every side pane part has a tooltip", async () => {
  const { PART_OF, PART_TIP } = await import("../mods/qboard/format.js");
  for (const key of ["session", "follower", "meta", ...Object.values(PART_OF)]) assert.ok(PART_TIP[key], key);
});

test("fold box tooltip names the action and the part", async () => {
  const { foldTip } = await import("../mods/qboard/format.js");
  assert.equal(foldTip("links", false), "Fold links");
  assert.equal(foldTip("session", true), "Unfold session");
});

test("view link tooltip: label and full target, home as ~", async () => {
  const { linkTip } = await import("../mods/qboard/format.js");
  assert.equal(linkTip({ target: "/h/p/plan.html", label: "plan" }, "/h"), "Open plan: ~/p/plan.html");
  assert.equal(linkTip({ target: "https://github.com/o/r/pull/1", label: "PR" }, "/h"), "Open PR: https://github.com/o/r/pull/1");
  assert.equal(linkTip({ target: "/x/a.log" }, "/h"), "Open /x/a.log");
});

test("idHash is stable per text and differs between targets", async () => {
  const { idHash } = await import("../mods/qboard/format.js");
  assert.equal(idHash("https://x/pr/1"), idHash("https://x/pr/1"));
  assert.notEqual(idHash("https://x/pr/1"), idHash("https://x/pr/2"));
});
