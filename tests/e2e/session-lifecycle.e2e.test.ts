import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CausalTraceBuffer, CycladeBrowser } from '@cyclade/engine';

test('host shutdown resolves close even when Chromium was reaped by the signal handler', async () => {
  // Isolate the global signal hooks. An unresolved top-level await exits Node with code 13.
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
    import { CycladeBrowser } from '@cyclade/engine';
    const browser = await CycladeBrowser.launch();
    const page = await browser.newPage();
    await page.close();
    let notified = false;
    process.on('SIGTERM', () => { notified = true; });
    process.emit('SIGTERM', 'SIGTERM');
    if (!notified) throw Error('Host signal handler did not run');
    await browser.close();
    await browser.close();
    console.log('closed');
  `], { timeout: 20_000 });
  assert.equal(stdout.trim(), 'closed');
});

test('authenticated session lifecycle', { timeout: 60_000 }, async t => {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (req.url === '/verification') {
      res.end('<label>Challenge <input autocomplete="one-time-code" value="823076"></label><label>Code de vérification <input></label><p>Order details</p>');
    } else if (req.url === '/options') {
      res.end('<label><input type="checkbox">North</label><br><label><input type="checkbox">South</label>');
    } else if (req.url === '/app') {
      res.end('<body><script>setTimeout(()=>document.body.innerHTML="<h1>Analytics workspace</h1><button>Report</button>",1250)</script>');
    } else {
      res.end('<form method="post" action="/app"><label>Password<input type="password"></label><button>Log in</button></form><button onclick="this.textContent=\'Executed\'">Run task</button>');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());

  await t.test('first click on a tab loaded before CDP attachment preserves unsaved input', async t => {
    const original = await browser.newPage({ url });
    t.after(() => original.close());
    await original.cdp.send('Runtime.evaluate', {
      expression: 'document.querySelector("input").value = "unsaved"',
    });
    const remote = await CycladeBrowser.connectPage('http://127.0.0.1:' + browser.cdpPort, {
      engine: browser.engine, allowLocalhost: true,
    });
    t.after(() => remote.browser.close());
    await remote.page.observe();
    assert.equal(remote.page.cdp.getMainFrameId(), original.cdp.getMainFrameId());
    const result = await remote.page.click('Run task', { strict: true });
    assert.match(result.view1d.text, /Executed/);
    const check = await original.cdp.send('Runtime.evaluate', {
      expression: 'document.querySelector("input").value === "unsaved"', returnByValue: true,
    }) as { result: { value: boolean } };
    assert.equal(check.result.value, true);
  });

  await t.test('snapshot includes path-scoped cookies after all tabs close, without another account', async t => {
    const [a,b] = await Promise.all([browser.newContext(), browser.newContext()]);
    t.after(() => Promise.all([a.close(),b.close()]).then(() => {}));
    for (const [ctx, value] of [[a, 'one'], [b, 'two']] as const) {
      const p = await ctx.newPage({ url });
      await p.setCookies([{name:'sid', value, url, path:'/admin', httpOnly:true}]);
      await p.close();
    }
    const state = await a.storageState();
    assert.deepEqual(state.cookies.map(c => c.value), ['one']);
    const restored = await browser.newContext({storageState:state});
    t.after(() => restored.close());
    assert.deepEqual((await restored.cookies()).map(c => c.value), ['one']);
    const pages = await Promise.all([restored.newPage({url:url+'/admin'}), restored.newPage({url:url+'/admin'})]);
    for (const p of pages) assert.deepEqual((await p.getCookies()).map(c => c.value), ['one']);
    assert.deepEqual((await b.cookies()).map(c => c.value), ['two']);
  });

  await t.test('two pages in one context can alternate screenshots and gestures without losing input', async t => {
    const ctx = await browser.newContext();
    t.after(() => ctx.close());
    const first = await ctx.newPage();
    await first.setViewport(390, 844, true);
    await first.setCookies([{name:'sid', value:'shared', url, path:'/options'}]);
    const second = await ctx.newPage({url:url+'/options'});
    await first.goto(url+'/options');
    assert.deepEqual((await second.getCookies()).map(c => c.value), ['shared']);
    for (const [page, label] of [[first, 'South'], [second, 'North'], [first, 'North']] as const) {
      const result = await page.toggle(label, true);
      assert.equal(result.ok, true, result.method);
      assert.equal(result.checked, true);
      assert.deepEqual([...(await page.screenshot()).subarray(0, 4)], [137, 80, 78, 71]);
    }
    const values = 'Array.from(document.querySelectorAll("input"), el => el.checked)';
    assert.deepEqual(await first.evaluate(values), [true, true]);
    assert.deepEqual(await second.evaluate(values), [true, false]);
  });

  await t.test('one-time codes are masked in agent output, search, policy callbacks and traces', async () => {
    const trace = new CausalTraceBuffer(10);
    const policy: unknown[] = [];
    const ctx = await browser.newContext({trace, onBeforeAction: r => { policy.push(r); return true; }});
    try {
      const p = await ctx.newPage({url:url+'/verification'});
      assert.doesNotMatch(p.view1d!.text,/823076/);
      const typed = await p.type('Challenge','684981');
      const more = await p.type('Code de vérification','332768');
      const found = await p.find('Challenge');
      assert.doesNotMatch(JSON.stringify([typed.value, typed.view1d, more.value, more.view1d,
        trace.list(), policy, found.matches]),/823076|684981|332768/);
      assert.ok(trace.list().length >= 3);
      await p.close();
      assert.equal(p.world,null);
      assert.equal(p.view1d,null);
    } finally { await ctx.close(); }
  });

  await t.test('a blank first tab cannot hide another tab’s origin', async t => {
    const ctx = await browser.newContext();
    t.after(() => ctx.close());
    await ctx.newPage();
    const p = await ctx.newPage({url});
    await p.cdp.send('Runtime.evaluate', {expression:'localStorage.setItem("workspace","billing")'});
    const state = await ctx.storageState();
    assert.equal(state.origins.find(o => o.origin === url)?.localStorage[0]?.value, 'billing');
  });

  await t.test('invalid cookie restoration fails before navigating and releases the page', async () => {
    const before = browser.pages().length;
    const storageState = {cookies:[{name:'bad', value:'test'}],origins:[]};
    await assert.rejects(browser.newPage({ url, storageState }));
    assert.equal(browser.pages().length, before);
  });

  await t.test('an empty shell after password submission hydrates in the first response', async t => {
    const p = await browser.newPage({url,confirmCommit:true});
    t.after(() => p.close());
    const result = await p.type('Password', 'FakePassword123', {submit:true});
    assert.match(result.view1d.text, /Analytics workspace/);
    assert.doesNotMatch(result.view1d.text, /FakePassword123/);
  });

  await t.test('stdio cancellation skips a pending action and preserves the next request', async t => {
    const proc = spawn(process.execPath, ['packages/mcp-server/cyclade-mcp.mjs', '--allow-localhost'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const exited = once(proc, 'exit');
    t.after(async () => {
      proc.stdin.end();
      const timer = setTimeout(() => proc.kill('SIGTERM'), 4000);
      await exited;
      clearTimeout(timer);
    });
    const lines = createInterface({ input: proc.stdout });
    const requests = [
      { id: 1, method: 'tools/call', params: { name: 'goto', arguments: { url } } },
      { id: 2, method: 'tools/call', params: { name: 'click', arguments: { target: 'Run task' } } },
      { method: 'notifications/cancelled', params: { requestId: 2 } },
      { id: 3, method: 'tools/call', params: { name: 'observe', arguments: {} } },
    ];
    proc.stdin.write(requests.map(r => JSON.stringify({ jsonrpc: '2.0', ...r }) + '\n').join(''));
    for await (const line of lines) {
      const rpc = JSON.parse(line);
      if (rpc.id === 3) {
        assert.match(rpc.result.content[0].text, /Run task/);
        assert.doesNotMatch(rpc.result.content[0].text, /Executed/);
        return;
      }
    }
    assert.fail('MCP closed before observe');
  });

  await t.test('cancelled queued MCP clicks never execute, even when the previous call succeeds', async t => {
    const modulePath = '../../packages/mcp-server/cyclade-mcp.mjs';
    const {createCycladeMcpController} = await import(modulePath);
    const mcp = createCycladeMcpController({allowLocalhost:true});
    t.after(() => mcp.close());
    const first = mcp.callTool('goto',{url});
    const ctrl = new AbortController();
    const second = mcp.callTool('click',{target:'Run task'},{signal:ctrl.signal});
    ctrl.abort();
    assert.equal((await first).isError, false);
    assert.equal((await second).isError, true);
    assert.doesNotMatch((await mcp.callTool('observe')).content[0].text, /Executed/);
    await mcp.close();
    assert.equal((await mcp.callTool('webmcp_inspect',{trace:true})).isError,true);
  });
});
