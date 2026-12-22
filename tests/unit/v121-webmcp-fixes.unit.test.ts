import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import ts from 'typescript';
import type { Cyclade1Causal8, Cyclade1Role40 } from '../../packages/engine/src/brain/cyclade1';
import {
  bindWebMcpAnchor,
  compileTraceToWebMcp,
  computeWebMcpIntegrity,
  executeWebMcpTool,
  resolveSemanticAnchor,
  type SemanticAnchor,
  type WebMcpReplayPage,
  type WebMcpSiteDocument,
} from '../../packages/engine/src/webmcp';
import { interpolateUrlTemplate } from '../../packages/engine/src/webmcp/replay-types';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

function makeUnitVec128(seed: number): number[] {
  const out = new Array<number>(128).fill(0);
  out[seed % 128] = 1;
  return out;
}

function makeTicketTableWorld(opts: {
  ids: string[];
  linkLabel: string;
  rowRoles?: Record<string, Cyclade1Role40>;
  rowCausals?: Record<string, Cyclade1Causal8>;
  rowVecs?: Record<string, number[]>;
  tag?: 'A' | 'BUTTON' | 'INPUT';
  duplicateControlInRow?: string;
}) {
  const nodes: ReturnType<typeof makeNode>[] = [];
  let idx = 0;
  // Header row (row 0)
  for (const [colIdx, text] of ['Ticket', 'Action'].entries()) {
    const x = 20 + colIdx * 200;
    nodes.push(
      makeNode(
        idx,
        makeBaseAtom(idx, {
          texte: text,
          tag: 'TH',
          docRect: [x, 40, 160, 28],
          tableCell: { table: 10, row: 0, cell: idx, x, y: 40, width: 180, columnHeader: true },
        }),
        { role40: 'TABLE_HEADER', region8: 'MAIN_STAGE' },
      ),
    );
    idx++;
  }

  for (let r = 0; r < opts.ids.length; r++) {
    const id = opts.ids[r];
    const rowNum = r + 1;
    const y = 40 + rowNum * 42;
    // Column 0: Ticket ID
    nodes.push(
      makeNode(
        idx,
        makeBaseAtom(idx, {
          texte: id,
          tag: 'TD',
          docRect: [20, y, 160, 28],
          tableCell: { table: 10, row: rowNum, cell: idx, x: 20, y, width: 180, columnHeader: false },
        }),
        { role40: 'TABLE_CELL', region8: 'MAIN_STAGE' },
      ),
    );
    idx++;

    // Column 1: Row Action control(s)
    const count = opts.duplicateControlInRow === id ? 2 : 1;
    for (let c = 0; c < count; c++) {
      const tag = opts.tag ?? 'A';
      const role40 = opts.rowRoles?.[id] ?? (tag === 'INPUT' ? 'TEXT_INPUT' : 'INLINE_LINK');
      const causal8 = opts.rowCausals?.[id] ?? 'NAVIGATE';
      const vec = opts.rowVecs?.[id];
      nodes.push(
        makeNode(
          idx,
          makeBaseAtom(idx, {
            texte: tag === 'INPUT' ? '' : opts.linkLabel,
            placeholder: tag === 'INPUT' ? opts.linkLabel : '',
            tag,
            isNativeLink: tag === 'A',
            isNativeButton: tag === 'BUTTON',
            isNativeInput: tag === 'INPUT',
            inputType: tag === 'INPUT' ? 'text' : '',
            docRect: [220 + c * 130, y, 120, 28],
            tableCell: { table: 10, row: rowNum, cell: idx, x: 220, y, width: 180, columnHeader: false },
          }),
          {
            role40,
            roleConf: 0.62,
            causal8,
            region8: 'MAIN_STAGE',
            interactive: true,
            ...(vec ? { anchor128: Float32Array.from(vec) } : {}),
          },
        ),
      );
      idx++;
    }
  }

  return makeSyntheticWorld(nodes, { url: 'http://127.0.0.1:41999/tickets', scene12: 'DASHBOARD_TABLE' });
}

