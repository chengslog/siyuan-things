<script lang="ts">
  import Disclosure from "@/icons/Disclosure.svelte";
  import { onMount } from 'svelte';
  import type {StoreManager} from '@/stores';
  import {reviewGroups,reviewedGroups,type PlanDraft,type Choice,type Proposal} from '@/utils/planReview';
  import {formatLocalDate,formatDateForAgent} from '@/kernel/dateParse';
  import {dayStart} from '@/utils/goalSchedule';
  export let store:StoreManager;
  const base = '/plugin/private/siyuan-things/api/v1/';
  let drafts:PlanDraft[] = [];
  let id='', groupId='', message='', error='', editing='', busy=false, open=false, paused=false;
  let selected:string[] = [], skipped:string[] = [];
  let edits:Record<string,Choice> = {};
  let remaining=false;
  let bulk='';
  $: draft = drafts.find(d => d.id===id);
  $: groups = draft ? reviewGroups(draft) : [];
  $: group = groups.find(g => g.id===groupId);
  $: stage = draft?.goal && group && draft.goal.stages[group.index];
  $: pending = group ? (!draft.goal && remaining ? draft.items : group.items)
    .filter(i => !draft.savedIds.includes(i.task.id)) : [];
  $: chosen = pending.filter(i => selected.includes(i.task.id) && !skipped.includes(i.task.id));
  $: left = drafts.filter(d => d.status==='pending');
  async function request(path:string) {
    const r = await fetch(base+path,{cache:'no-store'});
    if (!r.ok) throw Error('草稿接口不可用，请更新 Things 前端和内核并重启思源');
    return r.json();
  }
  async function refresh() {
    if (busy || open) return;
    try {
      const data = await request('drafts');
      if (!Array.isArray(data.drafts)) throw Error('请更新 Things 草稿接口');
      drafts=data.drafts;
    } catch(e) { console.warn('[Things] 草稿检查失败',e); }
  }
  onMount(() => {
    void refresh();
    window.addEventListener('things-drafts',refresh);
    window.addEventListener('focus',refresh);
    return () => {window.removeEventListener('things-drafts',refresh);window.removeEventListener('focus',refresh);};
  });
  function key(d:PlanDraft,g:string) { return 'things.review.'+d.version+'.'+(d.goal ? g : 'queue'); }
  function remember() {
    if (draft && group) localStorage.setItem(key(draft,group.id),JSON.stringify({edits,skipped,selected,paused}));
  }
  function choose(d:PlanDraft,g?:string) {
    if (busy) return;
    remember();
    remaining=false;
    id=d.id;
    const list=reviewGroups(d);
    groupId=g || (list.find(x=>x.items.some(i=>!d.savedIds.includes(i.task.id))) || list[0]).id;
    const state=JSON.parse(localStorage.getItem(key(d,groupId)) || '{}');
    edits=state.edits || {};
    selected=state.selected || [];
    skipped=state.skipped || [];
    paused=!!state.paused;
    editing=bulk=error=message='';
    open=true;
  }
  function choice(i:Proposal, changes:Record<string,Choice>) {
    return changes[i.task.id] || {id:i.task.id,title:i.task.title,date:i.task.startDate,someday:i.task.someday};
  }
  function change(i:Proposal,fields:Partial<Choice>) {
    edits={...edits,[i.task.id]:{...choice(i,edits),...fields}};
    remember();
  }
  function schedule(items:Proposal[],v:string) {
    for (const i of items) {
      const old=choice(i,edits).date;
      const date=v==='today'?dayStart():v==='tomorrow'?new Date(dayStart()).setDate(new Date().getDate()+1):
        v==='none'||v==='someday'?undefined:new Date(v+'T00:00:00').getTime();
      if (date!==undefined && old) {
        const t=new Date(old);
        change(i,{date:new Date(date).setHours(t.getHours(),t.getMinutes()),someday:false});
      } else change(i,{date,someday:v==='someday'});
    }
  }
  function skip(i:Proposal) {
    const k=i.task.id;
    selected=selected.filter(x=>x!==k);
    skipped=skipped.includes(k)?skipped.filter(x=>x!==k):[...skipped,k];
    remember();
  }
  async function submit(e:MouseEvent) {
    if (!e.isTrusted || busy || paused || !group || !draft) return;
    const shown=draft, scope=group.id;
    const choices=(stage?chosen:pending.filter(i=>!skipped.includes(i.task.id))).map(i=>({...choice(i,edits)}));
    if (!choices.length) return;
    busy=true;
    error=message='';
    let count=0;
    try {
      const fresh=(await request('drafts?id='+encodeURIComponent(id))).drafts[0];
      if (!fresh) throw Error('找不到草稿，请重新预览');
      if (store.hasPendingWrites) throw Error('请等待当前编辑保存后重试');
      await store.loadAll();
      const owner=()=>shown.projectId?store.projects.get(shown.projectId):undefined;
      // A remaining-items confirmation is available solely to non-staged queues.
      const validate=()=>!shown.goal && remaining
        ? choices.flatMap(c=>reviewedGroups(shown,fresh,owner(),c.id,[c],Date.now()))
        : reviewedGroups(shown,fresh,owner(),scope,choices,Date.now());
      const rows=validate();
      for (const row of rows) {
        const t=row[0];
        validate();
        if (store.tasks.get(t.id)) throw Error('待办已变化，请刷新核对');
        await store.tasks.createTaskGroup(row);
        const {task:actual}=await request('tasks/'+encodeURIComponent(t.id));
        if (actual.id!==t.id || actual.title!==t.title || actual.status!=='todo' ||
          actual.projectId!==t.projectId || actual.goalStageId!==t.goalStageId ||
          actual.headingId!==t.headingId || actual.startDate!==t.startDate ||
          actual.deadline!==t.deadline || !!actual.someday!==!!t.someday ||
          row.slice(1).some(c=>!actual.checklist?.some(x=>x.id===c.id)))
          throw Error('回读不一致，已暂停，请核对');
        count++;
      }
      message='已回读 '+count+' 条'+(stage?'，未选待办保留在草稿中':'');
    } catch(e) {error='已核实 '+count+' 条。'+(e as Error).message;}
    finally {
      selected=[];
      remaining=false;
      remember();
      try {
        const current=(await request('drafts?id='+encodeURIComponent(id))).drafts[0];
        if (current) drafts=drafts.map(d=>d.id===id?current:d);
      } catch { error+=' 请重新打开核对已存任务。'; }
      busy=false;
    }
  }
