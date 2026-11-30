# sidebar-go

Single Go binary replacing tmux-sidebar Python+Bash plugin. Displays all Claude Code panes across tmux sessions as flat card layout with realtime updates, status detection, visual notifications.

## Install

```bash
make install-sidebar-go   # builds, signs, installs ~/.local/bin/qflow and the sidebar-go -> qflow link
```

## macOS endpoint security (antivirus / EDR)

If endpoint security software (antivirus, EDR) is installed, it may intercept
every `exec` of this binary. Two failure modes to watch for:

- **Stripped binary → SIGKILL.** A stripped static Go binary can trip malware
  heuristics and get killed on every exec (`exit 137`); the whole sidebar fleet
  dies. **Never strip these binaries** (no `strip`, no `-ldflags="-s -w"` in
  the Makefile). The unstripped, symbol-rich binary is the safe one - security
  software scans it instead of killing it.
- **Unstripped binary → ~230-460ms per exec.** On-access scanning runs on every
  fork. Since tmux forks the binary per keypress (`focus-up/down`) and per
  focus hook (`on-focus`), nav feels sluggish.

Mitigations:

1. **Whitelist by path** (`~/.local/bin/qflow`) in your security software.
   Use a *path / trusted-process exec exclusion*, not a malware-detection
   exception - the latter stops the kill but NOT the per-exec scan latency.
   Path-based survives rebuilds (the ad-hoc-signed binary's hash changes every
   `make install`).
2. **Avoid forking on the hot path.** `prefix+Up/Down` is bound to the
   `sidebar-focus-nav` shell script, and leader+leader (F12) / `prefix+Tab` to
   `sidebar-switch-last` - both pure tmux `send-keys` to the live TUI (no Go
   fork) instead of `qflow focus-up/down` / `switch-last`. The
   `after-select-pane` focus hook (fires on every pane move) goes through
   `sidebar-focus-send`, which `socat`s the focused `pane|window` to the
   daemon's `focus.sock` (socat is a stable system binary security software
   caches, unlike the per-build-rehashed sidebar-go) instead of forking
   `on-focus`. See tmux config below.

Diagnose with the exit code, not wall time (a killed process also looks "fast"):
`~/.local/bin/qflow window-name; echo $?` - `0` = allowed, `137` = SIGKILL.

## tmux config

Add to `~/.tmux.conf` (replaces tmux-sidebar plugin entirely):

```tmux
# sidebar-go
set -g @tmux_sidebar_focus_on_open 0
run-shell -b "$HOME/.local/bin/qflow init"
bind-key t run-shell -b "$HOME/.local/bin/qflow toggle"
bind-key T run-shell -b "$HOME/.local/bin/qflow focus"
# Cursor nav + last-pane toggle: shell scripts (pure tmux, no Go fork) — see endpoint security section above.
bind-key Up   run-shell -b "$HOME/.local/bin/sidebar-focus-nav up"
bind-key Down run-shell -b "$HOME/.local/bin/sidebar-focus-nav down"
bind-key Tab  run-shell -b "$HOME/.local/bin/sidebar-switch-last"
bind-key F12  run-shell -b "$HOME/.local/bin/sidebar-switch-last"
set-hook -g "client-active[198]" "run-shell -b '$HOME/.local/bin/qflow ensure'"
set-hook -g "client-attached[199]" "run-shell -b '$HOME/.local/bin/qflow ensure'"
# Minimal focus set (pane / window / session move). client-focus-in and
# session-window-changed dropped: each hook forks the heavy binary (costly under
# endpoint security scanning), and the daemon's 1s tick + control-conn
# notifications cover the residual drift those two added.
# after-select-pane (most frequent focus event) → sidebar-focus-send: socat the
# focused pane|window to the daemon's focus.sock, NO sidebar-go fork. Falls back
# to forked on-focus when no daemon. Window/session switches keep forked on-focus
# (they also need cmdEnsure, which the detached daemon can't safely run).
set-hook -g "client-session-changed[200]" "run-shell -b '$HOME/.local/bin/qflow on-focus #{pane_id} #{window_id}'"
set-hook -g "after-select-window[203]" "run-shell -b '$HOME/.local/bin/qflow on-focus #{pane_id} #{window_id}'"
set-hook -g "after-select-pane[204]" "run-shell -b '$HOME/.local/bin/sidebar-focus-send #{pane_id} #{window_id}'"
# No `notify` hooks: cmdNotify is a no-op. The daemon learns split/resize/rename
# over its tmux -C control conn (%layout-change / %window-renamed), so forking
# the binary for after-split-window / after-resize-pane / after-rename-window
# was pure overhead under endpoint security scanning.
set-hook -g "after-new-window[207]" "run-shell -b '$HOME/.local/bin/qflow ensure #{hook_pane} #{hook_window}'"
set-hook -g "after-kill-pane[208]" "run-shell -b '$HOME/.local/bin/qflow on-exit #{hook_pane} #{hook_window}'"
set-hook -g "pane-exited" "run-shell -b '$HOME/.local/bin/qflow on-exit #{hook_pane} #{hook_window}'"
```

