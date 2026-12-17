import type { Plugin } from 'siyuan';
import type { Task, TaskStatus, ProjectStatus } from '@/types';
import { BaseStore } from './base.ts';
import { genUUID } from '../utils/id.ts';
import { initialRepeatStartDate, nextRepeatTimestamp } from '../utils/recurrence.ts';
import { removeTagId } from '../utils/tagCleanup.ts';
import type { OrderPatch } from '../utils/taskOrder.ts';
import { isTaskVisibleForProjectStatus } from '../utils/taskVisibility.ts';
import { usesNativeStorage } from '../storage/bridge.ts';
import { copyState, type CollectionState } from './optimisticState.ts';

export class TaskStore extends BaseStore<Task> {
  private childrenByParent?: Map<string, Task[]>;
  private freshCreateGroups = new WeakSet<readonly Task[]>();
  private creatingGroups = new WeakMap<readonly Task[], Promise<Task>>();
  private creationRanks = new WeakMap<readonly Task[], { id: string; before: number | undefined; after: number }[]>();
  private archiveFileName: string;
  private archivedItems: Map<string, Task> = new Map();
  private trashFileName = 'tasks-trash.json';
  private trashBatches: Array<{ id: string; deletedAt: number; tasks: Task[] }> = [];
  private getProjectStatus?: (projectId: string) => ProjectStatus | undefined;

  constructor(plugin: Plugin, getProjectStatus?: (projectId: string) => ProjectStatus | undefined) {
    super(plugin, 'tasks.json');
    this.archiveFileName = 'tasks-archive.json';
    this.getProjectStatus = getProjectStatus;
  }

  /** 暂停或作废项目中的任务不参与全局时间视图。 */
  private isVisibleInStandardView(task: Task): boolean {
    if (!task.projectId || !this.getProjectStatus) return true;
    return isTaskVisibleForProjectStatus(task, this.getProjectStatus(task.projectId));
  }

  override async delete(id: string): Promise<void> {
    if (usesNativeStorage(this.plugin)) { await this.trashTasks([id]); return; }
    await super.delete(id);
  }

  /** 仅在内存中移除标签引用（供 removeTagFromAll 与多 Store 原子事务复用）。 */
  removeTagLocally(tagId: string): string[] {
    const changedIds = new Set<string>();
    const now = Date.now();

    for (const task of this.items.values()) {
      const tags = removeTagId(task.tags, tagId);
      if (!tags) continue;
      this.items.set(task.id, { ...task, tags, updated: now });
      changedIds.add(task.id);
    }

    for (const task of this.archivedItems.values()) {
      const tags = removeTagId(task.tags, tagId);
      if (!tags) continue;
      this.archivedItems.set(task.id, { ...task, tags, updated: now });
      changedIds.add(task.id);
    }

    // Native recovery snapshots are immutable history, not current task references.
    for (const batch of usesNativeStorage(this.plugin) ? [] : this.trashBatches) {
      batch.tasks = batch.tasks.map((task) => {
        const tags = removeTagId(task.tags, tagId);
        if (!tags) return task;
        changedIds.add(task.id);
        return { ...task, tags, updated: now };
      });
    }

    return [...changedIds];
  }

  /** 删除标签前批量清理当前、归档和回收记录中的任务引用。 */
  async removeTagFromAll(tagId: string): Promise<string[]> {
    const changedIds = this.removeTagLocally(tagId);
    if (changedIds.length > 0) await this.persistTaskCollections();
    if (changedIds.length > 0) this.emit({ type: 'update', ids: changedIds });
    return changedIds;
  }

  /** 仅在内存中清空当前、归档与回收任务（供多 Store 原子事务复用）。 */
  override clearLocally(): void {
    this.items.clear();
    this.archivedItems.clear();
    this.trashBatches = [];
  }

  /** 清空当前、归档及回收记录中的全部任务。 */
  async clear(): Promise<void> {
    this.clearLocally();
    await this.persistTaskCollections();
    this.emit({ type: 'change', ids: [] });
  }

  /**
   * 加载数据（包括归档）
   */
  protected override collectionFiles(): string[] { return [this.fileName, this.archiveFileName, this.trashFileName]; }

