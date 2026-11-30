package main

import (
	"fmt"
	"net"
	"net/http"
	_ "net/http/pprof" // registers /debug/pprof/* on http.DefaultServeMux
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"qflow/internal/qboard"
	"qflow/internal/role"
)

// debugLog writes structured debug info to ~/.local/state/tmux-sidebar/debug.log.
// Enabled via SIDEBAR_DEBUG=1 env var. File is truncated at 100KB to prevent unbounded growth.
var (
	debugFile *os.File
	debugMu   sync.Mutex
)

func enableDebugLog() {
	if os.Getenv("SIDEBAR_DEBUG") == "1" || tmuxOption("@tmux_sidebar_debug") == "1" {
		dir := stateDir()
		_ = os.MkdirAll(dir, 0o755)
		debugFile, _ = openLogFile(dir + "/debug.log")
	}
}

func debugLog(format string, args ...any) {
	if debugFile == nil {
		return
	}
	debugMu.Lock()
	// Rotate: truncate if over 100KB
	if info, err := debugFile.Stat(); err == nil && info.Size() > 100*1024 {
		debugFile.Truncate(0)
		debugFile.Seek(0, 0)
	}
	fmt.Fprintf(debugFile, "[%s] %s\n", time.Now().Format("15:04:05.000"), fmt.Sprintf(format, args...))
	debugMu.Unlock()
}

// pprof control: started lazily by SIGUSR1 so already-running sidebars
// can be profiled without restart. Each process binds 127.0.0.1:0 (kernel
// picks a free port — no conflict across N sidebars) and writes the addr
// to a per-pid discovery file.
//
// Activate:    kill -USR1 <pid>
// Discover:    ls ~/.local/state/tmux-sidebar/pprof/
// Profile:     go tool pprof -http=:8080 http://<addr>/debug/pprof/profile?seconds=30
var pprofOnce sync.Once

func startPprof() {
	pprofOnce.Do(func() {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			fmt.Fprintf(os.Stderr, "pprof listen: %v\n", err)
			return
		}
		addr := ln.Addr().String()
		dir := filepath.Join(stateDir(), "pprof")
		os.MkdirAll(dir, 0o755)
		pidFile := filepath.Join(dir, strconv.Itoa(os.Getpid()))
		os.WriteFile(pidFile, []byte(addr+"\n"), 0o644)
		go func() {
			defer os.Remove(pidFile)
			_ = http.Serve(ln, nil)
		}()
		fmt.Fprintf(os.Stderr, "pprof: http://%s/debug/pprof/  pid=%d\n", addr, os.Getpid())
	})
}

// installPprofSignal arms SIGUSR1 to lazy-start pprof. Idempotent — repeated
// signals are no-ops via pprofOnce. SIGUSR1 chosen because it has no default
// terminal-control meaning (unlike SIGINT/TERM/HUP).
func installPprofSignal() {
	ch := make(chan os.Signal, 1)
	signal.Notify(ch, syscall.SIGUSR1)
	go func() {
		for range ch {
			startPprof()
		}
	}()
}

// execSidebarRust execs into the sidebar-rust binary, passing through any
// remaining args. Used by both the `display` subcommand (backward compat)
// and the bare invocation (default case).
func execSidebarRust() {
	rustBin := os.Getenv("HOME") + "/.local/bin/sidebar-rust"
	args := append([]string{"sidebar-rust"}, os.Args[1:]...)
	env := os.Environ()
	if err := syscall.Exec(rustBin, args, env); err != nil {
		fmt.Fprintf(os.Stderr, "sidebar-go: exec sidebar-rust: %v\n", err)
		os.Exit(1)
	}
}

// initLogging sets up file logging for subcommands (tmux run-shell hides stderr).
// Logs go to ~/.local/state/tmux-sidebar/sidebar-go.log with size-capped
// rotation (see logging.go). Each invocation writes a short banner line so
// later debug calls (fmt.Fprintf to os.Stderr) inherit subcommand context.
//
// CRITICAL: redirect fd 2 (not just os.Stderr) via syscall.Dup2 so Go
// runtime panics and any other writer of the underlying stderr descriptor
// land in the log too. Setting `os.Stderr = f` alone only catches code
// that explicitly writes through the *os.File variable; runtime crashes
// go to fd 2 directly, which tmux discards. Without dup2 we got silent
// pane deaths with zero log evidence.
func initLogging() {
	dir := stateDir()
	os.MkdirAll(dir, 0o755)
	f, err := openLogFile(filepath.Join(dir, "sidebar-go.log"))
	if err != nil {
		return
	}
	if err := syscall.Dup2(int(f.Fd()), 2); err != nil {
		// Best-effort — fall back to the Go-level redirect even if dup2 failed.
		_ = err
	}
	os.Stderr = f
	fmt.Fprintf(f, "[%s] sidebar-go %s\n", time.Now().Format("15:04:05"), strings.Join(os.Args[1:], " "))
}

func main() {
	sub := ""
	if len(os.Args) > 1 {
		sub = os.Args[1]
	}

	// Enable file logging for subcommands (not interactive mode). Status-bar
	// feed subcommands (window-name) fire every refresh tick and have no
	// debug value; skipping them keeps the log file usable. See logging.go.
	if sub != "" && sub != "--dump-render" && !noLogSubcommands[sub] {
		initLogging()
	}

	switch sub {
	case "--dump-render":
		dumpRender()
	case "--version":
		fmt.Println(version)
	case "qboard":
		os.Exit(qboard.Main(os.Args[2:], os.Stdout, os.Stderr))
	case "panel":
		os.Exit(qboard.PanelMain(os.Args[2:], os.Stdout, os.Stderr))
	case "progress":
		os.Exit(qboard.ProgressMain(os.Args[2:], os.Stdout, os.Stderr))
	case "role":
		os.Exit(role.Main(os.Args[2:], os.Stdout, os.Stderr))
	case "toggle":
		cmdToggle()
	case "ensure":
		pane, win := argAt(2), argAt(3)
		cmdEnsure(pane, win)
	case "close":
		pane, win := argAt(2), argAt(3)
		cmdClose(pane, win)
	case "on-focus":
		pane, win := argAt(2), argAt(3)
		enableDebugLog()
		cmdOnFocus(pane, win)
	case "on-exit":
		pane, win := argAt(2), argAt(3)
		cmdOnExit(pane, win)
	case "reload":
		os.Exit(cmdReload())
	case "focus":
		cmdFocusSidebar()
	case "init":
		cmdInit()
	case "switch-last":
		cmdSwitchLast()
	case "switch-next":
		cmdSwitchNext()
	case "switch-prev":
		cmdSwitchPrev()
	case "focus-up":
		cmdFocusNav("up")
	case "focus-down":
		cmdFocusNav("down")
	case "window-name":
		cmdWindowName(argAt(2), argAt(3))
	case "serve":
		cmdServe()
	case "gh-wait":
		os.Exit(cmdGHWait(os.Args[2:]))
	case "sleep":
		os.Exit(cmdSleep(os.Args[2:]))
	case "hibernate":
		os.Exit(cmdHibernate(os.Args[2:]))
	case "display":
		execSidebarRust()
	default:
		execSidebarRust()
	}
}

func argAt(i int) string {
	if i < len(os.Args) {
		return os.Args[i]
	}
	return ""
}
