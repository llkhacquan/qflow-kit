import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const GPUI = `
const el = () => {
  const node = { ids: [], kids: [] };
  const p = new Proxy(() => p, {
    get: (_, k) => {
      if (k === "then") return undefined;
      if (k === "node") return node;
      if (k === "when") return (c, f) => (c ? f(p) : p);
      if (k === "map") return (f) => f(p);
      if (k === "id") return (x) => (node.ids.push(x), p);
      if (k === "child") return (x) => (x?.node && node.kids.push(x), p);
      if (k === "children") return (xs) => ((Array.isArray(xs) ? xs : [xs]).forEach((x) => x?.node && node.kids.push(x)), p);
      return () => p;
    },
  });
  return p;
};
export class View {}
export const div = el, svg = el, image = el, h_flex = el, v_flex = el, Textarea = { new: el };
export const Popup = { new: (_id, inner) => { const p = el(); p.node.kids.push(inner); return p; } };
export const TextareaState = { new: () => ({ set_auto_grow() {}, on() {}, release() {}, value: () => "" }) };
`;
const HERDR = `
export const agents = () => [], focused = () => null, panes = () => [], run = () => {}, theme = () => ({}), home = () => "/h";
export const checking = () => true, readTextFile = async () => null, watchFolder = async () => [], exec = async () => ({ code: 0 });
export const notify = () => {}, shared = () => ({}), setShared = () => {};
`;
const stub = (src) => ({ url: `data:text/javascript,${encodeURIComponent(src)}`, shortCircuit: true });
registerHooks({
  resolve: (spec, ctx, next) => (spec === "gpui-kit" || spec === "gpui-base" ? stub(GPUI) : spec === "herdr" ? stub(HERDR) : next(spec, ctx)),
});
const { default: QBoard } = await import("../mods/qboard/main.js");
const { newClaims } = await import("../mods/qboard/format.js");

const LEAD = "leadsid1";
const FOLLOWER = "follow01";
const t = new Proxy({}, { get: (_, k) => String(k) });
const cx = { timer: { every() {}, after: () => ({ cancel() {} }) }, notify() {}, spawn() {} };

const ask = (id) => ({ kind: "q", id, status: "open", text: `question ${id}`, options: ["a", "b"], lean: 1, at: "2026-11-29T09:00:00Z" });
const LINKS = [
  { target: "https://github.com/o/r/pull/7", label: "PR", at: "2026-11-29T08:00:00Z" },
  { target: "https://linear.app/o/issue/ABC-1", label: "ticket", at: "2026-11-29T08:00:00Z" },
];

const VIEW_DATA = {
  plain: { title: "steps", sections: [{ type: "steps", items: [{ label: "build", status: "in_progress" }] }] },
  "task-flow": { view: "task-flow", sections: [], data: { pr: "https://github.com/o/r/pull/7", phases: [{ label: "review", status: "in_progress" }], blocked: { Q1: "review" } } },
  "pr-babysit": { view: "pr-babysit", sections: [], data: { round: 1, stage: "found", comments: [{ who: "bot", where: "a.go:1", text: "why?", decision: "discuss", q: "Q1" }] } },
  "pr-approver": { view: "pr-approver", sections: [], data: { focus: { pr: "acme#7", title: "fee" }, prs: [{ pr: "acme#7", bot: "ok", verdict: "review", links: [{ label: "diff", target: "https://github.com/o/acme/pull/7/files" }] }], buttons: [{ action: "approve", label: "approve" }] } },
  lead: { view: "lead", sections: [], data: { group: "g" } },
};

function board(view, n) {
  const v = new QBoard();
  v.init({}, cx);
  const own = { items: [ask("Q1"), ask("Q2")].slice(0, n), links: LINKS, panel: VIEW_DATA[view] };
  v.feeds = [{ sessionId: LEAD, cwd: "/w/lead" }, { sessionId: FOLLOWER, cwd: "/w/f" }];
  v.boards = new Map([[LEAD, own], [FOLLOWER, { items: [ask("Q5")], links: LINKS }]]);
  if (view === "lead") {
    v.members = new Map([[LEAD, { role: "leader", group: "g" }], [FOLLOWER, { role: "follower", group: "g", task: "fix-fee" }]]);
    v.leaderOf = new Map([["g", LEAD]]);
  }
  return v;
}

const idsOf = (el) => [...el.node.ids, ...el.node.kids.flatMap(idsOf)];

// the first id in draw order names the element itself; later ones are its children
function kindOf(el) {
  const id = idsOf(el)[0] ?? "";
  if (/^qb-h-|^qb-m-/.test(id)) return "header";
  if (/-p-links$|-links$/.test(id)) return "links";
  if (/-p-questions$|^qb-\w+-Q\d+(-line)?$|^qb-\w+-later$/.test(id)) return "questions";
  if (/-p-panel$|-panel$/.test(id)) return "body";
  return `? ${id}`;
}

const blockKinds = (rows) => rows.map(kindOf).filter((k, i, all) => k !== all[i - 1]);

