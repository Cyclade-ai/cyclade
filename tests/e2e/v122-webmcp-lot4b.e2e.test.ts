/**
 * Cyclade v1.2.2 Step 9 (Lot 4B) — `.webmcp` Compilation & Extraction Reliability,
 * Shared `parseStrictLocalizedNumber` (`expr.ts` + `replay-extract.ts`), & Multi-Interpolated `flow.outputs`.
 */

import { describe, it, before, after } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import {
  CausalTraceBuffer,
  CycladeBrowser,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  evaluateCycladeExpr,
  executeWebMcpFlow,
  executeWebMcpTool,
  parseStrictLocalizedNumber,
  validateWebMcpDocument,
  type CycladeNode,
  type CycladeWorld,
  type WebMcpExtractStep,
  type WebMcpFlowDocument,
  type WebMcpReplayPage,
  type WebMcpSiteDocument,
} from '@cyclade/engine';
import { runExtractStep } from '../../packages/engine/src/webmcp/replay-extract';

let server: http.Server;
let origin = '';

function mkNode(
  idx: number,
  texte: string,
  opts: {
    role40?: CycladeNode['role40'];
    region8?: CycladeNode['region8'];
    docRect?: [number, number, number, number];
    href?: string;
    isNativeLink?: boolean;
    occluded?: boolean;
    opticallyInvisible?: boolean;
    scrollClippedOut?: boolean;
    zPlane?: number;
  } = {},
): CycladeNode {
  const rect = opts.docRect ?? [300, 100 + idx * 40, 200, 32];
  return {
    idx,
    role40: opts.role40 ?? 'CARD_LINK',
    roleConf: 0.95,
    region8: opts.region8 ?? 'MAIN_STAGE',
    causal8: 'NAVIGATE',
    pAction: 0.85,
    pCommitAction: 0.02,
    interactive: Boolean(opts.isNativeLink),
    salience: 0.8,
    isTarget: false,
    guard: {
      requiresConfirmation: false,
      isDisabled: false,
      reason: '',
      pCommitAction: 0.02,
      scene12: 'SEARCH_RESULTS',
    },
    atom: {
      idx,
      backendId: 2000 + idx,
      tag: opts.isNativeLink ? 'A' : 'SPAN',
      role: opts.isNativeLink ? 'link' : 'generic',
      roleAttr: '',
      isNativeButton: false,
      isNativeInput: false,
      isNativeLink: Boolean(opts.isNativeLink),
      inputType: '',
      href: opts.href ?? '',
      texte,
      interactive: Boolean(opts.isNativeLink),
      inViewport: true,
      occluded: Boolean(opts.occluded),
      opticallyInvisible: Boolean(opts.opticallyInvisible),
      scrollClippedOut: Boolean(opts.scrollClippedOut),
      fixedOrSticky: false,
      zPlane: opts.zPlane ?? 0,
      vpRect: rect,
      docRect: rect,
    },
  } as unknown as CycladeNode;
}

function mkWorld(
  nodes: CycladeNode[],
  extra: {
    url?: string;
    scrollY?: number;
    docHeight?: number;
    vpHeight?: number;
    lowOpacityBelowFold?: number;
    sameEntity?: Map<number, number[]>;
  } = {},
): CycladeWorld {
  const vpH = extra.vpHeight ?? 800;
  const docH = extra.docHeight ?? 800;
  return {
    url: extra.url ?? `${origin}/grid`,
    title: 'Test Catalog',
    scene12: 'SEARCH_RESULTS',
    blockingOverlay: false,
    nativeWebMcp: [],
    viewport: { width: 1280, height: vpH },
    scroll: { x: 0, y: extra.scrollY ?? 0, docWidth: 1280, docHeight: docH },
    security: {
      lowOpacityBelowFold: extra.lowOpacityBelowFold ?? 0,
    },
    nodes,
    perception: { numNodes: nodes.length, anchor128: new Float32Array(nodes.length * 128) },
    edges: {
      labeledBy: new Map(),
      headedBy: new Map(),
      sameEntity: extra.sameEntity ?? new Map(),
      sameRow: new Map(),
      controls: new Map(),
      describes: new Map(),
      enables: new Map(),
      valueOf: new Map(),
      all: [],
    },
    retina: {
      champ: {
        security: { lowOpacityBelowFold: extra.lowOpacityBelowFold ?? 0 },
        atoms: [],
      },
      graphe: { aretes: [] },
      liveProbe: null,
    },
    labelOf: (i: number) => nodes[i]?.atom.texte || '',
    outgoingEdges: () => [],
    incomingEdges: () => [],
  } as unknown as CycladeWorld;
}

