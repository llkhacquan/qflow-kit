package role

import (
	"cmp"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"qflow/internal/ckcontext"
)

// Entries returns the registry entries of sid, oldest updatedAt first.
func (s Store) Entries(sid string) []ckcontext.SessionEntry {
	files, _ := filepath.Glob(filepath.Join(s.Home, ".claude", "sessions", "*.json"))
	var out []ckcontext.SessionEntry
	for _, f := range files {
		if e := ckcontext.ReadSessionEntry(f); e != nil && e.SessionID == sid {
			out = append(out, *e)
		}
	}
	slices.SortStableFunc(out, func(a, b ckcontext.SessionEntry) int {
		return cmp.Compare(a.UpdatedAt, b.UpdatedAt)
	})
	return out
}

// LiveEntries keeps the entries whose pid is alive and still the same process:
// a reused pid has another start time than the registry's procStart.
func (s Store) LiveEntries(sid string) []ckcontext.SessionEntry {
	var out []ckcontext.SessionEntry
	for _, e := range s.Entries(sid) {
		if e.Pid <= 0 || syscall.Kill(e.Pid, 0) != nil {
			continue
		}
		start, err := ProcStart(e.Pid)
		if err == nil && start == normSpaces(e.ProcStart) {
			out = append(out, e)
		}
	}
	return out
}

func (s Store) IsLive(sid string) bool { return len(s.LiveEntries(sid)) > 0 }

// ProcStart is the process start time in the form of `TZ=UTC ps -o lstart=`
// with runs of spaces squeezed, read by sysctl without a fork.
func ProcStart(pid int) (string, error) {
	kp, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil {
		return "", err
	}
	tv := kp.Proc.P_starttime
	return time.Unix(tv.Sec, 0).UTC().Format("Mon Jan 2 15:04:05 2006"), nil
}

func normSpaces(s string) string { return strings.Join(strings.Fields(s), " ") }