## Features

Big features have detail docs under `docs/`. Click through for the why, how, and pitfalls.

### Display

- **Card-based dashboard** — one card per Claude / Codex pane. Lines: intent (from title), git (repo + branch + diff counts), context % + model, location (session:window), live tool intent (`⚡ running …`).
- **4-state styling (Catppuccin Mocha)** — running (green stripe), unread (yellow), needs-input (peach, blink), idle (dim). Cards highlight active pane (blue border) separately from cursor pane (`▌` half-block).
- **Live Claude verb** — when a pane is mid-response, the top border label cycles its real status word (`crafting ✦`, `pondering ✻`, `combobulating ✶`, …) read straight from the pane's status line, in a rainbow shimmer that mirrors Claude's own ✦ glyph cycle. → [docs/status-detection.md](docs/status-detection.md)
- **Snowflake spinner** — rotating ✦ ✧ ✶ ✷ ✸ ✹ ✺ ✻ glyph at 150ms, color-cycled with the rainbow palette.
- **Software blink** for needs-input cards (peach pulse every 700ms; works on terminals that ignore ANSI blink).
- **Pane-by-number jump** — `1`-`9` to jump to the Nth Claude pane in sidebar order.
- **Circular navigation** — `j`/`k`/`↑`/`↓` wrap top↔bottom. `gg`/`G` for top/bottom, `Ctrl+U`/`Ctrl+D` for half-page.
- **Horizontal pan** — `h`/`l`/`←`/`→` pan 4 columns, `0` snaps back. Panning widens the card canvas instead of re-wrapping it, so a title or path the pane width cut off slides into view. The scroll position (vertical *and* horizontal) rides the daemon snapshot, so every sidebar instance shows the same region.
- **Search** — `/` jumps cursor to first match; `n`/`N` walks matches.
- **Right-click workspace menu** — right-click toggles a show/hide menu per tmux session; click a row to hide/unhide its cards.

### Detection & data

- **Status detection** — on tmux 3.9+ the running / needs-input / error states come from Claude's own OSC 7501 report (`#{pane_program_state}`). Otherwise, with the sidebar-feed mod loaded, status, verb, tool line and context numbers come from the mod's per-session feed file. Without it, Claude has no status API; running/idle comes from Claude's first-party sessions registry (`~/.claude/sessions/<pid>.json`, fork-free), with `tmux capture-pane` bottom-line patterns + pane-title heuristics + hook state files supplying needs-input/done and the last-resort floor. → [docs/status-detection.md](docs/status-detection.md)
- **Single-scan signals** — one bottom-15 walk per pane per refresh produces both status and live verb (memoized inside `loadTree`).
- **Git info with parallel caching** — repo + branch detected per pane working dir, fetched in parallel (up to 8 workers), cached to disk with 10s TTL, shared across instances.
- **Unread tracking** — when a pane transitions running → idle/done while you weren't looking, card turns yellow until you visit it.

### Daemon + thin clients

