import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import { ALIGNMENTS, MONITOR_MODES, SCREEN_EDGES } from './layout.js';

const DEFAULT_TOGGLE_SHORTCUT = 'F12';
const DEFAULT_FULLSCREEN_SHORTCUT = '<Shift>F12';

export default class NeoguakePreferences extends ExtensionPreferences {
  async fillPreferencesWindow(window: Adw.PreferencesWindow): Promise<void> {
    const settings = this.getSettings('org.gnome.shell.extensions.neoguake');
    const signalIds: number[] = [];

    const page = new Adw.PreferencesPage({
      title: 'General',
      icon_name: 'utilities-terminal-symbolic',
    });
    window.add(page);

    // Placement
    const placementGroup = new Adw.PreferencesGroup({
      title: 'Placement',
    });
    page.add(placementGroup);

    placementGroup.add(
      this._createBoundComboRow(
        settings,
        signalIds,
        'screen-edge',
        'Screen Edge',
        'Edge of the monitor work area to dock against',
        SCREEN_EDGES,
        ['Top', 'Bottom', 'Left', 'Right'],
      ),
    );

    placementGroup.add(
      this._createBoundComboRow(
        settings,
        signalIds,
        'alignment',
        'Alignment',
        'Position along the docked screen edge',
        ALIGNMENTS,
        ['Start', 'Center', 'End'],
      ),
    );

    const heightRow = new Adw.SpinRow({
      title: 'Height (%)',
      subtitle: 'Percentage of monitor work area height',
      adjustment: new Gtk.Adjustment({
        lower: 15,
        upper: 100,
        step_increment: 5,
        page_increment: 10,
        value: settings.get_int('terminal-height'),
      }),
    });
    settings.bind('terminal-height', heightRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    placementGroup.add(heightRow);

    const widthRow = new Adw.SpinRow({
      title: 'Width (%)',
      subtitle: 'Percentage of monitor work area width',
      adjustment: new Gtk.Adjustment({
        lower: 20,
        upper: 100,
        step_increment: 5,
        page_increment: 10,
        value: settings.get_int('terminal-width'),
      }),
    });
    settings.bind('terminal-width', widthRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    placementGroup.add(widthRow);

    placementGroup.add(
      this._createBoundComboRow(
        settings,
        signalIds,
        'monitor-mode',
        'Monitor',
        'Which monitor Neoguake opens on',
        MONITOR_MODES,
        ['Follow Cursor', 'Primary Monitor', 'Fixed Monitor'],
      ),
    );

    const monitorIndexRow = new Adw.SpinRow({
      title: 'Fixed Monitor Index',
      subtitle: 'Used when Monitor is set to Fixed Monitor',
      sensitive: settings.get_string('monitor-mode') === 'fixed',
      adjustment: new Gtk.Adjustment({
        lower: 0,
        upper: 16,
        step_increment: 1,
        page_increment: 1,
        value: settings.get_int('monitor-index'),
      }),
    });
    settings.bind('monitor-index', monitorIndexRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    signalIds.push(
      settings.connect('changed::monitor-mode', () => {
        monitorIndexRow.sensitive = settings.get_string('monitor-mode') === 'fixed';
      }),
    );
    placementGroup.add(monitorIndexRow);

    // Behavior
    const behaviorGroup = new Adw.PreferencesGroup({
      title: 'Behavior',
    });
    page.add(behaviorGroup);

    const durationRow = new Adw.SpinRow({
      title: 'Animation Duration (ms)',
      subtitle: 'Set to 0 for instant show/hide',
      adjustment: new Gtk.Adjustment({
        lower: 0,
        upper: 600,
        step_increment: 20,
        page_increment: 50,
        value: settings.get_int('animation-duration'),
      }),
    });
    settings.bind('animation-duration', durationRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    behaviorGroup.add(durationRow);

    behaviorGroup.add(
      this._createBoundSwitchRow(
        settings,
        'hide-on-focus-loss',
        'Hide on Focus Loss',
        'Automatically slide away when another window is focused',
      ),
    );

    behaviorGroup.add(
      this._createBoundSwitchRow(
        settings,
        'toggle-refocuses',
        'Refocus on Toggle',
        'When Hide on Focus Loss is off, refocus an unfocused terminal instead of hiding',
      ),
    );

    behaviorGroup.add(
      this._createBoundSwitchRow(
        settings,
        'hide-in-overview',
        'Hide in Overview',
        'Automatically hide when opening the GNOME Overview unless pinned',
      ),
    );

    behaviorGroup.add(
      this._createBoundSwitchRow(
        settings,
        'show-indicator',
        'Show Tray Icon',
        'Show the Neoguake menu icon in the top panel',
      ),
    );

    // Shortcuts
    const shortcutGroup = new Adw.PreferencesGroup({
      title: 'Shortcuts',
    });
    page.add(shortcutGroup);

    shortcutGroup.add(
      this._createShortcutRow(
        window,
        settings,
        signalIds,
        'toggle-shortcut',
        'Toggle Terminal',
        DEFAULT_TOGGLE_SHORTCUT,
      ),
    );

    shortcutGroup.add(
      this._createShortcutRow(
        window,
        settings,
        signalIds,
        'fullscreen-shortcut',
        'Toggle Fullscreen',
        DEFAULT_FULLSCREEN_SHORTCUT,
      ),
    );

    // Ghostty Config
    const ghosttyGroup = new Adw.PreferencesGroup({
      title: 'Ghostty',
    });
    page.add(ghosttyGroup);

    ghosttyGroup.add(
      new Adw.ActionRow({
        title: 'Configuration File',
        subtitle:
          '~/.config/neoguake/ghostty.conf — reload live with Ctrl+Shift+, or `neoguake reload`',
      }),
    );

    window.connect('close-request', () => {
      for (const id of signalIds) {
        settings.disconnect(id);
      }
      return false;
    });
  }

  private _createBoundComboRow<T extends string>(
    settings: Gio.Settings,
    signalIds: number[],
    key: string,
    title: string,
    subtitle: string,
    values: readonly T[],
    labels: readonly string[],
  ): Adw.ComboRow {
    const model = new Gtk.StringList({ strings: [...labels] });
    const initialIdx = Math.max(0, values.indexOf(settings.get_string(key) as T));
    const row = new Adw.ComboRow({
      title,
      subtitle,
      model,
      selected: initialIdx,
    });
    row.connect('notify::selected', () => {
      const next = values[row.selected] ?? values[0];
      if (next && settings.get_string(key) !== next) {
        settings.set_string(key, next);
      }
    });
    signalIds.push(
      settings.connect(`changed::${key}`, () => {
        const nextIdx = Math.max(0, values.indexOf(settings.get_string(key) as T));
        if (row.selected !== nextIdx) {
          row.selected = nextIdx;
        }
      }),
    );
    return row;
  }

  private _createBoundSwitchRow(
    settings: Gio.Settings,
    key: string,
    title: string,
    subtitle: string,
  ): Adw.SwitchRow {
    const row = new Adw.SwitchRow({ title, subtitle });
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
  }

  private _createShortcutRow(
    window: Adw.PreferencesWindow,
    settings: Gio.Settings,
    signalIds: number[],
    key: string,
    title: string,
    defaultAccel: string,
  ): Adw.ActionRow {
    const shortcutLabel = new Gtk.ShortcutLabel({
      accelerator: settings.get_strv(key)[0] ?? defaultAccel,
      disabled_text: 'Disabled',
      valign: Gtk.Align.CENTER,
    });
    signalIds.push(
      settings.connect(`changed::${key}`, () => {
        shortcutLabel.set_accelerator(settings.get_strv(key)[0] ?? defaultAccel);
      }),
    );

    const row = new Adw.ActionRow({
      title,
      subtitle: 'Click to record a new global hotkey',
      activatable: true,
    });
    row.add_suffix(shortcutLabel);
    row.connect('activated', () => {
      this._openShortcutDialog(window, settings, shortcutLabel, key, title, defaultAccel);
    });
    return row;
  }

  private _openShortcutDialog(
    parent: Adw.PreferencesWindow,
    settings: Gio.Settings,
    label: Gtk.ShortcutLabel,
    key: string,
    title: string,
    defaultAccel: string,
  ): void {
    const dialog = new Adw.AlertDialog({
      heading: `Set ${title}`,
      body: 'Press your desired key combination.\nPress Escape to cancel, or Backspace to reset.',
    });
    dialog.add_response('cancel', 'Cancel');
    dialog.set_close_response('cancel');

    const keyController = new Gtk.EventControllerKey();
    keyController.set_propagation_phase(Gtk.PropagationPhase.CAPTURE);
    keyController.connect(
      'key-pressed',
      (
        _ctrl: Gtk.EventControllerKey,
        keyval: number,
        _keycode: number,
        state: Gdk.ModifierType,
      ) => {
        if (keyval === Gdk.KEY_Escape) {
          dialog.close();
          return Gdk.EVENT_STOP;
        }

        const mask = state & Gtk.accelerator_get_default_mod_mask();
        if (keyval === Gdk.KEY_BackSpace && mask === 0) {
          settings.set_strv(key, [defaultAccel]);
          label.set_accelerator(defaultAccel);
          dialog.close();
          return Gdk.EVENT_STOP;
        }

        if (!Gtk.accelerator_valid(keyval, mask)) {
          return Gdk.EVENT_PROPAGATE;
        }

        const accel = Gtk.accelerator_name(keyval, mask);
        if (accel) {
          settings.set_strv(key, [accel]);
          label.set_accelerator(accel);
          dialog.close();
        }
        return Gdk.EVENT_STOP;
      },
    );

    dialog.add_controller(keyController);
    dialog.present(parent);
  }
}
