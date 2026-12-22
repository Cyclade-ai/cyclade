import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  isCloudMetadataHost,
  isIntranetHost,
  isIntranetIp,
  isLoopbackHostName,
  isPrivateHost,
  serializeInPageHostGuard,
} from '../../packages/cdp-core/src/net-guard';
import { reviewChanged } from '../../packages/engine/src/browser/action-reviews';
import { isLikelyCommitLabel } from '../../packages/engine/src/hands/hands';
import { isControlValueOpticallyVisible } from '../../packages/engine/src/brain/world';
import {
  CYCLADE1_CAUSAL8_NAMES,
  CYCLADE1_DELTA8_NAMES,
  CYCLADE1_REGION8_NAMES,
  CYCLADE1_ROLE40_NAMES,
  CYCLADE1_SCENE12_NAMES,
  CYCLADE1_STATE12_NAMES,
  buildGuardEdgeIndex,
  evaluateCausalGuard,
  type Cyclade1Perception,
} from '../../packages/engine/src/brain/cyclade1';
import {
  cardDestination,
  enclosingLinks,
  foldVerifiedLabels,
  simpleLabelTargets,
} from '../../packages/engine/src/retina/control-identity';
import { hasCleanIconRim, hasPaintedTransparentIcon, iconForeground } from '../../packages/engine/src/retina/icon-shape';
import { buildSemanticAnchorFromNode, resolveSemanticAnchor } from '../../packages/engine/src/webmcp/anchor-resolver';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import type { AtomeVisuel, ChampPhysique } from '../../packages/engine/src/retina/physics';

test('M1 B1+B19: Node net-guard and serialized in-page WebSocket/WebTransport guard match on full IPv6 SSRF matrix', () => {
  const js = serializeInPageHostGuard();
  const inPage = new Function(
    js + '\nreturn { isCloudMetadataHost, isLoopbackHostName, isIntranetHost, isPrivateHost };',
  )() as {
    isCloudMetadataHost: (h: string) => boolean;
    isLoopbackHostName: (h: string) => boolean;
    isIntranetHost: (h: string) => boolean;
    isPrivateHost: (h: string) => boolean;
  };

  assert.equal(isIntranetIp('64:ff9b:1::1'), true);
  assert.equal(isIntranetHost('64:ff9b:1::1'), true);

  const matrix: Array<[string, 'imds' | 'loopback' | 'intranet' | 'private_other' | 'public']> = [
    ['::ffff:a9fe:a9fe', 'imds'],
    ['::ffff:169.254.169.254', 'imds'],
    ['::ffff:6464:64c8', 'imds'],
    ['::ffff:0:1', 'imds'],
    ['::ffff:0:a9fe:a9fe', 'imds'],
    ['64:ff9b::a9fe:a9fe', 'imds'],
    ['2002:a9fe:a9fe::1', 'imds'],
    ['fd00:ec2::254', 'imds'],
    ['fe80::1', 'imds'],
    ['::1', 'loopback'],
    ['::ffff:7f00:1', 'loopback'],
    ['64:ff9b::7f00:1', 'loopback'],
    ['::ffff:a00:1', 'intranet'],
    ['::ffff:c0a8:101', 'intranet'],
    ['::ffff:ac10:1', 'intranet'],
    ['::ffff:6440:1', 'intranet'],
    ['64:ff9b:1::1', 'intranet'],
    ['fc00::1', 'intranet'],
    ['2001:db8::1', 'private_other'],
    ['2606:4700:4700::1111', 'public'],
    ['example.com', 'public'],
  ];

  for (const [host, expected] of matrix) {
    assert.equal(inPage.isCloudMetadataHost(host), isCloudMetadataHost(host), `IMDS parity for ${host}`);
    assert.equal(inPage.isLoopbackHostName(host), isLoopbackHostName(host), `Loopback parity for ${host}`);
    assert.equal(inPage.isIntranetHost(host), isIntranetHost(host), `Intranet parity for ${host}`);
    assert.equal(inPage.isPrivateHost(host), isPrivateHost(host), `Private parity for ${host}`);

    if (expected === 'imds') {
      assert.equal(inPage.isCloudMetadataHost(host), true, `${host} must be IMDS`);
    } else if (expected === 'loopback') {
      assert.equal(inPage.isLoopbackHostName(host), true, `${host} must be loopback`);
    } else if (expected === 'intranet') {
      assert.equal(inPage.isIntranetHost(host), true, `${host} must be intranet`);
    } else if (expected === 'private_other') {
      assert.equal(inPage.isPrivateHost(host), true, `${host} must be private`);
    } else {
      assert.equal(inPage.isPrivateHost(host), false, `${host} must be public`);
    }
  }
});