- **One engine, many screens** — a single `qflow serve` daemon owns the only `loadTree` pipeline, tmux control conn, git watcher, and usage scanner. Each window runs a thin `qflow display` client that just renders daemon-pushed snapshots and forwards user actions as intents over a UDS stream. Replaces the old leader-election model (every window ran a full engine, peers synced through a shared-state file). → [docs/architecture.md](docs/architecture.md)
- **Spinner-first boot** — the client TUI starts before the daemon connects, so cold start shows an animated "waiting for daemon…" spinner (tight 25ms reconnect poll) instead of a blank pane until the first snapshot lands.
- **No fallback engine** — the client holds no engine of its own. Until the first snapshot lands it shows an animated "waiting for daemon…" spinner (not a blank pane); if none arrives within 10s it exits rather than spin forever. → [docs/architecture.md](docs/architecture.md)
- **Background refresh, non-blocking** — heavy tmux I/O runs on daemon goroutines, off the render path; input latency stays <1ms.
- **Hook-driven updates** — tmux focus / split / kill hooks signal changes instantly; 1s tick is just a fallback for content changes hooks can't see.
- **Shared-state file** — survives as the bridge to lean hook helpers (`on-focus`, `notify`) that poke state without linking the engine. → [docs/shared-state-sync.md](docs/shared-state-sync.md)

### Claude Code hooks

No hook feeds the cards: status, live tool intent labels, context %, model name and session titles come from the sidebar-feed mod in `claude/mods/sidebar-feed/` and Claude's sessions registry. The one optional hook, `notify-attention.sh`, adds macOS notifications. It is not part of this repo.

### Runtime & dev loop

- **Split runtime** - the Go daemon owns the engine and broadcasts `StateSnapshot`s; [`sidebar-rust`](../sidebar-rust) (ratatui) owns rendering and input in each pane. Per-segment border styling, cross-instance fsnotify sync. -> [docs/rust-runtime.md](docs/rust-runtime.md)
- **Auto-reload on binary change** - `make install` blinks the sidebar once and reappears running the new code. fsnotify on the binary's parent directory + event filter + `syscall.Exec` handoff. Loops on exec failure so the pane survives a partial install. -> [docs/auto-reload.md](docs/auto-reload.md)
- **Lifecycle management** - toggle / ensure / close / focus / cleanup all handled by Go subcommands invoked from tmux hooks. Signal handling in-process.

## Usage

```bash
qflow                       # execs sidebar-rust (the display client)
qflow serve                 # Daemon: single engine, pushes snapshots to clients
qflow display               # Same as bare invocation: execs sidebar-rust
qflow --dump-render         # Non-interactive text output (for fzf/preview)
qflow --version             # Print version

# Subcommands (called by tmux hooks)
qflow toggle                # Show/hide sidebar
qflow ensure [pane] [window]   # Create sidebar if missing
qflow close [pane] [window]    # Close sidebar, restore layout
qflow on-focus <pane> <window> # Track active pane
qflow on-exit <pane> <window>  # Cleanup killed sidebar; also auto-kills orphan sidebar panes whose last non-sidebar sibling just died
qflow focus                 # Toggle focus between sidebar and main
qflow init                  # Set up pane border format
qflow window-name <path> <window_id>  # Status bar window name with spinner

# Navigation (for tmux keybindings)
qflow switch-last           # Switch to last Claude pane (fallback only)
qflow switch-next           # Next Claude pane
qflow switch-prev           # Previous Claude pane
qflow focus-up              # Focus sidebar + navigate up   (fallback only)
qflow focus-down            # Focus sidebar + navigate down (fallback only)
```

> `focus-up/down` and `switch-last` are now used only as the no-sidebar
> fallback inside the `sidebar-focus-nav` / `sidebar-switch-last` scripts.
> Normal nav + last-pane toggle go through tmux `send-keys` to the live TUI to
> avoid the per-exec security scan tax (see the endpoint security section). The Go `switch-last` also
> self-heals stale toggle state: a killed last/current pane never survives in
> `active`/`last_active` (dead target → stay put).

## Keybindings

| Key | Action |
|-----|--------|
| `j`/`k`, `↑`/`↓` | Navigate panes (circular wrap) |
| `gg` | Jump to first pane |
| `G` | Jump to last pane |
| `Ctrl+U` / `Ctrl+D` | Half-page up/down |
| `h`/`l`, `←`/`→` | Pan left/right 4 columns |
| `0` | Reset horizontal pan |
| `1`-`9` | Jump to Nth pane |
| Enter | Switch to cursor pane |
| `/` | Search mode |
| `n`/`N` | Next/prev search match |
| `q`, `Ctrl+C` | Close sidebar |
| `Esc`, `Ctrl+L` | Unfocus sidebar (return to main pane) |
| Mouse click | Select and switch pane |
| Right-click | Open workspace show/hide menu (click a row to toggle; esc / right-click to close) |
| Scroll wheel | Scroll sidebar (horizontal wheel pans) |

