import { test } from "node:test";
import assert from "node:assert/strict";
import { detailOf, firstOpen, sessionMeta, SLEEP_OPEN_KEY, isSleepOpen, followerName, sleepSplit, FOLDED_KEY, foldAll, foldSplit, isFolded, RAINBOW, attnQueue, attnState, nextAttn, lerpHex, rainbowAt, sweepColor, ageShort, ago, arrange, groupMembers, tabStacks, authText, cardKey, isCollapsed, menuItems, canCompact, setCollapsed, contextInfo, shellSessions, shellWaiting, focusTerminal, freshKeys, HISTORY_MAX, pushHistory, settleFocus, stepHistory, SWIPE_GAP_MS, SWIPE_PX, swipeStep, hasNode, isHerdrBoard, navKey, openIds, parkedCount, rollup, costText, joinFeeds, modelLogo, modelName, parseSnapshot, shortPath, shortTokens, sleepersByTerminal, stepCursor, toolLabel, usageRows, withTerminals } from "../mods/qsidebar/format.js";

const claude = (address, pane) => ({ address, pane, app: "claude-code", program: { key: "claude" } });
const feed = (sessionId, extra) => ({ sessionId, status: "idle", updatedAt: 1, hcTerminal: "", cwd: "", ...extra });
const cwds = (map) => (a) => map[a.pane] ?? null;

test("a feed joins its agent by hcTerminal, newest live feed wins", () => {
  const joined = joinFeeds(
    [claude("t1", "p1"), claude("t2", "p2")],
    [
      feed("old", { hcTerminal: "t1", updatedAt: 1 }),
      feed("new", { hcTerminal: "t1", updatedAt: 2 }),
      feed("gone", { hcTerminal: "t2", updatedAt: 9, status: "ended" }),
    ],
    cwds({}),
  );
  assert.equal(joined.get("t1").sessionId, "new");
  assert.equal(joined.has("t2"), false);
});

test("a feed without hcTerminal joins by cwd only when the match is unique", () => {
  const agents = [claude("t1", "p1"), claude("t2", "p2"), claude("t3", "p3")];
  const joined = joinFeeds(
    agents,
    [feed("solo", { cwd: "/a" }), feed("twin1", { cwd: "/b" }), feed("twin2", { cwd: "/b" }), feed("crowd", { cwd: "/c" })],
    cwds({ p1: "/a", p2: "/c", p3: "/c" }),
  );
  assert.equal(joined.get("t1").sessionId, "solo");
  assert.equal(joined.has("t2"), false);
  assert.equal(joined.has("t3"), false);
});

test("the cwd fallback skips agents that are not Claude and agents already joined", () => {
  const codex = { address: "t2", pane: "p2", app: "codex", program: { key: "codex" } };
  const joined = joinFeeds(
    [claude("t1", "p1"), codex],
    [feed("own", { hcTerminal: "t1", cwd: "/a" }), feed("loose", { cwd: "/a" })],
    cwds({ p1: "/a", p2: "/a" }),
  );
  assert.equal(joined.get("t1").sessionId, "own");
  assert.equal(joined.has("t2"), false);
});

test("a tmux session's feed never joins a Herdr agent by cwd", () => {
  const joined = joinFeeds([claude("t1", "p1")], [feed("tmux", { paneId: "%5", cwd: "/a" })], cwds({ p1: "/a" }));
  assert.equal(joined.size, 0);
});

test("a remote agent never joins a local feed", () => {
  const joined = joinFeeds([claude("vps/t1", "p1")], [feed("s", { hcTerminal: "t1", cwd: "/a" })], cwds({ p1: "/a" }));
  assert.equal(joined.size, 0);
});

test("model ids read as family and version", () => {
  assert.equal(modelName("claude-opus-5-5"), "Opus 5.5");
  assert.equal(modelName("claude-sonnet-4-5-20250929[1m]"), "Sonnet 4.5");
  assert.equal(modelName("@cf/zai/glm-5.3"), "@cf/zai/glm-5.3");
  assert.equal(modelLogo("Opus 5.5"), "claude");
  assert.equal(modelLogo("GLM 5.3"), "z-ai");
  assert.equal(modelLogo("@cf/qwen"), null);
});

test("context use gets the sidebar-go tiers", () => {
  assert.deepEqual(contextInfo({ percent: 31.6, window: 200000 }), { tier: "green", percent: 31, used: "62k", text: "62k/200k" });
  assert.equal(contextInfo({ percent: 16, window: 1000000 }).tier, "yellow");
  assert.equal(contextInfo({ percent: 21, window: 1000000 }).tier, "red");
  assert.equal(contextInfo({ percent: -1, window: 200000 }), null);
  assert.equal(contextInfo(null), null);
});

