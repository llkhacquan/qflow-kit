# Visibility Gating

The "game-engine" pattern, split across two processes: the daemon always ticks,
a display client only paints when its tmux window is the one on screen.

## Why

A fleet is one display client per window with the sidebar enabled — commonly 5-10
processes, of which exactly one is visible. `terminal.draw` clones the whole
snapshot and re-renders every card; doing that in a window nobody is looking at
buys nothing, because tmux replays only the latest frame on the visibility flip.

There is no data-plane cost to gate on the client side: clients hold no engine.
The daemon does the single `loadTree` regardless of who is watching
([architecture.md](architecture.md)).

## Who decides

`sharedState.ActiveWindow` (`active_window` on the wire) is the tmux `window_id`
the user is looking at. Two writers, in priority order:

| Writer | When | File |
|---|---|---|
| `trackFocus` via the `on-focus` hook / `focus.sock` | every pane, window, session switch | `commands.go` → `writeSharedCursorActive` |
| `reloadTree`'s correction pass | every engine reload (1s tick + control notifications) | `daemon.go` → `attachedTerminalWindow` |

The correction pass exists because focus hooks can fire *in a control-mode
client's context* — the daemon's own `tmux -C` conn, or an orphan from a prior
re-exec. That pins `ActiveWindow` to a window the user is not viewing, and the
window stays `window_active` within its own session, so a per-session membership
check cannot tell it apart from the right one. Only the attached terminal's own
current window can. `attachedTerminalWindow` excludes control-mode clients and
takes the most-recently-active real terminal; `lastActiveWindows` membership is
the fallback for the all-detached case.

Get this wrong and the *visible* sidebar sees `window_active == false` and
freezes. That is the failure this pass is here to prevent.

## Who obeys

`sidebar-rust`, in `main.rs`:

```rust
fn window_is_active(my_window_id: &str, active_window: &str) -> bool {
    my_window_id.is_empty() || active_window.is_empty() || active_window == my_window_id
}
```

Unknown id on either side means we cannot tell, so assume visible: a redundant
repaint is cheaper than a frozen pane.

| Event | Hidden behavior |
|---|---|
| `Snapshot` | `input_state` updates, `last_snapshot` replaced. **No draw.** |
| `SpinTick` | `spin_frame` still advances, binary/config mtime still checked. **No draw.** |
| `Terminal` (key, mouse, resize, focus) | Always draws. A hidden client receives no user input by construction; a resize is the exception, and it must repaint. |

`spin_frame` advancing while hidden is deliberate: the rainbow-comet phase stays
continuous across the flip, so no re-snap is visible when the user switches back.

## Edge: the pane moved to another window

`my_window_id` is read once, at startup, from `tmux display-message -t $TMUX_PANE
'#{window_id}'`. `join-pane` and `break-pane` move the sidebar pane to a
*different* window, and the stale id then gates every later frame against a
window this pane no longer lives in — permanently frozen.

Two re-read triggers, chosen so a hidden client costs zero tmux execs:

1. **On `Resize`.** Moving a pane between windows always changes its geometry, so
   this fires even while hidden — the only signal that does.
2. **On the active→hidden flip.** One exec per window switch, in the single client
   that just lost visibility. A pane still visible never re-reads.

Re-reading on every snapshot would be correct and would also put a tmux exec on
the fleet's hottest path; see the fork-rate constraints in
[auto-reload.md](auto-reload.md).

## Why not gate on pane focus

Keyboard focus is not visibility. The user works in nvim or a terminal pane in
the same window all the time — the sidebar is on screen, just unfocused. Gating
on focus would freeze the animation the moment the user starts typing next to it.

## Pitfalls observed

- **Do not gate state mutation, only the draw.** Stop advancing `spin_frame` or
  applying the snapshot while hidden and the flip paints a stale frame.
- **`active_window == ""` must mean visible, not hidden.** An empty field on a
  fresh state file would otherwise blank the entire fleet.
- **A control-mode client is not a terminal.** Any code deriving "the window the
  user sees" from `list-clients` must filter `#{client_control_mode}`.
