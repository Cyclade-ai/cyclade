/**
 * CYCLADE WEBMCP — Résolveur d'Ancre Sémantique `Cyclade-1` (`SemanticAnchor` → `CycladeNode`, ~1 ms CPU).
 *
 * Opère directement sur `CycladeWorld` (0 couche legacy) en combinant :
 *   - `anchor128` 128-D cosine similarity (invariant aux refontes DOM/CSS/langue) ;
 *   - `role40` + `roleHint` + `inputKind` ;
 *   - `label` + `aliases` + arêtes `LABELS_CONTROL` + repli spatial Gestalt 2D (pour champs React sans `<label for>`) ;
 *   - `section` / `zoneHint` (`HEADS_GROUP` + `region8`) ;
 *   - `relativeTo` (`SAME_ENTITY` pour cibler la bonne ligne/carte) ;
 *   - `causalEffect` (`causal8`) + `iconAlign256` zero-shot multilingue.
 *
 * Règle anti-clic-hasardeux déterministe :
 *   - `topScore >= minScore` (0.78) ET `margin >= minMargin` (0.15) → Vitesse 2 immédiate.
 *   - Sinon → JAMAIS de clic deviné : retourne un `HealRequest` compact.
 */

import type { AtomeVisuel } from '../retina/physics';
import { TypeArete } from '../retina/gestalt';
import { cosineAnchor128, cosineVec } from '../brain/cyclade1';
import type { CycladeWorld } from '../brain/world';
import type { SemanticAnchor } from './schema';

export interface AnchorCandidateScore {
  nodeIdx: number;
  score: number;
  anchor128Cos: number | null;
  labelScore: number;
  roleScore: number;
  sectionScore: number;
  relativeScore: number;
  causalScore: number;
  text: string;
  role40: string;
  causal8: string;
}

export interface HealRequest {
  reason: string;
  anchor: SemanticAnchor;
  topCandidates: Array<{
    handle: string;
    score: number;
    role40: string;
    causal8: string;
    text: string;
    label: string;
  }>;
}

export interface AnchorResolutionResult {
  resolved: boolean;
  nodeIdx: number;
  atom: AtomeVisuel | null;
  score: number;
  secondScore: number;
  margin: number;
  candidates: AnchorCandidateScore[];
  healRequest?: HealRequest;
}

function fold(s: string | undefined): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9€$£¥%+.]+/g, ' ')
    .trim();
}

function textSimilarity(want: string, actual: string): number {
  const w = fold(want);
  const a = fold(actual);
  if (!w || !a) return 0;
  if (w === a) return 1.0;
  if (a.startsWith(w + ' ') || a.endsWith(' ' + w) || w.startsWith(a + ' ')) return 0.9;
  if (a.includes(w) || w.includes(a)) {
    const ratio = Math.min(w.length, a.length) / Math.max(w.length, a.length);
    return 0.72 + 0.2 * ratio;
  }
  const wToks = w.split(' ').filter((t) => t.length >= 2);
  const aSet = new Set(a.split(' ').filter((t) => t.length >= 2));
  if (wToks.length === 0 || aSet.size === 0) return 0;
  let hits = 0;
  for (const t of wToks) if (aSet.has(t)) hits++;
  return (hits / Math.max(wToks.length, aSet.size)) * 0.85;
}

