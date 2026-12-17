import type { Area, Project, Tag, Task, ViewType } from "@/types";

export const TAG_FILTERABLE_VIEWS: ReadonlySet<ViewType> = new Set([
  "inbox",
  "today",
  "upcoming",
  "anytime",
  "someday",
  "log",
]);

export type ViewFilterKind = "project" | "area" | "tag";

export interface ViewFilterOption {
  key: string;
  kind: ViewFilterKind;
  id: string;
  name: string;
  color?: string;
}

export interface ViewFilterSources {
  projects: readonly Project[];
  areas: readonly Area[];
  tags: readonly Tag[];
}

export interface ViewFilterCreatePreset {
  tags?: string[];
  projectId?: string;
  areaId?: string;
}

/** 判断视图是否支持顶部的分类胶囊筛选栏。 */
export function isTagFilterableView(view: ViewType): boolean {
  return TAG_FILTERABLE_VIEWS.has(view);
}

export function makeViewFilterKey(kind: ViewFilterKind, id: string): string {
  return `${kind}:${id}`;
}

export function parseViewFilterKey(
  key: string | undefined,
): { kind: ViewFilterKind; id: string } | null {
  if (!key) return null;
  const sep = key.indexOf(":");
  if (sep <= 0 || sep === key.length - 1) return null;
  const kind = key.slice(0, sep);
  const id = key.slice(sep + 1);
  if (kind !== "project" && kind !== "area" && kind !== "tag") return null;
  return { kind, id };
}

/**
 * 提取当前视图任务实际使用的标签，并按侧边栏标签树顺序排列。
 * 仅返回在当前任务集中至少出现一次、且在标签库中存在的标签。
 */
export function collectViewFilterTags(
  tasks: readonly Task[],
  allTags: readonly Tag[],
): Tag[] {
  const usedIds = new Set<string>();
  for (const task of tasks) {
    for (const tagId of task.tags || []) {
      usedIds.add(tagId);
    }
  }
  if (usedIds.size === 0 || allTags.length === 0) return [];

  const byId = new Map<string, Tag>();
  for (const tag of allTags) byId.set(tag.id, tag);

  const children = new Map<string, Tag[]>();
  for (const tag of allTags) {
    const parentKey =
      tag.parentId && tag.parentId !== tag.id && byId.has(tag.parentId)
        ? tag.parentId
        : "";
    const list = children.get(parentKey);
    if (list) list.push(tag);
    else children.set(parentKey, [tag]);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.order - b.order);
  }

  const ordered: Tag[] = [];
  const visited = new Set<string>();
  const walk = (parentKey: string) => {
    for (const tag of children.get(parentKey) || []) {
      if (visited.has(tag.id)) continue;
      visited.add(tag.id);
      if (usedIds.has(tag.id)) ordered.push(tag);
      walk(tag.id);
    }
  };
  walk("");

  // 兜底：存在循环父级引用时仍保证已使用标签不丢失。
  for (const tag of allTags) {
    if (!visited.has(tag.id) && usedIds.has(tag.id)) {
      visited.add(tag.id);
      ordered.push(tag);
    }
  }

  return ordered;
}

/**
 * 提取当前视图任务实际涉及的分类胶囊（项目 → 区域 → 标签）。
 *
 * 区域规则：
 * - 只要区域存在直属任务（未归属项目）就展示该区域胶囊；
 * - 若区域仅通过其下项目出现，仅当该区域下有 >= 2 个不同项目在当前视图出现时才额外展示汇总区域胶囊，
 *   避免单项目场景下出现与项目胶囊完全重复的筛选结果。
 */
