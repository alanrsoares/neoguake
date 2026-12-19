import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { NeoguakeIndicator } from './indicator.js';
import { ShellDBus } from './shell-dbus.js';

declare const global: Shell.Global;

const DAEMON_BUS = 'org.neoguake.Daemon';
const DAEMON_PATH = '/org/neoguake/Daemon';
const VTE_APP_ID = 'org.neoguake.Terminal';
const GHOSTTY_APP_ID = 'org.neoguake.Ghostty';

type Backend = 'ghostty' | 'vte4';
type VisibilityState = 'hidden' | 'showing' | 'shown' | 'hiding';

interface Layout {
  x: number;
  y: number;
  width: number;
  height: number;
  duration: number;
}

export default class NeoguakeExtension extends Extension {
  private _settings: Gio.Settings | null = null;
  private _shellDBus = new ShellDBus();
  private _indicator = new NeoguakeIndicator();

  private _state: VisibilityState = 'hidden';
  private _actor: Meta.WindowActor | null = null;
  private _actorDestroyId = 0;
  private _clipNotifyId = 0;

  private _previousFocus: Meta.Window | null = null;
  private _previousFocusUnmanagedId = 0;

  private _mapSignalId = 0;
  private _focusSignalId = 0;
  private _workareasSignalId = 0;
  private _heightChangedId = 0;
  private _backendChangedId = 0;
  private _showTimeoutId = 0;
  private _showCancelled = false;
  private _transitionSeq = 0;

  enable(): void {
    const settings = this.getSettings('org.neoguake.extension');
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

    this._shellDBus.enable({
      toggle: () => this.toggle(),
      show: () => this.show(),
      hide: () => this.hide(),
      isVisible: () => this._state === 'shown' || this._state === 'showing',
      getBackend: () => this._backend(),
      adjustHeight: (delta: number) => this.adjustHeight(delta),
    });

    this._indicator.enable(settings, {
      toggle: () => this.toggle(),
      isVisible: () => this._state === 'shown' || this._state === 'showing',
      openPreferences: () => this.openPreferences(),
    });

    // Intercept the Neoguake window the instant Mutter maps its actor
    this._mapSignalId = global.window_manager.connect(
      'map',
      (_wm: Shell.WM, actor: Meta.WindowActor) => {
        const win = actor.meta_window;
        if (win && this._isNeoguakeWindow(win)) {
          this._onNeoguakeMapped(actor, win);
        }
      },
    );

    // Optional hide-on-focus-loss
    this._focusSignalId = global.display.connect('notify::focus-window', () => {
      if (!this._settings?.get_boolean('hide-on-focus-loss')) return;
      if (this._state !== 'shown') return;

      const focused = global.display.get_focus_window();
      if (focused && !this._isNeoguakeWindow(focused)) {
        // The user chose another window on purpose; don't steal focus back on hide.
        this._clearPreviousFocus();
        this.hide();
      }
    });

    // Re-snap automatically when monitors or work areas change while visible
    this._workareasSignalId = global.display.connect('workareas-changed', () => {
      this._relayoutIfShown();
    });

    // Live-resize if height setting changes while visible
    this._heightChangedId = settings.connect('changed::terminal-height', () => {
      this._relayoutIfShown();
    });

    // Reset and restore tracked window when switching backend in preferences
    this._backendChangedId = settings.connect('changed::backend', () => {
      this._teardownActor(true);
    });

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
    this._indicator.disable();
    this._shellDBus.disable();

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
    if (this._heightChangedId && this._settings) {
      this._settings.disconnect(this._heightChangedId);
      this._heightChangedId = 0;
    }
    if (this._backendChangedId && this._settings) {
      this._settings.disconnect(this._backendChangedId);
      this._backendChangedId = 0;
    }

    this._teardownActor(false);
    this._settings = null;
  }

  toggle(): void {
    if (this._state === 'shown' || this._state === 'showing') {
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
      this._slideDown(this._actor, this._actor.meta_window, false);
      return;
    }

    if (this._backend() === 'ghostty') {
      this._showGhostty();
    } else {
      this._state = 'showing';
      this._armShowTimeout();
      this._callDaemon('Present');
    }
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
      if (this._backend() === 'vte4') {
        this._callDaemon('Withdraw');
      }
      this._restorePreviousFocus();
      return;
    }

