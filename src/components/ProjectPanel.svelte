<script lang="ts">
  /**
   * 项目页头部扩展区（方案 A · Things 3 头部融合）：
   * - 宽屏下进度环、完成计数、截止日期与状态徽章直接融入标题行，此处仅承载与标题文字左对齐的备注及底部单条分隔线；
   * - 窄屏或移动端（showMeta=true）时，在备注上方紧凑呈现完成计数、截止日期与状态，避免挤压标题行。
   */
  import type { StoreManager } from "@/stores";
  import type { Project, ProjectStatus, Task } from "@/types";
  import { formatDateFull } from "@/utils/calendar";
  import { isOverdue } from "@/utils/date";
  import { Icon } from "@/icons";
  import EntityNotes from "./EntityNotes.svelte";

  export let store: StoreManager;
  export let project: Project;
  export let tasks: Task[];
  export let showMeta: boolean = false;
  export let mobile: boolean = false;

  $: activeTasks = tasks.filter((t) => !t.parentId && t.status !== "canceled");
  $: total = activeTasks.length;
  $: done = activeTasks.filter((t) => t.status === "done").length;
  $: progress = total === 0 ? 0 : Math.round((done / total) * 100);
  $: isComplete = total > 0 && done === total;
  $: statusMeta = getStatusMeta(project.status);
  $: deadlineOverdue = project.deadline ? isOverdue(project.deadline) && project.status === "active" : false;

  function getStatusMeta(status: ProjectStatus): { label: string; klass: string } | null {
    switch (status) {
      case "onhold": return { label: "已暂停", klass: "is-onhold" };
      case "completed": return { label: "已完成", klass: "is-completed" };
      case "canceled": return { label: "已作废", klass: "is-canceled" };
      default: return null;
    }
  }

  async function saveNotes(nextNotes: string) {
    await store.projects.updateProject(project.id, { notes: nextNotes });
  }
</script>

<div class="project-panel" class:is-mobile={mobile} on:click|stopPropagation>
  {#if showMeta}
    <div class="project-panel__meta">
      <span
        class="project-panel__meta-pill"
        class:is-complete={isComplete}
        title={`已完成 ${done} / 共 ${total} 项任务`}
      >
        <span>{done}/{total}</span>
        <b>{progress}%</b>
      </span>
      {#if project.deadline}
        <span class="project-panel__deadline" class:is-overdue={deadlineOverdue}>
          <Icon name="iconThingsFlag" size={12} />
          {formatDateFull(project.deadline)}
        </span>
      {/if}
      {#if statusMeta}
        <span class="project-panel__badge {statusMeta.klass}">{statusMeta.label}</span>
      {/if}
    </div>
  {/if}

  <div class="project-panel__notes">
    <EntityNotes
      entityId={project.id}
      notes={project.notes || ""}
      placeholder="添加项目备注…"
      editPlaceholder="写点项目背景、目标或参考资料…（支持 Markdown，可粘贴或拖入图片）"
      onSave={saveNotes}
    />
  </div>
</div>

<style lang="scss">
  .project-panel {
    padding: 2px 0 10px;

    &__meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding-left: 34px; // 与上方 24px 进度环 + 10px 间距后的项目标题左沿对齐
      margin-bottom: 8px;
    }

    &__notes {
      padding-left: 34px; // 与标题文字严格左对齐
    }

    &.is-mobile {
      padding-bottom: 12px;

      .project-panel__meta,
      .project-panel__notes {
        padding-left: 0;
      }
    }

    &__meta-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: var(--things-radius-pill);
      border: 1px solid var(--things-border-subtle);
      background: var(--things-surface-subtle);
      color: var(--b3-theme-on-surface-light);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      line-height: 18px;
      white-space: nowrap;

      b {
        color: var(--things-accent-text);
        font-weight: 600;
      }

      &.is-complete {
        border-color: var(--things-success-border);
        background: var(--things-success-soft);
        color: var(--things-success);

        b {
          color: var(--things-success);
        }
      }
    }

    &__badge {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: var(--things-radius-pill);
      border: 1px solid transparent;
      white-space: nowrap;

      &.is-onhold {
        border-color: var(--things-warning-border);
        background: var(--things-warning-soft);
        color: var(--things-warning);
      }
      &.is-completed {
        border-color: var(--things-success-border);
        background: var(--things-success-soft);
        color: var(--things-success);
      }
      &.is-canceled {
        border-color: var(--things-border-subtle);
        background: var(--things-surface-hover);
        color: var(--b3-theme-on-surface-light);
      }
    }

    &__deadline {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 12px;
      color: var(--things-danger);
      white-space: nowrap;

      &.is-overdue {
        border: 1px solid var(--things-danger-border);
        background: var(--things-danger-soft);
        padding: 2px 9px;
        border-radius: var(--things-radius-pill);
        font-weight: 600;
      }
    }
  }
</style>
