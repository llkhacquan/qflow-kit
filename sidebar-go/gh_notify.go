package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	ghNotifyEvery   = 5 * time.Minute
	ghNotifyBodyMax = 120
)

const (
	ghAlertCIFailed         = "ci_failed"
	ghAlertChangesRequested = "changes_requested"
	ghAlertApproved         = "approved"
	ghAlertMerged           = "merged"
	ghAlertComment          = "comment"
)

func ghAlertKind(ev ghEvent) string {
	switch {
	case ev.Kind == ghKindChecks && ev.To == ghChecksFailed:
		return ghAlertCIFailed
	case ev.Kind == ghKindReview && ev.Type == "changes_requested":
		return ghAlertChangesRequested
	case ev.Kind == ghKindReview && ev.Type == "approved":
		return ghAlertApproved
	case ev.Kind == ghKindState && ev.To == "merged":
		return ghAlertMerged
	case ev.Kind == ghKindComment, ev.Kind == ghKindReview && ev.Body != "":
		return ghAlertComment
	}
	return ""
}

func ghAlertEnabled(cfg GitHubNotifyConfig, kind string) bool {
	switch kind {
	case ghAlertCIFailed:
		return cfg.CIFailed
	case ghAlertChangesRequested:
		return cfg.ChangesRequested
	case ghAlertApproved:
		return cfg.Approved
	case ghAlertMerged:
		return cfg.Merged
	case ghAlertComment:
		return cfg.Comment
	}
	return false
}

func ghAlertText(kind string, ev ghEvent) (title, body string) {
	pr := fmt.Sprintf("%s#%d", ev.Repo, ev.PR)
	switch kind {
	case ghAlertCIFailed:
		return "CI failed: " + pr, strings.Join(ev.Failed, ", ")
	case ghAlertChangesRequested:
		return "Changes requested: " + pr, ev.Author
	case ghAlertApproved:
		return "Approved: " + pr, ev.Author
	case ghAlertMerged:
		return "Merged: " + pr, ev.Branch
	}
	text := strings.Join(strings.Fields(ev.Body), " ")
	if r := []rune(text); len(r) > ghNotifyBodyMax {
		text = string(r[:ghNotifyBodyMax]) + "..."
	}
	return "New comment: " + pr, ev.Author + ": " + text
}

func ghCountsUnread(ev ghEvent) bool {
	return ev.Kind == ghKindComment || ev.Kind == ghKindReview && ev.Body != ""
}

func (p *ghPoller) selfLogin(ctx context.Context) string {
	p.mu.Lock()
	login := p.login
	p.mu.Unlock()
	if login != "" {
		return login
	}
	var u ghUser
	if err := p.getJSON(ctx, "user", &u); err != nil {
		debugLog("gh: user: %v", err)
		return ""
	}
	p.mu.Lock()
	p.login = u.Login
	p.mu.Unlock()
	return u.Login
}

func (p *ghPoller) othersEvents(ctx context.Context, events []ghEvent) []ghEvent {
	if len(events) == 0 {
		return nil
	}
	self := p.selfLogin(ctx)
	out := make([]ghEvent, 0, len(events))
	for _, ev := range events {
		if self != "" && strings.EqualFold(ev.Author, self) {
			continue
		}
		out = append(out, ev)
	}
	return out
}

func (p *ghPoller) alert(events []ghEvent, now time.Time) {
	if p.notify == nil {
		return
	}
	cfg := Cfg().GitHub.Notify
	p.mu.Lock()
	for k, last := range p.alertedAt {
		if now.Sub(last) >= ghNotifyEvery {
			delete(p.alertedAt, k)
		}
	}
	p.mu.Unlock()
	for _, ev := range events {
		kind := ghAlertKind(ev)
		if kind == "" || !ghAlertEnabled(cfg, kind) {
			continue
		}
		key := fmt.Sprintf("%s#%d %s", ev.Repo, ev.PR, kind)
		p.mu.Lock()
		last, seen := p.alertedAt[key]
		fire := !seen || now.Sub(last) >= ghNotifyEvery
		if fire {
			p.alertedAt[key] = now
		}
		p.mu.Unlock()
		if fire {
			title, body := ghAlertText(kind, ev)
			p.notify(title, body, ghAlertURL(ev))
		}
	}
}

func ghAlertURL(ev ghEvent) string {
	if ev.URL != "" {
		return ev.URL
	}
	return fmt.Sprintf("https://github.com/%s/pull/%d", ev.Repo, ev.PR)
}

//go:embed assets/github-mark.png
var ghMarkPNG []byte

var ghMarkPath = sync.OnceValue(func() string {
	path := filepath.Join(stateDir(), "github-mark.png")
	if err := os.WriteFile(path, ghMarkPNG, 0o644); err != nil {
		debugLog("gh: notify icon: %v", err)
		return ""
	}
	return path
})

func ghNotifyMac(title, body, url string) {
	if alerter, err := exec.LookPath("alerter"); err == nil {
		ghNotifyAlerter(alerter, title, body, url)
		return
	}
	ghNotifyOsascript(title, body)
}

func ghAlerterArgs(title, body, icon string) []string {
	if body == "" {
		body = title
	}
	args := []string{"--title=" + title, "--message=" + body, "--timeout=30", "--json"}
	if icon != "" {
		args = append(args, "--app-icon="+icon, "--content-image="+icon)
	}
	return args
}

func ghNotifyAlerter(alerter, title, body, url string) {
	cmd := exec.Command(alerter, ghAlerterArgs(title, body, ghMarkPath())...)
	safeGo("gh.notify", func() {
		out, err := cmd.Output()
		if err != nil {
			debugLog("gh: alerter: %v", err)
			return
		}
		var res struct {
			ActivationType string `json:"activationType"`
		}
		if json.Unmarshal(out, &res) == nil && res.ActivationType == "contentsClicked" && url != "" {
			if err := exec.Command("open", url).Run(); err != nil {
				debugLog("gh: open %s: %v", url, err)
			}
		}
	})
}

func ghNotifyOsascript(title, body string) {
	cmd := exec.Command("osascript",
		"-e", "on run argv",
		"-e", "display notification (item 2 of argv) with title (item 1 of argv)",
		"-e", "end run",
		title, body)
	if err := cmd.Start(); err != nil {
		debugLog("gh: notify: %v", err)
		return
	}
	safeGo("gh.notify", func() { cmd.Wait() })
}
