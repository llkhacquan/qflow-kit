package role

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"qflow/internal/ckcontext"
)

const usageText = "usage: qflow role lead [group] [--force] | follow <group> [--task <id>] | none [-f] | show | leader | who <task> [group] | followers | stall-wait [--every 1m] [--prompt 10m] [--ask 15m] [--max 2h] | ls [group] | prune | handoff <old> <new>"

// exitError carries the process exit code; an empty msg means the message
// was already printed.
type exitError struct {
	code int
	msg  string
}

func (e exitError) Error() string { return e.msg }

func die(code int, format string, a ...any) error {
	return exitError{code: code, msg: fmt.Sprintf(format, a...)}
}

var errUsage = die(2, "%s", usageText)

type cmd struct {
	s      Store
	out    io.Writer
	errOut io.Writer
	getenv func(string) string
}

// Main runs one role command and returns the exit code: 0 ok, 1 conflict or
// no leader, 2 usage or corrupt state, 3 lock busy, 4 changed under me.
func Main(args []string, stdout, stderr io.Writer) int {
	s, err := DefaultStore()
	if err != nil {
		fmt.Fprintf(stderr, "qflow role: %v\n", err)
		return 2
	}
	c := &cmd{s: s, out: stdout, errOut: stderr, getenv: os.Getenv}
	return c.run(args)
}

func (c *cmd) run(args []string) int {
	err := c.dispatch(args)
	if err == nil {
		return 0
	}
	var ee exitError
	if errors.As(err, &ee) {
		if ee.msg == usageText {
			fmt.Fprintln(c.errOut, ee.msg)
		} else if ee.msg != "" {
			fmt.Fprintf(c.errOut, "qflow role: %s\n", ee.msg)
		}
		return ee.code
	}
	fmt.Fprintf(c.errOut, "qflow role: %v\n", err)
	if errors.Is(err, ErrCorrupt) {
		return 2
	}
	return 1
}

func (c *cmd) dispatch(args []string) error {
	if len(args) == 0 {
		return errUsage
	}
	rest := args[1:]
	switch args[0] {
	case "lead":
		return c.lead(rest)
	case "follow":
		return c.follow(rest)
	case "none":
		return c.none(rest)
	case "show":
		return c.show()
	case "leader":
		return c.leader()
	case "who":
		return c.who(rest)
	case "followers":
		return c.followers()
	case "stall-wait":
		return c.stallWait(rest)
	case "ls":
		return c.ls(rest)
	case "prune":
		c.prune(c.out)
		return nil
	case "handoff":
		return c.handoff(rest)
	}
	return errUsage
}

func now() int64 { return time.Now().Unix() }

// cas prints the bash writer's message for a busy lock or a lost race and
// turns the error into its exit code.
func (c *cmd) cas(err error, quiet bool) error {
	if err == nil {
		return nil
	}
	var ce *CASError
	path := ""
	if errors.As(err, &ce) {
		path = ce.Path
	}
	switch {
	case errors.Is(err, ErrBusy):
		if !quiet {
			fmt.Fprintf(c.errOut, "qflow role: lock busy: %s\n", path)
		}
		return exitError{code: 3}
	case errors.Is(err, ErrChanged):
		if !quiet {
			fmt.Fprintf(c.errOut, "qflow role: %s changed under me, retry\n", path)
		}
		return exitError{code: 4}
	}
	return err
}

func retry(fn func() error) error {
	var err error
	for range 3 {
		err = fn()
		var ee exitError
		if !errors.As(err, &ee) || ee.code != 4 {
			return err
		}
	}
	return err
}

func (c *cmd) callerSID() (string, error) {
	sid := c.getenv("QROLE_SID")
	if sid == "" {
		sid = c.getenv("CLAUDE_CODE_SESSION_ID")
	}
	if sid == "" {
		return "", die(2, "no session id")
	}
	if !ValidName(sid) {
		return "", die(2, "bad session id: %s", sid)
	}
	return sid, nil
}

func validGroup(g string) error {
	if !ValidName(g) {
		return die(2, "bad group name: %s", g)
	}
	return nil
}

