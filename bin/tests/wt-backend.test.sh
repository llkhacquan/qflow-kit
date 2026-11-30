#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

WT="$(cd "$(dirname "$0")/.." && pwd)/wt"
TMPDIR_TEST="$(mktemp -d)"
pids=()
trap 'kill "${pids[@]}" 2>/dev/null; rm -rf "$TMPDIR_TEST"' EXIT

sed -n '1,/^# --- main ---$/p' "$WT" | grep -v '^source .*lib/log\.sh' \
  > "$TMPDIR_TEST/wt-funcs.sh"
echo 'log() { :; }' >> "$TMPDIR_TEST/wt-funcs.sh"
# shellcheck disable=SC1090
source "$TMPDIR_TEST/wt-funcs.sh"
set +e
mkdir -p "$TMPDIR_TEST/bin" && printf '#!/bin/sh\n' > "$TMPDIR_TEST/bin/qlaude" && chmod +x "$TMPDIR_TEST/bin/qlaude"
WITH_QLAUDE="$TMPDIR_TEST/bin:$PATH"
NO_QLAUDE="$(dirname "$(command -v bash)"):/usr/bin:/bin"
PATH="$WITH_QLAUDE"

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

spawn() {
  bash -c 'sleep 30; :' claude "$@" &
  pids+=("$!")
  sleep 0.2
}

spawn --model @cf/zai-org/glm-5.3 --resume abc
check "gateway model" "QLAUDE_MODEL=@cf/zai-org/glm-5.3 qlaude" "$(backend_cmd_of_pid "${pids[-1]}")"

spawn --model=@cf/moonshotai/kimi-k2.6
check "gateway model, = form" "QLAUDE_MODEL=@cf/moonshotai/kimi-k2.6 qlaude" "$(backend_cmd_of_pid "${pids[-1]}")"

spawn --model opus
check "claude model" "claude" "$(backend_cmd_of_pid "${pids[-1]}")"

spawn --resume abc
check "no model" "claude" "$(backend_cmd_of_pid "${pids[-1]}")"

spawn --model
check "model flag without value" "claude" "$(backend_cmd_of_pid "${pids[-1]}")"

check "empty pid" "claude" "$(backend_cmd_of_pid "")"
check "dead pid" "claude" "$(backend_cmd_of_pid 999999)"

check "-b qlaude" "qlaude" "$(backend_cmd_of_flag qlaude)"
check "-b claude" "claude" "$(backend_cmd_of_flag claude)"
out=$( (backend_cmd_of_flag gpt) 2>&1); rc=$?
check "-b bad value rejected" "1" "$rc"
check "-b bad value message" "Error: -b takes claude or qlaude, got: gpt" "$out"

check "-m claude model" "claude --model sonnet" "$(with_model sonnet)"
check "-m gateway model" "QLAUDE_MODEL=@cf/zai-org/glm-5.3-flash qlaude" "$(with_model @cf/zai-org/glm-5.3-flash)"
check "-m quotes the 1m suffix" 'claude --model claude-opus-5-5\[1m\]' "$(with_model 'claude-opus-5-5[1m]')"

check "switch from claude" "qlaude" "$(other_backend claude)"
check "switch from qlaude" "claude" "$(other_backend qlaude)"
check "switch from pinned qlaude" "claude" "$(other_backend "QLAUDE_MODEL=@cf/zai-org/glm-5.3 qlaude")"

PATH="$NO_QLAUDE"
for c in "backend_cmd_of_flag qlaude" "with_model @cf/zai-org/glm-5.3" "other_backend claude"; do
  out=$( ($c) 2>&1); rc=$?
  check "no qlaude on PATH: $c refused" "1 qlaude not found" "$rc $(grep -o 'qlaude not found' <<<"$out")"
done
check "no qlaude on PATH: claude still works" "claude" "$(backend_cmd_of_flag claude)"
check "no qlaude on PATH: switch back to claude" "claude" "$(other_backend qlaude)"
PATH="$WITH_QLAUDE"

exit $fail