const ROLE_GROUP_COMPAT: Record<string, ReadonlySet<string>> = {
  PRIMARY_CTA: new Set(['PRIMARY_CTA', 'COMMIT_CTA', 'ACTION_BUTTON']),
  COMMIT_CTA: new Set(['COMMIT_CTA', 'PRIMARY_CTA', 'ACTION_BUTTON']),
  ACTION_BUTTON: new Set(['ACTION_BUTTON', 'PRIMARY_CTA', 'COMMIT_CTA', 'ICON_BUTTON', 'DISCLOSURE_TOGGLE']),
  ICON_BUTTON: new Set(['ICON_BUTTON', 'ACTION_BUTTON', 'OBSTACLE_EXIT', 'DISCLOSURE_TOGGLE']),
  DISCLOSURE_TOGGLE: new Set(['DISCLOSURE_TOGGLE', 'ACTION_BUTTON', 'ICON_BUTTON', 'TAB']),
  TAB: new Set(['TAB', 'NAV_LINK', 'ACTION_BUTTON', 'DISCLOSURE_TOGGLE']),
  SECONDARY_ACTION: new Set(['ACTION_BUTTON', 'ICON_BUTTON', 'INLINE_LINK', 'DISCLOSURE_TOGGLE', 'TAB']),
  NAV_LINK: new Set(['NAV_LINK', 'INLINE_LINK', 'BREADCRUMB', 'TAB', 'CARD_LINK', 'PAGINATION']),
  INLINE_LINK: new Set(['INLINE_LINK', 'NAV_LINK', 'CARD_LINK', 'BREADCRUMB', 'TAB']),
  CARD_LINK: new Set(['CARD_LINK', 'NAV_LINK', 'INLINE_LINK']),
  FORM_FIELD: new Set([
    'TEXT_INPUT', 'SEARCH_INPUT', 'PASSWORD_INPUT', 'NUMERIC_CURRENCY_INPUT',
    'DATE_TIME_INPUT', 'SELECT_DROPDOWN', 'COMBOBOX_ASYNC', 'CHECKBOX_SWITCH',
    'RADIO_OPTION', 'RANGE_SLIDER', 'STEPPER_CONTROL', 'FILE_UPLOAD',
  ]),
  ENTITY_METRIC: new Set(['METRIC_VALUE', 'PRICE_VALUE', 'RATING_BADGE', 'RESULT_COUNTER', 'TABLE_CELL']),
  OBSTACLE_EXIT: new Set(['OBSTACLE_EXIT', 'ACTION_BUTTON', 'ICON_BUTTON']),
};

/** Checks whether a Cyclade-1 `role40` label belongs to a `.webmcp` semantic `roleGroup`. */
export function matchesRoleGroup(role40: string, roleGroup: string): boolean {
  if (!roleGroup) return true;
  if (role40 === roleGroup) return true;
  const set = ROLE_GROUP_COMPAT[roleGroup];
  return set ? set.has(role40) : false;
}

function matchesRoleHint(atom: AtomeVisuel, roleHint: string): boolean {
  const r = roleHint.toLowerCase();
  const tag = atom.tag.toLowerCase();
  const ra = (atom.roleAttr || '').toLowerCase();
  const it = (atom.inputType || '').toLowerCase();
  if (ra === r) return true;
  if (r === 'button') return atom.isNativeButton || tag === 'button' || it === 'submit' || it === 'button';
  if (r === 'link') return atom.isNativeLink || tag === 'a';
  if (r === 'textbox' || r === 'input') return atom.isNativeInput || atom.isEditable || tag === 'textarea';
  if (r === 'searchbox') return it === 'search' || ra === 'searchbox' || atom.isNativeInput;
  if (r === 'checkbox' || r === 'switch') return it === 'checkbox' || ra === 'checkbox' || ra === 'switch';
  if (r === 'radio') return it === 'radio' || ra === 'radio';
  if (r === 'combobox' || r === 'select') return atom.isNativeSelect || ra === 'combobox' || ra === 'listbox';
  return false;
}