for (const view of Object.keys(VIEW_DATA)) {
  for (const n of [0, 2]) {
    test(`${view} with ${n} open questions draws header, links, questions, body`, () => {
      const v = board(view, n);
      v.fullDrawn = false;
      const rows = v.section(t, LEAD, null, "dev/x", { follower: false }, newClaims());
      assert.deepEqual(blockKinds(rows), n ? ["header", "links", "questions", "body"] : ["header", "links", "body"]);
      const body = rows.filter((r) => kindOf(r) === "body");
      const own = idsOf({ node: { ids: [], kids: body } }).filter((id) => /^qb-leadsid1-(Q\d+|lk-)/.test(id));
      assert.deepEqual(own, [], "the view body draws no own card and no pinned link");
    });
  }
}

test("only the first card drawn is full size; the rest are one line until expanded", () => {
  const v = board("plain", 2);
  v.fullDrawn = false;
  const ids = idsOf({ node: { ids: [], kids: v.section(t, LEAD, null, null, { follower: false }, newClaims()) } });
  assert.ok(ids.includes(`qb-${LEAD}-Q1`));
  assert.ok(ids.includes(`qb-${LEAD}-Q2-line`) && !ids.includes(`qb-${LEAD}-Q2`));
  v.openCards.add(`${LEAD}/Q2`);
  v.fullDrawn = false;
  const open = idsOf({ node: { ids: [], kids: v.section(t, LEAD, null, null, { follower: false }, newClaims()) } });
  assert.ok(open.includes(`qb-${LEAD}-Q2`));
});

test("lead view: follower questions draw under its row in the body, after the lead's own questions", () => {
  const v = board("lead", 2);
  v.fullDrawn = false;
  const rows = v.section(t, LEAD, null, null, { follower: false }, newClaims());
  const body = idsOf({ node: { ids: [], kids: rows.filter((r) => kindOf(r) === "body") } });
  assert.ok(body.includes(`qb-${FOLLOWER}-Q5-line`), "follower card is compact: the lead's Q1 was the first card");
  assert.ok(body.some((id) => /-ll-follow01$/.test(id)), "follower row shows a link count chip");
});

test("an expanded card has a Fold button; the first full card has none", () => {
  const v = board("plain", 2);
  v.openCards.add(`${LEAD}/Q2`);
  v.fullDrawn = false;
  const ids = idsOf({ node: { ids: [], kids: v.section(t, LEAD, null, null, { follower: false }, newClaims()) } });
  assert.ok(ids.includes(`qb-${LEAD}-Q2-fold`));
  assert.ok(!ids.includes(`qb-${LEAD}-Q1-fold`));
});

test("lead view: an opened follower strip opens links but has no x", () => {
  const v = board("lead", 0);
  v.openStrips.add(FOLLOWER);
  v.hoverLink = `qb-${FOLLOWER}-lk-${LINKS[0].target}`;
  v.fullDrawn = false;
  const ids = idsOf({ node: { ids: [], kids: v.section(t, LEAD, null, null, { follower: false }, newClaims()) } });
  assert.ok(ids.some((id) => id.startsWith(`qb-${FOLLOWER}-lk-`)));
  assert.ok(!ids.some((id) => id.startsWith(`qb-${FOLLOWER}-lk-`) && id.endsWith("-x")));
});

test("a parked card leaves the cards for the later line at the end of the questions block; the next card is full", () => {
  const v = board("plain", 2);
  v.boards.get(LEAD).items[0].later = { at: "2026-11-29T09:01:00Z" };
  v.fullDrawn = false;
  const rows = v.section(t, LEAD, null, null, { follower: false }, newClaims());
  assert.deepEqual(blockKinds(rows), ["header", "links", "questions", "body"]);
  const ids = idsOf({ node: { ids: [], kids: rows } });
  assert.ok(ids.includes(`qb-${LEAD}-Q2`) && !ids.some((id) => new RegExp(`^qb-${LEAD}-Q1(-line)?$`).test(id)));
  assert.ok(ids.indexOf(`qb-${LEAD}-later`) > ids.indexOf(`qb-${LEAD}-Q2`));
  assert.ok(ids.indexOf(`qb-${LEAD}-later`) < ids.indexOf(`qb-${LEAD}-panel`));
});

test("a Later press parks the card at once, before the session reads its inbox", () => {
  const v = board("plain", 2);
  v.press(cx, LEAD, "Q1", "later");
  v.fullDrawn = false;
  const ids = idsOf({ node: { ids: [], kids: v.section(t, LEAD, null, null, { follower: false }, newClaims()) } });
  assert.ok(ids.includes(`qb-${LEAD}-later-Q1`) && ids.includes(`qb-${LEAD}-Q2`));
  v.park(cx, LEAD, "Q1", false);
  v.fullDrawn = false;
  const back = idsOf({ node: { ids: [], kids: v.section(t, LEAD, null, null, { follower: false }, newClaims()) } });
  assert.ok(back.includes(`qb-${LEAD}-Q1`) && !back.includes(`qb-${LEAD}-later`));
});

test("lead view: a parked follower card is not drawn in the body", () => {
  const v = board("lead", 2);
  v.boards.get(FOLLOWER).items[0].later = { at: "2026-11-29T09:01:00Z" };
  v.fullDrawn = false;
  const body = idsOf({ node: { ids: [], kids: v.section(t, LEAD, null, null, { follower: false }, newClaims()).filter((r) => kindOf(r) === "body") } });
  assert.ok(!body.some((id) => id.includes(`${FOLLOWER}-Q5`)));
});
