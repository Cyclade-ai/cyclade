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
import { CYCLADE1_ROLE40_NAMES, cosineAnchor128, cosineVec } from '../brain/cyclade1';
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

const LABEL_STOP_WORDS = new Set([
  'de', 'du', 'des', 'la', 'le', 'les', 'un', 'une', 'et', 'ou', 'en', 'au', 'aux', 'par', 'pour', 'sur',
  'of', 'the', 'to', 'for', 'in', 'on', 'at', 'by', 'or', 'and', 'a', 'an', 'your', 'votre', 'mon', 'ma',
  'gare', 'station', 'field', 'champ', 'input', 'select',
]);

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
  const aToks = a.split(' ').filter((t) => t.length >= 2);
  const aSet = new Set(aToks);
  if (wToks.length === 0 || aSet.size === 0) return 0;
  // Weight distinctive content tokens higher than shared generic prefixes ("gare", "de", "the") so
  // sibling labels like "Gare de départ" vs "Gare d'arrivée" never score falsely high.
  let weightedHits = 0;
  let weightedTotal = 0;
  let distinctiveHits = 0;
  let distinctiveWant = 0;
  const allToks = new Set([...wToks, ...aToks]);
  for (const t of allToks) {
    const isStop = LABEL_STOP_WORDS.has(t);
    const weight = isStop ? 0.25 : 1.0;
    const inW = wToks.includes(t);
    const inA = aSet.has(t);
    if (inW && !isStop) distinctiveWant++;
    if (inW && inA) {
      weightedHits += weight;
      if (!isStop) distinctiveHits++;
    }
    weightedTotal += weight;
  }
  if (distinctiveWant > 0 && distinctiveHits === 0) {
    // Only generic stop words overlapped (e.g. "gare de" in "Gare de départ" vs "Gare d'arrivée")
    return Math.min(0.22, (weightedHits / Math.max(1, weightedTotal)) * 0.5);
  }
  return (weightedHits / Math.max(1, weightedTotal)) * 0.85;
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

/** Valid semantic `roleGroup` keys accepted by `.webmcp` anchors and extractors. */
export const VALID_WEBMCP_ROLE_GROUPS: ReadonlySet<string> = new Set(Object.keys(ROLE_GROUP_COMPAT));

/** Complete set of valid Cyclade-1 `role40` names and `.webmcp` `roleGroup` names accepted in `extractRoles`. */
export const VALID_WEBMCP_EXTRACT_ROLES: ReadonlySet<string> = new Set([
  ...CYCLADE1_ROLE40_NAMES,
  ...Object.keys(ROLE_GROUP_COMPAT),
]);

/** Checks whether a Cyclade-1 `role40` label belongs to a `.webmcp` semantic `roleGroup`. */
export function matchesRoleGroup(role40: string, roleGroup: string): boolean {
  if (!roleGroup) return true;
  if (role40 === roleGroup) return true;
  const set = ROLE_GROUP_COMPAT[roleGroup];
  return set ? set.has(role40) : false;
}

/**
 * Strict role-group matcher for declarative extraction (`extract` steps):
 * keeps `CARD_LINK` strictly scoped to `CARD_LINK` so header/footer `NAV_LINK`/`INLINE_LINK` menu links
 * NEVER leak into card collections, while preserving true multi-role groups like `ENTITY_METRIC` & `FORM_FIELD`.
 */
export function matchesExtractRoleGroup(role40: string, roleGroup: string): boolean {
  if (!roleGroup) return true;
  if (role40 === roleGroup) return true;
  if (roleGroup === 'CARD_LINK') return false;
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

function roleBucketKey(role40: string): string {
  if (ROLE_GROUP_COMPAT.FORM_FIELD.has(role40)) {
    if (role40 === 'CHECKBOX_SWITCH' || role40 === 'RADIO_OPTION') return 'CHECK_RADIO';
    if (role40 === 'SELECT_DROPDOWN') return 'SELECT';
    if (role40 === 'RANGE_SLIDER') return 'SLIDER';
    return 'TEXT_FIELD';
  }
  if (ROLE_GROUP_COMPAT.PRIMARY_CTA.has(role40)) return 'BUTTON';
  return role40;
}

/** Computes reading-order sibling ordinal `(index, count)` among visible same-bucket controls in the same container/region. */
function computeSiblingOrdinals(world: CycladeWorld): Map<number, { index: number; count: number }> {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < world.nodes.length; i++) {
    const nd = world.nodes[i];
    const a = nd?.atom;
    if (!a || a.occluded || a.tag.startsWith('::')) continue;
    if (!nd.interactive && !ROLE_GROUP_COMPAT.FORM_FIELD.has(nd.role40)) continue;
    const containerKey = a.boiteParente >= 0 ? `box:${a.boiteParente}` : `reg:${nd.region8}:z:${a.zPlane}`;
    const key = `${containerKey}|${roleBucketKey(nd.role40)}`;
    let arr = groups.get(key);
    if (!arr) {
      arr = [];
      groups.set(key, arr);
    }
    arr.push(i);
  }
  const out = new Map<number, { index: number; count: number }>();
  for (const idxs of groups.values()) {
    if (idxs.length < 2) continue;
    idxs.sort((aIdx, bIdx) => {
      const ra = world.nodes[aIdx].atom.docRect;
      const rb = world.nodes[bIdx].atom.docRect;
      const rowDiff = Math.floor(ra[1] / 24) - Math.floor(rb[1] / 24);
      if (rowDiff !== 0) return rowDiff;
      return ra[0] - rb[0];
    });
    for (let pos = 0; pos < idxs.length; pos++) {
      out.set(idxs[pos], { index: pos, count: idxs.length });
    }
  }
  return out;
}

const SHORT_NUMERIC_RE = /^\d{1,2}$/;
const CALENDAR_DAY_RE = /^(?:0?[1-9]|[12]\d|3[01])$/;
const NUMERIC_UNIT_SUFFIX_RE = /(?:€|\$|£|¥|\b(?:eur|usd|gbp|km|mi|min|hrs?|results?|resultats?|avis|reviews?|stars?|etoiles?)\b|%)/i;
const BARE_NUMBER_OR_CURRENCY_RE = /^[€$£¥+-]?\s*\d+(?:[.,]\d+)?\s*[€$£¥%]?$/;

