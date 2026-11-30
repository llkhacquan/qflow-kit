import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, terminals, panes, spaces, run, notify, theme, home, checking, readTextFile, watchFolder, exec, focused, fonts, layout, nextCommand, setAgentOrder, setShared, shared, props, openOverlay, closeOverlay, window } from "herdr";
import { readdir } from "fs/promises";
import { feedStore } from "./feeds.js";
import { MONO, SweepView, card, foldPill, pill, sleepPill, spine, tabStack, terminalPill } from "./card.js";
import { footer } from "./footer.js";
import { canCompact, contextInfo, COLLAPSED_KEY, FOLDED_KEY, SLEEP_OPEN_KEY, ageShort, foldAll, isSleepOpen, followerName, sleepSplit, foldSplit, isFolded, attnQueue, attnState, nextAttn, SWEEP_TICK_MS, PREV_AGENT_KEY, arrange, cardKey, groupMembers, tabStacks, focusTerminal, freshKeys, hasNode, isCollapsed, isHerdrBoard, joinFeeds, menuItems, navKey, firstOpen, openIds, parkedCount, settleFocus, stepHistory, swipeStep, parseSnapshot, parseDu, parsePs, findWorktreeRoot, sessionMeta, sessionPids, sessionUsage, diskTargets, groupRam, rollup, setCollapsed, shellSessions, shellWaiting, sleepersByTerminal, stepCursor, withTerminals } from "./format.js";

const GIT_EVERY_MS = 15000;
const ICON_FONT = "Symbols Nerd Font Mono";
const SNAPSHOT_EVERY_MS = 5000;
// EDR scans every exec (~230-460 ms): one ps per 30 s, one du per 10 min, only for worktrees an agent worked in since the last one
// (~3 s CPU with EDR for 30 worktrees).
const USAGE_EVERY_MS = 30000;
const DISK_EVERY_MS = 600000;
const DISK_FIRST_MS = 20000;
const PENDING_FOCUS_MS = 1000;
const MENU_W = 210;
const MENU_ROW_H = 28;
const COMPACT_HOVER_MS = 1000;
const DETAIL_OPEN_MS = 1000;
const DETAIL_CLOSE_MS = 500;

// the session's qboard mod reads this inbox line and runs /wt here through $.command.run
async function sendCompact({ sid, name }) {
  try {
    const r = await exec(`${home()}/.local/bin/qflow`, ["qboard", "send", sid, JSON.stringify({ handoff: true })], { timeout: 5000 });
    if (r.code === 0) return notify({ title: `sent /wt here to ${name}`, level: "success", timeout: 3000 });
    notify({ title: `/wt here not sent to ${name}`, body: r.stderr.trim() || `exit ${r.code}`, level: "error" });
  } catch (e) {
    notify({ title: `/wt here not sent to ${name}`, body: String(e), level: "error" });
  }
}

