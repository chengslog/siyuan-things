<script lang="ts">
  // Keep a keyed slot for sorting, but defer the editor and its draft until
  // the row approaches the viewport. Never unmount a card on scroll.
  export let defer: boolean;
  export let id: string;
  export let title: string;
  export let registerItem: (id: string, el: HTMLElement) => void;
  export let unregisterItem: (id: string) => void;
  export let observe: (el: HTMLElement, show: () => void) => () => void;

  let mounted = !defer || typeof IntersectionObserver === "undefined";
  $: if (!defer) mounted = true;

  function placeholder(node: HTMLElement) {
    registerItem(id, node);
    const stop = observe(node, () => { mounted = true; });
    return {
      destroy() {
        stop();
        unregisterItem(id);
      },
    };
  }
</script>

{#if mounted}
  <slot />
{:else}
  <div class="task-placeholder" use:placeholder>{title}</div>
{/if}

<style>
  .task-placeholder {
    /* Match a single desktop row, including borders and the 2px gap. */
    font-size: 14.5px;
    line-height: 1.48;
    height: 1.48em;
    box-sizing: content-box;
    padding: 10px 10px 12px 36px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
</style>
