# IPC: UDS Datagram Doorbell

A 1-byte wake-up datagram, sent by whoever writes the shared-state file to
whoever is listening. Distinct from `daemon.sock`, which is a **stream** socket
carrying snapshots and intents — see [architecture.md](architecture.md), "Two UDS
layers". Do not conflate them.

Today the doorbell has exactly one listener: the daemon.

## Why

Shared-state writes come from short-lived out-of-process helpers (`sidebar-notify`
on every focus event). The daemon must re-read the file promptly, and it has two
ways to learn that it changed:

- **fsnotify.** Correct, but macOS kqueue occasionally drops bursty Create/Rename
  events, and a rename swaps the inode out from under a path watch.
- **A datagram.** Sent by the writer itself, after the rename lands. No kernel
  event coalescing to lose.

The daemon takes the datagram, and falls back on its 1s safety tick rather than
running a second fsnotify watcher (which in the old runtime would have dragged in
bubbletea `Cmd` plumbing for no gain).

## What

One `unixgram` socket per listener, keyed by PID:

```
~/.local/state/tmux-sidebar/sock/<pid>.sock
```

A datagram on it means: **shared-state may have changed; re-read it.** The payload
is a single reserved byte (`0`). Receivers do not inspect it — the file is the
source of truth, the doorbell only says "look".

Best-effort by design. A dropped datagram costs at most one safety-tick interval
of staleness.

## How — listener

```
sidebarstate.ListenUDS(out chan<- []byte) *net.UnixConn
    1. mkdir -p <state>/sock (0700)
    2. unlink any stale <self-pid>.sock
    3. net.ListenUnixgram
    4. goroutine: ReadFromUnix → out (drop when full)
       defer Close + os.Remove
```

`daemon.go:watchSharedState` pumps that channel into a bare `struct{}` ping, which
schedules a re-read + `markDirty`. Bind failure is not fatal: one debug line, and
the daemon runs on its safety tick alone.

## How — sender

```
sidebarstate.NotifyPeers(event []byte)
    for each <pid>.sock in the socket dir:
        pid == self             → skip
        kill -0 pid fails       → unlink the stale socket, continue
        DialUnix + 20ms write deadline + Write + Close
```

Wired at exactly one place: the tail of `WriteRaw` (the shared-state write). Every
in-tree writer therefore fans a doorbell automatically, with no call-site changes.

Socket lifecycle:

| Event | Cleanup |
|---|---|
| listener exits cleanly | `defer os.Remove(path)` |
| listener SIGKILLed | file remains; the next `NotifyPeers` unlinks it on liveness-probe failure |
| PID reuse before cleanup | tiny; the `kill -0` probe plus a 20ms write deadline bound the damage |

## Cost

~1ms per listener. With one listener (the daemon) the doorbell is free; the design
tolerates a fleet because it predates the daemon, when every window's sidebar
listened.

End-to-end, pane switch → `sidebar-notify` write → doorbell → daemon reload →
snapshot broadcast → visible repaint: **~10ms**. It was ~250ms when the focus hook
forked the fat `sidebar-go` binary, and ~25ms with a stopgap fork still in place.
The win came from `sidebar-notify` being a ~15ms-boot binary linking only stdlib
and `internal/sidebarstate`, and from migrating the active-pane read off a tmux
fork onto `sharedState.Active`. The focus-hook hot path is now zero-fork.

## Non-goals

- Replacing the shared-state file. It stays the source of truth.
- Typed events. An envelope (`byte(eventType) | payload`) was sketched — `focus`,
  `exit`, `claim` — and never built. No consumer. The reserved first byte is the
  only trace left.
- Reliable delivery. Datagrams are best-effort; the safety tick backstops.
- Cross-host IPC. UDS, local by construction.

## Implementation

| File | Symbol | Responsibility |
|------|--------|----------------|
| `internal/sidebarstate` | `SocketDir`, `SocketPathForPid`, `ListenUDS`, `NotifyPeers`, `Doorbell` | the whole layer, shared by `sidebar-go` and `sidebar-notify` |
| `internal/sidebarstate` | `WriteRaw` | calls `NotifyPeers` after the rename |
| `daemon.go` | `watchSharedState` | the one listener; pings the reload loop |
| `sidebar-notify/main.go` | — | lean focus helper: patch cursor/active, ring the doorbell, exit |

## Pitfalls observed

- **`daemon.sock` (stream) ≠ `sock/<pid>.sock` (datagram) ≠ `focus.sock` (datagram,
  fixed path).** Three sockets, three jobs.
- **Ring the doorbell *after* the rename**, never before: a listener that re-reads
  on the bell must find the new bytes.
- **A liveness probe cannot be atomic.** `kill -0` can succeed and the process die
  before `Write`. The write deadline is the answer, not a lock.
