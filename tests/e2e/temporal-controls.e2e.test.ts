import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { CycladeBrowser, type CycladeWorld } from '@cyclade/engine';

const fixture = `<!doctype html><meta charset="utf-8">
<style>body{padding:10px;font:16px Arial}button:not([hidden]),input{display:block;margin:10px;padding:8px}</style>
<form><label for="contact">Email</label><input id="contact" name="privateIdentifier" placeholder="Email">
<button disabled id="preview" type="button">Preview</button></form>
<button onclick="replaceControls()">Check</button>
<button onclick="window.pending=fetch('/pending').then(r=>r.text()).then(update)">Verify</button>
<button onclick="location.reload()">Refresh</button>
<script>
  function update() {
    contact.setAttribute('aria-invalid','true');
    preview.disabled=false;
  }
  function replaceControls() {
    contact.replaceWith(contact.cloneNode(true));
    preview.replaceWith(preview.cloneNode(true));
    update();
  }
</script>`;

function unchanged(w: CycladeWorld) {
  assert.equal(w.controlChanges, undefined);
  assert.equal(w.remountedControlChanges, undefined);
  assert.equal(w.controlChangeSource, undefined);
}

function checkTransition(w: CycladeWorld, replaced: boolean) {
  const changes = replaced ? w.remountedControlChanges : w.controlChanges;
  assert.equal(replaced ? w.controlChanges : w.remountedControlChanges, undefined);
  assert.equal(w.noOpAction, false);
  assert.deepEqual(changes?.map(c => [w.nodes[c.nodeIdx].atom.domId, c.kind]), [
    ['contact', 'ERROR_APPEARED'], ['preview', 'STATE_UNLOCKED'],
  ]);
  assert.doesNotMatch(JSON.stringify(changes), /privateIdentifier|contact|Email|preview/);
}

