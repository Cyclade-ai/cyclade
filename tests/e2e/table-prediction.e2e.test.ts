import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
import { createServer } from 'node:http';
import {
  CycladeBrowser,
  perceiveCycladeWorld,
  projectWorldTo1D,
  type Cyclade1Perception,
} from '@cyclade/engine';
import {
  considerPrediction,
  pausePrediction,
  prepareTablePrediction,
} from '../../packages/engine/dist/browser/table-prediction';
import { captureForNavigation } from '../../packages/engine/dist/retina/capture';

const readings = ({ inferMs, reused, ...values }: Cyclade1Perception) => values;
const grid = Array.from(
  { length: 80 },
  (_, i) => `<tr><td>TK-${i + 1000}</td><td>Madrid</td><td>Open</td><td><button>Inspect</button></td></tr>`,
).join('');

test('table predictions require a fresh, fully audited observation', { timeout: 60000 }, async (t) => {
  const srv = createServer((req, res) => {
    const changes: Record<string, string> = {
      '/late': "table.rows[1].cells[1].textContent='Dublin';table.tBodies[0].prepend(table.rows[2])",
      '/css': "document.styleSheets[0].insertRule('tbody tr:first-child td:nth-child(2){visibility:hidden}')",
      '/value': "document.querySelector('input').value='Milan'",
      '/control': "table.rows[1].querySelector('button').disabled=true",
    };
    const mode = req.url!;
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(`<!doctype html>
      <title>Account</title><link rel="icon" href="data:,">
      <style>body{font:18px Arial}td{padding:4px 18px}</style>
      <h1>Orders</h1><input aria-label="City" value="Madrid">
      ${mode === '/proof' ? '<canvas width="60" height="24"></canvas><div style="cursor:pointer" role="button">Receipt</div>' : ''}
      <table><thead><tr><th>Ref</th><th>City</th><th>Status</th><th>Action</th></tr></thead><tbody>${grid}</tbody></table>
      <script>
      window.selected=[];const table=document.querySelector('table');
      table.addEventListener('click',e=>{if(e.target.tagName==='BUTTON')selected.push(e.target.closest('tr').cells[0].textContent)});
      window.calls=0;
      Object.defineProperty(document,'modelContext',{value:{getTools(){calls++;return []}}});
      ${changes[mode] ? 'setTimeout(()=>{' + changes[mode] + '},135)' : ''}
      </script>`);
  });
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  t.after(() => {
    srv.closeAllConnections();
    srv.close();
  });
  const base = 'http://127.0.0.1:' + (srv.address() as { port: number }).port;
  const browser = await CycladeBrowser.launch({ allowLocalhost: true, threads: 2 });
  t.after(() => browser.close());
  const flag = process.env.CYCLADE_TABLE_PREVIEW;
  t.after(() => {
    if (flag === undefined) delete process.env.CYCLADE_TABLE_PREVIEW;
    else process.env.CYCLADE_TABLE_PREVIEW = flag;
  });
  const page = await browser.newPage();
  await t.test('reuse requires a second identical capture, is private and can happen only once', async () => {
    process.env.CYCLADE_TABLE_PREVIEW = '0';
    const url = base + '/proof';
    await page.goto(url);
    const { executionContextId } = (await page.cdp.send('Page.createIsolatedWorld', {
      frameId: page.cdp.getMainFrameId(),
      worldName: 'cyclade-table',
    })) as { executionContextId: number };
    const read = (key: object, context?: number) => captureForNavigation(page.cdp, {}, null, context, key);
    const first = {};
    const prepared = await read(first, executionContextId);
    assert.ok(prepared.cropBatch);
    const checked = await read(first);
    assert.equal(checked.champ, prepared.champ);
    assert.equal(checked.cropBatch, prepared.cropBatch);
    assert.equal(await page.evaluate('calls'), 2);
    checked.champ.atomes[0].texte = 'caller mutation';
    const repeated = await read(first);
    assert.notEqual(repeated.champ, checked.champ);
    assert.notEqual(repeated.champ.atomes[0].texte, 'caller mutation');

    // Canvas pixels can change without altering a single layout or CSS value.
    const paint = {};
    const unpainted = await read(paint, executionContextId);
    await page.evaluate("document.querySelector('canvas').getContext('2d').fillRect(0,0,60,24)");
    const painted = await read(paint);
    assert.notEqual(painted.champ, unpainted.champ);
    assert.notEqual(painted.cropBatch, unpainted.cropBatch);

    // Constraint changes can be invisible in both the PNG and the attributes.
    const validity = {};
    const valid = await read(validity, executionContextId);
    await page.evaluate("document.querySelector('input').setCustomValidity('Unknown city')");
    const invalid = await read(validity);
    assert.notEqual(valid.champ, invalid.champ);
    assert.ok(invalid.liveProbe?.elements.some((e) => e.isInvalid));

    const handlers = {};
    const idle = await read(handlers, executionContextId);
    await page.evaluate("document.querySelector('div').__reactProps$fixture = { onClick() {} }; true");
    const active = await read(handlers);
    assert.notEqual(idle.champ, active.champ);
    assert.ok(active.champ.atomes.some((a) => a.texte === 'Receipt' && a.hasListener));
    const across = {};
    const source = await read(across, executionContextId);
    const other = await browser.newPage({ url });
    const foreign = await captureForNavigation(other.cdp, {}, null, undefined, across);
    assert.notEqual(foreign.champ, source.champ);
    assert.ok(!foreign.liveProbe?.elements.some((e) => e.isInvalid));
    assert.notEqual((await read(across)).champ, source.champ);
    await other.close();
  });
  await t.test('a metadata-only change or one missing receipt requires a complete fresh audit', async () => {
    process.env.CYCLADE_TABLE_PREVIEW = '0';
    await page.goto(base + '/proof');
    const { executionContextId } = (await page.cdp.send('Page.createIsolatedWorld', {
      frameId: page.cdp.getMainFrameId(),
      worldName: 'cyclade-table',
    })) as { executionContextId: number };
    const read = (key: object, context?: number) => captureForNavigation(page.cdp, {}, null, context, key);
    const key = {};
    const original = await read(key, executionContextId);
    await page.evaluate("document.querySelector('tbody tr').setAttribute('data-account','B')");
    const updated = await read(key);
    assert.notEqual(original.champ, updated.champ);
    assert.notEqual(original.cropBatch, updated.cropBatch);
    const transport = page.cdp.transport;
    const track = transport.trackResponse!;
    for (const omit of ['computedStyles', 'format', 'expression', 'all']) {
      const key = {};
      const first = await read(key, executionContextId);
      try {
        transport.trackResponse = omit === 'all' ? undefined :
          (params) => omit in params ? () => undefined : track.call(transport, params);
        const next = await read(key);
        assert.notEqual(next.champ, first.champ);
        assert.notEqual(next.cropBatch, first.cropBatch);
        assert.deepEqual(next.champ.atomes, first.champ.atomes);
      } finally {
        transport.trackResponse = track;
      }
    }
  });
  await t.test('predictions stop on lost eligibility and back off independently per page', async () => {
    process.env.CYCLADE_TABLE_PREVIEW = '0';
    const url = base + '/stable';
    const other = await browser.newPage({ url });
    assert.equal(considerPrediction(other.cdp, browser.engine), false);
    process.env.CYCLADE_TABLE_PREVIEW = '1';
    let checks = 0;
    assert.equal(
      await prepareTablePrediction(other.cdp, browser.engine, url, 6000, () => ++checks === 1),
      undefined,
    );
    assert.equal(checks, 2);
    assert.equal(await prepareTablePrediction(other.cdp, browser.engine, url, 100, () => true), undefined);
    pausePrediction(other.cdp);
    assert.equal(considerPrediction(other.cdp, browser.engine), false);
    assert.equal(considerPrediction(page.cdp, browser.engine), true);
    await other.close();
  });
  await t.test(
    'a preview never discovers native tools, never publishes handles and never becomes the last view',
    async () => {
      const url = base + '/stable';
      process.env.CYCLADE_TABLE_PREVIEW = '0';
      const current = await page.goto(url);
      process.env.CYCLADE_TABLE_PREVIEW = '1';
      assert.equal(await page.evaluate('calls'), 1);
      const prepared = await prepareTablePrediction(page.cdp, browser.engine, url, 6000, () => true);
      assert.ok(prepared);
      assert.equal(page.world, current.world);
      assert.equal(await page.evaluate('calls'), 1);
      const verified = await perceiveCycladeWorld(browser.engine, current.world.retina, null, {
        incremental: true,
        prepared,
        httpStatus: 200,
      });
      assert.equal(verified.perception.reused, true);
      const full = await perceiveCycladeWorld(browser.engine, current.world.retina, null, {
        httpStatus: 200,
      });
      assert.deepEqual(readings(verified.perception), readings(full.perception));
      assert.deepEqual(projectWorldTo1D(verified), projectWorldTo1D(full));
      await page.evaluate("document.querySelector('td').textContent='TK-Changed'");
      const next = await page.observe({ incremental: false });
      const rejected = await perceiveCycladeWorld(browser.engine, next.world.retina, null, {
        incremental: true,
        prepared,
        httpStatus: 200,
      });
      assert.equal(rejected.perception.reused, undefined);
      assert.deepEqual(readings(rejected.perception), readings(next.world.perception));
      assert.match(projectWorldTo1D(rejected).text, /TK-Changed/);
    },
  );
  await t.test('a late row reorder changes the result and the selected record', async () => {
    const result = await page.readCells(
      { key: 'Ref', rows: ['TK-1000', 'TK-1001'], columns: ['City'] },
      { open: base + '/late' },
    );
    assert.deepEqual(result, { ok: true, values: [['Dublin'], ['Madrid']] });
    assert.equal(await page.evaluate('calls'), 1);
    await page.click({ key: 'Ref', row: 'TK-1000', column: 'Action', value: 'Inspect' });
    assert.deepEqual(await page.evaluate('selected'), ['TK-1000']);
  });
  await t.test('a CSSOM edit with no mutation removes the hidden cell', async () => {
    const page = await browser.newPage();
    const result = await page.readCells(
      { key: 'Ref', rows: ['TK-1000'], columns: ['City'] },
      { open: base + '/css' },
    );
    assert.equal(result.ok, false);
    assert.equal(await page.evaluate('calls'), 1);
  });
  await t.test('a property-only edit and disabled control are read again', async () => {
    const page = await browser.newPage();
    const res = await page.goto(base + '/value');
    assert.match(res.view1d.text, /Milan/);
    const opened = await page.goto(base + '/control');
    assert.ok(opened.world.nodes.some((n) => n.atom.tag === 'BUTTON' && n.atom.disabled));
    assert.deepEqual(await page.evaluate('selected'), []);
  });
});
