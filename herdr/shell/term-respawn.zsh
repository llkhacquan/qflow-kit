# source from ~/.zshrc: `term respawn` on herdr queues the next program here (same path as bin/term)
if [[ -n ${HC_TERMINAL_ID:-} && -z ${TMUX:-} ]]; then
  _term_respawn() {
    local f=${XDG_STATE_HOME:-$HOME/.local/state}/term/respawn/$HC_TERMINAL_ID cmd
    [[ -f $f ]] || return 0
    # older than a stop takes => its program never exited or the id was reused: drop it
    local -a fresh=($f(Nms-60))
    (( $#fresh )) && cmd=$(<$f)
    rm -f $f
    [[ -n $cmd ]] || return 0
    exec $SHELL -lic "$cmd; exec ${(q)SHELL} -li"
  }
  # precmd, not inline: the resumed claude needs the env the rest of ~/.zshrc sets
  _herdr_claude_resurrect() {
    add-zsh-hook -d precmd _herdr_claude_resurrect
    (( $+commands[herdr-claude-resurrect] )) || return 0
    local cmd
    cmd=$(herdr-claude-resurrect resume-cmd $$)
    [[ -n $cmd ]] || return 0
    eval "$cmd"
    # this prompt's _term_respawn already ran => recheck, or a respawn queued by claude waits past its 60 s
    _term_respawn
  }
  autoload -Uz add-zsh-hook
  add-zsh-hook precmd _term_respawn
  add-zsh-hook precmd _herdr_claude_resurrect
fi
