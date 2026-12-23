/**
 * Cyclade v1.2.2 Step 6 (Lot 3A) — Zero Double-POST in `type()`, Combobox Post-Click Nav &
 * Trigger-Text Receipt, Slider `finalSnap` & `slider-unverified`, `toggle-unverified`,
 * and MCP `[ACTION_UNVERIFIED]` (`isError: true`) Contract E2E.
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

let server: http.Server;
let origin = '';
let savePostCount = 0;
let navCount = 0;

function labHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Hands Actuation Lab</title>
<style>
  body { font-family: sans-serif; padding: 24px; background: #fff; color: #111; }
  .block { margin-bottom: 18px; padding: 12px; border: 1px solid #cbd5e1; border-radius: 6px; width: 420px; }
  label { display: block; font-weight: 600; margin-bottom: 6px; }
  input[type="text"], input[type="range"] { width: 260px; }
  [role="listbox"] { border: 1px solid #94a3b8; margin-top: 4px; width: 220px; background: #fff; }
  [role="option"] { padding: 6px 10px; cursor: pointer; }
  [hidden] { display: none !important; }
</style></head><body>
  <h1>Hands Lab</h1>

  <div class="block">
    <label for="autosave-box">Quick Note</label>
    <input id="autosave-box" type="text" placeholder="Type note..." />
  </div>

  <div class="block">
    <label for="step-slider">Budget Step Slider</label>
    <input id="step-slider" type="range" min="0" max="100" step="5" value="20" />
    <span id="slider-out">20</span>
  </div>

  <div class="block">
    <label for="locked-slider">Locked Slider</label>
    <input id="locked-slider" type="range" min="0" max="100" step="5" value="25" />
  </div>

  <div class="block">
    <label id="sort-lbl">Sort Order</label>
    <button id="sort-trigger" type="button" role="combobox" aria-labelledby="sort-lbl" aria-expanded="false" aria-controls="sort-list">Sort: Featured</button>
    <div id="sort-list" role="listbox" hidden>
      <div role="option" data-value="featured">Featured</div>
      <div role="option" data-value="price">Price Low</div>
      <div role="option" data-value="rating">Top Rated</div>
    </div>
  </div>

  <div class="block">
    <label id="nav-lbl">Jump Destination</label>
    <button id="nav-trigger" type="button" role="combobox" aria-labelledby="nav-lbl" aria-expanded="false" aria-controls="nav-list">Select Page</button>
    <div id="nav-list" role="listbox" hidden>
      <div role="option" data-value="dest">Go To Dest</div>
    </div>
  </div>

  <div class="block">
    <label><input id="revert-chk" type="checkbox" /> Reverted Switch</label>
  </div>

  <div class="block">
    <label for="pin-code">Security Code</label>
    <input id="pin-code" type="text" placeholder="3-digit code" />
  </div>

  <script>
    // 1. Input that fires a server POST on blur/change AND clears itself (must NEVER double-POST!)
    const autoBox = document.getElementById('autosave-box');
    autoBox.addEventListener('blur', () => {
      if (!autoBox.value) return;
      const payload = autoBox.value;
      autoBox.value = '';
      fetch('/api/save-note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: payload }) });
    });

    // 2. Step slider updates readout
    const stepSlider = document.getElementById('step-slider');
    stepSlider.addEventListener('input', () => {
      document.getElementById('slider-out').textContent = stepSlider.value;
    });

    // 3. Controlled slider that forcibly reverts back to 25
    const lockedSlider = document.getElementById('locked-slider');
    lockedSlider.addEventListener('change', () => { lockedSlider.value = '25'; });

    // 4. Read-only combobox trigger whose text becomes "Sort: Price Low" (contains exact option label) on close
    const sortTrig = document.getElementById('sort-trigger');
    const sortList = document.getElementById('sort-list');
    sortTrig.addEventListener('click', () => {
      const open = sortTrig.getAttribute('aria-expanded') === 'true';
      sortTrig.setAttribute('aria-expanded', open ? 'false' : 'true');
      sortList.hidden = open;
    });
    sortList.addEventListener('click', (e) => {
      const opt = e.target.closest('[role="option"]');
      if (!opt) return;
      sortTrig.textContent = 'Sort: ' + opt.textContent.trim();
      sortTrig.setAttribute('aria-expanded', 'false');
      sortList.hidden = true;
    });

    // 5. Combobox option that navigates immediately on click (destroying isolated world during receipt())
    const navTrig = document.getElementById('nav-trigger');
    const navList = document.getElementById('nav-list');
    navTrig.addEventListener('click', () => {
      const open = navTrig.getAttribute('aria-expanded') === 'true';
      navTrig.setAttribute('aria-expanded', open ? 'false' : 'true');
      navList.hidden = open;
    });
    navList.addEventListener('click', (e) => {
      const opt = e.target.closest('[role="option"]');
      if (!opt) return;
      window.location.href = '/dest';
    });

    // 6. Checkbox that stays unchecked after click dispatch (async/optimistic revert)
    const revChk = document.getElementById('revert-chk');
    revChk.addEventListener('click', (e) => { e.preventDefault(); });
  </script>
</body></html>`;
}

describe('v1.2.2 Step 6 (Lot 3A) — Zero Double-POST, Combobox, Slider, Toggle & MCP [ACTION_UNVERIFIED]', () => {
  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/api/save-note' && req.method === 'POST') {
        savePostCount++;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, count: savePostCount }));
        return;
      }
      if (u.pathname === '/dest') {
        navCount++;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end('<!doctype html><html><body><h1>Destination Reached</h1></body></html>');
        return;
      }
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(labHtml());
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    origin = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('SDK: prevents double POST on cleared input, handles step-snapped & reverted sliders, prefixed combobox receipt, post-click nav, and toggle-unverified', async () => {
    savePostCount = 0;
    navCount = 0;
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const page = await browser.newPage();
      await page.goto(`${origin}/`);

      // 1. Zero double-POST when blur/change posts & clears the field
      const tRes = await page.type('Quick Note', 'Ship order #42');
      assert.equal(tRes.ok, false);
      assert.equal(tRes.method, 'type-unverified');
      assert.equal(savePostCount, 1, `expected exactly 1 server POST (no native-protocol double-POST!), got ${savePostCount}`);

      // 2. Reachable step slider value (40 on step=5 -> ok: true) & unreachable off-step value (42 -> snapped to 40, ok: false + slider-unverified!)
      const sOffStep = await page.type('Budget Step Slider', '42');
      assert.equal(sOffStep.ok, false, 'off-step unreachable value must report ok:false');
      assert.equal(sOffStep.value, '40');
      assert.equal(sOffStep.method, 'slider-unverified');
      const sOk = await page.type('Budget Step Slider', '45');
      assert.equal(sOk.ok, true, `reachable step slider must succeed: ${JSON.stringify(sOk)}`);
      assert.equal(sOk.value, '45');
      assert.equal(sOk.method, 'range-native');

      // 3. Controlled slider that reverts after dispatch -> slider-unverified
      const sFail = await page.type('Locked Slider', '60');
      assert.equal(sFail.ok, false);
      assert.equal(sFail.method, 'slider-unverified');

      // 4. Prefixed read-only combobox trigger ("Sort: Featured" -> "Sort: Price Low", expanded true->false)
      const cOk = await page.select('Sort Order', 'Price Low');
      assert.equal(cOk.ok, true, `prefixed trigger text receipt must succeed: ${JSON.stringify(cOk)}`);
      assert.equal(cOk.value, 'Price Low');

      // 5. Reverted toggle after click dispatch -> toggle-unverified
      const tgFail = await page.toggle('Reverted Switch', true);
      assert.equal(tgFail.ok, false);
      assert.equal(tgFail.method, 'toggle-unverified');

      // 5b. Short sensitive value (< 4 chars, redacted strictly via taintedBackendIds) stays masked after waitForText focus re-projection
      const tSecret = await page.type('Security Code', '789', { sensitive: true });
      assert.equal(tSecret.ok, true);
      assert.doesNotMatch(tSecret.view1d.text, /\b789\b/, 'short sensitive value must be masked after type');
      const wSecret = await page.waitForText('Hands Lab', { timeoutMs: 1500 });
      assert.equal(wSecret.ok, true);
      assert.doesNotMatch(wSecret.view1d.text, /\b789\b/, 'waitForText focus re-projection must preserve taintedBackendIds redaction');

      // 6. Combobox option triggers immediate navigation -> combobox-unverified (NO CDP -32000 crash!)
      const cNav = await page.select('Jump Destination', 'Go To Dest');
      assert.equal(cNav.ok, false);
      assert.equal(cNav.method, 'combobox-unverified');
      assert.equal(navCount, 1);
      assert.match(cNav.view1d.text, /Destination Reached/);
    } finally {
      await browser.close();
    }
  });

  it('MCP: emits [ACTION_UNVERIFIED] (with isError:true) for post-dispatch failures and [ACTION_FAILED] for pre-dispatch failures', async () => {
    savePostCount = 0;
    const modulePath = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(modulePath);
    const mcp = createCycladeMcpController({ allowLocalhost: true });
    try {
      await mcp.callTool('goto', { url: `${origin}/` });

      // Post-dispatch type (POST fired & field cleared) -> [ACTION_UNVERIFIED] + 1 POST only
      const rType = await mcp.callTool('type', { target: 'Quick Note', text: 'Hello MCP' });
      assert.equal(rType.isError, true);
      assert.match(rType.content[0].text, /^\[ACTION_UNVERIFIED\] Action dispatched\./);
      assert.equal(savePostCount, 1, 'MCP type must not double-POST');

      // Post-dispatch reverted slider -> [ACTION_UNVERIFIED]
      const rSliderUnv = await mcp.callTool('type', { target: 'Locked Slider', text: '60' });
      assert.equal(rSliderUnv.isError, true);
      assert.match(rSliderUnv.content[0].text, /^\[ACTION_UNVERIFIED\] Action dispatched\./);

      // Pre-dispatch NaN slider -> [ACTION_FAILED]
      const rSliderFail = await mcp.callTool('type', { target: 'Budget Step Slider', text: 'abc' });
      assert.equal(rSliderFail.isError, true);
      assert.match(rSliderFail.content[0].text, /^\[ACTION_FAILED\]/);

      // Pre-dispatch missing combobox option -> [ACTION_FAILED]
      const rSelFail = await mcp.callTool('select', { target: 'Sort Order', option: 'DoesNotExist' });
      assert.equal(rSelFail.isError, true);
      assert.match(rSelFail.content[0].text, /^\[ACTION_FAILED\]/);

      // Post-dispatch reverted toggle -> [ACTION_UNVERIFIED]
      const rTogUnv = await mcp.callTool('toggle', { target: 'Reverted Switch', checked: true });
      assert.equal(rTogUnv.isError, true);
      assert.match(rTogUnv.content[0].text, /^\[ACTION_UNVERIFIED\] Action dispatched\./);

      // Post-dispatch navigating combobox -> [ACTION_UNVERIFIED] (no raw CDP crash!)
      const rNav = await mcp.callTool('select', { target: 'Jump Destination', option: 'Go To Dest' });
      assert.equal(rNav.isError, true);
      assert.match(rNav.content[0].text, /^\[ACTION_UNVERIFIED\] Action dispatched\./);
      assert.match(rNav.content[0].text, /Destination Reached/);
    } finally {
      await mcp.close();
    }
  });
});
