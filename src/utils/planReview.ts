import {planGoal} from './projectGoals.ts';
import type { Project, ProjectGoal, Task } from '../types.ts';

export type Proposal = {task:Task; children:Task[]; suggestion?:number};
export type PlanDraft = {
  id:string; version:string; expires:number; projectId?:string; projectName?:string;
  goal?:ProjectGoal; items:Proposal[]; savedIds:string[]; status:string;
};
export type Choice = {id:string; title:string; date?:number; someday?:boolean};

export function reviewGroups(d:PlanDraft) {
  if (!d.goal) return d.items.map((i,index) => ({id:i.task.id,index,items:[i]}));
  return d.goal.stages.map((s,index) => ({
    id:s.id,index,items:d.items.filter(i => i.task.goalStageId === s.id)
  })).filter(g => g.items.length);
}

function stable(value:unknown) {
  return JSON.stringify(value,(_k,v) => v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k,v[k]])) : v);
}

export function reviewVersion(d:PlanDraft) {
  return stable([d.id,d.version,d.expires,d.projectId,d.projectName,d.goal,d.items]);
}

// Immutable draft plus a click-time snapshot of this stage's checked IDs and dates.
// Never accept a caller-supplied task object or overwrite a parent's identity.
export function reviewedGroups(shown:PlanDraft, fresh:PlanDraft, project:Project|undefined,
  groupId:string, choices:Choice[], now:number) {
  if (shown.expires <= now || fresh.status === 'expired') throw Error('草稿已过期，请重新预览');
  if (reviewVersion(shown) !== reviewVersion(fresh) || project?.id !== shown.projectId ||
      project?.name !== shown.projectName || (shown.goal && (project?.status !== 'active' ||
        (stable(planGoal(project)) !== stable(shown.goal) && stable(project.goal) !== stable(shown.goal))))) throw Error('项目或阶段已变化，请重新核对');
  const group = reviewGroups(fresh).find(g => g.id === groupId);
  if (!group || !choices.length || new Set(choices.map(i=>i.id)).size !== choices.length)
    throw Error('请重新勾选本阶段待办');
  return choices.map(choice => {
    const item = group.items.find(i => i.task.id === choice.id);
    if (!item || item.task.projectId !== shown.projectId || item.task.parentId ||
        item.children.some(c => c.parentId !== choice.id) ||
        (item.task.headingId && !project?.headings.some(h => h.id === item.task.headingId)))
      throw Error('所选待办或分组已变化，请重新核对');
    if (!choice.title.trim() || choice.date !== undefined && (!Number.isSafeInteger(choice.date) ||
        !Number.isFinite(new Date(choice.date).getTime()) || choice.someday)) throw Error('请检查标题和日期');
    return [{...item.task,title:choice.title.trim(),status:'todo' as const,
      startDate:choice.date,someday:choice.someday},...item.children];
  }).filter(group => !fresh.savedIds.includes(group[0].id));
}
