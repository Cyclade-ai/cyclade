import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { buildDenseNeighbors } from '../../packages/engine/src/brain/cyclade1';
import { PieceIndex } from '../../packages/engine/src/brain/piece-index';
import { decodePngRgb } from '../../packages/engine/src/retina/foveal-crops';

test('packed Potion lookup preserves equal-hash keys, duplicates, zero and UTF-16 boundaries', () => {
  // 3wg008 and iu935v have equal length and the same 32-bit FNV-1a hash.
  const table = new PieceIndex('3wg008\t27\niu935v\t42\n▁漢😀\t12\ninvalid\n3wg008\t0\n▶\t314');
  assert.equal(table.size, 4);
  assert.equal(table.get('iu935v'), 42);
  assert.equal(table.get('3wg008'), 0);
  assert.equal(table.get('A▁漢😀B', 1, 5), 12);
  assert.equal(table.get('A▁漢😀B', 1, 4), undefined);
  assert.equal(table.get('▶'), 314);
  assert.equal(table.get('invalid'), undefined);
  assert.equal(new PieceIndex('').get('unknown'), undefined);
});

test('packed Potion lookup agrees with Map for a multilingual stress vocabulary', () => {
  const values = new Map<string, number>();
  for (let i = 0; i < 20000; i++)
    values.set(['Réf', '▁東京', '👋🏽', 'مفتاح', 'e\u0301'][i % 5] + i, Math.imul(i, 1234567) >>> 0);
  const index = new PieceIndex([...values].map(([piece, id]) => piece + '\t' + id).join('\n'));
  assert.equal(index.size, values.size);
  for (const [piece, value] of values) {
    assert.equal(index.get(piece), value);
    assert.equal(index.get('x' + piece + 'y', 1, piece.length + 1), value);
    assert.equal(index.get(piece + '!'), undefined);
  }
});

// Write only the chunks consumed by the decoder. The fixtures have no dependency
// on a browser version, a PNG library, or the user's model pack.
function chunk(name: string, data: Uint8Array) {
  const buf = Buffer.alloc(data.length + 12);
  buf.writeUInt32BE(data.length);
  buf.write(name, 4, 'ascii');
  buf.set(data, 8);
  return buf;
}
function png(width: number, height: number, color: number, rows: Uint8Array, palette?: Uint8Array) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = color;
  const compressed = deflateSync(rows);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    ...(palette ? [chunk('PLTE', palette)] : []),
    chunk('IDAT', compressed.subarray(0, 2)),
    chunk('IDAT', compressed.subarray(2)),
    chunk('IEND', new Uint8Array()),
  ]);
}
function predict(a: number, b: number, c: number) {
  const p = a + b - c;
  const best = Math.min(Math.abs(p - a), Math.abs(p - b), Math.abs(p - c));
  return Math.abs(p - a) === best ? a : Math.abs(p - b) === best ? b : c;
}
test('in-place screenshot decoding preserves every RGB byte across five filters and five color types', () => {
  const palette = Uint8Array.from({ length: 768 }, (_, i) => (i * 31 + 183) & 255);
  for (const [type, channels] of [
    [0, 1],
    [2, 3],
    [3, 1],
    [4, 2],
    [6, 4],
  ]) {
    for (const width of [1, 2, 3, 4, 5, 11, 127, 1280]) {
      for (const first of [0, 1, 2, 3, 4]) {
        const height = 11,
          stride = width * channels;
        const pixels = Uint8Array.from({ length: height * stride }, (_, i) => (i * 197 + (i >> 4) + 251) & 255);
        const encoded = new Uint8Array(height * (stride + 1));
        const expected = new Uint8Array(width * height * 3);
        for (let y = 0; y < height; y++) {
          const filter = (first + y) % 5;
          encoded[y * (stride + 1)] = filter;
          for (let x = 0; x < stride; x++) {
            const i = y * stride + x;
            const a = x >= channels ? pixels[i - channels] : 0,
              b = y ? pixels[i - stride] : 0,
              c = y && x >= channels ? pixels[i - stride - channels] : 0;
            encoded[i + y + 1] = pixels[i] - [0, a, b, Math.floor((a + b) / 2), predict(a, b, c)][filter];
            if (x % channels === 0) {
              for (let k = 0; k < 3; k++)
                expected[(i / channels) * 3 + k] =
                  type === 3 ? palette[3 * pixels[i] + k] : pixels[i + (channels > 2 ? k : 0)];
            }
          }
        }
        const input = png(width, height, type, encoded, palette);
        const snapshot = Buffer.from(input);
        const result = decodePngRgb(input);
        assert.ok(result);
        assert.deepEqual(result.rgb, expected);
        assert.equal(result.rgb.buffer.byteLength, expected.length);
        assert.deepEqual(input, snapshot);
      }
    }
  }
});

test('an oversized deflate stream, a truncated row and unknown filters fail closed', () => {
  for (const bytes of [new Uint8Array(100000), new Uint8Array(3), Uint8Array.of(5, 0, 0, 0)]) {
    assert.equal(decodePngRgb(png(1, 1, 2, bytes)), null);
  }
});

test('dense rows keep input order until full and rank overflow stably with the original precision', () => {
  const sources = Int32Array.from([0, -1, 21, ...Array.from({ length: 14 }, (_, i) => i + 1)]);
  const features = new Float32Array(sources.length * 32);
  for (let i = 0; i < sources.length; i++) {
    features[i * 32] = 100 + sources[i];
    features[i * 32 + 26] = 1;
  }
  // With float32 priority storage, 4 - 1e-8 would tie with 4.
  features[3 * 32 + 12] = 1e-8;
  features[4 * 32 + 27] = 1;
  features[16 * 32 + 13] = 1;
  const row = (n: number) => buildDenseNeighbors(18, sources.slice(0, n), new Int32Array(n), features);
  for (const [result, ids] of [
    [row(3), []],
    [row(14), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
    [row(17), [2, 14, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
  ] as const) {
    assert.equal(result.nbrIdx[0], 0n);
    assert.equal(result.nbrMask[0], 1);
    assert.deepEqual([...result.nbrIdx.slice(1, 1 + ids.length)].map(Number), ids);
    for (let i = 0; i < 11; i++) {
      assert.equal(result.nbrMask[i + 1], i < ids.length ? 1 : 0);
      assert.equal(result.nbrEdgeFeat[(i + 1) * 32], i < ids.length ? 100 + ids[i] : 0);
    }
    assert.equal(result.nbrIdx[12], 1n);
  }
});
