package role

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func tempStore(t *testing.T) Store {
	t.Helper()
	home := t.TempDir()
	return Store{Dir: filepath.Join(home, ".local", "state", "qrole"), Home: home}
}

func TestWriteMemberCASStaleRevFails(t *testing.T) {
	s := tempStore(t)
	path := s.MemberPath("a1")
	if err := WriteMember(path, 0, &Member{V: 1, Role: "leader", Group: "g", Since: 10}); err != nil {
		t.Fatal(err)
	}
	err := WriteMember(path, 0, &Member{V: 1, Role: "follower", Group: "h", Since: 11})
	if !errors.Is(err, ErrChanged) {
		t.Fatalf("stale rev: err = %v, want ErrChanged", err)
	}
	m, ok, err := ReadMember(path)
	if err != nil || !ok || m.Rev != 1 || m.Role != "leader" {
		t.Fatalf("after failed cas: %+v ok=%v err=%v, want rev 1 leader", m, ok, err)
	}
	names, _ := filepath.Glob(filepath.Join(filepath.Dir(path), "*"))
	hidden, _ := filepath.Glob(filepath.Join(filepath.Dir(path), ".*"))
	if len(names) != 2 || len(hidden) != 0 {
		t.Fatalf("dir holds %v %v, want only a1.json and its lock", names, hidden)
	}
}

func TestWriteMemberRaceOneWins(t *testing.T) {
	s := tempStore(t)
	path := s.MemberPath("a1")
	const n = 8
	errs := make([]error, n)
	var wg sync.WaitGroup
	for i := range n {
		wg.Go(func() {
			errs[i] = WriteMember(path, 0, &Member{V: 1, Role: "follower", Group: fmt.Sprint("g", i)})
		})
	}
	wg.Wait()
	won := 0
	for _, err := range errs {
		switch {
		case err == nil:
			won++
		case !errors.Is(err, ErrChanged):
			t.Fatalf("loser err = %v, want ErrChanged", err)
		}
	}
	if won != 1 {
		t.Fatalf("%d writers won, want 1", won)
	}
}

func TestWriteMemberNilDeletes(t *testing.T) {
	s := tempStore(t)
	path := s.MemberPath("a1")
	if err := WriteMember(path, 0, &Member{V: 1, Role: "leader", Group: "g"}); err != nil {
		t.Fatal(err)
	}
	if err := WriteMember(path, 1, nil); err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := ReadMember(path); ok {
		t.Fatal("member file still there after delete")
	}
}

func TestCASLockBusy(t *testing.T) {
	s := tempStore(t)
	path := s.GroupPath("g")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(path+".lock", os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		t.Fatal(err)
	}
	old := lockWait
	lockWait = 100 * time.Millisecond
	defer func() { lockWait = old }()
	err = WriteGroup(path, 0, Group{V: 1, LeaderSID: "a1", Via: "lead"})
	if !errors.Is(err, ErrBusy) {
		t.Fatalf("err = %v, want ErrBusy", err)
	}
	if _, ok, _ := ReadGroup(path); ok {
		t.Fatal("group written while the lock was held")
	}
}

func TestReadCorruptFile(t *testing.T) {
	s := tempStore(t)
	path := s.MemberPath("a1")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("{nope"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ReadMember(path); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("err = %v, want ErrCorrupt", err)
	}
}

func TestProcStartMatchesPs(t *testing.T) {
	pid := os.Getpid()
	got, err := ProcStart(pid)
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("ps", "-o", "lstart=", "-p", strconv.Itoa(pid))
	cmd.Env = append(os.Environ(), "TZ=UTC")
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	if want := normSpaces(string(out)); got != want {
		t.Fatalf("ProcStart = %q, ps lstart = %q", got, want)
	}
}

func writeRegistry(t *testing.T, s Store, pid int, sid, procStart string, updatedAt int64, name string) {
	t.Helper()
	dir := filepath.Join(s.Home, ".claude", "sessions")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	body := fmt.Sprintf(`{"pid":%d,"sessionId":%q,"procStart":%q,"updatedAt":%d,"name":%q}`, pid, sid, procStart, updatedAt, name)
	if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%d.json", pid)), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestLiveEntriesNeedsSameProcess(t *testing.T) {
	s := tempStore(t)
	pid := os.Getpid()
	start, err := ProcStart(pid)
	if err != nil {
		t.Fatal(err)
	}
	writeRegistry(t, s, pid, "live", "  "+strings.Replace(start, " ", "  ", 1), 2, "me")
	writeRegistry(t, s, pid+100000, "gone", start, 1, "dead pid")
	writeRegistry(t, s, 1, "reused", start, 1, "pid reused by launchd")
	if !s.IsLive("live") {
		t.Fatal("own process with padded procStart not live")
	}
	if s.IsLive("gone") || s.IsLive("reused") || s.IsLive("absent") {
		t.Fatal("dead, reused or absent session reported live")
	}
}