test("tool labels name the verb and a short target", () => {
  assert.equal(toolLabel({ name: "Edit", target: "/w/src/main.js" }), "editing main.js");
  assert.equal(toolLabel({ name: "Grep", target: "foo" }), 'searching "foo"');
  assert.equal(toolLabel({ name: "Agent", target: "review", subagentType: "Explore" }), "spawning explore review");
  assert.equal(toolLabel({ name: "mcp__x__y", target: "z" }), "mcp__x__y");
});

test("paths and ages read short", () => {
  assert.equal(shortPath("/home/me/src/x/app/web", "/home/me"), "~/…/app/web");
  assert.equal(shortPath("/home/me/src", "/home/me"), "~/src");
  assert.equal(shortPath("/home/meow/x", "/home/me"), "/home/meow/x");
  assert.equal(ago(30_000), "just now");
  assert.equal(ago(12 * 60_000), "12m ago");
  assert.equal(ago(3 * 3600_000), "3h ago");
});

test("token counts shorten like sidebar-rust", () => {
  assert.deepEqual([999, 1500, 12_345, 2_500_000, 4_943_096_193].map(shortTokens), ["999", "1.5K", "12K", "2.5M", "4.9B"]);
  assert.deepEqual([12.345, 2348.8].map(costText), ["12.35", "2349"]);
});

test("a stale, broken or missing snapshot hides the footer", () => {
  const text = JSON.stringify({ v: 12, ts: 1000, d: { usage: {} } });
  assert.deepEqual(parseSnapshot(text, 1000 + 30_000), { usage: {} });
  assert.equal(parseSnapshot(text, 1000 + 30_001), null);
  assert.equal(parseSnapshot("{", 1000), null);
  assert.equal(parseSnapshot(null, 1000), null);
});

test("usage rows add cache writes to input", () => {
  const p = { input_tokens: 500, cache_create: 1500, cache_read: 3_000_000, output_tokens: 40_000, cost_usd: 7.5 };
  assert.deepEqual(usageRows({ last7: p, last30: p })[0], { label: "7d", input: "2.0K", cacheRead: "3.0M", output: "40K", cost: "7.50" });
  assert.deepEqual(usageRows(undefined), []);
});

test("auth row names who, org and plan", () => {
  assert.equal(authText({ method: "sub", email: "a@b", org: "O", tier: "max5x" }), "a@b │ O │ max5x sub");
  assert.equal(authText({ method: "api", email: "", org: "", tier: "" }), "api key (env) │ api key (env)");
  assert.equal(authText({ method: "" }), "");
});

const agent = (address, space) => ({ address, space, space_name: space });
const sids = (a) => `s-${a.address}`;

test("arrange puts followers under their leader and keeps the rest in space runs", () => {
  const list = [agent("t1", "A"), agent("t2", "A"), agent("t3", "B"), agent("t4", "A"), agent("t5", "B")];
  const leaders = new Map([["s-t3", "qflow"]]);
  const followers = new Map([
    ["s-t1", { group: "qflow", task: "one" }],
    ["s-t5", { group: "qflow", task: "five" }],
    ["s-t4", { group: "gone", task: "four" }],
  ]);
  const blocks = arrange(list, sids, leaders, followers);
  assert.deepEqual(blocks.map((b) => (b.kind === "group" ? `g:${b.group}` : `s:${b.space}`)), ["s:A", "g:qflow", "s:A"]);
  assert.deepEqual(blocks[0].members.map((a) => a.address), ["t2"]);
  assert.deepEqual(blocks[1].followers.map((f) => [f.agent.address, f.task]), [["t1", "one"], ["t5", "five"]]);
  assert.deepEqual(blocks[2].members.map((a) => a.address), ["t4"]);
});

test("arrange leaves a follower in its space when its leader is not shown", () => {
  const blocks = arrange([agent("t1", "A")], sids, new Map(), new Map([["s-t1", { group: "qflow", task: "x" }]]));
  assert.deepEqual(blocks, [{ kind: "space", space: "A", name: "A", members: [agent("t1", "A")] }]);
});

test("rollup counts blocked as asking, done as idle and hibernating apart", () => {
  assert.deepEqual(rollup(["blocked", "working", "waiting", "hibernating", "idle", "done"], 2), { asking: 1, working: 1, waiting: 1, hibernating: 1, idle: 2, open: 2 });
});

test("openIds lists open qboard items and survives bad files", () => {
  const board = JSON.stringify({ items: [{ id: "Q1", status: "open" }, { id: "Q2", status: "answered" }, { id: "Q3", status: "open" }] });
  assert.deepEqual(openIds(board), ["Q1", "Q3"]);
  assert.deepEqual(openIds("{"), []);
  assert.equal(parkedCount("{"), 0);
  assert.deepEqual(openIds(null), []);
});