func defaultGroup() (string, error) {
	out, err := exec.Command("git", "rev-parse", "--path-format=absolute", "--git-common-dir").Output()
	if err != nil {
		return "", die(2, "not in a git repo, pass a group name")
	}
	return filepath.Base(filepath.Dir(strings.TrimSpace(string(out)))), nil
}

func newest(es []ckcontext.SessionEntry) (ckcontext.SessionEntry, bool) {
	if len(es) == 0 {
		return ckcontext.SessionEntry{}, false
	}
	return es[len(es)-1], true
}

func (c *cmd) leaderName(sid string) string {
	if e, ok := newest(c.s.LiveEntries(sid)); ok && e.Name != "" {
		return e.Name
	}
	return sid
}

func inGrace(g Group) bool { return g.Via == "handoff" && now()-g.Since < 60 }

func (c *cmd) memberFiles() []string {
	files, _ := filepath.Glob(filepath.Join(c.s.Dir, "members", "*.json"))
	return files
}

// one bad file of another session must not break this session's command
func (c *cmd) readMemberOrSkip(path string) (Member, bool) {
	m, _, err := ReadMember(path)
	if err != nil {
		fmt.Fprintf(c.errOut, "qflow role: %v\n", err)
		return m, false
	}
	return m, true
}

func sidOf(path string) string { return strings.TrimSuffix(filepath.Base(path), ".json") }

func (c *cmd) liveFollowers(group string) ([]string, error) {
	var names []string
	for _, f := range c.memberFiles() {
		m, ok := c.readMemberOrSkip(f)
		if !ok {
			continue
		}
		if m.Role != "follower" || m.Group != group {
			continue
		}
		sid := sidOf(f)
		if !c.s.IsLive(sid) {
			continue
		}
		name := sid
		if e, ok := newest(c.s.Entries(sid)); ok && e.Name != "" {
			name = e.Name
		}
		names = append(names, name)
	}
	return names, nil
}

func (c *cmd) clearGroupIf(group, sid string) error {
	gf := c.s.GroupPath(group)
	g, _, err := ReadGroup(gf)
	if err != nil {
		return err
	}
	if g.LeaderSID != sid {
		return nil
	}
	return c.cas(WriteGroup(gf, g.Rev, Group{V: 1, LeaderSID: "", Since: now(), Via: "none"}), false)
}

func (c *cmd) lead(args []string) error {
	c.prune(io.Discard)
	group, force := "", false
	for _, a := range args {
		if a == "--force" {
			force = true
			continue
		}
		if group != "" {
			return errUsage
		}
		group = a
	}
	me, err := c.callerSID()
	if err != nil {
		return err
	}
	mf := c.s.MemberPath(me)
	m, _, err := ReadMember(mf)
	if err != nil {
		return err
	}
	if group == "" {
		if m.Role == "follower" {
			group = m.Group
		} else if group, err = defaultGroup(); err != nil {
			return err
		}
	}
	if err := validGroup(group); err != nil {
		return err
	}
	if m.Role == "follower" && m.Group != group {
		return die(1, "follower of %s, run qflow role none first", m.Group)
	}
	if m.Role == "leader" && m.Group != group && !force {
		old, _, err := ReadGroup(c.s.GroupPath(m.Group))
		if err != nil {
			return err
		}
		if old.LeaderSID == me {
			names, err := c.liveFollowers(m.Group)
			if err != nil {
				return err
			}
			if len(names) > 0 {
				return die(1, "leader of %s with live followers (%s). Switch anyway: qflow role lead %s --force",
					m.Group, strings.Join(names, ", "), group)
			}
		}
	}
	gf := c.s.GroupPath(group)
	g, _, err := ReadGroup(gf)
	if err != nil {
		return err
	}
	leader := g.LeaderSID
	if leader != "" && leader != me && !force && (c.s.IsLive(leader) || inGrace(g)) {
		return die(1, "%s led by %s. Take over: qflow role lead %s --force", group, c.leaderName(leader), group)
	}
	if err := c.cas(WriteGroup(gf, g.Rev, Group{V: 1, LeaderSID: me, Since: now(), Via: "lead"}), false); err != nil {
		return err
	}
	if err := c.cas(WriteMember(mf, m.Rev, &Member{V: 1, Role: "leader", Group: group, Since: now()}), false); err != nil {
		_ = c.clearGroupIf(group, me)
		return err
	}
	if leader != "" && leader != me {
		c.reapOldLeader(leader, group)
	}
	if m.Role == "leader" && m.Group != "" && m.Group != group {
		if err := c.clearGroupIf(m.Group, me); err != nil {
			return err
		}
	}
	fmt.Fprintf(c.out, "leader %s\n", group)
	return nil
}

