package main

import (
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"testing"
	"time"

	"qflow/internal/sidebarstate"
)

// TestProtocolRoundTrip exercises the wire encode/decode helpers without a
// socket: an envelope written by writeMsg must decode back to the same payload.
func TestProtocolRoundTrip(t *testing.T) {
	cr, cw := net.Pipe()
	defer cr.Close()
	defer cw.Close()

	enc := json.NewEncoder(cw)
	dec := json.NewDecoder(cr)

	want := intentMsg{Action: actionScroll, PaneID: "%7", YOffset: 12, XOffset: 8, Pinned: true}
	go func() { _ = writeMsg(enc, msgIntent, want) }()

	env, err := readEnvelope(dec)
	if err != nil {
		t.Fatalf("readEnvelope: %v", err)
	}
	if env.T != msgIntent {
		t.Fatalf("type = %q, want %q", env.T, msgIntent)
	}
	var got intentMsg
	if err := decodePayload(env, &got); err != nil {
		t.Fatalf("decodePayload: %v", err)
	}
	if got != want {
		t.Fatalf("payload = %+v, want %+v", got, want)
	}
}

// A scroll intent carries the whole viewport (y, x, pinned) because the daemon
// stores it verbatim: a client that sent only y would clear every peer's pan.
func TestApplyIntentScrollStoresViewport(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())
	d := newDaemon()

	d.applyIntent(intentMsg{Action: actionScroll, YOffset: 12, XOffset: 8, Pinned: true})
	s := readSharedState()
	if s.ViewYOffset != 12 || s.ViewXOffset != 8 || !s.ViewPinned {
		t.Fatalf("after scroll: y=%d x=%d pinned=%v, want 12/8/true", s.ViewYOffset, s.ViewXOffset, s.ViewPinned)
	}

	d.applyIntent(intentMsg{Action: actionScroll, YOffset: 12, XOffset: 0, Pinned: false})
	s = readSharedState()
	if s.ViewXOffset != 0 || s.ViewPinned {
		t.Fatalf("after unpin: x=%d pinned=%v, want 0/false", s.ViewXOffset, s.ViewPinned)
	}
}

