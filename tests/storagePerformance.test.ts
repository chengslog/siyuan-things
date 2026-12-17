import test from 'node:test';
import assert from 'node:assert/strict';
import { AVRepository, AVConflictError, encodeCell } from '../src/storage/avRepository.ts';
import { StorageCoordinator, SOURCE_FILE, WRITE_INTENT_FILE, OBSERVATION_FILE } from '../src/storage/coordinator.ts';
import { SiYuanAVClient, newSiyuanId } from '../src/storage/avClient.ts';
import { verifyDatabaseBinding, type Binding } from '../src/storage/bootstrap.ts';
import { TABLE_NAMES, getTableSpecs } from '../src/storage/avSchema.ts';
import type { LegacySnapshot } from '../src/storage/preflight.ts';
import { memoryCodec } from './helpers/nativeNotesMemory.ts';
import { TaskStore } from '../src/stores/taskStore.ts';
import { ProjectStore } from '../src/stores/projectStore.ts';
import { AreaStore } from '../src/stores/areaStore.ts';
import { TagStore } from '../src/stores/tagStore.ts';
import { deleteAreaCascade, deleteHeadingCascade, deleteProjectCascade, deleteTagCascade } from '../src/stores/cascades.ts';
import { BaseStore } from '../src/stores/base.ts';

const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
const empty = (): LegacySnapshot => ({ tasks: [], archived: [], trash: [], projects: [], areas: [], tags: [] });
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: `Task ${id}`, notes: '', status: 'todo', priority: 'none',
  created: 10, updated: 20, tags: [], order: 0, ...extra,
});

