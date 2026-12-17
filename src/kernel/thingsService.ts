/**
 * Domain service for external AI agents (MCP, HTTP API, SiYuan Agent Capability).
 * Policy: read + create + update + complete (NO delete operations).
 */

import type { Area, Priority, Project, ProjectStatus, RepeatRule, Tag, Task, TaskStatus } from '../types.ts';
import { genUUID } from '../utils/id.ts';
import { initialRepeatStartDate, nextRepeatTimestamp } from '../utils/recurrence.ts';
import { isTaskVisibleForProjectStatus } from '../utils/taskVisibility.ts';
import { deterministicOccurrenceId } from './crypto.ts';
import { endOfLocalDay, formatDateForAgent, formatLocalDate, localTimezoneOffset, parseAgentDateInput, startOfLocalDay } from './dateParse.ts';
import { KernelApiError, type KernelThingsStorage, type LoadedWorkspace, type TaskPatchUpdate } from './storageAdapter.ts';

export type AgentViewFilter = 'inbox' | 'today' | 'upcoming' | 'anytime' | 'someday' | 'logbook' | 'all';

export interface MutationNotice {
  action: string;
  entities: Array<'tasks' | 'projects' | 'tags'>;
  ids: string[];
  timestamp: number;
}

export interface AgentTaskView {
  id: string;
  title: string;
  notes: string;
  status: TaskStatus;
  priority: Priority;
  startDate?: number;
  startDateText?: string;
  deadline?: number;
  deadlineText?: string;
  someday?: boolean;
  repeatRule?: RepeatRule;
  completedDate?: number;
  completedDateText?: string;
  projectId?: string;
  projectName?: string;
  areaId?: string;
  areaName?: string;
  headingId?: string;
  headingTitle?: string;
  parentId?: string;
  tags: Array<{ id: string; name: string }>;
  checklist?: Array<{ id: string; title: string; status: TaskStatus; order: number }>;
  blockId?: string;
  order: number;
  created: number;
  updated: number;
  archived?: boolean;
}

const VALID_PRIORITIES = new Set<Priority>(['none', 'low', 'medium', 'high']);
const VALID_STATUSES = new Set<TaskStatus>(['todo', 'done', 'canceled']);
const VALID_REPEAT_RULES = new Set<RepeatRule>(['daily', 'weekdays', 'weekly', 'monthly', 'yearly']);
const VALID_PROJECT_STATUSES = new Set<ProjectStatus>(['active', 'onhold', 'completed', 'canceled']);
const VALID_VIEWS = new Set<AgentViewFilter>(['inbox', 'today', 'upcoming', 'anytime', 'someday', 'logbook', 'all']);

function normalizeText(value: string): string {
  return value.trim().toLowerCase();
}

function nextOrderOf(items: ReadonlyArray<{ order?: number }>): number {
  let max = -1;
  for (const item of items) {
    if (typeof item.order === 'number' && Number.isFinite(item.order) && item.order > max) {
      max = item.order;
    }
  }
  return max + 1;
}

function resolveByIdOrName<T extends { id: string }>(
  items: T[],
  getName: (item: T) => string,
  query: string,
  label: string,
): T {
  const trimmed = query.trim();
  const byId = items.find(item => item.id === trimmed);
  if (byId) return byId;
  const exact = items.filter(item => getName(item).trim() === trimmed);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new KernelApiError(400, `存在多个同名${label}「${trimmed}」，请改用 ID 指定：${exact.map(i => i.id).join(', ')}`);
  }
  const lower = normalizeText(trimmed);
  const ci = items.filter(item => normalizeText(getName(item)) === lower);
  if (ci.length === 1) return ci[0];
  if (ci.length > 1) {
    throw new KernelApiError(400, `存在多个匹配的${label}「${trimmed}」，请改用 ID 指定：${ci.map(i => `${getName(i)}(${i.id})`).join(', ')}`);
  }
  const available = items.slice(0, 20).map(i => getName(i)).join('、');
  throw new KernelApiError(404, `未找到${label}「${trimmed}」${available ? `；当前可用${label}：${available}` : ''}`);
}

export class ThingsAgentService {
  private readonly storage: KernelThingsStorage;
  private readonly now: () => number;
  private readonly onMutated?: (notice: MutationNotice) => void | Promise<void>;

  constructor(
    storage: KernelThingsStorage,
    options?: { now?: () => number; onMutated?: (notice: MutationNotice) => void | Promise<void> },
  ) {
    this.storage = storage;
    this.now = options?.now || (() => Date.now());
    this.onMutated = options?.onMutated;
  }

  private async notify(action: string, entities: Array<'tasks' | 'projects' | 'tags'>, ids: string[]): Promise<void> {
    if (!this.onMutated) return;
    try {
      await this.onMutated({ action, entities, ids, timestamp: this.now() });
    } catch {
      // Broadcast errors must never fail an already committed write.
    }
  }

  private isVisibleInStandardView(task: Task, projectMap: Map<string, Project>): boolean {
    if (!task.projectId) return true;
    return isTaskVisibleForProjectStatus(task, projectMap.get(task.projectId)?.status);
  }

  private matchesView(task: Task, view: AgentViewFilter, todayStartTs: number, todayEndTs: number, projectMap: Map<string, Project>): boolean {
    if (view === 'all') return !task.parentId;
    if (view === 'logbook') return !task.parentId && (task.status === 'done' || task.status === 'canceled');
    if (task.status !== 'todo' || task.parentId) return false;
    if (view === 'inbox') {
      // Align with TaskStore.getInboxTasks: no startDate, no someday, no project, no area.
      return !task.startDate && !task.someday && !task.projectId && !task.areaId;
    }
    if (!this.isVisibleInStandardView(task, projectMap)) return false;
    if (view === 'today') {
      // Align with TaskStore.getTodayTasks: startDate <= todayEnd OR deadline within today [todayStart, todayEnd].
      return !task.someday && (
        (task.startDate !== undefined && task.startDate <= todayEndTs) ||
        (task.deadline !== undefined && task.deadline >= todayStartTs && task.deadline <= todayEndTs)
      );
    }
    if (view === 'upcoming') {
      return !task.someday && (
        (task.startDate !== undefined && task.startDate > todayEndTs) ||
        (task.deadline !== undefined && task.deadline > todayEndTs && !task.startDate)
      );
    }
    if (view === 'anytime') {
      return !task.someday && (
        (!task.startDate && !task.deadline) ||
        (task.deadline !== undefined && !task.startDate) ||
        (task.startDate !== undefined && task.startDate <= todayEndTs)
      );
    }
    if (view === 'someday') {
      return task.someday === true;
    }
    return false;
  }

