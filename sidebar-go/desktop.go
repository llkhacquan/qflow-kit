package main

import (
	"slices"
	"strings"
)

// DesktopSession is a live Claude session with no tmux pane: the desktop app.
// It is never a Row, so pane-keyed state never sees it.
type DesktopSession struct {
	SessionID   string   `json:"session_id"`
	Title       string   `json:"title,omitempty"`
	Cwd         string   `json:"cwd,omitempty"`
	Status      string   `json:"status,omitempty"`
	Verb        string   `json:"verb,omitempty"`
	Tool        FeedTool `json:"tool"`
	Asking      bool     `json:"asking,omitempty"`
	ContextUsed int      `json:"context_used,omitempty"`
	ContextTier string   `json:"context_tier,omitempty"`
}

// Desktop returns copies of the entries the mod marked as desktop sessions.
func (fw *FeedWatcher) Desktop() []FeedEntry {
	fw.mu.RLock()
	defer fw.mu.RUnlock()
	var out []FeedEntry
	for _, e := range fw.bySession {
		if e.Surface == "desktop" {
			out = append(out, *e)
		}
	}
	return out
}

func desktopSessionsFor(entries []FeedEntry) []DesktopSession {
	var out []DesktopSession
	for i := range entries {
		fe := &entries[i]
		if fe.Status == "ended" || feedSessionDead(fe.SessionID) {
			continue
		}
		status := feedPaneStatus(fe, "", "claude")
		askStatus := status
		if askStatus == "" {
			askStatus = "done"
		}
		_, asking := askState(askStatus, fe.Asked)
		used := feedContextUsed(fe)
		out = append(out, DesktopSession{
			SessionID:   fe.SessionID,
			Title:       fe.Title,
			Cwd:         fe.Cwd,
			Status:      status,
			Verb:        fe.Verb,
			Tool:        fe.Tool,
			Asking:      asking,
			ContextUsed: used,
			ContextTier: contextTier(used),
		})
	}
	slices.SortFunc(out, func(a, b DesktopSession) int { return strings.Compare(a.SessionID, b.SessionID) })
	return out
}

func desktopSessions() []DesktopSession {
	fw := globalFeed.Load()
	if fw == nil {
		return nil
	}
	return desktopSessionsFor(fw.Desktop())
}
