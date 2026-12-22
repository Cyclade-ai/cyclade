import {
  CYCLADE1_CAUSAL8_NAMES,
  CYCLADE1_ROLE40_NAMES,
  CYCLADE1_SCENE12_NAMES,
  D_MODEL,
  type Anchor128Match,
  type CausalGuardVerdict,
  type Cyclade1Perception,
  type Cyclade1Scene12,
  type GuardEdgeIndex,
} from "../cyclade1-types";

export function cosineVec(
  a: ArrayLike<number>,
  aOff: number,
  b: ArrayLike<number>,
  bOff: number,
  dim: number,
): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let k = 0; k < dim; k++) {
    const va = a[aOff + k];
    const vb = b[bOff + k];
    dot += va * vb;
    na += va * va;
    nb += vb * vb;
  }
  const denom = Math.sqrt(na * nb);
  return denom > 1e-8 ? dot / denom : 0;
}

export function cosineAnchor128(
  a: ArrayLike<number>,
  aOff: number,
  b: ArrayLike<number>,
  bOff: number,
): number {
  return cosineVec(a, aOff, b, bOff, 128);
}

/**
 * Similarité cosinus entre deux empreintes globales `webTokens` `[16 × 384]` (moyenne des 16 slots).
 * Coût ~0.01 ms CPU : détecte instantanément un vrai changement sémantique de page SPA ou une boucle no-op !
 */
export function webTokenSimilarity(wtA: Float32Array | null | undefined, wtB: Float32Array | null | undefined): number {
  if (!wtA || !wtB || wtA.length < 384 || wtB.length < 384) return 0;
  const slots = Math.min(Math.floor(wtA.length / 384), Math.floor(wtB.length / 384));
  if (slots <= 0) return 0;
  const meanA = new Float32Array(384);
  const meanB = new Float32Array(384);
  for (let s = 0; s < slots; s++) {
    const off = s * 384;
    for (let d = 0; d < 384; d++) {
      meanA[d] += wtA[off + d];
      meanB[d] += wtB[off + d];
    }
  }
  const sim = cosineVec(meanA, 0, meanB, 0, 384);
  return Math.round(sim * 10000) / 10000;
}

/**
 * Trouve tous les éléments structurellement équivalents à un nœud de référence en combinant
 * le cosinus `anchor128`, les arêtes `edge10[SAME_ENTITY]` et l'alignement `role40` (0 CSS).
 */
export function findSimilarNodesByAnchor128(
  refIdx: number,
  perc: Cyclade1Perception,
  opts: {
    minSimilarity?: number;
    limit?: number;
    sameRoleOnly?: boolean;
    occludedMask?: readonly boolean[];
  } = {},
): Array<{ idx: number; similarity: number; role40: string }> {
  if (refIdx < 0 || refIdx >= perc.numNodes) return [];
  const minSim = opts.minSimilarity ?? 0.72;
  const limit = Math.max(1, Math.min(60, opts.limit ?? 20));
  const roleOf = (idx: number): string => {
    let br = 0; let brp = -1;
    for (let k = 0; k < 40; k++) {
      const v = perc.role40Probs[idx * 40 + k];
      if (v > brp) { brp = v; br = k; }
    }
    return CYCLADE1_ROLE40_NAMES[br];
  };
  const refRole = roleOf(refIdx);
  // Collecter les voisins `SAME_ENTITY` (edge10[3]) du nœud de référence pour détecter
  // les boutons/cartes frères même lorsque `anchor128` les sépare fortement en intra-page.
  const sameEntityMap = new Map<number, number>();
  for (let ei = 0; ei < perc.numEdges; ei++) {
    const s = perc.edgeSrc[ei];
    const d = perc.edgeDst[ei];
    if (s !== refIdx && d !== refIdx) continue;
    const other = s === refIdx ? d : s;
    const pSame = perc.edge10Probs[ei * 10 + 3];
    if (pSame > (sameEntityMap.get(other) ?? 0)) sameEntityMap.set(other, pSame);
  }
  const out: Array<{ idx: number; similarity: number; role40: string }> = [];
  for (let i = 0; i < perc.numNodes; i++) {
    if (i === refIdx || opts.occludedMask?.[i]) continue;
    const r = roleOf(i);
    if (opts.sameRoleOnly && r !== refRole) continue;
    const ancSim = cosineAnchor128(perc.anchor128, refIdx * 128, perc.anchor128, i * 128);
    const pSame = sameEntityMap.get(i) ?? 0;
    const fused = r === refRole && pSame >= 0.5
      ? Math.max(ancSim, 0.5 * pSame + 0.5 * Math.max(0, ancSim))
      : ancSim;
    if (fused >= minSim) {
      out.push({ idx: i, similarity: Math.round(fused * 10000) / 10000, role40: r });
    }
  }
  out.sort((a, b) => b.similarity - a.similarity);
  return out.slice(0, limit);
}

