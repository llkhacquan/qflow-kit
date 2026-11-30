#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

SCRIPTS="$(cd "$(dirname "$0")/.." && pwd)"
WT="$SCRIPTS/wt"
TMPDIR_TEST="$(cd "$(mktemp -d)" && pwd -P)"
BIN="$TMPDIR_TEST/bin"
LOG="$TMPDIR_TEST/calls.log"
pids=()
trap 'pkill -P "$(IFS=,; echo "${pids[*]}")" 2>/dev/null; kill "${pids[@]}" 2>/dev/null; rm -rf "$TMPDIR_TEST"' EXIT
mkdir -p "$BIN"

cat > "$BIN/hc" <<EOF
#!/usr/bin/env bash
[ "\$1" = get ] && [ "\$2" = t7 ] || exit 3
echo "{\"pid\":\$(cat "$TMPDIR_TEST/t7.pid")}"
EOF
cat > "$BIN/herdr-app" <<EOF
#!/usr/bin/env bash
printf "%s|" herdr-app "\$@" >> "$LOG"; echo >> "$LOG"
case "\$1 \${2:-}" in
  "ls ") echo '{"spaces":[{"id":"spA","tabs":[{"terminals":[{"terminal":"t7","pane":"pOLD"}]}]}]}' ;;
  "do tab.new") echo '{"terminal":"t9"}' ;;
  "do pane.split") echo '{"pane":"pNEW","terminal":"t1c"}' ;;
  *) echo '{"ok":true}' ;;
