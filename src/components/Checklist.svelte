<script lang="ts">
  import { Icon } from "@/icons";
  import { createEventDispatcher, onDestroy, tick } from "svelte";
  import { autoSizeTextarea as autoGrow } from '@/utils/autoSizeTextarea';
  import { mobileSort, type MobileSortDrop } from '@/utils/mobileSort';
  import { dragInsertionIndex } from '@/utils/taskOrder';
  import { cardCollapse } from '@/utils/motion';
  function mobileDrop(drop: MobileSortDrop) {
    const next = [...items];
    const [item] = next.splice(drop.fromIndex, 1);
    if (!item) return;
    next.splice(drop.toIndex, 0, item);
    items = next;
    dispatch('change', { items });
  }

  export let items: Array<{ id: string; title: string; completed: boolean }> = [];
  export let showDragHandle: boolean = false;
  export let mobile = false;

  const dispatch = createEventDispatcher();

  // 拖动状态
  let draggedId: string | null = null;
  let draggedIndex: number = -1;
  let insertIndex: number = -1;
  let itemHeight: number = 0;

  // DOM 引用
  let itemElements: Map<string, HTMLElement> = new Map();
  let ghostEl: HTMLElement | null = null;
  let draggedEl: HTMLElement | null = null;

  // 记录所有元素的初始位置
  let initialPositions: Array<{ id: string; centerY: number }> = [];

  // 鼠标状态
  let startY: number = 0;
  let currentY: number = 0;
  let draggedStartTop: number = 0;

  onDestroy(() => {
    cleanup();
  });

  function registerItem(id: string, el: HTMLElement) {
    if (el) {
      itemElements.set(id, el);
    }
  }

  // Svelte use action for binding elements
  function registerItemAction(node: HTMLElement, id: string) {
    registerItem(id, node);
    return {
      destroy() {
        itemElements.delete(id);
      }
    };
  }

  // 本地行 id 生成（Date.now() 同毫秒可能重复，加序号兜底）
  let idSeq = 0;
  function genId(): string {
    return `ck-${Date.now()}-${idSeq++}`;
  }

  // 只保证清单至少有一个输入行（新建模式/空清单能输入第一条）；
  // 新行仅由回车创建（见 handleKeydown），打字过程中不再自动追加。
  $: {
    if (items.length === 0) {
      items = [{ id: genId(), title: "", completed: false }];
    }
  }

  function toggleItem(id: string) {
    items = items.map(item =>
      item.id === id ? { ...item, completed: !item.completed } : item
    );
    dispatch("change", { items });
  }

  function updateItemTitle(id: string, title: string) {
    items = items.map(item =>
      item.id === id ? { ...item, title } : item
    );
    dispatch("change", { items });
  }

  function removeItem(id: string) {
    items = items.filter(item => item.id !== id);
    // 确保至少有一个空项
    if (items.length === 0) {
      items = [{ id: genId(), title: "", completed: false }];
    }
    dispatch("change", { items });
  }

  // 记录需要聚焦的新项 ID
  let pendingFocusId: string | null = null;

  // 当新空项被添加后（包括父组件重渲染恢复的情况），聚焦它
  $: if (pendingFocusId) {
    const targetId = pendingFocusId;
    pendingFocusId = null;
    tick().then(() => {
      const el = itemElements.get(targetId);
      if (el) {
        const input = el.querySelector('.checklist__input');
        if (input) (input as HTMLInputElement).focus();
      }
    });
  }

  // 检查项输入框自动增高：长文本换行显示（回车仍是新建项，不产生换行符）

  function handleKeydown(e: KeyboardEvent, id: string) {
    // iOS/macOS Chinese IMEs also use Enter to confirm a composing word.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();

      const currentIndex = items.findIndex(item => item.id === id);
      const currentItem = items[currentIndex];

      if (currentItem && currentItem.title.trim()) {
        // 在当前项后面插入新空项
        const newId = genId();
        const newItems = [...items];
        newItems.splice(currentIndex + 1, 0, { id: newId, title: "", completed: false });
        items = newItems;
        dispatch("change", { items });

        // 聚焦新项
        pendingFocusId = newId;
      } else if (!currentItem?.title.trim()) {
        // 当前空项按 Enter，聚焦下一项（如果有的话）
        const nextItem = items[currentIndex + 1];
        if (nextItem) {
          const nextEl = itemElements.get(nextItem.id);
          if (nextEl) {
            const input = nextEl.querySelector('.checklist__input');
            if (input) (input as HTMLInputElement).focus();
          }
        }
      }
    }
  }

  // 拖动功能 - 只有点击拖动按钮才能触发
  function handleDragMouseDown(e: MouseEvent, id: string) {
    if (mobile) return;
    e.preventDefault();
    e.stopPropagation();
    startDrag(id, e.clientY);
  }

  function handleDragTouchStart(e: TouchEvent, id: string) {
    if (mobile) return;
    if (e.touches.length !== 1) return;
    e.preventDefault();
    e.stopPropagation();
    try { navigator.vibrate?.(12); } catch { /* optional */ }
    startDrag(id, e.touches[0].clientY);
  }

  function startDrag(id: string, clientY: number) {
    const el = itemElements.get(id);
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const index = items.findIndex(item => item.id === id);

    // 记录所有元素的初始位置
    initialPositions = [];
    for (const item of items) {
      const itemEl = itemElements.get(item.id);
      if (!itemEl) continue;
      const itemRect = itemEl.getBoundingClientRect();
      initialPositions.push({
        id: item.id,
        centerY: itemRect.top + itemRect.height / 2
      });
    }

    const nextEl = index >= 0 && index < items.length - 1 ? itemElements.get(items[index + 1].id) : null;
    const prevEl = index > 0 ? itemElements.get(items[index - 1].id) : null;
    const pitch = nextEl
      ? nextEl.getBoundingClientRect().top - rect.top
      : prevEl
        ? rect.bottom - prevEl.getBoundingClientRect().bottom
        : rect.height;

    // 初始化状态
    draggedId = id;
    draggedIndex = index;
    insertIndex = index;
    itemHeight = pitch > 0 ? pitch : rect.height;
    startY = clientY;
    currentY = clientY;
    draggedStartTop = rect.top;
    draggedEl = el;

    // 创建幽灵元素（GPU transform 跟随；cloneNode 不会复制 textarea 的当前输入值，需要显式同步）
    ghostEl = el.cloneNode(true) as HTMLElement;
    const srcTextarea = el.querySelector('textarea');
    const dstTextarea = ghostEl.querySelector('textarea');
    if (srcTextarea && dstTextarea) dstTextarea.value = srcTextarea.value;
    applyGhostStyles(ghostEl, rect);
    ghostEl.style.transform = 'translate3d(0, 0, 0) scale(1.01)';
    document.body.appendChild(ghostEl);
    document.body.classList.add('things-is-dragging');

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
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  }

  function onCancel() {
    const id = draggedId;
    cleanup();
    if (id) dispatch('dragend', { id });
  }

  function onMove(e: MouseEvent | TouchEvent) {
    if (!draggedId || !ghostEl) return;
    e.preventDefault();

    currentY = 'touches' in e ? (e.touches[0]?.clientY ?? currentY) : e.clientY;
    const deltaY = currentY - startY;

    // 计算新的幽灵位置并限制在清单边界内
    let newTop = draggedStartTop + deltaY;
    const firstPos = initialPositions[0];
    const lastPos = initialPositions[initialPositions.length - 1];
    if (firstPos && lastPos) {
      newTop = Math.max(firstPos.centerY - itemHeight, Math.min(lastPos.centerY, newTop));
    }

    ghostEl.style.transform = `translate3d(0, ${newTop - draggedStartTop}px, 0) scale(1.01)`;

    // 基于去源后的同行中心点计算最终目标槽位索引（0..items.length-1），修复向下拖动差 1 偏移
    const ghostCenterY = newTop + itemHeight / 2;
    const newInsertIndex = dragInsertionIndex(initialPositions, draggedId, ghostCenterY);

    if (newInsertIndex !== insertIndex) {
      insertIndex = newInsertIndex;
      updatePositions();
    }
  }

  function onEnd() {
    if (!draggedId) return;

    const id = draggedId;
    const fromIndex = draggedIndex;
    const toIndex = insertIndex;

    // 如果位置发生变化，重新排列 items
    if (fromIndex !== toIndex) {
      const newItems = [...items];
      const [movedItem] = newItems.splice(fromIndex, 1);
      newItems.splice(toIndex, 0, movedItem);
      items = newItems;
      dispatch("change", { items });
    }

    cleanup();
    dispatch('dragend', { id });
  }

  // 更新所有元素位置
  function updatePositions() {
    items.forEach((item, index) => {
      if (item.id === draggedId) return;

      const el = itemElements.get(item.id);
      if (!el) return;

      const offset = calcOffset(index);
      el.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = offset !== 0 ? `translate3d(0, ${offset}px, 0)` : '';
    });
  }

  // 计算位移
  function calcOffset(index: number): number {
    // 向下拖拽
    if (draggedIndex < insertIndex) {
      if (index > draggedIndex && index <= insertIndex) {
        return -itemHeight; // 上移
      }
    }

    // 向上拖拽
    if (draggedIndex > insertIndex) {
      if (index >= insertIndex && index < draggedIndex) {
        return itemHeight; // 下移
      }
    }

    return 0;
  }

  function cleanup() {
    document.body.classList.remove('things-is-dragging');
    if (ghostEl) {
      ghostEl.remove();
      ghostEl = null;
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
    window.removeEventListener('blur', onCancel);

    draggedId = null;
    draggedIndex = -1;
    insertIndex = -1;
    itemHeight = 0;
    startY = 0;
    currentY = 0;
    draggedStartTop = 0;
    initialPositions = [];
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
      opacity: 0.9;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
      border-radius: 8px;
      margin: 0;
      box-sizing: border-box;
      background: var(--things-surface-elevated, var(--b3-theme-background));
      color: var(--b3-theme-on-background);
      border: 1px solid var(--things-border);
      will-change: transform;
      transition: none;
    `;
  }
</script>

<div class="checklist" use:mobileSort={{ enabled: mobile && showDragHandle, handle: '.checklist__drag', onDrop: mobileDrop }}>
  {#each items as item (item.id)}
    <div
      class="checklist__item"
      data-sort-id={item.id}
      class:is-dragging={draggedId === item.id}
      in:cardCollapse|local={{ duration: 150, slideY: -3, disabled: mobile || draggedId !== null }}
      out:cardCollapse|local={{ duration: 130, disabled: mobile || draggedId !== null }}
      use:registerItemAction={item.id}
    >
      <button
        class="checklist__check"
        class:is-done={item.completed}
        on:click={() => toggleItem(item.id)}
      >
        {#if item.completed}
          <svg><use xlink:href="#iconThingsCheck" /></svg>
        {/if}
      </button>
      <textarea
        class="checklist__input"
        class:is-done={item.completed}
        placeholder="检查项"
        rows="1"
        bind:value={item.title}
        use:autoGrow={item.title}
        on:blur={() => dispatch("change", { items })}
        on:keydown={(e) => handleKeydown(e, item.id)}
      ></textarea>
      <div class="checklist__actions">
        <button
          class="checklist__delete"
          on:click={() => removeItem(item.id)}
          title="删除" aria-label="删除清单项"
        >
          <Icon name="iconThingsTrash" size={16} />
        </button>
        {#if showDragHandle}
          <div
            class="checklist__drag"
            title="拖动排序"
            on:mousedown={(e) => handleDragMouseDown(e, item.id)}
            on:touchstart|nonpassive={(e) => handleDragTouchStart(e, item.id)}
          >
            <svg viewBox="0 0 24 24" fill="currentColor">
              <circle cx="9" cy="6" r="1.5"/>
              <circle cx="15" cy="6" r="1.5"/>
              <circle cx="9" cy="12" r="1.5"/>
              <circle cx="15" cy="12" r="1.5"/>
            </svg>
          </div>
        {/if}
      </div>
    </div>
  {/each}
</div>

<style lang="scss">
  .checklist {
    display: flex;
    flex-direction: column;

    &__item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 0;
      border-bottom: 1px solid var(--things-border-subtle);

      &:last-child {
        border-bottom: none;
      }

      &.is-dragging {
        opacity: 0;
      }
    }

    &__check {
      flex-shrink: 0;
      width: 16px;
      height: 16px;
      padding: 0;
      border: 1.5px solid var(--things-border-strong);
      border-radius: 50%;
      background: transparent;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      transition:
        background-color var(--things-transition-fast),
        border-color var(--things-transition-fast),
        transform var(--things-transition-fast);

      svg {
        width: 10px;
        height: 10px;
        color: var(--things-on-accent);
      }

      &:hover {
        border-color: var(--things-accent);
        background: var(--things-accent-soft);
      }

      &.is-done {
        background: var(--things-accent);
        border-color: var(--things-accent);

        svg {
          animation: checklist-check-pop 200ms var(--things-ease-spring);
        }
      }
    }

    &__input {
      flex: 1;
      border: none;
      outline: none;
      font-size: 13px;
      line-height: 1.4;
      font-family: inherit;
      color: var(--b3-theme-on-surface);
      background: transparent;
      padding: 2px 0;
      min-width: 0;
      resize: none; // 靠 autoGrow 自动增高，不给手动拖拽手柄
      overflow: hidden;
      word-break: break-word;
      white-space: pre-wrap;

      &.is-done {
        text-decoration: line-through;
        color: var(--b3-theme-on-surface-light);
      }

      &::placeholder {
        color: var(--b3-theme-on-surface-light);
      }
    }

    &__actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }

    &__delete {
      flex-shrink: 0;
      width: 22px;
      height: 22px;
      padding: 0;
      border: none;
      background: transparent;
      cursor: pointer;
      color: var(--b3-theme-on-surface-light);
      font-size: 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: var(--things-radius-xs);
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      &:hover {
        background: var(--things-danger-soft);
        color: var(--things-danger);
      }
    }

    &__drag {
      flex-shrink: 0;
      width: 22px;
      height: 22px;
      cursor: grab;
      color: var(--b3-theme-on-surface-light);
      display: flex;
      align-items: center;
      justify-content: center;
      border-radius: var(--things-radius-xs);
      transition: background-color var(--things-transition-fast), color var(--things-transition-fast);

      svg {
        width: 14px;
        height: 14px;
      }

      &:hover {
        background: var(--things-surface-hover);
        color: var(--b3-theme-on-background);
      }

      &:active {
        cursor: grabbing;
      }
    }
  }

  @keyframes checklist-check-pop {
    0% {
      opacity: 0;
      transform: scale(0.45);
    }
    65% {
      opacity: 1;
      transform: scale(1.14);
    }
    100% {
      opacity: 1;
      transform: scale(1);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .checklist__check.is-done svg {
      animation: none !important;
    }
  }
</style>
