package main

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"qflow/internal/ckcontext"
)

// sleepPeer poses as an idle Claude Code session on the cross-session
// registry, so SendMessage from any session reaches a sleeping one. The
// receiving side of this protocol is undocumented (read from the 2.1.331
// binary); bin/sleep-peer-check guards it after upgrades.
type sleepPeer struct {
	sid, name, cwd string
	sessionsDir    string
	sockPath       string
	keyPath        string
	regPath        string
	token          string
	wake           *wakeFile
	frames         chan peerFrame
	ln             *net.UnixListener
	served         chan struct{}
	handlers       sync.WaitGroup
	logf           func(string, ...any)
}

type peerFrame struct {
	fromName string
}

// lstartLayout is `TZ=UTC LC_ALL=C ps -o lstart=`: the claude sender
// string-compares procStart against it, and ps pads days 1-9 with a space.
const lstartLayout = "Mon Jan _2 15:04:05 2006"

func procLstart(pid int) (string, error) {
	kp, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil {
		return "", err
	}
	return time.Unix(kp.Proc.P_starttime.Sec, 0).UTC().Format(lstartLayout), nil
}

// peerSockDir mirrors Claude Code: /tmp/cc-socks unless another user owns it
// or it is not a real directory, then a private /tmp/cc-socks-<uid>.
func peerSockDir() (string, error) {
	uid := os.Getuid()
	ok := func(dir string) bool {
		fi, err := os.Lstat(dir)
		if errors.Is(err, fs.ErrNotExist) {
			return os.Mkdir(dir, 0o700) == nil
		}
		if err != nil || !fi.IsDir() {
			return false
		}
		st, isSys := fi.Sys().(*syscall.Stat_t)
		return isSys && int(st.Uid) == uid
	}
	for _, dir := range []string{"/tmp/cc-socks", "/tmp/cc-socks-" + strconv.Itoa(uid)} {
		if ok(dir) {
			return dir, nil
		}
	}
	return "", errors.New("no usable socket dir under /tmp")
}

func newSleepPeer(sid, name, cwd, sessionsDir, sockDir string, wake *wakeFile, logf func(string, ...any)) *sleepPeer {
	pid := os.Getpid()
	sock := filepath.Join(sockDir, strconv.Itoa(pid)+".sock")
	sum := sha256.Sum256([]byte(sock))
	return &sleepPeer{
		sid: sid, name: name, cwd: cwd,
		sessionsDir: sessionsDir,
		sockPath:    sock,
		keyPath:     filepath.Join(sessionsDir, fmt.Sprintf("%d.%s.key", pid, hex.EncodeToString(sum[:]))),
		regPath:     filepath.Join(sessionsDir, strconv.Itoa(pid)+".json"),
		wake:        wake,
		frames:      make(chan peerFrame, 16),
		served:      make(chan struct{}),
		logf:        logf,
	}
}

func liveOwners(sessionsDir, sid string) []int {
	files, _ := filepath.Glob(filepath.Join(sessionsDir, "*.json"))
	var out []int
	for _, f := range files {
		e := ckcontext.ReadSessionEntry(f)
		if e == nil || e.SessionID != sid || e.Pid == os.Getpid() || e.Pid <= 0 {
			continue
		}
		if syscall.Kill(e.Pid, 0) != nil {
			continue
		}
		if start, err := procLstart(e.Pid); err == nil && normSpaces(start) == normSpaces(e.ProcStart) {
			out = append(out, e.Pid)
		}
	}
	return out
}

// dropStale removes dead entries of sid (a SIGKILLed claude leaves its record
// and key behind) so the name has one owner.
func dropStale(sessionsDir, sid string) {
	live := map[int]bool{}
	for _, p := range liveOwners(sessionsDir, sid) {
		live[p] = true
	}
	files, _ := filepath.Glob(filepath.Join(sessionsDir, "*.json"))
	for _, f := range files {
		e := ckcontext.ReadSessionEntry(f)
		if e == nil || e.SessionID != sid || e.Pid == os.Getpid() || live[e.Pid] {
			continue
		}
		os.Remove(f)
		keys, _ := filepath.Glob(filepath.Join(sessionsDir, strconv.Itoa(e.Pid)+".*.key"))
		for _, k := range keys {
			os.Remove(k)
		}
	}
}

