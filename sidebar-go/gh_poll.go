package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	ghActiveInterval  = 30 * time.Second
	ghNotifDefault    = 60 * time.Second
	ghPollTick        = 5 * time.Second
	ghPollWorkers     = 4
	ghLogTailLines    = 80
	ghFailMarkerLines = 60
	ghFailDetailLines = 5
	ghFailTailLines   = 20
	ghPageSize        = 100
	ghMaxPages        = 10
	ghStateMaxAge     = 7 * 24 * time.Hour
	ghCondCacheMaxAge = time.Hour
	ghStatsEvery      = 10 * time.Minute
	ghFreshHeadWindow = 3 * time.Minute
	ghWatchMaxTargets = 8
	ghWatchStateFresh = 10 * time.Minute
	ghMaxLogTails     = 3
)

var globalGHPoller atomic.Pointer[ghPoller]

type ghPRState struct {
	Repo        string               `json:"repo"`
	Branch      string               `json:"branch"`
	Number      int                  `json:"n,omitempty"`
	State       string               `json:"state,omitempty"`
	HeadSHA     string               `json:"head,omitempty"`
	MergeSHA    string               `json:"merge,omitempty"`
	Review      string               `json:"rev,omitempty"`
	Checks      string               `json:"checks,omitempty"`
	AllPass     bool                 `json:"ok,omitempty"`
	Failed      []string             `json:"fail,omitempty"`
	Pending     []string             `json:"pend,omitempty"`
	Runs        map[int64]ghRunState `json:"runs,omitempty"`
	MaxReviewID int64                `json:"max_review,omitempty"`
	MaxInlineID int64                `json:"max_inline,omitempty"`
	MaxIssueID  int64                `json:"max_issue,omitempty"`
	ReviewIDs   []int64              `json:"reviews,omitempty"`
	InlineIDs   []int64              `json:"inline,omitempty"`
	HeadSeenAt  time.Time            `json:"head_seen"`
	PolledAt    time.Time            `json:"polled"`
}

const (
	ghChecksNone    = "none"
	ghChecksPending = "pending"
	ghChecksFailed  = "failed"
	ghChecksPassed  = "passed"
)

type ghUser struct {
	Login string `json:"login"`
}

type ghPull struct {
	Number         int     `json:"number"`
	State          string  `json:"state"`
	MergedAt       *string `json:"merged_at"`
	MergeCommitSHA string  `json:"merge_commit_sha"`
	Head           struct {
		SHA string `json:"sha"`
		Ref string `json:"ref"`
	} `json:"head"`
	RequestedReviewers []ghUser `json:"requested_reviewers"`
}

type ghTarget struct {
	Repo   string `json:"repo"`
	PR     int    `json:"pr,omitempty"`
	Branch string `json:"branch,omitempty"`
	SHA    string `json:"sha,omitempty"`
}

func (t ghTarget) key() string {
	if t.SHA != "" {
		return "gh:" + t.Repo + "\t@" + t.SHA
	}
	if t.PR == 0 {
		return "gh:" + t.Repo + "\t" + t.Branch
	}
	return fmt.Sprintf("gh:%s\t#%d", t.Repo, t.PR)
}

func (t ghTarget) valid() bool {
	if ownerRepo(t.Repo) == "" {
		return false
	}
	if t.SHA != "" {
		return t.PR == 0 && ghSHAPattern.MatchString(t.SHA)
	}
	return t.PR > 0 || t.PR == 0 && t.Branch != ""
}

var ghSHAPattern = regexp.MustCompile(`^[0-9a-f]{7,40}$`)

type ghWatchRef struct {
	Key    string
	Root   string
	Repo   string
	PR     int
	Branch string
	SHA    string
}

type ghCheckRuns struct {
	CheckRuns []struct {
		Name       string `json:"name"`
		Status     string `json:"status"`
		Conclusion string `json:"conclusion"`
	} `json:"check_runs"`
}

type ghCombinedStatus struct {
	Statuses []struct {
		Context string `json:"context"`
		State   string `json:"state"`
	} `json:"statuses"`
}

type ghReview struct {
	ID      int64  `json:"id"`
	User    ghUser `json:"user"`
	State   string `json:"state"`
	Body    string `json:"body"`
	HTMLURL string `json:"html_url"`
}

type ghComment struct {
	ID           int64  `json:"id"`
	User         ghUser `json:"user"`
	Body         string `json:"body"`
	Path         string `json:"path"`
	Line         int    `json:"line"`
	OriginalLine int    `json:"original_line"`
	HTMLURL      string `json:"html_url"`
}

type ghWorkflowRuns struct {
	WorkflowRuns []ghWorkflowRun `json:"workflow_runs"`
}

