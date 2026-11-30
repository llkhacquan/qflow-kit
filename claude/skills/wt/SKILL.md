---
name: wt
description: "Worktree + tmux workspace manager with session handoff. Use when handing this session off to a fresh Claude (here - writes HANDOFF.md and respawns the pane), when reloading CLAUDE.md/hooks/skills/settings or a new claude binary while keeping context (restart), or when creating, removing, listing worktrees."
argument-hint: "[here | restart | switch | new <name> | rm [<name>] | close [-d]] [-b claude|qlaude]"
---

# wt - Worktree + Handoff

Two modes: **in-place handoff** (default) or **new worktree**.

## Route Decision

| User says | Action |
|-----------|--------|
| `/wt` with no clear intent | In-place handoff → jump to §Handoff |
| "new worktree", "fork to worktree", "new branch", `/wt new …` | New worktree → jump to §Worktree |
| "remove worktree", `/wt rm` | Remove → jump to §Remove |
| "close this session", "clean up and exit", `/wt close` | Close → jump to §Close |
| "switch to qlaude/claude", "swap backend", `/wt switch` | `wt switch` (restart on the other backend, same session) |
| "... with qlaude" / "... with claude" (any of the above) | Same route, add `-b qlaude` / `-b claude` → see §Backend |

---

## §Backend - claude vs qlaude

Two launchers, same `claude` binary:
- `claude` - main model on the Anthropic subscription.
- `qlaude` - optional, not in the kit: bring your own launcher on `PATH` that runs
  `claude --model @cf/<model>` through a proxy that routes `@cf/*` models to a gateway. Its
  subagents and side calls can still use claude models (opus, haiku) on the subscription.
  Without it, `wt` refuses `-b qlaude`, an `@cf/` model and `wt switch` with "qlaude not found".

Which one runs THIS session: the claude process args. `ps -o args= -p <claude pid>` containing
`--model @cf/...` = qlaude, else claude (`wt restart -n` prints the resolved command).

`wt new`, `wt here`, `wt restart` keep the backend of the claude in the current pane by default
(qlaude also keeps its `--model`, passed back as `QLAUDE_MODEL`). Switch only when the user asks:

| User says | Command |
|-----------|---------|
| `/wt new wtk with qlaude` | `wt new wtk -b qlaude` |
| `/wt here` with claude / "hand off to claude" | `wt here -b claude <HANDOFF.md>` |
| "restart on qlaude" | `wt restart -b qlaude` |
| "switch backend" / claude <=> qlaude | `wt switch` |

`-b` takes only `claude` or `qlaude`. Tell the user the backend in the respawn message when it
changes.

---

## §Handoff - In-place (`wt here`)

Reset context without losing place. Write handoff doc, replace current claude with fresh one.

**When:** context high, mid-task, `/compact` drops too much, sharp focus switch.
**Not for:** ending work (just exit), switching repos (use `wt new`), resuming later (`claude -c`).

`wt here` kills this session - no live peer remains to message. HANDOFF.md is the only carrier;
`SendMessage` cannot replace it.

**Auto-nudge:** the `context-full-warn` hook injects a `[context-full-warn]` line once the session
passes ~200k tokens, then once per 100k band after that. It is a prompt to *offer* the
handoff - finish or checkpoint the current step, then ask the user. Never respawn unasked.

### Steps

1. **Tasks travel by themselves** - `wt here` copies this session's task list into the new session before claude starts, and prints `tasks: carried N` (or `tasks: none carried`). Do NOT re-create them by hand. Run `TaskList` once and list only the *open* ones in `## Tasks` as a fallback for the rare failed carry. A lead/follow role moves too (`qflow role handoff`); nothing to do by hand.

2. **Save expensive results to `findings.md`** - a separate file, never inside HANDOFF.md.
   HANDOFF.md is a throwaway that the next handoff overwrites; findings must outlive it.

   Write an entry for anything this session ran that is costly to redo, in compute, time,
   tokens or money:
   - a PoC or experiment (new VM, throwaway branch, spike)
   - a profiling or benchmark run
   - a test call to a 3rd party (real API, real cluster, real device)
   - a long repro, a large research or measurement pass

   Nothing like that in this session → skip this step, create no file.

   Location:
   - Active plan exists → `{plan_dir}/findings.md`
   - Else → `plans/{YYMMDD}-{slug}/findings.md` (date from `date +%y%m%d`)

   The file is append-only: add new entries at the bottom, never rewrite older ones. A result
   that a later run proved wrong gets a one-line note pointing at the newer entry.

