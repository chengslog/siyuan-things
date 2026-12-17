import type { Project, ProjectGoal, Task } from '../types.ts';
import { genUUID } from './id.ts';

// Resolve legacy pairs lazily. Only an explicit body edit retires the old title.
export function projectBody(p: Pick<Project, 'goal' | 'notes'>): string {
  const title = p.goal?.title || '';
  const notes = p.notes || '';
  if (!title.trim() || title.trim() === notes.trim() || notes.startsWith(title + '\n\n')) return notes;
  if (!notes.trim() || title.startsWith(notes + '\n\n')) return title;
  return title + '\n\n' + notes;
}

export function replaceProjectBody(p: Project, notes: string): Project {
  return p.goal ? { ...p, notes, goal: { ...p.goal, title: '' } } : { ...p, notes };
}

export type GoalChange =
  | { type: 'title'; title: string }
  | { type: 'stage'; id?: string; name: string; condition: string }
  | { type: 'finish'; id: string; result: string };

function required(value: string) {
  if (!value.trim()) throw new Error('请填写完整内容');
  return value.trim();
}

export function currentStage(goal: ProjectGoal) {
  return goal.stages.find(stage => !stage.result?.trim());
}

// Legacy result records are evidence only. Progress is derived below.
export function changeGoal(previous: ProjectGoal | undefined, change: GoalChange): ProjectGoal {
  const goal = previous ?? { title: '', stages: [] };
  if (change.type === 'title') return { ...goal, title: required(change.title) };
  if (change.type === 'finish') {
    if (currentStage(goal)?.id !== change.id) throw new Error('只能确认当前阶段');
    const result = required(change.result);
    return { ...goal, stages: goal.stages.map(s => s.id === change.id ? { ...s, result } : s) };
  }
  const fields = { name: required(change.name), condition: required(change.condition) };
  if (!change.id) return { ...goal, stages: [...goal.stages, { id: genUUID(), ...fields }] };
  if (!goal.stages.some(s => s.id === change.id)) throw new Error('阶段已不存在');
  return { ...goal, stages: goal.stages.map(s => s.id === change.id ? { ...s, ...fields } : s) };
}

export function projectTask(project: Project, task: Task | undefined): task is Task {
  return !!task && task.projectId === project.id && !task.parentId && task.status !== 'canceled';
}

export function linkedStage(project: Project, task: Task) {
  if (projectTask(project, task) && task.goalStageId)
    return project.goal?.stages.find(stage => stage.id === task.goalStageId);
}

// Keep old links intact. Resolve them only when no real heading owns the task.
// Never pair categories by position (reordering would silently reassign tasks).
export function projectSections(p: Project) {
  const history = p.goal?.stages || [];
  const headings = p.headings || [];
  const sections = headings.map(h => {
    const matches = history.filter(s => s.name.trim() === h.title.trim());
    const old = history.find(s => !s.archived && (s.id === h.id || s.headingId === h.id)) ||
      (matches.length === 1 && !matches[0].standalone && !matches[0].headingId && !matches[0].archived &&
       !headings.some(x => x.id === matches[0].id) &&
       headings.filter(x => x.title.trim() === h.title.trim()).length === 1 ? matches[0] : undefined);
    return {...h, stageId:old?.id || h.id, condition:old?.condition || ''};
  });
  for (const s of history) {
    if (s.archived || sections.some(h => h.stageId === s.id || h.id === s.id)) continue;
    if (!headings.length || s.standalone)
      sections.push({id:s.id, stageId:s.id, title:s.name, condition:s.condition,order:sections.length});
  }
  return sections.sort((a,b) => a.order-b.order);
}

export function sectionId(sections: ReturnType<typeof projectSections>, t:Task) {
  return sections.find(h => h.id === t.headingId)?.id ||
    sections.find(h => h.stageId === t.goalStageId)?.id || 'none';
}

export function planGoal(p:Project):ProjectGoal {
  return {title:projectBody(p), stages:projectSections(p).map(h =>
    ({id:h.stageId,name:h.title,condition:h.condition,headingId:h.id}))};
}

export function progress(tasks:Task[]) {
  const total = tasks.length;
  const done = tasks.filter(t => t.status === 'done').length;
  return {total, done, percent:total ? Math.round(done*100/total) : 0, complete:total>0 && done===total};
}

export function projectProgress(p:Project,tasks:Task[]) {
  const sections = projectSections(p);
  const rows = tasks.filter(t => projectTask(p,t)).sort((a,b) => a.order-b.order || b.created-a.created);
  const groups = new Map<string,Task[]>(sections.map(h => [h.id,[]]));
  groups.set('none',[]);
  for (const t of rows) groups.get(sectionId(sections,t))!.push(t);
  const stages = sections.map(h => {
    const tasks = groups.get(h.id)!;
    return {id:h.stageId,headingId:h.id,name:h.title,condition:h.condition,tasks,...progress(tasks)};
  });
  const ungrouped = groups.get('none')!;
  return {...progress(rows), stages, ungrouped, currentStageId:stages.find(s => s.total && !s.complete)?.id || null,
    achieved:stages.filter(s => s.complete).length};
}
