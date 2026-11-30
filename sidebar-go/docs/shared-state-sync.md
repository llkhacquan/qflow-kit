# Shared State

A single JSON file under `~/.local/state/tmux-sidebar/shared-state`. It is **not**
the interactive sync path — the daemon pushes snapshots over `daemon.sock` for
that ([architecture.md](architecture.md)). What survives is the bridge between the
daemon and the short-lived processes that must mutate or read sidebar state
without linking the engine.

Historical note: this file used to carry a leader-election protocol, where the
sidebar in the visible window ran `loadTree` and every other instance read its
output. The daemon is now the permanent leader and the election is gone.

## Schema

`sharedState` in `helpers.go`. The daemon embeds it whole into `StateSnapshot`, so
every field here is also a wire field.

| Field | Meaning |
|---|---|
| `cursor` | highlighted card's pane id |
| `active` | focused tmux pane id — the source of truth, see `activePaneID()` |
| `active_window` | window_id the user is looking at; drives [visibility gating](visibility-gating.md) and the quiet-blue in-window frame |
| `last_active` | previous active pane; powers `switch-last` and the `◂` glyph |
| `rows` / `pane_rows` | rendered row list, and the focusable one-row-per-pane subset |
| `scrolloff`, `view_y_offset`, `view_pinned` | shared scroll position |
| `unread` | pane ids with unseen status transitions |
| `done_panes` | running→idle transitions not yet visited (unix millis) |
| `asked_panes` | subset of `done_panes` whose last message was a question |
| `running_panes` | running-start timestamps, for the elapsed-duration label |
| `hidden_sessions` | sessions hidden from the view |
| `ts` | `time.UnixMilli()` of the write |

**`ts` is not a heartbeat, on purpose.** The daemon stops rewriting shared state on
idle ticks, so a stale `ts` says nothing about liveness. `daemonAlive()` probes the
socket — and it must not take `LOCK_EX` on `daemon.lock`, which is the lock
`cmdServe` needs to win the election.

## Who writes

| Writer | What | Path |
|---|---|---|
| daemon `reloadTree` | `rows`, `pane_rows`, done/running ledgers, the `active_window` correction | in-process |
| daemon intent handlers | `hidden_sessions`, `view_*`, `done_panes` clears | in-process |
| `sidebar-notify` | `cursor`, `active`, `active_window` on every focus event | `sidebarstate.PatchCursorActive` |
| `qflow on-focus` | same, fallback when the lean helper isn't installed | `writeSharedCursorActive` |

Every write goes through `sidebarstate.WithLock` (flock) + atomic `tmp`-then-rename,
and fans a UDS doorbell to peers on the way out — see [ipc-uds-notify.md](ipc-uds-notify.md).

## Who reads

- The **daemon**, on doorbell or 1s safety tick: `readSharedState()` → snapshot →
  broadcast. This is how a hook helper's focus write reaches every display client.
- **`cmdWindowName`**, synchronously, on every tmux status-bar redraw, with no
  listener running. It is the reason the file cannot be replaced by an in-memory
  daemon field.
- **`activePaneID()`**, which prefers `sharedState.Active` and falls back to the
  `@tmux_sidebar_main_pane` tmux option only on cold start. Five call sites used to
  fork tmux to read that option; now they read the file.

User-action writers still dual-write `@tmux_sidebar_main_pane` defensively for any
external consumer. Those paths are not latency-sensitive.

## Write dedup

`writeSharedCursorActive` short-circuits when nothing changed:

```go
winSame := activeWindow == "" || s.ActiveWindow == activeWindow
if s.Cursor == cursor && s.Active == active && winSame {
    return
}
```

tmux fires 5+ focus hooks per pane switch (`after-select-pane`,
`after-select-window`, `client-session-changed`, `client-focus-in`,
`session-window-changed`). Each one writes. Without the dedup that is 5+ doorbells
and 5+ daemon reloads per switch. An empty `activeWindow` means "caller doesn't
know" and leaves the stored value untouched — a sidebar nav action must not clobber
the user's real window.

Dedup also promotes `Active` → `LastActive` exactly once per genuine transition,
which is why `last_active` is stored rather than derived: peers deriving it locally
diverged depending on startup order.

## Race safety

- flock (`WithLock`) serializes read-modify-write across processes.
- `tmp` + `rename` makes every read see a whole file, never a torn one.
- The daemon re-reads the *entire* file on any doorbell; there is no partial-update
  path to get wrong.

## Implementation

| File | Symbol | Responsibility |
|------|--------|----------------|
| `helpers.go` | `sharedState`, `readSharedState`, `writeSharedState` | schema + delegation to the internal pkg |
| `helpers.go` | `writeSharedCursorActive` | dedupped cursor/active/window patch, `LastActive` promotion |
| `helpers.go` | `activePaneID` | shared state first, tmux option as cold-start fallback |
| `internal/sidebarstate` | `Dir`, `FilePath`, `WithLock`, `ReadRaw`, `WriteRaw`, `PatchCursorActive` | the file itself, shared with `sidebar-notify` |
| `daemon.go` | `watchSharedState`, `reloadTree` | doorbell listener; publishes rows back into the file |
| `commands.go` | `cmdOnFocus`, `cmdWindowName` | out-of-process writer and reader |

## Pitfalls observed

- **Set `@tmux_sidebar_main_pane` before `select-pane` in a chained focus command**,
  never after — the hooks `select-pane` fires read the option, and a stale value
  defeats `trackFocus`'s early-return. Cost of getting it wrong: ~50 extra tmux
  execs per click.
- **`active_window == ""` means "unknown", not "no window".** Treat it as visible.
- **Don't add a liveness check on `ts`.** See above.
