package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"
)

func writeAgent(t *testing.T, dir, id, meta string, transcriptAge time.Duration) {
	t.Helper()
	base := filepath.Join(dir, "agent-"+id)
	if err := os.WriteFile(base+".meta.json", []byte(meta), 0o644); err != nil {
		t.Fatal(err)
	}
	if transcriptAge < 0 {
		return
	}
	if err := os.WriteFile(base+".jsonl", []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	mt := time.Now().Add(-transcriptAge)
	if err := os.Chtimes(base+".jsonl", mt, mt); err != nil {
		t.Fatal(err)
	}
}

func TestSubagentMetaCacheRunning(t *testing.T) {
	dir := t.TempDir()
	writeAgent(t, dir, "run", `{"agentType":"general-purpose"}`, time.Minute)
	writeAgent(t, dir, "done", `{"agentType":"Explore","finished":true}`, time.Minute)
	writeAgent(t, dir, "quiet", `{"agentType":"review-bug"}`, subagentTTL+time.Minute)
	writeAgent(t, dir, "nolog", `{"agentType":"tester"}`, -1)
	writeAgent(t, dir, "notype", `{}`, time.Minute)
	writeAgent(t, dir, "bad", `not json`, time.Minute)

	c := &subagentMetaCache{finished: map[string]bool{}}
	got := c.running(dir, time.Now())
	slices.Sort(got)
	if want := []string{"general-purpose", "tester"}; !slices.Equal(got, want) {
		t.Fatalf("running = %v, want %v", got, want)
	}
	if !c.finished[filepath.Join(dir, "agent-done.meta.json")] {
		t.Fatal("finished meta not cached")
	}
}

func TestSubagentMetaCacheSeesFinishLater(t *testing.T) {
	dir := t.TempDir()
	writeAgent(t, dir, "a", `{"agentType":"general-purpose"}`, 0)
	c := &subagentMetaCache{finished: map[string]bool{}}
	if got := c.running(dir, time.Now()); len(got) != 1 {
		t.Fatalf("before finish: %v", got)
	}
	writeAgent(t, dir, "a", `{"agentType":"general-purpose","finished":true}`, 0)
	if got := c.running(dir, time.Now()); got != nil {
		t.Fatalf("after finish: %v", got)
	}
}

func TestSubagentMetaCacheSkipsInterrupted(t *testing.T) {
	dir := t.TempDir()
	writeAgent(t, dir, "stopped", `{"agentType":"Explore"}`, 0)
	writeAgent(t, dir, "resumed", `{"agentType":"tester"}`, 0)
	interrupt := `{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}`
	work := `{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"reading"}]}}`
	write := func(id string, lines ...string) {
		body := ""
		for _, l := range lines {
			body += l + "\n"
		}
		if err := os.WriteFile(filepath.Join(dir, "agent-"+id+".jsonl"), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("stopped", work, interrupt)
	write("resumed", work, interrupt, work)

	c := &subagentMetaCache{finished: map[string]bool{}}
	if got := c.running(dir, time.Now()); !slices.Equal(got, []string{"tester"}) {
		t.Fatalf("running = %v, want [tester]", got)
	}
}

func TestSubagentMetaCacheMissingDir(t *testing.T) {
	c := &subagentMetaCache{finished: map[string]bool{}}
	if got := c.running(filepath.Join(t.TempDir(), "nope"), time.Now()); got != nil {
		t.Fatalf("got %v", got)
	}
}

func TestClaudeProjectSlug(t *testing.T) {
	for in, want := range map[string]string{
		"/home/q/code/qflow":                     "-home-q-code-qflow",
		"/private/tmp/claude-501/-Users-q/x.y_z": "-private-tmp-claude-501--Users-q-x-y-z",
		"/home/q/work/acme/worktree/docs":        "-home-q-work-acme-worktree-docs",
	} {
		if got := claudeProjectSlug(in); got != want {
			t.Errorf("claudeProjectSlug(%q) = %q, want %q", in, got, want)
		}
	}
}

func BenchmarkSubagentMetaCacheRunning(b *testing.B) {
	dir := b.TempDir()
	for i := range 100 {
		id := string(rune('a'+i%26)) + string(rune('a'+i/26))
		meta := `{"agentType":"general-purpose","finished":true}`
		if i == 0 {
			meta = `{"agentType":"general-purpose"}`
		}
		base := filepath.Join(dir, "agent-"+id)
		os.WriteFile(base+".meta.json", []byte(meta), 0o644)
		os.WriteFile(base+".jsonl", []byte("{}\n"), 0o644)
	}
	c := &subagentMetaCache{finished: map[string]bool{}}
	now := time.Now()
	for b.Loop() {
		c.running(dir, now)
	}
}