/** Realistic V2 kernel fixture tracking every HTTP call including SQL, flush, AV, and plugin data reads. */
function fullV2Fixture() {
  const notebookId = newSiyuanId();
  const docId = newSiyuanId();
  const binding: Binding = { schemaVersion: 2, notebookId, docId, tables: {} as any };
  const avs = new Map<string, any>();
  const blocks = new Map<string, any>();
  const pendingBlocks = new Map<string, any>();
  const notebooks = [{ id: notebookId, name: '数据库', closed: false }];
  const attrs = new Map<string, Record<string, string>>();
  const files = new Map<string, any>();
  const apiCalls: Array<{ path: string; body: any }> = [];
  const dataReads: string[] = [];
  const dataWrites: string[] = [];

  blocks.set(docId, { id: docId, root_id: docId, box: notebookId, type: 'd', markdown: '# Things 数据中心' });
  for (const table of TABLE_NAMES) {
    const spec = getTableSpecs(2)[table];
    const avId = newSiyuanId();
    const blockId = newSiyuanId();
    const tableDocId = newSiyuanId();
    const keys: Record<string, string> = {};
    for (const field of [spec.titleField, ...spec.columns.map(c => c.field)]) keys[field] = newSiyuanId();
    binding.tables[table] = { avId, blockId, docId: tableDocId, keys };
    blocks.set(blockId, {
      id: blockId, root_id: tableDocId, box: notebookId, type: 'av',
      markdown: `<div data-type="NodeAttributeView" data-node-id="${blockId}" data-av-id="${avId}"></div>`,
    });
    avs.set(avId, {
      id: avId,
      keyValues: [
        { key: { id: keys[spec.titleField], type: 'block' }, values: [] },
        ...spec.columns.map(c => ({
          key: { id: keys[c.field], type: c.type },
          values: [],
        })),
      ],
    });
  }
  // Wire relation avIDs after all avIds are allocated.
  for (const table of TABLE_NAMES) {
    const spec = getTableSpecs(2)[table];
    const av = avs.get(binding.tables[table].avId);
    for (const c of spec.columns) {
      if (!c.relation) continue;
      const kv = av.keyValues.find((entry: any) => entry.key.id === binding.tables[table].keys[c.field]);
      kv.key.relation = { avID: binding.tables[c.relation].avId };
    }
  }
  files.set(SOURCE_FILE, { schemaVersion: 1, mode: 'database', binding: clone(binding) });

  let failNextSetCells = false;
  const host = {
    async loadData(name: string) { dataReads.push(name); return clone(files.get(name)); },
    async saveData(name: string, value: any) { dataWrites.push(name); files.set(name, clone(value)); },
  };
  const client = new SiYuanAVClient(async (path, body: any) => {
    apiCalls.push({ path, body: clone(body) });
    if (path === '/api/system/version') return '3.8.9';
    if (path === '/api/notebook/lsNotebooks') return { notebooks: clone(notebooks) };
    if (path === '/api/sqlite/flushTransaction') {
      for (const [id, row] of pendingBlocks) blocks.set(id, row);
      pendingBlocks.clear();
      return null;
    }
    if (path === '/api/query/sql') {
      const ids = [...String(body.stmt).matchAll(/'(\d{14}-[a-z0-9]{7})'/g)].map(m => m[1]);
      return ids.map(id => blocks.get(id)).filter(Boolean).map(clone);
    }
    if (path === '/api/attr/getBlockAttrs') return clone(attrs.get(body.id) || {});
    if (path === '/api/attr/setBlockAttrs') {
      attrs.set(body.id, { ...(attrs.get(body.id) || {}), ...body.attrs });
      return null;
    }
    if (path === '/api/av/getAttributeView') return { av: clone(avs.get(body.id)) };
    if (path === '/api/av/addAttributeViewBlocks') {
      for (const src of body.srcs) {
        avs.get(body.avID).keyValues[0].values.push({
          blockID: src.itemID, isDetached: true, type: 'block', block: { id: src.id, content: src.content },
        });
      }
      return null;
    }
    if (path === '/api/av/batchSetAttributeViewBlockAttrs') {
      if (failNextSetCells) {
        failNextSetCells = false;
        throw new Error('simulated kernel write failure');
      }
      for (const patch of body.values) {
        const entry = avs.get(body.avID).keyValues.find((kv: any) => kv.key.id === patch.keyID);
        assert.ok(entry, `missing key ${patch.keyID}`);
        const value = { ...clone(patch.value), blockID: patch.itemID, keyID: patch.keyID };
        const idx = entry.values.findIndex((old: any) => old.blockID === patch.itemID);
        if (idx < 0) entry.values.push(value); else entry.values[idx] = value;
      }
      return null;
    }
    if (path === '/api/av/removeAttributeViewBlocks') {
      for (const entry of avs.get(body.avID).keyValues) {
        entry.values = entry.values.filter((v: any) => !body.srcIDs.includes(v.blockID));
      }
      return null;
    }
    throw new Error(`Unexpected API ${path}`);
  });

  const tableNameByAvId = new Map<string, string>(TABLE_NAMES.map(name => [binding.tables[name].avId, name]));
  const avReads = () => apiCalls
    .filter(c => c.path === '/api/av/getAttributeView')
    .map(c => tableNameByAvId.get(c.body.id) || c.body.id);
  const item = (table: typeof TABLE_NAMES[number], id: string) =>
    avs.get(binding.tables[table].avId).keyValues
      .find((entry: any) => entry.key.id === binding.tables[table].keys.id)
      .values.find((v: any) => v.text.content === id)?.blockID;

  return {
    binding, avs, blocks, pendingBlocks, notebooks, attrs, files, host, client,
    apiCalls, dataReads, dataWrites, avReads, item,
    resetLogs() { apiCalls.length = 0; dataReads.length = 0; dataWrites.length = 0; },
    failNextWrite() { failNextSetCells = true; },
    async seed(snapshot: LegacySnapshot) { await new AVRepository(client, binding).import(snapshot); },
    createCoordinator() {
      return new StorageCoordinator(host, client, {
        now: () => 1793156400123,
        ensureViews: async () => {},
      });
    },
  };
}