type ghWorkflowRun struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	RunAttempt int    `json:"run_attempt"`
	Event      string `json:"event"`
	HTMLURL    string `json:"html_url"`
}

type ghRunState struct {
	Attempt    int    `json:"a,omitempty"`
	Status     string `json:"s"`
	Conclusion string `json:"c,omitempty"`
	Event      string `json:"e,omitempty"`
}

func (s ghRunState) String() string {
	if s.Status == "" {
		return ""
	}
	return s.Status + "/" + s.Conclusion
}

func ghRunRank(status string) int {
	switch status {
	case "completed":
		return 2
	case "in_progress":
		return 1
	}
	return 0
}

func ghRunAdvances(prev, cur ghRunState) bool {
	if cur.Attempt != prev.Attempt {
		return cur.Attempt > prev.Attempt
	}
	return ghRunRank(cur.Status) > ghRunRank(prev.Status)
}

type ghNotification struct {
	UpdatedAt  time.Time `json:"updated_at"`
	Repository struct {
		FullName string `json:"full_name"`
	} `json:"repository"`
}

type ghFetched struct {
	reviews []ghReview
	inline  []ghComment
	issue   []ghComment
	runs    []ghWorkflowRun
}

type ghPoller struct {
	client    *ghClient
	events    *ghEventLog
	statePath string
	onChange  func()
	repoFor   func(root string) string
	logTail   func(ctx context.Context, repo string, runID int64) string
	notify    func(title, body, url string)

	// lock order: saveMu before mu
	saveMu      sync.Mutex
	mu          sync.Mutex
	login       string
	alertedAt   map[string]time.Time
	refs        map[string]ghWatchRef
	watchers    map[int][]ghTarget
	nextWatcher int
	states      map[string]*ghPRState
	nextAt      map[string]time.Time
	inFlight    map[string]bool
	repoll      map[string]bool
	notifAt     time.Time
	notifSeen   time.Time
	kick        chan struct{}
	lastEvicts  time.Time
	lastStats   time.Time
}

func newGHPoller(onChange func()) *ghPoller {
	p := &ghPoller{
		client:    newGHClient(),
		events:    newGHEventLog(ghEventsPath()),
		statePath: ghWatchStatePath(),
		onChange:  onChange,
		repoFor:   cachedGitHubRepo,
		logTail:   ghRunLogTail,
		notify:    ghNotifyMac,
		alertedAt: make(map[string]time.Time),
		refs:      make(map[string]ghWatchRef),
		watchers:  make(map[int][]ghTarget),
		states:    make(map[string]*ghPRState),
		nextAt:    make(map[string]time.Time),
		inFlight:  make(map[string]bool),
		repoll:    make(map[string]bool),
		kick:      make(chan struct{}, 1),
	}
	p.loadState()
	return p
}

func ghWatchStatePath() string { return filepath.Join(stateDir(), "gh-watch-state.json") }

func startGHPoller(onChange func()) {
	p := newGHPoller(onChange)
	globalGHPoller.Store(p)
	safeGo("gh.poller", p.run)
}

func (p *ghPoller) run() {
	tick := time.NewTicker(ghPollTick)
	defer tick.Stop()
	p.round(time.Now())
	for {
		select {
		case <-tick.C:
		case <-p.kick:
		}
		p.round(time.Now())
	}
}

func (p *ghPoller) setRefs(refs []BranchRef) {
	live := make(map[string]ghWatchRef, len(refs))
	for _, ref := range refs {
		if skipBranch(ref.Branch) || ref.Root == "" {
			continue
		}
		key := ghCacheKey(ref.Root, ref.Branch)
		live[key] = ghWatchRef{Key: key, Root: ref.Root, Repo: p.repoFor(ref.Root), Branch: ref.Branch}
	}
	p.mu.Lock()
	added := false
	for k := range live {
		if _, ok := p.refs[k]; !ok {
			added = true
		}
	}
	p.refs = live
	p.mu.Unlock()
	if added {
		p.wake()
	}
}

func (p *ghPoller) wake() {
	select {
	case p.kick <- struct{}{}:
	default:
	}
}

func (p *ghPoller) addWatcher() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.nextWatcher++
	return p.nextWatcher
}

func (p *ghPoller) setWatcher(id int, targets []ghTarget, keepState bool) {
	now := time.Now()
	p.mu.Lock()
	for _, t := range targets {
		st := p.states[t.key()]
		if !keepState && st != nil && st.PolledAt.Before(now.Add(-ghWatchStateFresh)) && !p.watchedByOtherLocked(id, t) {
			delete(p.states, t.key())
		}
	}
	p.watchers[id] = targets
	for k, ref := range p.watchRefsLocked() {
		if slices.ContainsFunc(targets, func(t ghTarget) bool { return p.coversLocked(t, ref) }) {
			p.nextAt[k] = now
			if p.inFlight[k] {
				p.repoll[k] = true
			}
		}
	}
	p.mu.Unlock()
	p.wake()
}

