package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestDiffGHRepoSnapshots(t *testing.T) {
	base := ghRepoPR{Number: 5, Title: "feat: x", Updated: "t0", Head: "aaa", Comments: 1, Reviews: 1, Checks: "PENDING"}
	with := func(f func(*ghRepoPR)) ghRepoPR { p := base; f(&p); return p }
	snap := func(prs ...ghRepoPR) ghRepoSnapshot {
		m := map[int]ghRepoPR{}
		for _, p := range prs {
			m[p.Number] = p
		}
		return ghRepoSnapshot{"o/r": m}
	}
	tests := []struct {
		name    string
		cur     ghRepoPR
		reasons []string
	}{
		{"same", base, nil},
		{"new head", with(func(p *ghRepoPR) { p.Head, p.Updated = "bbb", "t1" }), []string{"head"}},
		{"comment", with(func(p *ghRepoPR) { p.Comments, p.Updated = 2, "t1" }), []string{"comment"}},
		{"review", with(func(p *ghRepoPR) { p.Reviews, p.Updated = 3, "t1" }), []string{"review"}},
		{"checks passed", with(func(p *ghRepoPR) { p.Checks = "SUCCESS" }), []string{"checks-done"}},
		{"checks failed", with(func(p *ghRepoPR) { p.Checks = "FAILURE" }), []string{"checks-done", "checks-failed"}},
		{"checks error", with(func(p *ghRepoPR) { p.Checks = "ERROR" }), []string{"checks-done", "checks-failed"}},
		{"checks back to pending", with(func(p *ghRepoPR) { p.Checks = "EXPECTED" }), nil},
		{"edit only", with(func(p *ghRepoPR) { p.Title, p.Updated = "feat: y", "t1" }), []string{"updated"}},
		{"comment deleted", with(func(p *ghRepoPR) { p.Comments, p.Updated = 0, "t1" }), []string{"updated"}},
		{"head and review", with(func(p *ghRepoPR) { p.Head, p.Reviews, p.Updated = "ccc", 2, "t1" }), []string{"head", "review"}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			changes, gone := diffGHRepoSnapshots(snap(base), snap(tc.cur))
			if len(gone) != 0 {
				t.Fatalf("gone = %v", gone)
			}
			if tc.reasons == nil {
				if len(changes) != 0 {
					t.Fatalf("changes = %+v, want none", changes)
				}
				return
			}
			if len(changes) != 1 || !slices.Equal(changes[0].Reasons, tc.reasons) {
				t.Fatalf("changes = %+v, want reasons %v", changes, tc.reasons)
			}
			if c := changes[0]; c.Repo != "o/r" || c.PR != 5 || c.Title != tc.cur.Title || c.Head != tc.cur.Head {
				t.Fatalf("change = %+v", c)
			}
		})
	}

	t.Run("new head whose checks already finished", func(t *testing.T) {
		for checks, want := range map[string][]string{
			"SUCCESS": {"head", "checks-done"},
			"FAILURE": {"head", "checks-done", "checks-failed"},
		} {
			prev := with(func(p *ghRepoPR) { p.Checks = checks })
			cur := with(func(p *ghRepoPR) { p.Head, p.Updated, p.Checks = "bbb", "t1", checks })
			changes, _ := diffGHRepoSnapshots(snap(prev), snap(cur))
			if len(changes) != 1 || !slices.Equal(changes[0].Reasons, want) {
				t.Errorf("%s: changes = %+v, want reasons %v", checks, changes, want)
			}
		}
	})

	t.Run("opened and gone", func(t *testing.T) {
		other := with(func(p *ghRepoPR) { p.Number = 9 })
		changes, gone := diffGHRepoSnapshots(snap(base), snap(other))
		if len(changes) != 1 || changes[0].PR != 9 || !slices.Equal(changes[0].Reasons, []string{"opened"}) {
			t.Fatalf("changes = %+v", changes)
		}
		if len(gone) != 1 || gone[0].Repo != "o/r" || gone[0].PR != 5 {
			t.Fatalf("gone = %+v", gone)
		}
	})

	t.Run("repo new to the baseline is its own baseline", func(t *testing.T) {
		cur := snap(base)
		cur["o/new"] = map[int]ghRepoPR{1: {Number: 1, Head: "x"}}
		changes, gone := diffGHRepoSnapshots(snap(base), cur)
		if len(changes) != 0 || len(gone) != 0 {
			t.Fatalf("changes = %+v gone = %+v", changes, gone)
		}
	})

	t.Run("order is repo then number", func(t *testing.T) {
		prev := ghRepoSnapshot{"a/b": {}, "o/r": {}}
		cur := ghRepoSnapshot{"o/r": {3: {Number: 3}, 1: {Number: 1}}, "a/b": {2: {Number: 2}}}
		changes, _ := diffGHRepoSnapshots(prev, cur)
		var got []string
		for _, c := range changes {
			got = append(got, fmt.Sprintf("%s#%d", c.Repo, c.PR))
		}
		if !slices.Equal(got, []string{"a/b#2", "o/r#1", "o/r#3"}) {
			t.Fatalf("order = %v", got)
		}
	})
}

