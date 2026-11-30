package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"testing"
)

func TestMain(m *testing.M) {
	if os.Getenv("QFLOW_TMUX_ISOLATED") == "" {
		os.Exit(rerunTmuxIsolated())
	}
	os.Exit(m.Run())
}

func rerunTmuxIsolated() int {
	cmd := exec.Command("../bin/tests/lib/tmux-isolated", os.Args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	err := cmd.Run()
	var exit *exec.ExitError
	switch {
	case err == nil:
		return 0
	case errors.As(err, &exit) && exit.ExitCode() > 0:
		return exit.ExitCode()
	default:
		fmt.Fprintln(os.Stderr, "tmux-isolated:", err)
		return 1
	}
}
