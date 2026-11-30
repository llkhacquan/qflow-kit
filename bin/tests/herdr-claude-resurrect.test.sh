#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

TMPDIR_TEST="$(cd "$(mktemp -d)" && pwd -P)"
BIN="$TMPDIR_TEST/bin"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$TMPDIR_TEST/installed"
ln -s "$REPO/bin/herdr-claude-resurrect" "$TMPDIR_TEST/installed/herdr-claude-resurrect"
SCRIPT="$TMPDIR_TEST/installed/herdr-claude-resurrect"
LABELS="$TMPDIR_TEST/labels.log"
TERM_JSON="$TMPDIR_TEST/t7.json"
trap 'rm -rf "$TMPDIR_TEST"' EXIT
mkdir -p "$BIN" "$TMPDIR_TEST/sessions"

cat > "$BIN/hc" <<EOF
#!/usr/bin/env bash
case "\$1" in
  label) shift; echo "\$*" >> "$LABELS" ;;
  get) [ -f "$TMPDIR_TEST/hc-get-fails" ] && { echo "core busy" >&2; exit 4; }; cat "$TERM_JSON" ;;
  *) exit 3 ;;
esac
EOF
chmod +x "$BIN/hc"
ln -s /bin/bash "$BIN/claude"

export PATH="$BIN:$PATH" HC_TERMINAL_ID=t7 CLAUDE_SESSIONS_DIR="$TMPDIR_TEST/sessions" XDG_STATE_HOME="$TMPDIR_TEST/state"
RLOG="$TMPDIR_TEST/state/qflow/logs/herdr-claude-resurrect-$(date '+%Y-%m-%d').log"
unset TMUX

SID=0b1c2d3e-0000-4000-8000-0123456789ab
fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

run_hook() {
  : > "$LABELS"
  printf '%s' "$1" | "$BIN/claude" -c "$SCRIPT hook; true" "${@:2}"
  cat "$LABELS"
}

check "start labels sid, plain claude" \
  "t7 claude.sid=$SID claude.model=" \
  "$(run_hook "{\"hook_event_name\":\"SessionStart\",\"session_id\":\"$SID\"}")"

check "start labels gateway model" \
  "t7 claude.sid=$SID claude.model=@cf/zai-org/glm-5.3[1m]" \
  "$(run_hook "{\"hook_event_name\":\"SessionStart\",\"session_id\":\"$SID\"}" x --model '@cf/zai-org/glm-5.3[1m]')"

check "user exit clears labels" "t7 claude.sid= claude.model=" \
  "$(run_hook '{"hook_event_name":"SessionEnd","reason":"prompt_input_exit"}')"

check "signal exit keeps labels" "" \
  "$(run_hook '{"hook_event_name":"SessionEnd","reason":"other"}')"

check "tmux pane ignored" "" \
  "$(TMUX=x run_hook "{\"hook_event_name\":\"SessionStart\",\"session_id\":\"$SID\"}")"

terminal() {
  printf '{"pid":%s,"argv":%s,"labels":{"claude.sid":"%s","claude.model":"%s"}}' "$1" "$2" "$3" "$4" > "$TERM_JSON"
}

resume() { : > "$LABELS"; "$SCRIPT" resume-cmd 100; }

terminal 100 '["/bin/zsh","-l"]' "$SID" ""
check "recovered shell resumes claude" "claude --resume $SID" "$(resume)"
check "resume clears labels first" "t7 claude.sid= claude.model=" "$(cat "$LABELS")"
check "resume is logged" "t7 shell=100: resume $SID model=" "$(tail -n1 "$RLOG" | cut -d' ' -f3-)"

terminal 100 '["/bin/zsh","-l"]' "$SID" "@cf/zai-org/glm-5.3[1m]"
check "gateway model resumes on qlaude" \
  "QLAUDE_MODEL=@cf/zai-org/glm-5.3\\[1m\\] qlaude --resume $SID" "$(resume)"

