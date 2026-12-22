import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import { auditPixelPerceptualParityOnRgb } from '../../packages/engine/src/retina/foveal-crops';

// Pixel fixtures keep coverage independent of the platform's installed fonts.
function visible(rows: string[], yOffset = 26, ink = 0, image = false) {
  const width = 74, height = 60;
  const atom = makeBaseAtom(0, {
    tag: 'TD', texte: 'مغلق', docRect: [0, 0, width, height], hasBgImage: image,
    tableCell: { table: 1, row: 2, cell: 3, x: 0, y: 0, width, columnHeader: false },
  });
  atom.optique.fontSize = 17;
  atom.optique.uniformDirectTextColor = true;
  const { champ } = makeSyntheticWorld([makeNode(0, atom)], { vw: width, vh: height }).retina;
  const rgb = new Uint8Array(width * height * 3).fill(255);
  rows.forEach((line, y) => {
    for (let x = 0; x < line.length; x++) {
      if (line[x] !== '#') continue;
      const offset = ((yOffset + y) * width + x + 15) * 3;
      rgb.fill(ink, offset, offset + 3);
    }
  });
  auditPixelPerceptualParityOnRgb({ width, height, rgb }, champ);
  assert.equal(champ.security?.pixelAuditedNodes, 1);
  return !!atom.texte;
}

const strokes = [
  '...............##....##............',
  '..............##.....##............',
  '....##.....##..##....##......##....',
  '....##.....##..##....##.....####...',
  '...###....###..##....##....##..##..',
  '..##....####...###..####..##..###..',
  '..#######..######....######..###...',
  '..............##.....##............',
];

test('a short painted word remains visible at both scan phases in a padded cell', () => {
  for (const y of [25, 26]) {
    assert.equal(visible(strokes, y), true);
    assert.equal(visible([...strokes.slice(0, 6), strokes[7]], y), true);
    assert.equal(visible([...strokes.slice(0, 4), strokes[3], ...strokes.slice(4)], y), true);
  }
});

test('padding never supplies evidence for blank cells, faint marks, thin strips or stripes', () => {
  assert.equal(visible([]), false);
  assert.equal(visible(strokes, 26, 247), false);
  assert.equal(visible(strokes.slice(2, 6)), false);
  assert.equal(visible(strokes.slice(2, 7)), false);
  assert.equal(visible(strokes.slice(2)), false);
  assert.equal(visible(strokes.slice(0, -1)), false);
  assert.equal(visible([...strokes.slice(0, -1), '', strokes[7]]), false);
  assert.equal(visible([...strokes.slice(0, -1), '................................##....##....##']), false);
  assert.equal(visible(strokes, 26, 0, true), false);
  assert.equal(visible(Array(56).fill('##...'.repeat(8)), 2), false);
});

test('joined submit text needs foreground pixels above the baseline, on its own opaque fill', () => {
  const rows = [
    '..   .   .++',
    '+##  #  ####.',
    ' ### +. .. ++',
    '   +#++ .##++',
    '    #++ +##++       .',
    '    .## +##++  .+ ..#',
    '   +#+#..+++#..+#.+##',
    ' +##+ #####+#########',
    '+++.   ....  ..  .  .',
  ];
  function painted(lines: string[], fg = 255, texture = false) {
    const width = 51, height = 35;
    const a = makeBaseAtom(0, {
      tag: 'INPUT', texte: 'ساقلا', inputType: 'submit', inForm: true, isSubmitButton: true,
      docRect: [0, 0, width, height], hasBgImage: texture,
    });
    Object.assign(a.optique, {
      fontSize: 13, uniformDirectTextColor: true, contrast: 8.73, opacity: 1,
      isSolidFill: true, ownBgAlpha: 1, fgRaw: [fg, fg, fg, 1], bg: [32, 32, 32, 1],
    });
    const { champ } = makeSyntheticWorld([makeNode(0, a)], { vw: width, vh: height }).retina;
    const rgb = new Uint8Array(width * height * 3).fill(32);
    lines.forEach((s, y) => Array.from(s).forEach((v, x) => {
      const p = ((y + 12) * width + x + 15) * 3;
      rgb.fill(v === '#' ? 255 : v === '+' ? 165 : v === '.' ? 75 : 32, p, p + 3);
    }));
    auditPixelPerceptualParityOnRgb({ width, height, rgb }, champ);
    assert.equal(champ.security?.pixelAuditedNodes, 1);
    return !!a.texte;
  }
  assert.ok(painted(rows));
  assert.ok(!painted(rows, 0));
  assert.ok(!painted(rows, 255, true));
  assert.ok(!painted(rows.slice(-4)));
  assert.ok(!painted([]));
  assert.ok(!painted(Array(10).fill('##...'.repeat(4))));
});

