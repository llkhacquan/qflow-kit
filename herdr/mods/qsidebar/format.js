// Pure helpers: no "herdr" or "gpui-kit" imports, so node can test them.

export const PREV_AGENT_KEY = "qflow.prev-agent";

const TOOL_VERBS = {
  Edit: "editing",
  MultiEdit: "editing",
  Write: "creating",
  Read: "reading",
  Bash: "running",
  Grep: "searching",
  Glob: "finding",
  Agent: "delegating",
  WebFetch: "fetching",
  WebSearch: "searching web",
};

const EFFORT_GLYPHS = { low: "○", medium: "◐", high: "●", xhigh: "◉", max: "◉" };

const basename = (path) => path.split("/").filter(Boolean).pop() ?? path;

export function toolLabel(tool) {
  const verb = TOOL_VERBS[tool.name];
  if (!verb) return tool.name;
  let target = tool.target ?? "";
  switch (tool.name) {
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "Read":
      target = basename(target);
      break;
    case "Grep":
      target = `"${target}"`;
      break;
    case "Agent":
      if (tool.subagentType) return `spawning ${tool.subagentType.toLowerCase()} ${target}`.trim();
      break;
  }
  return `${verb} ${target}`.trim();
}

export function modelName(id) {
  if (!id.startsWith("claude-")) return id;
  const rest = id.slice("claude-".length).split(/[[@]/)[0];
  let family = "";
  const version = [];
  for (const part of rest.split("-")) {
    if (part === "") continue;
    if (/\D/.test(part)) {
      if (!family) family = part[0].toUpperCase() + part.slice(1);
    } else if (part.length < 8) {
      version.push(part);
    }
  }
  return family ? `${family} ${version.join(".")}`.trim() : id;
}

export function modelLogo(name) {
  const first = name.split(/\s+/)[0]?.toLowerCase() ?? "";
  if (["opus", "sonnet", "haiku", "fable", "claude"].includes(first)) return "claude";
  if (first === "glm") return "z-ai";
  return null;
}

export const effortGlyph = (effort) => EFFORT_GLYPHS[effort] ?? "";

const shortK = (n) => (n >= 1_000_000 ? `${Math.round(n / 1e6)}M` : `${Math.floor(n / 1000)}k`);

// The same tiers as sidebar-go's contextTier: above 150k yellow, above 200k red.
export function contextInfo(context) {
  if (!context || !(context.window > 0) || !(context.percent >= 0)) return null;
  const percent = Math.floor(context.percent);
  const used = Math.floor((context.window * percent) / 100);
  const tier = used > 200_000 ? "red" : used > 150_000 ? "yellow" : "green";
  return { tier, percent, used: shortK(used), text: `${shortK(used)}/${shortK(context.window)}` };
}

export function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

export function ageShort(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// parked (Later) => not open: the badge, fresh-card popup and Tab jump must skip it
const isOpenItem = (i) => i?.status === "open" && !i.later;

function boardItems(text) {
  try {
    const items = JSON.parse(text ?? "")?.items;
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

export function openIds(text) {
  return boardItems(text).filter(isOpenItem).map((i) => String(i.id));
}

export function firstOpen(text) {
  const item = boardItems(text).find(isOpenItem);
  return item ? `${item.id} ${item.text ?? ""}`.trim() : "";
}

export function parkedCount(text) {
  return boardItems(text).filter((i) => i?.status === "open" && i.later).length;
}

export function isHerdrBoard(text) {
  try {
    return JSON.parse(text ?? "")?.render === "herdr";
  } catch {
    return false;
  }
}

// mutates `seen`: every open key is added.
export function freshKeys(open, seen) {
  const fresh = [];
  for (const [sid, ids] of open) {
    for (const id of ids) {
      const key = `${sid}/${id}`;
      if (!seen.has(key)) fresh.push({ sid, id });
      seen.add(key);
    }
  }
  return fresh;
}

export function hasNode(tree, id) {
  if (Array.isArray(tree)) return tree.some((n) => hasNode(n, id));
  if (!tree || typeof tree !== "object") return false;
  return tree.id === id || Object.values(tree).some((v) => typeof v === "object" && hasNode(v, id));
}

function shownLeaders(agentList, sidOf, leaders) {
  const leaderOf = new Map();
  for (const a of agentList) {
    const g = leaders.get(sidOf(a));
    if (g && !leaderOf.has(g)) leaderOf.set(g, a);
  }
  return leaderOf;
}

export function groupMembers(agentList, sidOf, leaders, followers) {
  const leaderOf = shownLeaders(agentList, sidOf, leaders);
  const roles = new Map();
  for (const a of agentList) {
    const sid = sidOf(a);
    const f = followers.get(sid);
    if (leaderOf.get(leaders.get(sid)) === a) roles.set(a, "leader");
    else if (f && leaderOf.has(f.group) && leaderOf.get(f.group) !== a) roles.set(a, "follower");
  }
  return roles;
}

// anchor = the tab's leader (never folded away), else its first follower in pane order, else its first agent;
// a group member is never moved off its own row, or arrange() would lose it from the group.
// roleOf: agent => "leader" | "follower" | undefined. mates: anchor address => { agents, panes }.
export function tabStacks(list, roleOf, rankOf = () => 0) {
  const isMember = (a) => Boolean(roleOf(a));
  const tabs = new Map();
  for (const a of list) {
    if (!a.tab) continue;
    if (!tabs.has(a.tab)) tabs.set(a.tab, []);
    tabs.get(a.tab).push(a);
  }
  const byRank = (x, y) => rankOf(x) - rankOf(y);
  const mates = new Map();
  const moved = new Set();
  for (const tab of tabs.values()) {
    const cards = tab.filter((a) => !a.plain).sort(byRank);
    if (!cards.length || tab.length < 2) continue;
    const anchor = cards.find((a) => roleOf(a) === "leader") ?? cards.find(isMember) ?? cards[0];
    const agents = cards.filter((a) => a !== anchor && !isMember(a));
    const panes = tab.filter((a) => a.plain).sort(byRank);
    if (!agents.length && !panes.length) continue;
    mates.set(anchor.address, { agents, panes });
    for (const a of [...agents, ...panes]) moved.add(a);
  }
  return { list: list.filter((a) => !moved.has(a)), mates };
}

// Draw order: a group's leader card where the leader sits in Herdr's order, its followers under it;
// everything else in runs of the same space. A follower whose leader is not shown stays in its space.
// leaders: sid => group name; followers: sid => { group, task }.
export function arrange(agentList, sidOf, leaders, followers) {
  const leaderOf = shownLeaders(agentList, sidOf, leaders);
  const inGroup = (a) => {
    const f = followers.get(sidOf(a));
    return f && leaderOf.has(f.group) && leaderOf.get(f.group) !== a ? f : null;
  };
  const blocks = [];
  for (const a of agentList) {
    const sid = sidOf(a);
    const group = leaders.get(sid);
    if (group && leaderOf.get(group) === a) {
      const members = agentList
        .map((m) => ({ agent: m, f: inGroup(m) }))
        .filter((m) => m.f?.group === group)
        .map((m) => ({ agent: m.agent, task: m.f.task ?? "" }));
      blocks.push({ kind: "group", group, leader: a, followers: members });
      continue;
    }
    if (inGroup(a)) continue;
    const last = blocks.at(-1);
    if (last?.kind === "space" && last.space === a.space) last.members.push(a);
    else blocks.push({ kind: "space", space: a.space, name: a.space_name, members: [a] });
  }
  return blocks;
}

const before = (x, y) => {
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
};

// agents() keeps its own order => plain terminals slot in by space, tab, pane position.
export function withTerminals(agentList, paneList, spaceList) {
  const spaceAt = new Map(spaceList.map((s, i) => [s.id, i]));
  const tabAt = new Map(spaceList.flatMap((s, i) => s.tabs.map((tab) => [tab.id, { space: s, at: i, tab }])));
  const paneAt = new Map(paneList.map((p, i) => [p.pane, i]));
  const known = new Set(agentList.map((a) => a.address));
  const plains = [];
  for (const p of paneList) {
    const where = tabAt.get(p.tab);
    if (!p.terminal || p.status || known.has(p.terminal) || !where) continue;
    known.add(p.terminal);
    plains.push({
      address: p.terminal, pane: p.pane, space: where.space.id, space_name: where.space.name,
      tab: p.tab, tab_index: where.tab.index, tab_name: where.tab.name, status: null, app: null,
      program: p.program, title: p.title, pane_name: p.name, focused: p.focused, plain: true,
      at: [where.at, where.tab.index, paneAt.get(p.pane)],
    });
  }
  plains.sort((x, y) => (before(x.at, y.at) ? -1 : before(y.at, x.at) ? 1 : 0));
  const out = [];
  let i = 0;
  for (const a of agentList) {
    const at = [spaceAt.get(a.space) ?? Infinity, a.tab_index, paneAt.get(a.pane) ?? Infinity];
    while (i < plains.length && before(plains[i].at, at)) out.push(plains[i++]);
    out.push(a);
  }
  return [...out, ...plains.slice(i)];
}

export function rollup(states, open) {
  const r = { asking: 0, working: 0, waiting: 0, hibernating: 0, idle: 0, open };
  for (const s of states) {
    if (s === "blocked") r.asking++;
    else if (s === "working") r.working++;
    else if (s === "waiting") r.waiting++;
    else if (s === "hibernating") r.hibernating++;
    else r.idle++;
  }
  return r;
}

export function shortPath(cwd, home) {
  if (!cwd) return "";
  const path = home && (cwd === home || cwd.startsWith(home + "/")) ? "~" + cwd.slice(home.length) : cwd;
  const parts = path.split("/");
  return parts.length > 4 ? [parts[0], "…", ...parts.slice(-2)].join("/") : path;
}

export const isClaude = (agent) => agent.app === "claude-code" || agent.program?.key === "claude";

// Feed per agent address. hcTerminal first (newest live feed per terminal). A feed without it
// joins by cwd only when one Claude agent and one such feed share that cwd: two would be a guess.
// A feed with a tmux paneId never falls back: it belongs to a tmux pane, not a Herdr terminal.
// Remote agents (`vps/t7`) never join: their feeds live on their own machine.
export function joinFeeds(agentList, feeds, cwdOf) {
  const live = feeds.filter((f) => f.status !== "ended");
  const byTerminal = new Map();
  for (const f of live) {
    if (!f.hcTerminal) continue;
    const cur = byTerminal.get(f.hcTerminal);
    if (!cur || f.updatedAt > cur.updatedAt) byTerminal.set(f.hcTerminal, f);
  }
  const local = agentList.filter((a) => !a.address.includes("/"));
  const joined = new Map();
  for (const a of local) {
    const f = byTerminal.get(a.address);
    if (f) joined.set(a.address, f);
  }
  const unjoined = local.filter((a) => !joined.has(a.address) && isClaude(a));
  const loose = live.filter((f) => !f.hcTerminal && !f.paneId && f.cwd);
  for (const f of loose) {
    const agentsThere = unjoined.filter((a) => cwdOf(a) === f.cwd);
    const feedsThere = loose.filter((g) => g.cwd === f.cwd);
    if (agentsThere.length === 1 && feedsThere.length === 1) joined.set(agentsThere[0].address, f);
  }
  return joined;
}

// a crashed pid leaves its file behind => a resumed session has two; the newest one wins
export function shellSessions(texts) {
  const newest = new Map();
  for (const text of texts) {
    let e;
    try {
      e = JSON.parse(text ?? "");
    } catch {
      continue;
    }
    if (!e?.sessionId) continue;
    const cur = newest.get(e.sessionId);
    if (!cur || (e.updatedAt ?? 0) > (cur.updatedAt ?? 0)) newest.set(e.sessionId, e);
  }
  return new Set([...newest.values()].filter((e) => e.status === "shell").map((e) => e.sessionId));
}

// upstream: claude reports working ("1 shell still running") after its turn ends; the registry says "shell".
// Such an agent turns idle and its joined feed waiting, the same look tmux gives it.
export function shellWaiting(agentList, joined, shellSids) {
  return agentList.map((a) => {
    const f = joined.get(a.address);
    if (a.status !== "working" || !f || !shellSids.has(f.sessionId)) return a;
    joined.set(a.address, { ...f, status: "waiting" });
    return { ...a, status: "idle" };
  });
}

// only a terminal whose program reports app qflow-sleep: a record left by a killed sleeper stays unjoined
export function sleepersByTerminal(agentList, records) {
  const byTerminal = new Map(records.filter((r) => r?.sid && r.hcTerminal).map((r) => [r.hcTerminal, r]));
  const out = new Map();
  for (const a of agentList) {
    const r = byTerminal.get(a.address);
    if (r && a.app === "qflow-sleep") out.set(a.address, r);
  }
  return out;
}

export function shortTokens(n) {
  const [value, unit] = n >= 1e9 ? [n / 1e9, "B"] : n >= 1e6 ? [n / 1e6, "M"] : n >= 1e3 ? [n / 1e3, "K"] : [n, ""];
  if (!unit) return String(n);
  return value < 10 ? `${value.toFixed(1)}${unit}` : `${value.toFixed(0)}${unit}`;
}

export const costText = (cost) => (cost < 100 ? cost.toFixed(2) : cost.toFixed(0));

export const SNAPSHOT_STALE_MS = 30_000;

// The daemon's snapshot.json, or null when it is unreadable or older than SNAPSHOT_STALE_MS
// (daemon not running): old numbers would look current.
export function parseSnapshot(text, now) {
  try {
    const s = JSON.parse(text ?? "");
    if (!s?.d || !(now - s.ts <= SNAPSHOT_STALE_MS)) return null;
    return s.d;
  } catch {
    return null;
  }
}

export function usageRows(usage) {
  if (!usage?.last7 || !usage?.last30) return [];
  return [["7d", usage.last7], ["30d", usage.last30]].map(([label, s]) => ({
    label,
    input: shortTokens((s.input_tokens ?? 0) + (s.cache_create ?? 0)),
    cacheRead: shortTokens(s.cache_read ?? 0),
    output: shortTokens(s.output_tokens ?? 0),
    cost: costText(s.cost_usd ?? 0),
  }));
}

// "api" says "(env)": an env key is only what this machine is configured with, Claude Code
// still bills the subscription until the user approves the key.
export function authText(auth) {
  if (!auth?.method) return "";
  const method = auth.method === "api" ? "api key (env)" : auth.method;
  const plan = auth.tier ? `${auth.tier} ${method}` : method;
  return [auth.email || method, auth.org, plan].filter(Boolean).join(" │ ");
}

const ATTN_RANK = { blocked: 0, asked: 1, unseen: 2 };

// feed "waiting" is a background shell, not the user => only feed asked or an open board card count as asked
export function attnState(status, feed, sleep, openCount) {
  if (status === "blocked") return "blocked";
  if (sleep) return null;
  if (openCount > 0 || ((status === "idle" || status === "done") && feed?.asked)) return "asked";
  if (status === "done") return "unseen";
  return null;
}

export function attnQueue(entries) {
  return entries
    .filter((e) => e.state in ATTN_RANK)
    .sort((x, y) => ATTN_RANK[x.state] - ATTN_RANK[y.state] || x.seq - y.seq)
    .map((e) => e.address);
}

// looking at a done agent drops it from the queue => step from the slot it held, not from the head
export function nextAttn(queue, cur, last) {
  const n = queue.length;
  if (!n) return null;
  const i = queue.indexOf(cur);
  const at = i >= 0 ? (i + 1) % n : last?.address === cur && last.at < n ? last.at : 0;
  return { address: queue[at], at };
}

export function stepCursor(order, cur, delta) {
  const n = order.length;
  if (!n) return null;
  const i = order.indexOf(cur);
  if (i < 0) return order[delta > 0 ? 0 : n - 1];
  return order[(((i + delta) % n) + n) % n];
}

const NAV_KEYS = { down: "down", j: "down", up: "up", k: "up", enter: "pick", escape: "leave", q: "leave", z: "fold" };

export const navKey = (e) => (e.modifiers?.control || e.modifiers?.platform || e.modifiers?.alt ? null : NAV_KEYS[e.key] ?? null);

export const COLLAPSED_KEY = "qsidebar.collapsed";

// map: card key => collapsed. No entry => the default: a follower is a pill, any other card is full.
export const cardKey = (agent, feed) => feed?.sessionId ?? agent.address;
export const isCollapsed = (map, key, follower) => map?.[key] ?? follower;

export function setCollapsed(map, keys, value) {
  const next = { ...(map ?? {}) };
  for (const k of keys) next[k] = value;
  return next;
}

// map: group name => folded. A folded group draws its followers as one summary pill.
export const FOLDED_KEY = "qsidebar.folded";
export const isFolded = (folds, group) => Boolean(group && folds?.[group]);
export const SLEEP_OPEN_KEY = "qsidebar.sleep-open";
export const isSleepOpen = (map, group) => Boolean(group && map?.[group]);

// a hibernated session has no registry file => its sleep record carries the name
export const followerName = (f) => f.task || f.info?.sleep?.name || f.info?.meta?.name || "";

export function sleepSplit(items) {
  return { awake: items.filter((i) => i.state !== "hibernating"), asleep: items.filter((i) => i.state === "hibernating") };
}

export const foldAll = (folds, groups, folded) => (folded ? setCollapsed(folds, groups, true) : {});

// an item without store writes COLLAPSED_KEY
// blocked => its permission dialog waits on the user; hibernating => no claude reads its inbox.
export const canCompact = (status, sleep, sid) => Boolean(sid) && status !== "blocked" && !sleep;

export function menuItems(map, target, folds) {
  const shut = isCollapsed(map, target.key, target.follower);
  const items = [{ label: shut ? "Expand" : "Collapse", keys: [target.key], value: !shut }];
  const fs = target.followers ?? [];
  if (fs.length) {
    const allShut = fs.every((k) => isCollapsed(map, k, true));
    items.push({ label: allShut ? "Expand all followers" : "Collapse all followers", keys: fs, value: !allShut });
    if (target.group) {
      const folded = isFolded(folds, target.group);
      items.push({ label: "Fold followers", check: folded, store: FOLDED_KEY, keys: [target.group], value: !folded });
    }
  }
  if (target.compact) items.push({ label: "Send compact (/wt here)", compact: target.compact });
  return items;
}

// items: { state, open }. An asking follower stays out of the fold: it needs the user now.
export function foldSplit(items) {
  const out = items.filter((i) => i.state === "blocked");
  const rest = items.filter((i) => i.state !== "blocked");
  return { out, n: rest.length, counts: rollup(rest.map((i) => i.state), rest.reduce((sum, i) => sum + (i.open || 0), 0)) };
}

export const SWEEP_LAP_MS = 4800;
export const SWEEP_TICK_MS = 100;

export function lerpHex(a, b, t) {
  const ch = (hex, i) => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
  return `#${[0, 1, 2].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * t).toString(16).padStart(2, "0")).join("")}`;
}

export const RAINBOW = ["#f38ba8", "#fab387", "#f9e2af", "#a6e3a1", "#94e2d5", "#89b4fa", "#cba6f7"];
const SWEEP_TAIL = 6;
const SWEEP_LEAD = 4;
const SWEEP_PAUSE = 14;

export function rainbowAt(x) {
  const n = RAINBOW.length;
  const at = ((x % n) + n) % n;
  const i = Math.floor(at);
  return lerpHex(RAINBOW[i % n], RAINBOW[(i + 1) % n], at - i);
}

export function sweepColor(i, n, t, base) {
  const d = -SWEEP_LEAD + t * (n + SWEEP_PAUSE) - i;
  const k = d < 0 ? Math.max(0, 1 + 1.5 * d) : Math.max(0, 1 - d / SWEEP_TAIL);
  return k === 0 ? base : lerpHex(base, rainbowAt(i * 0.5 + t * RAINBOW.length), k);
}

export function focusTerminal(f) {
  return f?.shown ?? f?.terminal ?? null;
}

export const HISTORY_MAX = 50;

export function pushHistory(h, cur) {
  if (!cur || h.stack[h.at] === cur) return h;
  const stack = [...h.stack.slice(0, h.at + 1), cur].slice(-HISTORY_MAX);
  return { stack, at: stack.length - 1 };
}

// a step's pane.focus can land after the next render => a stale focus seen first must not truncate forward
export function settleFocus(h, pending, cur, now) {
  if (pending && cur !== pending.terminal && now < pending.until) return { history: h, pending };
  return { history: pushHistory(h, cur), pending: null };
}

export function stepHistory(h, delta, live) {
  let at = h.at + delta;
  while (at >= 0 && at < h.stack.length && (!live.has(h.stack[at]) || h.stack[at] === h.stack[h.at])) at += delta;
  return at >= 0 && at < h.stack.length ? { stack: h.stack, at } : null;
}

export const SWIPE_PX = 60;
export const SWIPE_GAP_MS = 300;

// trackpad momentum keeps sending "moved" after the fingers lift => one step per "started" gesture;
// a wheel sends only "moved" => a gesture quiet for SWIPE_GAP_MS is over
export function swipeStep(acc, e, now) {
  if (e.touch_phase === "started") acc = { x: 0, fired: false, at: now };
  else if (acc && now - acc.at > SWIPE_GAP_MS) acc = null;
  if (!acc) return { acc, delta: 0 };
  acc = { ...acc, at: now };
  if (acc.fired || Math.abs(e.delta.x) <= Math.abs(e.delta.y)) return { acc, delta: 0 };
  const x = acc.x + e.delta.x;
  if (Math.abs(x) < SWIPE_PX) return { acc: { ...acc, x }, delta: 0 };
  return { acc: { ...acc, x, fired: true }, delta: x < 0 ? -1 : 1 };
}

// ps and du report KiB; limits are binary GB, so 999 MB stays under 1 GB.
const KIB_PER_GB = 1024 * 1024;
export const RAM_HI_KIB = KIB_PER_GB;
export const RAM_CRIT_KIB = 2 * KIB_PER_GB;
export const DISK_HI_KIB = KIB_PER_GB;

// `ps -axo pid=,ppid=,rss=,%cpu=,comm=` => pid -> {ppid, rss, cpu, name}
export function parsePs(text) {
  const procs = new Map();
  for (const line of (text ?? "").split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.+)$/);
    if (!m) continue;
    procs.set(Number(m[1]), { ppid: Number(m[2]), rss: Number(m[3]), cpu: Number(m[4]), name: basename(m[5].trim()) });
  }
  return procs;
}

export function treeUsage(procs, pid) {
  const root = procs.get(pid);
  if (!root) return null;
  const kids = new Map();
  for (const [id, p] of procs) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(id);
  }
  const byName = new Map();
  let rss = 0;
  let cpu = 0;
  const seen = new Set();
  const stack = [pid];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const p = procs.get(id);
    rss += p.rss;
    cpu += p.cpu;
    byName.set(p.name, (byName.get(p.name) ?? 0) + p.rss);
    for (const k of kids.get(id) ?? []) stack.push(k);
  }
  const parts = [...byName].map(([name, kib]) => ({ name, rss: kib })).sort((a, b) => b.rss - a.rss);
  return { rss, cpu, parts };
}

