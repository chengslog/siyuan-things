<script lang="ts">
  import { createEventDispatcher } from "svelte";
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
  let chatScrolled = false;
</script>

<!-- 右侧常驻 AI 面板（全屏模式 ≥1200px） -->
<div class="ai-panel">
  <div class="ai-panel__inner">
    <!-- 头部 -->
    <div class="ai-panel__header" class:is-scrolled={chatScrolled}>
      <div class="ai-panel__header-icon">
        <Icon name="iconThingsSparkles" size={16} color="#ffffff" />
      </div>
      <div class="ai-panel__header-text">
        <div class="ai-panel__title">AI 任务整理</div>
        <div class="ai-panel__subtitle">自然语言 → 结构化任务卡片</div>
      </div>
      <button class="ai-panel__new-chat" disabled={$aiIsSending} on:click={startNewAiChat} title="开始新会话" aria-label="开始新会话">
        <Icon name="iconThingsAdd" size={15} />
      </button>
      <button class="ai-panel__minimize" on:click={() => dispatch("minimize")} title="最小化 AI 面板" aria-label="最小化 AI 面板">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" /></svg>
      </button>
    </div>

    <!-- 内容 + 底部输入栏 -->
    <div class="ai-panel__body">
      <AIChatCore
        {store}
        {currentView}
        {currentViewId}
        {aiConfig}
        on:scrollstate={(event) => { chatScrolled = !!event.detail?.scrolled; }}
      />
    </div>
  </div>
</div>

<style lang="scss">
  .ai-panel {
    height: 100%;
    margin: 0; // 外边距由 App 外壳的卡片容器负责，避免双重 margin 导致高度不一致
    border-radius: var(--b3-border-radius-b, 12px);
    // 右上角由思源标签宿主裁切，避免两层圆角抗锯齿叠加。
    border-top-right-radius: 0;
    border: 1px solid var(--things-border);
    background: var(--b3-theme-background);
    box-shadow: var(--things-shadow-shell);
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    overflow: hidden;

    &__inner {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      width: 100%;
      margin: 0;
    }

    &__header {
      display: flex;
      align-items: center;
      gap: 11px;
      min-height: var(--things-panel-header-row);
      box-sizing: content-box;
      padding: var(--things-panel-header-top) clamp(16px, 2.2vw, 24px) 12px;
      border-bottom: 1px solid transparent;
      transition: border-color var(--things-transition-fast);
      flex-shrink: 0;

      &.is-scrolled {
        border-bottom-color: var(--things-border-subtle);
      }
    }

    &__header-icon {
      width: 32px;
      height: 32px;
      border-radius: var(--things-radius-sm);
      background: linear-gradient(135deg, var(--things-accent), #6c5ce7);
      box-shadow: 0 4px 12px color-mix(in srgb, var(--things-accent) 26%, transparent);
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
      font-size: 16.5px;
      font-weight: 700;
      letter-spacing: -0.015em;
      color: var(--b3-theme-on-background);
      line-height: 1.25;
    }

    &__subtitle {
      margin-top: 2px;
      font-size: 11.5px;
      line-height: 1.3;
      color: var(--b3-theme-on-surface-light);
    }

    &__new-chat,
    &__minimize {
      width: 30px;
      height: 30px;
      padding: 0;
      border: none;
      border-radius: var(--things-radius-sm);
      background: transparent;
      color: var(--b3-theme-on-surface-light);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-hover);
        color: var(--b3-theme-on-background);
      }

      &:focus-visible {
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }

    &__new-chat {
      :global(.things-icon) { fill: currentColor; }
      &:disabled { opacity: 0.5; cursor: default; }
    }

    &__minimize {
      svg {
        width: 16px;
        height: 16px;
        fill: none;
        stroke: currentColor;
        stroke-width: 2;
        stroke-linecap: round;
      }
    }

    &__body {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
  }
</style>
