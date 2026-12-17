<script lang="ts">
  /**
   * 项目总览：按状态分组（进行中/已暂停/已完成/已作废），每行以圆形进度环、
   * 名称、所属区域、截止与语义状态胶囊呈现；点击进项目页。
   */
  import type { StoreManager } from "@/stores";
  import type { Project, ProjectStatus } from "@/types";
  import { formatDateFull } from "@/utils/calendar";
  import { isOverdue } from "@/utils/date";
  import { Icon } from "@/icons";
  import { onMount, onDestroy } from "svelte";
  import { mobileSheet } from '@/utils/mobileSheet';
  import { smartPosition } from '@/utils/popup';
  import { cardCollapse, thingsFlip } from '@/utils/motion';

  export let mobile = false;
  function statusPosition(node: HTMLElement) {
    return mobile ? mobileSheet(node, () => statusMenuProjectId = null) : smartPosition(node);
  }

  export let store: StoreManager;
  // 外部传入的刷新计数（projects/tasks store 变更时自增），保证本组件重算
  export let version: number = 0;

  const RING_CIRCUMFERENCE = 2 * Math.PI * 6.8;

  const GROUPS: { status: ProjectStatus; label: string }[] = [
    { status: "active", label: "进行中" },
    { status: "onhold", label: "已暂停" },
    { status: "completed", label: "已完成" },
    { status: "canceled", label: "已作废" },
  ];

  const STATUS_LABELS: Record<ProjectStatus, string> = {
    active: "进行中",
    onhold: "已暂停",
    completed: "已完成",
    canceled: "已作废",
  };

  $: projects = readProjects(store, version);

  // 当前打开状态菜单的项目 ID
  let statusMenuProjectId: string | null = null;

  function readProjects(s: StoreManager, _v: number): Project[] {
    return s.projects.getAll().sort((a, b) => a.order - b.order);
  }

  function groupOf(s: ProjectStatus, all: Project[]): Project[] {
    return all.filter((p) => p.status === s);
  }

  function progress(p: Project): { done: number; total: number; percent: number; isComplete: boolean; dashOffset: number } {
    const ts = store.tasks.getProjectTasks(p.id).filter((t) => !t.parentId && t.status !== "canceled");
    const total = ts.length;
    const done = ts.filter((t) => t.status === "done").length;
    const percent = total === 0 ? 0 : Math.round((done / total) * 100);
    const isComplete = total > 0 && done === total;
    const dashOffset = RING_CIRCUMFERENCE * (1 - percent / 100);
    return { done, total, percent, isComplete, dashOffset };
  }

  function areaName(p: Project): string {
    return p.areaId ? store.areas.get(p.areaId)?.name || "" : "";
  }

  function open(p: Project) {
    if (statusMenuProjectId === p.id) {
      statusMenuProjectId = null;
      return;
    }
    statusMenuProjectId = null;
    window.dispatchEvent(new CustomEvent("things-navigate", { detail: { view: "project", viewId: p.id } }));
  }

  function toggleStatusMenu(e: MouseEvent, p: Project) {
    e.stopPropagation();
    statusMenuProjectId = statusMenuProjectId === p.id ? null : p.id;
  }

  async function changeStatus(p: Project, newStatus: ProjectStatus) {
    if (p.status === newStatus) {
      statusMenuProjectId = null;
      return;
    }
    await store.projects.updateProject(p.id, { status: newStatus });
    statusMenuProjectId = null;
  }

  function handleOutsideClick(e: MouseEvent) {
    if (statusMenuProjectId) {
      const target = e.target as HTMLElement;
      if (!target.closest('.projects-ov__status-chip') && !target.closest('.projects-ov__status-menu')) {
        statusMenuProjectId = null;
      }
    }
  }

  onMount(() => {
    document.addEventListener('click', handleOutsideClick);
  });

  onDestroy(() => {
    document.removeEventListener('click', handleOutsideClick);
  });
</script>

