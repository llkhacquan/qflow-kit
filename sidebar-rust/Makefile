# sidebar-rust display client (Rust). Inner Makefile; Makefile
# delegates here via `$(MAKE) -C sidebar-rust <target>`.
#
# DO NOT strip. A stripped static binary trips Elastic EDR's malware heuristic
# and gets SIGKILL'd on exec. Codesign ad-hoc for Gatekeeper.
# See memory: sidebar-go-strip-exec-latency.

INSTALL_DIR ?= $(HOME)/.local/bin
BIN := sidebar-rust

.PHONY: build install test lint check clean

build:
	cargo build

install:
	@../bin/require-main-checkout
	cargo build --release
	mkdir -p $(INSTALL_DIR)
	cp target/release/$(BIN) $(INSTALL_DIR)/$(BIN).tmp
	codesign -s - $(INSTALL_DIR)/$(BIN).tmp 2>/dev/null || true
	mv $(INSTALL_DIR)/$(BIN).tmp $(INSTALL_DIR)/$(BIN)

test:
	cargo test

# clippy is advisory here (pre-existing dead_code warnings); tighten to
# `-D warnings` once the crate is clean, matching raycat.
lint:
	cargo fmt -- --check
	cargo clippy

check: lint test

clean:
	cargo clean
