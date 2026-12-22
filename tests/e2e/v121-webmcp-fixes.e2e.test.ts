import * as assert from 'node:assert/strict';
import { once } from 'node:events';
import * as fs from 'node:fs';
import { createServer } from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { CausalTraceBuffer, CycladeBrowser } from '@cyclade/engine';
import {
  WebMcpRegistry,
  buildSemanticAnchorFromNode,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  executeWebMcpTool,
  type WebMcpSiteDocument,
} from '../../packages/engine/src/webmcp';

test('Cyclade v1.2.1 — Lot C WebMCP live Chromium E2E regressions', { timeout: 90_000 }, async (t) => {
  const requests: string[] = [];
  const clickedTickets: string[] = [];
  let rowActionLabel = 'Inspect';
  let ticketIds = ['TK-10', 'TK-100', 'TK-101', 'TK-102', 'TK-205'];

  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') return res.writeHead(204).end();
    requests.push(url.pathname + url.search);

    if (url.pathname === '/search') {
      const q = url.searchParams.get('q') ?? '';
      const sort = url.searchParams.get('sort') ?? '';
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
      return res.end(`<!doctype html><meta charset="utf-8"><style>
        body{font:16px Arial;margin:32px}
        .card{display:block;margin:8px 0;padding:8px 12px;border:1px solid #ccc;text-decoration:none;color:#111}
      </style>
      <main>
        <h1>Catalog Results</h1>
        <p id="meta">Query=${q} Sort=${sort}</p>
        <a class="card" href="/p/1">${q || 'All'} Pro 14</a>
        <a class="card" href="/p/2">${q || 'All'} Air 13</a>
      </main>`);
    }

    if (url.pathname === '/tickets') {
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
      return res.end(`<!doctype html><meta charset="utf-8"><style>
        body{font:16px Arial;margin:28px}
        table{border-collapse:collapse;width:640px}
        th,td{padding:8px 14px;border:1px solid #ccc;text-align:left}
        a.row-act{display:inline-block;padding:6px 12px;border:1px solid #334155;border-radius:4px;text-decoration:none;color:#0f172a;background:#f8fafc}
      </style>
      <main>
        <h1>Ticket Queue</h1>
        <table>
          <thead><tr><th>Ticket</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            ${ticketIds
              .map(
                (id) =>
                  `<tr><td>${id}</td><td>Open</td><td><a class="row-act" href="/ticket/${id}">${rowActionLabel}</a></td></tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </main>`);
    }

    if (url.pathname.startsWith('/ticket/')) {
      const id = url.pathname.slice('/ticket/'.length);
      clickedTickets.push(id);
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
      return res.end(`<!doctype html><meta charset="utf-8"><main><h1>Ticket ${id}</h1><p>Opened ${id}</p></main>`);
    }

    if (url.pathname === '/delivery') {
      res.writeHead(200, { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' });
      return res.end(`<!doctype html><meta charset="utf-8"><style>
        body{font:16px Arial;margin:32px}
        fieldset{border:1px solid #cbd5e1;padding:16px;max-width:420px}
        label{display:block;margin:10px 0;cursor:pointer}
        button{margin-top:16px;padding:10px 18px;font:16px Arial}
      </style>
      <main>
        <h1>Shipping Options</h1>
        <fieldset>
          <legend>Delivery</legend>
          <label><input type="radio" name="delivery" value="standard" onchange="document.getElementById('continueBtn').disabled=false"> Standard delivery</label>
          <label><input type="radio" name="delivery" value="express" onchange="document.getElementById('continueBtn').disabled=false"> Express delivery</label>
        </fieldset>
        <button id="continueBtn" type="button" disabled onclick="document.getElementById('done').textContent='Continued'">Continue</button>
        <p id="done">Pending</p>
      </main>`);
    }

    res.writeHead(404).end('Not found');
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const origin = `http://127.0.0.1:${addr.port}`;

  const browser = await CycladeBrowser.launch({ allowLocalhost: true, confirmCommit: false });
  t.after(() => browser.close());
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-v121-e2e-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  await t.test('P1-14: URL-template .webmcp fails closed on missing/blank inputSchema.required with 0 HTTP hits, passes with valid input', async () => {
    const page = await browser.newPage();
    t.after(() => page.close());

    const doc: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'local.v121.search',
      version: '1.0.0',
      title: 'Catalog',
      origins: [origin],
      tools: [
        {
          name: 'search_catalog',
          description: 'Search catalog via URL template',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              sort: { type: 'string' },
            },
            required: ['query'],
          },
          entry: { kind: 'url', url: `${origin}/search?q={{input.query}}&sort={{input.sort}}` },
          steps: [
            {
              id: 's_extract',
              kind: 'extract',
              fields: {
                items: {
                  sources: [{ kind: 'semantic', roleGroup: 'NAV_LINK', all: true, region: 'MAIN' }],
                  parseAs: 'array',
                },
              },
            },
          ],
        },
      ],
    };
    doc.integrity = computeWebMcpIntegrity(doc);

    requests.length = 0;
    const missing = await executeWebMcpTool(doc, 'search_catalog', {}, { page, allowLocalhost: true });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 'error');
    assert.match(missing.error ?? '', /Missing required input: query/);
    assert.deepEqual(requests, [], 'Missing required input must NOT send any HTTP request');

    const blank = await executeWebMcpTool(doc, 'search_catalog', { query: '   ' }, { page, allowLocalhost: true });
    assert.equal(blank.ok, false);
    assert.equal(blank.status, 'error');
    assert.match(blank.error ?? '', /Missing required input: query/);
    assert.deepEqual(requests, [], 'Blank required input must NOT send any HTTP request');

    const ok = await executeWebMcpTool(doc, 'search_catalog', { query: 'laptop' }, { page, allowLocalhost: true });
    assert.equal(ok.ok, true, ok.error);
    assert.equal(ok.status, 'ok');
    assert.equal(ok.llmTokens, 0);
    assert.deepEqual(requests, ['/search?q=laptop&sort=']);
    assert.ok(Array.isArray(ok.outputs.items) && ok.outputs.items.length >= 2);
  });

  await t.test('P1-13a: SAME_ROW live-handle patch healed on TK-102 replays cleanly on sibling row TK-205 and stays fail-closed on TK-999', async () => {
    const trace = new CausalTraceBuffer();
    const page = await browser.newPage({ trace });
    t.after(() => page.close());

    rowActionLabel = 'Inspect';
    ticketIds = ['TK-10', 'TK-100', 'TK-101', 'TK-102', 'TK-205'];
    clickedTickets.length = 0;

    const findRowLink = (world: Awaited<ReturnType<typeof page.observe>>['world'], ticketId: string) => {
      const idCell = world.nodes.find((n) => n.atom.texte.trim() === ticketId && n.atom.tableCell);
      assert.ok(idCell?.atom.tableCell, `Expected table cell for ${ticketId}`);
      const rowId = idCell.atom.tableCell.row;
      const link = world.nodes.find((n) => n.atom.tableCell?.row === rowId && n.atom.tag === 'A');
      assert.ok(link, `Expected <a> action link in ${ticketId} row`);
      return link;
    };

    const obs = await page.goto(`${origin}/tickets`);
    const tk101Node = findRowLink(obs.world, 'TK-101');
    await page.click(tk101Node.idx);
    assert.deepEqual(clickedTickets, ['TK-101']);

    const compiled = compileTraceToWebMcp(trace.list(), {
      name: 'open_ticket',
      description: 'Open a ticket row',
      siteId: 'local.v121.tickets',
      sampleInputs: { id: 'TK-101' },
    });
    const clickStep = compiled.doc.tools[0].steps.find((s) => s.kind === 'act' && s.action === 'click');
    assert.ok(clickStep && clickStep.kind === 'act' && clickStep.anchor);
    assert.deepEqual(clickStep.anchor.relativeTo, {
      relation: 'SAME_ROW',
      column: 'Ticket',
      containsDynamic: '{{input.id}}',
    });

    // Inject stale causalEffect on original doc to reproduce the exact #493 WM-4 compounding bug
    clickStep.anchor.causalEffect = 'OPEN_OVERLAY';
    compiled.doc.integrity = computeWebMcpIntegrity(compiled.doc);

    const reg = new WebMcpRegistry({
      webmcpDir: path.join(tmpDir, 'webmcp'),
      overlaysDir: path.join(tmpDir, 'overlays'),
    });
    const savedDoc = reg.saveSite(compiled.doc).doc;

    // UI drift: rename all row actions Inspect -> Open Record
    rowActionLabel = 'Open Record';
    clickedTickets.length = 0;
    const drift = await executeWebMcpTool(savedDoc, 'open_ticket', { id: 'TK-102' }, { page, allowLocalhost: true });
    assert.equal(drift.ok, false);
    assert.equal(drift.status, 'needs_heal');
    assert.equal(drift.healRequest?.cause, 'control_changed');
    assert.ok(drift.healRequest?.patchKey);

    // Live-handle heal on row 4 (TK-102), explicitly stamping role40='ACTION_BUTTON' and omitting causalEffect
    const view = await page.observe();
    const tk102Link = findRowLink(view.world, 'TK-102');
    const livePatch = buildSemanticAnchorFromNode(view.world, tk102Link.idx);
    livePatch.role40 = 'ACTION_BUTTON';
    delete livePatch.causalEffect;
    const overlay = reg.saveAnchorPatch(savedDoc.id, drift.healRequest.patchKey, livePatch);

    // Replay with the SAME overlay across healed row TK-102 AND sibling rows TK-205 & TK-10
    for (const id of ['TK-102', 'TK-205', 'TK-10']) {
      clickedTickets.length = 0;
      const run = await executeWebMcpTool(savedDoc, 'open_ticket', { id }, {
        page,
        allowLocalhost: true,
        patchOverlay: overlay,
      });
      assert.equal(run.ok, true, `Healed replay failed on ${id}: ${run.status} / ${run.error}`);
      assert.equal(run.llmTokens, 0);
      assert.deepEqual(clickedTickets, [id]);
    }

    // Missing row TK-999 MUST still fail closed with row_missing
    clickedTickets.length = 0;
    const missing = await executeWebMcpTool(savedDoc, 'open_ticket', { id: 'TK-999' }, {
      page,
      allowLocalhost: true,
      patchOverlay: overlay,
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 'needs_heal');
    assert.equal(missing.healRequest?.cause, 'row_missing');
    assert.deepEqual(clickedTickets, []);
  });

  await t.test('P1-13b & P2: literal WEBMCP_SPEC.md radio example resolves unambiguously & step.commit=true blocks with STEP_COMMIT', async () => {
    const page = await browser.newPage();
    t.after(() => page.close());

    const radioDoc: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'local.v121.delivery',
      version: '1.0.0',
      title: 'Delivery Spec Example',
      origins: [origin],
      tools: [
        {
          name: 'pick_standard',
          description: 'Literal docs/WEBMCP_SPEC.md:187-198 radio controlChange step',
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'url', url: `${origin}/delivery` },
          steps: [
            {
              id: 'delivery',
              kind: 'act',
              action: 'click',
              anchor: { label: 'Standard delivery', roleHint: 'radio' },
              expect: {
                controlChange: { label: 'Continue', kind: 'STATE_UNLOCKED' },
                noValidationErrors: true,
              },
            },
          ],
        },
        {
          name: 'pick_and_commit',
          description: 'Pick Express delivery then commit-marked Continue button',
          annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'url', url: `${origin}/delivery` },
          steps: [
            {
              id: 'delivery',
              kind: 'act',
              action: 'click',
              anchor: { label: 'Express delivery', roleHint: 'radio' },
              expect: {
                controlChange: { label: 'Continue', kind: 'STATE_UNLOCKED' },
                noValidationErrors: true,
              },
            },
            {
              id: 'continue_commit',
              kind: 'act',
              action: 'click',
              anchor: { label: 'Continue', roleHint: 'button' },
              commit: true,
            },
          ],
        },
      ],
    };
    radioDoc.integrity = computeWebMcpIntegrity(radioDoc);

    // 1. Literal spec radio example resolves with margin >= 0.15 and satisfies STATE_UNLOCKED
    const stdRes = await executeWebMcpTool(radioDoc, 'pick_standard', {}, { page, allowLocalhost: true });
    assert.equal(stdRes.ok, true, `Literal spec radio failed: ${stdRes.status} / ${stdRes.error}`);
    assert.equal(stdRes.steps.length, 1);
    assert.ok((stdRes.steps[0].margin ?? 0) >= 0.15, `Expected margin >= 0.15, got ${stdRes.steps[0].margin}`);
    const checkedVal = await page.evaluate<string | null>(
      'document.querySelector("input[name=delivery]:checked")?.value ?? null',
    );
    assert.equal(checkedVal, 'standard');

    // 2. Express delivery resolves cleanly, then step.commit=true blocks "Continue" with STEP_COMMIT (never "safe")
    const commitRes = await executeWebMcpTool(radioDoc, 'pick_and_commit', {}, {
      page,
      allowLocalhost: true,
      confirmCommit: false,
    });
    assert.equal(commitRes.ok, false);
    assert.equal(commitRes.status, 'commit_gate_blocked');
    assert.equal(commitRes.commitGate?.reason, 'STEP_COMMIT');
    assert.match(commitRes.error ?? '', /STEP_COMMIT/);
    assert.doesNotMatch(commitRes.error ?? '', /\(safe\)/);
    const expressVal = await page.evaluate<string | null>(
      'document.querySelector("input[name=delivery]:checked")?.value ?? null',
    );
    assert.equal(expressVal, 'express');
  });
});
