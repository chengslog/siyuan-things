/**
 * Single source of truth for the embedded siyuan-things Codex Skill
 * and one-click installer scripts served by the SiYuan kernel plugin.
 */

export const CODEX_SKILL_NAME = 'siyuan-things';

export const CODEX_SKILL_MARKDOWN = `---
name: siyuan-things
description: Manage GTD tasks in SiYuan Note's Things plugin (siyuan-things). Use whenever the user asks to record, remember, add, list, search, update, reschedule, or complete tasks/todos in Things or SiYuan Things.
---

# SiYuan Things Task Manager

Use this skill to read, create, update, and complete tasks in the user's local **SiYuan Things** (\`siyuan-things\`) plugin.

> Safety policy: This integration supports **read, create, update, and complete** only. Deletion is intentionally disabled.

## Preferred Channel: MCP Tools (\`siyuan-things\`)

If the \`siyuan-things\` MCP server is connected, call its tools directly:

- \`things_get_context\` — Fetch today's date, view counts, and all existing \`areas\`, \`projects\` (with \`headings\`), and \`tags\`.
- \`things_list_tasks\` — List/search tasks by \`view\` (\`inbox\`, \`today\`, \`upcoming\`, \`anytime\`, \`someday\`, \`logbook\`, \`all\`), \`project\`, \`area\`, \`tag\`, \`status\`, \`priority\`, or \`query\`.
- \`things_get_task\` — Fetch full details and checklist for a single task ID.
- \`things_create_task\` — Create a task (optionally with \`checklist\` subtasks, \`project\`, \`area\`, \`heading\`, \`tags\`, \`startDate\`, \`deadline\`, \`priority\`, \`repeatRule\`, \`notes\`).
- \`things_update_task\` — Modify task fields, append notes (\`appendNotes\`), add/remove tags (\`addTags\`/\`removeTags\`), or add/toggle checklist items (\`addChecklist\`/\`toggleChecklist\`). Pass \`null\` to clear optional date/project/area/heading/repeatRule fields.
- \`things_complete_task\` — Mark a task \`done\` (or \`reopen: true\` to mark \`todo\`), optionally with \`completeSubtasks: true\`.
- \`things_create_project\` — Create a new project when the user explicitly asks for one.
- \`things_create_tag\` — Create a new tag when the user explicitly asks for one.

## Workflow Rules

1. **Resolve existing projects / areas / tags first**: Whenever the user mentions a project, area, heading, or tag (or asks you to categorize a task), call \`things_get_context\` first so you match exact existing names instead of creating typos or duplicates.
2. **Respect Things 3 placement semantics**:
   - Unscheduled task with no project/area → goes to **Inbox** automatically.
   - Task assigned to a \`project\` → pass \`project\` only (do NOT also pass \`area\`, because projects inherit their area).
   - Task scheduled for \`"today"\` / \`"tomorrow"\` / \`"YYYY-MM-DD"\` / \`"YYYY-MM-DD HH:mm"\` → pass \`startDate\`. Do not set \`someday: true\` together with \`startDate\`.
   - Hard due date ("截止到周五") → pass \`deadline\`.
3. **Never silently overwrite rich notes**: Prefer \`appendNotes\` when adding follow-up progress to an existing task instead of replacing \`notes\`.
4. **Confirm concisely**: After creating/updating/completing, report the task title, scheduled date/deadline, project/area, tags, and checklist count.

## Fallback Channel: Local Private HTTP API (No MCP Required)

If MCP tools are unavailable in the current session, call SiYuan's local kernel plugin HTTP API directly (default base URL \`http://127.0.0.1:6806\`, auth header \`Authorization: Token <SIYUAN_API_TOKEN>\`):

| Action | Method & Path |
|---|---|
| Health check | \`GET /plugin/private/siyuan-things/status\` |
| Workspace context | \`GET /plugin/private/siyuan-things/api/v1/context\` |
| List/search tasks | \`GET /plugin/private/siyuan-things/api/v1/tasks?view=today&q=...\` |
| Get single task | \`GET /plugin/private/siyuan-things/api/v1/tasks/:id\` |
| Create task | \`POST /plugin/private/siyuan-things/api/v1/tasks\` |
| Update task | \`PATCH /plugin/private/siyuan-things/api/v1/tasks/:id\` |
| Complete / reopen task | \`POST /plugin/private/siyuan-things/api/v1/tasks/:id/complete\` |
| Create project | \`POST /plugin/private/siyuan-things/api/v1/projects\` |
| Create tag | \`POST /plugin/private/siyuan-things/api/v1/tags\` |

### PowerShell Example

\`\`\`powershell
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
\`\`\`

### curl Example

\`\`\`bash
curl -sS -X POST "http://127.0.0.1:6806/plugin/private/siyuan-things/api/v1/tasks" \\
  -H "Authorization: Token \${SIYUAN_API_TOKEN}" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"检查 CI 构建","startDate":"today","priority":"high","tags":["BUG"]}'
\`\`\`
`;

