<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { getTodayStart, getDaysFromNow } from "@/utils/date";
  import {
    generateRollingCalendar,
    dayStart,
    formatRollingPeriod
  } from "@/utils/calendar";
  import TimePicker from "./TimePicker.svelte";
  import { Icon } from "@/icons";

  export let timestamp: number | undefined = undefined;
  export let showClear: boolean = true;

  const dispatch = createEventDispatcher();

  // 日历状态：从今天起往后推一个月的滚动窗口（不再按“月份 1 号”起整月展示）
  let windowStart = getTodayStart();
  let showTimePicker = false;

  // 时间状态（若已有具体截止时间则回显其时分，纯日期 00:00 默认 18:00 即“今晚”）
  const initialDate = timestamp ? new Date(timestamp) : null;
  const initialHasTime = !!(initialDate && (initialDate.getHours() > 0 || initialDate.getMinutes() > 0));
  let selectedHour = initialHasTime ? initialDate!.getHours() : 18;
  let selectedMinute = initialHasTime ? initialDate!.getMinutes() : 0;

  // 滚动日历数据 + 派生展示
  $: rollingDays = generateRollingCalendar(windowStart, 6);
  $: periodLabel = formatRollingPeriod(windowStart);
  $: todayTs = getTodayStart();
  $: selectedTs = timestamp ? dayStart(timestamp) : -1;
  $: atStart = windowStart <= getTodayStart();

  function handlePrev() {
    const d = new Date(windowStart);
    d.setDate(d.getDate() - 30);
    windowStart = Math.max(d.getTime(), getTodayStart()); // 最早只能回到今天
  }

  function handleNext() {
    const d = new Date(windowStart);
    d.setDate(d.getDate() + 30);
    windowStart = d.getTime();
  }

  function selectDay(day: any) {
    if (day.empty) return;
    timestamp = day.ts;
    dispatch("change", { timestamp });
  }

  function handleQuickOption(option: string) {
    switch (option) {
      case "today":
        timestamp = getTodayStart();
        break;
      case "tomorrow":
        timestamp = getDaysFromNow(1);
        break;
      case "nextWeek":
        timestamp = getDaysFromNow(7);
        break;
      case "clear":
        timestamp = undefined;
        break;
      case "clearReminder":
        if (timestamp) timestamp = dayStart(timestamp);
        break;
    }
    dispatch("change", { timestamp });
    dispatch("close");
  }

  function handleTimeConfirm(e: CustomEvent) {
    const { hour, minute } = e.detail;
    const date = timestamp ? new Date(timestamp) : new Date();
    date.setHours(hour, minute, 0, 0);
    timestamp = date.getTime();
    showTimePicker = false;
    dispatch("change", { timestamp });
    dispatch("close");
  }
</script>

