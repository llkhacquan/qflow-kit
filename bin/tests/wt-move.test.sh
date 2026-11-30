#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/wt"
TMPDIR_TEST="$(mktemp -d)"
SHIM="$TMPDIR_TEST/shim"
LOG="$TMPDIR_TEST/calls.log"
mkdir -p "$SHIM" "$TMPDIR_TEST/home/.claude/sessions" "$TMPDIR_TEST/state"
export HOME="$TMPDIR_TEST/home" XDG_STATE_HOME="$TMPDIR_TEST/state" SHELL=/bin/zsh
fail=0

ln -s /bin/sleep "$SHIM/claude"
cat > "$SHIM/tmux" <<EOF
#!/usr/bin/env bash
printf "%s|" tmux "\$@" >> "$LOG"; echo >> "$LOG"
case "\$1" in
  has-session) [ "\$3" = "=work" ] ;;
  new-window) echo %9 ;;
  display) [ "\${@: -1}" = '#{pane_pid}' ] && echo $$ || echo @3 ;;
esac
EOF
cat > "$SHIM/herdr-app" <<EOF
#!/usr/bin/env bash
printf "%s|" herdr-app "\$@" >> "$LOG"; echo >> "$LOG"
case "\$1 \${2:-}" in
  "ls ") echo '{"spaces":[{"id":"spA","name":"qflow"},{"id":"spB","name":"dup"},{"id":"spC","name":"dup"}]}' ;;
  "do tab.new") echo '{"terminal":"t9"}' ;;
esac
EOF
cat > "$SHIM/hc" <<EOF
#!/usr/bin/env bash
case "\$1" in
  ls) echo '{"terminals":[{"address":"t2"},{"address":"t3"}]}' ;;
  get) printf '{"pid":%s}\n' "\$(cat "$TMPDIR_TEST/\$2.pid")" ;;
esac
EOF
printf '#!/usr/bin/env bash\n[ "${QROLE_SID:-}" = sid-tmux ] && echo follower g1 || echo none\n' > "$SHIM/qflow"
chmod +x "$SHIM"/tmux "$SHIM"/herdr-app "$SHIM"/hc "$SHIM"/qflow
export PATH="$SHIM:$PATH"

"$SHIM/claude" 600 & cl_tmux=$!
bash -c "\"$SHIM/claude\" 600; :" & t3_shell=$!
echo "$t3_shell" > "$TMPDIR_TEST/t3.pid"
sleep 600 & not_claude=$!
echo "$not_claude" > "$TMPDIR_TEST/t2.pid"
dead=$(bash -c 'echo $$')
trap 'pkill -P $t3_shell 2>/dev/null; kill $cl_tmux $t3_shell $not_claude 2>/dev/null; rm -rf "$TMPDIR_TEST"' EXIT
sleep 0.3
cl_herdr=$(pgrep -P "$t3_shell")

printf '{"pid":%s,"sessionId":"sid-tmux","cwd":"/w/proj a","tmux":"s:@1.%%5"}\n' "$cl_tmux" > "$HOME/.claude/sessions/$cl_tmux.json"
printf '{"pid":%s,"sessionId":"sid-herdr","cwd":"/w/hp"}\n' "$cl_herdr" > "$HOME/.claude/sessions/$cl_herdr.json"
printf '{"pid":%s,"sessionId":"sid-sleep","cwd":"/w/s"}\n' "$not_claude" > "$HOME/.claude/sessions/$not_claude.json"
printf '{"pid":%s,"sessionId":"sid-dead","cwd":"/w/d","tmux":"s:@1.%%6"}\n' "$dead" > "$HOME/.claude/sessions/$dead.json"

run() {
  : > "$LOG"
  local out; out=$(env -u TMUX -u TMUX_PANE -u HC_TERMINAL_ID "$SCRIPT" move "$@" 2>&1)
  echo "rc=$? $out"
  cat "$LOG"
}

