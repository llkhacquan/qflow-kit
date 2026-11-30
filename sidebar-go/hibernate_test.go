package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"qflow/internal/ckcontext"
	"qflow/internal/role"
)

func TestHibernateGHArgs(t *testing.T) {
	start := time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)
	now := start.Add(15 * time.Minute)
	tests := []struct {
		name string
		cwd  string
		args []string
		want string
		err  string
	}{
		{name: "timeout becomes time left, start time becomes cursor",
			args: []string{"--pr", "12", "--until", "review", "--timeout", "3600"},
			want: "--repo o/w --pr 12 --until review --since 2026-11-29T10:00:00Z --timeout 2700"},
		{name: "own cursor kept",
			args: []string{"--pr", "12", "--since", "1795576068743920010", "--quiet", "30", "--timeout=1800"},
			want: "--repo o/w --pr 12 --since 1795576068743920010 --quiet 30 --timeout 900"},
		{name: "default timeout 600 already spent",
			args: []string{"--pr", "12"},
			err:  "gh-wait ends within a minute"},
		{name: "repo mode keeps its state file, no cursor",
			args: []string{"--repo", "o/r", "--until", "pr-update", "--state", "/s.json", "--timeout", "7200"},
			want: "--repo o/r --until pr-update --state /s.json --timeout 6300"},
		{name: "relative state file pinned to the wait's cwd",
			args: []string{"--repo", "o/r", "--until", "pr-update", "--state=s.json", "--timeout", "7200"},
			want: "--repo o/r --until pr-update --state /w/s.json --timeout 6300"},
		{name: "no repo in args or at cwd",
			cwd:  "/nogit",
			args: []string{"--pr", "12", "--timeout", "3600"},
			err:  `no --repo and no GitHub repo at "/nogit"`},
		{name: "repo mode without a state file",
			args: []string{"--repo", "o/r", "--until", "pr-update", "--timeout", "7200"},
			err:  "--until pr-update without --state: no baseline to resume from"},
		{name: "arg with a space cannot pass through --gh",
			args: []string{"--repo", "o/r x", "--pr", "1", "--timeout", "7200"},
			err:  "gh-wait arg has whitespace; --gh splits on spaces"},
		{name: "args gh-wait itself rejects",
			args: []string{"--pr", "1", "--sha", "abc"},
			err:  "gh-wait args: need exactly one of --pr, --branch, --sha, --run, or --until pr-update"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cwd := tt.cwd
			if cwd == "" {
				cwd = "/w"
			}
			got, err := hibernateGHArgs(ghWaitRecord{Args: tt.args, Cwd: cwd, Since: start.Unix()}, now, hibRepoOf)
			if tt.err != "" {
				if err == nil || err.Error() != tt.err {
					t.Fatalf("err = %v, want %q", err, tt.err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if s := strings.Join(got, " "); s != tt.want {
				t.Fatalf("got  %s\nwant %s", s, tt.want)
			}
			if _, err := parseGHWaitOpts(got); err != nil {
				t.Fatalf("sleeper would reject %v: %v", got, err)
			}
		})
	}
}

func TestShellEvalCmd(t *testing.T) {
	pre := `/bin/bash -c source /x/snapshot.sh 2>/dev/null || true && export A="b"\012: && \builtin shopt -u extglob 2>/dev/null || true && `
	post := ` < /dev/null && pwd -P >| /tmp/claude-dd39-cwd`
	tests := []struct {
		name, args, want string
		ok               bool
	}{
		{"quoted", pre + `eval 'qflow gh-wait --pr 1 --until review'` + post, "qflow gh-wait --pr 1 --until review", true},
		{"quote inside", pre + `eval 'echo '\''hi'\'''` + post, "echo 'hi'", true},
		{"unquoted", pre + `eval /x/poll.sh` + post, "/x/poll.sh", true},
		{"not a tool shell", "/bin/zsh -l", "", false},
	}
	for _, tt := range tests {
		got, ok := shellEvalCmd(tt.args)
		if got != tt.want || ok != tt.ok {
			t.Errorf("%s: got %q %v, want %q %v", tt.name, got, ok, tt.want, tt.ok)
		}
	}
}

func TestTerminalOfEnv(t *testing.T) {
	if term, tmux := terminalOfEnv("claude /follow HOME=/h HC_TERMINAL_ID=t19v TERM=x"); term != "t19v" || tmux {
		t.Errorf("herdr: got %q %v", term, tmux)
	}
	if _, tmux := terminalOfEnv("claude HC_TERMINAL_ID=t1 TMUX=/tmp/tmux-501/default,1,0"); !tmux {
		t.Error("tmux inside herdr must count as tmux")
	}
	if term, tmux := terminalOfEnv("claude HOME=/h"); term != "" || tmux {
		t.Errorf("plain terminal: got %q %v", term, tmux)
	}
}

const hibSID = "11111111-2222-3333-4444-555555555555"

func hibRepoOf(dir string) string {
	if dir == "/w" {
		return "o/w"
	}
	return ""
}

type hibFixture struct {
	h     *hibernator
	entry ckcontext.SessionEntry
	home  string
}

func newHibFixture(t *testing.T) *hibFixture {
	t.Helper()
	home := t.TempDir()
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	f := &hibFixture{home: home, entry: ckcontext.SessionEntry{
		Pid: 100, SessionID: hibSID, Name: "acme-1", Status: "shell",
		ProcStart: "start 100", StatusUpdatedAt: now.Add(-11 * time.Minute).UnixMilli(),
	}}
	f.h = &hibernator{
		home: home, now: func() time.Time { return now }, after: 10 * time.Minute,
		lstart: func(pid int) (string, error) { return fmt.Sprintf("start  %d", pid), nil },
		repoOf: hibRepoOf,
		args: func(pid int) string {
			if pid == 200 {
				return `/bin/bash -c x && eval 'qflow gh-wait --pr 12 --timeout 3600' < /dev/null && pwd -P >| /tmp/c`
			}
			return ""
		},
		env:  func(int) string { return "claude HC_TERMINAL_ID=t5" },
		qdir: filepath.Join(home, "qboard"),
	}
	f.h.setProcs("1 0 launchd\n100 1 claude\n150 100 node\n200 100 /bin/bash\n300 200 qflow\n")
	f.writeRecord(t, 300, []string{"--pr", "12", "--timeout", "3600"})
	return f
}

func (f *hibFixture) writeRecord(t *testing.T, pid int, args []string) {
	t.Helper()
	dir := filepath.Join(f.home, ".local", "state", "qflow", "waits")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	since := f.h.now().Add(-20 * time.Minute).Unix()
	b, _ := json.Marshal(ghWaitRecord{SID: hibSID, Pid: pid, ProcStart: fmt.Sprintf("start %d", pid), Args: args, Cwd: "/w", Since: since})
	if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%s-%d.json", hibSID, pid)), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestHibernateVerdict(t *testing.T) {
	tests := []struct {
		name  string
		setup func(t *testing.T, f *hibFixture)
		why   string
	}{
		{"passes", func(*testing.T, *hibFixture) {}, ""},
		{"claude gone", func(_ *testing.T, f *hibFixture) { f.h.setProcs("1 0 launchd\n") }, "claude not running"},
		{"pid reused", func(_ *testing.T, f *hibFixture) { f.entry.ProcStart = "older" }, "registry entry is for an older process"},
		{"too fresh", func(_ *testing.T, f *hibFixture) {
			f.entry.StatusUpdatedAt = f.h.now().Add(-9 * time.Minute).UnixMilli()
		}, "waiting 9m0s, under 10m0s"},
		{"two shells", func(_ *testing.T, f *hibFixture) {
			f.h.setProcs("100 1 claude\n200 100 /bin/bash\n300 200 qflow\n201 100 /bin/zsh\n")
		}, "2 background shells, want 1"},
		{"no shell", func(_ *testing.T, f *hibFixture) { f.h.setProcs("100 1 claude\n150 100 node\n") }, "0 background shells, want 1"},
		{"shell runs a script", func(_ *testing.T, f *hibFixture) {
			f.h.setProcs("100 1 claude\n200 100 /bin/bash\n300 200 bash\n")
		}, "background shell runs something other than qflow gh-wait"},
		{"qflow but not gh-wait", func(_ *testing.T, f *hibFixture) {
			f.h.setProcs("100 1 claude\n200 100 /bin/bash\n301 200 qflow\n")
		}, "qflow child is not a recorded gh-wait"},
		{"gh-wait chained with more", func(_ *testing.T, f *hibFixture) {
			f.h.args = func(int) string {
				return `bash -c x && eval 'qflow gh-wait --pr 12 --timeout 3600 && make deploy' < /dev/null && pwd -P >| /tmp/c`
			}
		}, "background shell runs more than the gh-wait"},
		{"open board card", func(t *testing.T, f *hibFixture) {
			if err := os.MkdirAll(f.h.qdir, 0o700); err != nil {
				t.Fatal(err)
			}
			b := `{"items":[{"id":"Q1","status":"answered"},{"id":"Q2","status":"open"}]}`
			if err := os.WriteFile(filepath.Join(f.h.qdir, hibSID+".json"), []byte(b), 0o600); err != nil {
				t.Fatal(err)
			}
		}, "open board question Q2"},
		{"tmux", func(_ *testing.T, f *hibFixture) {
			f.h.env = func(int) string { return "claude HC_TERMINAL_ID=t5 TMUX=/s,1,0" }
		}, "not a herdr terminal"},
		{"desktop app", func(_ *testing.T, f *hibFixture) { f.h.env = func(int) string { return "claude" } }, "not a herdr terminal"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newHibFixture(t)
			tt.setup(t, f)
			plan, why := f.h.verdict(f.entry)
			if why != tt.why {
				t.Fatalf("why = %q, want %q", why, tt.why)
			}
			if tt.why != "" {
				return
			}
			want := []string{"sleep", "--terminal", "t5", "--sid", hibSID,
				"--idle-since", fmt.Sprint(f.entry.StatusUpdatedAt),
				"--gh", "--repo o/w --pr 12 --since 2026-11-29T11:40:00Z --timeout 2400", "--prompt", hibernatePrompt(plan.gh)}
			if !slices.Equal(plan.wtArgs(), want) || plan.pid != 100 {
				t.Fatalf("plan = %+v\nargs %q", plan, plan.wtArgs())
			}
		})
	}
}

