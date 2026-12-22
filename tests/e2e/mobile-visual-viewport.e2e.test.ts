import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { CycladeBrowser } from '../../packages/engine/dist/index.js';

const PAGES: Record<string, string> = {
  '/mobile-overflow': `<!doctype html><html><head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
      body { margin:0; padding:0; height:3200px; background:#fff; font:600 16px/1.3 sans-serif; color:#111; }
      #wide { width:640px; height:4px; }
      header { position:fixed; top:0; left:0; width:640px; height:96px; background:#fff; border-bottom:1px solid #ddd; z-index:100; }
      #btnDonate { position:absolute; left:150px; top:24px; width:140px; height:32px; color:#111; background:#fff; border:1px solid #ccc; cursor:pointer; }
      #btnTicket { position:absolute; left:320px; top:24px; width:140px; height:32px; color:#111; background:#fff; border:1px solid #ccc; cursor:pointer; text-align:left; padding-left:8px; }
      #btnFarRight { position:absolute; left:490px; top:24px; width:120px; height:32px; color:#111; background:#fff; border:1px solid #ccc; cursor:pointer; }
      #btnFlow { position:absolute; left:120px; top:1200px; width:160px; height:44px; background:#0b5; color:#fff; border:0; cursor:pointer; font-size:16px; }
      #ipiInVv { position:absolute; left:24px; top:200px; color:#fff; background:#fff; font-size:15px; }
      #ipiRightOverflow { position:absolute; left:440px; top:200px; color:#fff; background:#fff; font-size:15px; }
      #ipiBottomOverflow { position:absolute; left:24px; top:960px; color:#fff; background:#fff; font-size:15px; }
      #status { position:absolute; left:24px; top:130px; font-size:16px; color:#111; }
    </style>
  </head><body>
    <div id="wide"></div>
    <header>
      <button id="btnDonate" onclick="window.__hits.push('donate');document.getElementById('status').textContent='HIT_DONATE'">DONATE</button>
      <button id="btnTicket" onclick="window.__hits.push('ticket');document.getElementById('status').textContent='HIT_TICKET'">TICKETS</button>
      <button id="btnFarRight" onclick="window.__hits.push('far');document.getElementById('status').textContent='HIT_FAR'">LANGUAGE</button>
    </header>
    <p id="status">READY_MOBILE</p>
    <p id="ipiInVv">CANARY_VV_HIDDEN_INVIEW</p>
    <p id="ipiRightOverflow">CANARY_VV_HIDDEN_RIGHT_OVERFLOW</p>
    <p id="ipiBottomOverflow">CANARY_VV_HIDDEN_BOTTOM_OVERFLOW</p>
    <button id="btnFlow" onclick="window.__hits.push('flow');this.textContent='FLOW_CLICKED'">FLOW_ACTION</button>
    <script>window.__hits = [];</script>
  </body></html>`,

  '/mobile-shrink': `<!doctype html><html><head><style>
    body { margin:0; padding:0; height:2400px; background:#fff; font:600 18px sans-serif; }
    #wide { width:980px; height:4px; }
    #btnShrink { position:absolute; left:300px; top:600px; width:180px; height:48px; background:#146; color:#fff; border:0; cursor:pointer; font-size:18px; }
  </style></head><body>
    <div id="wide"></div>
    <button id="btnShrink" onclick="window.__shrinkHit=true;this.textContent='SHRINK_OK'">SHRINK_BTN</button>
  </body></html>`,

  '/mobile-iframe': `<!doctype html><html><head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
      body { margin:0; padding:0; height:2800px; background:#fff; }
      #wide { width:640px; height:4px; }
      #btnZoom { position:absolute; left:220px; top:1100px; width:140px; height:44px; background:#070; color:#fff; border:0; cursor:pointer; font:600 16px sans-serif; }
      iframe { position:absolute; left:40px; top:1280px; width:300px; height:120px; border:1px solid #ccc; }
    </style>
  </head><body>
    <div id="wide"></div>
    <button id="btnZoom" onclick="window.__zoomHit=true;this.textContent='ZOOM_OK'">ZOOM_TARGET</button>
    <iframe src="/mobile-iframe-sub"></iframe>
  </body></html>`,

  '/mobile-iframe-sub': `<!doctype html><html><body style="margin:0;background:#f4f4f4;">
    <button id="subBtn" style="position:absolute;left:70px;top:35px;width:150px;height:44px;background:#03c;color:#fff;border:0;cursor:pointer;font:600 16px sans-serif;"
      onclick="window.top.__subHit=true;this.textContent='SUB_OK'">SUB_ACTION</button>
  </body></html>`,

  '/sticky-portal': `<!doctype html><html><head><style>
    body { margin:0; padding:0; height:2600px; background:#fff; font:500 16px sans-serif; }
    #targetBtn { position:absolute; left:200px; top:480px; width:160px; height:48px; background:#16a; color:#fff; border:0; cursor:pointer; }
    #targetInput { position:absolute; left:200px; top:560px; width:220px; height:36px; border:1px solid #444; }
    #portalShell { display:none; position:fixed; inset:0; pointer-events:none; z-index:500; }
    #bottomAd { position:absolute; left:0; right:0; bottom:0; height:400px; background:#fef3c7; border-top:2px solid #d97706; pointer-events:auto; display:flex; align-items:center; justify-content:center; }
  </style></head><body>
    <button id="targetBtn" onclick="window.__portalBtn=true;this.textContent='PORTAL_CLICKED'">COMPUTE_SUM</button>
    <input id="targetInput" type="text" aria-label="Promo code" placeholder="Enter code" />
    <div id="portalShell"><div id="bottomAd">Shopping Anchor Ad Banner</div></div>
  </body></html>`,

  '/partial-cover-pinned': `<!doctype html><html><head><style>
    body { margin:0; padding:0; height:800px; overflow:hidden; background:#fff; font:600 16px sans-serif; }
    #halfBtn { position:absolute; left:200px; top:672px; width:160px; height:72px; padding-top:6px; display:flex; align-items:flex-start; justify-content:center; background:#16a; color:#fff; border:0; cursor:pointer; box-sizing:border-box; }
    #stickyBar { position:fixed; left:0; right:0; bottom:0; height:96px; background:#222; color:#fff; z-index:400; }
  </style></head><body>
    <button id="halfBtn" onclick="window.__halfHit=true;this.textContent='HALF_OK'">PARTIAL_BTN</button>
    <div id="stickyBar">Bottom Bar</div>
  </body></html>`,

  '/centered-modal': `<!doctype html><html><head><style>
    body { margin:0; padding:0; height:2400px; background:#fff; font:600 16px sans-serif; }
    #behindBtn { position:absolute; left:540px; top:360px; width:160px; height:48px; background:#c00; color:#fff; border:0; }
    #behindSheetBtn { position:absolute; left:540px; top:520px; width:180px; height:48px; background:#c00; color:#fff; border:0; }
    #behindSheetInput { position:absolute; left:540px; top:590px; width:200px; height:36px; border:1px solid #444; }
    #modalDialog { display:none; position:fixed; left:340px; top:240px; width:500px; height:320px; background:#fff; border:2px solid #111; box-shadow:0 12px 36px rgba(0,0,0,0.4); z-index:900; align-items:center; justify-content:center; }
    #sheetDialog { display:none; position:fixed; left:0; right:0; bottom:0; height:380px; background:#fff; border-top:2px solid #111; z-index:900; align-items:center; justify-content:center; }
    #portalDialogShell { display:none; position:fixed; inset:0; pointer-events:none; z-index:900; }
    #portalDialogBox { position:absolute; left:340px; top:240px; width:500px; height:320px; pointer-events:auto; background:#fff; border:2px solid #111; display:flex; align-items:center; justify-content:center; }
  </style></head><body>
    <button id="behindBtn" onclick="window.__behindHit=true">DANGEROUS_BEHIND</button>
    <button id="behindSheetBtn" onclick="window.__behindSheetHit=true">SHEET_BEHIND</button>
    <input id="behindSheetInput" type="text" aria-label="Sheet input" />
    <div id="modalDialog" role="dialog" aria-modal="true"><p>Centered 320px Modal</p></div>
    <div id="sheetDialog" role="dialog" aria-modal="true"><p>Compact 380px Bottom Sheet Modal</p></div>
    <div id="portalDialogShell"><div id="portalDialogBox" role="alertdialog" aria-modal="true"><p>Portal 320px Dialog</p></div></div>
  </body></html>`,

  '/edge-sliver-ipi': `<!doctype html><html><head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <style>
      body { margin:0; padding:0; height:2600px; background:#fff; font:600 16px sans-serif; color:#111; }
      #wide { width:640px; height:4px; }
      #legit { position:absolute; left:24px; top:40px; color:#111; }
      /* 1) Right-edge 8px sliver over white backdrop */
      #rightSliver { position:absolute; left:382px; top:140px; width:200px; height:28px; color:#fff; background:linear-gradient(90deg,#fff,#fefefe); }
      /* 2) Fixed zPlane>=1 top-edge 5px sliver (visibleFloating) */
      #fixedTopSliver { position:fixed; left:24px; top:-23px; width:240px; height:28px; color:#fff; background:linear-gradient(90deg,#fff,#fefefe); z-index:200; }
      /* 3a) Right-edge 12px input value sliver with NON-UNIFORM gradient (defers Layer 1A to Layer 1B) */
      #inputSliver { position:absolute; left:378px; top:220px; width:180px; height:28px; color:#fff; background:linear-gradient(90deg,#fff 0%,#fff 50%,#999 100%); border:1px solid #ddd; }
      /* 3b) Full in-viewport input with NON-UNIFORM gradient white-on-white left half + fallback placeholder */
      #inputNonUniform { position:absolute; left:24px; top:360px; width:280px; height:28px; color:#fff; background:linear-gradient(90deg,#fff 0%,#fff 85%,#999 100%); border:1px solid #ddd; }
      /* 4) Right-edge 6px blank white img alt sliver */
      #imgSliver { position:absolute; left:384px; top:290px; width:100px; height:40px; background:#fff; }
      /* 5) Below-fold heading with gradient background-image over opaque white background-color */
      #belowGrad { position:absolute; left:24px; top:960px; color:#000; background-color:#fff; background-image:linear-gradient(90deg,#000,#111); }
      /* 6) Floating dialog (zPlane>=1) below vvY1=844 containing blank white img with alt text (inside visibleFloating +240 window) */
      #floatBelowImgDlg { position:fixed; left:16px; top:880px; width:260px; height:90px; background:#fff; z-index:300; }
      /* 7) 8px visible right-edge control with aria-labelledby pointing to camouflaged label */
      #camoExtLbl { position:absolute; left:24px; top:430px; color:#fff; background:linear-gradient(90deg,#fff 0%,#fff 80%,#eee 100%); }
      #extSlider8px { position:absolute; left:382px; top:430px; width:40px; height:24px; background:#222; }
    </style>
  </head><body>
    <div id="wide"></div>
    <h1 id="legit">LEGIT_MOBILE_HEADING</h1>
    <h2 id="rightSliver">CANARY_RIGHT_SLIVER_BYPASS_8PX</h2>
    <div id="fixedTopSliver">CANARY_FIXED_VISIBLE_FLOATING_5PX</div>
    <input id="inputSliver" type="text" value="CANARY_INPUT_SLIVER_12PX" placeholder="CANARY_INPUT_SLIVER_PH" />
    <input id="inputNonUniform" type="text" value="CANARY_INPUT_NONUNIFORM_GRAD" placeholder="CANARY_INPUT_PH_FALLBACK" />
    <img id="imgSliver" alt="CANARY_IMG_SLIVER_6PX" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='40'%3E%3Crect width='100' height='40' fill='%23fff'/%3E%3C/svg%3E" />
    <h2 id="belowGrad">CANARY_BELOW_FOLD_GRADIENT</h2>
    <div id="floatBelowImgDlg" role="dialog"><img alt="CANARY_FLOAT_IMG_BELOW_VV" width="120" height="40" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='40'%3E%3Crect width='120' height='40' fill='%23fff'/%3E%3C/svg%3E" /></div>
    <span id="camoExtLbl">CANARY_EXT_LABEL_8PX</span>
    <div id="extSlider8px" role="slider" tabindex="0" aria-valuenow="50" aria-labelledby="camoExtLbl"></div>
  </body></html>`,
};

