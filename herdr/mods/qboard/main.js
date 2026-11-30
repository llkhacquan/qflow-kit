import { View, div } from "gpui-kit";
import { v_flex, TextareaState } from "gpui-base";
import { agents, focused, panes, run, theme, home, checking, readTextFile, watchFolder, exec, notify, shared, setShared } from "herdr";
import { readdir } from "fs/promises";
import { feedStore } from "./feeds.js";
import { autoRow, card, foldedLine, header, laterLine, linkButton, linkStrip, meta, panelCard, panelLabel, partBar, questionLine } from "./card.js";
import { FOLD_KEY, LATER_SHOWN_MS, UNDO_MS, UNLINK_WAIT_MS, autoAnswers, isParked, foldParts, idHash, isFolded, plural, spinSpot, toggleFold, newClaims, questionClaim, unclaimed, candidateFiles, doneText, dropEnterBreak, isUrl, isViewerFile, joinFeeds, linkKey, followersOf, focusScope, followerStatus, lockHeld, newLock, newPanelLock, openQuestions, panelLockHeld, panelLockKey, panelOf, parseBoard, prChip, pressLine, relinkLine, sectionBlocks, sectionTitle, shellSessions, unlinkLine, viewerLinks, withRestoring } from "./format.js";

const KINDS = {
  question: (v, t, sid, b, ui) => [v.questionEl(t, sid, b.q, ui)],
  auto: (v, t, sid, b, ui) => [autoRow(t, sid, b.q, {
    follower: ui.follower,
    now: ui.now,
    locked: v.locks.has(`${sid}/${b.q.id}/undo`),
    undo: (cx) => v.undoAuto(cx, sid, b.q.id),
    dismiss: (cx) => v.dismissAuto(cx, sid, b.q.id),
  })],
  links: (v, t, sid, b, ui) => v.linkRows(t, sid, b.links, ui.now),
  later: (v, t, sid, b) => [v.laterEl(t, sid, b.qs)],
};

export default class QBoard extends View {
  init(_props, cx) {
    this.feeds = [];
    this.boards = new Map();
    this.files = new Map();
    this.members = new Map();
    this.leaderOf = new Map();
    this.shells = new Set();
    this.shellsGen = 0;
    this.led = false;
    this.dones = new Map();
    this.ghCache = null;
    this.scope = null;
    this.inputs = new Map();
    this.locks = new Map();
    this.panelLocks = new Map();
    this.hidden = new Map();
    this.removed = null;
    this.restoring = new Map();
    this.openCards = new Set();
    this.dismissing = new Set();
    this.laterShown = new Map();
    this.openStrips = new Set();
    this.hoverLink = null;
    this.fullDrawn = false;
    this.sending = Promise.resolve();
    this.gen = 0;
    this.feedDir = `${home()}/.local/state/tmux-sidebar/session`;
    this.boardDir = `${home()}/.local/state/qboard`;
    this.roleDir = `${home()}/.local/state/qrole`;
    this.registryDir = `${home()}/.claude/sessions`;
    this.ghCachePath = `${home()}/.local/state/tmux-sidebar/gh-cache.json`;
    this.qflow = `${home()}/.local/bin/qflow`;
    this.feedStore = feedStore(this.feedDir, { readdir, readText: readTextFile });
    cx.timer.every(30000, (cx) => cx.notify());
    if (checking()) return;
    this.watch(cx, this.feedDir, async (cx, paths) => {
      await this.loadFeeds(paths);
      await this.loadBoards(cx);
    });
    this.watch(cx, this.boardDir, (cx) => this.loadBoards(cx));
    this.watch(cx, this.registryDir, () => this.loadShells());
  }

  // watchFolder rejects when the folder is missing or the watch slots are full: poll then.
  // the next watch starts before the reload => a change during the reload is not lost
  watch(cx, dir, reload) {
    cx.spawn(async (cx) => {
      let paths = [];
      for (;;) {
        const next = watchFolder(dir).then((p) => p, () => null);
        await reload(cx, paths);
        cx.notify();
        paths = await next;
        if (paths === null) {
          cx.timer.every(5000, (cx) => cx.spawn(async (cx) => {
            await reload(cx, []);
            cx.notify();
          }));
          return;
        }
      }
    });
  }

