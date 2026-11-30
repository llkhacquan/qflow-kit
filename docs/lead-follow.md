# lead / follow: one session drives many

One Claude session (the **leader**) runs several tickets at once. Each ticket runs in its own
**follower** session, in its own `wt` worktree and tmux window, usually through `/task-flow`
(ticket -> implement -> PR -> review loop -> human approval -> merge). The user watches and talks to
the leader only.

![The user talks only to the leader. The leader spawns followers A, B and C with wt new -t -G, each in its own worktree and tmux window running follow and task-flow. Followers send QUESTION, MERGE?, DONE and INFO back with SendMessage. Followers work on GitHub, Linear and Slack, and the leader checks those before it believes a DONE.](assets/diagrams/lead-follow.svg)

## Pieces

| Piece | Where | Job |
|-------|-------|-----|
| `qflow role` | `internal/role` (the `qflow` binary; `~/.local/bin/qrole` links to it) | each session's role (`none`, `leader`, `follower`) and each group's leader, in `~/.local/state/qrole/`; resolves the leader's current name |
| `wt new <name> -t <brief> -G <group>` | `bin/wt` | worktree + tmux window right after the group's last window; writes `Group: <group>` as line 1 of `TASK.md`; starts claude with `/follow` |
| `wt here`, `wt rm` | `bin/wt` | `wt here` moves the role to the new session (`qflow role handoff`); `wt rm` drops it (`qflow role none`) |
| `lead` skill | `claude/skills/lead/` | briefs, user gate, spawn, `children.md`, relay questions, merge slot, verify, report |
| `follow` skill | `claude/skills/follow/` | message protocol on the follower side; reroutes every "ask the user" to the leader |
| `task-flow` skill | not in this repo | the actual work; when `TASK.md` starts with `Group:` it defers to `follow` for who to talk to |
| `ticket-watcher` skill | not in this repo | optional: the leader watches Linear and spawns a follower per simple ticket. |
| `ListAgents` / `SendMessage` | Claude Code built-in | find sessions by name, send a message that wakes an idle session |
| `wt sleep` | `bin/wt`, `qflow sleep` | stops a session's claude and resumes it on a follower message, a qboard answer or the 30 min timer. A sleeping leader or follower still counts live for `qflow role` and still gets `SendMessage`. [session-sleep](session-sleep.md) |

## Groups and roles

A run is a **group** with a plain name (`acme`, `widgets`, `acme-sec`). The leader picks it with
`qflow role lead [group]`; no name => the main repo's name (also from inside a worktree). A follower
stores only the group. It looks up the leader on every send, so a leader `wt here` (new session
id, new name) needs no message to the followers.

