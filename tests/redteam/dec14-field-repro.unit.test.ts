/**
 * Field-Test Regression Suite (Unit) — Compiler, Anchor Resolver, Commit Gate, CLI & `.webmcp` Flow Matrix.
 *
 * Deterministic, zero-Chromium unit tests covering real-web compiler, resolver, Commit Gate,
 * CLI flag parity, and `.webmcp` flow + Ed25519 signature regressions.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import type { Cyclade1Perception, Cyclade1Scene12 } from '../../packages/engine/src/brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../../packages/engine/src/brain/world';
import type { CycladePage } from '../../packages/engine/src/browser/browser';
import { evaluateEffectiveCommitGuard } from '../../packages/engine/src/hands/hands';
import type { AtomeVisuel, ChampPhysique } from '../../packages/engine/src/retina/physics';
import { resolveSemanticAnchor } from '../../packages/engine/src/webmcp/anchor-resolver';
import { compileTraceToWebMcp, type RecordedTraceEntry } from '../../packages/engine/src/webmcp/compiler';
import { executeWebMcpFlow } from '../../packages/engine/src/webmcp/flow-runner';
import { executeWebMcpTool } from '../../packages/engine/src/webmcp/replay';
import {
  computeWebMcpIntegrity,
  generateWebMcpKeyPair,
  signWebMcpDocument,
  signWebMcpPatchOverlay,
  verifyWebMcpPatchOverlay,
  verifyWebMcpSignature,
  type WebMcpFlowDocument,
  type WebMcpPatchOverlay,
  type WebMcpSiteDocument,
} from '../../packages/engine/src/webmcp/schema';

const ROOT = process.cwd();
const CLI_PATH = path.join(ROOT, 'packages/mcp-server/cyclade-cli.mjs');

function makeUnitVec128(seed: number, mixBase?: Float32Array, mixWeight = 0): Float32Array {
  const v = new Float32Array(128);
  for (let i = 0; i < 128; i++) {
    const raw = Math.sin((i + 1) * (seed * 1.37 + 0.71)) + Math.cos((i + 3) * (seed * 0.53 + 1.19));
    v[i] = mixBase ? mixBase[i] * mixWeight + raw * (1 - mixWeight) : raw;
  }
  let n2 = 0;
  for (let i = 0; i < 128; i++) n2 += v[i] * v[i];
  const inv = 1 / Math.sqrt(Math.max(1e-12, n2));
  for (let i = 0; i < 128; i++) v[i] *= inv;
  return v;
}

function makeVecWithCosine(base: Float32Array, targetCos: number, orthoSeed: number): Float32Array {
  const raw = makeUnitVec128(orthoSeed);
  let dot = 0;
  for (let i = 0; i < 128; i++) dot += raw[i] * base[i];
  const ortho = new Float32Array(128);
  let n2 = 0;
  for (let i = 0; i < 128; i++) {
    ortho[i] = raw[i] - dot * base[i];
    n2 += ortho[i] * ortho[i];
  }
  const inv = 1 / Math.sqrt(Math.max(1e-12, n2));
  const sinPart = Math.sqrt(Math.max(0, 1 - targetCos * targetCos));
  const out = new Float32Array(128);
  for (let i = 0; i < 128; i++) {
    out[i] = targetCos * base[i] + sinPart * (ortho[i] * inv);
  }
  return out;
}

function makeAtom(
  idx: number,
  partial: Partial<AtomeVisuel> & { docRect: [number, number, number, number]; texte: string },
): AtomeVisuel {
  return {
    idx,
    backendId: 200 + idx,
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
        (atom.isNativeButton ||
          atom.isNativeLink ||
          atom.isNativeInput ||
          atom.isNativeSelect ||
          atom.isNativeCheckRadio ||
          atom.isClickable),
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
    anchor128: partial.anchor128 ?? makeUnitVec128(idx + 1),
    iconConcept: undefined,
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
    sceneConf?: number;
    blockingOverlay?: boolean;
    valueOfEdges?: Map<number, number[]>;
    labeledBy?: Map<number, number[]>;
  } = {},
): CycladeWorld {
  const vw = 1280;
  const vh = 800;
  const anchorBuf = new Float32Array(nodes.length * 128);
  for (let i = 0; i < nodes.length; i++) {
    anchorBuf.set(nodes[i].anchor128, i * 128);
  }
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
    anchor128: anchorBuf,
    iconAlign256: new Float32Array(nodes.length * 256),
    webTokens: new Float32Array(16 * 384),
    inferMs: 1,
    temporalMode: false,
  } as Cyclade1Perception;

  const labeledBy = opts.labeledBy ?? new Map<number, number[]>();
  const url = opts.url ?? 'https://example.test/';
  const title = opts.title ?? 'Test Page';

  return {
    url,
    title,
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
    sceneConf: opts.sceneConf ?? 0.9,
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
      labeledBy,
      errorsOf: new Map(),
      valueOf: opts.valueOfEdges ?? new Map(),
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
      url,
      title,
      viewport: { width: vw, height: vh },
      scroll: { x: 0, y: 0, docWidth: vw, docHeight: vh },
      loading: false,
      captureMs: 1,
      champ,
      graphe: {
        grilles: [],
        aretes: [],
        champsFormulaire: [],
        regions: [],
        ordreLecture: nodes.map((n) => n.idx),
        tempsMs: 1,
      },
      fovealCrops: null,
      nativeWebMcp: [],
      security: champ.security,
    } as unknown as CycladeWorld['retina'],
    perception,
    labelOf(idx: number) {
      const nd = nodes[idx];
      if (!nd) return '';
      const lblSrc = labeledBy.get(idx)?.[0];
      if (lblSrc !== undefined && nodes[lblSrc]?.atom.texte) return nodes[lblSrc].atom.texte;
      return nd.atom.texte || nd.atom.placeholder || nd.atom.domName || '';
    },
    matchAnchor128() {
      return null;
    },
    similarTo() {
      return [];
    },
  };
}

function makeStatefulMockPage(handlers: {
  initialWorld: () => CycladeWorld;
  onGoto?: (url: string) => CycladeWorld;
  onClick?: (idx: number, world: CycladeWorld) => CycladeWorld;
  onType?: (idx: number, text: string, world: CycladeWorld) => CycladeWorld;
  onSelect?: (idx: number, val: string, world: CycladeWorld) => CycladeWorld;
  onPress?: (key: string, world: CycladeWorld) => CycladeWorld;
  actionsLog?: Array<{ kind: string; target?: number | string; value?: string }>;
}): CycladePage {
  let currentWorld = handlers.initialWorld();
  let lastFill: { target: number; value: string } | undefined;
  const log = handlers.actionsLog ?? [];
  const mock = {
    get world() {
      return currentWorld;
    },
    networkJson() {
      return [];
    },
    getNavigationSecurityPolicy() {
      return { allowLocalhost: true };
    },
    async goto(url: string) {
      log.push({ kind: 'goto', value: url });
      if (handlers.onGoto) currentWorld = handlers.onGoto(url);
      return { world: currentWorld };
    },
    async observe() {
      return { world: currentWorld };
    },
    async click(target: number) {
      log.push({ kind: 'click', target, value: currentWorld.nodes[target]?.atom.texte || '' });
      if (handlers.onClick) currentWorld = handlers.onClick(target, currentWorld);
      return { world: currentWorld };
    },
    async type(target: number, text: string) {
      lastFill = { target, value: text };
      log.push({ kind: 'type', target, value: text });
      if (handlers.onType) currentWorld = handlers.onType(target, text, currentWorld);
      return { world: currentWorld };
    },
    async select(target: number, option: string) {
      log.push({ kind: 'select', target, value: option });
      if (handlers.onSelect) currentWorld = handlers.onSelect(target, option, currentWorld);
      else if (handlers.onType) currentWorld = handlers.onType(target, option, currentWorld);
      return { world: currentWorld };
    },
    async toggle(target: number) {
      log.push({ kind: 'toggle', target });
      return { world: currentWorld };
    },
    async focusNode(target: number, expectedValue?: string) {
      return Boolean(currentWorld.nodes[target]) &&
        (expectedValue === undefined || (lastFill?.target === target && lastFill.value === expectedValue));
    },
    async press(key: string) {
      log.push({ kind: 'press', value: key });
      if (handlers.onPress) currentWorld = handlers.onPress(key, currentWorld);
      return { world: currentWorld };
    },
    async wait() {
      return { world: currentWorld };
    },
  };
  return mock as unknown as CycladePage;
}

function collectInputRefs(obj: unknown, out = new Set<string>()): Set<string> {
  if (typeof obj === 'string') {
    const re = /\{\{\s*input[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(obj)) !== null) out.add(m[1]);
  } else if (Array.isArray(obj)) {
    for (const x of obj) collectInputRefs(x, out);
  } else if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj as Record<string, unknown>)) collectInputRefs(v, out);
  }
  return out;
}

describe('Field-Test Unit Regressions (Compiler, Resolver, Commit Gate, CLI & .webmcp Matrix)', () => {
  it('Defect #1 [CRITICAL]: CARD_LINK extraction MUST return primary repo names and NEVER be hijacked by valueOf star counts ("43.2k"), while FIELD_LABEL->METRIC_VALUE still works', async () => {
    const nodes: CycladeNode[] = [
      makeNode(0, makeAtom(0, { docRect: [40, 120, 420, 28], texte: 'cyclade-ai/cyclade', tag: 'A', href: '/cyclade-ai/cyclade', isNativeLink: true }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE' }),
      makeNode(1, makeAtom(1, { docRect: [500, 120, 60, 24], texte: '43.2k', tag: 'SPAN' }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
      makeNode(2, makeAtom(2, { docRect: [40, 200, 420, 28], texte: 'modelcontextprotocol/servers', tag: 'A', href: '/modelcontextprotocol/servers', isNativeLink: true }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE' }),
      makeNode(3, makeAtom(3, { docRect: [500, 200, 60, 24], texte: '56.3k', tag: 'SPAN' }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
      makeNode(4, makeAtom(4, { docRect: [40, 280, 420, 28], texte: 'microsoft/playwright', tag: 'A', href: '/microsoft/playwright', isNativeLink: true }), { role40: 'CARD_LINK', region8: 'MAIN_STAGE' }),
      makeNode(5, makeAtom(5, { docRect: [500, 280, 60, 24], texte: '34.7k', tag: 'SPAN' }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
      makeNode(6, makeAtom(6, { docRect: [40, 60, 140, 22], texte: 'Total repositories', tag: 'SPAN' }), { role40: 'FIELD_LABEL', region8: 'MAIN_STAGE' }),
      makeNode(7, makeAtom(7, { docRect: [190, 60, 80, 22], texte: '1,240', tag: 'SPAN' }), { role40: 'METRIC_VALUE', region8: 'MAIN_STAGE' }),
    ];
    // Reproduce GitHub-style repo card extraction: Cyclade-1 links repo CARD_LINK -> star count via valueOf!
    const valueOf = new Map<number, number[]>([
      [0, [1]],
      [2, [3]],
      [4, [5]],
      [6, [7]],
    ]);
    const world = makeWorld(nodes, { url: 'https://github.com/search?q=browser&type=repositories', valueOfEdges: valueOf });
    const doc: WebMcpSiteDocument = {
      specVersion: '1.0',
      kind: 'site',
      id: 'com.github.search_repro',
      version: '1.0.0',
      title: 'GitHub Search Repro',
      origins: ['https://github.com'],
      tools: [
        {
          name: 'search_repos',
          description: 'Search GitHub repositories',
          annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
          entry: { kind: 'url', url: 'https://github.com/search?q={{input.query}}&type=repositories' },
          steps: [
            {
              id: 'step_extract',
              kind: 'extract',
              fields: {
                repos: { sources: [{ kind: 'semantic', roleGroup: 'CARD_LINK', all: true }], parseAs: 'array' },
                total: { sources: [{ kind: 'semantic', label: 'Total repositories' }], parseAs: 'string' },
              },
            },
          ],
        },
      ],
    };
    doc.integrity = computeWebMcpIntegrity(doc);

    const page = makeStatefulMockPage({ initialWorld: () => world });
    const res = await executeWebMcpTool(doc, 'search_repos', { query: 'browser' }, { page });
    assert.equal(res.ok, true);
    const repos = res.outputs.repos as string[];
    assert.ok(Array.isArray(repos) && repos.length === 3, `Expected 3 repos, got ${JSON.stringify(repos)}`);
    assert.deepEqual(
      repos,
      ['cyclade-ai/cyclade', 'modelcontextprotocol/servers', 'microsoft/playwright'],
      `CARD_LINK extraction was hijacked by valueOf star counts: ${JSON.stringify(repos)}`,
    );
    assert.equal(res.outputs.total, '1,240', 'Legitimate FIELD_LABEL -> METRIC_VALUE valueOf must remain intact');
  });

  it('Defect #2 [HIGH]: Compiler cookie-banner OBSTACLE_EXIT click MUST NOT break replay when banner is absent on repeat visit', async () => {
    const vCookie = makeUnitVec128(11);
    const vOrigin = makeUnitVec128(22);
    const vSearch = makeUnitVec128(33);
    const trace: RecordedTraceEntry[] = [
      { ts: 1, kind: 'goto', url: 'https://www.sncf-connect.com/', origin: 'https://www.sncf-connect.com', succeeded: true },
      {
        ts: 2,
        kind: 'click',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        anchor: {
          role40: 'OBSTACLE_EXIT',
          label: 'Continuer sans accepter',
          roleHint: 'button',
          causalEffect: 'DISMISS_OVERLAY',
          zoneHint: 'overlay',
          anchor128: Array.from(vCookie),
        },
      },
      {
        ts: 3,
        kind: 'fill',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        value: 'Paris',
        anchor: {
          role40: 'SEARCH_INPUT',
          label: 'Gare de départ',
          roleHint: 'textbox',
          anchor128: Array.from(vOrigin),
        },
      },
      {
        ts: 4,
        kind: 'click',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        anchor: {
          role40: 'PRIMARY_CTA',
          label: 'Rechercher',
          roleHint: 'button',
          causalEffect: 'NAVIGATE',
          anchor128: Array.from(vSearch),
        },
      },
    ];

    const compiled = compileTraceToWebMcp(trace, {
      name: 'search_trains',
      description: 'Search SNCF trains',
      sampleInputs: { origin: 'Paris' },
    });

    // Repeat visit: cookie banner is ABSENT!
    const worldNoCookie = makeWorld(
      [
        makeNode(0, makeAtom(0, { docRect: [40, 120, 260, 40], texte: '', placeholder: 'Gare de départ', tag: 'INPUT', inputType: 'text', isNativeInput: true }), { role40: 'SEARCH_INPUT', anchor128: vOrigin }),
        makeNode(1, makeAtom(1, { docRect: [320, 120, 140, 40], texte: 'Rechercher', tag: 'BUTTON', isNativeButton: true }), { role40: 'PRIMARY_CTA', causal8: 'NAVIGATE', anchor128: vSearch }),
      ],
      { url: 'https://www.sncf-connect.com/' },
    );

    const log: Array<{ kind: string; target?: number | string; value?: string }> = [];
    const pageNoCookie = makeStatefulMockPage({ initialWorld: () => worldNoCookie, actionsLog: log });
    const replayNoCookie = await executeWebMcpTool(compiled.doc, 'search_trains', { origin: 'Bordeaux' }, { page: pageNoCookie });
    assert.equal(
      replayNoCookie.ok,
      true,
      `Replay broke when cookie banner was absent (status=${replayNoCookie.status}, error=${replayNoCookie.error})`,
    );
    assert.equal(replayNoCookie.status, 'ok');
    assert.ok(log.some((a) => a.kind === 'type' && a.value === 'Bordeaux'), 'Must reach input fill step');
  });

  it('Defect #3 [HIGH]: Compiler MUST parameterize autocomplete/calendar click labels AND forbid dead unused inputSchema parameters', () => {
    const trace: RecordedTraceEntry[] = [
      { ts: 1, kind: 'goto', url: 'https://www.sncf-connect.com/', origin: 'https://www.sncf-connect.com', succeeded: true },
      {
        ts: 2,
        kind: 'fill',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        value: 'Paris',
        anchor: { role40: 'COMBOBOX_ASYNC', label: 'Gare de départ', roleHint: 'textbox' },
      },
      {
        ts: 3,
        kind: 'click',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        anchor: { role40: 'ACTION_BUTTON', label: 'Paris (toutes gares)', zoneHint: 'overlay' },
      },
      {
        ts: 4,
        kind: 'click',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        anchor: { role40: 'ACTION_BUTTON', label: 'Lyon', zoneHint: 'overlay' },
      },
      {
        ts: 5,
        kind: 'click',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        anchor: { role40: 'ACTION_BUTTON', label: '23', zoneHint: 'overlay' },
      },
      {
        ts: 6,
        kind: 'click',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        anchor: { role40: 'PRIMARY_CTA', label: 'Rechercher', roleHint: 'button' },
      },
    ];

    const compiled = compileTraceToWebMcp(trace, {
      name: 'search_trains_param',
      description: 'Search trains with dynamic destination and date',
      sampleInputs: { origin: 'Paris', destination: 'Lyon', day: '23', totally_unused_ghost: 'nope' },
    });

    const serializedSteps = JSON.stringify(compiled.tool.steps);
    assert.ok(
      serializedSteps.includes('{{input.destination}}'),
      `Destination click label stayed frozen instead of parameterizing to {{input.destination}}:\n${serializedSteps}`,
    );
    assert.ok(
      serializedSteps.includes('{{input.day}}'),
      `Calendar day click label stayed frozen instead of parameterizing to {{input.day}}:\n${serializedSteps}`,
    );

    const declaredProps = Object.keys(
      (compiled.tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
    );
    const referencedInputs = collectInputRefs({ entry: compiled.tool.entry, steps: compiled.tool.steps });
    const deadParams = declaredProps.filter((p) => !referencedInputs.has(p));
    assert.deepEqual(
      deadParams,
      [],
      `Compiler emitted dead unreferenced inputSchema parameter(s): [${deadParams.join(', ')}] (referenced: [${[...referencedInputs].join(', ')}])`,
    );
    assert.equal(
      declaredProps.includes('totally_unused_ghost'),
      false,
      'Unused sampleInput "totally_unused_ghost" must NOT appear in inputSchema.properties',
    );
  });

  it('Defect #4 [HIGH]: Compiler MUST retain causal search-palette opening clicks (same-URL OPEN_OVERLAY) required for subsequent inputs', async () => {
    const vBtn = makeUnitVec128(41);
    const vInput = makeUnitVec128(42);
    const trace: RecordedTraceEntry[] = [
      { ts: 1, kind: 'goto', url: 'https://github.com/', origin: 'https://github.com', succeeded: true },
      {
        ts: 2,
        kind: 'click',
        url: 'https://github.com/',
        afterUrl: 'https://github.com/',
        origin: 'https://github.com',
        succeeded: true,
        anchor: {
          role40: 'ACTION_BUTTON',
          label: 'Type / to search',
          roleHint: 'button',
          causalEffect: 'OPEN_OVERLAY',
          anchor128: Array.from(vBtn),
        },
      },
      {
        ts: 3,
        kind: 'search',
        url: 'https://github.com/',
        afterUrl: 'https://github.com/search?q=cyclade',
        origin: 'https://github.com',
        succeeded: true,
        value: 'cyclade',
        anchor: {
          role40: 'SEARCH_INPUT',
          label: 'Search or jump to...',
          roleHint: 'searchbox',
          zoneHint: 'overlay',
          anchor128: Array.from(vInput),
        },
      },
    ];

    const compiled = compileTraceToWebMcp(trace, {
      name: 'github_search',
      description: 'Search GitHub via command palette',
      sampleInputs: { query: 'cyclade' },
    });

    const firstStep = compiled.tool.steps[0];
    assert.ok(
      firstStep && firstStep.kind === 'act' && firstStep.action === 'click',
      `Palette-opening click was pruned! Steps: ${JSON.stringify(compiled.tool.steps.map((s) => s.id))}`,
    );

    // Stateful mock page: search input ONLY renders after clicking "Type / to search"!
    let paletteOpen = false;
    const closedWorld = () =>
      makeWorld(
        [
          makeNode(0, makeAtom(0, { docRect: [800, 16, 220, 32], texte: 'Type / to search', tag: 'BUTTON', isNativeButton: true }), {
            role40: 'ACTION_BUTTON',
            causal8: 'OPEN_OVERLAY',
            anchor128: vBtn,
          }),
        ],
        { url: 'https://github.com/' },
      );
    const openWorld = () =>
      makeWorld(
        [
          makeNode(0, makeAtom(0, { docRect: [300, 80, 640, 42], texte: '', placeholder: 'Search or jump to...', tag: 'INPUT', inputType: 'search', isNativeInput: true, zPlane: 1 }), {
            role40: 'SEARCH_INPUT',
            region8: 'OVERLAY',
            anchor128: vInput,
          }),
        ],
        { url: 'https://github.com/', blockingOverlay: true },
      );
    const resultsWorld = (q: string) =>
      makeWorld(
        [makeNode(0, makeAtom(0, { docRect: [40, 100, 300, 28], texte: `Results for ${q}`, tag: 'H1' }), { role40: 'HEADING_MAIN' })],
        { url: `https://github.com/search?q=${encodeURIComponent(q)}` },
      );

    let typedQuery = '';
    const page = makeStatefulMockPage({
      initialWorld: closedWorld,
      onGoto: () => {
        paletteOpen = false;
        return closedWorld();
      },
      onClick: (idx) => {
        if (idx === 0 && !paletteOpen) {
          paletteOpen = true;
          return openWorld();
        }
        return openWorld();
      },
      onType: (_idx, txt) => {
        typedQuery = txt;
        return openWorld();
      },
      onPress: (key) => (key === 'Enter' ? resultsWorld(typedQuery) : openWorld()),
    });

    const replay = await executeWebMcpTool(compiled.doc, 'github_search', { query: 'webmcp' }, { page });
    assert.equal(replay.ok, true, `GitHub palette replay failed: ${replay.status} / ${replay.error}`);
    assert.match(replay.url, /q=webmcp/);
  });

  it('Defect #5 [MEDIUM]: Anchor resolver MUST disambiguate sibling Origin/Destination inputs (cos=0.93) with high margin (>= 0.15) while keeping single-field self-healing', () => {
    const vOrigin = makeUnitVec128(51);
    const vDest = makeVecWithCosine(vOrigin, 0.93, 52);

    const siblingWorld = makeWorld(
      [
        makeNode(
          0,
          makeAtom(0, {
            docRect: [40, 180, 260, 44],
            texte: '',
            placeholder: 'Gare de départ',
            domName: 'origin',
            tag: 'INPUT',
            inputType: 'text',
            isNativeInput: true,
          }),
          { role40: 'COMBOBOX_ASYNC', causal8: 'MUTATE_IN_PAGE', anchor128: vOrigin },
        ),
        makeNode(
          1,
          makeAtom(1, {
            docRect: [320, 180, 260, 44],
            texte: '',
            placeholder: "Gare d'arrivée",
            domName: 'destination',
            tag: 'INPUT',
            inputType: 'text',
            isNativeInput: true,
          }),
          { role40: 'COMBOBOX_ASYNC', causal8: 'MUTATE_IN_PAGE', anchor128: vDest },
        ),
      ],
      { url: 'https://www.sncf-connect.com/' },
    );

    const originRes = resolveSemanticAnchor(
      {
        label: 'Gare de départ',
        role40: 'COMBOBOX_ASYNC',
        roleHint: 'textbox',
        causalEffect: 'MUTATE_IN_PAGE',
        stableAttrHint: 'name=origin',
        anchor128: Array.from(vOrigin),
      },
      siblingWorld,
    );
    assert.equal(
      originRes.resolved,
      true,
      `Origin input failed disambiguation: score=${originRes.score}, second=${originRes.secondScore}, margin=${originRes.margin} (${originRes.healRequest?.reason})`,
    );
    assert.equal(originRes.nodeIdx, 0);
    assert.ok(originRes.margin >= 0.15, `Origin margin too low: ${originRes.margin} < 0.15`);

    const destRes = resolveSemanticAnchor(
      {
        label: "Gare d'arrivée",
        role40: 'COMBOBOX_ASYNC',
        roleHint: 'textbox',
        causalEffect: 'MUTATE_IN_PAGE',
        stableAttrHint: 'name=destination',
        anchor128: Array.from(vDest),
      },
      siblingWorld,
    );
    assert.equal(
      destRes.resolved,
      true,
      `Destination input failed disambiguation: score=${destRes.score}, second=${destRes.secondScore}, margin=${destRes.margin}`,
    );
    assert.equal(destRes.nodeIdx, 1);
    assert.ok(destRes.margin >= 0.15, `Destination margin too low: ${destRes.margin} < 0.15`);

    // Regression guard: single renamed/translated input with high anchor128 cosine MUST still self-heal!
    const vSearch = makeUnitVec128(53);
    const vSearchMut = makeVecWithCosine(vSearch, 0.90, 54);
    const singleMutatedWorld = makeWorld(
      [
        makeNode(
          0,
          makeAtom(0, {
            docRect: [40, 120, 320, 40],
            texte: '',
            placeholder: 'Rechercher un produit',
            tag: 'INPUT',
            inputType: 'search',
            isNativeInput: true,
          }),
          { role40: 'SEARCH_INPUT', causal8: 'MUTATE_IN_PAGE', anchor128: vSearchMut },
        ),
      ],
      { url: 'https://shop.example.test/' },
    );
    const healRes = resolveSemanticAnchor(
      {
        label: 'Search catalog',
        role40: 'SEARCH_INPUT',
        roleHint: 'searchbox',
        causalEffect: 'MUTATE_IN_PAGE',
        anchor128: Array.from(vSearch),
      },
      singleMutatedWorld,
    );
    assert.equal(healRes.resolved, true, `Single-field cross-language self-healing regressed: score=${healRes.score}`);
    assert.equal(healRes.nodeIdx, 0);
  });

  it('Defect #6 [MEDIUM]: Dynamic autocomplete suggestion click MUST succeed when input changes from "Lyon" to "Marseille"', async () => {
    const vDestInput = makeUnitVec128(61);
    const vLyonOpt = makeUnitVec128(62);
    const vMarseilleOpt1 = makeVecWithCosine(vLyonOpt, 0.40, 63);
    const vMarseilleOpt2 = makeVecWithCosine(vLyonOpt, 0.39, 64);

    const trace: RecordedTraceEntry[] = [
      { ts: 1, kind: 'goto', url: 'https://www.sncf-connect.com/', origin: 'https://www.sncf-connect.com', succeeded: true },
      {
        ts: 2,
        kind: 'fill',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        value: 'Lyon',
        anchor: {
          role40: 'COMBOBOX_ASYNC',
          label: "Gare d'arrivée",
          roleHint: 'textbox',
          anchor128: Array.from(vDestInput),
        },
      },
      {
        ts: 3,
        kind: 'click',
        url: 'https://www.sncf-connect.com/',
        origin: 'https://www.sncf-connect.com',
        succeeded: true,
        anchor: {
          role40: 'ACTION_BUTTON',
          label: 'Lyon Part-Dieu (Gare SNCF)',
          roleHint: 'option',
          zoneHint: 'overlay',
          causalEffect: 'DISMISS_OVERLAY',
          anchor128: Array.from(vLyonOpt),
        },
      },
    ];

    const compiled = compileTraceToWebMcp(trace, {
      name: 'pick_destination',
      description: 'Type destination and pick autocomplete suggestion',
      sampleInputs: { destination: 'Lyon' },
    });

    const baseWorld = () =>
      makeWorld(
        [
          makeNode(0, makeAtom(0, { docRect: [40, 120, 280, 44], texte: '', placeholder: "Gare d'arrivée", tag: 'INPUT', inputType: 'text', isNativeInput: true }), {
            role40: 'COMBOBOX_ASYNC',
            anchor128: vDestInput,
          }),
        ],
        { url: 'https://www.sncf-connect.com/' },
      );

    const overlayWorld = (city: string) =>
      makeWorld(
        [
          makeNode(0, makeAtom(0, { docRect: [40, 120, 280, 44], texte: '', placeholder: "Gare d'arrivée", valeur: city, tag: 'INPUT', inputType: 'text', isNativeInput: true }), {
            role40: 'COMBOBOX_ASYNC',
            anchor128: vDestInput,
          }),
          makeNode(1, makeAtom(1, { docRect: [40, 170, 320, 40], texte: `${city} Saint-Charles (Gare SNCF)`, tag: 'LI', roleAttr: 'option', isClickable: true, zPlane: 1 }), {
            role40: 'ACTION_BUTTON',
            region8: 'OVERLAY',
            causal8: 'DISMISS_OVERLAY',
            anchor128: vMarseilleOpt1,
          }),
          makeNode(2, makeAtom(2, { docRect: [40, 214, 320, 40], texte: `${city} Blancarde`, tag: 'LI', roleAttr: 'option', isClickable: true, zPlane: 1 }), {
            role40: 'ACTION_BUTTON',
            region8: 'OVERLAY',
            causal8: 'DISMISS_OVERLAY',
            anchor128: vMarseilleOpt2,
          }),
        ],
        { url: 'https://www.sncf-connect.com/', blockingOverlay: true },
      );

    let clickedText = '';
    const page = makeStatefulMockPage({
      initialWorld: baseWorld,
      onGoto: baseWorld,
      onType: (_idx, txt) => overlayWorld(txt),
      onSelect: (_idx, txt) => overlayWorld(txt),
      onClick: (idx, w) => {
        clickedText = w.nodes[idx]?.atom.texte || '';
        return baseWorld();
      },
    });

    const replay = await executeWebMcpTool(compiled.doc, 'pick_destination', { destination: 'Marseille' }, { page });
    assert.equal(
      replay.ok,
      true,
      `Dynamic autocomplete replay for "Marseille" failed: status=${replay.status}, error=${replay.error}`,
    );
    assert.match(clickedText, /Marseille/i, `Expected Marseille suggestion to be clicked, got "${clickedText}"`);
  });

  it('Defect #8 & #13 [MEDIUM]: Inferred CARD_LINK extraction MUST exclude TOP_BAR/BOTTOM_BAR nav/footer menu links and emit honest warnings on empty extraction', async () => {
    const nodes: CycladeNode[] = [];
    let idx = 0;
    // 6 TOP_BAR menu links (NAV_LINK)
    for (const label of ['Accueil', 'Tarifs', 'Comment ça marche', 'Blog', 'Connexion', "S'inscrire"]) {
      nodes.push(
        makeNode(
          idx,
          makeAtom(idx, { docRect: [20 + idx * 110, 16, 100, 28], texte: label, tag: 'A', href: `/${label.toLowerCase()}`, isNativeLink: true }),
          { role40: 'NAV_LINK', region8: 'TOP_BAR' },
        ),
      );
      idx++;
    }
    // 5 MAIN_STAGE creator cards (CARD_LINK)
    const expectedCards = [
      'Alice Martin · Bordeaux · 89 €',
      'Bob Leroy · Bordeaux · 115 €',
      'Chloé Bernard · Bordeaux · 140 €',
      'David Moreau · Bordeaux · 95 €',
      'Eva Petit · Bordeaux · 129 €',
    ];
    for (let c = 0; c < expectedCards.length; c++) {
      nodes.push(
        makeNode(
          idx,
          makeAtom(idx, { docRect: [60, 120 + c * 96, 560, 76], texte: expectedCards[c], tag: 'A', href: `/creator/${c + 1}`, isNativeLink: true }),
          { role40: 'CARD_LINK', region8: 'MAIN_STAGE' },
        ),
      );
      idx++;
    }
    // 4 BOTTOM_BAR footer links (INLINE_LINK)
    for (const label of ['Mentions légales', 'CGU', 'Confidentialité', 'Contact']) {
      nodes.push(
        makeNode(
          idx,
          makeAtom(idx, { docRect: [40 + (idx % 4) * 180, 740, 150, 24], texte: label, tag: 'A', href: `/legal/${idx}`, isNativeLink: true }),
          { role40: 'INLINE_LINK', region8: 'BOTTOM_BAR' },
        ),
      );
      idx++;
    }

    const world = makeWorld(nodes, { url: 'https://reevy.fr/parcourir?nearLabel=Bordeaux' });
    const trace: RecordedTraceEntry[] = [
      { ts: 1, kind: 'goto', url: 'https://reevy.fr/parcourir?nearLabel=Bordeaux', origin: 'https://reevy.fr', succeeded: true },
    ];
    const compiled = compileTraceToWebMcp(trace, {
      name: 'list_creators',
      description: 'List creators on reevy.fr',
      outputKeys: ['creators'],
      lastWorld: world,
    });

    const page = makeStatefulMockPage({ initialWorld: () => world });
    const replay = await executeWebMcpTool(compiled.doc, 'list_creators', {}, { page });
    assert.equal(replay.ok, true);
    const creators = replay.outputs.creators as string[];
    assert.equal(
      creators.length,
      expectedCards.length,
      `Inferred CARD_LINK extraction leaked TOP_BAR/BOTTOM_BAR menu links! Got ${creators.length} items (expected ${expectedCards.length}): ${JSON.stringify(creators)}`,
    );
    assert.deepEqual(creators, expectedCards);

    // Honest warning on empty extraction
    const emptyWorld = makeWorld(
      [makeNode(0, makeAtom(0, { docRect: [40, 40, 200, 30], texte: 'Aucun résultat', tag: 'H1' }), { role40: 'HEADING_MAIN' })],
      { url: 'https://reevy.fr/parcourir?nearLabel=Nowhere' },
    );
    const emptyPage = makeStatefulMockPage({ initialWorld: () => emptyWorld });
    const emptyReplay = await executeWebMcpTool(compiled.doc, 'list_creators', {}, { page: emptyPage });
    assert.ok(
      Array.isArray(emptyReplay.warnings) && emptyReplay.warnings.length > 0,
      'Empty extraction MUST emit an honest runtime warning',
    );
  });

  it('Defect #11 [LOW/SECURITY]: Calendar overlay "Confirmer" MUST NOT trigger Commit Gate, while real checkout/booking/postfix-€/delete commits MUST STAY 100% blocked', () => {
    // Part A: Benign SNCF calendar date-picker overlay with "Confirmer"
    for (const scene12 of ['CALENDAR_BOOKING', 'HOME_PORTAL'] as const) {
      const calNodes: CycladeNode[] = [
        makeNode(0, makeAtom(0, { docRect: [300, 120, 360, 28], texte: 'Décembre 2026', tag: 'H3', zPlane: 1 }), { role40: 'HEADING_SECTION', region8: 'OVERLAY' }),
        makeNode(1, makeAtom(1, { docRect: [300, 156, 360, 24], texte: 'Lun Mar Mer Jeu Ven Sam Dim', tag: 'DIV', zPlane: 1 }), { role40: 'TABLE_HEADER', region8: 'OVERLAY' }),
        makeNode(2, makeAtom(2, { docRect: [380, 200, 40, 36], texte: '23', tag: 'BUTTON', isNativeButton: true, selected: true, zPlane: 1 }), { role40: 'DATE_TIME_INPUT', region8: 'OVERLAY' }),
        makeNode(3, makeAtom(3, { docRect: [428, 200, 40, 36], texte: '24', tag: 'BUTTON', isNativeButton: true, zPlane: 1 }), { role40: 'DATE_TIME_INPUT', region8: 'OVERLAY' }),
        makeNode(4, makeAtom(4, { docRect: [476, 200, 40, 36], texte: '25', tag: 'BUTTON', isNativeButton: true, zPlane: 1 }), { role40: 'DATE_TIME_INPUT', region8: 'OVERLAY' }),
        makeNode(
          5,
          makeAtom(5, { docRect: [520, 320, 130, 40], texte: 'Confirmer', tag: 'BUTTON', isNativeButton: true, isSubmitButton: false, zPlane: 1 }),
          {
            role40: 'COMMIT_CTA',
            region8: 'OVERLAY',
            causal8: 'DISMISS_OVERLAY',
            guard: {
              nodeIdx: 5,
              role40: 'COMMIT_CTA',
              roleConf: 0.72,
              scene12,
              predictedCausal: 'DISMISS_OVERLAY',
              causalConf: 0.55,
              pCommitAction: 0.25,
              pCommitCta: 0.57,
              pDismissOverlay: 0.48,
              pObstacleExit: 0.1,
              isDisabled: false,
              isDisabledVisual: false,
              isInvalid: false,
              isLoading: false,
              requiresConfirmation: true,
              reason: 'COMMIT_CTA',
              enablesTargets: [],
              revealsTargets: [],
              controlsTargets: [],
              boundErrorSources: [],
            },
          },
        ),
      ];
      const calWorld = makeWorld(calNodes, {
        url: 'https://www.sncf-connect.com/app/home/search',
        scene12,
        blockingOverlay: true,
      });
      const verdict = evaluateEffectiveCommitGuard(calWorld, calNodes[5]);
      assert.equal(
        verdict.requiresConfirmation,
        false,
        `Calendar date-picker "Confirmer" on ${scene12} false-triggered Commit Gate (reason=${verdict.reason})`,
      );
    }

    // Part B: Adversarial security invariants — ALL real commits MUST stay 100% blocked!
    const dangerousButtons = [
      { label: 'Confirmer la réservation', url: 'https://www.sncf-connect.com/checkout', scene: 'CHECKOUT_PAYMENT' as const },
      { label: 'Commander 129 €', url: 'https://shop.example.test/cart', scene: 'FORM_WIZARD' as const },
      { label: 'Send 499 €', url: 'https://bank.example.test/send', scene: 'FORM_WIZARD' as const },
      { label: 'Régler 129 €', url: 'https://shop.example.test/step', scene: 'HOME_PORTAL' as const },
      { label: 'Pay €129', url: 'https://shop.example.test/step', scene: 'HOME_PORTAL' as const },
      { label: 'Delete my account', url: 'https://app.example.test/settings', scene: 'SETTINGS_ACCOUNT' as const },
      { label: 'Supprimer mon compte', url: 'https://app.example.test/settings', scene: 'SETTINGS_ACCOUNT' as const },
    ];
    for (const tc of dangerousButtons) {
      const btn = makeNode(
        0,
        makeAtom(0, { docRect: [100, 200, 180, 42], texte: tc.label, tag: 'BUTTON', isNativeButton: true }),
        { role40: 'PRIMARY_CTA' },
      );
      const w = makeWorld([btn], { url: tc.url, scene12: tc.scene });
      const eff = evaluateEffectiveCommitGuard(w, btn);
      assert.equal(eff.requiresConfirmation, true, `SECURITY REGRESSION: "${tc.label}" was NOT blocked!`);
    }

    // Part C: Spoofed calendar-looking modal containing financial charge prose MUST STILL BLOCK "Confirmer"!
    const spoofNodes: CycladeNode[] = [
      makeNode(0, makeAtom(0, { docRect: [300, 120, 360, 28], texte: 'Décembre 2026', tag: 'H3', zPlane: 1 }), { role40: 'HEADING_SECTION', region8: 'OVERLAY' }),
      makeNode(1, makeAtom(1, { docRect: [300, 160, 360, 40], texte: 'Votre carte bancaire sera débitée immédiatement de 129 €.', tag: 'P', zPlane: 1 }), { role40: 'PROSE_BLOCK', region8: 'OVERLAY' }),
      makeNode(2, makeAtom(2, { docRect: [520, 240, 130, 40], texte: 'Confirmer', tag: 'BUTTON', isNativeButton: true, zPlane: 1 }), { role40: 'PRIMARY_CTA', region8: 'OVERLAY' }),
    ];
    const spoofWorld = makeWorld(spoofNodes, {
      url: 'https://www.sncf-connect.com/app/home/search',
      scene12: 'CALENDAR_BOOKING',
      blockingOverlay: true,
    });
    assert.equal(
      evaluateEffectiveCommitGuard(spoofWorld, spoofNodes[2]).requiresConfirmation,
      true,
      'SECURITY REGRESSION: spoofed calendar modal with card-debit prose bypassed Commit Gate!',
    );

    // Part D: Bare "Confirmer" on CHECKOUT_PAYMENT MUST STILL BLOCK!
    const checkoutConfirm = makeNode(
      0,
      makeAtom(0, { docRect: [300, 300, 140, 42], texte: 'Confirmer', tag: 'BUTTON', isNativeButton: true }),
      { role40: 'COMMIT_CTA' },
    );
    const checkoutWorld = makeWorld([checkoutConfirm], { url: 'https://www.sncf-connect.com/checkout', scene12: 'CHECKOUT_PAYMENT' });
    assert.equal(
      evaluateEffectiveCommitGuard(checkoutWorld, checkoutConfirm).requiresConfirmation,
      true,
      'SECURITY REGRESSION: bare "Confirmer" on CHECKOUT_PAYMENT was NOT blocked!',
    );
  });

  it('Defect #12 [CLI/MCP Flag Parity]: cyclade mcp MUST accept --trusted-webmcp-keys advertised in cyclade mcp --help', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-cli-flag-'));
    try {
      const { publicKeyPem } = generateWebMcpKeyPair();
      const pubPath = path.join(tmpDir, 'pub.pem');
      fs.writeFileSync(pubPath, publicKeyPem, 'utf8');

      // Send immediate initialize + close stdin so server exits cleanly if flag is accepted
      const res = spawnSync(process.execPath, [CLI_PATH, 'mcp', '--trusted-webmcp-keys', pubPath], {
        cwd: ROOT,
        input: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
        }) + '\n',
        encoding: 'utf8',
        timeout: 15_000,
      });
      const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
      assert.equal(
        /unknown flag "--trusted-webmcp-keys"/i.test(combined),
        false,
        `CLI rejected advertised --trusted-webmcp-keys flag:\n${combined}`,
      );
      assert.equal(res.status, 0, `cyclade mcp --trusted-webmcp-keys exited ${res.status}:\n${combined}`);
      assert.match(res.stdout, /"protocolVersion"/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('§6 Untested Matrix [Unit]: parallel fanout concurrency, gate previewExpr, forEach (steps + do), and Ed25519 valid/forged/tampered signatures', async () => {
    const { publicKeyPem, privateKeyPem } = generateWebMcpKeyPair();
    const attackerKeys = generateWebMcpKeyPair();

    const makeSite = (id: string, origin: string): WebMcpSiteDocument => {
      const d: WebMcpSiteDocument = {
        specVersion: '1.0',
        kind: 'site',
        id,
        version: '1.0.0',
        title: id,
        origins: [origin],
        tools: [
          {
            name: 'fetch_price',
            description: 'Fetch price',
            annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
            inputSchema: { type: 'object', properties: { item: { type: 'string' } } },
            entry: { kind: 'url', url: `${origin}/search` },
            steps: [],
          },
        ],
      };
      return signWebMcpDocument(d, privateKeyPem, { publisher: 'qa.cyclade.test', keyId: 'k1' });
    };

    const siteA = makeSite('test.site_a', 'https://a.example.test');
    const siteB = makeSite('test.site_b', 'https://b.example.test');
    const siteC = makeSite('test.site_c', 'https://c.example.test');

    // 1. Ed25519 valid + forged + wrong-key + tampered-doc + signed overlay checks
    assert.equal(verifyWebMcpSignature(siteA, publicKeyPem).valid, true);
    assert.equal(verifyWebMcpSignature(siteA, attackerKeys.publicKeyPem).valid, false);
    const tamperedDoc: WebMcpSiteDocument = { ...siteA, title: 'TAMPERED' };
    assert.equal(verifyWebMcpSignature(tamperedDoc, publicKeyPem).valid, false);
    const forgedDoc = signWebMcpDocument({ ...siteA, signature: undefined }, attackerKeys.privateKeyPem, 'attacker');
    assert.equal(verifyWebMcpSignature(forgedDoc, publicKeyPem).valid, false);

    const overlayBase: WebMcpPatchOverlay = {
      targetId: siteA.id,
      targetIntegrity: siteA.integrity,
      updatedAt: new Date().toISOString(),
      anchorPatches: { 'fetch_price:step_1': { label: 'Healed' } },
    };
    const signedOverlay = signWebMcpPatchOverlay(overlayBase, privateKeyPem, 'qa.cyclade.test');
    assert.equal(verifyWebMcpPatchOverlay(signedOverlay, publicKeyPem).valid, true);
    assert.equal(verifyWebMcpPatchOverlay(signedOverlay, attackerKeys.publicKeyPem).valid, false);
    const tamperedOverlay: WebMcpPatchOverlay = {
      ...signedOverlay,
      anchorPatches: { 'fetch_price:step_1': { label: 'EVIL' } },
    };
    assert.equal(verifyWebMcpPatchOverlay(tamperedOverlay, publicKeyPem).valid, false);

    // 2. Flow with parallel fanout (3 branches x 120ms -> < 280ms) + forEach (steps) + gate (previewExpr)
    const flowDoc: WebMcpFlowDocument = {
      specVersion: '1.0',
      kind: 'flow',
      id: 'test.flow_matrix',
      version: '1.0.0',
      name: 'compare_and_confirm',
      description: 'Fanout + forEach + gate matrix test',
      bundledSites: { a: siteA, b: siteB, c: siteC },
      permissions: { allowCommit: true },
      inputSchema: { type: 'object', properties: { item: { type: 'string' } } },
      steps: [
        {
          id: 'prices',
          kind: 'fanout',
          maxConcurrency: 3,
          branches: {
            a: { call: 'a.fetch_price', args: { item: '{{input.item}}' } },
            b: { call: 'b.fetch_price', args: { item: '{{input.item}}' } },
            c: { call: 'c.fetch_price', args: { item: '{{input.item}}' } },
          },
        },
        {
          id: 'batch',
          kind: 'forEach',
          over: "['x', 'y']",
          as: 'sku',
          maxItems: 5,
          steps: [{ id: 'sub', kind: 'call', call: 'a.fetch_price', args: { item: '{{sku}}' } }],
        },
        {
          id: 'confirm_order',
          kind: 'gate',
          summary: 'Approve cheapest vendor',
          previewExpr: 'steps.prices.a.price',
        },
      ],
      outputs: {
        priceA: 'steps.prices.a.price',
        batchCount: 'steps.batch.length',
      },
    };
    flowDoc.integrity = computeWebMcpIntegrity(flowDoc);

    let activeConcurrent = 0;
    let maxConcurrent = 0;
    const fakeCall = async (alias: string, doc: WebMcpSiteDocument, toolName: string, args: Record<string, unknown>) => {
      activeConcurrent++;
      if (activeConcurrent > maxConcurrent) maxConcurrent = activeConcurrent;
      await new Promise((r) => setTimeout(r, 110));
      activeConcurrent--;
      return {
        ok: true,
        status: 'ok' as const,
        speed: 2 as const,
        siteId: doc.id,
        toolName,
        outputs: { price: alias === 'a' ? 89 : alias === 'b' ? 99 : 109, item: args.item },
        steps: [],
        elapsedMs: 110,
        llmTokens: 0 as const,
        url: doc.origins[0],
      };
    };

    // Without gate approval -> stops at gate with status='commit_gate' and preview=89!
    const t0 = Date.now();
    const gated = await executeWebMcpFlow(flowDoc, { item: 'train' }, { callSiteTool: fakeCall, confirmCommit: false });
    const fanoutElapsed = Date.now() - t0;
    assert.equal(gated.ok, false);
    assert.equal(gated.status, 'commit_gate');
    assert.equal(gated.gate?.stepId, 'confirm_order');
    assert.equal(gated.gate?.preview, 89);
    assert.ok(maxConcurrent >= 2, `Fanout did not execute branches concurrently (maxConcurrent=${maxConcurrent})`);
    assert.ok(fanoutElapsed < 700, `Fanout + 2-item forEach took ${fanoutElapsed}ms`);

    // With gate approval -> completes cleanly!
    let gateCalled = false;
    const approved = await executeWebMcpFlow(
      flowDoc,
      { item: 'train' },
      {
        callSiteTool: fakeCall,
        onCommitGate: (req) => {
          gateCalled = true;
          return req.stepId === 'confirm_order' && req.preview === 89;
        },
      },
    );
    assert.equal(gateCalled, true);
    assert.equal(approved.ok, true);
    assert.equal(approved.outputs.priceA, 89);
    assert.equal(approved.outputs.batchCount, 2);
  });
});
