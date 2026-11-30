import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TABS, stackActive } from "../mods/qpanel/format.js";

const layout = JSON.parse(readFileSync(new URL("../layouts/qflow.json", import.meta.url), "utf8"));

test("the panel stack opens on qboard", () => {
  assert.equal(stackActive(layout, "panel-body"), "qboard");
});

test("no active field => first child; unknown stack => null", () => {
  assert.equal(stackActive({ id: "s", type: "stack", children: [{ id: "a" }, { id: "b" }] }, "s"), "a");
  assert.equal(stackActive(layout, "nope"), null);
});

test("every tab names a child of the panel stack", () => {
  const find = (n) => (n.id === "panel-body" ? n : (n.children ?? []).map(find).find(Boolean));
  const ids = find(layout).children.map((c) => c.id);
  assert.deepEqual(TABS.map(([id]) => id).filter((id) => !ids.includes(id)), []);
});
