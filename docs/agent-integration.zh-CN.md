# 外部智能体接入指南（Codex / Claude Code / MCP / HTTP API）

`siyuan-things` 通过思源内核插件（`kernel.js`）原生向外部智能体暴露任务管理能力，**无需额外启动 Node/Python 后台进程**，只要思源笔记处于运行状态即可调用；写入后会自动通过内核 RPC 通知思源前端实时刷新 Things 界面。

---

## 从 1.x 迁移

**不兼容变更。** 外部智能体调用 `things_create_task` 或 `POST /api/v1/tasks` 时只提交草稿。HTTP 202 表示已受理，任务尚未保存。旧调用方应保留草稿 ID，提示用户到「今天 → 待确认计划」勾选确认，再查询 `savedIds` 并逐项核实。已有任务无需转换。升级后请重启思源，在「Things 设置 → 外部智能体」重新复制并执行安装命令，更新两处 Skill，重启 Codex 并重连 MCP。

先检查 `/status` 的 `storage.goalApiVersion` 和 `storage.draftApiVersion` 均为 1。原有无人值守脚本需增加待确认状态。每个请求使用稳定的 `requestId`，超时重试时保持内容和 ID 不变。多项计划用 `POST /api/v1/drafts`，涉及阶段时先读取目标，再传入项目 ID、最新 revision 和每项的 stageId。每个阶段默认空选，仅确认当前阶段选中的任务。聊天回复不能代替插件内确认。

用 `things_list_drafts` 或 `GET /api/v1/drafts?id=草稿ID` 获取已保存 ID，通过 `things_get_task` 核对实际任务。草稿 24 小时过期，冲突或过期时先核对已存项，避免重复创建。详见 [Skill](./codex-skill/siyuan-things/SKILL.md)。

## 最快方式：一键安装 Skill + 配置 Codex MCP（推荐）

### 方法 A：在 Things 设置里点一下（最省事）
1. 确保已重启思源笔记（让新版 `kernel.js` 生效）。
2. 打开思源 **Things 插件设置 → 外部智能体**。
3. 点击 **「复制 Windows 命令」**，粘贴到 PowerShell 执行。命令自动带上当前思源 API Token，只有读取失败时才需要手动输入。macOS / Linux 请使用对应按钮。
4. 重启 Codex，即可直接对话记任务！

> 该一键命令会从本机运行中的思源内核拉取 `SKILL.md` 并写入 `%USERPROFILE%\.agents\skills\siyuan-things\SKILL.md` 和 `%USERPROFILE%\.codex\skills\siyuan-things\SKILL.md`，同时自动向 `%USERPROFILE%\.codex\config.toml` 写入 `[mcp_servers.siyuan-things]`（不会覆盖已有其他配置）。

### Windows 提示无法建立 SSL/TLS 信任关系

当思源桌面端使用 `https://127.0.0.1:6588` 等本机地址时，PowerShell 可能不信任本机证书。新版命令对带端口的回环地址使用同端口 HTTP，安装脚本、Skill 和 MCP 使用同一地址。请保持思源运行，重新复制命令。旧命令需同时修改下载地址和 `-BaseUrl`，端口以本机为准。远程 HTTPS 地址请保留 HTTPS 并检查证书。

安装命令和 MCP 配置含有 Token，剪贴板和终端历史可能留存记录，请勿分享。若 Token 已泄露，请在思源中重置并更新相关客户端。

### 方法 B：在插件源码目录运行本地一键脚本
Windows PowerShell：
```powershell
# 同时安装 Skill + 写入 Codex MCP 配置
powershell -ExecutionPolicy Bypass -File .\scripts\install-codex-skill.ps1 -Token "你的思源API_Token"

# 若只想安装 Skill（不修改 config.toml）
powershell -ExecutionPolicy Bypass -File .\scripts\install-codex-skill.ps1 -SkipMcp
```

跨平台 Node 命令：
```bash
pnpm run install:skill -- --token "你的思源API_Token"
```

---

## 手动接入方式（如只想配 MCP）

在思源 **设置 → 关于 → API token** 复制 Token，向 `~/.codex/config.toml` 追加：

```toml
[mcp_servers.siyuan-things]
url = "http://127.0.0.1:6806/plugin/private/siyuan-things/mcp"
http_headers = { Authorization = "Token 替换成你的思源API_Token" }
```

---

## 日常使用示例（直接对 Codex 说）

### 添加任务时如何确认

