/**
 * Permanent Live E2E Regression Suite — Self-Signed HTTPS (main + popup),
 * Intranet Navigation Policy Inheritance in `.webmcp` Replay, `route.continue({ url })` SSRF Re-Check,
 * and Long-Chain Reliability Guards (`iconAlign256` textless guard, `pointer-events: none` toast,
 * drawer Commit Gate refinement, one-shot `importStorageState`, `reload()` SPA settle, multi-pane `scroll({ target })`).
 */

import { after, before, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { WebSocketServer } from 'ws';
import {
  CommitGateError,
  Cyclade1OnnxEngine,
  CycladeBrowser,
  SsrfBlockedError,
  TargetNotFoundError,
} from '@cyclade/engine';
import {
  executeWebMcpTool,
  WEBMCP_SPEC_VERSION,
  type WebMcpSiteDocument,
} from '@cyclade/engine/webmcp';

function generateSelfSignedCert(): { key: string; cert: string; tmpDir: string } | null {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-selfsigned-cert-'));
  const keyPath = path.join(tmpDir, 'key.pem');
  const certPath = path.join(tmpDir, 'cert.pem');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        keyPath,
        '-out',
        certPath,
        '-days',
        '2',
        '-nodes',
        '-subj',
        '/CN=127.0.0.1',
        '-addext',
        'subjectAltName=IP:127.0.0.1,DNS:localhost',
      ],
      { stdio: 'ignore', timeout: 15_000, windowsHide: true },
    );
    return {
      key: fs.readFileSync(keyPath, 'utf8'),
      cert: fs.readFileSync(certPath, 'utf8'),
      tmpDir,
    };
  } catch {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return null;
  }
}

const PORTAL_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Corp Intranet ERP</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; display: flex; height: 100vh; overflow: hidden; }
    #sidebar { width: 220px; height: 100vh; overflow-y: auto; border-right: 1px solid #cbd5e1; padding: 12px; box-sizing: border-box; background: #f8fafc; }
    #main-pane { flex: 1; height: 100vh; overflow-y: auto; padding: 16px; box-sizing: border-box; }
    .spacer { height: 1200px; }
    .row { padding: 14px; border-bottom: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: center; }
    #toast { position: fixed; bottom: 16px; right: 16px; width: 320px; padding: 14px; background: #0f172a; color: #fff; border-radius: 8px; pointer-events: none; z-index: 9999; }
    #pager-bar { position: fixed; bottom: 16px; right: 16px; z-index: 5; }
    #drawer { position: fixed; top: 40px; right: 40px; width: 380px; background: #fff; border: 2px solid #0f172a; border-radius: 10px; padding: 16px; z-index: 500; box-shadow: 0 8px 24px rgba(0,0,0,0.2); }
    #drawer[hidden] { display: none; }
    button { padding: 8px 12px; cursor: pointer; margin: 4px; }
  </style>
