# Claude/Codex Status Detection

Sidebar shows a per-card status (running / needs-input / done / idle) and Claude's live verb (`Crafting…`, `Pondering…`, …). With tmux 3.9+ the active states come from Claude's own OSC 7501 report (step -1 below). Otherwise they come from the sidebar-feed mod, Claude's sessions registry, and terminal capture + pane title heuristics.

## Why

Claude's TUI renders directly to the terminal — no IPC socket, no log file, no signal. The only stable observation surface is the rendered output. Sidebar treats every Claude pane like a black box and reads its surface to infer state.

This is intentionally heuristic: patterns may shift across Claude Code versions. The trade-off is zero coupling — the sidebar works against any version of Claude that follows the broad rendering conventions, no plugin protocol to keep in sync.

## What states we detect

| Status | Trigger | Border / badge |
|--------|---------|-----------------|
| **running** | Sessions-registry `busy`, `ctrl+c to interrupt` / `esc to interrupt` line in pane bottom, or braille spinner in pane title | Rainbow ` <verb> ↗ ` border label, green stripe |
| **needs-input** | Sessions-registry `waiting`, mod `AskUserQuestion`, permission prompts, `[y/n]`, numbered options, `Esc to cancel` dialogs | Peach ` asking ? ` border, blink |
| **done** | Status file marks transition `running -> idle` while user wasn't looking | Yellow ` done ● ` border |
| **error** | Error detected in pane | Red border |
| **idle** | None of the above | No badge |

## How — running detection

`status.go:effectivePaneStatus` resolves status through a priority chain:

-1. **OSC 7501 program status** (highest priority, needs tmux 3.9 / tmux master since commit `434ab3a2`) - Claude Code (2.1.295+) reports its own state with `OSC 7501`, but only after its probe `OSC 7501 ; ?` gets a reply. tmux 3.8 never replies, so under tmux 3.8 Claude sends nothing and `#{pane_program_state}` is empty. Newer tmux answers the probe and keeps the last report per pane as `#{pane_program_state}` / `#{pane_program_name}` / `#{pane_program_message}`; it drops the `kind` field and any report with an `id` (subagents). `loadTree` reads `#{pane_program_state}` and `programPaneStatus` (called in `tree.go` before `paneStatusWithFeed`) maps `working` -> running, `blocked` -> needs-input, `error` -> error. Claude also reports `working` (message `1 shell still running`) while idle with only a background shell; `programPaneStatus` ignores `working` when the sessions registry says `shell`, so the card falls through to the chain below, which shows `waiting`, and the `🐚 N shells` badge (when `show_shells` is on) shows the shell. `idle`, `done` and empty fall through to the chain below, so the running->idle done transition and the background-subagent `agents_only` case keep working. Measured with tmux master and Claude 2.1.325: startup `idle`, a command `working` with the tool text as message, end of turn `done`, an `AskUserQuestion` dialog `blocked` with message `answer: <question> (<options>)`. Not yet measured: the message on a permission dialog.
0. **sidebar-feed mod** (first after step -1, only when the mod is loaded) - the Claude Code mod in `claude/mods/sidebar-feed/` writes `session/<sessionId>.json` under the sidebar state dir on session, prompt, turn, tool and spinner events. The file carries `v: 1` and `auth`, what the session's env bills: `bedrock` or `vertex` (`CLAUDE_CODE_USE_BEDROCK` / `CLAUDE_CODE_USE_VERTEX` set to 1, true or yes), `api` (`ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` set), or empty for the global login. The mod reads those names for presence only, no value is written. The field shapes are pinned by `schema/testdata/session.json`, which the Go golden test writes, plus `claude/mods/sidebar-feed/tests/session-golden.ts`, the same object for the mod test. An installed mod change reaches a live session when its turn ends, no restart. It sets `needs-input` only for an `AskUserQuestion` call; a permission dialog reaches the card through the registry `waiting` check below. A headless session (`claude -p`) writes no feed file, so a child run inside a pane never takes over that pane's card. `feed_watch.go` watches that dir and `feedForPane` picks the newest entry for the pane. Whatever the feed status, a live sessions registry `waiting` shows `needs-input` and the steps below are skipped: Claude writes `busy` within 30ms of the dialog closing (after Esc it may write `shell`; not verified), so `waiting` means a dialog is open now. The feed cannot show it on its own. A dialog opened by a PreToolUse hook that answers "ask" (the auto-approve gate) was seen to leave the feed at `running` for minutes (no mod event set `needs-input`). A background subagent's dialog leaves the feed at `running` with newer tool calls from sibling subagents, or at `idle` when the main turn has ended. Otherwise the feed's `running` is used as-is and the steps below are skipped. Its `idle` means no status, unless the sessions registry still says `busy`: Claude keeps `busy` after the main turn ends while a background subagent runs (a background Bash shell gives `shell`, not `busy`), so the card shows `running` and the row carries `agents_only`, which sidebar-rust draws as a blue `agents` label with no stale tool line. A feed `idle` with registry `shell` (turn over, a background shell such as a `gh-wait` or a Monitor still running) shows `waiting`: not done, not active; sidebar-rust counts it in the leader rollup as `w waiting` and draws `w` on the follower row. The card headline then shows `⏳ <waitingOn>` (`cardJobLine`): the mod saves the description of the main loop's last background Bash or Monitor call, e.g. `Wait for PR #123 approval`, and the task title drops below it, as it does under a live tool line. The `running` -> `waiting` edge is a turn end, like `running` -> no status: it sets the sticky `done` and the `asked` flag, and the row carries `asked` with status `waiting`, so a follower that ended its turn on a question counts as asking, not waiting. Its `needs-input` is checked against the sessions registry (`feedPaneStatus`): the mod gets no event when a permission dialog is approved, so the feed keeps saying `needs-input` until the tool call returns. Claude writes registry status `waiting` while a dialog is open and `busy` once it closes, so the card shows `running` when the registry says `busy` with a `statusUpdatedAt` newer than the feed's `since` (the time the feed status last changed; a feed with no `since` counts as older). A `busy` from before the ask means Claude has not written `waiting` yet, and the card stays `needs-input`. The terminal scan is not used here: it reads screen text, and a change in Claude's layout can hide the dialog from it. Only when the registry has no live entry for the session does the scan decide, and then a refresh with no capture for the pane keeps `needs-input`. The check is skipped when the feed's tool is `AskUserQuestion` (the mod clears that one itself when the answer arrives). The same entry supplies the verb, the `asked` flag, the live tool line (with the subagent type of an Agent call), the context numbers, and the model name and effort of the main loop's last model request. The mod measures context and cost when a turn ends, so mid-turn the card shows the last turn's numbers; `contextRowText` draws no context row before the first measure. It is also the source for Claude's working directory, and for the pane's session id when the registry `tmux` field has no live entry for the pane. The entry carries the card title too: on each prompt the user types, the mod asks haiku through `$.model.complete` for a 3-6 word title (a URL-only prompt gets a fixed title with no model call, `/clear` ends the old feed and the new session's feed starts at its first prompt or turn, a resumed session reads the title back from its own feed file when the reaper has not deleted that file yet, so a restart within minutes keeps the title and a later `claude --resume` starts with none), and `sessionTitle` returns it. The mod drops an answer that reads as a reply and not a title (more than 8 words, or an opening like `I don't`, `Sorry`, `Sure`), so the title shown before the call stays. A pane with no feed entry shows Claude's pane title. Each title call's tokens, latency and failure reason are appended as one JSON line to `title-log/<sessionId>.jsonl` under the sidebar state dir. The daemon's feed reaper runs at start and every 5 minutes. It deletes a feed file whose status is `ended` or whose pane is gone. It also deletes a file in a live pane, readable or not, when the sessions registry has no live pid for its session and the file is older than one minute. It deletes a title log once its session's feed file is gone. An entry is ignored when its status is `ended` or the sessions registry has no live pid for its session, so a pane with no live feed entry falls through to step 1. The mod's write is not atomic: a file that fails to parse keeps the last good entry.
1. **Pane title** - `claudeTitleStatus`: braille spinner (`⠐⠒⠖`) or title suffix.
2. **Pane-state** - a positive `running` / `needs-input` / `error` / `done` carried on the captured `PaneState`.
3. **Sessions registry** (`claudeRegistryOrScan`, the running/idle floor) - reached when nothing above fired, or pane-state said `idle`. Three sub-steps, in order:
   - **terminal-scan `needs-input`** wins first - the registry status is still `busy` for a moment while a permission box renders, so trusting registry `busy` here would mask a live ❓.
   - **registry `waiting` → needs-input, `busy` → running, `shell` → waiting** - Claude Code self-writes `~/.claude/sessions/<pid>.json` with a coarse `busy` / `waiting` / `idle` / `shell` status (first-party, no hook, no fork). `waiting` means a dialog is open (permission prompt, question, plan approval). Joined to the pane by the registry's own `tmux` field (`session:@win.%pane`); liveness re-checked with `kill(pid,0)` on read because an EDR SIGKILL leaves the file stale with no fsnotify event; one probe per pid per tree reload (memo cleared at each reload start, capped at 500 ms for reads between reloads). This is the primary running signal for a session with no mod.
   - **terminal-scan running** - last-resort heuristic: `claudeTerminalStatus` against the cached capture (long form, `-S -100`), **bottom-15-line slice** to dodge scrollback, any line with `ctrl+c` + `interrupt` = mid-response. The short-line needs-input checks (permission prompt, `[y/n]`, numbered options) read each line only up to a side panel border (two spaces, then `│`), because a mod that draws a panel beside the transcript pads every pane line to full width.
4. **Verb-as-running** - if `extractClaudeWorkingVerb` finds a verb but no status was detected, treat as running (`tree.go`, below).

Registry approach is first-party; the terminal-scan heuristic is inspired by [claude-tmux](https://github.com/nielsgroen/claude-tmux)'s structural detection.

## How — verb extraction

`status.go:extractClaudeWorkingVerb`. Claude prints the rotating status verb on its live status line. The format has shifted across versions:

```
# legacy
✦ Crafting… (25s · ↑ 421 tokens · esc to interrupt)

# newer (no "esc to interrupt" suffix, may use "·" glyph)
· Combobulating… (3m 45s · ↓ 10.9k tokens · thought for 1s)
```

Algorithm:

1. Read the cached pane capture (long form, `-S -100`; falls back to short).
2. Slice to the bottom 15 lines.
3. Walk **bottom-up** (newest first) — the freshest line wins.
4. Find a line where `… (` appears AND the parens contain `token`.
5. Take the substring up through `…` (inclusive).
6. The last whitespace-delimited token of that substring is the verb.
7. Sanity-check it ends in `…` and has letters before the ellipsis.

The `Word… (... tokens ...)` shape is the anchor — narrative prose almost never matches. Versions of Claude that include or omit `esc to interrupt` both work because we don't depend on it.

No regex. Reuses already-fetched capture data — zero extra tmux calls. Returns `""` if no match. Caller falls back to title-derived intent or `"Claude Code"`.

### Verb also drives status

When `claudeTerminalStatus` and `claudeTitleStatus` both come up empty (which they do on the new Claude format — no `ctrl+c to interrupt` text, no braille spinner in title), the verb's presence is itself the running signal. `tree.go` overrides:

```go
verb := extractClaudeWorkingVerb(pane.PaneID)
if verb != "" && status == "" {
    status = "running"
}
```

So the rainbow border + spinner badge fire correctly even when the legacy detection paths miss.

The verb shows up in two places:

- **Intent line** — `Crafting…` (verb verbatim, with trailing ellipsis).
- **Top border label** — ` crafting ↗ ` (lowercased, ellipsis stripped, alongside the rotating arrow), drawn by `sidebar-rust/src/ui/cards.rs`.

## Why scraping, not statusline

`statusline-wrapper.cjs` (the Claude Code statusline hook) receives stdin JSON with `sessionId`, `model`, `cwd`, and other fields. The live verb is **not** included — it's rotated client-side in Claude's TUI render loop and never persisted. Statusline can't get it without doing the same scrape from a different process.

Capture-based scraping wins: data is already cached for `claudeTerminalStatus`, no new IPC, no new file.

## Tests

`status_test.go:TestExtractClaudeWorkingVerb` covers:
- Full status line (`✦ Crafting… (25s · ↑ 421 tokens · esc to interrupt)`)
- `ctrl+c to interrupt` variant
- Verb buried near the end of a long capture (within bottom-15)
- No interrupt line → empty
- Interrupt line without verb shape → empty
- Verb in scrollback only (out of bottom-15) → empty

## Implementation

| File | Symbol | Responsibility |
|------|--------|----------------|
| `status.go` | `effectivePaneStatus` | Top-level priority chain: mod session file > title > pane-state > registry/scan floor |
| `status.go` | `claudeRegistryOrScan` | Running/idle floor: scan needs-input > registry waiting/busy > scan running |
| `sessions_watch.go` | `sessionRegistryStatus` | Registry `busy` → running, `waiting` → needs-input, with `kill(pid,0)` liveness on read |
| `status.go` | `claudeTerminalStatus` | Bottom-line scan for running/needs-input |
| `status.go` | `extractClaudeWorkingVerb` | Verb extraction from interrupt-line |
| `status.go` | `claudeTitleStatus` | Pane title suffix parser |
| `sessions_watch.go` | `SessionRegistryWatcher` | fsnotify watch on `~/.claude/sessions`, prunes dead-pid files |
| `tree.go` | `loadTree` (intent + verb assembly) | Wires verb into card rows |

## Pitfalls observed

- **Don't scan the full long capture for the verb** — code samples or earlier turns containing `Word… (... tokens ...)` can false-hit. Bottom-15 slice + interrupt-line anchor is what makes it reliable.
- **Don't trust pane title for the verb** — Claude usually sets title to the user's prompt summary, not the rotating verb.
- **Don't treat `running` as "title is verb"** — title can be the user's prompt while the rendered TUI shows the verb. They're different sources.
