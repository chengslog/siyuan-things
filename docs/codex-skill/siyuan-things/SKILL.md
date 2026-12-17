---
name: siyuan-things
description: Manage GTD tasks in SiYuan Note's Things plugin (siyuan-things). Use whenever the user asks to record, remember, add, list, search, update, reschedule, or complete tasks/todos in Things or SiYuan Things.
---

# SiYuan Things Task Manager

Use this skill to read, create, update, and complete tasks in the user's local **SiYuan Things** (`siyuan-things`) plugin.

> Safety policy: This integration supports **read, create, update, and complete** only. Deletion is intentionally disabled.

## Preferred Channel: MCP Tools (`siyuan-things`)

If the `siyuan-things` MCP server is connected, call its tools directly:

- `things_get_context` — Fetch today's date, view counts, and all existing `areas`, `projects` (with `headings`), and `tags`.
- `things_list_tasks` — List/search tasks by `view` (`inbox`, `today`, `upcoming`, `anytime`, `someday`, `logbook`, `all`), `project`, `area`, `tag`, `status`, `priority`, or `query`.
- `things_get_task` — Fetch full details and checklist for a single task ID.
- `things_create_task` — Create a task (optionally with `checklist` subtasks, `project`, `area`, `heading`, `tags`, `startDate`, `deadline`, `priority`, `repeatRule`, `notes`).
- `things_update_task` — Modify task fields, append notes (`appendNotes`), add/remove tags (`addTags`/`removeTags`), or add/toggle checklist items (`addChecklist`/`toggleChecklist`). Pass `null` to clear optional date/project/area/heading/repeatRule fields.
- `things_complete_task` — Mark a task `done` (or `reopen: true` to mark `todo`), optionally with `completeSubtasks: true`.
- `things_create_project` — Create a new project when the user explicitly asks for one.
- `things_create_tag` — Create a new tag when the user explicitly asks for one.

## Workflow Rules

1. **Resolve existing projects / areas / tags first**: Whenever the user mentions a project, area, heading, or tag (or asks you to categorize a task), call `things_get_context` first so you match exact existing names instead of creating typos or duplicates.
2. **Respect Things 3 placement semantics**:
   - Unscheduled task with no project/area → goes to **Inbox** automatically.
   - Task assigned to a `project` → pass `project` only (do NOT also pass `area`, because projects inherit their area).
   - Task scheduled for `"today"` / `"tomorrow"` / `"YYYY-MM-DD"` / `"YYYY-MM-DD HH:mm"` → pass `startDate`. Do not set `someday: true` together with `startDate`.
   - Hard due date ("截止到周五") → pass `deadline`.
3. **Never silently overwrite rich notes**: Prefer `appendNotes` when adding follow-up progress to an existing task instead of replacing `notes`.
4. **Confirm concisely**: After creating/updating/completing, report the task title, scheduled date/deadline, project/area, tags, and checklist count.

## Fallback Channel: Local Private HTTP API (No MCP Required)

If MCP tools are unavailable in the current session, call SiYuan's local kernel plugin HTTP API directly (default base URL `http://127.0.0.1:6806`, auth header `Authorization: Token <SIYUAN_API_TOKEN>`):

| Action | Method & Path |
|---|---|
| Health check | `GET /plugin/private/siyuan-things/status` |
| Workspace context | `GET /plugin/private/siyuan-things/api/v1/context` |
| List/search tasks | `GET /plugin/private/siyuan-things/api/v1/tasks?view=today&q=...` |
| Get single task | `GET /plugin/private/siyuan-things/api/v1/tasks/:id` |
| Create task | `POST /plugin/private/siyuan-things/api/v1/tasks` |
| Update task | `PATCH /plugin/private/siyuan-things/api/v1/tasks/:id` |
| Complete / reopen task | `POST /plugin/private/siyuan-things/api/v1/tasks/:id/complete` |
| Create project | `POST /plugin/private/siyuan-things/api/v1/projects` |
| Create tag | `POST /plugin/private/siyuan-things/api/v1/tags` |

### PowerShell Example

```powershell
$headers = @{ Authorization = "Token $env:SIYUAN_API_TOKEN"; "Content-Type" = "application/json; charset=utf-8" }
$base = "http://127.0.0.1:6806/plugin/private/siyuan-things/api/v1"

# 1. Read workspace projects/areas/tags
Invoke-RestMethod -Uri "$base/context" -Headers $headers

# 2. Create a task
$body = @{
  title = "明天下午3点提交方案"
  startDate = "tomorrow"
  project = "品牌筹备"
  tags = @("重要")
  checklist = @("核对最终报价", "导出 PDF")
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "$base/tasks" -Headers $headers -Body ([System.Text.Encoding]::UTF8.GetBytes($body))
```

### curl Example

```bash
curl -sS -X POST "http://127.0.0.1:6806/plugin/private/siyuan-things/api/v1/tasks" \
  -H "Authorization: Token ${SIYUAN_API_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"title":"检查 CI 构建","startDate":"today","priority":"high","tags":["BUG"]}'
```