// qboard, wt and the sidebar parse these bytes; field order is the wire order
func TestWireFormat(t *testing.T) {
	s := tempStore(t)
	if err := WriteMember(s.MemberPath("b1"), 0, &Member{V: 1, Role: "leader", Group: "g1", Since: 5}); err != nil {
		t.Fatal(err)
	}
	if err := WriteGroup(s.GroupPath("g1"), 0, Group{V: 1, LeaderSID: "b1", Since: 5, Via: "lead"}); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{
		s.MemberPath("b1"): `{"rev":1,"v":1,"role":"leader","group":"g1","since":5}` + "\n",
		s.GroupPath("g1"):  `{"rev":1,"v":1,"leader_sid":"b1","since":5,"via":"lead"}` + "\n",
	} {
		got, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != want {
			t.Fatalf("%s:\ngot:  %s\nwant: %s", filepath.Base(path), got, want)
		}
	}
}

func TestCorruptMemberOfAnotherSessionIsSkippedAndPruned(t *testing.T) {
	s := tempStore(t)
	pid := os.Getpid()
	start, err := ProcStart(pid)
	if err != nil {
		t.Fatal(err)
	}
	writeRegistry(t, s, pid, "lead1", start, 1, "lead-name")
	env := func(k string) string {
		if k == "QROLE_SID" {
			return "lead1"
		}
		return ""
	}
	var out, errOut strings.Builder
	c := &cmd{s: s, out: &out, errOut: &errOut, getenv: env}
	if code := c.run([]string{"lead", "g"}); code != 0 {
		t.Fatalf("lead exit %d: %s", code, errOut.String())
	}
	bad := s.MemberPath("dead1")
	if err := os.WriteFile(bad, []byte("garbage{"), 0o644); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if code := c.run([]string{"ls"}); code != 0 || !strings.Contains(out.String(), "lead-name") {
		t.Fatalf("ls with a corrupt member: exit %d, out %q", code, out.String())
	}
	if code := c.run([]string{"followers"}); code != 0 {
		t.Fatalf("followers with a corrupt member: exit %d: %s", code, errOut.String())
	}
	if _, err := os.Stat(bad); !os.IsNotExist(err) {
		t.Fatalf("corrupt member of a dead session not pruned: %v", err)
	}
}

func TestEmptyMemberFileReadsAsMissing(t *testing.T) {
	s := tempStore(t)
	path := s.MemberPath("a1")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := ReadMember(path); ok || err != nil {
		t.Fatalf("empty file: ok=%v err=%v, want missing", ok, err)
	}
}

type roleEnv struct {
	t   *testing.T
	s   Store
	sid string
}

func (e roleEnv) run(args ...string) (int, string, string) {
	var out, errOut strings.Builder
	c := &cmd{s: e.s, out: &out, errOut: &errOut, getenv: func(k string) string {
		if k == "QROLE_SID" {
			return e.sid
		}
		return ""
	}}
	code := c.run(args)
	return code, out.String(), errOut.String()
}

func (e roleEnv) task(sid string) string {
	e.t.Helper()
	m, _, err := ReadMember(e.s.MemberPath(sid))
	if err != nil {
		e.t.Fatal(err)
	}
	return m.Task
}

