#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT
fail=0

check() { # name want got
  if [[ "$3" == "$2" ]]; then echo "ok   $1"; else echo "FAIL $1: want [$2] got [$3]"; fail=1; fi
}

main="$TMP/main"
git init -q "$main"
git -C "$main" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
git -C "$main" worktree add -q "$TMP/wt" -b wtbranch

out="$("$SRC/require-main-checkout" "$TMP/wt" 2>&1)"; rc=$?
check "worktree refused" 1 "$rc"
check "worktree message" "refusing to install from a worktree ($TMP/wt); run from the main checkout, or FORCE=1" "$out"
FORCE=1 "$SRC/require-main-checkout" "$TMP/wt"; check "worktree FORCE=1" 0 "$?"
"$SRC/require-main-checkout" "$main"; check "main checkout" 0 "$?"
"$SRC/require-main-checkout" "$TMP"; check "not a repo" 0 "$?"

exit $fail
