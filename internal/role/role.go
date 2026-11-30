// Package role reads and writes the lead/follow state under
// $HOME/.local/state/qrole. The file format is the contract: qboard, wt and the
// sidebar read these files directly.
package role

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

var (
	ErrCorrupt = errors.New("corrupt state file")
	ErrBusy    = errors.New("lock busy")
	ErrChanged = errors.New("changed under me, retry")
)

var nameRE = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

func ValidName(s string) bool { return nameRE.MatchString(s) }

// field order is the wire order: rev first, as the bash writer emits it
type Member struct {
	Rev   int    `json:"rev"`
	V     int    `json:"v"`
	Role  string `json:"role"`
	Group string `json:"group"`
	Since int64  `json:"since"`
	Task  string `json:"task,omitempty"`
}

type Group struct {
	Rev       int    `json:"rev"`
	V         int    `json:"v"`
	LeaderSID string `json:"leader_sid"`
	Since     int64  `json:"since"`
	Via       string `json:"via"`
}

// Ask is written by the follower-ask-record hook; TS is unix millis.
type Ask struct {
	TS      int64  `json:"ts"`
	Type    string `json:"type"`
	Message string `json:"message"`
}

type Store struct {
	Dir  string
	Home string
}

func DefaultStore() (Store, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Store{}, err
	}
	return Store{Dir: filepath.Join(home, ".local", "state", "qrole"), Home: home}, nil
}

func (s Store) MemberPath(sid string) string {
	return filepath.Join(s.Dir, "members", sid+".json")
}

func (s Store) GroupPath(group string) string {
	return filepath.Join(s.Dir, "groups", group+".json")
}

func (s Store) AskPath(sid string) string {
	return filepath.Join(s.Dir, "asks", sid+".json")
}

// readJSON returns ok=false for a missing file and ErrCorrupt for one that
// does not parse.
func readJSON(path string, v any) (ok bool, err error) {
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	// a crash between create and rename can leave 0 bytes; bash reads that as empty fields
	if len(bytes.TrimSpace(b)) == 0 {
		return false, nil
	}
	if err := json.Unmarshal(b, v); err != nil {
		return false, fmt.Errorf("%w: %s", ErrCorrupt, path)
	}
	return true, nil
}

func ReadMember(path string) (m Member, ok bool, err error) {
	ok, err = readJSON(path, &m)
	return m, ok, err
}

func ReadGroup(path string) (g Group, ok bool, err error) {
	ok, err = readJSON(path, &g)
	return g, ok, err
}

func ReadAsk(path string) (a Ask, ok bool, err error) {
	ok, err = readJSON(path, &a)
	return a, ok, err
}

func currentRev(path string) (int, error) {
	var r struct {
		Rev int `json:"rev"`
	}
	_, err := readJSON(path, &r)
	return r.Rev, err
}

// lockWait matches the bash writer's `flock -w 3`.
var lockWait = 3 * time.Second

// casWrite replaces path with body (or deletes it when body is nil) only if
// the file's rev still equals expected, under a flock on <path>.lock.
func casWrite(path string, expected int, body []byte) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp := ""
	if body != nil {
		tmp = filepath.Join(dir, fmt.Sprintf(".%s.tmp.%d", filepath.Base(path), os.Getpid()))
		if err := os.WriteFile(tmp, append(body, '\n'), 0o644); err != nil {
			os.Remove(tmp)
			return err
		}
	}
	err := underLock(path+".lock", func() error {
		rev, err := currentRev(path)
		if err != nil {
			return err
		}
		if rev != expected {
			return ErrChanged
		}
		if tmp != "" {
			return os.Rename(tmp, path)
		}
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	})
	if err != nil && tmp != "" {
		os.Remove(tmp)
	}
	if errors.Is(err, ErrBusy) || errors.Is(err, ErrChanged) {
		return &CASError{Err: err, Path: path}
	}
	return err
}

type CASError struct {
	Err  error
	Path string
}

func (e *CASError) Error() string { return e.Err.Error() + ": " + e.Path }
func (e *CASError) Unwrap() error { return e.Err }

// RemoveCorrupt deletes path if it still does not parse once the lock is held.
func RemoveCorrupt(path string) error {
	return underLock(path+".lock", func() error {
		var v map[string]any
		if _, err := readJSON(path, &v); !errors.Is(err, ErrCorrupt) {
			return err
		}
		return os.Remove(path)
	})
}

func underLock(lockPath string, fn func() error) error {
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	deadline := time.Now().Add(lockWait)
	for {
		err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			break
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			return err
		}
		if time.Now().After(deadline) {
			return ErrBusy
		}
		time.Sleep(20 * time.Millisecond)
	}
	defer syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
	return fn()
}

func marshalCompact(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return bytes.TrimRight(buf.Bytes(), "\n"), nil
}

// WriteMember stores m with rev expected+1; m == nil deletes the file.
func WriteMember(path string, expected int, m *Member) error {
	if m == nil {
		return casWrite(path, expected, nil)
	}
	c := *m
	c.Rev = expected + 1
	b, err := marshalCompact(c)
	if err != nil {
		return err
	}
	return casWrite(path, expected, b)
}

func WriteGroup(path string, expected int, g Group) error {
	g.Rev = expected + 1
	b, err := marshalCompact(g)
	if err != nil {
		return err
	}
	return casWrite(path, expected, b)
}
