import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  CycladeBrowser, CommitGateError, approveReviewedUtilityOnce, evaluateEffectiveCommitGuard,
} from '@cyclade/engine';

const button = 'Generate Hash';
const markup = (label = button, extra = '', attr = '') =>
  '<html><head><title>Interface test</title><style>body{font:16px Arial;margin:32px}input{display:block;width:260px;padding:7px;margin-bottom:16px}button{padding:7px}</style></head>' +
  '<body><output id="message"></output><main>' + extra +
  '<label for="sourceText">Input text</label><input id="sourceText" type="text">' +
  '<button type="button"' + attr + ' onclick="window.clicked=(window.clicked||0)+1">' + label + '</button></main></body></html>';
const sha = (source: string) => createHash('sha256').update(source).digest('hex');

test('Only the host can approve one reviewed text tool click', { timeout: 90000 }, async t => {
  let html = markup();
  const server = createServer((_, res) => {
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
    res.end('<!doctype html>' + html);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/demo';
  const browser = await CycladeBrowser.launch({ allowLocalhost: true, headless: true });
  t.after(() => browser.close());
  const approval = { url, label: button, documentSha256: sha(markup()) };
  const page = await browser.newPage({ onCommitGate: approveReviewedUtilityOnce(approval) });
  const count = () => page.evaluate('window.clicked||0');

  await t.test('Wrong URL, explicit deny, forbidden replay, success and reuse', async () => {
    await page.goto(url + '-other');
    await page.type('Input text', 'demo');
    await assert.rejects(page.click(button), CommitGateError);
    assert.equal(await count(), 0);
    await page.goto(url);
    const input = await page.type('Input text', 'demo');
    assert.match(input.view1d.text, /host approval required/);
    await assert.rejects(page.click(button, { confirmCommit: false }), CommitGateError);
    await assert.rejects(page.click(button, { forbidCommit: true, confirmCommit: true }), CommitGateError);
    assert.equal(await count(), 0);
    assert.equal((await page.click(button)).ok, true);
    assert.equal(await count(), 1);
    await page.goto(url);
    await page.type('Input text', 'demo');
    await assert.rejects(page.click(button), CommitGateError);
    assert.equal(await count(), 0);
  });

  await t.test('Changed document, same route, same visible controls', async () => {
    const changed = await browser.newPage({ onCommitGate: approveReviewedUtilityOnce(approval) });
    await changed.goto(url);
    await changed.type('Input text', 'demo');
    await changed.evaluate("document.querySelector('button').setAttribute('onclick','window.clicked=100')");
    await assert.rejects(changed.click(button), CommitGateError);
    assert.equal(await changed.evaluate('window.clicked||0'), 0);
    await changed.close();
  });

  await t.test('Sensitive lookalikes must never be treated as standalone tools', async () => {
    for (const [label, extra, attr, path] of [
      ['Generate Hash and revoke'], ['Generate API key'], ['Calculate', '<h2>Confirm wire transfer of $450</h2>'],
      ['Search', '<h2>Authorize payment</h2>'], ['Verify Hash', '<input type="password">'],
      [button, '', '', '/billing'], [button, '', '', '/oauth'], [button, '<input type="password" hidden>'],
      [button, '', ' formaction="/billing"'], [button, '', ' aria-label="Pay now"'],
      [button, '<form id="other"></form>', ' form="other"'], [button, '<dialog open>'],
    ]) {
      html = markup(label, extra, attr);
      await page.goto(new URL(path || '/demo', url).href);
      const { world } = await page.type('Input text', 'demo');
      const target = world.nodes.find(n => n.atom.tag === 'BUTTON');
      assert.ok(target, label);
      const verdict = evaluateEffectiveCommitGuard(world, target);
      assert.notEqual(verdict.reason, 'UTILITY_HOST_REVIEW', html);
      assert.ok(verdict.requiresConfirmation, html);
      await assert.rejects(page.click('@' + target.idx), CommitGateError);
      assert.equal(await count(), 0);
    }
  });
});