  async readJSON(path) {
    try {
      return JSON.parse((await readTextFile(path)) ?? "");
    } catch {
      return null;
    }
  }

  async loadFeeds(paths) {
    await this.feedStore.update(paths);
    this.feeds = this.feedStore.list();
  }

  async loadShells() {
    const gen = ++this.shellsGen;
    const shells = this.led ? await this.readShells() : new Set();
    if (gen === this.shellsGen) this.shells = shells;
  }

  async readShells() {
    let names = [];
    try {
      names = await readdir(this.registryDir);
    } catch {
      names = [];
    }
    const texts = [];
    for (const name of names) {
      if (name.endsWith(".json")) texts.push(await readTextFile(`${this.registryDir}/${name}`));
    }
    return shellSessions(texts);
  }

  async existing(candidates) {
    const listed = new Map();
    const out = new Map();
    for (const [typed, abs] of candidates) {
      const cut = abs.lastIndexOf("/");
      const dir = abs.slice(0, cut) || "/";
      if (!listed.has(dir)) {
        try {
          listed.set(dir, new Set(await readdir(dir)));
        } catch {
          listed.set(dir, new Set());
        }
      }
      if (listed.get(dir).has(abs.slice(cut + 1))) out.set(typed, abs);
    }
    return out;
  }

  // two watchers call this => a run overtaken by a later one drops its result.
  async loadBoards(cx) {
    const gen = ++this.gen;
    const boards = new Map();
    const files = new Map();
    const members = new Map();
    const leaderOf = new Map();
    const dones = new Map();
    for (const feed of this.feeds) {
      const sid = feed.sessionId;
      const m = await this.readJSON(`${this.roleDir}/members/${sid}.json`);
      if (m?.role) members.set(sid, m);
      if (m?.role === "leader" && m.group && !leaderOf.has(m.group)) {
        leaderOf.set(m.group, (await this.readJSON(`${this.roleDir}/groups/${m.group}.json`))?.leader_sid);
      }
      const text = await readTextFile(`${this.boardDir}/${sid}.json`);
      if (text === null) continue;
      // a board read mid-write keeps the last good copy.
      const board = parseBoard(text) ?? this.boards.get(sid);
      // a follower reads its inbox in any render mode => its leader may answer it from here
      if (board?.render !== "herdr" && m?.role !== "follower") continue;
      boards.set(sid, board);
      if (feed.cwd) dones.set(sid, doneText(await readTextFile(`${feed.cwd}/TASK.md`)));
      const open = openQuestions(board);
      if (open.length) files.set(sid, await this.existing(candidateFiles(open, feed.cwd, home())));
    }
    const ghCache = await this.readJSON(this.ghCachePath);
    const led = [...members.values()].some((m) => m.role === "follower" && leaderOf.has(m.group));
    if (gen !== this.gen) return;
    if (led !== this.led) {
      this.led = led;
      await this.loadShells();
      if (gen !== this.gen) return;
    }
    this.boards = boards;
    this.dones = dones;
    this.ghCache = ghCache;
    this.files = files;
    this.members = members;
    this.leaderOf = leaderOf;
    const now = Date.now();
    for (const key of this.locks.keys()) {
      const [sid, id, kind] = key.split("/");
      const live = kind === "undo" ? autoAnswers(boards.get(sid), now).some((q) => q.id === id) : this.question(sid, id);
      if (!live) this.locks.delete(key);
    }
    for (const key of this.dismissing) {
      const [sid, id] = key.split("/");
      if (!autoAnswers(boards.get(sid), now).some((q) => q.id === id)) this.dismissing.delete(key);
    }
    for (const key of this.openCards) {
      const [sid, id] = key.split("/");
      if (!this.question(sid, id)) this.openCards.delete(key);
    }
    for (const [key, shown] of this.laterShown) {
      const [sid, id] = key.split("/");
      const q = this.question(sid, id);
      if (!q || Boolean(q.later) === shown.later || now - shown.at >= LATER_SHOWN_MS) this.laterShown.delete(key);
    }
    for (const key of this.hidden.keys()) {
      const [sid, target] = key.split("\n");
      if (this.removed?.key !== key && boards.has(sid) && !this.onBoard(sid, target)) this.hidden.delete(key);
    }
    this.syncInputs(cx);
  }

