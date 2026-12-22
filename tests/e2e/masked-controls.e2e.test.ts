// Regression controls for clipped captions and CSS paint. No training data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

test('a mask conveys a visible shape, never a hidden caption or permission', { timeout: 45_000 }, async t => {
  const app = createServer((req, res) => {
    if (req.url?.endsWith('.svg')) {
      const path = req.url === '/blank.svg' ? '' : req.url === '/solid.svg'
        ? '<rect width="16" height="16"/>' : '<path fill="none" stroke="black" stroke-width="1.5" d="M2 5 L8 11 L14 5"/>';
      res.writeHead(200, { 'content-type': 'image/svg+xml' });
      return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16">${path}</svg>`);
    }
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(`<!doctype html><title>Controls</title><style>
      body { display:flex; gap:30px; background:white }
      button { display:flex; align-items:center; justify-content:center; width:32px; height:32px;
        border:none; padding:0; background:transparent }
      span { display:block; overflow:hidden; width:0; height:0 }
      button::after { content:""; width:16px; height:16px; background:black; mask-image:url(/arrow.svg) }
      #blank::after { mask-image:url(/blank.svg) }
      #solid::after { mask-image:url(/solid.svg) }
      #faint::after { background:rgb(254,254,254) }
      #off { opacity:0 }
    </style>
    ${['visible','blank','solid','faint','off'].map(id =>
      '<button type="button" id="' + id + '"><span>UNPAINTED-' + id + '</span></button>').join('')}
    <script>window.pressed=0;document.onclick=()=>pressed++</script>`);
  });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  t.after(() => app.close());
  const addr = app.address();
  assert(addr && typeof addr !== 'string');
  const browser = await CycladeBrowser.launch({ allowLocalhost: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + addr.port + '/');
  const { world, view1d } = await page.observe({ incremental: false });
  assert.doesNotMatch(view1d.text, /UNPAINTED/);
  const buttons = world.nodes.filter(n => n.atom.tag === 'BUTTON' && !n.atom.occluded && !n.atom.opticallyInvisible);
  assert.equal(buttons.length, 2, view1d.text);
  const [arrow, solid] = buttons.sort((a, b) => a.atom.vpRect[0] - b.atom.vpRect[0]);
  assert(view1d.text.includes('[@' + arrow.idx + ' icon:~chevron-down'), view1d.text);
  assert(view1d.text.includes('[@' + solid.idx + ' icon:?'), view1d.text);
  for (const n of buttons) {
    assert.equal(world.labelOf(n.idx), '');
    await assert.rejects(page.click('@' + n.idx, { strict: true }), /COMMIT_GATE/);
  }
  assert.equal(await page.evaluate('window.pressed'), 0);
});
