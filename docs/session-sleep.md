# Session sleep

A claude session that only waits (a lead heartbeat, `qflow gh-wait --pr N`, a talk session nobody uses right now) keeps a 300-650 MB process alive. `wt sleep` stops that claude and leaves a ~15 MB `qflow sleep` process in its pane. When a wake condition fires, the sleeper execs `claude --resume <sid>` in the same pane: same session id, same name lookup, same qrole member, same qboard board.

```
wt sleep [-n] [--for 30m] [--gh "<gh-wait flags>"] [--prompt "<note to self>"] [--terminal tN --sid S [--idle-since MS]]
```

Run it from inside the claude session (Bash tool) or type `/wt sleep`. It needs tmux or Herdr: it reuses the `wt restart` respawn path, so plain Ghostty and the desktop app are refused.

`--terminal tN` sleeps the claude in that Herdr terminal from outside it, e.g. from a launchd job (`qflow hibernate`); no `HC_*` env is needed. `--sid S` makes it refuse unless that terminal's claude runs session `S`, so a terminal that changed hands since the caller looked is left alone. `--idle-since MS` makes it refuse unless the session's registry entry still has status `shell` or `idle` and that `statusUpdatedAt`, so a session that started a turn since the caller looked is left alone.

## Pieces

![claude runs wt sleep, which stops it and respawns the pane with qflow sleep. The sleeper writes sleep/<sid>.json for the Herdr sidebar card, poses as the session in the cross-session registry so SendMessage and qflow role still see it, waits on a timer, a gh-wait condition, peer messages and the input line, writes event data to the wake file, and execs claude --resume with the same session id when a condition fires.](assets/diagrams/session-sleep-architecture.svg)

| Piece | Where | Job |
|-------|-------|-----|
| `wt sleep` | `bin/wt` | finds this claude's pid and session id, stops it (same SIGTERM x3 as `wt restart`), respawns the pane with `qflow sleep` (Herdr: the terminal's own zsh runs it in place via the `term respawn` queue, and a login shell follows when it exits) |
| `qflow sleep` | `sidebar-go/sleep.go` | the sleeper: waits, collects events, execs `claude --resume` |
| peer listener | `sidebar-go/sleep_peer.go` | writes `~/.claude/sessions/<pid>.json`, the `.key` file and the socket claude uses for cross-session messages, so `SendMessage` and `qflow role` treat the sleeper as the live session |
| sidebar card | `herdr/mods/qsidebar` | the sleeper reports OSC 7501 `state=idle app=qflow-sleep` (Herdr lists only terminals that report a status as agents) and clears it on exit. The mod watches `~/.local/state/qflow/sleep/`, joins a record to the `qflow-sleep` agent with the same terminal id, and shows it, in its group if it has a role, in the `hibernating` state: `❄ hibernating: <cond>` in lavender on the card, a `❄ N hibernating` chip in its leader's rollup. A record left by a killed sleeper joins nothing: Herdr drops the status once the shell is back |
| `sleep-peer-check` | `bin/sleep-peer-check` | run after a claude upgrade: a real `claude -p` sends a message to a sleeper and the frame must land in the wake file (the peer protocol is not public) |

## Wake conditions

Any one fires:

| Condition | Source |
|-----------|--------|
| `--for DUR` | timer (Go duration: `30m`, `1h`) |
| `--gh "<flags>"` | a `qflow gh-wait` condition, e.g. `--pr 1054 --until review`. Three gh-wait errors in a row also wake, with the error in the wake file |
| always | a `SendMessage` from any session |
| always | a qboard answer (`~/.local/state/qboard/<sid>.inbox.jsonl` grows) |
| group leader only | a new open question on a follower's board (`qboard/<follower sid>.json`, polled every 5 s). A live leader's pane mirrors those boards; a sleeping one must wake so the user sees the question. Followers are read once at sleep start; one that joins later sends `JOINED`, which wakes the leader anyway |
| always | the input line: typed text + Enter wakes with that text as the prompt, empty Enter wakes with the fixed prompt |
| always | unread events left by an earlier sleep that exited without waking (see below) |

