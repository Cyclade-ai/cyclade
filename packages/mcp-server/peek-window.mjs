/**
 * CYCLADE PEEK & COMMIT GATE WINDOW — Zero Electron.
 *
 * Security invariants:
 *   1. 256-bit CSPRNG auth token is NEVER placed in Chrome `--app=` CLI arguments or URL query
 *      strings (uses a one-time `0o600` bootstrap HTML inside a `0o700` temp directory that POSTs
 *      the token to `/auth` to receive an `HttpOnly; SameSite=Strict` session cookie, then deletes
 *      the bootstrap file immediately).
 *   2. Dedicated isolated `--user-data-dir` prevents desktop Chrome from hijacking `--app` and
 *      exiting immediately.
 *   3. WebSocket upgrade enforces strict `Origin` matching + `crypto.timingSafeEqual` cookie auth.
 *   4. Strict CSP (per-response nonce), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`.
 *   5. In `commit_gate` mode, ONLY explicit `approve` / `reject` messages are accepted (`done` is
 *      ignored/rejected), and the approval banner lives strictly outside any third-party site DOM.
 *   6. Supports `AbortSignal` so an outer MCP timeout immediately tears down the Peek server and
 *      rejects approval (`approved: false`), eliminating late-approval background commit races.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { WebSocketServer } from 'ws';

const ACTIVE_PEEK_HANDLES = new Set();

function safeChmodSync(targetPath, mode) {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(targetPath, mode);
  } catch {
    /* ignore non-POSIX filesystem / SMB / FAT32 errors */
  }
}

function isEdgeBinaryPath(binPath) {
  const base = (String(binPath || '').split(/[\\/]/).pop() || '').toLowerCase();
  return base === 'msedge' || base === 'msedge.exe' || base.startsWith('microsoft-edge') || base.includes('microsoft edge');
}