  /**
   * Deterministic next-occurrence generator mirroring nativeTransitions.ts:planTaskTransitions
   * so completing a recurring task works identically in both DB and legacy modes without duplicates.
   */
  private buildRecurringOccurrence(ws: LoadedWorkspace, completed: Task, nowTs: number): Task[] {
    if (!completed.repeatRule || completed.parentId) return [];
    const allTasks = [...ws.tasks, ...ws.archived];
    const existingNext = allTasks.find(candidate => candidate.recurrenceSourceId === completed.id);
    if (completed.recurrenceGeneratedAt !== undefined || existingNext) return [];

    const docId = ws.binding?.docId || 'legacy';
    const nextId = ws.binding?.docId ? deterministicOccurrenceId(docId, completed.id) : genUUID();
    if (allTasks.some(t => t.id === nextId)) return [];

    const nextOrder = nextOrderOf(ws.tasks.filter(t => !t.parentId));
    const next: Task = JSON.parse(JSON.stringify(completed));
    next.id = nextId;
    next.status = 'todo';
    next.created = nowTs;
    next.updated = nowTs;
    next.someday = false;
    next.recurrenceSourceId = completed.id;
    next.order = nextOrder;
    delete next.completedDate;
    delete next.recurrenceGeneratedAt;
    delete next.parentId;
    delete next.blockId;

    if (completed.startDate !== undefined) next.startDate = nextRepeatTimestamp(completed.startDate, completed.repeatRule);
    if (completed.deadline !== undefined) next.deadline = nextRepeatTimestamp(completed.deadline, completed.repeatRule);
    if (completed.startDate === undefined && completed.deadline === undefined) {
      next.startDate = nextRepeatTimestamp(completed.completedDate ?? nowTs, completed.repeatRule);
    }

    const created: Task[] = [next];
    const childIdMap = new Map<string, string>([[completed.id, nextId]]);
    const queue = [completed.id];
    for (let qi = 0; qi < queue.length; qi++) {
      const parent = queue[qi];
      for (const child of allTasks.filter(c => c.parentId === parent)) {
        if (childIdMap.has(child.id)) continue;
        const cid = ws.binding?.docId ? deterministicOccurrenceId(docId, completed.id, child.id) : genUUID();
        if (allTasks.some(t => t.id === cid)) continue;
        const copyChild: Task = JSON.parse(JSON.stringify(child));
        copyChild.id = cid;
        copyChild.parentId = childIdMap.get(parent);
        copyChild.status = 'todo';
        copyChild.created = nowTs;
        copyChild.updated = nowTs;
        copyChild.recurrenceSourceId = child.id;
        delete copyChild.completedDate;
        delete copyChild.recurrenceGeneratedAt;
        delete copyChild.blockId;
        delete copyChild.startDate;
        delete copyChild.deadline;
        delete copyChild.someday;
        delete copyChild.repeatRule;
        delete copyChild.projectId;
        delete copyChild.areaId;
        delete copyChild.headingId;
        created.push(copyChild);
        childIdMap.set(child.id, cid);
        queue.push(child.id);
      }
    }
    return created;
  }

  private formatTask(
    task: Task,
    _ws: LoadedWorkspace,
    maps: {
      projects: Map<string, Project>;
      areas: Map<string, Area>;
      tags: Map<string, Tag>;
      children: Map<string, Task[]>;
    },
    includeSubtasks: boolean,
    archived = false,
  ): AgentTaskView {
    const project = task.projectId ? maps.projects.get(task.projectId) : undefined;
    const areaId = task.areaId || project?.areaId;
    const area = areaId ? maps.areas.get(areaId) : undefined;
    const heading = project && task.headingId ? (project.headings || []).find(h => h.id === task.headingId) : undefined;
    const resolvedTags = (task.tags || []).map(id => ({
      id,
      name: maps.tags.get(id)?.name || id,
    }));
    const subtasks = includeSubtasks
      ? (maps.children.get(task.id) || [])
          .slice()
          .sort((a, b) => a.order - b.order)
          .map(child => ({ id: child.id, title: child.title, status: child.status, order: child.order }))
      : undefined;

    return {
      id: task.id,
      title: task.title,
      notes: task.notes || '',
      status: task.status,
      priority: task.priority,
      ...(task.startDate !== undefined ? { startDate: task.startDate, startDateText: formatDateForAgent(task.startDate) } : {}),
      ...(task.deadline !== undefined ? { deadline: task.deadline, deadlineText: formatDateForAgent(task.deadline) } : {}),
      ...(task.someday ? { someday: true } : {}),
      ...(task.repeatRule ? { repeatRule: task.repeatRule } : {}),
      ...(task.completedDate !== undefined ? { completedDate: task.completedDate, completedDateText: formatDateForAgent(task.completedDate) } : {}),
      ...(task.projectId ? { projectId: task.projectId, projectName: project?.name } : {}),
      ...(task.areaId ? { areaId: task.areaId, areaName: maps.areas.get(task.areaId)?.name } : (area ? { areaName: area.name } : {})),
      ...(task.headingId ? { headingId: task.headingId, headingTitle: heading?.title } : {}),
      ...(task.parentId ? { parentId: task.parentId } : {}),
      tags: resolvedTags,
      ...(subtasks && subtasks.length ? { checklist: subtasks } : {}),
      ...(task.blockId ? { blockId: task.blockId } : {}),
      order: task.order,
      created: task.created,
      updated: task.updated,
      ...(archived ? { archived: true } : {}),
    };
  }

  private buildMaps(ws: LoadedWorkspace) {
    const projects = new Map(ws.projects.map(p => [p.id, p]));
    const areas = new Map(ws.areas.map(a => [a.id, a]));
    const tags = new Map(ws.tags.map(t => [t.id, t]));
    const children = new Map<string, Task[]>();
    for (const task of [...ws.tasks, ...ws.archived]) {
      if (!task.parentId) continue;
      const list = children.get(task.parentId) || [];
      list.push(task);
      children.set(task.parentId, list);
    }
    return { projects, areas, tags, children };
  }

