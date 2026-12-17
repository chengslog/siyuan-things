<script lang="ts">
  import { Icon } from "@/icons";
  // In read mode the shoreline sits behind the text, outside its measured height.
  export let projectBanner = false;
  export let quiet = false;
  export let compact = false;
  export let label = "添加备注";
</script>

{#if !quiet}
  <button type="button" class="note-banner" class:project-banner={projectBanner} class:compact
    on:mousedown|stopPropagation on:mouseup|stopPropagation on:click|stopPropagation>
    <Icon name="iconThingsAdd" size={16} />
    {label}
    <svelte:self quiet {projectBanner} />
  </button>
{:else}
  <span class="note-shore" class:panorama={projectBanner} aria-hidden="true">
    {#if projectBanner}
      <svg class="river" viewBox="0 0 800 124" preserveAspectRatio="none">
        <path d="M0 91Q96 55 220 72T430 70T626 75T800 60V124H0Z" fill="#80bdb4" opacity=".45"/>
        <path d="M0 106Q120 75 220 85T450 86T680 91L800 85V124H0Z" fill="#67aea2" opacity=".48"/>
        <path d="M0 93H800V124H0Z" fill="#a7d6e5"/>
        <path d="M265 102h76m27 8h42m-15-12h55m-146 19h23" stroke="white" stroke-width="2" opacity=".7"/>
      </svg>
    {/if}
    <svg viewBox="0 0 360 80" preserveAspectRatio="xMaxYMax meet">
      <circle cx="229" cy="29" r="15" fill="#f8c57a"/>
      <path d="M77 24h80c-1-5-7-7-14-6-4-14-25-14-30-3-10-3-16 1-17 5-9-1-14 0-19 4M251 16h47q-5-6-13-4-12-13-21 0-8-1-13 4" fill="#fff" opacity=".86"/>
      <path d="M165 18q5-1 8 4 2-6 9-7m3 12q4-1 6 3 2-4 6-5" fill="none" stroke="#698e99" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M0 63Q87 21 145 39T257 38T360 25V80H0" fill="#bddcd5"/>
      <path d="M0 56Q78 37 130 48T259 46T360 38V80H0" fill="#91c7b8"/>
      <path d="M0 51H360V80H0" fill="#a7d6e5"/>
      <path d="M97 58h52m77-3h22m-58 12h29m-61 6h37m35-10h27m-180 4h41" stroke="#fff" opacity=".8" stroke-width="1.7" stroke-linecap="round"/>
      <path d="M170 55h34l-6 6h-21z" fill="#547c8a"/>
      <path d="M187 26v26h-17z" fill="#fffdf0"/><path d="M190 32v20h12z" fill="#f19d72"/>
      <path d="M242 80Q274 46 360 52V80" fill="#70ad9b"/>
      <path d="M273 80Q305 60 360 63V80" fill="#4f9087"/>
      <g fill="#6eaf95"><ellipse cx="290" cy="39" rx="10" ry="16"/><ellipse cx="338" cy="28" rx="15" ry="26"/></g>
      <ellipse cx="311" cy="33" rx="12" ry="24" fill="#458e83"/>
      <path d="M290 61V39m21 21V25m0 17-6-7m33 23V19m0 19 8-10" stroke="#396f6c" stroke-width="2" fill="none"/>
      <path d="M262 74l-3-5m7 3 2-6m56 9-3-6m9 5 2-6" stroke="#f8dfa5" stroke-width="3" stroke-linecap="round"/>
    </svg>
  </span>
{/if}

<style>
  .note-banner {
    position: relative;
    isolation: isolate;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    box-sizing: border-box;
    min-height: 76px;
    padding: 10px 16px;
    color: color-mix(in srgb, var(--b3-theme-on-background) 76%, #509a97);
    background: color-mix(in srgb, #78bfc9 10%, var(--b3-theme-background));
    border: 0;
    border-radius: var(--things-radius-md, 10px);
    font-size: 13px;
    font-weight: 500;
    line-height: 1.5;
    font-family: inherit;
    cursor: pointer;
  }
  .note-banner.compact { min-height: 48px; padding: 6px 10px; }
  .note-banner.compact :global(.note-shore) {
    mask-image: linear-gradient(90deg, transparent max(88px, 26%), black max(136px, 70%));
  }
  .note-banner:hover { background: color-mix(in srgb, #78bfc9 17%, var(--b3-theme-background)); }
  .note-banner:focus-visible { outline: 2px solid var(--b3-theme-primary); outline-offset: 2px; }
  .note-shore {
    position: absolute;
    inset: 0;
    z-index: -1;
    pointer-events: none;
    border-radius: inherit;
    overflow: hidden;
    opacity: .09;
    mask-image: linear-gradient(90deg, transparent 20%, black 80%);
  }
  .note-shore svg {
    position: absolute;
    bottom: 0;
    right: 0;
    height: min(100%, 80px);
    width: auto;
    max-width: 100%;
    mask-image: linear-gradient(to right, transparent, black 40%);
  }
  .note-banner :global(.note-shore) {
    opacity: .88;
    mask-image: linear-gradient(90deg, transparent max(110px, 24%), black max(165px, 67%));
    background: linear-gradient(#9bd7ea55, #fff0cf55);
  }
  :global([data-theme-mode="dark"]) .note-banner :global(.note-shore) { opacity: .58; }
  .note-banner.project-banner {
    padding: 16px 20px;
    background: var(--project-note-sky);
    font-size: 14px;
  }
  .note-banner.project-banner:hover { box-shadow: inset 0 0 0 1px var(--things-accent-border); }
  .note-shore.panorama {
    opacity: .85;
    mask-image: linear-gradient(90deg, transparent 22%, #0002 57%, black 78%);
  }
  .note-shore.panorama svg {
    width: var(--scene-width);
    height: min(100%, 124px);
    mask-image: linear-gradient(90deg, transparent, black 44%);
  }
  .note-shore.panorama .river {
    width: 100%;
    height: min(124px, 15cqw);
    mask-image: linear-gradient(90deg, transparent, black 50%, black 70%, transparent 83%);
  }
  .note-banner.project-banner :global(.panorama) {
    background: none;
    mask-image: linear-gradient(90deg, transparent 8%, black 67%);
  }
  @container (max-width: 520px) {
    .note-shore.panorama {
      mask-image: linear-gradient(0deg, black 0, black 44px, transparent 64px);
    }
    .note-shore.panorama svg { width: 78%; height: 60px; }
    .note-shore.panorama .river { height: min(78px, 25cqw); }
    .note-banner.project-banner { padding: 16px; }
    .note-banner.project-banner :global(.panorama) {
      mask-image: linear-gradient(90deg, transparent 24%, black 69%);
    }
  }
  :global([data-theme-mode="dark"]) .note-shore.panorama { opacity: .58; }
</style>
