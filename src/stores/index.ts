import type { Plugin } from "siyuan";
import { fetchSyncPost } from "siyuan";
import { StorageCoordinator } from '../storage/coordinator.ts';
import { SiYuanAVClient } from '../storage/avClient.ts';
import { createKernelRequest } from '../storage/kernelRequest.ts';
import { inspectLegacyIDB } from './idb';
import { BaseStore } from './base.ts';
import { TaskStore } from "./taskStore";
import { ProjectStore } from "./projectStore";
import { AreaStore } from "./areaStore";
import { TagStore } from "./tagStore";
import { deleteAreaCascade, deleteHeadingCascade, deleteProjectCascade, deleteTagCascade } from './cascades.ts';
import { chooseStorageLocation } from '../storage/selectionView';

export class StoreManager {
  readonly tasks: TaskStore;
  readonly projects: ProjectStore;
  readonly areas: AreaStore;
  readonly tags: TagStore;

  readonly storage: StorageCoordinator;
  private dataPlugin: Plugin;
  private loading?: Promise<void>;
  get hasPendingWrites(): boolean {
    return this.tasks.hasPendingWrites || this.projects.hasPendingWrites || this.areas.hasPendingWrites || this.tags.hasPendingWrites;
  }

  constructor(plugin: Plugin) {
    const client = new SiYuanAVClient(createKernelRequest(fetchSyncPost));
    this.storage = new StorageCoordinator(plugin, client, { inspectLegacyCache: inspectLegacyIDB, choose: chooseStorageLocation });
    this.dataPlugin = this.storage.facade as Plugin;
    this.projects = new ProjectStore(this.dataPlugin);
    this.tasks = new TaskStore(this.dataPlugin, (projectId) => this.projects.get(projectId)?.status);
    this.areas = new AreaStore(this.dataPlugin);
    this.tags = new TagStore(
      this.dataPlugin,
      (tagId) => this.tasks.removeTagFromAll(tagId),
      (tagId) => this.deleteTagCascade(tagId),
    );
  }

  /** 原子删除项目并解绑任务（单次多集合事务） */
  async deleteProjectCascade(projectId: string): Promise<void> {
    await deleteProjectCascade({ plugin: this.dataPlugin, tasks: this.tasks, projects: this.projects }, projectId);
  }

  /** 原子删除区域并解绑项目与直属任务（单次多集合事务） */
  async deleteAreaCascade(areaId: string): Promise<void> {
    await deleteAreaCascade({ plugin: this.dataPlugin, tasks: this.tasks, projects: this.projects, areas: this.areas }, areaId);
  }

  /** 原子删除标签、提升子标签并清理任务引用（单次多集合事务） */
  async deleteTagCascade(tagId: string): Promise<void> {
    await deleteTagCascade({ plugin: this.dataPlugin, tasks: this.tasks, tags: this.tags }, tagId);
  }

  /** 原子删除项目标题分组并移出其下任务（单次多集合事务） */
  async deleteHeadingCascade(projectId: string, headingId: string): Promise<void> {
    await deleteHeadingCascade({ plugin: this.dataPlugin, tasks: this.tasks, projects: this.projects }, projectId, headingId);
  }

  /**
   * 加载所有数据
   */
  async loadAll(): Promise<void> {
    if (!this.loading) this.loading = (async () => {
      await this.storage.refresh();
      await this.projects.load();
      await this.areas.load();
      await this.tags.load();
      await this.tasks.load();
    })().finally(() => { this.loading = undefined; });
    return this.loading;
  }

  /** 清空所有 Things 业务数据，并移除旧 IndexedDB 中可能残留的副本。 */
  async clearAll(): Promise<void> {
    await BaseStore.runTransaction(this.dataPlugin, [
      { store: this.tasks, mutate: () => this.tasks.clearLocally() },
      { store: this.projects, mutate: () => this.projects.clearLocally() },
      { store: this.areas, mutate: () => this.areas.clearLocally() },
      { store: this.tags, mutate: () => this.tags.clearLocally() },
    ]);
    await this.loadAll();
    // IndexedDB 仅是旧版迁移残留；不可用时不应让主文件清空被误报为失败。
    try {
      const { IDB_STORES, idbClear } = await import('./idb');
      await Promise.all(IDB_STORES.map((name) => idbClear(name)));
    } catch (error) {
      console.warn('[Things] Failed to clear legacy IndexedDB data:', error);
    }
  }
}

export { TaskStore } from "./taskStore";
export { ProjectStore } from "./projectStore";
export { AreaStore } from "./areaStore";
export { TagStore } from "./tagStore";