test('V2 incremental writes cover tags, areas, projects and headings with minimal AV reads', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const f = fullV2Fixture();
  await f.seed({
    ...empty(),
    areas: [{ id: 'a1', name: 'Work', notes: '', order: 0, created: 1, updated: 1 }],
    projects: [
      {
        id: 'p1', name: 'Standalone', notes: 'Note A', status: 'active', order: 0, created: 1, updated: 1,
        headings: [{ id: 'h1', title: 'Phase 1', order: 0, collapsed: false }],
      },
      { id: 'p2', name: 'In Area', notes: '', areaId: 'a1', status: 'active', order: 1, created: 1, updated: 1, headings: [] },
    ],
    tags: [{ id: 't1', name: 'Urgent', color: '#ff0000', order: 0 }],
    tasks: [task('task1', { projectId: 'p1', headingId: 'h1', tags: ['t1'] })],
  });

  const c = f.createCoordinator();
  await c.start();

  // 1. Tag rename reads ONLY 'tags' (3 getAV total, 0 flushTransaction)
  const tags = await c.read('tags.json');
  tags[0].name = 'Critical';
  f.resetLogs();
  await c.write('tags.json', tags);
  assert.deepEqual(f.avReads(), ['tags', 'tags', 'tags']);
  assert.equal(f.apiCalls.filter(call => call.path === '/api/sqlite/flushTransaction').length, 0);
  // Observation unchanged -> no extra OBSERVATION_FILE read inside persistObservation
  assert.equal(f.dataReads.filter(name => name === OBSERVATION_FILE).length, 1);

  // 2. Area rename reads ONLY 'areas' (3 getAV total, 0 flushTransaction)
  const areas = await c.read('areas.json');
  areas[0].name = 'Life';
  f.resetLogs();
  await c.write('areas.json', areas);
  assert.deepEqual(f.avReads(), ['areas', 'areas', 'areas']);
  assert.equal(f.apiCalls.filter(call => call.path === '/api/sqlite/flushTransaction').length, 0);

  // 3. Standalone project edit (no areaId) reads ONLY 'projects' (3 getAV total)
  const projects = await c.read('projects.json');
  projects[0].name = 'Standalone v2';
  f.resetLogs();
  await c.write('projects.json', projects);
  assert.deepEqual(f.avReads(), ['projects', 'projects', 'projects']);

  // 4. Project WITH areaId edit reads ONLY 'projects' and 'areas' (6 getAV total)
  const projects2 = await c.read('projects.json');
  projects2[1].name = 'In Area v2';
  f.resetLogs();
  await c.write('projects.json', projects2);
  assert.equal(f.avReads().length, 6);
  assert.ok(f.avReads().every(name => name === 'projects' || name === 'areas'));

  // 5. Heading collapse toggle reads ONLY 'projects' and 'headings' (6 getAV total, never tasks/tags/trash)
  const projects3 = await c.read('projects.json');
  projects3[0].headings[0].collapsed = true;
  projects3[0].updated = 99;
  f.resetLogs();
  await c.write('projects.json', projects3);
  assert.equal(f.avReads().length, 6);
  assert.ok(f.avReads().every(name => name === 'projects' || name === 'headings'));

  // 6. Rich note edit on a project reuses prepared view in preflight (no duplicate preflight getAV)
  const projects4 = await c.read('projects.json');
  projects4[0].notes = '**Updated note**';
  f.resetLogs();
  await c.write('projects.json', projects4);
  // 3 incremental phases + 3 writeRichNotes checks (before, reserved, after) = 6 (previously 7 with preflight getAV!)
  assert.deepEqual(f.avReads(), ['projects', 'projects', 'projects', 'projects', 'projects', 'projects']);

  // Verify full round-trip after refresh
  await c.refresh();
  assert.equal((await c.read('tags.json'))[0].name, 'Critical');
  assert.equal((await c.read('areas.json'))[0].name, 'Life');
  const reloadedProjects = await c.read('projects.json');
  assert.equal(reloadedProjects[0].name, 'Standalone v2');
  assert.equal(reloadedProjects[0].notes, '**Updated note**');
  assert.equal(reloadedProjects[0].headings[0].collapsed, true);
  assert.equal(reloadedProjects[1].name, 'In Area v2');
});

