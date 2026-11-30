#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

SCRIPT="$(cd "$(dirname "$0")/.." && pwd)/check-copy"
ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
fail=0
UP=.. T=tmux C=claude U=Use""rs M=dummyco

mkdir -p "$ROOT/tmux" "$ROOT/claude/skills" "$ROOT/local/dir"
touch "$ROOT/tmux/Makefile" "$ROOT/claude/skills/x" "$ROOT/local/dir/x"
git -C "$ROOT" init -q
git -C "$ROOT" add tmux claude
export QMUX_CONFIG="$ROOT/config.toml"
printf '[check_copy]\ndeny = ["%s", "acme-[0-9]+", "zz-"]\n' "$M" > "$QMUX_CONFIG"

check() { # name want-exit content [path-in-flow] [allow-line] [untracked-file-with-personal-value]
  local name="$1" want="$2" content="$3" path="${4:-a/b/file.txt}"
  rm -rf "$ROOT/flow"
  git -C "$ROOT" rm -rq --cached --ignore-unmatch flow
  mkdir -p "$ROOT/flow/a/b" "$ROOT/flow/a/assets" "$ROOT/flow/a/b/fixtures"
  touch "$ROOT/flow/a/assets/x.png"
  [[ -n "${5:-}" ]] && printf '# why\n%s\n' "$5" > "$ROOT/flow/.check-copy-allow"
  printf '%s\n' "$content" > "$ROOT/flow/$path"
  git -C "$ROOT" add flow
  [[ -n "${6:-}" ]] && printf "see /$U/x\n" > "$ROOT/flow/$6"
  local out got
  out="$("$SCRIPT" "$ROOT/flow" 2>&1)"; got=$?
  if [[ "$got" == "$want" ]]; then echo "ok   $name"; else echo "FAIL $name (exit $got, want $want): $out"; fail=1; fi
}

check "clean file"                 0 "plain text"
check "home path"                  1 "see /$U/x/y"
LOGNAME=qtester USER=qtester check "linux home of the login" 1 "see /home/qtester/src"
LOGNAME=qtester USER=qtester check "linux home of another user" 0 "see /home/u/src"
check "denied word"                1 "https://$M.slack.com/x"
check "denied word any case"       1 "see ${M^}-Org"
check "denied regex"               1 "fixes ACME-42"
check "denied word inside a word"  0 "${M}s and x${M}"
check "denied word ending in -"    1 "see zz-1"
check "denied word in fixtures"    1 "$M" "a/b/fixtures/snap.json"
check "personal in fixtures"       1 "/$U/x" "a/b/fixtures/snap.json"
check "path in fixtures not checked" 0 "see $T/Makefile" "a/b/fixtures/snap.json"
check "../ inside flow"            0 'include_bytes!("../../assets/x.png")'
check "../ leaves flow"            1 "source $UP/$UP/$UP/$T/x"
check "dirname ../ stays inside"   0 "DIR=\"\$(dirname \"\$0\")/$UP/$UP\""
check "dirname ../ leaves flow"    1 "DIR=\"\$(dirname \"\$0\")/$UP/$UP/$UP\""
check "brace ../ leaves flow"      1 "cd \"\${DIR}/$UP/$UP/$UP/x\""
check "var ../ leaves flow"        1 "cd \$DIR/$UP/$UP/$UP/x"
check "var ../ always flagged"     1 "cd \$DIR/$UP/$UP"
check "var ../ allowlisted"        0 "cd \$DIR/$UP/$UP" "a/b/file.txt" "a/b/file.txt $UP/$UP"
check "repo path next to flow"     1 "see $T/Makefile"
check "repo dir next to flow"      1 "$C/skills/x has the flags"
check "prose with slash"           0 'a claude/codex card'
check "home dotdir"                0 'X="$HOME/.claude/sessions"'
check "path inside flow"           0 'see a/assets for icons'
check "allowlisted path"           0 "see $T/Makefile" "a/b/file.txt" "a/b/file.txt $T/Makefile"
check "allowlist other file"       1 "see $T/Makefile" "a/b/file.txt" "a/c.txt $T/Makefile"
check "url"                        0 'https://github.com/tmux/Makefile'
check "untracked file scanned"     1 "plain text" "a/b/file.txt" "" "a/b/local.md"
check "ignored file not scanned"   0 "a/b/local.md" ".gitignore" "" "a/b/local.md"
check "untracked target not a path" 0 "see local/dir/x"

QMUX_CONFIG="$ROOT/none.toml" check "no config, no deny list" 0 "https://$M.slack.com/x"
printf '[card]\nx = 1\n' > "$QMUX_CONFIG"
check "config without deny list"   0 "https://$M.slack.com/x"
for bad in 'deny = "ab"' 'deny = ["x", ""]' 'deny = ["("]' 'deny = ['; do
  printf '[check_copy]\n%s\n' "$bad" > "$QMUX_CONFIG"
  check "bad deny config: $bad" 1 "plain text"
done

exit "$fail"
