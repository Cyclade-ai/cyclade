import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

const glyph =
  '<svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="9" r="6"/><path d="M14 14L21 21"/></svg>';

test('a visual guess has no authority over a visible label', { timeout: 45000 }, async (t) => {
  const app = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Toolbar</title>
      <style>button{width:90px;height:44px;background:white;color:black;margin:12px;font:18px Arial}</style>
      <button style="width:44px" name="unseen" type="button">${glyph}</button>
      ${req.url === '/double' ? `<button type="button" style="width:44px">${glyph}</button>` : ''}
      ${req.url === '/named' ? '<button type="button">Search</button>' : ''}
      <script>window.pressed=[];document.onclick=e=>pressed.push([...document.querySelectorAll('button')].indexOf(e.target.closest('button')))</script>`);
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert.ok(addr && typeof addr !== 'string');
  const url = 'http://127.0.0.1:' + addr.port + '/';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const engine = browser.engine;
  const infer = engine.infer.bind(engine);
  const runs: Float32Array[] = [];
  let alternate = 'bookmark';
  let second = false;
  engine.infer = async (...args) => {
    second = args.length === 1;
    if (args[0].cropPixels) runs.push(args[0].cropPixels.slice());
    return infer(...args);
  };
  // Control only the classification of the two model passes. The DOM, crops,
  // view, name resolution, input dispatch and all other model heads are live.
  engine.classifyIcon256 = () => ({ concept: second ? alternate : 'search', score: 0.81 });
  await t.test('disagreement, no silent fallback to a hidden DOM name, no blind click', async () => {
    const { world, view1d } = await page.goto(url);
    const n = world.nodes.find((n) => n.atom.tag === 'BUTTON')!;
    assert.equal(n.iconConcept, 'search');
    assert.equal(n.iconConsistent, false);
    assert.equal(world.labelOf(n.idx), '');
    assert.match(view1d.text, /icon:\?/);
    assert.doesNotMatch(view1d.text, /search|unseen|bookmark/i);
    assert.equal(runs.length, 2);
    assert.notDeepEqual(runs[0], runs[1]);
    assert.deepEqual(world.retina.cropBatch?.cropPixels, runs[0]);
    for (const q of ['search', 'unseen', 'bookmark']) {
      assert.equal(page.resolveNode(q, world), null);
      await assert.rejects(page.click(q, { strict: true }), { code: 'TARGET_NOT_FOUND' });
    }
    assert.deepEqual(await page.evaluate('pressed'), []);
    assert.equal(page.resolveNode('@' + n.idx, world)?.idx, n.idx);
  });
  await t.test('agreement is an explicit hypothesis, stable on an unchanged read', async () => {
    alternate = 'search';
    const { world, view1d } = await page.goto(url + 'agreement');
    assert.match(view1d.text, /icon:~search/);
    const node = page.resolveNode('search', world, { strict: true })!;
    assert.equal(node.iconConsistent, true);
    assert.equal(world.labelOf(node.idx), '');
    assert.equal(page.resolveNode('sea', world), null);
    assert.equal(page.resolveNode('search', world, { nth: 1 }), null);
    const count = runs.length;
    delete node.iconConsistent;
    const fresh = await page.observe();
    assert.equal(fresh.world.perception.reused, true);
    assert.equal(runs.length, count + 1);
    assert.match(fresh.view1d.text, /icon:~search/);
    await page.click('search', { strict: true });
    assert.deepEqual(await page.evaluate('pressed'), [0]);
  });
  await t.test('duplicates cannot become a single match and visible words always win', async () => {
    const two = await page.goto(url + 'double');
    assert.equal(page.resolveNode('search', two.world, { strict: true }), null);
    assert.deepEqual(await page.evaluate('pressed'), []);
    const named = await page.goto(url + 'named');
    assert.equal(page.resolveNode('Search', named.world, { strict: true })?.atom.texte, 'Search');
    await page.click('Search', { strict: true });
    assert.deepEqual(await page.evaluate('pressed'), [1]);
  });
  await t.test('no pixels means no visual name', async () => {
    const bare = await browser.newPage({ captureCrops: false });
    try {
      const { world, view1d } = await bare.goto(url);
      assert.equal(bare.resolveNode('search', world), null);
      assert.match(view1d.text, /icon:\?/);
    } finally {
      await bare.close();
    }
  });
});
