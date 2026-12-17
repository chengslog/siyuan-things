import type { Plugin } from 'siyuan';
import { BaseStore } from './base.ts';
import type { TaskStore } from './taskStore.ts';
import type { ProjectStore } from './projectStore.ts';
import type { AreaStore } from './areaStore.ts';
import type { TagStore } from './tagStore.ts';

export interface CascadeStores {
  plugin: Plugin;
  tasks: TaskStore;
  projects: ProjectStore;
  areas: AreaStore;
  tags: TagStore;
}

/** 原子删除项目并解绑其下任务：单次多集合事务 + 同帧乐观生效。 */
export async function deleteProjectCascade(
  stores: Pick<CascadeStores, 'plugin' | 'tasks' | 'projects'>,
  projectId: string,
): Promise<void> {
  const projectTasks = stores.tasks.getAll().filter(task => task.projectId === projectId);
  const patches = projectTasks.map(task => ({
    id: task.id,
    changes: { projectId: undefined, headingId: undefined },
  }));
  await BaseStore.runTransaction(stores.plugin, [
    ...(patches.length ? [{
      store: stores.tasks,
      mutate: () => stores.tasks.applyTaskChangesLocally(patches),
      explicit: patches.map(({ id }) => ({ id, fields: ['projectId', 'headingId'] })),
    }] : []),
    {
      store: stores.projects,
      mutate: () => stores.projects.deleteLocally(projectId),
    },
  ]);
}

/** 原子删除区域并解绑其下项目与直属任务：单次多集合事务 + 同帧乐观生效。 */
export async function deleteAreaCascade(
  stores: Pick<CascadeStores, 'plugin' | 'tasks' | 'projects' | 'areas'>,
  areaId: string,
): Promise<void> {
  const areaProjects = stores.projects.getAreaProjects(areaId);
  const areaTasks = stores.tasks.getAll().filter(task => task.areaId === areaId);
  const taskPatches = areaTasks.map(task => ({
    id: task.id,
    changes: { areaId: undefined },
  }));
  await BaseStore.runTransaction(stores.plugin, [
    ...(areaProjects.length ? [{
      store: stores.projects,
      mutate: () => stores.projects.detachAreaLocally(areaId),
      explicit: areaProjects.map(project => ({ id: project.id, fields: ['areaId'] })),
    }] : []),
    ...(taskPatches.length ? [{
      store: stores.tasks,
      mutate: () => stores.tasks.applyTaskChangesLocally(taskPatches),
      explicit: taskPatches.map(({ id }) => ({ id, fields: ['areaId'] })),
    }] : []),
    {
      store: stores.areas,
      mutate: () => stores.areas.deleteLocally(areaId),
    },
  ]);
}

/** 原子删除标签、提升子标签并清理任务引用：单次多集合事务 + 同帧乐观生效。 */
export async function deleteTagCascade(
  stores: Pick<CascadeStores, 'plugin' | 'tasks' | 'tags'>,
  tagId: string,
): Promise<void> {
  const children = stores.tags.getChildTags(tagId);
  await BaseStore.runTransaction(stores.plugin, [
    {
      store: stores.tasks,
      mutate: () => { stores.tasks.removeTagLocally(tagId); },
    },
    {
      store: stores.tags,
      mutate: () => stores.tags.deleteTagAndPromoteChildrenLocally(tagId),
      explicit: children.length ? children.map(child => ({ id: child.id, fields: ['parentId'] })) : undefined,
    },
  ]);
}

/** 原子删除项目标题分组并移出其下任务：单次多集合事务 + 同帧乐观生效。 */
export async function deleteHeadingCascade(
  stores: Pick<CascadeStores, 'plugin' | 'tasks' | 'projects'>,
  projectId: string,
  headingId: string,
): Promise<void> {
  const members = stores.tasks.getAll().filter(task => task.projectId === projectId && task.headingId === headingId);
  const taskPatches = members.map(task => ({
    id: task.id,
    changes: { headingId: undefined, goalStageId: undefined },
  }));
  await BaseStore.runTransaction(stores.plugin, [
    ...(taskPatches.length ? [{
      store: stores.tasks,
      mutate: () => stores.tasks.applyTaskChangesLocally(taskPatches),
      explicit: taskPatches.map(({ id }) => ({ id, fields: ['headingId','goalStageId'] })),
    }] : []),
    {
      store: stores.projects,
      mutate: () => { stores.projects.deleteHeadingLocally(projectId, headingId); },
    },
  ]);
}
