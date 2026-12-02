import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {
  snapshotTaskDraft, planTaskDraft, reconcileTaskDraft, acknowledgeTaskDraft,
  rememberTaskDraft, recalledTaskDraft, registerPendingTaskDraft, pendingTaskDraft, type TaskDraft,
} from '../src/utils/taskDraft.ts';

// Run the component's actual save/sync/collapse handlers. Only the store and DOM
// boundary are synthetic, so deferred persistence cannot touch real SiYuan data.
const card = readFileSync(new URL('../src/components/TaskCard.svelte', import.meta.url), 'utf8');
const draftHandlers = card.slice(card.indexOf('  let draftBaseline:'), card.indexOf('  function closeMobilePicker('));
const collapseHandler = card.slice(card.indexOf('  async function saveAndCollapse('), card.indexOf('  async function saveTitle('));
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function draftFixture() {
  let current = { id: 'one', ...snapshotTaskDraft({ title: 'original', notes: 'original notes' }) };
  const messages: string[] = [];
  const listeners = new Set<Function>();
  const writes: Array<{
    id: string; changes: Partial<TaskDraft>; previous: typeof current; saved: typeof current;
    resolve: (value: typeof current) => void; reject: (reason: Error) => void;
  }> = [];
  let context: vm.Context;
  const publish = (value: typeof current) => {
    current = value;
    context.task = value;
    context.syncTaskDraft(value);
  };
  const store = { tasks: {
    get: (id: string) => id === current.id ? current : undefined,
    updateTask(id: string, changes: Partial<TaskDraft>) {
      const previous = current, saved = { ...current, ...changes };
      publish(saved);
      return new Promise<typeof current>((resolve, reject) => {
        writes.push({ id, changes, previous, saved, resolve, reject });
      });
    },
  } };
  function mount() {
    context = vm.createContext({
      snapshotTaskDraft, planTaskDraft, reconcileTaskDraft, acknowledgeTaskDraft, rememberTaskDraft, recalledTaskDraft,
      registerPendingTaskDraft, pendingTaskDraft,
      task: current, store, mode: 'edit', expanded: true, notesExpanded: true,
      title: '', notes: '', startDate: undefined, deadline: undefined, repeatRule: undefined, someday: false,
      selectedTags: [], priority: 'none', projectId: undefined, areaId: undefined, headingId: undefined,
      swipeToolsOpen: false, showDatePicker: false, showDeadlinePicker: false, showRepeatPicker: false,
      showTagPicker: false, showProjectAreaPicker: false, isMovingOut: false,
      showMessage(message: string) { messages.push(message); }, syncChecklistDraft() {}, willChangeCauseMove: () => false,
      handleOutsideClick() {}, document: {
        addEventListener(_type: string, callback: Function) { listeners.add(callback); },
        removeEventListener(_type: string, callback: Function) { listeners.delete(callback); },
      },
    });
    const accessors = `
      function draftState() { return { draft: currentDraft(), baseline: snapshotTaskDraft(draftBaseline),
        inFlight: draftInFlight, revision: draftSaveRevision, conflicts: [...draftConflicts], expanded, notesExpanded }; }
      function editDraft(changes) { displayDraft({ ...currentDraft(), ...changes }); }
      function detachCard() { destroyed = true; rememberDraft(); }
    `;
    vm.runInContext(ts.transpileModule(draftHandlers + collapseHandler + accessors, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText, context);
    return context;
  }
  const initialContext = mount();
  return {
    context: initialContext, store, writes, messages, listeners,
    state: () => context.draftState(), edit: (changes: Partial<TaskDraft>) => context.editDraft(changes),
    refresh: (changes: Partial<TaskDraft>) => publish({ ...current, ...changes }),
    remount() { context.detachCard(); return mount(); },
    succeed(index = writes.length - 1) { writes[index].resolve(current); },
    fail(index = writes.length - 1) { const write = writes[index]; publish(write.previous); write.reject(new Error('offline')); },
  };
}

test('an optimistic store refresh keeps the draft baseline and recovery copy until acknowledgement', async () => {
  const f = draftFixture();
  f.edit({ title: 'submitted' });
  const saving = f.context.persistDraft(['title']);
  await flush();
  assert.equal(f.writes.length, 1);
  assert.equal(f.store.tasks.get('one')?.title, 'submitted', 'the store has already published its optimistic title');
  assert.equal(f.state().baseline.title, 'original');
  assert.equal(f.state().draft.title, 'submitted');
  assert.equal(f.state().inFlight.id, 'one');
  assert.equal(f.state().conflicts.length, 0);
  assert.equal(recalledTaskDraft(f.store, 'one')?.draft.title, 'submitted');
  assert.equal(recalledTaskDraft(f.store, 'one')?.baseline.title, 'original');
  f.succeed();
  assert.equal(await saving, true);
  assert.equal(f.state().baseline.title, 'submitted');
  assert.equal(f.state().inFlight, null);
  assert.equal(recalledTaskDraft(f.store, 'one'), undefined);
});

test('collapse is immediate during persistence and failure restores the open card and typed input', async () => {
  const f = draftFixture();
  f.edit({ title: 'unsaved title', notes: 'unsaved notes' });
  const saving = f.context.saveAndCollapse();
  assert.equal(f.state().expanded, false, 'collapse must not wait for the save queue or disk');
  assert.equal(f.state().notesExpanded, false);
  await flush();
  assert.equal(f.writes.length, 1);
  assert.equal(f.state().expanded, false);
  f.fail();
  await saving;
  assert.equal(f.store.tasks.get('one')?.title, 'original');
  assert.equal(f.state().expanded, true);
  assert.equal(f.state().draft.title, 'unsaved title');
  assert.equal(f.state().draft.notes, 'unsaved notes');
  assert.equal(f.state().baseline.title, 'original');
  assert.equal(f.state().inFlight, null);
  assert.equal(f.messages.length, 1);
  assert.equal(f.listeners.size, 1);
  assert.equal(recalledTaskDraft(f.store, 'one')?.draft.notes, 'unsaved notes');
});

test('queued blur and collapse never retry a failed edit implicitly, but a later explicit retry succeeds', async () => {
  const f = draftFixture();
  f.edit({ title: 'retry me' });
  const blur = f.context.persistDraft(['title']);
  const collapse = f.context.saveAndCollapse();
  await flush();
  assert.equal(f.writes.length, 1);
  f.fail();
  assert.equal(await blur, false);
  await collapse;
  await flush();
  assert.equal(f.writes.length, 1, 'the already queued collapse belongs to the failed save revision');
  assert.equal(f.state().revision, 1);
  assert.equal(f.state().expanded, true);
  assert.equal(f.state().draft.title, 'retry me');
  assert.equal(f.messages.length, 1);
  const retry = f.context.saveAndCollapse();
  assert.equal(f.state().expanded, false);
  await flush();
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.writes[1].changes, { title: 'retry me' });
  f.succeed();
  await retry;
  assert.equal(f.state().baseline.title, 'retry me');
  assert.equal(f.state().expanded, false);
  assert.equal(recalledTaskDraft(f.store, 'one'), undefined);
});

