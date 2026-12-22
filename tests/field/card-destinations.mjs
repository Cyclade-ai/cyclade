/**
 * Live regression for adjacent product links sharing one visual container.
 * No generated fixtures, fixed names, stored profile or click.
 */
import assert from 'node:assert/strict';
import { CycladeBrowser } from '@cyclade/engine';

const shop = new URL('https://www.penaddict.com/shop');

// Read the publisher's link boundaries independently of the visual graph.
function visibleProducts() {
  function box(el) {
    const b = el.getBoundingClientRect();
    const x = (Math.max(0, b.left) + Math.min(innerWidth, b.right)) / 2;
    const y = (Math.max(0, b.top) + Math.min(innerHeight, b.bottom)) / 2;
    if (
      b.width < 2 ||
      b.height < 2 ||
      b.left >= innerWidth ||
      b.top >= innerHeight ||
      b.right <= 0 ||
      b.bottom <= 0 ||
      !el.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) ||
      !el.contains(document.elementFromPoint(x, y))
    )
      return null;
    return [el.tagName, ...[b.left + scrollX, b.top + scrollY, b.width, b.height].map(Math.round)].join('|');
  }
  const products = [];
  for (const link of document.querySelectorAll('a[href][data-item-id]')) {
    if (link.origin !== location.origin) continue;
    const anchor = box(link);
    if (!anchor) continue;
    const children = [...link.querySelectorAll('*')]
      .filter((el) => el.closest('a') === link)
      .map(box)
      .filter(Boolean);
    products.push({ path: link.pathname, anchor, children });
  }
  return products;
}

function checkGroups(products, world, text) {
  const identities = new Map();
  for (const n of world.nodes) {
    const a = n.atom;
    if (!a.inViewport || a.occluded || a.opticallyInvisible || a.frameDepth) continue;
    const k = [a.tag, ...a.docRect.map(Math.round)].join('|');
    identities.set(k, identities.has(k) ? null : n.idx);
  }
  const rows = new Map();
  for (const [row, line] of text.split('\n').entries()) {
    for (const [, id] of line.matchAll(/\[@(\d+)(?:\s|\])/gu)) {
      const i = Number(id);
      if (!rows.has(i)) rows.set(i, []);
      rows.get(i).push(row);
    }
  }
  const seen = new Set(),
    owner = new Map(),
    lines = new Set();
  let complete = 0;
  for (const p of products) {
    const id = identities.get(p.anchor);
    if (id == null) continue;
    const link = world.nodes[id];
    assert(link.interactive && link.atom.href, 'Product link unavailable');
    assert.equal(new URL(link.atom.href, world.url).pathname, p.path);
    assert(!seen.has(p.path), 'Need distinct destinations');
    seen.add(p.path);
    owner.set(id, p.path);
    assert.equal(rows.get(id)?.length, 1, 'Missing or repeated product link');
    const [row] = rows.get(id);
    assert(!lines.has(row), 'Different products on one line');
    lines.add(row);
    let hasImage = false;
    for (const k of p.children) {
      const child = identities.get(k);
      if (child == null) continue;
      assert(!owner.has(child) || owner.get(child) === p.path, 'Ambiguous child');
      owner.set(child, p.path);
      if (!rows.has(child)) continue;
      assert.deepEqual(rows.get(child), [row], 'Member detached from its product');
      if (world.nodes[child].atom.tag === 'IMG') hasImage = true;
    }
    if (hasImage) complete++;
  }
  assert(complete >= 2, 'Need at least two product links with distinct image references');
  for (const [id, path] of owner) {
    const parent = world.nodes[id].parent2d;
    if (owner.has(parent)) assert.equal(owner.get(parent), path, 'Parent belongs to another product');
  }
  return complete;
}

// Restrict reads to the storefront and its layout, image and font assets.
const origins = new Set([
  shop.origin,
  'https://assets.squarespace.com',
  'https://images.squarespace-cdn.com',
  'https://static1.squarespace.com',
  'https://use.typekit.net',
  'https://p.typekit.net',
]);
const browser = await CycladeBrowser.launch({
  threads: 2,
  httpPolicy: ({ url, method }) =>
    ['GET', 'HEAD', 'OPTIONS'].includes(method) && origins.has(new URL(url).origin),
});
try {
  for (const width of [1366, 768]) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setViewport(width, 900);
      const nav = await page.goto(shop.href, {
        waitUntil: 'domcontentloaded',
        timeoutMs: 16000,
      });
      assert(nav.ok && nav.httpStatus === 200 && !nav.botChallenge, 'Public storefront unavailable');
      assert.equal(new URL(nav.url).origin, shop.origin);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const read = () => page.evaluate(`(${visibleProducts.toString()})()`);
      const before = await read();
      const { world, view1d } = await page.observe({ incremental: false });
      assert(!world.blockingOverlay, 'Storefront obscured');
      assert.deepEqual(await read(), before, 'Product layout changed during observation');
      const count = checkGroups(before, world, view1d.text);
      console.log(`${shop.hostname} ${width}px: ${count} products with images verified`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
