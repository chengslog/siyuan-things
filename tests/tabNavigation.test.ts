import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateRuntimeTab, getDocumentRootId, isLiveCenterTab, selectDocumentTab, selectThingsTab,
  type RuntimeTab,
} from '../src/utils/tabNavigation.ts';

class PointerEvent {
  type: string;
  options: Record<string, unknown>;
  constructor(type: string, options: Record<string, unknown>) { this.type = type; this.options = options; }
}

function tab(id: string, options: { type?: string; rootId?: string; blockId?: string; time?: string; dock?: boolean; detached?: boolean; marker?: boolean; focused?: boolean } = {}) {
  const events: PointerEvent[] = [];
  const native: unknown[][] = [];
  const ownerWindow = { MouseEvent: PointerEvent };
  const head = {
    isConnected: !options.detached,
    dataset: { activetime: options.time, thingsTab: options.marker ? 'true' : undefined },
    classList: { contains: (name: string) => name === 'item--focus' && !!options.focused },
    closest: (selector: string) => selector === '.layout-tab-bar' ? {} : options.dock ? {} : null,
    ownerDocument: { defaultView: ownerWindow },
    dispatchEvent: (event: PointerEvent) => { events.push(event); return true; },
  } as unknown as HTMLElement;
  const value: RuntimeTab = {
    id, headElement: head,
    model: { type: options.type, editor: options.rootId || options.blockId ? { protyle: { block: { rootID: options.rootId, id: options.blockId } } } : undefined },
    parent: { switchTab: (...args) => { native.push(args); } },
  };
  return { value, head, native, events, ownerWindow };
}

test('Things candidates use stable identity and exclude detached or dock tabs', () => {
  const first = tab('first', { type: 'siyuan-thingsthings_tab' });
  const marked = tab('marked', { marker: true, time: '8' });
  const wrongPlugin = tab('other', { type: 'other-pluginthings_tab', time: '1000' });
  const detached = tab('gone', { marker: true, time: '2000', detached: true });
  const dock = tab('dock', { marker: true, time: '3000', dock: true });
  const candidates = [first, marked, wrongPlugin, detached, dock].map(item => item.value);
  assert.equal(selectThingsTab(candidates, 'siyuan-things'), marked.value);
  assert.equal(selectThingsTab(candidates, 'siyuan-things', { activeTab: wrongPlugin.value, rememberedId: 'gone' }), marked.value);
  assert.equal(isLiveCenterTab(first.value), true, 'standalone windows do not require a center wrapper');
  assert.equal(isLiveCenterTab(dock.value), false);
});

test('exact active tab wins, then remembered identity, then activation time, never item--focus alone', () => {
  const older = tab('older', { type: 'things_tab', time: '20', focused: true });
  const recent = tab('recent', { type: 'things_tab', time: '40', focused: true });
  const candidates = [older.value, recent.value];
  assert.equal(selectThingsTab(candidates, 'siyuan-things', { activeTab: older.value, rememberedId: 'recent' }), older.value);
  assert.equal(selectThingsTab(candidates, 'siyuan-things', { activeTab: { id: 'older' } }), older.value);
  assert.equal(selectThingsTab(candidates, 'siyuan-things', { rememberedId: 'older' }), older.value);
  assert.equal(selectThingsTab(candidates, 'siyuan-things'), recent.value);
  assert.equal(selectThingsTab([tab('a', { type: 'things_tab', time: 'invalid' }).value, tab('b', { type: 'things_tab' }).value], 'siyuan-things')?.id, 'a');
});

test('document selection uses editor root identity, excludes dock editors, and preserves most recent document', () => {
  const older = tab('old', { rootId: 'doc-a', blockId: 'nested-a', time: '10' });
  const recent = tab('new', { rootId: 'doc-b', time: '20' });
  const plugin = tab('plugin', { type: 'things_tab', time: '100' });
  const dock = tab('dock', { rootId: 'doc-c', time: '200', dock: true });
  const all = [older.value, recent.value, plugin.value, dock.value];
  assert.equal(getDocumentRootId(older.value), 'doc-a');
  assert.equal(getDocumentRootId(tab('legacy', { blockId: 'doc-legacy' }).value), 'doc-legacy');
  assert.equal(getDocumentRootId(plugin.value), undefined);
  assert.equal(selectDocumentTab(all, { activeTab: plugin.value }), recent.value);
  assert.equal(selectDocumentTab(all, { rememberedId: 'old' }), older.value);
  assert.equal(selectDocumentTab(all, { activeTab: older.value, rememberedId: 'new' }), older.value);
  assert.equal(selectDocumentTab([plugin.value]), undefined);
});

test('activation always switches the native pane even when its head is already focused', () => {
  const selected = tab('split-pane', { focused: true });
  assert.equal(activateRuntimeTab(selected.value), true);
  assert.deepEqual(selected.native, [[selected.head, true, true]]);
  assert.equal(selected.events.length, 0, 'native switching does not re-enter click-based sidebar following');
  const detached = tab('gone', { detached: true });
  assert.equal(activateRuntimeTab(detached.value), false);
  assert.equal(detached.native.length, 0);
});

test('head-only fallback sends the complete pointer sequence in the head owner window', () => {
  const selected = tab('recovered');
  assert.equal(activateRuntimeTab(null, selected.head), true);
  assert.deepEqual(selected.events.map(event => event.type), ['mousedown', 'mouseup', 'click']);
  assert.deepEqual(selected.events.map(event => event.options.buttons), [1, 0, 0]);
  assert.ok(selected.events.every(event => event.options.bubbles && event.options.view === selected.ownerWindow));
  assert.equal(selected.native.length, 0);
});

test('a rebuilt head or obsolete parent uses pointer fallback without calling the stale parent', () => {
  const old = tab('old');
  const recovered = tab('recovered');
  assert.equal(activateRuntimeTab(old.value, recovered.head), true);
  assert.equal(old.native.length, 0);
  assert.equal(recovered.events.length, 3);
  old.value.parent!.switchTab = () => { throw new Error('layout rebuilt'); };
  assert.equal(activateRuntimeTab(old.value), true);
  assert.equal(old.events.length, 3);
});
