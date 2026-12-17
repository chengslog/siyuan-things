<script lang="ts">
  /**
   * 项目 / 区域通用备注组件（Things 3 无框通透风）：
   * - 常态无边框无底色，与标题/进度条严格左对齐；悬停柔和浮现浅底与右侧编辑按钮（预留右边距不撞字）。
   * - 超出阈值高度时使用 CSS 遮罩自然渐隐，并在正文下方常驻「展开全部 / 收起备注」切换按钮。
   * - 点击正文（排除链接与文本划选）或编辑按钮进入精致聚焦编辑卡片，支持 Markdown、图片粘贴/拖入及快捷键。
   */
  import { afterUpdate, onDestroy, tick } from "svelte";
  import { Icon } from "@/icons";
  import { renderMarkdown } from "@/utils/markdown";
  import { uploadImage } from "@/utils/upload";

  export let entityId: string;
  export let notes: string = "";
  export let placeholder: string = "添加备注…";
  export let editPlaceholder: string = "写点项目背景、目标或参考资料…（支持 Markdown，可粘贴或拖入图片）";
  export let onSave: (nextNotes: string) => Promise<void> | void;

  const COLLAPSED_MAX_HEIGHT = 116;

  let editing = false;
  let draft = "";
  let expanded = false;
  let isOverflowing = false;
  let uploading = false;
  let lastEntityId = entityId;

  let editorEl: HTMLElement | null = null;
  let textareaEl: HTMLTextAreaElement | null = null;
  let contentEl: HTMLElement | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let observedEl: HTMLElement | null = null;

  $: hasContent = Boolean(notes && notes.trim());
  $: renderedNotes = renderMarkdown(notes || "");

  // 切换项目或区域时重置展开/编辑状态，避免串页
  $: if (entityId !== lastEntityId) {
    lastEntityId = entityId;
    expanded = false;
    editing = false;
    document.removeEventListener("mousedown", onOutsideMouseDown);
  }

  function measureOverflow() {
    if (!contentEl || !hasContent) {
      isOverflowing = false;
      return;
    }
    isOverflowing = contentEl.scrollHeight > COLLAPSED_MAX_HEIGHT + 4;
  }

  function syncObserver() {
    if (observedEl === contentEl) return;
    resizeObserver?.disconnect();
    observedEl = contentEl;
    if (contentEl && typeof ResizeObserver !== "undefined") {
      if (!resizeObserver) {
        resizeObserver = new ResizeObserver(() => measureOverflow());
      }
      resizeObserver.observe(contentEl);
    }
  }

  afterUpdate(() => {
    syncObserver();
    measureOverflow();
  });

  let outsideListenerTimer: ReturnType<typeof setTimeout> | null = null;

  onDestroy(() => {
    if (outsideListenerTimer !== null) {
      clearTimeout(outsideListenerTimer);
      outsideListenerTimer = null;
    }
    document.removeEventListener("mousedown", onOutsideMouseDown);
    resizeObserver?.disconnect();
  });

  function clearOutsideListener() {
    if (outsideListenerTimer !== null) {
      clearTimeout(outsideListenerTimer);
      outsideListenerTimer = null;
    }
    document.removeEventListener("mousedown", onOutsideMouseDown);
  }

  function startEdit() {
    draft = notes || "";
    editing = true;
    tick().then(() => {
      textareaEl?.focus();
      if (textareaEl) {
        textareaEl.selectionStart = textareaEl.selectionEnd = textareaEl.value.length;
      }
    });
    // 点编辑卡片外即提交收起——任务卡片 mousedown preventDefault 会吞掉 blur，因此保留外点监听
    clearOutsideListener();
    outsideListenerTimer = setTimeout(() => {
      outsideListenerTimer = null;
      if (editing) document.addEventListener("mousedown", onOutsideMouseDown);
    }, 0);
  }

  function cancelEdit() {
    if (!editing) return;
    editing = false;
    draft = notes || "";
    clearOutsideListener();
  }

  async function commitEdit() {
    if (!editing) return;
    const nextNotes = draft;
    clearOutsideListener();
    if (nextNotes !== (notes || "")) {
      try {
        await onSave(nextNotes);
      } catch (error) {
        showMessage(`保存备注失败：${(error as Error).message}`, 5000, "error");
        outsideListenerTimer = setTimeout(() => {
          outsideListenerTimer = null;
          if (editing) document.addEventListener("mousedown", onOutsideMouseDown);
        }, 0);
        return;
      }
    }
    editing = false;
  }

  function onOutsideMouseDown(e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (target && editorEl?.contains(target)) return;
    void commitEdit();
  }

  function handleReadClick(e: MouseEvent) {
    const target = e.target as HTMLElement | null;
    if (target?.closest("a")) return;
    const selection = window.getSelection?.()?.toString().trim();
    if (selection) return;
    startEdit();
  }

  function handleBlur(e: FocusEvent) {
    const nextTarget = e.relatedTarget as Node | null;
    if (nextTarget && editorEl?.contains(nextTarget)) return;
    void commitEdit();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelEdit();
    } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void commitEdit();
    }
  }

  async function insertImageFiles(files: FileList | File[]) {
    const images = Array.from(files).filter((file) => file.type.startsWith("image/"));
    if (!images.length || !textareaEl) return;
    uploading = true;
    try {
      for (const file of images) {
        const path = await uploadImage(file);
        if (!path) continue;
        const markdown = `![image](${path})`;
        const start = textareaEl.selectionStart ?? draft.length;
        const end = textareaEl.selectionEnd ?? draft.length;
        const before = draft.slice(0, start);
        const after = draft.slice(end);
        const needsLeadingNewline = before.length > 0 && !before.endsWith("\n");
        const insertion = `${needsLeadingNewline ? "\n" : ""}${markdown}\n`;
        draft = before + insertion + after;
        await tick();
        const cursor = start + insertion.length;
        textareaEl?.focus();
        textareaEl?.setSelectionRange(cursor, cursor);
      }
    } finally {
      uploading = false;
    }
  }

  function handlePaste(e: ClipboardEvent) {
    const items = e.clipboardData?.files;
    if (!items?.length) return;
    if (Array.from(items).some((file) => file.type.startsWith("image/"))) {
      e.preventDefault();
      void insertImageFiles(items);
    }
  }

  function handleDrop(e: DragEvent) {
    const files = e.dataTransfer?.files;
    if (!files?.length) return;
    if (Array.from(files).some((file) => file.type.startsWith("image/"))) {
      e.preventDefault();
      void insertImageFiles(files);
    }
  }

  function autoGrow(node: HTMLTextAreaElement) {
    const resize = () => {
      node.style.height = "auto";
      node.style.height = `${Math.min(node.scrollHeight, 360)}px`;
    };
    resize();
    const timer = setTimeout(resize, 40);
    node.addEventListener("input", resize);
    return {
      update: resize,
      destroy() {
        clearTimeout(timer);
        node.removeEventListener("input", resize);
      },
    };
  }
