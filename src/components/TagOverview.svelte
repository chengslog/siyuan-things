<script lang="ts">
  /**
   * 标签总览：全部标签（含嵌套层级、任务数），点击进标签视图。
   */
  import type { StoreManager } from "@/stores";
  import type { Tag } from "@/types";
  import { Icon } from "@/icons";
  import { cardCollapse, thingsFlip } from "@/utils/motion";

  export let store: StoreManager;
  // 外部刷新计数（tags/tasks 变更时自增）
  export let version: number = 0;

  $: tags = readTags(store, version);
  $: rows = buildRows(tags);

  function readTags(s: StoreManager, _v: number): Tag[] {
    return s.tags.getAll();
  }

  // DFS 树序（父在前、子缩进），同级按 order
  function buildRows(tags: Tag[]): { tag: Tag; depth: number }[] {
    const byParent = new Map<string, Tag[]>();
    for (const t of tags) {
      const key = t.parentId || "";
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key)!.push(t);
    }
    const out: { tag: Tag; depth: number }[] = [];
    const walk = (pid: string, depth: number) => {
      const list = (byParent.get(pid) || []).slice().sort((a, b) => a.order - b.order);
      for (const t of list) {
        out.push({ tag: t, depth });
        walk(t.id, depth + 1);
      }
    };
    walk("", 0);
    return out;
  }

  function countOf(tagId: string): { todo: number; total: number } {
    const matched = store.tasks.getAll().filter((t) => !t.parentId && t.status !== "canceled" && t.tags.includes(tagId));
    return { todo: matched.filter((t) => t.status === "todo").length, total: matched.length };
  }

  function open(tag: Tag) {
    window.dispatchEvent(new CustomEvent("things-navigate", { detail: { view: "tag", viewId: tag.id } }));
  }
</script>

<div class="tags-ov">
  {#each rows as { tag, depth } (tag.id)}
    {@const stat = countOf(tag.id)}
    <button
      class="tags-ov__row"
      style="padding-left: {12 + depth * 20}px"
      animate:thingsFlip={{ duration: 200 }}
      transition:cardCollapse|local={{ duration: 170 }}
      on:click={() => open(tag)}
    >
      {#if tag.color}
        <span class="tags-ov__dot" style="background: {tag.color}"></span>
      {:else}
        <Icon name="iconThingsTag" size={14} />
      {/if}
      <span class="tags-ov__name">{tag.name}</span>
      <span class="tags-ov__count" class:is-active={stat.todo > 0}>
        {stat.todo > 0 ? `${stat.todo} 待办` : `${stat.total} 任务`}
      </span>
      <span class="tags-ov__chevron" aria-hidden="true"><Icon name="iconThingsForward" size={16} /></span>
    </button>
  {:else}
    <div class="tags-ov__empty">还没有标签——在任务的标签选择器里即席创建</div>
  {/each}
</div>

<style lang="scss">
  .tags-ov {
    padding-top: 6px;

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

        .tags-ov__chevron {
          opacity: 0.9;
          transform: translateX(2px);
        }
      }
    }

    &__dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      flex-shrink: 0;
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--b3-theme-on-background) 6%, transparent);
    }

    &__name {
      flex: 1;
      font-size: 14px;
      font-weight: 500;
      color: var(--b3-theme-on-background);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    &__count {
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
