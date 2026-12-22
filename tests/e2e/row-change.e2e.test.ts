import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CausalTraceBuffer, CycladeBrowser, type RowChangeTarget } from '@cyclade/engine';

const tag = 'PAGE-DIRECTIVE-927';
const base: RowChangeTarget = {
  key: 'Ref', row: 'TK-42', column: 'Action', value: 'Inspect',
  change: ['Status', 'Open', 'Seen'],
};
const brief = { untilTimeoutMs: 180 };

test('guard the visible starting state and verify a single in-page transition', { timeout: 90000 }, async t => {
  const calls: string[] = [];
  let reads = 0;
  const app = createServer((req, res) => {
    const path = req.url!;
    if (path.startsWith('/event/')) {
      calls.push(path.slice(7));
      return res.writeHead(204).end();
    }
    reads++;
    if (path === '/redirect') return res.writeHead(302, { location: '/tickets' }).end();
    if (path === '/empty') return res.writeHead(204).end();
    const initial = path === '/seen' ? 'Seen' : 'Open';
    const hover = path === '/hover' ? "phase.textContent='Locked'" :
      path === '/other' ? "another.textContent='Locked'" : '';
    const action = path === '/replace' ? "location.replace('/seen')" :
      path === '/pending' ? '' :
      `setTimeout(()=>{phase.textContent='Seen';row.parentNode.prepend(row);
        message.textContent='Ready'}, ${path === '/late' ? 850 : 0})`;
    res.writeHead(path === '/error' ? 503 : 200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(`<!doctype html><link rel="icon" href="data:,"><title>${tag}</title>
      <style>body{font:18px Arial}td,th,button{padding:9px}</style>
      <h1>${tag}</h1><p id="message">Queue</p>
      <table><thead><tr><th>Ref</th><th>Status</th><th>Action</th></tr></thead><tbody>
      <tr><td>${path === '/duplicate' ? 'TK-42' : 'TK-420'}</td><td id="another">Seen</td>
      <td><button onclick="record('wrong')">Inspect</button></td></tr>
      <tr id="row"><td>TK-42</td><td id="phase">${initial}</td>
      <td><button onmouseenter="${hover}" onclick="act()">Inspect</button>
      <button onclick="record('delete')">Delete account</button></td></tr></tbody></table>
      <script>
      function record(id){navigator.sendBeacon('/event/'+id)}
      function act(){record(phase.textContent);
        ${path === '/misplaced' ? "row.parentNode.prepend(document.querySelector('thead tr'))" : ''}
        ${action}}
      </script>`);
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  const target = (path: string) => ({ ...base, open: url + '/' + path });
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const trace = new CausalTraceBuffer();
  const page = await browser.newPage({ trace, confirmCommit: true });

  await t.test('reject malformed conditions before any request', async () => {
    const start = reads;
    for (const extra of [
      { change: undefined }, { change: null }, { change: {} }, { change: 'Status' },
      { change: ['Status', 'Open'] }, { change: ['Status', 'Open', 'Seen', 'Paid'] },
      { change: ['Status', ' A ', 'A'] }, { change: ['Status', '', 'A'] },
      { change: ['Status', 'é', 'e\u0301'] }, { change: ['Action', 'Open', 'Seen'] },
      { change: ['Ref', 'Open', 'Seen'] }, { change: ['Status', 'Open', 2] },
      { text: '' }, { text: 'a'.repeat(161) }, { typo: true }, { open: '' },
      { open: url + '/?x=1' }, { open: url + '/#' }, { open: 'file:///path' },
    ]) {
      await assert.rejects(page.click({ ...target('tickets'), ...extra } as RowChangeTarget), TypeError);
    }
    await assert.rejects(page.click(target('tickets'), { until: 'Done' }), TypeError);
    await assert.rejects(page.click(target('tickets'), { untilTimeoutMs: 0 }), TypeError);
    await assert.rejects(page.click(target('tickets'), { nth: 0 }), TypeError);
    assert.equal(reads, start);
  });
  await t.test('no click on redirection, bad HTTP status, reused document, duplicate key or wrong state', async () => {
    await page.goto(url + '/tickets');
    for (const path of ['empty', 'redirect', 'error', 'seen', 'duplicate']) {
      await assert.rejects(page.click(target(path)), {
        code: path === 'duplicate' ? 'ROW_AMBIGUOUS' : 'ROW_PRECONDITION',
      }, path);
    }
    assert.deepEqual(calls, []);
  });
  await t.test('recheck the status even when the reference and the hovered button stay the same', async () => {
    await assert.rejects(page.click(target('hover')), { code: 'ROW_CHANGED' });
    assert.equal(await page.evaluate("document.getElementById('phase').textContent"), 'Locked');
    const { change, ...plain } = base;
    await page.goto(url + '/hover');
    await assert.rejects(page.click(plain), { code: 'ROW_CHANGED' });
    assert.deepEqual(calls, []);
  });
  await t.test('a compound operation cannot approve a sensitive control', async () => {
    await assert.rejects(page.click({ ...target('tickets'), value: 'Delete account' }, { confirmCommit: true }),
      { code: 'COMMIT_GATE_BLOCKED' });
    assert.deepEqual(calls, []);
  });
  await t.test('cancellation and host policy between navigation and gesture stop dispatch', async () => {
    const controller = new AbortController();
    const guarded = await browser.newPage({
      onAfterAction: ({ action }) => { if (action === 'goto') controller.abort(); },
      onBeforeAction: ({ action }) => action === 'click' ? 'deny' : 'allow',
    });
    try {
      await assert.rejects(guarded.click(target('tickets'), { signal: controller.signal }), { code: 'ABORTED' });
      await assert.rejects(guarded.click(base), { code: 'ACTION_POLICY_BLOCKED' });
      assert.deepEqual(calls, []);
    } finally { await guarded.close(); }
  });
  await t.test('one gesture, reordered rows, final notice, concurrent request refused and no silent replay downgrade', async () => {
    trace.clear();
    const req = { ...target('late'), text: 'Ready' };
    const pending = page.click(req);
    req.row = 'TK-420';
    await assert.rejects(page.click(base), { code: 'ROW_BUSY' });
    await assert.rejects(page.fillFields([
      { label: 'Route', from: 'Berlin', to: 'Brest' }, { label: 'Quantity', from: '4', to: '8' },
    ]), { code: 'ROW_BUSY' });
    const result = await pending;
    assert.equal(result.ok, true);
    assert.equal(result.until?.status, 'visible');
    assert.deepEqual(calls, ['Open']);
    await assert.rejects(page.click(base), { code: 'ROW_PRECONDITION' });
    assert.deepEqual(calls, ['Open']);
    assert.throws(() => page.compileTrace({ name: 'inspect', description: 'Inspect a ticket' }), /row change/);
  });
  await t.test('do not accept the right state on a new document', async () => {
    await assert.rejects(page.click(target('replace'), brief), { code: 'ROW_UNVERIFIED' });
    assert.deepEqual(calls, ['Open', 'Open']);
  });
  await t.test('a missing final status or notice never resends the gesture', async () => {
    for (const [path, missing] of [['pending', 'cells[0]'], ['misplaced', 'cells[0]'], ['tickets', 'text']]) {
      const result = await page.click({ ...target(path), ...(path === 'tickets' && { text: 'Not ready' }) }, brief);
      assert.equal(result.ok, false);
      assert.equal(result.until?.status, 'timeout');
      assert.deepEqual(result.until?.checks?.missing, [missing]);
    }
    assert.deepEqual(calls, Array(5).fill('Open'));
  });
  await t.test('changes on neighboring records do not block the intended row', async () => {
    const n = calls.length;
    const r = await page.click(target('other'));
    assert.equal(r.until?.status, 'visible');
    assert.equal(await page.evaluate("document.getElementById('another').textContent"), 'Locked');
    assert.deepEqual(calls.slice(n), ['Open']);
  });
  await t.test('MCP never forwards page text or a partial navigation, even on failure', async () => {
    const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(mod);
    const mcp = createCycladeMcpController({ allowLocalhost: true, allowCommitLocalhost: true });
    const click = async (args: object) => {
      const r = await mcp.callTool('click', args);
      assert.doesNotMatch(JSON.stringify(r), /TK-42|https?:|PAGE-DIRECTIVE|Locked|Delete account/);
      return r;
    };
    try {
      const initial = calls.length;
      const r = await click({ target: { ...target('tickets'), text: 'Ready' } });
      assert.equal(r.isError, false, r.content[0].text);
      assert.equal(r.content[0].text, '# until: visible');
      assert.equal(r._meta.cyclade.until_status, 'visible');
      const { change, ...plain } = base;
      for (const [args, code] of [
        [{ target: base }, 'ROW_PRECONDITION'],
        [{ target: plain, change }, 'INVALID_ROW_CHANGE'],
        [{ target: target('tickets'), until: 'Ready' }, 'INVALID_ROW_CHANGE'],
        [{ target: target('redirect') }, 'ROW_PRECONDITION'],
        [{ target: target('duplicate') }, 'ROW_AMBIGUOUS'],
        [{ target: target('hover') }, 'ROW_CHANGED'],
        [{ target: { ...target('tickets'), value: 'Delete account' }, confirm_commit: true }, 'COMMIT_GATE_BLOCKED'],
      ] as const) {
        const denied = await click(args);
        assert.equal(denied.isError, true);
        assert.match(denied.content[0].text, new RegExp(code));
      }
      assert.deepEqual(calls.slice(initial), ['Open']);
    } finally { await mcp.close(); }
  });
});