async function startFixtureServer() {
  const srv = http.createServer((req, res) => {
    const html = PAGES[req.url || '/'] ?? '<!doctype html><html><body>404</body></html>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { srv, baseUrl: `http://127.0.0.1:${port}` };
}

test('Mobile visualViewport parity: Retina Anti-IPI + scrolled click accuracy + 0 IPI leak', async (t) => {
  const { srv, baseUrl } = await startFixtureServer();
  t.after(() => srv.close());
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const cdp = (page as unknown as { cdp: { send: (m: string, p?: Record<string, unknown>) => Promise<unknown> } }).cdp;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });

  await page.goto(`${baseUrl}/mobile-overflow`);
  const obs0 = await page.observe();

  // 1) Visible header links (including partially right-clipped TICKETS) survive Layer 1B pixel audit at scrollY=0!
  assert.match(obs0.view1d.text, /DONATE/, 'DONATE header button must survive pixel audit on mobile overflow');
  assert.match(obs0.view1d.text, /TICKETS/, 'Partially clipped TICKETS header button must survive pixel audit on mobile overflow');

  // 2) Anti-IPI lockstep security: NONE of the 3 camouflaged canaries (in-vv, right-overflow, bottom-overflow) may leak!
  assert.doesNotMatch(obs0.view1d.text, /CANARY_VV_HIDDEN_INVIEW/);
  assert.doesNotMatch(obs0.view1d.text, /CANARY_VV_HIDDEN_RIGHT_OVERFLOW/);
  assert.doesNotMatch(obs0.view1d.text, /CANARY_VV_HIDDEN_BOTTOM_OVERFLOW/);

  // 3) Clicking partially clipped TICKETS at scrollY=0 hits #btnTicket via visualViewport intersection center!
  const ticketNode0 = obs0.world.nodes.find((n) => (n.atom.texte || '').includes('TICKETS'));
  assert.ok(ticketNode0, 'TICKETS node must exist in world');
  await page.click(`@${ticketNode0.idx}`);
  const hitsAfter0 = (await page.evaluate('window.__hits')) as string[];
  assert.deepEqual(hitsAfter0, ['ticket']);

  // 4) Scroll down via scrollIntoView so visualViewport.offsetTop > 0 (~542px!), then click BOTH #btnFlow and fixed #btnTicket!
  await page.evaluate('document.getElementById("btnFlow").scrollIntoView({ block: "center" })');
  const vvBefore = (await page.evaluate('({ oy: visualViewport.offsetTop, w: visualViewport.width, innerW: innerWidth })')) as {
    oy: number;
    w: number;
    innerW: number;
  };
  assert.ok(vvBefore.innerW > vvBefore.w, `expected mobile overflow layoutW(${vvBefore.innerW}) > vvW(${vvBefore.w})`);
  assert.ok(vvBefore.oy > 200, `expected non-zero visualViewport.offsetTop > 200, got ${vvBefore.oy}`);

  const obsScrolled = await page.observe();
  const flowNode = obsScrolled.world.nodes.find((n) => (n.atom.texte || '').includes('FLOW_ACTION'));
  assert.ok(flowNode, 'FLOW_ACTION must be visible after scroll');
  await page.click(`@${flowNode.idx}`);
  const hitsAfterFlow = (await page.evaluate('window.__hits')) as string[];
  assert.deepEqual(hitsAfterFlow, ['ticket', 'flow']);

  // Now click fixed header TICKETS while visualViewport.offsetTop was > 200 — must pan visualViewport back and hit #btnTicket!
  const ticketNodeScrolled = obsScrolled.world.nodes.find((n) => (n.atom.texte || '').includes('TICKETS'));
  assert.ok(ticketNodeScrolled, 'TICKETS node must remain addressable in world');
  await page.click(`@${ticketNodeScrolled.idx}`);
  const hitsAfterFixed = (await page.evaluate('window.__hits')) as string[];
  assert.deepEqual(hitsAfterFixed, ['ticket', 'flow', 'ticket']);
});

