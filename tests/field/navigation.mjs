/**
 * Opt-in public regression, no clicks. Use Chrome's accessibility landmarks
 * as a reference independent of Cyclade's layout and ONNX predictions.
 */
import assert from 'node:assert/strict';
import { CycladeBrowser, projectWorldTo1D } from '@cyclade/engine';

const start = new URL('https://www.gimp.org/');

async function navigation(page) {
  const { nodes } = await page.cdp.send('Accessibility.getFullAXTree', {}, 6000);
  const tree = new Map(nodes.map((node) => [node.nodeId, node]));
  const links = new Map();
  for (const node of nodes) {
    if (node.ignored || node.role?.value !== 'link' || !node.backendDOMNodeId) continue;
    const roles = new Set();
    for (let p = tree.get(node.parentId); p; p = tree.get(p.parentId)) roles.add(p.role?.value);
    if (!roles.has('navigation') && !roles.has('banner')) continue;
    if (['main', 'complementary', 'article', 'contentinfo', 'dialog'].some((role) => roles.has(role))) continue;
    links.set(node.backendDOMNodeId, node.name?.value || '');
  }
  return links;
}

function topLinks(text) {
  const ids = new Set();
  let active = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('## ')) active = line === '## TOP_BAR';
    if (active) for (const match of line.matchAll(/\[@(\d+)(?:\s|\])/gu)) ids.add(Number(match[1]));
  }
  return ids;
}

const browser = await CycladeBrowser.launch({
  threads: 2,
  httpPolicy: ({ url, method }) => ['GET', 'HEAD', 'OPTIONS'].includes(method) && new URL(url).origin === start.origin,
});
try {
  for (const width of [1366, 768]) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setViewport(width, 900);
      const nav = await page.goto(start.href, { waitUntil: 'domcontentloaded', timeoutMs: 16000 });
      assert(nav.ok && nav.httpStatus === 200 && !nav.botChallenge, 'Public page unavailable');
      assert.equal(new URL(nav.url).origin, start.origin);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const first = await navigation(page);
      const { world, view1d } = await page.observe({ incremental: false });
      assert(!world.blockingOverlay, 'Page obscured');
      const last = await navigation(page);
      const top = topLinks(view1d.text);
      const visible = world.nodes.filter(
        ({ atom: a }) =>
          a.isNativeLink &&
          !a.frameDepth &&
          a.inViewport &&
          !a.occluded &&
          !a.opticallyInvisible &&
          a.vpRect[1] >= 0 &&
          a.vpRect[1] + a.vpRect[3] <= 120 &&
          first.has(a.backendId) &&
          first.get(a.backendId) === last.get(a.backendId),
      );
      assert(visible.length >= 8, 'Expected eight stable links in the public navigation bar');
      const grouped = visible.filter((n) => top.has(n.idx));
      assert.equal(grouped.length, visible.length, 'A visible navigation link escaped TOP_BAR');
      const donation = grouped.find(n => n.atom.texte.trim().toLowerCase() === 'donate');
      assert(donation, 'Missing the link beside the search form');
      const card = view1d.text.split('[@' + donation.idx + ' ')[1]?.split(']')[0] ?? '';
      assert.match(card, /⚡COMMIT/u, 'Moving a link must preserve its review marker');
      const targets = grouped.filter((n) => {
        const label = first.get(n.atom.backendId);
        return label && label.trim().toLowerCase() === n.atom.texte.trim().toLowerCase() &&
          label.length >= 2 && label.length <= 60;
      });
      assert(targets.includes(donation), 'The final link must be included in the focus checks');
      for (const n of targets) {
        const focus = first.get(n.atom.backendId);
        const { text } = projectWorldTo1D(world, { maxChars: 1200, focus });
        assert(text.length <= 1200, 'Focus budget exceeded');
        assert(text.includes('[@' + n.idx + ' '), 'Navigation target lost under focus');
      }
      console.log(
        `${width}px: ${grouped.length}/${visible.length} navigation links grouped, ${targets.length} focused targets checked`,
      );
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
