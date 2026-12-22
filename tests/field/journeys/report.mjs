// Build an offline viewer where page titles and paths remain text, never markup.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const root = process.argv[2];
if (!root) throw Error('Run audit.mjs first and supply its output directory');
const load = (name) => JSON.parse(readFileSync(join(root, name + '.json'), 'utf8'));
const rows = load('traces');
const summary = load('mesures');
assert.equal(rows.length, summary.total);
const template = readFileSync(new URL('./report.template.html', import.meta.url), 'utf8');
const data = JSON.stringify({ rows, summary }).replaceAll('<', '\\u003c');
writeFileSync(
  join(root, 'Cyclade-parcours.html'),
  template.replace('/*DATA*/', () => data),
);
