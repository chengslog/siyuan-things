import type { Project, Task } from '../types.ts';
import { projectBody, projectProgress, projectSections, sectionId } from './projectGoals.ts';

export function dayStart(now = Date.now()) {
  return new Date(now).setHours(0, 0, 0, 0);
}

export function activeGoals(projects: Project[], tasks:Task[]) {
  return projects.filter(p => p.status === 'active' && (projectBody(p) || projectSections(p).length) &&
    !projectProgress(p,tasks).complete).sort((a,b) => a.order - b.order);
}

export function skipReason(t: Task, day: number, override = false) {
  if (t.status === 'done') return '已完成';
  if (t.status === 'canceled') return '已取消';
  const end = new Date(day).setHours(23, 59, 59, 999);
  if (!t.someday && ((t.startDate && t.startDate <= end) ||
      (t.deadline && t.deadline >= day && t.deadline <= end))) return '已在今天';
  if (!override && (t.startDate || t.someday)) return '另有排期';
  return '';
}

export function scopeTasks(tasks: Task[], project: Project, stageId: string, taskId?: string) {
  const sections = projectSections(project);
  const id = stageId==='none' ? 'none' : sections.find(h=>h.stageId===stageId)?.id;
  const unique = new Map<string, Task>();
  for (const t of tasks) {
    if (t.projectId === project.id && !t.parentId && (taskId === undefined || taskId === t.id) &&
        sectionId(sections, t) === id) unique.set(t.id, t);
  }
  return [...unique.values()].sort((a,b) => a.order-b.order);
}

export function scheduleSnapshot(t: Task) {
  return { id:t.id, projectId:t.projectId, headingId:t.headingId, stageId:t.goalStageId, status:t.status,
    updated:t.updated, startDate:t.startDate, someday:t.someday, deadline:t.deadline };
}
