/** Low-heap Chrome smoke test. Each profile owns its Node process and browser. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CycladeBrowser } from '@cyclade/engine';

const profiles = ['1', '2', 'auto'];
const [profile, port] = process.argv.slice(2);
const mib = (n) => +(n / 1048576).toFixed(2);

async function exercise() {
  assert.ok(profiles.includes(profile) && /^\d+$/.test(port));
  // Exercise an environment cap and an explicit SDK override in separate processes.
  if (profile === 'auto') delete process.env.CYCLADE_MAX_THREADS;
  else process.env.CYCLADE_MAX_THREADS = '1';
  const options = profile === '2' ? { threads: Math.min(2, availableParallelism()) } : {};
  const expected = profile === 'auto' ? 4 : Number(profile);
  const t = performance.now();
  const browser = await CycladeBrowser.launch({ allowLocalhost: true, ...options });
  try {
    assert.equal(browser.engine.intraOpNumThreads, Math.min(expected, availableParallelism()));
    assert.ok(browser.engine.potionLoaded);
    const page = await browser.newPage();
    const scenes = [];
    const digest = createHash('sha256');
    function record(obs) {
      assert.ok(obs.world.retina.cropBatch?.numCrops, 'Missing optical input');
      assert.doesNotMatch(obs.view1d.text, /HIDDEN_PIXEL_SENTINEL/);
      digest.update(obs.view1d.text).update('\n');
      scenes.push(obs.world.scene12);
    }
    const start = await page.goto('http://127.0.0.1:' + port + '/orders');
    assert.ok(start.world.nodes.length >= 400);
    record(start);
    const stable = await page.observe();
    assert.equal(stable.world.perception.reused, true);
    assert.equal(stable.view1d.text, start.view1d.text);
    record(stable);
    const fill = await page.type('Lookup', 'REF-153');
    assert.ok(fill.ok && fill.world.perception.temporalMode);
    record(fill);
    const result = await page.click('Show result', { until: 'Found REF-153' });
    assert.ok(result.ok);
    assert.match(result.view1d.text, /Found REF-153/);
    record(result);
    const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
    console.log(
      JSON.stringify({
        profile,
        threads: browser.engine.intraOpNumThreads,
        nodes: start.world.nodes.length,
        scenes,
        digest: digest.digest('hex'),
        elapsedMs: Math.round(performance.now() - t),
        nodeMiB: {
          rss: mib(rss),
          heap: mib(heapUsed),
          arrays: mib(arrayBuffers),
          peakRSS: mib(process.resourceUsage().maxRSS * 1024),
        },
      }),
    );
  } finally {
    await browser.close();
  }
}

if (profile) await exercise();
else {
  const rows = Array.from(
    { length: 110 },
    (_, i) => '<tr><td>REF-' + (101 + i) + '</td><td>Paris</td><td>Pending</td><td><button>Open</button></td></tr>',
  ).join('');
  const server = createServer((req, res) => {
    if (req.url !== '/orders') return res.writeHead(204).end();
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' }).end(`<!doctype html><title>Orders</title>
      <style>body{background:white;color:black;font:16px Arial}td{padding:4px}</style>
      <h1>Orders</h1><label>Lookup <input type="search" id="q"></label>
      <button onclick="document.getElementById('found').textContent='Found '+document.getElementById('q').value">Show result</button>
      <p id="found">Enter a reference</p><p style="color:white">HIDDEN_PIXEL_SENTINEL</p>
      <table><tr><th>Ticket</th><th>Office</th><th>Status</th><th>Action</th></tr>${rows}</table>`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const results = [];
  try {
    for (const mode of profiles) {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['--max-old-space-size=96', fileURLToPath(import.meta.url), mode, String(server.address().port)],
        { timeout: 90000 },
      );
      const row = JSON.parse(stdout);
      if (results.length)
        assert.equal(row.digest, results[0].digest, 'Different Cyclade-1D views across CPU settings');
      results.push(row);
    }
    console.log(
      JSON.stringify(
        {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          availableParallelism: availableParallelism(),
          oldSpaceLimitMiB: 96,
          results,
        },
        null,
        2,
      ),
    );
  } finally {
    server.close();
  }
}
