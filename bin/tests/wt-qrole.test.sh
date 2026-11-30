#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

SCRIPTS="$(cd "$(dirname "$0")/.." && pwd)"
WT="$SCRIPTS/wt"
QROLE_TARGET="${QROLE_BIN:-$SCRIPTS/../.bin/qflow}"
TMUX_SCRIPTS="$SCRIPTS/../tmux"
[ -x "$QROLE_TARGET" ] || { echo "build first: make build-qflow" >&2; exit 2; }
TMPDIR_TEST="$(cd "$(mktemp -d)" && pwd -P)"
SOCK="wt-qrole-test-$$"
TMUX_BIN="$(command -v tmux)"
REAL_PATH="$PATH"

# every bare `tmux` (wt, the hook job, tmux-place-window) is pinned to the test
# socket, so a window id can never reach the user's server
BIN="$TMPDIR_TEST/bin"
mkdir -p "$BIN"
printf '#!/usr/bin/env bash\nexec %s -L %s -f /dev/null "$@"\n' "$TMUX_BIN" "$SOCK" > "$BIN/tmux"
chmod +x "$BIN/tmux"
# claude_pid_in_pane matches comm */claude
ln -s /bin/sleep "$BIN/claude"
printf '#!/bin/sh\n[ "$1" = ensure ] && exit 0\nexec %q "$@"\n' "$QROLE_TARGET" > "$BIN/qflow"
chmod +x "$BIN/qflow"

FAKEQ="$TMPDIR_TEST/fakeq"
mkdir -p "$FAKEQ"
printf '#!/bin/sh\necho "${QROLE_SID:-} $*" >> %q\n' "$TMPDIR_TEST/qrole.log" > "$FAKEQ/qflow"
chmod +x "$FAKEQ/qflow"

export HOME="$TMPDIR_TEST/home" SHELL=/bin/sh WT_BRANCH_PREFIX=t
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export PATH="$BIN:$REAL_PATH"
mkdir -p "$HOME/.claude/sessions" "$TMPDIR_TEST/plain"

cleanup() { tmux kill-server 2>/dev/null; rm -rf "$TMPDIR_TEST"; }
trap cleanup EXIT

sed -n '1,/^# --- main ---$/p' "$WT" | grep -v '^source .*lib/log\.sh' > "$TMPDIR_TEST/wt-funcs.sh"
echo 'log() { :; }' >> "$TMPDIR_TEST/wt-funcs.sh"

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

REPO="$TMPDIR_TEST/repo"
OTHER="$TMPDIR_TEST/other"
for r in "$REPO" "$OTHER"; do
  git init -q -b master "$r"
  git -C "$r" commit -q --allow-empty -m init
  echo worktree/ >> "$r/.git/info/exclude"
done
printf 'do the thing\n' > "$TMPDIR_TEST/brief.md"

tmux new-session -d -s test -n plain -c "$TMPDIR_TEST/plain"
TMUX="$(tmux display -p '#{socket_path}'),$(tmux display -p '#{pid}'),0"
export TMUX

claude_window() {
  local win pane pid
  win=$(tmux new-window -d -t test: -n "$1" -c "$3" -P -F '#{window_id}' "$BIN/claude 600")
  pane=$(tmux display -p -t "$win" '#{pane_id}')
  pid=$(tmux display -p -t "$win" '#{pane_pid}')
  printf '{"pid":%s,"sessionId":"%s","tmux":"test:%s.%s"}\n' "$pid" "$2" "$win" "$pane" \
    > "$HOME/.claude/sessions/$pid.json"
  echo "$win"
}

in_repo() {
  local cwd="$1"; shift
  (
    cd "$cwd" || exit 9
    # shellcheck disable=SC1091
    source "$TMPDIR_TEST/wt-funcs.sh"
    "$@"
  ) </dev/null 2>&1
}

here_in() {
  (
    cd "$REPO" || exit 9
    # shellcheck disable=SC1091
    source "$TMPDIR_TEST/wt-funcs.sh"
    respawn_pane() { echo "INNER $1"; }
    TMUX_PANE=$(tmux display -p -t "$1" '#{pane_id}') cmd_here -b claude "${@:2}"
  ) </dev/null 2>&1
}

member() { jq -r "$2" "$HOME/.local/state/qrole/members/$1.json" 2>/dev/null; }

