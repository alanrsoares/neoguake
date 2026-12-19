import Gio from 'gi://Gio';

const SHELL_DBUS_XML = `
<node>
  <interface name="org.neoguake.Shell">
    <method name="Toggle"/>
    <method name="Show"/>
    <method name="Hide"/>
    <method name="IsVisible">
      <arg name="visible" type="b" direction="out"/>
    </method>
    <method name="IsPinned">
      <arg name="pinned" type="b" direction="out"/>
    </method>
    <method name="SetPinned">
      <arg name="pinned" type="b" direction="in"/>
    </method>
    <method name="TogglePin"/>
    <method name="IsFullscreen">
      <arg name="fullscreen" type="b" direction="out"/>
    </method>
    <method name="SetFullscreen">
      <arg name="fullscreen" type="b" direction="in"/>
    </method>
    <method name="ToggleFullscreen"/>
    <method name="GetHeight">
      <arg name="height" type="i" direction="out"/>
    </method>
    <method name="SetHeight">
      <arg name="height" type="i" direction="in"/>
    </method>
    <method name="AdjustHeight">
      <arg name="delta" type="i" direction="in"/>
    </method>
    <method name="GetStatus">
      <arg name="visible" type="b" direction="out"/>
      <arg name="pinned" type="b" direction="out"/>
      <arg name="fullscreen" type="b" direction="out"/>
      <arg name="height" type="i" direction="out"/>
      <arg name="width" type="i" direction="out"/>
      <arg name="edge" type="s" direction="out"/>
      <arg name="alignment" type="s" direction="out"/>
      <arg name="monitor_mode" type="s" direction="out"/>
      <arg name="ghostty_running" type="b" direction="out"/>
      <arg name="config_path" type="s" direction="out"/>
    </method>
    <method name="Quit"/>
  </interface>
</node>`;

export type ShellStatusTuple = [
  boolean,
  boolean,
  boolean,
  number,
  number,
  string,
  string,
  string,
  boolean,
  string,
];

export interface ShellDBusHandlers {
  toggle(): void;
  show(): void;
  hide(): void;
  isVisible(): boolean;
  isPinned(): boolean;
  setPinned(pinned: boolean): void;
  togglePin(): void;
  isFullscreen(): boolean;
  setFullscreen(fullscreen: boolean): void;
  toggleFullscreen(): void;
  getHeight(): number;
  setHeight(height: number): void;
  adjustHeight(delta: number): void;
  getStatus(): ShellStatusTuple;
  quit(): void;
}

export class ShellDBus {
  private _exported: Gio.DBusExportedObject | null = null;
  private _busNameId = 0;

  enable(handlers: ShellDBusHandlers): void {
    this._exported = Gio.DBusExportedObject.wrapJSObject(SHELL_DBUS_XML, {
      Toggle: () => handlers.toggle(),
      Show: () => handlers.show(),
      Hide: () => handlers.hide(),
      IsVisible: () => handlers.isVisible(),
      IsPinned: () => handlers.isPinned(),
      SetPinned: (pinned: boolean) => handlers.setPinned(pinned),
      TogglePin: () => handlers.togglePin(),
      IsFullscreen: () => handlers.isFullscreen(),
      SetFullscreen: (fullscreen: boolean) => handlers.setFullscreen(fullscreen),
      ToggleFullscreen: () => handlers.toggleFullscreen(),
      GetHeight: () => handlers.getHeight(),
      SetHeight: (height: number) => handlers.setHeight(height),
      AdjustHeight: (delta: number) => handlers.adjustHeight(delta),
      GetStatus: () => handlers.getStatus(),
      Quit: () => handlers.quit(),
    });

    this._busNameId = Gio.bus_own_name(
      Gio.BusType.SESSION,
      'org.neoguake.Shell',
      Gio.BusNameOwnerFlags.ALLOW_REPLACEMENT | Gio.BusNameOwnerFlags.REPLACE,
      (connection) => {
        try {
          this._exported?.export(connection, '/org/neoguake/Shell');
        } catch (err) {
          console.error('Neoguake: failed to export org.neoguake.Shell', err);
        }
      },
      null,
      () => {
        try {
          this._exported?.unexport();
        } catch {
          // Already unexported
        }
      },
    );
  }

  disable(): void {
    try {
      this._exported?.unexport();
    } catch {
      // Ignore if not exported
    }
    this._exported = null;

    if (this._busNameId) {
      Gio.bus_unown_name(this._busNameId);
      this._busNameId = 0;
    }
  }
}
