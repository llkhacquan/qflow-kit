# Tmux Hooks and Integration Dependencies

sidebar-go is not a standalone binary. It integrates deeply with tmux (hooks, control mode, options) and Claude Code (lifecycle hooks that write state files). This document catalogues every integration point.

## Overview

```
tmux hooks (tmux.conf)
       |
       v
sidebar-go {init, ensure, on-focus, on-exit, display, ...}
       |
       v
tmux -C control conn <-- async notifications (%window-pane-changed, ...)
       |
       v
~/.local/state/tmux-sidebar/
  |- shared-state        (daemon <-> clients)
  |- daemon.sock         (client <-> daemon RPC)
  |- focus.sock          (shell hooks -> daemon, via socat)
  '- session/
      '- <sessionId>.json      (sidebar-feed mod)
```

---

## 1. Tmux Hooks

These are set in `tmux.conf` via `set-hook -g`. Each fires a shell command when the corresponding tmux event occurs.

| Hook | Index | Command | Purpose |
|------|-------|---------|---------|
| `client-active` | [198] | `qflow ensure` | Lazy-create sidebar when terminal gains focus |
| `client-attached` | [199] | `qflow ensure` | Lazy-create sidebar when client attaches |
| `client-session-changed` | [200] | `qflow on-focus <pane> <window>` | Track session switches |
| `after-select-window` | [203] | `qflow on-focus <pane> <window>` | Track window switches |
| `after-select-pane` | [204] | `sidebar-focus-send <pane> <window>` | Focus tracking via socat (no Go fork) |
| `after-new-window` | [207] | `qflow ensure <pane> <window>` | Create sidebar in new windows |
| `after-kill-pane` | [208] | `qflow on-exit <pane> <window>` | Cleanup when panes die |
| `pane-exited` | (bare) | `qflow on-exit <pane> <window>` | Fallback cleanup (pane process exits) |

**Index numbers** are arbitrary unique IDs that prevent hook collisions with other plugins.

**Why `after-select-pane` uses a shell script instead of sidebar-go directly:**
Every exec of the Go binary costs ~230ms for endpoint security on-access scanning (antivirus, EDR). `after-select-pane` fires on every pane move (the most frequent event), so the socat bridge (`sidebar-focus-send`) ships a datagram to `focus.sock` without forking the binary.

### Required tmux.conf setup

```tmux
# Initialize sidebar-go (registers subcommands, daemon watchdog)
run-shell -b "$HOME/.local/bin/qflow init"

# Focus tracking
set-hook -g "client-session-changed[200]" "run-shell -b '$HOME/.local/bin/qflow on-focus #{pane_id} #{window_id}'"
set-hook -g "after-select-window[203]"    "run-shell -b '$HOME/.local/bin/qflow on-focus #{pane_id} #{window_id}'"
set-hook -g "after-select-pane[204]"      "run-shell -b '$HOME/.local/bin/sidebar-focus-send #{pane_id} #{window_id}'"

# Lifecycle
set-hook -g "after-new-window[207]"  "run-shell -b '$HOME/.local/bin/qflow ensure #{hook_pane} #{hook_window}'"
set-hook -g "after-kill-pane[208]"   "run-shell -b '$HOME/.local/bin/qflow on-exit #{hook_pane} #{hook_window}'"
set-hook -g pane-exited              "run-shell -b '$HOME/.local/bin/qflow on-exit #{hook_pane} #{hook_window}'"

# Optional: auto-ensure on attach
set-hook -g "client-active[198]"   "run-shell -b '$HOME/.local/bin/qflow ensure'"
set-hook -g "client-attached[199]" "run-shell -b '$HOME/.local/bin/qflow ensure'"
```

---

## 2. Tmux Key Bindings

All optional. sidebar-go works without any keybindings (hooks drive it).

