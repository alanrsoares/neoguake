import type Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const HEIGHT_PRESETS = [30, 45, 60, 75, 100] as const;

export interface IndicatorHandlers {
  toggle(): void;
  isVisible(): boolean;
  setHeight(height: number): void;
  openPreferences(): void;
  quit(): void;
}

export class NeoguakeIndicator {
  private _button: PanelMenu.Button | null = null;
  private _settings: Gio.Settings | null = null;
  private _settingsSignalIds: number[] = [];

  enable(settings: Gio.Settings, handlers: IndicatorHandlers): void {
    this.disable();
    this._settings = settings;

    const button = new PanelMenu.Button(0.0, 'Neoguake', false);
    const icon = new St.Icon({
      icon_name: 'utilities-terminal-symbolic',
      style_class: 'system-status-icon',
    });
    button.add_child(icon);

    if (button.menu instanceof PopupMenu.PopupMenu) {
      const toggleItem = new PopupMenu.PopupMenuItem('Show Terminal');
      toggleItem.connect('activate', () => {
        handlers.toggle();
      });
      button.menu.addMenuItem(toggleItem);

      button.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

      const pinItem = this._addBoundSwitch(button.menu, settings, 'pinned', 'Pin (Stay Open)');
      const fullscreenItem = this._addBoundSwitch(
        button.menu,
        settings,
        'fullscreen',
        'Fullscreen',
      );
      const focusLossItem = this._addBoundSwitch(
        button.menu,
        settings,
        'hide-on-focus-loss',
        'Hide on Focus Loss',
      );

      const heightSubmenu = new PopupMenu.PopupSubMenuMenuItem(
        `Height (${settings.get_int('terminal-height')}%)`,
      );
      const updateHeightLabel = () => {
        heightSubmenu.label.set_text(`Height (${settings.get_int('terminal-height')}%)`);
      };
      this._settingsSignalIds.push(settings.connect('changed::terminal-height', updateHeightLabel));
      for (const preset of HEIGHT_PRESETS) {
        const item = new PopupMenu.PopupMenuItem(`${preset}%`);
        item.connect('activate', () => {
          handlers.setHeight(preset);
        });
        heightSubmenu.menu.addMenuItem(item);
      }
      button.menu.addMenuItem(heightSubmenu);

      button.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

      const prefsItem = new PopupMenu.PopupMenuItem('Preferences…');
      prefsItem.connect('activate', () => {
        handlers.openPreferences();
      });
      button.menu.addMenuItem(prefsItem);

      const quitItem = new PopupMenu.PopupMenuItem('Quit Ghostty');
      quitItem.connect('activate', () => {
        handlers.quit();
      });
      button.menu.addMenuItem(quitItem);

      button.menu.connect('open-state-changed', (_menu, isOpen: boolean) => {
        if (isOpen) {
          toggleItem.label.set_text(handlers.isVisible() ? 'Hide Terminal' : 'Show Terminal');
          pinItem.setToggleState(settings.get_boolean('pinned'));
          fullscreenItem.setToggleState(settings.get_boolean('fullscreen'));
          focusLossItem.setToggleState(settings.get_boolean('hide-on-focus-loss'));
          updateHeightLabel();
        }
      });
    }

    Main.panel.addToStatusArea('neoguake', button);
    this._button = button;
  }

  disable(): void {
    if (this._settings) {
      for (const id of this._settingsSignalIds) {
        this._settings.disconnect(id);
      }
    }
    this._settingsSignalIds = [];
    this._settings = null;

    if (this._button) {
      this._button.destroy();
      this._button = null;
    }
  }

  private _addBoundSwitch(
    menu: PopupMenu.PopupMenu,
    settings: Gio.Settings,
    key: string,
    label: string,
  ): PopupMenu.PopupSwitchMenuItem {
    const item = new PopupMenu.PopupSwitchMenuItem(label, settings.get_boolean(key));
    item.connect('toggled', (_item, state: boolean) => {
      if (settings.get_boolean(key) !== state) {
        settings.set_boolean(key, state);
      }
    });
    this._settingsSignalIds.push(
      settings.connect(`changed::${key}`, () => {
        item.setToggleState(settings.get_boolean(key));
      }),
    );
    menu.addMenuItem(item);
    return item;
  }
}
