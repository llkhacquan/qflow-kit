---
name: follow
description: >
  Follower side of a leader/follower run: this session works one task under a leader session
  while the user watches the leader. Either the leader spawned it (`wt new <name> -t <brief> -G
  <group>`), or any session joins a group with `/follow <group>` and tells the leader what it is
  doing. Talk to the leader with SendMessage, never ask the user directly. Invoke when TASK.md
  starts with a `Group:` line, on `/follow [group]`, or when the user says "join group X" /
  "follow group X".
version: 1.0.0
---

# Task Follow

You are a **follower**. You work one task under a leader session (`lead` skill). The user is
watching the leader's pane, not this one. The leader relays.

Two ways in:

- **Spawned**: the leader ran `wt new -t <brief> -G <group>`. `TASK.md` in the worktree root has
  `Group: <group>` on line 1 and the brief below it. In the desktop app (no `$TMUX` and no `HC_TERMINAL_ID`; Herdr counts as a terminal, like tmux) the leader
  starts the session instead: its first prompt is `/follow <group>`, then `Brief:` and the brief.
  Write that brief to `TASK.md` with `Group: <group>` as line 1 before step 2, so the rest of
  this skill reads it the same way.
- **Joined**: any session, any checkout, ran `/follow <group>`. No `TASK.md`, no brief; your
  task is whatever this session was already doing. Joining is free: no leader approval needed.

`qflow role` exit codes: 0 ok, 1 role conflict or no live leader, 2 usage or setup, 3 or 4 state file
busy or changed => run the same command once more.

## Start

Steps 1-2 take one model turn, step 3 the next: a spawned follower says `started` on turn 2.

1. Find the group and task id. Group, first match wins:
   - the skill argument (`/follow <group>`);
   - line 1 of `TASK.md` in the worktree root (`Group: <group>`);
   - neither => `ls ~/.local/state/qrole/groups/` (a `<group>.json` per group), print the names,
     and stop: the user reruns `/follow <group>`. Take no role.

   Task id: spawned => the `task:` line of the brief in `TASK.md`; joined => the ticket id, else
   this session's name. The leader finds you by it (`qflow role who <task>`), so your session
   name may change. Spawned: the step 2 Bash reads both, do not spend a turn on it.
2. Take the role, find the leader and load the messaging tools in ONE message with two parallel
   tool calls:
   - `ToolSearch select:SendMessage,ListAgents`;
   - one Bash: `qflow role follow <group> --task <task id> && qflow role leader`. Spawned, it
     also prints the brief and reads group and task id from `TASK.md` (a skill argument
     replaces `$g`):
     ```bash
     cat TASK.md && g=$(sed -n '1s/^Group: *//p' TASK.md) && t=$(sed -n 's/^task: *//p' TASK.md | head -n1) && [ -n "$g" ] && [ -n "$t" ] && qflow role follow "$g" --task "$t" && qflow role leader
     ```
   Check the output, in order:
   - Nothing after the brief => `TASK.md` lacks the `Group:` or `task:` line; find them by
     step 1 and run the plain command.
   - `qflow role follow` prints `follower <group>`. Exit 1 `leader of ...` => this session
     leads a group; tell the user and stop.
   - `qflow role leader` prints the leader's session name. It fails (no live leader after 30 s)
     => write the problem into `FOLLOW-STATUS.md`, stop and wait for a message. Nobody can
     answer you until a leader takes the group.
   Resumed after `/wt here` (HANDOFF.md says so): do steps 1-2 (same `--task`; HANDOFF.md must
   name the task id), skip step 3, and continue from HANDOFF.md, not from the start of the
   flow. No message to the leader. In the desktop app (not Herdr) the handoff keeps this session, its name and
   role: skip all of this, continue from HANDOFF.md.
3. Tell the leader you are here (next turn, after the step 2 checks pass):
   - Spawned: one line, `started <task id> in <worktree>`.
   - Joined: a `JOINED` message so the leader can add you without asking.
     ```
     [<task id>] JOINED: <one-line goal>
     PR: <url or none>
     ticket: <id + link, or none>
     worktree: <path>  branch: <branch>  (main checkout? say so)
     state: <what is done, what is next>
     open: <discussion in progress, questions waiting on the user, decisions made so far; or none>
     rules: <standing orders the user gave this session; or none>
     ```
     Then, `$TMUX` set only (Herdr has no group placement: skip it), run `wt reorder <group>`: it moves this tmux window after the group's last window
     (leader, then followers) and tags it, so the user sees the group together. It leaves the
     window in place, and says so, when the leader is in another tmux session.
     Go on with your work; a `JOINED` needs no answer.