lw=$(claude_window here-a sid-old-a "$REPO")
QROLE_SID=sid-old-a qflow role lead ga >/dev/null
out=$(here_in "$lw")
new=$(sed -n 's/^INNER QBOARD_FROM=sid-old-a claude --session-id \([0-9a-f-]*\)$/\1/p' <<<"$out")
check "here no tasks: passes a fresh lowercase --session-id" 1 \
  "$([[ "$new" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] && echo 1 || echo 0)"
check "here no tasks: says none carried" 1 "$(grep -c '^tasks: none carried' <<<"$out")"
check "here no tasks: prints the role line" "role: leader ga" "$(grep '^role:' <<<"$out")"
check "here no tasks: member file moved to new sid" "leader ga" "$(member "$new" '"\(.role) \(.group)"')"
check "here no tasks: old member file gone" no "$([ -f "$HOME/.local/state/qrole/members/sid-old-a.json" ] && echo yes || echo no)"
check "here no tasks: group leader is the new sid" "$new handoff" \
  "$(jq -r '"\(.leader_sid) \(.via)"' "$HOME/.local/state/qrole/groups/ga.json")"
check "here no tasks: no task dir made" no "$([ -d "$HOME/.claude/tasks/$new" ] && echo yes || echo no)"

fw=$(claude_window here-b sid-old-b "$REPO")
QROLE_SID=sid-old-b qflow role follow ga >/dev/null
mkdir -p "$HOME/.claude/tasks/sid-old-b"
printf '{"id":"1"}\n' > "$HOME/.claude/tasks/sid-old-b/1.json"
out=$(here_in "$fw")
new=$(sed -n 's/^INNER QBOARD_FROM=sid-old-b claude --session-id \([0-9a-f-]*\)$/\1/p' <<<"$out")
check "here with tasks: tasks copied to the passed sid" 1.json "$(ls "$HOME/.claude/tasks/$new" 2>/dev/null)"
check "here with tasks: follower moved to the same sid" "follower ga" "$(member "$new" '"\(.role) \(.group)"')"
bw=$(claude_window here-c sid-old-c "$REPO")
QROLE_SID=sid-old-c qflow role lead gc >/dev/null
out=$(here_in "$bw" "$REPO/NO-SUCH-HANDOFF.md")
check "here with a missing file: dies before respawn" "1 0" \
  "$(grep -c 'file not found' <<<"$out") $(grep -c '^INNER' <<<"$out")"
check "here with a missing file: role stays with the old session" "leader gc sid-old-c" \
  "$(member sid-old-c '"\(.role) \(.group)"') $(jq -r .leader_sid "$HOME/.local/state/qrole/groups/gc.json")"
tmux kill-window -t "$lw"; tmux kill-window -t "$fw"; tmux kill-window -t "$bw"

git -C "$REPO" worktree add -q -b t/ra "$REPO/worktree/ra"
rw=$(claude_window ra sid-ra "$REPO/worktree/ra")
: > "$TMPDIR_TEST/qrole.log"
PATH="$FAKEQ:$PATH" in_repo "$REPO" cmd_rm_exec "$REPO" "$REPO/worktree/ra" t/ra false false "$rw" >/dev/null
check "rm own window: qflow role none with the pane's sid" "sid-ra role none -f" "$(cat "$TMPDIR_TEST/qrole.log")"
check "rm own window: worktree removed" no "$([ -d "$REPO/worktree/ra" ] && echo yes || echo no)"

git -C "$REPO" worktree add -q -b t/rb "$REPO/worktree/rb"
rw=$(claude_window rb sid-rb "$REPO/worktree/rb")
tmux set-option -w -t "$rw" @wt_name rb
: > "$TMPDIR_TEST/qrole.log"
PATH="$FAKEQ:$PATH" TMUX_PANE=$(tmux display -p -t test:plain '#{pane_id}') \
  in_repo "$REPO" cmd_rm rb >/dev/null
check "rm other window: qflow role none with the pane's sid" "sid-rb role none -f" "$(cat "$TMPDIR_TEST/qrole.log")"
check "rm other window: window killed" "" "$(tmux list-windows -a -F '#{window_id}' | grep -xF "$rw")"

