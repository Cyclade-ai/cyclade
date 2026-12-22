import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import { CycladePage } from '../../packages/engine/src/browser/browser';
import { AmbiguousTargetError } from '../../packages/engine/src/browser/errors';
import { Cyclade1OnnxEngine, CYCLADE1_ROLE40_NAMES } from '../../packages/engine/src/brain/cyclade1';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { resolveSemanticAnchor } from '../../packages/engine/src/webmcp/anchor-resolver';
import { compileTraceToWebMcp } from '../../packages/engine/src/webmcp/compiler';

function buttons(...labels: string[]) {
  return makeSyntheticWorld(labels.map((texte, idx) => makeNode(idx, makeBaseAtom(idx, {
    tag: 'BUTTON', isNativeButton: true, texte, docRect: [240, 40 + idx * 38, 200, 30],
  }), { role40: 'ACTION_BUTTON' })));
}

const page = Object.create(CycladePage.prototype) as CycladePage;

test('a calendar day is a label, only @2 and integer 2 address the third node', () => {
  const w = buttons('2', '12', 'Other');
  assert.equal(page.resolveNode('2', w)?.idx, 0);
  assert.equal(page.resolveNode('@2', w)?.idx, 2);
  assert.equal(page.resolveNode(2, w)?.idx, 2);
  assert.equal(page.resolveNode('1', w), null);
  assert.equal(page.resolveNode(1.5, w), null);
});

test('missing, hidden or filtered handles never fall back to another target', () => {
  const w = buttons('Close', 'Report @90', '@0', '23');
  assert.equal(page.resolveNode('@90', w), null);
  assert.equal(page.resolveNode(23, w), null);
  w.nodes[0].atom.occluded = true;
  assert.equal(page.resolveNode('@0', w), null);
  w.nodes[0].atom.occluded = false;
  w.nodes[0].region8 = 'LEFT_RAIL';
  assert.equal(page.resolveNode('@0', w, { region: 'MAIN' }), null);
});

test('strict and nth use the same tier of exact labels in visual order', () => {
  const w = buttons('Save draft version', 'Save draft versions', 'Save draft version');
  w.nodes[1].atom.zPlane = 1;
  assert.equal(page.resolveNode('Save draft version', w, { nth: 1 })?.idx, 2);
  assert.throws(() => page.resolveNode('Save draft version', w, { strict: true }), (err: unknown) =>
    err instanceof AmbiguousTargetError && err.candidates.map(c => c.nodeIdx).join() === '0,2');
  assert.equal(page.resolveNode('Cafe\u0301  noir', buttons('Café noir'))?.idx, 0);
});

test('strict mode counts a clickable label and its associated control once per frame', () => {
  const w = buttons('Engineering', 'Engineering');
  Object.assign(w.nodes[0].atom, { tag: 'LABEL', isNativeButton: false, forAttr: 'dept' });
  Object.assign(w.nodes[1].atom, { tag: 'INPUT', isNativeButton: false, isNativeCheckRadio: true, domId: 'dept' });
  assert.equal(page.resolveNode('Engineering', w, { strict: true })?.idx, 1);
  assert.equal(page.resolveNode('Engineering', w, { nth: 1 }), null);
  w.nodes[0].atom.frameId = 'other';
  assert.throws(() => page.resolveNode('Engineering', w, { strict: true }), AmbiguousTargetError);
});

