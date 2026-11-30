# GitHub watcher

The `serve` daemon keeps PR and Actions state for every live worktree branch fresh without forking `gh` on each poll, and writes every change as an event other tools can wait on.

## Flow

```
reloadTree ──▶ prefetchGHPR(refs) ──▶ ghPoller.setRefs   (live branch set)

ghPoller.run  (5s tick, or a kick when a new branch shows up)
  ├─ GET /notifications?all=true          If-Modified-Since, paced by X-Poll-Interval (60s)
  │     new thread in repo R ──▶ every live ref in R is due now
  └─ due refs (4 workers), per ref:
        pulls?head=owner:branch&state=all  ─┐
        commits/SHA/check-runs              │  all conditional (ETag);
        commits/SHA/status                  │  unchanged = 304, no quota
        pulls/N/reviews                     │
        pulls/N/comments  (inline)          │
        issues/N/comments                   │
        actions/runs?head_sha=SHA          ─┘
        diff against the previous state ──▶ gh-events.jsonl
        ghCache entry (sidebar card)    ──▶ requestReload when the summary changed
```

## Pacing

| PR state | Next poll |
|----------|-----------|
| open, checks pending or a run not completed | 30s |
| open, no checks yet, head pushed under 3m ago (CI not started) | 30s |
| open, idle / merged / closed | `gh_cache_ttl` (5m) |
| no PR for the branch, or not a GitHub remote | `gh_cache_ttl` x 6 |
| fetch error | 1m |
| any of the above while a `gh-wait` client watches it | at most 30s (your own comments raise no notification) |

A notification in the PR's repo cuts any of these short, so the 5m idle interval only bounds how stale a change can get when notifications miss it.

## Files (state dir, `~/.local/state/tmux-sidebar/`)

| File | Content |
|------|---------|
| `gh-events.jsonl` | one JSON event per line, `id` strictly increasing (unix nanos), rotated at 1MB, keeps `.1` and `.2`. A failed append keeps the previous state and retries the poll in 1m, so the change is not lost. Readers scan `.2`, `.1`, live and rescan from their old cursor when the live inode changed during the pass |
| `gh-watch-state.json` | last seen state per `root\tbranch`: PR number, state, head/merge sha, checks, review, run states (with trigger event), the review and inline comment ids seen (a set, not a max: GitHub gives a review its id when it is started, so a late submit can sit below a newer bot review), max seen issue comment id. Survives restarts, so a restart does not re-baseline and drop changes |
| `gh-cache.json` | the sidebar card summary (unchanged format, plus `st`) |

## Events

`kind` is one of:

| kind | Fields |
|------|--------|
| `state` | `from`/`to` among `none`, `open`, `closed`, `merged`; `sha` = merge sha on merge |
| `push` | `from`/`to` head sha |
| `checks` | `from`/`to` among `none`, `pending`, `failed`, `passed`; `failed`, `pending` names |
| `review` | `type` (approved, changes_requested, commented, dismissed), `author`, `body`, `url` |
| `comment` | `type` (`inline` or `issue`), `author`, `body`, `path`, `line`, `url` |
| `run` | `workflow`, `run_id`, `event` (trigger: `push`, `pull_request`, ...), `from`/`to` as `status/conclusion`, `url`; `log_tail` on a failed run (`failure`, `timed_out`, `startup_failure`; at most 3 per poll): from `gh run view --log-failed` with the timestamp and step columns cut and the post-job cleanup after the last `##[error]` dropped, up to 60 failure lines (`--- FAIL` and `panic:` with the next 5 lines, `FAIL`, `##[error]`), `...`, then the last 20 lines; with no failure line, the last 80 lines |

Every event carries `repo`, `pr`, `branch`, `sha`, `ts`. The first poll of a branch is a baseline and emits nothing.

A line can exceed 64KB (long comment bodies, log tails): readers must raise `bufio.Scanner`'s buffer.

## Card badge and notifications

Worktree branches only (refs with a root); `gh-wait` client targets never alert and never touch the card.

- The card's PR line adds `merged` once the PR is merged, and `· new comment` / `· N new comments` for comments and non-empty reviews by others since the pane was last focused. The count lives in `gh-cache.json` (`unread`) and is cleared when tmux focus lands on a pane whose repo root and branch match (the daemon's focus socket; loadTree keeps the pane to cache key map).
- Your own comments and reviews never count or alert. The login comes from `GET /user`, fetched once on the first poll with events.
- macOS notification (`osascript display notification`, title and body passed as argv, never spliced into the script) per event kind: `ci_failed` (checks moved to failed), `changes_requested`, `approved`, `merged`, `comment`. Switches live in `[github.notify]`; default on for `ci_failed`, `changes_requested`, `merged`. At most one per repo, PR and kind every 5m, in memory, so a daemon restart can repeat one.
- No notification while a `gh-wait` client covers the PR: the waiting Claude session reports it. The badge still counts.
- Post-merge runs on the merge sha are not polled for worktree refs, so their failures do not alert. `gh-wait --follow-merge` covers them.

## `gh-wait`

`qflow gh-wait` is the consumer side: one blocking call per wait, used through the `gh-watch` skill, which has the flags, output and recipes.

