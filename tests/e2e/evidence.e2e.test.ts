import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CausalTraceBuffer, CycladeBrowser, type VisibleExpectation } from '@cyclade/engine';

const marker = 'PAGE-DIRECTIVE-927';
const deep = '/reports/' + 'word-'.repeat(48) + 'long-address';
const base = `<!doctype html><meta charset="utf-8"><title>${marker}</title>
<style>body{font:18px Arial}td,th,button{padding:7px}th{text-align:left}button{font-size:16px}</style>
<h1>Relevé</h1><p>${marker}</p><p id="notice">Waiting</p>`;
const headers = '<tr><th>Ref</th><th>Status</th><th>City</th></tr>';
const first =
  '<tr><td>TK-1</td><td id="state"><span>Open</span></td><td><span hidden>Paris</span>London</td></tr>';
const other = '<tr><td>TK-10</td><td>Paid</td><td>Open</td></tr>';
const table = `<table>${headers}${first}${other}</table>`;
const app = `${table}
  <p>Visible <span style="display:contents">through <b>contents</b></span><i hidden>HIDDEN-ONE</i></p>
  <h2><i style="display:none"><b>HIDDEN-TWO</b></i>Summary</h2>
  <p>City <select><option>Oslo</option><option>HIDDEN-THREE</option></select></p>
  <input value="INPUT-ONLY"><p title="TITLE-ONLY" aria-label="ARIA-ONLY">Caption</p>
  <button onclick="refresh()">Refresh</button><button disabled>Disabled ${marker}</button>
  <button onclick="record()">Delete account</button>
  <button>Review</button><button>Review</button>
  <a href="${deep}">Report</a><a href="/detail" target="_blank">Detail</a>
  <script>
    function record(){ navigator.sendBeacon('/record') }
    function refresh(){
      record();
      notice.textContent='Pending';
      setTimeout(()=>{state.textContent='Paid';notice.textContent='Ready'},950)
    }
  </script>`;
const paid = { key: 'Ref', row: 'TK-1', column: 'Status', value: 'Paid' };
const london = { ...paid, column: 'City', value: 'London' };
const ready = { text: 'Ready', cells: [paid, london] };
const malformed = [
  null,
  2,
  {},
  [],
  { typo: true },
  { url: 'https://x.test/?key=123' },
  { url: 'https://x.test/#' },
  { url: 'https://a@b.test/' },
  { url: 'file:///path' },
  { text: '' },
  { cells: [] },
  { cells: Array(9).fill(paid) },
  { cells: [null] },
  { cells: [{ ...paid, extra: true }] },
  { cells: [{ ...paid, column: 'Ref' }] },
  { cells: [{ ...paid, row: '  ' }] },
  { text: 'x'.repeat(161) },
];

const actions = `<table><tr><th>Ref</th><th>Status</th><th>Actions</th></tr>
  ${['TK-10', 'TK-1', 'TK-11']
    .map(
      (ref) => `<tr><td>${ref}</td><td>Open</td><td>
    <button onclick="act(this)">Inspect</button><button onclick="act(this)">Delete account</button></td></tr>`,
    )
    .join('')}
  </table><script>
  function act(btn) {
    const row=btn.closest('tr');
    row.cells[1].textContent='Seen';
    notice.textContent='Selected '+row.cells[0].textContent;
    navigator.sendBeacon('/record')
  }
  </script>`;
