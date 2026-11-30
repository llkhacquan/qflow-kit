package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

type fakeWaitStep struct {
	evs []ghEvent
	st  *ghPRState
}

type fakeWaitSource struct {
	steps     []fakeWaitStep
	polls     int
	retargets []ghWaitSpec
}

func (f *fakeWaitSource) poll(context.Context) ([]ghEvent, *ghPRState, error) {
	step := f.steps[min(f.polls, len(f.steps)-1)]
	if f.polls >= len(f.steps) {
		step.evs = nil
	}
	f.polls++
	return step.evs, step.st, nil
}

func (f *fakeWaitSource) retarget(spec ghWaitSpec) { f.retargets = append(f.retargets, spec) }
func (f *fakeWaitSource) interval() time.Duration  { return time.Second }
func (f *fakeWaitSource) close()                   {}

func runFakeWaiter(spec ghWaitSpec, until []string, follow bool, quiet time.Duration, steps ...fakeWaitStep) (ghWaitResult, *fakeWaitSource, time.Duration) {
	src := &fakeWaitSource{steps: steps}
	start := time.Unix(1_700_000_000, 0)
	clock := start
	w := &ghWaiter{
		spec: spec, until: until, follow: follow, quiet: quiet, timeout: time.Minute, src: src,
		now:   func() time.Time { return clock },
		sleep: func(_ context.Context, d time.Duration) { clock = clock.Add(d) },
	}
	res := w.run(context.Background())
	return res, src, clock.Sub(start)
}

func TestGHWaiter(t *testing.T) {
	pr := ghWaitSpec{Repo: "o/r", PR: 7, Branch: "b"}
	ev := func(kind, to string) ghEvent { return ghEvent{Repo: "o/r", PR: 7, Kind: kind, To: to} }
	comment := func(body string) ghEvent { e := ev(ghKindComment, ""); e.Body = body; return e }
	open := &ghPRState{Repo: "o/r", Number: 7, State: "open", Checks: ghChecksPending}
	none := fakeWaitStep{st: open}

	cases := []struct {
		name        string
		until       []string
		quiet       time.Duration
		steps       []fakeWaitStep
		wantStatus  string
		wantChanges int
		wantElapsed time.Duration
	}{
		{"check failure exits at once despite quiet", []string{"any"}, 10 * time.Second,
			[]fakeWaitStep{none, {evs: []ghEvent{ev(ghKindChecks, ghChecksFailed)}, st: open}}, "changed", 1, time.Second},
		{"quiet window coalesces a comment burst", []string{"comment"}, 10 * time.Second,
			[]fakeWaitStep{{evs: []ghEvent{comment("a")}, st: open}, none, none, {evs: []ghEvent{comment("b")}, st: open}, none},
			"changed", 2, 13 * time.Second},
		{"already merged exits before any event", []string{"merged"}, 0,
			[]fakeWaitStep{{st: &ghPRState{Repo: "o/r", Number: 7, State: "merged"}}}, "changed", 0, 0},
		{"closed without merge stops with closed", []string{"comment"}, 0,
			[]fakeWaitStep{none, {evs: []ghEvent{ev(ghKindState, "closed")}, st: open}}, "closed", 1, time.Second},
		{"checks-done never fires on none", []string{"checks-done"}, 0,
			[]fakeWaitStep{{st: &ghPRState{Repo: "o/r", Number: 7, State: "open", Checks: ghChecksNone}}}, "timeout", 0, time.Minute},
		{"checks-done fires on a state already passed", []string{"checks-done"}, 0,
			[]fakeWaitStep{{st: &ghPRState{Repo: "o/r", Number: 7, State: "open", Checks: ghChecksPassed}}}, "changed", 0, 0},
		{"non-matching events are kept until timeout", []string{"merged"}, 0,
			[]fakeWaitStep{{evs: []ghEvent{comment("x")}, st: open}}, "timeout", 1, time.Minute},
		{"deadline inside the quiet window still reports the match", []string{"comment"}, 10 * time.Minute,
			[]fakeWaitStep{{evs: []ghEvent{comment("a")}, st: open}}, "changed", 1, time.Minute},
		{"events after the match in the same batch are returned", []string{"checks-failed"}, 0,
			[]fakeWaitStep{{evs: []ghEvent{ev(ghKindChecks, ghChecksFailed), comment("a")}, st: open}}, "changed", 2, 0},
		{"events after closed in the same batch are returned", []string{"comment"}, 0,
			[]fakeWaitStep{{evs: []ghEvent{ev(ghKindState, "closed"), ev(ghKindReview, "approved")}, st: open}}, "closed", 2, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res, _, elapsed := runFakeWaiter(pr, tc.until, false, tc.quiet, tc.steps...)
			if res.Status != tc.wantStatus || len(res.Changes) != tc.wantChanges || elapsed != tc.wantElapsed {
				t.Fatalf("status=%s changes=%d elapsed=%s, want %s %d %s", res.Status, len(res.Changes), elapsed, tc.wantStatus, tc.wantChanges, tc.wantElapsed)
			}
		})
	}
}

