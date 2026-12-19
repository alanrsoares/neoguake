import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const DEFAULT_SHORTCUT = 'F12';
const BACKEND_IDS = ['ghostty', 'vte4'] as const;

export default class NeoguakePreferences extends ExtensionPreferences {
  async fillPreferencesWindow(window: Adw.PreferencesWindow): Promise<void> {
    const settings = this.getSettings('org.neoguake.extension');

    const page = new Adw.PreferencesPage({
      title: 'General',
      icon_name: 'utilities-terminal-symbolic',
    });
    window.add(page);

    // Terminal Backend
    const engineGroup = new Adw.PreferencesGroup({
      title: 'Terminal Engine',
    });
    page.add(engineGroup);

    const backendModel = new Gtk.StringList({
      strings: ['Ghostty (GPU / OpenGL)', 'Neoguake Daemon (VTE4)'],
    });
    const currentBackend = settings.get_string('backend');
    const initialIdx = Math.max(0, BACKEND_IDS.indexOf(currentBackend as 'ghostty' | 'vte4'));

    const backendRow = new Adw.ComboRow({
      title: 'Backend',
      subtitle: 'Ghostty overrides go in ~/.config/neoguake/ghostty.conf',
      model: backendModel,
      selected: initialIdx,
    });
    backendRow.connect('notify::selected', () => {
      const id = BACKEND_IDS[backendRow.selected] ?? 'ghostty';
      if (settings.get_string('backend') !== id) {
        settings.set_string('backend', id);
      }
    });
    const backendChangedId = settings.connect('changed::backend', () => {
      const nextIdx = Math.max(
        0,
        BACKEND_IDS.indexOf(settings.get_string('backend') as 'ghostty' | 'vte4'),
      );
      if (backendRow.selected !== nextIdx) {
        backendRow.selected = nextIdx;
      }
    });
    engineGroup.add(backendRow);

    // Appearance & Behavior
    const behaviorGroup = new Adw.PreferencesGroup({
      title: 'Appearance & Behavior',
    });
    page.add(behaviorGroup);

    const heightRow = new Adw.SpinRow({
      title: 'Terminal Height (%)',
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
    behaviorGroup.add(heightRow);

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

    const focusLossRow = new Adw.SwitchRow({
      title: 'Hide on Focus Loss',
      subtitle: 'Automatically slide up when another window is focused',
    });
    settings.bind('hide-on-focus-loss', focusLossRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    behaviorGroup.add(focusLossRow);

    // Keyboard Shortcut
    const shortcutGroup = new Adw.PreferencesGroup({
      title: 'Keyboard Shortcut',
    });
    page.add(shortcutGroup);

    const shortcutLabel = new Gtk.ShortcutLabel({
      accelerator: settings.get_strv('toggle-shortcut')[0] ?? DEFAULT_SHORTCUT,
      disabled_text: 'Disabled',
      valign: Gtk.Align.CENTER,
    });
    const shortcutChangedId = settings.connect('changed::toggle-shortcut', () => {
      shortcutLabel.set_accelerator(settings.get_strv('toggle-shortcut')[0] ?? DEFAULT_SHORTCUT);
    });
    window.connect('close-request', () => {
      settings.disconnect(backendChangedId);
      settings.disconnect(shortcutChangedId);
      return false;
    });

    const shortcutRow = new Adw.ActionRow({
      title: 'Toggle Terminal',
      subtitle: 'Click to record a new global hotkey',
      activatable: true,
    });
    shortcutRow.add_suffix(shortcutLabel);
    shortcutRow.connect('activated', () => {
      this._openShortcutDialog(window, settings, shortcutLabel);
    });
    shortcutGroup.add(shortcutRow);
  }

  private _openShortcutDialog(
    parent: Adw.PreferencesWindow,
    settings: Gio.Settings,
    label: Gtk.ShortcutLabel,
  ): void {
    const dialog = new Adw.AlertDialog({
      heading: 'Set Toggle Shortcut',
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
          settings.set_strv('toggle-shortcut', [DEFAULT_SHORTCUT]);
          label.set_accelerator(DEFAULT_SHORTCUT);
          dialog.close();
          return Gdk.EVENT_STOP;
        }

        if (!Gtk.accelerator_valid(keyval, mask)) {
          return Gdk.EVENT_PROPAGATE;
        }

        const accel = Gtk.accelerator_name(keyval, mask);
        if (accel) {
          settings.set_strv('toggle-shortcut', [accel]);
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