function mkMockReplayPage(world: CycladeWorld, netJson: Array<{ url: string; data: unknown }> = []): WebMcpReplayPage {
  return {
    world,
    observe: async () => ({ world }),
    goto: async () => ({ world }),
    click: async () => ({ world }),
    type: async () => ({ world }),
    select: async () => ({ world }),
    toggle: async () => ({ world }),
    press: async () => ({ world }),
    scroll: async () => ({ world }),
    focusNode: async () => true,
    networkJson: () => netJson as never,
    callNativeWebMcp: async () => ({ ok: false }),
  };
}

describe('v1.2.2 Step 9 (Lot 4B) — WebMCP Compilation, Extraction, parseStrictLocalizedNumber & flow.outputs', { timeout: 120_000 }, () => {
  before(async () => {
    server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/seeds') {
        const q = (u.searchParams.get('q') || '').trim();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Graines Bio</title>
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; font-family: sans-serif; padding: 16px; }
            header { height: 48px; display: flex; gap: 16px; align-items: center; border-bottom: 1px solid #e2e8f0; }
            main { margin-top: 16px; }
            .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin-top: 16px; }
            .card { border: 1px solid #cbd5e1; padding: 12px; min-height: 240px; display: flex; flex-direction: column; justify-content: space-between; }
            .card a.title { font-size: 16px; font-weight: 600; color: #0f172a; text-decoration: none; display: block; margin-bottom: 8px; }
            .card .price { font-size: 18px; font-weight: 700; color: #166534; }
          </style></head><body>
            <header><a href="/">Accueil</a><a href="/contact">Contact</a></header>
            <main>
              <h1>Catalogue Semences${q ? ` — ${q}` : ''}</h1>
              <form action="/seeds" method="GET">
                <label for="q">Rechercher</label>
                <input id="q" name="q" type="search" value="${q.replace(/"/g, '&quot;')}" />
                <button type="submit">Rechercher</button>
              </form>
              <div class="grid">
                <article class="card"><a class="title" href="/p/1">Tomate Noire de Crimée Bio</a><span class="price">3,50 €</span></article>
                <article class="card"><a class="title" href="/p/2">Tomate Cœur de Bœuf Bio</a><span class="price">3,50 €</span></article>
                <article class="card"><a class="title" href="/p/3">Tomate Cerise Miel Bio</a><span class="price">4,20 €</span></article>
                <article class="card"><a class="title" href="/p/4">Tomate Saint-Pierre Bio</a><span class="price">3,50 €</span></article>
                <article class="card"><a class="title" href="/p/5">Tomate Ananas Bio</a><span class="price">3,90 €</span></article>
                <article class="card"><a class="title" href="/p/6">Tomate Green Zebra Bio</a><span class="price">3,50 €</span></article>
                <article class="card"><a class="title" href="/p/7">Tomate Cornue des Andes Bio</a><span class="price">4,10 €</span></article>
                <article class="card"><a class="title" href="/p/8">Tomate Rose de Berne Bio</a><span class="price">3,80 €</span></article>
                <article class="card"><a class="title" href="/p/9">Tomate Marmande Bio</a><span class="price">2,90 €</span></article>
                <article class="card"><a class="title" href="/p/10">Tomate Roma Bio</a><span class="price">3,10 €</span></article>
                <article class="card"><a class="title" href="/p/11">Tomate Brandywine Bio</a><span class="price">4,50 €</span></article>
                <article class="card"><a class="title" href="/p/12">Tomate Poire Jaune Bio</a><span class="price">3,30 €</span></article>
              </div>
            </main>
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
  });

  it('parseStrictLocalizedNumber matrix + expr.ts (num/min/max/sum/</>/sortBy) + replay-extract parseAs:number', () => {
    // Valid numbers & currencies (exact spec rules!)
    assert.equal(parseStrictLocalizedNumber('1.200 €'), 1200);
    assert.equal(parseStrictLocalizedNumber('1.899 €/L'), 1.899);
    assert.equal(parseStrictLocalizedNumber('1.200 €/kg'), 1.2);
    assert.equal(parseStrictLocalizedNumber('1.200 €/g'), 1.2);
    assert.equal(parseStrictLocalizedNumber('1.200 €/kWh'), 1.2);
    assert.equal(parseStrictLocalizedNumber('1.200 €/m'), 1.2);
    assert.equal(parseStrictLocalizedNumber('1.200 €/unit'), 1.2);
    assert.equal(parseStrictLocalizedNumber('1.250'), 1.25);
    assert.equal(parseStrictLocalizedNumber('0.500 €'), 0.5);
    assert.equal(parseStrictLocalizedNumber('12.500 CHF'), 12500);
    assert.equal(parseStrictLocalizedNumber('1.200 kr'), 1200);
    assert.equal(parseStrictLocalizedNumber('1.200 zł'), 1200);
    assert.equal(parseStrictLocalizedNumber('$1,200'), 1200);
    assert.equal(parseStrictLocalizedNumber('£1,500'), 1500);
    assert.equal(parseStrictLocalizedNumber('¥2,500'), 2500);
    assert.equal(parseStrictLocalizedNumber('1,200 USD'), 1200);
    assert.equal(parseStrictLocalizedNumber('1,250 €'), 1.25);
    assert.equal(parseStrictLocalizedNumber('0,500 $'), 0.5);
    assert.equal(parseStrictLocalizedNumber('8,00 €'), 8);
    assert.equal(parseStrictLocalizedNumber('$1,299.50'), 1299.5);
    assert.equal(parseStrictLocalizedNumber('1.299,50 €'), 1299.5);
    assert.equal(parseStrictLocalizedNumber('1 200,50 €'), 1200.5);
    assert.equal(parseStrictLocalizedNumber('1\u202f200,50\u00a0€'), 1200.5);
    assert.equal(parseStrictLocalizedNumber('-5,50 €'), -5.5);
    assert.equal(parseStrictLocalizedNumber('3.00 €'), 3);
    assert.equal(parseStrictLocalizedNumber('3,60 € TTC'), 3.6);
    assert.equal(parseStrictLocalizedNumber(42.5), 42.5);
    assert.equal(parseStrictLocalizedNumber(0), 0);

    // Strict rejections (anchored ^...$)
    for (const bad of [
      null,
      undefined,
      true,
      false,
      '',
      '   ',
      '2026-12-22',
      'Ref. 011',
      '0,50 g 3.00 €',
      '10-20 €',
      '10 - 20 €',
      '1.2.3',
      '22.12.2026',
      '$10 €',
      '-€-5',
      '10 20',
      'NaN',
      NaN,
      Infinity,
      {},
      [],
    ]) {
      assert.equal(parseStrictLocalizedNumber(bad), null, `Expected null for ${JSON.stringify(bad)}`);
    }

    // Wired into CycladeExpr: num(), min(), max(), sum(), <, <=, >, >=, sortBy()
    const scope = {
      prices: ['8,00 €', '3.00 €', '1.200 €', 'Ref. 011', '0,50 g 3.00 €'],
      items: [
        { name: 'Mid', price: '12,50 €' },
        { name: 'Cheap', price: '3,50 €' },
        { name: 'Expensive', price: '1.200 €' },
        { name: 'Quote', price: 'Sur devis' },
      ],
    };
    assert.equal(evaluateCycladeExpr('num("8,00 €")', scope), 8);
    assert.equal(evaluateCycladeExpr('"8,00 €" | num()', scope), 8);
    assert.equal(evaluateCycladeExpr('num("Ref. 011")', scope), null);
    assert.equal(evaluateCycladeExpr('num("1.899 €/L")', scope), 1.899);
    assert.equal(evaluateCycladeExpr('min(prices)', scope), 3);
    assert.equal(evaluateCycladeExpr('max(prices)', scope), 1200);
    assert.equal(evaluateCycladeExpr('sum(prices)', scope), 1211);
    assert.equal(evaluateCycladeExpr('"8,00 €" < "10,00 €"', scope), true);
    assert.equal(evaluateCycladeExpr('"1.200 €" >= 1200', scope), true);
    assert.equal(evaluateCycladeExpr('"Ref. 011" < 100', scope), false);
    assert.equal(evaluateCycladeExpr('null < 5', scope), false);
    const sorted = evaluateCycladeExpr('items | sortBy(x => x.price) | map(x => x.name)', scope);
    assert.deepEqual(sorted, ['Cheap', 'Mid', 'Expensive', 'Quote']);

    // Wired into replay-extract parseAs: 'number' (rejects "Ref. 011" and "0,50 g 3.00 €" instead of extracting 11 or 0.5!)
    const w = mkWorld([
      mkNode(0, 'Ref. 011', { role40: 'METRIC_VALUE' }),
      mkNode(1, '0,50 g 3.00 €', { role40: 'PROSE_BLOCK' }),
      mkNode(2, '1.299,50 €', { role40: 'PRICE_VALUE' }),
    ]);
    const extStep: WebMcpExtractStep = {
      id: 'ext_num',
      kind: 'extract',
      fields: {
        badRef: { sources: [{ kind: 'semantic', role40: 'METRIC_VALUE' }], parseAs: 'number' },
        badMulti: { sources: [{ kind: 'semantic', role40: 'PROSE_BLOCK' }], parseAs: 'number' },
        goodPrice: { sources: [{ kind: 'semantic', role40: 'PRICE_VALUE' }], parseAs: 'number' },
      },
    };
    const extRes = runExtractStep(extStep, w, mkMockReplayPage(w), {});
    assert.equal(extRes.outputs.badRef, null);
    assert.equal(extRes.outputs.badMulti, null);
    assert.equal(extRes.outputs.goodPrice, 1299.5);
  });

  it('flow.outputs supports multi-interpolated templates, native single-expr, and localized price math', async () => {
    const mkStubSite = (id: string): WebMcpSiteDocument => {
      const d: WebMcpSiteDocument = {
        $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
        specVersion: '1.0',
        kind: 'site',
        id,
        version: '1.0.0',
        title: id,
        origins: [origin],
        tools: [
          {
            name: 'lookup',
            description: 'Lookup',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
            entry: { kind: 'url', url: `${origin}/seeds` },
            steps: [],
          },
        ],
      };
      d.integrity = computeWebMcpIntegrity(d);
      return d;
    };
    const flowDoc: WebMcpFlowDocument = {
      $schema: 'https://cyclade.ai/schemas/webmcp/v1.json',
      specVersion: '1.0',
      kind: 'flow',
      id: 'local.multi_out',
      version: '1.0.0',
      name: 'Multi Output Flow',
      description: 'Tests multi-interpolated outputs and localized min/sum',
      uses: { a: { id: 'site.a' }, b: { id: 'site.b' } },
      bundledSites: { a: mkStubSite('site.a'), b: mkStubSite('site.b') },
      inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
      steps: [
        { id: 's1', kind: 'call', call: 'a.lookup', args: { q: '{{input.q}}' } },
        { id: 's2', kind: 'call', call: 'b.lookup', args: { q: '{{input.q}}' } },
      ],
      outputs: {
        summary: '{{steps.s1.store}} - {{steps.s2.store}} ({{min(steps.s1.prices)}} €)',
        cheapest: '{{min(steps.s1.prices)}}',
        total: 'sum(steps.s2.prices)',
        rawArr: '{{steps.s1.prices}}',
      },
    };
    flowDoc.integrity = computeWebMcpIntegrity(flowDoc);

    const res = await executeWebMcpFlow(
      flowDoc,
      { q: 'tomate' },
      {
        verifyIntegrity: true,
        callSiteTool: async (siteAlias) => ({
          ok: true,
          status: 'ok',
          speed: 2,
          siteId: `site.${siteAlias}`,
          toolName: 'lookup',
          outputs:
            siteAlias === 'a'
              ? { store: 'Biaugerme', prices: ['3,60 €', '8,00 €', '3.00 €'] }
              : { store: 'Sainte-Marthe', prices: ['1.200 €', '4,50 €'] },
          steps: [],
          elapsedMs: 1,
          llmTokens: 0,
          url: origin,
        }),
      },
    );
    assert.equal(res.ok, true, res.error);
    assert.equal(res.outputs.summary, 'Biaugerme - Sainte-Marthe (3 €)');
    assert.equal(res.outputs.cheapest, 3);
    assert.equal(res.outputs.total, 1204.5);
    assert.deepEqual(res.outputs.rawArr, ['3,60 €', '8,00 €', '3.00 €']);
  });

  it('Compilation: union outputKeys ∪ extractRoles ∪ extractFilters, inferred PRICE_VALUE/RATING_BADGE/HEADING_SECTION, semantic-before-amont, & explicitRole 0-match warning', () => {
    const baseTrace = [{ ts: 1, kind: 'goto' as const, url: `${origin}/seeds`, origin, succeeded: true }];

    // 1. extractRoles + extractFilters WITHOUT outputKeys still synthesizes extract step + semantic-first + 0-match warning!
    const wNoRatings = mkWorld([
      mkNode(0, 'Tomate Bio', { role40: 'CARD_LINK', isNativeLink: true, href: '/p/1' }),
      mkNode(1, '3,50 €', { role40: 'PRICE_VALUE' }),
    ]);
    const c1 = compileTraceToWebMcp(baseTrace, {
      name: 'roles_only',
      siteId: 'local.roles_only',
      description: 'Roles and filters without outputKeys',
      extractRoles: { ratings: 'RATING_BADGE' },
      extractFilters: { items: { hrefContains: '/p/', extract: 'card' } },
      lastWorld: wNoRatings,
    });
    const ext1 = c1.doc.tools[0].steps.find((s) => s.kind === 'extract') as WebMcpExtractStep | undefined;
    assert.ok(ext1, 'Extract step must be synthesized from extractRoles ∪ extractFilters even without outputKeys');
    assert.ok(ext1.fields.ratings && ext1.fields.items);
    assert.equal(ext1.fields.ratings.sources[0].kind, 'semantic', 'Explicit role must put semantic BEFORE amont');
    assert.equal(ext1.fields.items.sources[0].kind, 'semantic', 'Explicit filter must put semantic BEFORE amont');
    assert.equal(ext1.fields.items.sources[0].extract, 'card');
    assert.ok(
      (c1.warnings ?? []).some((w) => w.includes('ratings') && w.includes('RATING_BADGE') && w.includes('0 visible nodes')),
      `Expected compileWarning for 0-match explicitRole, got: ${JSON.stringify(c1.warnings)}`,
    );
    assert.equal(validateWebMcpDocument(c1.doc).valid, true, 'Card extract tool must pass schema validation');

    // 2. Auto-inference: PRICE_VALUE on price|prices|prix|tarif|cost|amount, RATING_BADGE on rating|note|score, HEADING_SECTION when 0 CARD_LINK & >= 2 HEADING_SECTION
    const wHeadings = mkWorld([
      mkNode(0, 'Séance 14h00', { role40: 'HEADING_SECTION' }),
      mkNode(1, 'Séance 18h30', { role40: 'HEADING_SECTION' }),
      mkNode(2, '8,50 €', { role40: 'PRICE_VALUE' }),
      mkNode(3, '9,50 €', { role40: 'PRICE_VALUE' }),
      mkNode(4, '4.8 / 5', { role40: 'RATING_BADGE' }),
    ]);
    const c2 = compileTraceToWebMcp(baseTrace, {
      name: 'infer_roles',
      siteId: 'local.infer_roles',
      description: 'Auto-infer semantic roles',
      outputKeys: ['seances', 'prix', 'tarif', 'amount', 'rating', 'score'],
      lastWorld: wHeadings,
    });
    const ext2 = c2.doc.tools[0].steps.find((s) => s.kind === 'extract') as WebMcpExtractStep;
    const semOf = (k: string) => ext2.fields[k].sources.find((s) => s.kind === 'semantic');
    assert.equal(semOf('seances')?.role40, 'HEADING_SECTION', '0 CARD_LINK + >=2 HEADING_SECTION must infer HEADING_SECTION');
    assert.equal(semOf('prix')?.role40, 'PRICE_VALUE');
    assert.equal(semOf('tarif')?.role40, 'PRICE_VALUE');
    assert.equal(semOf('amount')?.role40, 'PRICE_VALUE');
    assert.equal(semOf('rating')?.role40, 'RATING_BADGE');
    assert.equal(semOf('score')?.role40, 'RATING_BADGE');
  });

  it('Extraction: amont [] fallback, identical prices preserved, fake bare-price CARD_LINK filtered, Col-1 LEFT_RAIL recovery, single-result fallback, extract:card & 3 warnings', () => {
    // 1. 4-column grid (Col 1 in LEFT_RAIL, Cols 2-4 in MAIN_STAGE), identical prices, sidebar NAV_LINK ignored, fake bare-price CARD_LINK filtered
    const gridNodes: CycladeNode[] = [
      // Real sidebar nav link (MUST NOT be recovered into MAIN_CONTENT!)
      mkNode(0, 'Catégorie Légumes', { role40: 'NAV_LINK', region8: 'LEFT_RAIL', docRect: [20, 120, 180, 28], isNativeLink: true, href: '/cat/legumes' }),
      // Row 1: Col 1 in LEFT_RAIL + Cols 2..4 in MAIN_STAGE
      mkNode(1, 'Tomate Col 1', { role40: 'CARD_LINK', region8: 'LEFT_RAIL', docRect: [40, 200, 240, 40], isNativeLink: true, href: '/p/1' }),
      mkNode(2, '3,50 €', { role40: 'PRICE_VALUE', region8: 'LEFT_RAIL', docRect: [40, 260, 80, 24] }),
      mkNode(3, '4.9★', { role40: 'RATING_BADGE', region8: 'LEFT_RAIL', docRect: [140, 260, 60, 24] }),
      mkNode(4, 'Tomate Col 2', { role40: 'CARD_LINK', region8: 'MAIN_STAGE', docRect: [320, 200, 240, 40], isNativeLink: true, href: '/p/2' }),
      mkNode(5, '3,50 €', { role40: 'PRICE_VALUE', region8: 'MAIN_STAGE', docRect: [320, 260, 80, 24] }),
      mkNode(6, 'Tomate Col 3', { role40: 'CARD_LINK', region8: 'MAIN_STAGE', docRect: [600, 200, 240, 40], isNativeLink: true, href: '/p/3' }),
      mkNode(7, '4,20 €', { role40: 'PRICE_VALUE', region8: 'MAIN_STAGE', docRect: [600, 260, 80, 24] }),
      mkNode(8, 'Tomate Col 4', { role40: 'CARD_LINK', region8: 'MAIN_STAGE', docRect: [880, 200, 240, 40], isNativeLink: true, href: '/p/4' }),
      // Missing price on Col 4 to test parallel array length mismatch AND verify card 4 omits price (no Voronoi bleed)!
      // Fake non-link bare-price CARD_LINK (biaugerme.com regression!) + adversarial 50k-char ReDoS probe (< 50ms)
      mkNode(9, '3,60 € TTC', { role40: 'CARD_LINK', region8: 'MAIN_STAGE', docRect: [880, 260, 90, 24], isNativeLink: false }),
      mkNode(10, 'À partir de 4,50 €', { role40: 'CARD_LINK', region8: 'MAIN_STAGE', docRect: [880, 290, 90, 24], isNativeLink: false }),
    ];
    // ReDoS regression guard: 50,000 spaces on non-link CARD_LINK must complete in < 50ms
    const redosWorld = mkWorld([
      mkNode(0, `1${' '.repeat(50_000)}X`, { role40: 'CARD_LINK', region8: 'MAIN_STAGE', docRect: [320, 200, 240, 40], isNativeLink: false }),
    ]);
    const tRedos = Date.now();
    runExtractStep(
      { id: 'ext_redos', kind: 'extract', fields: { x: { sources: [{ kind: 'semantic', role40: 'CARD_LINK', all: true }], parseAs: 'array' } } },
      redosWorld,
      mkMockReplayPage(redosWorld),
      {},
    );
    assert.ok(Date.now() - tRedos < 100, 'isFakeBarePriceCardLink must be linear-time (no ReDoS)');
    const gridWorld = mkWorld(gridNodes, { scrollY: 0, vpHeight: 800, docHeight: 2200, lowOpacityBelowFold: 5 });
    // Passive network JSON returns EMPTY array `[]` for titles — must fall through to semantic!
    const mockPage = mkMockReplayPage(gridWorld, [{ url: `${origin}/api/items`, data: { titles: [] } }]);

    const stepGrid: WebMcpExtractStep = {
      id: 'ext_grid',
      kind: 'extract',
      fields: {
        titles: {
          sources: [
            { kind: 'amont', amontField: 'titles' },
            { kind: 'semantic', role40: 'CARD_LINK', region: 'MAIN_CONTENT', excludeRegions: ['TOP_BAR', 'BOTTOM_BAR'], all: true },
          ],
          parseAs: 'array',
        },
        prices: {
          sources: [{ kind: 'semantic', role40: 'PRICE_VALUE', region: 'MAIN_CONTENT', excludeRegions: ['TOP_BAR', 'BOTTOM_BAR'], all: true }],
          parseAs: 'array',
        },
        cards: {
          sources: [{ kind: 'semantic', role40: 'CARD_LINK', region: 'MAIN_CONTENT', excludeRegions: ['TOP_BAR', 'BOTTOM_BAR'], extract: 'card', all: true }],
          parseAs: 'array',
        },
        noLeftRail: {
          sources: [{ kind: 'semantic', role40: 'CARD_LINK', region: 'MAIN_CONTENT', excludeRegions: ['LEFT_RAIL'], all: true }],
          parseAs: 'array',
        },
      },
    };
    const gridRes = runExtractStep(stepGrid, gridWorld, mockPage, {});
    assert.deepEqual(gridRes.outputs.titles, ['Tomate Col 1', 'Tomate Col 2', 'Tomate Col 3', 'Tomate Col 4']);
    assert.deepEqual(gridRes.outputs.prices, ['3,50 €', '3,50 €', '4,20 €'], 'Identical prices MUST NOT be deduplicated away!');
    assert.deepEqual(gridRes.outputs.noLeftRail, ['Tomate Col 2', 'Tomate Col 3', 'Tomate Col 4'], 'Explicit excludeRegions:[LEFT_RAIL] must be honored');

    const cards = gridRes.outputs.cards as Array<Record<string, unknown>>;
    assert.equal(cards.length, 4);
    assert.equal(cards[0].text, 'Tomate Col 1');
    assert.equal(cards[0].price, '3,50 €');
    assert.equal(cards[0].priceNumber, 3.5);
    assert.equal(cards[0].rating, '4.9★');
    assert.equal(cards[1].price, '3,50 €');
    assert.equal(cards[2].price, '4,20 €');
    assert.equal(cards[3].price, undefined, 'Card 4 has no PRICE_VALUE and must not steal Card 3 price');

    // Verify all 3 explicit warnings fired!
    assert.ok(
      gridRes.extractWarnings.some((w) => /Parallel array length mismatch/i.test(w)),
      `Expected parallel array mismatch warning, got: ${JSON.stringify(gridRes.extractWarnings)}`,
    );
    assert.ok(
      gridRes.extractWarnings.some((w) => /lowOpacityBelowFold/i.test(w)),
      `Expected lowOpacityBelowFold warning, got: ${JSON.stringify(gridRes.extractWarnings)}`,
    );
    assert.ok(
      gridRes.extractWarnings.some((w) => /unscrolled multi-screen page/i.test(w)),
      `Expected unscrolled multi-screen warning, got: ${JSON.stringify(gridRes.extractWarnings)}`,
    );

    // 2. Single-result fallback: 0 CARD_LINK, 1 NAV_LINK co-located with unique PRICE_VALUE
    const singleWorld = mkWorld([
      mkNode(0, 'Accueil', { role40: 'NAV_LINK', region8: 'TOP_BAR', docRect: [20, 10, 80, 24], isNativeLink: true, href: '/' }),
      mkNode(1, 'Graine Rare Unique', { role40: 'NAV_LINK', region8: 'MAIN_STAGE', docRect: [320, 220, 220, 32], isNativeLink: true, href: '/p/rare' }),
      mkNode(2, '6,90 €', { role40: 'PRICE_VALUE', region8: 'MAIN_STAGE', docRect: [320, 270, 80, 24] }),
    ]);
    const singleStep: WebMcpExtractStep = {
      id: 'ext_single',
      kind: 'extract',
      fields: {
        items: {
          sources: [{ kind: 'semantic', role40: 'CARD_LINK', region: 'MAIN_CONTENT', extract: 'card', all: true }],
          parseAs: 'array',
        },
      },
    };
    const singleRes = runExtractStep(singleStep, singleWorld, mkMockReplayPage(singleWorld), {});
    const singleCards = singleRes.outputs.items as Array<Record<string, unknown>>;
    assert.equal(singleCards.length, 1);
    assert.equal(singleCards[0].text, 'Graine Rare Unique');
    assert.equal(singleCards[0].price, '6,90 €');
    assert.equal(singleCards[0].priceNumber, 6.9);
  });

  it('Live Chromium E2E: 4-col seed catalog with identical prices, extract:card, unscrolled multi-screen warning, & flow multi-output', async () => {
    const browser = await CycladeBrowser.launch({ headless: true, allowLocalhost: true });
    try {
      const trace = new CausalTraceBuffer();
      const page = await browser.newPage({ trace });
      await page.goto(`${origin}/seeds`);
      await page.type('Rechercher', 'Tomate');
      await page.click('Rechercher');

      const compiled = compileTraceToWebMcp(trace.list(), {
        name: 'search_seeds_cards',
        siteId: 'local.seeds4col',
        description: 'Search 4-col seed catalog',
        sampleInputs: { q: 'Tomate' },
        extractRoles: {
          titles: 'CARD_LINK',
          prices: 'PRICE_VALUE',
          cards: 'CARD_LINK',
        },
        extractFilters: {
          cards: { extract: 'card' },
        },
        lastWorld: page.world ?? undefined,
      });

      const extStep = compiled.doc.tools[0].steps.find((s) => s.kind === 'extract') as WebMcpExtractStep;
      assert.ok(extStep, 'Expected synthesized extract step');
      assert.equal(extStep.fields.cards.sources[0].extract, 'card');
      assert.equal(validateWebMcpDocument(compiled.doc).valid, true);

      const replay = await executeWebMcpTool(compiled.doc, 'search_seeds_cards', { q: 'Tomate' }, { page, allowLocalhost: true });
      assert.equal(replay.ok, true, replay.error);

      const titles = replay.outputs.titles as string[];
      const prices = replay.outputs.prices as string[];
      const cards = replay.outputs.cards as Array<Record<string, unknown>>;
      assert.ok(Array.isArray(titles) && titles.length >= 4, `Expected >= 4 titles (4-col row 1), got ${JSON.stringify(titles)}`);
      assert.ok(
        titles.some((t) => t.includes('Noire de Crimée')),
        `Column-1 product ("Tomate Noire de Crimée Bio") must be captured in titles: ${JSON.stringify(titles)}`,
      );
      assert.ok(Array.isArray(prices) && prices.filter((p) => p.includes('3,50')).length >= 2, `Identical 3,50 € prices must NOT be deduplicated: ${JSON.stringify(prices)}`);
      assert.ok(Array.isArray(cards) && cards.length >= 4);
      const firstCard = cards.find((c) => String(c.text).includes('Noire de Crimée'));
      assert.ok(firstCard, 'Expected Column-1 card in extract:card output');
      assert.equal(firstCard.priceNumber, 3.5);
      // 12 tall cards (min-height: 240px x 3 rows) exceed the 720-800px viewport -> unscrolled multi-screen warning fires if screensBelow >= 0.5
      if (page.world && page.world.scroll.docHeight - page.world.viewport.height >= page.world.viewport.height * 0.5) {
        assert.ok(
          (replay.warnings ?? []).some((w) => /unscrolled multi-screen page/i.test(w)),
          `Expected unscrolled multi-screen warning on live 12-card catalog, got: ${JSON.stringify(replay.warnings)}`,
        );
      }
    } finally {
      await browser.close();
    }
  });
});
