import test from 'node:test';
import assert from 'node:assert/strict';
import { changeGoal, currentStage, projectTask, linkedStage } from '../src/utils/projectGoals.ts';
import type { Project, Task } from '../src/types.ts';

test('only a nonempty result on the current stage advances the route', () => {
  assert.throws(() => changeGoal(undefined, { type: 'title', title: ' ' }));
  const base = changeGoal(undefined, { type: 'title', title: ' Goal ' });
  const add = { type: 'stage', name: 'Stage', condition: 'Evidence' } as const;
  assert.throws(() => changeGoal(base, { ...add, condition: ' ' }));
  const goal = changeGoal(changeGoal(base, add), add);
  const [first, second] = goal.stages;
  assert.notEqual(first.id, second.id);
  const finish = { type: 'finish', id: first.id, result: ' result ' } as const;
  assert.throws(() => changeGoal(goal, { ...finish, id: second.id }));
  assert.throws(() => changeGoal(goal, { ...finish, result: '   ' }));
  const advanced = changeGoal(goal, finish);
  assert.throws(() => changeGoal(advanced, finish));
  const edited = changeGoal(advanced, { ...add, id: first.id, name: 'Updated' });
  assert.equal(edited.stages[0].result, 'result');
  assert.equal(currentStage(edited)?.id, second.id);
  assert.equal(currentStage(changeGoal(edited, { ...finish, id: second.id })), undefined);
  assert.equal(currentStage(goal)?.id, first.id);
});

test('task eligibility and stage membership use stable IDs and current project scope', () => {
  const project = { id: 'p', goal: { title: 'Goal', stages: [{ id: 's', name: 'Stage', condition: 'Test' }] } } as Project;
  const task = { id: 'a', projectId: 'p', status: 'done', goalStageId: 's' } as Task;
  assert.equal(linkedStage(project, { ...task, title: 'Renamed' })?.id, 's');
  assert.equal(linkedStage(project, { ...task, goalStageId: 'missing' }), undefined);
  assert.equal(linkedStage(project, { ...task, projectId: 'other' }), undefined);
  assert.equal(projectTask(project, { ...task, parentId: 'b' }), false);
  assert.equal(projectTask(project, { ...task, status: 'canceled' }), false);
});
