package main

import "testing"

func TestContextTier(t *testing.T) {
	for _, c := range []struct {
		used int
		want string
	}{
		{0, ""},
		{150_000, ""},
		{150_001, contextTierYellow},
		{192_000, contextTierYellow},
		{200_000, contextTierYellow},
		{200_001, contextTierRed},
		{1_000_000, contextTierRed},
	} {
		if got := contextTier(c.used); got != c.want {
			t.Errorf("contextTier(%d) = %q, want %q", c.used, got, c.want)
		}
	}
}

func TestContextDotFollowsTheTier(t *testing.T) {
	if got := contextDot(16, 1_000_000); got != "🟡" {
		t.Errorf("168k/1M dot = %q, want yellow", got)
	}
	if got := contextDot(21, 1_000_000); got != "🔴" {
		t.Errorf("210k/1M dot = %q, want red", got)
	}
	if got := contextDot(42, 200_000); got != "🟢" {
		t.Errorf("84k/200k dot = %q, want green", got)
	}
}

func TestFeedContextUsed(t *testing.T) {
	fe := &FeedEntry{Context: FeedContext{Percent: 16.8, Window: 1_000_000}}
	if got := feedContextUsed(fe); got != 160_000 {
		t.Errorf("used = %d, want 160000 (percent truncates like the row text)", got)
	}
	if got := feedContextUsed(nil); got != 0 {
		t.Errorf("nil feed used = %d", got)
	}
	if got := feedContextUsed(&FeedEntry{Context: FeedContext{Percent: 50}}); got != 0 {
		t.Errorf("no window used = %d", got)
	}
}

func TestAskState(t *testing.T) {
	for _, c := range []struct {
		status        string
		lastMsgAsked  bool
		asked, asking bool
	}{
		{"done", true, true, true},
		{"waiting", true, true, true},
		{"done", false, false, false},
		{"running", true, false, false},
		{"needs-input", false, false, true},
		{"", true, false, false},
	} {
		asked, asking := askState(c.status, c.lastMsgAsked)
		if asked != c.asked || asking != c.asking {
			t.Errorf("askState(%q, %v) = %v,%v want %v,%v", c.status, c.lastMsgAsked, asked, asking, c.asked, c.asking)
		}
	}
}
