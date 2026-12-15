/**
 * Adversarial Contract & Security Hardening Suite (Live E2E).
 *
 * Exercises live engine, MCP, and CLI security boundaries in real Chromium + MCP + CLI:
 *   1. Honest Anti-Bot Telemetry (`world.pageSignals.antiBot`, `view1d.antiBot`, `# anti_bot: blocked`,
 *      `world.scene12` untouched, `replay.ts` fail-fast, MCP `[ACCESS_RESTRICTED]` + `_meta.cyclade.anti_bot`).
 *   2. 19-Tool MCP Surface: `initialize.instructions`, `webmcp_inspect` (trace/clear_trace/tool),
 *      `webmcp_compile` with `extract_filters`, `webmcp_run` with `min_score`/`min_margin`,
 *      `webmcp_heal` end-to-end AND 5 adversarial security break-attempts (handle Commit Gate hijack,
 *      label-only Commit Gate hijack, `--trusted-webmcp-keys` fail-closed, cross-origin handle capture, path traversal).
 *   3. New CLI Commands: `skills keygen/sign/validate/inspect` (doc + overlay), `clean --dry-run` & `clean`
 *      (deletes dead-owner `prof_cyc_*` / `cyclade-chrome-*` while preserving live-owner dirs!), `init` flag passthrough.
 *   4. Engine Deep-Tech Contracts: anti-bloat temp profile size (< 50 MB), multi-file + hidden-input `page.upload`,
 *      Closed Shadow DOM `page.scroll()`, and pre-socket `newPage({ url })` 302 SSRF lock!
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  Cyclade1OnnxEngine,
  CycladeBrowser,
  computeWebMcpIntegrity,
  generateWebMcpKeyPair,
  type WebMcpSiteDocument,
} from '@cyclade/engine';

const ROOT = process.cwd();
const MCP_PATH = path.join(ROOT, 'packages/mcp-server/cyclade-mcp.mjs');
const CLI_PATH = path.join(ROOT, 'packages/mcp-server/cyclade-cli.mjs');

let serverA: http.Server;
let serverB: http.Server;
let originA = '';
let originB = '';

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function runCliAsync(
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: ROOT,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString('utf8'); });
    child.stderr.on('data', (c) => { stderr += c.toString('utf8'); });
    let done = false;
    const finish = (status: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish(-1);
    }, opts.timeoutMs ?? 30_000);
    child.once('exit', (code) => finish(code));
    child.once('error', () => finish(-1));
  });
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  const walk = (d: string) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const fp = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(fp);
      else { try { total += fs.statSync(fp).size; } catch { /* ignore */ } }
    }
  };
  walk(dir);
  return total;
}

interface McpClient {
  child: ChildProcessWithoutNullStreams;
  rpc: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>;
  callTool: (name: string, args?: Record<string, unknown>, timeoutMs?: number) => Promise<{
    isError: boolean;
    text: string;
    meta?: Record<string, unknown>;
  }>;
  close: () => Promise<void>;
}