  async getStatus(): Promise<Record<string, any>> {
    const ws = await this.storage.load();
    return {
      mode: ws.mode,
      schemaVersion: ws.schemaVersion,
      counts: {
        tasks: ws.tasks.length,
        archived: ws.archived.length,
        projects: ws.projects.length,
        areas: ws.areas.length,
        tags: ws.tags.length,
      },
    };
  }

  async getContext(): Promise<Record<string, any>> {
    const ws = await this.storage.load();
    const nowTs = this.now();
    const todayStartTs = startOfLocalDay(nowTs);
    const todayEndTs = endOfLocalDay(nowTs);
    const maps = this.buildMaps(ws);

    const counts = {
      inbox: 0,
      today: 0,
      upcoming: 0,
      anytime: 0,
      someday: 0,
      completed: 0,
      totalActive: ws.tasks.filter(t => !t.parentId).length,
    };
    for (const task of ws.tasks) {
      if (task.parentId) continue;
      if (this.matchesView(task, 'inbox', todayStartTs, todayEndTs, maps.projects)) counts.inbox++;
      if (this.matchesView(task, 'today', todayStartTs, todayEndTs, maps.projects)) counts.today++;
      if (this.matchesView(task, 'upcoming', todayStartTs, todayEndTs, maps.projects)) counts.upcoming++;
      if (this.matchesView(task, 'anytime', todayStartTs, todayEndTs, maps.projects)) counts.anytime++;
      if (this.matchesView(task, 'someday', todayStartTs, todayEndTs, maps.projects)) counts.someday++;
      if (task.status === 'done' || task.status === 'canceled') counts.completed++;
    }
    counts.completed += ws.archived.filter(t => !t.parentId).length;

    const areas = ws.areas
      .slice()
      .sort((a, b) => a.order - b.order)
      .map(area => ({ id: area.id, name: area.name, order: area.order }));

    const projects = ws.projects
      .slice()
      .sort((a, b) => a.order - b.order)
      .map(project => ({
        id: project.id,
        name: project.name,
        status: project.status,
        ...(project.areaId ? { areaId: project.areaId, areaName: maps.areas.get(project.areaId)?.name } : {}),
        ...(project.deadline !== undefined ? { deadline: project.deadline, deadlineText: formatDateForAgent(project.deadline) } : {}),
        headings: (project.headings || [])
          .slice()
          .sort((a, b) => a.order - b.order)
          .map(h => ({ id: h.id, title: h.title, order: h.order })),
        order: project.order,
      }));

    const tags = ws.tags
      .slice()
      .sort((a, b) => a.order - b.order)
      .map(tag => ({
        id: tag.id,
        name: tag.name,
        ...(tag.parentId ? { parentId: tag.parentId, parentName: maps.tags.get(tag.parentId)?.name } : {}),
        ...(tag.color ? { color: tag.color } : {}),
        order: tag.order,
      }));

    return {
      mode: ws.mode,
      today: formatLocalDate(nowTs),
      timezone: localTimezoneOffset(nowTs),
      counts,
      areas,
      projects,
      tags,
    };
  }

  async listTasks(input: Record<string, any> = {}): Promise<Record<string, any>> {
    const ws = await this.storage.load();
    const nowTs = this.now();
    const todayStartTs = startOfLocalDay(nowTs);
    const todayEndTs = endOfLocalDay(nowTs);
    const maps = this.buildMaps(ws);

    const view: AgentViewFilter = input.view ? String(input.view).trim().toLowerCase() as AgentViewFilter : 'all';
    if (!VALID_VIEWS.has(view)) {
      throw new KernelApiError(400, `无效的视图名称：${input.view}，可选值：inbox, today, upcoming, anytime, someday, logbook, all`);
    }

    let statusFilter: 'todo' | 'done' | 'canceled' | 'all';
    if (input.status !== undefined && input.status !== '') {
      const rawStatus = String(input.status).trim().toLowerCase();
      if (rawStatus !== 'all' && !VALID_STATUSES.has(rawStatus as TaskStatus)) {
        throw new KernelApiError(400, `无效的状态过滤：${input.status}，可选值：todo, done, canceled, all`);
      }
      statusFilter = rawStatus as any;
    } else {
      statusFilter = view === 'logbook' ? 'all' : 'todo';
    }

    let projectIdFilter: string | undefined;
    if (input.project || input.projectId) {
      projectIdFilter = resolveByIdOrName(ws.projects, p => p.name, String(input.projectId || input.project), '项目').id;
    }
    let areaIdFilter: string | undefined;
    if (input.area || input.areaId) {
      areaIdFilter = resolveByIdOrName(ws.areas, a => a.name, String(input.areaId || input.area), '区域').id;
    }
    let tagIdFilter: string | undefined;
    if (input.tag || input.tagId) {
      tagIdFilter = resolveByIdOrName(ws.tags, t => t.name, String(input.tagId || input.tag), '标签').id;
    }
    let priorityFilter: Priority | undefined;
    if (input.priority) {
      const p = String(input.priority).trim().toLowerCase() as Priority;
      if (!VALID_PRIORITIES.has(p)) throw new Error(`无效的优先级：${input.priority}`);
      priorityFilter = p;
    }

    const query = typeof input.query === 'string' && input.query.trim() ? input.query.trim().toLowerCase() : '';
    const includeSubtasks = input.includeSubtasks !== false;
    const includeArchived = input.includeArchived === true || view === 'logbook';
    const rawLimit = typeof input.limit === 'number' ? input.limit : Number(input.limit || 50);
    const limit = Math.max(1, Math.min(200, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 50));

    const areaProjectIds = areaIdFilter
      ? new Set(ws.projects.filter(p => p.areaId === areaIdFilter).map(p => p.id))
      : undefined;

    const pool: Array<{ task: Task; archived: boolean }> = [
      ...ws.tasks.map(task => ({ task, archived: false })),
      ...(includeArchived ? ws.archived.map(task => ({ task, archived: true })) : []),
    ];

    const matched: Array<{ task: Task; archived: boolean }> = [];
    for (const entry of pool) {
      const t = entry.task;
      if (t.parentId) continue;
      if (!this.matchesView(t, view, todayStartTs, todayEndTs, maps.projects)) continue;
      if (statusFilter !== 'all' && t.status !== statusFilter) continue;
      if (projectIdFilter && t.projectId !== projectIdFilter) continue;
      if (areaIdFilter && t.areaId !== areaIdFilter && !(t.projectId && areaProjectIds!.has(t.projectId))) continue;
      if (tagIdFilter && !(t.tags || []).includes(tagIdFilter)) continue;
      if (priorityFilter && t.priority !== priorityFilter) continue;
      if (query) {
        const hay = `${t.title}\n${t.notes || ''}`.toLowerCase();
        const subMatch = (maps.children.get(t.id) || []).some(c => c.title.toLowerCase().includes(query));
        if (!hay.includes(query) && !subMatch) continue;
      }
      matched.push(entry);
    }

    matched.sort((a, b) => {
      if (view === 'logbook') {
        return (b.task.completedDate ?? b.task.updated) - (a.task.completedDate ?? a.task.updated);
      }
      return a.task.order - b.task.order;
    });

    const sliced = matched.slice(0, limit).map(entry =>
      this.formatTask(entry.task, ws, maps, includeSubtasks, entry.archived),
    );

    return {
      view,
      today: formatLocalDate(nowTs),
      total: matched.length,
      returned: sliced.length,
      tasks: sliced,
    };
  }

