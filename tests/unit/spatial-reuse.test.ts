import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import { construireGrapheGestalt, extraireTenseursGraphe, type GrapheGestalt } from '../../packages/engine/src/retina/gestalt';
import type { ChampPhysique } from '../../packages/engine/src/retina/physics';

function orders(n: number) {
  const nodes = Array.from({ length: n }, (_, i) => makeNode(i, makeBaseAtom(i, {
    texte: 'REF-' + i, docRect: [40 + 212 * (i % 4), 36 + Math.floor(i / 4) * 55, 180, 34],
  })));
  return makeSyntheticWorld(nodes).retina.champ;
}

function check(champ: ChampPhysique, previous: GrapheGestalt | null) {
  const actual = construireGrapheGestalt(champ, previous);
  const reference = construireGrapheGestalt(champ);
  const stable = ({ dureeMs, reusedNeighborRows, ...graph }: GrapheGestalt) => graph;
  assert.deepEqual(stable(actual), stable(reference));
  assert.deepEqual(extraireTenseursGraphe(actual), extraireTenseursGraphe(reference));
  return actual;
}

test('spatial reuse checks the old and new extents, planes and node order', () => {
  const champ = orders(96);
  const first = check(champ, null);
  assert.equal(first.reusedNeighborRows, 0);
  // Public results may be changed by callers. The private index must remain valid.
  first.aretes.length = 0;
  champ.atomes[1].texte = 'Changed';
  champ.atomes[2].disabled = true;
  champ.vw = 1050;
  const second = check(champ, first);
  assert.equal(second.reusedNeighborRows, 96);
  champ.atomes[2].docRect[1] += 870;
  const moved = check(champ, second);
  assert.ok(moved.reusedNeighborRows! > 0 && moved.reusedNeighborRows! < 96);
  champ.atomes[2].docRect[3] = 1000;
  const tall = check(champ, moved);
  champ.atomes[2].zPlane = 1;
  const layer = check(champ, tall);
  champ.atomes.pop();
  const removed = check(champ, layer);
  champ.atomes.push(orders(96).atomes[95]);
  const appended = check(champ, removed);
  champ.atomes.reverse().forEach((a, i) => a.idx = i);
  assert.equal(check(champ, appended).reusedNeighborRows, 0);
});

test('seeded layout edits preserve the complete ordered graph and training tensors', () => {
  const champ = orders(80);
  let seed = 891;
  const next = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 0x100000000) * max);
  };
  let graph = check(champ, null);
  for (let frame = 0; frame < 80; frame++) {
    const edits = frame % 10 === 0 ? 35 : 1 + next(4);
    for (let i = 0; i < edits; i++) {
      const a = champ.atomes[next(champ.atomes.length)];
      a.zPlane = next(3);
      a.docRect = [next(1500) - 200, next(3000) - 600, 5 + next(900), 5 + next(1100)];
      a.vpRect = a.docRect;
    }
    graph = check(champ, graph);
  }
});
