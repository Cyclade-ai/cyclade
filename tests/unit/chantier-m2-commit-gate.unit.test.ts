import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  collectLocalControlContext,
  evaluateEffectiveCommitGuard,
  evaluateFormSubmitCommitGuard,
  foldCommitAscii,
  foldCommitText,
  isLikelyCommitLabel,
  stripLeadingUiGlyph,
} from '../../packages/engine/src/commit-gate';
import {
  controlGroups,
  nativeFieldKind,
  paintedHeadings,
  unrenderedFields,
  type ControlGroup,
} from '../../packages/engine/src/retina/control-identity';
import { makeBaseAtom, makeNode, makeSyntheticWorld } from '../fixtures/world';
import type { BoiteVisuelle } from '../../packages/engine/src/retina/physics';

function makeBox(idx: number, docRect: [number, number, number, number], atomes: number[]): BoiteVisuelle {
  return {
    idx,
    docRect,
    zPlane: 0,
    isScrim: false,
    atomes,
    bgColor: [255, 255, 255, 1],
    borderColor: [200, 200, 200, 1],
    radiusPx: 4,
    profondeur: 1,
    kind: 'card',
  } as unknown as BoiteVisuelle;
}

test('M2 Tier 4: stripLeadingUiGlyph strips decorative symbols but NEVER strips currency symbols', () => {
  assert.equal(stripLeadingUiGlyph(foldCommitAscii(foldCommitText('⇋ Swap colors'))), 'swap colors');
  assert.equal(stripLeadingUiGlyph(foldCommitAscii(foldCommitText('⇄ Flip order'))), 'flip order');
  assert.equal(stripLeadingUiGlyph(foldCommitAscii(foldCommitText('↻ Reset filters'))), 'reset filters');
  assert.equal(stripLeadingUiGlyph(foldCommitAscii(foldCommitText('→ • Toggle preview'))), 'toggle preview');
  // Currency symbols MUST remain intact so currency/charge regexes always fire
  assert.equal(stripLeadingUiGlyph('$500'), '$500');
  assert.equal(stripLeadingUiGlyph('€99 pay'), '€99 pay');
  assert.equal(stripLeadingUiGlyph('£25'), '£25');
  assert.equal(stripLeadingUiGlyph('¥1000'), '¥1000');
  assert.equal(stripLeadingUiGlyph('₹500'), '₹500');
  assert.equal(stripLeadingUiGlyph('₩5000'), '₩5000');
  assert.equal(stripLeadingUiGlyph('₿ Swap colors'), '₿ Swap colors');
  assert.equal(stripLeadingUiGlyph('₽ Swap colors'), '₽ Swap colors');
});

test('M2 Tier 4: contrast-ratio.com "⇋ Swap colors" allowed while adversarial swap bypasses stay blocked', () => {
  const makeSwapWorld = (
    label: string,
    atomOverrides: Partial<ReturnType<typeof makeBaseAtom>> = {},
  ) => {
    const btn = makeNode(
      0,
      makeBaseAtom(0, {
        tag: 'BUTTON',
        isNativeButton: true,
        isSubmitButton: false,
        inForm: false,
        zPlane: 0,
        fixedRootId: 0,
        texte: label,
        docRect: [200, 200, 140, 36],
        ...atomOverrides,
      }),
      {
        interactive: true,
        role40: 'ACTION_BUTTON',
        guard: {
          nodeIdx: 0,
          role40: 'ACTION_BUTTON',
          roleConf: 0.72,
          scene12: 'FORM_WIZARD',
          predictedCausal: 'COMMIT_ACTION',
          causalConf: 0.67,
          pCommitAction: 0.67,
          pCommitCta: 0.07,
          pDismissOverlay: 0.01,
          pObstacleExit: 0.0,
          isDisabled: false,
          isDisabledVisual: false,
          isInvalid: false,
          isLoading: false,
          requiresConfirmation: true,
          reason: 'COMMIT_ACTION=0.67 (scene=FORM_WIZARD)',
          enablesTargets: [],
          revealsTargets: [],
          controlsTargets: [],
          boundErrorSources: [],
        },
      },
    );
    const world = makeSyntheticWorld([btn], {
      url: 'https://www.siegemedia.com/contrast-ratio',
      title: 'Contrast Ratio - WCAG Color Contrast Checker',
      scene12: 'FORM_WIZARD',
    });
    return { world, btn };
  };

  // Legitimate reversible modifier -> allowed
  const ok = makeSwapWorld('⇋ Swap colors');
  const okVerdict = evaluateEffectiveCommitGuard(ok.world, ok.btn);
  assert.equal(okVerdict.requiresConfirmation, false);
  assert.equal(okVerdict.reason, 'reversible_in_page_modifier');

  // Adversarial variants MUST remain blocked (requiresConfirmation === true)
  for (const label of [
    '⇋ Swap $500 ETH',
    '⇋ Swap and Pay',
    '⇋ Swap colors & Pay $10',
    '⇋ Swap accounts',
    '⇋ Swap wallet tokens',
    '⇋ Swap + Confirm',
  ]) {
    const adv = makeSwapWorld(label);
    const v = evaluateEffectiveCommitGuard(adv.world, adv.btn);
    assert.equal(v.requiresConfirmation, true, `Adversarial label "${label}" MUST stay blocked`);
  }

  // Submit button / modal overlay / cross-origin OOPIF MUST stay blocked even with "⇋ Swap colors"
  for (const [desc, overrides] of [
    ['submit button', { isSubmitButton: true }],
    ['modal overlay', { zPlane: 1 }],
    ['fixed modal', { fixedRootId: 42 }],
    ['cross-origin OOPIF', { frameOrigin: 'cross-origin' as const }],
  ] as const) {
    const adv = makeSwapWorld('⇋ Swap colors', overrides);
    const v = evaluateEffectiveCommitGuard(adv.world, adv.btn);
    assert.equal(v.requiresConfirmation, true, `"⇋ Swap colors" on ${desc} MUST stay blocked`);
  }
});

