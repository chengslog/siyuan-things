import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { dragInsertionIndex } from '../src/utils/taskOrder.ts';
import { TagStore } from '../src/stores/tagStore.ts';
import { TaskStore } from '../src/stores/taskStore.ts';
import { ProjectStore } from '../src/stores/projectStore.ts';
import { AreaStore } from '../src/stores/areaStore.ts';
import { StorageCoordinator, SOURCE_FILE } from '../src/storage/coordinator.ts';
import { SiYuanAVClient } from '../src/storage/avClient.ts';
import type { Binding } from '../src/storage/bootstrap.ts';
import type { LegacySnapshot } from '../src/storage/preflight.ts';

function execute(source: string, globals: Record<string, unknown>) {
  const context = vm.createContext(globals);
  vm.runInContext(
    ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText,
    context,
  );
  return context;
}

test('checklist desktop drag downward lands between B and C without shifting C and emits non-null dragend id', () => {
  const source = readFileSync(new URL('../src/components/Checklist.svelte', import.meta.url), 'utf8');
  const start = source.indexOf('  function onMove(');
  const end = source.indexOf('  function cleanup(');
  assert.ok(start > 0 && end > start);
  const slice = source.slice(start, end).replace(/\bexport\s+function\b/g, 'function');

  const makeEl = () => ({ style: { transform: '', transition: '', visibility: '' } });
  const itemElements = new Map([
    ['a', makeEl()],
    ['b', makeEl()],
    ['c', makeEl()],
  ]);
  const events: Array<{ type: string; detail: any }> = [];
  const ghostEl = { style: { transform: '' } };

  const context = execute(
    `let items = [{ id: 'a', title: 'A', completed: false }, { id: 'b', title: 'B', completed: false }, { id: 'c', title: 'C', completed: false }];
     let draggedId = 'a', draggedIndex = 0, insertIndex = 0, itemHeight = 40;
     let startY = 20, currentY = 20, draggedStartTop = 0;
     const initialPositions = [{ id: 'a', centerY: 20 }, { id: 'b', centerY: 60 }, { id: 'c', centerY: 100 }];\n` +
      slice +
      `\nfunction state() { return { items, insertIndex }; }`,
    {
      dragInsertionIndex,
      itemElements,
      ghostEl,
      dispatch: (type: string, detail: any) => events.push({ type, detail }),
      cleanup: () => {
        context.draggedId = null;
      },
    },
  );

  // Drag A downward so its center (75) passes B's center (60) but stays above C's center (100).
  context.onMove({ clientY: 75, preventDefault() {} });
  assert.equal(context.state().insertIndex, 1);
  assert.equal(itemElements.get('b')!.style.transform, 'translate3d(0, -40px, 0)');
  assert.equal(itemElements.get('c')!.style.transform, '');

  context.onEnd();
  assert.deepEqual(Array.from(context.state().items.map((row: any) => row.id)), ['b', 'a', 'c']);
  const dragEndEvent = events.find(ev => ev.type === 'dragend');
  assert.equal(dragEndEvent?.detail?.id, 'a');
});

test('DragSort cross-group showGapAt locks baseline geometry to prevent feedback oscillation', () => {
  const source = readFileSync(new URL('../src/components/DragSort.svelte', import.meta.url), 'utf8');
  const start = source.indexOf('  function captureGapBaseRects(');
  const end = source.indexOf('  function resetPeerPositions(');
  assert.ok(start > 0 && end > start);
  const slice = source.slice(start, end).replace(/\bexport\s+function\b/g, 'function');

  let bTop = 40;
  const makeEl = (getTop: () => number) => ({
    style: { transform: '', transition: '', top: '' },
    getBoundingClientRect: () => ({ top: getTop(), bottom: getTop() + 40, height: 40 }),
  });
  const elA = makeEl(() => 0);
  const elB = makeEl(() => bTop);
  const indicatorEl = { style: { top: '' }, className: '', remove() {} };

  const context = execute(
    `let items = [{ id: 'a' }, { id: 'b' }];
     let itemKey = 'id';
     let draggedId = null, draggedIndex = -1, insertIndex = -1, itemHeight = 40;
     let initialPositions = [];
     let gapBaseRects = null, activeGapHeight = 0, activeGapIdx = -1;
     let indicatorEl = null;\n` + slice,
    {
      containerEl: {
        getBoundingClientRect: () => ({ top: 0, bottom: 80 }),
        appendChild: () => {},
      },
      itemElements: new Map([['a', elA], ['b', elB]]),
      document: { createElement: () => indicatorEl },
      calcOffset: () => 0,
    },
  );

  // Pointer at y=50 (< B's baseline center 60) opens gap at idx 1, pushing B down by 40px.
  context.showGapAt(50, 40);
  assert.equal(elA.style.transform, '');
  assert.equal(elB.style.transform, 'translate3d(0, 40px, 0)');
  assert.equal(indicatorEl.style.top, '60px');

  // Even after B's live DOM rect moves down to top=80 (center=100), moving pointer to y=70
  // must still resolve idx=2 against the locked baseline (center 60), not oscillate back to 1.
  bTop = 80;
  assert.equal(context.computeInsertIndex(70), 2);
  context.showGapAt(70, 40);
  assert.equal(elB.style.transform, '');
});

