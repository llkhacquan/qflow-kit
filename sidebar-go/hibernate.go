package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"qflow/internal/ckcontext"
	"qflow/internal/qboard"
	"qflow/internal/role"
)

const hibernateUsage = `usage: qflow hibernate [--dry-run] [--after DUR]

Puts to sleep (wt sleep --terminal) every claude session that has done nothing
but wait on one background qflow gh-wait for DUR (default 10m), and every
follower that has sat idle (turn over, nothing running, empty prompt) for DUR.
Run by the launchd agent dev.qflow.hibernate every minute. --dry-run logs what
it would do.
`

type hibernateOpts struct {
	dry   bool
	after time.Duration
}

func parseHibernateOpts(args []string) (hibernateOpts, error) {
	var o hibernateOpts
	fs := flag.NewFlagSet("hibernate", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	fs.BoolVar(&o.dry, "dry-run", false, "")
	fs.DurationVar(&o.after, "after", 10*time.Minute, "")
	if err := fs.Parse(args); err != nil {
		return o, err
	}
	if fs.NArg() > 0 {
		return o, fmt.Errorf("unexpected argument %q", fs.Arg(0))
	}
	if o.after <= 0 {
		return o, errors.New("--after must be > 0")
	}
	return o, nil
}

type hibernateProc struct {
	ppid int
	comm string
}

type hibernatePlan struct {
	sid, name, terminal string
	pid                 int
	idleSince           int64
	gh                  []string
	record              string
}

func (p hibernatePlan) wtArgs() []string {
	args := []string{"sleep", "--terminal", p.terminal, "--sid", p.sid,
		"--idle-since", strconv.FormatInt(p.idleSince, 10)}
	if p.gh == nil {
		return append(args, "--prompt", hibernateIdlePrompt)
	}
	return append(args, "--gh", strings.Join(p.gh, " "), "--prompt", hibernatePrompt(p.gh))
}

const hibernateIdlePrompt = "qflow hibernate put you to sleep: you sat idle with nothing running. " +
	"Nothing to resume. The wake file says what woke you: handle that, else wait for the user."

func hibernatePrompt(gh []string) string {
	return "qflow hibernate put you to sleep: you only waited on a background `qflow gh-wait " +
		strings.Join(gh, " ") + "` (time left and cursor kept). That background task is gone. " +
		"The wake file says what woke you: if it holds the gh-wait result, go on as if the task had finished; " +
		"if something else woke you, start that gh-wait again in the background after you handle it."
}

type hibernator struct {
	home   string
	repoOf func(dir string) string
	now    func() time.Time
	after  time.Duration
	procs  map[int]hibernateProc
	kids   map[int][]int
	args   func(pid int) string
	env    func(pid int) string
	lstart func(pid int) (string, error)
	screen func(term string) (string, error)
	qdir   string
	roles  role.Store
}

func newHibernator(home string, now func() time.Time, after time.Duration) (*hibernator, error) {
	out, err := exec.Command("ps", "-Axo", "pid=,ppid=,comm=").Output()
	if err != nil {
		return nil, fmt.Errorf("ps: %w", err)
	}
	h := &hibernator{home: home, now: now, after: after, lstart: procLstart, repoOf: cachedGitHubRepo}
	h.setProcs(string(out))
	h.args = func(pid int) string {
		b, _ := exec.Command("ps", "-ww", "-o", "command=", "-p", strconv.Itoa(pid)).Output()
		return string(b)
	}
	h.env = func(pid int) string {
		b, _ := exec.Command("ps", "-E", "-ww", "-o", "command=", "-p", strconv.Itoa(pid)).Output()
		return string(b)
	}
	h.screen = func(term string) (string, error) {
		b, err := exec.Command("hc", "read", term).Output()
		return string(b), err
	}
	if q, err := qboard.StateDir(); err == nil {
		h.qdir = q
	}
	h.roles = role.Store{Dir: filepath.Join(home, ".local", "state", "qrole"), Home: home}
	return h, nil
}

func (h *hibernator) setProcs(ps string) {
	h.procs, h.kids = map[int]hibernateProc{}, map[int][]int{}
	for line := range strings.SplitSeq(ps, "\n") {
		f := strings.Fields(line)
		if len(f) < 3 {
			continue
		}
		pid, err1 := strconv.Atoi(f[0])
		ppid, err2 := strconv.Atoi(f[1])
		if err1 != nil || err2 != nil {
			continue
		}
		h.procs[pid] = hibernateProc{ppid: ppid, comm: filepath.Base(strings.Join(f[2:], " "))}
		h.kids[ppid] = append(h.kids[ppid], pid)
	}
}

func hibernateShell(comm string) bool {
	return slices.Contains([]string{"bash", "zsh", "sh"}, strings.TrimPrefix(comm, "-"))
}

func (h *hibernator) verdict(e ckcontext.SessionEntry) (*hibernatePlan, string) {
	if p, ok := h.procs[e.Pid]; !ok || p.comm != "claude" {
		return nil, "claude not running"
	}
	if st, err := h.lstart(e.Pid); err != nil || normSpaces(st) != normSpaces(e.ProcStart) {
		return nil, "registry entry is for an older process"
	}
	if e.Status == "idle" {
		if m, ok, _ := role.ReadMember(h.roles.MemberPath(e.SessionID)); !ok || m.Role != "follower" {
			return nil, "idle and not a follower"
		}
	}
	idle := h.now().Sub(time.UnixMilli(e.StatusUpdatedAt))
	if idle < h.after {
		return nil, fmt.Sprintf("waiting %s, under %s", idle.Truncate(time.Second), h.after)
	}
	plan := &hibernatePlan{sid: e.SessionID, name: e.Name, pid: e.Pid, idleSince: e.StatusUpdatedAt}
	if e.Status == "idle" {
		if why := h.idleVerdict(e); why != "" {
			return nil, why
		}
	} else if why := h.ghWaitVerdict(e, plan); why != "" {
		return nil, why
	}
	if h.qdir != "" {
		if ids := openQuestions(filepath.Join(h.qdir, e.SessionID+".json")); len(ids) > 0 {
			return nil, "open board question " + strings.Join(ids, ",")
		}
	}
	term, tmux := terminalOfEnv(h.env(e.Pid))
	if tmux || term == "" {
		return nil, "not a herdr terminal"
	}
	plan.terminal = term
	if e.Status == "idle" {
		// a draft in the input line touches no registry field; only the screen shows it
		scr, err := h.screen(term)
		if err != nil {
			return nil, "cannot read the terminal screen"
		}
		if !emptyPromptLine(scr) {
			return nil, "text in the prompt line"
		}
	}
	return plan, ""
}

func (h *hibernator) ghWaitVerdict(e ckcontext.SessionEntry, plan *hibernatePlan) string {
	var shells []int
	for _, k := range h.kids[e.Pid] {
		if hibernateShell(h.procs[k].comm) {
			shells = append(shells, k)
		}
	}
	if len(shells) != 1 {
		return fmt.Sprintf("%d background shells, want 1", len(shells))
	}
	kids := h.kids[shells[0]]
	if len(kids) != 1 || h.procs[kids[0]].comm != "qflow" {
		return "background shell runs something other than qflow gh-wait"
	}
	recPath := filepath.Join(h.home, ".local", "state", "qflow", "waits", fmt.Sprintf("%s-%d.json", e.SessionID, kids[0]))
	rec, err := h.waitRecord(recPath, e.SessionID, kids[0])
	if err != nil {
		return err.Error()
	}
	if cmd, ok := shellEvalCmd(h.args(shells[0])); !ok || cmd != "qflow gh-wait "+strings.Join(rec.Args, " ") {
		return "background shell runs more than the gh-wait"
	}
	gh, err := hibernateGHArgs(rec, h.now(), h.repoOf)
	if err != nil {
		return err.Error()
	}
	plan.gh, plan.record = gh, recPath
	return ""
}

// idleVerdict: a plain idle claude has no child processes (hooks and
// caffeinate show up only around a turn); a background Agent leaves the
// status idle while it writes its own transcript
func (h *hibernator) idleVerdict(e ckcontext.SessionEntry) string {
	if n := len(h.kids[e.Pid]); n > 0 {
		return fmt.Sprintf("idle with %d child processes", n)
	}
	projects := filepath.Join(h.home, ".claude", "projects")
	main, _ := filepath.Glob(filepath.Join(projects, "*", e.SessionID+".jsonl"))
	if len(main) == 0 {
		return "no transcript"
	}
	subs, _ := filepath.Glob(filepath.Join(projects, "*", e.SessionID, "subagents", "*.jsonl"))
	var last time.Time
	for _, p := range append(main, subs...) {
		if st, err := os.Stat(p); err == nil && st.ModTime().After(last) {
			last = st.ModTime()
		}
	}
	if age := h.now().Sub(last); age < h.after {
		return fmt.Sprintf("transcript written %s ago, under %s", age.Truncate(time.Second), h.after)
	}
	return ""
}

// emptyPromptLine finds claude's input box at the bottom of the screen (the
// last `❯` line, closed by a rule of ─) and says whether it holds no text.
// A dim prompt suggestion reads as text: the error goes to "do not sleep".
func emptyPromptLine(screen string) bool {
	lines := strings.Split(screen, "\n")
	at := -1
	for i, l := range lines {
		if strings.HasPrefix(strings.TrimLeft(l, " "), "❯") {
			at = i
		}
	}
	if at < 0 {
		return false
	}
	blank := func(s string) bool { return strings.Trim(s, " \t\u00a0\r") == "" }
	if !blank(strings.TrimPrefix(strings.TrimLeft(lines[at], " "), "❯")) {
		return false
	}
	for _, l := range lines[at+1:] {
		if t := strings.TrimSpace(l); t != "" && strings.Trim(t, "─") == "" {
			return true
		}
		if !blank(l) {
			return false
		}
	}
	return false
}

func (h *hibernator) waitRecord(path, sid string, pid int) (ghWaitRecord, error) {
	var rec ghWaitRecord
	b, err := os.ReadFile(path)
	if err != nil {
		return rec, errors.New("qflow child is not a recorded gh-wait")
	}
	if json.Unmarshal(b, &rec) != nil || rec.SID != sid || rec.Pid != pid {
		return rec, errors.New("gh-wait record unreadable")
	}
	if st, err := h.lstart(pid); err != nil || normSpaces(st) != normSpaces(rec.ProcStart) {
		return rec, errors.New("gh-wait record is for an older process")
	}
	return rec, nil
}

// shellEvalCmd pulls the user command out of a Claude Code Bash tool shell:
// `bash -c <snapshot prelude> && eval '<cmd>' < /dev/null && pwd -P >| <file>`,
// the quotes only when <cmd> needs them
func shellEvalCmd(args string) (string, bool) {
	const end = " < /dev/null && pwd -P"
	i := strings.LastIndex(args, " eval ")
	j := strings.LastIndex(args, end)
	if i < 0 || j < i+len(" eval ") {
		return "", false
	}
	cmd := args[i+len(" eval ") : j]
	if q, ok := strings.CutPrefix(cmd, "'"); ok {
		q, ok = strings.CutSuffix(q, "'")
		if !ok {
			return "", false
		}
		cmd = strings.ReplaceAll(q, `'\''`, `'`)
	}
	return cmd, true
}

// hibernateGHArgs rebuilds the gh-wait flags for the sleeper, which runs in
// another cwd: repo and a relative --state are pinned from the record's cwd
func hibernateGHArgs(rec ghWaitRecord, now time.Time, repoOf func(dir string) string) ([]string, error) {
	o, err := parseGHWaitOpts(rec.Args)
	if err != nil {
		return nil, fmt.Errorf("gh-wait args: %v", err)
	}
	var out []string
	if o.repo == "" {
		r := repoOf(rec.Cwd)
		if r == "" {
			return nil, fmt.Errorf("no --repo and no GitHub repo at %q", rec.Cwd)
		}
		out = append(out, "--repo", r)
	}
	for i := 0; i < len(rec.Args); i++ {
		a := rec.Args[i]
		name, val, eq := strings.Cut(strings.TrimLeft(a, "-"), "=")
		if !strings.HasPrefix(a, "-") || (name != "timeout" && name != "state") {
			out = append(out, a)
			continue
		}
		if !eq && i+1 < len(rec.Args) {
			i++
			val = rec.Args[i]
		}
		if name == "state" {
			if !filepath.IsAbs(val) {
				val = filepath.Join(rec.Cwd, val)
			}
			out = append(out, "--state", val)
		}
	}
	for _, a := range out {
		if strings.ContainsAny(a, " \t\n") {
			return nil, errors.New("gh-wait arg has whitespace; --gh splits on spaces")
		}
	}
	left := time.Duration(o.timeout)*time.Second - now.Sub(time.Unix(rec.Since, 0))
	if left < time.Minute {
		return nil, errors.New("gh-wait ends within a minute")
	}
	if o.repoMode() {
		if o.state == "" {
			return nil, errors.New("--until pr-update without --state: no baseline to resume from")
		}
	} else if o.since == "" {
		out = append(out, "--since", time.Unix(rec.Since, 0).UTC().Format(time.RFC3339))
	}
	return append(out, "--timeout", strconv.Itoa(int(left.Seconds()))), nil
}

func terminalOfEnv(ps string) (term string, tmux bool) {
	for _, f := range strings.Fields(ps) {
		if v, ok := strings.CutPrefix(f, "HC_TERMINAL_ID="); ok {
			term = v
		}
		if strings.HasPrefix(f, "TMUX=") && f != "TMUX=" {
			tmux = true
		}
	}
	return term, tmux
}

func cmdHibernate(args []string) int {
	o, err := parseHibernateOpts(args)
	if errors.Is(err, flag.ErrHelp) {
		fmt.Print(hibernateUsage)
		return 0
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "qflow hibernate:", err)
		return 2
	}
	home, err := os.UserHomeDir()
	if err != nil {
		fmt.Fprintln(os.Stderr, "qflow hibernate:", err)
		return 1
	}
	h, err := newHibernator(home, time.Now, o.after)
	if err != nil {
		fmt.Fprintln(os.Stderr, "qflow hibernate:", err)
		return 1
	}
	runHibernate(h, o.dry, ckcontext.SessionsDir(), filepath.Join(home, ".local", "state", "qflow", "hibernate.json"), os.Stdout, runWTSleep)
	return 0
}

