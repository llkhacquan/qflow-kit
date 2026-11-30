package main

import (
	"context"
	"expvar"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// tmuxForks counts fork+exec of tmux via runTmux. Published on the pprof
// mux at /debug/vars (SIGUSR1 to start the server). Lets us measure the
// fork-rate reduction from control mode without dtrace: sample twice, diff.
var tmuxForks = expvar.NewInt("tmux_forks")

// tmuxFS separates fields in tmux -F output. Not "|": pane_title is free text
// Claude rewrites at will ("✳ Add cat | v2"), window_name and session_name are
// user-set, and a single "|" in any of them shifted every field after it.
// ASCII unit separator survives tmux's format expansion verbatim and never
// appears in a title.
const tmuxFS = "\x1f"

// tmuxFormat joins field specs into a -F format string. Pair with tmuxFields.
func tmuxFormat(fields ...string) string {
	return strings.Join(fields, tmuxFS)
}

// tmuxFields splits one -F output line into at most n fields.
func tmuxFields(line string, n int) []string {
	return strings.SplitN(line, tmuxFS, n)
}

// cachedLookPath resolves a binary name once and caches the result.
// exec.LookPath does a full PATH stat walk on every call — 10-18% of CPU.
var (
	lookPathCache   = make(map[string]string)
	lookPathCacheMu sync.Mutex
)

func cachedLookPath(name string) string {
	lookPathCacheMu.Lock()
	defer lookPathCacheMu.Unlock()
	if p, ok := lookPathCache[name]; ok {
		return p
	}
	p, err := exec.LookPath(name)
	if err != nil {
		p = name
	}
	lookPathCache[name] = p
	return p
}

// Bound on a single tmux fork. A wedged single-threaded tmux server used to
// park the caller forever: the daemon's focus goroutine, or one `sidebar-go`
// process per hook firing, none of which ever recover.
const tmuxCmdTimeout = 10 * time.Second

// runTmux executes a tmux command and returns trimmed stdout.
func runTmux(args ...string) (string, error) {
	return runTmuxTimeout(tmuxCmdTimeout, args...)
}

// runTmuxTimeout is runTmux with an explicit bound, for commands that block by
// design (`wait-for -L`).
func runTmuxTimeout(timeout time.Duration, args ...string) (string, error) {
	tmuxForks.Add(1)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, cachedLookPath("tmux"), args...)
	cmd.Stderr = nil
	out, err := cmd.Output()
	if err != nil {
		if ctx.Err() != nil {
			return "", fmt.Errorf("tmux %s: %w", args[0], ctx.Err())
		}
		return "", err
	}
	return strings.TrimRight(string(out), "\n"), nil
}

// tmuxOption reads a global tmux option value. Returns "" on error.
// Global option, target-independent — safe over the control conn.
func tmuxOption(name string) string {
	out, err := tmuxQuery("show-options", "-gv", name)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}