test('V2 incremental deletion of a project/tag rewrites dangling archived-task AV relations safely', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const f = fullV2Fixture();
  await f.seed({
    ...empty(),
    projects: [{ id: 'p1', name: 'Old Project', notes: '', status: 'active', order: 0, created: 1, updated: 1, headings: [{ id: 'h1', title: 'H1', order: 0 }] }],
    tags: [{ id: 't1', name: 'Old Tag', order: 0 }],
    archived: [task('arch1', { status: 'done', completedDate: 100, projectId: 'p1', headingId: 'h1', tags: ['t1'] })],
  });

  const c = f.createCoordinator();
  await c.start();

  // Delete project even though archived task still points to p1/h1.
  await c.write('projects.json', []);
  await c.refresh();
  assert.deepEqual(await c.read('projects.json'), []);
  const archived = await c.read('tasks-archive.json');
  assert.equal(archived.length, 1);
  assert.equal(archived[0].projectId, 'p1', 'historical unresolved projectId survives without breaking AV relations');
  assert.equal(archived[0].headingId, 'h1');

  // Delete tag even though archived task still points to t1.
  await c.write('tags.json', []);
  await c.refresh();
  assert.deepEqual(await c.read('tags.json'), []);
  assert.deepEqual((await c.read('tasks-archive.json'))[0].tags, ['t1']);
});

test('V2 incremental save falls back safely to full read when a stale cached table hits a concurrent native delete', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const f = fullV2Fixture();
  await f.seed({
    ...empty(),
    tags: [
      { id: 't1', name: 'Removed Natively', order: 0 },
      { id: 't2', name: 'Edited By Plugin', order: 1 },
    ],
    tasks: [task('task1', { tags: ['t1'] })],
  });

  const repo = new AVRepository(f.client, f.binding);
  const base = await repo.load();
  const desired = clone(base);
  desired.tags[1].name = 'Renamed';
  const write = await repo.prepareIncrementalWrite(base, desired);

  // Between prepare and save, native SiYuan clears tasks.tags and removes tag t1.
  await f.client.setCells(f.binding.tables.tasks.avId, [{
    itemID: f.item('tasks', 'task1'),
    keyID: f.binding.tables.tasks.keys.tags,
    value: encodeCell('relation', []),
  }]);
  await f.client.removeRows(f.binding.tables.tags.avId, [f.item('tags', 't1')]);

  await write.save(desired, base);
  const saved = await write.readback();
  assert.deepEqual(saved.tags.map((row: any) => [row.id, row.name]), [['t2', 'Renamed']]);
  assert.deepEqual(saved.tasks[0].tags, []);
});

test('verifyDatabaseBinding(false, false) skips flushTransaction on happy path and lazily flushes when index lags', async () => {
  const f = fullV2Fixture();

  // 1. Happy path: 0 flushTransaction, 0 getAV, only lsNotebooks + query/sql
  f.resetLogs();
  await verifyDatabaseBinding(f.client, f.binding, false, false);
  assert.equal(f.apiCalls.length, 2);
  assert.equal(f.apiCalls.filter(c => c.path === '/api/sqlite/flushTransaction').length, 0);
  assert.equal(f.apiCalls.filter(c => c.path === '/api/av/getAttributeView').length, 0);

  // 2. Lagging SQLite index (pendingBlocks): lazily flushes and succeeds
  for (const [id, row] of f.blocks) f.pendingBlocks.set(id, row);
  f.blocks.clear();
  f.resetLogs();
  await verifyDatabaseBinding(f.client, f.binding, false, false);
  assert.equal(f.apiCalls.filter(c => c.path === '/api/sqlite/flushTransaction').length, 1);
  assert.equal(f.apiCalls.filter(c => c.path === '/api/query/sql').length, 2);

  // 3. Truly removed carrier block: flushes once then rejects
  f.blocks.delete(f.binding.tables.tasks.blockId);
  f.resetLogs();
  await assert.rejects(verifyDatabaseBinding(f.client, f.binding, false, false), /缺失|替换/);
  assert.equal(f.apiCalls.filter(c => c.path === '/api/sqlite/flushTransaction').length, 1);
});

