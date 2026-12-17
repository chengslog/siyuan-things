<#
.SYNOPSIS
  一键安装 SiYuan Things 的 Codex Skill（可选同时写入 Codex MCP 配置）。
.EXAMPLE
  # 仅安装 Skill：
  powershell -ExecutionPolicy Bypass -File .\scripts\install-codex-skill.ps1
  # 安装 Skill 并自动配置 Codex MCP：
  powershell -ExecutionPolicy Bypass -File .\scripts\install-codex-skill.ps1 -Token "你的思源API_Token"
#>
param(
  [string]$BaseUrl = "http://127.0.0.1:6806",
  [string]$Token = $env:SIYUAN_API_TOKEN,
  [switch]$SkipMcp
)

$ErrorActionPreference = 'Stop'
if ($BaseUrl -match '[\r\n\0]' -or ($Token -and $Token -match '[\r\n\0]')) {
  throw 'BaseUrl 或 Token 不能包含换行符或空字符'
}
$repoRoot = Split-Path -Parent $PSScriptRoot
$sourceSkill = Join-Path $repoRoot 'docs\codex-skill\siyuan-things\SKILL.md'
if (-not (Test-Path $sourceSkill)) {
  throw "找不到 Skill 源文件：$sourceSkill"
}

$skillContent = [System.IO.File]::ReadAllText($sourceSkill, [System.Text.UTF8Encoding]::new($false))
$targets = @(
  (Join-Path $HOME '.agents\skills\siyuan-things\SKILL.md'),
  (Join-Path $HOME '.codex\skills\siyuan-things\SKILL.md')
)

foreach ($dest in $targets) {
  New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
  [System.IO.File]::WriteAllText($dest, $skillContent, [System.Text.UTF8Encoding]::new($false))
  Write-Host "[OK] 已安装 Skill: $dest" -ForegroundColor Green
}

if (-not $SkipMcp -and $Token) {
  $BaseUrl = $BaseUrl.TrimEnd('/')
  $codexDir = Join-Path $HOME '.codex'
  $configPath = Join-Path $codexDir 'config.toml'
  New-Item -ItemType Directory -Force -Path $codexDir | Out-Null
  $escapedUrl = "$BaseUrl/plugin/private/siyuan-things/mcp".Replace('\', '\\').Replace('"', '\"')
  $escapedToken = $Token.Replace('\', '\\').Replace('"', '\"')
  $block = "[mcp_servers.siyuan-things]`nurl = `"$escapedUrl`"`nhttp_headers = { Authorization = `"Token $escapedToken`" }`n"
  $existing = if (Test-Path $configPath) { [System.IO.File]::ReadAllText($configPath, [System.Text.UTF8Encoding]::new($false)) } else { '' }
  $pattern = '(?ms)^\[mcp_servers\.(?:"siyuan-things"|siyuan-things)(?:\.[^\]]+)?\]\r?\n.*?(?=^\[|\z)'
  $cleaned = [System.Text.RegularExpressions.Regex]::Replace($existing, $pattern, [System.Text.RegularExpressions.MatchEvaluator]{ param($m) '' }).TrimEnd()
  $updated = if ($cleaned.Length -gt 0) { $cleaned + "`n`n" + $block } else { $block }
  [System.IO.File]::WriteAllText($configPath, $updated, [System.Text.UTF8Encoding]::new($false))
  Write-Host "[OK] 已写入 Codex MCP 配置: $configPath" -ForegroundColor Green
} elseif (-not $SkipMcp) {
  Write-Host "[TIP] 未传入 -Token，仅安装了 Skill。如需一并配置 MCP，可带上 -Token `"你的思源API_Token`" 重新运行，或在 Things 设置 -> 外部智能体 中一键复制完整命令。" -ForegroundColor Yellow
}

Write-Host "完成！重启 Codex 即可生效。" -ForegroundColor Cyan