function newestSessions(texts) {
  const newest = new Map();
  for (const text of texts) {
    let e;
    try {
      e = JSON.parse(text ?? "");
    } catch {
      continue;
    }
    if (!e?.sessionId || !e.pid) continue;
    const cur = newest.get(e.sessionId);
    if (!cur || (e.updatedAt ?? 0) > (cur.updatedAt ?? 0)) newest.set(e.sessionId, e);
  }
  return newest;
}

export const sessionPids = (texts) => new Map([...newestSessions(texts)].map(([sid, e]) => [sid, e.pid]));

export const sessionMeta = (texts) => new Map([...newestSessions(texts)].map(([sid, e]) => [sid, { name: e.name ?? "", startedAt: e.startedAt ?? null }]));

// a pid from a crashed session's registry file can be reused => count it only while it is still claude
export function sessionUsage(procs, pids) {
  const usage = new Map();
  for (const [sid, pid] of pids) {
    if (procs.get(pid)?.name !== "claude") continue;
    usage.set(sid, treeUsage(procs, pid));
  }
  return usage;
}

export function parseDu(text) {
  const sizes = new Map();
  for (const line of (text ?? "").split("\n")) {
    const m = line.match(/^(\d+)\t(.+)$/);
    if (m) sizes.set(m[2], Number(m[1]));
  }
  return sizes;
}