git -C "$OTHER" worktree add -q -b t/rd "$OTHER/worktree/rd"
git -C "$REPO" worktree add -q -b t/rd "$REPO/worktree/rd"
ow=$(claude_window rd sid-rd-other "$OTHER/worktree/rd")
rw=$(claude_window rd sid-rd "$REPO/worktree/rd")
tmux set-option -w -t "$ow" @wt_name rd
tmux set-option -w -t "$rw" @wt_name rd
: > "$TMPDIR_TEST/qrole.log"
PATH="$FAKEQ:$PATH" TMUX_PANE=$(tmux display -p -t test:plain '#{pane_id}') \
  in_repo "$REPO" cmd_rm rd >/dev/null
check "rm same name in two repos: only this repo's window and role" "sid-rd role none -f|$ow|" \
  "$(cat "$TMPDIR_TEST/qrole.log")|$(tmux list-windows -a -F '#{window_id}' | grep -xF "$ow")|$(tmux list-windows -a -F '#{window_id}' | grep -xF "$rw")"
tmux kill-window -t "$ow"
git -C "$OTHER" worktree remove --force "$OTHER/worktree/rd"

FAILQ="$TMPDIR_TEST/failq"
mkdir -p "$FAILQ"
printf '#!/bin/sh\necho "boom" >&2\nexit 2\n' > "$FAILQ/qflow"
chmod +x "$FAILQ/qflow"
out=$(
  source "$TMPDIR_TEST/wt-funcs.sh"
  PATH="$FAILQ:$PATH" release_roles <<<"sid-bad" 2>&1
); rc=$?
check "release_roles: failed qflow role none warns and still exits 0" "0 wt: warning: qflow role none sid-bad failed: boom" "$rc $out"

# the delay stands in for a slow hook (EDR exec scans); without wt's wait for
# it, the hook's move would land after wt's and undo it
tmux set-hook -g after-new-window "run-shell -b 'sleep 1; $TMUX_SCRIPTS/tmux-place-window #{window_id}'"
git -C "$REPO" worktree add -q -b t/x "$REPO/worktree/x"
lead_win=$(claude_window leader sid-lead "$REPO")
tmux split-window -d -t "$lead_win" -c "$TMPDIR_TEST/plain"
tmux select-pane -t "$lead_win.1"
tmux new-window -d -t test: -n x -c "$REPO/worktree/x"
tmux new-window -d -t test: -n other -c "$OTHER"
tmux new-window -d -t test: -n plain2 -c "$TMPDIR_TEST/plain"
QROLE_SID=sid-lead qflow role lead gp >/dev/null
hooks_done() {
  for _ in $(seq 100); do
    pgrep -f "$TMUX_SCRIPTS/tmux-place-window" >/dev/null || return 0
    sleep 0.1
  done
}
layout() { tmux list-windows -t test -F '#{window_name}' | paste -sd, -; }
hooks_done
check "placement fixture" "plain,leader,x,other,plain2" "$(layout)"

in_repo "$REPO" cmd_new f1 -t "$TMPDIR_TEST/brief.md" -G gp -b claude >/dev/null
check "new -G f1: right after the leader" "plain,leader,f1,x,other,plain2" "$(layout)"
f1id=$(tmux list-windows -t test -F '#{window_name} #{window_id}' | awk '$1 == "f1" {print $2}')
check "new -G f1: window tagged @wt_group" gp "$(tmux display -p -t "$f1id" '#{@wt_group}')"
check "new -G f1: window has one pane" 1 "$(tmux list-panes -t "$f1id" | wc -l | tr -d ' ')"
sleep 0.5
check "new -G f1: /follow typed into the pane" 1 "$(tmux capture-pane -p -t "$f1id" | grep -c "claude '/follow'")"
check "new: worktree/ excluded once" 1 "$(grep -c '^worktree/$' "$(git -C "$REPO" rev-parse --path-format=absolute --git-path info/exclude)")"
check "new -G f1: TASK.md starts with Group:" "Group: gp" "$(head -1 "$REPO/worktree/f1/TASK.md")"

in_repo "$REPO" cmd_new f2 -t "$TMPDIR_TEST/brief.md" -G gp -b claude >/dev/null
check "new -G f2 with f1 not registered: after f1" "plain,leader,f1,f2,x,other,plain2" "$(layout)"

f1w=$(tmux list-windows -t test -F '#{window_name} #{window_id}' | awk '$1 == "f1" {print $2}')
f1pane=$(tmux display -p -t "$f1w" '#{pane_id}')
printf '{"pid":%s,"sessionId":"sid-f1","tmux":"test:%s.%s"}\n' "$$" "$f1w" "$f1pane" \
  > "$HOME/.claude/sessions/$$.json"
