import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { DEFAULT_GHOSTTY_CONFIG } from './ghostty-config.js';
import { NeoguakeIndicator } from './indicator.js';
import {
  computeClipRect,
  computeLayout,
  hiddenTranslation,
  isHorizontalEdge,
  type Layout,
  normalizeAlignment,
  normalizeEdge,
  normalizeMonitorMode,
  resolveMonitorIndex,
} from './layout.js';
import { ShellDBus, type ShellStatusTuple } from './shell-dbus.js';

declare const global: Shell.Global;

const GHOSTTY_APP_ID = 'org.neoguake.Ghostty';
const GHOSTTY_PATH = '/org/neoguake/Ghostty';

type VisibilityState = 'hidden' | 'showing' | 'shown' | 'hiding';

export default class NeoguakeExtension extends Extension {
  private _settings: Gio.Settings | null = null;
  private _shellDBus: ShellDBus | null = null;
  private _indicator: NeoguakeIndicator | null = null;

  private _state: VisibilityState = 'hidden';
  private _actor: Meta.WindowActor | null = null;
  private _actorDestroyId = 0;
  private _minimizedWin: Meta.Window | null = null;
  private _minimizedId = 0;
  private _clipNotifyId = 0;

  private _previousFocus: Meta.Window | null = null;
  private _previousFocusUnmanagedId = 0;

  private _mapSignalId = 0;
  private _focusSignalId = 0;
  private _workareasSignalId = 0;
  private _overviewSignalId = 0;
  private _settingsSignalIds: number[] = [];
  private _showTimeoutId = 0;
  private _showCancelled = false;
  private _transitionSeq = 0;

  enable(): void {
    const settings = this.getSettings('org.gnome.shell.extensions.neoguake');
    this._settings = settings;
    this._state = 'hidden';
    this._actor = null;

    Main.wm.addKeybinding(
      'toggle-shortcut',
      settings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
      () => this.toggle(),
    );

    Main.wm.addKeybinding(
      'fullscreen-shortcut',
      settings,
      Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
      Shell.ActionMode.NORMAL,
      () => this.toggleFullscreen(),
    );

    this._shellDBus = new ShellDBus();
    this._indicator = new NeoguakeIndicator();

    this._shellDBus.enable({
      toggle: () => this.toggle(),
      show: () => this.show(),
      hide: () => this.hide(),
      isVisible: () => this._state === 'shown' || this._state === 'showing',
      isPinned: () => this._settings?.get_boolean('pinned') ?? false,
      setPinned: (pinned: boolean) => this.setPinned(pinned),
      togglePin: () => this.togglePin(),
      isFullscreen: () => this._settings?.get_boolean('fullscreen') ?? false,
      setFullscreen: (fullscreen: boolean) => this.setFullscreen(fullscreen),
      toggleFullscreen: () => this.toggleFullscreen(),
      getHeight: () => this._settings?.get_int('terminal-height') ?? 45,
      setHeight: (height: number) => this.setHeight(height),
      adjustHeight: (delta: number) => this.adjustHeight(delta),
      getStatus: () => this.getStatus(),
      quit: () => this.quitGhostty(),
    });

    this._syncIndicator();

    // Intercept the Neoguake Ghostty window the instant Mutter maps its actor
    this._mapSignalId = global.window_manager.connect(
      'map',
      (_wm: Shell.WM, actor: Meta.WindowActor) => {
        const win = actor.meta_window;
        if (!win || !this._isGhosttyWindow(win) || win.get_transient_for()) return;
        // Extra Ghostty windows (Ctrl+Shift+N, inspector) must not replace the dropdown.
        if (this._actor?.meta_window && this._actor !== actor) return;
        this._onGhosttyMapped(actor, win);
      },
    );

    // Optional hide-on-focus-loss (suppressed while pinned)
    this._focusSignalId = global.display.connect('notify::focus-window', () => {
      if (!this._settings?.get_boolean('hide-on-focus-loss')) return;
      if (this._settings.get_boolean('pinned')) return;
      if (this._state !== 'shown') return;

      const focused = global.display.get_focus_window();
      if (focused && !this._isGhosttyWindow(focused)) {
        // The user chose another window on purpose; don't steal focus back on hide.
        this._clearPreviousFocus();
        this.hide();
      }
    });

    // Re-snap automatically when monitors or work areas change while visible
    this._workareasSignalId = global.display.connect('workareas-changed', () => {
      this._relayoutIfShown(false);
    });

    // Hide cleanly when entering GNOME Overview unless pinned
    this._overviewSignalId = Main.overview.connect('showing', () => {
      if (!this._settings?.get_boolean('hide-in-overview')) return;
      if (this._settings.get_boolean('pinned')) return;
      if (this._state === 'shown' || this._state === 'showing') {
        this._clearPreviousFocus();
        this.hide();
      }
    });

    const relayoutKeys = [
      'changed::terminal-height',
      'changed::terminal-width',
      'changed::screen-edge',
      'changed::alignment',
      'changed::fullscreen',
    ] as const;
    for (const signal of relayoutKeys) {
      this._settingsSignalIds.push(settings.connect(signal, () => this._relayoutIfShown(false)));
    }
    for (const signal of ['changed::monitor-mode', 'changed::monitor-index'] as const) {
      this._settingsSignalIds.push(settings.connect(signal, () => this._relayoutIfShown(true)));
    }
    this._settingsSignalIds.push(
      settings.connect('changed::show-indicator', () => this._syncIndicator()),
    );

    // Adopt an already-mapped Neoguake window if the extension was re-enabled
    const existing = this._findExistingActor();
    if (existing?.meta_window) {
      this._attachActor(existing);
      const win = existing.meta_window;
      this._applyStacking(win);
      this._applyGeometry(win, this._computeLayout());
      this._state = win.minimized ? 'hidden' : 'shown';
    }
  }

