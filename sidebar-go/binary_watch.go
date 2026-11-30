package main

import (
	"path/filepath"

	"github.com/fsnotify/fsnotify"
)

// binaryPath is the live executable, captured at startup by both the daemon
// (cmdServe) and the display stub (cmdDisplay). The daemon's upgrade watcher
// uses it to detect `make install` rebuilds via fsnotify.
var binaryPath string

// awaitBinaryChange blocks until the atomic-rename swap that `make install`
// performs lands on path, returning true. Returns false on a watcher setup
// error or a closed channel. Used by the daemon's upgrade watcher (daemon.go).
// `go build -o X` writes a temp + renames over X, so we expect a Create or
// Rename event with the basename; macOS FSEvents/kqueue can coalesce that into a
// bare Write, so we catch Write too (the re-exec failure path is the safety net
// if a mid-write slips through).
func awaitBinaryChange(path string) bool {
	if path == "" {
		return false
	}
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return false
	}
	defer w.Close()
	dir, base := filepath.Split(path)
	if err := w.Add(dir); err != nil {
		return false
	}
	for {
		select {
		case ev, ok := <-w.Events:
			if !ok {
				return false
			}
			if filepath.Base(ev.Name) != base {
				continue
			}
			if ev.Has(fsnotify.Create) || ev.Has(fsnotify.Rename) || ev.Has(fsnotify.Write) {
				return true
			}
		case _, ok := <-w.Errors:
			if !ok {
				return false
			}
		}
	}
}
