/** Local edit intents. Neither UI snapshots nor these pending patches are persisted. */
export type CollectionState = Record<string, Array<Record<string, any>>>;
type Value = { present: boolean; value?: any };
type Field = { before: Value; after: Value };
type RowPatch = { id: string; before?: Record<string, any>; after?: Record<string, any>; fields?: Record<string, Field> };
export type StatePatch = Record<string, RowPatch[]>;
export const copyState = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const canonical = (value: any): string => Array.isArray(value) ? `[${value.map(canonical)}]` : value && typeof value === 'object'
  ? `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}` : JSON.stringify(value);
export const equalState = (a: any, b: any): boolean => canonical(a) === canonical(b);
const field = (row: Record<string, any>, key: string): Value => Object.prototype.hasOwnProperty.call(row, key) ? { present: true, value: row[key] } : { present: false };

export function diffState(before: CollectionState, after: CollectionState): StatePatch {
  const result: StatePatch = {};
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = new Map((before[name] || []).map(row => [row.id, row])), b = new Map((after[name] || []).map(row => [row.id, row]));
    const rows: RowPatch[] = [];
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      const old = a.get(id), next = b.get(id);
      if (equalState(old, next)) continue;
      if (!old || !next) { rows.push({ id, before: old, after: next }); continue; }
      const fields: Record<string, Field> = {};
      for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
        const previous = field(old, key), desired = field(next, key);
        if (!equalState(previous, desired)) fields[key] = { before: previous, after: desired };
      }
      rows.push({ id, fields });
    }
    if (rows.length) result[name] = rows;
  }
  return copyState(result);
}

/** Strict application protects edits made outside this Store; overlays only affect local display. */
export function applyStatePatch(base: CollectionState, patch: StatePatch, strict: boolean): CollectionState {
  const result = copyState(base);
  const conflict = () => { throw new Error('这条记录已在其他操作中改变，请刷新后重试；未覆盖后续编辑。'); };
  for (const [name, patches] of Object.entries(patch)) {
    const rows = new Map((result[name] || []).map(row => [row.id, row]));
    for (const change of patches) {
      const current = rows.get(change.id);
      if (change.fields) {
        if (!current) { if (strict) conflict(); continue; }
        for (const [key, values] of Object.entries(change.fields)) {
          const actual = field(current, key);
          if (strict && key !== 'updated' && !equalState(actual, values.before) && !equalState(actual, values.after)) conflict();
          if (values.after.present) current[key] = copyState(values.after.value);
          else delete current[key];
        }
      } else if (change.after) {
        if (current && strict && !equalState(current, change.after)) conflict();
        if (!current) rows.set(change.id, copyState(change.after));
      } else {
        if (current && strict && !equalState(current, change.before)) conflict();
        rows.delete(change.id);
      }
    }
    result[name] = [...rows.values()];
  }
  return result;
}

/** A failed local predecessor is not an external edit. Rebase subsequent field and deletion expectations. */
export function rebaseFailedPatch(pending: StatePatch, failed: StatePatch, actual: CollectionState): void {
  const revertRowFields = (target: Record<string, any> | undefined, priorFields: Record<string, Field>, live: Record<string, any> | undefined) => {
    if (!target) return;
    for (const [key, change] of Object.entries(priorFields)) {
      if (equalState(field(target, key), change.after)
        && !equalState(live ? field(live, key) : undefined, change.after)) {
        if (change.before.present) target[key] = copyState(change.before.value);
        else delete target[key];
      }
    }
  };
  for (const [name, rows] of Object.entries(pending)) {
    const current = new Map((actual[name] || []).map(row => [row.id, row]));
    for (const row of rows) {
      const prior = failed[name]?.find(item => item.id === row.id);
      if (prior?.fields) {
        if (row.fields) {
          for (const [key, change] of Object.entries(prior.fields)) {
            if (row.fields[key] && equalState(row.fields[key].before, change.after)
              && !equalState(current.has(row.id) ? field(current.get(row.id)!, key) : undefined, change.after)) {
              row.fields[key].before = copyState(change.before);
            }
          }
        } else if (row.before) {
          revertRowFields(row.before, prior.fields, current.get(row.id));
        }
      }
      if (name === 'tasks-trash.json' && row.after && Array.isArray(row.after.tasks)) {
        const activeCurrent = new Map((actual['tasks.json'] || []).map(item => [item.id, item]));
        for (const task of row.after.tasks) {
          const priorTask = failed['tasks.json']?.find(item => item.id === task.id);
          if (priorTask?.fields) revertRowFields(task, priorTask.fields, activeCurrent.get(task.id));
        }
      }
    }
  }
}