  async getTask(id: string): Promise<AgentTaskView> {
    if (!id || typeof id !== 'string') throw new KernelApiError(400, '请提供任务 ID');
    const ws = await this.storage.load();
    const maps = this.buildMaps(ws);
    const active = ws.tasks.find(t => t.id === id);
    if (active) return this.formatTask(active, ws, maps, true, false);
    const arch = ws.archived.find(t => t.id === id);
    if (arch) return this.formatTask(arch, ws, maps, true, true);
    throw new KernelApiError(404, `未找到任务：${id}`);
  }

  async createTask(input: Record<string, any>): Promise<{ task: AgentTaskView; createdTags?: Array<{ id: string; name: string }> }> {
    return this.storage.enqueueWrite(async () => {
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      if (!title) throw new KernelApiError(400, '任务标题（title）不能为空');

      const ws = await this.storage.loadForWrite();
      const nowTs = this.now();

      const priority: Priority = input.priority ? String(input.priority).trim().toLowerCase() as Priority : 'none';
      if (!VALID_PRIORITIES.has(priority)) {
        throw new KernelApiError(400, `无效的优先级：${input.priority}，可选值：none, low, medium, high`);
      }

      const status: TaskStatus = input.status ? String(input.status).trim().toLowerCase() as TaskStatus : 'todo';
      if (status !== 'todo' && status !== 'done') {
        throw new KernelApiError(400, `新建任务状态仅支持 todo 或 done`);
      }

      let repeatRule: RepeatRule | undefined;
      if (input.repeatRule) {
        const rule = String(input.repeatRule).trim().toLowerCase() as RepeatRule;
        if (!VALID_REPEAT_RULES.has(rule)) {
          throw new KernelApiError(400, `无效的重复规则：${input.repeatRule}，可选值：daily, weekdays, weekly, monthly, yearly`);
        }
        repeatRule = rule;
      }

      let projectId: string | undefined;
      let resolvedProject: Project | undefined;
      if (input.projectId || input.project) {
        resolvedProject = resolveByIdOrName(ws.projects, p => p.name, String(input.projectId || input.project), '项目');
        projectId = resolvedProject.id;
      }

      let areaId: string | undefined;
      if (!projectId && (input.areaId || input.area)) {
        areaId = resolveByIdOrName(ws.areas, a => a.name, String(input.areaId || input.area), '区域').id;
      }

      let headingId: string | undefined;
      if (input.headingId || input.heading) {
        if (!resolvedProject) throw new KernelApiError(400, '指定项目分组（heading）时必须同时指定所属项目（project）');
        const heading = resolveByIdOrName(
          resolvedProject.headings || [],
          h => h.title,
          String(input.headingId || input.heading),
          `项目「${resolvedProject.name}」的分组`,
        );
        headingId = heading.id;
      }

      // Validate dates, someday, and notes BEFORE creating any missing tags so failed validation leaves no orphans.
      const someday = input.someday === true ? true : undefined;
      let startDate = parseAgentDateInput(input.startDate, 'startDate', nowTs);
      const deadline = parseAgentDateInput(input.deadline, 'deadline', nowTs);
      if (someday && startDate !== undefined) {
        throw new KernelApiError(400, 'someday=true 与 startDate 不能同时设置');
      }
      if (!someday && repeatRule) {
        startDate = initialRepeatStartDate(repeatRule, startDate, deadline, nowTs);
      }

      const notes = typeof input.notes === 'string' ? input.notes : '';
      if (ws.mode === 'database' && ws.schemaVersion === 1 && notes) {
        throw new KernelApiError(400, '当前数据库为 V1 备注格式，暂不支持通过外部智能体写入非空备注；请先在 Things 设置中升级到 V2 富文本备注，或留空备注');
      }

      const missingTagNames: string[] = [];
      const existingTagIds: string[] = [];
      const createMissing = input.createMissingTags === true;
      if (Array.isArray(input.tags)) {
        for (const rawTag of input.tags) {
          const ref = String(rawTag || '').trim();
          if (!ref) continue;
          try {
            const found = resolveByIdOrName(ws.tags, t => t.name, ref, '标签');
            if (!existingTagIds.includes(found.id)) existingTagIds.push(found.id);
          } catch (err) {
            if (!createMissing) throw err;
            if (!missingTagNames.some(n => normalizeText(n) === normalizeText(ref))) {
              missingTagNames.push(ref);
            }
          }
        }
      }

      const createdTags: Tag[] = [];
      const tagIds = [...existingTagIds];
      if (missingTagNames.length) {
        let nextTagOrder = nextOrderOf(ws.tags);
        for (const tagName of missingTagNames) {
          const created: Tag = { id: genUUID(), name: tagName, order: nextTagOrder++ };
          await this.storage.insertTag(ws, created);
          ws.tags.push(created);
          createdTags.push(created);
          tagIds.push(created.id);
        }
      }

      const nextOrder = nextOrderOf(ws.tasks.filter(t => !t.parentId));
      const taskId = genUUID();
      const blockId = typeof input.blockId === 'string' && input.blockId.trim() ? input.blockId.trim() : undefined;

      const mainTask: Task = {
        id: taskId,
        title,
        notes,
        status,
        ...(status === 'done' ? { completedDate: nowTs } : {}),
        priority,
        created: nowTs,
        updated: nowTs,
        ...(startDate !== undefined ? { startDate } : {}),
        ...(deadline !== undefined ? { deadline } : {}),
        ...(someday ? { someday: true } : {}),
        ...(repeatRule ? { repeatRule } : {}),
        ...(projectId ? { projectId } : {}),
        ...(areaId ? { areaId } : {}),
        ...(headingId ? { headingId } : {}),
        tags: tagIds,
        order: nextOrder,
        ...(blockId ? { blockId } : {}),
      };

      const subtasks: Task[] = [];
      if (Array.isArray(input.checklist)) {
        input.checklist.forEach((item, idx) => {
          const subTitle = typeof item === 'string' ? item.trim() : (typeof item?.title === 'string' ? item.title.trim() : '');
          if (!subTitle) return;
          const done = typeof item === 'object' && item?.done === true;
          subtasks.push({
            id: genUUID(),
            title: subTitle,
            notes: '',
            status: done ? 'done' : 'todo',
            ...(done ? { completedDate: nowTs } : {}),
            priority: 'none',
            created: nowTs,
            updated: nowTs,
            parentId: taskId,
            tags: [],
            order: idx,
          });
        });
      }

      const toInsert = [mainTask, ...subtasks];
      await this.storage.insertTasks(ws, toInsert);
      ws.tasks.push(...toInsert);

      const entities: Array<'tasks' | 'projects' | 'tags'> = createdTags.length ? ['tasks', 'tags'] : ['tasks'];
      await this.notify('create_task', entities, toInsert.map(t => t.id));

      const maps = this.buildMaps(ws);
      return {
        task: this.formatTask(mainTask, ws, maps, true, false),
        ...(createdTags.length ? { createdTags: createdTags.map(t => ({ id: t.id, name: t.name })) } : {}),
      };
    });
  }

