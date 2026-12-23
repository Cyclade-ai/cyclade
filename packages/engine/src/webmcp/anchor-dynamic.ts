/**
 * CYCLADE WEBMCP — Dynamic (`dynamic_option` / `dynamic_text`) anchor resolver & shared unresolved helpers.
 */

import { cosineAnchor128 } from '../brain/cyclade1';
import type { CycladeWorld } from '../brain/world';
import { foldLabel as fold, matchesNumbers } from '../labels';
import { isInOverlay } from '../shared/regions';
import {
  CALENDAR_DAY_RE,
  NUMERIC_UNIT_SUFFIX_RE,
  ROLE_GROUP_COMPAT,
  SHORT_NUMERIC_RE,
  choiceHint,
  compareCalendarMonthOrder,
  isCalendarDayGridPlane,
  nativeChoice,
  sameRow,
  visiblePeer,
  type AnchorCandidateScore,
  type AnchorResolutionResult,
  type HealRequest,
} from './anchor-learn';
import { physicalRow } from './row-anchor';
import type { SemanticAnchor } from './schema-types';

export function unresolvedResult(
  anchor: SemanticAnchor,
  reason: string,
  extra?: {
    cause?: HealRequest['cause'];
    score?: number;
    secondScore?: number;
    margin?: number;
    candidates?: AnchorCandidateScore[];
    topCandidates?: HealRequest['topCandidates'];
  },
): AnchorResolutionResult {
  return {
    resolved: false,
    nodeIdx: -1,
    atom: null,
    score: extra?.score ?? 0,
    secondScore: extra?.secondScore ?? 0,
    margin: extra?.margin ?? 0,
    candidates: extra?.candidates ?? [],
    healRequest: {
      reason,
      ...(extra?.cause ? { cause: extra.cause } : {}),
      anchor,
      topCandidates: extra?.topCandidates ?? [],
    },
  };
}

export function formatHealTopCandidates(
  world: CycladeWorld,
  candidates: AnchorCandidateScore[],
  linkedLabels: Map<number, string[]>,
): HealRequest['topCandidates'] {
  return candidates.slice(0, 5).map((c) => {
    const cAtom = world.nodes[c.nodeIdx]?.atom;
    return {
      handle: `@${c.nodeIdx}`,
      score: c.score,
      role40: c.role40,
      causal8: c.causal8,
      text: c.text,
      label:
        (cAtom?.ariaLabelOnly && cAtom.texte.trim()) ||
        (linkedLabels.get(c.nodeIdx) ?? [])[0] ||
        world.labelOf(c.nodeIdx) ||
        '',
    };
  });
}

function scoreDynamicTextMatch(wantRaw: string, actualRaw: string, isShortNum: boolean): number {
  const w = fold(wantRaw);
  const a = fold(actualRaw);
  if (!w || !a) return 0;
  if (w === a) return 1.0;
  if (!matchesNumbers(w, a)) return 0;
  if (isShortNum) {
    if (NUMERIC_UNIT_SUFFIX_RE.test(actualRaw)) return 0;
    const padded = ` ${a} `;
    if (padded.includes(` ${w} `) && a.length <= 28) return 0.9;
    return 0;
  }
  if (a.startsWith(w + ' ') || a.startsWith(w + '(') || a.startsWith(w + ',') || a.startsWith(w + '-')) {
    return 0.94;
  }
  const padded = ` ${a} `;
  if (padded.includes(` ${w} `)) return 0.88;
  if (w.length >= 3 && a.includes(w)) return 0.82;
  const wToks = w.split(' ').filter((t) => t.length >= 2);
  if (wToks.length >= 2) {
    const aSet = new Set(a.split(' ').filter((t) => t.length >= 2));
    if (wToks.every((t) => aSet.has(t))) return 0.84;
  }
  return 0;
}

