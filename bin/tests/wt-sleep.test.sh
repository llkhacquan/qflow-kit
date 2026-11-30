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

inner=$(sleep_inner sid-1 lead-1 "QLAUDE_MODEL=@cf/zai-org/glm-5.3 qlaude" --gh "--pr 12 --until review" --prompt "fix it; then sleep")
eval "set -- $inner"
check "argv survives the shell re-parse" \
  "qflow|sleep|--sid|sid-1|--name|lead-1|--cmd|QLAUDE_MODEL=@cf/zai-org/glm-5.3 qlaude|--gh|--pr 12 --until review|--prompt|fix it; then sleep" \
  "$(IFS='|'; echo "$*")"

check "no flags" "qflow sleep --sid sid-1 --name '' --cmd claude" "$(sleep_inner sid-1 "" claude)"

out=$(TMUX='' HC_TERMINAL_ID='' "$WT" sleep -n 2>&1)
check "outside a pane it refuses" "Error: wt sleep requires tmux (with TMUX_PANE) or herdr" "$out"

out=$("$WT" sleep --bogus 2>&1)
check "unknown option" "Error: unknown sleep option: --bogus" "$out"

out=$("$WT" sleep -n --terminal %3 2>&1)
check "--terminal takes herdr ids only" "Error: --terminal takes a herdr terminal id (tN), got: %3" "$out"

BIN="$TMPDIR_TEST/bin"
mkdir -p "$BIN" "$TMPDIR_TEST/home/.claude/sessions"
ln -s /bin/sleep "$BIN/claude"
bash -c "'$BIN/claude' 30 & wait" &
holder=$!
for _ in $(seq 20); do cpid=$(pgrep -P "$holder" claude) && break; sleep 0.1; done
printf '#!/bin/sh\necho %s\n' "'{\"pid\":$holder}'" > "$BIN/hc"
chmod +x "$BIN/hc"
printf '{"sessionId":"sid-9","cwd":"/w","name":"acme-1","status":"shell","statusUpdatedAt":1700}' > "$TMPDIR_TEST/home/.claude/sessions/$cpid.json"
from_outside() { env -u TMUX -u HC_TERMINAL_ID HOME="$TMPDIR_TEST/home" PATH="$BIN:$PATH" "$WT" sleep -n --terminal t1x "$@" 2>&1; }

check "--terminal from outside any pane" "pane:    t1x
pid:     $cpid
session: sid-9
cwd:     /w
command: qflow sleep --sid sid-9 --name acme-1 --cmd claude --gh --pr\\ 12" "$(from_outside --sid sid-9 --gh "--pr 12")"
check "--sid mismatch refuses" "Error: terminal t1x runs session sid-9, not sid-8" "$(from_outside --sid sid-8)"
check "--idle-since still idle" "session: sid-9" "$(from_outside --sid sid-9 --idle-since 1700 | grep '^session:')"
check "--idle-since moved on refuses" "Error: session sid-9 moved on (status shell since 1700, want shell or idle since 1600)" "$(from_outside --sid sid-9 --idle-since 1600)"
printf '{"sessionId":"sid-9","cwd":"/w","name":"acme-1","status":"idle","statusUpdatedAt":1700}' > "$TMPDIR_TEST/home/.claude/sessions/$cpid.json"
check "--idle-since idle with no shell" "session: sid-9" "$(from_outside --sid sid-9 --idle-since 1700 | grep '^session:')"
printf '{"sessionId":"sid-9","cwd":"/w","name":"acme-1","status":"busy","statusUpdatedAt":1700}' > "$TMPDIR_TEST/home/.claude/sessions/$cpid.json"
check "--idle-since busy refuses" "Error: session sid-9 moved on (status busy since 1700, want shell or idle since 1700)" "$(from_outside --sid sid-9 --idle-since 1700)"
kill "$holder" "$cpid" 2>/dev/null

exit "$fail"