func runWTSleep(p hibernatePlan) error {
	called := time.Now().Unix()
	out, err := exec.Command("wt", p.wtArgs()...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("wt sleep: %v: %s", err, strings.TrimSpace(string(out)))
	}
	if !pollUntil(20*time.Second, func() bool { return !pidAlive(p.pid) }) {
		return fmt.Errorf("claude pid %d still alive 20s after wt sleep", p.pid)
	}
	// qflow sleep waits up to 10s for claude's registry entry to clear before it writes its record
	if !pollUntil(15*time.Second, func() bool { return sleeperStarted(filepath.Join(sleepDir(), p.sid+".json"), called) }) {
		return errors.New("sleeper did not start")
	}
	return nil
}

// sleeperStarted is false for a record a killed sleeper left behind
func sleeperStarted(path string, since int64) bool {
	var rec sleepRecord
	b, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(b, &rec) != nil || rec.Since < since || !pidAlive(rec.Pid) {
		return false
	}
	st, err := procLstart(rec.Pid)
	return err == nil && normSpaces(st) == normSpaces(rec.ProcStart)
}

func pollUntil(d time.Duration, ok func() bool) bool {
	for end := time.Now().Add(d); time.Now().Before(end); time.Sleep(500 * time.Millisecond) {
		if ok() {
			return true
		}
	}
	return false
}

