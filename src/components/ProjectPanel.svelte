<script lang="ts">
  import type { Project, ProjectStatus } from "@/types";
  import { formatDateFull } from "@/utils/calendar";
  import { isOverdue } from "@/utils/date";
  import { Icon } from "@/icons";

  export let project: Project;
  export let showMeta: boolean = false;
  export let mobile: boolean = false;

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

</script>

{#if showMeta && (project.deadline || statusMeta)}
  <div class="project-panel" class:is-mobile={mobile} on:click|stopPropagation>
    <div class="project-panel__meta">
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
  </div>
{/if}

<style lang="scss">
  .project-panel {
    padding: 0 0 10px;
    &__meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 10px;
    }

    &.is-mobile { padding: 10px 0 12px; }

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
