import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, panes, props, run, theme, home, layout, readTextFile, watchFolder, exec, notify, checking } from "herdr";
import { readdir } from "fs/promises";
import { feedStore } from "./feeds.js";
import { PANE_TIP, STATUS_GLYPH, STATUS_TIP, STATUS_TONE, headerParts, kvRow, listOf, newPanelLock, panelLockHeld, panelOf, progressParts, followerStatus, shellSessions, sidOf, spinSpot, toneColor, viewDrew, viewModule, viewOf } from "./format.js";
import { VIEWS } from "./views/index.js";
import { actionTip, openable, tip } from "./views/kit.js";
import { RECAP_GAP_MS, RECAP_SYSTEM, awayTracker, parseRecap, projectDir, recapPrompt, scriptRecap, transcriptTail } from "./recap.js";

const MONO = "JetBrains Mono";
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const LINE_H = 18;
const BAR_W = 80;
const RUNNER_W = 20;
const SID_EVERY_MS = 5000;
const SCAN_SHARED_MS = SID_EVERY_MS;
const RECAP_TICK_MS = 1000;
const TAIL_BYTES = "2000000";
const HAIKU_TIMEOUT_MS = 10000;

let feeds = null;
const followerHits = new Map();
const away = awayTracker(RECAP_GAP_MS);
const haikuHits = new Map();
const viewErrors = new Set();
const elementsOf = (v) => listOf(v).filter((x) => x !== null && (typeof x === "object" || typeof x === "function"));

function viewFailed(name, e) {
  if (viewErrors.has(name)) return;
  viewErrors.add(name);
  console.error(`qheader: view ${name} failed, drawing sections: ${e?.stack ?? e}`);
}

async function loadFollowers(sid, feeds, roleDir, boardDir) {
  const hit = followerHits.get(sid);
  if (hit && Date.now() - hit.at < SCAN_SHARED_MS) return hit.list;
  const me = await readJSON(`${roleDir}/members/${sid}.json`);
  const list = [];
  if (me?.role === "leader" && me.group && (await readJSON(`${roleDir}/groups/${me.group}.json`))?.leader_sid === sid) {
    for (const f of feeds) {
      if (f.status === "ended" || !f.sessionId || f.sessionId === sid || list.some((x) => x.sid === f.sessionId)) continue;
      const m = await readJSON(`${roleDir}/members/${f.sessionId}.json`);
      if (m?.role !== "follower" || m.group !== me.group) continue;
      list.push({ sid: f.sessionId, task: m.task ?? null, status: f.status ?? null, board: await readJSON(`${boardDir}/${f.sessionId}.json`) });
    }
    list.sort((a, b) => String(a.task ?? a.sid).localeCompare(String(b.task ?? b.sid)));
    const shells = list.length ? await readShells() : new Set();
    for (const f of list) f.status = followerStatus(f.status, shells.has(f.sid));
  }
  followerHits.set(sid, { at: Date.now(), list });
  return list;
}

async function readShells() {
  const dir = `${home()}/.claude/sessions`;
  let names = [];
  try {
    names = await readdir(dir);
  } catch {
    names = [];
  }
  const texts = [];
  for (const name of names) {
    if (name.endsWith(".json")) texts.push(await readTextFile(`${dir}/${name}`));
  }
  return shellSessions(texts);
}

async function readJSON(path) {
  try {
    return JSON.parse((await readTextFile(path)) ?? "");
  } catch {
    return null;
  }
}

async function transcriptPath(sid, cwd) {
  const root = `${home()}/.claude/projects`;
  const guess = `${root}/${projectDir(cwd)}/${sid}.jsonl`;
  if (cwd && (await exec("test", ["-f", guess])).code === 0) return guess;
  const r = await exec("find", [root, "-maxdepth", "2", "-name", `${sid}.jsonl`], { timeout: 3000 });
  return r.code === 0 ? r.stdout.split("\n").find(Boolean) ?? null : null;
}

async function haikuRecap(sid, cwd) {
  try {
    const path = await transcriptPath(sid, cwd);
    if (!path) return null;
    const tail = await exec("tail", ["-c", TAIL_BYTES, path], { timeout: 3000 });
    const msgs = tail.code === 0 ? transcriptTail(tail.stdout) : [];
    if (!msgs.length) return null;
    const key = `${msgs.length}/${msgs.at(-1).uuid}/${msgs.at(-1).text}`;
    const hit = haikuHits.get(sid);
    if (hit?.key === key) return hit.lines;
    const r = await exec(`${home()}/.local/bin/claude-lean`, ["-m", "haiku", "-s", RECAP_SYSTEM, recapPrompt(msgs)], { cwd: home(), timeout: HAIKU_TIMEOUT_MS });
    const lines = r.code === 0 ? parseRecap(r.stdout) : [];
    if (!lines.length) return null;
    haikuHits.set(sid, { key, lines });
    return lines;
  } catch {
    return null;
  }
}

