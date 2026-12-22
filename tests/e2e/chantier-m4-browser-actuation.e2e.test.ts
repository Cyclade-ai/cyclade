import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CycladeBrowser } from '@cyclade/engine';
import { waitForOverlayAnimations, waitForOverlayContentMount } from '@cyclade/engine/hands';

function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

describe('Chantier M4 — Actuation, Mutex, Isolated-World Cache, Overlays & OOPIF (E2E)', () => {
  let browser: CycladeBrowser;
  let mainSrv: { server: http.Server; port: number };
  let oopifSrv: { server: http.Server; port: number };
  let soPostHits = 0;
  let oopifNestedPostHits = 0;

  before(async () => {
    mainSrv = await startServer((req, res) => {
      const url = req.url || '/';
      if (url === '/so-post' && req.method === 'POST') {
        soPostHits++;
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body>POSTED</body></html>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (url === '/calc') {
        res.end(`<!doctype html><html><body>
          <main>
            <h1>Calculator</h1>
            <div id="display" style="font-size:24px;padding:8px;border:1px solid #333;width:240px">0</div>
            <div style="display:flex;gap:8px;margin-top:12px">
              <button type="button" onclick="tap('7')">7</button>
              <button type="button" onclick="tap('+')">+</button>
              <button type="button" onclick="tap('5')">5</button>
              <button type="button" onclick="evalCalc()">=</button>
            </div>
            <script>
              let expr = '';
              window.taps = [];
              function tap(ch) { expr += ch; window.taps.push(ch); document.getElementById('display').textContent = expr; }
              function evalCalc() {
                window.taps.push('=');
                const parts = expr.split('+').map(Number);
                const sum = parts.reduce((a, b) => a + b, 0);
                expr = String(sum);
                document.getElementById('display').textContent = expr;
              }
            </script>
          </main>
        </body></html>`);
        return;
      }
      if (url === '/iframe-host') {
        res.end(`<!doctype html><html><body>
          <h1>Iframe Host</h1>
          <iframe id="child" src="/iframe-child" style="width:400px;height:180px;border:1px solid #888"></iframe>
        </body></html>`);
        return;
      }
      if (url === '/iframe-child') {
        res.end(`<!doctype html><html><body>
          <button id="btn" type="button" onclick="window.__hits=(window.__hits||0)+1;document.getElementById('out').textContent='hits='+window.__hits">Ping Child</button>
          <span id="out">hits=0</span>
        </body></html>`);
        return;
      }
      if (url === '/async-menu') {
        res.end(`<!doctype html><html><body style="margin:0;padding:16px">
          <header style="display:flex;gap:16px;padding:12px;border-bottom:1px solid #ddd">
            <button id="menuBtn" type="button" aria-expanded="false" onclick="openMenu()">Menu</button>
            <input type="search" placeholder="Filter items" aria-label="Filter items" />
          </header>
          <main style="padding:20px"><h1>Museum Home</h1><p>Welcome to the gallery.</p></main>
          <script>
            function openMenu() {
              const btn = document.getElementById('menuBtn');
              btn.setAttribute('aria-expanded', 'true');
              setTimeout(() => {
                if (document.getElementById('menuPortal')) return;
                const d = document.createElement('div');
                d.id = 'menuPortal';
                d.setAttribute('role', 'menu');
                d.style.cssText = 'position:fixed;top:60px;left:16px;background:#fff;border:2px solid #222;padding:12px;z-index:1000';
                d.innerHTML = '<a role="menuitem" href="#exhibitions">Current Exhibitions</a><br><a role="menuitem" href="#tickets">Buy Tickets</a>';
                document.body.appendChild(d);
              }, 160);
            }
          </script>
        </body></html>`);
        return;
      }
      if (url === '/shadow-overlay') {
        res.end(`<!doctype html><html><body>
          <div id="host"></div>
          <script>
            const host = document.getElementById('host');
            const sr = host.attachShadow({ mode: 'open' });
            sr.innerHTML = '<style>@keyframes slideIn { from { transform: translateY(40px); opacity: 0.2; } to { transform: translateY(0); opacity: 1; } } dialog { animation: slideIn 220ms ease-out forwards; }</style>' +
              '<button id="openBtn" type="button">Open Shadow Dialog</button>';
            sr.getElementById('openBtn').addEventListener('click', () => {
              setTimeout(() => {
                const dlg = document.createElement('dialog');
                dlg.setAttribute('open', '');
                dlg.innerHTML = '<h2>Shadow Modal</h2><button type="button">Shadow Action</button>';
                sr.appendChild(dlg);
              }, 90);
            });
          </script>
        </body></html>`);
        return;
      }
      if (url === '/oopif-host') {
        res.end(`<!doctype html><html><body>
          <h1>OOPIF Host</h1>
          <iframe id="oop" src="http://localhost:${oopifSrv.port}/oopif-child" style="width:420px;height:200px;border:1px solid #333"></iframe>
        </body></html>`);
        return;
      }
      if (url === '/so-iframe-post-host') {
        res.end(`<!doctype html><html><body>
          <h1>Same-Origin Iframe Host</h1>
          <iframe id="so" src="/so-iframe-post-child" style="width:400px;height:180px;border:1px solid #666"></iframe>
        </body></html>`);
        return;
      }
      if (url === '/so-iframe-post-child') {
        res.end(`<!doctype html><html><body>
          <form method="POST" action="/so-post">
            <input id="soQ" name="q" type="text" aria-label="Search query" value="hello" />
            <button type="submit">Go</button>
          </form>
        </body></html>`);
        return;
      }
      if (url === '/oopif-nested-post-host') {
        res.end(`<!doctype html><html><body>
          <h1>Nested OOPIF Host</h1>
          <iframe id="oopNested" src="http://localhost:${oopifSrv.port}/oopif-nested-outer" style="width:460px;height:220px;border:1px solid #333"></iframe>
        </body></html>`);
        return;
      }
      if (url === '/clobber-post-main') {
        res.end(`<!doctype html><html><body>
          <form method="POST" action="/so-post">
            <input type="hidden" name="getAttribute" value="evil" />
            <input type="hidden" name="tagName" value="evil" />
            <input type="hidden" name="parentElement" value="evil" />
            <input type="hidden" name="ownerDocument" value="evil" />
            <input id="cq" name="q" type="text" aria-label="Clobber Query" value="items" />
            <button type="submit">Go</button>
          </form>
        </body></html>`);
        return;
      }
      if (url === '/clobber-post-iframe-host') {
        res.end(`<!doctype html><html><body>
          <h1>Clobber Iframe Host</h1>
          <iframe id="clob" src="/clobber-post-main" style="width:420px;height:180px;border:1px solid #666"></iframe>
        </body></html>`);
        return;
      }
      if (url === '/aria-menu-menubar') {
        res.end(`<!doctype html><html><body style="margin:0;padding:16px">
          <nav role="menubar" style="display:flex;gap:12px;padding:8px;border-bottom:1px solid #ccc">
            <a role="menuitem" href="#home">Home</a>
            <button id="moreBtn" type="button" aria-expanded="false" onclick="openAriaMenu()">More</button>
          </nav>
          <main style="padding:16px"><h1>Workspace</h1></main>
          <script>
            function openAriaMenu() {
              document.getElementById('moreBtn').setAttribute('aria-expanded', 'true');
              setTimeout(() => {
                if (document.getElementById('ariaMenu')) return;
                const m = document.createElement('div');
                m.id = 'ariaMenu';
                m.setAttribute('role', 'menu');
                m.style.cssText = 'position:fixed;top:56px;left:24px;background:#fff;border:1px solid #111;padding:10px;z-index:999';
                m.innerHTML = '<div role="menuitem" tabindex="0">Archive Project</div>';
                document.body.appendChild(m);
              }, 220);
            }
          </script>
        </body></html>`);
        return;
      }
      res.end('<html><body><p>ok</p></body></html>');
    });

    oopifSrv = await startServer((req, res) => {
      const url = req.url || '/';
      if (url === '/nested-post' && req.method === 'POST') {
        oopifNestedPostHits++;
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body>NESTED POSTED</body></html>');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (url === '/oopif-nested-outer') {
        res.end(`<!doctype html><html><body>
          <h2>OOPIF Outer</h2>
          <iframe id="innerSo" src="/oopif-nested-inner" style="width:380px;height:140px;border:1px solid #999"></iframe>
        </body></html>`);
        return;
      }
      if (url === '/oopif-nested-inner') {
        res.end(`<!doctype html><html><body>
          <form method="POST" action="/nested-post">
            <input id="innerIn" name="q" type="text" aria-label="Inner Query" value="secret" />
            <button type="submit">Send</button>
          </form>
        </body></html>`);
        return;
      }
      res.end(`<!doctype html><html><body>
        <input id="oopInput" type="text" aria-label="Remote Field" placeholder="Remote Field" />
        <div id="log">keys:</div>
        <script>
          window.oopKeys = [];
          document.getElementById('oopInput').addEventListener('keydown', (e) => {
            window.oopKeys.push(e.key);
            document.getElementById('log').textContent = 'keys:' + window.oopKeys.join(',');
          });
        </script>
      </body></html>`);
    });

    browser = await CycladeBrowser.launch({
      allowLocalhost: true,
      allowedLoopbackOrigins: [`http://localhost:${oopifSrv.port}`],
      headless: true,
    });
  });

  after(async () => {
    await browser?.close();
    await new Promise<void>((r) => mainSrv.server.close(() => r()));
    await new Promise<void>((r) => oopifSrv.server.close(() => r()));
  });

  it('1. Per-page ActionMutex serializes concurrent clicks in FIFO order + caches cyclade-submit isolated world', async () => {
    const page = await browser.newPage({ allowLocalhost: true });
    try {
      await page.goto(`http://127.0.0.1:${mainSrv.port}/calc`);

      // Instrument CDP calls to count `Page.createIsolatedWorld` across 4 consecutive clicks
      let createWorldCalls = 0;
      const origSend = page.cdp.send.bind(page.cdp);
      page.cdp.send = (async (method: string, params?: Record<string, unknown>, timeoutMs?: number) => {
        if (method === 'Page.createIsolatedWorld' && params?.worldName === 'cyclade-submit') {
          createWorldCalls++;
        }
        return origSend(method, params, timeoutMs);
      }) as typeof page.cdp.send;

      // Fire 4 concurrent clicks — ActionMutex MUST serialize them cleanly in FIFO order!
      const [r1, r2, r3, r4] = await Promise.all([
        page.click('7'),
        page.click('+'),
        page.click('5'),
        page.click('='),
      ]);
      assert.equal(r1.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(r3.ok, true);
      assert.equal(r4.ok, true);
      assert.deepEqual(await page.evaluate('window.taps'), ['7', '+', '5', '=']);
      assert.equal(await page.evaluate("document.getElementById('display').textContent"), '12');
      assert.equal(createWorldCalls, 1, 'cyclade-submit isolated world must be created ONCE and reused across clicks');
    } finally {
      await page.close();
    }
  });

  it('2. Cached isolated world recovers seamlessly after silent same-origin iframe reload', async () => {
    const page = await browser.newPage({ allowLocalhost: true });
    try {
      await page.goto(`http://127.0.0.1:${mainSrv.port}/iframe-host`);
      const c1 = await page.click('Ping Child');
      assert.equal(c1.ok, true);
      assert.match(c1.view1d.text, /hits=1/);

      // Reload ONLY the child iframe (main-frame navEpoch does NOT change!)
      await page.evaluate(`new Promise(r => {
        const f = document.getElementById('child');
        f.addEventListener('load', () => r(true), { once: true });
        f.contentWindow.location.reload();
      })`);
      await page.observe();
      const c2 = await page.click('Ping Child');
      assert.equal(c2.ok, true);
      assert.match(c2.view1d.text, /hits=1/);
    } finally {
      await page.close();
    }
  });

  it('3. isOverlayOpenClick settles async [role="menu"] portal on click, while clicking <input type="search"> does NOT double-observe', async () => {
    const page = await browser.newPage({ allowLocalhost: true });
    try {
      await page.goto(`http://127.0.0.1:${mainSrv.port}/async-menu`);
      const res = await page.click('Menu');
      assert.equal(res.ok, true);
      assert.match(res.view1d.text, /Current Exhibitions/, 'Async menu portal must be captured immediately after click');

      // Clicking <input type="search"> must NOT trigger a second observe via settleMountedOverlay
      let snapshotCalls = 0;
      const origSend = page.cdp.send.bind(page.cdp);
      page.cdp.send = (async (method: string, params?: Record<string, unknown>, timeoutMs?: number) => {
        if (method === 'DOMSnapshot.captureSnapshot') snapshotCalls++;
        return origSend(method, params, timeoutMs);
      }) as typeof page.cdp.send;
      await page.click('Filter items');
      assert.equal(snapshotCalls, 1, 'Clicking <input type="search"> should observe only ONCE');
    } finally {
      await page.close();
    }
  });

  it('4. Shadow-aware stabilizer pierces open ShadowRoot for dialog mount & CSS animation', async () => {
    const page = await browser.newPage({ allowLocalhost: true });
    try {
      await page.goto(`http://127.0.0.1:${mainSrv.port}/shadow-overlay`);
      await page.evaluate("document.getElementById('host').shadowRoot.getElementById('openBtn').click()");
      const mounted = await waitForOverlayContentMount(page.cdp, 500);
      assert.equal(mounted, true, 'waitForOverlayContentMount must detect dialog[open] inside open shadowRoot');
      const animSettled = await waitForOverlayAnimations(page.cdp, { maxMs: 500, maxDurationMs: 1200 });
      assert.equal(typeof animSettled, 'boolean');
      const obs = await page.observe();
      assert.match(obs.view1d.text, /Shadow Action/);
    } finally {
      await page.close();
    }
  });

  it('5. OOPIF performPress routes keystrokes cleanly to focused control inside cross-origin iframe', async () => {
    const page = await browser.newPage({
      allowLocalhost: true,
      allowedLoopbackOrigins: [`http://localhost:${oopifSrv.port}`],
    });
    try {
      await page.goto(`http://127.0.0.1:${mainSrv.port}/oopif-host`);
      const typed = await page.type('Remote Field', 'hello', { blur: false });
      assert.equal(typed.ok, true);
      await page.press('ArrowDown');
      await page.press('Enter');
      const obs = await page.observe();
      assert.match(obs.view1d.text, /ArrowDown/, 'ArrowDown must reach the OOPIF input');
      assert.match(obs.view1d.text, /Enter/, 'Enter must reach the OOPIF input');
    } finally {
      await page.close();
    }
  });

  it('6. forbidCommit blocks press(Enter) inside BOTH same-origin iframe AND nested iframe inside OOPIF', async () => {
    const page = await browser.newPage({
      allowLocalhost: true,
      allowedLoopbackOrigins: [`http://localhost:${oopifSrv.port}`],
    });
    try {
      // 6A: Same-origin iframe with JS-focused input (never interacted via Cyclade before press)
      soPostHits = 0;
      await page.goto(`http://127.0.0.1:${mainSrv.port}/so-iframe-post-host`);
      await page.evaluate("document.getElementById('so').contentDocument.getElementById('soQ').focus()");
      await assert.rejects(
        page.press('Enter', { forbidCommit: true }),
        (err: { code?: string }) => err?.code === 'COMMIT_GATE_BLOCKED' || err?.code === 'SUBMISSION_CHANGED',
      );
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(soPostHits, 0, 'Same-origin iframe native POST must NEVER fire under forbidCommit');

      // 6B: Nested same-origin iframe inside cross-origin OOPIF
      oopifNestedPostHits = 0;
      await page.goto(`http://127.0.0.1:${mainSrv.port}/oopif-nested-post-host`);
      const oopSessions = page.cdp.oopifSessions();
      assert.ok(oopSessions.length >= 1, 'Expected OOPIF session');
      await page.cdp.sendTo(oopSessions[0].sessionId, 'Runtime.evaluate', {
        expression: "document.getElementById('innerSo').contentDocument.getElementById('innerIn').focus()",
        returnByValue: true,
      });
      await assert.rejects(
        page.press('Enter', { forbidCommit: true }),
        (err: { code?: string }) => err?.code === 'COMMIT_GATE_BLOCKED' || err?.code === 'SUBMISSION_CHANGED',
      );
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(oopifNestedPostHits, 0, 'Nested iframe inside OOPIF native POST must NEVER fire under forbidCommit');
    } finally {
      await page.close();
    }
  });

  it('7. ARIA <div role="menu"><div role="menuitem"> settles cleanly even with persistent <nav role="menubar">', async () => {
    const page = await browser.newPage({ allowLocalhost: true });
    try {
      await page.goto(`http://127.0.0.1:${mainSrv.port}/aria-menu-menubar`);
      const res = await page.click('More');
      assert.equal(res.ok, true);
      assert.match(res.view1d.text, /Archive Project/, 'Async <div role="menuitem"> inside <div role="menu"> must be captured even with persistent role="menubar"');
    } finally {
      await page.close();
    }
  });

  it('8. Post-close ActionMutex fails fast with ABORTED without firing onBeforeAction policy hooks', async () => {
    let policyCount = 0;
    const page = await browser.newPage({
      allowLocalhost: true,
      onBeforeAction: () => {
        policyCount++;
        return 'allow';
      },
    });
    await page.goto(`http://127.0.0.1:${mainSrv.port}/calc`);
    const beforeCloseCount = policyCount;
    await page.close();
    await assert.rejects(page.click('7'), { code: 'ABORTED' });
    await assert.rejects(page.focusNode('7'), { code: 'ABORTED' });
    assert.equal(policyCount, beforeCloseCount, 'No policy hook may run after page.close()');
  });

  it('9. HTMLFormElement DOM clobbering (<input name="getAttribute|tagName|parentElement|ownerDocument">) NEVER bypasses forbidCommit (main & same-origin iframe)', async () => {
    const page = await browser.newPage({ allowLocalhost: true });
    try {
      // 9A: Main frame clobbered form — click & press('Enter') MUST both block
      soPostHits = 0;
      await page.goto(`http://127.0.0.1:${mainSrv.port}/clobber-post-main`);
      await assert.rejects(page.click('Go', { forbidCommit: true }), { code: 'COMMIT_GATE_BLOCKED' });
      await page.evaluate("document.getElementById('cq').focus()");
      await assert.rejects(page.press('Enter', { forbidCommit: true }), { code: 'COMMIT_GATE_BLOCKED' });
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(soPostHits, 0, 'DOM-clobbered main-frame POST must NEVER fire');

      // 9B: Same-origin iframe clobbered form — press('Enter') MUST block
      await page.goto(`http://127.0.0.1:${mainSrv.port}/clobber-post-iframe-host`);
      await page.evaluate("document.getElementById('clob').contentDocument.getElementById('cq').focus()");
      await assert.rejects(
        page.press('Enter', { forbidCommit: true }),
        (err: { code?: string }) => err?.code === 'COMMIT_GATE_BLOCKED' || err?.code === 'SUBMISSION_CHANGED',
      );
      await new Promise((r) => setTimeout(r, 120));
      assert.equal(soPostHits, 0, 'DOM-clobbered same-origin iframe POST must NEVER fire');
    } finally {
      await page.close();
    }
  });
});