func (p *ghPoller) watchedByOtherLocked(id int, t ghTarget) bool {
	for other, targets := range p.watchers {
		if other != id && slices.Contains(targets, t) {
			return true
		}
	}
	return false
}

func (p *ghPoller) dropWatcher(id int) {
	p.mu.Lock()
	delete(p.watchers, id)
	p.mu.Unlock()
}

func (p *ghPoller) watchedLocked(ref ghWatchRef) bool {
	for _, targets := range p.watchers {
		if slices.ContainsFunc(targets, func(t ghTarget) bool { return p.coversLocked(t, ref) }) {
			return true
		}
	}
	return false
}

func (p *ghPoller) coversLocked(t ghTarget, ref ghWatchRef) bool {
	if !strings.EqualFold(t.Repo, ref.Repo) || t.SHA != ref.SHA {
		return false
	}
	if t.SHA != "" {
		return true
	}
	if t.PR == 0 {
		return ref.PR == 0 && ref.Branch == t.Branch
	}
	if ref.PR == t.PR {
		return true
	}
	st := p.states[ref.Key]
	return ref.PR == 0 && st != nil && st.Number == t.PR
}

func (p *ghPoller) worktreeCoversLocked(t ghTarget) bool {
	for _, ref := range p.refs {
		if p.coversLocked(t, ref) {
			return true
		}
	}
	return false
}

func (p *ghPoller) watchRefsLocked() map[string]ghWatchRef {
	all := maps.Clone(p.refs)
	for _, targets := range p.watchers {
		for _, t := range targets {
			if t.SHA == "" && p.worktreeCoversLocked(t) {
				delete(p.states, t.key())
				continue
			}
			k := t.key()
			all[k] = ghWatchRef{Key: k, Repo: t.Repo, PR: t.PR, Branch: t.Branch, SHA: t.SHA}
		}
	}
	return all
}

func serveGHWatch(dec *json.Decoder, enc *json.Encoder, first Envelope) {
	p := globalGHPoller.Load()
	if p == nil {
		return
	}
	id := p.addWatcher()
	defer p.dropWatcher(id)
	for env := first; ; {
		var m ghWatchMsg
		if env.T == msgGHWatch && decodePayload(env, &m) == nil {
			var targets []ghTarget
			for _, t := range m.Targets {
				if t.valid() && len(targets) < ghWatchMaxTargets {
					targets = append(targets, t)
				}
			}
			p.setWatcher(id, targets, m.KeepState)
			if writeMsg(enc, msgGHWatchOK, nil) != nil {
				return
			}
		}
		var err error
		if env, err = readEnvelope(dec); err != nil {
			return
		}
	}
}

func (p *ghPoller) round(now time.Time) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	p.pollNotifications(ctx, now)

	due := p.dueRefs(now)
	if len(due) > 0 {
		ch := make(chan ghWatchRef, len(due))
		for _, ref := range due {
			ch <- ref
		}
		close(ch)
		var changed atomic.Bool
		var wg sync.WaitGroup
		for range min(len(due), ghPollWorkers) {
			wg.Go(func() {
				for ref := range ch {
					if p.pollRef(ctx, ref, now) {
						changed.Store(true)
					}
				}
			})
		}
		wg.Wait()
		p.saveState()
		if changed.Load() {
			saveGHCacheToDisk()
			if p.onChange != nil {
				p.onChange()
			}
		}
	}

	if now.Sub(p.lastStats) >= ghStatsEvery {
		p.lastStats = now
		ok, notModified, failed := p.client.takeStats()
		p.mu.Lock()
		live := len(p.watchRefsLocked())
		p.mu.Unlock()
		fmt.Fprintf(os.Stderr, "[%s] gh: requests 200=%d 304=%d err=%d refs=%d\n", now.Format("15:04:05"), ok, notModified, failed, live)
	}
	if now.Sub(p.lastEvicts) > ghCondCacheMaxAge {
		p.lastEvicts = now
		p.client.evictUnused(ghCondCacheMaxAge)
	}
}

func (p *ghPoller) dueRefs(now time.Time) []ghWatchRef {
	p.mu.Lock()
	defer p.mu.Unlock()
	var due []ghWatchRef
	refs := p.watchRefsLocked()
	for k, ref := range refs {
		if p.inFlight[k] || now.Before(p.nextAt[k]) {
			continue
		}
		p.inFlight[k] = true
		due = append(due, ref)
	}
	for k := range p.nextAt {
		if _, live := refs[k]; !live && !p.inFlight[k] {
			delete(p.nextAt, k)
		}
	}
	return due
}

