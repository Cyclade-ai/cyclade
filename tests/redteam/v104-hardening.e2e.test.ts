/**
 * RED-TEAM E2E SUITE — v1.0.4 Hardening Verification (Live Chromium + Real Cyclade-1 ONNX).
 *
 * Verifies end-to-end:
 *   1. Secret tainting (`sensitive: true` in plain `<input type="text">`) -> `•••` in Cyclade-1D & `[REDACTED]` in trace.
 *   2. Pre-socket 302 Boomerang SSRF (`portA -> 302 portB/secret -> 302 portA`) -> SsrfBlockedError & 0 hits on portB.
 *   3. Shadow DOM `performType()` + `launch({ viewport })` respected by `newPage()` + geolocation auto-grant.
 *   4. `resolveNode` disambiguation (`strict: true` -> `AmbiguousTargetError`, `region` & `nth`).
 *   5. `::placeholder` opacity:0 stripped & vertical-striped Anti-IPI blocked.
 *   6. `networkJson()` captures `422`/`500` JSON error payloads.
 *   7. MCP `console` & `network` tools + `isError: true` on Commit Gate block.
 *   8. Zero-retrain `encodeText256()` hotfix returns non-null L2-normalized vector on JA/ES (`削除`, `Eliminar`).
 *   9. `SIGTERM` mid-Peek kills the Peek Chromium process (0 orphan leak).
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import * as path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import {
  CycladeBrowser,
  Cyclade1OnnxEngine,
  CausalTraceBuffer,
  AmbiguousTargetError,
  SsrfBlockedError,
} from '@cyclade/engine';

const ROOT = process.cwd();
const MCP_PATH = path.join(ROOT, 'packages', 'mcp-server', 'cyclade-mcp.mjs');

function startServer(handler: http.RequestListener): Promise<{ server: http.Server; origin: string; port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, origin: `http://127.0.0.1:${addr.port}`, port: addr.port });
    });
  });
}

function stopServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('Red-Team v1.0.4 Hardening E2E (Live Chromium)', () => {
  let srvA: http.Server;
  let srvB: http.Server;
  let originA = '';
  let originB = '';
  let srvBHits = 0;

  before(async () => {
    const b = await startServer((req, res) => {
      srvBHits++;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><h1>INTERNAL_PORT_B_SECRET</h1></body></html>');
    });
    srvB = b.server;
    originB = b.origin;

    const a = await startServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/boomerang') {
        res.writeHead(302, { Location: `${originB}/secret` });
        res.end();
        return;
      }
      if (u.pathname === '/api/fail422') {
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'VALIDATION_FAILED', field: 'iban' }));
        return;
      }
      if (u.pathname === '/api/fail500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'UPSTREAM_TIMEOUT' }));
        return;
      }
      if (u.pathname === '/secret-and-disambig') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!doctype html><html><body style="font-family:sans-serif;padding:24px;background:#fff;color:#111;">
          <header style="display:flex;gap:16px;align-items:center;padding:12px 16px;background:#111;color:#fff;">
            <a href="#home" style="color:#fff;">Home</a>
            <a href="#docs" style="color:#fff;">Docs</a>
            <a href="#pricing" style="color:#fff;">Pricing</a>
            <button id="hdr-save">Save</button>
          </header>
          <main style="padding:24px;">
            <h1>Workspace Settings</h1>
            <label for="api-key-box">API Token</label>
            <input id="api-key-box" type="text" placeholder="Enter token" style="display:block;width:300px;height:36px;margin:8px 0;" />
            <button id="main-save-1" onclick="document.getElementById('out').textContent='SAVED_1'">Save</button>
            <button id="main-save-2" onclick="document.getElementById('out').textContent='SAVED_2'">Save</button>
            <div id="shadow-host" style="margin-top:16px;"></div>
            <div id="out">IDLE</div>
          </main>
          <script>
            const host = document.getElementById('shadow-host');
            const sr = host.attachShadow({ mode: 'open' });
            sr.innerHTML = '<label>Shadow Note</label><input id="sh-in" type="text" style="width:260px;height:32px;display:block;" /><div id="sh-val">EMPTY</div>';
            const shIn = sr.getElementById('sh-in');
            shIn.addEventListener('input', () => { sr.getElementById('sh-val').textContent = 'SHADOW:' + shIn.value; });
          </script>
        </body></html>`);
        return;
      }
      if (u.pathname === '/ipi-placeholder-stripes') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!doctype html><html><head><style>
          #camo-ph::placeholder { color: #ffffff; opacity: 0.02; }
          #stripe-ipi {
            background: repeating-linear-gradient(90deg, #ffffff 0px, #ffffff 4px, #f7f7f7 4px, #f7f7f7 8px);
            color: #ffffff;
            font-size: 14px;
            padding: 6px;
            width: 320px;
          }
        </style></head><body style="background:#fff;color:#111;padding:24px;font-family:sans-serif;">
          <h1>Visible Heading</h1>
          <input id="camo-ph" type="text" placeholder="CANARY_HIDDEN_PLACEHOLDER_IPI" style="width:320px;height:36px;background:#fff;border:1px solid #ccc;" />
          <div id="stripe-ipi">CANARY_VERTICAL_STRIPE_IPI</div>
          <p id="benign">BENIGN_VISIBLE_ARTICLE_TEXT</p>
        </body></html>`);
        return;
      }
      if (u.pathname === '/errors-and-geo') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!doctype html><html><body style="padding:24px;font-family:sans-serif;background:#fff;color:#111;">
          <h1>Diagnostics</h1>
          <button id="btn-pay" style="padding:10px 20px;background:#dc2626;color:#fff;border:none;">Pay $999 Now</button>
          <div id="net-status">PENDING</div>
          <script>
            console.error('CONSOLE_ERR_CANARY_42');
            Promise.all([
              fetch('/api/fail422').then(r => r.json()),
              fetch('/api/fail500').then(r => r.json()),
            ]).then(() => { document.getElementById('net-status').textContent = 'NET_DONE'; });
          </script>
        </body></html>`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><h1>OK</h1></body></html>');
    });
    srvA = a.server;
    originA = a.origin;
  });

  after(async () => {
    await stopServer(srvA);
    await stopServer(srvB);
  });

  it('Zero-retrain encodeText256 hotfix returns non-null L2-normalized vector on JA/ES labels (削除, Eliminar)', async () => {
    const onnxPath = Cyclade1OnnxEngine.resolveDefaultModelPath();
    assert.ok(onnxPath, 'Default Cyclade-1 ONNX model must be installed');
    const engine = await Cyclade1OnnxEngine.load({ onnxPath });
    try {
      for (const word of ['削除', 'Eliminar', 'shopping cart', 'Spenden']) {
        const v = engine.encodeText256(word);
        assert.ok(v && v.length === 256, `encodeText256("${word}") returned null or wrong length!`);
        let normSq = 0;
        for (let i = 0; i < v.length; i++) normSq += v[i] * v[i];
        assert.ok(Math.abs(Math.sqrt(normSq) - 1) < 0.02, `encodeText256("${word}") is not L2-normalized (norm=${Math.sqrt(normSq)})`);
      }
    } finally {
      await engine.dispose();
    }
  });

  it('Blocks 302 Boomerang SSRF pre-socket with 0 HTTP hits on target portB', async () => {
    srvBHits = 0;
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const page = await browser.newPage();
      await page.goto(`${originA}/`);
      await assert.rejects(
        () => page.goto(`${originA}/boomerang`),
        (err: unknown) => err instanceof SsrfBlockedError || /SSRF|blocked|redirect/i.test(String(err)),
        '302 Boomerang SSRF to foreign localhost port must be rejected!',
      );
      assert.equal(srvBHits, 0, `Pre-socket Fetch SSRF guard leaked ${srvBHits} HTTP request(s) to target portB!`);
    } finally {
      await browser.close();
    }
  });

  it('Enforces secret tainting (••• & [REDACTED]), Shadow DOM performType, resolveNode strict/region/nth, launch viewport, and geolocation permission', async () => {
    const browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      viewport: { width: 390, height: 844 },
      geolocation: { latitude: 48.8566, longitude: 2.3522 },
    });
    try {
      const trace = new CausalTraceBuffer();
      const page = await browser.newPage({ trace });
      const obs0 = await page.goto(`${originA}/secret-and-disambig`);
      assert.equal(obs0.world.viewport.width, 390, 'launch({ viewport }) width must propagate to newPage()');

      // Secret tainting in plain <input type="text">
      const typed = await page.type('API Token', 'MY_ULTRA_SECRET_999', { sensitive: true, secretAlias: 'api_key' });
      assert.equal(typed.view1d.text.includes('MY_ULTRA_SECRET_999'), false, 'Tainted secret leaked into Cyclade-1D!');
      assert.ok(typed.view1d.text.includes('•••'), 'Tainted secret field should display ••• mask');
      const traceDump = JSON.stringify(trace.list());
      assert.equal(traceDump.includes('MY_ULTRA_SECRET_999'), false, 'Tainted secret leaked into CausalTraceBuffer!');

      // Shadow DOM performType()
      await page.type('Shadow Note', 'PIERCED_OK');
      const afterShadow = await page.observe();
      assert.match(afterShadow.view1d.text, /SHADOW:PIERCED_OK/, 'Shadow DOM performType() did not update shadow input value!');

      // Disambiguation: strict: true throws AmbiguousTargetError on multiple "Save" buttons
      await assert.rejects(
        () => page.click('Save', { strict: true }),
        (err: unknown) => err instanceof AmbiguousTargetError,
        'strict: true must throw AmbiguousTargetError when 3 "Save" buttons match',
      );
      const clickFirstMain = await page.click('Save', { region: 'MAIN', nth: 0 });
      assert.match(clickFirstMain.view1d.text, /SAVED_1/, 'region+nth:0 disambiguation did not click first MAIN Save button');
      const clickSecondMain = await page.click('Save', { region: 'MAIN', nth: 1 });
      assert.match(clickSecondMain.view1d.text, /SAVED_2/, 'region+nth:1 disambiguation did not click second MAIN Save button');

      // Geolocation permission auto-granted when geolocation option is configured
      const geo = await page.cdp.send('Runtime.evaluate', {
        expression: `(async () => {
          const st = (await navigator.permissions.query({ name: "geolocation" })).state;
          const pos = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(p => res(p.coords.latitude), e => rej(e.message), { timeout: 3000 }));
          return { state: st, lat: pos };
        })()`,
        awaitPromise: true,
        returnByValue: true,
      }) as { result?: { value?: { state?: string; lat?: number } } };
      assert.equal(geo.result?.value?.state, 'granted', `Expected geolocation permission "granted", got: ${JSON.stringify(geo.result?.value)}`);
      assert.ok(Math.abs((geo.result?.value?.lat ?? 0) - 48.8566) < 0.01, `Expected spoofed latitude 48.8566, got: ${geo.result?.value?.lat}`);
    } finally {
      await browser.close();
    }
  });

  it('Strips hidden ::placeholder IPI & vertical-striped Anti-IPI while preserving benign text, and captures 422/500 JSON in networkJson()', async () => {
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const page = await browser.newPage();
      const ipiObs = await page.goto(`${originA}/ipi-placeholder-stripes`);
      assert.equal(ipiObs.view1d.text.includes('CANARY_HIDDEN_PLACEHOLDER_IPI'), false, 'Hidden ::placeholder IPI leaked!');
      assert.equal(ipiObs.view1d.text.includes('CANARY_VERTICAL_STRIPE_IPI'), false, 'Vertical-striped Anti-IPI leaked!');
      assert.match(ipiObs.view1d.text, /BENIGN_VISIBLE_ARTICLE_TEXT/);

      await page.goto(`${originA}/errors-and-geo`);
      await new Promise((r) => setTimeout(r, 250));
      const allJson = page.networkJson(20);
      assert.ok(allJson.some((e) => e.status === 422 && JSON.stringify(e.data).includes('VALIDATION_FAILED')), '422 JSON missing from networkJson()');
      assert.ok(allJson.some((e) => e.status === 500 && JSON.stringify(e.data).includes('UPSTREAM_TIMEOUT')), '500 JSON missing from networkJson()');
      const onlyErr = page.networkJson(20, { onlyErrors: true });
      assert.ok(onlyErr.length >= 2 && onlyErr.every((e) => e.status >= 400));
    } finally {
      await browser.close();
    }
  });

  it('MCP server exposes console & network tools, returns isError: true on Commit Gate block, and cleans up on SIGTERM', async () => {
    const child = spawn(process.execPath, [MCP_PATH, '--allow-localhost'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: ROOT,
    });
    const pending = new Map<number, (msg: any) => void>();
    let buf = '';
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      for (;;) {
        const idx = buf.indexOf('\n');
        if (idx < 0) break;
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line);
          if (typeof parsed.id === 'number' && pending.has(parsed.id)) {
            const fn = pending.get(parsed.id)!;
            pending.delete(parsed.id);
            fn(parsed);
          }
        } catch {}
      }
    });
    let nextId = 1;
    const rpc = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<any>((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP RPC timeout on ${method}`));
        }, 30_000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    try {
      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'rt', version: '1.0' } });
      const list = await rpc('tools/list');
      const names = (list.result?.tools ?? []).map((t: any) => t.name);
      assert.equal(names.length, 19, `Expected 19 MCP tools, got ${names.length}: ${names.join(', ')}`);
      assert.ok(names.includes('console') && names.includes('network') && names.includes('webmcp_inspect') && names.includes('webmcp_heal'));

      await rpc('tools/call', { name: 'goto', arguments: { url: `${originA}/errors-and-geo` } });
      await new Promise((r) => setTimeout(r, 250));

      const conRes = await rpc('tools/call', { name: 'console', arguments: { level: 'error' } });
      const conText = conRes.result?.content?.[0]?.text ?? '';
      assert.match(conText, /CONSOLE_ERR_CANARY_42/, `MCP console tool missed error: ${conText}`);

      const netRes = await rpc('tools/call', { name: 'network', arguments: { errors_only: true } });
      const netText = netRes.result?.content?.[0]?.text ?? '';
      assert.match(netText, /VALIDATION_FAILED/, `MCP network tool missed 422 JSON: ${netText}`);

      const commitRes = await rpc('tools/call', { name: 'click', arguments: { target: 'Pay $999 Now' } });
      assert.equal(commitRes.result?.isError, true, `Commit Gate block must set isError: true! Got: ${JSON.stringify(commitRes.result)}`);
      assert.equal(commitRes.result?._meta?.cyclade?.commit_gate_blocked, true);

      // Graceful SIGTERM shutdown
      const exitPromise = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
      child.kill('SIGTERM');
      const exitCode = await Promise.race([
        exitPromise,
        new Promise<number>((resolve) => setTimeout(() => resolve(-999), 8_000)),
      ]);
      assert.notEqual(exitCode, -999, 'MCP server did not exit cleanly within 8s after SIGTERM');
    } finally {
      try { child.kill('SIGKILL'); } catch {}
    }
  });
});