  async updateTask(input: Record<string, any>): Promise<{ task: AgentTaskView; nextOccurrence?: AgentTaskView }> {
    return this.storage.enqueueWrite(async () => {
      const id = typeof input.id === 'string' ? input.id.trim() : '';
      if (!id) throw new KernelApiError(400, '请提供要更新的任务 ID（id）');

      const ws = await this.storage.loadForWrite();
      const nowTs = this.now();
      const isOriginallyArchived = ws.archived.some(t => t.id === id);
      const existing = ws.tasks.find(t => t.id === id) || ws.archived.find(t => t.id === id);
      if (!existing) throw new KernelApiError(404, `未找到任务：${id}`);

      if (existing.parentId) {
        const forbiddenSubtaskFields = ['project', 'projectId', 'area', 'areaId', 'heading', 'headingId', 'startDate', 'deadline', 'someday', 'repeatRule'];
        const passed = forbiddenSubtaskFields.filter(key => input[key] !== undefined);
        if (passed.length) {
          throw new KernelApiError(400, `子任务不支持修改顶层排期或归属字段：${passed.join(', ')}`);
        }
      }
      const hasNonNullProject = (input.projectId !== undefined && input.projectId !== null && input.projectId !== '') ||
        (input.project !== undefined && input.project !== null && input.project !== '');
      const hasNonNullArea = (input.areaId !== undefined && input.areaId !== null && input.areaId !== '') ||
        (input.area !== undefined && input.area !== null && input.area !== '');
      if (hasNonNullProject && hasNonNullArea) {
        throw new KernelApiError(400, '不能同时为任务指定 project 和 area，归属项目会自动继承项目的区域');
      }

      const updated: Task = JSON.parse(JSON.stringify(existing));
      const changedFields = new Set<string>();
      let notesChanged = false;
      let appendedNotes: string | undefined;

      if (input.title !== undefined) {
        const nextTitle = typeof input.title === 'string' ? input.title.trim() : '';
        if (!nextTitle) throw new KernelApiError(400, '任务标题（title）不能为空');
        if (nextTitle !== updated.title) {
          updated.title = nextTitle;
          changedFields.add('title');
        }
      }

      if (input.notes !== undefined) {
        if (typeof input.notes !== 'string') throw new KernelApiError(400, 'notes 必须为字符串');
        if (input.notes !== (updated.notes || '')) {
          updated.notes = input.notes;
          notesChanged = true;
        }
      } else if (typeof input.appendNotes === 'string' && input.appendNotes.length > 0) {
        const currentNotes = updated.notes || '';
        const sep = ws.taskMeta.get(id)?.hasRichNotes ? '\n\n' : '\n';
        updated.notes = currentNotes ? `${currentNotes}${sep}${input.appendNotes}` : input.appendNotes;
        notesChanged = true;
        appendedNotes = input.appendNotes;
      }

      if (input.priority !== undefined) {
        const p = String(input.priority).trim().toLowerCase() as Priority;
        if (!VALID_PRIORITIES.has(p)) throw new KernelApiError(400, `无效的优先级：${input.priority}`);
        if (p !== updated.priority) {
          updated.priority = p;
          changedFields.add('priority');
        }
      }

      const transitionedToDone = input.status !== undefined && String(input.status).trim().toLowerCase() === 'done' && existing.status !== 'done';
      if (input.status !== undefined) {
        const st = String(input.status).trim().toLowerCase() as TaskStatus;
        if (!VALID_STATUSES.has(st)) throw new KernelApiError(400, `无效的任务状态：${input.status}`);
        if (st !== updated.status) {
          updated.status = st;
          changedFields.add('status');
          if (st === 'done' && updated.completedDate === undefined) {
            updated.completedDate = nowTs;
            changedFields.add('completedDate');
          } else if (st !== 'done' && updated.completedDate !== undefined && input.completedDate === undefined) {
            delete updated.completedDate;
            changedFields.add('completedDate');
          }
        }
      }

      if (input.completedDate !== undefined) {
        if (input.completedDate === null || input.completedDate === '') {
          if (updated.completedDate !== undefined) {
            delete updated.completedDate;
            changedFields.add('completedDate');
          }
        } else {
          const ts = parseAgentDateInput(input.completedDate, 'completedDate', nowTs);
          if (ts !== updated.completedDate) {
            updated.completedDate = ts;
            changedFields.add('completedDate');
          }
        }
      }

      if (input.someday !== undefined) {
        const nextSomeday = input.someday === true ? true : false;
        if (!!updated.someday !== nextSomeday) {
          if (nextSomeday) {
            updated.someday = true;
            if (updated.startDate !== undefined && input.startDate === undefined) {
              delete updated.startDate;
              changedFields.add('startDate');
            }
          } else {
            updated.someday = false;
          }
          changedFields.add('someday');
        }
      }

      if (input.startDate !== undefined) {
        if (input.startDate === null || input.startDate === '') {
          if (updated.startDate !== undefined) {
            delete updated.startDate;
            changedFields.add('startDate');
          }
        } else {
          const ts = parseAgentDateInput(input.startDate, 'startDate', nowTs);
          if (ts !== updated.startDate) {
            updated.startDate = ts;
            changedFields.add('startDate');
          }
          if (updated.someday) {
            updated.someday = false;
            changedFields.add('someday');
          }
        }
      }

      if (input.deadline !== undefined) {
        if (input.deadline === null || input.deadline === '') {
          if (updated.deadline !== undefined) {
            delete updated.deadline;
            changedFields.add('deadline');
          }
        } else {
          const ts = parseAgentDateInput(input.deadline, 'deadline', nowTs);
          if (ts !== updated.deadline) {
            updated.deadline = ts;
            changedFields.add('deadline');
          }
        }
      }

      if (input.repeatRule !== undefined) {
        if (input.repeatRule === null || input.repeatRule === '') {
          if (updated.repeatRule !== undefined) {
            delete updated.repeatRule;
            changedFields.add('repeatRule');
          }
        } else {
          const rule = String(input.repeatRule).trim().toLowerCase() as RepeatRule;
          if (!VALID_REPEAT_RULES.has(rule)) throw new Error(`无效的重复规则：${input.repeatRule}`);
          if (rule !== updated.repeatRule) {
            updated.repeatRule = rule;
            changedFields.add('repeatRule');
            if (!updated.startDate && !updated.deadline && !updated.someday) {
              updated.startDate = initialRepeatStartDate(rule, undefined, undefined, nowTs);
              changedFields.add('startDate');
            }
          }
        }
      }

      if (input.projectId !== undefined || input.project !== undefined) {
        const ref = input.projectId !== undefined ? input.projectId : input.project;
        if (ref === null || ref === '') {
          if (updated.projectId !== undefined) { delete updated.projectId; changedFields.add('projectId'); }
          if (updated.headingId !== undefined) { delete updated.headingId; changedFields.add('headingId'); }
        } else {
          const proj = resolveByIdOrName(ws.projects, p => p.name, String(ref), '项目');
          if (updated.projectId !== proj.id) {
            updated.projectId = proj.id;
            changedFields.add('projectId');
            if (updated.headingId !== undefined) { delete updated.headingId; changedFields.add('headingId'); }
          }
          if (updated.areaId !== undefined) { delete updated.areaId; changedFields.add('areaId'); }
        }
      }

      if (input.areaId !== undefined || input.area !== undefined) {
        const ref = input.areaId !== undefined ? input.areaId : input.area;
        if (ref === null || ref === '') {
          if (updated.areaId !== undefined) { delete updated.areaId; changedFields.add('areaId'); }
        } else {
          const area = resolveByIdOrName(ws.areas, a => a.name, String(ref), '区域');
          if (updated.areaId !== area.id) {
            updated.areaId = area.id;
            changedFields.add('areaId');
          }
          if (updated.projectId !== undefined && input.projectId === undefined && input.project === undefined) {
            delete updated.projectId;
            changedFields.add('projectId');
            if (updated.headingId !== undefined) { delete updated.headingId; changedFields.add('headingId'); }
          }
        }
      }

      if (input.headingId !== undefined || input.heading !== undefined) {
        const ref = input.headingId !== undefined ? input.headingId : input.heading;
        if (ref === null || ref === '') {
          if (updated.headingId !== undefined) { delete updated.headingId; changedFields.add('headingId'); }
        } else {
          const proj = updated.projectId ? ws.projects.find(p => p.id === updated.projectId) : undefined;
          if (!proj) throw new Error('该任务不属于任何项目，无法设置项目分组（heading）');
          const heading = resolveByIdOrName(proj.headings || [], h => h.title, String(ref), `项目「${proj.name}」的分组`);
          if (updated.headingId !== heading.id) {
            updated.headingId = heading.id;
            changedFields.add('headingId');
          }
        }
      }

      if (Array.isArray(input.tags)) {
        const nextTags: string[] = [];
        for (const raw of input.tags) {
          const ref = String(raw || '').trim();
          if (!ref) continue;
          const tag = resolveByIdOrName(ws.tags, t => t.name, ref, '标签');
          if (!nextTags.includes(tag.id)) nextTags.push(tag.id);
        }
        if (JSON.stringify(nextTags) !== JSON.stringify(updated.tags || [])) {
          updated.tags = nextTags;
          changedFields.add('tags');
        }
      } else {
        let nextTags = [...(updated.tags || [])];
        if (Array.isArray(input.addTags)) {
          for (const raw of input.addTags) {
            const ref = String(raw || '').trim();
            if (!ref) continue;
            const tag = resolveByIdOrName(ws.tags, t => t.name, ref, '标签');
            if (!nextTags.includes(tag.id)) nextTags.push(tag.id);
          }
        }
        if (Array.isArray(input.removeTags)) {
          const toRemove = new Set<string>();
          for (const raw of input.removeTags) {
            const ref = String(raw || '').trim();
            if (!ref) continue;
            const tag = resolveByIdOrName(ws.tags, t => t.name, ref, '标签');
            toRemove.add(tag.id);
          }
          nextTags = nextTags.filter(tid => !toRemove.has(tid));
        }
        if (JSON.stringify(nextTags) !== JSON.stringify(updated.tags || [])) {
          updated.tags = nextTags;
          changedFields.add('tags');
        }
      }

      if (input.blockId !== undefined) {
        if (input.blockId === null || input.blockId === '') {
          if (updated.blockId !== undefined) { delete updated.blockId; changedFields.add('blockId'); }
        } else {
          const bId = String(input.blockId).trim();
          if (bId !== updated.blockId) { updated.blockId = bId; changedFields.add('blockId'); }
        }
      }

      const moveToActive = isOriginallyArchived && updated.status === 'todo';
      const recurrenceRows = transitionedToDone ? this.buildRecurringOccurrence(ws, updated, nowTs) : [];
      if (recurrenceRows.length) {
        updated.recurrenceGeneratedAt = nowTs;
        changedFields.add('recurrenceGeneratedAt');
      }

      const patchUpdates: TaskPatchUpdate[] = [];
      if (changedFields.size || notesChanged || moveToActive) {
        updated.updated = nowTs;
        patchUpdates.push({ task: updated, changedFields, notesChanged, appendedNotes, moveToActive });
      }

      const existingSubs = [...ws.tasks, ...ws.archived].filter(t => t.parentId === id);
      if (moveToActive) {
        for (const sub of ws.archived.filter(t => t.parentId === id)) {
          patchUpdates.push({ task: JSON.parse(JSON.stringify(sub)), changedFields: new Set<string>(), notesChanged: false, moveToActive: true });
        }
      }

      // Optional checklist subtask toggles
      if (Array.isArray(input.toggleChecklist)) {
        for (const toggle of input.toggleChecklist) {
          if (!toggle || typeof toggle !== 'object') continue;
          const target = toggle.id
            ? existingSubs.find(s => s.id === String(toggle.id))
            : (typeof toggle.title === 'string' ? existingSubs.find(s => normalizeText(s.title) === normalizeText(toggle.title)) : undefined);
          if (!target) throw new KernelApiError(404, `未找到子任务：${toggle.id || toggle.title}`);
          const nextStatus: TaskStatus = toggle.done ? 'done' : 'todo';
          if (target.status === nextStatus) continue;
          const existingPatch = patchUpdates.find(p => p.task.id === target.id);
          const subCopy: Task = existingPatch ? existingPatch.task : JSON.parse(JSON.stringify(target));
          subCopy.status = nextStatus;
          subCopy.updated = nowTs;
          const subFields = existingPatch ? existingPatch.changedFields : new Set<string>();
          subFields.add('status');
          if (nextStatus === 'done') { subCopy.completedDate = nowTs; subFields.add('completedDate'); }
          else if (subCopy.completedDate !== undefined) { delete subCopy.completedDate; subFields.add('completedDate'); }
          if (!existingPatch) {
            patchUpdates.push({ task: subCopy, changedFields: subFields, notesChanged: false });
          }
        }
      }

      // Optional checklist additions
      const addedSubs: Task[] = [];
      if (Array.isArray(input.addChecklist) && input.addChecklist.length) {
        let nextSubOrder = nextOrderOf(existingSubs);
        for (const item of input.addChecklist) {
          const subTitle = typeof item === 'string' ? item.trim() : (typeof item?.title === 'string' ? item.title.trim() : '');
          if (!subTitle) continue;
          const done = typeof item === 'object' && item?.done === true;
          addedSubs.push({
            id: genUUID(),
            title: subTitle,
            notes: '',
            status: done ? 'done' : 'todo',
            ...(done ? { completedDate: nowTs } : {}),
            priority: 'none',
            created: nowTs,
            updated: nowTs,
            parentId: id,
            tags: [],
            order: nextSubOrder++,
          });
        }
      }

      if (patchUpdates.length) await this.storage.patchTasks(ws, patchUpdates);
      const inserted = [...addedSubs, ...recurrenceRows];
      if (inserted.length) await this.storage.insertTasks(ws, inserted);

      if (patchUpdates.length || inserted.length) {
        for (const u of patchUpdates) {
          if (u.moveToActive) {
            ws.archived = ws.archived.filter(t => t.id !== u.task.id);
            const idx = ws.tasks.findIndex(t => t.id === u.task.id);
            if (idx >= 0) ws.tasks[idx] = u.task;
            else ws.tasks.push(u.task);
          } else {
            const idx = ws.tasks.findIndex(t => t.id === u.task.id);
            if (idx >= 0) ws.tasks[idx] = u.task;
            else {
              const aIdx = ws.archived.findIndex(t => t.id === u.task.id);
              if (aIdx >= 0) ws.archived[aIdx] = u.task;
            }
          }
        }
        ws.tasks.push(...inserted);
        await this.notify('update_task', ['tasks'], [...patchUpdates.map(u => u.task.id), ...inserted.map(s => s.id)]);
      }

      const maps = this.buildMaps(ws);
      const isArchived = ws.archived.some(t => t.id === id);
      return {
        task: this.formatTask(updated, ws, maps, true, isArchived),
        ...(recurrenceRows.length ? { nextOccurrence: this.formatTask(recurrenceRows[0], ws, maps, true, false) } : {}),
      };
    });
  }

