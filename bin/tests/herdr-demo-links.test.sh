#!/usr/bin/env bash
set -uo pipefail

FLOW="$(cd "$(dirname "$0")/../.." && pwd)"
LINK_MOD="$FLOW/herdr/link-mod"
WT="$FLOW/bin/wt"
TMP="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT

sed -n '1,/^# --- main ---$/p' "$WT" | grep -v '^source .*lib/log\.sh' > "$TMP/wt-funcs.sh"
echo 'log() { :; }' >> "$TMP/wt-funcs.sh"

export HOME="$TMP/home" HERDR_DIR="$TMP/herdr"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t
unset TMUX TMUX_PANE HC_TERMINAL_ID
mkdir -p "$HOME" "$HERDR_DIR/mods"

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

REPO="$TMP/repo"
git init -q -b master "$REPO"
mkdir -p "$REPO/herdr/mods/qboard" "$REPO/herdr/mods/qpanel" "$REPO/herdr/mods/qprefix"
touch "$REPO/herdr/mods/qboard/x" "$REPO/herdr/mods/qpanel/x" "$REPO/herdr/mods/qprefix/x"
git -C "$REPO" add -A
git -C "$REPO" commit -qm init
git -C "$REPO" worktree add -q -b t/demo "$REPO/worktree/demo"
mkdir -p "$REPO/worktree/demo/herdr/mods/qnew"
touch "$REPO/worktree/demo/herdr/mods/qnew/x"
git -C "$REPO" worktree add -q --detach "$TMP/gone"
git -C "$REPO" worktree add -q --detach "$REPO/worktree/demo2"

mods="$HERDR_DIR/mods"
main_mod() { echo "$REPO/herdr/mods/$1"; }
demo_mod() { echo "$REPO/worktree/demo/herdr/mods/$1"; }

ln -s "$(demo_mod qboard)" "$mods/qboard"
ln -s "$TMP/gone/herdr/mods/qpanel" "$mods/qpanel"
git -C "$REPO" worktree remove "$TMP/gone"

out=$("$LINK_MOD" "$(main_mod qboard)" "$mods/qboard")
check "install: demo link kept" "$(demo_mod qboard)" "$(readlink "$mods/qboard")"
check "install: says kept" "kept demo link qboard -> $(demo_mod qboard)" "$out"

"$LINK_MOD" "$(main_mod qpanel)" "$mods/qpanel" >/dev/null
check "install: dangling link relinked to main" "$(main_mod qpanel)" "$(readlink "$mods/qpanel")"

"$LINK_MOD" "$(main_mod qprefix)" "$mods/qprefix" >/dev/null
check "install: missing link made" "$(main_mod qprefix)" "$(readlink "$mods/qprefix")"

before=$(ls -id "$mods/qprefix")
"$LINK_MOD" "$(main_mod qprefix)" "$mods/qprefix" >/dev/null
check "install: correct link left as is" "$before" "$(ls -id "$mods/qprefix")"

ln -sfn "$(main_mod qprefix)" "$mods/qprefix"
"$LINK_MOD" "$(demo_mod qprefix)" "$mods/qprefix" >/dev/null
check "install from worktree: main link replaced" "$(demo_mod qprefix)" "$(readlink "$mods/qprefix")"

mkdir "$mods/real"
"$LINK_MOD" "$(main_mod qboard)" "$mods/real" 2>/dev/null; rc=$?
check "install: real folder refused" 1 "$rc"
check "install: real folder untouched" no "$([ -L "$mods/real" ] && echo yes || echo no)"

ln -s "$(demo_mod qnew)" "$mods/qnew"
ln -s "$REPO/elsewhere" "$mods/other"
ln -s "$REPO/worktree/demo2/herdr/mods/qpanel" "$mods/qdemo2"
out=$(
  cd "$REPO" || exit 9
  # shellcheck disable=SC1091
  source "$TMP/wt-funcs.sh"
  cmd_rm -y -f demo
) 2>&1
check "wt rm: worktree removed" no "$([ -d "$REPO/worktree/demo" ] && echo yes || echo no)"
check "wt rm: demo link back on main" "$(main_mod qboard)" "$(readlink "$mods/qboard")"
check "wt rm: second demo link back on main" "$(main_mod qprefix)" "$(readlink "$mods/qprefix")"
check "wt rm: link to a mod main lacks removed" no "$([ -L "$mods/qnew" ] && echo yes || echo no)"
check "wt rm: unrelated link untouched" "$REPO/elsewhere" "$(readlink "$mods/other")"
check "wt rm: link into a worktree sharing the name prefix untouched" "$REPO/worktree/demo2/herdr/mods/qpanel" "$(readlink "$mods/qdemo2")"
check "wt rm: reports relink" 2 "$(grep -c '^Relinked herdr mod' <<<"$out")"

exit $fail