export function findBestAnchor128Match(
  queryVec128: ArrayLike<number>,
  perc: Cyclade1Perception,
  opts: {
    minSimilarity?: number;
    expectedRole40?: string;
    occludedMask?: readonly boolean[];
  } = {},
): Anchor128Match | null {
  if (!queryVec128 || queryVec128.length < 128 || perc.numNodes <= 0) return null;
  const minSim = opts.minSimilarity ?? 0.68;
  let bestIdx = -1;
  let bestSim = -1;
  let secondSim = -1;

  for (let i = 0; i < perc.numNodes; i++) {
    if (opts.occludedMask?.[i]) continue;
    let sim = cosineAnchor128(queryVec128, 0, perc.anchor128, i * 128);
    if (opts.expectedRole40) {
      let br = 0;
      let brp = -1;
      for (let k = 0; k < 40; k++) {
        if (perc.role40Probs[i * 40 + k] > brp) {
          brp = perc.role40Probs[i * 40 + k];
          br = k;
        }
      }
      if (CYCLADE1_ROLE40_NAMES[br] === opts.expectedRole40) sim += 0.025;
    }
    if (sim > bestSim) {
      secondSim = bestSim;
      bestSim = sim;
      bestIdx = i;
    } else if (sim > secondSim) {
      secondSim = sim;
    }
  }

  if (bestIdx < 0 || bestSim < minSim) return null;
  let br = 0;
  let brp = -1;
  for (let k = 0; k < 40; k++) {
    if (perc.role40Probs[bestIdx * 40 + k] > brp) {
      brp = perc.role40Probs[bestIdx * 40 + k];
      br = k;
    }
  }
  const rawSim = cosineAnchor128(queryVec128, 0, perc.anchor128, bestIdx * 128);
  return {
    idx: bestIdx,
    similarity: Math.round(rawSim * 10000) / 10000,
    secondBest: Math.round(Math.max(0, secondSim) * 10000) / 10000,
    margin: Math.round(Math.max(0, bestSim - Math.max(0, secondSim)) * 10000) / 10000,
    role40: CYCLADE1_ROLE40_NAMES[br],
  };
}

export function buildGuardEdgeIndex(perc: Cyclade1Perception, resolvedScene12?: Cyclade1Scene12): GuardEdgeIndex {
  let bs = 5;
  let bsp = -1;
  for (let k = 0; k < 12; k++) {
    if (perc.scene12Probs[k] > bsp) { bsp = perc.scene12Probs[k]; bs = k; }
  }
  const enablesBySrc = new Map<number, number[]>();
  const revealsBySrc = new Map<number, number[]>();
  const controlsBySrc = new Map<number, number[]>();
  const boundErrorsByDst = new Map<number, number[]>();
  const add = (m: Map<number, number[]>, k: number, v: number) => {
    let arr = m.get(k);
    if (!arr) { arr = [v]; m.set(k, arr); } else arr.push(v);
  };
  for (let ei = 0; ei < perc.numEdges; ei++) {
    const s = perc.edgeSrc[ei];
    const d = perc.edgeDst[ei];
    const eOff = ei * 10;
    if (perc.edge10Probs[eOff + 7] >= 0.45) add(enablesBySrc, s, d);
    if (perc.edge10Probs[eOff + 8] >= 0.45) add(revealsBySrc, s, d);
    if (perc.edge10Probs[eOff + 9] >= 0.45) add(controlsBySrc, s, d);
    if (perc.edge10Probs[eOff + 2] >= 0.45) add(boundErrorsByDst, d, s);
  }
  return {
    scene12: resolvedScene12 ?? CYCLADE1_SCENE12_NAMES[bs],
    enablesBySrc,
    revealsBySrc,
    controlsBySrc,
    boundErrorsByDst,
  };
}