func (p *ghPoller) pollNotifications(ctx context.Context, now time.Time) {
	if now.Before(p.notifAt) {
		return
	}
	resp, err := p.client.get(ctx, "notifications?all=true&per_page=50")
	p.notifAt = now.Add(orDuration(resp.PollInterval, ghNotifDefault))
	if err != nil {
		debugLog("gh: notifications: %v", err)
		return
	}
	if !resp.Changed {
		return
	}
	var threads []ghNotification
	if err := json.Unmarshal(resp.Body, &threads); err != nil {
		debugLog("gh: notifications decode: %v", err)
		return
	}
	first := p.notifSeen.IsZero()
	repos := make(map[string]bool)
	newest := p.notifSeen
	for _, t := range threads {
		if t.UpdatedAt.After(p.notifSeen) {
			repos[strings.ToLower(t.Repository.FullName)] = true
			if t.UpdatedAt.After(newest) {
				newest = t.UpdatedAt
			}
		}
	}
	p.notifSeen = newest
	if first || len(repos) == 0 {
		return
	}
	p.mu.Lock()
	for k, ref := range p.watchRefsLocked() {
		if repos[strings.ToLower(ref.Repo)] {
			p.nextAt[k] = now
		}
	}
	p.mu.Unlock()
}

func orDuration(d, fallback time.Duration) time.Duration {
	if d > 0 {
		return d
	}
	return fallback
}

func (p *ghPoller) pollRef(ctx context.Context, ref ghWatchRef, now time.Time) bool {
	key := ref.Key
	defer func() {
		p.mu.Lock()
		delete(p.inFlight, key)
		p.mu.Unlock()
	}()

	if ref.Repo == "" {
		p.setNext(key, now.Add(cfgGhCacheTTL()*6))
		return false
	}

	p.mu.Lock()
	prev := p.states[key]
	p.mu.Unlock()

	cur, events, err := p.fetchTarget(ctx, ref, prev, now)
	if err != nil {
		p.mu.Lock()
		watched := p.watchedLocked(ref)
		p.mu.Unlock()
		if watched {
			fmt.Fprintf(os.Stderr, "[%s] gh: poll %s %s%s: %v\n", now.Format("15:04:05"), ref.Repo, ref.Branch, ref.SHA, err)
		} else {
			debugLog("gh: poll %s %s%s: %v", ref.Repo, ref.Branch, ref.SHA, err)
		}
		p.setNext(key, now.Add(ghTransientRetry))
		return false
	}
	if err := p.events.append(events); err != nil {
		fmt.Fprintf(os.Stderr, "[%s] gh: events append %s: %v; retry in %s\n", now.Format("15:04:05"), key, err, ghTransientRetry)
		p.setNext(key, now.Add(ghTransientRetry))
		return false
	}

	next := ghNextInterval(cur)
	p.mu.Lock()
	p.states[key] = cur
	watched := p.watchedLocked(ref)
	if watched {
		next = min(next, ghActiveInterval)
	}
	p.mu.Unlock()
	if len(events) > 0 {
		p.saveState()
	}
	p.setNext(key, now.Add(next))

	if ref.Root == "" {
		return len(events) > 0
	}
	others := p.othersEvents(ctx, events)
	if !watched {
		p.alert(others, now)
	}
	unread := 0
	for _, ev := range others {
		if ghCountsUnread(ev) {
			unread++
		}
	}
	return writeGHCacheEntry(key, cur, unread, now) || len(events) > 0
}

func (p *ghPoller) fetchTarget(ctx context.Context, ref ghWatchRef, prev *ghPRState, now time.Time) (*ghPRState, []ghEvent, error) {
	var (
		cur     *ghPRState
		fetched ghFetched
		err     error
	)
	if ref.SHA != "" {
		cur, fetched, err = p.fetchSHA(ctx, ref.Repo, ref.SHA, prev)
	} else {
		cur, fetched, err = p.fetchPR(ctx, ref.Repo, ref.Branch, ref.PR, prev)
	}
	if err != nil {
		return nil, nil, err
	}
	cur.PolledAt = now
	cur.HeadSeenAt = now
	if prev != nil && prev.Number == cur.Number && prev.HeadSHA == cur.HeadSHA && !prev.HeadSeenAt.IsZero() {
		cur.HeadSeenAt = prev.HeadSeenAt
	}

	events := diffPRState(prev, cur, fetched)
	tails := 0
	for i := range events {
		if events[i].Kind == ghKindRun && ghRunFailed(events[i].To) && p.logTail != nil && tails < ghMaxLogTails {
			events[i].LogTail = p.logTail(ctx, ref.Repo, events[i].RunID)
			tails++
		}
	}
	return cur, events, nil
}