export function resolveSemanticAnchor(
  anchor: SemanticAnchor,
  world: CycladeWorld,
  opts: {
    minScore?: number;
    minMargin?: number;
    includeOccluded?: boolean;
    iconQueryVec256?: Float32Array | null;
  } = {},
): AnchorResolutionResult {
  const minScore = opts.minScore ?? 0.78;
  const minMargin = opts.minMargin ?? 0.15;
  const nodes = world.nodes;
  const n = nodes.length;
  const perc = world.perception;

  // Pré-indexer labels (`LABELS_CONTROL` + W3C + Gestalt spatial 2D) et en-têtes (`HEADS_GROUP`)
  const linkedLabels = new Map<number, string[]>();
  const linkedHeaders = new Map<number, string[]>();
  const pushMap = (m: Map<number, string[]>, k: number, v: string) => {
    let arr = m.get(k);
    if (!arr) { arr = []; m.set(k, arr); }
    if (!arr.includes(v)) arr.push(v);
  };

  for (const [dst, srcs] of world.edges.labeledBy.entries()) {
    for (const s of srcs) {
      const t = nodes[s]?.atom.texte.trim();
      if (t) pushMap(linkedLabels, dst, t);
    }
  }
  for (const [dst, srcs] of world.edges.headedBy.entries()) {
    for (const s of srcs) {
      const t = nodes[s]?.atom.texte.trim();
      if (t) pushMap(linkedHeaders, dst, t);
    }
  }
  for (const e of world.retina.graphe.aretes) {
    if (e.type === TypeArete.VISUAL_HEAD) {
      const t = nodes[e.src]?.atom.texte.trim();
      if (t) pushMap(linkedHeaders, e.dst, t);
    }
  }

  // Repli géométrique Gestalt 2D pour champs React/Tailwind sans `<label for>` (`<div><span>Label</span><input/></div>`)
  for (let i = 0; i < n; i++) {
    const a = nodes[i].atom;
    if (!a || a.occluded) continue;
    const isCtrl = a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable || a.tag === 'TEXTAREA';
    if (!isCtrl || a.texte.trim().length > 0 || (linkedLabels.get(i)?.length ?? 0) > 0) continue;
    let bestLbl = '';
    let bestDist = Infinity;
    const [ax, ay, aw, ah] = a.docRect;
    const acy = ay + ah * 0.5;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const b = nodes[j].atom;
      if (!b || b.occluded || b.isNativeInput || b.isNativeButton || b.isNativeSelect || b.isNativeLink) continue;
      const txt = b.texte.trim();
      if (txt.length < 2 || txt.length > 80) continue;
      const [bx, by, bw, bh] = b.docRect;
      const bcy = by + bh * 0.5;
      const gapAbove = ay - (by + bh);
      if (gapAbove >= -4 && gapAbove <= 42 && bx < ax + aw && bx + bw > ax - 24) {
        const dist = Math.max(0, gapAbove) + Math.abs(bx - ax) * 0.35;
        if (dist < bestDist) { bestDist = dist; bestLbl = txt; }
      }
      const gapLeft = ax - (bx + bw);
      if (gapLeft >= -4 && gapLeft <= 160 && Math.abs(bcy - acy) <= Math.max(22, ah * 0.8)) {
        const dist = Math.max(0, gapLeft) * 0.5 + Math.abs(bcy - acy) * 1.5;
        if (dist < bestDist) { bestDist = dist; bestLbl = txt; }
      }
    }
    if (bestLbl) pushMap(linkedLabels, i, bestLbl);
  }

  const hasAnchorVec = Boolean(anchor.anchor128 && anchor.anchor128.length === 128);
  const queryVec = hasAnchorVec ? Float32Array.from(anchor.anchor128!) : null;
  const labelTerms = [anchor.label, ...(anchor.aliases ?? [])].filter((s) => Boolean(s && s.trim()));
  const wantSection = anchor.section ? fold(anchor.section) : '';
  const wantZone = anchor.zoneHint ? anchor.zoneHint.toLowerCase() : '';
  const relSpec = anchor.relativeTo;
  const relPatterns = relSpec?.containsText
    ? relSpec.containsText.split('|').map((p) => fold(p)).filter(Boolean)
    : [];
  const relDynamic = relSpec?.containsDynamic ? fold(relSpec.containsDynamic) : '';
  const hasRelative = Boolean(relSpec && (relPatterns.length > 0 || relDynamic));

  const candidates: AnchorCandidateScore[] = [];

  for (let i = 0; i < n; i++) {
    const nd = nodes[i];
    const a = nd.atom;
    if (!a || a.tag.startsWith('::')) continue;
    if (a.occluded && !opts.includeOccluded) continue;
    if (a.vpRect[2] < 3 || a.vpRect[3] < 3) continue;

    const r40 = nd.role40;
    const r40Conf = nd.roleConf;
    const c8 = nd.causal8;
    const regName = nd.region8;

    let anchor128Cos: number | null = null;
    if (queryVec && i < perc.numNodes) {
      anchor128Cos = Math.max(0, cosineAnchor128(queryVec, 0, perc.anchor128, i * 128));
    }

    const nodeTexts = [
      a.texte,
      a.placeholder,
      a.ariaValuetext,
      a.domName,
      ...(linkedLabels.get(i) ?? []),
    ].filter((s): s is string => Boolean(s && s.trim()));

    let labelScore = 0;
    for (const want of labelTerms) {
      for (const cand of nodeTexts) {
        const s = textSimilarity(want, cand);
        if (s > labelScore) labelScore = s;
      }
    }
    if (
      labelScore < 0.35 &&
      opts.iconQueryVec256 &&
      i < perc.numNodes &&
      (r40 === 'ICON_BUTTON' || r40 === 'OBSTACLE_EXIT' || (nodeTexts.length === 0 && nd.interactive))
    ) {
      const iconSim = Math.max(0, cosineVec(opts.iconQueryVec256, 0, perc.iconAlign256, i * 256, 256));
      if (iconSim > 0.25) {
        const mapped = Math.min(0.95, 0.45 + ((iconSim - 0.25) / 0.60) * 0.50);
        if (mapped > labelScore) labelScore = mapped;
      }
    }

    let roleScore = 0;
    let roleChecks = 0;
    if (anchor.role40) {
      roleChecks++;
      if (r40 === anchor.role40) roleScore += 1.0;
      else if (ROLE_GROUP_COMPAT[anchor.role40]?.has(r40)) roleScore += 0.78;
      else if (ROLE_GROUP_COMPAT.FORM_FIELD.has(anchor.role40) && ROLE_GROUP_COMPAT.FORM_FIELD.has(r40)) roleScore += 0.85;
      else if (anchor.role40.endsWith('_INPUT') && r40.endsWith('_INPUT')) roleScore += 0.80;
    } else if (anchor.roleGroup) {
      roleChecks++;
      const compat = ROLE_GROUP_COMPAT[anchor.roleGroup];
      if (r40 === anchor.roleGroup) roleScore += 1.0;
      else if (compat?.has(r40)) roleScore += 0.92;
    }
    if (anchor.roleHint) {
      roleChecks++;
      if (matchesRoleHint(a, anchor.roleHint)) roleScore += 1.0;
    }
    if (anchor.inputKind) {
      roleChecks++;
      const it = (a.inputType || '').toLowerCase();
      if (it === anchor.inputKind.toLowerCase()) roleScore += 1.0;
      else if (anchor.inputKind === 'currency' && (r40 === 'NUMERIC_CURRENCY_INPUT' || it === 'number' || it === 'text')) roleScore += 0.8;
      else if (anchor.inputKind === 'search' && (r40 === 'SEARCH_INPUT' || it === 'search' || it === 'text')) roleScore += 0.85;
    }
    const normRoleScore = roleChecks > 0 ? roleScore / roleChecks : 0.6;

    let sectionScore = 0.5;
    if (wantSection) {
      const hdrs = [...(linkedHeaders.get(i) ?? [])];
      const p2d = nd.parent2d;
      if (p2d >= 0 && p2d < n && nodes[p2d]?.atom.texte.trim()) hdrs.push(nodes[p2d].atom.texte.trim());
      let bestH = 0;
      for (const h of hdrs) bestH = Math.max(bestH, textSimilarity(wantSection, h));
      sectionScore = bestH;
    } else if (wantZone) {
      const rLow = regName.toLowerCase();
      sectionScore =
        (wantZone === 'nav' && (rLow === 'top_bar' || rLow === 'left_rail')) ||
        (wantZone === 'overlay' && (rLow === 'overlay' || rLow === 'popover' || a.zPlane >= 1)) ||
        rLow.includes(wantZone)
          ? 1.0
          : 0.25;
    }

    let relativeScore = 0;
    if (hasRelative) {
      const peers = world.edges.sameEntity.get(i) ?? [];
      const peerTexts: string[] = peers.map((pi) => nodes[pi]?.atom.texte || '').filter(Boolean);
      for (let j = 0; j < n; j++) {
        if (j === i || nodes[j].atom.occluded) continue;
        const dy = Math.abs(
          nodes[j].atom.vpRect[1] + nodes[j].atom.vpRect[3] * 0.5 - (a.vpRect[1] + a.vpRect[3] * 0.5),
        );
        if (dy <= Math.max(36, a.vpRect[3] * 1.4) && nodes[j].atom.texte) {
          peerTexts.push(nodes[j].atom.texte);
        }
      }
      const joined = fold(peerTexts.join(' '));
      const patOk = relPatterns.length === 0 || relPatterns.some((p) => joined.includes(p));
      const dynOk = !relDynamic || joined.includes(relDynamic);
      if (patOk && dynOk) relativeScore = 1.0;
      else if (patOk || dynOk) relativeScore = 0.45;
    }

    let causalScore = 0.5;
    if (anchor.causalEffect) {
      if (c8 === anchor.causalEffect) {
        causalScore = 1.0;
      } else if (c8 === 'COMMIT_ACTION' || anchor.causalEffect === 'COMMIT_ACTION') {
        causalScore = 0.15;
      } else if (ROLE_GROUP_COMPAT.FORM_FIELD.has(r40) || (anchor.role40 && ROLE_GROUP_COMPAT.FORM_FIELD.has(anchor.role40))) {
        // Form controls frequently shift causal8 between NO_EFFECT/MUTATE_IN_PAGE across SPA layouts
        causalScore = 0.55;
      } else {
        causalScore = 0.25;
      }
    }
    let attrBonus = 0;
    if (anchor.stableAttrHint) {
      const [k, v] = anchor.stableAttrHint.split('=').map((s) => s.trim().toLowerCase());
      if (k === 'name' && v && (a.domName || '').toLowerCase() === v) attrBonus = 0.08;
      else if (k === 'type' && v && (a.inputType || '').toLowerCase() === v) attrBonus = 0.06;
    }

    // Fusion complémentaire multi-évidence (`sJoint` / `sSemanticRescue` / `sEmbedRescue`)
    const sNoEmbed = hasRelative
      ? 0.32 * labelScore + 0.24 * normRoleScore + 0.24 * relativeScore + 0.10 * sectionScore + 0.10 * causalScore + attrBonus
      : 0.42 * labelScore + 0.30 * normRoleScore + 0.14 * sectionScore + 0.14 * causalScore + attrBonus;

    let score: number;
    if (anchor128Cos !== null) {
      const sJoint = hasRelative
        ? 0.35 * anchor128Cos + 0.22 * labelScore + 0.16 * normRoleScore + 0.17 * relativeScore + 0.05 * sectionScore + 0.05 * causalScore + attrBonus
        : 0.42 * anchor128Cos + 0.26 * labelScore + 0.18 * normRoleScore + 0.07 * sectionScore + 0.07 * causalScore + attrBonus;
      const relOk = !hasRelative || relativeScore >= 0.85;
      const sSemanticRescue =
        labelScore >= 0.85 && normRoleScore >= 0.85 && relOk
          ? sNoEmbed * (anchor128Cos >= 0.20 ? 0.98 : 0.94)
          : 0;
      const sEmbedRescue =
        anchor128Cos >= 0.72 && normRoleScore >= 0.80 && relOk
          ? 0.62 * anchor128Cos + 0.24 * normRoleScore + 0.14 * causalScore + attrBonus
          : 0;
      score = Math.max(sJoint, sSemanticRescue, sEmbedRescue);
    } else {
      score = sNoEmbed;
    }
    score = Math.min(1.0, score * (0.94 + 0.06 * Math.min(1, r40Conf)));

    if (score >= 0.25) {
      candidates.push({
        nodeIdx: i,
        score: Math.round(score * 10000) / 10000,
        anchor128Cos: anchor128Cos !== null ? Math.round(anchor128Cos * 10000) / 10000 : null,
        labelScore: Math.round(labelScore * 1000) / 1000,
        roleScore: Math.round(normRoleScore * 1000) / 1000,
        sectionScore: Math.round(sectionScore * 1000) / 1000,
        relativeScore: Math.round(relativeScore * 1000) / 1000,
        causalScore: Math.round(causalScore * 1000) / 1000,
        text: (a.texte || a.placeholder || a.domName || '').slice(0, 80),
        role40: r40,
        causal8: c8,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates[0];
  const second = candidates[1];
  const topScore = top?.score ?? 0;
  const secondScore = second?.score ?? 0;
  const margin = top ? topScore - secondScore : 0;

  const resolved =
    Boolean(top) &&
    topScore >= minScore &&
    (margin >= minMargin || (!second && topScore >= minScore) || (topScore >= 0.94 && margin >= 0.06));

  if (resolved && top) {
    return {
      resolved: true,
      nodeIdx: top.nodeIdx,
      atom: nodes[top.nodeIdx]?.atom ?? null,
      score: topScore,
      secondScore,
      margin: Math.round(margin * 10000) / 10000,
      candidates: candidates.slice(0, 5),
    };
  }

  const reason = !top
    ? `No candidate found for anchor "${anchor.label}"`
    : topScore < minScore
      ? `Insufficient confidence (${topScore.toFixed(3)} < ${minScore}) for "${anchor.label}"`
      : `Ambiguity detected (margin ${margin.toFixed(3)} < ${minMargin} between @${top.nodeIdx} and @${second?.nodeIdx}) — refused to guess`;

  return {
    resolved: false,
    nodeIdx: -1,
    atom: null,
    score: topScore,
    secondScore,
    margin: Math.round(margin * 10000) / 10000,
    candidates: candidates.slice(0, 5),
    healRequest: {
      reason,
      anchor,
      topCandidates: candidates.slice(0, 5).map((c) => ({
        handle: `@${c.nodeIdx}`,
        score: c.score,
        role40: c.role40,
        causal8: c.causal8,
        text: c.text,
        label: (linkedLabels.get(c.nodeIdx) ?? [])[0] ?? '',
      })),
    },
  };
}

/** Construit une `SemanticAnchor` riche (incluant `anchor128` 128-D) depuis un nœud live `CycladeWorld`. */
export function buildSemanticAnchorFromNode(
  world: CycladeWorld,
  nodeIdx: number,
  extra?: { aliases?: string[]; relativeTo?: SemanticAnchor['relativeTo'] },
): SemanticAnchor {
  const nd = world.nodes[nodeIdx];
  const a = nd?.atom;

  let role40: string = nd?.role40 ?? 'ACTION_BUTTON';
  const causalEffect: string = nd?.causal8 ?? 'NO_EFFECT';
  let anchor128: number[] | undefined;
  let iconAlign256: number[] | undefined;

  if (nd && nd.anchor128.length === 128) {
    let norm2 = 0;
    for (let d = 0; d < 128; d++) norm2 += nd.anchor128[d] * nd.anchor128[d];
    const inv = norm2 > 1e-12 ? 1 / Math.sqrt(norm2) : 0;
    if (inv > 0) {
      anchor128 = new Array(128);
      for (let d = 0; d < 128; d++) anchor128[d] = Math.round(nd.anchor128[d] * inv * 10000) / 10000;
    }
  }
  const iconBuf = world.perception?.iconAlign256;
  if (
    nd &&
    iconBuf &&
    iconBuf.length >= (nodeIdx + 1) * 256 &&
    (role40 === 'ICON_BUTTON' || role40 === 'OBSTACLE_EXIT' || (!a?.texte.trim() && nd.interactive))
  ) {
    const base = nodeIdx * 256;
    let norm2 = 0;
    for (let d = 0; d < 256; d++) norm2 += iconBuf[base + d] * iconBuf[base + d];
    const inv = norm2 > 1e-12 ? 1 / Math.sqrt(norm2) : 0;
    if (inv > 0) {
      iconAlign256 = new Array(256);
      for (let d = 0; d < 256; d++) iconAlign256[d] = Math.round(iconBuf[base + d] * inv * 10000) / 10000;
    }
  }

  // Assainissement physique du rôle DOM : ne jamais graver un rôle impossible sur un contrôle natif
  if (a?.isNativeInput && !ROLE_GROUP_COMPAT.FORM_FIELD.has(role40)) {
    const it = (a.inputType || '').toLowerCase();
    role40 = it === 'password' ? 'PASSWORD_INPUT' : it === 'search' ? 'SEARCH_INPUT' : it === 'number' ? 'NUMERIC_CURRENCY_INPUT' : 'TEXT_INPUT';
  } else if (a?.isNativeSelect && role40 !== 'SELECT_DROPDOWN' && role40 !== 'COMBOBOX_ASYNC') {
    role40 = 'SELECT_DROPDOWN';
  } else if (a?.isNativeCheckRadio && role40 !== 'CHECKBOX_SWITCH' && role40 !== 'RADIO_OPTION') {
    role40 = (a.inputType || '').toLowerCase() === 'radio' ? 'RADIO_OPTION' : 'CHECKBOX_SWITCH';
  } else if (
    a?.isNativeButton &&
    !ROLE_GROUP_COMPAT.PRIMARY_CTA.has(role40) &&
    !ROLE_GROUP_COMPAT.SECONDARY_ACTION.has(role40) &&
    role40 !== 'OBSTACLE_EXIT'
  ) {
    role40 = 'ACTION_BUTTON';
  }

  const label = (world.labelOf(nodeIdx) || a?.domName || a?.tag || 'control').replace(/\s+/g, ' ').trim().slice(0, 100);
  const roleHint = a?.roleAttr
    ? a.roleAttr.toLowerCase()
    : a?.isNativeButton
      ? 'button'
      : a?.isNativeLink
        ? 'link'
        : a?.isNativeSelect
          ? 'select'
          : a?.isNativeCheckRadio
            ? a.inputType || 'checkbox'
            : a?.isNativeInput || a?.isEditable
              ? 'textbox'
              : undefined;

  const stableAttrHint = a?.domName
    ? `name=${a.domName}`
    : a?.inputType && a.isNativeInput
      ? `type=${a.inputType}`
      : undefined;

  return {
    role40,
    label,
    ...(extra?.aliases?.length ? { aliases: extra.aliases } : {}),
    ...(roleHint ? { roleHint } : {}),
    ...(a?.inputType && a.isNativeInput ? { inputKind: a.inputType } : {}),
    ...(causalEffect !== 'NO_EFFECT' ? { causalEffect } : {}),
    ...(extra?.relativeTo ? { relativeTo: extra.relativeTo } : {}),
    ...(stableAttrHint ? { stableAttrHint } : {}),
    ...(anchor128 ? { anchor128 } : {}),
    ...(iconAlign256 ? { iconAlign256 } : {}),
  };
}