test('sidebar delete uses native confirmation, batches cleanup, promotes child tags, and avoids sequential reorder writes', () => {
  const indexTs = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const tagStoreTs = readFileSync(new URL('../src/stores/tagStore.ts', import.meta.url), 'utf8');
  const taskList = readFileSync(new URL('../src/components/TaskList.svelte', import.meta.url), 'utf8');
  const tagPicker = readFileSync(new URL('../src/components/TagPicker.svelte', import.meta.url), 'utf8');

  // Sidebar delete uses siyuanConfirm and never leaves the old 2.5s auto-disarm flash.
  assert.match(indexTs, /private bindRowDelete[\s\S]*?siyuanConfirm\(/);
  assert.doesNotMatch(indexTs, /btn\.classList\.add\('is-arming'\)/);
  assert.match(tagStoreTs, /getChildTags\(id\)[\s\S]*?parentId = undefined/);
  assert.match(indexTs, /private async deleteProjectFromSidebar[\s\S]*?deleteProjectCascade/);
  assert.match(indexTs, /private async deleteAreaFromSidebar[\s\S]*?deleteAreaCascade/);
  assert.match(indexTs, /private async deleteTag[\s\S]*?deleteTagCascade/);
  assert.match(taskList, /async function removeHeading[\s\S]*?deleteHeadingCascade/);

  // Sidebar drag reorder batches order updates in a single transaction instead of N sequential writes.
  const reorderFn = indexTs.slice(indexTs.indexOf('private async reorderSection'), indexTs.indexOf('private closeCreateCard'));
  assert.match(reorderFn, /this\.store\.areas\.batch/);
  assert.match(reorderFn, /this\.store\.projects\.batch/);
  assert.match(reorderFn, /this\.store\.tags\.batch/);
  assert.doesNotMatch(reorderFn, /for \(let i = 0; i < ids\.length; i\+\+\)/);

  // IME composition guard on sidebar rename/create and TagPicker.
  assert.match(indexTs, /startRowRename[\s\S]*?e\.isComposing \|\| e\.keyCode === 229/);
  assert.match(indexTs, /showCreateCard[\s\S]*?e\.isComposing \|\| e\.keyCode === 229/);
  assert.match(tagPicker, /!e\.isComposing && e\.keyCode !== 229/);

  // Project heading rename autofocuses input and heading delete asks for confirmation.
  assert.match(taskList, /headingEditInputEl\?\.focus\(\)/);
  assert.match(taskList, /confirmRemoveHeading[\s\S]*?siyuanConfirm\(/);
});

test('optimistic sidebar deletions publish immediately before slow persistence and commit cleanly across stores', async () => {
  const copy = <T>(value: T): T => value === undefined ? value : structuredClone(value);
  const binding = { schemaVersion: 1, notebookId: 'notebook', docId: 'center', tables: {} } as Binding;
  const files = new Map<string, any>([[SOURCE_FILE, { schemaVersion: 1, mode: 'database', binding }]]);
  let database: LegacySnapshot = {
    areas: [{ id: 'a1', name: 'Work', notes: '', order: 0, created: 1, updated: 1 }],
    projects: [{ id: 'p1', name: 'Launch', notes: '', areaId: 'a1', status: 'active', created: 1, updated: 1, order: 0, headings: [] }],
    tags: [
      { id: 't1', name: 'Parent', order: 0 },
      { id: 't2', name: 'Child', parentId: 't1', order: 1 },
    ],
    tasks: [{
      id: 'task1', title: 'Ship', notes: '', status: 'todo', priority: 'none',
      created: 1, updated: 1, projectId: 'p1', areaId: 'a1', tags: ['t1'], order: 0,
    }],
    archived: [],
    trash: [],
  };
  const pendingWrites: Array<() => void> = [];
  let slowMode = false;
  const host = {
    async loadData(name: string) { return copy(files.get(name)); },
    async saveData(name: string, data: any) { files.set(name, copy(data)); },
  };
  const coordinator = new StorageCoordinator(host as any, new SiYuanAVClient(async () => '3.8.9'), {
    verify: async () => {},
    mark: async () => {},
    repairLocation: async () => {},
    ensureViews: async () => {},
    repository: () => ({
      async load() { return copy(database); },
      async import() {},
      async preflightSnapshot() {},
      async saveSnapshot(value) {
        if (slowMode) await new Promise<void>(resolve => pendingWrites.push(resolve));
        database = copy(value);
      },
      async recoverPending(_base, desired) { database = copy(desired); },
    }),
  });
  await coordinator.start();
  const facade = coordinator.facade as any;
  const areas = new AreaStore(facade);
  const projects = new ProjectStore(facade);
  const tasks = new TaskStore(facade, id => projects.get(id)?.status);
  const tags = new TagStore(facade, id => tasks.removeTagFromAll(id));
  await Promise.all([areas.load(), projects.load(), tasks.load(), tags.load()]);

  const flushPending = async (targetPromise: Promise<unknown>) => {
    let settled = false;
    void targetPromise.finally(() => { settled = true; });
    for (let i = 0; i < 40 && !settled; i++) {
      while (pendingWrites.length) pendingWrites.shift()!();
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    await targetPromise;
  };

  slowMode = true;
  let tagEvents = 0;
  tags.on(() => tagEvents++);

  // 1. Delete parent tag: UI updates synchronously before slow DB writes finish, child promoted, task tag stripped.
  const tagDeletePromise = tags.delete('t1');
  assert.equal(tags.get('t1'), undefined);
  assert.equal(tags.get('t2')?.parentId, undefined);
  assert.deepEqual(tasks.get('task1')?.tags, []);
  assert.ok(tagEvents >= 1);

  await flushPending(tagDeletePromise);
  assert.equal(database.tags.length, 1);
  assert.equal(database.tags[0].id, 't2');
  assert.equal(database.tags[0].parentId, undefined);
  assert.deepEqual(database.tasks[0].tags, []);

  // 2. Delete project with tasks: both task detach and project removal apply synchronously before slow DB writes finish.
  const taskDetach = tasks.updateTasksBatch([{ id: 'task1', changes: { projectId: undefined, headingId: undefined } }]);
  const projDelete = projects.delete('p1');
  assert.equal(projects.get('p1'), undefined);
  assert.equal(tasks.get('task1')?.projectId, undefined);

  await flushPending(Promise.all([taskDetach, projDelete]));
  assert.equal(database.projects.length, 0);
  assert.equal(database.tasks[0].projectId, undefined);

  // 3. Delete area with direct task: both task detach and area removal apply synchronously and persist cleanly.
  const areaTaskDetach = tasks.updateTasksBatch([{ id: 'task1', changes: { areaId: undefined } }]);
  const areaDelete = areas.delete('a1');
  assert.equal(areas.get('a1'), undefined);
  assert.equal(tasks.get('task1')?.areaId, undefined);

  await flushPending(Promise.all([areaTaskDetach, areaDelete]));
  assert.equal(database.areas.length, 0);
  assert.equal(database.tasks[0].areaId, undefined);
});

test('TaskList moveTaskToView clears conflicting ownership fields and heading rename Escape discards draft', async () => {
  const taskList = readFileSync(new URL('../src/components/TaskList.svelte', import.meta.url), 'utf8');
  const start = taskList.indexOf('  async function moveTaskToView(');
  const end = taskList.indexOf('  // 跨组移动：');
  assert.ok(start > 0 && end > start);
  const updates: Array<{ id: string; changes: any }> = [];
  const context = execute(taskList.slice(start, end), {
    sortedTasks: [{ id: 't1', projectId: 'p1', areaId: 'a1', headingId: 'h1' }],
    store: { tasks: { async updateTask(id: string, changes: any) { updates.push({ id, changes }); } } },
    showMessage() {},
  });

  await context.moveTaskToView('t1', 'project', 'p2');
  await context.moveTaskToView('t1', 'area', 'a2');
  await context.moveTaskToView('t1', 'inbox');

  assert.deepEqual({ ...updates[0].changes }, { projectId: 'p2', areaId: undefined, headingId: undefined, someday: false });
  assert.deepEqual({ ...updates[1].changes }, { areaId: 'a2', projectId: undefined, headingId: undefined, someday: false });
  assert.deepEqual({ ...updates[2].changes }, { someday: false, startDate: undefined, projectId: undefined, areaId: undefined, headingId: undefined });

  // Heading rename Escape clears headingDraft and detaches outside listener before unmounting.
  assert.match(taskList, /if \(e\.key === "Escape"\) \{ clearHeadingOutsideListener\(\); headingDraft = ""; editingHeadingId = null; \}/);
});

test('TaskCard handleBlur does not prematurely submit or cancel while a portaled picker is open', () => {
  const taskCard = readFileSync(new URL('../src/components/TaskCard.svelte', import.meta.url), 'utf8');
  const start = taskCard.indexOf('  function handleBlur(');
  const end = taskCard.indexOf('</script>');
  assert.ok(start > 0 && end > start);

  let timerFn: (() => void) | null = null;
  let created = 0;
  let cancelled = 0;
  const context = execute(taskCard.slice(start, end), {
    mode: 'create',
    mobile: false,
    internalPress: false,
    composing: false,
    isCreating: false,
    pendingCreateGroup: null,
    blurTimer: undefined,
    clearTimeout() { timerFn = null; },
    createOnBlur: true,
    destroyed: false,
    showDatePicker: true,
    showDeadlinePicker: false,
    showRepeatPicker: false,
    showTagPicker: false,
    showProjectAreaPicker: false,
    title: 'Draft task',
    notes: '',
    checklist: [],
    cardEl: { contains: () => false, closest: () => null },
    document: { activeElement: { closest: () => null } },
    setTimeout(fn: () => void) { timerFn = fn; },
    handleCreate() { created++; },
    dispatch(name: string) { if (name === 'cancel') cancelled++; },
  });

  context.handleBlur({});
  timerFn?.();
  assert.equal(created, 0);
  assert.equal(cancelled, 0);

  // Even if picker flag already toggled, activeElement inside portaled .task-card__dropdown stays open.
  context.showDatePicker = false;
  context.document.activeElement = { closest: (sel: string) => sel === '.task-card__dropdown' ? {} : null };
  context.handleBlur({});
  timerFn?.();
  assert.equal(created, 0);
  assert.equal(cancelled, 0);

  // Clicking truly outside with no picker open commits non-empty draft.
  context.document.activeElement = { closest: () => null };
  context.handleBlur({});
  timerFn?.();
  assert.equal(created, 1);
  context.title = ' ';
  context.handleBlur({});
  timerFn?.();
  assert.equal(cancelled, 1);
  context.composing = true;
  context.handleBlur({});
  timerFn?.();
  assert.equal(cancelled, 1);
});

test('an unfocused creator ignores its opener and picker, then dismisses once on an outside click', () => {
  const card = readFileSync(new URL('../src/components/TaskCard.svelte', import.meta.url), 'utf8');
  const listeners = new Map<string, (event: any) => void>();
  const events: string[] = [];
  const context = execute(card.slice(card.indexOf('  let composing = false;'), card.indexOf('</script>')), {
    document: {
      addEventListener(key: string, fn: (event: any) => void) { listeners.set(key, fn); },
      removeEventListener(key: string) { listeners.delete(key); },
    },
    cardEl: { contains: () => false, closest: () => null },
    destroyed: false, isCreating: false, pendingCreateGroup: null,
    title: '', notes: '', checklist: [], clearTimeout,
    dispatch(name: string) { events.push(name); },
    handleCreate() { events.push('submit'); },
  });
  const destroy = context.watchCreateDismissal();
  const outside = { detail: 1, button: 0, isPrimary: true, target: { closest: () => null } };
  const picker = { ...outside, target: { closest: (s: string) => s === '.task-card__dropdown' } };
  listeners.get('click')!(outside);
  listeners.get('pointerdown')!(picker);
  listeners.get('pointerup')!(picker);
  listeners.get('click')!(picker);
  assert.deepEqual(events, []);
  listeners.get('pointerdown')!(outside);
  listeners.get('pointerup')!(outside);
  listeners.get('click')!(outside);
  assert.deepEqual(events, ['cancel']);
  destroy();
  assert.equal(listeners.size, 0);
});
