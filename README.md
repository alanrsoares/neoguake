# Neoguake

A Wayland-native drop-down terminal for **GNOME 50/51** (Fedora 45+), built with **Rust**, **GTK4**, **Libadwaita**, **VTE4**, and a **TypeScript GNOME Shell Extension**.

## Architecture

1. **`neoguake-daemon`** (`org.neoguake.Daemon` / `org.neoguake.Terminal`): Single-instance Rust GTK4/Libadwaita/VTE4 daemon. Keeps all tabs, split panes, and running shells alive in the background, unmapping cleanly on Wayland when hidden so there are zero ghost windows in Overview or across stacked monitors.
2. **`neoguake-extension`** (`org.neoguake.Shell`): Lightweight GNOME Shell 51 extension that binds the global hotkey (default `Super+\``), positions the window flush under the top panel on the active monitor, clips & animates slide-down/slide-up via Clutter, and optionally hides on focus loss.
3. **`neoguake`** (`neoguake-cli`): CLI controller over D-Bus.

## Dependencies (Fedora 45)

```bash
sudo dnf install -y gtk4-devel libadwaita-devel vte291-gtk4-devel
```

You also need Rust (`cargo`) and `bun` to build.

## Build & Install

```bash
cd neoguake-extension && bun install && cd ..
make install
make enable
```

*On Wayland, log out and back in once after a first-time extension install so GNOME Shell discovers the extension and its compiled GSettings schema.*

## CLI Usage

```bash
neoguake toggle              # Toggle dropdown visibility
neoguake show                # Slide down
neoguake hide                # Slide up and unmap
neoguake run "htop"          # Run a command in the active pane
neoguake new-tab             # Open a new tab (inherits CWD)
neoguake split horizontal    # Split active pane side-by-side
neoguake split vertical      # Split active pane top-to-bottom
neoguake status              # Show extension, daemon, and visibility status
neoguake quit                # Stop the background daemon
```

## Terminal Shortcuts

| Shortcut | Action |
|---|---|
| `Super + \`` | Toggle dropdown (configurable in Extension Preferences) |
| `Ctrl + Shift + T` | New tab (inherits current working directory) |
| `Ctrl + Shift + W` | Close focused pane / tab |
| `Ctrl + Shift + O` | Split horizontal (side-by-side) |
| `Ctrl + Shift + E` | Split vertical (top-to-bottom) |
| `Alt + Arrow` | Move focus between split panes |
| `Ctrl + PageUp / PageDown` | Previous / next tab |
| `Alt + 1..9` | Switch to tab N |
| `Ctrl + Shift + C / V` | Copy / Paste |
| `Ctrl + + / - / 0` | Zoom in / out / reset |
