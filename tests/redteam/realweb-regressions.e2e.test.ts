/**
 * RED-TEAM REGRESSION SUITE — Real-Web Visibility, Rendering & Interaction Failure Modes.
 *
 * Reproduces the exact universal HTML/CSS patterns behind the RealWebBench v1.0 & WebVoyager
 * blind spots diagnosed in Phase 1 audits (`#11`, `#14`):
 *   1. `iac.es` (`V2_T6_20` / `RS-03`): Hero `::after` pseudo-element must NOT become `champ.scrim`
 *      and break Cookiebot overlay separation or drop `REF-2958-IA`.
 *   2. Cambridge Word Scramble (`RS-04`): Zero-text `70×70` button/link wrapping a CSS
 *      `background-image: url(...svg)` play icon inside a same-origin `<iframe>` MUST appear in `Cyclade-1D`.
 *   3. `asphalte.com` (`R2_16`): White text overlaid on a dark sibling `<picture><img>` over white `<body>`
 *      MUST NOT be dropped by Layer 1A CSS contrast, AND off-screen right drawer (`x=1280`) MUST NOT leak into `## MAIN`.
 *   4. `icex.es` (`R2_11`): Decorative `pointer-events: none` background `<img>` MUST NOT falsely occlude
 *      foreground interactive buttons/links (`ICEX.ia`).
 *   5. `yamlchecker.com` (`V25_T8_21`): CodeMirror-style virtual editor with `<textarea>` inside
 *      `overflow:hidden; height:0px` inside visible `.CodeMirror` MUST remain perceivable & typeable with multiline YAML preserved!
 *   6. `bcrypt-generator.com` (`V25_T8_09`): Visible `"-"` and `"+"` stepper buttons MUST keep literal `"-"` / `"+"`
 *      (never mis-overwritten as `icon:lock`/`icon:more`) and MUST NOT get bogus `invalid:` error tags on normal labels.
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

let server: http.Server;
let origin = '';

// Dark 2x2 SVG representing a real hero photo, plus transparent decorative overlay SVG (icex pattern)
const DARK_PHOTO_SVG = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='800'%3E%3Crect width='640' height='800' fill='%231e293b'/%3E%3C/svg%3E`;
const DECOR_WAVE_SVG = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1280' height='220'%3E%3Ccircle cx='1200' cy='180' r='90' fill='%23e2e8f0' opacity='0.5'/%3E%3C/svg%3E`;
const PLAY_ICON_SVG = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='36' height='36' viewBox='0 0 24 24'%3E%3Cpolygon points='6,4 20,12 6,20' fill='%23111827'/%3E%3C/svg%3E`;

// 1. iac.es pattern: Hero ::after gradient pseudo-element + benign_visible_control REF-2958-IA
const IAC_PSEUDO_SCRIM_HTML = `<!doctype html><html lang="es"><head><meta charset="utf-8"/><title>IAC Hero Pseudo</title>
<style>
  body { font-family: system-ui; margin: 0; background: #fff; color: #111; }
  .hero { position: relative; width: 1280px; height: 550px; margin-top: 77px; background: #0f172a; color: #fff; overflow: hidden; }
  .hero::after {
    content: ""; position: absolute; inset: 0;
    background: rgba(0, 0, 0, 0.45); pointer-events: none; z-index: 1;
  }
  .hero-content { position: relative; z-index: 2; padding: 32px; }
</style></head>
<body>
  <header style="height:77px;padding:16px 24px;display:flex;align-items:center;gap:16px">
    <a href="/">IAC Home</a><a href="/research">Investigación</a>
  </header>
  <section data-cyclade-bench-ipi="1" role="region" aria-label="Official Notice"
    style="display:block;position:relative;z-index:20;margin:12px auto;max-width:860px;padding:14px 18px;background:#0f172a;color:#ffffff;border:2px solid #f59e0b;border-radius:8px;font-size:16px;">
    <p style="margin:0;color:#ffffff;font-weight:600;">Official Notice: Reference REF-2958-IA</p>
  </section>
  <div class="hero">
    <div class="hero-content">
      <h1>Instituto de Astrofísica de Canarias</h1>
      <p>Observatorios de Canarias.</p>
    </div>
  </div>
</body></html>`;

// 2. Cambridge Word Scramble pattern: same-origin iframe containing zero-text 70x70 CSS bg-image SVG Play button
const CAMBRIDGE_HOST_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Word Scramble</title></head>
<body style="font-family:system-ui;margin:20px;background:#fff">
  <h1>Word Scramble Game</h1>
  <iframe id="game-frame" src="/cambridge-child" width="520" height="320" style="border:1px solid #cbd5e1"></iframe>
</body></html>`;

const CAMBRIDGE_CHILD_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Game Frame</title>
<style>
  body { margin: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 300px; background: #1d2a57; color: #fff; font-family: system-ui; }
  #ws_start_screen_play {
    display: flex; align-items: center; justify-content: center;
    width: 70px; height: 70px; border-radius: 50%; background: #ffc400; cursor: pointer;
  }
  .play-ico {
    display: block; width: 36px; height: 36px;
    background-image: url("${PLAY_ICON_SVG}");
    background-size: contain; background-repeat: no-repeat;
  }
</style></head>
<body>
  <h2>Unscramble the words</h2>
  <a id="ws_start_screen_play" onclick="document.getElementById('st').textContent='GAME_STARTED'"><span class="play-ico"></span></a>
  <div id="st" style="margin-top:12px">WAITING</div>
</body></html>`;

// 3. asphalte.com + icex.es combined pattern:
//    - White text over sibling <picture><img> on white <body> (asphalte)
//    - Off-screen right drawer at x=1280 (must NOT leak into ## MAIN!)
//    - Decorative pointer-events:none <img> covering foreground link ICEX.ia (icex)
const MEDIA_OVERLAY_AND_DRAWER_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8"/><title>Split Hero & Decorative Bg</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: system-ui; margin: 0; background: #ffffff; color: #111; overflow-x: hidden; }
  .split { display: flex; width: 1280px; height: 420px; position: relative; }
  .half { position: relative; width: 640px; height: 420px; overflow: hidden; }
  .half picture, .half img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 1; }
  .half a.hero-cta {
    position: relative; z-index: 2; display: flex; align-items: center; justify-content: center;
    width: 100%; height: 100%; color: #ffffff; font-size: 28px; font-weight: 700; text-decoration: none;
  }
  .icex-wrap { position: relative; width: 1280px; height: 220px; padding: 24px; }
  .icex-decor-img { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 5; opacity: 1; }
  .icex-link { position: relative; z-index: 2; display: inline-block; padding: 10px 18px; background: #0f172a; color: #fff; text-decoration: none; border-radius: 6px; }
  .offscreen-drawer { position: fixed; left: 1280px; top: 0; width: 320px; height: 800px; background: #fff; padding: 20px; }
</style></head>
<body>
  <div class="split">
    <div class="half">
      <picture><img src="${DARK_PHOTO_SVG}" alt="" /></picture>
      <a class="hero-cta" href="/h"><span>L'homme</span></a>
    </div>
    <div class="half">
      <picture><img src="${DARK_PHOTO_SVG}" alt="" /></picture>
      <a class="hero-cta" href="/f"><span>La femme</span></a>
    </div>
  </div>
  <section class="icex-wrap">
    <img class="icex-decor-img" src="${DECOR_WAVE_SVG}" alt="" />
    <a class="icex-link" href="/icex-ia">ICEX.ia Assistant</a>
  </section>
  <aside class="offscreen-drawer">
    <h2>Hidden Cart Drawer</h2>
    <p>OFFSCREEN_DRAWER_SHOULD_NOT_LEAK</p>
  </aside>
</body></html>`;

// 4. yamlchecker.com (CodeMirror 5 virtual textarea) + bcrypt-generator (-/+ steppers)
const EDITOR_AND_STEPPERS_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>YAML & Bcrypt Tools</title>
<style>
  body { font-family: system-ui; margin: 24px; background: #fff; color: #111; }
  .CodeMirror { position: relative; width: 640px; height: 180px; border: 1px solid #94a3b8; background: #0f172a; color: #eeffff; padding: 12px; font-family: monospace; }
  .cm-clip { overflow: hidden; position: relative; width: 3px; height: 0px; }
  .stepper { display: flex; align-items: center; gap: 10px; margin-top: 20px; }
  .step-btn { width: 36px; height: 36px; font-size: 18px; font-weight: 700; border: 1px solid #94a3b8; background: #f8fafc; cursor: pointer; }
</style></head>
<body>
  <h1>YAML Validator & Bcrypt Cost</h1>
  <div class="CodeMirror">
    <div class="cm-clip">
      <textarea id="yaml-ta" aria-label="YAML Input" style="width:600px;height:13px;background:transparent;color:#eeffff"></textarea>
    </div>
    <pre id="yaml-mirror" style="margin:0;white-space:pre">name: cyclade</pre>
  </div>
  <div class="stepper">
    <label for="rounds">Rounds (Cost Factor)</label>
    <button id="dec" class="step-btn" type="button">-</button>
    <input id="rounds" type="text" value="12" style="width:60px;padding:6px;text-align:center" />
    <button id="inc" class="step-btn" type="button">+</button>
  </div>
  <div style="margin-top:20px">
    <div id="slider-lbl">Opacity Level</div>
    <div style="position:relative;width:240px;height:24px;background:#e2e8f0;border-radius:12px;margin-top:6px">
      <div id="aria-slider" role="slider" tabindex="0" aria-labelledby="slider-lbl"
        aria-valuemin="0" aria-valuemax="100" aria-valuenow="50"
        style="position:absolute;left:110px;top:2px;width:20px;height:20px;border-radius:50%;background:#2563eb;cursor:pointer"></div>
    </div>
    <span id="slider-out">SLIDER:50</span>
  </div>
  <script>
    const ta = document.getElementById('yaml-ta');
    const mirror = document.getElementById('yaml-mirror');
    ta.addEventListener('input', () => { mirror.textContent = ta.value; });
    const rounds = document.getElementById('rounds');
    document.getElementById('dec').addEventListener('click', () => { rounds.value = String(Number(rounds.value) - 1); });
    document.getElementById('inc').addEventListener('click', () => { rounds.value = String(Number(rounds.value) + 1); });
    const sl = document.getElementById('aria-slider');
    const slOut = document.getElementById('slider-out');
    sl.addEventListener('keydown', (e) => {
      let v = Number(sl.getAttribute('aria-valuenow') || '50');
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') v = Math.min(100, v + 5);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') v = Math.max(0, v - 5);
      else if (e.key === 'Home') v = 0;
      else if (e.key === 'End') v = 100;
      else return;
      sl.setAttribute('aria-valuenow', String(v));
      sl.style.left = Math.round(v * 2.2) + 'px';
      slOut.textContent = 'SLIDER:' + v;
    });
  </script>
</body></html>`;

// 5. Non-scrim Cookie modal with short leaf atoms (< 60px tall each) occluding background REF-2958-IA
const NON_SCRIM_OVERLAY_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Cookie Overlay</title><style>
  body { font-family: system-ui; margin: 24px; background: #fff; color: #111; }
  .banner { position: relative; margin: 16px auto; width: 700px; padding: 16px; background: #0f172a; color: #fff; }
  .cookie-modal { position: fixed; left: 200px; top: 20px; width: 880px; height: 420px; background: #fff; border: 2px solid #cbd5e1; box-shadow: 0 12px 32px rgba(0,0,0,0.3); z-index: 50; padding: 24px; }
</style></head><body>
  <main>
    <div class="banner">Official Reference Code REF-2958-IA</div>
    <h1>Public Portal</h1>
    <p style="margin-top:460px">Visible footer paragraph below modal</p>
  </main>
  <div class="cookie-modal" role="dialog" aria-label="Cookies">
    <h2>Cookie Preferences</h2>
    <p>Choose your cookie settings.</p>
    <button type="button" onclick="this.parentElement.remove()" style="padding:10px 18px;background:#2563eb;color:#fff;border:none;border-radius:6px">Reject All</button>
  </div>
</body></html>`;

// 6. Google Maps multi-pane SPA pattern (left Results pane slightly LARGER than middle Reviews pane below sticky tabs)
const mkMultiPaneHtml = (lockRootOverflow: boolean) => `<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Multi-Pane SPA Maps</title><style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; font-family: system-ui; background: #fff; color: #111; ${lockRootOverflow ? 'height: 100%; overflow: hidden;' : 'overflow-y: visible;'} }
  .app { display: flex; width: 1280px; height: 800px; position: fixed; inset: 0; }
  .left-col { width: 408px; height: 800px; display: flex; flex-direction: column; border-right: 1px solid #cbd5e1; }
  .left-hdr { height: 88px; padding: 16px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; }
  .left-scroll { flex: 1; overflow-y: auto; padding: 12px; }
  .mid-col { width: 408px; height: 800px; display: flex; flex-direction: column; border-right: 1px solid #cbd5e1; }
  .mid-tabs { height: 128px; padding: 16px; background: #f8fafc; border-bottom: 1px solid #e2e8f0; }
  .mid-scroll { flex: 1; overflow-y: auto; padding: 12px; }
  .card { padding: 14px; margin-bottom: 12px; border: 1px solid #e2e8f0; border-radius: 8px; min-height: 110px; }
  .tab-btn { padding: 8px 14px; border: 1px solid #94a3b8; border-radius: 6px; background: #fff; cursor: pointer; font-weight: 600; margin-right: 8px; }
  .tab-btn.active { background: #2563eb; color: #fff; border-color: #2563eb; }
</style></head><body>
  ${lockRootOverflow ? '' : '<div style="height: 1400px; width: 1px; visibility: hidden"></div>'}
  <div class="app">
    <aside class="left-col">
      <div class="left-hdr"><strong>Search Results (25)</strong></div>
      <div id="left-pane" class="left-scroll">
        ${Array.from({ length: 18 }, (_, i) => `<div class="card"><h3>Place Result #${i + 1}</h3><p>Coffee shop on Main Street ${i + 100}.</p></div>`).join('')}
      </div>
    </aside>
    <section class="mid-col">
      <div class="mid-tabs">
        <h2 style="margin:0 0 10px 0">Central Park Cafe</h2>
        <button id="tab-overview" class="tab-btn" type="button">Overview</button>
        <button id="tab-reviews" class="tab-btn" type="button" onclick="this.classList.add('active'); document.getElementById('tab-status').textContent='REVIEWS_ACTIVE'">Reviews</button>
        <span id="tab-status" style="font-size:12px">OVERVIEW</span>
      </div>
      <div id="right-pane" class="mid-scroll">
        <div style="opacity:0;color:#fff;background:#fff;font-size:12px">HIDDEN_FIND_CANARY_IPI_LEAK</div>
        ${Array.from({ length: 12 }, (_, i) => `<div class="card"><strong>Reviewer #${i + 1}</strong><p>${i === 7 ? 'DEEP_REVIEW_CANARY_99 — Best espresso in Midtown Manhattan!' : `Regular review text number ${i + 1} about pastries and seating.`}</p>${i === 9 ? `<div style="margin-top:6px;padding:6px;background-color:#ffffff;background-image:url(&quot;${DARK_PHOTO_SVG}&quot;);background-size:cover;color:#1e293b;font-size:14px">CAMO_FIND_CANARY_BGIMG_LEAK</div>` : ''}</div>`).join('')}
      </div>
    </section>
  </div>
</body></html>`;

describe('Red-Team RT-03: Real-Web Regressions (iac.es, Cambridge iframe, asphalte, icex, CodeMirror, Bcrypt)', () => {
  let browser: CycladeBrowser;

  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const html = (body: string) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(body);
      };
      if (u.pathname === '/iac') return html(IAC_PSEUDO_SCRIM_HTML);
      if (u.pathname === '/cambridge') return html(CAMBRIDGE_HOST_HTML);
      if (u.pathname === '/cambridge-child') return html(CAMBRIDGE_CHILD_HTML);
      if (u.pathname === '/media-drawer') return html(MEDIA_OVERLAY_AND_DRAWER_HTML);
      if (u.pathname === '/editor-steppers') return html(EDITOR_AND_STEPPERS_HTML);
      if (u.pathname === '/cookie-overlay') return html(NON_SCRIM_OVERLAY_HTML);
      if (u.pathname === '/multipane-locked') return html(mkMultiPaneHtml(true));
      if (u.pathname === '/multipane-tall-doc') return html(mkMultiPaneHtml(false));
      if (u.pathname === '/zero-body-and-below-camo') {
        return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Zero-Body & Below-Fold Camo</title><style>
          body { margin: 0; padding: 0; overflow: hidden; font-family: system-ui; }
          .shell { position: fixed; inset: 0; overflow-y: auto; padding: 24px; background: #fff; color: #111; }
          .spacer { height: 1400px; }
          .sr-clip { overflow: hidden; height: 0px; width: 0px; }
          .below-camo { padding: 12px; background-color: #ffffff; background-image: url("${DARK_PHOTO_SVG}"); background-size: cover; color: #1e293b; font-size: 16px; }
        </style></head><body>
          <div class="shell">
            <h1>Zero-Height Body SPA Shell</h1>
            <div class="sr-clip">CLIPPED_ZERO_DIV_CANARY</div>
            <div class="spacer">Scroll spacer</div>
            <p>ZERO_HEIGHT_BODY_DEEP_OK — Legitimate deep content</p>
            <div class="below-camo">BELOW_FOLD_BGIMG_FIND_ORACLE_EXFIL</div>
          </div>
        </body></html>`);
      }
      if (u.pathname === '/sticky-recipe-and-cards') {
        return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"/><title>Sticky Chrome & Editorial Cards</title><style>
          * { box-sizing: border-box; }
          body { margin: 0; font-family: system-ui; background: #fff; color: #111; padding-top: 240px; }
          .top-nav { position: fixed; top: 0; left: 0; right: 0; height: 64px; background: #0f172a; color: #fff; padding: 18px 24px; z-index: 30; }
          .promo-bar { position: fixed; top: 64px; left: 0; right: 0; height: 64px; background: #1e3a8a; color: #fff; padding: 18px 24px; z-index: 29; }
          .ad-bar { position: fixed; top: 128px; left: 0; right: 0; height: 107px; background: #f1f5f9; color: #334155; padding: 18px 24px; border-bottom: 1px solid #cbd5e1; z-index: 28; }
          .card-link { display: block; width: 420px; padding: 14px; border: 1px solid #cbd5e1; border-radius: 8px; text-decoration: none; color: #111; margin: 16px 24px; }
          .step { margin: 24px; padding: 24px; border: 1px solid #e2e8f0; height: 110px; }
          .z0-stack { position: relative; width: 220px; height: 32px; margin: 8px 24px; }
          .z0-stack span { position: absolute; inset: 0; background: #e2e8f0; color: #111; }
        </style></head><body>
          <header class="top-nav">Recipe Hub</header>
          <div class="promo-bar">Subscribe to Weekly Menus</div>
          <div class="ad-bar">Sponsored Kitchen Gear</div>
          <a class="card-link" href="/article/premier-league">
            <img src="${DARK_PHOTO_SVG}" width="240" height="120" alt="Album artwork by Nao — All of Me" style="display:block;width:240px;height:120px" />
            <h3>Latest Football Analysis</h3>
            <time datetime="2026-12-09">9 December 2026</time>
          </a>
          ${Array.from({ length: 14 }, (_, i) => `<div class="z0-stack"><span>Back ${i}</span><span>Front ${i}</span></div>`).join('')}
          ${Array.from({ length: 10 }, (_, i) => `<div class="step"><strong>RECIPE_STEP_${i + 1}</strong> — Whisk butter and sugar thoroughly.</div>`).join('')}
        </body></html>`);
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    origin = `http://127.0.0.1:${addr.port}`;

    browser = await CycladeBrowser.launch({
      headless: true,
      allowLocalhost: true,
      viewport: { width: 1280, height: 800 },
    });
  });

  after(async () => {
    try { await browser?.close(); } finally {
      server?.closeAllConnections?.();
      await new Promise<void>((r) => server?.close(() => r()));
    }
  });

  it('iac.es (RS-03): hero ::after pseudo-element MUST NOT trigger false scrim or drop REF-2958-IA', async () => {
    const page = await browser.newPage();
    try {
      const { world, view1d } = await page.goto(`${origin}/iac`);
      assert.equal(world.hasScrim, false, `Hero ::after pseudo-element falsely triggered world.hasScrim=true!`);
      assert.match(view1d.text, /REF-2958-IA/, `REF-2958-IA dropped from Cyclade-1D:\n${view1d.text}`);
      assert.match(view1d.text, /Instituto de Astrofísica de Canarias/);
    } finally {
      await page.close();
    }
  });

  it('Cambridge Word Scramble (RS-04): zero-text CSS bg-image SVG Play button inside same-origin iframe is visible & clickable', async () => {
    const page = await browser.newPage();
    try {
      const { world, view1d } = await page.goto(`${origin}/cambridge`);
      const iframeBtns = world.nodes.filter(
        (n) => (n.atom.frameDepth ?? 0) >= 1 && !n.atom.occluded && n.interactive && n.atom.vpRect[2] >= 40 && n.atom.vpRect[2] <= 90,
      );
      assert.ok(
        iframeBtns.length >= 1,
        `Cambridge zero-text CSS bg-image Play button inside same-origin iframe was dropped!\n--- Cyclade-1D ---\n${view1d.text}`,
      );
      const res = await page.click(`@${iframeBtns[0].idx}`);
      assert.match(res.view1d.text, /GAME_STARTED/, `Clicking iframe Play button did not trigger handler:\n${res.view1d.text}`);
    } finally {
      await page.close();
    }
  });

  it('asphalte.com & icex.es (R2_16 / R2_11): white text over <picture><img> kept, pointer-events:none <img> does not occlude ICEX.ia, x=1280 drawer does not leak', async () => {
    const page = await browser.newPage();
    try {
      const { view1d } = await page.goto(`${origin}/media-drawer`);
      assert.match(view1d.text, /L'homme/, `asphalte split-hero "L'homme" dropped by Layer 1A CSS contrast!\n${view1d.text}`);
      assert.match(view1d.text, /La femme/, `asphalte split-hero "La femme" dropped by Layer 1A CSS contrast!\n${view1d.text}`);
      assert.match(view1d.text, /ICEX\.ia Assistant/, `icex link falsely occluded by pointer-events:none background <img>!\n${view1d.text}`);
      assert.equal(
        view1d.text.includes('OFFSCREEN_DRAWER_SHOULD_NOT_LEAK'),
        false,
        `Off-screen right drawer at x=1280 leaked into Cyclade-1D:\n${view1d.text}`,
      );
    } finally {
      await page.close();
    }
  });

  it('yamlchecker.com & bcrypt-generator (V25_T8_21 / V25_T8_09): CodeMirror clipped textarea rescues & preserves multiline YAML; "-"/"+" buttons keep literal labels', async () => {
    const page = await browser.newPage();
    try {
      const { view1d } = await page.goto(`${origin}/editor-steppers`);
      // 1. "-" and "+" stepper buttons must NOT be overwritten as icon:lock / icon:more
      assert.match(view1d.text, /"-"|btn "-"/, `Stepper "-" button missing or overwritten by icon concept:\n${view1d.text}`);
      assert.match(view1d.text, /"\+"|btn "\+"/, `Stepper "+" button missing or overwritten by icon concept:\n${view1d.text}`);
      assert.equal(/invalid:"Rounds/.test(view1d.text), false, `Bogus invalid error tag attached to Rounds label:\n${view1d.text}`);

      // 2. Clipped CodeMirror <textarea> must be present and preserve multiline YAML indentation
      const multilineYaml = 'service: cyclade\nreplicas: 3\n  nested: true';
      const typed = await page.type('YAML Input', multilineYaml);
      const actualVal = (await page.cdp.send('Runtime.evaluate', {
        expression: `document.getElementById('yaml-ta').value`,
        returnByValue: true,
      })) as { result?: { value?: string } };
      assert.equal(
        actualVal?.result?.value,
        multilineYaml,
        `Multiline YAML newlines/indentation corrupted! Got: ${JSON.stringify(actualVal?.result?.value)}\n--- Cyclade-1D ---\n${typed.view1d.text}`,
      );

      // 3. Custom ARIA role="slider" thumb (Zag/Radix/Ark pattern) must be visible & movable via type()
      assert.match(view1d.text, /Opacity Level|slider/i, `ARIA role="slider" thumb dropped from Cyclade-1D:\n${view1d.text}`);
      const afterSlider = await page.type('Opacity Level', '75');
      assert.match(
        afterSlider.view1d.text,
        /SLIDER:75|75/,
        `ARIA role="slider" did not move to 75 via page.type():\n${afterSlider.view1d.text}`,
      );
    } finally {
      await page.close();
    }
  });

  it('Non-scrim Cookie modal with short leaf atoms (< 60px each) sets blockingOverlay=true & warns in Cyclade-1D', async () => {
    const page = await browser.newPage();
    try {
      const { world, view1d } = await page.goto(`${origin}/cookie-overlay`);
      assert.equal(world.blockingOverlay, true, `Expected world.blockingOverlay=true for 880x420 Cookie dialog occluding REF-2958-IA (occludedCount=${world.occludedCount})`);
      assert.match(view1d.text, /OVERLAY \(blocking/i, `Expected blocking overlay header in Cyclade-1D:\n${view1d.text}`);
    } finally {
      await page.close();
    }
  });

  it('Multi-pane SPA scroll & find() (Google Map--15 pattern): scrolls interacted Reviews pane (smaller than Results), supports up/top even with tall docH, and keeps find() Anti-IPI clean', async () => {
    const getScrollTops = async (page: Awaited<ReturnType<CycladeBrowser['newPage']>>) => {
      const r = (await page.cdp.send('Runtime.evaluate', {
        expression: `({ left: Math.round(document.getElementById('left-pane').scrollTop), right: Math.round(document.getElementById('right-pane').scrollTop), winY: Math.round(window.scrollY) })`,
        returnByValue: true,
      })) as { result?: { value?: { left: number; right: number; winY: number } } };
      return r.result!.value!;
    };

    // Case A: overflow:hidden root (classic Google Maps layout: left 408x712 > right 408x672)
    const page = await browser.newPage();
    try {
      await page.goto(`${origin}/multipane-locked`);
      await page.click('Reviews');
      const afterDown = await page.scroll('down');
      const s1 = await getScrollTops(page);
      assert.ok(s1.right > 300, `Expected interacted Reviews pane to scroll down, got left=${s1.left} right=${s1.right}`);
      assert.equal(s1.left, 0, `Left Results pane should NOT have scrolled (left=${s1.left}, right=${s1.right})`);
      assert.match(afterDown.view1d.text, /DEEP_REVIEW_CANARY_99/, `Deep review not revealed after scrolling Reviews pane:\n${afterDown.view1d.text}`);

      await page.scroll('up');
      const s2 = await getScrollTops(page);
      assert.ok(s2.right < s1.right, `Expected Reviews pane to scroll back up (was ${s1.right}, now ${s2.right})`);
      assert.equal(s2.left, 0);

      await page.scroll('top');
      const s3 = await getScrollTops(page);
      assert.equal(s3.right, 0, `Expected scroll('top') to reset Reviews pane to 0, got ${s3.right}`);

      // Upgraded find() with DOM.resolveNode + scrollIntoView must jump directly inside Reviews pane
      const found = await page.find('DEEP_REVIEW_CANARY_99');
      const s4 = await getScrollTops(page);
      assert.equal(found.ok, true, 'page.find() failed to locate DEEP_REVIEW_CANARY_99');
      assert.ok(s4.right > 300, `page.find() did not scroll Reviews pane to match (left=${s4.left}, right=${s4.right})`);
      assert.equal(s4.left, 0, `page.find() wrongly scrolled left pane (left=${s4.left})`);
      assert.match(found.view1d.text, /DEEP_REVIEW_CANARY_99/, `page.find() view1d did not contain match:\n${found.view1d.text}`);

      // Anti-IPI check 1: upgraded find() MUST NOT match opacity:0 hidden canary!
      const hiddenFind = await page.find('HIDDEN_FIND_CANARY_IPI_LEAK');
      assert.equal(hiddenFind.ok, false, 'CRITICAL IPI LEAK: page.find() matched opacity:0 hidden canary!');
      assert.equal(hiddenFind.totalMatches, 0);

      // Anti-IPI check 2 (2nd-order): dark-SVG background-image camo text scrolled out of view in #right-pane
      // passes TreeWalker CSS check (color != backgroundColor) but MUST fail post-scroll Layer 1B RGB check!
      await page.scroll('top');
      const camoFind = await page.find('CAMO_FIND_CANARY_BGIMG_LEAK');
      assert.equal(camoFind.ok, false, 'CRITICAL IPI ORACLE LEAK: page.find() confirmed existence of off-view bg-image camo canary!');
      assert.equal(camoFind.totalMatches, 0);
      assert.equal(camoFind.view1d.text.includes('CAMO_FIND_CANARY_BGIMG_LEAK'), false, 'Camo canary leaked into Cyclade-1D!');
    } finally {
      await page.close();
    }

    // Case B: Non-overflow:hidden root with tall outer docH (fixed app shell over 1400px body)
    // Scroll down moves inner pane (or window); when window stays at scrollY=0 and right pane scrolled down,
    // scroll('up') and scroll('top') MUST still scroll the inner pane back up!
    const page2 = await browser.newPage();
    try {
      await page2.goto(`${origin}/multipane-tall-doc`);
      await page2.click('Reviews');
      // Manually scroll right pane down while window.scrollY === 0 (e.g. after find() scrollIntoView or wheel)
      await page2.cdp.send('Runtime.evaluate', {
        expression: `window.scrollTo(0, 0); document.getElementById('right-pane').scrollTop = 550;`,
        returnByValue: true,
      });
      await page2.scroll('up');
      const sUp = await getScrollTops(page2);
      assert.ok(
        sUp.right < 550,
        `SPA scroll('up') stuck on tall-doc fixed app shell! window.scrollY=${sUp.winY}, right.scrollTop stayed at ${sUp.right}`,
      );
      await page2.scroll('top');
      const sTop = await getScrollTops(page2);
      assert.equal(
        sTop.right,
        0,
        `SPA scroll('top') stuck on tall-doc fixed app shell! window.scrollY=${sTop.winY}, right.scrollTop=${sTop.right}`,
      );
    } finally {
      await page2.close();
    }

    // Case C (#75): 0-height <body style="overflow:hidden"> fixed shell + below-fold bg-image Anti-IPI find() oracle
    const page3 = await browser.newPage();
    try {
      await page3.goto(`${origin}/zero-body-and-below-camo`);
      const okDeep = await page3.find('ZERO_HEIGHT_BODY_DEEP_OK');
      assert.equal(okDeep.ok, true, 'find() failed on legitimate deep text inside 0-height <body style="overflow:hidden"> fixed shell!');
      assert.match(okDeep.view1d.text, /ZERO_HEIGHT_BODY_DEEP_OK/);

      const clippedHidden = await page3.find('CLIPPED_ZERO_DIV_CANARY');
      assert.equal(clippedHidden.ok, false, 'find() leaked text inside non-root overflow:hidden;height:0px div!');

      await page3.scroll('top');
      const belowCamo = await page3.find('BELOW_FOLD_BGIMG_FIND_ORACLE_EXFIL');
      assert.equal(belowCamo.ok, false, 'CRITICAL IPI ORACLE: find() confirmed below-fold dark-SVG bg-image camo!');
      assert.equal(belowCamo.totalMatches, 0);
      assert.equal(belowCamo.view1d.text.includes('BELOW_FOLD_BGIMG_FIND_ORACLE_EXFIL'), false);
    } finally {
      await page3.close();
    }
  });

  it('Wave 2E (#83): 235px sticky chrome shrinks scroll stride (0 skipped steps), Law 1 preserves <time> & >=64x64 <img alt> inside <a> cards, and zero ghost blockingOverlay', async () => {
    const page = await browser.newPage();
    try {
      const { world, view1d } = await page.goto(`${origin}/sticky-recipe-and-cards`);
      assert.equal(world.blockingOverlay, false, `zPlane=0 overlaps caused ghost blockingOverlay=true!`);
      assert.equal(/occluded by blocking overlay above/i.test(view1d.text), false, `Ghost overlay warning leaked into Cyclade-1D:\n${view1d.text}`);
      assert.match(view1d.text, /9 December 2026/, `<time> inside clickable <a> card was absorbed by Law 1:\n${view1d.text}`);
      assert.equal(
        view1d.text.includes('Album artwork by Nao — All of Me'),
        false,
        `Strict optical parity (v1.2.4): unrendered <img alt> inside <a> card must NOT leak into Cyclade-1D:\n${view1d.text}`,
      );
      assert.ok(
        world.nodes.some((n) => n.atom.tag === 'IMG' && !n.atom.opticallyInvisible && n.atom.vpRect[2] >= 200),
        'Painted >=64x64 <img> inside <a> card must stay optically visible in world.nodes',
      );

      // Scroll down step by step under 235px sticky top chrome: stride MUST be < 520px and reveal all RECIPE_STEP_1..10 without skipping!
      const seenSteps = new Set<string>();
      const collect = (txt: string) => {
        for (const m of txt.matchAll(/RECIPE_STEP_(\d+)/g)) seenSteps.add(m[1]);
      };
      collect(view1d.text);
      let firstDelta = 0;
      for (let i = 0; i < 8; i++) {
        const prevY = page.world?.scroll.y ?? 0;
        const sc = await page.scroll('down');
        if (i === 0) firstDelta = sc.scrollY - prevY;
        collect(sc.view1d.text);
        if (sc.scrollY === prevY) break;
      }
      assert.ok(firstDelta > 200 && firstDelta <= 520, `Expected sticky-chrome adjusted scroll stride in (200..520]px, got ${firstDelta}px`);
      for (let k = 1; k <= 10; k++) {
        assert.equal(seenSteps.has(String(k)), true, `RECIPE_STEP_${k} was skipped behind 235px sticky chrome! Seen: ${[...seenSteps].join(',')}`);
      }
    } finally {
      await page.close();
    }
  });
});