test("a parked card leaves openIds and counts as parked", () => {
  const board = JSON.stringify({ items: [{ id: "Q1", status: "open" }, { id: "Q2", status: "open", later: { at: "t" } }, { id: "Q3", status: "answered", later: { at: "t" } }] });
  assert.deepEqual(openIds(board), ["Q1"]);
  assert.equal(parkedCount(board), 1);
  const onlyParked = JSON.stringify({ items: [{ id: "Q2", status: "open", later: { at: "t" } }] });
  assert.equal(attnState("idle", null, null, openIds(onlyParked).length), null);
  assert.equal(attnState("idle", null, null, openIds(board).length), "asked");
});

test("isHerdrBoard is true only for a board marked render herdr", () => {
  assert.equal(isHerdrBoard(JSON.stringify({ render: "herdr", items: [] })), true);
  assert.equal(isHerdrBoard(JSON.stringify({ items: [] })), false);
  assert.equal(isHerdrBoard("{"), false);
  assert.equal(isHerdrBoard(null), false);
});

test("freshKeys reports open ids not seen before and remembers them", () => {
  const seen = new Set(["s1/Q1"]);
  const open = new Map([["s1", ["Q1", "Q3"]], ["s2", ["Q1"]]]);
  assert.deepEqual(freshKeys(open, seen), [{ sid: "s1", id: "Q3" }, { sid: "s2", id: "Q1" }]);
  assert.deepEqual(freshKeys(open, seen), []);
});

test("hasNode finds a block id anywhere in a layout tree", () => {
  const tree = { root: { id: "main", children: [{ id: "panel", children: [{ id: "qboard", content: { mod: "qboard" } }] }] } };
  assert.equal(hasNode(tree, "qboard"), true);
  assert.equal(hasNode(tree, "files"), false);
  assert.equal(hasNode(null, "qboard"), false);
});

test("ageShort is blank under a minute, then m, h, d", () => {
  assert.equal(ageShort(30_000), "");
  assert.equal(ageShort(13 * 60_000), "13m");
  assert.equal(ageShort(5 * 3600_000), "5h");
  assert.equal(ageShort(3 * 86400_000), "3d");
});

test("the sidebar cursor steps through the order and wraps at both ends", () => {
  const order = ["a", "b", "c"];
  assert.equal(stepCursor(order, "a", 1), "b");
  assert.equal(stepCursor(order, "c", 1), "a");
  assert.equal(stepCursor(order, "a", -1), "c");
});

test("a cursor off the list starts at the end it moves from", () => {
  assert.equal(stepCursor(["a", "b"], null, 1), "a");
  assert.equal(stepCursor(["a", "b"], "gone", -1), "b");
  assert.equal(stepCursor([], "a", 1), null);
});

test("sidebar keys: arrows and j/k move, enter picks, escape and q leave", () => {
  const ev = (key, modifiers = {}) => ({ key, modifiers });
  assert.equal(navKey(ev("down")), "down");
  assert.equal(navKey(ev("k")), "up");
  assert.equal(navKey(ev("enter")), "pick");
  assert.equal(navKey(ev("escape")), "leave");
  assert.equal(navKey(ev("q")), "leave");
  assert.equal(navKey(ev("j", { control: true })), null);
  assert.equal(navKey(ev("x")), null);
});

test("a card key is its session id, else its terminal", () => {
  assert.equal(cardKey({ address: "t1" }, { sessionId: "s1" }), "s1");
  assert.equal(cardKey({ address: "t1" }, null), "t1");
});

test("with no entry a follower is collapsed and any other card is not", () => {
  assert.equal(isCollapsed(undefined, "s1", true), true);
  assert.equal(isCollapsed({}, "s1", false), false);
  assert.equal(isCollapsed({ s1: false }, "s1", true), false);
  assert.equal(isCollapsed({ s1: true }, "s1", false), true);
});

test("setCollapsed writes every key and leaves the input alone", () => {
  const map = { a: true };
  assert.deepEqual(setCollapsed(map, ["b", "c"], false), { a: true, b: false, c: false });
  assert.deepEqual(map, { a: true });
  assert.deepEqual(setCollapsed(undefined, ["a"], true), { a: true });
});

test("a card menu offers the opposite of the card's state", () => {
  assert.deepEqual(menuItems({}, { key: "s1", follower: false }), [{ label: "Collapse", keys: ["s1"], value: true }]);
  assert.deepEqual(menuItems({}, { key: "f1", follower: true }), [{ label: "Expand", keys: ["f1"], value: false }]);
});

