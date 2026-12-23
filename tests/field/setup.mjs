/** Opt-in test of the distributable installer. Uses npm, the public model pack and example.com. */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const installer = path.resolve(process.argv[2] || 'dist/cyclade.mjs');
const execute = promisify(execFile);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const home = fs.mkdtempSync(path.join(tmpdir(), 'Cyclade test é-'));
const local = path.join(home, 'local pack');
const codex = path.join(home, 'custom codex');
const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: codex, APPDATA: home };
for (const key of Object.keys(env)) {
  if (/^(CYCLADE_|HF_|HUGGING_FACE|NODE_OPTIONS)/.test(key) && key !== 'CYCLADE_CHROMIUM_PATH') delete env[key];
}
env.CYCLADE_HOME = local;

async function cli(args, expected = 0, overrides = {}) {
  const options = { cwd: home, env: { ...env, ...overrides }, timeout: 240_000 };
  let output;
  try {
    output = await execute(process.execPath, [installer, ...args, '--json'], options);
  } catch (error) {
    if (error.code !== expected) throw error;
    output = error;
  }
  assert.equal(output.code ?? 0, expected);
  return JSON.parse(output.stdout);
}

async function connect(entry) {
  // Start the executable that the client would actually use, in an unrelated
  // directory, with no inherited model path or permission overrides.
  const childEnv = { ...env };
  delete childEnv.CYCLADE_HOME;
  const child = spawn(entry.command, entry.args, {
    cwd: home, env: { ...childEnv, ...entry.env }, stdio: ['pipe', 'pipe', 'inherit'], timeout: 75_000,
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function rpc(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const line = await lines.next();
    assert.equal(line.done, false, 'MCP connection closed before replying');
    const response = JSON.parse(line.value);
    assert.equal(response.id, id);
    assert.ok(response.result, JSON.stringify(response.error));
    return response.result;
  }
  try {
    const hello = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'setup-test', version: '1' } });
    assert.match(hello.instructions, /handles/i);
    child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    const { tools } = await rpc('tools/list');
    assert.ok(tools.some(t => t.name === 'goto'));
    assert.match(tools.find(t => t.name === 'click')?.description ?? '', /target\.change/);
    assert.equal(tools.find(t => t.name === 'type')?.inputSchema.properties.open.type, 'string');
    assert.equal(tools.find(t => t.name === 'type')?.inputSchema.properties.settle_ms.maximum, 2000);
    assert.doesNotMatch(JSON.stringify(tools), /confirm_commit/);
    const open = url => rpc('tools/call', { name: 'goto', arguments: { url } });
    const blocked = await open('http://127.0.0.1:8080/');
    assert.equal(blocked.isError, true);
    assert.match(blocked.content[0].text, /loopback|localhost|private/i);
    const rowBlocked = await rpc('tools/call', { name: 'click', arguments: {
      target: { open: 'http://127.0.0.1:8080/', key: 'Ref', row: 'TK-7', column: 'Action', value: 'Inspect',
        change: ['Status', 'Open', 'Seen'] },
    } });
    assert.equal(rowBlocked.isError, true);
    assert.match(rowBlocked.content[0].text, /NAVIGATION_BLOCKED/);
    assert.doesNotMatch(JSON.stringify(rowBlocked), /TK-7|127\.0\.0\.1/);
    const formBlocked = await rpc('tools/call', { name: 'type', arguments: {
      open: 'http://127.0.0.1:8080/', fields: [
        { label: 'Route', from: 'Berlin', to: 'Brest' }, { label: 'Quantity', from: '4', to: '8' },
      ],
    } });
    assert.equal(formBlocked.isError, true);
    assert.match(formBlocked.content[0].text, /NAVIGATION_BLOCKED/);
    assert.doesNotMatch(JSON.stringify(formBlocked), /Route|Berlin|Brest|127\.0\.0\.1/);
    const obs = await open('https://example.com/');
    assert.equal(obs.isError, false, obs.content[0].text.slice(0, 150));
    assert.match(obs.content[0].text, /Example Domain/i);
    assert.ok(obs._meta.cyclade.potion_loaded);
    // The title can appear only in the header. Check a rendered link as well
    // as the unshortened URL instead of treating metadata as visible text.
    const link = obs.content[0].text.match(/\[@\d+ (?:link )?"([^"]+)"/)?.[1];
    assert.ok(link, 'No visible documentation link');
    const receipt = await rpc('tools/call', {
      name: 'wait', arguments: { until: { url: 'https://example.com/', text: link } },
    });
    assert.equal(receipt.isError, false, receipt.content[0].text);
    assert.equal(receipt._meta.cyclade.until_status, 'visible');
    assert.ok(!JSON.stringify(receipt).includes(link));
    assert.doesNotMatch(JSON.stringify(receipt), /Example Domain|example\.com/i);
    return { tools: tools.length, title: 'Example Domain', localBlocked: true, rowBlocked: true, formBlocked: true, modelLoaded: true, receipt: true };
  } finally {
    child.stdin.end();
    assert.equal((await closed)[0], 0);
  }
}