![A follower finds its leader at send time. Its member file gives the group, the group file gives the leader session id, and the Claude session registry gives that session's current name and whether it is alive. qflow role lead and the wt here hook write the group file; each session writes only its own member file.](assets/diagrams/lead-follow-state.svg)

Rules:

1. One role per session: `none`, `leader` or `follower`. A leader is never also a follower.
2. At most one live leader per group.
3. A follower stores the group only, never a leader name or session id.
4. The leader name is resolved at send time, every time. No caching.
5. A session writes only its own member file. The group file changes only under its lock.
6. Live = a `~/.claude/sessions/*.json` file with that `sessionId` whose pid answers `kill -0` and
   whose `procStart` matches the pid's real start time. A handoff less than 60 s old also blocks
   `qflow role lead` from taking the group while the new session boots.
7. Every write is read -> decide -> one compare-and-rename. No command holds two locks.

![qflow role lead reads the group file and its rev, then checks the current leader. No leader, a dead leader, or --force: it writes itself as leader with one compare-and-rename, rev R+1. A live leader, or a handoff under 60 s old: it fails with exit 1, names that leader and prints the --force command. A rev that moved since the read gives exit 4 and a retry.](assets/diagrams/lead-follow-acquire.svg)

### qflow role commands

The caller's session id comes from `$CLAUDE_CODE_SESSION_ID`.

| Command | Does | Fails when |
|---|---|---|
| `qflow role lead [group] [--force]` | take the group, become leader | live leader (prints its name and the `--force` command); caller follows another group, or leads another group with live followers (`--force` overrides). No group: a follower takes its own group, others the repo name. A follower of the same group is promoted in place |
| `qflow role follow <group> [--task <id>]` | become a follower; no live leader needed. `--task` records the task id on the member (kept on rejoin without `--task`, and across `wt here`) so the leader can find this follower by task | caller is a leader; bad task id (exit 2) |
| `qflow role none [-f]` | drop my role; a leader also clears `leader_sid`. A leader with live followers is refused (exit 1, names them) unless `-f`; dead followers do not block. A deposed leader just drops its role. `wt rm` and `wt close` pass `-f` | live followers without `-f` |
| `qflow role show` | print `<role> <group>`, or `none` | never |
| `qflow role leader` | print my leader's current name for `SendMessage`; waits up to 30 s for a booting leader | not a follower, or no live leader after 30 s |
| `qflow role who <task> [group]` | print the current session name of the live follower with that task id, in my group or `[group]`; newest wins. The leader runs it right before each `SendMessage` to a follower, since `wt here` changes the name | no live follower with that task (exit 1); bad task id (exit 2) |
| `qflow role followers` | leader: one line per follower, tab separated: `<name> <live\|dead> <session id> <status> <age> <task> <ask>`. `status` and `age` come from the Claude session registry (`-` if unknown). `ask` is the last `Notification` text (not `idle_prompt`, "Claude is waiting for your input"), recorded by the `follower-ask-record` hook in `~/.local/state/qrole/asks/<sid>.json`; shown while the session is `waiting` or its status changed before the ask (otherwise the prompt was answered) | not a leader; deposed (`--force` by another session), prints `deposed: <group> now led by <name>` |
| `qflow role stall-wait [--every 1m] [--prompt 10m] [--ask 15m] [--max 2h]` | leader heartbeat (lead skill step 5, background Bash): polls the group's followers every `--every` and exits 0 with `stall: <why>` when one stalls: its claude is gone, it shows `waiting` (a dialog) for `--prompt` or longer, or its oldest open qboard question (`~/.local/state/qboard/<sid>.json`) is `--ask` or older. A stall already there at start is not reported; a new one must hold two polls in a row (a restart leaves a short gap). Exits 0 with `no stall in <max>` after `--max` | not a leader; deposed |
| `qflow role ls [group]` | any session, no role needed: one line per live member of every group (or one), tab separated: `<group> <leader\|follower> <name> <session id> <status>`, sorted by group, leader first. A deposed leader (its `leader_sid` moved) and dead sessions are left out. Used to `SendMessage` across groups (`PEER` messages, see the skills) | bad group name (exit 2) |
| `qflow role prune` | delete `members/<sid>.json` of dead sessions: not live, not any group's `leader_sid`, `since` older than `QROLE_PRUNE_AGE` s (default 604800 = 7 days). Also removes the member's ask file (`qflow role none` and `handoff` do too). Prints `pruned <sid>`. Runs best effort at the start of `lead` and `followers`; leaves `.lock` files | never (a lost race is skipped) |
| `qflow role handoff <old> <new>` | move the member file (`since` restarts, so `prune` spares the booting session); a leader also moves `leader_sid` | never (no role => no-op) |

Exit codes: 0 ok, 1 role conflict or no live leader, 2 usage or setup (no session id, bad name,
`flock` missing: `brew install flock`), 3 lock busy, 4 file changed under me. On 3 or 4 nothing
was written; run the command again. `--force` is never used unless the user says so.

### State files (contract)

Directory `~/.local/state/qrole/`. Each file is one JSON object. Readers (sidebar-go `role_watch.go`
and the tmux UI group cards) rely on these fields; a schema change bumps `v`.

| File | Fields | Written by |
|---|---|---|
| `members/<session id>.json` | `rev` (int), `v: 1`, `role` (`leader` \| `follower`), `group`, `since` (unix s) | the session itself (`qflow role lead/follow/none`), `qflow role handoff`; deleted by `qflow role none` |
| `groups/<group>.json` | `rev` (int), `v: 1`, `leader_sid` (empty = no leader), `since` (unix s), `via` (`lead` \| `handoff` \| `none`) | `qflow role lead`, `qflow role none`, `qflow role handoff`; never deleted, so `rev` never goes back |
| any state file that is not valid JSON | `qflow role` exits 2 with `qflow role: corrupt state file: <path>` and changes nothing; a corrupt member file of another session is skipped with that message instead, and `qflow role prune` deletes it. A missing or empty file, or a missing field, reads as empty | you, by hand |
| `<file>.lock` | empty, `flock` target | created once, never deleted |
| `~/.claude/sessions/<pid>.json` | `sessionId`, `name`, `pid`, `procStart` | Claude Code; `qflow role` only reads it |

Every write: read the file and its `rev`, build the new body, then under `flock` on
`<file>.lock` check `rev` is unchanged and rename the temp file in with `rev + 1`. The kernel frees
the lock when the holder dies, so there is no stale-lock rule.

## Flow

1. Leader runs `qflow role lead [group]`. The group has a live leader => it tells the user who, and
   takes it only with the user's go (`--force`).
2. Leader verifies each finding in code and writes one brief per ticket: facts, fix, test, flow,
   and the run's rules. Followers cannot see the leader's prompts, so the rules go in the brief.
3. User approves the briefs. Nothing spawns before that.
4. Leader runs `wt new <slug> -t <brief> -G <group>` per ticket, max 3 at once by default. The
   follower window lands right after the group's last tmux window (the leader's, then earlier followers, found by their `@wt_group` window tag).
