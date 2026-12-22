import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import {
  WebMcpRegistry,
  bindWebMcpAnchor,
  buildSemanticAnchorFromNode,
  compileTraceToWebMcp,
  resolveSemanticAnchor,
  validateWebMcpPatchOverlay,
  webMcpPatchTarget,
  type SemanticAnchor,
  type WebMcpSiteDocument,
} from '../../packages/engine/src/webmcp';

const origin = 'https://tickets.test';
const key = (id: string): SemanticAnchor => ({
  label: 'Note',
  roleHint: 'textbox',
  siblingIndex: 0,
  relativeTo: { relation: 'SAME_ROW', column: 'Ticket', containsText: id },
});
const template: SemanticAnchor = {
  label: 'Inspect',
  roleHint: 'button',
  relativeTo: { relation: 'SAME_ROW', column: 'Ticket', containsDynamic: '{{input.id}}' },
};

function grid() {
  return makeSyntheticWorld(
    ['Ticket', 'Task', 'TK-10', 'Inspect', 'TK-11', 'Inspect'].map((texte, i) => {
      const row = Math.floor(i / 2),
        x = 20 + (i % 2) * 180,
        y = 50 + row * 40;
      const button = i === 3 || i === 5;
      const atom = makeBaseAtom(i, {
        texte,
        tag: button ? 'BUTTON' : row ? 'TD' : 'TH',
        docRect: [x, y, 120, 26],
        isNativeButton: button,
        tableCell: { table: 10, row, cell: i, x, y, width: 170, columnHeader: row === 0 },
      });
      return makeNode(i, atom, button ? { role40: 'ACTION_BUTTON' } : {});
    }),
  );
}

test('row identity survives compilation, adjacent fills stay separate even at the same ordinal', () => {
  const base = { url: origin, origin, succeeded: true };
  const trace = [
    { ...base, kind: 'goto' as const, ts: 0 },
    ...['TK-10', 'TK-11', 'TK-11'].map((id, i) => ({
      ...base,
      ts: i + 1,
      kind: 'fill_form' as const,
      formFields: [{ targetKey: 'Note', anchor: key(id), value: ['first', 'draft', 'final'][i] }],
    })),
  ];
  const compiled = compileTraceToWebMcp(trace, {
    name: 'edit',
    description: 'Edit two records',
    sampleInputs: { a: 'TK-10', b: 'TK-11' },
  });
  const fields = compiled.tool.steps.flatMap((step) => (step.kind === 'fill_form' ? step.fields : []));
  assert.deepEqual(
    fields.map((f) => f.value),
    ['first', 'final'],
  );
  assert.deepEqual(
    fields.map((f) => f.anchor.relativeTo?.containsDynamic),
    ['{{input.a}}', '{{input.b}}'],
  );
  assert.equal(trace[1].kind === 'fill_form' && trace[1].formFields[0].anchor.relativeTo?.containsText, 'TK-10');
  assert.throws(
    () =>
      compileTraceToWebMcp(trace, {
        name: 'edit',
        description: 'Ambiguous',
        sampleInputs: { a: 'TK-10', b: 'TK-10' },
      }),
    /Ambiguous row/,
  );
});

test('same-row constraints require a visible exact key and stay local to frame, table and layer', () => {
  const world = grid();
  assert.deepEqual(buildSemanticAnchorFromNode(world, 3).relativeTo, key('TK-10').relativeTo);
  assert.equal(buildSemanticAnchorFromNode(world, 3, { taintedValues: new Set(['TK-10']) }).relativeTo, undefined);
  for (const matchMode of ['semantic', 'dynamic_text', 'dynamic_option'] as const) {
    const anchor = {
      ...bindWebMcpAnchor(template, undefined, { id: 'TK-10' }).anchor,
      matchMode,
      preferFirstMatch: true,
    };
    const run = () => resolveSemanticAnchor(anchor, world, { minScore: 0.55, minMargin: 0.04 });
    assert.equal(run().nodeIdx, 3, matchMode);
    const ref = world.nodes[2].atom;
    for (const change of [
      { texte: 'TK-100' },
      { texte: 'TK_10' },
      { inViewport: false },
      { occluded: true },
      { opticallyInvisible: true },
      { ariaLabelOnly: true },
      { isEditable: true },
      { isNativeInput: true },
      { zPlane: 1 },
      { frameId: 'child' },
      { frameOwnerBackendId: 37 },
      { tableCell: { ...ref.tableCell!, table: 30 } },
    ]) {
      const before = world.nodes[2].atom;
      world.nodes[2].atom = { ...ref, ...change };
      assert.equal(run().resolved, false, JSON.stringify(change));
      world.nodes[2].atom = before;
    }
    world.nodes[4].atom.texte = 'TK-10';
    assert.equal(run().healRequest?.cause, 'row_ambiguous');
    world.nodes[4].atom.texte = 'TK-11';
  }
});

test('older SAME_ENTITY anchors cannot be pulled across table boundaries by a graph edge', () => {
  const w = grid();
  w.nodes[3].atom.tableCell!.table = 20;
  w.edges.sameEntity.set(3, [2]);
  const r = resolveSemanticAnchor(
    { label: 'Inspect', roleHint: 'button', relativeTo: { relation: 'SAME_ENTITY', containsDynamic: 'TK-10' } },
    w,
  );
  assert.equal(r.resolved, false);
});

