# flow scripts

Shell tools, linked into `~/.local/bin/` by `make install` (`install-links`). Paths are relative to the repo root.

## wt

Git worktree + tmux workspace manager. Creates worktree at `<repo>/worktree/<name>` on branch `<prefix>/<name>` (prefix: `$WT_BRANCH_PREFIX`, else `git config user.name`), replicates current tmux layout into new window. Supports `--task <file>` to copy a TASK.md and auto-start claude with it.

- `wt here` hands the pane to a fresh claude and carries the task list across by copying `~/.claude/tasks/<session>/` into a minted `--session-id`. It also starts claude with `QBOARD_FROM=<old session id>` so the qboard mod carries the question board ([qboard](qboard.md)); the `wt new -s` fork does the same.
- `wt restart` resumes the same session id, so tasks survive on their own.
- `wt restart [args]` passes extra args to the new claude. Each `-x`/`--flag` must be in `claude --help`, and a bare word must be the value of the flag before it; this is checked before the old claude stops, so an unknown flag (`--cwd`) or a stray word (it would become the new claude's first prompt) is an error and the claude keeps running. The cwd never changes on restart (the transcript is keyed by it). `wt here` also respawns in the session's registry cwd, not the Bash cwd an earlier `cd` moved; `wt here --cwd DIR` starts the fresh session in DIR instead (checked before the old claude stops), the only way to move a session's work to another folder.
- `wt sleep [--for 30m] [--gh "<gh-wait flags>"] [--prompt T]` stops this claude and leaves a ~15 MB `qflow sleep` in the pane; a timer, gh-wait condition, `SendMessage`, qboard answer or the input line resumes the same session there. [session-sleep](session-sleep.md) `qflow hibernate` (launchd, every minute) does it from outside with `wt sleep --terminal tN --sid S` for sessions that only waited on one gh-wait for 10 min: [auto hibernate](session-sleep.md#auto-hibernate).
- `new`, `here` and `restart` keep the current pane's backend (claude or qlaude, read from the old claude pid's `--model` arg via `ps -o args=`: an `@cf/` model = qlaude); `-b claude|qlaude` switches.
- `wt new -m <model>` picks the new claude's model, and the model picks the backend: `@cf/*` runs `QLAUDE_MODEL=<model> qlaude`, anything else `claude --model <model>` (qlaude's 1M context cap would be wrong for a claude model). Example: `wt new fix-x -t brief.md -G qflow -m sonnet` for a simple, spec-heavy follower task.
- `wt switch` is `wt restart` on the other backend: stops this claude and resumes the same session on qlaude (or claude). Switching to qlaude uses the default `QLAUDE_MODEL`.
- `qlaude` is not in the kit: bring your own launcher on `PATH` (runs `claude --model @cf/<model>` through a proxy). Without it, every path that would start qlaude stops with "qlaude not found".
- `wt move tmux <session> | herdr <space> [<pane>|<sid>] [-- <claude args>]` moves a claude session to a new tmux window or Herdr tab, in the background. The source is this pane's claude, a pane id (`%N`, `tN`) or a session id (live pid from the registry; a Herdr terminal is found by walking `hc ls` + `hc get`). The target is always named: a tmux session, or a Herdr space name or id. The new tab runs `wt __move-stop <pid> <old pane>; <backend> --resume <sid>` in the session's registry cwd (a transcript is keyed by cwd): it stops the old claude (three SIGTERMs), closes the old pane or tab, then resumes. Flags carry over as in `restart`. The session id stays, so `qflow role`, qboard and tasks need no handoff. A follower moved into tmux gets `@wt_group` and goes after its group's windows.
- `wt rm -y` is the form a claude runs to finish its own worktree: no prompt, refuses a dirty tree (untracked `TASK.md`, `HANDOFF.md`, `RULES.md`, `FOLLOW-STATUS.md` do not count), deletes the branch only when it is merged into the default branch, then stops the claude in that window through the tmux server before removing the worktree. Every `wt rm` path then points a Herdr mod link (`$HERDR_DIR/mods/*`, default `~/.config/herdr-app`) that led into the removed worktree back at the main checkout.
- `wt new` (every mode) opens a window with one pane, the claude pane; there is no shell pane beside it.
- `wt new <name> -t <brief> -G <group>` starts a follower for a lead/follow group: `TASK.md` line 1 is `Group: <group>`, claude starts with `/follow`, and the window opens in the background (focus stays on the leader) and moves right after the group's last tmux window. Placement moves never change focus: `tmux-place-window` and the group move pass `move-window -d` for a background window. `wt new -G` tags the window `@wt_group <group>`; placement finds followers by that tag (they need no registered claude yet), so spawns land in order after the leader's window. The group beats repo blocks: a follower whose worktree is in another repo than the leader still moves next to the group. `wt here` respawns the pane in the same window, so the tag stays. `-G` needs `-t` and cannot mix with `-s`. Details: [lead-follow](lead-follow.md).
- `wt reorder [<group>]` does the same placement for a window that already exists: a session that joined a group with `/follow <group>` runs it to tag its window `@wt_group` and move it after the group's last window. No group => the one `qflow role show` says this session follows.
- When `qflow` is on `PATH`: `wt here` always passes a new `--session-id` and runs `qflow role handoff <old> <new>`, so a leader or follower keeps its role; both `wt rm` paths and `wt close` run `qflow role none` for the pane's session. `wt rm <name>` picks the window by its `@wt_name` tag (or name) and a pane inside that worktree, so a same-named worktree in another repo is never touched.

