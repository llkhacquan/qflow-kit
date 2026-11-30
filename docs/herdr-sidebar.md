# qsidebar (Herdr)

The sidebar-rust card look as a herdr-app mod, so Herdr desktop can be the daily driver without tmux. Code: `herdr/mods/qsidebar/`, layout `herdr/layouts/qflow.json`.

## Data sources

![herdr-core gives terminals and OSC 7501 status through the herdr module; the sidebar-feed plugin writes one session file per Claude session with hcTerminal from the env; the sidebar-go daemon writes snapshot.json; qrole and qboard state files add groups and open questions; qsidebar reads all of them](assets/diagrams/herdr-sidebar-architecture.svg)

A Herdr mod can read files under `$HOME` and run programs, but cannot open a unix socket, so it never talks to the sidebar-go daemon directly. Six inputs:

- **Herdr live data** (`agents()`, `panes()`): the card list, space, terminal address, status from OSC 7501, cwd and branch. The mod re-renders on every change, no polling.
- **Session feed files** `~/.local/state/tmux-sidebar/session/<sid>.json` (sidebar-feed plugin, `claude/mods/sidebar-feed`): the Claude-only fields (title, verb, tool, context, model, effort). Watched with `watchFolder`; a change rereads only the changed files (`feeds.js`, a byte-equal copy in qboard and qheader), the whole folder only at start, on an empty or overflowed batch, on the first change 60s after the last full scan (heals a missed event), or in the 5s poll when the folder is missing. Feeds with `status: "ended"` are dropped.
- **Claude sessions registry** `~/.claude/sessions/<pid>.json` (written by Claude Code): the set of sessions with `status == "shell"` (turn over, a background shell still runs). Watched with `watchFolder`; a resumed session can leave a stale file from a dead pid, so the newest `updatedAt` per session wins.
- **`snapshot.json`** (sidebar-go daemon): 7d/30d usage and auth for the footer. Read every 5s.
- **qrole** `~/.local/state/qrole/groups/<group>.json` (`leader_sid`) and `members/<sid>.json` (`role`, `group`, `task`): lead/follow groups. Watched with `watchFolder`; member files are read only for shown sessions, since the folder keeps one per session ever run.
- **qboard** `~/.local/state/qboard/<sid>.json`: ids of `status == "open"` questions per shown session, for the `?N` count and to open the qboard panel on a new one. Watched with `watchFolder`.

## Joining a feed to an agent

herdr-core sets `HC_TERMINAL_ID` in every terminal; the feed plugin copies it into `hcTerminal`. The mod joins `agent.address == feed.hcTerminal`, newest live feed per terminal wins.

A feed without `hcTerminal` (older plugin build) falls back to cwd, only when exactly one Claude agent and one such feed share that cwd. A feed with a tmux `paneId` never falls back: it belongs to a tmux pane, and joining it by cwd showed the wrong session. Remote agents (`vps/t7`) never join: their feeds live on their own machine. No join => the card shows Herdr data only.

## Card

One card per agent, grouped under its space name, in Herdr's agent order. Click focuses the terminal. Text is JetBrains Mono; icons are Nerd Font glyphs (Symbols Nerd Font Mono) in their own element, with emoji as fallback when `fonts()` does not list that font.

