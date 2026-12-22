import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CausalTraceBuffer, CycladeBrowser } from '@cyclade/engine';

const fixture = `<!doctype html><meta charset="utf-8"><style>
  body,textarea,input{font:18px Arial}textarea{width:580px;height:80px}
  pre,aside{font:16px/24px monospace;margin:0}aside{width:210px;float:left}
  pre{margin-left:240px}a{display:block}
</style>`;
const lines = [
  ['{'],
  ['"route"', ':', '"Est"', ','],
  ['"zone"', ':', '"Nord"', ','],
  ['"temp"', ':', '-7', ','],
  ['"stock"', ':', 'false', ','],
  ['"qty"', ':', '21'],
  ['}'],
];
const code = lines
  .map((tokens) => '<div>' + tokens.map((t) => '<span>' + t + '</span>').join('') + '</div>')
  .join('');
const pages: Record<string, string> = {
  code:
    '<aside>' +
    lines.map((_, i) => '<a href="#">Item ' + i + '</a>').join('') +
    '</aside><pre>' +
    code +
    '<div><span>one</span><span style="opacity:0">HIDDENWORD</span></div>' +
    '<div style="display:inline"><span>part</span></div><div style="display:inline"><span>next</span></div></pre>',
  search: '<h2>Départ</h2><p>Art nouveau</p><div style="height:1500px"></div><h2>Art</h2><p>Galleries</p>',
  lazy: `<a id="local" href="#local">Overview</a>
    <div style="height:240px;overflow:auto"><div style="height:2100px">Sidebar</div></div>
    <div style="height:1400px"></div><p>Read the article about Mont Blanc in the paper</p>`,
  list: `<style>li::first-letter{text-transform:uppercase}</style>
    <ul><li><span>c</span>opy the <b>f</b>iles to a <span>z</span>ipped folder<span hidden>PrivateMarker</span>.</li></ul>`,
  edit: `<form onsubmit="document.title='submitted';return false">
    <label for="notes">Notes</label><textarea id="notes">Initial</textarea>
    <label for="other">Other</label><input id="other"></form><p id="result">Empty</p>
    <script>
    window.tail=[];
    document.onkeyup=e=>{if(e.target.value)tail.push([e.target.id,e.key])};
    notes.onkeyup=()=>result.textContent=notes.value.length+' units';
    notes.oninput=()=>{if(notes.value.startsWith('Redirect'))other.focus()};
    </script>`,
  mask: `<style>.mask{-webkit-text-security:disc}</style>
    <label for="custom">Reference</label><input id="custom" class="mask" value="BlindMarker953">
    <div><span class="mask">ShadowMarker752</span></div>
    <span id="echo"></span><script>custom.oninput=()=>echo.textContent=custom.value</script>`,
};

test('editor and reading regressions from public interactive demos', { timeout: 60000 }, async (t) => {
  const app = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(fixture + (pages[req.url!.slice(1)] || ''));
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const trace = new CausalTraceBuffer();
  const page = await browser.newPage({ trace });
  await t.test('a newly loaded hit stays ahead of a later partial match from the previous view', async () => {
    await page.goto(url + 'lazy');
    await page.evaluate('document.getElementById("local").textContent="Mont Blanc"');
    const r = await page.find('Mont Blanc');
    assert.equal(r.totalMatches, 2);
    assert.equal(r.matches[0].text, 'Mont Blanc');
    assert.match(r.view1d.text, /\[@\d+ "Mont Blanc"/);
  });
  await t.test('inline emphasis in a list retains the words around it', async () => {
    const r = await page.goto(url + 'list');
    assert.match(r.view1d.text, /copy the files to a zipped folder/i);
    assert.doesNotMatch(r.view1d.text, /PrivateMarker/);
  });
  await t.test('a code panel with a parallel menu retains the JSON pairs, order and scope', async () => {
    for (const width of [1280, 840, 560]) {
      await page.setViewport(width, 800);
      const {
        view1d: { text },
      } = await page.goto(url + 'code');
      const payload = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
      assert.deepEqual(JSON.parse(payload), { route: 'Est', zone: 'Nord', temp: -7, stock: false, qty: 21 });
      assert.doesNotMatch(text, /HIDDENWORD|partnext/);
      assert.equal((await page.find('"zone":"Nord"')).ok, true);
      assert.equal((await page.find('partnext')).ok, false);
    }
  });
  await t.test('exact heading precedes substrings and all occurrences remain accessible', async () => {
    await page.goto(url + 'search');
    const exact = await page.find('art');
    assert.equal(exact.matches[0].text, 'Art');
    assert.equal(exact.totalMatches, 3);
    assert.match(exact.view1d.text, /Galleries/);
    const second = await page.find('art', 2);
    assert.equal(second.matches[1].text, 'Départ');
    assert.match(second.view1d.text, /Départ/);
    assert.equal((await page.find('art', 3)).matches[2].text, 'Art nouveau');
  });
  await t.test('long replacements wake a keyup preview without submitting or splitting Unicode', async () => {
    await page.setViewport(1280, 800);
    for (const text of ['x'.repeat(64), 'x'.repeat(65), 'Text\n' + 'é'.repeat(80) + ' 🛰️']) {
      await page.goto(url + 'edit');
      const r = await page.type('Notes', text, { until: text.length + ' units', untilTimeoutMs: 550 });
      assert.ok(r.ok, r.view1d.text);
      assert.notEqual(r.world.title, 'submitted');
      assert.equal(await page.evaluate('notes.value'), text);
      if (text.length > 64) assert.deepEqual(await page.evaluate('window.tail'), [['notes', 'Unidentified']]);
    }
    await page.goto(url + 'edit');
    await page.type('Notes', 'Redirect' + 'x'.repeat(70));
    assert.deepEqual(await page.evaluate('window.tail'), []);
    assert.equal(await page.evaluate('other.value'), '');
  });
  await t.test(
    'CSS masked content stays out of reads, search previews, echoes and action traces',
    async () => {
      trace.clear();
      const start = await page.goto(url + 'mask');
      assert.doesNotMatch(start.view1d.text, /BlindMarker|ShadowMarker/);
      for (const query of ['BlindMarker953', 'ShadowMarker752'])
        assert.equal((await page.find(query)).ok, false);
      const r = await page.type('Reference', 'BlindMarker273');
      assert.ok(r.ok);
      assert.doesNotMatch(r.view1d.text, /BlindMarker/);
      assert.doesNotMatch(JSON.stringify(trace.list()), /BlindMarker/);
    },
  );
});