test('M1 B2: reviewChanged blocks hover-swap TOCTOU into commit labels without rejecting unchanged confirmed commits', () => {
  const previewBtn = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: 'Preview', docRect: [10, 10, 100, 32] }),
    { interactive: true, role40: 'ACTION_BUTTON' },
  );
  const payBtn = makeNode(
    1,
    makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: 'Pay $50', docRect: [130, 10, 100, 32] }),
    { interactive: true, role40: 'COMMIT_CTA' },
  );
  const world = makeSyntheticWorld([previewBtn, payBtn], { url: 'https://shop.example.com/cart' });

  // Hover-swap from benign "Preview" -> "Pay $500 Now" MUST trigger reviewChanged even with no host reviewActions
  assert.equal(reviewChanged(world, previewBtn, false, 'Pay $500 Now', isLikelyCommitLabel), true);
  assert.equal(reviewChanged(world, previewBtn, false, 'Confirm wire transfer', isLikelyCommitLabel), true);
  // Benign hover text change stays allowed
  assert.equal(reviewChanged(world, previewBtn, false, 'Show details', isLikelyCommitLabel), false);
  // Unchanged confirmed commit click MUST remain allowed
  assert.equal(reviewChanged(world, payBtn, false, 'Pay $50', isLikelyCommitLabel), false);
  // Amount/action mutation on an already-approved commit button MUST be rejected ("Pay $50" -> "Pay $500")
  assert.equal(reviewChanged(world, payBtn, false, 'Pay $500', isLikelyCommitLabel), true);
});

test('M1 B3: isControlValueOpticallyVisible checks real colorAlpha even when composited fg[3] === 1', () => {
  const visibleAtom = makeBaseAtom(0, {
    tag: 'INPUT',
    isNativeInput: true,
    texte: '',
    docRect: [10, 10, 180, 32],
  });
  visibleAtom.optique = { ...visibleAtom.optique, fg: [0, 0, 0, 1], colorAlpha: 1, opacity: 1, contrast: 12 };
  assert.equal(isControlValueOpticallyVisible(visibleAtom), true);

  const transparentColorAtom = makeBaseAtom(1, {
    tag: 'INPUT',
    isNativeInput: true,
    texte: '',
    docRect: [10, 50, 180, 32],
  });
  transparentColorAtom.optique = { ...transparentColorAtom.optique, fg: [255, 255, 255, 1], colorAlpha: 0.05, opacity: 1, contrast: 12 };
  assert.equal(isControlValueOpticallyVisible(transparentColorAtom), false);
});

