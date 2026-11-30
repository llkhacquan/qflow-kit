#!/usr/bin/env bash
set -uo pipefail

ISO="$(cd "$(dirname "$0")" && pwd)/lib/tmux-isolated"
command -v tmux >/dev/null || { echo "skip: no tmux"; exit 0; }
fail=0
LIVE_DIR="$(cd -P "${TMUX_TMPDIR:-/tmp}" && pwd)/tmux-$(id -u)"
live_before=$(ls "$LIVE_DIR" 2>/dev/null)

check() {
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: got [$3], want [$2]"; fail=1; fi
}

out=$(TMUX=/x/live,1,0 TMUX_PANE=%1 "$ISO" bash -c 'echo "${TMUX-unset} ${TMUX_PANE-unset}"')
check "TMUX and TMUX_PANE unset" "unset unset" "$out"

out=$(TMUX_SIDEBAR_STATE_DIR=/x/live "$ISO" bash -c 'echo "$TMUX_SIDEBAR_STATE_DIR $TMUX_TMPDIR"')
check "sidebar state dir private" "${out#* }/tmux-sidebar" "${out% *}"

out=$("$ISO" bash -c 'tmux -L leak -f /dev/null new-session -d && tmux -L leak display -p "#{socket_path}" && echo "$TMUX_TMPDIR"')
sock=$(sed -n 1p <<<"$out") root=$(sed -n 2p <<<"$out")
check "-L socket under the private dir" "$root/tmux-$(id -u)/leak" "$sock"
check "private dir removed" "" "$(ls -d "$root" 2>/dev/null)"
check "leaked server killed" "" "$(pgrep -f "tmux -L leak -f /dev/null" 2>/dev/null)"

"$ISO" bash -c "tmux -S '$LIVE_DIR/default' list-sessions 2>/dev/null; exit 0" 2>/dev/null
check "-S live socket refused, run fails" 1 $?
"$ISO" bash -c "tmux -uS'$LIVE_DIR/default' list-sessions 2>/dev/null; exit 0" 2>/dev/null
check "-S inside a flag cluster refused" 1 $?
"$ISO" bash -c "TMUX_TMPDIR=/tmp tmux -L default list-sessions 2>/dev/null; exit 0" 2>/dev/null
check "live dir via TMUX_TMPDIR override refused" 1 $?
TMUX="$LIVE_DIR/default,1,0" "$ISO" bash -c "TMUX=\$QFLOW_TMUX_LIVE_SOCKET,1,0 tmux list-sessions 2>/dev/null; exit 0" 2>/dev/null
check "\$TMUX set back to the live socket refused" 1 $?
fake_live=/tmp/qflow-fake-live-$$
TMUX_TMPDIR=$fake_live "$ISO" bash -c "TMUX_TMPDIR=$fake_live tmux -L x list-sessions 2>/dev/null; exit 0" 2>/dev/null
check "live dir that does not exist yet still refused" 1 $?
out=$("$ISO" bash -c 'tmux -L conf new-session -d && tmux -L conf show -gv @continuum-restore; tmux -L conf show -gv @qflow-probe-conf' 2>/dev/null)
check "server ignores ~/.tmux.conf" "" "$out"
"$ISO" bash -c 'exit 3'
check "exit code passes through" 3 $?

GUARD="$(dirname "$ISO")/tmux-guard"
fake=$(mktemp -d /tmp/qflow-guard-test.XXXXXX) && fake=$(cd -P "$fake" && pwd) && mkdir "$fake/tmux-live"
guard() { (cd "$fake" && QFLOW_TMUX_REAL=/bin/echo QFLOW_TMUX_GUARD_LOG=/dev/null QFLOW_TMUX_LIVE_DIR="$fake/tmux-live" QFLOW_TMUX_LIVE_SOCKET="${LIVE_SOCK:-}" timeout 5 bash "$GUARD" "$@" >/dev/null 2>&1); echo $?; }
check "relative -S into a missing dir passes through" 0 "$(guard -S nosuchdir/sock ls)"
check "case-changed live dir refused" 97 "$(guard -S "$fake/TMUX-LIVE/default" ls)"
check "case-changed live socket refused" 97 "$(LIVE_SOCK="$fake/other/default" guard -S "$fake/OTHER/DEFAULT" ls)"
rm -rf "$fake"

check "live socket dir unchanged" "$live_before" "$(ls "$LIVE_DIR" 2>/dev/null)"
exit "$fail"
