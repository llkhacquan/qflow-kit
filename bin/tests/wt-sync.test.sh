#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

WT="$(cd "$(dirname "$0")/.." && pwd)/wt"
TMPDIR_TEST="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMPDIR_TEST"' EXIT

sed -n '1,/^# --- main ---$/p' "$WT" | grep -v '^source .*lib/log\.sh' \
  > "$TMPDIR_TEST/wt-funcs.sh"
echo 'log() { :; }' >> "$TMPDIR_TEST/wt-funcs.sh"

export HOME="$TMPDIR_TEST/home"
mkdir -p "$HOME"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
unset TMUX TMUX_PANE

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

run() {
  (
    # shellcheck disable=SC1091
    source "$TMPDIR_TEST/wt-funcs.sh"
    "$@"
  ) </dev/null 2>&1
}

REPO="$TMPDIR_TEST/repo"
WTP="$REPO/worktree/a"
git init -q -b master "$REPO"
printf 'plans\nworktree/\n' > "$REPO/.gitignore"
git -C "$REPO" add .gitignore
git -C "$REPO" commit -q -m init
mkdir -p "$REPO/plans/x"
echo main > "$REPO/plans/x/main.md"
printf '# comment\n\nplans\nnone-*\n' > "$REPO/.wt-sync"
git -C "$REPO" worktree add -q -b t/a "$WTP"

run sync_wt_paths "$REPO" "$WTP" >/dev/null
check "dir entry: link created" yes "$([ -L "$WTP/plans" ] && echo yes || echo no)"
check "dir entry: link points at main" "$REPO/plans" "$(readlink "$WTP/plans")"
check "dir entry: main content visible" main "$(cat "$WTP/plans/x/main.md")"
check "unmatched glob: nothing created" no "$([ -e "$WTP/none-1" ] && echo yes || echo no)"
check "link is not reported as untracked" "" "$(git -C "$WTP" status --porcelain)"

echo wt > "$WTP/plans/x/wt.md"
check "write through link lands in main" wt "$(cat "$REPO/plans/x/wt.md")"

run sync_wt_paths "$REPO" "$WTP" >/dev/null
check "rerun: no link nested inside main plans/" no "$([ -e "$REPO/plans/plans" ] && echo yes || echo no)"

git -C "$REPO" worktree add -q -b t/b "$REPO/worktree/b2"
mkdir "$REPO/worktree/b2/plans"
run sync_wt_paths "$REPO" "$REPO/worktree/b2" >/dev/null
check "real dir in worktree: skipped, not nested" no "$([ -e "$REPO/worktree/b2/plans/plans" ] && echo yes || echo no)"
check "real dir in worktree: still a real dir" no "$([ -L "$REPO/worktree/b2/plans" ] && echo yes || echo no)"
rmdir "$REPO/worktree/b2/plans"

wt_rm() { (cd "$REPO" && source "$TMPDIR_TEST/wt-funcs.sh" && cmd_rm "$@") </dev/null 2>&1; }

git -C "$WTP" commit -q --allow-empty -m work
git -C "$REPO" merge -q --ff-only t/a
wt_rm -y a >/dev/null; rc=$?
check "wt rm -y with link: exits 0" 0 $rc
check "wt rm -y with link: worktree removed" no "$([ -d "$WTP" ] && echo yes || echo no)"
check "wt rm -y: main plans/ dir kept" yes "$([ -d "$REPO/plans/x" ] && echo yes || echo no)"
check "wt rm -y: main files kept" "main wt" "$(cat "$REPO/plans/x/main.md" "$REPO/plans/x/wt.md" | tr '\n' ' ' | sed 's/ $//')"

git -C "$REPO" worktree add -q -b t/c "$REPO/worktree/c"
run sync_wt_paths "$REPO" "$REPO/worktree/c" >/dev/null
echo c > "$REPO/worktree/c/plans/x/c.md"
wt_rm -y -f c >/dev/null; rc=$?
check "wt rm -y -f with link: exits 0" 0 $rc
check "wt rm -y -f: worktree removed" no "$([ -d "$REPO/worktree/c" ] && echo yes || echo no)"
check "wt rm -y -f: main dir and file kept" c "$(cat "$REPO/plans/x/c.md" 2>/dev/null)"

exit $fail
