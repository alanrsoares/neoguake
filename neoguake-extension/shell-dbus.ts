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
    <method name="GetBackend">
      <arg name="backend" type="s" direction="out"/>
    </method>
    <method name="AdjustHeight">
      <arg name="delta" type="i" direction="in"/>
    </method>
  </interface>
</node>`;

export interface ShellDBusHandlers {
  toggle(): void;
  show(): void;
  hide(): void;
  isVisible(): boolean;
  getBackend(): string;
  adjustHeight(delta: number): void;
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
      GetBackend: () => handlers.getBackend(),
      AdjustHeight: (delta: number) => handlers.adjustHeight(delta),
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