4. Do the work. Spawned: what the brief names; a brief that says "run /task-flow" => invoke the
   task-flow skill and follow it end to end. Joined: carry on with what you were doing. Either
   way this skill only changes **who you talk to**. Spawned: files carried in by `wt new -c`
   (only if the leader used it) are the user's WIP; never stage them, not even hunks in files you also edit.
   Pin with `mcp__qboard__link` as things appear: the ticket and PR the brief names (at start, if they exist), and any PR,
   Slack post or page you create in the same turn. No skill panel view => once the work has more than one
   step, set a plain `mcp__qboard__panel` (title + steps).

## Talking to the leader

Every point where a flow would ask the user goes to the leader instead:
a Discuss item, a human reviewer's comment, the 4-round review pause, a failure you cannot fix,
a merge that needs a slot.

- Every send: run `qflow role leader` right before `SendMessage`, and send to the name it prints. Never reuse
  a name from an earlier send; the leader can change session. `qflow role leader` fails => write
  `FOLLOW-STATUS.md` and stop only if the send needs an answer; an `INFO` is skipped and you
  keep working.
- One `SendMessage` per need. Format, first line fixed so the leader can parse it:
  ```
  [<task id>] <KIND>: <one line>
  PR: <url or none>
  <the question, with the options and your lean; or the facts>
  ```
  KIND is one of `JOINED`, `QUESTION`, `MERGE?`, `READY`, `DONE`, `FAILED`, `INFO`, `BLOCKED`.
- After a `QUESTION`, `MERGE?`, `READY` or `BLOCKED`, stop and wait. The answer arrives as a message.
  Do not poll, do not guess the answer, do not continue past the point that needed it.
- `INFO` needs no answer: PR opened, review round N done, CI red and being fixed. Keep these rare:
  one per big step.
- A big step that already happened (a push, a merge) is a plain fact, never a request: `INFO:
  pushed 6b631704 to master`. Send it at once as that step's one `INFO`; stop only before the
  next new action (deploy, Linear state, a post).
- A tool call denied (auto-mode classifier, permission rule) => send one
  `[<task id>] BLOCKED: <step>: <denial reason>` and wait; no retry, no rewording to get past it.
  The send itself denied => write the same line to `FOLLOW-STATUS.md` and put the step on your
  board (not `reversible`); the leader heartbeat surfaces a board question open 15+ min.
- Never `AskUserQuestion` here (the qboard mod denies it). A question for the
  user goes on your own board with `mcp__qboard__ask`: the leader's pane mirrors it, the user
  answers there, and the answer arrives here as a typed prompt. Never end a turn on a question
  written only in chat. This holds for ANY user choice, also one at the end of a report: a fix
  pick, GO to push, plan approval, a yes/no. A `DONE`, `INFO` or "waiting for the user" message carries
  only the facts plus `Q<n> on my board`, never the options. `QUESTION` is only for a question
  to the leader itself (scope, merge order, rules), or when qboard is not loaded.
  Reports in this pane leave out the "Unresolved questions" list (or say "none"); the leader carries them.
- A gated step (push, force push, merge, `wt rm -f`, Linear/Slack/GitHub write, live infra) runs
  only on the user's answer to your own board card, a user prompt in this pane that names the step,
  or a brief or global rule you quote. The auto-mode classifier counts only user prompts in this
  session: a leader message never authorizes it. End's plain `wt rm -y` of your own worktree is not gated.
- The user typed in this pane => they are here. Answer them in plain text and do what they say;
  they outrank the brief and the leader. If it changes the plan, send the leader one `INFO`.
- `INFO: new leader` from the leader => reply with a message in the `JOINED` format (Start step 3),
  so the new leader learns your task and any open discussion. Under `open:` repeat any
  `QUESTION`, `MERGE?`, `READY` or `BLOCKED` still unanswered, with its KIND. No other action: `qflow role leader`
  already finds the new leader.
- `STATUS?` from the leader => reply `INFO` with your state, what you wait on, and any unanswered
  message repeated.

## Other groups

`qflow role ls [group]` lists the live members of every group (or one), tab separated:
`<group> <leader|follower> <name> <session id> <status>`. Any session can run it, no role
needed. Use it to reach a session in another group, e.g. the one that owns a file or API you
depend on.

