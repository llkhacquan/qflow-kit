package main

import (
	"errors"
	"os/exec"
	"testing"
	"time"
)

// exitErr fabricates the *exec.ExitError shape `gh pr view` produces when it
// runs and exits non-zero. The exit code itself is not what we classify on —
// "no PR" and "network is down" share it — so only stderr distinguishes them.
func exitErr(t *testing.T) error {
	t.Helper()
	err := exec.Command("sh", "-c", "exit 1").Run()
	var ee *exec.ExitError
	if !errors.As(err, &ee) {
		t.Fatalf("want *exec.ExitError, got %T", err)
	}
	return err
}

func TestGhNoPROnlyForAbsentPR(t *testing.T) {
	ran := exitErr(t)
	neverRan := errors.New("exec: \"gh\": executable file not found in $PATH")

	cases := []struct {
		name   string
		err    error
		stderr string
		want   bool
	}{
		{"absent pr", ran, `no pull requests found for branch "user/foo"`, true},
		{"absent pr, other wording", ran, "no open pull requests found", true},
		{"case insensitive", ran, `No pull requests found for branch "x"`, true},
		{"network down", ran, "error connecting to api.github.com", false},
		{"rate limited", ran, "HTTP 403: API rate limit exceeded", false},
		{"not authenticated", ran, "gh: To use GitHub CLI, authenticate", false},
		{"gh not installed", neverRan, "", false},
		{"empty stderr", ran, "", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ghNoPR(tc.err, tc.stderr); got != tc.want {
				t.Errorf("ghNoPR(%q) = %v, want %v", tc.stderr, got, tc.want)
			}
		})
	}
}

func TestGhStaleRefsSkipsInFlightAndBackoff(t *testing.T) {
	// ghStaleRefs mutates package state; keep the keys unique to this test and
	// restore what we touch.
	root, branch := t.TempDir(), "user/stale-refs"
	key := ghCacheKey(root, branch)
	t.Cleanup(func() {
		ghCacheMu.Lock()
		delete(ghCache, key)
		delete(ghRetryAt, key)
		delete(ghInFlight, key)
		ghCacheMu.Unlock()
	})

	refs := []BranchRef{{Root: root, Branch: branch}}
	now := time.Now()

	// Uncached branch is due, and taking it marks it in flight.
	if got := ghStaleRefs(refs, now); len(got) != 1 {
		t.Fatalf("uncached ref not selected: %+v", got)
	}
	// An overlapping reload tick must not fork a second `gh pr view` for it.
	if got := ghStaleRefs(refs, now); len(got) != 0 {
		t.Errorf("in-flight ref selected again: %+v", got)
	}
	ghClearInFlight(refs)

	// A transient failure backs the branch off rather than re-forking every tick.
	ghCacheMu.Lock()
	ghRetryAt[key] = now.Add(ghTransientRetry)
	ghCacheMu.Unlock()
	if got := ghStaleRefs(refs, now); len(got) != 0 {
		t.Errorf("backed-off ref selected: %+v", got)
	}
	if got := ghStaleRefs(refs, now.Add(2*ghTransientRetry)); len(got) != 1 {
		t.Errorf("ref still backed off past its retry time: %+v", got)
	}
}

func TestEvictStaleGHEntries(t *testing.T) {
	ghCacheMu.Lock()
	defer ghCacheMu.Unlock()
	oldCache, oldRetry := ghCache, ghRetryAt
	defer func() { ghCache, ghRetryAt = oldCache, oldRetry }()

	now := time.Now()
	ghCache = map[string]*ghPRResult{
		"repo\tfresh":  {Number: 1, FetchedAt: now.Add(-time.Hour)},
		"repo\tmerged": {Number: 2, FetchedAt: now.Add(-ghEntryMaxAge - time.Hour)},
	}
	ghRetryAt = map[string]time.Time{"repo\tmerged": now}

	evictStaleGHEntries(now)

	if _, ok := ghCache["repo\tmerged"]; ok {
		t.Error("stale entry kept")
	}
	if _, ok := ghRetryAt["repo\tmerged"]; ok {
		t.Error("stale retry entry kept")
	}
	if _, ok := ghCache["repo\tfresh"]; !ok {
		t.Error("fresh entry dropped")
	}
}

func TestGhCardPRLineHidesMergedWithoutUnread(t *testing.T) {
	root, branch := t.TempDir(), "user/card-pr-line"
	key := ghCacheKey(root, branch)
	t.Cleanup(func() {
		ghCacheMu.Lock()
		delete(ghCache, key)
		ghCacheMu.Unlock()
	})
	set := func(pr *ghPRResult) {
		ghCacheMu.Lock()
		ghCache[key] = pr
		ghCacheMu.Unlock()
	}

	if got := ghCardPRLine(root, branch); got != "" {
		t.Errorf("no PR: got %q want empty", got)
	}
	set(&ghPRResult{Number: 12, Pending: []string{"ci"}, State: "open", FetchedAt: time.Now()})
	if got := ghCardPRLine(root, branch); got != "#12 CI…" {
		t.Errorf("open PR: got %q", got)
	}
	set(&ghPRResult{Number: 12, AllPass: true, State: "merged", FetchedAt: time.Now()})
	if got := ghCardPRLine(root, branch); got != "" {
		t.Errorf("merged, nothing unread: got %q want empty", got)
	}
	set(&ghPRResult{Number: 12, AllPass: true, State: "merged", Unread: 1, FetchedAt: time.Now()})
	if got := ghCardPRLine(root, branch); got != "#12 ✓ merged · new comment" {
		t.Errorf("merged with unread: got %q", got)
	}
}