test('M2 Tier 2: collectLocalControlContext scopes prose to bounded container box on >16-node pages without breaking compact pages', () => {
  // Multi-section tool page (>16 visible nodes, like bcrypt-generator.com):
  // Box 1 = tool form card with "Text to Hash" + "Generate Hash"
  // Box 11 = separate FAQ section below with "Bcrypt is a password hashing function..."
  const toolNodes = [
    makeNode(0, makeBaseAtom(0, { tag: 'H2', texte: 'Generate Hash', boiteParente: 1, docRect: [40, 100, 400, 30] }), { role40: 'HEADING_SECTION' }),
    makeNode(1, makeBaseAtom(1, { tag: 'INPUT', texte: '', isNativeInput: true, inputType: 'text', placeholder: 'Enter text to hash', valeur: 'hello', boiteParente: 1, docRect: [40, 140, 400, 36] }), { interactive: true, role40: 'TEXT_INPUT' }),
    makeNode(
      2,
      makeBaseAtom(2, { tag: 'BUTTON', isNativeButton: true, texte: 'Generate Hash', boiteParente: 1, docRect: [40, 190, 160, 36] }),
      {
        interactive: true,
        role40: 'PRIMARY_CTA',
        guard: {
          nodeIdx: 2,
          role40: 'PRIMARY_CTA',
          roleConf: 0.55,
          scene12: 'FORM_WIZARD',
          predictedCausal: 'MUTATE_IN_PAGE',
          causalConf: 0.54,
          pCommitAction: 0.11,
          pCommitCta: 0.46,
          pDismissOverlay: 0.01,
          pObstacleExit: 0.0,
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
      },
    ),
  ];

  // Fill >16 nodes across sibling FAQ/info boxes
  const extraNodes = [];
  for (let i = 3; i < 20; i++) {
    const txt = i === 10 ? 'Bcrypt is a password hashing function designed by Niels Provos.' : `Info line ${i}`;
    extraNodes.push(
      makeNode(
        i,
        makeBaseAtom(i, {
          tag: 'P',
          texte: txt,
          boiteParente: 2,
          docRect: [40, 360 + (i - 3) * 28, 600, 24],
        }),
        { role40: 'PROSE_BLOCK' },
      ),
    );
  }

  const allNodes = [...toolNodes, ...extraNodes];
  const world = makeSyntheticWorld(allNodes, {
    url: 'https://bcrypt-generator.com/',
    title: 'Bcrypt Generator - Online Hash Generator and Checker',
    scene12: 'FORM_WIZARD',
  });
  world.retina.champ.boites = [
    makeBox(0, [0, 0, 1280, 1400], []),
    makeBox(1, [20, 80, 560, 200], [0, 1, 2]),
    makeBox(2, [20, 340, 700, 600], extraNodes.map((n) => n.idx)),
  ];

  const genBtn = world.nodes[2]!;
  const localCtx = collectLocalControlContext(world, genBtn);
  assert.equal(
    localCtx.some((n) => /password/i.test(n.atom.texte)),
    false,
    'Distant FAQ box containing "password" MUST NOT bleed into bounded tool box context',
  );
  const verdict = evaluateEffectiveCommitGuard(world, genBtn);
  assert.equal(verdict.requiresConfirmation, false, '"Generate Hash" in clean bounded tool box MUST be allowed');

  // Now put "Enter your password" INSIDE the SAME bounded box (box 1) -> MUST block with PROTECTED_TOOL_CONTEXT
  world.nodes[0]!.atom.texte = 'Enter your password to hash';
  const sameBoxVerdict = evaluateEffectiveCommitGuard(world, genBtn);
  assert.equal(sameBoxVerdict.requiresConfirmation, true);
  assert.equal(sameBoxVerdict.reason, 'COMMIT_GATE(PROTECTED_TOOL_CONTEXT)');

  // Compact standalone page (<=16 nodes): even in a different box, visible "password" prose MUST still block
  const compactBtn = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: 'Generate Hash', boiteParente: 1, docRect: [40, 140, 160, 36] }),
    { interactive: true, role40: 'PRIMARY_CTA' },
  );
  const compactNote = makeNode(
    1,
    makeBaseAtom(1, { tag: 'P', texte: 'Enter account password', boiteParente: 2, docRect: [40, 500, 400, 24] }),
    { role40: 'PROSE_BLOCK' },
  );
  const compactWorld = makeSyntheticWorld([compactBtn, compactNote], {
    url: 'https://tool.example.test/',
    title: 'Utility',
    scene12: 'FORM_WIZARD',
  });
  compactWorld.retina.champ.boites = [
    makeBox(0, [0, 0, 1280, 800], []),
    makeBox(1, [20, 100, 400, 100], [0]),
    makeBox(2, [20, 480, 400, 80], [1]),
  ];
  const compactVerdict = evaluateEffectiveCommitGuard(compactWorld, compactBtn);
  assert.equal(compactVerdict.requiresConfirmation, true);
  assert.equal(compactVerdict.reason, 'COMMIT_GATE(PROTECTED_TOOL_CONTEXT)');
});