function makeMockReplayPage(world: ReturnType<typeof makeSyntheticWorld>, gotoLog?: string[]): WebMcpReplayPage {
  let currentWorld = world;
  return {
    get world() {
      return currentWorld;
    },
    observe: async () => ({ world: currentWorld }),
    goto: async (url: string) => {
      gotoLog?.push(url);
      currentWorld = { ...currentWorld, url };
      return { world: currentWorld };
    },
    click: async () => ({ world: currentWorld, ok: true }),
    type: async () => ({ world: currentWorld, ok: true }),
    select: async () => ({ world: currentWorld, ok: true }),
    toggle: async () => ({ world: currentWorld, ok: true }),
    press: async () => ({ world: currentWorld, ok: true }),
    scroll: async () => ({ world: currentWorld }),
    focusNode: async () => true,
    networkJson: () => [],
    callNativeWebMcp: async () => ({ ok: false }),
  };
}

describe('Cyclade v1.2.1 — Lot C WebMCP root-cause fixes (unit)', () => {
  it('P1-15a: CycladePage is 100% assignable to WebMcpReplayPage under tsc --noEmit --exactOptionalPropertyTypes', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-v121-exactopt-'));
    const repoRoot = path.resolve(process.cwd());
    const pageSrc = path.join(repoRoot, 'packages', 'engine', 'src', 'browser', 'page');
    const webmcpSrc = path.join(repoRoot, 'packages', 'engine', 'src', 'webmcp', 'index');
    const replayTypesSrc = path.join(repoRoot, 'packages', 'engine', 'src', 'webmcp', 'replay-types.ts');
    try {
      const probePath = path.join(tmpDir, 'probe.ts');
      const negProbePath = path.join(tmpDir, 'neg-probe.ts');
      fs.writeFileSync(
        probePath,
        `import type { CycladePage } from ${JSON.stringify(pageSrc)};
import {
  executeWebMcpFlow,
  executeWebMcpTool,
  type WebMcpFlowDocument,
  type WebMcpReplayContext,
  type WebMcpReplayPage,
  type WebMcpSiteDocument,
} from ${JSON.stringify(webmcpSrc)};

export async function checkAssignability(
  page: CycladePage,
  doc: WebMcpSiteDocument,
  flow: WebMcpFlowDocument,
  maybeFlag?: boolean,
) {
  const replayPage: WebMcpReplayPage = page;
  const ctx: WebMcpReplayContext = { page: replayPage, allowLocalhost: maybeFlag, confirmCommit: maybeFlag };
  await executeWebMcpTool(doc, 'example_tool', {}, ctx);
  await executeWebMcpTool(doc, 'example_tool', {}, { page });
  await executeWebMcpFlow(flow, {}, { replayCtx: { page } });
}
`,
      );
      fs.writeFileSync(
        negProbePath,
        `import type { CycladePage } from ${JSON.stringify(pageSrc)};
type BrokenReplayPage = { readonly trace?: { pause?: () => void; resume?: () => void } };
export function mustFailUnderExactOptional(page: CycladePage): BrokenReplayPage {
  return page;
}
`,
      );
      const program = ts.createProgram([probePath, negProbePath], {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        strict: true,
        exactOptionalPropertyTypes: true,
        noEmit: true,
        skipLibCheck: true,
        esModuleInterop: true,
        typeRoots: [path.join(repoRoot, 'node_modules', '@types')],
      });
      const probeSf = program.getSourceFile(probePath);
      const negSf = program.getSourceFile(negProbePath);
      const replayTypesSf = program.getSourceFile(replayTypesSrc);
      assert.ok(probeSf && negSf && replayTypesSf, 'Expected TypeScript source files to load');

      const fmt = (diags: readonly ts.Diagnostic[]) =>
        diags.map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`).join('\n');

      const probeDiags = program.getSemanticDiagnostics(probeSf);
      assert.equal(probeDiags.length, 0, `Expected 0 errors on probe.ts under exactOptionalPropertyTypes:\n${fmt(probeDiags)}`);

      const replayTypesDiags = program.getSemanticDiagnostics(replayTypesSf);
      assert.equal(
        replayTypesDiags.length,
        0,
        `Expected 0 errors on replay-types.ts under exactOptionalPropertyTypes:\n${fmt(replayTypesDiags)}`,
      );

      // Negative control: proves exactOptionalPropertyTypes=true is genuinely enforced
      const negDiags = program.getSemanticDiagnostics(negSf);
      assert.ok(
        negDiags.some((d) => d.code === 2375 || d.code === 2322),
        `Expected negative control to fail under exactOptionalPropertyTypes, got: ${fmt(negDiags)}`,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('P1-14: interpolateUrlTemplate and executeWebMcpTool fail closed on missing/blank required URL inputs while preserving optional params', async () => {
    const req = new Set(['query']);

    // Direct helper assertions
    assert.throws(
      () => interpolateUrlTemplate('http://127.0.0.1:8080/search?q={{input.query}}&sort={{input.sort}}', {}, {}, req),
      /Missing required input: query/,
    );
    assert.throws(
      () => interpolateUrlTemplate('http://127.0.0.1:8080/search?q={{input.query}}', { query: '' }, {}, req),
      /Missing required input: query/,
    );
    assert.throws(
      () => interpolateUrlTemplate('http://127.0.0.1:8080/search?q={{input.query}}', { query: '   \t\n ' }, {}, req),
      /Missing required input: query/,
    );
    assert.throws(
      () => interpolateUrlTemplate('http://127.0.0.1:8080/search?q={{input.query}}', { query: null }, {}, req),
      /Missing required input: query/,
    );
    assert.throws(
      () => interpolateUrlTemplate('{{input.targetUrl}}', { targetUrl: '   ' }, {}, new Set(['targetUrl'])),
      /Missing required input: targetUrl/,
    );
    // Numeric 0 / boolean false are valid non-blank values; optional param `sort` may be omitted cleanly
    assert.equal(
      interpolateUrlTemplate('http://127.0.0.1:8080/search?q={{input.query}}&sort={{input.sort}}', { query: 0 }, {}, req),
      'http://127.0.0.1:8080/search?q=0&sort=',
    );
    assert.equal(
      interpolateUrlTemplate('http://127.0.0.1:8080/search?q={{input.query}}&sort={{input.sort}}', { query: 'laptop' }, {}, req),
      'http://127.0.0.1:8080/search?q=laptop&sort=',
    );

    // Full executeWebMcpTool check: ZERO page.goto() or secret lookups on missing/blank required URL inputs
    const baseWorld = makeSyntheticWorld([], { url: 'http://127.0.0.1:41999/' });
    const makeDoc = (opts: { entryUrl: string; required?: string[]; navUrl?: string; defaultQuery?: string }): WebMcpSiteDocument => {
      const doc: WebMcpSiteDocument = {
        specVersion: '1.0',
        kind: 'site',
        id: 'local.urlreq',
        version: '1.0.0',
        title: 'URL Req Test',
        origins: ['http://127.0.0.1:41999'],
        tools: [
          {
            name: 'search_catalog',
            description: 'Search catalog by URL template',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string', ...(opts.defaultQuery !== undefined ? { default: opts.defaultQuery } : {}) },
                sort: { type: 'string' },
                slug: { type: 'string' },
              },
              ...(opts.required ? { required: opts.required } : {}),
            },
            entry: { kind: 'url', url: opts.entryUrl },
            steps: opts.navUrl ? [{ id: 's1', kind: 'navigate', url: opts.navUrl }] : [],
          },
        ],
      };
      doc.integrity = computeWebMcpIntegrity(doc);
      return doc;
    };

    const doc = makeDoc({
      entryUrl: 'http://127.0.0.1:41999/search?q={{input.query}}&sort={{input.sort}}',
      required: ['query'],
    });
    for (const badArgs of [{}, { query: '' }, { query: '   ' }, { query: undefined }]) {
      const gotoLog: string[] = [];
      let secretCalls = 0;
      const res = await executeWebMcpTool(doc, 'search_catalog', badArgs, {
        page: makeMockReplayPage(baseWorld, gotoLog),
        allowLocalhost: true,
        resolveSecret: () => {
          secretCalls++;
          return 'unused';
        },
      });
      assert.equal(res.ok, false, `Expected failure for args=${JSON.stringify(badArgs)}`);
      assert.equal(res.status, 'error');
      assert.match(res.error ?? '', /Missing required input: query/);
      assert.equal(gotoLog.length, 0, 'Must fail before calling page.goto()');
      assert.equal(secretCalls, 0, 'Must fail before resolving secrets');
    }

    // Valid required input + omitted optional `sort` succeeds cleanly
    const okGoto: string[] = [];
    const okRes = await executeWebMcpTool(doc, 'search_catalog', { query: 'laptop' }, {
      page: makeMockReplayPage(baseWorld, okGoto),
      allowLocalhost: true,
    });
    assert.equal(okRes.ok, true, okRes.error);
    assert.deepEqual(okGoto, ['http://127.0.0.1:41999/search?q=laptop&sort=']);

    // Required input inside a later `navigate` step ALSO fails closed BEFORE entry navigation
    const navDoc = makeDoc({
      entryUrl: 'http://127.0.0.1:41999/',
      navUrl: 'http://127.0.0.1:41999/item/{{input.slug}}',
      required: ['slug'],
    });
    const navGoto: string[] = [];
    const navFail = await executeWebMcpTool(navDoc, 'search_catalog', { slug: '  ' }, {
      page: makeMockReplayPage(baseWorld, navGoto),
      allowLocalhost: true,
    });
    assert.equal(navFail.ok, false);
    assert.match(navFail.error ?? '', /Missing required input: slug/);
    assert.equal(navGoto.length, 0, 'Missing required navigate param must fail before entry goto');

    // Legacy / optional URL template without `required` keeps interpolating "" cleanly
    const optionalDoc = makeDoc({
      entryUrl: 'http://127.0.0.1:41999/search?q={{input.query}}',
    });
    const optGoto: string[] = [];
    const optRes = await executeWebMcpTool(optionalDoc, 'search_catalog', {}, {
      page: makeMockReplayPage(baseWorld, optGoto),
      allowLocalhost: true,
    });
    assert.equal(optRes.ok, true, optRes.error);
    assert.deepEqual(optGoto, ['http://127.0.0.1:41999/search?q=']);

    // Schema default satisfies required when omitted or undefined, while explicit blank string still fails closed
    const defaultDoc = makeDoc({
      entryUrl: 'http://127.0.0.1:41999/search?q={{input.query}}',
      required: ['query'],
      defaultQuery: 'featured',
    });
    const defGoto: string[] = [];
    const defOk = await executeWebMcpTool(defaultDoc, 'search_catalog', { query: undefined }, {
      page: makeMockReplayPage(baseWorld, defGoto),
      allowLocalhost: true,
    });
    assert.equal(defOk.ok, true, defOk.error);
    assert.deepEqual(defGoto, ['http://127.0.0.1:41999/search?q=featured']);
    const defBlank = await executeWebMcpTool(defaultDoc, 'search_catalog', { query: '  ' }, {
      page: makeMockReplayPage(baseWorld, []),
      allowLocalhost: true,
    });
    assert.equal(defBlank.ok, false);
    assert.match(defBlank.error ?? '', /Missing required input: query/);
  });

  it('P1-13a: bindWebMcpAnchor strips stale causalEffect/siblingIndex & SAME_ROW patch resolves sibling rows cleanly while staying fail-closed', () => {
    const vecRow3 = makeUnitVec128(3);
    const vecRow4 = makeUnitVec128(4);
    const vecRow5 = makeUnitVec128(5); // orthogonal (cos = 0) to vecRow4!

    const original: SemanticAnchor = {
      role40: 'ACTION_BUTTON',
      label: 'Inspect',
      roleHint: 'link',
      causalEffect: 'OPEN_OVERLAY',
      zoneHint: 'main',
      section: 'Tickets',
      relativeTo: { relation: 'SAME_ROW', column: 'Ticket', containsDynamic: '{{input.id}}' },
      siblingIndex: 2,
      siblingCount: 5,
      anchor128: vecRow3,
    };

    // Live-handle patch built from Row 4 (TK-102), where buildSemanticAnchorFromNode omitted causalEffect (NO_EFFECT)
    // and stamped role40: 'ACTION_BUTTON', siblingIndex: 3, anchor128: vecRow4
    const row4Patch: Partial<SemanticAnchor> = {
      role40: 'ACTION_BUTTON',
      label: 'Open Record',
      roleHint: 'link',
      zoneHint: 'main',
      siblingIndex: 3,
      siblingCount: 5,
      anchor128: vecRow4,
    };

    const boundRow5 = bindWebMcpAnchor(original, row4Patch, { id: 'TK-205' });
    assert.equal(boundRow5.anchor.causalEffect, undefined, 'Stale OPEN_OVERLAY causalEffect must NOT leak from original');
    assert.equal(boundRow5.anchor.siblingIndex, undefined, 'Row-4 siblingIndex must NOT leak into SAME_ROW sibling binding');
    assert.equal(boundRow5.anchor.siblingCount, undefined);
    assert.deepEqual(boundRow5.anchor.relativeTo, { relation: 'SAME_ROW', column: 'Ticket', containsDynamic: 'TK-205' });

    // Patch using roleGroup (without role40) or MCP empty-string clears must clear stale original.role40/causalEffect
    const groupBound = bindWebMcpAnchor(original, { label: 'Open Record', roleGroup: 'SECONDARY_ACTION' }, { id: 'TK-205' });
    assert.equal(groupBound.anchor.role40, undefined);
    assert.equal(groupBound.anchor.roleGroup, 'SECONDARY_ACTION');
    assert.equal(groupBound.anchor.causalEffect, undefined);

    const mcpClearedBound = bindWebMcpAnchor(
      original,
      { label: 'Open Record', role40: '', causalEffect: '', roleHint: 'link', zoneHint: 'main', anchor128: vecRow4 },
      { id: 'TK-205' },
    );
    assert.equal(mcpClearedBound.anchor.role40, undefined);
    assert.equal(mcpClearedBound.anchor.causalEffect, undefined);

    // Explicit patch causalEffect IS preserved when specified
    const explicitCausal = bindWebMcpAnchor(original, { label: 'Open Record', causalEffect: 'NAVIGATE' }, { id: 'TK-205' });
    assert.equal(explicitCausal.anchor.causalEffect, 'NAVIGATE');

    // Zone move without section clears stale section heading
    const movedZone = bindWebMcpAnchor(original, { label: 'Proceed', zoneHint: 'right_rail' }, { id: 'TK-205' });
    assert.equal(movedZone.anchor.section, undefined);
    assert.equal(movedZone.anchor.zoneHint, 'right_rail');

    // Exact #493 WM-4 repro: Row 4 predicted ACTION_BUTTON, Row 5 predicted INLINE_LINK + NAVIGATE + orthogonal anchor128
    const world = makeTicketTableWorld({
      ids: ['TK-10', 'TK-100', 'TK-101', 'TK-102', 'TK-205'],
      linkLabel: 'Open Record',
      rowRoles: { 'TK-102': 'ACTION_BUTTON', 'TK-205': 'INLINE_LINK' },
      rowCausals: { 'TK-102': 'NO_EFFECT', 'TK-205': 'NAVIGATE' },
      rowVecs: { 'TK-102': vecRow4, 'TK-205': vecRow5 },
      tag: 'A',
    });

    const resRow4 = resolveSemanticAnchor(bindWebMcpAnchor(original, row4Patch, { id: 'TK-102' }).anchor, world);
    assert.equal(resRow4.resolved, true, resRow4.healRequest?.reason);
    const resRow5 = resolveSemanticAnchor(boundRow5.anchor, world);
    assert.equal(resRow5.resolved, true, `Sibling row TK-205 must resolve cleanly: ${resRow5.healRequest?.reason}`);
    assert.ok(resRow5.score >= 0.78, `Expected score >= 0.78, got ${resRow5.score}`);
    assert.notEqual(resRow4.nodeIdx, resRow5.nodeIdx);
    // Verify it resolved to the exact TK-205 link
    assert.equal(world.nodes[resRow5.nodeIdx].atom.tableCell?.row, 5);

    // Even if Cyclade-1 misclassifies Row 5's `<a href>` inside <td> as TABLE_CELL, physical roleHint="link" + SAME_ROW resolves cleanly
    const cellWorld = makeTicketTableWorld({
      ids: ['TK-102', 'TK-205'],
      linkLabel: 'Open Record',
      rowRoles: { 'TK-102': 'ACTION_BUTTON', 'TK-205': 'TABLE_CELL' },
      rowVecs: { 'TK-102': vecRow4, 'TK-205': vecRow5 },
      tag: 'A',
    });
    const resCell = resolveSemanticAnchor(boundRow5.anchor, cellWorld);
    assert.equal(resCell.resolved, true, resCell.healRequest?.reason);
    assert.equal(cellWorld.nodes[resCell.nodeIdx].atom.tableCell?.row, 2);

    // Fail-closed guarantees MUST remain 100% intact
    const missingRes = resolveSemanticAnchor(bindWebMcpAnchor(original, row4Patch, { id: 'TK-999' }).anchor, world);
    assert.equal(missingRes.resolved, false);
    assert.equal(missingRes.healRequest?.cause, 'row_missing');

    const dupRowWorld = makeTicketTableWorld({ ids: ['TK-205', 'TK-205'], linkLabel: 'Open Record' });
    const ambigRowRes = resolveSemanticAnchor(boundRow5.anchor, dupRowWorld);
    assert.equal(ambigRowRes.resolved, false);
    assert.equal(ambigRowRes.healRequest?.cause, 'row_ambiguous');

    const dupCtrlWorld = makeTicketTableWorld({
      ids: ['TK-102', 'TK-205'],
      linkLabel: 'Open Record',
      duplicateControlInRow: 'TK-205',
    });
    const ambigCtrlRes = resolveSemanticAnchor(boundRow5.anchor, dupCtrlWorld);
    assert.equal(ambigCtrlRes.resolved, false);
    assert.equal(ambigCtrlRes.healRequest?.cause, 'control_changed');

    const wrongControlKindWorld = makeTicketTableWorld({
      ids: ['TK-205'],
      linkLabel: 'Open Record',
      tag: 'INPUT',
    });
    const wrongKindRes = resolveSemanticAnchor(boundRow5.anchor, wrongControlKindWorld);
    assert.equal(wrongKindRes.resolved, false);
    assert.equal(wrongKindRes.healRequest?.cause, 'control_changed');
  });

  it('P1-13b: literal WEBMCP_SPEC.md radio example resolves unambiguously on sibling radios sharing name="delivery" without breaking unlabeled domName fallback', () => {
    const radioWorld = makeSyntheticWorld(
      [
        makeNode(
          0,
          makeBaseAtom(0, {
            tag: 'LABEL',
            texte: 'Standard delivery',
            domName: 'delivery',
            inputType: 'radio',
            isNativeCheckRadio: true,
            docRect: [40, 100, 180, 28],
          }),
          { role40: 'RADIO_OPTION', roleConf: 0.94, region8: 'MAIN_STAGE', interactive: true },
        ),
        makeNode(
          1,
          makeBaseAtom(1, {
            tag: 'LABEL',
            texte: 'Express delivery',
            domName: 'delivery',
            inputType: 'radio',
            isNativeCheckRadio: true,
            docRect: [40, 140, 180, 28],
          }),
          { role40: 'RADIO_OPTION', roleConf: 0.94, region8: 'MAIN_STAGE', interactive: true },
        ),
      ],
      { url: 'http://127.0.0.1:41999/checkout' },
    );

    const std = resolveSemanticAnchor({ label: 'Standard delivery', roleHint: 'radio' }, radioWorld);
    assert.equal(std.resolved, true, `Standard delivery failed: ${std.healRequest?.reason}`);
    assert.equal(std.nodeIdx, 0);
    assert.ok(std.margin >= 0.15, `Expected margin >= 0.15, got ${std.margin}`);

    const exp = resolveSemanticAnchor({ label: 'Express delivery', roleHint: 'radio' }, radioWorld);
    assert.equal(exp.resolved, true, `Express delivery failed: ${exp.healRequest?.reason}`);
    assert.equal(exp.nodeIdx, 1);
    assert.ok(exp.margin >= 0.15, `Expected margin >= 0.15, got ${exp.margin}`);

    // Sibling checkboxes sharing `name="addon"` also resolve cleanly
    const checkWorld = makeSyntheticWorld([
      makeNode(
        0,
        makeBaseAtom(0, {
          tag: 'LABEL',
          texte: 'Standard addon',
          domName: 'addon',
          inputType: 'checkbox',
          isNativeCheckRadio: true,
          docRect: [40, 100, 180, 28],
        }),
        { role40: 'CHECKBOX_SWITCH', roleConf: 0.92, region8: 'MAIN_STAGE', interactive: true },
      ),
      makeNode(
        1,
        makeBaseAtom(1, {
          tag: 'LABEL',
          texte: 'Express addon',
          domName: 'addon',
          inputType: 'checkbox',
          isNativeCheckRadio: true,
          docRect: [40, 140, 180, 28],
        }),
        { role40: 'CHECKBOX_SWITCH', roleConf: 0.92, region8: 'MAIN_STAGE', interactive: true },
      ),
    ]);
    const chk = resolveSemanticAnchor({ label: 'Standard addon', roleHint: 'checkbox' }, checkWorld);
    assert.equal(chk.resolved, true, chk.healRequest?.reason);
    assert.equal(chk.nodeIdx, 0);
    assert.ok(chk.margin >= 0.15);

    // Fallback domName matching STILL works for truly unlabeled inputs
    const unlabeledWorld = makeSyntheticWorld([
      makeNode(
        0,
        makeBaseAtom(0, {
          tag: 'INPUT',
          texte: '',
          placeholder: '',
          domName: 'email',
          inputType: 'email',
          isNativeInput: true,
          docRect: [40, 100, 220, 34],
        }),
        { role40: 'TEXT_INPUT', roleConf: 0.92, region8: 'MAIN_STAGE', interactive: true },
      ),
      makeNode(
        1,
        makeBaseAtom(1, {
          tag: 'INPUT',
          texte: '',
          placeholder: '',
          domName: 'phone',
          inputType: 'tel',
          isNativeInput: true,
          docRect: [40, 150, 220, 34],
        }),
        { role40: 'TEXT_INPUT', roleConf: 0.92, region8: 'MAIN_STAGE', interactive: true },
      ),
    ]);
    const emailRes = resolveSemanticAnchor({ label: 'email', roleHint: 'textbox' }, unlabeledWorld);
    assert.equal(emailRes.resolved, true, emailRes.healRequest?.reason);
    assert.equal(emailRes.nodeIdx, 0);
    assert.ok(emailRes.margin >= 0.15);
  });

  it('P2 bonus: step.commit=true emits STEP_COMMIT (never "safe") & step-emit stamps cyclade-1.2 / cyclade-1.1', async () => {
    const continueBtn = makeNode(
      0,
      makeBaseAtom(0, {
        tag: 'BUTTON',
        isNativeButton: true,
        texte: 'Continue',
        docRect: [100, 120, 140, 40],
      }),
      { role40: 'ACTION_BUTTON', causal8: 'NAVIGATE', region8: 'MAIN_STAGE', interactive: true },
    );
    const world = makeSyntheticWorld([continueBtn], { url: 'http://127.0.0.1:41999/step', scene12: 'HOME_PORTAL' });

    const doc: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'local.stepcommit',
      version: '1.0.0',
      title: 'Step Commit Reason',
      origins: ['http://127.0.0.1:41999'],
      tools: [
        {
          name: 'finish_step',
          description: 'Commit-marked continue step',
          annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'url', url: 'http://127.0.0.1:41999/step' },
          steps: [
            {
              id: 's_commit',
              kind: 'act',
              action: 'click',
              anchor: { label: 'Continue', role40: 'ACTION_BUTTON', roleHint: 'button' },
              commit: true,
            },
          ],
        },
      ],
    };
    doc.integrity = computeWebMcpIntegrity(doc);

    let handlerReason = '';
    const blocked = await executeWebMcpTool(doc, 'finish_step', {}, {
      page: makeMockReplayPage(world),
      allowLocalhost: true,
      confirmCommit: false,
      onCommitGate: (req) => {
        handlerReason = req.reason;
        return false;
      },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 'commit_gate_blocked');
    assert.equal(handlerReason, 'STEP_COMMIT');
    assert.equal(blocked.commitGate?.reason, 'STEP_COMMIT');
    assert.match(blocked.error ?? '', /STEP_COMMIT/);
    assert.doesNotMatch(blocked.error ?? '', /\(safe\)/);

    // Compiler metadata stamps cyclade-1.2 / cyclade-1.1
    const compiled = compileTraceToWebMcp(
      [{ ts: 1, kind: 'goto', url: 'http://127.0.0.1:41999/step', origin: 'http://127.0.0.1:41999', succeeded: true }],
      { name: 'open_step', description: 'Open step', siteId: 'local.meta' },
    );
    assert.equal(compiled.doc.compilation?.compilerVersion, 'cyclade-1.2');
    assert.equal(compiled.doc.compilation?.modelVersion, 'cyclade-1.1');
  });
});
