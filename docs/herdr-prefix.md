# qprefix (Herdr)

tmux-style prefix keys in herdr-app. Herdr's `keys.json` binds one key press to one action and has no chords, so the prefix key opens a small mod that catches the next key. Code: `herdr/mods/qprefix/`.

## Flow

![ctrl-space or F12 opens an invisible qprefix popup with keyboard focus while the bottom bar lists every key; the next key runs a Herdr command, Space types ctrl-space into the terminal, and Esc, an unbound key or a click outside close it](assets/diagrams/herdr-prefix-flow.svg)

`keys.json` `global` binds `ctrl-space` and `f12` (the tmux `prefix` and `prefix2`) to `mod.open:qprefix`. The mod opens as a tiny invisible popup that takes the keyboard and closes after one key. The hints live in the `prefix-hint` bar of the `qflow` layout, a 28px row above the status bar that runs the same mod: it lists the common keys (`COMMON_HINT` in `keys.js`) and, while the popup is open (`shared("qflow.prefix-active")`), every bound key (`HINT`; a test fails when one is missing). It has no timer: it stays until a key or a click outside. Pressing the prefix again while it is open counts as the double press.

## Keys

tmux window = Herdr tab, tmux session = Herdr space. The table lives in `herdr/mods/qprefix/keys.js`.

