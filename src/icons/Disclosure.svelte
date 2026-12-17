<script lang="ts">
  export let expanded: boolean;
</script>

<svg class="things-disclosure" class:is-collapsed={!expanded}
  width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
  <path d="M2 4H12L7 10Z" fill="currentColor" stroke="none" />
</svg>

<style>
  .things-disclosure {
    display: block;
    flex: none;
    color: var(--b3-theme-on-surface-light);
    transition: transform 235ms cubic-bezier(.24,.46,.24,1);
  }
  .is-collapsed { transform: rotate(-90deg); }
  @media (prefers-reduced-motion: reduce) {
    .things-disclosure { transition: none; }
  }
</style>
