import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { CausalTraceBuffer, CycladeBrowser } from '@cyclade/engine';

const form = `<!doctype html><meta charset="utf-8"><h1>Preferences</h1>
<p id="result">No changes</p>
<label>City <input oninput="result.textContent='City changed'"></label>
<label>Country <select onchange="result.textContent='Country changed'">
<option>France</option><option>Belgium</option></select></label>
<label><input type="checkbox" onchange="result.textContent='Alerts changed'">Alerts</label>
<script>document.onkeydown=e=>{if(e.key==='Escape')result.textContent='Panel closed'}</script>`;

const app = `<!doctype html><meta charset="utf-8"><title>Approved</title>
<style>body{font:18px Arial}button,input,td{font:16px Arial;padding:8px}</style>
<h1>Support</h1><p id="result">Not approved</p><p id="noise">Waiting</p>
<button onclick="run('Quick',0)">Quick</button>
<button onclick="run('Deferred',1150)">Deferred</button>
<button onclick="run('Same',0)">Same</button>
<button disabled>Unavailable</button>
<a href="/form" target="_blank">Preferences tab</a>
<input value="Approved"><button aria-label="Approved">Status</button>
<p hidden>Approved</p><p style="opacity:0">Approved</p>
<p>private-display-812</p>
<table><thead><tr><th>Ticket</th><th>Action</th></tr></thead><tbody id="rows"></tbody></table>
<script>
function render(ids){
 rows.innerHTML=ids.map(id=>'<tr><td>'+id+'</td><td><button onclick="run(&quot;'+id+'&quot;,0)">Inspect</button></td></tr>').join('')
}
render(['TK-1','TK-2']);
if(location.pathname==='/reorder'){
 const events=new EventSource('/events');
 events.onmessage=()=>{
   render(['TK-2','TK-3','TK-1']);
   events.close();
   navigator.sendBeacon('/mounted')
 }
}
function run(id,ms){
 navigator.sendBeacon('/action/'+id);
 if(id==='Same')return;
 result.textContent='Pending';
 const timer=setInterval(()=>noise.textContent='Loading '+Date.now(),25);
 setTimeout(()=>{clearInterval(timer);result.textContent='Réponse '+id},ms);
}
</script>`;