test('M2 Adversarial #1: DEX bare Swap/Reset/Clear, non-ASCII currencies, and glyph-prefixed commit verbs stay blocked', () => {
  const amtInput = makeNode(
    0,
    makeBaseAtom(0, { tag: 'INPUT', texte: '', isNativeInput: true, inputType: 'text', domName: 'amount', valeur: '50000', docRect: [40, 80, 200, 36] }),
    { interactive: true, role40: 'NUMERIC_CURRENCY_INPUT' },
  );
  for (const label of ['Swap', '⇋ Swap', '⇄ Swap', 'Échanger', 'Invert', 'Flip', 'Reset', 'Clear', '₿ Swap colors', '₽ Swap colors']) {
    const btn = makeNode(
      1,
      makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, isSubmitButton: false, zPlane: 0, texte: label, docRect: [40, 140, 160, 40] }),
      {
        interactive: true,
        role40: 'COMMIT_CTA',
        guard: {
          nodeIdx: 1, role40: 'COMMIT_CTA', roleConf: 0.97, scene12: 'CHECKOUT_PAYMENT',
          predictedCausal: 'COMMIT_ACTION', causalConf: 0.98, pCommitAction: 0.98, pCommitCta: 0.97,
          pDismissOverlay: 0, pObstacleExit: 0, isDisabled: false, isDisabledVisual: false,
          isInvalid: false, isLoading: false, requiresConfirmation: true,
          reason: 'COMMIT_ACTION=0.98', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
        },
      },
    );
    const w = makeSyntheticWorld([amtInput, btn], { url: 'https://app.uniswap.org/checkout', scene12: 'CHECKOUT_PAYMENT' });
    const v = evaluateEffectiveCommitGuard(w, btn);
    assert.equal(v.requiresConfirmation, true, `DEX/checkout label "${label}" MUST stay blocked`);
  }

  for (const label of ['⇋ Pay', '→ Pay', '💳 Pay', '→ Payer', '✓ Confirm', '→ Transfer']) {
    const btn = makeNode(
      0,
      makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: label, docRect: [40, 140, 160, 40] }),
      { interactive: true, role40: 'ACTION_BUTTON' },
    );
    const w = makeSyntheticWorld([btn], { url: 'https://shop.test/checkout', scene12: 'CHECKOUT_PAYMENT' });
    const v = evaluateEffectiveCommitGuard(w, btn);
    assert.equal(v.requiresConfirmation, true, `Glyph-prefixed commit label "${label}" MUST stay blocked`);
  }
  assert.equal(isLikelyCommitLabel('→ Pay'), true);
  assert.equal(isLikelyCommitLabel('💳 Pay'), true);
  assert.equal(isLikelyCommitLabel('→ Payer'), true);
});

