<script lang="ts">
  import { createEventDispatcher, onDestroy } from "svelte";
  import { mobileSort, type MobileSortDrop } from '@/utils/mobileSort';
  import { acceptsGroupDrop, dragInsertionIndex } from '@/utils/taskOrder';
  export let mobile = false;
  export let sortable = true;

  function mobileDrop(drop: MobileSortDrop) {
    if (drop.from === drop.to) dispatch('reorder', { fromIndex: drop.fromIndex, toIndex: drop.toIndex, id: drop.id, beforeId: drop.beforeId });
    else dispatch('mobilecross', { id: drop.id, group: drop.to.dataset.mobileSortGroup, index: drop.toIndex });
  }

  export let items: Array<{ id: string; [key: string]: any }> = [];
  export let itemKey: string = "id";
  // 所属分组标识（跨组拖拽时随 drop 事件上报，供父级判断落点分组）
  export let groupKey: string = "";

  let containerEl: HTMLElement;

  const dispatch = createEventDispatcher();

  // 状态
  let draggedId: string | null = null;
  let draggedIndex: number = -1;
  let insertIndex: number = -1;
  let itemHeight: number = 0;

  // DOM 引用
  let itemElements: Map<string, HTMLElement> = new Map();
  let ghostEl: HTMLElement | null = null;
  let draggedEl: HTMLElement | null = null;
  let indicatorEl: HTMLElement | null = null;

  // 记录所有元素的初始位置（centerY 保留视口基线兼容测试与 onEnd；top/bottom 为容器内坐标避免过渡中读取 DOMRect 抖动）
  let initialPositions: Array<{ id: string; centerY: number; top: number; bottom: number; height: number }> = [];
  let initialContainerTop = 0;

  // 跨组目标避让基线（首次进入时锁定，避免位移反馈震荡）
  let gapBaseRects: Array<{ top: number; bottom: number; centerY: number }> | null = null;
  let activeGapHeight = 0;
  let activeGapIdx = -1;

  // 指针与自动滚动状态
  let startX: number = 0;
  let startY: number = 0;
  let currentX: number = 0;
  let currentY: number = 0;
  let draggedStartLeft: number = 0;
  let draggedStartTop: number = 0;
  let wasOutsideSelf: boolean = false;
  let scrollContainer: HTMLElement | null = null;
  let autoScrollRaf = 0;

  onDestroy(() => {
    cleanup();
  });

  export function registerItem(id: string, el: HTMLElement) {
    if (el) itemElements.set(id, el);
  }

  export function unregisterItem(id: string) {
    itemElements.delete(id);
  }

  // —— 跨组拖拽支持：供父级查询本组的位置信息 ——
  // 垂直坐标是否落在本组容器内
  export function containsPoint(clientY: number): boolean {
    if (!containerEl) return false;
    const r = containerEl.getBoundingClientRect();
    return clientY >= r.top && clientY <= r.bottom;
  }

  function captureGapBaseRects() {
    if (!containerEl) return;
    const cTop = containerEl.getBoundingClientRect().top;
    const list: Array<{ top: number; bottom: number; centerY: number }> = [];
    for (const item of items) {
      const el = itemElements.get(item[itemKey]);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const top = r.top - cTop;
      const bottom = r.bottom - cTop;
      list.push({ top, bottom, centerY: (top + bottom) / 2 });
    }
    gapBaseRects = list;
  }

  // 按基线位置计算 clientY 对应的插入索引（跨组落点不受实时避让位移干扰）
  export function computeInsertIndex(clientY: number): number {
    if (gapBaseRects && containerEl) {
      const localY = clientY - containerEl.getBoundingClientRect().top;
      let idx = gapBaseRects.length;
      for (let i = 0; i < gapBaseRects.length; i++) {
        if (localY < gapBaseRects[i].centerY) {
          idx = i;
          break;
        }
      }
      return idx;
    }
    const centers: number[] = [];
    for (const item of items) {
      const el = itemElements.get(item[itemKey]);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      centers.push(r.top + r.height / 2);
    }
    let idx = centers.length;
    for (let i = 0; i < centers.length; i++) {
      if (clientY < centers[i]) {
        idx = i;
        break;
      }
    }
    return idx;
  }

  // 供父级跨组拖拽时，在"目标组"内撑开一个槽位（后续任务下移避让）并显示插入指引线
  export function showGapAt(clientY: number, gapHeight: number) {
    if (!containerEl) return;
    if (!gapBaseRects) captureGapBaseRects();
    activeGapHeight = gapHeight;
    if (!indicatorEl) {
      indicatorEl = document.createElement('div');
      indicatorEl.className = 'things-drag-indicator';
      containerEl.appendChild(indicatorEl);
    }
    const idx = computeInsertIndex(clientY);
    if (idx === activeGapIdx) return;
    activeGapIdx = idx;
    let i = 0;
    for (const item of items) {
      const el = itemElements.get(item[itemKey]);
      if (!el) continue;
      el.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = i >= idx ? `translate3d(0, ${gapHeight}px, 0)` : '';
      i++;
    }
    placeIndicator(idx);
  }

  // 清除避让位移（指针离开本组 / 拖拽结束时由父级调用）
  export function clearGap(immediate = false) {
    gapBaseRects = null;
    activeGapHeight = 0;
    activeGapIdx = -1;
    const transitioned: HTMLElement[] = [];
    for (const item of items) {
      const el = itemElements.get(item[itemKey]);
      if (!el) continue;
      if (immediate || !el.style.transform) {
        el.style.transition = '';
        el.style.transform = '';
      } else {
        el.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
        el.style.transform = '';
        transitioned.push(el);
      }
    }
    if (transitioned.length > 0 && typeof setTimeout === 'function') {
      setTimeout(() => {
        for (const el of transitioned) {
          if (!el.style.transform) el.style.transition = '';
        }
      }, 200);
    }
    hideIndicator();
  }

  // 被拖任务的高度（供父级计算目标组避让槽位高度）
  export function getItemHeight(): number {
    return itemHeight;
  }

  export function hideIndicator() {
    if (indicatorEl) {
      indicatorEl.remove();
      indicatorEl = null;
    }
  }

  // 直接基于最终槽位几何坐标定位指引线，不读取过渡中途的陈旧 DOMRect
  function placeIndicator(idx: number) {
    if (!indicatorEl || !containerEl) return;
    const rects: Array<{ top: number; bottom: number }> = [];
    if (draggedId && initialPositions.length > 0) {
      initialPositions.forEach((pos, origIndex) => {
        if (pos.id === draggedId) return;
        const offset = calcOffset(origIndex);
        rects.push({ top: pos.top + offset, bottom: pos.bottom + offset });
      });
    } else if (gapBaseRects) {
      gapBaseRects.forEach((pos, i) => {
        const offset = i >= idx ? activeGapHeight : 0;
        rects.push({ top: pos.top + offset, bottom: pos.bottom + offset });
      });
    } else {
      const containerRect = containerEl.getBoundingClientRect();
      for (const item of items) {
        if (item[itemKey] === draggedId) continue;
        const el = itemElements.get(item[itemKey]);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        rects.push({ top: r.top - containerRect.top, bottom: r.bottom - containerRect.top });
      }
    }
    const slotH = draggedId ? itemHeight : activeGapHeight;
    let y: number;
    if (rects.length === 0) {
      y = 12;
    } else if (idx <= 0) {
      y = Math.max(0, rects[0].top / 2);
    } else if (idx >= rects.length) {
      y = rects[rects.length - 1].bottom + Math.min(slotH / 2, 16);
    } else {
      y = (rects[idx - 1].bottom + rects[idx].top) / 2;
    }
    indicatorEl.style.top = `${Math.round(y)}px`;
  }

  function resetPeerPositions() {
    items.forEach((item) => {
      const id = item[itemKey];
      if (id === draggedId) return;
      const el = itemElements.get(id);
      if (!el) return;
      el.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = '';
    });
  }

  function stopAutoScroll() {
    if (autoScrollRaf) {
      window.cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = 0;
    }
  }

  function tickAutoScroll() {
    if (!draggedId || !scrollContainer) {
      autoScrollRaf = 0;
      return;
    }
    const sRect = scrollContainer.getBoundingClientRect();
    const edge = 56;
    let delta = 0;
    if (currentX >= sRect.left - 24 && currentX <= sRect.right + 24) {
      if (currentY < sRect.top + edge && scrollContainer.scrollTop > 0) {
        const ratio = Math.min(1, (sRect.top + edge - currentY) / edge);
        delta = -Math.ceil(4 + ratio * 14);
      } else if (currentY > sRect.bottom - edge && scrollContainer.scrollTop + scrollContainer.clientHeight < scrollContainer.scrollHeight) {
        const ratio = Math.min(1, (currentY - (sRect.bottom - edge)) / edge);
        delta = Math.ceil(4 + ratio * 14);
      }
    }
    if (delta !== 0) {
      scrollContainer.scrollTop += delta;
      updateDragFromPointer(currentX, currentY);
      dispatch('dragmove', { clientX: currentX, clientY: currentY });
      autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
    } else {
      autoScrollRaf = 0;
    }
  }

  function ensureAutoScroll() {
    if (!autoScrollRaf && scrollContainer && draggedId) {
      autoScrollRaf = window.requestAnimationFrame(tickAutoScroll);
    }
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  }

  export function handleDragStart(e: MouseEvent | TouchEvent, id: string, currentEvent?: MouseEvent) {
    // touchstart 的长按计时回调已经离开原事件；在后续 touchmove 中阻止滚动。
    if (!('touches' in e)) e.preventDefault();

    const el = itemElements.get(id);
    if (!el) return;
    window.getSelection()?.removeAllRanges();
    document.addEventListener('selectstart', preventSelection);

    const rect = el.getBoundingClientRect();
    const containerRect = containerEl.getBoundingClientRect();
    const clientX = getClientX(e);
    const clientY = getClientY(e);
    const index = items.findIndex(item => item[itemKey] === id);

    // 记录所有元素的初始位置与精确槽距
    initialPositions = [];
    for (const item of items) {
      const itemEl = itemElements.get(item[itemKey]);
      if (!itemEl) continue;
      const itemRect = itemEl.getBoundingClientRect();
      initialPositions.push({
        id: item[itemKey],
        centerY: itemRect.top + itemRect.height / 2,
        top: itemRect.top - containerRect.top,
        bottom: itemRect.bottom - containerRect.top,
        height: itemRect.height,
      });
    }
    initialContainerTop = containerRect.top;
    const pitch = index >= 0 && index < initialPositions.length - 1
      ? initialPositions[index + 1].top - initialPositions[index].top
      : index > 0
        ? initialPositions[index].bottom - initialPositions[index - 1].bottom
        : rect.height;

    // 初始化状态
    draggedId = id;
    draggedIndex = index;
    insertIndex = index;
    itemHeight = pitch > 0 ? pitch : rect.height;
    startX = clientX;
    startY = clientY;
    currentX = clientX;
    currentY = clientY;
    draggedStartLeft = rect.left;
    draggedStartTop = rect.top;
    draggedEl = el;
    scrollContainer = containerEl.closest('.task-list__items') as HTMLElement | null;

    // 创建幽灵元素（GPU transform 2D 顺滑跟随）
    ghostEl = el.cloneNode(true) as HTMLElement;
    applyGhostStyles(ghostEl, rect);
    ghostEl.style.transform = 'translate3d(0, 0, 0) scale(1.01)';
    document.body.appendChild(ghostEl);
    document.body.classList.add('things-is-dragging');

    // 插入位置指引线
    indicatorEl = document.createElement('div');
    indicatorEl.className = 'things-drag-indicator';
    containerEl.appendChild(indicatorEl);
    updateIndicator();

    // 隐藏原元素
    el.style.visibility = 'hidden';

    // 绑定事件
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onEnd);
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
    document.addEventListener('touchcancel', onCancel);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onCancel);

    dispatch('dragstart', { id, index });
    if (currentEvent) onMove(currentEvent);
  }

  function updateDragFromPointer(clientX: number, clientY: number) {
    if (!draggedId || !ghostEl) return;
    currentX = clientX;
    currentY = clientY;
    const deltaX = clientX - startX;
    const deltaY = clientY - startY;

    // 幽灵卡片始终使用 GPU transform 精确跟随光标，支持顺滑拖入其他分组或左侧导航
    ghostEl.style.transform = `translate3d(${deltaX}px, ${deltaY}px, 0) scale(1.01)`;

    const newTop = draggedStartTop + deltaY;
    const rectNow = containerEl?.getBoundingClientRect();
    const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const overSidebarNav = !!hit?.closest('.things-nav__item[data-view]');
    const outsideSelf = !rectNow || overSidebarNav ||
      clientX < rectNow.left - 16 || clientX > rectNow.right + 16 ||
      clientY < rectNow.top - 24 || clientY > rectNow.bottom + 24;

    if (outsideSelf) {
      if (!wasOutsideSelf) {
        hideIndicator();
        resetPeerPositions();
      }
      wasOutsideSelf = true;
      return;
    }

    const positions = currentDragPositions();
    const ghostCenterY = newTop + itemHeight / 2;
    const position = dragInsertionIndex(positions, draggedId, ghostCenterY);
    let newInsertIndex = position >= draggedIndex ? position + 1 : position;
    newInsertIndex = Math.max(0, Math.min(items.length, newInsertIndex));

    const changed = newInsertIndex !== insertIndex;
    if (changed || wasOutsideSelf) {
      insertIndex = newInsertIndex;
      updatePositions();
      updateIndicator();
    }
    wasOutsideSelf = false;
  }

  function onMove(e: MouseEvent | TouchEvent) {
    if (!draggedId || !ghostEl) return;
    if ('touches' in e && e.touches.length !== 1) { onCancel(); return; }
    if ('touches' in e && !e.cancelable) { onCancel(); return; }
    e.preventDefault();

    updateDragFromPointer(getClientX(e), getClientY(e));
    ensureAutoScroll();
  }

  // 组内指引线定位：按挤占后的实时布局，落在目标槽位的边界上
  function updateIndicator() {
    if (draggedIndex < 0) return;
    if (!indicatorEl && containerEl) {
      indicatorEl = document.createElement('div');
      indicatorEl.className = 'things-drag-indicator';
      containerEl.appendChild(indicatorEl);
    }
    if (!indicatorEl) return;
    const idx = insertIndex > draggedIndex ? insertIndex - 1 : insertIndex;
    placeIndicator(idx);
  }

  function onEnd(e: MouseEvent | TouchEvent) {
    if (!draggedId) return;

    const clientY = getClientY(e);
    const clientX = getClientX(e);
    const id = draggedId;
    const fromIndex = draggedIndex;
    // Mouseup can arrive after the final mousemove. Resolve the final position again,
    // and carry a stable neighbour ID through any refresh that occurred during dragging.
    const positions = currentDragPositions();
    const toIndex = dragInsertionIndex(positions, id, draggedStartTop + clientY - startY + itemHeight / 2);
    const beforeId = positions.filter(item => item.id !== id)[toIndex]?.id ?? null;
    const hit = document.elementFromPoint(clientX, clientY);
    const hitGroup = hit?.closest('.task-list__group-block');
    const ownGroup = containerEl?.closest('.task-list__group-block');
    const otherTarget = !!hit?.closest('.things-nav__item[data-view]') || !!hitGroup && hitGroup !== ownGroup;
    // A small end gutter accepts dropping after the last row. X bounds and the
    // actual hit target prevent that tolerance from stealing a sidebar/other-group drop.
    const withinSelf = !!containerEl && acceptsGroupDrop(containerEl.getBoundingClientRect(), clientX, clientY, otherTarget);

    if (withinSelf) {
      dispatch('reorder', { fromIndex, toIndex, id, beforeId });
    }
    dispatch('drop', { id, clientX, clientY, fromGroup: groupKey, withinSelf });
    // Subscribers publish their local order synchronously. Reveal the original node
    // only after dispatch so Svelte hands over to that order in the same render turn.
    cleanup();
    dispatch('dragend', { id });
  }

  function currentDragPositions() {
    const shift = containerEl ? containerEl.getBoundingClientRect().top - initialContainerTop : 0;
    return initialPositions.map(item => ({ ...item, centerY: item.centerY + shift }));
  }

  function preventSelection(event: Event) { event.preventDefault(); }

  function onCancel() {
    const id = draggedId;
    cleanup();
    if (id) dispatch('dragend', { id });
  }

  // 更新所有元素位置
  function updatePositions() {
    items.forEach((item, index) => {
      const id = item[itemKey];
      if (id === draggedId) return;

      const el = itemElements.get(id);
      if (!el) return;

      const offset = calcOffset(index);
      el.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = offset !== 0 ? `translate3d(0, ${offset}px, 0)` : '';
    });
  }

  // 计算位移
  function calcOffset(index: number): number {
    // 向下拖拽：原位置 < 目标位置
    // 例：A(0)拖到C之后(insertIndex=2)，B需要上移1格
    if (draggedIndex < insertIndex) {
      if (index > draggedIndex && index < insertIndex) {
        return -itemHeight; // 上移
      }
    }

    // 向上拖拽：原位置 > 目标位置
    // 例：E(4)拖到A之前(insertIndex=0)，ABCD需要下移1格
    if (draggedIndex > insertIndex) {
      if (index >= insertIndex && index < draggedIndex) {
        return itemHeight; // 下移
      }
    }

    return 0;
  }

  function cleanup() {
    stopAutoScroll();
    document.body.classList.remove('things-is-dragging');

    if (ghostEl) {
      ghostEl.remove();
      ghostEl = null;
    }

    if (indicatorEl) {
      indicatorEl.remove();
      indicatorEl = null;
    }

    if (draggedEl) {
      draggedEl.style.visibility = '';
      draggedEl = null;
    }

    itemElements.forEach(el => {
      el.style.transform = '';
      el.style.transition = '';
    });

    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onEnd);
    document.removeEventListener('touchmove', onMove);
    document.removeEventListener('touchend', onEnd);
    document.removeEventListener('touchcancel', onCancel);
    document.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('selectstart', preventSelection);
    window.removeEventListener('blur', onCancel);

    draggedId = null;
    draggedIndex = -1;
    insertIndex = -1;
    itemHeight = 0;
    startX = 0;
    startY = 0;
    currentX = 0;
    currentY = 0;
    draggedStartLeft = 0;
    draggedStartTop = 0;
    initialPositions = [];
    gapBaseRects = null;
    activeGapHeight = 0;
    activeGapIdx = -1;
    wasOutsideSelf = false;
    scrollContainer = null;
  }

  function getClientY(e: MouseEvent | TouchEvent): number {
    if ('touches' in e) {
      const t = e.touches[0] || e.changedTouches[0];
      return t ? t.clientY : 0;
    }
    return e.clientY;
  }

  function getClientX(e: MouseEvent | TouchEvent): number {
    if ('touches' in e) {
      const t = e.touches[0] || e.changedTouches[0];
      return t ? t.clientX : 0;
    }
    return e.clientX;
  }

  function applyGhostStyles(el: HTMLElement, rect: DOMRect) {
    el.style.cssText = `
      position: fixed;
      top: ${rect.top}px;
      left: ${rect.left}px;
      width: ${rect.width}px;
      height: ${rect.height}px;
      z-index: 10000;
      pointer-events: none;
      opacity: 0.96;
      box-shadow: var(--things-shadow-popover, 0 12px 32px rgba(15, 23, 42, 0.16));
      border: 1px solid var(--things-border, var(--b3-border-color));
      border-radius: var(--things-radius-md, 11px);
      margin: 0;
      box-sizing: border-box;
      background: var(--things-surface-elevated, var(--b3-theme-background));
      color: var(--b3-theme-on-background);
      user-select: none;
      -webkit-user-select: none;
      will-change: transform;
      transition: none;
    `;
  }
</script>

<div class="drag-sort" bind:this={containerEl} data-mobile-sort-group={groupKey}
  use:mobileSort={{ enabled: mobile && sortable, group: 'things-mobile-tasks', onDrop: mobileDrop, onStart: () => dispatch('mobilestart'), onEnd: () => dispatch('mobileend') }}>
  <slot
    items={items}
    isDragging={draggedId !== null}
    draggedId={draggedId}
    {registerItem}
    {unregisterItem}
    {handleDragStart}
  />
</div>

<style>
  .drag-sort {
    position: relative;
    /* 空分组也保留落点区域：否则空组高度为 0，只有组头一条线能命中，
       拖到"今晚"这类空分组必须精确指着标题才出指引线 */
    min-height: 48px;
  }
</style>
