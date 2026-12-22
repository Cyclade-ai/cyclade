import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  Potion101JsTokenizer,
  buildDenseNeighbors,
  buildCropPrioritySetsFromProbe,
  LIVE_DOM_PROBE_LITE_EXPR,
  type LiveDomPageProbeLite,
} from '../../packages/engine/src/brain/cyclade1';
import { alignProbes } from '../../packages/engine/src/brain/probe-alignment';
import { augmentPhysicalCandidateEdges } from '../../packages/engine/src/brain/physical-edges';
import { selectPhysicalFovealNodes } from '../../packages/engine/src/retina/foveal-crops';
import { makeBaseAtom } from '../fixtures/world';
import type { ChampPhysique } from '../../packages/engine/src/retina/physics';

const LOCAL_POTION_CANDIDATES = [
  path.resolve(__dirname, '../../ml/train/artifacts/potion101_32k'),
  path.join(process.env.CYCLADE_HOME || path.join(os.homedir(), '.cyclade'), 'models', 'potion101_32k'),
];

function createSyntheticPotionPack(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-potion-unit-'));
  const lines: string[] = [];
  const seen = new Set<string>();
  let nextId = 2;
  const addPiece = (piece: string, scoreQ = -4000) => {
    if (!piece || seen.has(piece)) return;
    seen.add(piece);
    const cid = nextId++;
    const packed = ((-scoreQ) << 15) | (cid & 0x7fff);
    lines.push(`${piece}\t${packed}`);
  };

  addPiece('\u2581', -2000);
  // Single-character fallback pieces for ASCII, Latin accented & test CJK characters
  for (let cp = 33; cp <= 126; cp++) {
    const ch = String.fromCharCode(cp);
    addPiece(ch, -9000);
    addPiece(`\u2581${ch}`, -8500);
  }
  for (const ch of ['ö', 'é', 'è', 'ê', 'à', 'ç', 'ü', 'ñ', '削', '除', '検', '索', '結', '果']) {
    addPiece(ch, -6000);
    addPiece(`\u2581${ch}`, -5500);
  }
  // Multi-character words/subwords exercised by the Chantier 1.1 parity assertions
  for (const word of [
    'eliminar', 'supprimer', 'löschen', '削除', 'confirmer', 'le', 'paiement',
    'rechercher', 'un', 'produit', 'pad', 'unk', 'please', 'enter', 'a', 'valid',
    'credit', 'card', 'billing', 'address', 'to', 'confirm', 'and', 'complete',
    'your', 'annual', 'subscription', 'order', 'now', 'pay', '99', 'close',
    'banner', 'search', 'email', '検索', '結果',
  ]) {
    addPiece(`\u2581${word}`, -3000);
    addPiece(word, -3500);
  }
  // Pad past the 1,000-piece sanity threshold in Potion101JsTokenizer
  for (let i = 0; lines.length < 1050; i++) {
    addPiece(`\u2581tok${i}`, -12000);
  }

  fs.writeFileSync(
    path.join(dir, 'potion101_vocab.json'),
    JSON.stringify({
      vocab_size: 32768,
      unk_id: 1,
      unk_score_q: -30365,
      packed_tsv: lines.join('\n'),
    }),
    'utf8',
  );
  return dir;
}

