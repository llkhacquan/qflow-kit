package main

import (
	"strings"
	"testing"
)

// clientLines renders test rows in the same wire format tmux -F emits.
func clientLines(rows ...[]string) string {
	out := make([]string, 0, len(rows))
	for _, r := range rows {
		out = append(out, strings.Join(r, tmuxFS))
	}
	return strings.Join(out, "\n")
}

func TestParseAttachedTerminal(t *testing.T) {
	tests := []struct {
		name     string
		raw      string
		want     string
		wantPane string
	}{
		{
			// The live freeze case: one real terminal on @119, three
			// control-mode clients (two orphans + daemon conn) on other
			// windows. Must pick the real terminal's window, ignoring the
			// control clients whose windows are also session-active.
			name: "real terminal wins over control clients",
			raw: clientLines(
				[]string{"1781547602", "0", "@119", "%119", "attached,focused,UTF-8"},
				[]string{"1781417897", "1", "@119", "%119", "attached,focused,control-mode,no-output,UTF-8"},
				[]string{"1781546190", "1", "@117", "%117", "attached,focused,control-mode,no-output,UTF-8"},
			),
			want:     "@119",
			wantPane: "%119",
		},
		{
			name: "most-recently-active terminal wins (multi-monitor)",
			raw: clientLines(
				[]string{"100", "0", "@10", "%10", "attached,focused"},
				[]string{"200", "0", "@20", "%20", "attached,focused"},
			),
			want:     "@20",
			wantPane: "%20",
		},
		{
			// All clients control-mode → no real terminal → caller falls
			// back to the per-session membership self-heal.
			name: "no real terminal returns empty",
			raw: clientLines(
				[]string{"1781417897", "1", "@119", "%119", "attached,control-mode,no-output"},
				[]string{"1781546190", "1", "@117", "%117", "attached,control-mode,no-output"},
			),
			want: "",
		},
		{
			name: "detached terminal ignored",
			raw:  clientLines([]string{"100", "0", "@10", "%10", "UTF-8"}),
			want: "",
		},
		{
			name: "empty input",
			raw:  "",
			want: "",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			pane, window := parseAttachedTerminal(tt.raw)
			if window != tt.want || pane != tt.wantPane {
				t.Errorf("parseAttachedTerminal() = (%q, %q), want (%q, %q)", pane, window, tt.wantPane, tt.want)
			}
		})
	}
}

// A pane title is free text: Claude rewrites it to whatever the user asked for,
// pipes included. Splitting on "|" shifted every field after the title, so the
// window_id read back as a fragment of the title.
func TestTmuxFieldsSurvivePipeInFreeText(t *testing.T) {
	line := strings.Join([]string{"%42", "refactor: split a|b parser", "@7"}, tmuxFS)
	parts := tmuxFields(line, 3)
	if len(parts) != 3 {
		t.Fatalf("got %d fields, want 3: %q", len(parts), parts)
	}
	if parts[0] != "%42" {
		t.Errorf("pane_id = %q, want %%42", parts[0])
	}
	if parts[1] != "refactor: split a|b parser" {
		t.Errorf("pane_title = %q, want the pipe preserved", parts[1])
	}
	if parts[2] != "@7" {
		t.Errorf("window_id = %q, want @7", parts[2])
	}
}

func TestParseAttachedTerminalIgnoresPipeInFlags(t *testing.T) {
	// A "|" anywhere in the line must not shift the window_id field.
	raw := clientLines([]string{"100", "0", "@10", "%10", "attached,focused,a|b"})
	if pane, window := parseAttachedTerminal(raw); pane != "%10" || window != "@10" {
		t.Errorf("parseAttachedTerminal() = (%q, %q), want (%%10, @10)", pane, window)
	}
}
