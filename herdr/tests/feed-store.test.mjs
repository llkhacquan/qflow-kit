import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { changedNames, feedStore } from "../mods/qsidebar/feeds.js";

const DIR = "/h/.local/state/tmux-sidebar/session";

function fakeFS(files) {
  const io = {
    files,
    reads: [],
    dirReads: 0,
    async readdir() {
      io.dirReads++;
      return Object.keys(io.files);
    },
    async readText(path) {
      const name = path.slice(DIR.length + 1);
      io.reads.push(name);
      return io.files[name] ?? null;
    },
  };
  return io;
}

const feed = (sid, status = "idle") => JSON.stringify({ sessionId: sid, status });
const sids = (store) => store.list().map((f) => f.sessionId).sort();

test("qboard, qheader and qsidebar carry byte-equal feeds.js", () => {
  const read = (mod) => readFileSync(new URL(`../mods/${mod}/feeds.js`, import.meta.url), "utf8");
  assert.equal(read("qboard"), read("qsidebar"));
  assert.equal(read("qheader"), read("qsidebar"));
});

test("changedNames keeps json names in the dir and asks for a rescan otherwise", () => {
  assert.deepEqual(changedNames(DIR, [`${DIR}/a.json`, `${DIR}/a.json`, `${DIR}/a.json.tmp`]), ["a.json"]);
  assert.deepEqual(changedNames(DIR, ["/private/h/.local/state/tmux-sidebar/session/b.json"]), ["b.json"]);
  assert.equal(changedNames(DIR, []), null);
  assert.equal(changedNames(DIR, [DIR]), null);
  assert.equal(changedNames(DIR, [`${DIR}/a.json`, "/elsewhere/x.json"]), null);
});

test("a feed event rereads only the changed file", async () => {
  const files = { "x.json": "not a feed" };
  for (let i = 0; i < 187; i++) files[`s${i}.json`] = feed(`s${i}`, i < 162 ? "ended" : "idle");
  const io = fakeFS(files);
  const store = feedStore(DIR, io, () => 0);
  await store.update([]);
  assert.equal(io.reads.length, 188);
  assert.equal(store.list().length, 25);

  io.reads = [];
  io.files["s170.json"] = feed("s170", "busy");
  await store.update([`${DIR}/s170.json`]);
  assert.deepEqual(io.reads, ["s170.json"]);
  assert.equal(io.dirReads, 1);
  assert.equal(store.list().find((f) => f.sessionId === "s170").status, "busy");
});

test("a feed that ends, goes away or breaks mid-write updates the list right", async () => {
  const io = fakeFS({ "a.json": feed("a"), "b.json": feed("b"), "c.json": feed("c") });
  const store = feedStore(DIR, io);
  await store.update([]);
  io.files["a.json"] = feed("a", "ended");
  delete io.files["b.json"];
  io.files["c.json"] = '{"sessionId":';
  await store.update([`${DIR}/a.json`, `${DIR}/b.json`, `${DIR}/c.json`]);
  assert.deepEqual(sids(store), ["c"]);
  io.files["a.json"] = feed("a", "busy");
  await store.update([`${DIR}/a.json`]);
  assert.deepEqual(sids(store), ["a", "c"]);
});

test("a rescan drops files gone from the dir", async () => {
  const io = fakeFS({ "a.json": feed("a"), "b.json": feed("b") });
  const store = feedStore(DIR, io);
  await store.update([]);
  delete io.files["a.json"];
  await store.update([DIR]);
  assert.deepEqual(sids(store), ["b"]);
});

test("an older read finishing last does not overwrite a newer one", async () => {
  const pending = [];
  const io = { readdir: async () => [], readText: () => new Promise((resolve) => pending.push(resolve)) };
  const store = feedStore(DIR, io, () => 0);
  await store.refresh();
  const old = store.update([`${DIR}/a.json`]);
  const fresh = store.update([`${DIR}/a.json`]);
  pending[1](feed("a", "busy"));
  await fresh;
  pending[0](feed("a", "idle"));
  await old;
  assert.equal(store.list()[0].status, "busy");
});

test("a read that never settles does not block a later update", async () => {
  let stall = true;
  const io = {
    readdir: async () => [],
    readText: (path) => (stall ? new Promise(() => {}) : Promise.resolve(feed(path.endsWith("a.json") ? "a" : "b"))),
  };
  const store = feedStore(DIR, io, () => 0);
  await store.refresh();
  void store.update([`${DIR}/a.json`]);
  stall = false;
  await store.update([`${DIR}/b.json`]);
  assert.deepEqual(sids(store), ["b"]);
});

test("60 s after the last full scan, an update or refresh rescans to heal a missed event", async () => {
  let clock = 0;
  const io = fakeFS({ "a.json": feed("a"), "b.json": feed("b") });
  const store = feedStore(DIR, io, () => clock);
  await store.refresh();
  assert.equal(io.dirReads, 1);
  io.files["a.json"] = feed("a", "ended");
  clock = 59999;
  await store.refresh();
  await store.update([`${DIR}/b.json`]);
  assert.deepEqual(sids(store), ["a", "b"]);
  clock = 60000;
  await store.update([`${DIR}/b.json`]);
  assert.equal(io.dirReads, 2);
  assert.deepEqual(sids(store), ["b"]);
  io.files["b.json"] = feed("b", "ended");
  clock = 120000;
  await store.refresh();
  assert.deepEqual(sids(store), []);
});

test("a full scan that never finishes leaves the store stale, so the next caller rescans", async () => {
  let stall = true;
  const io = { readdir: async () => ["a.json"], readText: () => (stall ? new Promise(() => {}) : Promise.resolve(feed("a"))) };
  const store = feedStore(DIR, io, () => 0);
  void store.refresh();
  await new Promise((r) => setImmediate(r));
  stall = false;
  await store.refresh();
  assert.deepEqual(sids(store), ["a"]);
});
