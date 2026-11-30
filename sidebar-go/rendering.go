package main

import (
	"os/exec"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

// Shared rendering helpers used by the daemon snapshot pipeline (tree.go
// dumpRender) and CLI subcommands (commands.go switchToPane, spinnerFrames).
// Extracted from the deleted bubbletea display code.

var spinnerStyles = [][]rune{
	nil,
	{'✦', '✧', '✶', '✷', '✸', '✹', '✺', '✻'},
	{'⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'},
}

var (
	spinnerFramesInactive = spinnerStyles[2]
)

var spinnerFrames = spinnerFramesInactive

const (
	// cardWalls is the two "│" a card body row is drawn between.
	cardWalls = 2
	// cardGutter is the 1-col prefix (" " or the "▸" cursor) this renderer
	// prepends to every card row. The Rust renderer has no gutter, which is why
	// its drawable width is width-2 where ours is width-3.
	cardGutter = 1
)

// wrapRows re-wraps daemon rows for a concrete width. loadTree emits one row
// per logical field, unwrapped, because the daemon serves clients whose pane
// widths differ. Every renderer wraps for itself; this is the Go one, used by
// --dump-render. The Rust display client mirrors it in ui/wrap.rs — same word
// wrapping, but its lines run one column wider (no gutter), so identical text
// can break one word later there.
func wrapRows(rows []Row, width int) []Row {
	// Drawable columns inside a card: two walls plus the 1-col prefix gutter the
	// renderer prepends to every card row. Wrap to this, not to width — a row
	// wrapped to the card width loses its tail to the wall, with no ellipsis.
	textWidth := width - cardWalls - cardGutter

	out := make([]Row, 0, len(rows))
	for _, row := range rows {
		switch row.Kind {
		case kindIntent:
			body, ok := strings.CutPrefix(row.Text, intentPrefix)
			if !ok {
				// Live job line ("⚡ …"): the age suffix ticks every second, so
				// wrapping it would make the card breathe. Eat the body instead
				// and keep the age — a stuck tool is why the line is there.
				row.Text = truncateJobLine(row.Text, textWidth)
				out = append(out, row)
				continue
			}
			for i, line := range wrapIntent(body, textWidth) {
				cont := row
				if i > 0 {
					// Only the first line carries the card's status metadata —
					// the border label reads it off the leading intent row.
					cont = Row{Kind: kindIntentCont, PaneID: row.PaneID, Session: row.Session, Window: row.Window}
				}
				cont.Text = line
				out = append(out, cont)
			}
		case kindPreview:
			if body, ok := strings.CutPrefix(row.Text, intentPrefix); ok {
				// Demoted task title: keeps the brain glyph and its indent.
				for _, line := range wrapIntent(body, textWidth) {
					next := row
					next.Text = line
					out = append(out, next)
				}
				continue
			}
			body, ok := strings.CutPrefix(row.Text, previewPrefix)
			if !ok {
				out = append(out, row)
				continue
			}
			for _, line := range wrapText(body, textWidth-len([]rune(previewPrefix))) {
				next := row
				next.Text = previewPrefix + line
				out = append(out, next)
			}
		default:
			out = append(out, row)
		}
	}
	return out
}

// truncateJobLine trims a "⚡ body (3s)" line to width cells by eating the
// body, so the age suffix survives. Plain trim for any other line.
func truncateJobLine(text string, width int) string {
	if width <= 0 || lipgloss.Width(text) <= width {
		return text
	}
	cut := strings.LastIndex(text, " (")
	if cut < 0 || !strings.HasPrefix(strings.TrimLeft(text, " "), "⚡") {
		return truncateLine(text, width)
	}
	body, suffix := text[:cut], text[cut:]
	suffixWidth := lipgloss.Width(suffix)
	if suffixWidth+2 >= width {
		return truncateLine(text, width)
	}
	return truncateCells(body, width-suffixWidth-1) + "…" + suffix
}

var beautyBorder = lipgloss.RoundedBorder()

func beautyRunes() (topLeft, topRight, botLeft, botRight, horiz, vert rune) {
	return firstRune(beautyBorder.TopLeft),
		firstRune(beautyBorder.TopRight),
		firstRune(beautyBorder.BottomLeft),
		firstRune(beautyBorder.BottomRight),
		firstRune(beautyBorder.Top),
		firstRune(beautyBorder.Left)
}

func firstRune(s string) rune {
	for _, r := range s {
		return r
	}
	return ' '
}

type borderRunes struct {
	TL, TR, BL, BR rune
	Horiz, Vert    rune
	MidL, MidR     rune
}

var doubleBorderSet = borderRunes{
	TL: '╔', TR: '╗', BL: '╚', BR: '╝',
	Horiz: '═', Vert: '║',
	MidL: '╠', MidR: '╣',
}

var activeBorderSet = doubleBorderSet

func renderRowsBeauty(rows []Row, activePaneID, cursorPaneID string, maxWidth, marqueePhase int, labelReserve map[string]int) []string {
	tl, tr, bl, br, h, v := beautyRunes()
	rendered := make([]string, len(rows))
	for i, row := range rows {
		isActive := false
		switch row.Kind {
		case kindBorderTop, kindBorderMid, kindBorderBot:
			isActive = activePaneID != "" && borderRowPaneID(row, i, rows) == activePaneID
		default:
			isActive = activePaneID != "" && row.PaneID == activePaneID
		}

		ctl, ctr, cbl, cbr, ch, cv := tl, tr, bl, br, h, v
		cmidL, cmidR := '├', '┤'
		if isActive {
			s := activeBorderSet
			ctl, ctr, cbl, cbr, ch, cv = s.TL, s.TR, s.BL, s.BR, s.Horiz, s.Vert
			cmidL, cmidR = s.MidL, s.MidR
		}

		switch row.Kind {
		case kindSpacer:
			rendered[i] = ""
		case kindBorderTop:
			inner := max(0, maxWidth-2)
			text := row.Text
			anchor := ""
			if text != "" && isActive {
				anchor = " ▶ "
				text = strings.TrimLeft(text, " ")
			}
			if text != "" {
				pid := borderRowPaneID(row, i, rows)
				reserve := 0
				if labelReserve != nil {
					reserve = labelReserve[pid]
				}
				slot := inner - reserve - lipgloss.Width(anchor)
				if slot < 8 {
					slot = inner - lipgloss.Width(anchor)
				}
				if slot > 0 && lipgloss.Width(text) > slot {
					text = marqueeWindow(text, slot, marqueePhase)
				}
				body := anchor + text
				fill := max(0, inner-lipgloss.Width(body))
				rendered[i] = string(ctl) + body + strings.Repeat(string(ch), fill) + string(ctr)
			} else {
				rendered[i] = string(ctl) + strings.Repeat(string(ch), inner) + string(ctr)
			}
		case kindBorderMid:
			inner := max(0, maxWidth-2)
			text := row.Text
			if text != "" {
				pid := borderRowPaneID(row, i, rows)
				reserve := 0
				if labelReserve != nil {
					reserve = labelReserve[pid]
				}
				slot := inner - reserve
				if slot < 8 {
					slot = inner
				}
				if slot > 0 && lipgloss.Width(text) > slot {
					text = marqueeWindow(text, slot, marqueePhase)
				}
				fill := max(0, inner-lipgloss.Width(text))
				rendered[i] = string(cmidL) + text + strings.Repeat(string(ch), fill) + string(cmidR)
			} else {
				rendered[i] = string(cmidL) + strings.Repeat(string(ch), inner) + string(cmidR)
			}
		case kindBorderBot:
			rendered[i] = string(cbl) + strings.Repeat(string(ch), max(0, maxWidth-2)) + string(cbr)
		default:
			prefix := " "
			if row.Kind == kindIntent {
				if row.PaneID == cursorPaneID && row.PaneID != activePaneID {
					prefix = "▸"
				}
			}
			if isCardRow(row.Kind) {
				inner := prefix + row.Text
				innerWidth := max(0, maxWidth-2)
				inner = truncateLine(inner, innerWidth)
				padding := max(0, innerWidth-lipgloss.Width(inner))
				rendered[i] = string(cv) + inner + strings.Repeat(" ", padding) + string(cv)
			} else {
				line := prefix + row.Text
				if maxWidth > 0 {
					line = truncateLine(line, maxWidth)
				}
				rendered[i] = line
			}
		}
	}
	return rendered
}

const marqueeSeparator = "   "

func marqueeWindow(text string, slot, phase int) string {
	if slot <= 0 {
		return ""
	}
	runes := []rune(text + marqueeSeparator)
	cycle := len(runes)
	off := ((phase % cycle) + cycle) % cycle
	out := make([]rune, slot)
	for i := 0; i < slot; i++ {
		out[i] = runes[(off+i)%cycle]
	}
	return string(out)
}

func borderRowPaneID(row Row, idx int, rows []Row) string {
	switch row.Kind {
	case kindBorderTop, kindBorderMid:
		for j := idx + 1; j < len(rows); j++ {
			if rows[j].PaneID != "" {
				return rows[j].PaneID
			}
			if !isCardRow(rows[j].Kind) {
				return ""
			}
		}
	case kindBorderBot:
		for j := idx - 1; j >= 0; j-- {
			if rows[j].PaneID != "" {
				return rows[j].PaneID
			}
			if !isCardRow(rows[j].Kind) {
				return ""
			}
		}
	}
	return ""
}

func switchToPane(session, windowID, paneID string) {
	exec.Command(cachedLookPath("tmux"), "switch-client", "-t", session).Run()
	exec.Command(cachedLookPath("tmux"), "select-window", "-t", windowID).Run()
	exec.Command(cachedLookPath("tmux"), "select-pane", "-t", paneID).Run()
}
