# Neoguake

A Wayland-native drop-down terminal for **GNOME 50/51** (Fedora 45+), built with **Rust**, **GTK4**, **Libadwaita**, **VTE4**, and a **TypeScript GNOME Shell Extension**.

## Architecture

1. **`neoguake-extension`** (`org.neoguake.Shell`): Lightweight GNOME Shell 51 extension that binds the global hotkey (default `F12`), adds a top-bar tray indicator, docks the terminal flush under the top panel on the active monitor, clips & animates slide-down/slide-up via Clutter, restores previous focus on hide, tracks monitor/workarea changes, and supports **two backends** (selectable in Extension Preferences):
   - **Ghostty (default when installed)**: Drives a dedicated GPU-accelerated Ghostty 1.4+ window (`--class=org.neoguake.Ghostty`, compact tabbed headerbar, Catppuccin Mocha, `MesloLGS Nerd Font 13`, OpenGL renderer, Kitty graphics, ligatures) — solving Ghostty's missing `quick-terminal` support on GNOME Wayland! Customize overrides in `~/.config/neoguake/ghostty.conf`.
   - **Neoguake Daemon (`vte4`)**: Built-in single-instance Rust GTK4/Libadwaita/VTE4 daemon (`org.neoguake.Daemon` / `org.neoguake.Terminal`) with full D-Bus scripting (`run`, `new-tab`, `split`, `reload`).
2. **`neoguake`** (`neoguake-cli`): CLI controller over D-Bus.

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

## Configuration

### Extension Settings
Open **Extensions** (`gnome-extensions prefs neoguake@alanrsoares.me`) to configure:
- Backend (`ghostty` or `vte4` daemon)
- Toggle shortcut
- Terminal height (%)
- Animation duration (ms)
- Hide on focus loss

### Terminal Config (`~/.config/neoguake/config`)
Ghostty-style `key = value` file (live-reloadable with `Ctrl+Shift+,` or `neoguake reload`):

```ini
font = MesloLGS Nerd Font 13
background-opacity = 0.92
scrollback-lines = 10000
unfocused-split-opacity = 0.72
hide-mouse-while-typing = true
```

## CLI Usage

```bash
neoguake toggle              # Toggle dropdown visibility
neoguake show                # Slide down
neoguake hide                # Slide up and unmap
neoguake run "htop"          # Run a command in the active pane
neoguake new-tab             # Open a new tab (inherits CWD)
neoguake split horizontal    # Split active pane side-by-side
neoguake split vertical      # Split active pane top-to-bottom
neoguake reload              # Reload ~/.config/neoguake/config live
neoguake status              # Show extension, daemon, and visibility status
neoguake quit                # Stop the background daemon
```

*Note: `run`, `new-tab`, `split`, `reload`, and `quit` control the `vte4` daemon backend only (not Ghostty).*

## Terminal Shortcuts

| Shortcut | Action |
|---|---|
| `F12` | Toggle dropdown (configurable in Extension Preferences) |
| `Ctrl + Shift + T` | New tab (inherits current working directory) |
| `Ctrl + Shift + W` | Close focused pane / tab |
| `Ctrl + Shift + R` | Rename active tab |
| `Ctrl + Shift + O` | Split horizontal (side-by-side) |
| `Ctrl + Shift + E` | Split vertical (top-to-bottom) |
| `Alt + Arrow` | Move focus between split panes |
| `Ctrl + PageUp / PageDown` | Previous / next tab |
| `Alt + 1..9` | Switch to tab N |
| `Ctrl + Shift + F` | Inline scrollback search (`Enter` / `Shift+Enter` / `Esc`) |
| `Ctrl + Shift + K` | Clear scrollback |
| `Ctrl + Shift + Up / Down` | Shrink / grow dropdown height live (5% steps) |
| `Ctrl + Shift + ,` | Reload `~/.config/neoguake/config` live |
| `Ctrl + Click` | Open URL or OSC 8 hyperlink |
| `Right Click` | Context menu |
| `Ctrl + Shift + C / V` | Copy / Paste |
| `Ctrl + + / - / 0` | Zoom in / out / reset |
