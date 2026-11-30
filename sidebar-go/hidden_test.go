package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// card builds the row sequence the tree emits per Claude pane: an untagged top
// border, content rows tagged with the session, an untagged bottom border.
func card(session, pane string) []Row {
	return []Row{
		{Kind: kindBorderTop},
		{Kind: kindIntent, PaneID: pane, Session: session, Text: "task"},
		{Kind: kindLocation, PaneID: pane, Session: session, Text: "loc"},
		{Kind: kindBorderBot},
	}
}

func rowsFor(cards ...[]Row) []Row {
	var out []Row
	for _, c := range cards {
		out = append(out, c...)
	}
	return out
}

func TestSummarizeWorkspaces_CountsCardsAndMarksHidden(t *testing.T) {
	// acme has 2 panes, nil has 1. Summarize runs on UNFILTERED rows.
	rows := rowsFor(card("acme", "%1"), card("acme", "%2"), card("nil", "%3"))
	got := summarizeWorkspaces(rows, map[string]bool{"nil": true})

	want := []workspaceItem{
		{Name: "acme", Count: 2, Hidden: false},
		{Name: "nil", Count: 1, Hidden: true},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("summarize mismatch:\n got %+v\nwant %+v", got, want)
	}
}

func TestHiddenSetRoundTrip(t *testing.T) {
	set := hiddenCSVToSet(" acme , nil ,,config ")
	want := map[string]bool{"acme": true, "nil": true, "config": true}
	if !reflect.DeepEqual(set, want) {
		t.Fatalf("csv parse mismatch: %+v", set)
	}
	// sortedHiddenSlice is deterministic so the persisted option is stable.
	if got := sortedHiddenSlice(set); !reflect.DeepEqual(got, []string{"acme", "config", "nil"}) {
		t.Fatalf("sorted slice mismatch: %+v", got)
	}
}

func TestFollowerViewsOptionRoundTrip(t *testing.T) {
	views := parseFollowerViews(" qflow=hidden , mb=compact,,bad,x=normal,y=bogus ")
	want := map[string]string{"qflow": "hidden", "mb": "compact"}
	if !reflect.DeepEqual(views, want) {
		t.Fatalf("parse = %+v, want %+v", views, want)
	}
	if got := formatFollowerViews(views); got != "mb=compact,qflow=hidden" {
		t.Fatalf("format = %q", got)
	}
}

func TestSetFollowerViewNormalRemovesEntry(t *testing.T) {
	views := setFollowerView(nil, "qflow", "hidden")
	views = setFollowerView(views, "mb", "compact")
	views = setFollowerView(views, "qflow", "normal")
	if want := map[string]string{"mb": "compact"}; !reflect.DeepEqual(views, want) {
		t.Fatalf("views = %+v, want %+v", views, want)
	}
	if views = setFollowerView(views, "mb", "normal"); views != nil {
		t.Fatalf("empty views = %+v, want nil", views)
	}
}

func TestApplyIntentSetFollowerViewPersistsAndSeeds(t *testing.T) {
	tmuxBin, err := exec.LookPath("tmux")
	if err != nil {
		t.Skip("tmux not in PATH")
	}
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())
	sockDir, err := os.MkdirTemp("", "fv")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(sockDir) })
	sock := filepath.Join(sockDir, "sock")
	tmux := func(args ...string) string {
		out, _ := exec.Command(tmuxBin, append([]string{"-S", sock}, args...)...).Output()
		return strings.TrimSpace(string(out))
	}
	if err := exec.Command(tmuxBin, "-S", sock, "new-session", "-d", "-s", "fv").Run(); err != nil {
		t.Fatalf("new-session: %v", err)
	}
	t.Cleanup(func() { tmux("kill-server") })
	t.Setenv("TMUX", sock+",0,0")

	d := newDaemon()
	writeSharedState(sharedState{PaneRoles: map[string]PaneRole{"%5": {Role: "follower", Group: "mb"}}})
	d.applyIntent(intentMsg{Action: actionSetFollowerView, Group: "qflow", Value: "hidden"})
	d.applyIntent(intentMsg{Action: actionSetFollowerView, Group: "mb", Value: "compact"})
	if got := tmux("show-options", "-gv", collapsedPanesOption); got != "%5" {
		t.Fatalf("collapsed option after compact = %q, want %%5", got)
	}
	if got := readSharedState().FollowerViews; !reflect.DeepEqual(got, map[string]string{"qflow": "hidden", "mb": "compact"}) {
		t.Fatalf("shared views = %+v", got)
	}
	if got := tmux("show-options", "-gv", followerViewsOption); got != "mb=compact,qflow=hidden" {
		t.Fatalf("option = %q", got)
	}

	writeSharedState(sharedState{
		CollapsedPanes: []string{"%5"},
		PaneRoles:      map[string]PaneRole{"%5": {Role: "follower", Group: "mb"}},
	})
	seedFollowerViews()
	if got := readSharedState().FollowerViews; !reflect.DeepEqual(got, map[string]string{"qflow": "hidden", "mb": "compact"}) {
		t.Fatalf("seeded views = %+v", got)
	}

	d.applyIntent(intentMsg{Action: actionSetFollowerView, Group: "qflow", Value: "normal"})
	d.applyIntent(intentMsg{Action: actionSetFollowerView, Group: "mb", Value: "normal"})
	if got := readSharedState().FollowerViews; got != nil {
		t.Fatalf("views after normal = %+v", got)
	}
	if got := tmux("show-options", "-gv", followerViewsOption); got != "" {
		t.Fatalf("option after normal = %q, want unset", got)
	}
	if got := tmux("show-options", "-gv", collapsedPanesOption); got != "" {
		t.Fatalf("collapsed option after expand = %q, want unset", got)
	}
}

