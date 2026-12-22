import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';

function tableWorld() {
  const values = [
    ['Reference ' + 'H'.repeat(600), 'Action ' + 'A'.repeat(600)],
    ...Array.from({ length: 10 }, (_, i) => ['ITEM-' + i, 'Open']),
  ];
  return makeSyntheticWorld(values.flatMap((cells, row) => cells.map((texte, column) => {
    const id = row * 2 + column;
    const button = column === 1 && row > 0;
    const x = 120 + 470 * column, y = 110 + row * 48;
    return makeNode(id, makeBaseAtom(id, {
      tag: button ? 'BUTTON' : row === 0 ? 'TH' : 'TD',
      texte, docRect: [x, y, button ? 90 : 470, 32], isNativeButton: button,
      tableCell: { table: 1, row, cell: id, x, y, width: 470, columnHeader: row === 0 },
    }), { role40: button ? 'ACTION_BUTTON' : row === 0 ? 'TABLE_HEADER' : 'TABLE_CELL' });
  })));
}

test('a budget cut never detaches a table row from its column headings or its actions', () => {
  const world = tableWorld();
  const full = projectWorldTo1D(world).text;
  assert.equal(full.match(/ITEM-/g)?.length, 10);
  const tiny = projectWorldTo1D(world, { maxChars: 1200 }).text;
  assert.match(tiny, /truncated/);
  assert.doesNotMatch(tiny, /ITEM-|\[@|\| ---/);
  let sawPartial = false;
  for (let maxChars = 1200; maxChars <= full.length + 10; maxChars += 7) {
    const { text } = projectWorldTo1D(world, { maxChars });
    assert.ok(text.length <= maxChars);
    const rows = text.split('\n').filter(l => l.startsWith('| '));
    if (!rows.length) continue;
    assert.ok(rows.length >= 3);
    assert.deepEqual(rows, full.split('\n').filter(l => l.startsWith('| ')).slice(0, rows.length));
    if (rows.length < 12) sawPartial = true;
  }
  assert.ok(sawPartial);
});

test('hidden rows and controls on another physical layer never join visible cells', () => {
  const world = tableWorld();
  world.nodes[2].atom.opticallyInvisible = true;
  world.nodes[3].atom.occluded = true;
  world.nodes[5].atom.zPlane = 1;
  world.nodes[5].atom.fixedRootId = 35;
  const text = projectWorldTo1D(world).text;
  const [overlay, main] = text.split('## MAIN');
  assert.match(overlay, /\[@5 btn "Open"/);
  assert.doesNotMatch(main, /\[@5 |ITEM-0|\[@3 /);
  assert.match(main, /\| ITEM-1 \|  \|/);
  assert.match(main, /\| ITEM-2 \| \[@7 btn "Open"\] \|/);
});
