import type { Plugin } from 'siyuan';
import type { StoreEvent } from '@/types';
import { saveFiles } from '../storage/bridge.ts';
import { applyStatePatch, copyState, dependsOnFailedCreation, diffState, rebaseCanonicalPatches, rebaseFailedPatch, type CollectionState, type StatePatch } from './optimisticState.ts';

type Listener = (event: StoreEvent) => void;

/** Both snapshots have already passed through JSON persistence normalization. */
function sameSnapshot(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((value, i) => sameSnapshot(value, b[i]));
  }
  if (Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) && sameSnapshot(a[key], b[key]));
}

/** The injected data port selects legacy files or the native database. */
export abstract class BaseStore<T extends { id: string }> {
  protected plugin: Plugin;
  protected fileName: string;
  protected items: Map<string, T> = new Map();
  protected listeners: Set<Listener> = new Set();
  private committed?: CollectionState;
  private visible?: CollectionState;
  private pending: StatePatch[] = [];
  private invalidated = new WeakSet<StatePatch>();
  private operations: Promise<unknown> = Promise.resolve();
  protected collectionsLoaded = false;

  get hasPendingWrites(): boolean { return this.pending.length > 0; }

  constructor(plugin: Plugin, fileName: string) {
    this.plugin = plugin;
    this.fileName = fileName;
  }

  async load(): Promise<void> {
    return this.enqueue(async () => {
      this.collectionsLoaded = false;
      this.committed = await this.readCollections();
      this.publishPending(this.committed);
      this.collectionsLoaded = true;
    });
  }

  protected collectionFiles(): string[] { return [this.fileName]; }
  protected captureCollections(): CollectionState { return { [this.fileName]: copyState(Array.from(this.items.values())) }; }
  protected validateCollections(state: CollectionState): void { this.readCollection(state[this.fileName], this.fileName); }
  protected publishCollections(state: CollectionState): void { this.items = this.readCollection(state[this.fileName], this.fileName); }

  private async readCollections(): Promise<CollectionState> {
    const entries = await Promise.all(this.collectionFiles().map(async name => {
      const value = await this.plugin.loadData(name);
      return [name, value == null || value === '' ? [] : value] as const;
    }));
    const state = Object.fromEntries(entries) as CollectionState;
    this.validateCollections(state);
    return copyState(state);
  }

  private enqueue<R>(operation: () => Promise<R>): Promise<R> {
    const result = this.operations.then(operation);
    this.operations = result.catch(() => {});
    return result;
  }

  private publishPending(freshReadback?: CollectionState): void {
    let state = this.committed!;
    for (const pending of this.pending) if (!this.invalidated.has(pending)) state = applyStatePatch(state, pending, false);
    const previous = this.visible;
    const changed = !sameSnapshot(previous, state);
    if (!this.pending.length && state === freshReadback && previous && !changed) {
      // Keep the equivalent private baseline. The fresh read is now exclusively
      // owned by the mutable view, including when load discards unsaved direct edits.
      this.committed = previous;
      this.publishCollections(state);
    } else {
      this.visible = state;
      this.publishCollections(copyState(state));
    }
    if (changed) this.emit({ type: 'change', ids: [] });
  }

  protected readCollection(data: unknown, fileName: string): Map<string, T> {
    if (data == null || data === '') return new Map();
    if (!Array.isArray(data)) throw new Error('Invalid Things collection: ' + fileName);
    const items = new Map<string, T>();
    for (const item of data) {
      if (!item || typeof item.id !== 'string' || !item.id.trim() || items.has(item.id)) {
        throw new Error('Invalid or duplicate Things ID: ' + fileName);
      }
      items.set(item.id, item);
    }
    return items;
  }

  async save(explicit?: Array<{ id: string; fields: string[] }>): Promise<void> {
    await this.persist(explicit);
  }

  /** Remove active rows and append their recovery batch against the last optimistic snapshot. */
  protected async saveRemovalBatch(ids: ReadonlySet<string>, destination: string, batch: { id: string }): Promise<void> {
    const previous = this.visible;
    if (!this.collectionsLoaded || !previous) return this.save();
    const removed: StatePatch[string] = [];
    const remaining = previous[this.fileName].filter(row => {
      if (!ids.has(row.id)) return true;
      removed.push({ id: row.id, before: copyState(row) });
      return false;
    });
    if (removed.length !== ids.size) return this.save();
    // Detached patches may be rebased as earlier writes return native metadata.
    const patch = { [this.fileName]: removed, [destination]: [{ id: batch.id, after: copyState(batch) }] };
    const next = { ...previous, [this.fileName]: remaining, [destination]: [...previous[destination], copyState(batch)] };
    await this.persistPatch(previous, next, patch);
  }

