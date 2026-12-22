import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  CausalTraceBuffer, CycladeBrowser, computeWebMcpIntegrity, executeWebMcpTool,
  resolveSemanticAnchor, validateWebMcpDocument, type CycladeWorld, type WebMcpSiteDocument,
} from '@cyclade/engine';

const head = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
  <style>body{font:16px/18px Arial;margin:24px;color:#111;background:white}
  input,button{display:block;font:16px Arial;padding:8px} main{border:1px solid #888;padding:12px}
  input{width:205px;margin:0 0 15px} </style>`;
const form = `<main><button type="button" onclick="panel.hidden=false">More details</button>
  <div id="panel" hidden><label for="dept">Department code</label>
  <input id="dept" type="text" placeholder="FIN-23"></div>
  <label for="other">Office code</label><input id="other" placeholder="ABC-12"></main>`;

function revealed(world: CycladeWorld) {
  return (world.controlChanges ?? []).filter(c => c.kind === 'FIELD_REVEALED');
}

function checkIndices(world: CycladeWorld) {
  const { champ, cropBatch } = world.retina;
  assert.equal(world.nodes.length, champ.atomes.length);
  for (const [i, atom] of champ.atomes.entries()) {
    assert.equal(atom.idx, i);
    assert.equal(world.nodes[i].atom, atom);
  }
  for (const box of champ.boites) {
    for (const i of box.atomes) assert.ok(champ.atomes[i]);
  }
  assert.ok(cropBatch);
  assert.equal(cropBatch.nodeToCropSlot.length, champ.atomes.length);
  cropBatch.selectedNodeIndices.forEach((i, slot) => assert.equal(cropBatch.nodeToCropSlot[i], slot + 1));
}

test('field identity across optical audit, inference, recording and replay', { timeout: 60_000 }, async t => {
  let html = form;
  const server = createServer((_, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(head + html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = 'http://127.0.0.1:' + addr.port;
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());
  const trace = new CausalTraceBuffer();
  const page = await browser.newPage({ trace });
  const start = (markup = form) => {
    html = markup;
    return page.goto(origin);
  };

  for (const width of [1280, 390]) {
    await t.test(`${width}px, only the newly visible field, once, then type by name`, async () => {
      await page.setViewport(width, 800, width === 390);
      const initial = await start();
      assert.doesNotMatch(initial.view1d.text, /Department|FIN-23/);
      const { world, view1d } = await page.click('More details');
      checkIndices(world);
      const field = world.nodes.find(n => n.atom.domId === 'dept');
      assert.ok(field);
      assert.deepEqual(revealed(world), [{ nodeIdx: field.idx, kind: 'FIELD_REVEALED' }]);
      assert.equal(world.controlChangeSource, 'action');
      assert.equal(world.noOpAction, false);
      assert.ok(view1d.text.includes(`@${field.idx}:FIELD_REVEALED`), view1d.text);
      assert.ok(view1d.text.includes(`[@${field.idx} input "Department code"`), view1d.text);
      assert.equal(view1d.text.match(/Department code/g)?.length, 1);
      assert.ok((trace.list().at(-1)?.revealedNodesCount ?? 0) >= 1);
      assert.deepEqual(revealed((await page.observe()).world), []);
      assert.ok((await page.type('Department code', 'C42')).ok);
      assert.equal(await page.evaluate("dept.value==='C42' && other.value===''"), true);
    });

    await t.test(`${width}px, resolve the actual recorded fill after translation and ID removal`, async () => {
      const search = '<input type="search" placeholder="Search">';
      const initial = await start(search + `<main><h1>Order summary</h1>
        <label for="coupon">Discount Code</label><input id="coupon" type="text" placeholder="SAVE20">
        <button>Continue shopping</button></main>`);
      checkIndices(initial.world);
      assert.equal(initial.world.nodes.filter(n => n.atom.texte === 'Discount Code').length, 1);
      assert.ok((await page.type('Discount Code', 'TEST')).ok);
      assert.equal(await page.evaluate("coupon.value==='TEST'"), true);
      const fill = trace.list().at(-1);
      assert.equal(fill?.kind, 'fill_form');
      assert.equal(fill?.formFields?.length, 1);
      const anchor = fill?.formFields?.[0].anchor;
      assert.ok(anchor);
      assert.equal(anchor.label, 'Discount Code');
      const changed = await start(`<input type="search" placeholder="Chercher"><button>Aide</button>
        <main><h1>Récapitulatif</h1><span>Code promotionnel</span>
        <input type="text" placeholder="PROMO20"><button>Retour au catalogue</button></main>`);
      const next = resolveSemanticAnchor(anchor, changed.world, { minScore: 0.45, minMargin: 0.03 });
      assert.ok(next.resolved);
      assert.equal(next.atom?.placeholder, 'PROMO20');
    });
  }

  await page.setViewport(1280, 800);
  await t.test('a single audited field is ready on first capture while a blank shell still waits', async t => {
    const markup = '<main><label for="ref">Customer reference</label><input id="ref"></main>';
    const capture = t.mock.method(page, 'observe');
    const ready = await start(markup);
    assert.equal(ready.view1d.visibleNodes, 1);
    assert.match(ready.view1d.text, /input "Customer reference"/);
    assert.equal(capture.mock.callCount(), 1);
    const late = await start(`<body><script>
      setTimeout(() => document.body.innerHTML = ${JSON.stringify(markup)}, 650);
    </script></body>`);
    assert.match(late.view1d.text, /input "Customer reference"/);
  });

  await t.test('asynchronous reveal at rest has the passive source', async () => {
    await start(form.replace(' hidden', ' style="visibility:hidden"'));
    await page.evaluate("panel.style.visibility='visible'");
    const result = await page.observe({ incremental: false });
    assert.equal(result.world.controlChangeSource, 'observation');
    assert.equal(revealed(result.world).length, 1);
    assert.match(result.view1d.text, /between_reads.*FIELD_REVEALED/);
    assert.deepEqual(revealed((await page.observe()).world), []);
  });

  await t.test('no false observation on replacement, different type, navigation, scroll or resize', async () => {
    for (const script of [
      'dept.replaceWith(dept.cloneNode(true))', "dept.type='number'",
      "history.pushState({},'',location.href)", 'window.scrollTo(0,50)',
      'resize', 'reload',
    ]) {
      const markup = form + '<div style="height:1500px"></div>';
      if (script === 'resize') {
        await start(markup.replace(' hidden', '') + '<style>@media(min-width:1000px){#panel{display:none}}</style>');
        const resized = await page.setViewport(900, 750);
        assert.ok(resized.world.nodes.some(n => n.atom.domId === 'dept' && n.atom.inViewport));
        assert.deepEqual(revealed(resized.world), []);
        continue;
      }
      await start(markup);
      if (script === 'reload') {
        assert.deepEqual(revealed((await start(form.replace(' hidden', ''))).world), []);
        continue;
      }
      await page.evaluate(script + ';panel.hidden=false');
      const result = await page.observe({ incremental: false });
      assert.ok(result.world.nodes.some(n => n.atom.domId === 'dept' && n.atom.inViewport), script);
      assert.deepEqual(revealed(result.world), [], script);
    }
    await page.setViewport(1280, 800);
  });

  await t.test('touching labels follow the field across font sizes without absorbing a distant caption', async () => {
    for (const height of [19, 22, 26]) {
      const { world } = await start(`<main>
        <label for="branch" style="display:block;line-height:${height}px">Branch code</label>
        <input id="branch" placeholder="Office">
        <label for="zone" style="display:block;line-height:${height}px">Shipping zone</label>
        <input id="zone" style="margin-top:24px">
      </main>`);
      checkIndices(world);
      const field = world.nodes.find(n => n.atom.domId === 'branch');
      assert.equal(field?.atom.texte, 'Branch code');
      assert.ok(!world.nodes.some(n => n.atom.tag === 'LABEL' && n.atom.texte === 'Branch code'));
      assert.ok(world.nodes.some(n => n.atom.tag === 'LABEL' && n.atom.texte === 'Shipping zone'));
    }
  });

  await t.test('hidden text, complex labels and ambiguous associations are never folded into a field', async () => {
    const { world, view1d } = await start(`<main>
      <label for="secret" style="opacity:0">HIDDEN_SOURCE</label><input id="secret" placeholder="Visible">
      <label for="first"><a href="#help">Read help</a></label><input id="first">
      <label for="dup">Shared number</label><input id="dup"><input style="display:none" id="dup">
      <label for="wide">Long distance</label><input style="margin-top:48px" id="wide">
      <label for="action" onclick="this.style.color='blue'">Custom action</label><input id="action">
      </main>`);
    assert.doesNotMatch(view1d.text, /HIDDEN_SOURCE/);
    assert.doesNotMatch(view1d.text, /file "Shared number"/);
    assert.ok(world.nodes.some(n => n.atom.tag === 'A' && n.atom.texte === 'Read help'), view1d.text);
    for (const text of ['Shared number', 'Long distance', 'Custom action']) {
      assert.ok(world.nodes.some(n => n.atom.tag === 'LABEL' && n.atom.texte === text), text);
    }
  });

  await t.test('WebMCP requires the observed reveal on this step', async () => {
    await start();
    const doc: WebMcpSiteDocument = {
      specVersion: '1.0', kind: 'site', id: 'test.reveal', version: '1.0.0', title: 'Reveal', origins: [origin],
      tools: [{
        name: 'reveal', description: 'Open details',
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        inputSchema: { type: 'object', properties: {} }, entry: { kind: 'current' },
        steps: [{
          id: 'show', kind: 'act', action: 'click', anchor: { roleHint: 'button', label: 'More details' },
          expect: { controlChange: { label: 'Department code', kind: 'FIELD_REVEALED' } },
        }],
      }],
    };
    doc.integrity = computeWebMcpIntegrity(doc);
    assert.ok(validateWebMcpDocument(doc).valid);
    const run = () => executeWebMcpTool(doc, 'reveal', {}, { page, allowLocalhost: true });
    const first = await run();
    assert.ok(first.ok, first.error);
    assert.match((await run()).error ?? '', /FIELD_REVEALED .*change not observed/);
  });
});