func TestGHWaiterExitCodes(t *testing.T) {
	want := map[string]int{"changed": 0, "timeout": 1, "closed": 2, "error": 3}
	for status, code := range want {
		if got := (ghWaitResult{Status: status}).exitCode(); got != code {
			t.Errorf("%s exit = %d, want %d", status, got, code)
		}
	}
}

func TestGHWaiterFollowMerge(t *testing.T) {
	pr := ghWaitSpec{Repo: "o/r", PR: 7, Branch: "b"}
	merged := ghEvent{Repo: "o/r", PR: 7, Kind: ghKindState, To: "merged", SHA: "m1"}
	runsDone := &ghPRState{Repo: "o/r", HeadSHA: "m1", Runs: map[int64]ghRunState{5: {Status: "completed", Conclusion: "success"}}}
	running := &ghPRState{Repo: "o/r", HeadSHA: "m1", Runs: map[int64]ghRunState{5: {Status: "in_progress"}}}

	res, src, _ := runFakeWaiter(pr, []string{"runs-done", "run-failed"}, true, 0,
		fakeWaitStep{evs: []ghEvent{merged}, st: &ghPRState{Repo: "o/r", Number: 7, State: "merged", MergeSHA: "m1"}},
		fakeWaitStep{st: running},
		fakeWaitStep{st: runsDone},
	)
	if res.Status != "changed" || res.Target.SHA != "m1" || res.Target.PR != 0 {
		t.Fatalf("result = %+v", res)
	}
	if len(src.retargets) != 1 || src.retargets[0].SHA != "m1" {
		t.Errorf("retargets = %+v", src.retargets)
	}
	if res.State == nil || res.State.Runs[5] != "completed/success" {
		t.Errorf("state = %+v", res.State)
	}
}

func TestGHWaiterFollowMergeIgnoresHeadRuns(t *testing.T) {
	pr := ghWaitSpec{Repo: "o/r", PR: 7, Branch: "b"}
	headDone := &ghPRState{Repo: "o/r", Number: 7, State: "open", HeadSHA: "h1",
		Runs: map[int64]ghRunState{4: {Status: "completed", Conclusion: "failure"}}}
	headFailed := ghEvent{Repo: "o/r", PR: 7, Kind: ghKindRun, To: "completed/failure", RunID: 4}
	merged := ghEvent{Repo: "o/r", PR: 7, Kind: ghKindState, To: "merged", SHA: "m1"}
	mergeDone := &ghPRState{Repo: "o/r", HeadSHA: "m1", Runs: map[int64]ghRunState{5: {Status: "completed", Conclusion: "success"}}}

	res, _, elapsed := runFakeWaiter(pr, []string{"runs-done", "run-failed"}, true, 0,
		fakeWaitStep{evs: []ghEvent{headFailed}, st: headDone},
		fakeWaitStep{st: headDone},
		fakeWaitStep{evs: []ghEvent{merged}, st: &ghPRState{Repo: "o/r", Number: 7, State: "merged", MergeSHA: "m1"}},
		fakeWaitStep{st: mergeDone},
	)
	if res.Status != "changed" || res.Target.SHA != "m1" || elapsed != 3*time.Second {
		t.Fatalf("status=%s target=%+v elapsed=%s", res.Status, res.Target, elapsed)
	}
}