| Part | Content |
|---|---|
| top edge | notched: labels sit in a gap cut in the rounded border, not on the line |
| top edge, left | short cwd; a group leader shows `<group> ◆ lead` instead |
| top edge, right | open qboard count `?N` (click: opens the [qboard panel](herdr-qboard.md#panel-auto-show); leader: in the rollup instead), then `<verb> ⠋` working, `asking` (pulsing) blocked, `w 12m ago` waiting, `12m ago` idle |
| tool | tool glyph + `tool target`, only while working |
| waiting on | `w` + what the background shell waits on (feed `waitingOn`), only while waiting |
| title | idea glyph + session title, italic; dim while a tool or waiting row shows |
| git | branch glyph + `branch · N unpushed` (`git rev-list @{upstream}..HEAD`, every 15s) |
| model | logo, `Opus 5.5`, effort glyph `○◐●◉`, then a rounded context bar + `%` |

Context bar color uses the sidebar-go tiers: yellow above 150k tokens used, red above 200k; its width animates. Border: accent when focused, red while asking (with a faint red fill), else the theme `dim` grey. The theme `border` color is too close to the see-through canvas to show.

Colors are `theme()` tokens (`foreground`, `muted`, `dim`, `border`, `accent`, `raised`, `ansiN`), so the card follows the Herdr theme.

## Groups

A lead/follow group (qrole) draws as one block where its leader sits in Herdr's order:

- **Leader card**: the normal card with `<group> ◆ lead` as its title, plus a rollup row of chips: `?N asking`, `N working`, `N waiting`, `N idle`, `N open` (the leader's open qboard questions). Zero counts are hidden.
- **Follower pills**: one rounded line per follower under the leader, joined by a tree spine: state mark (`?` asking, spinner working, `w` waiting, `z` idle), task name, `·`, title, `?N` open, context used (only above the green tier), age.
- Herdr has no `waiting` status: waiting = feed `status == "waiting"` on an idle or done agent. A Claude waiting on a background shell reports `working` to Herdr ("1 shell still running"); when the registry says `shell` for its session, the mod shows it as waiting instead: no spinner, no title sweep, not counted as working or busy. Same rule as the tmux sidebar.
- **What it waits on**: the sidebar-feed mod saves the `description` of the main loop's last background Bash (`run_in_background`) or Monitor call as feed `waitingOn` (the command when no description). Claude writes that description itself, e.g. `Wait for PR #123 approval`. The card shows it as a `w` row above the title and the follower pill as its title (`waiting: ...`), only while the feed is `waiting`. The text is the last background call started, not proven still running: the mod gets no event when a shell ends. Two background calls where the newer ends first => the card shows the newer text until the older one ends. A denied or failed call leaves the text alone. The field is never cleared; the next background call replaces it.
- A follower whose leader is not in Herdr stays a normal card in its space. `setAgentOrder` gets the drawn order, so Herdr's agent keys match the sidebar.

## Collapse

Any card can be drawn full or as a one-line pill (the follower pill above; a collapsed solo card shows its folder name, a collapsed leader its group name). By default a follower is a pill and every other card is full.

- **Right-click** a card or pill: a small menu with `Collapse` or `Expand`. On a leader with followers it adds `Collapse all followers` or `Expand all followers`, whichever is the opposite of the followers' current state. Last item, on any card or pill whose Claude session can take it: `Send compact (/wt here)` (see Compact below).
- **Double-click** flips the card. The first click of it still focuses the terminal.
- **`z`** flips the card under the keyboard cursor.
- An expanded follower draws as a full card on the spine.
- **Fold followers** (leader menu item, a check mark when on) draws all of a group's followers as one summary pill under the leader; a follower that is asking stays out of it. Clicking the pill unfolds. The palette entries "Fold all followers" / "Unfold all followers" (`qsidebar.fold-all` / `qsidebar.unfold-all`) fold every lead group the sidebar draws, or clear every fold. Stored in `setShared("qsidebar.folded", { <group>: true })`.
- **Sleep fold**: an unfolded group draws its hibernating followers as one dashed `❄ N hibernating` pill under the awake ones, with their names (the task, else the session name) and the newest sleep age. Clicking it opens the fold: the same dashed cell grows to hold the hibernated rows under its header, each row still focuses and hovers like any other; clicking the header closes it. Stored in `setShared("qsidebar.sleep-open", { <group>: true })`.

- **Compact**: on a pill whose context meter shows (above the green tier), resting the pointer on the meter for 1 s widens it into a `compact` button (the width grows from the right edge, 180 ms). Leaving turns it back into the meter. A click, or the menu's `Send compact (/wt here)`, runs `~/.local/bin/qflow qboard send <sid> {"handoff":true}`; the session's qboard Claude mod reads that inbox line and runs `/wt here` (plus a note that the user clicked compact) with `$.command.run`, a real slash command from the engine, not typed keys or a pasted prompt. Sent while the session is working, it runs after that turn ends. The toast means only that the line reached the inbox: a session reads its inbox only as a follower or in qboard's Herdr mode ([qboard.md](qboard.md#render-mode)), so one started with `QBOARD_RENDER=claude` ignores it. A toast says `sent /wt here to <name>` (the follower's task, the leader's group, else the folder), and the button reads `sent` until the pointer leaves. Not offered for a session that is asking (`blocked`: its permission dialog waits on the user), hibernating, or has no known session id.
- **Detail card**: resting the pointer on a session row (pill or card) for 1 s opens a card under it: name, state and age, what it waits on, the title, branch with unpushed count, folder, last tool, open questions, model, effort, context bar, RAM, disk and uptime (a field with no value is left out). It stays open while the pointer moves between the row and the card, and closes 500 ms after the pointer leaves both. Hovering the context meter closes it and blocks it until the pointer leaves the meter.

The menu is this mod opened again with `openOverlay({ kind: "popup", at: <pointer>, props: { menu } })`; `init` and `render` branch on `props().menu`, so the popup copy starts no watchers or timers. The choice is stored with `setShared("qsidebar.collapsed", { <key>: true | false })`, which Herdr keeps in `~/.config/herdr-app/shared.json`, so it survives a restart. The key is the Claude session id (from the joined feed), so a card stays collapsed across `--resume` and `wt move`; an agent with no feed falls back to its terminal id. Entries are never pruned: feed files vanish on restart before the resumed session rewrites them, so pruning would drop live choices; one small entry per toggled session is the cost.

## Keyboard

`mod.json` says `"focusable": true`, so the sidebar can hold the keyboard, as the tmux sidebar pane does after prefix Up/Down. It takes it on the `up` / `down` commands (prefix `↑` / `↓`, sent as `run("qsidebar.up")`) and on `focus` (`pane.go` landing on it). The cursor starts at the focused agent, steps in the drawn order (`setAgentOrder`'s list) and wraps at both ends.

| key | action |
|---|---|
| `↑` `↓` `k` `j` | move the cursor |
| `Enter` | `pane.focus` the cursor's agent |
| `Esc` `q` | `pane.focus` the agent focused before |
| `z` | collapse or expand the cursor's card |

The cursor card or pill has a yellow (`ansi3`) border on the `selected` fill, drawn only while the sidebar holds the keyboard.

## Focus history

The sidebar keeps a browser-style history of focused terminals (agents and plain shells), filled from the same `focused()` watch that feeds prefix twice (jump back). `qsidebar.back` / `qsidebar.forward` (global `cmd-ctrl-[` / `cmd-ctrl-]`) step through it and `pane.focus` the terminal there. A new focus after going back drops the forward part; steps skip closed terminals and the one already focused; the newest 50 entries are kept. The history lives in the sidebar copy, so it starts empty when Herdr restarts or the sidebar reloads.

The command palette (prefix `;`) has entries for these sidebar actions, from qsidebar `mod.json` `palette`: "Needs you" (`qsidebar.attn`, prefix `Tab`), "Open links" (`mod.open {name: "qopen"}`, prefix `u`), "Sidebar: toggle" / "Tabs: toggle" (`layout.toggle` on `sidebar` / `tabs`, prefix `T` / `t`), "Sidebar: back" / "Sidebar: forward", and "Fold all followers" / "Unfold all followers" (Collapse above).

The mouse side buttons step the same history from anywhere in the window (`on_window_mouse_up("back"|"forward")` on the sidebar root). A two-finger horizontal trackpad swipe steps it too, but only with the pointer over the sidebar: one step per gesture once it passes 60 px, fingers right goes back with macOS natural scrolling on (the sign follows that setting), and a gesture quiet for 300 ms is over, so a tilt or shift wheel never steps (`swipeStep`). Mods get scroll events only over their own element, so a swipe over a terminal stays with the terminal. Mice whose tool turns the side buttons into a macOS swipe (Logi Options+ "Back"/"Forward") reach Herdr as a mouse down only, which a mod sees only over its own element: map those buttons to `cmd-ctrl-[` / `cmd-ctrl-]` in that tool's Herdr profile instead.

## Footer

Shown only while `snapshot.json` is fresh (`ts` within 30s, the same staleness rule as qdesk); stale numbers would look current. The mod never starts the daemon; qdesk or `qflow serve` does, and the daemon runs fine without tmux.

- auth row: `email │ org │ tier method`
- usage table, 7d and 30d: `↑` input + cache writes, `⟳` cache reads, `↓` output, `$` cost
- `N/M busy`: working agents over all agents

## Window

`layouts/qflow.json` draws no title bar and no tab strip, like Ghostty with `window-decoration = none`. The sidebar column starts with a 30px `qdrag` block (`herdr/mods/qdrag/`, an empty strip with no background): it holds the macOS window buttons, which Herdr always draws and no layout key hides (`traffic_lights: [x, y]` only moves them), and dragging it moves the window. It ends with a `qfooter` block (`herdr/mods/qfooter/`): Settings (with Herdr's update dot) and Add machine, the two rows of Herdr's built-in `workspace-chrome` footer, drawn with no background so the window shows through. `workspace-chrome` paints its own solid `chrome` fill and has no prop to turn it off. The bottom `status` block uses `qstatus` (`herdr/mods/qstatus/`), a copy of the built-in `workspace-status` (machine, branch, agent count, palette hint) minus its solid `chrome` fill. On its right it shows the Claude 5h and week quota as small bars with a percent (green, yellow at 70%, red at 90%; hover for the reset time). It reads only `$TMPDIR/ck-usage-limits-cache.json`, which the ak status line refreshes about once a minute, and rereads it every 30 s; the bars hide when that file's `status` is not `available` or it is older than 5 minutes (no claude running). The `tabs` block is hidden; prefix `t` shows it. Tabs still switch with `cmd-1`..`cmd-9`, prefix `n` / `p` / `1`-`9` and a click on a sidebar card.

The window is see-through like Ghostty (`background-opacity = 0.85`, `background-blur = true`): root `window_blur: true`, and `colors` overrides `canvas` (alpha `cc`, 0.8), `chrome` and `background` (clear) with graphite values. `terminal_opacity: 0` lets the terminal show its pane's translucent `background` instead of painting a solid one. The hex values are dark-only; a light theme would need its own.

## Build and install

```bash
make test-herdr      # node tests for the pure helpers (format.js: join, grouping, rollup)
herdr-app check herdr/mods/qsidebar
make install-herdr   # main checkout only
```

`install-herdr` symlinks the mod into `~/.config/herdr-app/mods/qsidebar` and the layout into `~/.config/herdr-app/layouts/qflow.json`. Herdr reloads a mod on save, so edits in the checkout are live. A real folder at the mod path is refused, not replaced. A mod link that points into another live git worktree of this repo (a follower's demo) is kept, and the install prints `kept demo link <mod> -> <path>`; a link into a removed worktree is relinked to this checkout. `wt rm` points any mod link into the worktree it removes back at the same path in the main checkout (or deletes the link when the main checkout has no such mod), so no link dangles. Switch to the layout with `herdr-app do layout.switch --name qflow`.
