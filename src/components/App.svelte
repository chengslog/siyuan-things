<script lang="ts">
  import { onMount, onDestroy, setContext } from "svelte";
  import TaskList from "./TaskList.svelte";
  import AIPanel from "./AIPanel.svelte";
  import AICreator from "./AICreator.svelte";
  import type { ViewType } from "@/types";
  import type { StoreManager } from "@/stores";
  import type { AIConfig } from "@/services/aiParser";
  import { readAISettings } from "@/utils/aiSettings";
  import { initAiChat } from "@/stores/aiChat";

  export let store: StoreManager;
  export let plugin: any;
  export let view: ViewType = "today";
  export let viewId: string | undefined = undefined;
  export let searchQuery: string = "";
  export let aiEnabled: boolean = true;

  setContext("store", store);
  setContext("plugin", plugin);
  initAiChat(store);

  // ========== 空间计算 ==========
  // ThingsAvailableWidth = 标签页容器实际宽度（思源两侧 dock 开合都会反映到这里）
  const DIVIDER_WIDTH = 6;
  const AI_WIDTH_KEY = 'siyuan-things:ai-panel-width';
  let rootEl: HTMLElement;
  let thingsWidth = 0;
  let viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1200;

  // 左侧 Dock 已从 thingsWidth 中扣除。空间不足时优先保留任务列表。
  $: taskListMinWidth = Math.max(320, Math.round(viewportWidth * 0.25));
  const aiPanelMinWidth = 320;
  $: canShowPanel = aiEnabled &&
    thingsWidth >= taskListMinWidth + aiPanelMinWidth + DIVIDER_WIDTH;
  let aiPanelMinimized = false;
  $: aiState = canShowPanel && !aiPanelMinimized
    ? 'full'
    : thingsWidth >= taskListMinWidth
      ? 'button'
      : 'secondary';
  $: aiPanelRestorable = aiPanelMinimized && canShowPanel;

  function minimizeAIPanel() {
    aiPanelMinimized = true;
  }

  function restoreAIPanel() {
    aiPanelMinimized = false;
  }

  // ========== 二级页面：侧边栏一级、任务列表二级 ==========
  let navOpened = false; // 用户在二级模式下是否点过侧边栏导航

  function onNavigate() {
    if (aiState === 'secondary') {
      navOpened = true;
    }
  }

  $: taskListVisible = aiState !== 'secondary' || navOpened;

  // 离开二级模式时重置，下次进入重新隐藏
  $: if (aiState !== 'secondary' && navOpened) {
    navOpened = false;
  }

  // ========== 分隔条 2（TaskList ↔ AIChatCore）拖动 ==========
  // 手动宽度只在当前设备记忆，0 表示随容器自适应。
  let aiPanelWidth = 0;
  function savePanelWidth() {
    try {
      if (aiPanelWidth) localStorage.setItem(AI_WIDTH_KEY, String(Math.round(aiPanelWidth)));
      else localStorage.removeItem(AI_WIDTH_KEY);
    } catch { /* 存储不可用时保留本次调整。 */ }
  }
  let dividerStartX = 0;
  let dividerStartWidth = 0;
  let isDraggingDivider = false;

  $: availableWidth = thingsWidth - DIVIDER_WIDTH;
  $: preferredPanelWidth = aiPanelWidth || Math.min(420, Math.round(availableWidth * 0.30));
  $: effectivePanelWidth = aiState === 'full'
    ? Math.max(aiPanelMinWidth, Math.min(preferredPanelWidth, availableWidth - taskListMinWidth))
    : 0;

  function onDividerDown(e: MouseEvent) {
    if (e.button !== 0 || aiState !== 'full') return;
    e.preventDefault();
    isDraggingDivider = true;
    dividerStartX = e.clientX;
    dividerStartWidth = effectivePanelWidth;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onDividerMove);
    document.addEventListener('mouseup', onDividerUp);
    window.addEventListener('blur', onDividerUp);
  }

  function onDividerMove(e: MouseEvent) {
    if (!isDraggingDivider) return;
    const dx = dividerStartX - e.clientX;
    let w = dividerStartWidth + dx;
    w = Math.max(aiPanelMinWidth, Math.min(w, thingsWidth - taskListMinWidth - DIVIDER_WIDTH));
    aiPanelWidth = w;
  }

  function onDividerUp() {
    if (!isDraggingDivider) return;
    isDraggingDivider = false;
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.removeEventListener('mousemove', onDividerMove);
    document.removeEventListener('mouseup', onDividerUp);
    window.removeEventListener('blur', onDividerUp);
    savePanelWidth();
  }

  function onDividerDblClick() {
    aiPanelWidth = 0;
    savePanelWidth();
  }

  let resizeObserver: ResizeObserver | null = null;

  function measureWidth() {
    if (!rootEl) return;
    plugin?.preserveThingsNavigation?.(rootEl, taskListMinWidth);
    let w = rootEl.clientWidth;
    if (!w) {
      let p = rootEl.parentElement;
      while (p && !w) {
        w = p.clientWidth;
        p = p.parentElement;
      }
    }
    if (!w) w = window.innerWidth;
    if (Math.abs(w - thingsWidth) > 1) {
      thingsWidth = w;
    }
  }

  function handleWindowResize() {
    viewportWidth = window.innerWidth;
    requestAnimationFrame(measureWidth);
  }

  function handleAIConfigChange() {
    aiConfig = getAIConfig();
  }

  onMount(() => {
    try {
      const saved = Number(localStorage.getItem(AI_WIDTH_KEY));
      if (Number.isFinite(saved) && saved >= aiPanelMinWidth) aiPanelWidth = saved;
    } catch { /* 使用自动宽度。 */ }
    if (rootEl) {
      measureWidth();
      requestAnimationFrame(measureWidth);
      setTimeout(measureWidth, 100);
      setTimeout(measureWidth, 500);
      resizeObserver = new ResizeObserver(() => measureWidth());
      resizeObserver.observe(rootEl);
    }
    window.addEventListener("resize", handleWindowResize);
    window.addEventListener("things-open-ai", handleOpenAI as EventListener);
    window.addEventListener("things-navigate", onNavigate as EventListener);
    window.addEventListener("things-ai-config-change", handleAIConfigChange);
  });

  onDestroy(() => {
    onDividerUp();
    plugin?.releaseThingsNavigation?.(rootEl);
    resizeObserver?.disconnect();
    window.removeEventListener("resize", handleWindowResize);
    window.removeEventListener("things-open-ai", handleOpenAI as EventListener);
    window.removeEventListener("things-navigate", onNavigate as EventListener);
    window.removeEventListener("things-ai-config-change", handleAIConfigChange);
  });

  // 诊断日志
  $: console.log(
    "[Things Layout] thingsWidth:", thingsWidth,
    "viewport:", viewportWidth,
    "taskMin:", taskListMinWidth,
    "state:", aiState,
    "visible:", taskListVisible
  );

  // ========== 全局 AI Workspace（浮窗） ==========
  let aiWindowOpen = false;
  let aiWindowDest: { destView?: ViewType; destViewId?: string } = {};

  function handleOpenAI(e: CustomEvent) {
    if (!aiEnabled) return;
    const detail = e.detail || {};
    aiWindowDest = detail;
    aiWindowOpen = true;
  }

  function handleCloseAI() {
    aiWindowOpen = false;
    aiWindowDest = {};
  }

  $: if (!aiEnabled && aiWindowOpen) {
    handleCloseAI();
  }

  // ========== AI 配置 ==========
  function getAIConfig(): AIConfig { return readAISettings(plugin?.settingUtils); }
  let aiConfig = getAIConfig();

  // 二级模式顶部条显示可读中文视图名称
  function getSecondaryTitle(v: ViewType, id?: string): string {
    const labels: Record<string, string> = {
      inbox: "收件箱",
      today: "今天",
      upcoming: "计划",
      anytime: "随时",
      someday: "某天",
      log: "日志",
      projects: "项目",
      areas: "区域",
      tags: "标签",
      search: "快速查找",
    };
    if (v === "project" && id) return store.projects.get(id)?.name || "项目";
    if (v === "area" && id) return store.areas.get(id)?.name || "区域";
    if (v === "tag" && id) return store.tags.get(id)?.name || "标签";
    return labels[v] || "Things";
  }

  $: secondaryTitle = getSecondaryTitle(view, viewId);
