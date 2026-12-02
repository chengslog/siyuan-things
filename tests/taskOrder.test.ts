import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { acceptsGroupDrop, dragInsertionIndex, movedTaskIds, placeCreatedTask, planTaskOrder, sortByTaskDateBuckets, taskDateBucket } from '../src/utils/taskOrder.ts';

const task = (id: string, order: number, extra: Record<string, unknown> = {}) => ({ id, order, created: 1, status: 'todo', ...extra });
const apply = (items: ReturnType<typeof task>[], patches: ReturnType<typeof planTaskOrder>) => items.map(item => ({ ...item, ...patches.find(p => p.id === item.id)?.changes })).sort((a, b) => a.order - b.order);

test('positioned creation assigns only the parent rank at the start, middle or end', () => {
  const items = [task('a', 4), task('b', 8)];
  for (const [slot, rank] of [[-1, 3], [1, 6], [99, 9]]) {
    const group = [task('new', 100), task('check', 101, { parentId: 'new' })];
    assert.deepEqual(placeCreatedTask(items, slot, group), []);
    assert.deepEqual(group.map(row => row.order), [rank, 101]);
  }
  const empty = [task('first', 33)];
  assert.deepEqual(placeCreatedTask([], 0, empty), []);
  assert.equal(empty[0].order, 33);
});

test('positioned creation opens only the necessary local gap for tied or exhausted ranks', () => {
  for (const nextRank of [1, 1 + Number.EPSILON]) {
    const peers = [task('start', -10), task('a', 1), task('b', nextRank), task('end', 9)];
    const group = [task('new', 100)];
    const patches = placeCreatedTask(peers, 2, group);
    assert.equal(patches.length, 1);
    assert.ok(['a', 'b'].includes(patches[0].id));
    assert.deepEqual(apply([...peers, ...group], patches).map(item => item.id), ['start', 'a', 'new', 'b', 'end']);
    assert.deepEqual(peers.map(item => item.order), [-10, 1, nextRank, 9]);
  }
  const peers = [task('a', 1), task('b', 1), task('c', 1), task('d', 1)];
  const group = [task('new', 100)];
  const patches = placeCreatedTask(peers, 1, group);
  assert.deepEqual(patches.map(p => p.id), ['a']);
  assert.deepEqual(apply([...peers, ...group], patches).map(item => item.id), ['a', 'new', 'b', 'c', 'd']);
});

test('positioned creation maps a display slot to its category without rewriting another category', () => {
  const items = [task('day', 29), task('night-a', 4), task('night-b', 4), task('finished', -3)];
  const group = [task('night-new', 100)];
  const bucket = (item: typeof items[number]) => item.id.startsWith('night') ? 'night' : item.id;
  const patches = placeCreatedTask(items, 2, group, bucket);
  assert.deepEqual(apply([...items.filter(item => bucket(item) === 'night'), ...group], patches).map(item => item.id),
    ['night-a', 'night-new', 'night-b']);
  assert.ok(patches.every(patch => patch.id.startsWith('night')));
  assert.deepEqual(placeCreatedTask(items, 0, group, bucket), []);
  assert.ok(group[0].order < 4);
});

test('moving first to last writes only that task and preserves every other rank', () => {
  const items = [task('a', 0), task('b', 1), task('c', 2)];
  const patches = planTaskOrder(items, { id: 'a', toIndex: 2, beforeId: null });
  assert.deepEqual(patches, [{ id: 'a', changes: { order: 3 } }]);
  assert.deepEqual(apply(items, patches).map(t => t.id), ['b', 'c', 'a']);
});

test('stable IDs survive insertion or a changed source index during dragging', () => {
  const items = [task('new', -1), task('a', 0), task('b', 1), task('c', 2)];
  const patches = planTaskOrder(items, { id: 'a', toIndex: 0, beforeId: 'c' });
  assert.deepEqual(patches, [{ id: 'a', changes: { order: 1.5 } }]);
  assert.deepEqual(apply(items, patches).map(t => t.id), ['new', 'b', 'a', 'c']);
  assert.throws(() => movedTaskIds(items, { id: 'gone', toIndex: 0 }), /移走或删除/);
  assert.throws(() => movedTaskIds(items, { id: 'a', toIndex: 0, beforeId: 'gone' }), /目标位置/);
});

