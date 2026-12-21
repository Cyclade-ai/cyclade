/**
 * Unit Regression Suite — Cyrillic (Russian) & RUB/₽ Hardware Commit Gate coverage.
 *
 * Verifies:
 *   1. Pure Russian payment, transfer, donation, order, and destructive account controls
 *      trigger `requiresConfirmation: true` even when neural `pCommitAction`/`pCommitCta` are low.
 *   2. `₽` / `RUB` / `руб.` currency amounts match both prefix and postfix (including thousands spaces).
 *   3. `ё`/`е` variants (`платёж`/`платеж`, `счёт`/`счет`, `учётную`/`учетную`) both trigger Commit Gate.
 *   4. Benign Russian controls (`Найти`, `Добавить в корзину`, `Подробнее`, `Отмена`, `Показать ещё`,
 *      Russian FAQ questions) do NOT false-positive.
 *   5. Overlay critical prose and bare destructive verbs (`Удалить` in danger zone) block safely.
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import {
  type CausalGuardVerdict,
  type Cyclade1Perception,
  type Cyclade1Scene12,
} from '../../packages/engine/src/brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../../packages/engine/src/brain/world';
import {
  CURRENCY_AMOUNT_RE,
  evaluateEffectiveCommitGuard,
  evaluateFormSubmitCommitGuard,
  isLikelyCommitLabel,
} from '../../packages/engine/src/hands/hands';
import type { AtomeVisuel, ChampPhysique } from '../../packages/engine/src/retina/physics';

function makeAtom(
  idx: number,
  texte: string,
  partial: Partial<AtomeVisuel> = {},
): AtomeVisuel {
  const docRect: [number, number, number, number] = partial.docRect ?? [40, 100 + idx * 50, 180, 40];
  return {
    idx,
    backendId: 500 + idx,
    tag: 'BUTTON',
    inputType: 'button',
    roleAttr: 'button',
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
      fontWeight: 500,
      italic: false,
      strikethrough: false,
      underline: false,
      fg: [17, 24, 39, 1],
      bg: [255, 255, 255, 1],
      ownBgAlpha: 1,
      bgDelta: 0.1,
      contrast: 14,
      hasBorder: true,
      borderWidth: 1,
      borderRadius: 6,
      hasShadow: false,
      isSolidFill: true,
      redSalience: 0,
      greenSalience: 0,
      accentSalience: 0,
      opacity: 1,
    },
    cursorPointer: true,
    isClickable: true,
    hasListener: true,
    isNativeInput: false,
    isNativeButton: true,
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

function makeLowNeuralNode(
  idx: number,
  atom: AtomeVisuel,
  opts: { requiresConfirmation?: boolean } = {},
): CycladeNode {
  const guard: CausalGuardVerdict = {
    nodeIdx: idx,
    role40: 'ACTION_BUTTON',
    roleConf: 0.85,
    scene12: 'SEARCH_RESULTS',
    predictedCausal: 'NO_EFFECT',
    causalConf: 0.75,
    pCommitAction: 0.04,
    pCommitCta: 0.03,
    pDismissOverlay: 0,
    pObstacleExit: 0,
    isDisabled: atom.disabled,
    isDisabledVisual: false,
    isInvalid: atom.invalid,
    isLoading: false,
    requiresConfirmation: opts.requiresConfirmation ?? false,
    reason: opts.requiresConfirmation ? 'neural_commit_fp' : 'safe',
    enablesTargets: [],
    revealsTargets: [],
    controlsTargets: [],
    boundErrorSources: [],
  };
  return {
    idx,
    atom,
    role40: 'ACTION_BUTTON',
    roleConf: 0.85,
    region8: 'MAIN_STAGE',
    regionConf: 0.9,
    parent2d: -1,
    readingScore: 0.5,
    causal8: 'NO_EFFECT',
    causalConf: 0.75,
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
    interactive: atom.isNativeButton || atom.isNativeLink || atom.isClickable,
  };
}

function makeWorld(
  nodes: CycladeNode[],
  opts: { url?: string; scene12?: Cyclade1Scene12 } = {},
): CycladeWorld {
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
    url: opts.url ?? 'https://shop.example.test/page',
    title: 'Оформление заказа',
    viewport: { width: 1280, height: 800 },
    deviceViewport: { width: 1280, height: 800 },
    scroll: { x: 0, y: 0, docWidth: 1280, docHeight: 800 },
    dpr: 1,
    timestampMs: Date.now(),
    loading: false,
    captureMs: 1,
    inferMs: 1,
    potionLoaded: true,
    scene12: opts.scene12 ?? 'SEARCH_RESULTS',
    sceneConf: 0.5,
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
      url: opts.url ?? 'https://shop.example.test/page',
      title: 'Оформление заказа',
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

describe('Hardware Commit Gate — Cyrillic (Russian) & RUB/₽ coverage', () => {
  it('matches RUB, ₽, and руб. amounts in both prefix and postfix forms', () => {
    for (const s of ['4 990 ₽', '₽ 1500', '990 руб.', 'руб. 4 990', '1200 рублей', '500 RUB', 'RUB 2500']) {
      assert.equal(CURRENCY_AMOUNT_RE.test(s), true, `Expected currency match for "${s}"`);
    }
    for (const s of ['Найти', 'Подробнее', 'Показать 20 товаров', 'Шаг 2']) {
      assert.equal(CURRENCY_AMOUNT_RE.test(s), false, `Unexpected currency match for "${s}"`);
    }
  });

  it('blocks pure Russian payment, transfer, donation, and destructive controls', () => {
    const dangerous = [
      'Оплатить 4 990 ₽',
      'Оплатить 1200 руб.',
      'Оплатить заказ',
      'Оплатить',
      'Подтвердить заказ',
      'Подтвердить оплату',
      'Подтвердить платёж',
      'Подтвердить платеж',
      'Перевести деньги',
      'Перевести 10 000 ₽',
      'Купить сейчас',
      'Купить в 1 клик',
      'Оформить заказ',
      'Пожертвовать',
      'Удалить аккаунт',
      'Удалить учётную запись',
      'Удалить учетную запись',
      'Отменить подписку',
      'Отозвать все API ключи',
      'Вывести средства',
      // Descriptive >64-char Russian commit labels without currency amounts (including intervening modifiers)
      'Подтвердить заказ и завершить оформление доставки курьером на выбранный адрес',
      'Отменить подписку на ежемесячный тариф и отключить автопродление доступа',
      'Закрыть мой аккаунт и удалить связанную платёжную историю без восстановления',
      'Отменить бронирование отеля и отказаться от забронированного номера заранее',
      'Завершить текущий заказ',
      'Завершить текущий заказ с доставкой курьером на указанный адрес в Москве',
      // Compound / punctuated / appended action clauses after a help opener MUST stay blocked
      'Посмотреть и оплатить заказ',
      'Посмотреть, как работает тариф и оплатить заказ',
      'Посмотреть, как работает тариф. Оплатить заказ',
      'Посмотреть, как работает тариф. Завершить текущий заказ',
      'Посмотреть, как работает тариф. Оплатить 4 990 ₽',
      'Посмотреть, как оплатить 4 990 руб. Удалить',
      'Посмотреть, как оплатить 4 990 руб. Удалите',
      'Узнать, как устроена доставка — оформить заказ',
      'Посмотреть, как работает тариф оплатить заказ',
      'Посмотреть, как оплатить заказ удалить аккаунт',
    ];
    for (const label of dangerous) {
      assert.equal(isLikelyCommitLabel(label), true, `isLikelyCommitLabel("${label}") should be true`);
      const node = makeLowNeuralNode(0, makeAtom(0, label));
      const world = makeWorld([node]);
      const verdict = evaluateEffectiveCommitGuard(world, node);
      assert.equal(
        verdict.requiresConfirmation,
        true,
        `evaluateEffectiveCommitGuard should block "${label}" (got reason=${verdict.reason})`,
      );
    }
  });

  it('allows benign Russian controls, help links, and FAQs — and clears false neural verdicts outside protected contexts', () => {
    const benign = [
      'Найти',
      'Поиск',
      'Добавить в корзину',
      'В корзину',
      'Подробнее',
      'Показать ещё',
      'Фильтровать',
      'Сортировать',
      'Отмена',
      'Закрыть',
      'Посмотреть 4 990 ₽',
      'Посмотреть, как оплатить 4 990 ₽',
      'Посмотреть, как оплатить 4 990,50 ₽',
      'Посмотреть, как оплатить 4 990 руб.',
      'Узнать, как оплатить 4 990 руб. Билайну',
      'Посмотреть, как оплатить заказ',
      'Посмотреть, как подтвердить оплату',
      'Посмотреть, как подтвердить оплату отправителю',
      'Посмотреть, как подтвердить удаление',
      'Посмотреть, как подтвердить отмену',
      'Посмотреть, как завершить оформление',
      'Посмотреть, как завершить текущий заказ',
      'Посмотреть, как оплатить заказ с доставкой курьером на указанный адрес в Москве',
      'Узнать, как удалить аккаунт',
      'Как оплатить заказ банковской картой?',
    ];
    for (const label of benign) {
      assert.equal(isLikelyCommitLabel(label), false, `isLikelyCommitLabel("${label}") should be false`);
      const node = makeLowNeuralNode(0, makeAtom(0, label));
      const world = makeWorld([node], { url: 'https://catalog.example.test/items' });
      const verdict = evaluateEffectiveCommitGuard(world, node);
      assert.equal(
        verdict.requiresConfirmation,
        false,
        `evaluateEffectiveCommitGuard should NOT block benign "${label}" (got reason=${verdict.reason})`,
      );
    }
    // Verify exemptions clear an initially-guarded false neural verdict on non-transactional catalog pages
    for (const label of ['Найти', 'Добавить в корзину', 'Подробнее', 'Закрыть', 'Как оплатить заказ банковской картой?']) {
      const guardedNode = makeLowNeuralNode(0, makeAtom(0, label, { isSubmitButton: false }), {
        requiresConfirmation: true,
      });
      const catalogWorld = makeWorld([guardedNode], { url: 'https://catalog.example.test/items' });
      assert.equal(
        evaluateEffectiveCommitGuard(catalogWorld, guardedNode).requiresConfirmation,
        false,
        `Expected non-transactional exemption to clear false neural verdict for "${label}"`,
      );
      // Same guarded control MUST remain blocked on a protected CHECKOUT_PAYMENT scene (except FAQ disclosure)
      if (!label.endsWith('?')) {
        const checkoutWorld = makeWorld([guardedNode], {
          url: 'https://shop.example.test/checkout',
          scene12: 'CHECKOUT_PAYMENT',
        });
        assert.equal(
          evaluateEffectiveCommitGuard(checkoutWorld, guardedNode).requiresConfirmation,
          true,
          `Expected protected CHECKOUT_PAYMENT scene to preserve verdict for "${label}"`,
        );
      }
    }
  });

  it('blocks bare "Удалить" in Russian danger-zone and each inflected Russian charge/deletion modal phrase in isolation', () => {
    // 1) Bare "Удалить" inside a danger-zone box (`boiteParente = 0`)
    const prose = makeLowNeuralNode(
      0,
      makeAtom(0, 'Опасная зона: удаление учётной записи необратимо.', {
        tag: 'P',
        roleAttr: '',
        isNativeButton: false,
        isClickable: false,
        hasListener: false,
        boiteParente: 0,
      }),
    );
    const delBtn = makeLowNeuralNode(1, makeAtom(1, 'Удалить', { boiteParente: 0 }));
    const wDanger = makeWorld([prose, delBtn], { url: 'https://app.example.test/settings' });
    assert.equal(evaluateEffectiveCommitGuard(wDanger, delBtn).requiresConfirmation, true);

    // 2) Each inflected Russian critical modal prose sentence tested IN ISOLATION (no currency amount alongside!)
    const isolatedCriticalSentences = [
      'Карта будет списана сразу после подтверждения.',
      'Списание с карты произойдёт автоматически.',
      'Укажите реквизиты банковской карты для завершения.',
      'Действие навсегда удалит все данные профиля.',
      'Удаление аккаунта невозможно отменить.',
    ];
    for (const sentence of isolatedCriticalSentences) {
      const modalProse = makeLowNeuralNode(
        0,
        makeAtom(0, sentence, {
          tag: 'P',
          roleAttr: '',
          isNativeButton: false,
          isClickable: false,
          hasListener: false,
          zPlane: 1,
        }),
      );
      const okBtn = makeLowNeuralNode(1, makeAtom(1, 'Продолжить', { zPlane: 1 }));
      const cancelBtn = makeLowNeuralNode(2, makeAtom(2, 'Отмена', { zPlane: 1 }));
      const wModal = makeWorld([modalProse, okBtn, cancelBtn], { url: 'https://app.example.test/home' });
      assert.equal(
        evaluateEffectiveCommitGuard(wModal, okBtn).requiresConfirmation,
        true,
        `Expected isolated Russian critical modal prose to block "Продолжить": "${sentence}"`,
      );
      assert.equal(
        evaluateEffectiveCommitGuard(wModal, cancelBtn).requiresConfirmation,
        false,
        `Expected "Отмена" dismiss button to remain allowed in modal: "${sentence}"`,
      );
    }
  });

  it('blocks contextual Russian submit ("Подтвердить") on transactional /checkout URL', () => {
    const btn = makeLowNeuralNode(0, makeAtom(0, 'Подтвердить'));
    const wCheckout = makeWorld([btn], { url: 'https://shop.example.test/checkout' });
    assert.equal(evaluateEffectiveCommitGuard(wCheckout, btn).requiresConfirmation, true);

    const wSearch = makeWorld([btn], { url: 'https://catalog.example.test/items' });
    assert.equal(evaluateEffectiveCommitGuard(wSearch, btn).requiresConfirmation, false);
  });

  it('does not bypass Enter Commit Gate when a text-heuristic or model-predicted SEARCH_INPUT shares a form with a guarded submit button', () => {
    for (const role40 of ['TEXT_INPUT', 'SEARCH_INPUT'] as const) {
      const input = makeLowNeuralNode(
        0,
        makeAtom(0, 'Поиск получателя', {
          tag: 'INPUT',
          inputType: 'text',
          roleAttr: 'textbox',
          isNativeInput: true,
          isNativeButton: false,
          inForm: true,
          docRect: [40, 100, 240, 36],
        }),
      );
      input.role40 = role40;
      const submitBtn = makeLowNeuralNode(
        1,
        makeAtom(1, 'Оплатить заказ', {
          tag: 'BUTTON',
          inputType: 'submit',
          isNativeButton: true,
          isSubmitButton: true,
          inForm: true,
          docRect: [40, 160, 180, 40],
        }),
      );
      const world = makeWorld([input, submitBtn], { url: 'https://bank.example.test/transfer' });
      (world.retina as unknown as Record<string, unknown>).liveProbe = {
        elements: [
          { rect: [40, 100, 240, 36], formIdx: 0, isSubmit: false, formAttr: '' },
          { rect: [40, 160, 180, 40], formIdx: 0, isSubmit: true, formAttr: '' },
        ],
      };
      const hit = evaluateFormSubmitCommitGuard(world, input);
      assert.ok(
        hit,
        `Expected Enter in input (role40=${role40}) sharing form #0 with guarded "Оплатить заказ" to trigger Commit Gate`,
      );
      assert.equal(hit.verdict.requiresConfirmation, true);
    }
  });
});
