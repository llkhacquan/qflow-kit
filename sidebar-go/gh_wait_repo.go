package main

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

const ghRepoMaxOpen = 100

type ghRepoPR struct {
	Number   int    `json:"pr"`
	Title    string `json:"title"`
	Updated  string `json:"updated"`
	Head     string `json:"head"`
	Comments int    `json:"comments"`
	Reviews  int    `json:"reviews"`
	Checks   string `json:"checks,omitempty"`
	State    string `json:"state,omitempty"`
}

type ghRepoSnapshot map[string]map[int]ghRepoPR

type ghRepoKey struct {
	Repo string
	PR   int
}

type ghRepoChange struct {
	Repo    string   `json:"repo"`
	PR      int      `json:"pr"`
	Title   string   `json:"title"`
	Reasons []string `json:"reasons"`
	Head    string   `json:"head,omitempty"`
}

func ghChecksTerminal(s string) bool { return s == "SUCCESS" || ghChecksBad(s) }
func ghChecksBad(s string) bool      { return s == "FAILURE" || s == "ERROR" }

func ghRepoPRReasons(prev, cur ghRepoPR) []string {
	var out []string
	if cur.Head != prev.Head {
		out = append(out, "head")
	}
	if cur.Comments > prev.Comments {
		out = append(out, "comment")
	}
	if cur.Reviews > prev.Reviews {
		out = append(out, "review")
	}
	if ghChecksTerminal(cur.Checks) && (cur.Checks != prev.Checks || cur.Head != prev.Head) {
		out = append(out, "checks-done")
		if ghChecksBad(cur.Checks) {
			out = append(out, "checks-failed")
		}
	}
	if len(out) == 0 && cur.Updated != prev.Updated {
		out = append(out, "updated")
	}
	return out
}

func diffGHRepoSnapshots(prev, cur ghRepoSnapshot) (changes []ghRepoChange, gone []ghRepoKey) {
	for _, repo := range slices.Sorted(maps.Keys(cur)) {
		before, ok := prev[repo]
		if !ok {
			continue
		}
		now := cur[repo]
		for _, n := range slices.Sorted(maps.Keys(now)) {
			p := now[n]
			reasons := []string{"opened"}
			if old, ok := before[n]; ok {
				reasons = ghRepoPRReasons(old, p)
			}
			if len(reasons) > 0 {
				changes = append(changes, ghRepoChange{Repo: repo, PR: n, Title: p.Title, Reasons: reasons, Head: p.Head})
			}
		}
		for _, n := range slices.Sorted(maps.Keys(before)) {
			if _, ok := now[n]; !ok {
				gone = append(gone, ghRepoKey{repo, n})
			}
		}
	}
	return changes, gone
}

type ghRepoSource interface {
	snapshot(ctx context.Context) (ghRepoSnapshot, error)
	closedStates(ctx context.Context, keys []ghRepoKey) (map[ghRepoKey]ghRepoPR, error)
}

type ghRepoQuerySource struct {
	client   *ghClient
	repos    []string
	noDrafts bool
}

// ghRepoVars declares only repos where keep is true: GitHub rejects a query with an unused variable.
func ghRepoVars(repos []string, keep func(repo string) bool) (decl string, vars map[string]any) {
	vars = map[string]any{}
	var parts []string
	for i, r := range repos {
		if keep != nil && !keep(r) {
			continue
		}
		owner, name, _ := strings.Cut(r, "/")
		vars[fmt.Sprintf("o%d", i)], vars[fmt.Sprintf("n%d", i)] = owner, name
		parts = append(parts, fmt.Sprintf("$o%d: String!, $n%d: String!", i, i))
	}
	return strings.Join(parts, ", "), vars
}