test('cold start and refresh avoid duplicate 7-table AV reads and redundant markDatabase/flushTransaction calls', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const f = fullV2Fixture();
  await f.seed({ ...empty(), tasks: [task('one')] });

  // Cold start: single 7-table AV read (not 14!), marks once
  f.resetLogs();
  const c = f.createCoordinator();
  await c.start();
  assert.equal(f.avReads().length, TABLE_NAMES.length, 'cold start reads each of the 7 AV tables once');
  assert.equal(f.apiCalls.filter(call => call.path === '/api/attr/setBlockAttrs').length, 1);

  // Steady-state refresh: single 7-table AV read, 0 flushTransaction, 0 markDatabase attrs calls, single OBSERVATION_FILE read
  f.resetLogs();
  await c.refresh();
  assert.equal(f.avReads().length, TABLE_NAMES.length, 'refresh reads each of the 7 AV tables once, not twice');
  assert.equal(f.apiCalls.filter(call => call.path === '/api/sqlite/flushTransaction').length, 0);
  assert.equal(f.apiCalls.filter(call => call.path === '/api/attr/getBlockAttrs').length, 0);
  assert.equal(f.apiCalls.filter(call => call.path === '/api/attr/setBlockAttrs').length, 0);
  assert.equal(f.dataReads.filter(name => name === OBSERVATION_FILE).length, 1);

  // Damaged schema is STILL rejected on refresh!
  const tasksAv = f.avs.get(f.binding.tables.tasks.avId);
  const savedKey = tasksAv.keyValues[0].key.type;
  tasksAv.keyValues[0].key.type = 'text';
  await assert.rejects(c.refresh(), /主列|数据库列/);
  tasksAv.keyValues[0].key.type = savedKey;
});

