import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { agentBaseUrl, windowsInstallCommand } from '../src/utils/agentInstall.ts';
import { buildPowerShellInstallerScript, CODEX_SKILL_MARKDOWN } from '../src/kernel/skillBundle.ts';

test('desktop installation keeps the kernel port and leaves remote HTTPS untouched', () => {
  assert.equal(agentBaseUrl('https://127.0.0.1:6588'), 'http://127.0.0.1:6588');
  assert.equal(agentBaseUrl('https://localhost:6806'), 'http://localhost:6806');
  assert.equal(agentBaseUrl('https://[::1]:6588'), 'http://[::1]:6588');
  assert.equal(agentBaseUrl('null'), 'http://127.0.0.1:6806');
  for (const origin of ['https://127.0.0.1', 'https://127.0.0.1.example.org:6588',
    'https://192.168.1.2:6588', 'https://example.org', 'http://127.0.0.1:6588']) {
    assert.equal(agentBaseUrl(origin), origin);
  }
  const cmd = windowsInstallCommand(agentBaseUrl('https://127.0.0.1:6588'), 'siyuan-things');
  assert.match(cmd, /Read-Host .* -AsSecureString/);
  assert.doesNotMatch(cmd, /SkipCertificateCheck|ServerCertificateValidationCallback|https:/);
  const automatic = windowsInstallCommand('http://127.0.0.1:6588', 'siyuan-things', "a'b$xyz");
  assert.doesNotMatch(automatic, /Read-Host/);
  assert.ok(automatic.includes("$token = 'a''b$xyz'"));
});

test('Windows PowerShell installs the skill and updates only the Things MCP server', {
  skip: process.platform !== 'win32',
}, async t => {
  const home = mkdtempSync(join(tmpdir(), 'things-ps-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.codex'));
  for (const dir of ['.agents','.codex']) {
    mkdirSync(join(home,dir,'skills/siyuan-things'),{recursive:true});
    writeFileSync(join(home,dir,'skills/siyuan-things/SKILL.md'),'obsolete');
  }
  const config = join(home, '.codex', 'config.toml');
  writeFileSync(config, '[mcp_servers.siyuan-things]\nurl = "old"\n[other]\nkeep = true\n');
  const requests: string[] = [];
  const server = createServer((req, res) => {
    if (req.headers.authorization !== 'Token test-token') return res.writeHead(401).end();
    requests.push(req.url!);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    // Redirect both destinations to the sandbox even if the test runs under a real Codex profile.
    res.end(req.url?.endsWith('/install.ps1')
      ? buildPowerShellInstallerScript().replaceAll('$HOME', '$env:THINGS_TEST_HOME')
      : CODEX_SKILL_MARKDOWN);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = agentBaseUrl('https://127.0.0.1:' + address.port);
  const program = windowsInstallCommand(base, 'siyuan-things', 'test-token');
  await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(program, 'utf16le').toString('base64')], {
    env: { ...process.env, THINGS_TEST_HOME: home }, timeout: 15000,
  });
  assert.deepEqual(requests, ['/plugin/private/siyuan-things/install.ps1', '/plugin/private/siyuan-things/skill']);
  const result = readFileSync(config, 'utf8');
  assert.ok(result.includes('[other]\nkeep = true'));
  assert.ok(result.includes(base + '/plugin/private/siyuan-things/mcp'));
  assert.ok(result.includes('Token test-token'));
  assert.doesNotMatch(result, /old/);
  for (const dir of ['.agents', '.codex']) {
    assert.equal(readFileSync(join(home, dir, 'skills/siyuan-things/SKILL.md'), 'utf8'),
      CODEX_SKILL_MARKDOWN.replaceAll('http://127.0.0.1:6806', base));
  }
});

test('repository installer updates both isolated skill copies', async t => {
  const home = mkdtempSync(join(tmpdir(), 'things-node-'));
  t.after(() => rmSync(home, { recursive:true, force:true }));
  const files = ['.agents','.codex'].map(dir => join(home,dir,'skills/siyuan-things'));
  for (const dir of files) {
    mkdirSync(dir,{recursive:true});
    writeFileSync(join(dir,'SKILL.md'),'obsolete');
  }
  const env = {...process.env,HOME:home,USERPROFILE:home};
  const check = await promisify(execFile)(process.execPath,['-p','require("os").homedir()'],{env});
  assert.equal(check.stdout.trim(),home);
  await promisify(execFile)(process.execPath,['scripts/install-codex-skill.mjs','--skip-mcp'],{env});
  for (const dir of files) assert.equal(readFileSync(join(dir,'SKILL.md'),'utf8').replaceAll('\r\n','\n'),CODEX_SKILL_MARKDOWN);
});
