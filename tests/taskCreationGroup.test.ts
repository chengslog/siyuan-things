import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskStore } from '../src/stores/taskStore.ts';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
function fixture() {
  const files = new Map<string, any[]>([['tasks.json', []], ['tasks-archive.json', []], ['tasks-trash.json', []]]);
  let writes = 0;
  let fail: 'before' | 'after' | 'partial' | undefined;
  const store = new TaskStore({
    async loadData(name: string) { return clone(files.get(name) || []); },
    async saveData(name: string, value: any[]) {
      writes++;
      if (fail === 'before') throw new Error('offline');
      files.set(name, clone(fail === 'partial' ? value.slice(0, 2) : value));
      if (fail) throw new Error('response lost');
    },
  } as any);
  const group = store.prepareTaskGroup({ title: 'Parent', tags: ['original'] }, [
    { title: 'First', completed: false }, { title: 'Second', completed: true }, { title: ' ', completed: false },
  ]);
  return { store, group, files, writes: () => writes, fail: (value: typeof fail) => { fail = value; } };
}

test('a parent and checklist save once and notify only after the whole group is stored', async () => {
  const f = fixture();
  const publishedSizes: number[] = [];
  f.store.on(() => publishedSizes.push(f.store.getAll().length));
  const parent = await f.store.createTaskGroup(f.group);
  assert.equal(parent.id, f.group[0].id);
  assert.equal(f.writes(), 1);
  assert.equal(f.store.getAll().length, 3);
  assert.ok(publishedSizes.every(size => size === 0 || size === 3));
  assert.deepEqual(f.store.getSubTasks(parent.id).map(task => task.status), ['todo', 'done']);
});

test('a rejected group rolls memory back and retries with the same identities', async () => {
  const f = fixture();
  const ids = f.group.map(task => task.id);
  f.fail('before');
  await assert.rejects(f.store.createTaskGroup(f.group), /offline/);
  assert.deepEqual(f.store.getAll(), []);
  f.fail(undefined);
  await f.store.createTaskGroup(f.group);
  assert.deepEqual(f.store.getAll().map(task => task.id), ids);
  assert.equal(f.writes(), 2);
});

test('retry after a lost response does not duplicate or overwrite subsequently edited rows', async () => {
  const f = fixture();
  f.fail('after');
  await assert.rejects(f.store.createTaskGroup(f.group), /response lost/);
  const saved = f.files.get('tasks.json')!;
  saved[0].title = 'Edited elsewhere';
  saved[1].status = 'done';
  f.fail(undefined);
  const parent = await f.store.createTaskGroup(f.group);
  assert.equal(parent.title, 'Edited elsewhere');
  assert.equal(f.store.get(f.group[1].id)?.status, 'done');
  assert.equal(f.store.getAll().length, 3);
  assert.equal(f.writes(), 1, 'acknowledged identities need no further write');
});

test('retry fills only missing children after a partial save and preserves external edits', async () => {
  const f = fixture();
  f.fail('partial');
  await assert.rejects(f.store.createTaskGroup(f.group), /response lost/);
  f.files.get('tasks.json')![1].title = 'Edited first child';
  f.fail(undefined);
  await f.store.createTaskGroup(f.group);
  assert.equal(f.store.getAll().length, 3);
  assert.equal(f.store.get(f.group[1].id)?.title, 'Edited first child');
  assert.equal(f.store.get(f.group[2].id)?.title, 'Second');
  assert.equal(f.writes(), 2);
});

test('retry refuses to resurrect a group that has since been moved to archive or trash', async () => {
  for (const destination of ['archive', 'trash']) {
    const f = fixture();
    await f.store.createTaskGroup(f.group);
    f.files.set('tasks.json', []);
    f.files.set(destination === 'archive' ? 'tasks-archive.json' : 'tasks-trash.json',
      destination === 'archive' ? clone(f.group) : [{ id: 'deleted', deletedAt: 123, tasks: clone(f.group) }]);
    await assert.rejects(f.store.createTaskGroup(f.group), /移走或删除/);
    assert.deepEqual(f.files.get('tasks.json'), []);
    assert.equal(f.writes(), 1);
  }
});