  protected override captureCollections(): CollectionState {
    // Local mutations have already updated items, before any optimistic listeners run.
    this.childrenByParent = undefined;
    return copyState({ [this.fileName]: [...this.items.values()], [this.archiveFileName]: [...this.archivedItems.values()], [this.trashFileName]: this.trashBatches });
  }

  protected override validateCollections(state: CollectionState): void {
    const items = this.readCollection(state[this.fileName], this.fileName);
    const archivedItems = this.readCollection(state[this.archiveFileName], this.archiveFileName);
    if ([...items.keys()].some(id => archivedItems.has(id))) throw new Error('当前任务和归档中存在重复 ID，未覆盖数据。');
    const trash = state[this.trashFileName];
    if (trash != null && !Array.isArray(trash)) throw new Error('Invalid Things trash');
    const batches = trash || [];
    for (const batch of batches) {
      if (!batch || typeof batch.id !== 'string' || !Array.isArray(batch.tasks) ||
        batch.tasks.some((task: Task) => !task || typeof task.id !== 'string' || !task.id.trim())) {
        throw new Error('Invalid Things trash batch');
      }
    }
    if (new Set(batches.map(batch => batch.id)).size !== batches.length) throw new Error('回收记录包含重复批次，未覆盖数据。');
  }

  protected override publishCollections(state: CollectionState): void {
    // Publish all three collections together, retaining later local edits over committed data.
    this.items = this.readCollection(state[this.fileName], this.fileName);
    this.childrenByParent = undefined;
    this.archivedItems = this.readCollection(state[this.archiveFileName], this.archiveFileName);
    this.trashBatches = state[this.trashFileName] as typeof this.trashBatches;
  }

  /** Move tasks (including checklist children) to a recoverable trash file. */
  async trashTasks(ids: string[]): Promise<number> {
    const selected = new Set(ids);
    for (const id of selected) {
      for (const child of this.getSubTasks(id)) selected.add(child.id);
    }
    const tasks = Array.from(selected).map((id) => this.items.get(id)).filter((task): task is Task => !!task);
    if (!tasks.length) return 0;
    const batch = { id: `trash-${genUUID()}`, deletedAt: Date.now(), tasks: copyState(tasks) };
    this.trashBatches.push(batch);
    for (const task of tasks) this.items.delete(task.id);
    this.childrenByParent = undefined;
    if (usesNativeStorage(this.plugin)) {
      await this.saveRemovalBatch(new Set(tasks.map(task => task.id)), this.trashFileName, batch);
    } else await this.persistTaskCollections();
    this.emit({ type: 'delete', ids: tasks.map((task) => task.id) });
    return tasks.filter((task) => !task.parentId).length;
  }

  /** Restore the most recently deleted AI/user batch. */
  async restoreLastTrashedBatch(): Promise<number> {
    const batch = this.trashBatches[this.trashBatches.length - 1];
    if (!batch) return 0;
    if (new Set(batch.tasks.map(task => task.id)).size !== batch.tasks.length ||
      batch.tasks.some(task => this.items.has(task.id) || this.archivedItems.has(task.id))) {
      throw new Error('恢复目标与现有任务 ID 冲突，未覆盖当前任务。');
    }
    this.trashBatches.pop();
    for (const task of batch.tasks) this.items.set(task.id, task);
    await this.persistTaskCollections();
    this.emit({ type: 'change', ids: batch.tasks.map((task) => task.id) });
    return batch.tasks.filter((task) => !task.parentId).length;
  }

  /**
   * 保存归档数据
   */
  private async persistTaskCollections(): Promise<void> {
    await this.save();
  }

  /**
   * 归档已完成的任务
   * @param daysOld 归档多少天前完成的任务
   */
  async archiveCompleted(daysOld: number = 30): Promise<number> {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysOld);
    const cutoffTime = cutoffDate.getTime();

    const toArchive: Task[] = [];

    for (const task of this.items.values()) {
      if (
        task.status === 'done' &&
        task.completedDate &&
        task.completedDate < cutoffTime
      ) {
        toArchive.push(task);
      }
    }

    if (toArchive.length === 0) return 0;

    // 移动到归档
    for (const task of toArchive) {
      this.archivedItems.set(task.id, task);
      this.items.delete(task.id);
    }

    // 保存
    await this.persistTaskCollections();

