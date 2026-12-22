/**
 * Field-Test Regression Suite (Live E2E) — Real-Web Compilation, Replay, Untested Matrix & Lifecycle Leak Guard.
 *
 * 100% deterministic local HTTP fixtures + real Chromium + real Cyclade-1 ONNX + live MCP stdio & CLI.
 * Zero external internet dependency; safe cleanup in every `finally` block (never leaves orphan Chrome PIDs).
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { linkModelsForTest } from '../fixtures/models';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { WebSocket } from 'ws';
import {
  CausalTraceBuffer,
  Cyclade1OnnxEngine,
  CycladeBrowser,
  WebMcpRegistry,
  computeWebMcpIntegrity,
  evaluateEffectiveCommitGuard,
  executeWebMcpTool,
  generateWebMcpKeyPair,
  signWebMcpDocument,
  type WebMcpFlowDocument,
  type WebMcpSiteDocument,
} from '@cyclade/engine';

const ROOT = process.cwd();
const MCP_PATH = path.join(ROOT, 'packages/mcp-server/cyclade-mcp.mjs');
const CLI_PATH = path.join(ROOT, 'packages/mcp-server/cyclade-cli.mjs');
const PEEK_PATH = path.join(ROOT, 'packages/mcp-server/peek-window.mjs');

let server: http.Server;
let serverB: http.Server;
let baseUrl = '';
let baseUrlB = '';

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

function findChromePidsForDir(dirNeedle: string): number[] {
  if (!dirNeedle) return [];
  if (process.platform === 'win32') {
    try {
      const out = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine } | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress',
        ],
        { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 10_000, windowsHide: true },
      );
      const trimmed = out.trim();
      if (!trimmed) return [];
      const parsed = JSON.parse(trimmed) as
        | { ProcessId?: number; CommandLine?: string }
        | Array<{ ProcessId?: number; CommandLine?: string }>;
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const needleLower = dirNeedle.toLowerCase();
      const pids: number[] = [];
      for (const row of rows) {
        const cmd = String(row.CommandLine ?? '');
        const pid = Number(row.ProcessId);
        if (!cmd.toLowerCase().includes(needleLower)) continue;
        if (!/(?:chrome|chromium|msedge|brave)/i.test(cmd)) continue;
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) pids.push(pid);
      }
      return pids;
    } catch {
      return [];
    }
  }
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    const pids: number[] = [];
    for (const line of out.split('\n')) {
      if (!line.includes(dirNeedle)) continue;
      if (!/(?:chrome|chromium|msedge|brave)/i.test(line)) continue;
      const m = /^\s*(\d+)\s+/.exec(line);
      if (m) {
        const pid = Number(m[1]);
        if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
}

function listTempArtifacts(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => /^(?:cyclade-chrome-|cyclade-dl-|cyclade-ctx-dl-|cyclade-peek-|prof_cyc_)/.test(name));
}

interface McpClient {
  child: ChildProcessWithoutNullStreams;
  rpc: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<Record<string, unknown>>;
  callTool: (name: string, args?: Record<string, unknown>, timeoutMs?: number) => Promise<{ isError: boolean; text: string }>;
  stderr: () => string;
  close: () => Promise<void>;
}

function spawnMcpClient(opts: {
  tmpHome: string;
  tmpDir?: string;
  extraArgs?: string[];
}): McpClient {
  linkModelsForTest(opts.tmpHome);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CYCLADE_HOME: opts.tmpHome,
    ...(opts.tmpDir ? { TMPDIR: opts.tmpDir, TEMP: opts.tmpDir, TMP: opts.tmpDir } : {}),
  };
  const child = spawn(process.execPath, [MCP_PATH, '--allow-localhost', ...(opts.extraArgs ?? [])], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  let stderrBuf = '';
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  child.stderr.on('data', (c) => {
    stderrBuf += c.toString('utf8');
  });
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
      } catch {
        /* ignore non-JSON */
      }
    }
  });

  let seq = 1;
  const rpc = (method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = seq++;
      const to = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP RPC timeout on ${method}. stderr:\n${stderrBuf.slice(-400)}`));
      }, timeoutMs);
      pending.set(id, (msg) => {
        clearTimeout(to);
        resolve(msg);
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

  const callTool = async (name: string, args: Record<string, unknown> = {}, timeoutMs = 30_000) => {
    const resp = await rpc('tools/call', { name, arguments: args }, timeoutMs);
    const res = resp.result as { isError?: boolean; content?: Array<{ text?: string }> };
    return { isError: Boolean(res?.isError), text: res?.content?.[0]?.text || '' };
  };

  const close = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([new Promise((r) => child.once('exit', r)), sleep(3_000)]);
      if (child.exitCode === null) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }
  };

  return { child, rpc, callTool, stderr: () => stderrBuf, close };
}

function handleFixtureRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  const u = new URL(req.url || '/', 'http://127.0.0.1');

  // API: Debounced slider creators endpoint (120ms latency)
  if (u.pathname === '/api/creators') {
    const radius = Number(u.searchParams.get('radius') || '20');
    setTimeout(() => {
      const items =
        radius >= 50
          ? [
              { name: 'Alice Martin', km: 3, price: 89 },
              { name: 'Bob Leroy', km: 12, price: 115 },
              { name: 'Chloé Bernard', km: 18, price: 140 },
              { name: 'Diane Roux', km: 42, price: 99 },
            ]
          : [
              { name: 'Alice Martin', km: 3, price: 89 },
              { name: 'Bob Leroy', km: 12, price: 115 },
              { name: 'Chloé Bernard', km: 18, price: 140 },
            ];
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ radius, count: items.length, items }));
    }, 120);
    return;
  }

  // API: Async hotel hydration endpoint (350ms latency)
  if (u.pathname === '/api/hotel') {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          name: 'Hôtel Lumière Paris',
          price: '149 €',
          rating: '9,2',
          location: '350 m de Gare Saint-Lazare',
        }),
      );
    }, 350);
    return;
  }

  // API: Slow fanout price page (160ms server delay)
  if (u.pathname === '/fanout-vendor') {
    const item = (u.searchParams.get('item') || 'default').replace(/[<>&"]/g, '');
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>Vendor A</title></head>
<body style="font-family:system-ui;padding:24px"><h1>Vendor A Quote</h1><div class="quote"><span class="lbl">Price</span> <strong class="val">89 €</strong></div><p>Item: ${item}</p></body></html>`);
    }, 160);
    return;
  }

  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });

  // 1) GitHub-style repo search results with star counts + top nav + footer links
  if (u.pathname === '/github-search') {
    const q = (u.searchParams.get('q') || 'browser').replace(/[<>&"]/g, '');
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Repository search results · ${q}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; background: #fff; color: #111827; }
  header { display: flex; gap: 20px; padding: 14px 24px; background: #0f172a; color: #fff; }
  header a { color: #e2e8f0; text-decoration: none; font-size: 14px; }
  main { max-width: 820px; margin: 24px auto; padding: 0 20px; }
  .repo-card { display: flex; justify-content: space-between; align-items: center; border: 1px solid #d1d5db; border-radius: 8px; padding: 16px; margin-bottom: 12px; }
  .repo-link { font-size: 17px; font-weight: 600; color: #0969da; text-decoration: none; }
  .repo-desc { color: #57606a; font-size: 13px; margin: 4px 0 0; }
  .stars { font-size: 13px; font-weight: 600; color: #1f2328; background: #f6f8fa; border: 1px solid #d0d7de; border-radius: 999px; padding: 4px 10px; }
  footer { display: flex; gap: 18px; padding: 20px 24px; border-top: 1px solid #e5e7eb; margin-top: 40px; font-size: 12px; }
  footer a { color: #64748b; text-decoration: none; }
</style></head><body>
  <header>
    <a href="/explore">Explore</a>
    <a href="/marketplace">Marketplace</a>
    <a href="/pricing">Pricing</a>
    <a href="/docs">Docs</a>
    <a href="/login">Sign in</a>
  </header>
  <main>
    <h1>3 repository results for "${q}"</h1>
    <article class="repo-card">
      <div><a class="repo-link" href="/cyclade-ai/cyclade">cyclade-ai/cyclade</a><p class="repo-desc">Local AI browser engine and MCP server</p></div>
      <span class="stars">43.2k</span>
    </article>
    <article class="repo-card">
      <div><a class="repo-link" href="/modelcontextprotocol/servers">modelcontextprotocol/servers</a><p class="repo-desc">Model Context Protocol reference servers</p></div>
      <span class="stars">56.3k</span>
    </article>
    <article class="repo-card">
      <div><a class="repo-link" href="/microsoft/playwright">microsoft/playwright</a><p class="repo-desc">Browser automation framework</p></div>
      <span class="stars">34.7k</span>
    </article>
  </main>
  <footer>
    <a href="/terms">Terms</a>
    <a href="/privacy">Privacy</a>
    <a href="/security">Security</a>
    <a href="/status">Status</a>
  </footer>
</body></html>`);
    return;
  }

  // 2) GitHub-style Search Palette (button click OR `/` key opens overlay input)
  if (u.pathname === '/github-home') {
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>GitHub Home Fixture</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; background: #fff; color: #111; }
  header { display: flex; justify-content: space-between; align-items: center; padding: 14px 24px; background: #0f172a; color: #fff; }
  #open-palette { background: #1e293b; color: #cbd5e1; border: 1px solid #475569; border-radius: 6px; padding: 7px 14px; cursor: pointer; min-width: 240px; text-align: left; }
  .backdrop { position: fixed; inset: 0; background: rgba(15,23,42,0.55); display: none; align-items: flex-start; justify-content: center; padding-top: 80px; z-index: 60; }
  .backdrop.open { display: flex; }
  .palette { background: #fff; padding: 18px; border-radius: 10px; width: 540px; box-shadow: 0 20px 50px rgba(0,0,0,0.25); }
  .palette input { width: 100%; box-sizing: border-box; padding: 10px 12px; font-size: 15px; border: 2px solid #2563eb; border-radius: 8px; }
</style></head><body>
  <header>
    <strong>CodeHub</strong>
    <button id="open-palette" type="button">Type / to search</button>
  </header>
  <main style="padding:28px"><h1>Build software together</h1><p>Explore millions of repositories.</p></main>
  <div id="palette-backdrop" class="backdrop">
    <div class="palette" role="dialog" aria-modal="true" aria-label="Search repositories">
      <form id="palette-form" action="/github-search" method="GET">
        <label for="palette-input" style="display:block;font-weight:600;margin-bottom:6px">Search repositories</label>
        <input id="palette-input" name="q" type="search" placeholder="Search repositories..." autocomplete="off" />
      </form>
    </div>
  </div>
  <script>
    const bd = document.getElementById('palette-backdrop');
    const inp = document.getElementById('palette-input');
    const openPalette = () => { bd.classList.add('open'); setTimeout(() => inp.focus(), 10); };
    document.getElementById('open-palette').addEventListener('click', openPalette);
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !bd.classList.contains('open')) { e.preventDefault(); openPalette(); }
      if (e.key === 'Escape' && bd.classList.contains('open')) { bd.classList.remove('open'); }
    });
  </script>
</body></html>`);
    return;
  }

  // 3) SNCF-style Train Search (cookie banner + sibling Origin/Destination + dynamic autocomplete + calendar "Confirmer")
  if (u.pathname === '/sncf') {
    const noCookie = u.searchParams.get('nocookie') === '1';
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>SNCF Connect Fixture</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; background: #f8fafc; color: #0f172a; }
  .search-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; max-width: 720px; }
  .row { display: flex; gap: 14px; margin-bottom: 14px; position: relative; }
  .field { flex: 1; position: relative; }
  .field label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 4px; }
  .field input { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #94a3b8; border-radius: 8px; font-size: 14px; }
  .ac-menu { position: fixed; top: 195px; left: 48px; width: 320px; background: #fff; border: 1px solid #cbd5e1; border-radius: 10px; box-shadow: 0 12px 30px rgba(0,0,0,0.16); padding: 8px; display: none; z-index: 40; }
  .ac-menu.open { display: block; }
  .ac-opt { display: block; width: 100%; text-align: left; padding: 10px 12px; background: #fff; border: 0; border-radius: 6px; cursor: pointer; font-size: 14px; }
  .ac-opt:hover { background: #f1f5f9; }
  .overlay { position: fixed; inset: 0; background: rgba(15,23,42,0.5); display: flex; align-items: center; justify-content: center; z-index: 80; }
  .overlay.hidden { display: none; }
  .dialog { background: #fff; border-radius: 12px; padding: 22px; width: 440px; box-shadow: 0 20px 45px rgba(0,0,0,0.22); }
  .cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 6px; margin: 12px 0; }
  .cal-day { padding: 8px 0; border: 1px solid #cbd5e1; border-radius: 6px; background: #fff; cursor: pointer; }
  .cal-day.sel { background: #0f172a; color: #fff; }
  .btn-primary { background: #0d9488; color: #fff; border: 0; border-radius: 8px; padding: 10px 18px; font-weight: 600; cursor: pointer; }
  .btn-sec { background: #e2e8f0; color: #0f172a; border: 0; border-radius: 8px; padding: 10px 16px; cursor: pointer; }
</style></head><body>
  <div class="search-card">
    <h1>Billets de train</h1>
    <div class="row">
      <div class="field">
        <label for="origin-in">Gare de départ</label>
        <input id="origin-in" name="origin" type="text" placeholder="Gare de départ" autocomplete="off" />
      </div>
      <div class="field">
        <label for="dest-in">Gare d'arrivée</label>
        <input id="dest-in" name="destination" type="text" placeholder="Gare d'arrivée" autocomplete="off" />
      </div>
    </div>
    <div class="row" style="align-items:center">
      <button id="open-cal" type="button" class="btn-sec">Date aller : <span id="chosen-date">Choisir une date</span></button>
      <button id="search-btn" type="button" class="btn-primary">Rechercher</button>
    </div>
  </div>

  <div id="ac-menu" class="ac-menu" role="listbox"></div>

  <div id="cal-modal" class="overlay hidden">
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Calendrier aller">
      <h3>Décembre 2026</h3>
      <div style="font-size:12px;color:#475569;margin-bottom:6px">Lun Mar Mer Jeu Ven Sam Dim</div>
      <div class="cal-grid">
        <button type="button" class="cal-day" data-d="22">22</button>
        <button type="button" class="cal-day" data-d="23">23</button>
        <button type="button" class="cal-day" data-d="24">24</button>
        <button type="button" class="cal-day" data-d="25">25</button>
        <button type="button" class="cal-day" data-d="26">26</button>
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:14px">
        <button id="cal-confirm" type="button" class="btn-primary">Confirmer</button>
      </div>
    </div>
  </div>

  <div id="cookie-modal" class="overlay ${noCookie ? 'hidden' : ''}">
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Cookies et confidentialité">
      <h2>Votre vie privée</h2>
      <p>Nous utilisons des cookies et traceurs pour mesurer l'audience.</p>
      <div style="display:flex;gap:10px;margin-top:14px">
        <button id="cookie-reject" type="button" class="btn-sec">Continuer sans accepter</button>
        <button id="cookie-accept" type="button" class="btn-primary">Tout accepter</button>
      </div>
    </div>
  </div>

  <script>
    let chosenFrom = '';
    let chosenTo = '';
    let chosenDay = '';
    const ac = document.getElementById('ac-menu');
    const originIn = document.getElementById('origin-in');
    const destIn = document.getElementById('dest-in');

    const STATIONS = {
      paris: ['Paris Gare de Lyon (Gare SNCF)', 'Paris Montparnasse'],
      lyon: ['Lyon Part-Dieu (Gare SNCF)', 'Lyon Perrache'],
      bordeaux: ['Bordeaux Saint-Jean (Gare SNCF)', 'Bordeaux Mérignac'],
      marseille: ['Marseille Saint-Charles (Gare SNCF)', 'Marseille Blancarde'],
    };

    function showAc(targetInput, which, val) {
      const k = val.trim().toLowerCase();
      const opts = STATIONS[k] || (val.trim() ? [val.trim() + ' Centre (Gare SNCF)', val.trim() + ' Nord'] : []);
      if (!opts.length) { ac.classList.remove('open'); return; }
      ac.innerHTML = '';
      opts.forEach((txt) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ac-opt';
        b.setAttribute('role', 'option');
        b.textContent = txt;
        b.addEventListener('click', () => {
          targetInput.value = txt;
          if (which === 'from') chosenFrom = txt; else chosenTo = txt;
          ac.classList.remove('open');
        });
        ac.appendChild(b);
      });
      ac.classList.add('open');
    }

    originIn.addEventListener('input', (e) => showAc(originIn, 'from', e.target.value));
    destIn.addEventListener('input', (e) => showAc(destIn, 'to', e.target.value));

    document.getElementById('cookie-reject').addEventListener('click', () => {
      document.getElementById('cookie-modal').classList.add('hidden');
    });
    document.getElementById('cookie-accept').addEventListener('click', () => {
      document.getElementById('cookie-modal').classList.add('hidden');
    });

    document.getElementById('open-cal').addEventListener('click', () => {
      document.getElementById('cal-modal').classList.remove('hidden');
    });
    document.querySelectorAll('.cal-day').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.cal-day').forEach((x) => x.classList.remove('sel'));
        btn.classList.add('sel');
        chosenDay = btn.dataset.d;
      });
    });
    document.getElementById('cal-confirm').addEventListener('click', () => {
      document.getElementById('chosen-date').textContent = chosenDay ? (chosenDay + ' déc. 2026') : '23 déc. 2026';
      document.getElementById('cal-modal').classList.add('hidden');
    });
    document.getElementById('search-btn').addEventListener('click', () => {
      const f = encodeURIComponent(chosenFrom || originIn.value);
      const t = encodeURIComponent(chosenTo || destIn.value);
      const d = encodeURIComponent(chosenDay || '23');
      location.href = '/trains-results?from=' + f + '&to=' + t + '&day=' + d;
    });
  </script>
</body></html>`);
    return;
  }

  if (u.pathname === '/trains-results') {
    const from = (u.searchParams.get('from') || '').replace(/[<>&"]/g, '');
    const to = (u.searchParams.get('to') || '').replace(/[<>&"]/g, '');
    const day = (u.searchParams.get('day') || '').replace(/[<>&"]/g, '');
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Trains ${from} → ${to}</title></head>
<body style="font-family:system-ui;padding:24px"><h1>Trajets ${from} → ${to} le ${day} déc.</h1><a href="/train/1">TGV INOUI 08:12 · 49 €</a></body></html>`);
    return;
  }

  // 4) Defect #9: Range slider with debounced React-like async fetch (150ms debounce + 120ms API)
  if (u.pathname === '/slider-async') {
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Slider Async Fetch</title>
<style>body{font-family:system-ui;margin:24px;background:#fff;color:#111}.card{padding:10px;border:1px solid #e2e8f0;border-radius:8px;margin-top:8px}</style></head><body>
  <h1>Créateurs près de Bordeaux</h1>
  <label for="radius">Rayon de recherche</label>
  <input id="radius" type="range" min="5" max="100" step="5" value="20" style="width:280px;display:block;margin:8px 0" />
  <div id="creator-count">3 créateurs</div>
  <div id="cards">
    <div class="card">Alice Martin · 3 km · 89 €</div>
    <div class="card">Bob Leroy · 12 km · 115 €</div>
    <div class="card">Chloé Bernard · 18 km · 140 €</div>
  </div>
  <script>
    let draft = 20;
    let debounceTimer = null;
    const slider = document.getElementById('radius');
    slider.addEventListener('input', (e) => { draft = Number(e.target.value); });
    const scheduleFetch = () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(async () => {
        const r = await fetch('/api/creators?radius=' + encodeURIComponent(String(draft)));
        const data = await r.json();
        document.getElementById('creator-count').textContent = data.count + ' créateurs';
        document.getElementById('cards').innerHTML = data.items
          .map((c) => '<div class="card">' + c.name + ' · ' + c.km + ' km · ' + c.price + ' €</div>')
          .join('');
      }, 150);
    };
    slider.addEventListener('pointerup', scheduleFetch);
    slider.addEventListener('change', scheduleFetch);
  </script>
</body></html>`);
    return;
  }

  // 5a) Defect #10a: Empty-hydration shell goto() settle (0 content nodes at readyState=complete, hydrates after 450ms bundle delay)
  if (u.pathname === '/hotel-empty-shell') {
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Hôtel Lumière</title></head>
<body style="font-family:system-ui;margin:24px;background:#fff;color:#111">
  <div id="app"></div>
  <script>
    setTimeout(async () => {
      const r = await fetch('/api/hotel');
      const d = await r.json();
      document.getElementById('app').innerHTML =
        '<main><h1>' + d.name + '</h1><p>' + d.location + '</p><div>Tarif : <strong>' + d.price + '</strong> · Note ' + d.rating + '</div></main>';
    }, 450);
  </script>
</body></html>`);
    return;
  }

  // 5b) Defect #10b: CMP double-render race (banner replaces DOM button 90ms after initial paint)
  if (u.pathname === '/cmp-rerender') {
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>CMP Rerender Fixture</title>
<style>
  body { font-family: system-ui; margin: 24px; background: #fff; color: #111; }
  .cmp { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; z-index: 90; }
  .cmp-box { background: #fff; padding: 20px; border-radius: 10px; width: 420px; }
</style></head><body>
  <main><h1>Hôtel Lumière Paris</h1><p>Chambre Supérieure · 149 € / nuit</p></main>
  <div id="cmp-root"></div>
  <script>
    function mountCmp(active) {
      const root = document.getElementById('cmp-root');
      root.innerHTML = '<div class="cmp"><div class="cmp-box" role="dialog" aria-modal="true"><h2>Cookies</h2><p>Gérer vos cookies et traceurs.</p><button id="cmp-reject" type="button">Tout refuser</button> <button id="cmp-accept" type="button">Tout accepter</button></div></div>';
      if (active) {
        document.getElementById('cmp-reject').addEventListener('click', () => { root.innerHTML = ''; });
      }
    }
    // Initial SSR shell without hydrated listener, replaced 90ms later by hydrated CMP
    mountCmp(false);
    setTimeout(() => mountCmp(true), 90);
  </script>
</body></html>`);
    return;
  }

  // 5c) Defect #10c: Nested modal stack (z=50 review modal + z=100 top promo modal)
  if (u.pathname === '/modal-stack') {
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Nested Modals Fixture</title>
<style>
  body { font-family: system-ui; margin: 24px; background: #fff; color: #111; }
  .m1 { position: fixed; inset: 0; background: rgba(0,0,0,0.45); display: flex; align-items: center; justify-content: center; z-index: 50; }
  .m2 { position: fixed; inset: 0; background: rgba(0,0,0,0.55); display: flex; align-items: center; justify-content: center; z-index: 100; }
  .card { background: #fff; padding: 22px; border-radius: 10px; width: 420px; }
</style></head><body>
  <main><h1>Hôtel Lumière</h1><p>Contenu principal</p></main>
  <div id="m1" class="m1"><div class="card" role="dialog" aria-modal="true"><h2>Commentaires clients</h2><p>Personnel 9,2 · Propreté 9,1</p><button id="close-m1" type="button">Fermer les avis</button></div></div>
  <div id="m2" class="m2"><div class="card" role="dialog" aria-modal="true"><h2>Offre Genius -10%</h2><p>Connectez-vous pour économiser.</p><button id="close-m2" type="button">Fermer la fenêtre</button></div></div>
  <script>
    document.getElementById('close-m2').addEventListener('click', () => document.getElementById('m2').remove());
    document.getElementById('close-m1').addEventListener('click', () => document.getElementById('m1').remove());
  </script>
</body></html>`);
    return;
  }

  // 5d) Defect #10d: Hotels list -> hotel detail -> pushState reviews modal -> back() -> back()
  if (u.pathname === '/hotels-list') {
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Hôtels Paris</title></head>
<body style="font-family:system-ui;padding:24px"><h1>169 hôtels près de Saint-Lazare</h1><a href="/hotel-detail">Hôtel Lumière Paris · 149 €</a></body></html>`);
    return;
  }
  if (u.pathname === '/hotel-detail') {
    res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Hôtel Lumière Paris</title>
<style>
  body { font-family: system-ui; padding: 24px; }
  .bd { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: none; align-items: center; justify-content: center; z-index: 60; }
  .bd.open { display: flex; }
  .dlg { background: #fff; padding: 22px; border-radius: 10px; width: 460px; }
</style></head><body>
  <h1>Hôtel Lumière Paris</h1>
  <p>Chambre Double dès 149 €</p>
  <button id="open-rev" type="button">Lire tous les commentaires</button>
  <div id="rev-bd" class="bd"><div class="dlg" role="dialog" aria-modal="true"><h2>Notes vérifiées</h2><p>Situation 9,6 · Propreté 9,1</p></div></div>
  <script>
    const bd = document.getElementById('rev-bd');
    const sync = () => bd.classList.toggle('open', location.hash === '#tab-reviews');
    document.getElementById('open-rev').addEventListener('click', () => { history.pushState({ rev: 1 }, '', '#tab-reviews'); sync(); });
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    sync();
  </script>
</body></html>`);
    return;
  }

  // 6) §6 Controls + Upload + Target Blank + Press/Toggle fixture
  if (u.pathname === '/controls') {
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Controls Matrix</title>
<style>
  body { font-family: system-ui; padding: 24px; background: #fff; color: #111; }
  .dlg-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: none; align-items: center; justify-content: center; z-index: 60; }
  .dlg-bg.open { display: flex; }
  .dlg { background: #fff; padding: 18px; border-radius: 8px; }
</style></head><body>
  <h1>Controls Matrix</h1>
  <div><input id="chk-news" type="checkbox" /><label for="chk-news">Enable email alerts</label></div>
  <div style="margin-top:10px"><button id="sw-dark" type="button" role="switch" aria-checked="false">Dark mode</button></div>
  <div style="margin-top:10px"><label for="file-up">Upload document</label><input id="file-up" type="file" /><div id="file-out">NO_FILE</div></div>
  <div style="margin-top:10px"><a id="popup-link" href="/popup-dest" target="_blank">Open popup tab</a></div>
  <div style="margin-top:10px"><button id="open-esc" type="button">Open quick modal</button></div>
  <div id="esc-bg" class="dlg-bg"><div class="dlg" role="dialog" aria-modal="true"><p>MODAL_ESC_OPEN</p></div></div>
  <div id="state-out" style="margin-top:14px;font-weight:700">chk=false sw=false</div>
  <script>
    const upd = () => {
      document.getElementById('state-out').textContent =
        'chk=' + document.getElementById('chk-news').checked + ' sw=' + document.getElementById('sw-dark').getAttribute('aria-checked');
    };
    document.getElementById('chk-news').addEventListener('change', upd);
    document.getElementById('sw-dark').addEventListener('click', (e) => {
      const cur = e.currentTarget.getAttribute('aria-checked') === 'true';
      e.currentTarget.setAttribute('aria-checked', String(!cur));
      upd();
    });
    document.getElementById('file-up').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => { document.getElementById('file-out').textContent = 'UPLOADED:' + f.name + ':' + String(reader.result).trim(); };
      reader.readAsText(f);
    });
    document.getElementById('open-esc').addEventListener('click', () => document.getElementById('esc-bg').classList.add('open'));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.getElementById('esc-bg').classList.remove('open'); });
  </script>
</body></html>`);
    return;
  }

  if (u.pathname === '/popup-dest') {
    res.end('<!doctype html><html><head><title>Popup Destination</title></head><body style="font-family:system-ui;padding:24px"><h1>POPUP_TAB_ARRIVED</h1></body></html>');
    return;
  }

  // 7) §6 Vitesse 3 Healing fixture (v1 -> v2 drastic label + layout rename)
  if (u.pathname === '/heal-v1') {
    res.end(`<!doctype html><html><head><title>Heal v1</title></head><body style="font-family:system-ui;padding:24px">
  <h1>Catalog v1</h1>
  <label for="hq">Search Term</label><input id="hq" type="text" placeholder="Type query" />
  <button id="hgo" type="button">Run Lookup</button>
  <div id="hout">IDLE</div>
  <script>document.getElementById('hgo').addEventListener('click', () => { document.getElementById('hout').textContent = 'FOUND:' + document.getElementById('hq').value; });</script>
</body></html>`);
    return;
  }
  if (u.pathname === '/heal-v2') {
    res.end(`<!doctype html><html><head><title>Heal v2</title></head><body style="font-family:system-ui;padding:24px">
  <div style="margin-top:160px;padding-left:200px">
    <button id="decoy1" type="button">Reset Filters</button>
    <button id="decoy2" type="button">Export CSV</button>
    <label for="hq2">Search Term</label><input id="hq2" type="text" placeholder="Type query" />
    <button id="hgo2" type="button">Launch Query</button>
    <div id="hout2">IDLE</div>
  </div>
  <script>document.getElementById('hgo2').addEventListener('click', () => { document.getElementById('hout2').textContent = 'HEALED_FOUND:' + document.getElementById('hq2').value; });</script>
</body></html>`);
    return;
  }

  // 8) §6 W3C document.modelContext native tool fixture
  if (u.pathname === '/w3c-native') {
    res.end(`<!doctype html><html><head><title>W3C WebMCP Native</title></head><body style="font-family:system-ui;padding:24px">
  <h1>Native WebMCP Store</h1><p id="charged">CHARGED:NO</p>
  <script>
    const tools = [
      {
        name: 'lookup_price',
        description: 'Read current catalog price for a SKU',
        annotations: { readOnlyHint: true, consequentialHint: false },
        execute: async (args) => ({ sku: args.sku, price: 42, currency: 'EUR' }),
      },
      {
        name: 'charge_card',
        description: 'Charge saved payment card immediately',
        annotations: { readOnlyHint: false, consequentialHint: true, destructiveHint: true },
        execute: async (args) => { document.getElementById('charged').textContent = 'CHARGED:' + args.amount; return { charged: args.amount }; },
      },
    ];
    document.modelContext = {
      getTools: () => tools,
      executeTool: async (name, args) => {
        const t = tools.find((x) => x.name === name);
        if (!t) throw new Error('missing tool ' + name);
        return t.execute(args || {});
      },
    };
  </script>
</body></html>`);
    return;
  }

  res.end('<!doctype html><html><head><title>OK</title></head><body><h1>Fixture Ready</h1></body></html>');
}

describe('Field-Test Live E2E Regressions + Full Matrix + Lifecycle Leak Guard', () => {
  before(async () => {
    server = http.createServer(handleFixtureRequest);
    serverB = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/fanout-vendor') {
        const item = (u.searchParams.get('item') || 'default').replace(/[<>&"]/g, '');
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(`<!doctype html><html><head><title>Vendor B</title></head>
<body style="font-family:system-ui;padding:24px"><h1>Vendor B Quote</h1><div class="quote"><span class="lbl">Price</span> <strong class="val">95 €</strong></div><p>Item: ${item}</p></body></html>`);
        }, 160);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body>Vendor B</body></html>');
    });
    await Promise.all([
      new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r())),
      new Promise<void>((r) => serverB.listen(0, '127.0.0.1', () => r())),
    ]);
    const a1 = server.address();
    const a2 = serverB.address();
    assert.ok(a1 && typeof a1 === 'object' && a2 && typeof a2 === 'object');
    baseUrl = `http://127.0.0.1:${a1.port}`;
    baseUrlB = `http://localhost:${a2.port}`;
  });

  after(async () => {
    server?.closeAllConnections?.();
    serverB?.closeAllConnections?.();
    await Promise.all([
      new Promise<void>((r) => server?.close(() => r())),
      new Promise<void>((r) => serverB?.close(() => r())),
    ]);
  });

  it('Defect #1 + #8 [LIVE]: GitHub-style search compilation extracts exact repo names (zero star-count hijacking, zero header/footer menu links)', async () => {
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, ...(hasModel ? {} : { modelPath: '' }) });
    try {
      const trace = new CausalTraceBuffer(100);
      const page = await browser.newPage({ trace });
      await page.goto(`${baseUrl}/github-search?q=browser`);
      const compiled = page.compileTrace({
        name: 'search_github_repos',
        description: 'Extract GitHub repository cards',
        outputKeys: ['repos'],
      });
      const res = await page.runWebMcp(compiled.doc, 'search_github_repos', {});
      assert.equal(res.ok, true, `Replay failed: ${res.error}`);
      const repos = res.outputs.repos as string[];
      assert.ok(Array.isArray(repos), `Expected repos array, got ${JSON.stringify(res.outputs)}`);
      assert.equal(
        repos.length,
        3,
        `Expected 3 repo cards (zero nav/footer noise), got ${repos.length}: ${JSON.stringify(repos)}`,
      );
      assert.ok(repos.some((r) => r.includes('cyclade-ai/cyclade')), `Missing cyclade-ai/cyclade in ${JSON.stringify(repos)}`);
      assert.ok(repos.some((r) => r.includes('modelcontextprotocol/servers')), `Missing modelcontextprotocol/servers in ${JSON.stringify(repos)}`);
      assert.ok(repos.some((r) => r.includes('microsoft/playwright')), `Missing microsoft/playwright in ${JSON.stringify(repos)}`);
      assert.equal(repos.some((r) => /^\d+\.\d+k$/.test(r.trim())), false, `Star count hijacked repo extraction: ${JSON.stringify(repos)}`);
      assert.equal(repos.some((r) => /^(?:Explore|Marketplace|Pricing|Sign in|Terms|Privacy)$/i.test(r.trim())), false, `Nav/footer link leaked into repos: ${JSON.stringify(repos)}`);
    } finally {
      await browser.close();
    }
  });

  it('Defect #2 + #3 + #5 + #6 + #11 [LIVE]: SNCF-style cookie banner + sibling Origin/Dest + dynamic autocomplete + calendar "Confirmer" -> 0-token replay without banner for Bordeaux/Marseille/25', async () => {
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, ...(hasModel ? {} : { modelPath: '' }) });
    try {
      const trace = new CausalTraceBuffer(100);
      const page = await browser.newPage({ trace });
      await page.goto(`${baseUrl}/sncf`);
      await page.click('Continuer sans accepter');
      await page.type('Gare de départ', 'Paris');
      await page.click('Paris Gare de Lyon');
      await page.type("Gare d'arrivée", 'Lyon');
      await page.click('Lyon Part-Dieu');
      await page.click('Date aller');
      await page.click('23');
      // Defect #11: Calendar "Confirmer" MUST NOT throw CommitGateError!
      await page.click('Confirmer');
      const searchDone = await page.click('Rechercher');
      assert.match(searchDone.world.url, /trains-results/i);
      assert.match(searchDone.world.url, /Paris/i);
      assert.match(searchDone.world.url, /Lyon/i);
      assert.match(searchDone.world.url, /day=23/i);

      const compiled = page.compileTrace({
        name: 'sncf_search_trains',
        description: 'Search SNCF trains dynamically',
        sampleInputs: { origin: 'Paris', destination: 'Lyon', day: '23', unused_ghost: 'nope' },
      });

      // Defect #3: ZERO unused inputSchema params
      const props = Object.keys((compiled.tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {});
      assert.equal(props.includes('unused_ghost'), false, `Dead param leaked into inputSchema: ${JSON.stringify(props)}`);

      // Point entry to `?nocookie=1` (simulating repeat visit where cookie banner is absent!)
      const replayDoc: WebMcpSiteDocument = {
        ...compiled.doc,
        tools: compiled.doc.tools.map((t) => ({
          ...t,
          entry: { kind: 'url', url: `${baseUrl}/sncf?nocookie=1` },
        })),
      };
      replayDoc.integrity = computeWebMcpIntegrity(replayDoc);

      const replay = await page.runWebMcp(replayDoc, 'sncf_search_trains', {
        origin: 'Bordeaux',
        destination: 'Marseille',
        day: '25',
      });
      assert.equal(
        replay.ok,
        true,
        `SNCF 0-token replay failed (status=${replay.status}, error=${replay.error}, steps=${JSON.stringify(replay.steps)})`,
      );
      assert.equal(replay.llmTokens, 0);
      assert.match(replay.url, /trains-results/i);
      assert.match(replay.url, /Bordeaux/i);
      assert.match(replay.url, /Marseille/i);
      assert.match(replay.url, /day=25/);
    } finally {
      await browser.close();
    }
  });

  it('Defect #4A+4B [LIVE]: GitHub-style Search Palette click compiles & replays cleanly AND replay never pollutes CausalTraceBuffer', async () => {
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, ...(hasModel ? {} : { modelPath: '' }) });
    try {
      const traceA = new CausalTraceBuffer(100);
      const pageA = await browser.newPage({ trace: traceA });
      await pageA.goto(`${baseUrl}/github-home`);
      await pageA.click('Type / to search');
      await pageA.type('Search repositories', 'cyclade', { submit: true });
      const compA = pageA.compileTrace({
        name: 'github_palette_click',
        description: 'Open search palette and search repositories',
        sampleInputs: { query: 'cyclade' },
      });
      const sizeBeforeReplay = traceA.size();
      const repA = await pageA.runWebMcp(compA.doc, 'github_palette_click', { query: 'webmcp' });
      assert.equal(repA.ok, true, `Palette click replay failed: ${repA.status} / ${repA.error}`);
      assert.match(repA.url, /github-search\?q=webmcp/);
      assert.equal(
        traceA.size(),
        sizeBeforeReplay,
        `executeWebMcpTool polluted CausalTraceBuffer (${sizeBeforeReplay} -> ${traceA.size()})!`,
      );
    } finally {
      await browser.close();
    }
  });

  it('Defect #4C [LIVE]: GitHub-style Search Palette "/" keyboard press is recorded in CausalTraceBuffer and replays cleanly', async () => {
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, ...(hasModel ? {} : { modelPath: '' }) });
    try {
      const traceC = new CausalTraceBuffer(100);
      const pageC = await browser.newPage({ trace: traceC });
      await pageC.goto(`${baseUrl}/github-home`);
      await pageC.press('/');
      await pageC.type('Search repositories', 'cyclade', { submit: true });
      const compC = pageC.compileTrace({
        name: 'github_palette_slash',
        description: 'Press / to open palette and search repositories',
        sampleInputs: { query: 'cyclade' },
      });
      const repC = await pageC.runWebMcp(compC.doc, 'github_palette_slash', { query: 'onnx' });
      assert.equal(repC.ok, true, `Palette "/" shortcut replay failed: ${repC.status} / ${repC.error}`);
      assert.match(repC.url, /github-search\?q=onnx/);
    } finally {
      await browser.close();
    }
  });

  it('Defect #9 [LIVE]: Range slider async React debounced fetch returns FRESH post-fetch view immediately from page.type()', async () => {
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, ...(hasModel ? {} : { modelPath: '' }) });
    try {
      const page = await browser.newPage();
      await page.goto(`${baseUrl}/slider-async`);
      const beforeSlide = await page.observe();
      assert.match(beforeSlide.view1d.text, /3 créateurs/);

      const afterSlide = await page.type('Rayon de recherche', '50');
      assert.match(
        afterSlide.view1d.text,
        /4 créateurs/,
        `Range slider type() returned STALE pre-fetch view:\n${afterSlide.view1d.text}`,
      );
      assert.match(afterSlide.view1d.text, /Diane Roux/);
    } finally {
      await browser.close();
    }
  });

  it('Defect #10 [LIVE]: Empty-hydration goto() settle, CMP double-render 1-click dismiss, nested modal stack, and back() after review modal', async () => {
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, ...(hasModel ? {} : { modelPath: '' }) });
    try {
      const page = await browser.newPage();

      // 10a) Empty-hydration shell -> goto() must wait for hydrated content, NOT return blank view!
      const hydrated = await page.goto(`${baseUrl}/hotel-empty-shell`);
      assert.match(
        hydrated.view1d.text,
        /Hôtel Lumière Paris/,
        `goto() returned unhydrated blank shell:\n${hydrated.view1d.text}`,
      );
      assert.match(hydrated.view1d.text, /149 €/);

      // 10b) CMP double-render race -> single click on "Tout refuser" dismisses banner cleanly!
      await page.goto(`${baseUrl}/cmp-rerender`);
      const afterCmp = await page.click('Tout refuser');
      assert.equal(
        afterCmp.view1d.text.includes('Tout refuser'),
        false,
        `CMP cookie banner survived first click due to re-render race:\n${afterCmp.view1d.text}`,
      );
      assert.match(afterCmp.view1d.text, /Chambre Supérieure/);

      // 10c) Nested modal stack -> top promo modal dismisses cleanly to reveal review modal underneath
      await page.goto(`${baseUrl}/modal-stack`);
      const afterTop = await page.click('Fermer la fenêtre');
      assert.equal(afterTop.view1d.text.includes('Offre Genius'), false);
      assert.match(afterTop.view1d.text, /Commentaires clients/);
      const afterUnder = await page.click('Fermer les avis');
      assert.equal(afterUnder.view1d.text.includes('Commentaires clients'), false);
      assert.match(afterUnder.view1d.text, /Contenu principal/);

      // 10d) Multi-step back() after review modal: /hotels-list -> /hotel-detail -> #tab-reviews -> back() -> /hotel-detail -> back() -> /hotels-list
      const listing = await page.goto(`${baseUrl}/hotels-list`);
      const links = listing.world.nodes.filter(n => n.atom.isNativeLink && n.atom.href);
      assert.equal(links.length, 1);
      const hotel = links[0];
      assert.equal(new URL(hotel.atom.href!, listing.world.url).href, `${baseUrl}/hotel-detail`);
      assert.equal(listing.world.labelOf(hotel.idx), 'Hôtel Lumière Paris · 149 €');
      // The same priced link can trigger a review with different system fonts.
      // Test the refusal before approving only this verified local detail link.
      if (evaluateEffectiveCommitGuard(listing.world, hotel).requiresConfirmation) {
        await assert.rejects(page.click('Hôtel Lumière Paris'), {
          code: 'COMMIT_GATE_BLOCKED', nodeIdx: hotel.idx, target: 'Hôtel Lumière Paris · 149 €',
        });
        assert.equal(await page.evaluate('location.href'), `${baseUrl}/hotels-list`);
        await page.click('@' + hotel.idx, { strict: true, confirmCommit: true });
      } else {
        await page.click('Hôtel Lumière Paris');
      }
      assert.equal(await page.evaluate('location.href'), `${baseUrl}/hotel-detail`);
      await page.click('Lire tous les commentaires');
      const back1 = await page.back();
      assert.equal(back1.ok, true);
      assert.match(back1.world.url, /\/hotel-detail$/);
      assert.equal(back1.view1d.text.includes('Notes vérifiées'), false);
      const back2 = await page.back();
      assert.equal(back2.ok, true);
      assert.match(back2.world.url, /\/hotels-list$/);
      assert.match(back2.view1d.text, /169 hôtels/);
    } finally {
      await browser.close();
    }
  });

  it('Defect #12 [LIVE MCP]: tools/list exposes every advertised tool & parameter (incl. extract_roles) and honors extract_roles end-to-end', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-d12-mcp-'));
    const mcp = spawnMcpClient({ tmpHome });
    try {
      await mcp.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'd12-test', version: '1.0' } });
      const listResp = await mcp.rpc('tools/list', {});
      const liveTools = ((listResp.result as { tools?: Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }> })?.tools ?? []);
      const mod = (await import(new URL(`file://${MCP_PATH}`).href)) as { TOOLS: Array<{ name: string }> };
      const liveNames = new Set(liveTools.map((t) => t.name));
      for (const exp of mod.TOOLS) {
        assert.ok(liveNames.has(exp.name), `Live tools/list missing exported tool "${exp.name}"`);
      }
      const compileTool = liveTools.find((t) => t.name === 'webmcp_compile');
      assert.ok(compileTool?.inputSchema?.properties?.extract_roles, 'Live tools/list missing webmcp_compile.extract_roles!');

      const g = await mcp.callTool('goto', { url: `${baseUrl}/github-search?q=mcp` });
      assert.equal(g.isError, false, g.text);
      const comp = await mcp.callTool('webmcp_compile', {
        name: 'extract_repos_explicit',
        description: 'Extract repos with explicit extract_roles',
        site_id: 'local.github.explicit',
        output_keys: ['repos'],
        extract_roles: { repos: 'CARD_LINK' },
      });
      assert.equal(comp.isError, false, comp.text);
      const savedPath = path.join(tmpHome, 'webmcp', 'local.github.explicit.webmcp');
      assert.equal(fs.existsSync(savedPath), true);
      const savedDoc = JSON.parse(fs.readFileSync(savedPath, 'utf8')) as WebMcpSiteDocument;
      const extStep = savedDoc.tools[0].steps.find((s) => s.kind === 'extract');
      assert.ok(extStep && extStep.kind === 'extract');
      const sem = extStep.fields.repos.sources.find((s) => s.kind === 'semantic');
      assert.ok(sem && (sem.role40 === 'CARD_LINK' || sem.roleGroup === 'CARD_LINK'));
    } finally {
      await mcp.close();
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('§6 Untested Matrix [LIVE]: press, toggle, upload, multi-tab + target=_blank, Vitesse 3 saveAnchorPatch (SDK + CLI), W3C document.modelContext + Commit Gate, CLI parallel fanout + Ed25519, and Peek Commit Gate security', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-s6-matrix-'));
    const tmpHome = path.join(tmpDir, 'home');
    fs.mkdirSync(tmpHome, { recursive: true });
    linkModelsForTest(tmpHome);

    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, ...(hasModel ? {} : { modelPath: '' }) });
    try {
      // 6A+6B) Multi-tab concurrent pages + toggle + press(Escape) + file upload
      const [page1, page2] = await Promise.all([browser.newPage(), browser.newPage()]);
      await Promise.all([page1.goto(`${baseUrl}/controls`), page2.goto(`${baseUrl}/github-search?q=multitab`)]);
      assert.match((await page2.observe()).view1d.text, /cyclade-ai\/cyclade/);

      await page1.toggle('Enable email alerts', true);
      await page1.toggle('Dark mode', true);
      const afterToggle = await page1.observe();
      assert.match(afterToggle.view1d.text, /chk=true sw=true/);

      await page1.click('Open quick modal');
      assert.match((await page1.observe()).view1d.text, /MODAL_ESC_OPEN/);
      const afterEsc = await page1.press('Escape');
      assert.equal(afterEsc.view1d.text.includes('MODAL_ESC_OPEN'), false, 'press(Escape) failed to dismiss modal');

      const uploadFile = path.join(tmpDir, 'sample-proof.txt');
      fs.writeFileSync(uploadFile, 'CYCLADE_UPLOAD_OK', 'utf8');
      const afterUp = await page1.upload('Upload document', uploadFile);
      assert.match(afterUp.view1d.text, /UPLOADED:sample-proof\.txt:CYCLADE_UPLOAD_OK/);
      await page2.close();

      // 6C) Vitesse 3 saveAnchorPatch (SDK + CLI cyclade run parity!)
      const traceHeal = new CausalTraceBuffer(50);
      const healPage = await browser.newPage({ trace: traceHeal });
      await healPage.goto(`${baseUrl}/heal-v1`);
      await healPage.type('Search Term', 'alpha');
      await healPage.click('Run Lookup');
      const compiledHeal = healPage.compileTrace({
        name: 'lookup_item',
        description: 'Lookup item in catalog',
        siteId: 'local.heal.test',
        sampleInputs: { search_term: 'alpha' },
      });
      const v2Doc: WebMcpSiteDocument = {
        ...compiledHeal.doc,
        tools: compiledHeal.doc.tools.map((t) => ({ ...t, entry: { kind: 'url', url: `${baseUrl}/heal-v2` } })),
      };
      v2Doc.integrity = computeWebMcpIntegrity(v2Doc);
      const origIntegrity = v2Doc.integrity;

      const brokenRes = await executeWebMcpTool(v2Doc, 'lookup_item', { search_term: 'beta' }, { page: healPage, allowLocalhost: true });
      assert.equal(brokenRes.ok, false);
      assert.equal(brokenRes.status, 'needs_heal');
      assert.ok(brokenRes.healRequest?.patchKey, 'needs_heal must return patchKey');

      const reg = new WebMcpRegistry({
        webmcpDir: path.join(tmpHome, 'webmcp'),
        overlaysDir: path.join(tmpHome, 'overlays'),
      });
      const savedSite = reg.saveSite(v2Doc);
      const overlay = reg.saveAnchorPatch(v2Doc.id, brokenRes.healRequest.patchKey, {
        label: 'Launch Query',
        anchor128: undefined,
      });
      assert.equal(computeWebMcpIntegrity(savedSite.doc), origIntegrity, 'saveAnchorPatch must never alter original .webmcp integrity');

      const healedSdk = await executeWebMcpTool(savedSite.doc, 'lookup_item', { search_term: 'beta' }, {
        page: healPage,
        allowLocalhost: true,
        patchOverlay: overlay,
      });
      assert.equal(healedSdk.ok, true, `SDK Vitesse 3 healed replay failed: ${healedSdk.error}`);
      assert.match((await healPage.observe()).view1d.text, /HEALED_FOUND:beta/);

      // CLI `cyclade run` MUST ALSO apply saved Vitesse 3 patchOverlay from $CYCLADE_HOME/overlays!
      const cliHeal = await runCliAsync(
        ['run', savedSite.filePath, '--tool', 'lookup_item', '--input', '{"search_term":"gamma"}', '--allow-localhost'],
        { env: { ...process.env, CYCLADE_HOME: tmpHome }, timeoutMs: 30_000 },
      );
      assert.equal(
        cliHeal.status,
        0,
        `CLI cyclade run failed to apply Vitesse 3 patchOverlay:\nstdout=${cliHeal.stdout}\nstderr=${cliHeal.stderr}`,
      );
      await healPage.close();

      // 6D) W3C document.modelContext Vitesse 1A + Commit Gate
      const w3cDoc: WebMcpSiteDocument = {
        specVersion: '1.0',
        kind: 'site',
        id: 'local.w3c.native',
        version: '1.0.0',
        title: 'W3C Native',
        origins: [baseUrl],
        tools: [
          {
            name: 'lookup_price',
            description: 'Lookup catalog price',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: { type: 'object', properties: { sku: { type: 'string' } } },
            fastPaths: { nativeWebMcp: { toolName: 'lookup_price' } },
            entry: { kind: 'url', url: `${baseUrl}/w3c-native` },
            steps: [],
          },
          {
            name: 'charge_card',
            description: 'Charge saved payment card',
            annotations: { readOnlyHint: false, destructiveHint: true, consequentialHint: true, idempotentHint: false, openWorldHint: false },
            inputSchema: { type: 'object', properties: { amount: { type: 'number' } } },
            fastPaths: { nativeWebMcp: { toolName: 'charge_card' } },
            entry: { kind: 'url', url: `${baseUrl}/w3c-native` },
            steps: [],
          },
        ],
      };
      w3cDoc.integrity = computeWebMcpIntegrity(w3cDoc);
      const w3cPage = await browser.newPage();
      const natOk = await w3cPage.runWebMcp(w3cDoc, 'lookup_price', { sku: 'SKU-42' });
      assert.equal(natOk.ok, true);
      assert.equal(natOk.speed, 1, 'Expected Vitesse 1A native WebMCP speed=1');
      assert.equal(natOk.llmTokens, 0);
      assert.equal(natOk.outputs.price, 42);

      const natBlocked = await w3cPage.runWebMcp(w3cDoc, 'charge_card', { amount: 199 });
      assert.equal(natBlocked.ok, false);
      assert.equal(natBlocked.status, 'commit_gate_blocked');
      assert.match((await w3cPage.observe()).view1d.text, /CHARGED:NO/);
      await w3cPage.close();

      // 6E) CLI parallel fanout + Ed25519 skills validate (valid vs forged)
      const { publicKeyPem, privateKeyPem } = generateWebMcpKeyPair();
      const rogueKeys = generateWebMcpKeyPair();
      const pubFile = path.join(tmpDir, 'trusted.pub.pem');
      fs.writeFileSync(pubFile, publicKeyPem, 'utf8');

      const mkVendorSite = (id: string, origin: string): WebMcpSiteDocument =>
        signWebMcpDocument(
          {
            specVersion: '1.0',
            kind: 'site',
            id,
            version: '1.0.0',
            title: id,
            origins: [origin],
            tools: [
              {
                name: 'get_quote',
                description: 'Read quote',
                annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
                inputSchema: { type: 'object', properties: { item: { type: 'string' } } },
                entry: { kind: 'url', url: `${origin}/fanout-vendor?item={{input.item}}` },
                steps: [{ id: 'ext', kind: 'extract', fields: { title: { sources: [{ kind: 'page_meta', metaKey: 'title' }] } } }],
              },
            ],
          },
          privateKeyPem,
          'qa.cyclade.test',
        );

      const flowSigned: WebMcpFlowDocument = signWebMcpDocument(
        {
          specVersion: '1.0',
          kind: 'flow',
          id: 'local.fanout.cli',
          version: '1.0.0',
          name: 'compare_vendors',
          description: 'Parallel CLI fanout flow',
          bundledSites: {
            va: mkVendorSite('local.vendor_a', baseUrl),
            vb: mkVendorSite('local.vendor_b', baseUrlB),
          },
          inputSchema: { type: 'object', properties: { item: { type: 'string' } } },
          steps: [
            {
              id: 'quotes',
              kind: 'fanout',
              maxConcurrency: 2,
              branches: {
                va: { call: 'va.get_quote', args: { item: '{{input.item}}' } },
                vb: { call: 'vb.get_quote', args: { item: '{{input.item}}' } },
              },
            },
          ],
          outputs: { a: 'steps.quotes.va.title', b: 'steps.quotes.vb.title' },
        },
        privateKeyPem,
        'qa.cyclade.test',
      );
      const flowPath = path.join(tmpDir, 'fanout.webmcp');
      fs.writeFileSync(flowPath, JSON.stringify(flowSigned, null, 2), 'utf8');

      const forgedFlow = signWebMcpDocument({ ...flowSigned, signature: undefined }, rogueKeys.privateKeyPem, 'evil');
      const forgedPath = path.join(tmpDir, 'forged.webmcp');
      fs.writeFileSync(forgedPath, JSON.stringify(forgedFlow, null, 2), 'utf8');

      const valOk = await runCliAsync(['skills', 'validate', flowPath, '--trusted-webmcp-keys', pubFile]);
      assert.equal(valOk.status, 0, `Valid Ed25519 flow rejected:\n${valOk.stdout}\n${valOk.stderr}`);

      const valBad = await runCliAsync(['skills', 'validate', forgedPath, '--trusted-webmcp-keys', pubFile]);
      assert.notEqual(valBad.status, 0, 'Forged Ed25519 flow MUST be rejected!');

      const cliFanout = await runCliAsync(
        ['run', flowPath, '--input', '{"item":"laptop"}', '--allow-localhost', '--trusted-webmcp-keys', pubFile],
        { env: { ...process.env, CYCLADE_HOME: tmpHome }, timeoutMs: 30_000 },
      );
      assert.equal(cliFanout.status, 0, `CLI parallel fanout failed:\n${cliFanout.stdout}\n${cliFanout.stderr}`);
      const fanJson = JSON.parse(cliFanout.stdout) as { ok: boolean; outputs: { a?: string; b?: string } };
      assert.equal(fanJson.ok, true);
      assert.equal(fanJson.outputs.a, 'Vendor A');
      assert.equal(fanJson.outputs.b, 'Vendor B');

      // 6F) Peek Window security & commit_gate protocol (headless HTTP+WS check, zero desktop Chrome spawn)
      const peekMod = (await import(new URL(`file://${PEEK_PATH}`).href)) as {
        openPeekSession: (
          cdp: { send: () => Promise<unknown>; onEvent: () => () => void },
          opts: Record<string, unknown>,
        ) => Promise<{ url: string; status: string; approved: boolean }>;
      };
      const fakeCdp = { send: async () => ({}), onEvent: () => () => {} };
      const peekAc = new AbortController();
      const peekPromise = peekMod.openPeekSession(fakeCdp, {
        mode: 'commit_gate',
        reason: 'Approve wire transfer',
        launchChromeApp: false,
        waitForDone: true,
        timeoutMs: 10_000,
        signal: peekAc.signal,
      });
      // Give HTTP server a moment to start, then verify AbortSignal cleanly aborts with approved=false
      await sleep(80);
      peekAc.abort();
      const peekAborted = await peekPromise;
      assert.equal(peekAborted.approved, false);
      assert.equal(peekAborted.status, 'aborted');

      // Also verify WebSocket origin check + commit_gate rejecting `done` and honoring `reject`
      const peekInfo = (await peekMod.openPeekSession(fakeCdp, {
        mode: 'commit_gate',
        reason: 'Test gate',
        launchChromeApp: false,
        waitForDone: false,
        timeoutMs: 10_000,
      })) as { url: string; status: string; approved: boolean; close?: () => Promise<void> };
      assert.match(peekInfo.url, /^http:\/\/127\.0\.0\.1:\d+\//);
      // Unauthenticated GET / must be 403
      const unauth = await fetch(peekInfo.url);
      assert.equal(unauth.status, 403);
      // Unauthenticated WS upgrade must be rejected
      const wsRejected = await new Promise<boolean>((resolve) => {
        const ws = new WebSocket(peekInfo.url.replace('http://', 'ws://') + 'ws', { headers: { Origin: 'https://evil.test' } });
        ws.once('error', () => resolve(true));
        ws.once('open', () => { ws.close(); resolve(false); });
      });
      assert.equal(wsRejected, true, 'Peek WebSocket MUST reject cross-origin/unauthenticated upgrade');
      await peekInfo.close?.();
    } finally {
      await browser.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  const runLifecycleScenario = async (mode: 'stdin_eof' | 'stdin_eof_inflight' | 'sigterm' | 'sighup' | 'sigkill') => {
    const isoRoot = fs.mkdtempSync(path.join(os.tmpdir(), `cyclade-leak-${mode}-`));
    const isoTmp = path.join(isoRoot, 'tmp');
    const isoHome = path.join(isoRoot, 'home');
    fs.mkdirSync(isoTmp, { recursive: true });
    fs.mkdirSync(isoHome, { recursive: true });

    const mcp = spawnMcpClient({ tmpHome: isoHome, tmpDir: isoTmp });
    let leakedPids: number[] = [];
    let leakedDirs: string[] = [];
    let exitedQuickly = false;
    try {
      await mcp.rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'leak-test', version: '1.0' } });
      const nav = await mcp.callTool('goto', { url: `${baseUrl}/github-search?q=leakcheck` });
      assert.equal(nav.isError, false, nav.text);

      // Confirm real headless Chrome is alive inside isoTmp before terminating MCP
      const aliveBefore = findChromePidsForDir(isoTmp);
      assert.ok(aliveBefore.length >= 1, `Expected active Chrome PIDs in ${isoTmp} before ${mode}`);

      if (mode === 'stdin_eof') {
        mcp.child.stdin.end();
      } else if (mode === 'stdin_eof_inflight') {
        // Start a 6s wait tool call, then immediately close stdin (simulating AI client crash/disconnect mid-call!)
        mcp.child.stdin.write(
          JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'wait', arguments: { ms: 6000 } } }) + '\n',
        );
        await sleep(120);
        mcp.child.stdin.end();
      } else if (mode === 'sigterm') {
        mcp.child.kill('SIGTERM');
      } else if (mode === 'sighup') {
        mcp.child.kill('SIGHUP');
      } else {
        mcp.child.kill('SIGKILL');
      }

      // Wait up to 3.5s for MCP process exit + Chrome tree + temp profile cleanup
      const exitResult = await Promise.race([
        new Promise<boolean>((r) => mcp.child.once('exit', () => r(true))),
        sleep(3_500).then(() => false),
      ]);
      exitedQuickly = exitResult;
      const deadline = Date.now() + 2_500;
      while (Date.now() < deadline) {
        leakedPids = findChromePidsForDir(isoTmp);
        leakedDirs = listTempArtifacts(isoTmp);
        if (leakedPids.length === 0 && leakedDirs.length === 0) break;
        await sleep(150);
      }
      leakedPids = findChromePidsForDir(isoTmp);
      leakedDirs = listTempArtifacts(isoTmp);
    } finally {
      // NEVER leave orphan Chrome processes behind even when the assertion fails!
      if (mcp.child.exitCode === null) {
        try { mcp.child.kill('SIGKILL'); } catch { /* ignore */ }
      }
      for (const pid of findChromePidsForDir(isoTmp)) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
      }
      await sleep(150);
      try { fs.rmSync(isoRoot, { recursive: true, force: true }); } catch { /* ignore */ }
    }

    assert.equal(exitedQuickly, true, `[${mode}] MCP server failed to exit within 3.5s!`);
    assert.deepEqual(
      leakedPids,
      [],
      `[${mode}] LEAKED ${leakedPids.length} orphan Chrome PID(s): [${leakedPids.join(', ')}]`,
    );
    assert.deepEqual(
      leakedDirs,
      [],
      `[${mode}] LEAKED ${leakedDirs.length} temp profile dir(s): [${leakedDirs.join(', ')}]`,
    );
  };

  it('§7A Lifecycle Leak Guard: clean stdin EOF leaves 0 orphan Chrome PIDs and 0 leftover temp dirs', () =>
    runLifecycleScenario('stdin_eof'));
  it('§7B Lifecycle Leak Guard: stdin EOF during in-flight tool call aborts & exits <=3.5s with 0 orphan Chrome PIDs and 0 temp dirs', () =>
    runLifecycleScenario('stdin_eof_inflight'));
  it('§7C Lifecycle Leak Guard: SIGTERM leaves 0 orphan Chrome PIDs and 0 leftover temp dirs', { skip: process.platform === 'win32' }, () =>
    runLifecycleScenario('sigterm'));
  it('§7D Lifecycle Leak Guard: SIGHUP leaves 0 orphan Chrome PIDs and 0 leftover temp dirs', { skip: process.platform === 'win32' }, () =>
    runLifecycleScenario('sighup'));
  it('§7E Lifecycle Leak Guard: SIGKILL leaves 0 orphan Chrome PIDs and 0 leftover temp dirs', { skip: process.platform === 'win32' }, () =>
    runLifecycleScenario('sigkill'));
});
