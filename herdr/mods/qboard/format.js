// Pure helpers: no "herdr" or "gpui-kit" imports, so node can test them.
import { orderLinks } from "./views/links.js";

export { linkRole, orderLinks } from "./views/links.js";

export const LOCK_MS = 5 * 60 * 1000;
export const THREAD_SHOWN = 2;

const VIEWER_FILE = /\.(?:html?|md|svg|png|jpe?g|gif|webp|pdf|txt|json|csv|log)$/i;
const FILE_PATH = /(?<![\w./~-])((?:~\/|\.{1,2}\/|\/)?[\w.@+-]+(?:\/[\w.@+-]+)*\.(?:html?|md|svg|png|jpe?g|gif|webp|pdf|txt))(?![\w/-]|\.\w)/gi;

export const isUrl = (target) => /^https?:\/\/\S+$/i.test(target);
// `open` runs .command, .app, .webloc and scripts => a non-URL target must be a viewer type.
export const isViewerFile = (path) => VIEWER_FILE.test(path);

export function parseBoard(text) {
  try {
    const b = JSON.parse(text ?? "");
    return b && typeof b === "object" && Array.isArray(b.items) ? b : null;
  } catch {
    return null;
  }
}

export const openQuestions = (board) => (board?.items ?? []).filter((q) => q?.kind === "q" && q.status === "open" && typeof q.id === "string");

// mirrors claude/mods/qboard core.ts: an auto pick keeps its undo row for 12 h
const AUTO_SHOWN_MS = 12 * 3600 * 1000;

export const autoAnswers = (board, now) => (board?.items ?? []).filter((q) => q?.kind === "q" && q.status === "answered" && q.answer?.auto === true && !q.answer.dismissed && typeof q.id === "string" && now - Date.parse(q.answer.at) < AUTO_SHOWN_MS);

// header, links, questions, body on every surface => a card opening never moves the links
export function sectionBlocks(open, autos, links, removedHere, panel = null, parked = []) {
  const blocks = links.length || removedHere ? [{ kind: "links", links }] : [];
  blocks.push(...open.map((q) => ({ kind: "question", q })), ...autos.map((q) => ({ kind: "auto", q })));
  if (parked.length) blocks.push({ kind: "later", qs: parked });
  if (panel) blocks.push({ kind: "panel", panel });
  return blocks;
}

export const STRIP_SHOWN = 4;
export const FRESH_MS = 10 * 60 * 1000;
export const isFresh = (l, now) => now - Date.parse(l?.at ?? "") < FRESH_MS;

export function stripLinks(links, now, expanded) {
  const all = orderLinks(links);
  if (expanded) return { shown: all, more: 0 };
  const shown = all.filter((l, i) => i < STRIP_SHOWN || isFresh(l, now));
  return { shown, more: all.length - shown.length };
}

function distinctPart(target) {
  if (isUrl(target)) {
    const url = URL.canParse(target) ? new URL(target) : null;
    const parts = url?.pathname.split("/").filter(Boolean) ?? [];
    const n = /^\/[^/]+\/[^/]+\/(?:pull|issues)\/(\d+)/.exec(url?.pathname ?? "")?.[1];
    if (n) return `#${n}`;
    if (parts[2] === "commit" && parts[3]) return parts[3].slice(0, 7);
    return parts.at(-1) ?? url?.hostname ?? target;
  }
  return target.split("/").filter(Boolean).at(-2) ?? target;
}

export function chipLabels(links) {
  const labelOf = (l) => (typeof l.label === "string" && l.label ? l.label : l.target);
  const count = new Map();
  for (const l of links) count.set(labelOf(l), (count.get(labelOf(l)) ?? 0) + 1);
  return links.map((l) => (count.get(labelOf(l)) > 1 ? `${labelOf(l)} ${distinctPart(l.target)}` : labelOf(l)));
}

export const questionClaim = (sid, id) => `q\n${sid}\n${id}`;