type fakeRepoSource struct {
	snaps      []ghRepoSnapshot
	errs       []error
	resolveErr error
	states     map[ghRepoKey]string
	polls      int
	resolved   [][]ghRepoKey
}

func (f *fakeRepoSource) snapshot(context.Context) (ghRepoSnapshot, error) {
	i := min(f.polls, len(f.snaps)-1)
	f.polls++
	if i < len(f.errs) && f.errs[i] != nil {
		return nil, f.errs[i]
	}
	return f.snaps[i], nil
}

func (f *fakeRepoSource) closedStates(_ context.Context, keys []ghRepoKey) (map[ghRepoKey]ghRepoPR, error) {
	f.resolved = append(f.resolved, keys)
	out := map[ghRepoKey]ghRepoPR{}
	for _, k := range keys {
		if st, ok := f.states[k]; ok || f.resolveErr == nil {
			out[k] = ghRepoPR{Number: k.PR, Title: "gone " + k.Repo, State: st}
		}
	}
	return out, f.resolveErr
}

func runFakeRepoWaiter(t *testing.T, src *fakeRepoSource, statePath string) (ghRepoWaitResult, time.Duration) {
	t.Helper()
	start := time.Unix(1_700_000_000, 0)
	clock := start
	w := &ghRepoWaiter{
		src: src, statePath: statePath, timeout: 5 * time.Minute, interval: 30 * time.Second,
		now:   func() time.Time { return clock },
		sleep: func(_ context.Context, d time.Duration) { clock = clock.Add(d) },
	}
	res := w.run(context.Background())
	return res, clock.Sub(start)
}