// a linked worktree's .git is a file pointing into <main>/.git/worktrees/; the main checkout's is a folder
const isWorktreeGitFile = (text) => /^gitdir: .*\/worktrees\/[^/]+\s*$/.test(text ?? "");

export async function findWorktreeRoot(cwd, io) {
  for (let dir = cwd; dir && dir !== "/"; dir = dir.slice(0, dir.lastIndexOf("/"))) {
    let text = null;
    try {
      text = await io.readText(`${dir}/.git`);
    } catch {
      text = null;
    }
    if (text != null) return isWorktreeGitFile(text) ? dir : null;
    try {
      await io.readdir(`${dir}/.git`);
      return null;
    } catch {
      continue;
    }
  }
  return null;
}

export function diskTargets(rootOfCwd, measured, workedCwds) {
  const roots = new Set();
  for (const [cwd, root] of rootOfCwd) {
    if (root && (!measured.has(root) || workedCwds.has(cwd))) roots.add(root);
  }
  return [...roots];
}

// floor, not round => 1.96 GB reads 1.9G, never the 2.0G that means red
export function gbText(kib) {
  const gb = kib / KIB_PER_GB;
  return gb >= 10 ? `${Math.floor(gb)}G` : `${(Math.floor(gb * 10) / 10).toFixed(1)}G`;
}

