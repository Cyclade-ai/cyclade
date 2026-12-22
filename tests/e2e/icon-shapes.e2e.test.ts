import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

test(
  'a visible shape corroborates a vote without rewriting the original prediction',
  { timeout: 45000 },
  async (t) => {
    const app = createServer((req, res) => {
      const nearWhite = req.url === '/faint';
      const cross =
        '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2"><path d="M0 10H20M10 0V20"/></svg>';
      const hint = req.url === '/named' || nearWhite ? ' aria-label="Previous" value="Save"' : '';
      const button = '<button name="unseen" type="button"' + hint + '>' + cross + '</button>';
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
      res.end(`<!doctype html><title>Actions</title>
      <style>button{margin:12px;width:40px;height:40px;padding:0;border:0;display:inline-grid;place-items:center;
      background:${nearWhite ? '#fff' : '#111'};color:${nearWhite ? '#f5f5f5' : 'white'}}</style>
      ${button}${req.url === '/twice' ? button : ''}
      <script>window.pressed=0;document.onclick=()=>pressed++</script>`);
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
    const alternates = new WeakSet<object>();
    const readings: string[] = [];
    engine.infer = async (...args) => {
      if (args.length > 1) readings.push(JSON.stringify(args[0].nodes));
      const result = await infer(...args);
      if (args.length === 1) alternates.add(result);
      return result;
    };
    let first = { concept: 'edit', score: 0.41 };
    let second = { concept: 'add', score: 0.58 };
    engine.classifyIcon256 = (p) => (alternates.has(p) ? second : first);

    const { world, view1d } = await page.goto(url);
    const node = page.resolveNode('add', world, { strict: true });
    assert.ok(node);
    assert.equal(node.iconConcept, 'edit');
    assert.equal(node.iconConsistent, false);
    assert.equal(node.iconShapeMatch, 'add');
    assert.equal(world.labelOf(node.idx), '');
    assert.match(view1d.text, /icon:~add/);
    assert.equal(page.resolveNode('edit', world), null);
    assert.equal(page.resolveNode('unseen', world), null);
    await page.click('add', { strict: true });
    assert.equal(await page.evaluate('pressed'), 1);

    const named = await page.goto(url + 'named');
    assert.match(named.view1d.text, /icon:~add/);
    assert.doesNotMatch(named.view1d.text, /unseen|previous|save/i);
    assert.equal(page.resolveNode('Previous', named.world), null);
    assert.equal(page.resolveNode('add', named.world)?.idx, node.idx);
    assert.equal(readings[0], readings.at(-1));
    assert.doesNotMatch(readings.at(-1)!, /unseen|previous|save/i);

    const repeated = await page.goto(url + 'twice');
    assert.equal(page.resolveNode('add', repeated.world, { strict: true }), null);
    first = { concept: 'delete', score: 0.41 };
    const conflict = await page.goto(url + 'conflict');
    assert.equal(page.resolveNode('add', conflict.world), null);
    assert.equal(page.resolveNode('delete', conflict.world), null);
    first = second = { concept: 'add', score: 0.91 };
    const faint = await page.goto(url + 'faint');
    assert.equal(page.resolveNode('add', faint.world), null);
    assert.doesNotMatch(faint.view1d.text, /icon:~add/);
    assert.ok(faint.world.nodes.find(n => n.atom.isNativeButton)?.atom.opticallyInvisible);
    assert.equal(await page.evaluate('pressed'), 0);
  },
);