/** A requested relation is a constraint even when a label alone scores highly. */
export function relativeMatcher(world: CycladeWorld, spec: SemanticAnchor['relativeTo']) {
  if (!spec || spec.relation === 'SAME_ROW') return undefined;
  const { sameEntity, labeledBy, headedBy, controls } = world.edges;
  const edges = { SAME_ENTITY: sameEntity, LABELS_CONTROL: labeledBy, HEADS_GROUP: headedBy, CONTROLS_TARGET: controls }[spec.relation];
  const alternatives = (spec.containsText ?? '').split('|').map(fold).filter(Boolean);
  const dynamic = fold(spec.containsDynamic);
  if (
    !edges ||
    (!alternatives.length && !dynamic) ||
    (spec.containsDynamic !== undefined && !dynamic) ||
    (spec.containsText !== undefined && !alternatives.length)
  ) {
    return () => false;
  }
  const peers: Array<{ idx: number; fixed: boolean; variable: boolean }> = [];
  for (const { idx, atom } of world.nodes) {
    if (!atom.texte || atom.occluded || atom.opticallyInvisible || atom.scrollClippedOut) continue;
    const padded = ' ' + fold(atom.texte) + ' ';
    const contains = (part: string) => padded.includes(' ' + part + ' ');
    const fixed = alternatives.some(contains);
    const variable = !!dynamic && contains(dynamic);
    if (fixed || variable) peers.push({ idx, fixed, variable });
  }
  return (i: number) => {
    let fixed = !alternatives.length;
    let variable = !dynamic;
    const linked = edges.get(i);
    for (const peer of peers) {
      if (!visiblePeer(world, i, peer.idx)) continue;
      if (spec.relation === 'SAME_ENTITY' && (world.nodes[i].atom.tableCell || world.nodes[peer.idx].atom.tableCell)) {
        const row = physicalRow(world.nodes[i]);
        if (!row || row !== physicalRow(world.nodes[peer.idx])) continue;
      } else if (!linked?.includes(peer.idx) && !(spec.relation === 'SAME_ENTITY' && sameRow(world, i, peer.idx))) continue;
      fixed ||= peer.fixed;
      variable ||= peer.variable;
      if (fixed && variable) return true;
    }
    return false;
  };
}

