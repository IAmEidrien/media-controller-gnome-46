// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BUS = 'org.gnome.Shell';
const PATH = '/org/gnome/Shell';
const IFACE = 'org.gnome.Shell.Extensions';

// Preferences is a separate process. Subscribe before requesting initial state,
// and reject replies superseded by a newer state signal or a closed window.
export class ExtensionInfoClient {
    constructor(uuid, changed) {
        this._uuid = uuid;
        this._changed = changed;
        this._closed = false;
        this._serial = 0;
        this._cancel = new Gio.Cancellable();
        this._signal = Gio.DBus.session.signal_subscribe(BUS, IFACE,
            'ExtensionStateChanged', PATH, uuid, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, _n, params) => {
                this._serial++;
                this._deliver(params.deep_unpack()[1]);
            });
        this._watch = Gio.bus_watch_name(Gio.BusType.SESSION, BUS,
            Gio.BusNameWatcherFlags.NONE, () => this._refresh(), () => {
                this._serial++;
                if (!this._closed)
                    this._changed(null);
            });
    }

    _deliver(info) {
        if (!this._closed)
            this._changed(Object.fromEntries(Object.entries(info).map(([key, value]) =>
                [key, value?.deep_unpack?.() ?? value])));
    }

    _refresh() {
        if (this._closed)
            return;
        const serial = ++this._serial;
        Gio.DBus.session.call(BUS, PATH, IFACE, 'GetExtensionInfo',
            new GLib.Variant('(s)', [this._uuid]), new GLib.VariantType('(a{sv})'),
            Gio.DBusCallFlags.NONE, 2000, this._cancel, (connection, result) => {
                try {
                    const [info] = connection.call_finish(result).deep_unpack();
                    if (serial === this._serial)
                        this._deliver(info);
                } catch {
                    if (!this._closed && serial === this._serial)
                        this._changed(null);
                }
            });
    }

    destroy() {
        if (this._closed)
            return;
        this._closed = true;
        this._cancel.cancel();
        Gio.DBus.session.signal_unsubscribe(this._signal);
        Gio.bus_unwatch_name(this._watch);
    }
}