test("a leader menu adds one action for all its followers", () => {
  const lead = { key: "l", follower: false, followers: ["f1", "f2"] };
  assert.deepEqual(menuItems({}, lead)[1], { label: "Expand all followers", keys: ["f1", "f2"], value: false });
  assert.deepEqual(menuItems({ f2: false }, lead)[1], { label: "Collapse all followers", keys: ["f1", "f2"], value: true });
  assert.equal(menuItems({}, { key: "l", follower: false, followers: [] }).length, 1);
});

test("a card menu ends with send compact when the session can take it", () => {
  const compact = { sid: "s1", name: "qflow" };
  assert.deepEqual(menuItems({}, { key: "s1", follower: false, compact }).at(-1), { label: "Send compact (/wt here)", compact });
  assert.equal(menuItems({}, { key: "l", follower: false, followers: ["f1"], group: "g", compact }, {}).at(-1).compact, compact);
  assert.equal(menuItems({}, { key: "s1", follower: false, compact: null }).length, 1);
});

test("compact needs a session id and skips asking and hibernating sessions", () => {
  assert.equal(canCompact("idle", null, "s1"), true);
  assert.equal(canCompact("working", null, "s1"), true);
  assert.equal(canCompact("blocked", null, "s1"), false);
  assert.equal(canCompact("idle", { sid: "s1" }, "s1"), false);
  assert.equal(canCompact("idle", null, null), false);
});

test("a leader menu toggles the group fold with a check mark", () => {
  const lead = { key: "l", follower: false, followers: ["f1"], group: "acme" };
  assert.deepEqual(menuItems({}, lead, {})[2], { label: "Fold followers", check: false, store: FOLDED_KEY, keys: ["acme"], value: true });
  assert.deepEqual(menuItems({}, lead, { acme: true })[2], { label: "Fold followers", check: true, store: FOLDED_KEY, keys: ["acme"], value: false });
  assert.equal(menuItems({}, { key: "l", follower: false, followers: [] }, { acme: true }).length, 1);
});

test("isFolded reads the group's entry and needs a group", () => {
  assert.equal(isFolded({ acme: true }, "acme"), true);
  assert.equal(isFolded({ acme: false }, "acme"), false);
  assert.equal(isFolded(undefined, "acme"), false);
  assert.equal(isFolded({ "": true }, ""), false);
});

test("foldAll folds every given group, unfold clears every group", () => {
  const folds = { acme: false, old: true };
  assert.deepEqual(foldAll(folds, ["acme", "qflow"], true), { acme: true, old: true, qflow: true });
  assert.deepEqual(foldAll(undefined, ["qflow"], true), { qflow: true });
  assert.deepEqual(foldAll(folds, ["acme"], false), {});
  assert.deepEqual(folds, { acme: false, old: true });
});

test("foldSplit keeps asking followers out and counts the rest", () => {
  const items = [
    { id: 1, state: "waiting", open: 0 },
    { id: 2, state: "blocked", open: 1 },
    { id: 3, state: "idle", open: 2 },
    { id: 6, state: "hibernating", open: 0 },
    { id: 4, state: "working", open: 0 },
    { id: 5, state: "done" },
  ];
  const split = foldSplit(items);
  assert.deepEqual(split.out.map((i) => i.id), [2]);
  assert.equal(split.n, 5);
  assert.deepEqual(split.counts, { asking: 0, working: 1, waiting: 1, hibernating: 1, idle: 2, open: 2 });
});

test("sleepSplit parts hibernating followers from the rest, asking stays awake", () => {
  const items = [{ id: 1, state: "idle" }, { id: 2, state: "hibernating" }, { id: 3, state: "blocked" }, { id: 4, state: "hibernating" }];
  const { awake, asleep } = sleepSplit(items);
  assert.deepEqual(awake.map((i) => i.id), [1, 3]);
  assert.deepEqual(asleep.map((i) => i.id), [2, 4]);
});

test("the sleep row is closed unless the group is flagged open", () => {
  assert.equal(SLEEP_OPEN_KEY, "qsidebar.sleep-open");
  assert.equal(isSleepOpen(undefined, "g"), false);
  assert.equal(isSleepOpen({ g: false }, "g"), false);
  assert.equal(isSleepOpen({ g: true }, "g"), true);
});

test("z folds the card under the cursor", () => {
  assert.equal(navKey({ key: "z", modifiers: {} }), "fold");
  assert.equal(navKey({ key: "z", modifiers: { control: true } }), null);
});

test("lerpHex mixes each channel", () => {
  assert.equal(lerpHex("#000000", "#ffffff", 0), "#000000");
  assert.equal(lerpHex("#000000", "#ffffff", 1), "#ffffff");
  assert.equal(lerpHex("#102030", "#305070", 0.5), "#203850");
});