func (p *ghPoller) setNext(key string, t time.Time) {
	p.mu.Lock()
	repoll := p.repoll[key]
	if repoll {
		delete(p.repoll, key)
		t = time.Time{}
	}
	p.nextAt[key] = t
	p.mu.Unlock()
	if repoll {
		p.wake()
	}
}

func ghNextInterval(st *ghPRState) time.Duration {
	idle := cfgGhCacheTTL()
	fresh := st.PolledAt.Sub(st.HeadSeenAt) < ghFreshHeadWindow
	if st.Number == 0 {
		if st.HeadSHA == "" {
			return idle * 6
		}
		if ghRunsActive(st.Runs) || len(st.Runs) == 0 && fresh {
			return ghActiveInterval
		}
		return idle
	}
	if st.State != "open" {
		return idle
	}
	if st.Checks == ghChecksPending || ghRunsActive(st.Runs) {
		return ghActiveInterval
	}
	if st.Checks == ghChecksNone && fresh {
		return ghActiveInterval
	}
	return idle
}

func ghRunsActive(runs map[int64]ghRunState) bool {
	for _, s := range runs {
		if s.Status != "completed" {
			return true
		}
	}
	return false
}

func (p *ghPoller) fetchPR(ctx context.Context, repo, branch string, number int, prev *ghPRState) (*ghPRState, ghFetched, error) {
	cur := &ghPRState{Repo: repo, Branch: branch, Runs: map[int64]ghRunState{}}
	var f ghFetched
	var pr ghPull
	var err error
	if number != 0 {
		if err := p.getJSON(ctx, fmt.Sprintf("repos/%s/pulls/%d", repo, number), &pr); err != nil {
			return nil, f, err
		}
		cur.Branch = pr.Head.Ref
	} else {
		owner, _, _ := strings.Cut(repo, "/")
		var pulls []ghPull
		if err := p.getJSON(ctx, fmt.Sprintf("repos/%s/pulls?head=%s&state=all&per_page=1", repo, url.QueryEscape(owner+":"+branch)), &pulls); err != nil {
			return nil, f, err
		}
		if len(pulls) == 0 {
			if prev != nil && prev.Number != 0 {
				return nil, f, fmt.Errorf("pulls for %s empty after #%d: stale read", branch, prev.Number)
			}
			return cur, f, nil
		}
		pr = pulls[0]
	}
	cur.Number = pr.Number
	cur.State = pr.State
	if pr.MergedAt != nil {
		cur.State = "merged"
		cur.MergeSHA = pr.MergeCommitSHA
	}
	cur.HeadSHA = pr.Head.SHA

	var checks ghCheckRuns
	if err := p.getJSON(ctx, fmt.Sprintf("repos/%s/commits/%s/check-runs?per_page=100", repo, cur.HeadSHA), &checks); err != nil {
		return nil, f, err
	}
	rollup := ghPRViewJSON{}
	for _, c := range checks.CheckRuns {
		rollup.StatusCheckRollup = append(rollup.StatusCheckRollup, struct {
			Name       string `json:"name"`
			Status     string `json:"status"`
			Conclusion string `json:"conclusion"`
		}{c.Name, strings.ToUpper(c.Status), strings.ToUpper(c.Conclusion)})
	}
	var statuses ghCombinedStatus
	if err := p.getJSON(ctx, fmt.Sprintf("repos/%s/commits/%s/status?per_page=100", repo, cur.HeadSHA), &statuses); err != nil {
		return nil, f, err
	}
	for _, s := range statuses.Statuses {
		status, conclusion := "COMPLETED", strings.ToUpper(s.State)
		if s.State == "pending" {
			status, conclusion = "PENDING", ""
		}
		rollup.StatusCheckRollup = append(rollup.StatusCheckRollup, struct {
			Name       string `json:"name"`
			Status     string `json:"status"`
			Conclusion string `json:"conclusion"`
		}{s.Context, status, conclusion})
	}
	cur.AllPass, cur.Failed, cur.Pending = parseCheckDetails(&rollup)
	cur.Checks = ghChecksStatus(cur.AllPass, cur.Failed, cur.Pending)
	if len(rollup.StatusCheckRollup) == 0 {
		cur.Checks = ghChecksNone
	}

	base := fmt.Sprintf("repos/%s", repo)
	if f.reviews, err = ghGetPages[ghReview](ctx, p.client, fmt.Sprintf("%s/pulls/%d/reviews?per_page=%d", base, cur.Number, ghPageSize)); err != nil {
		return nil, f, err
	}
	cur.Review = ghReviewDecision(f.reviews, len(pr.RequestedReviewers) > 0)
	if err := p.getJSON(ctx, fmt.Sprintf("%s/pulls/%d/comments?per_page=100&sort=created&direction=desc", base, cur.Number), &f.inline); err != nil {
		return nil, f, err
	}
	if f.issue, err = ghGetPages[ghComment](ctx, p.client, fmt.Sprintf("%s/issues/%d/comments?per_page=%d", base, cur.Number, ghPageSize)); err != nil {
		return nil, f, err
	}
	var runs ghWorkflowRuns
	if err := p.getJSON(ctx, fmt.Sprintf("%s/actions/runs?head_sha=%s&per_page=50", base, cur.HeadSHA), &runs); err != nil {
		return nil, f, err
	}
	f.runs = runs.WorkflowRuns

	sameHead := prev != nil && prev.Number == cur.Number && prev.HeadSHA == cur.HeadSHA
	if sameHead {
		maps.Copy(cur.Runs, prev.Runs)
		if cur.Checks == ghChecksNone && prev.Checks != ghChecksNone && prev.Checks != "" {
			cur.Checks, cur.AllPass, cur.Failed, cur.Pending = prev.Checks, prev.AllPass, prev.Failed, prev.Pending
		}
	}
	ghMergeRuns(cur.Runs, f.runs)

	if prev != nil && prev.Number == cur.Number {
		cur.MaxReviewID, cur.MaxInlineID, cur.MaxIssueID = prev.MaxReviewID, prev.MaxInlineID, prev.MaxIssueID
	}
	for _, r := range f.reviews {
		if r.State == "PENDING" {
			continue
		}
		cur.MaxReviewID = max(cur.MaxReviewID, r.ID)
		cur.ReviewIDs = append(cur.ReviewIDs, r.ID)
	}
	for _, c := range f.inline {
		cur.MaxInlineID = max(cur.MaxInlineID, c.ID)
		cur.InlineIDs = append(cur.InlineIDs, c.ID)
	}
	slices.Sort(cur.ReviewIDs)
	slices.Sort(cur.InlineIDs)
	for _, c := range f.issue {
		cur.MaxIssueID = max(cur.MaxIssueID, c.ID)
	}
	return cur, f, nil
}

