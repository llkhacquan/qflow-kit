ROOT_DIR := $(patsubst %/,%,$(dir $(abspath $(lastword $(MAKEFILE_LIST)))))

BINS := qflow sidebar-notify
INSTALL_DIR ?= $(HOME)/.local/bin
MOD_DIR := $(HOME)/.local/share/tmux-sidebar/mods/sidebar-feed
SKILL_DIR ?= $(HOME)/.claude/skills
HOOK_DIR ?= $(HOME)/.claude/hooks
HERDR_DIR ?= $(HOME)/.config/herdr-app
HERDR_STAMPS ?= $(HOME)/.local/state/qflow/herdr-stamps
# qopen runs ~/.tmux/scripts/fzf-url-copy.sh, which the kit does not ship: HERDR_OPT_MODS=qopen adds it
HERDR_OPT_MODS ?=
HERDR_MODS := qsidebar qprefix qboard qdrag qpanel qfooter qstatus qheader $(HERDR_OPT_MODS)
CORE_LINK_SCRIPTS := wt pane-peek term
LINK_SCRIPTS := $(CORE_LINK_SCRIPTS) sidebar-focus-send herdr-claude-resurrect claude-lean tmux/tmux-place-window

# build-<bin> stays off .PHONY: make skips pattern rules for phony targets, so
# install-sidebar-notify would ship a stale .bin. The recipe runs every time anyway.
.PHONY: build install test test-go test-scripts check lint check-copy schema clean \
        require-main-checkout install-core install-mod install-mods install-links test-mods install-sidebar-rust install-sidebar-rust-bin check-sidebar-rust \
        install-herdr test-herdr install-hibernate uninstall-hibernate

build: $(addprefix build-,$(BINS))

build-%:
	cd $(ROOT_DIR) && go build -o .bin/$* ./$*

build-qflow:
	cd $(ROOT_DIR) && go build -o .bin/qflow ./sidebar-go

# never strip: Elastic EDR SIGKILLs a stripped static Go binary on every exec (exit 137)
require-main-checkout:
	@$(ROOT_DIR)/bin/require-main-checkout

install-%: require-main-checkout build-%
	mkdir -p $(INSTALL_DIR)
	cp $(ROOT_DIR)/.bin/$* $(INSTALL_DIR)/$*.tmp
	codesign -s - $(INSTALL_DIR)/$*.tmp 2>/dev/null || true
	mv $(INSTALL_DIR)/$*.tmp $(INSTALL_DIR)/$*

# tmux hooks fire every second: ln -sf leaves a gap where sidebar-go is missing, rename does not.
install-sidebar-go: require-main-checkout install-qflow
	ln -sfn qflow $(INSTALL_DIR)/sidebar-go.tmp && mv -f $(INSTALL_DIR)/sidebar-go.tmp $(INSTALL_DIR)/sidebar-go

# claude hot-reloads a CLAUDE_CODE_PLUGIN_DIRS folder on every file change, in
# every live session. So claude loads this copy, never the working tree: a save
# of register.tsx reaches the sessions only through this target, tests first.
install-mod: require-main-checkout
	cd $(ROOT_DIR) && claude plugin test claude/mods/sidebar-feed
	mkdir -p $(MOD_DIR)
	rsync -a --delete --exclude tests --exclude .claude-plugin/types $(ROOT_DIR)/claude/mods/sidebar-feed/ $(MOD_DIR)/

MODS := qboard qdesk

install-mods: require-main-checkout
	@set -e; for m in $(MODS); do $(MAKE) -C $(ROOT_DIR)/claude/mods/$$m install; done

test-mods:
	@set -e; for m in $(MODS); do $(MAKE) -C $(ROOT_DIR)/claude/mods/$$m test; done

install-sidebar-rust-bin: require-main-checkout
	$(MAKE) -C $(ROOT_DIR)/sidebar-rust install INSTALL_DIR=$(INSTALL_DIR)
install-sidebar-rust: install-sidebar-rust-bin
	$(INSTALL_DIR)/qflow reload
check-sidebar-rust:
	$(MAKE) -C $(ROOT_DIR)/sidebar-rust check

