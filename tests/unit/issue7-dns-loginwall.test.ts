/**
 * Regression suite for GitHub Issue #7 (reported by @jameswagar):
 *   1. In-flight DNS lookup coalescing per host in `assertSafeNavigationUrlWithDns`
 *      prevents concurrent subresource bursts from congesting the resolver and hitting
 *      the 4s fail-closed DNS timeout while preserving strict per-caller SSRF isolation.
 *   2. Deterministic `LOGIN_WALL` gating in `perceiveCycladeWorld` requires at least
 *      one visible, unoccluded, optically visible, enabled `<input type="password">`.
 */
import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  assertSafeNavigationUrlWithDns,
  CYCLADE1_SCENE12_NAMES,
  perceiveCycladeWorld,
  SsrfBlockedError,
  type Cyclade1OnnxEngine,
  type Cyclade1Perception,
  type RetinaFrame,
} from '@cyclade/engine';

type AtomeVisuel = RetinaFrame['champ']['atomes'][number];

function makeAtom(overrides: Partial<AtomeVisuel> = {}): AtomeVisuel {
  return {
    backendId: 100,
    tag: 'BUTTON',
    roleAttr: '',
    inputType: '',
    texte: 'Sign in',
    placeholder: '',
    domName: '',
    domId: '',
    href: '',
    valeur: '',
    checked: null,
    expanded: null,
    selected: null,
    invalid: false,
    disabled: false,
    required: false,
    pointerNone: false,
    isNativeButton: true,
    isNativeLink: false,
    isNativeInput: false,
    isNativeSelect: false,
    isNativeCheckRadio: false,
    isEditable: false,
    isSubmitButton: false,
    isClickable: true,
    cursorPointer: true,
    hasListener: false,
    isDropdown: false,
    hasPopup: '',
    ariaLabelOnly: false,
    isClipped: false,
    inViewport: true,
    occluded: false,
    occludedBy: 0,
    opticallyInvisible: false,
    textMasked: false,
    hasBgImage: false,
    zPlane: 0,
    docRect: [20, 20, 120, 36],
    vpRect: [20, 20, 120, 36],
    frameId: 'main',
    frameOrigin: 'same-origin',
    frameDepth: 0,
    inShadowDom: false,
    optique: {
      fg: [15, 23, 42, 1],
      bg: [255, 255, 255, 1],
      contrast: 15,
      opacity: 1,
      fontSize: 16,
      fontWeight: 500,
      redSalience: 0,
    },
    ...overrides,
  } as AtomeVisuel;
}

function makeFakePerception(n: number, sceneProbs: Partial<Record<(typeof CYCLADE1_SCENE12_NAMES)[number], number>>): Cyclade1Perception {
  const scene12Probs = new Float32Array(12);
  for (const [name, p] of Object.entries(sceneProbs)) {
    const idx = CYCLADE1_SCENE12_NAMES.indexOf(name as (typeof CYCLADE1_SCENE12_NAMES)[number]);
    if (idx >= 0) scene12Probs[idx] = p as number;
  }
  return {
    numNodes: n,
    numEdges: 0,
    hTemporal: new Float32Array(n * 384),
    role40Probs: new Float32Array(n * 40),
    scene12Probs,
    state12Probs: new Float32Array(n * 12),
    delta8Probs: new Float32Array(n * 8),
    edge10Probs: new Float32Array(0),
    edgeSrc: new Int32Array(0),
    edgeDst: new Int32Array(0),
    readingScore: new Float32Array(n),
    parent2dPred: new Int32Array(n).fill(-1),
    region8Probs: new Float32Array(n * 8),
    anchor128: new Float32Array(n * 128),
    causal8Probs: new Float32Array(n * 8),
    iconAlign256: new Float32Array(n * 256),
    webTokens: new Float32Array(16 * 384),
    inferMs: 1.5,
    temporalMode: false,
  };
}

function makeFakeRetina(atoms: AtomeVisuel[], url = 'https://github.com/torvalds/linux'): RetinaFrame {
  const n = atoms.length;
  return {
    url,
    title: 'GitHub - torvalds/linux',
    viewport: { width: 1280, height: 800 },
    deviceViewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0, docWidth: 1280, docHeight: 3000 },
    dpr: 1,
    documentKey: 'doc-issue7',
    navigationEpoch: 1,
    champ: {
      atomes: atoms,
      boites: [],
      scrim: null,
      viewport: { width: 1280, height: 800 },
      scroll: { x: 0, y: 0, docWidth: 1280, docHeight: 3000 },
    },
    graphe: { aretes: [], liaisons: [], groupes: [] },
    tensors: {
      numNodes: n,
      nodeFeatures: new Float32Array(n * 192),
      edgeSrc: new Int32Array(0),
      edgeDst: new Int32Array(0),
      edgeFeatures: new Float32Array(0),
    },
    nativeWebMcp: [],
    captureMs: 10,
  } as unknown as RetinaFrame;
}

function makeFakeEngine(perc: Cyclade1Perception): Cyclade1OnnxEngine {
  return {
    potionLoaded: true,
    infer: async () => perc,
    classifyIcon256: () => null,
    encodeText256: () => null,
  } as unknown as Cyclade1OnnxEngine;
}

