#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

WT="$(cd "$(dirname "$0")/.." && pwd)/wt"
TMPDIR_TEST="$(mktemp -d)"
trap 'rm -rf "$TMPDIR_TEST"' EXIT

sed -n '1,/^# --- main ---$/p' "$WT" | grep -v '^source .*lib/log\.sh' \
  > "$TMPDIR_TEST/wt-funcs.sh"
echo 'log() { :; }' >> "$TMPDIR_TEST/wt-funcs.sh"
# shellcheck disable=SC1090
source "$TMPDIR_TEST/wt-funcs.sh"
set +e

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

check "known session gives an env prefix" "QBOARD_FROM=ad63926a-92dd " "$(qboard_from ad63926a-92dd)"
check "unknown session gives nothing" "" "$(qboard_from "")"
check "the prefix reaches the command through a shell" "x y" \
  "$(bash -c "$(qboard_from 'x y')printenv QBOARD_FROM")"

exit $fail
