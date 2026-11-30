#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

SRC="$(cd "$(dirname "$0")/../.." && pwd)"
ROOT="$(cd "$(mktemp -d)" && pwd -P)/with space"
mkdir -p "$ROOT"
trap 'rm -rf "$(dirname "$ROOT")"' EXIT
fail=0

check() { # name want got
  if [[ "$3" == "$2" ]]; then echo "ok   $1"; else echo "FAIL $1: want [$2] got [$3]"; fail=1; fi
}

copy_kit() { # dest
  mkdir -p "$1"
  mkdir -p "$1/claude"; cp -R "$SRC/claude/skills" "$SRC/claude/hooks" "$1/claude/"; mkdir -p "$1/tmux"; cp "$SRC/tmux/tmux-place-window" "$1/tmux/"; cp -R "$SRC/bin" "$1/"
}

run() { # kit-dir home
  "$1/bin/install-links" "$2/skills" "$2/hooks" "$2/bin" wt pane-peek tmux/tmux-place-window 2>&1
}

links_in() { # home
  find "$1/skills" "$1/hooks" "$1/bin" -type l 2>/dev/null | wc -l | tr -d ' '
}

want_links=$(( $(ls -d "$SRC"/claude/skills/*/ | wc -l) + $(ls "$SRC"/claude/hooks | wc -l) + 3 ))

repo="$ROOT/repo"
copy_kit "$repo/kit"
git -C "$repo" init -q
git -C "$repo" -c user.name=t -c user.email=t@t add -A
git -C "$repo" -c user.name=t -c user.email=t@t commit -qm init
run "$repo/kit" "$ROOT/h1" >/dev/null
check "main checkout, kit as a subdir: links made" "$want_links" "$(links_in "$ROOT/h1")"
check "skill link target" "$repo/kit/claude/skills/wt" "$(readlink "$ROOT/h1/skills/wt")"
check "hook link target" "$repo/kit/claude/hooks/follower-ask-record.cjs" "$(readlink "$ROOT/h1/hooks/follower-ask-record.cjs")"
check "repo-relative script link target" "$repo/kit/tmux/tmux-place-window" "$(readlink "$ROOT/h1/bin/tmux-place-window")"

git -C "$repo" worktree add -q --detach "$ROOT/wt1"
out="$(run "$ROOT/wt1/kit" "$ROOT/h2")"
check "linked worktree: no links" "0" "$(links_in "$ROOT/h2")"
check "linked worktree: says skipped" "1" "$(grep -c 'skipped' <<<"$out")"

out="$(FORCE=1 run "$ROOT/wt1/kit" "$ROOT/h5")"
check "linked worktree, FORCE=1: links made" "$want_links" "$(links_in "$ROOT/h5")"

copy_kit "$ROOT/plain/kit"
out="$(run "$ROOT/plain/kit" "$ROOT/h3")"
check "no git: links made" "$want_links" "$(links_in "$ROOT/h3")"
check "no git: quiet" "" "$out"

mkdir -p "$ROOT/h4/bin" "$ROOT/h4/skills/lead"
echo mine > "$ROOT/h4/bin/wt"
run "$ROOT/plain/kit" "$ROOT/h4" >/dev/null
check "own file kept" "mine" "$(cat "$ROOT/h4/bin/wt")"
check "own skill dir kept" "0" "$(find "$ROOT/h4/skills/lead" -mindepth 1 | wc -l | tr -d ' ')"

run "$ROOT/plain/kit" "$ROOT/h3" >/dev/null
check "rerun converges" "$want_links" "$(links_in "$ROOT/h3")"

exit "$fail"
