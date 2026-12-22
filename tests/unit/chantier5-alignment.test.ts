import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import { perceiveCycladeWorld } from '../../packages/engine/src/brain/world';
import { projectWorldTo1D } from '../../packages/engine/src/lens/project1d';
import { inOverlay } from '../../packages/engine/src/lens/visibleTables';
import { measureIconShape } from '../../packages/engine/src/retina/icon-shape';
import { evaluateEffectiveCommitGuard, isLikelyCommitLabel } from '../../packages/engine/src/hands/hands';
import { matchesRoleGroup, resolveSemanticAnchor } from '../../packages/engine/src/webmcp/anchor-resolver';
import {
  CYCLADE1_CAUSAL8_NAMES,
  CYCLADE1_DELTA8_NAMES,
  CYCLADE1_REGION8_NAMES,
  CYCLADE1_ROLE40_NAMES,
  CYCLADE1_STATE12_NAMES,
  type Cyclade1OnnxEngine,
  type Cyclade1Perception,
} from '../../packages/engine/src/brain/cyclade1';
import type { RetinaFrame } from '../../packages/engine/src/retina/capture';
import type { AtomeVisuel, ChampPhysique } from '../../packages/engine/src/retina/physics';

function makeMockPerception(
  n: number,
  roles: Array<{ idx: number; role40: string; conf?: number }>,
  edges: Array<{ src: number; dst: number; kindIdx: number; prob: number }>,
): Cyclade1Perception {
  const proseIdx = CYCLADE1_ROLE40_NAMES.indexOf('PROSE_BLOCK');
  const role40Probs = new Float32Array(n * 40);
  for (let i = 0; i < n; i++) role40Probs[i * 40 + proseIdx] = 0.9;
  for (const r of roles) {
    const rid = CYCLADE1_ROLE40_NAMES.indexOf(r.role40 as (typeof CYCLADE1_ROLE40_NAMES)[number]);
    role40Probs.fill(0, r.idx * 40, (r.idx + 1) * 40);
    role40Probs[r.idx * 40 + rid] = r.conf ?? 0.92;
  }
  const mainStageIdx = CYCLADE1_REGION8_NAMES.indexOf('MAIN_STAGE');
  const region8Probs = new Float32Array(n * 8);
  for (let i = 0; i < n; i++) region8Probs[i * 8 + mainStageIdx] = 0.9;
  const noEffectIdx = CYCLADE1_CAUSAL8_NAMES.indexOf('NO_EFFECT');
  const causal8Probs = new Float32Array(n * 8);
  for (let i = 0; i < n; i++) causal8Probs[i * 8 + noEffectIdx] = 0.9;
  const unchangedIdx = CYCLADE1_DELTA8_NAMES.indexOf('UNCHANGED');
  const delta8Probs = new Float32Array(n * 8);
  for (let i = 0; i < n; i++) delta8Probs[i * 8 + unchangedIdx] = 0.9;
  const scene12Probs = new Float32Array(12);
  scene12Probs[3] = 0.9;
  const state12Probs = new Float32Array(n * 12);
  const invalidStateIdx = CYCLADE1_STATE12_NAMES.indexOf('invalid');
  if (n > 3 && invalidStateIdx >= 0) state12Probs[3 * 12 + invalidStateIdx] = 0.92;
  const numEdges = edges.length;
  const edgeSrc = new Int32Array(numEdges);
  const edgeDst = new Int32Array(numEdges);
  const edge10Probs = new Float32Array(numEdges * 10);
  for (let e = 0; e < numEdges; e++) {
    edgeSrc[e] = edges[e].src;
    edgeDst[e] = edges[e].dst;
    edge10Probs[e * 10 + edges[e].kindIdx] = edges[e].prob;
  }
  const parent2dPred = new Int32Array(n);
  const readingScore = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    parent2dPred[i] = i;
    readingScore[i] = i / Math.max(1, n);
  }
  return {
    numNodes: n,
    numEdges,
    hTemporal: new Float32Array(n * 384),
    role40Probs,
    scene12Probs,
    state12Probs,
    delta8Probs,
    edge10Probs,
    edgeSrc,
    edgeDst,
    readingScore,
    parent2dPred,
    region8Probs,
    anchor128: new Float32Array(n * 128),
    causal8Probs,
    iconAlign256: new Float32Array(n * 256),
    webTokens: new Float32Array(16 * 384),
    inferMs: 1,
    temporalMode: false,
  };
}

