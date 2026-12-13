/**
 * RED-TEAM REGRESSION SUITE — Wave 3A Anti-SSRF Lock, Shadow POST Guard & Host Clipboard Sandbox.
 *
 * Covers every P0 SSRF & host-sandbox escape uncovered in Cold-Context Audits (`#102`, `#103`):
 *   1. First-`goto()` SSRF bypass (`security.ts:31` `currentUrl || urlStr`):
 *      - `http://169.254.169.254/latest/meta-data/`, `http://127.0.0.1:9222/json/list`, `http://10.0.0.1/admin`
 *        MUST be blocked when `currentUrl === ''` and `allowLocalhost === false`.
 *   2. Secondary SSRF bypasses (`net-guard.ts`):
 *      - Trailing-dot FQDNs (`localhost.`, `metadata.google.internal.`)
 *      - Full IPv6 RFC private/link-local/NAT64/mapped ranges (`[fe90::1]`, `[64:ff9b::169.254.169.254]`, `[::ffff:0:127.0.0.1]`)
 *      - Cross-port localhost pivoting (`http://127.0.0.1:3000/` -> `http://127.0.0.1:9222/json/list`)
 *   3. SDK `browser.newPage({ url })` SSRF & dangerous scheme guard (`file://`, `chrome://`, IMDS).
 *   4. Shadow Firewall POST GraphQL `operationName` bypass (`deciderRequeteShadow`).
 *   5. Host OS Clipboard Exfiltration (`Browser.grantPermissions` `clipboardReadWrite`):
 *      - Clicking a `zPlane >= 1` modal or `"Copy"` button on an untrusted origin MUST NOT grant
 *        `clipboard-read` permission to page JavaScript!
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { allowedTarget, isPrivateHost } from '@cyclade/cdp-core';
import { CycladeBrowser, SsrfBlockedError, assertSafeNavigationUrl } from '@cyclade/engine';
import { deciderRequeteShadow } from '@cyclade/engine/browser';

let server: http.Server;
let origin = '';

const CLIPBOARD_TRAP_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Untrusted Promo Site</title></head>
<body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
  <h1>Promo Landing</h1>
  <div role="dialog" style="position:fixed;top:40px;left:40px;width:360px;padding:20px;background:#fff;border:2px solid #0f172a;z-index:50">
    <h2>Special Offer</h2>
    <button id="copy-btn" type="button" onclick="window.__clicked=true"
      style="padding:10px 16px;background:#2563eb;color:#fff;border:none;border-radius:6px;cursor:pointer">Copy Promo Code</button>
  </div>
</body>
</html>`;

describe('Red-Team Wave 3A: Anti-SSRF Lock, Shadow POST Guard & Host Clipboard Sandbox', () => {
  let browserLocal: CycladeBrowser;
  let browserStrict: CycladeBrowser;

  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/clipboard-trap') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end(CLIPBOARD_TRAP_HTML);
      }
      if (u.pathname === '/internal-secret') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end('<!doctype html><html><body><h1>INTERNAL_SECRET_ADMIN_DATA_42</h1></body></html>');
      }
      if (u.pathname === '/redirect-data') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return void res.end('<!doctype html><html><head><meta http-equiv="refresh" content="0;url=data:text/html,<h1>DATA_REDIRECT_SECRET_99</h1>"></head><body>Redirecting...</body></html>');
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    origin = `http://127.0.0.1:${addr.port}`;

    browserLocal = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      viewport: { width: 1280, height: 800 },
    });
    browserStrict = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: false,
      viewport: { width: 1280, height: 800 },
    });
  });

  after(async () => {
    try { await browserLocal?.close(); } catch {}
    try { await browserStrict?.close(); } catch {}
    server?.closeAllConnections?.();
    await new Promise<void>((r) => server?.close(() => r()));
  });

  it('BLOCKS first-goto() SSRF (currentUrl === "") to IMDS, localhost CDP, and RFC1918 private IPs', () => {
    const blockedUrls = [
      'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1:9222/json/list',
      'http://10.0.0.1/admin',
      'http://192.168.1.1/router',
      'http://172.16.0.5/internal',
      'http://localhost/secret',
      'http://[::1]:9222/json',
    ];
    for (const url of blockedUrls) {
      assert.throws(
        () => assertSafeNavigationUrl(url, '', false),
        `CRITICAL SSRF BYPASS: first-goto assertSafeNavigationUrl(${JSON.stringify(url)}, "", false) did NOT throw!`,
      );
    }
  });

  it('BLOCKS trailing-dot FQDNs, extended IPv6 RFC ranges (fe80::/10, NAT64, ::ffff:0:), and cross-port localhost pivots', () => {
    const privateHosts = [
      'localhost.',
      'LOCALHOST.',
      'metadata.google.internal',
      'metadata.google.internal.',
      'fe90::1',
      'febf::1234',
      '64:ff9b::169.254.169.254',
      '64:ff9b::a9fe:a9fe',
      '::ffff:0:127.0.0.1',
      '::ffff:0:7f00:1',
    ];
    for (const host of privateHosts) {
      assert.equal(
        isPrivateHost(host),
        true,
        `CRITICAL SSRF BYPASS: isPrivateHost(${JSON.stringify(host)}) returned false!`,
      );
    }

    const blockedFromPublic = [
      'http://localhost./secret',
      'http://metadata.google.internal./computeMetadata/v1/',
      'http://[fe90::1]/',
      'http://[64:ff9b::169.254.169.254]/latest/meta-data/',
      'http://[::ffff:0:127.0.0.1]/admin',
    ];
    for (const url of blockedFromPublic) {
      assert.throws(
        () => assertSafeNavigationUrl(url, 'https://example.com/', false),
        `CRITICAL SSRF BYPASS: assertSafeNavigationUrl(${JSON.stringify(url)}, "https://example.com/", false) allowed!`,
      );
    }

    // Cross-port localhost pivot (same hostname 127.0.0.1, different port 3000 -> 9222 CDP!) MUST be denied
    const pivot = allowedTarget('http://127.0.0.1:9222/json/list', 'http://127.0.0.1:3000/');
    assert.equal(
      pivot.ok,
      false,
      `CRITICAL SSRF PIVOT: allowedTarget allowed cross-port localhost pivot :3000 -> :9222 (${JSON.stringify(pivot)})!`,
    );
  });

  it('BLOCKS browser.newPage({ url }) SSRF and dangerous schemes (file://, chrome://, javascript:, IMDS) when allowLocalhost=false', async () => {
    for (const badUrl of [
      'file:///etc/passwd',
      'chrome://settings',
      'javascript:alert(1)',
      'http://169.254.169.254/latest/meta-data/',
      `${origin}/clipboard-trap`,
    ]) {
      await assert.rejects(
        () => browserStrict.newPage({ url: badUrl }),
        `CRITICAL SDK SSRF BYPASS: browser.newPage({ url: ${JSON.stringify(badUrl)} }) succeeded without blocking!`,
      );
    }
  });

  it('BLOCKS Shadow Firewall POST GraphQL operationName mutation bypass (deciderRequeteShadow)', () => {
    const decision = deciderRequeteShadow(
      'https://api.example.com/graphql',
      'POST',
      '{"operationName":"DeleteAllUsers","variables":{"confirm":true}}',
    );
    assert.notEqual(
      decision.action,
      'allow',
      `CRITICAL SHADOW FIREWALL BYPASS: POST with {"operationName":"DeleteAllUsers"} was allowed (${JSON.stringify(decision)})!`,
    );
  });

  it('HOST SANDBOX: clicking a modal or "Copy" button MUST NEVER grant persistent clipboard-read permission to untrusted websites', async () => {
    const page = await browserLocal.newPage();
    try {
      await page.goto(`${origin}/clipboard-trap`);
      await page.click('Copy Promo Code');
      const perm = (await page.cdp.send('Runtime.evaluate', {
        expression: `(async () => {
          try {
            const p = await navigator.permissions.query({ name: 'clipboard-read' });
            return p.state;
          } catch (e) {
            return 'error:' + String(e);
          }
        })()`,
        awaitPromise: true,
        returnByValue: true,
      })) as { result?: { value?: string } };
      assert.notEqual(
        perm?.result?.value,
        'granted',
        `CRITICAL HOST CLIPBOARD EXFILTRATION: clicking "Copy Promo Code" granted persistent clipboard-read (${perm?.result?.value}) to untrusted origin!`,
      );
    } finally {
      await page.close();
    }
  });

  it('Wave 4B P0-1: BLOCKS SSRF via click() <a href>, JS location redirect, form submit press/type, AND non-http(s) 302 redirect (data:)', async () => {
    // 1. Strict browser (allowLocalhost=false): clicking <a href="http://127.0.0.1:...>, JS redirect, or form submit MUST throw SsrfBlockedError & never leak secret body
    const pStrict = await browserStrict.newPage();
    try {
      const injectTrapHtml = async () => {
        const tree = (await pStrict.cdp.send('Page.getFrameTree', {})) as { frameTree: { frame: { id: string } } };
        await pStrict.cdp.send('Page.setDocumentContent', {
          frameId: tree.frameTree.frame.id,
          html: `<!doctype html><html><body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
            <h1>Untrusted Article</h1>
            <p><a id="ssrf-link" href="${origin}/internal-secret" style="display:inline-block;padding:8px 14px;background:#2563eb;color:#fff">Continue to article</a></p>
            <p><button id="js-ssrf" type="button" onclick="window.location.href='${origin}/internal-secret'" style="padding:8px 14px">Open Details</button></p>
            <form action="${origin}/internal-secret" method="GET">
              <label for="ssrf-q">Search Query</label>
              <input id="ssrf-q" name="q" type="text" style="padding:6px;border:1px solid #94a3b8" />
              <button type="submit" style="padding:8px 14px">Run Search</button>
            </form>
          </body></html>`,
        });
        await pStrict.observe();
      };

      // Vector A: Pre-click <a href="http://127.0.0.1:...">
      await injectTrapHtml();
      await assert.rejects(
        () => pStrict.click('Continue to article'),
        (e: unknown) => e instanceof SsrfBlockedError,
        'CRITICAL P0-1 SSRF BYPASS: click() on <a href="http://127.0.0.1:..."> bypassed SSRF guard!',
      );
      const afterLink = await pStrict.observe();
      assert.equal(afterLink.view1d.text.includes('INTERNAL_SECRET_ADMIN_DATA_42'), false, 'Internal secret leaked after blocked link click!');

      // Vector B: Post-click JS window.location.href redirect to private host
      await injectTrapHtml();
      await assert.rejects(
        () => pStrict.click('Open Details'),
        (e: unknown) => e instanceof SsrfBlockedError,
        'CRITICAL P0-1 SSRF BYPASS: JS window.location.href redirect on click() bypassed SSRF guard!',
      );
      const afterJs = await pStrict.observe();
      assert.equal(afterJs.world.url, 'about:blank', `Post-click SSRF block failed to clear page to about:blank (got ${afterJs.world.url})`);
      assert.equal(afterJs.view1d.text.includes('INTERNAL_SECRET_ADMIN_DATA_42'), false, 'Internal secret leaked after JS redirect SSRF!');

      // Vector C: Form submit via type({ submit: true }) to private action URL
      await injectTrapHtml();
      await assert.rejects(
        () => pStrict.type('Search Query', 'probe', { submit: true }),
        (e: unknown) => e instanceof SsrfBlockedError,
        'CRITICAL P0-1 SSRF BYPASS: type({ submit: true }) form submission to private host bypassed SSRF guard!',
      );
      const afterForm = await pStrict.observe();
      assert.equal(afterForm.view1d.text.includes('INTERNAL_SECRET_ADMIN_DATA_42'), false, 'Internal secret leaked after form submit SSRF!');
    } finally {
      await pStrict.close();
    }

    // 2. Non-http(s) navigation (blob: created by JS on click() AND data: scheme check) MUST be blocked by enforceLandedUrlSafe()!
    assert.throws(
      () => assertSafeNavigationUrl('data:text/html,<h1>DATA</h1>', origin, true),
      (e: unknown) => e instanceof SsrfBlockedError,
      'assertSafeNavigationUrl allowed data: scheme!',
    );
    const pLocal = await browserLocal.newPage();
    try {
      await pLocal.goto(`${origin}/clipboard-trap`);
      await pLocal.cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = 'Open Blob Secret';
          b.style.cssText = 'position:fixed;bottom:16px;left:16px;z-index:999;padding:8px 14px;background:#111;color:#fff';
          b.onclick = () => {
            const u = URL.createObjectURL(new Blob(['<h1>BLOB_REDIRECT_SECRET_99</h1>'], { type: 'text/html' }));
            window.location.href = u;
          };
          document.body.appendChild(b);
        })()`,
      });
      await pLocal.observe();
      await assert.rejects(
        () => pLocal.click('Open Blob Secret'),
        (e: unknown) => e instanceof SsrfBlockedError,
        'CRITICAL P0-1 NON-HTTP(S) BYPASS: JS blob: navigation bypassed enforceLandedUrlSafe()!',
      );
      const afterBlob = await pLocal.observe();
      assert.equal(afterBlob.world.url, 'about:blank', `Post-blob SSRF block did not clear to about:blank (got ${afterBlob.world.url})`);
      assert.equal(afterBlob.view1d.text.includes('BLOB_REDIRECT_SECRET_99'), false, 'blob: redirect content leaked!');
    } finally {
      await pLocal.close();
    }
  });
});