| Key | Command | Purpose |
|-----|---------|---------|
| `prefix + t` | `qflow toggle` | Toggle sidebar on/off |
| `prefix + T` | `qflow focus` | Focus the sidebar pane |
| `prefix + Tab` / `prefix + F12` | `sidebar-switch-last` | Toggle to last-active Claude pane |
| `prefix + Up/Down` | `sidebar-focus-nav up/down` | Navigate sidebar cursor |
| `1`-`9` (in TUI) | positional jump | Jump to Nth Claude pane (when sidebar focused) |

### Helper scripts (fork-free wrappers)

These scripts avoid forking the Go binary on the hot path:

| Script | Purpose | How it works |
|--------|---------|-------------|
| `sidebar-toggle` | Open/close sidebar | Shell-native tmux split + option writes on open; delegates to `qflow close` on close |
| `sidebar-focus-nav` | Move cursor up/down | Finds sidebar pane by title, `send-keys` arrow to the running TUI |
| `sidebar-focus-send` | Ship focus event to daemon | `socat` datagram to `focus.sock`; falls back to `qflow on-focus` |
| `sidebar-switch-last` | Toggle last-active pane | `send-keys` backtick to the running TUI |

---

## 3. Tmux Options

sidebar-go reads and writes global tmux options (`@tmux_sidebar_*`) for state persistence.

### Core options (required)

| Option | R/W | Purpose |
|--------|-----|---------|
| `@tmux_sidebar_enabled` | R/W | Master enable flag (0/1) |
| `@tmux_sidebar_main_pane` | R/W | User's last focused non-sidebar pane |
| `@tmux_sidebar_pane_w<windowID>` | R/W | Sidebar pane ID per window |
| `@tmux_sidebar_creating_w<windowID>` | R/W | Lock during sidebar creation |
| `@tmux_sidebar_ensure_w<windowID>` | R/W | `wait-for` mutex for atomic creation |

### Optional options

| Option | Purpose | Default |
|--------|---------|---------|
| `@tmux_sidebar_debug` | Enable debug logging | 0 |
| `@tmux_sidebar_scrolloff` | Scroll margin (rows) | 8 |
| `@tmux_sidebar_session_order` | Session sort order (CSV) | (none) |
| `@tmux_sidebar_hidden_sessions` | Hidden session names (CSV) | (none) |
| `@tmux_sidebar_focus_on_open` | Auto-focus sidebar on open | 0 |
| `@tmux_sidebar_layout_w<wID>` | Saved window layout for restore-on-close | (none) |
| `@tmux_sidebar_panes_w<wID>` | Saved pane IDs for restore | (none) |
| `@tmux_sidebar_badge_running` | Custom badge override | config.toml value |
| `@tmux_sidebar_badge_needs_input` | Custom badge override | config.toml value |
| `@tmux_sidebar_badge_done` | Custom badge override | config.toml value |
| `@tmux_sidebar_badge_error` | Custom badge override | config.toml value |

---

## 4. Tmux Control Mode

The daemon maintains a persistent `tmux -C attach-session` child for efficient query multiplexing and async event streaming.

**Connection:** `tmux -C attach-session -f no-output -S <socket>` where socket is derived from `$TMUX` env var.

**Subscribed notifications:**

| Event | Purpose |
|-------|---------|
| `%window-pane-changed` | Active pane moved within window |
| `%session-window-changed` | Session's current window changed |
| `%client-session-changed` | Client switched session |
| `%session-changed` | Session state changed |
| `%window-add` / `%window-close` | Window lifecycle |
| `%unlinked-window-add` / `%unlinked-window-close` | Unlinked window lifecycle |
| `%window-renamed` | Window renamed |

**Fallback:** If control mode is unavailable, queries fall back to `tmux` fork/exec.

---

## 5. Claude Code Hook Scripts

These scripts run as Claude Code hooks (configured in `~/.claude/settings.json`). Card status comes from the sidebar-feed mod and Claude Code's own sessions registry, not from a hook ([status-detection.md](status-detection.md)).

### Card title

No hook writes the card title. It comes from the sidebar-feed mod in `claude/mods/sidebar-feed/` ([status-detection.md](status-detection.md), step 0). A pane with no feed entry shows Claude's pane title.