export function collectViewFilterOptions(
  tasks: readonly Task[],
  sources: ViewFilterSources,
): ViewFilterOption[] {
  if (tasks.length === 0) return [];

  const projectById = new Map<string, Project>();
  for (const project of sources.projects) projectById.set(project.id, project);

  const areaById = new Map<string, Area>();
  for (const area of sources.areas) areaById.set(area.id, area);

  const usedProjectIds = new Set<string>();
  const directAreaIds = new Set<string>();
  const areaProjectsInView = new Map<string, Set<string>>();

  for (const task of tasks) {
    const project = task.projectId ? projectById.get(task.projectId) : undefined;
    if (project) {
      usedProjectIds.add(project.id);
      if (project.areaId && areaById.has(project.areaId)) {
        let projectSet = areaProjectsInView.get(project.areaId);
        if (!projectSet) {
          projectSet = new Set<string>();
          areaProjectsInView.set(project.areaId, projectSet);
        }
        projectSet.add(project.id);
      }
    } else if (task.areaId && areaById.has(task.areaId)) {
      directAreaIds.add(task.areaId);
    }
  }

  const projectOptions: ViewFilterOption[] = [...usedProjectIds]
    .map((id) => projectById.get(id)!)
    .sort((a, b) => a.order - b.order)
    .map((project) => ({
      key: makeViewFilterKey("project", project.id),
      kind: "project",
      id: project.id,
      name: project.name,
    }));

  const includedAreaIds = new Set<string>(directAreaIds);
  for (const [areaId, projectIds] of areaProjectsInView) {
    if (projectIds.size >= 2) includedAreaIds.add(areaId);
  }

  const areaOptions: ViewFilterOption[] = [...includedAreaIds]
    .map((id) => areaById.get(id)!)
    .sort((a, b) => a.order - b.order)
    .map((area) => ({
      key: makeViewFilterKey("area", area.id),
      kind: "area",
      id: area.id,
      name: area.name,
    }));

  const tagOptions: ViewFilterOption[] = collectViewFilterTags(tasks, sources.tags).map((tag) => ({
    key: makeViewFilterKey("tag", tag.id),
    kind: "tag",
    id: tag.id,
    name: tag.name,
    color: tag.color,
  }));

  return [...projectOptions, ...areaOptions, ...tagOptions];
}

/** 若当前选中标签已不在视图可用标签列表中，自动回退为全部（undefined）。 */
export function resolveSelectedViewTagId(
  selectedTagId: string | undefined,
  availableTags: readonly Tag[],
): string | undefined {
  if (!selectedTagId) return undefined;
  return availableTags.some((tag) => tag.id === selectedTagId) ? selectedTagId : undefined;
}

/** 若当前选中分类已不在视图可用分类列表中，自动回退为全部（undefined）。 */
export function resolveSelectedViewFilterKey(
  selectedKey: string | undefined,
  availableOptions: readonly ViewFilterOption[],
): string | undefined {
  if (!selectedKey) return undefined;
  return availableOptions.some((option) => option.key === selectedKey) ? selectedKey : undefined;
}

/** 单选标签筛选切换：再次点击已选标签则切回「全部」。 */
export function toggleViewTagSelection(
  currentTagId: string | undefined,
  clickedTagId: string | undefined,
): string | undefined {
  if (!clickedTagId || currentTagId === clickedTagId) return undefined;
  return clickedTagId;
}

/** 单选分类筛选切换：再次点击已选项则切回「全部」。 */
export function toggleViewFilterSelection(
  currentKey: string | undefined,
  clickedKey: string | undefined,
): string | undefined {
  if (!clickedKey || currentKey === clickedKey) return undefined;
  return clickedKey;
}

/** 按单选标签过滤任务列表；未选择标签时返回原集合副本。 */
export function filterTasksByTag(
  tasks: readonly Task[],
  selectedTagId?: string,
): Task[] {
  if (!selectedTagId) return [...tasks];
  return tasks.filter((task) => (task.tags || []).includes(selectedTagId));
}

/** 按单选分类（项目 / 区域 / 标签）过滤任务列表；未选择时返回原集合副本。 */
export function filterTasksByViewOption(
  tasks: readonly Task[],
  selectedKey: string | undefined,
  projects: readonly Project[],
): Task[] {
  const parsed = parseViewFilterKey(selectedKey);
  if (!parsed) return [...tasks];

  if (parsed.kind === "project") {
    return tasks.filter((task) => task.projectId === parsed.id);
  }

  if (parsed.kind === "area") {
    const projectById = new Map<string, Project>();
    for (const project of projects) projectById.set(project.id, project);
    return tasks.filter((task) => {
      const project = task.projectId ? projectById.get(task.projectId) : undefined;
      if (project) return project.areaId === parsed.id;
      return task.areaId === parsed.id;
    });
  }

  return tasks.filter((task) => (task.tags || []).includes(parsed.id));
}

/** 根据当前视图与选中分类胶囊推导新建任务默认继承的归属/标签。 */
export function getViewFilterCreatePreset(
  view: ViewType,
  selectedKey: string | undefined,
): ViewFilterCreatePreset {
  if (!isTagFilterableView(view) || view === "log") return {};
  const parsed = parseViewFilterKey(selectedKey);
  if (!parsed) return {};

  if (parsed.kind === "tag") return { tags: [parsed.id] };
  if (view === "inbox") return {};
  if (parsed.kind === "project") return { projectId: parsed.id };
  if (parsed.kind === "area") return { areaId: parsed.id };
  return {};
}
