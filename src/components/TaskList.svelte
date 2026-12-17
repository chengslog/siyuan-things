<script lang="ts">
  import Disclosure from "@/icons/Disclosure.svelte";
  import { mobileSort, type MobileSortDrop } from '@/utils/mobileSort';
  import { mobileSheet } from '@/utils/mobileSheet';
  function entityPosition(node: HTMLElement) { return mobile ? mobileSheet(node, () => showEntityForm = null) : {}; }
  async function reorderMobileHeading(drop: MobileSortDrop) {
    if (!viewId) return;
    const groups = [...groupedTasks.keys()].filter(id => id !== COMPLETED_GROUP);
    const from = groups.indexOf(drop.id);
    if (from < 0) return;
    const [group] = groups.splice(from, 1);
    groups.splice(drop.toIndex, 0, group);
    try {
      await store.projects.reorderHeadings(viewId, groups);
    } catch (error) {
      showMessage(`分组排序保存失败：${(error as Error).message}`, 5000, "error");
    }
  }
  import { onMount, tick, getContext, createEventDispatcher } from "svelte";
  import { quartOut } from "svelte/easing";
  import { cardCollapse, thingsFlip, animateGroupExpand, animateGroupCollapse, groupScrollShift, type GroupSiblingSnapshot } from "@/utils/motion";
  import TaskCard from "./TaskCard.svelte";
  import TaskMount from "./TaskMount.svelte";
  import DragSort from "./DragSort.svelte";
  import type { ViewType, Task, Project, ProjectStatus, StoreEvent } from "@/types";
  import type { StoreManager } from "@/stores";
  import { showMessage, confirm as siyuanConfirm } from "siyuan";
  import { Icon, getViewIconId, ICON_COLORS } from "@/icons";
  import ProjectPanel from "./ProjectPanel.svelte";
  import PlanReview from './PlanReview.svelte';
  import {projectSections,sectionId,projectProgress} from '@/utils/projectGoals';
  import StageSchedule from './StageSchedule.svelte';
  import { dayStart, skipReason } from '@/utils/goalSchedule';
  import ProjectGoals from "./ProjectGoals.svelte";
  import ProjectMenu from "./ProjectMenu.svelte";
  import EntityForm from "./EntityForm.svelte";
  import EntityNotes from "./EntityNotes.svelte";
  import ProjectOverview from "./ProjectOverview.svelte";
  import AreaOverview from "./AreaOverview.svelte";
  import TagOverview from "./TagOverview.svelte";
  import { compareProjectRows, moveProjectGroup, normalizeProjectGroupOrder } from "@/utils/projectGrouping";
  import { findViewportCreateTarget } from "@/utils/createPosition";
  import { selectAreaTasks } from "@/utils/areaTasks";
  import {
    collectViewFilterOptions,
    filterTasksByViewOption,
    getViewFilterCreatePreset,
    isTagFilterableView,
    resolveSelectedViewFilterKey,
    toggleViewFilterSelection,
  } from "@/utils/viewTagFilter";
  import { hasStartDateArrived, isOverdue } from "@/utils/date";
  import { formatDateFull } from "@/utils/calendar";
  import { placeCreatedTask, planTaskOrder, sortByTaskDateBuckets, taskDateBucket, type TaskDropPosition } from '@/utils/taskOrder';
  import { taskCreationFailures, taskCreationNotice, type TaskSubmission } from '@/stores/taskCreationFailures';

  export let view: ViewType;
  export let viewId: string | undefined;
  export let searchQuery: string;
  export let store: StoreManager;
  export let mobile: boolean = false;
  // AI 展示形态（设计文档状态机）：
  // full=AI 面板独立列；button=右下角 ✧ FAB；header=Header 内 ✦＋；compact=Header 仅小 ✦
  export let aiMode: 'full' | 'button' | 'header' | 'compact' = 'button';
  export let aiEnabled: boolean = true;
  // 宽屏下由用户手动最小化 AI 面板时，点击 AI 按钮恢复原面板。
  export let aiPanelRestorable: boolean = false;
  // AI 浮窗打开时隐藏整个 FAB 组
  export let hideFabs: boolean = false;

  const dispatch = createEventDispatcher<{ restoreAiPanel: void }>();

  // 获取 plugin 实例（从 App.svelte 的 context 中）
  const plugin = getContext<any>("plugin");

  let showCreateForm = false;
  $: failedCreations = taskCreationFailures(store.tasks);
  let selectedAreaProjectId: string | undefined;
  let selectedViewFilterKey: string | undefined;
  let isListScrolled = false;
  let filterBarExpanded = false;
  let filterHiddenCount = 0;
  let filterTwoRowMaxHeight: number | null = null;
  let filterFullHeight: number | null = null;
  let listWidth = 720;

  function observeListWidth(node: HTMLElement) {
    const update = () => {
      const w = node.clientWidth;
      if (w > 0) listWidth = w;
    };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(node);
    update();
    return {
      destroy() {
        ro?.disconnect();
      },
    };
  }

  function observeFilterBar(node: HTMLElement, _key: string) {
    let frame: number | undefined;
    let lastWidth = -1;
    const measure = () => {
      if (mobile) {
        filterHiddenCount = 0;
        filterTwoRowMaxHeight = null;
        filterFullHeight = null;
        return;
      }
      const pills = Array.from(node.querySelectorAll<HTMLElement>("[data-filter-pill]"));
      if (pills.length === 0) {
        filterHiddenCount = 0;
        filterTwoRowMaxHeight = null;
        filterFullHeight = null;
        return;
      }
      const rowTops: number[] = [];
      let row2Bottom = 0;
      let hidden = 0;
      let activeHidden = false;
      for (const pill of pills) {
        const top = pill.offsetTop;
        let rowIdx = rowTops.findIndex((t) => Math.abs(t - top) <= 4);
        if (rowIdx === -1) {
          rowTops.push(top);
          rowIdx = rowTops.length - 1;
        }
        if (rowIdx < 2) {
          row2Bottom = Math.max(row2Bottom, pill.offsetTop + pill.offsetHeight);
        } else {
          hidden += 1;
          if (pill.classList.contains("is-active")) activeHidden = true;
        }
      }
      filterHiddenCount = hidden;
      filterTwoRowMaxHeight = hidden > 0 ? row2Bottom + 8 : null;
      filterFullHeight = hidden > 0 ? Math.max(node.scrollHeight + 8, row2Bottom + 48) : null;
      if (hidden === 0) filterBarExpanded = false;
      else if (activeHidden && !filterBarExpanded) filterBarExpanded = true;
    };
    const schedule = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = undefined;
        measure();
      });
    };
    // 仅宽度变化时重测折行，避免 max-height 展开/收起过渡期间每帧触发 ResizeObserver 强制回流
    const onResize = () => {
      const width = node.clientWidth;
      if (lastWidth >= 0 && Math.abs(width - lastWidth) < 1) return;
      lastWidth = width;
      schedule();
    };
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    ro?.observe(node);
    lastWidth = node.clientWidth;
    measure();
    schedule();
    return {
      update(_nextKey: string) {
        lastWidth = node.clientWidth;
        void tick().then(schedule);
      },
      destroy() {
        if (frame !== undefined) cancelAnimationFrame(frame);
        ro?.disconnect();
        filterHiddenCount = 0;
        filterTwoRowMaxHeight = null;
        filterFullHeight = null;
      },
    };
  }

  function applyFilterChange(updater: () => void) {
    suppressOutro = true;
    suppressTaskLayoutMotion = true;
    allowGroupBlockMotion = false;
    updater();
    tick().then(() => {
      suppressOutro = false;
      requestAnimationFrame(() => {
        suppressTaskLayoutMotion = false;
        allowGroupBlockMotion = true;
      });
    });
  }
  // 创建卡片关闭时，下方任务只做即时补位；若同时执行 FLIP，会看到已有任务向上的拖影。
  let suppressTaskLayoutMotion = false;
  let suppressDragLayoutMotion = false;
  let dragMotionRevision = 0;

  function settleDragLayout() {
    const revision = ++dragMotionRevision;
    suppressDragLayoutMotion = true;
    void tick().then(() => requestAnimationFrame(() => {
      if (revision === dragMotionRevision) suppressDragLayoutMotion = false;
    }));
  }

  async function commitTaskDrop(operation: () => Promise<void>) {
    settleDragLayout();
    try { await operation(); }
    catch (error) { showMessage(`排序或移动未保存：${(error as Error).message}`, 7000, 'error'); }
  }
  let showEntityForm: "project" | "area" | null = null;
  const COMPLETED_GROUP = "__completed__";

  // 创建卡片在列表中的插入位置（null = 顶部）；仅当对应分组存在时生效
  let createTarget: { group: string; index: number } | null = null;
  $: activeCreateSlot = showCreateForm && createTarget && groupedTasks.has(createTarget.group) ? createTarget : null;
  // 创建卡片继承落点分组的日期：今晚→18:00、日期组→当天、月度组→月初（或窗口后一天）
  $: createPreset = computeCreatePreset(activeCreateSlot, view);

  function computeCreatePreset(slot: { group: string; index: number } | null, v: string): { startDate: number | undefined } {
    if (!slot) return { startDate: undefined };
    const g = slot.group;
    if (v === "today") {
      const d = new Date();
      d.setHours(g === "今晚" ? 18 : 0, 0, 0, 0);
      return { startDate: d.getTime() };
    }
    if (v === "upcoming") {
      if (g.startsWith("m-")) {
        const parts = g.slice(2).split("-").map(Number);
        const monthStart = new Date(parts[0], parts[1], 1);
        const afterWindow = new Date();
        afterWindow.setHours(0, 0, 0, 0);
        afterWindow.setDate(afterWindow.getDate() + 8); // 月度组从近 7 天窗口后一天接棒
        const d = monthStart.getTime() < afterWindow.getTime() ? afterWindow : monthStart;
        return { startDate: d.getTime() };
      }
      const ts = Number(g); // 日期组的 key 即当天 0 点时间戳
      if (!isNaN(ts)) return { startDate: ts };
    }
    return { startDate: undefined };
  }
  let refreshKey = 0;
  let localDay = dayStart();
  let foldedStage:Record<string,boolean> = {};
  onMount(() => {
    let timer: ReturnType<typeof setTimeout>;
    function syncDay() {
      clearTimeout(timer);
      const now = Date.now();
      if (localDay !== dayStart(now)) { localDay = dayStart(now); refreshKey++; }
      timer = setTimeout(syncDay,new Date(now).setHours(24,0,0,0)-now+50);
    }
    syncDay();
    document.addEventListener('visibilitychange',syncDay);
    window.addEventListener('focus',syncDay);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',syncDay);
      window.removeEventListener('focus',syncDay);
    };
  });
  let schedule: StageSchedule;
  function addInGroup(group: string) {
    if (isGroupCollapsed(group)) void toggleGroupCollapse(group);
    openCreate({ group, index: 0 }, { view, viewId });
    tick().then(() => createCardHostEl?.scrollIntoView({ block: 'nearest' }));
  }
  let itemsEl: HTMLElement;
  const visibleRows = ".task-list__group-body:not(.is-folded) .task-list__item-wrapper";
  let rowObserver: IntersectionObserver | undefined;
  const deferredRows = new WeakMap<Element, () => void>();
  function observeRow(node: HTMLElement, show: () => void) {
    rowObserver ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) deferredRows.get(entry.target)?.();
      }
    }, { root: node.closest(".task-list__items"), rootMargin: "480px 0px" });
    deferredRows.set(node, show);
    rowObserver.observe(node);
    return () => {
      rowObserver?.unobserve(node);
      deferredRows.delete(node);
    };
  }
  let searchInput: HTMLInputElement;

  // 跨组拖拽：按分组 key 注册 DragSort 实例与分组块/正文 DOM
  let dragSortRefs: Record<string, DragSort> = {};
  let groupBlockRefs: Record<string, HTMLElement> = {};
  let groupBodyRefs: Record<string, HTMLElement> = {};
  let dragFromGroup: string | null = null;
  let dragOverGroup: string | null = null;

  // 项目标题分组（headings）的内联管理状态
  let editingHeadingId: string | null = null;
  let addingHeading = false;
  let headingDraft = "";
  let headingAddInputEl: HTMLInputElement;
  let headingEditInputEl: HTMLInputElement;

  // 手动切换视图时置 true，抑制旧视图任务的退场动画（见下方视图切换块）
  let suppressOutro = false;

  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let removingRows = false;
  let activeExitUntil = 0;

  function animateTaskSlot(node: HTMLElement, bounds: { from: DOMRect; to: DOMRect }, immediate: boolean) {
    const duration = immediate || reducedMotion?.matches ? 0 : removingRows ? 160 : mobile ? 0 : 220;
    return thingsFlip(node, bounds, { duration, easing: quartOut });
  }

  function taskRowExit(node: HTMLElement, id: string) {
    const slot = node.parentElement!;
    if (!store.tasks.get(id)) {
      // Svelte already takes the outgoing slot out of flow for FLIP. Only fade
      // the removed card on the GPU; the surviving rows own the movement into its space.
      slot.classList.add('is-leaving');
      if (!removingRows) {
        removingRows = true;
        void tick().then(() => { removingRows = false; });
      }
      const duration = suppressOutro || reducedMotion?.matches ? 0 : 90;
      if (duration > 0) activeExitUntil = Math.max(activeExitUntil, Date.now() + 180);
      return {
        duration,
        css: (t: number) => `opacity: ${t}`,
        tick(t: number) {
          // A fast rollback reuses the same keyed slot mid-outro. Svelte
          // cancels the fade but leaves the absolute FLIP geometry on it.
          if (t !== 1 || !store.tasks.get(id)) return;
          slot.classList.remove('is-leaving');
          for (const property of ['position', 'width', 'height', 'transform']) slot.style.removeProperty(property);
        },
      };
    }
    if (suppressOutro || reducedMotion?.matches) return { duration: 0 };
    // Things 3 勾选/移出动效：纯 GPU opacity + 轻微上移缩放，彻底消除每帧 height 重排卡顿；
    // 下方余项统一由 thingsFlip 的 translate3d 一次丝滑补位。
    slot.classList.add('is-leaving');
    activeExitUntil = Math.max(activeExitUntil, Date.now() + 240);
    let progressed = false;
    return {
      duration: 150,
      easing: quartOut,
      css: (t: number, u: number) =>
        `opacity: ${t}; transform: translate3d(0, ${(u * -3).toFixed(2)}px, 0) scale(${(0.985 + t * 0.015).toFixed(4)});`,
      tick(t: number) {
        if (t < 1) {
          progressed = true;
          return;
        }
        if (!progressed) return;
        slot.classList.remove('is-leaving');
        for (const property of ['position', 'width', 'height', 'transform']) slot.style.removeProperty(property);
      },
    };
  }

  // 监听全部 store 变化（任务/项目/区域/标签——项目改名、状态切换、标签增删等都要实时刷新）
  onMount(() => {
    const bump = () => refreshKey++;
    const unsubs = [
      // delete/update/add 是落盘后的确认事件，乐观更新已通过 change 发出；
      // 跳过冗余确认，且在退场动画播放期间对无可视变化的元数据回读延迟合批，避免中途打断 FLIP。
      store.tasks.on((event: StoreEvent) => {
        if (event.type === 'delete' || event.type === 'update' || event.type === 'add') return;
        if (typeof handleTaskStoreChange === 'function') {
          handleTaskStoreChange(bump);
          return;
        }
        bump();
      }),
      store.projects.on((event: StoreEvent) => {
        if (event.type === 'delete' || event.type === 'update' || event.type === 'add') return;
        if (typeof handleEntityStoreChange === 'function') {
          handleEntityStoreChange(bump);
          return;
        }
        bump();
      }),
      store.areas.on((event: StoreEvent) => {
        if (event.type === 'delete' || event.type === 'update' || event.type === 'add') return;
        if (typeof handleEntityStoreChange === 'function') {
          handleEntityStoreChange(bump);
          return;
        }
        bump();
      }),
      store.tags.on((event: StoreEvent) => {
        if (event.type === 'delete' || event.type === 'update' || event.type === 'add') return;
        if (typeof handleEntityStoreChange === 'function') {
          handleEntityStoreChange(bump);
          return;
        }
        bump();
      }),
    ];
    return () => {
      unsubs.forEach((u) => u());
      clearHeadingOutsideListener();
      cancelActiveHeadingDrag?.();
      cancelActiveFabDrag?.();
      handleGroupDragEnd();
    };
  });

  $: if (view === "search" && searchInput) {
    tick().then(() => searchInput?.focus());
  }

  // 新建落地微高亮（覆盖手动新建与 AI 面板「添加任务」两种入口）+ 分组增删/折叠动效开关
  let justCreatedTaskIds = new Set<string>();
  const justCreatedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let allowGroupBlockMotion = false;
  let closingCreateForSubmit = false;
  let createCloseMotionTimer: ReturnType<typeof setTimeout> | null = null;
  let deferredRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let lastRenderedTaskSig = "";
  let localCollapsedOverrides: Record<string, boolean> = {};
  // Only retain groups opened in this view. Initially folded groups stay lazy.
  let retainedGroups = new Set<string>();
  let pendingCollapseSaves = 0;
  let lastEntityVisualSig = "";
  // Keep the original layout until the motion finishes, including during reversal.
  type GroupMotion = { group: string; collapsing: boolean; animations: Animation[] };
  let groupMotion: GroupMotion | null = null;

  function computeViewEntitySignature(): string {
    let sig = "";
    for (const p of store.projects.getAll()) {
      const hs = (p.headings || []).map((h) => `${h.id}:${h.title}:${h.order}`).join(",");
      sig += `P|${p.id}|${p.name}|${p.status}|${p.areaId ?? ""}|${p.order}|${p.deadline ?? ""}|${p.notes || ""}|${(p.groupOrder || []).join(",")}|${hs}|${JSON.stringify(p.goal)};`;
    }
    for (const a of store.areas.getAll()) {
      sig += `A|${a.id}|${a.name}|${a.order}|${a.notes || ""};`;
    }
    for (const t of store.tags.getAll()) {
      sig += `T|${t.id}|${t.name}|${t.color ?? ""}|${t.parentId ?? ""}|${t.order};`;
    }
    return sig;
  }

  $: {
    void refreshKey;
    void view;
    void viewId;
    lastEntityVisualSig = computeViewEntitySignature();
  }

  function handleEntityStoreChange(bump: () => void) {
    const nextSig = computeViewEntitySignature();
    if (pendingCollapseSaves > 0 && nextSig === lastEntityVisualSig) {
      // 仅分组折叠状态落盘：本地已即时切换并由 GPU 合成播放动效，跳过全量 refreshKey++ 避免中途重算与掉帧
      return;
    }
    lastEntityVisualSig = nextSig;
    if (pendingCollapseSaves === 0 && Object.keys(localCollapsedOverrides).length > 0) {
      localCollapsedOverrides = {};
    }
    bump();
  }

  function cancelAllGroupMotion() {
    const motion = groupMotion;
    if (!motion) return;
    groupMotion = null;
    for (const anim of motion.animations) anim.cancel();
    if (motion.collapsing) groupBodyRefs[motion.group]?.style.removeProperty("max-height");
  }

  function collectFollowingGroupSiblings(group: string, bottom: number): GroupSiblingSnapshot[] {
    const keys = [...groupedTasks.keys()];
    const idx = keys.indexOf(group);
    if (idx < 0) return [];
    const siblings: GroupSiblingSnapshot[] = [];
    for (let i = idx + 1; i < keys.length; i++) {
      const el = groupBlockRefs[keys[i]];
      if (!el) continue;
      const fromTop = el.getBoundingClientRect().top;
      // Groups are in vertical order. Stop once even the final position is offscreen.
      if (fromTop > bottom) break;
      siblings.push({ el, fromTop });
    }
    return siblings;
  }

  function computeTaskListSignature(list: Task[]): string {
    let sig = "";
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      sig += `${t.id}|${t.status}|${t.title}|${t.startDate ?? ""}|${t.deadline ?? ""}|${t.someday ? 1 : 0}|${t.projectId ?? ""}|${t.areaId ?? ""}|${t.headingId ?? ""}|${t.goalStageId ?? ""}|${t.order}|${t.notes.length}|${(t.tags || []).join(",")};`;
    }
    return sig;
  }

  $: lastRenderedTaskSig = computeTaskListSignature(sortedTasks);

  function handleTaskStoreChange(bump: () => void) {
    const remaining = activeExitUntil - Date.now();
    if (remaining > 0) {
      // 若数据库回读仅补齐已退出任务的 completedDate 等隐藏字段、当前视图可见行完全没变，
      // 则等当前 220ms GPU 补位动画完成后再刷新，杜绝动画播到一半被强行打断卡顿。
      const liveBase = getTasks(view, viewId, searchQuery, refreshKey, store.tasks.count, selectedAreaProjectId);
      const liveFiltered = isTagFilterableView(view)
        ? filterTasksByViewOption(liveBase, effectiveViewFilterKey, store.projects.getAll())
        : liveBase;
      const liveSorted = (view === 'anytime' || view === 'tag' || view === 'project' || view === 'area')
        ? liveFiltered
        : sortTasks(liveFiltered);
      if (computeTaskListSignature(liveSorted) === lastRenderedTaskSig) {
        if (deferredRefreshTimer !== null) clearTimeout(deferredRefreshTimer);
        deferredRefreshTimer = setTimeout(() => {
          deferredRefreshTimer = null;
          bump();
        }, Math.min(260, remaining + 24));
        return;
      }
    }
    if (deferredRefreshTimer !== null) {
      clearTimeout(deferredRefreshTimer);
      deferredRefreshTimer = null;
    }
    bump();
  }

  function clearJustCreatedTasks() {
    for (const timer of justCreatedTimers.values()) clearTimeout(timer);
    justCreatedTimers.clear();
    if (justCreatedTaskIds.size) justCreatedTaskIds = new Set();
  }

  function markTaskJustCreated(id?: string) {
    if (!id) return;
    const prev = justCreatedTimers.get(id);
    if (prev) clearTimeout(prev);
    const next = new Set(justCreatedTaskIds);
    next.add(id);
    justCreatedTaskIds = next;
    const timer = setTimeout(() => {
      justCreatedTimers.delete(id);
      const updated = new Set(justCreatedTaskIds);
      updated.delete(id);
      justCreatedTaskIds = updated;
    }, 760);
    justCreatedTimers.set(id, timer);
  }

  onMount(() => {
    const frame = requestAnimationFrame(() => { allowGroupBlockMotion = true; });
    const onExternalTaskCreated = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (id) markTaskJustCreated(id);
    };
    window.addEventListener("things-task-created", onExternalTaskCreated);
    return () => {
      cancelAnimationFrame(frame);
      rowObserver?.disconnect();
      if (createCloseMotionTimer !== null) {
        clearTimeout(createCloseMotionTimer);
        createCloseMotionTimer = null;
      }
      if (deferredRefreshTimer !== null) {
        clearTimeout(deferredRefreshTimer);
        deferredRefreshTimer = null;
      }
      window.removeEventListener("things-task-created", onExternalTaskCreated);
      clearJustCreatedTasks();
      cancelAllGroupMotion();
    };
  });

  // 根据视图获取任务列表 - 使用响应式声明确保视图切换时刷新
  $: baseTasks = getTasks(view, viewId, searchQuery, refreshKey, store.tasks.count, selectedAreaProjectId);
  $: viewFilterOptions = getViewFilterOptions(view, baseTasks, refreshKey);
  $: viewScopeOptions = viewFilterOptions.filter((option) => option.kind !== "tag");
  $: viewTagOptions = viewFilterOptions.filter((option) => option.kind === "tag");
  $: if (selectedViewFilterKey && !resolveSelectedViewFilterKey(selectedViewFilterKey, viewFilterOptions)) {
    selectedViewFilterKey = undefined;
  }
  $: effectiveViewFilterKey = resolveSelectedViewFilterKey(selectedViewFilterKey, viewFilterOptions);
  $: tasks = isTagFilterableView(view)
    ? filterTasksByViewOption(baseTasks, effectiveViewFilterKey, store.projects.getAll())
    : baseTasks;
  $: createFilterPreset = getViewFilterCreatePreset(view, effectiveViewFilterKey);
  $: filterMeasureKey = `${view}:${viewId || ""}:${areaProjects.map((p) => p.id + p.name).join(",")}:${viewFilterOptions.map((o) => o.key + o.name).join(",")}:${selectedAreaProjectId || ""}:${effectiveViewFilterKey || ""}:${mobile}`;

  function getViewFilterOptions(v: ViewType, list: Task[], _key: number) {
    return isTagFilterableView(v)
      ? collectViewFilterOptions(list, {
          projects: store.projects.getAll(),
          areas: store.areas.getAll(),
          tags: store.tags.getAll(),
        })
      : [];
  }

  // 随时视图排序逻辑（也用于标签/项目/区域视图）
  // 顺序：今天白天⭐️ → 今晚🌙 → 其他有日期（升序） → 无日期（保留order） → 已完成沉底
  function sortByAnytimeRules(tasks: Task[]): Task[] {
    return sortByTaskDateBuckets(tasks);
  }

  function getTasks(
    view: ViewType,
    viewId?: string,
    query?: string,
    _key?: number,
    _count?: number,
    areaProjectFilter?: string,
  ): Task[] {
    if (view === "search") {
      return searchTasks(query || "");
    }

    switch (view) {
      case "inbox":
        return store.tasks.getInboxTasks();
      case "today":
        return store.tasks.getTodayTasks();
      case "upcoming":
        return store.tasks.getUpcomingTasks().sort((a, b) => (a.startDate || 0) - (b.startDate || 0));
      case "anytime":
        return sortByAnytimeRules(store.tasks.getAnytimeTasks());
      case "someday":
        return store.tasks.getSomedayTasks();
      case "log":
        return store.tasks.getCompletedTasks();
      case "projects":
        return []; // 项目总览不渲染任务列表，由 ProjectOverview 接管
      case "areas":
        return []; // 区域总览由 AreaOverview 接管
      case "tags":
        return []; // 标签总览由 TagOverview 接管
      case "project":
        return viewId
          ? sortByAnytimeRules(store.tasks.getProjectTasks(viewId).filter((task) => task.status !== 'canceled'))
          : [];
      case "area":
        if (!viewId) return [];
        return sortByAnytimeRules(selectAreaTasks(
          store.tasks.getAll(),
          viewId,
          store.projects.getAreaProjects(viewId).map((project) => project.id),
          areaProjectFilter,
        ));
      case "tag":
        return viewId
          ? sortByAnytimeRules(store.tasks.getAll().filter((task) =>
              task.status !== 'canceled' && !task.parentId && task.tags.includes(viewId)
            ))
          : [];
      default:
        return [];
    }
  }

  function normalizeSearchText(value: unknown): string {
    return String(value || "").toLocaleLowerCase().replace(/\s+/g, " ").trim();
  }

  function searchTasks(query: string): Task[] {
    const terms = normalizeSearchText(query).split(" ").filter(Boolean);
    if (!terms.length) return [];

    // 建立产品视图语义索引：用户搜索“今天”等词时，应得到该视图中的任务，
    // 而不是要求标题或备注里真的写有“今天”。
    const inboxIds = new Set(store.tasks.getInboxTasks().map((task) => task.id));
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date(todayStart);
    todayEnd.setHours(23, 59, 59, 999);
    const todayIds = new Set([
      ...store.tasks.getTodayTasks().map((task) => task.id),
      // 日志中的“今天”按完成时间分组；搜索“今天”也应包含今天完成的任务。
      ...store.tasks.getCompletedTasks()
        .filter((task) => !!task.completedDate && task.completedDate >= todayStart.getTime() && task.completedDate <= todayEnd.getTime())
        .map((task) => task.id),
    ]);
    const upcomingIds = new Set(store.tasks.getUpcomingTasks().map((task) => task.id));
    const anytimeIds = new Set(store.tasks.getAnytimeTasks().map((task) => task.id));
    const somedayIds = new Set(store.tasks.getSomedayTasks().map((task) => task.id));
    const completedIds = new Set(store.tasks.getCompletedTasks().map((task) => task.id));
    const canceledIds = new Set(store.tasks.getCanceledTasks().map((task) => task.id));

    return store.tasks.getAll()
      .filter((task) => !task.parentId)
      .map((task) => {
        const project = task.projectId ? store.projects.get(task.projectId) : undefined;
        const directArea = task.areaId ? store.areas.get(task.areaId) : undefined;
        const projectArea = project?.areaId ? store.areas.get(project.areaId) : undefined;
        const heading = project?.headings?.find((item) => item.id === task.headingId);
        const tags = (task.tags || []).map((id) => store.tags.get(id)?.name || "");
        const checklist = store.tasks.getSubTasks(task.id).map((item) => item.title);
        const statusText = task.status === "done" ? "已完成 完成 日志" : task.status === "canceled" ? "已取消 取消" : "未完成 待办 进行中";
        const viewText = [
          inboxIds.has(task.id) ? "收件箱" : "",
          todayIds.has(task.id) ? "今天 今日" : "",
          upcomingIds.has(task.id) ? "计划 未来 即将到来" : "",
          anytimeIds.has(task.id) ? "随时" : "",
          somedayIds.has(task.id) ? "某天" : "",
          completedIds.has(task.id) ? "日志 已完成" : "",
          canceledIds.has(task.id) ? "已取消" : "",
        ];
        const dateText = [task.startDate, task.deadline, task.completedDate]
          .filter((value): value is number => typeof value === "number")
          .map((value) => new Date(value).toLocaleString("zh-CN", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }));
        const fields = [
          task.title, task.notes, project?.name, directArea?.name, projectArea?.name,
          heading?.title, ...tags, ...checklist, statusText, ...viewText,
          task.someday ? "某天" : "", task.repeatRule ? `重复 ${task.repeatRule}` : "", ...dateText,
        ];
        const haystack = normalizeSearchText(fields.join(" "));
        if (!terms.every((term) => haystack.includes(term))) return null;
        const title = normalizeSearchText(task.title);
        const score = terms.reduce((total, term) => total + (title.startsWith(term) ? 4 : title.includes(term) ? 2 : 0), 0);
        return { task, score };
      })
      .filter((item): item is { task: Task; score: number } => item !== null)
      .sort((a, b) => b.score - a.score || Number(a.task.status === "done") - Number(b.task.status === "done") || b.task.updated - a.task.updated)
      .map((item) => item.task);
  }

  function getSearchMatchLabels(task: Task): string[] {
    const query = normalizeSearchText(searchQuery);
    if (!query) return [];
    const labels: string[] = [];
    const project = task.projectId ? store.projects.get(task.projectId) : undefined;
    const area = task.areaId ? store.areas.get(task.areaId) : project?.areaId ? store.areas.get(project.areaId) : undefined;
    const tags = (task.tags || []).map((id) => store.tags.get(id)?.name || "").filter(Boolean);
    const checklistMatch = store.tasks.getSubTasks(task.id).some((item) => normalizeSearchText(item.title).includes(query));
    if (normalizeSearchText(task.notes).includes(query)) labels.push("备注");
    if (project && normalizeSearchText(project.name).includes(query)) labels.push(`项目 · ${project.name}`);
    if (area && normalizeSearchText(area.name).includes(query)) labels.push(`区域 · ${area.name}`);
    const tag = tags.find((name) => normalizeSearchText(name).includes(query));
    if (tag) labels.push(`标签 · ${tag}`);
    if (checklistMatch) labels.push("检查项");
    return labels.slice(0, 3);
  }

  // 排序 - 使用 order 字段（随时/标签/项目/区域视图已在 getTasks 中按日期排序，不再重排）
  $: sortedTasks = (view === 'anytime' || view === 'tag' || view === 'project' || view === 'area') ? tasks : sortTasks(tasks);

  function sortTasks(tasks: Task[]): Task[] {
    return [...tasks].sort((a, b) => {
      // 已完成任务沉底
      const aDone = a.status === 'done' ? 1 : 0;
      const bDone = b.status === 'done' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;
      // 同状态内按 order 排
      if (a.order !== b.order) return a.order - b.order;
      return b.created - a.created;
    });
  }

  // 分组：今天=今天/今晚；计划=日期+月份骨架；项目=标题分组；区域/标签另设已完成组
  $: groupedTasks = groupTasks(sortedTasks, view, viewId);
  $: hideUngrouped = view === "project" && !groupedTasks.get("none")?.length &&
    activeCreateSlot?.group !== "none" && !dragFromGroup;
  $: visibleGroups = view === "project" ? [...groupedTasks.keys()].filter(id =>
    id !== COMPLETED_GROUP && !(hideUngrouped && id === "none")) : [];

  // 视图切换（侧边栏点击走 thingsApp.$set，组件不重建，只改 view/viewId/searchQuery）：
  // ① 抑制退场动画防弹跳；② 滚动回顶部（新视图从头看）。
  // 时序安全：响应式在 DOM 更新前执行，outro 在 DOM 更新中创建，suppressOutro 来得及生效。
  let lastNavKey = `${view}|${viewId}|${searchQuery}`;
  $: {
    const navKey = `${view}|${viewId}|${searchQuery}`;
    if (navKey !== lastNavKey) {
      lastNavKey = navKey;
      suppressOutro = true;
      // 不同项目/标签可能复用相同任务 id；视图切换时若保留 FLIP，
      // Svelte 会把它们误判为同一列表中的重排，产生“已完成任务再次插入”的动画。
      suppressTaskLayoutMotion = true;
      allowGroupBlockMotion = false;
      completionOverrides = new Set();
      localCollapsedOverrides = {};
      retainedGroups = new Set();
      cancelAllGroupMotion();
      clearJustCreatedTasks();
      // 切换侧边栏视图时关闭当前视图的临时编辑态，避免新建卡片被带到新页面。
      showCreateForm = false;
      createTarget = null;
      createDestView = undefined;
      createDestViewId = undefined;
      addingHeading = false;
      editingHeadingId = null;
      headingDraft = "";
      selectedAreaProjectId = undefined;
      selectedViewFilterKey = undefined;
      filterBarExpanded = false;
      isListScrolled = false;
      clearHeadingOutsideListener();
      if (itemsEl) itemsEl.scrollTop = 0;
      tick().then(() => {
        suppressOutro = false;
        requestAnimationFrame(() => {
          suppressTaskLayoutMotion = false;
          allowGroupBlockMotion = true;
        });
      });
    }
  }

  // 判断是否为“今晚”任务（今天 18:00）
  function isThisEvening(ts?: number): boolean {
    if (!ts) return false;
    const d = new Date(ts);
    const now = new Date();
    return (
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate() &&
      d.getHours() === 18 &&
      d.getMinutes() === 0
    );
  }

  function groupTasks(tasks: Task[], view: ViewType, viewId?: string): Map<string, Task[]> {
    // 今天视图：今天/今晚两组始终显示（即使没有任务）
    if (view === "today") {
      const day: Task[] = [];
      const evening: Task[] = [];
      for (const t of tasks) {
        if (isThisEvening(t.startDate)) evening.push(t);
        else day.push(t);
      }
      return new Map<string, Task[]>([["今天", day], ["今晚", evening]]);
    }

    if (view === 'project' && viewId) {
      const project = store.projects.get(viewId);
      if (!project) return new Map();
      const headings = projectSections(project);
      const groups = new Map<string, Task[]>();
      for (const id of normalizeProjectGroupOrder(headings, project.groupOrder)) groups.set(id, []);
      for (const t of tasks) groups.get(sectionId(headings,t))!.push(t);
      for (const rows of groups.values()) rows.sort(compareProjectRows);
      return groups;
    }

    // 日志视图：按完成时间分组——最上面"今天"，其后按月份倒序（同计划视图月度组头样式）
    if (view === "log") {
      const groups = new Map<string, Task[]>();
      const today: Task[] = [];
      const byMonth = new Map<string, Task[]>();
      const now = new Date();
      const tsOf = (t: Task) => t.completedDate || t.updated;
      for (const t of tasks) {
        const d = new Date(tsOf(t));
        if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
          today.push(t);
        } else {
          const mk = `${d.getFullYear()}-${d.getMonth()}`;
          if (!byMonth.has(mk)) byMonth.set(mk, []);
          byMonth.get(mk)!.push(t);
        }
      }
      const descByDone = (a: Task, b: Task) => tsOf(b) - tsOf(a);
      if (today.length) groups.set("log-today", today.sort(descByDone));
      const monthKeys = [...byMonth.keys()].sort((a, b) => {
        const [ay, am] = a.split("-").map(Number);
        const [by, bm] = b.split("-").map(Number);
        return by * 12 + bm - (ay * 12 + am); // 月份倒序
      });
      for (const mk of monthKeys) {
        const [y, m] = mk.split("-").map(Number);
        groups.set(`m-${y}-${m}`, byMonth.get(mk)!.sort(descByDone));
      }
      return groups;
    }

    // 区域、标签详情：未完成任务保持原有顺序，已完成任务集中到底部分组，
    // 并按完成时间倒序，最近完成的排在最前。
    if (view === "area" || view === "tag") {
      const active = tasks.filter((task) => task.status !== "done");
      const completed = tasks
        .filter((task) => task.status === "done")
        .sort((a, b) => (b.completedDate || b.updated) - (a.completedDate || a.updated));
      const groups = new Map<string, Task[]>([["all", active]]);
      if (completed.length) groups.set(COMPLETED_GROUP, completed);
      return groups;
    }

    if (view !== "upcoming") {
      return new Map([["all", tasks]]);
    }

    // 计划视图：固定骨架 = 明天起 7 个日期分组 + 其后 5 个月度分组，有无任务都显示。
    // 日期组 key = 当天 0 点时间戳字符串；月度组 key = "m-YYYY-M"。
    // 月度起点取"近 7 天窗口后一天（第 8 天）所在月"：窗口跨月或正好到月底时，
    // 月度组都从窗口结束后的下一天所在月开始，避免与窗口重叠或出现空白月份组；
    // 若窗口已含某月 1 号，那几天已在日期组里，月份组只承接其后的任务。
    const groups = new Map<string, Task[]>();
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    for (let i = 1; i <= 7; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() + i);
      groups.set(String(d.getTime()), []);
    }
    const dayEnd = new Date(today);
    dayEnd.setDate(dayEnd.getDate() + 8);
    for (let i = 0; i < 5; i++) {
      const md = new Date(dayEnd.getFullYear(), dayEnd.getMonth() + i, 1);
      groups.set(`m-${md.getFullYear()}-${md.getMonth()}`, []);
    }

    // 任务归属：7 天内按天入组，更远按月入组（超出 5 个月窗口的不显示）；
    // 组内按 order 字段排序（保住手动拖拽排序的结果），组间顺序即骨架顺序。
    for (const task of tasks) {
      if (!task.startDate) continue;
      const d = new Date(task.startDate);
      d.setHours(0, 0, 0, 0);
      const dayKey = String(d.getTime());
      const bucket = groups.has(dayKey) ? dayKey : `m-${d.getFullYear()}-${d.getMonth()}`;
      groups.get(bucket)?.push(task);
    }
    for (const arr of groups.values()) {
      arr.sort((a, b) => {
        // 已完成任务沉底
        const aDone = a.status === 'done' ? 1 : 0;
        const bDone = b.status === 'done' ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        if (a.order !== b.order) return a.order - b.order;
        return b.created - a.created;
      });
    }
    return groups;
  }

  const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

  // 分组头：日期组 → 大数字 + 描述（今天/明天/N天后/周几）；月度组（"m-YYYY-M"）→ M/1 + 月份名
  function groupHeader(key: string): { num: string; label: string } {
    // 日志视图"今天"组（今天完成的任务置顶）
    if (key === "log-today") return { num: "", label: "今天" };
    if (key.startsWith("m-")) {
      const [y, m] = key.slice(2).split("-").map(Number);
      return {
        num: `${m + 1}/1`,
        label: new Date(y, m, 1).toLocaleDateString("zh-CN", { month: "long" }),
      };
    }
    const d = new Date(Number(key));
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const diff = Math.round((d.getTime() - now.getTime()) / 86400000);
    // 近 7 天日期组：第一项显示"明天"，其余 6 项显示星期几
    const label = diff === 0 ? "今天" : diff === 1 ? "明天" : WEEKDAYS[d.getDay()];
    return { num: String(d.getDate()), label };
  }

  // 是否带具体时刻（时/分非零）→ 计划视图中渲染为日程行
  function hasTimeOfDay(ts?: number): boolean {
    if (!ts) return false;
    const d = new Date(ts);
    return d.getHours() !== 0 || d.getMinutes() !== 0;
  }

  // —— 项目标题分组管理 ——
  let headingOutsideTimer: ReturnType<typeof setTimeout> | null = null;

  function clearHeadingOutsideListener() {
    if (headingOutsideTimer !== null) {
      clearTimeout(headingOutsideTimer);
      headingOutsideTimer = null;
    }
    document.removeEventListener("mousedown", onHeadingInputOutside);
  }

  function armHeadingOutsideListener() {
    clearHeadingOutsideListener();
    headingOutsideTimer = setTimeout(() => {
      headingOutsideTimer = null;
      if (editingHeadingId || addingHeading) {
        document.addEventListener("mousedown", onHeadingInputOutside);
      }
    }, 0);
  }

  function startHeadingRename(heading?: { id: string; title: string }) {
    if (!heading) return;
    editingHeadingId = heading.id;
    headingDraft = heading.title;
    // 点输入框以外即提交收起——不能只靠 blur：任务卡片 mousedown preventDefault 会吞掉失焦
    armHeadingOutsideListener();
    tick().then(() => {
      headingEditInputEl?.focus();
      headingEditInputEl?.select();
    });
  }

  function escapeHeadingHtml(value: string): string {
    return value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function confirmRemoveHeading(projectId: string, headingId: string, title: string) {
    const count = timeline?.stages.find(h => h.headingId===headingId)?.total || 0;
    const body = `确定删除分组「${escapeHeadingHtml(title)}」吗？` +
      (count > 0 ? `<br><br>分组内的 ${count} 个任务将移入「未分组」，不会删除任务。` : "");
    siyuanConfirm("删除标题分组", body, async (dialog) => {
      dialog?.destroy?.();
      try {
        await removeHeading(projectId, headingId);
      } catch (error) {
        showMessage(`删除分组失败：${(error as Error).message}`, 5000, "error");
      }
    });
  }

  function startAddHeading() {
    addingHeading = true;
    headingDraft = "";
    armHeadingOutsideListener();
    // 输入框渲染在项目内容最上方，只需等待 DOM 挂载后聚焦。
    tick().then(() => headingAddInputEl?.focus());
  }

  function onHeadingInputOutside(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest(".task-list__heading-input, .group-form")) return; // 点输入框自身：保持编辑
    clearHeadingOutsideListener();
    if (editingHeadingId && projectObj) {
      commitHeadingRename(projectObj.id, editingHeadingId);
    } else if (addingHeading) {
      addingHeading = false;
      headingDraft = "";
    }
  }

  async function commitHeadingRename(projectId: string, headingId: string) {
    clearHeadingOutsideListener();
    const title = headingDraft.trim();
    // 先清空状态再写库：输入框卸载触发的 blur 会再调一次，状态已空即为空操作，不会重复改名
    headingDraft = "";
    editingHeadingId = null;
    if (title) {
      await store.projects.updateHeading(projectId, headingId, title);
    }
  }

  async function removeHeading(projectId: string, headingId: string) {
    // 同帧触发任务回到未分组与删除标题的乐观更新，底层合并为单次多集合原子事务落盘
    await store.deleteHeadingCascade(projectId, headingId);
  }

  async function commitAddHeading() {
    clearHeadingOutsideListener();
    const title = headingDraft.trim();
    // 保存前关闭输入框，避免按键重复提交。
    addingHeading = false;
    headingDraft = "";
    if (title && view === "project" && viewId) {
      try {
        const heading = await store.projects.addHeading(viewId, title);
        await tick();
        if (heading) groupBlockRefs[heading.id]?.scrollIntoView({ block: 'nearest' });
      } catch (e) { showMessage((e as Error).message, 5000, "error"); }
    }
  }

  // —— 分组折叠：本地即时响应 + GPU 合成折叠动效，真实标题写入 heading.collapsed，进行中/已完成写入所属实体 ——

  function isGroupCollapsed(
    group: string,
    overrides: Record<string, boolean> = localCollapsedOverrides,
    project: Project | undefined = projectObj,
    area = areaObj,
    tag = tagObj,
  ): boolean {
    if (!viewId) return false;
    if (Object.prototype.hasOwnProperty.call(overrides, group)) {
      return !!overrides[group];
    }
    if (view === "project" && group !== "none" && group !== COMPLETED_GROUP) {
      return !!project?.headings.find((heading) => heading.id === group)?.collapsed;
    }
    const stateKey = group === COMPLETED_GROUP ? "completed" : "active";
    if (view === "project") return !!project?.collapsedGroups?.[stateKey];
    if (view === "area") return !!area?.collapsedGroups?.[stateKey];
    if (view === "tag") return !!(tag ?? store.tags.get(viewId))?.collapsedGroups?.[stateKey];
    return false;
  }

  function startGroupMotion(group: string, collapsing: boolean) {
    const enabled = !suppressOutro && allowGroupBlockMotion && !reducedMotion?.matches && !!itemsEl;
    const active = groupMotion;
    if (enabled && active?.group === group && active.animations[0]?.playState === "running") {
      for (const animation of active.animations) animation.reverse();
      return;
    }
    cancelAllGroupMotion();
    if (!enabled) return;

    const viewport = itemsEl.getBoundingClientRect();
    const body = groupBodyRefs[group];
    const rect = collapsing ? body?.getBoundingClientRect() : undefined;
    const visibleH = rect
      ? Math.min(rect.height, Math.max(0, viewport.bottom - Math.max(viewport.top, rect.top)) + 72)
      : 0;
    if (collapsing && visibleH < 2) return;
    const siblings = collectFollowingGroupSiblings(group, viewport.bottom + (rect?.height ?? 0) + 72);
    const scrollBefore = itemsEl.scrollTop;
    const shift = rect && scrollBefore > 0
      ? groupScrollShift(scrollBefore, itemsEl.scrollHeight, itemsEl.clientHeight, rect.height)
      : 0;
    const leading: HTMLElement[] = [];
    if (shift > 0) {
      // Include the heading itself and the rows coming into view from above.
      let el: Element | null = groupBlockRefs[group];
      while (el instanceof HTMLElement && el.getBoundingClientRect().bottom >= viewport.top - shift) {
        leading.push(el);
        el = el.previousElementSibling;
      }
      itemsEl.scrollTop = scrollBefore - shift;
    }
    if (collapsing) body.style.maxHeight = `${Math.ceil(visibleH)}px`;

    const motion: GroupMotion = { group, collapsing, animations: [] };
    groupMotion = motion;
    void tick().then(() => {
      if (groupMotion !== motion) return;
      const liveBody = groupBodyRefs[group];
      if (!liveBody) return cancelAllGroupMotion();
      motion.animations = collapsing
        ? animateGroupCollapse(liveBody, visibleH, siblings, { leading, scrollShift: scrollBefore - itemsEl.scrollTop })
        : animateGroupExpand(liveBody, siblings, { viewportTop: viewport.top, viewportBottom: viewport.bottom });
      const primary = motion.animations[0];
      if (!primary) return cancelAllGroupMotion();
      const finish = () => {
        if (groupMotion !== motion) return;
        const reversed = shift > 0 && !isGroupCollapsed(group);
        cancelAllGroupMotion();
        if (reversed) void tick().then(() => {
          if (itemsEl && !groupMotion && groupBodyRefs[group] === liveBody) itemsEl.scrollTop = scrollBefore;
        });
      };
      void primary.finished.then(finish, finish);
    });
  }

  async function toggleGroupCollapse(group: string) {
    if (!viewId) return;
    const targetView = view;
    const targetViewId = viewId;
    const collapsed = !isGroupCollapsed(group);
    if (collapsed) {
      // Editors rely on destroy for draft persistence and popup cleanup.
      const editing = groupBodyRefs[group]?.querySelector(".task-card.is-expanded, .task-card.is-swipe-selected, .task-list__create-slot");
      const retained = new Set(retainedGroups);
      if (editing) retained.delete(group);
      else retained.add(group);
      retainedGroups = retained;
    }
    startGroupMotion(group, collapsed);
    localCollapsedOverrides = { ...localCollapsedOverrides, [group]: collapsed };

    pendingCollapseSaves += 1;
    try {
      if (targetView === "project" && group !== "none" && group !== COMPLETED_GROUP) {
        const currentProject = store.projects.get(targetViewId);
        if (currentProject) await store.projects.setHeadingCollapsed(targetViewId, group, collapsed);
        return;
      }

      const stateKey = group === COMPLETED_GROUP ? "completed" : "active";
      if (targetView === "project") {
        const currentProject = store.projects.get(targetViewId);
        if (currentProject) {
          await store.projects.updateProject(targetViewId, {
            collapsedGroups: { ...(currentProject.collapsedGroups || {}), [stateKey]: collapsed },
          });
        }
      } else if (targetView === "area") {
        const currentArea = store.areas.get(targetViewId);
        if (currentArea) {
          await store.areas.updateArea(targetViewId, {
            collapsedGroups: { ...(currentArea.collapsedGroups || {}), [stateKey]: collapsed },
          });
        }
      } else if (targetView === "tag") {
        const tag = store.tags.get(targetViewId);
        if (tag) {
          await store.tags.updateTag(targetViewId, {
            collapsedGroups: { ...(tag.collapsedGroups || {}), [stateKey]: collapsed },
          });
        }
      }
    } catch (error) {
      if (view === targetView && viewId === targetViewId && localCollapsedOverrides[group] === collapsed) {
        if (groupMotion?.group === group) cancelAllGroupMotion();
        const next = { ...localCollapsedOverrides };
        delete next[group];
        localCollapsedOverrides = next;
        refreshKey++;
      }
      showMessage(`折叠状态保存失败：${(error as Error).message}`, 5000, "error");
    } finally {
      pendingCollapseSaves = Math.max(0, pendingCollapseSaves - 1);
    }
  }

  // —— 标题分组拖拽排序（指针驱动：5px 阈值区分折叠点击与拖动 + GPU 幽灵 + 分组边界指引线 + 边缘自动滚动） ——
  let headingDragId: string | null = null;
  let headingJustDragged = false;
  let cancelActiveHeadingDrag: (() => void) | null = null;

  function handleHeadingMouseDown(e: MouseEvent, group: string) {
    if (mobile || e.button !== 0 || group === COMPLETED_GROUP || editingHeadingId === group || !itemsEl) return;
    const target = e.target as HTMLElement;
    if (target.closest(".task-list__heading-actions, .task-list__heading-input")) return;
    const headingEl = e.currentTarget as HTMLElement;
    const startX = e.clientX;
    const startY = e.clientY;
    const rect = headingEl.getBoundingClientRect();

    const groupKeys = [...groupedTasks.keys()].filter((id) => id !== COMPLETED_GROUP);
    if (groupKeys.length < 2) return;

    let dragging = false;
    let finished = false;
    let ghost: HTMLElement | null = null;
    let indicator: HTMLElement | null = null;
    let dropSlot: { id: string; pos: "before" | "after" } | null = null;
    let lastX = startX;
    let lastY = startY;
    let scrollRaf = 0;

    const computeDropTarget = (clientY: number) => {
      const blocks = groupKeys
        .map((key) => ({ key, el: groupBlockRefs[key] }))
        .filter((item): item is { key: string; el: HTMLElement } => !!item.el);
      if (!blocks.length || !itemsEl) return null;

      const listRect = itemsEl.getBoundingClientRect();
      // 将指针落到各个分组块的实际上下边界之间，避免大分组中部跳转突兀
      for (let i = 0; i < blocks.length; i++) {
        const r = blocks[i].el.getBoundingClientRect();
        const mid = r.top + r.height / 2;
        if (clientY < mid) {
          const y = i === 0
            ? r.top - listRect.top + itemsEl.scrollTop - 6
            : (blocks[i - 1].el.getBoundingClientRect().bottom + r.top) / 2 - listRect.top + itemsEl.scrollTop;
          return { id: blocks[i].key, pos: "before" as const, indicatorTop: Math.max(4, y) };
        }
      }
      const last = blocks[blocks.length - 1];
      const lastRect = last.el.getBoundingClientRect();
      return {
        id: last.key,
        pos: "after" as const,
        indicatorTop: lastRect.bottom - listRect.top + itemsEl.scrollTop + 6,
      };
    };

    const updatePointer = (clientX: number, clientY: number) => {
      if (!ghost) return;
      ghost.style.transform = `translate3d(${clientX - startX}px, ${clientY - startY}px, 0) scale(1.015)`;
      const resolved = computeDropTarget(clientY);
      if (resolved && indicator) {
        dropSlot = { id: resolved.id, pos: resolved.pos };
        indicator.style.top = `${Math.round(resolved.indicatorTop)}px`;
        indicator.style.display = "";
      }
    };

    const stopScroll = () => {
      if (scrollRaf) {
        window.cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
      }
    };

    const tickScroll = () => {
      if (!dragging || finished || !itemsEl) { scrollRaf = 0; return; }
      const sRect = itemsEl.getBoundingClientRect();
      const edge = 56;
      let delta = 0;
      if (lastY < sRect.top + edge && itemsEl.scrollTop > 0) {
        delta = -Math.ceil(4 + Math.min(1, (sRect.top + edge - lastY) / edge) * 14);
      } else if (lastY > sRect.bottom - edge && itemsEl.scrollTop + itemsEl.clientHeight < itemsEl.scrollHeight) {
        delta = Math.ceil(4 + Math.min(1, (lastY - (sRect.bottom - edge)) / edge) * 14);
      }
      if (delta !== 0) {
        itemsEl.scrollTop += delta;
        updatePointer(lastX, lastY);
        scrollRaf = window.requestAnimationFrame(tickScroll);
      } else {
        scrollRaf = 0;
      }
    };

    const cleanup = () => {
      stopScroll();
      document.body.classList.remove("things-is-dragging");
      ghost?.remove();
      indicator?.remove();
      ghost = null;
      indicator = null;
      headingDragId = null;
    };

    const detach = () => {
      if (cancelActiveHeadingDrag === onCancel) cancelActiveHeadingDrag = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onCancel);
    };

    const onCancel = () => {
      if (finished) return;
      finished = true;
      detach();
      if (dragging) cleanup();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") { ev.preventDefault(); onCancel(); }
    };

    const onMove = (ev: MouseEvent) => {
      if (finished) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        dragging = true;
        headingDragId = group;
        window.getSelection()?.removeAllRanges();

        ghost = document.createElement("div");
        ghost.className = "things-drag-ghost task-list__heading-ghost";
        const toggle = headingEl.querySelector(".task-list__heading-toggle");
        if (toggle) ghost.appendChild(toggle.cloneNode(true));
        ghost.style.left = `${rect.left}px`;
        ghost.style.top = `${rect.top}px`;
        ghost.style.minWidth = `${Math.min(Math.max(rect.width, 140), 280)}px`;
        ghost.style.transform = "translate3d(0, 0, 0) scale(1.015)";
        document.body.appendChild(ghost);
        document.body.classList.add("things-is-dragging");

        indicator = document.createElement("div");
        indicator.className = "things-drag-indicator task-list__heading-indicator";
        itemsEl.appendChild(indicator);
      }
      updatePointer(ev.clientX, ev.clientY);
      if (!scrollRaf) scrollRaf = window.requestAnimationFrame(tickScroll);
    };

    const onUp = async (ev: MouseEvent) => {
      if (finished) return;
      finished = true;
      detach();
      if (!dragging) return;

      headingJustDragged = true;
      window.setTimeout(() => { headingJustDragged = false; }, 0);

      updatePointer(ev.clientX, ev.clientY);
      const targetSlot = dropSlot;
      cleanup();

      if (!targetSlot || !projectObj || !viewId) return;
      const nextGroups = moveProjectGroup(groupKeys, group, targetSlot.id, targetSlot.pos);
      if (nextGroups.every((id, i) => id === groupKeys[i])) return;
      try {
        await store.projects.reorderHeadings(viewId, nextGroups);
      } catch (error) {
        showMessage(`分组排序保存失败：${(error as Error).message}`, 5000, "error");
      }
    };

    cancelActiveHeadingDrag = onCancel;
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onCancel);
  }

  async function moveHeadingOnMobile(group: string, delta: -1 | 1, event: MouseEvent) {
    event.stopPropagation();
    if (!mobile || !projectObj || !viewId || group === COMPLETED_GROUP) return;
    const groups = [...groupedTasks.keys()].filter((id) => id !== COMPLETED_GROUP);
    const index = groups.indexOf(group);
    const target = groups.indexOf(visibleGroups[visibleGroups.indexOf(group) + delta]);
    if (index < 0 || target < 0) return;
    [groups[index], groups[target]] = [groups[target], groups[index]];
    try {
      await store.projects.reorderHeadings(viewId, groups);
    } catch (error) {
      showMessage(`分组排序保存失败：${(error as Error).message}`, 5000, "error");
    }
  }

  function closeCreateFormWithoutTaskMotion(forSubmit = false) {
    closingCreateForSubmit = forSubmit;
    suppressTaskLayoutMotion = true;
    showCreateForm = false;
    createTarget = null;
    createDestView = undefined;
    createDestViewId = undefined;
    if (createCloseMotionTimer !== null) clearTimeout(createCloseMotionTimer);
    if (forSubmit) {
      tick().then(() => requestAnimationFrame(() => {
        suppressTaskLayoutMotion = false;
        closingCreateForSubmit = false;
      }));
    } else {
      // 取消创建卡时平滑收起 140ms；期间保持 suppressTaskLayoutMotion，避免余项双重 FLIP 拖影
      createCloseMotionTimer = setTimeout(() => {
        createCloseMotionTimer = null;
        suppressTaskLayoutMotion = false;
      }, 170);
    }
  }

  function handleCancelCreate() {
    closeCreateFormWithoutTaskMotion(false);
  }

  // 创建卡片的目标视图上下文（显式携带，不从渲染状态推断——
  // 拖 + 切视图与卡片挂载存在时序差，靠 currentView 推断会让任务落错视图）
  let createDestView: ViewType | undefined = undefined;
  let createDestViewId: string | undefined = undefined;
  let createCardHostEl: HTMLElement | null = null;

  // 打开创建卡片：target=null → 顶部；否则插入到指定分组/索引处
  function openCreate(target: { group: string; index: number } | null, dest?: { view: ViewType; viewId?: string }) {
    // A second plus can fire before the first card's outside click (FAB mouseup),
    // or while a notes-only draft still needs a title. Never replace that draft.
    if (showCreateForm) return;
    createTarget = target;
    createDestView = dest?.view;
    createDestViewId = dest?.viewId;
    showCreateForm = true;
  }

  // 区域详情页的任务有独立区块，普通“+”新建应在该区块内展开，
  // 而不是出现在区域备注上方。其他视图维持原有顶部新建行为。
  function getDefaultCreateTarget(targetView: ViewType): { group: string; index: number } | null {
    return targetView === "area" ? { group: "all", index: 0 } : null;
  }

  // 项目/标签视图点击“+”时，以当前滚动位置为锚点选择分组和插入索引，
  // 避免任务多、页面已下滚时创建卡片仍回到整个页面最上方。
  function getViewportCreateTarget(targetView: ViewType): { group: string; index: number } | null {
    if (!itemsEl || (targetView !== "project" && targetView !== "tag")) {
      return getDefaultCreateTarget(targetView);
    }
    const viewport = itemsEl.getBoundingClientRect();
    const groups = Object.entries(groupBlockRefs)
      .filter(([group, el]) => group !== COMPLETED_GROUP && !!el)
      .map(([group, el]) => {
        const rect = el.getBoundingClientRect();
        const rows = Array.from(el.querySelectorAll(visibleRows)).map((row) => {
          const rowRect = row.getBoundingClientRect();
          return { top: rowRect.top, bottom: rowRect.bottom };
        });
        return { group, top: rect.top, bottom: rect.bottom, rows };
      });
    return findViewportCreateTarget(groups, viewport.top, viewport.bottom)
      || getDefaultCreateTarget(targetView);
  }

  async function openCreateAtCurrentPosition(dest: { view: ViewType; viewId?: string }) {
    const target = getViewportCreateTarget(dest.view);
    if (target && isGroupCollapsed(target.group)) void toggleGroupCollapse(target.group);
    openCreate(target, dest);
    await tick();
    if (mobile && !target && itemsEl) itemsEl.scrollTop = 0;
    createCardHostEl?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  // ========== AI 创建器入口：派发事件，由 App 外壳打开浮窗 ==========
  function openAICreator(target: { group: string; index: number } | null, dest?: { view: ViewType; viewId?: string }) {
    // 计算预设日期（同 createPreset 逻辑）
    const presetDate = computeCreatePreset(target, dest?.view || view)?.startDate;
    window.dispatchEvent(new CustomEvent("things-open-ai", {
      detail: {
        destView: dest?.view,
        destViewId: dest?.viewId,
        presetDate,
      },
    }));
  }

  // Header 内 AI 按钮点击（无落点上下文）
  function openAICreatorDefault() {
    openAICreator(null, { view, viewId });
  }

  function displayOrder(group: Task[], targetView: ViewType) {
    return targetView === 'upcoming'
      ? [...group.filter(task => hasTimeOfDay(task.startDate)), ...group.filter(task => !hasTimeOfDay(task.startDate))]
      : group;
  }

  function orderBucket(targetView: ViewType) {
    const now = Date.now();
    if (targetView === 'anytime' || targetView === 'tag' || targetView === 'area') return (task: Task) => taskDateBucket(task, now);
    if (targetView === 'upcoming') return (task: Task) => `${task.status === 'done'}:${hasTimeOfDay(task.startDate)}`;
    return (task: Task) => String(task.status === 'done');
  }

  function submitCreateGroup(group: Task[], destView: string) {
    const target = activeCreateSlot;
    const task = group[0];
    if (view==='project' && task.projectId===viewId && task.headingId && !projectObj?.headings.some(h=>h.id===task.headingId)) {
      const legacy = sections.find(h=>h.id===task.headingId);
      if (legacy) { task.goalStageId = legacy.stageId; delete task.headingId; }
    }
    const peers = target && groupedTasks.get(target.group);
    const useSlot = target && peers?.length && destView === view &&
      groupTasks([group[0]], view, viewId).get(target.group)?.length;
    const orderPatches = useSlot ? placeCreatedTask(displayOrder(peers, view), target.index, group, orderBucket(view)) : [];
    if (typeof markTaskJustCreated === 'function') markTaskJustCreated(group[0]?.id);
    closeCreateFormWithoutTaskMotion(true);
    return saveSubmission({ group, destView, orderPatches });
  }

  async function saveSubmission(submission: TaskSubmission, retry = false) {
    const failures = failedCreations;
    if (retry) failures.update(entries => entries.map(entry =>
      entry.submission === submission ? { ...entry, retrying: true } : entry));
    try {
      const created = await store.tasks.createTaskGroup(submission.group, submission.orderPatches);
      if (retry) failures.update(entries => entries.filter(entry => entry.submission !== submission));
      const notice = taskCreationNotice(submission.destView, created);
      if (notice) showMessage(notice, 7000);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failure = { submission, message, retrying: false };
      failures.update(entries => [...entries.filter(entry => entry.submission !== submission), failure]);
      showMessage(`「${submission.group[0].title}」未保存，草稿已保留，可在任务列表重试。`, 7000, 'error');
    }
  }

  // 处理拖拽排序
  // DragSort 的 fromIndex/toIndex 是组内相对索引（每个分组各有一个 DragSort 实例），
  // 必须先映射回全局列表，否则多分组视图（今天/今晚、计划按日期分组）会移错任务。
  async function handleReorder(e: CustomEvent, groupItems: Task[]) {
    if (!groupItems?.length) return;
    await commitTaskDrop(async () => {
      const drop = e.detail as TaskDropPosition;
      // Clamp a project drop to the moved row's status, keeping the other ranks intact.
      let peers = groupItems;
      let target = drop;
      if (view === 'project') {
        const moved = groupItems.find(t => t.id === drop.id);
        const rest = groupItems.filter(t => t.id !== drop.id);
        const slot = drop.beforeId === undefined ? drop.toIndex :
          drop.beforeId === null ? rest.length : rest.findIndex(t => t.id === drop.beforeId);
        if (slot < 0) throw new Error('拖动的目标位置已变化，请重新拖动');
        const sameStatus = (t: Task) => t.status === moved?.status;
        peers = groupItems.filter(sameStatus);
        target = { id: drop.id, toIndex: rest.slice(0, slot).filter(sameStatus).length };
      }
      const patches = planTaskOrder(peers, target, orderBucket(view));
      if (patches.length) await store.tasks.updateTasksBatch(patches);
    });
  }

  // —— 跨组拖拽（今天视图：今天/今晚；计划视图：各日期分组）→ 任务日期随落点分组调整 ——
  function blockContains(group: string, clientY: number, clientX?: number): boolean {
    const el = groupBlockRefs[group];
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return clientY >= r.top && clientY <= r.bottom && (clientX === undefined || clientX >= r.left && clientX <= r.right);
  }

  function trackDragOver(e: { clientX: number; clientY: number }) {
    let over: string | null = null;
    for (const key of Object.keys(dragSortRefs)) {
      if (key === COMPLETED_GROUP || isGroupCollapsed(key)) continue;
      if (blockContains(key, e.clientY, e.clientX)) {
        over = key;
        break;
      }
    }
    // 悬停组变化时，收起上一个目标组的避让槽位与指引线
    if (dragOverGroup && dragOverGroup !== over && dragOverGroup !== dragFromGroup) {
      dragSortRefs[dragOverGroup]?.clearGap();
    }
    dragOverGroup = over;
    // 跨组拖拽：在目标组内撑开槽位（后续任务下移避让）+ 指引线；
    // 槽位高度 = 被拖任务高度（从源组 DragSort 取）
    if (over && over !== dragFromGroup && dragSortRefs[over]) {
      const gapH = dragSortRefs[dragFromGroup!]?.getItemHeight() || 40;
      dragSortRefs[over].showGapAt(e.clientY, gapH);
    }
  }

  function trackTouchDragOver(e: TouchEvent) {
    const touch = e.touches[0];
    if (touch) trackDragOver({ clientY: touch.clientY, clientX: touch.clientX } as MouseEvent);
  }

  function handleGroupDragStart(group: string) {
    dragFromGroup = group;
    document.addEventListener("mousemove", trackDragOver);
    document.addEventListener("mousemove", trackNavHover);
    if (mobile) document.addEventListener("touchmove", trackTouchDragOver, { passive: true });
  }

  function handleGroupDragEnd() {
    // 清理所有分组可能残留的避让位移与指引线（源组位移由 DragSort cleanup 处理，目标组在这里）
    for (const key of Object.keys(dragSortRefs)) {
      dragSortRefs[key]?.clearGap(true);
    }
    dragFromGroup = null;
    dragOverGroup = null;
    document.removeEventListener("mousemove", trackDragOver);
    document.removeEventListener("touchmove", trackTouchDragOver);
    clearNavHover();
  }

  // 落点不在源分组内 → 把任务日期改到落点分组
  function handleDrop(e: CustomEvent) {
    const { id, clientX, clientY, fromGroup, withinSelf } = e.detail;
    if (withinSelf) return;

    // 优先判定侧边栏落点：拖任务到「某天/收件箱/今天/随时/日志/项目/区域」直接转换归属
    const nav = acceptableNavAt(clientX, clientY);
    if (nav) {
      void commitTaskDrop(() => moveTaskToView(id, nav.dataset.view as ViewType, nav.dataset.id));
      return;
    }

    // 其余：列表内跨组落点
    for (const key of Object.keys(dragSortRefs)) {
      if (key === COMPLETED_GROUP || key === fromGroup || isGroupCollapsed(key) || !blockContains(key, clientY, clientX)) continue;
      const toIndex = dragSortRefs[key] ? dragSortRefs[key].computeInsertIndex(clientY) : 0;
      void commitTaskDrop(() => moveTaskToGroup(id, key, toIndex));
      return;
    }
  }

  // 侧边栏上可接收任务拖入的视图（计划需要具体日期不接收、标签/总览页不接收）
  function acceptableNavAt(x: number, y: number): HTMLElement | null {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const nav = el?.closest(".things-nav__item[data-view]") as HTMLElement | null;
    if (!nav) return null;
    const nv = nav.dataset.view;
    if (nv === "someday" || nv === "inbox" || nv === "today" || nv === "anytime" || nv === "log") return nav;
    if ((nv === "project" || nv === "area") && nav.dataset.id) return nav;
    return null;
  }

  // 任务拖拽中：悬停可接收的侧边栏视图时高亮（与 FAB 拖拽同款 is-drop-hover）
  function trackNavHover(e: MouseEvent) {
    document.querySelectorAll(".things-nav__item.is-drop-hover").forEach((n) => n.classList.remove("is-drop-hover"));
    const nav = acceptableNavAt(e.clientX, e.clientY);
    if (nav) nav.classList.add("is-drop-hover");
  }

  function clearNavHover() {
    document.querySelectorAll(".things-nav__item.is-drop-hover").forEach((n) => n.classList.remove("is-drop-hover"));
    document.removeEventListener("mousemove", trackNavHover);
  }

  // 拖任务到侧边栏视图：按目标视图语义转换任务（移动后给出 toast，避免"任务消失了"的错觉）
  async function moveTaskToView(taskId: string, targetView: ViewType, targetId?: string) {
    const task = sortedTasks.find((t) => t.id === taskId);
    if (!task) return;

    let changes: Partial<Task> | null = null;
    let toast = "";
    switch (targetView) {
      case "someday":
        changes = { someday: true, startDate: undefined };
        toast = "已移到某天";
        break;
      case "today": {
        const d = new Date();
        d.setHours(0, 0, 0, 0);
        changes = { someday: false, startDate: d.getTime() };
        toast = "已移到今天";
        break;
      }
      case "inbox":
        changes = { someday: false, startDate: undefined, projectId: undefined, areaId: undefined, headingId: undefined };
        toast = "已移到收件箱";
        break;
      case "anytime":
        changes = { someday: false, startDate: undefined };
        toast = "已移到随时";
        break;
      case "log":
        changes = { status: "done", completedDate: Date.now() };
        toast = "已完成，移入日志";
        break;
      case "project":
        if (targetId) {
          changes = { projectId: targetId, areaId: undefined, headingId: undefined, someday: false };
          toast = "已移到项目";
        }
        break;
      case "area":
        if (targetId) {
          changes = { areaId: targetId, projectId: undefined, headingId: undefined, someday: false };
          toast = "已移到区域";
        }
        break;
      default:
        return; // 计划/标签/总览页不接收拖入（计划需要具体日期，在视图内按日期组拖）
    }
    if (!changes) return;

    await store.tasks.updateTask(taskId, changes);
    if (toast) showMessage(toast);
  }

  // 跨组移动：由落点分组推算新日期，再原位写回全局 order（与 handleReorder 同机制）
  async function moveTaskToGroup(taskId: string, toGroup: string, toIndex: number) {
    if (toGroup === COMPLETED_GROUP) return;
    const task = sortedTasks.find((t) => t.id === taskId);
    if (!task) return;

    let changes: Partial<Task> | null = null;
    if (view === "upcoming") {
      // 日期组 key = 当天 0 点时间戳；月度组 key = "m-YYYY-M"。
      // 保留任务原有的时/分（日程行拖到新日期仍是同一时刻）。
      // 注意：拖到月度组时目标日期取「月初」与「近 7 天窗口后一天」的较晚者——
      // 若月初（如 8/1）还在日期窗口内，直接落 1 号会让任务掉回日期组而"消失"。
      const nd = toGroup.startsWith("m-")
        ? (() => {
            const [y, m] = toGroup.slice(2).split("-").map(Number);
            const monthStart = new Date(y, m, 1);
            const afterWindow = new Date();
            afterWindow.setHours(0, 0, 0, 0);
            afterWindow.setDate(afterWindow.getDate() + 8); // 近 7 天窗口（明天起 7 天）的后一天
            return monthStart.getTime() < afterWindow.getTime() ? afterWindow : monthStart;
          })()
        : new Date(Number(toGroup));
      if (isNaN(nd.getTime())) return;
      const orig = task.startDate ? new Date(task.startDate) : new Date();
      nd.setHours(orig.getHours(), orig.getMinutes(), 0, 0);
      changes = { startDate: nd.getTime() };
    } else if (view === "today") {
      // 今天组 = 当天 0 点；今晚组 = 当天 18:00（isThisEvening 的判定条件）
      const nd = new Date();
      nd.setHours(toGroup === "今晚" ? 18 : 0, 0, 0, 0);
      changes = { startDate: nd.getTime() };
    } else if (view === "project") {
      // 标题分组互拖：改 headingId（"none"/"all" = 未分组）
      const section = sections.find(h=>h.id===toGroup);
      const real = projectObj?.headings.some(h=>h.id===toGroup);
      changes = { headingId: real ? toGroup : undefined, goalStageId: real ? undefined : section?.stageId };
    } else {
      return;
    }

    const targetMembers = displayOrder(groupedTasks.get(toGroup) || [], view);
    if (view === 'project') {
      // Visible open rows are always a prefix, even when completed rows are hidden.
      const moved = { ...task };
      const patches = placeCreatedTask(targetMembers, toIndex, [moved], orderBucket(view));
      await store.tasks.updateTasksBatch([...patches, { id: taskId, changes: { ...changes, order: moved.order } }]);
      return;
    }
    const newSeq = [...targetMembers];
    newSeq.splice(toIndex, 0, task);
    const affected = new Set([...targetMembers.map((t) => t.id), task.id]);
    let si = 0;
    const newTasks = [...sortedTasks].map((t) => (affected.has(t.id) ? newSeq[si++] : t));

    await store.tasks.updateTasksBatch(
      newTasks.map((t, i) => ({
        id: t.id,
        changes: t.id === taskId ? { ...changes, order: i } : { order: i },
      })),
    );
  }

  // —— 悬浮 + 按钮：点击=当前视图新建；按住可拖到侧边栏视图 / 任务列表，松手即在对应视图新建 ——
  let fabBtnEl: HTMLButtonElement;
  let aiFabBtnEl: HTMLButtonElement;
  let cancelActiveFabDrag: (() => void) | null = null;
  const fabReboundTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

  // 允许新建任务的侧边栏落点（排除日志/总览页/标签/搜索；项目/区域须有具体 id）
  function isCreatableNav(nav: HTMLElement): boolean {
    const view = nav.dataset.view;
    if (!view) return false;
    // 日志、各类总览页、标签视图与搜索都不作为拖拽新建落点
    if (view === "log" || view === "projects" || view === "areas" || view === "tags" || view === "tag" || view === "search") return false;
    if (view === "project" || view === "area") return !!nav.dataset.id;
    return true; // inbox/today/upcoming/anytime/someday
  }

  // 通用拖拽处理器：支持 "+" 和 "✨" 两个按钮
  function handleFabDragDown(
    e: MouseEvent | TouchEvent,
    fab: HTMLButtonElement,
    onDrop: (
      target: { group: string; index: number } | null,
      dest: { view: ViewType; viewId?: string },
      interaction: 'click' | 'drop'
    ) => void
  ) {
    if ('button' in e && e.button !== 0) return;
    const startPoint = 'touches' in e ? e.touches[0] : e;
    if (!startPoint) return;
    e.preventDefault();
    const pendingRebound = fabReboundTimers.get(fab);
    if (pendingRebound) {
      clearTimeout(pendingRebound);
      fabReboundTimers.delete(fab);
      fab.style.cssText = "";
      fab.classList.remove("is-dragging");
    }
    const startX = startPoint.clientX;
    const startY = startPoint.clientY;
    const touchInteraction = 'touches' in e;
    const home = fab.getBoundingClientRect(); // 按钮原位（用于回弹）
    let dragging = false;
    let hoverNav: HTMLElement | null = null;
    let overList = false;
    let openTimer: any = null;        // 侧边栏悬停→延迟切换视图（避免扫过快速切换）
    let indicator: HTMLElement | null = null; // 列表插入位置指示线
    let insertTarget: { group: string; index: number } | null = null; // 插入目标（分组 + 组内索引）

    // 计算插入目标：光标落在哪个分组 + 分组内的索引
    const computeInsertTarget = (cursorY: number): { group: string; index: number } | null => {
      const entries = Object.entries(groupBlockRefs).filter(([key, el]) => key !== COMPLETED_GROUP && el) as [string, HTMLElement][];
      if (entries.length === 0) return null;
      for (const [gk, el] of entries) {
        const r = el.getBoundingClientRect();
        if (cursorY >= r.top && cursorY <= r.bottom) {
          const rows = Array.from(el.querySelectorAll(visibleRows));
          let idx = rows.length;
          for (let i = 0; i < rows.length; i++) {
            const rc = rows[i].getBoundingClientRect();
            if (cursorY < rc.top + rc.height / 2) { idx = i; break; }
          }
          return { group: gk, index: idx };
        }
      }
      // 兜底：在所有分组之上 → 第一分组最前；在所有分组之下 → 最后分组末尾
      if (cursorY < entries[0][1].getBoundingClientRect().top) return { group: entries[0][0], index: 0 };
      const last = entries[entries.length - 1];
      return { group: last[0], index: last[1].querySelectorAll(visibleRows).length };
    };

    const clearNav = () => {
      document.querySelectorAll(".things-nav__item.is-drop-hover").forEach((el) => el.classList.remove("is-drop-hover"));
      hoverNav = null;
    };
    const cancelOpen = () => {
      if (openTimer) { clearTimeout(openTimer); openTimer = null; }
    };
    const clearIndicator = () => {
      if (indicator) { indicator.remove(); indicator = null; }
      if (itemsEl) itemsEl.classList.remove("is-drop-hover");
      overList = false;
    };

    // 插入指示线：靠近任务行间隙时吸附到插入边界；空分组（无任务行）内则跟随光标，
    // 保证计划视图里每个日期/月份组（含空组）都有提示。移动带过渡动画。
    const moveIndicator = (cursorY: number) => {
      if (!itemsEl) return;
      const rows = Array.from(itemsEl.querySelectorAll<HTMLElement>(visibleRows));
      const box = itemsEl.getBoundingClientRect();
      const horizontalInset = mobile ? 12 : (parseFloat(getComputedStyle(itemsEl).paddingLeft) || 48);
      const left = box.left + horizontalInset;
      const width = Math.max(40, box.width - horizontalInset * 2);
      const minTop = box.top + 16;
      const maxBottom = box.bottom - 16;

      let y = cursorY; // 默认跟随光标（空分组里也始终有提示）
      if (rows.length > 0) {
        // 光标所在的行间隙（插入边界）
        let idx = rows.length;
        for (let i = 0; i < rows.length; i++) {
          const rc = rows[i].getBoundingClientRect();
          if (cursorY < rc.top + rc.height / 2) { idx = i; break; }
        }
        let boundary: number;
        if (idx === 0) boundary = rows[0].getBoundingClientRect().top - 5;
        else if (idx >= rows.length) boundary = rows[rows.length - 1].getBoundingClientRect().bottom + 5;
        else boundary = (rows[idx - 1].getBoundingClientRect().bottom + rows[idx].getBoundingClientRect().top) / 2;
        // 光标靠近行间隙就吸附到边界；离得远（落在空分组）则跟随光标
        if (Math.abs(cursorY - boundary) <= 30) y = boundary;
      }
      y = Math.max(minTop, Math.min(maxBottom, y));
      insertTarget = computeInsertTarget(cursorY);

      if (!indicator) {
        indicator = document.createElement("div");
        indicator.style.cssText = "position:fixed;height:3px;border-radius:2px;background:var(--b3-theme-primary);box-shadow:0 0 10px var(--b3-theme-primary);z-index:10000;pointer-events:none;transition:top 0.15s ease,left 0.15s ease,width 0.15s ease;";
        document.body.appendChild(indicator);
      }
      indicator.style.left = `${left}px`;
      indicator.style.width = `${width}px`;
      indicator.style.top = `${y - 1.5}px`;
      itemsEl.classList.add("is-drop-hover");
      overList = true;
    };

    const onMove = (ev: MouseEvent | TouchEvent) => {
      const point = 'touches' in ev ? ev.touches[0] : ev;
      if (!point) return;
      if ('touches' in ev) ev.preventDefault();
      if (!dragging) {
        if (Math.abs(point.clientX - startX) < 7 && Math.abs(point.clientY - startY) < 7) return; // 阈值：区分点击与拖动
        // 进入拖拽：按钮本体脱离原布局跟随光标（不做幽灵）
        dragging = true;
        if (touchInteraction) {
          try { navigator.vibrate?.(12); } catch { /* optional */ }
        }
        fab.classList.add("is-dragging");
        fab.style.position = "fixed";
        fab.style.left = `${home.left}px`;
        fab.style.top = `${home.top}px`;
        fab.style.zIndex = "10000";
        fab.style.pointerEvents = "none"; // 让命中检测"透过"按钮看到下方内容
      }
      // 按钮跟随光标（保持抓取时偏移，不跳变）
      fab.style.left = `${home.left + (point.clientX - startX)}px`;
      fab.style.top = `${home.top + (point.clientY - startY)}px`;

      // 命中检测：侧边栏导航项 / 任务列表
      clearNav();
      cancelOpen();
      clearIndicator();
      const el = document.elementFromPoint(point.clientX, point.clientY) as HTMLElement | null;
      if (!el) return;
      const nav = el.closest(".things-nav__item[data-view]") as HTMLElement | null;
      if (nav && isCreatableNav(nav)) {
        nav.classList.add("is-drop-hover");
        hoverNav = nav;
        // 悬停 120ms 打开对应页（已是当前视图则不重复切换）
        const nv = nav.dataset.view as ViewType;
        const nid = nav.dataset.id;
        if (nv !== view || (nid || undefined) !== viewId) {
          openTimer = setTimeout(() => {
            window.dispatchEvent(new CustomEvent("things-navigate", { detail: { view: nv, viewId: nid } }));
          }, 120);
        }
        return;
      }
      if (itemsEl && itemsEl.contains(el)) {
        moveIndicator(point.clientY);
      }
    };

    let finished = false;
    const finish = (cancelled = false) => {
      if (finished) return;
      finished = true;
      if (cancelActiveFabDrag === onCancel) cancelActiveFabDrag = null;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onUp);
      document.removeEventListener("touchcancel", onCancel);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onCancel);
      cancelOpen();
      if (!dragging) {
        if (!cancelled) onDrop(null, { view, viewId }, 'click'); // 直接点击 → 当前视图顶部
        return;
      }
      const nav = hoverNav;
      const list = overList;
      clearNav();
      clearIndicator();

      // 回弹原位：弹性动画归位后恢复原有布局样式
      fab.style.transition = "left 0.4s cubic-bezier(0.34,1.56,0.64,1), top 0.4s cubic-bezier(0.34,1.56,0.64,1), transform 0.4s cubic-bezier(0.34,1.56,0.64,1)";
      fab.style.left = `${home.left}px`;
      fab.style.top = `${home.top}px`;
      fab.style.transform = "scale(1)";
      const timer = setTimeout(() => {
        if (fabReboundTimers.get(fab) === timer) fabReboundTimers.delete(fab);
        fab.style.cssText = ""; // 清空内联样式，交还 CSS（absolute 右下角）
        fab.classList.remove("is-dragging");
      }, 420);
      fabReboundTimers.set(fab, timer);

      if (!cancelled && nav) {
        // 在侧边栏视图上松手 → 打开该视图并在顶部弹出
        const nv = nav.dataset.view as ViewType;
        const nid = nav.dataset.id;
        window.dispatchEvent(new CustomEvent("things-navigate", { detail: { view: nv, viewId: nid } }));
        onDrop(null, { view: nv, viewId: nid }, 'drop');
      } else if (!cancelled && list) {
        // 在任务列表上松手 → 在插入位置弹出
        onDrop(insertTarget, { view, viewId }, 'drop');
      }
      // 两者都不是：仅回弹，不做任何操作
    };

    const onUp = () => finish(false);
    const onCancel = () => finish(true);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish(true);
      }
    };
    cancelActiveFabDrag = onCancel;
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onCancel);

    if (touchInteraction) {
      document.addEventListener("touchmove", onMove, { passive: false });
      document.addEventListener("touchend", onUp);
      document.addEventListener("touchcancel", onCancel);
    } else {
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    }
  }

  // "+" 按钮拖拽
  function handleFabMouseDown(e: MouseEvent) {
    handleFabDragDown(e, fabBtnEl, (target, dest) => {
      const isCurrentView = dest.view === view && dest.viewId === viewId;
      if (!target && isCurrentView) openCreateAtCurrentPosition(dest);
      else openCreate(target || getDefaultCreateTarget(dest.view), dest);
    });
  }

  function handleFabTouchStart(e: TouchEvent) {
    handleFabDragDown(e, fabBtnEl, (target, dest) => {
      const isCurrentView = dest.view === view && dest.viewId === viewId;
      if (!target && isCurrentView) openCreateAtCurrentPosition(dest);
      else openCreate(target || getDefaultCreateTarget(dest.view), dest);
    });
  }

  // "✨" 按钮拖拽
  function handleAIFabMouseDown(e: MouseEvent) {
    handleFabDragDown(e, aiFabBtnEl, (target, dest, interaction) => {
      if (interaction === 'click' && aiPanelRestorable) {
        dispatch('restoreAiPanel');
        return;
      }
      openAICreator(target, dest);
    });
  }

  // 视图标题（依赖 refreshKey：项目改名后标题同步刷新）
  $: viewTitle = getViewTitle(view, viewId, refreshKey);

  const PROJECT_RING_CIRCUMFERENCE = 2 * Math.PI * 9.2;

  // 项目视图：项目对象、活跃任务与头部进度摘要
  $: projectObj = readProject(view, viewId, refreshKey, store);
  // The old per-group keys do not represent a workspace preference.
  const preferenceKey = 'things.project.hideCompleted.' +
    ((window as any).siyuan?.config?.system?.workspaceDir || store.storage?.docId || 'local');
  let hideCompleted = true;
  let completionOverrides = new Set<string>();
  try { hideCompleted = localStorage.getItem(preferenceKey) !== 'false'; } catch { /* session only */ }

  function setHidden(value: boolean) {
    hideCompleted = value;
    completionOverrides = new Set();
  }
  function toggleCompleted() {
    const value = !hideCompleted;
    try { localStorage.setItem(preferenceKey, String(value)); } catch { /* session only */ }
    window.dispatchEvent(new CustomEvent(preferenceKey, { detail: value }));
  }
  onMount(() => {
    const sync = (event: Event) => setHidden((event as CustomEvent<boolean>).detail);
    const storage = (event: StorageEvent) => {
      if (event.key === preferenceKey) setHidden(event.newValue !== 'false');
    };
    window.addEventListener(preferenceKey, sync);
    window.addEventListener('storage', storage);
    return () => {
      window.removeEventListener(preferenceKey, sync);
      window.removeEventListener('storage', storage);
    };
  });
  function setGroupHidden(group: string, hidden: boolean) {
    const overrides = new Set(completionOverrides);
    if (hidden === hideCompleted) overrides.delete(group);
    else overrides.add(group);
    completionOverrides = overrides;
    if (hidden) return;
    localCollapsedOverrides = { ...localCollapsedOverrides, [group]: false };
  }
  $: sections = projectObj ? projectSections(projectObj) : [];
  $: timeline = projectObj ? projectProgress(projectObj,projectTasks) : undefined;

  async function revealProjectTask(event: CustomEvent) {
    const { viewId: projectId, taskId } = event.detail;
    await tick();
    if (view !== 'project' || viewId !== projectId || !taskId) return;
    scrollProjectToTop();
    selectedViewFilterKey = undefined;
    await tick();
    if (view !== 'project' || viewId !== projectId) return;
    for (const [group, tasks] of groupedTasks) {
      if (!tasks.some(task => task.id === taskId)) continue;
      if (tasks.some(task => task.id === taskId && task.status === 'done')) setGroupHidden(group, false);
      if (isGroupCollapsed(group)) {
        // Reveal locally without writing a new folding preference to the project.
        localCollapsedOverrides = { ...localCollapsedOverrides, [group]: false };
      }
      break;
    }
  }

  function scrollProjectToTop() {
    if (itemsEl) itemsEl.scrollTop = 0;
  }
  $: projectTasks = readProjectTasks(view, viewId, refreshKey, store);
  $: projectStats = computeProjectStats(projectObj, projectTasks);
  $: showInlineProjectMeta =
    view === "project" && !!projectObj && !mobile && aiMode !== "header" && aiMode !== "compact" && listWidth >= 680;

  function computeProjectStats(project: Project | undefined, list: Task[]) {
    const active = list.filter((t) => !t.parentId && t.status !== "canceled");
    const total = active.length;
    const done = active.filter(t => t.status==='done').length;

    const percent = total === 0 ? 0 : Math.round((done / total) * 100);
    const isComplete = total > 0 && done === total;
    const dashOffset = PROJECT_RING_CIRCUMFERENCE * (1 - percent / 100);
    const deadlineOverdue = project?.deadline ? isOverdue(project.deadline) && project.status === "active" : false;
    const statusMap: Partial<Record<ProjectStatus, { label: string; klass: string }>> = {
      onhold: { label: "已暂停", klass: "is-onhold" },
      completed: { label: "已完成", klass: "is-completed" },
      canceled: { label: "已作废", klass: "is-canceled" },
    };
    return {
      total,
      done,
      percent,
      isComplete,
      dashOffset,
      deadlineOverdue,
      statusMeta: project ? statusMap[project.status] ?? null : null,
    };
  }
  // 区域/标签视图：响应式读取，颜色或名称修改后头部立即刷新
  $: areaObj = readArea(view, viewId, refreshKey, store);
  $: areaProjects = readAreaProjects(view, viewId, refreshKey, store);
  $: tagObj = readTag(view, viewId, refreshKey, store);
  $: if (selectedAreaProjectId && !areaProjects.some((project) => project.id === selectedAreaProjectId)) {
    selectedAreaProjectId = undefined;
  }

  function readProject(v: ViewType, id: string | undefined, _key: number, s: typeof store) {
    return v === "project" && id ? s.projects.get(id) : undefined;
  }

  function readProjectTasks(v: ViewType, id: string | undefined, _key: number, s: typeof store) {
    return v === "project" && id ? s.tasks.getProjectTasks(id) : [];
  }

  function readArea(v: ViewType, id: string | undefined, _key: number, s: typeof store) {
    return v === "area" && id ? s.areas.get(id) : undefined;
  }

  function readAreaProjects(v: ViewType, id: string | undefined, _key: number, s: typeof store) {
    return v === "area" && id ? s.projects.getAreaProjects(id).sort((a, b) => a.order - b.order) : [];
  }

  function readTag(v: ViewType, id: string | undefined, _key: number, s: typeof store) {
    return v === "tag" && id ? s.tags.get(id) : undefined;
  }

  function getViewTitle(view: ViewType, viewId?: string, _key?: number): string {
    const titles: Record<string, string> = {
      inbox: "收件箱",
      today: "今天",
      upcoming: "计划",
      anytime: "随时",
      someday: "某天",
      log: "日志",
      projects: "项目",
      areas: "区域",
      tags: "标签",
      search: "搜索",
    };

    if (view === "project" && viewId) {
      const p = store.projects.get(viewId);
      return p?.name || "项目";
    }
    if (view === "area" && viewId) {
      const a = store.areas.get(viewId);
      return a?.name || "区域";
    }
    if (view === "tag" && viewId) {
      const t = store.tags.get(viewId);
      return t?.name || "标签";
    }

    return titles[view] || "Things";
  }

  // 视图图标（映射表唯一来源：src/icons/index.ts，与侧边栏/标签页共用同一套 SVG）
  $: viewIcon = getViewIconId(view);

  // 空状态图标 + 文案
  $: emptyState = getEmptyState(view);

  function getEmptyState(view: ViewType): { icon: string; text: string } {
    const map: Record<string, { icon: string; text: string }> = {
      inbox: { icon: "iconThingsInbox", text: "收件箱为空" },
      today: { icon: "iconThingsToday", text: "今天没有任务" },
      upcoming: { icon: "iconThingsCalendar", text: "没有计划任务" },
      anytime: { icon: "iconThingsAnytime", text: "没有随时任务" },
      someday: { icon: "iconThingsSomeday", text: "没有某天任务" },
      log: { icon: "iconThingsLog", text: "日志簿为空" },
      search: { icon: "iconThingsSearch", text: "未找到匹配任务" },
    };
    return map[view] || { icon: "iconThings", text: "暂无任务" };
  }

  // 视图收纳逻辑说明
  function getViewDescription(v: ViewType): string {
    const desc: Record<string, string> = {
      inbox: "未分配日期、项目、区域或标签的任务会出现在这里",
      today: "开始日期或截止日期为今天的任务",
      upcoming: "开始日期在未来的任务，到日期后自动进入今天",
      anytime: "所有现在能做的活跃任务，包括今天的任务",
      someday: "暂无计划的灵感想法，定期回顾",
      log: "已完成的任务存档",
    };
    return desc[v] || "";
  }