// one per render, shared by every section => a follower question the lead view drew is not drawn again below
export function newClaims() {
  const keys = new Set();
  let mine = null;
  return {
    has: (key) => keys.has(key),
    add(key) {
      if (keys.has(key)) return;
      keys.add(key);
      mine?.push(key);
    },
    // a view that throws => drop what it claimed, so those questions and links draw as shared cards
    run(draw) {
      const prev = mine;
      const taken = [];
      mine = taken;
      try {
        return draw();
      } catch (e) {
        for (const key of taken) keys.delete(key);
        throw e;
      } finally {
        mine = prev;
      }
    },
  };
}

export const unclaimed = (sid, open, claims) => open.filter((q) => !claims.has(questionClaim(sid, q.id)));

export const FOLD_KEY = "qboard.folded";
export const foldKey = (sid, part) => `${sid}\n${part}`;
export const isFolded = (map, sid, part) => map?.[foldKey(sid, part)] === true;

export function toggleFold(map, sid, part, liveSids) {
  const next = {};
  for (const [key, value] of Object.entries(map ?? {})) {
    if (value === true && liveSids.has(key.split("\n")[0])) next[key] = true;
  }
  const key = foldKey(sid, part);
  if (next[key]) delete next[key];
  else next[key] = true;
  return next;
}

export function leanOf(q) {
  const n = q?.lean;
  const label = Number.isInteger(n) && n >= 1 ? q.options?.[n - 1] : undefined;
  return typeof label === "string" ? { n, label } : null;
}

export const PART_OF = { question: "questions", auto: "questions", later: "questions", links: "links", panel: "panel" };

