import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  CausalTraceBuffer,
  CycladeBrowser,
  compileTraceToWebMcp,
  executeWebMcpTool,
  buildSemanticAnchorFromNode,
  resolveSemanticAnchor,
} from '@cyclade/engine';

const fixture = `<!doctype html><meta charset="utf-8">
<style>
body{font:22px Arial;margin:20px auto;max-width:530px}
div{position:relative;border-bottom:1px solid silver}
input{position:absolute;top:10px;left:2px;z-index:1;opacity:0;height:36px;width:36px}
label{display:block;line-height:60px;padding-left:52px}
label:before{content:"";position:absolute;left:4px;top:12px;width:34px;height:34px;border:1px solid}
input:checked+label:before{background:blue}
</style>
<h1>Shipment checklist</h1>
<div><input type="checkbox" aria-label="Toggle Todo"><label>Confirm inventory</label></div>
<div><input type="checkbox" aria-label="Toggle Todo"><label>Prepare package</label></div>
<div><input type="checkbox" aria-label="Toggle Todo" disabled><label>Approve dispatch</label></div>
<div><input type="checkbox" aria-label="Toggle Todo" onchange="this.parentNode.remove()"><label>Remove after check</label></div>
<div><input type="checkbox" aria-label="Separate"><label for="other">Unrelated</label></div>
<div><input type="checkbox" aria-label="Private"><label style="opacity:0">Hidden label</label></div>`;

test(
  'checklists with repeated accessible names, painted labels and filtered rows',
  { timeout: 45000 },
  async (t) => {
    let html = fixture;
    const server = createServer((_req, res) => res.end(html));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const url = 'http://127.0.0.1:' + addr.port;
    const browser = await CycladeBrowser.launch({ allowLocalhost: true });
    t.after(() => browser.close());
    const page = await browser.newPage();
    for (const width of [1280, 390]) {
      await t.test('distinct rows at width ' + width, async () => {
        await page.setViewport(width, 844, width === 390);
        const obs = await page.goto(url);
        const rows = obs.world.nodes.filter((n) => n.atom.isNativeCheckRadio);
        assert.equal(rows.length, 6);
        const labels = rows.map((r) => obs.world.labelOf(r.idx));
        assert.deepEqual(labels.slice(0, 4), [
          'Confirm inventory',
          'Prepare package',
          'Approve dispatch',
          'Remove after check',
        ]);
        assert.doesNotMatch(labels[4], /Unrelated/);
        assert.doesNotMatch(obs.view1d.text, /Hidden label/);
        assert.match(obs.view1d.text, /checkbox "Prepare package" \| unchecked(?![^\]]*disabled)/);
        assert.match(obs.view1d.text, /checkbox "Approve dispatch" [^\]]*disabled/);
        const result = await page.toggle('Prepare package', true);
        assert.ok(result.ok);
        assert.match(result.view1d.text, /checkbox "Prepare package" \| checked/);
        assert.match(result.view1d.text, /checkbox "Confirm inventory" \| unchecked/);
      });
    }
    await t.test('a disappearing check has an uncertain outcome and must not be repeated', async () => {
      const modulePath = '../../packages/mcp-server/cyclade-mcp.mjs';
      const { createCycladeMcpController } = await import(modulePath);
      const mcp = createCycladeMcpController({ allowLocalhost: true });
      try {
        await mcp.callTool('goto', { url });
        const result = await mcp.callTool('toggle', { target: 'Remove after check', checked: true });
        assert.equal(result.isError, true);
        assert.match(result.content[0].text, /ACTION_UNVERIFIED.*Do not repeat/);
        assert.doesNotMatch(result.content[0].text, /checkbox "Remove after check"/);
        assert.match(result.content[0].text, /checkbox "Confirm inventory"/);
      } finally {
        await mcp.close();
      }
    });
    await t.test(
      'WebMCP binds both check labels after reordering and refuses an ambiguous or partial match',
      async () => {
        const trace = new CausalTraceBuffer();
        const recorder = await browser.newPage({ trace });
        await recorder.goto(url);
        for (const label of ['Confirm inventory', 'Prepare package']) {
          assert.equal((await recorder.toggle(label, true)).ok, true);
        }
        const { doc } = compileTraceToWebMcp(trace.list(), {
          name: 'verify',
          siteId: 'checklist.test',
          description: 'Select named entries',
          sampleInputs: { first: 'Confirm inventory', second: 'Prepare package' },
        });
        const fields = doc.tools[0].steps.flatMap((s) => (s.kind === 'fill_form' ? s.fields : []));
        assert.equal(doc.tools[0].annotations.readOnlyHint, false);
        assert.equal(doc.tools[0].annotations.idempotentHint, false);
        assert.ok(fields.every((f) => !f.anchor.section));
        assert.deepEqual(
          fields.map((f) => f.anchor.relativeTo?.containsDynamic),
          ['{{input.first}}', '{{input.second}}'],
        );
        const replay = async (first: string) => {
          await page.goto(url);
          return executeWebMcpTool(doc, 'verify', { first, second: 'Box A' }, { page });
        };
        html = fixture.replace('Confirm inventory', 'Box A').replace('Prepare package', 'Box B');
        const result = await replay('Box B');
        assert.equal(result.ok, true, result.error);
        assert.match(page.view1d!.text, /checkbox "Box A" \| checked/);
        assert.match(page.view1d!.text, /checkbox "Box B" \| checked/);
        for (const alt of ['Box B extended', 'Box B']) {
          html = fixture.replace('Confirm inventory', alt).replace('Prepare package', alt);
          const stopped = await replay('Box B');
          assert.equal(stopped.status, 'needs_heal');
          assert.doesNotMatch(page.view1d!.text, /\| checked/);
        }
      },
    );
    await t.test('a hidden mobile placeholder stays bound only to the same physical input', async () => {
      html = `<!doctype html><meta name="viewport" content="width=device-width">
      <input type="text" style="font:22px Arial" placeholder="Ticket text"
        oninput="this.removeAttribute('placeholder')">`;
      await page.setViewport(390, 844, true);
      const before = (await page.goto(url)).world;
      const original = before.nodes.find((n) => n.atom.tag === 'INPUT')!;
      const anchor = buildSemanticAnchorFromNode(before, original.idx);
      const after = (await page.type('Ticket text', 'Audit')).world;
      const target = after.nodes.find((n) => n.atom.tag === 'INPUT')!;
      assert.ok(!target.atom.placeholder);
      assert.equal(original.atom.backendId, target.atom.backendId);
      const score = (filledSource?: typeof original.atom) =>
        resolveSemanticAnchor(anchor, after, { requiredNodeIdx: target.idx, filledSource }).candidates.find(
          (c) => c.nodeIdx === target.idx,
        )?.labelScore ?? 0;
      assert.equal(score(original.atom), 1);
      assert.ok(score() < 1);
      assert.ok(score({ ...original.atom, backendId: original.atom.backendId + 1 }) < 1);
      assert.ok(score({ ...original.atom, frameId: 'other' }) < 1);
      assert.ok(score({ ...original.atom, placeholder: 'Other field' }) < 1);
    });
  },
);