- Herdr (no `$TMUX`, `HC_TERMINAL_ID` set): `new`, `here`, `restart`, `switch`, `rm -y` and `close` work through [`term`](#term). The claude pid comes from `hc get <tN>` (`.pid`, then the same process-tree walk). `new` opens a Herdr tab running the claude command (`--focus` unless `-G`); no `@wt_group` placement or `qflow ensure`, those are tmux only. `here`/`restart`/`switch` run `term respawn --before 'wt __stop <pid>'`: the new claude runs in the same terminal and pane once the old one is stopped (three SIGTERMs, as in tmux), so the tab layout and focus do not change. `new -s` finds the session through this terminal's claude pid. `rm -y` run from the worktree's own tab (its claude's cwd is inside the worktree) opens a background helper tab running `wt __rm-herdr`, which stops the claude, releases roles, removes the worktree and closes both tabs; on failure the helper tab stays open with the error. Apart from `new` without `-G`, no `wt` verb moves Herdr focus: background tabs, splits and kills of a tab that is not focused leave the shown space, tab and focused pane as they were. If this tab's claude has no registry entry (cwd unknown), `rm -y` refuses and removes nothing. `close` in the main checkout pulls master as in tmux, then opens a background helper tab running `wt __close-herdr <tN>`, which stops this tab's claude, releases its role and closes both tabs. `rm` from elsewhere leaves Herdr tabs alone.

Lives in `bin/wt` (sources `bin/lib/log.sh`). Tests: `bin/tests/wt-carry-tasks.test.sh`, `wt-rm.test.sh`, `wt-backend.test.sh`, `wt-qboard-from.test.sh`, `wt-qrole.test.sh` (needs `make build-qflow`), `wt-herdr.test.sh` (fake `hc` and `herdr-app`); `make test-scripts` runs them all.

## qflow role

Lead/follow roles for Claude sessions: who leads a group, who follows it. A subcommand of the `qflow` Go binary (`internal/role`). State in `~/.local/state/qrole/`, writes under `flock(2)` on `<file>.lock`. `qrole lead [group] [--force] | follow <group> | none | show | leader | followers | ls [group] | handoff <old> <new>`; the caller's session comes from `$CLAUDE_CODE_SESSION_ID`. Exit codes: 1 role conflict, 2 usage or setup, 3 lock busy, 4 file changed (rerun). Contract and flows: [lead-follow](lead-follow.md).

Tests: `go test ./internal/role` and `bin/tests/qrole.test.sh` (black-box, runs `.bin/qflow role`; `QROLE_BIN` picks another `qflow` binary).

## pane-peek

`pane-peek <target> [-n <lines>] [--png [path]] [--transcript]` shows what a tmux pane displays (or, for a desktop-app session, its transcript), so nobody has to ask "what does your screen show".

- Target: pane id (`%207`), claude pid, claude session id or unique prefix (both resolved through the `tmux` field of `~/.claude/sessions/<pid>.json`; `PANE_PEEK_SESSIONS_DIR` overrides the dir), or session `name` (as `ListAgents` shows it), or `session:window` / window name (first pane not titled `Sidebar`). No match or an ambiguous prefix exits 2.
- Default prints the visible text (`term read`: `capture-pane -p` or `hc read`); `-n N` adds N scrollback lines. The resolved pane id goes to stderr.
- Herdr: a `tN` target is read through `hc` (checked after window names, so a tmux window called `t5` wins). A session whose record has no `tmux` field but whose sidebar feed (`<state>/tmux-sidebar/session/<id>.json`, `PANE_PEEK_FEED_DIR` overrides) has `hcTerminal` resolves to that terminal. `tN --transcript` finds the session through the feeds, counting only sessions still in `~/.claude/sessions`. `--png` on a Herdr terminal exits 3.
- A session with no `tmux` field (desktop app), or any target with `--transcript`, prints the last N transcript entries instead (`-n`, default 20; `PANE_PEEK_PROJECTS_DIR` overrides `~/.claude/projects`): `user:`/`assistant:` text, `tool <name>: <input, 160 chars>`, `result: <first line>`; thinking is skipped. `--png` on such a session exits 3 and points to `desktop-drive`.
- `--png [path]` screenshots the Ghostty window (`screencapture -l`, window id from CGWindowList via `swift -e`) and prints the png path (default a file under `$TMPDIR`). It never switches the tmux window or steals focus: it exits 3 when the pane's window is not current in an attached client, or when several Ghostty windows are on screen and the right one is unknown.

Lives in `bin/`. Test: `bin/tests/pane-peek.test.sh` (text, resolution and transcript with fixtures, Herdr through a fake `hc`; PNG needs a GUI).

## term

`term <verb>` runs one terminal action on tmux or Herdr, so a tool works in both. Verbs: `backend`, `new-tab [--name N] [--cwd DIR] [--focus] [--tmux-session S | --herdr-space ID] [CMD]`, `read ID [-n LINES]`, `send ID TEXT` (types the text, then Enter), `respawn ID [--cwd DIR] [--before CMD0] CMD`, `kill ID`. `new-tab` and `respawn` print the id now running the command; CMD is a shell string.

- Backend: `$TMUX` set => tmux, else `HC_TERMINAL_ID` set => Herdr, else exit 1. tmux started inside Herdr inherits `HC_TERMINAL_ID`, so `$TMUX` is checked first.
- An id picks its own backend: `%N` is a tmux pane, `tN` a Herdr terminal. So a tool inside tmux can read a Herdr terminal and the other way round.
- `new-tab` opens in the background unless `--focus` (tmux `new-window -d`, Herdr `tab.new --focus false`). In Herdr the tab goes to the caller's space (the one holding `$HC_TERMINAL_ID`), not the space on screen. `--tmux-session` / `--herdr-space` open in that mux and session or space instead, from either mux or none.
- Herdr has no respawn, and a new pane relayouts the tab, so `respawn` works in place and prints the same `tN`. It writes CMD (with `cd DIR &&` for `--cwd`) to `~/.local/state/term/respawn/<tN>` (`$XDG_STATE_HOME` if set) and starts `--before CMD0` detached, so CMD0 can stop the program that called `term` (the old claude). Once that program exits, the terminal's zsh runs a `precmd` hook from `herdr/shell/term-respawn.zsh` (sourced from `~/.zshrc`) that deletes the file and, if it is under 60 s old, `exec`s CMD in a login shell that ends in a login shell. Herdr runs every terminal program as `zsh -lic ...; exec zsh -li`, so a shell is always there to pick it up. A shell started before the hook existed has no hook: there the old program stops and nothing starts. A file older than 60 s (its program never exited, or the id came back after a Herdr restart) is dropped, not run. tmux: CMD0 runs, then `respawn-pane -k`.
- `read` with `-n N` adds N history lines above the screen on both backends (`capture-pane -S -N`, `hc read --lines N`).

Lives in `bin/term`. Test: `bin/tests/term.test.sh` (fake `tmux`, `herdr-app` and `hc` on `PATH`, checks the exact calls per backend).

## herdr-claude-resurrect

Brings claude back in Herdr terminals after a core loss (reboot, logout, core crash), the Herdr side of what `tmux-resurrect-hook` does for tmux. A lost kept terminal comes back with the same address and labels, but runs a fresh `$SHELL -l` in its last folder; this script puts `claude --resume <sid>` back into that shell.

- `herdr-claude-resurrect hook`: claude `SessionStart` / `SessionEnd` hook. Start labels the terminal `claude.sid=<sid>` and `claude.model=<@cf model or empty>` (read from the claude process args). End clears both only on a user exit (`reason` `prompt_input_exit` or `logout`): a SIGTERM or SIGHUP at logout or core loss ends with `other` and keeps them. No-op outside Herdr or inside tmux.
- `herdr-claude-resurrect resume-cmd [shell pid]`: prints `claude --resume <sid>` or `QLAUDE_MODEL=<model> qlaude --resume <sid>`, and clears the labels (one try per loss). The session's `qflow sleep` record (`~/.local/state/qflow/sleep/<sid>.json`) has a dead pid => prints the `qflow sleep` line that puts it back to sleep with the saved flags (`docs/session-sleep.md`, Limits). That record's timer ran out, or a `qflow gh-wait` record (`waits/<sid>-<pid>.json`) has a dead pid => the resume gets a fixed prompt, so a turn runs and claude reads the `rearm-waits` note. Prints nothing unless the shell is the terminal's own program (`hc get .pid`), its argv is a bare `[<shell>, "-l"]` (a recovery shell, not the `-lic` wrapper Herdr starts claude in), the label is set, and no live claude in `~/.claude/sessions/` holds that sid (pid alive with the same `procStart`, e.g. moved to tmux).
- Every `resume-cmd` decision goes to `~/.local/state/qflow/logs/herdr-claude-resurrect-YYYY-MM-DD.log` (hc get failed with its error, not a recovery shell, no label, sid live elsewhere, slept again, resumed with or without the rearm prompt). When `hc get` fails or the sid already runs elsewhere it also prints a one-line hint on stderr, so a recovery shell that stays plain says why instead of leaving up-arrow history as the only way back. Stdout stays only the command to eval.
- `herdr/shell/term-respawn.zsh` calls `resume-cmd` once, from the first `precmd`, and evals the result, so the user lands back at a prompt when claude exits.
- Hooks live in `~/.claude/settings.json` (not in the repo):
  `"SessionStart": [{"matcher": "*", "hooks": [{"type": "command", "command": "\"$HOME/.local/bin/herdr-claude-resurrect\" hook", "timeout": 5}]}]`, same entry under `"SessionEnd"`.

Test: `bin/tests/herdr-claude-resurrect.test.sh` (fake `hc`, a `claude`-named parent for the hook). Live check without touching the user's terminals: `HC_SESSION=<name>` runs a separate core; `hc run --bg --keep -- claude`, then `hc server stop` + `hc server start` on it.

## sidebar-focus-send

`bin/sidebar-focus-send <pane> <window>`: the `after-select-pane` tmux hook. Sends `pane|window` to the daemon's `focus.sock` with `socat` instead of forking the `qflow` binary (an EDR scan per exec); falls back to `qflow on-focus` when the socket is not bound. `sidebar-go/sidebar.tmux` finds it next to the `qflow` binary. Needs `socat`.

## claude-lean

Headless `claude -p` with almost no context, on the normal interactive login: `--system-prompt` replaces the harness prompt, `--tools ""` drops every built-in tool schema, `--setting-sources ""` drops settings/hooks/CLAUDE.md, `--disable-slash-commands` drops skills, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` drops the cwd's auto-memory index. A "reply OK" call is ~600 in-tokens, vs ~33k for plain `claude -p`.

- `claude-lean [-m MODEL] [-s SYS | -S FILE] [-t TOOLS] [-P PLUGIN_DIR]... [-j] [PROMPT]`; the prompt comes from args or stdin.
- `-t "Read,Grep"` enables built-in tools; `-P <dir>` loads a plugin's skills (as `<plugin>:<skill>`) and enables `Skill`. With `-P`, `~/.claude/skills` and bundled skills come back too - the CLI has no flag to hide them.
- Lives in `bin/claude-lean`; `make install` links it.
- `-j` prints the raw JSON (usage, cost, duration). Without it, an error goes to stderr with exit 1.
- A `claude setup-token` OAuth token does not work for this: the org refuses it ("subscription access disabled").

## tmux-place-window

`after-new-window` hook. Moves a new window into its repo's block so repo windows stay contiguous, main worktree first: a main-worktree window lands after the last main window, a linked-worktree window at the block's tail (`repo, repo, wt-a, wt-b`). Repo identity comes from `git rev-parse --git-common-dir`, so linked worktrees group with their parent repo. Non-repo paths (home, `~/.config`) are left alone. The path of a window is the cwd of its first pane that is not the sidebar (`pane_title` = `Sidebar`); a window resolves `#{pane_current_path}` to its active pane, which is the sidebar (cwd `$HOME`) while it has focus. A sidebar-only window counts as not in a repo. It only runs on `after-new-window` and only moves the new window, so a follower `wt` placed next to its group in another repo's block stays there. It never lands a window right before a `@wt_group`-tagged window: it skips past that run, so a lead/follow group stays contiguous.

Lives in `tmux/tmux-place-window`; `make install` links it, the hook line is in the README. Test: `tmux/tests/tmux-place-window.test.sh`.

## tmux-isolated (tests)

`bin/tests/lib/tmux-isolated <cmd> [args...]` runs a test so it cannot reach the user's live tmux server. Every test that may start or call tmux runs under it:

- shell tests (`bin/tests/*.test.sh`, `tmux/tests/*.test.sh`) re-exec themselves through it on their first line;
- `sidebar-go` tests re-exec the test binary through it from `TestMain` (`main_test.go`);
- `sidebar-rust` tests run through it as the cargo runner (`sidebar-rust/.cargo/config.toml`), so `cargo test` run from `sidebar-rust` is covered (and `cargo run` too, which is not used). Cargo reads that config from the cwd up, not from the manifest dir: `cargo test --manifest-path sidebar-rust/Cargo.toml` from elsewhere runs unwrapped.

What it does: unsets `TMUX` and `TMUX_PANE`, points `TMUX_TMPDIR` at a fresh `/tmp/qflow-tmux-test.*` dir (so `-L <name>` and the default socket land there) and `TMUX_SIDEBAR_STATE_DIR` at `tmux-sidebar/` inside it (sidebar code under test writes the shared state there, not to the live sidebar's), and puts `bin/tests/lib/tmux-guard` first on `PATH` as `tmux`. The guard works out which socket a call targets (`-S`, `-L`, `$TMUX`, default) and refuses any socket in the live dir (`${TMUX_TMPDIR:-/tmp}/tmux-<uid>` at wrapper start) or the live `$TMUX` socket: exit 97 plus a line in the run's guard log. A call with no `-f` gets `-f /dev/null`, so a test server never loads `~/.tmux.conf` (resurrect and continuum there would restore the user's sessions and overwrite the real save). When the command exits, the wrapper kills every server left in its dir with `kill-server -S <socket>`, removes the dir, and fails the run if the guard log has a line, even when the test swallowed the error. Nested runs (a test running another test, or `cargo test` inside a wrapped run) reuse the outer one. A tmux binary called by absolute path bypasses the guard. Test: `bin/tests/tmux-isolated.test.sh`.
