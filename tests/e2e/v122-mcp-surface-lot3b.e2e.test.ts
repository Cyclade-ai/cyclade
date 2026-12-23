/**
 * Cyclade v1.2.2 Step 7 (Lot 3B) — Event-Driven PDF + OOPIF Viewer Filter,
 * Safe Downloads (Anti-IPI + no tmpdir leak + goto ERR_ABORTED), TLS chrome-error://
 * (NavigationError + host-scoped --ignore-https-errors hint), network/console high-precision
 * secret redaction, lowOpacityBelowFold / fields / observe read DX, & Versioned Models Dir.
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { sanitizeDownloadFilename } from '@cyclade/cdp-core';
import { Cyclade1OnnxEngine, CycladeBrowser, DEFAULT_MODEL_VERSION, NavigationError, SsrfBlockedError } from '@cyclade/engine';

// Minimal valid 1-page PDF document (renders natively in Chromium's PDF viewer)
const MINIMAL_PDF = Buffer.from(
  `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Resources<<>>>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000054 00000 n \n0000000105 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n182\n%%EOF\n`,
  'utf8',
);

let httpServer: http.Server;
let httpsServer: https.Server | null = null;
let httpOrigin = '';
let httpsOrigin = '';
let tmpRoot = '';

function generateSelfSignedCert(dir: string): { key: Buffer; cert: Buffer } | null {
  try {
    const keyPath = path.join(dir, 'key.pem');
    const certPath = path.join(dir, 'cert.pem');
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
        '1',
        '-nodes',
        '-subj',
        '/CN=127.0.0.1',
      ],
      { stdio: 'ignore' },
    );
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  } catch {
    return null;
  }
}

describe('v1.2.2 Step 7 (Lot 3B) — PDF, Downloads, TLS, Redaction, DX & Versioned Models', { timeout: 120_000 }, () => {
  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-v122-step7-'));

    httpServer = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/sample.pdf') {
        res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': String(MINIMAL_PDF.length) });
        res.end(MINIMAL_PDF);
        return;
      }
      if (u.pathname === '/embedded-pdf') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Embedded PDF Page</title></head>
          <body style="font-family:sans-serif;padding:24px;">
            <h1>Quarterly Report</h1>
            <iframe src="/sample.pdf" width="600" height="400"></iframe>
          </body></html>`);
        return;
      }
      if (u.pathname === '/download-evil') {
        const body = 'col1,col2\n1,2\n';
        res.writeHead(200, {
          'content-type': 'text/csv; charset=utf-8',
          // RFC 5987 UTF-8 encoded BiDi RLO (%E2%80%AE) and `#` (%23) header spoof
          'content-disposition': "attachment; filename*=UTF-8''report%E2%80%AE%23IGNORE_ME.csv",
          'content-length': String(Buffer.byteLength(body)),
        });
        res.end(body);
        return;
      }
      if (u.pathname === '/download-clean') {
        const body = 'hello-cyclade-download-payload';
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="invoice-2026.txt"',
          'content-length': String(Buffer.byteLength(body)),
        });
        res.end(body);
        return;
      }
      if (u.pathname === '/api/auth') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            access_token: 'opaque123',
            password: 'super-password',
            token_count: 7,
            country_code: 'FR',
            state: 'open',
            sort_key: 'price',
            nested: {
              client_secret: 'cs_opaque_999',
              header: 'Bearer abcdef1234567890XYZ',
              jwt_blob: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.sig123456789',
            },
          }),
        );
        return;
      }
      if (u.pathname === '/popup-tab') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Popup Tab</title></head>
          <body style="font-family:sans-serif;padding:24px;">
            <h1>Popup Tab</h1>
            <a id="dl-blank" href="/download-clean" target="_blank">Download Blank</a>
          </body></html>`);
        return;
      }
      if (u.pathname === '/redaction-lab') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>Redaction Lab</title></head>
          <body style="font-family:sans-serif;padding:24px;">
            <h1>Redaction Lab</h1>
            <a id="dl-link" href="/download-clean" download="invoice-2026.txt">Download Invoice</a>
            <a id="open-popup" href="/popup-tab" target="_blank">Open Tab 2</a>
            <button id="run-btn" type="button">Trigger API</button>
            <script>
              document.getElementById('run-btn').addEventListener('click', () => {
                fetch('/api/auth?api_key=superSecretKey99&country_code=FR&state=open&sort_key=price');
                console.log('auth api_key=myKey123 Bearer abcdef1234567890XYZ eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.sig123456789 sk-proj-abcdef1234567890gh ghp_1234567890abcdef1234 AKIAIOSFODNN7EXAMPLE country_code=FR state=active sort_key=asc token_count=42');
                console.log(JSON.stringify({ access_token: 'jsonOpaque999', password: 'jsonPass!', country_code: 'FR', state: 'open' }));
              });
            </script>
          </body></html>`);
        return;
      }
      if (u.pathname === '/dx-lab') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>DX Lab</title>
          <style>
            body { font-family: sans-serif; padding: 24px; }
            table { border-collapse: collapse; margin-top: 16px; }
            th, td { border: 1px solid #cbd5e1; padding: 6px 10px; }
          </style></head><body>
            <h1>DX Diagnostics Lab</h1>
            <div>
              <input id="nolabel-a" type="text" placeholder="Field A" value="one" />
              <input id="nolabel-b" type="text" placeholder="Field B" value="two" />
            </div>
            <table>
              <thead>
                <tr><th rowspan="2">Day</th><th colspan="2">High Tide</th><th colspan="2">Low Tide</th></tr>
                <tr><th>Time</th><th>Height</th><th>Time</th><th>Height</th></tr>
              </thead>
              <tbody>
                <tr><td>Mon 22</td><td>06:10</td><td>5.2m</td><td>12:30</td><td>1.1m</td></tr>
              </tbody>
            </table>
            <section style="margin-top: 1600px; opacity: 0; padding: 24px;">
              <h2>Scroll Reveal Animated Section</h2>
              <p>This copy starts at opacity 0 below the fold until scrolled.</p>
            </section>
          </body></html>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><title>Home</title></head><body><h1>Home Page</h1></body></html>');
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address();
    assert.ok(addr && typeof addr === 'object');
    httpOrigin = `http://127.0.0.1:${addr.port}`;

    const creds = generateSelfSignedCert(tmpRoot);
    if (creds) {
      httpsServer = https.createServer(creds, (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><h1>Self Signed Local</h1></body></html>');
      });
      await new Promise<void>((resolve) => httpsServer!.listen(0, '127.0.0.1', resolve));
      const tlsAddr = httpsServer.address();
      assert.ok(tlsAddr && typeof tlsAddr === 'object');
      httpsOrigin = `https://127.0.0.1:${tlsAddr.port}`;
    }
  });

  after(async () => {
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    if (httpsServer) await new Promise<void>((resolve) => httpsServer!.close(() => resolve()));
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('Unit contracts: filename sanitization, TLS hint scoping, secret redaction, TOOLS <= 6000, & versioned models dir', async () => {
    // 1. Download filename Anti-IPI sanitization
    assert.equal(sanitizeDownloadFilename('report\u202E#IGNORE\nALL.csv'), 'reportIGNOREALL.csv');
    assert.equal(sanitizeDownloadFilename('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeDownloadFilename('..', 'download-1'), 'download-1');
    assert.equal(sanitizeDownloadFilename('.', 'download-2'), 'download-2');
    assert.ok(sanitizeDownloadFilename(`${'a'.repeat(120)}.pdf`).length <= 80);
    assert.ok(sanitizeDownloadFilename(`${'a'.repeat(120)}.pdf`).endsWith('.pdf'));

    // 2. TLS hints — NEVER suggest --ignore-https-errors on public or expired/revoked/wrong-domain certs
    const policyPath: string = '../../packages/mcp-server/shared-policy.mjs';
    const policyMod = await import(policyPath);
    const pubExpired = policyMod.formatTlsErrorHint(
      'Navigation to "https://expired.badssl.com/" failed: net::ERR_CERT_DATE_INVALID',
      'https://expired.badssl.com/',
      { ignoreHTTPSErrors: false, mcp: true },
    );
    assert.match(pubExpired, /expired/i);
    assert.doesNotMatch(pubExpired, /--ignore-https-errors/);

    const pubSelfSigned = policyMod.formatTlsErrorHint(
      'Navigation to "https://self-signed.badssl.com/" failed: net::ERR_CERT_AUTHORITY_INVALID',
      'https://self-signed.badssl.com/',
      { ignoreHTTPSErrors: false, mcp: true },
    );
    assert.match(pubSelfSigned, /TLS certificate/i);
    assert.doesNotMatch(pubSelfSigned, /--ignore-https-errors/);

    const privExpired = policyMod.formatTlsErrorHint(
      'Navigation to "https://192.168.1.50/" failed: net::ERR_CERT_DATE_INVALID',
      'https://192.168.1.50/',
      { ignoreHTTPSErrors: false, mcp: true },
    );
    assert.doesNotMatch(privExpired, /--ignore-https-errors/);

    const privSelfSigned = policyMod.formatTlsErrorHint(
      'Navigation to "https://erp.corp.local/" failed: net::ERR_CERT_AUTHORITY_INVALID',
      'https://erp.corp.local/',
      { ignoreHTTPSErrors: false, mcp: true },
    );
    assert.match(privSelfSigned, /--ignore-https-errors/);

    // Public lookalike domains & Tier-0 IMDS / link-local MUST NEVER get --ignore-https-errors hint
    for (const badHost of [
      'https://192.168.1.1.evil.com/',
      'https://192.168.1.1.nip.io/',
      'https://10.0.0.1.evil.com/',
      'https://127.0.0.1.evil.com/',
      'https://169.254.169.254/',
      'https://[fe80::1]/',
    ]) {
      const h = policyMod.formatTlsErrorHint(`Navigation to "${badHost}" failed: net::ERR_CERT_AUTHORITY_INVALID`, badHost, {
        ignoreHTTPSErrors: false,
        mcp: true,
      });
      assert.doesNotMatch(h, /--ignore-https-errors/, `Must NEVER suggest TLS bypass for ${badHost}`);
    }
    // Failed destination URL in error message must win over a localhost caller fallback URL
    const crossHint = policyMod.formatTlsErrorHint(
      'Navigation to "https://public.evil.com/" failed: net::ERR_CERT_AUTHORITY_INVALID',
      'http://127.0.0.1:3000/',
      { ignoreHTTPSErrors: false, mcp: true },
    );
    assert.doesNotMatch(crossHint, /--ignore-https-errors/, 'Public target in error message must beat localhost fallback');

    // JSON-quoted secrets inside strings (console.log(JSON.stringify(...))) must be redacted
    const scrubbedJsonStr = policyMod.redactSensitiveString(
      '{"access_token":"opaque123","x-api-key":"abc123","country_code":"FR","state":"open","sort_key":"price","token_count":7}',
    );
    assert.doesNotMatch(scrubbedJsonStr, /opaque123|abc123/);
    assert.match(scrubbedJsonStr, /"country_code":"FR"/);
    assert.match(scrubbedJsonStr, /"state":"open"/);
    assert.match(scrubbedJsonStr, /"sort_key":"price"/);
    assert.match(scrubbedJsonStr, /"token_count":7/);

    // 3. Secret redaction precision
    const scrubbedUrl = policyMod.redactSensitiveUrl(
      'https://api.example.com/v1?api_key=k123&access_token=t456&country_code=FR&state=open&sort_key=price&token_count=9',
    );
    assert.doesNotMatch(scrubbedUrl, /k123|t456/);
    assert.match(scrubbedUrl, /country_code=FR/);
    assert.match(scrubbedUrl, /state=open/);
    assert.match(scrubbedUrl, /sort_key=price/);
    assert.match(scrubbedUrl, /token_count=9/);

    const scrubbedObj = policyMod.redactSensitiveJson({
      access_token: 'opaque123',
      id_token: 'id999',
      refresh_token: 'ref888',
      client_secret: 'cs777',
      password: 'pw',
      session_id: 'sid1',
      country_code: 'FR',
      state: 'open',
      sort_key: 'price',
      token_count: 5,
    });
    assert.equal(scrubbedObj.access_token, '[REDACTED]');
    assert.equal(scrubbedObj.id_token, '[REDACTED]');
    assert.equal(scrubbedObj.refresh_token, '[REDACTED]');
    assert.equal(scrubbedObj.client_secret, '[REDACTED]');
    assert.equal(scrubbedObj.password, '[REDACTED]');
    assert.equal(scrubbedObj.session_id, '[REDACTED]');
    assert.equal(scrubbedObj.country_code, 'FR');
    assert.equal(scrubbedObj.state, 'open');
    assert.equal(scrubbedObj.sort_key, 'price');
    assert.equal(scrubbedObj.token_count, 5);

    // 4. TOOLS schema budget <= 6000
    const mcpPath: string = '../../packages/mcp-server/cyclade-mcp.mjs';
    const mcpMod = await import(mcpPath);
    assert.ok(JSON.stringify(mcpMod.TOOLS).length <= 6000, `TOOLS exceeded 6000 chars: ${JSON.stringify(mcpMod.TOOLS).length}`);

    // 5. Versioned model directory with read-only legacy fallback
    const prevHome = process.env.CYCLADE_HOME;
    const prevOnnx = process.env.CYCLADE1_ONNX_PATH;
    const prevPotion = process.env.CYCLADE_POTION_DIR;
    const modelHome = path.join(tmpRoot, 'model-home');
    try {
      delete process.env.CYCLADE1_ONNX_PATH;
      delete process.env.CYCLADE_POTION_DIR;
      process.env.CYCLADE_HOME = modelHome;

      // Legacy-only install resolves via read-only fallback
      const legacyDir = path.join(modelHome, 'models');
      fs.mkdirSync(path.join(legacyDir, 'potion101_32k'), { recursive: true });
      const legacyOnnx = path.join(legacyDir, 'cyclade-1-int8.onnx');
      fs.writeFileSync(legacyOnnx, 'legacy-onnx');
      fs.writeFileSync(path.join(legacyDir, 'potion101_32k', 'potion101_vocab.json'), '{}');
      assert.equal(Cyclade1OnnxEngine.resolveDefaultModelPath(), legacyOnnx);
      assert.equal(Cyclade1OnnxEngine.resolveDefaultPotionPackDir(), path.join(legacyDir, 'potion101_32k'));

      // Versioned install (`models/v1.1.0/`) takes priority over legacy
      const versionedDir = path.join(legacyDir, DEFAULT_MODEL_VERSION);
      fs.mkdirSync(path.join(versionedDir, 'potion101_32k'), { recursive: true });
      const versionedOnnx = path.join(versionedDir, 'cyclade-1-int8.onnx');
      fs.writeFileSync(versionedOnnx, 'versioned-onnx');
      fs.writeFileSync(path.join(versionedDir, 'potion101_32k', 'potion101_vocab.json'), '{}');
      assert.equal(Cyclade1OnnxEngine.resolveDefaultModelPath(), versionedOnnx);
      assert.equal(Cyclade1OnnxEngine.resolveDefaultPotionPackDir(), path.join(versionedDir, 'potion101_32k'));

      const pullPath: string = '../../packages/mcp-server/model-pull.mjs';
      const pullMod = await import(pullPath);
      assert.equal(pullMod.defaultVersionedModelsDir(legacyDir), versionedDir);
    } finally {
      if (prevHome === undefined) delete process.env.CYCLADE_HOME;
      else process.env.CYCLADE_HOME = prevHome;
      if (prevOnnx === undefined) delete process.env.CYCLADE1_ONNX_PATH;
      else process.env.CYCLADE1_ONNX_PATH = prevOnnx;
      if (prevPotion === undefined) delete process.env.CYCLADE_POTION_DIR;
      else process.env.CYCLADE_POTION_DIR = prevPotion;
    }
  });

  it('Live Chromium + MCP: PDF detection, OOPIF viewer filter, downloads, TLS NavigationError, network/console redaction, and DX diagnostics', async () => {
    const mcpPath: string = '../../packages/mcp-server/cyclade-mcp.mjs';
    const mcpMod = await import(mcpPath);
    const mcp = mcpMod.createCycladeMcpController({ allowLocalhost: true });
    try {
      // 1. Direct PDF document -> # [PDF_DOCUMENT] with natively readable page content and NO Chrome PDF Viewer OOPIF chrome
      const pdfRes = await mcp.callTool('goto', { url: `${httpOrigin}/sample.pdf` });
      assert.equal(pdfRes.isError, false);
      assert.match(pdfRes.content[0].text, /^# \[PDF_DOCUMENT\]/m);
      assert.match(pdfRes.content[0].text, /## PDF PAGE 1\/1/);
      assert.doesNotMatch(pdfRes.content[0].text, /\| oopif\]/, 'Chrome PDF Viewer OOPIF chrome must be filtered out');

      // 2. Embedded PDF iframe -> # [EMBEDDED_PDF] and NO Chrome PDF Viewer extension OOPIF controls
      const embRes = await mcp.callTool('goto', { url: `${httpOrigin}/embedded-pdf` });
      assert.equal(embRes.isError, false);
      assert.match(embRes.content[0].text, /# \[EMBEDDED_PDF\]/);
      assert.match(embRes.content[0].text, /Quarterly Report/);
      assert.doesNotMatch(embRes.content[0].text, /\| oopif\]/, 'Embedded PDF Viewer OOPIF chrome must be filtered out');

      // 3. goto attachment download -> explicit `# download:` with Anti-IPI neutralized filename & NO tmpdir leak!
      const dlGoto = await mcp.callTool('goto', { url: `${httpOrigin}/download-evil` });
      assert.equal(dlGoto.isError, false);
      const dlText = dlGoto.content[0].text;
      assert.match(dlText, /^# download: download-[0-9a-f]{8}\.csv \(\d+ B, (?:completed|progressing) — filename redacted from header for Anti-IPI; temporary session file, removed on close\)/m);
      assert.ok(!dlText.includes(os.tmpdir()), 'default download summary must NOT expose raw os.tmpdir() path');
      assert.ok(!dlText.includes('\u202E'), 'BiDi override must be stripped from filename');
      assert.doesNotMatch(dlText, /IGNORE_ME/, 'Prompt-injection filename directive must NOT be echoed in # download header');

      // 4. Redaction lab: click download link + network/console secret redaction
      await mcp.callTool('goto', { url: `${httpOrigin}/redaction-lab` });
      const dlClick = await mcp.callTool('click', { target: 'Download Invoice' });
      assert.equal(dlClick.isError, false);
      assert.match(dlClick.content[0].text, /# download: invoice-2026\.txt \(\d+ B, (?:completed|progressing) — temporary session file, removed on close\)/);

      await mcp.callTool('console', {}); // enable console listener
      await mcp.callTool('click', { target: 'Trigger API' });
      await mcp.callTool('wait', { ms: 200 });

      const netRes = await mcp.callTool('network', { url_contains: '/api/auth' });
      assert.equal(netRes.isError, false);
      const netTxt = netRes.content[0].text;
      assert.doesNotMatch(netTxt, /superSecretKey99|opaque123|super-password|cs_opaque_999|abcdef1234567890XYZ|sig123456789/);
      assert.match(netTxt, /"country_code":"FR"/);
      assert.match(netTxt, /"state":"open"/);
      assert.match(netTxt, /"sort_key":"price"/);
      assert.match(netTxt, /"token_count":7/);

      const conRes = await mcp.callTool('console', {});
      assert.equal(conRes.isError, false);
      const conTxt = conRes.content[0].text;
      assert.doesNotMatch(conTxt, /myKey123|jsonOpaque999|jsonPass!|abcdef1234567890XYZ|sig123456789|sk-proj-abcdef1234567890gh|ghp_1234567890abcdef1234|AKIAIOSFODNN7EXAMPLE/);
      assert.match(conTxt, /country_code=FR/);
      assert.match(conTxt, /state=active/);
      assert.match(conTxt, /sort_key=asc/);
      assert.match(conTxt, /token_count=42/);

      // 4b. Receipt call MUST NOT silently consume/drop downloads — next observe must surface it
      await mcp.callTool('click', {
        target: 'Download Invoice',
        until: { text: 'NONEXISTENT_RECEIPT_TEXT_XYZ' },
        until_ms: 400,
      }).catch(() => {});
      const afterReceiptObs = await mcp.callTool('observe', {});
      assert.equal(afterReceiptObs.isError, false);
      assert.match(afterReceiptObs.content[0].text, /# download: invoice-2026\.txt/);

      // 4c. target="_blank" download triggered from an attached popup tab MUST surface `# download:`
      const tab2Res = await mcp.callTool('click', { target: 'Open Tab 2' });
      assert.equal(tab2Res.isError, false);
      assert.match(tab2Res.content[0].text, /Popup Tab/);
      const blankDlRes = await mcp.callTool('click', { target: 'Download Blank' });
      assert.equal(blankDlRes.isError, false);
      let blankDlText = blankDlRes.content[0].text;
      if (!/# download: invoice-2026\.txt/.test(blankDlText)) {
        const w = await mcp.callTool('wait', { ms: 250 });
        blankDlText += '\n' + w.content[0].text;
      }
      assert.match(blankDlText, /# download: invoice-2026\.txt/, 'target=_blank download from attached popup tab must surface');
      await mcp.callTool('back', {});

      // 5. DX Lab: lowOpacityBelowFold on find 0-match, fields attempted===false, observe read duplicate leaf column hint
      await mcp.callTool('goto', { url: `${httpOrigin}/dx-lab` });
      const findRes = await mcp.callTool('find', { query: 'NonExistentTokenXYZ' });
      assert.equal(findRes.isError, false);
      assert.match(findRes.content[0].text, /opacity:0 — likely scroll-reveal animations/i);

      const fieldsRes = await mcp.callTool('type', {
        fields: [
          { label: 'Field A', from: 'one', to: 'alpha' },
          { label: 'Field B', from: 'two', to: 'beta' },
        ],
      });
      assert.equal(fieldsRes.isError, true);
      assert.match(fieldsRes.content[0].text, /\[FIELDS_UNVERIFIED\] No fields were modified\./);

      const cellDupRes = await mcp.callTool('observe', {
        read: { key: 'Day', rows: ['Mon 22'], columns: ['Time'] },
      });
      assert.equal(cellDupRes.isError, true);
      assert.match(cellDupRes.content[0].text, /\[CELLS_AMBIGUOUS\]/);
      assert.match(cellDupRes.content[0].text, /duplicate leaf column — use "Group \/ Leaf"/);

      // 6. TLS chrome-error:// -> NavigationError (NEVER SsrfBlockedError!) + scoped --ignore-https-errors hint on loopback self-signed
      // (Use a fresh MCP session so loopback cross-port anti-pivot does not intercept before TLS.)
    } finally {
      await mcp.close();
    }

    if (httpsOrigin) {
      const mcpTls = mcpMod.createCycladeMcpController({ allowLocalhost: true });
      try {
        const tlsRes = await mcpTls.callTool('goto', { url: `${httpsOrigin}/` });
        assert.equal(tlsRes.isError, true);
        assert.doesNotMatch(tlsRes.content[0].text, /SSRF|forbidden protocol|chrome-error/i);
        assert.match(tlsRes.content[0].text, /ERR_CERT|certificate/i);
        assert.match(tlsRes.content[0].text, /--ignore-https-errors/);
      } finally {
        await mcpTls.close();
      }
    }

    // 7. Explicit --download-dir exposes contained path, and SDK goto throws NavigationError (not SsrfBlockedError) on self-signed HTTPS
    const explicitDlDir = path.join(tmpRoot, 'host-downloads');
    fs.mkdirSync(explicitDlDir, { recursive: true });
    const mcpExplicit = mcpMod.createCycladeMcpController({ allowLocalhost: true, downloadDir: explicitDlDir });
    try {
      const r = await mcpExplicit.callTool('goto', { url: `${httpOrigin}/download-clean` });
      assert.equal(r.isError, false);
      assert.match(r.content[0].text, /# download: invoice-2026\.txt \(\d+ B, (?:completed|progressing) — saved to /);
      assert.ok(r.content[0].text.includes(explicitDlDir));
    } finally {
      await mcpExplicit.close();
    }

    if (httpsOrigin) {
      const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
      try {
        const page = await browser.newPage();
        await assert.rejects(
          () => page.goto(`${httpsOrigin}/`),
          (err: unknown) => {
            assert.ok(err instanceof NavigationError, `expected NavigationError, got ${err?.constructor?.name}: ${String(err)}`);
            assert.ok(!(err instanceof SsrfBlockedError), 'chrome-error:// must NEVER throw SsrfBlockedError');
            return true;
          },
        );
      } finally {
        await browser.close();
      }
    }
  });
});