test('even an old SDK overlay cannot freeze a record or drop a required label input', () => {
  const old = { label: 'Read', relativeTo: key('TK-10').relativeTo };
  const current = bindWebMcpAnchor(template, old, { id: 'TK-11' });
  assert.equal(current.anchor.label, 'Read');
  assert.equal(current.anchor.relativeTo?.containsDynamic, 'TK-11');
  assert.equal(current.anchor.relativeTo?.containsText, undefined);
  assert.throws(() => bindWebMcpAnchor(template, old, {}), /Missing target input/);
  const original = { ...template, label: 'Inspect {{input.id}}' };
  assert.throws(() => bindWebMcpAnchor(original, { label: 'Read TK-10' }, { id: 'TK-11' }), /placeholders/);
  assert.equal(
    bindWebMcpAnchor(original, { label: 'Read {{input.id}}' }, { id: 'TK-11' }).anchor.label,
    'Read TK-11',
  );
});

test('patch keys address an existing field or submit. Stale overrides cannot migrate to a new document', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cyclade-records-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reg = new WebMcpRegistry({ webmcpDir: join(dir, 'sites'), overlaysDir: join(dir, 'patches') });
  const doc: WebMcpSiteDocument = {
    kind: 'site',
    specVersion: '1.0',
    id: 'local.records',
    title: 'Records',
    version: '1.0.0',
    origins: [origin],
    tools: [
      {
        name: 'edit',
        description: 'Edit record',
        entry: { kind: 'current' },
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        steps: [
          {
            kind: 'fill_form',
            id: 'form',
            fields: [
              { anchor: key('TK-10'), value: 'a' },
              { anchor: key('TK-11'), value: 'b' },
            ],
            submit: true,
            submitAnchor: template,
            commit: true,
          },
        ],
      },
    ],
  };
  const first = reg.saveSite(doc).doc;
  assert.equal(webMcpPatchTarget(first, 'edit:form:0')?.commit, false);
  assert.equal(webMcpPatchTarget(first, 'edit:form:submit')?.commit, true);
  for (const invalid of ['edit:form:2', 'edit:form:01', 'edit:missing', 'invalid:form']) {
    assert.throws(() => reg.saveAnchorPatch(doc.id, invalid, { label: 'Unknown' }), /repairable/);
  }
  reg.saveAnchorPatch(doc.id, 'edit:form:0', { label: 'Remark' });
  const both = reg.saveAnchorPatch(doc.id, 'edit:form:submit', {
    label: 'Read',
    relativeTo: key('TK-11').relativeTo,
  });
  assert.equal(both.anchorPatches['edit:form:submit'].relativeTo, undefined);
  assert.equal(Object.keys(both.anchorPatches).length, 2);
  const second = reg.saveSite({ ...doc, version: '1.0.1' }).doc;
  assert.notEqual(first.integrity, second.integrity);
  reg.reload();
  const updated = reg.saveAnchorPatch(doc.id, 'edit:form:1', { label: 'Final note' });
  assert.equal(updated.targetIntegrity, second.integrity);
  assert.deepEqual(Object.keys(updated.anchorPatches), ['edit:form:1']);
  const invalid = {
    ...updated,
    anchorPatches: {
      'edit:form:1': { relativeTo: { relation: 'SAME_ROW', containsText: 'x', containsDynamic: 'y' } },
    },
  };
  assert.equal(validateWebMcpPatchOverlay(invalid).valid, false);
});

test('two actions on one row cannot be resolved by ordinal or a partial name', () => {
  const w = grid();
  const { anchor } = bindWebMcpAnchor(template, undefined, { id: 'TK-10' });
  w.nodes[5].atom.tableCell!.row = 1;
  for (const matchMode of ['semantic', 'dynamic_text', 'dynamic_option'] as const) {
    const run = () =>
      resolveSemanticAnchor({ ...anchor, matchMode, preferFirstMatch: true }, w, {
        minScore: 0.55,
        minMargin: 0.04,
      });
    w.nodes[5].atom.texte = 'Inspect';
    assert.equal(run().resolved, false);
    w.nodes[5].atom.texte = 'Inspect archive';
    assert.equal(run().nodeIdx, 3);
    w.nodes[3].atom.texte = 'Inspect all';
    assert.equal(run().resolved, false);
    w.nodes[3].atom.texte = 'Inspect';
  }
});

test('named search copies require a unique match on screen AND in the recorded region', () => {
  const anchor: SemanticAnchor = {
    label: 'Quick search',
    role40: 'SEARCH_INPUT',
    roleHint: 'textbox',
    inputKind: 'search',
    zoneHint: 'main',
    stableAttrHint: 'name=q',
  };
  function field(i: number, visible: boolean, footer: boolean) {
    return makeNode(
      i,
      makeBaseAtom(i, {
        docRect: [100, visible ? 100 + i * 70 : 2100, 180, 30],
        tag: 'INPUT',
        inputType: 'search',
        domName: 'q',
        texte: 'Quick search',
        isNativeInput: true,
        inViewport: visible,
        isMainContent: !footer,
      }),
      { role40: 'SEARCH_INPUT', region8: footer ? 'BOTTOM_BAR' : 'MAIN_STAGE' },
    );
  }
  const main = field(0, true, false);
  const remote = field(1, false, true);
  const find = (copy: typeof main, first = main) =>
    resolveSemanticAnchor(anchor, makeSyntheticWorld([first, copy]));
  assert.equal(find(remote).nodeIdx, 0);
  assert.equal(find(field(1, true, true)).resolved, false);
  assert.equal(find(field(1, false, false)).resolved, false);
  assert.equal(find(remote, field(0, false, false)).resolved, false);
  assert.equal(find({ ...remote, atom: { ...remote.atom, frameId: 'other' } }).resolved, false);
  assert.equal(find({ ...remote, atom: { ...remote.atom, zPlane: 3 } }).resolved, false);
});