test('sequential drags use the latest local ranks and do not touch unrelated groups', () => {
  let group = [task('a', 0), task('b', 1), task('c', 2), task('d', 3)];
  const unrelated = [task('other', 100)];
  for (const drop of [{ id: 'a', toIndex: 3, beforeId: null }, { id: 'd', toIndex: 0, beforeId: 'b' }, { id: 'c', toIndex: 1, beforeId: 'b' }]) {
    const patches = planTaskOrder(group, drop); assert.equal(patches.length, 1);
    assert.ok(patches.every(patch => patch.id !== 'other')); group = apply(group, patches);
  }
  assert.deepEqual(group.map(item => item.id), ['d', 'c', 'b', 'a']);
  assert.equal(unrelated[0].order, 100);
});

test('duplicate, non-monotonic and exhausted fractional ranks rebalance only the affected group', () => {
  for (const ranks of [[0, 0, 0], [2, 1, 0], [0, 1, 1 + Number.EPSILON]]) {
    const items = ranks.map((rank, index) => task(String(index), rank));
    const patches = planTaskOrder(items, { id: '0', toIndex: 1, beforeId: '2' });
    assert.deepEqual(apply(items, patches).map(item => item.id), ['1', '0', '2']);
    assert.ok(patches.length <= 3);
  }
  const groups = [task('a', 0), task('b', 0), task('c', 0), task('night', 88)];
  const patches = planTaskOrder(groups, { id: 'a', toIndex: 2, beforeId: 'night' }, item => item.id === 'night' ? 'night' : 'day');
  assert.ok(patches.every(patch => patch.id !== 'night'));
  assert.deepEqual(apply(groups, patches).map(item => item.id), ['b', 'c', 'a', 'night']);
});

test('date categories remain fixed while manual ranks win over creation time inside a category', () => {
  const now = new Date(2026, 10, 9, 12).getTime();
  const today = new Date(2026, 10, 9, 0).getTime(), tonight = new Date(2026, 10, 9, 18).getTime();
  const items = [task('old', 0, { created: 1, startDate: today }), task('new', 1, { created: 999, startDate: today }), task('night', -5, { startDate: tonight }), task('idea', -9)];
  assert.deepEqual(sortByTaskDateBuckets(items, now).map(t => t.id), ['old', 'new', 'night', 'idea']);
  const bucket = (item: typeof items[number]) => taskDateBucket(item, now);
  const patches = planTaskOrder(items, { id: 'old', toIndex: 1, beforeId: 'night' }, bucket);
  assert.deepEqual(patches, [{ id: 'old', changes: { order: 2 } }]);
  assert.throws(() => planTaskOrder(items, { id: 'old', toIndex: 3, beforeId: null }, bucket), /按日期分类/);
});

test('end gutter accepts a last-row drop without stealing other groups, sidebars or distant space', () => {
  const rect = { left: 100, right: 600, top: 100, bottom: 300 };
  assert.equal(acceptsGroupDrop(rect, 200, 315, false), true);
  assert.equal(acceptsGroupDrop(rect, 90, 200, false), false);
  assert.equal(acceptsGroupDrop(rect, 200, 315, true), false);
  assert.equal(acceptsGroupDrop(rect, 200, 350, false), false);
  assert.equal(dragInsertionIndex([{ id: 'a', centerY: 120 }, { id: 'b', centerY: 200 }, { id: 'c', centerY: 280 }], 'a', 315), 2);
});

function execute(source: string, globals: Record<string, unknown>) {
  const context = vm.createContext(globals);
  vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText, context);
  return context;
}

test('actual reorder handler publishes one local patch before slow persistence and reports failures', async () => {
  const source = readFileSync(new URL('../src/components/TaskList.svelte', import.meta.url), 'utf8');
  const motion = source.slice(source.indexOf('  let suppressDragLayoutMotion'), source.indexOf('  let showEntityForm'));
  const bucket = source.slice(source.indexOf('  function orderBucket('), source.indexOf('  function submitCreateGroup('));
  const handler = source.slice(source.indexOf('  async function handleReorder('), source.indexOf('  // —— 跨组拖拽'));
  let reject!: (error: Error) => void;
  const calls: unknown[] = [], messages: string[] = [];
  const context = execute(motion + bucket + handler + '\nfunction motionState(){return suppressDragLayoutMotion;}', {
    planTaskOrder, taskDateBucket, view: 'project', Date,
    tick: () => Promise.resolve(), requestAnimationFrame: () => 0,
    store: { tasks: { updateTasksBatch(patches: unknown) { calls.push(patches); return new Promise((_ok, no) => { reject = no; }); } } },
    showMessage: (message: string) => messages.push(message),
  });
  const pending = context.handleReorder({ detail: { id: 'a', fromIndex: 99, toIndex: 2, beforeId: null } }, [task('a', 0), task('b', 1), task('c', 2)]);
  assert.equal(context.motionState(), true); assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [{ id: 'a', changes: { order: 3 } }]);
  reject(new Error('offline')); await pending;
  assert.equal(messages.length, 1); assert.match(messages[0], /offline/);
});