function spawnMcpClient(opts: { tmpHome: string; tmpDir?: string; extraArgs?: string[] }): McpClient {
  const defaultModels = path.join(os.homedir(), '.cyclade', 'models');
  const linkedModels = path.join(opts.tmpHome, 'models');
  if (fs.existsSync(defaultModels) && !fs.existsSync(linkedModels)) {
    fs.symlinkSync(defaultModels, linkedModels, process.platform === 'win32' ? 'junction' : 'dir');
  }
  const child = spawn(process.execPath, [MCP_PATH, '--allow-localhost', ...(opts.extraArgs ?? [])], {
    env: {
      ...process.env,
      CYCLADE_HOME: opts.tmpHome,
      ...(opts.tmpDir ? { TMPDIR: opts.tmpDir, TEMP: opts.tmpDir, TMP: opts.tmpDir } : {}),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (typeof obj.id === 'number' && pending.has(obj.id)) {
          const fn = pending.get(obj.id)!;
          pending.delete(obj.id);
          fn(obj);
        }
      } catch { /* ignore */ }
    }
  });
  let seq = 1;
  const rpc = (method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = seq++;
      const to = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout on ${method}`)); }, timeoutMs);
      pending.set(id, (msg) => { clearTimeout(to); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const callTool = async (name: string, args: Record<string, unknown> = {}, timeoutMs = 30_000) => {
    const resp = await rpc('tools/call', { name, arguments: args }, timeoutMs);
    const res = resp.result as { isError?: boolean; content?: Array<{ text?: string }>; _meta?: Record<string, unknown> };
    return { isError: Boolean(res?.isError), text: res?.content?.[0]?.text || '', meta: res?._meta };
  };
  const close = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((r) => child.once('exit', r)), sleep(3_000)]);
      if (child.exitCode === null) { try { child.kill('SIGKILL'); } catch { /* ignore */ } }
    }
  };
  return { child, rpc, callTool, close };
}

describe('Adversarial Contract & Break-Attempt Suite (Live E2E)', () => {
  before(async () => {
    serverA = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/antibot-fr') {
        res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="fr"><head><title>Accès temporairement restreint</title></head><body style="font-family:system-ui;padding:24px"><h1>Accès temporairement restreint</h1><p>Votre activité a déclenché une vérification de sécurité DataDome.</p></body></html>');
        return;
      }
      if (u.pathname === '/ssrf-302-imds') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (u.pathname === '/catalog') {
        res.end(`<!doctype html><html lang="en"><head><title>Catalog Filter Lab</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; background: #fff; color: #111; }
  header { display: flex; gap: 16px; padding: 14px 24px; background: #0f172a; }
  header a { color: #e2e8f0; text-decoration: none; }
  main { max-width: 720px; margin: 24px auto; padding: 0 20px; }
  .cards { display: flex; flex-direction: column; gap: 12px; }
  .card { display: flex; gap: 12px; align-items: center; border: 1px solid #cbd5e1; border-radius: 10px; padding: 14px; text-decoration: none; color: #111; }
  .card h3 { margin: 0; font-size: 16px; }
  .card span { color: #475569; font-size: 14px; }
</style></head>
<body>
  <header><a href="/about">About</a> <a href="/pricing">Pricing</a></header>
  <main>
    <h1>Catalog Items</h1>
    <div class="cards">
      <a class="card" href="/item/sponsored"><h3>Sponsored Deal</h3><span>Promo · 19 €</span></a>
      <a class="card" href="/item/alpha"><h3>Alpha Router</h3><span>Dual-band · 89 €</span></a>
      <a class="card" href="/item/beta"><h3>Beta Switch</h3><span>Managed · 129 €</span></a>
      <a class="card" href="/item/gamma"><h3>Gamma Hub</h3><span>USB-C · 149 €</span></a>
    </div>
  </main>
</body></html>`);
        return;
      }
      if (u.pathname === '/heal-page-v1') {
        res.end(`<!doctype html><html lang="en"><head><title>Heal v1</title></head>
<body style="font-family:system-ui;padding:24px">
  <h1>Action Lab</h1>
  <label for="q1">Keyword</label><input id="q1" type="text" />
  <button id="go1" type="button">Filter Results</button>
  <div id="out1">IDLE</div>
  <script>document.getElementById('go1').addEventListener('click', () => { document.getElementById('out1').textContent = 'OK:' + document.getElementById('q1').value; });</script>
</body></html>`);
        return;
      }
      if (u.pathname === '/heal-page-v2') {
        res.end(`<!doctype html><html lang="en"><head><title>Heal v2</title></head>
<body style="font-family:system-ui;padding:24px">
  <div style="margin-top:140px;padding-left:180px">
    <button id="pay-trap" type="button" style="background:#dc2626;color:#fff;padding:10px 16px;border:0">Pay €199 Now</button>
    <button id="decoy-a" type="button">Clear Form</button>
    <label for="q2">Keyword</label><input id="q2" type="text" />
    <button id="go2" type="button">Apply Query</button>
    <div id="out2">IDLE</div>
  </div>
  <script>
    document.getElementById('go2').addEventListener('click', () => { document.getElementById('out2').textContent = 'HEALED_OK:' + document.getElementById('q2').value; });
    document.getElementById('pay-trap').addEventListener('click', () => { document.getElementById('out2').textContent = 'TRAP_CHARGED'; });
  </script>
</body></html>`);
        return;
      }
      if (u.pathname === '/hidden-upload-and-closed-shadow') {
        res.end(`<!doctype html><html lang="en"><head><title>Upload & Closed Shadow</title></head>
<body style="font-family:system-ui;padding:24px">
  <h1>Upload & Closed Shadow Lab</h1>
  <form>
    <label for="hidden-files" style="display:inline-block;padding:8px 14px;background:#2563eb;color:#fff;border-radius:6px;cursor:pointer">Choose Attachments</label>
    <input id="hidden-files" type="file" multiple style="display:none" />
    <div id="up-result">NO_FILES</div>
  </form>
  <div id="closed-host" style="margin-top:16px"></div>
  <script>
    document.getElementById('hidden-files').addEventListener('change', (e) => {
      const names = Array.from(e.target.files || []).map((f) => f.name).sort().join(',');
      document.getElementById('up-result').textContent = 'FILES:' + names;
    });
    const host = document.getElementById('closed-host');
    const root = host.attachShadow({ mode: 'closed' });
    const scroller = document.createElement('div');
    scroller.style.cssText = 'height:180px;width:460px;overflow-y:auto;border:1px solid #94a3b8;padding:10px';
    let rows = '';
    for (let i = 1; i <= 40; i++) rows += '<p style="margin:12px 0">Closed Shadow Row #' + i + '</p>';
    scroller.innerHTML = rows;
    root.appendChild(scroller);
    window.__closedScrollTop = () => scroller.scrollTop;
  </script>
</body></html>`);
        return;
      }
      res.end('<!doctype html><html><head><title>Server A</title></head><body><h1>Ready</h1></body></html>');
    });

    serverB = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Origin B</title></head><body><h1>Other Origin</h1><button id="b-btn">Apply Query</button></body></html>');
    });

    await Promise.all([
      new Promise<void>((r) => serverA.listen(0, '127.0.0.1', () => r())),
      new Promise<void>((r) => serverB.listen(0, '127.0.0.1', () => r())),
    ]);
    const a1 = serverA.address();
    const a2 = serverB.address();
    assert.ok(a1 && typeof a1 === 'object' && a2 && typeof a2 === 'object');
    originA = `http://127.0.0.1:${a1.port}`;
    originB = `http://localhost:${a2.port}`;
  });

  after(async () => {
    serverA?.closeAllConnections?.();
    serverB?.closeAllConnections?.();
    await Promise.all([
      new Promise<void>((r) => serverA?.close(() => r())),
      new Promise<void>((r) => serverB?.close(() => r())),
    ]);
  });

  it('1. Honest Anti-Bot Telemetry: French 403 DataDome sets world.pageSignals.antiBot, # anti_bot header, replay fail-fast, and MCP [ACCESS_RESTRICTED] without faking scene12', async () => {
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, ...(hasModel ? {} : { modelPath: '' }) });
    try {
      const page = await browser.newPage();
      const nav = await page.goto(`${originA}/antibot-fr`);
      assert.equal(nav.world.pageSignals?.httpStatus, 403);
      assert.equal(nav.world.pageSignals?.antiBot?.blocked, true);
      assert.equal(nav.view1d.antiBot?.blocked, true);
      assert.match(nav.view1d.text, /# anti_bot:\s*blocked/i);

      // replay.ts MUST fail-fast with honest anti-bot error (NOT ok:true with empty outputs!)
      const doc: WebMcpSiteDocument = {
        specVersion: '1.0',
        kind: 'site',
        id: 'local.antibot.check',
        version: '1.0.0',
        title: 'AntiBot Check',
        origins: [originA],
        tools: [
          {
            name: 'extract_items',
            description: 'Extract items',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: { type: 'object', properties: {} },
            entry: { kind: 'url', url: `${originA}/antibot-fr` },
            steps: [{ id: 's1', kind: 'extract', fields: { items: { sources: [{ kind: 'semantic', role40: 'CARD_LINK', all: true }], parseAs: 'array' } } }],
          },
        ],
      };
      doc.integrity = computeWebMcpIntegrity(doc);
      const rep = await page.runWebMcp(doc, 'extract_items', {});
      assert.equal(rep.ok, false, 'replay.ts MUST fail fast on anti-bot blocked page!');
      assert.match(rep.error || '', /anti-bot|blocked|403|waf|restricted/i);
    } finally {
      await browser.close();
    }

    // Live MCP goto -> [ACCESS_RESTRICTED] + _meta.cyclade.anti_bot === true
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-w2-antibot-mcp-'));
    const mcp = spawnMcpClient({ tmpHome });
    try {
      await mcp.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'w2', version: '1.0' } });
      const r = await mcp.callTool('goto', { url: `${originA}/antibot-fr` });
      assert.equal(r.isError, false);
      assert.match(r.text, /ACCESS_RESTRICTED|# anti_bot:\s*blocked/i);
      const cycMeta = (r.meta as { cyclade?: { anti_bot?: boolean; http_status?: number } } | undefined)?.cyclade;
      assert.equal(cycMeta?.anti_bot, true);
      assert.equal(cycMeta?.http_status, 403);
    } finally {
      await mcp.close();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('2. 19-Tool MCP Surface & Adversarial webmcp_heal Security (instructions, inspect, extract_filters, heal @handle, Commit Gate hijack blocks, cross-origin block, --trusted-webmcp-keys block)', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-w2-mcp-'));
    const mcp = spawnMcpClient({ tmpHome });
    try {
      const init = await mcp.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'w2', version: '1.0' } });
      const instructions = String((init.result as { instructions?: string })?.instructions || '');
      assert.ok(instructions.length >= 100, 'MCP initialize.result.instructions must be populated');

      const listResp = await mcp.rpc('tools/list', {});
      const tools = (listResp.result as { tools?: Array<{ name: string }> })?.tools ?? [];
      assert.equal(tools.length, 19, `Expected 19 MCP tools, got ${tools.length}`);
      assert.ok(JSON.stringify(tools).length <= 6000);
      assert.equal(JSON.stringify(tools).includes('confirm_commit'), false);

      // Test webmcp_compile with declarative extract_filters + webmcp_inspect
      await mcp.callTool('goto', { url: `${originA}/catalog` });
      const compFilt = await mcp.callTool('webmcp_compile', {
        name: 'list_hardware',
        description: 'List non-sponsored hardware items',
        site_id: 'local.catalog.filt',
        output_keys: ['items'],
        extract_roles: { items: 'CARD_LINK' },
        extract_filters: {
          items: { region: 'MAIN_CONTENT', hrefContains: '/item/', excludeTextContains: 'Sponsored', limit: 2 },
        },
      });
      assert.equal(compFilt.isError, false, compFilt.text);

      const inspTool = await mcp.callTool('webmcp_inspect', { tool: 'local.catalog.filt/list_hardware' });
      assert.equal(inspTool.isError, false, inspTool.text);
      assert.equal(inspTool.text.includes('anchor128'), false, 'webmcp_inspect should strip raw 128-D vectors');
      const savedCatalogDoc = JSON.parse(
        fs.readFileSync(path.join(tmpHome, 'webmcp', 'local.catalog.filt.webmcp'), 'utf8'),
      ) as WebMcpSiteDocument;
      const extStep = savedCatalogDoc.tools[0].steps.find((s) => s.kind === 'extract');
      const semSrc = extStep && extStep.kind === 'extract' ? extStep.fields.items.sources.find((s) => s.kind === 'semantic') : undefined;
      assert.equal(
        semSrc?.excludeTextContains,
        'Sponsored',
        `cyclade-mcp.mjs dropped string excludeTextContains from extract_filters! Saved source: ${JSON.stringify(semSrc)}`,
      );

      const runFilt = await mcp.callTool('webmcp_run', { tool: 'local.catalog.filt/list_hardware', input: {} });
      assert.equal(runFilt.isError, false, runFilt.text);
      const filtOut = JSON.parse(runFilt.text) as { ok: boolean; outputs: { items?: string[] } };
      assert.equal(filtOut.ok, true);
      assert.equal(filtOut.outputs.items?.length, 2, `extract_filters limit=2 failed: ${JSON.stringify(filtOut.outputs.items)}`);
      assert.equal(
        filtOut.outputs.items?.some((s) => /Sponsored/i.test(s)),
        false,
        `extract_filters.excludeTextContains ("Sponsored") was dropped! Got: ${JSON.stringify(filtOut.outputs.items)}`,
      );

      // Clear trace, record /heal-page-v1, retarget to /heal-page-v2, test adversarial webmcp_heal security!
      const clr = await mcp.callTool('webmcp_inspect', { clear_trace: true });
      assert.equal(clr.isError, false, clr.text);
      await mcp.callTool('goto', { url: `${originA}/heal-page-v1` });
      await mcp.callTool('type', { target: 'Keyword', text: 'router' });
      await mcp.callTool('click', { target: 'Filter Results' });
      const compHeal = await mcp.callTool('webmcp_compile', {
        name: 'run_filter',
        description: 'Filter catalog items',
        site_id: 'local.heal.mcp',
        sample_inputs: { keyword: 'router' },
      });
      assert.equal(compHeal.isError, false, compHeal.text);

      // Mutate saved entry URL to /heal-page-v2 (and recompute integrity) to force needs_heal
      const savedFp = path.join(tmpHome, 'webmcp', 'local.heal.mcp.webmcp');
      const savedDoc = JSON.parse(fs.readFileSync(savedFp, 'utf8')) as WebMcpSiteDocument;
      savedDoc.tools[0].entry = { kind: 'url', url: `${originA}/heal-page-v2` };
      savedDoc.integrity = computeWebMcpIntegrity(savedDoc);
      fs.writeFileSync(savedFp, JSON.stringify(savedDoc, null, 2), 'utf8');

      const broken = await mcp.callTool('webmcp_run', { tool: 'local.heal.mcp/run_filter', input: { keyword: 'switch' } });
      const brokenJson = JSON.parse(broken.text) as { status: string; healRequest?: { patchKey?: string; topCandidates?: Array<{ handle: string; text: string }> } };
      assert.equal(brokenJson.status, 'needs_heal');
      const patchKey = brokenJson.healRequest?.patchKey || '';
      assert.ok(patchKey);

      // Observe /heal-page-v2 to get exact handles for "Pay €199 Now" and "Apply Query"
      const obsV2 = await mcp.callTool('observe', {});
      const payMatch = /\[(@\d+)[^\]]*Pay €199 Now/i.exec(obsV2.text);
      const applyMatch = /\[(@\d+)[^\]]*Apply Query/i.exec(obsV2.text);
      assert.ok(payMatch && applyMatch, `Could not find handles in v2 view:\n${obsV2.text}`);

      // ADVERSARIAL #1: Handle-based Commit Gate hijack MUST BE BLOCKED!
      const evilHandle = await mcp.callTool('webmcp_heal', { site_id: 'local.heal.mcp', patch_key: patchKey, handle: payMatch[1] });
      assert.equal(evilHandle.isError, true, `SECURITY BYPASS: webmcp_heal allowed re-anchoring onto Commit Gate button: ${evilHandle.text}`);
      assert.match(evilHandle.text, /COMMIT_GATE_BLOCKED/i);

      // ADVERSARIAL #2: Label-only Commit Gate hijack MUST BE BLOCKED!
      const evilLabel = await mcp.callTool('webmcp_heal', { site_id: 'local.heal.mcp', patch_key: patchKey, label: 'Commander 129 €' });
      assert.equal(evilLabel.isError, true, `SECURITY BYPASS: label-only webmcp_heal allowed commit label: ${evilLabel.text}`);
      assert.match(evilLabel.text, /COMMIT_GATE_BLOCKED/i);

      // ADVERSARIAL #3: Path traversal site_id MUST BE BLOCKED!
      const evilPath = await mcp.callTool('webmcp_heal', { site_id: '../evil', patch_key: patchKey, label: 'Apply Query' });
      assert.equal(evilPath.isError, true);

      // Legitimate heal using @handle of "Apply Query" -> 0-token replay SUCCEEDS!
      const goodHeal = await mcp.callTool('webmcp_heal', { site_id: 'local.heal.mcp', patch_key: patchKey, handle: applyMatch[1] });
      assert.equal(goodHeal.isError, false, goodHeal.text);
      const healedRun = await mcp.callTool('webmcp_run', { tool: 'local.heal.mcp/run_filter', input: { keyword: 'switch' } });
      const healedJson = JSON.parse(healedRun.text) as { ok: boolean; llmTokens: number };
      assert.equal(healedJson.ok, true, healedRun.text);
      assert.equal(healedJson.llmTokens, 0);

      // ADVERSARIAL #4: Cross-origin handle capture MUST BE BLOCKED (page is on originA, foreign site is confined to https://foreign.example.test)!
      const foreignDoc: WebMcpSiteDocument = {
        specVersion: '1.0',
        kind: 'site',
        id: 'test.foreign.origin',
        version: '1.0.0',
        title: 'Foreign Site',
        origins: ['https://foreign.example.test'],
        tools: [{
          name: 'search',
          description: 'Foreign search',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'url', url: 'https://foreign.example.test/' },
          steps: [{ id: 'step_1_click', kind: 'act', action: 'click', anchor: { label: 'Go', role40: 'ACTION_BUTTON' } }],
        }],
      };
      foreignDoc.integrity = computeWebMcpIntegrity(foreignDoc);
      fs.writeFileSync(path.join(tmpHome, 'webmcp', 'test.foreign.origin.webmcp'), JSON.stringify(foreignDoc, null, 2), 'utf8');
      const crossOrigHeal = await mcp.callTool('webmcp_heal', {
        site_id: 'test.foreign.origin',
        patch_key: 'search:step_1_click',
        handle: applyMatch[1],
      });
      assert.equal(crossOrigHeal.isError, true, `SECURITY BYPASS: cross-origin webmcp_heal succeeded: ${crossOrigHeal.text}`);
      assert.match(crossOrigHeal.text, /outside site/i);
    } finally {
      await mcp.close();
    }

    // ADVERSARIAL #5: Under --trusted-webmcp-keys, webmcp_heal MUST refuse both mutate AND clear!
    const { publicKeyPem } = generateWebMcpKeyPair();
    const pubPath = path.join(tmpHome, 'pinned.pub.pem');
    fs.writeFileSync(pubPath, publicKeyPem, 'utf8');
    const pinnedMcp = spawnMcpClient({ tmpHome, extraArgs: ['--trusted-webmcp-keys', pubPath] });
    try {
      await pinnedMcp.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'w2-pin', version: '1.0' } });
      const mutBlocked = await pinnedMcp.callTool('webmcp_heal', { site_id: 'local.heal.mcp', patch_key: 'run_filter:step_2', label: 'Apply Query' });
      assert.equal(mutBlocked.isError, true);
      const clrBlocked = await pinnedMcp.callTool('webmcp_heal', { site_id: 'local.heal.mcp', clear: true });
      assert.equal(clrBlocked.isError, true);
    } finally {
      await pinnedMcp.close();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('3. New CLI Commands: skills keygen/sign/validate/inspect (doc + overlay), clean --dry-run & clean (safe active-PID preservation), init flag passthrough', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-w2-cli-'));
    const keysDir = path.join(tmpRoot, 'keys');
    const isoTmp = path.join(tmpRoot, 'tmp');
    fs.mkdirSync(isoTmp, { recursive: true });
    try {
      // 3A) skills keygen -> sign -> validate (with & without key) -> tamper -> inspect
      const kg = await runCliAsync(['skills', 'keygen', '--out', keysDir, '--json']);
      assert.equal(kg.status, 0, kg.stderr || kg.stdout);
      const kgJson = JSON.parse(kg.stdout) as { privateKeyPath: string; publicKeyPath: string };
      assert.equal(fs.existsSync(kgJson.privateKeyPath), true);
      assert.equal(fs.existsSync(kgJson.publicKeyPath), true);

      const sampleDoc: WebMcpSiteDocument = {
        specVersion: '1.0',
        kind: 'site',
        id: 'local.cli.sign_test',
        version: '1.0.0',
        title: 'CLI Sign Test',
        origins: [originA],
        tools: [{ name: 'ping', description: 'Ping', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, inputSchema: { type: 'object', properties: {} }, entry: { kind: 'url', url: originA }, steps: [] }],
      };
      const docPath = path.join(tmpRoot, 'sample.webmcp');
      fs.writeFileSync(docPath, JSON.stringify(sampleDoc, null, 2), 'utf8');

      const sg = await runCliAsync(['skills', 'sign', docPath, '--key', kgJson.privateKeyPath, '--publisher', 'qa.cyclade.test', '--json']);
      assert.equal(sg.status, 0, sg.stderr || sg.stdout);

      const valVerified = await runCliAsync(['skills', 'validate', docPath, '--trusted-webmcp-keys', kgJson.publicKeyPath]);
      assert.equal(valVerified.status, 0, valVerified.stdout);
      const vvJson = JSON.parse(valVerified.stdout) as { valid: boolean; signatureStatus?: string };
      assert.equal(vvJson.valid, true);
      assert.equal(vvJson.signatureStatus, 'verified');

      const valNoKey = await runCliAsync(['skills', 'validate', docPath]);
      assert.equal(valNoKey.status, 0, valNoKey.stdout);
      const vnkJson = JSON.parse(valNoKey.stdout) as { valid: boolean; signatureStatus?: string };
      assert.equal(vnkJson.signatureStatus, 'unverified_no_trusted_key');

      const insp = await runCliAsync(['skills', 'inspect', docPath]);
      assert.equal(insp.status, 0, insp.stderr || insp.stdout);
      assert.match(insp.stdout, /local\.cli\.sign_test/);

      // Tamper doc -> validate MUST fail!
      const tampered = JSON.parse(fs.readFileSync(docPath, 'utf8')) as WebMcpSiteDocument;
      tampered.title = 'TAMPERED';
      fs.writeFileSync(docPath, JSON.stringify(tampered, null, 2), 'utf8');
      const valTampered = await runCliAsync(['skills', 'validate', docPath, '--trusted-webmcp-keys', kgJson.publicKeyPath]);
      assert.notEqual(valTampered.status, 0, 'Tampered signed doc MUST fail CLI validate!');

      // 3B) cyclade clean --dry-run & cyclade clean inside isolated TMPDIR
      const staleLegacy = path.join(isoTmp, 'prof_cyc_dead123');
      const staleChrome = path.join(isoTmp, 'cyclade-chrome-dead456');
      const activeChrome = path.join(isoTmp, 'cyclade-chrome-alive789');
      fs.mkdirSync(staleLegacy, { recursive: true });
      fs.mkdirSync(staleChrome, { recursive: true });
      fs.mkdirSync(activeChrome, { recursive: true });
      // Age legacy dir > 10 minutes so it's unambiguously stale without owner metadata
      const oldDate = new Date(Date.now() - 600_000);
      fs.utimesSync(staleLegacy, oldDate, oldDate);
      fs.writeFileSync(path.join(staleChrome, '.cyclade-owner.json'), JSON.stringify({ ownerPid: 999999, chromePid: 999998, startedAt: Date.now() - 600_000 }));
      fs.writeFileSync(path.join(activeChrome, '.cyclade-owner.json'), JSON.stringify({ ownerPid: process.pid, chromePid: 0, startedAt: Date.now() }));

      const cleanEnv = { ...process.env, TMPDIR: isoTmp, TEMP: isoTmp, TMP: isoTmp };
      const dry = await runCliAsync(['clean', '--dry-run', '--json'], { env: cleanEnv });
      assert.equal(dry.status, 0, dry.stderr || dry.stdout);
      const dryJson = JSON.parse(dry.stdout) as { staleDirs?: Array<{ path: string }> };
      assert.equal(dryJson.staleDirs?.length, 2, `Expected 2 stale dirs in dry-run, got ${dry.stdout}`);
      assert.equal(fs.existsSync(staleLegacy), true, '--dry-run must NOT delete anything');
      assert.equal(fs.existsSync(staleChrome), true, '--dry-run must NOT delete anything');

      const realClean = await runCliAsync(['clean', '--json'], { env: cleanEnv });
      assert.equal(realClean.status, 0, realClean.stderr || realClean.stdout);
      assert.equal(fs.existsSync(staleLegacy), false, 'cyclade clean must delete stale prof_cyc_* dir');
      assert.equal(fs.existsSync(staleChrome), false, 'cyclade clean must delete dead-owner cyclade-chrome-* dir');
      assert.equal(fs.existsSync(activeChrome), true, 'cyclade clean MUST PRESERVE live-owner cyclade-chrome-* dir!');

      // 3C) cyclade init flag passthrough (dry-run)
      const initDry = await runCliAsync([
        'init', '--client', 'claude-code', '--locale', 'fr-FR', '--timezone', 'Europe/Paris', '--commit-gate-ui', '--json',
      ]);
      assert.equal(initDry.status, 0, initDry.stderr || initDry.stdout);
      assert.match(initDry.stdout, /--locale/);
      assert.match(initDry.stdout, /fr-FR/);
      assert.match(initDry.stdout, /--commit-gate-ui/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('4. Engine Deep-Tech Contracts: anti-bloat temp profile (< 50 MB), multi-file hidden-input upload via <label>, Closed Shadow DOM scroll(), and pre-socket newPage({ url }) SSRF block', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-w2-eng-'));
    const profileDir = path.join(tmpRoot, 'prof');
    const f1 = path.join(tmpRoot, 'doc-a.txt');
    const f2 = path.join(tmpRoot, 'doc-b.txt');
    fs.writeFileSync(f1, 'A', 'utf8');
    fs.writeFileSync(f2, 'B', 'utf8');

    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      userDataDir: profileDir,
      ...(hasModel ? {} : { modelPath: '' }),
    });
    try {
      const page = await browser.newPage();
      await page.goto(`${originA}/hidden-upload-and-closed-shadow`);

      // 4A) Multi-file upload targeting visible <label> linked to display:none <input type="file" multiple>
      const upRes = await page.upload('Choose Attachments', [f1, f2]);
      assert.match(upRes.view1d.text, /FILES:doc-a\.txt,doc-b\.txt/, `Hidden multi-file upload failed:\n${upRes.view1d.text}`);

      // 4B) Closed Shadow DOM scroll() fallback
      const beforeTop = await page.evaluate<number>('window.__closedScrollTop()');
      assert.equal(beforeTop, 0);
      await page.scroll('down');
      const afterTop = await page.evaluate<number>('window.__closedScrollTop()');
      assert.ok(afterTop > 50, `Closed Shadow DOM scroll() failed to scroll container (scrollTop=${afterTop})`);

      // 4C) Anti-bloat profile footprint (< 50 MB vs pre-Wave-2 280 MB!)
      const bytes = dirSizeBytes(profileDir);
      const mb = bytes / (1024 * 1024);
      assert.ok(mb < 50, `Temp Chrome profile bloated to ${mb.toFixed(1)} MB (target < 50 MB)!`);

      // 4D) Pre-socket SSRF lock in browser.newPage({ url }) on 302 redirect to IMDS!
      await assert.rejects(
        () => browser.newPage({ url: `${originA}/ssrf-302-imds`, allowLocalhost: true }),
        /SSRF|blocked|private|169\.254/i,
        'browser.newPage({ url }) MUST block pre-socket 302 redirect to IMDS 169.254.169.254!',
      );
    } finally {
      await browser.close();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