func TestGHWaiterFollowFastForwardMergeIgnoresPRRuns(t *testing.T) {
	pr := ghWaitSpec{Repo: "o/r", PR: 7, Branch: "b"}
	merged := ghEvent{Repo: "o/r", PR: 7, Kind: ghKindState, To: "merged", SHA: "h1"}
	prRunFailed := ghEvent{Repo: "o/r", SHA: "h1", Kind: ghKindRun, To: "completed/failure", RunID: 4, Event: "pull_request"}
	prRun := ghRunState{Status: "completed", Conclusion: "failure", Event: "pull_request"}
	onlyPRRun := &ghPRState{Repo: "o/r", HeadSHA: "h1", Runs: map[int64]ghRunState{4: prRun}}
	deployRunning := &ghPRState{Repo: "o/r", HeadSHA: "h1", Runs: map[int64]ghRunState{4: prRun, 5: {Status: "in_progress", Event: "push"}}}
	deployDone := &ghPRState{Repo: "o/r", HeadSHA: "h1", Runs: map[int64]ghRunState{4: prRun, 5: {Status: "completed", Conclusion: "success", Event: "push"}}}

	res, _, elapsed := runFakeWaiter(pr, []string{"runs-done", "run-failed"}, true, 0,
		fakeWaitStep{evs: []ghEvent{merged}, st: &ghPRState{Repo: "o/r", Number: 7, State: "merged", MergeSHA: "h1"}},
		fakeWaitStep{evs: []ghEvent{prRunFailed}, st: onlyPRRun},
		fakeWaitStep{st: deployRunning},
		fakeWaitStep{st: deployDone},
	)
	if res.Status != "changed" || elapsed != 3*time.Second {
		t.Fatalf("status=%s elapsed=%s, want exit when the push run completes", res.Status, elapsed)
	}
	if _, ok := res.State.Runs[4]; ok {
		t.Errorf("pull_request run reported after merge: %+v", res.State.Runs)
	}
}

func TestGHWaiterFollowMergeSkipsHeadRunInMergeBatch(t *testing.T) {
	pr := ghWaitSpec{Repo: "o/r", PR: 7, Branch: "b"}
	merged := ghEvent{Repo: "o/r", PR: 7, Kind: ghKindState, To: "merged", SHA: "m1"}
	headFailed := ghEvent{Repo: "o/r", PR: 7, Kind: ghKindRun, To: "completed/failure", RunID: 4}
	mergeDone := &ghPRState{Repo: "o/r", HeadSHA: "m1", Runs: map[int64]ghRunState{5: {Status: "completed", Conclusion: "success"}}}

	res, _, elapsed := runFakeWaiter(pr, []string{"runs-done", "run-failed"}, true, 0,
		fakeWaitStep{evs: []ghEvent{merged, headFailed}, st: &ghPRState{Repo: "o/r", Number: 7, State: "merged", MergeSHA: "m1"}},
		fakeWaitStep{st: mergeDone},
	)
	if res.Status != "changed" || res.Target.SHA != "m1" || elapsed != time.Second || len(res.Changes) != 2 {
		t.Fatalf("status=%s target=%+v elapsed=%s changes=%d", res.Status, res.Target, elapsed, len(res.Changes))
	}
}

type failingWaitSource struct{ evs []ghEvent }

func (f *failingWaitSource) poll(context.Context) ([]ghEvent, *ghPRState, error) {
	return f.evs, nil, errors.New("github down")
}
func (f *failingWaitSource) retarget(ghWaitSpec)     {}
func (f *failingWaitSource) interval() time.Duration { return time.Second }
func (f *failingWaitSource) close()                  {}

func TestGHWaiterErrorKeepsEventsAlreadyRead(t *testing.T) {
	src := &failingWaitSource{evs: []ghEvent{{Repo: "o/r", PR: 7, Kind: ghKindComment}}}
	w := &ghWaiter{
		spec: ghWaitSpec{Repo: "o/r", PR: 7}, until: []string{"comment"}, timeout: time.Minute, src: src,
		now: time.Now, sleep: func(context.Context, time.Duration) {},
	}
	res := w.run(context.Background())
	if res.Status != "error" || len(res.Changes) != 1 {
		t.Fatalf("status=%s changes=%d", res.Status, len(res.Changes))
	}
}

type goneWaitSource struct{ closed bool }

func (g *goneWaitSource) poll(context.Context) ([]ghEvent, *ghPRState, error) {
	return nil, nil, errGHDaemonGone
}
func (g *goneWaitSource) retarget(ghWaitSpec)     {}
func (g *goneWaitSource) interval() time.Duration { return time.Second }
func (g *goneWaitSource) close()                  { g.closed = true }