func (c *cmd) reapOldLeader(sid, group string) {
	of := c.s.MemberPath(sid)
	m, _, err := ReadMember(of)
	if err != nil || m.Role != "leader" || m.Group != group || c.s.IsLive(sid) {
		return
	}
	_ = c.cas(WriteMember(of, m.Rev, nil), true)
}

func (c *cmd) follow(args []string) error {
	group, task := "", ""
	for i := 0; i < len(args); i++ {
		switch {
		case args[i] == "--task" && i+1 < len(args) && task == "":
			i++
			task = args[i]
			if !ValidName(task) {
				return die(2, "bad task id: %s", task)
			}
		case group == "" && !strings.HasPrefix(args[i], "-"):
			group = args[i]
		default:
			return errUsage
		}
	}
	if group == "" {
		return errUsage
	}
	if err := validGroup(group); err != nil {
		return err
	}
	me, err := c.callerSID()
	if err != nil {
		return err
	}
	mf := c.s.MemberPath(me)
	m, _, err := ReadMember(mf)
	if err != nil {
		return err
	}
	if m.Role == "leader" {
		return die(1, "leader of %s, run qflow role none first", m.Group)
	}
	if task == "" {
		task = m.Task
	}
	if err := c.cas(WriteMember(mf, m.Rev, &Member{V: 1, Role: "follower", Group: group, Since: now(), Task: task}), false); err != nil {
		return err
	}
	fmt.Fprintf(c.out, "follower %s\n", group)
	return nil
}

func (c *cmd) doNone(me string, force bool) error {
	mf := c.s.MemberPath(me)
	m, ok, err := ReadMember(mf)
	if err != nil || !ok {
		return err
	}
	if m.Role == "leader" {
		g, _, err := ReadGroup(c.s.GroupPath(m.Group))
		if err != nil {
			return err
		}
		if g.LeaderSID == me {
			if !force {
				names, err := c.liveFollowers(m.Group)
				if err != nil {
					return err
				}
				if len(names) > 0 {
					return die(1, "leader of %s with %d live followers (%s). Leave anyway: qflow role none -f",
						m.Group, len(names), strings.Join(names, ", "))
				}
			}
			if err := c.clearGroupIf(m.Group, me); err != nil {
				return err
			}
		}
	}
	if err := c.cas(WriteMember(mf, m.Rev, nil), false); err != nil {
		return err
	}
	os.Remove(c.s.AskPath(me))
	return nil
}

func (c *cmd) none(args []string) error {
	force := false
	if len(args) > 0 && args[0] == "-f" {
		force = true
		args = args[1:]
	}
	if len(args) != 0 {
		return errUsage
	}
	me, err := c.callerSID()
	if err != nil {
		return err
	}
	if err := retry(func() error { return c.doNone(me, force) }); err != nil {
		return err
	}
	fmt.Fprintln(c.out, "none")
	return nil
}

func (c *cmd) show() error {
	me, err := c.callerSID()
	if err != nil {
		return err
	}
	m, ok, err := ReadMember(c.s.MemberPath(me))
	if err != nil {
		return err
	}
	if !ok {
		fmt.Fprintln(c.out, "none")
		return nil
	}
	fmt.Fprintf(c.out, "%s %s\n", m.Role, m.Group)
	return nil
}