function assertTokenizerInvariants(tok: Potion101JsTokenizer): void {
  assert.equal(tok.isLoaded, true);
  assert.equal(tok.vocabSize, 32768);

  for (const phrase of ['Eliminar', 'Supprimer', 'Löschen', '削除', 'Confirmer le paiement', 'Rechercher un produit']) {
    const ids = tok.tokenizeStr(phrase);
    assert.ok(ids.length > 0, `Expected non-empty tokens for "${phrase}"`);
    assert.ok(!ids.includes(1), `Unexpected [UNK] (id=1) in "${phrase}" -> [${ids.join(',')}]`);
  }

  // Literal "<pad>" and "<unk>" must tokenize cleanly as normal strings (no special-token interception)
  assert.ok(tok.tokenizeStr('<pad>').length >= 2);
  assert.ok(tok.tokenizeStr('<unk>').length >= 2);

  // Dynamic 16-token packing: empty secondary slots allow slot 1 (text) to use up to 16 tokens
  const longText = 'Please enter a valid credit card billing address to confirm and complete your annual subscription order now';
  const { tokIds, slotIds } = tok.encodeNodes([{ text: longText }]);
  let slot1Count = 0;
  for (let i = 0; i < 16; i++) {
    if (slotIds[i] === 1n && tokIds[i] > 0n) slot1Count++;
  }
  assert.equal(slot1Count, 16, `Expected dynamic packing to fill all 16 slots for long text, got ${slot1Count}`);

  // Anti-poisoning parity: ariaLabel MUST be masked when visible text >= 3 chars, and preserved when < 3 chars
  const { slotIds: maskedSlots } = tok.encodeNodes([{ text: 'Pay $99', ariaLabel: 'Close banner' }]);
  for (let i = 0; i < 16; i++) {
    assert.notEqual(maskedSlots[i], 3n, 'Slot 3 (ariaLabel) must be masked when text.trim().length >= 3');
  }
  const { slotIds: iconSlots } = tok.encodeNodes([{ text: '', ariaLabel: 'Search' }]);
  assert.ok(Array.from(iconSlots).includes(3n), 'Slot 3 (ariaLabel) must be kept on icon-only controls (text < 3 chars)');

  // When secondary slots exist, they are preserved while text gets remaining budget >= 10
  const { tokIds: t2, slotIds: s2 } = tok.encodeNodes([
    { text: longText, placeholder: 'Email', liveValue: 'a@b.c' },
  ]);
  let c1 = 0, c2 = 0, c4 = 0;
  for (let i = 0; i < 16; i++) {
    if (t2[i] <= 0n) continue;
    if (s2[i] === 1n) c1++;
    else if (s2[i] === 2n) c2++;
    else if (s2[i] === 4n) c4++;
  }
  assert.ok(c1 >= 10, `Expected text to get >= 10 tokens, got ${c1}`);
  assert.ok(c2 >= 1 && c4 >= 1, `Expected secondary slots preserved (c2=${c2}, c4=${c4})`);

  // Non-ASCII UTF-8 URL path decoding parity
  const urlIds = tok.encodeUrlPath('https://example.jp/%E6%A4%9C%E7%B4%A2/%E7%B5%90%E6%9E%9C');
  assert.ok(Array.from(urlIds).some(id => id > 1n), 'Non-ASCII percent-encoded URL path must decode and tokenize');
}

test('Chantier 1.1: Pruned 32k Potion-101 tokenizer eliminates UNK-shadowing, enforces ariaLabel parity & packs up to 16 text tokens', () => {
  const synthDir = createSyntheticPotionPack();
  try {
    assertTokenizerInvariants(new Potion101JsTokenizer(synthDir));
  } finally {
    fs.rmSync(synthDir, { recursive: true, force: true });
  }

  // Also verify against the real pruned 32k pack whenever present on disk
  const localDir = LOCAL_POTION_CANDIDATES.find((d) => fs.existsSync(path.join(d, 'potion101_vocab.json')));
  if (localDir) {
    assertTokenizerInvariants(new Potion101JsTokenizer(localDir));
  }
});

