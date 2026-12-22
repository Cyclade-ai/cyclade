import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { diffControls, nativeConstraint } from '../../packages/engine/src/brain/control-changes';
import type { CycladeNode, CycladeWorld } from '../../packages/engine/src/brain/world';
import { executeWebMcpTool } from '../../packages/engine/src/webmcp/replay';
import { validateWebMcpDocument, type WebMcpSiteDocument } from '../../packages/engine/src/webmcp/schema';
import type { CycladePage } from '../../packages/engine/src/browser/browser';
import { checkTitles } from '../../packages/engine/src/retina/control-identity';
import { auditPixelPerceptualParityOnRgb } from '../../packages/engine/src/retina/foveal-crops';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

test('a checkbox border cannot attest to a short title in a blank region of the screenshot', () => {
  const width = 90, height = 60;
  const title = makeBaseAtom(0, { tag: 'SPAN', texte: 'Qty', docRect: [8, 4, 44, 20] });
  const check = makeBaseAtom(1, {
    tag: 'LABEL', texte: '', isNativeCheckRadio: true, inputType: 'checkbox',
    opticallyInvisible: true, docRect: [8, 30, 24, 24],
  });
  checkTitles.set(check, title.backendId);
  const { champ } = makeSyntheticWorld([makeNode(0, title), makeNode(1, check)], { vw: width, vh: height }).retina;
  const rgb = new Uint8Array(width * height * 3).fill(255);
  for (let y = 30; y < 54; y++) for (let x = 8; x < 32; x++) {
    if (y >= 32 && y < 52 && x >= 10 && x < 30) continue;
    const offset = (y * width + x) * 3;
    rgb.fill(0, offset, offset + 3);
  }
  auditPixelPerceptualParityOnRgb({ width, height, rgb }, champ);
  assert.equal(check.opticallyInvisible, true);
  assert.equal(check.texte, '');
});

function button(idx: number, atom: Partial<CycladeNode['atom']> = {}): CycladeNode {
  return {
    idx, interactive: true, guard: { isInvalid: false },
    atom: { tag: 'BUTTON', backendId: 10, inViewport: true, disabled: false, selected: false, ...atom },
  } as CycladeNode;
}

test('match by frame and backend ID only, using the new handle after reordering', () => {
  const prev = button(1, { disabled: true });
  const next = button(9);
  assert.deepEqual(diffControls([prev], [next]), [{ kind: 'STATE_UNLOCKED', nodeIdx: 9 }]);
  for (const mismatch of [
    { frameSessionId: 'other' }, { frameId: 'child' }, { occluded: true }, { inViewport: false },
    { opticallyInvisible: true }, { backendId: 11 }, { backendId: 0 }, { tag: 'A' },
  ]) {
    assert.deepEqual(diffControls([prev], [button(1, mismatch)]), []);
  }
  assert.deepEqual(diffControls([prev, prev], [next]), []);
  assert.deepEqual(diffControls([prev], [next, next]), []);
  assert.deepEqual(diffControls([next], [next]), []);
});

test('report both directions of explicit control state changes without leaking values', () => {
  const off = button(2, { disabled: true, checked: false, expanded: false });
  const on = button(2, { checked: true, expanded: true, valeur: 'private' });
  assert.deepEqual(diffControls([off], [on]), [
    { nodeIdx: 2, kind: 'STATE_UNLOCKED' }, { nodeIdx: 2, kind: 'CHECKED' }, { nodeIdx: 2, kind: 'EXPANDED' },
  ]);
  assert.deepEqual(diffControls([on], [off]).map(c => c.kind), ['STATE_LOCKED', 'UNCHECKED', 'COLLAPSED']);
  const selected = button(2, { selected: true });
  assert.equal(diffControls([button(2)], [selected])[0].kind, 'SELECTED');
  assert.equal(diffControls([selected], [button(2)])[0].kind, 'DESELECTED');
  assert.equal(nativeConstraint('untrusted input'), undefined);
  assert.equal(nativeConstraint('customError'), 'customError');
});

test('same error count can hide a new invalid field, missing validity data cannot prove recovery', () => {
  const valid = { ...button(1), validationChecked: true };
  const invalid = { ...valid, validationIssue: 'valueMissing' as const };
  const other = { ...button(2, { backendId: 20 }), validationChecked: true };
  assert.deepEqual(diffControls([invalid, other], [valid, { ...other, validationIssue: 'typeMismatch' }]), [
    { nodeIdx: 1, kind: 'ERROR_CLEARED' }, { nodeIdx: 2, kind: 'ERROR_APPEARED', reason: 'typeMismatch' },
  ]);
  assert.deepEqual(diffControls([invalid], [button(1)]), []);
});

function makeDoc(): WebMcpSiteDocument {
  return {
    specVersion: '1.0', kind: 'site', id: 'test.change', title: 'Control changes', version: '1.0.0',
    origins: ['https://example.test'],
    tools: [{
      name: 'expand', description: 'Expand details',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: { type: 'object', properties: {} }, entry: { kind: 'current' },
      steps: [{ id: 'open', kind: 'act', action: 'press', value: 'ArrowDown',
        expect: { controlChange: { kind: 'EXPANDED', label: 'Détails' } } }],
    }],
  };
}

test('malformed expectations are rejected by the validator and direct replay before browser access', async () => {
  for (const patch of [
    { action: 'scroll' }, { optional: true }, { kind: 'wait', ms: 10 },
    ...[null, {}, { kind: 'TYPO', label: 'Détails' }, { kind: 'EXPANDED', label: ' ' },
      { kind: 'EXPANDED', label: '{{secret:x}}' }, { kind: 'EXPANDED', label: 'Détails', extra: 1 }]
      .map(controlChange => ({ expect: { controlChange } })),
  ]) {
    const doc = makeDoc();
    Object.assign(doc.tools[0].steps[0], patch);
    assert.ok(validateWebMcpDocument(doc).errors.some(e => e.includes('controlChange')));
    const result = await executeWebMcpTool(doc, 'expand', {}, { page: {} as CycladePage, verifyIntegrity: false });
    assert.match(result.error ?? '', /expect.controlChange/);
  }
});

test('replay checks the unique visible label and exact change even with a native fast path', async () => {
  const doc = makeDoc();
  doc.tools[0].fastPaths = { nativeWebMcp: { toolName: 'expand' } };
  for (const mode of ['match', 'wrong control', 'ambiguous', 'hidden', 'prediction only', 'remount', 'passive']) {
    const nodes = [button(0, { occluded: mode === 'hidden' }), button(1, { backendId: 20 })];
    const world = {
      url: 'https://example.test/', nodes, nativeWebMcp: [{ name: 'expand' }],
      labelOf: (idx: number) => idx === 0 || mode === 'ambiguous' ? 'DE\u0301TAILS' : 'Other',
    } as unknown as CycladeWorld;
    const page = {
      observe: async () => ({ world }),
      press: async () => ({ world: {
        ...world, controlChangeSource: mode === 'passive' ? 'observation' : 'action',
        remountedControlChanges: mode === 'remount' ? [{ kind: 'EXPANDED', nodeIdx: 0 }] : [],
        controlChanges: mode === 'prediction only' || mode === 'remount' ? [] :
          [{ kind: 'EXPANDED', nodeIdx: mode === 'wrong control' ? 1 : 0 }],
      } }),
    } as unknown as CycladePage;
    const result = await executeWebMcpTool(doc, 'expand', {}, { page, verifyIntegrity: false });
    assert.equal(result.ok, mode === 'match', result.error);
    if (!result.ok) assert.match(result.error ?? '', /Expectation failed: EXPANDED/);
  }
});
