package main

import (
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

func TestWrapRowsSplitsTitleAndKeepsStatusOnLeader(t *testing.T) {
	row := Row{
		Kind:   kindIntent,
		Text:   intentPrefix + "alpha bravo charlie delta echo foxtrot",
		PaneID: "%1",
		Status: "running",
		Verb:   "Crafting",
	}
	got := wrapRows([]Row{row}, 24)
	if len(got) < 2 {
		t.Fatalf("expected the title to wrap, got %d row(s)", len(got))
	}
	if got[0].Kind != kindIntent || got[0].Status != "running" || got[0].Verb != "Crafting" {
		t.Errorf("leader row lost its status metadata: %+v", got[0])
	}
	if got[1].Kind != kindIntentCont {
		t.Errorf("continuation kind = %q, want %q", got[1].Kind, kindIntentCont)
	}
	if got[1].Status != "" {
		t.Errorf("continuation row carries status %q; the border label would read it twice", got[1].Status)
	}
	if got[1].PaneID != "%1" {
		t.Errorf("continuation lost its pane id: %+v", got[1])
	}
	for _, r := range got {
		// 24 is the card width; the walls and the prefix gutter eat three of it.
		if want := 24 - cardWalls - cardGutter; lipgloss.Width(r.Text) > want {
			t.Errorf("row %q is %d cells wide, want <= %d", r.Text, lipgloss.Width(r.Text), want)
		}
	}
}

func TestWrapRowsKeepsSaturatedTitleInsideTheGutter(t *testing.T) {
	// Every line here fills the old (wrong) budget exactly, so a title wrapped to
	// the card width would lose its tail to the wall with no ellipsis to show it.
	const width = 20
	row := Row{Kind: kindIntent, Text: intentPrefix + "aaaa bbbb cccc dddd eeee", PaneID: "%1"}
	got := wrapRows([]Row{row}, width)
	if len(got) < 2 {
		t.Fatalf("expected the title to wrap, got %d row(s)", len(got))
	}
	for _, r := range got {
		if want := width - cardWalls - cardGutter; lipgloss.Width(r.Text) > want {
			t.Errorf("row %q is %d cells wide, want <= %d", r.Text, lipgloss.Width(r.Text), want)
		}
	}
}

func TestWrapRowsMeasuresWideRunesByDisplayWidth(t *testing.T) {
	// Each CJK rune draws two columns. Counting runes instead of columns let a
	// title pack twice its budget onto one line and run off under the wall.
	const width = 24
	row := Row{Kind: kindIntent, Text: intentPrefix + "修复 侧边栏 换行 的 宽度 问题", PaneID: "%1"}
	for _, r := range wrapRows([]Row{row}, width) {
		if want := width - cardWalls - cardGutter; lipgloss.Width(r.Text) > want {
			t.Errorf("row %q is %d cells wide, want <= %d", r.Text, lipgloss.Width(r.Text), want)
		}
	}
}

func TestTruncateLineCountsColumnsNotRunes(t *testing.T) {
	// A single unbreakable wide-rune word never reaches the wrapper's word loop,
	// so truncateLine is the last clamp before the card wall.
	got := truncateLine("修复侧边栏换行", 8)
	if w := lipgloss.Width(got); w > 8 {
		t.Errorf("truncateLine(...) = %q, %d cells wide, want <= 8", got, w)
	}
	if !strings.HasSuffix(got, "…") {
		t.Errorf("truncateLine(...) = %q, want an ellipsis marking the cut", got)
	}
}

func TestTruncateLineDropsAStraddlingWideRune(t *testing.T) {
	// Budget 4 = ellipsis + 3 columns, but each rune is 2 wide. The third column
	// cannot hold half a rune, so it stays blank rather than overflow.
	got := truncateLine("修复侧边栏", 4)
	if w := lipgloss.Width(got); w > 4 {
		t.Errorf("truncateLine(...) = %q, %d cells wide, want <= 4", got, w)
	}
}

func TestWrapRowsTruncatesJobLineAndKeepsItsAge(t *testing.T) {
	// The "⚡ …" line ends in a ticking "(Ns)" suffix. Wrapping it would grow
	// and shrink the card every second, so the body is trimmed instead.
	row := Row{Kind: kindIntent, Text: previewPrefix + "⚡ editing a very long file name indeed (3s)", PaneID: "%1"}
	got := wrapRows([]Row{row}, 20)
	if len(got) != 1 {
		t.Fatalf("job line wrapped: %+v", got)
	}
	if !strings.HasSuffix(got[0].Text, " (3s)") || !strings.Contains(got[0].Text, "…") {
		t.Errorf("job line %q lost its age or its ellipsis", got[0].Text)
	}
	if w := lipgloss.Width(got[0].Text); w > 18 {
		t.Errorf("job line %q is %d cells wide, want <= 18", got[0].Text, w)
	}
}

func TestWrapRowsKeepsTheHeadOfAWaitingLine(t *testing.T) {
	row := Row{Kind: kindIntent, Text: previewPrefix + "⏳ Wait for PR #123 (approval from reviewers)", PaneID: "%1"}
	got := wrapRows([]Row{row}, 30)
	if len(got) != 1 || !strings.Contains(got[0].Text, "PR #123") || !strings.HasSuffix(got[0].Text, "…") {
		t.Fatalf("waiting line %+v lost its head or was not trimmed", got)
	}
}

func TestWrapRowsLeavesShortJobLineAlone(t *testing.T) {
	row := Row{Kind: kindIntent, Text: previewPrefix + "⚡ grep (1s)", PaneID: "%1"}
	got := wrapRows([]Row{row}, 40)
	if len(got) != 1 || got[0].Text != row.Text {
		t.Fatalf("short job line was rewritten: %+v", got)
	}
}

func TestWrapRowsPreviewStopsShortOfTheWall(t *testing.T) {
	row := Row{Kind: kindPreview, Text: previewPrefix + "alpha bravo charlie delta", PaneID: "%1"}
	got := wrapRows([]Row{row}, 20)
	if len(got) < 2 {
		t.Fatalf("expected the preview to wrap, got %d row(s)", len(got))
	}
	for _, r := range got {
		if r.Kind != kindPreview {
			t.Errorf("kind = %q, want %q", r.Kind, kindPreview)
		}
		if !strings.HasPrefix(r.Text, previewPrefix) {
			t.Errorf("row %q lost its indent", r.Text)
		}
		if w := lipgloss.Width(r.Text); w > 18 {
			t.Errorf("row %q is %d cells wide, want <= 18", r.Text, w)
		}
	}
}

func TestWrapRowsDemotedTitleKeepsBrainIndent(t *testing.T) {
	row := Row{Kind: kindPreview, Text: intentPrefix + "alpha bravo charlie delta", PaneID: "%1"}
	got := wrapRows([]Row{row}, 20)
	if len(got) < 2 {
		t.Fatalf("expected the demoted title to wrap, got %d row(s)", len(got))
	}
	if got[0].Kind != kindPreview || got[1].Kind != kindPreview {
		t.Errorf("demoted title must stay a preview row: %+v", got)
	}
	if !strings.HasPrefix(got[1].Text, intentContPrefix) {
		t.Errorf("continuation %q does not align under the brain glyph", got[1].Text)
	}
}

func TestWrapRowsPassesBordersThrough(t *testing.T) {
	border := Row{Kind: kindBorderTop, Text: " a border label far wider than the card "}
	got := wrapRows([]Row{border}, 20)
	if len(got) != 1 || got[0].Text != border.Text {
		t.Fatalf("border row was wrapped: %+v", got)
	}
}
