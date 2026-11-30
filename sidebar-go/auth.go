package main

// Logged-in Claude account for the footer: reads ~/.claude.json's oauthAccount
// plus the env that overrides it (API key / Bedrock / Vertex). Daemon-only, so
// the whole fleet pays one parse instead of one per display pane.

import (
	"encoding/json"
	"os"
	"strings"
	"sync"
	"time"
)

// Auth method values (AuthInfo.Method).
const (
	authMethodSub     = "sub"
	authMethodAPIKey  = "api"
	authMethodBedrock = "bedrock"
	authMethodVertex  = "vertex"
)

// Env names that override a subscription login. Checked for presence only.
var authEnvKeys = []string{
	"CLAUDE_CODE_USE_BEDROCK",
	"CLAUDE_CODE_USE_VERTEX",
	"ANTHROPIC_API_KEY",
	"ANTHROPIC_AUTH_TOKEN",
}

// AuthInfo is the account the local Claude Code is logged in as. Method is
// empty when nothing could be determined; clients then render no auth row.
// Email/Org/Tier describe the subscription, so they are blank for the other
// methods rather than pinning a subscription identity on an API-key session.
type AuthInfo struct {
	Method string `json:"method"`
	Email  string `json:"email"`
	Org    string `json:"org"`
	Tier   string `json:"tier"`
}

var (
	authMu       sync.RWMutex
	currentAuth  AuthInfo
	authMtime    time.Time
	authEnvMtime time.Time
)

// getAuth returns the latest cached account info.
func getAuth() AuthInfo {
	authMu.RLock()
	defer authMu.RUnlock()
	return currentAuth
}

// authForPane returns what the given pane's Claude session actually runs on.
// The daemon's own env can't answer that: a pane started from a shell with a
// key exported bills that key, so the session reports its env and it wins over
// the global login here. Identity fields stay blank for an override: the
// subscription's email/org/plan say nothing about that session.
func authForPane(paneID string) AuthInfo {
	global := getAuth()
	switch m := sessionAuthMethod(paneID); m {
	case "", global.Method:
		return global
	default:
		return AuthInfo{Method: m}
	}
}

// sessionAuthMethod: only a session file with v >= 1 carries auth; "" = the
// global login.
func sessionAuthMethod(paneID string) string {
	if fe := feedForPane(paneID); fe != nil && fe.V >= 1 {
		return fe.Auth
	}
	return ""
}

// startAuthRefresh re-reads the account on `interval`. A /login, /logout or
// org switch rewrites ~/.claude.json, so polling is what keeps the footer
// honest; the mtime guard skips the parse on the far more frequent writes that
// only touch project history.
func startAuthRefresh(interval time.Duration) {
	safeGo("auth.refresh", func() {
		refreshAuth()
		t := time.NewTicker(interval)
		defer t.Stop()
		for range t.C {
			refreshAuth()
		}
	})
}

func refreshAuth() {
	home, err := os.UserHomeDir()
	if err != nil {
		return
	}
	path := home + "/.claude.json"
	envPath := home + "/.claude/settings.json"

	st, err := os.Stat(path)
	if err != nil {
		return
	}
	// settings.json is the other input, so its mtime gates the parse too:
	// keying on claude.json alone hides an API key added there.
	var envMtime time.Time
	if envSt, err := os.Stat(envPath); err == nil {
		envMtime = envSt.ModTime()
	}

	authMu.RLock()
	unchanged := st.ModTime().Equal(authMtime) && envMtime.Equal(authEnvMtime) &&
		currentAuth.Method != ""
	authMu.RUnlock()
	if unchanged {
		return
	}

	info, ok := readAuthInfo(path, authEnvPresence(envPath))
	if !ok {
		// Non-atomic writers can hand us a torn file. Keep the last good info
		// and the old mtime so the next tick retries.
		debugLog("auth: read %s failed, keeping previous account info", path)
		return
	}

	authMu.Lock()
	currentAuth = info
	authMtime = st.ModTime()
	authEnvMtime = envMtime
	authMu.Unlock()
}