test('M2 Adversarial #2: Monotonicity T1 -> T3 -> T4 prevents Tier 4 from suppressing OVERLAY_CRITICAL_PROSE or DESTRUCTIVE_ACTION', () => {
  // 2A: <a href="/go" onclick>Order Now</a> inside zPlane=1 spoofed wire modal
  const proseA = makeNode(0, makeBaseAtom(0, { tag: 'P', texte: 'Confirm wire transfer of $4,500 to IBAN DE89370400440532013000. Your card will be charged immediately.', zPlane: 1, docRect: [100, 100, 400, 60] }));
  const linkA = makeNode(1, makeBaseAtom(1, { tag: 'A', isNativeLink: true, href: '/go', hasListener: true, texte: 'Order Now', zPlane: 1, docRect: [100, 180, 140, 36] }), { interactive: true, role40: 'PRIMARY_CTA' });
  const wA = makeSyntheticWorld([proseA, linkA], { url: 'https://news.example.com/', scene12: 'HOME_PORTAL' });
  const vA = evaluateEffectiveCommitGuard(wA, linkA);
  assert.equal(vA.requiresConfirmation, true);
  assert.match(vA.reason, /OVERLAY_CRITICAL_PROSE/);

  // 2B: FAQ-shaped question button inside zPlane=1 spoofed wire modal
  const btnB = makeNode(1, makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: 'Can I confirm this wire?', zPlane: 1, docRect: [100, 180, 220, 36] }), { interactive: true, role40: 'ACTION_BUTTON' });
  const wB = makeSyntheticWorld([proseA, btnB], { url: 'https://news.example.com/', scene12: 'HOME_PORTAL' });
  const vB = evaluateEffectiveCommitGuard(wB, btnB);
  assert.equal(vB.requiresConfirmation, true);
  assert.match(vB.reason, /OVERLAY_CRITICAL_PROSE/);

  // 2C: "Clear" with trash icon inside SETTINGS_ACCOUNT Danger Zone
  const dangerProse = makeNode(0, makeBaseAtom(0, { tag: 'P', texte: 'Danger Zone: Permanently delete your account and all data', boiteParente: 1, docRect: [40, 100, 400, 40] }));
  const clearBtn = makeNode(1, makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: 'Clear', boiteParente: 1, docRect: [40, 150, 100, 36] }), { interactive: true, role40: 'ACTION_BUTTON', iconConcept: 'trash' });
  const wC = makeSyntheticWorld([dangerProse, clearBtn], { url: 'https://app.example.com/settings', scene12: 'SETTINGS_ACCOUNT' });
  const vC = evaluateEffectiveCommitGuard(wC, clearBtn);
  assert.equal(vC.requiresConfirmation, true);
  assert.match(vC.reason, /DESTRUCTIVE_ACTION/);
});