test('temporal feedback with fresh Chromium observations and the installed weights', { timeout: 90_000 }, async t => {
  let pending: ServerResponse | undefined;
  const server = createServer((req, res) => {
    if (req.url === '/pending') { pending = res; return; }
    res.setHeader('content-type', 'text/html;charset=utf-8');
    if (req.url === '/batch') {
      res.end(`<!doctype html><style>button {margin:3px;padding:8px}</style>
        <button onclick="for(const b of document.querySelectorAll('button:disabled')){
          const next=b.cloneNode(true);next.disabled=false;b.replaceWith(next)}">Enable all</button>
        <div>${Array.from({ length: 40 }, (_, i) =>
          '<button disabled id="batch' + i + '">Open ' + i + '</button>').join('')}</div>`);
      return;
    }
    res.end(fixture);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { pending?.end(); server.close(); });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const evaluate = async (expression: string) => {
    const r = await page.cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    assert.ok(!(r as { exceptionDetails?: unknown }).exceptionDetails, expression);
  };

  await t.test('server finishes after several reads, no repeated click or replayed delta', async () => {
    await page.goto(url);
    const clicked = await page.click('Verify');
    unchanged(clicked.world);
    for (let i = 0; i < 3; i++) unchanged((await page.observe()).world);
    assert.ok(pending);
    pending.end('ready');
    await evaluate('window.pending');
    const result = await page.wait(10);
    checkTransition(result.world, false);
    assert.equal(result.world.temporalMode, false);
    assert.equal(result.world.controlChangeSource, 'observation');
    assert.match(result.view1d.text, /# Δ .*between_reads.*@\d+:ERROR_APPEARED, @\d+:STATE_UNLOCKED/);
    const again = await page.observe();
    unchanged(again.world);
    assert.doesNotMatch(again.view1d.text, /# Δ/);
    assert.equal(again.world.perception.reused, true);
  });

  for (const width of [1280, 768, 390]) {
    await t.test(width + 'px • framework replaces both controls, then late replies lock and replace them', async () => {
      await page.setViewport(width, 800);
      const start = await page.goto(url);
      const result = await page.click('Check');
      checkTransition(result.world, true);
      assert.equal(result.world.controlChangeSource, 'action');
      for (const change of result.world.remountedControlChanges!) {
        const a = result.world.nodes[change.nodeIdx].atom;
        assert.notEqual(a.backendId, start.world.nodes.find(n => n.atom.domId === a.domId)?.atom.backendId);
        assert.ok(result.view1d.text.includes('@' + change.nodeIdx + ':possible_' + change.kind + '(remount)'));
        assert.ok(!result.view1d.text.includes('@' + change.nodeIdx + ':' + change.kind));
      }
      unchanged((await page.observe()).world);
      await evaluate("contact.setAttribute('aria-invalid','false');preview.disabled=true");
      const late = await page.observe({ incremental: false });
      assert.deepEqual(late.world.controlChanges?.map(c => c.kind), ['ERROR_CLEARED', 'STATE_LOCKED']);
      assert.equal(late.world.controlChangeSource, 'observation');
      unchanged((await page.observe()).world);
      await evaluate("document.body.insertAdjacentHTML('afterbegin','<button>New row</button>');replaceControls()");
      const reordered = await page.observe();
      checkTransition(reordered.world, true);
      assert.notEqual(reordered.world.remountedControlChanges![0].nodeIdx, result.world.remountedControlChanges![0].nodeIdx);
      assert.match(reordered.view1d.text, /between_reads.*possible_ERROR_APPEARED\(remount\)/);
      unchanged((await page.observe()).world);
    });
  }

  await t.test('same URL reload and SPA navigation invalidate continuity', async () => {
    await page.goto(url);
    await evaluate('update()');
    checkTransition((await page.observe()).world, false);
    const refreshed = await page.click('Refresh');
    unchanged(refreshed.world);
    assert.equal(refreshed.world.pageChanged, true);
    assert.equal(refreshed.world.temporalMode, false);
    assert.equal(refreshed.world.perception.reused, undefined);
    await evaluate("history.pushState({},'',location.href);update()");
    unchanged((await page.observe()).world);
    await evaluate("history.replaceState({},'','?record=2');preview.disabled=true");
    unchanged((await page.observe()).world);
  });

  await t.test('ambiguous and out-of-scope replacements have no transition', async () => {
    for (const script of [
      "document.body.insertAdjacentHTML('beforeend','<div hidden id=preview></div>')",
      "preview.textContent='Other'",
      "preview.setAttribute('form','other')",
      "document.body.appendChild(preview)",
      "preview.hidden=true",
      "preview.id='different'",
      "preview.setAttribute('role','switch')",
    ]) {
      await page.goto(url);
      await evaluate("preview.replaceWith(preview.cloneNode(true));preview.disabled=false;" + script + ";void 0");
      if (script === 'preview.hidden=true') {
        await evaluate("if (preview.getClientRects().length) throw new Error('test control is visible')");
      }
      const { world } = await page.observe();
      assert.equal(world.remountedControlChanges, undefined, script);
      unchanged(world);
    }
    await page.goto(url);
    await evaluate("contact.replaceWith(contact.cloneNode(true));contact.setAttribute('aria-invalid','true');" +
      "document.querySelector('label').textContent='Different account'");
    unchanged((await page.observe()).world);
  });

  await t.test('identical controls in a shadow root and an iframe stay in their own scope', async () => {
    await page.setViewport(1280, 800);
    await page.goto(url);
    await evaluate(`(async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const html = '<button disabled id="local">Details</button>';
      const root = host.attachShadow({mode:'open'});
      root.innerHTML = html;
      const frame = document.createElement('iframe');
      await new Promise(resolve => {
        frame.onload=resolve;
        frame.srcdoc=html;
        document.body.appendChild(frame);
      });
      window.pair = [root.querySelector('button'),frame.contentDocument.querySelector('button')];
    })()`);
    const first = await page.observe();
    const pair = first.world.nodes.filter(n => n.atom.domId === 'local');
    assert.equal(pair.length, 2);
    assert.ok(pair.some(n => n.atom.inShadowDom));
    assert.ok(pair.some(n => n.atom.frameDepth === 1));
    await evaluate('pair[1].disabled=false');
    const changed = await page.observe();
    assert.equal(changed.world.controlChanges?.length, 1);
    const change = changed.world.controlChanges![0];
    assert.equal(change.kind, 'STATE_UNLOCKED');
    assert.equal(changed.world.nodes[change.nodeIdx].atom.frameDepth, 1);
    await evaluate('pair.forEach(b => {const c=b.cloneNode(true);c.disabled=!b.disabled;b.replaceWith(c)})');
    unchanged((await page.observe()).world);
  });

  await t.test('mutating a returned node cannot manufacture or erase an observation', async () => {
    const start = await page.goto(url);
    start.world.nodes.find(n => n.atom.domId === 'preview')!.atom.disabled = false;
    const same = await page.observe();
    unchanged(same.world);
    same.world.nodes.find(n => n.atom.domId === 'preview')!.atom.disabled = false;
    await evaluate('update()');
    checkTransition((await page.observe()).world, false);
  });

  await t.test('MCP separates tentative replacements from same-node changes', async () => {
    const path = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(path);
    const mcp = createCycladeMcpController({ allowLocalhost: true });
    try {
      await mcp.callTool('goto', { url });
      const result = await mcp.callTool('click', { target: 'Check' });
      const meta = result._meta.cyclade;
      assert.equal(meta.control_changes, undefined);
      assert.equal(meta.control_change_source, 'action');
      assert.equal(meta.remounted_control_change_count, 2);
      for (const change of meta.remounted_control_changes) {
        assert.ok(result.content[0].text.includes(change.handle + ':possible_' + change.kind + '(remount)'));
      }
      assert.doesNotMatch(JSON.stringify(meta), /privateIdentifier|contact|Email|preview/);
      await mcp.callTool('goto', { url: url + 'batch' });
      const batch = await mcp.callTool('click', { target: 'Enable all' });
      const summary = batch._meta.cyclade;
      assert.equal(summary.control_change_count, undefined);
      assert.equal(summary.remounted_control_change_count, 40);
      assert.equal(summary.remounted_control_changes.length, 32);
      assert.equal(batch.content[0].text.match(/possible_STATE_UNLOCKED/g)?.length, 8);
      assert.match(batch.content[0].text, /[+]32 more control changes/);
    } finally { await mcp.close(); }
  });
});
