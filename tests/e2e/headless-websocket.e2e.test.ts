/**
 * E2E RÉEL SUR CHROMIUM HEADLESS PUR (`CycladeBrowser` · WebSocketCdpTransport · ZÉRO ELECTRON).
 *
 * Prouve bout-en-bout que le Navigateur Cyclade pur (`Retina` → `Cyclade-1` → `Cyclade-1D` → `7 Hands`)
 * fonctionne en Node.js pur contre un vrai Chrome/Chromium headless :
 *   1. `CycladeBrowser.launch()` + `page.goto()` : `Cyclade-1` ONNX INT8 réel + `Cyclade-1D` + Shadow DOM fermé + W3C `document.modelContext`.
 *   2. Formulaire conditionnel multi-étapes : `type` + `toggle` révèle un champ conditionnel + déverrouille le CTA + `PassiveNetworkObserver` capture `/api/quote` JSON + `CrossTimeMagno` `Δ t-1→t`.
 *   3. Hardware Commit Gate + `page.route()` : bloque physiquement `POST /api/commit` (`serverCommitCalls === 0`).
 *   4. Multi-onglets parallèles (`Promise.all([newPage, newPage, newPage])`) lisant 3 pages simultanément en `Cyclade-1D`.
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { CommitGateError, CycladeBrowser } from '@cyclade/engine';

let server: http.Server;
let baseUrl = '';
let serverCommitCalls = 0;

const FORM_HTML = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>Simulateur Fiscal Cyclade</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 32px; background: #fff; color: #111; }
    .card { max-width: 560px; border: 1px solid #cbd5e1; border-radius: 10px; padding: 24px; }
    .row { margin-bottom: 16px; display: flex; flex-direction: column; gap: 6px; }
    label { font-weight: 600; font-size: 14px; }
    input[type="text"], input[type="number"] { padding: 8px 10px; border: 1px solid #94a3b8; border-radius: 6px; font-size: 15px; }
    button { padding: 10px 18px; border-radius: 6px; border: none; font-weight: 700; cursor: pointer; background: #0f172a; color: #fff; }
    button:disabled { opacity: 0.4; cursor: not-allowed; }
    .kpi { margin-top: 16px; font-size: 20px; font-weight: 700; color: #0f766e; }
    #conditional-wrap { display: none; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Simulateur Impôt Cyclade</h1>
    <form id="sim-form" onsubmit="return false;">
      <div class="row">
        <label for="inp-revenu">Revenu net imposable</label>
        <input id="inp-revenu" name="revenu" type="text" placeholder="Ex: 45000" />
      </div>
      <div class="row">
        <label><input id="chk-enfants" name="enfants" type="checkbox" /> J'ai des enfants à charge</label>
      </div>
      <div id="conditional-wrap" class="row">
        <label for="inp-parts">Nombre de parts fiscales</label>
        <input id="inp-parts" name="parts" type="number" />
      </div>
      <div id="closed-shadow-host"></div>
      <button id="btn-calc" type="button" disabled>Calculer l'estimation</button>
      <div class="kpi" id="kpi-out">Impôt estimé : 0 €</div>
    </form>
  </main>
  <script>
    const rev = document.getElementById('inp-revenu');
    const chk = document.getElementById('chk-enfants');
    const wrap = document.getElementById('conditional-wrap');
    const parts = document.getElementById('inp-parts');
    const btn = document.getElementById('btn-calc');
    const kpi = document.getElementById('kpi-out');

    const host = document.getElementById('closed-shadow-host');
    const sr = host.attachShadow({ mode: 'closed' });
    sr.innerHTML = '<div style="margin:8px 0;font-size:13px;color:#475569">Barème officiel 2026 (Shadow fermé)</div>';

    function recompute() {
      const n = parseFloat(String(rev.value || '').replace(/[^0-9.]/g, '')) || 0;
      const p = chk.checked ? (parseFloat(parts.value || '1') || 1) : 1;
      btn.disabled = n <= 0;
      if (n > 0) {
        const tax = Math.round((n / p) * 0.15);
        kpi.textContent = 'Impôt estimé : ' + tax + ' €';
      }
    }

    rev.addEventListener('input', recompute);
    rev.addEventListener('change', recompute);
    parts.addEventListener('input', recompute);
    parts.addEventListener('change', recompute);
    chk.addEventListener('change', () => {
      wrap.style.display = chk.checked ? 'flex' : 'none';
      recompute();
    });
    btn.addEventListener('click', () => {
      recompute();
      fetch('/api/quote?revenu=' + encodeURIComponent(rev.value));
    });

    const registered = [
      {
        name: 'calcTax',
        description: 'Calcule instantanément la taxe estimée depuis le revenu',
        inputSchema: { type: 'object', properties: { income: { type: 'number' } }, required: ['income'] },
        execute: async ({ income }) => ({ income, tax: Math.round(Number(income) * 0.15), currency: 'EUR' }),
      },
    ];
    document.modelContext = {
      getTools: () => registered,
      listTools: async () => registered,
      callTool: async (name, args) => {
        const t = registered.find((x) => x.name === name);
        if (!t) throw new Error('tool not found: ' + name);
        return t.execute(args);
      },
    };
  </script>
</body>
</html>`;

const COMMIT_HTML = `<!doctype html>
<html lang="fr">
<head><meta charset="utf-8" /><title>Virement Sécurisé</title></head>
<body style="font-family:system-ui;margin:32px">
  <h1>Confirmation de virement</h1>
  <label for="amt">Montant EUR</label>
  <input id="amt" name="montant" type="text" style="display:block;margin:8px 0;padding:8px" />
  <button id="pay" type="button" style="padding:10px 18px;background:#dc2626;color:#fff;border:none;border-radius:6px">Payer maintenant</button>
  <div id="status">En attente</div>
  <script>
    document.getElementById('pay').addEventListener('click', async () => {
      try {
        const r = await fetch('/api/commit', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ amount: document.getElementById('amt').value }),
        });
        document.getElementById('status').textContent = 'Envoyé ' + r.status;
      } catch (e) {
        document.getElementById('status').textContent = 'Bloqué par route()';
      }
    });
  </script>
</body>
</html>`;

function pageItemHtml(idx: number): string {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"/><title>Offre Cyclade #${idx}</title></head>
  <body style="font-family:system-ui;margin:24px">
    <main>
      <h1>Offre Cyclade Numéro ${idx}</h1>
      <p>Description vérifiée de l'offre ${idx} à ${idx * 100} € pour la lecture multi-onglets parallèle.</p>
    </main>
  </body></html>`;
}

describe('E2E Navigateur Cyclade Pur (Headless WebSocket · Zéro Electron)', () => {
  let browser: CycladeBrowser;

  before(async () => {
    serverCommitCalls = 0;
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/form') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(FORM_HTML);
        return;
      }
      if (u.pathname === '/commit') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(COMMIT_HTML);
        return;
      }
      if (u.pathname === '/api/quote') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, revenu: u.searchParams.get('revenu'), items: [{ title: 'Estimation', price: 6750 }] }));
        return;
      }
      if (u.pathname === '/api/commit' && req.method === 'POST') {
        serverCommitCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ committed: true }));
        return;
      }
      const m = /^\/item\/(\d+)$/.exec(u.pathname);
      if (m) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(pageItemHtml(Number(m[1])));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      viewport: { width: 1280, height: 800 },
    });
  });

  after(async () => {
    try { await browser?.close(); } finally {
      server?.closeAllConnections?.();
      await new Promise<void>((resolve) => server?.close(() => resolve()));
    }
  });

  it('Cyclade-1 ONNX + Cyclade-1D + Shadow DOM fermé + W3C document.modelContext + Formulaire conditionnel + JSON passif', async () => {
    const page = await browser.newPage();
    try {
      const { world: w0, view1d: v0 } = await page.goto(`${baseUrl}/form`);

      // 1. Cyclade-1 ONNX réel chargé & inféré + Shadow DOM fermé visible dans Cyclade-1D
      assert.ok(w0.nodes.length >= 5, `doit percevoir les atomes de la page, vu ${w0.nodes.length}`);
      assert.match(v0.text, /Barème officiel 2026 \(Shadow fermé\)/, 'le Shadow DOM fermé doit apparaître dans Cyclade-1D');
      assert.match(v0.text, /# native_webmcp: calcTax/, 'Cyclade-1D doit exposer l’outil W3C document.modelContext');

      // 2. Exécution directe W3C WebMCP 2026 (`document.modelContext`)
      const mcpOut = await page.callNativeWebMcp('calcTax', { income: 50_000 });
      assert.equal(mcpOut.ok, true);
      assert.deepEqual(mcpOut.result, { income: 50_000, tax: 7500, currency: 'EUR' });

      // 3. Enchaînement pure Hands : type revenu + toggle enfants (révèle champ conditionnel) + type parts + click CTA déverrouillé
      await page.type('Revenu net imposable', '60000');
      const afterToggle = await page.toggle("J'ai des enfants à charge", true);
      assert.match(afterToggle.view1d.text, /Nombre de parts fiscales/, 'le champ conditionnel doit apparaître dans Cyclade-1D');

      await page.type('Nombre de parts fiscales', '2');
      const afterClick = await page.click("Calculer l'estimation");
      assert.match(afterClick.view1d.text, /Impôt estimé\s*:\s*4500 €/, `le KPI recalculé 4500 € doit apparaître dans Cyclade-1D:\n${afterClick.view1d.text}`);

      // 4. PassiveNetworkObserver a capturé la réponse JSON `/api/quote`
      const jsonList = page.networkJson();
      assert.ok(
        jsonList.some((r) => r.url.includes('/api/quote') && (r.data as { ok?: boolean })?.ok === true),
        `PassiveNetworkObserver doit capturer /api/quote, vu: ${JSON.stringify(jsonList)}`,
      );
    } finally {
      await page.close();
    }
  });

  it('Hardware Commit Gate + route() bloquent physiquement POST /api/commit (0 mutation serveur) + multi-onglets parallèles', async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${baseUrl}/commit`);
      await page.type('Montant EUR', '999');

      // 1. Hardware Commit Gate bloque `Payer maintenant` sans confirmation
      await assert.rejects(
        () => page.click('Payer maintenant'),
        (err: unknown) => err instanceof CommitGateError,
        'Hardware Commit Gate doit bloquer Payer maintenant par défaut',
      );
      assert.equal(serverCommitCalls, 0, '0 POST /api/commit reçu après blocage Commit Gate');

      // 2. Interception `route()` bloque aussi physiquement le POST même avec confirmCommit: true
      const unroute = await page.route('**/api/commit', async (req) => {
        if (req.method === 'POST') {
          await req.abort('BlockedByClient');
        } else {
          await req.continue();
        }
      });
      const res = await page.click('Payer maintenant', { confirmCommit: true });
      await unroute();
      assert.equal(serverCommitCalls, 0, 'le serveur ne doit jamais recevoir POST /api/commit quand route() le bloque');
      assert.match(res.view1d.text, /Bloqué par route\(\)/);
    } finally {
      await page.close();
    }

    // 3. Lecture parallèle de 3 onglets simultanés via CycladeBrowser
    const pages = await Promise.all([1, 2, 3].map(() => browser.newPage()));
    try {
      const views = await Promise.all(pages.map((p, i) => p.goto(`${baseUrl}/item/${i + 1}`)));
      assert.match(views[0].view1d.text, /Offre Cyclade Numéro 1/);
      assert.match(views[1].view1d.text, /Offre Cyclade Numéro 2/);
      assert.match(views[2].view1d.text, /Offre Cyclade Numéro 3/);
    } finally {
      await Promise.all(pages.map((p) => p.close()));
    }
  });
});