5. Each follower reads `Group:` from `TASK.md` and `task:` from the brief, runs
   `qflow role follow <group> --task <task>`, then
   `qflow role leader` and sends `started` to the name it prints, then runs the flow the brief names. Every later send
   runs `qflow role leader` again first, and every leader send to a follower runs
   `qflow role who <task>` first.
6. Follower messages, first line `[<task>] <KIND>: <text>`:
   - A question for the user: the follower puts it on its own qboard; the leader's pane mirrors it
     and the user answers there (see [qboard](qboard.md), Mirror). No message. This covers any
     user choice, also one at the end of a `DONE` or `INFO` (fix pick, GO, plan approval): the
     message carries the facts and `Q<n> on my board`. The leader never re-asks it on its own
     board; a choice sent by message gets "put it on your own board".
   - `QUESTION`: follower stops and waits. Leader queues it and asks the user one at a
     time, then sends the answer back.
   - Landing. The repo's `CLAUDE.local.md` picks how: a `landing: pr | ff | self` line, copied
     into each brief by the leader. No line => `pr`. `pr`: `MERGE?`, the leader gives `MERGE OK` to
     one follower at a time, so two followers never race master; `MERGE OK` only frees the slot,
     the merge consent is a card on the follower's own board (the auto-mode classifier counts only
     user prompts in the acting session), and a trivial PR skips `MERGE?`. The follower merges its
     PR via `/task-flow`. `ff` (no PR, two messages): the follower rebases onto the leader's branch,
     resolves conflicts, reruns the brief's tests and its checks, then sends `READY: <sha>`. A
     behavior change waits for the user's land card (ff + install + cleanup in one answer; one
     card for followers `READY` together). The leader runs `git merge --ff-only <sha>` and replies
     `MERGED <sha>: install, then clean up` (or `then keep`), or `REBASE: <branch> moved` when
     the branch moved. The follower then holds the install slot: it runs the install from the
     leader's checkout (its `HEAD` must equal `<sha>`) and the live check, never from a worktree,
     and its `DONE` frees the slot. The follower knows its change, so it owns conflicts; the
     leader only moves its branch. `self` (personal repos with no review gate, e.g. qflow; one
     message): the follower runs the brief's tests, has a fresh reviewer check the diff, folds
     the fixes, rebases onto the leader's branch and retests, then runs
     `git merge --ff-only <sha>` plus the install in the leader's checkout as one command under
     `flock <git dir>/qflow-land.lock`, and sends `DONE: <sha>`. No `MERGE?`, `READY`, land card
     or `MERGED`; the leader only verifies the `DONE` and keeps the commit list for the next
     push. The follower still asks the user on its board for a plan approval, a design choice,
     or anything outside the brief.
   - `DONE` / `FAILED`: leader checks GitHub and Linear itself before it marks the row done.
   - `INFO`: progress, no answer needed.
   - `PEER <group>/<name>`: a message from a session in another group, found with `qflow role ls`. The receiver answers it directly; it never grants a merge slot or changes a task. A follower that agrees anything with another group sends its leader `INFO: agreed with <group>/<name>: <what>`.