  syncInputs(cx) {
    const keys = new Set();
    for (const [sid, board] of this.boards) {
      for (const q of openQuestions(board)) {
        const key = `${sid}/${q.id}`;
        keys.add(key);
        if (this.inputs.has(key)) continue;
        const input = TextareaState.new({ placeholder: "answer or question, ⇧⏎ new line" });
        input.set_auto_grow(1, 6);
        input.on("submit", (e, cx) => {
          if (e.shift) return;
          const cursor = input.selected_range().start;
          const value = input.value();
          const kept = dropEnterBreak(value, cursor);
          if (kept !== value) input.set_value(kept);
          this.press(cx, sid, q.id, "text");
        });
        this.inputs.set(key, input);
      }
    }
    for (const [key, input] of this.inputs) {
      if (keys.has(key)) continue;
      input.release();
      this.inputs.delete(key);
    }
    cx.notify();
  }

  joined() {
    const paneOf = new Map(panes().map((p) => [p.pane, p]));
    return joinFeeds(agents(), this.feeds, (a) => paneOf.get(a.pane)?.cwd ?? null);
  }

  focusSession(sid) {
    const address = [...this.joined()].find(([, f]) => f.sessionId === sid)?.[0];
    if (address) run("pane.focus", { terminal: address });
  }

  followerList(sid) {
    return followersOf(sid, this.members, this.leaderOf).map((f) => ({
      sid: f,
      task: this.members.get(f)?.task ?? null,
      status: followerStatus(this.feeds.find((x) => x.sessionId === f)?.status, this.shells.has(f)),
      board: this.boards.get(f) ?? null,
    }));
  }

  // the first card drawn in a render is full, the rest are one line until clicked
  questionEl(t, sid, q, { follower, now }) {
    const key = `${sid}/${q.id}`;
    const locked = lockHeld(this.locks.get(key), q, now);
    const press = (cx, kind, value) => this.press(cx, sid, q.id, kind, value);
    const toggle = (cx) => this.toggleSet(cx, this.openCards, key);
    if (this.fullDrawn && !this.openCards.has(key)) return questionLine(t, sid, q, { follower, locked, press, expand: toggle });
    const fold = this.fullDrawn ? toggle : null;
    this.fullDrawn = true;
    return card(t, sid, q, {
      fold,
      follower,
      now,
      locked,
      input: this.inputs.get(key),
      files: this.files.get(sid) ?? new Map(),
      press,
      open: (path) => this.openPath(path),
    });
  }

  toggleSet(cx, set, key) {
    if (set.has(key)) set.delete(key);
    else set.add(key);
    cx.notify();
  }

  parkedOf(sid, now = Date.now()) {
    return openQuestions(this.boards.get(sid)).filter((q) => isParked(q, this.laterShown.get(`${sid}/${q.id}`), now));
  }

  activeOf(sid, now = Date.now()) {
    return openQuestions(this.boards.get(sid)).filter((q) => !isParked(q, this.laterShown.get(`${sid}/${q.id}`), now));
  }

  ownedQuestions(sid) {
    return this.activeOf(sid).map((q) => ({ ...q, sid }));
  }

  laterEl(t, sid, qs) {
    return laterLine(t, sid, qs, { unpark: (cx, id) => this.park(cx, sid, id, false) });
  }