  private async persist(explicit?: Array<{ id: string; fields: string[] }>): Promise<CollectionState> {
    const next = this.captureCollections();
    const previous = this.visible || Object.fromEntries(this.collectionFiles().map(name => [name, []]));
    const patch = diffState(previous, next);
    // Preserve explicit clears while a predecessor may still supply native metadata.
    // A value can equal the optimistic display yet differ from its eventual readback.
    if (this.pending.length) for (const intent of explicit || []) {
      const before = previous[this.fileName]?.find(row => row.id === intent.id);
      const after = next[this.fileName]?.find(row => row.id === intent.id);
      if (!before || !after) continue;
      const rows = patch[this.fileName] ||= [];
      let row = rows.find(item => item.id === intent.id);
      if (!row) { row = { id: intent.id, fields: {} }; rows.push(row); }
      if (!row.fields) continue;
      for (const key of intent.fields) {
        const value = (source: Record<string, any>) => Object.prototype.hasOwnProperty.call(source, key)
          ? { present: true, value: copyState(source[key]) } : { present: false };
        row.fields[key] ||= { before: value(before), after: value(after) };
      }
    }
    return this.persistPatch(previous, next, patch);
  }

  private persistPatch(previous: CollectionState, next: CollectionState, patch: StatePatch): Promise<CollectionState> {
    if (!Object.keys(patch).length) return this.enqueue(async () => this.committed || next);
    this.pending.push(patch);
    this.visible = next;
    const writing = this.enqueue(async () => {
      let written: CollectionState | undefined;
      let readback: CollectionState | undefined;
      try {
        if (this.invalidated.has(patch)) throw new Error('这条记录的创建未成功，关联操作已取消；未覆盖后续编辑。');
        this.committed ||= await this.readCollections();
        const desired = applyStatePatch(this.committed, patch, true);
        this.validateCollections(desired);
        const files = Object.fromEntries(Object.keys(patch).map(name => [name, desired[name]]));
        if (Object.keys(files).length === 1) {
          const [name, data] = Object.entries(files)[0];
          await this.plugin.saveData(name, data);
        } else await saveFiles(this.plugin, files);
        written = desired;
        readback = await this.readCollections();
        this.committed = readback;
        rebaseCanonicalPatches(this.pending.filter(item => item !== patch), desired, this.committed, patch);
      } catch (error) {
        try { this.committed = await this.readCollections(); }
        catch { this.committed = written || this.committed || previous; }
        for (const pending of this.pending) if (pending !== patch) {
          if (dependsOnFailedCreation(pending, patch, this.committed!)) this.invalidated.add(pending);
          rebaseFailedPatch(pending, patch, this.committed!);
        }
        throw error;
      } finally {
        this.pending = this.pending.filter(item => item !== patch);
        this.publishPending(readback);
      }
      return this.committed!;
    });
    // Register the write first so a synchronous listener cannot overtake it.
    this.emit({ type: 'change', ids: Object.values(patch).flatMap(rows => rows.map(row => row.id)) });
    return writing;
  }

  getAll(): T[] { return Array.from(this.items.values()); }
  get(id: string): T | undefined { return this.items.get(id); }
  get count(): number { return this.items.size; }

  async add(item: T): Promise<void> {
    this.items.set(item.id, item);
    await this.save();
    this.emit({ type: 'add', ids: [item.id] });
  }

  async update(item: T, fields?: string[]): Promise<T | undefined> {
    this.items.set(item.id, item);
    const committed = await this.persist(fields ? [{ id: item.id, fields }] : undefined);
    this.emit({ type: 'update', ids: [item.id] });
    const confirmed = committed[this.fileName]?.find(row => row.id === item.id);
    return confirmed ? copyState(confirmed as T) : undefined;
  }

  async delete(id: string): Promise<void> {
    this.items.delete(id);
    await this.save();
    this.emit({ type: 'delete', ids: [id] });
  }

  async batch(fn: () => void, explicit?: Array<{ id: string; fields: string[] }>): Promise<void> {
    fn();
    await this.save(explicit);
    this.emit({ type: 'change', ids: [] });
  }

  on(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  protected emit(event: StoreEvent): void {
    for (const listener of this.listeners) {
      try { listener(event); } catch (error) { console.error('[Things] Store listener error:', error); }
    }
  }

  async clear(): Promise<void> {
    this.items.clear();
    await this.save();
    this.emit({ type: 'change', ids: [] });
  }
}
