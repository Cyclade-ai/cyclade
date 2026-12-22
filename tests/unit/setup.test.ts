import * as assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';

const cli = path.resolve('packages/mcp-server/cyclade-cli.mjs');
const auto = import(pathToFileURL(path.resolve('packages/mcp-server/auto-config.mjs')).href) as
  Promise<typeof import('../../packages/mcp-server/auto-config')>;

function temp(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'cyclade test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(dir: string, ...args: string[]) {
  const env = {
    ...process.env, HOME: dir, USERPROFILE: dir, APPDATA: dir,
    CODEX_HOME: path.join(dir, 'alternative codex'), CYCLADE_HOME: path.join(dir, 'local'),
    CYCLADE_CHROMIUM_PATH: process.execPath, CYCLADE1_ONNX_PATH: '', CYCLADE_POTION_DIR: '',
    CYCLADE_HF_ENDPOINT: 'http://127.0.0.1:1', HF_TOKEN: '', HUGGING_FACE_HUB_TOKEN: '',
  };
  const out = spawnSync(process.execPath, [cli, 'setup', '--json', ...args], { cwd: dir, env, encoding: 'utf8', timeout: 15000 });
  assert.ifError(out.error);
  return { code: out.status, data: JSON.parse(out.stdout), stderr: out.stderr };
}

test('setup preview, invalid input and a cold offline run leave a clean home untouched', t => {
  const dir = temp(t);
  const preview = run(dir, '--dry-run', '--client', 'codex');
  assert.equal(preview.code, 0, JSON.stringify(preview.data));
  assert.equal(preview.data.ready, false);
  assert.equal(preview.data.client.path, path.join(dir, 'alternative codex', 'config.toml'));
  assert.ok(preview.data.needed.includes('cyclade-1-int8.onnx'));
  for (const args of [
    ['--client', 'invalid'], ['--client'], ['--client', 'codex', '--client', 'cursor'],
    ['--all'], ['--allow-commit'], ['--allow-localhost'], ['--dry-run=false'], ['unexpected'],
    ['--offline', '--client', 'cursor'],
  ]) {
    const { code, data } = run(dir, ...args);
    assert.equal(code, 1, JSON.stringify(args));
    assert.equal(data.ready, false);
    assert.equal(data.stage, args.includes('--offline') ? 'models' : 'options');
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('every client round-trips the same local server and preserves unrelated data and comments', async t => {
  const { getAiClientMatrix, configureAiClient, parseJsonc, detectInstalledAiClients } = await auto;
  const dir = temp(t);
  const clients = getAiClientMatrix(dir);
  assert.equal(clients.length, 9);
  const opts = {
    apply: true, preserveExisting: true, nodePath: process.execPath, cliPath: cli,
    cycladeHome: path.join(dir, 'local home'), chromiumPath: path.join(dir, 'Browser Path'), maxThreads: '2',
  };
  for (const c of clients) {
    fs.mkdirSync(path.dirname(c.configPath), { recursive: true });
    const before = c.format === 'json'
      ? '\uFEFF{\r\n  // retained\r\n  "' + c.rootKey + '": { "other": {"command":"path, ]"}, },\r\n}\r\n'
      : '# retained\r\n[other]\r\ncommand = "path, ]"\r\n';
    fs.writeFileSync(c.configPath, before);
    const first = configureAiClient(c, opts);
    assert.equal(first.action, 'written', JSON.stringify(first));
    assert.equal(fs.readFileSync(first.backupPath!, 'utf8'), before);
    const content = fs.readFileSync(c.configPath, 'utf8');
    assert.match(content, /retained/);
    assert.match(content, /path, \]/);
    assert.doesNotMatch(content, /(^|[^\r])\n/);
    assert.doesNotMatch(content, /--allow-|--ignore-https/);
    if (c.format === 'json') {
      const servers = parseJsonc(content)[c.rootKey!] as Record<string, {command: string; args: string[]; type?: string}>;
      assert.equal(servers.cyclade.command, process.execPath);
      assert.deepEqual(servers.cyclade.args, [cli, 'mcp']);
      assert.equal(servers.other.command, 'path, ]');
      if (c.id === 'vscode-copilot') assert.equal(servers.cyclade.type, 'stdio');
    }
    if (c.id === 'antigravity') assert.equal(c.configPath, path.join(dir, '.gemini', 'config', 'mcp_config.json'));
    if (c.id === 'mistral-vibe') assert.match(content, /transport = "stdio"/);
    const second = configureAiClient(c, opts);
    assert.equal(second.action, 'already_present', JSON.stringify(second));
    assert.equal(second.backupPath, null);
    assert.equal(configureAiClient(c, { ...opts, cliPath: 'another-path' }).action, 'error');
    assert.equal(fs.readFileSync(c.configPath, 'utf8'), content);
  }
  assert.equal(detectInstalledAiClients({ homeDir: dir }).filter(c => c.configured).length, clients.length);
});

test('configuration conflicts, wrong shapes and broken files fail before download without leaking nearby values', async t => {
  const dir = temp(t);
  const { getAiClientMatrix, configureAiClient } = await auto;
  const opts = { apply: true, preserveExisting: true, nodePath: process.execPath, cliPath: cli };
  for (const [id, originals] of Object.entries({
    cursor: ['{"secret":"PRIVATE_MARKER",', '[]', '{"mcpServers":[]}', '{"mcpServers":{}, "mcpServers":{}}',
      '{"mcpServers":{"cyclade":null}}', '{"mcpServers":{"cyclade":{"command":"PRIVATE_MARKER"}}}'],
    'codex-cli': ['[broken\ntoken="PRIVATE_MARKER"', '["mcp_servers"."cyclade"] # keep\ncommand="PRIVATE_MARKER"'],
    'mistral-vibe': ['[mcp_servers]\ncommand="PRIVATE_MARKER"'],
  })) {
    const c = getAiClientMatrix(dir).find(candidate => candidate.id === id)!;
    fs.mkdirSync(path.dirname(c.configPath), { recursive: true });
    for (const before of originals) {
      fs.writeFileSync(c.configPath, before);
      const result = configureAiClient(c, opts);
      assert.equal(result.action, 'error', JSON.stringify(result));
      assert.doesNotMatch(result.error!, /PRIVATE_MARKER/);
      assert.equal(fs.readFileSync(c.configPath, 'utf8'), before);
      assert.deepEqual(fs.readdirSync(path.dirname(c.configPath)), [path.basename(c.configPath)]);
    }
  }
  const rejected = run(dir, '--client', 'cursor');
  assert.equal(rejected.data.stage, 'client');
  assert.doesNotMatch(JSON.stringify(rejected), /PRIVATE_MARKER/);
  assert.equal(fs.existsSync(path.join(dir, 'local')), false);
});