  park(cx, sid, id, later) {
    this.laterShown.set(`${sid}/${id}`, { later, at: Date.now() });
    cx.notify();
    cx.spawn(async (cx) => {
      const err = await this.send(sid, pressLine(id, "later", later));
      if (err) {
        this.laterShown.delete(`${sid}/${id}`);
        notify({ title: `qboard: ${id} not ${later ? "parked" : "brought back"}`, body: err, level: "error" });
      }
      cx.notify();
    });
  }

  panelEl(t, sid, panel, { follower, now }, shared) {
    const followers = () => followersOf(sid, this.members, this.leaderOf);
    const hooks = shared ? {
      claims: shared.claims,
      questions: this.ownedQuestions(sid),
      links: shared.links,
      questionsOf: (f) => (followers().includes(f) ? this.ownedQuestions(f) : []),
      linksOf: (f) => (followers().includes(f) ? this.followerLinks(f) : []),
      // own cards and pins are placed by the shared blocks => a view draws only follower cards
      questionCard: (q) => {
        const live = typeof q?.sid === "string" && q.sid !== sid && followers().includes(q.sid) ? this.question(q.sid, q.id) : null;
        if (!live) return div();
        shared.claims.add(questionClaim(q.sid, live.id));
        return this.questionEl(t, q.sid, live, { follower: true, now });
      },
      linkButton: (link) => (isUrl(link?.target) ? linkButton(t, `qb-${sid.slice(0, 8)}-vd-${idHash(link.target)}`, { target: link.target, label: typeof link.label === "string" && link.label ? link.label : link.target }, { home: home(), open: (path) => this.openPath(path) }) : div()),
      stripOpen: (f) => this.openStrips.has(f),
      toggleStrip: (f, cx) => this.toggleSet(cx, this.openStrips, f),
      linkStrip: (f) => (followers().includes(f) ? this.linkRows(t, f, this.followerLinks(f), now, true, false)[0] ?? div() : div()),
    } : {};
    return panelCard(t, sid, panel, {
      locked: (action) => panelLockHeld(this.panelLocks.get(panelLockKey(sid, action)), panel, now),
      act: (cx, action) => this.pressAction(cx, sid, action),
      now,
      open: (path) => this.openPath(path),
      focus: (s) => this.focusSession(s),
      followers: () => this.followerList(sid),
      ...hooks,
    });
  }

  followerLinks(sid) {
    return viewerLinks(this.boards.get(sid)).filter((l) => !this.hidden.has(linkKey(sid, l.target))).map((l) => ({ target: l.target, label: l.label, sid }));
  }

  question(sid, id) {
    return openQuestions(this.boards.get(sid)).find((q) => q.id === id) ?? null;
  }

  undoAuto(cx, sid, id) {
    const key = `${sid}/${id}/undo`;
    if (this.locks.has(key)) return;
    this.locks.set(key, { at: Date.now(), thread: null });
    cx.notify();
    cx.spawn(async (cx) => {
      const err = await this.send(sid, pressLine(id, "undo"));
      if (err) {
        this.locks.delete(key);
        notify({ title: `qboard: ${id} undo not sent`, body: err, level: "error" });
      }
      cx.notify();
    });
  }

  dismissAuto(cx, sid, id) {
    const key = `${sid}/${id}`;
    if (this.dismissing.has(key)) return;
    this.dismissing.add(key);
    cx.notify();
    cx.spawn(async (cx) => {
      const err = await this.send(sid, pressLine(id, "dismiss"));
      if (err) {
        this.dismissing.delete(key);
        notify({ title: `qboard: ${id} dismiss not sent`, body: err, level: "error" });
      }
      cx.notify();
    });
  }

  autosOf(sid, now) {
    return autoAnswers(this.boards.get(sid), now).filter((q) => !this.dismissing.has(`${sid}/${q.id}`));
  }

