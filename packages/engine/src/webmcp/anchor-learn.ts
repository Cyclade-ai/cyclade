/**
 * CYCLADE WEBMCP — Shared SemanticAnchor primitives, spatial/sibling learning, and SAME_ENTITY learning.
 */

import { createHash } from 'node:crypto';
import { CYCLADE1_ROLE40_NAMES } from '../brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { foldLabel as fold, matchesNumbers } from '../labels';
import { choiceNames } from '../retina/control-identity';
import type { AtomeVisuel } from '../retina/physics';
import { isMainContentRegion } from '../shared/regions';
import { detectLiteralSecret } from './schema-regex';
import type { SemanticAnchor, SemanticAnchorRelativeTo } from './schema-types';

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
  /** A missing or ambiguous row requires a corrected view or input, never a weaker match. */
  cause?: 'row_missing' | 'row_ambiguous' | 'control_changed';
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

export function textSimilarity(want: string, actual: string): number {
  const w = fold(want);
  const a = fold(actual);
  if (!w || !a) return 0;
  if (w === a) return 1.0;
  if (!matchesNumbers(w, a)) return 0;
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

export const ROLE_GROUP_COMPAT: Record<string, ReadonlySet<string>> = {
  PRIMARY_CTA: new Set(['PRIMARY_CTA', 'COMMIT_CTA', 'ACTION_BUTTON']),
  COMMIT_CTA: new Set(['COMMIT_CTA', 'PRIMARY_CTA', 'ACTION_BUTTON']),
  ACTION_BUTTON: new Set(['ACTION_BUTTON', 'PRIMARY_CTA', 'COMMIT_CTA', 'ICON_BUTTON', 'DISCLOSURE_TOGGLE', 'FILTER_OPTION', 'FILTER_GROUP']),
  ICON_BUTTON: new Set(['ICON_BUTTON', 'ACTION_BUTTON', 'OBSTACLE_EXIT', 'DISCLOSURE_TOGGLE']),
  DISCLOSURE_TOGGLE: new Set(['DISCLOSURE_TOGGLE', 'ACTION_BUTTON', 'ICON_BUTTON', 'TAB', 'FILTER_GROUP']),
  TAB: new Set(['TAB', 'NAV_LINK', 'ACTION_BUTTON', 'DISCLOSURE_TOGGLE']),
  SECONDARY_ACTION: new Set(['ACTION_BUTTON', 'ICON_BUTTON', 'INLINE_LINK', 'DISCLOSURE_TOGGLE', 'TAB', 'FILTER_OPTION', 'FILTER_GROUP']),
  FILTER_OPTION: new Set(['FILTER_OPTION', 'FILTER_GROUP', 'ACTION_BUTTON', 'CHECKBOX_SWITCH', 'RADIO_OPTION', 'DISCLOSURE_TOGGLE', 'TAB']),
  FILTER_GROUP: new Set(['FILTER_GROUP', 'FILTER_OPTION', 'ACTION_BUTTON', 'DISCLOSURE_TOGGLE', 'TAB']),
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

// The model shares a single feature for these controls. Keep the browser's
// physical distinction in traces even if the two classes exchange ranks.
export function nativeChoice(atom: AtomeVisuel): 'RADIO_OPTION' | 'CHECKBOX_SWITCH' | undefined {
  if (!atom.isNativeCheckRadio) return;
  if (atom.inputType === 'radio') return 'RADIO_OPTION';
  if (atom.inputType === 'checkbox') return 'CHECKBOX_SWITCH';
}

/**
 * Physical DOM role symmetry shared by both `buildSemanticAnchorFromNode` (record time)
 * and `resolveSemanticAnchor` (replay time): a native `<button>`, `<input>`, `<select>`,
 * or checkbox/radio never takes an impossible role, while explicit ARIA widget roles remain untouched.
 */
export function sanitizePhysicalNativeRole(a: AtomeVisuel | undefined, role40: string): string {
  if (!a) return role40;
  if (a.isNativeCheckRadio) return nativeChoice(a) ?? role40;
  if (a.isNativeInput && !a.isNativeButton && !ROLE_GROUP_COMPAT.FORM_FIELD.has(role40)) {
    const it = (a.inputType || '').toLowerCase();
    return it === 'password'
      ? 'PASSWORD_INPUT'
      : it === 'search'
        ? 'SEARCH_INPUT'
        : it === 'number'
          ? 'NUMERIC_CURRENCY_INPUT'
          : 'TEXT_INPUT';
  }
  if (a.isNativeSelect && role40 !== 'SELECT_DROPDOWN' && role40 !== 'COMBOBOX_ASYNC') {
    return 'SELECT_DROPDOWN';
  }
  if (
    a.isNativeButton &&
    !a.isEditable &&
    (!a.roleAttr || /^(?:button|menuitem)$/i.test(a.roleAttr)) &&
    (!a.hasPopup || a.hasPopup === 'false') &&
    !a.isDropdown &&
    !ROLE_GROUP_COMPAT.PRIMARY_CTA.has(role40) &&
    !ROLE_GROUP_COMPAT.SECONDARY_ACTION.has(role40) &&
    role40 !== 'OBSTACLE_EXIT'
  ) {
    return 'ACTION_BUTTON';
  }
  return role40;
}

export function radioGroupHint(atom: AtomeVisuel): string | undefined {
  const name = atom.inputType === 'radio' ? choiceNames.get(atom) : undefined;
  return name ? 'radio-group=' + createHash('sha256').update(name).digest('hex') : undefined;
}

export function indexedCheckHint(atom: AtomeVisuel): string | undefined {
  const name = atom.inputType === 'checkbox' ? choiceNames.get(atom) : undefined;
  return name ? 'row-check=' + createHash('sha256').update(name).digest('hex') : undefined;
}

export function choiceHint(anchor: SemanticAnchor): 'RADIO_OPTION' | 'CHECKBOX_SWITCH' | undefined {
  const hint = anchor.roleHint?.toLowerCase();
  if (hint === 'radio') return 'RADIO_OPTION';
  if (hint === 'checkbox' || hint === 'switch') return 'CHECKBOX_SWITCH';
}

export function matchesRoleHint(atom: AtomeVisuel, roleHint: string): boolean {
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

export function roleBucketKey(role40: string): string {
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
export function computeSiblingOrdinals(world: CycladeWorld): Map<number, { index: number; count: number }> {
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

export const SHORT_NUMERIC_RE = /^\d{1,2}$/;
export const CALENDAR_DAY_RE = /^(?:0?[1-9]|[12]\d|3[01])$/;
export const NUMERIC_UNIT_SUFFIX_RE = /(?:€|\$|£|¥|\b(?:eur|usd|gbp|km|mi|min|hrs?|results?|resultats?|avis|reviews?|stars?|etoiles?)\b|%)/i;
export const BARE_NUMBER_OR_CURRENCY_RE = /^[€$£¥+-]?\s*\d+(?:[.,]\d+)?\s*[€$£¥%]?$/;

/** Orders two calendar day cells across a multi-month datepicker so Month 1 precedes Month 2 (both side-by-side AND stacked). */
export function compareCalendarMonthOrder(
  ra: readonly [number, number, number, number],
  rb: readonly [number, number, number, number],
): number {
  const dx = Math.abs(ra[0] - rb[0]);
  const dy = Math.abs(ra[1] - rb[1]);
  if (dx >= 160 && dy <= 120) return ra[0] - rb[0];
  const rowDiff = Math.floor(ra[1] / 24) - Math.floor(rb[1] / 24);
  return rowDiff !== 0 ? rowDiff : ra[0] - rb[0];
}

/** Detects a rendered calendar datepicker grid on the same `zPlane` (`>= 14` distinct interactive day numbers `1..31`). */
export function isCalendarDayGridPlane(world: CycladeWorld, zPlane: number): boolean {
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

export function visiblePeer(world: CycladeWorld, idx: number, peer: number): boolean {
  const a = world.nodes[idx]?.atom;
  const b = world.nodes[peer]?.atom;
  return (
    !!a &&
    !!b &&
    idx !== peer &&
    !b.occluded &&
    !b.opticallyInvisible &&
    !b.tag.startsWith('::') &&
    a.frameId === b.frameId &&
    a.frameSessionId === b.frameSessionId &&
    a.zPlane === b.zPlane
  );
}

export function sameRow(world: CycladeWorld, i: number, j: number): boolean {
  const a = world.nodes[i];
  const b = world.nodes[j];
  if (a.region8 !== b.region8 && !(isMainContentRegion(a) && isMainContentRegion(b))) return false;
  const [, y, , h] = a.atom.vpRect;
  const [, py, , ph] = b.atom.vpRect;
  return Math.abs(y + h / 2 - py - ph / 2) <= Math.max(10, Math.min(h, ph) * 0.6);
}

/** Shared heading-parent predicate for symmetric `parent2d` section binding (build & replay). */
export function isHeadingLikeParentNode(pNd: CycladeNode | undefined): boolean {
  const pAtom = pNd?.atom;
  return Boolean(
    pAtom &&
      !pAtom.occluded &&
      (/^H[1-6]$/.test(pAtom.tag) ||
        pAtom.tag === 'LEGEND' ||
        pAtom.tag === 'CAPTION' ||
        pNd.role40 === 'HEADING_MAIN' ||
        pNd.role40 === 'HEADING_SECTION'),
  );
}

/** Shared Gestalt 2D spatial label finder (above or left of a control), strictly excluding H1/H2 page headings. */
export function findSpatialFieldLabel(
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
  const claimedLabelBids = new Map<string, Set<number>>();
  for (let k = 0; k < nodes.length; k++) {
    if (k === nodeIdx) continue;
    const nk = nodes[k].atom;
    if (!nk.externalLabelBids?.length) continue;
    const sid = nk.frameSessionId || '';
    let set = claimedLabelBids.get(sid);
    if (!set) {
      set = new Set();
      claimedLabelBids.set(sid, set);
    }
    for (const bid of nk.externalLabelBids) set.add(bid);
  }
  for (let j = 0; j < nodes.length; j++) {
    if (j === nodeIdx) continue;
    const nj = nodes[j];
    const b = nj.atom;
    if (
      !visiblePeer(world, nodeIdx, j) ||
      b.ariaLabelOnly ||
      b.isNativeInput ||
      b.isNativeButton ||
      b.isNativeSelect ||
      b.isNativeLink
    ) {
      continue;
    }
    if (/^H[1-6]$/.test(b.tag) || nj.role40 === 'HEADING_MAIN') continue;
    if (/^(LI|ARTICLE|P|TR)$/.test(b.tag) && nj.role40 !== 'FIELD_LABEL') continue;
    if (
      b.tag === 'LABEL' &&
      ((b.forAttr && b.forAttr !== a.domId) || claimedLabelBids.get(b.frameSessionId || '')?.has(b.backendId))
    ) {
      continue;
    }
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

/**
 * Auto-learns a secret-safe `SAME_ENTITY` disambiguator when `>= 2` visible controls share
 * the exact same label across distinct cards / non-table rows (e.g. multiple "Edit" / "Approve" buttons).
 * Filters literal secrets, tainted values, and template/pipe metacharacters (`[{}|]`).
 */
export function learnSameEntityRelativeTo(
  world: CycladeWorld,
  nodeIdx: number,
  role40: string,
  fLabel: string,
  taintedValues?: ReadonlySet<string>,
): SemanticAnchorRelativeTo | undefined {
  const nd = world.nodes[nodeIdx];
  const a = nd?.atom;
  if (!nd || !a || a.tableCell || a.occluded || !fLabel || CALENDAR_DAY_RE.test(fLabel)) return undefined;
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
  if (sameLabelPeers.length < 2) return undefined;

  const taintedArr = [...(taintedValues ?? [])].filter(Boolean);
  const collectRowPeers = (idx: number): string[] => {
    const out: string[] = [];
    const pushUnique = (raw: string) => {
      const clean = raw.replace(/\s+/g, ' ').trim();
      if (clean.length < 3 || clean.length > 48) return;
      if (/[{}|]/.test(clean) || detectLiteralSecret(clean) || taintedArr.some((v) => clean.includes(v))) return;
      if (fold(clean) === fLabel || BARE_NUMBER_OR_CURRENCY_RE.test(clean)) return;
      if (!out.includes(clean)) out.push(clean);
    };
    for (const pi of world.edges.sameEntity.get(idx) ?? []) {
      const p = world.nodes[pi];
      if (!visiblePeer(world, idx, pi) || p.atom.isNativeButton) continue;
      pushUnique(p.atom.texte);
    }
    for (let k = 0; k < world.nodes.length; k++) {
      const ka = world.nodes[k].atom;
      if (!visiblePeer(world, idx, k) || ka.isNativeButton || ka.isNativeInput) continue;
      if (sameRow(world, idx, k)) pushUnique(ka.texte);
    }
    return out;
  };

  const myRowTexts = collectRowPeers(nodeIdx);
  if (myRowTexts.length === 0) return undefined;
  const otherRowTextSets = sameLabelPeers
    .filter((pIdx) => pIdx !== nodeIdx)
    .map((pIdx) => new Set(collectRowPeers(pIdx).map((t) => fold(t))));

  let bestKey = '';
  let bestRank = -1;
  for (const txt of myRowTexts) {
    const ft = fold(txt);
    const inOthers = otherRowTextSets.filter((s) => s.has(ft)).length;
    if (inOthers > 0) continue;
    const hasIdShape = /[a-z]+[-_#]?\d+/i.test(txt) || /\d{3,}/.test(txt);
    const rank = (hasIdShape ? 100 : 10) + Math.min(20, txt.length);
    if (rank > bestRank) {
      bestRank = rank;
      bestKey = txt;
    }
  }
  return bestKey ? { relation: 'SAME_ENTITY', containsText: bestKey } : undefined;
}
