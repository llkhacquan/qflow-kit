#!/usr/bin/env bash
# Run: bin/tests/pane-peek.test.sh
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/pane-peek"
TMPDIR_TEST="$(mktemp -d)"
SOCK="panepeek-test-$$"
TMUX_BIN="$(command -v tmux)"
T="$TMUX_BIN -L $SOCK -f /dev/null"

mkdir -p "$TMPDIR_TEST/shim" "$TMPDIR_TEST/sessions"
printf '#!/usr/bin/env bash\nexec %s -L %s -f /dev/null "$@"\n' "$TMUX_BIN" "$SOCK" \
  > "$TMPDIR_TEST/shim/tmux"
chmod +x "$TMPDIR_TEST/shim/tmux"
export PATH="$TMPDIR_TEST/shim:$PATH"
export PANE_PEEK_SESSIONS_DIR="$TMPDIR_TEST/sessions"
export PANE_PEEK_PROJECTS_DIR="$TMPDIR_TEST/projects"
export PANE_PEEK_FEED_DIR="$TMPDIR_TEST/feed"
mkdir -p "$PANE_PEEK_FEED_DIR"
cat > "$TMPDIR_TEST/shim/hc" <<'SH'
#!/usr/bin/env bash
[ "$2" = t8 ] && { echo "hc: socket down" >&2; exit 1; }
case "$2" in t5|t3h) ;; *) exit 3 ;; esac
case "$1" in
  get) echo '{}' ;;
  read) echo "MARK-HERDR $*" ;;
esac
SH
chmod +x "$TMPDIR_TEST/shim/hc"

cleanup() { $T kill-server 2>/dev/null; rm -rf "$TMPDIR_TEST"; }
trap cleanup EXIT

$T new-session -d -s test -n alpha -x 100 -y 30 "echo MARK-ALPHA; sleep 600"
$T new-window -t test -n beta "echo MARK-BETA; sleep 600"
$T new-window -t test -n "my win" "echo MARK-SPACE; sleep 600"
sleep 0.5

PA="$($T display -p -t test:alpha '#{pane_id}')"
PB="$($T display -p -t test:beta '#{pane_id}')"

session_file() { # pid sessionId pane
  printf '{"sessionId":"%s","tmux":"test:@0.%s"}\n' "$2" "$3" > "$TMPDIR_TEST/sessions/$1.json"
}
session_file 111 aaaa1111-0000 "$PA"
session_file 222 aaaa2222-0000 "$PB"
session_file 333 bbbb3333-0000 "$PB"

printf '{"sessionId":"dddd4444-0000","name":"desk-one"}\n' > "$TMPDIR_TEST/sessions/444.json"
mkdir -p "$TMPDIR_TEST/projects/-some-cwd"
cat > "$TMPDIR_TEST/projects/-some-cwd/dddd4444-0000.jsonl" <<'JSONL'
{"type":"queue-operation"}
{"type":"user","message":{"role":"user","content":"hello desk\nline two"}}
not json
{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"reply TEXT-ONE"},{"type":"tool_use","name":"Bash","input":{"command":"ls /tmp"}}]}}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":"first line\nsecond line"}]}}
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","content":[{"type":"text","text":"array RESULT"}]}]}}
JSONL
$T new-window -t test -n gamma "sleep 600"
sleep 0.3
PG="$($T display -p -t test:gamma '#{pane_id}')"
session_file 555 eeee5555-0000 "$PG"
cp "$TMPDIR_TEST/projects/-some-cwd/dddd4444-0000.jsonl" "$TMPDIR_TEST/projects/-some-cwd/eeee5555-0000.jsonl"

printf '{"sessionId":"ffff6666-0000","name":"herdr-one"}\n' > "$TMPDIR_TEST/sessions/666.json"
printf '{"sessionId":"ffff6666-0000","hcTerminal":"t5"}\n' > "$PANE_PEEK_FEED_DIR/ffff6666-0000.json"
printf '{"sessionId":"9999dead-0000","hcTerminal":"t5"}\n' > "$PANE_PEEK_FEED_DIR/9999dead-0000.json"
cp "$TMPDIR_TEST/projects/-some-cwd/dddd4444-0000.jsonl" "$TMPDIR_TEST/projects/-some-cwd/ffff6666-0000.jsonl"

fail=0
check() { # name expected-substring rc-expected cmd...
  local name="$1" want="$2" rc_want="$3"; shift 3
  local out rc
  out="$("$@" 2>&1)"; rc=$?
  if [ "$rc" -eq "$rc_want" ] && [[ "$out" == *"$want"* ]]; then
    echo "ok   $name"
  else
    echo "FAIL $name (rc=$rc want $rc_want, want '$want')"; echo "$out" | head -5; fail=1
  fi
}