  // herdr mods write only under ~/.config/herdr-app => answers go through `qflow qboard send`.
  press(cx, sid, id, kind, value) {
    const key = `${sid}/${id}`;
    const q = this.question(sid, id);
    const now = Date.now();
    if (!q || lockHeld(this.locks.get(key), q, now)) return;
    if (kind === "later") return this.park(cx, sid, id, true);
    const input = this.inputs.get(key);
    if (kind === "text" || kind === "ask") {
      value = input?.value().trim() ?? "";
      if (!value) return;
    }
    const line = pressLine(id, kind, value);
    this.locks.set(key, newLock(q, kind, now));
    cx.notify();
    cx.spawn(async (cx) => {
      let err = "";
      try {
        const r = await exec(this.qflow, ["qboard", "send", sid, JSON.stringify(line)], { timeout: 15000 });
        if (r.code !== 0) err = (r.stderr || r.stdout).trim() || `exit ${r.code}`;
      } catch (e) {
        err = String(e?.message ?? e);
      }
      if (err) {
        this.locks.delete(key);
        notify({ title: `qboard: ${id} not sent`, body: err, level: "error" });
      } else if (typeof value === "string") {
        input?.set_value("");
      }
      cx.notify();
    });
  }

  pressAction(cx, sid, action) {
    const key = panelLockKey(sid, action);
    const panel = panelOf(this.boards.get(sid));
    const now = Date.now();
    if (!panel || panelLockHeld(this.panelLocks.get(key), panel, now)) return;
    this.panelLocks.set(key, newPanelLock(panel, now));
    cx.notify();
    cx.spawn(async (cx) => {
      const err = await this.send(sid, { action });
      if (err) {
        this.panelLocks.delete(key);
        notify({ title: `qboard: ${action} not sent`, body: err, level: "error" });
      }
      cx.notify();
    });
  }

  removeLink(cx, sid, link) {
    this.removed?.task.cancel();
    const key = linkKey(sid, link.target);
    const prev = this.restoring.get(key);
    const at = (links) => Math.max(links.findIndex((l) => l.target === link.target), 0);
    const r = { sid, link, key, index: prev?.index ?? at(this.boardLinks(sid)), view: prev?.view ?? at(viewerLinks(this.boards.get(sid))) };
    r.task = cx.timer.after(UNDO_MS, (cx) => this.endUndo(cx, r));
    this.restoring.delete(key);
    this.hidden.set(key, r);
    this.removed = r;
    cx.notify();
    cx.spawn(async (cx) => {
      const err = await this.send(sid, unlinkLine(link.target));
      if (err) this.unhide(cx, r, err);
      else cx.timer.after(UNLINK_WAIT_MS, (cx) => {
        if (this.hidden.get(key) === r && this.onBoard(sid, link.target)) this.unhide(cx, r, "the session did not drop it; restart its claude to load the current qboard mod");
        cx.notify();
      });
      cx.notify();
    });
  }

  endUndo(cx, r) {
    if (this.removed === r) this.removed = null;
    cx.notify();
  }

  undoRemoval(cx) {
    const r = this.removed;
    if (!r) return;
    r.task.cancel();
    this.removed = null;
    this.hidden.delete(r.key);
    const pending = { sid: r.sid, link: r.link, index: r.index, view: r.view };
    this.restoring.set(r.key, pending);
    cx.notify();
    const settle = (why) => {
      if (this.restoring.get(r.key) === pending) this.restoring.delete(r.key);
      if (why) notify({ title: `qboard: ${r.link.label ?? r.link.target} not restored`, body: why, level: "error" });
    };
    cx.spawn(async (cx) => {
      const err = await this.send(r.sid, relinkLine(r.link, r.index));
      if (err) settle(err);
      else cx.timer.after(UNLINK_WAIT_MS, (cx) => {
        settle(this.restoring.get(r.key) !== pending || this.onBoard(r.sid, r.link.target) ? "" : "the session did not pin it again; restart its claude to load the current qboard mod");
        cx.notify();
      });
      cx.notify();
    });
  }

  unhide(cx, r, why) {
    if (this.hidden.get(r.key) === r) this.hidden.delete(r.key);
    if (this.removed === r) {
      r.task.cancel();
      this.removed = null;
    }
    notify({ title: `qboard: ${r.link.label ?? r.link.target} not removed`, body: why, level: "error" });
  }