func (p *ghPoller) fetchSHA(ctx context.Context, repo, sha string, prev *ghPRState) (*ghPRState, ghFetched, error) {
	cur := &ghPRState{Repo: repo, HeadSHA: sha, Runs: map[int64]ghRunState{}}
	var f ghFetched
	var runs ghWorkflowRuns
	if err := p.getJSON(ctx, fmt.Sprintf("repos/%s/actions/runs?head_sha=%s&per_page=50", repo, sha), &runs); err != nil {
		return nil, f, err
	}
	f.runs = runs.WorkflowRuns
	if prev != nil && prev.Number == 0 && prev.HeadSHA == sha {
		maps.Copy(cur.Runs, prev.Runs)
	}
	ghMergeRuns(cur.Runs, f.runs)
	return cur, f, nil
}

func ghMergeRuns(into map[int64]ghRunState, runs []ghWorkflowRun) {
	for _, r := range runs {
		s := ghRunState{Attempt: r.RunAttempt, Status: r.Status, Conclusion: r.Conclusion, Event: r.Event}
		if old, ok := into[r.ID]; !ok || ghRunAdvances(old, s) {
			into[r.ID] = s
		}
	}
}

func (p *ghPoller) getJSON(ctx context.Context, path string, v any) error {
	return ghGetJSON(ctx, p.client, path, v)
}

func ghGetJSON(ctx context.Context, c *ghClient, path string, v any) error {
	resp, err := c.get(ctx, path)
	if err != nil {
		return err
	}
	return json.Unmarshal(resp.Body, v)
}

func ghGetPages[T any](ctx context.Context, c *ghClient, path string) ([]T, error) {
	var all []T
	for page := 1; page <= ghMaxPages; page++ {
		p := path
		if page > 1 {
			p = fmt.Sprintf("%s&page=%d", path, page)
		}
		var items []T
		if err := ghGetJSON(ctx, c, p, &items); err != nil {
			return nil, err
		}
		all = append(all, items...)
		if len(items) < ghPageSize {
			return all, nil
		}
	}
	return nil, fmt.Errorf("%s: more than %d pages", path, ghMaxPages)
}

func ghChecksStatus(allPass bool, failed, pending []string) string {
	switch {
	case len(failed) > 0:
		return ghChecksFailed
	case len(pending) > 0:
		return ghChecksPending
	case allPass:
		return ghChecksPassed
	}
	return ghChecksNone
}

func ghReviewDecision(reviews []ghReview, reviewersRequested bool) string {
	latest := make(map[string]string)
	for _, r := range reviews {
		switch r.State {
		case "APPROVED", "CHANGES_REQUESTED", "DISMISSED":
			latest[r.User.Login] = r.State
		}
	}
	approved := false
	for _, s := range latest {
		if s == "CHANGES_REQUESTED" {
			return "changes_requested"
		}
		if s == "APPROVED" {
			approved = true
		}
	}
	if approved {
		return "approved"
	}
	if reviewersRequested {
		return "review_required"
	}
	return ""
}