</script>

<div class="entity-notes" on:click|stopPropagation>
  {#if editing}
    <div
      class="entity-notes__editor"
      bind:this={editorEl}
      on:mousedown|stopPropagation
      on:mouseup|stopPropagation
    >
      <textarea
        class="entity-notes__textarea"
        bind:this={textareaEl}
        bind:value={draft}
        use:autoGrow={draft}
        on:blur={handleBlur}
        on:keydown={handleKeydown}
        on:paste={handlePaste}
        on:drop={handleDrop}
        placeholder={editPlaceholder}
        rows="3"
      ></textarea>
      <div class="entity-notes__footer">
        <span class="entity-notes__hint">
          {uploading ? "图片上传中…" : "Markdown · Ctrl+Enter 保存 · Esc 取消"}
        </span>
        <div class="entity-notes__actions">
          <button
            type="button"
            class="entity-notes__cancel"
            on:mousedown|preventDefault
            on:click|stopPropagation={cancelEdit}
          >取消</button>
          <button
            type="button"
            class="entity-notes__done"
            on:mousedown|preventDefault
            on:click|stopPropagation={commitEdit}
          >完成</button>
        </div>
      </div>
    </div>
  {:else if hasContent}
    <div
      class="entity-notes__read"
      on:mousedown|stopPropagation
      on:mouseup|stopPropagation
      on:click|stopPropagation={handleReadClick}
    >
      <div
        class="entity-notes__md"
        class:is-collapsed={!expanded && isOverflowing}
        class:is-expanded={expanded}
        bind:this={contentEl}
      >{@html renderedNotes}</div>
      <button
        type="button"
        class="entity-notes__edit"
        on:click|stopPropagation={startEdit}
        title="编辑备注"
        aria-label="编辑备注"
      >
        <Icon name="iconThingsPencil" size={12} />
      </button>
      {#if isOverflowing}
        <button
          type="button"
          class="entity-notes__toggle"
          aria-expanded={expanded}
          on:click|stopPropagation={() => (expanded = !expanded)}
        >
          <span>{expanded ? "收起备注" : "展开全部"}</span>
          <svg
            class="entity-notes__toggle-chevron"
            class:is-expanded={expanded}
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      {/if}
    </div>
  {:else}
    <button
      type="button"
      class="entity-notes__empty"
      on:mousedown|stopPropagation
      on:mouseup|stopPropagation
      on:click|stopPropagation={startEdit}
    >
      <Icon name="iconThingsNote" size={13} klass="entity-notes__empty-icon" />
      <span>{placeholder}</span>
    </button>
  {/if}
</div>

<style lang="scss">
  .entity-notes {
    margin-top: 0;

    // 读态：常态无框无底色，负边距 + 内边距让文字与上方标题/进度条严格 0px 左对齐，悬停柔和提亮且无位移
    &__read {
      position: relative;
      margin: 0 -10px;
      padding: 6px 10px;
      border-radius: var(--things-radius-md);
      cursor: text;
      transition: background-color var(--things-transition-fast);

      &:hover {
        background: var(--things-surface-subtle);
      }
    }

    &__md {
      width: 100%;
      box-sizing: border-box;
      padding-right: 34px; // 为右上角编辑按钮预留独立通道，绝不遮挡正文文字
      font-size: 13.5px;
      line-height: 1.68;
      color: color-mix(in srgb, var(--b3-theme-on-background) 80%, var(--b3-theme-on-surface-light));
      word-break: break-word;

      &.is-collapsed {
        max-height: 116px;
        overflow: hidden;
        mask-image: linear-gradient(to bottom, #000 62%, transparent 100%);
        -webkit-mask-image: linear-gradient(to bottom, #000 62%, transparent 100%);
      }

      &.is-expanded {
        max-height: none;
        mask-image: none;
        -webkit-mask-image: none;
      }

      :global(> :first-child) {
        margin-top: 0;
      }

      :global(> :last-child) {
        margin-bottom: 0;
      }

      :global(h1),
      :global(h2),
      :global(h3),
      :global(h4) {
        margin: 10px 0 4px;
        font-weight: 600;
        line-height: 1.4;
        color: var(--b3-theme-on-background);
      }

      :global(h1) { font-size: 15.5px; }
      :global(h2) { font-size: 14.5px; }
      :global(h3),
      :global(h4) { font-size: 13.5px; }

      :global(p) {
        margin: 0 0 8px;
      }

      :global(strong) {
        color: var(--b3-theme-on-background);
        font-weight: 600;
      }

      :global(ul),
      :global(ol) {
        margin: 0 0 8px;
        padding-left: 18px;
      }

      :global(li + li) {
        margin-top: 3px;
      }

      :global(li > p) {
        margin: 0;
      }

      :global(code) {
        background: var(--things-surface-hover);
        border: 1px solid var(--things-border-subtle);
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 12px;
        font-family: var(--b3-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace);
      }

      :global(pre) {
        background: var(--things-surface-subtle);
        border: 1px solid var(--things-border-subtle);
        padding: 9px 11px;
        border-radius: var(--things-radius-sm);
        overflow-x: auto;
        margin: 0 0 8px;
        font-size: 12px;
        line-height: 1.55;
      }

      :global(pre code) {
        background: transparent;
        border: none;
        padding: 0;
        font-size: inherit;
      }

      :global(blockquote) {
        margin: 0 0 8px;
        padding: 2px 0 2px 11px;
        border-left: 2.5px solid var(--things-accent-border-strong);
        color: var(--b3-theme-on-surface-light);
      }

      :global(hr) {
        border: none;
        border-top: 1px solid var(--things-border-subtle);
        margin: 10px 0;
      }

      :global(img) {
        display: block;
        max-width: 100%;
        max-height: 260px;
        object-fit: contain;
        border-radius: var(--things-radius-sm);
        margin: 6px 0;
      }

      :global(a) {
        color: var(--things-accent-text);
        text-decoration: underline;
        text-decoration-color: var(--things-accent-border-strong);
        text-underline-offset: 2px;
        cursor: pointer;

        &:hover {
          color: var(--things-accent);
          text-decoration-color: var(--things-accent);
        }
      }

      :global(table) {
        display: block;
        max-width: 100%;
        overflow-x: auto;
        border-collapse: collapse;
        margin: 0 0 8px;
        font-size: 12.5px;
      }

      :global(th),
      :global(td) {
        padding: 5px 8px;
        border: 1px solid var(--things-border-subtle);
        text-align: left;
      }

      :global(th) {
        background: var(--things-surface-subtle);
        font-weight: 600;
        color: var(--b3-theme-on-background);
      }
    }

    &__edit {
      position: absolute;
      top: 6px;
      right: 6px;
      width: 26px;
      height: 26px;
      padding: 0;
      border: 1px solid var(--things-border-subtle);
      border-radius: var(--things-radius-xs);
      background: var(--things-surface-elevated);
      color: var(--b3-theme-on-surface-light);
      box-shadow: var(--things-shadow-xs);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      opacity: 0;
      transition:
        opacity var(--things-transition-fast),
        color var(--things-transition-fast),
        background-color var(--things-transition-fast),
        border-color var(--things-transition-fast);

      .entity-notes__read:hover &,
      .entity-notes__read:focus-within & {
        opacity: 1;
      }

      &:hover {
        color: var(--things-accent);
        border-color: var(--things-accent-border-strong);
        background: var(--things-accent-tint);
      }

      &:focus-visible {
        opacity: 1;
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }

    &__toggle {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-top: 6px;
      padding: 2px 8px 2px 2px;
      border: none;
      border-radius: var(--things-radius-xs);
      background: transparent;
      color: var(--things-accent-text);
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 18px;
      cursor: pointer;
      transition:
        color var(--things-transition-fast),
        background-color var(--things-transition-fast);

      &:hover {
        color: var(--things-accent);
        background: var(--things-accent-soft);
      }

      &:focus-visible {
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }

    &__toggle-chevron {
      transition: transform var(--things-transition-fast);

      &.is-expanded {
        transform: rotate(180deg);
      }
    }

    // 空态：极简无框左对齐入口
    &__empty {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin: 0 -8px;
      padding: 4px 8px;
      border: none;
      border-radius: var(--things-radius-sm);
      background: transparent;
      color: color-mix(in srgb, var(--b3-theme-on-surface-light) 78%, transparent);
      font: inherit;
      font-size: 13px;
      line-height: 1.5;
      cursor: pointer;
      transition:
        color var(--things-transition-fast),
        background-color var(--things-transition-fast);

      &:hover {
        color: var(--b3-theme-on-surface);
        background: var(--things-surface-subtle);
      }

      &:focus-visible {
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }

    :global(.entity-notes__empty-icon) {
      opacity: 0.7;
    }

    // 编辑态：自然浮起的聚焦卡片
    &__editor {
      margin: 0 -10px;
      padding: 10px 12px 8px;
      border: 1px solid var(--things-accent-border-strong);
      border-radius: var(--things-radius-md);
      background: var(--b3-theme-background);
      box-shadow: var(--things-focus-ring), var(--things-shadow-card);
    }

    &__textarea {
      display: block;
      width: 100%;
      box-sizing: border-box;
      padding: 0;
      border: none;
      outline: none;
      font-size: 13.5px;
      font-family: inherit;
      line-height: 1.65;
      color: var(--b3-theme-on-background);
      background: transparent;
      resize: none;
      overflow-y: auto;
      min-height: 68px;
      max-height: 360px;

      &::placeholder {
        color: var(--b3-theme-on-surface-light);
        opacity: 0.8;
      }
    }

    &__footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 8px;
      padding-top: 7px;
      border-top: 1px solid var(--things-border-subtle);
    }

    &__hint {
      font-size: 11.5px;
      color: var(--b3-theme-on-surface-light);
      opacity: 0.85;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }

    &__actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    &__cancel,
    &__done {
      border-radius: var(--things-radius-xs);
      padding: 4px 10px;
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      line-height: 18px;
      cursor: pointer;
      transition:
        background-color var(--things-transition-fast),
        color var(--things-transition-fast),
        border-color var(--things-transition-fast),
        opacity var(--things-transition-fast);

      &:focus-visible {
        outline: none;
        box-shadow: var(--things-focus-ring);
      }
    }

    &__cancel {
      border: 1px solid transparent;
      background: transparent;
      color: var(--b3-theme-on-surface-light);

      &:hover {
        background: var(--things-surface-hover);
        color: var(--b3-theme-on-background);
      }
    }

    &__done {
      border: 1px solid var(--things-accent);
      background: var(--things-accent);
      color: var(--things-on-accent);
      font-weight: 600;

      &:hover {
        opacity: 0.9;
      }
    }
  }
</style>