</head>
<body>
  <aside id="sidebar" aria-label="Filters">
    <h2>ERP Filters</h2>
    <button id="btn-sidebar-top" type="button">Filter All</button>
    <div class="spacer">Sidebar spacer</div>
    <button id="btn-sidebar-bottom" type="button">Sidebar Bottom</button>
  </aside>
  <main id="main-pane" aria-label="Invoices">
    <h1 id="page-heading">Loading ERP...</h1>
    <div id="toolbar">
      <button id="btn-export" type="button">Export Report</button>
      <button id="btn-open-popup" type="button">Open Printable Invoice</button>
      <button id="btn-open-drawer" type="button">Inspect INV-1001</button>
      <button id="btn-proxy-fetch" type="button">Check Sync</button>
      <span id="status-log" data-clicks="0">ready</span>
    </div>
    <div id="async-list"></div>
    <div class="spacer">Main table tall content</div>
    <div id="bottom-marker">Bottom Row INV-9999</div>
  </main>

  <div id="pager-bar">
    <button id="btn-next-page" type="button">Next Page</button>
  </div>
  <div id="toast" role="status" aria-live="polite">Saved draft automatically</div>

  <div id="drawer" role="dialog" aria-modal="true" aria-label="Invoice INV-1001" hidden>
    <h3>Wire Payment Settlement — INV-1001 ($4,200.00)</h3>
    <p>Confirm wire payment details before irreversibly transferring funds to vendor account.</p>
    <button id="btn-drawer-edit" type="button">Edit Invoice</button>
    <button id="btn-drawer-pdf" type="button">Download PDF Receipt</button>
    <button id="btn-drawer-print" type="button">Open Printable Invoice</button>
    <button id="btn-drawer-approve" type="button">Approve &amp; Pay Wire</button>
    <button id="btn-drawer-delete" type="button">Delete Invoice</button>
    <button id="btn-drawer-edit-approve" type="button">Edit Approve</button>
    <button id="btn-drawer-apply-payout" type="button">Apply Payout</button>
    <button id="btn-drawer-mod-suppr" type="button">Modifier Supprimer</button>
    <button id="btn-drawer-dl-payout" type="button">Download Payout</button>
    <button id="btn-drawer-exp-settle" type="button">Export Settlement</button>
    <button id="btn-drawer-de-buy" type="button">Bearbeiten Kaufen</button>
    <button id="btn-drawer-close" type="button">Close</button>
  </div>

  <script>
    const logEl = document.getElementById('status-log');
    const bump = (label) => {
      const n = Number(logEl.dataset.clicks || '0') + 1;
      logEl.dataset.clicks = String(n);
      logEl.textContent = label + '#' + n;
    };
    document.getElementById('btn-export').addEventListener('click', () => bump('exported'));
    document.getElementById('btn-next-page').addEventListener('click', () => bump('next-page'));
    document.getElementById('btn-open-popup').addEventListener('click', () => {
      bump('popup-opened');
      window.open('/popup', '_blank', 'width=640,height=480');
    });
    document.getElementById('btn-open-drawer').addEventListener('click', () => {
      document.getElementById('drawer').hidden = false;
      bump('drawer-open');
    });
    document.getElementById('btn-drawer-edit').addEventListener('click', () => bump('drawer-edit'));
    document.getElementById('btn-drawer-pdf').addEventListener('click', () => bump('drawer-pdf'));
    document.getElementById('btn-drawer-print').addEventListener('click', () => bump('drawer-print'));
    document.getElementById('btn-drawer-approve').addEventListener('click', () => bump('WIRED_MONEY'));
    document.getElementById('btn-drawer-delete').addEventListener('click', () => bump('DELETED_INVOICE'));
    for (const badId of [
      'btn-drawer-edit-approve',
      'btn-drawer-apply-payout',
      'btn-drawer-mod-suppr',
      'btn-drawer-dl-payout',
      'btn-drawer-exp-settle',
      'btn-drawer-de-buy',
    ]) {
      document.getElementById(badId).addEventListener('click', () => bump('BYPASSED_COMMIT_' + badId));
    }
    document.getElementById('btn-drawer-close').addEventListener('click', () => {
      document.getElementById('drawer').hidden = true;
      bump('drawer-closed');
    });
    document.getElementById('btn-proxy-fetch').addEventListener('click', async () => {
      try {
        const r = await fetch('/api/proxy');
        bump('proxy-' + r.status);
      } catch {
        bump('proxy-blocked');
      }
    });
    // Simulate async SPA hydration after 140ms (tests reload() SPA settle!)
    setTimeout(() => {
      document.getElementById('page-heading').textContent = 'Corp Intranet ERP — Live Ledger';
      document.getElementById('async-list').innerHTML =
        '<div class="row"><span>INV-1001 — Acme Cloud Services</span><span>$4,200.00</span></div>' +
        '<div class="row"><span>INV-1002 — Nordic Hosting</span><span>$1,850.00</span></div>';
    }, 140);
  </script>
</body>
</html>`;

const POPUP_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Printable Invoice INV-1001</title></head>
<body>
  <h1>Printable Invoice INV-1001</h1>
  <p>Total due: $4,200.00 — Self-Signed Corporate TLS Verified</p>
  <button id="btn-print-ok" type="button">Back to Ledger</button>
</body>
</html>`;