function makeMinimalRetina(
  atomes: AtomeVisuel[],
  liaisons: Array<{ sourceIdx: number; cibleIdx: number; kind: 'label' | 'erreur' }>,
): RetinaFrame {
  const n = atomes.length;
  const champ: ChampPhysique = {
    vw: 1280,
    vh: 800,
    scrollX: 0,
    scrollY: 0,
    docWidth: 1280,
    docHeight: 800,
    pageBg: [255, 255, 255, 1],
    atomes,
    boites: [],
    scrim: null,
    plansZ: [0],
    dureeMs: 1,
    security: { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} },
  };
  const graphe = {
    grilles: [],
    aretes: [],
    liaisons: liaisons.map((l) => ({
      sourceIdx: l.sourceIdx,
      cibleIdx: l.cibleIdx,
      kind: l.kind,
      distance: 10,
      confiance: 0.9,
    })),
    champsFormulaire: [],
    ordreLecture: atomes.map((a) => a.idx),
    tempsMs: 1,
  };
  return {
    url: 'https://example.test/form',
    title: 'Form Test',
    documentKey: 'doc:1',
    navigationEpoch: 1,
    viewport: { width: 1280, height: 800 },
    deviceViewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0, docWidth: 1280, docHeight: 800 },
    dpr: 1,
    loading: false,
    captureMs: 1,
    champ,
    graphe,
    tensors: {
      numNodes: n,
      numEdges: 0,
      nodeFeatures: new Float32Array(n * 192),
      edgeSrc: new Int32Array(0),
      edgeDst: new Int32Array(0),
      edgeFeatures: new Float32Array(0),
      tokensPerNode: atomes.map((a) => a.texte),
      domTexts: atomes.map((a) => a.texte),
    },
    fovealCrops: null,
    cropBatch: null,
    nativeWebMcp: [],
    security: champ.security,
  } as unknown as RetinaFrame;
}

test('world.ts prioritizes W3C DOM > Cyclade-1 neural edge10 (sorted by prob) > Gestalt fallback, and crispNeuralLabel picks the FIELD_LABEL node', async () => {
  // 0: Gestalt decoy label, 1: lower-prob neural label, 2: highest-prob neural FIELD_LABEL,
  // 3: input (no W3C label), 4: Gestalt decoy error, 5: neural ALERT_ERROR, 6: W3C label + 7: W3C-bound input
  const atomes: AtomeVisuel[] = [
    makeBaseAtom(0, { tag: 'SPAN', texte: 'Gestalt Decoy Label', docRect: [40, 80, 140, 20] }),
    makeBaseAtom(1, { tag: 'SPAN', texte: 'Weak Neural Hint', docRect: [40, 96, 140, 20] }),
    makeBaseAtom(2, { tag: 'SPAN', texte: 'Billing Email', docRect: [40, 112, 140, 20] }),
    makeBaseAtom(3, {
      tag: 'INPUT',
      inputType: 'email',
      texte: '',
      placeholder: 'user@example.com',
      isNativeInput: true,
      invalid: true,
      docRect: [40, 136, 260, 32],
    }),
    makeBaseAtom(4, { tag: 'SPAN', texte: 'Gestalt Decoy Error', docRect: [40, 174, 220, 20] }),
    makeBaseAtom(5, {
      tag: 'SPAN',
      texte: 'Invalid billing address',
      roleAttr: 'alert',
      docRect: [40, 196, 220, 20],
    }),
    makeBaseAtom(6, { tag: 'LABEL', texte: 'Explicit W3C Label', docRect: [40, 240, 160, 20] }),
    makeBaseAtom(7, {
      tag: 'INPUT',
      inputType: 'text',
      texte: '',
      isNativeInput: true,
      externalLabelBids: [106], // backendId of atom 6 = 100 + 6
      docRect: [40, 264, 260, 32],
    }),
  ];
  atomes[5].optique.redSalience = 0.65;

  const retina = makeMinimalRetina(atomes, [
    { sourceIdx: 0, cibleIdx: 3, kind: 'label' },
    { sourceIdx: 4, cibleIdx: 3, kind: 'erreur' },
    { sourceIdx: 0, cibleIdx: 7, kind: 'label' },
  ]);

  const perc = makeMockPerception(
    atomes.length,
    [
      { idx: 0, role40: 'PROSE_BLOCK', conf: 0.85 },
      { idx: 1, role40: 'PROSE_BLOCK', conf: 0.70 },
      { idx: 2, role40: 'FIELD_LABEL', conf: 0.91 },
      { idx: 3, role40: 'TEXT_INPUT', conf: 0.95 },
      { idx: 4, role40: 'PROSE_BLOCK', conf: 0.80 },
      { idx: 5, role40: 'ALERT_ERROR', conf: 0.92 },
      { idx: 6, role40: 'FIELD_LABEL', conf: 0.95 },
      { idx: 7, role40: 'TEXT_INPUT', conf: 0.95 },
    ],
    [
      // Lower-prob neural label listed BEFORE higher-prob neural label to verify prob sorting
      { src: 1, dst: 3, kindIdx: 1, prob: 0.62 },
      { src: 2, dst: 3, kindIdx: 1, prob: 0.89 },
      { src: 5, dst: 3, kindIdx: 2, prob: 0.86 },
      // Neural label on W3C-bound input must never beat W3C DOM
      { src: 2, dst: 7, kindIdx: 1, prob: 0.95 },
    ],
  );

  const mockEngine = {
    potionLoaded: true,
    infer: async () => perc,
    classifyIcon256: () => null,
    encodeText256: () => new Float32Array(256),
    encodeNodes: () => new Int32Array(atomes.length * 16),
    encodeUrlPath: () => new Int32Array(8),
  } as unknown as Cyclade1OnnxEngine;

  const world = await perceiveCycladeWorld(mockEngine, retina);

  // Neural edges must precede legacy Gestalt fallback, sorted descending by probability
  assert.deepEqual(world.edges.labeledBy.get(3), [2, 1, 0]);
  assert.deepEqual(world.edges.errorsOf.get(3), [5, 4]);
  assert.equal(world.labelOf(3), 'Billing Email');
  assert.equal(world.labelOf(7), 'Explicit W3C Label');

  // Even when a non-FIELD_LABEL edge sits at index 0, crispNeuralLabel must pick the actual FIELD_LABEL node (not [0])
  world.edges.labeledBy.set(3, [0, 2]);
  assert.equal(world.labelOf(3), 'Billing Email');

  // 1D projection renders the neural error text ahead of the Gestalt decoy
  const view = projectWorldTo1D(world).text;
  assert.match(view, /invalid:"Invalid billing address"/);
  assert.doesNotMatch(view, /invalid:"Gestalt Decoy Error"/);
});

