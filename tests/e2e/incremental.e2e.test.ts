import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  CycladeBrowser, buildCyclade1InputsFromGestalt, perceiveCycladeWorld, projectWorldTo1D,
  type Cyclade1Perception, type CycladeWorld,
} from '@cyclade/engine';
import { construireGrapheGestalt, extraireTenseursGraphe } from '@cyclade/engine/retina';

const html = `<!doctype html><meta charset="utf-8"><title>Orders</title>
<style>body{font:18px Arial}button{padding:6px}td{padding:4px 12px}</style>
<h1>Orders</h1><label for="q">Filter</label><input id="q" type="search">
<button id="next" disabled>Next</button><button onclick="document.querySelector('#next').disabled=false">Unlock</button>
<p id="status">Ticket 123</p><table><tr><th>Reference</th><th>Office</th><th>Action</th></tr>
${Array.from({ length: 60 }, (_, i) => '<tr><td>REF-' + (100 + i) + '</td><td>Paris</td><td><button>Open</button></td></tr>').join('')}</table>`;

function heads({ inferMs, reused, ...values }: Cyclade1Perception) {
  return values;
}

async function checkAgainstFull(browser: CycladeBrowser, current: CycladeWorld, previous: CycladeWorld) {
  const r = current.retina;
  const graph = construireGrapheGestalt(r.champ);
  assert.deepEqual(r.graphe.aretes, graph.aretes);
  const tensors = extraireTenseursGraphe(graph);
  assert.deepEqual(r.tensors, tensors);
  const full = await perceiveCycladeWorld(browser.engine, { ...r, graphe: graph, tensors },
    { world: previous }, { httpStatus: current.pageSignals?.httpStatus });
  assert.equal(full.perception.reused, undefined);
  assert.deepEqual(heads(current.perception), heads(full.perception));
  assert.deepEqual(current.nodes, full.nodes);
  assert.deepEqual(current.edges, full.edges);
  assert.deepEqual(current.controlChanges, full.controlChanges);
  assert.deepEqual(projectWorldTo1D(current), projectWorldTo1D(full));
}

