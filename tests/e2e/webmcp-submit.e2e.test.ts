import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CausalTraceBuffer, CycladeBrowser, compileTraceToWebMcp, executeWebMcpTool } from '@cyclade/engine';

test('WebMCP submits the exact filled search control or stops before Enter', { timeout: 30_000 }, async (t) => {
  const requests: string[] = [];
  let mode = 'normal';
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/favicon.ico') return res.writeHead(204).end();
    if (url.pathname !== '/') requests.push(url.pathname + url.search);
    const search = (name: string) =>
      `<form action="/${name}"><input type="search" name="q" aria-label="Quick search"></form>`;
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html>
      <style>body{font:18px Arial;margin:80px}input{font:18px Arial;padding:12px}footer{margin-top:2100px}</style>
      <main><h1>Documentation</h1>${search('main')}<p>Search across all pages</p></main>
      <footer>${search('footer')}</footer>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const trace = new CausalTraceBuffer();
  const page = await browser.newPage({ trace });
  const obs = await page.goto(url);
  const handle = obs.view1d.text.match(/\[(@\d+) search "Quick search"/)?.[1];
  assert.ok(handle, obs.view1d.text);
  await page.type(handle, 'alpha', { submit: true });
  assert.deepEqual(requests, ['/main?q=alpha']);
  const { doc } = compileTraceToWebMcp(trace.list(), {
    name: 'read',
    siteId: 'docs.local',
    description: 'Search docs',
    sampleInputs: { value: 'alpha' },
  });
  const replay = async (value: string) => {
    await page.goto(url);
    requests.length = 0;
    return executeWebMcpTool(JSON.parse(JSON.stringify(doc)), 'read', { value }, { page });
  };
  const ok = await replay('beta');
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(requests, ['/main?q=beta']);
  // Change the real DOM precisely between steps, after the fill's success
  // has been observed. No sleeps, synthetic focus state, or timing race.
  const type = page.type.bind(page);
  page.type = async (...args) => {
    const result = await type(...args);
    assert.ok(result.ok);
    const js =
      mode === 'reset'
        ? 'el.value=""'
        : mode === 'remount'
          ? 'el.replaceWith(el.cloneNode())'
          : 'el.blur();el.onfocus=()=>document.querySelector("footer input").focus()';
    await page.cdp.send('Runtime.evaluate', {
      expression: '{const el=document.querySelector("main input");' + js + '}',
    });
    return result;
  };
  for (mode of ['reset', 'remount', 'focus']) {
    await t.test('refuses ' + mode, async () => {
      const stopped = await replay('gamma');
      assert.equal(stopped.ok, false, JSON.stringify(stopped.steps));
      assert.match(stopped.error ?? '', /Key not sent/);
      assert.deepEqual(requests, []);
    });
  }
});