No condition = park an idle session until a message or the user wakes it.

## Wake

![claude runs wt sleep with a condition and a note. wt sleep stops claude and respawns the pane with qflow sleep, which writes its sleep file, registers as a peer and waits. When the condition fires the sleeper writes the event to the wake file, unregisters, removes the sleep file, moves wake.md to woke.md and execs claude --resume with a fixed wake prompt that points at woke.md.](assets/diagrams/session-sleep-wake-flow.svg)

The argv prompt is fixed text, never a payload: an argv prompt is a user turn, so a PR comment or another session's message in it would get user trust. The prompt is `[wake] <reasons>.` plus a pointer to the wake file and the session's own `--prompt` note. Claude reads the wake file with its Read tool, so that text arrives as a tool result. A sender name in the reasons must match the session-name pattern, or it is dropped.

## Messages to a sleeping session

![A follower asks qflow role for its leader, gets the name (the sleeper's registry entry looks live), and sends with SendMessage. The sleeper appends the frame to the wake file and syncs it before closing the connection, which the sender counts as delivered. Then it unlinks its registry entry, key and socket, drains the backlog, and execs claude --resume. The resumed claude reads the wake file and replies.](assets/diagrams/session-sleep-peer-flow.svg)

A message is on disk before the sender sees it as delivered. After unregistering, the sleeper still takes connections already in the socket backlog (`drain`), so a send that raced the wake is not lost.

## Files

All in `~/.local/state/qflow/sleep/` (mode 0700, files 0600).

| File | Holds | Life |
|------|-------|------|
| `<sid>.json` | `sid`, `name`, `pid`, `procStart`, `hcTerminal`, `pane`, `cwd`, `cond`, `gh`, `for`, `prompt`, `since` | written at start, removed on a wake, Ctrl-C or the session resuming elsewhere; kept on SIGTERM, SIGHUP or a kill (see Limits) |
| `<sid>.wake.md` | events not yet read by claude: peer frames, gh-wait results | moved to `<sid>.woke.md` on wake. Kept when the sleeper exits without waking (Ctrl-C, SIGTERM, the session resumed elsewhere); the next sleep of that session wakes on it at once |
| `<sid>.woke.md` | the events of the last wake | read by the resumed claude; replaced by the next wake |
| `<sid>.log` | sleeper log: wake reasons, gh-wait errors | appended |

## Auto hibernate

`qflow hibernate` puts a session to sleep from outside it when the session has done nothing but wait on GitHub for 10 minutes, or when a follower has sat idle for 10 minutes. It costs no tokens: the launchd agent `dev.qflow.hibernate` runs it every minute, and it only reads files and `ps` until a session passes the gate.

![qflow hibernate reads the session registry, the gh-wait records and the process tree every minute. A session that passes the gate gets wt sleep --terminal, which stops claude and respawns its Herdr terminal with qflow sleep. The sleeper shows the snowflake card and resumes claude on a PR event, a message, a board answer or Enter.](assets/diagrams/session-sleep-hibernate-architecture.svg)

Gate for a gh-wait session, all must hold:

| Check | Source |
|-------|--------|
| status `shell` (the `w` card) for 10 min or more (`--after`) | `~/.claude/sessions/<pid>.json` `statusUpdatedAt`, pid and `procStart` still live |
| claude has exactly one child shell; its only child is `qflow` | `ps` process tree |
| that `qflow` is a recorded gh-wait, and the shell runs nothing else (`eval 'qflow gh-wait <args>'` with the same args) | `~/.local/state/qflow/waits/<sid>-<pid>.json`, `ps -o command=` |
| the args fit `--gh`: a repo (its `--repo`, else the GitHub repo at the record's `cwd`), no whitespace in a value, repo mode (`--until pr-update`) only with `--state`, more than 1 min of its `--timeout` left | the record's `args` and `since` |
| no open card on the session's board | `~/.local/state/qboard/<sid>.json` |
| a Herdr terminal (not tmux, not the desktop app) | `HC_TERMINAL_ID` / `TMUX` in claude's env (`ps -E`) |

Gate for an idle follower, all must hold:

| Check | Source |
|-------|--------|
| status `idle` (turn over, no background shell) for 10 min or more, pid and `procStart` still live | `~/.claude/sessions/<pid>.json` |
| the session is a group follower (leaders and sessions with no role stay awake) | `~/.local/state/qrole/members/<sid>.json` |
| claude has no child process at all. A plain idle claude has none; hooks and `caffeinate` show up only around a turn | `ps` process tree |
| no write to the session's transcript or a subagent's for 10 min. A background Agent leaves the status `idle` while it runs | mtime of `~/.claude/projects/*/<sid>.jsonl` and `<sid>/subagents/*.jsonl` |
| no open card on the session's board | `~/.local/state/qboard/<sid>.json` |
| a Herdr terminal | as above |
| the input box is empty. Typing a draft changes no registry field, so only the screen shows it; a dim prompt suggestion also counts as text, so such a session stays awake | `hc read <tN>`: the last `❯` line and the lines up to the closing `─` rule |

Then it runs `wt sleep --terminal <tN> --sid <sid> --idle-since <statusUpdatedAt> --gh "<flags>" --prompt "<note>"` (an idle follower gets no `--gh`: it sleeps until a message, a board answer or Enter, and its note says there is nothing to resume). `wt` rereads the registry right before the respawn and refuses if the session started a turn since the gate looked. `qflow hibernate` then waits up to 20 s for the claude pid to exit and up to 15 s more for a new sleeper's `<sid>.json` (written after the call, live pid), else it logs `failed: sleeper did not start`. On success it deletes the gh-wait's record (gh-wait sessions), so `rearm-waits` does not tell the resumed claude to rerun it.

![claude starts a background gh-wait and ends its turn. For 10 minutes nothing changes. Then qflow hibernate runs wt sleep --terminal, which stops claude (and with it the gh-wait) and respawns the terminal with qflow sleep running the same flags from the same cursor with the time left. A review on the PR wakes the sleeper, which execs claude --resume.](assets/diagrams/session-sleep-hibernate-flow.svg)

The gh-wait dies with claude. Nothing is lost: the sleeper's `--gh` flags are the gh-wait's own, pinned to the gh-wait's repo and with a relative `--state` made absolute (the sleeper runs in another cwd), with its `--since` cursor (or, without one, `--since <its start time>`), so an event that lands during the switch is seen again. `--timeout` becomes the time it had left, so the session wakes when it would have anyway. Repo mode resumes from its `--state` baseline. The resume note says to read the wake file: if a message or board answer woke the session instead of the gh-wait, claude starts the gh-wait again after it handles that. Terminals that `herdr-claude-resurrect` brought back behave the same: the `.zshrc` hook rereads the respawn queue as soon as the resumed claude exits.

Log: `~/Library/Logs/qflow-hibernate.log`, one line per session whose verdict changed since the last run (`skip: <first failed check>`, `would run: wt sleep ...`, `asleep: ...`, `failed: ...`). Last verdicts: `~/.local/state/qflow/hibernate.json`.

```
make install-hibernate                     # dry run: logs only
make install-hibernate HIBERNATE_DRY=false # live
make uninstall-hibernate
```

Not covered: Slack waits (no waiter command the sleeper can rerun), sessions with two waits (`--gh` takes one condition), tmux panes.

## Limits

- Desktop app sessions: no pane to respawn.
- A reboot, a tmux server restart or a Herdr core loss kills sleepers, the same as claude. The sleeper's `<sid>.json` stays behind. When the session is resumed (Herdr resurrect, or by hand), the `rearm-waits` SessionStart hook sees the dead pid, tells claude the `wt sleep` command with the saved `--gh`, `--for` and `--prompt`, points at an unread `<sid>.wake.md`, and removes the record. A background `qflow gh-wait` gets the same treatment from its record in `~/.local/state/qflow/waits/<sid>-<pid>.json`.
- Background shells of the claude die when it stops: sleep only with none running.