test('cascading deletes commit atomically in 1 transaction with instant optimistic UI and full rollback on failure', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const f = fullV2Fixture();
  await f.seed({
    ...empty(),
    areas: [{ id: 'a1', name: 'Work', notes: '', order: 0, created: 1, updated: 1 }],
    projects: [
      {
        id: 'p1', name: 'Launch', notes: '', areaId: 'a1', status: 'active', order: 0, created: 1, updated: 1,
        headings: [{ id: 'h1', title: 'Prep', order: 0 }, { id: 'h2', title: 'Ship', order: 1 }],
      },
      { id: 'p2', name: 'Ops', notes: '', areaId: 'a1', status: 'active', order: 1, created: 1, updated: 1, headings: [] },
    ],
    tags: [
      { id: 't1', name: 'Parent', order: 0 },
      { id: 't2', name: 'Child', parentId: 't1', order: 1 },
    ],
    tasks: [
      task('task1', { projectId: 'p1', headingId: 'h1', tags: ['t1'] }),
      task('task2', { areaId: 'a1', tags: ['t1'] }),
    ],
    archived: [
      task('arch1', { status: 'done', completedDate: 50, tags: ['t1'] }),
    ],
  });

  const c = f.createCoordinator();
  await c.start();
  let writeFilesCount = 0;
  const origWriteFiles = c.writeFiles.bind(c);
  c.writeFiles = async (files: Record<string, any[]>) => {
    writeFilesCount++;
    return origWriteFiles(files);
  };

  const plugin = c.facade as any;
  const areas = new AreaStore(plugin);
  const projects = new ProjectStore(plugin);
  const tasks = new TaskStore(plugin, id => projects.get(id)?.status);
  const tags = new TagStore(plugin, id => tasks.removeTagFromAll(id), id => deleteTagCascade({ plugin, tasks, tags }, id));
  await Promise.all([areas.load(), projects.load(), tasks.load(), tags.load()]);

  // 1. Delete heading cascade -> Frame 0 optimistic + 1 atomic transaction
  writeFilesCount = 0;
  f.resetLogs();
  const hDel = deleteHeadingCascade({ plugin, tasks, projects }, 'p1', 'h1');
  assert.equal(tasks.get('task1')?.headingId, undefined, 'optimistic heading detach on Frame 0');
  assert.deepEqual(projects.get('p1')?.headings.map(h => h.id), ['h2'], 'optimistic heading removal on Frame 0');
  await hDel;
  assert.equal(writeFilesCount, 1, 'heading cascade commits in 1 transaction');
  assert.equal(f.apiCalls.filter(call => call.path === '/api/sqlite/flushTransaction').length, 0);

  // 2. Delete tag cascade (via TagStore.delete wired to deleteTagCascade) -> 1 atomic transaction
  writeFilesCount = 0;
  f.resetLogs();
  const tDel = tags.delete('t1');
  assert.equal(tags.get('t1'), undefined);
  assert.equal(tags.get('t2')?.parentId, undefined);
  assert.deepEqual(tasks.get('task1')?.tags, []);
  assert.deepEqual(tasks.get('task2')?.tags, []);
  await tDel;
  assert.equal(writeFilesCount, 1, 'tag cascade commits in 1 transaction');
  assert.equal(f.apiCalls.filter(call => call.path === '/api/sqlite/flushTransaction').length, 0);

  // 3. Delete project cascade -> 1 atomic transaction
  writeFilesCount = 0;
  f.resetLogs();
  const pDel = deleteProjectCascade({ plugin, tasks, projects }, 'p1');
  assert.equal(projects.get('p1'), undefined);
  assert.equal(tasks.get('task1')?.projectId, undefined);
  await pDel;
  assert.equal(writeFilesCount, 1, 'project cascade commits in 1 transaction');

  // 4. Atomic rollback on failure during area cascade (touches 3 stores: areas + projects + tasks)
  writeFilesCount = 0;
  f.failNextWrite();
  const failedArea = deleteAreaCascade({ plugin, tasks, projects, areas }, 'a1');
  // Frame 0 optimistic state reflects deletion before rejection
  assert.equal(areas.get('a1'), undefined);
  assert.equal(projects.get('p2')?.areaId, undefined);
  assert.equal(tasks.get('task2')?.areaId, undefined);
  await assert.rejects(failedArea, /simulated kernel write failure|数据库保存中断/);
  assert.equal(writeFilesCount, 1);
  // ALL 3 stores roll back atomically!
  assert.equal(areas.get('a1')?.name, 'Work');
  assert.equal(projects.get('p2')?.areaId, 'a1');
  assert.equal(tasks.get('task2')?.areaId, 'a1');

  // 5. Recover after simulated interruption (refresh replays saved intent cleanly)
  await c.refresh();
  await Promise.all([areas.load(), projects.load(), tasks.load(), tags.load()]);
  assert.equal(areas.get('a1'), undefined, 'recovery replays interrupted atomic area cascade cleanly');
  assert.equal(projects.get('p2')?.areaId, undefined);
  assert.equal(tasks.get('task2')?.areaId, undefined);
  assert.equal(f.files.get(WRITE_INTENT_FILE), null);
});

