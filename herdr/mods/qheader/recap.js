import { model as taskFlowModel } from "./views/task-flow.js";

export const RECAP_GAP_MS = 30 * 60 * 1000;
const LINE_MAX = 120;
const TAIL_MESSAGES = 20;
const MESSAGE_MAX = 600;
const STATUS_WORD = { complete: "done", in_progress: "running", error: "failed", pending: "not started" };

const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v.trim() : "");
const clip = (s, n = LINE_MAX) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const timeOf = (at) => (typeof at === "number" ? at : typeof at === "string" ? Date.parse(at) : NaN);
const oneLine = (s) => s.replace(/\s+/g, " ").trim();

// away tracking keyed by pane: module scope is shared by every header copy, so a copy that closes and reopens keeps it
export function awayTracker(gapMs = RECAP_GAP_MS) {
  const panes = new Map();
  return {
    see(pane, focused, now) {
      const s = panes.get(pane);
      if (!s) {
        panes.set(pane, { focused, leftAt: focused ? null : now, seenAt: now });
        return null;
      }
      const unseen = s.seenAt;
      s.seenAt = now;
      // no tick for gapMs while focused (Mac asleep, copy closed) => the user was away since the last tick
      if (focused && s.focused) return now - unseen >= gapMs ? unseen : null;
      s.focused = focused;
      if (!focused) {
        if (s.leftAt === null) s.leftAt = now;
        return null;
      }
      const left = s.leftAt;
      s.leftAt = null;
      return left !== null && now - left >= gapMs ? left : null;
    },
  };
}

function taskFlowLine(data) {
  const m = taskFlowModel(data);
  const parts = [];
  const cur = m.current >= 0 ? m.phases[m.current] : null;
  if (cur) parts.push(cur.status === "error" ? `${cur.label} failed` : cur.label);
  else if (m.phases.length && m.done === m.phases.length) parts.push("all steps done");
  if (m.rounds) parts.push(`round ${m.rounds.n}${m.rounds.max ? `/${m.rounds.max}` : ""}`);
  for (const g of m.gates) if (g.name) parts.push(g.short ? `${g.name} ${g.short}` : g.name);
  return parts.join(", ");
}

function sectionsLine(panel) {
  const parts = [];
  for (const sec of list(panel.sections)) {
    if (sec?.type === "steps") {
      const it = list(sec.items).find((x) => x?.status === "in_progress" || x?.status === "error");
      if (it?.label) parts.push(it.status === "error" ? `${it.label} failed` : String(it.label));
    } else if (sec?.type === "kv") {
      for (const r of list(sec.rows)) if (Array.isArray(r) && r[0] !== undefined) parts.push(`${r[0]} ${r[1] ?? ""}`.trim());
    } else if (sec?.type === "text" && str(sec.text)) parts.push(str(sec.text));
    else if (sec?.type === "progress" && sec.label) {
      const ended = sec.status === "complete" || sec.status === "error" ? ` ${STATUS_WORD[sec.status]}` : "";
      parts.push(`${sec.label}${ended || (typeof sec.value === "number" ? ` ${sec.value}${typeof sec.max === "number" ? `/${sec.max}` : "%"}` : "")}`);
    }
  }
  return parts.join(", ");
}

export function stepLine(panel) {
  const data = panel.data && typeof panel.data === "object" ? panel.data : {};
  const line = (panel.view === "task-flow" ? taskFlowLine(data) : "") || sectionsLine(panel);
  return oneLine(line || str(panel.title));
}

const oldestOpen = (board) => list(board?.items).filter((it) => it?.kind === "q" && it.status === "open" && typeof it.id === "string")
  .sort((a, b) => (timeOf(a.at) || 0) - (timeOf(b.at) || 0))[0] ?? null;

function newestLinkSince(board, since) {
  let best = null;
  for (const l of list(board?.links)) {
    const at = timeOf(l?.at);
    if (!Number.isFinite(at) || at < since || !str(l.label)) continue;
    if (!best || at > best.at) best = { at, label: str(l.label) };
  }
  return best?.label ?? null;
}

export function nextLine(board, since, paneStatus) {
  const q = oldestOpen(board);
  if (q) return oneLine(`needs you: ${q.id} ${str(q.text)}`);
  const link = newestLinkSince(board, since);
  if (link) return `new: ${link}`;
  if (paneStatus === "working") return "running";
  if (paneStatus === "blocked") return "needs you";
  return STATUS_WORD[board?.panel?.status] ?? "";
}

export function scriptRecap(board, panel, since, paneStatus) {
  if (!panel) return null;
  return [stepLine(panel), nextLine(board, since, paneStatus)].filter(Boolean).map((s) => clip(s));
}

function textOf(content) {
  if (typeof content === "string") return content;
  return list(content).filter((c) => c?.type === "text" && typeof c.text === "string").map((c) => c.text).join(" ");
}

export function transcriptTail(jsonl, n = TAIL_MESSAGES) {
  const out = [];
  for (const raw of String(jsonl ?? "").split("\n")) {
    let e;
    try {
      e = JSON.parse(raw);
    } catch {
      continue;
    }
    if ((e?.type !== "user" && e?.type !== "assistant") || e.isMeta || e.isSidechain) continue;
    const text = oneLine(textOf(e.message?.content));
    if (!text || text.startsWith("<")) continue;
    out.push({ who: e.type, text: clip(text, MESSAGE_MAX), uuid: e.uuid ?? null });
  }
  return out.slice(-n);
}

export const RECAP_SYSTEM = "You recap a coding session for its user who comes back after a break. Reply with exactly 2 lines, plain text, no markdown, at most 70 characters each. Line 1: what got done. Line 2: what the session waits on now.";

export const recapPrompt = (msgs) => `Session tail, oldest first:\n${msgs.map((m) => `${m.who}: ${m.text}`).join("\n")}`;

export const parseRecap = (out) => String(out ?? "").split("\n").map((s) => oneLine(s.replace(/^[-*\d.)\s]+/, ""))).filter(Boolean).slice(0, 2).map((s) => clip(s, 70));

// claude names a project folder after its cwd with every non-alphanumeric char as "-"
export const projectDir = (cwd) => String(cwd ?? "").replace(/[^A-Za-z0-9]/g, "-");