</script>

<svelte:window on:things-reveal-project-task={revealProjectTask} />

<div class="task-list" use:observeListWidth class:is-compact={aiMode === 'compact'} class:is-mobile={mobile} class:is-tag-view={view === 'tag'}>
  <!-- 大标题 -->
  <div class="task-list__header" class:is-scrolled={isListScrolled}>
    <div
      class="task-list__header-top has-border"
      class:has-project-menu={view === "project" && !!projectObj}
      class:is-project-header={view === "project" && !!projectObj}
    >
      {#if view === "project" && projectObj}
        <span
          class="task-list__project-ring"
          class:is-complete={projectStats.isComplete}
          role="progressbar"
          aria-label={`项目任务完成进度 ${projectStats.percent}%`}
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={projectStats.percent}
          title={`已完成 ${projectStats.done} / 共 ${projectStats.total} 项任务（${projectStats.percent}%）`}
        >
          <svg width="30" height="30" viewBox="1.8 1.8 20.4 20.4" aria-hidden="true">
            <circle
              class="task-list__project-ring-track"
              cx="12"
              cy="12"
              r="9.2"
              fill="none"
              stroke-width="1.25"
            />
            {#if projectStats.percent > 0}
              <circle
                class="task-list__project-ring-arc"
                cx="12"
                cy="12"
                r="9.2"
                fill="none"
                stroke-width="1.25"
                stroke-linecap="round"
                stroke-dasharray={PROJECT_RING_CIRCUMFERENCE}
                stroke-dashoffset={projectStats.dashOffset}
                transform="rotate(-90 12 12)"
              />
            {/if}
            <text
              x="12"
              y="12"
              dy="0.35em"
              text-anchor="middle"
              fill="currentColor"
              font-size={projectStats.percent === 100 ? 6.2 : 7.2}
            >{projectStats.percent}%</text>
          </svg>
        </span>
      {:else if view === "tag" && viewId}
        {#if tagObj?.color}
          <span class="task-list__tag-dot" style="background: {tagObj.color}"></span>
        {:else}
          <Icon name={viewIcon} size={22} color="var(--b3-theme-on-background)" />
        {/if}
      {:else}
        <Icon name={viewIcon} size={22} color="var(--b3-theme-on-background)" />
      {/if}
      <h1 class="task-list__title" title={viewTitle}>{viewTitle}</h1>
      {#if showInlineProjectMeta && projectObj}
        <div class="task-list__project-meta">

          {#if projectObj.deadline}
            <span class="task-list__project-deadline" class:is-overdue={projectStats.deadlineOverdue}>
              <Icon name="iconThingsFlag" size={12} />
              {formatDateFull(projectObj.deadline)}
            </span>
          {/if}
          {#if projectStats.statusMeta}
            <span class="task-list__project-badge {projectStats.statusMeta.klass}">{projectStats.statusMeta.label}</span>
          {/if}
        </div>
      {/if}

      <!-- Header 操作区（AI_HEADER / COMPACT 状态：AI Button 移到 Header） -->
      {#if !mobile && aiEnabled && aiMode === 'header'}
        <div class="task-list__header-actions">
          <button class="task-list__header-btn" title="AI 任务整理" on:click={openAICreatorDefault}>
            <svg><use xlink:href="#iconThingsSparkles" /></svg>
            <span>AI</span>
          </button>
          <button class="task-list__header-btn" title="新建任务" on:click={() => openCreateAtCurrentPosition({ view, viewId })}>
            <svg><use xlink:href="#iconThingsAdd" /></svg>
          </button>
        </div>
      {:else if aiEnabled && aiMode === 'compact'}
        <div class="task-list__header-actions">
          <button class="task-list__header-btn task-list__header-btn--mini" title="AI 任务整理" on:click={openAICreatorDefault}>
            <svg><use xlink:href="#iconThingsSparkles" /></svg>
          </button>
        </div>
      {/if}
      {#if view === "project" && projectObj}
        <ProjectMenu {hideCompleted} on:togglecompleted={toggleCompleted} store={store} project={projectObj} {mobile} on:addheading={startAddHeading} />
      {/if}
    </div>
    {#if getViewDescription(view)}
      <p class="task-list__description">{getViewDescription(view)}</p>
    {/if}
    {#if view === "area" && areaObj}
      <div class="task-list__filter-shell">
        <div
          class="task-list__area-tabs"
          style={!mobile && filterTwoRowMaxHeight ? `max-height: ${filterBarExpanded ? (filterFullHeight || 600) : filterTwoRowMaxHeight}px;` : undefined}
          use:observeFilterBar={filterMeasureKey}
          role="tablist"
          aria-label="项目筛选"
        >
          <button
            type="button"
            role="tab"
            data-filter-pill
            aria-selected={!selectedAreaProjectId}
            class="task-list__area-tab"
            class:is-active={!selectedAreaProjectId}
            on:click={() => applyFilterChange(() => (selectedAreaProjectId = undefined))}
          >全部</button>
          {#each areaProjects as project (project.id)}
            <button
              type="button"
              role="tab"
              data-filter-pill
              aria-selected={selectedAreaProjectId === project.id}
              class="task-list__area-tab"
              class:is-active={selectedAreaProjectId === project.id}
              title={project.name}
              on:click={() => applyFilterChange(() => (selectedAreaProjectId = project.id))}
            ><span class="task-list__filter-label">{project.name}</span></button>
          {/each}
        </div>
        {#if !mobile && filterHiddenCount > 0}
          <button
            type="button"
            class="task-list__filter-more"
            aria-expanded={filterBarExpanded}
            on:click={() => (filterBarExpanded = !filterBarExpanded)}
          >
            <span>{filterBarExpanded ? "收起多余项" : `+${filterHiddenCount} 展开更多`}</span>
            <Disclosure expanded={filterBarExpanded} />
          </button>
        {/if}
      </div>
    {:else if isTagFilterableView(view) && viewFilterOptions.length > 0}
      <div class="task-list__filter-shell">
        <div
          class="task-list__area-tabs task-list__category-tabs"
          style={!mobile && filterTwoRowMaxHeight ? `max-height: ${filterBarExpanded ? (filterFullHeight || 600) : filterTwoRowMaxHeight}px;` : undefined}
          use:observeFilterBar={filterMeasureKey}
          role="tablist"
          aria-label="分类筛选"
        >
          <button
            type="button"
            role="tab"
            data-filter-pill
            aria-selected={!effectiveViewFilterKey}
            class="task-list__area-tab"
            class:is-active={!effectiveViewFilterKey}
            on:click={() => applyFilterChange(() => (selectedViewFilterKey = undefined))}
          >全部</button>
          {#each viewScopeOptions as option (option.key)}
            <button
              type="button"
              role="tab"
              data-filter-pill
              aria-selected={effectiveViewFilterKey === option.key}
              class="task-list__area-tab"
              class:is-active={effectiveViewFilterKey === option.key}
              title={`${option.kind === "project" ? "项目" : "区域"}：${option.name}`}
              on:click={() => applyFilterChange(() => (selectedViewFilterKey = toggleViewFilterSelection(selectedViewFilterKey, option.key)))}
            >
              <Icon
                name={option.kind === "project" ? "iconThingsFolder" : "iconThingsLayers"}
                size={12}
                klass="task-list__filter-icon"
              />
              <span class="task-list__filter-label">{option.name}</span>
            </button>
          {/each}
          {#if viewScopeOptions.length > 0 && viewTagOptions.length > 0}
            <span class="task-list__filter-sep" aria-hidden="true"></span>
          {/if}
          {#each viewTagOptions as option (option.key)}
            <button
              type="button"
              role="tab"
              data-filter-pill
              aria-selected={effectiveViewFilterKey === option.key}
              class="task-list__area-tab"
              class:is-active={effectiveViewFilterKey === option.key}
              title={`标签：${option.name}`}
              on:click={() => applyFilterChange(() => (selectedViewFilterKey = toggleViewFilterSelection(selectedViewFilterKey, option.key)))}
            >
              {#if option.color}
                <span class="task-list__filter-dot" style="background: {option.color}"></span>
              {:else}
                <Icon name="iconThingsTag" size={12} klass="task-list__filter-icon" />
              {/if}
              <span class="task-list__filter-label">{option.name}</span>
            </button>
          {/each}
        </div>
        {#if !mobile && filterHiddenCount > 0}
          <button
            type="button"
            class="task-list__filter-more"
            aria-expanded={filterBarExpanded}
            on:click={() => (filterBarExpanded = !filterBarExpanded)}
          >
            <span>{filterBarExpanded ? "收起多余分类" : `+${filterHiddenCount} 展开更多`}</span>
            <Disclosure expanded={filterBarExpanded} />
          </button>
        {/if}
      </div>
    {/if}
    {#if view === "search"}
      <div class="task-list__search-box">
        <Icon name="iconThingsSearch" size={17} />
        <input
          bind:this={searchInput}
          bind:value={searchQuery}
          type="search"
          enterkeyhint="search"
          placeholder={mobile ? '搜索任务、备注、项目…' : '搜索标题、备注、检查项、项目、区域或标签'}
          aria-label="搜索任务"
          on:keydown={(event) => {
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") searchQuery = "";
            if (mobile && event.key === 'Enter') searchInput.blur();
          }}
        />
        {#if searchQuery}
          <button title="清空搜索" aria-label="清空搜索" on:click={() => searchQuery = ""}><Icon name="iconThingsX" size={16} /></button>
        {/if}
      </div>
      <div class="task-list__search-summary">
        {#if searchQuery.trim()}
          找到 {sortedTasks.length} 个任务
        {:else}
          支持多个关键词，以空格分隔
        {/if}
      </div>
    {/if}
  </div>

  <!-- 创建项目/区域表单 -->
  {#if showEntityForm}
    <div use:entityPosition transition:cardCollapse|local={{ duration: 180, slideY: -6, disabled: mobile }}>
    <EntityForm
      store={store}
      kind={showEntityForm}
      on:created={() => (showEntityForm = null)}
      on:cancel={() => (showEntityForm = null)}
    />
    </div>
  {/if}

  <!-- 创建任务表单（顶部）：点击新建、拖到侧边栏切视图后新建等场景；拖到列表的插入式新建在下方对应分组内渲染 -->
  {#if showCreateForm && !activeCreateSlot && !mobile}
    <div
      class="task-list__create-top"
      in:cardCollapse|local={{ duration: 190, slideY: -6, disabled: mobile }}
      out:cardCollapse|local={{ duration: 140, slideY: -4, disabled: mobile || suppressOutro || closingCreateForSubmit }}
    >
      <TaskCard
        mode="create"
        {mobile}
        {store}
        currentView={view}
        currentViewId={viewId}
        presetView={createDestView}
        presetViewId={createDestViewId}
        presetTags={createFilterPreset.tags}
        presetProjectId={createFilterPreset.projectId}
        presetAreaId={createFilterPreset.areaId}
        {submitCreateGroup}
        on:cancel={handleCancelCreate}
      />
    </div>
  {/if}

  <!-- 任务列表 -->
  <div
    class="task-list__items"
    class:is-group-moving={!!groupMotion}
    class:is-create-closing={suppressTaskLayoutMotion}
    class:is-project-view={view === "project" && !!projectObj}
    bind:this={itemsEl}
    on:scroll={(event) => {
      isListScrolled = event.currentTarget.scrollTop > 6;
    }}
    use:mobileSort={{ enabled: mobile && view === 'project', draggable: '.task-list__group-block[data-sort-id]', handle: '.task-list__heading-toggle', onDrop: reorderMobileHeading }}>
    {#if view==='today'}<PlanReview {store}/>{/if}
    {#each $failedCreations as failure (failure.submission.group[0].id)}
      <div class="task-list__create-failed">
        <div role="status"><strong>「{failure.submission.group[0].title}」未保存</strong><small>{failure.message}</small></div>
        <button type="button" class="b3-button b3-button--outline" disabled={failure.retrying}
          on:click={() => saveSubmission(failure.submission, true)}>{failure.retrying ? '重试中…' : '重试添加'}</button>
        <button type="button" class="b3-button b3-button--text" disabled={failure.retrying}
          aria-label="关闭并放弃这次未保存的草稿" title="放弃这次未保存的草稿"
          on:click={() => failedCreations.update(entries => entries.filter(entry => entry !== failure))}>关闭</button>
      </div>
    {/each}
    {#if mobile && showCreateForm && !activeCreateSlot}
      <TaskCard
        mode="create"
        {mobile}
        {store}
        currentView={view}
        currentViewId={viewId}
        presetView={createDestView}
        presetViewId={createDestViewId}
        presetTags={createFilterPreset.tags}
        presetProjectId={createFilterPreset.projectId}
        presetAreaId={createFilterPreset.areaId}
        {submitCreateGroup}
        on:cancel={handleCancelCreate}
      />
    {/if}
    {#if view === "search" && !searchQuery.trim()}

      <div class="task-list__empty task-list__empty--search">
        <Icon name="iconThingsSearch" size={42} klass="task-list__empty-icon" />
        <p>输入关键词查找任务</p>
        <span>可以搜索备注、检查项、项目、区域和标签</span>
      </div>
    {:else}
    {#if view === "project" && projectObj}
      {#key projectObj.id}<ProjectGoals project={projectObj} {store} />{/key}
      <ProjectPanel
        project={projectObj}
        showMeta={!showInlineProjectMeta}
        {mobile}
      />
    {/if}
    {#if view === "area" && areaObj && !selectedAreaProjectId}
      <div class="task-list__area-notes">
        <EntityNotes
          entityId={areaObj.id}
          notes={areaObj.notes || ""}
          placeholder="添加区域备注…"
          editPlaceholder="写点区域说明或长期参考…（支持 Markdown，可粘贴或拖入图片）"
          onSave={async (nextNotes) => { if (areaObj) await store.areas.updateArea(areaObj.id, { notes: nextNotes }); }}
        />
      </div>
    {/if}
    {#if view === "projects"}
      <ProjectOverview store={store} version={refreshKey} {mobile} />
    {/if}
    {#if view === "areas"}
      <AreaOverview store={store} version={refreshKey} />
    {/if}
    {#if view === "tags"}
      <TagOverview store={store} version={refreshKey} />
    {/if}
    {#if sortedTasks.length === 0 && !activeCreateSlot && view !== "today" && view !== "upcoming" && view !== "projects" && view !== "areas" && view !== "tags" && view !== "project"}
      <div class="task-list__empty" class:task-list__empty--area={view === "area"}>
        {#if view !== "area"}<Icon name={emptyState.icon} size={48} klass="task-list__empty-icon" />{/if}
        <p>{view === "area" ? (selectedAreaProjectId ? "此项目暂无任务" : "此区域暂无任务") : emptyState.text}</p>
      </div>
    {:else}
      {#each [...groupedTasks.entries()] as [group, groupItems], gi (group)}
        {@const hd = view === "upcoming" || view === "log" ? groupHeader(group) : null}
        {@const stage = timeline?.stages.find(h => h.headingId === group)}
        {@const filtered = view === 'project' && hideCompleted !== completionOverrides.has(group)}
        {@const tail = groupItems[groupItems.length - 1]}
        {@const hasCompleted = view === 'project' && tail?.status === 'done'}
        {@const visibilityLabel = filtered ? '显示已完成' : '隐藏已完成'}
        {@const orderedItems = displayOrder(filtered ? groupItems.filter(t=>t.status!=='done') : groupItems, view)}
        {@const groupCollapsed = isGroupCollapsed(group, localCollapsedOverrides, projectObj, areaObj, tagObj)}
        <div
          class="task-list__group-block"
          class:timeline={view === "project" && (group === "none" || !!stage)}
          class:empty-none={group === "none" && hideUngrouped}
          data-sort-id={view === 'project' && group !== COMPLETED_GROUP ? group : undefined}
          class:is-first-group={view === "project" ? group === visibleGroups[0] : gi === 0}
          class:task-list__group-block--sectioned={view === "project" || view === "area" || view === "tag"}
          class:is-drop-target={dragOverGroup === group && dragOverGroup !== dragFromGroup}
          in:cardCollapse|local={{ duration: 190, slideY: -4, disabled: mobile || suppressOutro || !allowGroupBlockMotion || view !== "project" }}
          out:cardCollapse|local={{ duration: 150, disabled: mobile || suppressOutro || !allowGroupBlockMotion || view !== "project" }}
          bind:this={groupBlockRefs[group]}
        >
          {#if (view === "upcoming" || view === "log") && hd}
            {#if group.startsWith("m-") || view === "log"}
              <!-- 月度组头（计划）/ 日志分组头：时间轴极淡细线分段 -->
              <div class="task-list__month" class:is-first={gi === 0}>
                <span class="task-list__month-label">{hd.label}</span>
                <div class="task-list__day-line"></div>
              </div>
            {:else}
              <div class="task-list__day" class:is-first={gi === 0}>
                <span class="task-list__day-num">{hd.num}</span>
                <div class="task-list__day-meta">
                  <span class="task-list__day-label">{hd.label}</span>
                  <div class="task-list__day-line"></div>
                </div>
              </div>
            {/if}
          {:else if view === "today" && group === "今晚" && (!mobile || groupItems.length > 0 || dragFromGroup || activeCreateSlot?.group === group)}
            <div class="task-list__group task-list__group--fixed" class:is-tonight={group === "今晚"}>
              <Icon
                name={group === "今晚" ? "iconThingsMoonFilled" : "iconThingsToday"}
                size={17}
                color={group === "今晚" ? ICON_COLORS.tonight : ICON_COLORS.today}
                klass="task-list__group-icon"
              />
              <span>{group}</span>
              <div class="task-list__day-line"></div>
            </div>
          {:else if group === "all" && (view === "area" || view === "tag")}
            <button type="button"
              class="task-list__heading task-list__heading--active" aria-expanded={!groupCollapsed}
              title="点击折叠/展开"
              on:click={() => toggleGroupCollapse(group)}
            >
              <Disclosure expanded={!groupCollapsed} />
              <span class="task-list__heading-static">进行中</span>
              {#if groupItems.length > 0}<span class="task-list__heading-count">{groupItems.length}</span>{/if}
            </button>
          {:else if group === COMPLETED_GROUP && (view === "project" || view === "area" || view === "tag")}
            <button type="button"
              class="task-list__heading task-list__heading--completed" aria-expanded={!groupCollapsed}
              title="点击折叠/展开"
              on:click={() => toggleGroupCollapse(group)}
            >
              <Disclosure expanded={!groupCollapsed} />
              <span class="task-list__heading-static">已完成</span>
              {#if groupItems.length > 0}<span class="task-list__heading-count">{groupItems.length}</span>{/if}
            </button>
          {:else if view === "project" && projectObj && group !== "all"}
            {#if group === "none" || stage}
              {@const currentHeading = sections.find((h) => h.id === group)}
              {@const headingName = currentHeading?.title ?? "未分组"}
              {@const done = stage?.done ?? groupItems.filter(t => t.status === 'done').length}
              {@const total = stage?.total ?? groupItems.length}
              {@const complete = total > 0 && done === total}
              <div
                class="task-list__heading"
                class:is-sortable={!mobile && visibleGroups.length > 1 && editingHeadingId !== group}
                class:is-heading-dragging={headingDragId === group}
                on:mousedown={(event) => handleHeadingMouseDown(event, group)}
              >
                <span class="node" aria-hidden="true" class:complete class:current={stage?.id===timeline?.currentStageId}>
                  {#if complete}<Icon name="iconThingsCheck" size={20} />{:else if currentHeading}{sections.findIndex(h=>h.id===group)+1}{:else}•{/if}
                </span>
                {#if editingHeadingId === group}
                  <input
                    class="task-list__heading-input"
                    type="text"
                    bind:this={headingEditInputEl}
                    bind:value={headingDraft}
                    on:blur={() => commitHeadingRename(projectObj.id, group)}
                    on:keydown={(e) => {
                      // 中文输入法组词中的回车是确认候选词，不提交
                      if (e.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter") commitHeadingRename(projectObj.id, group);
                      if (e.key === "Escape") { clearHeadingOutsideListener(); headingDraft = ""; editingHeadingId = null; }
                    }}
                  />
                {:else}
                  <button
                    type="button"
                    class="task-list__heading-toggle" aria-expanded={!groupCollapsed}
                    title={mobile || visibleGroups.length < 2 ? "点击折叠/展开" : "点击折叠/展开，按住拖动调整分组顺序"}
                    on:click={() => { if (!headingJustDragged) toggleGroupCollapse(group); }}
                  >
                    <Disclosure expanded={!groupCollapsed} />
                    <span class="task-list__heading-title">{headingName}</span>
                    <span class="task-list__heading-count">{done}/{total}</span>
                  </button>
                {/if}
                <div class="task-list__heading-actions" class:task-list__heading-actions--mobile={mobile}>
                  {#if projectObj.status === "active"}
                    <button type="button" class="task-list__heading-edit" aria-label="组内添加待办" title="组内添加待办" on:click={() => addInGroup(group)}><Icon name="iconThingsAdd" size={16} /></button>
                  {/if}
                  {#if hasCompleted}
                    <button type="button" class="task-list__heading-edit eye" title={visibilityLabel}
                      aria-label={visibilityLabel} on:mousedown|stopPropagation
                      on:click|stopPropagation={() => setGroupHidden(group, !filtered)}>
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M2 12Q12 -4 22 12Q12 28 2 12Z"/><circle cx="12" cy="12" r="3"/>
                        {#if !filtered}<path d="M3 3L21 21" stroke-width="2.2" stroke-linecap="round"/>{/if}
                      </svg>
                    </button>
                  {/if}
                  {#if currentHeading}
                    <button
                      type="button"
                      class="task-list__heading-edit"
                      title="重命名分组"
                      on:mousedown|stopPropagation
                      on:click|stopPropagation={() => startHeadingRename(currentHeading)}
                      aria-label="重命名分组"><Icon name="iconThingsPencil" size={16} /></button>
                    <button
                      type="button"
                      class="task-list__heading-del"
                      title="删除分组（任务移入未分组）" aria-label="删除分组"
                      on:mousedown|stopPropagation
                      on:click|stopPropagation={() => confirmRemoveHeading(projectObj.id, group, currentHeading?.title || "")}
                    ><Icon name="iconThingsTrash" size={16} /></button>
                  {/if}
                  {#if projectObj.status === "active"}
                    <button type="button" class="today-action" title="添加到今天" on:click={() => schedule.openFor(stage?.id || group,headingName)}>添加到今天</button>
                  {/if}
                  {#if mobile && visibleGroups.length > 1}
                    <button type="button" class="task-list__heading-move" aria-label="上移分组" disabled={group === visibleGroups[0]} on:click={(event) => moveHeadingOnMobile(group, -1, event)}>↑</button>
                    <button type="button" class="task-list__heading-move" aria-label="下移分组" disabled={group === visibleGroups[visibleGroups.length - 1]} on:click={(event) => moveHeadingOnMobile(group, 1, event)}>↓</button>
                  {/if}
                </div>
              </div>
            {/if}
          {/if}
          <div class="task-list__group-body-host">
          {#if !groupCollapsed || groupMotion?.group === group || retainedGroups.has(group)}
          <div
            class="task-list__group-body"
            class:is-collapsing={groupMotion?.group === group && groupMotion.collapsing}
            class:is-folded={groupCollapsed && groupMotion?.group !== group}
            inert={groupCollapsed}
            bind:this={groupBodyRefs[group]}
          >
          <DragSort
            {mobile}
            sortable={view !== 'search' && group !== COMPLETED_GROUP}
            on:mobilecross={(event) => commitTaskDrop(() => moveTaskToGroup(event.detail.id, event.detail.group, event.detail.index))}
            on:mobilestart={() => dragFromGroup = group}
            on:mobileend={() => dragFromGroup = null}
            bind:this={dragSortRefs[group]}
            groupKey={group}
            items={orderedItems}
            itemKey="id"
            on:reorder={(e) => handleReorder(e, orderedItems)}
            on:drop={handleDrop}
            on:dragmove={(e) => trackDragOver(e.detail)}
            on:dragstart={() => handleGroupDragStart(group)}
            on:dragend={handleGroupDragEnd}
            let:items={displayItems}
            let:isDragging
            let:draggedId
            let:registerItem
            let:unregisterItem
            let:handleDragStart
          >
            {#each displayItems as task, ti (task.id)}
              <div class="task-list__animated-slot" data-sort-id={task.id} animate:animateTaskSlot={suppressTaskLayoutMotion || suppressDragLayoutMotion}>
                {#if activeCreateSlot && activeCreateSlot.group === group && activeCreateSlot.index === ti}
                  <div
                    class="task-list__create-slot"
                    in:cardCollapse|local={{ duration: 190, slideY: -6, disabled: mobile }}
                    out:cardCollapse|local={{ duration: 140, slideY: -4, disabled: mobile || suppressOutro || closingCreateForSubmit }}
                    bind:this={createCardHostEl}
                  >
                    <TaskCard
                      mode="create"
                      {mobile}
                      {store}
                      currentView={view}
                      currentViewId={viewId}
                      presetStartDate={createPreset.startDate}
                      presetHeadingId={view === "project" && group !== "none" && group !== "all" && group !== COMPLETED_GROUP ? group : undefined}
                      presetView={createDestView}
                      presetViewId={createDestViewId}
                      presetTags={createFilterPreset.tags}
                      presetProjectId={createFilterPreset.projectId}
                      presetAreaId={createFilterPreset.areaId}
                      {submitCreateGroup}
                      on:cancel={handleCancelCreate}
                    />
                  </div>
                {/if}
                <div
                  class="task-list__item-wrapper"
                  class:is-dragging={draggedId === task.id}
                  class:is-just-created={justCreatedTaskIds.has(task.id)}
                  out:taskRowExit|local={task.id}
                >
                  {#if view === "search" && getSearchMatchLabels(task).length}
                    <div class="task-list__search-matches">
                      {#each getSearchMatchLabels(task) as label}
                        <span>{label}</span>
                      {/each}
                    </div>
                  {/if}
                  <TaskMount
                    defer={!mobile && ti >= 24 && (view === "project" || view === "area" || view === "tag")}
                    id={task.id} title={task.title}
                    {registerItem} {unregisterItem} observe={observeRow}
                  >
                    <TaskCard
                      mode="edit"
                      lastDoneOrder={view === 'project' && tail?.status === 'done' ? tail.order : undefined}
                      stageName={view !== "project" && task.projectId && store.projects.get(task.projectId)?.goal?.stages.find(s => s.id === task.goalStageId)?.name || undefined}
                      {mobile}
                      {task}
                      {store}
                      inlineDate={view === "upcoming" && group.startsWith("m-")}
                      isDragging={draggedId === task.id}
                      currentView={view}
                      {registerItem}
                      {unregisterItem}
                      on:dragstart={(e) => {
                        if (view !== "search" && group !== COMPLETED_GROUP) handleDragStart(e.detail.event, task.id, e.detail.currentEvent);
                      }}
                    >
                      <svelte:fragment slot="rowEnd">
                        {#if projectObj?.status === "active" && task.status === "todo" && skipReason(task,localDay) !== "已在今天"}
                          <button type="button" class="today-action" title="添加到今天" on:mousedown|stopPropagation on:mouseup|stopPropagation on:pointerdown|stopPropagation on:touchstart|stopPropagation
                            on:keydown|stopPropagation on:click|stopPropagation={() => schedule.openFor(stage?.id || "none",task.title,task)}>添加到今天</button>
                        {/if}
                      </svelte:fragment>
                    </TaskCard>
                  </TaskMount>
                </div>
              </div>
            {/each}
            {#if activeCreateSlot && activeCreateSlot.group === group && activeCreateSlot.index >= displayItems.length}
              <div
                class="task-list__create-slot"
                in:cardCollapse|local={{ duration: 190, slideY: -6, disabled: mobile }}
                out:cardCollapse|local={{ duration: 140, slideY: -4, disabled: mobile || suppressOutro || closingCreateForSubmit }}
                bind:this={createCardHostEl}
              >
                <TaskCard
                  mode="create"
                  {mobile}
                  {store}
                  currentView={view}
                  currentViewId={viewId}
                  presetStartDate={createPreset.startDate}
                  presetHeadingId={view === "project" && group !== "none" && group !== "all" && group !== COMPLETED_GROUP ? group : undefined}
                  presetView={createDestView}
                  presetViewId={createDestViewId}
                  presetTags={createFilterPreset.tags}
                  presetProjectId={createFilterPreset.projectId}
                  presetAreaId={createFilterPreset.areaId}
                  {submitCreateGroup}
                  on:cancel={handleCancelCreate}
                />
              </div>
            {/if}
          </DragSort>
          </div>
          {/if}
          </div>
        </div>
      {/each}
      {#if projectObj}
        {#if addingHeading}
          <div class="group-form">
            <input class="task-list__heading-input" placeholder="分组名称" aria-label="分组名称"
              bind:value={headingDraft} bind:this={headingAddInputEl}
              on:keydown|stopPropagation={e => {
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") commitAddHeading();
                if (e.key === "Escape") { clearHeadingOutsideListener(); addingHeading = false; headingDraft = ""; }
              }} />
            <button disabled={!headingDraft.trim()} on:click={commitAddHeading}>确认</button>
            <button on:click={() => { clearHeadingOutsideListener(); addingHeading = false; headingDraft = ""; }}>取消</button>
          </div>
        {:else}
          <button class="add-group" on:click={startAddHeading}><Icon name="iconThingsAdd" size={16} /> 添加分组</button>
        {/if}
      {/if}
      {/if}
    {/if}
  </div>

  {#if projectObj && projectObj.status === "active"}
    {#key projectObj.id}
      <StageSchedule bind:this={schedule} {store} project={projectObj} stageId="none" tasks={projectTasks} day={localDay} contextual />
    {/key}
  {/if}

  <!-- 悬浮按钮组（状态机）：full=仅＋；button=✧＋；header/compact=隐藏（按钮移到 Header） -->
  {#if (aiMode === 'full' || aiMode === 'button')}
    <div class="things-fab-group" class:is-hidden={hideFabs}>
      {#if aiEnabled && aiMode === 'button'}
        <button
          class="things-fab__btn things-fab__btn--ai"
          bind:this={aiFabBtnEl}
          title={aiPanelRestorable ? "恢复 AI 面板" : "AI 智能创建（可拖到侧边栏或列表）"}
          aria-label={aiPanelRestorable ? "恢复 AI 面板" : "AI 智能创建"}
          on:mousedown={handleAIFabMouseDown}
        >
          <svg><use xlink:href="#iconThingsSparkles" /></svg>
        </button>
      {/if}
      <button
        class="things-fab__btn things-fab__btn--add"
        bind:this={fabBtnEl}
        title="新建任务（可拖到侧边栏或列表）"
        on:mousedown={handleFabMouseDown}
        on:touchstart|nonpassive={handleFabTouchStart}
      >
        <svg viewBox="0 0 32 32" aria-hidden="true"><use xlink:href="#iconThingsAdd" /></svg>
      </button>
    </div>
  {/if}
</div>

<style lang="scss">
  .empty-none { display:none; }
  .task-list__group-block.timeline {
    position:relative; margin-left:14px; padding:8px 0 0 18px;
    &::before {content:''; position:absolute; left:0; top:0; bottom:0; width:1px; background:var(--things-border);}
    & + & {margin-top:0}
    box-sizing:border-box;
    max-width:calc(100% - 14px);
    :global(.task-card__check.is-checked svg) {width:16px;height:16px;fill:white}
    :global(.task-card__check.is-checked) {background:color-mix(in srgb,var(--things-accent),white 18%);border-color:transparent}
    .task-list__heading-actions button:not(:hover,:focus-visible,[aria-pressed=true]) {background:transparent}
    &.is-first-group::before {top:28px}
    :global(.task-card.is-done:not(.is-dragging)) {opacity:1}
    :global(.task-card__title.is-done) {opacity:1;color:var(--b3-theme-on-surface)}
    .task-list__heading-actions .eye {overflow:visible}

    .task-list__heading {margin:0 0 4px; padding:2px 4px; min-height:32px; border-radius:7px;}
    .task-list__heading:is(:hover,:focus-within) {background:var(--things-surface-hover)}
    .task-list__heading-title {font-size:16px}
    .task-list__heading-count {white-space:nowrap;font-size:13px}
    .task-list__heading-actions {margin-left:auto;flex-shrink:0}
    .task-list__heading-actions button:not(.today-action) {width:32px;height:32px;display:grid;place-items:center;position:relative;}
    .task-list__heading-move:disabled {opacity:.4;cursor:default}
    @media (hover:hover) {
      .eye:is(:hover,:focus-visible)::before {content:attr(aria-label);position:absolute;bottom:105%;background:#333a42;color:white;border-radius:5px;padding:6px 9px;white-space:nowrap;z-index:4;font:12px sans-serif}
    }
    .eye:hover {background:var(--things-accent-tint);color:var(--things-accent-text)}
    .node {position:absolute;left:-18px;transform:translateX(-50%);border-radius:50%;width:20px;height:20px;display:grid;place-items:center;color:var(--b3-theme-on-surface);border:1px solid currentColor;background:var(--b3-theme-background);font:600 13px system-ui}
    .current {background:var(--things-accent);color:white}
    .complete {background:#36af48;color:white}
    @media (hover:none),(pointer:coarse) {
      .task-list__heading-actions {visibility:visible;opacity:1;pointer-events:auto}
      .task-list__heading-actions button:not(.today-action) {width:32px;height:38px}
    }
  }

  .task-list__create-failed {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin: 8px 0;
    padding: 10px 12px;
    border: 1px solid var(--things-danger-border);
    border-radius: var(--things-radius-md);
    background: var(--things-danger-soft);
    > div { flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
    strong, small { display: block; }
    strong { font-size: 13px; color: var(--b3-theme-on-background); }
    small { font-size: 12px; color: var(--b3-theme-on-surface-light); margin-top: 2px; }
  }

  .task-list {
    --things-list-gutter: clamp(24px, 4.5vw, 60px);
    flex: 1;
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
    position: relative;
    padding: 0 var(--things-list-gutter);

    // COMPACT 状态：间距/文字压缩、次要信息隐藏（设计文档 §十）
    &.is-compact {
      padding: 0 16px;

      .task-list__header {
        padding-top: 24px;
      }

      .task-list__title {
        font-size: 16px;
      }

      .task-list__description {
        display: none;
      }

      .task-list__items {
        overflow-anchor: none;
        padding: 12px 0 32px;
      }

      .task-list__day,
      .task-list__month,
      .task-list__group {
        margin-top: 24px;
      }

      .task-list__day-num {
        font-size: 24px;
      }
    }

    // 移动端在思源 Dock 的全屏容器中作为二级页面显示。
    &.is-mobile {
      width: 100%;
      max-width: 100%;
      min-width: 0;
      box-sizing: border-box;
      padding: 0 16px;

      .task-list__header {
        min-width: 0;
        padding-top: calc(max(env(safe-area-inset-top), var(--mobile-top-safe-area, 0px)) + 12px);
      }

      .task-list__header-top {
        min-width: 0;
        min-height: 54px;
        padding-bottom: 2px;
      }

      .task-list__header-top.has-border {
        padding-bottom: 18px;
        border-bottom: 0;

        &.is-project-header {
          padding-bottom: 6px;
        }
      }

      .task-list__title {
        font-size: 28px;
        font-weight: 700;
        letter-spacing: -.5px;
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .task-list__header-btn { min-width: 44px; min-height: 44px; padding: 8px; }
      .task-list__filter-shell { width: 100%; margin-top: 4px; }
      .task-list__area-tabs {
        flex-wrap: nowrap;
        overflow-x: auto;
        overflow-y: hidden;
        white-space: nowrap;
        scrollbar-width: none;
        &::-webkit-scrollbar { display: none; }
      }
      .task-list__area-tab { min-height: 40px; }
      .task-list__search-box { margin-top: 10px; padding: 4px 10px; }
      .task-list__search-box input { min-height: 44px; font-size: 16px; }
      .task-list__search-box button { width: 44px; height: 44px; flex-shrink: 0; }
      .task-list__heading-input { width: 100%; min-width: 0; box-sizing: border-box; min-height: 44px; font-size: 16px; }
      .task-list__heading-toggle { min-height: 44px; }
      .task-list__heading-edit, .task-list__heading-del, .task-list__heading-move { width: 36px; height: 44px; flex-shrink: 0; }

      .task-list__description {
        display: none;
      }

      .task-list__items {
        width: auto;
        min-width: 0;
        min-height: 0;
        margin: 0 -16px;
        padding: 3px 0 calc(96px + env(safe-area-inset-bottom));
        padding-right: 16px;
        padding-left: 16px;
        box-sizing: border-box;
        overflow-x: hidden;
        overscroll-behavior: contain;
        -webkit-overflow-scrolling: touch;
        scroll-padding-block: 12px 100px;
      }

      .task-list__group-block,
      .task-list__animated-slot,
      .task-list__item-wrapper,
      .task-list__create-slot {
        width: 100%;
        max-width: 100%;
        min-width: 0;
        box-sizing: border-box;
      }

      .task-list__heading-actions--mobile {
        position: static;
        transform: none;
        flex: 0 0 auto;
        margin-left: auto;
        visibility: visible;
        opacity: 1;
        pointer-events: auto;
        gap: 3px;
        padding-left: 4px;
      }

      .task-list__heading {
        padding-right: 0;
      }

      .task-list__day,
      .task-list__month,
      .task-list__group {
        margin-top: 20px;
      }

      :global(.entity-notes__read:not(.project-banner)),
      :global(.entity-notes__editor:not(.project-banner)) { margin: 0 -6px; padding-left: 8px; padding-right: 8px; }
      :global(.entity-notes__md) { padding-right: 40px; font-size: 15px; line-height: 1.6; }
      :global(.entity-notes__textarea) { font-size: 16px; }
      :global(.entity-notes__edit) { opacity: 1; width: 34px; height: 34px; }
      :global(.entity-notes__toggle) { min-height: 36px; font-size: 13px; }
      :global(.entity-notes__cancel),
      :global(.entity-notes__done) { min-height: 36px; padding: 6px 14px; font-size: 13px; }
      :global(.entity-notes__hint) { display: none; }
      :global(.entity-notes__footer) { justify-content: flex-end; }

      .things-fab-group {
        right: calc(16px + env(safe-area-inset-right));
        bottom: calc(20px + env(safe-area-inset-bottom));
      }

      .things-fab__btn { width: 54px; height: 54px; }

      &:has(:global(.task-card.is-expanded), :global(.task-card.is-swipe-selected)) .things-fab-group {
        opacity: 0;
        pointer-events: none;
        transform: scale(.82);
      }
    }

    &__header {
      display: flex;
      flex-direction: column;
      padding: var(--things-panel-header-top) 0 8px;
      border-bottom: 1px solid transparent;
      transition: border-color var(--things-transition-fast);
      flex-shrink: 0;

      // 仅当任务列表向下滚动时柔和浮现 1px 滚动边界线，常态保持 Things 3 零多余横线
      &.is-scrolled {
        border-bottom-color: var(--things-border-subtle);
      }

      &-top {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: var(--things-panel-header-row);
        box-sizing: content-box;
        padding-bottom: 4px;

        &.has-border {
          border-bottom: 0;
          padding-bottom: 4px;
        }

        &.is-project-header {
          padding-bottom: 2px;
        }

        &.has-project-menu .task-list__title {
          flex: 1;
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
      }
    }

    &__project-ring {
      flex: none;
      color: var(--things-accent-text);

      svg {
        display: block;
      }

      text {
        font-family: Arial, sans-serif;
        font-weight: 700;
        letter-spacing: 0;
      }

      &-track {
        stroke: color-mix(in srgb, var(--things-accent) 24%, var(--things-border));
      }

      &-arc {
        stroke: var(--things-accent);
        transition: stroke-dashoffset 0.35s var(--things-ease), stroke var(--things-transition-fast);
      }

      &.is-complete {
        color: var(--things-success);

        .task-list__project-ring-track {
          stroke: color-mix(in srgb, var(--things-success) 24%, var(--things-border));
        }

        .task-list__project-ring-arc {
          stroke: var(--things-success);
        }
      }
    }

    &__project-meta {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    &__project-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: var(--things-radius-pill);
      border: 1px solid var(--things-border-subtle);
      background: var(--things-surface-subtle);
      color: var(--b3-theme-on-surface-light);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      line-height: 18px;
      white-space: nowrap;

      b {
        color: var(--things-accent-text);
        font-weight: 600;
      }

      &.is-complete {
        border-color: var(--things-success-border);
        background: var(--things-success-soft);
        color: var(--things-success);

        b {
          color: var(--things-success);
        }
      }
    }

    &__project-deadline {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 12px;
      color: var(--things-danger);
      white-space: nowrap;

      &.is-overdue {
        border: 1px solid var(--things-danger-border);
        background: var(--things-danger-soft);
        padding: 2px 9px;
        border-radius: var(--things-radius-pill);
        font-weight: 600;
      }
    }

    &__project-badge {
      font-size: 11px;
      font-weight: 600;
      padding: 2px 9px;
      border-radius: var(--things-radius-pill);
      border: 1px solid transparent;
      white-space: nowrap;

      &.is-onhold {
        border-color: var(--things-warning-border);
        background: var(--things-warning-soft);
        color: var(--things-warning);
      }
      &.is-completed {
        border-color: var(--things-success-border);
        background: var(--things-success-soft);
        color: var(--things-success);
      }
      &.is-canceled {
        border-color: var(--things-border-subtle);
        background: var(--things-surface-hover);
        color: var(--b3-theme-on-surface-light);
      }
    }

    // 区域页（项目筛选）与 6 个标准视图（项目/区域/标签综合筛选）：桌面端自然折行（最多 2 行 + 展开更多），零滚动条
    &__filter-shell {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      margin-top: 8px;
      margin-bottom: 2px;
      min-width: 0;
    }

    &__area-tabs {
      position: relative;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px 7px;
      width: calc(100% + 8px);
      min-width: 0;
      margin: 0 -4px;
      padding: 3px 4px 8px;
      box-sizing: border-box;
      overflow: hidden;
      transition: max-height 210ms var(--things-ease);
    }

    &__filter-more {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-top: 4px;
      padding: 2px 8px 2px 2px;
      border: none;
      border-radius: var(--things-radius-xs);
      background: transparent;
      color: var(--b3-theme-on-surface-light);
      font: inherit;
      font-size: 11.5px;
      font-weight: 500;
      line-height: 18px;
      cursor: pointer;
      transition: color var(--things-transition-fast), background-color var(--things-transition-fast);

      &:hover {
        color: var(--things-accent-text);
        background: var(--things-accent-soft);
      }

      &:focus-visible {
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }


    &__area-tab {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      flex: 0 0 auto;
      max-width: 220px;
      border: 1px solid var(--things-accent-border);
      border-radius: var(--things-radius-pill);
      padding: 4px 12px;
      background: var(--things-accent-tint);
      color: var(--things-accent-text);
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 18px;
      cursor: pointer;
      transition:
        color var(--things-transition-fast),
        background-color var(--things-transition-fast),
        border-color var(--things-transition-fast),
        box-shadow var(--things-transition-fast),
        transform var(--things-transition-fast);

      &:hover {
        color: var(--things-accent);
        border-color: var(--things-accent-border-strong);
        background: var(--things-accent-tint-hover);
      }

      &:active {
        transform: scale(0.97);
      }

      &.is-active {
        color: var(--things-on-accent);
        border-color: var(--things-accent);
        background: var(--things-accent);
        font-weight: 600;
        box-shadow: 0 2px 8px color-mix(in srgb, var(--things-accent) 28%, transparent);

        .task-list__filter-dot {
          box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.85);
        }

        :global(.task-list__filter-icon) {
          opacity: 0.95;
        }
      }

      &:focus-visible {
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }

    :global(.task-list__filter-icon) {
      opacity: 0.78;
      flex-shrink: 0;
    }

    &__filter-sep {
      width: 1px;
      height: 16px;
      flex: 0 0 auto;
      background: var(--things-border);
      margin: 0 2px;
    }

    &__filter-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    &__filter-label {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    // 分组块：跨组拖拽时作为落点区域，命中高亮
    &__group-block {
      position: relative;
      border-radius: var(--things-radius-md);
      transition: background-color var(--things-transition-fast);

      &.is-drop-target {
        background: var(--things-accent-soft);
      }
    }

    &__group-body-host {
      position: relative;
    }

    &__group-body { display: flow-root; }

    &__items.is-group-moving { overflow-anchor: none; }

    &__group-body.is-folded {
      height: 0;
      overflow: hidden;
      content-visibility: hidden;
      pointer-events: none;
    }

    &__group-body.is-collapsing {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      overflow: hidden;
      pointer-events: none;
      z-index: 0;
      will-change: transform, opacity, clip-path;
    }

    // 项目/区域/标签视图：分组之间的结构性留白，挂在块级元素上，
    // 分组内没有任务（空分组）时间隔也不会塌陷。
    &__group-block--sectioned + &__group-block--sectioned {
      margin-top: 14px;
    }

    // 计划视图日期分组头：大号数字 + 日期说明与极淡时间轴细线
    &__day {
      display: flex;
      align-items: baseline;
      gap: 10px;
      margin-top: 28px;
      margin-bottom: 4px;

      &.is-first {
        margin-top: 6px;
      }
    }

    &__day-num {
      font-size: 28px;
      font-weight: 700;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      line-height: 1;
      color: var(--b3-theme-on-background);
    }

    &__day-meta {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 5px;

      .task-list__day-line {
        flex: none;
        align-self: stretch;
      }
    }

    &__day-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--b3-theme-on-surface-light);
    }

    // 时间轴极淡细线（仅用于计划日期/月度头、日志日期头与今天视图「今晚」）
    &__day-line {
      flex: 1;
      height: 1px;
      background: color-mix(in srgb, var(--things-border) 58%, transparent);
    }

    // 月度分组头（计划）/ 日志分组头：标题 + 居中极淡细线
    &__month {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 26px;
      margin-bottom: 4px;

      &.is-first {
        margin-top: 6px;
      }
    }

    &__month-label {
      flex-shrink: 0;
      font-size: 14.5px;
      font-weight: 700;
      color: var(--b3-theme-on-background);
    }

    // 项目 / 区域 / 标签分组头：纯排版无横线，靠留白、字重与柔和计数建立层次
    &__heading {
      position: relative;
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 24px;
      margin-bottom: 4px;
    }

    &__group-block:first-child &__heading {
      margin-top: 6px;
    }

    &__items.is-project-view &__group-block.is-first-group:not(.timeline) &__heading {
      margin-top: 14px;
    }

    &__area-notes {
      padding: 2px 0 8px;
    }

    &__area-notes + &__group-block &__heading {
      margin-top: 14px;
    }

    &.is-tag-view &__group-block:first-child &__heading {
      margin-top: 10px;
    }

    button.task-list__heading {
      padding: 0;
      border: 0;
      background: transparent;
      cursor: pointer;
    }

    &__heading-static {
      font-size: 12.5px;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: var(--b3-theme-on-surface-light);
      white-space: nowrap;
    }

    &__heading-title {
      font-size: 13.5px;
      font-weight: 700;
      letter-spacing: 0.01em;
      color: var(--things-accent-text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    // 分组折叠：箭头 + 标题 + 折叠时的任务数
    &__heading-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      border: none;
      background: transparent;
      padding: 2px 0;
      cursor: pointer;

      &:hover .task-list__heading-title {
        color: var(--b3-theme-primary);
      }
    }


    &__heading-count {
      flex-shrink: 0;
      padding: 0 6px;
      border-radius: var(--things-radius-pill);
      background: var(--things-surface-subtle);
      font-size: 11px;
      font-weight: 500;
      font-variant-numeric: tabular-nums;
      line-height: 17px;
      color: var(--b3-theme-on-surface-light);
    }

    // 紧跟标题右侧悬停浮现，不再悬浮在页面最右端
    &__heading-actions {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      margin-left: 4px;
      opacity: 0;
      pointer-events: none;
      transition: opacity var(--things-transition-fast);
    }

    &__heading:hover &__heading-actions,
    &__heading:focus-within &__heading-actions {
      visibility: visible;
      opacity: 1;
      pointer-events: auto;
    }

    // ✎ 重命名：与 × 删除同款悬浮按钮
    &__heading-edit {
      width: 24px;
      height: 24px;
      border: none;
      border-radius: var(--things-radius-xs);
      background: var(--b3-theme-background);
      cursor: pointer;
      color: var(--b3-theme-on-surface-light);
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-accent-soft);
        color: var(--things-accent);
      }
    }

    &__heading-move {
      width: 28px;
      height: 28px;
      border: none;
      border-radius: var(--things-radius-xs);
      background: var(--things-surface-hover);
      cursor: pointer;
      color: var(--things-accent);
      display: flex;
      align-items: center;
      justify-content: center;
      font: inherit;
      font-size: 15px;
    }

    // 分组拖拽排序：被拖行柔和淡出；落点用容器级指引线清晰标示分组边界
    &__heading.is-sortable {
      cursor: grab;
      user-select: none;
      -webkit-user-select: none;
    }

    &__heading.is-heading-dragging {
      opacity: 0.35;
    }

    :global(.task-list__heading-indicator) {
      left: var(--things-list-gutter);
      right: var(--things-list-gutter);
    }

    &__heading-input {
      width: 220px;
      font-size: 13px;
      font-weight: 600;
      border: 1px solid var(--things-accent);
      border-radius: var(--things-radius-xs);
      padding: 4px 9px;
      outline: none;
      background: var(--b3-theme-background);
      color: var(--b3-theme-on-background);
      box-shadow: var(--things-focus-ring);
    }

    // × 删除
    &__heading-del {
      width: 24px;
      height: 24px;
      border: none;
      border-radius: var(--things-radius-xs);
      background: var(--b3-theme-background);
      cursor: pointer;
      font-size: 14px;
      color: var(--b3-theme-on-surface-light);
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-danger-soft);
        color: var(--things-danger);
      }
    }

    &__tag-dot {
      width: 14px;
      height: 14px;
      border-radius: 50%;
      flex-shrink: 0;
    }

    :global(.task-list__empty-icon) {
      color: var(--b3-theme-on-surface-light);
      opacity: 0.55;
      margin-bottom: 6px;
    }

    &__title {
      font-size: 25px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: var(--b3-theme-on-background);
      margin: 0;
      text-align: left;
      line-height: 1.25;
    }

    // Header 操作区（AI_HEADER / COMPACT 状态）
    &__header-actions {
      margin-left: auto;
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    &__header-btn {
      display: flex;
      align-items: center;
      gap: 5px;
      padding: 5px 11px;
      border: 1px solid var(--things-accent-border-strong);
      border-radius: var(--things-radius-sm);
      background: var(--things-accent-tint);
      color: var(--things-accent-text);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      transition:
        background-color var(--things-transition-fast),
        color var(--things-transition-fast),
        border-color var(--things-transition-fast);

      svg {
        width: 14px;
        height: 14px;
      }

      &:hover {
        border-color: var(--things-accent);
        background: var(--things-accent);
        color: var(--things-on-accent);
      }

      &--mini {
        padding: 5px;
        border-color: var(--things-border-subtle);
        color: var(--b3-theme-on-surface-light);
        background: transparent;

        &:hover {
          border-color: var(--things-accent-border-strong);
          background: var(--things-accent-tint);
          color: var(--things-accent);
        }
      }
    }

    &__description {
      font-size: 12.5px;
      line-height: 1.5;
      color: var(--b3-theme-on-surface-light);
      margin: 8px 0 0;
      text-align: left;
    }

    &__search-box {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-top: 14px;
      padding: 10px 13px;
      border: 1px solid var(--things-border);
      border-radius: var(--things-radius-md);
      background: var(--things-surface-subtle);
      color: var(--b3-theme-on-surface-light);
      transition:
        border-color var(--things-transition-fast),
        background-color var(--things-transition-fast),
        box-shadow var(--things-transition-fast);

      &:focus-within {
        border-color: var(--things-accent);
        background: var(--b3-theme-background);
        box-shadow: var(--things-focus-ring);
      }

      input {
        flex: 1;
        min-width: 0;
        border: none;
        outline: none;
        background: transparent;
        color: var(--b3-theme-on-background);
        font: inherit;
        font-size: 14px;

        &::placeholder { color: var(--b3-theme-on-surface-light); }
      }

      button {
        width: 24px;
        height: 24px;
        padding: 0;
        border: none;
        border-radius: var(--things-radius-xs);
        background: transparent;
        color: var(--b3-theme-on-surface-light);
        font-size: 17px;
        cursor: pointer;
        transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

        &:hover {
          background: var(--things-surface-hover);
          color: var(--b3-theme-on-background);
        }
      }
    }

    &__search-summary {
      margin-top: 8px;
      font-size: 12px;
      color: var(--b3-theme-on-surface-light);
    }

    &__items {
      position: relative;
      flex: 1;
      overflow-x: hidden;
      overflow-y: auto;
      // 滚动容器撑满页宽（负外边距抵消外层左右留白），滚动条落在页面右沿；
      // 内容再用内边距拉回，保持左右留白一致
      margin: 0 calc(var(--things-list-gutter) * -1);
      padding: 14px var(--things-list-gutter) 44px;

      &.is-project-view {
        scrollbar-gutter: stable;
        padding-top: 2px;
        padding-bottom: 92px;

        :global(.project-banner) {
          position: relative;
          isolation: isolate;
          box-sizing: border-box;
          width: 100%;
          min-height: 76px;
          margin: 0;
          border-radius: 12px;
          --scene-width: clamp(48%, 480px, 65%);
        }
      }

      // + 按钮拖拽落点：浅色底示意可放置区域
      &:global(.is-drop-hover) {
        background: var(--things-accent-soft);
      }
    }

    &__item-wrapper {
      &.is-dragging {
        opacity: 0;
        pointer-events: none;
      }

      &.is-just-created {
        animation: task-land-in 220ms var(--things-ease) both;

        :global(.task-card) {
          animation: task-land-glow 720ms var(--things-ease) both;
        }
      }
    }

    &__animated-slot:global(.is-leaving) {
      pointer-events: none;
      will-change: opacity, transform;
    }

    // 关闭新建卡片时禁止已有任务补位动画，避免半透明卡片上出现向上移动的任务拖影。
    &__items.is-create-closing &__animated-slot {
      animation: none !important;
      transition: none !important;
    }

    &__search-matches {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      padding: 5px 28px 2px;

      span {
        padding: 1px 8px;
        border-radius: var(--things-radius-pill);
        border: 1px solid var(--things-accent-border);
        background: var(--things-accent-tint);
        color: var(--things-accent-text);
        font-size: 11px;
        font-weight: 500;
        line-height: 17px;
      }
    }

    &__group {
      padding: 6px 12px;
      font-size: 11px;
      font-weight: 600;
      color: var(--b3-theme-on-surface-light);
      background: var(--b3-theme-surface);
      border-bottom: 1px solid var(--b3-border-color);
      text-transform: uppercase;

      // 今天视图固定组头（今天/今晚，始终显示）：与计划视图日期头同一视觉语言
      &--fixed {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-top: 12px;
        padding: 4px 0 8px;
        font-size: 18px;
        font-weight: 700;
        color: var(--b3-theme-on-background);
        background: transparent;
        border-bottom: none;
        text-transform: none;

        &.is-tonight {
          margin-top: 26px;
          font-size: 16.5px;
        }
      }
    }

    :global(.task-list__group-icon) {
      font-size: 18px;
      line-height: 1;
    }

    &__empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 56px 16px;
      text-align: center;
      color: var(--b3-theme-on-surface-light);

      p {
        margin: 6px 0 2px;
        font-size: 14px;
        font-weight: 500;
        color: var(--b3-theme-on-surface);
      }

      span {
        margin-top: 3px;
        font-size: 12px;
        opacity: 0.85;
      }

      &--search {
        padding-top: 64px;
      }

      &--area {
        align-items: flex-start;
        padding: 10px 12px 14px;
        text-align: left;

        p {
          margin: 0;
          font-size: 13px;
        }
      }
    }
  }

  .group-form,.add-group {margin:16px 0 32px 12px}
  .group-form {display:flex;align-items:center;gap:6px}
  .group-form input {min-width:0;flex:1}
  .group-form button,.add-group,.today-action {
    color:var(--things-accent-text);background:transparent;border:0;border-radius:6px;
    cursor:pointer;white-space:nowrap;flex-shrink:0;font:inherit;font-size:14px;padding:8px;
    &:hover,&:focus-visible {background:var(--things-accent-tint)}
    &:disabled {opacity:.45}
  }
  .add-group {font-weight:500}
  .task-list__heading-actions .eye svg {width:16px;height:16px;stroke-linecap:round;stroke-linejoin:round;fill:none;stroke:currentColor;stroke-width:1.7}
  .task-list__group-block .task-list__heading .today-action,.today-action {
    width:auto;height:auto;opacity:0;pointer-events:none;padding:5px;font-size:12px;margin-left:auto;
  }
  .task-list__group-block .task-list__heading:is(:hover,:focus-within) .today-action,
  :global(.task-card:is(:hover,:focus-within)) .today-action {opacity:1;pointer-events:auto}
  @media (hover:none),(pointer:coarse) {
    .task-list__group-block .task-list__heading .today-action,.today-action {opacity:1;pointer-events:auto;min-height:36px}
    .task-list__heading-actions {visibility:visible;opacity:1;pointer-events:auto}
  }
  .task-list.is-mobile .task-list__group-block .today-action {opacity:1;pointer-events:auto;min-height:38px}
  .task-list__items.is-project-view {container-type:inline-size}
  @container (max-width:480px) {
    .task-list__heading {flex-wrap:wrap}
    .task-list__heading-toggle {flex:1 1 100%}
    .task-list__group-block.timeline .node {top:2px}
    .task-list.is-mobile .task-list__group-block.timeline .node {top:14px}
    .task-list__group-block.timeline.is-first-group::before {top:20px}
    .task-list__heading-actions {flex-wrap:wrap;max-width:100%;justify-content:flex-end}
    .task-list__heading .task-list__heading-actions {margin-left:auto}
  }

  .things-fab-group {
    position: absolute;
    bottom: 24px;
    right: 24px;
    z-index: 20;
    display: flex;
    gap: 12px;
    transition: all 0.3s ease;

    // AI 浮窗打开时整组隐藏（对齐 demo .fab-group.hidden）
    &.is-hidden {
      opacity: 0;
      pointer-events: none;
      transform: scale(0.8);
    }
  }

  .things-fab__btn {
    padding: 0;
    line-height: 1;
    box-sizing: border-box;
    width: 52px;
    height: 52px;
    border-radius: 50%;
    border: none;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    box-shadow: var(--things-shadow-fab);
    transition:
      transform var(--things-transition-fast),
      box-shadow var(--things-transition-fast),
      background-color var(--things-transition-fast),
      color var(--things-transition-fast);

    svg {
      display: block;
      flex: 0 0 22px;
      width: 22px;
      height: 22px;
    }

    &:hover {
      transform: translateY(-1px) scale(1.04);
      box-shadow: 0 10px 24px color-mix(in srgb, var(--things-accent) 26%, rgba(15, 23, 42, 0.22));
    }

    &:active {
      transform: scale(0.96);
    }

    &:focus-visible {
      outline: none;
      box-shadow: var(--things-focus-ring), var(--things-shadow-fab);
    }

    // "+" 按钮：主题色
    &--add {
      background: var(--things-accent);
      color: var(--things-on-accent);
    }

    // "✨" AI 按钮：扁平化现代风格；从宽屏切换回中屏时弹出（morph 时序）
    &--ai {
      background: var(--things-surface-elevated);
      color: var(--things-accent);
      border: 1.5px solid var(--things-accent-border-strong);
      box-shadow: var(--things-shadow-card);
      animation: fab-pop-in 0.3s cubic-bezier(0.2, 0.75, 0.25, 1);

      &:hover {
        border-color: var(--things-accent);
        background: var(--things-accent);
        color: var(--things-on-accent);
      }
    }

    @keyframes fab-pop-in {
      from {
        transform: scale(0);
      }
      to {
        transform: scale(1);
      }
    }

    // 拖拽状态：本体跟随光标，抬起放大（位置由内联样式驱动，见 handleFabDragDown）
    &:global(.is-dragging) {
      transform: scale(1.08);
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.32);
      cursor: grabbing;
    }
  }

  @keyframes task-land-in {
    from {
      opacity: 0;
      transform: translate3d(0, -6px, 0) scale(0.99);
    }
    to {
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }
  }

  @keyframes task-land-glow {
    0%, 26% {
      background: var(--things-accent-soft);
    }
    100% {
      background: transparent;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .task-list__item-wrapper.is-just-created,
    .task-list__item-wrapper.is-just-created :global(.task-card) {
      animation: none !important;
    }
    .task-list__area-tabs {
      transition: none !important;
    }
  }
</style>
