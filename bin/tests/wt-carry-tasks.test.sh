#!/usr/bin/env bash
# Exercises wt's carry_tasks against a fake HOME. Run: bin/tests/wt-carry-tasks.test.sh
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

WT="$(cd "$(dirname "$0")/.." && pwd)/wt"
TMPDIR_TEST="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_TEST"' EXIT

# Source the function block only; the dispatcher at the bottom would exit.
# lib/log.sh resolves off $0, which is this test, so drop it and stub log().
sed -n '1,/^# --- main ---$/p' "$WT" | grep -v '^source .*lib/log\.sh' \
  > "$TMPDIR_TEST/wt-funcs.sh"
echo 'log() { :; }' >> "$TMPDIR_TEST/wt-funcs.sh"
# wt sets -e; the assertions below read failing return codes on purpose
# shellcheck disable=SC1090
source "$TMPDIR_TEST/wt-funcs.sh"
set +e

export HOME="$TMPDIR_TEST/home"
fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

# --- happy path: json copied into the given new id, .lock left behind
mkdir -p "$HOME/.claude/tasks/old-session"
printf '{"id":"1","subject":"a","status":"pending"}\n' > "$HOME/.claude/tasks/old-session/1.json"
printf '{"id":"2","subject":"b","status":"completed"}\n' > "$HOME/.claude/tasks/old-session/2.json"
: > "$HOME/.claude/tasks/old-session/.lock"

out=$(carry_tasks old-session new-session)
check "returns 0 with tasks present" 0 $?
check "echoes nothing" "" "$out"
check "copies both task files into the new id" "1.json 2.json" \
  "$(cd "$HOME/.claude/tasks/new-session" && ls | paste -sd' ' -)"
check "task body survives" '{"id":"1","subject":"a","status":"pending"}' \
  "$(cat "$HOME/.claude/tasks/new-session/1.json")"
check "source dir untouched" "1.json 2.json" \
  "$(cd "$HOME/.claude/tasks/old-session" && ls | paste -sd' ' -)"

# --- empty task dir: nothing to carry
mkdir -p "$HOME/.claude/tasks/empty-session"
out=$(carry_tasks empty-session new-empty); rc=$?
check "empty task dir returns 1" 1 $rc
check "empty task dir echoes nothing" "" "$out"

# --- no task dir at all
carry_tasks no-tasks-session new-none >/dev/null
check "missing task dir returns 1" 1 $?

# --- no session dir created for a failed carry
check "no stray dirs" "new-session old-session" \
  "$(cd "$HOME/.claude/tasks" && for d in *; do
      [ -e "$d" ] && [ "$d" != empty-session ] && printf '%s\n' "$d"
    done | paste -sd' ' -)"

exit $fail
