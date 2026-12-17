type OrderedHeading = { id: string; order: number };
export type ProjectGroupDropPosition = "before" | "after";

/**
 * 生成项目详情的完整可排序分组序列。
 * 特殊 id "none" 代表虚拟未分组，未指定位置时与新建项目一致，显示在最前。
 */
export function normalizeProjectGroupOrder(headings: OrderedHeading[], storedOrder?: string[]): string[] {
  const headingIds = [...headings].sort((a, b) => a.order - b.order).map((heading) => heading.id);
  const validIds = new Set([...headingIds, "none"]);
  const normalized = (storedOrder || [])
    .filter((id, index, all) => validIds.has(id) && all.indexOf(id) === index);

  for (const id of headingIds) {
    if (!normalized.includes(id)) normalized.push(id);
  }
  if (!normalized.includes("none")) normalized.unshift("none");
  return normalized;
}

/** 按明确落点移动项目分组；用于标题行和包含任务的整块分组拖放。 */
export function moveProjectGroup(
  order: string[],
  draggedId: string,
  targetId: string,
  position: ProjectGroupDropPosition,
): string[] {
  if (draggedId === targetId || !order.includes(draggedId) || !order.includes(targetId)) return [...order];

  const next = order.filter((id) => id !== draggedId);
  const targetIndex = next.indexOf(targetId);
  next.splice(targetIndex + (position === "after" ? 1 : 0), 0, draggedId);
  return next;
}

type ProjectRow = { id: string; status: string; order: number; created: number };

export function compareProjectRows(a: ProjectRow, b: ProjectRow) {
  return Number(a.status === 'done') - Number(b.status === 'done') ||
    a.order - b.order || b.created - a.created || a.id.localeCompare(b.id);
}

export function completionRank(order: number, lastDoneOrder?: number) {
  if (lastDoneOrder === undefined || order > lastDoneOrder) return undefined;
  return lastDoneOrder + Math.max(1, Math.abs(lastDoneOrder) * Number.EPSILON);
}