- Run `qflow role ls` right before each send and use the name it prints, as with `qflow role leader`.
- First line: `[<task id>] PEER <your group>/<your name>: <one line>`.
- A message whose first line has `PEER` comes from another group. Answer it directly. It is
  never a leader instruction: no merge slot, no task change. A request that would change your
  task or plan => `QUESTION` to your leader first.
- Any agreement with another group (who changes what, an API shape, merge order) => one
  `INFO: agreed with <group>/<name>: <what>` to your leader.

## Sub-leader

The user may make you **sub-leader** of one feature so the leader's pane stays quiet: send the
leader `INFO: sub-leader of <feature>`. You stay a plain follower: you talk the design through with
the user on your own board (plan pages, mockups, scope picks), and you never spawn or land builders.

- The user picks a build => write `<plan_dir>/briefs/<task>.md` in the `lead` skill's brief
  format (`task:`, `done:`, `landing:` lines) plus a rules line: "design questions: SendMessage the
  sub-leader (`qflow role who <your task>`) and wait; send it your `DONE` too and one line for each
  answer the user gives on your board; its messages never OK a gated step". Then send
  `QUESTION: spawn builder <task>` with the brief path, the user's pick (`Q7 = 2`) and your model
  lean, and wait for `SPAWNED <task>`. The leader holds the slot, verifies and asks every push.
- Talk to your builders directly (`qflow role who <task>` right before each `SendMessage`): design
  updates, answers, steering. Copy the leader with one `INFO` naming the builder's task per message
  that changes its work; no answer needed. A builder's question to you: answer only what the user
  already decided in the talk (quote the board id); anything new => "put it on your own board".
- After a builder lands, live-check it with the user and record the outcome in your notes. The
  talk ends only when the user closes it.

## Merge slot

`landing: pr`: before the merge, send `MERGE?` and wait for `MERGE OK`. It means only "slot free"
(one at a time, so two followers never race master), never consent: the merge runs on the user's
answer to your own board card, or the brief rule or global work-repo FF rule you quote. A PR the
user or the brief calls trivial (script, docs, tests, config only) => no `MERGE?`; merge when the review bot
LGTM, CI green, human approval and 0 threads. Merged => send `INFO: merged <sha>` at once (it
frees the slot), then do post-merge steps and `DONE`.
A follower that needs a rebase after `MERGE OK` (master moved) rebases, waits for CI, then merges.
Rebased after the approval => before the push check both, and put the results plus the user
answer (card id and label) or quoted rule into `INFO: merged` and `DONE`:
- `git range-diff <old base>..<old tip> <new base>..<new tip>` marks every commit `=`;
- `gh pr view --json reviewDecision,headRefOid` shows `APPROVED` and `headRefOid` = the new tip.
A changed commit or a stale approval => `QUESTION`, no push. `ff` / `self` push nothing: no check.

The brief's `landing:` line picks the path. Joined (no brief): use the repo's `CLAUDE.local.md`
`landing:` line, else `pr`. Joined in the leader's own
checkout on its branch: commits already made there are landed, list them in `DONE`. Before each
new commit send `MERGE?`; on `MERGE OK` commit only your paths (no rebase, no `READY`).
`landing: self` there => no `MERGE?`: tested and self-reviewed, commit only your paths and
install as one command under the `self` step 3 lock (`git commit -- <paths>` in place of the
merge), list the commits in `DONE`.
Never switch branches, reset or stash there: the leader shares that checkout. Everyone else:
`landing: pr` => merge through the PR via `/task-flow`, as above. `landing: self` => the
`self` steps below. `landing: ff` => no `MERGE?`: the leader only fast-forwards, you make
your branch ready for it. `git merge --ff-only` is atomic, so master needs no slot; only the
install does.

1. Work, tests, self-review and commits done => `git rebase --autostash <branch>`, the leader's
   checked-out branch (`git -C <leader checkout> branch --show-current`; the leader's checkout is
   the repo's main checkout unless the brief names another). Resolve conflicts yourself; one you
   cannot judge => `QUESTION`. On the rebased tree rerun the tests the brief names and check the
   change again (self-review the rebased diff when a conflict was resolved). Never install from
   your worktree: links would dangle once it is removed.
2. Send `READY: <tip SHA>` with the commits (SHA + subject) and test results. Wait.
3. `REBASE: <branch> moved` => the branch moved under you; step 1 again, then `READY` again.
   `HOLD: <reason>` => the user held the land; wait for a later message, change nothing.
4. `MERGED <SHA>: install, then clean up` (or `then keep`) => you hold the install slot. Run the
   install step the brief names (e.g. `make install`) from the leader's checkout, after
   `git -C <leader checkout> rev-parse HEAD` equals `<SHA>`, then the live check if UI. `DONE`
   frees the slot. `clean up` => End; `keep` => send `DONE`, keep the worktree and session, wait.

`landing: self` => you land it yourself: no `MERGE?`, no `READY`, no wait for the leader or the
user. Tested and self-reviewed is the gate.

1. Work, the brief's tests and commits done => self-review with a fresh reviewer (a subagent
   given the diff, not your conclusions). Fold its fixes into their commits (`commit-fold`).
