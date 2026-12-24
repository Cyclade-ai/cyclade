import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { CycladeBrowser } from '../../packages/engine/dist/index.js';

const PAGE = `<!doctype html><meta charset="utf-8"><title>Clients</title>
<ul id="list"><li><b>Alice Martin</b> <i>3 min ago</i> <button onclick="hit(this)">Open</button></li>
<li><b>Chloé Roy</b> <i>9 min ago</i> <button onclick="hit(this)">Open</button></li></ul><outer-box></outer-box>
<script>
const hit = b => fetch('/hit?' + encodeURIComponent(b.closest('li').querySelector('b').textContent));
customElements.define('inner-box', class extends HTMLElement { constructor() { super();
  this.attachShadow({ mode: 'open' }).innerHTML = '<em>Nested note</em>'; } });
customElements.define('outer-box', class extends HTMLElement { constructor() { super();
  this.attachShadow({ mode: 'open' }).innerHTML = '<ul><li><b>Shadow row</b><inner-box></inner-box> <button>Show</button></li><li>Other</li></ul>';
  this.shadowRoot.querySelector('button').onclick = () => fetch('/hit?shadow'); } });
</script></html>`;

test('a handle does not follow a button that now serves another row', async () => {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/hit')) hits.push(decodeURIComponent(req.url.split('?')[1]));
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(PAGE);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as { port: number }).port}/`);
    const open = async (label = 'Open') => {
      const { world } = await page.observe();
      return world.nodes.find((n) => n.atom.isNativeButton && world.labelOf(n.idx) === label)!.idx;
    };
    let target = await open();
    await page.evaluate("document.querySelector('li b').firstChild.nodeValue = 'Bruno Petit'");
    await assert.rejects(() => page.click(target), (e: Error & { code?: string }) =>
      e.code === 'STALE_HANDLE' && !/Alice|Bruno/.test(e.message));
    assert.deepEqual(hits, []);

    target = await open();
    await page.evaluate(`(() => { const li = document.querySelector('li');
      li.querySelector('i').textContent = '4 min ago'; li.append(' New'); })()`);
    await page.click(target);
    await page.click(await open('Show'));
    assert.deepEqual(hits, ['Bruno Petit', 'shadow']);
  } finally {
    await browser.close();
    server.close();
  }
});

const LIST = `<!doctype html><meta charset="utf-8"><title>Rows</title><style>.c{display:inline-block;width:200px}</style>
<div class="row"><div class="c"><b id="n">Alice Martin</b></div><div class="c"><i id="s">Pending</i></div>
<div class="c"><button>Edit</button> <button id="t">Archive</button></div></div>
<div class="row"><div class="c"><b>Chloé Roy</b></div><div class="c"><i>Paid</i></div><div class="c"><button>Edit</button></div></div>
<label for="v">Ville :</label><input id="v"><div style="height:3000px"></div>
<ul id="far"><li><b id="f">Alice Far</b> <button id="g">Open</button></li><li><b>Dora</b> <button>Open</button></li></ul>
<script>document.addEventListener('click', e => { if (e.target.id) fetch('/hit?' + e.target.id); });
if (location.hash === '#recycle') addEventListener('scroll', () => { document.getElementById('f').textContent = 'Bruno Far'; });</script></html>`;

test('a status may change, the name may not, also after the scroll and before a key', async () => {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/hit')) hits.push(req.url.split('?')[1]);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(LIST);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  const stale = (e: Error & { code?: string }) => e.code === 'STALE_HANDLE' && !/Alice|Bruno/.test(e.message);
  try {
    const page = await browser.newPage();
    const handle = async (id: string) => (await page.observe()).world.nodes.find((n) => n.atom.domId === id)!.idx;
    await page.goto(url);
    let target = await handle('t');
    await page.evaluate("document.getElementById('s').textContent = 'Paid'");
    await page.click(target);
    assert.deepEqual(hits, ['t']);

    // The nearest repeated box is the cell. The name is in the row around it.
    target = await handle('t');
    await page.evaluate("document.getElementById('n').textContent = 'Bruno Petit'");
    await assert.rejects(() => page.click(target), stale);
    assert.equal(await page.focusNode(target), false);

    target = await handle('v');
    await page.type(target, 'Paris');

    await page.goto(url + 'x#recycle');
    target = await handle('g');
    await assert.rejects(() => page.click(target), stale);
    assert.deepEqual(hits, ['t', 'v']);
  } finally {
    await browser.close();
    server.close();
  }
});