esac
EOF
printf '#!/bin/sh\necho "qflow $*" >> %q\n' "$LOG" > "$BIN/qflow"
chmod +x "$BIN"/*
ln -s /bin/sleep "$BIN/claude"

export HOME="$TMPDIR_TEST/home" SHELL=/bin/zsh WT_BRANCH_PREFIX=t HC_TERMINAL_ID=t7
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
export PATH="$BIN:$PATH"
unset XDG_STATE_HOME
unset TMUX TMUX_PANE
mkdir -p "$HOME/.claude/sessions"

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}
has() {
  if grep -qF -- "$2" <<<"$3"; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want substring: $2"; echo "  got:  $3"; fail=1
  fi
}

REPO="$TMPDIR_TEST/repo"
git init -q -b master "$REPO"
git -C "$REPO" commit -q --allow-empty -m init
echo worktree/ >> "$REPO/.git/info/exclude"

start_claude() {
  bash -c '"$1" 600 & wait' sh "$BIN/claude" >/dev/null 2>&1 &
  pids+=("$!")
  echo "$!" > "$TMPDIR_TEST/t7.pid"
  sleep 0.3
  CPID=$(pgrep -P "${pids[-1]}")
  printf '{"pid":%s,"sessionId":"%s","cwd":"%s"}\n' "$CPID" "$1" "$2" > "$HOME/.claude/sessions/$CPID.json"
}

start_claude aaaa1111-0000-0000-0000-000000000000 "$REPO"
out=$(cd "$REPO" && "$WT" restart -n 2>&1)
has "restart -n: herdr terminal as pane" "pane:    t7" "$out"
has "restart -n: claude pid found through hc get" "pid:     $CPID" "$out"
has "restart -n: resume command" "claude --resume aaaa1111-0000-0000-0000-000000000000" "$out"

HELPBIN="$TMPDIR_TEST/helpbin"
mkdir -p "$HELPBIN"
printf '#!/bin/sh\nprintf "Options:\\n  -c, --continue    go on\\n  --model <model>   pick\\n  --add-dir <dirs...>   dirs\\n"\n' > "$HELPBIN/claude"
chmod +x "$HELPBIN/claude"
out=$(cd "$REPO" && PATH="$HELPBIN:$PATH" "$WT" restart -n --model=opus -c 2>&1)
has "restart -n: known claude flags pass" "--resume aaaa1111-0000-0000-0000-000000000000 --model=opus -c" "$out"
out=$(cd "$REPO" && PATH="$HELPBIN:$PATH" "$WT" restart -n --add-dir /a /b --model -x 2>&1)
has "restart -n: many values and a dash value pass" "--add-dir /a /b --model -x" "$out"
out=$(cd "$REPO" && PATH="$HELPBIN:$PATH" "$WT" restart --cwd /elsewhere 2>&1); rc=$?
check "restart: unknown claude flag refused" "1" "$rc"
has "restart: refusal names the flag" "claude has no option --cwd" "$out"
out=$(cd "$REPO" && PATH="$HELPBIN:$PATH" "$WT" restart --model opus cwd /elsewhere 2>&1); rc=$?
check "restart: stray word refused" "1" "$rc"
has "restart: refusal names the word" "'cwd' is no flag value" "$out"
check "restart: claude still runs after refusal" "alive" "$(kill -0 "$CPID" 2>/dev/null && echo alive || echo gone)"

: > "$LOG"
mkdir -p "$REPO/sub"
out=$(cd "$REPO/sub" && "$WT" here 2>&1)
queued=$(cat "$HOME/.local/state/term/respawn/t7")
check "here: no new pane" "" "$(grep -E 'pane\.(split|close)' "$LOG")"
has "here: fresh claude queued for the same terminal" "claude --session-id " "$queued"
has "here: resumes in the session cwd, not the Bash cwd" "cd $REPO && " "$queued"
has "here: board carried" "QBOARD_FROM=aaaa1111-0000-0000-0000-000000000000" "$queued"
has "here: role handed off" "qflow role handoff aaaa1111-0000-0000-0000-000000000000" "$(cat "$LOG")"
for _ in $(seq 30); do kill -0 "$CPID" 2>/dev/null || break; sleep 0.1; done
check "here: detached stopper ends the old claude" "gone" "$(kill -0 "$CPID" 2>/dev/null && echo alive || echo gone)"

start_claude aaaa1111-0000-0000-0000-000000000000 "$REPO"
out=$(cd "$REPO" && "$WT" here --cwd /no/such/dir 2>&1); rc=$?
check "here --cwd missing dir: refused" "1" "$rc"
has "here --cwd missing dir: says why" "no such directory: /no/such/dir" "$out"
check "here --cwd missing dir: claude still runs" "alive" "$(kill -0 "$CPID" 2>/dev/null && echo alive || echo gone)"
out=$(cd "$REPO" && "$WT" here HANDOFF.md --cwd sub 2>&1); rc=$?
check "here: --cwd after the file refused" "1" "$rc"
out=$(cd "$REPO" && "$WT" here --cwd sub 2>&1)
has "here --cwd: fresh session queued in DIR" "cd $REPO/sub && " "$(cat "$HOME/.local/state/term/respawn/t7")"
for _ in $(seq 30); do kill -0 "$CPID" 2>/dev/null || break; sleep 0.1; done

start_claude aaaa1111-0000-0000-0000-000000000000 "$REPO"
out=$("$WT" __stop "$CPID" 2>&1)
sleep 0.2
check "__stop ends claude" "gone" "$(kill -0 "$CPID" 2>/dev/null && echo alive || echo gone)"
check "__stop drops its registry file" "no" "$([ -f "$HOME/.claude/sessions/$CPID.json" ] && echo yes || echo no)"

: > "$LOG"
start_claude bbbb2222-0000-0000-0000-000000000000 "$REPO"
out=$(cd "$REPO" && "$WT" new plain 2>&1)
tab=$(grep 'tab.new' "$LOG")
has "new: herdr tab in the worktree" "tab.new|--folder|$REPO/worktree/plain|--focus|true|--space|spA|--name|plain|" "$tab"
has "new: starts claude" '["/bin/zsh","-c","claude"]' "$tab"

: > "$LOG"
printf 'brief\n' > "$TMPDIR_TEST/brief.md"
out=$(cd "$REPO" && /bin/bash "$WT" new fol -t "$TMPDIR_TEST/brief.md" -G grp 2>&1)
tab=$(grep 'tab.new' "$LOG")
has "new -G: background tab" "--focus|false|--space|spA|--name|fol|" "$tab"
has "new -G: claude starts /follow" "claude '/follow'" "$tab"
check "new -G: TASK.md group line" "Group: grp" "$(head -1 "$REPO/worktree/fol/TASK.md")"

mkdir -p "$HOME/.claude/projects/${REPO//\//-}"
echo '{}' > "$HOME/.claude/projects/${REPO//\//-}/bbbb2222-0000-0000-0000-000000000000.jsonl"
: > "$LOG"
out=$(cd "$REPO" && "$WT" new forky -s 2>&1)
has "new -s: herdr claude session detected" "Auto-detected session: bbbb2222-0000-0000-0000-000000000000" "$out"
has "new -s: tab resumes a fork of it" "--resume bbbb2222-0000-0000-0000-000000000000 --fork-session" "$(grep 'tab.new' "$LOG")"

rm -f "$HOME/.claude/sessions/$CPID.json"
out=$(cd "$REPO" && "$WT" new forkx -s 2>&1)
check "new -s: claude without registry is not an empty session id" "" "$(grep 'Auto-detected session: $' <<<"$out")"

: > "$LOG"
WTP="$REPO/worktree/plain"
start_claude cccc3333-0000-0000-0000-000000000000 "$WTP"
out=$(cd "$WTP" && "$WT" rm -y 2>&1)
tab=$(grep 'tab.new' "$LOG")
has "rm -y in own tab: helper tab runs __rm-herdr" "__rm-herdr $REPO $WTP t/plain" "$tab"
check "rm -y in own tab: worktree still there until the helper runs" "yes" "$([ -d "$WTP" ] && echo yes || echo no)"
has "rm -y in own tab: helper tab stays in the background" "--focus|false|" "$tab"

: > "$LOG"
mv "$HOME/.claude/sessions/$CPID.json" "$TMPDIR_TEST/reg.json"
out=$(cd "$WTP" && "$WT" rm -y 2>&1); rc=$?
mv "$TMPDIR_TEST/reg.json" "$HOME/.claude/sessions/$CPID.json"
check "rm -y, claude cwd unknown: refuses" "1" "$rc"
has "rm -y, claude cwd unknown: says why" "cwd is unknown" "$out"
check "rm -y, claude cwd unknown: no helper tab" "" "$(grep 'tab.new' "$LOG")"
check "rm -y, claude cwd unknown: worktree kept" "yes" "$([ -d "$WTP" ] && echo yes || echo no)"

: > "$LOG"
HC_TERMINAL_ID=t9 "$WT" __rm-herdr "$REPO" "$WTP" t/plain false true t7 >/dev/null 2>&1
check "__rm-herdr: claude stopped" "gone" "$(kill -0 "$CPID" 2>/dev/null && echo alive || echo gone)"
check "__rm-herdr: worktree removed" "no" "$([ -d "$WTP" ] && echo yes || echo no)"
check "__rm-herdr: role released, then both tabs closed" "qflow role none -f
herdr-app|do|terminal.kill|--terminal|t7|
herdr-app|do|terminal.kill|--terminal|t9|" "$(cat "$LOG")"

(cd "$REPO" && "$WT" new dirty >/dev/null 2>&1)
WTD="$REPO/worktree/dirty"
echo x > "$WTD/junk"
start_claude dddd4444-0000-0000-0000-000000000000 "$WTD"
: > "$LOG"
out=$(HC_TERMINAL_ID=t9 "$WT" __rm-herdr "$REPO" "$WTD" t/dirty false false t7 2>&1); rc=$?
check "__rm-herdr fails: rc 1" "1" "$rc"
has "__rm-herdr fails: error shown in the helper tab" "wt rm failed" "$out"
check "__rm-herdr fails: worktree kept" "yes" "$([ -d "$WTD" ] && echo yes || echo no)"
check "__rm-herdr fails: no tab closed" "" "$(grep 'terminal.kill' "$LOG")"

: > "$LOG"
start_claude eeee5555-0000-0000-0000-000000000000 "$REPO"
out=$(cd "$REPO" && "$WT" close -f 2>&1)
tab=$(grep 'tab.new' "$LOG")
has "close in main checkout: helper tab runs __close-herdr on this tab" "__close-herdr t7" "$tab"
has "close in main checkout: helper tab stays in the background" "--focus|false|" "$tab"
check "close in main checkout: claude still runs until the helper does" "alive" "$(kill -0 "$CPID" 2>/dev/null && echo alive || echo gone)"
check "close in main checkout: no tmux fallback message" "" "$(grep 'exit claude yourself' <<<"$out")"

: > "$LOG"
HC_TERMINAL_ID=t9 "$WT" __close-herdr t7 >/dev/null 2>&1
check "__close-herdr: claude stopped" "gone" "$(kill -0 "$CPID" 2>/dev/null && echo alive || echo gone)"
check "__close-herdr: role released, then both tabs closed" "qflow role none -f
herdr-app|do|terminal.kill|--terminal|t7|
herdr-app|do|terminal.kill|--terminal|t9|" "$(cat "$LOG")"

exit "$fail"