test('new groups appear while an earlier save is blocked and repeated submit shares its acknowledgement', async () => {
  const files = new Map<string, any[]>();
  let reads = 0, writes = 0;
  let release!: () => void, entered!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const saving = new Promise<void>(resolve => { entered = resolve; });
  const store = new TaskStore({
    async loadData(name: string) { reads++; return clone(files.get(name) || []); },
    async saveData(name: string, rows: any[]) {
      if (++writes === 1) { entered(); await hold; }
      files.set(name, clone(rows));
    },
  } as any);
  await store.load();
  const initialReads = reads;
  const one = store.prepareTaskGroup({ title: 'First' }, []);
  const two = store.prepareTaskGroup({ title: 'Next' }, [{ title: 'Child', completed: false }]);
  let reentrantSave: Promise<unknown> | undefined;
  const unsubscribe = store.on(() => {
    if (store.get(one[0].id)) reentrantSave = store.createTaskGroup(one);
  });
  const firstSave = store.createTaskGroup(one);
  unsubscribe();
  assert.equal(reentrantSave, firstSave, 'the optimistic event is synchronous and can safely resubmit');
  await saving;
  const repeat = store.createTaskGroup(one);
  const secondSave = store.createTaskGroup(two);
  let secondConfirmed = false;
  void secondSave.then(() => { secondConfirmed = true; });
  try {
    assert.deepEqual(store.getAll().map(task => task.title), ['First', 'Next', 'Child'], 'the second group is visible before returning to the UI');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(repeat, firstSave);
    assert.equal(secondConfirmed, false);
    assert.equal(reads, initialReads, 'first submissions use the already loaded collections');
    assert.equal(writes, 1);
  } finally { release(); }
  const [first, next] = await Promise.all([firstSave, secondSave]);
  assert.deepEqual([first.id, next.id], [one[0].id, two[0].id]);
  assert.equal(writes, 2);
});

test('cold starts and unrecognized groups still check archive and trash before inserting', async () => {
  for (const loaded of [false, true]) {
    const f = fixture();
    if (loaded) await f.store.load();
    f.files.set('tasks-archive.json', [clone(f.group[0])]);
    const group = loaded ? clone(f.group) : f.group;
    await assert.rejects(f.store.createTaskGroup(group), /移走或删除/);
    assert.equal(f.writes(), 0);
  }
});

test('a positioned creation commits peer ranks with the group and preserves later sorting on retry', async () => {
  const f = fixture();
  const peer = { ...f.group[0], id: 'peer', order: 5, title: 'Existing task' };
  f.files.set('tasks.json', [peer]);
  await f.store.load();
  const patches = [{ id: peer.id, changes: { order: 10 } }];

  f.fail('before');
  await assert.rejects(f.store.createTaskGroup(f.group, patches), /offline/);
  assert.deepEqual(f.store.getAll(), [clone(peer)]);
  f.fail(undefined);
  await f.store.createTaskGroup(f.group, patches);
  assert.equal(f.writes(), 2, 'each attempt uses only one save');
  assert.equal(f.files.get('tasks.json')?.length, 1 + f.group.length);
  assert.equal(f.store.get(peer.id)?.order, 10);

  const saved = f.files.get('tasks.json')!;
  saved.find(task => task.id === peer.id).order = 87;
  await f.store.createTaskGroup(f.group, patches);
  assert.equal(f.writes(), 2);
  assert.equal(f.store.get(peer.id)?.order, 87);
});

test('a failed reload disables optimistic first submission until the collections are available again', async () => {
  const f = fixture();
  await f.store.load();
  f.files.set('tasks.json', [f.group[0], f.group[0]]);
  await assert.rejects(f.store.load());
  f.files.set('tasks.json', []);
  f.files.set('tasks-archive.json', [clone(f.group[0])]);
  await assert.rejects(f.store.createTaskGroup(f.group));
  assert.deepEqual(f.store.getAll(), []);
  assert.equal(f.writes(), 0);
});

test('repairing a partial positioned creation preserves an already reordered peer', async () => {
  const f = fixture();
  const peer = { ...f.group[0], id: 'peer', order: 2 };
  f.files.set('tasks.json', [peer]);
  await f.store.load();
  const patches = [{ id: peer.id, changes: { order: 7 } }];

  f.fail('partial');
  await assert.rejects(f.store.createTaskGroup(f.group, patches), /response lost/);
  const saved = f.files.get('tasks.json')!;
  assert.deepEqual(saved.map(task => task.id), [peer.id, f.group[0].id]);
  saved[0].order = 85;
  f.fail(undefined);
  await f.store.createTaskGroup(f.group, patches);
  assert.equal(f.store.get(peer.id)?.order, 85);
  assert.equal(f.store.getAll().length, 1 + f.group.length);
  assert.equal(f.writes(), 2);
});

test('a peer move after a failed positioned creation invalidates the entire old rank repair', async () => {
  const f = fixture();
  const peers = ['left', 'right'].map(id => ({ ...f.group[0], id, order: 5 }));
  f.files.set('tasks.json', peers);
  await f.store.load();
  const patches = [{ id: 'left', changes: { order: 1 } }, { id: 'right', changes: { order: 9 } }];

  f.fail('before');
  await assert.rejects(f.store.createTaskGroup(f.group, patches), /offline/);
  assert.equal(f.store.getAll().length, peers.length);
  f.fail(undefined);
  await f.store.updateTasksBatch([{ id: 'left', changes: { order: 12 } }]);
  await f.store.createTaskGroup(f.group, patches);

  assert.deepEqual(peers.map(({ id }) => f.store.get(id)?.order), [12, 5]);
  assert.ok(f.group.every(({ id }) => f.store.get(id)));
  assert.equal(f.writes(), 3, 'one failed save, one drag, and one successful creation');
});