| prefix + | Herdr command |
|---|---|
| `c` | `tab.new` (folder of the focused terminal) |
| `%` / `"` | `pane.split` right / down |
| `x` / `&` | `pane.close` / `tab.close` |
| `z` | `pane.zoom` |
| `n` / `p` / `1`-`9` | `tab.next` / `tab.prev` / `tab.select` |
| `,` / `$` | `tab.rename` / `space.rename` |
| `←` / `→` | `pane.go` left / right |
| `↑` / `↓` | `qsidebar.up` / `qsidebar.down`: the sidebar takes the keyboard and moves its cursor, like tmux `sidebar-focus-nav` ([herdr-sidebar](herdr-sidebar.md#keyboard)) |
| `S` | `space.new` |
| `T` | `layout.toggle` sidebar |
| `q` | `layout.toggle` panel (the side panel, opens on qboard) |
| `t` | `layout.toggle` tabs (the tab strip, hidden by default) |
| `g` | `open -a Fork <cwd>`: the Fork git app on the focused terminal's folder |
| `u` | `mod.open qopen`: quick-open the links and files the focused terminal's session touched ([below](#prefix-u-qopen)) |
| `;` | `app.palette`: Herdr's command search, like the tmux command prompt `:` but with no shift; mods add entries through `mod.json` `palette` |
| `/` | help: a qprefix dialog that lists every prefix key with one plain line each, the `ctrl-h/j/k/l` pane moves, the `global` keys bound now (Herdr `keys()`, so it follows `keys.json`; `cmd-1` ... `cmd-9` style runs fold into one row) and the palette key. `↑` `↓` `j` `k` scroll a row, `space` `pagedown` `pageup` ten; `Esc` closes it. The lines live in `HELP_LINES` in `keys.js`; a test fails when a `BY_CHAR` key has none or its line is not longer than its hint label |
| `Tab` | `qsidebar.attn`: focus the next agent that needs you. Order: blocked (a dialog open), then asked (its turn ended on a question, feed `asked`, or its qboard has an open card), then done and not seen yet (Herdr `done`; it turns `idle` once you look). Oldest first inside each; an agent waiting on a background shell or sleeping does not count. It steps from the focused card, so pressing again moves on and wraps. Nothing waiting => an info toast, no move |
| `ctrl-space`, `F12` | `pane.focus` the last focused terminal, Claude or plain shell (prefix twice, like tmux leader leader) |
| `Space` | `hc keys <terminal> ctrl+space` (send-prefix) |

Keys match by the typed character (`key_char`), so `%` works on any layout that types it.

The popup lives for one key, so it keeps no history. qsidebar, always shown, watches which terminal is focused (`focused().shown ?? focused().terminal`, a Claude or a plain shell) and stores the one before in `shared("qflow.prev-agent")`; the last-agent keys focus that one. Herdr's global `ctrl-space` / `f12` binding takes the second press and opens a new popup, so a popup that opens while the previous one is still open (or within 1 s of the last open) closes that one and counts as the double press. `Tab` never reaches `on_key_down` (GPUI uses it for focus), so the popup binds `tab` to its own `needs-you` action in its own key context (`herdr/gotchas.md`).

## ctrl-h/j/k/l (no prefix)

Like `vim-tmux-navigator` in tmux: `ctrl-h` / `ctrl-j` / `ctrl-k` / `ctrl-l` move to the pane left / down / up / right in the same tab. `keys.json` binds them in the `layout:qflow` section to `qprefix.go-left` ... `qprefix.go-right`, so other layouts keep the keys for the program. The `prefix-hint` copy of qprefix (always in the `qflow` layout) takes the command from `nextCommand()` and lists the focused terminal's foreground job: `hc get` gives the job's group leader, `pgrep -l -g <pgid>` every process in it. Herdr names only the leader (`git` for the vim of `git commit`, `zsh` for a `$(fzf)` widget), so the whole job is checked. Any process named vim, nvim, view or fzf (the plugin's `is_vim` names) => the key goes to the program with `hc keys`, so nvim moves between its own splits; else `pane.go`. About 20-35 ms per press.

Plain shells and Claude Code lose these keys as typing (backspace, newline, kill line, clear), the same as tmux today. nvim's own navigator plugin has no `$TMUX` in Herdr, so at nvim's edge split the key stays in nvim and does not leave to the next Herdr pane.

## prefix u (qopen)

The tmux `prefix u` picker (`fzf-url-copy.sh`) as a native Herdr popup. Code: `herdr/mods/qopen/`.

![prefix u opens the qopen popup, which asks fzf-url-copy.sh --herdr for the rows of the focused terminal, shows them as a filtered list with a preview, and runs the pick through the same script](assets/diagrams/herdr-qopen-flow.svg)

- The script stays the one source of rows: `fzf-url-copy.sh --herdr <tN> rows` prints the same scored rows as tmux (pins, separator, scan) and stops before fzf. A claude in the foreground (`hc get` foreground pid => `~/.claude/sessions/<pid>.json`) => its transcript; else `hc read` scrollback.
- The popup filters as you type: every word must match as a fuzzy subsequence of tag, label and target, so `@ticket` or `@link` filter by tag. fzf-style layout: the filter box is at the bottom and the list grows upward, so the best row sits right above it. Pinned links are the bottom section, under a `pinned links` divider; session rows above keep the script's score order.
- Preview on the right, all native markdown, loaded 150 ms after the selection settles. `.md` files are read directly; the rest come from `fzf-url-copy.sh --herdr <tN> preview` with `FZF_URL_PREVIEW_MD=1`, which makes the tmux preview script print raw markdown instead of glow output: a Linear ticket as a card (`linear-preview --md`), PR and issue bodies, Slack threads through the markdown render, a `.html` as the `.md` next to it (local-page pairs) or pandoc markdown, other text in a code fence. The preview splits into blocks at blank lines (fences kept whole); `shift-down`/`shift-up` hides or shows blocks from the top, the mouse wheel scrolls.
- `enter` opens, `ctrl-o` forces the browser, `ctrl-y` copies, `up`/`down` or `ctrl-p`/`ctrl-n` move (on screen), `Esc` closes. The pick runs `fzf-url-copy.sh --herdr <tN> open <key> <kind> <target>`, the same dispatch as tmux; a Slack thread opens `slackd tui` in a new Herdr tab (tmux uses a popup). Messages (`Copied: ...`) come back as a Herdr toast.
- herdr-app runs mods with `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, where `bash` is 3.2, so qopen runs the script through `env PATH=~/.local/bin:/opt/homebrew/bin:...`.

## Build and install

```bash
make test-herdr      # key table, help lines and qopen row tests
herdr-app check herdr/mods/qprefix
herdr-app check herdr/mods/qopen
make install-herdr   # main checkout only
```

`install-herdr` links the mods into `~/.config/herdr-app/mods/qprefix` (and `mods/qopen` with `HERDR_OPT_MODS=qopen`) and runs `herdr/install-prefix-keys`, which adds the `global` keys `ctrl-space` and `f12` (qprefix) and `cmd-shift-b` (`layout.toggle:panel`), `cmd-ctrl-[` / `cmd-ctrl-]` (`qsidebar.back` / `qsidebar.forward`, focus history in `herdr-sidebar.md`), and the `layout:qflow` keys `ctrl-h/j/k/l` (`qprefix.go-*`), to `~/.config/herdr-app/keys.json` only when they are missing. A key already bound to something else is kept and reported. It also deletes the shipped `cmd-n` (`space.new`) binding, since prefix `c` makes new things and `cmd-n` was only hit by mistake; with the key gone, the menu item `New space` stays but shows no shortcut. A `cmd-n` the user bound to anything else is kept. Herdr treats an edited `keys.json` as the user's own file and stops refreshing its default keys on upgrade.