check() {
  if [ "$3" = "$2" ]; then echo "PASS $1"; else echo "FAIL $1"; echo "  want: $2"; echo "  got:  $3"; fail=1; fi
}

# shellcheck disable=SC2053
check_glob() {
  if [[ "$3" == $2 ]]; then echo "PASS $1"; else echo "FAIL $1"; echo "  want: $2"; echo "  got:  $3"; fail=1; fi
}

q() { printf '%q' "$1"; }
stop_tmux="$(q "$SCRIPT") __move-stop $cl_tmux %5 sid-tmux $(q "proj a")"

check "sid in tmux => herdr space by name, background, registry cwd" \
  "rc=0 Moving session sid-tmux from %5 to herdr qflow (t9)
herdr-app|ls|
herdr-app|do|tab.new|--folder|/w/proj a|--focus|false|--space|spA|--name|proj a|--argv|$(jq -cn --arg c "$stop_tmux && claude --resume sid-tmux" '["/bin/zsh","-c",$c]')|" \
  "$(run herdr qflow sid-tmux)"

check "pane id + args => tmux session, shell kept after a failed stop" \
  "rc=0 Moving session sid-tmux from %5 to tmux work (%9)
tmux|has-session|-t|=work|
tmux|display|-p|-t|%5|#{pane_pid}|
tmux|new-window|-c|/w/proj a|-P|-F|#{pane_id}|-t|work:|-d|-n|proj a|{ $stop_tmux && claude --resume sid-tmux --model opus ; }; exec /bin/zsh|" \
  "$(run tmux work %5 -- --model opus)"

check_glob "sid in herdr => found by process tree" \
  "rc=0 Moving session sid-herdr from t3 to herdr spA (t9)*" \
  "$(run herdr spA sid-herdr)"
check_glob "herdr terminal id as source" \
  "rc=0 Moving session sid-herdr from t3 to herdr spA (t9)*" \
  "$(run herdr spA t3)"

check "unknown herdr space => nothing opened" "rc=1 Error: no herdr space: nope
herdr-app|ls|" "$(run herdr nope sid-tmux)"
check_glob "duplicate herdr space name => ask for id" "rc=1 Error: herdr space name 'dup' is not unique, pass its id*" "$(run herdr dup sid-tmux)"
check "unknown tmux session => nothing opened" "rc=1 Error: no tmux session: nope
tmux|has-session|-t|=nope|" "$(run tmux nope sid-tmux)"
check_glob "dead session => refused" "rc=1 Error: no live claude with session id sid-dead*" "$(run herdr qflow sid-dead)"
check_glob "live pid that is not claude => refused" "rc=1 Error: no live claude with session id sid-sleep*" "$(run herdr qflow sid-sleep)"
check_glob "pane with no claude => refused" "rc=1 Error: no claude process found in t2*" "$(run herdr qflow t2)"
check "bad mux" "rc=1 Error: wt move takes tmux or herdr, got: zellij" "$(run zellij x sid-tmux)"
check_glob "no source outside a mux" "rc=1 Error: not in tmux or herdr: name a pane or a session id*" "$(run herdr qflow)"

: > "$LOG"
TMUX_PANE=%9 "$SCRIPT" __move-stop "$cl_tmux" %5 sid-tmux "proj a" >/dev/null 2>&1
kill -0 "$cl_tmux" 2>/dev/null && got=alive || got=stopped
check "__move-stop in tmux: tag window, group, stop claude, close old pane" "stopped
tmux|display|-p|-t|%9|#{window_id}|
tmux|set-option|-w|-t|@3|automatic-rename|off|
tmux|set-option|-w|-t|@3|@wt_name|proj a|
tmux|set-option|-w|-t|@3|@wt_group|g1|
tmux|kill-pane|-t|%5|" "$got
$(grep -v -e '|display|-p|-t|@3|' "$LOG")"

exit $fail
