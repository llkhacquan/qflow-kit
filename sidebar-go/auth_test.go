package main

import (
	"os"
	"path/filepath"
	"testing"
)

// Team seat: the per-user tier fields are populated.
const claudeJSONTeamSeat = `{
  "numStartups": 42,
  "oauthAccount": {
    "accountUuid": "u-1",
    "emailAddress": "user@example.com",
    "organizationName": "ACME",
    "organizationType": "claude_team",
    "seatTier": "team_tier_1",
    "userRateLimitTier": "default_claude_max_5x",
    "organizationRateLimitTier": "default_raven"
  }
}`

// Personal Max account: the per-user tier fields are null and only the
// org-level ones carry the plan. Shape captured from a real ~/.claude.json.
const claudeJSONPersonalMax = `{
  "numStartups": 42,
  "oauthAccount": {
    "accountUuid": "u-2",
    "emailAddress": "me@gmail.com",
    "organizationName": "me@gmail.com's Organization",
    "organizationType": "claude_max",
    "seatTier": null,
    "userRateLimitTier": null,
    "organizationRateLimitTier": "default_claude_max_5x"
  }
}`

func writeClaudeJSON(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "claude.json")
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatalf("write fixture: %v", err)
	}
	return path
}

// Env leaking in from the test runner would flip the method to "api".
func clearAuthEnv(t *testing.T) {
	t.Helper()
	for _, k := range authEnvKeys {
		t.Setenv(k, "")
	}
}

func mustReadAuthInfo(t *testing.T, path string, env map[string]bool) AuthInfo {
	t.Helper()
	info, ok := readAuthInfo(path, env)
	if !ok {
		t.Fatalf("readAuthInfo(%s) not ok", path)
	}
	return info
}

func TestReadAuthInfoTeamSeat(t *testing.T) {
	clearAuthEnv(t)
	got := mustReadAuthInfo(t, writeClaudeJSON(t, claudeJSONTeamSeat), nil)
	want := AuthInfo{Method: authMethodSub, Email: "user@example.com", Org: "ACME", Tier: "max5x"}
	if got != want {
		t.Fatalf("readAuthInfo = %+v, want %+v", got, want)
	}
}

// Regression: the tier used to read userRateLimitTier only, so a personal Max
// account (both per-user fields null) rendered with no plan at all.
func TestReadAuthInfoPersonalMaxFallsBackToOrgTier(t *testing.T) {
	clearAuthEnv(t)
	got := mustReadAuthInfo(t, writeClaudeJSON(t, claudeJSONPersonalMax), nil)
	if got.Tier != "max5x" {
		t.Errorf("tier = %q, want max5x", got.Tier)
	}
	// "<email>'s Organization" is the auto-named personal org: printing it
	// would repeat the email in the footer.
	if got.Org != "" {
		t.Errorf("org = %q, want empty for the auto-named personal org", got.Org)
	}
}

func TestReadAuthInfoEnvOverridesSubscription(t *testing.T) {
	path := writeClaudeJSON(t, claudeJSONTeamSeat)

	t.Run("api key from process env", func(t *testing.T) {
		clearAuthEnv(t)
		t.Setenv("ANTHROPIC_API_KEY", "sk-test")
		if got := mustReadAuthInfo(t, path, nil).Method; got != authMethodAPIKey {
			t.Fatalf("method = %q, want %q", got, authMethodAPIKey)
		}
	})

	// Claude Code applies settings.json env to itself, so a key there counts.
	t.Run("api key from settings env", func(t *testing.T) {
		clearAuthEnv(t)
		env := map[string]bool{"ANTHROPIC_AUTH_TOKEN": true}
		if got := mustReadAuthInfo(t, path, env).Method; got != authMethodAPIKey {
			t.Fatalf("method = %q, want %q", got, authMethodAPIKey)
		}
	})

	// The subscription identity must not ride along on a session that is not
	// billing the subscription.
	t.Run("identity fields blank when not on the subscription", func(t *testing.T) {
		clearAuthEnv(t)
		t.Setenv("ANTHROPIC_API_KEY", "sk-test")
		got := mustReadAuthInfo(t, path, nil)
		if got.Email != "" || got.Org != "" || got.Tier != "" {
			t.Fatalf("readAuthInfo = %+v, want identity fields empty", got)
		}
	})

	t.Run("bedrock wins over api key", func(t *testing.T) {
		clearAuthEnv(t)
		t.Setenv("ANTHROPIC_API_KEY", "sk-test")
		t.Setenv("CLAUDE_CODE_USE_BEDROCK", "1")
		if got := mustReadAuthInfo(t, path, nil).Method; got != authMethodBedrock {
			t.Fatalf("method = %q, want %q", got, authMethodBedrock)
		}
	})

	t.Run("vertex", func(t *testing.T) {
		clearAuthEnv(t)
		t.Setenv("CLAUDE_CODE_USE_VERTEX", "true")
		if got := mustReadAuthInfo(t, path, nil).Method; got != authMethodVertex {
			t.Fatalf("method = %q, want %q", got, authMethodVertex)
		}
	})

	t.Run("falsy flag is not a method", func(t *testing.T) {
		clearAuthEnv(t)
		t.Setenv("CLAUDE_CODE_USE_BEDROCK", "0")
		if got := mustReadAuthInfo(t, path, nil).Method; got != authMethodSub {
			t.Fatalf("method = %q, want %q", got, authMethodSub)
		}
	})
}

func TestReadAuthInfoLoggedOut(t *testing.T) {
	clearAuthEnv(t)
	got := mustReadAuthInfo(t, writeClaudeJSON(t, `{"numStartups": 1}`), nil)
	if got.Method != "" {
		t.Fatalf("method = %q, want empty", got.Method)
	}
}

