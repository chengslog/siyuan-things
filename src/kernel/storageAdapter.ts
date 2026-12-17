/**
 * Goja-compatible storage adapter for SiYuan Things kernel plugin.
 * Supports both V2/V1 native Attribute View databases and legacy JSON storage,
 * enforcing exact AV schema compatibility, deterministic item IDs, rich-note
 * image protection, and write-intent coexistence with the frontend coordinator.
 */

import { getTableSpecs, type TableName, type TableSpec } from '../storage/avSchema.ts';
import type { Binding } from '../storage/bootstrap.ts';
import type { Area, Project, ProjectHeading, Tag, Task } from '../types.ts';
import { deterministicItemId } from './crypto.ts';

export const SOURCE_FILE = 'things-storage-source.json';
export const WRITE_INTENT_FILE = 'things-storage-write-intent-v1.json';
export const NOTES_UPGRADE_FILE = 'things-notes-upgrade-v2.json';
const STORAGE_BINDING_FILE = 'things-database-binding.json';
const STORAGE_BOOTSTRAP_FILE = 'things-database-bootstrap.json';

export class KernelApiError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'KernelApiError';
    this.statusCode = statusCode;
  }
}

const ACTIVE_TABLES: readonly TableName[] = ['tasks', 'projects', 'areas', 'tags', 'headings'];
const JSON_FIELDS = new Set(['presence', 'extra', 'tagOrder', 'groupOrder', 'collapsedGroups', 'payload']);
const TECHNICAL_FIELDS = new Set(['extra', 'presence', 'sourceIndex', 'notesAssets', 'notesDocId', 'notesLink', 'storageState', 'tagOrder']);

export interface KernelHostStorage {
  readJson(name: string): Promise<any>;
  writeJson(name: string, value: any): Promise<void>;
}

export type KernelApiRequest = (path: string, body: Record<string, unknown>) => Promise<any>;

export interface TaskMeta {
  itemId: string;
  storageState: 'active' | 'archived';
  presence: string[];
  extra: Record<string, any>;
  hasRichNotes: boolean;
  rawRichNotes?: string;
  hasAssets: boolean;
  notesPending: boolean;
  sourceIndex: number;
}

export interface LoadedWorkspace {
  mode: 'database' | 'legacy';
  schemaVersion?: 1 | 2;
  binding?: Binding;
  tasks: Task[];
  archived: Task[];
  projects: Project[];
  areas: Area[];
  tags: Tag[];
  projectMeta?: Map<string, { cells: Record<string, any>; extra: Record<string, any>; presence: string[]; itemId: string }>;
  taskMeta: Map<string, TaskMeta>;
  itemIds: Record<TableName, Map<string, string>>;
  occupiedItemIds: Record<TableName, Set<string>>;
  maxSourceIndex: Record<TableName, number>;
}

export interface TaskPatchUpdate {
  task: Task;
  changedFields: Set<string>;
  notesChanged: boolean;
  appendedNotes?: string;
  moveToActive?: boolean;
}

