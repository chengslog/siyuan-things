import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskStore } from '../src/stores/taskStore.ts';
import { STORAGE_BRIDGE } from '../src/storage/bridge.ts';
import { planTaskTransitions, seedTaskObservation } from '../src/storage/nativeTransitions.ts';
import type { LegacySnapshot } from '../src/storage/preflight.ts';
import { applyStatePatch, diffState, rebaseCanonicalPatches, type CollectionState } from '../src/stores/optimisticState.ts';

const task = (extra: Record<string, any> = {}) => ({ id: 'task', title: 'Original', notes: '', status: 'todo',
  priority: 'none', created: 10, updated: 20, tags: [], order: 0, ...extra });

/** The real native transition planner, with a delayed transport and isolated in-memory files. */
function nativeFixture(extra: Record<string, any> = {}, afterWrite?: (state: LegacySnapshot) => void) {
  let snapshot: LegacySnapshot = { tasks: [task(extra)], archived: [], trash: [], projects: [], areas: [], tags: [] };
  let observation = seedTaskObservation(snapshot, '20261109000000-testdoc');
  let clock = 1_800_000_000_000;
  let release!: () => void;
  const firstWrite = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  const key = (name: string) => ({ 'tasks.json': 'tasks', 'tasks-archive.json': 'archived', 'tasks-trash.json': 'trash' })[name] as keyof LegacySnapshot;
  async function writeFiles(updates: Record<string, any[]>) {
    if (++writes === 1) await firstWrite;
    const desired = structuredClone(snapshot);
    for (const [name, value] of Object.entries(updates)) desired[key(name)] = structuredClone(value);
    const planned = await planTaskTransitions(desired, observation, clock++);
    snapshot = planned.snapshot;
    observation = planned.observation;
    afterWrite?.(snapshot);
  }
  const plugin = {
    async loadData(name: string) { return structuredClone(snapshot[key(name)]); },
    async saveData(name: string, value: any[]) { await writeFiles({ [name]: value }); },
    [STORAGE_BRIDGE]: { isNative: () => true, writeFiles },
  };
  return { store: new TaskStore(plugin as any), release, snapshot: () => snapshot };
}

test('completion metadata follows a queued deletion and restore without losing the generated occurrence', async () => {
  for (const repeatRule of [undefined, 'daily']) {
    const f = nativeFixture({ ...(repeatRule ? { repeatRule, startDate: 1_799_900_000_000 } : {}) });
    await f.store.load();
    const complete = f.store.updateTask('task', { status: 'done' });
    const remove = f.store.delete('task');
    const restore = f.store.restoreLastTrashedBatch();
    f.release();
    const [confirmed] = await Promise.all([complete, remove, restore]);
    assert.equal(confirmed?.status, 'done');
    assert.equal(confirmed?.completedDate, 1_800_000_000_000);
    const restored = f.store.get('task')!;
    assert.equal(restored.status, 'done');
    assert.equal(restored.completedDate, 1_800_000_000_000);
    assert.equal(f.snapshot().trash.length, 0);
    assert.equal(f.snapshot().tasks.length, repeatRule ? 2 : 1);
    if (repeatRule) assert.equal(restored.recurrenceGeneratedAt, 1_800_000_000_000);
  }
});

test('completion metadata survives a later title edit before deletion, with the later update time', async () => {
  const f = nativeFixture();
  await f.store.load();
  const complete = f.store.updateTask('task', { status: 'done' });
  const edit = f.store.update({ ...f.store.get('task')!, title: 'Later edit', updated: 1_800_000_000_005 });
  const remove = f.store.delete('task');
  f.release();
  const [confirmed, edited] = await Promise.all([complete, edit, remove]);
  assert.equal(confirmed?.title, 'Original');
  assert.equal(confirmed?.completedDate, 1_800_000_000_000);
  assert.equal(edited?.title, 'Later edit');
  assert.equal(f.store.get('task'), undefined);
  const deleted = f.snapshot().trash[0].tasks[0];
  assert.equal(deleted.title, 'Later edit');
  assert.equal(deleted.completedDate, 1_800_000_000_000);
  assert.equal(deleted.updated, 1_800_000_000_005);
});

test('a later explicit undo stops completion metadata being copied into its queued deletion', async () => {
  const f = nativeFixture();
  await f.store.load();
  const complete = f.store.updateTask('task', { status: 'done' });
  const undo = f.store.updateTask('task', { status: 'todo', completedDate: undefined });
  const remove = f.store.delete('task');
  f.release();
  await Promise.all([complete, undo, remove]);
  const deleted = f.snapshot().trash[0].tasks[0];
  assert.equal(deleted.status, 'todo');
  assert.equal(deleted.completedDate, undefined);
  assert.equal(deleted.updated, 1_800_000_000_001);
});

test('canonical completion handling still rejects deleting a concurrently edited title, note or linked block', async () => {
  for (const field of ['title', 'notes', 'blockId']) {
    const f = nativeFixture({}, state => { if (state.tasks[0]) state.tasks[0][field] = 'external-value'; });
    await f.store.load();
    const complete = f.store.updateTask('task', { status: 'done' });
    const rejected = assert.rejects(f.store.delete('task'), /改变|覆盖/);
    f.release();
    await complete;
    await rejected;
    assert.equal(f.snapshot().tasks[0][field], 'external-value');
    assert.equal(f.snapshot().trash.length, 0);
  }
});

test('an explicit unchanged done status never legitimizes an external completion date change', () => {
  const desired: CollectionState = { 'tasks.json': [task({ status: 'done', completedDate: 100 })], 'tasks-trash.json': [] };
  const removed: CollectionState = { 'tasks.json': [], 'tasks-trash.json': [] };
  const pending = diffState(desired, removed);
  const actual = structuredClone(desired);actual['tasks.json'][0].completedDate = 200;
  const original = { 'tasks.json': [{ id: 'task', fields: { status: { before: { present: true, value: 'done' }, after: { present: true, value: 'done' } } } }] };
  rebaseCanonicalPatches([pending], desired, actual, original);
  assert.throws(() => applyStatePatch(actual, pending, true), /改变|覆盖/);
});

test('a queued archive keeps native completion metadata but never imports arbitrary readback fields', () => {
  const baseline: CollectionState = { 'tasks.json': [task()], 'tasks-archive.json': [], 'tasks-trash.json': [] };
  const desired = structuredClone(baseline);
  desired['tasks.json'][0].status = 'done';
  const completion = diffState(baseline, desired);
  const archive = structuredClone(desired);
  archive['tasks-archive.json'] = archive['tasks.json'];
  archive['tasks.json'] = [];
  const pending = diffState(desired, archive);
  const actual = structuredClone(desired);
  actual['tasks.json'][0].completedDate = 123;
  actual['tasks.json'][0].updated = 123;
  rebaseCanonicalPatches([pending], desired, actual, completion);
  const result = applyStatePatch(actual, pending, true);
  assert.equal(result['tasks-archive.json'][0].completedDate, 123);
  assert.equal(result['tasks-archive.json'][0].updated, 123);
  assert.deepEqual(result['tasks.json'], []);
});