/** Build Chromium/Edge launch flags for Peek windows (suppresses Edge Startup Boost & background residency). */
export function buildPeekBrowserArgs({ url, userDataDir, windowSize = '1140,800', chromeBinary = '', ignoreHTTPSErrors = false }) {
  const args = [
    `--app=${url}`,
    `--user-data-dir=${userDataDir}`,
    `--window-size=${windowSize}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-mode',
    '--no-service-autorun',
    '--disable-extensions',
    '--disable-sync',
  ];
  if (isEdgeBinaryPath(chromeBinary)) {
    args.push('--disable-features=msEdgeSidebarV2,EdgeCollections,msEdgeOnRamp');
  }
  if (ignoreHTTPSErrors) {
    args.push('--ignore-certificate-errors');
  }
  return args;
}

/** Terminate a spawned Peek browser process tree across POSIX (`-pid`) and Windows (`taskkill /PID /T /F`). */
export function killChildTree(child, signal = 'SIGKILL', opts = {}) {
  if (!child || !child.pid) return;
  if (child.exitCode !== null && child.exitCode !== undefined) return;
  const platform = opts.platform || process.platform;
  if (platform === 'win32') {
    const runSync = typeof opts.spawnSyncImpl === 'function' ? opts.spawnSyncImpl : spawnSync;
    try {
      runSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 4_000,
      });
      return;
    } catch {
      /* fall through to direct child.kill() */
    }
  } else {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      /* fall through to direct PID kill */
    }
  }
  try {
    child.kill(signal);
  } catch {
    /* ignore */
  }
}

function rmDirRobustSync(dirPath) {
  if (!dirPath) return;
  const isWin = process.platform === 'win32';
  try {
    fs.rmSync(dirPath, {
      recursive: true,
      force: true,
      maxRetries: isWin ? 12 : 4,
      retryDelay: isWin ? 80 : 25,
    });
  } catch {
    /* ignore */
  }
}

/** Synchronously terminates all active Peek Chrome windows and cleans up temp directories (for SIGTERM/SIGINT/SIGHUP). */
export function killAllPeekSessionsSync() {
  for (const handle of [...ACTIVE_PEEK_HANDLES]) {
    try { handle.killSync(); } catch {}
  }
  ACTIVE_PEEK_HANDLES.clear();
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a ?? ''), 'utf8');
  const bb = Buffer.from(String(b ?? ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function renderBootstrapHtml(authUrl, oneTimeToken) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Cyclade — Initializing…</title></head>
<body>
<form id="f" method="POST" action="${escapeHtml(authUrl)}">
  <input type="hidden" name="token" value="${escapeHtml(oneTimeToken)}" />
</form>
<script>document.getElementById('f').submit();</script>
</body>
</html>`;
}

function renderPeekHtml(nonce, opts) {
  const isCommitGate = opts.mode === 'commit_gate';
  const isDialogGate = opts.mode === 'dialog_gate';
  const isApprovalGate = isCommitGate || isDialogGate;
  const safeReason = escapeHtml(opts.reason || 'Human verification / login / Commit Gate');
  const safeDetail = escapeHtml(opts.detail || '');
  const badgeText = isDialogGate
    ? 'Cyclade Dialog Gate · Approval Required'
    : isCommitGate
      ? 'Cyclade Commit Gate · Approval Required'
      : 'Cyclade Peek · Live CDP Takeover';

  const buttonsHtml = isDialogGate
    ? `<button id="reject" class="btn-secondary">Cancel / Dismiss</button>
       <button id="approve" class="btn-magenta">Accept / OK</button>`
    : isCommitGate
      ? `<button id="reject" class="btn-secondary">Block</button>
         <button id="approve" class="btn-magenta">Approve Action</button>`
      : `<button id="done" class="btn-magenta">Done — Resume Agent</button>`;

  const safeDialogType = escapeHtml(opts.dialogType === 'prompt' ? 'window.prompt()' : 'window.confirm()');
  const safeDialogMsg = escapeHtml(String(opts.dialogMessage || '').slice(0, 2000));
  const safeDefaultPrompt = escapeHtml(String(opts.defaultPrompt || '').slice(0, 512));
  const isPromptDialog = isDialogGate && opts.dialogType === 'prompt';
  const mainHtml = isDialogGate
    ? `<section class="dialog-card" role="dialog" aria-modal="true">
         <div class="dialog-kind">${safeDialogType}</div>
         <blockquote class="dialog-msg">${safeDialogMsg || '(empty dialog message)'}</blockquote>
         ${isPromptDialog ? `<label class="prompt-label" for="promptInput">Response text (optional — never pre-submitted automatically)</label><input id="promptInput" class="prompt-input" type="text" value="" placeholder="${safeDefaultPrompt}" autocomplete="off" />` : ''}
         <p class="dialog-note">Native browser dialog intercepted outside page DOM. Closing this window cancels the dialog.</p>
       </section>`
    : `<canvas id="view" width="1280" height="800" tabindex="0"></canvas>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${isDialogGate ? 'Cyclade — Dialog Gate' : isCommitGate ? 'Cyclade — Commit Gate' : 'Cyclade — Live Peek'}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { background: #f8fafc; color: #0f172a; font-family: "Schibsted Grotesk", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; height: 100vh; display: flex; flex-direction: column; overflow: hidden; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 12px 18px; background: #ffffff; border-bottom: 1px solid #e2e8f0; box-shadow: 0 1px 3px rgba(15,23,42,.04); }
  .meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .badge { font-size: 11px; letter-spacing: .07em; text-transform: uppercase; color: #D4136E; font-weight: 700; }
  .reason { font-size: 14px; font-weight: 600; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .detail { font-size: 12px; color: #475569; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .actions { display: flex; gap: 8px; flex-shrink: 0; }
  button { border: 0; border-radius: 8px; padding: 9px 16px; font-weight: 600; font-size: 13px; cursor: pointer; transition: filter .12s ease; }
  button:hover { filter: brightness(0.94); }
  .btn-magenta { background: #D4136E; color: #ffffff; }
  .btn-secondary { background: #e2e8f0; color: #0f172a; }
  main { flex: 1; display: flex; align-items: center; justify-content: center; padding: 18px; overflow: auto; background: #f1f5f9; }
  canvas { max-width: 100%; max-height: 100%; border-radius: 10px; border: 1px solid #cbd5e1; background: #ffffff; cursor: crosshair; outline: none; box-shadow: 0 10px 30px rgba(15,23,42,.08); }
  .dialog-card { max-width: 620px; width: 100%; background: #ffffff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 24px; box-shadow: 0 10px 30px rgba(15,23,42,.08); display: flex; flex-direction: column; gap: 14px; }
  .dialog-kind { font-size: 12px; font-weight: 700; letter-spacing: .04em; color: #D4136E; text-transform: uppercase; }
  .dialog-msg { background: #f8fafc; border-left: 3px solid #D4136E; padding: 14px 16px; border-radius: 6px; font-size: 15px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; color: #0f172a; }
  .prompt-label { font-size: 12px; font-weight: 600; color: #334155; }
  .prompt-input { width: 100%; padding: 10px 12px; border: 1px solid #cbd5e1; border-radius: 8px; font-size: 14px; color: #0f172a; }
  .dialog-note { font-size: 12px; color: #64748b; }
</style>
</head>
<body>
<header>
  <div class="meta">
    <span class="badge">${badgeText}</span>
    <span class="reason">${safeReason}</span>
    ${safeDetail ? `<span class="detail">${safeDetail}</span>` : ''}
  </div>
  <div class="actions">
    ${buttonsHtml}
  </div>
</header>
<main>
  ${mainHtml}
</main>
<script nonce="${escapeHtml(nonce)}">
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws');
  const canvas = document.getElementById('view');
  if (canvas) {
    const ctx = canvas.getContext('2d');
    let metaW = 1280, metaH = 800;

    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'frame' && msg.data) {
        const img = new Image();
        img.onload = () => {
          if (msg.deviceWidth && msg.deviceHeight) { metaW = msg.deviceWidth; metaH = msg.deviceHeight; }
          if (canvas.width !== img.width || canvas.height !== img.height) {
            canvas.width = img.width;
            canvas.height = img.height;
          }
          ctx.drawImage(img, 0, 0);
        };
        img.src = 'data:image/jpeg;base64,' + msg.data;
      }
    };

    function mapCoords(e) {
      const r = canvas.getBoundingClientRect();
      const x = Math.round(((e.clientX - r.left) / Math.max(1, r.width)) * metaW);
      const y = Math.round(((e.clientY - r.top) / Math.max(1, r.height)) * metaH);
      return { x, y };
    }

    canvas.addEventListener('mousedown', (e) => {
      canvas.focus();
      const { x, y } = mapCoords(e);
      ws.send(JSON.stringify({ type: 'mouse', event: 'mousePressed', x, y, button: e.button === 2 ? 'right' : 'left' }));
    });
    canvas.addEventListener('mouseup', (e) => {
      const { x, y } = mapCoords(e);
      ws.send(JSON.stringify({ type: 'mouse', event: 'mouseReleased', x, y, button: e.button === 2 ? 'right' : 'left' }));
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const { x, y } = mapCoords(e);
      ws.send(JSON.stringify({ type: 'wheel', x, y, deltaX: e.deltaX, deltaY: e.deltaY }));
    }, { passive: false });
    canvas.addEventListener('keydown', (e) => {
      e.preventDefault();
      ws.send(JSON.stringify({ type: 'key', key: e.key, code: e.code, keyCode: e.keyCode }));
    });
  }

  const doneBtn = document.getElementById('done');
  if (doneBtn) doneBtn.addEventListener('click', () => { ws.send(JSON.stringify({ type: 'done' })); window.close(); });
  const approveBtn = document.getElementById('approve');
  const promptInput = document.getElementById('promptInput');
  if (approveBtn) approveBtn.addEventListener('click', () => {
    const payload = { type: 'approve' };
    if (promptInput) payload.promptText = String(promptInput.value || '');
    ws.send(JSON.stringify(payload));
    window.close();
  });
  const rejectBtn = document.getElementById('reject');
  if (rejectBtn) rejectBtn.addEventListener('click', () => { ws.send(JSON.stringify({ type: 'reject' })); window.close(); });
</script>
</body>
</html>`;
}

/**
 * Open a native Chrome `--app=<loginUrl>` window on the persistent profile
 * (required for Passkey / Touch ID / Windows Hello / Google SSO).
 */
export async function openNativeLoginWindow({ chromeBinary, userDataDir, url, timeoutMs = 180_000, signal, ignoreHTTPSErrors = false }) {
  if (!chromeBinary) throw new Error('No Chrome/Chromium/Edge binary available for native login mode');
  if (signal?.aborted) return { status: 'aborted', url: url || 'about:blank' };
  const targetUrl = url || 'about:blank';
  return new Promise((resolve) => {
    const child = spawn(
      chromeBinary,
      buildPeekBrowserArgs({
        url: targetUrl,
        userDataDir,
        windowSize: '1120,780',
        chromeBinary,
        ignoreHTTPSErrors: Boolean(ignoreHTTPSErrors),
      }),
      { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: false },
    );
    let settled = false;
    const handle = {
      killSync: () => {
        killChildTree(child, 'SIGKILL');
        finish('aborted');
      },
    };
    const onAbort = () => handle.killSync();
    const finish = (status) => {
      if (settled) return;
      settled = true;
      ACTIVE_PEEK_HANDLES.delete(handle);
      signal?.removeEventListener('abort', onAbort);
      clearTimeout(timer);
      resolve({ status, url: targetUrl });
    };
    ACTIVE_PEEK_HANDLES.add(handle);
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      killChildTree(child, 'SIGTERM');
      setTimeout(() => killChildTree(child, 'SIGKILL'), 300).unref?.();
      finish('timeout');
    }, timeoutMs);
    timer.unref?.();
    child.once('exit', () => finish('window_closed'));
    child.once('error', () => finish('launch_error'));
  });
}