  async completeTask(input: Record<string, any>): Promise<{ task: AgentTaskView; completedSubtaskIds: string[]; nextOccurrence?: AgentTaskView }> {
    return this.storage.enqueueWrite(async () => {
      const id = typeof input.id === 'string' ? input.id.trim() : '';
      if (!id) throw new KernelApiError(400, '请提供任务 ID（id）');

      const ws = await this.storage.loadForWrite();
      const nowTs = this.now();
      const isOriginallyArchived = ws.archived.some(t => t.id === id);
      const existing = ws.tasks.find(t => t.id === id) || ws.archived.find(t => t.id === id);
      if (!existing) throw new KernelApiError(404, `未找到任务：${id}`);

      const reopen = input.reopen === true;
      const targetStatus: TaskStatus = reopen ? 'todo' : 'done';
      const completedDate = reopen
        ? undefined
        : (parseAgentDateInput(input.completedDate, 'completedDate', nowTs) ?? nowTs);

      const updated: Task = JSON.parse(JSON.stringify(existing));
      const changedFields = new Set<string>();
      if (updated.status !== targetStatus) {
        updated.status = targetStatus;
        changedFields.add('status');
      }
      if (reopen) {
        if (updated.completedDate !== undefined) {
          delete updated.completedDate;
          changedFields.add('completedDate');
        }
      } else if (updated.completedDate !== completedDate) {
        updated.completedDate = completedDate;
        changedFields.add('completedDate');
      }

      const moveToActive = reopen && isOriginallyArchived;
      const recurrenceRows = (!reopen && existing.status !== 'done')
        ? this.buildRecurringOccurrence(ws, updated, nowTs)
        : [];
      if (recurrenceRows.length) {
        updated.recurrenceGeneratedAt = nowTs;
        changedFields.add('recurrenceGeneratedAt');
      }

      const updates: TaskPatchUpdate[] = [];
      if (changedFields.size || moveToActive) {
        updated.updated = nowTs;
        updates.push({ task: updated, changedFields, notesChanged: false, moveToActive });
      }
      if (moveToActive) {
        for (const sub of ws.archived.filter(t => t.parentId === id)) {
          updates.push({ task: JSON.parse(JSON.stringify(sub)), changedFields: new Set<string>(), notesChanged: false, moveToActive: true });
        }
      }

      const completedSubtaskIds: string[] = [];
      if (!reopen && input.completeSubtasks === true) {
        for (const sub of [...ws.tasks, ...ws.archived].filter(t => t.parentId === id && t.status !== 'done')) {
          const subCopy: Task = JSON.parse(JSON.stringify(sub));
          subCopy.status = 'done';
          subCopy.completedDate = completedDate;
          subCopy.updated = nowTs;
          updates.push({ task: subCopy, changedFields: new Set(['status', 'completedDate']), notesChanged: false });
          completedSubtaskIds.push(sub.id);
        }
      }

      if (updates.length) await this.storage.patchTasks(ws, updates);
      if (recurrenceRows.length) await this.storage.insertTasks(ws, recurrenceRows);

      if (updates.length || recurrenceRows.length) {
        for (const u of updates) {
          if (u.moveToActive) {
            ws.archived = ws.archived.filter(t => t.id !== u.task.id);
            const idx = ws.tasks.findIndex(t => t.id === u.task.id);
            if (idx >= 0) ws.tasks[idx] = u.task;
            else ws.tasks.push(u.task);
          } else {
            const idx = ws.tasks.findIndex(t => t.id === u.task.id);
            if (idx >= 0) ws.tasks[idx] = u.task;
            else {
              const aIdx = ws.archived.findIndex(t => t.id === u.task.id);
              if (aIdx >= 0) ws.archived[aIdx] = u.task;
            }
          }
        }
        ws.tasks.push(...recurrenceRows);
        await this.notify(
          reopen ? 'reopen_task' : 'complete_task',
          ['tasks'],
          [...updates.map(u => u.task.id), ...recurrenceRows.map(r => r.id)],
        );
      }

      const maps = this.buildMaps(ws);
      const isArchived = ws.archived.some(t => t.id === id);
      return {
        task: this.formatTask(updated, ws, maps, true, isArchived),
        completedSubtaskIds,
        ...(recurrenceRows.length ? { nextOccurrence: this.formatTask(recurrenceRows[0], ws, maps, true, false) } : {}),
      };
    });
  }

