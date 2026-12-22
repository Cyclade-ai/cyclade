/**
 * Opt-in public regression for independent title/price columns and a full-card link.
 * No generated page, saved profile, click, purchase, or fixed product names.
 */
import assert from 'node:assert/strict';
import { CycladeBrowser, projectWorldTo1D } from '@cyclade/engine';

const stores = [
  ['https://www.hario-usa.com/collections/drippers', '.card__information', '.card__heading a[href]'],
  [
    'https://www.goretroid.com/collections/retro-game-system',
    '.grid-view-item',
    'a.grid-view-item__link[href]',
  ],
];

// Read the storefront independently of the model. A full-size product link
// can receive the hit at the centre of an otherwise visible price.
function readCatalog(container, title) {
  const clean = (el) => el.innerText.normalize('NFC').replace(/\s+/gu, ' ').trim();
  const items = [];
  for (const card of document.querySelectorAll('main ' + container)) {
    const link = card.querySelector(title);
    if (!link || link.origin !== location.origin || !clean(link)) continue;
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      if (
        r.width < 3 ||
        r.height < 4 ||
        r.top < 1 ||
        r.bottom > innerHeight - 4 ||
        r.left < 0 ||
        r.right > innerWidth
      )
        return false;
      if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return el.contains(hit) || link.contains(hit);
    };
    if (!visible(link)) continue;
    const prices = [...card.querySelectorAll('.price-item')].filter(
      (el) =>
        visible(el) &&
        !el.closest('s,del,strike') &&
        !getComputedStyle(el).textDecorationLine.includes('line-through') &&
        (clean(el).match(/\$\s*\d[\d,.]*/g) || []).length === 1,
    );
    if (prices.length !== 1) continue;
    items.push({
      path: link.pathname,
      title: clean(link),
      amount: clean(prices[0]).match(/\$\s*\d[\d,.]*/)[0],
    });
  }
  return items;
}

async function check(browser, url, card, title, width) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.setViewport(width, 900);
    const nav = await page.goto(url.href, { waitUntil: 'domcontentloaded', timeoutMs: 16000 });
    assert(nav.ok && nav.httpStatus === 200 && !nav.botChallenge, 'Public listing unavailable');
    assert.equal(new URL(nav.url).origin, url.origin);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const top = await page.evaluate(
      `document.querySelector(${JSON.stringify('main ' + card + ' ' + title)})?.getBoundingClientRect().top`,
    );
    assert(Number.isFinite(top), 'Product list unavailable');
    if (top > 300) await page.scroll('down', { toY: top - 135 });
    await new Promise((resolve) => setTimeout(resolve, 900));
    const read = () =>
      page.evaluate(`(${readCatalog.toString()})(${JSON.stringify(card)},${JSON.stringify(title)})`);
    const cases = await read();
    const { world, view1d } = await page.observe({ incremental: false });
    assert(!world.blockingOverlay, 'Public listing obscured');
    assert.deepEqual(await read(), cases, 'Products changed during the check');
    assert(cases.length >= 2, 'Need at least two visible cards');
    assert.equal(new Set(cases.map((item) => item.path)).size, cases.length);
    const lines = new Set();
    for (const item of cases) {
      const targets = world.nodes.filter(
        (n) =>
          n.interactive &&
          n.atom.inViewport &&
          !n.atom.occluded &&
          n.atom.href &&
          new URL(n.atom.href, world.url).pathname === item.path &&
          n.atom.texte.normalize('NFC').trim().replace(/\s+/gu, ' ') === item.title,
      );
      assert.equal(targets.length, 1, 'Expected a unique link to this product');
      const matches = view1d.text.split('\n').filter((l) => l.includes(`[@${targets[0].idx} `));
      assert.equal(matches.length, 1, 'Missing or repeated product link');
      assert(!lines.has(matches[0]), 'Two product titles on one line');
      lines.add(matches[0]);
      assert.deepEqual(
        matches[0].match(/\$\s*\d[\d,.]*/g),
        [item.amount],
        'Misplaced, missing, or duplicated amount',
      );
    }
    const taintedValues = new Set(cases.map((c) => c.amount));
    const safe = projectWorldTo1D(world, { taintedValues });
    for (const amount of taintedValues) assert(!safe.text.includes(amount), 'Amount survived redaction');
    console.log(`${url.hostname} ${width}px: ${cases.length} distinct products and redaction verified`);
  } finally {
    await context.close();
  }
}
for (const [address, card, title] of stores) {
  const url = new URL(address);
  const browser = await CycladeBrowser.launch({
    threads: 2,
    httpPolicy: ({ url: target, method }) =>
      ['GET', 'HEAD', 'OPTIONS'].includes(method) && new URL(target).origin === url.origin,
  });
  try {
    for (const width of [1366, 768]) await check(browser, url, card, title, width);
  } finally {
    await browser.close();
  }
}
