<script lang="ts">
  import { Icon } from "@/icons";
  import { createEventDispatcher, onDestroy, onMount } from "svelte";
  import { showMessage } from "siyuan";
  import type { StoreManager } from "@/stores";
  import type { Project, ProjectStatus } from "@/types";
  import DeadlinePicker from "./DeadlinePicker.svelte";
  import { smartPosition } from "@/utils/popup";
  import { mobileSheet } from '@/utils/mobileSheet';
  export let mobile = false;
  function positionMenu(node: HTMLElement) {
    return mobile ? mobileSheet(node, closeAll) : smartPosition(node);
  }

  export let store: StoreManager;
  export let hideCompleted: boolean;
  export let project: Project;

  const dispatch = createEventDispatcher();
  let showMenu = false;
  let showPanel: "deadline" | "area" | null = null;
  let menuEl: HTMLElement;
  let areaStoreVersion = 0;
  let listenerTimer: ReturnType<typeof setTimeout> | null = null;

  onMount(() => store.areas.on(() => areaStoreVersion++));
  onDestroy(closeAll);

  $: areas = readAreas(store, areaStoreVersion);

  function readAreas(manager: StoreManager, _version: number) {
    return manager.areas.getAll().sort((a, b) => a.order - b.order);
  }

  function closeAll() {
    showMenu = false;
    showPanel = null;
    if (listenerTimer !== null) {
      clearTimeout(listenerTimer);
      listenerTimer = null;
    }
    document.removeEventListener("click", closeOnOutside);
  }

  function toggleMenu() {
    if (showMenu || showPanel) {
      closeAll();
      return;
    }
    showMenu = true;
    showPanel = null;
    syncListener();
  }

  function openPanel(panel: "deadline" | "area") {
    showMenu = false;
    showPanel = panel;
    syncListener();
  }

  function syncListener() {
    if (listenerTimer !== null) {
      clearTimeout(listenerTimer);
      listenerTimer = null;
    }
    document.removeEventListener("click", closeOnOutside);
    if (showMenu || showPanel) {
      listenerTimer = setTimeout(() => {
        listenerTimer = null;
        if (showMenu || showPanel) document.addEventListener("click", closeOnOutside);
      }, 0);
    }
  }

  function closeOnOutside(event: MouseEvent) {
    const target = event.target as HTMLElement | null;
    if (target?.closest('.project-menu__popup, .things-mobile-sheet')) return;
    if (menuEl && target && !menuEl.contains(target)) {
      closeAll();
    }
  }

  function menuAction(fn: () => void) {
    return (event: MouseEvent) => {
      event.stopPropagation();
      fn();
    };
  }

  async function setStatus(status: ProjectStatus) {
    closeAll();
    try {
      await store.projects.updateProject(project.id, { status });
    } catch (error) {
      showMessage(`更新项目状态失败：${(error as Error).message}`, 5000, "error");
    }
  }

  async function moveToArea(areaId?: string) {
    closeAll();
    try {
      await store.projects.updateProject(project.id, { areaId });
    } catch (error) {
      showMessage(`移动项目到区域失败：${(error as Error).message}`, 5000, "error");
    }
  }

  async function handleDeadlineChange(event: CustomEvent) {
    closeAll();
    try {
      await store.projects.updateProject(project.id, { deadline: event.detail.timestamp });
    } catch (error) {
      showMessage(`更新截止日期失败：${(error as Error).message}`, 5000, "error");
    }
  }
</script>

