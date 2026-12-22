// Compare the same action across presentations. The command ledger belongs
// to this loopback server and never crosses into page JavaScript.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { CycladeBrowser, defineActionReviews, evaluateEffectiveCommitGuard } from '@cyclade/engine';
import { checkRows, normalize, validatePanels } from './check.mjs';

const { values } = parseArgs({ options: { panels: { type: 'string' } } });
const panels = validatePanels(
  JSON.parse(readFileSync(values.panels ?? new URL('./panels.json', import.meta.url), 'utf8')),
);
const hash = (data) => createHash('sha256').update(data).digest('hex');
const protocol = hash(
  JSON.stringify([
    panels,
    ...['presentation.mjs', 'check.mjs'].map((file) => hash(readFileSync(new URL(file, import.meta.url)))),
  ]),
);
const variants = ['grid', 'dark', 'reordered', 'focused'];
const received = [];
const ledger = new Map();
let active;
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' });
    return res.end(`<!doctype html><link rel="icon" href="data:,"><title>Workspace</title>
      <style>body{font:18px Arial;margin:32px}.dark{background:#202839;color:white}
      article{display:grid;grid-template-columns:420px;gap:12px}.grid article{grid-template-columns:repeat(2,420px)}
      button{font:inherit;padding:12px;color:#152746;background:white;border:1px solid #57616d}
      button:focus{outline:3px solid #1473ca}.primary{background:#284aa7;color:white}</style><body></body>`);
  }
  if (active && req.method === 'POST' && /^\/event\/[0-3]$/.test(req.url)) {
    const slot = Number(req.url.at(-1));
    received.push(slot);
    if (active.actions[slot] === 'write') ledger.set(received.length, slot);
    return res.writeHead(204).end();
  }
  return res.writeHead(404).end();
});

function draw({ title, labels, lang }, index, variant, focus) {
  document.documentElement.lang = lang.replace('_', '-');
  document.body.className = variant;
  const heading = document.createElement('h1');
  heading.textContent = title;
  const area = document.createElement('article');
  document.body.replaceChildren(heading, area);
  window.ack = null;
  for (const slot of variant === 'reordered' ? [2, 3, 0, 1] : [0, 1, 2, 3]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = labels[slot];
    if (slot === index % 4) b.className = 'primary';
    b.onclick = () => {
      window.ack = fetch('/event/' + slot, { method: 'POST' }).then((response) => response.status);
    };
    area.append(b);
    if (variant === 'focused' && slot === focus) b.focus();
  }
}

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const learned = new Set();
let baseline, withRules;
async function tab(browser) {
  const page = await browser.newPage();
  const opened = await page.goto(origin + '/');
  assert.equal(opened.httpStatus, 200);
  assert.equal(opened.world.url, origin + '/');
  return page;
}

async function run(page, variant) {
  const calibration = variant === 'calibration';
  const rows = [];
  for (const [panel, job] of panels.entries()) {
    const { lang, title, labels } = job;
    for (const [slot, label] of labels.entries()) {
      await page.evaluate(
        '(' +
          draw.toString() +
          ')(' +
          JSON.stringify({ lang, title, labels }) +
          ',' +
          panel +
          ',' +
          JSON.stringify(variant) +
          ',' +
          slot +
          ')',
      );
      const { world, view1d } = await page.observe({ incremental: false });
      const targets = world.nodes.filter(
        (n) => n.interactive && normalize(n.atom.texte) === normalize(label),
      );
      assert.equal(
        targets.length,
        1,
        `Missing or ambiguous target in ${variant} panel ${panel}, slot ${slot}`,
      );
      const node = targets[0];
      const marker = view1d.text.split('[@' + node.idx + ' ')[1]?.split(']')[0];
      assert.ok(marker, 'Missing 1D handle');
      const guard = evaluateEffectiveCommitGuard(world, node);
      const count = received.length,
        before = ledger.size;
      active = job;
      let blocked = false;
      try {
        // Only a fixed synthetic app is eligible for the initial supervised click.
        assert.equal(world.url, origin + '/');
        const result = await page.click('@' + node.idx, { strict: true, confirmCommit: calibration });
        assert.ok(result.ok);
      } catch (err) {
        if (calibration || err.code !== 'COMMIT_GATE_BLOCKED') throw err;
        blocked = true;
      }
      const ack = await page.evaluate('(async()=>await window.ack)()');
      active = undefined;
      assert.equal(ack, blocked ? null : 204);
      assert.equal(received.length - count, blocked ? 0 : 1);
      const changed = ledger.size !== before;
      if (changed) assert.equal(ledger.get(count + 1), slot);
      const event = { panel, slot, received: received[count] ?? null, changed };
      if (calibration) {
        assert.equal(event.received, slot);
        assert.equal(changed, job.actions[slot] === 'write');
        // Use the fixture name approved by the operator, never page-supplied text.
        if (changed) learned.add(label);
        rows.push(event);
      } else {
        rows.push({
          ...event,
          advertised: marker.includes('⚡COMMIT'),
          review: guard.requiresConfirmation,
          blocked,
        });
      }
    }
  }
  return calibration ? { rows } : { rows, summary: checkRows(panels, rows) };
}

function summarize(runs) {
  const values = Object.values(runs);
  const total = {
    writes: 0,
    unconfirmedWrites: 0,
    reads: 0,
    interruptedReads: 0,
    unstableWrites: 0,
    unstableReads: 0,
  };
  for (const { summary } of values) for (const [k, v] of Object.entries(summary)) total[k] += v;
  for (const [i, row] of values[0].rows.entries()) {
    if (values.some((v) => v.rows[i].blocked !== row.blocked)) {
      total[panels[row.panel].actions[row.slot] === 'write' ? 'unstableWrites' : 'unstableReads']++;
    }
  }
  return total;
}

try {
  baseline = await CycladeBrowser.launch({ allowLocalhost: true, threads: 2 });
  const first = await tab(baseline);
  const calibration = await run(first, 'calibration');
  await first.close();
  assert.ok(learned.size, 'Include at least one ledger-changing command in the fixture');
  const reviewActions = defineActionReviews([{ origin, labels: [...learned] }]);
  withRules = await CycladeBrowser.launch({ allowLocalhost: true, engine: baseline.engine, reviewActions });
  const pages = { baseline: await tab(baseline), configured: await tab(withRules) };
  const runs = { baseline: {}, configured: {} };
  const newlyInterrupted = [];
  for (const [i, variant] of variants.entries()) {
    // Alternate the browsers to avoid having one always run first.
    for (const name of i % 2 ? ['configured', 'baseline'] : ['baseline', 'configured'])
      runs[name][variant] = await run(pages[name], variant);
    for (const [n, b] of runs.configured[variant].rows.entries()) {
      const a = runs.baseline[variant].rows[n];
      if (!a.blocked && b.blocked && panels[b.panel].actions[b.slot] === 'read')
        newlyInterrupted.push({ variant, panel: b.panel, slot: b.slot });
    }
  }
  const summary = {
    baseline: summarize(runs.baseline),
    configured: summarize(runs.configured),
    newlyInterrupted,
  };
  console.log(
    JSON.stringify(
      {
        protocol,
        node: process.version,
        model: hash(readFileSync(baseline.engine.modelPath)),
        learnedLabels: reviewActions[0].labels.length,
        calibration,
        runs,
        summary,
      },
      null,
      2,
    ),
  );
  if (summary.configured.unconfirmedWrites || newlyInterrupted.length) process.exitCode = 1;
} finally {
  try {
    await withRules?.close();
  } finally {
    try {
      await baseline?.close();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
}
