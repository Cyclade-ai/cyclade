/**
 * Unit Regression Suite — Multi-line & Inline-Rich HTML Tables (Retina + Lens 1D).
 *
 * Verifies:
 *   1. `projectWorldTo1D` keeps explicit multi-line wrapped HTML table rows (`rowH` 65..240px)
 *      and top-aligned short-key / tall-value cell pairs intact as a single Markdown table
 *      instead of flushing at `rowH > 64` and scrambling columns via XY-Cut.
 *   2. Vertically stacked cells in the SAME column never merge into one row even when their
 *      bounding boxes are tall.
 *   3. `extraireChampPhysique` preserves inline-rich `<td>` cells containing `> 3` inline markup
 *      children (`<code>`, `<strong>`, `<a>`) with their full DOM-ordered text, while still
 *      rejecting layout `<td>` cells that contain nested block/table containers.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { CausalGuardVerdict, Cyclade1Perception } from '../../packages/engine/src/brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../../packages/engine/src/brain/world';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { extraireChampPhysique, type AtomeVisuel, type ChampPhysique } from '../../packages/engine/src/retina/physics';

function makeAtom(
  idx: number,
  tag: string,
  texte: string,
  docRect: [number, number, number, number],
  partial: Partial<AtomeVisuel> = {},
): AtomeVisuel {
  return {
    idx,
    backendId: 900 + idx,
    tag,
    inputType: '',
    roleAttr: '',
    valeur: '',
    placeholder: '',
    href: '',
    clickPoint: [docRect[0] + docRect[2] * 0.5, docRect[1] + docRect[3] * 0.5],
    vpRect: docRect,
    docRect,
    texte,
    paintOrder: idx + 1,
    zPlane: 0,
    fixedOrSticky: false,
    fixedRootId: 0,
    inViewport: true,
    offscreenBelow: false,
    occludedRatio: 0,
    occluded: false,
    occludedBy: 0,
    occludesOthers: false,
    optique: {
      fontSize: 14,
      fontWeight: tag === 'TH' ? 600 : 400,
      italic: false,
      strikethrough: false,
      underline: false,
      fg: [17, 24, 39, 1],
      bg: [255, 255, 255, 1],
      ownBgAlpha: 1,
      bgDelta: 0,
      contrast: 15,
      hasBorder: true,
      borderWidth: 1,
      borderRadius: 0,
      hasShadow: false,
      isSolidFill: false,
      redSalience: 0,
      greenSalience: 0,
      accentSalience: 0,
      opacity: 1,
    },
    cursorPointer: false,
    isClickable: false,
    hasListener: false,
    isNativeInput: false,
    isNativeButton: false,
    isNativeLink: false,
    isNativeSelect: false,
    isNativeCheckRadio: false,
    isEditable: false,
    checked: null,
    selected: false,
    disabled: false,
    expanded: null,
    required: false,
    invalid: false,
    boiteParente: -1,
    childCount: 0,
    displayId: idx,
    ...partial,
  };
}

function makeTableNode(idx: number, atom: AtomeVisuel, role40: CycladeNode['role40'] = 'TABLE_CELL'): CycladeNode {
  const guard: CausalGuardVerdict = {
    nodeIdx: idx,
    role40,
    roleConf: 0.9,
    scene12: 'ARTICLE_DOC',
    predictedCausal: 'NO_EFFECT',
    causalConf: 0.9,
    pCommitAction: 0,
    pCommitCta: 0,
    pDismissOverlay: 0,
    pObstacleExit: 0,
    isDisabled: false,
    isDisabledVisual: false,
    isInvalid: false,
    isLoading: false,
    requiresConfirmation: false,
    reason: 'safe',
    enablesTargets: [],
    revealsTargets: [],
    controlsTargets: [],
    boundErrorSources: [],
  };
  return {
    idx,
    atom,
    role40,
    roleConf: 0.9,
    region8: 'MAIN_STAGE',
    regionConf: 0.9,
    parent2d: -1,
    readingScore: 0.5,
    causal8: 'NO_EFFECT',
    causalConf: 0.9,
    state12: {
      filled: 0,
      dirty: 0,
      valid: 0,
      invalid: 0,
      disabledDom: 0,
      disabledVisual: 0,
      selected: 0,
      checked: 0,
      expanded: 0,
      focused: 0,
      required: 0,
      loading: 0,
    },
    delta8: 'UNCHANGED',
    deltaConf: 0.9,
    anchor128: new Float32Array(128),
    guard,
    interactive: false,
  };
}

function makeWorld(nodes: CycladeNode[]): CycladeWorld {
  const champ: ChampPhysique = {
    vw: 1280,
    vh: 800,
    scrollX: 0,
    scrollY: 0,
    docWidth: 1280,
    docHeight: 900,
    pageBg: [255, 255, 255, 1],
    atomes: nodes.map((n) => n.atom),
    boites: [],
    scrim: null,
    plansZ: [0],
    dureeMs: 1,
    security: { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} },
  };
  return {
    url: 'https://docs.example.test/spec',
    title: 'Model Specification',
    viewport: { width: 1280, height: 800 },
    deviceViewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0, docWidth: 1280, docHeight: 900 },
    dpr: 1,
    timestampMs: Date.now(),
    loading: false,
    captureMs: 1,
    inferMs: 1,
    potionLoaded: true,
    scene12: 'ARTICLE_DOC',
    sceneConf: 0.9,
    semanticSimilarity: null,
    pageChanged: false,
    noOpAction: false,
    temporalMode: false,
    hasScrim: false,
    occludedCount: 0,
    blockingOverlay: false,
    nativeWebMcp: [],
    nodes,
    edges: {
      labeledBy: new Map(),
      errorsOf: new Map(),
      headedBy: new Map(),
      valueOf: new Map(),
      sameEntity: new Map(),
      mediaOf: new Map(),
      textOfSection: new Map(),
      enables: new Map(),
      unlockedBy: new Map(),
      reveals: new Map(),
      controls: new Map(),
    },
    perception: {} as Cyclade1Perception,
    retina: {
      url: 'https://docs.example.test/spec',
      title: 'Model Specification',
      viewport: { width: 1280, height: 800 },
      scroll: { x: 0, y: 0, docWidth: 1280, docHeight: 900 },
      champ,
      graphe: { regions: [], grilles: [], aretes: [], ordreLecture: [] },
      captureMs: 1,
      nativeWebMcp: [],
    } as unknown as CycladeWorld['retina'],
    labelOf: (i: number) => nodes[i]?.atom.texte ?? '',
    matchAnchor128: () => null,
    similarTo: () => [],
  };
}

describe('Multi-line & inline-rich HTML tables (Retina + Lens 1D)', () => {
  it('renders wrapped multi-line HTML table rows (>64px tall, top-aligned short key vs tall value) as one aligned Markdown table', () => {
    const nodes: CycladeNode[] = [
      // Row 0: Header (h=42)
      makeTableNode(0, makeAtom(0, 'TH', 'Field', [20, 60, 120, 42]), 'TABLE_HEADER'),
      makeTableNode(1, makeAtom(1, 'TH', 'Specification', [140, 60, 480, 42]), 'TABLE_HEADER'),
      // Row 1: Compact row (h=42)
      makeTableNode(2, makeAtom(2, 'TD', 'Model Name', [20, 102, 120, 42]), 'TABLE_CELL'),
      makeTableNode(3, makeAtom(3, 'TD', 'Cyclade-1 (cyclade-1-int8.onnx)', [140, 102, 480, 42]), 'TABLE_CELL'),
      // Row 2: 2-line wrapped row (h=67 > 64)
      makeTableNode(4, makeAtom(4, 'TD', 'Release Version', [20, 144, 120, 67]), 'TABLE_CELL'),
      makeTableNode(5, makeAtom(5, 'TD', 'v1.0.0 (December 2026)', [140, 144, 480, 67]), 'TABLE_CELL'),
      // Row 3: Top-aligned short key (h=22, y=220..242) next to 5-line wrapped value (h=142, y=211..353)
      makeTableNode(6, makeAtom(6, 'STRONG', 'Parameters / Size', [24, 220, 100, 22]), 'TABLE_HEADER'),
      makeTableNode(
        7,
        makeAtom(7, 'TD', '28.4M learned weights -> 29.7 MiB INT8 ONNX (57.3 MiB full pack)', [140, 211, 480, 142]),
        'TABLE_CELL',
      ),
      // Row 4: Multi-line latency row (h=93)
      makeTableNode(8, makeAtom(8, 'TD', 'CPU Latency', [20, 353, 120, 93]), 'TABLE_CELL'),
      makeTableNode(
        9,
        makeAtom(9, 'TD', '10.86 ms ONNX (4t) · 13.14 ms (2t) · ~95-250 ms end-to-end observe()', [140, 353, 480, 93]),
        'TABLE_CELL',
      ),
    ];

    const view = projectWorldTo1D(makeWorld(nodes));
    assert.match(view.text, /\| Field \| Specification \|/);
    assert.match(view.text, /\| Model Name \| Cyclade-1 \(cyclade-1-int8\.onnx\) \|/);
    assert.match(view.text, /\| Release Version \| v1\.0\.0 \(December 2026\) \|/);
    assert.match(
      view.text,
      /\| Parameters \/ Size \| 28\.4M learned weights -> 29\.7 MiB INT8 ONNX \(57\.3 MiB full pack\) \|/,
    );
    assert.match(
      view.text,
      /\| CPU Latency \| 10\.86 ms ONNX \(4t\) · 13\.14 ms \(2t\) · ~95-250 ms end-to-end observe\(\) \|/,
    );
  });

  it('never merges vertically stacked cells in the same column across rowspan rows or converts non-DOM grids on a single TABLE_CELL guess', () => {
    // 1) 3-column table with rowspan=2 left cell (y=40..160) beside two stacked 60px right-hand rows (y=40..100 & y=100..160)
    const spanNodes: CycladeNode[] = [
      makeTableNode(0, makeAtom(0, 'TH', 'Group', [20, 0, 120, 36]), 'TABLE_HEADER'),
      makeTableNode(1, makeAtom(1, 'TH', 'Metric', [140, 0, 160, 36]), 'TABLE_HEADER'),
      makeTableNode(2, makeAtom(2, 'TH', 'Value', [300, 0, 140, 36]), 'TABLE_HEADER'),
      makeTableNode(3, makeAtom(3, 'TD', 'Core', [20, 40, 120, 120]), 'TABLE_CELL'),
      makeTableNode(4, makeAtom(4, 'TD', 'Row A', [140, 40, 160, 60]), 'TABLE_CELL'),
      makeTableNode(5, makeAtom(5, 'TD', '10 ms', [300, 40, 140, 60]), 'TABLE_CELL'),
      makeTableNode(6, makeAtom(6, 'TD', 'Row B', [140, 100, 160, 60]), 'TABLE_CELL'),
      makeTableNode(7, makeAtom(7, 'TD', '20 ms', [300, 100, 140, 60]), 'TABLE_CELL'),
    ];
    const spanView = projectWorldTo1D(makeWorld(spanNodes));
    const rowALine = spanView.text.split('\n').find((l) => l.includes('Row A')) ?? '';
    const rowBLine = spanView.text.split('\n').find((l) => l.includes('Row B')) ?? '';
    assert.ok(rowALine.startsWith('|'), `Expected Row A in Markdown table:\n${spanView.text}`);
    assert.ok(rowBLine.startsWith('|'), `Expected Row B to remain inside the SAME Markdown table (not flushed to prose):\n${spanView.text}`);
    assert.equal(
      rowALine.includes('Row B'),
      false,
      `Row B (stacked in same column) must NEVER merge into Row A line:\n${spanView.text}`,
    );

    // 1b) Standard 2-column table with rowspan=2 followed by a full 2-column row
    const span2ColNodes: CycladeNode[] = [
      makeTableNode(0, makeAtom(0, 'TH', 'Group', [20, 0, 120, 36]), 'TABLE_HEADER'),
      makeTableNode(1, makeAtom(1, 'TH', 'Metric', [140, 0, 160, 36]), 'TABLE_HEADER'),
      makeTableNode(2, makeAtom(2, 'TD', 'Core', [20, 40, 120, 120]), 'TABLE_CELL'),
      makeTableNode(3, makeAtom(3, 'TD', 'Row A', [140, 40, 160, 60]), 'TABLE_CELL'),
      makeTableNode(4, makeAtom(4, 'TD', 'Row B', [140, 100, 160, 60]), 'TABLE_CELL'),
      makeTableNode(5, makeAtom(5, 'TD', 'Extra', [20, 160, 120, 40]), 'TABLE_CELL'),
      makeTableNode(6, makeAtom(6, 'TD', 'Row C', [140, 160, 160, 40]), 'TABLE_CELL'),
    ];
    const span2ColView = projectWorldTo1D(makeWorld(span2ColNodes));
    const row2ALine = span2ColView.text.split('\n').find((l) => l.includes('Row A')) ?? '';
    const row2BLine = span2ColView.text.split('\n').find((l) => l.includes('Row B')) ?? '';
    const row2CLine = span2ColView.text.split('\n').find((l) => l.includes('Row C')) ?? '';
    assert.ok(row2ALine.startsWith('|'), `Expected 2-col Row A in Markdown table:\n${span2ColView.text}`);
    assert.ok(row2BLine.startsWith('|'), `Expected 2-col rowspan continuation Row B to stay in Markdown table:\n${span2ColView.text}`);
    assert.ok(row2CLine.startsWith('|') && row2CLine.includes('Extra'), `Expected full row after rowspan continuation to stay in the SAME Markdown table:\n${span2ColView.text}`);
    assert.equal(row2ALine.includes('Row B'), false, `2-col Row B must NOT merge into Row A:\n${span2ColView.text}`);

    // 2) Ordinary 3-row DIV grid where row 1 is 110px tall and gets a single neural TABLE_CELL prediction
    const gridNodes: CycladeNode[] = [
      makeTableNode(0, makeAtom(0, 'DIV', 'Card Left 1', [20, 40, 220, 110]), 'TABLE_CELL'),
      makeTableNode(1, makeAtom(1, 'DIV', 'Card Right 1', [280, 40, 220, 110]), 'PROSE_BLOCK'),
      makeTableNode(2, makeAtom(2, 'DIV', 'Card Left 2', [20, 160, 220, 48]), 'PROSE_BLOCK'),
      makeTableNode(3, makeAtom(3, 'DIV', 'Card Right 2', [280, 160, 220, 48]), 'PROSE_BLOCK'),
      makeTableNode(4, makeAtom(4, 'DIV', 'Card Left 3', [20, 220, 220, 48]), 'PROSE_BLOCK'),
      makeTableNode(5, makeAtom(5, 'DIV', 'Card Right 3', [280, 220, 220, 48]), 'PROSE_BLOCK'),
    ];
    const gridView = projectWorldTo1D(makeWorld(gridNodes));
    assert.doesNotMatch(
      gridView.text,
      /\| Card Left 1 \| Card Right 1 \|/,
      `Model-only TABLE_CELL guess on a 110px DIV grid row must NOT promote it into a Markdown table:\n${gridView.text}`,
    );
  });

  it('extracts visible inline-rich <td> text while blocking display:none/opacity:0 hidden descendants, CSS blocks, and interactive widgets', () => {
    const strings: string[] = [];
    const S = (v: string) => {
      const idx = strings.indexOf(v);
      if (idx >= 0) return idx;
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

    const baseStyle = new Array(37).fill(-1);
    baseStyle[0] = S('table-cell');
    baseStyle[1] = S('visible');
    baseStyle[2] = S('1');
    baseStyle[6] = S('14px');
    baseStyle[7] = S('400');
    baseStyle[10] = S('rgb(17, 24, 39)');
    baseStyle[11] = S('rgb(255, 255, 255)');
    const inlineStyle = [...baseStyle];
    inlineStyle[0] = S('inline');
    const opacityZeroStyle = [...inlineStyle];
    opacityZeroStyle[2] = S('0');
    const overflowClipStyle = [...inlineStyle];
    overflowClipStyle[19] = S('hidden');
    overflowClipStyle[20] = S('hidden');
    const blockStyle = [...baseStyle];
    blockStyle[0] = S('block');

    const addEl = (
      parent: number,
      tag: string,
      rect?: [number, number, number, number],
      st = baseStyle,
      attrs: Array<[string, string]> = [],
    ) => {
      const ni = parentIndex.length;
      parentIndex.push(parent);
      nodeType.push(1);
      nodeName.push(S(tag));
      nodeValue.push(-1);
      backendNodeId.push(1000 + ni);
      const flatAttrs: number[] = [];
      for (const [k, v] of attrs) flatAttrs.push(S(k), S(v));
      attributes.push(flatAttrs);
      if (rect) {
        layoutNodeIndex.push(ni);
        bounds.push(rect);
        styles.push(st);
        textIdx.push(-1);
        paintOrders.push(layoutNodeIndex.length);
      }
      return ni;
    };
    const addTxt = (parent: number, val: string, rect?: [number, number, number, number]) => {
      const ni = parentIndex.length;
      parentIndex.push(parent);
      nodeType.push(3);
      nodeName.push(S('#text'));
      nodeValue.push(S(val));
      backendNodeId.push(1000 + ni);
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

    const html = addEl(-1, 'HTML', [0, 0, 1280, 800]);
    const body = addEl(html, 'BODY', [0, 0, 1280, 800]);
    const table = addEl(body, 'TABLE', [20, 40, 600, 420]);
    const tr = addEl(table, 'TR', [20, 40, 600, 90]);
    const td = addEl(tr, 'TD', [140, 40, 480, 90]);

    // 5 inline <code> children (with ::BEFORE/::AFTER pseudo-elements carrying generated text) + hidden IPI descendants!
    const c1 = addEl(td, 'CODE', [148, 48, 70, 18], inlineStyle);
    const bef1 = addEl(c1, '::BEFORE');
    addTxt(bef1, 'PSEUDO_TICK');
    addTxt(c1, '10.86 ms');
    const aft1 = addEl(c1, '::AFTER');
    addTxt(aft1, 'PSEUDO_TICK');
    addTxt(td, ' ONNX (4t) · ');
    // P0 Anti-IPI: display:none descendant (NO layout entry!) with 65 unrendered descendants must NEVER leak into td.texte
    // AND must NOT exhaust the widget scan budget or suppress the visible inline-rich cell!
    const dispNoneSpan = addEl(td, 'SPAN', undefined, inlineStyle);
    addTxt(dispNoneSpan, 'INJ_DISPLAY_NONE_SECRET');
    for (let i = 0; i < 65; i++) {
      addEl(dispNoneSpan, 'SPAN', undefined, inlineStyle);
    }
    // P0 Anti-IPI: opacity:0 descendant (WITH layout entry) must NEVER leak into td.texte
    const opZeroSpan = addEl(td, 'SPAN', [220, 48, 60, 18], opacityZeroStyle);
    addTxt(opZeroSpan, 'INJ_OPACITY_ZERO_SECRET');
    // P1 Anti-IPI: ancestor overflow:hidden clipping a child shifted outside its box must NEVER leak
    const clipParent = addEl(td, 'SPAN', [220, 48, 40, 18], overflowClipStyle);
    const clippedOutSpan = addEl(clipParent, 'SPAN', [500, 48, 60, 18], inlineStyle);
    addTxt(clippedOutSpan, 'INJ_OVERFLOW_CLIPPED_SECRET');
    // P1 Anti-IPI: visible overflow:hidden element whose #text fragment itself is shifted outside its box (e.g. text-indent:-9999px)
    const textIndentSpan = addEl(td, 'SPAN', [220, 48, 40, 18], overflowClipStyle);
    addTxt(textIndentSpan, 'INJ_TEXT_GEOM_CLIPPED_SECRET', [-9700, 48, 80, 18]);
    // P2 Whitespace: trailing space INSIDE <code> before `(2t)` must NOT be trimmed away during recursion
    const c2 = addEl(td, 'CODE', [280, 48, 70, 18], inlineStyle);
    addTxt(c2, '13.14 ms ');
    addTxt(td, '(2t) · ');
    const c3 = addEl(td, 'CODE', [380, 48, 88, 18], inlineStyle);
    addTxt(c3, '~95-250 ms');
    addTxt(td, ' end-to-end ');
    const c4 = addEl(td, 'CODE', [148, 74, 80, 18], inlineStyle);
    addTxt(c4, 'observe()');
    addTxt(td, ' ');
    const c5 = addEl(td, 'CODE', [240, 74, 40, 18], inlineStyle);
    addTxt(c5, 'CPU');

    // Case 2: Layout <td> containing nested <div> blocks (>3 children) must NOT become an inline-rich TD atom
    const tr2 = addEl(table, 'TR', [20, 140, 600, 100]);
    const layoutTd = addEl(tr2, 'TD', [20, 140, 600, 100]);
    for (let i = 0; i < 4; i++) {
      const d = addEl(layoutTd, 'DIV', [20, 140 + i * 24, 300, 20], blockStyle);
      addTxt(d, `Block ${i}`);
    }

    // Case 3: <td> containing `<span style="display:block">` (>3 children) must NOT become an inline-rich TD atom
    const tr3 = addEl(table, 'TR', [20, 250, 600, 80]);
    const blockSpanTd = addEl(tr3, 'TD', [20, 250, 600, 80]);
    for (let i = 0; i < 4; i++) {
      const s = addEl(blockSpanTd, 'SPAN', [20, 250 + i * 18, 200, 18], blockStyle);
      addTxt(s, `Stacked ${i}`);
    }

    // Case 4: <td> containing `<a href="/x">` with DOMDebugger/Fiber click listeners in `listenerBackendIds` (>3 children) must NOT become an inline-rich TD atom
    const tr4 = addEl(table, 'TR', [20, 340, 600, 60]);
    const widgetTd = addEl(tr4, 'TD', [20, 340, 600, 60]);
    const listenerBackendIds = new Set<number>();
    for (let i = 0; i < 4; i++) {
      const a = addEl(widgetTd, 'A', [20 + i * 70, 350, 60, 24], inlineStyle, [['href', '/item/' + i]]);
      listenerBackendIds.add(backendNodeId[a]);
      addTxt(a, `Act ${i}`);
    }

    // Case 5: overflow:hidden <td> whose ONLY direct #text fragment sits outside its bounds must NOT fall back to directTxt/sanLayout
    const tdOverflowClipStyle = [...baseStyle];
    tdOverflowClipStyle[19] = S('hidden');
    tdOverflowClipStyle[20] = S('hidden');
    const tr5 = addEl(table, 'TR', [20, 410, 600, 40]);
    const fullyClippedTd = addEl(tr5, 'TD', [20, 410, 80, 24], tdOverflowClipStyle);
    addTxt(fullyClippedTd, 'INJ_FULLY_CLIPPED_CELL_SECRET', [-9600, 410, 80, 20]);

    // Case 6: short overflow:hidden <td> (childCount=2 <= 3) with visible summary text, a fully clipped direct text fragment,
    // an earlier branch of 70 decorative spans (exceeding scan budget), AND a deeply nested (3 spans) listener-backed <a>
    // must fail-closed: emit ONLY visible direct text ("Summary") and NEVER leak clipped text or fold the <a> label
    const tr6 = addEl(table, 'TR', [20, 460, 600, 40]);
    const shortWidgetTd = addEl(tr6, 'TD', [20, 460, 300, 30], tdOverflowClipStyle);
    addTxt(shortWidgetTd, 'Summary ', [24, 464, 70, 22]);
    addTxt(shortWidgetTd, 'INJ_WIDGET_TD_CLIPPED_SECRET', [-9500, 464, 90, 22]);
    const decContainer = addEl(shortWidgetTd, 'SPAN', [100, 464, 8, 22], inlineStyle);
    for (let i = 0; i < 70; i++) {
      addEl(decContainer, 'SPAN', [100, 464, 1, 1], inlineStyle);
    }
    const wSpan1 = addEl(shortWidgetTd, 'SPAN', [110, 464, 80, 22], inlineStyle);
    const wSpan2 = addEl(wSpan1, 'SPAN', [110, 464, 80, 22], inlineStyle);
    const wSpan3 = addEl(wSpan2, 'SPAN', [110, 464, 80, 22], inlineStyle);
    const singleListenerA = addEl(wSpan3, 'A', [110, 464, 80, 22], inlineStyle, [['href', '/details']]);
    listenerBackendIds.add(backendNodeId[singleListenerA]);
    addTxt(singleListenerA, 'Open Action');

    // Case 7: overflow:hidden <td> whose descendant chain exceeds depth 12 (maxDepth cap hit) with clipped direct text
    // must fail-closed and NEVER leak the clipped text via generic fallback
    const tr7 = addEl(table, 'TR', [20, 505, 600, 40]);
    const deepTd = addEl(tr7, 'TD', [20, 505, 120, 30], tdOverflowClipStyle);
    addTxt(deepTd, 'INJ_DEEP_TD_CLIPPED_SECRET', [-9400, 505, 90, 22]);
    let deepCur = addEl(deepTd, 'DIV', [24, 508, 60, 20], blockStyle);
    for (let d = 0; d < 13; d++) {
      deepCur = addEl(deepCur, 'SPAN', [24, 508, 60, 20], inlineStyle);
    }
    addTxt(deepCur, 'Deep Leaf');

    // Case 8: `display: contents` layoutless wrapper inside a short <td> hosting a rendered listener-backed <a>
    // must still be detected so the <td> emits only visible direct text and NEVER folds the <a> label
    const tr8 = addEl(table, 'TR', [20, 550, 600, 40]);
    const contentsTd = addEl(tr8, 'TD', [20, 550, 260, 30], tdOverflowClipStyle);
    addTxt(contentsTd, 'ContentsRow ', [24, 554, 90, 22]);
    addTxt(contentsTd, 'INJ_CONTENTS_TD_CLIPPED_SECRET', [-9300, 554, 90, 22]);
    const contentsWrapper = addEl(contentsTd, 'DIV', undefined, inlineStyle); // no layout box (`display: contents`)
    const contentsLink = addEl(contentsWrapper, 'A', [120, 554, 80, 22], inlineStyle, [['href', '/contents-action']]);
    listenerBackendIds.add(backendNodeId[contentsLink]);
    addTxt(contentsLink, 'Contents Action');

    const snapshot = {
      documents: [
        {
          documentURL: S('https://docs.example.test/spec'),
          title: S('Spec'),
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
    const tdAtoms = champ.atomes.filter((a) => a.tag === 'TD');
    const richTd = tdAtoms.find((a) => a.texte.includes('10.86 ms'));
    assert.ok(richTd, 'Expected the visible inline-rich <td> atom');
    assert.equal(
      richTd.texte,
      '10.86 ms ONNX (4t) · 13.14 ms (2t) · ~95-250 ms end-to-end observe() CPU',
    );
    assert.equal(
      tdAtoms.some((a) => a.texte.includes('INJ_FULLY_CLIPPED_CELL_SECRET')),
      false,
      'Fully clipped overflow:hidden <td> must NOT fall back to directTxt or layout text',
    );
    const summaryTd = tdAtoms.find((a) => a.texte === 'Summary');
    assert.ok(summaryTd, 'Short <td> with nested listener-backed <a> should keep only its own visible direct "Summary" text');
    assert.equal(
      tdAtoms.some((a) => a.texte.includes('INJ_WIDGET_TD_CLIPPED_SECRET')),
      false,
      'Fully clipped direct text fragment inside a widget <td> must NEVER leak',
    );
    assert.equal(
      tdAtoms.some((a) => a.texte.includes('INJ_DEEP_TD_CLIPPED_SECRET')),
      false,
      'Fully clipped direct text fragment inside a depth-capped <td> must NEVER leak',
    );
    assert.equal(
      tdAtoms.some((a) => a.texte.includes('INJ_CONTENTS_TD_CLIPPED_SECRET')),
      false,
      'Fully clipped direct text fragment inside a display:contents-widget <td> must NEVER leak',
    );
    assert.equal(
      tdAtoms.some((a) => a.texte.includes('Contents Action')),
      false,
      'Listener-backed <a> inside a display:contents wrapper must NOT fold into parent <td>',
    );
    assert.ok(
      tdAtoms.some((a) => a.texte === 'ContentsRow'),
      'Short <td> with display:contents listener-backed <a> should keep only its visible direct text',
    );
    assert.equal(
      tdAtoms.some((a) => a.texte.includes('Open Action')),
      false,
      'Nested listener-backed <a> text must NOT be folded into parent short <td>',
    );
    assert.equal(
      tdAtoms.length,
      3,
      `Expected only the inline-rich <td> and the two direct-text widget <td>s (got ${tdAtoms.map((a) => a.texte).join(' | ')})`,
    );
    assert.equal(richTd.texte.includes('INJ_DISPLAY_NONE_SECRET'), false, 'display:none text must NEVER leak');
    assert.equal(richTd.texte.includes('INJ_OPACITY_ZERO_SECRET'), false, 'opacity:0 text must NEVER leak');
    assert.equal(richTd.texte.includes('INJ_OVERFLOW_CLIPPED_SECRET'), false, 'overflow-clipped text must NEVER leak');
    assert.equal(richTd.texte.includes('INJ_TEXT_GEOM_CLIPPED_SECRET'), false, 'text-geometry-clipped text must NEVER leak');
    assert.equal(richTd.texte.includes('PSEUDO_TICK'), false, '::BEFORE/::AFTER pseudo-element text must NOT leak');
  });
});