func diffPRState(prev, cur *ghPRState, f ghFetched) []ghEvent {
	if prev == nil || prev.Repo != cur.Repo {
		return nil
	}
	base := ghEvent{Repo: cur.Repo, PR: cur.Number, Branch: cur.Branch, SHA: cur.HeadSHA}
	ev := func(e ghEvent) ghEvent {
		e.Repo, e.PR, e.Branch = base.Repo, base.PR, base.Branch
		if e.SHA == "" {
			e.SHA = base.SHA
		}
		return e
	}
	if prev.Number != cur.Number {
		if cur.Number == 0 {
			return nil
		}
		return []ghEvent{ev(ghEvent{Kind: ghKindState, From: "none", To: cur.State})}
	}
	if cur.Number == 0 {
		return ghRunEvents(prev, cur, f.runs, ev)
	}

	var out []ghEvent
	if prev.State != cur.State {
		e := ev(ghEvent{Kind: ghKindState, From: prev.State, To: cur.State})
		if cur.State == "merged" {
			e.SHA = cur.MergeSHA
		}
		out = append(out, e)
	}
	if prev.HeadSHA != "" && prev.HeadSHA != cur.HeadSHA {
		out = append(out, ev(ghEvent{Kind: ghKindPush, From: prev.HeadSHA, To: cur.HeadSHA}))
	}
	if prev.Checks != cur.Checks || !slices.Equal(prev.Failed, cur.Failed) {
		out = append(out, ev(ghEvent{Kind: ghKindChecks, From: prev.Checks, To: cur.Checks, Failed: cur.Failed, Pending: cur.Pending}))
	}
	for _, r := range f.reviews {
		if r.State != "PENDING" && !ghSeenID(prev.ReviewIDs, prev.MaxReviewID, r.ID) {
			out = append(out, ev(ghEvent{Kind: ghKindReview, Type: strings.ToLower(r.State), Author: r.User.Login, Body: r.Body, URL: r.HTMLURL}))
		}
	}
	for _, c := range slices.Backward(f.inline) {
		if !ghSeenID(prev.InlineIDs, prev.MaxInlineID, c.ID) {
			out = append(out, ev(ghEvent{Kind: ghKindComment, Type: "inline", Author: c.User.Login, Body: c.Body, Path: c.Path, Line: orInt(c.Line, c.OriginalLine), URL: c.HTMLURL}))
		}
	}
	for _, c := range f.issue {
		if c.ID > prev.MaxIssueID {
			out = append(out, ev(ghEvent{Kind: ghKindComment, Type: "issue", Author: c.User.Login, Body: c.Body, URL: c.HTMLURL}))
		}
	}
	return append(out, ghRunEvents(prev, cur, f.runs, ev)...)
}

// ids, not a max: a review gets its id when started, so a late submit can sit below a newer bot review
func ghSeenID(ids []int64, maxID, id int64) bool {
	if ids == nil {
		return id <= maxID
	}
	_, ok := slices.BinarySearch(ids, id)
	return ok
}

func ghRunEvents(prev, cur *ghPRState, runs []ghWorkflowRun, ev func(ghEvent) ghEvent) []ghEvent {
	var out []ghEvent
	for _, r := range runs {
		now := cur.Runs[r.ID]
		if was, ok := prev.Runs[r.ID]; !ok || was != now {
			out = append(out, ev(ghEvent{Kind: ghKindRun, From: was.String(), To: now.String(), Workflow: r.Name, RunID: r.ID, Event: r.Event, URL: r.HTMLURL}))
		}
	}
	return out
}

func orInt(v, fallback int) int {
	if v != 0 {
		return v
	}
	return fallback
}

func writeGHCacheEntry(key string, st *ghPRState, unread int, now time.Time) bool {
	res := &ghPRResult{
		Number:    st.Number,
		AllPass:   st.AllPass,
		Failed:    st.Failed,
		Pending:   st.Pending,
		Review:    st.Review,
		State:     st.State,
		Unread:    unread,
		FetchedAt: now,
	}
	ghCacheMu.Lock()
	defer ghCacheMu.Unlock()
	old := ghCache[key]
	if old != nil && old.Number == res.Number {
		res.Unread += old.Unread
	}
	ghCache[key] = res
	delete(ghRetryAt, key)
	return old == nil || old.Number != res.Number || old.AllPass != res.AllPass ||
		!slices.Equal(old.Failed, res.Failed) || !slices.Equal(old.Pending, res.Pending) ||
		old.Review != res.Review || old.State != res.State || old.Unread != res.Unread
}