const own = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const present = (value: unknown): boolean => value !== undefined && value !== null && value !== '';

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function parseJsonField(value: any, fallback: any, field: string): any {
  if (value === undefined || value === '') return fallback;
  if (typeof value !== 'string') throw new Error(`Things 系统字段格式无效：${field}`);
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Things 系统字段 JSON 损坏：${field}`);
  }
}

function stripBlockAttributes(kramdown: string): string {
  let fence = '';
  const lines: string[] = [];
  for (const line of kramdown.replace(/\r\n/g, '\n').split('\n')) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = '';
      lines.push(line);
      continue;
    }
    if (!fence && /^\{:\s.*\}$/.test(line.trim())) continue;
    lines.push(line);
  }
  return lines.join('\n').trimEnd();
}

export function encodeCell(type: string, value: any): Record<string, any> {
  if (type === 'block') return { type: 'block', isDetached: true, block: { content: value ?? '', isDetached: true } };
  if (type === 'text') return { type, text: { content: value == null ? '' : String(value) } };
  if (type === 'mAsset') return { type, mAsset: value || [] };
  if (type === 'url') return { type, url: { content: value ?? '' } };
  if (type === 'number') return { type, number: { content: value ?? 0, isNotEmpty: value !== undefined && value !== null } };
  if (type === 'date') {
    const date = value === undefined || value === null ? undefined : new Date(value);
    return {
      type,
      date: {
        content: value ?? 0,
        isNotEmpty: date !== undefined,
        isNotTime: date
          ? date.getHours() === 0 && date.getMinutes() === 0 && date.getSeconds() === 0 && date.getMilliseconds() === 0
          : true,
        hasEndDate: false,
      },
    };
  }
  if (type === 'checkbox') return { type, checkbox: { checked: value === true } };
  if (type === 'select') return { type, mSelect: value == null || value === '' ? [] : [{ content: value }] };
  if (type === 'relation') return { type, relation: { blockIDs: value || [], contents: [] } };
  throw new Error(`Unsupported Things AV type: ${type}`);
}

export function decodeCell(type: string, cell: any): any {
  if (!cell) return undefined;
  if (type === 'block') return cell.block?.content ?? '';
  if (type === 'text') return cell.text?.content ?? '';
  if (type === 'mAsset') return cell.mAsset || [];
  if (type === 'url') return cell.url?.content ?? '';
  if (type === 'number') return cell.number?.isNotEmpty ? cell.number.content : undefined;
  if (type === 'date') {
    if (cell.date?.hasEndDate) throw new Error('Things 日期目前只支持单一日期');
    return cell.date?.isNotEmpty ? cell.date.content : undefined;
  }
  if (type === 'checkbox') return cell.checkbox?.checked === true;
  if (type === 'select') return cell.mSelect?.[0]?.content;
  if (type === 'relation') return cell.relation?.blockIDs || [];
  return undefined;
}

function decodeNotesForRead(notesCell: any, assetsCell: any): string {
  const rich = notesCell?.text?.rich;
  let text = '';
  if (rich != null && typeof rich.content === 'string') {
    text = stripBlockAttributes(rich.content);
  } else {
    text = notesCell?.text?.content ?? '';
  }
  const assets: Array<{ type?: string; content?: string; name?: string }> = assetsCell?.mAsset || [];
  for (const item of assets) {
    if (!item?.content || text.includes(item.content)) continue;
    const prefix = item.type === 'image' ? '!' : '';
    const label = item.name || (item.type === 'image' ? '图片' : '附件');
    text += `${text ? '\n\n' : ''}${prefix}[${label}](<${item.content}>)`;
  }
  return text;
}

function definedKeys(record: Record<string, any>): string[] {
  return Object.keys(record).filter(key => record[key] !== undefined);
}

const DISALLOWED_FENCE_LANGS = new Set(['abc', 'echarts', 'flowchart', 'graphviz', 'infographic', 'mermaid', 'plantuml']);

/** Guard V2 kernel note writes against constructs rejected by frontend RichNotes. */
export function validateKernelNotes(notes: string): void {
  if (!notes) return;
  let fence = '';
  const lines = notes.replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    const marker = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(line);
    if (marker) {
      if (!fence) {
        fence = marker[1][0];
        if (DISALLOWED_FENCE_LANGS.has(marker[2].toLowerCase())) {
          throw new KernelApiError(400, `备注包含 Things 富文本暂不支持的图表代码块（${marker[2]}），未保存`);
        }
      } else if (marker[1][0] === fence) {
        fence = '';
      }
      continue;
    }
    if (fence) continue;
    if (/!\[[^\]]*\]\([^)]+\)/.test(line) || /<img\b/i.test(line)) {
      throw new KernelApiError(400, '外部智能体备注暂不支持直接写入 Markdown 图片，请在思源中粘贴图片');
    }
    if (/\(\s*(?:javascript|data|file):/i.test(line)) {
      throw new KernelApiError(400, '备注包含不受支持的链接协议（javascript/data/file）');
    }
  }
}

function hasTimerSupport(): boolean {
  return typeof setTimeout === 'function';
}

function sleep(ms: number): Promise<void> {
  if (!hasTimerSupport()) return Promise.resolve();
  return new Promise(resolve => setTimeout(resolve, ms));
}

function emptyOccupiedIds(): Record<TableName, Set<string>> {
  return {
    tasks: new Set(),
    projects: new Set(),
    areas: new Set(),
    tags: new Set(),
    headings: new Set(),
    trashBatches: new Set(),
    trashItems: new Set(),
  };
}

function emptyItemIds(): Record<TableName, Map<string, string>> {
  return {
    tasks: new Map(),
    projects: new Map(),
    areas: new Map(),
    tags: new Map(),
    headings: new Map(),
    trashBatches: new Map(),
    trashItems: new Map(),
  };
}

function emptyMaxIndex(): Record<TableName, number> {
  return {
    tasks: -1,
    projects: -1,
    areas: -1,
    tags: -1,
    headings: -1,
    trashBatches: -1,
    trashItems: -1,
  };
}

export class KernelThingsStorage {
  private readonly storage: KernelHostStorage;
  private readonly request: KernelApiRequest;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(storage: KernelHostStorage, request: KernelApiRequest) {
    this.storage = storage;
    this.request = request;
  }

  /** Serializes all kernel mutations so concurrent agent tool calls never race. */
  enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(fn);
    this.writeQueue = next.catch(() => {});
    return next;
  }

  private async getAV(avId: string): Promise<any> {
    const data = await this.request('/api/av/getAttributeView', { id: avId });
    const av = data?.av;
    if (!av || av.id !== avId || !Array.isArray(av.keyValues)) {
      throw new Error(`Things 数据库不可读取或格式无效：${avId}`);
    }
    return av;
  }

  private async readSource(): Promise<{ mode: 'database'; binding: Binding } | { mode: 'legacy' }> {
    const source = await this.storage.readJson(SOURCE_FILE);
    if (!present(source)) {
      // Fail closed: never fall back to legacy files if native DB metadata/intent files exist.
      const [savedBinding, bootstrap, intent] = await Promise.all([
        this.storage.readJson(STORAGE_BINDING_FILE),
        this.storage.readJson(STORAGE_BOOTSTRAP_FILE),
        this.storage.readJson(WRITE_INTENT_FILE),
      ]);
      if (present(savedBinding) || present(bootstrap) || present(intent)) {
        throw new KernelApiError(409, 'Things 存在数据库绑定或未完成恢复记录，但主数据源暂不可读；已拒绝回退到旧文件模式，请在思源中刷新 Things');
      }
      return { mode: 'legacy' };
    }
    if (
      source.mode !== 'database' ||
      source.schemaVersion !== 1 ||
      !source.binding?.docId ||
      !source.binding?.tables ||
      (source.binding.schemaVersion !== 1 && source.binding.schemaVersion !== 2)
    ) {
      throw new KernelApiError(409, 'Things 数据源配置或数据库版本不受支持，无法通过外部接口读写');
    }
    return { mode: 'database', binding: source.binding as Binding };
  }

  private async assertWritable(binding?: Binding): Promise<void> {
    const maxAttempts = hasTimerSupport() ? 5 : 1;
    // Wait briefly if the frontend coordinator currently holds a short in-flight write intent.
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const intent = await this.storage.readJson(WRITE_INTENT_FILE);
      if (!present(intent)) break;
      if (attempt === maxAttempts - 1) {
        throw new KernelApiError(409, 'Things 存在正在进行或未完成的写入记录，请稍后重试或在思源中刷新 Things');
      }
      await sleep(250);
    }
    if (binding?.schemaVersion === 1) {
      const upgrade = await this.storage.readJson(NOTES_UPGRADE_FILE);
      if (present(upgrade)) {
        throw new KernelApiError(409, 'Things 备注升级尚未完成，暂不允许外部写入');
      }
    }
  }

  /** Wait for any in-flight write intent BEFORE reading workspace state so mutations never use a stale snapshot. */
  async loadForWrite(): Promise<LoadedWorkspace> {
    const source = await this.readSource();
    await this.assertWritable(source.mode === 'database' ? source.binding : undefined);
    return this.load();
  }

  async load(): Promise<LoadedWorkspace> {
    const source = await this.readSource();
    if (source.mode === 'legacy') {
      const [tasks, archived, projects, areas, tags] = await Promise.all([
        this.storage.readJson('tasks.json'),
        this.storage.readJson('tasks-archive.json'),
        this.storage.readJson('projects.json'),
        this.storage.readJson('areas.json'),
        this.storage.readJson('tags.json'),
      ]);
      const taskList: Task[] = Array.isArray(tasks) ? tasks : [];
      const archivedList: Task[] = Array.isArray(archived) ? archived : [];
      const taskMeta = new Map<string, TaskMeta>();
      taskList.forEach((t, i) => taskMeta.set(t.id, {
        itemId: t.id, storageState: 'active', presence: definedKeys(t), extra: { unknown: {} },
        hasRichNotes: false, hasAssets: false, notesPending: false, sourceIndex: i,
      }));
      archivedList.forEach((t, i) => taskMeta.set(t.id, {
        itemId: t.id, storageState: 'archived', presence: definedKeys(t), extra: { unknown: {} },
        hasRichNotes: false, hasAssets: false, notesPending: false, sourceIndex: i,
      }));
      return {
        mode: 'legacy',
        tasks: taskList,
        archived: archivedList,
        projects: Array.isArray(projects) ? projects : [],
        areas: Array.isArray(areas) ? areas : [],
        tags: Array.isArray(tags) ? tags : [],
        taskMeta,
        itemIds: emptyItemIds(),
        occupiedItemIds: emptyOccupiedIds(),
        maxSourceIndex: emptyMaxIndex(),
      };
    }

    const { binding } = source;
    const specs = getTableSpecs(binding.schemaVersion);
    const avs = await Promise.all(ACTIVE_TABLES.map(name => this.getAV(binding.tables[name].avId)));
    const rawRows: Record<string, Array<{
      id: string; itemId: string; data: Record<string, any>; presence: string[]; extra: Record<string, any>;
      cells: Record<string, any>; sourceIndex: number;
    }>> = {};
    const byItem: Record<string, Map<string, { id: string; extra: Record<string, any> }>> = {};
    const itemIds = emptyItemIds();
    const occupiedItemIds = emptyOccupiedIds();
    const maxSourceIndex = emptyMaxIndex();

    for (let i = 0; i < ACTIVE_TABLES.length; i++) {
      const table = ACTIVE_TABLES[i];
      const spec: TableSpec = specs[table];
      const bound = binding.tables[table];
      const av = avs[i];
      const entries = new Map<string, any>(av.keyValues.map((entry: any) => [entry.key.id, entry]));
      const primary = entries.get(bound.keys[spec.titleField]);
      if (primary?.key?.type !== 'block') throw new Error(`Things 主列被删除或改变：${table}`);
      for (const column of spec.columns) {
        const key = entries.get(bound.keys[column.field])?.key;
        if (key?.type !== column.type) throw new Error(`Things 数据库列被删除或改变：${table}.${column.field}`);
        if (column.relation && key?.relation?.avID !== binding.tables[column.relation].avId) {
          throw new Error(`Things 关联目标被改变：${table}.${column.field}`);
        }
      }
      const cellsByKey = new Map<string, Map<string, any>>();
      for (const [keyId, entry] of entries) {
        const map = new Map<string, any>();
        for (const cell of entry.values || []) if (!map.has(cell.blockID)) map.set(cell.blockID, cell);
        cellsByKey.set(keyId, map);
      }

      const list: typeof rawRows[string] = [];
      const itemMap = new Map<string, { id: string; extra: Record<string, any> }>();
      for (const titleCell of primary.values || []) {
        const itemId: string = titleCell.blockID;
        occupiedItemIds[table].add(itemId);
        const fields: Record<string, any> = { [spec.titleField]: decodeCell('block', titleCell) };
        const cells: Record<string, any> = { [spec.titleField]: titleCell };
        for (const column of spec.columns) {
          const cell = cellsByKey.get(bound.keys[column.field])?.get(itemId);
          cells[column.field] = cell;
          fields[column.field] = decodeCell(column.type, cell);
        }
        const srcIdx = typeof fields.sourceIndex === 'number' ? fields.sourceIndex : -1;
        if (srcIdx > maxSourceIndex[table]) maxSourceIndex[table] = srcIdx;
        if (!fields.id) continue;
        const presence = parseJsonField(fields.presence, [], `${table}.presence`);
        if (!Array.isArray(presence) || !presence.length) continue;
        const extra = parseJsonField(fields.extra, {}, `${table}.extra`);
        list.push({ id: fields.id, itemId, data: fields, presence, extra, cells, sourceIndex: srcIdx });
        itemMap.set(itemId, { id: fields.id, extra });
        itemIds[table].set(fields.id, itemId);
      }
      list.sort((a, b) => (a.sourceIndex ?? 0) - (b.sourceIndex ?? 0));
      rawRows[table] = list;
      byItem[table] = itemMap;
    }

    const resolveRow = (table: TableName, row: typeof rawRows[string][number]): Record<string, any> => {
      const spec = specs[table];
      const data: Record<string, any> = { ...(row.extra.unknown || {}) };
      for (const column of spec.columns) {
        if (!column.relation) continue;
        const ids: string[] = row.data[column.field] || [];
        const converted = ids.map(targetItemId => {
          const target = byItem[column.relation!]?.get(targetItemId);
          if (!target) return undefined;
          return column.relation === 'headings' ? target.extra.originalId : target.id;
        }).filter((v): v is string => v !== undefined);
        const missing = row.extra.unresolved?.[column.field];
        row.data[column.field] = column.multiple
          ? [...converted, ...(Array.isArray(missing) ? missing : [])]
          : (converted[0] ?? missing);
      }
      for (const field of ['groupOrder', 'collapsedGroups', 'tagOrder']) {
        if (own(row.data, field)) row.data[field] = parseJsonField(row.data[field], undefined, `${table}.${field}`);
      }
      if (table === 'tasks' && Array.isArray(row.data.tagOrder)) {
        const members: string[] = row.data.tags || [];
        row.data.tags = [
          ...row.data.tagOrder.filter((id: string) => members.includes(id)),
          ...members.filter((id: string) => !row.data.tagOrder.includes(id)),
        ];
      }
      for (const field of [spec.titleField, ...spec.columns.map(c => c.field)]) {
        if (TECHNICAL_FIELDS.has(field)) continue;
        const val = row.data[field];
        if (row.presence.includes(field) || (val !== undefined && val !== '' && val !== false && (!Array.isArray(val) || val.length))) {
          data[field] = val;
        }
      }
      if (binding.schemaVersion === 2 && (table === 'tasks' || table === 'projects' || table === 'areas')) {
        const decodedNotes = decodeNotesForRead(row.cells.notes, row.cells.notesAssets);
        if (row.presence.includes('notes') || decodedNotes) data.notes = decodedNotes;
      } else if (row.presence.includes('notes') && data.notes === undefined) {
        data.notes = '';
      }
      for (const key of Object.keys(data)) if (data[key] === undefined) delete data[key];
      return data;
    };

    const areas: Area[] = rawRows.areas.map(row => resolveRow('areas', row) as Area);
    const tags: Tag[] = rawRows.tags.map(row => resolveRow('tags', row) as Tag);
    const headingsByProject = new Map<string, ProjectHeading[]>();
    for (const row of rawRows.headings) {
      const resolved = resolveRow('headings', row);
      const projectId = resolved.projectId;
      if (!projectId) continue;
      const heading: ProjectHeading = {
        id: row.extra.originalId || resolved.id,
        title: resolved.title || '',
        order: resolved.order ?? 0,
        ...(resolved.collapsed !== undefined ? { collapsed: resolved.collapsed } : {}),
      };
      const list = headingsByProject.get(projectId) || [];
      list.push(heading);
      headingsByProject.set(projectId, list);
    }
    const projects: Project[] = rawRows.projects.map(row => {
      const resolved = resolveRow('projects', row) as Project;
      resolved.headings = headingsByProject.get(resolved.id) || [];
      return resolved;
    });

    const tasks: Task[] = [];
    const archived: Task[] = [];
    const taskMeta = new Map<string, TaskMeta>();
    for (const row of rawRows.tasks) {
      const resolved = resolveRow('tasks', row) as Task;
      const storageState: 'active' | 'archived' = row.data.storageState === 'archived' ? 'archived' : 'active';
      if (!Array.isArray(resolved.tags)) resolved.tags = [];
      if (resolved.notes === undefined) resolved.notes = '';
      if (storageState === 'archived') archived.push(resolved);
      else tasks.push(resolved);
      taskMeta.set(resolved.id, {
        itemId: row.itemId,
        storageState,
        presence: [...row.presence],
        extra: copy(row.extra),
        hasRichNotes: !!row.cells.notes?.text?.rich,
        rawRichNotes: typeof row.cells.notes?.text?.rich?.content === 'string' ? row.cells.notes.text.rich.content : undefined,
        hasAssets: Array.isArray(row.cells.notesAssets?.mAsset) && row.cells.notesAssets.mAsset.length > 0,
        notesPending: !!row.extra.richNotes?.pending,
        sourceIndex: row.sourceIndex,
      });
    }

    return {
      mode: 'database',
      projectMeta: new Map(rawRows.projects.map(row => [row.id, row])),
      schemaVersion: binding.schemaVersion,
      binding,
      tasks,
      archived,
      projects,
      areas,
      tags,
      taskMeta,
      itemIds,
      occupiedItemIds,
      maxSourceIndex,
    };
  }

  private async insertRowsAV(
    binding: Binding,
    table: TableName,
    rows: Array<{ id: string; title: string; cells: Record<string, any> }>,
    occupiedItemIds: Set<string>,
  ): Promise<void> {
    if (!rows.length) return;
    const bound = binding.tables[table];
    const prepared = rows.map(row => {
      const itemId = deterministicItemId(binding.docId, `${table}:${row.id}`);
      if (occupiedItemIds.has(itemId)) throw new KernelApiError(409, `Things 条目 ID 冲突：${table}:${row.id}`);
      return { ...row, itemId };
    });

    // 1. Add detached rows in one batch
    for (let offset = 0; offset < prepared.length; offset += 100) {
      const slice = prepared.slice(offset, offset + 100);
      await this.request('/api/av/addAttributeViewBlocks', {
        avID: bound.avId,
        srcs: slice.map(r => ({ id: r.itemId, itemID: r.itemId, isDetached: true, content: r.title })),
        ignoreDefaultFill: true,
      });
    }

    // 2. Publish id + business cells + extra + presence atomically per whole-row chunk (<= 100 patches)
    // so no row is ever visible with id populated and presence empty.
    let chunk: Array<{ itemID: string; keyID: string; value: Record<string, any> }> = [];
    const flushChunk = async () => {
      if (!chunk.length) return;
      await this.request('/api/av/batchSetAttributeViewBlockAttrs', { avID: bound.avId, values: chunk });
      chunk = [];
    };
    for (const row of prepared) {
      const rowPatches: Array<{ itemID: string; keyID: string; value: Record<string, any> }> = [
        { itemID: row.itemId, keyID: bound.keys.id, value: encodeCell('text', row.id) },
      ];
      let presencePatch: { itemID: string; keyID: string; value: Record<string, any> } | undefined;
      for (const [field, value] of Object.entries(row.cells)) {
        if (field === 'id') continue;
        const keyID = bound.keys[field];
        if (!keyID) continue;
        if (field === 'presence') presencePatch = { itemID: row.itemId, keyID, value };
        else rowPatches.push({ itemID: row.itemId, keyID, value });
      }
      if (presencePatch) rowPatches.push(presencePatch);
      if (chunk.length > 0 && chunk.length + rowPatches.length > 100) {
        await flushChunk();
      }
      chunk.push(...rowPatches);
    }
    await flushChunk();
  }

  private buildNewTaskCells(
    ws: LoadedWorkspace,
    task: Task,
    sourceIndex: number,
    newTaskItemIds: Map<string, string>,
  ): Record<string, any> {
    const binding = ws.binding!;
    const spec = getTableSpecs(binding.schemaVersion).tasks;
    const presence = definedKeys(task);
    const unresolved: Record<string, any> = {};
    const cells: Record<string, any> = {};

    const resolveRel = (table: TableName, id: string): string | undefined => {
      if (table === 'tasks') return ws.itemIds.tasks.get(id) || newTaskItemIds.get(id);
      return ws.itemIds[table].get(id);
    };

    const rowData: Record<string, any> = {
      ...task,
      sourceIndex,
      storageState: 'active',
      tagOrder: task.tags || [],
    };

    for (const column of spec.columns) {
      if (column.field === 'id' || column.field === 'extra' || column.field === 'presence') continue;
      if (column.field === 'notes') {
        if (binding.schemaVersion === 2) {
          if (task.notes) cells.notes = encodeCell('text', task.notes);
        }
        continue;
      }
      if (column.field === 'notesAssets' || column.field === 'notesDocId' || column.field === 'notesLink') {
        continue;
      }
      let value = rowData[column.field];
      if (column.relation) {
        const ids: string[] = column.multiple ? (value || []) : (value ? [value] : []);
        const targets: string[] = [];
        const missing: string[] = [];
        for (const id of ids) {
          const targetKey = column.relation === 'headings' ? `${task.projectId}:${id}` : id;
          const itemId = resolveRel(column.relation, targetKey);
          if (itemId) targets.push(itemId);
          else missing.push(id);
        }
        if (missing.length) unresolved[column.field] = column.multiple ? missing : missing[0];
        if (!targets.length) continue;
        value = targets;
      } else if (JSON_FIELDS.has(column.field)) {
        value = value === undefined ? '' : JSON.stringify(value);
      } else if (value === undefined) {
        continue;
      }
      cells[column.field] = encodeCell(column.type, value);
    }

    cells.extra = encodeCell('text', JSON.stringify({ unknown: task.goalStageId ? { goalStageId: task.goalStageId } : {}, unresolved }));
    cells.presence = encodeCell('text', JSON.stringify(presence));
    return cells;
  }

  async insertTasks(ws: LoadedWorkspace, newTasks: Task[]): Promise<void> {
    if (!newTasks.length) return;
    if (ws.mode === 'legacy') {
      const source = await this.storage.readJson(SOURCE_FILE);
      if (present(source)) throw new Error('Things 已切换到数据库模式，请重试操作');
      const existing = await this.storage.readJson('tasks.json');
      const next = [...(Array.isArray(existing) ? existing : []), ...newTasks];
      await this.storage.writeJson('tasks.json', next);
      return;
    }

    const binding = ws.binding!;
    if (binding.schemaVersion === 1 && newTasks.some(t => !!t.notes)) {
      throw new KernelApiError(400, '当前数据库为 V1 备注格式，暂不支持通过外部智能体写入非空备注；请先在 Things 设置中升级到 V2 富文本备注，或留空备注');
    }
    if (binding.schemaVersion === 2) {
      for (const t of newTasks) if (t.notes) validateKernelNotes(t.notes);
    }
    await this.assertWritable(binding);

    const newTaskItemIds = new Map<string, string>();
    for (const task of newTasks) {
      newTaskItemIds.set(task.id, deterministicItemId(binding.docId, `tasks:${task.id}`));
    }
    let nextSourceIndex = ws.maxSourceIndex.tasks + 1;
    const rows = newTasks.map(task => ({
      id: task.id,
      title: task.title,
      cells: this.buildNewTaskCells(ws, task, nextSourceIndex++, newTaskItemIds),
    }));
    await this.insertRowsAV(binding, 'tasks', rows, ws.occupiedItemIds.tasks);
    for (const row of rows) {
      const id = newTaskItemIds.get(row.id)!;
      ws.itemIds.tasks.set(row.id, id);
      ws.occupiedItemIds.tasks.add(id);
    }
    ws.maxSourceIndex.tasks = nextSourceIndex - 1;
  }

  async patchTasks(ws: LoadedWorkspace, updates: TaskPatchUpdate[]): Promise<void> {
    if (!updates.length) return;
    if (ws.mode === 'legacy') {
      const source = await this.storage.readJson(SOURCE_FILE);
      if (present(source)) throw new KernelApiError(409, 'Things 已切换到数据库模式，请重试操作');
      const [diskActive, diskArchived] = await Promise.all([
        this.storage.readJson('tasks.json'),
        this.storage.readJson('tasks-archive.json'),
      ]);
      const activeList: Task[] = Array.isArray(diskActive) ? diskActive : [];
      const archivedList: Task[] = Array.isArray(diskArchived) ? diskArchived : [];
      let activeDirty = false;
      let archiveDirty = false;
      for (const { task, moveToActive } of updates) {
        const activeIdx = activeList.findIndex(t => t.id === task.id);
        const archivedIdx = archivedList.findIndex(t => t.id === task.id);
        if (moveToActive && archivedIdx >= 0) {
          archivedList.splice(archivedIdx, 1);
          if (activeIdx >= 0) activeList[activeIdx] = task;
          else activeList.push(task);
          activeDirty = true;
          archiveDirty = true;
        } else if (activeIdx >= 0) {
          activeList[activeIdx] = task;
          activeDirty = true;
        } else if (archivedIdx >= 0) {
          archivedList[archivedIdx] = task;
          archiveDirty = true;
        }
      }
      if (activeDirty) await this.storage.writeJson('tasks.json', activeList);
      if (archiveDirty) await this.storage.writeJson('tasks-archive.json', archivedList);
      return;
    }

    const binding = ws.binding!;
    await this.assertWritable(binding);
    const bound = binding.tables.tasks;
    const spec = getTableSpecs(binding.schemaVersion).tasks;
    const columnMap = new Map(spec.columns.map(c => [c.field, c]));
    const patches: Array<{ itemID: string; keyID: string; value: Record<string, any> }> = [];

    for (const { task, changedFields, notesChanged, appendedNotes, moveToActive } of updates) {
      const meta = ws.taskMeta.get(task.id);
      if (!meta) throw new KernelApiError(404, `任务不存在：${task.id}`);
      const nextPresence = new Set(meta.presence);
      const nextExtra = copy(meta.extra);
      let extraChanged = false;

      if (notesChanged) {
        if (binding.schemaVersion === 1) {
          throw new KernelApiError(400, '当前数据库为 V1 备注格式，暂不支持通过外部智能体修改备注；请先升级到 V2 富文本备注');
        }
        if (meta.notesPending) {
          throw new KernelApiError(409, '该任务备注存在尚未完成的写入，请先在思源中刷新后再修改备注');
        }
        if (meta.hasAssets) {
          throw new KernelApiError(400, '该任务备注包含图片或附件，为保护资源不被误删，外部智能体不可直接覆盖其备注；请在思源中编辑，或仅修改其他字段');
        }
        validateKernelNotes(appendedNotes ?? task.notes ?? '');
        if (appendedNotes !== undefined && meta.hasRichNotes && meta.rawRichNotes !== undefined) {
          // Preserve existing rich Kramdown formatting when appending text to an asset-free rich note.
          const nextKramdown = meta.rawRichNotes ? `${meta.rawRichNotes}\n\n${appendedNotes}` : appendedNotes;
          patches.push({
            itemID: meta.itemId,
            keyID: bound.keys.notes,
            value: { type: 'text', text: { content: '', rich: { spec: 1, format: 'kramdown', content: nextKramdown } } },
          });
        } else {
          patches.push({
            itemID: meta.itemId,
            keyID: bound.keys.notes,
            value: { type: 'text', text: { content: task.notes || '', rich: null } },
          });
        }
        nextPresence.add('notes');
        if (nextExtra.richNotes !== undefined) {
          delete nextExtra.richNotes;
          extraChanged = true;
        }
      }

      const fieldsToWrite = new Set(changedFields);
      fieldsToWrite.add('updated');
      if (fieldsToWrite.has('tags')) fieldsToWrite.add('tagOrder');
      if (moveToActive && meta.storageState === 'archived') {
        fieldsToWrite.add('storageState');
      }

      for (const field of fieldsToWrite) {
        if (field === 'goalStageId') {
          nextExtra.unknown ||= {};
          if (task.goalStageId) {
            nextExtra.unknown.goalStageId = task.goalStageId;
            nextPresence.add(field);
          } else {
            delete nextExtra.unknown.goalStageId;
            nextPresence.delete(field);
          }
          extraChanged = true;
          continue;
        }
        if (field === 'notes') continue;
        if (field === spec.titleField) {
          patches.push({ itemID: meta.itemId, keyID: bound.keys[field], value: encodeCell('block', task.title) });
          nextPresence.add(field);
          continue;
        }
        const column = columnMap.get(field);
        if (!column) continue;
        let value: any = field === 'tagOrder'
          ? (task.tags || [])
          : field === 'storageState'
            ? 'active'
            : (task as any)[field];

        if (column.relation) {
          const ids: string[] = column.multiple ? (value || []) : (value ? [value] : []);
          const targets: string[] = [];
          const missing: string[] = [];
          for (const id of ids) {
            const targetKey = column.relation === 'headings' ? `${task.projectId}:${id}` : id;
            const targetItemId = ws.itemIds[column.relation].get(targetKey);
            if (targetItemId) targets.push(targetItemId);
            else missing.push(id);
          }
          if (missing.length) {
            nextExtra.unresolved = { ...(nextExtra.unresolved || {}), [field]: column.multiple ? missing : missing[0] };
            extraChanged = true;
          } else if (nextExtra.unresolved && own(nextExtra.unresolved, field)) {
            delete nextExtra.unresolved[field];
            extraChanged = true;
          }
          value = targets;
        } else if (JSON_FIELDS.has(field)) {
          value = value === undefined ? '' : JSON.stringify(value);
        }

        patches.push({ itemID: meta.itemId, keyID: bound.keys[field], value: encodeCell(column.type, value) });

        if (!TECHNICAL_FIELDS.has(field)) {
          if ((task as any)[field] !== undefined) nextPresence.add(field);
          else nextPresence.delete(field);
        }
      }

      if (extraChanged) {
        patches.push({ itemID: meta.itemId, keyID: bound.keys.extra, value: encodeCell('text', JSON.stringify(nextExtra)) });
      }
      patches.push({ itemID: meta.itemId, keyID: bound.keys.presence, value: encodeCell('text', JSON.stringify([...nextPresence])) });
    }

    for (let offset = 0; offset < patches.length; offset += 100) {
      await this.request('/api/av/batchSetAttributeViewBlockAttrs', {
        avID: bound.avId,
        values: patches.slice(offset, offset + 100),
      });
    }
  }

  async readDrafts() {
    const rows = await this.storage.readJson('things-plan-drafts-v1.json');
    if (rows != null && !Array.isArray(rows)) throw new KernelApiError(409, '草稿文件损坏');
    return rows || [];
  }

  async saveDrafts(rows: unknown[]) {
    await this.storage.writeJson('things-plan-drafts-v1.json', rows);
  }

  async patchGoal(ws: LoadedWorkspace, project: Project) {
    if (!ws.binding) {
      if (present(await this.storage.readJson(SOURCE_FILE))) throw new KernelApiError(409, '存储已变更');
      const rows: Project[] = await this.storage.readJson('projects.json');
      const old = rows.find(p => p.id === project.id);
      if (!old || JSON.stringify(old) !== JSON.stringify(ws.projects.find(p => p.id === project.id)))
        throw new KernelApiError(409, '项目已变化，请重读');
      await this.storage.writeJson('projects.json', rows.map(p => p.id === project.id ? project : p));
      return;
    }
    await this.assertWritable(ws.binding);
    const row = ws.projectMeta!.get(project.id)!;
    const bound = ws.binding.tables.projects;
    const extra: Record<string, any> = { ...row.extra, unknown: { ...row.extra.unknown, goal: project.goal } };
    const presence = new Set([...row.presence, 'updated']);
    if (project.goal) presence.add('goal');
    const changed = project.notes !== ws.projects.find(p => p.id === project.id)?.notes;
    if (changed) {
      if (ws.binding.schemaVersion !== 2) throw new KernelApiError(400, '请先升级到 V2 富文本备注');
      if (extra.richNotes?.pending || row.cells.notesAssets?.mAsset?.length)
        throw new KernelApiError(409, '备注正在保存或含附件，请在思源中编辑');
      validateKernelNotes(project.notes);
      delete extra.richNotes;
      presence.add('notes');
    }
    const values = {
      ...(changed ? { notes: { type: 'text', text: { content: project.notes, rich: null } } } : {}),
      extra: encodeCell('text', JSON.stringify(extra)),
      presence: encodeCell('text', JSON.stringify([...presence])),
      updated: encodeCell(getTableSpecs(ws.binding.schemaVersion).projects.columns.find(c => c.field === 'updated')!.type, project.updated),
    };
    await this.request('/api/av/batchSetAttributeViewBlockAttrs', {
      avID: bound.avId,
      values: Object.entries(values).map(([field, value]) => ({ itemID: row.itemId, keyID: bound.keys[field], value })),
    });
  }

  async insertProject(ws: LoadedWorkspace, project: Project): Promise<void> {
    if (ws.mode === 'legacy') {
      const source = await this.storage.readJson(SOURCE_FILE);
      if (present(source)) throw new Error('Things 已切换到数据库模式，请重试操作');
      const existing = await this.storage.readJson('projects.json');
      await this.storage.writeJson('projects.json', [...(Array.isArray(existing) ? existing : []), project]);
      return;
    }

    const binding = ws.binding!;
    if (binding.schemaVersion === 1 && project.notes) {
      throw new KernelApiError(400, '当前数据库为 V1 备注格式，暂不支持通过外部智能体写入非空项目备注');
    }
    if (binding.schemaVersion === 2 && project.notes) {
      validateKernelNotes(project.notes);
    }
    await this.assertWritable(binding);

    const spec = getTableSpecs(binding.schemaVersion).projects;
    const presence = definedKeys(project);
    const cells: Record<string, any> = {};
    const unresolved: Record<string, any> = {};
    const rowData: Record<string, any> = { ...project, sourceIndex: ws.maxSourceIndex.projects + 1 };
    delete rowData.headings;

    for (const column of spec.columns) {
      if (column.field === 'id' || column.field === 'extra' || column.field === 'presence') continue;
      if (column.field === 'notes') {
        if (binding.schemaVersion === 2 && project.notes) cells.notes = encodeCell('text', project.notes);
        continue;
      }
      if (column.field === 'notesAssets' || column.field === 'notesDocId' || column.field === 'notesLink') continue;
      let value = rowData[column.field];
      if (column.relation) {
        if (!value) continue;
        const targetItemId = ws.itemIds[column.relation].get(value);
        if (targetItemId) value = [targetItemId];
        else { unresolved[column.field] = value; continue; }
      } else if (JSON_FIELDS.has(column.field)) {
        if (value === undefined) continue;
        value = JSON.stringify(value);
      } else if (value === undefined) {
        continue;
      }
      cells[column.field] = encodeCell(column.type, value);
    }
    cells.extra = encodeCell('text', JSON.stringify({ unknown: {}, unresolved }));
    cells.presence = encodeCell('text', JSON.stringify(presence));

    await this.insertRowsAV(binding, 'projects', [{ id: project.id, title: project.name, cells }], ws.occupiedItemIds.projects);
    const projItemId = deterministicItemId(binding.docId, `projects:${project.id}`);
    ws.itemIds.projects.set(project.id, projItemId);
    ws.occupiedItemIds.projects.add(projItemId);
    ws.maxSourceIndex.projects += 1;
  }

  async insertTag(ws: LoadedWorkspace, tag: Tag): Promise<void> {
    if (ws.mode === 'legacy') {
      const source = await this.storage.readJson(SOURCE_FILE);
      if (present(source)) throw new Error('Things 已切换到数据库模式，请重试操作');
      const existing = await this.storage.readJson('tags.json');
      await this.storage.writeJson('tags.json', [...(Array.isArray(existing) ? existing : []), tag]);
      return;
    }

    const binding = ws.binding!;
    await this.assertWritable(binding);

    const spec = getTableSpecs(binding.schemaVersion).tags;
    const presence = definedKeys(tag);
    const cells: Record<string, any> = {};
    const unresolved: Record<string, any> = {};
    const rowData: Record<string, any> = { ...tag, sourceIndex: ws.maxSourceIndex.tags + 1 };

    for (const column of spec.columns) {
      if (column.field === 'id' || column.field === 'extra' || column.field === 'presence') continue;
      let value = rowData[column.field];
      if (column.relation) {
        if (!value) continue;
        const targetItemId = ws.itemIds[column.relation].get(value);
        if (targetItemId) value = [targetItemId];
        else { unresolved[column.field] = value; continue; }
      } else if (JSON_FIELDS.has(column.field)) {
        if (value === undefined) continue;
        value = JSON.stringify(value);
      } else if (value === undefined) {
        continue;
      }
      cells[column.field] = encodeCell(column.type, value);
    }
    cells.extra = encodeCell('text', JSON.stringify({ unknown: {}, unresolved }));
    cells.presence = encodeCell('text', JSON.stringify(presence));

    await this.insertRowsAV(binding, 'tags', [{ id: tag.id, title: tag.name, cells }], ws.occupiedItemIds.tags);
    const tagItemId = deterministicItemId(binding.docId, `tags:${tag.id}`);
    ws.itemIds.tags.set(tag.id, tagItemId);
    ws.occupiedItemIds.tags.add(tagItemId);
    ws.maxSourceIndex.tags += 1;
  }
}