<div class="deadline-picker" on:click|stopPropagation>
  <!-- 今天 -->
  <button class="deadline-picker__option" on:click={() => handleQuickOption("today")}>
    <span class="deadline-picker__icon"><Icon name="iconThingsCalendarLine" size={16} /></span>
    <span class="deadline-picker__label">今天</span>
  </button>

  <!-- 明天 -->
  <button class="deadline-picker__option" on:click={() => handleQuickOption("tomorrow")}>
    <span class="deadline-picker__icon"><Icon name="iconThingsCalendarLine" size={16} /></span>
    <span class="deadline-picker__label">明天</span>
  </button>

  <!-- 下周 -->
  <button class="deadline-picker__option" on:click={() => handleQuickOption("nextWeek")}>
    <span class="deadline-picker__icon"><Icon name="iconThingsCalendarLine" size={16} /></span>
    <span class="deadline-picker__label">下周</span>
  </button>

  <!-- 日历（从今天起往后推一个月的滚动窗口） -->
  <div class="deadline-picker__calendar">
    <div class="deadline-picker__calendar-header">
      <button class="deadline-picker__calendar-nav" disabled={atStart} on:click={handlePrev}>‹</button>
      <span class="deadline-picker__calendar-title">{periodLabel}</span>
      <button class="deadline-picker__calendar-nav" on:click={handleNext}>›</button>
    </div>
    <div class="deadline-picker__calendar-weekdays">
      <span>一</span>
      <span>二</span>
      <span>三</span>
      <span>四</span>
      <span>五</span>
      <span>六</span>
      <span>日</span>
    </div>
    <div class="deadline-picker__calendar-days">
      {#each rollingDays as day}
        {#if day.empty}
          <span class="deadline-picker__calendar-day deadline-picker__calendar-day--empty"></span>
        {:else}
          <button
            class="deadline-picker__calendar-day"
            class:is-today={day.ts === todayTs}
            class:is-selected={day.ts === selectedTs}
            on:click={() => selectDay(day)}
          >
            {day.day}
          </button>
        {/if}
      {/each}
    </div>
  </div>

  <div class="deadline-picker__separator"></div>

  <!-- 添加提醒时间 -->
  <button class="deadline-picker__option" on:click={() => showTimePicker = !showTimePicker}>
    <span class="deadline-picker__icon deadline-picker__icon--deadline"><Icon name="iconThingsBell" size={16} /></span>
    <span class="deadline-picker__label">+添加截止提醒</span>
  </button>

  <!-- 时间选择器 -->
  {#if showTimePicker}
    <TimePicker
      hour={selectedHour}
      minute={selectedMinute}
      on:cancel={() => showTimePicker = false}
      on:confirm={handleTimeConfirm}
    />
  {/if}

  {#if timestamp && new Date(timestamp).getHours() + new Date(timestamp).getMinutes() > 0}
    <button class="deadline-picker__option deadline-picker__option--clear" on:click={() => handleQuickOption("clearReminder")}>
      <span class="deadline-picker__icon"><Icon name="iconThingsX" size={16} /></span>
      <span class="deadline-picker__label">清除截止提醒</span>
    </button>
  {/if}

  <!-- 清除 -->
  {#if showClear && timestamp}
    <div class="deadline-picker__separator"></div>
    <button class="deadline-picker__option deadline-picker__option--clear" on:click={() => handleQuickOption("clear")}>
      <span class="deadline-picker__icon"><Icon name="iconThingsX" size={16} /></span>
      <span class="deadline-picker__label">清除截止日期</span>
    </button>
  {/if}
</div>

<style lang="scss">
  .deadline-picker {
    width: 280px;

    &__option {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 8px 10px;
      border: none;
      background: transparent;
      cursor: pointer;
      font: inherit;
      font-size: 13px;
      text-align: left;
      color: var(--b3-theme-on-surface);
      border-radius: var(--things-radius-sm);
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }

      &--clear {
        color: var(--b3-theme-on-surface-light);

        &:hover {
          color: var(--things-danger);
          background: var(--things-danger-soft);
        }
      }
    }

    &__icon {
      width: 20px;
      text-align: center;

      // 截止提醒铃铛：红色（与任务卡截止提醒胶囊同义）
      &--deadline {
        color: var(--things-danger);
      }
    }

    &__label {
      flex: 1;
    }

    &__separator {
      height: 1px;
      background: var(--things-border-subtle);
      margin: 5px 0;
    }

    &__calendar {
      margin: 8px 0;
    }

    &__calendar-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 0;
      margin-bottom: 8px;
    }

    &__calendar-title {
      font-size: 13px;
      font-weight: 500;
    }

    &__calendar-nav {
      width: 28px;
      height: 28px;
      border: none;
      background: transparent;
      cursor: pointer;
      font-size: 18px;
      color: var(--b3-theme-on-surface);
      border-radius: 4px;
      display: flex;
      align-items: center;
      justify-content: center;

      &:hover {
        background: var(--b3-theme-surface-light);
      }

      &:disabled {
        opacity: 0.3;
        cursor: default;

        &:hover {
          background: transparent;
        }
      }
    }

    &__calendar-weekdays {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 2px;
      margin-bottom: 4px;

      span {
        text-align: center;
        font-size: 11px;
        color: var(--b3-theme-on-surface-light);
        padding: 4px;
      }
    }

    &__calendar-days {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 2px;
    }

    &__calendar-day {
      width: 32px;
      height: 32px;
      border: none;
      background: transparent;
      cursor: pointer;
      font: inherit;
      font-size: 12.5px;
      font-variant-numeric: tabular-nums;
      color: var(--b3-theme-on-surface);
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto;
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
      }

      &.is-today {
        font-weight: 600;
        color: var(--things-accent-text);
        box-shadow: inset 0 0 0 1px var(--things-accent-border-strong);
      }

      &.is-selected {
        background: var(--things-accent);
        color: var(--things-on-accent);
        font-weight: 600;
        box-shadow: none;
      }

      &--empty {
        visibility: hidden;
        pointer-events: none;
      }
    }
  }
</style>
