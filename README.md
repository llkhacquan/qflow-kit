# qflow-kit

Claude Code mods, hooks, skills and the tools behind a leader/follower workflow (wt, qboard, sidebar). MIT.

| Mod | What it does |
|-----|--------------|
| [`auto-approve`](claude/mods/auto-approve/README.md) | Answers permission prompts for you: allows routine tool calls, asks you on risky ones |
| [`qboard`](docs/qboard.md) | Question board: Claude puts open questions on a side pane with stable `Q<n>` ids, you answer with a click or `Q<n> <option>`; the flow version also drives the leader/follower panel |
| [`qdesk`](docs/qdesk.md) | Claude desktop app helpers: a context meter in the footer and above the prompt, and `/wt here` without tmux |
| [`sidebar`](claude/mods/sidebar/README.md) | Shows every live Claude Code session as a card in a side pane, with an optional tmux jump |
| [`sidebar-feed`](sidebar-go/docs/status-detection.md) | Publishes each session's live state (status, tool, context, title) for the tmux sidebar daemon |
| [`session-memory`](claude/mods/session-memory/README.md) | Mines past sessions for decisions, rules and gotchas and recalls them in later sessions |

## Install as plugins

```
/plugin marketplace add llkhacquan/qflow-kit
/plugin install <plugin>@claude-mods
```

The marketplace keeps its old name, `claude-mods`.

## Teammate install

For `wt`, lead/follow, `gh-watch` and the page skills only: no cargo, no sidebar, no Herdr mods.

Needs `go` (see `go.mod`), `node`, `jq`, `flock`, `rsync`, `git`, `claude`, and `~/.local/bin` on `PATH`. A terminal for `wt`: `tmux` 3.2+ or Herdr; or use the Claude desktop app (the qdesk mod). On macOS, `brew install flock` if it is missing.

```bash
git clone https://github.com/llkhacquan/qflow-kit.git && cd qflow-kit
make install-core
```

`make install-core` builds `qflow` into `~/.local/bin`, copies the `qboard` and `qdesk` mods to `~/.local/share/qflow/mods/`, links the skills (`lead`, `follow`, `wt`, `gh-watch`, plus the page skills below) into `~/.claude/skills`, the hooks in `claude/hooks/` into `~/.claude/hooks` and the `wt`, `pane-peek`, `term` scripts into `~/.local/bin`. Run it from the main checkout, not a git worktree. Rerun it after every pull.

Then, in the `env` block of `~/.claude/settings.json` (absolute paths, no `~`):

```json
"CLAUDE_CODE_PLUGIN_DIRS": "<home>/.local/share/qflow/mods/qboard:<home>/.local/share/qflow/mods/qdesk"
```

The `qboard` mod also denies `AskUserQuestion` in a follower session, so no `settings.json` hook is needed for that.

So the leader sees when a follower waits on a dialog, add this to the `hooks` block of the same file:

```json
"Notification": [{ "hooks": [{ "type": "command", "command": "node \"$HOME/.claude/hooks/follower-ask-record.cjs\"", "timeout": 3, "async": true }] }]
```

On Herdr, `wt here` and `wt restart` respawn the pane through `term respawn`, which needs this line in `~/.zshrc` (zsh only): `source /path/to/qflow-kit/herdr/shell/term-respawn.zsh`.

The sidebar is optional: the full `make install` below adds it.

Page skills: `local-page` builds reports, plans and explainers as local HTML pages (Markdown through a template, or step-by-step design slides), and loads `artifact-design`, `artifact-diagramming` and `dataviz`. Those three are edited copies of Claude Code built-in skills of the same name, so the linked copies shadow the built-ins. `local-page` needs `pandoc` 3+, `python3` and Google Chrome for the headless checks (outside macOS set `CHROME` to its binary); `render-mermaid` needs `npm`; `magick` (long-page screenshots) and `rsvg-convert` (SVG check) are optional.

`task-flow`, `discuss` and `commit-fold` are not part of flow. A brief that names one of them needs it installed separately.

## Install (full, with the sidebar)

Needs macOS or Linux with `go` (see `go.mod`), `cargo` (Rust 2024 edition), `tmux` 3.2+, `node`, `jq`, `flock`, `rsync`, `socat` and `claude` on `PATH`, and `~/.local/bin` on `PATH`.

```bash
git clone https://github.com/llkhacquan/qflow-kit.git && cd qflow-kit
make install
```

`make install` builds and copies `qflow`, `sidebar-notify` and `sidebar-rust` to `~/.local/bin` (plus a `sidebar-go` link to `qflow`), copies the mods to `~/.local/share/`, links the skills (`lead`, `follow`, `wt`, `gh-watch` and the page skills) into `~/.claude/skills`, the hooks into `~/.claude/hooks`, the `wt`, `pane-peek`, `term`, `sidebar-focus-send`, `herdr-claude-resurrect`, `claude-lean` and `tmux-place-window` scripts into `~/.local/bin`, links the Herdr mods into `~/.config/herdr-app/mods`, then restarts any live sidebar panes. Run it from the main checkout, not a git worktree: links into a worktree dangle once it is removed, so `install-links` skips there. Rerun it after every pull.

Then tell claude where the mods are, in the `env` block of `~/.claude/settings.json` (absolute paths, `<home>` = your `$HOME`, no `~`):

```json
"CLAUDE_CODE_PLUGIN_DIRS": "<home>/.local/share/tmux-sidebar/mods/sidebar-feed:<home>/.local/share/qflow/mods/qboard:<home>/.local/share/qflow/mods/qdesk"
```

And load the sidebar from `~/.tmux.conf`:

```tmux
run-shell /path/to/qflow-kit/sidebar-go/sidebar.tmux
```

Optional wiring:

- tmux: keep a repo's windows together, main checkout first: `set-hook -g after-new-window "run-shell -b '$HOME/.local/bin/tmux-place-window #{window_id}'"` in `~/.tmux.conf`.
- Herdr: the `qopen` mod (URL and file picker) runs `~/.tmux/scripts/fzf-url-copy.sh`, which the kit does not ship. Bring your own, then `make install-herdr HERDR_OPT_MODS=qopen`. Without it, prefix `u` and the `qopen` palette entry do nothing.
- Herdr: `install-herdr` also adds missing global keys to `~/.config/herdr-app/keys.json` (`ctrl-space`, `f12`, `cmd-shift-b`, ...) and deletes the stock `cmd-n` binding. Details: `docs/herdr-prefix.md`.
- The `qheader` recap line runs `claude-lean` (haiku); without a claude login it is just left out.

Restart claude sessions to pick up the mods; `tmux source-file ~/.tmux.conf` for the sidebar.

Never strip the binaries: endpoint security (Elastic EDR) kills a stripped static Go binary on every exec. Details: `sidebar-go/README.md`.

Contributing: open a PR to `master`; the maintainer reviews and merges.

`make check-copy` scans the repo for personal paths and the deny list in the user's config.

## License

MIT