const hibEmptyPrompt = "⏺ ok\n✻ Brewed for 1s\n" + hibRule + "\n❯ \n" + hibRule + "\n  🤖 Haiku 5.5\n  -- INSERT --\n"

const hibRule = "────────────────────"

func newIdleHibFixture(t *testing.T) *hibFixture {
	t.Helper()
	f := newHibFixture(t)
	f.entry.Status = "idle"
	f.h.setProcs("1 0 launchd\n100 1 claude\n")
	f.h.screen = func(term string) (string, error) {
		if term != "t5" {
			return "", fmt.Errorf("terminal %s", term)
		}
		return hibEmptyPrompt, nil
	}
	f.h.roles = role.Store{Dir: filepath.Join(f.home, "qrole")}
	f.setRole(t, "follower")
	f.writeTranscript(t, filepath.Join("-w", hibSID+".jsonl"), 11*time.Minute)
	return f
}

func (f *hibFixture) setRole(t *testing.T, r string) {
	t.Helper()
	path := f.h.roles.MemberPath(hibSID)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(role.Member{V: 1, Role: r, Group: "g"})
	if err := os.WriteFile(path, b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func (f *hibFixture) writeTranscript(t *testing.T, rel string, age time.Duration) {
	t.Helper()
	path := filepath.Join(f.home, ".claude", "projects", rel)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	at := f.h.now().Add(-age)
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
}

func TestHibernateIdleVerdict(t *testing.T) {
	tests := []struct {
		name  string
		setup func(t *testing.T, f *hibFixture)
		why   string
	}{
		{"passes", func(*testing.T, *hibFixture) {}, ""},
		{"leader", func(t *testing.T, f *hibFixture) { f.setRole(t, "leader") }, "idle and not a follower"},
		{"no role", func(t *testing.T, f *hibFixture) {
			if err := os.Remove(f.h.roles.MemberPath(hibSID)); err != nil {
				t.Fatal(err)
			}
		}, "idle and not a follower"},
		{"too fresh", func(_ *testing.T, f *hibFixture) {
			f.entry.StatusUpdatedAt = f.h.now().Add(-9 * time.Minute).UnixMilli()
		}, "waiting 9m0s, under 10m0s"},
		{"a child process", func(_ *testing.T, f *hibFixture) {
			f.h.setProcs("100 1 claude\n150 100 caffeinate\n")
		}, "idle with 1 child processes"},
		{"no transcript", func(t *testing.T, f *hibFixture) {
			if err := os.RemoveAll(filepath.Join(f.home, ".claude")); err != nil {
				t.Fatal(err)
			}
		}, "no transcript"},
		{"background agent wrote lately", func(t *testing.T, f *hibFixture) {
			f.writeTranscript(t, filepath.Join("-w", hibSID, "subagents", "agent-a1.jsonl"), 2*time.Minute)
		}, "transcript written 2m0s ago, under 10m0s"},
		{"open board card", func(t *testing.T, f *hibFixture) {
			if err := os.MkdirAll(f.h.qdir, 0o700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(f.h.qdir, hibSID+".json"), []byte(`{"items":[{"id":"Q3","status":"open"}]}`), 0o600); err != nil {
				t.Fatal(err)
			}
		}, "open board question Q3"},
		{"tmux", func(_ *testing.T, f *hibFixture) {
			f.h.env = func(int) string { return "claude HC_TERMINAL_ID=t5 TMUX=/s,1,0" }
		}, "not a herdr terminal"},
		{"half-typed prompt", func(_ *testing.T, f *hibFixture) {
			f.h.screen = func(string) (string, error) { return strings.Replace(hibEmptyPrompt, "❯ ", "❯ hello", 1), nil }
		}, "text in the prompt line"},
		{"screen unreadable", func(_ *testing.T, f *hibFixture) {
			f.h.screen = func(string) (string, error) { return "", fmt.Errorf("no terminal") }
		}, "cannot read the terminal screen"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := newIdleHibFixture(t)
			tt.setup(t, f)
			plan, why := f.h.verdict(f.entry)
			if why != tt.why {
				t.Fatalf("why = %q, want %q", why, tt.why)
			}
			if tt.why != "" {
				return
			}
			want := []string{"sleep", "--terminal", "t5", "--sid", hibSID,
				"--idle-since", fmt.Sprint(f.entry.StatusUpdatedAt), "--prompt", hibernateIdlePrompt}
			if !slices.Equal(plan.wtArgs(), want) || plan.record != "" {
				t.Fatalf("plan = %+v\nargs %q", plan, plan.wtArgs())
			}
		})
	}
}

func TestEmptyPromptLine(t *testing.T) {
	tests := []struct {
		name, screen string
		want         bool
	}{
		{"empty", hibEmptyPrompt, true},
		{"draft on the first line", strings.Replace(hibEmptyPrompt, "❯ ", "❯ fix the", 1), false},
		{"draft on a second line", strings.Replace(hibEmptyPrompt, "❯ \n", "❯ \n  more text\n", 1), false},
		{"older prompts above do not count", "❯ old prompt\n⏺ done\n" + hibEmptyPrompt, true},
		{"no input box", "⏺ Do you want to proceed?\n  1. Yes\n", false},
		{"box not closed", "❯ \n", false},
	}
	for _, tt := range tests {
		if got := emptyPromptLine(tt.screen); got != tt.want {
			t.Errorf("%s: got %v, want %v", tt.name, got, tt.want)
		}
	}
}

func TestRunHibernate(t *testing.T) {
	f := newHibFixture(t)
	sessions := filepath.Join(f.home, "sessions")
	if err := os.MkdirAll(sessions, 0o700); err != nil {
		t.Fatal(err)
	}
	write := func(name string, e ckcontext.SessionEntry) {
		b, _ := json.Marshal(e)
		if err := os.WriteFile(filepath.Join(sessions, name), b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("100.json", f.entry)
	busy := f.entry
	busy.Pid, busy.SessionID, busy.Status = 101, "busy-sid", "busy"
	write("101.json", busy)
	state := filepath.Join(f.home, "hibernate.json")

	var slept []hibernatePlan
	sleep := func(p hibernatePlan) error { slept = append(slept, p); return nil }
	var log bytes.Buffer
	runHibernate(f.h, true, sessions, state, &log, sleep)
	if len(slept) != 0 {
		t.Fatal("dry run must not sleep")
	}
	if got := log.String(); !strings.Contains(got, "acme-1 "+hibSID+" would run: wt sleep --terminal t5") || strings.Count(got, "\n") != 1 {
		t.Fatalf("dry-run log:\n%s", got)
	}

	log.Reset()
	runHibernate(f.h, true, sessions, state, &log, sleep)
	if log.Len() != 0 {
		t.Fatalf("an unchanged verdict must not log again:\n%s", log.String())
	}

	runHibernate(f.h, false, sessions, state, &log, sleep)
	if len(slept) != 1 || slept[0].sid != hibSID {
		t.Fatalf("live run slept %+v", slept)
	}
	if !strings.Contains(log.String(), "asleep: wt sleep") {
		t.Fatalf("live log:\n%s", log.String())
	}
	if _, err := os.Stat(slept[0].record); !os.IsNotExist(err) {
		t.Fatalf("gh-wait record must go after a sleep, stat err = %v", err)
	}
}

func TestSleeperStarted(t *testing.T) {
	path := filepath.Join(t.TempDir(), hibSID+".json")
	start, err := procLstart(os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	write := func(rec sleepRecord) {
		b, _ := json.Marshal(rec)
		if err := os.WriteFile(path, b, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if sleeperStarted(path, 100) {
		t.Fatal("no record")
	}
	write(sleepRecord{SID: hibSID, Pid: os.Getpid(), ProcStart: start, Since: 99})
	if sleeperStarted(path, 100) {
		t.Fatal("record older than the wt call")
	}
	write(sleepRecord{SID: hibSID, Pid: os.Getpid(), ProcStart: "Thu Jan  1 00:00:00 1970", Since: 100})
	if sleeperStarted(path, 100) {
		t.Fatal("record of a dead sleeper whose pid was reused")
	}
	write(sleepRecord{SID: hibSID, Pid: os.Getpid(), ProcStart: start, Since: 100})
	if !sleeperStarted(path, 100) {
		t.Fatal("live sleeper")
	}
}
