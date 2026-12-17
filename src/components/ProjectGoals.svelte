<script lang="ts">
  import type { Project } from "@/types";
  import type { StoreManager } from "@/stores";
  import { projectBody } from "@/utils/projectGoals";
  import NoteBanner from "./NoteBanner.svelte";
  import EntityNotes from "./EntityNotes.svelte";

  export let project: Project;
  export let store: StoreManager;
</script>

<div class="goals">
  <section class="hero project-banner">
    <NoteBanner quiet projectBanner />
    <div class="content">
      <EntityNotes embedded entityId={project.id} notes={projectBody(project)}
        placeholder="＋ 添加项目备注"
        onSave={async notes => { await store.projects.updateProject(project.id, { notes }); }} />
    </div>
  </section>
</div>

<style lang="scss">
  .goals {
    container-type: inline-size;
    font-size: 14px;
    line-height: 1.55;
    color: var(--b3-theme-on-background);
    padding: 10px 0;
    overflow-wrap: anywhere;
  }
  .hero {
    padding: 17px 20px;
    background: linear-gradient(110deg,
      color-mix(in srgb, #80d4c8 13%, var(--b3-theme-background)) 10%,
      color-mix(in srgb, #8ed3e7 36%, var(--b3-theme-background)) 88%);
  }
  .content { width: 68%; }
  @container (max-width: 520px) {
    .hero { padding: 14px 16px 48px; }
    .content { width: 100%; }
  }
</style>