/** Evaluates Cyclade-1's full pre-action causal, state12 & edge10 safety verdict for a target node. */
export function evaluateCausalGuard(
  perc: Cyclade1Perception,
  nodeIdx: number,
  edgeIndex?: GuardEdgeIndex,
  domTruth?: { disabled?: boolean; invalid?: boolean; paintedCheck?: boolean },
): CausalGuardVerdict | null {
  if (nodeIdx < 0 || nodeIdx >= perc.numNodes) return null;
  let br = 0;
  let brp = -1;
  const rBase = nodeIdx * 40;
  for (let k = 0; k < 40; k++) {
    const v = perc.role40Probs[rBase + k];
    if (v > brp) { brp = v; br = k; }
  }
  let bc = 0;
  let bcp = -1;
  const cBase = nodeIdx * 8;
  for (let k = 0; k < 8; k++) {
    const v = perc.causal8Probs[cBase + k];
    if (v > bcp) { bcp = v; bc = k; }
  }
  let scene12: string;
  let sceneConf = 0;
  {
    let bs = 5;
    let bsp = -1;
    for (let k = 0; k < 12; k++) {
      if (perc.scene12Probs[k] > bsp) { bsp = perc.scene12Probs[k]; bs = k; }
    }
    scene12 = edgeIndex ? edgeIndex.scene12 : CYCLADE1_SCENE12_NAMES[bs];
    if (edgeIndex) {
      const idx = CYCLADE1_SCENE12_NAMES.indexOf(scene12 as Cyclade1Scene12);
      sceneConf = idx >= 0 ? perc.scene12Probs[idx] : bsp;
    } else {
      sceneConf = bsp;
    }
  }

  const stOff = nodeIdx * 12;
  // Deterministic DOM truth takes strict precedence over neural `state12.disabledDom` so active `<button type="submit">` controls are never falsely hard-blocked.
  const isDisabledDom = domTruth !== undefined ? Boolean(domTruth.disabled) : perc.state12Probs[stOff + 4] >= 0.55;
  const isDisabledVisual = !domTruth?.paintedCheck &&
    perc.state12Probs[stOff + 5] >= (domTruth?.disabled === false ? 0.85 : 0.55);
  const isDisabled = isDisabledDom || isDisabledVisual;
  const pValid = perc.state12Probs[stOff + 2];
  const pInvalid = perc.state12Probs[stOff + 3];
  // Deterministic tri-state DOM truth (`aria-invalid="false"` / native valid constraint without error cue)
  // takes strict precedence over neural `state12.invalid` so valid sibling inputs never inherit a neighbor's error.
  const isInvalid =
    domTruth?.invalid !== undefined
      ? Boolean(domTruth.invalid)
      : pInvalid >= 0.55 && pInvalid > pValid;
  const isLoading = perc.state12Probs[stOff + 11] >= 0.65;

  const pCommitAction = perc.causal8Probs[cBase + 5];
  const pCommitCta = perc.role40Probs[rBase + 18];
  const pDismissOverlay = perc.causal8Probs[cBase + 4];
  const pObstacleExit = perc.role40Probs[rBase + 22];

  const role40 = CYCLADE1_ROLE40_NAMES[br];
  const isSensitiveScene =
    (sceneConf >= 0.35 &&
      (scene12 === 'CHECKOUT_PAYMENT' ||
        scene12 === 'SETTINGS_ACCOUNT' ||
        scene12 === 'FORM_WIZARD')) ||
    (sceneConf >= 0.45 && scene12 === 'LOGIN_WALL');
  const isPureNavRole =
    (role40 === 'NAV_LINK' ||
      role40 === 'INLINE_LINK' ||
      role40 === 'CARD_LINK' ||
      role40 === 'FILTER_OPTION' ||
      role40 === 'FILTER_GROUP' ||
      role40 === 'DISCLOSURE_TOGGLE' ||
      role40 === 'SELECT_DROPDOWN' ||
      role40 === 'COMBOBOX_ASYNC' ||
      role40 === 'RANGE_SLIDER' ||
      role40 === 'STEPPER_CONTROL' ||
      role40 === 'DATE_TIME_INPUT' ||
      role40 === 'SEARCH_INPUT' ||
      role40 === 'TEXT_INPUT' ||
      role40 === 'PASSWORD_INPUT' ||
      role40 === 'NUMERIC_CURRENCY_INPUT' ||
      role40 === 'BREADCRUMB' ||
      role40 === 'TAB' ||
      role40 === 'PAGINATION' ||
      role40 === 'RADIO_OPTION' ||
      role40 === 'CHECKBOX_SWITCH' ||
      role40 === 'FIELD_LABEL' ||
      role40 === 'HEADING_SECTION' ||
      role40 === 'TABLE_HEADER' ||
      role40 === 'TABLE_CELL') &&
    brp >= 0.35 &&
    pCommitCta < 0.12;
  const commitThr = isSensitiveScene && !isPureNavRole
    ? 0.36
    : isPureNavRole
      ? 0.85
      : pCommitCta >= 0.35
        ? 0.55
        : 0.82;
  const isCheckoutScene = sceneConf >= 0.50 && scene12 === 'CHECKOUT_PAYMENT';
  const commitByRole = isSensitiveScene && !isPureNavRole
    ? pCommitCta >= 0.48 ||
      (isCheckoutScene && pCommitAction >= 0.12 && pCommitCta >= 0.12 && pCommitAction + pCommitCta >= 0.30)
    : (pCommitCta >= 0.54 && pCommitAction >= 0.25) || pCommitCta >= 0.80;
  const isDismissStrong = pObstacleExit >= 0.45 || pDismissOverlay >= 0.50;
  const requiresConfirmation =
    !isDisabled &&
    (!isDismissStrong || pCommitCta >= 0.50 || pCommitAction >= 0.55) &&
    (pCommitAction >= commitThr || commitByRole);

  let enablesTargets: number[];
  let revealsTargets: number[];
  let controlsTargets: number[];
  let boundErrorSources: number[];
  if (edgeIndex) {
    enablesTargets = edgeIndex.enablesBySrc.get(nodeIdx) ?? [];
    revealsTargets = edgeIndex.revealsBySrc.get(nodeIdx) ?? [];
    controlsTargets = edgeIndex.controlsBySrc.get(nodeIdx) ?? [];
    boundErrorSources = edgeIndex.boundErrorsByDst.get(nodeIdx) ?? [];
  } else {
    enablesTargets = [];
    revealsTargets = [];
    controlsTargets = [];
    boundErrorSources = [];
    for (let ei = 0; ei < perc.numEdges; ei++) {
      const s = perc.edgeSrc[ei];
      const d = perc.edgeDst[ei];
      const eOff = ei * 10;
      if (s === nodeIdx) {
        if (perc.edge10Probs[eOff + 7] >= 0.45) enablesTargets.push(d);
        if (perc.edge10Probs[eOff + 8] >= 0.45) revealsTargets.push(d);
        if (perc.edge10Probs[eOff + 9] >= 0.45) controlsTargets.push(d);
      }
      if (d === nodeIdx && perc.edge10Probs[eOff + 2] >= 0.45) {
        boundErrorSources.push(s);
      }
    }
  }

  let reason = 'safe';
  if (isDisabled) reason = isDisabledVisual && !isDisabledDom ? 'visually_disabled' : 'dom_disabled';
  else if (isLoading) reason = 'loading_in_progress';
  else if (requiresConfirmation) {
    reason = `COMMIT_ACTION=${pCommitAction.toFixed(2)}, COMMIT_CTA=${pCommitCta.toFixed(2)} (scene=${scene12})`;
  }

  return {
    nodeIdx,
    role40: CYCLADE1_ROLE40_NAMES[br],
    roleConf: Math.round(brp * 1000) / 1000,
    scene12,
    predictedCausal: CYCLADE1_CAUSAL8_NAMES[bc],
    causalConf: Math.round(bcp * 1000) / 1000,
    pCommitAction: Math.round(pCommitAction * 1000) / 1000,
    pCommitCta: Math.round(pCommitCta * 1000) / 1000,
    pDismissOverlay: Math.round(pDismissOverlay * 1000) / 1000,
    pObstacleExit: Math.round(pObstacleExit * 1000) / 1000,
    isDisabled,
    isDisabledVisual,
    isInvalid,
    isLoading,
    requiresConfirmation,
    reason,
    enablesTargets,
    revealsTargets,
    controlsTargets,
    boundErrorSources,
  };
}

