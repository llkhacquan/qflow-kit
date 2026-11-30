package main

import (
	"encoding/json"
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The Rust display client re-implements the wire protocol by hand. Nothing in
// either build catches a constant drifting apart, and the failure is silent at
// runtime: a stale PROTO_VERSION makes every client re-exec forever, a stale
// message tag makes the daemon drop intents on the floor. Parse the Rust source
// and assert the two definitions still agree.
const rustProtocolPath = "../sidebar-rust/src/protocol.rs"

func rustProtocolSource(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile(rustProtocolPath)
	if err != nil {
		// The Go binary is usable without the Rust client checked out beside it
		// (see the qmux open-source split), so a missing file is not a failure.
		t.Skipf("rust client not present at %s: %v", rustProtocolPath, err)
	}
	return string(data)
}

func TestProtoVersionMatchesRustClient(t *testing.T) {
	src := rustProtocolSource(t)
	re := regexp.MustCompile(`(?m)^pub const PROTO_VERSION:\s*i32\s*=\s*(\d+);`)
	m := re.FindStringSubmatch(src)
	if m == nil {
		t.Fatalf("could not find PROTO_VERSION in %s", rustProtocolPath)
	}
	if got := m[1]; got != strconv.Itoa(protoVersion) {
		t.Fatalf("proto version drift: go protocol.go = %d, rust protocol.rs = %s\n"+
			"bump both or running clients re-exec in a loop", protoVersion, got)
	}
}

func TestWireConstantsMatchRustClient(t *testing.T) {
	src := rustProtocolSource(t)
	// rust ident -> go value
	want := map[string]string{
		"MSG_HELLO":                   msgHello,
		"MSG_INTENT":                  msgIntent,
		"MSG_BYE":                     msgBye,
		"MSG_WELCOME":                 msgWelcome,
		"MSG_SNAPSHOT":                msgSnapshot,
		"ACTION_CURSOR":               actionCursor,
		"ACTION_SCROLL":               actionScroll,
		"ACTION_CLEAR_DONE":           actionClearDone,
		"ACTION_RELOAD":               actionReload,
		"ACTION_TOGGLE_HIDDEN":        actionToggleHidden,
		"ACTION_TOGGLE_HIDDEN_PANE":   actionToggleHiddenPane,
		"ACTION_CLEAR_HIDDEN_PANES":   actionClearHiddenPanes,
		"ACTION_TOGGLE_GROUP_WINDOWS": actionToggleGroupWindows,
		"ACTION_SET_FOLLOWER_VIEW":    actionSetFollowerView,
	}
	for ident, goValue := range want {
		re := regexp.MustCompile(`(?m)^pub const ` + ident + `:\s*&str\s*=\s*"([^"]*)";`)
		m := re.FindStringSubmatch(src)
		if m == nil {
			t.Errorf("%s missing from %s", ident, rustProtocolPath)
			continue
		}
		if m[1] != goValue {
			t.Errorf("%s drift: go = %q, rust = %q", ident, goValue, m[1])
		}
	}
}

// literals mirrored in sidebar-rust protocol.rs follower_view_wire_fields
func TestFollowerViewWireMatchesRustClient(t *testing.T) {
	var in intentMsg
	if err := json.Unmarshal([]byte(`{"action":"set_follower_view","group":"g","value":"hidden"}`), &in); err != nil {
		t.Fatal(err)
	}
	if in.Action != actionSetFollowerView || in.Group != "g" || in.Value != "hidden" {
		t.Fatalf("intent decoded as %+v", in)
	}

	out, err := json.Marshal(sharedState{FollowerViews: map[string]string{"g": "hidden"}})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), `"follower_views":{"g":"hidden"}`) {
		t.Fatalf("shared state json: %s", out)
	}
}