// TestDaemonHandshake spins up the accept loop on a temp socket (no engine) and
// verifies: a matching-proto client gets welcome{Ok:true} + an initial
// snapshot; a mismatched-proto client gets welcome{Ok:false} and the conn
// closes. State is isolated to a temp dir via TMUX_SIDEBAR_STATE_DIR.
func TestDaemonHandshake(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", dir)

	sock := filepath.Join(dir, "daemon.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	d := newDaemon()
	go d.acceptLoop(ln)

	t.Run("accepted", func(t *testing.T) {
		conn, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
		enc := json.NewEncoder(conn)
		dec := json.NewDecoder(conn)

		if err := writeMsg(enc, msgHello, helloMsg{Proto: protoVersion, PID: 1}); err != nil {
			t.Fatalf("send hello: %v", err)
		}

		welEnv, err := readEnvelope(dec)
		if err != nil || welEnv.T != msgWelcome {
			t.Fatalf("welcome envelope: %v T=%q", err, welEnv.T)
		}
		var wel welcomeMsg
		if err := decodePayload(welEnv, &wel); err != nil {
			t.Fatalf("decode welcome: %v", err)
		}
		if !wel.Ok || wel.Proto != protoVersion {
			t.Fatalf("welcome = %+v, want Ok=true Proto=%d", wel, protoVersion)
		}

		snapEnv, err := readEnvelope(dec)
		if err != nil || snapEnv.T != msgSnapshot {
			t.Fatalf("initial snapshot: %v T=%q", err, snapEnv.T)
		}
		var snap StateSnapshot
		if err := decodePayload(snapEnv, &snap); err != nil {
			t.Fatalf("decode snapshot: %v", err)
		}
	})

	t.Run("proto_mismatch", func(t *testing.T) {
		conn, err := net.Dial("unix", sock)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer conn.Close()
		_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
		enc := json.NewEncoder(conn)
		dec := json.NewDecoder(conn)

		if err := writeMsg(enc, msgHello, helloMsg{Proto: protoVersion + 99, PID: 1}); err != nil {
			t.Fatalf("send hello: %v", err)
		}
		welEnv, err := readEnvelope(dec)
		if err != nil || welEnv.T != msgWelcome {
			t.Fatalf("welcome envelope: %v T=%q", err, welEnv.T)
		}
		var wel welcomeMsg
		if err := decodePayload(welEnv, &wel); err != nil {
			t.Fatalf("decode welcome: %v", err)
		}
		if wel.Ok {
			t.Fatalf("welcome Ok=true on proto mismatch, want false")
		}
	})
}

// TestAwaitBinaryChange verifies the upgrade watcher fires on the atomic-rename
// swap that `make install` performs: writing the watched basename in its dir
// must unblock awaitBinaryChange with true.
func TestAwaitBinaryChange(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "sidebar-go")
	if err := os.WriteFile(bin, []byte("v1"), 0o755); err != nil {
		t.Fatalf("seed binary: %v", err)
	}

	done := make(chan bool, 1)
	go func() { done <- awaitBinaryChange(bin) }()

	// Let the watcher arm before the install-simulating rename.
	time.Sleep(100 * time.Millisecond)
	tmp := bin + ".new"
	if err := os.WriteFile(tmp, []byte("v2"), 0o755); err != nil {
		t.Fatalf("write new: %v", err)
	}
	if err := os.Rename(tmp, bin); err != nil {
		t.Fatalf("rename: %v", err)
	}

	select {
	case ok := <-done:
		if !ok {
			t.Fatal("awaitBinaryChange returned false on install")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("awaitBinaryChange never fired on install")
	}
}

// TestDaemonLockExclusion verifies the flock is exclusive: a second acquire
// while the first is held must fail, and succeed again after release.
func TestDaemonLockExclusion(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", dir)

	lf, ok := acquireDaemonLock()
	if !ok {
		t.Fatal("first acquire failed")
	}
	if _, ok2 := acquireDaemonLock(); ok2 {
		t.Fatal("second acquire succeeded while lock held")
	}
	lf.Close()

	lf2, ok3 := acquireDaemonLock()
	if !ok3 {
		t.Fatal("acquire after release failed")
	}
	lf2.Close()
}

func TestAppendHomebrewPath(t *testing.T) {
	t.Setenv("PATH", "/usr/bin:/usr/local/bin")
	appendHomebrewPath()
	if got, want := os.Getenv("PATH"), "/usr/bin:/usr/local/bin:/opt/homebrew/bin"; got != want {
		t.Errorf("PATH = %q, want %q", got, want)
	}
	t.Setenv("PATH", "")
	appendHomebrewPath()
	if got, want := os.Getenv("PATH"), "/opt/homebrew/bin:/usr/local/bin"; got != want {
		t.Errorf("empty PATH => %q, want %q", got, want)
	}
}

func TestSnapshotFileWrite(t *testing.T) {
	path := filepath.Join(t.TempDir(), "snapshot.json")
	var f snapshotFile
	t0 := time.Unix(1000, 0)
	read := func() snapshotFileDoc {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var doc snapshotFileDoc
		if err := json.Unmarshal(b, &doc); err != nil {
			t.Fatal(err)
		}
		return doc
	}

	payload := []byte(`{"rows":[]}`)
	if err := f.write(path, payload, t0); err != nil {
		t.Fatal(err)
	}
	doc := read()
	if doc.V != protoVersion || doc.TS != t0.UnixMilli() || string(doc.D) != string(payload) {
		t.Fatalf("doc = %+v", doc)
	}

	if err := f.write(path, []byte(`{"rows":[]}`), t0.Add(4*time.Second)); err != nil {
		t.Fatal(err)
	}
	if read().TS != t0.UnixMilli() {
		t.Fatal("unchanged payload rewritten before the heartbeat")
	}

	if err := f.write(path, payload, t0.Add(snapshotHeartbeat)); err != nil {
		t.Fatal(err)
	}
	if got := read().TS; got != t0.Add(snapshotHeartbeat).UnixMilli() {
		t.Fatalf("heartbeat not written: ts %d", got)
	}

	changed := []byte(`{"rows":[1]}`)
	at := t0.Add(snapshotHeartbeat + time.Second)
	if err := f.write(path, changed, at); err != nil {
		t.Fatal(err)
	}
	if doc := read(); string(doc.D) != string(changed) || doc.TS != at.UnixMilli() {
		t.Fatalf("changed payload not written: %+v", doc)
	}
}

func TestSnapshotFileMatchesFrame(t *testing.T) {
	t.Setenv("TMUX_SIDEBAR_STATE_DIR", t.TempDir())
	d := newDaemon()
	d.broadcastNow()
	b, err := os.ReadFile(sidebarstate.SnapshotPath())
	if err != nil {
		t.Fatal(err)
	}
	var doc snapshotFileDoc
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatal(err)
	}
	frame, err := snapshotFrame(doc.D)
	if err != nil {
		t.Fatal(err)
	}
	var env Envelope
	if err := json.Unmarshal(frame, &env); err != nil || env.T != msgSnapshot || string(env.D) != string(doc.D) {
		t.Fatalf("frame %s does not carry the file payload", frame)
	}
	var snap StateSnapshot
	if err := json.Unmarshal(doc.D, &snap); err != nil {
		t.Fatalf("file payload is not a snapshot: %v", err)
	}
}