func TestGHWaiterRecoversWhenDaemonGoes(t *testing.T) {
	pr := ghWaitSpec{Repo: "o/r", PR: 7, Branch: "b"}
	gone := &goneWaitSource{}
	next := &fakeWaitSource{steps: []fakeWaitStep{{
		evs: []ghEvent{{Repo: "o/r", PR: 7, Kind: ghKindComment}},
		st:  &ghPRState{Repo: "o/r", Number: 7, State: "open"},
	}}}
	var recoveredFor ghWaitSpec
	w := &ghWaiter{
		spec: pr, until: []string{"comment"}, timeout: time.Minute, src: gone,
		recover: func(spec ghWaitSpec) ghWaitSource { recoveredFor = spec; return next },
		now:     time.Now,
		sleep:   func(context.Context, time.Duration) {},
	}
	res := w.run(context.Background())
	if res.Status != "changed" || len(res.Changes) != 1 || !gone.closed || recoveredFor != pr {
		t.Fatalf("status=%s changes=%d closed=%v recovered=%+v", res.Status, len(res.Changes), gone.closed, recoveredFor)
	}
}

func TestGHPollSourceReplaysLogAndDiffsFromDaemonState(t *testing.T) {
	f := newFakeGitHub()
	f.set("repos/o/r/pulls/7", `{"number":7,"state":"closed","merged_at":"2026-10-25T10:00:00Z","merge_commit_sha":"m1","head":{"sha":"sha1","ref":"b"}}`)
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, _ := newTestPoller(t, srv)
	dir := t.TempDir()
	logPath, statePath := filepath.Join(dir, "ev.jsonl"), filepath.Join(dir, "state.json")
	writeEventLines(t, logPath,
		ghEvent{ID: 1, TS: time.Now(), Repo: fakeRepo, PR: 7, Kind: ghKindComment, Body: "seen"},
		ghEvent{ID: 2, TS: time.Now(), Repo: fakeRepo, PR: 7, Kind: ghKindComment, Body: "missed"},
		ghEvent{ID: 3, TS: time.Now(), Repo: fakeRepo, PR: 8, Kind: ghKindComment, Body: "other pr"},
	)
	data, _ := json.Marshal(map[string]*ghPRState{"k": {Repo: fakeRepo, Number: 7, State: "open", HeadSHA: "sha1", PolledAt: time.Now().Add(-time.Minute)}})
	if err := os.WriteFile(statePath, data, 0o600); err != nil {
		t.Fatal(err)
	}
	reader, err := newGHEventReader(logPath, "1")
	if err != nil {
		t.Fatal(err)
	}
	src := &ghPollSource{p: p, spec: ghWaitSpec{Repo: fakeRepo, PR: 7, Branch: "b"}, reader: reader, statePath: statePath}

	evs, st, err := src.poll(context.Background())
	if err != nil || st == nil {
		t.Fatalf("st=%v err=%v", st, err)
	}
	var bodies, states []string
	for _, e := range evs {
		switch e.Kind {
		case ghKindComment:
			bodies = append(bodies, e.Body)
		case ghKindState:
			states = append(states, e.To)
		}
	}
	if !slices.Equal(bodies, []string{"missed"}) || !slices.Equal(states, []string{"merged"}) {
		t.Fatalf("comments=%v states=%v", bodies, states)
	}
}

func TestGHPollSourcePRTargetUsesNumber(t *testing.T) {
	f := newFakeGitHub()
	f.set("repos/o/r/pulls/7", `{"number":7,"state":"open","merged_at":null,"head":{"sha":"sha1","ref":"fork-main"}}`)
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, _ := newTestPoller(t, srv)
	src := &ghPollSource{p: p, spec: ghWaitSpec{Repo: fakeRepo, PR: 7, Branch: "fork-main"}}
	_, st, err := src.poll(context.Background())
	if err != nil || st == nil || st.Number != 7 || st.Branch != "fork-main" {
		t.Fatalf("st=%+v err=%v", st, err)
	}
}