test("rainbow wraps and blends between neighbours", () => {
  assert.equal(rainbowAt(0), RAINBOW[0]);
  assert.equal(rainbowAt(RAINBOW.length), RAINBOW[0]);
  assert.equal(rainbowAt(-1), RAINBOW.at(-1));
  assert.equal(rainbowAt(0.5), lerpHex(RAINBOW[0], RAINBOW[1], 0.5));
});

test("title sweep leaves letters base outside the head and colours them under it", () => {
  const base = "#a6e3a1";
  assert.ok([0, 1, 2, 3, 4].every((i) => sweepColor(i, 5, 0, base) === base));
  assert.ok([0, 1, 2, 3, 4].every((i) => sweepColor(i, 5, 0.99, base) === base));
  const lit = [0, 1, 2, 3, 4].map((i) => sweepColor(i, 5, 0.3, "#000000"));
  assert.ok(lit.some((c) => c !== "#000000"));
});

test("a sleep record joins only a terminal that reports app qflow-sleep", () => {
  const sleeper = (address) => ({ address, pane: address, app: "qflow-sleep" });
  const shell = (address) => ({ address, pane: address, app: "" });
  const rec = (sid, hcTerminal) => ({ sid, hcTerminal, cond: "timer 30m0s", since: 1 });
  const out = sleepersByTerminal(
    [sleeper("t1"), claude("t2", "p2"), shell("t3"), sleeper("t4")],
    [rec("s1", "t1"), rec("s2", "t2"), rec("s3", "t3"), rec("tmux-only", ""), null],
  );
  assert.equal(out.get("t1").sid, "s1");
  assert.equal(out.has("t2"), false);
  assert.equal(out.has("t3"), false);
  assert.equal(out.has("t4"), false);
  assert.equal(out.size, 1);
});

const spaceList = [
  { id: "A", name: "alpha", tabs: [{ id: "a1", index: 1, name: "1" }, { id: "a2", index: 2, name: "2" }] },
  { id: "B", name: "beta", tabs: [{ id: "b1", index: 1, name: "1" }] },
];
const pane = (id, tab, terminal, status = null) => ({ pane: id, tab, terminal, status, program: { key: "shell", name: "zsh" }, title: "", name: null, focused: false });
const live = (address, space, tab_index, paneId) => ({ address, space, tab_index, pane: paneId });

test("withTerminals slots plain terminals in by space, tab and pane, keeping agent order", () => {
  const agentList = [live("t2", "A", 1, "p2"), live("t4", "B", 1, "p5")];
  const paneList = [pane("p1", "a1", "t1"), pane("p2", "a1", "t2", "idle"), pane("p3", "a2", "t3"), pane("p4", "b1", "t9"), pane("p5", "b1", "t4", "working"), pane("p6", "b1", "t6")];
  const out = withTerminals(agentList, paneList, spaceList);
  assert.deepEqual(out.map((a) => a.address), ["t1", "t2", "t3", "t9", "t4", "t6"]);
  assert.equal(out[0].plain, true);
  assert.equal(out[0].space_name, "alpha");
  assert.equal(out[1], agentList[0]);
});

test("withTerminals skips mod panes, a terminal shown twice and an agent terminal", () => {
  const paneList = [pane("p1", "a1", null), pane("p2", "a1", "t1"), pane("p3", "a2", "t1"), pane("p4", "a1", "t5")];
  const out = withTerminals([live("t5", "A", 1, "p4")], paneList, spaceList);
  assert.deepEqual(out.map((a) => a.address), ["t1", "t5"]);
});

test("shellSessions keeps the newest registry entry per session", () => {
  const entry = (sessionId, status, updatedAt) => JSON.stringify({ sessionId, status, updatedAt });
  const sids = shellSessions([
    entry("a", "shell", 1),
    entry("b", "shell", 1),
    entry("b", "busy", 2),
    entry("c", "idle", 1),
    "not json",
    null,
  ]);
  assert.deepEqual([...sids], ["a"]);
});

test("a working agent whose session is in the shell set shows as idle with a waiting feed", () => {
  const agents = [{ ...claude("t1", "p1"), status: "working" }, { ...claude("t2", "p2"), status: "working" }, { ...claude("t3", "p3"), status: "blocked" }];
  const joined = new Map([["t1", feed("s1")], ["t2", feed("s2")], ["t3", feed("s1")]]);
  const list = shellWaiting(agents, joined, new Set(["s1"]));
  assert.deepEqual(list.map((a) => a.status), ["idle", "working", "blocked"]);
  assert.deepEqual([...joined.values()].map((f) => f.status), ["waiting", "idle", "idle"]);
  assert.equal(agents[0].status, "working");
});