function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

const glyph = (t, status, spin, id) => tip(t, div().flex_none().text_color(toneColor(t, STATUS_TONE[status], t.dim))
  .map((el) => (spin ? el.frames(SPINNER, 90) : el.child(STATUS_GLYPH[status] ?? "·"))), id, Object.hasOwn(STATUS_TIP, status ?? "") ? STATUS_TIP[status] : "");

const line = () => h_flex().h(LINE_H).gap(8).items_center().min_w(0).overflow_hidden();

const LINE_KINDS = {
  steps: (t, sec, at, spin, pane) => listOf(sec.items).map((it, j) => h_flex().flex_none().gap(4).items_center()
    .child(glyph(t, it?.status, spin === `${at}/${j}`, `qh-g-${pane}-${at}-${j}`))
    .child(div().text_color(it?.status === "in_progress" ? t.foreground : t.dim).when(it?.status === "in_progress", (e) => e.font_semibold()).child(String(it?.label ?? "")))),
  kv: (t, sec) => listOf(sec.rows).map(kvRow).filter(Boolean).flatMap((r, i) => [
    ...(i ? [div().flex_none().text_color(t.dim).child("·")] : []),
    h_flex().flex_none().gap(4).child(div().text_color(t.dim).child(r.key)).child(div().text_color(toneColor(t, r.tone, toneColor(t, sec.tone, t.foreground))).child(r.value)),
  ]),
  text: (t, sec) => [div().flex_1().min_w(0).truncate().text_color(toneColor(t, sec.tone, t.foreground)).child(String(sec.text ?? ""))],
  progress: (t, sec, at, spin) => {
    const { fraction, text } = progressParts(sec.value, sec.max, sec.status);
    const isEnded = sec.status === "complete" || sec.status === "error";
    const color = toneColor(t, sec.tone ?? STATUS_TONE[sec.status], t.accent);
    const fill = fraction === null
      ? (spin === `${at}` ? div().absolute().top(0).h_full().w(RUNNER_W).rounded_full().bg(color).loop("left", { from: 0, to: BAR_W - RUNNER_W, period: 1400 }) : null)
      : (fraction > 0 ? div().h_full().rounded_full().bg(color).w(Math.max(3, Math.round(BAR_W * fraction))).transition("width", 400) : null);
    return [
      div().flex_none().text_color(t.foreground).child(String(sec.label ?? "")),
      div().relative().flex_none().w(BAR_W).h(5).rounded_full().bg(t.border).when(Boolean(fill), (el) => el.child(fill)),
      div().flex_none().text_color(isEnded ? color : t.dim).child(text),
    ];
  },
};

