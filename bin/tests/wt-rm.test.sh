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

REPO=""
new_repo() {
  REPO="$TMPDIR_TEST/repo-$1"
  git init -q -b master "$REPO"
  git -C "$REPO" commit -q --allow-empty -m init
}
add_worktree() {
  git -C "$REPO" worktree add -q -b "t/$1" "$REPO/worktree/$1"
}
commit_in() {
  git -C "$REPO/worktree/$1" commit -q --allow-empty -m work
}
wt_rm() {
  local cwd="$1"; shift
  (
    cd "$cwd" || exit 9
    # shellcheck disable=SC1091
    source "$TMPDIR_TEST/wt-funcs.sh"
    cmd_rm "$@"
  ) </dev/null 2>&1
}
has_worktree() { [ -d "$REPO/worktree/$1" ] && echo yes || echo no; }
has_branch() { git -C "$REPO" rev-parse --verify --quiet "refs/heads/t/$1" >/dev/null && echo yes || echo no; }

new_repo merged
add_worktree a
commit_in a
git -C "$REPO" merge -q --ff-only t/a
out=$(wt_rm "$REPO" -y a); rc=$?
check "-y merged: exits 0" 0 $rc
check "-y merged: worktree removed" no "$(has_worktree a)"
check "-y merged: branch deleted" no "$(has_branch a)"
check "-y merged: names the ref" 1 "$(grep -c 'merged into master' <<<"$out")"

new_repo unmerged
add_worktree a
commit_in a
out=$(wt_rm "$REPO" -y a); rc=$?
check "-y unmerged: exits 0" 0 $rc
check "-y unmerged: worktree removed" no "$(has_worktree a)"
check "-y unmerged: branch kept" yes "$(has_branch a)"

new_repo remote-merged
add_worktree a
commit_in a
git -C "$REPO" update-ref refs/remotes/origin/master "$(git -C "$REPO" rev-parse t/a)"
wt_rm "$REPO" -y a >/dev/null
check "-y merged on origin/master only: branch deleted" no "$(has_branch a)"

new_repo trailing-flag
add_worktree a
commit_in a
git -C "$REPO" merge -q --ff-only t/a
wt_rm "$REPO" a -y >/dev/null; rc=$?
check "name before -y: exits 0" 0 $rc
check "name before -y: branch deleted" no "$(has_branch a)"

new_repo other-default
add_worktree a
commit_in a
git -C "$REPO" branch -q develop master
git -C "$REPO" update-ref refs/remotes/origin/develop "$(git -C "$REPO" rev-parse develop)"
git -C "$REPO" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/develop
git -C "$REPO" merge -q --ff-only t/a
wt_rm "$REPO" -y a >/dev/null
check "-y merged into master but default is develop: branch kept" yes "$(has_branch a)"

new_repo same-name-tag
add_worktree a
commit_in a
git -C "$REPO" tag t/a master
wt_rm "$REPO" -y a >/dev/null 2>&1
check "-y unmerged with a same-name tag on master: branch kept" yes "$(has_branch a)"

new_repo dirty
add_worktree a
: > "$REPO/worktree/a/untracked.txt"
out=$(wt_rm "$REPO" -y a); rc=$?
check "-y dirty: exits non-zero" 1 $rc
check "-y dirty: worktree kept" yes "$(has_worktree a)"
check "-y dirty: branch kept" yes "$(has_branch a)"
check "-y dirty: lists the file" 1 "$(grep -c 'untracked.txt' <<<"$out")"

new_repo scratch-notes
add_worktree a
for f in TASK HANDOFF RULES FOLLOW-STATUS; do : > "$REPO/worktree/a/$f.md"; done
out=$(wt_rm "$REPO" -y a); rc=$?
check "-y untracked session notes only: exits 0" 0 $rc
check "-y untracked session notes only: worktree removed" no "$(has_worktree a)"

new_repo forced
add_worktree a
commit_in a
: > "$REPO/worktree/a/untracked.txt"
wt_rm "$REPO" -y -f a >/dev/null; rc=$?
check "-y -f dirty unmerged: exits 0" 0 $rc
check "-y -f dirty unmerged: worktree removed" no "$(has_worktree a)"
check "-y -f dirty unmerged: branch deleted" no "$(has_branch a)"

new_repo cwd
add_worktree a
out=$(wt_rm "$REPO/worktree/a" -y); rc=$?
check "-y no name, no tty: exits 0" 0 $rc
check "-y no name: worktree removed" no "$(has_worktree a)"
check "-y no name: branch deleted" no "$(has_branch a)"

new_repo outside
add_worktree a
wt_rm "$REPO" -y >/dev/null; rc=$?
check "-y no name from main repo: exits non-zero" 1 $rc
check "-y no name from main repo: worktree kept" yes "$(has_worktree a)"

new_repo plain
add_worktree a
wt_rm "$REPO" a >/dev/null; rc=$?
check "plain rm merged: exits 0" 0 $rc
check "plain rm merged: worktree removed" no "$(has_worktree a)"
check "plain rm merged: branch kept" yes "$(has_branch a)"

new_repo plain-force
add_worktree a
commit_in a
wt_rm "$REPO" -f a >/dev/null
check "-f unmerged: branch deleted" no "$(has_branch a)"

new_repo badname
add_worktree a
wt_rm "$REPO" -y '../a' >/dev/null; rc=$?
check "-y traversing name: exits non-zero" 1 $rc
check "-y traversing name: worktree kept" yes "$(has_worktree a)"

exit $fail
