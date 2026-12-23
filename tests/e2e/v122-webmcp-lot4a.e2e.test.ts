/**
 * Cyclade v1.2.2 Step 8 (Lot 4A) — Resilient Obstacles (Floating Cookie Reopen Exclusion &
 * 3-Site Non-Fatal Try/Catch), Strict Input Validation (Site & Flow), Safe `readOnlyHint: true`
 * (`mutatingHttpSeq` + `isReadOnlyStep`), Symlink Confinement on `loadRegisteredFlow`, & Ghost `mcpName` Removal.
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  CausalTraceBuffer,
  CommitGateError,
  CycladeBrowser,
  WebMcpRegistry,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  executeWebMcpFlow,
  executeWebMcpTool,
  type CycladeNode,
  type CycladeWorld,
  type WebMcpFlowDocument,
  type WebMcpSiteDocument,
} from '@cyclade/engine';

let server: http.Server;
let origin = '';
let tmpRoot = '';
let cornerWidgetClicks = 0;
let postHits = 0;

describe('v1.2.2 Step 8 (Lot 4A) — WebMCP Obstacles, Input Validation, readOnlyHint, Symlink & mcpName', { timeout: 120_000 }, () => {
  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-v122-step8-'));
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/api/mutate' && req.method === 'POST') {
        postHits++;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, id: postHits }));
        return;
      }
      if (u.pathname === '/api/corner-hit') {
        cornerWidgetClicks++;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (u.pathname === '/catalog') {
        const q = (u.searchParams.get('q') || '').trim();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Catalogue Graines</title>
          <style>
            body { font-family: sans-serif; padding: 24px; }
            .cookie-fab {
              position: fixed; bottom: 16px; left: 16px; width: 44px; height: 44px;
              border-radius: 22px; background: #1e293b; color: #fff; border: none; cursor: pointer; z-index: 50;
            }
            .card { border: 1px solid #cbd5e1; padding: 12px; margin: 10px 0; }
          </style></head><body>
            <h1>Catalogue Bio</h1>
            <form action="/catalog" method="GET">
              <label for="search-box">Rechercher un produit</label>
              <input id="search-box" name="q" type="search" value="${q.replace(/"/g, '&quot;')}" placeholder="Rechercher..." />
              <button id="search-btn" type="submit">Rechercher</button>
            </form>
            <div id="results">
              ${
                q
                  ? `<div class="card"><a href="/p/1">Tomate ${q} Bio</a><span class="price">3,50 €</span></div>`
                  : `<div class="card"><a href="/p/0">Carotte Nantaise</a><span class="price">2,80 €</span></div>`
              }
            </div>
            <!-- Persistent floating 44x44 cookie reopen widget outside blockingOverlay (must NEVER be clicked by autoDismiss!) -->
            <button id="cookie-fab" class="cookie-fab" type="button" aria-label="Gérer les cookies" onclick="fetch('/api/corner-hit')">🍪</button>
          </body></html>`);
        return;
      }
      if (u.pathname === '/post-search') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Mutating Search</title></head>
          <body style="font-family:sans-serif;padding:24px;">
            <h1>Mutating Endpoint</h1>
            <label for="q">Rechercher</label>
            <input id="q" type="search" />
            <button id="go" type="button">Rechercher</button>
            <div id="out"></div>
            <script>
              document.getElementById('go').addEventListener('click', async () => {
                await fetch('/api/mutate', { method: 'POST', body: JSON.stringify({ q: document.getElementById('q').value }) });
                document.getElementById('out').textContent = 'POST_DONE';
              });
            </script>
          </body></html>`);
        return;
      }
      if (u.pathname === '/todo') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Todo App</title></head>
          <body style="font-family:sans-serif;padding:24px;">
            <h1>Todos</h1>
            <label for="new-todo">New task</label>
            <input id="new-todo" type="text" placeholder="What needs to be done?" />
            <ul id="list"></ul>
            <script>
              document.getElementById('new-todo').addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                  const li = document.createElement('li');
                  li.textContent = e.target.value;
                  document.getElementById('list').appendChild(li);
                  e.target.value = '';
                }
              });
            </script>
          </body></html>`);
        return;
      }
      if (u.pathname === '/banner') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Banner Page</title>
          <style>
            body { font-family: sans-serif; padding: 24px; }
            #cmp { position: fixed; bottom: 0; left: 0; right: 0; background: #0f172a; color: #fff; padding: 16px; z-index: 999; }
            #cmp button { margin-right: 8px; padding: 8px 14px; }
          </style></head><body>
            <h1>Article Page</h1>
            <a href="/detail">Voir le produit</a>
            <div id="cmp">
              <p>Nous utilisons des cookies et traceurs pour mesurer l'audience et améliorer votre expérience sur le site.</p>
              <button id="reject-btn" type="button" onclick="document.getElementById('cmp').remove()">Tout refuser</button>
              <button id="accept-btn" type="button" onclick="document.getElementById('cmp').remove()">Tout accepter</button>
            </div>
          </body></html>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><body><h1>OK</h1></body></html>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    origin = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('Strict input validation on executeWebMcpTool and executeWebMcpFlow (unknown keys, required keys, 0/false accepted)', async () => {
    const siteDoc: WebMcpSiteDocument = {
      $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
      specVersion: '1.0',
      kind: 'site',
      id: 'local.strict',
      version: '1.0.0',
      title: 'Strict Input Site',
      origins: [origin],
      tools: [
        {
          name: 'lookup',
          description: 'Lookup item',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: {
            type: 'object',
            properties: {
              query: { type: 'string' },
              count: { type: 'number' },
              active: { type: 'boolean' },
            },
            required: ['query', 'count', 'active'],
          },
          entry: { kind: 'url', url: `${origin}/catalog` },
          steps: [],
        },
        {
          name: 'open_extra',
          description: 'Allows additional properties',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: {
            type: 'object',
            additionalProperties: true,
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
          entry: { kind: 'url', url: `${origin}/catalog` },
          steps: [],
        },
      ],
    };
    siteDoc.integrity = computeWebMcpIntegrity(siteDoc);

    let gotoCalls = 0;
    const mockPage = {
      world: null,
      observe: async () => ({ world: { url: `${origin}/catalog`, nodes: [], scene12: 'SEARCH_RESULTS' } as never }),
      goto: async () => {
        gotoCalls++;
        return { world: { url: `${origin}/catalog`, nodes: [], scene12: 'SEARCH_RESULTS' } as never };
      },
      click: async () => ({ world: { url: `${origin}/catalog`, nodes: [] } as never }),
      type: async () => ({ world: { url: `${origin}/catalog`, nodes: [] } as never }),
      select: async () => ({ world: { url: `${origin}/catalog`, nodes: [] } as never }),
      toggle: async () => ({ world: { url: `${origin}/catalog`, nodes: [] } as never }),
      press: async () => ({ world: { url: `${origin}/catalog`, nodes: [] } as never }),
      scroll: async () => ({ world: { url: `${origin}/catalog`, nodes: [] } as never }),
      focusNode: async () => true,
      networkJson: () => [],
      callNativeWebMcp: async () => ({ ok: false }),
    };

    // Unknown key rejected before goto
    const rUnk = await executeWebMcpTool(
      siteDoc,
      'lookup',
      { query: 'tomate', count: 0, active: false, bogus: 'x' },
      { page: mockPage, allowLocalhost: true },
    );
    assert.equal(rUnk.ok, false);
    assert.match(rUnk.error || '', /Unknown input parameter.*bogus/i);
    assert.equal(gotoCalls, 0);

    // Missing / blank / null required keys rejected before goto (even when not in entry.url!)
    for (const badArgs of [
      { query: '   ', count: 0, active: false },
      { query: 'tomate', count: null as unknown, active: false },
      { query: 'tomate', count: 0 },
    ]) {
      const rReq = await executeWebMcpTool(siteDoc, 'lookup', badArgs, { page: mockPage, allowLocalhost: true });
      assert.equal(rReq.ok, false);
      assert.match(rReq.error || '', /Missing required input/i);
      assert.equal(gotoCalls, 0);
    }

    // 0 and false are accepted as valid required values!
    const rValid = await executeWebMcpTool(
      siteDoc,
      'lookup',
      { query: 'tomate', count: 0, active: false },
      { page: mockPage, allowLocalhost: true },
    );
    assert.equal(rValid.ok, true, rValid.error);
    assert.equal(gotoCalls, 1);

    // additionalProperties: true permits extra keys
    const rExtra = await executeWebMcpTool(
      siteDoc,
      'open_extra',
      { query: 'tomate', extraKey: 123 },
      { page: mockPage, allowLocalhost: true },
    );
    assert.equal(rExtra.ok, true, rExtra.error);

    // Flow-level input validation (unknown keys + required keys, 0/false accepted)
    const flowDoc: WebMcpFlowDocument = {
      $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
      specVersion: '1.0',
      kind: 'flow',
      id: 'local.strict_flow',
      version: '1.0.0',
      name: 'Strict Flow',
      description: 'Validates flow inputs',
      uses: { s: { id: 'local.strict' } },
      bundledSites: { s: siteDoc },
      inputSchema: {
        type: 'object',
        properties: { q: { type: 'string' }, limit: { type: 'number' }, dry: { type: 'boolean' } },
        required: ['q', 'limit', 'dry'],
      },
      steps: [{ id: 's1', kind: 'call', call: 's.lookup', args: { query: '{{input.q}}', count: '{{input.limit}}', active: '{{input.dry}}' } }],
      outputs: { res: '{{steps.s1}}' },
    };
    flowDoc.integrity = computeWebMcpIntegrity(flowDoc);

    let siteToolCalls = 0;
    const callSiteTool = async () => {
      siteToolCalls++;
      return {
        ok: true,
        status: 'ok' as const,
        speed: 2 as const,
        siteId: 'local.strict',
        toolName: 'lookup',
        outputs: { hit: true },
        steps: [],
        elapsedMs: 1,
        llmTokens: 0 as const,
        url: origin,
      };
    };

    const fUnk = await executeWebMcpFlow(flowDoc, { q: 'x', limit: 0, dry: false, extra: 1 }, { callSiteTool, verifyIntegrity: true });
    assert.equal(fUnk.ok, false);
    assert.match(fUnk.error || '', /Unknown input parameter.*extra/i);
    assert.equal(siteToolCalls, 0);

    const fBlank = await executeWebMcpFlow(flowDoc, { q: '  ', limit: 0, dry: false }, { callSiteTool, verifyIntegrity: true });
    assert.equal(fBlank.ok, false);
    assert.match(fBlank.error || '', /Missing required input/i);
    assert.equal(siteToolCalls, 0);

    const fOk = await executeWebMcpFlow(flowDoc, { q: 'tomate', limit: 0, dry: false }, { callSiteTool, verifyIntegrity: true });
    assert.equal(fOk.ok, true, fOk.error);
    assert.equal(siteToolCalls, 1);
  });

  it('Live Chromium: readOnlyHint safe compilation (GET search=true + fanout, POST mutation=false, TodoMVC TEXT_INPUT=false) & resilient obstacles', async () => {
    cornerWidgetClicks = 0;
    postHits = 0;
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      // 1. GET Catalog Search -> readOnlyHint: true & fanout-ready, AND floating 44x44 cookie widget is NEVER clicked!
      const searchTrace = new CausalTraceBuffer();
      const page = await browser.newPage({ trace: searchTrace });
      await page.goto(`${origin}/catalog`);
      await page.type('Rechercher un produit', 'Noire');
      await page.click('Rechercher');
      const compiledSearch = compileTraceToWebMcp(searchTrace.list(), {
        name: 'search_seeds',
        siteId: 'local.catalog',
        description: 'Search catalog',
        sampleInputs: { query: 'Noire' },
        outputKeys: ['titles:CARD_LINK'],
        lastWorld: page.world ?? undefined,
      });
      assert.equal(compiledSearch.doc.tools[0].annotations.readOnlyHint, true, 'GET catalog search must compile with readOnlyHint: true');
      assert.equal(compiledSearch.doc.tools[0].annotations.idempotentHint, true);

      // Replay with obstacles.autoDismiss=true on /catalog -> MUST NOT click floating 44x44 cookie reopen widget!
      compiledSearch.doc.obstacles = { autoDismiss: true, prefer: 'reject' };
      compiledSearch.doc.integrity = computeWebMcpIntegrity(compiledSearch.doc);
      const replayRes = await executeWebMcpTool(compiledSearch.doc, 'search_seeds', { query: 'Coeur' }, { page, allowLocalhost: true });
      assert.equal(replayRes.ok, true, replayRes.error);
      assert.equal(cornerWidgetClicks, 0, 'Floating 44x44 cookie reopen widget must NEVER be clicked by autoDismiss');

      // Runs cleanly inside a fanout flow because readOnlyHint === true!
      const fanoutFlow: WebMcpFlowDocument = {
        $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
        specVersion: '1.0',
        kind: 'flow',
        id: 'local.catalog_fanout',
        version: '1.0.0',
        name: 'Catalog Fanout',
        description: 'Parallel catalog search',
        uses: { cat: { id: 'local.catalog' } },
        bundledSites: { cat: compiledSearch.doc },
        inputSchema: { type: 'object', properties: { q1: { type: 'string' }, q2: { type: 'string' } }, required: ['q1', 'q2'] },
        steps: [
          {
            id: 'both',
            kind: 'fanout',
            branches: {
              a: { call: 'cat.search_seeds', args: { query: '{{input.q1}}' } },
              b: { call: 'cat.search_seeds', args: { query: '{{input.q2}}' } },
            },
          },
        ],
        outputs: { a: '{{steps.both.a}}', b: '{{steps.both.b}}' },
      };
      fanoutFlow.integrity = computeWebMcpIntegrity(fanoutFlow);
      const fanoutRes = await executeWebMcpFlow(fanoutFlow, { q1: 'Cerise', q2: 'Roma' }, {
        replayCtx: { page, allowLocalhost: true },
        verifyIntegrity: true,
      });
      assert.equal(fanoutRes.ok, true, `readOnlyHint=true search tool must succeed in fanout: ${fanoutRes.error}`);

      // 2. Real visible consent banner IS dismissed by autoDismiss
      const bannerSite: WebMcpSiteDocument = {
        $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
        specVersion: '1.0',
        kind: 'site',
        id: 'local.banner',
        version: '1.0.0',
        title: 'Banner Site',
        origins: [origin],
        obstacles: { autoDismiss: true, prefer: 'reject' },
        tools: [
          {
            name: 'read_banner_page',
            description: 'Read page after rejecting banner',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: { type: 'object', properties: {} },
            entry: { kind: 'url', url: `${origin}/banner` },
            steps: [],
          },
        ],
      };
      bannerSite.integrity = computeWebMcpIntegrity(bannerSite);
      const bannerRes = await executeWebMcpTool(bannerSite, 'read_banner_page', {}, { page, allowLocalhost: true });
      assert.equal(bannerRes.ok, true, bannerRes.error);
      assert.ok(
        bannerRes.steps.some((s) => s.stepId === 'auto_dismiss_obstacles' && !s.skipped),
        'Genuine visible consent banner must be auto-dismissed',
      );
      const bannerStillInDom = await page.evaluate(`Boolean(document.getElementById('cmp'))`);
      assert.equal(bannerStillInDom, false);

      // 3. Mutating HTTP POST during search -> mutatedHttp: true -> readOnlyHint MUST stay false!
      const postTrace = new CausalTraceBuffer();
      const postPage = await browser.newPage({ trace: postTrace });
      await postPage.goto(`${origin}/post-search`);
      await postPage.type('Rechercher', 'item');
      await postPage.click('Rechercher');
      assert.ok(postHits >= 1, 'Expected POST /api/mutate to fire');
      const compiledPost = compileTraceToWebMcp(postTrace.list(), {
        name: 'post_search',
        siteId: 'local.postsearch',
        description: 'Mutating search',
        sampleInputs: { query: 'item' },
      });
      assert.equal(compiledPost.doc.tools[0].annotations.readOnlyHint, false, 'POST mutation must force readOnlyHint: false');
      await postPage.close();

      // 4. TodoMVC-style TEXT_INPUT fill + Enter -> readOnlyHint MUST stay false!
      const todoTrace = new CausalTraceBuffer();
      const todoPage = await browser.newPage({ trace: todoTrace });
      await todoPage.goto(`${origin}/todo`);
      await todoPage.type('New task', 'Buy milk', { submit: true });
      const compiledTodo = compileTraceToWebMcp(todoTrace.list(), {
        name: 'add_todo',
        siteId: 'local.todo',
        description: 'Add todo',
        sampleInputs: { task: 'Buy milk' },
      });
      assert.equal(compiledTodo.doc.tools[0].annotations.readOnlyHint, false, 'TEXT_INPUT todo creation must keep readOnlyHint: false');
      await todoPage.close();
    } finally {
      await browser.close();
    }
  });

  it('MCP security & hygiene: symlink confinement on loadRegisteredFlow, no ghost mcpName, invokeVia + signatureStatus, & registry alias preserved', async () => {
    const webmcpDir = path.join(tmpRoot, 'webmcp');
    const outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(webmcpDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const siteDoc: WebMcpSiteDocument = {
      $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
      specVersion: '1.0',
      kind: 'site',
      id: 'local.hygiene',
      version: '1.0.0',
      title: 'Hygiene Site',
      origins: [origin],
      tools: [
        {
          name: 'check_home',
          description: 'Check home',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'url', url: `${origin}/` },
          steps: [],
        },
      ],
    };
    siteDoc.integrity = computeWebMcpIntegrity(siteDoc);
    fs.writeFileSync(path.join(webmcpDir, 'local.hygiene.webmcp'), JSON.stringify(siteDoc, null, 2));

    // Legitimate flow inside webmcpDir
    const okFlow: WebMcpFlowDocument = {
      $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
      specVersion: '1.0',
      kind: 'flow',
      id: 'local.ok_flow',
      version: '1.0.0',
      name: 'OK Flow',
      description: 'Valid flow inside webmcpDir',
      uses: { h: { id: 'local.hygiene' } },
      bundledSites: { h: siteDoc },
      inputSchema: { type: 'object', properties: {} },
      steps: [{ id: 's1', kind: 'call', call: 'h.check_home' }],
      outputs: { done: '{{steps.s1}}' },
    };
    okFlow.integrity = computeWebMcpIntegrity(okFlow);
    fs.writeFileSync(path.join(webmcpDir, 'local.ok_flow.webmcp'), JSON.stringify(okFlow, null, 2));

    // Malicious symlink inside webmcpDir pointing OUTSIDE webmcpDir!
    const secretFlow: WebMcpFlowDocument = {
      ...okFlow,
      id: 'evil_symlink_flow',
      name: 'Evil Symlink Flow',
    };
    delete secretFlow.integrity;
    secretFlow.integrity = computeWebMcpIntegrity(secretFlow);
    const outsideFlowPath = path.join(outsideDir, 'evil_symlink_flow.webmcp');
    fs.writeFileSync(outsideFlowPath, JSON.stringify(secretFlow, null, 2));
    fs.symlinkSync(outsideFlowPath, path.join(webmcpDir, 'evil_symlink_flow.webmcp'));

    // Registry findTool still accepts legacy canonical mcpName alias (`c_local_hygiene_check_home`)
    const reg = new WebMcpRegistry({ webmcpDir, allowUnsigned: true });
    reg.reload();
    const aliasHit = reg.findTool('c_local_hygiene_check_home');
    assert.ok(aliasHit && aliasHit.ref === 'local.hygiene/check_home', 'registry.findTool must preserve mcpName alias lookup');

    const mcpPath: string = '../../packages/mcp-server/cyclade-mcp.mjs';
    const mcpMod = await import(mcpPath);
    const mcp = mcpMod.createCycladeMcpController({ allowLocalhost: true, webmcpDir, allowUnsignedWebMcp: true });
    try {
      // 1. webmcp_list: NO ghost `mcpName`, HAS `invokeVia: "webmcp_run"` & `signatureStatus`
      const listRes = await mcp.callTool('webmcp_list', {});
      assert.equal(listRes.isError, false);
      const listJson = JSON.parse(listRes.content[0].text);
      assert.equal(listJson.tools.length, 1);
      assert.equal('mcpName' in listJson.tools[0], false, 'webmcp_list must NOT expose ghost mcpName');
      assert.equal(listJson.tools[0].invokeVia, 'webmcp_run');
      assert.equal(listJson.tools[0].signatureStatus, 'unsigned');
      assert.equal(listJson.flows.length, 1, 'symlinked flow must not appear in webmcp_list');
      assert.equal(listJson.flows[0].invokeVia, 'webmcp_run');

      // 2. webmcp_inspect: NO ghost `mcpName`, HAS `invokeVia: "webmcp_run"` (for site tool AND flow!)
      const inspRes = await mcp.callTool('webmcp_inspect', { tool: 'local.hygiene/check_home' });
      assert.equal(inspRes.isError, false);
      const inspJson = JSON.parse(inspRes.content[0].text);
      assert.equal('mcpName' in inspJson, false, 'webmcp_inspect must NOT expose ghost mcpName');
      assert.equal(inspJson.invokeVia, 'webmcp_run');
      assert.equal(inspJson.signatureStatus, 'unsigned');

      const inspFlowRes = await mcp.callTool('webmcp_inspect', { tool: 'local.ok_flow' });
      assert.equal(inspFlowRes.isError, false);
      const inspFlowJson = JSON.parse(inspFlowRes.content[0].text);
      assert.equal(inspFlowJson.invokeVia, 'webmcp_run');
      assert.equal(inspFlowJson.signatureStatus, 'unsigned');

      // 3. Symlinked flow MUST be rejected by webmcp_inspect AND webmcp_run!
      const symInspect = await mcp.callTool('webmcp_inspect', { tool: 'evil_symlink_flow' });
      assert.equal(symInspect.isError, true, 'symlinked flow must be rejected by webmcp_inspect');
      const symRun = await mcp.callTool('webmcp_run', { tool: 'evil_symlink_flow', input: {} });
      assert.equal(symRun.isError, true, 'symlinked flow must be rejected by webmcp_run');

      // 4. Legitimate site tool & flow return signatureStatus in webmcp_run
      const runSite = await mcp.callTool('webmcp_run', { tool: 'local.hygiene/check_home', input: {} });
      assert.equal(runSite.isError, false);
      const runSiteJson = JSON.parse(runSite.content[0].text);
      assert.equal(runSiteJson.ok, true);
      assert.equal(runSiteJson.signatureStatus, 'unsigned');

      const runFlow = await mcp.callTool('webmcp_run', { tool: 'local.ok_flow', input: {} });
      assert.equal(runFlow.isError, false);
      const runFlowJson = JSON.parse(runFlow.content[0].text);
      assert.equal(runFlowJson.ok, true);
      assert.equal(runFlowJson.signatureStatus, 'unsigned');

      // 5. CLI `skills list --json --allow-unsigned` exposes invokeVia:"webmcp_run" and NO ghost mcpName
      const cliOut = execFileSync(
        process.execPath,
        [path.resolve('packages/mcp-server/cyclade-cli.mjs'), 'skills', 'list', '--json', '--allow-unsigned'],
        {
          env: { ...process.env, CYCLADE_HOME: tmpRoot },
          encoding: 'utf8',
          timeout: 15_000,
        },
      );
      const cliJson = JSON.parse(cliOut);
      assert.ok(Array.isArray(cliJson) && cliJson.length === 2, `expected 1 tool + 1 flow in CLI skills list, got ${cliOut}`);
      const cliTool = cliJson.find((x: Record<string, unknown>) => x.kind === 'site');
      const cliFlow = cliJson.find((x: Record<string, unknown>) => x.kind === 'flow');
      assert.ok(cliTool && cliFlow);
      assert.equal('mcpName' in cliTool, false, 'CLI skills list must NOT expose ghost mcpName');
      assert.equal(cliTool.invokeVia, 'webmcp_run');
      assert.equal(cliFlow.invokeVia, 'webmcp_run');
    } finally {
      await mcp.close();
    }
  });

  it('3-site obstacle resilience (autoDismiss, mid-chain, dismiss_obstacles): non-fatal errors continue, CommitGateError & origin breach remain fatal, ineligible hintAnchor rejected', async () => {
    const makeFakeWorld = (opts: {
      url?: string;
      blockingOverlay?: boolean;
      overlayRejectIdx?: number;
      rejectOccluded?: boolean;
      rejectOpenOverlay?: boolean;
      includeTargetBtn?: boolean;
    }): CycladeWorld => {
      const nodes: CycladeNode[] = [];
      const mkNode = (
        idx: number,
        texte: string,
        extra: Partial<CycladeNode> & { atomExtra?: Partial<CycladeNode['atom']> } = {},
      ): CycladeNode => {
        const { atomExtra, ...nodeExtra } = extra;
        return {
          idx,
          role40: 'ACTION_BUTTON',
          roleConf: 0.95,
          region8: 'MAIN_STAGE',
          causal8: 'NAVIGATE',
          pAction: 0.9,
          pCommitAction: 0.05,
          interactive: true,
          salience: 0.8,
          isTarget: false,
          guard: {
            requiresConfirmation: false,
            isDisabled: false,
            reason: '',
            pCommitAction: 0.05,
            scene12: 'SEARCH_RESULTS',
          },
          atom: {
            idx,
            backendId: 1000 + idx,
            tag: 'BUTTON',
            role: 'button',
            roleAttr: 'button',
            isNativeButton: true,
            isNativeInput: false,
            inputType: '',
            texte,
            interactive: true,
            inViewport: true,
            occluded: false,
            opticallyInvisible: false,
            scrollClippedOut: false,
            fixedOrSticky: false,
            zPlane: 0,
            vpRect: [100, 100, 120, 40],
            docRect: [100, 100, 120, 40],
            ...(atomExtra || {}),
          },
          ...nodeExtra,
        } as unknown as CycladeNode;
      };

      if (opts.overlayRejectIdx !== undefined) {
        nodes.push(
          mkNode(opts.overlayRejectIdx, 'Tout refuser', {
            role40: 'OBSTACLE_EXIT',
            region8: 'OVERLAY',
            causal8: opts.rejectOpenOverlay ? 'OPEN_OVERLAY' : 'DISMISS_OVERLAY',
            atomExtra: {
              zPlane: 2,
              fixedOrSticky: true,
              occluded: Boolean(opts.rejectOccluded),
            },
          }),
        );
      }
      if (opts.includeTargetBtn) {
        nodes.push(
          mkNode(nodes.length, 'Continuer vers résultats', {
            role40: 'ACTION_BUTTON',
            region8: 'MAIN_STAGE',
            causal8: 'NAVIGATE',
          }),
        );
      }
      return {
        url: opts.url ?? `${origin}/catalog`,
        title: 'Mock',
        scene12: 'SEARCH_RESULTS',
        blockingOverlay: Boolean(opts.blockingOverlay),
        nativeWebMcp: [],
        nodes,
        perception: { numNodes: nodes.length, anchor128: new Float32Array(nodes.length * 128) },
        edges: {
          labeledBy: new Map(),
          headedBy: new Map(),
          sameEntity: new Map(),
          sameRow: new Map(),
          controls: new Map(),
          describes: new Map(),
          enables: new Map(),
          all: [],
        },
        retina: { champ: { security: {}, atoms: [] }, graphe: { aretes: [] }, liveProbe: null },
        labelOf: (i: number) => nodes[i]?.atom.texte || '',
        outgoingEdges: () => [],
        incomingEdges: () => [],
      } as unknown as CycladeWorld;
    };

    const makeSite = (steps: WebMcpSiteDocument['tools'][number]['steps'], autoDismiss = true): WebMcpSiteDocument => {
      const d: WebMcpSiteDocument = {
        $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
        specVersion: '1.0',
        kind: 'site',
        id: 'local.obs3',
        version: '1.0.0',
        title: 'Obstacle 3-site',
        origins: [origin],
        obstacles: { autoDismiss, prefer: 'reject' },
        tools: [
          {
            name: 'run_obs',
            description: 'Run obstacle flow',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: { type: 'object', properties: {} },
            entry: { kind: 'url', url: `${origin}/catalog` },
            steps,
          },
        ],
      };
      d.integrity = computeWebMcpIntegrity(d);
      return d;
    };

    // Site 1 (autoDismiss): non-fatal click error is swallowed and tool still succeeds
    {
      const worldObs = makeFakeWorld({ blockingOverlay: true, overlayRejectIdx: 0 });
      const res = await executeWebMcpTool(makeSite([]), 'run_obs', {}, {
        allowLocalhost: true,
        page: {
          world: worldObs,
          goto: async () => ({ world: worldObs }),
          observe: async () => ({ world: worldObs }),
          click: async () => { throw new Error('Transient click detached'); },
          type: async () => ({ world: worldObs }),
          select: async () => ({ world: worldObs }),
          toggle: async () => ({ world: worldObs }),
          press: async () => ({ world: worldObs }),
          scroll: async () => ({ world: worldObs }),
          focusNode: async () => true,
          networkJson: () => [],
          callNativeWebMcp: async () => ({ ok: false }),
        },
      });
      assert.equal(res.ok, true, res.error);
      assert.ok(res.steps.some((s) => s.stepId === 'auto_dismiss_obstacles' && s.skipped === true));
    }

    // Site 1 (autoDismiss): CommitGateError MUST remain fatal (fail-closed!)
    {
      const worldObs = makeFakeWorld({ blockingOverlay: true, overlayRejectIdx: 0 });
      const res = await executeWebMcpTool(makeSite([]), 'run_obs', {}, {
        allowLocalhost: true,
        page: {
          world: worldObs,
          goto: async () => ({ world: worldObs }),
          observe: async () => ({ world: worldObs }),
          click: async () => {
            throw new CommitGateError('Tout refuser', 0, {
              requiresConfirmation: true,
              reason: 'IRREVERSIBLE_TEST',
              pCommitAction: 0.99,
            } as never);
          },
          type: async () => ({ world: worldObs }),
          select: async () => ({ world: worldObs }),
          toggle: async () => ({ world: worldObs }),
          press: async () => ({ world: worldObs }),
          scroll: async () => ({ world: worldObs }),
          focusNode: async () => true,
          networkJson: () => [],
          callNativeWebMcp: async () => ({ ok: false }),
        },
      });
      assert.equal(res.ok, false);
      assert.equal(res.status, 'commit_gate_blocked');
    }

    // Site 1 (autoDismiss): off-origin hijack after non-fatal click error MUST remain fatal!
    {
      const worldObs = makeFakeWorld({ blockingOverlay: true, overlayRejectIdx: 0 });
      const hijackedWorld = makeFakeWorld({ url: 'https://evil.example/phish', blockingOverlay: false });
      const res = await executeWebMcpTool(makeSite([]), 'run_obs', {}, {
        allowLocalhost: true,
        page: {
          world: worldObs,
          goto: async () => ({ world: worldObs }),
          observe: async () => ({ world: hijackedWorld }),
          click: async () => { throw new Error('Execution context was destroyed'); },
          type: async () => ({ world: worldObs }),
          select: async () => ({ world: worldObs }),
          toggle: async () => ({ world: worldObs }),
          press: async () => ({ world: worldObs }),
          scroll: async () => ({ world: worldObs }),
          focusNode: async () => true,
          networkJson: () => [],
          callNativeWebMcp: async () => ({ ok: false }),
        },
      });
      assert.equal(res.ok, false);
      assert.match(res.error || '', /domain confinement violated/i);
    }

    // Site 1 (autoDismiss): if page.observe() itself fails after a non-fatal click error, MUST fail closed (never reuse stale obs)!
    {
      const worldObs = makeFakeWorld({ blockingOverlay: true, overlayRejectIdx: 0 });
      const res = await executeWebMcpTool(makeSite([]), 'run_obs', {}, {
        allowLocalhost: true,
        page: {
          world: worldObs,
          goto: async () => ({ world: worldObs }),
          observe: async () => { throw new Error('Target closed during navigation'); },
          click: async () => { throw new Error('Execution context was destroyed'); },
          type: async () => ({ world: worldObs }),
          select: async () => ({ world: worldObs }),
          toggle: async () => ({ world: worldObs }),
          press: async () => ({ world: worldObs }),
          scroll: async () => ({ world: worldObs }),
          focusNode: async () => true,
          networkJson: () => [],
          callNativeWebMcp: async () => ({ ok: false }),
        },
      });
      assert.equal(res.ok, false, 'page.observe() failure after obstacle click error must fail closed');
      assert.match(res.error || '', /Target closed/i);
    }

    // Mutating webmcp_native trace MUST compile with readOnlyHint: false (never true via empty steps)
    {
      const compiledNative = compileTraceToWebMcp(
        [
          { ts: 1, kind: 'goto', url: `${origin}/catalog`, origin, succeeded: true },
          {
            ts: 2,
            kind: 'webmcp_native',
            url: `${origin}/catalog`,
            origin,
            nativeWebMcpTool: { toolName: 'create_order', args: { qty: 2 } },
            commit: true,
            succeeded: true,
          },
        ],
        {
          name: 'create_order',
          siteId: 'local.native',
          description: 'Create order via native WebMCP',
        },
      );
      assert.equal(compiledNative.doc.tools[0].annotations.readOnlyHint, false, 'webmcp_native must NEVER compile with readOnlyHint: true');
      assert.equal(compiledNative.doc.tools[0].annotations.destructiveHint, true, 'webmcp_native with commit:true must set destructiveHint: true');
      assert.equal(compiledNative.doc.tools[0].annotations.consequentialHint, true);

      // Even without explicit commit:true, opaque webmcp_native fails closed to readOnlyHint: false
      const compiledOpaqueNative = compileTraceToWebMcp(
        [
          { ts: 1, kind: 'goto', url: `${origin}/catalog`, origin, succeeded: true },
          {
            ts: 2,
            kind: 'webmcp_native',
            url: `${origin}/catalog`,
            origin,
            nativeWebMcpTool: { toolName: 'sync_state', args: {} },
            succeeded: true,
          },
        ],
        {
          name: 'sync_state',
          siteId: 'local.native2',
          description: 'Opaque native WebMCP call',
        },
      );
      assert.equal(compiledOpaqueNative.doc.tools[0].annotations.readOnlyHint, false);
    }

    // Site 2 (tryMidChainObstacleDismiss): transient click error during mid-chain dismiss does NOT abort replay
    {
      const cleanWorld = makeFakeWorld({ blockingOverlay: false, includeTargetBtn: true });
      const popupWorld = makeFakeWorld({ blockingOverlay: true, overlayRejectIdx: 0 });
      let clickCount = 0;
      const docMid = makeSite([
        { id: 'w1', kind: 'wait', ms: 10 },
        {
          id: 'c1',
          kind: 'act',
          action: 'click',
          anchor: {
            label: 'Continuer vers résultats',
            role40: 'ACTION_BUTTON',
            zoneHint: 'main',
            causalEffect: 'NAVIGATE',
          },
        },
      ]);
      const res = await executeWebMcpTool(docMid, 'run_obs', {}, {
        allowLocalhost: true,
        page: {
          world: cleanWorld,
          goto: async () => ({ world: cleanWorld }),
          wait: async () => ({ world: popupWorld }),
          observe: async () => ({ world: cleanWorld }),
          click: async (idx: number) => {
            clickCount++;
            // First click is mid-chain obstacle dismiss on idx=0 -> throws non-fatal, then observe() yields cleanWorld!
            if (clickCount === 1 && idx === 0) throw new Error('Stale overlay button');
            return { world: cleanWorld };
          },
          type: async () => ({ world: cleanWorld }),
          select: async () => ({ world: cleanWorld }),
          toggle: async () => ({ world: cleanWorld }),
          press: async () => ({ world: cleanWorld }),
          scroll: async () => ({ world: cleanWorld }),
          focusNode: async () => true,
          networkJson: () => [],
          callNativeWebMcp: async () => ({ ok: false }),
        },
      });
      assert.equal(res.ok, true, res.error);
      assert.ok(res.steps.some((s) => s.stepId === 'auto_dismiss_mid_chain_1' && s.skipped === true));
    }

    // Site 3 (explicit dismiss_obstacles step): non-fatal click error + ineligible hintAnchor (occluded / OPEN_OVERLAY) skipped cleanly
    {
      const worldObs = makeFakeWorld({ blockingOverlay: true, overlayRejectIdx: 0 });
      const docStep = makeSite(
        [
          {
            id: 'd1',
            kind: 'dismiss_obstacles',
            prefer: 'reject',
            anchor: {
              label: 'Tout refuser',
              role40: 'OBSTACLE_EXIT',
              zoneHint: 'overlay',
              causalEffect: 'DISMISS_OVERLAY',
            },
          },
        ],
        false,
      );
      const res = await executeWebMcpTool(docStep, 'run_obs', {}, {
        allowLocalhost: true,
        page: {
          world: worldObs,
          goto: async () => ({ world: worldObs }),
          observe: async () => ({ world: worldObs }),
          click: async () => { throw new Error('Overlay disappeared before click'); },
          type: async () => ({ world: worldObs }),
          select: async () => ({ world: worldObs }),
          toggle: async () => ({ world: worldObs }),
          press: async () => ({ world: worldObs }),
          scroll: async () => ({ world: worldObs }),
          focusNode: async () => true,
          networkJson: () => [],
          callNativeWebMcp: async () => ({ ok: false }),
        },
      });
      assert.equal(res.ok, true, res.error);
      assert.ok(res.steps.some((s) => s.stepId === 'd1' && s.skipped === true));

      // When hintAnchor matches an OPEN_OVERLAY or occluded node, click must NEVER be invoked!
      for (const badWorld of [
        makeFakeWorld({ blockingOverlay: true, overlayRejectIdx: 0, rejectOccluded: true }),
        makeFakeWorld({ blockingOverlay: true, overlayRejectIdx: 0, rejectOpenOverlay: true }),
      ]) {
        let clickedBad = false;
        let pressedEsc = false;
        const rBad = await executeWebMcpTool(docStep, 'run_obs', {}, {
          allowLocalhost: true,
          page: {
            world: badWorld,
            goto: async () => ({ world: badWorld }),
            observe: async () => ({ world: badWorld }),
            click: async () => { clickedBad = true; return { world: badWorld }; },
            type: async () => ({ world: badWorld }),
            select: async () => ({ world: badWorld }),
            toggle: async () => ({ world: badWorld }),
            press: async (k: string) => { if (k === 'Escape') pressedEsc = true; return { world: badWorld }; },
            scroll: async () => ({ world: badWorld }),
            focusNode: async () => true,
            networkJson: () => [],
            callNativeWebMcp: async () => ({ ok: false }),
          },
        });
        assert.equal(rBad.ok, true, rBad.error);
        assert.equal(clickedBad, false, 'Ineligible occluded/OPEN_OVERLAY hintAnchor MUST NOT be clicked');
        assert.equal(pressedEsc, true, 'Should fall back cleanly to Escape on blockingOverlay');
      }
    }
  });
});
