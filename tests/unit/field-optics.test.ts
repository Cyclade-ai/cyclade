import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import { auditPixelPerceptualParityOnRgb } from '../../packages/engine/src/retina/foveal-crops';

// RGB of the visible "Title" label on https://www.gutenberg.org/ebooks/
// Chromium, 1366 × 900. Only the 120 × 24 public caption was retained.
const capture =
  'eNrt17Gq4kAUxvHvBaacytZSCATS2KUUUwh2PsAUFhJMo8TKwkJBaztR5gkE8wRyESEgFqIIoqBJQGUe4e4SDO7e62XXdW91' +
  'fl0SpvkTDmeUIoQQQgj5qVKp4AHOueM4AE6nk1JqPp/PZrP4VKPRAHA4HCjgH5JSlm9SqdSPqkKI+LFWq7Xb7UwmEwSBUiqb' +
  'zWqaFp9yXRfAfr+ngE/I5/PJ3/sRdf5/nfv9vmVZURQVi0XGGADTNFer1W+dB4OBaZqc81wuJ6Wkkn/buVqtAjgej47jcM4Z' +
  'Y0KI7XZ737nVasXDXAihaRqAXq9HMZ/r/GhurNdrAIZhRFGklArDUNd1xtj5fKaeL+w8Go0AuK67uLFtG8B0OqWeL+zcbDY/' +
  '3Qk9z6OeL+zc7XYBdDqdt189WlrIc53H4zGAcrmcHKnX6+l0mla+pzvHX6WUQRAknS+Xi67rAGzbnkwmQggAhUKBYn7BsiwA' +
  '8e0vdn/vHg6H8Qrt+/79vXuxWBiGkUzmUqm02+0o5r8Iw3Cz2Xx8f71efd/3PG+5XFIlQgghhHybd72rOak=';

function readLabel() {
  const width = 120, height = 24;
  const rgb = inflateSync(Buffer.from(capture, 'base64'));
  assert.equal(rgb.length, width * height * 3);
  const label = makeBaseAtom(0, {
    tag: 'LABEL', texte: 'Title', docRect: [0, 0, width, height], inForm: true, forAttr: 'title',
  });
  Object.assign(label.optique, {
    fgRaw: [0, 0, 0, 1], fg: [0, 0, 0, 1], bg: [240, 240, 240, 1],
    contrast: 18.427342383975944, ownBgAlpha: 0, uniformDirectTextColor: true, fontSize: 16,
  });
  const { champ } = makeSyntheticWorld([makeNode(0, label)], { vw: width, vh: height }).retina;
  return { rgb, label, read() {
    auditPixelPerceptualParityOnRgb({ width, height, rgb }, champ);
    return label.texte;
  } };
}

test('retains the right-aligned native caption in the Gutenberg advanced search form', () => {
  assert.equal(readLabel().read(), 'Title');
});

test('partial, repeated, or unrelated ink does not attest a form caption', () => {
  const cut = readLabel();
  cut.rgb.fill(240, 0, 12 * 120 * 3);
  assert.equal(cut.read(), '');
  const repeated = readLabel();
  const stride = 120 * 3;
  for (let y = 4; y < 19; y++) repeated.rgb.copyWithin(y * stride, 8 * stride, 9 * stride);
  assert.equal(repeated.read(), '');
  const other = readLabel();
  other.label.optique.fgRaw = [160, 0, 0, 1];
  assert.equal(other.read(), '');
});

test('the narrow caption check stays limited to visible, plain, associated labels', () => {
  for (const change of [{ forAttr: '' }, { hasBgImage: true }, { isClipped: true },
    { ariaLabelOnly: true }, { childCount: 1 }, { tag: 'DIV' }]) {
    const sample = readLabel();
    Object.assign(sample.label, change);
    assert.equal(sample.read(), '', JSON.stringify(change));
  }
});
