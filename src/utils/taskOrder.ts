import { hasStartDateArrived } from './date.ts';

export interface OrderedTask {
  id: string;
  order: number;
  created: number;
  status?: string;
  startDate?: number;
  deadline?: number;
}
export interface TaskDropPosition { id: string; toIndex: number; beforeId?: string | null }
export interface OrderPatch { id: string; changes: { order: number } }

/** Assign the prepared parent's initial rank before its first insert. Keep its group identity and checklist ranks. */
export function placeCreatedTask<T extends OrderedTask>(
  items: readonly T[], slotIndex: number, preparedGroup: readonly T[], bucket?: (task: T) => string,
): OrderPatch[] {
  const parent = preparedGroup[0];
  if (!parent) throw new Error('缺少待创建的主任务');
  const slot = Math.max(0, Math.min(items.length, Math.trunc(slotIndex)));
  const category = bucket?.(parent);
  const peers: T[] = [];
  let position = 0;
  items.forEach((item, index) => {
    if (bucket && bucket(item) !== category) return;
    if (index < slot) position++;
    peers.push(item);
  });
  if (!peers.length) return [];

  // Usually both neighbours stay fixed. When there is no representable gap, free space on
  // the side requiring fewer existing rows to change and leave all other ranks untouched.
  function fit(start: number, end: number): OrderPatch[] | undefined {
    const left = peers[start - 1]?.order, right = peers[end]?.order;
    if (left !== undefined && right !== undefined && left >= right) return;
    const count = end - start + 1;
    const outerStep = Math.max(1, Math.abs(left ?? right ?? 0) * Number.EPSILON);
    const patches: OrderPatch[] = [];
    let previous = left ?? -Infinity;
    let parentRank = 0;
    for (let offset = 0; offset < count; offset++) {
      let rank: number;
      if (right === undefined) rank = (left ?? -1) + outerStep * (offset + 1);
      else if (left === undefined) rank = right - outerStep * (count - offset);
      else {
        const fraction = (offset + 1) / (count + 1);
        const span = right - left;
        rank = Number.isFinite(span) ? left + span * fraction : left * (1 - fraction) + right * fraction;
      }
      if (!Number.isFinite(rank) || rank <= previous || (right !== undefined && rank >= right)) return;
      previous = rank;
      const index = start + offset;
      if (index === position) parentRank = rank;
      else {
        const peer = peers[index < position ? index : index - 1];
        if (rank !== peer.order) patches.push({ id: peer.id, changes: { order: rank } });
      }
    }
    parent.order = parentRank;
    return patches;
  }

  const ordered = peers.every((item, i) => Number.isFinite(item.order) && (!i || peers[i - 1].order <= item.order));
  if (ordered) {
    for (let size = 0; size <= Math.max(position, peers.length - position); size++) {
      const after = position + size <= peers.length && fit(position, position + size);
      if (after) return after;
      const before = size > 0 && position >= size && fit(position - size, position);
      if (before) return before;
    }
  }
  // Invalid historical ranks or exhausted numeric bounds. Both ends are open for this bucket.
  return fit(0, peers.length)!;
}

/** Keep date categories intact, but manual order must win within the same category. */
export function taskDateBucket(task: OrderedTask, now = Date.now()): string {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  const isToday = (value?: number) => !!value && value >= start.getTime() && value <= end.getTime();
  const active = hasStartDateArrived(task.startDate, now) || isToday(task.deadline);
  const date = task.startDate ? new Date(task.startDate) : undefined;
  const tonight = isToday(task.startDate) && date?.getHours() === 18 && date.getMinutes() === 0;
  const status = task.status === 'done' ? '1' : '0';
  if (active && !tonight) return `${status}:0`;
  if (tonight) return `${status}:1`;
  if (active) return `${status}:2`;
  const timestamp = task.startDate || task.deadline;
  return timestamp ? `${status}:3:${timestamp}` : `${status}:4`;
}

export function sortByTaskDateBuckets<T extends OrderedTask>(items: T[], now = Date.now()): T[] {
  const buckets = new Map(items.map(item => [item.id, taskDateBucket(item, now)]));
  return [...items].sort((a, b) => {
    const ka = buckets.get(a.id)!, kb = buckets.get(b.id)!;
    const category = ka.slice(0, 3).localeCompare(kb.slice(0, 3));
    if (category) return category;
    if (ka !== kb) return Number(ka.slice(4)) - Number(kb.slice(4));
    return a.order - b.order || b.created - a.created;
  });
}

/** Resolve against the current IDs, not an index captured before an asynchronous refresh. */
export function movedTaskIds<T extends { id: string }>(items: T[], drop: TaskDropPosition): string[] {
  const ids = items.map(item => item.id);
  if (!ids.includes(drop.id)) throw new Error('拖动的任务已移走或删除，请刷新后重试');
  const remaining = ids.filter(id => id !== drop.id);
  let position = Math.max(0, Math.min(remaining.length, drop.toIndex));
  if (drop.beforeId !== undefined) {
    position = drop.beforeId === null ? remaining.length : remaining.indexOf(drop.beforeId);
    if (position < 0) throw new Error('拖动的目标位置已变化，请重新拖动');
  }
  remaining.splice(position, 0, drop.id);
  return remaining;
}

/** One changed rank normally; rebalance only the affected group if old ranks cannot represent the move. */
export function planTaskOrder<T extends OrderedTask>(items: T[], drop: TaskDropPosition, bucket?: (task: T) => string): OrderPatch[] {
  const nextIds = movedTaskIds(items, drop);
  if (nextIds.every((id, index) => items[index].id === id)) return [];
  const byId = new Map(items.map(item => [item.id, item]));
  const moved = byId.get(drop.id)!;
  if (bucket && nextIds.some((id, index) => bucket(byId.get(id)!) !== bucket(items[index]))) {
    throw new Error('此列表按日期分类，请在同一日期类别内排序；任务日期未修改');
  }
  const peers = bucket ? items.filter(item => bucket(item) === bucket(moved)) : items;
  const peerIds = new Set(peers.map(item => item.id));
  const next = nextIds.filter(id => peerIds.has(id)).map(id => byId.get(id)!);
  const position = next.findIndex(item => item.id === moved.id);
  const previous = next[position - 1]?.order, following = next[position + 1]?.order;
  const ordered = peers.every((item, index) => Number.isFinite(item.order) && (!index || item.order > peers[index - 1].order));
  let rank = previous === undefined ? (following ?? 1) - 1 : following === undefined ? previous + 1 : previous / 2 + following / 2;
  if (ordered && Number.isFinite(rank) && (previous === undefined || rank > previous) && (following === undefined || rank < following)) {
    return [{ id: moved.id, changes: { order: rank } }];
  }
  return next.flatMap((item, index) => item.order === index ? [] : [{ id: item.id, changes: { order: index } }]);
}

export function dragInsertionIndex(positions: Array<{ id: string; centerY: number }>, id: string, centerY: number): number {
  const peers = positions.filter(item => item.id !== id);
  const before = peers.findIndex(item => centerY < item.centerY);
  return before < 0 ? peers.length : before;
}

export function acceptsGroupDrop(rect: { top: number; bottom: number; left: number; right: number }, x: number, y: number, otherTarget: boolean): boolean {
  return !otherTarget && x >= rect.left && x <= rect.right && y >= rect.top - 24 && y <= rect.bottom + 24;
}