func TestGHDaemonSourceState(t *testing.T) {
	spec := ghWaitSpec{Repo: "o/r", PR: 7, Branch: "b"}
	cases := []struct {
		name      string
		startedAt time.Duration
		polledAt  time.Duration
		seenPoll  time.Duration
		seenAt    time.Duration
		wantState bool
		wantErr   bool
	}{
		{name: "fresh poll after start", startedAt: -time.Minute, polledAt: -10 * time.Second, wantState: true},
		{name: "poll older than start waits", startedAt: -time.Minute, polledAt: -2 * time.Minute},
		{name: "no fresh poll for 3m is an error", startedAt: -4 * time.Minute, polledAt: -5 * time.Minute, wantErr: true},
		{name: "same poll unseen-new for 3m awake is an error", startedAt: -10 * time.Minute, polledAt: -5 * time.Minute, seenPoll: -5 * time.Minute, seenAt: -4 * time.Minute, wantErr: true},
		{name: "old wall poll after sleep is not stale", startedAt: -30 * time.Minute, polledAt: -14 * time.Minute, seenPoll: -14 * time.Minute, seenAt: -10 * time.Second, wantState: true},
		{name: "new poll resets the stale clock", startedAt: -10 * time.Minute, polledAt: -5 * time.Second, seenPoll: -5 * time.Minute, seenAt: -4 * time.Minute, wantState: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now()
			path := filepath.Join(t.TempDir(), "s.json")
			polledAt := now.Add(tc.polledAt).Round(0)
			data, _ := json.Marshal(map[string]*ghPRState{"k": {Repo: "o/r", Number: 7, Checks: ghChecksPassed, PolledAt: polledAt}})
			if err := os.WriteFile(path, data, 0o600); err != nil {
				t.Fatal(err)
			}
			src := &ghDaemonSource{statePath: path, spec: spec, since: now.Add(tc.startedAt), seenAt: now.Add(tc.startedAt)}
			if tc.seenAt != 0 {
				src.polledAt, src.seenAt = now.Add(tc.seenPoll).Round(0), now.Add(tc.seenAt)
			}
			st, err := src.state()
			if (st != nil) != tc.wantState || (err != nil) != tc.wantErr {
				t.Fatalf("state=%v err=%v", st, err)
			}
		})
	}
}

func TestGHPollSourceReportsRepeatedFailures(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, _ := newTestPoller(t, srv)
	const runsPath = "repos/o/r/actions/runs?head_sha=m1&per_page=50"
	f.set(runsPath, `{"workflow_runs":[{"id":31,"name":"deploy","status":"in_progress","conclusion":null}]}`)
	src := &ghPollSource{p: p, spec: ghWaitSpec{Repo: fakeRepo, SHA: "m1"}}
	ctx := context.Background()
	if _, st, err := src.poll(ctx); err != nil || st == nil {
		t.Fatalf("first poll: st=%v err=%v", st, err)
	}

	srv.Close()
	for i := 1; i < ghWaitMaxFails; i++ {
		if _, st, err := src.poll(ctx); err != nil || st == nil {
			t.Fatalf("failure %d: want last state kept, got st=%v err=%v", i, st, err)
		}
	}
	if _, _, err := src.poll(ctx); err == nil {
		t.Fatalf("failure %d: want an error", ghWaitMaxFails)
	}
}

func TestGHWaitSpecMatchesAndStateHits(t *testing.T) {
	run := ghWaitSpec{Repo: "O/R", SHA: "s1", RunID: 9}
	if !run.matches(ghEvent{Repo: "o/r", Kind: ghKindRun, SHA: "s1", RunID: 9}) {
		t.Error("run event for the watched run not matched")
	}
	if run.matches(ghEvent{Repo: "o/r", Kind: ghKindRun, SHA: "s1", RunID: 8}) {
		t.Error("other run on the same sha matched a --run target")
	}
	st := &ghPRState{Runs: map[int64]ghRunState{9: {Status: "completed", Conclusion: "timed_out"}, 8: {Status: "in_progress"}}}
	if !run.stateHits("runs-done", st) || !run.stateHits("run-failed", st) {
		t.Error("--run target should see only run 9, which is done and failed")
	}
	sha := ghWaitSpec{Repo: "o/r", SHA: "s1"}
	if sha.stateHits("runs-done", st) {
		t.Error("runs-done with a run still in progress")
	}
	if sha.stateHits("runs-done", &ghPRState{}) {
		t.Error("runs-done with zero runs")
	}
	if ghRunFailed("completed/cancelled") || !ghRunFailed("completed/failure") {
		t.Error("ghRunFailed conclusions")
	}
}

func writeEventLines(t *testing.T, path string, evs ...ghEvent) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	for _, e := range evs {
		b, _ := json.Marshal(e)
		f.Write(append(b, '\n'))
	}
}

