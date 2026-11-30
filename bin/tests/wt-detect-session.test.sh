#!/usr/bin/env bash
# Run: bin/tests/wt-detect-session.test.sh
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/wt"
TMPDIR_TEST="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_TEST"' EXIT
fail=0

mkdir -p "$TMPDIR_TEST/shim" "$TMPDIR_TEST/home/.claude/sessions"
printf '#!/usr/bin/env bash\nprintf "%%%%1\\n%%%%2\\n"\n' > "$TMPDIR_TEST/shim/tmux"
chmod +x "$TMPDIR_TEST/shim/tmux"
export PATH="$TMPDIR_TEST/shim:$PATH" HOME="$TMPDIR_TEST/home" TMUX=fake

sleep 600 & live_a=$!
sleep 600 & live_b=$!
sleep 600 & live_c=$!
dead=$(bash -c 'echo $$')
trap 'kill $live_a $live_b $live_c 2>/dev/null; rm -rf "$TMPDIR_TEST"' EXIT

entry() {
  printf '{"pid":%s,"sessionId":"%s","cwd":"/c/%s","tmux":"s:@1.%s","startedAt":%s}\n' \
    "$1" "$2" "$2" "$3" "$4" > "$HOME/.claude/sessions/$1.json"
}

# shellcheck disable=SC1090
source <(sed -n '/^detect_window_session()/,/^}/p' "$SCRIPT")

check() {
  local got; got=$(TMUX_PANE="$2" detect_window_session) || got="rc=1"
  if [[ "$got" == "$3" ]]; then echo "PASS $1"; else echo "FAIL $1: got '$got', want '$3'"; fail=1; fi
}

entry "$live_a" own %1 1
entry "$live_b" split %2 5
entry "$dead" dead %1 9
entry "$live_c" other-window %7 20
check "own pane beats newer split pane, dead pid skipped" %1 $'own\t/c/own'
check "no own entry => window's newest live" %3 $'split\t/c/split'

rm "$HOME/.claude/sessions/$live_a.json" "$HOME/.claude/sessions/$live_b.json"
check "only dead entries => rc 1" %1 "rc=1"

exit $fail
