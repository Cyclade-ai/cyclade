import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CycladeBrowser, projectWorldTo1D } from '@cyclade/engine';

const ids = Array.from({ length: 24 }, (_, i) => 'TK-' + (4200 + i));
const html = `<!doctype html><meta charset="utf-8"><style>
  body{font:15px Arial;margin:12px}h1{font-size:20px}table{border-collapse:collapse}
  th,td{font:14px Arial;height:25px;padding:2px 6px;text-align:left}th{font-weight:bold}
  td{border-bottom:1px solid #bbb}button,input{font:14px Arial}label{display:block;height:30px}
</style>`;
const tickets = html + `<h1>Tickets clients</h1>
<table><thead><tr><th>Référence</th><th>Site</th><th>Demande</th><th>Suivi</th></tr></thead><tbody>
${ids.map((id,i) => `<tr><td>${id}</td><td>${i%2 ? 'Orléans' : 'Genève'}</td>
<td>Modification de contrat pour le service comptable</td><td><button onclick="document.title='${id}';document.querySelector('h1').textContent='Tickets clients — ${id}'">Inspecter</button></td></tr>`).join('')}
</tbody></table>`;
const form = html + '<h1>Coordonnées</h1>' + ids.slice(0,21).map((_,i) =>
  `<label>Adresse secondaire du service régional ${i+1} <input placeholder="Contact de secours"></label>`).join('') +
  `<label for="vat">Tax reference</label><input id="vat" placeholder="Tax reference">
   <button disabled id="preview">Preview invoice</button>
   <button onclick="vat.setAttribute('aria-invalid','true');preview.disabled=false">Validate</button>`;

function row(text: string, id: string, budget: number): string {
  assert.ok(text.length <= budget, text);
  const line = text.split('\n').find(l => l.includes(id));
  assert.ok(line && line.includes('Modification de contrat'), text);
  assert.match(text, /Référence.*Site.*Demande.*Suivi/);
  const handle = line.match(/\[(@\d+) (?:btn|link) "Inspecter"/)?.[1];
  assert.ok(handle, line);
  assert.equal(text.split('\n').filter(l => l.includes(handle + ' ')).length, 1);
  return handle;
}

test('relevance in a real browser, SDK, MCP and CLI', { timeout: 90_000 }, async t => {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url || '');
    res.setHeader('content-type','text/html;charset=utf-8');
    if (req.url === '/code') {
      res.end(html + `<h1>Examples</h1><div style="height:2600px"></div>
        <pre style="font:16px/24px monospace"><span>data</span> <span>=</span> <span>np</span><span>.</span><span>array</span><span>([</span><span>1</span><span>,</span> <span>2</span><span>,</span> <span>3</span><span>])</span>
<span>np</span><span>.</span><span style="opacity:0">secretMethod</span>
<span>other</span><span>.</span>
<span>line</span></pre><a href="/form">Form</a>`);
      return;
    }
    res.end(req.url === '/form' ? form : tickets);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();

  await t.test('find and read a highlighted identifier without joining hidden or separate lines', async () => {
    const initial = await page.goto(url + 'code');
    assert.doesNotMatch(initial.view1d.text, /np\.array|secretMethod/);
    const match = await page.find('np.array');
    assert.ok(match.ok, match.view1d.text);
    assert.match(match.view1d.text, /data = np\.array\(\[1, 2, 3\]\)/);
    assert.doesNotMatch(match.view1d.text, /secretMethod|other\.line/);
    assert.ok((await page.find('np.array')).ok);
    assert.equal((await page.find('np.secretMethod')).ok, false);
    assert.equal((await page.find('other.line')).ok, false);
    const filtered = projectWorldTo1D(match.world, {taintedValues:new Set(['np.array'])}).text;
    assert.doesNotMatch(filtered, /np\.array/);
  });

  for (const [width, height] of [[1280,920],[845,960],[650,1120]]) {
    await t.test(width + 'px • rows keep their headings, actions and fresh handles after every cut', async () => {
      await page.setViewport(width, height);
      const initial = await page.goto(url, { focus: 'Inspecter TK-4223', maxChars: 1200 });
      row(initial.view1d.text, 'TK-4223', 1200);
      assert.equal(initial.world.scroll.y, 0);
      const complete = projectWorldTo1D(initial.world, { maxChars: 28000 }).text;
      for (const maxChars of [1200,1800]) {
        for (const id of ids) {
          const { text } = projectWorldTo1D(initial.world, { focus: 'Inspecter ' + id, maxChars });
          row(text, id, maxChars);
          for (const l of text.split('\n').filter(l => l.includes('Inspecter'))) assert.ok(complete.includes(l));
        }
        for (const id of ['TK-4223','TK-4212']) {
          const fresh = await page.observe({ focus: 'Inspecter ' + id, maxChars });
          const handle = row(fresh.view1d.text, id, maxChars);
          const result = await page.click(handle);
          assert.equal(result.world.title, id);
          assert.doesNotMatch(result.view1d.text, /truncated/);
        }
      }
      await page.goto(url + 'form');
      const { world } = await page.click('Validate');
      assert.deepEqual(world.controlChanges?.map(c => c.kind), ['ERROR_APPEARED', 'STATE_UNLOCKED']);
      const compact = projectWorldTo1D(world, { maxChars: 1200 }).text;
      for (const c of world.controlChanges!) {
        assert.ok(compact.includes('@' + c.nodeIdx + ':' + c.kind), compact);
        assert.ok(compact.includes('[@' + c.nodeIdx + ' '), compact);
      }
    });
  }

  await t.test('MCP validates options before navigation and never sends the focus string to the site', async () => {
    const path = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController, TOOLS } = await import(path);
    for (const name of ['goto', 'observe']) {
      const props = TOOLS.find((tool: {name: string}) => tool.name === name).inputSchema.properties;
      assert.equal(props.focus.maxLength, 160);
      assert.equal(props.max_chars.maximum, 28000);
    }
    const client = createCycladeMcpController({ allowLocalhost: true });
    try {
      for (const opts of [{focus:42}, {focus:'  '}, {focus:'a'.repeat(161)}, {max_chars:1199}, {max_chars:NaN}]) {
        const err = await client.callTool('goto', { url: url + 'invalid', ...opts });
        assert.ok(err.isError);
      }
      assert.ok(!requests.includes('/invalid'));
      await client.callTool('set_viewport', { width:1280, height:920 });
      const opened = await client.callTool('goto', { url, focus:'Inspecter TK-4223', max_chars:1200 });
      row(opened.content[0].text, 'TK-4223', 1200);
      const read = await client.callTool('observe', { focus:'Inspecter TK-4221', max_chars:1200 });
      const handle = row(read.content[0].text, 'TK-4221', 1200);
      assert.equal(read._meta?.cyclade?.model_reused, true);
      const selected = await client.callTool('click', { target:handle });
      assert.match(selected.content[0].text, /# Tickets clients — TK-4221/);
      assert.ok(requests.every(path => !path.includes('TK-') && !path.includes('Inspecter')));
    } finally { await client.close(); }
  });

  await t.test('CLI applies the same budget and focus to the initial navigation', async () => {
    const run = promisify(execFile);
    const args = ['packages/mcp-server/cyclade-cli.mjs','observe',url,'--allow-localhost','--viewport','1280x920',
      '--focus','Inspecter TK-4223','--max-chars','1200','--json'];
    const r = await run(process.execPath, args, { timeout: 30_000 });
    row(JSON.parse(r.stdout).view1d.text,'TK-4223',1200);
  });
});
