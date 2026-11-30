package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/invopop/jsonschema"

	"qflow/internal/role"
)

var updateGolden = flag.Bool("update", false, "rewrite the files under ../schema")

const schemaDir = "../schema"

func goldenSnapshot() StateSnapshot {
	at := time.Date(2026, 11, 19, 1, 2, 3, 0, time.UTC)
	yes := true
	row := Row{
		Kind:        "intent",
		Text:        "fix the wire",
		PaneID:      "%12",
		Session:     "work",
		Window:      "@3",
		WindowName:  "task-a",
		PR:          "#42 open",
		Active:      true,
		Status:      "running",
		Asked:       true,
		Verb:        "Crafting…",
		StatusSince: 1763514123000,
		AgentsOnly:  true,
		Title:       "repo · tree",
		OpenQ:       2,
		Asking:      true,
		ContextUsed: 168000,
		ContextTier: contextTierYellow,
	}
	stats := UsageStats{
		InputTokens:  1000,
		OutputTokens: 200,
		CacheCreate:  30,
		CacheRead:    4000,
		CostUSD:      1.25,
		Sessions:     3,
		Updated:      at,
	}
	return StateSnapshot{
		sharedState: sharedState{
			Cursor:       "%12",
			Active:       "%12",
			ActiveWindow: "@3",
			LastActive:   "%11",
			Rows:         []Row{row},
			PaneRows:     []Row{row},
			Scrolloff:    2,
			UnreadPanes:  map[string]bool{"%11": true},
			DonePanes:    map[string]int64{"%11": 1763514120000},
			PaneRoles:    map[string]PaneRole{"%12": {Role: "follower", Group: "g1"}},
			Rollup:       map[string]Rollup{"%11": {Followers: 4, Asking: 1, Working: 1, Waiting: 1, Idle: 1, Open: 2}},
			PanesBusy:    1,
			PanesTotal:   2,
			DesktopSessions: []DesktopSession{{
				SessionID:   "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f",
				Title:       "draft release notes",
				Cwd:         "/work/repo",
				Status:      "running",
				Verb:        "Crafting",
				Tool:        FeedTool{Name: "Bash", Target: "go test ./...", SubagentType: "none"},
				Asking:      true,
				ContextUsed: 210000,
				ContextTier: contextTierRed,
			}},
			AskedPanes:     map[string]int64{"%11": 1763514120000},
			RunningPanes:   map[string]int64{"%12": 1763514100000},
			ViewYOffset:    5,
			ViewPinned:     true,
			ViewXOffset:    4,
			HiddenSessions: []string{"scratch"},
			HiddenPanes:    []string{"%9"},
			CollapsedPanes: []string{"%10"},
			FollowerViews:  map[string]string{"g1": "compact"},
			GroupWindows:   &yes,
			Timestamp:      1763514123456,
		},
		Usage: UsagePeriods{Today: stats, Last7: stats, Last30: stats, Updated: at},
		Auth:  AuthInfo{Method: "oauth", Email: "dev@example.com", Org: "Example Org", Tier: "max"},
	}
}

// A zero field is left out by omitempty, so the golden would not show it to the
// Rust round-trip test. Every field must carry a value.
func assertNoZeroFields(t *testing.T, v reflect.Value, path string) {
	t.Helper()
	if v.Type() == reflect.TypeFor[time.Time]() {
		if v.IsZero() {
			t.Errorf("%s is zero; set it in the golden value", path)
		}
		return
	}
	switch v.Kind() {
	case reflect.Struct:
		for i := range v.NumField() {
			f := v.Type().Field(i)
			if !f.IsExported() && !f.Anonymous {
				continue
			}
			assertNoZeroFields(t, v.Field(i), path+"."+f.Name)
		}
	case reflect.Pointer:
		if v.IsNil() {
			t.Errorf("%s is nil; set it in the golden value", path)
			return
		}
		assertNoZeroFields(t, v.Elem(), path)
	case reflect.Slice, reflect.Map:
		if v.Len() == 0 {
			t.Errorf("%s is empty; set it in the golden value", path)
			return
		}
		if v.Kind() == reflect.Slice {
			for i := range v.Len() {
				assertNoZeroFields(t, v.Index(i), path+"[]")
			}
			return
		}
		for it := v.MapRange(); it.Next(); {
			assertNoZeroFields(t, it.Value(), path+"{}")
		}
	default:
		if v.IsZero() {
			t.Errorf("%s is zero; set it in the golden value", path)
		}
	}
}