func TestGHEventReader(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ev.jsonl")
	ts := time.Date(2026, 10, 22, 10, 0, 0, 0, time.UTC)
	writeEventLines(t, path+".1", ghEvent{ID: 1, TS: ts, Kind: "a"})
	writeEventLines(t, path, ghEvent{ID: 2, TS: ts.Add(time.Minute), Kind: "b"})

	fromNow, err := newGHEventReader(path, "")
	if err != nil || fromNow.cursor != 2 {
		t.Fatalf("default cursor = %d, %v; want 2", fromNow.cursor, err)
	}
	if evs, _ := fromNow.next(); len(evs) != 0 {
		t.Fatalf("unchanged file returned %d events", len(evs))
	}

	big := strings.Repeat("x", 200<<10)
	writeEventLines(t, path, ghEvent{ID: 3, TS: ts.Add(2 * time.Minute), Kind: "c", Body: big})
	evs, err := fromNow.next()
	if err != nil || len(evs) != 1 || evs[0].ID != 3 || len(evs[0].Body) != len(big) {
		t.Fatalf("after append: %d events, err %v", len(evs), err)
	}

	os.Rename(path+".1", path+".2")
	os.Rename(path, path+".1")
	writeEventLines(t, path, ghEvent{ID: 4, TS: ts.Add(3 * time.Minute), Kind: "d"})
	if evs, _ := fromNow.next(); len(evs) != 1 || evs[0].ID != 4 {
		t.Fatalf("after rotation got %+v", evs)
	}

	byID, _ := newGHEventReader(path, "1")
	if evs, _ := byID.next(); len(evs) != 3 || evs[0].ID != 2 {
		t.Errorf("--since 1 replayed %d events", len(evs))
	}
	byTime, _ := newGHEventReader(path, ts.Add(90*time.Second).Format(time.RFC3339))
	if evs, _ := byTime.next(); len(evs) != 2 || evs[0].ID != 3 {
		t.Errorf("--since time replayed %d events", len(evs))
	}
	if _, err := newGHEventReader(path, "yesterday"); err == nil {
		t.Error("bad --since accepted")
	}
	missing, err := newGHEventReader(filepath.Join(t.TempDir(), "none.jsonl"), "")
	if err != nil || missing.cursor != 0 {
		t.Errorf("missing log: cursor %d err %v", missing.cursor, err)
	}
}

func TestGHEventReaderRotationMidScan(t *testing.T) {
	path := filepath.Join(t.TempDir(), "ev.jsonl")
	ts := time.Date(2026, 10, 22, 10, 0, 0, 0, time.UTC)
	writeEventLines(t, path, ghEvent{ID: 1, TS: ts, Kind: "a"})
	r, _ := newGHEventReader(path, "")
	writeEventLines(t, path, ghEvent{ID: 2, TS: ts, Kind: "b"})

	rotated := false
	r.scanned = func(p string) {
		if p == path+".1" && !rotated {
			rotated = true
			os.Rename(path, path+".1")
			writeEventLines(t, path, ghEvent{ID: 3, TS: ts, Kind: "c"})
		}
	}
	evs, err := r.next()
	var ids []int64
	for _, e := range evs {
		ids = append(ids, e.ID)
	}
	if err != nil || !slices.Equal(ids, []int64{2, 3}) {
		t.Fatalf("ids = %v, err %v; want [2 3]", ids, err)
	}
	if evs, _ := r.next(); len(evs) != 0 {
		t.Errorf("rescan replayed %d events", len(evs))
	}
}

func TestParseGHUntilRejectsPRConditionsOnRunTargets(t *testing.T) {
	cases := []struct {
		name    string
		until   string
		pr      bool
		wantErr bool
	}{
		{"pr takes comment", "comment,merged", true, false},
		{"sha takes run conditions", "runs-done|run-failed,any", false, false},
		{"sha rejects comment", "comment", false, true},
		{"sha rejects checks-done", "runs-done,checks-done", false, true},
		{"unknown value", "deploy", true, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := parseGHUntil(tc.until, tc.pr); (err != nil) != tc.wantErr {
				t.Fatalf("err = %v, wantErr %v", err, tc.wantErr)
			}
		})
	}
}

