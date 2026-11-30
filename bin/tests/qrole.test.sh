#!/usr/bin/env bash
set -uo pipefail
[ -n "${QFLOW_TMUX_ISOLATED:-}" ] || exec "$(dirname "$0")/lib/tmux-isolated" bash "$0" "$@"

QFLOW="$(cd "$(dirname "$0")/../.." && pwd)/.bin/qflow"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
if [ -n "${QROLE_BIN:-}" ]; then
  QFLOW="$QROLE_BIN"
else
  [ -x "$QFLOW" ] || { echo "build first: make build-qflow" >&2; exit 2; }
fi
QROLE=("$QFLOW" role)
export HOME="$T/home"
mkdir -p "$HOME"
unset QROLE_SID CLAUDE_CODE_SESSION_ID
export QROLE_WAIT=1

fail=0
check() {
  if [ "$2" = "$3" ]; then echo "PASS  $1"; else
    echo "FAIL  $1"; echo "  want: $2"; echo "  got:  $3"; fail=1
  fi
}

SESS="$HOME/.claude/sessions"
STATE="$HOME/.local/state/qrole"
mkdir -p "$SESS"
MYSTART=$(TZ=UTC ps -o lstart= -p $$ | tr -s ' ' | sed 's/^ //;s/ $//')
( : ) & DEAD=$!
wait "$DEAD"

seed_live() { # $1=sid $2=name [$3=updatedAt]
  printf '{"pid":%s,"sessionId":"%s","name":"%s","procStart":"%s","updatedAt":%s}\n' \
    "$$" "$1" "$2" "$MYSTART" "${3:-1}" > "$SESS/live-$1.json"
}
seed_dead() { # $1=sid $2=name [$3=file tag]
  printf '{"pid":%s,"sessionId":"%s","name":"%s","procStart":"%s","updatedAt":1}\n' \
    "$DEAD" "$1" "$2" "$MYSTART" > "$SESS/dead-${3:-$1}.json"
}
run() { # $1=sid, rest=args; sets OUT ERR RC
  local sid=$1
  shift
  OUT=$(QROLE_SID="$sid" "${QROLE[@]}" "$@" 2> "$T/err")
  RC=$?
  ERR=$(cat "$T/err")
}
gget() { jq -r "$2" "$STATE/groups/$1.json"; }
mget() { jq -r "$2" "$STATE/members/$1.json"; }
has() { case "$2" in *"$1"*) echo yes ;; *) echo no ;; esac; }

seed_live a1 alice
run a1 lead acme
check "lead with no group file prints leader acme" "leader acme" "$OUT"
check "group file carries schema v1" "1" "$(gget acme .v)"
check "group file names caller" "a1" "$(gget acme .leader_sid)"

seed_live b1 bob
run b1 lead acme
check "second lead over live leader exits 1" 1 "$RC"
check "refusal mentions --force" yes "$(has --force "$ERR")"

seed_dead d3 dead3
run d3 lead g3
run e3 lead g3
check "lead over dead leader succeeds" "0 leader g3" "$RC $OUT"

seed_live l4 lead4
run l4 lead g4
run f4 lead g4 --force
check "--force over live leader succeeds" "0 f4" "$RC $(gget g4 .leader_sid)"

seed_live l5 lead5
run l5 lead g5
run f5 follow g5
run f5 leader
check "follower sees the leader name" "0 lead5" "$RC $OUT"

seed_dead d6 dead6
run d6 lead g6
run f6 follow g6
run f6 leader
check "leader with dead leader exits 1" 1 "$RC"

seed_live l7 old7
run l7 lead g7
run f7 follow g7
run l7 handoff l7 n7
check "handoff of leader prints role and group" "0 leader g7" "$RC $OUT"
check "handoff moves member and sets via" "gone leader n7 handoff" \
  "$([ -f "$STATE/members/l7.json" ] && echo present || echo gone) $(mget n7 .role) $(gget g7 .leader_sid) $(gget g7 .via)"
run x7 lead g7
check "lead refused during grace" 1 "$RC"
seed_live n7 new7
run f7 leader
check "follower sees new leader once live" "0 new7" "$RC $OUT"

mkdir -p "$STATE/groups"
printf '{"rev":5,"leader_sid":"n8","since":%s,"via":"handoff"}\n' "$(($(date +%s) - 61))" > "$STATE/groups/g8.json"
run x8 lead g8
check "lead after grace expired succeeds" "0 x8" "$RC $(gget g8 .leader_sid)"

seed_dead s9 stale9 first9
seed_live s9 fresh9
run l9 lead g9
printf '{"rev":1,"leader_sid":"s9","since":1,"via":"lead"}\n' > "$STATE/groups/g9.json"
run f9 follow g9
run f9 leader
check "same sid in two files, one live, is live" "0 fresh9" "$RC $OUT"