    console.log(`[Things] Archived ${toArchive.length} tasks`);
    return toArchive.length;
  }

  /**
   * 获取归档任务
   */
  getArchivedTasks(): Task[] {
    return Array.from(this.archivedItems.values());
  }

  /**
   * 恢复归档任务
   */
  async restoreTask(id: string): Promise<boolean> {
    const task = this.archivedItems.get(id);
    if (!task) return false;
    if (this.items.has(id)) throw new Error('恢复目标与当前任务 ID 冲突，未覆盖当前任务。');

    this.archivedItems.delete(id);
    this.items.set(id, task);

    await this.persistTaskCollections();

    return true;
  }

  /**
   * 获取存储统计
   */
  getStorageStats(): { active: number; archived: number; totalSize: string } {
    const active = this.items.size;
    const archived = this.archivedItems.size;

    // 估算大小
    const activeData = JSON.stringify(Array.from(this.items.values()));
    const archivedData = JSON.stringify(Array.from(this.archivedItems.values()));
    const totalBytes = activeData.length + archivedData.length;

    let totalSize: string;
    if (totalBytes < 1024) {
      totalSize = `${totalBytes} B`;
    } else if (totalBytes < 1024 * 1024) {
      totalSize = `${(totalBytes / 1024).toFixed(1)} KB`;
    } else {
      totalSize = `${(totalBytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    return { active, archived, totalSize };
  }

  /**
   * 创建新任务
   */
  async createTask(partial: Partial<Task> & { title: string }): Promise<Task> {
    const task = this.prepareTask(partial);
    await this.add(task);
    return task;
  }

  /** Allocate identities once so a failed group can be retried without creating duplicates. */
  prepareTaskGroup(partial: Partial<Task> & { title: string }, checklist: readonly { title: string; completed: boolean }[]): Task[] {
    const parent = this.prepareTask(partial);
    const children = checklist.filter(item => item.title.trim()).map((item, index) => this.prepareTask({
      title: item.title, parentId: parent.id, status: item.completed ? 'done' : 'todo', order: parent.order + index + 1,
    }));
    const group = [parent, ...children];
    this.freshCreateGroups.add(group);
    return group;
  }

  /** Save the parent, checklist and any insertion-related rank changes together. */
  createTaskGroup(group: readonly Task[], orderPatches: readonly OrderPatch[] = []): Promise<Task> {
    const pending = this.creatingGroups.get(group);
    if (pending) return pending;
    const firstSubmission = this.freshCreateGroups.delete(group);
    // Register before publishing an optimistic change: even synchronous listeners
    // submitting the same group must wait for the same database acknowledgement.
    let acknowledge!: (write: Promise<Task>) => void;
    const creating = new Promise<Task>(resolve => { acknowledge = resolve; })
      .finally(() => this.creatingGroups.delete(group));
    this.creatingGroups.set(group, creating);
    acknowledge(this.insertTaskGroup(group, firstSubmission, orderPatches));
    return creating;
  }

  private async insertTaskGroup(group: readonly Task[], firstSubmission: boolean, orderPatches: readonly OrderPatch[]): Promise<Task> {
    const parent = group[0];
    if (!parent || parent.parentId || new Set(group.map(task => task.id)).size !== group.length ||
        group.slice(1).some(task => task.parentId !== parent.id)) throw new Error('无效的任务创建记录。');
    // A retry may follow a lost response or partial save. Only newly allocated
    // IDs from this loaded store can use the current state on their first try.
    if (!firstSubmission || !this.collectionsLoaded) await this.load();
    const removed = new Set([
      ...this.archivedItems.keys(), ...this.trashBatches.flatMap(batch => batch.tasks.map(task => task.id)),
    ]);
    if (group.some(task => removed.has(task.id))) throw new Error('这次添加的任务已被移走或删除，请先检查任务列表。');
    const missing = group.filter(task => !this.items.has(task.id));
    if (missing.length) {
      await this.batch(() => {
        // If any group member was already saved, preserve subsequent user sorting on retry.
        if (orderPatches.length && missing.length === group.length) {
          this.applyCreationRanks(group, firstSubmission, orderPatches);
        }
        for (const task of missing) this.items.set(task.id, { ...task, tags: [...task.tags] });
      });
    }
    // A later optimistic delete may already hide a successfully committed parent.
    return this.items.get(parent.id) || parent;
  }

  private applyCreationRanks(group: readonly Task[], firstSubmission: boolean, patches: readonly OrderPatch[]): void {
    if (firstSubmission) {
      this.creationRanks.set(group, patches.map(({ id, changes }) => ({
        id, before: this.items.get(id)?.order, after: changes.order,
      })));
    }
    // The whole repair describes one gap. A peer move invalidates it even when no new rows were saved.
    const ranks = this.creationRanks.get(group);
    if (!ranks?.every(({ id, before }) => {
      const peer = this.items.get(id);
      return peer && Object.is(peer.order, before);
    })) return;
    const updated = Date.now();
    for (const { id, after } of ranks) {
      const peer = this.items.get(id)!;
      if (peer.order !== after) this.items.set(id, { ...peer, order: after, updated });
    }
  }

  private prepareTask(partial: Partial<Task> & { title: string }): Task {
    const now = Date.now();
    const task: Task = {
      id: genUUID(),
      title: partial.title,
      notes: partial.notes || '',
      status: partial.status || 'todo',
      completedDate: partial.status === 'done' ? (partial.completedDate || now) : partial.completedDate,
      priority: partial.priority || 'none',
      created: now,
      updated: now,
      startDate: initialRepeatStartDate(partial.repeatRule, partial.startDate, partial.deadline, now),
      deadline: partial.deadline,
      someday: partial.someday,
      repeatRule: partial.repeatRule,
      recurrenceSourceId: partial.recurrenceSourceId,
      projectId: partial.projectId,
      goalStageId: partial.goalStageId,
      areaId: partial.areaId,
      parentId: partial.parentId,
      headingId: partial.headingId,
      tags: [...(partial.tags || [])],
      order: partial.order ?? this.getNextOrder(),
      blockId: partial.blockId,
    };
    return task;
  }

  /**
   * 更新任务
   */
  async updateTask(id: string, changes: Partial<Task>): Promise<Task | undefined> {
    const task = this.items.get(id);
    if (!task) return undefined;
    const native = usesNativeStorage(this.plugin);
    if ('projectId' in changes && changes.projectId !== task.projectId)
      changes = { ...changes, goalStageId: undefined };

    const updated = {
      ...task,
      ...changes,
      id: task.id, // 保持 ID 不变
      created: task.created, // 保持创建时间不变
      updated: Date.now(),
    };

    // 首次为无日期任务启用重复时，以今天作为第一次；已有日期保持不变。
    if (changes.repeatRule && !task.repeatRule && !updated.startDate && !updated.deadline) {
      updated.startDate = initialRepeatStartDate(changes.repeatRule, undefined, undefined, updated.updated);
    }

    // 如果标记完成，设置完成时间
    if (!native && changes.status === 'done' && task.status !== 'done') {
      updated.completedDate = Date.now();
    }

    const confirmed = await this.update(updated, Object.keys(changes));

    // The native coordinator commits completion, recurrence and its recovery journal together.
    if (native) return confirmed;

    if (changes.status === 'done' && task.status !== 'done' && updated.repeatRule && !updated.recurrenceGeneratedAt && !updated.parentId) {
      const next = await this.createRecurringOccurrence(updated);
      updated.recurrenceGeneratedAt = Date.now();
      await this.update(updated);
      this.emit({ type: 'recurrence', ids: [updated.id, next.id] });
    }
    return updated;
  }

  /** 仅在内存中批量修改任务字段（供 updateTasksBatch 与多 Store 原子事务复用）。 */
  applyTaskChangesLocally(patches: Array<{ id: string; changes: Partial<Task> }>): void {
    const now = Date.now();
    for (const { id, changes } of patches) {
      const task = this.items.get(id);
      if (!task) continue;
      let changed = false;
      const next: Task = { ...task };
      for (const key of Object.keys(changes) as Array<keyof Task>) {
        const value = changes[key];
        if (task[key] !== value) {
          (next as unknown as Record<string, unknown>)[key] = value;
          changed = true;
        }
      }
      if (!changed) continue;
      if (next.projectId !== task.projectId) delete next.goalStageId;
      next.updated = now;
      this.items.set(id, next);
    }
  }

  /**
   * 批量更新任务：内存统一修改后单次落盘、单次通知。
   * 逐条 updateTask 每次都会全量落盘并触发一次列表重排（拖动排序后列表连环抖动数秒），
   * 重排、跨组移动等批量操作必须走这里。值未变化的任务自动跳过。
   */
  async updateTasksBatch(patches: Array<{ id: string; changes: Partial<Task> }>): Promise<void> {
    if (patches.length === 0) return;
    patches = patches.map(({id,changes}) => ({id,changes:
      'projectId' in changes && changes.projectId !== this.get(id)?.projectId
        ? {...changes,goalStageId:undefined} : changes}));
    await this.batch(() => {
      this.applyTaskChangesLocally(patches);
    }, patches.map(({ id, changes }) => ({ id, fields: Object.keys(changes) })));
  }

  private async createRecurringOccurrence(source: Task): Promise<Task> {
    const base = source.startDate || source.deadline || source.completedDate || Date.now();
    const next = await this.createTask({
      title: source.title,
      notes: source.notes,
      priority: source.priority,
      startDate: source.startDate ? nextRepeatTimestamp(source.startDate, source.repeatRule!) : (!source.deadline ? nextRepeatTimestamp(base, source.repeatRule!) : undefined),
      deadline: source.deadline ? nextRepeatTimestamp(source.deadline, source.repeatRule!) : undefined,
      someday: false,
      repeatRule: source.repeatRule,
      recurrenceSourceId: source.id,
      projectId: source.projectId,
      areaId: source.areaId,
      headingId: source.headingId,
      tags: [...(source.tags || [])],
    });
    for (const child of this.getSubTasks(source.id)) {
      await this.createTask({
        title: child.title,
        notes: child.notes,
        priority: child.priority,
        parentId: next.id,
        tags: [...(child.tags || [])],
        status: 'todo',
      });
    }
    return next;
  }

  /**
   * 切换任务完成状态
   */
  async toggleTask(id: string): Promise<Task | undefined> {
    const task = this.items.get(id);
    if (!task) return undefined;

    const newStatus: TaskStatus = task.status === 'done' ? 'todo' : 'done';
    return this.updateTask(id, { status: newStatus });
  }

  /**
   * 获取子任务（按 order 排序）
   */
  getSubTasks(parentId: string): Task[] {
    if (!this.childrenByParent) {
      const groups = new Map<string, Task[]>();
      for (const task of this.items.values()) {
        const parent = task.parentId;
        if (parent == null) continue;
        const siblings = groups.get(parent);
        if (siblings) siblings.push(task);
        else groups.set(parent, [task]);
      }
      for (const siblings of groups.values()) siblings.sort((a, b) => a.order - b.order);
      this.childrenByParent = groups;
    }
    return this.childrenByParent.get(parentId)?.slice() ?? [];
  }

  /**
   * 获取收件箱任务
   * 没有设置日期、项目、区域的任务
   */
  getInboxTasks(): Task[] {
    return this.getAll().filter(t =>
      t.status === 'todo' &&
      !t.startDate &&
      !t.someday &&
      !t.parentId &&
      !t.projectId &&
      !t.areaId
    );
  }

  /**
   * 获取今天的任务
   * 满足以下任一条件：
   * 1. 开始日期 <= 今天
   * 2. 截止日期 = 今天（即使没有开始日期）
   * 且非 someday
   */
  getTodayTasks(): Task[] {
    const now = new Date();
    const todayStart = new Date(now);
    todayStart.setHours(0, 0, 0, 0);
    const todayStartTs = todayStart.getTime();

    const todayEnd = new Date(now);
    todayEnd.setHours(23, 59, 59, 999);
    const todayEndTs = todayEnd.getTime();

    return this.getAll().filter(t =>
      t.status === 'todo' &&
      !t.parentId &&
      !t.someday &&
      this.isVisibleInStandardView(t) &&
      (
        // 条件1：开始日期 <= 今天
        (t.startDate && t.startDate <= todayEndTs) ||
        // 条件2：截止日期 = 今天（即使没有开始日期）
        (t.deadline && t.deadline >= todayStartTs && t.deadline <= todayEndTs)
      )
    );
  }

  /**
   * 获取即将到来的任务
   * 开始日期 > 今天，或者截止日期 > 今天（且无开始日期）
   */
  getUpcomingTasks(): Task[] {
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);
    const todayEndTs = todayEnd.getTime();

    return this.getAll().filter(t =>
      t.status === 'todo' &&
      !t.parentId &&
      !t.someday &&
      this.isVisibleInStandardView(t) && (
        (t.startDate && t.startDate > todayEndTs) ||
        (t.deadline && t.deadline > todayEndTs && !t.startDate)
      )
    );
  }

  /**
   * 获取"随时"任务
   * 没有日期但有项目、区域或标签的任务（可操作但没有时间限制）
   */
  /**
   * 获取"随时"任务（对齐 Things 3 逻辑）
   * 所有现在能做的活跃任务，包括：
   * 1. 无日期任务（无 startDate 且无 deadline）
   * 2. 只有截止日期的任务（活跃状态，可立即处理）
   * 3. 日期是今天的任务（今天也能随时做）
   * 排除：某天、即将到来（未来日期）、子任务
   */
  getAnytimeTasks(): Task[] {
    const now = new Date();
    const todayEnd = new Date(now);
    todayEnd.setHours(23, 59, 59, 999);
    const todayEndTs = todayEnd.getTime();

    return this.getAll().filter(t =>
      t.status === 'todo' &&
      !t.someday &&
      !t.parentId &&
      this.isVisibleInStandardView(t) &&
      (
        // 条件1：无日期任务
        (!t.startDate && !t.deadline) ||
        // 条件2：只有截止日期（活跃状态，可立即处理）
        (t.deadline && !t.startDate) ||
        // 条件3：日期是今天（今天任务也出现在随时）
        (t.startDate && t.startDate <= todayEndTs)
      )
    );
  }

  /**
   * 获取"某天"任务
   * 标记为someday的任务
   */
  getSomedayTasks(): Task[] {
    return this.getAll().filter(t =>
      t.status === 'todo' &&
      !t.parentId &&
      this.isVisibleInStandardView(t) &&
      t.someday === true
    );
  }

  /**
   * 获取项目的任务
   */
  getProjectTasks(projectId: string): Task[] {
    return this.getAll().filter(t =>
      t.projectId === projectId &&
      !t.parentId
    );
  }

  /**
   * 获取区域的任务（包括区域内项目的任务）
   */
  getAreaTasks(areaId: string): Task[] {
    return this.getAll().filter(t =>
      t.status === 'todo' &&
      !t.parentId &&
      (t.areaId === areaId || t.projectId) // 需要结合 project 的 areaId
    );
  }

  /**
   * 获取标签的任务
   */
  getTagTasks(tagId: string): Task[] {
    return this.getAll().filter(t =>
      t.status === 'todo' &&
      !t.parentId &&
      t.tags.includes(tagId)
    );
  }

  /**
   * 搜索任务
   */
  search(query: string): Task[] {
    const q = query.toLowerCase();
    return this.getAll().filter(t =>
      !t.parentId && (
        t.title.toLowerCase().includes(q) ||
        t.notes.toLowerCase().includes(q)
      )
    );
  }

  /**
   * 获取已完成任务（日志簿）
   */
  getCompletedTasks(): Task[] {
    return this.getAll()
      .filter(t => t.status === 'done' && !t.parentId)
      .sort((a, b) => (b.completedDate || 0) - (a.completedDate || 0));
  }

  /**
   * 获取已取消任务
   */
  getCanceledTasks(): Task[] {
    return this.getAll().filter(t => t.status === 'canceled');
  }

  /**
   * 获取下一个排序值
   */
  private getNextOrder(): number {
    const tasks = this.getAll();
    if (tasks.length === 0) return 0;
    return Math.max(...tasks.map(t => t.order)) + 1;
  }

  /**
   * 按标签筛选
   */
  filterByTags(tasks: Task[], tagIds: string[]): Task[] {
    if (tagIds.length === 0) return tasks;
    return tasks.filter(t => tagIds.some(tagId => t.tags.includes(tagId)));
  }

  /**
   * 按优先级筛选
   */
  filterByPriority(tasks: Task[], priorities: string[]): Task[] {
    if (priorities.length === 0) return tasks;
    return tasks.filter(t => priorities.includes(t.priority));
  }
}
