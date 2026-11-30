package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseGitHubRemote(t *testing.T) {
	cases := []struct {
		name, in, want string
	}{
		{"scp ssh", "git@github.com:acme/bot.git\n", "acme/bot"},
		{"ssh host alias", "git@github-qonat:qonat/app.git", "qonat/app"},
		{"https", "https://github.com/example-org/example", "example-org/example"},
		{"https with user", "https://x-token@github.com/o/r.git", "o/r"},
		{"ssh url", "ssh://git@github.com/o/r.git", "o/r"},
		{"trailing slash", "https://github.com/o/r/", "o/r"},
		{"gitlab", "git@gitlab.com:o/r.git", ""},
		{"too deep", "https://github.com/o/r/extra", ""},
		{"empty", "", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := parseGitHubRemote(tc.in); got != tc.want {
				t.Errorf("parseGitHubRemote(%q) = %q, want %q", tc.in, got, tc.want)
			}
		})
	}
}

func TestGHGitAnsweredCachesOnlyRealAnswers(t *testing.T) {
	cases := []struct {
		name   string
		script string
		want   bool
	}{
		{"success", "exit 0", true},
		{"no origin remote", "exit 2", true},
		{"killed", "kill -9 $$", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ghGitAnswered(exec.Command("sh", "-c", tc.script).Run()); got != tc.want {
				t.Fatalf("ghGitAnswered = %v, want %v", got, tc.want)
			}
		})
	}
	if ghGitAnswered(exec.Command(filepath.Join(t.TempDir(), "missing")).Run()) {
		t.Error("a git that never started was cached")
	}
}