terminal 100 '["/bin/zsh","-l"]' "" ""
check "no label => nothing" "" "$(resume)"

terminal 999 '["/bin/zsh","-l"]' "$SID" ""
check "nested shell => nothing" "" "$(resume)"
check "nested shell is logged" 't7 shell=100: not a recovery shell: {"pid":999,"argv":["/bin/zsh","-l"]}' \
  "$(tail -n1 "$RLOG" | cut -d' ' -f3-)"

terminal 100 '["/bin/zsh","-l"]' "$SID" ""
touch "$TMPDIR_TEST/hc-get-fails"
check "hc get fails => nothing on stdout" "" "$(resume 2>/dev/null)"
check "hc get fails => hint on stderr" \
  "herdr-claude-resurrect: hc get t7 failed (rc=4), claude not resumed: core busy" "$(resume 2>&1 >/dev/null)"
check "hc get fails is logged" "t7 shell=100: hc get failed rc=4: core busy" \
  "$(tail -n1 "$RLOG" | cut -d' ' -f3-)"
rm "$TMPDIR_TEST/hc-get-fails"

terminal 100 '["/bin/zsh","-lic","\"$@\"; exec \"$0\" -li","/bin/zsh","claude"]' "$SID" ""
check "shell after claude crash in wrapper => nothing" "" "$(resume)"

terminal 100 '["/bin/zsh","-l"]' "$SID" ""
check "tmux inside herdr => nothing" "" "$(TMUX=x resume)"

sleep 30 &
live=$!
procstart="$(TZ=UTC LC_ALL=C ps -o lstart= -p "$live" | sed "s/ *$//")"
printf '{"pid":%s,"sessionId":"%s","procStart":"%s"}' "$live" "$SID" "$procstart" > "$TMPDIR_TEST/sessions/$live.json"
check "sid live elsewhere => nothing" "" "$(resume 2>/dev/null)"
check "sid live elsewhere => hint on stderr" \
  "herdr-claude-resurrect: claude $SID already runs elsewhere, not resumed here" "$(resume 2>&1 >/dev/null)"
printf '{"pid":%s,"sessionId":"%s","procStart":"Mon Jan  1 00:00:00 2001"}' "$live" "$SID" > "$TMPDIR_TEST/sessions/$live.json"
check "reused pid is not live" "claude --resume $SID" "$(resume)"
kill "$live" 2>/dev/null

export HOME="$TMPDIR_TEST/home"
SLEEP_REC="$HOME/.local/state/qflow/sleep/$SID.json"
WAITS="$HOME/.local/state/qflow/waits"
mkdir -p "${SLEEP_REC%/*}" "$WAITS"
dead=$(sh -c 'sh -c "exit 0" & echo $!')
REARM=$(printf %q '[resurrect] This session was down (reboot, Herdr core loss or a kill). Read the SessionStart note about waits that died, restart the ones you still need, then go on as before.')
since=$(( $(date +%s) - 60 ))
since_iso=$(jq -nr --argjson s "$since" '$s | todate')
for_left() { sed -E "s/'--for' '[0-9]+s'/--for N/" <<<"$1"; }

terminal 100 '["/bin/zsh","-l"]' "$SID" ""
printf '{"sid":"%s","name":"t-a","pid":%s,"procStart":"x","gh":"--pr 7 --until review","for":"100h0m0s","prompt":"go on","since":%s}' \
  "$SID" "$dead" "$since" > "$SLEEP_REC"
got="$(resume)"
check "dead sleeper sleeps again with gh since, time left, prompt" \
  "'qflow' 'sleep' '--sid' '$SID' '--name' 't-a' '--cmd' 'claude' '--gh' '--pr 7 --until review --since $since_iso' --for N '--prompt' 'go on'" \
  "$(for_left "$got")"
