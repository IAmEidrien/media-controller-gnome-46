// SPDX-License-Identifier: MIT
// GNOME 46's extension-state API; no access to the other extension's internals.
import {ExtensionInfoClient} from './extensionInfo.js';

export const SMART_PAUSE_UUID = 'smart-pause-resume@erenseymen.github.io';
const ENABLED = 1;

export function smartPauseEnabled(manager) {
    return manager.lookup(SMART_PAUSE_UUID)?.state === ENABLED;
}

export class SmartPauseWatcher {
    constructor(manager, changed) {
        this._manager = manager;
        this._signal = manager.connect('extension-state-changed', (_manager, extension) => {
            if (extension.uuid === SMART_PAUSE_UUID)
                changed();
        });
    }

    destroy() {
        if (this._signal)
            this._manager.disconnect(this._signal);
        this._signal = 0;
        this._manager = null;
    }
}

export class SmartPauseClient extends ExtensionInfoClient {
    constructor(changed) {
        super(SMART_PAUSE_UUID, info => changed(info?.state === ENABLED));
    }
}
