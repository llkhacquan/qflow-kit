#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

TERM_SH="$(cd "$(dirname "$0")/.." && pwd)/term"
TMPDIR_TEST="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_TEST"' EXIT

BIN="$TMPDIR_TEST/bin"
LOG="$TMPDIR_TEST/calls.log"
mkdir -p "$BIN"
for t in tmux hc; do
  # shellcheck disable=SC2016
  printf '#!/usr/bin/env bash\nprintf "%%s|" %s "$@" >> %q; echo >> %q\n' "$t" "$LOG" "$LOG" > "$BIN/$t"
done
cat > "$BIN/herdr-app" <<EOF
#!/usr/bin/env bash
printf "%s|" herdr-app "\$@" >> "$LOG"; echo >> "$LOG"
case "\$1 \${2:-}" in
  "ls ") echo '{"spaces":[{"id":"spA","tabs":[{"terminals":[{"terminal":"t7","pane":"pOLD"}]}]},{"id":"spB","tabs":[{"terminals":[{"terminal":"t1","pane":"pME"}]}]}]}' ;;
  "do tab.new") echo '{"space":"sp1","tab":"tb1","terminal":"t9"}' ;;
  "do pane.split") echo '{"pane":"pNEW","terminal":"t1c"}' ;;
  *) echo '{"ok":true}' ;;
esac
EOF
chmod +x "$BIN"/*
export PATH="$BIN:$PATH" SHELL=/bin/zsh HOME="$TMPDIR_TEST/home"
unset XDG_STATE_HOME
QUEUE="$HOME/.local/state/term/respawn"

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

run() {
  local env_kind="$1"; shift
  : > "$LOG"
  local out
  case "$env_kind" in
    tmux) out=$(TMUX=/s,1,0 HC_TERMINAL_ID=t1 "$TERM_SH" "$@" 2>&1) ;;
    herdr) out=$(env -u TMUX HC_TERMINAL_ID=t1 "$TERM_SH" "$@" 2>&1) ;;
    none) out=$(env -u TMUX -u HC_TERMINAL_ID "$TERM_SH" "$@" 2>&1) ;;
  esac
  echo "rc=$? out=$out"
  cat "$LOG"
}

check "backend: tmux wins over herdr" "rc=0 out=tmux" "$(run tmux backend)"
check "backend: herdr" "rc=0 out=herdr" "$(run herdr backend)"
check "backend: none" "rc=1 out=term: neither tmux nor herdr" "$(run none backend)"

check "new-tab tmux" "rc=0 out=
tmux|new-window|-c|/w|-P|-F|#{pane_id}|-d|-n|x|claude|" \
  "$(run tmux new-tab --name x --cwd /w claude)"
check "new-tab tmux focus, no cmd" "rc=0 out=
tmux|new-window|-c|/w|-P|-F|#{pane_id}|" \
  "$(run tmux new-tab --cwd /w --focus)"
check "new-tab herdr: in the caller's space" 'rc=0 out=t9
herdr-app|ls|
herdr-app|do|tab.new|--folder|/w|--focus|false|--space|spB|--name|x|--argv|["/bin/zsh","-c","claude '"'"'hi there'"'"'"]|' \
  "$(run herdr new-tab --name x --cwd /w "claude 'hi there'")"
: > "$LOG"
check "new-tab herdr: caller not in ls => no --space" 'rc=0 out=t9
herdr-app|ls|
herdr-app|do|tab.new|--folder|/w|--focus|true|' \
  "$(out=$(env -u TMUX HC_TERMINAL_ID=t99 "$TERM_SH" new-tab --cwd /w --focus 2>&1); echo "rc=$? out=$out"; cat "$LOG")"
check "new-tab --tmux-session from herdr" "rc=0 out=
tmux|new-window|-c|/w|-P|-F|#{pane_id}|-t|work:|-d|claude|" \
  "$(run herdr new-tab --tmux-session work --cwd /w claude)"
check "new-tab --herdr-space from tmux" 'rc=0 out=t9
herdr-app|do|tab.new|--folder|/w|--focus|false|--space|spA|--argv|["/bin/zsh","-c","claude"]|' \
  "$(run tmux new-tab --herdr-space spA --cwd /w claude)"
check "new-tab --herdr-space with no herdr env" 'rc=0 out=t9
herdr-app|do|tab.new|--folder|/w|--focus|false|--space|spA|--argv|["/bin/zsh","-c","claude"]|' \
  "$(run none new-tab --herdr-space spA --cwd /w claude)"

check "read tmux by id, even in herdr" "rc=0 out=
tmux|capture-pane|-p|-t|%3|-S|-5|" "$(run herdr read %3 -n 5)"
check "read herdr by id, even in tmux" "rc=0 out=
hc|read|t7|--lines|5|" "$(run tmux read t7 -n 5)"
check "read herdr all" "rc=0 out=
hc|read|t7|" "$(run herdr read t7)"
check "read herdr id with non-hex letters, from tmux" "rc=0 out=
hc|read|t19v|" "$(run tmux read t19v)"
check "read bad -n" "2" "$(run herdr read t7 -n x | sed -n 's/^rc=\([0-9]*\).*/\1/p')"

check "send tmux literal + Enter" "rc=0 out=
tmux|send-keys|-t|%3|-l|--|-n hi|
tmux|send-keys|-t|%3|Enter|" "$(run tmux send %3 '-n hi')"
check "send herdr" "rc=0 out=
hc|send|t7|hi|" "$(run herdr send t7 hi)"

check "respawn tmux" "rc=0 out=%3
tmux|respawn-pane|-k|-t|%3|-c|/w|claude|" "$(run tmux respawn %3 --cwd /w claude)"
check "respawn herdr: queued in place, no new pane" 'rc=0 out=t7
herdr-app|ls|' "$(run herdr respawn t7 --cwd '/w x' claude)"
check "respawn herdr: queue holds cwd + cmd" 'cd /w\ x && claude' "$(cat "$QUEUE/t7")"
run herdr respawn t7 --before "echo ran > $TMPDIR_TEST/before" claude >/dev/null
for _ in $(seq 20); do [ -s "$TMPDIR_TEST/before" ] && break; sleep 0.1; done
check "respawn herdr: before runs detached" "ran" "$(cat "$TMPDIR_TEST/before" 2>/dev/null)"
check "respawn herdr: queue replaced" "claude" "$(cat "$QUEUE/t7")"
check "respawn tmux: before runs first" "rc=0 out=before-ran
%3
tmux|respawn-pane|-k|-t|%3|claude|" "$(run tmux respawn %3 --before 'echo before-ran' claude)"
check "respawn herdr: unknown terminal" "rc=1 out=term: no herdr terminal t8
herdr-app|ls|" "$(run herdr respawn t8 claude)"

check "kill tmux" "rc=0 out=
tmux|kill-pane|-t|%3|" "$(run tmux kill %3)"
check "kill herdr" "rc=0 out=
herdr-app|do|terminal.kill|--terminal|t7|" "$(run herdr kill t7)"

exit "$fail"