func TestGHDaemonSourceSinceKeepsStaleState(t *testing.T) {
	srv := httptest.NewServer(newFakeGitHub())
	defer srv.Close()
	p, _ := newTestPoller(t, srv)
	prev := globalGHPoller.Swap(p)
	t.Cleanup(func() { globalGHPoller.Store(prev) })
	sock := filepath.Join(shortTempDir(t), "d.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go newDaemon().acceptLoop(ln)

	for _, tc := range []struct {
		since    string
		wantKept bool
	}{{"", false}, {"5", true}} {
		spec := ghWaitSpec{Repo: fakeRepo, PR: 9}
		key := spec.target().key()
		p.mu.Lock()
		p.states[key] = &ghPRState{Repo: fakeRepo, Number: 9, PolledAt: time.Now().Add(-time.Hour)}
		p.mu.Unlock()
		reader, err := newGHEventReader(filepath.Join(t.TempDir(), "ev.jsonl"), tc.since)
		if err != nil {
			t.Fatal(err)
		}
		src, err := newGHDaemonSource(sock, reader, filepath.Join(t.TempDir(), "s.json"), spec)
		if err != nil {
			t.Fatal(err)
		}
		p.mu.Lock()
		_, kept := p.states[key]
		p.mu.Unlock()
		src.close()
		if kept != tc.wantKept {
			t.Errorf("since=%q: stale state kept=%v, want %v", tc.since, kept, tc.wantKept)
		}
	}
}

func TestServeGHWatchRegistersClientTargets(t *testing.T) {
	srv := httptest.NewServer(newFakeGitHub())
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	prev := globalGHPoller.Swap(p)
	t.Cleanup(func() { globalGHPoller.Store(prev) })

	sock := filepath.Join(shortTempDir(t), "d.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go newDaemon().acceptLoop(ln)
	p.pollRef(context.Background(), ref, time.Now())

	covered := ghWaitSpec{Repo: "o/r", PR: 7, Branch: ref.Branch}
	src, err := newGHDaemonSource(sock, &ghEventReader{}, filepath.Join(t.TempDir(), "s.json"), covered)
	if err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	n := len(p.watchRefsLocked())
	p.mu.Unlock()
	if n != 1 {
		t.Fatalf("branch already watched as a worktree ref got polled twice: %d refs", n)
	}

	src.retarget(ghWaitSpec{Repo: "o/r", SHA: "abcdef1"})
	waitFor(t, "sha target registered", func() bool {
		p.mu.Lock()
		defer p.mu.Unlock()
		_, ok := p.watchRefsLocked()[ghTarget{Repo: "o/r", SHA: "abcdef1"}.key()]
		return ok
	})

	src.close()
	waitFor(t, "watcher dropped on disconnect", func() bool {
		p.mu.Lock()
		defer p.mu.Unlock()
		return len(p.watchers) == 0
	})
}

func TestOpenGHWaitSourceFallsBack(t *testing.T) {
	spec := ghWaitSpec{Repo: "o/r", SHA: "abcdef1"}
	if _, ok := openGHWaitSource(filepath.Join(t.TempDir(), "none.sock"), nil, &ghEventReader{}, "", spec).(*ghPollSource); !ok {
		t.Error("no daemon socket: want the polling fallback")
	}

	sock := filepath.Join(shortTempDir(t), "old.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			readEnvelope(json.NewDecoder(c))
			c.Close()
		}
	}()
	if _, ok := openGHWaitSource(sock, nil, &ghEventReader{}, "", spec).(*ghPollSource); !ok {
		t.Error("daemon without gh_watch support: want the polling fallback")
	}
}

func TestGHPollerWatchedIdlePRPollsFast(t *testing.T) {
	f := newFakeGitHub()
	f.set("repos/o/r/commits/sha1/check-runs?per_page=100",
		`{"check_runs":[{"name":"test","status":"completed","conclusion":"success"}]}`)
	f.set("repos/o/r/actions/runs?head_sha=sha1&per_page=50",
		`{"workflow_runs":[{"id":11,"name":"CI","status":"completed","conclusion":"success"}]}`)
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, ref := newTestPoller(t, srv)
	ctx := context.Background()
	now := time.Now()

	p.pollRef(ctx, ref, now)
	if got := p.nextAt[ref.Key].Sub(now); got != cfgGhCacheTTL() {
		t.Fatalf("idle PR with no waiter polls in %s, want %s", got, cfgGhCacheTTL())
	}
	id := p.addWatcher()
	p.setWatcher(id, []ghTarget{{Repo: fakeRepo, PR: 7, Branch: fakeBranch}}, false)
	p.pollRef(ctx, ref, now)
	if got := p.nextAt[ref.Key].Sub(now); got != ghActiveInterval {
		t.Errorf("idle PR with a gh-wait client polls in %s, want %s", got, ghActiveInterval)
	}
	p.dropWatcher(id)
	p.pollRef(ctx, ref, now)
	if got := p.nextAt[ref.Key].Sub(now); got != cfgGhCacheTTL() {
		t.Errorf("after the client left, polls in %s", got)
	}
}

func shortTempDir(t *testing.T) string {
	t.Helper()
	dir, err := os.MkdirTemp("", "gw")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}

func TestGHPollerSHATarget(t *testing.T) {
	f := newFakeGitHub()
	srv := httptest.NewServer(f)
	defer srv.Close()
	p, _ := newTestPoller(t, srv)
	const runsPath = "repos/o/r/actions/runs?head_sha=m1&per_page=50"
	tgt := ghTarget{Repo: fakeRepo, SHA: "m1"}
	ref := ghWatchRef{Key: tgt.key(), Repo: tgt.Repo, SHA: tgt.SHA}
	ctx := context.Background()

	f.set(runsPath, `{"workflow_runs":[{"id":31,"name":"deploy","status":"in_progress","conclusion":null}]}`)
	p.pollRef(ctx, ref, time.Now())
	if got := ghNextInterval(p.states[ref.Key]); got != ghActiveInterval {
		t.Errorf("sha target with a running run polls every %s", got)
	}
	f.set(runsPath, `{"workflow_runs":[]}`)
	p.pollRef(ctx, ref, time.Now())
	f.set(runsPath, `{"workflow_runs":[{"id":31,"name":"deploy","status":"completed","conclusion":"failure"}]}`)
	p.pollRef(ctx, ref, time.Now())

	evs := readGHEvents(t, p.events.path)
	if len(evs) != 1 || evs[0].Kind != ghKindRun || evs[0].To != "completed/failure" || evs[0].SHA != "m1" || evs[0].LogTail != "boom" {
		t.Fatalf("events = %+v", evs)
	}
	ghCacheMu.Lock()
	_, cached := ghCache[ref.Key]
	ghCacheMu.Unlock()
	if cached {
		t.Error("client target wrote a sidebar card cache entry")
	}
}

func TestRecordGHWait(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("CLAUDE_CODE_SESSION_ID", "abc-123")
	args := []string{"--pr", "7", "--until", "review"}
	remove := recordGHWait(args)
	path := filepath.Join(ghWaitsDir(), fmt.Sprintf("abc-123-%d.json", os.Getpid()))
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var rec ghWaitRecord
	if err := json.Unmarshal(b, &rec); err != nil {
		t.Fatal(err)
	}
	start, _ := procLstart(os.Getpid())
	cwd, _ := os.Getwd()
	if rec.SID != "abc-123" || rec.Pid != os.Getpid() || rec.ProcStart != start || !slices.Equal(rec.Args, args) || rec.Cwd != cwd || rec.Since == 0 {
		t.Fatalf("record = %+v", rec)
	}
	remove()
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("record left after remove: %v", err)
	}
}