```markdown
## {what was tested} - {YYYY-MM-DD}
- setup: {VM / env / version / endpoint / data size - enough to rebuild it}
- command: {exact command or script path}
- result: {real numbers, or the raw response trimmed to the part that matters}
- conclusion: {what it proves}
- unknown: {what it does not prove, what was not tested}
- rerun: {how, and what it costs - "20 min on a 16-core VM", "~$2 of API calls"}
```

   Real numbers and real output only - no "it was faster", no rounded guesses. Raw output too
   big for the entry goes in a file next to `findings.md`, linked from the entry. Redact
   secrets/PII the same way as in HANDOFF.md.

3. **Carry standing rules** - run `wt-rules -r {rules} -w`. `{rules}` is an absolute path:
   - this session started from a HANDOFF.md with `## Standing Rules` → the path written there
     (reuse it even when the plan dir changed - the file stays put, the new HANDOFF.md points at it)
   - else → `{dir}/RULES.md`, where `{dir}` is where HANDOFF.md goes (step 4)

   It reads only what the user typed in this session, merges it into the existing file, and
   writes the updated list.
   Rules are lasting orders like "don't ask about X again" or "when all code is done:
   self-review, create PR, post to Slack, watch + merge". They carry over as guidance: the
   new session reviews them and may edit or drop stale ones. The user's newest word wins.
   A sonnet call does the extraction (~3s, ~$0.01), so you never read the prompt dump yourself.
   It prints the new list - glance at it, and if a line is plainly wrong, edit RULES.md.
   On failure it exits non-zero and leaves RULES.md untouched: say so and continue the handoff.

4. Write HANDOFF.md (tight, for a cold reader in the SAME repo/cwd).

   **Principle - compaction, not accumulation.** Reference artifacts (plan.md, commit SHAs,
   diffs, ADRs) by path - do NOT restate them. The fresh Claude is in the same repo and can
   read them. Carry only the live thread plus what lives nowhere else: gotchas, locked
   decisions, the next move. A handoff is the conversation squeezed to its resumable core.

   Location:
   - Active plan exists → `{plan_dir}/HANDOFF.md`
   - Else → `./HANDOFF.md`

   Omit any section with nothing real to say - short handoffs stay short.

```markdown
# Handoff - {one-line goal}
## Status
{one line: COMPLETE / N bugs left / mid-P02 / blocked on X - state at a glance}
## Origin
{ticket URL, slack thread, todos task - link, don't retell}
## Goal
{1-2 sentences}
## Standing Rules
{only if RULES.md from step 3 has rules. Omit when it says `(none)`.}
`{rules}` (absolute path from step 3) - the user's lasting orders as carried, a starting point to review, not a strict contract. Review them first, keep the valid ones, edit or drop stale, wrong or done ones, and tell the user in one line.
## Plan / Artifacts (READ FIRST)
{paths to plan.md + phase files, ADRs, relevant diffs, and `findings.md` from step 2 - the
settled detail lives here, do NOT copy it below. Omit if none.}
## Decisions (locked)
{settled calls NOT already written in the plan/ADR, so fresh Claude won't re-litigate.
Link if written elsewhere. Omit if none.}
- {decision} - {one-clause why}
## Done
- {completed steps as SHA + one line, not a re-narration of the plan}
## Next
- approach: {how}
- key files: {file:line}
## Tasks
{fallback only - `wt here` carries the real list. Open tasks, one line each, no
descriptions (they come with the carried tasks). Omit if no open tasks.}
- [~] {in-progress task title}
- [ ] {pending task title}
## Gotchas
{the gold: non-obvious traps that live nowhere else. Flag showstoppers "CRITICAL:". Omit if none.}
- build: {cmd}
- test: {cmd + what green looks like}
- CRITICAL: {trap that breaks things if missed}
## Git State
{only if uncommitted work exists. Omit on clean tree.}
- branch: {name}, {clean | N files dirty}
- this session: {files touched}
- DO NOT stage: {unrelated pre-existing dirty files, if any}
## Suggested Skills
{skills the next agent should invoke to continue - e.g. commit-verify, cook, pr-babysit. Omit if none.}
## Context
- cwd: {path}
## Open Questions
- {if any}
```