func (c *cmd) leader() error {
	me, err := c.callerSID()
	if err != nil {
		return err
	}
	m, _, err := ReadMember(c.s.MemberPath(me))
	if err != nil {
		return err
	}
	if m.Role != "follower" {
		return die(1, "not a follower")
	}
	wait, err := strconv.Atoi(c.getenv("QROLE_WAIT"))
	if err != nil {
		wait = 30
	}
	gf := c.s.GroupPath(m.Group)
	for i := 0; ; i++ {
		g, _, err := ReadGroup(gf)
		if err != nil {
			return err
		}
		if g.LeaderSID != "" && c.s.IsLive(g.LeaderSID) {
			fmt.Fprintln(c.out, c.leaderName(g.LeaderSID))
			return nil
		}
		if i >= wait*2 {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	return die(1, "group %s has no live leader", m.Group)
}

func (c *cmd) who(args []string) error {
	if len(args) < 1 || len(args) > 2 {
		return errUsage
	}
	task := args[0]
	if !ValidName(task) {
		return die(2, "bad task id: %s", task)
	}
	group := ""
	if len(args) == 2 {
		group = args[1]
	} else {
		me, err := c.callerSID()
		if err != nil {
			return err
		}
		m, _, err := ReadMember(c.s.MemberPath(me))
		if err != nil {
			return err
		}
		group = m.Group
		if group == "" {
			if group, err = defaultGroup(); err != nil {
				return err
			}
		}
	}
	if err := validGroup(group); err != nil {
		return err
	}
	best, bestSince := "", int64(-1)
	for _, f := range c.memberFiles() {
		m, ok := c.readMemberOrSkip(f)
		if !ok || m.Role != "follower" || m.Group != group || m.Task != task {
			continue
		}
		if sid := sidOf(f); c.s.IsLive(sid) && m.Since > bestSince {
			best, bestSince = sid, m.Since
		}
	}
	if best == "" {
		return die(1, "no live follower with task %s in group %s", task, group)
	}
	fmt.Fprintln(c.out, c.leaderName(best))
	return nil
}

func fmtAge(s int64) string {
	s = max(s, 0)
	switch {
	case s < 60:
		return fmt.Sprintf("%ds", s)
	case s < 3600:
		return fmt.Sprintf("%dm", s/60)
	case s < 86400:
		return fmt.Sprintf("%dh", s/3600)
	}
	return fmt.Sprintf("%dd", s/86400)
}

func orDash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

func (c *cmd) ledGroup() (string, error) {
	me, err := c.callerSID()
	if err != nil {
		return "", err
	}
	m, _, err := ReadMember(c.s.MemberPath(me))
	if err != nil {
		return "", err
	}
	if m.Role != "leader" {
		return "", die(1, "not a leader")
	}
	g, _, err := ReadGroup(c.s.GroupPath(m.Group))
	if err != nil {
		return "", err
	}
	if g.LeaderSID != me {
		lead := g.LeaderSID
		if lead == "" {
			lead = "none"
		}
		return "", die(1, "deposed: %s now led by %s", m.Group, c.leaderName(lead))
	}
	return m.Group, nil
}

func (c *cmd) followers() error {
	c.prune(io.Discard)
	group, err := c.ledGroup()
	if err != nil {
		return err
	}
	for _, f := range c.memberFiles() {
		fm, ok := c.readMemberOrSkip(f)
		if !ok {
			continue
		}
		if fm.Role != "follower" || fm.Group != group {
			continue
		}
		sid := sidOf(f)
		e, _ := newest(c.s.Entries(sid))
		state := "dead"
		if c.s.IsLive(sid) {
			state = "live"
		}
		age := "-"
		if e.StatusUpdatedAt > 0 {
			age = fmtAge(now() - e.StatusUpdatedAt/1000)
		}
		ask := ""
		a, _, err := ReadAsk(c.s.AskPath(sid))
		if err != nil {
			return err
		}
		if a.TS > 0 && (e.Status == "waiting" || a.TS > e.StatusUpdatedAt) {
			ask = strings.NewReplacer("\t", " ", "\n", " ").Replace(a.Message)
		}
		name := e.Name
		if name == "" {
			name = sid
		}
		fmt.Fprintf(c.out, "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", name, state, sid, orDash(e.Status), age, orDash(fm.Task), ask)
	}
	return nil
}

func (c *cmd) ls(args []string) error {
	want := ""
	if len(args) > 0 {
		want = args[0]
	}
	if want != "" {
		if err := validGroup(want); err != nil {
			return err
		}
	}
	type row struct{ group, role, name, line string }
	var rows []row
	for _, f := range c.memberFiles() {
		sid := sidOf(f)
		m, ok := c.readMemberOrSkip(f)
		if !ok {
			continue
		}
		if want != "" && m.Group != want {
			continue
		}
		if m.Role == "leader" {
			g, _, err := ReadGroup(c.s.GroupPath(m.Group))
			if err != nil {
				return err
			}
			if g.LeaderSID != sid {
				continue
			}
		}
		e, ok := newest(c.s.LiveEntries(sid))
		if !ok {
			continue
		}
		name := e.Name
		if name == "" {
			name = sid
		}
		rows = append(rows, row{m.Group, m.Role, name,
			fmt.Sprintf("%s\t%s\t%s\t%s\t%s", m.Group, m.Role, name, sid, orDash(e.Status))})
	}
	// same order as `sort -t TAB -k1,1 -k2,2r -k3,3`
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.group != b.group {
			return a.group < b.group
		}
		if a.role != b.role {
			return a.role > b.role
		}
		if a.name != b.name {
			return a.name < b.name
		}
		return a.line < b.line
	})
	for _, r := range rows {
		fmt.Fprintln(c.out, r.line)
	}
	return nil
}

