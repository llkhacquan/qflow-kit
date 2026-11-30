package ckcontext

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// SessionEntry mirrors Claude Code's first-party ~/.claude/sessions/<pid>.json
// registry (undocumented, self-written on status changes - no hook). Only the
// fields we consume are typed; the rest is ignored. Each file carries its
// writer's Version so future schema drift can be guarded per-file.
//
// Status vocabulary: "busy" (Claude actively working), "waiting" (a dialog is
// open: permission prompt, question, plan approval), "idle" (turn over),
// "shell" (turn over, a background shell still running). The `claude agents` CLI flattens shell->busy; we
// read the raw file so keep all four.
type SessionEntry struct {
	Pid             int    `json:"pid"`
	SessionID       string `json:"sessionId"`
	Cwd             string `json:"cwd"`
	Name            string `json:"name"`
	Status          string `json:"status"`
	StartedAt       int64  `json:"startedAt"`
	StatusUpdatedAt int64  `json:"statusUpdatedAt"`
	UpdatedAt       int64  `json:"updatedAt"`
	ProcStart       string `json:"procStart"`
	Version         string `json:"version"`
	Tmux            string `json:"tmux"`
	Entrypoint      string `json:"entrypoint"`
}

// Headless reports a `claude -p` / SDK session; it inherits TMUX_PANE from the
// session that spawned it, so it shares that pane without owning it.
func (e *SessionEntry) Headless() bool {
	return e.Entrypoint == "sdk-cli"
}

// TmuxPane returns the pane id ("%56") from Tmux ("session:@win.%pane"), or ""
// when claude did not run under tmux or predates the field (< 2.1.322).
func (e *SessionEntry) TmuxPane() string {
	i := strings.LastIndexByte(e.Tmux, '.')
	if i < 0 || !strings.HasPrefix(e.Tmux[i+1:], "%") {
		return ""
	}
	return e.Tmux[i+1:]
}

// SessionsDir returns ~/.claude/sessions (empty string if HOME unresolved).
func SessionsDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".claude", "sessions")
}

// IsSessionRegistryFile reports whether name is a <pid>.json registry file
// (all-digit basename). Distinguishes the registry from other .json in the dir.
func IsSessionRegistryFile(name string) bool {
	if !strings.HasSuffix(name, ".json") {
		return false
	}
	base := strings.TrimSuffix(name, ".json")
	if base == "" {
		return false
	}
	for _, r := range base {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// SessionRegistryPid extracts the pid from a <pid>.json filename, or 0.
func SessionRegistryPid(name string) int {
	if !IsSessionRegistryFile(name) {
		return 0
	}
	pid, err := strconv.Atoi(strings.TrimSuffix(name, ".json"))
	if err != nil {
		return 0
	}
	return pid
}

// ReadSessionEntry parses one <pid>.json; nil on any error or if SessionID is
// empty (mirrors ReadFile's fail-open pattern).
func ReadSessionEntry(path string) *SessionEntry {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	var e SessionEntry
	if json.Unmarshal(b, &e) != nil || e.SessionID == "" {
		return nil
	}
	return &e
}

// PidAlive reports whether pid is a live process. EDR-SIGKILLed sessions leave
// stale <pid>.json behind (see CLAUDE.local.md), so file presence alone is not
// liveness - kill(pid, 0) is.
func PidAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}