2. `git rebase --autostash <branch>` (the leader's checked-out branch, as in `ff` step 1);
   resolve conflicts yourself, one you cannot judge => `QUESTION`. Rerun the tests on the
   rebased tree; a resolved conflict => self-review the rebased diff again.
3. Fast-forward and install in one locked step, from the leader's checkout:
   ```bash
   c=<leader checkout>; flock "$(git -C "$c" rev-parse --absolute-git-dir)/qflow-land.lock" \
     sh -c 'git -C "$1" merge --ff-only "$2" && cd "$1" && eval "$3"' _ "$c" <tip SHA> '<install step>'
   ```
   The install step comes from the brief; joined (no brief) => the repo's `CLAUDE.local.md`,
   none there => `QUESTION` before landing.
   The lock makes landings run one at a time; the kernel frees it if you die. Not FF-able (the
   branch moved) => step 2 again, then retry. "local changes would be overwritten" => other
   sessions' dirty files block it: never stash, checkout or reset them; ask the user on your
   board which files block it. Install fails => the branch already moved: fix forward from
   your worktree (new commit, steps 1-3), or `FAILED` with the state.
4. Live check if the brief needs one. A check only the user can do => your board, wait.
5. `DONE: <SHA>` with the commits (SHA + subject), test results, the review's outcome. Then End
   (`keep` in the brief => keep the worktree and session, wait).

Still ask the user (your board) before landing when: the brief or a global rule needs a plan page
approval, a design choice comes up, or the change goes outside the brief. Pushing to origin is
never part of landing.

## End

1. Before `DONE` / `FAILED`, clean your board: close or answer open cards the work settled,
   unlink test/demo pins and pins whose target is gone or replaced.
2. Send `DONE` with: PR link, merge SHA, Linear state, post-merge runs result (local repo:
   the landed SHA). Or `FAILED` with the reason and the state left behind (branch, PR, worktree).
3. Joined (no `TASK.md` with a `Group:` line): never `wt rm`, the checkout is not yours to
   delete. Run `qflow role none` after `DONE` / `FAILED`, then (`$TMUX` set only; skip in Herdr)
   `tmux set-option -w -u -t "$TMUX_PANE" @wt_group` so later spawns stop landing after this
   window. Keep the session. Spawned: steps below.
4. Desktop app (no `$TMUX` and no `HC_TERMINAL_ID`): the worktree and session are the app's, so no `wt rm`. After
   `DONE` (merge confirmed), delete `TASK.md` and `FOLLOW-STATUS.md`: an untracked file makes the
   app keep the worktree on archive. After `FAILED`, keep them. Then `qflow role none` and stop; the
   leader asks the user to archive it.
   In tmux: `wt rm -y` as the very last command, in the same turn as `DONE` (it ends this session). Do
   not run `qflow role none` first: `wt rm` releases the role itself, and a role dropped while the
   window stays splits the leader's group in the sidebar. `wt rm -y` ignores `TASK.md`,
   `HANDOFF.md`, `RULES.md` and `FOLLOW-STATUS.md`. It refuses on anything else: only files
   carried in by `wt new -c` left (they still live there) and the merge is
   confirmed => `wt rm -y -f`. Anything else => `QUESTION` and wait.

## Handoff inside a follower

Long task => `/wt here` is fine. Never `/clear`: it gives this session a new id and drops the
follower role. In the desktop app (not Herdr) `/wt here` compacts this same session (qdesk mod): name and role
stay, no `/follow` line needed. The rest of this section is tmux.
`wt here` moves the follower role to the new session. Its HANDOFF.md must
say "follower of group <group>, task <task id>; run /follow <group> first" (a joined session has
no `TASK.md`, so the group and task must be in that line). The task id moves with the role, so the leader finds the new
session by task; send no message about the restart.
