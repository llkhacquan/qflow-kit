package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func initTestRepo(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", root, "-c", "user.email=t@t", "-c", "user.name=t"}, args...)...)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	run("init", "-q")
	if err := os.WriteFile(filepath.Join(root, "a"), []byte("a"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "a")
	run("commit", "-qm", "init")
	return root
}

func waitDirty(gw *gitDirtyWatcher, root string, within time.Duration) bool {
	deadline := time.Now().Add(within)
	for time.Now().Before(deadline) {
		if gw.IsDirty(root) {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}
	return gw.IsDirty(root)
}

func newTestWatcher(t *testing.T, root string) *gitDirtyWatcher {
	t.Helper()
	gw, err := newGitDirtyWatcher()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { gw.watcher.Close() })
	gw.addRoot(root)
	time.Sleep(100 * time.Millisecond)
	gw.ClearDirty(root)
	return gw
}

func TestGitWatcherIgnoresIndexChmod(t *testing.T) {
	root := initTestRepo(t)
	gw := newTestWatcher(t, root)

	index := filepath.Join(resolveGitDir(root), "index")
	now := time.Now()
	if err := os.Chtimes(index, now, now); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(index, 0o600); err != nil {
		t.Fatal(err)
	}

	if waitDirty(gw, root, 300*time.Millisecond) {
		t.Fatal("attribute-only change on index marked repo dirty")
	}
}

func TestGitWatcherSeesIndexRewrite(t *testing.T) {
	root := initTestRepo(t)
	gw := newTestWatcher(t, root)

	if err := os.WriteFile(filepath.Join(root, "b"), []byte("b"), 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("git", "-C", root, "add", "b").CombinedOutput(); err != nil {
		t.Fatalf("git add: %v\n%s", err, out)
	}

	if !waitDirty(gw, root, 2*time.Second) {
		t.Fatal("git add did not mark repo dirty")
	}
}