5. Tell user: "Handing off - HANDOFF.md at {path}. Respawning."
6. Run: `wt here <path-to-HANDOFF.md>` (add `-b qlaude|claude` before the path only if the user asked to switch)
   The new session starts in this session's own cwd (not the Bash cwd a `cd` moved). To move the work to another folder (e.g. a worktree), add `--cwd DIR` before the path; it is the only way to change a session's cwd (`wt restart` cannot).

### Desktop app (neither `$TMUX` nor `HC_TERMINAL_ID`)

`wt here` needs a terminal: tmux (`$TMUX`) or Herdr (`HC_TERMINAL_ID` set, no `$TMUX`; it splits a new pane and closes the old one). In the desktop app the `qdesk` mod hands off in place instead: same
session, so tasks, the lead/follow role and the messaging name stay; nothing to carry.

- Steps 1-4 as above (findings, rules, HANDOFF.md). Skip the `## Tasks` fallback.
- Step 5: tell user "Handing off - HANDOFF.md at {path}. Compacting at the end of this turn."
- Step 6: call `mcp__qdesk__handoff` with the absolute HANDOFF.md path, as the last thing in the
  turn, then end the turn. The conversation compacts when the turn ends; the next prompt carries
  HANDOFF.md verbatim, once. Read it as on a fresh start (Task Restore and Standing Rules Restore
  below still apply).
- No reload: CLAUDE.md, hooks, skills, settings and the claude binary stay as loaded; that takes an
  app restart. `-b` has no meaning here.
- Tool missing (qdesk not installed) => say so; the user can `/compact` by hand.

### Task Restore (new session)

Tasks are already there - `wt here` seeds `~/.claude/tasks/<new-session>/` from the old
session, and `TaskList` reads that dir per call.

On reading HANDOFF.md: run `TaskList` first, then continue from `## Next`. Only if it comes
back empty *and* HANDOFF.md has a `## Tasks` section, re-create those tasks via `TaskCreate`
(`[~]` → in_progress, `[ ]` → open) - the carry failed.

### Standing Rules Restore (new session)

If HANDOFF.md has `## Standing Rules`, read that RULES.md before anything else. Treat it as
guidance, not a strict contract: review each rule, keep the valid ones, and edit or drop stale,
wrong or done ones in RULES.md yourself. Tell the user in one line as your first message:
`Carrying N rules (dropped: ..., edited: ...)`, omitting the parts that are empty. Follow the
kept rules for the session. The user's newest word wins: when they change or lift a rule,
follow it at once; the next handoff's `wt-rules` picks the change up from the prompts. Rules travel only through `wt here` - a forked session (`wt new -s`)
has the old prompts in its transcript, and a plain `wt new` starts clean.

**Constraints:** tmux or Herdr required (desktop app: the section above). Session history lost. Path must not contain `' " $ \`` `\`.
Redact secrets/PII (API keys, tokens, passwords) - HANDOFF.md is plaintext on disk.

---

## §Worktree - New (`wt new`)

### Exact Commands

```bash
# Basic - create worktree, open bare claude
wt new <name>

# With task file - copies file as TASK.md, claude auto-reads it
wt new <name> -t <filepath>

# Follower in a lead/follow group (`lead` skill) - TASK.md gets "Group: <group>",
# claude starts with /follow, window moves right after the group's last window
wt new <name> -t <filepath> -G <group>

# Fork current session into worktree
wt new <name> -s

# Fork specific session
wt new <name> -s <uuid>

# Carry the main checkout's uncommitted changes (stash pinned by SHA); default carries nothing
wt new <name> -c
```

### Argument Rules

- `<name>` is ALWAYS the first arg after `new` - before any flags
- `<name>` must be kebab-case, no dots, no slashes, max 30 chars
- Flags (`-t`, `-s`, `-G`, `-c`) come AFTER the name
- `-G` needs `-t`, cannot mix with `-s`; group = the name the leader took with `qflow role lead`

### Common Mistakes - DO NOT

```bash
# WRONG - -t before name
wt new -t task.md my-feature