func runHibernate(h *hibernator, dry bool, sessionsDir, statePath string, log io.Writer, sleep func(hibernatePlan) error) {
	last := map[string]string{}
	if b, err := os.ReadFile(statePath); err == nil {
		_ = json.Unmarshal(b, &last)
	}
	seen := map[string]string{}
	stamp := h.now().Format("2006-01-02 15:04:05")
	paths, _ := filepath.Glob(filepath.Join(sessionsDir, "*.json"))
	sort.Strings(paths)
	for _, path := range paths {
		var e ckcontext.SessionEntry
		b, err := os.ReadFile(path)
		if err != nil || json.Unmarshal(b, &e) != nil || (e.Status != "shell" && e.Status != "idle") || e.Headless() || e.SessionID == "" {
			continue
		}
		plan, why := h.verdict(e)
		line := "skip: " + why
		if plan != nil {
			line = "would run: wt " + shellQuoteArgs(plan.wtArgs())
		}
		if plan != nil && !dry {
			if err := sleep(*plan); err != nil {
				line = "failed: " + err.Error()
			} else {
				// the stopped gh-wait leaves its record => rearm-waits would make the resumed claude rerun it
				if plan.record != "" {
					_ = os.Remove(plan.record)
				}
				line = "asleep: wt " + shellQuoteArgs(plan.wtArgs())
			}
		}
		seen[e.SessionID] = line
		if last[e.SessionID] != line {
			fmt.Fprintf(log, "%s %s %s %s\n", stamp, e.Name, e.SessionID, line)
		}
	}
	if b, err := json.Marshal(seen); err == nil {
		_ = os.MkdirAll(filepath.Dir(statePath), 0o700)
		_ = writeFileAtomic(statePath, b)
	}
}

func shellQuoteArgs(args []string) string {
	q := make([]string, len(args))
	for i, a := range args {
		if a != "" && !strings.ContainsAny(a, " \t\n'\"$`\\;&|<>()*?[]#~!{}") {
			q[i] = a
			continue
		}
		q[i] = "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
	}
	return strings.Join(q, " ")
}