func (c *cmd) prune(out io.Writer) {
	age := int64(604800)
	if v, err := strconv.ParseInt(c.getenv("QROLE_PRUNE_AGE"), 10, 64); err == nil {
		age = v
	}
	leaders := map[string]bool{}
	groups, _ := filepath.Glob(filepath.Join(c.s.Dir, "groups", "*.json"))
	for _, gf := range groups {
		if g, _, err := ReadGroup(gf); err == nil {
			leaders[g.LeaderSID] = true
		}
	}
	for _, f := range c.memberFiles() {
		sid := sidOf(f)
		if leaders[sid] || c.s.IsLive(sid) {
			continue
		}
		m, _, err := ReadMember(f)
		if errors.Is(err, ErrCorrupt) {
			if RemoveCorrupt(f) == nil {
				fmt.Fprintf(out, "pruned %s\n", sid)
			}
			os.Remove(c.s.AskPath(sid))
			continue
		}
		if err != nil || now()-m.Since <= age {
			continue
		}
		if c.cas(WriteMember(f, m.Rev, nil), true) == nil {
			fmt.Fprintf(out, "pruned %s\n", sid)
		}
		os.Remove(c.s.AskPath(sid))
	}
}

func (c *cmd) doHandoff(old, new string) error {
	of, nf := c.s.MemberPath(old), c.s.MemberPath(new)
	om, ok, err := ReadMember(of)
	if err != nil {
		return err
	}
	nm, nok, err := ReadMember(nf)
	if err != nil {
		return err
	}
	if !ok {
		if nok {
			fmt.Fprintf(c.out, "%s %s\n", nm.Role, nm.Group)
		} else {
			fmt.Fprintln(c.out, "none")
		}
		return nil
	}
	if om.Role == "leader" {
		gf := c.s.GroupPath(om.Group)
		g, _, err := ReadGroup(gf)
		if err != nil {
			return err
		}
		switch g.LeaderSID {
		case old:
			if err := c.cas(WriteGroup(gf, g.Rev, Group{V: 1, LeaderSID: new, Since: now(), Via: "handoff"}), false); err != nil {
				return err
			}
		case new:
		default:
			// taken over with --force: the old session no longer leads, so neither does the new one
			if err := c.cas(WriteMember(of, om.Rev, nil), false); err != nil {
				return err
			}
			fmt.Fprintln(c.out, "none")
			return nil
		}
	}
	if err := c.cas(WriteMember(nf, nm.Rev, &Member{V: 1, Role: om.Role, Group: om.Group, Since: now(), Task: om.Task}), false); err != nil {
		return err
	}
	if err := c.cas(WriteMember(of, om.Rev, nil), false); err != nil {
		return err
	}
	os.Remove(c.s.AskPath(old))
	fmt.Fprintf(c.out, "%s %s\n", om.Role, om.Group)
	return nil
}

func (c *cmd) handoff(args []string) error {
	if len(args) != 2 {
		return errUsage
	}
	if !ValidName(args[0]) || !ValidName(args[1]) {
		return die(2, "bad session id")
	}
	return retry(func() error { return c.doHandoff(args[0], args[1]) })
}