test('typing again during a save survives optimistic refresh and the earlier acknowledgement', async () => {
  const f = draftFixture();
  f.edit({ title: 'first edit' });
  const first = f.context.persistDraft(['title']);
  await flush();
  f.edit({ title: 'second edit', notes: 'local notes' });
  f.refresh({ deadline: 123 });
  assert.equal(f.state().baseline.title, 'original');
  assert.equal(f.state().draft.title, 'second edit');
  assert.equal(f.state().draft.notes, 'local notes');
  assert.equal(f.state().draft.deadline, 123);
  f.succeed();
  assert.equal(await first, true);
  assert.equal(f.state().baseline.title, 'first edit');
  assert.equal(f.state().draft.title, 'second edit');
  assert.equal(f.state().draft.notes, 'local notes');
  assert.equal(f.state().draft.deadline, 123);
  assert.equal(recalledTaskDraft(f.store, 'one')?.draft.title, 'second edit');
  const second = f.context.persistDraft();
  await flush();
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.writes[1].changes, { title: 'second edit', notes: 'local notes' });
  f.succeed();
  assert.equal(await second, true);
  assert.equal(f.state().baseline.title, 'second edit');
  assert.equal(f.state().baseline.notes, 'local notes');
  assert.equal(recalledTaskDraft(f.store, 'one'), undefined);
});

test('a replacement card shares the pending baseline and recovers the draft after the original save fails', async () => {
  const f = draftFixture();
  f.edit({ title: 'move and edit', startDate: 123 });
  const originalSave = f.context.saveAndCollapse();
  await flush();
  assert.equal(pendingTaskDraft(f.store, 'one')?.baseline.title, 'original');
  const replacement = f.remount();
  assert.equal(f.state().inFlight, null, 'the replacement has no local write; it must use the shared pending registration');
  assert.equal(f.state().baseline.title, 'original');
  assert.equal(f.state().baseline.startDate, undefined);
  assert.equal(f.state().draft.title, 'move and edit');
  assert.equal(f.state().draft.startDate, 123);
  assert.equal(recalledTaskDraft(f.store, 'one')?.baseline.title, 'original');
  f.fail();
  await originalSave;
  assert.equal(f.state().draft.title, 'move and edit');
  assert.equal(f.state().draft.startDate, 123);
  assert.equal(f.state().baseline.title, 'original');
  assert.equal(pendingTaskDraft(f.store, 'one'), undefined);
  assert.equal(recalledTaskDraft(f.store, 'one')?.draft.title, 'move and edit');
  const retry = replacement.persistDraft();
  await flush();
  assert.equal(f.writes.length, 2);
  assert.deepEqual(f.writes[1].changes, { title: 'move and edit', startDate: 123 });
  f.succeed();
  assert.equal(await retry, true);
  assert.equal(f.state().baseline.title, 'move and edit');
  assert.equal(pendingTaskDraft(f.store, 'one'), undefined);
  assert.equal(recalledTaskDraft(f.store, 'one'), undefined);
});
