import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../', import.meta.url);

// Evaluate the actual UI modules against a deliberately older GI surface. This
// checks construction and routing, not native rendering or a real MPRIS bus.
function load(file, names, api) {
    const source = readFileSync(new URL(file, root), 'utf8')
        .replace(/^import[\s\S]*?;\s*$/gm, '')
        .replace(/import\.meta\.url/g, JSON.stringify(new URL(file, root).href))
        .replace(/export default class/g, 'class')
        .replace(/export (?=(const|class|function)\b)/g, '');
    return vm.runInNewContext(`(() => { ${source}; return {${names.join(',')}}; })()`, api);
}

class Signals {
    listeners = new Map();
    blocked = new Set();
    nextId = 1;
    connect(name, callback) {
        const id = this.nextId++;
        this.listeners.set(id, {name, callback});
        return id;
    }
    disconnect(id) { assert.ok(this.listeners.delete(id)); }
    emit(name, ...args) {
        for (const listener of [...this.listeners.values()]) {
            if (listener.name === name && !this.blocked.has(listener))
                listener.callback(this, ...args);
        }
    }
    connectObject(...args) {
        const owner = args.pop();
        for (let i = 0; i < args.length; i += 2) {
            const id = this.connect(args[i], args[i + 1]);
            this.listeners.get(id).owner = owner;
        }
    }
    disconnectObject(owner) {
        for (const [id, listener] of this.listeners) {
            if (listener.owner === owner) this.listeners.delete(id);
        }
    }
}

class Actor extends Signals {
    constructor(...args) { super(); this._init(...args); }
    _init(params = {}) {
        this.children = [];
        this.classes = new Set();
        this.visible = true;
        this.clutter_text = {get_preferred_width: () => [0, (this.text?.length ?? 0) * 8]};
        Object.assign(this, params);
        if (params.child) this.add_child(params.child);
    }
    add_child(child) { child.parent = this; this.children.push(child); }
    add(child) { this.add_child(child); }
    add_suffix(child) { this.add_child(child); }
    set_child(child) { this.children = []; this.child = child; this.add_child(child); }
    get_parent() { return this.parent; }
    get_children() { return this.children; }
    set_width(width) { this.width = width; }
    set_child_at_index(child, index) {
        this.children = this.children.filter(value => value !== child);
        this.children.splice(index, 0, child);
    }
    set_style(style) { this.style = style; }
    add_style_class_name(name) { this.classes.add(name); }
    remove_style_class_name(name) { this.classes.delete(name); }
    has_style_class_name(name) { return this.classes.has(name); }
    add_css_class(name) { this.classes.add(name); }
    remove_all_transitions() {}
    remove_transition() {}
    get_transition() { return null; }
    set(params) { Object.assign(this, params); }
    set_height(height) { this.height = height; }
    get_preferred_height() { return [0, 300]; }
    get_theme_node() { return {get_vertical_padding: () => 0}; }
    block_signal_handler(id) { this.blocked.add(this.listeners.get(id)); }
    unblock_signal_handler(id) { this.blocked.delete(this.listeners.get(id)); }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    set_pivot_point() {}
    set_scale() {}
    ease(params) { Object.assign(this, params); }
    contains(actor) { return actor === this || this.children.some(child => child.contains(actor)); }
    get_transformed_position() { return [100, 0]; }
    get_transformed_size() { return [80, 30]; }
    destroy_all_children() { for (const child of this.children) child.destroy(); this.children = []; }
    destroy() { this.emit('destroy'); this.destroy_all_children(); }
}