  disable(): void {
    Main.wm.removeKeybinding('toggle-shortcut');
    Main.wm.removeKeybinding('fullscreen-shortcut');
    this._indicator?.disable();
    this._indicator = null;
    this._shellDBus?.disable();
    this._shellDBus = null;

    if (this._mapSignalId) {
      global.window_manager.disconnect(this._mapSignalId);
      this._mapSignalId = 0;
    }
    if (this._focusSignalId) {
      global.display.disconnect(this._focusSignalId);
      this._focusSignalId = 0;
    }
    if (this._workareasSignalId) {
      global.display.disconnect(this._workareasSignalId);
      this._workareasSignalId = 0;
    }
    if (this._overviewSignalId) {
      Main.overview.disconnect(this._overviewSignalId);
      this._overviewSignalId = 0;
    }
    if (this._settings) {
      for (const id of this._settingsSignalIds) {
        this._settings.disconnect(id);
      }
    }
    this._settingsSignalIds = [];

    this._teardownActor();
    this._settings = null;
  }

  toggle(): void {
    if (this._state === 'shown') {
      const win = this._actor?.meta_window;
      const shouldRefocus =
        this._settings &&
        !this._settings.get_boolean('hide-on-focus-loss') &&
        this._settings.get_boolean('toggle-refocuses') &&
        win &&
        !win.has_focus();

      if (shouldRefocus && win) {
        this._capturePreviousFocus();
        this._applyStacking(win);
        win.activate(global.get_current_time());
        return;
      }
      this.hide();
      return;
    }

    if (this._state === 'showing') {
      this.hide();
    } else {
      this.show();
    }
  }

  show(): void {
    if (this._state === 'shown' || this._state === 'showing') {
      this._actor?.meta_window?.activate(global.get_current_time());
      return;
    }

    // Remember whichever window had focus so we can restore it cleanly on hide
    this._showCancelled = false;
    this._capturePreviousFocus();

    // If mid-hide, smoothly reverse direction
    if (this._state === 'hiding' && this._actor?.meta_window) {
      this._slideIn(this._actor, this._actor.meta_window, false);
      return;
    }

    this._showGhostty();
  }

  hide(): void {
    this._clearShowTimeout();
    if (this._state === 'hidden' || this._state === 'hiding') {
      return;
    }

    const actor = this._actor;
    if (!actor?.meta_window) {
      this._showCancelled = this._state === 'showing';
      this._state = 'hidden';
      this._restorePreviousFocus();
      return;
    }

    this._slideOut(actor);
  }

  setPinned(pinned: boolean): void {
    if (!this._settings) return;
    if (this._settings.get_boolean('pinned') !== pinned) {
      this._settings.set_boolean('pinned', pinned);
    }
  }

