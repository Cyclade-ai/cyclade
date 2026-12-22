// Public calculators in read-only contexts. No values are entered or logged.
import assert from 'node:assert/strict';
import { CycladeBrowser, projectWorldTo1D } from '@cyclade/engine';

const pages = [
  ['https://aspectratiocalculator.com/', 6, 0],
  ['https://www.fluid-type-scale.com/', 6, 2],
  ['https://cssmatic.com/box-shadow', 6, 0],
];

async function controls(page) {
  const { nodes } = await page.cdp.send('Accessibility.getFullAXTree', {}, 6000);
  return new Map(nodes.filter(n => n.backendDOMNodeId && !n.ignored &&
    ['spinbutton', 'combobox', 'slider'].includes(n.role?.value))
    .map(n => [n.backendDOMNodeId, n.role.value]));
}

for (const [url, count, lists] of pages) {
  const { origin, hostname } = new URL(url);
  const browser = await CycladeBrowser.launch({
    threads: 2,
    httpPolicy: ({ url, method }) => ['GET', 'HEAD', 'OPTIONS'].includes(method) && new URL(url).origin === origin,
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.setViewport(1366, 900);
    const nav = await page.goto(url, { waitUntil: 'domcontentloaded', timeoutMs: 16000 });
    assert(nav.ok && nav.httpStatus === 200 && !nav.botChallenge, 'Public page unavailable');
    assert.equal(new URL(nav.url).origin, origin);
    await new Promise(resolve => setTimeout(resolve, 1200));
    const first = await controls(page);
    const { world, view1d } = await page.observe({ incremental: false });
    assert(!world.blockingOverlay, 'Page obscured');
    assert.deepEqual(await controls(page), first);
    const targets = world.nodes.filter(({ atom: a }) => a.tag === 'INPUT' && !a.frameDepth &&
      a.inViewport && !a.disabled && !a.occluded && !a.opticallyInvisible && first.has(a.backendId));
    let numeric = 0, suggested = 0, sliders = 0;
    for (const { atom: a, idx } of targets) {
      const prefix = '[@' + idx + ' ';
      const role = first.get(a.backendId);
      if (a.inputType === 'range') {
        assert.equal(role, 'slider');
        assert(view1d.text.includes(prefix + 'slider '), 'Native slider lost');
        sliders++;
        continue;
      }
      if (a.inputType !== 'number') continue;
      const { node } = await page.cdp.send('DOM.describeNode', { backendNodeId: a.backendId, depth: 0 });
      const attr = name => {
        for (let i = 0; i < node.attributes.length; i += 2)
          if (node.attributes[i] === name) return node.attributes[i + 1];
        return '';
      };
      assert.equal(attr('type'), 'number');
      const list = Boolean(attr('list'));
      assert.equal(role, list ? 'combobox' : 'spinbutton');
      const pos = view1d.text.indexOf(prefix + 'input ');
      assert(pos >= 0, 'Expected editable number field');
      const end = view1d.text.indexOf(']', pos);
      const step = attr('step');
      const suffix = 'type=number' + (step ? ' step=' + step : '') + (list ? ' list' : '');
      assert(end > pos && view1d.text.slice(pos, end).endsWith(suffix), 'Numeric declaration missing');
      suggested += Number(list);
      numeric++;
    }
    assert.equal(numeric, count);
    assert.equal(suggested, lists);
    if (hostname === 'cssmatic.com') assert.equal(sliders, 6);
    const taintedBackendIds = new Set(targets.map(n => n.atom.backendId));
    const masked = projectWorldTo1D(world, { taintedBackendIds });
    assert(!masked.text.includes('type=number'), 'Protected field received a numeric hint');
    const short = projectWorldTo1D(world, { maxChars: 1200 });
    assert(short.text.length <= 1200);
    console.log(hostname, numeric, 'number fields,', suggested, 'lists,', sliders, 'sliders checked');
    await context.close();
  } finally {
    await browser.close();
  }
}
