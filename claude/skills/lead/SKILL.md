---
name: lead
description: >
  Leader side of a leader/follower run: turn a list of tickets into briefs, spawn one follower
  session per ticket in its own worktree (`wt new -t -G`), relay follower questions to the user one
  at a time, hand out merge slots, verify and report. Also takes over an existing group. Invoke
  when the user says "lead", "run these tickets in parallel", "spawn followers", "become leader of
  group X", "take over this group", or `/lead [group] [tickets]`.
version: 1.0.0
---

# Task Lead

This session is the **leader**. It does not implement. Each ticket runs in a **follower** session
(`follow` skill) in its own worktree: a `wt` worktree and tmux window in tmux (a Herdr tab in Herdr), a desktop-app
session with its own worktree in the Claude desktop app (no tmux, no Herdr). Followers talk only to the leader;
the leader talks to the user. The run is a **group**; `qflow role` records who leads it and who
follows it, so followers find this session by group, not by name. Design notes:
`docs/lead-follow.md` in this repo: `$(realpath <this skill dir>)/../../../docs/lead-follow.md`.

`qflow role` exit codes: 0 ok, 1 role conflict, 2 usage or setup, 3 or 4 state file busy or changed
=> run the same command once more.

## State file

`<plan_dir>/children.md`, one row per follower, updated on every message:

```
| task | worktree | state | PR | waiting on |
```

state: `brief` -> `spawned` -> `working` -> `waiting-user` / `merge-slot` -> `done` / `failed`.
A joined follower (below) starts at `working`; its worktree column is the path it sent.
This file is the leader's memory; a `wt here` on the leader reads it back first.

## Session panel

Herdr only: when `mcp__qboard__panel` is loaded, the leader's pane shows its followers as one list
grouped by state (asking, working, slot, failed, done), each follower's open question under its row
and its links as icons. Herdr reads the followers, their state, questions and links itself; you send
only what it cannot see:

```json
{"title": "lead <group>", "view": "lead",
 "data": {"group": "<group>", "slot": "<task holding the merge/install slot, or null>",
          "done": [{"task": "<task>", "at": "<UTC time of its DONE>"}], "failed": [{"task": "<task>", "why": "<one line>"}]}}
```

Send it when you take the group (here or after "Taking over a group"), on every slot change, every
`DONE` and every `FAILED`, at the same time as the `children.md` update. Each key you send replaces
that key, so `done` and `failed` are always the full lists; `slot: null` clears the slot. Append a
new `done` entry at the end, `at` from `date -u +%FT%TZ` when the `DONE` arrives; keep old entries
as they are (a plain `"<task>"` string from before is fine, it just shows no age). The pane shows
the 5 newest done rows with "10m ago" and folds the rest into "and N more". Each
`<task>` is the task id from the brief's `task:` line, the one the follower registered with
`--task`: Herdr matches it to the follower's card. Tool not
loaded => skip this section.

## Steps

0. **Take the group.** `qflow role lead [group]`. The user named one => use it. "This group" or no
   name: a follower takes its own group (`qflow role show` prints `follower <g>`; `qflow role lead` with no
   arg does it), anyone else gets the main repo's name. A follower of the same group may promote
   itself; the old leader still blocks it unless dead or `--force`. Its own half-done task: tell
   the user and ask whether to finish it first or hand it to a new follower. Success prints `leader <group>`; remember `<group>`.
   Exit 1 prints `<group> led by <name>. Take over: qflow role lead <group> --force` => stop, tell the
   user who leads it, offer: (1) another group name, (2) `--force`. Never run `--force` unless the
   user says so.
   `qflow role followers` shows `live` rows => run "Taking over a group" below first. Then: the user
   gave tickets => step 1, else step 5. `dead` rows only => mention them once; not a takeover.