  togglePin(): void {
    this.setPinned(!(this._settings?.get_boolean('pinned') ?? false));
  }

  setFullscreen(fullscreen: boolean): void {
    if (!this._settings) return;
    if (this._settings.get_boolean('fullscreen') !== fullscreen) {
      this._settings.set_boolean('fullscreen', fullscreen);
    }
  }

  toggleFullscreen(): void {
    const next = !(this._settings?.get_boolean('fullscreen') ?? false);
    this.setFullscreen(next);
    if (this._state === 'hidden' || this._state === 'hiding') {
      this.show();
    }
  }

  setHeight(height: number): void {
    if (!this._settings) return;
    const clamped = Math.max(15, Math.min(100, Math.round(height)));
    if (this._settings.get_int('terminal-height') !== clamped) {
      this._settings.set_int('terminal-height', clamped);
    }
  }

  adjustHeight(delta: number): void {
    if (!this._settings) return;
    this.setHeight(this._settings.get_int('terminal-height') + delta);
  }

  getStatus(): ShellStatusTuple {
    const settings = this._settings;
    const visible = this._state === 'shown' || this._state === 'showing';
    const ghosttyRunning = Boolean(this._actor?.meta_window ?? this._findExistingActor());
    return [
      visible,
      settings?.get_boolean('pinned') ?? false,
      settings?.get_boolean('fullscreen') ?? false,
      settings?.get_int('terminal-height') ?? 45,
      settings?.get_int('terminal-width') ?? 100,
      normalizeEdge(settings?.get_string('screen-edge') ?? 'top'),
      normalizeAlignment(settings?.get_string('alignment') ?? 'center'),
      normalizeMonitorMode(settings?.get_string('monitor-mode') ?? 'cursor'),
      ghosttyRunning,
      this._ghosttyConfigPath(),
    ];
  }

  quitGhostty(): void {
    this._teardownActor();
    Gio.DBus.session.call(
      GHOSTTY_APP_ID,
      GHOSTTY_PATH,
      'org.gtk.Actions',
      'Activate',
      new GLib.Variant('(sava{sv})', ['quit', [], {}]),
      null,
      Gio.DBusCallFlags.NONE,
      3000,
      null,
      (conn, res) => {
        try {
          conn?.call_finish(res);
        } catch (err) {
          console.warn('Neoguake: failed to quit Ghostty via D-Bus:', err);
        }
      },
    );
  }

  private _syncIndicator(): void {
    if (!this._settings) return;
    if (!this._settings.get_boolean('show-indicator')) {
      this._indicator?.disable();
      return;
    }

    this._indicator?.enable(this._settings, {
      toggle: () => this.toggle(),
      isVisible: () => this._state === 'shown' || this._state === 'showing',
      setHeight: (height: number) => this.setHeight(height),
      openPreferences: () => this.openPreferences(),
      quit: () => this.quitGhostty(),
    });
  }

  private _ghosttyConfigPath(): string {
    return `${GLib.get_user_config_dir()}/neoguake/ghostty.conf`;
  }

  private _seedGhosttyConfig(configPath: string): boolean {
    if (GLib.file_test(configPath, GLib.FileTest.EXISTS)) {
      return true;
    }
    const dir = GLib.path_get_dirname(configPath);
    if (GLib.mkdir_with_parents(dir, 0o755) !== 0) {
      console.error(`Neoguake: failed to create config directory ${dir}`);
      return false;
    }
    try {
      const bytes = new TextEncoder().encode(DEFAULT_GHOSTTY_CONFIG);
      return GLib.file_set_contents(configPath, bytes);
    } catch (err) {
      console.error(`Neoguake: failed to seed ${configPath}:`, err);
      return false;
    }
  }

  private _findGhosttyBinary(): string | null {
    const fromPath = GLib.find_program_in_path('ghostty');
    if (fromPath) return fromPath;
    if (GLib.file_test('/usr/bin/ghostty', GLib.FileTest.IS_EXECUTABLE)) {
      return '/usr/bin/ghostty';
    }
    return null;
  }

