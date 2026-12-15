/**
 * Live Chromium + Cyclade-1 ONNX + MCP E2E Regression Suite for v1.0.8 Field-Test Fixes:
 *   1. WebGL1 + WebGL2 enabled out-of-the-box in headless Chromium via SwiftShader (unblocks Mapbox GL JS v3).
 *   2. Retina inline text node concatenation: `7 créateurs vérifiés` (zero split plurals) + flex gap preservation.
 *   3. CSS-only active filter pill detection (`Visite filmée` with zero ARIA attributes) -> `| selected`.
 *   4. Native `<input type="range">` React-18 batched `onChange` + `onPointerUp` commit commits exact target value.
 *   5. Booking-style SPA `pushState` review drawer: 2-column sub-scores paired cleanly + `page.back()` reliably closes drawer.
 *   6. MCP `webmcp_compile`: distinct `site_id` on SAME origin succeeds without `--allow-webmcp-write`,
 *      while overwriting existing `site_id` is still blocked; `output_keys: ['creators']` replays at 0 LLM tokens
 *      with deduplicated `CARD_LINK` items (zero parent+child duplicates!).
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { CycladeBrowser, CausalTraceBuffer, Cyclade1OnnxEngine } from '@cyclade/engine';

let server: http.Server;
let baseUrl = '';

function buildFixtureHtml(reqUrl: string): string {
  const u = new URL(reqUrl, 'http://127.0.0.1');
  if (u.pathname === '/results') {
    const city = (u.searchParams.get('city') || 'Bordeaux').replace(/[<>&"]/g, '');
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Créateurs à ${city}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; background: #fff; color: #111827; }
  .pill-bar { display: flex; gap: 10px; margin: 24px 0; }
  .pill { border: 1px solid #d1d5db; background: #ffffff; color: #111827; border-radius: 999px; padding: 8px 16px; font-size: 14px; cursor: pointer; }
  .pill.active { background: #111827; color: #ffffff; border-color: #111827; }
  .cards { display: flex; flex-direction: column; gap: 14px; margin-top: 20px; }
  .card { display: flex; gap: 12px; align-items: center; border: 1px solid #e5e7eb; border-radius: 10px; padding: 14px; text-decoration: none; color: #111827; }
  .card h3 { margin: 0; font-size: 16px; }
  .card .meta { color: #374151; font-size: 14px; }
  .slider-box { margin: 20px 0; padding: 12px; border: 1px solid #e5e7eb; border-radius: 8px; max-width: 420px; }
</style></head><body>
  <h1>Résultats à ${city}</h1>
  <p id="plural-dom"></p>
  <p id="plural-spans">7 créateur<span>s</span> vérifié<span>s</span></p>
  <div id="flex-pair" style="display:flex; gap:10px;"><span>Alice</span><span>89 €</span></div>

  <div class="pill-bar" id="pills">
    <button type="button" class="pill" data-k="tous">Tous</button>
    <button type="button" class="pill" data-k="photo">Photographe</button>
    <button type="button" class="pill" data-k="video">Vidéaste</button>
    <button type="button" class="pill" data-k="visite">Visite filmée</button>
    <button type="button" class="pill" data-k="drone">Drone</button>
  </div>
  <div id="filter-count">Total : 7</div>

  <div class="slider-box">
    <label for="radius">Rayon de recherche</label>
    <input id="radius" type="range" min="5" max="100" step="5" value="20" style="width:280px;display:block;margin:8px 0;" />
    <div id="radius-draft">Affiché : ≤ 20 km</div>
    <div id="radius-committed">Rayon appliqué : 20 km</div>
  </div>

  <div class="cards">
    <a class="card" href="/creator/alice"><h3>Alice Martin</h3><span class="meta">${city} · 3 km · à partir de 89 €</span></a>
    <a class="card" href="/creator/bob"><h3>Bob Leroy</h3><span class="meta">${city} · 8 km · à partir de 115 €</span></a>
    <a class="card" href="/creator/chloe"><h3>Chloé Bernard</h3><span class="meta">${city} · 12 km · à partir de 140 €</span></a>
  </div>

  <script>
    // React-like split adjacent text nodes
    const p = document.getElementById('plural-dom');
    p.appendChild(document.createTextNode('3 créateur'));
    p.appendChild(document.createTextNode('s'));
    p.appendChild(document.createTextNode(' disponible'));
    p.appendChild(document.createTextNode('s'));

    // CSS-only filter pills (ZERO aria-pressed / data-state!)
    document.querySelectorAll('#pills .pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        btn.classList.toggle('active');
        const activeCount = document.querySelectorAll('#pills .pill.active').length;
        document.getElementById('filter-count').textContent = 'Total : ' + (activeCount > 0 ? 3 : 7);
      });
    });

    // React-18-like batched draft state + onPointerUp commit closure!
    let draftRadius = 20;
    let renderedClosureRadius = 20;
    const slider = document.getElementById('radius');
    slider.addEventListener('input', (e) => {
      draftRadius = Number(e.target.value);
      document.getElementById('radius-draft').textContent = 'Affiché : ≤ ' + draftRadius + ' km';
      // Simulate React 18 committing the new onPointerUp closure on next animation frame
      requestAnimationFrame(() => { renderedClosureRadius = draftRadius; });
    });
    slider.addEventListener('pointerup', () => {
      document.getElementById('radius-committed').textContent = 'Rayon appliqué : ' + renderedClosureRadius + ' km';
    });
  </script>
</body></html>`;
  }

  if (u.pathname === '/search') {
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Rechercher un créateur</title>
<style>body{font-family:system-ui;margin:32px;background:#fff;color:#111;}</style></head><body>
  <h1>Trouver un créateur</h1>
  <form action="/results" method="GET">
    <label for="city">Ville</label>
    <input id="city" name="city" type="text" placeholder="Ex: Bordeaux" />
    <button type="submit">Rechercher</button>
  </form>
</body></html>`;
  }

  if (u.pathname === '/booking-spa') {
    return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Hôtel Lumière — Avis</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; background: #fff; color: #111827; }
  .modal-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.45); display: none; align-items: center; justify-content: center; z-index: 50; }
  .modal-backdrop.open { display: flex; }
  .modal { background: #fff; padding: 24px; border-radius: 12px; width: 680px; }
  .subgrid { display: grid; grid-template-columns: 280px 280px; column-gap: 28px; row-gap: 18px; margin-top: 16px; }
  .subrow { display: flex; justify-content: space-between; align-items: center; padding-bottom: 6px; border-bottom: 4px solid #1d4ed8; }
</style></head><body>
  <h1>Hôtel Lumière Paris</h1>
  <p>Chambres disponibles dès 149 € par nuit.</p>
  <button id="open-reviews" type="button">Lire tous les commentaires</button>

  <div id="reviews-backdrop" class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true">
      <h2>Notes par catégorie</h2>
      <div class="subgrid">
        <div class="subrow"><span>Personnel</span><span>9,2</span></div>
        <div class="subrow"><span>Équipements</span><span>8,9</span></div>
        <div class="subrow"><span>Propreté</span><span>9,1</span></div>
        <div class="subrow"><span>Qualité/prix</span><span>8,5</span></div>
        <div class="subrow"><span>Confort</span><span>9,0</span></div>
        <div class="subrow"><span>Situation</span><span>9,6</span></div>
      </div>
    </div>
  </div>
  <script>
    const bd = document.getElementById('reviews-backdrop');
    const sync = () => {
      if (location.hash === '#tab-reviews') bd.classList.add('open');
      else bd.classList.remove('open');
    };
    document.getElementById('open-reviews').addEventListener('click', () => {
      history.pushState({ tab: 'reviews' }, '', '#tab-reviews');
      sync();
    });
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    sync();
  </script>
</body></html>`;
  }

  return '<!doctype html><html><body>ok</body></html>';
}

describe('v1.0.8 Field-Test Deep-Tech Live E2E Regressions', () => {
  before(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(buildFixtureHtml(req.url || '/'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('1-5. WebGL1/2 SwiftShader + Inline Plurals + CSS Active Filter Pill + React-18 Range Slider Commit + SPA Review Modal & back()', async () => {
    const hasModel = Boolean(Cyclade1OnnxEngine.resolveDefaultModelPath());
    const browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      ...(hasModel ? {} : { modelPath: '' }),
    });
    try {
      const page = await browser.newPage();

      // 1) WebGL1 + WebGL2 work out-of-the-box in headless Chromium (Mapbox GL JS v3 ready)
      await page.goto(`${baseUrl}/results?city=Bordeaux`);
      const wglRes = (await page.cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const c1 = document.createElement('canvas');
          const c2 = document.createElement('canvas');
          const g1 = c1.getContext('webgl');
          const g2 = c2.getContext('webgl2');
          return { webgl1: Boolean(g1), webgl2: Boolean(g2) };
        })()`,
        returnByValue: true,
      })) as { result?: { value?: { webgl1: boolean; webgl2: boolean } } };
      assert.equal(wglRes.result?.value?.webgl1, true, 'WebGL1 must be enabled in headless Chromium');
      assert.equal(wglRes.result?.value?.webgl2, true, 'WebGL2 must be enabled in headless Chromium (Mapbox GL JS v3)');

      // 2) Inline split text nodes (React plurals) & flex-gap preservation
      const obs0 = await page.observe();
      assert.ok(obs0.view1d.text.includes('3 créateurs disponibles'), `Split text nodes regressed:\n${obs0.view1d.text}`);
      assert.ok(obs0.view1d.text.includes('7 créateurs vérifiés'), `Inline span plurals regressed:\n${obs0.view1d.text}`);
      assert.equal(obs0.view1d.text.includes('créateur s'), false, 'Must NEVER emit "créateur s"');
      assert.ok(obs0.view1d.text.includes('Alice 89 €'), `Flex-gap siblings must preserve space:\n${obs0.view1d.text}`);

      // 3) CSS-only active filter pill ("Visite filmée", ZERO aria-pressed/data-state)
      assert.equal(/Visite filmée[^\n]*selected/i.test(obs0.view1d.text), false, 'Visite filmée should start unselected');
      const afterPill = await page.click('Visite filmée');
      assert.match(afterPill.view1d.text, /Total\s*:\s*3/);
      assert.match(
        afterPill.view1d.text,
        /Visite filmée[^\n]*\|\s*selected/,
        `CSS-only active filter pill "Visite filmée" must be surfaced as selected:\n${afterPill.view1d.text}`,
      );

      // 4) React-18 batched range slider: type('50') commits BOTH draft AND onPointerUp radius!
      const afterSlide = await page.type('Rayon de recherche', '50');
      assert.match(afterSlide.view1d.text, /Affiché\s*:\s*≤ 50 km/);
      assert.match(
        afterSlide.view1d.text,
        /Rayon appliqué\s*:\s*50 km/,
        `Range slider onPointerUp commit did not receive fresh value 50 km:\n${afterSlide.view1d.text}`,
      );

      // 5) Booking-style SPA pushState review modal: paired 2-col sub-scores + reliable page.back()
      await page.goto(`${baseUrl}/booking-spa`);
      const modalObs = await page.click('Lire tous les commentaires');
      assert.match(modalObs.world.url, /#tab-reviews$/);
      for (const [lbl, sc] of [
        ['Personnel', '9,2'],
        ['Équipements', '8,9'],
        ['Propreté', '9,1'],
        ['Qualité/prix', '8,5'],
        ['Confort', '9,0'],
        ['Situation', '9,6'],
      ]) {
        const re = new RegExp(`${lbl.replace('/', '\\/')}\\s*\\|?\\s*${sc}`);
        assert.match(
          modalObs.view1d.text,
          re,
          `Booking-style review sub-score "${lbl} ... ${sc}" scrambled in:\n${modalObs.view1d.text}`,
        );
      }
      const afterBack = await page.back();
      assert.equal(afterBack.ok, true, 'page.back() must succeed after SPA modal pushState');
      assert.equal(afterBack.world.url.includes('#tab-reviews'), false, `URL still stuck on #tab-reviews: ${afterBack.world.url}`);
      assert.equal(afterBack.view1d.text.includes('Notes par catégorie'), false, 'Review modal should be closed after back()');
      assert.match(afterBack.view1d.text, /Hôtel Lumière Paris/);
    } finally {
      await browser.close();
    }
  });

  it('6. MCP webmcp_compile: distinct site_id on SAME origin succeeds without --allow-webmcp-write, output_keys=["creators"] extracts deduplicated CARD_LINKs at 0 LLM tokens', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-v108-mcp-'));
    // Symlink local models into isolated CYCLADE_HOME if present
    const defaultModels = path.join(os.homedir(), '.cyclade', 'models');
    if (fs.existsSync(defaultModels)) {
      fs.symlinkSync(defaultModels, path.join(tmpHome, 'models'), process.platform === 'win32' ? 'junction' : 'dir');
    }

    const mcpPath = path.resolve(process.cwd(), 'packages/mcp-server/cyclade-mcp.mjs');
    const child: ChildProcessWithoutNullStreams = spawn(
      process.execPath,
      [mcpPath, '--allow-localhost'], // NOTE: NO --allow-webmcp-write!
      { env: { ...process.env, CYCLADE_HOME: tmpHome }, stdio: ['pipe', 'pipe', 'pipe'] },
    );

    let buf = '';
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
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
        } catch { /* ignore non-JSON */ }
      }
    });

    let seq = 1;
    const rpc = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = seq++;
        const to = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP RPC timeout on ${method}`));
        }, 30_000);
        pending.set(id, (msg) => {
          clearTimeout(to);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    const callTool = async (name: string, args: Record<string, unknown> = {}) => {
      const resp = await rpc('tools/call', { name, arguments: args });
      const res = resp.result as { isError?: boolean; content?: Array<{ text?: string }> };
      return { isError: Boolean(res?.isError), text: res?.content?.[0]?.text || '' };
    };

    try {
      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'v108-test', version: '1.0' } });

      // Record search flow: /search -> type Bordeaux -> click Rechercher -> /results?city=Bordeaux
      const g = await callTool('goto', { url: `${baseUrl}/search` });
      assert.equal(g.isError, false, g.text);
      const t = await callTool('type', { target: 'Ville', text: 'Bordeaux' });
      assert.equal(t.isError, false, t.text);
      const c = await callTool('click', { target: 'Rechercher' });
      assert.equal(c.isError, false, c.text);
      assert.match(c.text, /Alice Martin/);

      // Compile #1 with explicit site_id + output_keys: ['creators'] (auto-infers CARD_LINK array!)
      const comp1 = await callTool('webmcp_compile', {
        name: 'search_creators',
        description: 'Search creators in a city',
        site_id: 'local.reevy.search',
        sample_inputs: { city: 'Bordeaux' },
        output_keys: ['creators'],
      });
      assert.equal(comp1.isError, false, `First compile failed: ${comp1.text}`);
      const c1Json = JSON.parse(comp1.text) as { ok: boolean; siteId: string };
      assert.equal(c1Json.ok, true);
      assert.equal(c1Json.siteId, 'local.reevy.search');

      // Compile #2 on SAME ORIGIN with DISTINCT site_id MUST SUCCEED without --allow-webmcp-write!
      const comp2 = await callTool('webmcp_compile', {
        name: 'search_creators_v2',
        description: 'Second skill on same origin',
        site_id: 'local.reevy.search_v2',
        sample_inputs: { city: 'Bordeaux' },
        output_keys: ['creators'],
      });
      assert.equal(comp2.isError, false, `Second distinct site_id on same origin MUST succeed without --allow-webmcp-write: ${comp2.text}`);
      const c2Json = JSON.parse(comp2.text) as { ok: boolean; siteId: string };
      assert.equal(c2Json.siteId, 'local.reevy.search_v2');

      // Overwriting existing site_id WITHOUT --allow-webmcp-write MUST STILL BE REFUSED!
      const compDup = await callTool('webmcp_compile', {
        name: 'search_creators_overwrite',
        description: 'Overwrite attempt',
        site_id: 'local.reevy.search',
      });
      assert.equal(compDup.isError, true, 'Overwriting same site_id without --allow-webmcp-write must stay blocked');
      assert.match(compDup.text, /--allow-webmcp-write/);

      // Replay skill #1 for "Lyon" at 0 LLM tokens -> must return 3 deduplicated creators (zero empty "" & zero nested duplicates!)
      const run1 = await callTool('webmcp_run', {
        tool: 'local.reevy.search/search_creators',
        input: { city: 'Lyon' },
      });
      assert.equal(run1.isError, false, `webmcp_run failed: ${run1.text}`);
      const r1Json = JSON.parse(run1.text) as {
        ok: boolean;
        llmTokens: number;
        outputs: { creators?: string[] };
      };
      assert.equal(r1Json.ok, true);
      assert.equal(r1Json.llmTokens, 0);
      assert.ok(Array.isArray(r1Json.outputs.creators), `Expected creators array, got: ${JSON.stringify(r1Json.outputs)}`);
      assert.equal(
        r1Json.outputs.creators.length,
        3,
        `Expected 3 deduplicated creator cards (zero child dupes), got ${r1Json.outputs.creators.length}: ${JSON.stringify(r1Json.outputs.creators)}`,
      );
      assert.ok(r1Json.outputs.creators.some((s) => s.includes('Alice Martin') && s.includes('Lyon')));
      assert.ok(r1Json.outputs.creators.some((s) => s.includes('Bob Leroy') && s.includes('115 €')));
      assert.ok(r1Json.outputs.creators.some((s) => s.includes('Chloé Bernard') && s.includes('140 €')));
    } finally {
      child.kill('SIGTERM');
      await new Promise((r) => child.once('exit', r));
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});

// Keep CausalTraceBuffer imported/verified in typecheck
void CausalTraceBuffer;
