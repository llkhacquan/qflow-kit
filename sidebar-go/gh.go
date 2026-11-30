package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

func cfgGhCacheTTL() time.Duration { return Cfg().Timing.GhCacheTTL.Duration }
func cfgGhTimeout() time.Duration  { return Cfg().Timing.GhTimeout.Duration }

// ghPRResult holds cached PR number and check details for a branch.
type ghPRResult struct {
	Number    int
	AllPass   bool     // true if all checks passed (or no checks)
	Failed    []string // names of failed checks
	Pending   []string // names of pending/running checks
	Review    string   // "approved", "changes_requested", "review_required", ""
	State     string
	Unread    int
	FetchedAt time.Time
}

var (
	ghCache     = make(map[string]*ghPRResult) // "root\tbranch" → result
	ghPaneKeys  = make(map[string]string)
	ghCacheMu   sync.Mutex
	ghCacheFile string
	// lock order: ghCacheSaveMu before ghCacheMu
	ghCacheSaveMu sync.Mutex
)

func init() {
	ghCacheFile = filepath.Join(stateDir(), "gh-cache.json")
	loadGHCacheFromDisk()
}

// ghDiskEntry is the JSON-serializable form of ghPRResult.
type ghDiskEntry struct {
	Number    int      `json:"n,omitempty"`
	AllPass   bool     `json:"ok,omitempty"`
	Failed    []string `json:"fail,omitempty"`
	Pending   []string `json:"pend,omitempty"`
	Review    string   `json:"rev,omitempty"`
	State     string   `json:"st,omitempty"`
	Unread    int      `json:"unread,omitempty"`
	FetchedAt int64    `json:"ts"`
}

func loadGHCacheFromDisk() {
	data, err := os.ReadFile(ghCacheFile)
	if err != nil {
		return
	}
	var raw map[string]*ghDiskEntry
	if json.Unmarshal(data, &raw) != nil {
		return
	}
	ghCacheMu.Lock()
	defer ghCacheMu.Unlock()
	cutoff := time.Now().Add(-ghEntryMaxAge)
	for k, v := range raw {
		fetchedAt := time.UnixMilli(v.FetchedAt)
		if fetchedAt.Before(cutoff) {
			continue
		}
		ghCache[k] = &ghPRResult{
			Number:    v.Number,
			AllPass:   v.AllPass,
			Failed:    v.Failed,
			Pending:   v.Pending,
			Review:    v.Review,
			State:     v.State,
			Unread:    v.Unread,
			FetchedAt: fetchedAt,
		}
	}
}

// ghEntryMaxAge drops an entry nothing has refreshed for this long. Keys are
// root+branch, so every merged branch and deleted worktree leaves one behind
// forever otherwise, and each fetch re-marshals the whole file.
const ghEntryMaxAge = 7 * 24 * time.Hour

// evictStaleGHEntries removes long-untouched entries. Caller holds ghCacheMu.
func evictStaleGHEntries(now time.Time) {
	for k, v := range ghCache {
		if now.Sub(v.FetchedAt) > ghEntryMaxAge {
			delete(ghCache, k)
			delete(ghRetryAt, k)
		}
	}
}

func saveGHCacheToDisk() {
	ghCacheSaveMu.Lock()
	defer ghCacheSaveMu.Unlock()
	ghCacheMu.Lock()
	evictStaleGHEntries(time.Now())
	raw := make(map[string]*ghDiskEntry, len(ghCache))
	for k, v := range ghCache {
		raw[k] = &ghDiskEntry{
			Number:    v.Number,
			AllPass:   v.AllPass,
			Failed:    v.Failed,
			Pending:   v.Pending,
			Review:    v.Review,
			State:     v.State,
			Unread:    v.Unread,
			FetchedAt: v.FetchedAt.UnixMilli(),
		}
	}
	ghCacheMu.Unlock()
	data, err := json.Marshal(raw)
	if err != nil {
		return
	}
	tmp := ghCacheFile + ".tmp"
	if os.WriteFile(tmp, data, 0o644) == nil {
		os.Rename(tmp, ghCacheFile)
	}
}

func ghCacheKey(root, branch string) string {
	return root + "\t" + branch
}

func ghPRLineText(pr *ghPRResult) string {
	text := fmt.Sprintf("#%d", pr.Number)
	if pr.AllPass {
		text += " ✓"
	} else if len(pr.Failed) > 0 {
		for _, name := range pr.Failed {
			text += " " + name + "✗"
		}
	} else if len(pr.Pending) > 0 {
		text += " CI…"
	}
	switch pr.Review {
	case "approved":
		text += " 👍"
	case "changes_requested":
		text += " ✏️"
	case "review_required":
		text += " 👀"
	}
	if pr.State == "merged" {
		text += " merged"
	}
	switch {
	case pr.Unread == 1:
		text += " · new comment"
	case pr.Unread > 1:
		text += fmt.Sprintf(" · %d new comments", pr.Unread)
	}
	return text
}