try {
  const named = ['--client', 'codex'];
  const preview = await cli([...named, '--dry-run']);
  assert.ok(preview.ok && !preview.ready);
  await cli(['--client', 'typo'], 1);
  assert.deepEqual(fs.readdirSync(home), []);
  const started = Date.now();
  const first = await cli(named);
  const elapsedMs = Date.now() - started;
  assert.ok(first.ready && first.smoke.clicked);
  assert.ok(first.verified >= 2 && first.client.action === 'written');
  const file = path.join(codex, 'config.toml');
  const initial = fs.readFileSync(file, 'utf8');
  assert.equal(first.server.command, process.execPath);
  const { parse } = createRequire(first.server.args[0])('smol-toml');
  const stored = JSON.parse(JSON.stringify(parse(initial).mcp_servers.cyclade));
  assert.deepEqual(stored, first.server);
  assert.deepEqual(stored.args.slice(1), ['mcp']);
  const mcp = await connect(stored);
  const repeat = await cli([...named, '--offline'], 0, {
    npm_config_offline: 'true', CYCLADE_HF_ENDPOINT: 'http://127.0.0.1:1',
  });
  assert.equal(repeat.client.action, 'already_present');
  assert.equal(repeat.downloaded, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), initial);
  assert.deepEqual(fs.readdirSync(codex), ['config.toml']);

  // Only alter our disposable copy. Simulate an interrupted installation,
  // then a broken mirror, and finally repair just the missing contents.
  const model = path.join(first.modelsDir, 'cyclade-1-int8.onnx');
  const original = fs.readFileSync(model);
  const sha256 = digest(model);
  fs.writeFileSync(model, 'partial download');
  const cursor = ['--client', 'cursor'];
  assert.equal((await cli([...cursor, '--offline'], 1)).stage, 'models');
  assert.equal((await cli(['doctor'], 1)).ok, false);
  let broken = true;
  const requests = [];
  const mirror = createServer((req, res) => {
    if (req.method === 'HEAD') return res.end();
    requests.push(path.basename(req.url));
    res.end(broken ? 'damaged file' : original);
  });
  mirror.listen(0, '127.0.0.1');
  await once(mirror, 'listening');
  try {
    const settings = { CYCLADE_HF_ENDPOINT: 'http://127.0.0.1:' + mirror.address().port };
    assert.match((await cli(cursor, 1, settings)).error, /SHA-256 mismatch/);
    assert.equal(fs.readFileSync(model, 'utf8'), 'partial download');
    assert.equal(fs.existsSync(path.join(home, '.cursor/mcp.json')), false);
    broken = false;
    const repaired = await cli(cursor, 0, settings);
    assert.equal(repaired.downloaded, 1);
    assert.ok(repaired.ready && repaired.smoke.clicked);
    assert.equal(digest(model), sha256);
    assert.deepEqual(requests, ['cyclade-1-int8.onnx', 'cyclade-1-int8.onnx']);
    assert.equal(fs.readFileSync(file, 'utf8'), initial);
  } finally {
    mirror.close();
  }
  console.log(JSON.stringify({
    date: new Date().toISOString(), installer: digest(installer), model: sha256, node: process.version,
    platform: process.platform, arch: process.arch, browser: first.browser, elapsedMs, verified: first.verified,
    clicked: first.smoke.clicked, mcp, offline: repeat.ready, badMirrorRejected: true, repaired: requests.at(-1),
  }, null, 2));
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