/** Orders two calendar day cells across a multi-month datepicker so Month 1 precedes Month 2 (both side-by-side AND stacked). */
function compareCalendarMonthOrder(
  ra: readonly [number, number, number, number],
  rb: readonly [number, number, number, number],
): number {
  const dx = Math.abs(ra[0] - rb[0]);
  const dy = Math.abs(ra[1] - rb[1]);
  // Side-by-side 2-month layout (e.g. Month 1 left column vs Month 2 right column): left month always comes first,
  // even when Month 2's day 22 sits one row higher than Month 1's day 22!
  if (dx >= 160 && dy <= 120) return ra[0] - rb[0];
  const rowDiff = Math.floor(ra[1] / 24) - Math.floor(rb[1] / 24);
  return rowDiff !== 0 ? rowDiff : ra[0] - rb[0];
}

/** Detects a rendered calendar datepicker grid on the same `zPlane` (`>= 14` distinct interactive day numbers `1..31`). */
function isCalendarDayGridPlane(world: CycladeWorld, zPlane: number): boolean {
  const distinctDays = new Set<string>();
  for (const nd of world.nodes) {
    const a = nd.atom;
    if (!a || a.occluded || a.opticallyInvisible) continue;
    if (a.zPlane !== zPlane) continue;
    const ra = (a.roleAttr || '').toLowerCase();
    const isDayClickable = Boolean(
      nd.interactive || a.isNativeButton || ra === 'gridcell' || ra === 'button' || a.cursorPointer || a.isClickable,
    );
    if (!isDayClickable) continue;
    const t = a.texte.trim();
    if (CALENDAR_DAY_RE.test(t)) {
      distinctDays.add(t);
      if (distinctDays.size >= 14) return true;
    }
  }
  return false;
}

/** Shared Gestalt 2D spatial label finder (above or left of a control), strictly excluding H1/H2 page headings. */
function findSpatialFieldLabel(
  world: CycladeWorld,
  nodeIdx: number,
  excludeFolded?: string,
): { text: string; isFieldLabelRole: boolean } | null {
  const nodes = world.nodes;
  const a = nodes[nodeIdx]?.atom;
  if (!a || a.occluded) return null;
  let bestLbl = '';
  let bestIsFieldRole = false;
  let bestDist = Infinity;
  const [ax, ay, aw, ah] = a.docRect;
  const acy = ay + ah * 0.5;
  for (let j = 0; j < nodes.length; j++) {
    if (j === nodeIdx) continue;
    const nj = nodes[j];
    const b = nj.atom;
    if (
      !b ||
      b.occluded ||
      b.opticallyInvisible ||
      b.isNativeInput ||
      b.isNativeButton ||
      b.isNativeSelect ||
      b.isNativeLink
    ) {
      continue;
    }
    // Never let an enclosing page H1/H2 heading masquerade as an input field label
    if (/^H[12]$/.test(b.tag) || nj.role40 === 'HEADING_MAIN') continue;
    const txt = b.texte.trim();
    if (txt.length < 2 || txt.length > 80) continue;
    if (excludeFolded && fold(txt) === excludeFolded) continue;
    const isFieldRole = b.tag === 'LABEL' || nj.role40 === 'FIELD_LABEL';
    if (!isFieldRole && BARE_NUMBER_OR_CURRENCY_RE.test(txt)) continue;
    const [bx, by, bw, bh] = b.docRect;
    const bcy = by + bh * 0.5;
    const crossBoxPenalty = a.boiteParente >= 0 && b.boiteParente >= 0 && a.boiteParente !== b.boiteParente ? 60 : 0;
    const gapAbove = ay - (by + bh);
    if (gapAbove >= -4 && gapAbove <= 42 && bx < ax + aw && bx + bw > ax - 24) {
      const dist = Math.max(0, gapAbove) + Math.abs(bx - ax) * 0.35 + crossBoxPenalty - (isFieldRole ? 8 : 0);
      if (dist < bestDist) {
        bestDist = dist;
        bestLbl = txt;
        bestIsFieldRole = isFieldRole;
      }
    }
    const gapLeft = ax - (bx + bw);
    if (gapLeft >= -4 && gapLeft <= 160 && Math.abs(bcy - acy) <= Math.max(22, ah * 0.8)) {
      const dist = Math.max(0, gapLeft) * 0.5 + Math.abs(bcy - acy) * 1.5 + crossBoxPenalty - (isFieldRole ? 8 : 0);
      if (dist < bestDist) {
        bestDist = dist;
        bestLbl = txt;
        bestIsFieldRole = isFieldRole;
      }
    }
  }
  return bestLbl ? { text: bestLbl, isFieldLabelRole: bestIsFieldRole } : null;
}

