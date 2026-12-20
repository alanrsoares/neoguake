# Neoguake

A Wayland-native Guake-style drop-down layer for **Ghostty 1.4+** on **GNOME 50/51** (Fedora 45+), built with a **TypeScript GNOME Shell Extension** and a **Rust D-Bus CLI**.

![Neoguake dropped down from the top edge, split into top and a shell](docs/screenshot.png)

Ghostty's built-in Quick Terminal relies on `wlr-layer-shell`, which GNOME/Mutter does not implement. Neoguake fills that gap natively using a dedicated Ghostty instance (`--class=org.neoguake.Ghostty`).

## Screenshots

| Ghostty tab overview | Fullscreen (`Shift+F12`) |
| --- | --- |
| ![Ghostty tab overview inside the Neoguake dropdown](docs/tab-overview.png) | ![Neoguake in fullscreen mode](docs/fullscreen.png) |

## Architecture

1. **`neoguake-extension`** (`org.neoguake.Shell`): Lightweight GNOME Shell 50/51 extension that manages global hotkeys (`F12` toggle, `Shift+F12` fullscreen), docks Ghostty against any screen edge (`top` / `bottom` / `left` / `right`) with configurable width/height/alignment and monitor policy, clips & animates slide transitions via Clutter, restores previous focus on hide, handles Overview and pin/stay-open state, and provides an optional top-bar indicator.
2. **`neoguake`** (`neoguake-cli`): CLI controller (also installed as the `nguake` alias) talking to `org.neoguake.Shell` and Ghostty's `org.gtk.Actions` D-Bus interface.

*(The legacy VTE4/GTK4 daemon was removed to focus exclusively on Ghostty; it remains available in git history.)*

## Dependencies

- **Ghostty 1.4+**
- **Rust (`cargo`)** and **Bun** to build

## Build & Install

```bash
cd neoguake-extension && bun install && cd ..
make install
make enable
```

*On Wayland, log out and back in once after a first-time extension install so GNOME Shell discovers the extension and its compiled GSettings schema.*

*If you previously installed the old VTE4 daemon, disable it with:*

```bash
systemctl --user disable --now neoguake-daemon.service
```

## Configuration

### Ghostty Config (`~/.config/neoguake/ghostty.conf`)
On first launch, Neoguake seeds `~/.config/neoguake/ghostty.conf` with default Catppuccin Mocha styling and tabbed titlebar settings. Edit it freely and reload live with `Ctrl+Shift+,` in Ghostty or `neoguake reload`.

Only lifecycle flags (`--class=org.neoguake.Ghostty`, `--gtk-single-instance=true`, `--quit-after-last-window-closed=false`, `--config-file=...`) are passed by the extension.

### Extension Settings
Open **Extensions** (`gnome-extensions prefs neoguake@alanrsoares.me`) to configure:
- **Placement:** Screen edge (`top` / `bottom` / `left` / `right`), alignment (`start` / `center` / `end`), width (%), height (%), monitor policy (`cursor` / `primary` / `fixed` index)
- **Behavior:** Animation duration (ms), hide on focus loss, refocus on toggle (when hide on focus loss is off), hide in Overview (unless pinned), show/hide tray icon
- **Shortcuts:** Toggle terminal (default `F12`), toggle fullscreen (default `Shift+F12`)

## CLI Usage

```bash
neoguake toggle              # Toggle dropdown visibility (or refocus if unfocused)
neoguake show                # Slide in
neoguake hide                # Slide out
neoguake height              # Print current height percentage
neoguake height 50           # Set height to 50%
neoguake height +5           # Grow height by 5% (or -5 to shrink)
neoguake pin [on|off|toggle] # Keep terminal open across focus loss and Overview
neoguake fullscreen [on|off|toggle]
neoguake new-tab             # Ask running Neoguake Ghostty to open a new tab
neoguake reload              # Ask running Neoguake Ghostty to reload config
neoguake status              # Show extension, Ghostty, visibility, and layout status
neoguake quit                # Quit the Neoguake Ghostty instance
```

*For scripted splits or sending commands to existing panes inside Ghostty, use `tmux` or `zellij`.*

## Default Shortcuts

| Shortcut | Action |
|---|---|
| `F12` | Toggle dropdown (configurable in Extension Preferences) |
| `Shift + F12` | Toggle fullscreen (configurable in Extension Preferences) |
| `Ctrl + Shift + T` | New tab (Ghostty) |
| `Ctrl + Shift + O / E` | Split right / down (Ghostty) |
| `Ctrl + Shift + ,` | Reload `~/.config/neoguake/ghostty.conf` live (Ghostty) |