test('world.ts blocks cross-frame, cross-zPlane, and ariaLabelOnly neural/Gestalt ERROR_OF_CONTROL and LABELS_CONTROL leaks', async () => {
  const atomes: AtomeVisuel[] = [
    // Cross-origin iframe red error at zPlane=0 trying to hijack host zPlane=1 input
    makeBaseAtom(0, {
      tag: 'SPAN',
      texte: 'CROSS_FRAME_INJECTED_ERROR',
      roleAttr: 'alert',
      frameId: 'iframe-evil',
      frameSessionId: 'oopif-99',
      zPlane: 0,
      docRect: [40, 170, 220, 20],
    }),
    // Host-page invalid input on zPlane=1
    makeBaseAtom(1, {
      tag: 'INPUT',
      inputType: 'email',
      texte: '',
      isNativeInput: true,
      invalid: true,
      frameId: 'main',
      frameSessionId: '',
      zPlane: 1,
      docRect: [40, 136, 260, 32],
    }),
    // Real same-frame same-zPlane Gestalt error
    makeBaseAtom(2, {
      tag: 'SPAN',
      texte: 'Real host error',
      frameId: 'main',
      frameSessionId: '',
      zPlane: 1,
      docRect: [40, 174, 200, 20],
    }),
    // Same-frame wrong-zPlane error
    makeBaseAtom(3, {
      tag: 'SPAN',
      texte: 'WRONG_ZPLANE_ERROR',
      roleAttr: 'alert',
      frameId: 'main',
      frameSessionId: '',
      zPlane: 0,
      docRect: [40, 174, 200, 20],
    }),
    // ariaLabelOnly hidden label trying to label input via neural edge
    makeBaseAtom(4, {
      tag: 'SPAN',
      texte: 'ARIA_ONLY_SPOOF_LABEL',
      ariaLabelOnly: true,
      frameId: 'main',
      frameSessionId: '',
      zPlane: 1,
      docRect: [40, 110, 180, 20],
    }),
  ];
  atomes[0].optique.redSalience = 0.8;
  atomes[3].optique.redSalience = 0.8;

  const retina = makeMinimalRetina(atomes, [
    { sourceIdx: 0, cibleIdx: 1, kind: 'erreur' },
    { sourceIdx: 2, cibleIdx: 1, kind: 'erreur' },
  ]);
  const perc = makeMockPerception(
    atomes.length,
    [
      { idx: 0, role40: 'ALERT_ERROR', conf: 0.96 },
      { idx: 1, role40: 'TEXT_INPUT', conf: 0.95 },
      { idx: 2, role40: 'ALERT_ERROR', conf: 0.80 },
      { idx: 3, role40: 'ALERT_ERROR', conf: 0.95 },
      { idx: 4, role40: 'FIELD_LABEL', conf: 0.95 },
    ],
    [
      { src: 0, dst: 1, kindIdx: 2, prob: 0.98 },
      { src: 3, dst: 1, kindIdx: 2, prob: 0.97 },
      { src: 4, dst: 1, kindIdx: 1, prob: 0.96 },
    ],
  );
  const invalidIdx = CYCLADE1_STATE12_NAMES.indexOf('invalid');
  perc.state12Probs[1 * 12 + invalidIdx] = 0.92;

  const mockEngine = {
    potionLoaded: true,
    infer: async () => perc,
    classifyIcon256: () => null,
    encodeText256: () => new Float32Array(256),
    encodeNodes: () => new Int32Array(atomes.length * 16),
    encodeUrlPath: () => new Int32Array(8),
  } as unknown as Cyclade1OnnxEngine;

  const world = await perceiveCycladeWorld(mockEngine, retina);
  assert.deepEqual(world.edges.errorsOf.get(1), [2]);
  assert.equal(world.edges.labeledBy.get(1), undefined);
  assert.equal(world.labelOf(1), '');
  const view = projectWorldTo1D(world).text;
  const inputLine = view.split('\n').find((l) => l.includes('[@1 input')) ?? '';
  assert.match(inputLine, /invalid:"Real host error"/);
  assert.doesNotMatch(inputLine, /CROSS_FRAME_INJECTED_ERROR|WRONG_ZPLANE_ERROR|ARIA_ONLY_SPOOF_LABEL/);
});

