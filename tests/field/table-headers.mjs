/**
 * Opt-in public regression check. Run after building the engine with
 * `node tests/field/table-headers.mjs`. No stored page, click or form.
 */
import assert from 'node:assert/strict';
import { CycladeBrowser } from '@cyclade/engine';

const start = 'https://www.unicode.org/versions/enumeratedversions.html';

// Use the original table's contents as the reference. Versions and years
// change as Unicode releases are added. Never insert an expected result.
function reference() {
  const table = Array.from(document.querySelectorAll('table')).find(t =>
    Array.from(t.rows[0]?.cells ?? []).some(c => c.innerText.trim() === 'Announcements'));
  if (!table) return null;
  const [first, second, ...body] = Array.from(table.rows);
  const text = c => c.innerText.trim().replace(/\s+/g, ' ');
  const heads = Array.from(first.cells, text);
  const sub = Array.from(second.cells, text);
  const visible = body.filter(tr => {
    const r = tr.getBoundingClientRect();
    return r.top >= 4 && r.bottom <= innerHeight - 8 && tr.cells.length >= 3;
  });
  if (visible.length < 2) return null;
  const row = Array.from(visible[1].cells, text);
  return { heads, sub, row: row[0], year: row[2] };
}

async function check(browser, width) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.setViewport(width, 900);
    const nav = await page.goto(start);
    assert(nav.ok && !nav.botChallenge && nav.url === start, 'Public source unavailable');
    const snapshot = () => page.evaluate(`(${reference.toString()})()`);
    const source = await snapshot();
    assert(source, 'Original table not visible');
    const { heads, sub, row, year } = source;
    assert.deepEqual(heads, ['Documentation', 'Components', 'Year', 'Announcements']);
    assert.deepEqual(sub, ['Release', 'Other']);
    assert.match(year, /^\d{4}$/);
    const header = [...heads.slice(0, 3), ...sub.map(label => heads[3] + ' / ' + label)];
    for (const options of [{}, { focus: row, maxChars: 1200 }]) {
      const { view1d } = await page.observe({ ...options, incremental: false });
      const lines = view1d.text.split('\n');
      const index = lines.indexOf('| ' + header.join(' | ') + ' |');
      assert(index >= 0, 'Lost a level of visible column headings');
      assert.equal(lines[index + 1], '| --- | --- | --- | --- | --- |');
      const record = lines.slice(index + 2).find(line => line.startsWith('| ') && line.includes(JSON.stringify(row)));
      assert(record, 'Missing the referenced row');
      assert.equal(record.split('|')[3].trim(), year);
      if (options.maxChars) assert(view1d.text.length <= options.maxChars);
    }
    const cell = await page.readCells({ key: heads[0], rows: [row], columns: [heads[2]] });
    assert.deepEqual(await snapshot(), source, 'Source changed during inspection');
    assert.deepEqual(cell, { ok: true, values: [[year]] });
    console.log(`${width}px: both header levels, row, year and readCells verified`);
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