</script>

<div class="app-shell" bind:this={rootEl} class:is-full={aiState === 'full'}>
  <!-- 主任务卡片区（二级模式下默认隐藏，点侧边栏导航后展示） -->
  {#if taskListVisible}
    <div class="app-shell__main-card">
      {#if aiState === 'secondary'}
        <div class="app-shell__secondary-bar">
          <button class="app-shell__secondary-back" on:click={() => navOpened = false} title="收起任务列表，回到侧边栏">
            ← 返回
          </button>
          <span class="app-shell__secondary-title">{secondaryTitle}</span>
        </div>
      {/if}
      <TaskList
        {view}
        {viewId}
        {searchQuery}
        {store}
        aiMode={aiState === 'full' ? 'full' : 'button'}
        {aiEnabled}
        {aiPanelRestorable}
        hideFabs={aiWindowOpen}
        on:restoreAiPanel={restoreAIPanel}
      />
    </div>
  {:else}
    <!-- 二级模式收起态：侧边栏（思源 dock）为一级页面 -->
    <div class="app-shell__secondary-placeholder">
      <svg><use xlink:href="#iconThings" /></svg>
      <p>任务区已收起</p>
      <p class="app-shell__secondary-hint">请在左侧停靠栏选择视图</p>
    </div>
  {/if}

  <!-- 分隔条 2（仅 FULL 状态） -->
  {#if aiEnabled && aiState === 'full'}
    <div
      class="app-shell__divider"
      class:is-dragging={isDraggingDivider}
      on:mousedown={onDividerDown}
      on:dblclick={onDividerDblClick}
      title="拖动调整 AI 面板宽度，双击恢复自动宽度"
    ></div>
  {/if}

  <!-- AI 面板卡片区（仅 FULL 状态） -->
  {#if aiEnabled && aiState === 'full'}
    <div class="app-shell__ai-card" style="width: {effectivePanelWidth}px">
      <AIPanel
        {store}
        currentView={view}
        currentViewId={viewId}
        {aiConfig}
        on:minimize={minimizeAIPanel}
      />
    </div>
  {/if}

  <!-- 全局 AI Workspace -->
  {#if aiEnabled && aiWindowOpen}
    <AICreator
      {store}
      currentView={aiWindowDest.destView || view}
      currentViewId={aiWindowDest.destViewId || viewId}
      {aiConfig}
      on:cancel={handleCloseAI}
      on:done={handleCloseAI}
    />
  {/if}
</div>

<style lang="scss">
  .app-shell {
    display: grid;
    height: 100%;
    width: 100%;
    overflow: hidden;
    position: relative; // AI 浮窗遮罩以其为定位上下文（任务列表之上，而非全局）
    background: transparent;
    font-family: var(--b3-font-family);

    grid-template-columns: 1fr;

    &.is-full {
      grid-template-columns: 1fr auto auto;
    }

    // ===== 主任务卡片区 =====
    &__main-card {
      margin: 0;
      border-radius: var(--b3-border-radius-b, 12px);
      border: 1px solid var(--things-border);
      background: var(--b3-theme-background);
      box-shadow: var(--things-shadow-shell);
      box-sizing: border-box;
      position: relative;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      height: 100%;
    }

    // 思源标签宿主负责页面顶部的外侧圆角。与宿主重合的角保持直角，
    // 由宿主做唯一一次裁切；卡片内部和底部仍保留自己的圆角。
    &:not(.is-full) &__main-card,
    &:not(.is-full) &__secondary-placeholder {
      border-top-left-radius: 0;
      border-top-right-radius: 0;
    }

    &.is-full &__main-card {
      border-top-left-radius: 0;
    }

    // ===== 二级模式：收起提示 =====
    &__secondary-placeholder {
      margin: 0;
      border-radius: var(--b3-border-radius-b, 12px);
      border: 1px solid var(--things-border);
      background: var(--b3-theme-background);
      box-shadow: var(--things-shadow-shell);
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 10px;
      color: var(--b3-theme-on-surface-light);
      font-size: 13.5px;
      height: 100%;

      svg {
        width: 40px;
        height: 40px;
        color: var(--things-accent);
        opacity: 0.72;
      }

      p {
        margin: 0;
      }
    }

    &__secondary-hint {
      font-size: 12px;
      opacity: 0.85;
    }

    // ===== 二级模式：顶部返回条 =====
    &__secondary-bar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--things-border-subtle);
      background: var(--things-surface-subtle);
      flex-shrink: 0;
    }

    &__secondary-back {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 5px 10px;
      border: 1px solid var(--things-border-subtle);
      border-radius: var(--things-radius-sm);
      background: var(--b3-theme-background);
      color: var(--b3-theme-on-surface);
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition:
        background-color var(--things-transition-fast),
        border-color var(--things-transition-fast),
        color var(--things-transition-fast);

      &:hover {
        border-color: var(--things-accent-border);
        background: var(--things-accent-soft);
        color: var(--things-accent-text);
      }

      &:focus-visible {
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }

    &__secondary-title {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--b3-theme-on-background);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    // ===== 分隔条 2 =====
    &__divider {
      width: 6px;
      margin: 0;
      cursor: col-resize;
      background: transparent;
      transition: background-color var(--things-transition-fast);
      position: relative;
      flex-shrink: 0;

      &::after {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        height: 48px;
        width: 3px;
        border-radius: var(--things-radius-pill);
        transform: translate(-50%, -50%);
        background: transparent;
        transition: width var(--things-transition-fast), height var(--things-transition-fast), background-color var(--things-transition-fast), opacity var(--things-transition-fast);
        opacity: 0;
      }

      &:hover::after,
      &.is-dragging::after {
        background: var(--things-accent);
        width: 3px;
        height: 72px;
        opacity: 0.68;
      }
    }

    // ===== AI 面板卡片区 =====
    &__ai-card {
      margin: 0;
      min-width: 0;
      min-height: 0;
      height: 100%;
      display: flex;
      flex-direction: column;
    }
  }
</style>