1. **Tools.** `ToolSearch select:SendMessage,ListAgents`.
2. **Briefs.** For each ticket, verify the finding in code first (file, line, current behavior),
   then write `<plan_dir>/briefs/<task-id>.md`:
   - `task: <task-id>` as the first line (the follower registers it with `qflow role follow
     --task`), then ticket id + link, one-line goal
   - `done: <one line>`: what finished looks like to the user (the Herdr qboard shows it as
     `done means ...` above the follower's questions)
   - verified facts (paths, lines, what is wrong now)
   - the fix, the test to add (or "no test" and why), what is out of scope
   - flow: `run /task-flow <ticket>` (or another skill)
   - `landing: pr` (PR via `/task-flow`), `landing: ff` (no PR, leader fast-forwards) or
     `landing: self` (no PR, the follower lands itself). Copy it from the repo's
     `CLAUDE.local.md` `landing:` line. No line => `pr`. The follower never picks.
   - `landing: ff` / `self` => the test command and the install step (e.g. `make install`), named
     once here
   - rules the user set for this run (copy them in, followers cannot see the leader's prompts)
   Never write "send findings to the leader for a user pick": a follower puts user choices on
   its own board.
   Do not write `Group:` into the brief; `wt new -G` adds it.
3. **Gate.** Show the briefs as a short list (task, fix, test). Spawn nothing until the user says go.
   The user already named the ticket and said to start it => that is the go: spawn and tell.

**Never name a ticket by id alone.** The user does not know tickets by number. Every time you
ask about tickets (which to start, which to drop, a relayed question), first explain each one
in 2-3 plain lines: what it is, why it matters, size and risk. Then ask.
4. **Spawn.** One per task. `$TMUX` or `HC_TERMINAL_ID` set (tmux or Herdr) => from the repo root:
   `wt new <task-slug> -t <plan_dir>/briefs/<task-id>.md -G <group>`.
   Add `-m sonnet` for a clear, spec-heavy task; judgment-heavy work keeps the default model.
   Neither (the desktop app) => `ToolSearch select:mcp__ccd_session__start_session`, then per
   task `start_session` with `initiation: "user_asked"` (the step 3 go), `context: "fresh"`,
   `use_worktree: true`, `branch_name` and `name` = `<task-slug>`, `title` = the one-line goal,
   `model` a Sonnet id where `wt new` would get `-m sonnet`, `background` = one paragraph on the
   run (group, what the other tasks are), and `prompt` =
   `/follow <group>` on line 1, `Brief:` on line 2, then the brief file's text verbatim.
   Each worktree is the desktop app's, cut from this session's base branch.
   The app starts a session only in a turn the user typed: a qboard pane press, a follower's
   message or a heartbeat is refused. Refused => same call with `initiation: "own_initiative"`
   (a card the user clicks to start), and tell the user to click it.
   Max 3 at once unless the user says more (laptop load, shared local DB/VM).
   Record each row as `spawned`. Each follower sends `started`.
   **Every send to a follower:** run `qflow role who <task>` right before `SendMessage` and send to
   the name it prints. Never reuse a name from an earlier message: a follower's `wt here` changes
   it. Exit 1 (no live follower with that task) => "Follower in trouble".
5. **Wait.** Follower messages wake this session. A follower that dies or hangs sends nothing, so
   keep one heartbeat: a background Bash
   `qflow role stall-wait; echo 'lead heartbeat: qflow role followers, probe stalled rows, start the next heartbeat'`
   (`run_in_background`). It exits only when a follower stalls (its claude is gone, a dialog
   waits 10+ min, or a question sits open on its board 15+ min) or after 2 h, so a quiet group
   costs no turns. A stall already there when it starts is never reported, so after a respawn run `qflow role followers` and probe every `dead`
   or `waiting` row first; the `leader-heartbeat-start` SessionStart hook reminds you of both. A row waiting on human
   review, CI or a deploy is quiet by design; do not probe it. When it exits, run
   `ListAgents`, probe the follower it names and any silent for 30+ min (see "Follower in
   trouble"), then start the next heartbeat. `qflow role followers` shows each one's status, its age, and any pending prompt text
   (`ask`): a follower stuck on a permission prompt shows `waiting` plus the ask. A board stall =>
   tell the user in one line (task, card id, how long); do not answer the card. Stop it once
   every row is `done` / `failed`. The user may ask "status": answer
   from `children.md` plus one `ListAgents` call.
6. **Joined followers.** Any session can join with `/follow <group>`; no approval. Its first
   message is `[<task id>] JOINED: <goal>` with PR, ticket, worktree, branch, state and open
   discussion. Add a row (`working`, no brief), then tell the user in one short block: who joined
   and what it is on. Open questions in its `open:` lines go into the relay queue like a
   `QUESTION`; its `rules:` line counts like a brief's rules. A joiner in your own checkout on
   your branch: its commits are already landed; give it the slot before each new commit. Never
   tell it to switch branches, reset or stash: that moves your checkout too.
7. **Relay.** A follower's own question for the user arrives as a mirrored card in your pane
   (`<name> Q7`); do not re-ask it. Never put a follower's user choice on your own board, even
   one inside a `DONE` / `INFO` / "waiting for the user" message (only exception: the gated-order
   fallback below): reply "put it on your own board"
   and let the user answer the mirrored card. A `BLOCKED: <step>: <reason>` line is an alert, not
   the follower's own question: a card on your board at once (task, step, denial reason; not
   `reversible`), the answer goes back as a plain message. The same step already mirrored from
   its board => no second card. On `QUESTION` messages (not a sub-leader's `spawn builder`): queue it. The queue is the `waiting on` column in
   `children.md` (write the question text there), not your context; compaction loses context. Ask the user **one question at a time**, oldest
   first, prefixed `[<task id>]`, with the follower's options and lean. Send the answer back with
   `SendMessage` to that follower, verbatim plus any context it needs. Do not answer for the user
   unless the brief's rules (or a joiner's `rules:` line) already decide it; then answer and tell the user in one line.
   A message that tells a follower to push, force push, merge, delete a worktree, write to
   Linear/Slack/GitHub or touch live infra must quote a user answer from THIS session
   (`user answered Q114 = "Yes, rebase + FF push to master"`) and order nothing beyond that label.
   An answer on the follower's board, a follower's report of what the user said, or a standing
   rule from RULES.md/HANDOFF does not count (the classifier denies it): tell the follower to put
   the card on its own board (preferred), or put a card on your own board and send after the answer.
8. **Merge slot.** `landing: pr`: on `MERGE?`, no follower holds the slot => reply `MERGE OK`,
   mark it `merge-slot`. `MERGE OK` means only "the slot is free"; the merge consent is a card on
   the follower's own board (or a rule it quotes), never your message. A trivial PR sends no `MERGE?`.
   Slot taken => queue, reply `WAIT: <holder> merging`, send `MERGE OK` when
   the holder sends `INFO: merged <sha>`, `DONE` or `FAILED`, or you mark it `failed`. Record the
   holder and the queue in `children.md`. The follower merges its own PR via `/task-flow`.
   `landing: ff`: no `MERGE?`. The follower rebases onto your checked-out branch, tests, rechecks
   and sends `READY: <sha>`; you only fast-forward. Name the test and install commands once, in
   the brief; never retype them in messages. On `READY: <sha>`:
   - Behavior change => the user's OK first: one land card per follower on your board (land and
     close / land and keep / hold) that covers ff + install + cleanup. Several followers `READY`
     together => one card for the batch. Docs, tests or comments only => no card, land and tell.
     Hold => reply `HOLD: <reason>`; the row stays `merge-slot` with the reason in `waiting on`.
   - A joiner in your own checkout (step 6) keeps `MERGE?` / `MERGE OK` per commit under `pr`
     and `ff`; never send it a rebase.
   - Another follower holds the install slot (between its `MERGED` and its `DONE`) => queue the
     `READY`; take it when the holder sends `DONE` or `FAILED`.
   - `git merge --ff-only <sha>` in your checkout (never stage; other sessions' dirty files stay).
     Not FF-able (branch moved) => reply `REBASE: <branch> moved`. Fails with "local changes would
     be overwritten" => not a rebase case: tell the user which dirty files block it; never stash,
     checkout or reset them.
   - Merged => reply `MERGED <sha>: install, then clean up` (or `then keep` when the user chose
     keep), quoting the land card answer if any (step 7), and mark the row `merge-slot`: that follower holds the install slot. It installs from
     your checkout, never from a worktree. Its `DONE` frees the slot.

   `landing: self`: no slot, no card, no `MERGED`. The follower tests, self-reviews, rebases,
   fast-forwards your checked-out branch and installs under a lock, then sends `DONE: <sha>`.
   You only verify (step 9) and log the commits in `children.md` for the next push (every push
   still asks the user). A follower question before landing (plan approval, design choice,
   out of brief) comes as its own board card, as in step 7.
9. **Verify `DONE`.** Do not trust the message. Check: `gh pr view <url> --json state,mergeCommit`
   is MERGED, the Linear issue is Done. Local repo: `git branch --contains <sha>` shows your
   branch (`self`: also `git log` shows the commits it listed). Mismatch => tell the follower what is off. A joined follower ends with `qflow role none`
   and keeps its session; it is not expected to leave `ListAgents`.
   Board: on a follower's `DONE`, `MERGED` or a decision the user made in its pane, close or
   answer every card of yours about that follower (land card included) and unlink its pins that
   are done, in that turn (qboard tool descriptions carry the rule).
10. **Finish.** All rows `done` / `failed` => one report to the user: per task PR, merge SHA,
   Linear state, anything left (open follow-ups, failed tasks and their state). `ListAgents` to
   confirm spawned followers exited; a follower still listed after `DONE` => tell the user its window name.
   Desktop followers do not exit: ask the user once, for all `done` rows together, whether to
   archive them (`mcp__ccd_session_mgmt__archive_session`, one call per session); the app needs
   that yes. `failed` rows stay open.
11. **Keep the role.** The run ending does not release it: run `qflow role none` only when the user
    tells you to. `qflow role followers` exits 1 `deposed: <g> now led by <name>`, or a message
    `INFO: group taken over` arrives => another session took the group: stop the heartbeat, run
    `qflow role none -f`, tell the user who leads now, and stop leading (it refuses while followers are live; `-f` overrides). A follower kept open for more work still needs its leader.

## Do and tell

No card for steps the user always passes; do them, then tell in one line:
- the install after a merge the user OK'd (part of the land card, never its own question);
- a `landing: self` follower's land (it lands itself; you verify the `DONE`);
- spawning a ticket the user named and asked to start;
- cleanup (`MERGED ...: clean up`, `wt rm`) after a verified `DONE`; `wt rm -f` or a branch
  delete => a card first (step 7);
- copying a follower's findings or report into the plan dir.
Still a card: a behavior-change `ff` land (one per follower or batch, step 8), and every push.

## Sub-leaders

The user may make a follower **sub-leader** of one feature (a `/discuss` talk follower or a spawn)
to keep this pane quiet; it tells you with `INFO: sub-leader of <feature>`, mark its row. It is a
plain follower: it owns the talk on its own board and writes builder briefs. Its
`QUESTION: spawn builder <task>` with a brief path and the user's pick is the go: spawn (step 4,
within the max) from that brief, reply `SPAWNED <task>`, add the row, tell the user in one line.
It talks to its builders directly and copies you an `INFO`: note it on the builder's row, no
reply. You keep spawns, slots, verify and every push. Its row stays `working` until the user
closes the talk and does not hold up Finish; never offer to close it.

## Other groups

`qflow role ls [group]` lists the live leaders and followers of every group (or one):
`<group> <leader|follower> <name> <session id> <status>`. Cross-group messages go by
`SendMessage` to the name it prints (run it right before each send), first line
`[<task id or group>] PEER <your group>/<your name>: <one line>`.

- Followers may message other groups directly. They send you
  `INFO: agreed with <group>/<name>: <what>` for any cross-group agreement: note it in
  `children.md` on that task's row.
- A `PEER` message to you: answer it, or queue it like a `QUESTION` when it needs the user's
  judgment. Never hand a merge slot to another group's session.

## Follower in trouble

- Silent for long and `ListAgents` shows it idle with no message. Never read its pane or type into it. Try in order:
  1. `qflow role followers` row: status, age, pending `ask` (permission prompt text).
  2. `SendMessage` it `STATUS?` and wait for the reply.
  3. Read `FOLLOW-STATUS.md` in its worktree (the follow skill writes it when stuck).
  4. Still nothing: tell the user its window name.
- Follower gone (not in `ListAgents`) before `DONE`: mark `failed`, free its merge slot, report
  worktree + branch state.

## Leader handoff

Never `/clear` the leader: it gets a new session id, the group keeps the old one, and followers
see no live leader. Reset context with `/wt here` only. After `/wt here`, redo step 1 (tools) and
start the step 5 heartbeat again; both die with the old session (the `leader-heartbeat-start`
hook reminds you). The role itself needs nothing
extra: `wt here` moves the leader role to the new session, and followers look the leader up on
every send. After the restart, read `children.md` and HANDOFF.md, then run steps 2-4 of "Taking
over a group" to catch questions, merge requests and stalls the old session lost. One change to
step 3: send `INFO: new leader` only to a `live` follower that

- is `busy` or `waiting`, or shows any `<ask>` text;
- has an open item in HANDOFF.md or `children.md`: an unanswered `QUESTION`, `MERGE?`, `READY` or
  `BLOCKED`, or an answer or slot the old leader owed it;
- went `idle` less than 15 min ago or after HANDOFF.md was written: a message it sent may have
  crossed the handoff and be lost.

Skip the rest (long `idle`, nothing open): the message would wake it and rebuild its prompt cache
for a reply that tells nothing new. With qboard loaded, its questions for the user sit on its own
board, which this pane mirrors, and its next send finds you by itself. Keep its `children.md` row
as it is.

## Taking over a group

The old leader died, or the user says "lead group <g>":

1. `qflow role lead <g>`. Exit 1 (the old leader is still live, or handed off under 60 s ago) => tell
   the user who leads it; `qflow role lead <g> --force` only when the user says so. After `--force`
   over a live leader, `SendMessage` it `INFO: group taken over by <your name>, stop leading`.
2. `qflow role followers` prints one line per follower: `<name> <live|dead> <session id> <status> <age> <task> <ask>`.
3. `SendMessage` each `live` one: `INFO: new leader`. It answers like a `JOINED` message
   (task id, goal, worktree, PR, state, open discussion) and repeats any unanswered `QUESTION`,
   `MERGE?` or `READY`. A user choice in a reply => "put it on your own board", as in step 7.
4. Rebuild `children.md` from the replies; no plan dir yet => `plans/<YYMMDD>-<group>/`. `dead` followers => mark `failed`, tell the user.