left=$(sed -nE "s/.*'--for' '([0-9]+)s'.*/\1/p" <<<"$got")
check "time left counts from since" 1 "$(( left > 359930 && left <= 359940 ))"
check "sleep again keeps the labels for the next loss" "t7 claude.sid= claude.model=
t7 claude.sid=$SID claude.model=" "$(cat "$LABELS")"
printf '{"sid":"%s","pid":%s,"procStart":"x","gh":"--until=pr-update --repo o/r","since":%s}' "$SID" "$dead" "$since" > "$SLEEP_REC"
check "repo mode gh gets no since" \
  "'qflow' 'sleep' '--sid' '$SID' '--name' '' '--cmd' 'claude' '--gh' '--until=pr-update --repo o/r'" "$(resume)"
check "sleep again is logged" "t7 shell=100: sleep again $SID model=" "$(tail -n1 "$RLOG" | cut -d' ' -f3-)"

terminal 100 '["/bin/zsh","-l"]' "$SID" "@cf/zai-org/glm-5.3[1m]"
printf '{"sid":"%s","pid":%s,"procStart":"x","gh":"--pr 7 --since 2026-01-01T00:00:00Z","since":%s}' "$SID" "$dead" "$since" > "$SLEEP_REC"
check "gateway sleeper keeps qlaude, gh keeps its own since" \
  "'qflow' 'sleep' '--sid' '$SID' '--name' '' '--cmd' 'QLAUDE_MODEL=@cf/zai-org/glm-5.3\\[1m\\] qlaude' '--gh' '--pr 7 --since 2026-01-01T00:00:00Z'" \
  "$(resume)"

terminal 100 '["/bin/zsh","-l"]' "$SID" ""
printf '{"sid":"%s","pid":%s,"procStart":"x","for":"1m0s","since":%s}' "$SID" "$dead" "$(( since - 600 ))" > "$SLEEP_REC"
check "sleeper timer ran out => resume with rearm prompt" "claude --resume $SID $REARM" "$(resume)"
check "rearm resume is logged" "t7 shell=100: resume $SID model= with rearm prompt" "$(tail -n1 "$RLOG" | cut -d' ' -f3-)"

sleep 30 &
live=$!
printf '{"sid":"%s","pid":%s,"procStart":"%s","for":"1m0s","since":%s}' "$SID" "$live" \
  "$(TZ=UTC LC_ALL=C ps -o lstart= -p "$live")" "$since" > "$SLEEP_REC"
check "live sleeper record => plain resume" "claude --resume $SID" "$(resume)"
kill "$live" 2>/dev/null
rm "$SLEEP_REC"

printf '{"sid":"%s","pid":%s,"procStart":"x","args":["--pr","7"]}' "$SID" "$dead" > "$WAITS/$SID-123.json"
check "dead gh-wait => resume with rearm prompt" "claude --resume $SID $REARM" "$(resume)"
printf '{"sid":"other","pid":%s,"procStart":"x","args":["--pr","7"]}' "$dead" > "$WAITS/$SID-123.json"
check "waits record of another sid => plain resume" "claude --resume $SID" "$(resume)"
rm "$WAITS/$SID-123.json"

ZDOT="$TMPDIR_TEST/zdot"
mkdir -p "$ZDOT"
cp "$REPO/herdr/shell/term-respawn.zsh" "$ZDOT/.zshrc"
cat > "$BIN/herdr-claude-resurrect" <<EOF
#!/usr/bin/env bash
q="$TMPDIR_TEST/state/term/respawn"
echo "mkdir -p \$q && echo 'echo RESPAWNED; exit' > \$q/t7"
EOF
chmod +x "$BIN/herdr-claude-resurrect"
first="$(printf 'echo TYPED\nexit\n' |
  env -i HOME="$HOME" PATH="$BIN:/usr/bin:/bin" ZDOTDIR="$ZDOT" XDG_STATE_HOME="$TMPDIR_TEST/state" \
    HC_TERMINAL_ID=t7 SHELL=/bin/zsh TERM=dumb zsh -i 2>/dev/null | grep -aoE 'RESPAWNED|TYPED' | head -n1)"
check "respawn queued by a resurrected claude runs at once" "RESPAWNED" "$first"

exit "$fail"
