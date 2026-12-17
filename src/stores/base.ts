import type { Plugin } from 'siyuan';
import type { StoreEvent } from '@/types';
import { STORAGE_BRIDGE, saveFiles } from '../storage/bridge.ts';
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

  private publishPending(freshReadback?: CollectionState, emitChange = true): boolean {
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
    if (changed && emitChange) this.emit({ type: 'change', ids: [] });
    return changed;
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

  private buildPatch(explicit?: Array<{ id: string; fields: string[] }>): { previous: CollectionState; next: CollectionState; patch: StatePatch } {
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
    return { previous, next, patch };
  }

  private async persist(explicit?: Array<{ id: string; fields: string[] }>): Promise<CollectionState> {
    const { previous, next, patch } = this.buildPatch(explicit);
    return this.persistPatch(previous, next, patch);
  }

  /**
   * 原子多 Store 乐观事务：同帧同步提交多个 Store 的内存变更并立即广播，
   * 在各参与 Store 的写队列交汇后合并为单次 saveFiles() 落盘，失败时统一回滚。
   */
  static runTransaction(
    plugin: Plugin,
    entries: Array<{ store: BaseStore<any>; mutate: () => void; explicit?: Array<{ id: string; fields: string[] }> }>,
  ): Promise<void> {
    type Staged = {
      store: BaseStore<any>;
      previous: CollectionState;
      next: CollectionState;
      patch: StatePatch;
      readback?: CollectionState;
    };
    const active: Staged[] = [];
    const seenStores = new Set<BaseStore<any>>();
    for (const entry of entries) {
      if (seenStores.has(entry.store)) throw new Error('Duplicate store in atomic transaction');
      seenStores.add(entry.store);
      entry.mutate();
      const { previous, next, patch } = entry.store.buildPatch(entry.explicit);
      if (Object.keys(patch).length) {
        active.push({ store: entry.store, previous, next, patch });
      }
    }
    if (!active.length) return Promise.resolve();
    if (active.length === 1) {
      const only = active[0];
      return only.store.persistPatch(only.previous, only.next, only.patch).then(() => {});
    }

    // Stage optimistic state synchronously before linking queues and notifying subscribers.
    for (const item of active) {
      item.store.pending.push(item.patch);
      item.store.visible = item.next;
    }

    // Link all participating store queues via a strict DAG barrier (deadlock-free).
    const prior = active.map(item => item.store.operations.catch(() => {}));
    const run = Promise.all(prior).then(async () => {
      let writtenAll = false;
      const prepared: Array<{ item: Staged; desired: CollectionState }> = [];
      try {
        const hasBridge = !!(plugin as any)[STORAGE_BRIDGE];
        await Promise.all(active.map(async item => {
          if (!item.store.committed || hasBridge) {
            item.store.committed = await item.store.readCollections();
          }
        }));
        const mergedFiles: Record<string, any[]> = {};
        for (const item of active) {
          if (item.store.invalidated.has(item.patch)) {
            throw new Error('这条记录的创建未成功，关联操作已取消；未覆盖后续编辑。');
          }
          const desired = applyStatePatch(item.store.committed!, item.patch, true);
          item.store.validateCollections(desired);
          prepared.push({ item, desired });
          for (const name of Object.keys(item.patch)) {
            mergedFiles[name] = desired[name];
          }
        }
        await saveFiles(plugin, mergedFiles);
        writtenAll = true;
        await Promise.all(prepared.map(async ({ item, desired }) => {
          const readback = await item.store.readCollections();
          item.store.committed = readback;
          rebaseCanonicalPatches(item.store.pending.filter(p => p !== item.patch), desired, readback, item.patch);
          item.readback = readback;
        }));
      } catch (error) {
        await Promise.all(active.map(async item => {
          const desired = prepared.find(entry => entry.item === item)?.desired;
          try { item.store.committed = await item.store.readCollections(); }
          catch { item.store.committed = (writtenAll ? desired : undefined) || item.store.committed || item.previous; }
          for (const pending of item.store.pending) if (pending !== item.patch) {
            if (dependsOnFailedCreation(pending, item.patch, item.store.committed!)) item.store.invalidated.add(pending);
            rebaseFailedPatch(pending, item.patch, item.store.committed!);
          }
        }));
        throw error;
      } finally {
        // Clear pending and publish ALL stores before emitting change notifications so
        // cross-store subscribers never observe torn rollback state or stale hasPendingWrites.
        const changedStores: BaseStore<any>[] = [];
        for (const item of active) {
          item.store.pending = item.store.pending.filter(p => p !== item.patch);
          if (item.store.publishPending(item.readback, false)) {
            changedStores.push(item.store);
          }
        }
        for (const store of changedStores) {
          store.emit({ type: 'change', ids: [] });
        }
      }
    });
    const tail = run.catch(() => {});
    for (const item of active) item.store.operations = tail;
    for (const item of active) {
      item.store.emit({ type: 'change', ids: Object.values(item.patch).flatMap(rows => rows.map(row => row.id)) });
    }
    return run;
  }

  /** 仅从内存移除一条记录（供多 Store 原子事务内部调用，不单独落盘）。 */
  deleteLocally(id: string): void {
    this.items.delete(id);
  }

  /** 仅从内存清空集合（供多 Store 原子事务内部调用，不单独落盘）。 */
  clearLocally(): void {
    this.items.clear();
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
