<script lang="ts">
  import { createEventDispatcher } from "svelte";
  import { fade } from "svelte/transition";
  import { popScale, prefersReducedMotion } from "@/utils/motion";
  import type { ViewType } from "@/types";
  import type { StoreManager } from "@/stores";
  import type { AIConfig } from "@/services/aiParser";
  import Icon from "@/icons/Icon.svelte";
  import AIChatCore from "./AIChatCore.svelte";
  import { aiIsSending, startNewAiChat } from "@/stores/aiChat";

  export let store: StoreManager;
  export let currentView: ViewType = "inbox";
  export let currentViewId: string | undefined = undefined;
  export let aiConfig: AIConfig = {
    mode: "siyuan",
    endpoint: "",
    apiKey: "",
    model: "gpt-4o-mini"
  };

  const dispatch = createEventDispatcher();

  function handleClose() {
    if ($aiIsSending) return;
    dispatch("cancel");
  }
</script>

<!-- 遮罩层：半透明白灰 + 模糊，点击关闭 -->
<div class="ai-window-overlay" on:click|self={handleClose} transition:fade={{ duration: prefersReducedMotion() ? 0 : 180 }}>
  <!-- AI 浮窗 -->
  <div class="ai-window" role="dialog" aria-label="AI 任务整理" transition:popScale={{ duration: 210, y: 12, start: 0.965 }}>
    <!-- 头部（固定） -->
    <div class="ai-window__header">
      <div class="ai-window__header-icon">
        <Icon name="iconThingsSparkles" size={18} color="#ffffff" />
      </div>
      <div class="ai-window__header-text">
        <div class="ai-window__title">AI 任务整理</div>
        <div class="ai-window__subtitle">自然语言 → 结构化任务卡片</div>
      </div>
      <button class="ai-window__new-chat" disabled={$aiIsSending} on:click={startNewAiChat} title="开始新会话">新会话</button>
      <button class="ai-window__close" disabled={$aiIsSending} on:click={handleClose} title={$aiIsSending ? '请等待本次整理完成' : '关闭'}><Icon name="iconThingsX" size={16} /></button>
    </div>

    <!-- 内容 + 底部输入栏（由 AIChatCore 内部管理滚动与固定输入栏） -->
    <div class="ai-window__body">
      <AIChatCore
        {store}
        {currentView}
        {currentViewId}
        {aiConfig}
        on:navigate={() => dispatch('cancel')}
      />
    </div>
  </div>
</div>

<style lang="scss">
  .ai-window-overlay {
    // 局部遮罩：覆盖 Things 标签页区域（任务列表之上），不覆盖整个思源窗口
    position: absolute;
    inset: 0;
    z-index: 100;
    background: color-mix(in srgb, var(--b3-theme-surface) 76%, transparent);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 14px clamp(14px, 3vw, 30px);
  }

  .ai-window {
    display: flex;
    flex-direction: column;
    width: 100%;
    max-width: 760px;
    height: min(920px, 100%);
    background: var(--things-surface-elevated);
    border: 1px solid var(--things-border);
    border-radius: var(--things-radius-xl);
    box-shadow: var(--things-shadow-popover);
    overflow: hidden;
    z-index: 105;

    &__header {
      display: flex;
      align-items: center;
      gap: 11px;
      padding: 16px 20px;
      border-bottom: 1px solid var(--things-border-subtle);
      flex-shrink: 0;
    }

    &__header-icon {
      width: 32px;
      height: 32px;
      border-radius: var(--things-radius-sm);
      background: linear-gradient(135deg, var(--things-accent), #6c5ce7);
      box-shadow: 0 4px 12px color-mix(in srgb, var(--things-accent) 28%, transparent);
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    &__header-text {
      flex: 1;
      min-width: 0;
    }

    &__title {
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.015em;
      color: var(--b3-theme-on-background);
      line-height: 1.3;
    }

    &__subtitle {
      margin-top: 2px;
      font-size: 12px;
      color: var(--b3-theme-on-surface-light);
    }

    &__close {
      width: 30px;
      height: 30px;
      border: none;
      border-radius: var(--things-radius-sm);
      background: transparent;
      color: var(--b3-theme-on-surface-light);
      font-size: 18px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);
      flex-shrink: 0;

      &:hover {
        background: var(--things-surface-hover);
        color: var(--b3-theme-on-background);
      }
    }

    &__new-chat {
      padding: 6px 11px;
      border: 1px solid var(--things-border);
      border-radius: var(--things-radius-sm);
      background: var(--b3-theme-background);
      color: var(--b3-theme-on-surface);
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      flex-shrink: 0;
      transition: background-color var(--things-transition-fast), border-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        border-color: var(--things-accent-border);
        background: var(--things-accent-soft);
        color: var(--things-accent-text);
      }
      &:disabled { opacity: 0.5; cursor: default; }
    }

    &__body {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
  }
</style>