describe('GitHub Issue #7 — In-Flight DNS Coalescing & LOGIN_WALL Password Gate', () => {
  it('1. Coalesces 65 concurrent DNS lookups for the same host into 1 lookup and clears slot on settle', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });

    const dnsLookup = async (_host: string) => {
      calls++;
      await gate;
      return [{ address: '185.199.108.154' }];
    };

    const burst = Array.from({ length: 65 }, (_, i) =>
      assertSafeNavigationUrlWithDns(
        `https://github.githubassets.com/assets/chunk-${i}.js`,
        'https://github.com/torvalds/linux',
        false,
        { dnsLookup },
      ),
    );
    // Let microtasks queue up on the single in-flight promise
    await Promise.resolve();
    assert.equal(calls, 1, 'Expected all 65 concurrent requests for the same host to share 1 in-flight DNS lookup');

    release();
    await Promise.all(burst);
    assert.equal(calls, 1);

    // After settlement, customLookup is never cached cross-call: a subsequent call invokes dnsLookup fresh
    await assertSafeNavigationUrlWithDns(
      'https://github.githubassets.com/assets/chunk-late.js',
      'https://github.com/torvalds/linux',
      false,
      { dnsLookup },
    );
    assert.equal(calls, 2, 'Expected in-flight slot to be cleared after settlement so fresh lookups run cleanly');
  });

  it('2. Coalescing preserves strict per-caller SSRF isolation (public pivot blocked while intranet caller succeeds)', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });

    const dnsLookup = async (_host: string) => {
      calls++;
      await gate;
      return [{ address: '10.24.5.19' }];
    };

    const publicPivot = assertSafeNavigationUrlWithDns(
      'https://erp.example.com/api/data',
      'https://evil-public.example.org/',
      false,
      { allowPrivateNetwork: true, dnsLookup },
    );
    const intranetNav = assertSafeNavigationUrlWithDns(
      'https://erp.example.com/api/data',
      'about:blank',
      false,
      { allowPrivateNetwork: true, dnsLookup },
    );
    const unauthCaller = assertSafeNavigationUrlWithDns(
      'https://erp.example.com/api/data',
      'about:blank',
      false,
      { allowPrivateNetwork: false, dnsLookup },
    );

    release();
    const [pivotRes, intraRes, unauthRes] = await Promise.allSettled([publicPivot, intranetNav, unauthCaller]);
    assert.equal(calls, 1, 'All 3 concurrent callers should share 1 DNS lookup');
    assert.equal(intraRes.status, 'fulfilled', 'Authorized intranet navigation must succeed');
    assert.equal(pivotRes.status, 'rejected', 'Public-to-private pivot must still fail closed');
    assert.ok(pivotRes.status === 'rejected' && pivotRes.reason instanceof SsrfBlockedError);
    assert.equal(unauthRes.status, 'rejected', 'Unauthorized caller without allowPrivateNetwork must still fail closed');
    assert.ok(unauthRes.status === 'rejected' && unauthRes.reason instanceof SsrfBlockedError);
  });

  it('3. Suppresses LOGIN_WALL when no visible enabled password input exists (falls back to runner-up scene)', async () => {
    const atoms = [
      makeAtom({ backendId: 1, tag: 'A', texte: 'Sign in', isNativeLink: true, isNativeButton: false }),
      makeAtom({ backendId: 2, tag: 'A', texte: 'Sign up', isNativeLink: true, isNativeButton: false }),
      // Hidden, occluded, and disabled password inputs MUST NOT unlock LOGIN_WALL
      makeAtom({ backendId: 3, tag: 'INPUT', inputType: 'password', isNativeInput: true, isNativeButton: false, occluded: true }),
      makeAtom({ backendId: 4, tag: 'INPUT', inputType: 'password', isNativeInput: true, isNativeButton: false, opticallyInvisible: true }),
      makeAtom({ backendId: 5, tag: 'INPUT', inputType: 'password', isNativeInput: true, isNativeButton: false, inViewport: false }),
      makeAtom({ backendId: 6, tag: 'INPUT', inputType: 'password', isNativeInput: true, isNativeButton: false, disabled: true }),
    ];
    const perc = makeFakePerception(atoms.length, { LOGIN_WALL: 0.72, DASHBOARD_TABLE: 0.21, HOME_PORTAL: 0.07 });
    const world = await perceiveCycladeWorld(makeFakeEngine(perc), makeFakeRetina(atoms));

    assert.equal(world.scene12, 'DASHBOARD_TABLE', 'Must fall back to runner-up scene when no visible enabled password input exists');
    assert.ok(Math.abs(world.sceneConf - 0.21) < 1e-6, `Expected honest runner-up confidence 0.21, got ${world.sceneConf}`);
  });

  it('4. Preserves LOGIN_WALL when a visible, unoccluded, enabled password input is present', async () => {
    const atoms = [
      makeAtom({ backendId: 1, tag: 'INPUT', inputType: 'email', isNativeInput: true, isNativeButton: false, texte: '' }),
      makeAtom({ backendId: 2, tag: 'INPUT', inputType: 'password', isNativeInput: true, isNativeButton: false, texte: '' }),
      makeAtom({ backendId: 3, tag: 'BUTTON', texte: 'Sign in', isSubmitButton: true }),
    ];
    const perc = makeFakePerception(atoms.length, { LOGIN_WALL: 0.86, FORM_WIZARD: 0.11, HOME_PORTAL: 0.03 });
    const world = await perceiveCycladeWorld(makeFakeEngine(perc), makeFakeRetina(atoms, 'https://github.com/login'));

    assert.equal(world.scene12, 'LOGIN_WALL');
    assert.ok(Math.abs(world.sceneConf - 0.86) < 1e-6);
  });
});