function fixture() {
    const boxes = [];
    class BoxLayout extends Actor {
        _init(params) {
            assert.ok(!('orientation' in params), 'GNOME 46 St.BoxLayout rejects orientation');
            super._init(params);
            boxes.push(this);
        }
    }
    const schema = readFileSync(new URL('schemas/org.gnome.shell.extensions.media-controller.gschema.xml', root), 'utf8');
    const values = {};
    for (const match of schema.matchAll(/<key name="([^"]+)"[^>]*>[\s\S]*?<default>(.*?)<\/default>/g)) {
        const value = match[2];
        values[match[1]] = value.startsWith("'") ? value.slice(1, -1)
            : value === 'true' ? true : value === 'false' ? false : Number(value);
    }
    class Settings extends Signals {
        get_boolean(key) { assert.ok(key in values); return values[key]; }
        get_int(key) { assert.ok(key in values); return values[key]; }
        get_string(key) { assert.ok(key in values); return values[key]; }
        set_string(key, value) {
            if (values[key] === value) return;
            values[key] = value;
            this.emit(`changed::${key}`);
        }
        set_boolean(key, value) {
            values[key] = value;
            this.emit(`changed::${key}`);
        }
        bind(key, row, property) {
            row[property] = values[key];
            this.connect(`changed::${key}`, () => { row[property] = values[key]; });
        }
    }
    const settings = new Settings();
    values['allow-volume-above-100-percent'] = false;
    const soundSettings = new Settings();
    class Slider extends Actor {
        _init(value) {
            super._init();
            this.maximum_value = 1;
            this.value = value;
        }
        get value() { return this._value; }
        set value(value) {
            const next = Math.max(0, Math.min(value, this.maximum_value));
            if (next === this._value)
                return;
            this._value = next;
            this.emit('notify::value');
        }
    }
    class Menu extends Signals {
        box = new BoxLayout({vertical: true});
        isOpen = false;
        toggle() { this.isOpen = !this.isOpen; }
        close() { this.isOpen = false; }
        addMenuItem(item) { this.box.add_child(item); }
    }
    class PanelButton extends Actor {
        _init() {
            super._init();
            this.container = new Actor();
            this.menu = new Menu();
        }
    }
    const shellSettings = Object.assign(new Signals(), {enable_animations: false});
    class ScrollView extends Actor {
        _init(params) { super._init(params); this.vadjustment = new Actor(); }
    }
    const api = {
        _: text => text,
        global: {stage: {}},
        St: {Widget: Actor, Bin: Actor, BoxLayout, Button: Actor, Icon: Actor, Label: Actor,
            ScrollView, PolicyType: {NEVER: 0, EXTERNAL: 1, AUTOMATIC: 2},
            DirectionType: {UP: 0, DOWN: 1, TAB_FORWARD: 2, TAB_BACKWARD: 3},
            ThemeContext: {get_for_stage: () => ({scale_factor: 1})},
            Settings: {get: () => shellSettings}},
        Clutter: {Orientation: {HORIZONTAL: 0, VERTICAL: 1}, ActorAlign: {CENTER: 0, START: 1, END: 2},
            EventType: {BUTTON_PRESS: 1, TOUCH_BEGIN: 2, BUTTON_RELEASE: 3, SCROLL: 4},
            ScrollDirection: {UP: 0, DOWN: 1, LEFT: 2, RIGHT: 3, SMOOTH: 4},
            ScrollFinishFlags: {VERTICAL: 2},
            EventFlags: {FLAG_POINTER_EMULATED: 1 << 5},
            BUTTON_PRIMARY: 1, BUTTON_MIDDLE: 2, BUTTON_SECONDARY: 3,
            EVENT_PROPAGATE: 0, EVENT_STOP: 1,
            BinLayout: class {}, FixedLayout: class {}, AnimationMode: {LINEAR: 0}},
        GObject: {registerClass: (...args) => args.at(-1), TYPE_STRING: 0, TYPE_INT: 1},
        Pango: {EllipsizeMode: {END: 0, NONE: 1}, WrapMode: {WORD_CHAR: 0}},
        // No ButtonRow: it is not part of libadwaita 1.5.
        Adw: {PreferencesPage: Actor, PreferencesGroup: Actor, ActionRow: Actor,
            SwitchRow: Actor, ComboRow: Actor, SpinRow: Actor},
        Gtk: {Button: Actor, Adjustment: Actor, Align: {CENTER: 0},
            StringList: {new: labels => labels}},
        Gio: {Settings: class {
            constructor({schema_id}) {
                assert.equal(schema_id, 'org.gnome.desktop.sound');
                return soundSettings;
            }
        }, FileIcon: Actor, File: {new_for_uri: () => ({get_parent: () => ({resolve_relative_path: path => path})})}, SettingsBindFlags: {DEFAULT: 0, GET: 1}, FileQueryInfoFlags: {NONE: 0}},
        GLib: {PRIORITY_DEFAULT: 0, get_monotonic_time: () => 0,
            timeout_add: () => 1, timeout_add_seconds: () => 2, Source: {remove() {}}},
        Main: {},
        QUICK_SETTINGS_TWEAKS: 'quick-settings-tweaks@qwreey',
        quickSettingsOwnsDateMenu: info => info?.state === 1 && info.dateMenu === true,
        ExtensionInfoClient: class {
            constructor(uuid, changed) { this.uuid = uuid; this.changed = changed; api.dateMenuClient = this; }
            destroy() { this.destroyed = true; }
        },
        Gvc: {MixerControlState: {READY: 1}},
        PlayerKind: {BROWSER: 'browser'},
        SmartPauseClient: class {
            constructor(changed) { this.changed = changed; api.smartPauseClient = this; }
            destroy() { this.destroyed = true; }
        },
        Extension: class {},
        ExtensionPreferences: class {getSettings() { return settings; }},
        Slider,
        PanelMenu: {Button: PanelButton},
        PopupMenu: {PopupBaseMenuItem: Actor},
        BackdropMaker: class {make() { return Promise.resolve(null); } destroy() {}},
        artCacheDir: () => ({
            enumerate_children_async: (...args) => args.at(-1)(
                {enumerate_children_finish: () => { throw Error('empty cache'); }}, null),
        }),
    };
    Object.assign(api, load('transport.js', ['US_PER_SECOND', 'loopIconName', 'nextLoopStatus',
        'playPauseIconName', 'seekOffset', 'setToggleStyle', 'setReactive', 'syncHover', 'verticalScrollDelta', 'volumeIconName'], api));
    Object.assign(api, load('panelActions.js', ['activatePanelAction'], api));
    Object.assign(api, load('panelActionOptions.js', ['CLICK_ACTIONS'], api));
    Object.assign(api, load('compat.js', ['boxOrientation'], api));
    Object.assign(api, load('lyricsPanel.js', ['LyricsPanel', 'lyricsIcon'], api));
    Object.assign(api, load('equalizer.js', ['Equalizer'], api));
    Object.assign(api, load('scrollingLabel.js', ['ScrollingLabel'], api));
    Object.assign(api, load('artCache.js', ['cssUrl'], api));
    Object.assign(api, load('cardList.js', ['CardList'], api));
    Object.assign(api, load('playerList.js', ['PlayerList'], api));
    Object.assign(api, load('outputList.js', ['OutputList'], api));
    Object.assign(api, load('playerVolume.js', ['StreamVolume'], api));
    Object.assign(api, load('shellMediaControls.js', ['ShellMediaControls'], api));
    Object.assign(api, load('mediaCard.js', ['MediaCard'], api));
    Object.assign(api, load('smartPause.js', ['smartPauseEnabled', 'SmartPauseWatcher', 'SMART_PAUSE_UUID'], api));
    const {MediaIndicator, MediaControlsExtension} = load('extension.js', ['MediaIndicator', 'MediaControlsExtension'], api);
    const {MediaControlsPreferences} = load('prefs.js', ['MediaControlsPreferences'], api);
    const manager = new Signals();
    manager.activePlayer = null;
    manager.controllablePlayers = [];
    manager.cyclePlayer = () => {};
    manager.selectPlayer = () => {};
    let preferencesOpened = 0;
    const mixer = Object.assign(new Signals(), {
        get_state: () => api.Gvc.MixerControlState.READY,
        get_sink_inputs: () => mixer.streams,
        get_vol_max_norm: () => 100,
        get_vol_max_amplified: () => 150,
        streams: [],
    });
    const outputs = Object.assign(new Signals(), {outputs: [], active: null, activeId: null, mixer});
    const indicator = new MediaIndicator({openPreferences() { preferencesOpened++; }}, settings,
        {resolve: async () => null}, {lookup: async () => null}, manager, outputs);
    return {api, values, settings, indicator, manager, boxes, MediaControlsPreferences, MediaControlsExtension,
        mixer, soundSettings, preferencesOpened: () => preferencesOpened};
}

test('output rows retain GNOME 46 accents and selection sends no playback commands', () => {
    const f = fixture();
    const card = f.indicator._card;
    const output = {id: 7, name: 'Speakers', origin: '', kind: 'built-in', gicon: {}};
    card._soundOutputs.outputs = [output];
    card._soundOutputs.activeId = output.id;
    card._outputList.setOutputs([output], output.id);
    card._outputList.setAccentColor('rgb(220, 30, 40)');
    card._outputList.open();
    const row = card._outputList._rows.get(output.id);
    assert.equal(row.check.opacity, 255);
    assert.ok(row.tile.style.includes('rgb(220, 30, 40)'));
    let selected;
    card._soundOutputs.select = id => { selected = id; };
    f.manager.keepPlaying = () => { throw Error('Unexpected playback resume'); };
    card.emit('output-selected', output.id);
    assert.equal(selected, output.id);
});