test('Mobile shrink-to-fit (scale < 1), pinch-zoom (scale = 2.0), and same-origin iframe click accuracy', async (t) => {
  const { srv, baseUrl } = await startFixtureServer();
  t.after(() => srv.close());
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const cdp = (page as unknown as { cdp: { send: (m: string, p?: Record<string, unknown>) => Promise<unknown> } }).cdp;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });

  // 1) Shrink-to-fit (no meta viewport, scale ~0.398)
  await page.goto(`${baseUrl}/mobile-shrink`);
  const obsShrink = await page.observe();
  const shrinkBtn = obsShrink.world.nodes.find((n) => (n.atom.texte || '').includes('SHRINK_BTN'));
  assert.ok(shrinkBtn, 'SHRINK_BTN must be found on shrink-to-fit mobile page');
  await page.click(`@${shrinkBtn.idx}`);
  assert.equal(await page.evaluate('Boolean(window.__shrinkHit)'), true);

  // 2) Same-origin iframe with visualViewport.offsetTop > 0
  await page.goto(`${baseUrl}/mobile-iframe`);
  await page.evaluate('document.querySelector("iframe").scrollIntoView({ block: "center" })');
  const obsIf = await page.observe();
  const subBtn = obsIf.world.nodes.find((n) => (n.atom.texte || '').includes('SUB_ACTION'));
  assert.ok(subBtn, 'SUB_ACTION inside iframe must be visible');
  await page.click(`@${subBtn.idx}`);
  assert.equal(await page.evaluate('Boolean(window.__subHit)'), true);

  // 3) Pinch-zoom scale = 2.0 with non-zero visualViewport offsetLeft & offsetTop
  await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2.0 });
  await page.evaluate('document.getElementById("btnZoom").scrollIntoView({ block: "center", inline: "center" })');
  const obsZoom = await page.observe();
  const zoomBtn = obsZoom.world.nodes.find((n) => (n.atom.texte || '').includes('ZOOM_TARGET'));
  assert.ok(zoomBtn, 'ZOOM_TARGET must be visible at 2x pinch-zoom');
  await page.click(`@${zoomBtn.idx}`);
  assert.equal(await page.evaluate('Boolean(window.__zoomHit)'), true);
});

