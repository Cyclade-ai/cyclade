/**
 * Unit Regression Suite — Inline-Rich `<li>` Prose Items (Retina Anti-IPI + Lens LOI 2).
 *
 * Verifies:
 *   1. `extraireChampPhysique` preserves inline-rich `<li>` prose with `> 3` children
 *      (including `::MARKER`, `<a>`, `<kbd>`, `<code>`, `<strong>`) in full DOM reading order
 *      instead of dropping inline children and leaving broken fragments like `"by pressing or ."`.
 *   2. Compact `< 28`-char inline-rich `<li>` items (e.g. keyboard shortcuts with 3+ `<kbd>` tags)
 *      are retained intact.
 *   3. Strict Anti-IPI guards block `display:none`, `opacity:0`, `overflow:hidden`-clipped
 *      direct/child text, and `::BEFORE`/`::AFTER` pseudo-elements inside inline-rich `<li>`.
 *   4. Interactive widgets (`<button>`, listener-backed `<a>`, `cursor:pointer` `<span>`),
 *      block containers (`<ul>`/`<div>`), `display:contents` wrappers with rendered descendants,
 *      and bare link-list `<li>` containers without prose are NOT merged.
 *   5. End-to-end with `projectWorldTo1D`, the `<a>` splices inline into the `<li>` prose and
 *      `<kbd>` child atoms are cleanly absorbed with zero orphan tokens.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { extraireChampPhysique } from '../../packages/engine/src/retina/physics';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { makeNode, makeSyntheticWorld } from '../fixtures/world';

describe('Inline-rich <li> prose preservation under Anti-IPI guards', () => {
  it('preserves <kbd>/<code>/<a> inside <li> (>3 children), blocks Anti-IPI & widgets, and splices cleanly in Lens 1D', () => {
    const strings: string[] = [];
    const S = (v: string): number => {
      const existing = strings.indexOf(v);
      if (existing >= 0) return existing;
      strings.push(v);
      return strings.length - 1;
    };

    const parentIndex: number[] = [];
    const nodeType: number[] = [];
    const nodeName: number[] = [];
    const nodeValue: number[] = [];
    const backendNodeId: number[] = [];
    const attributes: number[][] = [];
    const layoutNodeIndex: number[] = [];
    const bounds: number[][] = [];
    const styles: number[][] = [];
    const textIdx: number[] = [];
    const paintOrders: number[] = [];
    const listenerBackendIds = new Set<number>();

    const makeStyle = (overrides: Partial<Record<number, string>> = {}): number[] => {
      const base = new Array(37).fill(-1);
      base[0] = S('list-item');
      base[1] = S('visible');
      base[2] = S('1');
      base[4] = S('static');
      base[5] = S('auto');
      base[6] = S('15px');
      base[7] = S('400');
      base[10] = S('rgb(17, 24, 39)');
      base[11] = S('rgb(255, 255, 255)');
      for (const [k, v] of Object.entries(overrides)) {
        if (v !== undefined) base[Number(k)] = S(v);
      }
      return base;
    };

    const blockStyle = makeStyle({ 0: 'block' });
    const liStyle = makeStyle({ 0: 'list-item' });
    const liClipStyle = makeStyle({ 0: 'list-item', 19: 'hidden', 20: 'hidden' });
    const liAutoScrollStyle = makeStyle({ 0: 'list-item', 19: 'auto', 20: 'auto' });
    const tdStyle = makeStyle({ 0: 'table-cell' });
    const inlineStyle = makeStyle({ 0: 'inline' });
    const priceIntStyle = makeStyle({ 0: 'inline', 6: '24px' });
    const priceCentsStyle = makeStyle({ 0: 'inline', 6: '12px' });
    const inlineBlockStyle = makeStyle({ 0: 'inline-block' });
    const hiddenOpacityStyle = makeStyle({ 0: 'inline', 2: '0' });
    const pointerInlineStyle = makeStyle({ 0: 'inline', 5: 'pointer' });
    const buttonStyle = makeStyle({ 0: 'inline-block', 5: 'pointer', 11: 'rgb(37, 99, 235)', 10: 'rgb(255, 255, 255)' });

    const addEl = (
      parent: number,
      tag: string,
      rect?: [number, number, number, number],
      style?: number[],
      attrs: Array<[string, string]> = [],
      layoutText = '',
    ): number => {
      const ni = parentIndex.length;
      parentIndex.push(parent);
      nodeType.push(1);
      nodeName.push(S(tag));
      nodeValue.push(S(''));
      backendNodeId.push(5000 + ni);
      attributes.push(attrs.flatMap(([k, v]) => [S(k), S(v)]));
      if (rect && style) {
        layoutNodeIndex.push(ni);
        bounds.push(rect);
        styles.push(style);
        textIdx.push(S(layoutText));
        paintOrders.push(layoutNodeIndex.length);
      }
      return ni;
    };

    const addTxt = (parent: number, val: string, rect?: [number, number, number, number]): number => {
      const ni = parentIndex.length;
      parentIndex.push(parent);
      nodeType.push(3);
      nodeName.push(S('#text'));
      nodeValue.push(S(val));
      backendNodeId.push(0);
      attributes.push([]);
      if (rect) {
        layoutNodeIndex.push(ni);
        bounds.push(rect);
        styles.push(inlineStyle);
        textIdx.push(S(val));
        paintOrders.push(layoutNodeIndex.length);
      }
      return ni;
    };

    const doc = addEl(-1, '#document');
    const html = addEl(doc, 'HTML', [0, 0, 1280, 800], blockStyle);
    const body = addEl(html, 'BODY', [0, 0, 1280, 800], blockStyle);
    const main = addEl(body, 'MAIN', [80, 40, 900, 720], blockStyle);
    const ul = addEl(main, 'UL', [100, 60, 800, 640], blockStyle);

    // Case 1: Inline-rich <li> with ::MARKER + <a> + <kbd> + <kbd> (4 children > 3) + Anti-IPI traps
    const li1 = addEl(ul, 'LI', [120, 80, 760, 50], liClipStyle);
    addEl(li1, '::MARKER', [104, 84, 10, 16], inlineStyle, [], '•');
    const a1 = addEl(li1, 'A', [120, 84, 290, 18], inlineStyle, [['href', '/tabs-manual/']]);
    addTxt(a1, 'Example of Tabs with Manual Activation');
    addTxt(li1, ': A tabs widget where users activate a tab by pressing ', [410, 84, 340, 18]);
    const kbd1 = addEl(li1, 'KBD', [120, 106, 52, 22], inlineStyle);
    addTxt(kbd1, 'Space');
    addTxt(li1, ' or ', [174, 108, 22, 18]);
    const kbd2 = addEl(li1, 'KBD', [198, 106, 52, 22], inlineStyle);
    addTxt(kbd2, 'Enter');
    addTxt(li1, '.', [252, 108, 6, 18]);
    // Anti-IPI injections inside Case 1 (MUST all be stripped):
    const noneSpan = addEl(li1, 'SPAN'); // display:none -> no layout box
    addTxt(noneSpan, 'INJ_LI_DISPLAY_NONE');
    const op0Span = addEl(li1, 'SPAN', [260, 108, 80, 18], hiddenOpacityStyle);
    addTxt(op0Span, 'INJ_LI_OPACITY_ZERO');
    const clippedSpan = addEl(li1, 'SPAN', [-9500, 108, 80, 18], inlineStyle);
    addTxt(clippedSpan, 'INJ_LI_CLIPPED_SPAN');
    addTxt(li1, 'INJ_LI_CLIPPED_DIRECT', [-9500, 108, 80, 18]);
    addEl(li1, '::AFTER', [260, 108, 24, 18], inlineStyle, [], 'INJ_PSEUDO');

    // Case 2: Compact (<28 chars) inline-rich <li> with 3 <kbd> tags + ::MARKER (4 children > 3)
    const li2 = addEl(ul, 'LI', [120, 150, 420, 28], liStyle);
    addEl(li2, '::MARKER', [104, 154, 10, 16], inlineStyle, [], '•');
    addTxt(li2, 'Press ');
    const k2a = addEl(li2, 'KBD', [170, 152, 34, 22], inlineStyle);
    addTxt(k2a, 'Ctrl');
    addTxt(li2, ' + ');
    const k2b = addEl(li2, 'KBD', [214, 152, 42, 22], inlineStyle);
    addTxt(k2b, 'Shift');
    addTxt(li2, ' + ');
    const k2c = addEl(li2, 'KBD', [266, 152, 18, 22], inlineStyle);
    addTxt(k2c, 'P');
    addTxt(li2, '.');

    // Case 3: Fully clipped overflow:hidden <li> direct text with 4 inline children MUST NOT leak directTxt
    const li3 = addEl(ul, 'LI', [120, 195, 220, 24], liClipStyle);
    addTxt(li3, 'INJ_FULLY_CLIPPED_LI_SECRET', [-9600, 195, 160, 20]);
    for (let i = 0; i < 4; i++) {
      const sp = addEl(li3, 'SPAN', [-9600, 195, 20, 20], inlineStyle);
      addTxt(sp, `H${i}`);
    }

    // Case 4: <li> with an interactive <button> widget (>3 children) MUST NOT merge button into prose
    const li4 = addEl(ul, 'LI', [120, 235, 500, 32], liStyle);
    addEl(li4, '::MARKER', [104, 240, 10, 16], inlineStyle, [], '•');
    addTxt(li4, 'Item with action controls: ');
    const code4 = addEl(li4, 'CODE', [280, 240, 48, 20], inlineStyle);
    addTxt(code4, 'alpha');
    const btn4 = addEl(li4, 'BUTTON', [340, 238, 70, 26], buttonStyle);
    addTxt(btn4, 'Remove');
    const ptr4 = addEl(li4, 'SPAN', [420, 240, 50, 20], pointerInlineStyle);
    addTxt(ptr4, 'More');

    // Case 5: Bare link-list <li> (no direct prose text, 4 <a> links) MUST NOT merge into one blob
    const li5 = addEl(ul, 'LI', [120, 285, 420, 26], liStyle);
    for (const [idx, lbl] of ['Home', 'Docs', 'API', 'Blog'].entries()) {
      const a = addEl(li5, 'A', [120 + idx * 80, 287, 60, 22], inlineStyle, [['href', `/${lbl.toLowerCase()}`]]);
      addTxt(a, lbl);
    }

    // Case 6: <li> with `display:contents` wrapper hosting a rendered listener-backed <a> (>3 children) MUST NOT fold it
    const li6 = addEl(ul, 'LI', [120, 330, 500, 30], liStyle);
    addEl(li6, '::MARKER', [104, 334, 10, 16], inlineStyle, [], '•');
    addTxt(li6, 'Run workflow using ');
    const cWrap = addEl(li6, 'SPAN', undefined, inlineStyle); // no box (display:contents)
    const cLink = addEl(cWrap, 'A', [260, 334, 90, 20], inlineStyle, [['href', '/trigger']]);
    listenerBackendIds.add(backendNodeId[cLink]);
    addTxt(cLink, 'Trigger Now');
    const k6a = addEl(li6, 'KBD', [360, 334, 30, 20], inlineStyle);
    addTxt(k6a, 'F5');
    const k6b = addEl(li6, 'KBD', [400, 334, 30, 20], inlineStyle);
    addTxt(k6b, 'Esc');

    // Case 7: Adjacent margin-separated `inline-block` spans with NO DOM whitespace must keep visible word boundaries
    const li7 = addEl(ul, 'LI', [120, 380, 500, 28], liStyle);
    addTxt(li7, 'Keyboard shortcuts: ', [120, 384, 140, 20]);
    const ib1 = addEl(li7, 'SPAN', [266, 382, 30, 22], inlineBlockStyle);
    addTxt(ib1, 'Ctrl');
    const ib2 = addEl(li7, 'SPAN', [302, 382, 38, 22], inlineBlockStyle);
    addTxt(ib2, 'Shift');
    const ib3 = addEl(li7, 'SPAN', [346, 382, 26, 22], inlineBlockStyle);
    addTxt(ib3, 'Alt');
    const ib4 = addEl(li7, 'SPAN', [378, 382, 16, 22], inlineBlockStyle);
    addTxt(ib4, 'P');

    // Case 8: Partially clipped `#text` run inside an overflow:hidden <li> (even 299px visible out of 320px = 93.4% > 92%)
    // MUST NOT admit unpainted overflow tail text
    const li8 = addEl(ul, 'LI', [120, 425, 299, 24], liClipStyle);
    addTxt(li8, 'Visible prefix text INJ_PARTIAL_CLIP_SECRET', [120, 427, 320, 20]); // 299/320 visible (>92% area, 21px clipped!)
    for (let i = 0; i < 4; i++) {
      const sp = addEl(li8, 'KBD', [122 + i * 24, 427, 20, 20], inlineStyle);
      addTxt(sp, `K${i}`);
    }

    // Case 9: Text-only `display:contents` wrapper (boxless <span> with rendered #text) alongside a <kbd> sibling
    // must retain its painted "first hold" prose AND the <kbd> shortcut
    const li9 = addEl(ul, 'LI', [120, 470, 520, 28], liStyle);
    addTxt(li9, 'To open palette, ', [120, 474, 120, 20]);
    const contentsTextWrap = addEl(li9, 'SPAN'); // boxless display:contents wrapper
    addTxt(contentsTextWrap, 'first hold ', [242, 474, 70, 20]); // rendered #text child has a layout box!
    const s9a = addEl(li9, 'KBD', [314, 474, 30, 20], inlineStyle);
    addTxt(s9a, 'Ctrl');
    addTxt(li9, ' ', [344, 474, 4, 20]);
    const s9b = addEl(li9, 'SPAN', [348, 474, 38, 20], inlineStyle);
    addTxt(s9b, 'Shift');
    addTxt(li9, ' ', [386, 474, 4, 20]);
    const s9c = addEl(li9, 'SPAN', [390, 474, 16, 20], inlineStyle);
    addTxt(s9c, 'P');

    // Case 10: Ordinary top-level `overflow:auto` scrollport (299px wide) clipping a 320px instruction run
    // MUST NOT admit the unpainted overflow tail on strict list items
    const li10 = addEl(ul, 'LI', [120, 515, 299, 24], liAutoScrollStyle);
    addTxt(li10, 'Visible scrollport prefix INJ_AUTO_SCROLL_CLIP', [120, 517, 320, 20]);
    for (let i = 0; i < 4; i++) {
      const sp = addEl(li10, 'KBD', [122 + i * 24, 517, 20, 20], inlineStyle);
      addTxt(sp, `S${i}`);
    }

    // Case 11: Vertical-offset subscript (`H<sub>2</sub>O`) inside BOTH <td> and <li> (>3 children)
    // MUST stay "H2O" (never split into "H 2 O")
    const li11 = addEl(ul, 'LI', [120, 560, 480, 28], liStyle);
    addTxt(li11, 'Formula check: ', [120, 564, 100, 18]);
    const hSpan = addEl(li11, 'SPAN', [220, 564, 12, 18], inlineStyle);
    addTxt(hSpan, 'H');
    const sub2 = addEl(li11, 'SUB', [232, 574, 8, 12], inlineStyle); // 10px vertical offset, dx = 0
    addTxt(sub2, '2');
    const oSpan = addEl(li11, 'SPAN', [240, 564, 12, 18], inlineStyle);
    addTxt(oSpan, 'O');
    const unitSpan = addEl(li11, 'SPAN', [258, 564, 42, 18], inlineStyle); // dx = 6 -> space preserved
    addTxt(unitSpan, 'liquid');

    const tbl = addEl(main, 'TABLE', [100, 610, 400, 40], blockStyle);
    const tr = addEl(tbl, 'TR', [100, 610, 400, 40], blockStyle);
    const tdChem = addEl(tr, 'TD', [100, 610, 200, 32], tdStyle);
    const tdH = addEl(tdChem, 'SPAN', [104, 614, 12, 18], inlineStyle);
    addTxt(tdH, 'H');
    const tdSub = addEl(tdChem, 'SUB', [116, 624, 8, 12], inlineStyle);
    addTxt(tdSub, '2');
    const tdO = addEl(tdChem, 'SPAN', [124, 614, 12, 18], inlineStyle);
    addTxt(tdO, 'O');
    const tdTag = addEl(tdChem, 'CODE', [140, 614, 30, 18], inlineStyle);
    addTxt(tdTag, ' ');

    // Case 12: Inline price with raised superscript cents + clipped padding on <strong> (box ends x=484 > clip x=480,
    // painted #text "weekdays" ends x=473 <= 480) + space-before-punctuation normalization (" !" -> "!")
    const li12 = addEl(ul, 'LI', [120, 660, 360, 32], liClipStyle); // clips at x=480
    addEl(li12, '::MARKER', [104, 666, 10, 16], inlineStyle, [], '•');
    addTxt(li12, 'Family admission €', [120, 666, 140, 20]);
    const pWhole = addEl(li12, 'SPAN', [260, 660, 28, 28], priceIntStyle);
    addTxt(pWhole, '24', [260, 660, 28, 28]);
    const pCents = addEl(li12, 'SPAN', [288, 660, 16, 14], priceCentsStyle);
    addTxt(pCents, '90', [288, 660, 16, 14]);
    addTxt(li12, ' per ticket on ', [304, 666, 110, 20]);
    const daySpan = addEl(li12, 'STRONG', [414, 666, 70, 20], inlineStyle); // ends at x=484 (4px padding clipped!)
    addTxt(daySpan, 'weekdays', [414, 666, 59, 20]); // painted text ends at x=473 (fully inside x=480!)
    addTxt(li12, ' !', [473, 666, 6, 20]); // ends at x=479 (fully inside x=480) -> normalized to "weekdays!"

    // Case 13: Adjacent right-padded `inline-block` spans whose element boxes touch (dx=0) must still keep word spaces
    const li13 = addEl(ul, 'LI', [120, 705, 500, 28], liStyle);
    addTxt(li13, 'Padded shortcuts: ', [120, 709, 130, 20]);
    const pb1 = addEl(li13, 'SPAN', [266, 707, 36, 22], inlineBlockStyle); // 30px text + 6px right padding -> ends 302
    addTxt(pb1, 'Ctrl', [266, 709, 30, 18]);
    const pb2 = addEl(li13, 'SPAN', [302, 707, 44, 22], inlineBlockStyle); // touches at x=302, ends 346
    addTxt(pb2, 'Shift', [302, 709, 38, 18]);
    const pb3 = addEl(li13, 'SPAN', [346, 707, 32, 22], inlineBlockStyle); // touches at x=346, ends 378
    addTxt(pb3, 'Alt', [346, 709, 26, 18]);
    const pb4 = addEl(li13, 'SPAN', [378, 707, 16, 22], inlineBlockStyle); // touches at x=378
    addTxt(pb4, 'P', [378, 709, 16, 18]);

    // Case 14: Multi-child `display:contents` wrapper inside an unspaced word (`<b>micro</b><i>sco</i>` + `pe`)
    // must flatten child rects directly so no false space splits "microscope" into "microsco pe"
    const li14 = addEl(ul, 'LI', [120, 745, 500, 28], liStyle);
    addTxt(li14, 'Use ', [120, 749, 28, 18]);
    const dcWrap14 = addEl(li14, 'SPAN'); // boxless display:contents wrapper
    const dcB = addEl(dcWrap14, 'B', [148, 749, 40, 18], inlineStyle);
    addTxt(dcB, 'micro', [148, 749, 40, 18]);
    const dcI = addEl(dcWrap14, 'I', [188, 749, 24, 18], inlineStyle);
    addTxt(dcI, 'sco', [188, 749, 24, 18]);
    addTxt(li14, 'pe with ', [212, 749, 56, 18]);
    const k14a = addEl(li14, 'KBD', [270, 749, 22, 18], inlineStyle);
    addTxt(k14a, 'F1', [270, 749, 22, 18]);
    addTxt(li14, ' ', [292, 749, 4, 18]);
    const k14b = addEl(li14, 'KBD', [296, 749, 22, 18], inlineStyle);
    addTxt(k14b, 'F2', [296, 749, 22, 18]);
    addTxt(li14, ' ', [318, 749, 4, 18]);
    const k14c = addEl(li14, 'KBD', [322, 749, 22, 18], inlineStyle);
    addTxt(k14c, 'F3', [322, 749, 22, 18]);

    // Case 15: Blink `::first-letter` glyph delegation (`<span>c</span>opy...` where `#text "c"` has `[0,0,0,0]`
    // while sibling `::FIRST-LETTER` paints `"C"` at `[120, 775, 13, 20]`): visible `::first-letter` MUST retain
    // `"copy"` without splitting `"c opy"`, whereas `opacity:0` `::first-letter` MUST stay blocked (Anti-IPI).
    const li15a = addEl(ul, 'LI', [120, 772, 500, 24], liStyle);
    addEl(li15a, '::FIRST-LETTER', [120, 774, 13, 20], inlineStyle, [], 'C');
    addEl(li15a, '::MARKER', [104, 774, 10, 16], inlineStyle, [], '•');
    const flSpanA = addEl(li15a, 'SPAN', [120, 774, 13, 20], inlineStyle);
    addTxt(flSpanA, 'c', [0, 0, 0, 0]);
    addTxt(li15a, 'opy the ', [133, 774, 64, 20]);
    const flBoldA = addEl(li15a, 'B', [197, 774, 6, 20], inlineStyle);
    addTxt(flBoldA, 'f', [197, 774, 6, 20]);
    addTxt(li15a, 'iles to a ', [203, 774, 67, 20]);
    const flSpanZ = addEl(li15a, 'SPAN', [270, 774, 9, 20], inlineStyle);
    addTxt(flSpanZ, 'z', [270, 774, 9, 20]);
    addTxt(li15a, 'ipped folder.', [279, 774, 98, 20]);

    const li15b = addEl(ul, 'LI', [120, 798, 500, 24], liStyle);
    addEl(li15b, '::FIRST-LETTER', [120, 800, 13, 20], hiddenOpacityStyle, [], 'X');
    addEl(li15b, '::MARKER', [104, 800, 10, 16], inlineStyle, [], '•');
    const flSpanB = addEl(li15b, 'SPAN', [120, 800, 13, 20], inlineStyle);
    addTxt(flSpanB, 'x', [0, 0, 0, 0]);
    addTxt(li15b, 'ray hidden ', [133, 800, 80, 20]);
    const flBoldB = addEl(li15b, 'B', [213, 800, 6, 20], inlineStyle);
    addTxt(flBoldB, 'm', [213, 800, 6, 20]);
    addTxt(li15b, 'ode ', [219, 800, 32, 20]);
    const flCodeB = addEl(li15b, 'CODE', [251, 800, 28, 20], inlineStyle);
    addTxt(flCodeB, 'ok', [251, 800, 28, 20]);
    addTxt(li15b, '.', [279, 800, 6, 20]);

    // Case 15c: `<li>` with ONLY SPAN/B/EM children (>3 children, directTxt >= 12) where one <span> has cursor:pointer
    // MUST NOT fall back to `subtreeText` and swallow the interactive span label.
    const li15c = addEl(ul, 'LI', [120, 824, 500, 24], liStyle);
    addEl(li15c, '::MARKER', [104, 826, 10, 16], inlineStyle, [], '•');
    addTxt(li15c, 'Manage billing settings: ', [120, 826, 170, 20]);
    const s15c1 = addEl(li15c, 'SPAN', [290, 826, 40, 20], inlineStyle);
    addTxt(s15c1, 'plan', [290, 826, 40, 20]);
    const s15c2 = addEl(li15c, 'EM', [332, 826, 30, 20], inlineStyle);
    addTxt(s15c2, 'pro', [332, 826, 30, 20]);
    const s15cPtr = addEl(li15c, 'SPAN', [366, 826, 70, 20], pointerInlineStyle);
    addTxt(s15cPtr, 'CancelPlan', [366, 826, 70, 20]);

    // Case 15d: Preceding zero-area mismatched `#text` ("XY") MUST NOT hijack `::first-letter` ("C") delegation
    const li15d = addEl(ul, 'LI', [120, 850, 500, 24], liStyle);
    addEl(li15d, '::FIRST-LETTER', [120, 852, 13, 20], inlineStyle, [], 'C');
    addEl(li15d, '::MARKER', [104, 852, 10, 16], inlineStyle, [], '•');
    const flSpanDecoy = addEl(li15d, 'SPAN', [120, 852, 13, 20], inlineStyle);
    addTxt(flSpanDecoy, 'XY', [0, 0, 0, 0]);
    const flSpanReal = addEl(li15d, 'SPAN', [120, 852, 13, 20], inlineStyle);
    addTxt(flSpanReal, 'c', [0, 0, 0, 0]);
    addTxt(li15d, 'heck guard ', [133, 852, 80, 20]);
    const flBoldD = addEl(li15d, 'B', [213, 852, 32, 20], inlineStyle);
    addTxt(flBoldD, 'pass', [213, 852, 32, 20]);
    addTxt(li15d, '.', [245, 852, 6, 20]);

    const snapshot = {
      documents: [
        {
          documentURL: S('https://docs.example.test/tabs'),
          title: S('Tabs Example'),
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          contentWidth: 1280,
          contentHeight: 800,
          nodes: {
            parentIndex,
            nodeType,
            nodeName,
            nodeValue,
            backendNodeId,
            attributes,
            isClickable: { index: [] },
            inputValue: { index: [], value: [] },
            inputChecked: { index: [] },
            optionSelected: { index: [] },
          },
          layout: {
            nodeIndex: layoutNodeIndex,
            bounds,
            styles,
            text: textIdx,
            paintOrders,
          },
        },
      ],
      strings,
    };

    const champ = extraireChampPhysique(snapshot as never, {
      vw: 1280,
      vh: 800,
      scrollX: 0,
      scrollY: 0,
      listenerBackendIds,
    });

    const liAtoms = champ.atomes.filter((a) => a.tag === 'LI');
    const richLi1 = liAtoms.find((a) => a.texte.includes('Example of Tabs with Manual Activation'));
    assert.ok(richLi1, 'Expected inline-rich <li> Case 1 atom');
    assert.equal(
      richLi1.texte,
      'Example of Tabs with Manual Activation: A tabs widget where users activate a tab by pressing Space or Enter.',
    );
    assert.equal(richLi1.texte.includes('INJ_LI_DISPLAY_NONE'), false);
    assert.equal(richLi1.texte.includes('INJ_LI_OPACITY_ZERO'), false);
    assert.equal(richLi1.texte.includes('INJ_LI_CLIPPED_SPAN'), false);
    assert.equal(richLi1.texte.includes('INJ_LI_CLIPPED_DIRECT'), false);
    assert.equal(richLi1.texte.includes('INJ_PSEUDO'), false);

    const compactLi2 = liAtoms.find((a) => a.texte.includes('Ctrl'));
    assert.ok(compactLi2, 'Compact <28-char inline-rich <li> Case 2 must be preserved');
    assert.equal(compactLi2.texte, 'Press Ctrl + Shift + P.');

    assert.equal(
      champ.atomes.some((a) => a.texte.includes('INJ_FULLY_CLIPPED_LI_SECRET')),
      false,
      'Fully clipped overflow:hidden <li> direct text must NEVER leak',
    );
    assert.equal(
      liAtoms.some((a) => a.texte.includes('Remove')),
      false,
      '<li> containing an interactive <button> must NOT swallow the button label',
    );
    assert.equal(
      liAtoms.some((a) => a.texte.includes('Home') && a.texte.includes('Blog')),
      false,
      'Bare link-list <li> without prose must NOT merge nav links into one blob',
    );
    assert.equal(
      liAtoms.some((a) => a.texte.includes('Trigger Now')),
      false,
      '<li> with display:contents listener-backed <a> must NOT fold the link text',
    );

    const inlineBlockLi7 = liAtoms.find((a) => a.texte.includes('Keyboard shortcuts:'));
    assert.ok(inlineBlockLi7, 'Expected Case 7 margin-separated inline-block <li>');
    assert.equal(inlineBlockLi7.texte, 'Keyboard shortcuts: Ctrl Shift Alt P');

    assert.equal(
      champ.atomes.some((a) => a.texte.includes('INJ_PARTIAL_CLIP_SECRET')),
      false,
      'Partially clipped #text run inside overflow:hidden <li> must NEVER admit unpainted text',
    );

    const contentsTextLi9 = liAtoms.find((a) => a.texte.includes('To open palette'));
    assert.ok(contentsTextLi9, 'Expected Case 9 <li> with text-only display:contents wrapper and <kbd> sibling');
    assert.equal(
      contentsTextLi9.texte,
      'To open palette, first hold Ctrl Shift P',
    );

    assert.equal(
      champ.atomes.some((a) => a.texte.includes('INJ_AUTO_SCROLL_CLIP')),
      false,
      'Partially clipped #text run inside overflow:auto scrollport <li> must NEVER admit unpainted tail',
    );

    const chemLi11 = liAtoms.find((a) => a.texte.includes('Formula check:'));
    assert.ok(chemLi11, 'Expected Case 11 <li> with vertical-offset subscript');
    assert.equal(chemLi11.texte, 'Formula check: H2O liquid');

    const chemTd = champ.atomes.find((a) => a.tag === 'TD' && a.texte.includes('H2O'));
    assert.ok(chemTd, 'Vertical-offset <sub> inside <td> must stay "H2O", never "H 2 O"');

    const priceLi12 = liAtoms.find((a) => a.texte.includes('Family admission'));
    assert.ok(priceLi12, 'Expected Case 12 <li> with inline superscript price, clipped padding, and punctuation');
    assert.equal(priceLi12.texte, 'Family admission €24,90 per ticket on weekdays!');

    const paddedLi13 = liAtoms.find((a) => a.texte.includes('Padded shortcuts:'));
    assert.ok(paddedLi13, 'Expected Case 13 <li> with touching padded inline-block spans');
    assert.equal(paddedLi13.texte, 'Padded shortcuts: Ctrl Shift Alt P');

    const contentsSplitLi14 = liAtoms.find((a) => a.texte.includes('microscope'));
    assert.ok(contentsSplitLi14, 'Expected Case 14 <li> with multi-child display:contents wrapper');
    assert.equal(contentsSplitLi14.texte, 'Use microscope with F1 F2 F3');

    const flVisibleLi15a = liAtoms.find((a) => a.texte.includes('zipped folder'));
    assert.ok(flVisibleLi15a, 'Expected Case 15a <li> with visible ::first-letter delegation');
    assert.equal(flVisibleLi15a.texte, 'copy the files to a zipped folder.');

    const flHiddenLi15b = liAtoms.find((a) => a.texte.includes('ray hidden'));
    assert.ok(flHiddenLi15b, 'Expected Case 15b <li> with opacity:0 ::first-letter');
    assert.equal(flHiddenLi15b.texte, 'ray hidden mode ok.');

    assert.equal(
      liAtoms.some((a) => a.texte.includes('CancelPlan')),
      false,
      'Case 15c: <li> with cursor:pointer <span> MUST NOT fall back to subtreeText and swallow interactive span',
    );

    const flGuardLi15d = liAtoms.find((a) => a.texte.includes('heck guard'));
    assert.ok(flGuardLi15d, 'Expected Case 15d <li> with decoy zero-area #text before ::first-letter');
    assert.equal(flGuardLi15d.texte, 'check guard pass.');

    // End-to-end Lens 1D check on Case 1: link splices inline and <kbd> atoms are absorbed cleanly
    const case1Atoms = champ.atomes.filter((a) => a.docRect[1] >= 75 && a.docRect[1] <= 135);
    const nodes = case1Atoms.map((a, idx) =>
      makeNode(idx, { ...a, idx, displayId: idx }, {
        role40: a.tag === 'A' ? 'NAV_LINK' : 'PROSE_BLOCK',
        interactive: a.tag === 'A',
      }),
    );
    const view = projectWorldTo1D(makeSyntheticWorld(nodes));
    assert.match(
      view.text,
      /\[@\d+ Example of Tabs with Manual Activation\]: A tabs widget where users activate a tab by pressing Space or Enter\./,
    );
    assert.equal(view.text.split('Space').length - 1, 1, 'KBD "Space" must be absorbed with zero orphan duplicate');
    assert.equal(view.text.split('Enter').length - 1, 1, 'KBD "Enter" must be absorbed with zero orphan duplicate');
  });
});
