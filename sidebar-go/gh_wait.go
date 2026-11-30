package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"maps"
	"net"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"qflow/internal/role"
	"qflow/internal/sidebarstate"
)

const (
	ghWaitExitChanged = 0
	ghWaitExitTimeout = 1
	ghWaitExitClosed  = 2
	ghWaitExitError   = 3

	ghWaitTick         = time.Second
	ghWaitStaleAfter   = 3 * time.Minute
	ghWaitMaxFails     = 3
	ghWaitReconnectFor = 10 * time.Second
	ghEventMaxLine     = 16 << 20
)

var (
	ghWaitUntils    = []string{"any", "comment", "review", "checks-done", "checks-failed", "merged", "closed", "runs-done", "run-failed"}
	ghRunFailures   = []string{"failure", "timed_out", "startup_failure"}
	errGHDaemonGone = errors.New("sidebar-go daemon connection lost")
)

type ghWaitSpec struct {
	Repo   string `json:"repo"`
	PR     int    `json:"pr,omitempty"`
	Branch string `json:"branch,omitempty"`
	SHA    string `json:"sha,omitempty"`
	RunID  int64  `json:"run_id,omitempty"`
	Merged bool   `json:"merged,omitempty"`
}

func (s ghWaitSpec) target() ghTarget {
	if s.PR != 0 {
		return ghTarget{Repo: s.Repo, PR: s.PR, Branch: s.Branch}
	}
	return ghTarget{Repo: s.Repo, SHA: s.SHA}
}

func (s ghWaitSpec) label() string {
	if s.PR != 0 {
		return fmt.Sprintf("%s#%d", s.Repo, s.PR)
	}
	return s.Repo + "@" + s.SHA
}

func (s ghWaitSpec) matches(e ghEvent) bool {
	if !strings.EqualFold(e.Repo, s.Repo) {
		return false
	}
	if s.PR != 0 {
		return e.PR == s.PR
	}
	return e.Kind == ghKindRun && e.SHA == s.SHA && (s.RunID == 0 || e.RunID == s.RunID) && !s.prRunAfterMerge(e.Event)
}

func (s ghWaitSpec) prRunAfterMerge(event string) bool {
	return s.Merged && event == "pull_request"
}

func (s ghWaitSpec) withoutPRRuns(runs map[int64]ghRunState) map[int64]ghRunState {
	out := maps.Clone(runs)
	maps.DeleteFunc(out, func(_ int64, r ghRunState) bool { return s.prRunAfterMerge(r.Event) })
	return out
}

func (s ghWaitSpec) pickState(states map[string]*ghPRState) *ghPRState {
	var best *ghPRState
	for _, st := range states {
		if st == nil || !strings.EqualFold(st.Repo, s.Repo) {
			continue
		}
		if s.PR != 0 && st.Number != s.PR || s.PR == 0 && st.HeadSHA != s.SHA {
			continue
		}
		if best == nil || st.PolledAt.After(best.PolledAt) {
			best = st
		}
	}
	return best
}

func (s ghWaitSpec) runs(st *ghPRState) map[int64]ghRunState {
	if s.RunID == 0 {
		return s.withoutPRRuns(st.Runs)
	}
	if r, ok := st.Runs[s.RunID]; ok {
		return map[int64]ghRunState{s.RunID: r}
	}
	return nil
}

func ghRunFailed(to string) bool {
	conclusion, ok := strings.CutPrefix(to, "completed/")
	return ok && slices.Contains(ghRunFailures, conclusion)
}

func ghEventHits(until string, e ghEvent) bool {
	switch until {
	case "any":
		return true
	case "comment":
		return e.Kind == ghKindComment
	case "review":
		return e.Kind == ghKindReview
	case "checks-done":
		return e.Kind == ghKindChecks && (e.To == ghChecksPassed || e.To == ghChecksFailed)
	case "checks-failed":
		return e.Kind == ghKindChecks && e.To == ghChecksFailed
	case "merged", "closed":
		return e.Kind == ghKindState && e.To == until
	case "run-failed":
		return e.Kind == ghKindRun && ghRunFailed(e.To)
	}
	return false
}

