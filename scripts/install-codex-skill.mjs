#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const sourceSkill = path.join(repoRoot, 'docs', 'codex-skill', 'siyuan-things', 'SKILL.md');

if (!fs.existsSync(sourceSkill)) {
  console.error(`Skill source not found: ${sourceSkill}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const readArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
};
const baseUrl = readArg('--url', process.env.SIYUAN_BASE_URL || 'http://127.0.0.1:6806').replace(/\/+$/, '');
const token = readArg('--token', process.env.SIYUAN_API_TOKEN || '');
const skipMcp = args.includes('--skip-mcp');

if (/[\r\n\0]/.test(baseUrl) || /[\r\n\0]/.test(token)) {
  console.error('Error: --url and --token must not contain newlines or null characters.');
  process.exit(1);
}

const tomlEscape = (value) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

function upsertThingsMcpSection(existing, mcpUrl, apiToken) {
  const lines = existing ? existing.replace(/\r\n/g, '\n').split('\n') : [];
  const kept = [];
  let skipping = false;
  for (const line of lines) {
    if (/^\[mcp_servers\.(?:siyuan-things|"siyuan-things")(?:\.[^\]]+)?\]\s*$/.test(line)) {
      skipping = true;
      continue;
    }
    if (/^\[/.test(line)) {
      skipping = false;
    }
    if (!skipping) kept.push(line);
  }
  const cleaned = kept.join('\n').trimEnd();
  const block = [
    '[mcp_servers.siyuan-things]',
    `url = "${tomlEscape(mcpUrl)}"`,
    `http_headers = { Authorization = "Token ${tomlEscape(apiToken)}" }`,
  ].join('\n');
  return cleaned ? `${cleaned}\n\n${block}\n` : `${block}\n`;
}

const home = os.homedir();
const content = fs.readFileSync(sourceSkill, 'utf8');
const targets = [
  path.join(home, '.agents', 'skills', 'siyuan-things', 'SKILL.md'),
  path.join(home, '.codex', 'skills', 'siyuan-things', 'SKILL.md'),
];

for (const dest of targets) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content, 'utf8');
  console.log(`[OK] Installed skill: ${dest}`);
}

if (!skipMcp && token) {
  const codexDir = path.join(home, '.codex');
  const configPath = path.join(codexDir, 'config.toml');
  fs.mkdirSync(codexDir, { recursive: true });
  const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : '';
  const updated = upsertThingsMcpSection(existing, `${baseUrl}/plugin/private/siyuan-things/mcp`, token);
  fs.writeFileSync(configPath, updated, { encoding: 'utf8', mode: 0o600 });
  console.log(`[OK] Updated Codex MCP config: ${configPath}`);
} else if (!skipMcp) {
  console.log('[TIP] Skill installed. Pass --token <SIYUAN_API_TOKEN> (or set SIYUAN_API_TOKEN) to also write ~/.codex/config.toml.');
}

console.log('Done! Restart Codex to load the siyuan-things skill.');
