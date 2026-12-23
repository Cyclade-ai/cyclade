/**
 * Unit Regression Suite — Macro-Region Rail Detection vs Row-Structured Tables.
 *
 * Verifies:
 *   1. Full-width compact row containers (`w >= 0.88 * vw`, `h <= 140px`) spanning across a
 *      vertical column gap are never split into `## LEFT_RAIL` / `## RIGHT_RAIL`, even when
 *      column 0 holds only a single row-key link.
 *   2. Row-locked left columns without shared boxes are not split into `## LEFT_RAIL` when
 *      multi-line headers offset sibling vertical centers by 6..10px (eliminates greedy
 *      Y-clustering aliasing).
 *   3. Genuine `LEFT_RAIL` sidebars with distinct container boxes or `LEFT_RAIL` model votes
 *      still partition cleanly into `## LEFT_RAIL`.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { BoiteVisuelle } from '../../packages/engine/src/retina/physics-types';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';

function makeBox(idx: number, rect: [number, number, number, number]): BoiteVisuelle {
  return {
    idx,
    backendId: 2000 + idx,
    tag: 'DIV',
    vpRect: rect,
    docRect: rect,
    paintOrder: idx + 1,
    zPlane: 0,
    fixedOrSticky: false,
    fixedRootId: 0,
    bg: [255, 255, 255, 1],
    bgDelta: 0,
    hasBorder: true,
    hasShadow: false,
    borderRadius: 0,
    scrollable: false,
    isScrim: false,
    atomes: [],
  };
}

describe('Macro-region rail detection vs row-structured table columns', () => {
  it('1. Keeps column 0 of full-width compact row containers in MAIN instead of LEFT_RAIL', () => {
    const boxes: BoiteVisuelle[] = [
      makeBox(0, [20, 520, 1200, 76]),
      makeBox(1, [20, 600, 1200, 76]),
      makeBox(2, [20, 680, 1200, 76]),
    ];
    let idx = 0;
    const nodes = [
      // Header row (no shared row box)
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Night', docRect: [290, 480, 40, 18] }), { role40: 'TABLE_HEADER', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Morning', docRect: [380, 480, 56, 18] }), { role40: 'TABLE_HEADER', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Afternoon', docRect: [470, 480, 64, 18] }), { role40: 'TABLE_HEADER', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Temperature high/low', docRect: [650, 462, 132, 36] }), { role40: 'TABLE_HEADER', region8: 'MAIN_STAGE' }),
      // Row 0 (box 0, full-width 1200px >= 0.88 * 1280, single Col-0 link)
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/today', isNativeLink: true, texte: 'Today 22 Dec.', docRect: [32, 545, 110, 22], boiteParente: 0 }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Fair', docRect: [474, 545, 48, 22], boiteParente: 0 }), { role40: 'TABLE_CELL', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: '6° / 4°', docRect: [730, 545, 60, 22], boiteParente: 0 }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
      // Row 1 (box 1)
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/wed', isNativeLink: true, texte: 'Wednesday 23 Dec.', docRect: [32, 625, 150, 22], boiteParente: 1 }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Cloudy', docRect: [290, 625, 48, 22], boiteParente: 1 }), { role40: 'TABLE_CELL', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Partly cloudy', docRect: [382, 625, 86, 22], boiteParente: 1 }), { role40: 'TABLE_CELL', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: '12° / 5°', docRect: [730, 625, 60, 22], boiteParente: 1 }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
      // Row 2 (box 2)
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/thu', isNativeLink: true, texte: 'Thursday 24 Dec.', docRect: [32, 705, 140, 22], boiteParente: 2 }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Rain', docRect: [290, 705, 40, 22], boiteParente: 2 }), { role40: 'TABLE_CELL', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Showers', docRect: [382, 705, 60, 22], boiteParente: 2 }), { role40: 'TABLE_CELL', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: '13° / 9°', docRect: [730, 705, 60, 22], boiteParente: 2 }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
    ];

    const world = makeSyntheticWorld(nodes);
    world.retina.champ.boites.push(...boxes);
    const view = projectWorldTo1D(world);
    assert.doesNotMatch(view.text, /## LEFT_RAIL/, 'Full-width compact table rows must not be split into LEFT_RAIL');
    assert.match(view.text, /Today 22 Dec\./);
    assert.match(view.text, /Wednesday 23 Dec\./);
    assert.match(view.text, /Thursday 24 Dec\./);
  });

  it('2. Keeps row-locked left column in MAIN without shared boxes even when wrapped headers offset vertical center by 9px', () => {
    let idx = 0;
    const nodes = [
      // Header row: Night (cy=511), Morning (cy=511), wrapped Temperature high/low (cy=502 -> 9px above 511)
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Night', docRect: [293, 502, 34, 18] }), { role40: 'TABLE_HEADER', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Morning', docRect: [376, 502, 52, 18] }), { role40: 'TABLE_HEADER', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Temperature high/low', docRect: [656, 484, 132, 36] }), { role40: 'TABLE_HEADER', region8: 'MAIN_STAGE' }),
      // 3 data rows aligned across the x=353 vertical gap (no boiteParente)
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/d1', isNativeLink: true, texte: 'Today 22 Dec.', docRect: [32, 555, 106, 22] }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Afternoon fair', docRect: [474, 546, 90, 40] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: '6° / 4°', docRect: [730, 555, 60, 22] }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/d2', isNativeLink: true, texte: 'Wednesday 23 Dec.', docRect: [32, 635, 150, 22] }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Morning cloudy', docRect: [382, 626, 95, 40] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: '12° / 5°', docRect: [730, 635, 60, 22] }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/d3', isNativeLink: true, texte: 'Thursday 24 Dec.', docRect: [32, 715, 133, 22] }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Morning rain', docRect: [382, 706, 90, 40] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: '13° / 9°', docRect: [730, 715, 60, 22] }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.doesNotMatch(view.text, /## LEFT_RAIL/, 'Row-locked column with wrapped sibling header must stay in MAIN');
  });

  it('3. Does not slice the rightmost column of compact row containers into RIGHT_RAIL', () => {
    const boxes: BoiteVisuelle[] = [
      makeBox(0, [20, 200, 1200, 60]),
      makeBox(1, [20, 270, 1200, 60]),
      makeBox(2, [20, 340, 1200, 60]),
      makeBox(3, [20, 410, 1200, 60]),
    ];
    let idx = 0;
    const nodes = boxes.flatMap((_, r) => {
      const y = 216 + r * 70;
      return [
        makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/item-${r}`, isNativeLink: true, texte: `Item ${r}`, docRect: [40, y, 160, 24], boiteParente: r }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
        makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `Detail description ${r}`, docRect: [260, y, 320, 24], boiteParente: r }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
        makeNode(idx, makeBaseAtom(idx++, { tag: 'BUTTON', isNativeButton: true, texte: `Open ${r}`, docRect: [1040, y, 110, 28], boiteParente: r }), { role40: 'PRIMARY_CTA', region8: 'MAIN_STAGE', interactive: true }),
      ];
    });

    const world = makeSyntheticWorld(nodes);
    world.retina.champ.boites.push(...boxes);
    const view = projectWorldTo1D(world);
    assert.doesNotMatch(view.text, /## RIGHT_RAIL/, 'Rightmost action column inside compact row containers must stay in MAIN');
  });

  it('4. Preserves genuine LEFT_RAIL sidebars even with weak model votes and 8px vertical offset from main prose', () => {
    let idx = 0;
    const nodes = [
      // Independent left nav links (cy = 130, 210, 290, 370) with weak region votes
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/cat-a', isNativeLink: true, texte: 'Electronics', docRect: [20, 120, 150, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', regionConf: 0.45, interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/cat-b', isNativeLink: true, texte: 'Books', docRect: [20, 200, 150, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', regionConf: 0.45, interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/cat-c', isNativeLink: true, texte: 'Home & Garden', docRect: [20, 280, 150, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', regionConf: 0.45, interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/cat-d', isNativeLink: true, texte: 'Sports', docRect: [20, 360, 150, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', regionConf: 0.45, interactive: true }),
      // Main content paragraphs (cy = 138, 218, 298, 378 -> 8px offset > strict 5px table row tolerance)
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Browse curated releases across all departments with instant delivery and verified reviews.', docRect: [320, 118, 700, 40] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'New seasonal picks are updated daily based on editorial testing and reader feedback.', docRect: [320, 198, 700, 40] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Compare technical specifications, dimensions, and availability side by side.', docRect: [320, 278, 700, 40] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Explore verified independent benchmarks and long-term durability reports.', docRect: [320, 358, 700, 40] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
    ];

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.match(view.text, /## LEFT_RAIL/, 'Independent left sidebar with 8px Y offset must still partition into LEFT_RAIL');
    assert.match(view.text, /## MAIN/);
  });

  it('5. Later startY scan never pulls shared compact row boxes above startY into LEFT_RAIL', () => {
    const boxes: BoiteVisuelle[] = [
      makeBox(0, [20, 96, 1200, 30]),
      makeBox(1, [20, 131, 1200, 30]),
    ];
    let idx = 0;
    const nodes = [
      // First two rows in shared compact boxes (y=100, y=135) with 15px center offset between columns
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/r0', isNativeLink: true, texte: 'Boxed Row 0', docRect: [32, 100, 140, 20], boiteParente: 0 }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Value 0', docRect: [360, 115, 220, 20], boiteParente: 0 }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/r1', isNativeLink: true, texte: 'Boxed Row 1', docRect: [32, 135, 140, 20], boiteParente: 1 }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Value 1', docRect: [360, 150, 220, 20], boiteParente: 1 }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      // Four unboxed rows below y=150 with 15px center offset
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/r2', isNativeLink: true, texte: 'Lower 2', docRect: [32, 230, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Lower body paragraph two', docRect: [360, 245, 500, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/r3', isNativeLink: true, texte: 'Lower 3', docRect: [32, 280, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Lower body paragraph three', docRect: [360, 295, 500, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/r4', isNativeLink: true, texte: 'Lower 4', docRect: [32, 330, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Lower body paragraph four', docRect: [360, 345, 500, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/r5', isNativeLink: true, texte: 'Lower 5', docRect: [32, 380, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Lower body paragraph five', docRect: [360, 395, 500, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
    ];

    const world = makeSyntheticWorld(nodes);
    world.retina.champ.boites.push(...boxes);
    const view = projectWorldTo1D(world);
    const leftRailPart = view.text.split('## LEFT_RAIL')[1] ?? '';
    assert.equal(leftRailPart.includes('Boxed Row 0'), false, 'Shared compact box row 0 must stay in MAIN');
    assert.equal(leftRailPart.includes('Boxed Row 1'), false, 'Shared compact box row 1 must stay in MAIN');
  });

  it('6. Keeps an unboxed right-hand action column aligned with 4 MAIN_STAGE rows inside MAIN', () => {
    let idx = 0;
    const ys = [120, 180, 240, 300];
    const nodes = ys.flatMap((y, r) => [
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/row-${r}`, isNativeLink: true, texte: `Record ${r}`, docRect: [40, y, 160, 24] }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `Row summary text ${r}`, docRect: [260, y, 320, 24] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'BUTTON', isNativeButton: true, texte: `Inspect ${r}`, docRect: [1080, y, 110, 24] }), { role40: 'PRIMARY_CTA', region8: 'MAIN_STAGE', interactive: true }),
    ]);

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.doesNotMatch(view.text, /## RIGHT_RAIL/, 'Unboxed row-aligned right action column with MAIN_STAGE votes must stay in MAIN');
  });

  it('7. Keeps aligned right-hand actions in MAIN even when each row also has a badge 9px above the action', () => {
    let idx = 0;
    const ys = [120, 180, 240, 300];
    const nodes = ys.flatMap((y, r) => [
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/row-${r}`, isNativeLink: true, texte: `Record ${r}`, docRect: [40, y, 160, 24] }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `Row summary text ${r}`, docRect: [260, y, 320, 24] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `New ${r}`, docRect: [1080, y - 9, 44, 16] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'BUTTON', isNativeButton: true, texte: `Inspect ${r}`, docRect: [1130, y, 110, 24] }), { role40: 'PRIMARY_CTA', region8: 'MAIN_STAGE', interactive: true }),
    ]);

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.doesNotMatch(view.text, /## RIGHT_RAIL/, 'Offset badge above aligned right-hand action must not hide row alignment');
  });

  it('8. Does not split a top-of-viewport shared compact row box spanning Y=60..108', () => {
    const boxes: BoiteVisuelle[] = [makeBox(0, [20, 60, 1200, 48])];
    let idx = 0;
    const nodes = [
      // Top shared compact box (Y=60..108): left atom at Y=76, right atom at Y=60 (above Y=64!)
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/top', isNativeLink: true, texte: 'Top Shared Row', docRect: [32, 76, 140, 20], boiteParente: 0 }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: 'Top Shared Right', docRect: [360, 60, 220, 20], boiteParente: 0 }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      // Unboxed rail + main below Y=160 with 15px center offset
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/l1', isNativeLink: true, texte: 'Lower 1', docRect: [32, 180, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Lower body paragraph one', docRect: [360, 195, 500, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/l2', isNativeLink: true, texte: 'Lower 2', docRect: [32, 230, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Lower body paragraph two', docRect: [360, 245, 500, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/l3', isNativeLink: true, texte: 'Lower 3', docRect: [32, 280, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Lower body paragraph three', docRect: [360, 295, 500, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: '/l4', isNativeLink: true, texte: 'Lower 4', docRect: [32, 330, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: 'Lower body paragraph four', docRect: [360, 345, 500, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
    ];

    const world = makeSyntheticWorld(nodes);
    world.retina.champ.boites.push(...boxes);
    const view = projectWorldTo1D(world);
    const leftRailPart = view.text.split('## LEFT_RAIL')[1] ?? '';
    assert.equal(leftRailPart.includes('Top Shared Row'), false, 'Top-of-viewport shared compact row must not split into LEFT_RAIL');
  });

  it('9. Low-confidence rail vote (0.45) on one aligned row does not reopen later-scan split into RIGHT_RAIL', () => {
    let idx = 0;
    const ys = [120, 180, 245, 310];
    const nodes = ys.flatMap((y, r) => [
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/row-${r}`, isNativeLink: true, texte: `Record ${r}`, docRect: [40, y, 160, 24] }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `Row summary text ${r}`, docRect: [260, y, 320, 24] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(
        idx,
        makeBaseAtom(idx++, { tag: 'SPAN', texte: `Tag ${r}`, docRect: [1020, y, 50, 20] }),
        r === 1
          ? { role40: 'PROSE_BLOCK', region8: 'RIGHT_RAIL', regionConf: 0.45 }
          : { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' },
      ),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'BUTTON', isNativeButton: true, texte: `Inspect ${r}`, docRect: [1080, y, 110, 24] }), { role40: 'PRIMARY_CTA', region8: 'MAIN_STAGE', interactive: true }),
    ]);

    const world = makeSyntheticWorld(nodes);
    const view = projectWorldTo1D(world);
    assert.doesNotMatch(view.text, /## RIGHT_RAIL/, 'Sub-threshold 0.45 rail vote must not reopen later-scan split');
  });

  it('10. Later scan does not reopen a vetoed column when shorter lower-row labels shift the gap midpoint', () => {
    let idx = 0;
    const rows: Array<{ y: number; leftW: number }> = [
      { y: 80, leftW: 240 },
      { y: 120, leftW: 240 },
      { y: 235, leftW: 150 },
      { y: 385, leftW: 150 },
    ];
    const nodes = rows.flatMap(({ y, leftW }, r) => [
      makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/l-${r}`, isNativeLink: true, texte: `Key ${r}`, docRect: [20, y, leftW, 20] }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `Sub ${r}`, docRect: [20, y + 2, 60, 16] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `Value ${r}`, docRect: [450, y, 220, 20] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `Metric ${r}`, docRect: [720, y, 120, 20] }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
    ]);

    const world = makeSyntheticWorld(nodes, { vw: 1200 });
    const view = projectWorldTo1D(world);
    assert.doesNotMatch(view.text, /## LEFT_RAIL/, 'Shifted gap midpoint in lower rows of a vetoed column must stay in MAIN');
  });

  it('11. Upper aligned table stays in MAIN while an independent lower sidebar below it still lands in LEFT_RAIL', () => {
    let idx = 0;
    const nodes = [
      // 8 aligned table rows at y=68..166 (gap [300, 450])
      ...Array.from({ length: 8 }, (_, r) => {
        const y = 68 + r * 14;
        return [
          makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `RowKey ${r}`, docRect: [20, y, 280, 12] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
          makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `RowVal ${r}`, docRect: [450, y, 240, 12] }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
        ];
      }).flat(),
      // 4 independent sidebar items at y=300..450 (gap [160, 470]) with neighboring prose offset by 16px
      ...Array.from({ length: 4 }, (_, i) => {
        const y = 300 + i * 50;
        return [
          makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/side-${i}`, isNativeLink: true, texte: `Sidebar Item ${i}`, docRect: [20, y, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', regionConf: 0.45, interactive: true }),
          makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: `Independent article paragraph number ${i} below the summary table.`, docRect: [470, y + 16, 620, 36] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
        ];
      }).flat(),
    ];

    const world = makeSyntheticWorld(nodes, { vw: 1280 });
    const view = projectWorldTo1D(world);
    assert.match(view.text, /## LEFT_RAIL/, 'Independent lower sidebar below an upper table must still partition into LEFT_RAIL');
    const leftRailPart = view.text.split('## LEFT_RAIL')[1] ?? '';
    for (let i = 0; i < 4; i++) {
      assert.ok(leftRailPart.includes(`Sidebar Item ${i}`), `Expected Sidebar Item ${i} in LEFT_RAIL`);
    }
    for (let r = 0; r < 8; r++) {
      assert.equal(leftRailPart.includes(`RowKey ${r}`), false, `Upper table RowKey ${r} must remain in MAIN`);
    }
  });

  it('12. Shifted wider lower gutter ([160, 800], midpoint 480) still never retreats above an upper vetoed table ([300, 450])', () => {
    let idx = 0;
    const nodes = [
      // 8 aligned table rows at y=68..166 (gap [300, 450], compact RowVal width 20 -> ends at x=470 < 480)
      ...Array.from({ length: 8 }, (_, r) => {
        const y = 68 + r * 14;
        return [
          makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `RowKey ${r}`, docRect: [20, y, 280, 12] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
          makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `V${r}`, docRect: [450, y, 20, 12] }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
        ];
      }).flat(),
      // 4 independent sidebar items at y=300..450 with lower prose shifted right to x=800 (gutter [160, 800], midpoint 480)
      ...Array.from({ length: 4 }, (_, i) => {
        const y = 300 + i * 50;
        return [
          makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/side-${i}`, isNativeLink: true, texte: `Sidebar Item ${i}`, docRect: [20, y, 140, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', regionConf: 0.45, interactive: true }),
          makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: `Independent article paragraph number ${i} shifted right.`, docRect: [800, y + 16, 420, 36] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
        ];
      }).flat(),
    ];

    const world = makeSyntheticWorld(nodes, { vw: 1280 });
    const view = projectWorldTo1D(world);
    assert.match(view.text, /## LEFT_RAIL/);
    const leftRailPart = view.text.split('## LEFT_RAIL')[1] ?? '';
    for (let i = 0; i < 4; i++) {
      assert.ok(leftRailPart.includes(`Sidebar Item ${i}`), `Expected Sidebar Item ${i} in LEFT_RAIL`);
    }
    for (let r = 0; r < 8; r++) {
      assert.equal(leftRailPart.includes(`RowKey ${r}`), false, `Upper table RowKey ${r} must NOT retreat into LEFT_RAIL`);
    }
  });

  it('13. Disjoint lower gutter ([450, 545]) past both upper table columns ([240, 335], col2 ends 355) never pulls upper table into LEFT_RAIL', () => {
    let idx = 0;
    const nodes = [
      // 8 aligned upper table rows at y=68..166: col0 [20, 240], gap [240, 335], col1 [335, 355]
      ...Array.from({ length: 8 }, (_, r) => {
        const y = 68 + r * 14;
        return [
          makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `UpperKey ${r}`, docRect: [20, y, 220, 12] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
          makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `U${r}`, docRect: [335, y, 20, 12] }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
        ];
      }).flat(),
      // 4 lower sidebar items at y=300..450 with disjoint gutter [450, 545] (cutX = 497.5 < 1280 * 0.40 = 512)
      ...Array.from({ length: 4 }, (_, i) => {
        const y = 300 + i * 50;
        return [
          makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/side-${i}`, isNativeLink: true, texte: `Lower Sidebar ${i}`, docRect: [20, y, 430, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', regionConf: 0.45, interactive: true }),
          makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: `Lower main article paragraph ${i} right of disjoint gutter.`, docRect: [545, y + 16, 700, 36] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
        ];
      }).flat(),
    ];

    const world = makeSyntheticWorld(nodes, { vw: 1280 });
    const view = projectWorldTo1D(world);
    assert.match(view.text, /## LEFT_RAIL/);
    const leftRailPart = view.text.split('## LEFT_RAIL')[1] ?? '';
    for (let i = 0; i < 4; i++) {
      assert.ok(leftRailPart.includes(`Lower Sidebar ${i}`), `Expected Lower Sidebar ${i} in LEFT_RAIL`);
    }
    for (let r = 0; r < 8; r++) {
      assert.equal(leftRailPart.includes(`UpperKey ${r}`), false, `Upper table UpperKey ${r} must remain in MAIN`);
      assert.equal(leftRailPart.includes(`U${r}`), false, `Upper table U${r} must remain in MAIN`);
    }
  });

  it('14. Disjoint lower sidebar starting right of upper table ([360, 450], gutter [450, 545]) never pulls upper plain-prose table into LEFT_RAIL', () => {
    let idx = 0;
    const nodes = [
      // 8 aligned upper table rows with plain PROSE_BLOCK (no METRIC_VALUE!): col0 [20, 240], gap [240, 335], col1 [335, 355]
      ...Array.from({ length: 8 }, (_, r) => {
        const y = 68 + r * 14;
        return [
          makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `PlainKey ${r}`, docRect: [20, y, 220, 12] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
          makeNode(idx, makeBaseAtom(idx++, { tag: 'SPAN', texte: `P${r}`, docRect: [335, y, 20, 12] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
        ];
      }).flat(),
      // 4 lower sidebar items at [360, 450] (does not cover [240, 335]!) + lower main at [545, 1245] (gutter [450, 545])
      ...Array.from({ length: 4 }, (_, i) => {
        const y = 300 + i * 50;
        return [
          makeNode(idx, makeBaseAtom(idx++, { tag: 'A', href: `/side2-${i}`, isNativeLink: true, texte: `SideNav ${i}`, docRect: [360, y, 90, 20] }), { role40: 'NAV_LINK', region8: 'MAIN_STAGE', regionConf: 0.45, interactive: true }),
          makeNode(idx, makeBaseAtom(idx++, { tag: 'P', texte: `Lower article text ${i} right of disjoint gutter.`, docRect: [545, y + 16, 700, 36] }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
        ];
      }).flat(),
    ];

    const world = makeSyntheticWorld(nodes, { vw: 1280 });
    const view = projectWorldTo1D(world);
    assert.match(view.text, /## LEFT_RAIL/);
    const leftRailPart = view.text.split('## LEFT_RAIL')[1] ?? '';
    for (let i = 0; i < 4; i++) {
      assert.ok(leftRailPart.includes(`SideNav ${i}`), `Expected SideNav ${i} in LEFT_RAIL`);
    }
    for (let r = 0; r < 8; r++) {
      assert.equal(leftRailPart.includes(`PlainKey ${r}`), false, `Upper table PlainKey ${r} must remain in MAIN`);
      assert.equal(leftRailPart.includes(`P${r}`), false, `Upper table P${r} must remain in MAIN`);
    }
  });
});
