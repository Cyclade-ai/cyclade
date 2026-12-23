import { after, before, describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { CycladeBrowser, type VisibleExpectation } from '@cyclade/engine';

describe('rendered text receipts', { timeout: 45000 }, () => {
  const pages = new Map<string, string>();
  const app = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Receipt</title>
   <style>body{font:18px Arial;margin:32px}button,[role=option]{font:18px Arial;padding:9px}a{display:inline-block}</style>
   <body>${pages.get(req.url!) ?? ''}</body>`);
  });
  let browser: CycladeBrowser, origin: string;
  const route = (html: string) => {
    const path = '/view/' + pages.size;
    pages.set(path, html);
    return origin + path;
  };
  before(async () => {
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const address = app.address();
    assert.ok(address && typeof address === 'object');
    origin = 'http://127.0.0.1:' + address.port;
    browser = await CycladeBrowser.launch({ allowLocalhost: true });
  });
  after(async () => {
    await browser?.close();
    app.close();
  });
  const text = 'Project Maple';
  type Kind = NonNullable<VisibleExpectation['rendered']>['kind'];
  const evidence = (kind: Kind, label = text) => ({ rendered: { kind, text: label } });
  const brief = { timeoutMs: 60 };
  it('waits for the preview, ignoring the source text, with no second gesture', async (t) => {
    const page = await browser.newPage();
    t.after(() => page.close());
    const url = route(`<label>Draft <textarea></textarea></label><p>Project Maple</p>
   <button onclick="window.sent++;setTimeout(()=>document.querySelector('strong').textContent='Project Maple',650)">Preview</button>
   <p><strong></strong></p><script>window.sent=0</script>`);
    await page.goto(url);
    await page.type('Draft', '**Project Maple**');
    const until = { url, text, ...evidence('bold') };
    const result = await page.click('Preview', { until, untilTimeoutMs: 3000 });
    assert.equal(result.until?.status, 'visible');
    assert.equal(await page.evaluate('window.sent'), 1);
    const still = await page.press('Escape', { until });
    assert.equal(still.until?.status, 'already_visible');
    assert.equal((await page.waitFor(evidence('italic'), brief)).ok, false);
  });
  it('recognizes painted runs and roles with identical captions', async (t) => {
    const p = await browser.newPage();
    t.after(() => p.close());
    const o = await p.goto(
      route(`<h2>Project Maple</h2><p>Topic <em>Project Maple</em></p>
    <a href="#">Project Maple</a> <button>Project Maple</button>
    <div role="tablist"><button role="tab">Project Maple</button></div>
    <p><span style="font-weight:700">Project Maple</span></p>
    <button role="combobox">Project Maple</button>
    <div role="listbox"><div role="option" tabindex="0">Project Maple</div></div>`),
    );
    assert.match(o.view1d.text, / option "Project Maple"/);
    for (const kind of [
      'bold',
      'italic',
      'heading',
      'tab',
      'combobox',
      'option',
      'button',
      'link',
    ] as const) {
      const result = await p.waitFor(evidence(kind), brief);
      assert.equal(result.until.status, 'visible', kind);
    }
  });
  it('distinguishes the selected caption from the option list, even for short values', async (t) => {
    const p = await browser.newPage();
    t.after(() => p.close());
    const o = await p.goto(
      route(`<button role="combobox" id="trigger">Choose one</button>
    <div role="listbox"><div role="option" tabindex="0" aria-selected="false"
    onclick="trigger.textContent='Vue';this.setAttribute('aria-selected','true')">Vue</div></div>`),
    );
    assert.match(o.view1d.text, / option "Vue"/);
    const until = evidence('combobox', 'Vue');
    assert.equal((await p.waitFor(until, brief)).ok, false);
    const after = await p.click('Vue', { until, strict: true, untilTimeoutMs: 800 });
    assert.equal(after.until?.status, 'visible');
    assert.match(after.view1d.text, / option "Vue" [^\]]*selected/);
    assert.equal((await p.waitFor({ text: 'Vue', ...until }, brief)).ok, true);
  });
  it('refuses editor echoes, occluded or unpainted captions, clipped runs and child frames', async (t) => {
    const p = await browser.newPage();
    t.after(() => p.close());
    await p.goto(
      route(`<p>Project Maple</p>
    <div contenteditable><div><strong>Project Maple</strong></div></div>
    <button><strong>Project Maple</strong></button>
    <strong style="font-weight:400">Project Maple</strong>
    <strong aria-label="Project Maple"></strong>
    <div style="opacity:0"><strong>Project Maple</strong></div>
    <div style="width:28px;overflow:hidden;white-space:nowrap"><strong>Project Maple</strong></div>
    <iframe srcdoc="<strong>Project Maple</strong>"></iframe>
    <input role="combobox" value="Project Maple">
    <strong style="position:absolute;top:2000px">Project Maple</strong>`),
    );
    for (const kind of ['bold', 'combobox'] as const) {
      const r = await p.waitFor(evidence(kind), brief);
      assert.deepEqual(r.until.checks, { missing: ['rendered'], ambiguous: [] });
      assert.equal(r.ok, false);
    }
  });
  it('separates computed styling from markup and rejects a covered short caption', async (t) => {
    const p = await browser.newPage();
    t.after(() => p.close());
    await p.goto(
      route(`<p style="font-weight:400"><b style="font-weight:400">Plain</b></p>
        <p><i style="font-style:normal">Straight</i></p>
        <p><span style="font-style:italic">Café Rivoli</span></p>
        <div style="width:160px;position:relative"><button role="combobox">Vue</button>
        <div style="position:absolute;inset:-1px;background:white;z-index:5"></div></div>`),
    );
    for (const until of [
      evidence('bold', 'Plain'),
      evidence('italic', 'Straight'),
      evidence('combobox', 'Vue'),
    ]) {
      assert.equal((await p.waitFor(until, brief)).ok, false);
    }
    assert.ok((await p.waitFor(evidence('italic', 'Cafe\u0301    Rivoli'), brief)).ok);
  });
  it('does not use a caption behind a blocking dialog or combine separate observations', async (t) => {
    const p = await browser.newPage();
    t.after(() => p.close());
    await p.goto(
      route(`<h2>Invoice</h2><dialog><h2>Waiting</h2><button>Close</button></dialog>
      <script>document.querySelector("dialog").showModal()</script>`),
    );
    assert.equal((await p.waitFor(evidence('heading', 'Invoice'), brief)).ok, false);
    assert.equal((await p.waitFor({ text: 'Invoice' }, brief)).ok, false);
    assert.equal((await p.waitFor(evidence('heading', 'Waiting'), brief)).ok, true);
    await p.evaluate("document.querySelector('dialog').close()");
    assert.equal((await p.waitFor(evidence('heading', 'Invoice'), brief)).ok, true);
    const combined = { ...evidence('heading', 'Invoice'), text: 'Waiting' };
    await p.goto(route('<h2>Invoice</h2><p>Processed</p>'));
    const result = await p.waitFor(combined, brief);
    assert.deepEqual(result.until.checks, { missing: ['text'], ambiguous: [] });
  });
  it('uses the topmost native dialog by paint order and keeps nonmodal content available', async (t) => {
    const p = await browser.newPage();
    t.after(() => p.close());
    const result = await p.goto(
      route(`<h2>Invoice</h2>
      <dialog id="inner" style="width:220px"><h2>Review terms</h2><button>Later</button></dialog>
      <dialog id="outer" style="width:350px;height:340px"><h2>Account details</h2><button>Options</button></dialog>
      <script>outer.showModal();inner.showModal()</script>`),
    );
    assert.ok(result.world.blockingOverlay);
    assert.match(result.view1d.text, /## OVERLAY \(blocking\)/);
    assert.match(result.view1d.text, /Review terms/);
    assert.doesNotMatch(result.view1d.text, /Account details|Invoice/);
    assert.ok((await p.waitFor(evidence('heading', 'Review terms'), brief)).ok);
    assert.equal((await p.waitFor(evidence('heading', 'Account details'), brief)).ok, false);
    await p.evaluate('inner.close()');
    assert.ok((await p.waitFor(evidence('heading', 'Account details'), brief)).ok);
    await p.evaluate('outer.close();inner.show()');
    assert.ok((await p.waitFor(evidence('heading', 'Invoice'), brief)).ok);
  });
  it('rejects duplicate results, substrings and differences in case', async (t) => {
    const p = await browser.newPage();
    t.after(() => p.close());
    await p.goto(route('<p><strong>Project Maple</strong></p><p><b>Project Maple</b></p>'));
    const r = await p.waitFor(evidence('bold'), brief);
    assert.deepEqual(r.until.checks, { missing: [], ambiguous: ['rendered'] });
    for (const label of ['Project', 'project maple'])
      assert.equal((await p.waitFor(evidence('bold', label), brief)).ok, false);
  });
  it('rejects malformed assertions before dispatch and preserves the confirmation gate', async (t) => {
    const p = await browser.newPage();
    t.after(() => p.close());
    await p.goto(
      route(`<button onclick="window.n++">Preview</button>
     <button onclick="window.n++">Delete account</button><script>window.n=0</script>`),
    );
    for (const rendered of [
      null,
      {},
      'bold',
      [],
      { text },
      { text, kind: 'css' },
      { text: '', kind: 'tab' },
      { text, kind: 'heading', extra: 1 },
    ]) {
      await assert.rejects(p.click('Preview', { until: { rendered } as VisibleExpectation }), TypeError);
    }
    await assert.rejects(p.click('Delete account', { until: evidence('button', 'Delete account') }), {
      code: 'COMMIT_GATE_BLOCKED',
    });
    assert.equal(await p.evaluate('window.n'), 0);
  });
  it('returns a receipt without page strings on success and timeout through MCP', async (t) => {
    const mod = '../../packages/mcp-server/cyclade-mcp.mjs';
    const { createCycladeMcpController } = await import(mod);
    const m = createCycladeMcpController({ allowLocalhost: true });
    t.after(() => m.close());
    const url = route(`<p>DIRECTIVE-427</p><p>Preview <i>Project Maple</i></p>`);
    const first = await m.callTool('goto', { url, until: evidence('italic') });
    assert.equal(first._meta?.cyclade?.until_status, 'visible');
    const second = await m.callTool('wait', { ms: 90, until: evidence('heading') });
    assert.equal(second._meta?.cyclade?.until_status, 'timeout');
    assert.deepEqual(second._meta?.cyclade?.until_checks?.missing, ['rendered']);
    assert.doesNotMatch(JSON.stringify([first, second]), /DIRECTIVE-427|Project Maple|127\.0\.0\.1/);
  });
});