test('actual desktop drop resolves the final pointer and dispatches before exposing the old DOM', () => {
  const source = readFileSync(new URL('../src/components/DragSort.svelte', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('  function onEnd('), source.indexOf('  function preventSelection('));
  const ownGroup = {}, calls: Array<{ type: string; detail?: any }> = [];
  const rect = { left: 100, right: 600, top: 100, bottom: 300 };
  const context = execute(handler, {
    acceptsGroupDrop, dragInsertionIndex, draggedId: 'a', draggedIndex: 0, draggedStartTop: 100, startY: 120, itemHeight: 40,
    initialContainerTop: 100, initialPositions: [{ id: 'a', centerY: 120 }, { id: 'b', centerY: 200 }, { id: 'c', centerY: 280 }],
    groupKey: 'ideas', containerEl: { getBoundingClientRect: () => rect, closest: () => ownGroup },
    document: { elementFromPoint: () => ({ closest: (selector: string) => selector.includes('nav') ? null : ownGroup }) },
    getClientX: (e: any) => e.clientX, getClientY: (e: any) => e.clientY,
    dispatch: (type: string, detail: any) => calls.push({ type, detail }), cleanup: () => calls.push({ type: 'cleanup' }),
  });
  context.onEnd({ clientX: 200, clientY: 315 });
  assert.deepEqual(calls.map(c => c.type), ['reorder', 'drop', 'cleanup', 'dragend']);
  assert.equal(calls[0].detail.beforeId, null); assert.equal(calls[0].detail.toIndex, 2);
  calls.length = 0;
  context.onEnd({ clientX: 50, clientY: 200 });
  assert.deepEqual(calls.map(c => c.type), ['drop', 'cleanup', 'dragend']); assert.equal(calls[0].detail.withinSelf, false);
});

test('actual task card starts a fast drag on movement, preserves clicks and clears outside releases', () => {
  const source = readFileSync(new URL('../src/components/TaskCard.svelte', import.meta.url), 'utf8');
  const handlers = source.slice(source.indexOf('  function handleMouseDown('), source.indexOf('  function handleTouchStart('));
  const timers = new Map<number, () => void>(), listeners = new Map<string, Set<Function>>();
  let timerId = 0, clicks = 0;
  const events: Array<{ type: string; detail: any }> = [];
  const target = { closest: () => null };
  const surface = {
    addEventListener(type: string, handler: Function) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(handler); },
    removeEventListener(type: string, handler: Function) { listeners.get(type)?.delete(handler); },
  };
  const context = execute('let dragTimer = null, mouseDownEvent = null, pointerDownHere = false, isClick = true;\n' + handlers, {
    collapsedPreview: false, mode: 'edit', collapsibleCreate: false, document: surface, window: surface,
    setTimeout(callback: () => void) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id: number) { timers.delete(id); },
    dispatch: (type: string, detail: unknown) => events.push({ type, detail }), handleCardClick: () => clicks++,
  });
  const down = { button: 0, buttons: 1, clientX: 100, clientY: 100, target };
  context.handleMouseDown(down);
  const move = { buttons: 1, clientX: 100, clientY: 160 };
  context.handlePendingMouseMove(move);
  assert.equal(events.length, 1); assert.equal(events[0].detail.event, down); assert.equal(events[0].detail.currentEvent, move);
  assert.equal(timers.size, 0); assert.equal(listeners.get('mousemove')?.size, 0);
  context.handleMouseUp({ target }); assert.equal(clicks, 0); assert.equal(listeners.get('mouseup')?.size, 0);

  context.handleMouseDown(down);
  context.handlePendingMouseMove({ buttons: 1, clientX: 101, clientY: 102 });
  context.handleMouseUp({ target }); assert.equal(clicks, 1); assert.equal(events.length, 1);
  context.handleMouseDown(down);
  const longPress = [...timers.values()][0]; longPress();
  assert.equal(events.length, 2); context.handleMouseUp({ target }); assert.equal(clicks, 1);
  context.handleMouseDown(down);
  for (const handler of [...listeners.get('mouseup')!]) handler();
  assert.equal(timers.size, 0); assert.equal(listeners.get('mousemove')?.size, 0); assert.equal(listeners.get('blur')?.size, 0);
});