type ghGQLPull struct {
	Number     int    `json:"number"`
	Title      string `json:"title"`
	State      string `json:"state"`
	IsDraft    bool   `json:"isDraft"`
	UpdatedAt  string `json:"updatedAt"`
	HeadRefOid string `json:"headRefOid"`
	Comments   struct {
		TotalCount int `json:"totalCount"`
	} `json:"comments"`
	Reviews struct {
		TotalCount int `json:"totalCount"`
	} `json:"reviews"`
	Commits struct {
		Nodes []struct {
			Commit struct {
				StatusCheckRollup *struct {
					State string `json:"state"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
}

// one query for every repo: cost 2 points for acme (49 open) + widgets (14 open), 21.9 KB; REST needs a checks call per PR per poll
func (s *ghRepoQuerySource) snapshot(ctx context.Context) (ghRepoSnapshot, error) {
	decl, vars := ghRepoVars(s.repos, nil)
	var q strings.Builder
	fmt.Fprintf(&q, "query(%s) {", decl)
	for i := range s.repos {
		fmt.Fprintf(&q, ` r%d: repository(owner: $o%d, name: $n%d) { pullRequests(states: OPEN, first: %d) { totalCount nodes {
			number title isDraft updatedAt headRefOid comments { totalCount } reviews { totalCount }
			commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } } }`, i, i, i, ghRepoMaxOpen)
	}
	q.WriteString("}")
	var data map[string]struct {
		PullRequests struct {
			TotalCount int         `json:"totalCount"`
			Nodes      []ghGQLPull `json:"nodes"`
		} `json:"pullRequests"`
	}
	if err := s.client.graphql(ctx, q.String(), vars, &data); err != nil {
		return nil, err
	}
	out := ghRepoSnapshot{}
	for i, repo := range s.repos {
		prs := data[fmt.Sprintf("r%d", i)].PullRequests
		if prs.TotalCount > ghRepoMaxOpen {
			return nil, fmt.Errorf("%s has %d open PRs; repo mode sees at most %d", repo, prs.TotalCount, ghRepoMaxOpen)
		}
		m := make(map[int]ghRepoPR, len(prs.Nodes))
		for _, p := range prs.Nodes {
			if s.noDrafts && p.IsDraft {
				continue
			}
			pr := ghRepoPR{Number: p.Number, Title: p.Title, Updated: p.UpdatedAt, Head: p.HeadRefOid, Comments: p.Comments.TotalCount, Reviews: p.Reviews.TotalCount}
			if n := p.Commits.Nodes; len(n) > 0 && n[0].Commit.StatusCheckRollup != nil {
				pr.Checks = n[0].Commit.StatusCheckRollup.State
			}
			m[p.Number] = pr
		}
		out[repo] = m
	}
	return out, nil
}

func (s *ghRepoQuerySource) closedStates(ctx context.Context, keys []ghRepoKey) (map[ghRepoKey]ghRepoPR, error) {
	decl, vars := ghRepoVars(s.repos, func(repo string) bool {
		return slices.ContainsFunc(keys, func(k ghRepoKey) bool { return k.Repo == repo })
	})
	var q strings.Builder
	fmt.Fprintf(&q, "query(%s) {", decl)
	for i, repo := range s.repos {
		var fields []string
		for _, k := range keys {
			if k.Repo == repo {
				fields = append(fields, fmt.Sprintf("p%d: pullRequest(number: %d) { number title state }", k.PR, k.PR))
			}
		}
		if len(fields) > 0 {
			fmt.Fprintf(&q, " r%d: repository(owner: $o%d, name: $n%d) { %s }", i, i, i, strings.Join(fields, " "))
		}
	}
	q.WriteString("}")
	var data map[string]map[string]*ghGQLPull
	err := s.client.graphql(ctx, q.String(), vars, &data)
	out := map[ghRepoKey]ghRepoPR{}
	for i, repo := range s.repos {
		for _, p := range data[fmt.Sprintf("r%d", i)] {
			if p != nil {
				out[ghRepoKey{repo, p.Number}] = ghRepoPR{Number: p.Number, Title: p.Title, State: p.State}
			}
		}
	}
	return out, err
}

type ghRepoWaitResult struct {
	Status  string         `json:"status"`
	Repos   []string       `json:"repos"`
	Changes []ghRepoChange `json:"changes"`
	Error   string         `json:"error,omitempty"`
}

func (r ghRepoWaitResult) exitCode() int { return ghWaitResult{Status: r.Status}.exitCode() }

type ghRepoWaiter struct {
	repos     []string
	src       ghRepoSource
	statePath string
	timeout   time.Duration
	interval  time.Duration
	now       func() time.Time
	sleep     func(context.Context, time.Duration)
}

func readGHRepoState(path string) (ghRepoSnapshot, error) {
	if path == "" {
		return nil, nil
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var snap ghRepoSnapshot
	if err := json.Unmarshal(data, &snap); err != nil {
		return nil, fmt.Errorf("--state %s: %w", path, err)
	}
	return snap, nil
}

func writeGHRepoState(path string, snap ghRepoSnapshot) error {
	if path == "" || snap == nil {
		return nil
	}
	data, err := json.Marshal(snap)
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".gh-wait-state-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}

func (w *ghRepoWaiter) run(ctx context.Context) ghRepoWaitResult {
	res := ghRepoWaitResult{Repos: w.repos, Changes: []ghRepoChange{}}
	base, err := readGHRepoState(w.statePath)
	if err != nil {
		res.Status, res.Error = "error", err.Error()
		return res
	}
	finish := func(status string) ghRepoWaitResult {
		res.Status = status
		if err := writeGHRepoState(w.statePath, base); err != nil && status != "error" {
			res.Status, res.Error = "error", err.Error()
		}
		return res
	}
	deadline := w.now().Add(w.timeout)
	fails := 0
	for {
		if ctx.Err() != nil {
			res.Error = ctx.Err().Error()
			return finish("error")
		}
		cur, changes, err := w.poll(ctx, base, fails+1 >= ghWaitMaxFails)
		if err != nil {
			if fails++; fails >= ghWaitMaxFails {
				res.Error = err.Error()
				return finish("error")
			}
			debugLog("gh-wait: repo poll: %v", err)
		} else {
			fails = 0
			base = ghRepoMerge(base, cur)
			if len(changes) > 0 {
				res.Changes = changes
				return finish("changed")
			}
		}
		now := w.now()
		if !now.Before(deadline) {
			return finish("timeout")
		}
		w.sleep(ctx, min(w.interval, deadline.Sub(now)))
	}
}

// poll on its last try reports PRs it cannot resolve as "gone", so a PR GitHub deleted cannot pin the baseline forever.
func (w *ghRepoWaiter) poll(ctx context.Context, base ghRepoSnapshot, last bool) (ghRepoSnapshot, []ghRepoChange, error) {
	cur, err := w.src.snapshot(ctx)
	if err != nil {
		return nil, nil, err
	}
	changes, gone := diffGHRepoSnapshots(base, cur)
	if len(gone) == 0 {
		return cur, changes, nil
	}
	closed, err := w.src.closedStates(ctx, gone)
	if err != nil && !last {
		return nil, nil, err
	}
	if err != nil {
		debugLog("gh-wait: resolve gone PRs: %v", err)
	}
	for _, k := range gone {
		p, ok := closed[k]
		switch {
		case !ok && err != nil:
			changes = append(changes, ghRepoChange{Repo: k.Repo, PR: k.PR, Title: base[k.Repo][k.PR].Title, Reasons: []string{"gone"}})
		case p.State == "MERGED" || p.State == "CLOSED":
			changes = append(changes, ghRepoChange{Repo: k.Repo, PR: k.PR, Title: p.Title, Reasons: []string{strings.ToLower(p.State)}})
		}
	}
	slices.SortStableFunc(changes, func(a, b ghRepoChange) int {
		return cmp.Or(strings.Compare(a.Repo, b.Repo), cmp.Compare(a.PR, b.PR))
	})
	return cur, changes, nil
}

// ghRepoMerge keeps baseline repos the current watch list does not poll, so one state file can serve calls on different repo lists.
func ghRepoMerge(base, cur ghRepoSnapshot) ghRepoSnapshot {
	out := maps.Clone(base)
	if out == nil {
		out = ghRepoSnapshot{}
	}
	maps.Copy(out, cur)
	return out
}

func ghRepoList(s string) ([]string, error) {
	var out []string
	for r := range strings.SplitSeq(s, ",") {
		r = strings.TrimSpace(r)
		if ownerRepo(r) == "" {
			return nil, fmt.Errorf("--repo %q: want owner/name[,owner/name...]", r)
		}
		if !slices.Contains(out, r) {
			out = append(out, r)
		}
	}
	return out, nil
}

func runGHRepoWait(ctx context.Context, o ghWaitOpts) ghRepoWaitResult {
	if o.repo == "" {
		if wd, err := os.Getwd(); err == nil {
			o.repo = cachedGitHubRepo(wd)
		}
	}
	repos, err := ghRepoList(o.repo)
	if err != nil {
		return ghRepoWaitResult{Status: "error", Error: err.Error(), Changes: []ghRepoChange{}}
	}
	w := &ghRepoWaiter{
		repos:     repos,
		src:       &ghRepoQuerySource{client: newGHClient(), repos: repos, noDrafts: o.noDrafts},
		statePath: o.state,
		timeout:   time.Duration(o.timeout) * time.Second,
		interval:  ghActiveInterval,
		now:       time.Now,
		sleep:     sleepCtx,
	}
	return w.run(ctx)
}
