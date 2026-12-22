/**
 * Public opt-in regression. Run from the repository after building the engine,
 * or from the installed archive. No stored session, click or generated page.
 */
import assert from 'node:assert/strict';
import { CycladeBrowser } from '@cyclade/engine';

const start = 'https://thepihut.com/collections/raspberry-pi-kits';

// Derive expectations from the storefront, without a model or fixed product names.
// The image and title must both link to the same product. Ignore hidden variants.
function catalog() {
  const clean = (e) => e.innerText.trim().replace(/\s+/gu, ' ').normalize('NFC');
  const visible = (e) => {
    const b = e.getBoundingClientRect();
    return (
      b.top > 1 &&
      b.bottom < innerHeight - 4 &&
      b.left >= 0 &&
      b.right <= innerWidth &&
      b.width > 2 &&
      b.height > 3 &&
      e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      e.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
    );
  };
  const out = [];
  for (const card of document.querySelectorAll('product-item')) {
    const links = [...card.querySelectorAll('a[href]')].filter((a) => a.origin === location.origin);
    const images = new Set(links.filter((a) => a.querySelector('img')).map((a) => a.pathname));
    const titles = links.filter(
      (a) => images.has(a.pathname) && clean(a).length >= 4 && !a.querySelector('img') && visible(a),
    );
    const prices = [...card.querySelectorAll('span')].filter(
      (e) =>
        !e.childElementCount &&
        !e.closest('del,s,strike') &&
        !getComputedStyle(e).textDecorationLine.includes('line-through') &&
        /^(?:[A-Z]{0,3}[$€£]\s*[\d.,]+|[\d.,]+\s*€)$/u.test(clean(e)) &&
        visible(e),
    );
    if (titles.length !== 1 || prices.length !== 1) continue;
    const a = titles[0];
    out.push({ path: a.pathname, title: clean(a), price: clean(prices[0]) });
  }
  const menu = [];
  for (const link of document.querySelectorAll('nav a[href]')) {
    if (!clean(link) || !visible(link)) continue;
    for (let ancestor = link; ancestor; ancestor = ancestor.parentElement) {
      if (getComputedStyle(ancestor).position !== 'sticky') continue;
      const { x, y } = link.getBoundingClientRect();
      menu.push({ path: link.pathname, x, y });
      break;
    }
  }
  return { products: out, menu };
}

async function check(browser, width) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.setViewport(width, 900);
    const nav = await page.goto(start, { waitUntil: 'domcontentloaded', timeoutMs: 16000 });
    assert(!nav.botChallenge, 'Public source requires a browser challenge');
    assert(nav.ok && nav.httpStatus === 200, `Public source unavailable (HTTP ${nav.httpStatus})`);
    assert(
      new URL(nav.url).pathname.startsWith('/collections/') &&
        new URL(nav.url).origin === new URL(start).origin,
      'Unexpected catalog redirect',
    );
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const y = await page.evaluate("document.querySelector('product-item')?.getBoundingClientRect().top");
    assert(Number.isFinite(y), 'Product list unavailable');
    if (y > 140) await page.scroll('down', { toY: y - 55 });
    await new Promise((resolve) => setTimeout(resolve, 900));
    const read = () => page.evaluate(`(${catalog.toString()})()`);
    const snapshot = await read();
    const { products: cases, menu } = snapshot;
    const { world, view1d } = await page.observe({ incremental: false });
    assert(!world.blockingOverlay, 'Public source obscured');
    assert.deepEqual(await read(), snapshot, 'Public listing changed during observation');
    const menuLinks = world.nodes.filter(
      ({ atom }) =>
        atom.tag === 'A' &&
        atom.href &&
        menu.some(
          ({ path, x, y }) =>
            new URL(atom.href, world.url).pathname === path &&
            Math.abs(atom.vpRect[0] - x) <= 2 &&
            Math.abs(atom.vpRect[1] - y) <= 2,
        ),
    );
    if (width === 1366) assert(menuLinks.length, 'Sticky navigation unavailable');
    assert(cases.length >= 2, 'Need at least two visible cards');
    assert.equal(new Set(cases.map((o) => o.path)).size, cases.length);
    assert(new Set(cases.map((o) => o.price)).size >= 2, 'Need distinct prices');
    const rows = new Set();
    for (const item of cases) {
      const nodes = world.nodes.filter(
        (n) =>
          n.interactive &&
          n.atom.inViewport &&
          !n.atom.occluded &&
          n.atom.href &&
          new URL(n.atom.href, world.url).pathname === item.path &&
          n.atom.texte.normalize('NFC').trim().replace(/\s+/gu, ' ') === item.title,
      );
      assert.equal(nodes.length, 1, 'Expected one matched title link');
      const matches = view1d.text.split('\n').filter((line) => line.includes(`[@${nodes[0].idx} `));
      assert.equal(matches.length, 1, 'Missing or repeated product link');
      const line = matches[0];
      for (const link of menuLinks) {
        assert(!line.includes(`[@${link.idx} `), 'Navigation merged into a product line');
        const box = nodes[0].atom.boiteParente;
        if (box >= 0) assert.notEqual(link.atom.boiteParente, box, 'Navigation inside product');
      }
      assert(!rows.has(line), 'Products merged in 1D');
      rows.add(line);
      const amounts = line.match(/(?:[A-Z]{0,3}[$€£]\s*\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s*€)/gu) || [];
      assert(amounts.includes(item.price), 'Price separated from product');
      assert(!cases.some((o) => o.price !== item.price && amounts.includes(o.price)), 'Crossed prices');
    }
    console.log(`${width}px: ${cases.length} visible product links and prices verified`);
  } finally {
    await context.close();
  }
}

const browser = await CycladeBrowser.launch({
  threads: 2,
  httpPolicy: ({ url, method }) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(method) && new URL(url).origin === new URL(start).origin,
});
try {
  for (const w of [1366, 768]) await check(browser, w);
} finally {
  await browser.close();
}
