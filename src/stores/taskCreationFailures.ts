import { writable, type Writable } from 'svelte/store';
import type { Task } from '../types';
import type { TaskStore } from './taskStore';
import type { OrderPatch } from '../utils/taskOrder';

export interface TaskSubmission {
  group: Task[];
  destView: string;
  orderPatches: OrderPatch[];
}

interface FailedSubmission {
  submission: TaskSubmission;
  message: string;
  retrying: boolean;
}

// A submitted editor can disappear or its tab can close before storage answers.
// Keep failed submissions with the active store so a reopened list can retry the same IDs.
const failures = new WeakMap<TaskStore, Writable<FailedSubmission[]>>();

export function taskCreationFailures(tasks: TaskStore) {
  let entries = failures.get(tasks);
  if (!entries) {
    entries = writable<FailedSubmission[]>([]);
    failures.set(tasks, entries);
  }
  return entries;
}

export function taskCreationNotice(destView: string | undefined, task: Task) {
  if (destView === 'anytime' && !task.projectId && !task.areaId && !task.tags?.length) {
    return '任务未设置项目/区域/标签，已归入收件箱（随时视图只显示带项目/区域/标签的任务）';
  }
}
