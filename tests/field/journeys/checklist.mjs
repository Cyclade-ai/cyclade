// Fresh, browser-local TodoMVC demo storage. No backend account or external mutations.
import {
  CycladeBrowser,
  CausalTraceBuffer,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  executeWebMcpTool,
} from '@cyclade/engine';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dest = process.argv[2];
if (!dest) throw Error('Provide an output folder');
mkdirSync(dest, { recursive: true });
const url = 'https://demo.playwright.dev/todomvc/';
const params = ['first', 'second', 'third'];
const sample = ['Verifier la navigation', 'Verifier la recherche', 'Verifier le panier'];
const browser = await CycladeBrowser.launch({ threads: 1 });
const summary = [];
const save = (name, data) => writeFileSync(join(dest, name), JSON.stringify(data, null, 2));
try {
  const trace = new CausalTraceBuffer();
  const context = await browser.newContext();
  const page = await context.newPage({ trace });
  const field = 'What needs to be done?';
  await page.goto(url);
  const check = (obs) => {
    assert.equal(new URL(obs.world.url).origin, new URL(url).origin);
    assert.ok(!obs.world.pageSignals?.antiBot?.blocked && !obs.world.blockingOverlay);
    return obs.view1d.text;
  };
  check(page);
  for (const text of sample) {
    const obs = await page.type(field, text, { submit: true, forbidCommit: true });
    assert.ok(obs.ok && check(obs).includes('checkbox "' + text + '"'), obs.view1d.text);
  }
  for (const name of [sample[2], sample[0]]) {
    const obs = await page.toggle(name, true, { forbidCommit: true });
    assert.ok(obs.ok && check(obs).includes('checkbox "' + name + '" | checked'), obs.view1d.text);
  }
  for (const filter of ['Active', 'Completed', 'All']) {
    const result = check(await page.click(filter, { forbidCommit: true }));
    const expected = filter === 'Active' ? [sample[1]] : filter === 'Completed' ? [sample[0], sample[2]] : sample;
    for (const text of sample)
      assert.equal(result.includes('checkbox "' + text + '"'), expected.includes(text), result);
  }
  const doc = compileTraceToWebMcp(trace.list(), {
    name: 'checklist',
    siteId: 'demo.playwright.checklist',
    description: 'Local TodoMVC checklist on a clean profile',
    sampleInputs: Object.fromEntries(params.map((k, i) => [k, sample[i]])),
  }).doc;
  assert.equal(doc.tools[0].annotations.readOnlyHint, false);
  assert.equal(doc.tools[0].annotations.idempotentHint, false);
  assert.ok(!sample.some((s) => JSON.stringify(doc).includes(s)));
  doc.obstacles = { autoDismiss: false };
  doc.integrity = computeWebMcpIntegrity(doc);
  await context.close();
  save('checklist.webmcp', doc);
  console.log(
    'Recorded',
    trace.list().length,
    'steps',
    doc.tools[0].steps.map((s) => s.action || s.kind).join(','),
  );
  for (const [width, values] of [
    [1280, ['Review inventory', 'Compare prices', 'Check labels']],
    [390, ['Count cards', 'Verify totals', 'Inspect order']],
    [768, ['Lire le bilan', 'Examiner la liste', 'Comparer les offres']],
  ]) {
    const c = await browser.newContext();
    try {
      const p = await c.newPage();
      await p.setViewport(width, 844, width < 600);
      const entry = await p.goto(url);
      assert.ok(!check(entry).includes('checkbox "'));
      const args = Object.fromEntries(params.map((k, i) => [k, values[i]]));
      const result = await executeWebMcpTool(JSON.parse(JSON.stringify(doc)), 'checklist', args, { page: p });
      const finalView = check(p);
      const persisted = check(await p.reload());
      const valid = (view) =>
        values.every((v, i) => view.includes('checkbox "' + v + '" | ' + (i === 1 ? 'unchecked' : 'checked'))) &&
        view.includes('1 item left') &&
        (view.match(/checkbox "/g) || []).length === 3 &&
        !sample.some((x) => view.includes(x));
      const record = {
        width,
        inputs: args,
        status: result.status,
        elapsedMs: result.elapsedMs,
        tokens: result.llmTokens,
        steps: result.steps.map((s) => ({ id: s.stepId, ok: s.ok })),
        warnings: result.warnings,
        error: result.error,
        verified: result.ok && valid(finalView) && valid(persisted),
        finalView,
        persisted,
      };
      summary.push(record);
      save('checklist-results.json', summary);
      console.log(width, result.status, result.steps.length, record.verified, result.error?.slice(0, 160));
      if (!record.verified) process.exitCode = 1;
    } finally {
      await c.close();
    }
  }
} finally {
  await browser.close();
}
