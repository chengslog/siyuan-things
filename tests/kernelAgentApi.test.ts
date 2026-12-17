import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { windowsInstallCommand } from '../src/utils/agentInstall.ts';
import { deterministicItemId, deterministicOccurrenceId, sha256Bytes } from '../src/kernel/crypto.ts';
import { CODEX_SKILL_MARKDOWN, buildBashInstallerScript, buildPowerShellInstallerScript } from '../src/kernel/skillBundle.ts';
import { parseAgentDateInput, formatDateForAgent } from '../src/kernel/dateParse.ts';
import { KernelThingsStorage, SOURCE_FILE, WRITE_INTENT_FILE } from '../src/kernel/storageAdapter.ts';
import { ThingsAgentService, type MutationNotice } from '../src/kernel/thingsService.ts';
import { createThingsHttpHandler } from '../src/kernel/httpRouter.ts';
import { AVRepository } from '../src/storage/avRepository.ts';
import { SiYuanAVClient, newSiyuanId } from '../src/storage/avClient.ts';
import { TABLE_NAMES, getTableSpecs } from '../src/storage/avSchema.ts';
import type { Binding } from '../src/storage/bootstrap.ts';
import type { LegacySnapshot } from '../src/storage/preflight.ts';
import { memoryCodec } from './helpers/nativeNotesMemory.ts';

const clone = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
const empty = (): LegacySnapshot => ({ tasks: [], archived: [], trash: [], projects: [], areas: [], tags: [] });
const task = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: `Task ${id}`, notes: '', status: 'todo', priority: 'none',
  created: 1700000000000, updated: 1700000000000, tags: [], order: 0, ...extra,
});

function createV2Env() {
  const binding: Binding = {
    schemaVersion: 2,
    notebookId: '20261028000000-notebok',
    docId: '20261028000000-center0',
    tables: {} as any,
  };
  const avs = new Map<string, any>();
  const files = new Map<string, any>();

  for (const table of TABLE_NAMES) {
    const spec = getTableSpecs(2)[table];
    const avId = newSiyuanId();
    const blockId = newSiyuanId();
    const keys: Record<string, string> = {};
    for (const field of [spec.titleField, ...spec.columns.map(c => c.field)]) keys[field] = newSiyuanId();
    binding.tables[table] = { avId, blockId, keys };
    avs.set(avId, {
      id: avId,
      keyValues: [
        { key: { id: keys[spec.titleField], type: 'block' }, values: [] },
        ...spec.columns.map(c => ({ key: { id: keys[c.field], type: c.type }, values: [] })),
      ],
    });
  }
  for (const table of TABLE_NAMES) {
    const spec = getTableSpecs(2)[table];
    const av = avs.get(binding.tables[table].avId);
    for (const c of spec.columns) {
      if (!c.relation) continue;
      const kv = av.keyValues.find((entry: any) => entry.key.id === binding.tables[table].keys[c.field]);
      kv.key.relation = { avID: binding.tables[c.relation].avId };
    }
  }
  files.set(SOURCE_FILE, { schemaVersion: 1, mode: 'database', binding: clone(binding) });

  const request = async (path: string, body: any) => {
    if (path === '/api/av/getAttributeView') return { av: clone(avs.get(body.id)) };
    if (path === '/api/av/addAttributeViewBlocks') {
      for (const src of body.srcs) {
        avs.get(body.avID).keyValues[0].values.push({
          blockID: src.itemID, isDetached: true, type: 'block', block: { id: src.id, content: src.content },
        });
      }
      return null;
    }
    if (path === '/api/av/batchSetAttributeViewBlockAttrs') {
      for (const patch of body.values) {
        const entry = avs.get(body.avID).keyValues.find((kv: any) => kv.key.id === patch.keyID);
        assert.ok(entry, `missing key ${patch.keyID}`);
        const value = { ...clone(patch.value), blockID: patch.itemID, keyID: patch.keyID };
        const idx = entry.values.findIndex((old: any) => old.blockID === patch.itemID);
        if (idx < 0) entry.values.push(value); else entry.values[idx] = value;
      }
      return null;
    }
    if (path === '/api/av/removeAttributeViewBlocks') {
      for (const entry of avs.get(body.avID).keyValues) {
        entry.values = entry.values.filter((v: any) => !body.srcIDs.includes(v.blockID));
      }
      return null;
    }
    throw new Error(`Unexpected API ${path}`);
  };

  const client = new SiYuanAVClient(request);
  const repo = new AVRepository(client, binding);
  const notices: MutationNotice[] = [];
  const fixedNow = new Date(2026, 11, 16, 10, 0, 0, 0).getTime(); // 2026-12-16 10:00 local

  const hostStorage = {
    async readJson(name: string) { return clone(files.get(name)); },
    async writeJson(name: string, value: any) { files.set(name, clone(value)); },
  };
  const kernelStorage = new KernelThingsStorage(hostStorage, request);
  const service = new ThingsAgentService(kernelStorage, {
    now: () => fixedNow,
    onMutated: (n) => { notices.push(n); },
  });

  return { binding, avs, files, client, repo, service, notices, fixedNow };
}