/**
 * Open a hardened Peek or Commit Gate session on an active `CdpSession` (zero page reload).
 */
export async function openPeekSession(cdp, opts = {}) {
  const oneTimeToken = crypto.randomBytes(32).toString('hex'); // 256-bit CSPRNG
  const sessionSecret = crypto.randomBytes(32).toString('hex'); // 256-bit CSPRNG cookie
  let tokenConsumed = false;

  const mode = opts.mode || 'screencast';
  const isCommitGate = mode === 'commit_gate';
  const isDialogGate = mode === 'dialog_gate';
  const isApprovalGate = isCommitGate || isDialogGate;
  const reason = opts.reason || 'Human login / 2FA / Commit Gate';
  const detail = opts.detail || '';
  const dialogType = opts.dialogType === 'prompt' ? 'prompt' : 'confirm';
  const dialogMessage = typeof opts.dialogMessage === 'string' ? opts.dialogMessage : '';
  const defaultPrompt = typeof opts.defaultPrompt === 'string' ? opts.defaultPrompt : '';
  const timeoutMs = Math.min(300_000, Math.max(5_000, opts.timeoutMs ?? 120_000));
  const launchChromeApp = opts.launchChromeApp !== false;
  const shouldWaitForDone = opts.waitForDone !== undefined ? Boolean(opts.waitForDone) : isApprovalGate;
  const chromeBinary = typeof opts.chromeBinary === 'string' ? opts.chromeBinary.trim() : '';
  if (launchChromeApp && shouldWaitForDone && !chromeBinary) {
    // Fail closed immediately on headless hosts with no Chrome/Edge binary instead of hanging for 120s.
    return { url: '', status: 'launch_error', approved: false, launchedApp: false };
  }

  const signal = opts.signal;
  if (signal?.aborted) {
    return { url: '', status: 'aborted', approved: false, launchedApp: false };
  }

  const sockets = new Set();
  let settled = false;
  let resolveDone;
  const donePromise = new Promise((r) => {
    resolveDone = (val) => {
      if (settled) return;
      settled = true;
      r(val);
    };
  });

  const peekTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-peek-'));
  safeChmodSync(peekTempDir, 0o700);
  const peekProfileDir = path.join(peekTempDir, 'profile');
  const launchHtmlPath = path.join(peekTempDir, 'launch.html');

  const securityHeaders = (port, nonce) => ({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src ws://127.0.0.1:${port}; frame-ancestors 'none'`,
  });

  let serverPort = 0;

  const server = http.createServer((req, res) => {
    let u;
    try {
      u = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      res.end('Bad Request');
      return;
    }

    if (req.method === 'POST' && u.pathname === '/auth') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk.toString('utf8');
        if (body.length > 4096) req.destroy();
      });
      req.on('end', () => {
        const params = new URLSearchParams(body);
        const submitted = params.get('token') || '';
        if (tokenConsumed || !timingSafeEqualStr(submitted, oneTimeToken)) {
          res.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
          res.end('Forbidden');
          return;
        }
        tokenConsumed = true;
        try { fs.rmSync(launchHtmlPath, { force: true }); } catch {}
        res.writeHead(303, {
          location: '/',
          'set-cookie': `cyclade_peek=${sessionSecret}; HttpOnly; SameSite=Strict; Path=/`,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        res.end();
      });
      return;
    }

    if (req.method === 'GET' && u.pathname === '/') {
      const cookies = parseCookies(req.headers.cookie);
      if (!timingSafeEqualStr(cookies.cyclade_peek, sessionSecret)) {
        res.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
        res.end('Forbidden');
        return;
      }
      const nonce = crypto.randomBytes(16).toString('base64');
      res.writeHead(200, securityHeaders(serverPort, nonce));
      res.end(renderPeekHtml(nonce, { mode, reason, detail, dialogType, dialogMessage, defaultPrompt }));
      return;
    }

    res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    res.end('Not found');
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    let u;
    try {
      u = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      socket.destroy();
      return;
    }
    const expectedOrigin = `http://127.0.0.1:${serverPort}`;
    const cookies = parseCookies(req.headers.cookie);
    if (
      u.pathname !== '/ws' ||
      req.headers.origin !== expectedOrigin ||
      !timingSafeEqualStr(cookies.cyclade_peek, sessionSecret)
    ) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      ws.on('close', () => sockets.delete(ws));
      ws.on('message', async (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'done') {
            // SECURITY: In commit_gate / dialog_gate mode, `done` MUST NOT approve an irreversible action.
            if (!isApprovalGate) resolveDone({ status: 'user_done', approved: true });
            return;
          }
          if (msg.type === 'approve') {
            const promptText =
              isDialogGate && dialogType === 'prompt' && typeof msg.promptText === 'string'
                ? msg.promptText.slice(0, 4096)
                : undefined;
            resolveDone({ status: 'approved', approved: true, ...(promptText !== undefined ? { promptText } : {}) });
            return;
          }
          if (msg.type === 'reject') { resolveDone({ status: 'rejected', approved: false }); return; }
          if (isDialogGate) return;
          if (msg.type === 'mouse') {
            await cdp.send('Input.dispatchMouseEvent', {
              type: msg.event,
              x: Number(msg.x) || 0,
              y: Number(msg.y) || 0,
              button: msg.button || 'left',
              clickCount: 1,
            }).catch(() => {});
          } else if (msg.type === 'wheel') {
            await cdp.send('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: Number(msg.x) || 0,
              y: Number(msg.y) || 0,
              deltaX: Number(msg.deltaX) || 0,
              deltaY: Number(msg.deltaY) || 0,
            }).catch(() => {});
          } else if (msg.type === 'key') {
            const text = typeof msg.key === 'string' && msg.key.length === 1 ? msg.key : undefined;
            await cdp.send('Input.dispatchKeyEvent', {
              type: 'keyDown',
              key: msg.key,
              code: msg.code,
              windowsVirtualKeyCode: Number(msg.keyCode) || 0,
              ...(text ? { text } : {}),
            }).catch(() => {});
            await cdp.send('Input.dispatchKeyEvent', {
              type: 'keyUp',
              key: msg.key,
              code: msg.code,
              windowsVirtualKeyCode: Number(msg.keyCode) || 0,
            }).catch(() => {});
          }
        } catch {}
      });
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  serverPort = addr.port;
  const baseUrl = `http://127.0.0.1:${serverPort}/`;
  const authUrl = `http://127.0.0.1:${serverPort}/auth`;
  fs.writeFileSync(launchHtmlPath, renderBootstrapHtml(authUrl, oneTimeToken), { encoding: 'utf8', mode: 0o600 });
  safeChmodSync(launchHtmlPath, 0o600);

  const unsub = !isDialogGate && typeof cdp?.onEvent === 'function'
    ? cdp.onEvent((method, params) => {
        if (method !== 'Page.screencastFrame' || !params) return;
        const p = params;
        const payload = JSON.stringify({
          type: 'frame',
          data: p.data,
          deviceWidth: p.metadata?.deviceWidth || 1280,
          deviceHeight: p.metadata?.deviceHeight || 800,
        });
        for (const ws of sockets) {
          if (ws.readyState === 1) ws.send(payload);
        }
        cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {});
      })
    : () => {};

  if (!isDialogGate && typeof cdp?.send === 'function') {
    await cdp.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 74,
      maxWidth: 1280,
      maxHeight: 800,
    }).catch(() => {});
  }

  let child = null;
  let spawnFailed = false;
  if (launchChromeApp && chromeBinary) {
    try {
      fs.mkdirSync(peekProfileDir, { recursive: true, mode: 0o700 });
      child = spawn(
        chromeBinary,
        buildPeekBrowserArgs({
          url: pathToFileURL(launchHtmlPath).href,
          userDataDir: peekProfileDir,
          windowSize: isDialogGate ? '720,420' : '1140,800',
          chromeBinary,
          ignoreHTTPSErrors: false,
        }),
        { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: false },
      );
      child.once('error', () => resolveDone({ status: 'launch_error', approved: false }));
      child.once('exit', () => resolveDone({ status: 'window_closed', approved: !isApprovalGate }));
    } catch {
      child = null;
      spawnFailed = true;
    }
  }

  let closed = false;
  const onAbort = () => resolveDone({ status: 'aborted', approved: false });
  signal?.addEventListener('abort', onAbort, { once: true });

  const killSync = () => {
    resolveDone({ status: 'aborted', approved: false });
    try { unsub(); } catch {}
    for (const ws of sockets) {
      try { ws.terminate(); } catch {}
    }
    sockets.clear();
    try { wss.close(); } catch {}
    try { server.closeAllConnections?.(); } catch {}
    try { server.close(); } catch {}
    if (child && child.exitCode === null && !child.killed) {
      killChildTree(child, 'SIGKILL');
    }
    rmDirRobustSync(peekTempDir);
  };
  const sessionHandle = { killSync };
  ACTIVE_PEEK_HANDLES.add(sessionHandle);

  const close = async () => {
    if (closed) return;
    closed = true;
    ACTIVE_PEEK_HANDLES.delete(sessionHandle);
    signal?.removeEventListener('abort', onAbort);
    try { unsub(); } catch {}
    if (!isDialogGate && typeof cdp?.send === 'function') {
      await cdp.send('Page.stopScreencast', {}).catch(() => {});
    }
    for (const ws of sockets) {
      try { ws.terminate(); } catch {}
    }
    sockets.clear();
    try { wss.close(); } catch {}
    try { server.closeAllConnections?.(); } catch {}
    await new Promise((r) => server.close(() => r()));
    if (child && child.exitCode === null && !child.killed) {
      killChildTree(child, signal?.aborted ? 'SIGKILL' : 'SIGTERM');
      setTimeout(() => { if (child.exitCode === null) killChildTree(child, 'SIGKILL'); }, 300).unref?.();
    }
    rmDirRobustSync(peekTempDir);
    if (fs.existsSync(peekTempDir)) {
      setTimeout(() => rmDirRobustSync(peekTempDir), 400).unref?.();
    }
  };

  if (shouldWaitForDone) {
    if (spawnFailed) {
      await close();
      return { url: baseUrl, status: 'launch_error', approved: false, launchedApp: false };
    }
    let timer;
    const decision = await Promise.race([
      donePromise,
      new Promise((r) => {
        timer = setTimeout(() => r({ status: 'timeout', approved: false }), timeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
    await close();
    return { url: baseUrl, ...decision, launchedApp: Boolean(child) && decision.status !== 'launch_error' };
  }

  const autoTimer = setTimeout(() => { close().catch(() => {}); }, timeoutMs);
  autoTimer.unref?.();
  donePromise.then(() => { clearTimeout(autoTimer); close().catch(() => {}); });

  return { url: baseUrl, authUrl, oneTimeToken, status: 'open', approved: !isApprovalGate, launchedApp: Boolean(child), donePromise, close };
}