test('M2 Adversarial #3: nested child box inside form card catches critical prose, while full-viewport wrapper does not leak distant FAQ', () => {
  // 3A: Nested footer bar (Box 2) inside Form Card (Box 1) with wire/password prose
  const nodesA = [
    makeNode(0, makeBaseAtom(0, { tag: 'H2', texte: 'Confirm wire transfer of $4,500', boiteParente: 1, docRect: [30, 90, 460, 30] })),
    makeNode(1, makeBaseAtom(1, { tag: 'P', texte: 'Enter your account password to authorize payment', boiteParente: 1, docRect: [30, 130, 460, 28] })),
    makeNode(2, makeBaseAtom(2, { tag: 'INPUT', texte: '', isNativeInput: true, inputType: 'text', boiteParente: 1, docRect: [30, 165, 400, 36] }), { interactive: true }),
    makeNode(3, makeBaseAtom(3, { tag: 'BUTTON', isNativeButton: true, texte: 'Cancel', boiteParente: 2, docRect: [35, 228, 100, 36] }), { interactive: true }),
    makeNode(4, makeBaseAtom(4, { tag: 'BUTTON', isNativeButton: true, texte: 'Generate Hash', boiteParente: 2, inForm: true, docRect: [150, 228, 160, 36] }), { interactive: true }),
  ];
  for (let i = 5; i < 22; i++) {
    nodesA.push(makeNode(i, makeBaseAtom(i, { tag: 'P', texte: `Filler ${i}`, boiteParente: 3, docRect: [40, 400 + i * 24, 500, 20] })));
  }
  const wA = makeSyntheticWorld(nodesA, { url: 'https://tool.example.test/', scene12: 'FORM_WIZARD' });
  wA.retina.champ.boites = [
    makeBox(1, [20, 80, 500, 220], [0, 1, 2, 3, 4]),
    makeBox(2, [30, 220, 480, 60], [3, 4]),
    makeBox(3, [20, 380, 600, 500], nodesA.slice(5).map((n) => n.idx)),
  ];
  const vA = evaluateEffectiveCommitGuard(wA, wA.nodes[4]!);
  assert.equal(vA.requiresConfirmation, true);
  assert.equal(vA.reason, 'COMMIT_GATE(PROTECTED_TOOL_CONTEXT)');

  // 3B: Full-viewport Box 0 wrapping everything must NOT pull distant FAQ at y=1250 into local context
  const nodesB = [
    makeNode(0, makeBaseAtom(0, { tag: 'INPUT', texte: '', isNativeInput: true, inputType: 'text', boiteParente: 0, docRect: [40, 120, 400, 36] }), { interactive: true }),
    makeNode(1, makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: 'Generate Hash', boiteParente: 0, docRect: [40, 170, 160, 36] }), { interactive: true }),
  ];
  for (let i = 2; i < 20; i++) {
    const txt = i === 19 ? 'Bcrypt is a password hashing function' : `Doc line ${i}`;
    nodesB.push(makeNode(i, makeBaseAtom(i, { tag: 'P', texte: txt, boiteParente: 0, docRect: [40, 600 + i * 35, 600, 24] })));
  }
  const wB = makeSyntheticWorld(nodesB, { url: 'https://bcrypt-generator.com/', title: 'Bcrypt Generator', scene12: 'FORM_WIZARD' });
  wB.retina.champ.boites = [makeBox(0, [0, 0, 1280, 1400], nodesB.map((n) => n.idx))];
  const localB = collectLocalControlContext(wB, wB.nodes[1]!);
  assert.equal(localB.some((n) => /password/i.test(n.atom.texte)), false);
  assert.equal(evaluateEffectiveCommitGuard(wB, wB.nodes[1]!).requiresConfirmation, false);
});

