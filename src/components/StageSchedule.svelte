<script lang="ts">
  import { Icon } from "@/icons";
  import { tick } from "svelte";
  import type { Task, Project } from '@/types';
  import type { StoreManager } from '@/stores';
  import { dayStart, scopeTasks, skipReason, scheduleSnapshot } from '@/utils/goalSchedule';

  export let store:StoreManager;
  export let project:Project;
  export let stageId:string;
  export let tasks:Task[];
  export let day:number;
  export let contextual = false;
  let dialog: HTMLDialogElement;
  let label = '';
  let savedStage = '';
  export async function openFor(id: string, name: string, task?: Task) {
    if (busy) return;
    stageId = id;
    label = name;
    await tick();
    show(task);
    await tick();
    if (preview && dialog && !dialog.open) dialog.showModal();
  }
  let preview:Task[] | null = null;
  let override = false, busy = false, message = '';
  let saved:Task[] = [];
  let appliedDay = 0;
  let failures:string[] = [];
  $: rows = scopeTasks(tasks,project,stageId);
  $: ready = rows.filter(t => !skipReason(t,day));
  $: eligible = (preview || []).filter(t => !skipReason(t,day,override));
  $: reasons = ['已完成','已取消','已在今天','另有排期'].map(reason => ({
    reason, count:(preview || rows).filter(t => skipReason(t,day,override) === reason).length
  })).filter(r => r.count).map(r => r.reason+' '+r.count).join('、');

  function show(task?:Task) {
    if (busy) return;
    override = false;
    preview = (task ? [task] : rows).map(t => ({ ...t }));
    failures = [];
    if (task && !skipReason(task,day)) void apply();
  }

  async function apply(undo = false) {
    if (busy) return;
    const source = undo ? saved : (preview || []).filter(t => !skipReason(t,day,override));
    const target = day;
    const scope = undo ? savedStage : stageId;
    dialog?.close();
    message = '';
    busy = true;
    preview = null;
    const errors:string[] = [], changed:Task[] = [];
    for (const t of source) {
      try {
        const live = store.tasks.get(t.id);
        const p = store.projects.get(project.id);
        if (!live || live.parentId || live.projectId !== project.id || !p || !scopeTasks([live],p,scope,t.id).length ||
          live.status !== 'todo' || p.status !== 'active' ||
          (undo ? live.startDate !== appliedDay || live.someday :
            target !== dayStart() || JSON.stringify(scheduleSnapshot(live)) !== JSON.stringify(scheduleSnapshot(t))))
          throw new Error('任务或日期有变化，请重新预览');
        const updated = await store.tasks.updateTask(t.id,undo
          ? {startDate:t.startDate,someday:t.someday} : {startDate:target,someday:false});
        if (!updated) throw new Error('未保存');
        changed.push(t);
      } catch(e) { errors.push(t.title+' · '+(e as Error).message); }
    }
    failures = errors;
    if (undo) saved = source.filter(t => !changed.includes(t));
    else if (changed.length) { savedStage = scope; saved = changed; appliedDay = target; }
    message = (undo ? '已撤销 ' : '已加入今天 ')+changed.length+' 条';
    busy = false;
  }
</script>

<slot {show} {busy} {rows} />
{#if project.status === 'active'}
  {#if !contextual}
    <div class="actions">
      <button disabled={busy || !rows.length} on:click={() => show()}>整阶段加入今天 · {ready.length}</button>
    </div>
  {/if}
  {#if preview}
    <dialog bind:this={dialog} class:inline={!contextual} open={!contextual}
      aria-label="添加到今天" on:cancel={() => preview = null}>
      {#if contextual}<strong>{label}</strong>{/if}
      <div class="preview">
        <strong>加入 {eligible.length} 条 · 跳过 {preview.length-eligible.length} 条</strong>
        <div>{reasons || '保留截止日期、分组和备注'}</div>
        {#if contextual && preview.length > 1}
          <ul>
            {#each preview as t (t.id)}
              <li><span>{t.title}</span><small>{skipReason(t,day,override) || '加入'}</small></li>
            {/each}
          </ul>
        {/if}
        {#if preview.some(t => skipReason(t,day) === '另有排期')}
          <label><input type="checkbox" bind:checked={override}/>覆盖其他排期</label>
        {/if}
        <div class="actions">
          <button on:click={() => { dialog?.close(); preview=null; }}>取消</button>
          <button class="primary" disabled={!eligible.length || busy} on:click={() => apply()}>确认加入</button>
        </div>
      </div>
    </dialog>
  {/if}
  {#if message}<div class:floating={contextual} role="status">{message}
    {#if saved.length}<button disabled={busy} on:click={() => apply(true)}>撤销</button>{/if}
    {#if contextual}<button aria-label="关闭" on:click={() => message=''}><Icon name="iconThingsX" size={16} /></button>{/if}
    {#each failures as error}<div role="alert">{error}</div>{/each}
  </div>{/if}
{/if}

<style>
  dialog,.floating {border:1px solid var(--things-border);border-radius:14px;padding:14px;background:var(--b3-theme-background);color:var(--b3-theme-on-background);box-shadow:0 8px 32px #0002;overflow-wrap:anywhere}
  dialog {width:min(340px,80%);margin:auto}
  dialog::backdrop {background:#141c2833}
  dialog.inline {position:static;width:auto;padding:0;border:none;box-shadow:none}
  dialog .preview {margin-top:10px}
  .floating {position:absolute;bottom:16px;left:50%;transform:translateX(-50%);z-index:20;max-height:40%;overflow:auto;width:max-content;max-width:85%;padding:6px 14px}
  .actions {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  button {border:0;background:transparent;font:inherit;font-size:13px;color:var(--things-accent-text);padding:5px 3px;cursor:pointer;border-radius:6px}
  button:hover {background:var(--things-surface-hover)}
  button:disabled {opacity:.6;cursor:default}
  ul {list-style:none;padding:6px 0;margin:6px 0;max-height:32vh;overflow:auto;border-block:1px solid var(--things-border)}
  li {display:flex;justify-content:space-between;gap:12px;color:var(--b3-theme-on-background)}
  small {flex-shrink:0}
  small,.preview {color:var(--b3-theme-on-surface);font-size:12px}
  .preview {padding:12px;background:var(--b3-theme-surface);border-radius:10px;line-height:1.9}
  .preview .actions {justify-content:flex-end}
  .primary {background:var(--things-accent);color:white;padding:5px 10px}
  [role=status] {color:var(--things-accent-text);font-size:13px}
  [role=alert] {color:var(--things-danger)}
</style>
