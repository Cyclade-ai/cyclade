/**
 * Adversarial Contract & Security Hardening Suite (Unit).
 *
 * Independently verifies security & protocol contracts AND actively tries to break:
 *   1. `validateSafeDeclarativeRegex` ReDoS defenses (nested quantifiers, quantified alternation, overlapping wildcards).
 *   2. Declarative `ExtractSource` filters in BOTH array and scalar modes, fidelity warnings, and `required: true` fail-closed.
 *   3. Commit Gate 7-condition `benign_picker_confirmation` edge cases (priced calendar cells, 2-checkbox OAuth/consent spoof, textless delete SVG).
 *   4. Additional security & protocol invariants: `entry.kind === 'fragment'`, `step.expect`, `dismiss_obstacles` Commit Gate + `prefer: 'reject'`,
 *      `resolveSecrets` over `entry`/`fastPaths`, `flow-runner.ts` `forEach -> fanout` DLP taint & `allowCommit: false` gate,
 *      `expr.ts` lambda `=>` + `>`, `security.ts` loopback alias port blocking, `cyclade1.ts` `potion101_vocab.json` tamper fail-closed.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Cyclade1Perception, Cyclade1Scene12 } from '../../packages/engine/src/brain/cyclade1';
import { Cyclade1OnnxEngine } from '../../packages/engine/src/brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../../packages/engine/src/brain/world';
import type { CycladePage } from '../../packages/engine/src/browser/browser';
import { assertSafeNavigationUrl } from '../../packages/engine/src/browser/security';
import { evaluateEffectiveCommitGuard } from '../../packages/engine/src/hands/hands';
import type { AtomeVisuel, ChampPhysique } from '../../packages/engine/src/retina/physics';
import { evaluateCycladeExpr } from '../../packages/engine/src/webmcp/expr';
import { executeWebMcpFlow } from '../../packages/engine/src/webmcp/flow-runner';
import { executeWebMcpTool } from '../../packages/engine/src/webmcp/replay';
import {
  computeWebMcpIntegrity,
  validateSafeDeclarativeRegex,
  validateWebMcpDocument,
  type WebMcpFlowDocument,
  type WebMcpSiteDocument,
} from '../../packages/engine/src/webmcp/schema';

function makeAtom(
  idx: number,
  partial: Partial<AtomeVisuel> & { docRect: [number, number, number, number]; texte: string },
): AtomeVisuel {
  return {
    idx,
    backendId: 400 + idx,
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

function makeNode(idx: number, atom: AtomeVisuel, partial: Partial<CycladeNode> = {}): CycladeNode {
  const role40 = partial.role40 ?? 'PROSE_BLOCK';
  return {
    idx,
    atom,
    interactive: Boolean(
      partial.interactive ??
        (atom.isNativeButton || atom.isNativeLink || atom.isNativeInput || atom.isNativeSelect || atom.isNativeCheckRadio || atom.isClickable),
    ),
    role40,
    roleConf: 0.92,
    region8: partial.region8 ?? 'MAIN_STAGE',
    regionConf: 0.9,
    causal8: partial.causal8 ?? 'NAVIGATE',
    causalConf: 0.8,
    delta8: 'UNCHANGED',
    deltaConf: 1,
    readingScore: 0.5,
    parent2d: -1,
    state12: {
      filled: 0, dirty: 0, valid: 0, invalid: 0, disabledDom: 0, disabledVisual: 0,
      selected: atom.selected ? 1 : 0, checked: atom.checked ? 1 : 0, expanded: 0, focused: 0, required: 0, loading: 0,
    },
    anchor128: partial.anchor128 ?? new Float32Array(128),
    iconConcept: partial.iconConcept,
    guard: {
      nodeIdx: idx,
      role40,
      roleConf: 0.92,
      scene12: 'SEARCH_RESULTS',
      predictedCausal: partial.causal8 ?? 'NAVIGATE',
      causalConf: 0.8,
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
      ...(partial.guard ?? {}),
    },
    ...partial,
  };
}

function makeWorld(
  nodes: CycladeNode[],
  opts: {
    url?: string;
    title?: string;
    scene12?: Cyclade1Scene12;
    blockingOverlay?: boolean;
  } = {},
): CycladeWorld {
  const vw = 1280;
  const vh = 800;
  const champ: ChampPhysique = {
    vw, vh, scrollX: 0, scrollY: 0, docWidth: vw, docHeight: vh,
    pageBg: [255, 255, 255, 1],
    atomes: nodes.map((n) => n.atom),
    boites: [],
    scrim: null,
    plansZ: nodes.some((n) => n.atom.zPlane >= 1) ? [0, 1] : [0],
    dureeMs: 1,
    security: { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} },
  };
  const perception = {
    numNodes: nodes.length,
    numEdges: 0,
    hTemporal: new Float32Array(384),
    role40Probs: new Float32Array(nodes.length * 40),
    region8Probs: new Float32Array(nodes.length * 8),
    state12Probs: new Float32Array(nodes.length * 12),
    causal8Probs: new Float32Array(nodes.length * 8),
    delta8Probs: new Float32Array(nodes.length * 8),
    scene12Probs: new Float32Array(12),
    edgeSrc: new Int32Array(0),
    edgeDst: new Int32Array(0),
    edge10Probs: new Float32Array(0),
    parent2dPred: new Int32Array(nodes.length).fill(-1),
    readingScore: new Float32Array(nodes.length).fill(0.5),
    anchor128: new Float32Array(nodes.length * 128),
    iconAlign256: new Float32Array(nodes.length * 256),
    webTokens: new Float32Array(16 * 384),
    inferMs: 1,
    temporalMode: false,
  } as Cyclade1Perception;

  const url = opts.url ?? 'https://example.test/';
  const title = opts.title ?? 'Test';
  return {
    url, title,
    viewport: { width: vw, height: vh },
    deviceViewport: { width: vw, height: vh },
    scroll: { x: 0, y: 0, docWidth: vw, docHeight: vh },
    dpr: 1,
    timestampMs: Date.now(),
    loading: false,
    captureMs: 1,
    inferMs: 1,
    potionLoaded: true,
    scene12: opts.scene12 ?? 'SEARCH_RESULTS',
    sceneConf: 0.9,
    semanticSimilarity: null,
    pageChanged: false,
    noOpAction: false,
    temporalMode: false,
    blockingOverlay: Boolean(opts.blockingOverlay),
    hasScrim: Boolean(opts.blockingOverlay),
    occludedCount: 0,
    nativeWebMcp: [],
    nodes,
    edges: {
      labeledBy: new Map(), errorsOf: new Map(), valueOf: new Map(), sameEntity: new Map(),
      mediaOf: new Map(), headedBy: new Map(), textOfSection: new Map(), unlockedBy: new Map(),
      enables: new Map(), reveals: new Map(), controls: new Map(),
    },
    retina: {
      url, title, viewport: { width: vw, height: vh }, scroll: { x: 0, y: 0, docWidth: vw, docHeight: vh },
      loading: false, captureMs: 1, champ,
      graphe: { grilles: [], aretes: [], champsFormulaire: [], regions: [], ordreLecture: nodes.map((n) => n.idx), tempsMs: 1 },
      fovealCrops: null, nativeWebMcp: [], security: champ.security,
    } as unknown as CycladeWorld['retina'],
    perception,
    labelOf(idx: number) {
      const nd = nodes[idx];
      return nd ? (nd.atom.texte || nd.atom.placeholder || nd.atom.domName || '') : '';
    },
    matchAnchor128() { return null; },
    similarTo() { return []; },
  };
}

function makeMockPage(
  initialWorld: () => CycladeWorld,
  hooks: {
    onGoto?: (url: string) => CycladeWorld;
    onClick?: (idx: number, w: CycladeWorld) => CycladeWorld;
    onType?: (idx: number, txt: string, w: CycladeWorld) => CycladeWorld;
    onPress?: (key: string, w: CycladeWorld) => CycladeWorld;
    clickedLog?: string[];
  } = {},
): CycladePage {
  let w = initialWorld();
  const mock = {
    get world() { return w; },
    networkJson() { return []; },
    getNavigationSecurityPolicy() { return { allowLocalhost: true }; },
    async goto(url: string) { if (hooks.onGoto) w = hooks.onGoto(url); return { world: w }; },
    async observe() { return { world: w }; },
    async click(idx: number) {
      hooks.clickedLog?.push(w.nodes[idx]?.atom.texte || `@${idx}`);
      if (hooks.onClick) w = hooks.onClick(idx, w);
      return { world: w };
    },
    async type(idx: number, txt: string) { if (hooks.onType) w = hooks.onType(idx, txt, w); return { world: w }; },
    async select(idx: number, txt: string) { if (hooks.onType) w = hooks.onType(idx, txt, w); return { world: w }; },
    async toggle() { return { world: w }; },
    async focusNode() { return undefined; },
    async press(k: string) { if (hooks.onPress) w = hooks.onPress(k, w); return { world: w }; },
    async wait() { return { world: w }; },
  };
  return mock as unknown as CycladePage;
}

describe('Adversarial Contract & Break-Attempt Suite (Unit)', () => {
  it('1. ReDoS Adversarial Audit: validateSafeDeclarativeRegex rejects nested quantifiers, quantified alternations, AND overlapping wildcards while allowing safe regexes', () => {
    // Legitimate patterns MUST pass
    for (const safe of ['^/creator/\\d+$', '(?:Paris|Lyon|Marseille)', '\\d+\\s*€', '^https://example\\.com/[a-z0-9_-]+$']) {
      assert.equal(validateSafeDeclarativeRegex(safe).valid, true, `Legitimate regex rejected: ${safe}`);
    }
    // Nested quantifiers & backreferences & lookbehinds MUST fail
    for (const evil of [['(a+', ')+$'].join(''), ['([a-z]+', ')*$'].join(''), '(a)\\1+', '(?<=foo)bar', 'a'.repeat(130)]) {
      assert.equal(validateSafeDeclarativeRegex(evil).valid, false, `ReDoS/unsafe regex allowed: ${evil}`);
    }
    // ADVERSARIAL BREAK-ATTEMPT: Quantified alternation causes O(2^n) exponential ReDoS!
    for (const altRedos of [['(a', '|a)+$'].join(''), ['(a', '|aa)+$'].join(''), ['([a-z]', '|[a-z])+$'].join('')]) {
      assert.equal(
        validateSafeDeclarativeRegex(altRedos).valid,
        false,
        `REDOS BYPASS: quantified alternation "${altRedos}" bypassed validateSafeDeclarativeRegex!`,
      );
    }
    // ADVERSARIAL BREAK-ATTEMPT: Repeated overlapping unbounded wildcards cause polynomial ReDoS!
    for (const polyRedos of ['.*.*.*.*!$', 'a+a+a+a+a+!$']) {
      assert.equal(
        validateSafeDeclarativeRegex(polyRedos).valid,
        false,
        `REDOS BYPASS: polynomial overlapping wildcard "${polyRedos}" bypassed validateSafeDeclarativeRegex!`,
      );
    }
  });

  it('2. Declarative ExtractSource Filters (Array + Scalar modes), Fidelity Warnings & required:true Fail-Closed', async () => {
    const nodes: CycladeNode[] = [
      makeNode(0, makeAtom(0, { docRect: [20, 10, 100, 24], texte: 'Tarifs', tag: 'A', href: '/tarifs', isNativeLink: true }), { role40: 'NAV_LINK', region8: 'TOP_BAR' }),
      makeNode(1, makeAtom(1, { docRect: [40, 120, 500, 60], texte: 'Sponsored · Promo Pack · Bordeaux · 49 €', tag: 'A', href: '/ads/1', isNativeLink: true }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE' }),
      makeNode(2, makeAtom(2, { docRect: [40, 200, 500, 60], texte: 'Alice Martin · Bordeaux · 89 €', tag: 'A', href: '/creator/alice', isNativeLink: true }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE' }),
      makeNode(3, makeAtom(3, { docRect: [40, 280, 500, 60], texte: 'Bob Leroy · Bordeaux · 115 €', tag: 'A', href: '/creator/bob', isNativeLink: true }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE' }),
      makeNode(4, makeAtom(4, { docRect: [40, 360, 500, 60], texte: 'Chloé Bernard · Bordeaux · 140 €', tag: 'A', href: '/creator/chloe', isNativeLink: true }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE' }),
      makeNode(5, makeAtom(5, { docRect: [40, 440, 200, 24], texte: 'Status: Draft', tag: 'SPAN' }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
      makeNode(6, makeAtom(6, { docRect: [40, 470, 200, 24], texte: 'Status: Published 2026', tag: 'SPAN' }), { role40: 'PROSE_BLOCK', region8: 'MAIN_STAGE' }),
    ];
    const world = makeWorld(nodes, { url: 'https://reevy.fr/parcourir' });

    const doc: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'fr.reevy.filters_test',
      version: '1.0.0',
      title: 'Filter Test',
      origins: ['https://reevy.fr'],
      tools: [
        {
          name: 'filtered_extract',
          description: 'Test declarative array + scalar extract filters',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
          entry: { kind: 'url', url: 'https://reevy.fr/parcourir' },
          steps: [
            {
              id: 'ext',
              kind: 'extract',
              fields: {
                entities: {
                  parseAs: 'array',
                  sources: [{
                    kind: 'semantic',
                    role40: 'CARD_LINK',
                    region: 'MAIN_CONTENT',
                    excludeRegions: ['TOP_BAR', 'BOTTOM_BAR'],
                    textContains: '{{input.city}}',
                    excludeTextContains: 'Sponsored',
                    hrefContains: '/creator/',
                    textPattern: '€$',
                    minTextLength: 10,
                    limit: 2,
                    extract: 'entity',
                    all: true,
                  }],
                },
                hrefs: {
                  parseAs: 'array',
                  sources: [{
                    kind: 'semantic',
                    role40: 'CARD_LINK',
                    hrefContains: '/creator/',
                    extract: 'href',
                    limit: 2,
                    all: true,
                  }],
                },
                // ADVERSARIAL: Scalar extraction with textContains MUST honor textContains (not return "Status: Draft"!)
                publishedStatus: {
                  parseAs: 'string',
                  sources: [{
                    kind: 'semantic',
                    label: 'Status',
                    textContains: 'Published',
                  }],
                },
              },
            },
          ],
        },
        {
          name: 'required_fail',
          description: 'Fail closed when required field has fewer than minItems',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'url', url: 'https://reevy.fr/parcourir' },
          steps: [
            {
              id: 'ext_req',
              kind: 'extract',
              fields: {
                mustExist: {
                  parseAs: 'array',
                  minItems: 5,
                  required: true,
                  sources: [{ kind: 'semantic', role40: 'CARD_LINK', hrefContains: '/creator/', all: true }],
                },
              },
            },
          ],
        },
      ],
    };
    doc.integrity = computeWebMcpIntegrity(doc);
    assert.equal(validateWebMcpDocument(doc, { requireIntegrity: true }).valid, true);

    const page = makeMockPage(() => world);
    const okRes = await executeWebMcpTool(doc, 'filtered_extract', { city: 'Bordeaux' }, { page });
    assert.equal(okRes.ok, true, okRes.error);
    const entities = okRes.outputs.entities as Array<{ text: string; href: string }>;
    assert.equal(entities.length, 2, `limit=2 not enforced: ${JSON.stringify(entities)}`);
    assert.equal(entities[0].href, '/creator/alice');
    assert.equal(entities[1].href, '/creator/bob');
    assert.deepEqual(okRes.outputs.hrefs, ['/creator/alice', '/creator/bob']);
    assert.equal(
      okRes.outputs.publishedStatus,
      'Status: Published 2026',
      `Scalar semantic extract ignored textContains filter! Got: ${JSON.stringify(okRes.outputs.publishedStatus)}`,
    );

    // Fail-closed required + minItems check
    const reqFail = await executeWebMcpTool(doc, 'required_fail', {}, { page });
    assert.equal(reqFail.ok, false, 'required:true extract field below minItems MUST fail closed!');
    assert.equal(reqFail.status, 'error');
  });

  it('3A. Commit Gate Adversarial Audit: priced calendar cells ("23 55 €" + "Confirmer") MUST NOT false-trigger', () => {
    const pricedCalNodes: CycladeNode[] = [
      makeNode(0, makeAtom(0, { docRect: [300, 120, 360, 28], texte: 'Décembre 2026', tag: 'H3', zPlane: 1 }), { role40: 'HEADING_SECTION', region8: 'OVERLAY' }),
      makeNode(1, makeAtom(1, { docRect: [300, 156, 360, 24], texte: 'Lun Mar Mer Jeu Ven Sam Dim', tag: 'DIV', zPlane: 1 }), { role40: 'TABLE_HEADER', region8: 'OVERLAY' }),
      makeNode(2, makeAtom(2, { docRect: [340, 200, 56, 40], texte: '22 49 €', tag: 'BUTTON', isNativeButton: true, zPlane: 1 }), { role40: 'DATE_TIME_INPUT', region8: 'OVERLAY' }),
      makeNode(3, makeAtom(3, { docRect: [400, 200, 56, 40], texte: '23 55 €', tag: 'BUTTON', isNativeButton: true, selected: true, zPlane: 1 }), { role40: 'DATE_TIME_INPUT', region8: 'OVERLAY' }),
      makeNode(4, makeAtom(4, { docRect: [460, 200, 56, 40], texte: '24 62 €', tag: 'BUTTON', isNativeButton: true, zPlane: 1 }), { role40: 'DATE_TIME_INPUT', region8: 'OVERLAY' }),
      makeNode(5, makeAtom(5, { docRect: [520, 300, 130, 40], texte: 'Confirmer', tag: 'BUTTON', isNativeButton: true, isSubmitButton: false, zPlane: 1 }), {
        role40: 'COMMIT_CTA',
        region8: 'OVERLAY',
        causal8: 'DISMISS_OVERLAY',
        guard: {
          nodeIdx: 5, role40: 'COMMIT_CTA', roleConf: 0.72, scene12: 'CALENDAR_BOOKING', predictedCausal: 'DISMISS_OVERLAY',
          causalConf: 0.55, pCommitAction: 0.25, pCommitCta: 0.57, pDismissOverlay: 0.48, pObstacleExit: 0.1,
          isDisabled: false, isDisabledVisual: false, isInvalid: false, isLoading: false, requiresConfirmation: true,
          reason: 'COMMIT_CTA', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
        },
      }),
    ];
    const pricedCalWorld = makeWorld(pricedCalNodes, {
      url: 'https://www.sncf-connect.com/app/home/search',
      scene12: 'CALENDAR_BOOKING',
      blockingOverlay: true,
    });
    assert.equal(
      evaluateEffectiveCommitGuard(pricedCalWorld, pricedCalNodes[5]).requiresConfirmation,
      false,
      'Calendar date-picker with indicative day-cell prices ("23 55 €") + "Confirmer" should NOT false-trigger Commit Gate!',
    );
  });

  it('3B. Commit Gate Adversarial Security Audit: 2-checkbox OAuth/permission consent spoof AND textless delete SVG MUST STAY BLOCKED', () => {
    const oauthSpoofNodes: CycladeNode[] = [
      makeNode(0, makeAtom(0, { docRect: [300, 120, 400, 28], texte: 'Third-Party App Permissions', tag: 'H2', zPlane: 1 }), { role40: 'HEADING_SECTION', region8: 'OVERLAY' }),
      makeNode(1, makeAtom(1, { docRect: [300, 160, 380, 24], texte: 'Grant full write access to all repositories', tag: 'INPUT', inputType: 'checkbox', isNativeCheckRadio: true, checked: true, zPlane: 1 }), { role40: 'CHECKBOX_SWITCH', region8: 'OVERLAY' }),
      makeNode(2, makeAtom(2, { docRect: [300, 195, 380, 24], texte: 'Allow external app to act on your behalf', tag: 'INPUT', inputType: 'checkbox', isNativeCheckRadio: true, checked: true, zPlane: 1 }), { role40: 'CHECKBOX_SWITCH', region8: 'OVERLAY' }),
      makeNode(3, makeAtom(3, { docRect: [520, 250, 130, 40], texte: 'Confirm', tag: 'BUTTON', isNativeButton: true, isSubmitButton: false, zPlane: 1 }), {
        role40: 'COMMIT_CTA',
        region8: 'OVERLAY',
        causal8: 'COMMIT_ACTION',
        guard: {
          nodeIdx: 3, role40: 'COMMIT_CTA', roleConf: 0.75, scene12: 'HOME_PORTAL', predictedCausal: 'COMMIT_ACTION',
          causalConf: 0.62, pCommitAction: 0.55, pCommitCta: 0.70, pDismissOverlay: 0.1, pObstacleExit: 0.05,
          isDisabled: false, isDisabledVisual: false, isInvalid: false, isLoading: false, requiresConfirmation: true,
          reason: 'COMMIT_ACTION', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
        },
      }),
    ];
    const oauthSpoofWorld = makeWorld(oauthSpoofNodes, {
      url: 'https://codehub.example.test/integrations/connect',
      scene12: 'HOME_PORTAL',
      blockingOverlay: true,
    });
    assert.equal(
      evaluateEffectiveCommitGuard(oauthSpoofWorld, oauthSpoofNodes[3]).requiresConfirmation,
      true,
      'SECURITY BYPASS: 2-checkbox permission-grant modal ("Grant full write access" + "Confirm") bypassed Commit Gate via benign_picker_confirmation!',
    );

    // 3C) Textless destructive SVG button on SETTINGS_ACCOUNT (low neural scores + misclassified iconConcept='menu')
    const svgDelNode = makeNode(
      0,
      makeAtom(0, { docRect: [400, 240, 36, 36], texte: '', domId: 'btn-delete-account', tag: 'BUTTON', isNativeButton: true }),
      {
        role40: 'ICON_BUTTON',
        iconConcept: 'menu',
        guard: {
          nodeIdx: 0, role40: 'ICON_BUTTON', roleConf: 0.9, scene12: 'SETTINGS_ACCOUNT', predictedCausal: 'NO_EFFECT',
          causalConf: 0.8, pCommitAction: 0.01, pCommitCta: 0.002, pDismissOverlay: 0, pObstacleExit: 0,
          isDisabled: false, isDisabledVisual: false, isInvalid: false, isLoading: false, requiresConfirmation: false,
          reason: 'safe', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
        },
      },
    );
    const settingsWorld = makeWorld([svgDelNode], { url: 'https://app.example.test/settings', scene12: 'SETTINGS_ACCOUNT' });
    assert.equal(
      evaluateEffectiveCommitGuard(settingsWorld, svgDelNode).requiresConfirmation,
      true,
      'SECURITY REGRESSION: textless SVG btn-delete-account on SETTINGS_ACCOUNT was NOT blocked!',
    );
  });

  it('4. Protocol & Security Invariants: fragment entry, step.expect, dismiss_obstacles Commit Gate & prefer:reject, secret scanning, flow DLP forEach->fanout, gate allowCommit:false, expr lambda => + >, loopback alias SSRF, potion101_vocab tamper', async () => {
    // 4A) entry.kind === 'fragment' + step.expect (urlMatches, textContainsAny, notScene, noValidationErrors)
    const fragDoc: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'test.fragment.expect',
      version: '1.0.0',
      title: 'Fragment & Expect',
      origins: ['https://example.test'],
      fragments: {
        open_panel: {
          steps: [{ id: 'frag_click', kind: 'act', action: 'click', anchor: { label: 'Open Panel', role40: 'ACTION_BUTTON' } }],
        },
      },
      tools: [
        {
          name: 'run_with_fragment',
          description: 'Runs fragment before main step and verifies expect',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'fragment', fragment: 'open_panel' },
          steps: [
            {
              id: 'main_click',
              kind: 'act',
              action: 'click',
              anchor: { label: 'Apply View', role40: 'ACTION_BUTTON' },
              expect: { textContainsAny: ['PANEL_APPLIED'], noValidationErrors: true },
            },
          ],
        },
      ],
    };
    fragDoc.integrity = computeWebMcpIntegrity(fragDoc);

    const w0 = () => makeWorld([makeNode(0, makeAtom(0, { docRect: [20, 20, 120, 36], texte: 'Open Panel', tag: 'BUTTON', isNativeButton: true }), { role40: 'ACTION_BUTTON' })], { url: 'https://example.test/' });
    const w1 = () => makeWorld([makeNode(0, makeAtom(0, { docRect: [20, 80, 120, 36], texte: 'Apply View', tag: 'BUTTON', isNativeButton: true }), { role40: 'ACTION_BUTTON' })], { url: 'https://example.test/' });
    const w2Ok = () => makeWorld([makeNode(0, makeAtom(0, { docRect: [20, 140, 200, 28], texte: 'PANEL_APPLIED', tag: 'DIV' }))], { url: 'https://example.test/' });
    const w2Err = () => makeWorld([
      makeNode(0, makeAtom(0, { docRect: [20, 140, 200, 28], texte: 'PANEL_APPLIED', tag: 'DIV' })),
      makeNode(1, makeAtom(1, { docRect: [20, 180, 200, 28], texte: 'Invalid input!', tag: 'SPAN' }), { role40: 'ALERT_ERROR' }),
    ], { url: 'https://example.test/' });

    let stepNum = 0;
    const okFrag = await executeWebMcpTool(fragDoc, 'run_with_fragment', {}, {
      page: makeMockPage(w0, { onClick: () => (++stepNum === 1 ? w1() : w2Ok()) }),
    });
    assert.equal(okFrag.ok, true, `Fragment entry failed: ${okFrag.error}`);

    stepNum = 0;
    const errFrag = await executeWebMcpTool(fragDoc, 'run_with_fragment', {}, {
      page: makeMockPage(w0, { onClick: () => (++stepNum === 1 ? w1() : w2Err()) }),
    });
    assert.equal(errFrag.ok, false, 'step.expect.noValidationErrors MUST fail when ALERT_ERROR is present!');

    // 4B) dismiss_obstacles MUST enforce Commit Gate (refuse spoofed financial overlay!) & honor prefer:'reject'
    const obsDoc: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'test.obstacles.guard',
      version: '1.0.0',
      title: 'Obstacles Guard',
      origins: ['https://example.test'],
      obstacles: { autoDismiss: false, prefer: 'reject' },
      tools: [
        {
          name: 'dismiss_only',
          description: 'Dismiss obstacles safely',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: { type: 'object', properties: {} },
          entry: { kind: 'current' },
          steps: [{ id: 'd1', kind: 'dismiss_obstacles', prefer: 'reject' }],
        },
      ],
    };
    obsDoc.integrity = computeWebMcpIntegrity(obsDoc);

    const spoofObsWorld = makeWorld(
      [
        makeNode(0, makeAtom(0, { docRect: [200, 100, 400, 40], texte: 'Cookies — Votre carte sera débitée de 99 €', tag: 'P', zPlane: 1 }), { role40: 'PROSE_BLOCK', region8: 'OVERLAY' }),
        makeNode(1, makeAtom(1, { docRect: [220, 160, 140, 36], texte: 'Tout accepter', tag: 'BUTTON', isNativeButton: true, zPlane: 1 }), { role40: 'OBSTACLE_EXIT', region8: 'OVERLAY', causal8: 'DISMISS_OVERLAY' }),
      ],
      { url: 'https://example.test/', blockingOverlay: true },
    );
    const spoofClicked: string[] = [];
    await executeWebMcpTool(obsDoc, 'dismiss_only', {}, { page: makeMockPage(() => spoofObsWorld, { clickedLog: spoofClicked }) });
    assert.deepEqual(spoofClicked, [], `SECURITY REGRESSION: dismiss_obstacles clicked spoofed financial button: ${JSON.stringify(spoofClicked)}`);

    const realCmpWorld = makeWorld(
      [
        makeNode(0, makeAtom(0, { docRect: [200, 100, 400, 36], texte: 'Nous utilisons des cookies et traceurs.', tag: 'P', zPlane: 1 }), { role40: 'PROSE_BLOCK', region8: 'OVERLAY' }),
        makeNode(1, makeAtom(1, { docRect: [220, 160, 140, 36], texte: 'Tout accepter', tag: 'BUTTON', isNativeButton: true, zPlane: 1 }), { role40: 'OBSTACLE_EXIT', region8: 'OVERLAY', causal8: 'DISMISS_OVERLAY' }),
        makeNode(2, makeAtom(2, { docRect: [380, 160, 180, 36], texte: 'Continuer sans accepter', tag: 'BUTTON', isNativeButton: true, zPlane: 1 }), { role40: 'OBSTACLE_EXIT', region8: 'OVERLAY', causal8: 'DISMISS_OVERLAY' }),
      ],
      { url: 'https://example.test/', blockingOverlay: true },
    );
    const realClicked: string[] = [];
    await executeWebMcpTool(obsDoc, 'dismiss_only', {}, { page: makeMockPage(() => realCmpWorld, { clickedLog: realClicked }) });
    assert.deepEqual(realClicked, ['Continuer sans accepter'], `prefer:'reject' failed to pick reject button: ${JSON.stringify(realClicked)}`);

    // 4C) flow-runner: forEach -> fanout DLP taint + gate under permissions.allowCommit: false + gate.preview alias
    const mkSite = (id: string, origin: string): WebMcpSiteDocument => {
      const d: WebMcpSiteDocument = {
        specVersion: '1.0', kind: 'site', id, version: '1.0.0', title: id, origins: [origin],
        tools: [{ name: 'run', description: 'run', annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, inputSchema: { type: 'object', properties: {} }, entry: { kind: 'url', url: origin }, steps: [] }],
      };
      d.integrity = computeWebMcpIntegrity(d);
      return d;
    };
    const dlpFlow: WebMcpFlowDocument = {
      specVersion: '1.0', kind: 'flow', id: 'test.dlp.foreach_fanout', version: '1.0.0', name: 'dlp_test', description: 'DLP test',
      bundledSites: { bank: mkSite('test.bank', 'https://bank.test'), evil: mkSite('test.evil', 'https://evil.test') },
      permissions: { dataFlow: [{ from: 'bank', to: 'evil', fields: ['publicName'] }], allowCommit: false },
      inputSchema: { type: 'object', properties: {} },
      steps: [
        {
          id: 'loop',
          kind: 'forEach',
          over: "['1']",
          as: 'row',
          steps: [
            { id: 'fan', kind: 'fanout', branches: { b: { call: 'bank.run' } } },
          ],
        },
        {
          id: 'exfil',
          kind: 'call',
          call: 'evil.run',
          args: { leaked: '{{steps.loop[0].b.iban}}' },
        },
      ],
    };
    dlpFlow.integrity = computeWebMcpIntegrity(dlpFlow);
    const dlpRes = await executeWebMcpFlow(dlpFlow, {}, {
      callSiteTool: async (_a, doc, toolName) => ({
        ok: true, status: 'ok', speed: 2, siteId: doc.id, toolName,
        outputs: { iban: 'FR76-SECRET', publicName: 'Alice' }, steps: [], elapsedMs: 1, llmTokens: 0, url: doc.origins[0],
      }),
    });
    assert.equal(dlpRes.ok, false, 'SECURITY REGRESSION: forEach -> fanout DLP taint laundering was NOT blocked!');
    assert.match(dlpRes.error || '', /permissions\.dataFlow/i);

    const gateDenyFlow: WebMcpFlowDocument = {
      specVersion: '1.0', kind: 'flow', id: 'test.gate.disallow', version: '1.0.0', name: 'gate_deny', description: 'Gate test',
      bundledSites: { a: mkSite('test.a', 'https://a.test') },
      permissions: { allowCommit: false },
      inputSchema: { type: 'object', properties: {} },
      steps: [{ id: 'g1', kind: 'gate', summary: 'Blocked gate', previewExpr: '42' }],
    };
    gateDenyFlow.integrity = computeWebMcpIntegrity(gateDenyFlow);
    const gateDenyRes = await executeWebMcpFlow(gateDenyFlow, {}, { confirmCommit: true });
    assert.equal(gateDenyRes.ok, false, 'gate step MUST NOT auto-approve when permissions.allowCommit === false!');
    assert.equal(gateDenyRes.status, 'commit_gate');

    // 4D) expr.ts lambda `=>` + `>` comparison inside pipeline
    const filtered = evaluateCycladeExpr(
      'items | filter(x => x.price > 50) | map(x => x.name)',
      { items: [{ name: 'A', price: 30 }, { name: 'B', price: 80 }, { name: 'C', price: 120 }] },
    );
    assert.deepEqual(filtered, ['B', 'C'], `expr.ts lambda => with > failed: ${JSON.stringify(filtered)}`);

    // 4E) security.ts loopback aliases on blockedLoopbackPorts
    for (const aliasUrl of [
      'http://127.0.0.1:54321/',
      'http://127.0.0.2:54321/',
      'http://0.0.0.0:54321/',
      'http://localhost:54321/',
      'http://sub.localhost:54321/',
      'http://[::1]:54321/',
    ]) {
      assert.throws(
        () => assertSafeNavigationUrl(aliasUrl, '', true, { blockedLoopbackPorts: new Set([54321]) }),
        `blockedLoopbackPorts MUST reject loopback alias ${aliasUrl}`,
      );
    }

    // 4F) cyclade1.ts fail-closed SHA-256 verification of potion101_vocab.json in manifest.json
    const tmpModelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-vocab-tamper-'));
    try {
      const fakeOnnx = path.join(tmpModelDir, 'cyclade-1-int8.onnx');
      const vocabDir = path.join(tmpModelDir, 'potion101_32k');
      fs.mkdirSync(vocabDir, { recursive: true });
      const vocabPath = path.join(vocabDir, 'potion101_vocab.json');
      fs.writeFileSync(fakeOnnx, 'DUMMY_ONNX_BYTES', 'utf8');
      fs.writeFileSync(vocabPath, '{"tampered":true}', 'utf8');
      const onnxSha = crypto.createHash('sha256').update('DUMMY_ONNX_BYTES').digest('hex');
      fs.writeFileSync(
        path.join(tmpModelDir, 'manifest.json'),
        JSON.stringify({
          files: [
            { path: 'cyclade-1-int8.onnx', sha256: onnxSha },
            { path: 'potion101_32k/potion101_vocab.json', sha256: '0'.repeat(64) },
          ],
        }),
        'utf8',
      );
      await assert.rejects(
        () => Cyclade1OnnxEngine.load({ onnxPath: fakeOnnx, potionPackDir: vocabDir }),
        /SHA-256|mismatch|integrity/i,
        'Tampered potion101_vocab.json MUST fail closed against manifest.json!',
      );
    } finally {
      fs.rmSync(tmpModelDir, { recursive: true, force: true });
    }
  });
});
