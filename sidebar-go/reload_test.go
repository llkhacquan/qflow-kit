package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestReloadFlagFresh(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	cases := []struct {
		name string
		val  string
		want bool
	}{
		{"fresh", strconv.FormatInt(now.Unix()-5, 10), true},
		{"edge", strconv.FormatInt(now.Unix()-60, 10), true},
		{"stale", strconv.FormatInt(now.Unix()-61, 10), false},
		{"empty", "", false},
		{"garbage", "abc", false},
		{"padded", " " + strconv.FormatInt(now.Unix()-1, 10) + " ", true},
	}
	for _, c := range cases {
		if got := reloadFlagFresh(c.val, now); got != c.want {
			t.Errorf("%s: reloadFlagFresh(%q) = %v, want %v", c.name, c.val, got, c.want)
		}
	}
}

func TestSelectReloadPanes(t *testing.T) {
	fs := tmuxFS
	opts := strings.Join([]string{
		"@tmux_sidebar_enabled 1",
		"@tmux_sidebar_pane_w2 %7",
		"@tmux_sidebar_pane_w1 %3",
		"@tmux_sidebar_pane_w9 %99",
		"@tmux_sidebar_respawns_w1 123 1",
		"@tmux_sidebar_pane_w5 \"%8\"",
	}, "\n")
	panes := strings.Join([]string{
		"%3" + fs + "0" + fs + "1",
		"%7" + fs + "1" + fs + "1",
		"%8" + fs + "1" + fs + "0",
		"%1" + fs + "1" + fs + "1",
	}, "\n")

	canary, got := selectReloadPanes(opts, panes)
	if want := "%3 %7 %8"; strings.Join(got, " ") != want {
		t.Errorf("panes = %v, want %s", got, want)
	}
	if canary != "%7" {
		t.Errorf("canary = %q, want %%7 (active window of attached session)", canary)
	}

	detached := strings.ReplaceAll(panes, fs+"1"+fs+"1", fs+"1"+fs+"0")
	if canary, _ := selectReloadPanes(opts, detached); canary != "%3" {
		t.Errorf("no attached client: canary = %q, want first (%%3)", canary)
	}

	if c, p := selectReloadPanes("", panes); c != "" || len(p) != 0 {
		t.Errorf("no registrations: canary=%q panes=%v", c, p)
	}
}

func startReloadServer(t *testing.T) (string, func(args ...string) (string, error)) {
	t.Helper()
	tmuxBin, err := exec.LookPath("tmux")
	if err != nil {
		t.Skip("tmux not in PATH")
	}
	sock := filepath.Join(t.TempDir(), "sock")
	run := func(args ...string) (string, error) {
		out, err := exec.Command(tmuxBin, append([]string{"-S", sock, "-f", "/dev/null"}, args...)...).Output()
		return strings.TrimSpace(string(out)), err
	}
	t.Cleanup(func() { run("kill-server") })
	t.Setenv("TMUX", sock+",0,0")
	return sock, run
}

func shortReload(t *testing.T) {
	t.Helper()
	oldWait, oldGap := reloadCanaryWait, reloadPaneGap
	reloadCanaryWait, reloadPaneGap = 700*time.Millisecond, 50*time.Millisecond
	t.Cleanup(func() { reloadCanaryWait, reloadPaneGap = oldWait, oldGap })
}

func TestCmdReloadIntegration(t *testing.T) {
	_, run := startReloadServer(t)
	shortReload(t)

	if _, err := run("new-session", "-d", "-s", "it", "-x", "80", "-y", "24", "sleep 100"); err != nil {
		t.Fatalf("new-session: %v", err)
	}
	if _, err := run("new-window", "-t", "it", "sleep 100"); err != nil {
		t.Fatalf("new-window: %v", err)
	}
	run("set-option", "-g", "@tmux_sidebar_pane_w0", "%0")
	run("set-option", "-g", "@tmux_sidebar_pane_w1", "%1")

	pid := func(p string) string {
		out, _ := run("display-message", "-p", "-t", p, "#{pane_pid}")
		return out
	}
	b0, b1 := pid("%0"), pid("%1")
	if b0 == "" || b1 == "" {
		t.Fatalf("no pids: %q %q", b0, b1)
	}

	if code := cmdReload(); code != 0 {
		t.Fatalf("cmdReload = %d, want 0", code)
	}
	if a := pid("%0"); a == "" || a == b0 {
		t.Errorf("pane %%0 pid %q -> %q, want changed", b0, a)
	}
	if a := pid("%1"); a == "" || a == b1 {
		t.Errorf("pane %%1 pid %q -> %q, want changed", b1, a)
	}
	if v, _ := run("show-options", "-gv", reloadingOption); v != "" {
		t.Errorf("reloading flag left set: %q", v)
	}
}

func TestCmdReloadCanaryDies(t *testing.T) {
	_, run := startReloadServer(t)
	shortReload(t)

	marker := filepath.Join(t.TempDir(), "alive")
	if err := os.WriteFile(marker, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	dying := "sh -c 'if [ -e " + marker + " ]; then rm " + marker + "; exec sleep 100; else exit 1; fi'"
	if _, err := run("new-session", "-d", "-s", "it", "-x", "80", "-y", "24", dying); err != nil {
		t.Fatalf("new-session: %v", err)
	}
	if _, err := run("new-window", "-t", "it", "sleep 100"); err != nil {
		t.Fatalf("new-window: %v", err)
	}
	run("set-option", "-g", "@tmux_sidebar_pane_w0", "%0")
	run("set-option", "-g", "@tmux_sidebar_pane_w1", "%1")

	before, _ := run("display-message", "-p", "-t", "%1", "#{pane_pid}")
	if code := cmdReload(); code != 1 {
		t.Fatalf("cmdReload = %d, want 1 (canary dies)", code)
	}
	after, _ := run("display-message", "-p", "-t", "%1", "#{pane_pid}")
	if before == "" || before != after {
		t.Errorf("second pane touched: pid %q -> %q", before, after)
	}
	if v, _ := run("show-options", "-gv", reloadingOption); v != "" {
		t.Errorf("reloading flag left set: %q", v)
	}
}

func TestCmdReloadNoServer(t *testing.T) {
	t.Setenv("TMUX", filepath.Join(t.TempDir(), "none")+",0,0")
	if code := cmdReload(); code != 0 {
		t.Errorf("cmdReload without server = %d, want 0", code)
	}
}