test('upstream hover repair clears insensitive controls and restores hover under the pointer', () => {
    const f = fixture();
    const actor = new Actor({reactive: true, track_hover: true, mapped: true, hover: true});
    const child = new Actor();
    actor.add_child(child);
    f.api.global.get_pointer = () => [25, 30];
    f.api.Clutter.PickMode = {REACTIVE: 1};
    f.api.global.stage.get_actor_at_pos = () => child;
    f.api.setReactive(actor, false);
    assert.equal(actor.hover, false);
    f.api.setReactive(actor, true);
    assert.equal(actor.hover, true);
    f.api.global.stage.get_actor_at_pos = () => new Actor();
    f.api.syncHover(actor);
    assert.equal(actor.hover, false);
});

test('a finished one-pass scrolling title is not restarted by hover or menu style changes', () => {
    const f = fixture();
    const label = f.indicator._label;
    label._scrolling = true;
    label._text = 'A title that is much too long to fit';
    label._width = 20;
    let starts = 0;
    label._start = () => starts++;
    label._update(true);
    assert.equal(starts, 1);
    label._showStatic();
    label._first.emit('style-changed');
    assert.equal(starts, 1);
    f.api.St.Settings.get().emit('notify::enable-animations');
    assert.equal(starts, 2, 'an accessibility animation change can restart it');
    label.destroy();
    f.api.St.Settings.get().emit('notify::enable-animations');
    assert.equal(starts, 2, 'destroy disconnects the settings listener');
});

test('lyrics reject stale track responses and clean up settings on destruction', async () => {
    const f = fixture();
    const panel = f.indicator._card._lyrics;
    panel._open = panel._active = true;
    const track = title => ({busName: 'player', title, artists: ['Artist'], album: '',
        length: 100e6, url: '', lyrics: '', rate: 1, isPlaying: false});
    let finish;
    panel._source = {lookup: () => new Promise(resolve => { finish = resolve; })};
    panel.update(track('First'));
    const oldLookup = panel._lookup();
    panel.update(track('Second'));
    finish({synced: false, lines: [{time: null, text: 'Stale first lyrics'}]});
    await oldLookup;
    assert.equal(panel._statusLabel.text, '');
    assert.equal(panel._statusLabel.visible, false);
    assert.equal(panel._linesBox.children.length, 0);
    panel._source = {lookup: async () => ({synced: false,
        lines: [{time: null, text: 'Second lyrics'}]})};
    await panel._lookup();
    assert.equal(panel._linesBox.children[0].child.text, 'Second lyrics');
    panel.destroy();
    assert.ok([...f.settings.listeners.values()].every(listener => listener.owner !== panel));
    assert.equal(panel._timers.size, 0);
});

test('failed position polls retain the last position and lyrics toggle follows theme accents', async () => {
    const f = fixture();
    const card = f.indicator._card;
    card._player = {getPosition: async () => null};
    card._position = 123456;
    card._refreshPosition();
    await Promise.resolve();
    assert.equal(card._position, 123456);
    card._accentColor = 'rgba(224, 27, 36, 1)';
    card._lyricsButton.checked = true;
    card._lyricsButton.emit('notify::checked');
    assert.equal(card._lyricsButton.child.style, 'color: rgba(224, 27, 36, 1);');
    card._lyricsButton.checked = false;
    card._lyricsButton.emit('notify::checked');
    assert.equal(card._lyricsButton.child.style, null);
});

test('panel, card, scrolling label and equalizer construct with GNOME 46 box properties', () => {
    const f = fixture();
    assert.ok(f.boxes.length >= 14, 'all nested layouts are constructed');
    assert.equal(f.indicator._card._content.vertical, true);
    assert.equal(f.indicator._box.vertical, false);
    assert.equal(f.indicator._card._equalizer.vertical, false);
    assert.equal(f.indicator._label._box.vertical, false);
    f.indicator._card.destroy();
    f.indicator._label.destroy();
    assert.ok([...f.settings.listeners.values()].every(listener => listener.owner === f.indicator),
        'destroying the card removes its manually connected settings signals');
});

test('all preferences pages construct without libadwaita 1.6 ButtonRow', () => {
    const f = fixture();
    const prefs = new f.MediaControlsPreferences();
    const pages = [];
    prefs.fillPreferencesWindow({set_default_size() {}, add: page => pages.push(page), connect() {}});
    assert.equal(pages.length, 3);
    const maintenance = pages[2];
    const clearRow = maintenance.children[0].children[1];
    const resetRow = maintenance.children[1].children[0];
    let cleared = 0;
    let reset = 0;
    prefs._onClearCache = () => cleared++;
    prefs._onReset = () => reset++;
    assert.ok(clearRow.activatable_widget.classes.has('destructive-action'));
    clearRow.activatable_widget.emit('clicked');
    resetRow.activatable_widget.emit('clicked');
    assert.equal(cleared, 1);
    assert.equal(reset, 1);
});

test('GNOME 46 panel presses open the card while transport clicks control playback', () => {
    const f = fixture();
    const press = x => ({type: () => 1, get_button: () => 1, get_coords: () => [x, 10]});
    f.indicator._controlsBox.visible = true;
    f.indicator.vfunc_event(press(120));
    assert.equal(f.indicator.menu.isOpen, false);
    let toggled = 0;
    f.manager.activePlayer = {playPause: () => toggled++};
    f.indicator._playButton.emit('clicked');
    assert.equal(toggled, 1);
    f.indicator.vfunc_event(press(50));
    assert.equal(f.indicator.menu.isOpen, true);
});

