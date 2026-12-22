/** Paired live observations on loopback. Includes new DOM captures and pixel audits. */
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser } from '@cyclade/engine';

const samples = 24;
const warmup = 4;
const server = createServer((req, res) => {
  const count = Number(req.url.slice(1));
  if (![6, 64, 120].includes(count)) { res.writeHead(204).end(); return; }
  const rows = Array.from({ length: count }, (_, i) =>
    `<tr><td>REF-${101 + i}</td><td>Paris</td><td>Pending</td><td><button>Open</button></td></tr>`).join('');
  res.end(`<!doctype html><meta charset="utf-8"><style>body{font:16px Arial}
    td{padding:5px 16px}button{padding:4px}</style>
    <h1>Orders</h1><label>Lookup <input type="search"></label><p id="sync">Value 100</p>
    <table><tr><th>Ticket</th><th>City</th><th>Status</th><th>Action</th></tr>${rows}</table>`);
});

function signature({ world, view1d }) {
  const hash = createHash('sha256');
  for (const [key, arr] of Object.entries(world.perception)) {
    if (ArrayBuffer.isView(arr)) hash.update(key).update(arr);
  }
  return hash.update(view1d.text).digest('hex');
}

function timings(values) {
  const sorted = values.slice().sort((x, y) => x - y);
  const at = p => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
  return { p50: at(0.5), p95: at(0.95) };
}

async function measure(page, incremental, scenario) {
  const wall = [], capture = [], inference = [], cpu = [], signatures = [];
  let nodes, reused = 0, neighbors = 0;
  for (let i = 0; i < warmup + samples; i++) {
    if (i === 0 || scenario !== 'stable') {
      const value = scenario === 'text' ? 100 + i : 100;
      const left = scenario === 'move' ? i * 3 : 0;
      await page.cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const label = document.querySelector('#sync');
          label.textContent = 'Value ${value}';
          label.style.transform = 'translateX(${left}px)';
        })()`,
      });
    }
    const usage = process.cpuUsage();
    const start = performance.now();
    const result = await page.observe({ incremental });
    const elapsed = performance.now() - start;
    const cost = process.cpuUsage(usage);
    if (i < warmup) continue;
    const w = result.world;
    nodes = w.nodes.length;
    assert.ok(w.retina.cropBatch?.numCrops, 'Missing screenshot crops');
    assert.equal(Boolean(w.perception.reused), incremental && scenario === 'stable');
    reused += Number(Boolean(w.perception.reused));
    neighbors += w.retina.graphe.reusedNeighborRows ?? 0;
    signatures.push(signature(result));
    wall.push(elapsed);
    capture.push(w.captureMs);
    inference.push(w.inferMs);
    cpu.push((cost.user + cost.system) / 1000);
  }
  return {
    signatures, nodes, reused, neighbors,
    wallMs: timings(wall), nodeCpuMs: timings(cpu),
    captureMs: timings(capture), modelMs: timings(inference),
  };
}

server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await CycladeBrowser.launch({ allowLocalhost: true });
  const page = await browser.newPage();
  const results = [];
  for (const size of [6, 64, 120]) {
    await page.goto('http://127.0.0.1:' + server.address().port + '/' + size);
    for (const scenario of ['stable', 'text', 'move']) {
      const pair = {};
      // Alternate order. Warm each variant after the mode switch.
      for (const inc of (results.length % 2 ? [true, false] : [false, true])) {
        pair[inc ? 'incremental' : 'full'] = await measure(page, inc, scenario);
      }
      assert.deepEqual(pair.incremental.signatures, pair.full.signatures, 'Model or view mismatch');
      delete pair.full.signatures;
      delete pair.incremental.signatures;
      if (scenario === 'move' && size >= 64) {
        assert.ok(pair.incremental.neighbors > 0 && pair.incremental.neighbors < samples * pair.incremental.nodes);
      }
      results.push({ scenario, ...pair });
    }
  }
  console.log(JSON.stringify({ date: new Date(), node: process.version, samples, warmup, results }, null, 2));
} finally {
  await browser?.close();
  server.close();
}
