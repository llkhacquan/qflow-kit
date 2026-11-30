# Auto-Reload on Binary Change

After `make install`, the running fleet moves onto the new binaries. No manual
`prefix T` reload. Two mechanisms, and no sidebar-rust process ever re-execs
itself:

- **Daemon:** `qflow serve` watches its own binary and re-execs in place.
  One process, one exec.
- **Display panes:** `make install` ends with `qflow reload`, which asks tmux
  to restart each sidebar pane (`respawn-pane -k`), canary first.

## Why

Sidebar processes are long-lived: the daemon, plus one display client per window.
Without auto-reload every code change meant killing and respawning every sidebar
pane by hand.

Elastic EDR scans every exec (~230-460ms) and has SIGKILLed (exit 137) sidebar-rust
when every pane re-exec'd itself at once after an install. A process replacing
itself in place looks like malware; tmux starting a pane looks like a normal user
action. So the panes are restarted by tmux, one at a time, and a canary stops the
rollout if the new binary dies. (The other EDR rule: never strip the binaries, a
stripped static Go binary is SIGKILLed on exec. See `README.md`. The real fix for
kills is an EDR allowlist or real code signing.)

## What

![make install runs qflow reload, which sends tmux respawn-pane -k for each registered sidebar pane; the restarted panes reconnect to the daemon, which re-execs itself on its own binary change](assets/sidebar-reload-architecture.svg)

```
make install        daemon                              display panes
   │  atomic-rename    │                                   │
   │──────────────────▶│ fsnotify fires (watches own img)  │
   │                   │  stopControlConn (reap tmux -C)   │
   │                   │  syscall.Exec → new image         │
   │                   │  (same PID; O_CLOEXEC flock fd    │
   │                   │   releases, new cmdServe wins it) │
   │                   │            EOF ──────────────────▶│ reconnect + handshake
   │  qflow reload ── tmux respawn-pane -k ──────────▶│ new process, new image
```

A proto bump with a stale client shows a `rebuild: make install` screen; the
`reload` at the end of `make install` replaces that pane.

## How

### 1. Detection — fsnotify on the parent directory, not the file

`binary_watch.go:awaitBinaryChange` watches `filepath.Dir(binaryPath)` and filters
by basename. The install pattern is an atomic rename, and an fsnotify watch on a
*path* is really a watch on the *inode* — it would be lost the moment the rename
lands. Watching the directory survives it.

Create, Rename **and** Write are all accepted: `go build -o X` writes a temp file
and renames it over `X`, but macOS kqueue can coalesce that into a bare Write.

`Makefile`'s `install-%` target is the atomic-rename half of the contract:

```make
install-%: build-%
	mkdir -p $(INSTALL_DIR)
	cp .bin/$* $(INSTALL_DIR)/$*.tmp
	codesign -s - $(INSTALL_DIR)/$*.tmp 2>/dev/null || true
	mv $(INSTALL_DIR)/$*.tmp $(INSTALL_DIR)/$*
```

The `mv` fires one Rename event with the binary already complete on disk.

### 2. Handoff — `daemon.reexec`

```go
// daemon.go
func (d *daemon) reexec() {
    stopControlConn()                    // reap the `tmux -C` child before exec
    syscall.Exec(binaryPath, os.Args, os.Environ())
}
```

`stopControlConn` is not optional. `syscall.Exec` keeps the same PID and inherits
the control conn's pipe fds, but the new image's `engine()` dials its own conn —
so without the teardown the old `tmux -C` child orphans and holds a server pipe
open. The tmux server is single-threaded; that is a hang, not a leak.

On exec failure the daemon stays up, keeps its clients, and re-arms the watcher
for the next install attempt.

### 3. Display panes - `qflow reload`

![reload respawns one canary pane, checks it after about 3 seconds, and only then respawns the rest 0.5 seconds apart; a dead canary stops the rollout and leaves the other panes on the old process](assets/sidebar-reload-flow.svg)

`Makefile` runs `$(INSTALL_DIR)/sidebar-go reload` as the last step of
`install-sidebar-rust` and `install`. It runs in the `make` foreground: Elastic
kills detached / `setsid` helpers.

1. Panes = values of the global `@tmux_sidebar_pane_w*` options that point at a
   live pane. None, or no tmux server => exit 0.
2. Set global `@tmux_sidebar_reloading` to the unix time (unset on return).
3. Canary = the sidebar of an attached session's active window, else the first.
   `respawn-pane -k` with no command, so tmux reuses the pane's own start command
   (`exec sidebar-rust` and `qflow display` panes both work).
4. After ~3 s the canary must exist, have `pane_dead=0` and a new `pane_pid`.
   Otherwise: message on stderr + log, exit 1, no other pane touched.
5. The rest, 0.5 s apart. Prints `reloaded N sidebars`.

`respawn-pane -k` does not fire `pane-exited` (tmux 3.8, verified), so a planned
restart never reaches `cmdOnExit`. Only a death of the *new* process does. While
`@tmux_sidebar_reloading` is set and at most 60 s old, `cmdOnExit` logs that death
and does not respawn, so a binary EDR kills cannot start a respawn loop. A stale
flag (reload killed mid-run) is ignored, and the normal crash budget (3 deaths a
minute per window) applies.

## Implementation

| File | Symbol | Responsibility |
|------|--------|----------------|
| `binary_watch.go` | `awaitBinaryChange` | fsnotify dir watch, basename filter, one-shot |
| `daemon.go` | `watchBinaryUpgrade` | blocks on the watch, calls `reexec`; re-armed on exec failure |
| `daemon.go` | `reexec` | control-conn teardown → `syscall.Exec` |
| `reload.go` | `cmdReload` | `qflow reload`: canary, then the rest via `respawn-pane -k` |
| `reload.go` | `selectReloadPanes`, `reloadFlagFresh` | pure helpers: pane list + canary, flag age |
| `commands.go` | `cmdOnExit` | no respawn while the reload flag is fresh |
| `Makefile` | `install-%`, `install-sidebar-rust`, `install` | atomic-rename install, then `reload` |

## Pitfalls observed

- **Never strip the binaries** (no `strip`, no `-ldflags="-s -w"`). EDR SIGKILLs a
  stripped static Go binary on every exec.
- **Tear down the control conn before `syscall.Exec`**, or orphan a `tmux -C`
  child onto a single-threaded server.
- **Never `touch ~/.local/bin/sidebar-rust` to test a reload.** EDR has killed
  that file on exec; only a fresh `make install` (new inode, codesign) recovered.
- **Write events are accepted, but atomic rename is still the contract.** A
  mid-write image would fail to exec; the re-arm loop is the safety net.
