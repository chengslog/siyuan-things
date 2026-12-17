import type { Plugin } from 'siyuan';
import type { Tag } from '@/types';
import { BaseStore } from './base.ts';
import { genUUID } from '../utils/id.ts';

export class TagStore extends BaseStore<Tag> {
  private beforeDelete?: (tagId: string) => Promise<unknown>;
  private atomicDelete?: (tagId: string) => Promise<void>;

  constructor(
    plugin: Plugin,
    beforeDelete?: (tagId: string) => Promise<unknown>,
    atomicDelete?: (tagId: string) => Promise<void>,
  ) {
    super(plugin, 'tags.json');
    this.beforeDelete = beforeDelete;
    this.atomicDelete = atomicDelete;
  }

  /** 仅在内存中提升子标签并移除当前标签（供多 Store 原子事务复用）。 */
  deleteTagAndPromoteChildrenLocally(id: string): void {
    for (const child of this.getChildTags(id)) {
      const live = this.items.get(child.id);
      if (live) live.parentId = undefined;
    }
    this.items.delete(id);
  }

  /** 标签删除是引用完整性操作：优先走多 Store 原子单事务，独立使用时同帧乐观清理任务引用、提升子标签并移除标签。 */
  override async delete(id: string): Promise<void> {
    if (this.atomicDelete) {
      await this.atomicDelete(id);
      return;
    }
    const cleanup = this.beforeDelete?.(id) ?? Promise.resolve();
    const children = this.getChildTags(id);
    const remove = children.length
      ? this.batch(() => {
          this.deleteTagAndPromoteChildrenLocally(id);
        }, children.map(child => ({ id: child.id, fields: ['parentId'] })))
      : super.delete(id);
    await Promise.all([cleanup, remove]);
  }

  /**
   * 创建标签
   */
  async createTag(partial: Partial<Tag> & { name: string }): Promise<Tag> {
    const tag: Tag = {
      id: genUUID(),
      name: partial.name,
      color: partial.color,
      parentId: partial.parentId,
      order: partial.order ?? this.getNextOrder(),
      collapsedGroups: partial.collapsedGroups,
    };
    await this.add(tag);
    return tag;
  }

  /**
   * 更新标签
   */
  async updateTag(id: string, changes: Partial<Tag>): Promise<Tag | undefined> {
    const tag = this.items.get(id);
    if (!tag) return undefined;

    const updated: Tag = {
      ...tag,
      ...changes,
      id: tag.id,
    };

    await this.update(updated);
    return updated;
  }

  /**
   * 获取子标签
   */
  getChildTags(parentId: string): Tag[] {
    return this.getAll().filter(t => t.parentId === parentId);
  }

  /**
   * 获取顶级标签
   */
  getRootTags(): Tag[] {
    return this.getAll().filter(t => !t.parentId);
  }

  /**
   * 搜索标签
   */
  search(query: string): Tag[] {
    const q = query.toLowerCase();
    return this.getAll().filter(t => t.name.toLowerCase().includes(q));
  }

  /**
   * 根据名称查找标签
   */
  getByName(name: string): Tag | undefined {
    return this.getAll().find(t => t.name === name);
  }

  private getNextOrder(): number {
    const tags = this.getAll();
    if (tags.length === 0) return 0;
    return Math.max(...tags.map(t => t.order)) + 1;
  }
}
