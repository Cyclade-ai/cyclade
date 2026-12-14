/**
 * Unit Regression Suite for v1.0.8 Field-Test Deep-Tech Fixes:
 *   1. Booking-style benign browse/sort/filter controls NEVER trigger false `⚡COMMIT`, while real commits STILL block.
 *   2. 2D XY-Cut preserves Key→Value review sub-score pairing in 1-, 2-, and 3-column layouts (zero scrambling).
 *   3. Dense `LEFT_RAIL` filter lists compact long unchecked runs while keeping 100% of checked filters visible.
 *   4. `.webmcp` compiler smartly infers `CARD_LINK` array extractors for plural `outputKeys` + warns on unmatched keys.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  CYCLADE1_ROLE40_NAMES,
  CYCLADE1_SCENE12_NAMES,
  evaluateCausalGuard,
  type Cyclade1Perception,
  type Cyclade1Scene12,
} from '../../packages/engine/src/brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../../packages/engine/src/brain/world';
import { evaluateEffectiveCommitGuard } from '../../packages/engine/src/hands/hands';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import type { AtomeVisuel, ChampPhysique } from '../../packages/engine/src/retina/physics';
import { compileTraceToWebMcp } from '../../packages/engine/src/webmcp/compiler';

function makeBaseAtom(
  idx: number,
  partial: Partial<AtomeVisuel> & { docRect: [number, number, number, number]; texte: string },
): AtomeVisuel {
  return {
    idx,
    backendId: 100 + idx,
    tag: 'DIV',
    inputType: '',
    roleAttr: '',
    valeur: '',
    placeholder: '',
    href: '',
    clickPoint: [partial.docRect[0] + partial.docRect[2] * 0.5, partial.docRect[1] + partial.docRect[3] * 0.5],
    vpRect: partial.vpRect ?? partial.docRect,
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

function makeSyntheticWorld(
  nodes: CycladeNode[],
  opts: { url?: string; title?: string; scene12?: Cyclade1Scene12; sceneConf?: number; vw?: number; vh?: number } = {},
): CycladeWorld {
  const vw = opts.vw ?? 1280;
  const vh = opts.vh ?? 800;
  const champ: ChampPhysique = {
    vw,
    vh,
    scrollX: 0,
    scrollY: 0,
    docWidth: vw,
    docHeight: vh,
    pageBg: [255, 255, 255, 1],
    atomes: nodes.map((n) => n.atom),
    boites: [],
    scrim: null,
    plansZ: [0],
    dureeMs: 1,
    security: { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} },
  };
  return {
    url: opts.url ?? 'https://example.test/hotel',
    title: opts.title ?? 'Hotel Test',
    viewport: { width: vw, height: vh },
    deviceViewport: { width: vw, height: vh },
    scroll: { x: 0, y: 0, docWidth: vw, docHeight: vh },
    dpr: 1,
    timestampMs: Date.now(),
    loading: false,
    captureMs: 1,
    inferMs: 1,
    potionLoaded: true,
    scene12: opts.scene12 ?? 'CALENDAR_BOOKING',
    sceneConf: opts.sceneConf ?? 0.85,
    semanticSimilarity: null,
    pageChanged: false,
    noOpAction: false,
    temporalMode: false,
    blockingOverlay: false,
    hasScrim: false,
    occludedCount: 0,
    nativeWebMcp: [],
    nodes,
    edges: {
      labeledBy: new Map(),
      errorsOf: new Map(),
      valueOf: new Map(),
      sameEntity: new Map(),
      mediaOf: new Map(),
      headedBy: new Map(),
      textOfSection: new Map(),
      unlockedBy: new Map(),
      enables: new Map(),
      reveals: new Map(),
      controls: new Map(),
    },
    retina: {
      url: opts.url ?? 'https://example.test/hotel',
      title: opts.title ?? 'Hotel Test',
      viewport: { width: vw, height: vh },
      scroll: { x: 0, y: 0, docWidth: vw, docHeight: vh },
      loading: false,
      captureMs: 1,
      champ,
      gestalt: {
        grilles: [],
        aretes: [],
        champsFormulaire: [],
        ordreLecture: nodes.map((n) => n.idx),
        tempsMs: 1,
      },
      fovealCrops: null,
      nativeWebMcp: [],
      security: champ.security,
    } as unknown as CycladeWorld['retina'],
    perception: {} as Cyclade1Perception,
    labelOf(idx: number) {
      return nodes[idx]?.atom.texte ?? '';
    },
    matchAnchor128() {
      return null;
    },
    similarTo() {
      return [];
    },
  };
}

function makeNode(
  idx: number,
  atom: AtomeVisuel,
  partial: Partial<CycladeNode> = {},
): CycladeNode {
  return {
    idx,
    atom,
    interactive: Boolean(atom.isNativeButton || atom.isNativeLink || atom.isNativeInput || atom.isNativeSelect || atom.isNativeCheckRadio || atom.isClickable),
    role40: 'PROSE_BLOCK',
    roleConf: 0.9,
    region8: 'MAIN_STAGE',
    regionConf: 0.9,
    causal8: 'NAVIGATE',
    causalConf: 0.5,
    delta8: 'UNCHANGED',
    deltaConf: 1,
    readingScore: 0.5,
    parent2d: -1,
    state12: {
      filled: 0,
      dirty: 0,
      valid: 0,
      invalid: 0,
      disabledDom: 0,
      disabledVisual: 0,
      selected: atom.selected ? 1 : 0,
      checked: 0,
      expanded: 0,
      focused: 0,
      required: 0,
      loading: 0,
    },
    anchor128: new Float32Array(128),
    iconConcept: undefined,
    guard: {
      nodeIdx: idx,
      role40: partial.role40 ?? 'PROSE_BLOCK',
      roleConf: 0.9,
      scene12: 'CALENDAR_BOOKING',
      predictedCausal: 'NAVIGATE',
      causalConf: 0.5,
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
    },
    ...partial,
  };
}

describe('v1.0.8 Field-Test Deep-Tech Unit Regressions', () => {
  it('1. Commit Gate: Booking benign controls (select/filter/availability/map/reviews) do NOT false-trigger, while real commits DO', () => {
    const mkPerc = (roleName: string, pCommitAction: number, sceneName = 'FORM_WIZARD'): Cyclade1Perception => {
      const rIdx = CYCLADE1_ROLE40_NAMES.indexOf(roleName as (typeof CYCLADE1_ROLE40_NAMES)[number]);
      const sIdx = CYCLADE1_SCENE12_NAMES.indexOf(sceneName as (typeof CYCLADE1_SCENE12_NAMES)[number]);
      const role40Probs = new Float32Array(40);
      role40Probs[rIdx] = 0.85;
      const causal8Probs = new Float32Array(8);
      causal8Probs[5] = pCommitAction;
      const scene12Probs = new Float32Array(12);
      scene12Probs[sIdx] = 0.80;
      return {
        numNodes: 1,
        numEdges: 0,
        hTemporal: new Float32Array(384),
        role40Probs,
        region8Probs: new Float32Array(8),
        state12Probs: new Float32Array(12),
        causal8Probs,
        delta8Probs: new Float32Array(8),
        scene12Probs,
        edgeSrc: new Int32Array(0),
        edgeDst: new Int32Array(0),
        edge10Probs: new Float32Array(0),
        parent2dPred: new Int32Array([-1]),
        readingScore: new Float32Array([0.5]),
        anchor128: new Float32Array(128),
        iconAlign256: new Float32Array(256),
        webTokens: new Float32Array(16 * 384),
        inferMs: 1,
        temporalMode: false,
      };
    };

    // Pure non-commit UI controls must NEVER trip the sensitive-scene 0.36 threshold
    for (const safeRole of ['SELECT_DROPDOWN', 'FILTER_GROUP', 'DISCLOSURE_TOGGLE', 'STEPPER_CONTROL', 'DATE_TIME_INPUT', 'SEARCH_INPUT']) {
      const v = evaluateCausalGuard(mkPerc(safeRole, 0.45), 0);
      assert.ok(v, `verdict expected for ${safeRole}`);
      assert.equal(v.requiresConfirmation, false, `${safeRole} should not trigger COMMIT at pCommitAction=0.45`);
    }

    // Benign Booking exploration buttons must NOT false-trigger Commit Gate
    const benignLabels = [
      'Voir les disponibilités',
      'See availability',
      'Afficher sur la carte',
      'Show on map',
      'Lire tous les commentaires',
      'Choisir une chambre',
      'Trier par : Note des commentaires',
    ];
    for (const lbl of benignLabels) {
      const atom = makeBaseAtom(0, { docRect: [100, 200, 180, 38], texte: lbl, tag: 'BUTTON', isNativeButton: true });
      const nd = makeNode(0, atom, {
        role40: 'PRIMARY_CTA',
        guard: {
          ...makeNode(0, atom).guard,
          role40: 'PRIMARY_CTA',
          requiresConfirmation: true,
          pCommitAction: 0.48,
          reason: 'COMMIT_ACTION',
        },
      });
      const world = makeSyntheticWorld([nd], { url: 'https://www.booking.com/hotel/fr/test.html', scene12: 'CALENDAR_BOOKING' });
      const eff = evaluateEffectiveCommitGuard(world, nd);
      assert.equal(eff.requiresConfirmation, false, `Benign booking button "${lbl}" must NOT trigger ⚡COMMIT`);
    }

    // Real irreversible booking/payment commits MUST still block!
    for (const dangerLbl of ['Commander 129 €', 'Payer 499 €', 'Confirmer la réservation', 'Complete booking']) {
      const atom = makeBaseAtom(0, { docRect: [100, 200, 180, 42], texte: dangerLbl, tag: 'BUTTON', isNativeButton: true });
      const nd = makeNode(0, atom, { role40: 'COMMIT_CTA' });
      const world = makeSyntheticWorld([nd], { url: 'https://www.booking.com/checkout', scene12: 'CHECKOUT_PAYMENT' });
      const eff = evaluateEffectiveCommitGuard(world, nd);
      assert.equal(eff.requiresConfirmation, true, `Real commit "${dangerLbl}" MUST trigger ⚡COMMIT`);
    }
  });

  it('2. 2D XY-Cut & Table Detector preserve Key→Value review sub-score pairing in 2-column Booking-style grids (interior gap > column gutter)', () => {
    // Case A: 2-row × 2-column grid (bypasses detect2DTables' >=3 row threshold -> exercises xyCut2DTo1D directly!)
    //   Col 1: label x=40..150, score x=290..315 (interior gap = 140px!)
    //   Gutter between Col 1 and Col 2: x=315..345 (column gutter = 30px — smaller than 140px!)
    //   Col 2: label x=345..480, score x=610..635 (interior gap = 130px!)
    const pairs2Row: Array<[string, string, number, number]> = [
      ['Personnel', '9,2', 40, 120],
      ['Propreté', '9,1', 40, 170],
      ['Équipements', '8,9', 345, 120],
      ['Qualité/prix', '8,5', 345, 170],
    ];
    const mkGrid = (pairs: Array<[string, string, number, number]>) => {
      const nodes: CycladeNode[] = [];
      let idx = 0;
      for (const [lbl, score, colX, y] of pairs) {
        const aLbl = makeBaseAtom(idx, { docRect: [colX, y, 110, 20], texte: lbl, tag: 'SPAN' });
        nodes.push(makeNode(idx++, aLbl, { role40: 'FIELD_LABEL' }));
        const aVal = makeBaseAtom(idx, { docRect: [colX + 250, y, 26, 20], texte: score, tag: 'SPAN' });
        nodes.push(makeNode(idx++, aVal, { role40: 'RATING_BADGE' }));
      }
      return projectWorldTo1D(makeSyntheticWorld(nodes, { url: 'https://www.booking.com/hotel/fr/test.html#tab-reviews' }));
    };

    const view2Row = mkGrid(pairs2Row);
    for (const [lbl, score] of pairs2Row) {
      assert.ok(
        view2Row.text.includes(`${lbl} ${score}`),
        `Expected XY-Cut paired sub-score "${lbl} ${score}" in 1D view, got:\n${view2Row.text}`,
      );
    }

    // Case B: 3-row × 2-column aligned grid -> paired cleanly row-by-row (table or inline)
    const pairs3Row: Array<[string, string, number, number]> = [
      ...pairs2Row,
      ['Confort', '9,0', 40, 220],
      ['Situation', '9,6', 345, 220],
    ];
    const view3Row = mkGrid(pairs3Row);
    for (const [lbl, score] of pairs3Row) {
      const re = new RegExp(`${lbl.replace('/', '\\/')}\\s*\\|?\\s*${score}`);
      assert.match(view3Row.text, re, `Expected paired sub-score "${lbl} ... ${score}" in:\n${view3Row.text}`);
    }
  });

  it('3. Dense LEFT_RAIL filter compaction preserves checked filters and folds long unchecked checkbox runs', () => {
    const nodes: CycladeNode[] = [];
    let idx = 0;
    // Left rail heading + 2 checked + 18 unchecked filter checkboxes
    nodes.push(makeNode(idx, makeBaseAtom(idx, { docRect: [20, 90, 220, 24], texte: 'Filtres populaires', tag: 'H3' }), { role40: 'HEADING_SECTION', region8: 'LEFT_RAIL' }));
    idx++;
    for (let f = 0; f < 20; f++) {
      const isChecked = f === 0 || f === 12;
      const a = makeBaseAtom(idx, {
        docRect: [20, 124 + f * 28, 220, 22],
        texte: `Filtre hôtel #${f + 1} (${100 + f})`,
        tag: 'INPUT',
        inputType: 'checkbox',
        isNativeCheckRadio: true,
        isClickable: true,
        checked: isChecked,
      });
      nodes.push(makeNode(idx++, a, { role40: 'CHECKBOX_SWITCH', region8: 'LEFT_RAIL', interactive: true }));
    }
    // Main hotel listings on the right
    for (let h = 0; h < 4; h++) {
      const a = makeBaseAtom(idx, {
        docRect: [320, 100 + h * 110, 760, 88],
        texte: `Hôtel Grand Central #${h + 1} — 149 €`,
        tag: 'A',
        href: `/hotel/${h + 1}`,
        isNativeLink: true,
        isClickable: true,
      });
      nodes.push(makeNode(idx++, a, { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true }));
    }

    const world = makeSyntheticWorld(nodes, { vw: 1280, vh: 800 });
    const view = projectWorldTo1D(world);
    assert.match(view.text, /## MAIN/, 'MAIN section must be present');
    assert.match(view.text, /Hôtel Grand Central #1/, 'Main hotel listings must be preserved');
    assert.match(view.text, /"Filtre hôtel #1 \(100\)"\s*\|\s*checked/, 'Checked filter #1 must be preserved');
    assert.match(view.text, /"Filtre hôtel #13 \(112\)"\s*\|\s*checked/, 'Checked filter #13 must be preserved');
    assert.match(view.text, /\+\d+ more filters/, 'Long unchecked checkbox run must be compacted');
    assert.equal(view.text.includes('Filtre hôtel #19'), false, 'Excess unchecked checkboxes must be folded');
  });

  it('4. .webmcp compiler auto-infers CARD_LINK array extractor for plural outputKeys + warns on unmatched scalar keys', () => {
    const cards: CycladeNode[] = [0, 1, 2].map((i) => {
      const a = makeBaseAtom(i, {
        docRect: [40, 120 + i * 90, 500, 72],
        texte: `Alice #${i + 1} · Bordeaux · à partir de ${89 + i * 10} €`,
        tag: 'A',
        href: `/creator/${i + 1}`,
        isNativeLink: true,
        isClickable: true,
      });
      return makeNode(i, a, { role40: 'CARD_LINK', interactive: true });
    });
    const lastWorld = makeSyntheticWorld(cards, { url: 'https://reevy.fr/parcourir?nearLabel=Bordeaux' });
    const trace = [
      { ts: 1, kind: 'goto' as const, url: 'https://reevy.fr/parcourir', origin: 'https://reevy.fr', succeeded: true },
      {
        ts: 2,
        kind: 'fill' as const,
        url: 'https://reevy.fr/parcourir',
        origin: 'https://reevy.fr',
        value: 'Bordeaux',
        anchor: { label: 'Ville', role40: 'SEARCH_INPUT' },
        succeeded: true,
      },
    ];

    // Plural collection key `creators` -> auto-infers CARD_LINK array extraction (NOT dead scalar label="creators"!)
    const res1 = compileTraceToWebMcp(trace, {
      name: 'search_creators',
      description: 'Search creators by city',
      sampleInputs: { city: 'Bordeaux' },
      outputKeys: ['creators'],
      lastWorld,
    });
    const extStep = res1.tool.steps.find((s) => s.kind === 'extract');
    assert.ok(extStep && extStep.kind === 'extract', 'extract step should be synthesized');
    assert.equal(extStep.fields.creators.parseAs, 'array');
    const semSrc = extStep.fields.creators.sources.find((s) => s.kind === 'semantic');
    assert.ok(semSrc && semSrc.kind === 'semantic');
    assert.equal(semSrc.role40, 'CARD_LINK');
    assert.equal(semSrc.region, 'MAIN_CONTENT');
    assert.equal(semSrc.all, true);
    assert.equal((res1.tool.outputSchema as { properties?: Record<string, { type?: string }> })?.properties?.creators?.type, 'array');

    // Unmatched scalar key emits clear compile-time warning
    const res2 = compileTraceToWebMcp(trace, {
      name: 'search_scalar',
      description: 'Search scalar',
      outputKeys: ['nonexistent_metric'],
      lastWorld,
    });
    assert.ok(res2.warnings && res2.warnings.length >= 1, 'Expected compile warning for unmatched scalar output key');
    assert.match(res2.warnings[0], /nonexistent_metric/);
  });
});
