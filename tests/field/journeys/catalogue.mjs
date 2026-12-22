// Compare an independent WebMCP extraction with the six product pages seen via MCP.
// The prices and counts are fixed assertions for the public Books to Scrape sandbox.
import { CycladeBrowser, computeWebMcpIntegrity, executeWebMcpTool } from '@cyclade/engine';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dest = process.argv[2];
if (!dest) throw Error('Provide an output folder');
mkdirSync(dest, { recursive: true });
const save = (name, data) => writeFileSync(join(dest, name), JSON.stringify(data, null, 2));
const origin = 'https://books.toscrape.com';
const books = [
  ['its-only-the-himalayas_981', 'Himalayas', '45.17', 19],
  ['full-moon-over-noahs-ark-an-odyssey-to-mount-ararat-and-beyond_811', 'Mount Ararat', '49.43', 15],
  ['see-america-a-celebration-of-our-national-parks-treasured-sites_732', 'See America', '48.87', 14],
  ['in-a-dark-dark-wood_963', 'Dark, Dark Wood', '19.63', 18],
  ['a-murder-in-time_877', 'Murder in Time', '16.64', 16],
  ['sharp-objects_997', 'Sharp Objects', '47.82', 20],
];
const field = (source) => ({ required: true, sources: [source] });
const steps = books.flatMap(([slug], i) => [
  { kind: 'navigate', id: 'book_' + i, url: origin + '/catalogue/' + slug + '/index.html' },
  {
    kind: 'extract',
    id: 'details_' + i,
    fields: {
      ['title' + i]: field({ kind: 'page_meta', metaKey: 'title' }),
      ['url' + i]: field({ kind: 'page_meta', metaKey: 'url' }),
      ['price' + i]: field({ kind: 'semantic', textPattern: '^£[0-9]+[.][0-9]{2}$' }),
      ['stock' + i]: field({ kind: 'semantic', textContains: 'available)', minTextLength: 10 }),
    },
  },
]);
const doc = {
  specVersion: '1.0',
  kind: 'site',
  id: 'books.sandbox',
  version: '1.0.0',
  title: 'Books to Scrape',
  origins: [origin],
  obstacles: { autoDismiss: false },
  tools: [
    {
      name: 'read_catalog',
      description: 'Read the title, price and inventory of six sandbox products.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        consequentialHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: { type: 'object', properties: {} },
      entry: { kind: 'url', url: origin + '/' },
      steps,
    },
  ],
};
doc.integrity = computeWebMcpIntegrity(doc);
save('catalogue.webmcp', doc);
const browser = await CycladeBrowser.launch({ threads: 1, onCommitGate: () => false });
try {
  const page = await browser.newPage();
  const result = await executeWebMcpTool(doc, 'read_catalog', {}, { page });
  const data = result.outputs;
  const checks = books.map(([, title, price, qty], i) => ({
    url: data['url' + i] === steps[2 * i].url,
    title: data['title' + i]?.includes(title) === true,
    price: data['price' + i] === '£' + price,
    stock: data['stock' + i]?.match(/[(](\d+) available[)]/i)?.[1] === String(qty),
  }));
  const proof = {
    status: result.status,
    tokens: result.llmTokens,
    elapsedMs: result.elapsedMs,
    error: result.error,
    warnings: result.warnings,
    steps: result.steps.map((s) => ({ id: s.stepId, ok: s.ok })),
    data,
    checks,
    verified:
      result.ok &&
      result.steps.length === steps.length &&
      result.steps.every((s) => s.ok) &&
      checks.every((x) => Object.values(x).every(Boolean)),
  };
  save('catalogue-results.json', proof);
  console.log(result.status, result.error, checks);
  assert.ok(proof.verified);
} finally {
  await browser.close();
}