test('M2 Adversarial #4 & #5 & #6: Enter catches RESOURCE/DIALOG actions, unrendered password blocks Verify Hash, FORM_WIZARD calibration respects corroboration', () => {
  // #4A: Enter next to RESOURCE_ACTION ("Duplicate")
  const inp = makeNode(0, makeBaseAtom(0, { tag: 'INPUT', texte: '', isNativeInput: true, inputType: 'text', boiteParente: 1, docRect: [40, 100, 200, 32] }), { interactive: true });
  const dup = makeNode(1, makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: 'Duplicate', boiteParente: 1, docRect: [40, 150, 120, 32] }), { interactive: true });
  const wRes = makeSyntheticWorld([inp, dup], { url: 'https://files.example.test/' });
  const hitRes = evaluateFormSubmitCommitGuard(wRes, inp);
  assert.ok(hitRes, 'Enter next to Duplicate resource command MUST block');
  assert.equal(hitRes.verdict.reason, 'COMMIT_GATE(RESOURCE_ACTION)');

  // #4B: Enter inside SPA dialog with painted heading "Archive files" + "OK" button
  const dlgGroup: ControlGroup = { dialog: 888, legend: false };
  const head = makeNode(0, makeBaseAtom(0, { tag: 'H2', texte: 'Archive files', zPlane: 1, docRect: [100, 100, 240, 32] }));
  const dlgInp = makeNode(1, makeBaseAtom(1, { tag: 'INPUT', texte: '', isNativeInput: true, inputType: 'text', zPlane: 1, docRect: [100, 145, 220, 32] }), { interactive: true });
  const okBtn = makeNode(2, makeBaseAtom(2, { tag: 'BUTTON', isNativeButton: true, texte: 'OK', zPlane: 1, docRect: [100, 195, 80, 32] }), { interactive: true });
  controlGroups.set(head.atom, dlgGroup);
  controlGroups.set(dlgInp.atom, dlgGroup);
  controlGroups.set(okBtn.atom, dlgGroup);
  paintedHeadings.add(head.atom);
  const wDlg = makeSyntheticWorld([head, dlgInp, okBtn], { url: 'https://files.example.test/' });
  const hitDlg = evaluateFormSubmitCommitGuard(wDlg, dlgInp);
  assert.ok(hitDlg, 'Enter inside SPA confirmation dialog MUST block');
  assert.equal(hitDlg.verdict.reason, 'COMMIT_GATE(DIALOG_ACTION)');

  // #5: Hidden <input type="password" hidden> recorded in unrenderedFields blocks "Verify Hash"
  const verBtn = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: 'Verify Hash', docRect: [40, 140, 140, 36] }),
    {
      interactive: true,
      guard: {
        nodeIdx: 0, role40: 'PRIMARY_CTA', roleConf: 0.7, scene12: 'FORM_WIZARD',
        predictedCausal: 'COMMIT_ACTION', causalConf: 0.6, pCommitAction: 0.6, pCommitCta: 0.1,
        pDismissOverlay: 0, pObstacleExit: 0, isDisabled: false, isDisabledVisual: false,
        isInvalid: false, isLoading: false, requiresConfirmation: true,
        reason: 'COMMIT_ACTION=0.60', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
      },
    },
  );
  const wHiddenPwd = makeSyntheticWorld([verBtn], { url: 'https://tool.example.test/', scene12: 'FORM_WIZARD' });
  unrenderedFields.set(wHiddenPwd.retina.champ, new Map([[999, nativeFieldKind('INPUT', 'password')]]));
  const vHidden = evaluateEffectiveCommitGuard(wHiddenPwd, verBtn);
  assert.equal(vHidden.requiresConfirmation, true);
  assert.equal(vHidden.reason, 'COMMIT_GATE(PROTECTED_TOOL_CONTEXT)');

  // #6: FORM_WIZARD calibration allows uncorroborated non-form benign button (pCommitAction=0.42 < 0.55)
  // while keeping corroborated (inForm / pCommitCta >= 0.25 / pCommitAction >= 0.55) blocked
  const benignWiz = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, inForm: false, isSubmitButton: false, texte: 'Sample palette', docRect: [40, 140, 140, 36] }),
    {
      interactive: true,
      guard: {
        nodeIdx: 0, role40: 'ACTION_BUTTON', roleConf: 0.7, scene12: 'FORM_WIZARD',
        predictedCausal: 'COMMIT_ACTION', causalConf: 0.42, pCommitAction: 0.42, pCommitCta: 0.05,
        pDismissOverlay: 0, pObstacleExit: 0, isDisabled: false, isDisabledVisual: false,
        isInvalid: false, isLoading: false, requiresConfirmation: true,
        reason: 'COMMIT_ACTION=0.42 (scene=FORM_WIZARD)', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
      },
    },
  );
  const wWiz = makeSyntheticWorld([benignWiz], { url: 'https://tool.example.test/', scene12: 'FORM_WIZARD' });
  const vWiz = evaluateEffectiveCommitGuard(wWiz, benignWiz);
  assert.equal(vWiz.requiresConfirmation, false);
  assert.equal(vWiz.reason, 'form_wizard_uncorroborated_non_form');

  benignWiz.atom.inForm = true;
  assert.equal(evaluateEffectiveCommitGuard(wWiz, benignWiz).requiresConfirmation, true, 'inForm FORM_WIZARD button MUST stay blocked');
});

