# sidebar-rust

Rust TUI client for sidebar-go. Renders the same card layout using ratatui (crossterm backend). Display-only - all engine logic (context collection, git watch, usage tracking) stays in the sidebar-go daemon.

## Architecture

```
sidebar-toggle (bash)
  |
  v
qflow display          # thin launcher, checks @tmux_sidebar_client
  |
  |  @tmux_sidebar_client == "rust"
  v
syscall.Exec(sidebar-rust)  # replaces Go process with Rust binary
  |
  v
sidebar-rust                 # ratatui TUI, connects to daemon via UDS
  |
  v
qflow serve (daemon)   # single engine, pushes state snapshots
```

sidebar-rust connects to the daemon at `~/.local/state/tmux-sidebar/daemon.sock`. If no daemon is running, it spawns `qflow serve` from `~/.local/bin/qflow`.

## Install

```bash
make install-sidebar-rust
```

The Makefile builds, codesigns (adhoc), and atomic-installs to `~/.local/bin/sidebar-rust`. Enable in tmux:

```bash
tmux set -g @tmux_sidebar_client rust
```

Or permanently in `dot_tmux.conf`:

```
set -g @tmux_sidebar_client rust
```

## Model logos

On Ghostty or kitty (inside tmux: `allow-passthrough on`), the card context row draws a 2x1 logo before the model name: Claude for Opus/Sonnet/Haiku/Fable, Z.ai for GLM. The PNGs live in `assets/logos/` and are built into the binary (`src/ui/logo.rs`). They use kitty unicode placeholders. Uploads to a hidden tmux pane are lost, so the client re-uploads each time its window becomes visible or the pane gains focus. Other terminals show the plain model name.

## Pixel cards

Card mode `Pixel` draws each card as one kitty image with text holes for live values, configured under `[pixel]`.

## Auto-reload

sidebar-rust never re-execs itself. `make install-sidebar-rust` (and `make install`) end with `qflow reload`, which restarts each sidebar pane through tmux (`respawn-pane -k`), canary first, and stops if the new binary dies. On a daemon upgrade the client only reconnects. Details: [auto-reload.md](../sidebar-go/docs/auto-reload.md).

### Security note

Every respawned pane runs whatever binary sits at `~/.local/bin/sidebar-rust` without cryptographic verification. An attacker with write access to that path gets it run on the next `qflow reload`, pane restart or new window.

This is an accepted risk because:

- **Write access to `~/.local/bin/` already implies full account compromise.** The attacker could modify `.zshrc`, drop a LaunchAgent, replace `git`/`zsh`/`claude`, etc. Reload adds no new capability.
- **Elastic EDR scans every exec.** A replaced binary still goes through on-access analysis.
- **Adhoc codesigning has no real identity.** Verifying codesign would reject unsigned binaries but not a re-signed malicious one.

The real defense is filesystem permissions and endpoint protection on `~/.local/bin/`, not binary-level verification at start.

## Metrics

Every sidebar-rust process appends one line per minute to
`~/.local/state/tmux-sidebar/metrics-rust.log` (rotated to `.log.1` past 1 MB):

```
ts=1762830000 pid=24510 pane=%55 active=0 secs=60 cpu_ms=3 snapshot=40 tick=400 term=0 pixel=0 conn=0 draw=0
```

`cpu_ms` is user + system CPU in that minute (`getrusage`); the counts are main-loop
events by kind, plus `draw` (frames drawn). A line is written on the first event after
the minute is up, so a fully idle process writes nothing. Watch it with
`tail -f ~/.local/state/tmux-sidebar/metrics-rust.log`; one-off CPU stacks:
`sample <pid> 10`.

## macOS endpoint security (EDR)

Same rules as sidebar-go:

- **Do NOT strip the binary** (`strip`, `-C lto=fat`, etc.). Elastic EDR SIGKILLs stripped static binaries (exit 137). The unstripped binary is scanned but allowed.
- **Always install via `make install-sidebar-rust`** (not raw `cp`). The Makefile codesigns and atomic-renames so live sidebars hot-swap cleanly.
