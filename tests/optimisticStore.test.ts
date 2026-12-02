import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskStore } from '../src/stores/taskStore.ts';
import { StorageCoordinator, SOURCE_FILE } from '../src/storage/coordinator.ts';
import { SiYuanAVClient } from '../src/storage/avClient.ts';
import type { Binding } from '../src/storage/bootstrap.ts';
import type { LegacySnapshot } from '../src/storage/preflight.ts';

const copy = <T>(value: T): T => value === undefined ? value : structuredClone(value);
const task = (id: string, order: number) => ({ id, order, title: id, notes: '', status: 'todo' as const, priority: 'none' as const, created: 10, updated: 20, tags: [] as string[] });
const empty = (): LegacySnapshot => ({ tasks: [], archived: [], trash: [], projects: [], areas: [], tags: [] });
const gate = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
const order = (store: TaskStore) => store.getAll().sort((a,b) => a.order - b.order).map(t => t.id);

async function fixture() {
  const binding = { schemaVersion: 1, notebookId: 'notebook', docId: 'center', tables: {} } as Binding;
  const files = new Map<string, any>([[SOURCE_FILE, { schemaVersion: 1, mode: 'database', binding }]]);
  const host = { async loadData(name: string) { return copy(files.get(name)); }, async saveData(name: string, data: any) { files.set(name, copy(data)); } };
  let database: LegacySnapshot = { ...empty(), tasks: [task('a',0), task('b',1), task('c',2)] };
  let writes = 0;
  const hooks: { load?: () => Promise<void>; beforeWrite?: () => Promise<void>; beforePreflight?: () => Promise<void> } = {};
  const storage = new StorageCoordinator(host, new SiYuanAVClient(async path => { assert.equal(path, '/api/system/version'); return '3.8.9'; }), {
    verify: async () => {}, mark: async () => {}, repairLocation: async () => {}, ensureViews: async () => {},
    repository: () => ({ async load() { await hooks.load?.(); return copy(database); }, async import() {},
      async preflightSnapshot() { await hooks.beforePreflight?.(); },
      async saveSnapshot(value) { await hooks.beforeWrite?.(); database = copy(value); writes++; },
      async recoverPending(_base, desired) { database = copy(desired); },
    }),
  });
  await storage.start();
  const store = new TaskStore(storage.facade as any); await store.load();
  return { storage, store, hooks, files, database: () => copy(database), setDatabase(value: LegacySnapshot) { database=copy(value); }, writes: () => writes };
}

test('sorting publishes immediately but its promise waits for durable storage', async () => {
  const f = await fixture(), held = gate(), entered = gate();
  f.hooks.beforeWrite = async () => { entered.resolve(); await held.promise; };
  const events: string[] = []; f.store.on(e => events.push(e.type)); let finished=false;
  const pending=f.store.updateTasksBatch([{ id:'a',changes:{order:3} }]).then(() => { finished=true; });
  assert.deepEqual(order(f.store),['b','c','a']); assert.equal(events[0],'change'); assert.equal(f.store.hasPendingWrites,true);
  await entered.promise; assert.equal(finished,false); assert.equal(f.writes(),0);
  held.resolve(); await pending;
  assert.equal(f.store.hasPendingWrites,false); assert.equal(f.writes(),1); assert.equal(f.database().tasks.find(t=>t.id==='a')?.order,3);
});

test('two rapid reorders use successive committed baselines and never redraw the first order', async () => {
  const f = await fixture(), held=gate(), entered=gate(); let count=0;
  f.hooks.beforeWrite=async()=>{ if(count++===0){entered.resolve();await held.promise;} };
  const first=f.store.updateTasksBatch([{id:'a',changes:{order:3}}]); await entered.promise;
  const second=f.store.updateTasksBatch([{id:'a',changes:{order:-1}}]);
  const displays:string[][]=[]; f.store.on(()=>displays.push(order(f.store)));
  assert.deepEqual(order(f.store),['a','b','c']); held.resolve(); await Promise.all([first,second]);
  assert.equal(f.writes(),2); assert.equal(f.database().tasks.find(t=>t.id==='a')?.order,-1);
  assert.ok(displays.every(ids=>ids.join(',')==='a,b,c'),JSON.stringify(displays));
});

test('rapid edits of the same field do not conflict with this Store own preceding save', async () => {
  const f=await fixture(),held=gate(),entered=gate();let count=0;
  f.hooks.beforeWrite=async()=>{if(count++===0){entered.resolve();await held.promise;}};
  const first=f.store.updateTask('a',{title:'first'}); await entered.promise;
  const second=f.store.updateTask('a',{title:'second'}); assert.equal(f.store.get('a')!.title,'second');
  held.resolve(); await Promise.all([first,second]); assert.equal(f.database().tasks.find(t=>t.id==='a')!.title,'second');
});

