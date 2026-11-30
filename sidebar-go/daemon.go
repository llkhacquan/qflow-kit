package main

import (
	"bytes"
	"encoding/json"
	"maps"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"time"

	"qflow/internal/sidebarstate"
)

// The `qflow serve` daemon: ONE engine (loadTree + tmux control conn +
// git watcher + usage scan) feeding many thin `qflow display` clients over
// the UDS stream at sidebarstate.DaemonSocketPath(). Replaces the
// leader-election multi-process model — the daemon is the permanent leader and
// pushes canonical state instead of every client reading the shared-state file.
// See plans/.../architecture-daemon-thin-clients.md.

// snapshotDebounce coalesces a burst of state changes (loadTree completion +
// a control notification + an intent landing within milliseconds) into a
// single client push.
const snapshotDebounce = 50 * time.Millisecond

type daemon struct {
	mu            sync.Mutex
	seenFollowers map[string]string // pane => group; reloadTree goroutine only
	clients       map[*daemonClient]struct{}
	dirty         chan struct{} // any state change → (debounced) broadcast
	reload        chan struct{} // request an immediate loadTree
	// broadcaster goroutine only
	snapFile snapshotFile
}

// daemonClient is one connected display. The writer goroutine drains send;
// the hub enqueues pre-marshaled snapshot frames (drop-oldest when the client
// is slow so one stuck display never stalls the others or the hub).
type daemonClient struct {
	send     chan []byte
	done     chan struct{}
	doneOnce sync.Once
}

func (c *daemonClient) close() { c.doneOnce.Do(func() { close(c.done) }) }

func newDaemon() *daemon {
	return &daemon{
		clients: make(map[*daemonClient]struct{}),
		dirty:   make(chan struct{}, 1),
		reload:  make(chan struct{}, 1),
	}
}

// cmdServe is the `serve` subcommand entrypoint. flock elects a single daemon:
// a loser (another daemon already running) exits 0 silently so the lazy-start
// path is a safe no-op race.
func cmdServe() {
	lf, ok := acquireDaemonLock()
	if !ok {
		return
	}
	defer lf.Close()
	appendHomebrewPath()

	if p, err := os.Executable(); err == nil {
		// installed as sidebar-go -> qflow: watch the target, installs rename over it
		if real, err := filepath.EvalSymlinks(p); err == nil {
			p = real
		}
		binaryPath = p // upgrade watcher (§7) re-execs into this on `make install`
	}

	// The daemon is spawned in-session (NOT via setsid — Elastic EDR SIGKILLs
	// adhoc-signed binaries that setsid into a new session; verified). Ignoring
	// SIGHUP is what then lets it outlive the launching display pane closing: a
	// pane teardown SIGHUPs its session, and we must not die with it. SIG_IGN
	// also survives the upgrade syscall.Exec, so the re-execed image stays
	// hangup-proof too.
	signal.Ignore(syscall.SIGHUP)

	cleanupStateDir()
	startLogReopener(30 * time.Second)
	enableDebugLog()
	installPprofSignal()

	sock := sidebarstate.DaemonSocketPath()
	_ = os.MkdirAll(sidebarstate.Dir(), 0o755)
	// Stale socket from a crash with no listener would refuse Accept.
	_ = os.Remove(sock)
	ln, err := net.Listen("unix", sock)
	if err != nil {
		debugLog("serve: listen %s: %v", sock, err)
		os.Exit(1)
	}
	defer ln.Close()
	defer os.Remove(sock)

	d := newDaemon()
	d.start()
	d.acceptLoop(ln)
}

// appendHomebrewPath adds the Homebrew bin dirs to PATH when missing. A daemon
// spawned by the desktop app gets the app's minimal PATH, and cachedLookPath
// caches a miss forever: tmux, git and gh would be lost for every host.
func appendHomebrewPath() {
	path := os.Getenv("PATH")
	have := strings.Split(path, string(os.PathListSeparator))
	for _, dir := range []string{"/opt/homebrew/bin", "/usr/local/bin"} {
		if !slices.Contains(have, dir) {
			path += string(os.PathListSeparator) + dir
		}
	}
	os.Setenv("PATH", strings.TrimPrefix(path, string(os.PathListSeparator)))
}

