/**
 * Read the three adjacent advanced-search fields from a real public form.
 * Compare by DOM identity rather than accepting a matching word elsewhere.
 * Never enter a value or submit the form.
 */
import assert from 'node:assert/strict';
import { CycladeBrowser, projectWorldTo1D } from '@cyclade/engine';

const start = new URL('https://www.gutenberg.org/ebooks/');
const names = ['Author', 'Title', 'Subject'];

async function fields(page) {
  const { nodes } = await page.cdp.send('Accessibility.getFullAXTree', {}, 6000);
  const items = nodes.filter((n) => !n.ignored && n.role?.value === 'textbox' &&
    n.backendDOMNodeId && names.includes(n.name?.value));
  return new Map(items.map((n) => [n.backendDOMNodeId, n.name.value]));
}

const browser = await CycladeBrowser.launch({
  threads: 2,
  httpPolicy: ({ url, method }) => ['GET', 'HEAD', 'OPTIONS'].includes(method) && new URL(url).origin === start.origin,
});
try {
  for (const width of [1366, 800]) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.setViewport(width, 900);
      const nav = await page.goto(start.href, { waitUntil: 'domcontentloaded', timeoutMs: 16000 });
      assert(nav.ok && nav.httpStatus === 200 && !nav.botChallenge, 'Public page unavailable');
      assert.equal(new URL(nav.url).origin, start.origin);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const first = await fields(page);
      const { world, view1d } = await page.observe({ incremental: false });
      assert(!world.blockingOverlay, 'Page obscured');
      assert.deepEqual(await fields(page), first);
      assert.equal(first.size, names.length, 'Public form changed');
      const matched = new Set();
      for (const [bid, name] of first) {
        const targets = world.nodes.filter(({ atom: a }) => a.isNativeInput && a.inViewport && !a.frameDepth &&
          !a.occluded && !a.opticallyInvisible && a.backendId === bid && a.externalLabelBids?.length === 1);
        assert.equal(targets.length, 1, 'Expected one visible, labelled text field');
        const field = targets[0];
        assert.equal(world.labelOf(field.idx), name);
        const token = `[@${field.idx} input "${name}"`;
        const short = projectWorldTo1D(world, { maxChars: 1200, focus: name });
        assert(short.text.length <= 1200);
        for (const text of [view1d.text, short.text]) {
          assert.equal(text.split(token).length, 2, 'Expected the named control exactly once');
        }
        const redacted = projectWorldTo1D(world, { taintedValues: new Set([name]) });
        assert(!redacted.text.includes(token), 'Protected label still visible');
        matched.add(name);
      }
      assert.equal(matched.size, names.length);
      console.log(width, 'px', matched.size, 'fields checked in default, focused and redacted views');
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}