    this._slideUp(actor);
  }

  adjustHeight(delta: number): void {
    if (!this._settings) return;
    const current = this._settings.get_int('terminal-height');
    const next = Math.max(15, Math.min(100, current + delta));
    if (next !== current) {
      this._settings.set_int('terminal-height', next);
    }
  }

  private _backend(): Backend {
    const pref = this._settings?.get_string('backend');
    if (pref === 'vte4') return 'vte4';
    if (this._findGhosttyBinary()) return 'ghostty';
    return 'vte4';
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
        Main.wm.skipNextEffect(existing);
        win.unminimize();
      }
      existing.show();
      this._slideDown(existing, win, true);
      return;
    }

    const bin = this._findGhosttyBinary();
    if (!bin) {
      console.error('Neoguake: ghostty binary not found, falling back to VTE4 daemon');
      this._state = 'showing';
      this._armShowTimeout();
      this._callDaemon('Present');
      return;
    }

    const ghosttyConfig = `${GLib.get_user_config_dir()}/neoguake/ghostty.conf`;

    this._state = 'showing';
    this._showCancelled = false;
    this._armShowTimeout();
    try {
      const proc = Gio.Subprocess.new(
        [
          bin,
          `--class=${GHOSTTY_APP_ID}`,
          '--window-decoration=auto',
          '--gtk-titlebar=true',
          '--gtk-titlebar-style=tabs',
          '--gtk-single-instance=true',
          '--quit-after-last-window-closed=false',
          '--theme=Catppuccin Mocha',
          '--font-family=MesloLGS Nerd Font',
          '--font-size=13',
          '--background-opacity=0.92',
          '--unfocused-split-opacity=0.72',
          '--mouse-hide-while-typing=true',
          '--window-padding-x=10',
          '--window-padding-y=6',
          `--config-file=?${ghosttyConfig}`,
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
    this._state = 'hidden';

    const win = actor.meta_window;
    if (win && this._isGhosttyWindow(win)) {
      win.show_in_window_list();
      if (win.can_minimize()) {
        Main.wm.skipNextEffect(actor);
        win.minimize();
      }
      win.hide_from_window_list();
      actor.hide();
    } else {
      this._callDaemon('Withdraw');
    }

    this._restorePreviousFocus();
  }

  private _relayoutIfShown(): void {
    const win = this._actor?.meta_window;
    if (this._state === 'shown' && win) {
      const monitor = win.get_monitor();
      this._applyGeometry(win, this._computeLayout(monitor >= 0 ? monitor : undefined));
    }
  }

  private _capturePreviousFocus(): void {
    const focused = global.display.get_focus_window();
    if (!focused || this._isNeoguakeWindow(focused)) return;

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

  private _isVteWindow(win: Meta.Window): boolean {
    const appId = win.get_gtk_application_id();
    if (appId === VTE_APP_ID) return true;
    const wmClass = win.get_wm_class()?.toLowerCase() ?? '';
    return wmClass === 'org.neoguake.terminal' || wmClass === 'neoguake-daemon';
  }

  private _isNeoguakeWindow(win: Meta.Window): boolean {
    return this._isGhosttyWindow(win) || this._isVteWindow(win);
  }

  private _findExistingActor(): Meta.WindowActor | null {
    const preferGhostty = this._backend() === 'ghostty';
    for (const actor of global.get_window_actors()) {
      const win = actor.meta_window;
      if (!win) continue;
      if (preferGhostty ? this._isGhosttyWindow(win) : this._isVteWindow(win)) {
        return actor;
      }
    }
    return null;
  }

  private _computeLayout(monitorOverride?: number): Layout {
    const monitor = monitorOverride ?? global.display.get_current_monitor();
    const workspace = global.workspace_manager.get_active_workspace();
    const workArea = workspace.get_work_area_for_monitor(monitor);

    const heightPct = this._settings?.get_int('terminal-height') ?? 45;
    const duration = this._settings?.get_int('animation-duration') ?? 180;
    const height = Math.max(120, Math.floor((workArea.height * heightPct) / 100));

    return {
      x: workArea.x,
      y: workArea.y,
      width: workArea.width,
      height,
      duration,
    };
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
      this._actor = null;
      this._actorDestroyId = 0;
      this._showCancelled = false;
      this._state = 'hidden';
    });
  }

  private _teardownActor(hideIfShown: boolean): void {
    const wasShown = this._state === 'shown' || this._state === 'showing';
    this._transitionSeq++;
    this._clearShowTimeout();
    this._clearPreviousFocus();
    this._detachClip();
    if (this._actor) {
      const actor = this._actor;
      const win = actor.meta_window;
      actor.remove_all_transitions();
      actor.translation_y = 0;
      actor.show();
      if (win) {
        win.unstick();
        win.unmake_above();
        win.show_in_window_list();
        if (hideIfShown && wasShown) {
          if (this._isVteWindow(win)) {
            this._callDaemon('Withdraw');
          } else if (this._isGhosttyWindow(win) && win.can_minimize()) {
            Main.wm.skipNextEffect(actor);
            win.minimize();
          }
        }
      }
      this._detachActor();
    }
    this._showCancelled = false;
    this._state = 'hidden';
  }

  private _detachActor(): void {
    this._detachClip();
    if (this._actor && this._actorDestroyId) {
      this._actor.disconnect(this._actorDestroyId);
    }
    this._actor = null;
    this._actorDestroyId = 0;
  }

  private _attachSlideClip(actor: Meta.WindowActor, width: number, height: number): void {
    this._detachClip();
    const updateClip = () => {
      const clipTop = Math.max(0, -actor.translation_y);
      actor.set_clip(0, clipTop, width, Math.max(0, height - clipTop));
    };
    updateClip();
    this._clipNotifyId = actor.connect('notify::translation-y', updateClip);
  }

  private _detachClip(): void {
    if (this._actor && this._clipNotifyId) {
      this._actor.disconnect(this._clipNotifyId);
      this._actor.remove_clip();
    }
    this._clipNotifyId = 0;
  }

  private _onNeoguakeMapped(actor: Meta.WindowActor, win: Meta.Window): void {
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
    this._slideDown(actor, win, true);
  }

  private _slideDown(actor: Meta.WindowActor, win: Meta.Window, fromTop: boolean): void {
    const seq = ++this._transitionSeq;
    const layout = this._computeLayout();
    this._applyStacking(win);
    this._applyGeometry(win, layout);

    actor.remove_all_transitions();
    this._state = 'showing';

    if (layout.duration <= 0) {
      this._detachClip();
      actor.translation_y = 0;
      this._state = 'shown';
      win.activate(global.get_current_time());
      return;
    }

    if (fromTop) {
      actor.translation_y = -layout.height;
    }

    this._attachSlideClip(actor, layout.width, layout.height);

    actor.ease({
      translation_y: 0,
      duration: layout.duration,
      mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
      onComplete: () => {
        if (this._actor !== actor || this._transitionSeq !== seq) return;
        this._detachClip();
        actor.translation_y = 0;
        this._state = 'shown';
        win.activate(global.get_current_time());
      },
      onStopped: (isFinished) => {
        if (isFinished || this._actor !== actor || this._transitionSeq !== seq) return;
        this._detachClip();
        actor.translation_y = 0;
        this._state = 'shown';
      },
    });
  }

  private _slideUp(actor: Meta.WindowActor): void {
    const seq = ++this._transitionSeq;
    const layout = this._computeLayout();
    actor.remove_all_transitions();
    this._state = 'hiding';

    if (layout.duration <= 0) {
      this._finishHide(actor);
      return;
    }

    this._attachSlideClip(actor, layout.width, layout.height);

    actor.ease({
      translation_y: -layout.height,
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

  private _callDaemon(method: 'Present' | 'Withdraw'): void {
    Gio.DBus.session.call(
      DAEMON_BUS,
      DAEMON_PATH,
      DAEMON_BUS,
      method,
      null,
      null,
      Gio.DBusCallFlags.NONE,
      5000,
      null,
      (conn, res) => {
        try {
          conn?.call_finish(res);
        } catch (err) {
          console.error(`Neoguake: D-Bus call ${method} failed:`, err);
          if (method === 'Present') {
            this._clearShowTimeout();
            this._state = 'hidden';
          }
        }
      },
    );
  }
}