func (p *sleepPeer) register() error {
	pid := os.Getpid()
	start, err := procLstart(pid)
	if err != nil {
		return err
	}
	tok := make([]byte, 16)
	if _, err := rand.Read(tok); err != nil {
		return err
	}
	p.token = hex.EncodeToString(tok)

	old := syscall.Umask(0o077)
	os.Remove(p.sockPath)
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: p.sockPath, Net: "unix"})
	syscall.Umask(old)
	if err != nil {
		return err
	}
	ln.SetUnlinkOnClose(false)
	p.ln = ln

	key, _ := json.Marshal(map[string]any{"peerToken": p.token, "procStart": start, "pidDomain": "darwin"})
	if err := writeFileAtomic(p.keyPath, key); err != nil {
		p.unregister()
		return err
	}
	now := time.Now().UnixMilli()
	// no `tmux` field: sidebar-go would take the pane for a live claude.
	// no `notify_idle` feature: a sleeper never sends the idle notice.
	reg, _ := json.Marshal(map[string]any{
		"pid": pid, "sessionId": p.sid, "cwd": p.cwd, "name": p.name,
		"startedAt": now, "procStart": start, "peerProtocol": 1,
		"peerFeatures": []string{"reply_across_default_dirs"},
		"kind":         "interactive", "entrypoint": "cli", "pidDomain": "darwin",
		"messagingSocketPath": p.sockPath, "status": "idle",
		"updatedAt": now, "statusUpdatedAt": now,
	})
	if err := writeFileAtomic(p.regPath, reg); err != nil {
		p.unregister()
		return err
	}
	return nil
}

func writeFileAtomic(path string, b []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func (p *sleepPeer) serve() {
	defer close(p.served)
	for {
		c, err := p.ln.AcceptUnix()
		if err != nil {
			return
		}
		p.handlers.Go(func() { p.handle(c) })
	}
}

// unregister hides the session from senders. The listener stays open so
// drain can still take connections already in the backlog.
func (p *sleepPeer) unregister() {
	os.Remove(p.regPath)
	os.Remove(p.keyPath)
	os.Remove(p.sockPath)
}

// drain stops serve, then takes what is left in the backlog after
// unregister, then closes.
func (p *sleepPeer) drain(idle time.Duration) {
	if p.ln == nil {
		return
	}
	p.ln.SetDeadline(time.Now())
	<-p.served
	for {
		p.ln.SetDeadline(time.Now().Add(idle))
		c, err := p.ln.AcceptUnix()
		if err != nil {
			break
		}
		p.handlers.Go(func() { p.handle(c) })
	}
	p.handlers.Wait()
	p.ln.Close()
}

var fromNameRE = regexp.MustCompile(`from-name="([^"]*)"`)

// handle reads one sender connection: optional auth line, then frames. Each
// user frame is on disk before the connection closes, since the sender counts
// a clean close as delivered.
func (p *sleepPeer) handle(c *net.UnixConn) {
	defer c.Close()
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	sc := bufio.NewScanner(c)
	sc.Buffer(make([]byte, 64*1024), 8*1024*1024)
	first := true
	for sc.Scan() {
		line := sc.Bytes()
		var f struct {
			Type    string `json:"type"`
			Token   string `json:"token"`
			Action  string `json:"action"`
			Message struct {
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if err := json.Unmarshal(line, &f); err != nil {
			p.save("unparsed frame", string(line), "")
			continue
		}
		isFirst := first
		first = false
		switch f.Type {
		case "auth":
			if !isFirst || subtle.ConstantTimeCompare([]byte(f.Token), []byte(p.token)) != 1 {
				p.logf("peer: bad auth, connection dropped")
				return
			}
		case "user":
			text := contentText(f.Message.Content)
			name := ""
			if m := fromNameRE.FindStringSubmatch(text); m != nil && nameRE.MatchString(m[1]) {
				name = m[1]
			}
			p.save("message", text, name)
		case "control":
			p.logf("peer: control frame %q ignored", f.Action)
		default:
			p.logf("peer: frame type %q ignored", f.Type)
		}
	}
}

var nameRE = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)

func contentText(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var blocks []struct {
		Type, Text string
	}
	if json.Unmarshal(raw, &blocks) == nil {
		out := ""
		for _, b := range blocks {
			if b.Type == "text" {
				out += b.Text
			}
		}
		return out
	}
	return string(raw)
}

func (p *sleepPeer) save(kind, body, fromName string) {
	if err := p.wake.add(kind, body); err != nil {
		p.logf("peer: wake file write failed: %v", err)
	}
	select {
	case p.frames <- peerFrame{fromName: fromName}:
	default:
	}
}
