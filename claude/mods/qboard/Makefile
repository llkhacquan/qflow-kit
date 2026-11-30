MOD_DIR := $(HOME)/.local/share/qflow/mods/qboard

.PHONY: test install

test:
	claude plugin validate .
	claude plugin test .

# every live session hot-reloads a CLAUDE_CODE_PLUGIN_DIRS folder on change => sessions only see this copy, tests first
install: test
	@../../../bin/require-main-checkout
	mkdir -p $(MOD_DIR)
	rsync -a --delete --exclude tests --exclude Makefile --exclude .gitignore --exclude .claude-plugin/types ./ $(MOD_DIR)/
