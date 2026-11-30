package main

const groupWindowsOption = "@tmux_sidebar_group_windows"

// isGroupWindows checks whether window grouping is active. Reads shared state
// first (daemon pushed); falls back to config default.
func isGroupWindows() bool {
	ss := readSharedState()
	if ss.GroupWindows != nil {
		return *ss.GroupWindows
	}
	return Cfg().Card.GroupWindows
}

func loadGroupWindows() bool {
	raw := tmuxOption(groupWindowsOption)
	return raw != "0"
}

func writeGroupWindowsOption(enabled bool) {
	val := "1"
	if !enabled {
		val = "0"
	}
	runTmux("set-option", "-g", groupWindowsOption, val)
}

func seedGroupWindows() {
	enabled := loadGroupWindows()
	withSharedStateLock(func() {
		s := readSharedState()
		s.GroupWindows = &enabled
		writeSharedState(s)
	})
}

// groupWindowBorders merges borders between consecutive same-window cards.
// Replaces border_bot + border_top pairs with a single border_mid when both
// cards belong to the same tmux window.
func groupWindowBorders(rows []Row) []Row {
	if len(rows) == 0 {
		return rows
	}
	out := make([]Row, 0, len(rows))
	for i := 0; i < len(rows); i++ {
		if rows[i].Kind != kindBorderBot {
			out = append(out, rows[i])
			continue
		}
		// Look ahead: border_bot followed by border_top?
		if i+1 < len(rows) && rows[i+1].Kind == kindBorderTop {
			prevWindow := scanWindowID(rows, i, -1)
			nextWindow := scanWindowID(rows, i+1, +1)
			if prevWindow != "" && prevWindow == nextWindow {
				out = append(out, Row{Kind: kindBorderMid, Text: rows[i+1].Text, Title: rows[i+1].Title})
				i++ // skip the next border_top
				continue
			}
		}
		out = append(out, rows[i])
	}
	return out
}

// scanWindowID finds the Window field from content rows adjacent to a border.
// dir=-1 scans backward (for border_bot), dir=+1 scans forward (for border_top).
func scanWindowID(rows []Row, idx, dir int) string {
	for j := idx + dir; j >= 0 && j < len(rows); j += dir {
		if rows[j].Window != "" {
			return rows[j].Window
		}
		if rows[j].Kind == kindBorderTop || rows[j].Kind == kindBorderBot || rows[j].Kind == kindBorderMid {
			return ""
		}
	}
	return ""
}