export function buildPowerShellInstallerScript(pluginName = 'siyuan-things'): string {
  const safePlugin = pluginName.replace(/[^a-zA-Z0-9._-]/g, '');
  return `# One-click installer for SiYuan Things Codex Skill + MCP config (Windows PowerShell)
param(
  [string]$BaseUrl = "http://127.0.0.1:6806",
  [string]$Token = $env:SIYUAN_API_TOKEN,
  [switch]$SkipMcp
)
$ErrorActionPreference = 'Stop'
if (-not $Token) {
  $Token = Read-Host '请输入思源 API Token（在思源 设置 -> 关于 -> API token 复制）'
}
if ($BaseUrl -match '[\\r\\n\\0]' -or $Token -match '[\\r\\n\\0]') {
  throw 'BaseUrl 或 Token 不能包含换行符或空字符'
}
$BaseUrl = $BaseUrl.TrimEnd('/')
$headers = @{ Authorization = "Token $Token" }
$skillContent = Invoke-RestMethod -Uri "$BaseUrl/plugin/private/${safePlugin}/skill" -Headers $headers -MaximumRedirection 0
if (-not $skillContent -or ($skillContent -notmatch 'name:\\s*siyuan-things')) {
  throw '拉取 SKILL.md 失败，请确认思源已运行且 Things 插件已启用'
}
$skillContent = $skillContent.Replace('http://127.0.0.1:6806', $BaseUrl)
$targets = @(
  (Join-Path $HOME '.agents\\skills\\siyuan-things\\SKILL.md'),
  (Join-Path $HOME '.codex\\skills\\siyuan-things\\SKILL.md')
)
foreach ($dest in $targets) {
  New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
  [System.IO.File]::WriteAllText($dest, $skillContent, [System.Text.UTF8Encoding]::new($false))
  Write-Host "[OK] 已安装 Skill: $dest" -ForegroundColor Green
}
if (-not $SkipMcp) {
  $codexDir = Join-Path $HOME '.codex'
  $configPath = Join-Path $codexDir 'config.toml'
  New-Item -ItemType Directory -Force -Path $codexDir | Out-Null
  $escapedUrl = "$BaseUrl/plugin/private/${safePlugin}/mcp".Replace('\\', '\\\\').Replace('"', '\\"')
  $escapedToken = $Token.Replace('\\', '\\\\').Replace('"', '\\"')
  $block = "[mcp_servers.siyuan-things]\`nurl = \`"$escapedUrl\`"\`nhttp_headers = { Authorization = \`"Token $escapedToken\`" }\`n"
  $existing = if (Test-Path $configPath) { [System.IO.File]::ReadAllText($configPath, [System.Text.UTF8Encoding]::new($false)) } else { '' }
  $pattern = '(?ms)^\\[mcp_servers\\.(?:"siyuan-things"|siyuan-things)(?:\\.[^\\]]+)?\\]\\r?\\n.*?(?=^\\[|\\z)'
  $cleaned = [System.Text.RegularExpressions.Regex]::Replace($existing, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) '' }).TrimEnd()
  $updated = if ($cleaned.Length -gt 0) { $cleaned + "\`n\`n" + $block } else { $block }
  [System.IO.File]::WriteAllText($configPath, $updated, [System.Text.UTF8Encoding]::new($false))
  Write-Host "[OK] 已更新 Codex MCP 配置: $configPath" -ForegroundColor Green
}
Write-Host '安装完成！请重启 Codex 后直接对它说「帮我在 Things 里记个任务...」。' -ForegroundColor Cyan
`;
}

