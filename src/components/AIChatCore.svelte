<script lang="ts">
  import { createEventDispatcher, onMount, onDestroy, tick } from "svelte";
  import { cardCollapse, popScale, prefersReducedMotion, thingsFlip } from "@/utils/motion";
  import type { ViewType } from "@/types";
  import type { StoreManager } from "@/stores";
  import { THINKING_LEVELS, type AIConfig } from "@/services/aiParser";
  import {
    aiRounds,
    aiInputText,
    aiSelectedModel,
    aiThinkingLevel,
    aiIsSending,
    sendAiMessage,
    markAiTaskAdopted,
    updateAiTaskDraft,
    parsedToPrefill,
    confirmAiOperation,
    cancelAiOperation,
    aiComposerContexts,
    addAiComposerContext,
    removeAiComposerContext,
    type AIComposerContext,
  } from "@/stores/aiChat";
  import Icon from "@/icons/Icon.svelte";
  import TaskCard from "./TaskCard.svelte";
  import { getTaskDestination } from "@/utils/taskDestination";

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

  // ========== 本地 UI 状态（会话数据在共享 store 中） ==========
  let textareaEl: HTMLTextAreaElement;
  let contentEl: HTMLElement;
  let contentResizeObserver: ResizeObserver | undefined;
  let contentMutationObserver: MutationObserver | undefined;
  let followScrollFrame: number | undefined;
  let autoFollowLatest = true;
  let showModelPicker = false;
  let showThinkingPicker = false;
  let closingTaskKeys = new Set<string>();
  const taskItemEls = new Map<string, HTMLElement>();
  const closingTimers = new Set<ReturnType<typeof setTimeout>>();
  let clockNow = Date.now();

  function trackTaskItem(node: HTMLElement, key: string) {
    let currentKey = key;
    taskItemEls.set(currentKey, node);
    return {
      update(nextKey: string) {
        if (nextKey !== currentKey) {
          if (taskItemEls.get(currentKey) === node) taskItemEls.delete(currentKey);
          currentKey = nextKey;
          taskItemEls.set(currentKey, node);
        }
      },
      destroy() {
        if (taskItemEls.get(currentKey) === node) taskItemEls.delete(currentKey);
      },
    };
  }
  let clockTimer: ReturnType<typeof setInterval> | undefined;
  let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
  let copyFeedback: { key: string; status: 'copied' | 'failed' } | null = null;
  let inputDropActive = false;
  const AI_CONTEXT_MIME = 'application/x-siyuan-things-context';
  const AI_CONTEXT_DROP_EVENT = 'things-ai-context-drop';

  interface AIModelOption {
    value: string;
    modelName: string;
    label: string;
    providerId: string;
    providerName: string;
  }

  function getAvailableModels(config: AIConfig): AIModelOption[] {
    if (config.mode !== 'siyuan') {
      if (config.model || config.mode === 'chatgpt' || config.mode === 'codex') {
        return [{ value: config.model, modelName: config.model,
          label: config.model || '沿用账号默认模型', providerId: config.mode,
          providerName: config.mode === 'chatgpt' ? 'ChatGPT' : config.mode === 'codex' ? 'Codex 本机登录' : '自定义服务' }];
      }
      return [];
    }
    // siyuan 模式：从思源配置读取
    try {
      const siyuanConfig = (window as any).siyuan?.config;
      if (siyuanConfig?.ai?.providers) {
        const models: AIModelOption[] = [];
        const configuredModelId = String(siyuanConfig.ai.agent?.modelId || '');
        for (const provider of siyuanConfig.ai.providers) {
          if (provider.enabled && provider.models) {
            for (const model of provider.models) {
              if (model.enabled) {
                const option = {
                  value: String(model.id || model.name),
                  modelName: String(model.name || model.id),
                  label: String(model.displayName || model.name || model.id),
                  providerId: String(provider.id || provider.name || 'provider'),
                  providerName: String(provider.name || provider.displayName || provider.id || 'AI 服务'),
                };
                if (configuredModelId && (model.id === configuredModelId || model.name === configuredModelId)) {
                  models.unshift(option);
                } else {
                  models.push(option);
                }
              }
            }
          }
        }
        return models;
      }
    } catch (e) {
      console.error('[AIChatCore] Failed to get models:', e);
    }
    return [];
  }

  function groupModels(models: AIModelOption[]) {
    const groups = new Map<string, { id: string; name: string; models: AIModelOption[] }>();
    for (const model of models) {
      let group = groups.get(model.providerId);
      if (!group) {
        group = { id: model.providerId, name: model.providerName, models: [] };
        groups.set(model.providerId, group);
      }
      group.models.push(model);
    }
    return Array.from(groups.values());
  }

  // 注意：availableModels 必须声明在使用它的响应式语句之前（响应式按声明顺序执行）
  $: availableModels = getAvailableModels(aiConfig);
  $: modelGroups = groupModels(availableModels);

  $: rounds = $aiRounds;
  $: hasAnyRound = $aiRounds.length > 0;
  // 当前思考区只显示最新轮次；已完成的回复和任务结果按会话历史保留。
  $: latestRoundId = rounds[rounds.length - 1]?.id;
  $: inputText = $aiInputText;
  $: selectedModel = $aiSelectedModel || aiConfig.model;
  $: selectedModelOption = availableModels.find(
    (model) => model.value === selectedModel || model.modelName === selectedModel,
  ) || availableModels[0];
  $: thinkingLevel = $aiThinkingLevel;
  $: isSending = $aiIsSending;

  function handleContextDragOver(event: DragEvent) {
    if (!event.dataTransfer?.types.includes(AI_CONTEXT_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    inputDropActive = true;
  }

  function handleContextDrop(event: DragEvent) {
    event.preventDefault();
    inputDropActive = false;
    try {
      const context = JSON.parse(event.dataTransfer?.getData(AI_CONTEXT_MIME) || '') as AIComposerContext;
      acceptContextDrop(context);
    } catch {
      // 忽略来自其他应用的普通拖拽内容。
    }
  }

  function acceptContextDrop(context: AIComposerContext) {
    const allowedViews = ['inbox', 'today', 'upcoming', 'anytime', 'someday', 'log'];
    const valid = context?.label && context?.value && (
      (context.kind === 'view' && allowedViews.includes(context.value)) ||
      (context.kind === 'project' && !!context.id && !!store.projects.get(context.id)) ||
      (context.kind === 'area' && !!context.id && !!store.areas.get(context.id)) ||
      (context.kind === 'tag' && !!context.id && !!store.tags.get(context.id))
    );
    if (!valid) return;
    addAiComposerContext(context);
    tick().then(() => textareaEl?.focus());
  }

  function handleUnifiedContextDrop(event: Event) {
    inputDropActive = false;
    const context = (event as CustomEvent<{ context?: AIComposerContext }>).detail?.context;
    if (context) acceptContextDrop(context);
  }

  function handleContextDragLeave(event: DragEvent) {
    const container = event.currentTarget as HTMLElement;
    if (!container.contains(event.relatedTarget as Node | null)) inputDropActive = false;
  }

  function contextIcon(context: AIComposerContext): string {
    if (context.kind === 'project') return 'iconThingsProject';
    if (context.kind === 'area') return 'iconThingsArea';
    if (context.kind === 'tag') return 'iconThingsTagColor';
    const icons: Record<string, string> = {
      inbox: 'iconThingsInbox',
      today: 'iconThingsToday',
      upcoming: 'iconThingsCalendar',
      anytime: 'iconThingsAnytime',
      someday: 'iconThingsSomeday',
      log: 'iconThingsLog',
    };
    return icons[context.value] || 'iconThingsInbox';
  }

  // 配置来源或模型列表变化时，不能继续沿用上一来源的模型。
  $: {
    const currentModel = $aiSelectedModel;
    const currentStillAvailable = availableModels.some(
      (model) => model.value === currentModel || model.modelName === currentModel,
    );
    if (!currentStillAvailable) {
      aiSelectedModel.set(availableModels[0]?.value || '');
    }
  }

  // ========== 示例 prompts ==========
  const examplePrompts = [
    '明天上午 9 点开产品评审会，帮我拆分准备事项',
    '我今天有哪些任务？',
    '帮我找出重复任务，并建议保留哪些',
  ];

  function fillExample(p: string) {
    aiInputText.set(p);
    tick().then(() => {
      textareaEl?.focus();
      autoGrow();
    });
  }

  // 输入框自动增高（上限 100px）
  function autoGrow() {
    if (!textareaEl) return;
    textareaEl.style.height = 'auto';
    textareaEl.style.height = Math.min(textareaEl.scrollHeight, 100) + 'px';
  }

  function isNearLatest(): boolean {
    if (!contentEl) return true;
    return contentEl.scrollHeight - contentEl.scrollTop - contentEl.clientHeight <= 56;
  }

  let lastScrollState = false;
  $: if (!hasAnyRound && lastScrollState) {
    lastScrollState = false;
    dispatch('scrollstate', { scrolled: false });
  }

  function handleContentScroll() {
    autoFollowLatest = isNearLatest();
    const scrolled = !!contentEl && contentEl.scrollTop > 6;
    if (scrolled !== lastScrollState) {
      lastScrollState = scrolled;
      dispatch('scrollstate', { scrolled });
    }
  }

  function scheduleFollowLatest() {
    if (!autoFollowLatest || !contentEl) return;
    if (followScrollFrame !== undefined) cancelAnimationFrame(followScrollFrame);
    followScrollFrame = requestAnimationFrame(() => {
      followScrollFrame = undefined;
      if (autoFollowLatest && contentEl) {
        contentEl.scrollTo({ top: contentEl.scrollHeight, behavior: 'auto' });
      }
    });
  }

  function observeConversationBlocks() {
    if (!contentEl || !contentResizeObserver) return;
    Array.from(contentEl.children).forEach((child) => contentResizeObserver?.observe(child));
  }

  async function scrollToLatest(behavior: ScrollBehavior = 'auto', force = true) {
    if (force) autoFollowLatest = true;
    await tick();
    requestAnimationFrame(() => {
      if (autoFollowLatest && contentEl) {
        contentEl.scrollTo({ top: contentEl.scrollHeight, behavior });
      }
    });
  }

  // ========== 发送 ==========
  async function handleSend() {
    const text = $aiInputText.trim();
    if (!text || $aiIsSending) {
      return;
    }
    // 命令式地在发送开始/完成各滚动一次，不订阅流式 store，避免此前的响应式滚动死循环。
    const sending = sendAiMessage(text, aiConfig, { view: currentView, viewId: currentViewId });
    await scrollToLatest('auto');
    await sending;
    await scrollToLatest('auto', false);
    tick().then(() => {
      autoGrow();
      textareaEl?.focus();
    });
  }

  // TaskCard 已按手动新建的完整流程保存，这里按真实卡片高度平滑左滑收起，再切入已添加摘要。
  function handleTaskCreated(round: any, index: number, e: CustomEvent) {
    const key = `${round.id}:${index}`;
    const taskId = e.detail?.task?.id;
    if (prefersReducedMotion()) {
      markAiTaskAdopted(round, index, taskId);
      return;
    }
    const itemEl = taskItemEls.get(key);
    if (itemEl) {
      itemEl.style.height = `${itemEl.offsetHeight}px`;
      void itemEl.offsetHeight;
    }
    closingTaskKeys = new Set(closingTaskKeys).add(key);
    const timer = window.setTimeout(() => {
      closingTimers.delete(timer);
      markAiTaskAdopted(round, index, taskId);
      const next = new Set(closingTaskKeys);
      next.delete(key);
      closingTaskKeys = next;
    }, 250);
    closingTimers.add(timer);
  }

  // AI 卡片添加成功后的页面内位置提示。任务可能同时属于多个侧边栏视图，
  // 按产品约定只展示一个主位置：项目 > 区域 > 时间/状态视图 > 收件箱。
  function addedDestination(round: any, index: number): { label: string; icon: string } {
    const taskId = round.createdTaskIds?.[index];
    const task = taskId ? store.tasks.get(taskId) : undefined;
    if (!task) return { label: '任务已添加', icon: 'iconThingsCheck' };
    return getTaskDestination(task, {
      projectName: (id) => store.projects.get(id)?.name,
      areaName: (id) => store.areas.get(id)?.name,
    });
  }

  async function handleClarificationChoice(round: any, choice: 'create' | 'search') {
    if ($aiIsSending || round.clarificationChoice) return;
    aiRounds.update((items) => items.map((item) => (
      item.id === round.id ? { ...item, clarificationChoice: choice } : item
    )));
    const originalText = String(round.userText || '').trim();
    const text = choice === 'create'
      ? `原问题：${originalText}\n\n用户已明确选择“创建任务”。请按创建意图处理原问题，不要查询现有任务。`
      : `原问题：${originalText}\n\n用户已明确选择“查询任务”。请按查询意图处理原问题，不要创建新任务。`;
    const sending = sendAiMessage(text, aiConfig, { view: currentView, viewId: currentViewId });
    await scrollToLatest('auto');
    await sending;
    await scrollToLatest('auto', false);
    tick().then(() => textareaEl?.focus());
  }

  function timestampParts(timestamp?: number): { date?: string; time?: string } {
    if (!timestamp) return {};
    const d = new Date(timestamp);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const hasTime = d.getHours() !== 0 || d.getMinutes() !== 0;
    return {
      date,
      time: hasTime ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : undefined,
    };
  }

  function handleDraftChange(round: any, index: number, e: CustomEvent) {
    // 创建成功后 TaskCard 会清空自身表单；收缩动画期间不能让这次内部重置覆盖 AI 结果标题。
    if (closingTaskKeys.has(`${round.id}:${index}`) || round.adopted.has(index)) return;
    const draft = e.detail?.draft || {};
    const start = timestampParts(draft.startDate);
    const deadline = timestampParts(draft.deadline);
    const project = draft.projectId ? store.projects.get(draft.projectId) : undefined;
    const area = draft.areaId ? store.areas.get(draft.areaId) : undefined;
    const heading = project?.headings.find((h) => h.id === draft.headingId);
    updateAiTaskDraft(round, index, {
      title: draft.title || '',
      notes: draft.notes || undefined,
      checklist: draft.checklist || [],
      startDate: start.date,
      startTime: start.time,
      deadline: deadline.date,
      deadlineTime: deadline.time,
      someday: draft.someday === true,
      repeatRule: draft.repeatRule,
      project: project?.name,
      area: area?.name,
      heading: heading?.title,
      status: round.parsedTasks[index]?.status,
      tags: (draft.tags || []).map((id: string) => store.tags.get(id)?.name).filter(Boolean),
    });
  }

  function roundStatusText(round: any): string {
    if (round.mode === 'search') {
      if (round.phase === 'thinking') return 'AI 正在检索任务...';
      if (round.phase === 'organizing') return '正在整理查询结果...';
      if (round.phase === 'error') return '查询失败';
      return '查询完成';
    }
    if (round.mode === 'action' || round.mode === 'answer') {
      if (round.phase === 'done') return round.pendingOperation ? '等待确认' : '处理完成';
    }
    if (round.phase === 'thinking' && !round.reasoning) return '正在连接模型...';
    if (round.phase === 'thinking') return '正在理解任务...';
    if (round.phase === 'organizing') return '正在生成任务卡...';
    if (round.phase === 'done') return `已为你整理好 ${round.parsedTasks.length} 个任务`;
    if (round.phase === 'error') return '整理失败';
    return '';
  }

  function assistantLeadText(round: any): string {
    if (round.phase === 'error') return '';
    if (round.mode === 'search') {
      if (round.phase === 'done') return '查询完成，我把结果整理在下面了。';
      return '好的，我来检索并整理相关任务。';
    }
    // 普通问答和任务操作的最终消息由下方 answer-card 统一承载；
    // 处理完成后不再在思考卡内重复渲染同一条 assistantMessage。
    if (round.mode === 'action' || round.mode === 'answer') {
      return round.phase === 'done' ? '' : '好的，我正在理解并处理。';
    }
    return round.assistantMessage || '可以，我会帮你整理成清晰的任务。';
  }

  function friendlyErrorText(round: any): string {
    const message = String(round.errorMsg || 'AI 服务调用失败，请稍后重试。');
    if (!availableModels?.length && aiConfig.mode === 'siyuan') {
      return '当前没有可用模型，请先在思源 AI 设置中启用并配置模型后重试。';
    }
    const modelMatch = message.match(/model['“\s]*([^'”\s]+)['”\s]* does not exist/i);
    if (/model_not_found|does not exist or you do not have access/i.test(message)) {
      const configuredModel = modelMatch?.[1] || $aiSelectedModel || availableModels?.[0]?.value;
      return configuredModel
        ? `模型“${configuredModel}”不存在或当前账号无权访问，请选择一个可用模型后重试。`
        : '当前没有可用模型，请先配置模型后重试。';
    }
    if (/\b404\b/.test(message)) return 'AI 服务地址或模型配置无效（404），请检查模型设置后重试。';
    return message.replace(/^AI\s*服务调用失败[:：]?\s*/i, '');
  }

  function taskDraftCopyText(task: any, index: number): string {
    const details = [
      task.project && `项目：${task.project}`,
      task.area && `区域：${task.area}`,
      task.heading && `分组：${task.heading}`,
      task.startDate && `开始：${task.startDate}${task.startTime ? ` ${task.startTime}` : ''}`,
      task.deadline && `截止：${task.deadline}${task.deadlineTime ? ` ${task.deadlineTime}` : ''}`,
      task.someday && '时间：某天',
      task.repeatRule && `重复：${task.repeatRule}`,
      task.tags?.length && `标签：${task.tags.join('、')}`,
      task.notes && `备注：${task.notes}`,
    ].filter(Boolean) as string[];
    const checklist = task.checklist?.length
      ? ['检查清单：', ...task.checklist.map((item: string) => `- ${item}`)]
      : [];
    return [`${index + 1}. ${task.title}`, ...details.map((line) => `   ${line}`), ...checklist.map((line) => `   ${line}`)].join('\n');
  }

  function assistantCopyText(round: any): string {
    if (round.phase === 'error') return friendlyErrorText(round);
    if (round.mode === 'search') {
      const results = round.searchResults || [];
      return [
        round.assistantMessage || '查询完成，我把结果整理在下面了。',
        results.length ? '查询结果：' : '没有找到匹配的任务。',
        ...results.map((task: any, index: number) => `${index + 1}. ${task.title}（${taskLocation(task)}）`),
      ].filter(Boolean).join('\n');
    }
    if (round.mode === 'action' || round.mode === 'answer') {
      const operation = round.pendingOperation;
      const operationLines = operation ? [
        `${operation.type === 'delete' ? '待确认删除' : '待确认修改'}：${operation.targetIds.length} 个任务`,
        ...(operation.type === 'delete'
          ? operation.targetIds.map((id: string) => `- ${store.tasks.get(id)?.title || id}`)
          : Object.entries(operation.changes || {}).map(([field, value]) => `- ${field}：${String(value)}`)),
      ] : [];
      return [round.assistantMessage, ...operationLines].filter(Boolean).join('\n');
    }
    return [
      round.assistantMessage || '可以，我会帮你整理成清晰的任务。',
      round.parsedTasks.length ? '整理结果：' : '',
      ...round.parsedTasks.map((task: any, index: number) => taskDraftCopyText(task, index)),
    ].filter(Boolean).join('\n\n');
  }

  async function writeClipboardText(text: string) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // 部分思源 WebView 暴露了 Clipboard API，但会因权限拒绝写入；继续使用兼容方案。
      }
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const copied = document.execCommand('copy');
    textarea.remove();
    if (!copied) throw new Error('copy failed');
  }

  async function copyMessage(key: string, text: string) {
    if (!text.trim()) return;
    if (copyResetTimer) clearTimeout(copyResetTimer);
    try {
      await writeClipboardText(text);
      copyFeedback = { key, status: 'copied' };
    } catch {
      copyFeedback = { key, status: 'failed' };
    }
    copyResetTimer = setTimeout(() => { copyFeedback = null; }, 1800);
  }

  function copyButtonLabel(key: string, defaultLabel: string): string {
    if (copyFeedback?.key !== key) return defaultLabel;
    return copyFeedback.status === 'copied' ? '已复制' : '复制失败';
  }

  function taskLocation(task: any): string {
    if (task.projectId) return `项目：${store.projects.get(task.projectId)?.name || '未知项目'}`;
    if (task.areaId) return `区域：${store.areas.get(task.areaId)?.name || '未知区域'}`;
    if (task.status === 'done') return '已完成任务';
    if (task.someday) return '某天';
    if (task.startDate) return new Date(task.startDate).toLocaleDateString();
    return '收件箱';
  }

  function jumpToTask(task: any) {
    let view: ViewType = 'inbox';
    let viewId: string | undefined;
    if (task.status === 'done') view = 'log';
    else if (task.projectId) { view = 'project'; viewId = task.projectId; }
    else if (task.areaId) { view = 'area'; viewId = task.areaId; }
    else if (task.someday) view = 'someday';
    else if (task.startDate) {
      const end = new Date(); end.setHours(23, 59, 59, 999);
      view = task.startDate <= end.getTime() ? 'today' : 'upcoming';
    }
    window.dispatchEvent(new CustomEvent('things-navigate', { detail: { view, viewId } }));
    dispatch('navigate', { taskId: task.id });
    const focus = () => {
      const elements = Array.from(document.querySelectorAll(`[data-task-id="${task.id}"]`)) as HTMLElement[];
      const target = elements.find((element) => element.offsetParent !== null);
      if (!target) return false;
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('is-ai-focused');
      window.setTimeout(() => target.classList.remove('is-ai-focused'), 1800);
      return true;
    };
    window.setTimeout(() => { if (!focus()) window.setTimeout(focus, 700); }, 250);
  }

  function elapsedSeconds(round: any): number {
    if (!round.startedAt) return 0;
    return Math.max(1, Math.ceil(((round.completedAt || clockNow) - round.startedAt) / 1000));
  }

  function thinkingStatusText(round: any): string {
    if (round.phase === 'error') return roundStatusText(round);
    if (round.phase === 'done') return roundStatusText(round);
    if (!round.intentResolved) return '正在思考';
    if (round.mode === 'search') return '正在检索任务';
    if (round.mode === 'organize') return '正在生成任务卡';
    if (round.mode === 'action') return '正在准备任务操作';
    return '正在整理回复';
  }

  // 点击外部关闭下拉选择器
  function handleDocClick(e: MouseEvent) {
    if (!showModelPicker && !showThinkingPicker) return;
    const path = e.composedPath();
    const clickedInsideWrap = path.some(
      (el) => el instanceof HTMLElement && el.classList.contains('ai-chat__dropdown-wrap')
    );
    if (!clickedInsideWrap) {
      showModelPicker = false;
      showThinkingPicker = false;
    }
  }

  onMount(() => {
    autoGrow();
    contentResizeObserver = new ResizeObserver(scheduleFollowLatest);
    contentMutationObserver = new MutationObserver(() => {
      observeConversationBlocks();
      scheduleFollowLatest();
    });
    observeConversationBlocks();
    if (contentEl) contentMutationObserver.observe(contentEl, { childList: true, subtree: true });
    scheduleFollowLatest();
    clockTimer = setInterval(() => { clockNow = Date.now(); }, 1000);
    document.addEventListener('click', handleDocClick, true);
    window.addEventListener(AI_CONTEXT_DROP_EVENT, handleUnifiedContextDrop);
  });

  onDestroy(() => {
    if (clockTimer) clearInterval(clockTimer);
    if (copyResetTimer) clearTimeout(copyResetTimer);
    for (const timer of closingTimers) clearTimeout(timer);
    closingTimers.clear();
    if (followScrollFrame !== undefined) cancelAnimationFrame(followScrollFrame);
    contentResizeObserver?.disconnect();
    contentMutationObserver?.disconnect();
    document.removeEventListener('click', handleDocClick, true);
    window.removeEventListener(AI_CONTEXT_DROP_EVENT, handleUnifiedContextDrop);
  });
</script>

<div class="ai-chat">
  <!-- 内容区（卡片流） -->
  <div class="ai-chat__content" bind:this={contentEl} on:scroll={handleContentScroll}>
    {#if !hasAnyRound}
      <!-- 引导区 -->
      <div class="ai-chat__guide">
        <div class="ai-chat__guide-icon">
          <Icon name="iconThingsSparkles" size={26} color="#ffffff" />
        </div>
        <div class="ai-chat__guide-title">用自然语言管理你的任务</div>
        <div class="ai-chat__guide-desc">可以创建、查询、修改和整理已有任务，我会结合当前列表和会话上下文处理。</div>
        <div class="ai-chat__guide-examples">
          {#each examplePrompts as p}
            <button class="ai-chat__example-chip" on:click={() => fillExample(p)}>{p}</button>
          {/each}
        </div>
      </div>
    {/if}

    {#each rounds as round (round.id)}
      <div class="ai-chat__thread">
      <!-- 用户输入卡片 -->
      <div class="ai-chat__card ai-chat__user-card">
        <div class="ai-chat__card-label">
          <span class="ai-chat__dot ai-chat__dot--blue"></span>
          <span>你的输入</span>
        </div>
        <div class="ai-chat__user-text">{round.userText}</div>
      </div>
      <div class="ai-chat__message-actions ai-chat__message-actions--user">
        <button
          class="ai-chat__message-copy-btn"
          class:is-copied={copyFeedback?.key === `${round.id}:user` && copyFeedback.status === 'copied'}
          class:is-failed={copyFeedback?.key === `${round.id}:user` && copyFeedback.status === 'failed'}
          title={copyButtonLabel(`${round.id}:user`, '复制问题')}
          aria-label={copyButtonLabel(`${round.id}:user`, '复制问题')}
          on:click|stopPropagation={() => copyMessage(`${round.id}:user`, round.userText)}
        >
          {#if copyFeedback?.key === `${round.id}:user`}<span aria-hidden="true">{copyFeedback.status === 'copied' ? '✓' : '!'}</span>{:else}<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5"></rect><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"></path></svg>{/if}
        </button>
      </div>

      <!-- AI 思考卡片 -->
      {#if round.id === latestRoundId || round.phase === 'error'}
      <div class="ai-chat__card ai-chat__think-card">
        <div class="ai-chat__assistant-row">
          <div class="ai-chat__assistant-avatar"><Icon name="iconThingsSparkles" size={12} color="#ffffff" /></div>
          <div class="ai-chat__assistant-content">
            <div class="ai-chat__thinking-state" class:is-error={round.phase === 'error'} aria-live="polite">
              <div class="ai-chat__thinking-time">
                {round.phase === 'error' ? '处理了' : '已处理'} {elapsedSeconds(round)}秒
              </div>
              <div class="ai-chat__thinking-divider"></div>
              <div class="ai-chat__thinking-current" class:is-active={round.phase !== 'done' && round.phase !== 'error'}>
                {thinkingStatusText(round)}
              </div>
            </div>
            {#if assistantLeadText(round)}
              <div class="ai-chat__assistant-copy ai-chat__assistant-copy--after">{assistantLeadText(round)}</div>
            {/if}
            {#if round.phase === 'error'}
              <div class="ai-chat__error-text">{friendlyErrorText(round)}</div>
            {/if}
          </div>
        </div>
        {#if round.phase !== 'error'}
          {#if round.reasoning && (round.phase === 'thinking' || round.phase === 'organizing')}
            <div class="ai-chat__reasoning">{round.reasoning}</div>
          {/if}
        {/if}

      </div>
      {#if round.phase === 'error'}
        <div class="ai-chat__message-actions ai-chat__message-actions--assistant">
          <button
            class="ai-chat__message-copy-btn"
            class:is-copied={copyFeedback?.key === `${round.id}:assistant` && copyFeedback.status === 'copied'}
            class:is-failed={copyFeedback?.key === `${round.id}:assistant` && copyFeedback.status === 'failed'}
            title={copyButtonLabel(`${round.id}:assistant`, '复制回复')}
            aria-label={copyButtonLabel(`${round.id}:assistant`, '复制回复')}
            on:click|stopPropagation={() => copyMessage(`${round.id}:assistant`, assistantCopyText(round))}
          >
            {#if copyFeedback?.key === `${round.id}:assistant`}<span aria-hidden="true">{copyFeedback.status === 'copied' ? '✓' : '!'}</span>{:else}<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5"></rect><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"></path></svg>{/if}
          </button>
        </div>
      {/if}
      {/if}

      {#if round.mode === 'search' && round.phase === 'done'}
        <section class="ai-chat__search-section">
          <div class="ai-chat__card-label"><span>查询结果</span><span class="ai-chat__count-badge">{round.searchResults?.length || 0}</span></div>
          {#if round.assistantMessage}<div class="ai-chat__search-answer">{round.assistantMessage}</div>{/if}
          {#if round.searchResults?.length}
            <div class="ai-chat__search-list">
              {#each round.searchResults as task (task.id)}
                <button class="ai-chat__search-item" on:click={() => jumpToTask(task)}>
                  <span
                    class="ai-chat__search-status"
                    class:is-done={task.status === 'done'}
                    title={task.status === 'done' ? '已勾选' : '未勾选'}
                    aria-label={task.status === 'done' ? '已勾选' : '未勾选'}
                  >
                    {task.status === 'done' ? '已完成' : '未完成'}
                  </span>
                  <span class="ai-chat__search-main"><span class="ai-chat__search-title">{task.title}</span><span class="ai-chat__search-location">{taskLocation(task)}</span></span>
                </button>
              {/each}
            </div>
          {:else}
            <div class="ai-chat__search-empty">没有找到匹配的任务，可以换个关键词再问一次。</div>
          {/if}
        </section>
        <div class="ai-chat__message-actions ai-chat__message-actions--assistant">
          <button
            class="ai-chat__message-copy-btn"
            class:is-copied={copyFeedback?.key === `${round.id}:assistant` && copyFeedback.status === 'copied'}
            class:is-failed={copyFeedback?.key === `${round.id}:assistant` && copyFeedback.status === 'failed'}
            title={copyButtonLabel(`${round.id}:assistant`, '复制回复')}
            aria-label={copyButtonLabel(`${round.id}:assistant`, '复制回复')}
            on:click|stopPropagation={() => copyMessage(`${round.id}:assistant`, assistantCopyText(round))}
          >
            {#if copyFeedback?.key === `${round.id}:assistant`}<span aria-hidden="true">{copyFeedback.status === 'copied' ? '✓' : '!'}</span>{:else}<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5"></rect><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"></path></svg>{/if}
          </button>
        </div>
      {/if}

      {#if (round.mode === 'action' || round.mode === 'answer') && round.phase === 'done'}
        <section class="ai-chat__answer-card">
          <div class="ai-chat__answer-text">{round.assistantMessage}</div>
          {#if round.pendingOperation}
            <div class="ai-chat__change-preview">
              <div>{round.pendingOperation.type === 'delete' ? '将删除' : '将修改'} {round.pendingOperation.targetIds.length} 个任务</div>
              {#if round.pendingOperation.type === 'delete'}
                {#each round.pendingOperation.targetIds as id}
                  <div class="ai-chat__change-row"><span>任务</span><strong>{store.tasks.get(id)?.title || id}</strong></div>
                {/each}
                <div class="ai-chat__change-row"><span>保护</span><strong>删除记录可恢复</strong></div>
              {:else}
                {#each Object.entries(round.pendingOperation.changes) as [field, value]}
                  <div class="ai-chat__change-row"><span>{field}</span><strong>{String(value)}</strong></div>
                {/each}
              {/if}
            </div>
            <div class="ai-chat__confirm-actions">
              <button class="ai-chat__confirm-btn" on:click={() => confirmAiOperation(round)}>{round.pendingOperation.type === 'delete' ? '确认删除' : '确认修改'}</button>
              <button class="ai-chat__cancel-btn" on:click={() => cancelAiOperation(round)}>取消</button>
            </div>
          {/if}
        </section>
        {#if round.clarification === 'create_or_search'}
          <div class="ai-chat__clarification-panel" aria-label="选择操作方式">
            {#if round.clarificationChoice}
              <div class="ai-chat__clarification-selected" role="status">
                已选择：{round.clarificationChoice === 'create' ? '创建任务' : '查询任务'}
              </div>
            {:else}
              <div class="ai-chat__clarification-prompt">你希望我怎么处理？</div>
              <div class="ai-chat__clarification-actions">
                <button
                  class="ai-chat__clarification-btn"
                  disabled={$aiIsSending}
                  on:click={() => handleClarificationChoice(round, 'create')}
                >创建任务</button>
                <button
                  class="ai-chat__clarification-btn"
                  disabled={$aiIsSending}
                  on:click={() => handleClarificationChoice(round, 'search')}
                >查询任务</button>
              </div>
            {/if}
          </div>
        {/if}
        <div class="ai-chat__message-actions ai-chat__message-actions--assistant">
          <button
            class="ai-chat__message-copy-btn"
            class:is-copied={copyFeedback?.key === `${round.id}:assistant` && copyFeedback.status === 'copied'}
            class:is-failed={copyFeedback?.key === `${round.id}:assistant` && copyFeedback.status === 'failed'}
            title={copyButtonLabel(`${round.id}:assistant`, '复制回复')}
            aria-label={copyButtonLabel(`${round.id}:assistant`, '复制回复')}
            on:click|stopPropagation={() => copyMessage(`${round.id}:assistant`, assistantCopyText(round))}
          >
            {#if copyFeedback?.key === `${round.id}:assistant`}<span aria-hidden="true">{copyFeedback.status === 'copied' ? '✓' : '!'}</span>{:else}<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5"></rect><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"></path></svg>{/if}
          </button>
        </div>
      {/if}

      <!-- 整理结果卡片 -->
      {#if round.phase === 'done' && round.parsedTasks.length > 0 && !round.supersededByRoundId}
        <section class="ai-chat__result-section">
          <div class="ai-chat__card-label">
            <span>整理结果</span>
            <span class="ai-chat__count-badge">{round.parsedTasks.length}</span>
          </div>
          <div class="ai-chat__task-list">
            {#each round.parsedTasks as task, i (i)}
              {#if round.adopted.has(i)}
                {@const destination = addedDestination(round, i)}
                <div
                  class="ai-chat__task-item ai-chat__task-item--adopted"
                  in:cardCollapse|local={{ duration: 190, slideY: -4 }}
                >
                  <TaskCard
                    mode="create"
                    {store}
                    currentView="inbox"
                    aiPreview={true}
                    collapsedPreview={true}
                    collapsedStatusLabel={destination.label}
                    collapsedStatusIcon={destination.icon}
                    prefilledData={parsedToPrefill(task)}
                  />
                </div>
              {:else}
                <div
                  class="ai-chat__task-item ai-chat__task-item--candidate"
                  style={`--ai-card-index: ${Math.min(i, 5)}`}
                  class:is-closing={closingTaskKeys.has(`${round.id}:${i}`)}
                  use:trackTaskItem={`${round.id}:${i}`}
                >
                  <!--
                    最新轮次变化时重建所有“未添加”预览卡：当前轮按展开态挂载，
                    历史轮按收起态挂载。key 在同一轮流式更新期间保持不变，
                    因此历史卡片之后仍可由用户手动展开。
                  -->
                  {#key `${latestRoundId || 'empty'}:${round.id}:${i}`}
                    <TaskCard
                      mode="create"
                      {store}
                      currentView="inbox"
                      aiPreview={true}
                      createOnBlur={false}
                      createOnEnter={false}
                      showCreateButton={true}
                      createButtonLabel="添加任务"
                      collapsibleCreate={true}
                      aiPreviewActive={round.id === latestRoundId}
                      aiPreviewFocusKey={latestRoundId || ''}
                      prefilledData={parsedToPrefill(task)}
                      on:draftchange={(e) => handleDraftChange(round, i, e)}
                      on:created={(e) => handleTaskCreated(round, i, e)}
                    />
                  {/key}
                </div>
              {/if}
            {/each}
          </div>
        </section>
        <div class="ai-chat__message-actions ai-chat__message-actions--assistant">
          <button
            class="ai-chat__message-copy-btn"
            class:is-copied={copyFeedback?.key === `${round.id}:assistant` && copyFeedback.status === 'copied'}
            class:is-failed={copyFeedback?.key === `${round.id}:assistant` && copyFeedback.status === 'failed'}
            title={copyButtonLabel(`${round.id}:assistant`, '复制回复')}
            aria-label={copyButtonLabel(`${round.id}:assistant`, '复制回复')}
            on:click|stopPropagation={() => copyMessage(`${round.id}:assistant`, assistantCopyText(round))}
          >
            {#if copyFeedback?.key === `${round.id}:assistant`}<span aria-hidden="true">{copyFeedback.status === 'copied' ? '✓' : '!'}</span>{:else}<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8" height="8" rx="1.5"></rect><path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5"></path></svg>{/if}
          </button>
        </div>
      {/if}

      {#if round.phase === 'done' && round.parsedTasks.length > 0 && round.id === latestRoundId}
        <div class="ai-chat__followup">
          还需要我继续调整吗？
          <div class="ai-chat__quick-row">
            <button on:click={() => fillExample('把准备材料提前到今晚')}>提前准备材料</button>
            <button on:click={() => fillExample('给会议加一个提前15分钟提醒')}>添加提醒</button>
            <button on:click={() => fillExample('把三个任务都加入产品项目')}>加入项目</button>
          </div>
        </div>
      {/if}
      </div>
    {/each}
  </div>

  <!-- 底部输入栏 -->
  <div class="ai-chat__input-bar">
    <div
      class="ai-chat__input-container"
      class:is-context-drop={inputDropActive}
      on:dragover={handleContextDragOver}
      on:dragleave={handleContextDragLeave}
      on:drop={handleContextDrop}
    >
      {#if $aiComposerContexts.length}
        <div class="ai-chat__context-chips" aria-label="新建任务设定项" transition:cardCollapse|local={{ duration: 150 }}>
          {#each $aiComposerContexts as context (context.kind + ':' + (context.id || context.value))}
            <span
              class="ai-chat__context-chip"
              animate:thingsFlip={{ duration: 160 }}
              transition:popScale|local={{ duration: 150, y: 2, start: 0.92 }}
            >
              <Icon name={contextIcon(context)} size={11} />
              <span>{context.label}</span>
              <button type="button" title="移除设定" on:click={() => removeAiComposerContext(context)}>×</button>
            </span>
          {/each}
        </div>
      {/if}
      <textarea
        bind:this={textareaEl}
        bind:value={$aiInputText}
        on:input={autoGrow}
        on:keydown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            handleSend();
          }
        }}
        class="ai-chat__textarea"
        rows="1"
        placeholder="描述你的任务，AI 帮你整理成待办…"
      ></textarea>
    <div class="ai-chat__input-toolbar">
      <div class="ai-chat__input-toolbar-left">
        <!-- 思考强度按钮 -->
        <div class="ai-chat__dropdown-wrap">
          <button
            class="ai-chat__tool-btn"
            on:click={() => { showThinkingPicker = !showThinkingPicker; showModelPicker = false; }}
            title="思考强度"
          >
            <svg width="13" height="13" viewBox="0 0 1024 1024" fill="currentColor">
              <path d="M168.64 168.64C263.424 73.792 494.08 150.72 683.712 340.288c189.632 189.696 266.56 420.288 171.712 515.136-94.848 94.848-325.44 17.92-515.136-171.712C150.656 494.08 73.792 263.424 168.64 168.64z m469.824 216.96C470.592 217.728 275.2 152.576 213.888 213.888c-61.312 61.312 3.84 256.704 171.712 424.576 167.872 167.872 363.264 232.96 424.576 171.712 61.312-61.312-3.84-256.704-171.712-424.576z"/>
              <path d="M340.288 340.288C529.984 150.656 760.576 73.792 855.424 168.64c94.848 94.784 17.92 325.44-171.712 515.072S263.424 950.272 168.64 855.424C73.792 760.576 150.72 529.92 340.288 340.288z m469.888-126.4c-61.312-61.312-256.704 3.84-424.576 171.712C217.728 553.472 152.576 748.8 213.888 810.176c61.312 61.312 256.704-3.84 424.576-171.712 167.872-167.872 232.96-363.264 171.712-424.576z"/>
              <path d="M512 512m-69.376 0a69.376 69.376 0 1 0 138.752 0 69.376 69.376 0 1 0-138.752 0Z"/>
            </svg>
            <span>{thinkingLevel.label}</span>
          </button>

          {#if showThinkingPicker}
            <div class="ai-chat__dropdown ai-chat__dropdown--up">
              {#each THINKING_LEVELS as level}
                <button
                  class="ai-chat__dropdown-item"
                  class:is-active={thinkingLevel.value === level.value}
                  on:click={() => { aiThinkingLevel.set(level); showThinkingPicker = false; }}
                >
                  <span class="ai-chat__dropdown-item-label">{level.label}</span>
                  <span class="ai-chat__dropdown-item-desc">{level.desc}</span>
                </button>
              {/each}
            </div>
          {/if}
        </div>

        <!-- 模型切换按钮 -->
        <div class="ai-chat__dropdown-wrap">
          <button
            class="ai-chat__tool-btn"
            on:click={() => {
              if (availableModels.length === 0) return;
              showModelPicker = !showModelPicker; showThinkingPicker = false;
            }}
            title={availableModels.length === 0 ? '无可用模型' : '切换模型'}
            class:is-disabled={availableModels.length === 0}
          >
            <svg width="13" height="13" viewBox="0 0 1024 1024" fill="currentColor">
              <path d="M958.976 612.352c-15.36 0-28.672 12.8-28.672 27.648v77.312c0 16.384-9.728 31.232-25.088 40.448l-369.152 203.776c-15.36 9.216-34.304 9.216-49.664 0L117.76 757.76c-15.36-7.168-25.088-24.064-25.088-40.448v-117.76c19.968-10.24 33.28-30.72 33.28-54.272 0-33.792-28.16-61.44-62.976-61.44-34.816 0-62.976 27.648-62.976 61.44 0 24.064 14.336 45.056 35.84 55.296v116.736c0 36.864 20.992 69.632 53.248 88.064l369.152 205.824c17.408 9.216 34.304 12.8 53.248 12.8 17.408 0 36.352-5.632 53.248-14.848l367.104-203.776c32.256-18.432 53.248-51.2 53.248-88.064V640c0.512-16.384-11.264-27.648-26.112-27.648z"/>
              <path d="M454.144 435.2c-1.536-6.144-3.584-13.824-5.12-25.088h-1.536c0 7.68-3.072 16.896-4.608 25.088l-33.792 99.328h78.848L454.144 435.2z"/>
              <path d="M473.088 866.816l1.536 1.024c23.04 11.776 52.736 11.776 74.752-1.024l262.144-145.408 1.536-1.024c24.064-12.8 36.864-36.352 36.864-63.488v-291.84c-0.512-25.088-15.872-48.128-38.4-62.464l-262.144-145.408-1.536-1.024c-23.04-11.776-52.736-11.776-74.752 1.024L210.944 302.592l-1.536 1.024c-22.016 12.8-36.864 36.352-36.864 63.488v293.888c0.512 25.088 15.872 48.128 38.4 62.464l262.144 143.36z m157.184-505.856h62.464v285.184h-62.464V360.96z m-221.184 1.536h73.728l109.056 285.184h-69.12l-22.528-65.024h-107.52l-22.528 65.024H301.056l108.032-285.184z"/>
              <path d="M987.648 410.112V305.664c0-36.864-20.992-69.632-53.248-88.064L565.248 13.824c-32.256-18.432-74.752-18.432-107.008 0L89.088 217.6C56.832 236.032 35.84 269.312 35.84 305.664v69.632c0 14.848 13.312 27.648 28.672 27.648 15.36 0 28.672-12.8 28.672-27.648V305.664c0-16.384 9.728-31.232 25.088-40.448l368.64-203.776c15.36-9.216 34.304-9.216 49.664 0l367.104 205.824c15.36 7.168 25.088 24.064 25.088 40.448v104.96h1.024c-18.944 10.752-31.744 30.208-31.744 53.248 0 33.792 28.16 61.44 62.976 61.44 34.816 0 62.976-27.648 62.976-61.44 0-24.576-14.848-46.08-36.352-55.808z"/>
            </svg>
            <span>{availableModels.length === 0 ? '无' : (selectedModelOption?.label || '选择模型')}</span>
            {#if availableModels.length > 0}
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M6 9l6 6 6-6"/>
            </svg>
            {/if}
          </button>

          {#if showModelPicker && availableModels.length > 0}
            <div class="ai-chat__dropdown ai-chat__dropdown--models ai-chat__dropdown--up">
              {#each modelGroups as group}
                <div class="ai-chat__model-group">
                  <div class="ai-chat__model-provider">{group.name}</div>
                  {#each group.models as model}
                    <button
                      class="ai-chat__dropdown-item ai-chat__model-option"
                      class:is-active={selectedModelOption?.value === model.value}
                      on:click={() => { aiSelectedModel.set(model.value); showModelPicker = false; }}
                    >
                      <span class="ai-chat__dropdown-item-label">{model.label}</span>
                      {#if model.modelName !== model.label}
                        <span class="ai-chat__dropdown-item-desc">{model.modelName}</span>
                      {/if}
                    </button>
                  {/each}
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </div>

      <div class="ai-chat__input-toolbar-right">
        <button
          class="ai-chat__send-btn"
          disabled={!$aiInputText.trim() || $aiIsSending}
          on:click={handleSend}
        >
          <Icon name="iconThingsSend" size={14} />
          <span>发送</span>
        </button>
      </div>
    </div>
    </div>
  </div>
</div>

<style lang="scss">
  .ai-chat {
    --ai-gutter: clamp(16px, 2.4vw, 28px);
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: transparent;
    font-size: 13px;

  // ===== 内容区 =====
  &__content {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 18px var(--ai-gutter) 22px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    min-height: 0;
    background: transparent;
  }

  // ===== 引导区 =====
  &__guide {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: 100%;
    max-width: none;
    margin: auto;
    padding: 20px 16px 26px;
    text-align: center;
    background: transparent;
  }

  &__guide-icon {
    width: 40px;
    height: 40px;
    border-radius: 11px;
    background: linear-gradient(135deg, var(--things-accent), #6c5ce7);
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: 0 8px 20px color-mix(in srgb, var(--things-accent) 26%, transparent);
  }

  &__guide-title {
    margin-top: 6px;
    font-size: 15.5px;
    font-weight: 700;
    letter-spacing: -0.015em;
    color: var(--b3-theme-on-background);
  }

  &__guide-desc {
    font-size: 12.5px;
    color: var(--b3-theme-on-surface-light);
    text-align: center;
    line-height: 1.6;
    max-width: 340px;
  }

  &__guide-examples {
    display: flex;
    flex-direction: row;
    flex-wrap: wrap;
    justify-content: center;
    gap: 7px;
    margin-top: 10px;
    width: 100%;
    max-width: 460px;
  }

  &__example-chip {
    position: relative;
    padding: 7px 24px 7px 13px;
    border: 1px solid var(--things-border-subtle);
    border-radius: var(--things-radius-pill);
    background: var(--things-surface-subtle);
    font: inherit;
    font-size: 12px;
    line-height: 1.4;
    color: var(--b3-theme-on-surface);
    cursor: pointer;
    text-align: left;
    transition:
      border-color var(--things-transition-fast),
      color var(--things-transition-fast),
      background-color var(--things-transition-fast),
      transform var(--things-transition-fast);

    &::after {
      content: '›';
      position: absolute;
      top: 50%;
      right: 10px;
      transform: translateY(-52%);
      font-size: 14px;
      line-height: 1;
      color: var(--b3-theme-on-surface-light);
      transition: transform var(--things-transition-fast), color var(--things-transition-fast);
    }

    &:hover {
      border-color: var(--things-accent-border);
      color: var(--things-accent-text);
      background: var(--things-accent-soft);
      transform: translateY(-1px);

      &::after {
        color: var(--things-accent-text);
        transform: translate(2px, -52%);
      }
    }
  }

  // ===== 卡片 =====
  &__card {
    position: relative;
    background: var(--b3-theme-background);
    border: 1px solid var(--things-border);
    border-radius: var(--things-radius-lg);
    padding: 14px 16px;
  }

  &__card-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-weight: 600;
    color: var(--b3-theme-on-surface-light);
    margin-bottom: 8px;
    letter-spacing: 0.02em;
  }

  &__dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;

    &--blue {
      background: var(--things-accent);
    }
  }

  &__user-text {
    font-size: 13px;
    line-height: 1.65;
    color: var(--b3-theme-on-background);
    white-space: pre-wrap;
    word-break: break-word;
    cursor: text;
    user-select: text;
  }

  &__message-copy-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--things-radius-xs);
    background: transparent;
    color: var(--b3-theme-on-surface-light);
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transform: translateY(-2px);
    user-select: none;
    transition:
      opacity var(--things-transition-fast),
      transform var(--things-transition-fast),
      color var(--things-transition-fast),
      background-color var(--things-transition-fast),
      border-color var(--things-transition-fast);

    svg {
      width: 14px;
      height: 14px;
      fill: none;
      stroke: currentColor;
      stroke-linecap: round;
      stroke-linejoin: round;
      stroke-width: 1.35;
    }

    &:hover,
    &:focus-visible {
      opacity: 1;
      pointer-events: auto;
      transform: translateY(0);
      color: var(--things-accent);
      border-color: var(--things-border-subtle);
      background: var(--things-surface-hover);
      outline: none;
    }

    &.is-copied {
      opacity: 1;
      pointer-events: auto;
      transform: translateY(0);
      color: var(--things-success);
      background: var(--things-success-soft);
    }

    &.is-failed {
      opacity: 1;
      pointer-events: auto;
      transform: translateY(0);
      color: var(--things-danger);
      background: var(--things-danger-soft);
    }
  }

  &__message-actions {
    display: flex;
    align-items: center;
    min-height: 26px;
    margin-top: 3px;

    &--user {
      justify-content: flex-end;
      padding-right: 4px;
    }

    &--assistant {
      justify-content: flex-start;
      margin-left: 34px;
    }
  }

  // Codex 式消息操作：按钮平时隐藏，移入消息内容或其下方操作区时再淡入。
  &__user-card:hover + &__message-actions &__message-copy-btn,
  &__think-card:hover + &__message-actions &__message-copy-btn,
  &__search-section:hover + &__message-actions &__message-copy-btn,
  &__answer-card:hover + &__message-actions &__message-copy-btn,
  &__result-section:hover + &__message-actions &__message-copy-btn,
  &__message-actions:hover &__message-copy-btn {
    opacity: 0.56;
    pointer-events: auto;
    transform: translateY(0);
  }

  &__message-actions:hover &__message-copy-btn:hover {
    opacity: 1;
  }

  &__thread {
    width: 100%;
    max-width: none;
    margin: 0 auto;
  }

  &__assistant-row {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    margin-bottom: 8px;
  }

  &__assistant-avatar {
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    flex: 0 0 auto;
    border-radius: var(--things-radius-sm);
    background: linear-gradient(145deg, var(--things-accent), #775df1);
  }

  &__assistant-copy {
    padding-top: 2px;
    font-size: 13px;
    line-height: 1.65;
    color: var(--b3-theme-on-surface);
    cursor: text;
    user-select: text;

    &--after {
      margin-top: 10px;
    }
  }

  &__assistant-content {
    flex: 1;
    min-width: 0;
  }

  &__user-card {
    animation: ai-msg-enter 180ms var(--things-ease) both;
    width: fit-content;
    max-width: 88%;
    margin-left: auto;
    border-color: var(--things-accent-border);
    border-radius: var(--things-radius-md);
    background: var(--things-accent-tint);
    box-shadow: none;
    padding: 10px 14px;
  }

  &__user-card &__card-label { display: none; }
  &__user-card &__user-text { font-size: 13px; line-height: 1.6; color: var(--b3-theme-on-background); }

  &__think-card {
    background: transparent;
    border: none;
    box-shadow: none;
    padding: 8px 4px;
    animation: ai-msg-enter 180ms var(--things-ease) both;
  }

  &__followup {
    margin: 14px 0 0 34px;
    font-size: 12px;
    color: var(--b3-theme-on-surface-light);
    animation: ai-msg-enter 200ms var(--things-ease) both;
  }

  &__quick-row {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 8px;

    button {
      padding: 6px 11px;
      border: 1px solid var(--things-border);
      border-radius: var(--things-radius-pill);
      background: var(--things-surface-subtle);
      color: var(--b3-theme-on-surface);
      font: inherit;
      font-size: 11.5px;
      cursor: pointer;
      transition: border-color var(--things-transition-fast), background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        border-color: var(--things-accent-border);
        background: var(--things-accent-soft);
        color: var(--things-accent-text);
      }
    }
  }

  &__reasoning {
    margin-left: 34px;
    padding: 8px 11px;
    border-radius: var(--things-radius-sm);
    background: var(--things-surface-subtle);
    font-size: 12px;
    line-height: 1.65;
    color: var(--b3-theme-on-surface-light);
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 200px;
    overflow-y: auto;
  }

  &__thinking-state {
    margin: 0;
    color: var(--b3-theme-on-surface-light);
  }

  &__thinking-time {
    padding: 0 2px 8px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    line-height: 1.4;
    color: var(--b3-theme-on-surface-light);
  }

  &__thinking-divider {
    height: 1px;
    background: var(--things-border-subtle);
  }

  &__thinking-current {
    padding: 8px 2px 2px;
    font-size: 12px;
    line-height: 1.5;
    color: var(--b3-theme-on-surface-light);

    &.is-active {
      color: var(--b3-theme-on-surface);
      animation: ai-thinking-fade 1.6s ease-in-out infinite;
    }

    .is-error & { color: var(--things-danger); }
  }

  &__error-text {
    margin-top: 10px;
    padding: 10px 12px;
    border: 1px solid var(--things-danger-border);
    border-radius: var(--things-radius-md);
    background: var(--things-danger-soft);
    font-size: 12px;
    line-height: 1.6;
    color: var(--things-danger);
    cursor: text;
    user-select: text;
  }

  // ===== 结果卡片 =====
  &__result-section {
    position: relative;
    padding-top: 4px;
    margin-left: 34px;
  }

  &__search-section { position: relative; margin: 10px 0 0 34px; padding-top: 4px; animation: ai-msg-enter 190ms var(--things-ease) both; }
  &__search-list { display: flex; flex-direction: column; gap: 6px; }
  &__search-answer { margin-bottom: 9px; font-size: 13px; line-height: 1.65; color: var(--b3-theme-on-surface); cursor: text; user-select: text; }
  &__search-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    box-sizing: border-box;
    padding: 9px 11px;
    border: 1px solid var(--things-border-subtle);
    border-radius: var(--things-radius-md);
    background: var(--things-surface-subtle);
    color: inherit;
    cursor: pointer;
    text-align: left;
    transition: border-color var(--things-transition-fast), background-color var(--things-transition-fast);
  }
  &__search-item:hover { border-color: var(--things-accent-border-strong); background: var(--things-surface-hover); }
  &__search-status {
    width: auto;
    height: 20px;
    padding: 0 7px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    border: 1px solid var(--things-border-subtle);
    border-radius: var(--things-radius-pill);
    background: var(--b3-theme-background);
    color: var(--b3-theme-on-surface-light);
    font-size: 10.5px;
    font-weight: 500;
  }
  &__search-status.is-done {
    border-color: var(--things-success-border);
    background: var(--things-success-soft);
    color: var(--things-success);
  }
  &__search-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  &__search-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 500; color: var(--b3-theme-on-background); }
  &__search-location { color: var(--b3-theme-on-surface-light); font-size: 11px; }
  &__search-empty { padding: 14px; border-radius: var(--things-radius-md); background: var(--things-surface-subtle); color: var(--b3-theme-on-surface-light); font-size: 12.5px; text-align: center; }
  &__answer-card { position: relative; margin-left: 34px; padding: 12px 14px; border-radius: var(--things-radius-md); background: var(--things-surface-subtle); border: 1px solid var(--things-border-subtle); animation: ai-msg-enter 190ms var(--things-ease) both; }
  &__answer-text { font-size: 13px; line-height: 1.65; color: var(--b3-theme-on-background); white-space: pre-wrap; cursor: text; user-select: text; }
  &__clarification-panel { margin: 12px 0 2px 34px; padding: 0; background: transparent; border: 0; animation: ai-msg-enter 190ms var(--things-ease) both; }
  &__clarification-prompt { margin-bottom: 8px; color: var(--b3-theme-on-surface-light); font-size: 12px; line-height: 1.5; }
  &__clarification-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; }
  &__clarification-btn {
    min-height: 32px;
    padding: 5px 13px;
    border: 1px solid var(--things-border);
    border-radius: var(--things-radius-pill);
    background: var(--things-surface-subtle);
    color: var(--b3-theme-on-surface);
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    line-height: 1.45;
    cursor: pointer;
    box-shadow: none;
    transition: color var(--things-transition-fast), border-color var(--things-transition-fast), background-color var(--things-transition-fast), transform var(--things-transition-fast);
  }
  &__clarification-btn:hover:not(:disabled) {
    border-color: var(--things-accent-border);
    color: var(--things-accent-text);
    background: var(--things-accent-soft);
    transform: translateY(-1px);
  }
  &__clarification-btn:disabled { opacity: 0.45; cursor: default; }
  &__clarification-selected { color: var(--b3-theme-on-surface-light); font-size: 11.5px; line-height: 1.5; }
  &__change-preview { margin-top: 10px; padding: 10px 12px; border-radius: var(--things-radius-sm); background: var(--b3-theme-background); border: 1px solid var(--things-border-subtle); font-size: 12px; color: var(--b3-theme-on-surface-light); }
  &__change-row { display: flex; justify-content: space-between; gap: 12px; margin-top: 5px; }
  &__confirm-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
  &__confirm-btn, &__cancel-btn { padding: 6px 12px; border-radius: var(--things-radius-sm); font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; transition: filter var(--things-transition-fast), background-color var(--things-transition-fast); }
  &__confirm-btn { border: none; background: var(--things-accent); color: var(--things-on-accent); font-weight: 600; &:hover { filter: brightness(1.06); } }
  &__cancel-btn { border: 1px solid var(--things-border); background: var(--b3-theme-background); color: var(--b3-theme-on-surface); &:hover { background: var(--things-surface-hover); } }

  &__count-badge {
    background: var(--things-accent-soft);
    color: var(--things-accent-text);
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    padding: 1px 7px;
    border-radius: var(--things-radius-pill);
  }

  :global(.task-card.is-collapsed-preview) {
    background: var(--things-surface-subtle) !important;
    border: 1px solid var(--things-border-subtle) !important;
    box-shadow: none !important;
    border-radius: var(--things-radius-md) !important;
    margin: 4px 0 !important;
    padding: 9px 11px !important;
  }

  :global(.task-card.is-create.is-collapsible-create:not(.is-expanded)) {
    background: var(--b3-theme-background) !important;
    border: 1px solid var(--things-border) !important;
    box-shadow: none !important;
    border-radius: var(--things-radius-md) !important;
    margin: 4px 0 !important;
    padding: 9px 11px !important;
  }

  :global(.ai-chat__task-list .task-card:not(.is-expanded) .task-card__title) {
    font-size: 13px !important;
    font-weight: 500 !important;
    line-height: 20px !important;
  }

  :global(.ai-chat__task-list .task-card:not(.is-expanded) .task-card__header) {
    align-items: center !important;
  }

  :global(.ai-chat__task-list .task-card:not(.is-expanded) .task-card__ai-marker) {
    margin-top: 0 !important;
  }

  :global(.ai-chat__task-list .task-card:not(.is-expanded) .task-card__subtitle),
  :global(.ai-chat__task-list .task-card:not(.is-expanded) .task-card__aux),
  :global(.ai-chat__task-list .task-card:not(.is-expanded) .task-card__collapsed-status) {
    font-size: 11px !important;
  }

  &__task-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  &__task-item {
    position: relative;
    overflow: visible;
    transform-origin: top center;

    &--candidate {
      animation: ai-card-enter 220ms var(--things-ease) calc(var(--ai-card-index, 0) * 45ms) both;
    }

    &.is-closing {
      animation: none;
      height: 0 !important;
      margin: 0 !important;
      opacity: 0 !important;
      transform: translate3d(-12px, 0, 0) scale(0.985);
      pointer-events: none;
      overflow: hidden;
      transition:
        height 230ms var(--things-ease),
        margin 230ms var(--things-ease),
        opacity 180ms ease,
        transform 230ms var(--things-ease);

      :global(.task-card) {
        border-color: var(--things-success-border) !important;
        background: var(--things-success-soft) !important;
      }
    }

    &--adopted {
      :global(.task-card__collapsed-status) {
        animation: ai-adopted-badge-pop 250ms var(--things-ease-spring);
      }
    }
  }

  @keyframes ai-msg-enter {
    from {
      opacity: 0;
      transform: translate3d(0, 6px, 0);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0);
    }
  }

  @keyframes ai-card-enter {
    from {
      opacity: 0;
      transform: translate3d(0, 8px, 0) scale(0.99);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
  }

  @keyframes ai-adopted-badge-pop {
    0% {
      opacity: 0;
      transform: scale(0.84);
    }
    65% {
      opacity: 1;
      transform: scale(1.06);
    }
    100% {
      opacity: 1;
      transform: scale(1);
    }
  }

  // ===== 底部输入栏 =====
  &__input-bar {
    padding: 0 var(--ai-gutter) 16px;
    background: transparent;
    flex-shrink: 0;
  }

  &__input-container {
    position: relative;
    background: var(--things-surface-elevated);
    border: 1px solid var(--things-border);
    border-radius: var(--things-radius-lg);
    box-shadow: 0 2px 10px rgba(15, 23, 42, 0.04);
    transition:
      border-color var(--things-transition-fast),
      box-shadow var(--things-transition-fast),
      transform var(--things-transition-fast);

    &:focus-within {
      border-color: var(--things-accent-border-strong);
      box-shadow: var(--things-focus-ring);
    }

    &.is-context-drop {
      border-color: var(--things-accent);
      box-shadow: 0 0 0 4px var(--things-accent-soft), var(--things-shadow-card);
      transform: translateY(-1px);
    }
  }

  &__context-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 11px 12px 0;
  }

  &__context-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    padding: 3px 6px 3px 9px;
    border: 1px solid var(--things-accent-border);
    border-radius: var(--things-radius-pill);
    background: var(--things-accent-tint);
    color: var(--things-accent-text);
    font-size: 11.5px;
    font-weight: 500;
    line-height: 1.3;

    > span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    button {
      display: grid;
      place-items: center;
      width: 16px;
      height: 16px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: inherit;
      opacity: 0.7;
      cursor: pointer;
      font-size: 12px;

      &:hover {
        opacity: 1;
        background: var(--things-accent-soft-hover);
      }
    }
  }

  &__textarea {
    display: block;
    width: 100%;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
    border: none;
    outline: none;
    resize: none;
    background: transparent;
    font-size: 13.5px;
    line-height: 1.6;
    font-family: inherit;
    color: var(--b3-theme-on-background);
    padding: 13px 14px 8px;
    min-height: 68px;
    max-height: 132px;
    overflow-x: hidden;
    overflow-y: auto;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
    text-indent: 0;

    &::placeholder {
      color: var(--b3-theme-on-surface-light);
    }
  }

  &__input-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 0 0;
    margin: 4px 12px 10px;
    border-top: 1px solid var(--things-border-subtle);
  }

  &__input-toolbar-left,
  &__input-toolbar-right {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  &__dropdown-wrap {
    position: relative;
  }

  &__tool-btn {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 30px;
    padding: 0 10px;
    border: 1px solid var(--things-border-subtle);
    border-radius: var(--things-radius-sm);
    background: var(--things-surface-subtle);
    color: var(--b3-theme-on-surface);
    font: inherit;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition:
      border-color var(--things-transition-fast),
      background-color var(--things-transition-fast),
      color var(--things-transition-fast);

    &:hover {
      border-color: var(--things-accent-border);
      background: var(--things-accent-soft);
      color: var(--things-accent-text);
    }

    &.is-disabled {
      opacity: 0.5;
      cursor: not-allowed;

      &:hover {
        border-color: transparent;
        background: var(--things-surface-subtle);
        color: var(--b3-theme-on-surface);
      }
    }
  }

  &__dropdown {
    position: absolute;
    bottom: calc(100% + 6px);
    left: 0;
    z-index: 60;
    background: var(--things-surface-elevated);
    border: 1px solid var(--things-border);
    border-radius: var(--things-radius-md);
    box-shadow: var(--things-shadow-popover);
    padding: 5px;
    min-width: 178px;
    max-height: 260px;
    overflow-y: auto;
    transform-origin: bottom left;
    animation: ai-dropdown-in 130ms var(--things-ease);
  }

  &__dropdown--models {
    left: auto;
    right: 0;
    min-width: 224px;
    max-width: min(300px, calc(100vw - 24px));
    padding: 6px;
    transform-origin: bottom right;
  }

  &__model-group + &__model-group {
    margin-top: 5px;
    padding-top: 5px;
    border-top: 1px solid var(--things-border-subtle);
  }

  &__model-provider {
    padding: 4px 9px 3px;
    color: var(--b3-theme-on-surface-light);
    font-size: 11px;
    font-weight: 600;
    line-height: 1.4;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__model-option {
    padding-left: 12px;
  }

  &__dropdown-item {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    width: 100%;
    padding: 7px 9px;
    border: none;
    background: transparent;
    cursor: pointer;
    border-radius: var(--things-radius-sm);
    text-align: left;
    transition: background-color var(--things-transition-fast);

    &:hover {
      background: var(--things-surface-hover);
    }

    &.is-active {
      background: var(--things-accent-soft);
    }

    &-label {
      font-size: 12.5px;
      font-weight: 500;
      color: var(--b3-theme-on-surface);

      .is-active & {
        color: var(--things-accent-text);
        font-weight: 600;
      }
    }

    &-desc {
      font-size: 11px;
      color: var(--b3-theme-on-surface-light);
      margin-top: 2px;
    }
  }

  &__send-btn {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 30px;
    height: 30px;
    justify-content: center;
    padding: 0;
    border: none;
    border-radius: var(--things-radius-sm);
    background: linear-gradient(135deg, var(--things-accent), #6c5ce7);
    color: var(--things-on-accent);
    font-size: 0;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: none;
    transition: transform var(--things-transition-fast), box-shadow var(--things-transition-fast), filter var(--things-transition-fast);

    &:hover:not(:disabled) {
      filter: brightness(1.06);
      transform: translateY(-1px);
      box-shadow: 0 6px 16px color-mix(in srgb, var(--things-accent) 32%, transparent);
    }

    &:disabled {
      background: var(--things-surface-hover);
      color: var(--b3-theme-on-surface-light);
      opacity: 0.65;
      box-shadow: none;
      cursor: not-allowed;
    }
  }

  @keyframes ai-thinking-fade {
    0%, 100% { opacity: 0.55; }
    50% { opacity: 1; }
  }

  @keyframes ai-dropdown-in {
    from {
      opacity: 0;
      transform: translate3d(0, 4px, 0) scale(0.975);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    &__user-card,
    &__think-card,
    &__followup,
    &__search-section,
    &__answer-card,
    &__clarification-panel,
    &__task-item--candidate,
    &__task-item--adopted :global(.task-card__collapsed-status),
    &__dropdown {
      animation: none !important;
    }

    &__task-item.is-closing {
      transition: none !important;
    }
  }
  } // .ai-chat
</style>