test('M1 B5: buildGuardEdgeIndex honors world-resolved scene12 to eliminate LOGIN_WALL split-brain', () => {
  const n = 1;
  const role40Probs = new Float32Array(40);
  role40Probs[CYCLADE1_ROLE40_NAMES.indexOf('ACTION_BUTTON')] = 0.85;
  const causal8Probs = new Float32Array(8);
  causal8Probs[CYCLADE1_CAUSAL8_NAMES.indexOf('COMMIT_ACTION')] = 0.42;
  causal8Probs[CYCLADE1_CAUSAL8_NAMES.indexOf('NO_EFFECT')] = 0.58;
  const state12Probs = new Float32Array(12);
  state12Probs[CYCLADE1_STATE12_NAMES.indexOf('valid')] = 0.9;
  const region8Probs = new Float32Array(8);
  region8Probs[CYCLADE1_REGION8_NAMES.indexOf('MAIN_STAGE')] = 0.9;
  const delta8Probs = new Float32Array(8);
  delta8Probs[CYCLADE1_DELTA8_NAMES.indexOf('UNCHANGED')] = 0.9;
  const scene12Probs = new Float32Array(12);
  scene12Probs[CYCLADE1_SCENE12_NAMES.indexOf('LOGIN_WALL')] = 0.65;
  scene12Probs[CYCLADE1_SCENE12_NAMES.indexOf('ARTICLE_DOC')] = 0.30;

  const perc: Cyclade1Perception = {
    numNodes: n,
    numEdges: 0,
    edgeSrc: new Int32Array(0),
    edgeDst: new Int32Array(0),
    role40Probs,
    causal8Probs,
    state12Probs,
    region8Probs,
    delta8Probs,
    scene12Probs,
    edge10Probs: new Float32Array(0),
    parent2dPred: new Int32Array([0]),
    readingScore: new Float32Array([0.5]),
    anchor128: new Float32Array(128),
    iconAlign256: new Float32Array(256),
    hTemporal: new Float32Array(384),
    webTokens: new Float32Array(16 * 384),
    inferMs: 1,
    temporalMode: false,
  };

  const ungated = evaluateCausalGuard(perc, 0, buildGuardEdgeIndex(perc));
  assert.equal(ungated?.scene12, 'LOGIN_WALL');
  assert.equal(ungated?.requiresConfirmation, true);

  const gated = evaluateCausalGuard(perc, 0, buildGuardEdgeIndex(perc, 'ARTICLE_DOC'));
  assert.equal(gated?.scene12, 'ARTICLE_DOC');
  assert.equal(gated?.requiresConfirmation, false);
});

test('M1 B6: foldVerifiedLabels remaps enclosingLinks.anchor accurately without double-remapping shared refs', () => {
  const lbl = makeBaseAtom(0, {
    backendId: 100,
    tag: 'LABEL',
    forAttr: 'q',
    texte: 'Search',
    docRect: [10, 10, 80, 20],
  });
  const inp = makeBaseAtom(1, {
    backendId: 101,
    tag: 'INPUT',
    domId: 'q',
    isNativeInput: true,
    ariaLabelOnly: true,
    externalLabelBids: [100],
    texte: 'Search',
    docRect: [10, 30, 160, 32],
  });
  const cardAnchor = makeBaseAtom(2, {
    backendId: 200,
    tag: 'A',
    isNativeLink: true,
    texte: 'Product A',
    docRect: [10, 100, 200, 120],
  });
  const child1 = makeBaseAtom(3, {
    backendId: 201,
    tag: 'SPAN',
    texte: '$49',
    docRect: [15, 160, 50, 20],
  });
  const child2 = makeBaseAtom(4, {
    backendId: 202,
    tag: 'SPAN',
    texte: 'In stock',
    docRect: [15, 185, 70, 20],
  });
  simpleLabelTargets.add(inp);
  const sharedOwner = { anchor: 2, destination: 7 };
  enclosingLinks.set(cardAnchor, sharedOwner);
  enclosingLinks.set(child1, sharedOwner);
  enclosingLinks.set(child2, sharedOwner);

  const champ = {
    atomes: [lbl, inp, cardAnchor, child1, child2],
    boites: [{ idx: 0, docRect: [0, 0, 500, 500], vpRect: [0, 0, 500, 500], atomes: [0, 1, 2, 3, 4], zPlane: 0, isScrim: false }],
  } as unknown as ChampPhysique;

  foldVerifiedLabels(champ, new WeakSet<AtomeVisuel>([lbl]));
  assert.equal(champ.atomes.length, 4);
  assert.equal(cardAnchor.idx, 1);
  assert.equal(enclosingLinks.get(cardAnchor)?.anchor, 1);
  assert.equal(enclosingLinks.get(child1)?.anchor, 1);
  assert.equal(enclosingLinks.get(child2)?.anchor, 1);

  const linkNodes = champ.atomes.map((atom) => ({
    atom,
    role40: atom === cardAnchor ? 'CARD_LINK' : 'PROSE_BLOCK',
    interactive: atom === cardAnchor,
  }));
  assert.equal(cardDestination(linkNodes, child1.idx), 7);
  assert.equal(cardDestination(linkNodes, child2.idx), 7);
});