printf '{"pid":%s,"sessionId":"s10","name":"reused10","procStart":"Mon Jan 1 00:00:00 2001","updatedAt":1}\n' "$$" > "$SESS/reuse-s10.json"
printf '{"rev":1,"leader_sid":"s10","since":1,"via":"lead"}\n' > "$STATE/groups/g10.json"
run f10 follow g10
run f10 leader
check "pid alive with procStart mismatch is dead" 1 "$RC"

seed_live l11 old11
run l11 lead g11
run l11 handoff l11 n11
snap1="$(cat "$STATE"/groups/g11.json "$STATE"/members/*.json | sort)"
run l11 handoff l11 n11
check "handoff rerun succeeds" "0 leader g11" "$RC $OUT"
check "handoff rerun leaves state the same" "$snap1" "$(cat "$STATE"/groups/g11.json "$STATE"/members/*.json | sort)"

seed_live l12 lead12
run l12 lead g12
run f12 follow g12
gsnap=$(cat "$STATE/groups/g12.json")
run x handoff f12 n12
check "handoff of follower moves member" "0 follower g12 gone" \
  "$RC $(mget n12 .role) $(mget n12 .group) $([ -f "$STATE/members/f12.json" ] && echo present || echo gone)"
check "handoff of follower leaves group file untouched" "$gsnap" "$(cat "$STATE/groups/g12.json")"

run x handoff nobody1 nobody2
check "handoff of unknown sid prints none" "0 none" "$RC $OUT"

seed_live l14 lead14
run l14 lead g14
seed_live fa14 fa
seed_dead fb14 fb
seed_live fc14 fc
run fa14 follow g14
run fb14 follow g14
run fc14 follow other14
run l14 followers
check "followers lists live and dead of the group only (first 3 columns)" \
  "$(printf 'fa\tlive\tfa14\nfb\tdead\tfb14')" "$(cut -f1-3 <<<"$OUT")"
check "followers without registry status or task: dash, dash, dash, no ask" "$(printf '%s\n' '-	-	-	')" "$(cut -f4-7 <<<"$OUT" | head -1)"
seed_live lls leadls
run lls lead gls
seed_live fals falsn
seed_dead fbls fblsn
run fals follow gls
run fbls follow gls
seed_live mls mallory
run mls lead gls2
run mls lead gls --force
OUT=$(QROLE_SID='' CLAUDE_CODE_SESSION_ID='' "${QROLE[@]}" ls gls 2>&1); RC=$?
check "ls needs no session or role" 0 "$RC"
check "ls group: live members only, current leader first, deposed leader dropped" \
  "$(printf 'gls\tleader\tmallory\tmls\ngls\tfollower\tfalsn\tfals')" "$(cut -f1-4 <<<"$OUT")"
run zz ls
check "ls with no group spans groups" "g14 gls " "$(cut -f1 <<<"$OUT" | grep -E '^(g14|gls)$' | sort -u | tr '\n' ' ')"
run zz ls 'bad/name'
check "ls bad group name exits 2" 2 "$RC"

nowms=$(( $(date +%s) * 1000 ))
seed_status() { # $1=sid $2=name $3=status $4=statusUpdatedAt(ms)
  printf '{"pid":%s,"sessionId":"%s","name":"%s","procStart":"%s","updatedAt":1,"status":"%s","statusUpdatedAt":%s}\n' \
    "$$" "$1" "$2" "$MYSTART" "$3" "$4" > "$SESS/live-$1.json"
}
mk_ask() { # $1=sid $2=ts(ms) $3=message
  mkdir -p "$STATE/asks"
  printf '{"ts":%s,"type":"permission_prompt","message":"%s"}\n' "$2" "$3" > "$STATE/asks/$1.json"
}
seed_live l17 lead17
run l17 lead g17
seed_status fa17 fa busy $(( nowms - 180000 ))
run fa17 follow g17
run l17 followers
check "followers shows status and age" "busy 3m" "$(cut -f4,5 <<<"$OUT" | tr '\t' ' ')"
check "followers has empty ask without ask file" "" "$(cut -f7 <<<"$OUT")"
mk_ask fa17 $(( nowms - 200000 )) "old ask"
run l17 followers
check "ask older than busy is hidden" "" "$(cut -f7 <<<"$OUT")"
seed_status fa17 fa busy $(( nowms - 180000 ))
mk_ask fa17 $(( nowms - 10000 )) "needs approval"
run l17 followers
check "ask newer than busy is shown" "needs approval" "$(cut -f7 <<<"$OUT")"
seed_status fa17 fa waiting $(( nowms - 5000 ))
mk_ask fa17 $(( nowms - 6000 )) "waiting ask"
run l17 followers
check "ask shown while waiting" "waiting	waiting ask" "$(cut -f4,7 <<<"$OUT")"
seed_status fa17 fa idle $(( nowms - 1000 ))
mk_ask fa17 $(( nowms - 6000 )) "answered ask"
run l17 followers
check "ask older than idle is hidden" "" "$(cut -f7 <<<"$OUT")"
run fa17 none
check "none removes the ask file" gone "$([ -f "$STATE/asks/fa17.json" ] && echo present || echo gone)"

