package main

import (
	"testing"
	"time"
)

func TestRespawnAllowedStopsCrashLoop(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	state := ""
	for i := 1; i <= respawnMax; i++ {
		ok, next := respawnAllowed(state, now)
		if !ok {
			t.Fatalf("death %d: want respawn", i)
		}
		state = next
	}
	if ok, _ := respawnAllowed(state, now.Add(time.Second)); ok {
		t.Fatalf("death %d within %s: want no respawn", respawnMax+1, respawnWindow)
	}
}

func TestRespawnAllowedResetsAfterWindow(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	state := ""
	for i := 0; i < respawnMax+2; i++ {
		_, state = respawnAllowed(state, now)
	}
	ok, next := respawnAllowed(state, now.Add(respawnWindow+time.Second))
	if !ok || next != "1000061 1" {
		t.Fatalf("after window: ok=%v next=%q, want true \"1000061 1\"", ok, next)
	}
}

func TestRespawnAllowedBadStateStartsFresh(t *testing.T) {
	ok, next := respawnAllowed("garbage", time.Unix(5, 0))
	if !ok || next != "5 1" {
		t.Fatalf("ok=%v next=%q", ok, next)
	}
}
