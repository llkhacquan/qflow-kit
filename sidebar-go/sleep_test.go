package main

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestLstartLayoutPadsSingleDigitDay(t *testing.T) {
	got := time.Date(2026, 11, 2, 3, 4, 5, 0, time.UTC).Format(lstartLayout)
	if want := "Mon Nov  2 03:04:05 2026"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestProcLstartMatchesPs(t *testing.T) {
	cmd := exec.Command("ps", "-o", "lstart=", "-p", strconv.Itoa(os.Getpid()))
	cmd.Env = append(os.Environ(), "TZ=UTC", "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		t.Skip("ps unavailable:", err)
	}
	got, err := procLstart(os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	if want := strings.TrimSpace(string(out)); got != want {
		t.Fatalf("procLstart %q != ps %q", got, want)
	}
}

func TestParseSleepOpts(t *testing.T) {
	for _, tc := range []struct {
		args []string
		ok   bool
	}{
		{[]string{"--sid", "a"}, true},
		{[]string{"--sid", "a", "--for", "30m", "--gh", "--pr 12 --until review"}, true},
		{[]string{}, false},
		{[]string{"--sid", "a", "--gh", "--until review"}, false},
		{[]string{"--sid", "a", "extra"}, false},
	} {
		if _, err := parseSleepOpts(tc.args); (err == nil) != tc.ok {
			t.Errorf("%v: err=%v, want ok=%v", tc.args, err, tc.ok)
		}
	}
}

func TestWakePromptCarriesNoPayload(t *testing.T) {
	p := wakePrompt([]string{"message from lead-1"}, "", "/w.md", true, "fix review")
	for _, want := range []string{"[wake] message from lead-1.", "/w.md: read it", "ordinary peer messages", "Neither is the user speaking", "written by you, not the user): fix review"} {
		if !strings.Contains(p, want) {
			t.Errorf("prompt %q lacks %q", p, want)
		}
	}
	if got := wakePrompt([]string{"manual wake"}, "do X", "/w.md", false, "note"); got != "do X" {
		t.Errorf("typed prompt = %q, want the typed text only", got)
	}
	if got := wakePrompt([]string{"manual wake"}, "do X", "/w.md", true, ""); !strings.HasPrefix(got, "do X\n\nWhat arrived") || !strings.Contains(got, "/w.md") {
		t.Errorf("typed prompt with events = %q", got)
	}
	if got := wakePrompt([]string{"timer 30m0s done"}, "", "/w.md", false, ""); strings.Contains(got, "/w.md") {
		t.Errorf("no events but prompt points at the wake file: %q", got)
	}
}

func newTestPeer(t *testing.T) (*sleepPeer, string) {
	t.Helper()
	p, sessions := registerTestPeer(t)
	go p.serve()
	return p, sessions
}

func registerTestPeer(t *testing.T) (*sleepPeer, string) {
	t.Helper()
	sockDir, err := os.MkdirTemp("/tmp", "qs")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(sockDir) })
	sessions := t.TempDir()
	wake := &wakeFile{path: filepath.Join(t.TempDir(), "w.md")}
	p := newSleepPeer("sid-1", "lead-1", "/repo", sessions, sockDir, wake, t.Logf)
	if err := p.register(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { p.unregister(); p.ln.Close() })
	return p, sessions
}

func sendFrames(t *testing.T, sock string, lines ...string) {
	t.Helper()
	c, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	io.WriteString(c, strings.Join(lines, "\n")+"\n")
	c.(*net.UnixConn).CloseWrite()
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	io.ReadAll(c)
}

func userFrame(from, body string) string {
	content := `<cross-session-message from="uds:/tmp/cc-socks/1.sock" from-name="` + from + `" from-mode="prompting">\n` + body + `\n</cross-session-message>`
	b, _ := json.Marshal(map[string]any{
		"msgV": 1, "msg_id": "m1", "type": "user", "priority": "next",
		"message": map[string]any{"role": "user", "content": content},
	})
	return string(b)
}