  private _showGhostty(): void {
    const existing = this._actor?.meta_window ? this._actor : this._findExistingActor();
    if (existing?.meta_window) {
      this._attachActor(existing);
      const win = existing.meta_window;
      if (win.minimized) {
        // Set before unminimize so _onMinimizedChanged doesn't treat it as external.
        this._state = 'showing';
        Main.wm.skipNextEffect(existing);
        win.unminimize();
      }
      existing.show();
      this._slideIn(existing, win, true);
      return;
    }

    const bin = this._findGhosttyBinary();
    if (!bin) {
      console.error('Neoguake: ghostty binary not found');
      Main.notify('Neoguake', 'Ghostty was not found. Install Ghostty to use Neoguake.');
      this._state = 'hidden';
      this._clearPreviousFocus();
      return;
    }

    const configPath = this._ghosttyConfigPath();
    const seeded = this._seedGhosttyConfig(configPath);
    const configArg = seeded ? `--config-file=${configPath}` : `--config-file=?${configPath}`;

    this._state = 'showing';
    this._showCancelled = false;
    this._armShowTimeout();
    try {
      const proc = Gio.Subprocess.new(
        [
          bin,
          `--class=${GHOSTTY_APP_ID}`,
          '--gtk-single-instance=true',
          '--quit-after-last-window-closed=false',
          configArg,
        ],
        Gio.SubprocessFlags.NONE,
      );
      proc.wait_async(null, (subprocess, res) => {
        let succeeded = false;
        try {
          subprocess?.wait_finish(res);
          succeeded = subprocess?.get_successful() ?? false;
        } catch {
          // Ignore wait errors
        }
        // Single-instance handoff exits 0 before Mutter emits 'map'; let _showTimeoutId handle silent failures.
        if (!succeeded && this._state === 'showing' && !this._actor) {
          this._clearShowTimeout();
          this._showCancelled = false;
          this._state = 'hidden';
        }
      });
    } catch (err) {
      console.error('Neoguake: failed to spawn ghostty:', err);
      this._clearShowTimeout();
      this._showCancelled = false;
      this._state = 'hidden';
    }
  }