const inspect = { ...paid, column: 'Actions', value: 'Inspect' };
const selected = {
  text: 'Selected TK-1',
  cells: [
    { ...paid, value: 'Seen' },
    { ...paid, row: 'TK-10', value: 'Open' },
  ],
};
const fixtures: Record<string, string> = {
  '/actions': actions,
  '/sticky': `<style>th{position:sticky;top:0;background:#eee}td{height:42px}</style>
    <table><tr><th>Ref</th><th>Status</th><th>Actions</th></tr>
    ${Array.from({ length: 44 }, (_, i) =>
      `<tr><td>TK-${i}</td><td>Open</td><td><button
        onclick="this.closest('tr').cells[1].textContent='Seen'">Inspect</button></td></tr>`).join('')}
    </table>`,
  '/sortable': table
    .replace('>Ref</th>', '><a href="#sort"></a><a href="/detail">Ref</a></th>')
    .replace('>Status</th>', '><button>Status</button></th>')
    .replace('>TK-1</td>', '><a href="/detail">TK-1</a></td>'),
  '/form': `<label>City <input oninput="notice.textContent='Typed'"></label>
    <label>Language <select onchange="notice.textContent='Selected'"><option>German</option><option>Spanish</option></select></label>
    <label><input type="checkbox" onchange="notice.textContent='Checked'">Alerts</label>
    <script>document.onkeydown=e=>{if(e.key==='Escape')notice.textContent='Closed'}</script>`,
  '/recycled': actions.replaceAll(
    '<button onclick=',
    `<button onmouseenter="this.closest('tr').cells[0].textContent='TK-2'" onclick=`,
  ),
  '/twice': actions.replace('TK-11', 'TK-1'),
  '/repeated': actions.replaceAll('Delete account', 'Inspect'),
  '/covered':
    actions +
    '<div style="position:fixed;inset:0;background:white;z-index:90" role="dialog" aria-modal="true">Pick a region</div>',
  '/duplicate': table.replace('TK-10', 'TK-1'),
  '/headers': table.replace('<th>City', '<th>Status'),
  '/twin': table + table.replace('>Open</span>', '>Paid</span>'),
  '/split': table + table.replace('TK-1', 'TK-2').replace('>Open</span>', '>Paid</span>'),
  '/wide': table.replace('<td id="state">', '<td colspan="2" id="state">'),
  '/clipped': '<div style="width:82px;overflow:hidden">' + table + '</div>',
  '/hidden': table.replace('<span>Open</span>', '<span hidden>Open</span>'),
  '/framed': `<iframe width="600" srcdoc="${table.replaceAll('"', '&quot;')}"></iframe>`,
  '/stacked': '<style>th,td,tr{display:block}</style>' + table,
  '/below': '<div style="height:1500px"></div>' + table,
  '/swap': `${table}<script>setTimeout(()=>{notice.textContent='Late';state.textContent='Paid'},750)</script>`,
  '/grid': `<style>[role=row]{display:grid;grid-template-columns:120px 130px 160px;gap:8px}</style>
    <div role="grid"><div role="row"><div role="columnheader">City</div><div role="columnheader">Status</div><div role="columnheader">Ref</div></div>
    <div role="row"><div role="gridcell">London</div><div role="gridcell">Paid</div><div role="gridcell">TK-1</div></div></div>`,
};