func TestGHWaitSignalCtxKilledOnlyBySIGTERM(t *testing.T) {
	for _, tc := range []struct {
		sig    syscall.Signal
		killed bool
	}{{syscall.SIGTERM, true}, {syscall.SIGINT, false}} {
		ctx, killed, stop := ghWaitSignalCtx()
		syscall.Kill(os.Getpid(), tc.sig)
		select {
		case <-ctx.Done():
		case <-time.After(5 * time.Second):
			t.Fatalf("%v did not cancel the wait", tc.sig)
		}
		if killed() != tc.killed {
			t.Errorf("killed() after %v = %v, want %v", tc.sig, killed(), tc.killed)
		}
		stop()
	}
	ctx, killed, stop := ghWaitSignalCtx()
	stop()
	if ctx.Err() == nil || killed() {
		t.Fatalf("stop: ctx err %v, killed %v", ctx.Err(), killed())
	}
}

func TestRecordGHWaitNeedsSession(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	for _, sid := range []string{"", "../x"} {
		t.Setenv("CLAUDE_CODE_SESSION_ID", sid)
		recordGHWait([]string{"--pr", "7"})()
		if _, err := os.Stat(ghWaitsDir()); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("sid %q wrote a record dir: %v", sid, err)
		}
	}
}

func TestProcLstartMatchesPS(t *testing.T) {
	cmd := exec.Command("ps", "-o", "lstart=", "-p", strconv.Itoa(os.Getpid()))
	cmd.Env = append(os.Environ(), "TZ=UTC", "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	got, err := procLstart(os.Getpid())
	if err != nil || normSpaces(got) != normSpaces(string(out)) {
		t.Fatalf("procLstart = %q, %v; ps = %q", got, err, out)
	}
}