  private _armShowTimeout(): void {
    this._clearShowTimeout();
    this._showTimeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
      this._showTimeoutId = 0;
      if (this._state === 'showing' && !this._actor) {
        this._showCancelled = false;
        this._state = 'hidden';
      }
      return GLib.SOURCE_REMOVE;
    });
  }

  private _clearShowTimeout(): void {
    if (this._showTimeoutId) {
      GLib.Source.remove(this._showTimeoutId);
      this._showTimeoutId = 0;
    }
  }

  private _finishHide(actor: Meta.WindowActor): void {
    this._detachClip();
    actor.translation_x = 0;
    actor.translation_y = 0;
    this._state = 'hidden';

    const win = actor.meta_window;
    if (win) {
      // Always minimize: skip_taskbar can make can_minimize() false, and an unminimized
      // sticky window gets cloned (visibly) by the workspace-switch animation.
      Main.wm.skipNextEffect(actor);
      win.minimize();
      actor.hide();
    }

    this._restorePreviousFocus();
  }

  private _relayoutIfShown(useTargetMonitor: boolean): void {
    const win = this._actor?.meta_window;
    if (this._state === 'shown' && win) {
      const monitor = useTargetMonitor ? undefined : win.get_monitor();
      const override = monitor !== undefined && monitor >= 0 ? monitor : undefined;
      this._applyGeometry(win, this._computeLayout(override));
    }
  }

  private _capturePreviousFocus(): void {
    const focused = global.display.get_focus_window();
    if (!focused || this._isGhosttyWindow(focused)) return;

    this._clearShowTimeout();
    this._clearPreviousFocus();
    this._previousFocus = focused;
    this._previousFocusUnmanagedId = focused.connect('unmanaged', () => {
      this._previousFocus = null;
      this._previousFocusUnmanagedId = 0;
    });
  }

  private _clearPreviousFocus(): void {
    if (this._previousFocus && this._previousFocusUnmanagedId) {
      this._previousFocus.disconnect(this._previousFocusUnmanagedId);
    }
    this._previousFocus = null;
    this._previousFocusUnmanagedId = 0;
  }

  private _restorePreviousFocus(): void {
    const prev = this._previousFocus;
    this._clearShowTimeout();
    this._clearPreviousFocus();
    // Activating a window on another workspace would switch workspaces unexpectedly.
    const activeWs = global.workspace_manager.get_active_workspace();
    if (prev?.get_compositor_private() && prev.located_on_workspace(activeWs)) {
      prev.activate(global.get_current_time());
    }
  }

  private _isGhosttyWindow(win: Meta.Window): boolean {
    const appId = win.get_gtk_application_id();
    if (appId === GHOSTTY_APP_ID) return true;
    const wmClass = win.get_wm_class()?.toLowerCase() ?? '';
    return wmClass === GHOSTTY_APP_ID.toLowerCase();
  }

  private _findExistingActor(): Meta.WindowActor | null {
    for (const actor of global.get_window_actors()) {
      const win = actor.meta_window;
      if (win && this._isGhosttyWindow(win)) {
        return actor;
      }
    }
    return null;
  }

  private _resolveMonitor(monitorOverride?: number): number {
    if (monitorOverride !== undefined) {
      return monitorOverride;
    }
    const mode = normalizeMonitorMode(this._settings?.get_string('monitor-mode') ?? 'cursor');
    const fixedIndex = this._settings?.get_int('monitor-index') ?? 0;
    const cursorMonitor = global.display.get_current_monitor();
    const primaryMonitor = global.display.get_primary_monitor();
    const monitorCount = global.display.get_n_monitors();
    return resolveMonitorIndex(mode, fixedIndex, cursorMonitor, primaryMonitor, monitorCount);
  }

  private _computeLayout(monitorOverride?: number): Layout {
    const monitor = this._resolveMonitor(monitorOverride);
    const workspace = global.workspace_manager.get_active_workspace();
    const workArea = workspace.get_work_area_for_monitor(monitor);

    return computeLayout(
      {
        x: workArea.x,
        y: workArea.y,
        width: workArea.width,
        height: workArea.height,
      },
      {
        heightPct: this._settings?.get_int('terminal-height') ?? 45,
        widthPct: this._settings?.get_int('terminal-width') ?? 100,
        edge: normalizeEdge(this._settings?.get_string('screen-edge') ?? 'top'),
        alignment: normalizeAlignment(this._settings?.get_string('alignment') ?? 'center'),
        duration: this._settings?.get_int('animation-duration') ?? 180,
        fullscreen: this._settings?.get_boolean('fullscreen') ?? false,
      },
    );
  }

  private _applyStacking(win: Meta.Window): void {
    win.stick();
    win.make_above();
    win.hide_from_window_list();
  }

  private _applyGeometry(win: Meta.Window, layout: Layout): void {
    win.move_resize_frame(true, layout.x, layout.y, layout.width, layout.height);
  }

  private _attachActor(actor: Meta.WindowActor): void {
    if (this._actor === actor) return;
    this._detachActor();

    this._actor = actor;
    this._actorDestroyId = actor.connect('destroy', () => {
      this._transitionSeq++;
      this._clearShowTimeout();
      this._clearPreviousFocus();
      this._detachClip();
      this._disconnectMinimized();
      this._actor = null;
      this._actorDestroyId = 0;
      this._showCancelled = false;
      this._state = 'hidden';
    });

    const win = actor.meta_window;
    if (win) {
      this._minimizedWin = win;
      this._minimizedId = win.connect('notify::minimized', () =>
        this._onMinimizedChanged(actor, win),
      );
    }
  }

  // Keep the state machine in sync when something else (Ghostty present(), Super+H)
  // minimizes or unminimizes the window behind our back.
  private _onMinimizedChanged(actor: Meta.WindowActor, win: Meta.Window): void {
    if (this._actor !== actor) return;
    if (win.minimized) {
      if (this._state !== 'shown' && this._state !== 'showing') return;
      this._transitionSeq++;
      actor.remove_all_transitions();
      this._detachClip();
      actor.translation_x = 0;
      actor.translation_y = 0;
      this._state = 'hidden';
      return;
    }
    if (this._state !== 'hidden') return;
    this._clearShowTimeout();
    this._applyStacking(win);
    this._applyGeometry(win, this._computeLayout());
    this._state = 'shown';
  }

  private _disconnectMinimized(): void {
    if (this._minimizedWin && this._minimizedId) {
      this._minimizedWin.disconnect(this._minimizedId);
    }
    this._minimizedWin = null;
    this._minimizedId = 0;
  }

  private _teardownActor(): void {
    this._transitionSeq++;
    this._clearShowTimeout();
    this._clearPreviousFocus();
    this._detachClip();
    if (this._actor) {
      const actor = this._actor;
      const win = actor.meta_window;
      actor.remove_all_transitions();
      actor.translation_x = 0;
      actor.translation_y = 0;
      // Showing a minimized window's actor would paint it while Mutter thinks it's hidden.
      if (!win?.minimized) actor.show();
      if (win) {
        win.unstick();
        win.unmake_above();
        win.show_in_window_list();
      }
      this._detachActor();
    }
    this._showCancelled = false;
    this._state = 'hidden';
  }

  private _detachActor(): void {
    this._detachClip();
    this._disconnectMinimized();
    if (this._actor && this._actorDestroyId) {
      this._actor.disconnect(this._actorDestroyId);
    }
    this._actor = null;
    this._actorDestroyId = 0;
  }

  private _attachSlideClip(actor: Meta.WindowActor, layout: Layout): void {
    this._detachClip();
    const updateClip = () => {
      const rect = computeClipRect(layout, actor.translation_x, actor.translation_y);
      actor.set_clip(rect.x, rect.y, rect.width, rect.height);
    };
    updateClip();
    const signal = isHorizontalEdge(layout.edge)
      ? 'notify::translation-x'
      : 'notify::translation-y';
    this._clipNotifyId = actor.connect(signal, updateClip);
  }

  private _detachClip(): void {
    if (this._actor && this._clipNotifyId) {
      this._actor.disconnect(this._clipNotifyId);
      this._actor.remove_clip();
    }
    this._clipNotifyId = 0;
  }

  private _onGhosttyMapped(actor: Meta.WindowActor, win: Meta.Window): void {
    this._clearShowTimeout();
    this._attachActor(actor);

    // Cancel GNOME Shell's default window-open zoom/fade transition
    actor.remove_all_transitions();
    actor.set_scale(1, 1);
    actor.set_opacity(255);

    this._applyStacking(win);
    if (this._showCancelled) {
      this._showCancelled = false;
      this._finishHide(actor);
      return;
    }
    this._showCancelled = false;
    this._slideIn(actor, win, true);
  }

  private _slideIn(actor: Meta.WindowActor, win: Meta.Window, fromEdge: boolean): void {
    const seq = ++this._transitionSeq;
    const layout = this._computeLayout();
    this._applyStacking(win);
    this._applyGeometry(win, layout);

    actor.remove_all_transitions();
    this._state = 'showing';

    if (layout.duration <= 0) {
      this._detachClip();
      actor.translation_x = 0;
      actor.translation_y = 0;
      this._state = 'shown';
      win.activate(global.get_current_time());
      return;
    }

    if (fromEdge) {
      const start = hiddenTranslation(layout);
      actor.translation_x = start.x;
      actor.translation_y = start.y;
    }

    this._attachSlideClip(actor, layout);

    actor.ease({
      translation_x: 0,
      translation_y: 0,
      duration: layout.duration,
      mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
      onComplete: () => {
        if (this._actor !== actor || this._transitionSeq !== seq) return;
        this._detachClip();
        actor.translation_x = 0;
        actor.translation_y = 0;
        this._state = 'shown';
        win.activate(global.get_current_time());
      },
      onStopped: (isFinished) => {
        if (isFinished || this._actor !== actor || this._transitionSeq !== seq) return;
        this._detachClip();
        actor.translation_x = 0;
        actor.translation_y = 0;
        this._state = 'shown';
      },
    });
  }

  private _slideOut(actor: Meta.WindowActor): void {
    const seq = ++this._transitionSeq;
    const layout = this._computeLayout();
    actor.remove_all_transitions();
    this._state = 'hiding';

    if (layout.duration <= 0) {
      this._finishHide(actor);
      return;
    }

    const end = hiddenTranslation(layout);
    this._attachSlideClip(actor, layout);

    actor.ease({
      translation_x: end.x,
      translation_y: end.y,
      duration: layout.duration,
      mode: Clutter.AnimationMode.EASE_IN_CUBIC,
      onComplete: () => {
        if (this._actor !== actor || this._transitionSeq !== seq) return;
        this._finishHide(actor);
      },
      onStopped: (isFinished) => {
        if (isFinished || this._actor !== actor || this._transitionSeq !== seq) return;
        this._finishHide(actor);
      },
    });
  }
}
