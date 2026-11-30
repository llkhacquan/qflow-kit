# Pane header (Herdr)

`qheader` is the header mod on every pane of the `qflow` Herdr layout: our copy of Herdr's shipped `pane` header plus the short form of the session's [panel](qboard.md#session-panel). Code: `herdr/mods/qheader/`, layout `herdr/layouts/qflow.json` (`pane.header`, 60 px). The full panel shows in the side panel ([herdr-qboard.md, Session panel](herdr-qboard.md#session-panel)).

## Architecture

![Claude sets the panel with mcp__qboard__panel and a skill script with qflow panel send into the inbox; the qboard Claude mod applies both and writes the board file; each qheader copy maps its pane's terminal to a session id through the sidebar feeds and watches that board file; a button press runs qflow qboard send, which appends an action line to the inbox](assets/diagrams/herdr-pane-header-architecture.svg)

- **Join.** Herdr gives each copy `props().pane`; `panes()` gives that pane's `terminal`. The copy picks the newest live sidebar feed (`~/.local/state/tmux-sidebar/session/*.json`) whose `hcTerminal` is that terminal and takes its `sessionId`. It looks again every 5 s, so a new or resumed session shows within about 10 s. All copies share one feed store (`feeds.js`): a `watchFolder` batch rereads only the changed files, and the first `findSession` after 60 s without a finished full scan rescans the whole folder, in case a watch went quiet or missed an event.
- **Board.** `~/.local/state/qboard/<sid>.json`, re-read on every change in the qboard folder (`watchFolder`), every time a watch starts, and on every 5 s session tick (the host may reclaim an idle watch); a read overtaken by a later one is dropped. A watch that cannot start falls back to a 5 s poll.
- **Plain terminal or no panel.** The first line only, centered in the 60 px header, with the shipped header's content: program icon, name, folder, agent status, and split, zoom and close buttons on hover.

## What it shows

![task-flow pane header: title with spinner, review and 1 thread badges; phase dots with review 2/4 in progress; PR, CI and bot facts with retry CI and skip round buttons](assets/diagrams/herdr-pane-header-task-flow.svg)

1. **Title line**: the shipped line, then a divider, the panel status glyph and `title`, and the pills of the first `badge` section at the right end.
2. **Up to 2 section lines**: the first two `steps`, `kv`, `text` or `progress` sections in panel order, each cut to one line, mono. `steps` are `● label` dots (the running one bright), `kv` is `key value · key value`, `text` is cut with `…`, `progress` is label, an 80 px bar and `37/50`. `badge` lives on the title line; any other type has no short form here.
3. **Buttons**: the first 2 buttons of the first `actions` section, at the right end of the last line.

**With a view** ([herdr-qboard.md, Views](herdr-qboard.md#views)): when `panel.view` names a view in `qheader/views/index.js`, the title line gets the view's `chips(t, data, ui)` (if it exports one) in place of the badge pills, and the lines under it are the view's `header(t, data, ui)` rows (2 at most, more are ignored) in place of the section lines and buttons. An unknown view falls back to the sections; with no sections the title line adds a dim `view <name>`. A view that throws is logged once and the sections draw. For a view with `needs = ["followers"]` the header also loads the session's followers (qrole files and their boards) on its 5 s timer.

Tones and status glyphs are the same as the side panel. Animation: only the focused pane spins, at the same one spot per panel the side panel picks; other panes draw still glyphs.

## Recap

![task-flow pane header with an amber recap block in place of the step rail: line 1 review, round 2/4, bot LGTM, CI green; line 2 needs you: Q5 and the question; a hide button at the right](assets/diagrams/herdr-pane-header-recap.svg)

When you focus a pane you left 30+ minutes ago, its header shows a 2-line `recap` (amber left bar, dim amber fill) in place of the section or view lines. It stays until you press its `hide` button; panel buttons come back with the rail. A new session in the pane clears it, and the next 30+ minute absence replaces it with a fresh one. A click on the header (not on a button) shows the recap on demand; its `new: <link>` line then looks back 30 minutes.

- **Away time.** Each copy checks every second whether its pane holds the focus (`focused().pane`); the per-pane times live in module scope (shared by every copy, lost on a Herdr restart, so the first sight after a restart never shows a recap). A focused pane with no check for 30+ minutes (Mac asleep, header copy closed) counts as away too.
- **Session with a panel (0 tokens).** Line 1: the header rail's facts, e.g. `review, round 2/4, bot LGTM, CI green` for a `task-flow` view, else the running step, `kv` rows, `text` and `progress` sections, else the panel title. Line 2: `needs you: Q<n> <question>` for the oldest open board question, else `new: <label>` for the newest link pinned while you were away, else `running` / `needs you` from the pane status or `done` / `failed` from the panel status. Code: `qheader/recap.js`.
- **Session with no panel.** One `claude-lean -m haiku` call on the last ~20 user and assistant text turns in the last 2 MB of `~/.claude/projects/<project>/<sid>.jsonl` (tool calls and meta lines dropped), asking for 2 lines of 70 chars: what got done, what it waits on. 10 s timeout; any failure shows nothing. The result is cached per session until those turns change. Measured: ~1.8 s wall per call.
- A plain shell pane (no Claude session) never shows a recap.

## Button press

A press locks the button (dimmed) and runs `qflow qboard send <sid> {"action":"<action>"}`, the same line the side panel sends; the Claude mod turns it into the prompt `panel action: <action> (<label>) <context>`. The lock clears when the panel changes or after 5 minutes (the header redraws every 30 s, so a timed-out lock frees within 30 s); a failed send posts an error notification and frees it. Header and side panel keep separate locks.

## Scripts: `qflow panel send`

```bash
qflow panel send '{"section":{"id":"phases","type":"steps","items":[{"label":"gate","status":"in_progress"}]}}'
```

The argument is one panel update (`title`, `status`, `section`, `remove`, `clear`, `view`, `data`; data keys merge, null deletes a key), the same object as the `mcp__qboard__panel` tool. The session id comes from `CLAUDE_CODE_SESSION_ID`, which Claude Code sets in every shell it starts, so a script or background loop run from the session needs no id argument and no parent-process walk. Not set (a shell outside Claude) => exit 2. The inbox is read only by Herdr-mode sessions and followers ([qboard.md, Render mode](qboard.md#render-mode)): from a plain tmux session that is not a follower the line is accepted and waits unread. The command wraps the update as `{"panel": ...}`, checks it like `qflow qboard send` does, and appends it to the session's inbox; no model call. Exit codes: 0 ok, 2 usage or validation error, 1 IO error.

A progress bar has a short form, `qflow progress <name> [value [max]]` with `-done`, `-fail`, `-clear` and `-note` ([qboard.md, Script progress bars](qboard.md#script-progress-bars)).

## Build, test, install

```bash
make test-herdr                 # includes herdr/tests/qheader-format.test.mjs (copied helpers equal qboard's) and panel-views.test.mjs (kit.js copies equal)
go test ./internal/qboard/...    # qflow panel send
herdr-app check herdr/mods/qheader
make install                    # links mods/qheader and the layout, rebuilds qflow
```

`format.js` copies the panel helpers from `herdr/mods/qboard/format.js` (each mod folder stands alone); the test fails when a copy drifts. On a Herdr update, diff `main.js` against `~/.config/herdr-app/mods/pane/main.js`.