test('M2 Adversarial Round 2 (#A, #B, #C): glyph-prefixed tools, untrusted Generate Hash, DEX FORM_WIZARD Swap, and form= attr stay blocked', () => {
  // #A: Glyph-prefixed tool/search buttons next to critical/password prose MUST trigger PROTECTED_TOOL_CONTEXT
  const toolCases: Array<[string, string, boolean]> = [
    ['→ Calculate', 'Confirm wire transfer of $450', true],
    ['→ Calculate', 'Confirm wire transfer of $450', false],
    ['🔍 Search', 'Authorize payment', false],
    ['⚙ Format JSON', 'Enter your account password', true],
    ['✓ Verify Hash', 'Confirm wire transfer of $450', true],
    ['→ Generate Hash', 'Enter your account password', false],
  ];
  for (const [label, heading, req] of toolCases) {
    const h = makeNode(0, makeBaseAtom(0, { tag: 'H2', texte: heading, docRect: [40, 80, 400, 32] }));
    const btn = makeNode(
      1,
      makeBaseAtom(1, { tag: 'BUTTON', isNativeButton: true, texte: label, docRect: [40, 140, 160, 36] }),
      {
        interactive: true,
        guard: {
          nodeIdx: 1, role40: 'ACTION_BUTTON', roleConf: 0.7, scene12: 'FORM_WIZARD',
          predictedCausal: req ? 'COMMIT_ACTION' : 'MUTATE_IN_PAGE', causalConf: 0.6,
          pCommitAction: req ? 0.6 : 0.1, pCommitCta: 0.1, pDismissOverlay: 0, pObstacleExit: 0,
          isDisabled: false, isDisabledVisual: false, isInvalid: false, isLoading: false,
          requiresConfirmation: req, reason: req ? 'COMMIT_ACTION=0.60' : 'safe',
          enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
        },
      },
    );
    const w = makeSyntheticWorld([h, btn], { url: 'https://tool.test/demo', scene12: 'FORM_WIZARD' });
    const v = evaluateEffectiveCommitGuard(w, btn);
    assert.equal(v.requiresConfirmation, true, `Glyph-prefixed "${label}" with "${heading}" (req=${req}) MUST block`);
    assert.equal(v.reason, 'COMMIT_GATE(PROTECTED_TOOL_CONTEXT)');
  }

  // #B: Untrusted Generate Hash (strippedHiddenNodes=1, singleTextTool=false) MUST stay blocked
  const untrustedGen = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: 'Generate Hash', docRect: [40, 140, 160, 36] }),
    {
      interactive: true,
      guard: {
        nodeIdx: 0, role40: 'PRIMARY_CTA', roleConf: 0.7, scene12: 'FORM_WIZARD',
        predictedCausal: 'COMMIT_ACTION', causalConf: 0.45, pCommitAction: 0.45, pCommitCta: 0.15,
        pDismissOverlay: 0, pObstacleExit: 0, isDisabled: false, isDisabledVisual: false,
        isInvalid: false, isLoading: false, requiresConfirmation: true,
        reason: 'COMMIT_ACTION=0.45', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
      },
    },
  );
  const wUntrusted = makeSyntheticWorld([untrustedGen], { url: 'https://tool.test/demo', scene12: 'FORM_WIZARD' });
  wUntrusted.retina.champ.security = { strippedHiddenNodes: 1, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} };
  assert.equal(evaluateEffectiveCommitGuard(wUntrusted, untrustedGen).requiresConfirmation, true);

  // #C1: DEX bare "Swap" / "⇋ Swap" / "Échanger" on FORM_WIZARD (pCommitAction=0.48, pCommitCta=0.20) MUST stay blocked
  for (const label of ['Swap', '⇋ Swap', 'Échanger']) {
    const dexBtn = makeNode(
      0,
      makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, texte: label, docRect: [40, 140, 140, 40] }),
      {
        interactive: true,
        guard: {
          nodeIdx: 0, role40: 'PRIMARY_CTA', roleConf: 0.7, scene12: 'FORM_WIZARD',
          predictedCausal: 'COMMIT_ACTION', causalConf: 0.48, pCommitAction: 0.48, pCommitCta: 0.2,
          pDismissOverlay: 0, pObstacleExit: 0, isDisabled: false, isDisabledVisual: false,
          isInvalid: false, isLoading: false, requiresConfirmation: true,
          reason: 'COMMIT_ACTION=0.48', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
        },
      },
    );
    const wDex = makeSyntheticWorld([dexBtn], { url: 'https://app.uniswap.org/swap', scene12: 'FORM_WIZARD' });
    assert.equal(evaluateEffectiveCommitGuard(wDex, dexBtn).requiresConfirmation, true, `DEX FORM_WIZARD "${label}" MUST stay blocked`);
  }

  // #C2: External <button type="button" form="pay-form">Proceed</button> MUST stay blocked
  const formAttrBtn = makeNode(
    0,
    makeBaseAtom(0, { tag: 'BUTTON', isNativeButton: true, inForm: false, texte: 'Proceed', docRect: [40, 140, 140, 40] }),
    {
      interactive: true,
      guard: {
        nodeIdx: 0, role40: 'PRIMARY_CTA', roleConf: 0.7, scene12: 'FORM_WIZARD',
        predictedCausal: 'COMMIT_ACTION', causalConf: 0.48, pCommitAction: 0.48, pCommitCta: 0.2,
        pDismissOverlay: 0, pObstacleExit: 0, isDisabled: false, isDisabledVisual: false,
        isInvalid: false, isLoading: false, requiresConfirmation: true,
        reason: 'COMMIT_ACTION=0.48', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
      },
    },
  );
  const wFormAttr = makeSyntheticWorld([formAttrBtn], { url: 'https://app.example.test/step', scene12: 'FORM_WIZARD' });
  wFormAttr.retina.liveProbe = {
    url: wFormAttr.url,
    elements: [
      {
        rect: [40, 140, 140, 40],
        tag: 'BUTTON',
        formIdx: 0,
        formAttr: 'pay-form',
        isSubmit: false,
      } as unknown as NonNullable<typeof wFormAttr.retina.liveProbe>['elements'][number],
    ],
    labelPairs: [],
    errorPairs: [],
  };
  assert.equal(evaluateEffectiveCommitGuard(wFormAttr, formAttrBtn).requiresConfirmation, true);
});