export default class QSidebar extends View {
  init(_props, cx) {
    if (props()?.menu) return;
    this.feeds = [];
    this.feedsLoaded = false;
    this.seenOpen = new Set();
    this.openPrimed = false;
    this.snap = null;
    this.ahead = new Map();
    this.since = new Map();
    this.pids = new Map();
    this.meta = new Map();
    this.firstOpen = new Map();
    this.usage = new Map();
    this.roots = new Map();
    this.disk = new Map();
    this.worked = new Set();
    this.sweeps = new Map();
    this.live = new Set();
    this.leaders = new Map();
    this.groups = [];
    this.followers = new Map();
    this.open = new Map();
    this.parked = new Map();
    this.shells = new Set();
    this.herdrBoards = new Set();
    this.sleepRecords = [];
    this.sleepGen = 0;
    this.rolesGen = 0;
    this.openGen = 0;
    this.shellsGen = 0;
    this.order = [];
    this.attn = [];
    this.attnLast = null;
    this.history = { stack: [], at: -1 };
    this.targets = new Map();
    this.foldedInto = new Map();
    this.cursor = null;
    this.hoverCard = null;
    this.meterArm = null;
    this.meterGen = 0;
    this.compactShown = null;
    this.compactSent = null;
    this.detail = null;
    this.detailRow = null;
    this.detailIn = false;
    this.detailGen = 0;
    this.handle = cx.focus_handle();
    this.stateDir = `${home()}/.local/state/tmux-sidebar`;
    this.roleDir = `${home()}/.local/state/qrole`;
    this.boardDir = `${home()}/.local/state/qboard`;
    this.sleepDir = `${home()}/.local/state/qflow/sleep`;
    this.registryDir = `${home()}/.claude/sessions`;
    this.feedStore = feedStore(`${this.stateDir}/session`, { readdir, readText: readTextFile });
    const all = fonts();
    this.iconFont = all.includes(ICON_FONT) ? ICON_FONT : all.find((f) => /Nerd Font Mono$/.test(f)) ?? null;
    cx.timer.every(30000, (cx) => cx.notify());
    if (checking()) return;
    cx.timer.every(SWEEP_TICK_MS, (cx) => {
      if (!window()?.visible) return;
      for (const { entity } of this.sweeps.values()) cx.notify(entity);
    });
    this.watch(cx, `${this.stateDir}/session`, async (paths) => {
      await this.loadFeeds(paths);
      await this.loadRoles();
      await this.loadOpen();
    });
    this.watch(cx, this.roleDir, () => this.loadRoles());
    this.watch(cx, this.registryDir, () => this.loadShells());
    this.watch(cx, this.boardDir, () => this.loadOpen());
    this.watch(cx, this.sleepDir, async () => {
      await this.loadSleep();
      await this.loadRoles();
      await this.loadOpen();
    });
    cx.timer.every(GIT_EVERY_MS, (cx) => this.refreshAhead(cx));
    cx.timer.every(SNAPSHOT_EVERY_MS, (cx) => this.refreshSnapshot(cx));
    cx.timer.every(USAGE_EVERY_MS, (cx) => this.refreshUsage(cx));
    cx.timer.every(DISK_EVERY_MS, (cx) => this.refreshDisk(cx));
    this.refreshSnapshot(cx);
    this.refreshAhead(cx);
    this.refreshUsage(cx);
    cx.spawn(async (cx) => {
      await cx.sleep(DISK_FIRST_MS);
      this.refreshDisk(cx);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        this.command(await nextCommand());
        cx.notify();
      }
    });
  }

  // "focus" comes from pane.go landing here; "up"/"down" from the prefix popup; "back"/"forward" from keys.json; "attn", "fold-all"/"unfold-all" also from the palette.
  command(c) {
    if (c.startsWith("show-")) return this.showPanel(c.slice(5));
    if (c === "back" || c === "forward") return this.stepHistory(c === "back" ? -1 : 1);
    if (c === "attn") return this.jumpAttn();
    if (c === "fold-all" || c === "unfold-all") return setShared(FOLDED_KEY, foldAll(shared(FOLDED_KEY), this.groups, c === "fold-all"));
    const delta = { up: -1, down: 1 }[c];
    if (c !== "focus" && !delta) return;
    if (!this.handle.is_focused()) this.cursor = this.focusedCard ?? this.curFocus ?? null;
    this.cursor = this.foldedInto.get(this.cursor) ?? this.cursor;
    if (delta) this.cursor = stepCursor(this.order, this.cursor, delta);
    else if (!this.order.includes(this.cursor)) this.cursor = this.order[0] ?? null;
    this.handle.focus();
  }

  jumpAttn() {
    this.attnLast = nextAttn(this.attn, this.focusedCard ?? this.curFocus, this.attnLast);
    if (this.attnLast) run("pane.focus", { terminal: this.attnLast.address });
    else notify({ title: "No agent needs you", level: "info", timeout: 2000 });
  }

  key(e) {
    const k = navKey(e);
    if (k === "up" || k === "down") this.cursor = stepCursor(this.order, this.cursor, k === "up" ? -1 : 1);
    else if (k === "pick" && this.cursor) run("pane.focus", { terminal: this.cursor });
    else if (k === "leave" && (this.focusedCard ?? this.curFocus)) run("pane.focus", { terminal: this.focusedCard ?? this.curFocus });
    else if (k === "fold" && this.targets.has(this.cursor)) this.flip(this.targets.get(this.cursor));
  }

  hover(address, on, cx) {
    this.detailHover(address, on, cx);
    const next = on ? address : this.hoverCard === address ? null : this.hoverCard;
    if (next === this.hoverCard) return;
    this.hoverCard = next;
    cx.notify();
  }

  detailHover(address, on, cx) {
    if (on) {
      this.detailRow = address;
      if (this.detail && this.detail !== address) {
        this.detail = null;
        this.detailIn = false;
      }
      this.armDetail(address, cx);
      return;
    }
    if (this.detailRow !== address) return;
    this.detailRow = null;
    this.closeDetail(cx);
  }

  armDetail(address, cx) {
    const gen = ++this.detailGen;
    if (this.detail === address) return;
    cx.timer.after(DETAIL_OPEN_MS, (cx) => {
      if (gen !== this.detailGen || this.detailRow !== address || this.meterArm === address || this.compactShown === address) return;
      this.detail = address;
      cx.notify();
    });
  }

  detailCardHover(on, cx) {
    this.detailIn = on;
    if (!on) this.closeDetail(cx);
    else ++this.detailGen;
  }

  closeDetail(cx) {
    const gen = ++this.detailGen;
    cx.timer.after(DETAIL_CLOSE_MS, (cx) => {
      if (gen !== this.detailGen || !this.detail || this.detailIn || this.detailRow === this.detail) return;
      this.detail = null;
      cx.notify();
    });
  }

  meterHover(address, on, cx) {
    const gen = ++this.meterGen;
    if (!on) {
      if (this.meterArm === address) this.meterArm = null;
      if (this.detailRow === address) this.armDetail(address, cx);
      if (this.compactShown !== address) return;
      this.compactShown = null;
      this.compactSent = null;
      cx.notify();
      return;
    }
    this.meterArm = address;
    if (this.detail === address) {
      this.detail = null;
      this.detailIn = false;
      cx.notify();
    }
    cx.timer.after(COMPACT_HOVER_MS, (cx) => {
      if (gen !== this.meterGen || this.meterArm !== address) return;
      this.compactShown = address;
      cx.notify();
    });
  }

  compact(address, target, cx) {
    this.compactSent = address;
    cx.notify();
    sendCompact(target.compact);
  }

  flip(target) {
    this.hoverCard = null;
    const map = shared(COLLAPSED_KEY);
    setShared(COLLAPSED_KEY, setCollapsed(map, [target.key], !isCollapsed(map, target.key, target.follower)));
  }

  click(e, address, target) {
    if (e.click_count === 2 && target) this.flip(target);
    else run("pane.focus", { terminal: address });
  }

  // the menu reopens this mod as a popup => init and render branch on props().menu.
  openMenu(e, target) {
    const n = menuItems(shared(COLLAPSED_KEY), target, shared(FOLDED_KEY)).length;
    openOverlay({ mod: "qsidebar", kind: "popup", at: e.position, width: MENU_W, height: 10 + n * MENU_ROW_H, props: { menu: target } });
  }

  renderMenu() {
    const t = theme();
    const { menu, overlay } = props();
    return v_flex().id("qs-menu").size_full().p(4).font_family(MONO).text_size(12.5).text_color(t.foreground)
      .children(menuItems(shared(COLLAPSED_KEY), menu, shared(FOLDED_KEY)).map((item, i) =>
        div().id(`qs-menu-${i}`).h(MENU_ROW_H).px(10).flex().items_center().rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click(() => {
            if (item.compact) {
              sendCompact(item.compact);
              return closeOverlay(overlay);
            }
            closeOverlay(overlay);
            const store = item.store ?? COLLAPSED_KEY;
            setShared(store, setCollapsed(shared(store), item.keys, item.value));
          })
          .when(item.check !== undefined, (el) => el.child(div().w(16).flex_none().text_color(t.ansi2).child(item.check ? "✓" : "")))
          .child(item.label)));
  }

  // watchFolder rejects when the folder is missing or the watch slots are full: poll then.
  // the next watch starts before the reload => a change during the reload is not lost
  watch(cx, dir, reload) {
    cx.spawn(async (cx) => {
      let paths = [];
      for (;;) {
        const next = watchFolder(dir).then((p) => p, () => null);
        await reload(paths);
        cx.notify();
        paths = await next;
        if (paths === null) {
          cx.timer.every(5000, (cx) => cx.spawn(async (cx) => {
            await reload([]);
            cx.notify();
          }));
          return;
        }
      }
    });
  }

  sids() {
    return [...this.feeds.filter((f) => f.status !== "ended").map((f) => f.sessionId), ...this.sleepRecords.map((r) => r.sid)];
  }

  async loadShells() {
    const gen = ++this.shellsGen;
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
    if (gen !== this.shellsGen) return;
    this.shells = shellSessions(texts);
    this.pids = sessionPids(texts);
    this.meta = sessionMeta(texts);
  }

  async loadSleep() {
    const gen = ++this.sleepGen;
    let names = [];
    try {
      names = await readdir(this.sleepDir);
    } catch {
      names = [];
    }
    const records = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const r = await this.readJSON(`${this.sleepDir}/${name}`);
      if (r?.sid) records.push(r);
    }
    if (gen !== this.sleepGen) return;
    this.sleepRecords = records;
  }

  async readJSON(path) {
    try {
      return JSON.parse((await readTextFile(path)) ?? "");
    } catch {
      return null;
    }
  }

  // Member files are read for shown sessions only: the folder keeps one per session ever run.
  // two watchers call each loader => a run overtaken by a later one drops its result.
  async loadRoles() {
    const gen = ++this.rolesGen;
    const leaders = new Map();
    let names = [];
    try {
      names = await readdir(`${this.roleDir}/groups`);
    } catch {
      names = [];
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const g = await this.readJSON(`${this.roleDir}/groups/${name}`);
      if (g?.leader_sid) leaders.set(g.leader_sid, name.slice(0, -".json".length));
    }
    const followers = new Map();
    for (const sid of this.sids()) {
      const m = await this.readJSON(`${this.roleDir}/members/${sid}.json`);
      if (m?.role === "follower" && m.group) followers.set(sid, { group: m.group, task: m.task ?? "" });
    }
    if (gen !== this.rolesGen) return;
    this.leaders = leaders;
    this.followers = followers;
  }

  // qboard's panel copy starts only once shown => the always-shown sidebar opens it for a new question.
  async loadOpen() {
    const gen = ++this.openGen;
    const open = new Map();
    const first = new Map();
    const parked = new Map();
    const herdr = new Set();
    for (const sid of this.sids()) {
      const text = await readTextFile(`${this.boardDir}/${sid}.json`);
      const ids = openIds(text);
      if (ids.length) {
        open.set(sid, ids);
        first.set(sid, firstOpen(text));
      }
      const n = parkedCount(text);
      if (n) parked.set(sid, n);
      if (isHerdrBoard(text)) herdr.add(sid);
    }
    if (gen !== this.openGen) return;
    this.open = open;
    this.firstOpen = first;
    this.parked = parked;
    this.herdrBoards = herdr;
    if (!this.feedsLoaded) return;
    const fresh = freshKeys(open, this.seenOpen);
    if (this.openPrimed && fresh.length) {
      const live = new Set([...this.joined().values()].map((f) => f.sessionId));
      if (fresh.some((k) => live.has(k.sid) && herdr.has(k.sid))) this.showBoard();
    }
    this.openPrimed = true;
  }

  joined() {
    const paneOf = new Map(panes().map((p) => [p.pane, p]));
    return joinFeeds(agents(), this.feeds, (a) => paneOf.get(a.pane)?.cwd ?? null);
  }

  showBoard() {
    this.showPanel("qboard");
  }

  showPanel(child) {
    if (!hasNode(layout(), child)) return;
    run("layout.select", { stack: "panel-body", child });
    run("layout.show", { id: "panel" });
  }

  async loadFeeds(paths) {
    await this.feedStore.update(paths);
    this.feeds = this.feedStore.list();
    this.feedsLoaded = true;
  }

  refreshSnapshot(cx) {
    cx.spawn(async (cx) => {
      this.snap = parseSnapshot(await readTextFile(`${this.stateDir}/snapshot.json`), Date.now());
      cx.notify();
    });
  }

  refreshAhead(cx) {
    const cwds = new Set(panes().filter((p) => p.status && p.cwd && p.branch).map((p) => p.cwd));
    cx.spawn(async (cx) => {
      const ahead = new Map();
      for (const cwd of cwds) {
        try {
          const r = await exec("git", ["rev-list", "--count", "@{upstream}..HEAD"], { cwd, timeout: 5000 });
          if (r.code === 0) ahead.set(cwd, Number(r.stdout.trim()) || 0);
        } catch {
          continue;
        }
      }
      this.ahead = ahead;
      cx.notify();
    });
  }

  refreshUsage(cx) {
    cx.spawn(async (cx) => {
      let procs;
      try {
        const r = await exec("/bin/ps", ["-axo", "pid=,ppid=,rss=,%cpu=,comm="], { timeout: 5000 });
        if (r.code !== 0) return;
        procs = parsePs(r.stdout);
      } catch {
        return;
      }
      this.usage = sessionUsage(procs, this.pids);
      const cwdOf = new Map(panes().map((p) => [p.pane, p.cwd]));
      for (const a of agents()) if (a.status === "working" && cwdOf.get(a.pane)) this.worked.add(cwdOf.get(a.pane));
      cx.notify();
    });
  }

  async worktreeRoot(cwd) {
    if (!this.roots.has(cwd)) this.roots.set(cwd, await findWorktreeRoot(cwd, { readText: readTextFile, readdir }));
    return this.roots.get(cwd);
  }

  // -P: a symlink counts as itself, never its target; /usr/bin => BSD du whatever PATH says.
  // one du for all roots counts a hard-linked file once (pnpm store) => the later worktree reads smaller.
  refreshDisk(cx) {
    const cwds = new Set(panes().filter((p) => p.status && p.cwd).map((p) => p.cwd));
    const worked = this.worked;
    this.worked = new Set();
    cx.spawn(async (cx) => {
      const rootOf = new Map();
      for (const cwd of cwds) rootOf.set(cwd, await this.worktreeRoot(cwd));
      const roots = diskTargets(rootOf, this.disk, worked);
      if (!roots.length) return;
      try {
        const r = await exec("/usr/bin/du", ["-skP", ...roots], { timeout: 120000 });
        this.disk = new Map([...this.disk, ...parseDu(r.stdout)]);
      } catch {
        for (const cwd of worked) this.worked.add(cwd);
        return;
      }
      cx.notify();
    });
  }

  // When each agent last changed state; done and idle count as one (looking turns done into idle).
  sinceOf(a, now) {
    const s = a.status === "done" ? "idle" : a.status;
    const cur = this.since.get(a.address);
    if (cur?.s === s) return cur.at;
    this.since.set(a.address, { s, at: cur ? now : 0 });
    return cur ? now : 0;
  }

  // the prefix popup lives one key press => the always-shown sidebar keeps the focus history.
  trackFocus(cur) {
    if (!cur) return;
    if (cur !== this.curFocus) {
      if (this.curFocus) setShared(PREV_AGENT_KEY, this.curFocus);
      this.curFocus = cur;
    }
    ({ history: this.history, pending: this.pending } = settleFocus(this.history, this.pending, cur, Date.now()));
  }

  stepHistory(delta) {
    const live = new Set([...terminals(), ...agents()].map((t) => t.address));
    const next = stepHistory(this.history, delta, live);
    if (!next) return;
    this.history = next;
    this.pending = { terminal: next.stack[next.at], until: Date.now() + PENDING_FOCUS_MS };
    run("pane.focus", { terminal: this.pending.terminal });
  }

  sweepOf(address, props, cx, live) {
    live.add(address);
    const key = JSON.stringify(props);
    const cur = this.sweeps.get(address);
    if (cur?.key === key) return cur.entity;
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      const now = this.sweeps.get(address);
      if (now) {
        now.entity.set_props(props);
        now.key = key;
        return;
      }
      this.sweeps.set(address, { entity: cx.new(SweepView, props), key });
      cx.notify();
    });
    return cur?.entity ?? null;
  }

  dropSweeps(live, cx) {
    const gone = [...this.sweeps.keys()].filter((address) => !live.has(address));
    if (!gone.length) return;
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      for (const address of gone) {
        if (this.live.has(address)) continue;
        this.sweeps.get(address)?.entity.release();
        this.sweeps.delete(address);
      }
    });
  }

  render(cx) {
    if (props()?.menu) return this.renderMenu();
    const live = new Set();
    const t = theme();
    const now = Date.now();
    const raw = agents();
    const cur = focusTerminal(focused());
    this.trackFocus(cur);
    const paneList = panes();
    const paneOf = new Map(paneList.map((p) => [p.pane, p]));
    const cwdOf = (a) => paneOf.get(a.pane)?.cwd ?? null;
    const joined = joinFeeds(raw, this.feeds, cwdOf);
    const list = shellWaiting(raw, joined, this.shells);
    const shown = withTerminals(list, paneList, spaces());
    this.focusedCard = shown.find((a) => a.focused)?.address ?? null;

    const sleeping = sleepersByTerminal(list, this.sleepRecords);
    const sidOf = (a) => joined.get(a.address)?.sessionId ?? sleeping.get(a.address)?.sid ?? null;
    const members = groupMembers(shown, sidOf, this.leaders, this.followers);
    const paneAt = new Map(paneList.map((p, i) => [p.pane, i]));
    const { list: anchored, mates } = tabStacks(shown, (a) => members.get(a), (a) => paneAt.get(a.pane) ?? Infinity);
    const blocks = arrange(anchored, sidOf, this.leaders, this.followers);
    this.groups = blocks.filter((b) => b.kind === "group").map((b) => b.group);
    const withMates = (a) => [a, ...(mates.get(a.address)?.agents ?? [])];
    const cards = blocks.flatMap((b) => (b.kind === "group" ? [b.leader, ...b.followers.map((f) => f.agent)] : b.members)).flatMap(withMates);
    if (this.hoverCard && !cards.some((a) => a.address === this.hoverCard)) this.hoverCard = null;
    setAgentOrder(cards.filter((a) => !a.plain).map((a) => a.address));
    this.attn = attnQueue(cards.filter((a) => !a.plain).map((a) => ({
      address: a.address,
      state: attnState(a.status, joined.get(a.address), sleeping.get(a.address), this.open.get(sidOf(a))?.length ?? 0),
      seq: a.seq,
    })));
    const cursor = this.handle.is_focused() ? this.cursor : null;
    const folds = shared(COLLAPSED_KEY);
    this.targets = new Map();
    const compactOf = (a) => {
      const sid = sidOf(a);
      if (!canCompact(a.status, sleeping.get(a.address), sid)) return null;
      const cwd = paneOf.get(a.pane)?.cwd ?? joined.get(a.address)?.cwd ?? "";
      return { sid, name: this.followers.get(sid)?.task || this.leaders.get(sid) || cwd.split("/").filter(Boolean).at(-1) || a.address };
    };
    const targetOf = (a, follower, followers, group) => {
      const target = { key: cardKey(a, joined.get(a.address)), follower, compact: compactOf(a), ...(followers?.length ? { followers, group } : {}) };
      this.targets.set(a.address, target);
      return target;
    };
    const metered = new Set();
    const infoOf = (a, target) => {
      const pane = paneOf.get(a.pane);
      const feed = joined.get(a.address) ?? null;
      const meterOn = Boolean(target.compact) && (contextInfo(feed?.context)?.tier ?? "green") !== "green";
      if (meterOn) metered.add(a.address);
      const sleep = sleeping.get(a.address) ?? null;
      const cwd = pane?.cwd ?? feed?.cwd ?? null;
      return {
        feed,
        cwd,
        branch: pane?.branch ?? null,
        ahead: this.ahead.get(cwd) ?? 0,
        since: sleep ? sleep.since * 1000 : this.sinceOf(a, now),
        now,
        home: home(),
        iconFont: this.iconFont,
        open: this.open.get(sidOf(a))?.length ?? 0,
        firstOpen: this.firstOpen.get(sidOf(a)) ?? "",
        meta: this.meta.get(sidOf(a)) ?? null,
        parked: this.parked.get(sidOf(a)) ?? 0,
        showBoard: this.herdrBoards.has(sidOf(a)) ? () => this.showBoard() : null,
        lead: null,
        cursor: a.address === cursor,
        hovered: a.address === this.hoverCard,
        onHover: (on, cx) => this.hover(a.address, on, cx),
        detail: a.address === this.detail ? { hover: (on, cx) => this.detailCardHover(on, cx) } : null,
        compact: target.compact ? {
          shown: meterOn && this.compactShown === a.address,
          sent: this.compactSent === a.address,
          hover: (on, cx) => this.meterHover(a.address, on, cx),
          click: (cx) => this.compact(a.address, target, cx),
        } : null,
        collapsed: isCollapsed(folds, target.key, target.follower),
        sweep: (props) => this.sweepOf(a.address, props, cx, live),
        click: (e) => this.click(e, a.address, target),
        menu: (e) => this.openMenu(e, target),
        panes: mates.get(a.address)?.panes ?? [],
        focusPane: (address) => run("pane.focus", { terminal: address }),
        sleep,
        usage: this.usage.get(sidOf(a)) ?? null,
        diskKib: this.disk.get(this.roots.get(cwd)) ?? null,
      };
    };
    const folder = (info) => info.cwd?.split("/").filter(Boolean).at(-1) ?? "";
    const solo = (a, info) => (info.collapsed
      ? h_flex().mt(8).child(pill(t, a, info.feed, { ...info, name: info.lead?.group ?? folder(info) }))
      : card(t, a, info.feed, info));
    const stacked = (a, el, onSpine) => {
      const m = mates.get(a.address)?.agents ?? [];
      return m.length ? tabStack(t, el, m.map((x) => solo(x, infoOf(x, targetOf(x, false)))), onSpine) : el;
    };
    const plain = (a) => {
      const pane = paneOf.get(a.pane);
      return h_flex().mt(8).child(terminalPill(t, a, {
        name: pane?.cwd?.split("/").filter(Boolean).at(-1) ?? "",
        branch: pane?.branch ?? null,
        iconFont: this.iconFont,
        cursor: a.address === cursor,
        hovered: a.address === this.hoverCard,
        onHover: (on, cx) => this.hover(a.address, on, cx),
        click: (e) => this.click(e, a.address, null),
      }));
    };
    const stateOf = (a, info) => info.sleep ? "hibernating" : (a.status === "idle" || a.status === "done") && info.feed?.status === "waiting" ? "waiting" : a.status;

    const foldedInto = new Map();
    const rows = blocks.flatMap((b) => {
      if (b.kind === "space") {
        return [
          div().px(4).pt(12).text_size(11).font_medium().text_color(t.dim).truncate().child(b.name || b.space),
          ...b.members.map((a) => (a.plain ? plain(a) : stacked(a, solo(a, infoOf(a, targetOf(a, false)))))),
        ];
      }
      const fs = b.followers.map((f) => ({ ...f, info: infoOf(f.agent, targetOf(f.agent, true)) }));
      const leadTarget = targetOf(b.leader, false, fs.map((f) => this.targets.get(f.agent.address).key), b.group);
      const info = infoOf(b.leader, leadTarget);
      info.lead = {
        group: b.group,
        ram: groupRam([b.leader, ...b.followers.map((f) => f.agent)].flatMap(withMates).map((a) => this.usage.get(sidOf(a)))),
        rollup: fs.length || info.open ? rollup(fs.map((f) => stateOf(f.agent, f.info)), info.open) : null,
        fold: fs.length ? { folded: isFolded(shared(FOLDED_KEY), b.group), click: () => setShared(FOLDED_KEY, setCollapsed(shared(FOLDED_KEY), [b.group], !isFolded(shared(FOLDED_KEY), b.group))) } : null,
      };
      const member = (f) => (f.info.collapsed
        ? { el: stacked(f.agent, pill(t, f.agent, f.info.feed, { ...f.info, name: followerName(f) }), true), stack: mates.get(f.agent.address)?.agents.length > 0 }
        : { el: stacked(f.agent, card(t, f.agent, f.info.feed, { ...f.info, onSpine: true }), true), full: true, stack: mates.get(f.agent.address)?.agents.length > 0 });
      const lead = stacked(b.leader, solo(b.leader, info));
      const mateAsks = (f) => (mates.get(f.agent.address)?.agents ?? []).some((m) => m.status === "blocked");
      const states = fs.map((f) => ({ ...f, state: mateAsks(f) ? "blocked" : stateOf(f.agent, f.info), open: f.info.open }));
      if (!fs.length || !isFolded(shared(FOLDED_KEY), b.group)) {
        const { awake, asleep } = sleepSplit(states);
        if (!asleep.length) return [div().pt(6), lead, spine(t, fs.map(member))];
        const open = isSleepOpen(shared(SLEEP_OPEN_KEY), b.group);
        if (!open) for (const f of asleep) for (const a of withMates(f.agent)) foldedInto.set(a.address, b.leader.address);
        const stamps = asleep.map((f) => f.info.since).filter(Number.isFinite);
        const row = { el: sleepPill(t, b.group, asleep.map(followerName), stamps.length ? ageShort(now - Math.max(...stamps)) : "", open, {
          click: () => setShared(SLEEP_OPEN_KEY, setCollapsed(shared(SLEEP_OPEN_KEY), [b.group], !open)),
        }, open ? asleep.map((f) => member(f).el) : []), stack: open };
        return [div().pt(6), lead, spine(t, [...awake.map(member), row])];
      }
      const split = foldSplit(states);
      const shown = new Set(split.out.map((f) => f.agent.address));
      for (const f of fs) {
        if (shown.has(f.agent.address)) continue;
        for (const a of withMates(f.agent)) foldedInto.set(a.address, b.leader.address);
      }
      const summary = split.n ? [{ el: foldPill(t, b.group, split.n, split.counts, {
        iconFont: this.iconFont,
        click: () => setShared(FOLDED_KEY, setCollapsed(shared(FOLDED_KEY), [b.group], false)),
        menu: (e) => this.openMenu(e, leadTarget),
      }) }] : [];
      return [div().pt(6), lead, spine(t, [...summary, ...split.out.map(member)])];
    });
    for (const [anchor, m] of mates) for (const x of m.panes) foldedInto.set(x.address, foldedInto.get(anchor) ?? anchor);

    if (this.detail && !cards.some((a) => a.address === this.detail)) this.detail = null;
    if (!metered.has(this.meterArm)) this.meterArm = null;
    if (!metered.has(this.compactShown)) {
      this.compactShown = null;
      this.compactSent = null;
    }
    this.order = cards.map((a) => a.address).filter((address) => !foldedInto.has(address));
    this.foldedInto = foldedInto;
    if (foldedInto.has(this.cursor)) {
      this.cursor = foldedInto.get(this.cursor);
      cx.notify();
    }
    this.live = live;
    this.dropSweeps(live, cx);
    return v_flex()
      .size_full()
      .track_focus(this.handle)
      .key_context("QSidebar")
      .on_key_down((e, cx) => {
        this.key(e);
        cx.notify();
      })
      .on_window_mouse_up("back", () => this.stepHistory(-1))
      .on_window_mouse_up("forward", () => this.stepHistory(1))
      .on_scroll_wheel((e) => {
        const { acc, delta } = swipeStep(this.swipe, e, Date.now());
        this.swipe = acc;
        if (delta) this.stepHistory(delta);
      })
      .min_h(0)
      .border_t(1)
      .border_color(t.border)
      .child(
        v_flex().id("qs-list").flex_1().min_h(0).px(8).pb(8).overflow_y_scrollbar()
          .when(shown.length === 0, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child("No agents yet. Cards show up when an agent reports its status.")))
          .children(rows),
      )
      .when(Boolean(this.snap), (el) => el.child(footer(t, this.snap, list.filter((a) => a.status === "working").length, list.length)));
  }
}