func TestApplyFollowerViewCollapsesAndExpandsTheGroupsFollowers(t *testing.T) {
	s := sharedState{
		CollapsedPanes: []string{"%9"},
		PaneRoles: map[string]PaneRole{
			"%1": {Role: "leader", Group: "g"},
			"%2": {Role: "follower", Group: "g"},
			"%3": {Role: "follower", Group: "g"},
			"%4": {Role: "follower", Group: "other"},
		},
	}
	applyFollowerView(&s, "g", "compact")
	if want := []string{"%2", "%3", "%9"}; !reflect.DeepEqual(s.CollapsedPanes, want) {
		t.Fatalf("after compact = %v, want %v", s.CollapsedPanes, want)
	}
	applyFollowerView(&s, "g", "hidden")
	if want := []string{"%2", "%3", "%9"}; !reflect.DeepEqual(s.CollapsedPanes, want) {
		t.Fatalf("hide changed collapse: %v", s.CollapsedPanes)
	}
	applyFollowerView(&s, "g", "normal")
	if want := []string{"%2", "%3", "%9"}; !reflect.DeepEqual(s.CollapsedPanes, want) {
		t.Fatalf("show changed collapse: %v", s.CollapsedPanes)
	}
	applyFollowerView(&s, "g", "compact")
	applyFollowerView(&s, "g", "normal")
	if want := []string{"%9"}; !reflect.DeepEqual(s.CollapsedPanes, want) {
		t.Fatalf("after expand = %v, want %v", s.CollapsedPanes, want)
	}
}

func TestCollapseNewFollowersOnlyTouchesNewPanesOfCompactGroups(t *testing.T) {
	views := map[string]string{"g": "compact", "h": "hidden"}
	cur := map[string]PaneRole{
		"%1": {Role: "leader", Group: "g"},
		"%2": {Role: "follower", Group: "g"},
		"%3": {Role: "follower", Group: "g"},
		"%4": {Role: "follower", Group: "h"},
	}
	got := collapseNewFollowers(nil, map[string]string{"%2": "g"}, cur, views)
	if want := []string{"%3"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	seen := nextSeenFollowers(nil, cur, nil)
	if got := collapseNewFollowers(nil, seen, cur, views); got != nil {
		t.Fatalf("steady state changed collapse: %v", got)
	}
}

func TestSeenFollowersSurviveATickThatMissesTheirRole(t *testing.T) {
	views := map[string]string{"g": "compact"}
	cur := map[string]PaneRole{"%2": {Role: "follower", Group: "g"}}
	live := []Row{{PaneID: "%2"}}
	seen := nextSeenFollowers(nil, cur, live)
	seen = nextSeenFollowers(seen, nil, live)
	if got := collapseNewFollowers(nil, seen, cur, views); got != nil {
		t.Fatalf("expanded follower collapsed again after a missed tick: %v", got)
	}
	seen = nextSeenFollowers(seen, nil, []Row{{PaneID: "%9"}})
	if got := collapseNewFollowers(nil, seen, cur, views); !reflect.DeepEqual(got, []string{"%2"}) {
		t.Fatalf("pane gone then back as follower = %v, want collapsed", got)
	}
}