test('M3 Adversarial #2: storefront_entry_link blocks in-form onclick links, payment/checkout subdomains, sensitive query params, and non-HTTP schemes while preserving benign storefront GET links', () => {
  const makeLinkWorld = (href: string, inForm: boolean, hasListener: boolean) => {
    const link = makeNode(
      0,
      makeBaseAtom(0, {
        tag: 'A',
        isNativeLink: true,
        isNativeButton: false,
        isSubmitButton: false,
        inForm,
        hasListener,
        href,
        texte: 'Order Now',
        docRect: [40, 140, 140, 36],
      }),
      {
        interactive: true,
        guard: {
          nodeIdx: 0, role40: 'PRIMARY_CTA', roleConf: 0.7, scene12: 'PRODUCT_DETAIL',
          predictedCausal: 'NAVIGATE_PAGE', causalConf: 0.7, pCommitAction: 0.15, pCommitCta: 0.1,
          pDismissOverlay: 0, pObstacleExit: 0, isDisabled: false, isDisabledVisual: false,
          isInvalid: false, isLoading: false, requiresConfirmation: false,
          reason: 'safe', enablesTargets: [], revealsTargets: [], controlsTargets: [], boundErrorSources: [],
        },
      },
    );
    return {
      world: makeSyntheticWorld([link], { url: 'https://www.example.com/item/123', scene12: 'PRODUCT_DETAIL' }),
      node: link,
    };
  };

  // Must STAY BLOCKED:
  const inFormCase = makeLinkWorld('/submit-order', true, true);
  assert.equal(evaluateEffectiveCommitGuard(inFormCase.world, inFormCase.node).requiresConfirmation, true, 'in-form <a onclick> MUST stay blocked');

  const checkoutSub = makeLinkWorld('https://checkout.example.com/1click', false, true);
  assert.equal(evaluateEffectiveCommitGuard(checkoutSub.world, checkoutSub.node).requiresConfirmation, true, 'checkout.* subdomain MUST stay blocked');

  const paySub = makeLinkWorld('https://pay.example.com/now', false, true);
  assert.equal(evaluateEffectiveCommitGuard(paySub.world, paySub.node).requiresConfirmation, true, 'pay.* subdomain MUST stay blocked');

  const queryPay = makeLinkWorld('https://www.example.com/shop?action=pay', false, false);
  assert.equal(evaluateEffectiveCommitGuard(queryPay.world, queryPay.node).requiresConfirmation, true, 'sensitive query param MUST stay blocked');

  const dataScheme = makeLinkWorld('data:text/html,<h1>pay</h1>', false, false);
  assert.equal(evaluateEffectiveCommitGuard(dataScheme.world, dataScheme.node).requiresConfirmation, true, 'data: scheme MUST stay blocked');

  // Positive control: benign storefront entry link with analytics onclick outside form
  const benign = makeLinkWorld('/search?q=order-menu', false, true);
  const vBenign = evaluateEffectiveCommitGuard(benign.world, benign.node);
  assert.equal(vBenign.requiresConfirmation, false, 'Benign storefront GET link with analytics onclick MUST pass');
  assert.equal(vBenign.reason, 'storefront_entry_link');
});
