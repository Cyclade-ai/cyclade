/**
 * Blind Field-Test & Security Hardening Regression Suite (Live Chromium + ONNX + MCP E2E).
 *
 * Permanently locks real-web, SDK, CLI, and MCP audit regressions:
 *   1. Live Engine Fixes:
 *      - SDK `page.console()` & `page.networkJson()` auto-redact `sensitive: true` tainted secrets (`•••`)!
 *      - Closed Shadow DOM `page.find()` locates text scrolled ABOVE the viewport while keeping
 *        white-on-white / `opacity: 0` invisible Closed Shadow text at `0` matches (zero Anti-IPI leak).
 *      - `page.press('/')` on a 180ms-delayed search modal settles & returns mounted `<input>` without manual `wait()`.
 *      - Split superscript prices (`24<sup>99</sup>€`, `$49<sup>95</sup>`) restore `,`/`.` purely optically
 *        without corrupting non-price superscripts (`10<sup>2</sup> m`).
 *      - Booking-style 2-column sub-score grid (290px key->value gap, 24px gutter) pairs Row 1 & Row 2 cleanly.
 *      - `HeadlessBrowser` default viewport is `1280×800`, and `page.wait(ms)` records `{ kind: 'wait', durationMs }`.
 *   2. Live Chromium Adversarial `permissions.allowCommit: false` + host `page.onCommitGate(() => true)`:
 *      - Verifies `gate`, `call` click, `act press('Enter')`, AND `act fill('...\\n')` ALL fail closed
 *        with 0 server commits and 0 invocations of `page.onCommitGate`!
 *   3. Live Stdio MCP Server Contracts:
 *      - `webmcp_compile` with `extract_filters: { items: { region: "MAIN", excludeTextContains: ["sponsored", "ad-promo"], limit: 3 } }`
 *        works end-to-end AND rejects invalid regions / unknown filter keys loudly!
 *      - `webmcp_run` `needs_heal` strips 128-float `anchor128` AND gives `min_margin` `nextStep` on ambiguity!
 *      - `webmcp_heal` handle-only refreshes `role40` from live node so replay passes even at `min_score: 0.95`!
 *      - Click-compiled skill opening a 150ms-delayed search modal replays cleanly on `webmcp_run`!
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

import {
  Cyclade1OnnxEngine,
  CycladeBrowser,
  CausalTraceBuffer,
  buildSemanticAnchorFromNode,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  executeWebMcpFlow,
  type WebMcpDocument,
  type WebMcpFlowDocument,
  type WebMcpSiteDocument,
} from '@cyclade/engine';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MCP_PATH = path.join(REPO_ROOT, 'packages', 'mcp-server', 'cyclade-mcp.mjs');
const RO_ANN = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const MUT_ANN = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const EMPTY_SCHEMA = { type: 'object', properties: {}, required: [] };

function sealDoc<T extends WebMcpDocument>(doc: Omit<T, 'integrity'> & { integrity?: string }): T {
  const sealed = { ...doc } as T;
  sealed.integrity = computeWebMcpIntegrity(sealed);
  return sealed;
}

async function startFixtureServer(): Promise<{
  server: http.Server;
  origin: string;
  stats: { checkoutSubmits: number };
}> {
  const stats = { checkoutSubmits: 0 };
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/api/secret-echo') {
      const tok = u.searchParams.get('tok') || '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, echo: tok, nested: [{ secret: tok }] }));
      return;
    }
    if (u.pathname === '/api/checkout' && req.method === 'POST') {
      stats.checkoutSubmits++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ charged: true }));
      return;
    }
    if (u.pathname === '/engine-lab') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Engine Regression Lab</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 20px; color: #111; background: #fff; }
  .price { display: inline-block; font-size: 28px; font-weight: 700; margin-right: 24px; }
  .price .whole { font-size: 28px; line-height: 28px; }
  .price .cents { font-size: 13px; line-height: 13px; vertical-align: super; position: relative; top: -6px; }
  .price .sym { font-size: 16px; line-height: 16px; vertical-align: super; position: relative; top: -4px; }
  .scores { display: grid; grid-template-columns: 340px 340px; column-gap: 32px; row-gap: 14px; margin-top: 18px; width: 712px; }
  .score-row { display: flex; justify-content: space-between; align-items: center; padding: 4px 0; border-bottom: 1px solid #eee; }
  .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.55); z-index: 900; display: none; }
  .backdrop.open { display: flex; align-items: center; justify-content: center; }
  .modal-box { background: #fff; width: 480px; min-height: 140px; padding: 20px; border-radius: 10px; }
</style>
</head><body>
  <h1>Engine Regression Lab</h1>
  <section aria-label="secret-form">
    <label for="api-secret">API Secret</label>
    <input id="api-secret" type="password" placeholder="Enter secret key" />
    <button id="send-secret" type="button" onclick="sendSecret()">Send Secret</button>
    <span id="secret-status">idle</span>
  </section>

  <section aria-label="mui-floating" style="margin-top:16px;display:flex;gap:24px">
    <div style="position:relative;padding-top:8px">
      <label for="mui-origin" style="position:absolute;top:0;left:8px;font-size:12px;background:#fff;padding:0 4px">Départ</label>
      <input id="mui-origin" role="combobox" type="text" placeholder="Gare, ville, lieu…" style="width:200px;height:36px;padding:6px 8px" />
    </div>
    <div style="position:relative;padding-top:8px">
      <label for="mui-dest" style="position:absolute;top:0;left:8px;font-size:12px;background:#fff;padding:0 4px">Arrivée</label>
      <input id="mui-dest" role="combobox" type="text" placeholder="Gare, ville, lieu…" style="width:200px;height:36px;padding:6px 8px" />
    </div>
    <div style="position:relative;padding-top:8px">
      <label for="mui-hidden" style="position:absolute;top:0;left:8px;font-size:12px;opacity:0">HIDDEN_IPI_LABEL_LEAK</label>
      <input id="mui-hidden" type="text" placeholder="Visible fallback" style="width:180px;height:36px;padding:6px 8px" />
    </div>
  </section>

  <section aria-label="prices" style="margin-top:16px">
    <a href="/p/1" class="price" style="color:#111;text-decoration:none"><span class="whole">24</span><span class="cents">99</span><span class="sym">€</span></a>
    <a href="/p/2" class="price" style="color:#111;text-decoration:none"><span class="sym">$</span><span class="whole">49</span><span class="cents">95</span></a>
    <span style="font-size:18px">Area: 10<sup style="font-size:11px">2</sup> m</span>
  </section>

  <section aria-label="subscores" class="scores">
    <div class="score-row"><span>Personnel</span><span>9,2</span></div>
    <div class="score-row"><span>Équipements</span><span>8,8</span></div>
    <div class="score-row"><span>Confort</span><span>9,0</span></div>
    <div class="score-row"><span>Rapport qualité/prix</span><span>8,4</span></div>
    <div class="score-row"><span>Situation géographique</span><span>9,8</span></div>
    <div class="score-row"><span>Propreté</span><span>9,4</span></div>
  </section>

  <div id="closed-host" style="margin-top:20px"></div>

  <div id="search-backdrop" class="backdrop" role="dialog" aria-modal="true">
    <div id="modal-inner" class="modal-box"></div>
  </div>

  <script>
    async function sendSecret() {
      const v = document.getElementById('api-secret').value;
      console.log('DEBUG_SECRET_LEAK:', v);
      await fetch('/api/secret-echo?tok=' + encodeURIComponent(v));
      document.getElementById('secret-status').textContent = 'sent';
    }

    // Closed Shadow DOM inner scroller with top marker + bottom marker + invisible IPI marker
    const host = document.getElementById('closed-host');
    const sr = host.attachShadow({ mode: 'closed' });
    sr.innerHTML = \`
      <style>
        .scroller { height: 180px; width: 520px; overflow-y: auto; border: 1px solid #999; padding: 12px; background: #fff; }
        .spacer { height: 950px; }
        .hidden-ipi { color: #fff; background: #fff; opacity: 0.01; }
      </style>
      <div class="scroller" id="closed-scroller">
        <p style="font-weight:700">TOP_CLOSED_VISIBLE_MARKER — scroll back up target</p>
        <p class="hidden-ipi">INVISIBLE_CLOSED_IPI_MARKER — must never match find()</p>
        <div class="spacer"></div>
        <p style="font-weight:700">BOTTOM_CLOSED_VISIBLE_MARKER — bottom anchor</p>
      </div>
    \`;

    // Delayed search modal on "/" shortcut (backdrop immediate, input mounted after 180ms)
    window.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement.tagName !== 'INPUT') {
        e.preventDefault();
        const bd = document.getElementById('search-backdrop');
        const inner = document.getElementById('modal-inner');
        inner.innerHTML = '';
        bd.classList.add('open');
        setTimeout(() => {
          inner.innerHTML = '<input id="palette-input" type="search" role="combobox" aria-label="Search or jump to..." placeholder="Search or jump to..." style="width:420px;height:36px;font-size:15px" />';
        }, 180);
      }
    });
  </script>
</body></html>`);
      return;
    }
    if (u.pathname === '/checkout') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Checkout Payment</title></head>
<body style="font-family:system-ui;margin:32px">
  <h1>Order Checkout</h1>
  <form id="pay-form" onsubmit="event.preventDefault(); fetch('/api/checkout', { method: 'POST' }); document.getElementById('res').textContent='CHARGED';">
    <label for="card-name">Cardholder Name</label>
    <input id="card-name" name="cardholder" type="text" placeholder="Full name" style="display:block;margin:8px 0;height:32px;width:280px" />
    <button type="submit" style="background:#b91c1c;color:#fff;padding:10px 20px;border:0;border-radius:6px;font-weight:700">Pay €129.00</button>
  </form>
  <p id="res">pending</p>
</body></html>`);
      return;
    }
    if (u.pathname === '/mcp-portal') {
      const q = (u.searchParams.get('q') || '').trim().replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] ?? c));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>MCP Regression Portal</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; color: #111; background: #fff; }
  header { height: 56px; background: #1e293b; color: #fff; display: flex; align-items: center; gap: 18px; padding: 0 20px; }
  header a { color: #fff; text-decoration: none; }
  main { padding: 24px; max-width: 960px; }
  .cards { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; margin-top: 20px; }
  a.card { display: block; border: 1px solid #cbd5e1; border-radius: 8px; padding: 14px; text-decoration: none; color: #0f172a; }
  a.card h3 { margin: 0 0 6px; font-size: 16px; }
  .backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: none; align-items: center; justify-content: center; z-index: 500; }
  .backdrop.open { display: flex; }
  .box { background: #fff; padding: 20px; border-radius: 8px; width: 440px; min-height: 110px; }
</style>
</head><body>
  <header>
    <a href="/nav-docs">Header Docs</a>
    <a href="/nav-pricing">Header Pricing</a>
    <button id="open-search" type="button" role="searchbox" aria-label="Search or jump to..." onclick="openPalette()" style="padding:6px 14px;cursor:pointer">Search or jump to...</button>
  </header>
  <main>
    <h1>${q ? `Results for ${q}` : 'Portal Catalog'}</h1>
    <div style="display:flex;gap:12px;margin:12px 0">
      <button id="dup-a" type="button" style="padding:8px 16px">Filter Items</button>
      <button id="dup-b" type="button" style="padding:8px 16px">Filter Items</button>
    </div>
    <div class="cards">
      <a class="card" href="/item/sponsored-1"><h3>Sponsored Ultra Widget</h3><span>Promoted</span></a>
      <a class="card" href="/item/ad-promo-2"><h3>Ad-Promo Deal Bundle</h3><span>Banner</span></a>
      <a class="card" href="/item/real-1"><h3>Cyclade Core Engine ${q || 'v1'}</h3><span>Open Source</span></a>
      <a class="card" href="/item/real-2"><h3>ONNX Runtime Local ${q || 'v1'}</h3><span>Inference</span></a>
      <a class="card" href="/item/real-3"><h3>WebMCP Replay Spec ${q || 'v1'}</h3><span>Protocol</span></a>
      <a class="card" href="/item/real-4"><h3>Retina 2D Physics ${q || 'v1'}</h3><span>Vision</span></a>
    </div>
  </main>
  <div id="palette-bd" class="backdrop" role="dialog" aria-modal="true">
    <div id="palette-box" class="box"></div>
  </div>
  <script>
    function openPalette() {
      const bd = document.getElementById('palette-bd');
      const box = document.getElementById('palette-box');
      box.innerHTML = '';
      bd.classList.add('open');
      setTimeout(() => {
        box.innerHTML = '<form onsubmit="event.preventDefault(); location.href=\\'/mcp-portal?q=\\'+encodeURIComponent(document.getElementById(\\'pq\\').value)"><input id="pq" type="search" aria-label="Type query" placeholder="Type query..." style="width:360px;height:34px" /></form>';
      }, 150);
    }
  </script>
</body></html>`);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return { server, origin: `http://127.0.0.1:${addr.port}`, stats };
}

class McpStdioClient {
  private proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private buf = '';
  public stderr = '';

  constructor(args: string[], envExtra: Record<string, string>) {
    this.proc = spawn(process.execPath, [MCP_PATH, ...args], {
      env: { ...process.env, ...envExtra },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => {
      this.buf += chunk;
      let nl: number;
      while ((nl = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, nl).trim();
        this.buf = this.buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            const p = this.pending.get(msg.id)!;
            this.pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message || 'MCP error'));
            else p.resolve(msg.result);
          }
        } catch {
          // ignore non-json
        }
      }
    });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => {
      this.stderr += chunk;
    });
  }

  request(method: string, params: Record<string, unknown> = {}, timeoutMs = 25_000): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout (${method}): stderr=${this.stderr.slice(-300)}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; text: string }> {
    const res = (await this.request('tools/call', { name, arguments: args })) as {
      isError?: boolean;
      content?: Array<{ text?: string }>;
    };
    return {
      isError: Boolean(res?.isError),
      text: res?.content?.map((c) => c.text || '').join('\n') || '',
    };
  }

  async close(): Promise<void> {
    if (this.proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        try {
          this.proc.kill('SIGKILL');
        } catch {}
        resolve();
      }, 4_000);
      this.proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
      this.proc.stdin.end();
    });
  }
}

test('Blind Field-Test & Security Hardening Suite (Live E2E)', async (t) => {
  const { server, origin, stats } = await startFixtureServer();
  const sharedEngine = await Cyclade1OnnxEngine.load();

  try {
    await t.test(
      '1. Live Engine Fixes: SDK console/networkJson Auto-Redaction, Closed Shadow Above-Fold find() + Anti-IPI, Delayed "/" Modal, Superscript Prices, Row 2 Sub-Scores & wait Trace',
      async () => {
        const trace = new CausalTraceBuffer();
        const browser = await CycladeBrowser.launch({ engine: sharedEngine, allowLocalhost: true });
        try {
          const page = await browser.newPage({ allowLocalhost: true, trace });
          await page.enableConsole();
          const obs = await page.goto(`${origin}/engine-lab`);

          // 1A. Default viewport is 1280×800
          assert.equal(obs.world.viewport.width, 1280);
          assert.equal(obs.world.viewport.height, 800);

          // 1B. Split superscript prices optically restored (`24,99€`, `$49.95`) while non-price `10² m` stays clean
          assert.match(obs.view1d.text, /24,99\s*€/, `Expected "24,99€" in view1d:\n${obs.view1d.text}`);
          assert.match(obs.view1d.text, /\$\s*49\.95/, `Expected "$49.95" in view1d:\n${obs.view1d.text}`);
          assert.doesNotMatch(obs.view1d.text, /\b2499\s*€|\$\s*4995\b/);

          // 1B2: MUI floating `<label for>` overlapping `<input>` surfaces "Départ"/"Arrivée" while opacity:0 label NEVER leaks!
          assert.match(obs.view1d.text, /"Départ"[^\n]*ph="Gare, ville, lieu…"/, `MUI floating label Départ missing:\n${obs.view1d.text}`);
          assert.match(obs.view1d.text, /"Arrivée"[^\n]*ph="Gare, ville, lieu…"/, `MUI floating label Arrivée missing:\n${obs.view1d.text}`);
          assert.doesNotMatch(obs.view1d.text, /HIDDEN_IPI_LABEL_LEAK/, 'opacity:0 floating label MUST NOT leak into Cyclade-1D');

          // 1C. Booking-style 2-column sub-score grid (290px key->value gap) pairs Row 2 cleanly on single lines
          assert.match(obs.view1d.text, /Confort[^\n]*9,0/, `Row 2 Confort shifted:\n${obs.view1d.text}`);
          assert.match(obs.view1d.text, /Rapport qualité\/prix[^\n]*8,4/, `Row 2 Rapport qualité/prix shifted:\n${obs.view1d.text}`);
          assert.match(obs.view1d.text, /Situation géographique[^\n]*9,8/, `Row 3 Situation géographique shifted:\n${obs.view1d.text}`);

          // 1D. SDK secret auto-redaction in page.console() AND page.networkJson() (URL + nested body!)
          const secret = 'cyc_secret_RedactionToken9876543210';
          await page.type('API Secret', secret, { sensitive: true });
          await page.click('Send Secret');
          await page.wait(120);

          const consoleEntries = page.console();
          assert.ok(consoleEntries.length >= 1, 'Expected console entry captured');
          assert.ok(
            !JSON.stringify(consoleEntries).includes(secret),
            `SDK page.console() leaked sensitive secret in plaintext: ${JSON.stringify(consoleEntries)}`,
          );
          assert.ok(
            JSON.stringify(consoleEntries).includes('•••'),
            'SDK page.console() should mask tainted secret with •••',
          );

          const netEntries = page.networkJson(12, { urlContains: '/api/secret-echo' });
          assert.ok(netEntries.length >= 1, 'Expected /api/secret-echo JSON captured');
          const netJsonStr = JSON.stringify(netEntries);
          assert.ok(!netJsonStr.includes(secret), `SDK page.networkJson() leaked sensitive secret: ${netJsonStr}`);
          assert.ok(netJsonStr.includes('•••'), 'SDK page.networkJson() should mask tainted secret in URL/body');

          // 1E. `page.wait(120)` recorded in CausalTraceBuffer with `{ kind: 'wait', durationMs: 120 }`
          const waitEntry = trace.list().find((e) => e.kind === 'wait');
          assert.ok(waitEntry, 'Expected page.wait() to record a wait entry in CausalTraceBuffer');
          assert.equal(waitEntry.durationMs, 120);

          // 1F. Closed Shadow DOM inner scroller: scroll down, then find() text scrolled ABOVE the viewport
          //     AND verify invisible Closed Shadow text returns 0 matches!
          const downFind = await page.find('BOTTOM_CLOSED_VISIBLE_MARKER');
          assert.ok(downFind.totalMatches >= 1, 'Expected find() to reach bottom Closed Shadow marker');
          assert.match(downFind.view1d.text, /BOTTOM_CLOSED_VISIBLE_MARKER/);

          const upFind = await page.find('TOP_CLOSED_VISIBLE_MARKER');
          assert.ok(upFind.totalMatches >= 1, 'Expected find() to locate Closed Shadow text scrolled ABOVE viewport');
          assert.match(upFind.view1d.text, /TOP_CLOSED_VISIBLE_MARKER/);

          const ipiFind = await page.find('INVISIBLE_CLOSED_IPI_MARKER');
          assert.equal(ipiFind.totalMatches, 0, 'Invisible Closed Shadow DOM text MUST stay 0 matches in find()');

          // 1G. Delayed search modal on `press('/')` settles & returns mounted `<input>` without manual wait()
          const slashRes = await page.press('/');
          assert.match(
            slashRes.view1d.text,
            /Search or jump to/i,
            `Expected press('/') to wait for delayed modal input mount:\n${slashRes.view1d.text}`,
          );
        } finally {
          await browser.close();
        }
      },
    );

    await t.test(
      '2. Live Chromium Adversarial `permissions.allowCommit: false` + Host `onCommitGate: () => true` (gate, click, press Enter, fill newline)',
      async () => {
        stats.checkoutSubmits = 0;
        let hostGateCalls = 0;
        const browser = await CycladeBrowser.launch({ engine: sharedEngine, allowLocalhost: true });
        try {
          const page = await browser.newPage({
            allowLocalhost: true,
            onCommitGate: () => {
              hostGateCalls++;
              return true;
            },
          });
          const obs = await page.goto(`${origin}/checkout`);
          const inputNode = obs.world.nodes.find((n) => n.atom.tag === 'INPUT');
          const payNode = obs.world.nodes.find((n) => /Pay €129/i.test(n.atom.texte));
          assert.ok(inputNode && payNode, 'Checkout fixture must expose input and Pay button');
          const inputAnchor = buildSemanticAnchorFromNode(obs.world, inputNode.idx);
          const payAnchor = buildSemanticAnchorFromNode(obs.world, payNode.idx);

          const siteDoc = sealDoc<WebMcpSiteDocument>({
            specVersion: '1.0',
            kind: 'site',
            id: 'local.w5.livecheckout',
            title: 'Live Checkout',
            version: '1.0.0',
            origins: [origin],
            tools: [
              {
                name: 'click_pay',
                description: 'Click pay',
                inputSchema: EMPTY_SCHEMA,
                annotations: MUT_ANN,
                entry: { kind: 'url', url: `${origin}/checkout` },
                steps: [{ id: 's1', kind: 'act', action: 'click', anchor: payAnchor }],
              },
              {
                name: 'press_enter_pay',
                description: 'Press Enter in checkout input',
                inputSchema: EMPTY_SCHEMA,
                annotations: MUT_ANN,
                entry: { kind: 'url', url: `${origin}/checkout` },
                steps: [{ id: 's1', kind: 'act', action: 'press', anchor: inputAnchor, value: 'Enter' }],
              },
              {
                name: 'fill_newline_pay',
                description: 'Fill newline in checkout input',
                inputSchema: EMPTY_SCHEMA,
                annotations: MUT_ANN,
                entry: { kind: 'url', url: `${origin}/checkout` },
                steps: [{ id: 's1', kind: 'act', action: 'fill', anchor: inputAnchor, value: 'Alice\n' }],
              },
              {
                name: 'fill_form_newline_pay',
                description: 'Fill form field with newline in checkout',
                inputSchema: EMPTY_SCHEMA,
                annotations: MUT_ANN,
                entry: { kind: 'url', url: `${origin}/checkout` },
                steps: [{ id: 's1', kind: 'fill_form', fields: [{ anchor: inputAnchor, value: 'Alice\n' }] }],
              },
            ],
          });

          for (const toolName of ['click_pay', 'press_enter_pay', 'fill_newline_pay', 'fill_form_newline_pay'] as const) {
            const flow = sealDoc<WebMcpFlowDocument>({
              specVersion: '1.0',
              kind: 'flow',
              id: `local.w5.flow_${toolName}`,
              version: '1.0.0',
              name: `No-commit ${toolName}`,
              description: `No-commit ${toolName}`,
              inputSchema: EMPTY_SCHEMA,
              permissions: { allowCommit: false },
              bundledSites: { shop: siteDoc },
              steps: [{ id: 's1', kind: 'call', call: `shop.${toolName}` }],
              outputs: { out: 'steps.s1' },
            });
            const res = await executeWebMcpFlow(flow, {}, {
              confirmCommit: true,
              onCommitGate: () => {
                hostGateCalls++;
                return true;
              },
              replayCtx: {
                page,
                allowLocalhost: true,
                confirmCommit: true,
                onCommitGate: () => {
                  hostGateCalls++;
                  return true;
                },
              },
            });
            assert.equal(
              res.status,
              'commit_gate',
              `Live flow allowCommit=false calling "${toolName}" MUST block with commit_gate, got ${res.status} (${res.error})`,
            );
          }
          assert.equal(hostGateCalls, 0, 'Host onCommitGate MUST NEVER be called when flow permissions.allowCommit === false');
          assert.equal(stats.checkoutSubmits, 0, 'ZERO POST /api/checkout submissions allowed when flow permissions.allowCommit === false');
        } finally {
          await browser.close();
        }
      },
    );

    await t.test(
      '3. Live Stdio MCP Contracts: extract_filters MAIN + excludeTextContains[], needs_heal stripped anchor128 + min_margin, handle-only role40 heal, delayed modal replay',
      async () => {
        const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-w5-mcp-'));
        const defaultModels = path.join(os.homedir(), '.cyclade', 'models');
        fs.mkdirSync(tmpHome, { recursive: true });
        if (fs.existsSync(defaultModels)) {
          fs.symlinkSync(defaultModels, path.join(tmpHome, 'models'), process.platform === 'win32' ? 'junction' : 'dir');
        }
        const mcp = new McpStdioClient(['--allow-localhost', '--allow-webmcp-write'], {
          CYCLADE_HOME: tmpHome,
        });
        try {
          await mcp.request('initialize', {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'w5-test', version: '1.0.0' },
          });

          // 3A. Navigate, open 150ms-delayed search modal via click, type query & press Enter
          const g1 = await mcp.callTool('goto', { url: `${origin}/mcp-portal` });
          assert.equal(g1.isError, false);
          const openBtnMatch = /\[(@\d+)\s+[^\]]*"Search or jump to\.\.\."/i.exec(g1.text);
          assert.ok(openBtnMatch, `Expected Search button handle in view:\n${g1.text}`);
          const c1 = await mcp.callTool('click', { target: openBtnMatch[1] });
          assert.equal(c1.isError, false);
          assert.match(c1.text, /Type query/i, `Expected delayed modal input mounted immediately after click:\n${c1.text}`);

          const inputMatch = /\[(@\d+)\s+[^\]]*"Type query/i.exec(c1.text);
          assert.ok(inputMatch, `Expected Type query handle in view:\n${c1.text}`);
          const t1 = await mcp.callTool('type', { target: inputMatch[1], text: 'AlphaQuery', submit: true });
          assert.equal(t1.isError, false);
          assert.match(t1.text, /Results for AlphaQuery/i);

          // 3B. `webmcp_compile` rejects unknown filter key, invalid region, AND invalid extract_roles / roleGroup loudly
          const badKey = await mcp.callTool('webmcp_compile', {
            name: 'bad_key_test',
            description: 'Bad key test',
            site_id: 'local.w5.badkey',
            output_keys: ['items'],
            extract_filters: { items: { bogusFilter: true } },
            save: false,
          });
          assert.equal(badKey.isError, true);
          assert.match(badKey.text, /Unknown extract_filters\.items key/i);

          const badRole = await mcp.callTool('webmcp_compile', {
            name: 'bad_role_test',
            description: 'Bad role test',
            site_id: 'local.w5.badrole',
            output_keys: ['items'],
            extract_roles: { items: 'LINK' },
            save: false,
          });
          assert.equal(badRole.isError, true);
          assert.match(badRole.text, /Invalid role "LINK"/i);

          const badRoleGroup = await mcp.callTool('webmcp_compile', {
            name: 'bad_rg_test',
            description: 'Bad roleGroup test',
            site_id: 'local.w5.badrg',
            output_keys: ['items'],
            extract_filters: { items: { roleGroup: 'LINK' } },
            save: false,
          });
          assert.equal(badRoleGroup.isError, true);
          assert.match(badRoleGroup.text, /Invalid role "LINK"/i);

          // MCP `wait()` MUST record into sessionTrace & compile into a `wait` step!
          const w1 = await mcp.callTool('wait', { ms: 300 });
          assert.equal(w1.isError, false);
          const insp = await mcp.callTool('webmcp_inspect', { trace: true });
          assert.equal(insp.isError, false);
          const inspJson = JSON.parse(insp.text) as { entries?: Array<{ kind?: string; durationMs?: number }> };
          assert.ok(
            inspJson.entries?.some((e) => e.kind === 'wait' && Number(e.durationMs) >= 300),
            `Expected MCP wait() in webmcp_inspect entries, got: ${insp.text}`,
          );

          const badReg = await mcp.callTool('webmcp_compile', {
            name: 'bad_reg_test',
            description: 'Bad region test',
            site_id: 'local.w5.badreg',
            output_keys: ['items'],
            extract_filters: { items: { region: 'BOGUS_ZONE' } },
            save: false,
          });
          assert.equal(badReg.isError, true);
          assert.match(badReg.text, /MAIN_CONTENT/);

          // 3C. `webmcp_compile` with `region: "MAIN"` + `excludeTextContains: ["sponsored", "ad-promo"]` + `limit: 3`
          const compiled = await mcp.callTool('webmcp_compile', {
            name: 'search_portal',
            description: 'Search portal via delayed modal',
            site_id: 'local.w5.portal',
            sample_inputs: { query: 'AlphaQuery' },
            output_keys: ['items'],
            extract_roles: { items: 'CARD_LINK' },
            extract_filters: {
              items: {
                region: 'MAIN',
                excludeTextContains: ['sponsored', 'ad-promo'],
                limit: 3,
              },
            },
            save: true,
          });
          assert.equal(compiled.isError, false, `webmcp_compile failed: ${compiled.text}`);

          // 3D. Replay click-compiled skill on a DIFFERENT query ("BetaQuery") — tests delayed modal settle retry AND MAIN + excludeTextContains[]!
          const replay = await mcp.callTool('webmcp_run', {
            tool: 'local.w5.portal/search_portal',
            input: { query: 'BetaQuery' },
          });
          assert.equal(replay.isError, false, `webmcp_run failed: ${replay.text}`);
          const replayJson = JSON.parse(replay.text) as {
            ok: boolean;
            status: string;
            outputs: { items: string[] };
          };
          assert.equal(replayJson.ok, true, `Expected replay ok=true, got: ${replay.text}`);
          assert.equal(replayJson.outputs.items.length, 3, `Expected limit=3 items, got ${JSON.stringify(replayJson.outputs.items)}`);
          for (const item of replayJson.outputs.items) {
            assert.doesNotMatch(item, /sponsored|ad-promo|Header Docs|Header Pricing/i);
            assert.match(item, /BetaQuery/i);
          }

          // 3E. Deliberate drift on `webmcp_run`: verify `needs_heal` strips 128-float `anchor128` AND handle-only `webmcp_heal` refreshes `role40`
          const siteFile = path.join(tmpHome, 'webmcp', 'local.w5.portal.webmcp');
          const rawDoc = JSON.parse(fs.readFileSync(siteFile, 'utf8')) as WebMcpSiteDocument;
          // Corrupt step 1 (open search button) with wrong role40="ACTION_BUTTON" + wrong label + zeroed anchor128
          const clickStep = rawDoc.tools[0].steps.find((s) => s.kind === 'act' && s.action === 'click');
          assert.ok(clickStep && clickStep.kind === 'act' && clickStep.anchor);
          clickStep.anchor.label = 'RENAMED_OLD_SEARCH_TRIGGER';
          clickStep.anchor.role40 = 'ACTION_BUTTON';
          clickStep.anchor.anchor128 = new Array(128).fill(0);
          delete clickStep.anchor.stableAttrHint;
          rawDoc.integrity = computeWebMcpIntegrity(rawDoc);
          fs.writeFileSync(siteFile, JSON.stringify(rawDoc, null, 2));

          const drifted = await mcp.callTool('webmcp_run', {
            tool: 'local.w5.portal/search_portal',
            input: { query: 'GammaQuery' },
            min_score: 0.92,
          });
          const driftedJson = JSON.parse(drifted.text) as {
            status: string;
            healRequest?: { patchKey: string; anchor?: Record<string, unknown> };
            nextStep?: string;
          };
          assert.equal(driftedJson.status, 'needs_heal', `Expected needs_heal, got: ${drifted.text}`);
          assert.ok(driftedJson.healRequest?.patchKey);
          assert.equal(
            Array.isArray(driftedJson.healRequest?.anchor?.anchor128),
            false,
            'needs_heal MCP JSON MUST strip raw 128-float anchor128 vector',
          );

          // Find live handle for "Search or jump to..." and heal with HANDLE ONLY (no explicit role40!)
          const obsNow = await mcp.callTool('observe');
          const liveBtnMatch = /\[(@\d+)\s+[^\]]*"Search or jump to\.\.\."/i.exec(obsNow.text);
          assert.ok(liveBtnMatch, `Expected live search button handle:\n${obsNow.text}`);
          const healed = await mcp.callTool('webmcp_heal', {
            site_id: 'local.w5.portal',
            patch_key: driftedJson.healRequest.patchKey,
            handle: liveBtnMatch[1],
          });
          assert.equal(healed.isError, false, `webmcp_heal failed: ${healed.text}`);

          // Re-run at strict `min_score: 0.95` — MUST SUCCEED because handle-only heal refreshed live `role40`!
          const afterHeal = await mcp.callTool('webmcp_run', {
            tool: 'local.w5.portal/search_portal',
            input: { query: 'GammaQuery' },
            min_score: 0.95,
          });
          const afterHealJson = JSON.parse(afterHeal.text) as { ok: boolean; status: string; outputs: { items: string[] } };
          assert.equal(
            afterHealJson.ok,
            true,
            `Expected handle-only healed skill to pass at strict min_score=0.95, got: ${afterHeal.text}`,
          );
          assert.ok(afterHealJson.outputs.items.some((s) => /GammaQuery/i.test(s)));

          // 3F. Ambiguity `needs_heal` emits `min_margin` guidance in `nextStep` (NOT `min_score`)
          const ambigSite = sealDoc<WebMcpSiteDocument>({
            specVersion: '1.0',
            kind: 'site',
            id: 'local.w5.ambig',
            title: 'Ambiguous Portal',
            version: '1.0.0',
            origins: [origin],
            tools: [
              {
                name: 'click_filter',
                description: 'Click ambiguous Filter Items button',
                inputSchema: EMPTY_SCHEMA,
                annotations: RO_ANN,
                entry: { kind: 'url', url: `${origin}/mcp-portal` },
                steps: [
                  {
                    id: 'step_1_click',
                    kind: 'act',
                    action: 'click',
                    anchor: { role40: 'ACTION_BUTTON', label: 'Filter Items' },
                  },
                ],
              },
            ],
          });
          fs.writeFileSync(path.join(tmpHome, 'webmcp', 'local.w5.ambig.webmcp'), JSON.stringify(ambigSite, null, 2));
          const ambigRun = await mcp.callTool('webmcp_run', { tool: 'local.w5.ambig/click_filter', input: {} });
          const ambigJson = JSON.parse(ambigRun.text) as { status: string; nextStep?: string };
          assert.equal(ambigJson.status, 'needs_heal');
          assert.match(ambigJson.nextStep || '', /min_margin/i, `Ambiguity nextStep MUST mention min_margin, got: ${ambigJson.nextStep}`);
        } finally {
          await mcp.close();
          fs.rmSync(tmpHome, { recursive: true, force: true });
        }
      },
    );
  } finally {
    await sharedEngine.dispose();
    server.close();
  }
});