export function buildBashInstallerScript(pluginName = 'siyuan-things'): string {
  const safePlugin = pluginName.replace(/[^a-zA-Z0-9._-]/g, '');
  return `#!/usr/bin/env bash
set -euo pipefail

BASE_URL="\${1:-\${SIYUAN_BASE_URL:-http://127.0.0.1:6806}}"
TOKEN="\${2:-\${SIYUAN_API_TOKEN:-}}"
BASE_URL="\${BASE_URL%/}"

if [ -z "$TOKEN" ]; then
  if [ -r /dev/tty ]; then
    read -r -p "请输入思源 API Token（思源 设置 -> 关于 -> API token）: " TOKEN < /dev/tty
  else
    echo "[ERR] 请通过参数或 SIYUAN_API_TOKEN 环境变量传入思源 API Token" >&2
    exit 1
  fi
fi

case "$BASE_URL$TOKEN" in
  *$'\\n'*|*$'\\r'*)
    echo "[ERR] BaseUrl 或 Token 不能包含换行符" >&2
    exit 1
    ;;
esac

CURL_CFG="$(mktemp)"
chmod 600 "$CURL_CFG"
trap 'rm -f "$CURL_CFG"' EXIT
printf 'header = "Authorization: Token %s"\\n' "\${TOKEN//\\"/\\\\\\"}" > "$CURL_CFG"

SKILL_CONTENT="$(curl -fsSL --config "$CURL_CFG" "$BASE_URL/plugin/private/${safePlugin}/skill")"
if ! printf '%s\\n' "$SKILL_CONTENT" | grep -qE '^name:[[:space:]]*siyuan-things'; then
  echo "[ERR] 拉取 SKILL.md 失败，请确认思源已运行且 Things 插件已启用" >&2
  exit 1
fi

for DIR in "$HOME/.agents/skills/siyuan-things" "$HOME/.codex/skills/siyuan-things"; do
  mkdir -p "$DIR"
  printf '%s\\n' "$SKILL_CONTENT" > "$DIR/SKILL.md"
  echo "[OK] 已安装 Skill: $DIR/SKILL.md"
done

CONFIG="$HOME/.codex/config.toml"
mkdir -p "$HOME/.codex"
MCP_URL="$BASE_URL/plugin/private/${safePlugin}/mcp"
ESC_URL="\${MCP_URL//\\\\/\\\\\\\\}"
ESC_URL="\${ESC_URL//\\"/\\\\\\"}"
ESC_TOK="\${TOKEN//\\\\/\\\\\\\\}"
ESC_TOK="\${ESC_TOK//\\"/\\\\\\"}"

TMP_CFG="$(mktemp)"
chmod 600 "$TMP_CFG"
if [ -f "$CONFIG" ]; then
  awk '
    /^\\[mcp_servers\\.(siyuan-things|"siyuan-things")(\\.[^\\]]+)?\\][[:space:]]*$/ { skip=1; next }
    /^\\[/ { skip=0 }
    !skip { print }
  ' "$CONFIG" > "$TMP_CFG"
fi
if [ -s "$TMP_CFG" ]; then
  printf '\\n' >> "$TMP_CFG"
fi
{
  printf '[mcp_servers.siyuan-things]\\n'
  printf 'url = "%s"\\n' "$ESC_URL"
  printf 'http_headers = { Authorization = "Token %s" }\\n' "$ESC_TOK"
} >> "$TMP_CFG"
mv "$TMP_CFG" "$CONFIG"
chmod 600 "$CONFIG"
echo "[OK] 已更新 Codex MCP 配置: $CONFIG"
echo "安装完成！请重启 Codex 后直接对它说「帮我在 Things 里记个任务...」。"
`;
}