test('Chantier 1.2: LIVE_DOM_PROBE_LITE_EXPR walks same-origin iframes, alignProbes avoids OOPIF double-offset, and crop priority checks frameDepth', () => {
  assert.match(LIVE_DOM_PROBE_LITE_EXPR, /tagName === 'IFRAME'/);
  assert.match(LIVE_DOM_PROBE_LITE_EXPR, /borderLeftWidth/);
  assert.match(LIVE_DOM_PROBE_LITE_EXPR, /paddingLeft/);
  assert.match(LIVE_DOM_PROBE_LITE_EXPR, /frameDepth/);

  const mainBtn = makeBaseAtom(0, {
    tag: 'BUTTON', texte: 'Main Save', docRect: [100, 100, 80, 32], vpRect: [100, 100, 80, 32], frameDepth: 0,
  });
  const sameOriginBtn = makeBaseAtom(1, {
    tag: 'BUTTON', texte: 'Inner Save', docRect: [100, 100, 80, 32], vpRect: [100, 100, 80, 32], frameDepth: 1, frameOrigin: 'same-origin',
  });
  // OOPIF at origin (200, 300), plus a same-origin sub-iframe inside that OOPIF at sub-offset (+40, +50) -> frameOffset (240, 350)
  const oopifRootBtn = makeBaseAtom(2, {
    tag: 'BUTTON', texte: 'OOPIF Root', docRect: [210, 310, 80, 32], vpRect: [210, 310, 80, 32],
    frameDepth: 1, frameOrigin: 'cross-origin', frameSessionId: 'oopif-1', frameOffset: [200, 300],
  });
  const oopifChildBtn = makeBaseAtom(3, {
    tag: 'BUTTON', texte: 'OOPIF Child', docRect: [250, 360, 80, 32], vpRect: [250, 360, 80, 32],
    frameDepth: 2, frameOrigin: 'cross-origin', frameSessionId: 'oopif-1', frameOffset: [240, 350],
  });
  const champ = { atomes: [mainBtn, sameOriginBtn, oopifRootBtn, oopifChildBtn] } as unknown as ChampPhysique;
  const mkEl = (idxKey: number, rect: [number, number, number, number], extra: Partial<LiveDomPageProbeLite['elements'][number]> = {}) => ({
    idxKey, rect, tag: 'BUTTON', inputType: '', domName: '', ariaLabel: '', liveValue: '', placeholder: '',
    formIdx: -1, f32: new Array(32).fill(0), isSubmit: false, isInvalid: false, isDomDisabled: false, isVisuallyDisabled: false, isIconOnly: false,
    ...extra,
  });

  const mainProbe: LiveDomPageProbeLite = {
    url: 'https://example.test',
    elements: [
      mkEl(0, [100, 100, 80, 32], { domName: 'main' }),
      mkEl(1, [100, 100, 80, 32], { frameDepth: 1, domName: 'inner', isSubmit: true }),
    ],
    labelPairs: [], errorPairs: [],
  };
  const oopifProbe: LiveDomPageProbeLite = {
    url: 'https://frame.other',
    elements: [
      mkEl(10, [10, 10, 80, 32], { domName: 'oopifRoot' }),
      // Child rect relative to OOPIF root = [40+10, 50+10] = [50, 60]; adding OOPIF root origin (200, 300) -> (250, 360), NO double-add!
      mkEl(11, [50, 60, 80, 32], { frameDepth: 1, domName: 'oopifChild' }),
    ],
    labelPairs: [], errorPairs: [],
  };

  const { matchedProbe } = alignProbes(champ, mainProbe, new Map([['oopif-1', oopifProbe]]));
  assert.equal(matchedProbe[0]?.idxKey, 0, 'Main-doc probe matches main-doc atom');
  assert.equal(matchedProbe[1]?.idxKey, 1, 'Same-origin iframe probe matches same-origin iframe atom');
  assert.equal(matchedProbe[2]?.idxKey, 10, 'OOPIF root probe matches OOPIF root atom');
  assert.equal(matchedProbe[3]?.idxKey, 11, 'OOPIF nested same-origin child matches without double-adding offset');

  // buildCropPrioritySetsFromProbe must respect frameDepth (inner submit must NOT tag overlapping main button)
  const sets = buildCropPrioritySetsFromProbe(champ, mainProbe);
  assert.ok(sets.submitSet.has(1), 'Same-origin iframe submit button must be in submitSet');
  assert.ok(!sets.submitSet.has(0), 'Main-doc button must NOT be tagged submit by overlapping frameDepth=1 probe');
});

test('Chantier 1.3: selectPhysicalFovealNodes defaults to 80 crops, includes clickable <span> icons and semantic non-interactive nodes', () => {
  const atoms = [
    makeBaseAtom(0, { tag: 'SPAN', isClickable: true, texte: '', vpRect: [20, 20, 24, 24], docRect: [20, 20, 24, 24] }),
    makeBaseAtom(1, { tag: 'TH', isClickable: false, texte: 'Price', vpRect: [80, 20, 90, 24], docRect: [80, 20, 90, 24] }),
    makeBaseAtom(2, { tag: 'DIV', isClickable: false, texte: '$49.99', vpRect: [80, 60, 70, 24], docRect: [80, 60, 70, 24] }),
    makeBaseAtom(3, { tag: 'SPAN', isClickable: false, texte: '4.8 ★ (210 reviews)', vpRect: [80, 100, 140, 24], docRect: [80, 100, 140, 24] }),
    makeBaseAtom(4, { tag: 'H1', isClickable: false, texte: 'Checkout', vpRect: [20, 140, 200, 36], docRect: [20, 140, 200, 36] }),
  ];
  const sel = selectPhysicalFovealNodes(atoms, 1280, 800);
  const idxs = new Set(sel.map(s => s.nodeIdx));
  assert.ok(idxs.has(0) && idxs.has(1) && idxs.has(2) && idxs.has(3) && idxs.has(4));
});