func (s ghWaitSpec) stateHits(until string, st *ghPRState) bool {
	switch until {
	case "merged", "closed":
		return s.PR != 0 && st.State == until
	case "checks-done":
		return s.PR != 0 && (st.Checks == ghChecksPassed || st.Checks == ghChecksFailed)
	case "checks-failed":
		return s.PR != 0 && st.Checks == ghChecksFailed
	case "runs-done":
		runs := s.runs(st)
		if len(runs) == 0 {
			return false
		}
		for _, r := range runs {
			if r.Status != "completed" {
				return false
			}
		}
		return true
	case "run-failed":
		for _, r := range s.runs(st) {
			if ghRunFailed(r.String()) {
				return true
			}
		}
	}
	return false
}

func ghQuietKind(kind string) bool { return kind == ghKindComment || kind == ghKindReview }

type ghWaitSource interface {
	poll(ctx context.Context) ([]ghEvent, *ghPRState, error)
	retarget(spec ghWaitSpec)
	interval() time.Duration
	close()
}

type ghEventReader struct {
	path   string
	cursor int64
	after  time.Time
	size   int64
	ino    uint64
	resume bool

	scanned func(path string)
}

func newGHEventReader(path, since string) (*ghEventReader, error) {
	r := &ghEventReader{path: path, resume: since != ""}
	if since == "" {
		_, err := r.next()
		return r, err
	}
	if id, err := strconv.ParseInt(since, 10, 64); err == nil {
		r.cursor = id
		return r, nil
	}
	t, err := time.Parse(time.RFC3339, since)
	if err != nil {
		return nil, fmt.Errorf("--since %q: want an event id or RFC3339 time", since)
	}
	r.after = t
	return r, nil
}

func (r *ghEventReader) next() ([]ghEvent, error) {
	ino, size, err := ghFileID(r.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if ino == r.ino && size == r.size {
		return nil, nil
	}
	start := r.cursor
	for range ghEventsKeep {
		r.cursor = start
		var out []ghEvent
		for _, p := range []string{r.path + ".2", r.path + ".1", r.path} {
			if err := r.scan(p, &out); err != nil {
				r.cursor = start
				return nil, err
			}
			if r.scanned != nil {
				r.scanned(p)
			}
		}
		after, afterSize, err := ghFileID(r.path)
		if err == nil && after == ino {
			r.ino, r.size = ino, size
			return out, nil
		}
		ino, size = after, afterSize
	}
	r.cursor = start
	return nil, nil
}

func ghFileID(path string) (ino uint64, size int64, err error) {
	fi, err := os.Stat(path)
	if err != nil {
		return 0, 0, err
	}
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		ino = st.Ino
	}
	return ino, fi.Size(), nil
}

func (r *ghEventReader) scan(path string, out *[]ghEvent) error {
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64<<10), ghEventMaxLine)
	for sc.Scan() {
		var e ghEvent
		if json.Unmarshal(sc.Bytes(), &e) != nil || e.ID <= r.cursor {
			continue
		}
		r.cursor = e.ID
		if e.TS.After(r.after) {
			*out = append(*out, e)
		}
	}
	return sc.Err()
}

type ghDaemonSource struct {
	conn      net.Conn
	enc       *json.Encoder
	gone      atomic.Bool
	reader    *ghEventReader
	statePath string
	spec      ghWaitSpec
	since     time.Time
	polledAt  time.Time
	seenAt    time.Time
}