function scoreDynamicTextMatch(wantRaw: string, actualRaw: string, isShortNum: boolean): number {
  const w = fold(wantRaw);
  const a = fold(actualRaw);
  if (!w || !a) return 0;
  if (w === a) return 1.0;
  if (isShortNum) {
    // For short numeric tokens (e.g. calendar day "23" / "25"), NEVER match prices ("25 €") or counts ("25 km")!
    if (NUMERIC_UNIT_SUFFIX_RE.test(actualRaw)) return 0;
    const padded = ` ${a} `;
    if (padded.includes(` ${w} `) && a.length <= 28) return 0.90;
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

function resolveDynamicAnchor(
  anchor: SemanticAnchor,
  world: CycladeWorld,
  mode: 'dynamic_option' | 'dynamic_text',
  opts: {
    minScore?: number;
    minMargin?: number;
    includeOccluded?: boolean;
    lastFocusRect?: readonly [number, number, number, number] | null;
  },
  linkedLabels: Map<number, string[]>,
): AnchorResolutionResult {
  const minScore = Math.min(opts.minScore ?? 0.78, 0.72);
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
  for (let i = 0; i < nodes.length; i++) {
    const nd = nodes[i];
    const a = nd.atom;
    if (!a || a.tag.startsWith('::')) continue;
    if (a.occluded && !opts.includeOccluded) continue;
    if (a.vpRect[2] < 3 || a.vpRect[3] < 3) continue;

    // Strictly exclude text-entry input boxes so clicking "Marseille" NEVER clicks the <input value="Marseille"> itself!
    const isTextEntryInput =
      (a.isNativeInput && !/^(?:button|submit|reset)$/i.test(a.inputType || '')) ||
      a.tag === 'TEXTAREA' ||
      (a.isEditable && !a.isNativeButton);
    if (isTextEntryInput) continue;

    const ra = (a.roleAttr || '').toLowerCase();
    const isOptionRole =
      /^(?:option|menuitem|menuitemradio|gridcell|listitem|treeitem|tab)$/.test(ra) ||
      nd.role40 === 'FILTER_OPTION';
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

    const inOverlay = a.zPlane >= 1 || nd.region8 === 'OVERLAY' || nd.region8 === 'POPOVER';
    const wasRevealed = nd.delta8 === 'NODE_REVEALED';
    let nearLastFocus = false;
    if (focusRect) {
      const focusBottom = focusRect[1] + focusRect[3];
      const belowGap = a.docRect[1] - focusBottom;
      const horizOverlap = a.docRect[0] < focusRect[0] + focusRect[2] + 160 && a.docRect[0] + a.docRect[2] > focusRect[0] - 80;
      nearLastFocus = belowGap >= -12 && belowGap <= 460 && horizOverlap;
    }
    const isTier1 = inOverlay || isOptionRole || wasRevealed || nearLastFocus;

    let anchor128Cos: number | null = null;
    if (queryVec && i < perc.numNodes) {
      anchor128Cos = Math.max(0, cosineAnchor128(queryVec, 0, perc.anchor128, i * 128));
    }
    const roleCompat =
      !anchor.role40 ||
      nd.role40 === anchor.role40 ||
      Boolean(ROLE_GROUP_COMPAT[anchor.role40]?.has(nd.role40)) ||
      isOptionRole;

    const score = Math.min(
      1.0,
      0.82 * dynTextScore +
        (isTier1 ? 0.12 : 0) +
        (roleCompat ? 0.03 : 0) +
        (anchor128Cos !== null ? 0.03 * anchor128Cos : 0),
    );

    allCands.push({
      nodeIdx: i,
      score: Math.round(score * 10000) / 10000,
      anchor128Cos: anchor128Cos !== null ? Math.round(anchor128Cos * 10000) / 10000 : null,
      labelScore: Math.round(dynTextScore * 1000) / 1000,
      roleScore: roleCompat ? 1 : 0.5,
      sectionScore: inOverlay ? 1 : 0.5,
      relativeScore: 0,
      causalScore: 1,
      text: (a.texte || a.ariaValuetext || '').slice(0, 80),
      role40: nd.role40,
      causal8: nd.causal8,
      isTier1,
      inOverlay,
      docY: a.docRect[1],
      docX: a.docRect[0],
    });
  }

  // Prefer Tier-1 (active overlay / option / revealed / below-focus) pool whenever any Tier-1 match exists
  const tier1Pool = allCands.filter((c) => c.isTier1);
  const pool = tier1Pool.length > 0 ? tier1Pool : allCands;
  const isDynCalendar =
    isShortNum &&
    CALENDAR_DAY_RE.test(primaryFold) &&
    pool.length >= 2 &&
    isCalendarDayGridPlane(world, nodes[pool[0].nodeIdx].atom.zPlane);
  pool.sort((a, b) => {
    if (Math.abs(b.score - a.score) >= 0.03) return b.score - a.score;
    if (isDynCalendar) {
      return compareCalendarMonthOrder(nodes[a.nodeIdx].atom.docRect, nodes[b.nodeIdx].atom.docRect);
    }
    const rowDiff = Math.floor(a.docY / 16) - Math.floor(b.docY / 16);
    if (rowDiff !== 0) return rowDiff;
    return a.docX - b.docX;
  });

  const top = pool[0];
  const second = pool[1];
  const topScore = top?.score ?? 0;
  const secondScore = second?.score ?? 0;
  const margin = top ? topScore - secondScore : 0;
  const preferFirst = anchor.preferFirstMatch ?? (mode === 'dynamic_option');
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
      (top.isTier1 && !second.isTier1) ||
      (isShortNum && top.inOverlay && topScore >= 0.88) ||
      (isCalendarGridMatch && topScore >= 0.85));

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

  return {
    resolved: false,
    nodeIdx: -1,
    atom: null,
    score: topScore,
    secondScore,
    margin: Math.round(margin * 10000) / 10000,
    candidates: pool.slice(0, 5),
    healRequest: {
      reason,
      anchor,
      topCandidates: pool.slice(0, 5).map((c) => {
        const cAtom = nodes[c.nodeIdx]?.atom;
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
      }),
    },
  };
}

export function resolveSemanticAnchor(
  anchor: SemanticAnchor,
  world: CycladeWorld,
  opts: {
    minScore?: number;
    minMargin?: number;
    includeOccluded?: boolean;
    iconQueryVec256?: Float32Array | null;
    /** Set `true` by `replay.ts` when `anchor.label` was interpolated from `{{input.*}}`. */
    isTemplatedLabel?: boolean;
    /** Document rect of the last focused/filled control (for scoping inline dropdown options). */
    lastFocusRect?: readonly [number, number, number, number] | null;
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
  // Note: allow inputs even when already pre-filled (`a.texte` populated) so adjacent visible labels are still bound,
  // while NEVER overwriting an explicit `aria-label` or picking enclosing H1/H2 page headings!
  for (let i = 0; i < n; i++) {
    const a = nodes[i].atom;
    if (!a || a.occluded) continue;
    const isCtrl = a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable || a.tag === 'TEXTAREA';
    if (!isCtrl || (linkedLabels.get(i)?.length ?? 0) > 0) continue;
    if (a.ariaLabelOnly && a.texte.trim().length > 0) continue;
    if (!a.isNativeInput && a.texte.trim().length > 0) continue;
    const spatial = findSpatialFieldLabel(world, i);
    if (spatial) pushMap(linkedLabels, i, spatial.text);
  }

  // First-class dynamic autocomplete option / calendar / templated text resolution
  const effectiveMode: 'semantic' | 'dynamic_option' | 'dynamic_text' =
    anchor.matchMode ??
    (opts.isTemplatedLabel
      ? anchor.zoneHint === 'overlay' || anchor.roleHint === 'option'
        ? 'dynamic_option'
        : 'dynamic_text'
      : 'semantic');
  if (effectiveMode === 'dynamic_option' || effectiveMode === 'dynamic_text') {
    return resolveDynamicAnchor(anchor, world, effectiveMode, opts, linkedLabels);
  }

  const siblingOrdinals = computeSiblingOrdinals(world);
  const hasAnchorVec = Boolean(anchor.anchor128 && anchor.anchor128.length === 128);
  const queryVec = hasAnchorVec ? Float32Array.from(anchor.anchor128!) : null;
  const labelTerms = [anchor.label, ...(anchor.aliases ?? [])].filter((s) => Boolean(s && s.trim()));
  const wantSection = anchor.section ? fold(anchor.section) : '';
  const wantZone = anchor.zoneHint ? anchor.zoneHint.toLowerCase() : '';
  const wantPlaceholder = anchor.placeholderHint ? anchor.placeholderHint.trim() : '';
  const relSpec = anchor.relativeTo;
  const relPatterns = relSpec?.containsText
    ? relSpec.containsText.split('|').map((p) => fold(p)).filter(Boolean)
    : [];
  const relDynamic = relSpec?.containsDynamic ? fold(relSpec.containsDynamic) : '';
  const hasRelative = Boolean(relSpec && (relPatterns.length > 0 || relDynamic));

  const parsedStableAttr = anchor.stableAttrHint
    ? (() => {
        const eq = anchor.stableAttrHint.indexOf('=');
        if (eq <= 0) return null;
        return {
          k: anchor.stableAttrHint.slice(0, eq).trim().toLowerCase(),
          v: anchor.stableAttrHint.slice(eq + 1).trim().toLowerCase(),
        };
      })()
    : null;

  interface RawFeature {
    nodeIdx: number;
    anchor128Cos: number | null;
    labelScore: number;
    hasOwnText: boolean;
    placeholderScore: number;
    hasOwnPlaceholder: boolean;
    normRoleScore: number;
    sectionScore: number;
    hasOwnSection: boolean;
    isOverlayZone: boolean;
    isAdjacentMainRailDrift: boolean;
    relativeScore: number;
    causalScore: number;
    attrBonus: number;
    attrMatched: boolean;
    hasOwnDomName: boolean;
    siblingMatched: boolean;
    siblingMismatched: boolean;
    r40Conf: number;
    text: string;
    role40: string;
    causal8: string;
  }

  const rawFeatures: RawFeature[] = [];
  let bestRoleCompatLabelScore = 0;
  let bestRoleCompatPlaceholderScore = 0;
  let bestRoleCompatSectionScore = 0;
  let labelCompeteCount = 0;
  let anyOverlayMatch = false;
  let anyNameAttrMatched = false;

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
    const rLow = regName.toLowerCase();
    const isOverlayZone = a.zPlane >= 1 || rLow === 'overlay' || rLow === 'popover' || rLow === 'panel';

    let anchor128Cos: number | null = null;
    if (queryVec && i < perc.numNodes) {
      anchor128Cos = Math.max(0, cosineAnchor128(queryVec, 0, perc.anchor128, i * 128));
    }

    const worldLbl = world.labelOf(i);
    const nodeTexts = [
      worldLbl,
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

    const hasOwnPlaceholder = Boolean(a.placeholder && a.placeholder.trim().length > 0);
    const placeholderScore = wantPlaceholder && hasOwnPlaceholder ? textSimilarity(wantPlaceholder, a.placeholder) : 0;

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
    let hasOwnSection = false;
    let isAdjacentMainRailDrift = false;
    if (wantSection) {
      const hdrs = [...(linkedHeaders.get(i) ?? [])];
      const p2d = nd.parent2d;
      if (p2d >= 0 && p2d < n && nodes[p2d]?.atom.texte.trim()) hdrs.push(nodes[p2d].atom.texte.trim());
      hasOwnSection = hdrs.length > 0;
      let bestH = 0;
      for (const h of hdrs) bestH = Math.max(bestH, textSimilarity(wantSection, h));
      sectionScore = bestH;
    } else if (wantZone) {
      const zoneMatched =
        (wantZone === 'nav' && (rLow === 'top_bar' || rLow === 'left_rail')) ||
        (wantZone === 'overlay' && isOverlayZone) ||
        (wantZone === 'panel' && (rLow === 'panel' || rLow === 'right_rail' || a.zPlane >= 1)) ||
        (wantZone === 'right_rail' && (rLow === 'right_rail' || rLow === 'panel')) ||
        (wantZone === 'left_rail' && rLow === 'left_rail') ||
        (wantZone === 'main' && (rLow === 'main_stage' || a.isMainContent)) ||
        rLow.includes(wantZone);
      sectionScore = zoneMatched ? 1.0 : 0.25;
      const isMainOrRail = (z: string) =>
        z === 'main' || z === 'main_stage' || z === 'left_rail' || z === 'right_rail' || z === 'panel';
      if (!zoneMatched && !isOverlayZone && isMainOrRail(wantZone) && isMainOrRail(rLow)) {
        isAdjacentMainRailDrift = true;
      }
    }

    let relativeScore = 0;
    if (hasRelative) {
      const peers = world.edges.sameEntity.get(i) ?? [];
      const peerTexts: string[] = peers.map((pi) => nodes[pi]?.atom.texte || '').filter(Boolean);
      for (let j = 0; j < n; j++) {
        if (j === i || nodes[j].atom.occluded) continue;
        if (nodes[j].atom.zPlane !== a.zPlane) continue;
        const samePane =
          nodes[j].region8 === regName ||
          ((nodes[j].region8 === 'MAIN_STAGE' || nodes[j].atom.isMainContent) &&
            (regName === 'MAIN_STAGE' || a.isMainContent));
        if (!samePane) continue;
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
        causalScore = 0.55;
      } else {
        causalScore = 0.25;
      }
    }

    let attrBonus = 0;
    let attrMatched = false;
    if (parsedStableAttr && parsedStableAttr.v) {
      const { k, v } = parsedStableAttr;
      if (k === 'name' && (a.domName || '').toLowerCase() === v) {
        attrBonus = 0.09;
        attrMatched = true;
        if (normRoleScore >= 0.72) anyNameAttrMatched = true;
      } else if (k === 'autocomplete' && (a.autocomplete || '').toLowerCase() === v) {
        attrBonus = 0.09;
        attrMatched = true;
      } else if (k === 'type' && (a.inputType || '').toLowerCase() === v) {
        attrBonus = 0.05;
        attrMatched = true;
      } else if (k === 'haspopup' && (a.hasPopup || '').toLowerCase() === v) {
        attrBonus = 0.04;
        attrMatched = true;
      }
    }

    let siblingMatched = false;
    let siblingMismatched = false;
    if (anchor.siblingIndex !== undefined) {
      const liveSib = siblingOrdinals.get(i);
      if (liveSib && liveSib.count >= 2) {
        if (liveSib.index === anchor.siblingIndex) siblingMatched = true;
        else siblingMismatched = true;
      }
    }

    if (normRoleScore >= 0.72) {
      if (labelScore > bestRoleCompatLabelScore) bestRoleCompatLabelScore = labelScore;
      if (labelScore >= 0.65) labelCompeteCount++;
      if (placeholderScore > bestRoleCompatPlaceholderScore) bestRoleCompatPlaceholderScore = placeholderScore;
      if (labelTerms.length === 0 || labelScore >= 0.60) {
        if (sectionScore > bestRoleCompatSectionScore) bestRoleCompatSectionScore = sectionScore;
        if (isOverlayZone) anyOverlayMatch = true;
      }
    }

    rawFeatures.push({
      nodeIdx: i,
      anchor128Cos,
      labelScore,
      hasOwnText: nodeTexts.length > 0,
      placeholderScore,
      hasOwnPlaceholder,
      normRoleScore,
      sectionScore,
      hasOwnSection,
      isOverlayZone,
      isAdjacentMainRailDrift,
      relativeScore,
      causalScore,
      attrBonus,
      attrMatched,
      hasOwnDomName: Boolean(a.domName && a.domName.trim().length > 0),
      siblingMatched,
      siblingMismatched,
      r40Conf,
      text: (a.texte || a.placeholder || a.domName || '').slice(0, 80),
      role40: r40,
      causal8: c8,
    });
  }

  const candidates: AnchorCandidateScore[] = [];
  for (const f of rawFeatures) {
    // Sibling ordinal cue: always reward an exact ordinal match, but ONLY penalize an ordinal shift
    // when >= 2 candidates compete on label (or label is weak) — never punish a unique exact-label control
    // that moved positions inside a dynamic filter/facet list (e.g. GitHub "Python" moving from slot 0 to 3)!
    let disambigDelta = f.siblingMatched
      ? 0.06
      : f.siblingMismatched && (labelCompeteCount >= 2 || f.labelScore < 0.85)
        ? -0.04
        : 0;
    if (wantPlaceholder) {
      if (f.placeholderScore >= 0.75) disambigDelta += 0.06 * f.placeholderScore;
      else if (f.hasOwnPlaceholder && f.placeholderScore < 0.30 && bestRoleCompatPlaceholderScore >= 0.75) {
        disambigDelta -= 0.05;
      }
    }
    if (parsedStableAttr?.k === 'name' && anyNameAttrMatched && !f.attrMatched && f.hasOwnDomName) {
      disambigDelta -= 0.05;
    }
    // Section-Contradiction Guard: cleanly separates identical buttons across sections ("Billing -> Edit" vs "Shipping -> Edit")
    // without breaking self-healing when section headers are refactored (`bestRoleCompatSectionScore < 0.75`).
    if (wantSection && bestRoleCompatSectionScore >= 0.75) {
      if (f.sectionScore >= 0.75) disambigDelta += 0.08 * f.sectionScore;
      else if (f.hasOwnSection && f.sectionScore < 0.30) disambigDelta -= 0.08;
    }
    // Overlay-Zone Guard: separates drawer/modal buttons ("Save") from non-scrim background duplicates when an overlay is open.
    if (wantZone === 'overlay' && anyOverlayMatch) {
      disambigDelta += f.isOverlayZone ? 0.07 : -0.07;
    }

    // Soft zone-drift tolerance ONLY for a unique exact-label + exact-role non-overlay control whose layout
    // classification drifted between adjacent page buckets (`main` <-> `left_rail` / `right_rail` / `panel`).
    const effectiveSectionScore =
      labelTerms.length > 0 &&
      labelCompeteCount === 1 &&
      f.labelScore >= 0.92 &&
      f.normRoleScore >= 0.85 &&
      !wantSection &&
      f.isAdjacentMainRailDrift
        ? Math.max(f.sectionScore, 0.72)
        : f.sectionScore;

    // Label-Contradiction Guard:
    // If another role-compatible candidate on the page strongly matches the anchor label (>= 0.65)
    // AND this candidate does NOT match (gap >= 0.35 or score < 0.40), this candidate is a distinct
    // sibling (e.g. "Gare d'arrivée" when looking for "Gare de départ") — NEVER let `sEmbedRescue`
    // inflate it and collapse the disambiguation margin!
    // Conversely, on genuine cross-language / label-refactored pages (`bestRoleCompatLabelScore < 0.55`),
    // `sEmbedRescue` remains 100% active at full strength.
    const isContradictedSibling =
      labelTerms.length > 0 &&
      bestRoleCompatLabelScore >= 0.65 &&
      (f.labelScore < 0.40 || bestRoleCompatLabelScore - f.labelScore >= 0.35);

    const labelContraPenalty = isContradictedSibling && f.hasOwnText ? -0.07 : 0;

    // Fusion complémentaire multi-évidence (`sJoint` / `sSemanticRescue` / `sEmbedRescue`)
    const sNoEmbed =
      (hasRelative
        ? 0.32 * f.labelScore + 0.24 * f.normRoleScore + 0.24 * f.relativeScore + 0.10 * effectiveSectionScore + 0.10 * f.causalScore
        : 0.42 * f.labelScore + 0.30 * f.normRoleScore + 0.14 * effectiveSectionScore + 0.14 * f.causalScore) +
      f.attrBonus +
      disambigDelta +
      labelContraPenalty;

    let score: number;
    if (f.anchor128Cos !== null) {
      const sJoint =
        (hasRelative
          ? 0.35 * f.anchor128Cos + 0.22 * f.labelScore + 0.16 * f.normRoleScore + 0.17 * f.relativeScore + 0.05 * effectiveSectionScore + 0.05 * f.causalScore
          : 0.42 * f.anchor128Cos + 0.26 * f.labelScore + 0.18 * f.normRoleScore + 0.07 * effectiveSectionScore + 0.07 * f.causalScore) +
        f.attrBonus +
        disambigDelta +
        labelContraPenalty;
      const relOk = !hasRelative || f.relativeScore >= 0.85;
      const sSemanticRescue =
        f.labelScore >= 0.85 && f.normRoleScore >= 0.85 && relOk
          ? sNoEmbed * (f.anchor128Cos >= 0.20 ? 0.98 : 0.94)
          : 0;
      const allowEmbedRescue = !isContradictedSibling && bestRoleCompatLabelScore < 0.65;
      const sEmbedRescue =
        allowEmbedRescue && f.anchor128Cos >= 0.72 && f.normRoleScore >= 0.80 && relOk
          ? 0.62 * f.anchor128Cos + 0.24 * f.normRoleScore + 0.14 * f.causalScore + f.attrBonus + disambigDelta
          : 0;
      score = Math.max(sJoint, sSemanticRescue, sEmbedRescue);
    } else {
      score = sNoEmbed;
    }
    score = Math.max(0, Math.min(1.0, score * (0.94 + 0.06 * Math.min(1, f.r40Conf))));

    if (score >= 0.25) {
      candidates.push({
        nodeIdx: f.nodeIdx,
        score: Math.round(score * 10000) / 10000,
        anchor128Cos: f.anchor128Cos !== null ? Math.round(f.anchor128Cos * 10000) / 10000 : null,
        labelScore: Math.round(f.labelScore * 1000) / 1000,
        roleScore: Math.round(f.normRoleScore * 1000) / 1000,
        sectionScore: Math.round(f.sectionScore * 1000) / 1000,
        relativeScore: Math.round(f.relativeScore * 1000) / 1000,
        causalScore: Math.round(f.causalScore * 1000) / 1000,
        text: f.text,
        role40: f.role40,
        causal8: f.causal8,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  let top = candidates[0];
  let second = candidates[1];

  // Multi-month calendar duplicate-day disambiguation (e.g. Dec 22 vs Jan 22 in a 2-month datepicker):
  // strictly guarded to calendar day numbers `1..31` on a verified calendar grid (>= 14 visible days) with ZERO Commit Gate targets!
  const anchorDayFold = fold(anchor.label);
  let calendarDayResolved = false;
  if (
    top &&
    second &&
    CALENDAR_DAY_RE.test(anchorDayFold) &&
    top.labelScore >= 0.9 &&
    second.labelScore >= 0.9
  ) {
    const topNd = nodes[top.nodeIdx];
    const secNd = nodes[second.nodeIdx];
    const bothSafeNonCommit =
      Boolean(topNd && secNd) &&
      !topNd.guard?.requiresConfirmation &&
      !secNd.guard?.requiresConfirmation &&
      top.causal8 !== 'COMMIT_ACTION' &&
      second.causal8 !== 'COMMIT_ACTION';
    if (bothSafeNonCommit && isCalendarDayGridPlane(world, topNd.atom.zPlane)) {
      const readingOrderCmp = (aIdx: number, bIdx: number): number =>
        compareCalendarMonthOrder(nodes[aIdx].atom.docRect, nodes[bIdx].atom.docRect);
      // When scores are tightly tied across two months (< 0.05 gap), deterministically prefer the first month in reading order
      // (unless anchor.siblingIndex already uniquely matched top).
      if (top.score - second.score < 0.05 && readingOrderCmp(second.nodeIdx, top.nodeIdx) < 0) {
        const topSib = siblingOrdinals.get(top.nodeIdx);
        const topExplicitSibMatch = anchor.siblingIndex !== undefined && topSib?.index === anchor.siblingIndex;
        if (!topExplicitSibMatch) {
          candidates[0] = second;
          candidates[1] = top;
          top = candidates[0];
          second = candidates[1];
        }
      }
      const calMargin = top.score - second.score;
      const topPrecedesSecond = readingOrderCmp(top.nodeIdx, second.nodeIdx) < 0;
      if (top.score >= Math.max(minScore, 0.82) && (calMargin >= 0.04 || topPrecedesSecond)) {
        calendarDayResolved = true;
      }
    }
  }

  const topScore = top?.score ?? 0;
  const secondScore = second?.score ?? 0;
  const margin = top ? topScore - secondScore : 0;

  const resolved =
    Boolean(top) &&
    topScore >= minScore &&
    (margin >= minMargin ||
      (!second && topScore >= minScore) ||
      (topScore >= 0.94 && margin >= 0.06) ||
      calendarDayResolved);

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
      topCandidates: candidates.slice(0, 5).map((c) => {
        const cAtom = nodes[c.nodeIdx]?.atom;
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
      }),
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

  // Never let a generic/shared placeholder ("Gare, ville, lieu…") override a distinct aria-label, linked <label>,
  // or adjacent visible field label ("Départ" / "Arrivée"); keep placeholder separately in `placeholderHint`!
  const isCtrl = Boolean(
    a && (a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable || a.tag === 'TEXTAREA'),
  );
  const normPh = a?.placeholder ? fold(a.placeholder) : '';
  let sharedPlaceholder = false;
  if (isCtrl && normPh) {
    let phCount = 0;
    for (const other of world.nodes) {
      if (!other.atom || other.atom.occluded) continue;
      if (other.atom.placeholder && fold(other.atom.placeholder) === normPh) {
        phCount++;
        if (phCount >= 2) {
          sharedPlaceholder = true;
          break;
        }
      }
    }
  }
  const explicitAriaLabel =
    a?.ariaLabelOnly && a.texte.trim() && (!sharedPlaceholder || fold(a.texte) !== normPh)
      ? a.texte.trim()
      : '';
  let linkedFieldLabel = '';
  if (isCtrl) {
    for (const srcIdx of world.edges.labeledBy.get(nodeIdx) ?? []) {
      const srcNd = world.nodes[srcIdx];
      const srcAtom = srcNd?.atom;
      if (!srcAtom || srcAtom.occluded || srcAtom.opticallyInvisible) continue;
      if (/^H[12]$/.test(srcAtom.tag) || srcNd.role40 === 'HEADING_MAIN') continue;
      const t = srcAtom.texte.trim();
      if (t.length >= 1 && t.length <= 80 && (!sharedPlaceholder || fold(t) !== normPh)) {
        linkedFieldLabel = t;
        break;
      }
    }
  }
  const worldLbl = (world.labelOf(nodeIdx) || '').trim();
  const normVal = a ? fold(a.valeur || nd?.liveValue || '') : '';
  const worldLblDistinct = Boolean(
    worldLbl && fold(worldLbl) !== normPh && (!normVal || fold(worldLbl) !== normVal),
  );
  const spatialField = isCtrl
    ? findSpatialFieldLabel(world, nodeIdx, sharedPlaceholder ? normPh || undefined : undefined)
    : null;

  let rawLabel = '';
  if (isCtrl && a) {
    if ((a.tag === 'LABEL' || a.isNativeCheckRadio) && a.texte.trim() && (!sharedPlaceholder || fold(a.texte) !== normPh)) {
      rawLabel = a.texte.trim();
    } else if (explicitAriaLabel) {
      rawLabel = explicitAriaLabel;
    } else if (linkedFieldLabel) {
      rawLabel = linkedFieldLabel;
    } else if (worldLblDistinct) {
      rawLabel = worldLbl;
    } else if (spatialField && (sharedPlaceholder || !normPh || spatialField.isFieldLabelRole)) {
      rawLabel = spatialField.text;
    } else {
      rawLabel = worldLbl || a.placeholder || a.domName || a.tag || 'control';
    }
  } else {
    rawLabel =
      (a?.ariaLabelOnly && a.texte.trim()) ||
      worldLbl ||
      a?.placeholder ||
      a?.domName ||
      a?.tag ||
      'control';
  }

  const label = rawLabel.replace(/\s+/g, ' ').trim().slice(0, 100);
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

  const cleanAuto = (a?.autocomplete || '').trim().toLowerCase();
  const hasSemanticAuto = Boolean(cleanAuto && cleanAuto !== 'off' && cleanAuto !== 'on' && cleanAuto !== 'nope' && cleanAuto.length <= 32);
  const cleanName = (a?.domName || '').trim();
  const looksHashedName = /(?:[0-9a-f]{8,}|^:r\d+:$|^mui-\d+$|^react-select-\d+)/i.test(cleanName);
  const specificInputType =
    a?.inputType && a.isNativeInput && !/^(?:text|button|submit)$/i.test(a.inputType) ? a.inputType : '';
  const stableAttrHint = hasSemanticAuto
    ? `autocomplete=${cleanAuto}`
    : cleanName && !looksHashedName
      ? `name=${cleanName}`
      : specificInputType
        ? `type=${specificInputType}`
        : a?.hasPopup && a.hasPopup !== 'false'
          ? `haspopup=${a.hasPopup}`
          : undefined;

  const placeholderHint =
    a?.placeholder && a.placeholder.trim().length >= 2 && fold(a.placeholder) !== fold(label)
      ? a.placeholder.replace(/\s+/g, ' ').trim().slice(0, 80)
      : undefined;

  const zoneHint =
    a && (a.zPlane >= 1 || nd?.region8 === 'OVERLAY' || nd?.region8 === 'POPOVER')
      ? 'overlay'
      : nd?.region8 === 'PANEL'
        ? 'panel'
        : nd?.region8 === 'TOP_BAR'
          ? 'top_bar'
          : nd?.region8 === 'LEFT_RAIL'
            ? 'left_rail'
            : nd?.region8 === 'RIGHT_RAIL'
              ? 'right_rail'
              : nd?.region8 === 'BOTTOM_BAR'
                ? 'bottom_bar'
                : nd?.region8 === 'MAIN_STAGE'
                  ? 'main'
                  : undefined;

  let section: string | undefined;
  const headedSrc = world.edges.headedBy.get(nodeIdx)?.[0];
  if (headedSrc !== undefined && world.nodes[headedSrc]?.atom.texte.trim()) {
    section = world.nodes[headedSrc].atom.texte.replace(/\s+/g, ' ').trim().slice(0, 64);
  }
  if (!section && world.retina?.graphe?.aretes) {
    for (const e of world.retina.graphe.aretes) {
      if (e.type === TypeArete.VISUAL_HEAD && e.dst === nodeIdx && e.src !== nodeIdx) {
        const srcNd = world.nodes[e.src];
        const t = srcNd && !srcNd.atom.occluded ? srcNd.atom.texte.replace(/\s+/g, ' ').trim() : '';
        if (t && t.length <= 64 && fold(t) !== fold(label)) {
          section = t;
          break;
        }
      }
    }
  }
  if (!section && nd && nd.parent2d >= 0 && nd.parent2d < world.nodes.length && nd.parent2d !== nodeIdx) {
    const pNd = world.nodes[nd.parent2d];
    const pAtom = pNd?.atom;
    const isHeadingLikeParent = Boolean(
      pAtom &&
        !pAtom.occluded &&
        (/^H[1-6]$/.test(pAtom.tag) ||
          pAtom.tag === 'LEGEND' ||
          pAtom.tag === 'CAPTION' ||
          pNd.role40 === 'HEADING_MAIN' ||
          pNd.role40 === 'HEADING_SECTION'),
    );
    const pTxt = isHeadingLikeParent ? pAtom!.texte.replace(/\s+/g, ' ').trim() : '';
    if (pTxt && pTxt.length >= 2 && pTxt.length <= 64 && fold(pTxt) !== fold(label)) {
      section = pTxt;
    }
  }

  // Auto-populate `relativeTo: { relation: 'SAME_ENTITY', containsText }` when >= 2 visible controls
  // share the exact same label across distinct ERP table rows / cards (e.g. multiple "Edit" / "Approve" buttons).
  let autoRelativeTo: SemanticAnchor['relativeTo'] | undefined;
  const fLabel = fold(label);
  if (!extra?.relativeTo && nd && a && !a.occluded && fLabel && !CALENDAR_DAY_RE.test(fLabel) && !isCtrl) {
    const myBucket = roleBucketKey(role40);
    const sameLabelPeers: number[] = [];
    for (let j = 0; j < world.nodes.length; j++) {
      const other = world.nodes[j];
      if (!other?.atom || other.atom.occluded || other.atom.opticallyInvisible) continue;
      if (!other.interactive) continue;
      if (roleBucketKey(other.role40) !== myBucket) continue;
      const oLbl = fold(world.labelOf(j) || other.atom.texte);
      if (oLbl === fLabel) sameLabelPeers.push(j);
    }
    if (sameLabelPeers.length >= 2) {
      const collectRowPeers = (idx: number): string[] => {
        const targetNd = world.nodes[idx];
        const ta = targetNd.atom;
        const out: string[] = [];
        const pushUnique = (raw: string) => {
          const clean = raw.replace(/\s+/g, ' ').trim();
          if (clean.length < 3 || clean.length > 48) return;
          if (fold(clean) === fLabel || BARE_NUMBER_OR_CURRENCY_RE.test(clean)) return;
          if (!out.includes(clean)) out.push(clean);
        };
        for (const pi of world.edges.sameEntity.get(idx) ?? []) {
          const p = world.nodes[pi];
          if (!p?.atom || p.atom.occluded || p.atom.isNativeButton) continue;
          pushUnique(p.atom.texte);
        }
        const tcy = ta.vpRect[1] + ta.vpRect[3] * 0.5;
        const band = Math.max(28, ta.vpRect[3] * 1.3);
        for (let k = 0; k < world.nodes.length; k++) {
          if (k === idx) continue;
          const kn = world.nodes[k];
          const ka = kn?.atom;
          if (!ka || ka.occluded || ka.opticallyInvisible || ka.isNativeButton || ka.isNativeInput) continue;
          if (ka.zPlane !== ta.zPlane) continue;
          const samePane =
            kn.region8 === targetNd.region8 ||
            ((kn.region8 === 'MAIN_STAGE' || ka.isMainContent) &&
              (targetNd.region8 === 'MAIN_STAGE' || ta.isMainContent));
          if (!samePane) continue;
          const kcy = ka.vpRect[1] + ka.vpRect[3] * 0.5;
          if (Math.abs(kcy - tcy) <= band) {
            pushUnique(ka.texte);
          }
        }
        return out;
      };
      const myRowTexts = collectRowPeers(nodeIdx);
      if (myRowTexts.length > 0) {
        const otherRowTextSets = sameLabelPeers
          .filter((pIdx) => pIdx !== nodeIdx)
          .map((pIdx) => new Set(collectRowPeers(pIdx).map((t) => fold(t))));
        // Pick the most distinctive row key (prefer ID-like alphanumeric tokens containing digits, unique to this row)
        let bestKey = '';
        let bestRank = -1;
        for (const txt of myRowTexts) {
          const ft = fold(txt);
          const inOthers = otherRowTextSets.filter((s) => s.has(ft)).length;
          if (inOthers > 0) continue; // Only pick a text genuinely unique to this entity row!
          const hasIdShape = /[a-z]+[-_#]?\d+/i.test(txt) || /\d{3,}/.test(txt);
          const rank = (hasIdShape ? 100 : 10) + Math.min(20, txt.length);
          if (rank > bestRank) {
            bestRank = rank;
            bestKey = txt;
          }
        }
        if (bestKey) {
          autoRelativeTo = { relation: 'SAME_ENTITY', containsText: bestKey };
        }
      }
    }
  }

  const sibOrdinal = computeSiblingOrdinals(world).get(nodeIdx);

  return {
    role40,
    label,
    ...(extra?.aliases?.length ? { aliases: extra.aliases } : {}),
    ...(roleHint ? { roleHint } : {}),
    ...(a?.inputType && a.isNativeInput ? { inputKind: a.inputType } : {}),
    ...(causalEffect !== 'NO_EFFECT' ? { causalEffect } : {}),
    ...(section ? { section } : {}),
    ...(zoneHint ? { zoneHint } : {}),
    ...(extra?.relativeTo ? { relativeTo: extra.relativeTo } : autoRelativeTo ? { relativeTo: autoRelativeTo } : {}),
    ...(stableAttrHint ? { stableAttrHint } : {}),
    ...(placeholderHint ? { placeholderHint } : {}),
    ...(sibOrdinal ? { siblingIndex: sibOrdinal.index, siblingCount: sibOrdinal.count } : {}),
    ...(anchor128 ? { anchor128 } : {}),
    ...(iconAlign256 ? { iconAlign256 } : {}),
  };
}
