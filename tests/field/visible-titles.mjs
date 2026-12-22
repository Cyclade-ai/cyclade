/**
 * Opt-in public regression. Compare visible titles with Chrome's layout.
 * The store uses a gradient as an animated underline. At rest it covers no pixels.
 */
import assert from 'node:assert/strict';
import { CycladeBrowser, projectWorldTo1D } from '@cyclade/engine';

const start = new URL('https://www.lochby.com/collections/all');
function catalog(visible) {
  function shown(el) {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const b = el.getBoundingClientRect();
    if (b.height < 4 || b.width < 4) return false;
    if (!visible) return true;
    return (
      b.top > 0 &&
      b.bottom < innerHeight - 4 &&
      b.left >= 0 &&
      b.right <= innerWidth &&
      [...el.getClientRects()]
        .filter((r) => r.width > 1 && r.height > 1)
        .every((r) => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))
    );
  }
  const clean = (e) => e.innerText.trim().replace(/\s+/gu, ' ').normalize('NFC');
  const items = [];
  for (const a of document.querySelectorAll('main a[href]')) {
    if (
      a.origin !== location.origin ||
      !a.pathname.includes('/products/') ||
      a.childElementCount ||
      !shown(a) ||
      clean(a).length < 4
    )
      continue;
    const css = getComputedStyle(a);
    if (!css.backgroundImage.startsWith('linear-gradient(') || !/^0(?:px|%) /.test(css.backgroundSize))
      continue;
    const rect = a.getBoundingClientRect();
    if (!visible) return rect.top + scrollY;
    for (let box = a.parentElement, depth = 0; box && depth < 6; depth++, box = box.parentElement) {
      const links = [...box.querySelectorAll('a[href]')].filter(
        (e) => e.origin === a.origin && e.pathname.includes('/products/'),
      );
      if (links.some((link) => link.pathname !== a.pathname)) break;
      const amounts = [];
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode,
          parent = node.parentElement;
        const amount = node.data
          .replace(/\s+/gu, ' ')
          .trim()
          .match(
            /^((?:[A-Z]{0,3}\p{Sc}|USD|CAD|GBP|EUR|CHF)\s*\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s*(?:USD|CAD|GBP|EUR|CHF|\p{Sc}))(?:\s*(?:USD|CAD|EUR|GBP))?$/u,
          );
        if (
          !amount ||
          !parent ||
          parent.closest('del,s,strike,button,script,style') ||
          getComputedStyle(parent).textDecorationLine.includes('line-through') ||
          !shown(parent)
        )
          continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const b = range.getBoundingClientRect();
        if (
          b.height > 4 &&
          b.width > 3 &&
          parent.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
        )
          amounts.push(amount[1]);
      }
      if (amounts.length !== 1) continue;
      items.push({
        path: a.pathname,
        title: clean(a),
        price: amounts[0],
        box: [rect.x, rect.y + scrollY, rect.width, rect.height],
      });
      break;
    }
  }
  return items;
}
const browser = await CycladeBrowser.launch({
  threads: 2,
  httpPolicy: ({ url, method }) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(method) &&
    [start.origin, 'https://cdn.shopify.com'].includes(new URL(url).origin),
});
try {
  for (const width of [1366, 768]) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setViewport(width, 900);
      const nav = await page.goto(start.href, { waitUntil: 'domcontentloaded', timeoutMs: 16000 });
      assert(nav.ok && nav.httpStatus === 200 && !nav.botChallenge, 'Public storefront unavailable');
      assert.equal(new URL(nav.url).origin, start.origin);
      await new Promise((resolve) => setTimeout(resolve, 1300));
      const read = (visible) => page.evaluate(`(${catalog.toString()})(${visible})`);
      const y = await read(false);
      assert(Number.isFinite(y), 'No zero-width underline found');
      if (y > 300) await page.scroll('down', { toY: y - 135 });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const cases = await read(true);
      assert(cases.length >= 2, 'Need at least two visible products');
      assert.equal(new Set(cases.map((item) => item.path)).size, cases.length);
      const { world, view1d } = await page.observe({ incremental: false });
      assert(!world.blockingOverlay, 'Public catalog obscured');
      assert.deepEqual(await read(true), cases, 'Store layout changed');
      const lines = new Set();
      for (const item of cases) {
        const targets = world.nodes.filter(
          (n) =>
            n.interactive &&
            n.atom.inViewport &&
            !n.atom.occluded &&
            !n.atom.opticallyInvisible &&
            n.atom.tag === 'A' &&
            n.atom.href &&
            new URL(n.atom.href, world.url).pathname === item.path &&
            n.atom.texte.trim().normalize('NFC').replace(/\s+/gu, ' ') === item.title &&
            n.atom.docRect.every((v, i) => Math.abs(v - item.box[i]) <= 2),
        );
        assert.equal(targets.length, 1, 'Missing or ambiguous visible title link');
        const rows = view1d.text.split('\n').filter((l) => l.includes(`[@${targets[0].idx} `));
        assert.equal(rows.length, 1, 'Missing or repeated title');
        assert(!lines.has(rows[0]), 'Two products on the same line');
        lines.add(rows[0]);
        assert.deepEqual(
          rows[0]
            .replace(/\s+/gu, ' ')
            .match(
              /(?:[A-Z]{0,3}\p{Sc}|USD|CAD|GBP|EUR|CHF)\s*\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s*(?:USD|CAD|GBP|EUR|CHF|\p{Sc})/gu,
            ),
          [item.price],
          'Price separated from title',
        );
      }
      const taintedValues = new Set(cases.map((item) => item.price));
      const redacted = projectWorldTo1D(world, { taintedValues });
      for (const value of taintedValues) assert(!redacted.text.includes(value), 'Redaction failed');
      console.log(`${width}px: ${cases.length} visible title rectangles, links and prices verified`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
