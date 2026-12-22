// Read-only exercise against the unmodified Mozilla release and bundled 14-page PDF.
// Use the 1D view to select controls. Native IDs serve only as an independent
// oracle and to restrict host approvals to a single, verified local page turn.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CycladeBrowser } from '@cyclade/engine';

const source = process.argv[2] || process.env.CYCLADE_PDFJS_ZIP;
assert(source, 'Pass the path to the official pdfjs-6.5.438-dist.zip');
const bytes = readFileSync(source);
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  'fcbe9ba21d9911843e3502adc178a7f549a524a4055f887bedc942e5490c6ba1');
const temp = mkdtempSync(join(tmpdir(), 'cyclade-pdfjs-'));
const mime = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.pdf': 'application/pdf', '.svg': 'image/svg+xml', '.wasm': 'application/wasm',
  '.json': 'application/json', '.ftl': 'text/plain',
};
const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const file = resolve(temp, '.' + decodeURIComponent(url.pathname));
    const top = relative(temp, file).split(sep)[0];
    if (!['GET', 'HEAD'].includes(req.method) || !['web', 'build'].includes(top)) {
      res.writeHead(403).end();
      return;
    }
    const data = readFileSync(file);
    res.writeHead(200, {
      'content-type': mime[extname(file)] ?? 'application/octet-stream',
      'content-length': data.length,
    }).end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404).end();
  }
});

async function ready(page, expected) {
  for (let i = 0; i < 160; i++) {
    const ui = await page.evaluate(`(() => {
      const field = document.getElementById('pageNumber');
      const buttons = ['previous','next'].map(id => document.getElementById(id));
      return field && buttons.every(b => b && b.getBoundingClientRect().width) &&
        document.querySelector('.page[data-page-number="' + field.value + '"] canvas') ?
        [+field.value, +field.max, ...buttons.map(b => b.disabled)] : null;
    })()`);
    if (ui?.[0] === expected) {
      assert.deepEqual(ui, [expected, 14, expected === 1, expected === 14]);
      return;
    }
    await delay(100);
  }
  assert.fail('Expected rendered page ' + expected);
}

function arrows(obs, number) {
  const view = obs.view1d.text;
  const result = {};
  for (const [direction, glyph, disabled] of [['previous', 'up', number === 1], ['next', 'down', number === 14]]) {
    const matches = [...view.matchAll(/\[@(\d+) icon:~chevron-(up|down)\b([^\]]*)\]/gu)]
      .filter(m => m[2] === glyph);
    assert.equal(matches.length, 1, 'Expected exactly one visible ' + glyph + ' chevron');
    const [, id, , flags] = matches[0];
    assert.equal(flags.includes('disabled'), disabled);
    if (!disabled) assert(flags.includes('⚡COMMIT'), 'Missing host review');
    const node = obs.world.nodes[Number(id)];
    assert.equal(obs.world.labelOf(node.idx), '', 'Clipped caption reused as a label');
    assert(!node.atom.occluded && !node.atom.opticallyInvisible);
    assert.equal(!!node.atom.disabled, disabled);
    result[direction] = node;
  }
  return result;
}

async function turn(page, origin, obs, dir, number) {
  const node = arrows(obs, number)[dir];
  const handle = '@' + node.idx;
  await assert.rejects(page.click(handle, { strict: true }), /COMMIT_GATE\(UNNAMED_TOOLBAR_ACTION\)/);
  assert.equal(new URL(await page.evaluate('location.href')).origin, origin);
  await ready(page, number);
  const { root } = await page.cdp.send('DOM.getDocument', { depth: 0 });
  const { nodeId } = await page.cdp.send('DOM.querySelector', {
    nodeId: root.nodeId, selector: 'button[type=button]:enabled#' + dir,
  });
  const native = await page.cdp.send('DOM.describeNode', { nodeId });
  assert.equal(node.atom.backendId, native.node.backendNodeId);
  return page.click(handle, { strict: true, confirmCommit: true });
}

async function journey(browser, origin, width, route, kind) {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.setViewport(width, 910);
    const nav = await page.goto(origin + '/web/viewer.html#page=' + route[0] + '&zoom=page-width');
    assert(nav.ok && !nav.botChallenge);
    await ready(page, route[0]);
    await delay(400);
    let obs = await page.observe({ incremental: false });
    let changes = 0;
    for (let i = 1; i < route.length; i++) {
      const from = route[i - 1], to = route[i];
      const dir = to > from ? 'next' : 'previous';
      const before = arrows(obs, from);
      obs = kind === 'click' ? await turn(page, origin, obs, dir, from)
        : await page.press(dir === 'next' ? 'n' : 'p');
      assert(obs.ok);
      await ready(page, to);
      const after = arrows(obs, to);
      for (const id of ['previous', 'next']) {
        const a = before[id], b = after[id];
        assert.equal(a.atom.backendId, b.atom.backendId);
        const changed = !!a.atom.disabled !== !!b.atom.disabled;
        const expected = changed ? [b.atom.disabled ? 'STATE_LOCKED' : 'STATE_UNLOCKED'] : [];
        const events = (obs.world.controlChanges ?? []).filter(e => e.nodeIdx === b.idx).map(e => e.kind);
        assert.deepEqual(events, expected);
        const shown = [...obs.view1d.text.matchAll(/@(\d+):(STATE_(?:UNLOCKED|LOCKED))/gu)]
          .filter(m => Number(m[1]) === b.idx).map(m => m[2]);
        assert.deepEqual(shown, expected);
        changes += expected.length;
      }
    }
    assert.equal(changes, 2);
    console.log(width, kind, route.join('→'), changes, 'changes verified');
  } finally {
    await context.close();
  }
}

try {
  const archive = join(temp, 'dist.zip');
  writeFileSync(archive, bytes);
  if (process.platform === 'win32') execFileSync('tar.exe', ['-xf', archive, '-C', temp]);
  else execFileSync('unzip', ['-q', archive, '-d', temp]);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await CycladeBrowser.launch({
    threads: 2, allowLocalhost: true,
    httpPolicy: ({ url, method }) => new URL(url).origin === origin && ['GET', 'HEAD'].includes(method),
  });
  try {
    for (const width of [800, 1366]) {
      for (const route of [[1, 2, 3, 2, 1], [13, 14, 13, 12, 13]]) {
        for (const kind of ['click', 'keyboard']) await journey(browser, origin, width, route, kind);
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  server.close();
  rmSync(temp, { recursive: true, force: true });
}
