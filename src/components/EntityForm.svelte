<script lang="ts">
  /**
   * 项目/区域创建表单卡片（替代 prompt()）。
   * 项目：名称 + 所属区域；区域：仅名称。
   */
  import { createEventDispatcher, onMount } from "svelte";
  import type { StoreManager } from "@/stores";
  import { showMessage } from "siyuan";

  export let store: StoreManager;
  export let kind: "project" | "area";

  const dispatch = createEventDispatcher();
  let name = "";
  let areaId: string | undefined = undefined;
  let inputEl: HTMLInputElement;
  let saving = false;

  $: areas = store.areas.getAll().sort((a, b) => a.order - b.order);

  onMount(() => {
    setTimeout(() => inputEl?.focus(), 50);
  });

  async function submit() {
    if (saving) return;
    const n = name.trim();
    if (!n) {
      inputEl?.focus();
      return;
    }
    saving = true;
    dispatch("busy", true);
    try {
      if (kind === "project") {
        await store.projects.createProject({ name: n, areaId });
        showMessage(`项目已创建：${n}`);
      } else {
        await store.areas.createArea({ name: n });
        showMessage(`区域已创建：${n}`);
      }
      dispatch("created");
    } catch (error) {
      console.error("[Things] Create entity failed:", error);
      showMessage("创建失败，已保留输入，请稍后重试。", 7000);
    } finally {
      saving = false;
      dispatch("busy", false);
    }
  }
</script>

<div class="entity-form" on:click|stopPropagation>
  <div class="entity-form__title">{kind === "project" ? "新建项目" : "新建区域"}</div>

  <input
    bind:this={inputEl}
    type="text"
    class="entity-form__input"
    placeholder={kind === "project" ? "项目名称" : "区域名称"}
    bind:value={name}
    disabled={saving}
    on:keydown={(e) => {
      if (e.isComposing || e.keyCode === 229 || saving) return;
      if (e.key === "Enter") submit();
      if (e.key === "Escape") dispatch("cancel");
    }}
  />

  {#if kind === "project"}
    <select class="entity-form__select" bind:value={areaId} disabled={saving}>
      <option value={undefined}>无区域</option>
      {#each areas as area (area.id)}
        <option value={area.id}>{area.name}</option>
      {/each}
    </select>
  {/if}

  <div class="entity-form__actions">
    <button class="entity-form__btn" disabled={saving} on:click={() => dispatch("cancel")}>取消</button>
    <button class="entity-form__btn entity-form__btn--primary" disabled={saving} on:click={submit}>{saving ? "创建中…" : "创建"}</button>
  </div>
</div>

<style lang="scss">
  .entity-form {
    background: var(--things-surface-elevated);
    border: 1px solid var(--things-border);
    box-shadow: var(--things-shadow-card);
    border-radius: var(--things-radius-lg);
    padding: 16px 20px;
    margin: 8px 0;
    display: flex;
    flex-direction: column;
    gap: 10px;

    &__title {
      font-size: 14px;
      font-weight: 600;
      color: var(--b3-theme-on-background);
    }

    &__input,
    &__select {
      width: 100%;
      box-sizing: border-box;
      font: inherit;
      font-size: 14px;
      padding: 8px 11px;
      border: 1px solid var(--things-border);
      border-radius: var(--things-radius-sm);
      outline: none;
      background: var(--b3-theme-background);
      color: var(--b3-theme-on-background);
      transition: border-color var(--things-transition-fast), box-shadow var(--things-transition-fast);

      &:focus {
        border-color: var(--things-accent);
        box-shadow: var(--things-focus-ring);
      }
    }

    &__actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }

    &__btn {
      padding: 7px 16px;
      border: none;
      border-radius: var(--things-radius-sm);
      background: transparent;
      cursor: pointer;
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      color: var(--b3-theme-on-surface);
      transition: background-color var(--things-transition-fast), filter var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }

      &--primary {
        background: var(--things-accent);
        color: var(--things-on-accent);
        font-weight: 600;

        &:hover {
          background: var(--things-accent);
          filter: brightness(1.06);
        }
      }
    }
  }
</style>
