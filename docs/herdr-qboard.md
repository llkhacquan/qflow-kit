# qboard (Herdr)

A herdr-app mod that draws the [qboard](qboard.md) board natively in Herdr's right panel and answers it, so a Claude session running in a Herdr terminal needs no Claude-side pane. Code: `herdr/mods/qboard/`, layout `herdr/layouts/qflow.json`. The Claude-side qboard mod stays the only writer of the board file.

## Architecture

![The Claude-side qboard mod writes the board JSON; the Herdr qboard mod watches it and the sidebar feeds, joins each board to a live Herdr terminal, and on a press runs qflow qboard send, which appends one line to the session's inbox; the Claude-side mod polls the inbox and answers](assets/diagrams/herdr-qboard-architecture.svg)

Inputs, all read from files (a Herdr mod cannot open a unix socket):

- **Board files** `~/.local/state/qboard/<sid>.json` (shape: [qboard.md, Board file](qboard.md#board-file)). Watched with `watchFolder`; if the folder is missing or the watch slots are full the mod polls every 5s. A session's own board shows only when marked `render: "herdr"` (a session that draws its own pane never reads its inbox, so its board stays off this panel). A qrole follower's board shows in any render mode, because a follower always reads its inbox. `*.inbox.jsonl` is never read. A board read mid-write keeps the last good copy.
- **Session feed files** `~/.local/state/tmux-sidebar/session/<sid>.json` (sidebar-feed plugin): `sessionId`, `hcTerminal`, `cwd`, `title`, `status`. Watched the same way; a change rereads only the changed files (`feeds.js`, see [herdr-sidebar.md](herdr-sidebar.md)). Feeds with `status: "ended"` are dropped.
- **Herdr live data** (`agents()`, `panes()`): which terminals run an agent. The mod re-renders on every change.
- **gh-cache** `~/.local/state/tmux-sidebar/gh-cache.json` (sidebar-go) and **`TASK.md`** in each shown session's feed cwd: the meta row. Read with the boards, not watched.
- **qrole files** `~/.local/state/qrole/members/<sid>.json` (`role`, `group`, `task`) and `groups/<group>.json` (`leader_sid`): the header title and who leads whom.

A board shows only when its session joins a live local Herdr agent: `feed.hcTerminal == agent.address`, with the same cwd fallback as qsidebar ([herdr-sidebar.md, Joining](herdr-sidebar.md#joining-a-feed-to-an-agent)). A tmux session's own board never shows here; a tmux follower's board does show under its Herdr leader (see below).

## What it shows

The panel follows the focused Herdr terminal, like the tmux board pane:

- **Leader** (member role `leader` and the group file's `leader_sid` is this session): its own section (red card border), then one section per follower of its group (blue title and card border, cards at 0.85 opacity). Followers' links are not shown there; the lead view shows them behind a count chip on each follower row.
- **Any other Claude terminal**, follower included: its own section only.
- **Plain terminal** (no agent running): only the line `plain terminal, no agent detected`.
- **Agent with no joined session** (a remote agent, codex or pi, or a Claude whose feed is not written yet): `No qboard for this agent.`
- **Focus on a mod pane** (for example typing in this panel): the last view stays.

A section shows only with open questions, viewer links or a session panel (a session with only links or only a panel shows the title and that card). Its blocks always come in one order, on this panel and in the Claude Code pane ([qboard.md](qboard.md)): header and meta, links, questions, panel. What changes least sits on top, and questions sit above the skill body because they matter more, so a card opening or closing never moves the links (`sectionBlocks` in `format.js`; `tests/qboard-order.test.mjs` renders every view with 0 and 2 open questions and checks the order).

![Every surface stacks one session the same way: header, links strip, questions, skill body](assets/diagrams/qboard-block-order.svg)


- **Header**: the qrole `task` if the session has one, else the feed title, else the short cwd; `N open` on the right, bold in the question colour. A click focuses the terminal (`pane.focus {terminal}`).
- **Meta row** under the header, dim, only the parts that exist:
  - branch icon and the branch of the session's terminal (Herdr `panes()`);
  - PR chip `#1042 approved` (or `open`, `changes requested`, `merged`, `closed`) from sidebar-go's `~/.local/state/tmux-sidebar/gh-cache.json`, key `<feed cwd>\t<branch>`; an entry without `n` means no PR, so no chip. The file is read on each board or feed change; only sidebar-go writes it, so with no tmux daemon running the chip shows the last known state or nothing. A click runs `gh pr view --web <n>` in the feed's cwd (one exec, click only);
  - `done means <text>` when `<feed cwd>/TASK.md` has a `done: <text>` line.
- **Links strip**: the board's `links` that are URLs or viewer files (the card types plus json csv log), as one line of chips (see [Links strip](#links-strip)).
- **Card** per open question (answered, declined and closed items are not shown). The first card drawn in the panel (the session's oldest open one, else a follower's in the lead view) is full size; every other card is one line: id pill, question text and the lean as a button (one press answers with it). A click on the text opens that card full size, with a **Fold** button on its id row that shuts it again (kept in memory, not saved). A full card has:
  - id pill, the question's age from its `at` (`Q3 · 12m`, redrawn every 30 s), and the question text;
  - the question's `context` (if any) under it, dim, behind a thin amber left bar;
  - on a question with a lean timer (`autoAt`, see [qboard.md, Lean timeout](qboard.md#lean-timeout)): `Option 2 runs in 12 min if no answer`;
  - file buttons (`open <name>`) for viewer-type paths found in the question, context, notes or thread that exist on disk, relative paths resolved against the feed's `cwd`. Types: html htm md svg png jpg jpeg gif webp pdf txt, the same list the Claude pane scans. `open` would run anything else (`.command`, `.app`), so nothing else is offered;
  - one button per option, the lean drawn as the primary button with `recommended`; the option's note under it;
  - the last 2 thread lines (`you` / `claude`);
  - a text box with **Answer** (text answer, also Enter; Shift+Enter adds a new line and the box grows up to 6 lines) and **Ask Claude** (follow-up question);
  - **Later**, **Skip**, **Explain**, **Discuss**. **Later** parks the card ([qboard.md, Park a question](qboard.md#park-a-question)): it leaves the cards for one `later:` line of id chips at the end of the questions part (after the auto rows); a click on a chip brings that card back. The panel shows the press at once, before the session reads its inbox; the header and the `questions  N` bar count only cards on the board.
- **Auto row** per question whose lean ran on its own in the last 12 hours and was not dismissed: id pill, `Auto picked 2: <label>` with the question text on one muted line under it (full text in the tooltip), its age, **Undo** and an `x`. A press dims Undo until the board shows the pick undone (the row then goes away); a failed send posts an error notification and frees it. `x` keeps the pick and hides the row at once; it sends `{"id":"Q7","dismiss":true}` and the mod marks the answer `dismissed`, so the row stays gone in every view and after a reload. A failed send shows the row again with an error notification.
- **Panel card** under the questions when the board has a `panel` ([qboard.md, Session panel](qboard.md#session-panel)), also on a follower's section in its leader's view. See [Session panel](#session-panel).

**Folding.** Each part of a section has a title bar at least 22 px tall, 8 px apart: label, a line, and an 18 px `−` / `+` box (`questions  N`, `links  N`, and for the panel its status glyph and title). The bar is the part's only title: the links and panel cards under it draw no title row of their own. The section header carries the box for the whole session (follower sections too); the meta lines (branch, PR, done) sit under it and fold with the session. A click folds the part to its bar (links add a `3 links` line). The box's tooltip says `Fold <part>` or `Unfold <part>`. Open questions never hide: a folded questions part, or a folded session, keeps one line per question with its id, short text and the lean as a button (one press answers with the lean, the same send as the card's lean button). Auto pick rows and a pending link-remove undo row also stay. Hovering a title bar (or a section title) says what that part holds (`PART_TIP` in `format.js`). A folded panel does not run its view, so a follower question the lead view would draw goes back to that follower's section. Fold state is kept per session id and part in Herdr's shared store (`shared("qboard.folded")`, saved in `~/.config/herdr-app/shared.json`), so it survives a restart; keys of sessions no longer in the feeds drop on the next toggle.

Clickables sit at least 8 px apart, in wrapped rows too, and each hit box is at least 18 px on each side. Card buttons, view buttons (`kit.buttons`) and the task-flow `open PR` button share one size: 24 px tall, 12 px text. A section title is the focus click; its fold box sits 8 px to the right of it. File buttons show a file icon and the file name; `open PR` shows a pull request icon (icon only in the pane header chip). View icons load from `mods/qboard/`, since views are byte-equal in both mods, so the qheader chip needs qboard installed too (`make install-herdr` links both).

Hovering a part whose meaning is not in its text (status glyphs, counts, chips, gate marks, short or icon-only buttons, view groups and rail steps) shows a tooltip after half a second; every button says what a click does: a link button `Open <label>: <target>`, a file button `Open <absolute path>`, an option `Answer Q<n> with option <n>: <text>`, a panel or view action with no tip of its own `<label>: sends "<action>" to this session's Claude` (`actionTip` in `views/kit.js`, also used by the qheader action buttons). The strings sit next to the maps they explain: `STATUS_TIP` and `CARD_TIP` in `format.js`, `stateTip` in `views/kit.js`, and one map per meaning in each view; the pane header (`qheader`) uses the same `STATUS_TIP` plus `PANE_TIP`. The tooltip is our own, not the host's `.tooltip(text)` (that one opens over the element and cannot be placed): `tip(t, el, id, text, { icon, area, fit })` in `views/kit.js` wraps the element in a `Popup` anchored `top_center`, so a solid card in the theme background (11 px text, optional icon, at most 320 px wide) opens 6 px below the element, clamped to the window. One tooltip shows at a time across the side pane, views and qheader; an element inside a larger tipped area (`area: true`: a part's title bar, the meta lines) wins over that area. `fit` sizes the wrapper like the element (default `flex_none`; a growing or truncating element passes `w_full` or `flex_1().min_w(0)`). Ids must be unique across the whole mod, since the hover state is shared. `gpui-base`'s `HoverCard` was tried and dropped: it has no box of its own, so a truncating label inside it pushes its row wide.

## Links strip

One line of chips, the same look and order as the Claude Code pane and band. Order: ticket (Linear), PR, CI (GitHub actions, runs, checks), page (html or md file), then the rest newest first (`orderLinks` in `views/links.js`, shared with the views and qheader; a test fails when the Claude mod's `LINK_RANK` drifts). The first 4 show; the rest wait behind a `+N` chip that opens the whole strip (a `less` chip shuts it). A link pinned in the last 10 minutes shows an accent dot and is never hidden behind `+N`. Two chips with the same label get the part that differs: `#123` for a PR or issue, a short sha for a commit, the folder name for a file, the last path part for other URLs (`chipLabels` in `format.js`). Each chip is a kind icon and the label (at most 200 px): for a URL the same kinds as the Claude Code mod's `urlKind` (GitHub PR, issue, commit or other GitHub page, Slack, Datadog, Grafana, Linear, Notion, Google Doc, Google Sheet, YouTube, Facebook, TikTok, localhost, globe for any other web page), for a file page html, doc md, image, paperclip for the rest. Brand logos are simple-icons (CC0), the rest lucide (ISC), all `currentColor`. `LINK_ICON` in `format.js` maps kind to svg; a test fails when the mod's `UrlKind` and the Herdr map drift apart. A click runs `open <target>`; the tooltip names the full target. Hovering a chip shows its `x`; in the opened strip every chip shows it.

## Remove and undo

`x` hides the link at once and runs `qflow qboard send <sid> {"unlink":"<target>"}` right away. The Claude-side mod reads that inbox line on its next 2 s poll and drops the link from the board (`dropLink`, the same as the Claude pane's `x`), so the Claude Code band and every other view lose it too. For 5 seconds the links strip shows `removed <label>` with an **undo** button (one step of undo only: removing another link replaces it). **undo** shows the link again in its old place and sends `{"relink":{"target":...,"label":...,"at":...,"index":n}}`; the mod puts the link back at index `n` with its old label and age, unless the same target was pinned again meanwhile. A failed send posts an error notification and the link shows again; so does an unlink the session has not applied within 15 seconds (its claude closed, or still running a qboard mod older than `unlink`). An undo the session has not applied within 15 seconds posts a "not restored" notification.

## Answer path

![The user presses option 2; the Herdr card locks, runs qflow qboard send with the session id and the line; the line lands in the inbox; the Claude-side mod marks Q7 answered and saves, so the board change removes the card and clears the lock, then sends Q7 2 as the prompt](assets/diagrams/herdr-qboard-answer-flow.svg)

Herdr mods may write only under `~/.config/herdr-app`, so a press runs `~/.local/bin/qflow qboard send <sid> <line>` through `exec`, which checks the line and appends it to `~/.local/state/qboard/<sid>.inbox.jsonl`. The lines:

| Press | Line |
|---|---|
| option n | `{"id":"Q7","option":n}` |
| Answer | `{"id":"Q7","text":"..."}` |
| Skip | `{"id":"Q7","decline":true}` |
| Later | `{"id":"Q7","later":true}` |
| later line id | `{"id":"Q7","later":false}` |
| Ask Claude | `{"id":"Q7","ask":"..."}` |
| Explain | `{"id":"Q7","explain":true}` |
| Discuss | `{"id":"Q7","discuss":true,"explain":true}` |
| Undo (auto row) | `{"id":"Q7","undo":true}` |
| Dismiss (auto row `x`) | `{"id":"Q7","dismiss":true}` |
| Link `x` | `{"unlink":"/abs/path.html"}` (no other key) |
| Link undo | `{"relink":{"target":"/abs/path.html","label":"...","at":"...","index":n}}` (no other key) |
| Panel button | `{"action":"retry-ci"}` (no other key) |
| Sidebar compact | `{"handoff":true}` (no other key): the mod runs `/wt here` through `$.command.run`, with a short note after `here` telling the model the user clicked compact because context is high; nothing is submitted as a prompt ([herdr-sidebar.md](herdr-sidebar.md)) |

The Claude-side mod reads the inbox in Herdr mode (see [qboard.md](qboard.md)) and submits the answer as the user's prompt. A non-zero exit or a failed exec posts an error notification and unlocks the card. Each press costs one `qflow` exec (EDR scan, about 0.2 to 0.5 s); nothing runs on a timer.

## Session panel

![Claude sets the panel through the mod; the board change redraws the side panel; the user presses a button; the side panel locks it and runs qflow qboard send with the action; the mod turns the inbox line into the prompt panel action: retry-ci (retry CI) {context}; Claude updates the panel and the lock clears](assets/diagrams/herdr-qboard-panel-press-flow.svg)

The panel card draws the board's `panel` field: an optional title row (status glyph and title), then one block per section in board order. Each section type is one entry of `PANEL_KINDS` in `card.js`:

- `steps`: one row per item, `● done`, `◐ running`, `○ pending`, `✕ error`, tinted by status.
- `kv`: two columns, key dim, value in the row's tone.
- `text`: wraps.
- `badge`: pills, with an icon and a status glyph when given.
- `progress`: label, a 120 px bar, `37/50` (or `80%` when there is no usable `max`). The bar fill is clamped to 0..max, the text keeps the real value. With no `value` the text is `…` and the bar is empty, or a short bar slides back and forth when this section holds the panel's one animation (below). `status: complete` draws a full bar and `done`, `status: error` draws the fill of its own `value` (empty without one) and says `failed`, both in the status tone (`qflow progress -done` / `-fail`, [qboard.md, Script progress bars](qboard.md#script-progress-bars)).
- `actions`: buttons. An optional `pill` (`text`, `tone?`, `icon?`, `tip?`) is drawn first in the same row, looking like one `badge` item; its `tip` is the hover text. A button's hover shows its `tip`, else `<label>: sends "<action>" to this session's Claude`. A press locks the button (dimmed) and sends `{"action":...}`; the lock clears when the panel changes or after 5 minutes, and a failed send posts an error notification and frees it. Locks live in memory, keyed by session and action.
- Any other type: one dim `<type>: unsupported` line.

Tones map to theme colors (`ok` ansi2, `warn` ansi3, `error` ansi1, `info` ansi4, `accent`, `muted`); an unknown tone falls back to the default color. A section's `tone` and `style` are the base for its rows. Icons come from the svg set the links card already ships.

Animation is chosen by the renderer from the data, never by the agent: at most one per panel. The panel title spins (braille frames) when the panel is `in_progress`; else the first spot in section order wins: an `in_progress` step or badge spins, a `progress` with no value slides. Everything else draws a still glyph, and a panel with nothing running costs no frames.

A panel with a known `view` draws the view's side block under the title row, then any sections (next part).

## Views

![Claude and skill scripts write panel.view and panel.data through the qboard Claude mod into the board file; qheader and the qboard side panel look the view name up in their own views/index.js registry and draw it, with followers from the qrole files for a view that needs them; no view, an unknown one or one that throws falls back to the sections](assets/diagrams/herdr-panel-views-architecture.svg)

A view is a skill's own layout for its panel: the board carries `panel.view` (a name) and `panel.data` (an object the view owns; merge rule in [qboard.md, Views and data](qboard.md#views-and-data)). A Herdr mod cannot import from another mod's folder ([gotchas](../herdr/gotchas.md)), so each mod has its own `views/` folder:

| File | Exports | Used by |
|---|---|---|
| `qboard/views/<name>.js` | `side(t, data, ui)` => elements, drawn under the panel title | side panel |
| `qheader/views/<name>.js` | `header(t, data, ui)` => up to 2 row elements; optional `chips(t, data, ui)` => elements on the title row | pane header |
| both | `model(data)` (pure, data to rows, what the tests cover); optional `needs = ["followers"]` | |
| `{qboard,qheader}/views/index.js` | `VIEWS = { name: module }` | registry |
| `{qboard,qheader}/views/kit.js` | `chip`, `dot`, `rail`, `steps`, `bar`, `gate`, `buttons`, `color`/`toneOf` (status words to tones), `fraction`, `ageLabel`, `openable` | byte-equal copies, a test asserts it |

A view file may export all three draw functions and be copied as is into both folders (`demo.js` does).

`ui` carries `key` (a unique id prefix for elements with handlers), `now`, `spin` (true when the view may run the panel's one animation: no section or title spins), `press(action, cx)` (sends the button press like an `actions` button, locked the same way; `kit.buttons` items are `{action, label, tip}`, `tip` an optional hover text, default `actionTip(label, action)`), `locked(action)`, `open(target)` (URLs and viewer files only, like the links card), `focus(sid)` (focuses that session's terminal, like a section header click) and `followers`. `followers` is `[{ sid, task, status, board }]` for the group this session leads (`status` is the feed word, or `shell` when the Claude registry says `shell` and the feed is not `needs-input` or `ended`; the lead view draws it as waiting): the side panel builds it from the boards it already loads; qheader loads it only for a view whose `needs` includes `"followers"`, on its 5 s timer, from the qrole member and group files and the followers' board files, one scan per 5 s shared by every header copy (values are shared, never promises).

Questions and links inside a view (side panel only): a view draws only the skill body. The session's own questions and pinned links are placed by the shared blocks above it, never by the view. `ui.questions` is this session's open questions (`id`, `text`, `options`, `lean`, `sid` = owning session) and `ui.links` its shown links (`{ target, label }`), passed as data: a view uses them for markers (a step or row waiting on `Q3` shows `Q3`), never to draw them. For the lead view: `ui.questionsOf(sid)` the open questions of a follower of this session, `ui.linksOf(sid)` that follower's links (`{ target, label, sid }`), `ui.questionCard(q)` the host-built card for a follower question (full or one line by the first-card rule above, presses go to `q.sid`'s board; it draws nothing for this session's own questions), and `ui.stripOpen(sid)`, `ui.toggleStrip(sid, cx)`, `ui.linkStrip(sid)` for a follower's count chip and its opened strip. `ui.linkButton(link)` draws a chip for a URL a view carries in its own data (pr-approver's row links); it never claims a pin. A follower question the lead view drew is claimed for this render and not drawn again in that follower's section. Follower sections pass no hook fields, and neither does qheader: a view checks `typeof ui.questionCard === "function"` before it calls it.

Fallback: no view, a name not in `VIEWS`, a view that throws, or (in the header) a view that draws no rows and no chips => the sections draw as above. A throw is logged once per view name (`console.error`) and never blanks the pane; the claims that view made in that render are dropped, so a follower question it took draws in that follower's section. An unknown view with no sections shows a dim `view <name>` line. A view must not throw on bad data anyway: missing keys draw as empty, unknown states as dim (`kit.toneOf` gives `null`).

### Add a view

1. Write `views/<name>.js`: `model(data)` first, then `side` (and `header`, `chips` for the header) built from `kit.js` parts. Copy `demo.js` for the shape.
2. Put it in both mods: `herdr/mods/qboard/views/` and `herdr/mods/qheader/views/`, and add it to both `views/index.js`.
3. Test `model` in `herdr/tests/` (see `panel-views.test.mjs`: it stubs `gpui-kit` so the draw functions run in node too), then `herdr-app check` both mods.
4. Have the skill send `{"view":"<name>","data":{...}}` with `mcp__qboard__panel` or `qflow panel send`, plus sections as a fallback if older Herdr builds must show something.

### View list

| View | Writer | Data keys |
|---|---|---|
| `demo` | by hand ([qboard.md](qboard.md)) | `items`, `progress`, `buttons` |
| `task-flow` | task-flow skill (model); `auto_gates` from `watch-pr-comments.py --panel-view task-flow` | `ticket`, `pr`, `phases [{label, status, note, at}]`, `gates [{name, state, detail}]`, `auto_gates [{name, state, detail}]` (CI, human; replaces the `gates` row of the same name in place, new names append), `rounds {n, max}`, `buttons`, `blocked {Q<n>: phase or gate}` |
| `pr-babysit` | pr-babysit skill (model); `watch-pr-comments.py` | model: `pr`, `round`, `stage`, `since`, `rounds [{n, comments, ci_fail, slack}]`, `comments [{who, where, text, decision, state, q}]` (reply queue; a row whose `q` question is open gets a warn border and a `discuss Q9` or `Q9` marker, the card itself sits in the questions block); script: `head`, `checks [{name, state, dur, log_tail}]`, `reviewers [{who, state, since}]` |
| `pr-approver` | a PR-approver skill (model); its tick script | model: `focus`, `buttons`, `since` (focus start, the header's time in step); script: `next_tick_at`, `open` (all rows), `prs [{pr, bot, ci, threads, human, verdict}]` (first 40), `log [{at, pr, what, tone}]`. A `focus.pr` missing from a non-empty, uncapped `prs` is stale and not drawn. While an open question names `#N` of the focus PR, `approve` is greyed with `approve unlocks after Q7`; the card sits in the questions block. The focus row's own `links` (script data, not pins) draw as chips in the focus block. Header: step rail bot, CI, threads, my review, approve from the focus PR's queue row; no focus => `queue n/m done` and the next tick |
| `lead` | leader (`lead` skill, "Session panel") | `group`, `slot`, `done` (`[{task, at}]`, plain task strings still read, newest last), `failed`; the done group shows its total, the 5 newest rows (by `at`, then list order) with `10m ago`, and a dim `and N more` row; followers, their state (open question, live status) and status line (`panel.title`) come from `ui.followers`; the side pane is one list grouped by state, each follower row: mark, task, status line and a `3 links` count chip that opens that follower's strip under the row (open only, no `x`: a follower's pins are its own), then its open questions (`ui.questionsOf`) as cards under it; the header is a step rail, one step per follower task in roster order, colored by state, with the time since the earliest `panel.history` entry of a live follower (history keeps 24 h, so an older group shows at most about 1d) |

## Lock

After a press the card locks: options and Skip / Explain / Discuss are dimmed, the text box hides, the id row says `sent, waiting`. The lock clears when the board shows the question no longer open (a reopen then finds the card unlocked), or, for Ask Claude / Explain / Discuss, when a `claude` line lands in the thread after the press (the Claude-side mod adds the user's own line first, so that one does not count); after 5 minutes it clears anyway so a lost press can be sent again. Locks live in memory only: a reload of the mod (any saved file under `herdr/mods/qboard`, since the mod is a symlink into the main checkout) clears them. The board's `pending` mark covers that: while the session holds the press behind a busy turn, the card stays locked with no time limit and the id row says `queued: Q7 2 (<label>), sends after the turn`, across a reload, until the question leaves open.

## Panel auto-show

Herdr starts a mod copy only the first time its block is shown, and the `panel` column is hidden by default, so the qboard mod cannot open itself. The always-shown [qsidebar](herdr-sidebar.md) does it: it already reads every live session's board for its `?N` counts. When a new open question appears (an id not seen since qsidebar started; questions already open at start do not count) for a session joined to a Herdr agent whose board is marked `render: "herdr"`, it runs `layout.select {stack: "panel-body", child: "qboard"}` and `layout.show {id: "panel"}`. A click on a card's `?N` (Herdr-marked boards only) does the same, which also brings the board back after a space switch hid the panel. Both do nothing when the shown layout has no `qboard` block.

The qboard block is the first child of the `panel-body` stack in `layouts/qflow.json`, and the stack opens on it. By hand, `cmd-shift-b` or prefix `q` ([qprefix](herdr-prefix.md)) toggles the panel; it shows the stack child picked last. The panel's top row is the `qpanel` mod (`herdr/mods/qpanel/`): tabs `board`, `files`, `changes` run `layout.select` on the stack (the shown one is lit, read from `layout()`), and `×` runs `layout.hide {id: "panel"}`. The command palette has the same actions (qsidebar `mod.json` `palette`): "Side panel: toggle" runs `layout.toggle {id: "panel"}`; "Side panel: board", "files", "changes" send `qsidebar.show-<child>`, which selects that stack child and shows the panel.

## Build, test, install

```bash
make test-herdr                 # node tests, including herdr/tests/qboard-format.test.mjs and panel-views.test.mjs
herdr-app check herdr/mods/qboard       # loads the mod once, renders it
make install-herdr              # links mods/qboard (and qsidebar, qprefix, the layout) into ~/.config/herdr-app
```

`install-herdr` refuses to replace a real `mods/qboard` folder. Herdr reloads the mod on save, so the link makes the checkout live.
