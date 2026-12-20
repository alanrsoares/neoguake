PREFIX ?= $(HOME)/.local
BINDIR ?= $(PREFIX)/bin
EXTUUID := neoguake@alanrsoares.me
EXTDIR ?= $(HOME)/.local/share/gnome-shell/extensions/$(EXTUUID)

.PHONY: all build build-extension check lint test install install-bin install-extension pack enable disable uninstall clean

all: build

check:
	cargo check
	cargo clippy --all-targets -- -D warnings
	cd neoguake-extension && bun run typecheck
	cd neoguake-extension && bun run lint

lint:
	cargo clippy --all-targets -- -D warnings
	cd neoguake-extension && bun run lint

test:
	cargo test
	cd neoguake-extension && bun test

build-extension:
	cd neoguake-extension && bun run build

build: build-extension
	cargo build --release

install-bin:
	install -Dm755 target/release/neoguake $(BINDIR)/neoguake
	ln -sf neoguake $(BINDIR)/nguake

install-extension:
	mkdir -p $(EXTDIR)/schemas
	install -Dm644 neoguake-extension/metadata.json $(EXTDIR)/metadata.json
	install -Dm644 neoguake-extension/dist/extension.js $(EXTDIR)/extension.js
	install -Dm644 neoguake-extension/dist/prefs.js $(EXTDIR)/prefs.js
	install -Dm644 neoguake-extension/schemas/org.gnome.shell.extensions.neoguake.gschema.xml $(EXTDIR)/schemas/org.gnome.shell.extensions.neoguake.gschema.xml
	glib-compile-schemas $(EXTDIR)/schemas/

install: build install-bin install-extension
	@echo "========================================================"
	@echo "Neoguake installed to $(PREFIX) and $(EXTDIR)"
	@echo "Enable the extension with: make enable"
	@echo "Note: On Wayland, log out and back in if this is a fresh install."
	@echo "========================================================"

pack: build-extension
	rm -rf target/pack && mkdir -p target/pack
	cp neoguake-extension/metadata.json neoguake-extension/dist/extension.js neoguake-extension/dist/prefs.js target/pack/
	gnome-extensions pack target/pack --force --out-dir=target \
		--schema=$(CURDIR)/neoguake-extension/schemas/org.gnome.shell.extensions.neoguake.gschema.xml
	@echo "Upload target/$(EXTUUID).shell-extension.zip at https://extensions.gnome.org/upload/"

enable:
	gnome-extensions enable $(EXTUUID)

disable:
	-gnome-extensions disable $(EXTUUID)

uninstall:
	-gnome-extensions disable $(EXTUUID)
	rm -f $(BINDIR)/neoguake $(BINDIR)/nguake
	rm -rf $(EXTDIR)

clean:
	cargo clean
	rm -rf neoguake-extension/dist
