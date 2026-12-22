import { after, before, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { CycladeBrowser, type HttpPolicyRequest } from '@cyclade/engine';

async function eventually(check: () => boolean) {
  const deadline = Date.now() + 6000;
  while (!check() && Date.now() < deadline) await delay(30);
  assert.ok(check());
}

describe('HTTP policy on a dedicated browser', () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    const url = req.url!;
    hits.push(req.method + ' ' + url);
    if (url === '/redirect') return res.writeHead(307, { Location: '/after' }).end();
    if (url === '/worker.js' || url === '/service.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' });
      const request = `fetch('/background',{method:'POST'}).catch(()=>{})`;
      return res.end(
        url === '/worker.js' ? request : `self.addEventListener('install',e=>e.waitUntil(${request}))`,
      );
    }
    if (url === '/frame' || url === '/popup') {
      return res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(`<script>fetch('/child',{method:'POST'}).catch(()=>{})</script>`);
    }
    if (url !== '/' && url !== '/reports') return res.writeHead(204).end();
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
      <title>Work queue</title><style>button{margin:30px;padding:20px}</style>
      <button onclick="send()">Details</button>
      <button onclick="setTimeout(send,1200)">Later</button>
      <button onclick="fetch('/seen')">Help</button>
      <button onclick="this.textContent='Monthly report';send()">Reports</button>
      <script>function send(){return fetch('/record?private=value',{method:'POST',body:'PRIVATE_BODY'}).catch(()=>{})}
      ${url === '/reports' ? 'send()' : ''}</script>`);
  });
  let base: string;
  let browser: CycladeBrowser;
  before(async () => {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    base = 'http://127.0.0.1:' + addr.port;
    browser = await CycladeBrowser.launch({
      allowLocalhost: true,
      confirmCommit: true,
      httpPolicy: 'safe-methods',
    });
  });
  after(async () => {
    await browser?.close();
    server.closeAllConnections();
    server.close();
  });

  it('filters after page routes, across isolated contexts and despite click approval', async (t) => {
    const first = await browser.newPage({ url: base });
    const ctx = await browser.newContext();
    t.after(async () => {
      await first.close();
      await ctx.close();
    });
    const second = await ctx.newPage({ url: base });
    await first.route('**/route', (r) => r.continue({ method: 'POST' }));
    const prior = browser.httpPolicyStats!;
    const [reads, blocked] = await Promise.all([
      first.evaluate(
        `Promise.all(['GET','HEAD','OPTIONS'].map(method=>fetch('/ok',{method}).then(r=>r.status)))`,
      ),
      second.evaluate(
        `Promise.all(['PUT','PATCH','DELETE'].map(method=>fetch('/no',{method}).then(()=>true,()=>false)))`,
      ),
    ]);
    assert.deepEqual(reads, [204, 204, 204]);
    assert.deepEqual(blocked, [false, false, false]);
    assert.equal(await first.evaluate(`fetch('/route').then(()=>true,()=>false)`), false);
    await second.click('Details', { confirmCommit: true });
    await eventually(() => browser.httpPolicyStats!.blocked === prior.blocked + 5);
    assert.equal(
      hits.some((h) => /\/no|\/record|\/route/.test(h)),
      false,
    );
    assert.ok(hits.includes('GET /ok') && hits.includes('HEAD /ok') && hits.includes('OPTIONS /ok'));
    assert.equal(browser.httpPolicyStats!.policyErrors, 0);
    prior.blocked = -1;
    assert.ok(browser.httpPolicyStats!.blocked >= 5);
  });

  it('covers immediate popup and frame requests, beacon and dedicated and service workers', async (t) => {
    const ctx = await browser.newContext();
    t.after(() => ctx.close());
    const p = await ctx.newPage({ url: base });
    const start = browser.httpPolicyStats!.blocked;
    await p.evaluate(`(async()=>{
      navigator.sendBeacon('/beacon','test');
      window.worker=new Worker('/worker.js');
      const frame=document.createElement('iframe');frame.src='/frame';document.body.appendChild(frame);
      window.open('/popup','_blank');
      await navigator.serviceWorker.register('/service.js');
      return true;
    })()`);
    await eventually(() => browser.httpPolicyStats!.blocked >= start + 5);
    assert.ok(
      hits.includes('GET /popup') &&
        hits.includes('GET /frame') &&
        hits.includes('GET /worker.js') &&
        hits.includes('GET /service.js'),
    );
    assert.equal(
      hits.some((h) => h.startsWith('POST ')),
      false,
    );
  });

  it('the host may approve a specific POST, reject GET and recheck a redirect', async (t) => {
    const seen: HttpPolicyRequest[] = [];
    const b = await CycladeBrowser.launch({
      engine: browser.engine,
      allowLocalhost: true,
      httpPolicy: (r) => {
        seen.push(r);
        if (r.url === base + '/problem') throw new Error('test host failure');
        return r.method === 'GET'
          ? r.url !== base + '/after'
          : r.method === 'POST' && r.url === base + '/lookup';
      },
    });
    t.after(() => b.close());
    const p = await b.newPage({ url: base });
    assert.deepEqual(
      await p.evaluate(
        `Promise.all([['/lookup','POST'],['/lookup?extra=1','POST'],['/problem','POST'],['/redirect','GET']].map(([url,method])=>fetch(url,{method}).then(()=>true,()=>false)))`,
      ),
      [true, false, false, false],
    );
    assert.ok(hits.includes('POST /lookup'));
    assert.equal(
      hits.some((h) => /extra=1|\/problem|\/after/.test(h)),
      false,
    );
    assert.ok(seen.some((r) => r.url === base + '/after' && r.redirected));
    assert.equal(b.httpPolicyStats?.blocked, 3);
    assert.equal(b.httpPolicyStats?.policyErrors, 1);
    assert.equal(browser.httpPolicyStats?.policyErrors, 0);
  });

  it('leaves normal browser traffic alone and rejects unsupported policy scopes', async (t) => {
    const b = await CycladeBrowser.launch({ engine: browser.engine, allowLocalhost: true });
    t.after(() => b.close());
    assert.equal(b.httpPolicyStats, null);
    const p = await b.newPage({ url: base });
    assert.equal(await p.evaluate(`fetch('/normal',{method:'POST'}).then(r=>r.status)`), 204);
    const opts = { engine: browser.engine, httpPolicy: 'safe-methods' as const, allowLocalhost: true };
    await assert.rejects(b.newPage(opts), /launch/);
    await assert.rejects(b.newContext(opts), /launch/);
    await assert.rejects(CycladeBrowser.connectPage('unused', opts), /launch/);
    await assert.rejects(CycladeBrowser.launch({ ...opts, userDataDir: 'unused' }), /fresh/);
    await assert.rejects(
      CycladeBrowser.launch({ ...opts, httpPolicy: 'invalid' as 'safe-methods' }),
      /httpPolicy/,
    );
  });

  it('MCP preserves a partial view and marks changed views as unverified, without widening receipts', async (t) => {
    const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController }: typeof import('../../packages/mcp-server') = await import(mod);
    const client = createCycladeMcpController({
      engine: browser.engine,
      httpPolicy: 'safe-methods',
      allowLocalhost: true,
    });
    t.after(() => client.close());
    const view = await client.callTool('goto', { url: base + '/reports' });
    assert.equal(view.isError, false);
    assert.equal(view._meta?.http_policy?.blocked, 1);
    assert.match(view.content[0].text, /HTTP_POLICY_BLOCKED[^\n]*incomplete[\s\S]*Reports/);
    const partial = await client.callTool('click', { target: 'Reports' });
    assert.equal(partial.isError, true);
    assert.equal(partial._meta?.cyclade?.recovery_view, true);
    assert.match(partial.content[0].text, /HTTP_POLICY_BLOCKED[\s\S]*Monthly report/);
    assert.doesNotMatch(JSON.stringify(partial), /PRIVATE_BODY|private=|record/);
    const read = await client.callTool('observe', {});
    assert.equal(read.isError, false);
    assert.equal(read._meta?.http_policy, undefined);
    await client.callTool('goto', { url: base });
    const limited = await client.callTool('click', { target: 'Reports', until: 'Monthly report' });
    assert.equal(limited.isError, true);
    assert.equal(limited._meta?.http_policy?.blocked, 1);
    assert.doesNotMatch(
      JSON.stringify(limited),
      /Monthly report|Reports|PRIVATE_BODY|private=|record|127\.0\.0\.1/,
    );
    assert.ok(!hits.some((h) => h.includes('/record')));
  });

  it('MCP never reports a successful receipt on denial or silently executes after a delayed denial', async (t) => {
    const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController }: typeof import('../../packages/mcp-server') = await import(mod);
    const opts = {
      engine: browser.engine,
      httpPolicy: 'safe-methods' as const,
      allowLocalhost: true,
      allowCommit: true,
    };
    assert.throws(() => createCycladeMcpController({ ...opts, cdpEndpoint: 'http://unused' }), /locally/);
    const client = createCycladeMcpController(opts);
    t.after(() => client.close());
    assert.equal((await client.callTool('goto', { url: base })).isError, false);
    const denied = await client.callTool('click', {
      target: 'Details',
      httpPolicy: false,
      confirm_commit: true,
    });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /HTTP_POLICY_BLOCKED/);
    assert.doesNotMatch(JSON.stringify(denied), /PRIVATE_BODY|private=|record|127\.0\.0\.1/);
    assert.deepEqual(denied._meta?.http_policy, { blocked: 1, before_call: false });
    assert.equal((await client.callTool('click', { target: 'Later' })).isError, false);
    await delay(1550);
    const delayed = await client.callTool('click', { target: 'Help' });
    assert.deepEqual(delayed._meta?.http_policy, { blocked: 1, before_call: true });
    assert.ok(!hits.includes('GET /seen'));
    assert.equal((await client.callTool('click', { target: 'Help' })).isError, false);
    assert.ok(hits.includes('GET /seen'));
    assert.equal(
      hits.some((h) => h.includes('/record')),
      false,
    );
  });
});