export function foldParts(blocks) {
  const parts = [];
  for (const b of blocks) {
    const key = PART_OF[b.kind];
    const last = parts.at(-1);
    if (last?.key === key) last.blocks.push(b);
    else parts.push({ key, blocks: [b] });
  }
  return parts;
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const autoLeft = (q, now) => (q?.autoAt ? Math.max(Math.ceil((Date.parse(q.autoAt) - now) / 60000), 0) : 0);

export const viewerLinks = (board) => (board?.links ?? []).filter((l) => typeof l?.target === "string" && (isUrl(l.target) || isViewerFile(l.target)));

export const cardTexts = (q) => [q.text ?? "", ...(q.context ? [q.context] : []), ...(q.notes ?? []), ...(q.thread ?? []).map((t) => t?.text ?? "")];

export function filePaths(text) {
  return [...new Set([...String(text).matchAll(FILE_PATH)].map((m) => m[1]))];
}

export function resolvePath(path, cwd, home) {
  const full = path.startsWith("~/") ? `${home}/${path.slice(2)}` : path.startsWith("/") ? path : `${cwd}/${path}`;
  const parts = [];
  for (const part of full.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `/${parts.join("/")}`;
}

export function candidateFiles(questions, cwd, home) {
  const out = new Map();
  for (const p of questions.flatMap(cardTexts).flatMap(filePaths)) {
    if (!out.has(p) && (cwd || p.startsWith("/") || p.startsWith("~/"))) out.set(p, resolvePath(p, cwd ?? "", home));
  }
  return out;
}

export function cardFiles(q, existing) {
  const byAbs = new Map();
  for (const p of cardTexts(q).flatMap(filePaths)) {
    const abs = existing.get(p);
    if (abs && !byAbs.has(abs)) byAbs.set(abs, p);
  }
  const base = (abs) => abs.split("/").at(-1);
  const bases = [...byAbs.keys()].map(base);
  return [...byAbs].map(([abs, typed]) => ({ abs, label: bases.filter((b) => b === base(abs)).length > 1 ? typed : base(abs) }));
}

export const LINK_ICON = {
  pr: "git-pull-request", issue: "circle-dot", commit: "git-commit-horizontal", github: "github", slack: "slack",
  datadog: "datadog", grafana: "grafana", linear: "linear",
  notion: "notion", gdoc: "googledocs", gsheet: "googlesheets", youtube: "youtube", facebook: "facebook", tiktok: "tiktok", local: "house", web: "globe",
  page: "file-text", doc: "file-code", image: "image", file: "paperclip",
};

// same kinds and host rules as urlKind in claude/mods/qboard/hooks/core.ts; qboard-format.test.mjs checks the kind set
function urlKind(target) {
  const url = URL.canParse(target) ? new URL(target) : undefined;
  const host = url?.hostname.replace(/^www\./, "") ?? "";
  if (host === "github.com") {
    const kind = url.pathname.split("/")[3];
    return kind === "pull" ? "pr" : kind === "issues" ? "issue" : kind === "commit" ? "commit" : "github";
  }
  if (host.endsWith(".slack.com")) return "slack";
  if (/(^|\.)datadoghq\.(com|eu)$/.test(host)) return "datadog";
  if (host.includes("grafana")) return "grafana";
  if (host === "linear.app") return "linear";
  if (/(^|\.)notion\.(so|site)$/.test(host)) return "notion";
  if (host === "docs.google.com") {
    const app = url.pathname.split("/")[1];
    if (app === "document") return "gdoc";
    if (app === "spreadsheets") return "gsheet";
  }
  if (/(^|\.)youtube\.com$/.test(host) || host === "youtu.be") return "youtube";
  if (/(^|\.)(facebook|fb)\.com$/.test(host)) return "facebook";
  if (/(^|\.)tiktok\.com$/.test(host)) return "tiktok";
  if (host === "localhost" || host === "127.0.0.1") return "local";
  return "web";
}

export function linkKind(target) {
  if (isUrl(target)) return urlKind(target);
  const ext = target.slice(target.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "html" || ext === "htm") return "page";
  if (ext === "md") return "doc";
  if (["png", "jpg", "jpeg", "gif", "svg", "webp"].includes(ext)) return "image";
  return "file";
}

export function shortTarget(target, home) {
  if (isUrl(target)) return target.replace(/^https?:\/\//i, "");
  return home && target.startsWith(`${home}/`) ? `~${target.slice(home.length)}` : target;
}

export function linkTip(l, home) {
  const where = isUrl(l.target) ? l.target : shortTarget(l.target, home);
  return `Open ${l.label ? `${l.label}: ${where}` : where}`;
}

export const UNDO_MS = 5000;
export const UNLINK_WAIT_MS = 15000;
export const linkKey = (sid, target) => `${sid}\n${target}`;
export function idHash(text) {
  let h = 5381;
  for (const ch of String(text)) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
  return h.toString(36);
}

export function shortPath(cwd, home) {
  if (!cwd) return "";
  const path = home && (cwd === home || cwd.startsWith(home + "/")) ? "~" + cwd.slice(home.length) : cwd;
  const parts = path.split("/");
  return parts.length > 4 ? [parts[0], "…", ...parts.slice(-2)].join("/") : path;
}

export const sectionTitle = (task, feed, home) => task || feed?.title || shortPath(feed?.cwd, home) || feed?.sessionId?.slice(0, 8) || "";

// a textarea inserts the line break (plus the line's indent) before it emits submit => plain Enter takes it back out
export function dropEnterBreak(value, cursor) {
  const m = /\n[ \t]*$/.exec(value.slice(0, cursor));
  return m ? value.slice(0, m.index) + value.slice(cursor) : value;
}

// `qflow qboard send` refuses any other line shape.
export function pressLine(id, kind, value) {
  switch (kind) {
    case "option":
      return { id, option: value };
    case "text":
      return { id, text: value };
    case "skip":
      return { id, decline: true };
    case "ask":
      return { id, ask: value };
    case "explain":
      return { id, explain: true };
    case "discuss":
      return { id, discuss: true, explain: true };
    case "undo":
      return { id, undo: true };
    case "dismiss":
      return { id, dismiss: true };
    case "later":
      return { id, later: value !== false };
    default:
      return null;
  }
}

export const unlinkLine = (target) => ({ unlink: target });

export const relinkLine = (link, index) => ({ relink: { target: link.target, label: link.label, at: link.at, index } });

export function withRestoring(links, pending) {
  const out = [...links];
  for (const { link, index } of [...pending].sort((a, b) => a.index - b.index)) {
    if (!out.some((l) => l.target === link.target)) out.splice(Math.min(index, out.length), 0, link);
  }
  return out;
}

// a park lands on the board when the session reads its inbox (2 s poll) => the press shows at once until then
export const LATER_SHOWN_MS = 10_000;

export const isParked = (q, shown, now) => (shown && now - shown.at < LATER_SHOWN_MS ? shown.later : Boolean(q?.later));

export const isThreadPress = (kind) => kind === "ask" || kind === "explain" || kind === "discuss";

export function newLock(q, kind, now) {
  return { at: now, thread: isThreadPress(kind) ? (q.thread?.length ?? 0) : null };
}

export const pendingText = (q) => (q?.status === "open" && typeof q.pending?.text === "string" ? q.pending.text : null);

// the user's own thread line lands first => a thread press waits for claude's reply.
export function lockHeld(lock, q, now) {
  if (pendingText(q) !== null) return true;
  if (!lock || !q || q.status !== "open") return false;
  if (now - lock.at >= LOCK_MS) return false;
  return lock.thread === null || !(q.thread ?? []).slice(lock.thread).some((m) => m?.who === "claude");
}

export const isClaude = (agent) => agent.app === "claude-code" || agent.program?.key === "claude";

// Copied from qsidebar/format.js joinFeeds: feed per agent address. hcTerminal first (newest live
// feed per terminal). A feed without it joins by cwd only when one Claude agent and one such feed
// share that cwd. A feed with a tmux paneId never falls back. Remote agents (`vps/t7`) never join.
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

// a mod pane (this panel while typing an answer) has no terminal => keep the last terminal's view
export function focusScope(focus, joined, last, agentList) {
  if (!focus?.terminal) return last;
  const feed = joined.get(focus.terminal);
  if (feed) return { sid: feed.sessionId, address: focus.terminal };
  return agentList.some((a) => a.address === focus.terminal) ? { unjoined: true } : { plain: true };
}

// `qflow role lead --force` keeps the old leader's member file => only groups/<group>.json names the leader
export function followersOf(sid, members, leaderOf) {
  const me = members.get(sid);
  if (me?.role !== "leader" || !me.group || leaderOf.get(me.group) !== sid) return [];
  const label = (s) => members.get(s).task ?? s;
  return [...members.keys()]
    .filter((s) => s !== sid && members.get(s)?.role === "follower" && members.get(s).group === me.group)
    .sort((a, b) => label(a).localeCompare(label(b)));
}

export function ageLabel(at, now) {
  const t = Date.parse(at ?? "");
  if (!Number.isFinite(t)) return "";
  const m = Math.floor(Math.max(now - t, 0) / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

export function doneText(taskMd) {
  return /^done:[ \t]*(\S.*?)[ \t]*$/m.exec(taskMd ?? "")?.[1] ?? "";
}

// gh-cache.json is sidebar-go's: key `<repo root>\t<branch>`; an entry with no `n` means no PR.
export function prChip(cache, cwd, branch) {
  const e = cwd && branch ? cache?.[`${cwd}\t${branch}`] : null;
  if (!Number.isInteger(e?.n)) return null;
  const label = e.st === "merged" || e.st === "closed" ? e.st
    : e.rev === "approved" ? "approved"
    : e.rev === "changes_requested" ? "changes requested"
    : "open";
  return { n: e.n, label };
}

export const viewOf = (panel) => (typeof panel?.view === "string" && panel.view ? panel.view : null);

export const viewModule = (views, name) => (name && Object.hasOwn(views, name) ? views[name] : null);

// history is the session's state log, never drawn => a panel with only history is no panel
export const panelOf = (board) => {
  const p = board?.panel;
  return p && Array.isArray(p.sections) && (p.title || p.status || p.sections.length || viewOf(p)) ? p : null;
};

export const STATUS_GLYPH = { complete: "●", in_progress: "◐", pending: "○", error: "✕" };
export const STATUS_TONE = { complete: "ok", in_progress: "warn", pending: "muted", error: "error" };
export const CARD_TIP = {
  focus: "Click to focus this session's terminal",
  branch: "Git branch of this session's terminal",
  lean: "Recommended option: press to answer with it",
  send: "Answer with the typed text",
  ask: "Ask Claude a follow-up question; the card stays open",
  skip: "Decline: no option fits",
  explain: "Ask Claude to explain this question",
  discuss: "Talk it over in chat; the card stays open",
  sent: "Answer sent, waiting for Claude to take it",
  queued: "Claude is busy: the answer waits in its queue and goes in when the turn ends",
  undo: "Undo the auto pick: the question opens again",
  dismiss: "Keep the auto pick and remove this row",
  unlink: "Remove this link from the board",
  relink: "Put the removed link back",
  expand: "Show the whole card: all options, buttons and the answer box",
  fold: "Back to one line",
  later: "Park it: the card folds into the later line, Claude still sees it open",
  unpark: "Bring this question back on the board",
  moreLinks: "Show every link, with x to remove",
  lessLinks: "Back to one line of links",
};
export const PART_TIP = {
  session: "This session: task name, branch, and when the task counts as done",
  meta: "Branch and PR of this session's worktree",
  questions: "Open questions for you. Press an option to answer; lean = Claude's pick",
  links: "Files and pages Claude pinned for you: ticket, PR, CI, page, then the rest newest first. Click opens, x removes",
  panel: "Progress the session's skill reports. A skill with its own view draws its own layout; others show a step list",
  follower: "A follower of this leader: its state, questions and links",
};
export const foldTip = (part, folded) => `${folded ? "Unfold" : "Fold"} ${part}`;
export const openTip = (n) => `${n} open question${n === 1 ? "" : "s"} in this session`;
export const askedTip = (age) => (age === "now" ? "asked just now" : `asked ${age} ago`);
export const prTip = (pr) => `PR #${pr.n}, ${pr.label}: click to open it in the browser`;

export const STATUS_TIP = { complete: "done", in_progress: "working on it", pending: "not started", error: "failed" };

const TONE_KEY = { ok: "ansi2", warn: "ansi3", error: "ansi1", info: "ansi4", accent: "accent", muted: "muted" };
export const toneColor = (t, tone, fallback) => (TONE_KEY[tone] ? t[TONE_KEY[tone]] : null) ?? fallback;

export const PANEL_ICON = {
  github: "github", linear: "linear", slack: "slack", datadog: "datadog", grafana: "grafana",
  "git-branch": "git-branch", "git-pull-request": "git-pull-request", "git-commit": "git-commit-horizontal",
  globe: "globe", file: "file-text", code: "file-code", image: "image", home: "house", paperclip: "paperclip", dot: "circle-dot", x: "x",
};
export const panelIcon = (name) => (typeof name === "string" && Object.hasOwn(PANEL_ICON, name) ? PANEL_ICON[name] : null);

export const listOf = (v) => (Array.isArray(v) ? v : []);

export const kvRow = (row) => (Array.isArray(row) ? { key: String(row[0] ?? ""), value: String(row[1] ?? ""), tone: row[2] } : null);

export function progressParts(value, max, status) {
  const hasValue = typeof value === "number" && Number.isFinite(value);
  const hasMax = typeof max === "number" && Number.isFinite(max) && max > 0;
  const fraction = !hasValue ? null : hasMax ? Math.min(Math.max(value, 0), max) / max : Math.min(Math.max(value, 0), 100) / 100;
  if (status === "complete") return { fraction: 1, text: "done" };
  if (status === "error") return { fraction: fraction ?? 0, text: "failed" };
  if (fraction === null) return { fraction, text: "…" };
  return { fraction, text: hasMax ? `${value}/${max}` : `${Math.round(value)}%` };
}

// one native animation per panel => only the first in_progress spot spins
export function spinSpot(panel) {
  if (panel?.status === "in_progress") return "title";
  for (const [i, sec] of listOf(panel?.sections).entries()) {
    if (sec?.type === "steps" || sec?.type === "badge") {
      const j = listOf(sec.items).findIndex((it) => it?.status === "in_progress");
      if (j >= 0) return `${i}/${j}`;
    }
    if (sec?.type === "progress" && progressParts(sec.value, sec.max, sec.status).fraction === null) return `${i}`;
  }
  return null;
}

export const panelLockKey = (sid, action) => `${sid}\n${action}`;
const lockShape = (panel) => JSON.stringify(panel ? { ...panel, history: undefined } : null);
export const newPanelLock = (panel, now) => ({ at: now, panel: lockShape(panel) });
export const panelLockHeld = (lock, panel, now) => Boolean(lock) && lock.panel === lockShape(panel) && now - lock.at < LOCK_MS;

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

export const followerStatus = (feedStatus, shell) => (shell && feedStatus !== "needs-input" && feedStatus !== "ended" ? "shell" : feedStatus ?? null);