// Adapter regression fixture. No external approval or insertion endpoint exists.
async function simulateUi(service:ThingsAgentService, input:any) {
  const draft = await service.propose(input,true);
  const storage = (service as any).storage;
  const {task,children} = draft.items[0];
  await storage.insertTasks(await storage.loadForWrite(),[task,...children]);
  return {task:await service.getTask(task.id)};
}

function mockRequest(method: string, path: string, options?: { body?: any; query?: Record<string, string[]> }): any {
  const rawBody = options?.body === undefined ? null : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
  return {
    url: { path, pathname: path, query: options?.query || {} },
    request: {
      method,
      body: {
        form: null,
        data: rawBody === null ? null : {
          async text() { return rawBody; },
          async json() { return JSON.parse(rawBody); },
        },
      },
    },
    context: { path },
  };
}

test('pure-JS SHA-256 and deterministicItemId match WebCrypto bit-for-bit including Unicode', async () => {
  const samples = [
    '',
    'hello',
    '20261028000000-center0:tasks:abc-123',
    '中文任务标题 🚀 品牌筹备 1234567890',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(64),
    'a'.repeat(130),
  ];
  for (const text of samples) {
    const expected = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    const actual = sha256Bytes(text);
    assert.deepEqual([...actual], [...expected], `SHA-256 mismatch for length=${text.length}`);
  }
  const root = '20261028000000-center0';
  const purpose = 'tasks:uuid-test-中文';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${root}:${purpose}`)));
  let big = 0n;
  for (const byte of digest.slice(0, 6)) big = (big << 8n) | BigInt(byte);
  const expectedId = `${root.slice(0, 14)}-${(big % (36n ** 7n)).toString(36).padStart(7, '0')}`;
  assert.equal(deterministicItemId(root, purpose), expectedId);
});

test('parseAgentDateInput parses natural keywords, YYYY-MM-DD, YYYY-MM-DD HH:mm and rejects invalid dates', () => {
  const now = new Date(2026, 11, 16, 14, 30, 0, 0).getTime();
  assert.equal(formatDateForAgent(parseAgentDateInput('today', 'startDate', now)), '2026-12-16');
  assert.equal(formatDateForAgent(parseAgentDateInput('tomorrow', 'startDate', now)), '2026-12-17');
  assert.equal(formatDateForAgent(parseAgentDateInput('昨天', 'startDate', now)), '2026-12-15');
  assert.equal(formatDateForAgent(parseAgentDateInput('2026-12-20', 'startDate', now)), '2026-12-20');
  assert.equal(formatDateForAgent(parseAgentDateInput('2026-12-20 15:30', 'startDate', now)), '2026-12-20 15:30');
  assert.throws(() => parseAgentDateInput('2026-02-30', 'startDate', now), /无效/);
  assert.throws(() => parseAgentDateInput('not-a-date', 'startDate', now), /无法解析/);
});

test('kernel service writes V2 AV records fully interoperable with AVRepository and protects rich image notes', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const env = createV2Env();
  await env.repo.import({
    ...empty(),
    areas: [{ id: 'area-work', name: '工作', notes: '', order: 0, created: 1, updated: 1 }],
    projects: [{
      id: 'proj-brand', name: '品牌筹备', notes: '', areaId: 'area-work', status: 'active', order: 0, created: 1, updated: 1,
      headings: [{ id: 'head-design', title: '视觉设计', order: 0 }],
    }],
    tags: [
      { id: 'tag-imp', name: '重要', color: '#ef4444', order: 0 },
      { id: 'tag-bug', name: 'BUG', color: '#8b5cf6', order: 1 },
    ],
    tasks: [
      task('existing-img', {
        title: '带图片备注的任务',
        notes: '**重点说明**\n\n![设计稿](assets/mock.png)',
        projectId: 'proj-brand',
        tags: ['tag-imp'],
      }),
    ],
  });

  // 1. getContext returns structured taxonomy
  const ctx = await env.service.getContext();
  assert.equal(ctx.mode, 'database');
  assert.equal(ctx.today, '2026-12-16');
  assert.equal(ctx.projects[0].name, '品牌筹备');
  assert.equal(ctx.projects[0].headings[0].title, '视觉设计');
  assert.equal(ctx.tags.length, 2);

  // 2. createTask resolves project/heading/tags by name + creates checklist subtasks in one write
  const created = await simulateUi(env.service, {
    title: '提交最终品牌方案',
    notes: '包含报价与排期',
    priority: 'high',
    startDate: 'tomorrow',
    deadline: '2026-12-20',
    project: '品牌筹备',
    heading: '视觉设计',
    tags: ['重要', 'BUG'],
    checklist: ['核对报价单', '导出 PDF'],
  });
  assert.equal(created.task.projectId, 'proj-brand');
  assert.equal(created.task.headingId, 'head-design');
  assert.equal(created.task.startDateText, '2026-12-17');
  assert.equal(created.task.deadlineText, '2026-12-20');
  assert.deepEqual(created.task.tags.map(tg => tg.name), ['重要', 'BUG']);
  assert.equal(created.task.checklist?.length, 2);
  assert.equal(env.notices.length, 1);
  assert.equal(env.notices[0].action, 'draft');

  // Verify REAL AVRepository.load() reads back the kernel-written task + subtasks losslessly!
  const loadedByRepo = await env.repo.load();
  const repoMain = loadedByRepo.tasks.find(row => row.id === created.task.id);
  assert.ok(repoMain, 'AVRepository loads kernel-created task');
  assert.equal(repoMain.title, '提交最终品牌方案');
  assert.equal(repoMain.notes, '包含报价与排期');
  assert.equal(repoMain.projectId, 'proj-brand');
  assert.equal(repoMain.headingId, 'head-design');
  assert.deepEqual(repoMain.tags, ['tag-imp', 'tag-bug']);
  const repoSubs = loadedByRepo.tasks.filter(row => row.parentId === created.task.id);
  assert.equal(repoSubs.length, 2);

  // Subsequent frontend AVRepository.saveSnapshot() edit on that task succeeds cleanly!
  const editedByFrontend = clone(loadedByRepo);
  editedByFrontend.tasks.find(row => row.id === created.task.id)!.notes = '包含报价、排期与合同';
  await env.repo.saveSnapshot(editedByFrontend, loadedByRepo);
  assert.equal((await env.repo.load()).tasks.find(row => row.id === created.task.id)!.notes, '包含报价、排期与合同');

  // 3. updateTask: appendNotes, removeTags, toggleChecklist, addChecklist, clear deadline
  const firstSubId = created.task.checklist![0].id;
  const updated = await env.service.updateTask({
    id: created.task.id,
    appendNotes: '已确认设计稿',
    removeTags: ['BUG'],
    deadline: null,
    toggleChecklist: [{ id: firstSubId, done: true }],
    addChecklist: ['发送给客户'],
  });
  assert.equal(updated.task.deadline, undefined);
  assert.deepEqual(updated.task.tags.map(tg => tg.name), ['重要']);
  assert.equal(updated.task.notes, '包含报价、排期与合同\n\n已确认设计稿');
  assert.equal(updated.task.checklist?.length, 3);
  assert.equal(updated.task.checklist?.find(c => c.id === firstSubId)?.status, 'done');

  // Verify AVRepository reads updated task cleanly (even after kernel cleared prior rich note to plain text)
  const afterUpdate = await env.repo.load();
  const afterUpdateTask = afterUpdate.tasks.find(row => row.id === created.task.id)!;
  assert.equal(afterUpdateTask.notes, '包含报价、排期与合同\n\n已确认设计稿');
  assert.equal(afterUpdateTask.deadline, undefined);
  assert.deepEqual(afterUpdateTask.tags, ['tag-imp']);

  // 4. Image-bearing rich-note task protection
  // 4a. Non-note edit succeeds and preserves rich notes + image assets 100%
  await env.service.updateTask({ id: 'existing-img', priority: 'medium', addTags: ['BUG'] });
  const imgTaskAfter = (await env.repo.load()).tasks.find(row => row.id === 'existing-img')!;
  assert.equal(imgTaskAfter.priority, 'medium');
  assert.deepEqual(imgTaskAfter.tags, ['tag-imp', 'tag-bug']);
  assert.ok(imgTaskAfter.notes.includes('assets/mock.png'), 'image asset preserved after non-note update');
  // 4b. Attempting to overwrite notes on image-bearing task is rejected safely
  await assert.rejects(
    env.service.updateTask({ id: 'existing-img', notes: '企图覆盖' }),
    /图片或附件/,
  );
  assert.ok((await env.repo.load()).tasks.find(row => row.id === 'existing-img')!.notes.includes('assets/mock.png'));

  // 5. completeTask + reopen + completeSubtasks
  const doneRes = await env.service.completeTask({ id: created.task.id, completeSubtasks: true });
  assert.equal(doneRes.task.status, 'done');
  assert.equal(doneRes.completedSubtaskIds.length, 2);
  const reopenRes = await env.service.completeTask({ id: created.task.id, reopen: true });
  assert.equal(reopenRes.task.status, 'todo');
  assert.equal(reopenRes.task.completedDate, undefined);

  // 6. createProject & createTag (idempotent duplicate check)
  const newProj = await env.service.createProject({ name: 'Q1 增长', area: '工作', deadline: '2027-03-31' });
  assert.equal(newProj.project.areaId, 'area-work');
  const tag1 = await env.service.createTag({ name: '外联', color: '#3B82F6' });
  assert.equal(tag1.tag.existed, false);
  const tagDup = await env.service.createTag({ name: '外联' });
  assert.equal(tagDup.tag.existed, true);
  assert.equal(tagDup.tag.id, tag1.tag.id);

  // Verify everything still loads cleanly in AVRepository!
  const finalSnap = await env.repo.load();
  assert.ok(finalSnap.projects.some(p => p.name === 'Q1 增长'));
  assert.ok(finalSnap.tags.some(tg => tg.name === '外联'));
});

test('kernel refuses writes safely when WRITE_INTENT_FILE is stuck present', async () => {
  const env = createV2Env();
  env.files.set(WRITE_INTENT_FILE, { schemaVersion: 1, binding: env.binding, base: empty(), desired: empty(), createdAt: 1 });
  await assert.rejects(simulateUi(env.service, { title: 'Should block' }), /未完成的写入记录/);
});

test('MCP Streamable HTTP and REST HTTP routes work end-to-end and block DELETE with 405', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const env = createV2Env();
  await env.repo.import({
    ...empty(),
    projects: [{ id: 'p1', name: 'VEUAM', notes: '', status: 'active', order: 0, created: 1, updated: 1, headings: [] }],
  });

  const handler = createThingsHttpHandler(env.service, { name: 'siyuan-things', version: '1.0.0', platform: 'windows' });

  // 1. MCP initialize
  const initRes = await handler(mockRequest('POST', '/mcp', {
    body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'codex', version: '1.0' } } },
  }));
  assert.equal(initRes.statusCode, 200);
  const initJson = initRes.body!.data!.data;
  assert.equal(initJson.result.protocolVersion, '2025-03-26');
  assert.equal(initJson.result.serverInfo.name, 'siyuan-things');

  // 2. MCP notifications/initialized -> 202
  const notifRes = await handler(mockRequest('POST', '/mcp', {
    body: { jsonrpc: '2.0', method: 'notifications/initialized' },
  }));
  assert.equal(notifRes.statusCode, 202);

  // 3. MCP GET /mcp -> 405 (no SSE)
  const getMcp = await handler(mockRequest('GET', '/mcp'));
  assert.equal(getMcp.statusCode, 405);

  // 4. MCP tools/list returns all non-destructive tools
  const listToolsRes = await handler(mockRequest('POST', '/mcp', {
    body: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
  }));
  const tools = listToolsRes.body!.data!.data.result.tools;
  assert.equal(tools.length, 13);
  assert.ok(tools.every((tool: any) => tool.annotations.destructiveHint === false));
  assert.ok(!tools.some((tool: any) => tool.name.includes('delete')));

  // 5. MCP tools/call things_create_task
  const callCreate = await handler(mockRequest('POST', '/mcp', {
    body: {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'things_create_task', arguments: { title: 'Codex 帮记的任务', project: 'VEUAM', startDate: 'today' } },
    },
  }));
  assert.equal(callCreate.statusCode, 200);
  const callResult = callCreate.body!.data!.data.result;
  assert.equal(callResult.isError, false);
  assert.equal(callResult.structuredContent.status,'pending');
  assert.equal((await env.repo.load()).tasks.length,0);
  const createdId = callResult.structuredContent.items[0].task.id;
  assert.equal(callResult.structuredContent.projectName, 'VEUAM');
  await simulateUi(env.service, { title: 'Codex 帮记的任务', project: 'VEUAM', startDate: 'today' });

  // 6. REST GET /status, /api/v1/tasks?view=today, PATCH /api/v1/tasks/:id, POST /complete
  const statusRes = await handler(mockRequest('GET', '/status'));
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.body!.data!.data.endpoints.mcp, '/plugin/private/siyuan-things/mcp');

  const todayRes = await handler(mockRequest('GET', '/api/v1/tasks', { query: { view: ['today'] } }));
  assert.equal(todayRes.statusCode, 200);
  assert.equal(todayRes.body!.data!.data.tasks.length, 1);
  assert.equal(todayRes.body!.data!.data.tasks[0].id, createdId);

  const patchRes = await handler(mockRequest('PATCH', `/api/v1/tasks/${createdId}`, { body: { priority: 'high' } }));
  assert.equal(patchRes.statusCode, 200);
  assert.equal(patchRes.body!.data!.data.task.priority, 'high');

  const completeRes = await handler(mockRequest('POST', `/api/v1/tasks/${createdId}/complete`, { body: {} }));
  assert.equal(completeRes.statusCode, 200);
  assert.equal(completeRes.body!.data!.data.task.status, 'done');

  // 7. REST DELETE is explicitly blocked (405)
  const delRes = await handler(mockRequest('DELETE', `/api/v1/tasks/${createdId}`));
  assert.equal(delRes.statusCode, 405);

  // 8. Skill & one-click installer endpoints stay in sync with docs/codex-skill
  const skillDoc = readFileSync(new URL('../docs/codex-skill/siyuan-things/SKILL.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(CODEX_SKILL_MARKDOWN.replace(/\r\n/g, '\n'), skillDoc, 'embedded SKILL.md stays in sync with docs');
  const skillRes = await handler(mockRequest('GET', '/skill'));
  assert.equal(skillRes.statusCode, 200);
  assert.equal(skillRes.body!.raw!.data, CODEX_SKILL_MARKDOWN);
  const ps1Res = await handler(mockRequest('GET', '/install.ps1'));
  assert.equal(ps1Res.statusCode, 200);
  assert.match(String(ps1Res.body!.raw!.data), /mcp_servers\.siyuan-things/);
  const shRes = await handler(mockRequest('GET', '/install.sh'));
  assert.equal(shRes.statusCode, 200);
  assert.match(String(shRes.body!.raw!.data), /mcp_servers/);
});

test('kernel service supports legacy JSON storage mode and fails closed if native source appears', async () => {
  const files = new Map<string, any>([
    ['tasks.json', []],
    ['projects.json', [{ id: 'p-leg', name: 'LegacyProj', notes: '', status: 'active', order: 0, created: 1, updated: 1, headings: [] }]],
    ['areas.json', []],
    ['tags.json', []],
  ]);
  const storage = new KernelThingsStorage(
    {
      async readJson(name: string) { return clone(files.get(name)); },
      async writeJson(name: string, val: any) { files.set(name, clone(val)); },
    },
    async () => { throw new Error('legacy mode must not call AV API'); },
  );
  const service = new ThingsAgentService(storage, { now: () => 1700000000000 });
  const created = await simulateUi(service, { title: 'Legacy task', project: 'LegacyProj' });
  assert.equal(created.task.projectId, 'p-leg');
  assert.equal(files.get('tasks.json').length, 1);
  await service.completeTask({ id: created.task.id });
  assert.equal(files.get('tasks.json')[0].status, 'done');
});

test('kernel reopens archived tasks in both DB and legacy modes and generates recurring next occurrences', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  // 1. V2 DB mode: reopen archived task + archived subtask -> storageState becomes active
  const env = createV2Env();
  await env.repo.import({
    ...empty(),
    archived: [
      task('arch-main', { title: 'Archived Main', status: 'done', completedDate: 1700000000000 }),
      task('arch-sub', { title: 'Archived Sub', parentId: 'arch-main', status: 'done', completedDate: 1700000000000 }),
    ],
  });
  const reopened = await env.service.completeTask({ id: 'arch-main', reopen: true });
  assert.equal(reopened.task.status, 'todo');
  assert.equal(reopened.task.completedDate, undefined);
  const loadedAfterReopen = await env.repo.load();
  assert.equal(loadedAfterReopen.archived.length, 0, 'archived parent & child restored to active');
  assert.equal(loadedAfterReopen.tasks.find(row => row.id === 'arch-main')?.status, 'todo');
  assert.ok(loadedAfterReopen.tasks.some(row => row.id === 'arch-sub' && row.parentId === 'arch-main'));

  // 2. V2 DB mode: completing a recurring task generates deterministic next occurrence + reset checklist
  const rec = await simulateUi(env.service, {
    title: '每日站会',
    startDate: '2026-12-16',
    repeatRule: 'daily',
    checklist: ['同步进度', '确认风险'],
  });
  const recDone = await env.service.completeTask({ id: rec.task.id });
  assert.equal(recDone.task.status, 'done');
  assert.ok(recDone.nextOccurrence, 'completing recurring task produces nextOccurrence');
  assert.equal(recDone.nextOccurrence!.id, deterministicOccurrenceId(env.binding.docId, rec.task.id));
  assert.equal(recDone.nextOccurrence!.startDateText, '2026-12-17');
  assert.equal(recDone.nextOccurrence!.repeatRule, 'daily');
  assert.equal(recDone.nextOccurrence!.checklist?.length, 2);
  assert.ok(recDone.nextOccurrence!.checklist?.every(item => item.status === 'todo'));
  const afterRec = await env.repo.load();
  assert.ok(afterRec.tasks.some(row => row.id === recDone.nextOccurrence!.id));
  assert.equal(afterRec.tasks.filter(row => row.parentId === recDone.nextOccurrence!.id).length, 2);

  // 3. Legacy mode: reopen archived task moves it from tasks-archive.json to tasks.json
  const files = new Map<string, any>([
    ['tasks.json', []],
    ['tasks-archive.json', [task('leg-arch', { status: 'done', completedDate: 1700000000000 })]],
    ['projects.json', []],
    ['areas.json', []],
    ['tags.json', []],
  ]);
  const legacyStorage = new KernelThingsStorage(
    {
      async readJson(name: string) { return clone(files.get(name)); },
      async writeJson(name: string, val: any) { files.set(name, clone(val)); },
    },
    async () => { throw new Error('legacy mode must not call AV API'); },
  );
  const legacyService = new ThingsAgentService(legacyStorage, { now: () => 1700000000000 });
  const legReopen = await legacyService.completeTask({ id: 'leg-arch', reopen: true });
  assert.equal(legReopen.task.status, 'todo');
  assert.equal(files.get('tasks-archive.json').length, 0);
  assert.equal(files.get('tasks.json').length, 1);
  assert.equal(files.get('tasks.json')[0].id, 'leg-arch');
});

test('HTTP router enforces MCP 2025-11-25, JSON/URL/timestamp validation, and installer/shQuote safety', async t => {
  const prevLute = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prevLute; });

  const env = createV2Env();
  await env.repo.import({
    ...empty(),
    projects: [{ id: 'p1', name: 'P1', notes: '', status: 'active', order: 0, created: 1, updated: 1, headings: [] }],
    areas: [{ id: 'a1', name: 'A1', notes: '', order: 0, created: 1, updated: 1 }],
  });
  const handler = createThingsHttpHandler(env.service, { name: 'siyuan-things', version: '1.0.0', platform: 'windows' });

  // MCP 2025-11-25 negotiation
  const init202511 = await handler(mockRequest('POST', '/mcp', {
    body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'codex', version: '2.0' } } },
  }));
  assert.equal(init202511.statusCode, 200);
  assert.equal(init202511.body!.data!.data.result.protocolVersion, '2025-11-25');

  // Empty / malformed POST /mcp -> 400 parse error (-32700)
  const emptyMcp = await handler(mockRequest('POST', '/mcp'));
  assert.equal(emptyMcp.statusCode, 400);
  assert.equal(emptyMcp.body!.data!.data.error.code, -32700);

  // Client JSON-RPC response message -> 202 Accepted
  const clientResp = await handler(mockRequest('POST', '/mcp', {
    body: { jsonrpc: '2.0', id: 9, result: {} },
  }));
  assert.equal(clientResp.statusCode, 202);

  // Malformed URI encoding -> 400
  const badUri = await handler(mockRequest('PATCH', '/api/v1/tasks/%E0%A4%A', { body: { priority: 'high' } }));
  assert.equal(badUri.statusCode, 400);

  // Out-of-range timestamp -> 400
  const badTs = await handler(mockRequest('POST', '/api/v1/tasks', { body: { title: 'Bad date', startDate: 9999999999999999 } }));
  assert.equal(badTs.statusCode, 400);

  // Simultaneous project + area on updateTask -> 400
  const created = await simulateUi(env.service, { title: 'Ownership check' });
  const bothOwners = await handler(mockRequest('PATCH', `/api/v1/tasks/${created.task.id}`, {
    body: { project: 'P1', area: 'A1' },
  }));
  assert.equal(bothOwners.statusCode, 400);

  // Verify PowerShell & Bash installers include security & idempotency hardenings
  const ps1 = buildPowerShellInstallerScript('siyuan-things');
  assert.match(ps1, /MatchEvaluator/);
  assert.match(ps1, /mcp_servers\.siyuan-things/);
  const sh = buildBashInstallerScript('siyuan-things');
  assert.match(sh, /chmod 600/);
  assert.match(sh, /<\s*\/dev\/tty/);

  // Verify src/index.ts shQuote emits '\'' (escaped single quote) and strips control characters
  const indexSource = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const quoteMatch = indexSource.match(/const stripControl = [\s\S]*?const shQuote = [^\n]+;/);
  assert.ok(quoteMatch, 'stripControl/shQuote helpers present in src/index.ts');
  const shQuote = new Function(`${quoteMatch[0].replace(/:\s*string/g, '')}; return shQuote;`)();
  assert.equal(shQuote("tok'en\nline"), "'tok'\\''enline'");
  const command = windowsInstallCommand('https://example.com', "tok'en\r\n\u2019x");
  assert.ok(command.includes("-Uri 'https://example.com/plugin/private/tok''en\u2019\u2019x/install.ps1'"));
});

test('V2 project body round trips through MCP and HTTP with stage identities intact', async t => {
  const prev = (globalThis as any).Lute;
  (globalThis as any).Lute = { New: () => memoryCodec };
  t.after(() => { (globalThis as any).Lute = prev; });
  const env = createV2Env();
  const stages = [{id:'s',name:'Work',condition:'Done'}];
  await env.repo.import({...empty(),projects:[{id:'p',name:'Project',notes:'Details',goal:{title:'Goal',stages},
    status:'active',order:0,created:1,updated:1,headings:[]}]});
  const handler = createThingsHttpHandler(env.service, {name:'siyuan-things',version:'1',platform:'windows'});
  const first = await env.service.getGoal('p');
  assert.equal(first.notes,'Goal\n\nDetails');
  const patch = await handler(mockRequest('PATCH','/api/v1/goal',{body:{
    projectId:'p',revision:first.revision,action:'notes',notes:'Revised'}}));
  assert.equal(patch.statusCode,200,JSON.stringify(patch.body));
  const second = await env.service.getGoal('p');
  assert.equal(second.title,'Revised');
  const result = await handler(mockRequest('POST','/mcp',{body:{jsonrpc:'2.0',id:1,method:'tools/call',
    params:{name:'things_update_project_goal',arguments:{projectId:'p',revision:second.revision,action:'title',title:''}}}}));
  assert.equal(result.statusCode,200);
  const last = await env.service.getGoal('p');
  assert.equal(last.notes,'',JSON.stringify(result.body));
  assert.deepEqual(last.history,stages);
});
