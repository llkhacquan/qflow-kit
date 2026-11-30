# qdesk

Desktop app helpers in one Claude Code mod, `claude/mods/qdesk/`: a context meter like the terminal sidebar's, and `/wt here` without tmux. The mod loads on every surface; the meter draws only on the desktop surface, the handoff tool works anywhere but the `wt` skill calls it only when `$TMUX` is unset.

## Context meter

![session.start, session.attach and session.measure feed tokens, window and model name into one atom; on desktop it pins a footer status with a colored dot and draws a band with logo and 20-segment bar; on the terminal it draws nothing](assets/diagrams/qdesk-meter.svg)

The meter reads engine numbers only (`session.measure`, `$.session.usage()`, `$.session.model()`), no files and no statusLine (the desktop app never runs a statusLine).

- **Footer status** (`$.ui.status`): a plain string, so the tier is an emoji dot: `🟡 160k/1M · Opus 5.5`.
- **Band above the prompt** (`ui.render` `AbovePrompt`, always shown): an `Svg` with the model logo (hand-drawn vector marks: Claude starburst, Z.ai square; an `Svg` cannot embed images) and 20 segments, then the same text.
- **Tier by tokens used**, not percent, same as `sidebar-rust/src/ui/pixel/context_bar.rs`: green up to 150k, yellow above 150k, red above 200k. Colors and segment rounding match too; change both places together.
- **Terminal**: status cleared, band passed. The statusLine and sidebar already show context there.

### Context line for the model

On every user prompt (not slash commands) `prompt.submit` adds one hidden context line from live usage (`$.session.usage()`, so it is right after a compaction too): `context: 170k/1M (17%)`, same formatter as the meter. After a handoff carry line, never before. Unknown usage => no line. This is what lets the global rule "keep context <= 200k, hand off at >= 170k" work: the model sees the number.

## Handoff (`/wt here` in the desktop app)

![The agent writes HANDOFF.md and calls the handoff tool; at the end of the main turn qdesk asks the engine for a compaction; on the next prompt it adds the HANDOFF.md text as context once](assets/diagrams/qdesk-handoff-flow.svg)

`wt here` respawns a tmux pane, which the desktop app has none of. There the `wt` skill writes HANDOFF.md as usual and calls `mcp__qdesk__handoff {path}` as the last step of the turn:

1. The tool checks the path is absolute and exists, and queues it.
2. On `turn.complete` of the main loop (a subagent's turn is ignored), qdesk runs `/compact <instructions>` through `$.command.run`, queued until the session is idle: a normal core compaction told to stay short. Not `$.session.compact`: the desktop app hosts sessions as SDK sessions, where that call rejects ("not available in a headless (-p / SDK) session yet"); the error names a `/compact` command turn as the path there.
3. On the next `prompt.submit`, qdesk adds `Resumed in place from <path> ...` plus the HANDOFF.md text as added context, once.

Same session, so the task list, the lead/follow role and the messaging name stay. A compaction that fails shows a status line and the next prompt still carries HANDOFF.md. The `/compact` turn itself does not use up the carry (a slash command never does).

Why not hand back HANDOFF.md as the compaction itself: the built-in `cc-plugin-sec-default` mod never installs a conversation a user-tier plugin returns from `session.compact` (it skips the hook). A plugin may still ask for a compaction, and `prompt.submit` added context stays a user plugin's. Both verified 2026-11-18.

Limits: no reload. CLAUDE.md, hooks, skills, settings and the claude binary stay as loaded; that takes an app restart.

## Build and install

```bash
cd claude/mods/qdesk
make test      # claude plugin validate + claude plugin test
make install   # tests, then rsync to ~/.local/share/qflow/mods/qdesk
```

Sessions load it from `~/.local/share/qflow/mods/qdesk`, listed in `CLAUDE_CODE_PLUGIN_DIRS` (the `env` block of `~/.claude/settings.json`). A desktop app session loads a new copy only after the app restarts.

To test in the desktop app without the user, use the `desktop-drive` script (not part of this repo): `desktop-drive restart`, `press "New session in qflow"`, `send "<prompt>"`, `wait "<reply text>"`.
