<script lang="ts">
  /**
   * 项目/区域选择器（Things 3 的 "Projects and Areas" 行）。
   * 选项目 → projectId（areaId 清空，区域随项目的 areaId 间接体现）；
   * 选区域 → areaId（projectId 清空）。
   */
  import { createEventDispatcher, onMount } from "svelte";
  import type { StoreManager } from "@/stores";
  import { Icon } from "@/icons";

  export let store: StoreManager;
  export let selectedProjectId: string | undefined = undefined;
  export let selectedAreaId: string | undefined = undefined;

  const dispatch = createEventDispatcher();
  let query = "";
  let storeVersion = 0;

  // StoreManager 内部使用可变 Map，store 引用本身不会变化。显式订阅项目/区域
  // 事件，并让下面的派生列表依赖版本号，确保已打开的 AI 任务卡片也能看到
  // 在其他视图中新建、改名或删除的项目与区域。
  onMount(() => {
    const refresh = () => storeVersion++;
    const unsubs = [store.projects.on(refresh), store.areas.on(refresh)];
    return () => unsubs.forEach((unsubscribe) => unsubscribe());
  });

  $: q = query.trim().toLowerCase();
  $: areas = readAreas(store, storeVersion);
  $: projects = readProjects(store, storeVersion);
  // 搜索时：按名称过滤项目；区域保留"名称命中或包含命中项目"的
  $: matchedProjects = q ? projects.filter((p) => p.name.toLowerCase().includes(q)) : projects;
  $: visibleAreas = q
    ? areas.filter((a) => a.name.toLowerCase().includes(q) || matchedProjects.some((p) => p.areaId === a.id))
    : areas;
  $: validAreaIds = new Set(areas.map((a) => a.id));
  $: orphanProjects = matchedProjects.filter((p) => !p.areaId || !validAreaIds.has(p.areaId));

  function readAreas(manager: StoreManager, _version: number) {
    return manager.areas.getAll().sort((a, b) => a.order - b.order);
  }

  function readProjects(manager: StoreManager, _version: number) {
    return manager.projects.getActiveProjects().sort((a, b) => a.order - b.order);
  }

  function pickProject(id: string) {
    dispatch("change", { projectId: id, areaId: undefined });
    dispatch("close");
  }

  function pickArea(id: string) {
    dispatch("change", { projectId: undefined, areaId: id });
    dispatch("close");
  }
</script>

<div class="pa-picker" on:click|stopPropagation>
  <div class="pa-picker__search">
    <input
      type="text"
      placeholder="搜索项目与区域"
      bind:value={query}
      on:click|stopPropagation
    />
  </div>

  <div class="pa-picker__list">
    {#each visibleAreas as area (area.id)}
      {@const areaProjects = matchedProjects.filter((p) => p.areaId === area.id)}
      <button
        class="pa-picker__option pa-picker__option--area"
        class:is-selected={selectedAreaId === area.id}
        on:click={() => pickArea(area.id)}
      >
        <Icon name="iconThingsArea" size={16} />
        <span>{area.name}</span>
      </button>
      {#each areaProjects as p (p.id)}
        <button
          class="pa-picker__option pa-picker__option--project"
          class:is-selected={selectedProjectId === p.id}
          on:click={() => pickProject(p.id)}
        >
          <Icon name="iconThingsProject" size={14} />
          <span>{p.name}</span>
        </button>
      {/each}
    {/each}

    {#if orphanProjects.length > 0}
      <div class="pa-picker__separator">无区域</div>
      {#each orphanProjects as p (p.id)}
        <button
          class="pa-picker__option pa-picker__option--project"
          class:is-selected={selectedProjectId === p.id}
          on:click={() => pickProject(p.id)}
        >
          <Icon name="iconThingsProject" size={14} />
          <span>{p.name}</span>
        </button>
      {/each}
    {/if}
    {#if visibleAreas.length === 0 && orphanProjects.length === 0}
      <div class="pa-picker__empty">{query.trim() ? "无匹配的项目或区域" : "暂无项目或区域"}</div>
    {/if}
  </div>
</div>

<style lang="scss">
  .pa-picker {
    width: 264px;

    &__search {
      padding: 2px 2px 8px;
      border-bottom: 1px solid var(--things-border-subtle);

      input {
        width: 100%;
        box-sizing: border-box;
        border: 1px solid var(--things-border-subtle);
        border-radius: var(--things-radius-sm);
        outline: none;
        background: var(--things-surface-subtle);
        padding: 6px 9px;
        font: inherit;
        font-size: 13px;
        color: var(--b3-theme-on-background);
        transition: border-color var(--things-transition-fast), box-shadow var(--things-transition-fast);

        &:focus {
          border-color: var(--things-accent);
          background: var(--b3-theme-background);
          box-shadow: var(--things-focus-ring);
        }

        &::placeholder {
          color: var(--b3-theme-on-surface-light);
        }
      }
    }

    &__empty {
      padding: 16px 8px;
      text-align: center;
      font-size: 12.5px;
      color: var(--b3-theme-on-surface-light);
    }

    &__list {
      max-height: 296px;
      overflow-y: auto;
      padding: 6px 0 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    &__separator {
      padding: 8px 10px 4px;
      font-size: 11px;
      font-weight: 600;
      color: var(--b3-theme-on-surface-light);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }

    &__option {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      box-sizing: border-box;
      padding: 7px 10px;
      border: none;
      border-radius: var(--things-radius-sm);
      background: transparent;
      cursor: pointer;
      font: inherit;
      font-size: 13px;
      text-align: left;
      color: var(--b3-theme-on-surface);
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }

      &--area {
        font-weight: 500;
      }

      &--project {
        padding-left: 30px;
        font-size: 13px;
      }

      &.is-selected {
        color: var(--things-accent-text);
        font-weight: 600;
        background: var(--things-accent-soft);
      }
    }
  }
</style>