<div class="projects-ov">
  {#each GROUPS as g (g.status)}
    {@const list = groupOf(g.status, projects)}
    {#if list.length > 0}
      <div class="projects-ov__group">
        <span>{g.label}</span>
        <span class="projects-ov__group-count">{list.length}</span>
      </div>
      {#each list as p (p.id)}
        {@const prog = progress(p)}
        <div
          class="projects-ov__row"
          role="button"
          tabindex="0"
          animate:thingsFlip={{ duration: 200 }}
          transition:cardCollapse|local={{ duration: 170, disabled: mobile }}
          on:click={() => open(p)}
          on:keydown={(event) => { if (event.target === event.currentTarget && event.key === 'Enter') open(p); }}
        >
          <span
            class="projects-ov__ring"
            class:is-complete={prog.isComplete}
            title={prog.total > 0 ? `已完成 ${prog.done} / 共 ${prog.total} 项任务（${prog.percent}%）` : "暂无任务"}
            aria-hidden="true"
          >
            <svg width="18" height="18" viewBox="0 0 18 18">
              <circle class="projects-ov__ring-track" cx="9" cy="9" r="6.8" fill="none" stroke-width="2" />
              {#if prog.percent > 0}
                <circle
                  class="projects-ov__ring-arc"
                  cx="9"
                  cy="9"
                  r="6.8"
                  fill="none"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-dasharray={RING_CIRCUMFERENCE}
                  stroke-dashoffset={prog.dashOffset}
                  transform="rotate(-90 9 9)"
                />
              {/if}
              {#if prog.isComplete}
                <path
                  class="projects-ov__ring-check"
                  d="M6.2 9.2l1.8 1.8 3.8-3.8"
                  fill="none"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              {/if}
            </svg>
          </span>
          <div class="projects-ov__main">
            <span class="projects-ov__name">{p.name}</span>
            {#if areaName(p)}
              <span class="projects-ov__area">
                <Icon name="iconThingsLayers" size={11} />
                <span>{areaName(p)}</span>
              </span>
            {/if}
          </div>
          {#if p.deadline && (p.status === "active" || p.status === "onhold")}
            <span class="projects-ov__deadline" class:is-overdue={p.status === "active" && isOverdue(p.deadline)}>
              <Icon name="iconThingsFlag" size={11} />{formatDateFull(p.deadline)}
            </span>
          {/if}
          {#if prog.total > 0}
            <span class="projects-ov__count" class:is-complete={prog.isComplete}>
              <span>{prog.done}/{prog.total}</span>
              <b>{prog.percent}%</b>
            </span>
          {/if}
          <!-- 状态快速切换 -->
          <div
            class="projects-ov__status-chip projects-ov__status-chip--{p.status}"
            class:is-open={statusMenuProjectId === p.id}
            on:click={(e) => toggleStatusMenu(e, p)}
          >
            <span class="projects-ov__status-label">{STATUS_LABELS[p.status]}</span>
            <span class="projects-ov__status-arrow">▾</span>
            {#if statusMenuProjectId === p.id}
              <div class="projects-ov__status-menu task-card__dropdown--right" on:click|stopPropagation use:statusPosition>
                {#each GROUPS as opt}
                  <button
                    class="projects-ov__status-option"
                    class:is-active={p.status === opt.status}
                    on:click={() => changeStatus(p, opt.status)}
                  >
                    {opt.label}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        </div>
      {/each}
    {/if}
  {/each}

  {#if projects.length === 0}
    <div class="projects-ov__empty">还没有项目——用侧边栏「项目」旁的 ＋ 创建第一个吧</div>
  {/if}
</div>

<style lang="scss">
  .projects-ov {
    padding-top: 4px;

    &__group {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--b3-theme-on-surface-light);
      letter-spacing: 0.02em;
      margin: 22px 0 8px;

      &:first-child {
        margin-top: 6px;
      }
    }

    &__group-count {
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      padding: 0 6px;
      line-height: 18px;
      border-radius: var(--things-radius-pill);
      background: var(--things-surface-hover);
      color: var(--b3-theme-on-surface-light);
    }

    &__row {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      box-sizing: border-box;
      padding: 10px 12px;
      margin: 1px 0;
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

    &__ring {
      width: 18px;
      height: 18px;
      flex-shrink: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;

      svg {
        display: block;
      }

      &-track {
        stroke: color-mix(in srgb, var(--things-accent) 24%, var(--things-border));
      }

      &-arc {
        stroke: var(--things-accent);
        transition: stroke-dashoffset 0.3s var(--things-ease);
      }

      &-check {
        stroke: var(--things-success);
      }

      &.is-complete {
        .projects-ov__ring-track {
          stroke: color-mix(in srgb, var(--things-success) 24%, var(--things-border));
        }

        .projects-ov__ring-arc {
          stroke: var(--things-success);
        }
      }
    }

    &__main {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    &__name {
      font-size: 14px;
      font-weight: 500;
      color: var(--b3-theme-on-background);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    &__area {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 100%;
      min-width: 0;
      padding: 1px 7px;
      border-radius: var(--things-radius-pill);
      border: 1px solid var(--things-border-subtle);
      background: var(--things-surface-subtle);
      font-size: 11.5px;
      line-height: 17px;
      color: var(--b3-theme-on-surface-light);
      white-space: nowrap;
      flex-shrink: 0;

      > span {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
    }

    &__deadline {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      font-size: 12px;
      color: var(--things-danger);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;

      &.is-overdue {
        padding: 1px 7px;
        border-radius: var(--things-radius-pill);
        border: 1px solid var(--things-danger-border);
        background: var(--things-danger-soft);
        font-weight: 600;
      }
    }

    &__count {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: var(--things-radius-pill);
      border: 1px solid var(--things-border-subtle);
      background: var(--things-surface-subtle);
      font-size: 11.5px;
      color: var(--b3-theme-on-surface-light);
      font-variant-numeric: tabular-nums;
      line-height: 17px;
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

    &__empty {
      padding: 48px 0;
      text-align: center;
      font-size: 13px;
      color: var(--b3-theme-on-surface-light);
    }

    &__status-chip {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 9px;
      font-size: 11.5px;
      font-weight: 500;
      line-height: 18px;
      color: var(--b3-theme-on-surface-light);
      background: var(--things-surface-subtle);
      border: 1px solid var(--things-border-subtle);
      border-radius: var(--things-radius-pill);
      cursor: pointer;
      flex-shrink: 0;
      transition:
        background-color var(--things-transition-fast),
        border-color var(--things-transition-fast),
        color var(--things-transition-fast);

      &--active {
        border-color: var(--things-accent-border);
        background: var(--things-accent-tint);
        color: var(--things-accent-text);
      }

      &--onhold {
        border-color: var(--things-warning-border);
        background: var(--things-warning-soft);
        color: var(--things-warning);
      }

      &--completed {
        border-color: var(--things-success-border);
        background: var(--things-success-soft);
        color: var(--things-success);
      }

      &:hover {
        filter: brightness(0.97);
        border-color: var(--things-border-strong);
      }

      &.is-open {
        border-color: var(--things-accent);
        background: var(--things-accent);
        color: var(--things-on-accent);
        filter: none;
      }
    }

    &__status-label {
      white-space: nowrap;
    }

    &__status-arrow {
      font-size: 10px;
      line-height: 1;
      opacity: 0.72;
    }

    &__status-menu {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      z-index: 100;
      min-width: 96px;
      padding: 5px;
      background: var(--things-surface-elevated);
      border: 1px solid var(--things-border);
      border-radius: var(--things-radius-md);
      box-shadow: var(--things-shadow-popover);
      transform-origin: top right;
      animation: projects-ov-pop 130ms var(--things-ease);

      :global(.things-mobile-sheet) & {
        animation: none;
      }
    }

    @keyframes projects-ov-pop {
      from {
        opacity: 0;
        transform: translate3d(0, -3px, 0) scale(0.975);
      }
      to {
        opacity: 1;
        transform: translate3d(0, 0, 0) scale(1);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      &__status-menu {
        animation: none !important;
      }
    }

    &__status-option {
      display: block;
      width: 100%;
      padding: 6px 10px;
      font: inherit;
      font-size: 12.5px;
      color: var(--b3-theme-on-surface);
      background: transparent;
      border: none;
      border-radius: var(--things-radius-xs);
      cursor: pointer;
      text-align: left;
      white-space: nowrap;
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }

      &.is-active {
        background: var(--things-accent-soft);
        color: var(--things-accent-text);
        font-weight: 600;
      }
    }
  }
</style>