func newGHDaemonSource(sock string, reader *ghEventReader, statePath string, spec ghWaitSpec) (*ghDaemonSource, error) {
	conn, err := net.DialTimeout("unix", sock, time.Second)
	if err != nil {
		return nil, err
	}
	enc, dec := json.NewEncoder(conn), json.NewDecoder(conn)
	since := time.Now()
	if err := writeMsg(enc, msgGHWatch, ghWatchMsg{Targets: []ghTarget{spec.target()}, KeepState: reader.resume}); err != nil {
		conn.Close()
		return nil, err
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	env, err := readEnvelope(dec)
	if err != nil || env.T != msgGHWatchOK {
		conn.Close()
		return nil, fmt.Errorf("daemon did not accept gh_watch: %v", err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	s := &ghDaemonSource{conn: conn, enc: enc, reader: reader, statePath: statePath, spec: spec, since: since, seenAt: since}
	go func() {
		for {
			if _, err := readEnvelope(dec); err != nil {
				s.gone.Store(true)
				return
			}
		}
	}()
	return s, nil
}

func (s *ghDaemonSource) poll(context.Context) ([]ghEvent, *ghPRState, error) {
	if s.gone.Load() {
		return nil, nil, errGHDaemonGone
	}
	st, err := s.state()
	if err != nil {
		return nil, nil, err
	}
	evs, err := s.reader.next()
	if err != nil {
		return nil, nil, err
	}
	var out []ghEvent
	for _, e := range evs {
		if s.spec.matches(e) {
			out = append(out, e)
		}
	}
	return out, st, nil
}

func readGHWatchState(path string, spec ghWaitSpec) *ghPRState {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var states map[string]*ghPRState
	if json.Unmarshal(data, &states) != nil {
		return nil
	}
	return spec.pickState(states)
}

func (s *ghDaemonSource) state() (*ghPRState, error) {
	st := readGHWatchState(s.statePath, s.spec)
	if st != nil && !st.PolledAt.Before(s.since) && st.PolledAt.After(s.polledAt) {
		s.polledAt, s.seenAt = st.PolledAt, time.Now()
	}
	// staleness on own monotonic clock, not PolledAt wall time: darwin monotonic stops in sleep, so a laptop nap is not a dead daemon
	if idle := time.Since(s.seenAt); idle > ghWaitStaleAfter {
		if s.polledAt.IsZero() {
			return nil, fmt.Errorf("daemon has not polled %s since gh-wait started %s ago; see sidebar-go.log in the sidebar-go state dir", s.spec.label(), idle.Round(time.Second))
		}
		return nil, fmt.Errorf("daemon has not polled %s for %s; see sidebar-go.log in the sidebar-go state dir", s.spec.label(), idle.Round(time.Second))
	}
	if s.polledAt.IsZero() {
		return nil, nil
	}
	return st, nil
}

func (s *ghDaemonSource) retarget(spec ghWaitSpec) {
	s.spec, s.since = spec, time.Now()
	s.polledAt, s.seenAt = time.Time{}, s.since
	if writeMsg(s.enc, msgGHWatch, ghWatchMsg{Targets: []ghTarget{spec.target()}}) != nil {
		s.gone.Store(true)
	}
}

func (s *ghDaemonSource) interval() time.Duration { return ghWaitTick }
func (s *ghDaemonSource) close()                  { s.conn.Close() }

type ghPollSource struct {
	p         *ghPoller
	spec      ghWaitSpec
	prev      *ghPRState
	fails     int
	reader    *ghEventReader
	statePath string
	seeded    bool
}

func newGHPollSource(client *ghClient, reader *ghEventReader, statePath string, spec ghWaitSpec) *ghPollSource {
	return &ghPollSource{p: &ghPoller{client: client, logTail: ghRunLogTail}, spec: spec, reader: reader, statePath: statePath}
}

func (s *ghPollSource) seed(now time.Time) ([]ghEvent, error) {
	s.seeded = true
	if st := readGHWatchState(s.statePath, s.spec); st != nil && !st.PolledAt.Before(now.Add(-ghWatchStateFresh)) {
		s.prev = st
	}
	if s.reader == nil {
		return nil, nil
	}
	evs, err := s.reader.next()
	if err != nil {
		return nil, err
	}
	var out []ghEvent
	for _, e := range evs {
		if s.spec.matches(e) {
			out = append(out, e)
		}
	}
	return out, nil
}

func (s *ghPollSource) poll(ctx context.Context) ([]ghEvent, *ghPRState, error) {
	t := s.spec.target()
	now := time.Now()
	var out []ghEvent
	if !s.seeded {
		logged, err := s.seed(now)
		if err != nil {
			return nil, nil, err
		}
		out = logged
	}
	cur, evs, err := s.p.fetchTarget(ctx, ghWatchRef{Repo: t.Repo, PR: t.PR, Branch: t.Branch, SHA: t.SHA}, s.prev, now)
	if err != nil {
		s.fails++
		if s.prev == nil || s.fails >= ghWaitMaxFails {
			return out, nil, err
		}
		debugLog("gh-wait: poll: %v", err)
		return out, s.prev, nil
	}
	s.prev, s.fails = cur, 0
	for _, e := range evs {
		if s.spec.matches(e) {
			e.TS = now
			out = append(out, e)
		}
	}
	return out, cur, nil
}

func (s *ghPollSource) retarget(spec ghWaitSpec) { s.spec, s.prev, s.fails = spec, nil, 0 }
func (s *ghPollSource) interval() time.Duration  { return ghActiveInterval }
func (s *ghPollSource) close()                   {}

type ghWaitState struct {
	PR       int              `json:"pr,omitempty"`
	State    string           `json:"state,omitempty"`
	Head     string           `json:"head,omitempty"`
	MergeSHA string           `json:"merge_sha,omitempty"`
	Checks   string           `json:"checks,omitempty"`
	Failed   []string         `json:"failed,omitempty"`
	Pending  []string         `json:"pending,omitempty"`
	Review   string           `json:"review,omitempty"`
	Runs     map[int64]string `json:"runs,omitempty"`
}

type ghWaitResult struct {
	Status  string       `json:"status"`
	Target  ghWaitSpec   `json:"target"`
	Changes []ghEvent    `json:"changes"`
	State   *ghWaitState `json:"state,omitempty"`
	Cursor  int64        `json:"cursor"`
	Error   string       `json:"error,omitempty"`
}

func (r ghWaitResult) exitCode() int {
	switch r.Status {
	case "changed":
		return ghWaitExitChanged
	case "timeout":
		return ghWaitExitTimeout
	case "closed":
		return ghWaitExitClosed
	}
	return ghWaitExitError
}

type ghWaiter struct {
	spec    ghWaitSpec
	until   []string
	follow  bool
	quiet   time.Duration
	timeout time.Duration
	src     ghWaitSource
	recover func(ghWaitSpec) ghWaitSource
	cursor  func() int64
	now     func() time.Time
	sleep   func(context.Context, time.Duration)
	last    *ghPRState
}

func (w *ghWaiter) wants(until string) bool { return slices.Contains(w.until, until) }

func (w *ghWaiter) heldForMerge(until string) bool {
	return w.follow && w.spec.PR != 0 && (until == "runs-done" || until == "run-failed")
}

func (w *ghWaiter) followTo(sha string) bool {
	if !w.follow || w.spec.PR == 0 || sha == "" {
		return false
	}
	w.spec = ghWaitSpec{Repo: w.spec.Repo, SHA: sha, Merged: true}
	w.src.retarget(w.spec)
	w.last = nil
	return true
}

func (w *ghWaiter) run(ctx context.Context) ghWaitResult {
	res := ghWaitResult{Changes: []ghEvent{}}
	finish := func(status string) ghWaitResult {
		res.Status, res.Target, res.State = status, w.spec, w.spec.stateOf(w.last)
		if w.cursor != nil {
			res.Cursor = w.cursor()
		}
		return res
	}
	deadline := w.now().Add(w.timeout)
	var quietUntil time.Time
	matched := false
	for {
		if ctx.Err() != nil {
			res.Error = ctx.Err().Error()
			return finish("error")
		}
		evs, st, err := w.src.poll(ctx)
		if errors.Is(err, errGHDaemonGone) && w.recover != nil {
			w.src.close()
			w.src = w.recover(w.spec)
			continue
		}
		if err != nil {
			res.Changes = append(res.Changes, evs...)
			res.Error = err.Error()
			return finish("error")
		}
		done := ""
		for _, e := range evs {
			res.Changes = append(res.Changes, e)
			if done != "" || !w.spec.matches(e) {
				continue
			}
			if e.Kind == ghKindState && e.To == "merged" && w.followTo(e.SHA) {
				st = nil
				continue
			}
			if e.Kind == ghKindState && e.To == "closed" && !w.wants("closed") {
				done = "closed"
				continue
			}
			for _, u := range w.until {
				if !w.heldForMerge(u) && ghEventHits(u, e) {
					if w.quiet == 0 || !ghQuietKind(e.Kind) {
						done = "changed"
					}
					matched = true
				}
			}
			if matched && ghQuietKind(e.Kind) {
				quietUntil = w.now().Add(w.quiet)
			}
		}
		if done != "" {
			if st != nil {
				w.last = st
			}
			return finish(done)
		}
		if st != nil {
			w.last = st
			if st.State == "merged" && w.followTo(st.MergeSHA) {
				continue
			}
			if w.spec.PR != 0 && st.State == "closed" && !w.wants("closed") {
				return finish("closed")
			}
			for _, u := range w.until {
				if !w.heldForMerge(u) && w.spec.stateHits(u, st) {
					return finish("changed")
				}
			}
		}
		now := w.now()
		if matched && (!now.Before(quietUntil) || !now.Before(deadline)) {
			return finish("changed")
		}
		if !now.Before(deadline) {
			return finish("timeout")
		}
		wait := min(w.src.interval(), deadline.Sub(now))
		if matched {
			wait = min(wait, quietUntil.Sub(now))
		}
		w.sleep(ctx, wait)
	}
}

func (s ghWaitSpec) stateOf(st *ghPRState) *ghWaitState {
	if st == nil {
		return nil
	}
	out := &ghWaitState{
		PR: st.Number, State: st.State, Head: st.HeadSHA, MergeSHA: st.MergeSHA,
		Checks: st.Checks, Failed: st.Failed, Pending: st.Pending, Review: st.Review,
	}
	if runs := s.withoutPRRuns(st.Runs); len(runs) > 0 {
		out.Runs = make(map[int64]string, len(runs))
		for id, r := range runs {
			out.Runs[id] = r.String()
		}
	}
	return out
}

func sleepCtx(ctx context.Context, d time.Duration) {
	t := time.NewTimer(max(d, 0))
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}

type ghWaitOpts struct {
	repo, branch, sha, since, until, state string
	pr                                     int
	run                                    int64
	follow, noDrafts                       bool
	timeout, quiet                         int
}

func parseGHWaitOpts(args []string) (ghWaitOpts, error) {
	var o ghWaitOpts
	fs := flag.NewFlagSet("gh-wait", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.IntVar(&o.pr, "pr", 0, "")
	fs.StringVar(&o.branch, "branch", "", "")
	fs.StringVar(&o.sha, "sha", "", "")
	fs.Int64Var(&o.run, "run", 0, "")
	fs.StringVar(&o.repo, "repo", "", "")
	fs.StringVar(&o.until, "until", "", "")
	fs.BoolVar(&o.follow, "follow-merge", false, "")
	fs.IntVar(&o.timeout, "timeout", 600, "")
	fs.IntVar(&o.quiet, "quiet", 10, "")
	fs.StringVar(&o.since, "since", "", "")
	fs.StringVar(&o.state, "state", "", "")
	fs.BoolVar(&o.noDrafts, "no-drafts", false, "")
	if err := fs.Parse(args); err != nil {
		return o, err
	}
	if fs.NArg() > 0 {
		return o, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	if o.timeout <= 0 || o.quiet < 0 {
		return o, errors.New("--timeout must be > 0 and --quiet >= 0")
	}
	if o.repoMode() {
		if o.pr != 0 || o.branch != "" || o.sha != "" || o.run != 0 || o.follow || o.since != "" {
			return o, errors.New("--until pr-update watches every open PR of --repo; it takes no --pr, --branch, --sha, --run, --follow-merge or --since")
		}
		return o, nil
	}
	if o.state != "" || o.noDrafts {
		return o, errors.New("--state and --no-drafts need --until pr-update")
	}
	n := 0
	for _, set := range []bool{o.pr != 0, o.branch != "", o.sha != "", o.run != 0} {
		if set {
			n++
		}
	}
	if n != 1 {
		return o, errors.New("need exactly one of --pr, --branch, --sha, --run, or --until pr-update")
	}
	return o, nil
}

func (o ghWaitOpts) repoMode() bool { return o.until == "pr-update" }

func parseGHUntil(s string, pr bool) ([]string, error) {
	if s == "" {
		if pr {
			return []string{"any"}, nil
		}
		return []string{"runs-done"}, nil
	}
	var out []string
	for u := range strings.FieldsFuncSeq(s, func(r rune) bool { return r == ',' || r == '|' }) {
		if !slices.Contains(ghWaitUntils, u) {
			return nil, fmt.Errorf("--until %q: want one of %s", u, strings.Join(ghWaitUntils, ", "))
		}
		if !pr && !slices.Contains([]string{"any", "runs-done", "run-failed"}, u) {
			return nil, fmt.Errorf("--until %q needs --pr or --branch; --sha and --run only see runs", u)
		}
		out = append(out, u)
	}
	return out, nil
}

func resolveGHWaitSpec(ctx context.Context, c *ghClient, o ghWaitOpts) (ghWaitSpec, error) {
	repo := o.repo
	if ownerRepo(repo) == "" {
		return ghWaitSpec{}, fmt.Errorf("--repo %q: want owner/name", repo)
	}
	spec := ghWaitSpec{Repo: repo}
	switch {
	case o.pr != 0:
		var pr ghPull
		if err := ghGetJSON(ctx, c, fmt.Sprintf("repos/%s/pulls/%d", repo, o.pr), &pr); err != nil {
			return spec, fmt.Errorf("pr #%d: %w", o.pr, err)
		}
		spec.PR, spec.Branch = o.pr, pr.Head.Ref
		return spec, nil
	case o.run != 0:
		var run struct {
			HeadSHA string `json:"head_sha"`
		}
		if err := ghGetJSON(ctx, c, fmt.Sprintf("repos/%s/actions/runs/%d", repo, o.run), &run); err != nil {
			return spec, fmt.Errorf("run %d: %w", o.run, err)
		}
		spec.SHA, spec.RunID = run.HeadSHA, o.run
		return spec, nil
	case o.branch != "":
		owner, _, _ := strings.Cut(repo, "/")
		var pulls []ghPull
		if err := ghGetJSON(ctx, c, fmt.Sprintf("repos/%s/pulls?head=%s&state=open&per_page=1", repo, url.QueryEscape(owner+":"+o.branch)), &pulls); err != nil {
			return spec, fmt.Errorf("branch %s: %w", o.branch, err)
		}
		if len(pulls) > 0 {
			spec.PR, spec.Branch = pulls[0].Number, o.branch
			return spec, nil
		}
	}
	ref := o.sha
	if ref == "" {
		ref = o.branch
	}
	var commit struct {
		SHA string `json:"sha"`
	}
	if err := ghGetJSON(ctx, c, fmt.Sprintf("repos/%s/commits/%s", repo, url.PathEscape(ref)), &commit); err != nil {
		return spec, fmt.Errorf("commit %s: %w", ref, err)
	}
	spec.SHA = commit.SHA
	return spec, nil
}

func openGHWaitSource(sock string, client *ghClient, reader *ghEventReader, statePath string, spec ghWaitSpec) ghWaitSource {
	if s, err := newGHDaemonSource(sock, reader, statePath, spec); err == nil {
		return s
	}
	return newGHPollSource(client, reader, statePath, spec)
}

const ghWaitUsage = `usage: qflow gh-wait (--pr N | --branch B | --sha SHA | --run ID) [flags]
       qflow gh-wait --repo O/R[,O/R...] --until pr-update [--state FILE] [--no-drafts] [--timeout SEC]

Blocks until the GitHub target changes, then prints one JSON result.
--until pr-update wakes when any open PR of the repos changes (opened, head, comment,
review, checks-done, checks-failed, merged, closed, updated); --state FILE keeps the
baseline between calls, --no-drafts leaves draft PRs out.

  --repo O/R        default: origin of the current directory
  --until LIST      any, comment, review, checks-done, checks-failed, merged, closed,
                    runs-done, run-failed (joined by , or |); --sha/--run take only
                    any, runs-done, run-failed
  --follow-merge    after the PR merges, wait on the merge commit's runs
  --timeout SEC     default 600
  --quiet SEC       wait for a burst of comments/reviews to settle, default 10
  --since CURSOR    resume from the last result's cursor (or an RFC3339 time)

exit: 0 changed, 1 timeout, 2 closed, 3 error. Guide: gh-watch skill.
`

func cmdGHWait(args []string) int {
	o, err := parseGHWaitOpts(args)
	if errors.Is(err, flag.ErrHelp) {
		fmt.Print(ghWaitUsage)
		return ghWaitExitChanged
	}
	ctx, killed, stop := ghWaitSignalCtx()
	defer stop()
	if err == nil {
		remove := recordGHWait(args)
		defer func() {
			if !killed() {
				remove()
			}
		}()
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	if err == nil && o.repoMode() {
		res := runGHRepoWait(ctx, o)
		_ = enc.Encode(res)
		return res.exitCode()
	}
	res, code := runGHWaitCtx(ctx, args)
	_ = enc.Encode(res)
	return code
}

// killed reports a SIGTERM (reboot, launchd, claude stopping its shells): the wait did not finish, so its record stays
func ghWaitSignalCtx() (ctx context.Context, killed func() bool, stop func()) {
	ctx, cancel := context.WithCancel(context.Background())
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, os.Interrupt, syscall.SIGTERM)
	var term atomic.Bool
	go func() {
		select {
		case s := <-sigs:
			term.Store(s == syscall.SIGTERM)
			cancel()
		case <-ctx.Done():
		}
	}()
	return ctx, term.Load, func() {
		signal.Stop(sigs)
		cancel()
	}
}

type ghWaitRecord struct {
	SID       string   `json:"sid"`
	Pid       int      `json:"pid"`
	ProcStart string   `json:"procStart"`
	Args      []string `json:"args"`
	Cwd       string   `json:"cwd"`
	Since     int64    `json:"since"`
}

func ghWaitsDir() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".local", "state", "qflow", "waits")
}

// a record outliving its process (reboot, Herdr core loss) => the rearm-waits hook tells the resumed session to run it again
func recordGHWait(args []string) (remove func()) {
	sid := os.Getenv("CLAUDE_CODE_SESSION_ID")
	if !role.ValidName(sid) {
		return func() {}
	}
	dir := ghWaitsDir()
	if os.MkdirAll(dir, 0o700) != nil {
		return func() {}
	}
	start, err := procLstart(os.Getpid())
	if err != nil {
		return func() {}
	}
	cwd, _ := os.Getwd()
	b, _ := json.Marshal(ghWaitRecord{SID: sid, Pid: os.Getpid(), ProcStart: start, Args: args, Cwd: cwd, Since: time.Now().Unix()})
	path := filepath.Join(dir, fmt.Sprintf("%s-%d.json", sid, os.Getpid()))
	if writeFileAtomic(path, b) != nil {
		return func() {}
	}
	return func() { os.Remove(path) }
}

func runGHWaitCtx(ctx context.Context, args []string) (ghWaitResult, int) {
	fail := func(err error) (ghWaitResult, int) {
		return ghWaitResult{Status: "error", Error: err.Error(), Changes: []ghEvent{}}, ghWaitExitError
	}
	o, err := parseGHWaitOpts(args)
	if err != nil {
		return fail(err)
	}
	until, err := parseGHUntil(o.until, o.pr != 0 || o.branch != "")
	if err != nil {
		return fail(err)
	}
	if o.repo == "" {
		if wd, err := os.Getwd(); err == nil {
			o.repo = cachedGitHubRepo(wd)
		}
	}

	client := newGHClient()
	spec, err := resolveGHWaitSpec(ctx, client, o)
	if err != nil {
		return fail(err)
	}
	if o.branch != "" && spec.PR == 0 && o.until == "" {
		until = []string{"runs-done"}
	}
	reader, err := newGHEventReader(ghEventsPath(), o.since)
	if err != nil {
		return fail(err)
	}
	sock := sidebarstate.DaemonSocketPath()
	statePath := ghWatchStatePath()
	w := &ghWaiter{
		spec:    spec,
		until:   until,
		follow:  o.follow,
		quiet:   time.Duration(o.quiet) * time.Second,
		timeout: time.Duration(o.timeout) * time.Second,
		src:     openGHWaitSource(sock, client, reader, statePath, spec),
		cursor:  func() int64 { return reader.cursor },
		now:     time.Now,
		sleep:   sleepCtx,
	}
	w.recover = func(spec ghWaitSpec) ghWaitSource {
		for end := time.Now().Add(ghWaitReconnectFor); time.Now().Before(end) && ctx.Err() == nil; sleepCtx(ctx, ghWaitTick) {
			if s, err := newGHDaemonSource(sock, reader, statePath, spec); err == nil {
				return s
			}
		}
		return newGHPollSource(client, reader, statePath, spec)
	}
	res := w.run(ctx)
	w.src.close()
	return res, res.exitCode()
}
