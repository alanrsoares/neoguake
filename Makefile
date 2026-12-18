PREFIX ?= $(HOME)/.local
BINDIR ?= $(PREFIX)/bin
DBUSDIR ?= $(PREFIX)/share/dbus-1/services
EXTUUID := neoguake@alanrsoares.me
EXTDIR ?= $(HOME)/.local/share/gnome-shell/extensions/$(EXTUUID)

.PHONY: all build build-extension check lint install install-bin install-dbus install-extension enable disable uninstall clean

all: build

check:
	cargo check
	cargo clippy --all-targets -- -D warnings
	cd neoguake-extension && bun run typecheck
	cd neoguake-extension && bun run lint

lint:
	cargo clippy --all-targets -- -D warnings
	cd neoguake-extension && bun run lint

build-extension:
	cd neoguake-extension && bun run build

build: build-extension
	cargo build --release

install-bin:
	install -Dm755 target/release/neoguake-daemon $(BINDIR)/neoguake-daemon
	install -Dm755 target/release/neoguake $(BINDIR)/neoguake

install-dbus:
	mkdir -p $(DBUSDIR)
	sed 's|@BINDIR@|$(BINDIR)|g' neoguake-daemon/resources/org.neoguake.Daemon.service.in > $(DBUSDIR)/org.neoguake.Daemon.service

install-extension:
	mkdir -p $(EXTDIR)/schemas
	install -Dm644 neoguake-extension/metadata.json $(EXTDIR)/metadata.json
	install -Dm644 neoguake-extension/dist/extension.js $(EXTDIR)/extension.js
	install -Dm644 neoguake-extension/dist/prefs.js $(EXTDIR)/prefs.js
	install -Dm644 neoguake-extension/schemas/org.neoguake.extension.gschema.xml $(EXTDIR)/schemas/org.neoguake.extension.gschema.xml
	glib-compile-schemas $(EXTDIR)/schemas/

install: build install-bin install-dbus install-extension
	@echo "========================================================"
	@echo "Neoguake installed to $(PREFIX) and $(EXTDIR)"
	@echo "Enable the extension with: make enable"
	@echo "Note: On Wayland, log out and back in if this is a fresh install."
	@echo "========================================================"

enable:
	gnome-extensions enable $(EXTUUID)

disable:
	gnome-extensions disable $(EXTUUID)

uninstall:
	-gnome-extensions disable $(EXTUUID)
	rm -f $(BINDIR)/neoguake-daemon $(BINDIR)/neoguake
	rm -f $(DBUSDIR)/org.neoguake.Daemon.service
	rm -rf $(EXTDIR)

clean:
	cargo clean
	rm -rf neoguake-extension/dist
