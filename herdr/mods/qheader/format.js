export const LOCK_MS = 5 * 60 * 1000;

export const viewOf = (panel) => (typeof panel?.view === "string" && panel.view ? panel.view : null);

export const viewModule = (views, name) => (name && Object.hasOwn(views, name) ? views[name] : null);

// history is the session's state log, never drawn => a panel with only history is no panel
export const panelOf = (board) => {
  const p = board?.panel;
  return p && Array.isArray(p.sections) && (p.title || p.status || p.sections.length || viewOf(p)) ? p : null;
};

export const STATUS_GLYPH = { complete: "●", in_progress: "◐", pending: "○", error: "✕" };
export const STATUS_TONE = { complete: "ok", in_progress: "warn", pending: "muted", error: "error" };
export const PANE_TIP = {
  working: "The agent is working",
  blocked: "The agent waits for you",
  done: "The agent finished its turn",
  "split-right": "Split the pane to the right",
  "split-down": "Split the pane down",
  zoom: "Zoom this pane",
  unzoom: "Unzoom this pane",
  close: "Close this pane",
};
export const STATUS_TIP = { complete: "done", in_progress: "working on it", pending: "not started", error: "failed" };

const TONE_KEY = { ok: "ansi2", warn: "ansi3", error: "ansi1", info: "ansi4", accent: "accent", muted: "muted" };
export const toneColor = (t, tone, fallback) => (TONE_KEY[tone] ? t[TONE_KEY[tone]] : null) ?? fallback;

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

const HEADER_LINE = new Set(["steps", "kv", "text", "progress"]);

export function sidOf(feeds, terminal) {
  let best = null;
  for (const f of feeds) {
    if (f?.hcTerminal !== terminal || f.status === "ended" || !f.sessionId) continue;
    if (!best || f.updatedAt > best.updatedAt) best = f;
  }
  return best?.sessionId ?? null;
}

export const viewDrew = (drawn) => Boolean(drawn?.rows?.length || drawn?.chips?.length);

export function headerParts(panel, viewDrawn = false) {
  if (viewDrawn) return { badges: null, lines: [], buttons: [], note: null };
  const sections = listOf(panel?.sections).map((sec, at) => ({ sec, at }));
  const actions = sections.find((x) => x.sec?.type === "actions");
  const view = viewOf(panel);
  return {
    badges: sections.find((x) => x.sec?.type === "badge") ?? null,
    lines: sections.filter((x) => HEADER_LINE.has(x.sec?.type)).slice(0, 2),
    buttons: listOf(actions?.sec.buttons).slice(0, 2),
    note: view && !sections.length ? `view ${view}` : null,
  };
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

export const followerStatus = (feedStatus, shell) => (shell && feedStatus !== "needs-input" && feedStatus !== "ended" ? "shell" : feedStatus ?? null);