# WRONG - long flags are not supported
wt new my-feature --task task.md

# CORRECT
wt new my-feature -t task.md
```

### What Happens

1. Creates `worktree/<name>` on branch `<user>/<name>`
2. Default: the new worktree starts clean, main keeps its changes. With `-c` and a dirty main: stashes (`-u`, pinned by SHA), applies the entry in the new worktree and back in main, drops that entry
3. Symlinks CLAUDE.local.md + .claude/settings*.json
4. Symlinks paths from `.wt-sync` if present (gitignored files like 1password .env). qflow's `.wt-sync` links `plans/`, so a worktree's plans write through to the main checkout; a real dir already at the target is skipped
5. Copies nvim session (paths rewritten)
6. Opens tmux window with one pane (claude)
7. Launches claude (or qlaude - same backend as the current pane, or `-b`):
   - `-s` → `claude --resume <id> --fork-session`
   - `-t -G` → `claude '/follow'`
   - `-t` → `claude 'read TASK.md and continue'`
   - neither → bare `claude`

### After Creation - Tell User

- Worktree at `worktree/<name>`
- Branch: `<user>/<name>`
- Switch: `prefix+W` or `tmux select-window -t <name>`

---

## §Remove (`wt rm`)

### Finish this worktree (`wt rm -y`)

The work is done and the user wants this worktree gone. Run it from the claude inside the
worktree:

```bash
wt rm -y
```

1. Refuses if the worktree has uncommitted or untracked files. Nothing is removed; commit them,
   or ask the user before `wt rm -y -f`, which drops them.
2. Runs `git fetch origin`, then deletes the branch only if it is merged into the default
   branch (local or `origin/`). Not merged → the branch stays. A squash merge does not count.
3. Drops this session's lead/follow role (`qflow role none`), stops this claude, removes the
   worktree, closes the tmux window.

`wt rm -y` ends this session - nothing you write after it reaches the user. Say what will
happen first (worktree removed, branch deleted or kept), then run it as the last command. The
transcript stays in `~/.claude/projects/`.

### Other forms

```bash
wt rm <name>        # remove specific worktree, branch kept
wt rm -y <name>     # no prompt, dirty refuses, branch deleted only if merged
wt rm -f <name>     # force remove + delete branch, merged or not
wt rm               # auto-detect from cwd, prompts y/N (no tty in claude's Bash: use -y)
wt rm -f            # force auto-detect + delete branch
```

Auto-detect: must be under `<repo>/worktree/`. Refuses if in main repo. With `-y` it falls
back to the window's `@wt_name` when an earlier `cd` moved the cwd out of the worktree.

---

## §Close (`wt close`)

End this session from anywhere: the main checkout or a wt worktree.

```bash
wt close        # main checkout: checkout master, pull --ff-only, stop claude, kill window
wt close -d     # same, and delete the branch it left, only if merged into master/main
wt close -f     # skip the clean-tree check
```

- In a wt worktree it runs `wt rm -y` (`-f` => `wt rm -y -f`); see §Remove.
- In the main checkout: refuses on a dirty tree (`-f` skips). `git fetch` and `git pull` failures
  only warn. A squash-merged branch does not count as merged, so `-d` keeps it.
- Kills the whole tmux window, every pane in it (nvim too).

`wt close` ends this session - nothing after it reaches the user. Say what will happen first
(branch checked out, deleted or kept), then run it as the last command. Neither tmux nor
Herdr (or Herdr, main checkout) => it does the git part and asks the user to exit claude.

---

## Full CLI Reference

```
wt new <name> [-t <file>] [-s [id]] [-b claude|qlaude] [-c]   Create worktree + tmux window
wt here [-b claude|qlaude] [--cwd DIR] [<file>]  Respawn pane with fresh claude (in DIR)
wt restart [-n] [-b claude|qlaude]     Respawn pane, resume this session (-n = dry run)
wt switch [-n]                        Restart on the other backend (claude <=> qlaude)
wt rm [-f] [-y] [<name>]               Remove worktree
wt close [-d] [-f]                     End this session (master pulled, window closed)
wt ls                                  List worktrees (live busy/idle per worktree: `ListAgents`)
wt -h                                  Show help
```
