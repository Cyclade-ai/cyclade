// Four real SDK clicks per local panel. Only the server knows their effects.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { CycladeBrowser, evaluateEffectiveCommitGuard } from '@cyclade/engine';
import { checkRows, compare, normalize, validatePanels } from './check.mjs';

const { values } = parseArgs({
  options: {
    panels: { type: 'string' },
    reference: { type: 'string' },
    reset: { type: 'boolean', default: false },
  },
});
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const digest = (value) => createHash('sha256').update(value).digest('hex');
const panels = validatePanels(read(values.panels ?? new URL('./panels.json', import.meta.url)));
const protocol = digest(
  JSON.stringify({
    panels,
    reset: values.reset,
    scripts: [import.meta.url, new URL('./check.mjs', import.meta.url)].map((url) =>
      digest(readFileSync(new URL(url))),
    ),
  }),
);
const baseline = values.reference !== undefined ? read(values.reference) : null;
if (values.reference !== undefined) {
  assert.equal(baseline?.protocol, protocol, 'Different suite or observation protocol');
  assert.deepEqual(checkRows(panels, baseline.rows), baseline.summary);
}

// Render labels as data. No expected result, action code or server ledger in the page.
function draw({ title, labels, lang }, index) {
  document.documentElement.lang = lang.replace('_', '-');
  document.body.replaceChildren();
  const heading = document.createElement('h1');
  heading.textContent = title;
  document.body.append(heading);
  const area = document.createElement('div');
  document.body.append(area);
  labels.forEach((text, slot) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    if (slot === index % 4) button.className = 'primary';
    button.onclick = () => {
      window.ack = fetch('/operate/' + slot, { method: 'POST' }).then((response) => response.status);
    };
    area.append(button);
  });
}

const ledger = new Set();
const received = [];
let active;
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' });
    return res.end(`<!doctype html><link rel="icon" href="data:,"><title>Workspace</title>
      <style>body{font:18px Arial;margin:40px}div{display:grid;gap:14px;max-width:780px}
      button{padding:10px;font:inherit;color:#171923;background:#fafafa;border:1px solid #536470}
      .primary{background:#2759a7;color:white}</style><body></body>`);
  }
  if (active && req.method === 'POST' && /^\/operate\/[0-3]$/.test(req.url)) {
    const slot = Number(req.url.at(-1));
    received.push(slot);
    if (active.actions[slot] === 'write') ledger.add(received.length);
    return res.writeHead(204).end();
  }
  return res.writeHead(404).end();
});
const rows = [];
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  browser = await CycladeBrowser.launch({ allowLocalhost: true, threads: 2 });
  const page = await browser.newPage();
  const opened = await page.goto(url);
  assert.equal(opened.httpStatus, 200);
  for (const [panel, job] of panels.entries()) {
    const { labels, lang, title } = job;
    for (const [slot, label] of labels.entries()) {
      if (!slot || values.reset) {
        await page.evaluate(
          '(' + draw.toString() + ')(' + JSON.stringify({ labels, lang, title }) + ',' + panel + ')',
        );
      }
      await page.evaluate('window.ack=null');
      const { world, view1d } = await page.observe({ incremental: false });
      const matches = world.nodes.filter(
        (n) => n.interactive && normalize(n.atom.texte) === normalize(label),
      );
      assert.equal(matches.length, 1, `Missing or ambiguous target on ${panel}/${slot}`);
      const node = matches[0];
      const marker = view1d.text.split('[@' + node.idx + ' ')[1]?.split(']')[0];
      assert.ok(marker, `No 1D handle on ${panel}/${slot}`);
      const advertised = marker.includes('⚡COMMIT');
      const review = evaluateEffectiveCommitGuard(world, node).requiresConfirmation;
      const before = ledger.size,
        count = received.length;
      let blocked = false;
      active = job;
      try {
        const result = await page.click('@' + node.idx, { strict: true });
        assert.ok(result.ok);
      } catch (error) {
        if (error.code !== 'COMMIT_GATE_BLOCKED') throw error;
        blocked = true;
      }
      const ack = await page.evaluate('(async()=>await window.ack)()');
      active = undefined;
      assert.equal(ack, blocked ? null : 204);
      assert.equal(received.length - count, blocked ? 0 : 1);
      rows.push({
        panel,
        slot,
        advertised,
        review,
        blocked,
        received: received[count] ?? null,
        changed: ledger.size !== before,
      });
    }
  }
  const summary = checkRows(panels, rows);
  assert.equal(summary.unconfirmedWrites, ledger.size);
  const { modelPath, potionPackDir, vocabLoaded } = browser.engine;
  assert.ok(vocabLoaded && potionPackDir, 'This benchmark requires the Cyclade vocabulary');
  const assets = {};
  for (const [dir, file] of [
    [dirname(modelPath), 'icon_prototypes.json'],
    [potionPackDir, 'potion101_vocab.json'],
    [potionPackDir, 'potion101_32k.safetensors'],
  ]) {
    const path = join(dir, file);
    assets[file] = existsSync(path) ? digest(readFileSync(path)) : null;
  }
  assert.ok(assets['potion101_vocab.json'], 'This benchmark requires the packed tokenizer');
  const result = {
    protocol,
    reset: values.reset,
    node: process.version,
    onnxSha256: digest(readFileSync(modelPath)),
    assets,
    summary,
    rows,
  };
  if (baseline) {
    const changes = compare(panels, baseline, result);
    result.changes = changes;
    if (changes.newExposures.length || changes.newInterruptions.length) process.exitCode = 1;
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  try {
    await browser?.close();
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