test('one gesture, bounded visible evidence and current recovery handles', { timeout: 60_000 }, async t => {
  const calls: string[] = [];
  let events: ServerResponse | undefined;
  let acknowledge!: () => void;
  const mounted = new Promise<void>(resolve => { acknowledge = resolve; });
  const server = createServer((req, res) => {
    if (req.url === '/events') {
      events = res;
      res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': connected\n\n');
      return;
    }
    if (req.url === '/mounted') {
      acknowledge();
      return res.writeHead(204).end();
    }
    if (req.url?.startsWith('/action/')) {
      calls.push(req.url.slice('/action/'.length));
      return res.writeHead(204).end();
    }
    res.writeHead(req.url === '/error' ? 503 : 200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(req.url === '/form' ? form : app);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const trace = new CausalTraceBuffer();
  const page = await browser.newPage({ trace });

  await t.test('reject invalid conditions before dispatch, reuse the immediate view and mark prior text', async () => {
    await page.goto(url);
    await assert.rejects(page.click('Quick', { until: '   ' }), TypeError);
    await assert.rejects(page.click('Quick', { until: 'x', untilTimeoutMs: 49 }), TypeError);
    const disabled = await page.click('Unavailable', { until: 'Support' });
    assert.equal(disabled.ok, false);
    assert.equal(disabled.until, undefined);
    const fast = await page.click('Quick', { until: ' RE\u0301PONSE   quick ' });
    assert.equal(fast.until?.status, 'visible', fast.view1d.text);
    assert.equal(fast.until?.reads, 0);
    const same = await page.click('Same', { until: 'Réponse Quick' });
    assert.equal(same.until?.status, 'already_visible');
    assert.deepEqual(calls, ['Quick', 'Same']);
  });

  await t.test('unrelated mutations cannot validate the result or repeat the gesture', async () => {
    const start = trace.list().length;
    const delayed = await page.click('Deferred', { until: 'Réponse Deferred' });
    assert.equal(delayed.until?.status, 'visible', delayed.view1d.text);
    assert.ok(delayed.until.reads <= 8);
    assert.match(delayed.view1d.text, /Réponse Deferred/);
    const events = trace.list().slice(start);
    assert.deepEqual(events.map(e => e.kind), delayed.until.reads ? ['click', 'wait'] : ['click']);
    assert.equal(calls.filter(s => s === 'Deferred').length, 1);
  });

  await t.test('ignore substring, title, labels, hidden and tainted text, never echo a missing query', async () => {
    page.registerTaintedSecret('private-display-812');
    await page.goto(url);
    for (const text of ['Approved','private-display-812','missing-wait-909']) {
      const result = await page.waitForText(text, { timeoutMs: 90 });
      assert.equal(result.until.status, 'timeout', result.view1d.text);
      assert.equal(result.ok, false);
      assert.ok(result.until.reads >= 2);
      assert.doesNotMatch(result.view1d.text, /private-display-812|missing-wait-909/);
    }
    assert.doesNotMatch(JSON.stringify(trace.list()), /missing-wait-909/);
  });

  await t.test('HTTP error wins over the visible heading and cancellation interrupts listening', async () => {
    const error = await page.goto(url + 'error', { until: 'Support' });
    assert.equal(error.until?.status, 'blocked');
    assert.equal(error.ok, false);
    await page.goto(url);
    const controller = new AbortController();
    const pending = page.waitForText('Missing', { signal: controller.signal });
    setTimeout(() => controller.abort(), 120);
    await assert.rejects(pending, { code: 'ABORTED' });
    assert.equal((await page.waitForText('Support')).until.status, 'visible');
  });

  await t.test('each form action keeps its own verified result and the expected visible outcome', async () => {
    await page.goto(url + 'form');
    const typed = await page.type('City', 'Lille', { until: 'City changed', untilTimeoutMs: 200 });
    assert.equal(typed.until?.status, 'visible', typed.view1d.text);
    assert.equal(typed.value, 'Lille');
    const selected = await page.select('Country', 'Belgium', { until: 'Country changed', untilTimeoutMs: 200 });
    assert.equal(selected.until?.status, 'visible', selected.view1d.text);
    const toggled = await page.toggle('Alerts', true, { until: 'Alerts changed', untilTimeoutMs: 200 });
    assert.equal(toggled.until?.status, 'visible', toggled.view1d.text);
    assert.equal(toggled.checked, true);
    const key = await page.press('Escape', { until: 'Panel closed', untilTimeoutMs: 200 });
    assert.equal(key.until?.status, 'visible', key.view1d.text);
    const timeout = await page.toggle('Alerts', false, { until: 'unconfirmed', untilTimeoutMs: 80 });
    assert.equal(timeout.checked, false);
    assert.equal(timeout.ok, false);
    assert.equal(timeout.until?.status, 'timeout');
    assert.match(timeout.view1d.text, /Alerts changed/);
  });

  const path = '../../packages/mcp-server/cyclade-mcp.mjs';
  const { createCycladeMcpController, TOOLS } = await import(path);
  const mcp = createCycladeMcpController({ allowLocalhost: true });
  t.after(() => mcp.close());
  await t.test('MCP validates conditions, waits in one call and distinguishes a timeout from an action failure', async () => {
    assert.ok(JSON.stringify(TOOLS).length <= 6000);
    const nav = await mcp.callTool('goto', { url, until: 'Support' });
    assert.equal(nav._meta.cyclade.until_status, 'visible');
    const before = calls.length;
    for (const until of [42, '', 'x'.repeat(161)]) {
      assert.equal((await mcp.callTool('click', { target: 'Quick', until })).isError, true);
    }
    for (const ms of [0, true, '100', 6001]) {
      assert.equal((await mcp.callTool('wait', { until: 'Support', ms })).isError, true);
    }
    assert.equal((await mcp.callTool('scroll', { until: 'Support' })).isError, true);
    const delayed = await mcp.callTool('click', { target: 'Deferred', until: 'Réponse Deferred' });
    assert.equal(delayed.isError, false, delayed.content[0].text);
    assert.equal(delayed._meta.cyclade.until_status, 'visible');
    assert.match(delayed.content[0].text, /Réponse Deferred/);
    const timeout = await mcp.callTool('wait', { until: 'missing-wait-909', ms: 100 });
    assert.equal(timeout.isError, true);
    assert.equal(timeout._meta.cyclade.until_status, 'timeout');
    assert.match(timeout.content[0].text, /UNTIL_TIMEOUT.*\n[\s\S]*Réponse Deferred/);
    assert.doesNotMatch(timeout.content[0].text, /missing-wait-909|ACTION_FAILED|already ran/);
    assert.deepEqual(calls.slice(before), ['Deferred']);
  });

  await t.test('MCP target errors return row context in the error, without a second agent read', async () => {
    const original = await mcp.callTool('goto', { url: url + 'reorder' });
    assert.doesNotMatch(original.content[0].text, /TK-3/);
    assert.ok(events);
    events.write('data: reorder\n\n');
    await mounted;
    const before = calls.length;
    for (const [target, reason] of [['Unknown label','TARGET_NOT_FOUND'],['Inspect','AMBIGUOUS_TARGET']]) {
      const result = await mcp.callTool('click', { target, until: 'Support' });
      assert.equal(result.isError, true);
      assert.equal(result._meta?.cyclade.recovery_view, true, result.content[0].text);
      assert.match(result.content[0].text, new RegExp(reason));
      assert.equal(calls.length, before);
      assert.match(result.content[0].text, /TK-3/);
      const line = result.content[0].text.split('\n').find((l: string) => l.includes('TK-2'));
      const handle = line?.match(/\[(@\d+) btn "Inspect"/)?.[1];
      assert.ok(handle, result.content[0].text);
      if (target === 'Inspect') {
        const chosen = await mcp.callTool('click', { target: handle, until: 'Réponse TK-2' });
        assert.equal(chosen.isError, false, chosen.content[0].text);
      }
    }
    assert.deepEqual(calls.slice(before), ['TK-2']);
  });

  await t.test('a timed-out click returns the final view, a popup is read on the newly selected tab', async () => {
    const before = calls.length;
    const timeout = await mcp.callTool('click', { target: 'Quick', until: 'unconfirmed' });
    assert.equal(timeout.isError, true);
    assert.match(timeout.content[0].text, /UNTIL_TIMEOUT.*already ran[\s\S]*Réponse Quick/);
    assert.deepEqual(calls.slice(before), ['Quick']);
    const opened = await mcp.callTool('click', { target: 'Preferences tab', until: 'Preferences' });
    assert.equal(opened._meta?.cyclade.until_status, 'visible', opened.content[0].text);
    assert.match(opened.content[0].text, /Country/);
    assert.doesNotMatch(opened.content[0].text, /TK-3/);
  });
});