QROLE_SID=sid-f1 qflow role follow gp >/dev/null
in_repo "$REPO" cmd_new f3 -t "$TMPDIR_TEST/brief.md" -G gp -b claude >/dev/null
check "new -G f3 after f1 registers: after f2" "plain,leader,f1,f2,f3,x,other,plain2" "$(layout)"

out=$(in_repo "$OTHER" cmd_new o1 -t "$TMPDIR_TEST/brief.md" -G gp -b claude)
check "new -G cross-repo: after the group's last window" "plain,leader,f1,f2,f3,o1,x,other,plain2" "$(layout)"
check "new -G cross-repo: says moved" 1 "$(grep -c 'Moved window after group gp' <<<"$out")"

tmux new-window -d -t test: -n other2 -c "$OTHER"
hooks_done
check "new window in the follower's repo: follower stays in the group" "plain,leader,f1,f2,f3,o1,x,other,other2,plain2" "$(layout)"

out=$(in_repo "$REPO" cmd_new n1 -t "$TMPDIR_TEST/brief.md" -G nogroup -b claude)
check "new -G unknown group: left where the hook put it" "plain,leader,f1,f2,f3,o1,x,n1,other,other2,plain2" "$(layout)"

tmux kill-window -t test:other; tmux kill-window -t test:other2; tmux kill-window -t test:o1; tmux kill-window -t test:n1
j1w=$(tmux new-window -d -t test: -n j1 -c "$REPO" -P -F '#{window_id}')
j1pane=$(tmux display -p -t "$j1w" '#{pane_id}')
QROLE_SID=sid-j1 qflow role follow gp >/dev/null
hooks_done
out=$(source "$TMPDIR_TEST/wt-funcs.sh"; QROLE_SID=sid-j1 TMUX_PANE=$j1pane cmd_reorder 2>&1); rc=$?
check "reorder joined follower: after the group's last window" "0 plain,leader,f1,f2,f3,j1,x,plain2" "$rc $(layout)"
check "reorder: window tagged @wt_group" gp "$(tmux display -p -t "$j1w" '#{@wt_group}')"
out=$(source "$TMPDIR_TEST/wt-funcs.sh"; QROLE_SID=sid-none TMUX_PANE=$j1pane cmd_reorder 2>&1); rc=$?
check "reorder: no role, no group arg exits 1" "1 1" "$rc $(grep -c 'not a follower' <<<"$out")"
tmux kill-window -t "$j1w"

for delay in 0 0 0 1; do
  tmux set-hook -g after-new-window "run-shell -b 'sleep $delay; $TMUX_SCRIPTS/tmux-place-window #{window_id}'"
  tmux new-session -d -s order -n plain -c "$TMPDIR_TEST/plain"
  ow=$(tmux new-window -d -t order: -n olead -c "$REPO" -P -F '#{window_id}' "$BIN/claude 600")
  opane=$(tmux display -p -t "$ow" '#{pane_id}')
  printf '{"pid":%s,"sessionId":"sid-olead","tmux":"order:%s.%s"}\n' "$(tmux display -p -t "$ow" '#{pane_pid}')" "$ow" "$opane" \
    > "$HOME/.claude/sessions/olead.json"
  tmux new-window -d -t order: -n tail -c "$TMPDIR_TEST/plain"
  hooks_done
  QROLE_SID=sid-olead qflow role lead go >/dev/null
  for n in 1 2 3; do
    in_repo "$REPO" cmd_new "o$delay$n" -t "$TMPDIR_TEST/brief.md" -G go -b claude >/dev/null
  done
  check "new -G x3, hook delay ${delay}s: every window right after the leader" "plain,olead,o${delay}1,o${delay}2,o${delay}3,tail" \
    "$(tmux list-windows -t order -F '#{window_name}' | paste -sd, -)"
  tmux kill-session -t order
  rm -f "$HOME/.claude/sessions/olead.json"
  QROLE_SID=sid-olead qflow role none >/dev/null
  for n in 1 2 3; do git -C "$REPO" worktree remove --force "$REPO/worktree/o$delay$n"; git -C "$REPO" branch -qD "t/o$delay$n"; done
done

bash "$TMUX_SCRIPTS/tests/tmux-place-window.test.sh" >/dev/null
check "tmux-place-window test still passes" 0 $?

exit $fail