func TestReadAuthInfoMissingFileIsNotAFailure(t *testing.T) {
	clearAuthEnv(t)
	got, ok := readAuthInfo(filepath.Join(t.TempDir(), "absent.json"), nil)
	if !ok {
		t.Fatal("ok = false, want true: an absent file means logged out, not a read failure")
	}
	if got != (AuthInfo{}) {
		t.Fatalf("readAuthInfo = %+v, want zero", got)
	}
}

// A torn read must not overwrite the last good account info.
func TestReadAuthInfoTornFileReportsFailure(t *testing.T) {
	clearAuthEnv(t)
	if _, ok := readAuthInfo(writeClaudeJSON(t, `{"oauthAccount": {"emailAdd`), nil); ok {
		t.Fatal("ok = true for truncated JSON, want false")
	}
}

func TestAuthTier(t *testing.T) {
	cases := []struct {
		name                                           string
		userRateLimit, orgRateLimit, seatTier, orgType string
		want                                           string
	}{
		{"user tier wins", "default_claude_max_5x", "default_raven", "team_tier_1", "claude_team", "max5x"},
		{"falls back to org tier", "", "default_claude_max_5x", "", "claude_max", "max5x"},
		{"pro", "default_claude_pro", "", "", "", "pro"},
		// "raven" is a placeholder, not a plan: skip to the next source.
		{"skips raven placeholder", "default_raven", "", "team_tier_1", "claude_team", "team"},
		{"seat tier verbatim when unknown shape", "", "", "enterprise", "", "enterprise"},
		{"org type is the last resort", "", "", "", "claude_max", "max"},
		{"nothing known", "", "", "", "", ""},
	}
	for _, c := range cases {
		got := authTier(c.userRateLimit, c.orgRateLimit, c.seatTier, c.orgType)
		if got != c.want {
			t.Errorf("%s: authTier(%q, %q, %q, %q) = %q, want %q",
				c.name, c.userRateLimit, c.orgRateLimit, c.seatTier, c.orgType, got, c.want)
		}
	}
}

func TestAuthForPane(t *testing.T) {
	useFeed(t,
		&FeedEntry{V: 1, SessionID: "s1", PaneID: "%1", Auth: authMethodAPIKey, UpdatedAt: 1},
		&FeedEntry{V: 1, SessionID: "s2", PaneID: "%2", UpdatedAt: 1},
		&FeedEntry{V: 1, SessionID: "s3", PaneID: "%3", Auth: authMethodSub, UpdatedAt: 1},
	)

	global := AuthInfo{Method: authMethodSub, Email: "user@example.com", Org: "ACME", Tier: "max5x"}
	authMu.Lock()
	currentAuth = global
	authMu.Unlock()
	t.Cleanup(func() {
		authMu.Lock()
		currentAuth = AuthInfo{}
		authMu.Unlock()
	})

	// A pane whose own env forces a key reports that, without the
	// subscription identity riding along.
	if got := authForPane("%1"); got != (AuthInfo{Method: authMethodAPIKey}) {
		t.Errorf("authForPane(%%1) = %+v, want method-only api", got)
	}
	for _, pane := range []string{"%2", "%3", "%unknown", ""} {
		if got := authForPane(pane); got != global {
			t.Errorf("authForPane(%q) = %+v, want the global login %+v", pane, got, global)
		}
	}
}

func TestAuthForPaneNeedsSessionV1(t *testing.T) {
	useFeed(t,
		&FeedEntry{V: 1, SessionID: "s1", PaneID: "%1", Auth: authMethodBedrock, UpdatedAt: 1},
		&FeedEntry{SessionID: "s3", PaneID: "%3", Auth: authMethodVertex, UpdatedAt: 1},
	)
	global := AuthInfo{Method: authMethodSub, Email: "user@example.com"}
	authMu.Lock()
	currentAuth = global
	authMu.Unlock()
	t.Cleanup(func() {
		authMu.Lock()
		currentAuth = AuthInfo{}
		authMu.Unlock()
	})

	cases := []struct {
		name, pane string
		want       AuthInfo
	}{
		{"v1 session auth", "%1", AuthInfo{Method: authMethodBedrock}},
		{"pre-v1 feed auth is untrusted", "%3", global},
	}
	for _, c := range cases {
		if got := authForPane(c.pane); got != c.want {
			t.Errorf("%s: authForPane(%s) = %+v, want %+v", c.name, c.pane, got, c.want)
		}
	}
}

func TestAuthEnvPresenceCarriesNoValues(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	body := `{"env": {"ANTHROPIC_API_KEY": "sk-x", "CLAUDE_CODE_USE_BEDROCK": "0"}, "permissions": {}}`
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	got := authEnvPresence(path)
	if !got["ANTHROPIC_API_KEY"] {
		t.Error("ANTHROPIC_API_KEY presence = false, want true")
	}
	if got["CLAUDE_CODE_USE_BEDROCK"] {
		t.Error("CLAUDE_CODE_USE_BEDROCK = true for value \"0\", want false")
	}
	if got["ANTHROPIC_AUTH_TOKEN"] {
		t.Error("unset key reported present")
	}
	if n := len(got); n != len(authEnvKeys) {
		t.Errorf("map holds %d keys, want the %d checked names only", n, len(authEnvKeys))
	}
	if got := authEnvPresence(filepath.Join(dir, "absent.json")); got != nil {
		t.Errorf("missing settings.json = %v, want nil", got)
	}
}
