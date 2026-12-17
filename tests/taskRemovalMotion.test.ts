import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { check_outros, clear_loops, create_out_transition, fix_position, group_outros, tick } from 'svelte/internal';
import { animateGroupCollapse, animateGroupExpand, cardCollapse, groupScrollShift, popScale, thingsFlip } from '../src/utils/motion.ts';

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
    thingsFlip: (_node: any, _bounds: any, options: any) => options, quartOut: (t: number) => t,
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

test('removal and completion fade on GPU without layout reflow and ignore post-write acks', async () => {
  const { tasks, context, duration, listeners } = fixture();
  for (const mobile of [false, true]) {
    context.mobile = mobile;
    assert.equal(duration(), mobile ? 0 : 220);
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
    assert.equal(duration(), mobile ? 0 : 220, 'a later move or completion uses crisp Things 3 220ms GPU FLIP');
  }
  tasks.set('moved', {});
  const r = row();
  const move = context.taskRowExit(r.node, 'moved');
  assert.equal(move.duration, 150);
  const midCss = move.css(0.5, 0.5);
  assert.match(midCss, /opacity: 0\.5/);
  assert.match(midCss, /translate3d\(/);
  assert.doesNotMatch(midCss, /height:/, 'completion/move exit must never thrash layout with height animation');
  assert.equal(r.measures(), 0, 'completion/move exit must not force synchronous offsetHeight reflow');
  assert.ok(r.classes.has('is-leaving'), 'exiting card releases pointer events immediately');
  for (const kind of ['change', 'delete', 'update', 'add', 'change']) listeners.get('tasks')!({ type: kind });
  assert.equal(context.refreshKey, 2, 'optimistic change/rollback refresh, while delete/update/add acks never interrupt in-flight motion');
  for (const kind of ['delete', 'update', 'add']) listeners.get('projects')!({ type: kind });
  assert.equal(context.refreshKey, 2, 'entity stores also suppress post-write delete/update/add acks');
  listeners.get('projects')!({ type: 'change' });
  assert.equal(context.refreshKey, 3, 'entity stores refresh on optimistic/external change');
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

test('shared motion helpers animate box geometry and respect disabled / reduced-motion guards', () => {
  const originalWindow = (globalThis as any).window;
  const originalGetComputedStyle = globalThis.getComputedStyle;
  let reduced = false;
  try {
    (globalThis as any).window = { matchMedia: () => ({ matches: reduced }) };
    globalThis.getComputedStyle = (() => ({
      opacity: '1',
      height: '64px',
      paddingTop: '8px',
      paddingBottom: '8px',
      marginTop: '4px',
      marginBottom: '4px',
      borderTopWidth: '1px',
      borderBottomWidth: '1px',
    })) as any;
    const node = { offsetHeight: 64 } as any;

    const collapse = cardCollapse(node, { duration: 190, slideY: -6 });
    assert.equal(collapse.duration, 190);
    const mid = collapse.css!(0.5, 0.5);
    assert.match(mid, /overflow: hidden/);
    assert.match(mid, /height: 32\.00px/);
    assert.match(mid, /translate3d\(0, -3\.00px, 0\)/);

    const pop = popScale(node, { duration: 160, y: 12, start: 0.96 });
    assert.equal(pop.duration, 160);
    assert.match(pop.css!(0.5, 0.5), /scale\(0\.9800\)/);

    const fl = thingsFlip(node, { from: { left: 0, top: 80 } as DOMRect, to: { left: 0, top: 40 } as DOMRect }, { duration: 220 });
    assert.equal(fl.duration, 220);
    assert.match(fl.css!(0.5, 0.5), /translate3d\(0\.00px, 20\.00px, 0\)/);
    assert.equal(thingsFlip(node, { from: { left: 0, top: 40 } as DOMRect, to: { left: 0, top: 40 } as DOMRect }, { duration: 220 }).duration, 0);

    // Explicit disabled guard
    assert.equal(cardCollapse(node, { duration: 190, disabled: true }).duration, 0);
    assert.equal(popScale(node, { duration: 160, disabled: true }).duration, 0);

    // OS prefers-reduced-motion guard
    reduced = true;
    assert.equal(cardCollapse(node, { duration: 190 }).duration, 0);
    assert.equal(popScale(node, { duration: 160 }).duration, 0);
    assert.equal(thingsFlip(node, { from: { left: 0, top: 80 } as DOMRect, to: { left: 0, top: 40 } as DOMRect }, { duration: 220 }).duration, 0);
  } finally {
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;
    if (originalGetComputedStyle) globalThis.getComputedStyle = originalGetComputedStyle;
    else Reflect.deleteProperty(globalThis, 'getComputedStyle');
  }
});

test('sidebar, card creation, and AI adoption wire coordinated motion and cascade guards', () => {
  const indexTs = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const indexScss = readFileSync(new URL('../src/index.scss', import.meta.url), 'utf8');
  const aiCore = readFileSync(new URL('../src/components/AIChatCore.svelte', import.meta.url), 'utf8');
  const aiCreator = readFileSync(new URL('../src/components/AICreator.svelte', import.meta.url), 'utf8');

  // Task creation bridges both manual and AI creation into TaskList land-in highlight.
  assert.match(card, /things-task-created/);
  assert.match(list, /things-task-created/);
  assert.match(list, /is-just-created/);
  assert.match(list, /transition:cardCollapse\|local/);
  assert.match(card, /transition:cardCollapse\|local/);

  // Sidebar enter/leave, popover exit, and count bump all wired cleanly with cascade guard.
  assert.match(indexTs, /animateNewSidebarRows/);
  assert.match(indexTs, /animateSidebarRowLeave/);
  assert.match(indexTs, /removePopoverWithMotion/);
  assert.match(indexTs, /setCountText/);
  assert.match(indexScss, /\.is-leaving[\s\S]*?animation:\s*none !important/);
  assert.match(indexScss, /@keyframes things-card-out/);

  // AI card adoption collapses exact measured height without grayscale and clears entry animation cascade.
  assert.match(aiCore, /itemEl\.style\.height = `\$\{itemEl\.offsetHeight\}px`/);
  assert.match(aiCore, /&\.is-closing\s*\{\s*animation:\s*none;/);
  assert.doesNotMatch(aiCore, /grayscale\(1\)/);
  assert.match(aiCreator, /transition:popScale/);
});

test('group accordion helpers animate on GPU with viewport clamping and skip full list/sidebar rebuilds', () => {
  const originalWindow = (globalThis as any).window;
  let reduced = false;
  try {
    (globalThis as any).window = { matchMedia: () => ({ matches: reduced }) };
    const calls: Array<{ tag: string; frames: any[]; options: any }> = [];
    const makeEl = (tag: string, rect: { top: number; height: number }) => ({
      getBoundingClientRect: () => {
        assert.equal(calls.length, 0, 'all group measurements must precede animation writes');
        return rect;
      },
      animate(frames: any[], options: any) {
        calls.push({ tag, frames, options });
        return { cancel() {}, onfinish: null } as unknown as Animation;
      },
    }) as unknown as HTMLElement;

    // Expanding a huge 2400px group inside a 600px viewport clamps reveal travel to visible slice + sibling lockstep.
    const expandBody = makeEl('expand-body', { top: 100, height: 2400 });
    const expandSibling = makeEl('expand-sibling', { top: 2500, height: 80 });
    const expandAnims = animateGroupExpand(expandBody, [{ el: expandSibling, fromTop: 100 }], {
      viewportTop: 0,
      viewportBottom: 600,
    });
    assert.equal(expandAnims.length, 2);
    assert.equal(calls[0].options.duration, 300);
    assert.equal(calls[0].options.fill, 'both');
    assert.deepEqual(calls[1].options, calls[0].options);
    assert.equal(calls[0].frames[0].clipPath, 'inset(0px 0px 2400px 0px)');
    assert.equal(calls[0].frames[2].clipPath, 'inset(0px 0px 1828px 0px)');
    assert.equal(calls[1].frames[0].transform, 'translate3d(0, -2400.00px, 0)');
    assert.equal(calls[1].frames[1].transform, 'translate3d(0, -1828.00px, 0)');
    for (const call of calls) {
      for (const frame of call.frames) assert.equal(frame.height, undefined, 'accordion motion must never animate layout height');
    }

    // Collapsing uses out-of-flow visibleHeight clip + upward sibling glide.
    calls.length = 0;
    const collapseBody = makeEl('collapse-body', { top: 100, height: 572 });
    const collapseSibling = makeEl('collapse-sibling', { top: 100, height: 80 });
    const collapseAnims = animateGroupCollapse(collapseBody, 572, [{ el: collapseSibling, fromTop: 2500 }]);
    assert.equal(collapseAnims.length, 2);
    assert.equal(calls[0].options.duration, 265);
    assert.equal(calls[0].options.easing, 'cubic-bezier(0.24, 0.46, 0.24, 1)');
    assert.deepEqual(calls[1].options, calls[0].options);
    assert.equal(calls[0].frames[2].clipPath, 'inset(0px 0px 572px 0px)');
    assert.equal(calls[1].frames[0].transform, 'translate3d(0, 572.00px, 0)');
    assert.equal(calls[1].frames[1].transform, 'translate3d(0, 0, 0)');

    // At the bottom, the scroll correction and the outgoing rows together
    // account for exactly the visible travel, even for a very long group.
    calls.length = 0;
    const shift = groupScrollShift(5743, 6796, 653, 826);
    assert.equal(shift, 426);
    assert.equal(groupScrollShift(100, 2400, 600, 826), 0);
    assert.equal(groupScrollShift(100, 900, 600, 826), 100);
    const heading = makeEl('heading', { top: 546, height: 24 });
    animateGroupCollapse(collapseBody, 572, [{ el: collapseSibling, fromTop: 2500 }], {
      leading: [heading], scrollShift: shift,
    });
    assert.equal(calls[1].frames[0].transform, 'translate3d(0, 146.00px, 0)');
    assert.equal(calls[2].frames[0].transform, 'translate3d(0, -426.00px, 0)');
    assert.deepEqual(calls[2].options, calls[0].options);
    calls.length = 0;
    animateGroupCollapse(collapseBody, 44, []);
    assert.ok(calls[0].options.duration < 210);

    // Reduced motion disables both expand and collapse animations.
    reduced = true;
    assert.equal(animateGroupExpand(expandBody, [{ el: expandSibling, fromTop: 100 }], { viewportBottom: 600 }).length, 0);
    assert.equal(animateGroupCollapse(collapseBody, 572, [{ el: collapseSibling, fromTop: 2500 }]).length, 0);
  } finally {
    if (originalWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = originalWindow;
  }

  // Structural guards: GPU group body, lazy TaskCard markdown, conditional dropdown listener, filter bar width guard, sidebar sig cache.
  const indexTs = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(list, /class="task-list__group-body"\s+transition:cardCollapse/);
  assert.match(list, /class:is-collapsing=\{groupMotion\?\.group === group && groupMotion\.collapsing\}/);
  assert.match(list, /!groupCollapsed \|\| groupMotion\?\.group === group/);
  assert.match(list, /for \(const animation of active\.animations\) animation\.reverse\(\)/);
  assert.match(list, /primary\.finished\.then\(finish, finish\)/);
  assert.match(list, /pendingCollapseSaves > 0 && nextSig === lastEntityVisualSig/);
  assert.match(list, /Math\.abs\(width - lastWidth\) < 1/);
  assert.match(card, /\$: renderedNotes = expanded && mode === 'edit' && !editingNotes && notes\.trim\(\) \? renderMarkdown\(notes\) : ""/);
  assert.match(card, /hasAnyOpenDropdown && !dropdownListenerAttached/);
  assert.match(indexTs, /container\.dataset\.renderSig === sig/);
});

test('folds reuse mounted rows and deferred rows keep their drag positions until visible', () => {
  assert.match(list, /groupMotion\?\.group === group \|\| retainedGroups\.has\(group\)/);
  assert.match(list, /if \(editing\) retained\.delete\(group\)/);
  assert.match(list, /localCollapsedOverrides = \{\};\s+retainedGroups = new Set\(\)/);
  assert.match(list, /inert=\{groupCollapsed\}/);
  assert.match(list, /group-body:not\(\.is-folded\) .task-list__item-wrapper/);
  const source = readFileSync(new URL('../src/components/TaskMount.svelte', import.meta.url), 'utf8');
  const events: string[] = [];
  let reveal: () => void;
  const script = source.split('<script lang="ts">')[1].split('</script>')[0].replace(/export let .*?;/g, '');
  const context = execute(script, {
    defer: true, IntersectionObserver: class {}, id: 'row',
    registerItem: (id: string) => events.push('register ' + id),
    unregisterItem: (id: string) => events.push('unregister ' + id),
    observe: (_node: unknown, show: () => void) => { reveal = show; return () => events.push('stop'); },
  });
  const handle = context.placeholder({});
  assert.equal(vm.runInContext('mounted', context), false);
  reveal!();
  assert.equal(vm.runInContext('mounted', context), true);
  handle.destroy();
  assert.deepEqual(events, ['register row', 'stop', 'unregister row']);
});

test('sidebar has a single settings button and changelog is rendered inside settings on demand', () => {
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const footer = source.split('<div class="things-nav__footer">')[1].split('</div>')[0];
  assert.equal(footer.match(/<button/g)?.length, 1);
  assert.match(footer, /data-footer-action="settings"/);
  assert.doesNotMatch(source, /openChangelogDialog|data-footer-action="changelog"/);
  assert.match(source, /key: 'changelog', title: '更新日志', panel: changelogSection/);
  assert.match(source, /key === 'changelog' && !changelogSection\.hasChildNodes\(\)[\s\S]*?renderMarkdown\(__PLUGIN_CHANGELOG__\)/);
});