func setGHPaneKeys(keys map[string]string) {
	ghCacheMu.Lock()
	ghPaneKeys = keys
	ghCacheMu.Unlock()
}

func clearGHUnreadForPane(paneID string) bool {
	ghCacheMu.Lock()
	defer ghCacheMu.Unlock()
	res := ghCache[ghPaneKeys[paneID]]
	if res == nil || res.Unread == 0 {
		return false
	}
	cleared := *res
	cleared.Unread = 0
	ghCache[ghPaneKeys[paneID]] = &cleared
	return true
}

// ghStaleReadFactor bounds how long past the prefetch TTL a cached entry may
// still be rendered. The disk cache is loaded at startup and survives reboots,
// so without a ceiling a daemon restart serves whatever PR state was last
// written — months old. Serving one extra TTL of staleness lets prefetch
// (which runs after the rows are built) refresh in the background without the
// PR row blinking out on every TTL boundary.
const ghStaleReadFactor = 2

// ghPRInfo returns cached PR info for a branch, or nil when the entry is
// missing, negative, or too stale to trust.
func ghPRInfo(root, branch string) *ghPRResult {
	if root == "" || branch == "" {
		return nil
	}
	key := ghCacheKey(root, branch)
	ghCacheMu.Lock()
	cached := ghCache[key]
	ghCacheMu.Unlock()
	if cached == nil || cached.Number == 0 {
		return nil
	}
	if time.Since(cached.FetchedAt) > cfgGhCacheTTL()*ghStaleReadFactor {
		return nil
	}
	return cached
}

func ghCardPRLine(root, branch string) string {
	pr := ghPRInfo(root, branch)
	if pr == nil || (pr.State == "merged" && pr.Unread == 0) {
		return ""
	}
	return ghPRLineText(pr)
}

func skipBranch(branch string) bool {
	return branch == "main" || branch == "master" || branch == "develop" || branch == "HEAD"
}

// ghPRViewJSON is the subset we parse from gh pr view --json.
type ghPRViewJSON struct {
	Number            int    `json:"number"`
	ReviewDecision    string `json:"reviewDecision"`
	StatusCheckRollup []struct {
		Name       string `json:"name"`
		Status     string `json:"status"`
		Conclusion string `json:"conclusion"`
	} `json:"statusCheckRollup"`
}

// shortCheckName trims a check name to its most recognizable part.
// e.g. "pre_job" stays, "Security Scan / security-scan" → "security-scan"
func shortCheckName(name string) string {
	// If it has " / ", use the part after the slash (GitHub composite action names)
	if idx := strings.LastIndex(name, " / "); idx >= 0 {
		name = name[idx+3:]
	}
	// Trim common prefixes
	name = strings.TrimPrefix(name, "pre_job / ")
	return name
}

// isMeaningfulCheck filters out checks we don't care about (skipped, claude bots, etc.)
func isMeaningfulCheck(name, status, conclusion string) bool {
	lower := strings.ToLower(name)
	// Skip Claude Code bot checks (always skipped, just noise)
	if strings.Contains(lower, "claude") {
		return false
	}
	// Skip completed+skipped checks
	if status == "COMPLETED" && conclusion == "SKIPPED" {
		return false
	}
	return true
}

// parseCheckDetails extracts failed and pending check names from PR data.
func parseCheckDetails(pr *ghPRViewJSON) (allPass bool, failed, pending []string) {
	if len(pr.StatusCheckRollup) == 0 {
		return true, nil, nil
	}
	meaningful := 0
	for _, c := range pr.StatusCheckRollup {
		if !isMeaningfulCheck(c.Name, c.Status, c.Conclusion) {
			continue
		}
		meaningful++
		if c.Status != "COMPLETED" {
			pending = append(pending, shortCheckName(c.Name))
			continue
		}
		switch c.Conclusion {
		case "FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "ERROR":
			failed = append(failed, shortCheckName(c.Name))
		}
	}
	allPass = meaningful > 0 && len(failed) == 0 && len(pending) == 0
	return
}

// BranchRef holds a git root + branch pair for prefetching.
type BranchRef struct {
	Root   string
	Branch string
}

// ghTransientRetry defers the next attempt for a branch whose fetch failed for
// a reason that says nothing about the PR. Long enough that a broken `gh` can't
// fork once per reload tick, short enough to recover unattended.
const ghTransientRetry = time.Minute

var (
	// Both guarded by ghCacheMu.
	ghRetryAt  = make(map[string]time.Time) // key → earliest next attempt
	ghInFlight = make(map[string]bool)      // key → a worker is already fetching it
)