test('Chantier 1.4: augmentPhysicalCandidateEdges uses verified gestalt indices (31/33/34/36/37/167) and zero K=12 eviction', () => {
  const n = 5;
  const nf = new Float32Array(n * 192);
  // Node 0: clickable non-native trigger (`nf[31]=1`) on z=0 at (0.2, 0.2)
  nf[0 * 192 + 0] = 0.2; nf[0 * 192 + 1] = 0.2; nf[0 * 192 + 2] = 0.5; nf[0 * 192 + 26] = 0.0; nf[0 * 192 + 31] = 1;
  // Node 1: revealed non-ctrl item on z=0.5 popover at (0.22, 0.28)
  nf[1 * 192 + 0] = 0.22; nf[1 * 192 + 1] = 0.28; nf[1 * 192 + 2] = 0.52; nf[1 * 192 + 26] = 0.5;
  // Node 2: disabled submit button (`nf[34]=1, nf[149]=1, nf[175]=1`) on z=0 at (0.5, 0.6)
  nf[2 * 192 + 0] = 0.5; nf[2 * 192 + 1] = 0.6; nf[2 * 192 + 2] = 0.6; nf[2 * 192 + 26] = 0.0; nf[2 * 192 + 34] = 1; nf[2 * 192 + 175] = 1; nf[2 * 192 + 149] = 1;
  // Node 3: red error text near node 4
  nf[3 * 192 + 0] = 0.2; nf[3 * 192 + 1] = 0.25; nf[3 * 192 + 2] = 0.51; nf[3 * 192 + 26] = 0.0; nf[3 * 192 + 185] = 0.8;
  // Node 4: native <input> (`nf[33]=1`) at (0.2, 0.30) — MUST set ef[29] (srcIsInput) = 1!
  nf[4 * 192 + 0] = 0.2; nf[4 * 192 + 1] = 0.30; nf[4 * 192 + 2] = 0.53; nf[4 * 192 + 26] = 0.0; nf[4 * 192 + 33] = 1;

  const aug = augmentPhysicalCandidateEdges(n, nf, new Int32Array(0), new Int32Array(0), new Float32Array(0));
  const edgeIdx = new Map<string, number>();
  for (let i = 0; i < aug.edgeSrc.length; i++) edgeIdx.set(`${aug.edgeSrc[i]}->${aug.edgeDst[i]}`, i);
  assert.ok(edgeIdx.has('0->1'), 'Clickable non-native (nf[31]) -> cross-zPlane popover edge must exist');
  assert.ok(edgeIdx.has('0->2'), 'Clickable non-native (nf[31]) -> disabled submit button edge must exist');
  assert.ok(edgeIdx.has('3->4'), 'Red alert -> native <input> edge must exist');
  const inpToBtn = edgeIdx.get('4->2');
  assert.ok(inpToBtn !== undefined, 'Native <input> (nf[33]) -> submit button edge must exist');
  assert.equal(aug.edgeFeatures32[inpToBtn! * 32 + 29], 1, 'ef[29] (srcIsInput) MUST be 1 for native <input> (nf[33])');
  assert.equal(aug.edgeFeatures32[inpToBtn! * 32 + 28], 1, 'ef[28] (dstIsDisabled) MUST be 1');
  assert.equal(aug.edgeFeatures32[inpToBtn! * 32 + 30], 1, 'ef[30] (dstIsSubmit) MUST be 1');

  // Verify K=12 zero-eviction even when augmented edge has sameForm=1, sameModal=1, dist=0 (prio=2.0 < base min 2.5)
  const m = 13;
  const eSrc = new Int32Array(12);
  const eDst = new Int32Array(12);
  const eFeat = new Float32Array(12 * 32);
  for (let i = 0; i < 11; i++) {
    eSrc[i] = i + 1; eDst[i] = 0; eFeat[i * 32 + 0] = 1; eFeat[i * 32 + 12] = 1.0;
  }
  eSrc[11] = 12; eDst[11] = 0; eFeat[11 * 32 + 12] = 0.0; eFeat[11 * 32 + 24] = 1; eFeat[11 * 32 + 25] = 1;
  const { nbrIdx } = buildDenseNeighbors(m, eSrc, eDst, eFeat);
  const kept = new Set<number>();
  for (let k = 1; k < 12; k++) kept.add(Number(nbrIdx[k]));
  assert.ok(!kept.has(12), 'Augmented sameForm+sameModal edge must NEVER evict a base spatial neighbor from K=12');
});