Hidden workspaces are a view-only filter — the tmux session, its Claude panes, the
daemon refresh, and all hooks keep running. State persists in the
`@tmux_sidebar_hidden_sessions` tmux option and rides the daemon snapshot so every
sidebar instance converges.

## Configuration

### Config file

`~/.config/qmux/config.toml` (or `$QMUX_CONFIG`, or `$XDG_CONFIG_HOME/qmux/config.toml`).

Changes are picked up live - the daemon watches the file via fsnotify and rebuilds the tree on save. No restart needed. Everything has sensible defaults; only add sections you want to customize.

See **[example.toml](example.toml)** for the full annotated reference with every option explained. Quick start:

```bash
cp example.toml ~/.config/qmux/config.toml
# edit to taste - sidebar updates live on save
```

Sections: `[[workspace]]` (folder shortcuts in card titles), `[icons.sessions]` (per-session icons), `[agent]` (AI agent detection), `[[pricing]]` (token cost), `[theme]` (colors), `[badges]` (status emoji), `[timing]` (refresh rates), `[sidebar]` (display defaults), `[card]` (toggle card lines).

### Tmux options

Tmux options (set via `tmux set -g`):

| Option | Default | Description |
|--------|---------|-------------|
| `@tmux_sidebar_scrolloff` | config | Scroll margin (overrides TOML config) |
| `@tmux_sidebar_session_order` | - | Comma-separated session sort order |
| `@tmux_sidebar_focus_on_open` | 0 | Auto-focus sidebar when opened |
| `@tmux_sidebar_badge_running` | config | Custom running badge (overrides TOML config) |
| `@tmux_sidebar_badge_needs_input` | config | Custom needs-input badge |
| `@tmux_sidebar_badge_done` | config | Custom done badge |
| `@tmux_sidebar_badge_error` | config | Custom error badge |
| `@tmux_sidebar_debug` | 0 | Enable debug logging |

## Debugging

```bash
# Subcommand logs
tail -f ~/.local/state/tmux-sidebar/sidebar-go.log

# Debug logging
SIDEBAR_DEBUG=1 qflow serve
tail -f ~/.local/state/tmux-sidebar/debug.log

# CPU / heap profile of a running sidebar: SIGUSR1 starts pprof on a
# kernel-picked port and writes the address to a per-pid discovery file
kill -USR1 <pid>
cat ~/.local/state/tmux-sidebar/pprof/<pid>
```

## Architecture

One binary, two runtime roles: a `serve` **daemon** owns the only engine and pushes
snapshots over a UDS stream; every other invocation is a short-lived **hook subcommand**.
There is no in-process TUI — `qflow display` (and a bare `sidebar-go`) `exec`s
[`sidebar-rust`](../sidebar-rust), which is the display client. See
**[docs/architecture.md](docs/architecture.md)** for the full picture.