test("a waiting feed keeps the text of what it waits on", () => {
  const joined = new Map([["t1", { ...feed("s1"), waitingOn: "Wait for PR #123 approval" }]]);
  shellWaiting([{ ...claude("t1", "p1"), status: "working" }], joined, new Set(["s1"]));
  assert.equal(joined.get("t1").waitingOn, "Wait for PR #123 approval");
});

test("focusTerminal names a plain terminal too, and a layout block's shown terminal first", () => {
  assert.equal(focusTerminal({ terminal: "t9", shown: null }), "t9");
  assert.equal(focusTerminal({ terminal: "t1", shown: "t2" }), "t2");
  assert.equal(focusTerminal({ terminal: null, shown: null }), null);
  assert.equal(focusTerminal(null), null);
});


const EMPTY = { stack: [], at: -1 };
const visit = (...ts) => ts.reduce(pushHistory, EMPTY);

test("pushHistory records each new focus once and ignores a refocus of the same terminal", () => {
  assert.deepEqual(visit("t1", "t2", "t2", null, "t3"), { stack: ["t1", "t2", "t3"], at: 2 });
});

test("stepHistory goes back and forward like a browser, stopping at both ends", () => {
  const live = new Set(["t1", "t2", "t3"]);
  const h = visit("t1", "t2", "t3");
  const back = stepHistory(h, -1, live);
  assert.deepEqual(back, { stack: ["t1", "t2", "t3"], at: 1 });
  assert.equal(stepHistory(stepHistory(back, -1, live), -1, live), null);
  assert.deepEqual(stepHistory(back, 1, live), h);
  assert.equal(stepHistory(h, 1, live), null);
});

test("a new focus after going back drops the forward part", () => {
  const back = stepHistory(visit("t1", "t2", "t3"), -1, new Set(["t1", "t2", "t3"]));
  assert.deepEqual(pushHistory(back, "t4"), { stack: ["t1", "t2", "t4"], at: 2 });
});

test("stepHistory skips closed terminals and entries equal to the current one", () => {
  const h = visit("t1", "t2", "t3", "t2");
  assert.deepEqual(stepHistory(h, -1, new Set(["t1", "t2"])), { stack: h.stack, at: 0 });
  assert.equal(stepHistory(h, -1, new Set(["t2"])), null);
});

test("settleFocus holds a stale focus in the step window, then records the focus the user is on", () => {
  const back = stepHistory(visit("t1", "t2", "t3"), -1, new Set(["t1", "t2", "t3"]));
  const pending = { terminal: "t2", until: 1000 };
  assert.deepEqual(settleFocus(back, pending, "t3", 500), { history: back, pending });
  assert.deepEqual(settleFocus(back, pending, "t2", 500), { history: back, pending: null });
  assert.deepEqual(settleFocus(back, pending, "t4", 500), { history: back, pending });
  assert.deepEqual(settleFocus(back, pending, "t4", 1000), { history: { stack: ["t1", "t2", "t4"], at: 2 }, pending: null });
});

test("pushHistory keeps the newest HISTORY_MAX entries", () => {
  const h = visit(...Array.from({ length: HISTORY_MAX + 5 }, (_, i) => `t${i}`));
  assert.equal(h.stack.length, HISTORY_MAX);
  assert.equal(h.stack[0], "t5");
  assert.equal(h.at, HISTORY_MAX - 1);
});

test("swipeStep steps once per horizontal gesture, past SWIPE_PX, by direction", () => {
  const run = (deltas) => {
    let acc = null;
    const steps = [];
    let now = 0;
    deltas.forEach(([x, y, phase, gap = 8]) => {
      now += gap;
      const r = swipeStep(acc, { delta: { x, y }, touch_phase: phase }, now);
      acc = r.acc;
      if (r.delta) steps.push(r.delta);
    });
    return steps;
  };
  assert.deepEqual(run([[-5, 0, "started"], [-30, 0, "moved"], [-40, 0, "moved"], [-40, 0, "moved"], [-20, 0, "moved"]]), [-1]);
  assert.deepEqual(run([[5, 0, "started"], [SWIPE_PX, 0, "moved"], [-5, 0, "started"], [-SWIPE_PX, 0, "moved"]]), [1, -1]);
  assert.deepEqual(run([[0, -5, "started"], [10, -80, "moved"], [20, -90, "moved"]]), []);
  assert.deepEqual(run([[30, 0, "moved"], [40, 0, "moved"]]), []);
  assert.deepEqual(run([[10, 0, "started"], [20, 0, "moved"]]), []);
  assert.deepEqual(run([[0, -5, "started"], [0, -40, "moved"], [40, 0, "moved", SWIPE_GAP_MS + 1], [40, 0, "moved"]]), []);
  assert.deepEqual(run([[-30, 0, "started"], [-20, 0, "moved"], [-40, 0, "moved", SWIPE_GAP_MS + 1]]), []);
  assert.deepEqual(run([[-5, 0, "started"], ...Array(8).fill([-8, 0, "moved", 50])]), [-1]);
});

