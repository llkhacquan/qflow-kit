import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const STUB = `
const el = () => {
  const node = { kids: [], calls: [] };
  const p = new Proxy(() => p, {
    get: (_, k) => {
      if (k === "then") return undefined;
      if (k === "node") return node;
      if (k === "when") return (c, f) => (c ? f(p) : p);
      if (k === "map") return (f) => f(p);
      if (k === "on_hover") return (f) => ((node.hover = f), p);
      if (k === "content") return (x) => ((node[k] = x), p);
      if (k === "child") return (x) => (node.kids.push(x), p);
      if (k === "children") return (xs) => ((Array.isArray(xs) ? xs : [xs]).forEach((x) => node.kids.push(x)), p);
      return (...args) => (node.calls.push([k, ...args]), p);
    },
  });
  return p;
};
export class View {}
export const div = el, svg = el, image = el, h_flex = el, v_flex = el;
export const Popup = { new: (id, trigger) => { const p = el().id(id); p.node.trigger = trigger; return p; } };
`;
registerHooks({
  resolve: (spec, ctx, next) => (spec === "gpui-kit" || spec === "gpui-base" ? { url: `data:text/javascript,${encodeURIComponent(STUB)}`, shortCircuit: true } : next(spec, ctx)),
});
const { card, pill, sleepPill, terminalPill } = await import("../mods/qsidebar/card.js");

const t = new Proxy({}, { get: (_, k) => `t.${String(k)}` });
const a = { address: "t1", status: "idle", focused: false, program: {} };
const base = { click() {}, menu() {}, open: 0, parked: 0, panes: [], cursor: false };


const colors = (el) => {
  const out = [];
  const walk = (n) => { out.push(...n.node.calls.filter(([k]) => k === "border_color" || k === "bg").map(([k, c]) => `${k}:${c}`)); n.node.kids.forEach((k) => k?.node && walk(k)); };
  walk(el);
  return out;
};

const row = (el) => el.node.trigger ?? el;

for (const [name, make] of [
  ["card", (info) => row(card(t, a, null, info))],
  ["pill", (info) => row(pill(t, a, null, info))],
  ["terminal pill", (info) => terminalPill(t, a, info)],
]) {
  test(`${name}: hovered looks like the key cursor`, () => {
    const cursor = colors(make({ ...base, cursor: true }));
    assert.deepEqual(colors(make({ ...base, hovered: true })), cursor);
    assert.notDeepEqual(colors(make({ ...base })), cursor);
  });

  test(`${name}: forwards hover events`, () => {
    const got = [];
    const el = make({ ...base, onHover: (on) => got.push(on) });
    el.node.hover(true, {});
    el.node.hover(false, {});
    assert.deepEqual(got, [true, false]);
  });
}

for (const [name, make] of [["card", card], ["pill", pill]]) {
  test(`${name}: detail card shows only while info.detail is set`, () => {
    assert.equal(make(t, a, null, { ...base, now: 0 }).node.content, undefined);
    const got = [];
    const el = make(t, a, null, { ...base, now: 0, detail: { hover: (on) => got.push(on) } });
    assert.ok(el.node.trigger?.node);
    el.node.content.node.hover(true, {});
    assert.deepEqual(got, [true]);
  });

  test(`${name}: popup fills like the row it wraps`, () => {
    const calls = make(t, a, null, { ...base, now: 0, onSpine: true }).node.calls.map(([k]) => k);
    assert.ok(calls.includes("flex_1") && calls.includes("min_w"));
  });
}

const callsOf = (el, k) => el.node.calls.filter(([c]) => c === k);
const textOf = (el) => el.node.kids.map((k) => (k?.node ? textOf(k) : String(k))).join("");

test("sleep fold closed: one dashed pill that lists the names", () => {
  const got = [];
  const el = sleepPill(t, "g", ["a", "b"], "3m", false, { click: () => got.push("toggle") });
  assert.equal(callsOf(el, "id")[0][1], "sleep-g");
  assert.ok(callsOf(el, "border_dashed").length && callsOf(el, "rounded_full").length);
  assert.match(textOf(el), /❄ 2 hibernating· a b3m/);
  callsOf(el, "on_click")[0][1]();
  assert.deepEqual(got, ["toggle"]);
});

test("sleep fold open: the rows sit inside the dashed cell, under its header", () => {
  const got = [];
  const rows = [pill(t, a, null, base), pill(t, { ...a, address: "t2" }, null, base)];
  const el = sleepPill(t, "g", ["a", "b"], "3m", true, { click: () => got.push("toggle") }, rows);
  assert.ok(callsOf(el, "border_dashed").length);
  const [head, ...inner] = el.node.kids;
  assert.deepEqual(inner, rows);
  assert.equal(callsOf(head, "id")[0][1], "sleep-g");
  assert.equal(callsOf(head, "border").length, 0);
  assert.match(textOf(head), /▾❄ 2 hibernating3m/);
  callsOf(head, "on_click")[0][1]();
  assert.deepEqual(got, ["toggle"]);
});