test('visible conditions and compact MCP receipts', { timeout: 90_000 }, async (t) => {
  let records = 0;
  const server = createServer((req, res) => {
    if (req.url === '/record') {
      records++;
      return res.writeHead(204).end();
    }
    res.writeHead(req.url === '/error' ? 503 : 200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(base + (fixtures[req.url!] ?? app));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const trace = new CausalTraceBuffer();
  const page = await browser.newPage({ trace });
  const open = { ...paid, value: 'Open' };
  const brief = { untilTimeoutMs: 90 };

  await t.test(
    'exclude hidden descendants from prose, cell and heading without losing selected options',
    async () => {
      const result = await page.goto(url, {
        until: { text: 'Releve\u0301', cells: [open, london] },
        ...brief,
      });
      assert.equal(result.ok, true, result.view1d.text);
      assert.equal(result.until?.reads, 0);
      assert.doesNotMatch(result.view1d.text, /Paris|HIDDEN-/);
      assert.match(result.view1d.text, /Visible through contents/);
      assert.match(result.view1d.text, /Summary/);
      assert.match(result.view1d.text, /Oslo/);
      assert.equal((await page.find('HIDDEN-ONE')).totalMatches, 0);
    },
  );

  await t.test(
    'reject invalid conditions before dispatch, wait for the intended row, and dispatch only once',
    async () => {
      await page.goto(url);
      for (const until of malformed)
        await assert.rejects(page.click('Refresh', { until: until as VisibleExpectation }), TypeError);
      const decoy = await page.waitForText('Paid', { timeoutMs: 100 });
      assert.equal(decoy.ok, true);
      const mismatch = await page.waitFor({ cells: [paid, london] }, { timeoutMs: 70 });
      assert.equal(mismatch.ok, false);
      assert.deepEqual(mismatch.until.checks, { missing: ['cells[0]'], ambiguous: [] });
      const checked = await page.click('Refresh', { until: { ...ready, url: url + '/' } });
      assert.equal(checked.until?.status, 'visible', checked.view1d.text);
      assert.equal(records, 1);
      const prior = await page.press('Escape', { until: ready, ...brief });
      assert.equal(prior.until?.status, 'already_visible');
      assert.equal(records, 1);
    },
  );

  await t.test(
    'verify exact unshortened destinations, including a differing suffix and unexpected query',
    async () => {
      await page.goto(url);
      const result = await page.click('Report', { until: { url: url + deep, text: 'Relevé' }, ...brief });
      assert.equal(result.ok, true);
      assert.ok(!result.view1d.text.includes(url + deep));
      assert.equal((await page.waitFor({ url: url + deep + '2' }, { timeoutMs: 80 })).ok, false);
      const extra = await page.goto(url + deep + '?x', { until: { url: url + deep }, ...brief });
      assert.equal(extra.ok, false);
    },
  );

  await t.test('never combine old and new states or rely on row or column positions', async () => {
    const swap = await page.goto(url + '/swap', {
      until: { text: 'Late', cells: [open] },
      untilTimeoutMs: 1150,
    });
    assert.equal(swap.until?.status, 'timeout');
    assert.match(swap.view1d.text, /Late/);
    assert.deepEqual(swap.until?.checks?.missing, ['cells[0]']);
    const grid = await page.goto(url + '/grid', { until: { cells: [paid, london] }, ...brief });
    assert.equal(grid.ok, true, grid.view1d.text);
  });

  await t.test('honor sortable column headings and visible record links', async () => {
    const r = await page.goto(url + '/sortable', { until: { cells: [open] }, ...brief });
    assert.ok(r.ok, r.view1d.text);
    const target = { key: 'City', row: 'London', column: 'Ref', value: 'TK-1' };
    const clicked = await page.click(target, { until: { url: url + '/detail' }, ...brief });
    assert.ok(clicked.ok);
  });

  await t.test('a row scrolling partly behind sticky headers never replaces the header band', async () => {
    await page.goto(url + '/sticky');
    await page.evaluate('window.scrollTo(0,document.querySelectorAll("tr")[20].getBoundingClientRect().top+9)');
    const r = await page.observe();
    assert.match(r.view1d.text, /\| Ref \| Status \| Actions \|\n\| ---/, r.view1d.text);
    const row = 'TK-22';
    const done = await page.click({ ...inspect, row }, {
      until: { cells: [{ ...paid, row, value: 'Seen' }] }, ...brief,
    });
    assert.equal(done.ok, true, done.view1d.text);
  });

  for (const path of [
    'duplicate',
    'twin',
    'headers',
    'split',
    'wide',
    'framed',
    'stacked',
    'hidden',
    'below',
    'clipped',
  ]) {
    await t.test('reject unsupported or ambiguous evidence in ' + path, async () => {
      const row = path === 'split' ? paid : open;
      const result = await page.goto(url + '/' + path, { until: { cells: [row] }, ...brief });
      assert.equal(result.ok, false, result.view1d.text);
      if (['duplicate', 'twin', 'headers'].includes(path))
        assert.deepEqual(result.until?.checks?.ambiguous, ['cells[0]']);
    });
  }

  await t.test(
    'ignore field contents, labels and tainted values, respond to cancellation and keep conditions out of the trace',
    async () => {
      await page.goto(url);
      page.registerTaintedSecret('London');
      for (const text of ['INPUT-ONLY', 'TITLE-ONLY', 'ARIA-ONLY', 'London', 'unseen-8392', 'relevé']) {
        const result = await page.waitFor({ text, cells: [london] }, { timeoutMs: 60 });
        assert.deepEqual(result.until.checks?.missing, ['text', 'cells[0]']);
      }
      assert.doesNotMatch(JSON.stringify(trace.list()), /unseen-8392/);
      const ctrl = new AbortController();
      const pending = page.waitFor({ cells: [paid] }, { signal: ctrl.signal });
      setTimeout(() => ctrl.abort(), 120);
      await assert.rejects(pending, { code: 'ABORTED' });
    },
  );

  const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
  await t.test('a scoped click requires one visible key and control, even on a recycled row', async () => {
    const initial = records;
    for (const [path, code] of [
      ['twice', 'ROW_AMBIGUOUS'],
      ['repeated', 'ROW_AMBIGUOUS'],
      ['covered', 'ROW_MISSING'],
      ['recycled', 'ROW_CHANGED'],
    ]) {
      await page.goto(url + '/' + path);
      await assert.rejects(page.click(inspect), { code }, path);
    }
    await page.goto(url + '/actions');
    await assert.rejects(page.click({ ...inspect, value: 'Delete account' }), {
      code: 'COMMIT_GATE_BLOCKED',
    });
    await assert.rejects(page.click({ ...inspect, value: 'Ins' }), { code: 'ROW_MISSING' });
    await assert.rejects(page.click({ ...inspect, row: 'tk-1' }), { code: 'ROW_MISSING' });
    await assert.rejects(page.click({ ...inspect, column: 'Status' }), { code: 'ROW_MISSING' });
    await assert.rejects(page.click(inspect, { nth: 0 }), TypeError);
    assert.equal(records, initial);
    const done = await page.click(inspect, { until: selected, ...brief });
    assert.equal(done.ok, true, done.view1d.text);
    assert.equal(records, initial + 1);
  });
  const { createCycladeMcpController, TOOLS } = await import(mod);
  const mcp = createCycladeMcpController({ allowLocalhost: true });
  t.after(() => mcp.close());
  const receipt = async (name: string, args: object) => {
    const r = await mcp.callTool(name, args);
    assert.doesNotMatch(JSON.stringify(r), /PAGE-DIRECTIVE|HIDDEN-|London|Relevé|TK-1|https?:|unseen-8392/);
    return r;
  };
  await t.test('the receipt path covers keyboard, selection, text input and toggles', async () => {
    await receipt('goto', { url: url + '/form', until: { text: 'Relevé' } });
    for (const [name, args, text] of [
      ['type', { target: 'City', text: 'Lille' }, 'Typed'],
      ['select', { target: 'Language', option: 'Spanish' }, 'Selected'],
      ['toggle', { target: 'Alerts', checked: true }, 'Checked'],
      ['press', { key: 'Escape' }, 'Closed'],
    ] as const) {
      const r = await receipt(name, { ...args, until: { text } });
      assert.equal(r._meta?.cyclade?.until_status, 'visible', r.content[0].text);
    }
  });
  await t.test(
    'MCP can target and verify the row without showing any of the records to the caller',
    async () => {
      const initial = records;
      const until = { text: 'Relevé' };
      await receipt('goto', { url: url + '/twice', until });
      const ambiguous = await receipt('click', { target: inspect, until: selected });
      assert.match(ambiguous.content[0].text, /ROW_AMBIGUOUS/);
      await receipt('goto', { url: url + '/actions', until });
      const blocked = await receipt('click', {
        target: { ...inspect, value: 'Delete account' },
        until,
        confirm_commit: true,
      });
      assert.equal(blocked._meta.cyclade.commit_gate_blocked, true);
      assert.equal(records, initial);
      const done = await receipt('click', { target: inspect, until: selected });
      assert.equal(done.isError, false, done.content[0].text);
      assert.equal(done._meta.cyclade.until_status, 'visible');
      assert.equal(records, initial + 1);
    },
  );
  await t.test(
    'MCP returns no page prose on success, blocked responses, timeout or target errors',
    async () => {
      assert.ok(JSON.stringify(TOOLS).length <= 6000);
      const until = { text: 'Relevé' };
      const nav = await receipt('goto', { url, until });
      assert.equal(nav.isError, false);
      const initial = records;
      for (const bad of malformed)
        assert.equal((await receipt('click', { target: 'Refresh', until: bad })).isError, true);
      for (const [target, code] of [
        ['Review', 'AMBIGUOUS_TARGET'],
        ['Nothing', 'TARGET_NOT_FOUND'],
        ['Disabled ' + marker, 'DISABLED'],
        ['Delete account', 'COMMIT_GATE_BLOCKED'],
      ]) {
        const r = await receipt('click', { target, until, confirm_commit: true });
        assert.equal(r.isError, true);
        assert.match(r.content[0].text, new RegExp(code));
        if (code === 'COMMIT_GATE_BLOCKED') assert.equal(r._meta.cyclade.commit_gate_blocked, true);
      }
      assert.equal(records, initial);
      const timeout = await receipt('wait', { until: { text: 'unseen-8392', cells: [paid] }, ms: 100 });
      assert.equal(timeout.isError, true);
      assert.deepEqual(timeout._meta.cyclade.until_checks.missing, ['text', 'cells[0]']);
      const refreshed = await receipt('click', { target: 'Refresh', until: ready });
      assert.equal(refreshed._meta.cyclade.until_status, 'visible');
      assert.equal(records, initial + 1);
      const popup = await receipt('click', {
        target: 'Detail',
        until: { url: url + '/detail', cells: [open] },
      });
      assert.equal(popup.isError, false, popup.content[0].text);
      const blocked = await receipt('goto', { url: url + '/error', until });
      assert.equal(blocked._meta.cyclade.until_status, 'blocked');
      assert.equal(blocked.isError, true);
    },
  );
});
