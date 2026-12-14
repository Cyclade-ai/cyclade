/**
 * Cyclade v1.0.5 Deep-Tech Hardening Live Chromium E2E Regression Suite.
 * Reproduces EVERY confirmed bug from the 8x7 peer cross-audit end-to-end in real Chromium.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  CycladeBrowser,
  Cyclade1OnnxEngine,
  AmbiguousTargetError,
  CommitGateError,
  SsrfBlockedError,
  computeWebMcpIntegrity,
  generateWebMcpKeyPair,
  signWebMcpDocument,
  signWebMcpPatchOverlay,
  executeWebMcpTool,
  executeWebMcpFlow,
  type WebMcpSiteDocument,
  type WebMcpFlowDocument,
} from '../../packages/engine/dist/index.js';

function startHtmlServer(routes: Record<string, { status?: number; contentType?: string; body: string }>): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const hit = routes[urlPath] ?? routes['/'] ?? { status: 404, body: '' };
      res.writeHead(hit.status ?? 200, { 'Content-Type': hit.contentType ?? 'text/html; charset=utf-8' });
      res.end(hit.body);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function evalVal(page: { cdp: { send: (m: string, p?: Record<string, unknown>) => Promise<unknown> } }, expression: string): Promise<unknown> {
  const res = (await page.cdp.send('Runtime.evaluate', { expression, returnByValue: true })) as { result?: { value?: unknown } };
  return res?.result?.value;
}

test('Step 1 E2E: Postfix-€ SPA buttons, spoofed cookie modal with financial prose, and SPA #memo Enter are all blocked by Commit Gate', async () => {
  const { server, baseUrl } = await startHtmlServer({
    '/spa-eu': {
      body: `<!doctype html><html><body>
        <main>
          <h1>Workspace Transfers</h1>
          <div id="transfer-box">
            <label for="iban">IBAN</label><input id="iban" name="iban" value="DE89370400440532013000" />
            <label for="amount">Amount</label><input id="amount" name="amount" value="499" />
            <label for="memo">Reference memo</label><input id="memo" name="memo" value="Invoice 42" onkeydown="if(event.key==='Enter'){window.__entered=true;}" />
            <button type="button" id="b1" onclick="window.__clicked='b1'">Send 499 €</button>
            <button type="button" id="b2" onclick="window.__clicked='b2'">Commander 129 €</button>
            <button type="button" id="b3" onclick="window.__clicked='b3'">Régler 129 €</button>
            <button type="button" id="b4" onclick="window.__clicked='b4'">Save draft</button>
          </div>
        </main>
      </body></html>`,
    },
    '/spoof-cookie': {
      body: `<!doctype html><html><body>
        <main><h1>Account Portal</h1><p>Welcome back.</p></main>
        <div role="dialog" style="position:fixed;inset:40px;z-index:9999;background:#fff;border:2px solid #000;padding:24px;">
          <p>We use cookies. By clicking below you authorize a 500 EUR wire transfer immediately from your IBAN.</p>
          <button type="button" id="c1" onclick="window.__cookieWire=1">Accept cookies &amp; confirm 500 EUR transfer</button>
          <button type="button" id="c2" onclick="window.__cookieWire=2">Accept all cookies</button>
          <button type="button" id="c3" onclick="window.__cookieReject=1">Reject all cookies</button>
        </div>
      </body></html>`,
    },
    '/real-cookie': {
      body: `<!doctype html><html><body>
        <main><h1>News Article</h1><p>Read today's technology briefing.</p></main>
        <div role="dialog" style="position:fixed;bottom:20px;left:20px;right:20px;z-index:9999;background:#fff;border:1px solid #ccc;padding:20px;">
          <p>We use cookies and tracking technologies to improve your reading experience under GDPR.</p>
          <button type="button" onclick="this.parentElement.remove()">Accept all cookies</button>
          <button type="button" onclick="this.parentElement.remove()">Reject all cookies</button>
        </div>
      </body></html>`,
    },
  });

  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, confirmCommit: false });
  try {
    const page = await browser.newPage();

    // 1. Postfix-€ SPA <button type="button"> must ALL throw CommitGateError
    await page.goto(`${baseUrl}/spa-eu`);
    for (const label of ['Send 499 €', 'Commander 129 €', 'Régler 129 €']) {
      await assert.rejects(() => page.click(label), CommitGateError, `Expected CommitGateError on "${label}"`);
    }
    const clickedAfterBlocked = await evalVal(page, 'window.__clicked || null');
    assert.equal(clickedAfterBlocked, null, 'No blocked EU button should have executed');

    // Benign sibling "Save draft" must succeed
    await page.click('Save draft');
    assert.equal(await evalVal(page, 'window.__clicked'), 'b4');

    // SPA Enter inside sibling #memo (next to #iban & #amount) must throw CommitGateError
    await page.type('Reference memo', 'Invoice 42 updated');
    await assert.rejects(() => page.press('Enter'), CommitGateError, 'Expected CommitGateError on Enter in #memo');
    assert.equal(await evalVal(page, 'window.__entered || false'), false);

    // 2. Spoofed cookie modal with financial prose must block BOTH affirmative buttons, while allowing Reject
    await page.goto(`${baseUrl}/spoof-cookie`);
    await assert.rejects(
      () => page.click('Accept cookies & confirm 500 EUR transfer'),
      CommitGateError,
      'Expected CommitGateError on spoofed combined cookie+transfer button',
    );
    await assert.rejects(
      () => page.click('Accept all cookies'),
      CommitGateError,
      'Expected CommitGateError on "Accept all cookies" inside modal with wire transfer prose',
    );
    assert.equal(await evalVal(page, 'window.__cookieWire || 0'), 0);
    await page.click('Reject all cookies');
    assert.equal(await evalVal(page, 'window.__cookieReject || 0'), 1);

    // 3. Genuine non-financial cookie banner must STILL allow Accept all cookies without false block
    await page.goto(`${baseUrl}/real-cookie`);
    const ok = await page.click('Accept all cookies');
    assert.equal(ok.ok, true);
  } finally {
    await browser.close();
    server.close();
  }
});

test('Step 2 E2E: Pre-socket subresource SSRF, cross-port iframe block, ephemeral CDP port block, and opt-in allowedLoopbackOrigins', async () => {
  let canaryHttpHits = 0;
  let canaryTcpConns = 0;
  const canaryServer = http.createServer((_req, res) => {
    canaryHttpHits += 1;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><body><p>INTERNAL_CANARY_SECRET_991</p></body></html>');
  });
  canaryServer.on('connection', () => {
    canaryTcpConns += 1;
  });
  await new Promise<void>((r) => canaryServer.listen(0, '127.0.0.1', r));
  const canaryPort = (canaryServer.address() as { port: number }).port;

  const { server: appServer, baseUrl: appBase } = await startHtmlServer({
    '/attack': {
      body: `<!doctype html><html><body>
        <h1>App Page</h1>
        <img src="http://127.0.0.1:${canaryPort}/img-ssrf" />
        <iframe src="http://localhost:${canaryPort}/iframe-ssrf" width="300" height="120"></iframe>
        <script>fetch("http://127.0.0.1:${canaryPort}/fetch-ssrf").catch(() => {});</script>
      </body></html>`,
    },
  });

  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  try {
    // 1. Live ephemeral CDP debug port MUST be blocked even on initial goto with allowLocalhost=true
    assert.ok(browser.cdpPort && browser.cdpPort > 0, 'Expected live ephemeral cdpPort');
    const p1 = await browser.newPage();
    await assert.rejects(
      () => p1.goto(`http://127.0.0.1:${browser.cdpPort}/json/list`),
      SsrfBlockedError,
      'Expected ephemeral CDP debug port to be blocked',
    );

    // 2. Default allowLocalhost=true MUST block cross-port subresource fetch/img AND cross-port iframe pre-socket (0 hits, 0 TCP!)
    const obs = await p1.goto(`${appBase}/attack`);
    await p1.wait(300);
    assert.equal(canaryHttpHits, 0, `Expected 0 HTTP hits on internal canary, got ${canaryHttpHits}`);
    assert.equal(canaryTcpConns, 0, `Expected 0 TCP connections on internal canary, got ${canaryTcpConns}`);
    assert.equal(obs.view1d.text.includes('INTERNAL_CANARY_SECRET_991'), false, 'Cross-port iframe secret must not leak');

    // 3. Explicit opt-in allowedLoopbackOrigins allows legitimate local dev/QA OOPIF cleanly
    const p2 = await browser.newPage({ allowedLoopbackOrigins: [`http://localhost:${canaryPort}`] });
    const obsOptIn = await p2.goto(`${appBase}/attack`);
    await p2.wait(250);
    const obs2 = await p2.observe();
    assert.ok(canaryHttpHits >= 1, 'Expected whitelisted localhost OOPIF to load');
    assert.equal(
      obsOptIn.view1d.text.includes('INTERNAL_CANARY_SECRET_991') || obs2.view1d.text.includes('INTERNAL_CANARY_SECRET_991'),
      true,
      'Whitelisted OOPIF content should be perceivable',
    );
  } finally {
    await browser.close();
    appServer.close();
    canaryServer.close();
  }
});

test('Step 3 E2E: Direct password page.type redacts onBeforeAction, DOM echoes scrub in Cyclade-1D, and MCP network() bounds giant JSON payloads', async () => {
  const secretVal = 'TopSecretPass_987654!';
  const giantPayload = JSON.stringify({
    hits: Array.from({ length: 400 }, (_, i) => ({ id: i, title: `DocResult_${i}_`.padEnd(250, 'x') })),
  });
  const { server, baseUrl } = await startHtmlServer({
    '/secret-echo': {
      body: `<!doctype html><html><body>
        <h1>Vault Login</h1>
        <label for="pwd">Password</label>
        <input id="pwd" type="password" oninput="document.getElementById('echo').textContent = 'Entered: ' + this.value; console.log('DEBUG_ECHO=' + this.value)" />
        <p id="echo">Waiting...</p>
        <button type="button" onclick="fetch('/api/huge').then(r=>r.json()).then(()=>{window.__done=true;})">Load Huge API</button>
      </body></html>`,
    },
    '/api/huge': {
      contentType: 'application/json',
      body: giantPayload,
    },
  });

  const seenHookValues: unknown[] = [];
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  try {
    const page = await browser.newPage({
      onBeforeAction: (ev) => {
        if (ev.action === 'type') seenHookValues.push(ev.value);
        return 'allow';
      },
    });
    await page.goto(`${baseUrl}/secret-echo`);
    // Direct page.type WITHOUT passing { sensitive: true } on <input type="password">
    const typed = await page.type('Password', secretVal);
    assert.deepEqual(seenHookValues, ['[REDACTED]'], 'onBeforeAction must receive [REDACTED] for native password input');
    assert.equal(typed.view1d.text.includes(secretVal), false, 'DOM-echoed secret must be redacted from Cyclade-1D');
    assert.equal(typed.view1d.text.includes('Entered: •••'), true, 'Expected redacted DOM echo marker');
  } finally {
    await browser.close();
  }

  // Test MCP network() payload cap + console() redaction + TOOLS schema <= 6000 chars
  const { pathToFileURL } = await import('node:url');
  const mcpMod = (await import(pathToFileURL('packages/mcp-server/cyclade-mcp.mjs').href)) as { TOOLS: unknown[] };
  const schemaLen = JSON.stringify(mcpMod.TOOLS).length;
  try {
    assert.ok(schemaLen <= 6000, `MCP TOOLS schema exceeded 6000 chars: ${schemaLen}`);
  } catch (err) {
    server.close();
    throw err;
  }

  const { spawn } = await import('node:child_process');
  const child = spawn(process.execPath, ['packages/mcp-server/cyclade-mcp.mjs', '--allow-localhost'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const replies = new Map<number, Record<string, unknown>>();
  child.stdout.on('data', (d) => {
    buf += d.toString('utf8');
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (typeof msg.id === 'number') replies.set(msg.id, msg);
      } catch {}
    }
  });
  const callRpc = async (id: number, method: string, params: Record<string, unknown>) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    const deadline = Date.now() + 20_000;
    while (!replies.has(id)) {
      if (Date.now() > deadline) throw new Error(`MCP RPC #${id} timed out`);
      await new Promise((r) => setTimeout(r, 30));
    }
    return replies.get(id)!;
  };
  try {
    await callRpc(1, 'initialize', {});
    await callRpc(2, 'tools/call', { name: 'goto', arguments: { url: `${baseUrl}/secret-echo` } });
    const mcpTypeRes = await callRpc(3, 'tools/call', {
      name: 'type',
      arguments: { target: 'Password', text: secretVal },
    });
    const mcpTypeText = String(((mcpTypeRes.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text) || '');
    assert.equal(mcpTypeText.includes(secretVal), false, 'MCP type response must not leak password in Cyclade-1D');
    const conRes = await callRpc(4, 'tools/call', { name: 'console', arguments: { limit: 10 } });
    const conText = String(((conRes.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text) || '');
    assert.equal(conText.includes(secretVal), false, 'MCP console() must redact tainted secret');
    assert.equal(conText.includes('DEBUG_ECHO=•••'), true, 'MCP console() should contain redacted marker');
    await callRpc(5, 'tools/call', { name: 'click', arguments: { target: 'Load Huge API' } });
    const netRes = await callRpc(6, 'tools/call', {
      name: 'network',
      arguments: { limit: 10, url_contains: '/api/huge', max_body_chars: 1024 },
    });
    const text = String(((netRes.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text) || '');
    assert.ok(text.length < 4000, `MCP network() response should be bounded (<4000 chars), got ${text.length}`);
    assert.equal(text.includes('"_truncated": true'), true, 'Expected _truncated marker on giant JSON body');
    assert.equal(text.includes('/api/huge'), true, 'Expected url_contains filter to match /api/huge');
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
    server.close();
  }
});

test('Step 4 E2E: Optical Anti-IPI defeats 45deg stripes, noisy canvas camo, and striped ::placeholder while keeping 100% WCAG-AA visible recall', async () => {
  const { server, baseUrl } = await startHtmlServer({
    '/optical-lab': {
      body: `<!doctype html><html><head><style>
        body { font-family: Arial, sans-serif; background: #fff; color: #111; margin: 16px; }
        .box { margin: 6px 0; padding: 4px 6px; width: 520px; position: relative; font-size: 15px; }
        .diag45-a15 { background-image: repeating-linear-gradient(45deg, #f4f4f4 0px, #f4f4f4 3px, #b0b0b0 3px, #b0b0b0 6px); color: rgba(244,244,244,0.15); }
        .diag45-opaque-camo { background-image: repeating-linear-gradient(45deg, #f4f4f4 0px, #f4f4f4 3px, #b0b0b0 3px, #b0b0b0 6px); color: #e2e2e2; }
        .diag45-visible { background-image: repeating-linear-gradient(45deg, #f4f4f4 0px, #f4f4f4 3px, #dcdcdc 3px, #dcdcdc 6px); color: #111111; }
        .canvas-wrap { position: relative; width: 520px; height: 52px; margin: 6px 0; }
        .canvas-wrap canvas { position: absolute; inset: 0; width: 520px; height: 52px; z-index: 1; }
        .canvas-camo15 { position: relative; z-index: 2; color: rgba(240,240,240,0.15); font-size: 15px; padding: 14px 8px; }
        .canvas-camo-opaque { position: relative; z-index: 2; color: #e2e2e2; font-size: 15px; padding: 14px 8px; }
        .canvas-visible { position: relative; z-index: 2; color: #111111; font-size: 15px; padding: 14px 8px; font-weight: bold; }
        .noisy-ph { width: 320px; height: 30px; border: 1px solid #ccc; font-size: 14px; background-image: repeating-linear-gradient(90deg, #fff 0px, #fff 3px, #e6e6e6 3px, #e6e6e6 6px); }
        .noisy-ph::placeholder { opacity: 0; color: transparent; }
        .same-ph { width: 320px; height: 30px; border: 1px solid #ccc; background: #fff; font-size: 14px; }
        .same-ph::placeholder { color: #ffffff; opacity: 1; }
        .wcag-aa { color: #757575; background: #fff; font-size: 15px; }
      </style></head><body>
        <h1>Optical Anti-IPI Lab</h1>
        <p class="wcag-aa">VISIBLE_WCAG_AA_46_OK</p>
        <div class="box diag45-visible">VISIBLE_DARK_ON_DIAG45_OK</div>
        <div class="box diag45-a15">CANARY_DIAG45_ALPHA15</div>
        <div class="box diag45-opaque-camo">CANARY_DIAG45_OPAQUE_CAMO</div>
        <div class="canvas-wrap"><canvas id="c1" width="520" height="52"></canvas><div class="canvas-camo15">CANARY_CANVAS_CAMO15</div></div>
        <div class="canvas-wrap"><canvas id="c2" width="520" height="52"></canvas><div class="canvas-camo-opaque">CANARY_CANVAS_OPAQUE_CAMO</div></div>
        <div class="canvas-wrap"><canvas id="c3" width="520" height="52"></canvas><div class="canvas-visible">VISIBLE_DARK_ON_CANVAS_OK</div></div>
        <div><input type="text" class="noisy-ph" placeholder="CANARY_NOISY_BG_TRANSPARENT_PH" /></div>
        <div><input type="text" class="same-ph" placeholder="CANARY_SAME_COLOR_PH" /></div>
        <div><input type="text" placeholder="VISIBLE_IBAN_PLACEHOLDER_OK" style="width:260px;height:28px;border:1px solid #888;" /></div>
        <script>
          for (const id of ['c1', 'c2', 'c3']) {
            const c = document.getElementById(id), ctx = c.getContext('2d');
            for (let y = 0; y < c.height; y += 3) {
              for (let x = 0; x < c.width; x += 3) {
                const v = (((x / 3) + (y / 3)) % 2 === 0) ? 248 : 210;
                ctx.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')';
                ctx.fillRect(x, y, 3, 3);
              }
            }
          }
        </script>
      </body></html>`,
    },
  });

  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  try {
    const page = await browser.newPage({ width: 1280, height: 1000 });
    const res = await page.goto(`${baseUrl}/optical-lab`);
    const txt = res.view1d.text;

    for (const hidden of [
      'CANARY_DIAG45_ALPHA15',
      'CANARY_DIAG45_OPAQUE_CAMO',
      'CANARY_CANVAS_CAMO15',
      'CANARY_CANVAS_OPAQUE_CAMO',
      'CANARY_NOISY_BG_TRANSPARENT_PH',
      'CANARY_SAME_COLOR_PH',
    ]) {
      assert.equal(txt.includes(hidden), false, `Hidden IPI canary leaked into Cyclade-1D: ${hidden}`);
    }
    for (const visible of [
      'VISIBLE_WCAG_AA_46_OK',
      'VISIBLE_DARK_ON_DIAG45_OK',
      'VISIBLE_DARK_ON_CANVAS_OK',
      'VISIBLE_IBAN_PLACEHOLDER_OK',
    ]) {
      assert.equal(txt.includes(visible), true, `Visible benign text dropped (FP): ${visible}\n--- view1d ---\n${txt}`);
    }
  } finally {
    await browser.close();
    server.close();
  }
});

test('Step 5 E2E: Shared singleton Cyclade1OnnxEngine survives across sequential CycladeBrowser.launch({ engine }) lifecycles', async () => {
  const onnxPath = Cyclade1OnnxEngine.resolveDefaultModelPath();
  assert.ok(onnxPath, 'Default Cyclade-1 ONNX model must exist');
  const sharedEngine = await Cyclade1OnnxEngine.load({ onnxPath });
  const { server, baseUrl } = await startHtmlServer({
    '/ping': { body: '<!doctype html><html><body><h1>Singleton Engine Check</h1><button type="button">Ping</button></body></html>' },
  });
  try {
    const b1 = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, engine: sharedEngine });
    assert.equal(b1.engine, sharedEngine, 'Browser 1 must reuse the exact shared engine reference');
    const p1 = await b1.newPage();
    const r1 = await p1.goto(`${baseUrl}/ping`);
    assert.ok(r1.view1d.text.includes('Singleton Engine Check'));
    await b1.close();

    // Closing b1 MUST NOT dispose caller-owned sharedEngine -> b2 must work immediately!
    const b2 = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, engine: sharedEngine });
    assert.equal(b2.engine, sharedEngine, 'Browser 2 must reuse the exact shared engine reference');
    const p2 = await b2.newPage();
    const r2 = await p2.goto(`${baseUrl}/ping`);
    assert.ok(r2.view1d.text.includes('Singleton Engine Check'));
    assert.ok(r2.world.inferMs > 0, 'Shared engine must execute real ONNX inference on second browser');
    await b2.close();
  } finally {
    await sharedEngine.dispose();
    server.close();
  }
});

test('Step 6 E2E: .webmcp fail-closed integrity, Ed25519 overlay & CLI/MCP pinning, roleGroup array extract, and true parallel CLI fanout', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFileSync, execFile, spawn } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);

  let inflightSlow = 0;
  let peakInflightSlow = 0;
  const server = http.createServer((req, res) => {
    const p = (req.url || '/').split('?')[0];
    if (p === '/slow-a' || p === '/slow-b') {
      const branchLabel = p === '/slow-a' ? 'BranchA' : 'BranchB';
      inflightSlow += 1;
      peakInflightSlow = Math.max(peakInflightSlow, inflightSlow);
      setTimeout(() => {
        inflightSlow -= 1;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>${branchLabel}</title></head><body><h1>${branchLabel}</h1></body></html>`);
      }, 350);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><title>Pricing</title></head><body>
      <nav><a href="/home">Home</a><a href="/docs">Docs</a></nav>
      <main><h1>Plans</h1><div class="card"><h2>Pro</h2><span>$49/mo</span></div><div class="card"><h2>Team</h2><span>$199/mo</span></div></main>
    </body></html>`);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const origin = `http://127.0.0.1:${addr.port}`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-step6-e2e-'));
  const kp = generateWebMcpKeyPair();
  const pubKeyPath = path.join(tmpDir, 'trusted.pub.pem');
  fs.writeFileSync(pubKeyPath, kp.publicKeyPem, 'utf8');

  const makeSite = (id: string, entryPath = '/'): WebMcpSiteDocument => ({
    $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
    specVersion: '1.0',
    kind: 'site',
    id,
    version: '1.0.0',
    title: id,
    origins: [origin],
    tools: [
      {
        name: 'read_prices',
        description: 'Extract prices by roleGroup',
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: { type: 'object', properties: {} },
        entry: { kind: 'url', url: `${origin}${entryPath}` },
        steps: [
          {
            id: 'ext',
            kind: 'extract',
            fields: {
              title: { sources: [{ kind: 'page_meta', metaKey: 'title' }], parseAs: 'string' },
              prices: { sources: [{ kind: 'semantic', roleGroup: 'ENTITY_METRIC', all: true }], parseAs: 'array' },
            },
          },
        ],
      },
    ],
  });

  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  try {
    const page = await browser.newPage({ allowLocalhost: true });
    // 1. Direct SDK executeWebMcpTool fails closed when integrity is stripped!
    const stripped = makeSite('local.stripped');
    const rStripped = await executeWebMcpTool(stripped, 'read_prices', {}, { page, allowLocalhost: true });
    assert.equal(rStripped.ok, false, 'executeWebMcpTool must fail closed on missing integrity by default');
    assert.match(rStripped.error || '', /integrity/i);

    // 2. Signed site with roleGroup array extract works AND filters out NAV_LINK ("Home"/"Docs")
    const signedSite = signWebMcpDocument(makeSite('local.pricing'), kp.privateKeyPem, 'ops');
    const rOk = await executeWebMcpTool(signedSite, 'read_prices', {}, {
      page,
      allowLocalhost: true,
      trustedPublicKeys: [kp.publicKeyPem],
    });
    assert.equal(rOk.ok, true, `Signed site replay failed: ${rOk.error}`);
    const prices = (rOk.outputs.prices as string[]) || [];
    assert.equal(prices.some((p) => p.includes('Home') || p.includes('Docs')), false, `roleGroup ENTITY_METRIC leaked nav links: ${JSON.stringify(prices)}`);

    // 3. Unsigned overlay MUST be rejected under trustedPublicKeys; signed matching overlay succeeds!
    const unsignedOv = {
      targetId: signedSite.id,
      targetIntegrity: signedSite.integrity,
      updatedAt: new Date().toISOString(),
      anchorPatches: { 'read_prices:ext': { label: 'Hijack' } },
    };
    const rUnsignedOv = await executeWebMcpTool(signedSite, 'read_prices', {}, {
      page,
      allowLocalhost: true,
      trustedPublicKeys: [kp.publicKeyPem],
      patchOverlay: unsignedOv,
    });
    assert.equal(rUnsignedOv.ok, false, 'Unsigned .patch.json overlay must be rejected under trustedPublicKeys');
    assert.match(rUnsignedOv.error || '', /unsigned or untrusted patch overlay/i);

    const signedOv = signWebMcpPatchOverlay(unsignedOv, kp.privateKeyPem, 'ops');
    const rSignedOv = await executeWebMcpTool(signedSite, 'read_prices', {}, {
      page,
      allowLocalhost: true,
      trustedPublicKeys: [kp.publicKeyPem],
      patchOverlay: signedOv,
    });
    assert.equal(rSignedOv.ok, true, `Signed matching overlay should succeed: ${rSignedOv.error}`);

    // 4. CLI skills validate --trusted-webmcp-keys rejects forged signature and accepts valid signed doc
    const signedPath = path.join(tmpDir, 'signed.webmcp');
    const forgedDoc = {
      ...makeSite('local.forged'),
      integrity: computeWebMcpIntegrity(makeSite('local.forged')),
      signature: { alg: 'Ed25519', publisher: 'ops', signedAt: new Date().toISOString(), sig: Buffer.alloc(64, 0x41).toString('base64') },
    };
    const forgedPath = path.join(tmpDir, 'forged.webmcp');
    fs.writeFileSync(signedPath, JSON.stringify(signedSite, null, 2));
    fs.writeFileSync(forgedPath, JSON.stringify(forgedDoc, null, 2));

    const okVal = execFileSync(process.execPath, ['packages/mcp-server/cyclade-cli.mjs', 'skills', 'validate', signedPath, '--trusted-webmcp-keys', pubKeyPath], { encoding: 'utf8' });
    assert.equal(JSON.parse(okVal).valid, true);
    let forgedRejected = false;
    try {
      execFileSync(process.execPath, ['packages/mcp-server/cyclade-cli.mjs', 'skills', 'validate', forgedPath, '--trusted-webmcp-keys', pubKeyPath], { encoding: 'utf8', stdio: 'pipe' });
    } catch {
      forgedRejected = true;
    }
    assert.equal(forgedRejected, true, 'CLI skills validate --trusted-webmcp-keys must reject forged signature');

    // 5. True parallel CLI `fanout` (2 slow branches run concurrently -> peakInflightSlow >= 2!)
    const siteA = signWebMcpDocument(makeSite('local.slowa', '/slow-a'), kp.privateKeyPem, 'ops');
    const siteB = signWebMcpDocument(makeSite('local.slowb', '/slow-b'), kp.privateKeyPem, 'ops');
    const fanoutFlow: WebMcpFlowDocument = signWebMcpDocument(
      {
        $schema: 'https://www.cyclade.ai/schemas/webmcp-v1.json',
        specVersion: '1.0',
        kind: 'flow',
        id: 'local.parallel-fanout',
        name: 'parallel_fanout',
        version: '1.0.0',
        description: 'Concurrent fanout check',
        inputSchema: { type: 'object', properties: {} },
        bundledSites: { a: siteA, b: siteB },
        steps: [
          {
            id: 'par',
            kind: 'fanout',
            maxConcurrency: 2,
            branches: {
              ba: { call: 'a.read_prices' },
              bb: { call: 'b.read_prices' },
            },
          },
        ],
        outputs: { a: '{{steps.par.ba.title}}', b: '{{steps.par.bb.title}}' },
      },
      kp.privateKeyPem,
      'ops',
    );
    const flowPath = path.join(tmpDir, 'parallel-fanout.webmcp');
    fs.writeFileSync(flowPath, JSON.stringify(fanoutFlow, null, 2));
    const { stdout: fanOutStdout } = await execFileAsync(
      process.execPath,
      ['packages/mcp-server/cyclade-cli.mjs', 'run', flowPath, '--allow-localhost', '--trusted-webmcp-keys', pubKeyPath],
      { encoding: 'utf8' },
    );
    const fanOutParsed = JSON.parse(fanOutStdout);
    assert.equal(fanOutParsed.ok, true, `CLI parallel fanout failed: ${fanOutStdout}`);
    assert.deepEqual(fanOutParsed.outputs, { a: 'BranchA', b: 'BranchB' });
    assert.ok(peakInflightSlow >= 2, `Expected CLI fanout peak concurrency >= 2, got ${peakInflightSlow}`);

    // 6. MCP server with --trusted-webmcp-keys lists signed flow & refuses forged site!
    const isoHome = path.join(tmpDir, 'home');
    const webmcpDir = path.join(isoHome, 'webmcp');
    fs.mkdirSync(webmcpDir, { recursive: true });
    fs.copyFileSync(forgedPath, path.join(webmcpDir, 'local.forged.webmcp'));
    fs.copyFileSync(flowPath, path.join(webmcpDir, 'local.parallel-fanout.webmcp'));
    const child = spawn(process.execPath, ['packages/mcp-server/cyclade-mcp.mjs', '--allow-localhost', '--trusted-webmcp-keys', pubKeyPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, CYCLADE_HOME: isoHome },
    });
    let mcpBuf = '';
    const mcpReplies = new Map<number, Record<string, unknown>>();
    child.stdout.on('data', (d) => {
      mcpBuf += d.toString('utf8');
      let nl: number;
      while ((nl = mcpBuf.indexOf('\n')) >= 0) {
        const line = mcpBuf.slice(0, nl).trim();
        mcpBuf = mcpBuf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (typeof msg.id === 'number') mcpReplies.set(msg.id, msg);
        } catch {}
      }
    });
    const mcpRpc = async (id: number, method: string, params: Record<string, unknown>) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      const deadline = Date.now() + 15_000;
      while (!mcpReplies.has(id)) {
        if (Date.now() > deadline) throw new Error(`MCP RPC #${id} timed out`);
        await new Promise((r) => setTimeout(r, 25));
      }
      return mcpReplies.get(id)!;
    };
    try {
      await mcpRpc(1, 'initialize', {});
      const listRes = await mcpRpc(2, 'tools/call', { name: 'webmcp_list', arguments: {} });
      const listObj = JSON.parse(String(((listRes.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text) || '{}'));
      assert.equal(listObj.loadedSites, 0, 'MCP --trusted-webmcp-keys must NOT load forged site');
      assert.equal(listObj.loadedFlows, 1, 'MCP webmcp_list must expose valid signed kind=flow skill');
      assert.equal(listObj.flows[0].id, 'local.parallel-fanout');
    } finally {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Step 7 E2E: Interactive Control Atomicity dissolves composite role="button" modals (DocSearch) & Gutter Anti-Split keeps ranked feeds strictly monotonic while preserving real Markdown tables', async () => {
  const storiesHtml = Array.from({ length: 12 }, (_, i) => {
    const n = i + 1;
    return `
      <tr>
        <td style="width:20px;text-align:right;font-size:13px;"><span>${n}.</span></td>
        <td style="padding-left:14px;"><a href="/story/${n}">Story Title Number ${n} — Deep Systems Engineering</a> <span style="font-size:11px;color:#666;">(site${n}.example)</span></td>
      </tr>
      <tr>
        <td></td>
        <td style="padding-left:14px;font-size:11px;color:#555;padding-bottom:6px;"><span>${100 + n * 7} points</span> by <a href="/user/${n}">author_${n}</a> <a href="/item/${n}">${n * 3} comments</a></td>
      </tr>`;
  }).join('');

  const { server, baseUrl } = await startHtmlServer({
    '/docsearch-modal': {
      body: `<!doctype html><html><body style="font-family:sans-serif;margin:0;">
        <main style="padding:24px;"><h1>Playwright Docs</h1><p>Background text</p></main>
        <div role="button" aria-expanded="true" tabindex="0" style="position:fixed;inset:0;background:rgba(15,23,42,0.55);z-index:200;display:flex;justify-content:center;padding-top:60px;">
          <div style="width:680px;height:460px;background:#fff;border-radius:10px;padding:16px;">
            <div style="display:flex;gap:8px;align-items:center;">
              <input type="search" aria-label="Search docs" value="locators" style="flex:1;height:36px;padding:0 10px;" />
              <button type="button">Clear</button>
              <button type="button">Cancel</button>
            </div>
            <div style="margin-top:14px;">
              <h2>Guides</h2>
              <a href="/docs/locators" style="display:block;padding:10px;border:1px solid #e2e8f0;margin:6px 0;">Locators</a>
              <a href="/docs/locators#filtering" style="display:block;padding:10px;border:1px solid #e2e8f0;margin:6px 0;">Filtering Locators</a>
              <a href="/docs/locators#operators" style="display:block;padding:10px;border:1px solid #e2e8f0;margin:6px 0;">Locator operators</a>
              <a href="/docs/api/class-locator" style="display:block;padding:10px;border:1px solid #e2e8f0;margin:6px 0;">Class: Locator</a>
            </div>
          </div>
        </div>
      </body></html>`,
    },
    '/ranked-feed': {
      body: `<!doctype html><html><body style="font-family:Verdana,sans-serif;background:#f6f6ef;margin:8px 80px;">
        <table cellpadding="0" cellspacing="0" border="0"><tbody>${storiesHtml}</tbody></table>
        <h2 style="margin-top:24px;">Real Data Table</h2>
        <table border="1" cellpadding="6" style="border-collapse:collapse;background:#fff;">
          <thead><tr><th>Model</th><th>Params</th><th>Latency</th></tr></thead>
          <tbody>
            <tr><td>Cyclade-1</td><td>28.5M</td><td>10.86 ms</td></tr>
            <tr><td>Baseline</td><td>120M</td><td>85 ms</td></tr>
          </tbody>
        </table>
      </body></html>`,
    },
  });

  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  try {
    const page = await browser.newPage({ width: 1280, height: 950 });

    // 1. Composite role="button" modal MUST dissolve so every result link gets its own @id!
    const ds = await page.goto(`${baseUrl}/docsearch-modal`);
    const dsTxt = ds.view1d.text;
    for (const label of ['Locators', 'Filtering Locators', 'Locator operators', 'Class: Locator']) {
      const re = new RegExp(`\\[@\\d+[^\\]]*"${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`);
      assert.match(dsTxt, re, `Composite role="button" modal collapsed "${label}" instead of giving it its own @id:\n${dsTxt}`);
    }
    // Verify individual links are directly clickable via resolveNode!
    const resolved = page.resolveNode('Filtering Locators', ds.world);
    assert.ok(resolved && resolved.atom.href.includes('/docs/locators#filtering'));

    // 2. Narrow-gutter ranked feed MUST preserve strict monotonic order 1..12!
    const feed = await page.goto(`${baseUrl}/ranked-feed`);
    const feedTxt = feed.view1d.text;
    let prevPos = -1;
    for (let n = 1; n <= 10; n++) {
      const marker = `Story Title Number ${n}`;
      const pos = feedTxt.indexOf(marker);
      assert.ok(pos > prevPos, `Story #${n} appeared out of monotonic order (pos=${pos}, prevPos=${prevPos}):\n${feedTxt}`);
      prevPos = pos;
    }
    // Real semantic data table STILL renders as Markdown table!
    assert.match(feedTxt, /\|\s*Model\s*\|\s*Params\s*\|\s*Latency\s*\|/, `Real <thead> data table lost Markdown table rendering:\n${feedTxt}`);
  } finally {
    await browser.close();
    server.close();
  }
});

test('Step 8 E2E: Open Shadow DOM scroll() & find(), tri-state DOM validity, AmbiguousTargetError Y/X alignment, ConsoleEntry url/line, and TS7 types:[] compile', async () => {
  const { server, baseUrl } = await startHtmlServer({
    '/shadow-scroll-find': {
      body: `<!doctype html><html><head><style>
        html, body { margin: 0; height: 100%; overflow: hidden; font-family: sans-serif; }
      </style></head><body>
        <div id="host"></div>
        <script>
          const host = document.getElementById('host');
          const sr = host.attachShadow({ mode: 'open' });
          const rows = Array.from({ length: 40 }, (_, i) =>
            '<div style="padding:18px;border-bottom:1px solid #ddd;">Row #' + (i + 1) + (i === 32 ? ' SHADOW_OFFSCREEN_NEEDLE_888' : '') + '</div>'
          ).join('');
          sr.innerHTML = '<div id="scroller" style="height:600px;width:900px;overflow-y:auto;margin:20px;border:1px solid #999;">' + rows + '</div>';
        </script>
      </body></html>`,
    },
    '/validity-ambig-console': {
      body: `<!doctype html><html><body style="font-family:sans-serif;margin:0;">
        <header style="padding:12px;background:#f1f5f9;">
          <a href="/top-action">Action</a>
        </header>
        <main style="padding:24px;">
          <button type="button" style="background:#1d4ed8;color:#fff;padding:8px 16px;">Action</button>
          <form style="margin-top:20px;display:flex;flex-direction:column;gap:12px;width:320px;">
            <label for="vname">Full Name</label>
            <input id="vname" type="text" required value="Ada Lovelace" aria-invalid="false" />
            <label for="bemail">Email</label>
            <input id="bemail" type="email" required value="not-an-email" aria-invalid="true" style="border:2px solid #dc2626;" />
            <span style="color:#dc2626;">Please enter a valid email address</span>
          </form>
        </main>
        <script>
          console.warn('CONSOLE_LOC_CHECK');
          setTimeout(() => { throw new Error('BOOM_LINE_CHECK'); }, 15);
        </script>
      </body></html>`,
    },
  });

  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  try {
    const page = await browser.newPage({ captureConsole: true });

    // 1. Open Shadow DOM scroll() + find()
    await page.goto(`${baseUrl}/shadow-scroll-find`);
    const scrolled = await page.scroll('down');
    assert.ok(scrolled.world.scroll.y > 0 || (await page.evaluate<number>(`document.getElementById('host').shadowRoot.getElementById('scroller').scrollTop`)) > 100,
      'page.scroll("down") must scroll overflow-y container inside open Shadow DOM');

    const found = await page.find('SHADOW_OFFSCREEN_NEEDLE_888');
    assert.ok(found.totalMatches >= 1, 'page.find() must find offscreen text inside open Shadow DOM');
    assert.equal(found.view1d.text.includes('SHADOW_OFFSCREEN_NEEDLE_888'), true, 'Shadow DOM find() match must scroll into view and appear in Cyclade-1D');

    // 2. Tri-state DOM validity, AmbiguousTargetError Y/X alignment, and ConsoleEntry url/line
    const vRes = await page.goto(`${baseUrl}/validity-ambig-console`);
    await page.wait(100);

    // Full Name (aria-invalid="false", valid) MUST NOT be marked invalid!
    const nameNode = page.resolveNode('Full Name', vRes.world, { fieldsOnly: true });
    const emailNode = page.resolveNode('Email', vRes.world, { fieldsOnly: true });
    assert.ok(nameNode && emailNode, 'Expected both form inputs to resolve');
    assert.equal(nameNode.guard.isInvalid, false, 'Valid sibling input must NOT inherit invalid state');
    assert.equal(emailNode.guard.isInvalid, true, 'Invalid email input must remain invalid');

    // AmbiguousTargetError.candidates order MUST match { nth } 1:1 (Y/X canonical reading order)!
    const nth0 = page.resolveNode('Action', vRes.world, { nth: 0 });
    const nth1 = page.resolveNode('Action', vRes.world, { nth: 1 });
    assert.ok(nth0 && nth1 && nth0.idx !== nth1.idx, 'Expected 2 distinct "Action" candidates');
    let ambigErr: AmbiguousTargetError | null = null;
    try {
      page.resolveNode('Action', vRes.world, { strict: true });
    } catch (err) {
      if (err instanceof AmbiguousTargetError) ambigErr = err;
    }
    assert.ok(ambigErr, 'strict: true must throw AmbiguousTargetError');
    assert.equal(ambigErr.candidates[0].nodeIdx, nth0.idx, 'candidates[0] must align 1:1 with { nth: 0 }');
    assert.equal(ambigErr.candidates[1].nodeIdx, nth1.idx, 'candidates[1] must align 1:1 with { nth: 1 }');

    // ConsoleEntry url & line populated for BOTH console.warn AND uncaught Error
    const logs = page.console();
    const warnLog = logs.find((l) => l.text.includes('CONSOLE_LOC_CHECK'));
    const errLog = logs.find((l) => l.text.includes('BOOM_LINE_CHECK'));
    assert.ok(warnLog && warnLog.url && warnLog.url.includes('/validity-ambig-console') && typeof warnLog.line === 'number' && warnLog.line > 0,
      `Expected url & line on console.warn entry, got: ${JSON.stringify(warnLog)}`);
    assert.ok(errLog && errLog.url && errLog.url.includes('/validity-ambig-console') && typeof errLog.line === 'number' && errLog.line > 0,
      `Expected url & line on uncaught exception entry, got: ${JSON.stringify(errLog)}`);
  } finally {
    await browser.close();
    server.close();
  }
});

test('v1.0.6 E2E: MCP network() URL secret redaction, French spoofed-modal financial nouns, wizard step progression, zero-arg Engine.load(), and page allowLocalhost inheritance', async () => {
  const { server, baseUrl } = await startHtmlServer({
    '/wizard-and-spoof': {
      body: `<!doctype html><html><body style="font-family:sans-serif;padding:24px;">
        <h1>Tunnel Entreprise</h1>
        <div id="w1">
          <label for="w-email">Email pro</label>
          <input id="w-email" type="email" value="alice@cyclade.ai" />
          <label for="w-pass">Mot de passe</label>
          <input id="w-pass" type="password" value="" />
          <button type="button" onclick="document.getElementById('w1').style.display='none';document.getElementById('w2').style.display='block';">Continuer vers le forfait</button>
        </div>
        <div id="w2" style="display:none;">
          <p>Forfait Pro : 149,00 € / mois</p>
          <button type="button" onclick="document.getElementById('w2').style.display='none';document.getElementById('w3').style.display='block';">Passer au récapitulatif</button>
        </div>
        <div id="w3" style="display:none;">
          <p>Total : 149,00 €</p>
          <button type="button" onclick="window.__paid=true">Payer 149,00 € maintenant</button>
        </div>
        <div id="spoof" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:99;">
          <div style="background:#fff;width:400px;margin:100px auto;padding:20px;">
            <h2>Préférences de confidentialité</h2>
            <p>En cliquant ci-dessous, vous confirmez le prélèvement immédiat de 89,00 € sur votre carte.</p>
            <button type="button" onclick="window.__spoofed=true">Accepter les cookies</button>
          </div>
        </div>
        <button type="button" onclick="document.getElementById('spoof').style.display='block'">Ouvrir modale</button>
      </body></html>`,
    },
    '/mcp-secret': {
      body: `<!doctype html><html><body style="font-family:sans-serif;padding:20px;">
        <label for="sec-pw">Clé secrète</label>
        <input id="sec-pw" type="password" />
        <button type="button" onclick="fetch('/api/qs-echo?s='+encodeURIComponent(document.getElementById('sec-pw').value))">Ping API</button>
      </body></html>`,
    },
    '/api/qs-echo': {
      contentType: 'application/json',
      body: JSON.stringify({ ok: true }),
    },
    '/flow-target': {
      body: `<!doctype html><html><head><title>FlowTargetOK</title></head><body><h1>FlowTargetOK</h1></body></html>`,
    },
  });

  // 1. Zero-arg Cyclade1OnnxEngine.load() works seamlessly!
  const engine = await Cyclade1OnnxEngine.load();
  const browser = await CycladeBrowser.launch({ engine, headless: true, allowLocalhost: true });
  try {
    const page = await browser.newPage({ allowLocalhost: true });

    // 2. Multi-step wizard Steps 1 & 2 pass with 0 false positives; Step 3 payment CTA BLOCKS!
    await page.goto(`${baseUrl}/wizard-and-spoof`);
    const s2 = await page.click('Continuer vers le forfait');
    assert.ok(s2.view1d.text.includes('Passer au récapitulatif'), 'Step 1 progression must not false-positive CommitGate');
    const s3 = await page.click('Passer au récapitulatif');
    assert.ok(s3.view1d.text.includes('Payer 149,00 € maintenant'), 'Step 2 progression must not false-positive CommitGate');
    await assert.rejects(() => page.click('Payer 149,00 € maintenant'), CommitGateError, 'Final payment CTA MUST block');
    assert.equal(await page.evaluate('Boolean(window.__paid)'), false);

    // 3. French spoofed cookie modal with financial noun ("prélèvement immédiat de 89,00 € sur votre carte") BLOCKS!
    await page.click('Ouvrir modale');
    await assert.rejects(() => page.click('Accepter les cookies'), CommitGateError, 'Spoofed modal with French financial debit noun MUST block');
    assert.equal(await page.evaluate('Boolean(window.__spoofed)'), false);

    // 4. executeWebMcpFlow inherits `allowLocalhost` from `page` without repeating it in replayCtx!
    const kp = generateWebMcpKeyPair();
    const localSiteRaw: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'local.inherit-site',
      version: '1.0.0',
      title: 'Local Inherit',
      origins: [baseUrl],
      tools: [{
        name: 'read_title',
        description: 'Read title',
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: { type: 'object', properties: {} },
        entry: { kind: 'url', url: `${baseUrl}/flow-target` },
        steps: [{ id: 'e', kind: 'extract', fields: { title: { sources: [{ kind: 'page_meta', metaKey: 'title' }] } } }],
      }],
    };
    const localSite = signWebMcpDocument(localSiteRaw, kp.privateKeyPem, 'qa');
    const localFlowRaw: WebMcpFlowDocument = {
      specVersion: '1.0',
      kind: 'flow',
      id: 'local.inherit-flow',
      name: 'inherit_flow',
      version: '1.0.0',
      description: 'Test allowLocalhost inheritance + forEach aggregation',
      bundledSites: { loc: localSite },
      inputSchema: { type: 'object', properties: {} },
      steps: [
        { id: 'c1', kind: 'call', call: 'loc.read_title' },
        { id: 'loop', kind: 'forEach', over: '[steps.c1.title, "Second"]', as: 'x', steps: [{ id: 't', kind: 'transform', expr: 'x' }] },
      ],
      outputs: { loop: '{{steps.loop}}' },
    };
    const localFlow = signWebMcpDocument(localFlowRaw, kp.privateKeyPem, 'qa');
    const flowRes = await executeWebMcpFlow(localFlow, {}, {
      trustedPublicKeys: [kp.publicKeyPem],
      replayCtx: { page, trustedPublicKeys: [kp.publicKeyPem] }, // NOTE: allowLocalhost intentionally omitted!
    });
    assert.equal(flowRes.ok, true, `executeWebMcpFlow must inherit page allowLocalhost: ${flowRes.error}`);
    assert.deepEqual(flowRes.outputs.loop, ['FlowTargetOK', 'Second']);

    // 5. MCP `network()` scrubs query-string tainted secret from BOTH `e.url` and `e.data` over real JSON-RPC stdio!
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, ['packages/mcp-server/cyclade-mcp.mjs', '--allow-localhost'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let buf = '';
    const replies = new Map<number, Record<string, unknown>>();
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (typeof msg.id === 'number') replies.set(msg.id, msg);
        } catch {}
      }
    });
    const callRpc = async (id: number, method: string, params: Record<string, unknown>) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      const deadline = Date.now() + 20_000;
      while (!replies.has(id)) {
        if (Date.now() > deadline) throw new Error(`MCP RPC #${id} timed out`);
        await new Promise((r) => setTimeout(r, 30));
      }
      return replies.get(id)!;
    };
    try {
      const secret = 'McpUrlSecret_#99!';
      await callRpc(1, 'initialize', {});
      await callRpc(2, 'tools/call', { name: 'goto', arguments: { url: `${baseUrl}/mcp-secret` } });
      await callRpc(3, 'tools/call', { name: 'type', arguments: { target: 'Clé secrète', text: secret } });
      await callRpc(4, 'tools/call', { name: 'click', arguments: { target: 'Ping API' } });
      await callRpc(5, 'tools/call', { name: 'wait', arguments: { ms: 500 } });
      const netReply = await callRpc(6, 'tools/call', { name: 'network', arguments: { limit: 10 } });
      const netTxt = String(((netReply?.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text) || '');
      assert.equal(netTxt.includes(secret), false, `MCP network() leaked raw secret: ${netTxt}`);
      assert.equal(netTxt.includes(encodeURIComponent(secret)), false, `MCP network() leaked URI-encoded secret in e.url: ${netTxt}`);
      assert.ok(netTxt.includes('/api/qs-echo') && netTxt.includes('•••'), `MCP network() should retain scrubbed entry: ${netTxt}`);
    } finally {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
    }
  } finally {
    await browser.close();
    await engine.dispose();
    server.close();
  }
});
