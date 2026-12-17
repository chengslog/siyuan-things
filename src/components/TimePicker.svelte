<script lang="ts">
  import { createEventDispatcher, onMount } from "svelte";

  export let hour: number = 9;
  export let minute: number = 0;

  const dispatch = createEventDispatcher();
  let hourListEl: HTMLElement;
  let minuteListEl: HTMLElement;

  // 小时选项 0-23
  const hourOptions = Array.from({ length: 24 }, (_, i) => i);
  // 分钟选项 0, 5, 10, 15, ..., 55
  const minuteOptions = Array.from({ length: 12 }, (_, i) => i * 5);

  onMount(() => {
    hourListEl?.querySelector(".is-selected")?.scrollIntoView({ block: "center" });
    minuteListEl?.querySelector(".is-selected")?.scrollIntoView({ block: "center" });
  });

  function handleCancel() {
    dispatch("cancel");
  }

  function handleConfirm() {
    dispatch("confirm", { hour, minute });
  }
</script>

<div class="time-picker" on:click|stopPropagation>
  <div class="time-picker__scrolls">
    <div class="time-picker__scroll">
      <div class="time-picker__label">时</div>
      <div class="time-picker__options" bind:this={hourListEl}>
        {#each hourOptions as h}
          <button
            class="time-picker__option"
            class:is-selected={hour === h}
            on:click={() => hour = h}
          >
            {h.toString().padStart(2, '0')}
          </button>
        {/each}
      </div>
    </div>
    <div class="time-picker__separator">:</div>
    <div class="time-picker__scroll">
      <div class="time-picker__label">分</div>
      <div class="time-picker__options" bind:this={minuteListEl}>
        {#each minuteOptions as m}
          <button
            class="time-picker__option"
            class:is-selected={minute === m}
            on:click={() => minute = m}
          >
            {m.toString().padStart(2, '0')}
          </button>
        {/each}
      </div>
    </div>
  </div>
  <div class="time-picker__actions">
    <button class="time-picker__btn" on:click={handleCancel}>取消</button>
    <button class="time-picker__btn time-picker__btn--primary" on:click={handleConfirm}>确定</button>
  </div>
</div>

<style lang="scss">
  .time-picker {
    margin-top: 8px;
    padding-top: 10px;
    border-top: 1px solid var(--things-border-subtle);

    &__scrolls {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      margin-bottom: 12px;
    }

    &__scroll {
      display: flex;
      flex-direction: column;
      align-items: center;
    }

    &__label {
      font-size: 11px;
      color: var(--b3-theme-on-surface-light);
      margin-bottom: 4px;
    }

    &__options {
      height: 124px;
      overflow-y: auto;
      width: 64px;
      border: 1px solid var(--things-border-subtle);
      border-radius: var(--things-radius-sm);
      background: var(--things-surface-subtle);
      scrollbar-width: none;
      &::-webkit-scrollbar {
        display: none;
      }
    }

    &__separator {
      font-size: 24px;
      font-weight: 600;
      padding-bottom: 20px;
    }

    &__option {
      display: block;
      width: 100%;
      padding: 6px;
      border: none;
      background: transparent;
      cursor: pointer;
      font: inherit;
      font-size: 13.5px;
      font-variant-numeric: tabular-nums;
      text-align: center;
      color: var(--b3-theme-on-surface);
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }

      &.is-selected {
        background: var(--things-accent);
        color: var(--things-on-accent);
        font-weight: 600;
      }
    }

    &__actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
    }

    &__btn {
      padding: 6px 15px;
      border: none;
      background: transparent;
      cursor: pointer;
      font: inherit;
      font-size: 13px;
      font-weight: 500;
      color: var(--b3-theme-on-surface);
      border-radius: var(--things-radius-sm);
      transition: background-color var(--things-transition-fast), filter var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }

      &--primary {
        background: var(--things-accent);
        color: var(--things-on-accent);
        font-weight: 600;

        // 显式保持主色背景，避免被通用 hover 覆盖
        &:hover {
          background: var(--things-accent);
          filter: brightness(1.06);
        }
      }
    }
  }
</style>