test('default panel shortcuts route each button once, preserving transport and touch input', () => {
    const f = fixture();
    f.indicator._card.setPlayer = () => {};
    f.indicator._card.setPlayers = () => {};
    const calls = [];
    f.manager.activePlayer = {
        canControl: true, canPlay: true, canPause: true, canRaise: true,
        playPause: () => calls.push('play-pause'), raise: () => calls.push('raise'),
    };
    const event = (button, type = 1, x = 50) => ({
        type: () => type, get_button: () => button, get_coords: () => [x, 10],
    });
    assert.equal(f.indicator.vfunc_event(event(1)), f.api.Clutter.EVENT_STOP);
    assert.equal(f.indicator.menu.isOpen, true);
    f.indicator.vfunc_event(event(3));
    assert.equal(f.indicator.menu.isOpen, true, 'playback does not toggle the menu');
    f.indicator.vfunc_event(event(2));
    assert.equal(f.indicator.menu.isOpen, false, 'focus closes an open card');
    assert.deepEqual(calls, ['play-pause', 'raise']);

    f.indicator._controlsBox.visible = true;
    for (const button of [1, 2, 3])
        assert.equal(f.indicator.vfunc_event(event(button, 1, 120)), f.api.Clutter.EVENT_PROPAGATE);
    assert.deepEqual(calls, ['play-pause', 'raise'], 'no shortcut on a transport control');
    f.indicator._playButton.emit('clicked');
    assert.equal(calls.length, 3);
    f.indicator.vfunc_event(event(1, 3));
    f.indicator.vfunc_event(event(10));
    assert.equal(calls.length, 3, 'release and extra buttons are ignored');
    f.indicator.vfunc_event(event(undefined, 2));
    assert.equal(f.indicator.menu.isOpen, true, 'touch follows primary mapping');

    // Use real settings notifications: the new action applies without a reload.
    f.settings.set_string('left-click-action', 'preferences');
    f.indicator.vfunc_event(event(1));
    assert.equal(f.preferencesOpened(), 1);
    assert.equal(f.indicator.menu.isOpen, false);
    f.settings.set_string('left-click-action', 'none');
    assert.equal(f.indicator.vfunc_event(event(1)), f.api.Clutter.EVENT_PROPAGATE);
    assert.equal(f.preferencesOpened(), 1);
    f.manager.activePlayer = null;
    assert.doesNotThrow(() => f.indicator.vfunc_event(event(2)));
    assert.doesNotThrow(() => f.indicator.vfunc_event(event(3)));
});

test('Panel preferences order, schema choices and dependent symbolic switch stay in step', () => {
    const f = fixture();
    const prefs = new f.MediaControlsPreferences();
    const panel = prefs._panelPage(f.settings);
    assert.deepEqual(panel.children.map(group => group.title),
        ['Placement', 'Actions', 'Playback controls', 'Notification list',
            'Track information', 'Scrolling text']);
    assert.equal(f.values['hide-shell-media-controls'], false);
    const actions = panel.children[1];
    assert.deepEqual(actions.children.map(row => row.title),
        ['Left click', 'Middle click', 'Right click', 'Back button', 'Forward button', 'Scroll up', 'Scroll down']);
    assert.deepEqual(actions.children.map(row => row.model[row.selected]),
        ['Open / close menu', 'Focus player', 'Play / pause', 'Previous player', 'Next player', 'Player volume up', 'Player volume down']);
    const schema = readFileSync(new URL('schemas/org.gnome.shell.extensions.media-controller.gschema.xml', root), 'utf8');
    const enumXml = schema.match(/<enum id="[^\"]+\.click-action">([\s\S]*?)<\/enum>/)[1];
    const nicks = [...enumXml.matchAll(/nick="([^\"]+)"/g)].map(match => match[1]);
    assert.deepEqual(nicks, Array.from(f.api.CLICK_ACTIONS));
    assert.equal(actions.children[0].model.length, nicks.length);
    for (const row of actions.children)
        assert.deepEqual(row.model, actions.children[0].model, 'scroll and clicks offer identical actions');
    actions.children[0].selected = nicks.indexOf('previous');
    actions.children[0].emit('notify::selected');
    assert.equal(f.settings.get_string('left-click-action'), 'previous');
    f.settings.set_string('left-click-action', 'menu');
    assert.equal(actions.children[0].selected, nicks.indexOf('menu'));

    const track = panel.children.find(group => group.title === 'Track information');
    assert.equal(track.children[0].title, 'Player icon');
    const symbolic = track.children[1];
    assert.equal(symbolic.title, 'Prefer symbolic icons');
    assert.equal(symbolic.active, true);
    assert.equal(symbolic.sensitive, true);
    f.values['show-player-icon'] = false;
    f.settings.emit('changed::show-player-icon');
    assert.equal(symbolic.sensitive, false);
    assert.equal(symbolic.active, true, 'disabling the icon preserves the preference');
    f.values['show-player-icon'] = true;
    f.settings.emit('changed::show-player-icon');
    assert.equal(symbolic.sensitive, true);
});

test('side buttons cycle by default and accept every shared action via live settings', () => {
    const f = fixture();
    f.indicator._card.setPlayer = () => {};
    f.indicator._card.setPlayers = () => {};
    const cycles = [];
    f.manager.cyclePlayer = direction => cycles.push(direction);
    const click = button => f.indicator.vfunc_event({
        type: () => f.api.Clutter.EventType.BUTTON_PRESS,
        get_button: () => button, get_coords: () => [50, 10],
    });
    assert.equal(click(8), f.api.Clutter.EVENT_STOP);
    assert.equal(click(9), f.api.Clutter.EVENT_STOP);
    assert.deepEqual(cycles, [-1, 1]);
    assert.equal(f.indicator.menu.isOpen, false);
    f.settings.set_string('forward-click-action', 'menu');
    click(9);
    assert.equal(f.indicator.menu.isOpen, true);
    f.settings.set_string('back-click-action', 'none');
    assert.equal(click(8), f.api.Clutter.EVENT_PROPAGATE);
    assert.deepEqual(cycles, [-1, 1]);
});

test('smooth player cycling keeps gesture fractions across its own selections', () => {
    const f = fixture();
    f.indicator._card.setPlayer = () => {};
    f.indicator._card.setPlayers = () => {};
    const players = [{id: 0}, {id: 1}, {id: 2}];
    let index = 0;
    f.manager.activePlayer = players[index];
    const cycles = [];
    f.manager.cyclePlayer = direction => {
        cycles.push(direction);
        index = (index + direction + players.length) % players.length;
        f.manager.activePlayer = players[index];
    };
    f.settings.set_string('scroll-down-action', 'next-player');
    f.settings.set_string('scroll-up-action', 'previous-player');
    const smooth = dy => f.indicator.vfunc_event({
        type: () => f.api.Clutter.EventType.SCROLL,
        get_scroll_direction: () => f.api.Clutter.ScrollDirection.SMOOTH,
        get_scroll_delta: () => [0, dy],
    });
    smooth(1.5);
    smooth(0.5);
    assert.deepEqual(cycles, [1, 1]);
    assert.equal(f.manager.activePlayer, players[2]);
    smooth(-2);
    assert.deepEqual(cycles, [1, 1, -1, -1]);
    assert.equal(f.manager.activePlayer, players[0]);
    smooth(0.75);
    f.manager.activePlayer = players[1];
    smooth(0.25);
    assert.equal(cycles.length, 4, 'external selection clears the fraction');
    assert.equal(f.indicator.menu.isOpen, false);
});