func TestGHRepoWaiter(t *testing.T) {
	pr := func(n int, head string) ghRepoPR { return ghRepoPR{Number: n, Title: "t", Head: head, Updated: head} }
	snap := func(prs ...ghRepoPR) ghRepoSnapshot {
		m := map[int]ghRepoPR{}
		for _, p := range prs {
			m[p.Number] = p
		}
		return ghRepoSnapshot{"o/r": m}
	}

	t.Run("first poll is baseline, wakes on next change", func(t *testing.T) {
		src := &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(1, "a")), snap(pr(1, "a")), snap(pr(1, "b"))}}
		res, took := runFakeRepoWaiter(t, src, "")
		if res.Status != "changed" || len(res.Changes) != 1 || res.Changes[0].Reasons[0] != "head" {
			t.Fatalf("res = %+v", res)
		}
		if took != time.Minute {
			t.Fatalf("took %v, want 2 intervals", took)
		}
	})

	t.Run("timeout", func(t *testing.T) {
		src := &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(1, "a"))}}
		res, took := runFakeRepoWaiter(t, src, "")
		if res.Status != "timeout" || res.exitCode() != ghWaitExitTimeout || took != 5*time.Minute {
			t.Fatalf("res = %+v took %v", res, took)
		}
	})

	t.Run("gone PRs resolve to merged or closed, still-open drops", func(t *testing.T) {
		src := &fakeRepoSource{
			snaps:  []ghRepoSnapshot{snap(pr(1, "a"), pr(2, "a"), pr(3, "a")), snap()},
			states: map[ghRepoKey]string{{"o/r", 1}: "MERGED", {"o/r", 2}: "CLOSED", {"o/r", 3}: "OPEN"},
		}
		res, _ := runFakeRepoWaiter(t, src, "")
		if res.Status != "changed" || len(res.Changes) != 2 {
			t.Fatalf("res = %+v", res)
		}
		if res.Changes[0].PR != 1 || res.Changes[0].Reasons[0] != "merged" || res.Changes[1].PR != 2 || res.Changes[1].Reasons[0] != "closed" {
			t.Fatalf("changes = %+v", res.Changes)
		}
		if res.Changes[0].Title != "gone o/r" {
			t.Fatalf("title = %q", res.Changes[0].Title)
		}
	})

	t.Run("only still-open gone PRs => keep waiting", func(t *testing.T) {
		src := &fakeRepoSource{
			snaps:  []ghRepoSnapshot{snap(pr(1, "a")), snap()},
			states: map[ghRepoKey]string{{"o/r", 1}: "OPEN"},
		}
		res, _ := runFakeRepoWaiter(t, src, "")
		if res.Status != "timeout" || len(src.resolved) != 1 {
			t.Fatalf("res = %+v resolved %v", res, src.resolved)
		}
	})

	t.Run("gone PRs that never resolve are reported once, then leave the baseline", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "s.json")
		runFakeRepoWaiter(t, &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(1, "a"), pr(2, "a"), pr(3, "a"))}}, path)
		src := &fakeRepoSource{
			snaps:      []ghRepoSnapshot{snap(pr(3, "a"))},
			states:     map[ghRepoKey]string{{"o/r", 2}: "MERGED"},
			resolveErr: errors.New("NOT_FOUND"),
		}
		res, _ := runFakeRepoWaiter(t, src, path)
		if res.Status != "changed" || len(res.Changes) != 2 {
			t.Fatalf("res = %+v", res)
		}
		if c := res.Changes[0]; c.PR != 1 || c.Reasons[0] != "gone" || c.Title != "t" {
			t.Fatalf("unresolved = %+v", c)
		}
		if c := res.Changes[1]; c.PR != 2 || c.Reasons[0] != "merged" {
			t.Fatalf("resolved = %+v", c)
		}
		if len(src.resolved) != ghWaitMaxFails {
			t.Fatalf("resolve tries = %d, want %d", len(src.resolved), ghWaitMaxFails)
		}
		res, _ = runFakeRepoWaiter(t, &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(3, "a"))}}, path)
		if res.Status != "timeout" {
			t.Fatalf("next call = %+v, want gone PR out of the baseline", res)
		}
	})

	t.Run("state file carries the baseline across calls", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "s.json")
		res, _ := runFakeRepoWaiter(t, &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(1, "a"))}}, path)
		if res.Status != "timeout" {
			t.Fatalf("first = %+v", res)
		}
		res, took := runFakeRepoWaiter(t, &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(1, "b"))}}, path)
		if res.Status != "changed" || took != 0 {
			t.Fatalf("second = %+v took %v", res, took)
		}
		res, _ = runFakeRepoWaiter(t, &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(1, "b"))}}, path)
		if res.Status != "timeout" {
			t.Fatalf("third = %+v, want the change consumed", res)
		}
	})

	t.Run("bad state file is an error, not a silent new baseline", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "s.json")
		if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
			t.Fatal(err)
		}
		res, _ := runFakeRepoWaiter(t, &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(1, "a"))}}, path)
		if res.Status != "error" || !strings.Contains(res.Error, "s.json") {
			t.Fatalf("res = %+v", res)
		}
	})

	t.Run("transient poll errors are retried, repeated ones fail", func(t *testing.T) {
		boom := errors.New("boom")
		src := &fakeRepoSource{snaps: []ghRepoSnapshot{snap(pr(1, "a")), nil, snap(pr(1, "b"))}, errs: []error{nil, boom}}
		if res, _ := runFakeRepoWaiter(t, src, ""); res.Status != "changed" {
			t.Fatalf("res = %+v", res)
		}
		src = &fakeRepoSource{snaps: []ghRepoSnapshot{nil}, errs: []error{boom}}
		if res, _ := runFakeRepoWaiter(t, src, ""); res.Status != "error" || src.polls != ghWaitMaxFails {
			t.Fatalf("res = %+v polls %d", res, src.polls)
		}
	})
}

