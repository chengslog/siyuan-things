<script lang="ts">
  /**
   * 区域页面板：区域内项目列表（进度/截止，点击进项目）+ 备注。
   * 改名/删除已移到侧边栏区域行（双击改名 / × 删除，含级联），面板不再有 ⋯ 菜单。
   */
  import type { StoreManager } from "@/stores";
  import type { Area, Project } from "@/types";
  import { formatDateFull } from "@/utils/calendar";
  import { isOverdue } from "@/utils/date";
  import { Icon } from "@/icons";
  import EntityNotes from "./EntityNotes.svelte";

  export let store: StoreManager;
  export let area: Area;
  export let projects: Project[];
  export let showNotes = true;
  export let showProjects = true;

  async function saveNotes(nextNotes: string) {
    await store.areas.updateArea(area.id, { notes: nextNotes });
  }

  function openProject(id: string) {
    window.dispatchEvent(new CustomEvent("things-navigate", { detail: { view: "project", viewId: id } }));
  }

  function projectProgress(p: Project): { done: number; total: number } {
    const ts = store.tasks.getProjectTasks(p.id);
    return { done: ts.filter((t) => t.status === "done").length, total: ts.length };
  }
</script>

<div class="area-panel" on:click|stopPropagation>
  <!-- 区域备注：置于项目列表上方（Things 3 无框通透风） -->
  {#if showNotes}
    <div class="area-panel__notes">
      <EntityNotes
        entityId={area.id}
        notes={area.notes || ""}
        placeholder="添加备注…"
        editPlaceholder="写点区域说明或长期参考…（支持 Markdown，可粘贴或拖入图片）"
        onSave={saveNotes}
      />
    </div>
  {/if}

  {#if showProjects}
    <div class="area-panel__header">
      <span class="area-panel__section-title">项目</span>
    </div>

    {#each projects as p (p.id)}
      {@const prog = projectProgress(p)}
      <button class="area-panel__project" on:click={() => openProject(p.id)}>
        <Icon name="iconThingsProject" size={16} />
        <span class="area-panel__project-name">{p.name}</span>
        {#if p.deadline}
          <span class="area-panel__project-deadline" class:is-overdue={p.status === "active" && isOverdue(p.deadline)}>
            <Icon name="iconThingsFlag" size={11} />{formatDateFull(p.deadline)}
          </span>
        {/if}
        <span class="area-panel__project-count">{prog.done}/{prog.total}</span>
      </button>
    {:else}
      <div class="area-panel__empty">此区域暂无项目</div>
    {/each}
  {/if}
</div>

<style lang="scss">
  .area-panel {
    padding: 2px 0 16px;

    &__notes {
      margin: 8px 0 10px;
    }

    &__header {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 18px;
      margin-bottom: 8px;
    }

    &__section-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--b3-theme-on-surface-light);
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }

    &__project {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      box-sizing: border-box;
      padding: 10px 12px;
      border: none;
      border-radius: var(--things-radius-md);
      background: transparent;
      cursor: pointer;
      text-align: left;
      transition: background-color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }
    }

    &__project-name {
      flex: 1;
      font-size: 14.5px;
      font-weight: 500;
      color: var(--b3-theme-on-background);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    &__project-deadline {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 12px;
      color: var(--things-danger);
      white-space: nowrap;

      &.is-overdue {
        font-weight: 600;
      }
    }

    &__project-count {
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      color: var(--b3-theme-on-surface-light);
      white-space: nowrap;
    }

    &__empty {
      padding: 8px 10px;
      font-size: 13px;
      color: var(--b3-theme-on-surface-light);
    }
  }
</style>