export default class QHeader extends View {
  init(_props, cx) {
    // props() after an await may answer for no copy, and init's argument has no pane (gotchas.md) => read it here, synchronously
    this.pane = props()?.pane ?? null;
    this.hovered = false;
    this.sid = null;
    this.board = null;
    this.locks = new Map();
    this.gen = 0;
    this.findGen = 0;
    this.boardDir = `${home()}/.local/state/qboard`;
    this.roleDir = `${home()}/.local/state/qrole`;
    this.feeds = [];
    this.followers = [];
    this.qflow = `${home()}/.local/bin/qflow`;
    this.recap = null;
    this.recapGen = 0;
    cx.timer.every(30000, (cx) => cx.notify());
    if (checking()) return;
    cx.timer.every(RECAP_TICK_MS, (cx) => this.recapTick(cx));
    const feedDir = `${home()}/.local/state/tmux-sidebar/session`;
    feeds ??= feedStore(feedDir, { readdir, readText: readTextFile });
    cx.spawn(async (cx) => {
      let next = watchFolder(feedDir).then((p) => p, () => null);
      await this.findSession(cx);
      cx.timer.every(SID_EVERY_MS, (cx) => cx.spawn((cx) => this.findSession(cx)));
      for (;;) {
        const paths = await next;
        if (paths === null) {
          cx.timer.every(SID_EVERY_MS, (cx) => cx.spawn(() => feeds.update([])));
          return;
        }
        next = watchFolder(feedDir).then((p) => p, () => null);
        await feeds.update(paths);
      }
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const next = watchFolder(this.boardDir).then(() => true, () => false);
        await this.loadBoard(cx);
        if (!(await next)) {
          cx.timer.every(SID_EVERY_MS, (cx) => cx.spawn((cx) => this.loadBoard(cx)));
          return;
        }
      }
    });
  }

  isFocused() {
    return Boolean(this.pane) && focused()?.pane === this.pane;
  }

  me() {
    return panes().find((p) => p.pane === this.pane);
  }

  async findSession(cx) {
    const gen = ++this.findGen;
    await feeds.refresh();
    if (gen !== this.findGen) return;
    const terminal = this.me()?.terminal;
    this.feeds = terminal ? feeds.list() : [];
    const sid = terminal ? sidOf(this.feeds, terminal) : null;
    await this.loadFollowers(cx, sid);
    if (gen !== this.findGen) return;
    // the host may reclaim an idle watchFolder => a copy with a steady sid polls the board too
    if (sid === this.sid) return this.loadBoard(cx);
    this.sid = sid;
    this.board = null;
    this.recap = null;
    this.recapGen++;
    this.locks.clear();
    cx.notify();
    await this.loadBoard(cx);
  }

  async loadFollowers(cx, sid) {
    const needs = viewModule(VIEWS, viewOf(panelOf(this.board)))?.needs;
    const list = sid && Array.isArray(needs) && needs.includes("followers") ? await loadFollowers(sid, this.feeds, this.roleDir, this.boardDir) : [];
    if (list === this.followers || (!list.length && !this.followers.length)) return;
    this.followers = list;
    cx.notify();
  }

  recapTick(cx) {
    if (!this.pane) return;
    const now = Date.now();
    const left = away.see(this.pane, this.isFocused(), now);
    if (left !== null && this.sid) cx.spawn((cx) => this.showRecap(cx, this.sid, left));
  }

  hideRecap(cx) {
    if (!this.recap) return;
    this.recap = null;
    cx.notify();
  }

  async showRecap(cx, sid, since, clicked = false) {
    const gen = ++this.recapGen;
    const board = await readJSON(`${this.boardDir}/${sid}.json`);
    const panel = panelOf(board);
    const lines = panel ? scriptRecap(board, panel, since, this.me()?.status ?? null) : await haikuRecap(sid, this.feeds.find((f) => f.sessionId === sid)?.cwd);
    if (gen !== this.recapGen || sid !== this.sid || (!clicked && !this.isFocused()) || !lines?.length) return;
    this.recap = { lines };
    cx.notify();
  }

  recapRows(t, pane) {
    const amber = toneColor(t, "warn", t.foreground);
    const hide = tip(t, h_flex().flex_none().h(16).px(6).items_center().rounded(5).border_1().border_color(t.input).bg(t.raised)
      .text_size(11).text_color(t.foreground).cursor_pointer().hover((s) => s.opacity(0.85))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.hideRecap(cx);
      })
      .child("hide"), `qh-recap-hide-${pane}`, "Hide this recap");
    return this.recap.lines.map((text, i) => line().font_family(MONO).text_size(11.5).pl(6).pr(2).border_l(2).border_color(amber).bg(`${amber}1f`)
      .child(div().flex_none().w(40).text_color(amber).child(i === 0 ? "recap" : ""))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(text))
      .when(i === 0, (el) => el.child(hide)));
  }

  focusSession(sid) {
    const terminal = this.feeds.find((f) => f.sessionId === sid && f.status !== "ended")?.hcTerminal;
    if (terminal) run("pane.focus", { terminal });
  }

  open(target) {
    if (!openable(target)) return;
    exec("open", [target]).then((r) => {
      if (r.code !== 0) notify({ title: "qheader", body: `could not open ${target}`, level: "error" });
    }, () => notify({ title: "qheader", body: `could not open ${target}`, level: "error" }));
  }

  viewRows(t, pane, panel, spin) {
    const name = viewOf(panel);
    const view = viewModule(VIEWS, name);
    if (!view || typeof view.header !== "function") return null;
    const now = Date.now();
    const ui = {
      key: `qh-${pane}`,
      now,
      spin,
      press: (action, cx) => this.press(cx, action),
      locked: (action) => panelLockHeld(this.locks.get(action), panel, now),
      open: (target) => this.open(target),
      focus: (sid) => this.focusSession(sid),
      followers: this.followers,
    };
    const data = panel.data && typeof panel.data === "object" ? panel.data : {};
    try {
      return { chips: typeof view.chips === "function" ? elementsOf(view.chips(t, data, ui)) : [], rows: elementsOf(view.header(t, data, ui)).slice(0, 2) };
    } catch (e) {
      viewFailed(name, e);
      return null;
    }
  }

  async loadBoard(cx) {
    const sid = this.sid;
    const gen = ++this.gen;
    const text = sid ? await readTextFile(`${this.boardDir}/${sid}.json`) : null;
    if (gen !== this.gen) return;
    let board = null;
    try {
      board = text ? JSON.parse(text) : null;
    } catch {
      return;
    }
    if (JSON.stringify(panelOf(board)) === JSON.stringify(panelOf(this.board))) return;
    this.board = board;
    cx.notify();
  }

  // herdr mods write only under ~/.config/herdr-app => a press goes through `qflow qboard send`.
  press(cx, action) {
    const sid = this.sid;
    const panel = panelOf(this.board);
    const now = Date.now();
    if (!sid || !panel || panelLockHeld(this.locks.get(action), panel, now)) return;
    this.locks.set(action, newPanelLock(panel, now));
    cx.notify();
    cx.spawn(async (cx) => {
      let err = "";
      try {
        const r = await exec(this.qflow, ["qboard", "send", sid, JSON.stringify({ action })], { timeout: 15000 });
        if (r.code !== 0) err = (r.stderr || r.stdout).trim() || `exit ${r.code}`;
      } catch (e) {
        err = String(e?.message ?? e);
      }
      if (err) {
        this.locks.delete(action);
        notify({ title: `qheader: ${action} not sent`, body: err, level: "error" });
      }
      cx.notify();
    });
  }

  button(t, id, icon, command, args) {
    return tip(t, div()
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/qheader/${icon}.svg`).size(14)), id, PANE_TIP[icon], { icon: `mods/qheader/${icon}.svg` });
  }

  actionButton(t, pane, b, i, panel) {
    const locked = panelLockHeld(this.locks.get(b?.action), panel, Date.now());
    return tip(t, h_flex().flex_none().h(LINE_H).px(6).items_center().rounded(5).border_1()
      .border_color(t.input).bg(t.raised).text_size(11).text_color(t.foreground)
      .when(locked, (el) => el.opacity(0.45))
      .when(!locked, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => {
        cx.stop_propagation();
        this.press(cx, b.action);
      }))
      .child(String(b?.label ?? "")), `qh-a-${pane}-${i}`, actionTip(b?.label, b?.action));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    const panel = panelOf(this.board);
    const spin = p.focused ? spinSpot(panel) : null;
    const drawn = panel ? this.viewRows(t, pane, panel, p.focused && spin === null) : null;
    const drew = viewDrew(drawn);
    const parts = headerParts(panel, drew);
    const buttons = parts.buttons.map((b, i) => this.actionButton(t, pane, b, i, panel));
    const head = line()
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .when(!panel, (el) => el.child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd))))
      .when(Boolean(panel), (el) => el
        .child(div().flex_shrink_1().min_w(0).max_w(320).truncate().text_color(t.dim).child(folder(p.cwd)))
        .child(div().flex_none().w(1).h(12).bg(t.border))
        .when(Boolean(panel.status), (e) => e.child(glyph(t, panel.status, spin === "title", `qh-g-${pane}`)))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(panel.title ?? ""))
        .when(Boolean(parts.note), (e) => e.child(div().flex_none().text_color(t.dim).child(parts.note ?? "")))
        .children(drawn?.chips ?? [])
        .when(Boolean(parts.badges), (e) => e.children(listOf(parts.badges.sec.items).map((it, j) => h_flex().flex_none().px(6).h(16).gap(4).items_center().rounded_full().border_1()
          .border_color(toneColor(t, it?.tone, t.border)).text_size(11).text_color(toneColor(t, it?.tone, t.foreground))
          .when(Boolean(it?.status), (b) => b.child(glyph(t, it.status, spin === `${parts.badges.at}/${j}`, `qh-gb-${pane}-${parts.badges.at}-${j}`)))
          .child(String(it?.text ?? ""))))))
      .when(st === "working", el => el.child(tip(t, div().flex_none().child(svg("mods/qheader/spinner.svg").size(12).text_color(t.working).spin(900)), `qh-st-${pane}`, PANE_TIP.working)))
      .when(st === "blocked", el => el.child(tip(t, div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you"), `qh-st-${pane}`, PANE_TIP.blocked)))
      .when(st === "done", el => el.child(tip(t, div().size(7).flex_none().rounded(4).bg(t.done), `qh-st-${pane}`, PANE_TIP.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
    const rows = this.recap ? this.recapRows(t, pane) : drew ? drawn.rows.map((r) => line().font_family(MONO).text_size(11.5).child(r)) : parts.lines.map(({ sec, at }) => line().font_family(MONO).text_size(11.5).children(LINE_KINDS[sec.type](t, sec, at, spin, pane)));
    if (buttons.length && !this.recap) {
      if (rows.length) rows[rows.length - 1] = rows[rows.length - 1].child(div().flex_1()).children(buttons);
      else rows.push(line().child(div().flex_1()).children(buttons));
    }
    return v_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .justify_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click((_e, cx) => {
        run("pane.focus", { pane });
        if (!this.recap && this.sid) cx.spawn((cx) => this.showRecap(cx, this.sid, Date.now() - RECAP_GAP_MS, true));
      })
      .child(head)
      .children(rows);
  }
}