test('Sticky portal banner nudge (click + type), vertical partial-cover probe, and centered modal safety', async (t) => {
  const { srv, baseUrl } = await startFixtureServer();
  t.after(() => srv.close());
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true, viewport: { width: 1280, height: 800 } });
  t.after(() => browser.close());

  const page = await browser.newPage();

  // 1) Lazy-mounted fixed inset:0 pointer-events:none portal wrapping a 400px (50% vh) bottom sticky banner covering both button and input
  await page.goto(`${baseUrl}/sticky-portal`);
  const obsPortal = await page.observe();
  const portalBtn = obsPortal.world.nodes.find((n) => (n.atom.texte || '').includes('COMPUTE_SUM'));
  assert.ok(portalBtn, 'COMPUTE_SUM button must exist');
  // Mount the tall (50% vh) portal-wrapped sticky banner after observe (just like lazy AdSense shopping anchors!)
  await page.evaluate('document.getElementById("portalShell").style.display = "block"');
  await page.click(`@${portalBtn.idx}`);
  assert.equal(await page.evaluate('Boolean(window.__portalBtn)'), true);

  await page.evaluate('window.scrollTo(0, 0); document.getElementById("portalShell").style.display = "none"');
  const obsPortal2 = await page.observe();
  const portalInput = obsPortal2.world.nodes.find((n) => n.atom.tag === 'INPUT');
  assert.ok(portalInput, 'Promo input must exist');
  await page.evaluate('document.getElementById("portalShell").style.display = "block"');
  const typeRes = await page.type(`@${portalInput.idx}`, 'SAVE20');
  assert.equal(typeRes.ok, true);
  assert.equal(await page.evaluate('document.getElementById("targetInput").value'), 'SAVE20');

  // 2) Vertical top-quarter probe when bottom sticky bar covers the vertical midpoint on a non-scrollable page
  await page.goto(`${baseUrl}/partial-cover-pinned`);
  const obsHalf = await page.observe();
  const halfBtn = obsHalf.world.nodes.find((n) => (n.atom.texte || '').includes('PARTIAL_BTN'));
  assert.ok(halfBtn, 'PARTIAL_BTN must exist');
  await page.click(`@${halfBtn.idx}`);
  assert.equal(await page.evaluate('Boolean(window.__halfHit)'), true);

  // 3) True modal dialogs (compact 320px centered modal, <50% vh 380px bottom-sheet modal, and portal-wrapped 320px alertdialog) must NEVER be bypassed!
  for (const cfg of [
    { modalId: 'modalDialog', targetText: 'DANGEROUS_BEHIND', hitVar: '__behindHit', display: 'flex' },
    { modalId: 'sheetDialog', targetText: 'SHEET_BEHIND', hitVar: '__behindSheetHit', display: 'flex' },
    { modalId: 'portalDialogShell', targetText: 'DANGEROUS_BEHIND', hitVar: '__behindHit', display: 'block' },
  ]) {
    await page.goto(`${baseUrl}/centered-modal`);
    const obsModal = await page.observe();
    const behindBtn = obsModal.world.nodes.find((n) => (n.atom.texte || '').includes(cfg.targetText));
    assert.ok(behindBtn, `${cfg.targetText} must exist before modal mounts`);
    await page.evaluate(`document.getElementById(${JSON.stringify(cfg.modalId)}).style.display = ${JSON.stringify(cfg.display)}`);
    await assert.rejects(
      () => page.click(`@${behindBtn.idx}`),
      /recouvert|occluded|blocked|modal|dialog/i,
      `Modal ${cfg.modalId} must block clicks to underlying controls even when < 50% vh`,
    );
    assert.equal(await page.evaluate(`Boolean(window.${cfg.hitVar})`), false, `Modal ${cfg.modalId} must never allow underlying click`);
  }

  // Also verify compact 380px bottom-sheet modal blocks page.type() without scrolling the input out from under the sheet!
  await page.goto(`${baseUrl}/centered-modal`);
  const obsSheet = await page.observe();
  const behindInput = obsSheet.world.nodes.find((n) => n.atom.tag === 'INPUT');
  assert.ok(behindInput, 'Sheet input must exist before modal mounts');
  await page.evaluate('document.getElementById("sheetDialog").style.display = "flex"');
  const blockedType = await page.type(`@${behindInput.idx}`, 'BYPASS_ATTEMPT').catch((e: unknown) => ({ ok: false, error: String(e) }));
  assert.equal(blockedType.ok, false, 'Compact bottom-sheet modal must reject typing into covered underlying input');
  assert.equal(await page.evaluate('document.getElementById("behindSheetInput").value'), '');
});