func (p *ghPoller) loadState() {
	data, err := os.ReadFile(p.statePath)
	if err != nil {
		return
	}
	var states map[string]*ghPRState
	if json.Unmarshal(data, &states) != nil {
		return
	}
	cutoff := time.Now().Add(-ghStateMaxAge)
	for k, st := range states {
		if st != nil && st.PolledAt.After(cutoff) {
			p.states[k] = st
		}
	}
}

func (p *ghPoller) saveState() {
	p.saveMu.Lock()
	defer p.saveMu.Unlock()
	cutoff := time.Now().Add(-ghStateMaxAge)
	p.mu.Lock()
	for k, st := range p.states {
		if st.PolledAt.Before(cutoff) {
			delete(p.states, k)
		}
	}
	data, err := json.Marshal(p.states)
	p.mu.Unlock()
	if err == nil {
		tmp := p.statePath + ".tmp"
		if err = os.WriteFile(tmp, data, 0o600); err == nil {
			err = os.Rename(tmp, p.statePath)
		}
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "[%s] gh: save state %s: %v\n", time.Now().Format("15:04:05"), p.statePath, err)
	}
}

var ghRepoCache sync.Map

func cachedGitHubRepo(root string) string {
	if v, ok := ghRepoCache.Load(root); ok {
		return v.(string)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "git", "-C", root, "remote", "get-url", "origin").Output()
	repo := ""
	if err == nil {
		repo = parseGitHubRemote(string(out))
	}
	if ghGitAnswered(err) {
		ghRepoCache.Store(root, repo)
	}
	return repo
}

func ghGitAnswered(err error) bool {
	var exitErr *exec.ExitError
	return err == nil || errors.As(err, &exitErr) && exitErr.ExitCode() > 0
}

func parseGitHubRemote(remote string) string {
	s := strings.TrimSpace(remote)
	s = strings.TrimSuffix(strings.TrimSuffix(s, "/"), ".git")
	if rest, ok := strings.CutPrefix(s, "git@"); ok {
		host, path, ok := strings.Cut(rest, ":")
		if !ok || !strings.HasPrefix(host, "github") {
			return ""
		}
		return ownerRepo(path)
	}
	_, rest, ok := strings.Cut(s, "://")
	if !ok {
		return ""
	}
	if at := strings.Index(rest, "@"); at >= 0 && at < strings.Index(rest, "/") {
		rest = rest[at+1:]
	}
	host, path, ok := strings.Cut(rest, "/")
	if !ok || !strings.HasPrefix(host, "github") {
		return ""
	}
	return ownerRepo(path)
}

func ownerRepo(path string) string {
	owner, name, ok := strings.Cut(path, "/")
	if !ok || owner == "" || name == "" || strings.Contains(name, "/") {
		return ""
	}
	return owner + "/" + name
}

func ghRunLogTail(ctx context.Context, repo string, runID int64) string {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, cachedLookPath("gh"), "run", "view", fmt.Sprint(runID), "-R", repo, "--log-failed").Output()
	if err != nil {
		debugLog("gh: log-failed %s %d: %v", repo, runID, err)
		return ""
	}
	return ghFailureLines(string(out))
}

var (
	ghLogPrefix  = regexp.MustCompile(`^([^\t]*)\t[^\t]*\t\x{feff}?\d{4}-\d\d-\d\dT[\d:.]+Z ?`)
	ghFailMarker = regexp.MustCompile(`--- FAIL|\bFAIL(\s|$)|panic:|##\[error\]`)
	ghFailDetail = regexp.MustCompile(`--- FAIL|panic:`)
)

func ghFailureLines(log string) string {
	lines := strings.Split(strings.TrimRight(log, "\n"), "\n")
	lastErr := len(lines) - 1
	for i, l := range lines {
		lines[i] = ghLogPrefix.ReplaceAllString(l, "$1: ")
		if strings.Contains(l, "##[error]") {
			lastErr = i
		}
	}
	lines = lines[:lastErr+1]

	var picked []string
	for i := 0; i < len(lines) && len(picked) < ghFailMarkerLines; i++ {
		if !ghFailMarker.MatchString(lines[i]) {
			continue
		}
		end := i + 1
		if ghFailDetail.MatchString(lines[i]) {
			end = min(i+1+ghFailDetailLines, len(lines))
		}
		picked = append(picked, lines[i:end]...)
		i = end - 1
	}
	tailN := ghLogTailLines
	if len(picked) > 0 {
		tailN = ghFailTailLines
		picked = append(picked[:min(len(picked), ghFailMarkerLines)], "...")
	}
	return strings.Join(append(picked, lines[max(0, len(lines)-tailN):]...), "\n")
}
