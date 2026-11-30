# Herdr gotchas

Traps found while building the qflow Herdr mods (`herdr/`) and scripting Herdr tabs from `wt` and `term`. Each one was checked live against herdr-app, not only read in `~/.config/herdr-app/AGENTS.md`; where the docs say otherwise, this page says what the app did.

## Reloading

- **A retargeted symlink does not reload.** Pointing `~/.config/herdr-app/mods/<mod>` or `layouts/<name>.json` at another checkout leaves the running copy as it was. For a retargeted mod link that includes later edits in the new checkout: they do not hot reload either (seen live 261128: `install` relinked `mods/qheader` to the main checkout, and probe writes added to its `render` and timer ran 0 times until the switch below, then every second). Once the running copy comes from the link's current target, editing a file behind it hot reloads. Re-creating a link with the same target (`ln -sfn`) breaks that too, so `link-mod` leaves a link that already points at the right folder alone. Both cases need a switch away and back:
  ```sh
  herdr-app do layout.switch --name main
  herdr-app do layout.switch --name qflow
  ```
  The switch hides columns the layout marks `hidden` (the qflow side panel). Reopen it with `herdr-app do layout.select --stack panel-body --child qboard` and `herdr-app do layout.show --id panel`.
  `make install-herdr` runs these four commands itself when the open window shows the qflow layout and the run changed a mod or layout link, or found a linked folder's files changed since the last run (a stamp per link in `~/.local/state/qflow/herdr-stamps`; the first run with no stamp counts as changed). A run with no change does not switch.
- **A landing behind a right link can stay stale.** Seen live 261129: `b3a9338` changed only `qprefix/keys.js` by a fast-forward in the main checkout, the link had pointed there since a switch 15 h before, and the hint bar still showed the old keys 15 minutes later, until a switch. A probe mod right after loading reloads on every kind of write (plain, rename, `git merge --ff-only`, imported file only), also with 59 of 64 watch slots taken and after `herdr-app check`, so the cause is not known. That is why install-herdr switches on a content change too.
- `herdr-app do` takes flags (`--id panel`), not a JSON string per argument.
- `herdr-app check <mod dir>` writes `gpui-kit.d.ts` and `jsconfig.json` into the mod folder; each mod has a `.gitignore` for them.
- A mod cannot import from another mod's folder: `check` fails. Shared constants are copied, and a test asserts the copies are equal.

## Module state

- **`props()` is only safe before the first `await`.** In a task that resumed after an `await` it can answer for no copy at all. Seen live (261128): a qheader copy read `props().pane` right in `init`, then got `undefined` inside its `findSession` task after `await feeds.refresh()`, every 5 s for 5 minutes, so it never found its session and dropped every recap. Call `props()` synchronously in `init` and keep what you need on the instance (`this.pane`). The first argument of `init` does not carry the props: a header copy got no `pane` there (seen live 261128, every copy logged `pane` null).
- **A pending host promise dies with the copy that started it.** Module scope is shared by every copy of a mod (one per pane for a header). A promise from a host call (`exec`, `readdir`, `readTextFile`) started by copy A and kept in a module variable never settles for copy B once A closes, so B's task hangs for good. Checked with a probe: copy 1 kept `exec("sleep", ["3"])` in a module var and closed after 1 s; copies 2 and 3 awaited it and were still waiting 5 s later. Share results across copies, never promises (`feedStore` in `qheader/feeds.js`).
- **A `watchFolder` call can go quiet for good.** The host shares at most 64 pending watches and may reclaim idle ones. Seen live (261127): a qheader copy with a steady session id never saw two board writes over 2+ minutes while the other copies did, since its only board path was the watch. Anything a copy must keep fresh needs a timer poll beside the watch (qheader reloads the board on its 5 s `findSession` tick).

## See-through window

`window_blur: true` on the layout root blurs the desktop behind the window. What shows through:

- **Alpha only works on the root.** The root `colors` (`canvas`, `background`) with alpha are see-through. A `background` on any child node (a column, a block) is drawn **solid**, even with an alpha color: a `#ff000040` sidebar column showed as opaque red over dark.
- **Mod backgrounds are solid too.** A mod's root `.bg(theme().chrome)` painted the whole block opaque. A see-through mod draws no background of its own and lets the canvas show. Herdr's built-in `workspace-chrome` (brand row, sidebar footer) does this and has no prop to skip it, so the qflow layout uses its own `qdrag` and `qfooter` instead. Same for the bottom status bar (`workspace-status`): own `qstatus`.
- **Alphas stack.** Three layers at 0.85 each read as about 0.98, which looks solid. Tint one layer (the canvas, `cc` = 0.8 like Ghostty's `background-opacity`) and keep the rest clear (`#17191d00`, `terminal_opacity: 0`).
- **`t.background` has alpha 0 in the see-through theme.** Never use it as a text or icon color: the content turns invisible (the qboard id pill went blank). Use a fixed opaque hex such as `#17191dff`.
- `herdr-app shot` keeps the alpha channel, so you can check without asking: `magick shot.png -format "%[hex:p{x,y}]" info:` prints `RRGGBBAA`; `FF` alpha means that spot is solid.
- The macOS traffic lights cannot be hidden with `"titlebar": "none"`; `traffic_lights: [x, y]` only moves them (`~/.config/herdr-app/AGENTS.md`, layout root keys).

## Keys in a popup

- **`mod.open:<mod>` toggles.** A global key bound to it, pressed while that popup is open, does not reach the popup as a key: Herdr runs the binding again and a new popup instance starts. To catch "same key twice", note the open time in `shared` and treat an open while the previous popup is still open, or within a short window of the last open, as the double press (`qprefix`, `OPENED_AT_KEY`). gpui-kit has no blur event; `on_mouse_down_out` closes a popup on a click outside.
- **A popup closes on any layout change.** Calling `layout.show` / `layout.hide` from an open popup dismisses it. So qprefix keeps its hint bar always in the layout (`prefix-hint`) and flips its text through `shared("qflow.prefix-active")` instead of showing and hiding the node.
- **`Tab` never reaches `on_key_down`.** GPUI uses it for focus traversal first. Bind it as an action in the popup's own key context, which wins over the built-in binding:
  ```js
  cx.bind_keys([{ keystroke: "tab", action: "last-agent", context: "QPrefix" }]);
  // render: .key_context("QPrefix").on_action("last-agent", () => ...)
  ```
  `bind_keys` installs into the app keymap, so do it once per module, not per open.
- `notify()` toasts did not show from a short-lived popup. To debug key delivery, write each event to `setShared(\`<prefix>.${Date.now()}\`, ...)` and read `~/.config/herdr-app/shared.json`. One key per event: appending to a single key loses entries when the next popup reads a stale value.

## Text boxes

- **A `Textarea` inserts the line break before it emits `submit`, for every Enter.** Plain Enter, Shift+Enter and Cmd+Enter all add `\n` (plus the line's indent) at the cursor, then fire `submit` with `{ shift, secondary }`. There is no Enter that submits without the break. For "Enter sends, Shift+Enter is a new line": on `submit` with `shift: false`, cut the break just before the cursor, then send (`dropEnterBreak` in `qboard/format.js`). Checked live with a probe that logged every `change` and `submit`.

## Animation

How qsidebar runs the rainbow title sweep on working cards.

- **Native `frames`/pulse on many elements costs far more than a JS tick.** A border comet built from native per-element animations ran Herdr at 84-99% CPU; one root `cx.timer.every(100)` that notifies small child views runs at 22-28% (idle 19-23%).
- **Tick small entities, not the root.** Each working card owns a retained `View` entity (`SweepView`); the timer calls `cx.notify(entity)` on those only, and skips the tick when `window().visible` is false. Re-rendering the root every tick, or ~1000 inline elements in the root render, gives "view could not be re-rendered: interrupted".
- **`cx.new` inside `render` fails silently.** A `cx.spawn` body starts synchronously inside render, so `await cx.sleep(0)` before `cx.new`.
- **`on_size_change` reports window pixels.** Divide by `settings().zoom` to get layout units.
- **Split text into one element per letter, every frame.** Merging same-colour letters into runs changes the element count as the colour moves, and rounding shifts the text after it by a pixel.

## Scripting tabs and terminals

How `term` wraps `tab.new` and `pane.split` is in `docs/scripts.md` (`term` section). Traps outside it:

- **`hc send` is not typing.** It pastes the text wrapped as `<hc from="tN">...</hc>`, so claude reads a normal prompt: a leading `!` does not switch to bash mode, the model just runs the command as a tool call. Use `hc keys tN <keys...>` (`enter`, `esc`, `up`, `down`, `ctrl+c`) for real key presses.
- **`hc send` into a plain shell fails too.** The shell gets the `<hc from="tN">` tags and stops on `parse error near '\n'`; `term send` has the same trap on Herdr. To start a command in a shell terminal (e.g. resume a claude that exited), queue it with `term respawn tN CMD`, then `hc keys tN enter`: the empty line runs the shell's `precmd` hook, which runs CMD.
- **A fresh claude in a new folder stops at the trust dialog** ("No, exit" is preselected). A script driving it answers with `hc keys tN down enter`.
- **Wait with `hc wait tN`**, not `sleep`: it returns once the terminal stops working (`--output X` waits for text).
- **Herdr has no `run-shell`.** A script that stops the claude it runs under (`wt rm -y`, `wt close`, `wt move`) must do the stop from outside claude's process tree: open a background tab (`tab.new --focus false`) and run it there. Herdr starts that tab's program itself, and the tab gets its own `HC_TERMINAL_ID`, so it can kill the old terminal and then its own.
- **No in-place respawn.** `pane.split` + `pane.close` of the old pane flashes a second pane and relayouts the tab. Every terminal program runs as `zsh -lic ...; exec zsh -li`, so the shell is still there when the program exits: `term respawn` queues the next command for it and a `precmd` hook in `herdr/shell/term-respawn.zsh` (sourced from `~/.zshrc`) runs it in the same terminal and pane (`docs/scripts.md`, `term`).
- **Killing a tab's only terminal closes the tab** (`herdr-app do terminal.kill --terminal tN`).
- **`herdr-app ls` has no `focused` field.** The shown space and tab are `.spaces[].active` and `.spaces[].tabs[].active`; compare them before and after to check a verb did not move focus.
- **No `TMUX_PANE` in a Herdr terminal.** A hook that keys on `$TMUX_PANE` or walks `tmux list-clients` silently skips there; key on `HC_TERMINAL_ID` instead (`$TMUX` first, since tmux inside Herdr inherits it). The window process is `Herdr.app/Contents/MacOS/Herdr`; `Herdr Core.app` is the terminal daemon, so a walk up the claude process tree to the first `*.app` finds the wrong app. A notification hook can show a banner this way and focuses the terminal on click with `herdr-app do pane.focus --terminal tN`.
- **Start a probe terminal with `hc run --bg`, not `tab.new`, when you will kill it later.** Only `hc run` sets the terminal's `parent` to the caller's `HC_TERMINAL_ID`, and the auto-approve gate trusts nothing else to tell your own terminal from another agent's. So `hc kill/rm` or a `tab.close` on an `hc run` child passes without a prompt. Typing into it by id (`hc send/keys`) still asks, even into a plain shell: the shell could be running a `claude` started a moment ago, and keys like `1 enter` would approve its permission dialog. A `tab.new` / `term new-tab` terminal has `parent: null`, so any later action on it by id asks (the auto-approve skill, Own Herdr terminals).