func TestFollowTask(t *testing.T) {
	for _, tc := range []struct {
		name string
		runs [][]string
		code int
		want string
	}{
		{"set", [][]string{{"follow", "g", "--task", "t1"}}, 0, "t1"},
		{"task before group", [][]string{{"follow", "--task", "t1", "g"}}, 0, "t1"},
		{"none", [][]string{{"follow", "g"}}, 0, ""},
		{"rerun keeps", [][]string{{"follow", "g", "--task", "t1"}, {"follow", "g"}}, 0, "t1"},
		{"rerun replaces", [][]string{{"follow", "g", "--task", "t1"}, {"follow", "g", "--task", "t2"}}, 0, "t2"},
		{"bad charset", [][]string{{"follow", "g", "--task", "a b"}}, 2, ""},
		{"missing value", [][]string{{"follow", "g", "--task"}}, 2, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := roleEnv{t, tempStore(t), "f1"}
			code := 0
			for _, r := range tc.runs {
				code, _, _ = e.run(r...)
			}
			if code != tc.code {
				t.Fatalf("exit %d, want %d", code, tc.code)
			}
			if got := e.task("f1"); got != tc.want {
				t.Fatalf("task %q, want %q", got, tc.want)
			}
		})
	}
}

func TestTaskWireOmittedWhenEmpty(t *testing.T) {
	e := roleEnv{t, tempStore(t), "f1"}
	e.run("follow", "g")
	b, _ := os.ReadFile(e.s.MemberPath("f1"))
	if strings.Contains(string(b), "task") {
		t.Fatalf("empty task written: %s", b)
	}
}

func TestHandoffCarriesTask(t *testing.T) {
	e := roleEnv{t, tempStore(t), "old"}
	e.run("follow", "g", "--task", "t1")
	if code, _, msg := e.run("handoff", "old", "new"); code != 0 {
		t.Fatalf("handoff exit %d: %s", code, msg)
	}
	if got := e.task("new"); got != "t1" {
		t.Fatalf("new task %q, want t1", got)
	}
}

// the leader runs as this process, the live follower as its parent
func leaderWithLiveFollower(t *testing.T, fsid string, f Member) roleEnv {
	t.Helper()
	s := tempStore(t)
	pid, ppid := os.Getpid(), os.Getppid()
	start, err := ProcStart(pid)
	if err != nil {
		t.Fatal(err)
	}
	pstart, err := ProcStart(ppid)
	if err != nil {
		t.Fatal(err)
	}
	writeRegistry(t, s, pid, "lead1", start, 1, "lead-name")
	writeRegistry(t, s, ppid, fsid, pstart, 1, "live-name")
	if err := WriteMember(s.MemberPath(fsid), 0, &f); err != nil {
		t.Fatal(err)
	}
	e := roleEnv{t, s, "lead1"}
	if code, _, msg := e.run("lead", "g"); code != 0 {
		t.Fatal(msg)
	}
	return e
}

func TestFollowersTaskColumn(t *testing.T) {
	e := leaderWithLiveFollower(t, "fa", Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t1"})
	WriteMember(e.s.MemberPath("fb"), 0, &Member{V: 1, Role: "follower", Group: "g", Since: now()})
	code, out, msg := e.run("followers")
	if code != 0 {
		t.Fatal(msg)
	}
	rows := map[string][]string{}
	for _, l := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
		f := strings.Split(l, "\t")
		if len(f) != 7 {
			t.Fatalf("row %q has %d columns, want 7", l, len(f))
		}
		rows[f[2]] = f
	}
	if rows["fa"][1] != "live" || rows["fa"][5] != "t1" || rows["fb"][5] != "-" {
		t.Fatalf("rows: %v", rows)
	}
}

func TestWho(t *testing.T) {
	e := leaderWithLiveFollower(t, "flive", Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t1"})
	WriteMember(e.s.MemberPath("fdead"), 0, &Member{V: 1, Role: "follower", Group: "g", Since: 1, Task: "t2"})
	WriteMember(e.s.MemberPath("fother"), 0, &Member{V: 1, Role: "follower", Group: "h", Since: 1, Task: "t3"})
	for _, tc := range []struct {
		name string
		args []string
		code int
		out  string
	}{
		{"live default group", []string{"who", "t1"}, 0, "live-name\n"},
		{"live explicit group", []string{"who", "t1", "g"}, 0, "live-name\n"},
		{"dead", []string{"who", "t2"}, 1, ""},
		{"missing", []string{"who", "nope"}, 1, ""},
		{"other group", []string{"who", "t1", "h"}, 1, ""},
		{"bad task", []string{"who", "a b"}, 2, ""},
		{"no args", []string{"who"}, 2, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code, out, _ := e.run(tc.args...)
			if code != tc.code || out != tc.out {
				t.Fatalf("exit %d out %q, want %d %q", code, out, tc.code, tc.out)
			}
		})
	}
}