export function sizeText(kib) {
  return kib >= KIB_PER_GB ? `${(kib / KIB_PER_GB).toFixed(1)} GB` : `${Math.round(kib / 1024)} MB`;
}

export function ramBadge(usage) {
  if (!usage || usage.rss < RAM_HI_KIB) return null;
  return { tier: usage.rss >= RAM_CRIT_KIB ? "crit" : "hi", text: gbText(usage.rss) };
}

export function diskBadge(kib) {
  if (!(kib >= DISK_HI_KIB)) return null;
  return { tier: "hi", text: gbText(kib) };
}

const PARTS_SHOWN = 3;

export function usageTip(usage, diskKib, idleMs) {
  const bits = [];
  if (usage) {
    const parts = usage.parts.slice(0, PARTS_SHOWN).map((p) => `${p.name} ${sizeText(p.rss)}`).join(" + ");
    bits.push(`RAM ${sizeText(usage.rss)} (${parts}${usage.parts.length > PARTS_SHOWN ? " + more" : ""})`);
    bits.push(`CPU ${Math.round(usage.cpu)}%`);
  }
  if (diskKib != null) bits.push(`worktree ${sizeText(diskKib)}`);
  const idle = idleMs != null ? ageShort(idleMs) : "";
  if (idle) bits.push(`idle ${idle}`);
  return bits.join(" · ");
}