test('incremental observations in live Chromium with the installed Cyclade-1 weights', { timeout: 60_000 }, async t => {
  const server = createServer((_, res) => res.end(html));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/orders';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const session = (browser.engine as unknown as { session: { run: (...args: unknown[]) => Promise<unknown> } }).session;
  const run = t.mock.method(session, 'run');

  await t.test('fresh pixel audit, model skipped, current budget and masking applied', async () => {
    const first = await page.goto(url);
    const calls = run.mock.callCount();
    assert.ok(calls > 0);
    const second = await page.observe({ maxChars: 1200, taintedValues: new Set(['Paris']) });
    assert.equal(run.mock.callCount(), calls);
    assert.equal(second.world.perception.reused, true);
    assert.equal(second.world.retina.graphe.reusedNeighborRows, second.world.nodes.length);
    assert.notEqual(first.world.retina, second.world.retina);
    assert.notEqual(first.world.retina.cropBatch?.cropPixels, second.world.retina.cropBatch?.cropPixels);
    for (const [key, arr] of Object.entries(first.world.perception)) {
      if (!ArrayBuffer.isView(arr)) continue;
      const next = second.world.perception[key as keyof Cyclade1Perception];
      assert.ok(ArrayBuffer.isView(next) && next.buffer !== arr.buffer, key);
    }
    assert.match(first.view1d.text, /Paris/);
    assert.doesNotMatch(second.view1d.text, /Paris/);
    assert.ok(second.view1d.text.length <= 1200);
    await checkAgainstFull(browser, second.world, first.world);
    const third = await page.observe();
    assert.equal(third.world.perception.reused, true);
    assert.match(third.view1d.text, /Paris/);
    third.world.perception.role40Probs[0] = -1;
    const repaired = await page.observe();
    assert.equal(repaired.world.perception.reused, undefined);
    assert.deepEqual(heads(repaired.world.perception), heads(first.world.perception));
    const forced = await page.observe({ incremental: false });
    assert.equal(forced.world.perception.reused, undefined);
    assert.equal(forced.world.retina.graphe.reusedNeighborRows, undefined);
    assert.deepEqual(heads(forced.world.perception), heads(first.world.perception));
  });

  await t.test('same dimensions, changed text, fresh page metadata and replaced backend node', async () => {
    const first = await page.observe();
    await page.cdp.send('Runtime.evaluate', { expression: "document.querySelector('#status').textContent='Ticket 456'" });
    const updated = await page.observe();
    assert.equal(updated.world.perception.reused, undefined);
    assert.equal(updated.world.retina.graphe.reusedNeighborRows, updated.world.nodes.length);
    assert.match(updated.view1d.text, /Ticket 456/);
    assert.doesNotMatch(updated.view1d.text, /Ticket 123/);
    await checkAgainstFull(browser, updated.world, first.world);
    await page.cdp.send('Runtime.evaluate', { expression: `document.title='Current orders';
      const original=document.querySelector('#next');original.replaceWith(original.cloneNode(true))` });
    const replaced = await page.observe();
    const id = (w: CycladeWorld) => w.nodes.find(n => n.atom.domId === 'next')!.atom.backendId;
    assert.notEqual(id(updated.world), id(replaced.world));
    assert.equal(replaced.world.title, 'Current orders');
    assert.equal(replaced.view1d.text.includes('Current orders'), false);
    await checkAgainstFull(browser, replaced.world, updated.world);
  });

  await t.test('action and first subsequent passive observation each run their own model', async () => {
    const clicked = await page.click('Unlock');
    assert.equal(clicked.world.temporalMode, true);
    assert.equal(clicked.world.perception.reused, undefined);
    assert.ok(clicked.world.controlChanges?.some(c => c.kind === 'STATE_UNLOCKED'));
    const passive = await page.observe();
    assert.equal(passive.world.temporalMode, false);
    assert.equal(passive.world.perception.reused, undefined);
    assert.equal(passive.world.controlChanges, undefined);
    const next = await page.observe();
    assert.equal(next.world.perception.reused, true);
    await checkAgainstFull(browser, next.world, passive.world);
  });

  await t.test('changes to individual ONNX inputs invalidate reuse, including one crop pixel', async () => {
    const { world: { retina: r } } = await page.observe();
    assert.ok(r.cropBatch?.numCrops);
    const inp = buildCyclade1InputsFromGestalt(r.champ, r.graphe, r.tensors, r.url, {
      cropBatch: r.cropBatch, liveProbe: r.liveProbe,
    });
    const original = await browser.engine.infer(inp, null);
    assert.equal((await browser.engine.infer(inp, original)).reused, true);
    for (const key of ['nodeFeatures192', 'edgeFeatures32', 'edgeSrc', 'edgeDst', 'cropPixels', 'nodeToCropSlot'] as const) {
      const copy = structuredClone(inp);
      const data = copy[key]!;
      data[0] = data[0] === 0 ? 1 : 0;
      const changed = await browser.engine.infer(copy, original);
      assert.equal(changed.reused, undefined, key);
      assert.deepEqual(heads(changed), heads(await browser.engine.infer(copy)), key);
    }
    const label = structuredClone(inp);
    label.nodes[0].text = 'Unrelated content';
    assert.equal((await browser.engine.infer(label, original)).reused, undefined);
    const temporal = { ...inp, prevH: original.hTemporal, prevNumNodes: inp.numNodes, prevTargetIdx: 0 };
    assert.equal((await browser.engine.infer(temporal, original)).reused, undefined);
    assert.equal((await browser.engine.infer(inp)).reused, undefined);
    const buffer = original.anchor128.buffer as ArrayBuffer;
    structuredClone(buffer, { transfer: [buffer] });
    assert.equal((await browser.engine.infer(inp, original)).reused, undefined);
  });

  await t.test('independent tabs and MCP sessions do not share previous predictions', async () => {
    const other = await browser.newPage();
    const calls = run.mock.callCount();
    await other.goto(url);
    assert.ok(run.mock.callCount() > calls);
    const results = await Promise.all([page.observe(), other.observe()]);
    for (const { world } of results) assert.equal(world.perception.reused, true);
    assert.notEqual(results[0].world.perception.anchor128.buffer, results[1].world.perception.anchor128.buffer);
    await other.close();
    const modulePath = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController }: typeof import('../../packages/mcp-server') = await import(modulePath);
    const client = createCycladeMcpController({ engine: browser.engine, allowLocalhost: true });
    try {
      const loaded = await client.callTool('goto', { url });
      assert.equal(loaded.isError, false);
      const read = await client.callTool('observe', {});
      assert.equal(read.isError, false);
      assert.equal(read._meta?.cyclade?.model_reused, true);
    } finally { await client.close(); }
  });
});
