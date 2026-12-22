/**
 * Opt-in public regression after building the engine. No clicks, forms,
 * stored credentials, generated pages or injected markup.
 */
import assert from 'node:assert/strict';
import { CycladeBrowser } from '@cyclade/engine';

const start = 'https://alpinelinux.org/releases/';

function reference() {
  const clean = e => e.innerText.trim().replace(/\s+/gu, ' ');
  const table = document.querySelector('table');
  if (!table) return null;
  const [header, ...records] = Array.from(table.rows);
  const examples = [];
  for (const tr of records) {
    for (const c of tr.cells) {
      const r = c.getBoundingClientRect();
      if (r.top < 4 || r.bottom > innerHeight - 8 || r.left < 0 || r.right > innerWidth) continue;
      const links = Array.from(c.querySelectorAll('a[href]'), clean);
      if (links.length < 2 || !clean(c).includes('|') || c.scrollWidth > c.clientWidth + 1) continue;
      examples.push({
        key: clean(header.cells[0]), row: clean(tr.cells[0]),
        column: clean(header.cells[c.cellIndex]), value: clean(c), links,
      });
    }
  }
  return examples;
}

async function check(browser, width) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.setViewport(width, 900);
    const nav = await page.goto(start);
    assert(nav.ok && !nav.botChallenge && nav.url === start, 'Public source unavailable');
    const y = await page.evaluate("document.querySelector('table')?.getBoundingClientRect().top");
    assert(Number.isFinite(y), 'Source table missing');
    if (y > 160) await page.scroll('down', { toY: y - 160 });
    const read = () => page.evaluate(`(${reference.toString()})()`);
    const cases = await read();
    assert(cases?.length, 'No visible multi-link record');
    const { world, view1d } = await page.observe({ incremental: false });
    for (const t of cases) {
      const rows = view1d.text.split('\n').filter(l => l.startsWith('| ') && l.includes(JSON.stringify(t.row)));
      assert.equal(rows.length, 1);
      const cells = rows[0].slice(2, -2).split(' | ').filter(c => c.includes(JSON.stringify(t.links[0])));
      assert.equal(cells.length, 1);
      const seen = new Set();
      const names = [];
      const value = cells[0].replace(/\\\|/gu, '|').replace(/\[@(\d+) ("(?:[^"\\]|\\.)*")\]/gu, (_, id, text) => {
        const node = world.nodes[Number(id)];
        assert(node?.interactive && node.atom.isNativeLink);
        assert.equal(node.atom.texte, JSON.parse(text));
        names.push(node.atom.texte);
        seen.add(id);
        return node.atom.texte;
      });
      assert.equal(value, t.value);
      assert.deepEqual(names, t.links);
      assert.equal(seen.size, t.links.length);
    }
    const { key, row, column, value, links } = cases[0];
    const answer = await page.readCells({ key, rows: [row], columns: [column] });
    assert.deepEqual(answer, { ok: false, reason: 'ambiguous' });
    const assertion = await page.waitFor({ cells: [{ key, row, column, value }] }, { timeoutMs: 200 });
    assert.equal(assertion.ok, false);
    assert.deepEqual(await read(), cases);
    // Mark one genuine label as sensitive. The aggregate text must not bring it back.
    page.registerTaintedSecret(links[0]);
    const masked = await page.observe({ incremental: false });
    assert(!masked.view1d.text.includes(links[0]));
    console.log(`${width}px: ${cases.length} multi-link values verified, ambiguity and redaction preserved`);
  } finally {
    await context.close();
  }
}

const browser = await CycladeBrowser.launch({
  threads: 2,
  httpPolicy: ({ url, method }) => ['GET', 'HEAD', 'OPTIONS'].includes(method) &&
    new URL(url).origin === new URL(start).origin,
});
try {
  for (const width of [1366, 768]) await check(browser, width);
} finally {
  await browser.close();
}