func TestGHRepoQuerySource(t *testing.T) {
	var queries []map[string]any
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/graphql" {
			t.Errorf("%s %s", r.Method, r.URL.Path)
		}
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		queries = append(queries, body)
		if q := body["query"].(string); strings.Contains(q, "pullRequest(number") {
			vars := body["variables"].(map[string]any)
			if strings.Contains(q, "$o0") || vars["o1"] != "o" || len(vars) != 2 {
				t.Errorf("closedStates declares unused repos: %s %v", q, vars)
			}
			_, _ = w.Write([]byte(`{"data":{"r1":{"p5":{"number":5,"title":"gone","state":"MERGED"}}}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":{"r0":{"pullRequests":{"totalCount":2,"nodes":[
			{"number":5,"title":"a","isDraft":false,"updatedAt":"t","headRefOid":"h5","comments":{"totalCount":2},"reviews":{"totalCount":1},"commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"SUCCESS"}}}]}},
			{"number":6,"title":"d","isDraft":true,"updatedAt":"t","headRefOid":"h6","comments":{"totalCount":0},"reviews":{"totalCount":0},"commits":{"nodes":[{"commit":{"statusCheckRollup":null}}]}}
		]}}}}`))
	}))
	defer srv.Close()
	src := &ghRepoQuerySource{client: newTestGHClient(srv), repos: []string{"o/r"}, noDrafts: true}

	snap, err := src.snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := ghRepoPR{Number: 5, Title: "a", Updated: "t", Head: "h5", Comments: 2, Reviews: 1, Checks: "SUCCESS"}
	if len(snap["o/r"]) != 1 || snap["o/r"][5] != want {
		t.Fatalf("snap = %+v", snap)
	}
	if vars := queries[0]["variables"].(map[string]any); vars["o0"] != "o" || vars["n0"] != "r" {
		t.Fatalf("variables = %v", vars)
	}

	src.repos = []string{"x/unused", "o/r"}
	got, err := src.closedStates(context.Background(), []ghRepoKey{{"o/r", 5}})
	if err != nil {
		t.Fatal(err)
	}
	if got[ghRepoKey{"o/r", 5}].State != "MERGED" {
		t.Fatalf("closedStates = %+v", got)
	}
}

func TestGHClientGraphQLErrorsKeepPartialData(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"data":{"a":1,"b":null},"errors":[{"message":"Could not resolve to a PullRequest"}]}`))
	}))
	defer srv.Close()
	var out map[string]*int
	err := newTestGHClient(srv).graphql(context.Background(), "query{x}", nil, &out)
	if err == nil || !strings.Contains(err.Error(), "Could not resolve") {
		t.Fatalf("err = %v", err)
	}
	if out["a"] == nil || *out["a"] != 1 {
		t.Fatalf("partial data lost: %v", out)
	}
}

func TestParseGHWaitOptsRepoMode(t *testing.T) {
	o, err := parseGHWaitOpts([]string{"--repo", "a/b,c/d", "--until", "pr-update", "--state", "/tmp/x", "--no-drafts"})
	if err != nil || !o.repoMode() || o.state != "/tmp/x" || !o.noDrafts {
		t.Fatalf("o = %+v err = %v", o, err)
	}
	for _, args := range [][]string{
		{"--repo", "a/b", "--until", "pr-update", "--pr", "3"},
		{"--repo", "a/b", "--until", "pr-update,comment"},
		{"--repo", "a/b", "--until", "pr-update", "--follow-merge"},
	} {
		if _, err := parseGHWaitOpts(args); err == nil {
			t.Errorf("%v: want error", args)
		}
	}
	if _, err := ghRepoList("a/b, c"); err == nil {
		t.Error("ghRepoList accepted a bad repo")
	}
}
