import type * as kernel from "siyuan/kernel";
import { createThingsHttpHandler } from "./kernel/httpRouter.ts";
import { KernelThingsStorage, type KernelApiRequest, type KernelHostStorage } from "./kernel/storageAdapter.ts";
import { ThingsAgentService } from "./kernel/thingsService.ts";
import { THINGS_AGENT_TOOLS } from "./kernel/tools.ts";

const api: kernel.ISiyuan = siyuan;
const registeredCapabilities: string[] = [];

const hostStorage: KernelHostStorage = {
  async readJson(name: string) {
    let raw: string;
    try {
      const data = await api.storage.get(name);
      raw = await data.text();
    } catch {
      return undefined;
    }
    if (!raw || !raw.trim()) return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error(`Things 配置文件 JSON 损坏：${name}`);
    }
  },
  async writeJson(name: string, value: any) {
    await api.storage.put(name, JSON.stringify(value));
  },
};

const kernelRequest: KernelApiRequest = async (path, body) => {
  const response = await api.client.fetch(path as kernel.TRequestPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  if (!response.ok) {
    throw new Error(`思源内核 HTTP ${response.status}：${path}`);
  }
  const payload = await response.json();
  if (!payload || payload.code !== 0) {
    throw new Error(`思源数据库请求失败：${payload?.msg || path}`);
  }
  return payload.data;
};

const storage = new KernelThingsStorage(hostStorage, kernelRequest);
const service = new ThingsAgentService(storage, {
  onMutated: async (notice) => {
    await api.logger.info(`[${api.plugin.name}] external mutation: ${notice.action}`, { ids: notice.ids });
    await api.rpc.broadcast("things:external-change", notice);
  },
});

api.plugin.lifecycle.onload = async () => {
  await api.logger.info(`[${api.plugin.name}] kernel plugin loading (v${api.plugin.version})`);

  api.server.private.http.handler = createThingsHttpHandler(service, {
    name: api.plugin.name,
    version: api.plugin.version,
    platform: api.plugin.platform,
  });

  await api.rpc.bind("getAgentStatus", async () => {
    const status = await service.getStatus();
    return {
      plugin: api.plugin.name,
      version: api.plugin.version,
      platform: api.plugin.platform,
      mcpPath: `/plugin/private/${api.plugin.name}/mcp`,
      apiBasePath: `/plugin/private/${api.plugin.name}/api/v1`,
      registeredCapabilities: [...registeredCapabilities],
      storage: status,
    };
  }, "Return Things external agent API & MCP status.");

  if (api.agent && typeof api.agent.registerCapability === "function") {
    for (const tool of THINGS_AGENT_TOOLS) {
      try {
        await api.agent.registerCapability(
          tool.name,
          {
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema as any,
            effects: tool.readOnly ? { localRead: true } : { localRead: true, localWrite: true },
          },
          async (input) => tool.execute(service, input || {}),
        );
        registeredCapabilities.push(tool.name);
      } catch (error) {
        await api.logger.warn(`[${api.plugin.name}] failed to register agent capability ${tool.name}: ${String(error)}`);
      }
    }
  }
};

api.plugin.lifecycle.onrunning = async () => {
  await api.logger.info(`[${api.plugin.name}] kernel agent bridge running`, {
    mcp: `/plugin/private/${api.plugin.name}/mcp`,
    api: `/plugin/private/${api.plugin.name}/api/v1`,
    capabilities: registeredCapabilities.length,
  });
};

api.plugin.lifecycle.onunload = async () => {
  await api.logger.info(`[${api.plugin.name}] kernel plugin unloading`);
  api.server.private.http.handler = null;
  try {
    await api.rpc.unbind("getAgentStatus");
  } catch { /* ignore */ }
  if (api.agent && typeof api.agent.unregisterCapability === "function") {
    for (const name of registeredCapabilities.splice(0, registeredCapabilities.length)) {
      try {
        await api.agent.unregisterCapability(name);
      } catch { /* ignore */ }
    }
  }
};