test('external status change combined with interrupted frontend edit does not deadlock WRITE_INTENT_FILE recovery', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const f = fullV2Fixture();
  await f.seed({
    ...empty(),
    tasks: [
      task('t1', { title: 'External Target', status: 'todo' }),
      task('t2', { title: 'Frontend Target', status: 'todo' }),
    ],
  });

  const c = f.createCoordinator();
  await c.start();

  // Simulate an external agent (e.g. Codex via kernel) marking t1 done directly in AV.
  await f.client.setCells(f.binding.tables.tasks.avId, [
    { itemID: f.item('tasks', 't1'), keyID: f.binding.tables.tasks.keys.status, value: encodeCell('select', 'done') },
    { itemID: f.item('tasks', 't1'), keyID: f.binding.tables.tasks.keys.completedDate, value: encodeCell('date', 999000) },
  ]);

  // Meanwhile, the frontend edits t2 and suffers an interrupted write leaving WRITE_INTENT_FILE behind.
  const localTasks = await c.read('tasks.json');
  localTasks.find((row: any) => row.id === 't2').title = 'Frontend Edited';
  f.failNextWrite();
  await assert.rejects(c.write('tasks.json', localTasks), /simulated kernel write failure|数据库保存中断/);
  assert.ok(f.files.get(WRITE_INTENT_FILE), 'interrupted write persists intent for recovery');

  // Recovery must preserve BOTH the external completion of t1 AND the frontend edit of t2 without deadlocking!
  await c.refresh();
  assert.equal(f.files.get(WRITE_INTENT_FILE), null, 'WRITE_INTENT_FILE cleared after recovery');
  const recovered = await c.read('tasks.json');
  const rec1 = recovered.find((row: any) => row.id === 't1');
  const rec2 = recovered.find((row: any) => row.id === 't2');
  assert.equal(rec1?.status, 'done');
  assert.equal(rec1?.completedDate, 999000);
  assert.equal(rec2?.title, 'Frontend Edited');
});

test('V2 incremental delete falls back safely when a concurrent write attaches a new referrer', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const f = fullV2Fixture();
  await f.seed({
    ...empty(),
    tags: [{ id: 't1', name: 'Ephemeral Tag', order: 0 }],
    tasks: [task('task1', { tags: [] })],
  });

  const repo = new AVRepository(f.client, f.binding);
  const base = await repo.load();
  const desired = clone(base);
  desired.tags = [];
  // Prepare incremental write when task1 does not yet reference t1 (only 'tags' is scoped).
  const write = await repo.prepareIncrementalWrite(base, desired);

  // Concurrently, native SiYuan attaches t1 to task1.
  await f.client.setCells(f.binding.tables.tasks.avId, [{
    itemID: f.item('tasks', 'task1'),
    keyID: f.binding.tables.tasks.keys.tags,
    value: encodeCell('relation', [f.item('tags', 't1')]),
  }]);

  await write.save(desired, base);
  const reloaded = await repo.load();
  assert.deepEqual(reloaded.tags, []);
  assert.equal(reloaded.tasks.length, 1);
  // Referrer was reconciled cleanly without leaving a dangling AV relation pointing at deleted tag itemID.
  const taskAv = f.avs.get(f.binding.tables.tasks.avId);
  const tagsCol = taskAv.keyValues.find((kv: any) => kv.key.id === f.binding.tables.tasks.keys.tags);
  const cell = tagsCol.values.find((v: any) => v.blockID === f.item('tasks', 'task1'));
  assert.deepEqual(cell?.relation?.blockIDs || [], []);
});

test('BaseStore.runTransaction publishes all stores before notifying listeners and rejects duplicate stores', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const f = fullV2Fixture();
  await f.seed({
    ...empty(),
    projects: [{ id: 'p1', name: 'Alpha', notes: '', status: 'active', order: 0, created: 1, updated: 1, headings: [] }],
    tasks: [task('task1', { projectId: 'p1' })],
  });

  const c = f.createCoordinator();
  await c.start();
  const plugin = c.facade as any;
  const projects = new ProjectStore(plugin);
  const tasks = new TaskStore(plugin, id => projects.get(id)?.status);
  await Promise.all([projects.load(), tasks.load()]);

  // Duplicate stores in a single runTransaction must throw synchronously/reject cleanly.
  assert.throws(
    () => BaseStore.runTransaction(plugin, [
      { store: projects, mutate: () => {} },
      { store: projects, mutate: () => {} },
    ]),
    /Duplicate store/,
  );

  // When projects emits change during cascade delete, tasks must ALREADY have detached projectId.
  let taskProjectIdSeenInsideProjectListener: string | undefined = 'sentinel';
  projects.on(() => {
    taskProjectIdSeenInsideProjectListener = tasks.get('task1')?.projectId;
  });
  await deleteProjectCascade({ plugin, tasks, projects }, 'p1');
  assert.equal(taskProjectIdSeenInsideProjectListener, undefined);
});