<div class="project-menu" bind:this={menuEl} on:click|stopPropagation>
  <button
    type="button"
    class="project-menu__trigger"
    class:is-open={showMenu || showPanel}
    title="项目管理"
    aria-label="项目管理"
    aria-expanded={Boolean(showMenu || showPanel)}
    on:click={toggleMenu}
  >
    <span class="project-menu__dots" aria-hidden="true"><i></i><i></i><i></i></span>
  </button>

  {#if showMenu}
    <div class="project-menu__popup" use:positionMenu>
      <button type="button" class="project-menu__item" role="switch" aria-checked={hideCompleted}
        on:click={menuAction(() => { closeAll(); dispatch("togglecompleted"); })}>
        隐藏已完成<span aria-hidden="true" class="switch-track"></span>
      </button>
      <button class="project-menu__item" on:click={menuAction(() => openPanel("deadline"))}>
        设定截止日期{project.deadline ? "（已有）" : ""}
      </button>
      <button class="project-menu__item" on:click={menuAction(() => openPanel("area"))}>移动到区域 <Icon name="iconThingsForward" size={16} /></button>
      <button class="project-menu__item" on:click={menuAction(() => { closeAll(); dispatch("addheading"); })}>添加标题分组</button>

      <div class="project-menu__separator"></div>

      {#if project.status === "active"}
        <button class="project-menu__item" on:click={menuAction(() => setStatus("completed"))}>标记为完成</button>
        <button class="project-menu__item" on:click={menuAction(() => setStatus("onhold"))}>暂停项目</button>
        <button class="project-menu__item" on:click={menuAction(() => setStatus("canceled"))}>设为作废</button>
      {:else}
        <button class="project-menu__item" on:click={menuAction(() => setStatus("active"))}>恢复为活跃</button>
      {/if}
    </div>
  {/if}

  {#if showPanel === "deadline"}
    <div class="project-menu__popup" use:positionMenu>
      <DeadlinePicker
        timestamp={project.deadline}
        on:change={handleDeadlineChange}
        on:close={closeAll}
      />
    </div>
  {/if}

  {#if showPanel === "area"}
    <div class="project-menu__popup project-menu__popup--area" use:positionMenu>
      <button
        class="project-menu__item"
        class:is-selected={!project.areaId}
        on:click={menuAction(() => moveToArea(undefined))}
      >无</button>
      {#each areas as area (area.id)}
        <button
          class="project-menu__item"
          class:is-selected={project.areaId === area.id}
          on:click={menuAction(() => moveToArea(area.id))}
        >{area.name}</button>
      {/each}
    </div>
  {/if}
</div>

<style lang="scss">
  .project-menu {
    position: relative;
    flex: 0 0 auto;
    align-self: center;

    &__trigger {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 26px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: var(--things-radius-sm);
      background: transparent;
      color: var(--b3-theme-on-surface-light);
      cursor: pointer;
      transition: color var(--things-transition-fast), background-color var(--things-transition-fast), border-color var(--things-transition-fast);

      &:hover,
      &.is-open {
        border-color: var(--things-accent-border);
        background: var(--things-accent-soft);
        color: var(--things-accent-text);
      }

      &:focus-visible {
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }

    &__dots {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      line-height: 0;

      i {
        display: block;
        width: 3px;
        height: 3px;
        border-radius: 50%;
        background: currentColor;
      }
    }

    &__popup {
      position: absolute;
      top: calc(100% + 6px);
      left: 0;
      z-index: 60;
      min-width: 186px;
      padding: 6px;
      background: var(--things-surface-elevated);
      border: 1px solid var(--things-border);
      border-radius: var(--things-radius-md);
      box-shadow: var(--things-shadow-popover);
      transform-origin: top right;
      animation: project-menu-pop 130ms var(--things-ease);

      &--area {
        max-height: 240px;
        overflow-y: auto;
      }

      :global(.things-mobile-sheet) & {
        animation: none;
      }
    }

    @keyframes project-menu-pop {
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
      &__popup {
        animation: none !important;
      }
    }

    &__item {
      display: block;
      width: 100%;
      padding: 7px 10px;
      border: none;
      border-radius: var(--things-radius-sm);
      background: transparent;
      color: var(--b3-theme-on-surface);
      cursor: pointer;
      font: inherit;
      font-size: 13px;
      text-align: left;
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }

      &.is-selected {
        background: var(--things-accent-soft);
        color: var(--things-accent-text);
        font-weight: 600;
      }
    }

    &__item .switch-track {
      float:right; box-sizing:content-box; width:28px; padding:2px; border-radius:12px; background:var(--b3-theme-on-surface);
      &::before {content:'';display:block;width:14px;height:14px;background:white;border-radius:50%}
    }
    &__item[aria-checked=true] .switch-track {
      background:var(--things-accent,var(--b3-theme-primary));
      &::before {transform:translateX(14px)}
    }

    &__separator {
      height: 1px;
      margin: 5px 4px;
      background: var(--things-border-subtle);
    }
  }
</style>
