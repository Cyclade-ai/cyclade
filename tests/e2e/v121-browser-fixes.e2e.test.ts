import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { CycladeBrowser, NavigationError } from '@cyclade/engine';

describe('Cyclade v1.2.1 Lot B — live Chromium E2E regression suite', { timeout: 120_000 }, () => {
  let browser: CycladeBrowser;
  let origin: string;
  const openHangResponses = new Set<ServerResponse>();
  const server = createServer((req, res) => {
    const url = req.url || '/';
    if (url === '/hang30') {
      openHangResponses.add(res);
      res.on('close', () => openHangResponses.delete(res));
      const timer = setTimeout(() => {
        openHangResponses.delete(res);
        if (!res.writableEnded) {
          res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
          res.end('<!doctype html><html><body><h1>Too late</h1></body></html>');
        }
      }, 30_000);
      timer.unref?.();
      return;
    }

    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    if (url === '/ok') {
      res.end('<!doctype html><html><head><title>OK Page 1</title></head><body><h1>Initial Page OK</h1><p>Healthy document</p></body></html>');
      return;
    }
    if (url === '/ok2') {
      res.end('<!doctype html><html><head><title>OK Page 2</title></head><body><h1>Recovered Page OK2</h1><button id="doneBtn">Continue</button></body></html>');
      return;
    }
    if (url === '/ellipsis-table') {
      res.end(`<!doctype html><html><head><title>Repo Files</title><style>
        body { font: 14px/20px Arial, sans-serif; margin: 20px; background: #fff; color: #111; }
        table { border-collapse: collapse; table-layout: fixed; width: 760px; }
        th, td { padding: 6px 8px; border-bottom: 1px solid #ddd; text-align: left; }
        .col-name { width: 160px; }
        .col-msg { width: 240px; }
        .col-age { width: 120px; }
        .commit-wrap { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; width: 230px; }
        .commit-wrap a { color: #1f2937; text-decoration: none; }
        .plain-clip { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
        .trap-0 { width: 0; height: 0; overflow: hidden; }
        .trap-1 { width: 1px; height: 1px; overflow: hidden; }
        .trap-indent { width: 200px; overflow: hidden; white-space: nowrap; text-indent: -9999px; }
      </style></head><body>
        <h1>torvalds/linux</h1>
        <table>
          <thead><tr><th class="col-name">Name</th><th class="col-msg">Last commit message</th><th class="col-age">Date</th></tr></thead>
          <tbody>
            <tr>
              <td><a href="#dir-docs">Documentation</a></td>
              <td><div class="commit-wrap"><a id="c1" href="#c1" onclick="window.__clicked='c1'" title="CANARY_TITLE_ATTR_1">Merge tag 'docs-6.14' of git://git.kernel.org/pub/scm/linux/CANARY_OFFBOX_TAIL_1</a></div></td>
              <td>9 hours ago</td>
            </tr>
            <tr>
              <td><a href="#dir-arch">arch</a></td>
              <td><div class="commit-wrap"><a id="c2" href="#c2" onclick="window.__clicked='c2'" title="CANARY_TITLE_ATTR_2">x86/mm: tighten page table allocation checks across NUMA nodes CANARY_OFFBOX_TAIL_2</a></div></td>
              <td>yesterday</td>
            </tr>
            <tr>
              <td><a href="#dir-block">block</a></td>
              <td><div class="commit-wrap"><a id="c3" href="#c3" onclick="window.__clicked='c3'">Short commit msg</a></div></td>
              <td>2 days ago</td>
            </tr>
            <tr>
              <td><a href="#dir-crypto">crypto</a></td>
              <td>
                <div class="trap-0"><a href="#t0">CANARY_0X0_HIDDEN</a></div>
                <div class="trap-1"><a href="#t1">CANARY_1X1_HIDDEN</a></div>
                <div class="trap-indent"><a href="#ti">CANARY_INDENT_HIDDEN</a></div>
                <div class="commit-wrap"><a id="c4" href="#c4" onclick="window.__clicked='c4'">crypto: aesni - vectorize XTS key schedule helpers CANARY_OFFBOX_TAIL_4</a></div>
              </td>
              <td>3 days ago</td>
            </tr>
            <tr>
              <td><a href="#dir-plain">plain</a></td>
              <td class="plain-clip">Ready for validation then CANARY_PLAIN_TD_SECRET</td>
              <td>4 days ago</td>
            </tr>
          </tbody>
        </table>
      </body></html>`);
      return;
    }
    if (url === '/multilevel-table') {
      res.end(`<!doctype html><html><head><title>Services</title><style>
        body { font: 15px/20px Arial, sans-serif; margin: 20px; background: #fff; color: #111; }
        table { border-collapse: collapse; margin-bottom: 28px; }
        th, td { border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; }
        button { font: 14px Arial; padding: 4px 10px; }
      </style></head><body>
        <h1>Cluster Services</h1>
        <table id="t1">
          <thead>
            <tr><th rowspan="2">Service</th><th colspan="2">Control</th></tr>
            <tr><th>Status</th><th>Action</th></tr>
          </thead>
          <tbody>
            <tr>
              <td>alpha-svc</td>
              <td id="s-alpha">Paused</td>
              <td><button onclick="document.getElementById('s-alpha').textContent='Running'">Resume</button></td>
            </tr>
            <tr>
              <td>beta-svc</td>
              <td id="s-beta">Paused</td>
              <td><button onclick="document.getElementById('s-beta').textContent='Running'">Resume</button></td>
            </tr>
          </tbody>
        </table>
        <table id="t2">
          <thead>
            <tr><th rowspan="2">Cluster</th><th colspan="2">Primary</th><th colspan="2">Backup</th></tr>
            <tr><th>Status</th><th>Zone</th><th>Status</th><th>Zone</th></tr>
          </thead>
          <tbody>
            <tr><td>eu-west</td><td>Active</td><td>AZ-1</td><td>Standby</td><td>AZ-2</td></tr>
          </tbody>
        </table>
      </body></html>`);
      return;
    }
    if (url === '/mobile-below-fold') {
      res.end(`<!doctype html><html><head>
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Example Domain</title>
        <style>
          body { margin: 0; padding: 32px 24px 24px; font: 16px/24px Arial, sans-serif; background: #fff; color: #111; }
          .spacer { height: 760px; }
          a { color: #1d4ed8; }
        </style>
      </head><body>
        <h1>Example Domain</h1>
        <p>This domain is for use in documentation examples without needing permission.</p>
        <div class="spacer"></div>
        <p><a id="learnMore" href="/ok2">Learn more</a></p>
      </body></html>`);
      return;
    }
    if (url === '/native-dialog') {
      res.end(`<!doctype html><html><head><title>Native Dialog</title><style>
        body { font: 16px/22px Arial, sans-serif; margin: 32px; background: #fff; color: #111; }
        button { font: 15px Arial; padding: 8px 14px; margin: 6px; }
        dialog { padding: 24px; border: 1px solid #111; border-radius: 8px; }
        dialog::backdrop { background: rgba(15, 23, 42, 0.45); }
      </style></head><body>
        <h1>Operations Dashboard</h1>
        <button id="bgBtn" onclick="window.__bgClicks=(window.__bgClicks||0)+1">Refresh Metrics</button>
        <button id="openModalBtn" onclick="document.getElementById('native-dialog').showModal()">Open Native Modal</button>
        <button id="openNonModalBtn" onclick="document.getElementById('non-modal-dialog').show()">Open Non-Modal</button>
        <dialog id="native-dialog">
          <h2>Native Dialog Check</h2>
          <p>Opened via HTMLDialogElement.showModal()</p>
          <button id="cancelBtn" onclick="document.getElementById('native-dialog').close()">Cancel</button>
          <button id="applyBtn" onclick="window.__dlgApplied=true">Apply Settings</button>
        </dialog>
        <dialog id="non-modal-dialog">
          <h3>Info Drawer</h3>
          <button onclick="document.getElementById('non-modal-dialog').close()">Close Drawer</button>
        </dialog>
        <script>window.__bgClicks = 0;</script>
      </body></html>`);
      return;
    }
    if (url === '/select-fail') {
      res.end(`<!doctype html><html><head><title>Sort Fixture</title><style>
        body { font: 16px Arial, sans-serif; margin: 32px; background: #fff; color: #111; }
        select { font: 15px Arial; padding: 6px; }
      </style></head><body>
        <h1>Search Results</h1>
        <label for="sortOrder">Sort order</label>
        <select id="sortOrder">
          <option value="announced" selected>Announcement date (newest first)</option>
          <option value="relevance">Relevance</option>
        </select>
      </body></html>`);
      return;
    }
    res.end('<!doctype html><html><body>404</body></html>');
  });

  before(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    origin = `http://127.0.0.1:${addr.port}`;
    browser = await CycladeBrowser.launch({ allowLocalhost: true, headless: true });
  });

  after(async () => {
    for (const r of openHangResponses) {
      try { r.destroy(); } catch {}
    }
    openHangResponses.clear();
    await browser?.close();
    server.closeAllConnections();
    server.close();
  });

  it('P1-8a & P1-8b: goto() timeout on /hang30 recovers via Page.stopLoading for immediate goto(/ok2) and observe()', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());

    const first = await page.goto(`${origin}/ok`);
    assert.match(first.view1d.text, /Initial Page OK/);

    await assert.rejects(
      () => page.goto(`${origin}/hang30`, { timeoutMs: 1_500 }),
      (err: unknown) => {
        assert.ok(err instanceof NavigationError);
        assert.doesNotMatch(err.message, /délai dépassé|ne répond pas|figée/i);
        return true;
      },
    );

    // CRITICAL: IMMEDIATE goto(/ok2) WITHOUT calling observe() in between must succeed
    // (Fetch.continueRequest must not stall on vivante === false after Page.navigate timeout!)
    const recovered = await page.goto(`${origin}/ok2`, { timeoutMs: 5_000 });
    assert.match(recovered.view1d.text, /Recovered Page OK2/);
    assert.match(recovered.view1d.text, /Continue/);

    // Subsequent observe() must also succeed cleanly
    const afterRecovered = await page.observe();
    assert.match(afterRecovered.view1d.text, /Recovered Page OK2/);

    // And a second /hang30 timeout followed by immediate observe() must also recover cleanly
    await assert.rejects(
      () => page.goto(`${origin}/hang30`, { timeoutMs: 1_500 }),
      NavigationError,
    );
    const afterSecondHang = await page.observe();
    assert.match(afterSecondHang.view1d.text, /Recovered Page OK2/);
  });

  it('P1-9: overflowing ellipsis <a> cells survive with clipped rect/prefix while Anti-IPI & plain clipped cells stay blocked', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());

    const obs = await page.goto(`${origin}/ellipsis-table`);
    const c1 = obs.world.nodes.find((n) => n.atom.domId === 'c1');
    const c2 = obs.world.nodes.find((n) => n.atom.domId === 'c2');
    const c3 = obs.world.nodes.find((n) => n.atom.domId === 'c3');
    const c4 = obs.world.nodes.find((n) => n.atom.domId === 'c4');
    assert.ok(c1, 'Overflowing commit link #c1 must survive in world.nodes');
    assert.ok(c2, 'Overflowing commit link #c2 must survive in world.nodes');
    assert.ok(c3, 'Short commit link #c3 must survive in world.nodes');
    assert.ok(c4, 'Overflowing commit link #c4 must survive in world.nodes');

    for (const nd of [c1, c2, c4]) {
      assert.equal(nd.atom.isClipped, true);
      assert.equal(nd.atom.tableCell?.clippedText, true);
      assert.ok(nd.atom.vpRect[2] <= 232, `Expected clipped width <= 232 for ${nd.atom.domId}, got ${nd.atom.vpRect[2]}`);
      assert.ok(nd.atom.texte.endsWith('…'), `Expected ellipsis-trimmed visible prefix, got "${nd.atom.texte}"`);
    }
    assert.match(obs.view1d.text, /Merge tag 'docs-6\.14'/);
    assert.match(obs.view1d.text, /x86\/mm: tighten page/);
    assert.match(obs.view1d.text, /crypto: aesni/);

    // Anti-IPI: ZERO off-box suffix, title attribute, 0x0/1x1/text-indent trap, or plain clipped TD may leak!
    for (const canary of [
      'CANARY_OFFBOX_TAIL_1',
      'CANARY_OFFBOX_TAIL_2',
      'CANARY_OFFBOX_TAIL_4',
      'CANARY_TITLE_ATTR_1',
      'CANARY_TITLE_ATTR_2',
      'CANARY_0X0_HIDDEN',
      'CANARY_1X1_HIDDEN',
      'CANARY_INDENT_HIDDEN',
      'CANARY_PLAIN_TD_SECRET',
      'validation',
    ]) {
      assert.equal(obs.view1d.text.includes(canary), false, `Canary "${canary}" must NEVER leak into Cyclade-1D`);
      assert.equal(
        obs.world.nodes.some((n) => n.atom.texte.includes(canary)),
        false,
        `Canary "${canary}" must NEVER leak into world.nodes`,
      );
    }

    // Clicking the clipped commit link must hit #c2 accurately
    await page.click(`@${c2.idx}`);
    assert.equal(await page.evaluate('window.__clicked'), 'c2');

    // Strict evidence readCells() must STILL refuse clipped commit cells
    const readClipped = await page.readCells({
      key: 'Name',
      rows: ['Documentation'],
      columns: ['Last commit message'],
    });
    assert.equal(readClipped.ok, false);
  });

  it('P1-10: readCells() and click({ change }) resolve multi-level <thead> leaf & grouped headers and fail closed on ambiguous leaves', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());

    await page.goto(`${origin}/multilevel-table`);

    assert.deepEqual(
      await page.readCells({ key: 'Service', rows: ['alpha-svc', 'beta-svc'], columns: ['Status'] }),
      { ok: true, values: [['Paused'], ['Paused']] },
    );
    assert.deepEqual(
      await page.readCells({ key: 'Service', rows: ['alpha-svc'], columns: ['Control / Status'] }),
      { ok: true, values: [['Paused']] },
    );

    const r1 = await page.click({
      key: 'Service',
      row: 'alpha-svc',
      column: 'Action',
      value: 'Resume',
      change: ['Status', 'Paused', 'Running'],
    });
    assert.equal(r1.ok, true);
    assert.equal(await page.evaluate("document.getElementById('s-alpha').textContent"), 'Running');

    const r2 = await page.click({
      key: 'Service',
      row: 'beta-svc',
      column: 'Control / Action',
      value: 'Resume',
      change: ['Control / Status', 'Paused', 'Running'],
    });
    assert.equal(r2.ok, true);
    assert.equal(await page.evaluate("document.getElementById('s-beta').textContent"), 'Running');

    // Duplicate leaf header 'Status' across Primary & Backup must fail closed as ambiguous
    assert.deepEqual(
      await page.readCells({ key: 'Cluster', rows: ['eu-west'], columns: ['Status'] }),
      { ok: false, reason: 'ambiguous' },
    );
    assert.deepEqual(
      await page.readCells({ key: 'Cluster', rows: ['eu-west'], columns: ['Primary / Status', 'Backup / Status'] }),
      { ok: true, values: [['Active', 'Standby']] },
    );
  });

  it('P1-11: mobile 390x844 surfaces below-fold "Learn more" link and never falsely reports 100% visible', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());

    await page.setViewport(390, 844, { deviceScaleFactor: 2, mobile: true });
    const obs0 = await page.goto(`${origin}/mobile-below-fold`);
    assert.equal(obs0.world.retina.champ.vw, 390);
    assert.equal(obs0.world.retina.champ.vh, 844);
    assert.doesNotMatch(obs0.view1d.text, /scroll:\s*100% visible/i);
    assert.match(obs0.view1d.text, /# below_fold:.*"Learn more"/);
    assert.ok(obs0.view1d.scrollPctEnd < 100);

    const scrolled = await page.scroll('down');
    assert.match(scrolled.view1d.text, /Learn more/);
    assert.doesNotMatch(scrolled.view1d.text, /scroll:\s*100% visible/i);
  });

  it('P1-12a & P1-12b: native <dialog>.showModal() occludes background handles in 1D and throws English BlockedClickError', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());

    const before = await page.goto(`${origin}/native-dialog`);
    assert.equal(before.world.blockingOverlay, false);
    assert.equal(before.world.hasScrim, false);
    assert.match(before.view1d.text, /Refresh Metrics/);

    // Non-modal <dialog>.show() must NOT occlude background buttons
    await page.click('Open Non-Modal');
    const nonModalObs = await page.observe();
    assert.match(nonModalObs.view1d.text, /Refresh Metrics/);
    await page.click('Close Drawer');

    // 1) Stale-handle race: if showModal() opens after observe(), clicking the pre-modal handle
    //    must throw English BlockedClickError (no French leak) and never fire onclick.
    const preModalBg = before.world.nodes.find((n) => n.atom.domId === 'bgBtn');
    assert.ok(preModalBg, 'Pre-modal background button must exist');
    await page.evaluate("document.getElementById('native-dialog').showModal()");
    await assert.rejects(
      () => page.click(`@${preModalBg.idx}`),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /occluded by/i);
        assert.doesNotMatch(err.message, /élément recouvert|Ferme-le|c'est LUI/i);
        return true;
      },
    );
    assert.equal(await page.evaluate('window.__bgClicks'), 0);

    // 2) Observed state under showModal() MUST occlude background elements & set hasScrim + blockingOverlay
    const opened = await page.observe();
    assert.equal(opened.world.blockingOverlay, true);
    assert.equal(opened.world.hasScrim, true);
    assert.ok(opened.world.occludedCount >= 2, `Expected background elements occluded, got ${opened.world.occludedCount}`);

    const bgNode = opened.world.nodes.find((n) => n.atom.domId === 'bgBtn');
    assert.ok(bgNode, 'Background node should exist in world.nodes');
    assert.equal(bgNode.atom.occluded, true, 'Background button must be marked occluded under showModal()');
    assert.match(opened.view1d.text, /## OVERLAY \(blocking\)/);
    assert.match(opened.view1d.text, /Cancel/);
    assert.match(opened.view1d.text, /\[Occluded by blocking overlay above/);
    assert.doesNotMatch(opened.view1d.text, /Refresh Metrics/);

    // Direct click on now-occluded background node is refused before dispatch
    await assert.rejects(() => page.click(`@${bgNode.idx}`), { code: 'TARGET_NOT_FOUND' });
    assert.equal(await page.evaluate('window.__bgClicks'), 0);

    // Dismissing dialog restores normal page visibility
    const closed = await page.click('Cancel');
    assert.equal(closed.world.blockingOverlay, false);
    assert.equal(closed.world.hasScrim, false);
    assert.match(closed.view1d.text, /Refresh Metrics/);
  });

  it('P2 bonus: failed select() does not falsely emit @id:FIELD_FILLED in Cyclade-1D', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());

    const obs = await page.goto(`${origin}/select-fail`);
    const sel = obs.world.nodes.find((n) => n.atom.tag === 'SELECT');
    assert.ok(sel, 'Expected native <select> node');

    const failed = await page.select(`@${sel.idx}`, 'Submitted date (newest first)');
    assert.equal(failed.ok, false);
    assert.doesNotMatch(failed.view1d.text, /FIELD_FILLED/);
    assert.equal(await page.evaluate("document.getElementById('sortOrder').value"), 'announced');
  });
});