/** Do not turn an uncommitted new task into a trash snapshot or restore it through a later action. */
export function dependsOnFailedCreation(pending: StatePatch, failed: StatePatch, actual: CollectionState): boolean {
  for (const [name, rows] of Object.entries(failed)) for (const row of rows) {
    if (!row.after || row.before || row.fields || actual[name]?.some(item => item.id === row.id)) continue;
    if (pending[name]?.some(item => item.id === row.id)) return true;
    if (name !== 'tasks.json' && name !== 'tasks-archive.json') continue;
    if (pending['tasks.json']?.some(item => item.id === row.id) || pending['tasks-archive.json']?.some(item => item.id === row.id)) return true;
    for (const batch of pending['tasks-trash.json'] || []) {
      if ([batch.before?.tasks, batch.after?.tasks, batch.fields?.tasks?.before.value, batch.fields?.tasks?.after.value]
        .some(tasks => Array.isArray(tasks) && tasks.some(task => task.id === row.id))) return true;
    }
  }
  return false;
}

/** Carry only known native transition metadata into actions queued before readback. */
export function rebaseCanonicalPatches(pending: StatePatch[], desired: CollectionState, actual: CollectionState, originalPatch: StatePatch): void {
  const expected = new Map((desired['tasks.json'] || []).map(row => [row.id, row]));
  const committed = new Map((actual['tasks.json'] || []).map(row => [row.id, row]));
  const corrections = new Map<string, Record<string, Field>>();
  for (const change of originalPatch['tasks.json'] || []) {
    const before = expected.get(change.id), after = committed.get(change.id);
    if (!before || !after || before.status !== after.status) continue;
    const statusChanged = (!!change.after && before.status === 'done') || (!!change.fields?.status && !equalState(change.fields.status.before, change.fields.status.after));
    const initializesRepeat = !!change.after && before.repeatRule && before.startDate == null && before.deadline == null;
    const keys = new Set<string>();
    if (statusChanged) keys.add('updated');
    if (statusChanged && before.status === 'done') {
      const explicitCompletion = change.after ? before.completedDate != null
        : change.fields?.completedDate?.after.present && change.fields.completedDate.after.value != null;
      if (!explicitCompletion) keys.add('completedDate');
      if (before.repeatRule && !before.parentId) keys.add('recurrenceGeneratedAt');
    }
    if (initializesRepeat) { keys.add('startDate'); keys.add('updated'); }
    const fields: Record<string, Field> = {};
    for (const key of keys) {
      const old = field(before, key), next = field(after, key);
      if (!equalState(old, next) && next.present && Number.isSafeInteger(next.value)) fields[key] = { before: old, after: next };
    }
    if (Object.keys(fields).length) corrections.set(change.id, fields);
  }
  if (!corrections.size) return;
  const adjustRow = (row?: Record<string, any>) => {
    if (!row) return;
    for (const [key, values] of Object.entries(corrections.get(row.id) || {})) {
      if (equalState(field(row, key), values.before)) row[key] = copyState(values.after.value);
    }
  };
  const adjustTasks = (value: Value | undefined) => {
    if (value?.present && Array.isArray(value.value)) value.value.forEach(adjustRow);
  };
  for (const patch of pending) {
    const overridden: Array<[string, string]> = [];
    for (const [name, rows] of Object.entries(patch)) for (const row of rows) {
      if (name === 'tasks.json' || name === 'tasks-archive.json') {
        adjustRow(row.before); adjustRow(row.after);
        for (const [key, values] of Object.entries(corrections.get(row.id) || {})) {
          const edit = row.fields?.[key];
          if (edit) {
            if (equalState(edit.before, values.before)) edit.before = copyState(values.after);
            // A later explicit field edit wins; do not transplant the first write's
            // timestamp into snapshots taken after that later local edit.
            overridden.push([row.id, key]);
          }
        }
      } else if (name === 'tasks-trash.json') {
        row.before?.tasks?.forEach(adjustRow);
        row.after?.tasks?.forEach(adjustRow);
        adjustTasks(row.fields?.tasks?.before);
        adjustTasks(row.fields?.tasks?.after);
      }
    }
    for (const [id, key] of overridden) delete corrections.get(id)![key];
  }
}