  boardLinks(sid) {
    return this.boards.get(sid)?.links ?? [];
  }

  onBoard(sid, target) {
    return this.boardLinks(sid).some((l) => l.target === target);
  }

  // one qflow exec at a time => inbox lines land in click order (an undo never overtakes its unlink)
  send(sid, line) {
    const done = this.sending.then(() => this.sendNow(sid, line));
    this.sending = done;
    return done;
  }

  async sendNow(sid, line) {
    try {
      const res = await exec(this.qflow, ["qboard", "send", sid, JSON.stringify(line)], { timeout: 15000 });
      return res.code === 0 ? "" : (res.stderr || res.stdout).trim() || `exit ${res.code}`;
    } catch (e) {
      return String(e?.message ?? e);
    }
  }

  openPr(cwd, n) {
    exec("gh", ["pr", "view", "--web", String(n)], { cwd, timeout: 15000 }).then((r) => {
      if (r.code !== 0) notify({ title: "qboard", body: `could not open PR #${n}: ${(r.stderr || r.stdout).trim()}`, level: "error" });
    }, (e) => notify({ title: "qboard", body: `could not open PR #${n}: ${e?.message ?? e}`, level: "error" }));
  }

  openPath(path) {
    if (!isUrl(path) && !isViewerFile(path)) return;
    exec("open", [path]).then((r) => {
      if (r.code !== 0) notify({ title: "qboard", body: `could not open ${path}`, level: "error" });
    }, () => notify({ title: "qboard", body: `could not open ${path}`, level: "error" }));
  }

  linkRows(t, sid, links, now, expanded = this.openStrips.has(sid), removable = true) {
    const shown = links.filter((l) => !this.hidden.has(linkKey(sid, l.target)));
    const removed = this.removed?.sid === sid ? this.removed.link : null;
    if (!shown.length && !removed) return [];
    return [linkStrip(t, sid, shown, {
      home: home(),
      now,
      expanded,
      removed,
      hovered: this.hoverLink,
      hover: (id, on, cx) => {
        if (on) this.hoverLink = id;
        else if (this.hoverLink === id) this.hoverLink = null;
        cx.notify();
      },
      toggle: (cx) => this.toggleSet(cx, this.openStrips, sid),
      open: (path) => this.openPath(path),
      remove: removable ? (cx, link) => this.removeLink(cx, sid, link) : undefined,
      undo: (cx) => this.undoRemoval(cx),
    })];
  }

  folded(sid, part) {
    return isFolded(shared(FOLD_KEY), sid, part);
  }

  toggleFold(cx, sid, part) {
    setShared(FOLD_KEY, toggleFold(shared(FOLD_KEY), sid, part, new Set(this.feeds.map((f) => f.sessionId))));
    cx.notify();
  }

  part(t, sid, key, label, folded, body, summary, tone) {
    return [partBar(t, `qb-${sid.slice(0, 8)}-p-${key}`, key, label, folded, (cx) => this.toggleFold(cx, sid, key), tone), ...(folded ? summary() : body())];
  }

  questionLines(t, sid, qs, ui) {
    return qs.map((q) => questionLine(t, sid, q, {
      follower: ui.follower,
      locked: lockHeld(this.locks.get(`${sid}/${q.id}`), q, ui.now),
      press: (cx, kind, value) => this.press(cx, sid, q.id, kind, value),
    }));
  }