run l15 lead g15
run l15 follow g15x
check "leader runs follow exits 1" 1 "$RC"
run f15 follow g15
run f15 lead g15x
check "follower runs lead of another group exits 1" 1 "$RC"
run f15 lead
check "follower takes its own group with no arg" "0 leader g15" "$RC $OUT"
check "promoted follower owns the group" "f15 leader" "$(gget g15 .leader_sid) $(mget f15 .role)"
seed_live l15b lead15b
run l15b lead g15b
run f15b follow g15b
run f15b lead g15b
check "follower lead over live leader exits 1" 1 "$RC"
run f15b lead g15b --force
check "follower --force over live leader succeeds" "0 f15b" "$RC $(gget g15b .leader_sid)"

seed_live l16 lead16
seed_live m16 mover16
run l16 lead g16
run m16 lead g16 --force
check "force over a live leader keeps its member file" "leader g16" "$(mget l16 '"\(.role) \(.group)"')"
run l16 followers
check "deposed leader followers exits 1 naming the new leader" "1 yes" "$RC $(has 'now led by mover16' "$ERR")"
run l16 handoff l16 n16
check "handoff of a deposed leader drops the role" "0 none no m16" \
  "$RC $OUT $([ -f "$STATE/members/n16.json" ] && echo yes || echo no) $(gget g16 .leader_sid)"
run l16 none
check "none by non-owner leaves the group" "m16 gone" \
  "$(gget g16 .leader_sid) $([ -f "$STATE/members/l16.json" ] && echo present || echo gone)"
rev16=$(gget g16 .rev)
run m16 none
check "none by owner clears leader_sid, keeps file, bumps rev" "yes  yes" \
  "$([ -f "$STATE/groups/g16.json" ] && echo yes || echo no) $(gget g16 .leader_sid) $([ "$(gget g16 .rev)" -gt "$rev16" ] && echo yes || echo no)"

seed_live l31 lead31
seed_live f31 fol31
run l31 lead g31
run f31 follow g31
run l31 lead g31x
check "leader with live followers cannot switch group" "1 yes" "$RC $(has fol31 "$ERR")"
seed_live m31 mover31
run m31 lead g31 --force
run l31 none
check "deposed leader drops its role without -f" "0 none m31" "$RC $OUT $(gget g31 .leader_sid)"
jq '.since = 1' "$STATE/members/f31.json" > "$T/f31" && mv "$T/f31" "$STATE/members/f31.json"
run f31 handoff f31 f31new
check "handoff restarts since, so prune spares the booting session" yes \
  "$([ "$(mget f31new .since)" -gt 1 ] && echo yes || echo no)"

seed_live l18 lead18
seed_live fa18 fa18n
seed_dead fb18 fb18n
run l18 lead g18
run fb18 follow g18
run l18 none
check "leader with only dead followers drops" "0 none" "$RC $OUT"
run l18 lead g18
run fa18 follow g18
run l18 none
check "leader with a live follower refuses" "1 leader" "$RC $(mget l18 .role)"
check "refusal names the group, count and follower" "1" "$(grep -c 'leader of g18 with 1 live followers (fa18n). Leave anyway: qflow role none -f' <<<"$ERR")"
run l18 none -f
check "none -f drops a leader with live followers" "0 none" "$RC $OUT"
run fa18 none
check "follower none unchanged" "0 none" "$RC $OUT"

run a1 lead 'bad/name'
check "bad group name exits 2" 2 "$RC"
OUT=$(env -u QROLE_SID -u CLAUDE_CODE_SESSION_ID "${QROLE[@]}" show 2>/dev/null)
check "no session id exits 2" 2 "$?"

seed_live p19 p19
seed_live q19 q19
QROLE_SID=p19 "${QROLE[@]}" lead g19 >/dev/null 2>&1 & pp=$!
QROLE_SID=q19 "${QROLE[@]}" lead g19 >/dev/null 2>&1 & pq=$!
wait "$pp"; rp=$?
wait "$pq"; rq=$?
ok=0; [ "$rp" = 0 ] && ok=$((ok + 1)); [ "$rq" = 0 ] && ok=$((ok + 1))
other=$rp; [ "$rp" = 0 ] && other=$rq
check "two leads on a free group: exactly one wins" "1 yes" \
  "$ok $([ "$other" = 1 ] || [ "$other" = 4 ] && echo yes || echo no)"

