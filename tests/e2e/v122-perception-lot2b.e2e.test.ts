/**
 * Cyclade v1.2.2 Step 5 (Lot 2B) — Slider `<p>` Labels, `maree.info` Tables & Per-Table
 * `incompleteVisibleTables`, Non-`<button>` `+/-` Icons, `cineco.org` Layout & `focus` Intra-Viewport E2E.
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { CycladeBrowser, projectWorldTo1D } from '@cyclade/engine';
import { projectCells } from '../../packages/engine/src/browser/evidence';

let server: http.Server;
let origin = '';

function sliderPageHtml(): string {
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Slider Filters</title>
<style>
  body { font-family: sans-serif; padding: 24px; background: #fff; color: #111; }
  .search-wrap { margin-bottom: 24px; }
  .filter-box { width: 280px; padding: 14px; border: 1px solid #cbd5e1; border-radius: 8px; background: #f8fafc; margin-bottom: 20px; }
  .filter-box p { margin: 0 0 8px; font-weight: 600; font-size: 14px; }
  input[type="range"] { width: 220px; }
</style></head><body>
  <div class="search-wrap">
    <p>Welcome to our store. Browse our catalog below.</p>
    <input id="top-search" type="search" placeholder="Search items" />
  </div>
  <div class="filter-box">
    <p>Prix maximum</p>
    <input id="price-slider" type="range" min="0" max="1000" value="400" />
  </div>
  <ul>
    <li>Unrelated list item</li>
  </ul>
  <input id="after-li" type="text" placeholder="Notes" />
</body></html>`;
}

function mareeTableHtml(): string {
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Horaires Marées</title>
<style>
  body { font-family: sans-serif; padding: 20px; background: #fff; color: #0f172a; }
  table { border-collapse: collapse; width: 640px; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 12px; text-align: left; }
  tbody tr { cursor: pointer; }
  td a { color: #0369a1; text-decoration: none; }
</style></head><body>
  <h1>Horaires des marées</h1>
  <table id="tides">
    <thead>
      <tr><th>Jour</th><th>PM</th><th>BM</th><th>Coeff</th><th>Note</th></tr>
    </thead>
    <tbody>
      <tr>
        <td><a href="/day/23">Mer. <b>23</b></a></td>
        <td>06h48<br>19h17</td>
        <td>00h32<br>12h55</td>
        <td><span>85</span><br><span>82</span></td>
        <td>05h10<br>17h20<button type="button">+</button></td>
      </tr>
      <tr>
        <td><a href="/day/24">Jeu. <b>24</b></a></td>
        <td>07h35<br>20h02</td>
        <td>01h18<br>13h41</td>
        <td><span>78</span><br><span>74</span></td>
        <td>06h00<br>18h10<button type="button">+</button></td>
      </tr>
    </tbody>
  </table>
</body></html>`;
}

function twoTablesBudgetHtml(): string {
  const bigRows = Array.from({ length: 80 }, (_, i) =>
    `<tr><td>LOG-${1000 + i}</td><td>Event message row ${i}</td><td>OK</td></tr>`,
  ).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Multi-Table Budget</title>
<style>
  body { font-family: sans-serif; padding: 12px; background: #fff; color: #111; font-size: 12px; }
  table { border-collapse: collapse; margin-bottom: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 2px 8px; line-height: 16px; }
</style></head><body>
  <table id="small-summary">
    <thead><tr><th>Ref</th><th>Status</th></tr></thead>
    <tbody>
      <tr><td>TK-10</td><td>Active</td></tr>
      <tr><td>TK-11</td><td>Closed</td></tr>
    </tbody>
  </table>
  <table id="huge-logs">
    <thead><tr><th>LogId</th><th>Message</th><th>State</th></tr></thead>
    <tbody>${bigRows}</tbody>
  </table>
</body></html>`;
}

function stepperIconsHtml(): string {
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Stepper Icons</title>
<style>
  body { font-family: sans-serif; padding: 24px; background: #fff; color: #111; }
  .stepper { display: flex; align-items: center; gap: 16px; }
  .ic-btn {
    position: relative; width: 32px; height: 32px; border-radius: 50%;
    border: 1px solid #1e293b; background: #fff; cursor: pointer;
    display: inline-flex; align-items: center; justify-content: center;
  }
  #qty-minus::before {
    content: ""; position: absolute; width: 12px; height: 2px;
    background: #0f172a; top: 50%; left: 50%; transform: translate(-50%, -50%);
  }
  #qty-minus-solid {
    position: relative; width: 32px; height: 32px; border-radius: 6px;
    background: #e2e8f0; cursor: pointer; display: inline-block;
  }
  #qty-minus-solid::before {
    content: ""; position: absolute; width: 12px; height: 2px;
    background: #0f172a; top: 50%; left: 50%; transform: translate(-50%, -50%);
  }
  #fake-blank {
    width: 32px; height: 32px; background: #fff; cursor: pointer; display: inline-block;
  }
</style></head><body>
  <h1>Quantité</h1>
  <div class="stepper">
    <span id="qty-minus" class="ic-btn" aria-label="Decrease quantity" onclick="document.getElementById('qty').textContent='1'"></span>
    <span id="qty">2</span>
    <div id="qty-plus" class="ic-btn" aria-label="Increase quantity" onclick="document.getElementById('qty').textContent='3'">
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        <line x1="2" y1="7" x2="12" y2="7" stroke="#0f172a" stroke-width="2"/>
        <line x1="7" y1="2" x2="7" y2="12" stroke="#0f172a" stroke-width="2"/>
      </svg>
    </div>
    <span id="qty-minus-solid" aria-label="Solid minus" onclick="document.getElementById('qty').textContent='0'"></span>
    <span id="fake-blank" aria-label="INJECTED_ICON_CANARY"></span>
  </div>
</body></html>`;
}

function cinecoLayoutHtml(): string {
  const films = [
    ['Le Comte de Monte-Cristo', 'Drame · 2h58 · VF'],
    ['Anatomie d\'une chute', 'Thriller · 2h31 · VOST'],
    ['La Zone d\'intérêt', 'Historique · 1h45 · VOST'],
    ['Dune : Deuxième Partie', 'Sci-Fi · 2h46 · VOST'],
    ['Un p\'tit truc en plus', 'Comédie · 1h39 · VF'],
    ['Emilia Pérez', 'Musical · 2h12 · VOST'],
  ];
  const rows = films
    .map(
      ([title, meta], idx) => `
    <div class="film-row">
      <div class="film-info">
        <h3>${title}</h3>
        <div class="meta">${meta}</div>
      </div>
      <div class="times">
        <a class="slot" href="/book/${idx}-1">14:00</a>
        <a class="slot" href="/book/${idx}-2">17:15</a>
        <a class="slot" href="/book/${idx}-3">20:30</a>
      </div>
    </div>`,
    )
    .join('');
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>Séances Cinéma</title>
<style>
  body { font-family: sans-serif; margin: 0; padding: 24px 40px; background: #fff; color: #0f172a; }
  .film-row { display: flex; justify-content: space-between; align-items: center; padding: 14px 0; border-bottom: 1px solid #e2e8f0; width: 1180px; }
  .film-info { width: 520px; }
  .film-info h3 { margin: 0 0 4px; font-size: 18px; }
  .meta { font-size: 13px; color: #475569; }
  .times { display: flex; gap: 10px; width: 260px; justify-content: flex-end; }
  .slot { padding: 8px 12px; background: #1d4ed8; color: #fff; border-radius: 6px; text-decoration: none; font-weight: 600; font-size: 13px; }
</style></head><body>
  <h1>Programme des séances — Mardi</h1>
  ${rows}
</body></html>`;
}

function focusSectionsHtml(): string {
  const filler = (label: string) =>
    Array.from(
      { length: 7 },
      (_, i) =>
        `<p>${label} paragraph ${i + 1}: detailed operational guidance explaining standard procedures, compliance checkpoints, and archival retention schedules across regional hubs.</p>`,
    ).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Help Center</title>
<style>
  body { font-family: sans-serif; margin: 0; padding: 16px; background: #fff; color: #111; font-size: 11px; line-height: 1.25; }
  .cols { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
  h2 { margin: 6px 0 4px; font-size: 14px; }
  p { margin: 0 0 4px; }
</style></head><body>
  <h1>Operations Manual</h1>
  <div class="cols">
    <section>
      <h2>Billing Procedures</h2>
      ${filler('Billing')}
    </section>
    <section>
      <h2>Shipping Policy</h2>
      <p>EXPRESS_COURIER_48H_BODY: All European parcels dispatch within 48 hours via tracked express carrier with insured doorstep signature.</p>
      <p>CUSTOMS_DUTY_INCLUDED_BODY: Duties and VAT are pre-cleared at checkout for EU and UK destinations.</p>
    </section>
    <section>
      <h2>Warranty Claims</h2>
      ${filler('Warranty')}
    </section>
  </div>
</body></html>`;
}

describe('v1.2.2 Step 5 (Lot 2B) — Sliders, Tables, +/- Icons, Cineco Layout & Focus', () => {
  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      res.setHeader('content-type', 'text/html; charset=utf-8');
      if (u.pathname === '/slider') return res.end(sliderPageHtml());
      if (u.pathname === '/maree') return res.end(mareeTableHtml());
      if (u.pathname === '/two-tables') return res.end(twoTablesBudgetHtml());
      if (u.pathname === '/stepper') return res.end(stepperIconsHtml());
      if (u.pathname === '/cineco') return res.end(cinecoLayoutHtml());
      if (u.pathname === '/focus') return res.end(focusSectionsHtml());
      res.statusCode = 404;
      res.end('not found');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    origin = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('recovers <p> slider labels without falsely labeling search/after-li inputs, and fixes maree.info tables + per-table incompleteVisibleTables', async () => {
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const page = await browser.newPage();

      // 1. Slider <p> label recovery (reevy.fr)
      const sObs = await page.goto(`${origin}/slider`);
      const sliderNode = sObs.world.nodes.find((n) => n.atom.domId === 'price-slider');
      const searchNode = sObs.world.nodes.find((n) => n.atom.domId === 'top-search');
      const afterLiNode = sObs.world.nodes.find((n) => n.atom.domId === 'after-li');
      assert.ok(sliderNode && searchNode && afterLiNode, 'expected slider, search, and text inputs');
      assert.match(sObs.world.labelOf(sliderNode.idx), /Prix maximum/i, 'slider must recover short <p> label');
      assert.doesNotMatch(sObs.world.labelOf(searchNode.idx), /Welcome to our store/i, 'prose <p> must not label search input');
      assert.doesNotMatch(sObs.world.labelOf(afterLiNode.idx), /Unrelated list item/i, '<li> must not label following input');

      // 2. maree.info/31 table: inherited cursor:pointer, <br> space separation (both inline-rich & direct-text), <a><b> child dedup, readCells
      const mObs = await page.goto(`${origin}/maree`);
      assert.ok(mObs.view1d.text.includes('06h48 19h17'), `expected "06h48 19h17" with space, got:\n${mObs.view1d.text}`);
      assert.ok(!mObs.view1d.text.includes('06h4819h17'), 'must not concatenate across <br>');
      assert.ok(mObs.view1d.text.includes('00h32 12h55'), `expected "00h32 12h55" with space, got:\n${mObs.view1d.text}`);
      assert.ok(
        mObs.world.nodes.some((n) => n.atom.tag === 'TD' && n.atom.texte === '85 82'),
        'TD with inherited cursor:pointer on <span><br><span> must aggregate "85 82" via inline-rich cell',
      );
      assert.ok(
        mObs.world.nodes.some((n) => n.atom.tag === 'TD' && n.atom.texte === '05h10 17h20'),
        'TD with interactive widget + <br> must preserve space in collectVisibleDirectText ("05h10 17h20")',
      );
      const merAnchor = mObs.world.nodes.find((n) => n.atom.tableCell && n.atom.texte.includes('Mer. 23'));
      assert.ok(merAnchor?.atom.tableCell, 'expected "Mer. 23" cell atom');
      const merCellNodes = mObs.world.nodes.filter(
        (n) => n.atom.tableCell && n.atom.tableCell.cell === merAnchor.atom.tableCell!.cell,
      );
      assert.equal(
        merCellNodes.length,
        1,
        `expected 1 deduplicated atom for "Mer. 23" cell, got: ${JSON.stringify(merCellNodes.map((n) => ({ tag: n.atom.tag, t: n.atom.texte })))}`,
      );
      const readMaree = await page.readCells({ key: 'Jour', rows: ['Mer. 23', 'Jeu. 24'], columns: ['PM', 'BM'] });
      assert.deepEqual(readMaree, {
        ok: true,
        values: [
          ['06h48 19h17', '00h32 12h55'],
          ['07h35 20h02', '01h18 13h41'],
        ],
      });
      const readMultiNodeCol = await page.readCells({ key: 'Jour', rows: ['Mer. 23'], columns: ['Coeff'] });
      assert.deepEqual(readMultiNodeCol, { ok: false, reason: 'ambiguous' });

      // 3. Per-table incompleteVisibleTables: small complete table stays readable while huge capped table is rejected as ambiguous
      await page.goto(`${origin}/two-tables`);
      const cappedObs = await page.observe({ maxAtomes: 60 });
      assert.equal(cappedObs.world.retina.champ.incompleteVisibleTable, true, 'backward-compatible boolean must remain true');
      assert.ok(
        (cappedObs.world.retina.champ.incompleteVisibleTables?.size ?? 0) >= 1,
        'per-table incompleteVisibleTables must record capped table ID',
      );
      const smallCells = cappedObs.world.nodes.filter((n) => n.atom.texte === 'TK-10');
      assert.ok(smallCells.length === 1 && smallCells[0].atom.tableCell, 'small table must be present in capped observation');
      const smallTid = smallCells[0].atom.tableCell.table;
      assert.equal(
        cappedObs.world.retina.champ.incompleteVisibleTables?.has(smallTid),
        false,
        'complete small table must NOT be marked incomplete',
      );
      const smallRead = projectCells(
        { key: 'Ref', rows: ['TK-10', 'TK-11'], columns: ['Status'] },
        cappedObs.world,
        new Set(),
        new Set(),
      );
      assert.deepEqual(smallRead, { ok: true, values: [['Active'], ['Closed']] });
      const hugeRead = projectCells(
        { key: 'LogId', rows: ['LOG-1000'], columns: ['State'] },
        cappedObs.world,
        new Set(),
        new Set(),
      );
      assert.deepEqual(hugeRead, { ok: false, reason: 'ambiguous' });
    } finally {
      await browser.close();
    }
  });

  it('retains painted non-<button> +/- icons (including 2px minus bars) with 0 Anti-IPI leaks, fixes cineco.org layout, and upgrades focus', async () => {
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const page = await browser.newPage();

      // 4. Non-<button> +/- icons (2px ::before bar + SVG div + blank decoy)
      const icObs = await page.goto(`${origin}/stepper`);
      const minusNode = icObs.world.nodes.find((n) => n.atom.domId === 'qty-minus');
      const minusSolidNode = icObs.world.nodes.find((n) => n.atom.domId === 'qty-minus-solid');
      const plusNode = icObs.world.nodes.find((n) => n.atom.domId === 'qty-plus');
      const fakeNode = icObs.world.nodes.find((n) => n.atom.domId === 'fake-blank');
      assert.ok(minusNode && !minusNode.atom.opticallyInvisible, '2px ::before minus icon with border must stay visible');
      assert.ok(minusSolidNode && !minusSolidNode.atom.opticallyInvisible, '2px ::before minus icon on solid bg must stay visible');
      assert.ok(plusNode && !plusNode.atom.opticallyInvisible, 'SVG + div icon must stay visible');
      assert.equal(minusNode.atom.texte, '', 'aria-label must remain stripped from 1D on minus icon');
      assert.equal(plusNode.atom.texte, '', 'aria-label must remain stripped from 1D on plus icon');
      assert.ok(!fakeNode || fakeNode.atom.opticallyInvisible, 'blank fake icon without pixels must remain opticallyInvisible');
      assert.ok(!icObs.view1d.text.includes('INJECTED_ICON_CANARY'), 'blank fake icon aria-label must NEVER leak into 1D');
      await page.click(`@${minusNode.idx}`);
      const afterMinus = await page.observe();
      assert.ok(afterMinus.view1d.text.includes('1'), 'clicking non-<button> minus icon must update quantity to 1');

      // 5. cineco.org/seances horizontal showtime rows stay in MAIN_STAGE (no false RIGHT_RAIL split)
      const cObs = await page.goto(`${origin}/cineco`);
      assert.ok(!cObs.view1d.text.includes('## RIGHT_RAIL'), `showtime rows must stay in MAIN_STAGE, not RIGHT_RAIL:\n${cObs.view1d.text}`);
      assert.ok(cObs.view1d.text.includes('14:00') && cObs.view1d.text.includes('20:30'), 'all showtimes must render in MAIN_STAGE');

      // 6. focus intra-viewport: heading body expansion + 0-match notice without 2400 silent truncation
      const fObs = await page.goto(`${origin}/focus`);
      const fullView = projectWorldTo1D(fObs.world);
      assert.ok(fullView.text.length > 2600, `fixture must exceed 2400 chars (got ${fullView.text.length}) to test focus compaction`);

      const focusedShipping = projectWorldTo1D(fObs.world, { focus: 'Shipping Policy' });
      assert.ok(focusedShipping.text.includes('Shipping Policy'), 'focused heading must be included');
      assert.ok(
        focusedShipping.text.includes('EXPRESS_COURIER_48H_BODY') && focusedShipping.text.includes('CUSTOMS_DUTY_INCLUDED_BODY'),
        `focus on heading must include body lines underneath it:\n${focusedShipping.text}`,
      );

      const focusedZero = projectWorldTo1D(fObs.world, { focus: 'NonexistentZebraQuery' });
      assert.ok(
        focusedZero.text.includes('# focus "NonexistentZebraQuery": 0 visible matches in viewport (use find() for off-screen text)'),
        `0-match focus must emit explicit notice:\n${focusedZero.text.slice(0, 400)}`,
      );
      assert.ok(
        !focusedZero.text.includes('[truncated at 2400 chars'),
        `0-match focus must NOT silently truncate to 2400 chars:\n${focusedZero.text.slice(-200)}`,
      );
    } finally {
      await browser.close();
    }
  });
});