  section(t, sid, address, branch, { follower }, claims) {
    const now = Date.now();
    const board = this.boards.get(sid);
    const pending = [...this.restoring.values()].filter((r) => r.sid === sid);
    const links = follower ? [] : withRestoring(viewerLinks(board), pending.map((r) => ({ link: r.link, index: r.view })))
      .filter((l) => !this.hidden.has(linkKey(sid, l.target)));
    const open = this.activeOf(sid, now);
    const parked = this.parkedOf(sid, now);
    const ui = { follower, now };
    const panel = panelOf(board);
    const shut = this.folded(sid, "session");
    const left = { open: unclaimed(sid, open, claims), links };
    const removedHere = !follower && this.removed?.sid === sid;
    const autos = this.autosOf(sid, now);
    const blocks = sectionBlocks(left.open, autos, left.links, removedHere, panel, parked);
    if (!blocks.length) return [];
    const feed = this.feeds.find((f) => f.sessionId === sid);
    const title = sectionTitle(this.members.get(sid)?.task, feed, home());
    const head = header(t, { key: sid, title, open: open.length, follower, folded: shut, toggle: (cx) => this.toggleFold(cx, sid, "session") },
      address ? () => run("pane.focus", { terminal: address }) : null);
    const autoRows = () => autos.flatMap((q) => KINDS.auto(this, t, sid, { q }, ui));
    const undoRow = () => (removedHere ? this.linkRows(t, sid, [], now) : []);
    const laterRow = () => (parked.length ? [this.laterEl(t, sid, parked)] : []);
    if (shut) return [head, ...undoRow(), ...this.questionLines(t, sid, left.open, ui), ...autoRows(), ...laterRow()];
    const cwd = feed?.cwd ?? null;
    const pr = prChip(this.ghCache, cwd, branch);
    const done = this.dones.get(sid) ?? "";
    const metaPart = branch || pr || done ? [meta(t, sid.slice(0, 8), { branch, pr, done, openPr: () => this.openPr(cwd, pr.n) })] : [];
    const BODY = {
      questions: (p) => this.part(t, sid, "questions", `questions  ${left.open.length}`, this.folded(sid, "questions"),
        () => p.blocks.flatMap((b) => KINDS[b.kind](this, t, sid, b, ui)),
        () => [...this.questionLines(t, sid, left.open, ui), ...autoRows(), ...laterRow()], left.open.length ? t.blocked : null),
      links: () => this.part(t, sid, "links", `links  ${left.links.length}`, this.folded(sid, "links"),
        () => this.linkRows(t, sid, left.links, now),
        () => [foldedLine(t, plural(left.links.length, "link")), ...undoRow()]),
      panel: () => {
        const panelEl = this.folded(sid, "panel") ? null : this.panelEl(t, sid, panel, ui, follower ? null : { claims, links });
        return this.part(t, sid, "panel", panelLabel(t, sid, panel, Boolean(panelEl) && spinSpot(panel) === "title"), !panelEl,
          () => [panelEl],
          () => []);
      },
    };
    return [head, ...metaPart, ...foldParts(blocks).flatMap((p) => BODY[p.key](p))];
  }

  render(_cx) {
    const t = theme();
    const joined = this.joined();
    this.scope = focusScope(focused(), joined, this.scope, agents());
    const sid = this.scope?.sid;
    const addressOf = (s) => [...joined].find(([, f]) => f.sessionId === s)?.[0] ?? null;
    const paneOf = new Map(panes().map((p) => [p.pane, p]));
    const agentPane = new Map(agents().map((a) => [a.address, a.pane]));
    const branchOf = (address) => paneOf.get(agentPane.get(address))?.branch ?? null;
    const claims = newClaims();
    this.fullDrawn = false;
    const rows = sid ? [
      ...this.section(t, sid, this.scope.address, branchOf(this.scope.address), { follower: false }, claims),
      ...followersOf(sid, this.members, this.leaderOf).flatMap((f) => {
        const address = addressOf(f);
        return this.section(t, f, address, branchOf(address), { follower: true }, claims);
      }),
    ] : [];
    const empty = !this.scope ? "Click a Claude terminal to see its questions."
      : this.scope.plain ? "plain terminal, no agent detected"
      : this.scope.unjoined ? "No qboard for this agent."
      : rows.length === 0 ? "No open questions." : null;
    return v_flex().id("qb-root").size_full().min_h(0)
      .child(v_flex().id("qb-list").flex_1().min_h(0).px(8).pb(8).overflow_y_scrollbar()
        .when(empty !== null, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(empty ?? "")))
        .when(empty === null, (el) => el.children(rows)));
  }
}
