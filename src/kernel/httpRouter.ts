/**
 * Private HTTP router for SiYuan Things kernel plugin.
 * Serves both:
 * 1. Standard MCP Streamable HTTP JSON-RPC 2.0 at /mcp
 * 2. Clean REST JSON endpoints at /status and /api/v1/*
 *
 * All routes sit behind SiYuan's /plugin/private/siyuan-things/* authentication
 * and administrator-role guard. Delete operations are intentionally rejected (405).
 */

import type { IHttpResponse, IServerRequest } from 'siyuan/kernel';
import { KernelApiError } from './storageAdapter.ts';
import type { ThingsAgentService } from './thingsService.ts';
import { THINGS_AGENT_TOOLS, findThingsTool } from './tools.ts';
import { CODEX_SKILL_MARKDOWN, buildBashInstallerScript, buildPowerShellInstallerScript } from './skillBundle.ts';

const SUPPORTED_MCP_PROTOCOLS = new Set(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']);
const DEFAULT_MCP_PROTOCOL = '2025-11-25';

export interface RouterMeta {
  name: string;
  version: string;
  platform: string;
}

function jsonResponse(statusCode: number, data: any, headers?: Record<string, string[]>): IHttpResponse {
  return {
    statusCode,
    ...(headers ? { headers } : {}),
    body: {
      data: {
        type: 'JSON',
        data,
      },
    },
  };
}

function emptyResponse(statusCode: number, headers?: Record<string, string[]>): IHttpResponse {
  return {
    statusCode,
    ...(headers ? { headers } : {}),
    body: null,
  };
}

function textResponse(statusCode: number, contentType: string, text: string): IHttpResponse {
  return {
    statusCode,
    body: {
      raw: {
        contentType,
        data: text,
      },
    },
  };
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

async function readJsonBody(request: IServerRequest, options?: { allowEmpty?: boolean; requireObject?: boolean }): Promise<any> {
  const allowEmpty = options?.allowEmpty !== false;
  const requireObject = options?.requireObject === true;
  const data = request.request?.body?.data;
  if (!data) {
    if (!allowEmpty) throw new HttpError(400, '请求体不能为空');
    return {};
  }
  const text = await data.text();
  if (!text || !text.trim()) {
    if (!allowEmpty) throw new HttpError(400, '请求体不能为空');
    return {};
  }
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, '请求体不是有效的 JSON');
  }
  if (requireObject && !isPlainObject(parsed)) {
    throw new HttpError(400, '请求体必须为 JSON 对象');
  }
  return parsed;
}

class HttpError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function firstQuery(query: Record<string, string[]> | undefined, key: string): string | undefined {
  const vals = query?.[key];
  return Array.isArray(vals) && vals.length ? vals[0] : undefined;
}

function parseBoolParam(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const lower = value.trim().toLowerCase();
  if (lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
  return undefined;
}

function normalizePath(path: string): string {
  const cleaned = (path || '/').replace(/\/+$/, '');
  return cleaned || '/';
}

async function handleMcpMessage(
  msg: any,
  service: ThingsAgentService,
  meta: RouterMeta,
): Promise<{ status: number; payload: Record<string, any> | null }> {
  if (!isPlainObject(msg) || msg.jsonrpc !== '2.0') {
    return {
      status: 400,
      payload: {
        jsonrpc: '2.0',
        id: isPlainObject(msg) ? (msg.id ?? null) : null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 Request' },
      },
    };
  }

  // Per MCP Streamable HTTP spec, client JSON-RPC responses/errors are accepted with 202.
  if (msg.method === undefined && ('result' in msg || 'error' in msg)) {
    return { status: 202, payload: null };
  }

  if (typeof msg.method !== 'string') {
    return {
      status: 400,
      payload: {
        jsonrpc: '2.0',
        id: msg.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 Request: missing method' },
      },
    };
  }

  const isNotification = msg.id === undefined;
  const method: string = msg.method;
  const params: Record<string, any> = isPlainObject(msg.params) ? msg.params : {};

  if (method === 'notifications/initialized' || method === 'notifications/cancelled' || (isNotification && method.indexOf('notifications/') === 0)) {
    return { status: 202, payload: null };
  }

  const ok = (result: any) => ({ status: isNotification ? 202 : 200, payload: isNotification ? null : { jsonrpc: '2.0', id: msg.id, result } });
  const err = (code: number, message: string, status = 200) => ({ status: isNotification ? 202 : status, payload: isNotification ? null : { jsonrpc: '2.0', id: msg.id, error: { code, message } } });

  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    const protocolVersion = SUPPORTED_MCP_PROTOCOLS.has(requested) ? requested : DEFAULT_MCP_PROTOCOL;
    return ok({
      protocolVersion,
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: meta.name || 'siyuan-things',
        version: meta.version,
      },
      instructions: 'SiYuan Things GTD task manager. Call things_get_context before creating or filtering tasks when assigning projects, areas, or tags. Task creation only proposes drafts. Stage plans require empty-by-default user selection and explicit per-stage confirmation in Things. Never split or bypass review. Delete is disabled.',
    });
  }

  if (method === 'ping') {
    return ok({});
  }

  if (method === 'tools/list') {
    return ok({
      tools: THINGS_AGENT_TOOLS.map(tool => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: {
          title: tool.title,
          readOnlyHint: tool.readOnly,
          destructiveHint: false,
          idempotentHint: tool.readOnly,
          openWorldHint: false,
        },
      })),
    });
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const tool = findThingsTool(toolName);
    if (!tool) return err(-32602, `Unknown tool: ${toolName}`);
    if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
      return err(-32602, 'Invalid params: arguments must be a JSON object');
    }
    const toolArgs = params.arguments || {};
    try {
      const result = await tool.execute(service, toolArgs);
      return ok({
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        structuredContent: result,
        isError: false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return ok({
        content: [{ type: 'text', text: message }],
        isError: true,
      });
    }
  }

  return err(-32601, `Method not found: ${method}`);
}