### Running subagents (no hook)

The `🤖 N: type` card row comes from Claude Code's own per-agent meta files,
`~/.claude/projects/<cwd slug>/<sessionId>/subagents/agent-<id>.meta.json`
(`agentType`; `finished: true` once the agent ends). The cwd slug is the session
cwd with every non-alphanumeric byte replaced by `-`. sidebar-go scans the dir
only while the session's registry status is `busy` (a running subagent keeps it
busy) and caches finished metas. A stopped agent (TaskStop, Esc) never writes
`finished`; its `.jsonl` transcript ends with a `[Request interrupted by user]`
line instead, which also counts as ended. An unfinished agent whose transcript
has been quiet for 30 minutes is dropped too (crash).

### notify-attention.sh

**Hook event:** Notification (permission_prompt only)

**Output:** macOS notification via `alerter` binary. Click navigates to the Claude pane.

Not strictly a sidebar dependency - it's a standalone notification feature. It takes the pane from `$TMUX_PANE` and the current tool from the mod's `session/<sessionId>.json`.

---

## 6. Claude Code settings.json Configuration

The sidebar hooks are registered in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "Notification": [
      { "matcher": "permission_prompt", "hooks": [{ "type": "command", "command": "~/.claude/hooks/notify-attention.sh", "async": true, "timeout": 3 }] }
    ]
  }
}
```

---

## 7. UDS Sockets

| Socket | Path | Type | Purpose |
|--------|------|------|---------|
| `daemon.sock` | `~/.local/state/tmux-sidebar/daemon.sock` | STREAM | Client-daemon RPC and snapshot broadcast |
| `focus.sock` | `~/.local/state/tmux-sidebar/focus.sock` | DGRAM | Shell hooks send focus events (socat) |
| `<pid>.sock` | `~/.local/state/tmux-sidebar/sock/<pid>.sock` | DGRAM | Peer doorbell for cross-process wake |

---

## 8. Shared State Files

| File | Location | Format | Writer | Reader |
|------|----------|--------|--------|--------|
| `shared-state` | state dir | JSON | daemon, display clients | all clients |
| `shared-state.lock` | state dir | flock | sidebarstate.WithLock | sidebarstate.WithLock |
| `daemon.lock` | state dir | flock | daemon | daemon (election) |
| `width` | state dir | plain int | saveSidebarWidth | configuredSidebarWidth |
| `debug.log` | state dir | text | debugLog | operator |

---

## 9. Environment Variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `$TMUX` | Yes | Tmux server socket path (format: `socket,pid,session`) |
| `$TMUX_PANE` | Yes | Current pane ID |
| `$HOME` | Yes | Home directory for state and config paths |
| `$XDG_STATE_HOME` | No | Override state directory (default: `~/.local/state`) |
| `$XDG_CONFIG_HOME` | No | Override config directory (default: `~/.config`) |
| `$TMUX_SIDEBAR_STATE_DIR` | No | Explicit state directory override |
| `$QMUX_CONFIG` | No | Explicit config file path override |
| `$SIDEBAR_DEBUG` | No | Enable debug logging (set to 1) |

---

## 10. External Dependencies

| Binary | Required | Purpose |
|--------|----------|---------|
| `tmux` (>= 3.3) | Yes | Everything. Control mode, hooks, pane management |
| `git` | No | Git metadata on cards (branch, ahead/behind) |
| `socat` | No | Fork-free focus tracking via `focus.sock`. Falls back to Go binary |
| `jq` | Yes (for hooks) | JSON parsing in hook shell scripts |
| `alerter` | No | macOS notifications. Only for notify-attention.sh |

---

## Degradation Without Hooks

sidebar-go works without Claude Code hooks, but with reduced functionality:

| Missing hook | Impact |
|-------------|--------|
| notify-attention.sh | No macOS notifications |

The sidebar's core tree display (sessions, windows, panes, git info, basic status via terminal scan) works with zero hooks configured.