| File | Purpose |
|------|---------|
| `main.go` | Entry + subcommand dispatch, pprof signal, logging setup, `execSidebarRust` handoff |
| `daemon.go` | `serve`: flock election, engine loop, broadcast hub, accept loop, upgrade re-exec |
| `protocol.go` | Wire envelope, message types, `StateSnapshot`, `protoVersion` |
| `tmux_control.go` | Persistent `tmux -C` control connection (the daemon's single conn) |
| `binary_watch.go` | fsnotify watcher on the live binary; drives the `make install` hot-swap |
| `rendering.go` | Shared lipgloss helpers for `--dump-render` + CLI subcommands |
| `commands.go` | Hook subcommands (toggle, ensure, close, on-focus, on-exit, notify, focus, init, switch-\*, window-name) |
| `helpers.go` | Sidebar pane management + shared-state file IO |
| `hidden.go` | Per-workspace hide/show (tmux option persistence, workspace menu) |
| `window_group.go` | Window-grouping toggle (shared state, config fallback) |
| `activity.go` | Tool intent label enrichment (file-type verbs, subagent labels) |
| `tree.go` | Data model, card layout, session grouping, search, `--dump-render` |
| `rendering.go` | `wrapRows` (client-side word wrap, mirrors Rust `ui/wrap.rs`) + `--dump-render` borders |
| `status.go` | Claude/Codex detection (single-scan signals + verb extraction) |
| `context.go` | Card context row and tool intent line formatting |
| `feed_watch.go` | fsnotify watcher for the sidebar-feed mod's per-session state files (status, verb, tool, context) |
| `../claude/mods/sidebar-feed/` | sidebar-feed Claude Code mod that publishes session state. `make install-mod` (from the repo root) runs its tests and copies it to `~/.local/share/tmux-sidebar/mods/sidebar-feed`; point `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json` at that copy, not at this dir, since claude hot-reloads the dir it loads on every save |
| `git.go` / `git_watch.go` | Git detection (disk cache + parallel) + fsnotify index watcher |
| `gh.go` | GitHub PR card cache (+ legacy `gh pr view` fetcher when `[github] poll = false`) |
| `gh_client.go` / `gh_poll.go` / `gh_events.go` | Daemon GitHub watcher: ETag REST client, notifications + per-branch PR/Actions poller, `gh-events.jsonl` ([docs/github-watcher.md](docs/github-watcher.md)) |
| `gh_wait.go` | `qflow gh-wait`: blocks until a PR / commit / run changes, registers its target with the daemon over UDS, polls by itself when no daemon ([docs/github-watcher.md](docs/github-watcher.md)) |
| `usage.go` | Claude usage / token cost footer (scans JSONL transcripts) |
| `auth.go` | Logged-in Claude account for the footer (`~/.claude.json` + API-key/Bedrock/Vertex env) |
| `config.go` | Constants, tmux option helpers, sidebar width persistence |
| `user_config.go` | TOML config file loader, workspace matching, live reload watcher |
| `tmux.go` | tmux command helpers (`tmuxFormat`/`tmuxFields`, 0x1f field separator) |
| `logging.go` | Size-capped log rotation + fd-2 reopener |

Detail docs:

- [docs/architecture.md](docs/architecture.md) — daemon + thin-client topology, lifecycle, IPC, fallback, upgrade
- [docs/rust-runtime.md](docs/rust-runtime.md) — sidebar-rust thread topology, draw gating, tick cadence, file-by-file responsibilities
- [docs/status-detection.md](docs/status-detection.md) — terminal-scan heuristics + live verb extraction
- [docs/shared-state-sync.md](docs/shared-state-sync.md) — shared-state file shape + hook bridge
- [docs/ipc-uds-notify.md](docs/ipc-uds-notify.md) — datagram doorbell design
- [docs/auto-reload.md](docs/auto-reload.md) — fsnotify-driven `make install` hot-swap
- [docs/visibility-gating.md](docs/visibility-gating.md) — render suppression for off-screen sidebars
- [docs/tmux-hooks-and-integration.md](docs/tmux-hooks-and-integration.md) — every integration point (hooks, scripts, env vars)

## Performance

| Metric | Value |
|--------|-------|
| Click latency (focus pane) | ~80ms (4 tmux ops in one fork) |
| `prefix+Up/Down` nav | ~30ms (sidebar-focus-nav, pure tmux, no Go fork) |
| leader+leader / `prefix+Tab` toggle | ~30ms (sidebar-switch-last, pure tmux, no Go fork; was ~0.5s) |
| Key navigation render | ~0.5ms |
| sidebar-go exec under endpoint security | ~230-600ms/exec (why nav + toggle avoid forking it) |
| Background refresh (tmux I/O) | ~540ms (non-blocking, on daemon goroutines) |
| Input latency | <1ms (render loop never blocks on I/O) |
| Refresh model | Hook-driven + fsnotify watchers + 1s fallback tick |
| Verb refresh cadence | ~1s (driven by loadTree tick) |
| Spinner / blink ticks | 150ms / 700ms (skip render when no animating panes) |
| Binary size | ~12MB (unstripped, required for endpoint security compatibility) |
| Dependencies | lipgloss, fsnotify, toml |