```
gh-wait --pr N | --branch B | --sha S | --run ID
  resolve target once (GET pulls/N, actions/runs/ID, commits/REF)
  dial daemon.sock, first frame {"t":"gh_watch","d":{"targets":[...],"keep_state":<--since given>}}
    ack gh_watch_ok ──▶ daemon source:
        ghPoller.setWatcher: target joins the poll set (skipped when a worktree ref
        already covers the same repo+branch), polled now, dropped on disconnect
        tail gh-events.jsonl (+ .1 .2) from the cursor, read gh-watch-state.json
    no socket / no ack (older daemon) ──▶ poll source:
        same fetchPR / fetchSHA + diffPRState in-process every 30s; first poll replays
        gh-events.jsonl from the cursor and diffs from a state-file entry under 10m old;
        writes neither the event log nor the state file
```

- Targets: a PR is watched by number (`pulls/N`, so fork PRs and branches with several PRs work; rest of `fetchPR` reused); a sha or run as `repo + sha` (`actions/runs?head_sha=` only, same forward-only run merge). A PR target is skipped while a worktree ref already polled that PR number. Client target state keys are `gh:<repo>\t#<n>` and `gh:<repo>\t@<sha>` (a `{repo, branch}` target from an older `gh-wait` still works, keyed `gh:<repo>\t<branch>`); client targets never write `gh-cache.json`. A target whose state is over 10m old starts from a fresh baseline (unless another client keeps it polled), so a stale state never floods a new wait with old changes; a fresher state is kept, so changes since that poll (a daemon re-exec) still reach the log. A `--since` wait sends `keep_state`, which keeps the state at any age, so comments and reviews posted while nobody watched reach the log on its first poll. A target's state is dropped while a worktree ref covers it. State is saved right after each poll that logged events.
- Startup: replay events after `--since`, then check state conditions only on a poll of the target newer than the registration, so a just-pushed head is not judged by the previous head's checks.
- GitHub unreachable: daemon source exits `error` when it sees no new poll of the target for 3m (healthy watched targets poll every 30s). The 3m runs on `gh-wait`'s monotonic clock, which stops while the Mac sleeps, so a laptop sleep is not a dead daemon; poll source exits `error` after 3 failed fetches in a row. So `timeout` always means GitHub answered and nothing matched.
- `--follow-merge`: `runs-done` / `run-failed` are held until the PR merges and the target moves to the merge sha; the head's own runs never end the wait. After the move, `pull_request` runs are ignored: a fast-forward merge keeps the PR head as the merge sha, and `actions/runs?head_sha=` returns the PR's runs too.
- `--sha` / `--run` targets only see runs, so `--until` takes only `any`, `runs-done`, `run-failed` there; anything else is an error, not a wait until timeout. `-h` prints usage.
- The UDS frame is additive: `protoVersion` is unchanged, and an older daemon closes the conn on the unknown first frame, which sends `gh-wait` to the poll source.
- Daemon re-exec mid-wait: the conn drops, `gh-wait` redials for up to 10s (cursor kept), then falls back to polling.

## Details

- Token: `gh auth token` once, re-read on a 401. Never logged.
- Rate limit: the token's 5000/h budget is shared with your own `gh` use. When `X-RateLimit-Remaining` drops under 200 (304s carry the header too), or on a 403/429 with `Retry-After` or `Remaining: 0`, the client sends no request until `Retry-After` / `X-RateLimit-Reset` (1m when neither is given) and logs `gh: rate limit, pausing requests until HH:MM:SS` once. Calls in the pause fail fast, so polls retry in 1m and `gh-wait` ends with `error` after its usual 3m.
- A `gh-wait` that registers while its target is mid-poll gets a fresh poll right after that one ends, not after the next interval.
- Paging: reviews and issue comments come oldest first, so a full page of 100 fetches the next page (up to 10 pages); each page has its own ETag, so unchanged pages stay `304`. Inline comments use `direction=desc` and read page 1 only.
- Stale replicas: GitHub sometimes answers from a lagging replica (measured: `actions/runs?head_sha=` returned 0 runs in 1 of 8 calls while the other 7 returned 7). So state only moves forward on the same head sha: a run missing from a reply is kept, a run only advances queued -> in_progress -> completed unless `run_attempt` grows (re-run), checks never drop back to `none`, and an empty PR list for a branch that had a PR is a transient error.
- `actions/runs?branch=` ETags flip between two values across GitHub replicas; the client keeps the last two ETags per URL and sends both in `If-None-Match`.
- Checks merge check runs and legacy commit statuses, the same set `gh pr view` showed. Zero of both is `none`, never `passed`: right after a push GitHub has not created any check yet.
- Review decision is derived from REST (latest APPROVED / CHANGES_REQUESTED / DISMISSED per reviewer; `review_required` when reviewers are requested and none decided). GraphQL's `reviewDecision` is not available over REST.
- Stats: `gh: requests 200=N 304=N err=N refs=N` in `sidebar-go.log` every 10 minutes.
- Errors in `sidebar-go.log`: a failed poll of a target a `gh-wait` watches, a failed event append, a failed state save. Failed polls of unwatched refs go to the debug log only.
- `[github] poll = false` in the config falls back to one `gh pr view` fork per branch.