// daemonAlive reports whether a `serve` daemon is accepting connections. Not the
// shared-state timestamp: reloadTree deliberately skips the file write when
// nothing changed, so an idle fleet has an arbitrarily old `ts` while the daemon
// is perfectly healthy.
//
// Probes the socket, not DaemonLockPath. cmdWindowName calls this at status-bar
// frequency; a probe that takes the daemon's own flock — non-blocking, held for
// microseconds — still makes a daemon booting in that window lose the election
// and exit silently (cmdServe's loser path).
func daemonAlive() bool {
	c, err := net.DialTimeout("unix", sidebarstate.DaemonSocketPath(), 100*time.Millisecond)
	if err != nil {
		return false
	}
	_ = c.Close()
	return true
}

// acquireDaemonLock takes a non-blocking exclusive flock on DaemonLockPath.
// Returns (file, true) when held — the file MUST stay open for the daemon's
// lifetime. (nil, false) means another daemon owns it.
func acquireDaemonLock() (*os.File, bool) {
	_ = os.MkdirAll(sidebarstate.Dir(), 0o755)
	lf, err := os.OpenFile(sidebarstate.DaemonLockPath(), os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, false
	}
	if err := syscall.Flock(int(lf.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lf.Close()
		return nil, false
	}
	return lf, true
}

// start boots the engine + broadcaster goroutines. The engine owns all I/O
// (control conn, git/usage/context watchers); the broadcaster fans debounced
// snapshots out to clients.
func (d *daemon) start() {
	safeGo("daemon.broadcaster", d.broadcaster)
	safeGo("daemon.engine", d.engine)
	safeGo("daemon.binaryWatch", d.watchBinaryUpgrade)
}

// watchBinaryUpgrade blocks on an fsnotify watch of the daemon's own binary and
// re-execs into the new image the moment `make install` swaps it. This is the
// SINGLE re-exec on upgrade: clients merely see EOF and reconnect (§7), so the
// fleet no longer re-execs in a burst — the Elastic-kill mitigation. Restarted
// after a failed exec so a later install retry is still caught.
func (d *daemon) watchBinaryUpgrade() {
	if !awaitBinaryChange(binaryPath) {
		return
	}
	d.reexec()
}

// reexec replaces the daemon image with the freshly-installed binary. Clients
// reconnect on the EOF that follows. syscall.Exec swaps the image in place
// (same PID, so the flock fd (O_CLOEXEC) releases on exec and the new cmdServe
// re-acquires it). The stale socket file is unlinked + rebound by the new
// image's listen path. On exec failure the daemon stays up (clients keep their
// connections) and re-arms the watcher for the next install attempt.
func (d *daemon) reexec() {
	debugLog("serve: binary changed; re-exec into new image")
	// Tear down the control conn so the `tmux -C` child is reaped before we
	// swap our image — same-PID exec inherits the pipe fds but the new engine
	// spawns its own conn, so without this the old child orphans and keeps a
	// server pipe open (single-threaded server => hang risk). Mirrors
	// runBubble's pre-exec teardown. Re-execed image's engine() redials.
	stopControlConn()
	if err := syscall.Exec(binaryPath, os.Args, os.Environ()); err != nil {
		debugLog("serve: re-exec failed: %v; staying up", err)
		startControlConn() // exec failed — restore the conn we just tore down
		safeGo("daemon.binaryWatch", d.watchBinaryUpgrade)
	}
}

// engine is the single owner of loadTree and its trigger sources. Every path
// that changes the pane tree (control notification, context change, periodic
// safety tick, an explicit reload intent) funnels through reloadTree; an
// out-of-process shared-state write (focus hook, lean helper) only triggers a
// rebroadcast since the daemon didn't author it.
func (d *daemon) engine() {
	startControlConn()
	if gw, err := newGitDirtyWatcher(); err == nil {
		globalGitWatcher.Store(gw)
	} else {
		debugLog("serve: git watcher: %v", err)
	}
	startUsageRefresh(30 * time.Second)
	startAuthRefresh(60 * time.Second)
	if Cfg().GitHub.Poll {
		startGHPoller(d.requestReload)
	}

	// First-party sessions registry (~/.claude/sessions/<pid>.json): fork-free
	// busy/idle source. Fail-open - a nil watcher just leaves the status tier
	// no-op, falling through to the terminal scan.
	sessNotify := make(chan struct{}, 1)
	if w, err := NewSessionRegistryWatcher(sessNotify); err == nil {
		globalSessionRegistry.Store(w)
	} else {
		debugLog("serve: sessions registry watcher: %v", err)
	}

	roleNotify := make(chan struct{}, 1)
	if w, err := NewRoleWatcher(roleNotify); err == nil {
		globalRoleWatcher.Store(w)
	} else {
		debugLog("serve: role watcher: %v", err)
	}

	feedNotify := make(chan struct{}, 1)
	if w, err := NewFeedWatcher(feedNotify); err == nil {
		globalFeed.Store(w)
	} else {
		debugLog("serve: feed watcher: %v", err)
	}

	qboardNotify := make(chan struct{}, 1)
	if w, err := NewQboardWatcher(qboardNotify); err == nil {
		globalQboard.Store(w)
	} else {
		debugLog("serve: qboard watcher: %v", err)
	}

	// Out-of-process writers (qflow on-focus, sidebar-notify) still mutate
	// the shared-state file during migration. Watch it so a hook's cursor/active/
	// done change rebroadcasts to clients. Our own writes also fire this — the
	// debounce + no-reload path makes that a cheap extra broadcast, not a loop.
	fileCh := make(chan struct{}, 1)
	d.watchSharedState(fileCh)

	// Fork-free focus tracking: the after-select-pane hook ships "pane|window"
	// to focus.sock via socat instead of forking the heavy binary. We own the
	// tmux control conn, so we can do the tracking work here. Falls back to the
	// forked `qflow on-focus` (the hook's own fallback) when this bind fails.
	focusCh := make(chan []byte, 8)
	if c := sidebarstate.ListenUnixgramAt(sidebarstate.FocusSocketPath(), focusCh); c == nil {
		debugLog("serve: focus socket bind failed; on-focus falls back to fork")
	}
	safeGo("daemon.focus", func() {
		for msg := range focusCh {
			d.handleFocusMsg(msg)
		}
	})

	// Watch config file for live reload
	cfgCh := make(chan struct{}, 1)
	WatchConfigFile(cfgCh)

	interval := time.Duration(float64(time.Second) * cfgRefreshSec())
	tick := time.NewTicker(interval)
	defer tick.Stop()

	healthTick := time.NewTicker(10 * time.Second)
	defer healthTick.Stop()
	reapTick := time.NewTicker(5 * time.Minute)
	defer reapTick.Stop()
	engineStart := time.Now()

	reapOrphanStateFiles("on startup")

	seedHiddenSessions() // persisted hidden set → shared state before first snapshot
	seedHiddenPanes()    // persisted hidden pane set → shared state before first snapshot
	seedCollapsedPanes() // persisted collapsed pane set → shared state before first snapshot
	seedFollowerViews()
	seedGroupWindows()
	d.reloadTree() // initial

	for {
		select {
		case <-tick.C:
			d.reloadTree()
		case <-controlNotify:
			d.reloadTree()
		case <-sessNotify:
			d.reloadTree()
		case <-roleNotify:
			d.reloadTree()
		case <-feedNotify:
			d.reloadTree()
		case <-qboardNotify:
			d.reloadTree()
		case <-d.reload:
			d.reloadTree()
		case <-tmuxReconnected:
			seedHiddenPanes()
			seedCollapsedPanes()
			d.reloadTree()
		case <-fileCh:
			d.markDirty()
		case <-cfgCh:
			ReloadConfig()
			debugLog("engine: config reloaded")
			d.reloadTree()
		case <-reapTick.C:
			reapOrphanStateFiles("")
			if rw := globalSessionRegistry.Load(); rw != nil {
				if n := rw.Prune(); n > 0 {
					debugLog("reap: pruned %d dead-pid session entries", n)
				}
			}
		case <-healthTick.C:
			if time.Since(engineStart) < 5*time.Second {
				continue
			}
			uptime := time.Since(engineStart).Round(time.Second)
			// A nil git watcher means every root looks dirty every tick, i.e.
			// two git execs per root per second for as long as the daemon runs.
			if globalGitWatcher.Load() == nil {
				debugLog("health: git watcher nil after %s uptime, retrying", uptime)
				if gw, err := newGitDirtyWatcher(); err == nil {
					globalGitWatcher.Store(gw)
					debugLog("health: git watcher recovered")
				} else {
					debugLog("health: git watcher retry failed: %v", err)
				}
			}
			if globalSessionRegistry.Load() == nil {
				debugLog("health: sessions registry nil after %s uptime, retrying", uptime)
				if w, err := NewSessionRegistryWatcher(sessNotify); err == nil {
					globalSessionRegistry.Store(w)
					debugLog("health: sessions registry recovered")
					d.reloadTree()
				} else {
					debugLog("health: sessions registry retry failed: %v", err)
				}
			}
			if globalRoleWatcher.Load() == nil {
				debugLog("health: role watcher nil after %s uptime, retrying", uptime)
				if w, err := NewRoleWatcher(roleNotify); err == nil {
					globalRoleWatcher.Store(w)
					debugLog("health: role watcher recovered")
					d.reloadTree()
				} else {
					debugLog("health: role watcher retry failed: %v", err)
				}
			}
			if globalQboard.Load() == nil {
				debugLog("health: qboard watcher nil after %s uptime, retrying", uptime)
				if w, err := NewQboardWatcher(qboardNotify); err == nil {
					globalQboard.Store(w)
					debugLog("health: qboard watcher recovered")
					d.reloadTree()
				} else {
					debugLog("health: qboard watcher retry failed: %v", err)
				}
			}
			if globalFeed.Load() == nil {
				debugLog("health: feed watcher nil after %s uptime, retrying", uptime)
				if w, err := NewFeedWatcher(feedNotify); err == nil {
					globalFeed.Store(w)
					debugLog("health: feed watcher recovered")
					d.reloadTree()
				} else {
					debugLog("health: feed watcher retry failed: %v", err)
				}
			}
		}
	}
}

// reapOrphanStateFiles drops feed files of dead panes and resets the subagent meta cache.
func reapOrphanStateFiles(when string) {
	// The pane set goes stale the instant we have it: the walk below reads
	// hundreds of files, and tmux can hand a recycled %N to a new pane meanwhile.
	// Files written after this point belong to panes we never saw — leave them.
	snapshotAt := time.Now()
	live := livePaneSet()
	// bounds the finished-meta cache; one re-read of each meta after a reset
	subagentMetas.reset()
	if n := reapOrphanFeedFiles(live, snapshotAt); n > 0 {
		debugLog("engine: reaped %d orphan feed files %s", n, when)
	}
}

// watchSharedState forwards shared-state-file changes (UDS doorbell primary,
// fsnotify fallback) onto out. Mirrors startCursorWatcherCmd's dual-pump but
// collapsed to a bare signal — the daemon re-reads the whole file on broadcast.
func (d *daemon) watchSharedState(out chan<- struct{}) {
	ping := func() {
		select {
		case out <- struct{}{}:
		default:
		}
	}
	udsCh := make(chan []byte, 4)
	if conn := sidebarstate.ListenUDS(udsCh); conn == nil {
		debugLog("serve: UDS doorbell bind failed; fsnotify only")
	}
	safeGo("daemon.sharedStateUDS", func() {
		for range udsCh {
			ping()
		}
	})
	// fsnotify fallback handled by the existing cursor-watcher infra would pull
	// in bubbletea Cmds; the doorbell covers every in-tree writer (they all go
	// through writeSharedState → NotifyPeers), so the daemon relies on it plus
	// the 1s safety tick rather than a second fsnotify watcher here.
}

// reloadTree runs the one true loadTree (which also persists done/running
// timestamps), publishes the fresh rows to shared state so out-of-process
// consumers like cmdWindowName keep working, then marks the snapshot dirty.
func (d *daemon) reloadTree() {
	// Authoritative width enforcement: re-pin every sidebar to the configured
	// width. tmux reflows panes on client resize / session switch without
	// emitting %layout-change to our control conn, so this reload loop (1s tick
	// + session/window-change notifications) is the only timing-robust place to
	// correct drift. Fork-free over the control conn; no-op when nothing drifted.
	syncAllSidebarWidths()

	rows := loadTree()
	paneRows := paneRowsFor(rows)
	paneRoles := paneRolesFor(rows)
	rollup := rollupsFor(rows, paneRoles)
	panesBusy, panesTotal := paneCounts(rows)
	desktop := desktopSessions()
	scrolloff := configuredScrolloff()
	// Queried before the lock: it is a tmux round-trip (2s on the control conn,
	// unbounded on the fork fallback), and the flock it would sit inside is
	// cross-process - every on-focus hook, sidebar-notify and switch-last waits
	// on it.
	attachedWindow := attachedTerminalWindow()
	var persistCollapsed []string
	collapsedChanged := false
	withSharedStateLock(func() {
		s := readSharedState()
		// Idle ticks dominate: the 1s safety tick rebuilds an identical tree
		// most of the time. Writing it anyway costs a full marshal + atomic
		// file rewrite + a UDS doorbell to every peer. Track whether anything
		// we own actually moved and skip the write when nothing did — the
		// heartbeat snapshot still goes out via markDirty below.
		// Same dedup persistStickyTimestamps already does for its maps.
		changed := !slices.Equal(s.Rows, rows) ||
			!slices.Equal(s.PaneRows, paneRows) ||
			!maps.Equal(s.PaneRoles, paneRoles) ||
			!maps.Equal(s.Rollup, rollup) ||
			s.PanesBusy != panesBusy || s.PanesTotal != panesTotal ||
			!slices.Equal(s.DesktopSessions, desktop) ||
			s.Scrolloff != scrolloff
		if d.seenFollowers == nil {
			d.seenFollowers = nextSeenFollowers(nil, s.PaneRoles, nil)
		}
		// empty rows or no role watcher = failed tick, not panes leaving the group
		if len(paneRows) > 0 && globalRoleWatcher.Load() != nil {
			if c := collapseNewFollowers(s.CollapsedPanes, d.seenFollowers, paneRoles, s.FollowerViews); !slices.Equal(c, s.CollapsedPanes) {
				s.CollapsedPanes = c
				persistCollapsed, collapsedChanged = c, true
				changed = true
			}
			d.seenFollowers = nextSeenFollowers(d.seenFollowers, paneRoles, paneRows)
		}
		s.Rows = rows
		s.PaneRows = paneRows
		s.PaneRoles = paneRoles
		s.Rollup = rollup
		s.PanesBusy, s.PanesTotal = panesBusy, panesTotal
		s.DesktopSessions = desktop
		s.Scrolloff = scrolloff
		// Self-heal stale ActiveWindow. Authoritative source is the real
		// attached terminal's current window — focus-hook races (after-new-
		// window's ensure re-selects panes; a hook firing in a control-mode
		// client's context) can leave ActiveWindow on a window the user isn't
		// viewing. The per-session window_active set (lastActiveWindows) holds
		// one window per session and so can't distinguish a stale-but-still-
		// session-active ActiveWindow from the right one; only the terminal's
		// own current window can. Fall back to the membership check when no
		// real terminal is attached (all-detached / control-only).
		if tw := attachedWindow; tw != "" {
			if s.ActiveWindow != tw {
				debugLog("reloadTree: correcting ActiveWindow %s -> %s (attached terminal)", s.ActiveWindow, tw)
				s.ActiveWindow = tw
				changed = true
			}
		} else if aw := lastActiveWindows; len(aw) > 0 && !aw[s.ActiveWindow] {
			for w := range aw {
				debugLog("reloadTree: correcting ActiveWindow %s -> %s (membership fallback)", s.ActiveWindow, w)
				s.ActiveWindow = w
				changed = true
				break
			}
		}
		// Self-heal stale Active pane. When ActiveWindow was corrected (or
		// a focus-hook race left Active pointing at a pane in a different
		// window), the trackFocus same-window early-return prevents the
		// focus hook from fixing Active. Detect the mismatch and resolve it.
		if s.Active != "" && s.ActiveWindow != "" {
			activeInWindow := false
			for _, r := range rows {
				if r.PaneID == s.Active && r.Window == s.ActiveWindow {
					activeInWindow = true
					break
				}
			}
			if !activeInWindow {
				if mp := claudePaneInWindow(rows, s.ActiveWindow); mp != "" {
					debugLog("reloadTree: correcting Active %s -> %s (not in window %s)", s.Active, mp, s.ActiveWindow)
					if s.Active != mp {
						s.LastActive = s.Active
					}
					s.Active = mp
					s.Cursor = mp
					changed = true
				}
			}
		}
		if changed {
			writeSharedState(s)
		}
	})
	if collapsedChanged {
		writeCollapsedPanesOption(persistCollapsed)
	}
	d.markDirty()
}

// handleFocusMsg applies a focus update delivered over focus.sock (socat from
// the after-select-pane hook, payload "pane|window"). "|" is safe here only
// because both halves are tmux ids (%N, @N) — never free text. Do not extend
// this payload with a pane_title or window_name field; use tmuxFS if you must.
//
// Runs the SAME tracking path as the forked `on-focus` subcommand — trackFocus
// is shared code — then rebroadcasts. We ignore trackFocus's runEnsure return: the daemon never
// splits a sidebar pane (that stays on the forked after-select-window/
// client-session-changed path), it only records active-pane state.
//
// syncSidebarWidth restores the focused window's sidebar to the configured
// width — the forked cmdOnFocus used to do this, and dropping it on the
// fork-free migration is what let widths drift across windows. It rides the
// daemon's control conn (no fork) and only resizes when the width differs.
func (d *daemon) handleFocusMsg(msg []byte) {
	pane, window, ok := strings.Cut(string(msg), "|")
	if !ok || pane == "" {
		return
	}
	trackFocus(pane, window)
	syncSidebarWidth(window)
	if clearGHUnreadForPane(pane) {
		saveGHCacheToDisk()
		d.requestReload()
	}
	d.markDirty()
}

func (d *daemon) markDirty() {
	select {
	case d.dirty <- struct{}{}:
	default:
	}
}

func (d *daemon) requestReload() {
	select {
	case d.reload <- struct{}{}:
	default:
	}
}

// broadcaster debounces dirty signals and pushes one snapshot per quiet window.
func (d *daemon) broadcaster() {
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	pending := false
	for {
		select {
		case <-d.dirty:
			if !pending {
				pending = true
				timer.Reset(snapshotDebounce)
			}
		case <-timer.C:
			pending = false
			d.broadcastNow()
		}
	}
}

// broadcastNow marshals the current canonical state once and fans the bytes
// out to every client. Drop-oldest on a full per-client queue: a slow display
// gets the newest snapshot, never blocks the hub.
//
// No identical-frame dedup: the 1s tick pushes a frame every second even when
// nothing moved. That heartbeat is cheap (one small marshal + one tiny socket
// write per client) because clients gate the expensive repaint on visibility —
// a hidden display stores the state and skips refreshContent. The unconditional
// emit also self-heals any client-local render drift within ~1s.
func (d *daemon) broadcastNow() {
	payload, err := snapshotPayload()
	if err != nil {
		debugLog("serve: marshal snapshot: %v", err)
		return
	}
	frame, err := snapshotFrame(payload)
	if err != nil {
		debugLog("serve: marshal snapshot: %v", err)
		return
	}
	d.mu.Lock()
	for c := range d.clients {
		enqueue(c.send, frame)
	}
	d.mu.Unlock()
	if err := d.snapFile.write(sidebarstate.SnapshotPath(), payload, time.Now()); err != nil {
		debugLog("serve: write snapshot file: %v", err)
	}
}

// encodeSnapshot builds the wire frame (envelope + newline) for the current
// shared state + usage + account.
func encodeSnapshot() ([]byte, error) {
	payload, err := snapshotPayload()
	if err != nil {
		return nil, err
	}
	return snapshotFrame(payload)
}

func snapshotPayload() ([]byte, error) {
	st := readSharedState()
	return json.Marshal(StateSnapshot{sharedState: st, Usage: getUsage(), Auth: authForPane(st.Active)})
}

func snapshotFrame(payload []byte) ([]byte, error) {
	b, err := json.Marshal(Envelope{T: msgSnapshot, D: payload})
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

// snapshotHeartbeat bounds the age of an unchanged snapshot file, so a reader
// can tell a live daemon from a dead one by `ts`.
const snapshotHeartbeat = 5 * time.Second

// snapshotFileDoc is the snapshot file: the same payload bytes as the UDS
// frame, plus the proto version and write time.
type snapshotFileDoc struct {
	V  int             `json:"v"`
	TS int64           `json:"ts"`
	D  json.RawMessage `json:"d"`
}

type snapshotFile struct {
	last    []byte
	written time.Time
}

// write rewrites the file when the payload changed or the heartbeat is due.
func (f *snapshotFile) write(path string, payload []byte, now time.Time) error {
	if bytes.Equal(payload, f.last) && now.Sub(f.written) < snapshotHeartbeat {
		return nil
	}
	b, err := json.Marshal(snapshotFileDoc{V: protoVersion, TS: now.UnixMilli(), D: payload})
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	f.last = append(f.last[:0], payload...)
	f.written = now
	return nil
}

// enqueue does a drop-oldest push so a stuck client can't stall the hub.
func enqueue(ch chan []byte, b []byte) {
	select {
	case ch <- b:
	default:
		select {
		case <-ch:
		default:
		}
		select {
		case ch <- b:
		default:
		}
	}
}

func (d *daemon) addClient(c *daemonClient) {
	d.mu.Lock()
	d.clients[c] = struct{}{}
	d.mu.Unlock()
}

func (d *daemon) removeClient(c *daemonClient) {
	d.mu.Lock()
	delete(d.clients, c)
	d.mu.Unlock()
}

// acceptLoop serves connections until the listener closes.
func (d *daemon) acceptLoop(ln net.Listener) {
	for {
		conn, err := ln.Accept()
		if err != nil {
			debugLog("serve: accept: %v", err)
			return
		}
		safeGo("daemon.conn", func() { d.handleConn(conn) })
	}
}

// handleConn runs the per-client protocol: handshake, register, initial
// snapshot, then read intents until EOF. A proto mismatch is acked with
// Ok:false and the conn dropped — the client re-execs or falls back.
func (d *daemon) handleConn(conn net.Conn) {
	defer conn.Close()
	dec := json.NewDecoder(conn)
	enc := json.NewEncoder(conn)

	env, err := readEnvelope(dec)
	if err != nil {
		return
	}
	if env.T == msgGHWatch {
		serveGHWatch(dec, enc, env)
		return
	}
	if env.T != msgHello {
		return
	}
	var h helloMsg
	_ = decodePayload(env, &h)
	ok := h.Proto == protoVersion
	_ = writeMsg(enc, msgWelcome, welcomeMsg{Proto: protoVersion, Ok: ok})
	if !ok {
		debugLog("serve: proto mismatch client=%d daemon=%d", h.Proto, protoVersion)
		return
	}

	c := &daemonClient{send: make(chan []byte, 4), done: make(chan struct{})}
	d.addClient(c)
	defer d.removeClient(c)

	// Initial snapshot so the client renders immediately, not on next change.
	if frame, err := encodeSnapshot(); err == nil {
		enqueue(c.send, frame)
	}

	safeGo("daemon.connWriter", func() {
		// Both exits close the conn: the read loop below is parked in
		// readEnvelope and only a closed fd releases it. Without that, a
		// wedged display (SIGSTOPped pane, half-closed peer) stays registered
		// with a live fd and a goroutine nobody ever reaps.
		defer conn.Close()
		for {
			select {
			case b := <-c.send:
				if _, err := conn.Write(b); err != nil {
					c.close()
					return
				}
			case <-c.done:
				return
			}
		}
	})

	for {
		env, err := readEnvelope(dec)
		if err != nil {
			c.close()
			return
		}
		switch env.T {
		case msgIntent:
			var in intentMsg
			if decodePayload(env, &in) == nil {
				d.applyIntent(in)
			}
		case msgBye:
			c.close()
			return
		}
	}
}

// applyIntent mutates canonical state in response to a user action, then marks
// the snapshot dirty so every client (including the originator) converges on
// the daemon's view. Tmux side-effects route here because the daemon owns the
// only control connection.
func (d *daemon) applyIntent(in intentMsg) {
	switch in.Action {
	case actionCursor:
		writeSharedCursor(in.PaneID)
	case actionScroll:
		withSharedStateLock(func() {
			s := readSharedState()
			if s.ViewYOffset == in.YOffset && s.ViewXOffset == in.XOffset && s.ViewPinned == in.Pinned {
				return
			}
			s.ViewYOffset = in.YOffset
			s.ViewXOffset = in.XOffset
			s.ViewPinned = in.Pinned
			writeSharedState(s)
		})
	case actionClearDone:
		clearSharedDone(in.PaneID)
	case actionToggleHidden:
		if in.Session == "" {
			return
		}
		withSharedStateLock(func() {
			s := readSharedState()
			set := hiddenSliceToSet(s.HiddenSessions)
			if set[in.Session] {
				delete(set, in.Session)
			} else {
				set[in.Session] = true
			}
			s.HiddenSessions = sortedHiddenSlice(set)
			writeSharedState(s)
			writeHiddenOption(s.HiddenSessions) // persist for next boot
		})
	case actionToggleHiddenPane:
		if in.PaneID == "" {
			return
		}
		withSharedStateLock(func() {
			s := readSharedState()
			set := hiddenSliceToSet(s.HiddenPanes)
			if set[in.PaneID] {
				delete(set, in.PaneID)
			} else {
				set[in.PaneID] = true
			}
			s.HiddenPanes = sortedHiddenSlice(set)
			writeSharedState(s)
			writeHiddenPanesOption(s.HiddenPanes) // persist for next boot
		})
	case actionClearHiddenPanes:
		withSharedStateLock(func() {
			s := readSharedState()
			if len(s.HiddenPanes) == 0 {
				return
			}
			s.HiddenPanes = nil
			writeSharedState(s)
			writeHiddenPanesOption(nil)
		})
	case actionToggleCollapsedPane:
		if in.PaneID == "" {
			return
		}
		withSharedStateLock(func() {
			s := readSharedState()
			set := hiddenSliceToSet(s.CollapsedPanes)
			if set[in.PaneID] {
				delete(set, in.PaneID)
			} else {
				set[in.PaneID] = true
			}
			s.CollapsedPanes = sortedHiddenSlice(set)
			writeSharedState(s)
			writeCollapsedPanesOption(s.CollapsedPanes) // persist for next boot
		})
	case actionSetFollowerView:
		if in.Group == "" {
			return
		}
		var s sharedState
		var before []string
		withSharedStateLock(func() {
			s = readSharedState()
			before = s.CollapsedPanes
			applyFollowerView(&s, in.Group, in.Value)
			writeSharedState(s)
		})
		writeFollowerViewsOption(s.FollowerViews)
		if !slices.Equal(before, s.CollapsedPanes) {
			writeCollapsedPanesOption(s.CollapsedPanes)
		}
	case actionToggleGroupWindows:
		withSharedStateLock(func() {
			s := readSharedState()
			cur := true
			if s.GroupWindows != nil {
				cur = *s.GroupWindows
			}
			toggled := !cur
			s.GroupWindows = &toggled
			writeSharedState(s)
			writeGroupWindowsOption(toggled)
		})
		d.requestReload()
		return
	case actionReload:
		d.requestReload()
		return // reloadTree marks dirty itself
	}
	d.markDirty()
}
