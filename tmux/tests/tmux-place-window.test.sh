#!/usr/bin/env bash
# Exercises tmux-place-window against a throwaway tmux server and real git
# worktrees. Run: tmux/tests/tmux-place-window.test.sh
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/../../bin/tests/lib/tmux-isolated" bash "$0" "$@"

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/tmux-place-window"
TMPDIR_TEST="$(mktemp -d)"
BASE="$TMPDIR_TEST/fixture"
SOCK="placewin-test-$$"
TMUX_BIN="$(command -v tmux)"
# -f /dev/null: no ~/.tmux.conf, so the live after-new-window hook cannot fire
# during fixture setup and race the assertions.
T="$TMUX_BIN -L $SOCK -f /dev/null"

# The script under test calls bare `tmux`; the shim pins it to the test socket
# so a stray window id can never touch the real server.
mkdir -p "$TMPDIR_TEST/shim"
printf '#!/usr/bin/env bash\nexec %s -L %s -f /dev/null "$@"\n' "$TMUX_BIN" "$SOCK" \
  > "$TMPDIR_TEST/shim/tmux"
chmod +x "$TMPDIR_TEST/shim/tmux"
export PATH="$TMPDIR_TEST/shim:$PATH"

cleanup() { $T kill-server 2>/dev/null; rm -rf "$TMPDIR_TEST"; }
trap cleanup EXIT

mkdir -p "$BASE/plain"
git init -q "$BASE/repo"
git -C "$BASE/repo" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$BASE/repo" worktree add -q --detach "$BASE/repo/worktree/a" HEAD
git -C "$BASE/repo" worktree add -q --detach "$BASE/repo/worktree/b" HEAD
git init -q "$BASE/repo2"
git -C "$BASE/repo2" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$BASE/repo2" worktree add -q --detach "$BASE/repo2/worktree/c" HEAD

fail=0
layout() { $T list-windows -t test -F '#{window_name}' | paste -sd, -; }
last_win() { $T list-windows -t test -F '#{window_id}' | tail -1; }

# Build a session with the given window paths (first path = window 0).
build() {
  $T kill-session -t test 2>/dev/null
  local first="$1"; shift
  $T new-session -d -s test -n "$(basename "$first")" -c "$BASE/$first"
  for p in "$@"; do $T new-window -t test -n "$(basename "$p")" -c "$BASE/$p"; done
}

check() {
  local name="$1" want="$2" got="$3"
  if [ "$want" = "$got" ]; then
    echo "ok   $name: $got"
  else
    echo "FAIL $name: want $want got $got"; fail=1
  fi
}

# 1. new main window appended after a block of linked worktrees -> jumps to head
build plain repo/worktree/a repo/worktree/b repo
$SCRIPT "$(last_win)"
check "main to head of block" "plain,repo,a,b" "$(layout)"

# 2. new linked worktree appended -> tail of block (after main, after other wt)
build plain repo repo/worktree/a plain repo/worktree/b
$SCRIPT "$(last_win)"
check "worktree to tail of block" "plain,repo,a,b,plain" "$(layout)"

# 3. new main window when block already has a main -> after the last main
build repo repo/worktree/a repo
$SCRIPT "$(last_win)"
check "main after last main" "repo,repo,a" "$(layout)"

# 4. already correct -> no move
build plain repo repo/worktree/a
$SCRIPT "$(last_win)"
check "already correct (wt)" "plain,repo,a" "$(layout)"

build repo/worktree/a repo
$T move-window -b -s "$(last_win)" -t "$($T list-windows -t test -F '#{window_id}' | head -1)"
$SCRIPT "$($T list-windows -t test -F '#{window_id}' | head -1)"
check "already correct (main at head)" "repo,a" "$(layout)"

# 5. non-git window -> untouched
build repo plain
$SCRIPT "$(last_win)"
check "non-git untouched" "repo,plain" "$(layout)"

# 6. no same-repo block -> untouched
build plain repo
$SCRIPT "$(last_win)"
check "lone repo window untouched" "plain,repo" "$(layout)"

build plain repo repo/worktree/a repo
sb_win="$(last_win)"
$T split-window -t "$sb_win" -h -c "$TMPDIR_TEST"
$T select-pane -t "$sb_win" -T Sidebar
$SCRIPT "$sb_win"
check "sidebar active pane still groups with repo" "plain,repo,repo,a" "$(layout)"

build plain repo
$T new-window -t test -n sbonly -c "$TMPDIR_TEST"
$T select-pane -t "$(last_win)" -T Sidebar
$SCRIPT "$(last_win)"
check "sidebar-only window untouched" "plain,repo,sbonly" "$(layout)"

current() { $T display -p -t test '#{window_name}'; }

build plain repo repo/worktree/a repo
$SCRIPT "$(last_win)"
check "moved active window keeps focus" "repo" "$(current)"

build plain repo/worktree/a plain
bg=$($T new-window -d -t test -n bg -c "$BASE/repo/worktree/b" -P -F '#{window_id}')
$SCRIPT "$bg"
check "moved background window" "plain,a,bg,plain" "$(layout)"
check "background move keeps focus" "plain" "$(current)"

tag() { $T set-option -w -t "test:$1" @wt_group g; }

build plain repo repo/worktree/a repo2/worktree/c repo2
tag a; tag c
$SCRIPT "$(last_win)"
check "main window never splits a group holding its repo" "plain,repo,a,c,repo2" "$(layout)"

build plain repo repo/worktree/a repo2/worktree/c plain repo/worktree/b
tag a; tag c
$SCRIPT "$(last_win)"
check "worktree lands after a group, not inside it" "plain,repo,a,c,b,plain" "$(layout)"

exit $fail
