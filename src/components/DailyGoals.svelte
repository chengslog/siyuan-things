<script lang="ts">
  import { Icon } from "@/icons";
  import Disclosure from "@/icons/Disclosure.svelte";
  import type {StoreManager} from '@/stores';
  import { activeGoals, skipReason } from '@/utils/goalSchedule';
  import { projectProgress } from '@/utils/projectGoals';
  import StageSchedule from './StageSchedule.svelte';
  import {createEventDispatcher, tick} from 'svelte';
  export let store:StoreManager;
  export let raised:boolean;
  export let version:number;
  export let day:number;
  const dispatch = createEventDispatcher();
  const key = 'things.daily.goal.viewed.' + ((window as any).siyuan?.config?.system?.workspaceDir || store.storage.docId || 'local');
  let selected = '', cursor = 0, opened = false;
  let dock: HTMLDivElement, trigger: HTMLButtonElement, panel: HTMLElement;
  let viewed: string | null = null;
  try { viewed = localStorage.getItem(key); } catch { /* session only */ }
  $: unread = viewed !== String(day);
  $: projects = (version,activeGoals(store.projects.getAll(),tasks));
  $: project = projects.find(p => p.id === selected) || projects[0];
  $: state = project && projectProgress(project,tasks);
  $: stage = state?.stages.find(s => s.id===state.currentStageId) ||
    (state?.ungrouped.some(t=>t.status==='todo') ? {id:'none',name:'未分组'} : undefined);
  $: tasks = (version,store.tasks.getAll());
  $: if (!project) opened = false;

  function close(restore = true) {
    opened = false;
    if (restore) trigger?.focus({preventScroll:true});
  }
  async function toggle() {
    if (opened) return close();
    opened = true;
    viewed = String(day);
    try { localStorage.setItem(key,viewed); } catch { /* session only */ }
    await tick();
    if (opened) panel?.focus({preventScroll:true});
  }
  function outside(e: Event) {
    if (opened && !dock.contains(e.target as Node)) close(false);
  }
  function escape(e: KeyboardEvent) {
    if (opened && e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }
</script>
<svelte:window on:pointerdown|capture={outside} on:focusin={outside}
  on:storage={e => { if (e.key === key) viewed = e.newValue; }} />
{#if project}
<div class="daily-dock" class:raised bind:this={dock} on:keydown={escape} role="group" aria-label="今日目标">
  <button class="capsule" bind:this={trigger} aria-expanded={opened}
    title={opened ? '收起今日目标' : '查看今日目标' + (unread ? '（今日未查看）' : '')} on:click={toggle}>
    <svg class="flag" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
      <path d="M4 22V5c6-6 10 4 17-1v12c-7 5-11-5-17 1"/>
    </svg>
    今日目标 · {projects.length}
    {#if unread}<i aria-label="今日未查看"></i>{/if}
    <Disclosure expanded={opened} />
  </button>
  <section class="daily" aria-label="今日目标详情" hidden={!opened} tabindex="-1" bind:this={panel}>
  <div class="bar">
    <strong>今日目标</strong>
    {#if projects.length > 1}
      <select aria-label="切换项目" value={project.id} on:change={e => {selected=e.currentTarget.value;cursor=0;}}>
        {#each projects as p}<option value={p.id}>{p.name}</option>{/each}
      </select>
    {:else}<b>{project.name}</b>{/if}
    <button class="push close" aria-label="收起今日目标" title="收起今日目标 (Esc)" on:click={() => close()}><Icon name="iconThingsX" size={16} /></button>
  </div>
    <button class="jump" on:click={() => { close(false); dispatch('jump',project.id); }}>{stage?.name || '查看项目目标'} ↗</button>
    {#if stage}
      {#key project.id+stage.id}
        <StageSchedule {store} {project} stageId={stage.id} {tasks} {day} let:rows let:show let:busy>
          {@const open = rows.filter(t => t.status==='todo').sort((a,b)=>Number(!!skipReason(a,day))-Number(!!skipReason(b,day)))}
          {@const next = open[cursor % open.length]}
          {#if next}
            <div class="next">{next.title}</div>
            <div class="bar">
              {#if open.length>1}<button on:click={()=>cursor++}>换一条</button>{/if}
              <button class="push add" disabled={busy || skipReason(next,day)==='已在今天'} on:click={() => show(next)}>
                {skipReason(next,day)==='已在今天'?'已在今天':'加入今天'}
              </button>
            </div>
          {/if}
        </StageSchedule>
      {/key}
    {:else}<small>暂无待办</small>{/if}
  </section>
</div>
{/if}
<style>
  .daily-dock {
    position:absolute; inset:12px 12px calc(30px + env(safe-area-inset-bottom, 0px));
    z-index:21; pointer-events:none; display:flex; flex-direction:column-reverse;
    align-items:center; gap:10px; color:var(--b3-theme-on-background);
  }
  .raised {bottom:calc(88px + env(safe-area-inset-bottom, 0px))}
  .daily,.capsule {
    pointer-events:auto; background:var(--things-surface); border:1px solid var(--things-border);
    box-sizing:border-box; box-shadow:0 4px 16px #1223431a,0 1px 4px #1223430d;
  }
  .capsule {
    display:flex; align-items:center; gap:8px; padding:0 14px; height:40px; flex:none;
    border-radius:999px; font-size:14px; font-weight:500; color:inherit; white-space:nowrap;
  }
  .capsule:hover {text-decoration:none;border-color:var(--things-accent)}
  .flag,i {color:#2684ff}
  i {width:6px;height:6px;border-radius:50%;background:currentColor}
  .daily {
    width:min(100%,400px); min-height:0; overflow:auto; overscroll-behavior:contain;
    padding:12px 16px; border-radius:16px; font-size:13px; line-height:1.65;
    overflow-wrap:anywhere; box-shadow:0 8px 32px #10204224,0 2px 6px #12234312;
  }
  .daily[hidden] {display:none}
  .daily:focus {outline:none}
  .close {font-size:20px;line-height:1;width:30px;height:30px;text-align:center}
  .bar b {flex:1;min-width:0}
  .daily-dock :global(:is(button,select,input):focus-visible) {outline:2px solid var(--things-accent);outline-offset:1px}
  .bar {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .bar span {flex:1;min-width:80px}
  strong,button,select {color:var(--things-accent-text)}
  button,select {border:0;background:transparent;cursor:pointer;font:inherit;padding:4px 0;text-align:left;max-width:100%}
  select {max-width:55%;background:var(--things-surface);border-radius:6px}
  button:hover {text-decoration:underline}
  small,button:disabled {font-size:12px;color:var(--b3-theme-on-surface)}
  .jump {color:var(--b3-theme-on-surface)}
  .next {font-size:17px;font-weight:600;margin:4px 0 8px}
  .add {background:var(--things-accent);color:white;border-radius:8px;padding:6px 14px}
  .add:disabled {background:transparent}
  .push {margin-left:auto;white-space:nowrap}
</style>
