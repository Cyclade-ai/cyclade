import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

const fields = [
  { label: 'Route', from: 'Berlin', to: 'Brest' },
  { label: 'Quantity', from: '4', to: '8' },
];

test('open a known form and verify all edits in one call', { timeout: 60000 }, async (t) => {
  const hits: string[] = [];
  const app = createServer((req, res) => {
    const path = req.url!;
    hits.push(path);
    if (path === '/redirect') return res.writeHead(302, { Location: '/login' }).end();
    if (path === '/validation') return res.writeHead(503).end();
    if (path === '/ack') return res.writeHead(204).end();
    if (path === '/slowAck') {
      setTimeout(() => res.writeHead(204).end(), 470);
      return;
    }
    const status = path === '/denied' ? 401 : path === '/unavailable' ? 503 : 200;
    res.writeHead(status, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Allocation</title><link rel="icon" href="data:,">
   <style>body,input{font:18px Arial}input{display:block;margin:10px;padding:4px}</style>
   <form><label for="r">Route</label><input id="r" value="Berlin">
   <label for="q">Quantity</label><input id="q" type="number" value="${path === '/stale' ? '5' : '4'}" ${path === '/limit' ? 'max="5"' : ''} ${path === '/hidden' ? 'hidden' : ''}>
   ${path === '/duplicate' ? '<label for="x">Quantity</label><input id="x" value="2">' : ''}
   <button>Submit order</button></form>
   <script>
    window.events=[];
    const form=document.forms[0];
    form.onsubmit=e=>{events.push('submit');e.preventDefault()};
    form.oninput=e=>events.push(e.target.id+':'+e.target.value);
    form.onkeydown=()=>events.push('key');
    if(location.pathname==='/startup')fetch('/validation');
    if(location.pathname==='/hydrate')setTimeout(()=>document.getElementById('q').value='5',140);
    if(location.pathname==='/late')form.onchange=()=>setTimeout(()=>document.getElementById('q').value='7',25);
    if(location.pathname==='/quiet')form.onchange=()=>setTimeout(()=>document.getElementById('q').value='7',180);
    if(location.pathname==='/quietLast')document.getElementById('q').onchange=()=>setTimeout(()=>document.getElementById('q').value='5',180);
    if(location.pathname==='/quietError')form.onchange=()=>setTimeout(()=>fetch('/validation'),180);
    if(location.pathname==='/quietAck')form.onchange=()=>fetch('/ack').then(()=>{
      setTimeout(()=>document.getElementById('q').value='5',220)
    });
    if(location.pathname==='/quietSlow')document.getElementById('r').oninput=()=>fetch('/slowAck').then(()=>{
      setTimeout(()=>events.push('validated'),175)
    });
    if(location.pathname==='/quietFrame')document.getElementById('q').onblur=()=>{
      const end=performance.now()+240;
      requestAnimationFrame(function tick(){
        if(performance.now()<end)requestAnimationFrame(tick);
        else document.getElementById('q').value='6';
      });
    };
    if(location.pathname==='/quietFeedback')document.getElementById('q').oninput=e=>{
      Promise.resolve().then(()=>setTimeout(()=>e.target.setCustomValidity('Review'),330));
    };
    if(location.pathname==='/cancelTimer'){
      const schedule=window.setTimeout, frame=window.requestAnimationFrame;
      document.getElementById('q').oninput=()=>{
        if(schedule!==window.setTimeout||frame!==window.requestAnimationFrame)events.push('replaced');
        const timer=schedule(()=>events.push('cancelled'),200);
        clearTimeout(timer);
        schedule(()=>events.push('completed'),320);
      };
    }
    if(location.pathname==='/hideLabel')form.onbeforeinput=()=>document.querySelector('label[for=q]').hidden=true;
    if(location.pathname==='/busyFocus')form.addEventListener('focusin',()=>form.ariaBusy='true');
    if(location.pathname==='/busyLast')document.getElementById('q').onchange=()=>{
      form.ariaBusy='true';
      setTimeout(()=>{document.getElementById('q').value='5';form.ariaBusy='false'},210);
    };
    if(location.pathname.startsWith('/busy-')){
      const other=document.body.appendChild(document.createElement('aside'));
      const q=document.getElementById('q');
      q.onfocus=()=>{if(form.ariaBusy==='true')events.push('premature')};
      document.getElementById('r').onchange=()=>{
        other.ariaBusy='true';
        form.ariaBusy='true';
        if(location.pathname==='/busy-stuck')return;
        setTimeout(()=>{
          if(location.pathname==='/busy-reset')q.value='5';
          form.ariaBusy='false';
        },210);
      }
    }
   </script>`);
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port;
  const open = base + '/allocation';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const events = () => page.evaluate<string[]>('window.events');
  await t.test('reject invalid inputs and pre-cancelled work before navigation', async () => {
    for (const bad of [
      undefined,
      '',
      '/relative',
      'file:///tmp',
      open + '?draft=1',
      open + '#draft',
      open.replace('://', '://writer@'),
    ]) {
      await assert.rejects(page.fillFields(fields, { open: bad }), TypeError);
    }
    await assert.rejects(page.fillFields([fields[0]], { open }), TypeError);
    for (const settleMs of [undefined, 0, 59, 120.5, 2001, Infinity, NaN]) {
      await assert.rejects(page.fillFields(fields, { open, settleMs }), TypeError);
    }
    await assert.rejects(page.fillFields(fields, { open, signal: AbortSignal.abort() }), { code: 'ABORTED' });
    assert.deepEqual(hits, []);
  });
  await t.test(
    'copy arguments and lock out competing groups and clicks, including during navigation',
    async () => {
      const edits = structuredClone(fields);
      const options = { open, signal: new AbortController().signal };
      const pending = page.fillFields(edits, options);
      edits[1].to = '9';
      options.open = base + '/stale';
      options.signal = AbortSignal.abort();
      await assert.rejects(page.fillFields(fields, { open }), { code: 'FIELDS_BUSY' });
      await assert.rejects(page.click('Submit order'), { code: 'FIELDS_BUSY' });
      const result = await pending;
      assert.equal(result.verified, 2);
      assert.deepEqual(result.invalid, []);
      assert.equal(result.world.url, open);
      assert.deepEqual(await events(), ['r:Brest', 'q:8']);
      assert.equal(hits.filter((x) => x === '/allocation').length, 1);
    },
  );
  await t.test(
    'do not type into redirects, errors, changed values, hidden or ambiguous controls',
    async () => {
      for (const name of [
        'redirect',
        'denied',
        'unavailable',
        'startup',
        'stale',
        'hydrate',
        'duplicate',
        'hidden',
        'hideLabel',
        'busyFocus',
      ]) {
        await assert.rejects(
          page.fillFields(fields, { open: base + '/' + name }),
          { code: 'FIELD_CHANGED' },
          name,
        );
        assert.deepEqual(await events(), [], name);
      }
      await assert.rejects(page.fillFields(fields, { open: base + '/late' }), { code: 'FIELD_CHANGED' });
      assert.deepEqual(await events(), ['r:Brest']);
    },
  );
  await t.test('honor busy form signals through the final receipt and ignore unrelated panels', async () => {
    const fill = (name: string) => page.fillFields(fields, { open: base + '/' + name });
    const ready = await fill('busy-ready');
    assert.equal(ready.verified, 2);
    assert.deepEqual(await events(), ['r:Brest', 'q:8']);
    for (const name of ['busy-reset', 'busy-stuck', 'busyLast']) {
      await assert.rejects(fill(name), { code: 'FIELD_CHANGED' }, name);
      assert.deepEqual(await events(), name === 'busyLast' ? ['r:Brest', 'q:8'] : ['r:Brest']);
    }
  });
  await t.test('wait for silent timer and frame updates without touching application callbacks', async () => {
    const fill = (name: string) => page.fillFields(fields, { open: base + '/' + name });
    for (const [name, expected] of Object.entries({ quiet: '7', quietAck: '5', quietLast: '5', quietFrame: '6' })) {
      await assert.rejects(fill(name), { code: 'FIELD_CHANGED' }, name);
      assert.deepEqual(await events(), name === 'quiet' || name === 'quietAck' ? ['r:Brest'] : ['r:Brest', 'q:8']);
      assert.equal(await page.evaluate<string>('document.getElementById("q").value'), expected);
    }
    assert.equal((await fill('quietSlow')).verified, 2);
    assert.deepEqual(await events(), ['r:Brest', 'validated', 'q:8']);
    assert.deepEqual((await fill('quietFeedback')).invalid, [1]);
    assert.equal((await fill('cancelTimer')).verified, 2);
    assert.deepEqual(await events(), ['r:Brest', 'q:8', 'completed']);
  });
  await t.test('respect a known validation delay for every edit, including the last', async () => {
    for (const name of ['quiet', 'quietLast', 'quietError']) {
      const options = { open: base + '/' + name, settleMs: 260 };
      const promise = page.fillFields(fields, options);
      options.settleMs = 60;
      await assert.rejects(promise, { code: 'FIELD_CHANGED' }, name);
      assert.deepEqual(await events(), name === 'quietLast' ? ['r:Brest', 'q:8'] : ['r:Brest']);
    }
    await page.goto(open);
    const result = await page.fillFields(fields, { settleMs: 600 });
    assert.equal(result.verified, 2);
    assert.deepEqual(await events(), ['r:Brest', 'q:8']);
  });
  await t.test('a cancel during the host navigation check prevents the request', async () => {
    const controller = new AbortController();
    const guarded = await browser.newPage({
      onBeforeAction: ({ action }) => {
        if (action === 'goto') controller.abort();
        return 'allow';
      },
    });
    const count = hits.length;
    try {
      await assert.rejects(guarded.fillFields(fields, { open, signal: controller.signal }), { code: 'ABORTED' });
      assert.equal(hits.length, count);
    } finally {
      await guarded.close();
    }
  });
  await t.test('run type policies on destination and check cancellation after open', async () => {
    const seen: string[][] = [];
    const abort = new AbortController();
    const guarded = await browser.newPage({
      onBeforeAction: ({ action, url, target }) => {
        if (action === 'type') seen.push([url, target!]);
        return target === 'Quantity' ? 'deny' : 'allow';
      },
      onAfterAction: ({ action, url }) => {
        if (action === 'goto' && url.endsWith('/cancel')) abort.abort();
      },
    });
    try {
      await assert.rejects(guarded.fillFields(fields, { open }), { code: 'ACTION_POLICY_BLOCKED' });
      assert.deepEqual(seen, [
        [open, 'Route'],
        [open, 'Quantity'],
      ]);
      assert.deepEqual(await guarded.evaluate('window.events'), []);
      await assert.rejects(guarded.fillFields(fields, { open: base + '/cancel', signal: abort.signal }), {
        code: 'ABORTED',
      });
      assert.deepEqual(await guarded.evaluate('window.events'), []);
      assert.equal(seen.length, 2);
    } finally {
      await guarded.close();
    }
  });
  await t.test('re-read after host callbacks even when only a CSS rule changes', async () => {
    const guarded = await browser.newPage({
      onBeforeAction: async ({ target }) => {
        if (target === 'Quantity')
          await guarded.evaluate("document.styleSheets[0].insertRule('#q{color:transparent}')");
        return 'allow' as const;
      },
    });
    try {
      await assert.rejects(guarded.fillFields(fields, { open }), { code: 'FIELD_CHANGED' });
      assert.deepEqual(await guarded.evaluate('window.events'), []);
    } finally {
      await guarded.close();
    }
  });
  await t.test(
    'MCP rejects mixed arguments before navigation and never returns the page or values',
    async () => {
      const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
      const { createCycladeMcpController } = await import(mod);
      const mcp = createCycladeMcpController({ allowLocalhost: true });
      try {
        const count = hits.length;
        for (const args of [
          { open, target: 'Route', text: 'Brest' },
          { open, fields, submit: false },
          { open, fields, until: 'OK' },
          { open, fields, target: 'Route' },
          { open: undefined, fields },
          { open, fields, settle_ms: '300' },
          { open, fields, settle_ms: 2001 },
          { target: 'Route', text: 'Brest', settle_ms: 200 },
        ]) {
          const res = await mcp.callTool('type', args);
          assert.equal(res.isError, true);
        }
        assert.equal(hits.length, count);
        const delayed = await mcp.callTool('type', { open: base + '/quietLast', fields, settle_ms: 280 });
        assert.equal(delayed.isError, true);
        assert.equal(delayed._meta.cyclade.field_interruption, 'perception');
        for (const name of ['allocation', 'redirect', 'stale', 'limit', 'late', 'quietLast', 'unavailable', 'startup']) {
          const res = await mcp.callTool('type', { fields, open: base + '/' + name });
          assert.doesNotMatch(JSON.stringify(res), /Route|Berlin|Brest|Quantity|Allocation|127\.0\.0\.1/);
          assert.equal(res.isError, name !== 'allocation', name);
          if (name === 'allocation' || name === 'limit') {
            assert.equal(res._meta.cyclade.verified_fields, 2);
            assert.deepEqual(res._meta.cyclade.invalid_fields, name === 'limit' ? [1] : []);
          } else assert.match(res.content[0].text, /FIELDS_UNVERIFIED/);
        }
      } finally {
        await mcp.close();
      }
    },
  );
});
