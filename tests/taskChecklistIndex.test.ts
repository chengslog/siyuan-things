import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskStore } from '../src/stores/taskStore.ts';
import type { Task } from '../src/types.ts';

function row(id: string, parentId?: string, order = 0): Task {
  return { id, title: id, parentId, order, notes: '', status: 'todo', priority: 'none', created: 1, updated: 1, tags: [] };
}

async function fixture() {
  let rows = [row('a'), row('b'), row('one', 'a', 1), row('two', 'a', 2)];
  let failNext = false;
  const store = new TaskStore({
    async loadData(name: string) { return name === 'tasks.json' ? structuredClone(rows) : []; },
    async saveData(name: string, value: Task[]) {
      assert.equal(name, 'tasks.json');
      if (failNext) { failNext = false; throw new Error('offline'); }
      rows = structuredClone(value);
    },
  } as any);
  await store.load();
  return {
    store, children: (id: string) => store.getSubTasks(id).map(task => task.id),
    fail: () => { failNext = true; }, replace: (value: Task[]) => { rows = value; },
  };
}

test('different checklist cards share one scan and receive independent result arrays', async () => {
  const f = await fixture();
  let reads = 0;
  Object.defineProperty(f.store.get('one')!, 'parentId', { get: () => { reads++; return 'a'; } });
  assert.deepEqual(f.children('a'), ['one', 'two']);
  const initialReads = reads;
  f.store.getSubTasks('a').reverse();
  assert.deepEqual(f.children('b'), []);
  assert.deepEqual(f.children('a'), ['one', 'two']);
  assert.equal(reads, initialReads, 'each card must use the index built for this snapshot');
});

test('checklists reflect optimistic adds, moves and order changes before persistence finishes', async () => {
  const f = await fixture();
  assert.deepEqual(f.children('b'), []);
  const added = f.store.add(row('three', 'b', 3));
  assert.deepEqual(f.children('b'), ['three']);
  await added;
  const moved = f.store.updateTask('one', { parentId: 'b', order: 4 });
  assert.deepEqual(f.children('a'), ['two']);
  assert.deepEqual(f.children('b'), ['three', 'one']);
  await moved;
  const reordered = f.store.updateTasksBatch([{ id: 'three', changes: { order: 5 } }]);
  assert.deepEqual(f.children('b'), ['one', 'three']);
  await reordered;
  assert.deepEqual(f.children('b'), ['one', 'three']);
});

test('failed deletion restores the checklist and reloading reflects external changes', async () => {
  const f = await fixture();
  assert.deepEqual(f.children('a'), ['one', 'two']);
  f.fail();
  const deleting = f.store.delete('one');
  assert.deepEqual(f.children('a'), ['two']);
  await assert.rejects(deleting, /offline/);
  assert.deepEqual(f.children('a'), ['one', 'two']);
  f.replace([row('a'), row('b'), row('new', 'b'), row('one', 'b')]);
  await f.store.load();
  assert.deepEqual(f.children('a'), []);
  assert.deepEqual(f.children('b'), ['new', 'one']);
});
