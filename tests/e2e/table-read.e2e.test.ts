import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser, type CellQuery } from '@cyclade/engine';

const query: CellQuery = { key: 'Ref', rows: ['TK-43', 'TK-42'], columns: ['City', 'Status'] };
const expected = [
  ['Paris', 'Ready'],
  ['Liège', 'Open'],
];
const target = { key: 'Ref', row: 'TK-42', column: 'Action', value: 'Inspect' };
const marker = 'UNRELATED-4492';

test('read only proven cells from one observation', { timeout: 90000 }, async (t) => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const route = req.url!;
    requests.push(route);
    if (route === '/redirect') return res.writeHead(302, { location: '/queue' }).end();
    if (route === '/empty') return res.writeHead(204).end();
    const [_, mode, h = '18'] = route.split('/');
    const second = mode === 'duplicate' ? 'TK-42' : 'TK-43';
    const value =
      (
        {
          field: '<input value="UNRELATED-4492">',
          hidden: '<span style="display:none">UNRELATED-4492</span>',
          masked: '<span style="-webkit-text-security:disc">UNRELATED-4492</span>',
          clip: 'Ready for validation then UNRELATED-4492',
          nested:
            '<span class="short" title="UNRELATED-4492">Ready for validation then UNRELATED-4492</span>',
          split: '<span>Paris</span> <b>Nord</b>',
          secret: 'API%2fKEY',
          taint: 'Cafe\u0301',
          quoted: '&quot;End&quot; | [@8]',
        } as Record<string, string>
      )[mode] || 'Paris';
    const button = '<button onclick="window.events.push(this.closest(\'tr\').rowIndex)">Inspect</button>';
    const row = (id: string, state: string, city: string) =>
      `<tr><td>${id}</td><td>${state}</td><td>${city}</td><td>${button}</td></tr>`;
    const heading = (name: string) => {
      if (mode === 'sort') {
        return `<th><span>${name}</span><button aria-label="Sort ${name}"></button></th>`;
      }
      if (mode === 'aria') return `<th><button aria-label="${name}"></button></th>`;
      return `<th>${name}</th>`;
    };
    const table = (body: string) =>
      `<table><thead><tr>${['Ref', 'Status', mode === 'headers' ? 'Status' : 'City', 'Action'].map(heading).join('')}</tr></thead><tbody>${body}</tbody></table>`;
    const a = row('TK-42', 'Open', 'Liège'),
      b = row(second, 'Ready', value);
    const rest =
      mode === 'many' ? Array.from({ length: 400 }, (_, i) => row('ID-' + i, 'Ready', 'Tokyo')).join('') : '';
    res.writeHead(route === '/error' ? 503 : 200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(`<!doctype html><link rel="icon" href="data:,"><title>${marker}</title>
    <style>body,button{font:13px/${Number(h)}px Arial}button{border:none}td,th,button{padding:0 6px}
      table{border-collapse:collapse;table-layout:fixed;width:600px}
      td,.short{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
      th button{display:inline-block;width:14px;height:16px;margin-left:10px;background:#555}
      .short{display:block;width:70px}</style>
    <h1>${marker}</h1>
    ${mode === 'two' ? table(a) + table(b) : table(a + b + row('TK-44', 'Ready', marker) + rest)}
    <script>window.events=[]</script>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const host = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const browser = await CycladeBrowser.launch({ allowLocalhost: true, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const open = (mode: string) => ({ open: host + '/' + mode });
  await t.test('compact rows retain duplicate identities and separate controls', async () => {
    for (const height of [14, 16, 18, 19, 22]) {
      await page.goto(host + '/duplicate/' + height);
      await assert.rejects(page.click(target), { code: 'ROW_AMBIGUOUS' });
      assert.deepEqual(await page.evaluate('window.events'), []);
      const r = await page.readCells(query, open('queue/' + height));
      assert.deepEqual(r, { ok: true, values: expected });
      await page.click({ ...target, row: 'TK-43' });
      assert.deepEqual(await page.evaluate('window.events'), [2]);
    }
  });
  await t.test(
    'one read takes one fresh snapshot, with row and column order pinned before navigation',
    async () => {
      const mutable = { ...query, rows: [...query.rows], columns: [...query.columns] };
      const task = page.readCells(mutable, open('many'));
      mutable.columns.reverse();
      mutable.rows.reverse();
      assert.deepEqual(await task, { ok: true, values: expected });
      await page.evaluate("document.querySelectorAll('tbody tr')[1].cells[2].textContent='Lisbon'");
      assert.deepEqual(await page.readCells(query), { ok: true, values: [['Lisbon', 'Ready'], expected[1]] });
      assert.deepEqual(await page.readCells({ ...query, rows: ['ID-380'] }), {
        ok: false,
        reason: 'missing',
      });
      const { world } = await page.observe({ maxAtomes: 32 });
      assert.equal(world.retina.champ.incompleteVisibleTable, true);
      await assert.rejects(page.click(target), { code: 'ROW_AMBIGUOUS' });
      assert.deepEqual(await page.evaluate('window.events'), []);
    },
  );
  await t.test('a sort icon neither replaces nor duplicates a visible header', async () => {
    assert.deepEqual(await page.readCells(query, open('sort')), { ok: true, values: expected });
    const until = { cells: [{ key: 'Ref', row: 'TK-42', column: 'City', value: 'Liège' }] };
    assert.equal((await page.waitFor(until, { timeoutMs: 180 })).ok, true);
    await page.click(target);
    assert.deepEqual(await page.evaluate('window.events'), [1]);
    assert.equal((await page.readCells(query, open('aria'))).ok, false);
  });
  await t.test(
    'masked, clipped and tainted data, mixed tables and ambiguous cells give no partial result',
    async () => {
      page.registerTaintedSecret('API/KEY');
      page.registerTaintedSecret('Café');
      for (const mode of [
        'empty',
        'redirect',
        'error',
        'field',
        'hidden',
        'masked',
        'clip',
        'nested',
        'split',
        'secret',
        'taint',
        'duplicate',
        'headers',
        'two',
      ]) {
        const r = await page.readCells(query, open(mode));
        assert.ok(!r.ok, mode + ' ' + JSON.stringify(r));
        assert.ok(!('values' in r));
        if (mode === 'nested' || mode === 'clip') {
          const { view1d, world } = await page.observe();
          assert.doesNotMatch(view1d.text, /validation/);
          assert.ok(!world.nodes.some((n) => n.atom.texte.includes('validation')));
          assert.ok(world.retina.champ.security?.reasons.clipped_table_text);
        }
      }
    },
  );
  await t.test('invalid or unbounded queries are rejected before navigation', async () => {
    const start = requests.length;
    for (const obj of [
      { rows: [] },
      { columns: ['Status', ' Status '] },
      { rows: ['A', 'A'] },
      { columns: ['Ref'] },
      { rows: Array(9).fill('ID') },
      { columns: ['x'.repeat(161)] },
      { columns: ['a', 'b', 'c'], rows: ['1', '2', '3', '4', '5', '6'] },
      { unexpected: true },
    ]) {
      await assert.rejects(page.readCells({ ...query, ...obj }, open('queue')), TypeError);
    }
    await assert.rejects(page.readCells(query, open('queue?private=1')), TypeError);
    assert.equal(requests.length, start);
  });
  await t.test('the MCP path never falls back to a full view or unrequested text', async () => {
    const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(mod);
    const mcp = createCycladeMcpController({ allowLocalhost: true });
    const call = async (name: string, args: object) => {
      const r = await mcp.callTool(name, args);
      assert.doesNotMatch(JSON.stringify(r), /UNRELATED|https?:|TK-4|Inspect|validation/);
      return r;
    };
    try {
      const r = await call('goto', { url: host + '/queue', read: query });
      assert.deepEqual(JSON.parse(r.content[0].text), { untrusted_values: expected });
      const v = await call('observe', { read: query });
      assert.deepEqual(v.content, r.content);
      const q = await call('goto', { url: host + '/quoted', read: query });
      assert.equal(JSON.parse(q.content[0].text).untrusted_values[0][0], '"End" | [@8]');
      for (const path of ['duplicate', 'nested', 'clip', 'two', 'error', 'empty', 'redirect']) {
        const failed = await call('goto', { url: host + '/' + path, read: query });
        assert.ok(failed.isError);
        assert.doesNotMatch(JSON.stringify(failed), /Paris|Liège|Open|Ready/);
      }
      const start = requests.length;
      for (const extra of [
        { until: 'Open' },
        { focus: 'Open' },
        { read: null },
        { read: { ...query, columns: [] } },
      ]) {
        assert.ok((await call('goto', { read: query, url: host + '/queue', ...extra })).isError);
      }
      assert.ok((await call('click', { read: query, target })).isError);
      assert.equal(requests.length, start);
    } finally {
      await mcp.close();
    }
  });
});