</script>
{#if left.length || open}
<section class="review">
  <button class="toggle" aria-expanded={open} disabled={busy} on:click={() => { if(open) {remember();open=false;void refresh();} else choose(left[0]); }}>
    <Disclosure expanded={open} /> 待确认计划 · {left.length} {open?'收起':'展开'}
  </button>
  {#if open && draft && group}
  <fieldset disabled={busy}>
    <div class="line">
      {#if drafts.length>1}
        <select aria-label="选择计划" value={id} on:change={e=>choose(drafts.find(d=>d.id===e.currentTarget.value))}>
          {#each drafts as d}<option value={d.id}>{d.projectName || '待办'} · {d.items[0].task.title} · {d.id.slice(0,6)}</option>{/each}
        </select>
      {/if}
      <strong>{draft.projectName || '待办'} {draft.goal?.title?' · '+draft.goal.title:''}</strong>
      <button class="push" on:click={()=>{paused=!paused;remember()}}>{paused?'恢复':'暂存'}</button>
    </div>
    <div class="line">
      {#if !draft.goal && draft.items.length>1}
        <button on:click={()=>remaining=!remaining}>{remaining?'返回单条':'预览剩余全部'}</button>
      {/if}
      {#if !remaining}<select aria-label="切换阶段或待办"  value={groupId} on:change={e=>choose(draft,e.currentTarget.value)}>
        {#each groups as g}
          <option value={g.id}>{draft.goal?'阶段 ':'待办 '}{g.index+1} / {draft.goal?.stages.length || groups.length}　{draft.goal?.stages[g.index]?.name || g.items[0].task.title}</option>
        {/each}
      </select>{/if}
    </div>
    {#if paused}<small>已暂存，恢复后继续核对</small>
    {:else}
      {#if stage}
        <div class="line">
          <b>已选 {chosen.length} / {pending.length}</b>
          <button on:click={()=>{selected=pending.filter(i=>!skipped.includes(i.task.id)).map(i=>i.task.id);remember()}}>全选本阶段</button>
          <button on:click={()=>{selected=[];remember()}}>清空</button>
        </div>
      {:else if remaining}<p>仅添加下列未跳过的零散待办，已保存项已排除。</p>
      {:else}<p>这一步你准备什么时候做？选择后只保存这一项。</p>{/if}
      {#each pending as item (item.task.id)}
        {@const t=item.task}
        {@const c=choice(item,edits)}
        {@const ignored=skipped.includes(t.id)}
        <div class="entry" class:ignored>
          <label>
            {#if stage}<input type="checkbox" disabled={ignored} checked={selected.includes(t.id)}
              on:change={e=>{selected=e.currentTarget.checked?[...selected,t.id]:selected.filter(k=>k!==t.id);remember()}}/>{/if}
            {c.title}
          </label>
          {#if item.suggestion}<small>建议 {formatDateForAgent(item.suggestion)}</small>{/if}
          {#if t.deadline}<small>截止 {formatDateForAgent(t.deadline)}</small>{/if}
          {#if item.children.length}<small>子任务 {item.children.length}</small>{/if}
          <small>{c.someday?'某天':formatDateForAgent(c.date)||'暂不排期'}</small>
          {#if !ignored}<button on:click={()=>editing=editing===t.id?'':t.id}>{editing===t.id?'返回':'修改'}</button>{/if}
          <button on:click={()=>skip(item)}>{ignored?'恢复':'跳过'}</button>
        </div>
        {#if editing===t.id && !ignored}
          <div class="line">
            <input aria-label="修改待办" value={c.title} on:input={e=>change(item,{title:e.currentTarget.value})}/>
            <input aria-label="单项排期" type="date" value={c.date?formatLocalDate(c.date):''} on:change={e=>schedule([item],e.currentTarget.value||'none')}/>
            <button on:click={()=>schedule([item],'none')}>取消排期</button>
            <button on:click={()=>schedule([item],'someday')}>某天</button>
          </div>
          {#if t.notes}<p>{t.notes}</p>{/if}
          {#each item.children as child}<small> · {child.title}</small>{/each}
        {/if}
      {:else}<p>已全部保存</p>{/each}
      {@const target=stage?chosen:pending.filter(i=>!skipped.includes(i.task.id))}
      <div class="line footer">
        <span>{stage?'所选排期':'排期'}</span>
        <button disabled={!target.length} on:click={()=>schedule(target,'today')}>今天</button>
        <button disabled={!target.length} on:click={()=>schedule(target,'tomorrow')}>明天</button>
        <button disabled={!target.length} on:click={()=>schedule(target,'someday')}>某天</button>
        <button disabled={!target.length} on:click={()=>schedule(target,'none')}>暂不排期</button>
        <label>另选日期 <input type="date" disabled={!target.length} bind:value={bulk} on:change={e=>{if(e.currentTarget.value)schedule(target,e.currentTarget.value)}}/></label>
        <button class="primary push" disabled={!target.length} on:click={submit}>{busy?'正在核对…':stage?'确认添加所选 '+chosen.length+' 条':remaining?'剩余全部确认 · '+target.length+' 条':'确认添加这一项'}</button>
      </div>
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
    {#if message}<p role="status">{message}</p>{/if}
  </fieldset>
  {/if}
</section>
{/if}
<style>
  .review {font-size:13px;color:var(--b3-theme-on-background);border:1px solid var(--things-border);border-radius:12px;padding:10px 14px;margin-bottom:12px;line-height:1.6;overflow-wrap:anywhere}
  fieldset {padding:0;margin:0;min-width:0;border:0}
  .line,.entry,label {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .entry {border-top:1px solid var(--things-border);padding:7px 0}
  .entry label {flex:1;min-width:115px;flex-wrap:nowrap;cursor:pointer}
  .line {margin:7px 0}
  small,p,.ignored {color:var(--b3-theme-on-surface);font-size:12px}
  input,select,button {max-width:100%;box-sizing:border-box;font:inherit;color:inherit;background:var(--things-surface);padding:4px;border:1px solid var(--things-border);border-radius:5px}
  input[type=checkbox] {width:16px;height:16px;flex:none;accent-color:var(--things-accent)}
  button {background:none;color:var(--things-accent-text);border:none;cursor:pointer}
  button:hover {background:var(--things-surface-hover)}
  button:disabled {opacity:.5;cursor:default}
  .toggle {display:inline-flex;align-items:center;gap:5px;font-weight:600}
  .push {margin-left:auto}
  .primary {color:white;background:var(--things-accent);padding:7px 12px}
  .primary:hover {background:#2156bd}
  [role=alert] {color:var(--things-danger)}
</style>