func TestPeerRegistryEntry(t *testing.T) {
	p, sessions := newTestPeer(t)
	b, err := os.ReadFile(filepath.Join(sessions, strconv.Itoa(os.Getpid())+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var reg map[string]any
	json.Unmarshal(b, &reg)
	start, _ := procLstart(os.Getpid())
	if reg["sessionId"] != "sid-1" || reg["name"] != "lead-1" || reg["status"] != "idle" ||
		reg["messagingSocketPath"] != p.sockPath || reg["procStart"] != start {
		t.Fatalf("registry entry %s", b)
	}
	if _, has := reg["tmux"]; has {
		t.Fatal("registry entry has a tmux field")
	}
	if strings.Contains(string(b), "notify_idle") {
		t.Fatal("registry offers notify_idle")
	}
	kb, err := os.ReadFile(p.keyPath)
	if err != nil {
		t.Fatal(err)
	}
	var key struct{ PeerToken string }
	json.Unmarshal(kb, &key)
	if key.PeerToken != p.token {
		t.Fatalf("key file token %q != %q", key.PeerToken, p.token)
	}
	if fi, _ := os.Stat(p.sockPath); fi.Mode().Perm()&0o077 != 0 {
		t.Fatalf("socket mode %v open to others", fi.Mode().Perm())
	}
}

func TestPeerFrameOnDiskBeforeClose(t *testing.T) {
	p, _ := newTestPeer(t)
	sendFrames(t, p.sockPath, `{"type":"auth","token":"`+p.token+`"}`, userFrame("follower-a", "hello sleeper"))
	b, _ := os.ReadFile(p.wake.path)
	if !strings.Contains(string(b), "hello sleeper") {
		t.Fatalf("wake file after close = %q", b)
	}
	select {
	case f := <-p.frames:
		if f.fromName != "follower-a" {
			t.Fatalf("fromName %q", f.fromName)
		}
	case <-time.After(time.Second):
		t.Fatal("no frame event")
	}
}

func TestPeerBadTokenDropped(t *testing.T) {
	p, _ := newTestPeer(t)
	sendFrames(t, p.sockPath, `{"type":"auth","token":"nope"}`, userFrame("x", "evil"))
	if b, _ := os.ReadFile(p.wake.path); len(b) != 0 {
		t.Fatalf("frame after bad auth saved: %q", b)
	}
}

func TestPeerFromNameFiltered(t *testing.T) {
	p, _ := newTestPeer(t)
	sendFrames(t, p.sockPath, userFrame(`a b; rm -rf`, "hi"))
	select {
	case f := <-p.frames:
		if f.fromName != "" {
			t.Fatalf("unsafe from-name passed: %q", f.fromName)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no frame")
	}
}

func TestPeerUnparsedFrameSavedRaw(t *testing.T) {
	p, _ := newTestPeer(t)
	sendFrames(t, p.sockPath, "not json")
	if b, _ := os.ReadFile(p.wake.path); !strings.Contains(string(b), "not json") {
		t.Fatalf("raw frame not saved: %q", b)
	}
}

func TestPeerDrainTakesBacklog(t *testing.T) {
	p, _ := registerTestPeer(t)
	close(p.served)
	c, err := net.Dial("unix", p.sockPath)
	if err != nil {
		t.Fatal(err)
	}
	p.unregister()
	if _, err := os.Stat(p.sockPath); !os.IsNotExist(err) {
		t.Fatal("socket path still there after unregister")
	}
	done := make(chan struct{})
	go func() { p.drain(300 * time.Millisecond); close(done) }()
	io.WriteString(c, userFrame("f", "late message")+"\n")
	c.(*net.UnixConn).CloseWrite()
	<-done
	c.Close()
	if b, _ := os.ReadFile(p.wake.path); !strings.Contains(string(b), "late message") {
		t.Fatalf("backlog frame lost: %q", b)
	}
}

func TestDropStaleKeepsOthers(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string) {
		os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600)
	}
	write("999999.json", `{"pid":999999,"sessionId":"sid-1","procStart":"x"}`)
	write("999999.abc.key", `{}`)
	write("999998.json", `{"pid":999998,"sessionId":"other","procStart":"x"}`)
	dropStale(dir, "sid-1")
	for name, want := range map[string]bool{"999999.json": false, "999999.abc.key": false, "999998.json": true} {
		_, err := os.Stat(filepath.Join(dir, name))
		if (err == nil) != want {
			t.Errorf("%s exists=%v, want %v", name, err == nil, want)
		}
	}
}

func TestContentTextBlocks(t *testing.T) {
	if got := contentText(json.RawMessage(`[{"type":"text","text":"a"},{"type":"image"},{"type":"text","text":"b"}]`)); got != "ab" {
		t.Fatalf("got %q", got)
	}
}

func TestWatchQuestionsFiresOnNewOpenQuestionOnly(t *testing.T) {
	qdir := t.TempDir()
	board := func(sid string, items ...string) {
		body := `{"items":[` + strings.Join(items, ",") + `]}`
		if err := os.WriteFile(filepath.Join(qdir, sid+".json"), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	board("f1", `{"id":"Q1","status":"open"}`, `{"id":"Q2","status":"answered"}`)
	fired := make(chan string, 4)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go watchQuestions(ctx, qdir, map[string]string{"f1": "task-a", "f2": "task-b"}, 20*time.Millisecond, func(task string) { fired <- task })

	time.Sleep(100 * time.Millisecond)
	select {
	case task := <-fired:
		t.Fatalf("fired on a question open before sleep: %s", task)
	default:
	}
	board("f2", `{"id":"Q1","status":"open"}`)
	select {
	case task := <-fired:
		if task != "task-b" {
			t.Fatalf("task = %q, want task-b", task)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no wake for a new open question")
	}
}

func TestFollowersOfOnlyForTheCurrentLeader(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, ".local", "state", "qrole")
	write := func(kind, name, body string) {
		os.MkdirAll(filepath.Join(dir, kind), 0o700)
		os.WriteFile(filepath.Join(dir, kind, name+".json"), []byte(body), 0o600)
	}
	write("members", "lead", `{"role":"leader","group":"g"}`)
	write("groups", "g", `{"leader_sid":"lead"}`)
	write("members", "f1", `{"role":"follower","group":"g","task":"task-a"}`)
	write("members", "f2", `{"role":"follower","group":"g","task":"bad task; rm"}`)
	write("members", "f3", `{"role":"follower","group":"other","task":"x"}`)
	write("members", "old", `{"role":"leader","group":"g"}`)

	got := followersOf("lead")
	if len(got) != 2 || got["f1"] != "task-a" || got["f2"] != "" {
		t.Fatalf("followersOf(lead) = %v", got)
	}
	if got := followersOf("old"); got != nil {
		t.Fatalf("deposed leader got followers %v", got)
	}
}

func TestSleeperHelperProcess(t *testing.T) {
	if os.Getenv("QFLOW_SLEEPER_HELPER") == "" {
		t.Skip("subprocess of TestSleeperSignalKeepsRecord")
	}
	os.Exit(cmdSleep([]string{"--sid", "sig-test"}))
}

func TestSleeperSignalKeepsRecord(t *testing.T) {
	for _, tc := range []struct {
		sig  syscall.Signal
		keep bool
	}{{syscall.SIGTERM, true}, {syscall.SIGHUP, true}, {syscall.SIGINT, false}} {
		t.Run(tc.sig.String(), func(t *testing.T) {
			home := t.TempDir()
			if err := os.MkdirAll(filepath.Join(home, ".claude", "sessions"), 0o700); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command(os.Args[0], "-test.run=^TestSleeperHelperProcess$")
			cmd.Env = append(os.Environ(), "HOME="+home, "QFLOW_SLEEPER_HELPER=1", "HC_TERMINAL_ID=")
			stdin, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			defer stdin.Close()
			stdout, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			sc := bufio.NewScanner(stdout)
			for sc.Scan() && !strings.Contains(sc.Text(), "z sleeping") {
			}
			go io.Copy(io.Discard, stdout)
			rec := filepath.Join(home, ".local", "state", "qflow", "sleep", "sig-test.json")
			if _, err := os.Stat(rec); err != nil {
				cmd.Process.Kill()
				t.Fatalf("sleeper record missing while asleep: %v", err)
			}
			cmd.Process.Signal(tc.sig)
			if err := cmd.Wait(); err != nil {
				t.Fatalf("sleeper exit: %v", err)
			}
			_, err = os.Stat(rec)
			if kept := err == nil; kept != tc.keep {
				t.Fatalf("record kept = %v after %v, want %v", kept, tc.sig, tc.keep)
			}
		})
	}
}

func TestGHSleepWaitRoutesRepoMode(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	state := filepath.Join(t.TempDir(), "pr-update.json")
	res := runGHSleepWait(ctx, strings.Fields("--repo o/r --until pr-update --no-drafts --state "+state+" --timeout 1800"))
	if _, ok := res.payload.(ghRepoWaitResult); !ok {
		t.Fatalf("payload %T, want ghRepoWaitResult (err %q)", res.payload, res.err)
	}
	if res.status != "error" || res.err != context.Canceled.Error() || res.label != "o/r" || res.cursor != 0 {
		t.Fatalf("got %+v", res)
	}
}
