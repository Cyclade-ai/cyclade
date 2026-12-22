import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { CycladeBrowser, buildSemanticAnchorFromNode, CYCLADE1_ROLE40_NAMES, perceiveCycladeWorld, projectWorldTo1D } from '@cyclade/engine';

const fixture = `<!doctype html><meta charset="utf-8">
<style>html { scroll-behavior:smooth } body {font:18px Arial;margin:24px}
select,input,button{padding:5px;font:inherit}section{height:950px}</style>
<label>Theme <select><option>Auto</option><option>Light</option></select></label>
<input type="search" aria-label="Quick search" placeholder="Quick search">
<a href="#deep">Instance methods</a>
<button onclick="this.textContent='wrong'">Details</button>
<button onclick="this.textContent='second'">Details</button>
<label>Access code <input type="password" id="secret" oninput="echo.textContent='Receipt '+this.value"></label>
<p id="echo"></p>
${Array.from({ length: 10 }, (_, i) => '<section>Étape ' + i + '</section>').join('')}
<h2 id="deep">Méthodes du tableau</h2><section>Array.prototype.toSorted()</section>`;

test('field regressions from public documentation sites and agent calls', { timeout: 60_000 }, async t => {
  const server = createServer((req, res) => {
    if (req.url === '/descriptions') {
      res.end(`<!doctype html><meta charset="utf-8"><main></main>
        <script>document.querySelector('main').attachShadow({ mode: 'open' }).innerHTML =
          '<style>dd,p,dt{font:18px Arial;padding:12px}</style>' +
          '<dl><dt>Action details</dt><dd>Close → Discard edits</dd><dd>Continue → Save my work</dd>' +
          '<dd role="checkbox" aria-checked="false" tabindex="0">Enable weekly updates</dd>' +
          '<dd onclick="window.clicked=true">Choose attachment</dd></dl>' +
          '<p>Next → Save edits</p><input type="file" aria-label="Attach document">'</script>`);
      return;
    }
    if (req.url === '/panes') {
      res.end(`<!doctype html><style>body{display:flex;gap:40px}div{width:360px;height:340px;overflow:auto}
        button{font:18px Arial;padding:12px}section{height:1500px}</style>
        <div><button>Left start</button><section></section><button>Left end</button></div>
        <div><button>Right start</button><section></section><button>Right end</button></div>`);
      return;
    }
    if (req.url === '/missing') { res.writeHead(404); res.end('<h1>Unavailable</h1>'); return; }
    res.end(fixture);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port;
  const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();

  await t.test('descriptive text needs evidence of interactivity even with a predicted action role', async t => {
    const { world } = await page.goto(url + '/descriptions');
    const prediction = world.perception;
    const roles = prediction.role40Probs.slice();
    for (const n of world.nodes) {
      if (!['DT', 'DD', 'P'].includes(n.atom.tag) || n.atom.roleAttr) continue;
      const pos = n.idx * 40;
      roles.fill(0, pos, pos + 40);
      const role = n.atom.tag === 'P' ? 'SELECT_DROPDOWN'
        : n.atom.texte.startsWith('Continue') ? 'INLINE_LINK' : 'FILE_UPLOAD';
      roles[pos + CYCLADE1_ROLE40_NAMES.indexOf(role)] = 1;
    }
    t.mock.method(browser.engine, 'infer', async () => ({ ...prediction, role40Probs: roles }));
    const replay = await perceiveCycladeWorld(browser.engine, world.retina);
    const text = projectWorldTo1D(replay).text;
    for (const words of ['Close → Discard edits', 'Next → Save edits', 'Continue → Save my work']) {
      const row = replay.nodes.find(n => n.atom.texte === words);
      assert.ok(row);
      assert.equal(row.roleConf, 1);
      assert.equal(row.interactive, false, text);
      assert.ok(text.includes(words), text);
      assert.ok(!text.includes('[@' + row.idx + ' '), text);
    }
    for (const words of ['Enable weekly updates', 'Choose attachment']) {
      const target = replay.nodes.find(n => n.atom.texte === words);
      assert.ok(target?.interactive, words);
      assert.ok(text.includes('[@' + target.idx + ' '), text);
    }
    const file = replay.nodes.find(n => n.atom.inputType === 'file');
    assert.ok(file?.interactive);
    assert.ok(text.includes('[@' + file.idx + ' file '), text);
  });

  await t.test('a wrapped label belongs to its own control in both the view and replay', async () => {
    const { world, view1d } = await page.goto(url);
    const field = world.nodes.find(n => n.atom.inputType === 'search');
    assert.ok(field);
    assert.equal(world.labelOf(field.idx), 'Quick search');
    assert.match(view1d.text, /search "Quick search"/);
    assert.equal(buildSemanticAnchorFromNode(world, field.idx).label, 'Quick search');
    assert.equal(page.resolveNode('Theme', world, { fieldsOnly: true })?.atom.tag, 'SELECT');
  });

  await t.test('smooth anchor navigation returns the destination on the first observation', async () => {
    await page.goto(url);
    const clicked = await page.click('Instance methods');
    assert.match(clicked.view1d.text, /^#+ Méthodes du tableau/m);
    assert.ok(clicked.world.scroll.y > 9000);
    const after = await page.wait(180);
    assert.equal(after.world.scroll.y, clicked.world.scroll.y);
  });

  await t.test('find handles canonically equivalent Unicode on a long page', async () => {
    await page.goto(url);
    const found = await page.find('Me\u0301thodes du tableau');
    assert.equal(found.ok, true);
    assert.match(found.view1d.text, /Méthodes du tableau/);
  });

  await t.test('find previews respect sensitive value masking', async () => {
    await page.goto(url);
    const typed = await page.type('Access code', 'TestMarker8123', { sensitive: true });
    assert.ok(typed.ok);
    const found = await page.find('Receipt');
    assert.ok(found.ok);
    assert.doesNotMatch(JSON.stringify(found.matches), /TestMarker/);
    assert.doesNotMatch(found.view1d.text, /TestMarker/);
  });

  await t.test('a targeted pane at its limit never scrolls an unrelated pane', async () => {
    await page.goto(url + '/panes');
    const end = await page.scroll('bottom', { target: 'Left start' });
    assert.equal(end.scrollScope, 'pane');
    assert.equal(end.moved, true);
    assert.match(end.view1d.text, /Left end/);
    assert.match(end.view1d.text, /Right start/);
    const again = await page.scroll('down', { target: 'Left end' });
    assert.equal(again.moved, false);
    assert.equal(again.scrollScope, 'pane');
    assert.match(again.view1d.text, /Right start/);
    assert.doesNotMatch(again.view1d.text, /Right end/);
  });

  await t.test('HTTP failures are visible even if the client ignores MCP metadata', async () => {
    const missing = await page.goto(url + '/missing');
    assert.match(missing.view1d.text, /^# HTTP 404/m);
  });

  await t.test('MCP returns disambiguation handles and bounds repeated find calls', async () => {
    const modulePath = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(modulePath);
    const mcp = createCycladeMcpController({ allowLocalhost: true });
    try {
      await mcp.callTool('goto', { url });
      const amb = await mcp.callTool('click', { target: 'Details' });
      assert.equal(amb.isError, true);
      const handles = amb.content[0].text.match(/@\d+/g);
      assert.equal(handles?.length, 2);
      const done = await mcp.callTool('click', { target: handles[1] });
      assert.match(done.content[0].text, /"second"/);
      assert.doesNotMatch(done.content[0].text, /"wrong"/);
      const first = await mcp.callTool('find', { query: 'Instance methods' });
      assert.match(first.content[0].text, /showing #1/);
      const end = await mcp.callTool('find', { query: 'Instance methods' });
      assert.match(end.content[0].text, /No more matches/);
      assert.doesNotMatch(end.content[0].text, /showing #1/);
      const invalid = await mcp.callTool('find', { query: 'Instance methods', occurrence: 5 });
      assert.equal(invalid.isError, true);
      assert.match(invalid.content[0].text, /Only 1/);
      await mcp.callTool('goto', { url: url + '/panes' });
      await mcp.callTool('scroll', { target: 'Left start', direction: 'bottom' });
      const stopped = await mcp.callTool('scroll', { target: 'Left end', direction: 'down' });
      assert.match(stopped.content[0].text, /pane did not move/);
    } finally { await mcp.close(); }
  });
});
