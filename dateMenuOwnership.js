// SPDX-FileCopyrightText: Eidrien
// SPDX-License-Identifier: MIT
import Gio from 'gi://Gio';

export const QUICK_SETTINGS_TWEAKS = 'quick-settings-tweaks@qwreey';
const QST_SCHEMA = 'org.gnome.shell.extensions.quick-settings-tweaks';
const ACTIVE = 1;
const DEACTIVATING = 7;
const ACTIVATING = 8;

// Resolve the installed extension's own schema. Another install can use
// the same ID and settings path while exposing a different set of controls.
export function peerSettings(path, schemaId, key) {
    if (!path)
        return null;

    try {
        const source = Gio.SettingsSchemaSource.new_from_directory(
            Gio.File.new_for_path(path).get_child('schemas').get_path(), null, false);
        const schema = source.lookup(schemaId, false);
        if (schema?.has_key(key) && schema.get_key(key).get_value_type().dup_string() === 'b')
            return new Gio.Settings({settings_schema: schema});
    } catch {
        // The extension may be absent, unbuilt or removed during a state change.
    }
    return null;
}

export function quickSettingsOwnsDateMenu(extension) {
    if (![ACTIVE, DEACTIVATING, ACTIVATING].includes(extension?.state))
        return false;
    return peerSettings(extension.path, QST_SCHEMA, 'datemenu-hide-left-box') !== null;
}