test("attention queue: blocked, then asked, then done-unseen, oldest first in each tier", () => {
  assert.equal(attnState("blocked", null, null, 0), "blocked");
  assert.equal(attnState("idle", { asked: true }, null, 0), "asked");
  assert.equal(attnState("done", { asked: true }, null, 0), "asked");
  assert.equal(attnState("working", null, null, 2), "asked");
  assert.equal(attnState("done", { asked: false }, null, 0), "unseen");
  assert.equal(attnState("done", null, null, 0), "unseen");
  assert.equal(attnState("idle", { asked: false }, null, 0), null);
  assert.equal(attnState("working", { asked: true }, null, 0), null);
  assert.equal(attnState("done", { asked: true }, { since: 1 }, 1), null);
  const queue = attnQueue([
    { address: "u-old", state: "unseen", seq: 5 },
    { address: "a-new", state: "asked", seq: 20 },
    { address: "busy", state: null, seq: 0 },
    { address: "b", state: "blocked", seq: 30 },
    { address: "a-old", state: "asked", seq: 10 },
  ]);
  assert.deepEqual(queue, ["b", "a-old", "a-new", "u-old"]);
});

test("nextAttn walks the queue, wraps, and keeps going after a seen agent leaves it", () => {
  assert.equal(nextAttn([], "x", null), null);
  let last = nextAttn(["a", "b", "c"], "busy", null);
  assert.deepEqual(last, { address: "a", at: 0 });
  last = nextAttn(["a", "b", "c"], "a", last);
  assert.deepEqual(last, { address: "b", at: 1 });
  last = nextAttn(["a", "c"], "b", last);
  assert.deepEqual(last, { address: "c", at: 1 });
  last = nextAttn(["a"], "c", last);
  assert.deepEqual(last, { address: "a", at: 0 });
  assert.deepEqual(nextAttn(["a", "b"], "b", last), { address: "a", at: 0 });
  assert.deepEqual(nextAttn(["a", "b"], "elsewhere", { address: "gone", at: 1 }), { address: "a", at: 0 });
});

test("attention: an agent waiting on a background shell is not picked", () => {
  const shell = claude("t1", "p1");
  const joined = new Map([["t1", feed("s1")]]);
  const [a] = shellWaiting([{ ...shell, status: "working" }], joined, new Set(["s1"]));
  assert.equal(joined.get("t1").status, "waiting");
  assert.equal(attnState(a.status, joined.get("t1"), null, 0), null);
  assert.deepEqual(attnQueue([{ address: "t1", state: attnState(a.status, joined.get("t1"), null, 0), seq: 0 }]), []);
});

const inTab = (address, space, tab_index, pane, extra) => ({ address, space, space_name: space, tab: `${space}${tab_index}`, tab_index, pane, ...extra });
const shellIn = (address, space, tab_index, pane) => inTab(address, space, tab_index, pane, { plain: true });
const rank = (a) => Number(a.pane.slice(1));

test("tabStacks puts a shell that shares a claude's tab on that claude's card", () => {
  const c = inTab("t1", "A", 1, "p1");
  const z = shellIn("t2", "A", 1, "p2");
  const { list, mates } = tabStacks([c, z], () => undefined, rank);
  assert.deepEqual(list, [c]);
  assert.deepEqual(mates.get("t1"), { agents: [], panes: [z] });
});

test("tabStacks keeps a follower in its group with the tab's plain claude and shell on its card", () => {
  const lead = inTab("t0", "L", 1, "p0");
  const plainClaude = inTab("t1", "A", 1, "p1");
  const follower = inTab("t2", "A", 1, "p2");
  const z = shellIn("t3", "A", 1, "p3");
  const all = [lead, plainClaude, follower, z];
  const leaders = new Map([["s-t0", "qflow"]]);
  const followers = new Map([["s-t2", { group: "qflow", task: "x" }]]);
  const members = groupMembers(all, sids, leaders, followers);
  assert.deepEqual([...members].map(([a, role]) => [a.address, role]), [["t0", "leader"], ["t2", "follower"]]);
  const { list, mates } = tabStacks(all, (a) => members.get(a), rank);
  assert.deepEqual(list.map((a) => a.address), ["t0", "t2"]);
  assert.deepEqual(mates.get("t2"), { agents: [plainClaude], panes: [z] });
  const blocks = arrange(list, sids, leaders, followers);
  assert.deepEqual(blocks.map((b) => b.kind), ["group"]);
  assert.deepEqual(blocks[0].followers.map((f) => f.agent.address), ["t2"]);
});