test('the neural role can never bring an excluded icon back into the candidate pool', () => {
  const vec = new Float32Array(256);
  vec[0] = 1;
  const engine = Object.assign(Object.create(Cyclade1OnnxEngine.prototype), {
    ensureIconPrototypes() {}, iconPrototypes: [{ concept: 'search', vec }],
  }) as Cyclade1OnnxEngine;
  const w = buttons('Delete', '', '');
  const role40Probs = new Float32Array(3 * 40);
  for (let i = 0; i < 3; i++) role40Probs[i * 40 + CYCLADE1_ROLE40_NAMES.indexOf('ICON_BUTTON')] = 1;
  Object.assign(w.perception, { numNodes: 3, role40Probs, iconAlign256: Float32Array.from([...vec, ...vec, ...vec]) });
  const p = Object.assign(Object.create(CycladePage.prototype), { engine }) as CycladePage;
  assert.equal(p.resolveNode('search', w)?.idx, 1);
  assert.equal(p.resolveNode('search', w, { nth: 1 })?.idx, 2);
  assert.throws(() => p.resolveNode('search', w, { strict: true }), AmbiguousTargetError);
  assert.equal(p.resolveNode('search', w, { fieldsOnly: true }), null);
});

test('semantic and dynamic matching preserve different scripts and distinguish identical numeric suffixes', () => {
  for (const [yes, no] of [['検索', '編集'], ['東京 7', '大阪 7'], ['بحث', 'حفظ'], ['खोज', 'देखें'], ['가', '카'], ['Й', 'И']]) {
    const w = buttons(no, yes);
    for (const matchMode of ['semantic', 'dynamic_text', 'dynamic_option'] as const) {
      const r = resolveSemanticAnchor({ label: yes, roleHint: 'button', matchMode }, w);
      assert.equal(r.nodeIdx, 1, `${matchMode}: ${yes} / ${no}`);
    }
  }
});

test('replay rejects invisible controls, numeric prefixes, missing context and explicit threshold failures', () => {
  const hidden = buttons('Details');
  hidden.nodes[0].atom.opticallyInvisible = true;
  for (const matchMode of ['semantic', 'dynamic_text'] as const) {
    const anchor = { label: 'Details', roleHint: 'button', matchMode };
    assert.equal(resolveSemanticAnchor(anchor, hidden).resolved, false);
    assert.equal(resolveSemanticAnchor({ ...anchor, label: 'Inspect INV-10' }, buttons('Inspect INV-100')).resolved, false);
    assert.equal(resolveSemanticAnchor({ ...anchor, relativeTo: { relation: 'SAME_ENTITY', containsDynamic: 'INV-10' } },
      buttons('Details'), { minScore: 0.55 }).resolved, false);
    assert.equal(resolveSemanticAnchor(anchor, buttons('Details'), { minScore: 0.98 }).resolved, false);
  }
});

test('an explicit confidence margin prevents an implicit first-option choice', () => {
  const w = buttons('Paris', 'Paris');
  const anchor = { label: 'Paris', matchMode: 'dynamic_option' as const };
  assert.equal(resolveSemanticAnchor(anchor, w).nodeIdx, 0);
  assert.equal(resolveSemanticAnchor(anchor, w, { minMargin: 0.2 }).resolved, false);
  assert.equal(resolveSemanticAnchor({ ...anchor, preferFirstMatch: false }, w).resolved, false);
});

test('compiler preserves non-Latin sample inputs and does not freeze the old target', () => {
  const origin = 'https://example.test';
  const result = compileTraceToWebMcp([
    { kind: 'goto', url: origin, origin, ts: 1, succeeded: true },
    { kind: 'click', url: origin, origin, ts: 2, succeeded: true, anchor: { roleHint: 'button', label: '大阪' } },
  ], { name: 'pick_city', description: 'Pick city', sampleInputs: { city: '大阪' } });
  assert.ok(result.doc.tools[0].steps.some(s => s.kind === 'act' && s.anchor?.label === '{{input.city}}'));
});

test('Cyclade-1D keeps short non-Latin content even when the network predicts noise', () => {
  const w = makeSyntheticWorld(['東', '서울', 'Я', 'ب'].map((texte, i) => makeNode(i, makeBaseAtom(i, {
    texte, docRect: [200, 100 + i * 40, 100, 24],
  }), { role40: 'NOISE', roleConf: 0.99 })));
  const text = projectWorldTo1D(w).text;
  for (const n of w.nodes) assert.ok(text.includes(n.atom.texte), text);
});

