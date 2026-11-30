package main

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestGHAlertKind(t *testing.T) {
	cases := []struct {
		name string
		ev   ghEvent
		want string
	}{
		{"checks failed", ghEvent{Kind: ghKindChecks, To: ghChecksFailed}, ghAlertCIFailed},
		{"checks passed", ghEvent{Kind: ghKindChecks, To: ghChecksPassed}, ""},
		{"changes requested", ghEvent{Kind: ghKindReview, Type: "changes_requested", Body: "x"}, ghAlertChangesRequested},
		{"approved", ghEvent{Kind: ghKindReview, Type: "approved"}, ghAlertApproved},
		{"review with body", ghEvent{Kind: ghKindReview, Type: "commented", Body: "hi"}, ghAlertComment},
		{"empty review", ghEvent{Kind: ghKindReview, Type: "commented"}, ""},
		{"merged", ghEvent{Kind: ghKindState, From: "open", To: "merged"}, ghAlertMerged},
		{"closed", ghEvent{Kind: ghKindState, From: "open", To: "closed"}, ""},
		{"comment", ghEvent{Kind: ghKindComment, Type: "inline"}, ghAlertComment},
		{"run failed", ghEvent{Kind: ghKindRun, To: "completed/failure"}, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ghAlertKind(tc.ev); got != tc.want {
				t.Errorf("ghAlertKind = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestGHPRLineText(t *testing.T) {
	cases := []struct {
		name string
		pr   ghPRResult
		want string
	}{
		{"green approved", ghPRResult{Number: 7, AllPass: true, Review: "approved"}, "#7 ✓ 👍"},
		{"failed", ghPRResult{Number: 7, Failed: []string{"lint"}, Review: "changes_requested"}, "#7 lint✗ ✏️"},
		{"merged", ghPRResult{Number: 7, AllPass: true, State: "merged"}, "#7 ✓ merged"},
		{"one unread", ghPRResult{Number: 7, Pending: []string{"test"}, Unread: 1}, "#7 CI… · new comment"},
		{"many unread", ghPRResult{Number: 7, AllPass: true, Unread: 3}, "#7 ✓ · 3 new comments"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ghPRLineText(&tc.pr); got != tc.want {
				t.Errorf("ghPRLineText = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestGHAlertTextTruncatesCommentBody(t *testing.T) {
	ev := ghEvent{Repo: "o/r", PR: 7, Author: "bob", Body: strings.Repeat("ab\n", 100)}
	title, body := ghAlertText(ghAlertComment, ev)
	if title != "New comment: o/r#7" {
		t.Errorf("title = %q", title)
	}
	if !strings.HasPrefix(body, "bob: ab ab") || !strings.HasSuffix(body, "...") || len([]rune(body)) != len("bob: ")+ghNotifyBodyMax+3 {
		t.Errorf("body = %q", body)
	}
}

type ghAlertRecorder struct{ titles []string }

func (r *ghAlertRecorder) notify(title, _, _ string) { r.titles = append(r.titles, title) }

func withDefaultConfig(t *testing.T) *UserConfig {
	t.Helper()
	prev := globalCfg.Load()
	cfg := defaultConfig()
	globalCfg.Store(&cfg)
	t.Cleanup(func() { globalCfg.Store(prev) })
	return &cfg
}

func newAlertingTestPoller(t *testing.T) (*fakeGitHub, *ghPoller, ghWatchRef, *ghAlertRecorder) {
	t.Helper()
	withDefaultConfig(t)
	f := newFakeGitHub()
	f.set("user", `{"login":"me"}`)
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	p, ref := newTestPoller(t, srv)
	rec := &ghAlertRecorder{}
	p.notify = rec.notify
	p.alertedAt = map[string]time.Time{}
	return f, p, ref, rec
}

func failChecksAndComment(f *fakeGitHub) {
	f.set("repos/o/r/commits/sha1/check-runs?per_page=100",
		`{"check_runs":[{"name":"test","status":"completed","conclusion":"failure"}]}`)
	f.set("repos/o/r/pulls/7/comments?per_page=100&sort=created&direction=desc",
		`[{"id":32,"user":{"login":"me"},"body":"mine"},{"id":31,"user":{"login":"bob"},"body":"theirs"}]`)
	f.set("repos/o/r/issues/7/comments?per_page=100",
		`[{"id":41,"user":{"login":"bob"},"body":"also"}]`)
}

func TestGHPollerAlertsAndCountsUnread(t *testing.T) {
	f, p, ref, rec := newAlertingTestPoller(t)
	ctx := context.Background()
	now := time.Now()

	p.pollRef(ctx, ref, now)
	if len(rec.titles) != 0 {
		t.Fatalf("baseline alerted: %v", rec.titles)
	}
	failChecksAndComment(f)
	p.pollRef(ctx, ref, now.Add(time.Minute))

	if strings.Join(rec.titles, ",") != "CI failed: o/r#7" {
		t.Errorf("alerts = %v, want only CI failed (comment alerts off by default)", rec.titles)
	}
	if info := ghPRInfo(ref.Root, ref.Branch); info == nil || info.Unread != 2 {
		t.Fatalf("unread = %+v, want 2 (own comment skipped)", info)
	}

	f.set("repos/o/r/issues/7/comments?per_page=100",
		`[{"id":41,"user":{"login":"bob"},"body":"also"},{"id":42,"user":{"login":"bob"},"body":"more"}]`)
	p.pollRef(ctx, ref, now.Add(2*time.Minute))
	if info := ghPRInfo(ref.Root, ref.Branch); info.Unread != 3 {
		t.Errorf("unread after another comment = %d, want 3", info.Unread)
	}

	setGHPaneKeys(map[string]string{"%1": ghCacheKey(ref.Root, ref.Branch)})
	t.Cleanup(func() { setGHPaneKeys(map[string]string{}) })
	if !clearGHUnreadForPane("%1") {
		t.Fatal("focus did not clear unread")
	}
	if clearGHUnreadForPane("%1") || clearGHUnreadForPane("%2") {
		t.Error("clear reported a change with nothing unread")
	}
	if info := ghPRInfo(ref.Root, ref.Branch); info.Unread != 0 {
		t.Errorf("unread after focus = %d", info.Unread)
	}
}

func TestGHPollerSkipsAlertWhileGHWaitWatches(t *testing.T) {
	f, p, ref, rec := newAlertingTestPoller(t)
	ctx := context.Background()
	now := time.Now()

	p.pollRef(ctx, ref, now)
	p.setWatcher(p.addWatcher(), []ghTarget{{Repo: fakeRepo, PR: 7}}, false)
	failChecksAndComment(f)
	p.pollRef(ctx, ref, now.Add(time.Minute))

	if len(rec.titles) != 0 {
		t.Errorf("alerted while a gh-wait client watches: %v", rec.titles)
	}
	if info := ghPRInfo(ref.Root, ref.Branch); info == nil || info.Unread != 2 {
		t.Errorf("unread = %+v, want badge kept while watched", info)
	}
}

func TestGHPollerAlertRateLimit(t *testing.T) {
	withDefaultConfig(t)
	rec := &ghAlertRecorder{}
	p := &ghPoller{notify: rec.notify, alertedAt: map[string]time.Time{}}
	ev := []ghEvent{{Repo: "o/r", PR: 7, Kind: ghKindChecks, To: ghChecksFailed}}
	now := time.Now()

	p.alert(ev, now)
	p.alert(ev, now.Add(ghNotifyEvery-time.Second))
	p.alert([]ghEvent{{Repo: "o/r", PR: 8, Kind: ghKindChecks, To: ghChecksFailed}}, now)
	p.alert(ev, now.Add(ghNotifyEvery))

	want := "CI failed: o/r#7,CI failed: o/r#8,CI failed: o/r#7"
	if got := strings.Join(rec.titles, ","); got != want {
		t.Errorf("alerts = %s, want %s", got, want)
	}
}

func TestGHAlertURL(t *testing.T) {
	cases := []struct {
		name string
		ev   ghEvent
		want string
	}{
		{"event link wins", ghEvent{Repo: "o/r", PR: 7, URL: "https://github.com/o/r/pull/7#issuecomment-1"}, "https://github.com/o/r/pull/7#issuecomment-1"},
		{"falls back to PR page", ghEvent{Repo: "o/r", PR: 7}, "https://github.com/o/r/pull/7"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := ghAlertURL(c.ev); got != c.want {
				t.Errorf("url = %q, want %q", got, c.want)
			}
		})
	}
}

func TestGHAlerterArgs(t *testing.T) {
	cases := []struct {
		name              string
		title, body, icon string
		want              string
	}{
		{"dash body stays a value", "CI failed: o/r#7", "-x", "/i.png", "--title=CI failed: o/r#7 --message=-x --timeout=30 --json --app-icon=/i.png --content-image=/i.png"},
		{"empty body uses title", "Merged: o/r#7", "", "", "--title=Merged: o/r#7 --message=Merged: o/r#7 --timeout=30 --json"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := strings.Join(ghAlerterArgs(c.title, c.body, c.icon), " "); got != c.want {
				t.Errorf("args = %q, want %q", got, c.want)
			}
		})
	}
}
