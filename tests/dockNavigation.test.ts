import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as navigation from '../src/utils/tabNavigation.ts';
import * as restore from '../src/utils/dockRestore.ts';

// Run the actual plugin against an isolated SiYuan layout. No user data is read.
const compiled = ts.transpileModule(readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function fixture() {
  const timers = new Map<number, { fn: () => void; delay: number }>();
  let timerId = 0, plugin: any, active: any, delayOpening = false;
  const tabs: any[] = [], calls: any[] = [], created: any[] = [], pending: Array<() => void> = [];
  const buttons = new Map<string, any>(), settings: Record<string, any> = { defaultView: 'inbox', tabFollowsSidebar: true };
  const makeClasses = (...initial: string[]) => {
    const names = new Set(initial);
    return { contains: (name: string) => names.has(name), add: (...items: string[]) => items.forEach(name => names.add(name)), remove: (...items: string[]) => items.forEach(name => names.delete(name)) };
  };
  const schedule = (fn: () => void, delay = 0) => { timers.set(++timerId, { fn, delay }); return timerId; };
  const window: any = { setTimeout: schedule, clearTimeout: (id: number) => timers.delete(id), dispatchEvent() {},
    addEventListener() {}, removeEventListener() {}, clearInterval() {} };
  const document: any = {
    querySelector: () => null, removeEventListener() {},
    querySelectorAll(selector: string) {
      if (selector === '.dock__item') return [...buttons.values()];
      if (selector === '[data-things-tab-content="true"]') return tabs.filter(tab => tab.headElement.isConnected && tab.content).map(tab => tab.content);
      return tabs.filter(tab => tab.headElement.isConnected && tab.headElement.dataset.thingsTab === 'true').map(tab => tab.headElement);
    },
  };
  for (const type of ['siyuan-thingsthings_nav', 'file', 'other_nav']) {
    const button: any = { dataset: { type }, classList: makeClasses(), closest: (selector: string) => selector === '.dock__item' ? button : null };
    buttons.set(type, button);
  }
  const dock: any = { pin: true, data: {
    'siyuan-thingsthings_nav': {}, file: { element: { querySelector: () => dock.selected || null } },
  }, layout: { element: { isConnected: true, classList: makeClasses(), style: {}, clientWidth: 232, clientHeight: 500 } },
    toggleModel(type: string) { for (const button of buttons.values()) button.classList.remove('dock__item--active'); buttons.get(type)?.classList.add('dock__item--active'); active = undefined; calls.push(['dock', type]); },
    showDock() {},
  };
  window.siyuan = { layout: { leftDock: dock } };
  function makeTab(id: string, kind: 'things' | 'doc' | 'other', state: any = {}) {
    const head: any = { isConnected: true, dataset: { id, activetime: state.time || '1', ...(kind === 'things' ? { thingsTab: 'true' } : {}) },
      classList: makeClasses('item', 'item--focus'),
      closest: (selector: string) => selector === '.layout-tab-bar' || selector === '.layout-tab-bar .item' ? head : null,
      querySelector: () => null,
    };
    const app = { $set: (props: any) => calls.push(['props', id, props]) };
    const content: any = kind === 'things' ? { isConnected: true, dataset: { thingsTabContent: 'true' }, __thingsPlugin: plugin, __thingsApp: app,
      __thingsView: { view: state.view || 'project', viewId: state.viewId || 'ideas', searchQuery: state.searchQuery || 'keep search' } } : undefined;
    const tab: any = { id, headElement: head, content, panelElement: { querySelector: () => content },
      model: kind === 'doc' ? { editor: { protyle: { block: { rootID: state.rootId || id } } } }
        : { type: kind === 'things' ? 'siyuan-thingsthings_tab' : 'other-plugin_tab', data: content?.__thingsView, element: content },
      parent: { switchTab(target: any) { assert.equal(target, head); active = tab; calls.push(['focus', id]); } },
      updateTitle() {}, setDocIcon() {},
    };
    if (content) content.__thingsTab = tab;
    head.ownerDocument = { defaultView: { MouseEvent: class { type: string; button = 0; constructor(type: string) { this.type = type; } } } };
    head.dispatchEvent = (event: any) => { calls.push(['pointer', event.type]); if (event.type === 'click') { active = tab; plugin.handleThingsTabClick({ ...event, target: head }); } return true; };
    tabs.push(tab);
    return tab;
  }
  function openTab(options: any) {
    created.push(options);
    return new Promise<any>(resolve => {
      const finish = () => {
        const tab = makeTab(`created-${created.length}`, options.doc ? 'doc' : 'things', options.doc ? { rootId: options.doc.id } : options.custom.data);
        if (tab.content) { plugin.thingsApp = tab.content.__thingsApp; plugin.thingsTabElement = tab.content; plugin.currentThingsView = options.custom.data.view; plugin.currentThingsViewId = options.custom.data.viewId || undefined; }
        if (!options.keepCursor) active = tab;
        resolve(tab);
      };
      if (delayOpening) pending.push(finish); else finish();
    });
  }
  const module = { exports: {} as any };
  runInNewContext(compiled, { module, exports: module.exports,
    require: (name: string) => name === 'siyuan' ? { Plugin: class {}, getAllTabs: () => tabs,
      getActiveTab: (fallback = true) => active || (!fallback ? tabs[0] : undefined), openTab,
      getFrontend: () => 'desktop', expandDocTree: (options: any) => calls.push(['locate', options.id]),
      showMessage: (message: string) => calls.push(['error', message]),
    } : name.includes('tabNavigation') ? navigation : name.includes('dockRestore') ? restore
      : name === '@/icons' ? { getViewIconId: () => 'iconThings' } : {},
    window, document, setTimeout: schedule, console: { log() {}, warn() {} },
    sessionStorage: { getItem: () => null, removeItem() {} },
    __PLUGIN_VERSION__: 'test', __PLUGIN_CHANGELOG__: '',
    CustomEvent: class {},
  });
  plugin = new module.exports.default();
  plugin.name = 'siyuan-things'; plugin.thingsDockType = 'siyuan-thingsthings_nav';
  plugin.settingUtils = { get: (key: string) => settings[key] };
  plugin.store = { projects: { get() {} }, areas: { get() {} }, tags: { get() {} } };
  const click = (type: string) => {
    const button = buttons.get(type)!;
    plugin.handleThingsDockButtonClick({ button: 0, target: { closest: () => button } });
    // The native Dock toggles after the capture listener and takes layout focus.
    if (button.classList.contains('dock__item--active')) button.classList.remove('dock__item--active');
    else dock.toggleModel(type);
    active = undefined;
  };
  async function flush() {
    for (const [id, timer] of [...timers]) if (timer.delay === 0) { timers.delete(id); timer.fn(); }
    await new Promise(resolve => setImmediate(resolve));
  }
  return { plugin, tabs, calls, created, buttons, dock, settings, makeTab, click, flush,
    setActive: (tab: any) => { active = tab; }, active: () => active,
    delay: () => { delayOpening = true; }, release: () => pending.shift()?.(),
  };
}

test('Dock brings an existing Things pane forward without changing its view, search or app', async () => {
  const f = fixture(), tab = f.makeTab('things', 'things'), other = f.makeTab('other', 'other');
  f.setActive(other); f.click('siyuan-thingsthings_nav'); await f.flush();
  assert.equal(f.active(), tab); assert.equal(f.created.length, 0);
  assert.equal(f.plugin.currentThingsView, 'project'); assert.equal(f.plugin.currentThingsViewId, 'ideas');
  assert.equal(f.plugin.thingsApp, tab.content.__thingsApp);
  assert.equal(tab.content.__thingsView.searchQuery, 'keep search');
  assert.equal(f.calls.filter(call => call[0] === 'props').length, 0);
  assert.ok(f.buttons.get('siyuan-thingsthings_nav').classList.contains('dock__item--active'));
});

test('no existing Things tab opens Today once even when startup is set to Inbox', async () => {
  const f = fixture(); f.click('siyuan-thingsthings_nav'); await f.flush();
  assert.equal(f.created.length, 1); assert.equal(f.created[0].custom.data.view, 'today');
  assert.equal(f.created[0].keepCursor, true); assert.equal(f.active()?.id, 'created-1');
});

test('rapid repeated Dock requests share the pending Things creation', async () => {
  const f = fixture(); f.delay();
  f.click('siyuan-thingsthings_nav'); await f.flush();
  f.click('siyuan-thingsthings_nav'); await f.flush();
  assert.equal(f.created.length, 1); f.release(); await f.flush();
  assert.equal(f.created.length, 1); assert.equal(f.active()?.id, 'created-1');
});

test('a selected header in another split still receives native activation', async () => {
  const f = fixture(), tab = f.makeTab('split', 'things'), other = f.makeTab('other', 'other');
  f.setActive(other); f.plugin.thingsTab = tab; f.plugin.thingsApp = tab.content.__thingsApp; f.plugin.thingsTabElement = tab.content;
  await f.plugin.openThingsTab('today');
  assert.equal(f.active(), tab); assert.ok(f.calls.some(call => call[0] === 'focus' && call[1] === 'split'));
});

test('head-only restoration activates its host without creating a duplicate or following a synthetic click', async () => {
  const f = fixture(), tab = f.makeTab('restoring', 'things');
  tab.parent = undefined; tab.content.__thingsPlugin = {};
  f.click('siyuan-thingsthings_nav'); await f.flush();
  assert.equal(f.active(), tab); assert.equal(f.created.length, 0);
  assert.deepEqual(f.calls.filter(call => call[0] === 'pointer').map(call => call[1]), ['mousedown', 'mouseup', 'click']);
  assert.equal(f.plugin.thingsApp, null);
  assert.equal(f.calls.filter(call => call[0] === 'dock').length, 2, 'native click plus one explicit ensure-open, with no click feedback loop');
});

test('document Dock uses the remembered document across splits and observes keyboard switches without opening sidebars', async () => {
  const f = fixture(), old = f.makeTab('old', 'doc', { rootId: 'doc-a', time: '100' }), recent = f.makeTab('recent', 'doc', { rootId: 'doc-b', time: '2' });
  f.plugin.handleDocumentTabSwitch({ detail: { protyle: recent.model.editor.protyle } });
  assert.equal(f.calls.length, 0);
  f.setActive(f.makeTab('other', 'other')); f.click('file'); await f.flush();
  assert.equal(f.active(), recent); assert.notEqual(f.active(), old); assert.equal(f.created.length, 0);
  assert.ok(f.calls.some(call => call[0] === 'locate' && call[1] === 'doc-b'));
});

test('document Dock reopens the last closed document and does not invent a blank document', async () => {
  const f = fixture(), doc = f.makeTab('old', 'doc', { rootId: 'doc-a' });
  f.plugin.rememberDocumentTab(doc); doc.headElement.isConnected = false;
  f.click('file'); await f.flush();
  assert.equal(f.created.length, 1); assert.equal(f.created[0].doc.id, 'doc-a'); assert.equal(f.active()?.id, 'created-1');
  const empty = fixture(); empty.click('file'); await empty.flush(); assert.equal(empty.created.length, 0);
});

test('turning off sidebar linkage leaves file Dock native but retains the Things entry', async () => {
  const f = fixture(); f.settings.tabFollowsSidebar = false; f.makeTab('doc', 'doc');
  f.click('file'); await f.flush(); assert.equal(f.calls.filter(call => call[0] === 'focus').length, 0);
  f.click('siyuan-thingsthings_nav'); await f.flush(); assert.equal(f.created[0].custom.data.view, 'today');
});

test('clicking an already active Things Dock preserves the native collapse action', async () => {
  const f = fixture(), tab = f.makeTab('things', 'things'); f.setActive(tab);
  f.buttons.get('siyuan-thingsthings_nav').classList.add('dock__item--active');
  f.click('siyuan-thingsthings_nav'); await f.flush();
  assert.equal(f.buttons.get('siyuan-thingsthings_nav').classList.contains('dock__item--active'), false);
  assert.equal(f.created.length, 0); assert.equal(f.calls.length, 0);
});

test('a newer Dock, tab-close, sync or unload cancels the deferred Things request', async () => {
  for (const next of ['dock', 'close', 'sync', 'unload']) {
    const f = fixture(); f.click('siyuan-thingsthings_nav');
    if (next === 'dock') f.click('other_nav');
    if (next === 'close') {
      const tab = f.makeTab('doc', 'doc');
      f.plugin.handleThingsTabClick({ button: 0, target: { closest: (selector: string) => selector === '.item__close' ? {} : tab.headElement } });
    }
    if (next === 'sync') f.plugin.syncInProgress = true;
    if (next === 'unload') { f.plugin.unloaded = true; f.plugin.cancelDockNavigation(); }
    await f.flush(); assert.equal(f.created.length, 0, next);
  }
});

test('slow creation of Things or a document does not steal focus from a newer tab click', async () => {
  for (const type of ['siyuan-thingsthings_nav', 'file']) {
    const f = fixture(), other = f.makeTab('other', 'other');
    if (type === 'file') f.plugin.lastDocumentId = 'known-doc';
    f.delay(); f.click(type); await f.flush(); assert.equal(f.created.length, 1);
    f.setActive(other); f.plugin.handleThingsTabClick({ button: 0, target: other.headElement }); await f.flush();
    f.release(); await f.flush(); assert.equal(f.active(), other, type);
  }
});

test('rapid direct tab clicks follow only the last target and do not change its content', async () => {
  const f = fixture(), doc = f.makeTab('doc', 'doc'), things = f.makeTab('things', 'things');
  f.plugin.handleThingsTabClick({ button: 0, target: doc.headElement });
  f.plugin.handleThingsTabClick({ button: 0, target: things.headElement });
  await f.flush();
  assert.equal(f.calls.filter(call => call[0] === 'locate').length, 0);
  assert.equal(f.plugin.thingsTab, things);
  assert.equal(f.calls.filter(call => call[0] === 'props').length, 0);
});