test('sorting followed by deleting the same parent and checklist preserves the latest trash snapshot', async () => {
  const f=await fixture(); const data=f.database();data.tasks.push({...task('child',0),parentId:'a'});f.setDatabase(data);await f.storage.refresh();await f.store.load();
  const held=gate(),entered=gate();let count=0;
  f.hooks.beforeWrite=async()=>{if(count++===0){entered.resolve();await held.promise;}};
  const reorder=f.store.updateTasksBatch([{id:'a',changes:{order:5}}]);await entered.promise;
  const deleting=f.store.delete('a'); assert.equal(f.store.get('a'),undefined);assert.equal(f.store.get('child'),undefined);
  const displays:string[][]=[];f.store.on(()=>displays.push(f.store.getAll().map(t=>t.id)));
  held.resolve();await Promise.all([reorder,deleting]);
  assert.ok(displays.every(ids=>!ids.includes('a')&&!ids.includes('child')));
  assert.equal(f.database().trash[0].tasks.find((t:any)=>t.id==='a')!.order,5);
  assert.equal(f.database().trash[0].tasks.length,2);
});

test('a refresh begun before a local reorder cannot repaint the obsolete order when it finishes', async () => {
  const f=await fixture(),held=gate(),entered=gate();let count=0;
  f.hooks.load=async()=>{if(count++===0){entered.resolve();await held.promise;}};
  const refreshing=f.storage.refresh().then(()=>f.store.load());await entered.promise;
  const pending=f.store.updateTasksBatch([{id:'a',changes:{order:5}}]);
  const displays:string[][]=[]; f.store.on(()=>displays.push(order(f.store)));
  held.resolve();await Promise.all([refreshing,pending]);
  assert.ok(displays.every(ids=>ids.join(',')==='b,c,a'),JSON.stringify(displays));
  assert.deepEqual(order(f.store),['b','c','a']);
});

test('an admitted edit failing before the database journal rolls back only itself and retains an independent queued edit', async () => {
  const f=await fixture(),held=gate(),entered=gate();let count=0;
  f.hooks.beforePreflight=async()=>{if(count++===0){entered.resolve();await held.promise;throw new Error('unsupported draft');}};
  const first=f.store.updateTask('a',{title:'will fail'});const rejected=assert.rejects(first,/unsupported draft/);await entered.promise;
  const second=f.store.updateTask('b',{title:'keep this'});
  held.resolve(); await rejected;await second;
  assert.equal(f.store.get('a')!.title,'a');assert.equal(f.store.get('b')!.title,'keep this');
  assert.equal(f.database().tasks.find(t=>t.id==='b')!.title,'keep this');assert.equal(f.writes(),1);
});

test('a failed new identity cannot be resurrected by its queued edit', async () => {
  const f=await fixture(),held=gate(),entered=gate();let count=0;
  f.hooks.beforePreflight=async()=>{if(count++===0){entered.resolve();await held.promise;throw new Error('create failed');}};
  const adding=f.store.add(task('new',4));const rejected=assert.rejects(adding,/create failed/);await entered.promise;
  const updating=f.store.updateTask('new',{title:'dependent edit'});const editRejected=assert.rejects(updating,/未成功/);
  held.resolve();await Promise.all([rejected,editRejected]);assert.equal(f.store.get('new'),undefined);
  assert.equal(f.database().tasks.some(t=>t.id==='new'),false);assert.equal(f.writes(),0);
});

test('a failed creation cannot survive through its queued trash and restore snapshots', async () => {
  const f=await fixture(),held=gate(),entered=gate();let count=0;
  f.hooks.beforePreflight=async()=>{if(count++===0){entered.resolve();await held.promise;throw new Error('create failed');}};
  const adding=assert.rejects(f.store.add(task('new',4)),/create failed/);await entered.promise;
  const deleting=assert.rejects(f.store.delete('new'),/未成功/);
  const restoring=assert.rejects(f.store.restoreLastTrashedBatch(),/未成功/);
  const independent=f.store.updateTask('b',{title:'keep independent edit'});
  held.resolve();await Promise.all([adding,deleting,restoring,independent]);
  assert.equal(f.store.get('new'),undefined);assert.equal(f.database().trash.length,0);
  assert.equal(f.database().tasks.some(t=>t.id==='new'),false);
  assert.equal(f.store.get('b')!.title,'keep independent edit');assert.equal(f.writes(),1);
});

test('two deletes issued in the same millisecond have separate recovery batches', async () => {
  const f=await fixture(),originalNow=Date.now;Date.now=()=>123456;
  try {await Promise.all([f.store.delete('a'),f.store.delete('b')]);}
  finally {Date.now=originalNow;}
  const batches=f.database().trash;assert.equal(batches.length,2);assert.equal(new Set(batches.map(b=>b.id)).size,2);
  assert.deepEqual(f.database().tasks.map(t=>t.id),['c']);
});

test('a read started before a mutation publishes its committed data under the pending overlay', async () => {
  const files=new Map<string,any>([['tasks.json',[task('a',0),task('b',1)]],['tasks-archive.json',[]],['tasks-trash.json',[]]]);
  let hold=false;const held=gate(),entered=gate();
  const port={async loadData(name:string){const data=copy(files.get(name));if(hold){entered.resolve();await held.promise;}return data;},async saveData(name:string,data:any){files.set(name,copy(data));}};
  const store=new TaskStore(port as any);await store.load();hold=true;
  const reading=store.load();await entered.promise;
  const pending=store.updateTasksBatch([{id:'a',changes:{order:2}}]);
  const displays:string[][]=[];store.on(()=>displays.push(order(store)));
  hold=false;held.resolve();await Promise.all([reading,pending]);
  assert.ok(displays.every(ids=>ids.join(',')==='b,a'));assert.deepEqual(order(store),['b','a']);
});