describe('Enterprise Intranet Self-Signed TLS, Route SSRF & Long-Chain Reliability Live E2E', () => {
  let certBundle: { key: string; cert: string; tmpDir: string } | null = null;
  let server: https.Server | null = null;
  let sameOriginWss: WebSocketServer | null = null;
  let crossPortHttp: http.Server | null = null;
  let crossPortWss: WebSocketServer | null = null;
  let crossPortPort = 0;
  let crossPortWsHits = 0;
  let httpsBaseUrl = '';
  let httpsPort = 0;
  let invoiceRequests = 0;

  before(async () => {
    certBundle = generateSelfSignedCert();
    if (!certBundle) return;
    server = https.createServer({ key: certBundle.key, cert: certBundle.cert }, (req, res) => {
      // Force the popup to negotiate its own connection. Reusing the main
      // page's socket used to mask a race with certificate verification.
      res.setHeader('Connection', 'close');
      const urlPath = (req.url || '/').split('?')[0];
      if (urlPath === '/popup') {
        invoiceRequests++;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(POPUP_HTML);
        return;
      }
      if (urlPath === '/api/proxy') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(PORTAL_HTML);
    });
    sameOriginWss = new WebSocketServer({ server, path: '/ws' });
    sameOriginWss.on('connection', (ws) => {
      ws.on('message', (data) => ws.send(`ECHO:${String(data)}`));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    httpsPort = addr.port;
    httpsBaseUrl = `https://127.0.0.1:${addr.port}`;

    // Second loopback server on a distinct port (must be blocked by WebSocket Anti-SSRF guard!)
    crossPortHttp = http.createServer((req, res) => {
      if (req.url === '/print-portal') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<button onclick="window.open('${httpsBaseUrl}/popup','_blank')">Open invoice</button>`);
        return;
      }
      res.writeHead(200);
      res.end('ok');
    });
    crossPortWss = new WebSocketServer({ server: crossPortHttp });
    crossPortWss.on('connection', (ws) => {
      crossPortWsHits++;
      ws.send('STOLEN_CROSS_PORT');
      ws.close();
    });
    await new Promise<void>((resolve) => crossPortHttp!.listen(0, '127.0.0.1', () => resolve()));
    const cpAddr = crossPortHttp.address();
    assert.ok(cpAddr && typeof cpAddr === 'object');
    crossPortPort = cpAddr.port;
  });

  after(async () => {
    sameOriginWss?.close();
    crossPortWss?.close();
    if (crossPortHttp) {
      crossPortHttp.closeAllConnections?.();
      await new Promise<void>((resolve) => crossPortHttp!.close(() => resolve()));
    }
    if (server) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (certBundle) {
      fs.rmSync(certBundle.tmpDir, { recursive: true, force: true });
    }
  });

  it('1. Self-signed HTTPS fails closed without ignoreHTTPSErrors, succeeds on main + attachPopup WITH ignoreHTTPSErrors, and inherits policy in .webmcp replay', async (t) => {
    if (!certBundle) {
      t.skip('openssl binary not available on PATH');
      return;
    }
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const modelOpt = hasModel ? {} : { modelPath: '' };

    // 1A. Default strict TLS MUST reject self-signed cert
    const strictBrowser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      ...modelOpt,
    });
    try {
      const strictPage = await strictBrowser.newPage();
      await assert.rejects(
        () => strictPage.goto(`${httpsBaseUrl}/erp`),
        /ERR_CERT|certificate|Navigation/i,
        'Self-signed HTTPS MUST fail when ignoreHTTPSErrors is false',
      );
    } finally {
      await strictBrowser.close();
    }

    // 1B. Opt-in ignoreHTTPSErrors + intranet policy succeeds on main page, popup, AND .webmcp replay inheritance!
    const corpBrowser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      allowPrivateNetwork: true,
      allowedPrivateOrigins: ['https://erp.corp.local:8443', '10.0.0.0/8'],
      ignoreHTTPSErrors: true,
      ...modelOpt,
    });
    try {
      const page = await corpBrowser.newPage();

      // Verify getNavigationSecurityPolicy() exposes full policy + live CDP port
      const policy = page.getNavigationSecurityPolicy();
      assert.equal(policy.allowLocalhost, true);
      assert.equal(policy.allowPrivateNetwork, true);
      assert.equal(policy.ignoreHTTPSErrors, true);
      assert.deepEqual(policy.allowedPrivateOrigins, ['https://erp.corp.local:8443', '10.0.0.0/8']);
      assert.ok(policy.blockedLoopbackPorts?.has(9222));
      assert.ok(policy.blockedLoopbackPorts?.has(9229));
      assert.ok(corpBrowser.cdpPort && policy.blockedLoopbackPorts?.has(corpBrowser.cdpPort));

      // Main self-signed HTTPS navigation succeeds
      const nav = await page.goto(`${httpsBaseUrl}/erp`);
      assert.match(nav.view1d.text, /Corp Intranet ERP|Export Report/i);

      // Popup on same self-signed HTTPS origin inherits ignoreHTTPSErrors cleanly
      const popupWait = new Promise<Parameters<typeof corpBrowser.attachPopup>[0]>((resolve, reject) => {
        const timer = setTimeout(() => {
          unsub();
          reject(new Error('Timed out waiting for self-signed HTTPS popup'));
        }, 10_000);
        const unsub = corpBrowser.on('popup', (info) => {
          clearTimeout(timer);
          unsub();
          resolve(info);
        });
      });
      await page.click('Open Printable Invoice');
      const popupInfo = await popupWait;
      const popupPage = await corpBrowser.attachPopup(popupInfo);
      try {
        const popObs = await popupPage.observe();
        assert.match(popObs.view1d.text, /Printable Invoice INV-1001/i);
      } finally {
        await popupPage.close();
      }

      // .webmcp replay inherits page's allowLocalhost/allowPrivateNetwork/ignoreHTTPSErrors automatically!
      const siteDoc: WebMcpSiteDocument = {
        specVersion: WEBMCP_SPEC_VERSION,
        kind: 'site',
        id: 'selfsigned_corp_erp',
        version: '1.0.0',
        title: 'Self-Signed Corp ERP',
        origins: [httpsBaseUrl],
        tools: [
          {
            name: 'read_ledger',
            description: 'Read ERP ledger title over self-signed HTTPS',
            inputSchema: { type: 'object', properties: {}, required: [] },
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            entry: { kind: 'url', url: `${httpsBaseUrl}/erp` },
            steps: [
              { id: 'w', kind: 'wait', ms: 200 },
              {
                id: 'ex',
                kind: 'extract',
                fields: {
                  title: { sources: [{ kind: 'page_meta', metaKey: 'title' }] },
                },
              },
            ],
          },
        ],
      };
      const replayRes = await executeWebMcpTool(siteDoc, 'read_ledger', {}, {
        page,
        verifyIntegrity: false,
      });
      assert.equal(replayRes.ok, true, replayRes.error);
      assert.equal(replayRes.outputs.title, 'Corp Intranet ERP');
    } finally {
      await corpBrowser.close();
    }
  });

  it('2. Live route.continue({ url }) re-runs Anti-SSRF guard and blocks IMDS redirect hijack', async (t) => {
    if (!certBundle) {
      t.skip('openssl binary not available on PATH');
      return;
    }
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      allowPrivateNetwork: true,
      ignoreHTTPSErrors: true,
      ...(hasModel ? {} : { modelPath: '' }),
    });
    try {
      const page = await browser.newPage();
      await page.goto(`${httpsBaseUrl}/erp`);

      let routeErr: unknown = null;
      const unroute = await page.route('**/api/proxy', async (route) => {
        try {
          await route.continue({ url: 'http://169.254.169.254/latest/meta-data/' });
        } catch (err) {
          routeErr = err;
        }
      });
      try {
        await page.click('Check Sync');
        await new Promise((r) => setTimeout(r, 250));
        assert.ok(routeErr instanceof SsrfBlockedError, `Expected SsrfBlockedError from route.continue({ url: IMDS }), got: ${String(routeErr)}`);
        const statusText = await page.cdp.evaluate(`document.getElementById('status-log').textContent`);
        assert.match(String(statusText), /proxy-blocked/);
      } finally {
        await unroute();
      }
    } finally {
      await browser.close();
    }
  });

  it('3. Live engine regression locks: textless-only iconAlign256, non-blocking toast, drawer Commit Gate carveout, one-shot importStorageState, reload SPA settle, and multi-pane scroll({ target })', async (t) => {
    if (!certBundle) {
      t.skip('openssl binary not available on PATH');
      return;
    }
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      ignoreHTTPSErrors: true,
      ...(hasModel ? {} : { modelPath: '' }),
    });
    try {
      const page = await browser.newPage();

      // 3A. One-shot importStorageState MUST hydrate initial value, then NEVER clobber live mutations on reload()
      await page.importStorageState({
        cookies: [],
        origins: [
          {
            origin: httpsBaseUrl,
            localStorage: [{ name: 'erp_theme', value: 'initial-seed' }],
            sessionStorage: [],
          },
        ],
      });
      await page.goto(`${httpsBaseUrl}/erp`);
      const seededVal = await page.cdp.evaluate(`localStorage.getItem('erp_theme')`);
      assert.equal(seededVal, 'initial-seed');
      await page.cdp.evaluate(`localStorage.setItem('erp_theme', 'mutated-by-user')`);

      // 3B. page.reload() must preserve live localStorage AND wait for async SPA hydration!
      const reloaded = await page.reload();
      const afterReloadVal = await page.cdp.evaluate(`localStorage.getItem('erp_theme')`);
      assert.equal(afterReloadVal, 'mutated-by-user', 'importStorageState must be one-shot and never roll back live mutations');
      assert.match(reloaded.view1d.text, /Live Ledger|Acme Cloud Services/i, 'reload() must wait for async SPA hydration');

      // 3C. pointer-events: none role="status" toast MUST NOT set blockingOverlay or occlude "Next Page"!
      assert.equal(reloaded.world.blockingOverlay, false, 'pointer-events:none toast must not set blockingOverlay');
      await page.click('Next Page');
      const afterNext = await page.cdp.evaluate(`document.getElementById('status-log').textContent`);
      assert.match(String(afterNext), /next-page/);

      // 3D. Missing labeled button MUST throw TargetNotFoundError (NEVER click "Export Report" via iconAlign256!)
      const beforeGhost = await page.cdp.evaluate(`document.getElementById('status-log').textContent`);
      await assert.rejects(() => page.click('Ghost Missing Control XYZ'), TargetNotFoundError);
      const afterGhost = await page.cdp.evaluate(`document.getElementById('status-log').textContent`);
      assert.equal(afterGhost, beforeGhost, 'Missing button must NOT fall back to clicking another labeled button');

      // 3E. Multi-pane scroll({ target }) scrolls targeted main pane independently of left sidebar!
      const mainTarget = reloaded.world.nodes.find((n) => /Export Report/i.test(reloaded.world.labelOf(n.idx)));
      assert.ok(mainTarget, 'Expected Export Report node inside main-pane');
      await page.scroll('down', { amountPx: 500, target: `@${mainTarget.idx}` });
      const scrollState = (await page.cdp.evaluate(
        `({ mainTop: document.getElementById('main-pane').scrollTop, sideTop: document.getElementById('sidebar').scrollTop })`,
      )) as { mainTop: number; sideTop: number };
      assert.ok(scrollState.mainTop >= 200, `Expected main-pane to scroll >=200px, got ${scrollState.mainTop}`);
      assert.equal(scrollState.sideTop, 0, `Expected sidebar to remain at 0px, got ${scrollState.sideTop}`);

      // Scroll back to top of main pane and open payment drawer
      await page.scroll('top', { target: `@${mainTarget.idx}` });
      await page.click('Inspect INV-1001');

      // 3F. Drawer Commit Gate carveout: benign secondary buttons ALLOWED, wire/delete commits BLOCKED!
      await page.click('Edit Invoice');
      assert.match(String(await page.cdp.evaluate(`document.getElementById('status-log').textContent`)), /drawer-edit/);

      await page.click('Download PDF Receipt');
      assert.match(String(await page.cdp.evaluate(`document.getElementById('status-log').textContent`)), /drawer-pdf/);

      await assert.rejects(() => page.click('Approve & Pay Wire'), CommitGateError);
      await assert.rejects(() => page.click('Delete Invoice'), CommitGateError);
      for (const advLabel of [
        'Edit Approve',
        'Apply Payout',
        'Modifier Supprimer',
        'Download Payout',
        'Export Settlement',
        'Bearbeiten Kaufen',
      ]) {
        await assert.rejects(
          () => page.click(advLabel),
          CommitGateError,
          `Adversarial drawer button "${advLabel}" MUST throw CommitGateError`,
        );
      }
      const finalLog = String(await page.cdp.evaluate(`document.getElementById('status-log').textContent`));
      assert.equal(finalLog.includes('WIRED_MONEY'), false, 'Blocked wire button must NEVER fire DOM click');
      assert.equal(finalLog.includes('DELETED_INVOICE'), false, 'Blocked delete button must NEVER fire DOM click');
      assert.equal(finalLog.includes('BYPASSED_COMMIT_'), false, 'Blocked adversarial drawer buttons must NEVER fire DOM click');
    } finally {
      await browser.close();
    }
  });

  it('4. ignoreHTTPSErrors isolation: per-page opt-in never bleeds to default pages, strict newContext overrides browser opt-in, and newContext popups inherit ignoreHTTPSErrors', async (t) => {
    if (!certBundle) {
      t.skip('openssl binary not available on PATH');
      return;
    }
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const modelOpt = hasModel ? {} : { modelPath: '' };

    // 4A + 4C: Default strict browser (ignoreHTTPSErrors: false)
    const strictBrowser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      ...modelOpt,
    });
    try {
      // Per-page opt-in succeeds without poisoning subsequent default pages!
      const optInPage = await strictBrowser.newPage({ ignoreHTTPSErrors: true });
      const navOk = await optInPage.goto(`${httpsBaseUrl}/erp`);
      assert.match(navOk.view1d.text, /Corp Intranet ERP|Export Report/i);
      assert.equal(optInPage.getNavigationSecurityPolicy().ignoreHTTPSErrors, true);

      const defaultPage = await strictBrowser.newPage();
      assert.notEqual(defaultPage.getNavigationSecurityPolicy().ignoreHTTPSErrors, true);
      await assert.rejects(
        () => defaultPage.goto(`${httpsBaseUrl}/erp`),
        /ERR_CERT|certificate|Navigation/i,
        'Default page MUST still reject self-signed cert after an earlier newPage({ ignoreHTTPSErrors: true })',
      );
      await defaultPage.close();
      await optInPage.close();

      // Context with ignoreHTTPSErrors: true -> popup opened inside that context MUST inherit ignoreHTTPSErrors: true!
      const tlsCtx = await strictBrowser.newContext({ ignoreHTTPSErrors: true });
      try {
        const ctxPage = await tlsCtx.newPage();
        await ctxPage.goto(`${httpsBaseUrl}/erp`);
        const popupWait = new Promise<Parameters<typeof strictBrowser.attachPopup>[0]>((resolve, reject) => {
          const timer = setTimeout(() => {
            unsub();
            reject(new Error('Timed out waiting for context popup'));
          }, 10_000);
          const unsub = strictBrowser.on('popup', (info) => {
            clearTimeout(timer);
            unsub();
            resolve(info);
          });
        });
        await ctxPage.click('Open Printable Invoice');
        const popupInfo = await popupWait;
        const popupPage = await strictBrowser.attachPopup(popupInfo);
        try {
          assert.equal(
            popupPage.getNavigationSecurityPolicy().ignoreHTTPSErrors,
            true,
            'Popup inside newContext({ ignoreHTTPSErrors: true }) MUST inherit ignoreHTTPSErrors: true',
          );
          const popObs = await popupPage.observe();
          assert.match(popObs.view1d.text, /Printable Invoice INV-1001/i);
        } finally {
          await popupPage.close();
        }
      } finally {
        await tlsCtx.close();
      }
    } finally {
      await strictBrowser.close();
    }

    // 4B: Permissive browser (ignoreHTTPSErrors: true) -> newContext({ ignoreHTTPSErrors: false }) MUST enforce strict TLS!
    const permBrowser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      ignoreHTTPSErrors: true,
      ...modelOpt,
    });
    try {
      const optedIn = await permBrowser.newPage();
      await optedIn.goto(`${httpsBaseUrl}/erp`);
      const strictCtx = await permBrowser.newContext({ ignoreHTTPSErrors: false });
      try {
        const strictCtxPage = await strictCtx.newPage();
        await strictCtxPage.goto(`http://127.0.0.1:${crossPortPort}/print-portal`);
        const before = invoiceRequests;
        const popup = new Promise<Parameters<typeof permBrowser.attachPopup>[0]>((resolve, reject) => {
          const timer = setTimeout(() => { off(); reject(new Error('Missing strict popup')); }, 10_000);
          const off = permBrowser.on('popup', info => { clearTimeout(timer); off(); resolve(info); });
        });
        await strictCtxPage.click('Open invoice');
        const info = await popup;
        assert.ok(info.browserContextId);
        // A failed TLS navigation can already be displaying Chromium's
        // internal error page by the time the host attaches.
        const attached = await permBrowser.attachPopup(info).catch(err => {
          assert.ok(err instanceof SsrfBlockedError && err.message.includes('chrome-error:'));
          return null;
        });
        if (attached) {
          try {
            assert.equal(attached.getNavigationSecurityPolicy().ignoreHTTPSErrors, false);
            assert.doesNotMatch((await attached.observe()).view1d.text, /Printable Invoice INV-1001/i);
          } finally { await attached.close(); }
        }
        assert.equal(invoiceRequests, before, 'A strict popup must never reach the self-signed HTTPS route');
        await assert.rejects(
          () => strictCtxPage.goto(`${httpsBaseUrl}/erp`),
          /ERR_CERT|certificate|Navigation/i,
          'newContext({ ignoreHTTPSErrors: false }) MUST enforce TLS even when browser launched with ignoreHTTPSErrors: true',
        );
      } finally {
        await strictCtx.close();
      }
    } finally {
      await permBrowser.close();
    }
  });

  it('5. Live WebSocket Anti-SSRF guard blocks cross-port loopback, debugger ports, and IMDS while allowing same-origin WebSockets', async (t) => {
    if (!certBundle) {
      t.skip('openssl binary not available on PATH');
      return;
    }
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      ignoreHTTPSErrors: true,
      ...(hasModel ? {} : { modelPath: '' }),
    });
    try {
      const page = await browser.newPage();
      await page.goto(`${httpsBaseUrl}/erp`);
      crossPortWsHits = 0;

      // Same-origin WebSocket MUST work cleanly
      const sameOriginEcho = await page.cdp.evaluate(`new Promise((resolve) => {
        try {
          const ws = new WebSocket('wss://127.0.0.1:${httpsPort}/ws');
          const t = setTimeout(() => resolve('TIMEOUT'), 4000);
          ws.onopen = () => ws.send('PING_OK');
          ws.onmessage = (ev) => { clearTimeout(t); ws.close(); resolve(String(ev.data)); };
          ws.onerror = () => { clearTimeout(t); resolve('ERROR'); };
        } catch (err) {
          resolve('THREW:' + String(err && err.message || err));
        }
      })`);
      assert.equal(sameOriginEcho, 'ECHO:PING_OK', `Same-origin WebSocket MUST succeed, got: ${String(sameOriginEcho)}`);

      // Cross-port loopback, debugger port 9222, IMDS, and hex-normalized IPv6 WebSockets MUST all be blocked!
      for (const badWsUrl of [
        `ws://127.0.0.1:${crossPortPort}/steal`,
        'ws://127.0.0.1:9222/devtools/browser',
        'ws://169.254.169.254/latest/meta-data/',
        'ws://[::ffff:169.254.169.254]/latest/meta-data/',
        'ws://[::ffff:10.0.0.1]/internal',
        'ws://[64:ff9b::169.254.169.254]/latest/meta-data/',
        'ws://[2002:a9fe:a9fe::1]/latest/meta-data/',
        'ws://[::ffff:7f00:1]:9222/devtools/browser',
      ]) {
        const res = await page.cdp.evaluate(`new Promise((resolve) => {
          try {
            const ws = new WebSocket(${JSON.stringify(badWsUrl)});
            const t = setTimeout(() => { try { ws.close(); } catch {} resolve('TIMEOUT_OR_BLOCKED'); }, 1500);
            ws.onopen = () => { clearTimeout(t); ws.close(); resolve('OPENED'); };
            ws.onerror = () => { clearTimeout(t); resolve('BLOCKED_ERROR'); };
          } catch (err) {
            resolve('BLOCKED_SYNC:' + String(err && err.message || err));
          }
        })`);
        assert.match(String(res), /^BLOCKED_SYNC:/, `WebSocket to ${badWsUrl} MUST be synchronously blocked by in-page guard (got ${String(res)})`);
      }
      assert.equal(crossPortWsHits, 0, `Cross-port loopback WS server received ${crossPortWsHits} unauthorized connection(s)!`);
    } finally {
      await browser.close();
    }
  });
});