# herdr reloads a mod on save, so links make the checkout live; a real folder there is refused, not replaced,
# and a link into another live worktree (a demo) is kept.
# a changed link does not reload until a layout switch, and a landing behind a right link was seen to stay
# stale too (herdr/gotchas.md "Reloading"), so a run that relinked anything or found a mod's files changed
# since the last run switches the open qflow layout away and back, then reopens the side panel.
install-herdr: require-main-checkout
	mkdir -p $(HERDR_DIR)/mods $(HERDR_DIR)/layouts
	@set -e; changed=; \
	for l in $(addprefix mods/,$(HERDR_MODS)) layouts/qflow.json; do \
	  r=$$("$(ROOT_DIR)/herdr/link-mod" "$(ROOT_DIR)/herdr/$$l" "$(HERDR_DIR)/$$l" "$(HERDR_STAMPS)"); \
	  if [ -n "$$r" ]; then echo "$$r"; fi; \
	  case "$$r" in "linked "*|"changed "*) changed=1 ;; esac; \
	done; \
	if [ -n "$$changed" ] && command -v herdr-app >/dev/null && herdr-app status 2>/dev/null | grep -q '"layout": "qflow"'; then \
	  echo "mods changed, reloading the qflow layout"; \
	  herdr-app do layout.switch --name main && herdr-app do layout.switch --name qflow && \
	  herdr-app do layout.select --stack panel-body --child qboard && herdr-app do layout.show --id panel \
	    || { rm -rf "$(HERDR_STAMPS)"; exit 1; }; \
	fi; \
	"$(ROOT_DIR)/herdr/install-prefix-keys" "$(HERDR_DIR)/keys.json"; \
	if command -v herdr-app >/dev/null; then for m in $(HERDR_MODS); do herdr-app check $(HERDR_DIR)/mods/$$m; done; fi

test-herdr:
	cd $(ROOT_DIR) && node --test herdr/tests

install-links: require-main-checkout
	"$(ROOT_DIR)/bin/install-links" "$(SKILL_DIR)" "$(HOOK_DIR)" "$(INSTALL_DIR)" $(LINK_SCRIPTS)

install-core: require-main-checkout install-qflow install-mods
	"$(ROOT_DIR)/bin/install-links" "$(SKILL_DIR)" "$(HOOK_DIR)" "$(INSTALL_DIR)" $(CORE_LINK_SCRIPTS)

install: require-main-checkout install-qflow install-mods install-sidebar-go install-sidebar-notify install-mod install-sidebar-rust-bin install-links install-herdr
	$(INSTALL_DIR)/qflow reload

HIBERNATE_LABEL := dev.qflow.hibernate
HIBERNATE_PLIST := $(HOME)/Library/LaunchAgents/$(HIBERNATE_LABEL).plist
# true = log only (docs/session-sleep.md, auto hibernate). Going live: HIBERNATE_DRY=false
HIBERNATE_DRY ?= true

install-hibernate: install-qflow
	sed -e 's|@HOME@|$(HOME)|g' -e 's|@DRY@|$(HIBERNATE_DRY)|g' $(ROOT_DIR)/launchd/$(HIBERNATE_LABEL).plist.in > $(HIBERNATE_PLIST)
	launchctl bootout gui/$$(id -u)/$(HIBERNATE_LABEL) 2>/dev/null || true
	launchctl bootstrap gui/$$(id -u) $(HIBERNATE_PLIST)

uninstall-hibernate:
	launchctl bootout gui/$$(id -u)/$(HIBERNATE_LABEL) 2>/dev/null || true
	rm -f $(HIBERNATE_PLIST)

test: test-go test-scripts test-herdr

test-go:
	cd $(ROOT_DIR) && go test ./...

test-scripts: build-qflow
	@set -e; for t in $$(find $(ROOT_DIR) \( -path '*/bin/tests/*.test.sh' -o -path '*/tmux/tests/*.test.sh' \) -not -path '*/target/*' | sort); do \
	  echo "== $${t#$(ROOT_DIR)/}"; bash "$$t"; \
	done

check: lint check-copy
	cd $(ROOT_DIR) && go test -race ./...

lint:
	cd $(ROOT_DIR) && golangci-lint run ./...

schema:
	cd $(ROOT_DIR)/sidebar-go && go test -run 'TestGolden|TestSnapshotSchema' -update .

check-copy:
	@$(ROOT_DIR)/bin/check-copy $(ROOT_DIR)

clean:
	rm -rf $(ROOT_DIR)/.bin