test('symbolic preference changes only the panel icon style, retaining its real icon and size', () => {
    const f = fixture();
    const icon = f.indicator._playerIcon;
    const appIcon = {name: 'org.gnome.Rhythmbox'};
    // The card's native artwork/download behavior is tested separately.
    f.indicator._card.setPlayer = () => {};
    f.indicator._card.setPlayers = () => {};
    f.manager.activePlayer = {appIcon, canPlay: true, title: '', artist: ''};
    f.indicator.sync();
    assert.equal(icon.gicon, appIcon, 'Shell receives the original GIcon for fallback lookup');
    assert.equal(icon.icon_size, 16);
    assert.ok(icon.classes.has('mc-player-icon-symbolic'));
    assert.ok(!icon.classes.has('mc-mode-on'), 'symbolic icons do not get the accent mode color');
    const originalStyles = new Set(f.indicator._card._artFallback.classes);
    f.values['prefer-symbolic-icons'] = false;
    f.settings.emit('changed::prefer-symbolic-icons');
    assert.ok(!icon.classes.has('mc-player-icon-symbolic'));
    assert.equal(icon.gicon, appIcon);
    assert.deepEqual(f.indicator._card._artFallback.classes, originalStyles);
    f.values['prefer-symbolic-icons'] = true;
    f.settings.emit('changed::prefer-symbolic-icons');
    assert.ok(icon.classes.has('mc-player-icon-symbolic'));
    const css = readFileSync(new URL('stylesheet.css', root), 'utf8');
    assert.match(css, /\.mc-player-icon\s*\{\s*-st-icon-style: requested;/);
    assert.match(css, /\.mc-player-icon\.mc-player-icon-symbolic\s*\{\s*-st-icon-style: symbolic;/);
});

test('wheel shortcuts change selected-player volume and accept live remapping without opening the menu', () => {
    const f = fixture();
    f.indicator._card.setPlayer = () => {};
    f.indicator._card.setPlayers = () => {};
    const writes = [];
    const player = {
        canControl: true, volume: 0.5, appIcon: {},
        setVolume(value) { this.volume = value; writes.push(value); },
    };
    f.manager.activePlayer = player;
    const {UP, DOWN, LEFT, RIGHT} = f.api.Clutter.ScrollDirection;
    const wheel = direction => ({
        type: () => f.api.Clutter.EventType.SCROLL,
        get_scroll_direction: () => direction,
        // Deliberately over a transport button: scrolling applies throughout.
        get_coords: () => [120, 10],
    });
    assert.equal(f.indicator.vfunc_event(wheel(UP)), f.api.Clutter.EVENT_STOP);
    assert.equal(player.volume, 0.55);
    f.indicator.vfunc_event(wheel(DOWN));
    assert.equal(player.volume, 0.5);
    assert.equal(f.indicator.menu.isOpen, false);
    for (const direction of [LEFT, RIGHT])
        assert.equal(f.indicator.vfunc_event(wheel(direction)), f.api.Clutter.EVENT_PROPAGATE);
    assert.deepEqual(writes, [0.55, 0.5]);
    f.settings.set_string('scroll-up-action', 'preferences');
    f.indicator.vfunc_event(wheel(UP));
    assert.equal(f.preferencesOpened(), 1);
    f.settings.set_string('scroll-down-action', 'menu');
    f.indicator.vfunc_event(wheel(DOWN));
    assert.equal(f.indicator.menu.isOpen, true);
    f.settings.set_string('scroll-up-action', 'none');
    assert.equal(f.indicator.vfunc_event(wheel(UP)), f.api.Clutter.EVENT_PROPAGATE);
    assert.equal(f.preferencesOpened(), 1);
    f.settings.set_string('scroll-down-action', 'volume-down');
    f.manager.activePlayer = null;
    assert.doesNotThrow(() => f.indicator.vfunc_event(wheel(DOWN)));
});

test('smooth vertical scrolling counts whole steps and drops partial input on leave, remapping or player changes', () => {
    const f = fixture();
    f.indicator._card.setPlayer = () => {};
    f.indicator._card.setPlayers = () => {};
    f.settings.set_string('scroll-up-action', 'preferences');
    f.settings.set_string('scroll-down-action', 'preferences');
    const smooth = (dy, dx = 0) => f.indicator.vfunc_event({
        type: () => f.api.Clutter.EventType.SCROLL,
        get_scroll_direction: () => f.api.Clutter.ScrollDirection.SMOOTH,
        get_scroll_delta: () => [dx, dy],
    });
    smooth(-0.5);
    assert.equal(f.preferencesOpened(), 0, 'fractional packets do not each run a shortcut');
    smooth(-0.5);
    assert.equal(f.preferencesOpened(), 1, 'one whole vertical step runs it once');
    smooth(2);
    assert.equal(f.preferencesOpened(), 3, 'multiple whole steps are preserved');
    for (const [dy, dx] of [[0, 1], [0.1, 1], [NaN, 0], [Infinity, 0]])
        assert.equal(smooth(dy, dx), f.api.Clutter.EVENT_PROPAGATE);
    assert.equal(f.preferencesOpened(), 3);
    smooth(-0.75);
    f.indicator.emit('leave-event');
    smooth(-0.25);
    assert.equal(f.preferencesOpened(), 3, 'leaving discards the previous partial step');
    smooth(0.75);
    assert.equal(f.preferencesOpened(), 3, 'reversing direction discards opposite remainder');
    f.manager.activePlayer = {};
    smooth(0.25);
    assert.equal(f.preferencesOpened(), 3, 'another player starts with no carried input');
    smooth(0.5);
    f.settings.set_string('scroll-down-action', 'none');
    assert.equal(smooth(1), f.api.Clutter.EVENT_PROPAGATE);
    f.settings.set_string('scroll-down-action', 'preferences');
    smooth(0.25);
    assert.equal(f.preferencesOpened(), 3, 'changing actions clears accumulated input');
    smooth(0.75);
    assert.equal(f.preferencesOpened(), 4);
    for (let i = 0; i < 10; i++)
        smooth(-0.1);
    assert.equal(f.preferencesOpened(), 5, 'fractional wheel packets do not lose a tick to rounding');
});

test('large fallback app icons retain fixed artwork and panel sizes', () => {
    const f = fixture();
    const card = f.indicator._card;
    const largeIcon = {nativeWidth: 4096, nativeHeight: 4096};
    card._setFallbackIcon({appIcon: largeIcon, hasAppIcon: true});
    assert.equal(card._artFallback.gicon, largeIcon);
    assert.equal(card._artFallback.icon_size, 60);
    assert.match(card._artButton.style, /width: 136px; height: 136px;/);
    assert.equal(f.indicator._playerIcon.icon_size, 16);
    f.values['card-art-size'] = 'medium';
    f.settings.emit('changed::card-art-size');
    assert.equal(card._artFallback.icon_size, 46);
    assert.match(card._artButton.style, /width: 104px; height: 104px;/);
});

test('live accents reach panel/card modes without replacing artwork or coloring ordinary icons', () => {
    const f = fixture();
    const player = Object.assign(new Signals(), {
        title: 'Track', artist: 'Artist', album: '', appIcon: {}, hasAppIcon: true,
        artUrl: null, length: 60_000_000, identity: 'Player', isPlaying: false,
        canPlay: true, canRaise: true, canSeek: true, canShuffle: true, canLoop: true,
        shuffle: true, loopStatus: 'Playlist', getPosition: async () => 1_000_000,
    });
    f.manager.activePlayer = player;
    f.indicator.sync();
    const card = f.indicator._card;
    card._artPath = '/tmp/cover art.png';
    card._artButton.hover = true;
    f.indicator.setAccentColor('rgba(224, 27, 36, 1)');
    for (const mode of [f.indicator._shuffleButton, f.indicator._loopButton,
        card._shuffleButton, card._loopButton]) {
        assert.equal(mode.child.style, 'color: rgba(224, 27, 36, 1);');
        assert.ok(mode.classes.has('mc-mode-on'));
    }
    assert.equal(card._positionLabel.style, 'color: rgba(224, 27, 36, 1);');
    assert.equal(card._remainingLabel.style, card._positionLabel.style);
    assert.match(card._slider.style, /-barlevel-active-background-color: rgba\(224, 27, 36, 1\)/);
    assert.ok(card._equalizer._bars.every(bar =>
        bar.style === 'background-color: rgba(224, 27, 36, 1);'));
    const geometry = /width: 136px; height: 136px; border-radius: 22px;/;
    assert.match(card._artButton.style, geometry);
    assert.match(card._artButton.style, /background-image: url\("\/tmp\/cover art.png"\)/);
    assert.match(card._artButton.style, /border-color: rgba\(224, 27, 36, 1\)/);
    f.indicator.setAccentColor('rgba(145, 65, 172, 1)');
    assert.equal(card._loopButton.child.style, 'color: rgba(145, 65, 172, 1);');
    assert.match(card._artButton.style, geometry);
    assert.equal(f.indicator._playerIcon.style, undefined);
    assert.equal(card._playButton.child.style, undefined);
    card._artButton.hover = false;
    card._artButton.emit('notify::hover');
    assert.doesNotMatch(card._artButton.style, /border-color/);
    card._artButton.emit('key-focus-in');
    assert.match(card._artButton.style, /border-color/);
    player.canRaise = false;
    player.shuffle = false;
    player.loopStatus = 'None';
    player.emit('changed');
    f.indicator.sync();
    assert.doesNotMatch(card._artButton.style, /border-color/);
    for (const mode of [f.indicator._shuffleButton, f.indicator._loopButton,
        card._shuffleButton, card._loopButton]) {
        assert.equal(mode.child.style, null);
        assert.ok(!mode.classes.has('mc-mode-on'));
    }
});

test('GNOME 46 does not subscribe to the unavailable Shell light-style signal', () => {
    const f = fixture();
    const shell = f.api.St.Settings.get();
    assert.ok([...shell.listeners.values()].every(item => item.name !== 'notify::color-scheme'));
    assert.ok(!f.indicator.menu.box.classes.has('mc-light'));
});

test('player list keeps selection, accents and stale artwork isolated by row', async () => {
    const f = fixture();
    const list = f.indicator._card._playerList;
    const player = (busName, title) => Object.assign(new Signals(), {
        busName, displayTitle: title, displayName: busName, artist: 'Artist',
        appIcon: {}, artUrl: null, isPlaying: false,
    });
    const first = player('First', 'Track one');
    const second = player('Second', 'Track two');
    list.setPlayers([first, second], second.busName);
    list.setAccentColor('rgba(224, 27, 36, 1)');
    list.open();
    assert.equal(list._rowsBox.children[0], list._rows.get('Second').button);
    assert.equal(list._rows.get('Second').check.opacity, 255);
    assert.equal(list._rows.get('First').check.opacity, 0);
    for (const row of list._rows.values())
        assert.equal(row.check.style, 'color: rgba(224, 27, 36, 1);');
    let selected;
    list.connect('player-selected', (_list, name) => { selected = name; });
    list._rows.get('First').button.emit('clicked');
    assert.equal(selected, 'First');
    let resolveArt;
    list._artCache.resolve = () => new Promise(resolve => { resolveArt = resolve; });
    first.artUrl = 'old';
    first.emit('changed');
    const row = list._rows.get('First');
    list.setPlayers([second], second.busName);
    resolveArt('/tmp/stale-cover.png');
    await Promise.resolve();
    assert.equal(row.art.style, null);
    assert.ok([...first.listeners.values()].every(item => item.owner !== list));
    list.close();
});

test('new card volume slider follows player capabilities and the fork accent', () => {
    const f = fixture();
    const card = f.indicator._card;
    const writes = [];
    const player = Object.assign(new Signals(), {
        busName: 'player', displayTitle: 'Track', displayName: 'Player', title: 'Track',
        artist: '', album: '', appIcon: {}, hasAppIcon: true, artUrl: null,
        length: 0, volume: 0.5, canSetVolume: true, isPlaying: false,
        getPosition: async () => 0,
        setVolume: value => writes.push(value),
    });
    card.setPlayer(player);
    assert.equal(card._volumeBox.visible, true);
    assert.equal(card._volumeSlider.value, 0.5);
    card._volumeSlider.value = 0.7;
    assert.deepEqual(writes, [0.7]);
    card.setAccentColor('rgba(224, 27, 36, 1)');
    assert.match(card._volumeSlider.style, /-barlevel-active-background-color: rgba\(224, 27, 36, 1\)/);
    player.canSetVolume = false;
    card.sync();
    assert.equal(card._volumeBox.visible, false);
    card.destroy();
    assert.equal(card._volumeHoldId, 0);
});


test('card follows the Shell overamplification setting without writing volume on toggle', () => {
    const f = fixture();
    const card = f.indicator._card;
    const slider = card._volumeSlider;
    const color = 'rgba(224, 27, 36, 1)';
    const key = 'allow-volume-above-100-percent';
    const writes = [];
    const player = Object.assign(new Signals(), {
        busName: 'player', displayTitle: 'Track', displayName: 'Player', title: 'Track',
        artist: '', album: '', appIcon: {}, hasAppIcon: true, artUrl: null,
        length: 0, volume: 1.3, canSetVolume: true, isPlaying: false,
        getPosition: async () => 0,
        setVolume: (value, maximum) => writes.push([value, maximum]),
    });
    card.setPlayer(player);
    card.setAccentColor(color);
    assert.equal(slider.maximum_value, 1);
    assert.equal(slider.value, 1);
    assert.equal(slider.has_style_class_name('mc-volume-normal'), true);
    assert.equal(slider.style, `color: ${color}; -barlevel-active-background-color: ${color};`);

    f.soundSettings.set_boolean(key, true);
    assert.equal(slider.maximum_value, 1.5);
    assert.equal(slider.value, 1.3);
    assert.equal(card._volumeIcon.icon_name, 'audio-volume-overamplified-symbolic');
    assert.equal(slider.has_style_class_name('mc-volume-normal'), false);
    assert.equal(slider.style, `-barlevel-active-background-color: ${color};`);
    assert.equal(card._slider.maximum_value, 1, 'the seek slider does not gain an amplified range');
    assert.deepEqual(writes, []);

    slider.value = 1;
    assert.equal(card._volumeIcon.icon_name, 'audio-volume-high-symbolic');
    slider.value = 1.4;
    assert.equal(card._volumeIcon.icon_name, 'audio-volume-overamplified-symbolic');
    f.soundSettings.set_boolean(key, false);
    assert.equal(slider.maximum_value, 1);
    assert.equal(slider.value, 1);
    assert.equal(card._volumeIcon.icon_name, 'audio-volume-high-symbolic');
    assert.equal(slider.has_style_class_name('mc-volume-normal'), true);
    assert.equal(card._volumeHoldId, 0);
    assert.deepEqual(writes, [[1, 1.5], [1.4, 1.5]]);

    card.destroy();
    assert.equal(f.soundSettings.listeners.size, 0);
});

test('Smart Pause owns automatic playback while enabled; preferences retain the saved choice', () => {
    const f = fixture();
    const prefs = new f.MediaControlsPreferences();
    let close;
    prefs.fillPreferencesWindow({set_default_size() {}, add() {}, connect(_name, cb) { close = cb; }});
    const row = prefs._exclusiveRowWidget;
    assert.equal(row.use_markup, false, 'the extension name contains a literal ampersand');
    f.settings.set_boolean('pause-others-on-play', true);
    assert.equal(row.active, true);
    f.api.smartPauseClient.changed(true);
    assert.equal(row.active, false);
    assert.equal(row.sensitive, false);
    assert.match(row.subtitle, /Smart Pause/);
    f.settings.set_boolean('pause-others-on-play', true);
    assert.equal(row.active, false, 'external setting writes cannot bypass the override');
    assert.equal(f.values['pause-others-on-play'], true, 'saved preference is not overwritten');
    f.api.smartPauseClient.changed(false);
    assert.equal(row.active, true);
    assert.equal(row.sensitive, true);
    close();
    assert.equal(f.api.smartPauseClient.destroyed, true);

    let state = 2;
    const extensions = Object.assign(new Signals(), {lookup: () => ({state})});
    f.api.Main.extensionManager = extensions;
    const extension = new f.MediaControlsExtension();
    extension._settings = f.settings;
    extension._manager = {};
    const watcher = new f.api.SmartPauseWatcher(extensions, () => extension._applyExclusivePlayback());
    extension._applyExclusivePlayback();
    assert.equal(extension._manager.exclusivePlayback, true);
    for (const next of [1, 2, 3, 6, 1]) {
        state = next;
        extensions.emit('extension-state-changed', {uuid: f.api.SMART_PAUSE_UUID});
        assert.equal(extension._manager.exclusivePlayback, next !== 1);
    }
    watcher.destroy();
    watcher.destroy();
    assert.equal(extensions.listeners.size, 0);
});

test('date menu ownership hides the preferences group and preserves native-media settings', () => {
    const f = fixture();
    const prefs = new f.MediaControlsPreferences();
    let close;
    prefs.fillPreferencesWindow({set_default_size() {}, add() {}, connect(_name, cb) { close = cb; }});
    const group = prefs._shellControlsGroup;
    const client = f.api.dateMenuClient;
    const key = 'hide-shell-media-controls';
    f.settings.set_boolean(key, true);
    assert.equal(client.uuid, f.api.QUICK_SETTINGS_TWEAKS);
    client.changed({state: 1, dateMenu: false});
    assert.equal(group.visible, true);
    client.changed({state: 1, dateMenu: true});
    assert.equal(group.visible, false);
    assert.equal(f.settings.get_boolean(key), true);
    client.changed(null);
    assert.equal(group.visible, true);
    assert.equal(f.settings.get_boolean(key), true);
    close();
    assert.equal(client.destroyed, true);
});

test('browser volume follows and releases only the matching audio streams', () => {
    const f = fixture();
    const stream = (id, name, volume) => Object.assign(new Signals(), {
        id, volume, is_muted: false,
        get_name: () => name,
        get_icon_name: () => null,
        set_volume(value) { this.volume = value; return true; },
        change_is_muted(value) { this.is_muted = value; },
        push_volume() { this.emit('notify::volume'); },
    });
    const browser = stream(1, 'Firefox', 70);
    const other = stream(2, 'VLC', 60);
    f.mixer.streams = [browser, other];
    const card = f.indicator._card;
    card.setPlayer(Object.assign(new Signals(), {
        busName: 'org.mpris.MediaPlayer2.firefox', identity: 'Firefox',
        displayTitle: 'Track', displayName: 'Firefox', title: 'Track',
        desktopEntry: 'org.mozilla.firefox', kind: f.api.PlayerKind.BROWSER,
        artist: '', album: '', appIcon: {}, hasAppIcon: true, artUrl: null,
        length: 0, volume: null, canSetVolume: false, isPlaying: false,
        getPosition: async () => 0,
    }));
    assert.equal(card._volumeBox.visible, true);
    assert.equal(card._volumeSlider.value, 0.7);
    f.soundSettings.set_boolean('allow-volume-above-100-percent', true);
    card._volumeSlider.value = 1.4;
    assert.equal(browser.volume, 140);
    assert.equal(other.volume, 60);
    f.soundSettings.set_boolean('allow-volume-above-100-percent', false);
    assert.equal(card._volumeSlider.value, 1);
    assert.equal(browser.volume, 140, 'disabling overamplification does not write a volume');
    card._volumeSlider.value = 0.3;
    assert.equal(browser.volume, 30);
    assert.equal(other.volume, 60);
    f.mixer.streams = [other];
    f.mixer.emit('stream-removed', browser.id);
    assert.equal(card._volumeSlider.reactive, false);
    assert.equal(card._volumeBox.visible, true);
    card.destroy();
    assert.equal(browser.listeners.size, 0);
    assert.equal(f.mixer.listeners.size, 0);
});

test('hiding GNOME 46 media controls restores the original section predicate', () => {
    const {api} = fixture();
    const prototype = {
        _shouldShow() { return true; },
        _sync() { this.visible = this._shouldShow(); },
    };
    const section = Object.create(prototype);
    const controls = new api.ShellMediaControls({_mediaSection: section});
    controls.setHidden(true);
    assert.equal(section.visible, false);
    controls.destroy();
    assert.equal(section.visible, true);
    assert.equal(Object.hasOwn(section, '_shouldShow'), false);
});

function pickerScrollFixture() {
    const f = fixture();
    const card = f.indicator._card;
    const button = card._pickerButton;
    const players = ['Alpha', 'Beta', 'Gamma', 'Delta'].map(name =>
        Object.assign(new Signals(), {busName: name, displayName: name}));
    const cycles = [];
    let index = 0;
    let time = 0;
    const {ScrollDirection, ScrollFinishFlags, EventFlags} = f.api.Clutter;
    f.api.GLib.get_monotonic_time = () => time;
    f.indicator.menu.isOpen = true;
    const select = next => {
        index = next;
        card.setPlayers(players, players[index]);
    };
    select(index);
    f.manager.cyclePlayer = direction => {
        cycles.push(direction);
        select((index + players.length + direction) % players.length);
    };
    const handler = [...button.listeners.values()].find(l => l.name === 'scroll-event');
    const scroll = (direction, {dx = 0, dy = 0, emulated = false, finish = 0} = {}) =>
        handler.callback(button, {
            get_scroll_direction: () => direction,
            get_scroll_delta: () => [dx, dy],
            get_flags: () => emulated ? EventFlags.FLAG_POINTER_EMULATED : 0,
            get_scroll_finish_flags: () => finish,
        });
    return {
        ...f, card, button, players, cycles, select, scroll, ScrollDirection, ScrollFinishFlags,
        advance: ms => { time += ms * 1000; },
    };
}

test('each real wheel notch selects exactly one source despite its Wayland smooth copy', () => {
    const f = pickerScrollFixture();
    const {card, scroll, cycles, ScrollDirection: D} = f;
    const wheel = direction => {
        const dy = direction === D.DOWN ? 1 : -1;
        assert.equal(scroll(D.SMOOTH, {dy, emulated: true}), f.api.Clutter.EVENT_STOP);
        const previous = cycles.length;
        assert.equal(scroll(direction), f.api.Clutter.EVENT_STOP);
        assert.equal(cycles.length, previous + 1);
    };

    wheel(D.DOWN);
    assert.equal(card._pickerLabel.text, 'Beta');
    wheel(D.DOWN);
    assert.equal(card._pickerLabel.text, 'Gamma', 'fast notches count separately');
    wheel(D.UP);
    assert.equal(card._pickerLabel.text, 'Beta');
    wheel(D.UP);
    wheel(D.UP);
    assert.equal(card._pickerLabel.text, 'Delta', 'the shared order wraps');
    assert.deepEqual(cycles, [1, 1, -1, -1, -1]);
    assert.ok(!card._popup);
    assert.equal(card._playerList.opacity, 0);
    assert.equal(f.indicator.menu.isOpen, true);

    card.setPlayers([f.players[0]], f.players[0]);
    assert.equal(scroll(D.DOWN), f.api.Clutter.EVENT_PROPAGATE);
    assert.equal(cycles.length, 5);
});

test('touchpad scroll drops duplicate packets and excess steps without losing valid fractions', () => {
    const f = pickerScrollFixture();
    const {scroll, cycles, ScrollDirection: D} = f;
    assert.equal(scroll(D.SMOOTH, {dx: 2, dy: 0.5}), f.api.Clutter.EVENT_PROPAGATE);

    scroll(D.SMOOTH, {dy: 0.75});
    scroll(D.DOWN, {emulated: true});
    assert.deepEqual(cycles, []);
    scroll(D.SMOOTH, {dy: 0.5});
    scroll(D.DOWN, {emulated: true});
    assert.deepEqual(cycles, [1]);

    f.advance(150);
    scroll(D.SMOOTH, {dy: 0.75});
    assert.deepEqual(cycles, [1, 1], 'fraction survives the selection it caused');
    f.advance(150);
    scroll(D.SMOOTH, {dy: 9});
    scroll(D.SMOOTH, {dy: 4});
    f.advance(20);
    scroll(D.SMOOTH, {dy: 2});
    assert.deepEqual(cycles, [1, 1, 1], 'large deltas and closely spaced updates cannot skip');

    // Real notches and a deliberate trackpad reversal are not rate-limited.
    scroll(D.UP);
    scroll(D.SMOOTH, {dy: -1});
    scroll(D.SMOOTH, {dy: 1});
    assert.deepEqual(cycles, [1, 1, 1, -1, -1, 1]);
});

test('ending a touchpad gesture, leaving the button or selecting externally clears its fraction', () => {
    const f = pickerScrollFixture();
    const {button, scroll, cycles, ScrollDirection: D, ScrollFinishFlags} = f;
    for (const reset of [
        () => scroll(D.SMOOTH, {finish: ScrollFinishFlags.VERTICAL}),
        () => button.emit('leave-event'),
        () => f.select(3),
    ]) {
        scroll(D.SMOOTH, {dy: 0.75});
        reset();
        scroll(D.SMOOTH, {dy: 0.25});
        assert.deepEqual(cycles, []);
        button.emit('leave-event');
    }
    // A partially accumulated touchpad swipe cannot change a mouse notch.
    scroll(D.SMOOTH, {dy: 0.75});
    scroll(D.DOWN);
    scroll(D.SMOOTH, {dy: 0.25});
    assert.deepEqual(cycles, [1]);
});