export function createThingsHttpHandler(service: ThingsAgentService, meta: RouterMeta) {
  return async (request: IServerRequest): Promise<IHttpResponse> => {
    const method = (request.request?.method || 'GET').toUpperCase();
    const path = normalizePath(request.context?.path || '/');

    try {
      // ── MCP Streamable HTTP endpoint ──
      if (path === '/mcp') {
        if (method === 'GET') {
          return jsonResponse(405, { error: 'SSE stream is not offered; use POST JSON-RPC 2.0' }, { Allow: ['POST, DELETE'] });
        }
        if (method === 'DELETE') {
          return emptyResponse(204);
        }
        if (method !== 'POST') {
          return jsonResponse(405, { error: `Method ${method} not allowed` }, { Allow: ['POST, DELETE'] });
        }
        let payload: any;
        try {
          payload = await readJsonBody(request, { allowEmpty: false });
        } catch (parseErr) {
          return jsonResponse(400, {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: parseErr instanceof Error ? parseErr.message : 'Parse error' },
          });
        }
        if (Array.isArray(payload)) {
          if (!payload.length) {
            return jsonResponse(400, {
              jsonrpc: '2.0',
              id: null,
              error: { code: -32600, message: 'Empty JSON-RPC batch' },
            });
          }
          const responses: Record<string, any>[] = [];
          for (const item of payload) {
            const res = await handleMcpMessage(item, service, meta);
            if (res.payload !== null) responses.push(res.payload);
          }
          return responses.length ? jsonResponse(200, responses) : emptyResponse(202);
        }
        const response = await handleMcpMessage(payload, service, meta);
        return response.payload === null ? emptyResponse(response.status) : jsonResponse(response.status, response.payload);
      }

      // ── Skill & one-click installer endpoints ──
      if (method === 'GET' && (path === '/skill' || path === '/SKILL.md')) {
        return textResponse(200, 'text/markdown; charset=utf-8', CODEX_SKILL_MARKDOWN);
      }
      if (method === 'GET' && path === '/install.ps1') {
        return textResponse(200, 'text/plain; charset=utf-8', buildPowerShellInstallerScript(meta.name || 'siyuan-things'));
      }
      if (method === 'GET' && path === '/install.sh') {
        return textResponse(200, 'text/x-shellscript; charset=utf-8', buildBashInstallerScript(meta.name || 'siyuan-things'));
      }

      // ── Health / discovery endpoint ──
      if (method === 'GET' && (path === '/status' || path === '/api/v1/status')) {
        const storage = await service.getStatus();
        return jsonResponse(200, {
          name: meta.name,
          version: meta.version,
          platform: meta.platform,
          status: 'running',
          permissions: ['read', 'create', 'update', 'complete'],
          storage,
          endpoints: {
            mcp: `/plugin/private/${meta.name}/mcp`,
            skill: `/plugin/private/${meta.name}/skill`,
            installPs1: `/plugin/private/${meta.name}/install.ps1`,
            installSh: `/plugin/private/${meta.name}/install.sh`,
            goal: `/plugin/private/${meta.name}/api/v1/goal`,
            drafts: `/plugin/private/${meta.name}/api/v1/drafts`,
            schedule: `/plugin/private/${meta.name}/api/v1/goal/today`,
            context: `/plugin/private/${meta.name}/api/v1/context`,
            tasks: `/plugin/private/${meta.name}/api/v1/tasks`,
            projects: `/plugin/private/${meta.name}/api/v1/projects`,
            tags: `/plugin/private/${meta.name}/api/v1/tags`,
          },
          tools: THINGS_AGENT_TOOLS.map(t => t.name),
        });
      }

      // ── Enforce non-destructive policy on all REST resources ──
      if (method === 'DELETE' && path.indexOf('/api/v1/') === 0) {
        return jsonResponse(
          405,
          { error: '外部智能体接口仅支持查询、创建、修改与完成，不支持删除操作' },
          { Allow: ['GET, POST, PATCH, PUT'] },
        );
      }

      if (path === '/api/v1/drafts' && method === 'GET')
        return jsonResponse(200,await service.drafts(firstQuery(request.url?.query,'id')));
      if (path === '/api/v1/drafts' && method === 'POST')
        return jsonResponse(202,await service.propose(await readJsonBody(request,{requireObject:true})));
      if (path === '/api/v1/goal' && method === 'GET')
        return jsonResponse(200,await service.getGoal(firstQuery(request.url?.query,'projectId') || ''));
      if (path === '/api/v1/goal' && method === 'PATCH')
        return jsonResponse(200,await service.updateGoal(await readJsonBody(request,{requireObject:true})));
      if (path === '/api/v1/goal/today' && method === 'POST')
        return jsonResponse(200,await service.scheduleStage(await readJsonBody(request,{requireObject:true})));

      // ── GET /api/v1/context ──
      if (method === 'GET' && path === '/api/v1/context') {
        return jsonResponse(200, await service.getContext());
      }

      // ── GET /api/v1/tasks ──
      if (method === 'GET' && path === '/api/v1/tasks') {
        const q = request.url?.query;
        const limitRaw = firstQuery(q, 'limit');
        const parsedLimit = limitRaw !== undefined && limitRaw.trim() !== '' ? Number(limitRaw) : undefined;
        const result = await service.listTasks({
          view: firstQuery(q, 'view'),
          status: firstQuery(q, 'status'),
          project: firstQuery(q, 'project') || firstQuery(q, 'projectId'),
          area: firstQuery(q, 'area') || firstQuery(q, 'areaId'),
          tag: firstQuery(q, 'tag') || firstQuery(q, 'tagId'),
          priority: firstQuery(q, 'priority'),
          query: firstQuery(q, 'query') || firstQuery(q, 'q'),
          includeSubtasks: parseBoolParam(firstQuery(q, 'includeSubtasks')),
          includeArchived: parseBoolParam(firstQuery(q, 'includeArchived')),
          limit: parsedLimit,
        });
        return jsonResponse(200, result);
      }

      // ── POST /api/v1/tasks ──
      if (method === 'POST' && path === '/api/v1/tasks') {
        const body = await readJsonBody(request, { requireObject: true });
        return jsonResponse(202, await service.propose(body,true));
      }

      // ── /api/v1/tasks/:id[/complete|/update] ──
      const taskMatch = /^\/api\/v1\/tasks\/([^/]+?)(?:\/(complete|update))?$/.exec(path);
      if (taskMatch) {
        let taskId: string;
        try {
          taskId = decodeURIComponent(taskMatch[1]);
        } catch {
          throw new HttpError(400, '无效的任务 ID 编码');
        }
        const subAction = taskMatch[2];
        if (!subAction && method === 'GET') {
          return jsonResponse(200, { task: await service.getTask(taskId) });
        }
        if ((!subAction && (method === 'PATCH' || method === 'PUT')) || (subAction === 'update' && method === 'POST')) {
          const body = await readJsonBody(request, { requireObject: true });
          return jsonResponse(200, await service.updateTask({ ...body, id: taskId }));
        }
        if (subAction === 'complete' && method === 'POST') {
          const body = await readJsonBody(request, { requireObject: true });
          return jsonResponse(200, await service.completeTask({ ...body, id: taskId }));
        }
      }

      // ── POST /api/v1/projects ──
      if (method === 'POST' && path === '/api/v1/projects') {
        const body = await readJsonBody(request, { requireObject: true });
        return jsonResponse(201, await service.createProject(body));
      }

      // ── POST /api/v1/tags ──
      if (method === 'POST' && path === '/api/v1/tags') {
        const body = await readJsonBody(request, { requireObject: true });
        return jsonResponse(201, await service.createTag(body));
      }

      return jsonResponse(404, { error: `Not found: ${method} ${path}` });
    } catch (error) {
      if (error instanceof HttpError || error instanceof KernelApiError) {
        return jsonResponse(error.statusCode, { error: error.message });
      }
      const message = error instanceof Error ? error.message : String(error);
      const statusCode = /未找到|不存在/.test(message) ? 404
        : /正在进行|未完成|冲突/.test(message) ? 409
        : /无效|无法解析|不能为空|必须|不支持|仅支持|请提供|不能同时|存在多个|包含图片/.test(message) ? 400
        : 500;
      return jsonResponse(statusCode, { error: message });
    }
  };
}