mkdir -p "$STATE/groups"
lock20="$STATE/groups/g20.json.lock"
bash -c 'exec 9>"$1"; flock -x 9; exec sleep 30' _ "$lock20" & holder=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do flock -x -n "$lock20" true 2>/dev/null || break; sleep 0.2; done
held=$(flock -x -n "$lock20" true 2>/dev/null && echo free || echo held)
kill "$holder"; wait "$holder" 2>/dev/null
run a20 lead g20
check "lock held by a killed process does not block lead" "held 0" "$held $RC"

seed_live s27 switcher
run s27 lead g27a
run s27 lead g27b
check "leader switching groups frees the old one" " s27 leader g27b" \
  "$(gget g27a .leader_sid) $(gget g27b .leader_sid) $(mget s27 '"\(.role) \(.group)"')"

seed_dead d26 dead26
run d26 lead g26
run e26 lead g26
check "takeover removes the dead leader's member file" "0 gone" \
  "$RC $([ -f "$STATE/members/d26.json" ] && echo kept || echo gone)"

mkdir -p "$T/repo"
git -C "$T/repo" init -q
git -C "$T/repo" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
git -C "$T/repo" worktree add -q "$T/wt1" -b side
OUT1=$(cd "$T/repo" && QROLE_SID=r1 "${QROLE[@]}" lead)
OUT2=$(cd "$T/wt1" && QROLE_SID=r1 "${QROLE[@]}" lead)
check "default group is the same in repo and worktree" "leader repo leader repo" "$OUT1 $OUT2"

mkdir -p "$STATE/groups" "$STATE/members"
echo '{not json' > "$STATE/groups/corrupt.json"
before=$(cat "$STATE/groups/corrupt.json")
run c1 lead corrupt
check "corrupt group file: lead exits 2" "2 yes" "$RC $(has 'corrupt state file' "$ERR")"
check "corrupt group file is left unchanged" "$before" "$(cat "$STATE/groups/corrupt.json")"
echo '{not json' > "$STATE/members/cm1.json"
run cm1 show
check "corrupt member file: show exits 2" "2 yes" "$RC $(has 'corrupt state file' "$ERR")"
rm -f "$STATE/members/cm1.json" "$STATE/groups/corrupt.json"

old=$(( $(date +%s) - 100000 ))
mk_member() {
  printf '{"rev":1,"v":1,"role":"follower","group":"gp","since":%s}\n' "$2" > "$STATE/members/$1.json"
}
mk_member pold "$(( $(date +%s) - 1000000 ))"
mk_member pyoung "$old"
mk_member plive "$(( $(date +%s) - 1000000 ))"
mk_member pleader "$(( $(date +%s) - 1000000 ))"
seed_dead pold dead
seed_dead pyoung dead
seed_live plive live
printf '{"rev":1,"v":1,"leader_sid":"pleader","since":1,"via":"handoff"}\n' > "$STATE/groups/gp.json"
mk_ask pold 1 "stale"
run x prune
pf() { [ -f "$STATE/members/$1.json" ] && echo kept || echo gone; }
check "prune output" "pruned pold" "$OUT"
check "prune: old dead gone, young dead / live / group leader kept" "0 gone kept kept kept" \
  "$RC $(pf pold) $(pf pyoung) $(pf plive) $(pf pleader)"

check "prune removes the ask file" gone "$([ -f "$STATE/asks/pold.json" ] && echo present || echo gone)"

HOOK="$(cd "$(dirname "$0")/../.." && pwd)/claude/hooks/follower-ask-record.cjs"
hook() { echo "{\"session_id\":\"$1\",\"notification_type\":\"${3:-permission_prompt}\",\"message\":\"$2\"}" | node "$HOOK"; }
rm -rf "$STATE/asks"
mk_member hf 1
sed -i 's/"v":1,"role":"follower"/"v":1,"role":"follower"/' "$STATE/members/hf.json"
printf '{"rev":1,"v":1,"role":"leader","group":"gh","since":1}\n' > "$STATE/members/hl.json"
hook hl "leader msg"
hook nobody "nobody msg"
check "hook: non-follower writes nothing" "no" "$([ -d "$STATE/asks" ] && echo yes || echo no)"
hook hf "follower msg"
check "hook: follower writes ask" "permission_prompt follower msg" "$(jq -r '"\(.type) \(.message)"' "$STATE/asks/hf.json")"
hook hf "Claude is waiting for your input" idle_prompt
check "hook: idle_prompt keeps the earlier ask" "permission_prompt follower msg" "$(jq -r '"\(.type) \(.message)"' "$STATE/asks/hf.json")"
check "hook: no tmp left behind" 1 "$(ls "$STATE/asks" | wc -l | tr -d ' ')"

exit $fail
