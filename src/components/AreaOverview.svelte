<script lang="ts">
  import NoteBanner from "./NoteBanner.svelte";
  /**
   * 区域总览：全部区域一览（项目数/待办数 + 备注摘要），点击进区域页。
   */
  import EntityNotes from "./EntityNotes.svelte";
  import type { StoreManager } from "@/stores";
  import type { Area } from "@/types";
  import { Icon } from "@/icons";
  import { cardCollapse, thingsFlip } from "@/utils/motion";

  export let store: StoreManager;
  // 外部刷新计数（areas/projects/tasks 变更时自增）
  export let version: number = 0;

  $: areas = readAreas(store, version);

  function readAreas(s: StoreManager, _v: number): Area[] {
    return s.areas.getAll().sort((a, b) => a.order - b.order);
  }

  function projectCount(area: Area): number {
    return store.projects.getAreaProjects(area.id).length;
  }

  function taskCount(area: Area): number {
    const projectIds = new Set(store.projects.getAreaProjects(area.id).map((p) => p.id));
    return store.tasks.getAll().filter(
      (t) => !t.parentId && t.status === "todo" && (t.projectId ? projectIds.has(t.projectId) : t.areaId === area.id)
    ).length;
  }

  function notePreview(area: Area): string {
    return (area.notes || "").replace(/[#>*`_\[\]\-]/g, " ").replace(/\s+/g, " ").trim();
  }

  function open(area: Area) {
    window.dispatchEvent(new CustomEvent("things-navigate", { detail: { view: "area", viewId: area.id } }));
  }
</script>

<div class="areas-ov">
  {#each areas as area (area.id)}
    {@const pCount = projectCount(area)}
    {@const tCount = taskCount(area)}
    {@const preview = notePreview(area)}
    <div class="areas-ov__item"
      animate:thingsFlip={{ duration: 200 }}
      transition:cardCollapse|local={{ duration: 170 }}
    >
      <button class="areas-ov__row" type="button" on:click={() => open(area)}>
        <Icon name="iconThingsArea" size={18} />
        <div class="areas-ov__main">
          <span class="areas-ov__name">{area.name}</span>
          {#if area.notes?.trim()}
            <span class="areas-ov__note"><NoteBanner quiet />{preview || "查看备注"}</span>
          {/if}
        </div>
        <div class="areas-ov__meta">
          {#if pCount > 0}
            <span class="areas-ov__pill">{pCount} 项目</span>
          {/if}
          <span class="areas-ov__pill" class:is-active={tCount > 0}>{tCount} 待办</span>
        </div>
        <span class="areas-ov__chevron" aria-hidden="true"><Icon name="iconThingsForward" size={16} /></span>
      </button>
      {#if !area.notes?.trim()}
        <div class="areas-ov__add">
          <EntityNotes compact entityId={area.id} placeholder="添加区域备注" editPlaceholder="写点区域说明或长期参考…"
            onSave={async (notes) => { await store.areas.updateArea(area.id, { notes }); }} />
        </div>
      {/if}
    </div>
  {:else}
    <div class="areas-ov__empty">还没有区域——用侧边栏「区域」旁的 ＋ 创建</div>
  {/each}
</div>

<style lang="scss">
  .areas-ov {
    padding-top: 6px;

    &__row {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      box-sizing: border-box;
      padding: 11px 12px;
      margin: 1px 0;
      border: none;
      border-radius: var(--things-radius-md);
      background: transparent;
      cursor: pointer;
      text-align: left;
      transition: background-color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);

        .areas-ov__chevron {
          opacity: 0.9;
          transform: translateX(2px);
        }
      }
    }

    &__main {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    &__name {
      font-size: 14.5px;
      font-weight: 500;
      color: var(--b3-theme-on-background);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    &__add { margin: 0 12px 8px 40px; }

    &__note {
      position: relative;
      isolation: isolate;
      line-height: 26px;
      font-size: 12px;
      color: var(--b3-theme-on-surface-light);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    &__meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    &__pill {
      padding: 2px 8px;
      border-radius: var(--things-radius-pill);
      border: 1px solid var(--things-border-subtle);
      background: var(--things-surface-subtle);
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      line-height: 17px;
      color: var(--b3-theme-on-surface-light);
      white-space: nowrap;

      &.is-active {
        border-color: var(--things-accent-border);
        background: var(--things-accent-tint);
        color: var(--things-accent-text);
        font-weight: 500;
      }
    }

    &__chevron {
      font-size: 15px;
      line-height: 1;
      color: var(--b3-theme-on-surface-light);
      opacity: 0.42;
      flex-shrink: 0;
      transition: opacity var(--things-transition-fast), transform var(--things-transition-fast);
    }

    &__empty {
      padding: 48px 0;
      text-align: center;
      font-size: 13px;
      color: var(--b3-theme-on-surface-light);
    }
  }
</style>