// readAuthInfo derives the account from claude.json and the effective env.
// settingsEnv holds which of authEnvKeys ~/.claude/settings.json sets: Claude
// Code applies that block to itself, so a key there counts like a real export.
// ok is false when claude.json could not be read or parsed.
func readAuthInfo(claudeJSONPath string, settingsEnv map[string]bool) (AuthInfo, bool) {
	envSet := func(k string) bool {
		return os.Getenv(k) != "" || settingsEnv[k]
	}
	flagSet := func(k string) bool {
		return isTruthyEnv(os.Getenv(k)) || settingsEnv[k]
	}

	var doc struct {
		OAuthAccount struct {
			EmailAddress     string `json:"emailAddress"`
			OrganizationName string `json:"organizationName"`
			SeatTier         string `json:"seatTier"`
			UserRateLimit    string `json:"userRateLimitTier"`
			OrgRateLimit     string `json:"organizationRateLimitTier"`
			OrganizationType string `json:"organizationType"`
		} `json:"oauthAccount"`
	}
	b, err := os.ReadFile(claudeJSONPath)
	if err != nil {
		return AuthInfo{}, os.IsNotExist(err)
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return AuthInfo{}, false
	}
	acct := doc.OAuthAccount

	var info AuthInfo
	switch {
	case flagSet("CLAUDE_CODE_USE_BEDROCK"):
		info.Method = authMethodBedrock
	case flagSet("CLAUDE_CODE_USE_VERTEX"):
		info.Method = authMethodVertex
	case envSet("ANTHROPIC_API_KEY") || envSet("ANTHROPIC_AUTH_TOKEN"):
		info.Method = authMethodAPIKey
	case acct.EmailAddress != "":
		info.Method = authMethodSub
		info.Email = acct.EmailAddress
		info.Org = authOrg(acct.OrganizationName, acct.EmailAddress)
		info.Tier = authTier(acct.UserRateLimit, acct.OrgRateLimit, acct.SeatTier, acct.OrganizationType)
	}
	return info, true
}

// authOrg drops the auto-named personal org ("<email>'s Organization"), which
// would print the email twice.
func authOrg(org, email string) string {
	if email != "" && strings.Contains(org, email) {
		return ""
	}
	return org
}

// authTier shortens the plan to something footer-sized. Which field carries it
// depends on the account: a team seat fills userRateLimitTier/seatTier, a
// personal Max account leaves both null and only sets the org-level fields.
func authTier(userRateLimit, orgRateLimit, seatTier, orgType string) string {
	for _, raw := range []string{userRateLimit, orgRateLimit} {
		if t := shortTier(raw); t != "" {
			return t
		}
	}
	if strings.HasPrefix(seatTier, "team") {
		return "team"
	}
	if seatTier != "" {
		return seatTier
	}
	return shortTier(orgType)
}

// shortTier normalizes "default_claude_max_5x" -> "max5x", "claude_max" ->
// "max". "raven" is the placeholder the API returns for an unremarkable tier,
// so it is dropped rather than printed as a plan name.
func shortTier(raw string) string {
	t := strings.TrimPrefix(raw, "default_claude_")
	t = strings.TrimPrefix(t, "default_")
	t = strings.TrimPrefix(t, "claude_")
	t = strings.ReplaceAll(t, "_", "")
	if t == "raven" {
		return ""
	}
	return t
}

func isTruthyEnv(v string) bool {
	switch strings.ToLower(v) {
	case "1", "true", "yes":
		return true
	}
	return false
}

// authEnvPresence reports which of authEnvKeys the settings file sets. Only
// presence crosses this boundary — the key values stay in the file, so no
// future log line can spill them.
func authEnvPresence(settingsPath string) map[string]bool {
	b, err := os.ReadFile(settingsPath)
	if err != nil {
		return nil
	}
	var doc struct {
		Env map[string]string `json:"env"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return nil
	}
	out := make(map[string]bool, len(authEnvKeys))
	for _, k := range authEnvKeys {
		v := doc.Env[k]
		if k == "CLAUDE_CODE_USE_BEDROCK" || k == "CLAUDE_CODE_USE_VERTEX" {
			out[k] = isTruthyEnv(v)
			continue
		}
		out[k] = v != ""
	}
	return out
}