test("tabStacks anchors on the first pane and never moves a second group member", () => {
  const second = inTab("t2", "A", 1, "p2");
  const first = inTab("t1", "A", 1, "p1");
  const z = shellIn("t9", "A", 1, "p9");
  assert.deepEqual(tabStacks([second, first, z], () => undefined, rank).mates.get("t1"), { agents: [second], panes: [z] });
  const both = tabStacks([second, first, z], () => "follower", rank);
  assert.deepEqual(both.list.map((a) => a.address), ["t2", "t1"]);
  assert.deepEqual(both.mates.get("t1"), { agents: [], panes: [z] });
  const led = tabStacks([second, first, z], (a) => (a === second ? "leader" : "follower"), rank);
  assert.deepEqual(led.mates.get("t2"), { agents: [], panes: [z] });
});

test("tabStacks leaves tabs with only shells and lone cards as they are", () => {
  const all = [shellIn("t1", "A", 1, "p1"), shellIn("t2", "A", 1, "p2"), inTab("t3", "A", 2, "p3"), shellIn("t4", "B", 1, "p4")];
  const { list, mates } = tabStacks(all, () => undefined, rank);
  assert.deepEqual(list, all);
  assert.equal(mates.size, 0);
});

test("detailOf fills the hover card from feed and info", () => {
  const H = 3600_000;
  const a = { address: "t1", status: "idle" };
  const feed = {
    status: "waiting", waitingOn: "acme PR #1112 CI", title: "Wait for CI", model: "claude-opus-5-5", effort: "medium",
    context: { percent: 16, window: 1_000_000 }, tool: { name: "Bash", target: "qflow gh-wait" },
  };
  const info = {
    now: 13 * H, since: 13 * H - 4 * 60_000, cwd: "/home/u/work/acme", home: "/home/u", branch: "master", ahead: 2,
    open: 1, firstOpen: "Q3 approve #1110?", usage: { rss: 629_146 }, diskKib: 2_097_152, meta: { name: "acme-pr-approver", startedAt: H },
  };
  const d = detailOf(a, feed, info);
  assert.equal(d.name, "acme-pr-approver");
  assert.equal(detailOf(a, feed, { ...info, name: "acme" }).name, "acme-pr-approver");
  assert.deepEqual(d.state, { label: "waiting", tone: "lav" });
  assert.equal(d.age, "4m");
  assert.equal(d.waitingOn, "acme PR #1112 CI");
  assert.equal(d.title, "Wait for CI");
  assert.equal(d.folder, "~/work/acme");
  assert.equal(d.ahead, 2);
  assert.equal(d.tool, "running qflow gh-wait");
  assert.equal(d.firstOpen, "Q3 approve #1110?");
  assert.equal(d.model, "Opus 5.5");
  assert.equal(d.ctx.text, "160k/1M");
  assert.equal(d.ram, "0.6G");
  assert.equal(d.disk, "2.0G");
  assert.equal(d.up, "12h");
});

test("detailOf drops what it does not know", () => {
  const d = detailOf({ address: "t9", status: "working" }, null, { now: 0 });
  assert.equal(d.name, "t9");
  assert.deepEqual(d.state, { label: "working", tone: "green" });
  for (const k of ["age", "title", "waitingOn", "branch", "folder", "tool", "firstOpen", "model", "effort", "ram", "disk", "up"]) assert.equal(d[k], "", k);
  assert.equal(d.ctx, null);
  assert.equal(d.open, 0);
});

test("firstOpen and sessionMeta read board and registry files", () => {
  const board = JSON.stringify({ items: [{ id: "Q1", status: "answered", text: "old" }, { id: "Q2", status: "open", later: true, text: "parked" }, { id: "Q3", status: "open", text: "approve?" }] });
  assert.equal(firstOpen(board), "Q3 approve?");
  assert.equal(firstOpen("{"), "");
  const reg = [JSON.stringify({ sessionId: "s1", pid: 1, name: "old", startedAt: 5, updatedAt: 1 }), JSON.stringify({ sessionId: "s1", pid: 2, name: "new", startedAt: 9, updatedAt: 2 }), "bad"];
  assert.deepEqual(sessionMeta(reg).get("s1"), { name: "new", startedAt: 9 });
});

test("followerName falls back to the session name when the member file has no task", () => {
  assert.equal(followerName({ task: "fix-x", info: { meta: { name: "other" } } }), "fix-x");
  assert.equal(followerName({ task: "", info: { meta: { name: "credit-key-pool-plan-19" } } }), "credit-key-pool-plan-19");
  assert.equal(followerName({ task: "", info: { sleep: { name: "slept-one" }, meta: null } }), "slept-one");
  assert.equal(followerName({ task: "", info: { meta: null, sleep: null } }), "");
});
