import Clutter from 'gi://Clutter';
import type Gio from 'gi://Gio';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export interface IndicatorHandlers {
  toggle(): void;
  isVisible(): boolean;
  openPreferences(): void;
}

export class NeoguakeIndicator {
  private _button: PanelMenu.Button | null = null;
  private _settings: Gio.Settings | null = null;
  private _focusLossChangedId = 0;

  enable(settings: Gio.Settings, handlers: IndicatorHandlers): void {
    this.disable();
    this._settings = settings;

    const button = new PanelMenu.Button(0.0, 'Neoguake', false);
    const icon = new St.Icon({
      icon_name: 'utilities-terminal-symbolic',
      style_class: 'system-status-icon',
    });
    button.add_child(icon);

    // Left-click toggles; any other button (or keyboard) falls through to the menu.
    button.connect('event', (_actor: Clutter.Actor, event: Clutter.Event) => {
      if (event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() === 1) {
        handlers.toggle();
        return Clutter.EVENT_STOP;
      }
      return Clutter.EVENT_PROPAGATE;
    });

    if (button.menu instanceof PopupMenu.PopupMenu) {
      const toggleItem = new PopupMenu.PopupMenuItem('Show Terminal');
      toggleItem.connect('activate', () => {
        handlers.toggle();
      });
      button.menu.addMenuItem(toggleItem);

      button.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

      const focusLossItem = new PopupMenu.PopupSwitchMenuItem(
        'Hide on Focus Loss',
        settings.get_boolean('hide-on-focus-loss'),
      );
      focusLossItem.connect('toggled', (_item, state: boolean) => {
        if (settings.get_boolean('hide-on-focus-loss') !== state) {
          settings.set_boolean('hide-on-focus-loss', state);
        }
      });
      this._focusLossChangedId = settings.connect('changed::hide-on-focus-loss', () => {
        focusLossItem.setToggleState(settings.get_boolean('hide-on-focus-loss'));
      });
      button.menu.addMenuItem(focusLossItem);

      button.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

      const prefsItem = new PopupMenu.PopupMenuItem('Preferences…');
      prefsItem.connect('activate', () => {
        handlers.openPreferences();
      });
      button.menu.addMenuItem(prefsItem);

      button.menu.connect('open-state-changed', (_menu, isOpen: boolean) => {
        if (isOpen) {
          toggleItem.label.set_text(handlers.isVisible() ? 'Hide Terminal' : 'Show Terminal');
        }
      });
    }

    Main.panel.addToStatusArea('neoguake', button);
    this._button = button;
  }

  disable(): void {
    if (this._settings && this._focusLossChangedId) {
      this._settings.disconnect(this._focusLossChangedId);
      this._focusLossChangedId = 0;
    }
    this._settings = null;

    if (this._button) {
      this._button.destroy();
      this._button = null;
    }
  }
}