func TestGHReviewDecision(t *testing.T) {
	rv := func(login, state string) ghReview { return ghReview{User: ghUser{login}, State: state} }
	cases := []struct {
		name      string
		reviews   []ghReview
		requested bool
		want      string
	}{
		{"none", nil, false, ""},
		{"requested only", nil, true, "review_required"},
		{"approved", []ghReview{rv("a", "APPROVED")}, false, "approved"},
		{"comment does not override approve", []ghReview{rv("a", "APPROVED"), rv("a", "COMMENTED")}, false, "approved"},
		{"later approve clears changes", []ghReview{rv("a", "CHANGES_REQUESTED"), rv("a", "APPROVED")}, false, "approved"},
		{"any changes wins", []ghReview{rv("a", "APPROVED"), rv("b", "CHANGES_REQUESTED")}, false, "changes_requested"},
		{"dismissed", []ghReview{rv("a", "APPROVED"), rv("a", "DISMISSED")}, true, "review_required"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ghReviewDecision(tc.reviews, tc.requested); got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestGHFailureLines(t *testing.T) {
	line := func(s string) string { return "go-test\tUNKNOWN STEP\t2026-10-22T14:46:10.9060049Z " + s }
	var log []string
	for range 200 {
		log = append(log, line("#13 76.96 ok  \tgithub.com/x/shared/jws\t1.3s"))
	}
	log = append(log,
		line("#13 76.96 --- FAIL: TestRedact (2.01s)"),
		line("#13 76.96     redact_test.go:140: "),
		line("#13 76.96         \tError:      \t\"2.009s\" is not less than \"2s\""),
		line("#13 76.96 FAIL\tgithub.com/x/shared/logger\t2.063s"),
	)
	for range 100 {
		log = append(log, line("#13 89.07 postgres log noise"))
	}
	log = append(log, line("##[error]buildx failed"))
	for range 30 {
		log = append(log, line("Post job cleanup."))
	}

	got := ghFailureLines(strings.Join(log, "\n") + "\n")
	for _, want := range []string{
		"go-test: #13 76.96 --- FAIL: TestRedact (2.01s)",
		`is not less than "2s"`,
		"FAIL\tgithub.com/x/shared/logger",
		"go-test: ##[error]buildx failed",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	if strings.Contains(got, "Post job cleanup") || strings.Contains(got, "2026-10-22T") || strings.Contains(got, "UNKNOWN STEP") {
		t.Errorf("cleanup or prefix kept:\n%s", got)
	}
	if n := strings.Count(got, "\n") + 1; n > ghFailMarkerLines+1+ghFailTailLines {
		t.Errorf("%d lines", n)
	}

	plain := ghFailureLines("a\nb\nc\n")
	if plain != "a\nb\nc" {
		t.Errorf("no markers: got %q", plain)
	}
}

func TestGHPollerForkPRTargetReadsAllReviewPages(t *testing.T) {
	f := newFakeGitHub()
	f.set("repos/o/r/pulls/9", `{"number":9,"state":"open","merged_at":null,"head":{"sha":"sha9","ref":"main"}}`)
	f.set("repos/o/r/commits/sha9/check-runs?per_page=100", `{"check_runs":[]}`)
	f.set("repos/o/r/commits/sha9/status?per_page=100", `{"statuses":[]}`)
	f.set("repos/o/r/pulls/9/comments?per_page=100&sort=created&direction=desc", `[]`)
	f.set("repos/o/r/issues/9/comments?per_page=100", `[]`)
	f.set("repos/o/r/actions/runs?head_sha=sha9&per_page=50", `{"workflow_runs":[]}`)
	page := func(from, n int) string {
		var rs []string
		for id := from; id < from+n; id++ {
			rs = append(rs, fmt.Sprintf(`{"id":%d,"user":{"login":"bot"},"state":"COMMENTED"}`, id))
		}
		return "[" + strings.Join(rs, ",") + "]"
	}
	f.set("repos/o/r/pulls/9/reviews?per_page=100", page(1, 100))
	f.set("repos/o/r/pulls/9/reviews?per_page=100&page=2", page(101, 1))
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, _ := newTestPoller(t, srv)
	tgt := ghTarget{Repo: fakeRepo, PR: 9, Branch: "main"}
	ref := ghWatchRef{Key: tgt.key(), Repo: tgt.Repo, PR: tgt.PR, Branch: tgt.Branch}
	ctx := context.Background()

	p.pollRef(ctx, ref, time.Now())
	if st := p.states[ref.Key]; st == nil || st.Number != 9 || st.MaxReviewID != 101 {
		t.Fatalf("baseline state = %+v", st)
	}
	f.set("repos/o/r/pulls/9/reviews?per_page=100&page=2", page(101, 2))
	p.pollRef(ctx, ref, time.Now())

	evs := readGHEvents(t, p.events.path)
	if len(evs) != 1 || evs[0].Kind != ghKindReview || evs[0].PR != 9 || evs[0].Branch != "main" {
		t.Fatalf("events = %+v", evs)
	}
}

func TestGHTargetValid(t *testing.T) {
	cases := []struct {
		name string
		t    ghTarget
		want bool
	}{
		{"pr", ghTarget{Repo: "o/r", PR: 7}, true},
		{"legacy branch", ghTarget{Repo: "o/r", Branch: "b"}, true},
		{"sha", ghTarget{Repo: "o/r", SHA: "abcdef1"}, true},
		{"sha with pr", ghTarget{Repo: "o/r", PR: 7, SHA: "abcdef1"}, false},
		{"bad sha", ghTarget{Repo: "o/r", SHA: "../x"}, false},
		{"negative pr", ghTarget{Repo: "o/r", PR: -1, Branch: "b"}, false},
		{"empty", ghTarget{Repo: "o/r"}, false},
		{"bad repo", ghTarget{Repo: "o/r/x", PR: 7}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.t.valid(); got != tc.want {
				t.Errorf("valid() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestGHPollerCoversLocked(t *testing.T) {
	p := &ghPoller{states: map[string]*ghPRState{"w": {Number: 7}}}
	wt := ghWatchRef{Key: "w", Repo: "o/r", Branch: "b"}
	unpolled := ghWatchRef{Key: "u", Repo: "o/r", Branch: "b"}
	cases := []struct {
		name string
		t    ghTarget
		ref  ghWatchRef
		want bool
	}{
		{"worktree polled the same pr", ghTarget{Repo: "O/R", PR: 7}, wt, true},
		{"worktree on another pr", ghTarget{Repo: "o/r", PR: 8}, wt, false},
		{"worktree not polled yet", ghTarget{Repo: "o/r", PR: 7}, unpolled, false},
		{"own pr ref", ghTarget{Repo: "o/r", PR: 8}, ghWatchRef{Repo: "o/r", PR: 8}, true},
		{"legacy branch target", ghTarget{Repo: "o/r", Branch: "b"}, unpolled, true},
		{"legacy branch, other branch", ghTarget{Repo: "o/r", Branch: "c"}, unpolled, false},
		{"sha target", ghTarget{Repo: "o/r", SHA: "abc1234"}, ghWatchRef{Repo: "o/r", SHA: "abc1234"}, true},
		{"sha target vs branch ref", ghTarget{Repo: "o/r", SHA: "abc1234"}, wt, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := p.coversLocked(tc.t, tc.ref); got != tc.want {
				t.Errorf("coversLocked = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestGHPollerNewWatcherStartsFromBaseline(t *testing.T) {
	srv := httptest.NewServer(newFakeGitHub())
	defer srv.Close()
	p, _ := newTestPoller(t, srv)
	tgt := ghTarget{Repo: fakeRepo, PR: 9}
	p.states[tgt.key()] = &ghPRState{Repo: fakeRepo, Number: 9, PolledAt: time.Now().Add(-time.Hour)}

	first := p.addWatcher()
	p.setWatcher(first, []ghTarget{tgt}, false)
	if _, ok := p.states[tgt.key()]; ok {
		t.Fatal("stale client target state kept as diff base")
	}
	p.states[tgt.key()] = &ghPRState{Repo: fakeRepo, Number: 9}
	p.setWatcher(p.addWatcher(), []ghTarget{tgt}, false)
	if _, ok := p.states[tgt.key()]; !ok {
		t.Error("state dropped while another client keeps it polled")
	}
}

func TestGHPollerResumedWatcherEmitsCommentsFromGap(t *testing.T) {
	for _, tc := range []struct {
		name      string
		keepState bool
		wantEvs   int
	}{
		{"fresh wait starts from a new baseline", false, 0},
		{"resumed wait gets the gap comment", true, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFakeGitHub()
			f.set("repos/o/r/pulls/9", `{"number":9,"state":"open","merged_at":null,"head":{"sha":"sha9","ref":"main"}}`)
			f.set("repos/o/r/commits/sha9/check-runs?per_page=100", `{"check_runs":[]}`)
			f.set("repos/o/r/commits/sha9/status?per_page=100", `{"statuses":[]}`)
			f.set("repos/o/r/pulls/9/reviews?per_page=100", `[]`)
			f.set("repos/o/r/pulls/9/comments?per_page=100&sort=created&direction=desc", `[]`)
			f.set("repos/o/r/issues/9/comments?per_page=100", `[]`)
			f.set("repos/o/r/actions/runs?head_sha=sha9&per_page=50", `{"workflow_runs":[]}`)
			srv := httptest.NewServer(f)
			defer srv.Close()
			p, _ := newTestPoller(t, srv)
			tgt := ghTarget{Repo: fakeRepo, PR: 9, Branch: "main"}
			ref := ghWatchRef{Key: tgt.key(), Repo: tgt.Repo, PR: tgt.PR, Branch: tgt.Branch}
			p.pollRef(context.Background(), ref, time.Now())
			p.states[ref.Key].PolledAt = time.Now().Add(-time.Hour)
			f.set("repos/o/r/issues/9/comments?per_page=100", `[{"id":3,"user":{"login":"bob"},"body":"while away"}]`)

			p.setWatcher(p.addWatcher(), []ghTarget{tgt}, tc.keepState)
			p.pollRef(context.Background(), ref, time.Now())

			evs := readGHEventsIfAny(t, p.events.path)
			if len(evs) != tc.wantEvs || tc.wantEvs == 1 && evs[0].Body != "while away" {
				t.Fatalf("events = %+v, want %d", evs, tc.wantEvs)
			}
		})
	}
}

func TestGHPollerNewWatcherKeepsFreshState(t *testing.T) {
	srv := httptest.NewServer(newFakeGitHub())
	defer srv.Close()
	p, _ := newTestPoller(t, srv)
	tgt := ghTarget{Repo: fakeRepo, PR: 9}
	p.states[tgt.key()] = &ghPRState{Repo: fakeRepo, Number: 9, PolledAt: time.Now().Add(-time.Minute)}

	p.setWatcher(p.addWatcher(), []ghTarget{tgt}, false)
	if _, ok := p.states[tgt.key()]; !ok {
		t.Fatal("fresh state dropped, changes since its poll would never be logged")
	}
}

func TestGHGetPagesFailsPastCap(t *testing.T) {
	f := newFakeGitHub()
	full := "[" + strings.TrimSuffix(strings.Repeat(`{"id":1},`, ghPageSize), ",") + "]"
	f.set("x?per_page=100", full)
	for page := 2; page <= ghMaxPages; page++ {
		f.set(fmt.Sprintf("x?per_page=100&page=%d", page), full)
	}
	srv := httptest.NewServer(f)
	defer srv.Close()
	if _, err := ghGetPages[ghReview](context.Background(), newTestGHClient(srv), "x?per_page=100"); err == nil {
		t.Error("want an error when every page is full")
	}
}

type fakeGitHub struct {
	mu     sync.Mutex
	routes map[string]string
	hits   map[string]int
}

func (f *fakeGitHub) set(path, body string) {
	f.mu.Lock()
	f.routes[path] = body
	f.mu.Unlock()
}

func (f *fakeGitHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := strings.TrimPrefix(r.URL.RequestURI(), "/")
	body, ok := f.routes[key]
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	f.hits[key]++
	tag := `"` + body + `"`
	if r.Header.Get("If-None-Match") == tag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("ETag", tag)
	w.Write([]byte(body))
}

const (
	fakeRepo   = "o/r"
	fakeBranch = "user/feat"
	fakeSHA    = "sha1"
)

func newFakeGitHub() *fakeGitHub {
	f := &fakeGitHub{routes: map[string]string{}, hits: map[string]int{}}
	f.set("notifications?all=true&per_page=50", `[]`)
	f.set("repos/o/r/pulls?head=o%3Auser%2Ffeat&state=all&per_page=1",
		`[{"number":7,"state":"open","merged_at":null,"head":{"sha":"sha1"},"requested_reviewers":[{"login":"rev"}]}]`)
	f.set("repos/o/r/commits/sha1/check-runs?per_page=100",
		`{"check_runs":[{"name":"test","status":"in_progress","conclusion":null}]}`)
	f.set("repos/o/r/commits/sha1/status?per_page=100", `{"statuses":[]}`)
	f.set("repos/o/r/pulls/7/reviews?per_page=100", `[]`)
	f.set("repos/o/r/pulls/7/comments?per_page=100&sort=created&direction=desc", `[]`)
	f.set("repos/o/r/issues/7/comments?per_page=100", `[]`)
	f.set("repos/o/r/actions/runs?head_sha=sha1&per_page=50",
		`{"workflow_runs":[{"id":11,"name":"CI","status":"in_progress","conclusion":null,"html_url":"u11"}]}`)
	return f
}

func newTestPoller(t *testing.T, srv *httptest.Server) (*ghPoller, ghWatchRef) {
	t.Helper()
	dir := t.TempDir()
	root := filepath.Join(dir, "repo")
	p := &ghPoller{
		client:    newTestGHClient(srv),
		events:    newGHEventLog(filepath.Join(dir, "ev.jsonl")),
		statePath: filepath.Join(dir, "state.json"),
		repoFor:   func(string) string { return fakeRepo },
		logTail:   func(context.Context, string, int64) string { return "boom" },
		refs:      map[string]ghWatchRef{},
		watchers:  map[int][]ghTarget{},
		states:    map[string]*ghPRState{},
		nextAt:    map[string]time.Time{},
		inFlight:  map[string]bool{},
		repoll:    map[string]bool{},
		kick:      make(chan struct{}, 1),
	}
	key := ghCacheKey(root, fakeBranch)
	t.Cleanup(func() {
		ghCacheMu.Lock()
		delete(ghCache, key)
		ghCacheMu.Unlock()
	})
	p.setRefs([]BranchRef{{Root: root, Branch: fakeBranch}})
	return p, p.refs[key]
}

func TestGHPollerBaselineThenEvents(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()
	now := time.Now()

	p.pollRef(ctx, ref, now)
	if evs := readGHEventsIfAny(t, p.events.path); len(evs) != 0 {
		t.Fatalf("baseline wrote %d events", len(evs))
	}
	info := ghPRInfo(ref.Root, ref.Branch)
	if info == nil || info.Number != 7 || info.State != "open" || info.Review != "review_required" || len(info.Pending) != 1 {
		t.Fatalf("gh cache after baseline = %+v", info)
	}
	if got := p.nextAt[ghCacheKey(ref.Root, ref.Branch)].Sub(now); got != ghActiveInterval {
		t.Errorf("next poll in %s, want active interval while checks run", got)
	}

	f.set("repos/o/r/commits/sha1/check-runs?per_page=100",
		`{"check_runs":[{"name":"test","status":"completed","conclusion":"failure"}]}`)
	f.set("repos/o/r/actions/runs?head_sha=sha1&per_page=50",
		`{"workflow_runs":[{"id":11,"name":"CI","status":"completed","conclusion":"failure","html_url":"u11"}]}`)
	f.set("repos/o/r/pulls/7/reviews?per_page=100",
		`[{"id":5,"user":{"login":"review-bot[bot]"},"state":"CHANGES_REQUESTED","body":"fix it","html_url":"r5"}]`)
	f.set("repos/o/r/pulls/7/comments?per_page=100&sort=created&direction=desc",
		`[{"id":22,"user":{"login":"bob"},"body":"second","path":"a.go","line":3},{"id":21,"user":{"login":"bob"},"body":"first","path":"a.go","line":0,"original_line":9}]`)

	if !p.pollRef(ctx, ref, now.Add(time.Minute)) {
		t.Fatal("pollRef reported no change")
	}
	evs := readGHEvents(t, p.events.path)
	var kinds []string
	for _, e := range evs {
		kinds = append(kinds, e.Kind+":"+e.To+e.Type)
	}
	want := []string{"checks:failed", "review:changes_requested", "comment:inline", "comment:inline", "run:completed/failure"}
	if strings.Join(kinds, ",") != strings.Join(want, ",") {
		t.Fatalf("events = %v, want %v", kinds, want)
	}
	if evs[2].Body != "first" || evs[2].Line != 9 || evs[3].Body != "second" {
		t.Errorf("inline comments out of order or wrong line: %+v %+v", evs[2], evs[3])
	}
	if evs[4].LogTail != "boom" || evs[4].RunID != 11 {
		t.Errorf("failed run event = %+v", evs[4])
	}
	if evs[0].PR != 7 || evs[0].Repo != fakeRepo || evs[0].SHA != fakeSHA {
		t.Errorf("event identity = %+v", evs[0])
	}

	p.pollRef(ctx, ref, now.Add(2*time.Minute))
	if n := len(readGHEvents(t, p.events.path)); n != len(want) {
		t.Errorf("unchanged poll added events: %d total", n)
	}
}

func TestGHPollerLateSubmittedReviewBelowNewerIDs(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()
	now := time.Now()
	f.set("repos/o/r/pulls/7/reviews?per_page=100",
		`[{"id":100,"user":{"login":"me"},"state":"PENDING"},{"id":101,"user":{"login":"bot"},"state":"COMMENTED"}]`)
	f.set("repos/o/r/pulls/7/comments?per_page=100&sort=created&direction=desc",
		`[{"id":1005,"user":{"login":"bot"},"body":"bot note"}]`)
	p.pollRef(ctx, ref, now)

	f.set("repos/o/r/pulls/7/reviews?per_page=100",
		`[{"id":100,"user":{"login":"me"},"state":"CHANGES_REQUESTED","body":"late"},{"id":101,"user":{"login":"bot"},"state":"COMMENTED"}]`)
	f.set("repos/o/r/pulls/7/comments?per_page=100&sort=created&direction=desc",
		`[{"id":1005,"user":{"login":"bot"},"body":"bot note"},{"id":1001,"user":{"login":"me"},"body":"draft line"}]`)
	p.pollRef(ctx, ref, now.Add(time.Minute))

	var got []string
	for _, e := range readGHEvents(t, p.events.path) {
		got = append(got, e.Kind+":"+e.Author+":"+e.Body)
	}
	want := []string{"review:me:late", "comment:me:draft line"}
	if !slices.Equal(got, want) {
		t.Fatalf("events = %v, want %v", got, want)
	}
}

func TestGHPollerLegacyMaxStateEmitsNoBacklog(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	f.set("repos/o/r/pulls/7/reviews?per_page=100", `[{"id":101,"user":{"login":"bot"},"state":"COMMENTED"}]`)
	f.set("repos/o/r/pulls/7/comments?per_page=100&sort=created&direction=desc", `[{"id":1005,"user":{"login":"bot"}}]`)
	var legacy *ghPRState
	if err := json.Unmarshal([]byte(`{"repo":"o/r","branch":"user/feat","n":7,"state":"open","head":"sha1","checks":"pending","pend":["test"],"runs":{"11":{"s":"in_progress"}},"max_review":101,"max_inline":1005}`), &legacy); err != nil {
		t.Fatal(err)
	}
	p.states[ref.Key] = legacy

	p.pollRef(context.Background(), ref, time.Now())
	if evs := readGHEventsIfAny(t, p.events.path); len(evs) != 0 {
		t.Fatalf("state with only max ids replayed %d old events: %+v", len(evs), evs)
	}
	if st := p.states[ref.Key]; !slices.Equal(st.ReviewIDs, []int64{101}) || !slices.Equal(st.InlineIDs, []int64{1005}) {
		t.Errorf("seen ids not stored: reviews=%v inline=%v", st.ReviewIDs, st.InlineIDs)
	}
}

func TestGHPollerMergeEmitsStateWithMergeSHA(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()

	p.pollRef(ctx, ref, time.Now())
	f.set("repos/o/r/pulls?head=o%3Auser%2Ffeat&state=all&per_page=1",
		`[{"number":7,"state":"closed","merged_at":"2026-10-22T10:00:00Z","merge_commit_sha":"m1","head":{"sha":"sha1"}}]`)
	p.pollRef(ctx, ref, time.Now())

	evs := readGHEvents(t, p.events.path)
	if len(evs) != 1 || evs[0].Kind != ghKindState || evs[0].From != "open" || evs[0].To != "merged" || evs[0].SHA != "m1" {
		t.Fatalf("events = %+v", evs)
	}
}

func TestGHPollerCommitStatusesGateChecks(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()
	key := ghCacheKey(ref.Root, ref.Branch)
	f.set("repos/o/r/commits/sha1/check-runs?per_page=100",
		`{"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}`)

	cases := []struct {
		name, statuses, want string
	}{
		{"only check runs", `{"statuses":[]}`, ghChecksPassed},
		{"status pending", `{"statuses":[{"context":"ext/ci","state":"pending"}]}`, ghChecksPending},
		{"status error", `{"statuses":[{"context":"ext/ci","state":"error"}]}`, ghChecksFailed},
		{"status success", `{"statuses":[{"context":"ext/ci","state":"success"}]}`, ghChecksPassed},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f.set("repos/o/r/commits/sha1/status?per_page=100", tc.statuses)
			p.pollRef(ctx, ref, time.Now())
			if got := p.states[key].Checks; got != tc.want {
				t.Errorf("checks = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestGHPollerNoChecksIsNotGreen(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()
	key := ghCacheKey(ref.Root, ref.Branch)
	f.set("repos/o/r/commits/sha1/check-runs?per_page=100", `{"check_runs":[]}`)
	f.set("repos/o/r/actions/runs?head_sha=sha1&per_page=50", `{"workflow_runs":[]}`)

	pushedAt := time.Now()
	p.pollRef(ctx, ref, pushedAt)
	if got := p.states[key].Checks; got != ghChecksNone {
		t.Fatalf("checks = %q, want none", got)
	}

	cases := []struct {
		name  string
		after time.Duration
		want  time.Duration
	}{
		{"fresh head polls fast", time.Minute, ghActiveInterval},
		{"old head with no CI goes idle", 10 * time.Minute, cfgGhCacheTTL()},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			at := pushedAt.Add(tc.after)
			p.pollRef(ctx, ref, at)
			if got := p.nextAt[key].Sub(at); got != tc.want {
				t.Errorf("next poll in %s, want %s", got, tc.want)
			}
		})
	}
}

func TestGHPollerIgnoresStaleReplicaReads(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()
	key := ghCacheKey(ref.Root, ref.Branch)
	const (
		runsPath   = "repos/o/r/actions/runs?head_sha=sha1&per_page=50"
		checksPath = "repos/o/r/commits/sha1/check-runs?per_page=100"
		pullsPath  = "repos/o/r/pulls?head=o%3Auser%2Ffeat&state=all&per_page=1"
	)
	run := func(status, conclusion string, attempt int) string {
		return `{"workflow_runs":[{"id":11,"name":"CI","status":"` + status + `","conclusion":"` + conclusion + `","run_attempt":` + string(rune('0'+attempt)) + `}]}`
	}
	f.set(runsPath, run("in_progress", "", 1))
	p.pollRef(ctx, ref, time.Now())
	goodPulls := f.routes[pullsPath]

	steps := []struct {
		name       string
		setup      func()
		wantEvents []string
	}{
		{"runs list empty", func() { f.set(runsPath, `{"workflow_runs":[]}`) }, nil},
		{"runs back unchanged", func() { f.set(runsPath, run("in_progress", "", 1)) }, nil},
		{"checks list empty", func() { f.set(checksPath, `{"check_runs":[]}`) }, nil},
		{"pulls list empty", func() { f.set(pullsPath, `[]`) }, nil},
		{"run completes", func() {
			f.set(pullsPath, goodPulls)
			f.set(checksPath, `{"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}`)
			f.set(runsPath, run("completed", "success", 1))
		}, []string{"checks:pending>passed", "run:in_progress/>completed/success"}},
		{"stale replica regresses run", func() { f.set(runsPath, run("in_progress", "", 1)) }, nil},
		{"re-run starts attempt 2", func() { f.set(runsPath, run("queued", "", 2)) }, []string{"run:completed/success>queued/"}},
	}
	seen := 0
	for _, s := range steps {
		t.Run(s.name, func(t *testing.T) {
			s.setup()
			p.pollRef(ctx, ref, time.Now())
			evs := readGHEventsIfAny(t, p.events.path)
			var got []string
			for _, e := range evs[seen:] {
				got = append(got, e.Kind+":"+e.From+">"+e.To)
			}
			seen = len(evs)
			if strings.Join(got, ",") != strings.Join(s.wantEvents, ",") {
				t.Errorf("events = %v, want %v", got, s.wantEvents)
			}
			if p.states[key].Number != 7 {
				t.Errorf("state lost the PR: %+v", p.states[key])
			}
		})
	}
}

func TestGHPollerStateSurvivesRestart(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()
	p.pollRef(ctx, ref, time.Now())
	p.saveState()

	f.set("repos/o/r/issues/7/comments?per_page=100", `[{"id":40,"user":{"login":"amy"},"body":"lgtm"}]`)
	q, _ := newTestPoller(t, srv)
	q.statePath, q.events = p.statePath, p.events
	q.loadState()
	q.pollRef(ctx, ref, time.Now())

	evs := readGHEvents(t, p.events.path)
	if len(evs) != 1 || evs[0].Kind != ghKindComment || evs[0].Type != "issue" || evs[0].Body != "lgtm" {
		t.Fatalf("events after restart = %+v", evs)
	}
}

func TestGHPollerNotificationKicksRepoRefs(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	key := ghCacheKey(ref.Root, ref.Branch)
	ctx := context.Background()
	now := time.Now()

	f.set("notifications?all=true&per_page=50", `[{"updated_at":"2026-10-22T10:00:00Z","repository":{"full_name":"o/r"}}]`)
	p.pollNotifications(ctx, now)
	p.nextAt[key] = now.Add(time.Hour)

	p.pollNotifications(ctx, now)
	if !p.nextAt[key].After(now) {
		t.Fatal("poll interval not honored: second call ran before notifAt")
	}

	f.set("notifications?all=true&per_page=50", `[{"updated_at":"2026-10-22T10:05:00Z","repository":{"full_name":"O/R"}}]`)
	later := now.Add(2 * time.Minute)
	p.pollNotifications(ctx, later)
	if !p.nextAt[key].Equal(later) {
		t.Errorf("ref not kicked by a newer notification in its repo")
	}

	f.set("notifications?all=true&per_page=50", `[{"updated_at":"2026-10-22T10:09:00Z","repository":{"full_name":"x/other"}}]`)
	p.nextAt[key] = later.Add(time.Hour)
	p.pollNotifications(ctx, later.Add(2*time.Minute))
	if !p.nextAt[key].Equal(later.Add(time.Hour)) {
		t.Errorf("ref kicked by another repo's notification")
	}
}

func readGHEventsIfAny(t *testing.T, path string) []ghEvent {
	t.Helper()
	if _, err := os.Stat(path); os.IsNotExist(err) {
		return nil
	}
	return readGHEvents(t, path)
}

func TestGHPollerAppendFailureKeepsEventsForRetry(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()
	now := time.Now()
	p.pollRef(ctx, ref, now)

	f.set("repos/o/r/issues/7/comments?per_page=100", `[{"id":41,"user":{"login":"bob"},"body":"hi"}]`)
	logPath := p.events.path
	p.events.path = t.TempDir()
	if p.pollRef(ctx, ref, now.Add(time.Minute)) {
		t.Error("failed append reported a change")
	}
	if got := p.nextAt[ref.Key].Sub(now.Add(time.Minute)); got != ghTransientRetry {
		t.Errorf("retry in %s, want %s", got, ghTransientRetry)
	}

	p.events.path = logPath
	p.pollRef(ctx, ref, now.Add(2*time.Minute))
	evs := readGHEvents(t, logPath)
	if len(evs) != 1 || evs[0].Kind != ghKindComment || evs[0].Body != "hi" {
		t.Fatalf("events after retry = %+v", evs)
	}
}

func TestGHPollerWatcherRepollsInFlightRef(t *testing.T) {
	srv := httptest.NewServer(newFakeGitHub())
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	p.states[ref.Key] = &ghPRState{Repo: fakeRepo, Number: 7}
	p.inFlight[ref.Key] = true

	p.setWatcher(p.addWatcher(), []ghTarget{{Repo: fakeRepo, PR: 7}}, false)
	p.setNext(ref.Key, time.Now().Add(ghActiveInterval))

	if at := p.nextAt[ref.Key]; !at.IsZero() {
		t.Errorf("in-flight poll pushed the watcher's poll to %s", at)
	}
	p.setNext(ref.Key, time.Now().Add(ghActiveInterval))
	if p.nextAt[ref.Key].IsZero() {
		t.Error("repoll flag not consumed")
	}
}