check "pane id"            "MARK-ALPHA" 0 "$SCRIPT" "$PA"
check "pid"                "MARK-BETA"  0 "$SCRIPT" 222
check "session id prefix"  "MARK-BETA"  0 "$SCRIPT" bbbb
check "full session id"    "MARK-ALPHA" 0 "$SCRIPT" aaaa1111-0000
check "window name"        "MARK-BETA"  0 "$SCRIPT" beta
check "session:window"     "MARK-ALPHA" 0 "$SCRIPT" test:alpha
check "resolved pane on stderr" "pane-peek: $PA" 0 "$SCRIPT" "$PA"
check "window name with space" "MARK-SPACE" 0 "$SCRIPT" "my win"
check "session:window with space" "MARK-SPACE" 0 "$SCRIPT" "test:my win"
check "partial spaced name no match" "no match" 2 "$SCRIPT" win
check "ambiguous prefix"   "ambiguous"  2 "$SCRIPT" aaaa
check "missing target"     "no match"   2 "$SCRIPT" nothing-here
check "dead pane"          "not found"  2 "$SCRIPT" %9999
check "no target"          "usage"      2 "$SCRIPT"
check "bad -n"             "usage"      2 "$SCRIPT" "$PA" -n x
check "scrollback flag"    "MARK-ALPHA" 0 "$SCRIPT" "$PA" -n 5

check "desktop by pid"        "user: hello desk | line two" 0 "$SCRIPT" 444
check "desktop by name"       "assistant: reply TEXT-ONE" 0 "$SCRIPT" desk-one
check "desktop by session id" "tool Bash: {\"command\":\"ls /tmp\"}" 0 "$SCRIPT" dddd
check "tool result first line" "result: first line" 0 "$SCRIPT" desk-one
check "tool result array"     "result: array RESULT"   0 "$SCRIPT" desk-one
check "thinking skipped"      "reply TEXT-ONE"         0 "$SCRIPT" desk-one
check "-n limits entries"     "result: array RESULT"   0 "$SCRIPT" desk-one -n 1
out="$("$SCRIPT" desk-one -n 1 2>/dev/null)"
[ "$(printf '%s\n' "$out" | wc -l | tr -d ' ')" -eq 1 ] && echo "ok   -n 1 prints one entry" || { echo "FAIL -n 1 prints one entry"; fail=1; }
check "png on desktop session" "desktop-drive"         3 "$SCRIPT" desk-one --png
check "--transcript on pane session" "user: hello desk | line two" 0 "$SCRIPT" 555 --transcript

check "herdr terminal id"        "MARK-HERDR read t5"            0 "$SCRIPT" t5
check "herdr scrollback"         "MARK-HERDR read t5 --lines 3"  0 "$SCRIPT" t5 -n 3
check "herdr session by name"    "MARK-HERDR read t5"            0 "$SCRIPT" herdr-one
check "herdr session by pid"     "pane-peek: t5"                 0 "$SCRIPT" 666
check "herdr dead terminal"      "not found in herdr"            2 "$SCRIPT" t6
check "herdr hc failure is not 'not found'" "hc get t8 failed (rc 1): hc: socket down" 2 "$SCRIPT" t8
check "herdr id past hex"      "MARK-HERDR read t3h"           0 "$SCRIPT" t3h
check "vowel is not a herdr id" "no match for 'tab'"     2 "$SCRIPT" tab
mkdir -p "$TMPDIR_TEST/notmux"
printf '#!/bin/sh\nexit 1\n' > "$TMPDIR_TEST/notmux/tmux"; chmod +x "$TMPDIR_TEST/notmux/tmux"
check "herdr session by name, no tmux server" "MARK-HERDR read t5" 0 env PATH="$TMPDIR_TEST/notmux:$PATH" "$SCRIPT" herdr-one
check "herdr png"                "herdr terminal"                3 "$SCRIPT" t5 --png
printf '{"sessionId":"tdd00000-0000","name":"t3d"}\n' > "$TMPDIR_TEST/sessions/777.json"
printf '{"sessionId":"abab7777-0000","hcTerminal":"t5"}\n' > "$PANE_PEEK_FEED_DIR/abab7777-0000.json"
cp "$TMPDIR_TEST/projects/-some-cwd/dddd4444-0000.jsonl" "$TMPDIR_TEST/projects/-some-cwd/tdd00000-0000.jsonl"
check "id-shaped session name beats terminal id" "assistant: reply TEXT-ONE" 0 "$SCRIPT" t3d
printf '{"sessionId":"abab7777-0000"}\n' > "$TMPDIR_TEST/sessions/888.json"
check "herdr --transcript by session keeps its sid" "transcript $TMPDIR_TEST/projects/-some-cwd/ffff6666-0000.jsonl" 0 "$SCRIPT" herdr-one --transcript
check "herdr --transcript ambiguous terminal" "several live sessions" 2 "$SCRIPT" t5 --transcript
rm "$TMPDIR_TEST/sessions/888.json"
check "herdr --transcript skips dead feed" "assistant: reply TEXT-ONE" 0 "$SCRIPT" t5 --transcript

exit "$fail"
