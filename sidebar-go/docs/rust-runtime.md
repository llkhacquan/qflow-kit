# Rust Display Runtime

The interactive TUI is [`sidebar-rust`](../../sidebar-rust): ratatui on a crossterm
backend. It is display-only — every engine concern (tmux queries, git, context
collection, usage scanning) lives in the `qflow serve` daemon and arrives as
a `StateSnapshot` over a UDS stream. See [architecture.md](architecture.md).

This replaced a Go bubbletea runtime (`tea_*.go`, `render_*.go`, `display.go`),
all of which is deleted. Go keeps the daemon and the tmux hook subcommands; a bare
`sidebar-go` and `qflow display` both `execSidebarRust()`.

## Thread topology

Four threads, one direction of travel. `main` owns all UI state and never blocks
on I/O.

```
  ConnManager thread          terminal poll thread
  (connection.rs)             (event.rs, spawned by aggregator)
        │ ConnEvent                  │ AppEvent::Terminal
        │                            │ AppEvent::SpinTick (poll timeout)
        ▼                            │
  event_aggregator thread ───────────┤
  (event.rs)                         │
        │ AppEvent                   │
        ▼                            ▼
             main loop (main.rs::run)
             ├─ terminal.draw(...)  when needs_draw
             └─ IntentMsg ──────────► ConnManager thread ──► daemon
```

- **ConnManager** (`connection.rs`) dials `daemon.sock`, lazy-starts
  `qflow serve` if the dial fails, does the hello/welcome handshake, then
  loops: read a frame, forward it, drain the intent channel, write intents out.
  One thread does both directions because the socket carries a 50ms `READ_TIMEOUT`.
- **event_aggregator** (`event.rs`) merges `ConnEvent` and terminal events into one
  `AppEvent` channel, so `main` has a single `recv_timeout` to wait on.
- **terminal poll thread** blocks in `event::poll(150ms)`. An event becomes
  `AppEvent::Terminal`; a timeout becomes `AppEvent::SpinTick`. The tick is
  therefore a *poll timeout*, not a timer — a busy pane emits fewer ticks.
- **main** (`main.rs::run`) is the only mutator of `InputState` / `last_snapshot`.
  Mutations that must reach peers leave as `IntentMsg` on `intent_tx`.

## Draw gating

`terminal.draw` clones the snapshot and re-renders every card, so the loop draws
only when something changed:

- `needs_draw` is set by every state-changing `AppEvent` and cleared by the draw.
- `window_active` is derived from `snap.state.active_window == my_window_id`. A
  sidebar in a window the user isn't looking at gets **zero frames** — no draw, no
  snapshot clone. Snapshots still arrive and update state; only the render is
  suppressed. See [visibility-gating.md](visibility-gating.md).

## Cadence

Everything periodic hangs off `SpinTick` (≤150ms):

| Thing | Cadence | Notes |
|-------|---------|-------|
| Spinner frame | every tick | `spin_frame.wrapping_add(1)`, drives running-pane animation |
| Blink (needs-input pulse) | every 3 ticks (~450ms) | `blink_on = (spin_frame / 3) % 2 == 0` |
| CPU% footer | ≥500ms | `CpuTracker::update` self-throttles via `getrusage` |
| Binary mtime check | every 30 ticks (~4.5s) | newer mtime → break loop → `syscall.Exec` self. [auto-reload.md](auto-reload.md) |
| Config mtime check | every 30 ticks | reloads `[effects]` params unless the tuner is open |

There is no separate blink timer and no separate watcher thread — one tick drives
all of it, and the tick costs nothing when nothing animates because `needs_draw`
stays false while `window_active` is false.

## State ownership

The daemon is authoritative for rows, status, git, and usage. The client owns its
own view:

- **cursor** — mirrored from the snapshot only while the pane is *unfocused*. A
  focused client owns its cursor and publishes moves as `ACTION_CURSOR` intents.
- **viewport offset / pinned** — purely local; adopted from the snapshot only on
  the very first load (before any cursor exists).
- **hidden panes, card-mode overrides, search, tuner** — local, never round-trip.

`focus_cursor_pane` / `switch_to_last_active` additionally write cursor+active
straight into the shared-state file (flock + atomic rename) and ring the UDS
doorbell, because the daemon needs to know before its next tick.
See [shared-state-sync.md](shared-state-sync.md), [ipc-uds-notify.md](ipc-uds-notify.md).

## Failure screens

