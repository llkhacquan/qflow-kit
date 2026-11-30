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
/plugin install <plugin> --marketplace llkhacquan/qflow-kit
```

Answer `y` to add the marketplace, then pick a scope.

## Teammate install

For `wt`, lead/follow and `gh-watch` only: no cargo, no sidebar, no Herdr mods.

Needs `go` (see `go.mod`), `jq`, `flock`, `rsync`, `git`, `claude`, and `~/.local/bin` on `PATH`. A terminal for `wt`: `tmux` 3.2+ or Herdr; or use the Claude desktop app (the qdesk mod). On macOS, `brew install flock` if it is missing.

```bash
git clone https://github.com/llkhacquan/qflow-kit.git && cd qflow-kit
make install-core
```

`make install-core` builds `qflow` into `~/.local/bin`, copies the `qboard` and `qdesk` mods to `~/.local/share/qflow/mods/`, links the skills (`lead`, `follow`, `wt`, `gh-watch`) into `~/.claude/skills` and the `wt`, `pane-peek`, `term` scripts into `~/.local/bin`. Run it from the main checkout, not a git worktree. Rerun it after every pull.

Then, in the `env` block of `~/.claude/settings.json` (absolute paths, no `~`):

```json
"CLAUDE_CODE_PLUGIN_DIRS": "<home>/.local/share/qflow/mods/qboard:<home>/.local/share/qflow/mods/qdesk"
```

The `qboard` mod also denies `AskUserQuestion` in a follower session, so no `settings.json` hook is needed for that.

The sidebar is optional: the full `make install` below adds it.

`task-flow`, `discuss` and `commit-fold` are not part of flow. A brief that names one of them needs it installed separately.

## Install (full, with the sidebar)

Needs macOS or Linux with `go` (see `go.mod`), `cargo` (Rust 2024 edition), `tmux` 3.2+, `jq`, `flock`, `rsync`, `socat` and `claude` on `PATH`, and `~/.local/bin` on `PATH`.

```bash
git clone https://github.com/llkhacquan/qflow-kit.git && cd qflow-kit
make install
```

`make install` builds and copies `qflow`, `sidebar-notify` and `sidebar-rust` to `~/.local/bin` (plus a `sidebar-go` link to `qflow`), copies the mods to `~/.local/share/`, links the skills (`lead`, `follow`, `wt`, `gh-watch`) into `~/.claude/skills` and the `wt`, `pane-peek`, `sidebar-focus-send` scripts into `~/.local/bin`, then restarts any live sidebar panes. Run it from the main checkout, not a git worktree: links into a worktree dangle once it is removed, so `install-links` skips there. Rerun it after every pull.

Then tell claude where the mods are, in the `env` block of `~/.claude/settings.json` (absolute paths, `<home>` = your `$HOME`, no `~`):

```json
"CLAUDE_CODE_PLUGIN_DIRS": "<home>/.local/share/tmux-sidebar/mods/sidebar-feed:<home>/.local/share/qflow/mods/qboard:<home>/.local/share/qflow/mods/qdesk"
```

And load the sidebar from `~/.tmux.conf`:

```tmux
run-shell /path/to/qflow-kit/sidebar-go/sidebar.tmux
```

Restart claude sessions to pick up the mods; `tmux source-file ~/.tmux.conf` for the sidebar.

Never strip the binaries: endpoint security (Elastic EDR) kills a stripped static Go binary on every exec. Details: `sidebar-go/README.md`.

Contributing: open a PR to `master`; the maintainer reviews and merges.

`make check-copy` scans the repo for personal paths and the deny list in the user's config.

## License

MIT