| 你对 Codex 说 | Skill 的处理方式 |
|---|---|
| 「在 Things 里记一下明天交水费」 | 直接提交单项草稿。 |
| 「把这份会议纪要整理成 Things 待办」 | 逐项显示进度、标题和相关日期，等你选择后再提交草稿。 |
| 「把下面这些任务全部添加到 Things」 | 按清单提交待确认计划。 |
| 「只列出计划，先别添加」 | 仅展示草稿。 |

支持点选的客户端会一次显示一张任务选择卡。选中「今天」「明天」「某天」或「暂不排期」并提交，只为当前项准备草稿，仍需在 Things 中确认保存，无需打字确认。默认选中但未提交时不会保存。

点「另选日期」可以选其他日期，点「修改任务」可先调整内容，点「跳过」不会写入。在「更多操作」中可以暂停，或选「剩下的全部确认」为非阶段任务一次提交剩余草稿。已跳过的任务不会补加。

自定义日期或改写标题时可能需要输入文字。客户端不支持点选时，回复当前菜单的选项编号即可。

这是 Codex Skill 的对话行为。已经安装过 Skill 的用户需要更新本机的 `SKILL.md` 并重新打开 Codex。聊天点选不能代替插件内确认。

### 其他常用指令

- 「帮我在 Things 里记个任务：明天下午 3 点提交方案，归到「品牌筹备」，打上「重要」标签，子任务：核对报价、导出 PDF」
- 「看看我 Things 里今天有哪些待办」
- 「把『核对 Logo 来源』这个任务标为完成」
- 「在『研发优化』任务备注里追加一条：已完成压测，响应时间降至 120ms」

---

## 权限边界与安全保护

- **只开放「查 / 建 / 改 / 完成」**：不支持任何删除操作（HTTP `DELETE` 返回 `405`）。
- **认证保护**：全部接口挂载在思源私有插件路由 `/plugin/private/siyuan-things/*` 下，由思源内核强制校验管理员认证与 API Token。
- **数据安全**：
  - 严格遵循 Things V2 原生数据库 Schema、确定性条目 ID（`stableId`）和字段规范。
  - 若前端正在写入或存在未完成恢复记录（`WRITE_INTENT_FILE`），内核会自动等待或安全拒绝。
  - 若任务备注包含图片/附件，拒绝直接覆盖备注内容以防资源丢失（修改其他字段完全不受影响）。

---

## 暴露的 MCP 工具与私有 HTTP 接口

| MCP 工具名 | 对应 HTTP 接口 | 权限 | 说明 |
|---|---|---|---|
| `things_get_context` | `GET /api/v1/context` | 只读 | 获取今日日期、视图统计、全部区域/项目（含分组）/标签 |
| `things_list_tasks` | `GET /api/v1/tasks` | 只读 | 按视图/项目/区域/标签/关键词查询任务（含子任务） |
| `things_get_task` | `GET /api/v1/tasks/:id` | 只读 | 查看单条任务完整详情与子任务 |
| `things_create_task` | `POST /api/v1/tasks` | 写入 | 提交待确认草稿（按名/ID 匹配分类、自然日期、子任务清单） |
| `things_update_task` | `PATCH /api/v1/tasks/:id` | 写入 | 修改任意字段、追加备注、增删标签、增改子任务 |
| `things_complete_task` | `POST /api/v1/tasks/:id/complete` | 写入 | 完成或重新打开任务，可选同步完成子任务 |
| `things_create_project` | `POST /api/v1/projects` | 写入 | 新建项目 |
| `things_create_tag` | `POST /api/v1/tags` | 写入 | 新建标签（同名幂等返回） |
| `things_get_project_goal` | `GET /api/v1/goal` | 只读 | 查看目标和阶段进度 |
| `things_update_project_goal` | `PATCH /api/v1/goal` | 写入 | 更新目标或新增阶段 |
| `things_propose_plan` | `POST /api/v1/drafts` | 草稿 | 提交计划 |
| `things_list_drafts` | `GET /api/v1/drafts` | 只读 | 核对保存结果 |
| `things_schedule_stage` | `POST /api/v1/goal/today` | 排期 | 预览、应用或撤销今天的安排 |

额外辅助端点（均在 `/plugin/private/siyuan-things` 下）：
- `GET /status` — 健康检查与存储模式
- `GET /skill` — 原始 `SKILL.md` 内容
- `GET /install.ps1` / `GET /install.sh` — Windows / macOS-Linux 一键安装脚本
- 思源内置 AI Agent：内核启动时自动通过 `siyuan.agent.registerCapability` 注册插件能力（可在 **思源设置 → AI → Agent 能力** 中管理）。