test('a compact link needs the ink above its joined baseline, including on an inherited background', () => {
  // A connected word with five wide rows and narrower ascenders.
  const text = [
    '......++......#+.......++',
    '......#+.....++++..+++.#+',
    '......++.....+++#+.+#+.#+',
    '......++.....+#++...+..++',
    '......+#......+.....++.++',
    '.+++...#....+..+.+..+#.++',
    '+###...#...++..++#..+#.++',
    '++.++..#+..+#+.#+++..#.++',
    '#####..+##############.++',
    '+##++..++#+++++++#++++.++',
    '......................+#+',
    '......................+#+',
  ];
  function seen(lines: string[], opts: { image?: boolean; otherColor?: boolean; child?: boolean; active?: boolean } = {}) {
    const width = 60, height = 42;
    const link = makeBaseAtom(0, {
      tag: 'A', texte: 'إنشاء', isNativeLink: true, href: opts.active ? '' : '/new', docRect: [0, 0, width, height],
      childCount: opts.child ? 1 : 0, hasBgImage: !!opts.image,
    });
    Object.assign(link.optique, {
      fontSize: 16, borderWidth: 1, uniformDirectTextColor: true, contrast: 3.98, opacity: 1,
      ownBgAlpha: 0, fgRaw: opts.otherColor ? [180, 0, 0, 1] : [0, 123, 255, 1], bg: [255, 255, 255, 1],
    });
    const { champ } = makeSyntheticWorld([makeNode(0, link)], { vw: width, vh: height }).retina;
    const rgb = new Uint8Array(width * height * 3).fill(255);
    lines.forEach((s, y) => Array.from(s).forEach((v, x) => {
      const p = ((y + 13) * width + x + 18) * 3;
      if (v !== '.') rgb.set(v === '#' ? [0, 123, 255] : [164, 208, 255], p);
    }));
    auditPixelPerceptualParityOnRgb({ width, height, rgb }, champ);
    return !!link.texte;
  }
  assert.ok(seen(text));
  assert.ok(seen(text, { active: true }));
  assert.ok(!seen(text, { otherColor: true }));
  assert.ok(!seen(text, { image: true }));
  assert.ok(!seen(text, { child: true }));
  assert.ok(!seen(text.slice(5, 10)));
  assert.ok(!seen(Array(5).fill('##...'.repeat(5))));
  assert.ok(!seen([]));
});

function wrapped(ys: number[], color = 0, repeated = false, textured = false) {
  const width = 140, height = 62;
  const atom = makeBaseAtom(0, {
    tag: 'A', texte: 'Restore saved items', docRect: [0, 0, width, height],
    isNativeLink: true, isClickable: true, hasBgImage: textured,
  });
  Object.assign(atom.optique, {
    fontSize: 16, fgRaw: [0, 0, 0, 1], uniformDirectTextColor: true, borderWidth: 1,
  });
  const { champ } = makeSyntheticWorld([makeNode(0, atom)], { vw: width, vh: height }).retina;
  const rgb = new Uint8Array(width * height * 3).fill(255);
  for (const y0 of ys) {
    for (let y = y0; y < y0 + 10; y++) {
      for (let x = 43; x < 97; x++) {
        const col = (x - 43 + (!repeated && y === y0 + 8 ? 2 : 0)) % 9;
        if (col >= 2 && !(col < 7 && !repeated && (y === y0 || y === y0 + 5))) continue;
        const offset = (y * width + x) * 3;
        rgb.fill(color, offset, offset + 3);
      }
    }
  }
  auditPixelPerceptualParityOnRgb({ width, height, rgb }, champ);
  return !!atom.texte;
}

test('two painted lines on compact links survive both sampling phases', () => {
  for (const top of [11, 12]) {
    assert.equal(wrapped([top, top + 24]), true);
    assert.equal(wrapped([top]), false);
    assert.equal(wrapped([top, top + 24], 249), false);
    assert.equal(wrapped([top, top + 24], 128), false);
    assert.equal(wrapped([top, top + 24], 0, true), false);
    assert.equal(wrapped([top, top + 24], 0, false, true), false);
  }
  assert.equal(wrapped([]), false);
});
