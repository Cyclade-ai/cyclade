/**
 * RED-TEAM REGRESSION SUITE — Multi-Site `.webmcp` Vitesse 2 Self-Healing + `setViewport` Mobile + MCP Surface.
 *
 * Verifies:
 *   1. `page.setViewport(width, height, mobile)` (`C-03`) genuinely resizes CSS viewport, triggers
 *      `@media (max-width: 600px)` responsive layouts, updates `world.viewport`, and exposes MCP `set_viewport`.
 *   2. MCP exposes `.webmcp` tools (`webmcp_list`, `webmcp_run`, `webmcp_compile` — `C-04`).
 *   3. Multi-site `.webmcp` Vitesse 2 (0 LLM) + Ed25519 signing + `Anchor 128-D` self-healing across
 *      MULTIPLE distinct site archetypes (E-commerce catalog, Support ticket portal, Desktop->Mobile
 *      viewport reflow) + multi-site `kind: "flow"` chaining!
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import {
  CausalTraceBuffer,
  CycladeBrowser,
  compileTraceToWebMcp,
  executeWebMcpFlow,
  executeWebMcpTool,
  generateWebMcpKeyPair,
  signWebMcpDocument,
  verifyWebMcpSignature,
  type WebMcpFlowDocument,
} from '@cyclade/engine';

let serverA: http.Server;
let serverB: http.Server;
let originA = '';
let originB = '';

// Site A (E-Commerce): v1 desktop vs v2 hostilely refactored + responsive mobile CSS!
const SITE_A_V1 = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Catalog v1</title></head>
<body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
  <h1>Hardware Store</h1>
  <form onsubmit="return false;" style="display:flex;gap:10px;align-items:center">
    <label for="cat-q">Product Query</label>
    <input id="cat-q" name="q" type="search" placeholder="Search hardware" style="padding:8px;width:240px;border:1px solid #94a3b8"/>
    <button id="cat-go" type="button" style="padding:8px 16px;background:#2563eb;color:#fff;border:none;border-radius:6px">Find Products</button>
  </form>
  <div id="cat-out" style="margin-top:16px;font-weight:700">IDLE</div>
  <script>
    document.getElementById('cat-go').addEventListener('click', () => {
      const q = document.getElementById('cat-q').value;
      document.getElementById('cat-out').textContent = 'CATALOG_RES:' + q;
    });
  </script>
</body></html>`;

const SITE_A_V2_RESPONSIVE = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>Catalog v2</title>
<style>
  body { font-family: system-ui; margin: 16px; background: #fff; color: #111; }
  .desktop-only { display: block; }
  .mobile-only { display: none; }
  .bar { display: flex; gap: 10px; align-items: center; }
  @media (max-width: 600px) {
    .desktop-only { display: none; }
    .mobile-only { display: block; padding: 6px 10px; background: #fef3c7; border-radius: 6px; margin-bottom: 10px; font-weight: 700; }
    .bar { flex-direction: column; align-items: stretch; }
  }
</style></head>
<body>
  <div class="desktop-only">LAYOUT:DESKTOP_WIDE</div>
  <div class="mobile-only">LAYOUT:MOBILE_COMPACT</div>
  <section class="refactored-99">
    <h1>Hardware Store</h1>
    <div class="bar">
      <label for="rx-9">Product Query</label>
      <input id="rx-9" name="renamed_item_lookup" type="search" placeholder="Find equipment" style="padding:8px;border:1px solid #94a3b8"/>
      <button id="rx-btn" type="button" style="padding:8px 16px;background:#2563eb;color:#fff;border:none;border-radius:6px">Find Products</button>
    </div>
    <output id="rx-out" style="display:block;margin-top:14px;font-weight:700">IDLE</output>
  </section>
  <script>
    document.getElementById('rx-btn').addEventListener('click', () => {
      const q = document.getElementById('rx-9').value;
      document.getElementById('rx-out').textContent = 'HEALED_CATALOG:' + q + ':W=' + window.innerWidth;
    });
  </script>
</body></html>`;

// Site B (Support Portal on separate origin): v1 vs v2 hostile DOM refactor
const SITE_B_V1 = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Support Desk v1</title></head>
<body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
  <h1>Support Desk</h1>
  <form onsubmit="return false;" style="display:flex;flex-direction:column;gap:10px;max-width:420px">
    <label for="s-subj">Issue Subject</label>
    <input id="s-subj" name="subject" type="text" placeholder="Describe issue" style="padding:8px;border:1px solid #94a3b8"/>
    <label for="s-prio">Priority</label>
    <select id="s-prio" style="padding:8px"><option value="low">Low</option><option value="high">High</option></select>
    <button id="s-save" type="button" style="padding:9px 16px;background:#0f172a;color:#fff;border:none;border-radius:6px">Create Draft</button>
  </form>
  <div id="s-out" style="margin-top:14px;font-weight:700">NO_DRAFT</div>
  <script>
    document.getElementById('s-save').addEventListener('click', () => {
      document.getElementById('s-out').textContent = 'DRAFT:' + document.getElementById('s-subj').value + ':' + document.getElementById('s-prio').value;
    });
  </script>
</body></html>`;

const SITE_B_V2 = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Support Desk v2</title></head>
<body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
  <article class="desk-new">
    <header><h1>Support Desk</h1></header>
    <div style="display:flex;flex-direction:column;gap:12px;max-width:420px">
      <label for="m-subj">Issue Subject</label>
      <input id="m-subj" name="renamed_title_field" type="text" placeholder="Short summary" style="padding:8px;border:1px solid #94a3b8"/>
      <label for="m-prio">Priority</label>
      <select id="m-prio" name="renamed_urgency" style="padding:8px"><option value="low">Low</option><option value="high">High</option></select>
      <button id="m-save" type="button" style="padding:9px 16px;background:#0f172a;color:#fff;border:none;border-radius:6px">Create Draft</button>
    </div>
    <div id="m-out" style="margin-top:14px;font-weight:700">NO_DRAFT</div>
  </article>
  <script>
    document.getElementById('m-save').addEventListener('click', () => {
      document.getElementById('m-out').textContent = 'HEALED_DRAFT:' + document.getElementById('m-subj').value + ':' + document.getElementById('m-prio').value;
    });
  </script>
</body></html>`;

describe('Red-Team RT-03: Multi-Site .webmcp Vitesse 2 + setViewport Mobile Self-Healing + MCP Surface', () => {
  let browser: CycladeBrowser;

  before(async () => {
    serverA = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/v1') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return void res.end(SITE_A_V1); }
      if (u.pathname === '/v2') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return void res.end(SITE_A_V2_RESPONSIVE); }
      res.writeHead(404); res.end('not found');
    });
    serverB = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/v1') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return void res.end(SITE_B_V1); }
      if (u.pathname === '/v2') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return void res.end(SITE_B_V2); }
      res.writeHead(404); res.end('not found');
    });
    await Promise.all([
      new Promise<void>((r) => serverA.listen(0, '127.0.0.1', () => r())),
      new Promise<void>((r) => serverB.listen(0, '127.0.0.1', () => r())),
    ]);
    const aAddr = serverA.address();
    const bAddr = serverB.address();
    assert.ok(aAddr && typeof aAddr === 'object' && bAddr && typeof bAddr === 'object');
    originA = `http://127.0.0.1:${aAddr.port}`;
    originB = `http://localhost:${bAddr.port}`;

    browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      viewport: { width: 1280, height: 800 },
    });
  });

  after(async () => {
    try { await browser?.close(); } finally {
      serverA?.closeAllConnections?.();
      serverB?.closeAllConnections?.();
      await Promise.all([
        new Promise<void>((r) => serverA?.close(() => r())),
        new Promise<void>((r) => serverB?.close(() => r())),
      ]);
    }
  });

  it('MCP tools/list exposes set_viewport and .webmcp tools (webmcp_list, webmcp_run, webmcp_compile)', async () => {
    const mcpPath = path.resolve(process.cwd(), 'packages/mcp-server/cyclade-mcp.mjs');
    const tools = await new Promise<string[]>((resolve, reject) => {
      const child = spawn(process.execPath, [mcpPath], { stdio: ['pipe', 'pipe', 'pipe'] });
      let buf = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('MCP timeout')); }, 15_000);
      child.stdout.on('data', (c) => {
        buf += c.toString('utf8');
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const ln of lines) {
          if (!ln.trim()) continue;
          try {
            const msg = JSON.parse(ln) as { id?: number; result?: { tools?: Array<{ name: string }> } };
            if (msg.id === 1) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
            else if (msg.id === 2) {
              clearTimeout(timer);
              child.kill();
              resolve((msg.result?.tools ?? []).map((t) => t.name));
            }
          } catch {}
        }
      });
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'rt', version: '1.0' } },
      }) + '\n');
    });

    for (const requiredTool of ['set_viewport', 'webmcp_list', 'webmcp_run', 'webmcp_compile']) {
      assert.ok(tools.includes(requiredTool), `MCP missing required tool "${requiredTool}". Available: ${tools.join(', ')}`);
    }
  });

  it('page.setViewport(390, 844, true) triggers mobile CSS media query AND .webmcp Vitesse 2 self-heals desktop->mobile across 2 origins', async () => {
    const traceA = new CausalTraceBuffer();
    const traceB = new CausalTraceBuffer();
    const pageA = await browser.newPage({ trace: traceA });
    const pageB = await browser.newPage({ trace: traceB });

    try {
      // Check setViewport API exists
      assert.equal(
        typeof (pageA as any).setViewport,
        'function',
        'CycladePage.setViewport() is missing (C-03 contract)!',
      );

      // 1. Record Site A on desktop (1280x800)
      await pageA.goto(`${originA}/v1`);
      await pageA.type('Product Query', 'gpu-cluster');
      const rA1 = await pageA.click('Find Products');
      assert.match(rA1.view1d.text, /CATALOG_RES:gpu-cluster/);

      // 2. Record Site B on second origin (localhost)
      await pageB.goto(`${originB}/v1`);
      await pageB.type('Issue Subject', 'Latency spike');
      await pageB.select('Priority', 'high');
      const rB1 = await pageB.click('Create Draft', { confirmCommit: true });
      assert.match(rB1.view1d.text, /DRAFT:Latency spike:high/);

      // 3. Compile & Ed25519 sign BOTH `.webmcp` documents
      const compA = compileTraceToWebMcp(traceA.list(), { name: 'find_products', description: 'Search hardware', sampleInputs: { q: 'gpu-cluster' } });
      const compB = compileTraceToWebMcp(traceB.list(), { name: 'create_draft', description: 'Create support draft', sampleInputs: { subj: 'Latency spike' } });
      assert.ok(compA.doc && compB.doc);

      const kp = generateWebMcpKeyPair();
      const signedA = signWebMcpDocument(compA.doc, kp.privateKeyPem, 'rt-pub');
      const signedB = signWebMcpDocument(compB.doc, kp.privateKeyPem, 'rt-pub');
      assert.equal(verifyWebMcpSignature(signedA, kp.publicKeyPem).valid, true);
      assert.equal(verifyWebMcpSignature(signedB, kp.publicKeyPem).valid, true);

      // Retarget both docs to their hostilely-refactored `/v2` endpoints
      const docA2 = structuredClone(compA.doc);
      docA2.tools[0].entry = { kind: 'url', url: `${originA}/v2` };
      for (const s of docA2.tools[0].steps) if (s.kind === 'act' && s.action === 'goto') s.value = `${originA}/v2`;

      const docB2 = structuredClone(compB.doc);
      docB2.tools[0].entry = { kind: 'url', url: `${originB}/v2` };
      for (const s of docB2.tools[0].steps) if (s.kind === 'act' && s.action === 'goto') s.value = `${originB}/v2`;

      // 4. Switch pageA to MOBILE viewport (390x844) and verify CSS @media + mobile self-heal!
      const mobileRes = await (pageA as any).setViewport(390, 844, true);
      assert.equal(mobileRes.world.viewport.width, 390, 'world.viewport.width must update to 390');
      const v2Mob = await pageA.goto(`${originA}/v2`);
      assert.match(v2Mob.view1d.text, /LAYOUT:MOBILE_COMPACT/, `Mobile CSS media query did not activate:\n${v2Mob.view1d.text}`);

      const replayA = await executeWebMcpTool(docA2, 'find_products', { q: 'h200-node' }, { page: pageA, allowLocalhost: true });
      assert.equal(replayA.ok, true, `Mobile self-heal replay failed: ${JSON.stringify(replayA)}`);
      assert.equal(replayA.llmTokens, 0);
      const afterMob = await pageA.observe();
      assert.match(afterMob.view1d.text, /HEALED_CATALOG:h200-node:W=390/);

      // 5. Multi-site Flow chaining Site A (originA) -> Site B (originB) at Speed 2 (0 LLM)!
      await (pageA as any).setViewport(1280, 800, false);
      const flowDoc: WebMcpFlowDocument = {
        $schema: 'https://cyclade.dev/schemas/webmcp-v1.json',
        webmcpVersion: '1.0',
        kind: 'flow',
        id: 'multi-origin-flow',
        name: 'Catalog to Support Flow',
        version: '1.0.0',
        description: 'Search catalog on originA then create support draft on originB',
        bundledSites: { catalog: docA2, support: docB2 },
        inputSchema: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'] },
        steps: [
          { id: 'step_a', kind: 'call', call: 'catalog.find_products', args: { q: '{{input.item}}' } },
          { id: 'step_b', kind: 'call', call: 'support.create_draft', args: { subj: '{{input.item}}' } },
        ],
        outputs: { item: '{{input.item}}' },
      };
      const flowRes = await executeWebMcpFlow(flowDoc, { item: 'nvlink-switch' }, {
        confirmCommit: true,
        replayCtx: { page: pageA, allowLocalhost: true, confirmCommit: true },
      });
      assert.equal(flowRes.ok, true, `Multi-origin flow failed: ${JSON.stringify(flowRes)}`);
      assert.equal(flowRes.llmTokens, 0);
      const afterFlow = await pageA.observe();
      assert.match(afterFlow.view1d.text, /HEALED_DRAFT:nvlink-switch:high/);
    } finally {
      await pageA.close();
      await pageB.close();
    }
  });
});