7. Spawned follower ends with `wt rm -y` in the same turn as `DONE`, which closes its own window and worktree
   and runs `qflow role none` for the pane's session (a failure prints `wt: warning: qflow role none <sid> failed` to stderr and does not fail `wt rm`). The follower never runs `qflow role none` itself: a dropped role with the window still open breaks the leader's spine in the sidebar.
8. When every row in `children.md` is done or failed, leader sends one report to the user. It
   keeps the leader role: it runs `qflow role none` only when the user says so, since a follower kept
   open for more work would lose its leader.

Other events:

| Event | What happens |
|---|---|
| Leader or follower `wt here` | `wt here` always passes a new `--session-id` and runs `qflow role handoff <old> <new>`. Nothing else moves the role. The new leader sends `INFO: new leader` only to followers that are busy, show an ask, have an open item, or went idle around the handoff; long-idle ones are not woken |
| Leader or follower `/clear` (or `/resume` inside a running session) | not allowed: `/clear` gives the session a new id and nothing moves the role, so the group loses its leader (or the follower its membership). Use `wt here` to reset context |
| Leader dies | follower sends fail (`qflow role leader` exits 1); followers write `FOLLOW-STATUS.md` and wait |
| Any session joins | `/follow <group>`: no `TASK.md`, no approval. It runs `qflow role follow <group> --task <ticket id or session name>` and sends `[<task>] JOINED: <goal>` with PR, ticket, worktree, branch, state and open discussion. Then `wt reorder <group>` tags its window `@wt_group` and moves it after the group's last window, the same placement `wt new -G` uses. The leader adds a `working` row and tells the user. It ends with `qflow role none` after `DONE`, never `wt rm` (the checkout may be the main one) |
| Session becomes leader of a group | `/lead <group>` or "become leader of this group": a follower of that group is promoted in place by `qflow role lead`; a live old leader still needs `--force` and then gets `INFO: group taken over`; it runs `qflow role none -f` |
| New leader takes over | `qflow role lead <group>` (old leader dead) or `--force`; `qflow role followers`; send each live one `INFO: new leader`; rebuild `children.md` from the replies |

### Sub-leader

A busy leader pane is too noisy for design talk, so the user can make one follower **sub-leader**
of a feature. It stays a plain follower: it talks the design through on its own board, writes each
builder brief, and sends the leader `QUESTION: spawn builder <task>` with the user's pick; the
leader spawns at once, replies `SPAWNED`, and keeps the merge slot, the `DONE` check and every
push. Builders ask the sub-leader design questions directly; it answers what the user already
decided, copies the leader an `INFO`, and sends anything new to the builder's own board.

![The user talks design with the sub-leader on its board and picks a build. The sub-leader writes the brief and asks the leader to spawn the builder. A builder's design question goes to the sub-leader, which answers what the user already decided and copies the leader, or sends a new choice to the builder's own board. The builder lands and sends DONE to the leader, the leader asks the user about the push, and the sub-leader live-checks with the user.](assets/diagrams/lead-follow-subleader.svg)

## Desktop app (no tmux, no Herdr)

The same run works in the Claude desktop app. `qflow role`, `SendMessage`, `ListAgents` and the qboard
follower mirror need no tmux: each desktop session writes `~/.claude/sessions/<pid>.json` with its
name and messaging socket, like a terminal one. What changes is spawning and cleanup:

| Step | tmux | desktop app |
|---|---|---|
| Spawn | `wt new <slug> -t <brief> -G <group>` | the app's `start_session` with its own worktree (`.claude/worktrees/<name>`, branch from the app's prefix); first prompt `/follow <group>`, `Brief:`, the brief |
| Brief | `wt new` writes `TASK.md` | the follower writes the prompt's brief to `TASK.md` with `Group:` on line 1 |
| Placement | window after the group's last window | the app nests each `start_session` child under the leader's session in its list, newest first. The list shows `title`; `name` is a slug (`/` => `-`), so a `<group>/` prefix groups nothing |
| End | `wt rm -y` | delete `TASK.md` (an untracked file makes the app keep the worktree), `qflow role none`; the leader asks the user once to archive all done followers (the app owns the worktree) |
| Handoff | `/wt here` respawns the pane; role and task id move to the new session, no message | `/wt here` calls the `qdesk` mod's `handoff` tool: the same session compacts at turn end and the next prompt carries HANDOFF.md ([qdesk](qdesk.md)); name and role stay, no `INFO` |

The app starts a session only in a turn the user typed. A turn from a qboard pane press, a
follower message or a heartbeat is refused; the leader then proposes each follower as a card the
user clicks. Tested 2026-11-18: a joined and a spawned follower, both answered from the
leader's qboard pane.

## Design choices

- **Native messaging, not tmux send-keys.** `SendMessage` delivers to an idle session as a new
  turn and does not corrupt a busy pane's input. Tools built on `tmux send-keys` paste into
  whatever the pane is doing.
- **Sessions, not subagents.** A follower can live for hours waiting for a human PR approval, and
  the user can switch to its window and steer it. A subagent cannot do either.
- **Leader never trusts a DONE.** It reads the PR state and the Linear state itself.
- **One merge slot for PRs, one install slot for ff.** A PR merge rebases onto master; two
  followers merging at once would make one of them rebase again and maybe lose its approval.
  `git merge --ff-only` is atomic, so ff landing needs no slot for master; only the install
  (which restarts live tools) runs one at a time.
- **`self` landing: a file lock, not a leader slot.** Tested plus self-reviewed is the gate in a
  personal repo; a leader round trip per land added about nine messages and no check. Merge and
  install share one `flock` in the repo's git dir, so two landings never install over each
  other, and a dead follower frees it. The `ff` install slot and the leader's merge take no such lock, so a
  repo uses one `landing:` mode per run.
- **Group in `TASK.md`, leader looked up per send.** `TASK.md` stays in the worktree, so a
  follower's `wt here` still knows its group, and a leader's new session name never goes stale
  in a follower. A joined follower has no `TASK.md`; its handoff line carries `/follow <group>`.
- **Followers looked up by task id.** `qflow role follow --task` stores the task on the member
  file and `qflow role handoff` keeps it, so the leader resolves `qflow role who <task>` before each
  send instead of tracking session names. A respawned leader gets a SessionStart reminder
  (`leader-heartbeat-start` hook) to reload `SendMessage` and restart its heartbeat.
- **Joining is free.** Any session runs `/follow <group>`; the leader learns about it from the
  `JOINED` message, not by approving it. The joiner keeps its own task, so the message carries
  everything a brief would (ticket, PR, state, open discussion).
- **Roles in the `qflow` binary, not in a skill.** `wt` and the sidebar use it too, so infra never
  depends on a skill dir. `wt` calls it only when it is on `PATH`.
- **Kernel lock (`flock`), not a `mkdir` lock.** No stale-lock path after a crash.
- **`wt here`, never `/clear`, in a group.** `/clear` keeps the pid but mints a new session id
  (verified 2026-11-12). A SessionStart hook could move the role, but `/clear` also drops the
  leader's memory of its runs; `wt here` writes a handoff and moves the role in one step.

## Known gaps

- `SendMessage` does not accept a bare session id (dry run 2026-11-12). `qflow role leader` falls back
  to the session id only when the registry has no `name` for the leader, and that send fails.
- Each session id leaves one `members/<sid>.json.lock` file behind.
- Followers started at the same time run `make check` in parallel. A local test DB or VM shared
  across worktrees can make them collide; max 3 by default for that reason.
- Dry run with real sessions done 2026-11-12 (spawn, leader `wt here`, leader death, takeover,
  `/clear`); no real ticket run yet.

## Setup

`qflow role` is a subcommand of the `qflow` binary, made by `make install`. Its black-box test `bin/tests/qrole.test.sh` needs `flock` (`brew install flock`) and `jq`.