export function groupRam(usages) {
  const live = usages.filter(Boolean);
  if (!live.length) return null;
  const rss = live.reduce((s, u) => s + u.rss, 0);
  return { text: gbText(rss), tip: `group total ${sizeText(rss)} · ${live.length} sessions` };
}

function detailState(a, feed, sleep) {
  if (a.status === "working") return { label: (feed?.verb || "working").toLowerCase(), tone: "green" };
  if (a.status === "blocked") return { label: "asking", tone: "red" };
  if (sleep) return { label: "hibernating", tone: "cyan" };
  if (feed?.status === "waiting") return { label: "waiting", tone: "lav" };
  return { label: a.status || "idle", tone: a.status === "done" ? "lav" : "faint" };
}

export function detailOf(a, feed, info) {
  const ctx = contextInfo(feed?.context);
  const ram = info.usage?.rss > 0 ? gbText(info.usage.rss) : "";
  const disk = info.diskKib > 0 ? gbText(info.diskKib) : "";
  return {
    name: info.meta?.name || info.name || info.lead?.group || shortPath(info.cwd, info.home) || a.address,
    state: detailState(a, feed, info.sleep),
    age: info.since ? ageShort(info.now - info.since) : "",
    title: feed?.title || info.sleep?.name || a.title || "",
    waitingOn: feed?.status === "waiting" ? feed.waitingOn || "" : info.sleep ? `wake: ${info.sleep.cond}` : "",
    branch: info.branch || "",
    ahead: info.ahead > 0 ? info.ahead : 0,
    folder: shortPath(info.cwd, info.home) || "",
    tool: feed?.tool?.name ? toolLabel(feed.tool) : "",
    open: info.open > 0 ? info.open : 0,
    firstOpen: info.open > 0 ? info.firstOpen || "" : "",
    model: feed?.model ? modelName(feed.model) : "",
    effort: effortGlyph(feed?.effort),
    ctx,
    ram,
    disk,
    up: info.meta?.startedAt ? ageShort(info.now - info.meta.startedAt) : "",
  };
}
