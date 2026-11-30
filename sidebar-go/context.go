package main

import (
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
	"qflow/internal/ckcontext"
)

type ClaudeContext struct {
	ModelName string
	Effort    string
	Percent   int
	Size      int
}

// formatIntentLine builds the display string for the ephemeral tool intent.
// Example: "⚡ editing handler.ts (2s)"
// Not truncated: the daemon doesn't know the reading client's pane width, so
// the client trims to its own card. Embedded newlines/tabs/CRs in the intent
// body would otherwise break out of the card walls (terminal would soft-wrap),
// so they're collapsed to spaces.
func formatIntentLine(in *ckcontext.Intent) string {
	body := sanitizeIntentBody(toolActivityLabel(in))
	age := time.Since(time.Unix(in.TS, 0))
	return fmt.Sprintf("⚡ %s (%ds)", body, int(age.Seconds()))
}

// sanitizeIntentBody collapses control runes (\n, \r, \t) to spaces so a
// multiline tool intent doesn't wrap past the card walls.
func sanitizeIntentBody(s string) string {
	return strings.Map(func(r rune) rune {
		if r == '\n' || r == '\r' || r == '\t' {
			return ' '
		}
		return r
	}, s)
}

// truncateCells returns s truncated to at most maxCells display cells,
// counted via lipgloss.Width so wide runes (emoji, CJK) consume the right
// number of cells. Stops at a rune boundary — never splits a multi-byte rune.
func truncateCells(s string, maxCells int) string {
	if maxCells <= 0 {
		return ""
	}
	var b strings.Builder
	b.Grow(len(s))
	width := 0
	for _, r := range s {
		w := lipgloss.Width(string(r))
		if width+w > maxCells {
			break
		}
		b.WriteRune(r)
		width += w
	}
	return b.String()
}

// effortGlyph maps effort level strings to compact glyphs.
var effortGlyph = map[string]string{
	"low":    "○",
	"medium": "◐",
	"high":   "●",
	"xhigh":  "◉",
	"max":    "◉",
}

const (
	contextTierYellow = "yellow"
	contextTierRed    = "red"
)

// contextTier is the one context-size rule: the tmux UI, the desktop pane and
// qdesk all draw this value.
func contextTier(used int) string {
	switch {
	case used > 200_000:
		return contextTierRed
	case used > 150_000:
		return contextTierYellow
	default:
		return ""
	}
}

func contextDot(percent, size int) string {
	switch contextTier(size * percent / 100) {
	case contextTierRed:
		return "🔴"
	case contextTierYellow:
		return "🟡"
	default:
		return "🟢"
	}
}

// formatContextLine builds the display string for a card's context row.
// Example: "Opus ● · 🟢 150k/1M"
func formatContextLine(cc *ClaudeContext) string {
	fmtK := func(tokens int) string {
		if tokens >= 1000000 {
			return fmt.Sprintf("%.0fM", float64(tokens)/1e6)
		}
		return fmt.Sprintf("%dk", tokens/1000)
	}
	var model []string
	if cc.ModelName != "" {
		name := cc.ModelName
		if idx := strings.Index(name, " ("); idx > 0 {
			name = name[:idx]
		}
		model = append(model, name)
	}
	if g, ok := effortGlyph[cc.Effort]; ok {
		model = append(model, g)
	}
	used := cc.Size * cc.Percent / 100
	line := fmt.Sprintf("%s %s/%s", contextDot(cc.Percent, cc.Size), fmtK(used), fmtK(cc.Size))
	if len(model) > 0 {
		line = strings.Join(model, " ") + " · " + line
	}
	return line
}

