// Package ckcontext reads Claude Code's sessions registry and holds the
// tool-call label type the sidebar draws on cards.
package ckcontext

// Intent is a session's current tool call as a card label.
// TS is epoch seconds.
type Intent struct {
	Intent       string
	TS           int64
	Tool         string
	FilePath     string
	SubagentType string
}
