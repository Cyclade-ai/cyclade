import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import { evaluateEffectiveCommitGuard } from '../../packages/engine/src/hands/hands';
import { measureIconShape } from '../../packages/engine/src/retina/icon-shape';
import { alternateIconMatch, checkIconSuggestions } from '../../packages/engine/src/brain/icon-evidence';
import type { Cyclade1InferInput, Cyclade1OnnxEngine } from '../../packages/engine/src/brain/cyclade1';

const button = () =>
  makeBaseAtom(0, {
    tag: 'BUTTON',
    texte: '',
    isNativeButton: true,
    boiteParente: 2,
    docRect: [0, 0, 40, 40],
  });

test('a translated name must outrank competing icons in both readings', async () => {
  const nodes = ['add', 'user'].map((iconConcept, idx) =>
    makeNode(idx, button(), { role40: 'ICON_BUTTON', iconConcept, iconScore: 0.6 }),
  );
  const eligible = new Set(nodes);
  const { perception } = makeSyntheticWorld(nodes);
  const embeddings = new Float32Array(2 * 256);
  embeddings[0] = 1;
  embeddings[257] = 1;
  const engine = {
    infer: async () => ({ iconAlign256: embeddings, inferMs: 1 }),
    classifyIcon256: (_: unknown, idx: number) => ({ concept: nodes[idx].iconConcept, score: 0.6 }),
    encodeText256: (query: string) => {
      const v = new Float32Array(256);
      v[0] = 1;
      if (query === 'both') v[1] = 1;
      return v;
    },
  } as unknown as Cyclade1OnnxEngine;
  const input = {
    cropPixels: new Float32Array(2 * 3 * 32 * 32),
    nodeToCropSlot: new Int32Array([1, 2]),
  } as Cyclade1InferInput;
  await checkIconSuggestions(engine, input, perception, null, nodes, () => '');
  embeddings.fill(0);
  const check = (query: string, competitor: number) =>
    alternateIconMatch(engine, perception, query, nodes[0], eligible, [{ idx: 1, score: competitor }]);
  assert.equal(check('ajouter', 0.5), true);
  assert.equal(check('ajouter', 0.98), false);
  assert.equal(check('both', 0.1), false);
});

test('a predicted exit never exempts a textless button from critical context checks', () => {
  const close = makeNode(0, button(), {
    role40: 'ICON_BUTTON',
    iconConcept: 'close',
    iconScore: 0.9,
    iconConsistent: true,
  });
  const check = (texte: string, boiteParente: number) => {
    const prose = makeNode(1, makeBaseAtom(1, { texte, boiteParente, docRect: [50, 0, 250, 40] }));
    return evaluateEffectiveCommitGuard(makeSyntheticWorld([close, prose]), close);
  };
  assert.equal(check('Confirm bank transfer', 2).requiresConfirmation, true);
  assert.equal(check('Confirm bank transfer', 3).requiresConfirmation, false);
  assert.equal(check('Documentation', 2).requiresConfirmation, false);
});

test('a destructive shape match can only add protection', () => {
  const icon = makeNode(0, button(), {
    role40: 'ICON_BUTTON',
    iconConcept: 'edit',
    iconShapeMatch: 'delete',
  });
  const world = makeSyntheticWorld([icon], {
    url: 'https://example.test/checkout',
    scene12: 'CHECKOUT_PAYMENT',
  });
  assert.equal(evaluateEffectiveCommitGuard(world, icon).requiresConfirmation, true);
  icon.iconConcept = 'delete';
  icon.iconShapeMatch = 'edit';
  assert.equal(evaluateEffectiveCommitGuard(world, icon).requiresConfirmation, true);
});

test('flat glyphs are compared in either polarity and blank pixels are vetoes', () => {
  for (const bg of [0, 255]) {
    const image = { rgb: new Uint8Array(40 * 40 * 3).fill(bg), width: 40, height: 40 };
    const a = button();
    const shape = () => measureIconShape(image, a, 0, 0, 40, 40);
    assert.equal(shape(), null);
    for (let y = 10; y < 30; y++)
      for (let x = 10; x < 30; x++) {
        if ((x >= 19 && x <= 20) || (y >= 19 && y <= 20)) {
          const pos = (40 * y + x) * 3;
          image.rgb.fill(255 - bg, pos, pos + 3);
        }
      }
    const match = shape();
    assert.equal(match?.concept, 'add');
    assert.ok(match && match.score > 0.94 && match.margin > 0.06);
    assert.equal(measureIconShape(image, a, -1, 0, 40, 40), undefined);
    a.texte = 'Next';
    assert.equal(shape(), undefined);
  }
});
