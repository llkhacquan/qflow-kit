#!/usr/bin/env bash
set -uo pipefail

WT="$(cd "$(dirname "$0")/.." && pwd)/wt"
TMPDIR_TEST="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMPDIR_TEST"' EXIT

sed -n '1,/^# --- main ---$/p' "$WT" | grep -v '^source .*lib/log\.sh' \
  > "$TMPDIR_TEST/wt-funcs.sh"
echo 'log() { :; }' >> "$TMPDIR_TEST/wt-funcs.sh"
# shellcheck disable=SC1091
source "$TMPDIR_TEST/wt-funcs.sh"

export HOME="$TMPDIR_TEST/home"
mkdir -p "$HOME"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export GIT_CONFIG_GLOBAL=/dev/null

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

repo() {
  local r="$TMPDIR_TEST/$1"
  git init -q -b master "$r"
  git -C "$r" commit -q --allow-empty -m init
  echo "$r"
}

excludes() {
  grep -c '^worktree/$' "$(git -C "$1" rev-parse --path-format=absolute --git-path info/exclude)" 2>/dev/null
}

r=$(repo plain)
ensure_worktree_ignored "$r"
ensure_worktree_ignored "$r"
check "adds worktree/ once, idempotent" "1" "$(excludes "$r")"
mkdir -p "$r/worktree/a" && touch "$r/worktree/a/f"
check "worktree/ no longer shows in status" "" "$(git -C "$r" status --porcelain)"

r=$(repo ignored)
echo 'worktree/' > "$r/.gitignore"
ensure_worktree_ignored "$r"
check "repo already ignores it: exclude untouched" "0" "$(excludes "$r")"

r=$(repo linked)
git -C "$r" worktree add -q -b t/x "$r/worktree/x"
ensure_worktree_ignored "$r"
check "exclude of the main checkout is used" "1" "$(excludes "$r")"

exit $fail