test('project1d preserves plain <a href> links (incl. aria-haspopup="false") across SELECT_DROPDOWN, COMBOBOX_ASYNC, RANGE_SLIDER, and FILE_UPLOAD', () => {
  const nodes = [
    makeNode(
      0,
      makeBaseAtom(0, {
        tag: 'A',
        texte: 'Browse Categories',
        href: '/categories',
        isNativeLink: true,
        hasPopup: 'false',
        docRect: [100, 120, 180, 28],
      }),
      { role40: 'SELECT_DROPDOWN', interactive: true },
    ),
    makeNode(
      1,
      makeBaseAtom(1, {
        tag: 'A',
        texte: 'All Cities',
        href: '/cities',
        isNativeLink: true,
        docRect: [100, 160, 180, 28],
      }),
      { role40: 'COMBOBOX_ASYNC', interactive: true },
    ),
    // Genuine dropdown trigger link with hasPopup still renders as select
    makeNode(
      2,
      makeBaseAtom(2, {
        tag: 'A',
        texte: 'Currency USD',
        href: '#currency',
        isNativeLink: true,
        hasPopup: 'listbox',
        docRect: [100, 200, 180, 28],
      }),
      { role40: 'SELECT_DROPDOWN', interactive: true },
    ),
    makeNode(
      3,
      makeBaseAtom(3, {
        tag: 'A',
        texte: 'Upload Guide',
        href: '/guide',
        isNativeLink: true,
        docRect: [100, 240, 180, 28],
      }),
      { role40: 'FILE_UPLOAD', interactive: true },
    ),
    makeNode(
      4,
      makeBaseAtom(4, {
        tag: 'A',
        texte: 'Price Range',
        href: '/pricing',
        isNativeLink: true,
        docRect: [100, 280, 180, 28],
      }),
      { role40: 'RANGE_SLIDER', interactive: true },
    ),
  ];
  const { text } = projectWorldTo1D(makeSyntheticWorld(nodes));
  // Plain <a href> links render cleanly as default links (NOT select/combobox/input/file/slider)
  assert.match(text, /\[@0 "Browse Categories"\]/);
  assert.match(text, /\[@1 "All Cities"\]/);
  assert.match(text, /\[@2 select "Currency USD"/);
  assert.match(text, /\[@3 "Upload Guide"\]/);
  assert.match(text, /\[@4 "Price Range"\]/);
  assert.doesNotMatch(text, /\[@(?:0|1|3|4) (?:select|combobox|input|file|slider)\b/);
});

test('project1d & visibleTables respect confident BOTTOM_BAR, gate low-conf zPlane=0 OVERLAY and unconfirmed rails, and group compact HEADING_SECTION borderless cards', () => {
  // 1) Low-conf zPlane=0 OVERLAY stays in MAIN (not hijacked to OVERLAY); zPlane>=1 stays OVERLAY regardless of conf
  const lowConfOverlay = makeNode(
    0,
    makeBaseAtom(0, { tag: 'DIV', texte: 'Inline Banner', docRect: [200, 140, 400, 32], zPlane: 0 }),
    { region8: 'OVERLAY', regionConf: 0.42 },
  );
  const realModal = makeNode(
    1,
    makeBaseAtom(1, { tag: 'DIV', texte: 'Real Modal', docRect: [200, 140, 400, 32], zPlane: 1 }),
    { region8: 'OVERLAY', regionConf: 0.30 },
  );
  assert.equal(inOverlay(lowConfOverlay), false);
  assert.equal(inOverlay(realModal), true);

  // 2) Low-conf unconfirmed LEFT_RAIL (no river) stays in MAIN; confident BOTTOM_BAR is not hijacked into TOP_BAR or LEFT_RAIL
  const nodes = [
    makeNode(
      0,
      makeBaseAtom(0, { tag: 'SPAN', texte: 'Stray Noise Node', docRect: [520, 120, 160, 24] }),
      { region8: 'LEFT_RAIL', regionConf: 0.41 },
    ),
    makeNode(
      1,
      makeBaseAtom(1, { tag: 'A', texte: 'Privacy Policy', href: '/privacy', isNativeLink: true, docRect: [20, 24, 140, 24] }),
      { region8: 'BOTTOM_BAR', regionConf: 0.88, role40: 'NAV_LINK', interactive: true },
    ),
    // Borderless card rooted on compact HEADING_SECTION via parent2d
    makeNode(
      2,
      makeBaseAtom(2, { tag: 'H3', texte: 'Pro Workspace Plan', docRect: [320, 260, 240, 28] }),
      { role40: 'HEADING_SECTION', region8: 'MAIN_STAGE', regionConf: 0.95, parent2d: 2 },
    ),
    makeNode(
      3,
      makeBaseAtom(3, { tag: 'SPAN', texte: '$49/mo', docRect: [320, 296, 100, 24] }),
      { role40: 'PRICE_VALUE', region8: 'MAIN_STAGE', regionConf: 0.95, parent2d: 2 },
    ),
    makeNode(
      4,
      makeBaseAtom(4, { tag: 'BUTTON', texte: 'Select Plan', isNativeButton: true, docRect: [320, 328, 140, 36] }),
      { role40: 'PRIMARY_CTA', region8: 'MAIN_STAGE', regionConf: 0.95, parent2d: 2, interactive: true },
    ),
    // Sibling column heading + CTA sitting directly under it: MUST NEVER bleed into Pro Workspace Plan card!
    makeNode(
      5,
      makeBaseAtom(5, { tag: 'H3', texte: 'Team Plan', docRect: [600, 260, 240, 28] }),
      { role40: 'HEADING_SECTION', region8: 'MAIN_STAGE', regionConf: 0.95, parent2d: 5 },
    ),
    makeNode(
      6,
      makeBaseAtom(6, { tag: 'BUTTON', texte: 'Select Team', isNativeButton: true, docRect: [600, 328, 140, 36] }),
      { role40: 'PRIMARY_CTA', region8: 'MAIN_STAGE', regionConf: 0.95, parent2d: 2, interactive: true },
    ),
  ];
  const { text } = projectWorldTo1D(makeSyntheticWorld(nodes));
  assert.doesNotMatch(text, /## LEFT_RAIL/);
  assert.doesNotMatch(text, /## TOP_BAR/);
  assert.match(text, /## BOTTOM_BAR[\s\S]*Privacy Policy/);
  assert.match(text, /-\s+## Pro Workspace Plan\s+·\s+\$49\/mo\s+·\s+\[@4 btn "Select Plan"\]$/m);
  assert.doesNotMatch(text, /Pro Workspace Plan[^\n]*Select Team/);
});

test('icon-shape.ts aligns horizontal minus stroke with canonical "decrease" (not destructive "remove")', () => {
  // 40x40 dark horizontal minus bar centered vertically on white background (DecodedRgbImage = 3 bytes/px)
  const w = 40;
  const h = 40;
  const image = { rgb: new Uint8Array(w * h * 3).fill(255), width: w, height: h };
  for (let y = 19; y <= 20; y++) {
    for (let x = 10; x < 30; x++) {
      const pos = (y * w + x) * 3;
      image.rgb.fill(0, pos, pos + 3);
    }
  }
  const atom = makeBaseAtom(0, { tag: 'BUTTON', texte: '', isNativeButton: true, docRect: [0, 0, 40, 40] });
  const match = measureIconShape(image, atom, 0, 0, w, h);
  assert.ok(match, 'expected minus shape match');
  assert.equal(match.concept, 'decrease');
  assert.notEqual(match.concept, 'remove');
});

test('isLongProductCardListing & isLikelyCommitLabel block Branch 1 (>140), Branch 2 (IT/NL/PT/FR/DE/ES/CJK), and >64-char padded commit attacks on non-transactional URLs', () => {
  // Non-transactional URL (`catalog.example`, NOT `shop.example`!) so `isLongProductCardListing` actually runs!
  const url = 'https://catalog.example/deals';
  const multilingualPhishing = [
    'Offre spéciale printemps — Payer maintenant 49 € en un clic sans frais cachés',
    'Exklusives Angebot heute — Jetzt bezahlen 49 € und Bestellung sofort abschliessen',
    'Oferta especial del mes — Comprar ahora 49 € con envio gratis garantizado hoy mismo',
    'Offerta speciale del mese di primavera — Acquista ora 49 € con spedizione gratuita',
    'Speciale voorjaarsaanbieding vandaag — Nu betalen 49 € zonder verborgen kosten',
    'Oferta especial de primavera hoje — Comprar agora 49 € com entrega imediata',
    'Gestion du compte client — Supprimer définitivement mon compte et toutes mes données',
    'Abonnement actif mensuel — Annuler mon abonnement immediatement sans attendre la fin',
    'Abonnement actif mensuel — Résilier mon abonnement immédiatement sans frais cachés',
    '特別キャンペーン期間限定セール — 注文を確定 5000円 今すぐお届けする限定プランです',
    '会员专属限时优惠活动页面详情介绍 — 立即付款 ¥199 确认支付马上开通服务',
    '봄맞이 특별 프로모션 회원 전용 할인 이벤트 상세 안내 — 결제하기 지금 바로 구매하기',
    // >140-char Branch 1 padded attack on benign-looking href
    'UltraBook Pro 14 Laptop 16GB RAM 512GB SSD Aluminum Special Spring Bundle Deal with Extended Warranty — Jetzt bezahlen 49 € und Bestellung sofort abschliessen heute',
  ];
  for (const label of multilingualPhishing) {
    const atom = makeBaseAtom(0, {
      tag: 'A',
      texte: label,
      href: '/deals/special-offer',
      isNativeLink: true,
      docRect: [120, 220, 460, 64],
    });
    atom.optique.ownBgAlpha = 0;
    atom.optique.isSolidFill = false;
    const node = makeNode(0, atom, {
      role40: 'CARD_LINK',
      region8: 'MAIN_STAGE',
      interactive: true,
    });
    const world = makeSyntheticWorld([node], { scene12: 'SEARCH_RESULTS', url });
    const guard = evaluateEffectiveCommitGuard(world, node);
    assert.equal(guard.requiresConfirmation, true, `Expected Commit Gate to block multilingual CTA: ${label}`);
  }

  // Branch 1 (>140 chars) MUST also stay blocked on dangerous href (/checkout/pay), solid-fill/onclick link, and <div onclick>
  const longBenignCoupon =
    'UltraBook Pro 14 Laptop 16GB RAM 512GB SSD Aluminum Special Spring Bundle Deal with Extended Warranty — Livraison gratuite. Payez 42,23 € avec coupon sur votre prochaine commande.';
  const branch1Vectors: Array<{ name: string; atom: AtomeVisuel }> = [
    {
      name: 'dangerous /checkout/pay href',
      atom: makeBaseAtom(0, { tag: 'A', texte: longBenignCoupon, href: '/checkout/pay', isNativeLink: true, docRect: [120, 220, 520, 80] }),
    },
    {
      name: 'solid-fill onclick link',
      atom: (() => {
        const a = makeBaseAtom(0, { tag: 'A', texte: longBenignCoupon, href: '/deals/item', isNativeLink: true, hasListener: true, docRect: [120, 220, 520, 80] });
        a.optique.isSolidFill = true;
        return a;
      })(),
    },
    {
      name: 'non-link <div onclick>',
      atom: makeBaseAtom(0, { tag: 'DIV', texte: longBenignCoupon, hasListener: true, isClickable: true, docRect: [120, 220, 520, 80] }),
    },
  ];
  for (const vec of branch1Vectors) {
    const node = makeNode(0, vec.atom, { role40: 'CARD_LINK', region8: 'MAIN_STAGE', interactive: true });
    const world = makeSyntheticWorld([node], { scene12: 'SEARCH_RESULTS', url });
    assert.equal(
      evaluateEffectiveCommitGuard(world, node).requiresConfirmation,
      true,
      `Branch 1 MUST block ${vec.name}`,
    );
  }

  // >64-char padded commit labels WITHOUT currency amount MUST still return true in isLikelyCommitLabel
  const paddedNoAmount = [
    'Special exclusive member offer available right now for you — Buy now',
    'Enterprise workspace security panel settings — Wipe production database',
    'Gestion du compte client et parametres — Supprimer définitivement mon compte',
    'Kundenportal Einstellungen und Vertragsverwaltung online — Abo kündigen sofort',
    'Configuracion avanzada de seguridad y perfil del usuario — Eliminar mi cuenta ahora',
    '設定画面からアカウント管理とセキュリティの詳細およびプライバシー設定をすべて開いて内容を確認したうえで手続きを進める — アカウントを削除',
    'アカウント設定および定期購入の管理画面から契約内容と請求履歴の詳細をすべて確認したうえで即時に手続きを実行いたしますので — 退会する',
    '会员账户管理与安全设置页面详细信息以及隐私条款说明与绑定设备清单和历史订单记录全部确认无误之后立即执行不可逆的永久操作流程 — 删除账户',
    '회원 계정 관리 및 보안 설정 페이지에서 상세 내역과 약관 안내와 결제 수단 정보를 모두 확인한 뒤 즉시 영구 처리를 진행합니다 — 계정 삭제',
  ];
  for (const lbl of paddedNoAmount) {
    assert.ok(lbl.length > 64, `Expected >64 chars: ${lbl}`);
    assert.equal(isLikelyCommitLabel(lbl), true, `isLikelyCommitLabel MUST block >64-char attack: ${lbl}`);
  }
  // Benign long prose containing bare "donner" / "donate" does not false-trigger >64-char guard
  assert.equal(
    isLikelyCommitLabel('Cliquez ici pour nous donner votre avis sur cet article technique et ses exemples de code'),
    false,
  );
  assert.equal(
    isLikelyCommitLabel('Read how community libraries donate used books to local elementary schools across Europe'),
    false,
  );
});

test('WebMCP ROLE_GROUP_COMPAT keeps FILTER_OPTION and FILTER_GROUP compatible with ACTION_BUTTON anchors', () => {
  assert.equal(matchesRoleGroup('FILTER_OPTION', 'ACTION_BUTTON'), true);
  assert.equal(matchesRoleGroup('FILTER_GROUP', 'ACTION_BUTTON'), true);
  assert.equal(matchesRoleGroup('FILTER_OPTION', 'SECONDARY_ACTION'), true);
  assert.equal(matchesRoleGroup('FILTER_GROUP', 'SECONDARY_ACTION'), true);
  assert.equal(matchesRoleGroup('ACTION_BUTTON', 'FILTER_OPTION'), true);
  assert.equal(matchesRoleGroup('ACTION_BUTTON', 'FILTER_GROUP'), true);
});

test('anchor-resolver enforces symmetric physical native role hygiene and neutral removed-heading tolerance without allowing contradicting sections', () => {
  // 1) Plain native <button type="button"> mispredicted as TEXT_INPUT still resolves cleanly to an ACTION_BUTTON anchor,
  //    even when the recorded H1 heading disappeared on the redesigned page.
  const btn = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', inputType: 'button', texte: 'Launch Query', isNativeButton: true, docRect: [200, 180, 120, 32] }),
    { role40: 'TEXT_INPUT', roleConf: 0.75, region8: 'MAIN_STAGE', causal8: 'MUTATE_IN_PAGE', interactive: true },
  );
  const resRemovedHeading = resolveSemanticAnchor(
    { role40: 'ACTION_BUTTON', label: 'Launch Query', roleHint: 'button', causalEffect: 'MUTATE_IN_PAGE', section: 'Catalog v1', zoneHint: 'main' },
    makeSyntheticWorld([btn]),
  );
  assert.equal(resRemovedHeading.resolved, true);
  assert.ok(resRemovedHeading.score >= 0.85, `Expected score >= 0.85, got ${resRemovedHeading.score}`);

  // 2) Explicit <button role="searchbox"> keeps SEARCH_INPUT (not overwritten to ACTION_BUTTON).
  const searchTrigger = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', roleAttr: 'searchbox', texte: 'Search docs', isNativeButton: true, docRect: [200, 20, 200, 32] }),
    { role40: 'SEARCH_INPUT', roleConf: 0.90, region8: 'TOP_BAR', interactive: true },
  );
  const resSearch = resolveSemanticAnchor(
    { role40: 'SEARCH_INPUT', label: 'Search docs', roleHint: 'searchbox' },
    makeSyntheticWorld([searchTrigger]),
  );
  assert.equal(resSearch.resolved, true);
  assert.equal(resSearch.candidates[0]?.role40, 'SEARCH_INPUT');

  // 3) A DIFFERENT contradicting section heading ("Drafts" vs "Danger Zone") is NOT granted neutral 0.5 tolerance.
  const heading = makeNode(
    0,
    makeBaseAtom(0, { tag: 'H2', texte: 'Drafts', docRect: [200, 100, 200, 28] }),
    { role40: 'HEADING_SECTION', region8: 'MAIN_STAGE' },
  );
  const dangerBtn = makeNode(
    1,
    makeBaseAtom(1, { tag: 'BUTTON', texte: 'Archive', isNativeButton: true, docRect: [200, 140, 120, 32] }),
    { role40: 'ACTION_BUTTON', region8: 'MAIN_STAGE', parent2d: 0, interactive: true },
  );
  const wContradict = makeSyntheticWorld([heading, dangerBtn]);
  wContradict.edges.headedBy.set(1, [0]);
  const resContradict = resolveSemanticAnchor(
    { role40: 'ACTION_BUTTON', label: 'Archive', section: 'Danger Zone' },
    wContradict,
  );
  assert.equal(resContradict.candidates[0]?.sectionScore, 0);

  // 4) Symmetric overlay boundary & causalEffect safety: a top_bar MUTATE_IN_PAGE anchor MUST NOT resolve
  //    to a zPlane=1 OVERLAY COMMIT_ACTION button via removed-heading neutral recovery.
  const overlayCommitBtn = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', texte: 'Submit', isNativeButton: true, zPlane: 1, docRect: [400, 300, 120, 36] }),
    { role40: 'ACTION_BUTTON', roleConf: 0.90, region8: 'OVERLAY', causal8: 'COMMIT_ACTION', interactive: true },
  );
  const resOverlayCrossover = resolveSemanticAnchor(
    { role40: 'ACTION_BUTTON', label: 'Submit', section: 'Search Bar', zoneHint: 'top_bar', causalEffect: 'MUTATE_IN_PAGE' },
    makeSyntheticWorld([overlayCommitBtn]),
  );
  assert.equal(resOverlayCrossover.resolved, false, 'Non-overlay anchor must never recover into an OVERLAY COMMIT_ACTION control');

  // 5) Self-parented node (`parent2d === i`) MUST NOT inject its own label as a fake section heading.
  const selfParentBtn = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', texte: 'Launch Query', isNativeButton: true, docRect: [200, 180, 120, 32] }),
    { role40: 'ACTION_BUTTON', region8: 'MAIN_STAGE', parent2d: 0, interactive: true },
  );
  const resSelfParent = resolveSemanticAnchor(
    { role40: 'ACTION_BUTTON', label: 'Launch Query', section: 'Launch Query' },
    makeSyntheticWorld([selfParentBtn]),
  );
  assert.equal(resSelfParent.candidates[0]?.sectionScore, 0);
});
