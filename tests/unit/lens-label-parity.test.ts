/**
 * Unit Regression Suite — Perceptual Parity for `<label>` wrapping/overlapping a form control.
 *
 * Verifies:
 *   1. A visible `<label>` whose bounding box encloses a checkbox/radio with a different generic
 *      `aria-label` (e.g. TodoMVC `<input type="checkbox" aria-label="Toggle Todo">` + `<label>Buy milk</label>`)
 *      is NOT silently dissolved by LOI 1-pre: both the checkbox and the visible label text appear in `Cyclade-1D`.
 *   2. A `<label>` whose visible text IS already rendered on the enclosed control (`"Accept terms"`)
 *      IS still dissolved so `Cyclade-1D` emits zero duplicate text.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import type { CausalGuardVerdict, Cyclade1Perception } from '../../packages/engine/src/brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../../packages/engine/src/brain/world';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import type { AtomeVisuel, ChampPhysique } from '../../packages/engine/src/retina/physics';

function makeAtom(
  idx: number,
  texte: string,
  docRect: [number, number, number, number],
  partial: Partial<AtomeVisuel> = {},
): AtomeVisuel {
  return {
    idx,
    backendId: 700 + idx,
    tag: 'DIV',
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
      fontSize: 16,
      fontWeight: 400,
      italic: false,
      strikethrough: false,
      underline: false,
      fg: [17, 24, 39, 1],
      bg: [255, 255, 255, 1],
      ownBgAlpha: 1,
      bgDelta: 0,
      contrast: 15,
      hasBorder: false,
      borderWidth: 0,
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

function makeNode(idx: number, atom: AtomeVisuel, partial: Partial<CycladeNode> = {}): CycladeNode {
  const guard: CausalGuardVerdict = {
    nodeIdx: idx,
    role40: partial.role40 ?? 'PROSE_BLOCK',
    roleConf: 0.9,
    scene12: 'FORM_WIZARD',
    predictedCausal: 'MUTATE_IN_PAGE',
    causalConf: 0.7,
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
    role40: 'PROSE_BLOCK',
    roleConf: 0.9,
    region8: 'MAIN_STAGE',
    regionConf: 0.9,
    parent2d: -1,
    readingScore: 0.5,
    causal8: 'MUTATE_IN_PAGE',
    causalConf: 0.7,
    state12: {
      filled: 0,
      dirty: 0,
      valid: 0,
      invalid: 0,
      disabledDom: 0,
      disabledVisual: 0,
      selected: 0,
      checked: atom.checked ? 1 : 0,
      expanded: 0,
      focused: 0,
      required: 0,
      loading: 0,
    },
    delta8: 'UNCHANGED',
    deltaConf: 0.9,
    anchor128: new Float32Array(128),
    guard,
    interactive: Boolean(atom.isNativeCheckRadio || atom.isNativeInput || atom.isClickable),
    ...partial,
  };
}

function makeWorld(nodes: CycladeNode[]): CycladeWorld {
  const champ: ChampPhysique = {
    vw: 1280,
    vh: 800,
    scrollX: 0,
    scrollY: 0,
    docWidth: 1280,
    docHeight: 800,
    pageBg: [255, 255, 255, 1],
    atomes: nodes.map((n) => n.atom),
    boites: [],
    scrim: null,
    plansZ: [0],
    dureeMs: 1,
    security: { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} },
  };
  return {
    url: 'https://app.example.test/todos',
    title: 'Todo App',
    viewport: { width: 1280, height: 800 },
    deviceViewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0, docWidth: 1280, docHeight: 800 },
    dpr: 1,
    timestampMs: Date.now(),
    loading: false,
    captureMs: 1,
    inferMs: 1,
    potionLoaded: true,
    scene12: 'FORM_WIZARD',
    sceneConf: 0.85,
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
      url: 'https://app.example.test/todos',
      title: 'Todo App',
      viewport: { width: 1280, height: 800 },
      scroll: { x: 0, y: 0, docWidth: 1280, docHeight: 800 },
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

describe('Lens projectWorldTo1D — `<label>` perceptual parity around form controls', () => {
  it('preserves visible `<label>` text when enclosed checkbox carries a generic aria-label', () => {
    const checkbox = makeNode(
      0,
      makeAtom(0, 'Toggle Todo', [365, 190, 40, 40], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const label = makeNode(
      1,
      makeAtom(1, 'Buy milk', [365, 181, 550, 58], {
        tag: 'LABEL',
        isClickable: false,
      }),
      { role40: 'FIELD_LABEL', interactive: false },
    );
    const world = makeWorld([checkbox, label]);
    const view = projectWorldTo1D(world);
    assert.match(view.text, /@0 checkbox "Toggle Todo"/);
    assert.match(view.text, /Buy milk/, `Expected visible <label> text "Buy milk" in Cyclade-1D:\n${view.text}`);
  });

  it('still dissolves wrapper `<label>` when its visible text is already covered by the enclosed control', () => {
    const checkbox = makeNode(
      0,
      makeAtom(0, 'Accept terms', [100, 120, 20, 20], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const label = makeNode(
      1,
      makeAtom(1, 'Accept terms', [96, 114, 220, 32], {
        tag: 'LABEL',
        isClickable: true,
      }),
      { role40: 'FIELD_LABEL', interactive: true },
    );
    const world = makeWorld([checkbox, label]);
    const view = projectWorldTo1D(world);
    const matches = view.text.match(/Accept terms/g) ?? [];
    assert.equal(matches.length, 1, `Expected "Accept terms" once (no duplicate), got ${matches.length}:\n${view.text}`);
  });

  it('uses token-aware matching so "Unpaid" does NOT falsely cover "Paid" in LOI 1-pre or consumed pass', () => {
    const checkbox = makeNode(
      0,
      makeAtom(0, 'Unpaid', [100, 120, 20, 20], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const label = makeNode(
      1,
      makeAtom(1, 'Paid', [96, 114, 220, 32], {
        tag: 'LABEL',
        isClickable: false,
      }),
      { role40: 'FIELD_LABEL', interactive: false },
    );
    const world = makeWorld([checkbox, label]);
    // Also wire edges.labeledBy to verify the downstream `consumed` pass uses token-aware coverage
    world.edges.labeledBy.set(0, [1]);
    const view = projectWorldTo1D(world);
    assert.match(view.text, /@0 checkbox "Unpaid"/);
    assert.match(view.text, /\bPaid\b/, `Expected distinct "Paid" label to survive despite "Unpaid" checkbox:\n${view.text}`);
  });

  it('still dissolves a composite `<label>` enclosing two distinct form controls', () => {
    const cb1 = makeNode(
      0,
      makeAtom(0, 'Email', [110, 120, 20, 20], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const cb2 = makeNode(
      1,
      makeAtom(1, 'SMS', [210, 120, 20, 20], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const wrapperLabel = makeNode(
      2,
      makeAtom(2, 'Options', [100, 110, 260, 44], {
        tag: 'LABEL',
        isClickable: true,
      }),
      { role40: 'FIELD_LABEL', interactive: true },
    );
    const view = projectWorldTo1D(makeWorld([cb1, cb2, wrapperLabel]));
    assert.match(view.text, /@0 checkbox "Email"/);
    assert.match(view.text, /@1 checkbox "SMS"/);
    assert.doesNotMatch(view.text, /@2\b/, `Composite wrapper <label> enclosing 2 controls must dissolve:\n${view.text}`);
  });

  it('does not let a retained interactive wrapper `<label>` swallow independent enclosed prose', () => {
    const checkbox = makeNode(
      0,
      makeAtom(0, 'Toggle Todo', [365, 190, 40, 40], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const label = makeNode(
      1,
      makeAtom(1, 'Buy milk', [365, 181, 550, 58], {
        tag: 'LABEL',
        isClickable: true,
      }),
      { role40: 'FIELD_LABEL', interactive: true },
    );
    const dueBadge = makeNode(
      2,
      makeAtom(2, 'Due tomorrow', [780, 196, 120, 24], {
        tag: 'SPAN',
        isClickable: false,
      }),
      { role40: 'PROSE_BLOCK', interactive: false },
    );
    const view = projectWorldTo1D(makeWorld([checkbox, label, dueBadge]));
    assert.match(view.text, /Buy milk/);
    assert.match(view.text, /Due tomorrow/, `Independent enclosed prose must NOT be swallowed by retained <label>:\n${view.text}`);

    // Also verify token-aware check in LOI 1: retained interactive `<label>Unpaid</label>` must NOT absorb `Paid` badge
    const cb2 = makeNode(
      0,
      makeAtom(0, 'Toggle Status', [365, 190, 40, 40], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const unpaidLabel = makeNode(
      1,
      makeAtom(1, 'Unpaid', [365, 181, 550, 58], { tag: 'LABEL', isClickable: true }),
      { role40: 'FIELD_LABEL', interactive: true },
    );
    const paidBadge = makeNode(
      2,
      makeAtom(2, 'Paid', [780, 196, 80, 24], { tag: 'SPAN', isClickable: false }),
      { role40: 'PROSE_BLOCK', interactive: false },
    );
    const v2 = projectWorldTo1D(makeWorld([cb2, unpaidLabel, paidBadge]));
    assert.match(v2.text, /Unpaid/);
    assert.match(v2.text, /\bPaid\b/, `Retained <label>Unpaid</label> must NOT swallow distinct "Paid" badge:\n${v2.text}`);

    // Retained interactive `<label>` whose own text places "Paid" past its rendered truncation limit must NOT swallow a visible "Paid" badge
    const longWrapperTxt = `${'Enterprise quarterly billing confirmation summary record for invoice '.repeat(2)}Paid`;
    const cb3 = makeNode(
      0,
      makeAtom(0, 'Toggle Invoice', [365, 190, 40, 40], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const longWrapperLabel = makeNode(
      1,
      makeAtom(1, longWrapperTxt, [365, 181, 550, 58], { tag: 'LABEL', isClickable: true }),
      { role40: 'FIELD_LABEL', interactive: true },
    );
    const paidBadge3 = makeNode(
      2,
      makeAtom(2, 'Paid', [780, 196, 80, 24], { tag: 'SPAN', isClickable: false }),
      { role40: 'PROSE_BLOCK', interactive: false },
    );
    const v3 = projectWorldTo1D(makeWorld([cb3, longWrapperLabel, paidBadge3]));
    assert.match(
      v3.text,
      /\bPaid\b/,
      `Retained interactive <label> whose own rendered text truncates before "Paid" must NOT swallow "Paid" badge:\n${v3.text}`,
    );
  });

  it('preserves `<label>` when the matching token is truncated beyond render limit, split mid-word across cutoff, or joined to a supplementary-plane Unicode letter', () => {
    // 1) Long checkbox accessible name where "Paid" sits past the 80-char render truncation limit
    const longCtrlName = `${'Invoice status confirmation for enterprise quarterly billing statement cycle '.repeat(2)}Paid`;
    const longCb = makeNode(
      0,
      makeAtom(0, longCtrlName, [100, 120, 20, 20], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const shortLabel = makeNode(
      1,
      makeAtom(1, 'Paid', [96, 114, 220, 32], { tag: 'LABEL', isClickable: false }),
      { role40: 'FIELD_LABEL', interactive: false },
    );
    const wLong = makeWorld([longCb, shortLabel]);
    wLong.edges.labeledBy.set(0, [1]);
    const vLong = projectWorldTo1D(wLong);
    assert.match(vLong.text, /\bPaid\b/, `Expected "Paid" to survive when control label truncates before "Paid":\n${vLong.text}`);

    // 2) Truncation mid-word ("PaidLater" straddling the 80-char cutoff so naive slicing produces "Paid…")
    const prefix74 = 'Invoice confirmation for quarterly enterprise account billing record item ';
    assert.equal(prefix74.length, 74);
    const straddleCtrlName = `${prefix74}PaidLater`; // "Paid" sits at chars 74..78, "Later" at 78..83 (crosses 80)
    const straddleCb = makeNode(
      0,
      makeAtom(0, straddleCtrlName, [100, 120, 20, 20], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const straddleLabel = makeNode(
      1,
      makeAtom(1, 'Paid', [96, 114, 220, 32], { tag: 'LABEL', isClickable: false }),
      { role40: 'FIELD_LABEL', interactive: false },
    );
    const wStraddle = makeWorld([straddleCb, straddleLabel]);
    wStraddle.edges.labeledBy.set(0, [1]);
    const vStraddle = projectWorldTo1D(wStraddle);
    assert.match(
      vStraddle.text,
      /\bPaid\b/,
      `Mid-word truncation of "PaidLater" at the 80-char cutoff must NOT create a false boundary that consumes "Paid":\n${vStraddle.text}`,
    );

    // 3) Supplementary-plane Unicode letter (Deseret 𐐀 = U+10400, surrogate pair) immediately preceding "Paid"
    const suppCb = makeNode(
      0,
      makeAtom(0, '𐐀Paid', [100, 120, 20, 20], {
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeInput: true,
        isNativeCheckRadio: true,
        checked: false,
      }),
      { role40: 'CHECKBOX_SWITCH', interactive: true },
    );
    const suppLabel = makeNode(
      1,
      makeAtom(1, 'Paid', [96, 114, 220, 32], { tag: 'LABEL', isClickable: false }),
      { role40: 'FIELD_LABEL', interactive: false },
    );
    const vSupp = projectWorldTo1D(makeWorld([suppCb, suppLabel]));
    assert.match(vSupp.text, /@0 checkbox "𐐀Paid"/);
    assert.match(vSupp.text, /\nPaid|\sPaid\b/, `Supplementary-plane letter 𐐀 must not split as boundary before "Paid":\n${vSupp.text}`);
  });
});