  async createProject(input: Record<string, any>): Promise<{ project: Record<string, any> }> {
    return this.storage.enqueueWrite(async () => {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) throw new KernelApiError(400, '项目名称（name）不能为空');

      const ws = await this.storage.loadForWrite();
      const nowTs = this.now();

      let areaId: string | undefined;
      let areaName: string | undefined;
      if (input.areaId || input.area) {
        const area = resolveByIdOrName(ws.areas, a => a.name, String(input.areaId || input.area), '区域');
        areaId = area.id;
        areaName = area.name;
      }

      const status: ProjectStatus = input.status ? String(input.status).trim().toLowerCase() as ProjectStatus : 'active';
      if (!VALID_PROJECT_STATUSES.has(status)) {
        throw new KernelApiError(400, `无效的项目状态：${input.status}，可选值：active, onhold, completed, canceled`);
      }

      const deadline = parseAgentDateInput(input.deadline, 'deadline', nowTs);
      const notes = typeof input.notes === 'string' ? input.notes : '';
      const order = nextOrderOf(ws.projects);

      const project: Project = {
        id: genUUID(),
        name,
        notes,
        ...(areaId ? { areaId } : {}),
        status,
        ...(deadline !== undefined ? { deadline } : {}),
        created: nowTs,
        updated: nowTs,
        order,
        headings: [],
      };

      await this.storage.insertProject(ws, project);
      await this.notify('create_project', ['projects'], [project.id]);

      return {
        project: {
          id: project.id,
          name: project.name,
          notes: project.notes,
          status: project.status,
          ...(areaId ? { areaId, areaName } : {}),
          ...(deadline !== undefined ? { deadline, deadlineText: formatDateForAgent(deadline) } : {}),
          order: project.order,
          headings: [],
        },
      };
    });
  }

  async createTag(input: Record<string, any>): Promise<{ tag: Record<string, any> }> {
    return this.storage.enqueueWrite(async () => {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name) throw new KernelApiError(400, '标签名称（name）不能为空');

      const ws = await this.storage.loadForWrite();
      const duplicate = ws.tags.find(t => normalizeText(t.name) === normalizeText(name));
      if (duplicate) {
        return {
          tag: {
            id: duplicate.id,
            name: duplicate.name,
            ...(duplicate.parentId ? { parentId: duplicate.parentId } : {}),
            ...(duplicate.color ? { color: duplicate.color } : {}),
            order: duplicate.order,
            existed: true,
          },
        };
      }

      let parentId: string | undefined;
      if (input.parentId || input.parent) {
        parentId = resolveByIdOrName(ws.tags, t => t.name, String(input.parentId || input.parent), '父标签').id;
      }

      const color = typeof input.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(input.color.trim())
        ? input.color.trim()
        : undefined;
      const order = nextOrderOf(ws.tags);

      const tag: Tag = {
        id: genUUID(),
        name,
        ...(parentId ? { parentId } : {}),
        ...(color ? { color } : {}),
        order,
      };

      await this.storage.insertTag(ws, tag);
      await this.notify('create_tag', ['tags'], [tag.id]);

      return {
        tag: {
          id: tag.id,
          name: tag.name,
          ...(parentId ? { parentId } : {}),
          ...(color ? { color } : {}),
          order: tag.order,
          existed: false,
        },
      };
    });
  }
}
