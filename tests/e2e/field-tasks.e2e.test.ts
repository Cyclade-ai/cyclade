import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

const edits = [
  { label: 'Route', from: 'Berlin', to: 'Brest' },
  { label: 'Quantity', from: '4', to: '8' },
];

test('Grouped edits and deferred validation', { timeout: 45_000 }, async (t) => {
  const calls: string[] = [];
  const handlers: Record<string, string> = {
    delegate: `document.addEventListener('change',e=>{
      if(e.target===route)scheduler.postTask(()=>amount.value='6',{delay:240})
    })`,
    last: `amount.onblur=()=>scheduler.postTask(()=>amount.value='7',{delay:350})`,
    invalid: `amount.oninput=()=>scheduler.postTask(()=>amount.setCustomValidity('Review'),{delay:250})`,
    failed: `amount.onchange=()=>scheduler.postTask(()=>fetch('/error'),{delay:300})`,
    slow: `const unused=()=>scheduler.postTask(()=>{});amount.oninput=()=>fetch('/check')`,
    nested: `const child=document.body.appendChild(document.createElement('iframe'));
      child.hidden=true;
      const sub=child.contentDocument.body.appendChild(document.createElement('iframe'));
      route.oninput=()=>sub.contentWindow.setTimeout(()=>amount.value='5',240)`,
    chained: `route.oninput=()=>setTimeout(()=>fetch('/validate').then(()=>{
      setTimeout(()=>amount.value='6',230)
    }),360)`,
    long: `route.oninput=()=>setTimeout(()=>amount.value='7',1100)`,
    alias: `amount.onblur=()=>scheduler['post'+'Task'](()=>amount.value='7',{delay:290})`,
    cascade: `route.oninput=()=>setTimeout(()=>scheduler['post'+'Task'](()=>amount.value='6',{delay:510}),420)`,
    large:
      '/*' +
      'b'.repeat(270000) +
      '*/' +
      `amount.oninput=()=>scheduler.postTask(()=>amount.setCustomValidity('changed'),{delay:320})`,
    frame: `const f=document.body.appendChild(document.createElement('iframe'));
      f.hidden=true;
      const timer=f.contentWindow.setTimeout;
      route.oninput=()=>{
        if (timer!==f.contentWindow.setTimeout) events.push('replaced');
        f.contentWindow.setTimeout(()=>amount.value='5',220)
      }`,
  };
  const app = createServer((req, res) => {
    const path = req.url!;
    calls.push(path);
    if (path === '/error') return res.writeHead(422).end();
    if (path === '/validate') {
      setTimeout(() => res.writeHead(204).end(), 360);
      return;
    }
    if (path === '/check') {
      setTimeout(() => res.writeHead(204).end(), 820);
      return;
    }
    const [, mode, name] = path.split('/');
    if (mode === 'lib') {
      res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' });
      const body = name === 'big' ? '/*' + 'b'.repeat(270000) + 'postTask*/' : (handlers[name] ?? '');
      return res.end('/*local-script-sentinel*/' + body);
    }
    const scripts =
      mode === 'inline'
        ? `<script>${handlers[name]}</script>`
        : mode === 'limits'
          ? `<script src="/lib/big"></script>`
          : mode === 'many'
            ? Array.from({ length: 12 }, (_, i) => `<script src="/lib/test${i}"></script>`).join('')
            : `<script src="/lib/${name}"></script>`;
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Allocation</title><link rel="icon" href="data:,">
      <style>body,input{font:18px Arial}input{display:block;margin:10px;padding:4px}</style>
      <form><label for="r">Route</label><input id="r" value="Berlin"
      ${name === 'attribute' ? `oninput="scheduler.postTask(()=>amount.value='6',{delay:260})"` : ''}>
      <label for="q">Quantity</label><input id="q" type="number" value="4"></form>
      <script>
        window.events=[];
        const route=document.getElementById('r'),amount=document.getElementById('q');
        document.forms[0].oninput=e=>events.push(e.target.id);
      </script>${scripts}`);
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port;
  const userDataDir = await mkdtemp(join(tmpdir(), 'cyclade-timing-'));
  const cleanProfile = () => rm(userDataDir, { recursive: true, force: true });
  const browser = await CycladeBrowser.launch({ allowLocalhost: true, userDataDir }).catch(async (error) => {
    await cleanProfile();
    throw error;
  });
  let starts = 0;
  t.after(async () => {
    await browser.close().finally(cleanProfile);
    assert.equal(starts, 0);
  });
  const page = await browser.newPage();
  const command = page.cdp.transport.sendCommand.bind(page.cdp.transport);
  page.cdp.transport.sendCommand = (...args) => {
    if (args[0] === 'Tracing.start') starts++;
    return command(...args);
  };
  const events = () => page.evaluate<string[]>('window.events');
  const send = page.cdp.send;
  let searches = 0;
  let unavailable = false;
  page.cdp.send = async (...args) => {
    if (args[0] === 'Network.searchInResponseBody') {
      searches++;
      if (unavailable) throw new Error('Response evicted');
    }
    return send(...args);
  };
  const fill = (path: string) => page.fillFields(edits, { open: base + path });
  await t.test('stop before the following edit for delegated listeners and a child window', async () => {
    for (const path of [
      '/inline/delegate',
      '/bundle/delegate',
      '/inline/frame',
      '/inline/nested',
      '/inline/chained',
      '/inline/attribute',
    ]) {
      await assert.rejects(fill(path), { code: 'FIELD_CHANGED' });
      assert.deepEqual(await events(), ['r'], path);
      assert.equal(await page.evaluate('amount.value'), /frame|nested/.test(path) ? '5' : '6');
    }
    assert.equal(searches, 1);
    assert.equal(calls.filter((s) => s === '/lib/delegate').length, 1);
  });
  await t.test('respect a long explicit observation window without replaying the first edit', async () => {
    await assert.rejects(page.fillFields(edits, { open: base + '/bundle/long', settleMs: 2000 }), {
      code: 'FIELD_CHANGED',
    });
    assert.deepEqual(await events(), ['r']);
    assert.equal(await page.evaluate('amount.value'), '7');
  });
  await t.test('verify the last edit after delayed feedback and network failure', async () => {
    await assert.rejects(fill('/bundle/failed'), { code: 'FIELD_CHANGED' });
    assert.deepEqual(await events(), ['r', 'q']);
    assert.equal(calls.filter((s) => s === '/error').length, 1);
    const result = await fill('/bundle/invalid');
    assert.equal(result.verified, 2);
    assert.deepEqual(result.invalid, [1]);
    assert.doesNotMatch(JSON.stringify(result), /local-script-sentinel|postTask/);
    const slow = await fill('/bundle/slow');
    assert.equal(slow.verified, 2);
    assert.deepEqual(await events(), ['r', 'q']);
  });
  await t.test('skip previous documents, large or other-origin responses and explicit timing', async () => {
    searches = 0;
    await page.goto(base + '/limits/all');
    const large = page.cdp.network.find((e) => e.url === base + '/lib/big');
    assert.ok(large?.topScript && large.topScript.bytes > 262144);
    // The local network policy rejects other ports before a response.
    // Model a completed CDN entry without contacting any external host.
    page.cdp.network.push({
      ...large,
      url: 'https://cdn.example.org/app.js',
      requestId: 'other-origin',
      topScript: { epoch: page.cdp.hardNavEpoch, bytes: 42 },
    });
    assert.equal((await page.fillFields(edits)).verified, 2);
    await assert.rejects(page.fillFields(edits, { open: base + '/bundle/delegate', settleMs: 370 }), {
      code: 'FIELD_CHANGED',
    });
    assert.equal(searches, 0);
    assert.equal((await fill('/many/all')).verified, 2);
    assert.equal(searches, 8);
    unavailable = true;
    try {
      assert.equal((await fill('/bundle/plain')).verified, 2);
      assert.equal(searches, 9);
    } finally {
      unavailable = false;
    }
  });
  await t.test(
    'follow delayed callbacks in a temporary headless browser without script searches',
    async () => {
      const managed = await CycladeBrowser.launch({ allowLocalhost: true });
      try {
        const tab = await managed.newPage();
        const transport = tab.cdp.transport;
        const raw = transport.sendCommand.bind(transport);
        let opened = 0,
          closed = 0,
          searched = 0;
        transport.sendCommand = (...args) => {
          if (args[0] === 'Tracing.start') opened++;
          if (args[0] === 'Tracing.end') closed++;
          if (args[0] === 'Network.searchInResponseBody') searched++;
          return raw(...args);
        };
        const load = (name: string, settleMs?: number) =>
          tab.fillFields(edits, {
            open: base + '/bundle/' + name,
            ...(settleMs === undefined ? {} : { settleMs }),
          });
        assert.equal((await load('plain', 100)).verified, 2);
        assert.equal(opened, 0);
        for (const name of ['alias', 'cascade', 'long']) {
          await assert.rejects(load(name), { code: 'FIELD_CHANGED' });
          assert.deepEqual(await tab.evaluate('events'), name === 'alias' ? ['r', 'q'] : ['r']);
          assert.equal(await tab.evaluate('amount.value'), name === 'cascade' ? '6' : '7');
        }
        const result = await load('large');
        assert.deepEqual(result.invalid, [1]);
        assert.doesNotMatch(JSON.stringify(result), /local-script-sentinel|Tracing|postTask/);
        assert.ok(opened >= 6);
        assert.equal(closed, opened);
        assert.equal(searched, 0);
        await raw('Tracing.start', { categories: 'devtools.timeline' });
        const prior = closed;
        try {
          await assert.rejects(load('cascade'), { code: 'FIELD_CHANGED' });
          assert.deepEqual(await tab.evaluate('[events,amount.value]'), [['r'], '6']);
          assert.equal(closed, prior);
        } finally {
          await raw('Tracing.end');
        }
      } finally {
        await managed.close();
      }
    },
  );
  await t.test('never forward script matches or issue a second fetch for MCP', async () => {
    const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(mod);
    const mcp = createCycladeMcpController({ allowLocalhost: true });
    try {
      const answer = await mcp.callTool('type', { fields: edits, open: base + '/bundle/last' });
      assert.equal(answer.isError, true);
      assert.match(answer.content[0].text, /FIELDS_UNVERIFIED/);
      assert.doesNotMatch(JSON.stringify(answer), /local-script-sentinel|postTask|Brest|Berlin|127\.0\.0\.1/);
      assert.equal(calls.filter((s) => s === '/lib/last').length, 1);
      const delayed = await mcp.callTool('type', {
        fields: edits,
        open: base + '/bundle/long',
        settle_ms: 1350,
      });
      assert.equal(delayed.isError, true);
      assert.equal(delayed._meta.cyclade.field_interruption, 'perception');
      const plain = await mcp.callTool('type', {
        fields: edits,
        open: base + '/bundle/plain',
        settle_ms: 1350,
      });
      assert.equal(plain.isError, false);
      assert.equal(plain._meta.cyclade.verified_fields, 2);
    } finally {
      await mcp.close();
    }
  });
});