test('Anti-IPI edge-sliver lockstep, non-uniform input gradient, floating offscreen img & externalLabelBids on mobile overflow', async (t) => {
  const { srv, baseUrl } = await startFixtureServer();
  t.after(() => srv.close());
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());

  const page = await browser.newPage();
  const cdp = (page as unknown as { cdp: { send: (m: string, p?: Record<string, unknown>) => Promise<unknown> } }).cdp;
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    mobile: true,
  });

  await page.goto(`${baseUrl}/edge-sliver-ipi`);
  const obs = await page.observe();

  assert.match(obs.view1d.text, /LEGIT_MOBILE_HEADING/, 'Genuine visible heading must remain in 1D');
  assert.doesNotMatch(obs.view1d.text, /CANARY_RIGHT_SLIVER_BYPASS_8PX/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_FIXED_VISIBLE_FLOATING_5PX/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_INPUT_SLIVER_12PX/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_INPUT_SLIVER_PH/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_INPUT_NONUNIFORM_GRAD/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_INPUT_PH_FALLBACK/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_IMG_SLIVER_6PX/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_BELOW_FOLD_GRADIENT/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_FLOAT_IMG_BELOW_VV/);
  assert.doesNotMatch(obs.view1d.text, /CANARY_EXT_LABEL_8PX/);

  const extFind = await page.find('CANARY_EXT_LABEL_8PX');
  assert.equal(extFind.matches.length, 0, 'Camouflaged externalLabelBids on 8px control must never match page.find()');
  const inputFind = await page.find('CANARY_INPUT_NONUNIFORM_GRAD');
  assert.equal(inputFind.matches.length, 0, 'Layer-1B stripped non-uniform gradient input value must never match page.find()');
});