test('relative constraints distinguish dense rows, frames and edge types in every replay mode', () => {
  const w = buttons('Details', 'Details', 'INV-100', 'INV-10');
  w.nodes[2].atom.vpRect = [20, 40, 100, 30];
  w.nodes[3].atom.vpRect = [20, 78, 100, 30];
  for (const matchMode of ['semantic', 'dynamic_text', 'dynamic_option'] as const) {
    const anchor = { label: 'Details', roleHint: 'button', matchMode };
    const relativeTo = { relation: 'SAME_ENTITY' as const, containsDynamic: 'INV-10' };
    const resolve = () => resolveSemanticAnchor({ ...anchor, relativeTo }, w);
    assert.equal(resolve().nodeIdx, 1);
    w.nodes[3].atom.frameId = 'another';
    assert.equal(resolve().resolved, false);
    delete w.nodes[3].atom.frameId;
    w.nodes[3].atom.opticallyInvisible = true;
    assert.equal(resolve().resolved, false);
    w.nodes[3].atom.opticallyInvisible = false;
    const heading = { ...anchor, relativeTo: { relation: 'HEADS_GROUP' as const, containsText: 'INV-10' } };
    assert.equal(resolveSemanticAnchor(heading, w).resolved, false);
    w.edges.headedBy.set(0, [3]);
    assert.equal(resolveSemanticAnchor(heading, w).nodeIdx, 0);
    w.edges.headedBy.clear();
  }
});

test('1D preserves complete actions and navigation landmarks under a tight budget', () => {
  const controls = buttons(...Array.from({ length: 20 }, (_, i) => 'Choose ' + i + ' ' + 'x'.repeat(85)));
  const heading = makeBaseAtom(20, { texte: 'Upcoming events', tag: 'H2', docRect: [240, 1100, 200, 36], inViewport: false, offscreenBelow: true });
  const w = makeSyntheticWorld([...controls.nodes, makeNode(20, heading, { role40: 'HEADING_SECTION' })]);
  const full = projectWorldTo1D(w).text;
  assert.ok(full.length > 1500);
  for (const maxChars of [1200, 1201, 1387, 1500]) {
    const { text } = projectWorldTo1D(w, { maxChars });
    assert.ok(text.length <= maxChars);
    assert.match(text, /truncated/);
    assert.match(text, /# below_fold: .*Upcoming events/);
    assert.match(text, /\[@0 /);
    for (const line of text.split('\n').filter(l => l.includes('[@'))) {
      assert.ok(full.split('\n').includes(line), line);
    }
  }
});

test('1D masks sensitive labels before shortening and never splits an emoji', () => {
  const secret = 'SENSITIVE-' + 'abcdef'.repeat(12);
  const w = buttons('x'.repeat(94) + '🪐 suffix', 'z'.repeat(80) + secret);
  const { text } = projectWorldTo1D(w, { taintedValues: new Set([secret]) });
  assert.doesNotMatch(text, /SENSITIVE|\\u[dD][89a-fA-F][0-9a-fA-F]{2}|[\ud800-\udfff]/u);
  assert.match(text, /•••/);
});

test('a predicted overlay exit cannot label a consent choice as a plain dismiss button', () => {
  for (const label of ['Yes', 'No', 'Tout accepter', 'Allow notifications', 'Close']) {
    const w = buttons(label);
    w.nodes[0].atom.zPlane = 1;
    Object.assign(w.nodes[0], { role40:'OBSTACLE_EXIT', roleConf:0.99, causal8:'DISMISS_OVERLAY', causalConf:0.99 });
    const text = projectWorldTo1D(w).text;
    assert.ok(text.includes(label));
    assert.equal(text.includes('✕DISMISS'), label === 'Close', text);
  }
});