func checkGolden(t *testing.T, name string, compact []byte) {
	t.Helper()
	checkFile(t, filepath.Join(schemaDir, name), indentJSON(t, compact))
}

func indentJSON(t *testing.T, compact []byte) []byte {
	t.Helper()
	var got bytes.Buffer
	if err := json.Indent(&got, compact, "", "  "); err != nil {
		t.Fatal(err)
	}
	got.WriteByte('\n')
	return got.Bytes()
}

func checkFile(t *testing.T, path string, got []byte) {
	t.Helper()
	if *updateGolden {
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%v (run make schema)", err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("%s differs from the Go types; run make schema and fix the Rust side if the round-trip test fails\ngot:\n%s", path, got)
	}
}

func TestGoldenSnapshot(t *testing.T) {
	snap := goldenSnapshot()
	assertNoZeroFields(t, reflect.ValueOf(snap), "StateSnapshot")
	b, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	checkGolden(t, "testdata/snapshot.json", b)
	checkFile(t, "../claude/mods/qdesk/tests/snapshot-golden.ts", append([]byte("export default "), indentJSON(t, b)...))
}

func TestGoldenSession(t *testing.T) {
	fe := FeedEntry{
		V:          1,
		SessionID:  "0b5e6a1c-2d3f-4a5b-8c9d-0e1f2a3b4c5d",
		PaneID:     "%12",
		Surface:    "desktop",
		HCTerminal: "t7",
		Cwd:        "/work/repo",
		Status:     "running",
		Asked:      true,
		Auth:       "bedrock",
		Verb:       "Crafting",
		Model:      "claude-opus-5-5",
		Effort:     "high",
		Title:      "fix the wire",
		WaitingOn:  "Wait for PR #123 approval",
		Tool:       FeedTool{Name: "Agent", Target: "review the diff", SubagentType: "Explore"},
		Context:    FeedContext{Percent: 42.5, Window: 1_000_000},
		CostUSD:    1.25,
		MeasuredAt: 1763514120000,
		UpdatedAt:  1763514123000,
	}
	assertNoZeroFields(t, reflect.ValueOf(fe), "FeedEntry")
	b, err := json.Marshal(fe)
	if err != nil {
		t.Fatal(err)
	}
	checkGolden(t, "testdata/session.json", b)
	// the mod test runner imports code files only, so the mod gets the golden as a TS module
	checkFile(t, "../claude/mods/sidebar-feed/tests/session-golden.ts", append([]byte("export default "), indentJSON(t, b)...))
}

func TestGoldenWelcome(t *testing.T) {
	var buf bytes.Buffer
	if err := writeMsg(json.NewEncoder(&buf), msgWelcome, welcomeMsg{Proto: protoVersion, Ok: true}); err != nil {
		t.Fatal(err)
	}
	checkGolden(t, "testdata/welcome.json", bytes.TrimSpace(buf.Bytes()))
}

func TestSnapshotSchema(t *testing.T) {
	for name, v := range map[string]any{
		"snapshot.schema.json":    &StateSnapshot{},
		"session.schema.json":     &FeedEntry{},
		"role-member.schema.json": &role.Member{},
		"role-group.schema.json":  &role.Group{},
		"role-ask.schema.json":    &role.Ask{},
	} {
		b, err := json.Marshal(jsonschema.Reflect(v))
		if err != nil {
			t.Fatal(err)
		}
		checkGolden(t, name, b)
	}
}
