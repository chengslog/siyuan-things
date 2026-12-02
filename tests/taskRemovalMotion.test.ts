import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { check_outros, clear_loops, create_out_transition, fix_position, group_outros, tick } from 'svelte/internal';

const list = readFileSync(new URL('../src/components/TaskList.svelte', import.meta.url), 'utf8');
const card = readFileSync(new URL('../src/components/TaskCard.svelte', import.meta.url), 'utf8');

function execute(source: string, globals: Record<string, any>) {
  const context = vm.createContext(globals);
  vm.runInContext(ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText, context);
  return context;
}

function fixture() {
  const tasks = new Map<string, object>();
  const media = { matches: false };
  const listeners = new Map<string, Function>();
  const observe = (name: string) => ({ on(listener: Function) {
    listeners.set(name, listener);
    return () => listeners.delete(name);
  } });
  const source = list.slice(list.indexOf('  const reducedMotion'), list.indexOf('  $: if (view === "search"'));
  const context = execute(source, {
    window: { matchMedia: () => media }, tick, mobile: false, suppressOutro: false, refreshKey: 0,
    flip: (_node: any, _bounds: any, options: any) => options, cubicOut: (t: number) => t,
    store: { tasks: { ...observe('tasks'), get: (id: string) => tasks.get(id) },
      projects: observe('projects'), areas: observe('areas'), tags: observe('tags') },
    onMount: (init: Function) => init(),
  });
  return { tasks, media, listeners, context, duration: (immediate = false) => context.animateTaskSlot({}, {}, immediate).duration };
}

function row() {
  const classes = new Set<string>();
  const style: Record<string, any> = { removeProperty(key: string) { delete this[key]; } };
  const slot = {
    style,
    classList: { add: (name: string) => classes.add(name), remove: (name: string) => classes.delete(name) },
    getBoundingClientRect: () => ({ top: style.position === 'absolute' ? 0 : 72, left: 10 }),
  };
  let measures = 0;
  const node = { parentElement: slot, get offsetHeight() { measures++; return 80; }, inert: false, dispatchEvent() {} };
  return { node, slot, classes, style, measures: () => measures };
}

test('removal fades without measuring the card and survivors move once per render on desktop and mobile', async () => {
  const { tasks, context, duration, listeners } = fixture();
  for (const mobile of [false, true]) {
    context.mobile = mobile;
    assert.equal(duration(), mobile ? 0 : 360);
    for (const id of ['a', 'b']) {
      const r = row();
      const exit = context.taskRowExit(r.node, id);
      assert.equal(exit.duration, 90);
      assert.equal(exit.css(0.5).trim(), 'opacity: 0.5');
      assert.equal(r.measures(), 0);
      assert.ok(r.classes.has('is-leaving'));
      assert.equal(duration(), 160);
      assert.equal(duration(true), 0, 'a navigation/drag suppression overrides removal motion');
    }
    await tick();
    assert.equal(duration(), mobile ? 0 : 360, 'a later move or completion retains its normal animation');
  }
  tasks.set('moved', {});
  const r = row();
  const move = context.taskRowExit(r.node, 'moved');
  assert.equal(move.duration, 300);
  assert.match(move.css(0.5), /height: 40px/);
  assert.equal(r.measures(), 1);
  assert.equal(r.classes.size, 0);
  for (const kind of ['change', 'delete', 'change']) listeners.get('tasks')!({ type: kind });
  assert.equal(context.refreshKey, 2, 'the optimistic change and rollback refresh, the delete acknowledgement does not');
  listeners.get('projects')!({ type: 'delete' });
  assert.equal(context.refreshKey, 3, 'other stores keep their normal subscriptions');
});

test('reduced motion takes precedence over deletion, completion, movement and mobile settings', async () => {
  const { tasks, media, context, duration } = fixture();
  media.matches = true;
  for (const mobile of [false, true]) {
    context.mobile = mobile;
    for (const present of [false, true]) {
      if (present) tasks.set('target', {}); else tasks.delete('target');
      const r = row();
      assert.equal(context.taskRowExit(r.node, 'target').duration, 0);
      assert.equal(duration(), 0);
      assert.equal(r.measures(), 0);
    }
    await tick();
    assert.equal(duration(), 0);
  }
});

test('Svelte cancellation during a rollback restores the same keyed slot and releases its hit area', async () => {
  const { tasks, context } = fixture();
  const r = row();
  const originalStyle = globalThis.getComputedStyle;
  try {
    globalThis.getComputedStyle = (() => ({ position: 'static', width: '200px', height: '80px', transform: 'none' })) as any;
    fix_position(r.slot as any);
    assert.equal(r.style.position, 'absolute');
    assert.match(r.style.transform, /translate/);
    group_outros();
    const exit = create_out_transition(r.node, (node: any) => {
      // Leave stylesheet generation to the browser, but run Svelte's real inert and cancellation lifecycle.
      const { css, ...config } = context.taskRowExit(node, 'recovered');
      return config;
    }, undefined);
    check_outros();
    assert.ok(r.node.inert && r.classes.has('is-leaving'));
    assert.match(list, /&__animated-slot:global\(\.is-leaving\)\s*\{\s*pointer-events:\s*none/);
    tasks.set('recovered', {});
    exit.end(1);
    await tick();
    assert.equal(r.node.inert, false);
    assert.equal(r.classes.size, 0);
    for (const key of ['position', 'width', 'height', 'transform']) assert.equal(r.style[key], undefined);
  } finally {
    if (originalStyle) globalThis.getComputedStyle = originalStyle;
    else Reflect.deleteProperty(globalThis, 'getComputedStyle');
    clear_loops();
  }
});

test('the mobile portal leaves with its task and can reopen after a failed deletion', async () => {
  const guard = card.match(/\{#if ([^\n]+)\}\s*<div\s+class="task-card__mobile-more-shell"/)![1];
  const handler = card.slice(card.indexOf('  let isDeleting = false;'), card.indexOf('  async function addSubTask('));
  let visible = true, fail!: (error: Error) => void;
  const task = { id: 'example' };
  const context = execute(handler + '\nfunction toolbarVisible(){return Boolean(' + guard + ');}', {
    task, mobile: true, expanded: false, swipeToolsOpen: true, pendingCreateGroup: null, showMessage() {},
    store: { tasks: { get: () => visible ? task : undefined,
      delete: () => new Promise((_resolve, reject) => { fail = reject; }) } },
  });
  assert.ok(context.toolbarVisible());
  const pending = context.handleDelete({ stopPropagation() {} });
  assert.equal(context.toolbarVisible(), false, 'the fixed portal disappears immediately on tap');
  visible = false;
  fail(new Error('offline'));
  await pending;
  assert.equal(context.toolbarVisible(), false, 'a no-longer-visible task cannot leave an orphaned toolbar');
  visible = true;
  assert.ok(context.toolbarVisible(), 'the restored task becomes interactive again');
});