`last_snapshot == None` means we have nothing to render, so the loop shows one of
three placeholders instead — and quit (`q`, Ctrl+C) is handled *outside* the
snapshot gate, or the pane could only be killed from outside:

| Condition | Screen |
|-----------|--------|
| No connection yet | `Connecting to daemon... ⠹` |
| Connected, no snapshot | `Waiting for snapshot... ⠹` |
| `ProtoMismatch` | `proto mismatch: client N, daemon M / rebuild: make install / q to quit` |

`give_up_waiting` exits after 10s with neither a snapshot nor a fatal screen. A
fatal screen *suppresses* the deadline on purpose: the pane stays up until
`make install` ends with `qflow reload`, which respawns it through tmux.
The client never execs itself ([auto-reload.md](auto-reload.md)).

## File layout

| File | Responsibility |
|------|----------------|
| `main.rs` | Thread wiring, the loop, draw gating, footer composition, `CpuTracker` |
| `connection.rs` | Dial + lazy-start, handshake, `Framer`, intent writeback, mismatch outcome |
| `event.rs` | `AppEvent`, terminal poll thread, aggregator |
| `input.rs` | `InputState`: key/mouse state machine, workspace filter, direct shared-state writes |
| `state.rs` | `StateSnapshot` / `Row` / `SharedState` deserialization, `KIND_*` |
| `protocol.rs` | `PROTO_VERSION`, `MSG_*`, `ACTION_*`, `Envelope` (mirrors Go `protocol.go`) |
| `config.rs` | `[effects]` param load/save in `~/.config/qmux/config.toml` (`toml_edit`, preserves the rest) |
| `ui/cards.rs` | `SidebarWidget`, `RenderState`, `ensure_cursor_visible` |
| `ui/decorators.rs` | Status → style mapping, border labels |
| `ui/styles.rs` | `Theme`, Catppuccin palette, rainbow march |
| `ui/spinner.rs` | Braille spinner frames |
| `ui/text.rs` | `char_width` / `visible_width` / `truncate_to_width` (the one width impl) |
| `ui/wrap.rs` | `wrap_rows`: splits the daemon's unwrapped rows to this client's width |
| `ui/menu.rs`, `ui/context_menu.rs` | Workspace menu, right-click menu |
| `ui/search.rs` | Match finding + next-match cursor |
| `ui/tuner/`, `ui/pet.rs` | Style presets (spinners, colors, card modes), demo card, ASCII pets (3-line frames per status) |

## Pitfalls

- **`PROTO_VERSION` and the `MSG_*`/`ACTION_*` constants are hand-mirrored** from
  Go. Drift is silent at runtime: a stale version leaves every client on the mismatch screen,
  a stale tag makes the daemon drop intents. `sidebar-go/protocol_test.go` parses
  `protocol.rs` and fails the Go build on drift. Bump both sides together.
- **Don't use `BufRead::lines()` on the daemon socket.** With a read timeout, a
  timeout mid-frame drops the partially-buffered bytes along with the error, so
  the tail of a large snapshot is lost and the next line starts mid-JSON.
  `Framer` keeps its buffer across timeouts. This failed silently — snapshots just
  stopped arriving.
- **Don't reap a peer doorbell socket on any send error.** An unbound-datagram
  `send_to` returns `WouldBlock` when the receiver's buffer is full; unlinking
  there cuts a live listener out of the mesh. Only `NotFound` / `ConnectionRefused`
  mean the owner is gone.
- **Pane titles are free text.** tmux `-F` output is split on `\x1f` (`TMUX_FS`),
  never `|`. Matches `tmuxFS` in `sidebar-go/tmux.go`.
- **Each `tmux` exec costs ~230-600ms** under endpoint security. Batch with
  `tmux a \; b \; c` (see `focus_cursor_pane`) or drop the exec entirely — bare
  `list-panes` already resolves to `$TMUX_PANE`'s window.

## Row wrapping

The daemon serves every sidebar at once and their panes can differ in width, so
it emits one row per logical field, unwrapped. `ui/wrap.rs::wrap_rows` splits
them to this client's `viewport_width`. It runs inside `filtered_rows`, not the
widget: the viewport offset, search matches, and click-to-row all address rows
by index, so they must see exactly what the renderer draws.

Go's `--dump-render` has no client to wrap for, so it runs its own mirror,
`sidebar-go/rendering.go::wrapRows`. The two must stay in step.

## Open follow-ups

- Click-on-press only; watch for clicks eaten by tmux focus changes.