export function resolveDynamicAnchor(
  anchor: SemanticAnchor,
  world: CycladeWorld,
  mode: 'dynamic_option' | 'dynamic_text',
  opts: {
    minScore?: number;
    minMargin?: number;
    includeOccluded?: boolean;
    requiredNodeIdx?: number;
    lastFocusRect?: readonly [number, number, number, number] | null;
  },
  linkedLabels: Map<number, string[]>,
  matchesRelative: ReturnType<typeof relativeMatcher>,
): AnchorResolutionResult {
  const minScore = opts.minScore ?? 0.72;
  const minMargin = opts.minMargin ?? 0.15;
  const nodes = world.nodes;
  const perc = world.perception;
  const queryTerms = [anchor.label, ...(anchor.aliases ?? [])].filter((s) => Boolean(s && s.trim()));
  const primaryFold = fold(anchor.label);
  const isShortNum = SHORT_NUMERIC_RE.test(primaryFold);
  const hasAnchorVec = Boolean(anchor.anchor128 && anchor.anchor128.length === 128);
  const queryVec = hasAnchorVec ? Float32Array.from(anchor.anchor128!) : null;
  const focusRect = opts.lastFocusRect ?? null;

  interface DynCand extends AnchorCandidateScore {
    isTier1: boolean;
    inOverlay: boolean;
    docY: number;
    docX: number;
  }

  const allCands: DynCand[] = [];
  const wantedChoice = choiceHint(anchor);
  for (let i = 0; i < nodes.length; i++) {
    if (opts.requiredNodeIdx !== undefined && i !== opts.requiredNodeIdx) continue;
    const nd = nodes[i];
    const a = nd.atom;
    if (!a || a.tag.startsWith('::')) continue;
    if (a.opticallyInvisible || (a.occluded && !opts.includeOccluded)) continue;
    if (matchesRelative && !matchesRelative(i)) continue;
    if (a.vpRect[2] < 3 || a.vpRect[3] < 3) continue;

    if (wantedChoice && a.isNativeCheckRadio && nativeChoice(a) !== wantedChoice) continue;
    const isTextEntryInput =
      (a.isNativeInput && !/^(?:button|submit|reset)$/i.test(a.inputType || '')) ||
      a.tag === 'TEXTAREA' ||
      (a.isEditable && !a.isNativeButton);
    if (isTextEntryInput) continue;

    const ra = (a.roleAttr || '').toLowerCase();
    const isOptionRole =
      /^(?:option|menuitem|menuitemradio|gridcell|listitem|treeitem|tab)$/.test(ra) || nd.role40 === 'FILTER_OPTION';
    const isClickableTarget = Boolean(
      nd.interactive || isOptionRole || a.isNativeButton || a.isNativeLink || a.cursorPointer || a.isClickable || a.hasListener,
    );
    if (!isClickableTarget) continue;

    const nodeTexts = [a.texte, world.labelOf(i), a.ariaValuetext, ...(linkedLabels.get(i) ?? [])].filter(
      (s): s is string => Boolean(s && s.trim()),
    );
    let dynTextScore = 0;
    for (const want of queryTerms) {
      for (const cand of nodeTexts) {
        const sc = scoreDynamicTextMatch(want, cand, isShortNum);
        if (sc > dynTextScore) dynTextScore = sc;
      }
    }
    if (dynTextScore < 0.78) continue;

    const inOv = isInOverlay(nd);
    const wasRevealed = nd.delta8 === 'NODE_REVEALED';
    let nearLastFocus = false;
    if (focusRect) {
      const focusBottom = focusRect[1] + focusRect[3];
      const belowGap = a.docRect[1] - focusBottom;
      const horizOverlap = a.docRect[0] < focusRect[0] + focusRect[2] + 160 && a.docRect[0] + a.docRect[2] > focusRect[0] - 80;
      nearLastFocus = belowGap >= -12 && belowGap <= 460 && horizOverlap;
    }
    const isTier1 = inOv || isOptionRole || wasRevealed || nearLastFocus;

    let anchor128Cos: number | null = null;
    if (queryVec && i < perc.numNodes) {
      anchor128Cos = Math.max(0, cosineAnchor128(queryVec, 0, perc.anchor128, i * 128));
    }
    const roleCompat =
      !anchor.role40 || nd.role40 === anchor.role40 || Boolean(ROLE_GROUP_COMPAT[anchor.role40]?.has(nd.role40)) || isOptionRole;

    const score = Math.min(
      1.0,
      0.82 * dynTextScore + (isTier1 ? 0.12 : 0) + (roleCompat ? 0.03 : 0) + (anchor128Cos !== null ? 0.03 * anchor128Cos : 0),
    );

    allCands.push({
      nodeIdx: i,
      score: Math.round(score * 10000) / 10000,
      anchor128Cos: anchor128Cos !== null ? Math.round(anchor128Cos * 10000) / 10000 : null,
      labelScore: Math.round(dynTextScore * 1000) / 1000,
      roleScore: roleCompat ? 1 : 0.5,
      sectionScore: inOv ? 1 : 0.5,
      relativeScore: matchesRelative ? 1 : 0,
      causalScore: 1,
      text: (a.texte || a.ariaValuetext || '').slice(0, 80),
      role40: nd.role40,
      causal8: nd.causal8,
      isTier1,
      inOverlay: inOv,
      docY: a.docRect[1],
      docX: a.docRect[0],
    });
  }

  const tier1Pool = allCands.filter((c) => c.isTier1);
  const pool = tier1Pool.length > 0 ? tier1Pool : allCands;
  const isDynCalendar =
    isShortNum &&
    CALENDAR_DAY_RE.test(primaryFold) &&
    pool.length >= 2 &&
    isCalendarDayGridPlane(world, nodes[pool[0].nodeIdx].atom.zPlane);
  pool.sort((a, b) => {
    if (Math.abs(b.score - a.score) >= 0.03) return b.score - a.score;
    if (isDynCalendar) return compareCalendarMonthOrder(nodes[a.nodeIdx].atom.docRect, nodes[b.nodeIdx].atom.docRect);
    const rowDiff = Math.floor(a.docY / 16) - Math.floor(b.docY / 16);
    if (rowDiff !== 0) return rowDiff;
    return a.docX - b.docX;
  });

  const top = pool[0];
  const second = pool[1];
  const topScore = top?.score ?? 0;
  const secondScore = second?.score ?? 0;
  const margin = top ? topScore - secondScore : 0;
  const preferFirst = anchor.preferFirstMatch ?? (mode === 'dynamic_option' && opts.minMargin === undefined);
  const isCalendarGridMatch = Boolean(
    top &&
      isShortNum &&
      CALENDAR_DAY_RE.test(primaryFold) &&
      !nodes[top.nodeIdx]?.guard?.requiresConfirmation &&
      isCalendarDayGridPlane(world, nodes[top.nodeIdx].atom.zPlane),
  );

  const resolved =
    Boolean(top) &&
    topScore >= minScore &&
    (preferFirst ||
      !second ||
      margin >= minMargin ||
      (opts.minMargin === undefined && anchor.preferFirstMatch !== false && isCalendarGridMatch && topScore >= 0.85));

  if (resolved && top) {
    return {
      resolved: true,
      nodeIdx: top.nodeIdx,
      atom: nodes[top.nodeIdx]?.atom ?? null,
      score: topScore,
      secondScore,
      margin: Math.round(margin * 10000) / 10000,
      candidates: pool.slice(0, 5),
    };
  }

  const reason = !top
    ? `No dynamic ${mode === 'dynamic_option' ? 'option' : 'target'} matched "${anchor.label}"`
    : topScore < minScore
      ? `Insufficient dynamic confidence (${topScore.toFixed(3)} < ${minScore}) for "${anchor.label}"`
      : `Ambiguity detected (margin ${margin.toFixed(3)} < ${minMargin} between @${top.nodeIdx} and @${second?.nodeIdx}) for dynamic target "${anchor.label}"`;

  return unresolvedResult(anchor, reason, {
    score: topScore,
    secondScore,
    margin: Math.round(margin * 10000) / 10000,
    candidates: pool.slice(0, 5),
    topCandidates: formatHealTopCandidates(world, pool, linkedLabels),
  });
}