test('M1 B4+B10: anchor-resolver scrubs secrets in SAME_ENTITY auto-learning and treats PANEL as non-overlay', () => {
  const row1Secret = makeNode(0, makeBaseAtom(0, { tag: 'SPAN', texte: 'sk-live-supersecret1234567890abcd', docRect: [10, 50, 220, 24] }), {
    interactive: false,
    role40: 'PROSE_BLOCK',
  });
  const row1Id = makeNode(1, makeBaseAtom(1, { tag: 'SPAN', texte: 'INV-2026-01', docRect: [240, 50, 120, 24] }), {
    interactive: false,
    role40: 'PROSE_BLOCK',
  });
  const row1Btn = makeNode(2, makeBaseAtom(2, { tag: 'BUTTON', isNativeButton: true, texte: 'Open', docRect: [400, 50, 70, 24] }), {
    interactive: true,
    role40: 'ACTION_BUTTON',
  });
  const row2Id = makeNode(3, makeBaseAtom(3, { tag: 'SPAN', texte: 'INV-2026-02', docRect: [240, 100, 120, 24] }), {
    interactive: false,
    role40: 'PROSE_BLOCK',
  });
  const row2Btn = makeNode(4, makeBaseAtom(4, { tag: 'BUTTON', isNativeButton: true, texte: 'Open', docRect: [400, 100, 70, 24] }), {
    interactive: true,
    role40: 'ACTION_BUTTON',
  });
  const world = makeSyntheticWorld([row1Secret, row1Id, row1Btn, row2Id, row2Btn]);
  const anchor = buildSemanticAnchorFromNode(world, 2, { taintedValues: new Set(['INV-2026-01']) });
  assert.equal(anchor.relativeTo, undefined);

  const panelBtn = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: 'Apply filters', zPlane: 0, docRect: [900, 120, 120, 36] }),
    { interactive: true, role40: 'ACTION_BUTTON', region8: 'PANEL', parent2d: 1 },
  );
  const nonHeadingParent = makeNode(
    1,
    makeBaseAtom(1, { tag: 'DIV', texte: 'Unrelated wrapper paragraph', zPlane: 0, docRect: [880, 100, 200, 200] }),
    { interactive: false, role40: 'PROSE_BLOCK', region8: 'PANEL' },
  );
  const wPanel = makeSyntheticWorld([panelBtn, nonHeadingParent]);
  const res = resolveSemanticAnchor(
    { role40: 'ACTION_BUTTON', label: 'Apply filters', zoneHint: 'panel' },
    wPanel,
  );
  assert.equal(res.resolved, true);
  assert.equal(res.nodeIdx, 0);
});

test('M1 B12: icon-shape functions scale physical pixel bounds properly at DPR=2', () => {
  const w = 140;
  const h = 140;
  const rgb = new Uint8Array(w * h * 3).fill(255);
  for (let y = 50; y < 90; y++) {
    for (let x = 50; x < 90; x++) {
      const k = (y * w + x) * 3;
      rgb[k] = 20; rgb[k + 1] = 20; rgb[k + 2] = 20;
    }
  }
  const img = { width: w, height: h, rgb };
  const btn = makeBaseAtom(0, {
    tag: 'BUTTON',
    isNativeButton: true,
    texte: '',
    docRect: [0, 0, 70, 70],
  });

  assert.equal(iconForeground(img, btn, 0, 0, w, h, 1), undefined);
  assert.ok(Array.isArray(iconForeground(img, btn, 0, 0, w, h, 2)));
  assert.equal(hasCleanIconRim(img, 0, 0, w, h, 1), false);
  assert.equal(hasCleanIconRim(img, 0, 0, w, h, 2), true);
  assert.equal(hasPaintedTransparentIcon(img, 0, 0, w, h, false, 1), false);
  assert.equal(hasPaintedTransparentIcon(img, 0, 0, w, h, false, 2), true);
});
