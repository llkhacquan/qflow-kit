package main

import (
	"strings"
	"testing"
)

func TestIsZombieSidebar(t *testing.T) {
	tests := []struct {
		name    string
		title   string
		command string
		want    bool
	}{
		{name: "restored shell in sidebar slot", title: "Sidebar", command: "zsh", want: true},
		{name: "login shell in sidebar slot", title: "Sidebar", command: "-zsh", want: true},
		{name: "legacy title with bash", title: "tmux-sidebar", command: "bash", want: true},
		{name: "live sidebar-rust", title: "Sidebar", command: "sidebar-rust", want: false},
		{name: "live sidebar-go", title: "Sidebar", command: "sidebar-go", want: false},
		{name: "claude pane that set its title to Sidebar", title: "Sidebar", command: "2.1.308", want: false},
		{name: "nvim pane that set its title to Sidebar", title: "Sidebar", command: "nvim", want: false},
		{name: "plain shell pane", title: "user@host:~", command: "zsh", want: false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := isZombieSidebar(tt.title, tt.command); got != tt.want {
				t.Errorf("isZombieSidebar(%q, %q) = %v, want %v", tt.title, tt.command, got, tt.want)
			}
		})
	}
}

func TestRestoreGuard(t *testing.T) {
	for _, tc := range []struct {
		name string
		walk func()
	}{
		{"exit", func() { cmdOnExit("", "") }},
		{"sync", syncAllSidebarWidths},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, run := startReloadServer(t)
			t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())
			if _, err := run("new-session", "-d", "-s", "it", "-x", "120", "-y", "30", "sleep 100"); err != nil {
				t.Fatalf("new-session: %v", err)
			}
			if _, err := run("new-window", "-t", "it", "sleep 100"); err != nil {
				t.Fatalf("new-window: %v", err)
			}
			run("select-pane", "-t", "it:1", "-T", "Sidebar")
			windows := func() string {
				out, _ := run("list-windows", "-t", "it", "-F", "#{window_index}")
				return strings.ReplaceAll(out, "\n", " ")
			}

			run("set-option", "-g", "@resurrect_restoring", "1")
			tc.walk()
			if got := windows(); got != "0 1" {
				t.Fatalf("mid-restore windows = %q, want sidebar-only window kept (\"0 1\")", got)
			}

			run("set-option", "-gu", "@resurrect_restoring")
			tc.walk()
			if got := windows(); got != "0" {
				t.Fatalf("after restore windows = %q, want sidebar-only window killed (\"0\")", got)
			}
		})
	}
}