// ghNoPR reports whether gh's failure means "this branch has no PR". Every other
// failure — timeout, network, auth, gh not installed — says nothing about the PR
// and must not evict a known-good entry.
func ghNoPR(err error, stderr string) bool {
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) {
		return false // gh never ran
	}
	s := strings.ToLower(stderr)
	return strings.Contains(s, "no pull requests found") ||
		strings.Contains(s, "no open pull requests")
}

// ghStaleRefs returns the refs due for a fetch, marking each in-flight so an
// overlapping reload tick can't fork a second `gh pr view` for the same branch.
// Callers must pair this with ghClearInFlight.
func ghStaleRefs(refs []BranchRef, now time.Time) []BranchRef {
	seen := make(map[string]bool, len(refs))
	var stale []BranchRef
	ghCacheMu.Lock()
	defer ghCacheMu.Unlock()
	for _, ref := range refs {
		if skipBranch(ref.Branch) || ref.Root == "" {
			continue
		}
		key := ghCacheKey(ref.Root, ref.Branch)
		if seen[key] || ghInFlight[key] {
			continue
		}
		seen[key] = true
		if t, ok := ghRetryAt[key]; ok && now.Before(t) {
			continue
		}
		if cached, ok := ghCache[key]; ok {
			ttl := cfgGhCacheTTL()
			if cached.Number == 0 {
				ttl *= 6 // no PR exists - recheck much less often
			}
			if now.Sub(cached.FetchedAt) < ttl {
				continue
			}
		}
		stale = append(stale, ref)
		ghInFlight[key] = true
	}
	return stale
}

func ghClearInFlight(refs []BranchRef) {
	ghCacheMu.Lock()
	for _, ref := range refs {
		delete(ghInFlight, ghCacheKey(ref.Root, ref.Branch))
	}
	ghCacheMu.Unlock()
}

// prefetchGHPR fetches PR info for branches in parallel with bounded concurrency.
func prefetchGHPR(refs []BranchRef) {
	if p := globalGHPoller.Load(); p != nil {
		p.setRefs(refs)
		return
	}
	now := time.Now()

	// No disk reload here. One daemon owns this cache and wrote whatever is on
	// disk; init() loads it at boot. Re-reading it every reload tick cost a
	// ReadFile + Unmarshal per second to learn what we already knew.
	uncached := ghStaleRefs(refs, now)
	if len(uncached) == 0 {
		return
	}
	defer ghClearInFlight(uncached)

	workers := min(len(uncached), 4)
	ch := make(chan BranchRef, len(uncached))
	for _, ref := range uncached {
		ch <- ref
	}
	close(ch)

	// res == nil means the fetch failed for a reason unrelated to the PR: keep
	// the cached entry and back off, rather than blanking a live PR row.
	type fetchResult struct {
		key string
		res *ghPRResult
	}

	var wg sync.WaitGroup
	results := make(chan fetchResult, len(uncached))

	for range workers {
		wg.Go(func() {
			for ref := range ch {
				key := ghCacheKey(ref.Root, ref.Branch)

				ctx, cancel := context.WithTimeout(context.Background(), cfgGhTimeout())
				cmd := exec.CommandContext(ctx, cachedLookPath("gh"), "pr", "view", ref.Branch,
					"--json", "number,statusCheckRollup,reviewDecision")
				cmd.Dir = ref.Root
				var stderr bytes.Buffer
				cmd.Stderr = &stderr
				out, err := cmd.Output()
				timedOut := ctx.Err() != nil
				cancel()

				if err != nil {
					if timedOut || !ghNoPR(err, stderr.String()) {
						results <- fetchResult{key: key}
						continue
					}
					// No PR exists - cache negative result to avoid re-fetching
					results <- fetchResult{key, &ghPRResult{FetchedAt: now}}
					continue
				}
				var pr ghPRViewJSON
				if json.Unmarshal(out, &pr) != nil || pr.Number == 0 {
					results <- fetchResult{key, &ghPRResult{FetchedAt: now}}
					continue
				}
				allPass, failed, pending := parseCheckDetails(&pr)
				res := &ghPRResult{
					Number:    pr.Number,
					AllPass:   allPass,
					Failed:    failed,
					Pending:   pending,
					Review:    strings.ToLower(pr.ReviewDecision),
					FetchedAt: now,
				}
				results <- fetchResult{key, res}
			}
		})
	}
	wg.Wait()
	close(results)

	fetched := false
	ghCacheMu.Lock()
	for r := range results {
		if r.res == nil {
			ghRetryAt[r.key] = now.Add(ghTransientRetry)
			continue
		}
		delete(ghRetryAt, r.key)
		ghCache[r.key] = r.res
		fetched = true
	}
	ghCacheMu.Unlock()

	if fetched {
		saveGHCacheToDisk()
	}
}
