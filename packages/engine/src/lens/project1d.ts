/**
 * CYCLADE-1D — Couche 3 : Moteur de Projection Neurale 2D → 1D (Parité Vision Humaine).
 *
 * Transforme un `CycladeWorld` (physique 2D + les 10 têtes natives de `Cyclade-1`) en une
 * représentation 1D unique, hiérarchique, sans perte dans le viewport, et directement actionnable,
 * fondée sur 4 lois géométriques universelles (zéro règle par site, zéro contournement DOM) :
 *
 *   1. **Loi d'Absorption par Enceinte Interactive 2D** : un `<a|button|tab>` absorbe ses sous-nœuds
 *      redondants (`<span>` déjà inclus dans son texte + `<svg>` décoratifs intérieurs) — fin des
 *      triplons de boutons/icônes.
 *   2. **Loi d'Épissure Inline Prose ↔ Liens** : tout lien `<a>` géométriquement inclus dans un
 *      paragraphe de prose est épissé directement dans la phrase (`organized around [@47 REST].`)
 *      au lieu de flotter hors contexte.
 *   3. **Loi de Cohérence Spatiale des Bandes (`OVERLAY`, `TOP_BAR`, `LEFT_RAIL`, `MAIN`, `BOTTOM_BAR`)** :
 *      fusionne les prédictions `region8` de `Cyclade-1` avec les rivières de blanc 2D pour ne jamais
 *      couper une barre haute ou un rail latéral en deux.
 *   4. **Loi de Détection de Grilles/Tableaux 2D Ligne-par-Ligne** : avant tout XY-Cut vertical,
 *      regroupe les tableaux HTML/ARIA ET les listes tabulaires multi-colonnes alignées (GitHub files,
 *      Wikipedia, ESPN, Inbox) en vrais tableaux Markdown ligne par ligne.
 */

import { isControlValueOpticallyVisible, type AntiBotSignal, type CycladeNode, type CycladeWorld } from '../brain/world';
import { sanitizePerceptualText } from '../retina/physics';
import { evaluateEffectiveCommitGuard, isLikelyCommitLabel } from '../hands/hands';

export interface Project1DOptions {
  /** Budget maximal de caractères pour le rendu 1D (défaut `12_000`). */
  maxChars?: number;
  /** Inclure aussi les nœuds hors viewport (défaut `false` : fidèle au viewport humain). */
  includeOffscreen?: boolean;
  /** Inclure les URLs cibles sur les liens principaux (défaut `false`). */
  includeUrls?: boolean;
  /** Valeurs secrètes souillées (`sensitive: true` / `{{secret:*}}`) à masquer systématiquement en `•••`. */
  taintedValues?: ReadonlySet<string>;
  /** Identifiants DOM `backendId` de champs sensibles à masquer même si `inputType` passe en `'text'`. */
  taintedBackendIds?: ReadonlySet<number>;
}

export interface Cyclade1DView {
  text: string;
  scene12: string;
  sceneConf: number;
  visibleNodes: number;
  totalNodes: number;
  interactiveCount: number;
  blockingOverlay: boolean;
  scrollPctStart: number;
  scrollPctEnd: number;
  screensBelow: number;
  screensAbove: number;
  tokenEstimate: number;
  /** Deterministic WAF / anti-bot challenge telemetry (never mutates `scene12`). */
  antiBot?: AntiBotSignal;
  /** Main-frame HTTP status observed for this page, if available. */
  httpStatus?: number;
  /** True when a consent-or-pay wall (accept or subscribe, no reject option) is detected. */
  consentWall?: boolean;
}

const SAFE_NATIVE_WEBMCP_NAME_RE = /^[a-zA-Z0-9._:/-]{1,64}$/;

function cleanInline(s: string, maxLen = 800): string {
  const t = sanitizePerceptualText(String(s || ''))
    .clean.replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= maxLen) return t;
  return t.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

/** Assainit l'URL affichée en en-tête 1D : origine + chemin nettoyé ≤ 120 car., zéro query/fragment stéganographique. */
function sanitizeDisplayUrl(rawUrl: string): string {
  const cleaned = sanitizePerceptualText(String(rawUrl || ''))
    .clean.replace(/[\x00-\x1f\x7f\r\n]+/g, '')
    .trim();
  if (!cleaned) return 'about:blank';
  try {
    const u = new URL(cleaned);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return `${u.protocol}//(redacted)`;
    }
    const base = `${u.origin}${u.pathname || '/'}`.replace(/[\s]+/g, '');
    return base.length <= 120 ? base : base.slice(0, 119) + '…';
  } catch {
    return cleanInline(cleaned, 120);
  }
}

function normCmp(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s•·|()[\]]+/g, ' ')
    .trim();
}

function charBeforeCodePoint(s: string, pos: number): string {
  if (pos <= 0) return '';
  const lo = s.charCodeAt(pos - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && pos >= 2) {
    const hi = s.charCodeAt(pos - 2);
    if (hi >= 0xd800 && hi <= 0xdbff) return s.slice(pos - 2, pos);
  }
  return s[pos - 1];
}

function charAtCodePoint(s: string, pos: number): string {
  if (pos >= s.length) return '';
  const cp = s.codePointAt(pos);
  return cp !== undefined ? String.fromCodePoint(cp) : '';
}

/**
 * Checks whether `fullNorm.slice(0, visibleNormLen)` covers `labelNorm` on true Unicode code-point word
 * boundaries in the full untruncated `fullNorm` (including supplementary-plane letters), preventing both
 * substring hits (`"unpaid"` / `"𐐀paid"` vs `"paid"`) and false boundaries created mid-word by truncation
 * (`"PaidLater"` cut to `"Paid…"`).
 */
function coversLabelTextInPrefix(fullNorm: string, visibleNormLen: number, labelNorm: string): boolean {
  if (!fullNorm || !labelNorm || visibleNormLen < labelNorm.length) return false;
  const maxStart = Math.min(visibleNormLen, fullNorm.length) - labelNorm.length;
  let from = 0;
  while (from <= maxStart) {
    const idx = fullNorm.indexOf(labelNorm, from);
    if (idx < 0 || idx > maxStart) return false;
    const beforeChar = charBeforeCodePoint(fullNorm, idx);
    const afterChar = charAtCodePoint(fullNorm, idx + labelNorm.length);
    const beforeOk = !beforeChar || !/[\p{L}\p{N}]/u.test(beforeChar);
    const afterOk = !afterChar || !/[\p{L}\p{N}]/u.test(afterChar);
    if (beforeOk && afterOk) return true;
    from = idx + 1;
  }
  return false;
}

/**
 * Conservative rendered-label length limit matching `formatInteractiveToken` compact budgets
 * (`96` for `link`, `80` for all other interactive controls).
 */
function renderedLabelMaxLen(nd: CycladeNode): number {
  return controlKindTag(nd) === 'link' ? 96 : 80;
}

/**
 * Checks whether the actually-rendered prefix of `rawFullLabel` (under `maxLen`, matching `cleanInline`)
 * covers `labelNorm` on true word boundaries in the untruncated cleaned text.
 */
function coversRenderedLabelText(rawFullLabel: string, maxLen: number, labelNorm: string): boolean {
  if (!rawFullLabel || !labelNorm || maxLen <= 0) return false;
  const fullClean = cleanInline(rawFullLabel, Math.max(maxLen, rawFullLabel.length + 1));
  if (!fullClean) return false;
  const fullNorm = normCmp(fullClean);
  if (!fullNorm) return false;
  let visibleNormLen = fullNorm.length;
  if (fullClean.length > maxLen) {
    let cut = Math.max(1, maxLen - 1);
    if (cut < fullClean.length) {
      const prevCode = fullClean.charCodeAt(cut - 1);
      if (prevCode >= 0xd800 && prevCode <= 0xdbff) cut = Math.max(0, cut - 1);
    }
    const prefixNorm = normCmp(fullClean.slice(0, cut).trimEnd());
    if (!prefixNorm || !fullNorm.startsWith(prefixNorm)) return false;
    visibleNormLen = prefixNorm.length;
  }
  return coversLabelTextInPrefix(fullNorm, visibleNormLen, labelNorm);
}

function quoteShort(s: string, maxLen = 96): string {
  return JSON.stringify(cleanInline(s, maxLen));
}

function rectEncloses(
  outer: readonly [number, number, number, number],
  inner: readonly [number, number, number, number],
  tol = 4,
): boolean {
  return (
    inner[0] >= outer[0] - tol &&
    inner[1] >= outer[1] - tol &&
    inner[0] + inner[2] <= outer[0] + outer[2] + tol &&
    inner[1] + inner[3] <= outer[1] + outer[3] + tol
  );
}

function areaOf(r: readonly [number, number, number, number]): number {
  return Math.max(0, r[2]) * Math.max(0, r[3]);
}

// ── 1. Ordre de lecture 2D → 1D par XY-Cut récursif + Pelage de bandes pleine largeur ──

const SHORT_METRIC_VALUE_RE =
  /^\s*[+-]?\d+(?:[.,]\d+)?(?:\s*(?:\/\s*\d+|%|€|\$|£|¥|km|m|kg|ms|s|★|☆|pts?))?\s*$/i;

function isShortMetricValueNode(nd: CycladeNode): boolean {
  if (nd.interactive) return false;
  const txt = nd.atom.texte.trim();
  if (!txt || txt.length > 18) return false;
  return (
    SHORT_METRIC_VALUE_RE.test(txt) ||
    ((nd.role40 === 'RATING_BADGE' || nd.role40 === 'METRIC_VALUE' || nd.role40 === 'PRICE_VALUE') && /\d/.test(txt))
  );
}

/**
 * Détecte si une coupe verticale `cutPos` tranche en deux des paires clé→valeur alignées en Y
 * (ex. sous-notes d'avis Booking `Propreté ........ 9,1` en 1, 2 ou 3 colonnes) plutôt qu'une
 * véritable gouttière entre colonnes autonomes.
 */
function isInteriorKeyValueSplit(cutPos: number, ids: number[], nodes: readonly CycladeNode[]): boolean {
  const rectOf = (i: number) => nodes[i].atom.docRect;
  const rows: Array<{ cy: number; leftMostRight: number; leftNode: number; rightMostLeft: number; rightNode: number }> = [];
  for (const i of ids) {
    const r = rectOf(i);
    const cx = r[0] + r[2] * 0.5;
    const cy = r[1] + r[3] * 0.5;
    let row = rows.find((rw) => Math.abs(rw.cy - cy) <= 12);
    if (!row) {
      row = { cy, leftMostRight: -Infinity, leftNode: -1, rightMostLeft: Infinity, rightNode: -1 };
      rows.push(row);
    }
    if (cx < cutPos) {
      if (r[0] + r[2] > row.leftMostRight) {
        row.leftMostRight = r[0] + r[2];
        row.leftNode = i;
      }
    } else {
      if (r[0] < row.rightMostLeft) {
        row.rightMostLeft = r[0];
        row.rightNode = i;
      }
    }
  }
  const straddling = rows.filter((rw) => rw.leftNode >= 0 && rw.rightNode >= 0);
  if (straddling.length < 2) return false;

  let kvPairs = 0;
  let sharedBoxPairs = 0;
  for (const rw of straddling) {
    const ln = nodes[rw.leftNode];
    const rn = nodes[rw.rightNode];
    if (isShortMetricValueNode(rn) && !isShortMetricValueNode(ln)) {
      kvPairs++;
    }
    if (ln.atom.boiteParente >= 0 && ln.atom.boiteParente === rn.atom.boiteParente) {
      sharedBoxPairs++;
    }
  }
  return (
    (kvPairs >= 2 && kvPairs / straddling.length >= 0.6) ||
    (sharedBoxPairs >= 2 && sharedBoxPairs / straddling.length >= 0.6)
  );
}

function xyCut2DTo1D(ids: number[], nodes: readonly CycladeNode[], depth = 0): number[] {
  if (ids.length <= 1 || depth > 14) return ids;
  const rectOf = (i: number) => nodes[i].atom.docRect;
  const sortReading = (arr: number[]) =>
    [...arr].sort((a, b) => {
      const ra = rectOf(a);
      const rb = rectOf(b);
      const ay = ra[1] + ra[3] * 0.5;
      const by = rb[1] + rb[3] * 0.5;
      if (Math.abs(ay - by) > 10) return ay - by;
      if (Math.abs(ra[0] - rb[0]) > 14) return ra[0] - rb[0];
      // Départage géométrique ambigu via la tête `readingScore` de Cyclade-1 (score plus élevé = lu plus tôt)
      const rDiff = nodes[b].readingScore - nodes[a].readingScore;
      if (Math.abs(rDiff) > 0.15) return rDiff;
      return ra[0] - rb[0];
    });

  const findGaps = (sub: number[], axis: 'x' | 'y', minGap: number): Array<{ pos: number; gap: number }> => {
    const ivs = sub
      .map((i) => {
        const r = rectOf(i);
        return axis === 'x' ? ([r[0], r[0] + r[2]] as const) : ([r[1], r[1] + r[3]] as const);
      })
      .sort((a, b) => a[0] - b[0]);
    const gaps: Array<{ pos: number; gap: number }> = [];
    let maxEnd = ivs[0][1];
    for (let k = 1; k < ivs.length; k++) {
      const [s, e] = ivs[k];
      if (s - maxEnd >= minGap) gaps.push({ pos: (maxEnd + s) * 0.5, gap: s - maxEnd });
      if (e > maxEnd) maxEnd = e;
    }
    return gaps;
  };

  const bestGap = (sub: number[], axis: 'x' | 'y', minGap: number) => {
    const raw = findGaps(sub, axis, minGap);
    if (!raw.length) return null;
    const g = axis === 'x' ? raw.filter((cand) => !isInteriorKeyValueSplit(cand.pos, sub, nodes)) : raw;
    if (!g.length) return null;
    return g.reduce((a, b) => (b.gap > a.gap ? b : a));
  };

  const cutX = bestGap(ids, 'x', 6);
  const gapsY = findGaps(ids, 'y', 2);
  const cutY = gapsY.length ? gapsY.reduce((a, b) => (b.gap > a.gap ? b : a)) : null;

  // Détecter si le bloc contient une bande pleine largeur au-dessus/en-dessous de colonnes multi-lignes
  // (ex. titre `# Results` ou alerte posée à 2..8 px au-dessus d'une grille produit 4 colonnes Amazon/Shopify)
  let minX = Infinity;
  let maxX = -Infinity;
  for (const i of ids) {
    const r = rectOf(i);
    if (r[0] < minX) minX = r[0];
    if (r[0] + r[2] > maxX) maxX = r[0] + r[2];
  }
  const blockW = Math.max(1, maxX - minX);
  const isSpanning = (i: number) => rectOf(i)[2] >= blockW * 0.52;

  let useX = false;
  let cut: { pos: number; gap: number } | null = null;
  if (cutX && !cutY) {
    useX = true;
    cut = cutX;
  } else if (!cutX && !cutY) {
    // Dernier recours : s'il y a un bandeau pleine largeur collé (gapY ∈ [-4..2]) au-dessus d'une grille de colonnes, le peler !
    const spanningAbove = ids.filter((i) => isSpanning(i));
    if (spanningAbove.length > 0 && spanningAbove.length < ids.length) {
      let bestTopPeel: number | null = null;
      for (const sId of spanningAbove) {
        const sBot = rectOf(sId)[1] + rectOf(sId)[3];
        const below = ids.filter((i) => rectOf(i)[1] + rectOf(i)[3] * 0.5 >= sBot - 4 && !spanningAbove.includes(i));
        if (below.length >= 4 && bestGap(below, 'x', 6) !== null) {
          if (bestTopPeel === null || sBot > bestTopPeel) bestTopPeel = sBot;
        }
      }
      if (bestTopPeel !== null) {
        const top = ids.filter((i) => rectOf(i)[1] + rectOf(i)[3] * 0.5 < bestTopPeel! - 4 || isSpanning(i) && rectOf(i)[1] + rectOf(i)[3] <= bestTopPeel! + 2);
        const bot = ids.filter((i) => !top.includes(i));
        if (top.length && bot.length) {
          return [...xyCut2DTo1D(top, nodes, depth + 1), ...xyCut2DTo1D(bot, nodes, depth + 1)];
        }
      }
    }
    return sortReading(ids);
  } else if (cutX && cutY) {
    // Loi Gestalt d'Organisation 2D (Proximité & Similarité Inter-Bandes vs Inter-Colonnes) :
    // 1) Vérifier d'abord si `gapsY` découpe le bloc en ≥ 2 rangées horizontales répétées de fiches/lignes
    //    (ex. matchs ESPN empilés verticalement, lignes de boîte de réception, résultats horizontaux) :
    //    chaque bande couvre les deux côtés de `cutX` et a une hauteur similaire (≥ 48px) → ROW-MAJOR (`cutY` d'abord !).
    const strongGapsY = gapsY.filter((g) => g.gap >= 12);
    let isStackedHorizontalRecords = false;
    if (strongGapsY.length >= 1 && cutX.gap < 320) {
      const bounds = [-Infinity, ...strongGapsY.map((g) => g.pos), Infinity];
      const bands: Array<{ h: number; count: number; spansCutX: boolean }> = [];
      for (let b = 0; b < bounds.length - 1; b++) {
        const bIds = ids.filter((i) => {
          const cy = rectOf(i)[1] + rectOf(i)[3] * 0.5;
          return cy >= bounds[b] && cy < bounds[b + 1];
        });
        if (bIds.length < 3) continue;
        const bMinY = Math.min(...bIds.map((i) => rectOf(i)[1]));
        const bMaxY = Math.max(...bIds.map((i) => rectOf(i)[1] + rectOf(i)[3]));
        const hasL = bIds.some((i) => rectOf(i)[0] + rectOf(i)[2] * 0.5 < cutX.pos);
        const hasR = bIds.some((i) => rectOf(i)[0] + rectOf(i)[2] * 0.5 >= cutX.pos);
        bands.push({ h: bMaxY - bMinY, count: bIds.length, spansCutX: hasL && hasR });
      }
      const spanningBands = bands.filter((b) => b.spansCutX && b.h >= 46);
      if (spanningBands.length >= 2) {
        const hs = spanningBands.map((b) => b.h);
        const minH = Math.min(...hs);
        const maxH = Math.max(...hs);
        // Si les bandes horizontales sont répétitives/comparables (ex. cartes de matchs ou lignes de fiches), garder chaque ligne entière !
        if (minH >= 46 && maxH / Math.max(1, minH) <= 2.6) {
          isStackedHorizontalRecords = true;
        }
      }
    }

    // 2) Vérifier si `leftX` et `rightX` sont des colonnes appariées ligne-par-ligne (ex. Équipe ↔ Score dans un match, Clé ↔ Valeur)
    const leftX = ids.filter((i) => rectOf(i)[0] + rectOf(i)[2] * 0.5 < cutX.pos);
    const rightX = ids.filter((i) => rectOf(i)[0] + rectOf(i)[2] * 0.5 >= cutX.pos);
    const spanY = (arr: number[]) =>
      arr.length >= 2
        ? Math.max(...arr.map((i) => rectOf(i)[1] + rectOf(i)[3])) - Math.min(...arr.map((i) => rectOf(i)[1]))
        : 0;
    const spanX = (arr: number[]) =>
      arr.length >= 1
        ? Math.max(...arr.map((i) => rectOf(i)[0] + rectOf(i)[2])) - Math.min(...arr.map((i) => rectOf(i)[0]))
        : 0;
    const countDistinctRows = (arr: number[]) => {
      const ys = arr.map((i) => rectOf(i)[1] + rectOf(i)[3] * 0.5).sort((a, b) => a - b);
      let rows = 0;
      let prev = -9999;
      for (const y of ys) {
        if (y - prev > 14) { rows++; prev = y; }
      }
      return rows;
    };
    const leftRows = countDistinctRows(leftX);
    const rightRows = countDistinctRows(rightX);
    const isShortPairedRows =
      !isStackedHorizontalRecords &&
      leftRows <= 3 &&
      rightRows <= 3 &&
      Math.max(spanY(leftX), spanY(rightX)) < 110 &&
      leftX.some((l) =>
        rightX.some((r) => Math.abs((rectOf(l)[1] + rectOf(l)[3] * 0.5) - (rectOf(r)[1] + rectOf(r)[3] * 0.5)) <= 12),
      );

    // 3) Vérifier si `cutX` sépare de vraies colonnes/cartes multi-lignes homogènes côte à côte (ex. grilles produit Amazon/Shopify, cartes Apple)
    //    Loi Anti-Découpe de Gouttière : une colonne étroite de rangs (`1. 2. 3.`), cases ou avatars (`spanX < 80 px`
    //    ou `< 18 %` de la largeur appariée ligne-à-ligne avec `rightX`) n'est JAMAIS une colonne de lecture autonome !
    const leftW = spanX(leftX);
    const rightW = spanX(rightX);
    const leftPairedCount = leftX.filter((l) => {
      const ly = rectOf(l)[1] + rectOf(l)[3] * 0.5;
      return rightX.some((r) => Math.abs((rectOf(r)[1] + rectOf(r)[3] * 0.5) - ly) <= 14);
    }).length;
    const isLeadingGutterCol =
      leftW < 80 ||
      rightW < 80 ||
      (leftW < Math.min(120, blockW * 0.18) && leftRows >= 3 && leftPairedCount >= Math.ceil(leftX.length * 0.5));
    const isMultiRowColumns =
      !isStackedHorizontalRecords &&
      !isShortPairedRows &&
      !isLeadingGutterCol &&
      leftX.length >= 2 &&
      rightX.length >= 2 &&
      spanY(leftX) >= 95 &&
      spanY(rightX) >= 95;
    const isMajorHorizontalBreak = cutY.gap >= 56 && cutY.gap > cutX.gap * 2.2;
    const isTallTwoColumnLayout =
      !isStackedHorizontalRecords &&
      !isShortPairedRows &&
      !isLeadingGutterCol &&
      spanY(leftX) >= 110 &&
      spanY(rightX) >= 110 &&
      leftW >= 80 &&
      rightW >= 80 &&
      cutX.gap >= cutY.gap * 1.25 &&
      cutX.gap >= 24;

    if ((isMultiRowColumns && cutX.gap >= 6 && !isMajorHorizontalBreak) || isTallTwoColumnLayout) {
      useX = true;
      cut = cutX;
    } else {
      useX = false;
      cut = cutY;
    }
  } else {
    let bestPeel: { pos: number; gap: number; score: number } | null = null;
    for (const g of gapsY) {
      const above: number[] = [];
      const below: number[] = [];
      for (const i of ids) {
        const r = rectOf(i);
        if (r[1] + r[3] * 0.5 < g.pos) above.push(i);
        else below.push(i);
      }
      if (!above.length || !below.length) continue;
      const aboveSpan = above.every(isSpanning);
      const belowSpan = below.every(isSpanning);
      const unlocksX =
        (above.length >= 2 && bestGap(above, 'x', 6) !== null) ||
        (below.length >= 2 && bestGap(below, 'x', 6) !== null);
      if (unlocksX || (aboveSpan && !belowSpan) || (belowSpan && !aboveSpan)) {
        const sc = (unlocksX ? 2000 : 1000) + g.gap;
        if (!bestPeel || sc > bestPeel.score) bestPeel = { pos: g.pos, gap: g.gap, score: sc };
      }
    }
    useX = false;
    cut = bestPeel ? { pos: bestPeel.pos, gap: bestPeel.gap } : (cutY ?? gapsY[0]);
  }

  if (!cut) return sortReading(ids);
  const left: number[] = [];
  const right: number[] = [];
  for (const i of ids) {
    const r = rectOf(i);
    const c = useX ? r[0] + r[2] * 0.5 : r[1] + r[3] * 0.5;
    if (c < cut.pos) left.push(i);
    else right.push(i);
  }
  if (!left.length || !right.length) return sortReading(ids);
  return [...xyCut2DTo1D(left, nodes, depth + 1), ...xyCut2DTo1D(right, nodes, depth + 1)];
}

// ── 2. Formatage compact & expressif d'un contrôle interactif Cyclade-1 ──

function isFormControl(nd: CycladeNode): boolean {
  const a = nd.atom;
  const ra = (a.roleAttr || '').toLowerCase();
  return Boolean(
    a.isNativeInput ||
      a.isNativeSelect ||
      a.isNativeCheckRadio ||
      a.isEditable ||
      a.tag === 'TEXTAREA' ||
      ra === 'combobox' ||
      ra === 'listbox' ||
      ra === 'textbox' ||
      ra === 'searchbox' ||
      ra === 'checkbox' ||
      ra === 'radio' ||
      ra === 'switch' ||
      ra === 'slider' ||
      ra === 'spinbutton' ||
      nd.role40 === 'SEARCH_INPUT' ||
      nd.role40 === 'TEXT_INPUT' ||
      nd.role40 === 'PASSWORD_INPUT' ||
      nd.role40 === 'NUMERIC_CURRENCY_INPUT' ||
      nd.role40 === 'DATE_TIME_INPUT' ||
      nd.role40 === 'SELECT_DROPDOWN' ||
      nd.role40 === 'COMBOBOX_ASYNC' ||
      nd.role40 === 'CHECKBOX_SWITCH' ||
      nd.role40 === 'RADIO_OPTION' ||
      nd.role40 === 'RANGE_SLIDER' ||
      nd.role40 === 'STEPPER_CONTROL' ||
      nd.role40 === 'FILE_UPLOAD',
  );
}

function hasMeaningfulVisibleText(rawTxt: string): boolean {
  const txt = rawTxt.trim();
  return txt.length > 0 && !/^[\uE000-\uF8FF\uFE00-\uFE0F\u200B-\u200D\uFFF0-\uFFFF]+$/.test(txt);
}

function isPureIconNode(nd: CycladeNode): boolean {
  const a = nd.atom;
  const noText = !hasMeaningfulVisibleText(a.texte);
  return (
    a.tag === 'SVG' ||
    a.tag === 'IMG' ||
    a.tag === 'I' ||
    a.tag === 'SL-ICON' ||
    (noText && (nd.role40 === 'ICON_BUTTON' || Boolean(nd.iconConcept)))
  );
}

function controlKindTag(nd: CycladeNode): string {
  const a = nd.atom;
  const it = (a.inputType || '').toLowerCase();
  const ra = (a.roleAttr || '').toLowerCase();
  if (a.tag === 'SELECT') return 'select';
  if (ra === 'combobox' || nd.role40 === 'COMBOBOX_ASYNC') return 'combobox';
  if (it === 'checkbox' || ra === 'checkbox' || ra === 'switch') return 'checkbox';
  if (it === 'radio' || ra === 'radio') return 'radio';
  if (it === 'range' || ra === 'slider' || nd.role40 === 'RANGE_SLIDER') return 'slider';
  if (it === 'file' || nd.role40 === 'FILE_UPLOAD') return 'file';
  if (it === 'search' || ra === 'searchbox' || nd.role40 === 'SEARCH_INPUT') return 'search';
  if (it === 'password' || nd.role40 === 'PASSWORD_INPUT') return 'password';
  if (it === 'date' || it === 'time' || it === 'datetime-local') return it;
  if (a.isEditable && !a.isNativeInput && a.tag !== 'TEXTAREA') return 'editor';
  if (a.tag === 'TEXTAREA') return 'textarea';
  if (nd.role40 === 'SELECT_DROPDOWN') return 'select';
  if (nd.role40 === 'CHECKBOX_SWITCH') return 'checkbox';
  if (nd.role40 === 'RADIO_OPTION') return 'radio';
  if (isFormControl(nd)) return 'input';
  if (a.roleAttr === 'tab' || nd.role40 === 'TAB') return 'tab';
  if (!hasMeaningfulVisibleText(a.texte) && (nd.role40 === 'ICON_BUTTON' || Boolean(nd.iconConcept))) return 'icon';
  if (
    a.isNativeButton ||
    ra === 'button' ||
    ra === 'menuitem' ||
    ra === 'menuitemradio' ||
    ra === 'menuitemcheckbox' ||
    ra === 'option' ||
    ra === 'treeitem' ||
    nd.role40 === 'PRIMARY_CTA' ||
    nd.role40 === 'COMMIT_CTA' ||
    nd.role40 === 'ACTION_BUTTON' ||
    nd.role40 === 'OBSTACLE_EXIT' ||
    nd.role40 === 'DISCLOSURE_TOGGLE'
  ) {
    return 'btn';
  }
  return 'link';
}

function isMeaningfulDelta(nd: CycladeNode, world: CycladeWorld, suppressAllDelta: boolean): boolean {
  if (suppressAllDelta || !world.temporalMode || nd.delta8 === 'UNCHANGED' || nd.deltaConf < 0.50) return false;
  if (nd.delta8 === 'FIELD_FILLED') {
    const hasVal = Boolean(
      (nd.liveValue && nd.liveValue.trim()) ||
        (nd.atom.valeur && nd.atom.valeur.trim()) ||
        (nd.atom.isEditable && nd.atom.texte.trim()),
    );
    if (!hasVal) return false;
  }
  if (
    nd.delta8 === 'FIELD_FILLED' ||
    nd.delta8 === 'VALUE_REFORMATTED' ||
    nd.delta8 === 'STATE_UNLOCKED' ||
    nd.delta8 === 'STATE_LOCKED'
  ) {
    return isFormControl(nd) || nd.atom.isNativeButton;
  }
  return true;
}

function formatInteractiveToken(
  nd: CycladeNode,
  world: CycladeWorld,
  opts: {
    includeUrls?: boolean;
    compact?: boolean;
    inlineLabel?: string;
    suppressDelta?: boolean;
    taintedValues?: ReadonlySet<string>;
    taintedBackendIds?: ReadonlySet<number>;
  } = {},
): string {
  const a = nd.atom;
  const kind = controlKindTag(nd);
  const rawLbl = opts.inlineLabel ?? world.labelOf(nd.idx);
  const lbl = cleanInline(rawLbl, opts.compact ? 96 : 120);
  const flags: string[] = [];

  if (a.frameOrigin === 'cross-origin') flags.push('oopif');
  else if (a.inShadowDom === 'closed') flags.push('closed-shadow');

  const isCheck = kind === 'checkbox' || kind === 'radio';
  const isDisabled = a.disabled || nd.guard.isDisabled;
  const isRequired = a.required || nd.state12.required >= 0.60;
  const isInvalid = nd.guard.isInvalid;
  const isExpanded = a.expanded === true || nd.state12.expanded >= 0.60;
  const isCollapsed =
    !isExpanded &&
    !isFormControl(nd) &&
    !isCheck &&
    (a.expanded === false ||
      a.tag === 'SUMMARY' ||
      (nd.role40 === 'FILTER_GROUP' && (a.isNativeButton || a.roleAttr === 'button' || a.hasChevronCue || a.isToggle)) ||
      (nd.role40 === 'DISCLOSURE_TOGGLE' && (a.hasChevronCue || a.isToggle)));
  const isSelected =
    a.selected === true ||
    ((a.roleAttr === 'menuitemradio' || a.roleAttr === 'menuitemcheckbox') && a.checked === true) ||
    ((kind === 'tab' || nd.role40 === 'TAB' || nd.role40 === 'NAV_LINK' || nd.role40 === 'FILTER_OPTION') &&
      nd.state12.selected >= 0.72);

  if (isCheck) {
    const chk = a.checked === true || (a.checked !== false && nd.state12.checked >= 0.60);
    flags.push(chk ? 'checked' : 'unchecked');
  }
  if (isSelected && !isCheck) flags.push('selected');
  if (isExpanded) flags.push('expanded');
  else if (isCollapsed) flags.push('collapsed');
  if (isDisabled) {
    const unlockers = world.edges.unlockedBy.get(nd.idx) ?? [];
    const visUnl = unlockers.filter((u) => world.nodes[u] && !world.nodes[u].atom.occluded).slice(0, 3);
    flags.push(visUnl.length ? `disabled ← ${visUnl.map((u) => `@${u}`).join(',')}` : 'disabled');
  }
  if (nd.state12.loading >= 0.65) flags.push('loading');

  const errIds = isInvalid ? (world.edges.errorsOf.get(nd.idx) ?? []) : [];
  const errTxt = errIds
    .map((ei) => {
      const en = world.nodes[ei]?.atom;
      if (!en || en.occluded || en.opticallyInvisible || (a.inViewport && !en.inViewport)) return '';
      return cleanInline(en.texte || '', 72);
    })
    .find((t) => t.length > 0);
  if (errTxt) flags.push(`invalid:${JSON.stringify(errTxt)}`);
  else if (isInvalid) flags.push('invalid');

  const effGuard = evaluateEffectiveCommitGuard(world, nd);
  const commitishLabel = isLikelyCommitLabel(rawLbl);
  if (effGuard.requiresConfirmation) {
    flags.push('⚡COMMIT');
  } else if (
    !commitishLabel &&
    a.zPlane >= 1 &&
    !isFormControl(nd) &&
    !a.isNativeLink &&
    nd.iconConcept !== 'search' &&
    nd.iconConcept !== 'edit' &&
    ((nd.role40 === 'OBSTACLE_EXIT' && nd.roleConf >= 0.55) ||
      (nd.causal8 === 'DISMISS_OVERLAY' && nd.causalConf >= 0.60))
  ) {
    flags.push('✕DISMISS');
  } else if (!commitishLabel && nd.causal8 === 'OPEN_OVERLAY' && nd.causalConf >= 0.62 && !isFormControl(nd)) {
    flags.push('◫OPEN');
  }

  if (!opts.compact) {
    const en = (world.edges.enables.get(nd.idx) ?? []).filter((d) => world.nodes[d] && !world.nodes[d].atom.occluded).slice(0, 2);
    if (en.length) flags.push(`→enables ${en.map((d) => `@${d}`).join(',')}`);
    const rev = (world.edges.reveals.get(nd.idx) ?? [])
      .filter((d) => world.nodes[d] && !world.nodes[d].atom.occluded && !en.includes(d))
      .slice(0, 2);
    if (rev.length) flags.push(`→reveals ${rev.map((d) => `@${d}`).join(',')}`);
  }

  if (isMeaningfulDelta(nd, world, Boolean(opts.suppressDelta))) {
    flags.push(`Δ ${nd.delta8}`);
  }

  let valPart = '';
  let valDuplicatesLbl = false;
  if (isFormControl(nd) && !isCheck && !a.isNativeCheckRadio) {
    // Sur un éditeur `contenteditable` (`kind === 'editor'`), le contenu tapé vit dans `a.texte`, pas `a.valeur`
    // Parité Perceptuelle P0-2 : ne JAMAIS exposer `liveValue` / `a.valeur` d'un champ hors-viewport,
    // blanc-sur-blanc (`contrast < 1.8`), `color: transparent` (`fg[3] < 0.25`) ou `font-size: 0` (`< 6px`).
    const valueOpticallyAudited = !nd.valueOpticallyHidden && isControlValueOpticallyVisible(a);
    const rawVal =
      kind === 'slider' && (a.ariaValuetext || a.ariaValuenow || nd.liveValue || a.valeur)
        ? (a.ariaValuetext || a.ariaValuenow || nd.liveValue || a.valeur || '')
        : !valueOpticallyAudited
          ? ''
          : kind === 'editor' && !a.valeur
            ? a.texte.trim() !== lbl && a.texte.trim() !== (a.placeholder || '').trim()
              ? a.texte
              : ''
            : nd.liveValue || a.valeur || '';
    const isRichMulti = kind === 'textarea' || kind === 'editor';
    const maxValLen = isRichMulti ? 320 : /^https?:\/\//i.test(rawVal.trim()) ? 180 : 96;
    const v = cleanInline(rawVal, maxValLen);
    const isBtnInput = a.tag === 'INPUT' && /^(?:submit|button|reset|image)$/.test(a.inputType);
    if (v && !isBtnInput) {
      let isTainted = a.inputType === 'password' || Boolean(opts.taintedBackendIds?.has(a.backendId));
      if (!isTainted && opts.taintedValues && opts.taintedValues.size > 0) {
        const trimmedRaw = rawVal.trim();
        if (opts.taintedValues.has(trimmedRaw)) {
          isTainted = true;
        } else {
          for (const sec of opts.taintedValues) {
            if (sec.length >= 4 && trimmedRaw.includes(sec)) {
              isTainted = true;
              break;
            }
          }
        }
      }
      valPart = isTainted ? ' = "•••"' : ` = ${JSON.stringify(v)}`;
      if (isRichMulti && lbl && normCmp(lbl) === normCmp(rawVal)) {
        valDuplicatesLbl = true;
      }
    } else if (!v && a.placeholder && cleanInline(a.placeholder, 48).toLowerCase() !== lbl.toLowerCase()) {
      valPart = ` ph=${JSON.stringify(cleanInline(a.placeholder, 40))}`;
    }
    if (a.minAttr !== undefined || a.maxAttr !== undefined) {
      valPart += ` (${a.minAttr ?? ''}..${a.maxAttr ?? ''})`;
    }
  }

  let core: string;
  if (kind === 'icon') {
    const iconName = nd.iconConcept || lbl || 'icon';
    core = `@${nd.idx} icon:${iconName}`;
  } else if (kind === 'link') {
    const urlHint =
      opts.includeUrls && a.href && !a.href.startsWith('#') && !/^javascript:/i.test(a.href)
        ? ` -> ${cleanInline(a.href, 64)}`
        : '';
    core = `@${nd.idx} ${lbl ? quoteShort(lbl, opts.compact ? 96 : 120) : 'link'}${urlHint}`;
  } else {
    const reqStar = isRequired && isFormControl(nd) ? '*' : '';
    const shownLbl = valDuplicatesLbl ? '' : lbl;
    core = `@${nd.idx} ${kind}${shownLbl ? ` ${quoteShort(shownLbl, opts.compact ? 80 : 96)}${reqStar}` : reqStar}${valPart}`;
  }

  return flags.length ? `[${core} | ${flags.join(' · ')}]` : `[${core}]`;
}

// ── 3. Loi 1 (Absorption Enceinte Interactive 2D) & Loi 2 (Épissure Inline Prose ↔ Liens) ──

interface GeometricFusionResult {
  absorbed: Set<number>;
  /** Texte de prose enrichi avec les liens `[@id texte]` épissés inline. */
  splicedProseText: Map<number, string>;
}

function apply2DEnclosureAndProseFusion(inViewIds: number[], world: CycladeWorld): GeometricFusionResult {
  const absorbed = new Set<number>();
  const splicedProseText = new Map<number, string>();

  // Trier par aire décroissante pour que les parents englobants absorbent leurs enfants avant toute sous-fusion
  const byAreaDesc = [...inViewIds].sort(
    (a, b) => areaOf(world.nodes[b].atom.docRect) - areaOf(world.nodes[a].atom.docRect),
  );

  // LOI 1 : Absorption par enceinte interactive (`<a|button|tab|label>` englobe ses `<span>` + `<svg>` décoratifs)
  // Un simple `<div>` conteneur de mise en page (`role40 === 'NOISE'`, pas de balise/rôle interactif natif) ne doit JAMAIS
  // absorber les vrais contrôles enfants (ex. barres d'outils Google Flights / React / Wiz à délégation d'événements).
  const isSemanticActionEl = (a: CycladeNode['atom']): boolean => {
    const ra = (a.roleAttr || '').toLowerCase();
    return Boolean(
      a.isNativeLink ||
        a.isNativeButton ||
        a.tag === 'LABEL' ||
        a.tag === 'SUMMARY' ||
        ra === 'button' ||
        ra === 'link' ||
        ra === 'tab' ||
        ra === 'menuitem' ||
        ra === 'menuitemradio' ||
        ra === 'menuitemcheckbox' ||
        ra === 'treeitem' ||
        ra === 'option',
    );
  };

  // LOI 1-pre : Loi d'Atomicité des Contrôles Interactifs & dissolution des conteneurs structurels.
  // Tout conteneur (`DIV`/`SECTION`/`FORM`/`UL`/`NAV`/`MAIN`/`DIALOG`, y compris un conteneur modal portant
  // `role="button"` comme Algolia DocSearch) qui englobe un champ de formulaire OU ≥ 2 contrôles interactifs
  // sémantiques distincts (`<a>`, `<button>`, `option`, `link`, `menuitem`) est par nature un conteneur composite,
  // JAMAIS un bouton atomique — il est dissous afin que chaque contrôle enfant conserve son propre `@id` !
  const isContainerRole = (ra: string): boolean =>
    /^(?:dialog|alertdialog|listbox|menu|menubar|combobox|radiogroup|group|region|navigation|main|search|list)$/i.test(ra);
  const preservedWrapperLabelIds = new Set<number>();
  for (const pid of byAreaDesc) {
    if (absorbed.has(pid)) continue;
    const p = world.nodes[pid];
    const pa = p.atom;
    if (isFormControl(p)) continue;
    const pra = (pa.roleAttr || '').toLowerCase();
    const isWrapperTag =
      pa.tag === 'DIV' ||
      pa.tag === 'SECTION' ||
      pa.tag === 'ARTICLE' ||
      pa.tag === 'LI' ||
      pa.tag === 'FORM' ||
      pa.tag === 'UL' ||
      pa.tag === 'OL' ||
      pa.tag === 'NAV' ||
      pa.tag === 'MAIN' ||
      pa.tag === 'DIALOG' ||
      pa.tag === 'ASIDE';
    const isSemanticEl = isSemanticActionEl(pa);
    if (!isWrapperTag && !isContainerRole(pra) && !isSemanticEl) continue;
    const pRect = pa.docRect;
    const pArea = areaOf(pRect);
    let formChildCount = 0;
    let realChildCount = 0;
    const enclosedFormIds: number[] = [];
    for (const cid of inViewIds) {
      if (cid === pid || absorbed.has(cid)) continue;
      const c = world.nodes[cid];
      if (c.atom.zPlane !== pa.zPlane) continue;
      const cIsForm = isFormControl(c);
      const cIsSem = isSemanticActionEl(c.atom);
      if (!cIsForm && !cIsSem) continue;
      if (areaOf(c.atom.docRect) <= pArea * 1.02 && rectEncloses(pRect, c.atom.docRect, 6)) {
        if (cIsForm) {
          formChildCount++;
          enclosedFormIds.push(cid);
        }
        realChildCount++;
        if (realChildCount >= 2 || (formChildCount >= 1 && pa.tag !== 'LABEL')) break;
      }
    }
    if (isSemanticEl) {
      // Un nœud portant `role="button"` ou `<button>`/`<a>` qui englobe un `<input>`/`<select>` OU ≥ 2 contrôles
      // interactifs distincts (ex. DocSearch-Container 1280×800 `role="button"`) est un conteneur composite → dissoudre !
      // Exception Parité Perceptuelle : un `<label>` englobant géométriquement UN seul contrôle de formulaire (aucun
      // autre contrôle enfant) dont le libellé rendu (ex. `aria-label="Toggle Todo"` ou `"Unpaid"` vs `"Paid"`) ne
      // couvre PAS son texte visible par frontière de mots ne doit jamais être supprimé silencieusement.
      const labelHasUncoveredVisibleText =
        pa.tag === 'LABEL' &&
        formChildCount === 1 &&
        realChildCount === 1 &&
        (() => {
          const pNorm = normCmp(pa.texte);
          if (!pNorm) return false;
          const fid = enclosedFormIds[0];
          const fNode = world.nodes[fid];
          return !coversRenderedLabelText(world.labelOf(fid), renderedLabelMaxLen(fNode), pNorm);
        })();
      if (labelHasUncoveredVisibleText) {
        preservedWrapperLabelIds.add(pid);
      } else if (formChildCount >= 1 || realChildCount >= 2) {
        absorbed.add(pid);
      }
    } else if (
      (p.role40 === 'NOISE' && realChildCount >= 1) ||
      (p.interactive && realChildCount >= 1) ||
      realChildCount >= 2 ||
      (isContainerRole(pra) && realChildCount >= 1)
    ) {
      absorbed.add(pid);
    }
  }

  for (const pid of byAreaDesc) {
    if (absorbed.has(pid)) continue;
    const p = world.nodes[pid];
    if (!p.interactive || isFormControl(p)) continue;
    const pa = p.atom;
    const pra = (pa.roleAttr || '').toLowerCase();
    if (!isSemanticActionEl(pa) && (p.role40 === 'NOISE' || isContainerRole(pra))) continue;
    const pRect = pa.docRect;
    const pArea = areaOf(pRect);
    const pNorm = normCmp(world.labelOf(pid));
    if (!pNorm) continue;

    for (const cid of inViewIds) {
      if (cid === pid || absorbed.has(cid)) continue;
      const c = world.nodes[cid];
      const ca = c.atom;
      if (ca.zPlane !== pa.zPlane) continue;
      if (isFormControl(c)) continue;
      // Ne jamais laisser un conteneur non-sémantique (ou un `<div>`/`<span>` non natif) absorber un vrai `<button>` ou `<a href>`
      if (!isSemanticActionEl(pa) && isSemanticActionEl(ca)) continue;
      if (!pa.isNativeButton && !pa.isNativeLink && (ca.isNativeButton || ca.isNativeLink)) continue;
      // Ne jamais absorber un bouton/lien distinct pointant vers un autre href (ex. bouton enfant dans un bandeau)
      if (ca.isNativeLink && pa.isNativeLink && ca.href && pa.href && ca.href !== pa.href) continue;
      if (ca.isNativeButton && pa.isNativeLink) continue;

      const cRect = ca.docRect;
      const cArea = areaOf(cRect);
      if (cArea > pArea * 1.02) continue;
      if (!rectEncloses(pRect, cRect, 5)) continue;

      const cNorm = normCmp(c.atom.texte);
      const isDecorIcon = isPureIconNode(c) && cArea <= pArea * 0.6;
      const textCovered =
        cNorm.length > 0 &&
        (preservedWrapperLabelIds.has(pid)
          ? coversRenderedLabelText(world.labelOf(pid), renderedLabelMaxLen(p), cNorm)
          : pNorm.includes(cNorm));
      const emptyChild = cNorm.length === 0;
      // Préserver les dates `<time>` et images éditoriales visibles `>= 64×64` portant un `alt` distinct
      // lorsqu'ils ne sont pas déjà couverts par le texte de l'enceinte interactive parente !
      const isUncoveredTime = ca.tag === 'TIME' && cNorm.length >= 2 && !textCovered;
      const isUncoveredRichMediaAlt =
        (ca.tag === 'IMG' || ca.tag === 'VIDEO') &&
        cRect[2] >= 64 &&
        cRect[3] >= 64 &&
        cNorm.length >= 4 &&
        !textCovered &&
        !/^(?:logo|icon|avatar|banner|image|photo|thumbnail|spacer|bullet)$/i.test(ca.texte.trim());
      if (isUncoveredTime || isUncoveredRichMediaAlt) continue;
      // Un `<label>` préservé uniquement parce qu'il englobe un contrôle de formulaire au libellé distinct
      // ne doit jamais absorber un nœud de prose indépendant dont le texte n'est pas couvert par le label.
      if (preservedWrapperLabelIds.has(pid) && !isDecorIcon && !textCovered && !emptyChild) continue;
      if (isDecorIcon || textCovered || emptyChild || !c.interactive) {
        absorbed.add(cid);
      }
    }
  }

  // LOI 1b : Absorption des icônes purement décoratives posées juste à côté (0..18 px) d'un lien/item de menu
  // qui partage la même ligne et le même conteneur/bande (ex. chevrons `>` sur Stripe/HuggingFace)
  for (const cid of inViewIds) {
    if (absorbed.has(cid)) continue;
    const c = world.nodes[cid];
    if (!isPureIconNode(c)) continue;
    const ca = c.atom;
    // Un vrai bouton-icône autonome (`<button>` / `aria-label` explicite / `OBSTACLE_EXIT`) est toujours préservé !
    if (ca.isNativeButton || c.role40 === 'OBSTACLE_EXIT' || c.causal8 === 'DISMISS_OVERLAY') continue;
    if (ca.texte.trim().length >= 3) continue; // vrai aria-label/alt explicite (ex. "Compute input button")
    const cr = ca.docRect;
    if (cr[2] > 28 || cr[3] > 28) continue;
    // Si un lien/bouton textuel non-absorbé est collé à ≤ 14 px sur la même ligne Y, ce `<svg>` 16×16 est une puce/chevron décorative !
    const ccy = cr[1] + cr[3] * 0.5;
    const adjacentToLabeledItem = inViewIds.some((oid) => {
      if (oid === cid || absorbed.has(oid)) return false;
      const o = world.nodes[oid];
      if (!o.interactive || isPureIconNode(o)) return false;
      if (o.atom.zPlane !== ca.zPlane) return false;
      if (world.labelOf(oid).length < 2) return false;
      const or = o.atom.docRect;
      const ocy = or[1] + or[3] * 0.5;
      if (Math.abs(ocy - ccy) > Math.max(14, or[3] * 0.6)) return false;
      const hGap = Math.max(cr[0] - (or[0] + or[2]), or[0] - (cr[0] + cr[2]));
      return hGap >= -6 && hGap <= 18;
    });
    if (adjacentToLabeledItem) absorbed.add(cid);
  }

  // LOI 1c : Déduplication d'enceinte non-interactive + fragments de prix redondants (ex. `EUR` + `36` + `99` déjà inclus dans `EUR 36 99`)
  for (const pid of byAreaDesc) {
    if (absorbed.has(pid)) continue;
    const p = world.nodes[pid];
    const pa = p.atom;
    const pNorm = normCmp(p.interactive ? world.labelOf(pid) : pa.texte);
    if (!pNorm) continue;
    const pRect = pa.docRect;
    const pArea = areaOf(pRect);

    for (const cid of inViewIds) {
      if (cid === pid || absorbed.has(cid)) continue;
      const c = world.nodes[cid];
      if (c.atom.zPlane !== pa.zPlane) continue;
      if (isFormControl(c)) continue;
      const cRect = c.atom.docRect;
      const cNorm = normCmp(c.atom.texte);
      const enclosed = areaOf(cRect) <= pArea * 1.05 && rectEncloses(pRect, cRect, 8);
      // Cas général des liens inline (`<a>` hauteur ≤ 24px) contenant un `<span>` en plus grande police qui dépasse verticalement
      // (ex. prix formatés `EUR` + `11` + `09` ou `EUR 13 85` déjà inclus dans le lien `EUR 11 09` / `EUR 13 85 List: EUR30.51`)
      const inlineSpanOverlap =
        pa.isNativeLink &&
        !c.atom.isNativeButton &&
        !c.atom.isNativeLink &&
        pRect[3] <= 26 &&
        cRect[0] >= pRect[0] - 4 &&
        cRect[0] + cRect[2] <= pRect[0] + pRect[2] + 6 &&
        cRect[1] + cRect[3] >= pRect[1] - 4 &&
        cRect[1] <= pRect[1] + pRect[3] + 4 &&
        cNorm.length > 0 &&
        cNorm.length <= pNorm.length &&
        pNorm.includes(cNorm);

      if (!enclosed && !inlineSpanOverlap) continue;
      // Si les deux sont non-interactifs, ou si le parent porte un prix/note complet englobant un fragment redondant
      const isPriceFrag =
        p.interactive &&
        c.interactive &&
        cNorm.length > 0 &&
        (cNorm.length <= 6 || inlineSpanOverlap) &&
        cNorm.length <= pNorm.length &&
        pNorm.includes(cNorm) &&
        !c.atom.isNativeButton;
      if ((!p.interactive && !c.interactive && (cNorm.length === 0 || pNorm.includes(cNorm))) || isPriceFrag || inlineSpanOverlap) {
        absorbed.add(cid);
      }
    }
  }

  // LOI 2 : Épissure Inline des liens `<a>` géométriquement inclus dans un bloc de prose `<p>` / `<li>`
  // Utilise des slots Unicode privés `\uE000k\uE001` pour éviter toute collision de crochets (ex. `[2]`, `[n 1]`).
  for (const pid of byAreaDesc) {
    if (absorbed.has(pid)) continue;
    const p = world.nodes[pid];
    if (p.interactive) continue;
    const pa = p.atom;
    const rawProse = cleanInline(pa.texte, 950);
    if (rawProse.length < 24) continue;
    const pRect = pa.docRect;

    const innerLinks: CycladeNode[] = [];
    for (const lid of inViewIds) {
      if (lid === pid || absorbed.has(lid)) continue;
      const l = world.nodes[lid];
      if (l.atom.zPlane !== pa.zPlane) continue;
      if (!rectEncloses(pRect, l.atom.docRect, 12)) continue;
      if (l.interactive && !isFormControl(l)) {
        const lt = cleanInline(world.labelOf(lid), 80);
        if (lt.length >= 2 && rawProse.includes(lt)) {
          innerLinks.push(l);
        } else if (isPureIconNode(l) && !l.atom.isNativeButton) {
          absorbed.add(lid);
        }
      } else if (!l.interactive) {
        const st = cleanInline(l.atom.texte, 200);
        if (st && rawProse.includes(st)) absorbed.add(lid);
      }
    }

    if (innerLinks.length > 0) {
      innerLinks.sort((a, b) => world.labelOf(b.idx).length - world.labelOf(a.idx).length);
      let work = rawProse;
      const slots: string[] = [];
      for (const l of innerLinks) {
        const lt = cleanInline(world.labelOf(l.idx), 80);
        const pos = work.indexOf(lt);
        if (pos >= 0) {
          const extra = evaluateEffectiveCommitGuard(world, l).requiresConfirmation ? ' ⚡COMMIT' : '';
          const slotIdx = slots.length;
          slots.push(`[@${l.idx} ${lt}${extra}]`);
          work = `${work.slice(0, pos)}\uE000${slotIdx}\uE001${work.slice(pos + lt.length)}`;
          absorbed.add(l.idx);
        }
      }
      if (slots.length > 0) {
        const expanded = work.replace(/\uE000(\d+)\uE001/g, (_, k) => slots[Number(k)] ?? '');
        splicedProseText.set(pid, expanded);
      }
    }
  }

  return { absorbed, splicedProseText };
}

// ── 4. Loi 4 : Détection de Tableaux 2D (HTML/ARIA + Grilles Ligne-par-Ligne Alignées en X) ──

function isDomTableNode(nd: CycladeNode): boolean {
  const tag = nd.atom.tag;
  const ra = (nd.atom.roleAttr || '').toLowerCase();
  return (
    tag === 'TH' ||
    tag === 'TD' ||
    ra === 'columnheader' ||
    ra === 'rowheader' ||
    ra === 'cell' ||
    ra === 'gridcell'
  );
}

function isExplicitTableNode(nd: CycladeNode): boolean {
  return (
    isDomTableNode(nd) ||
    nd.role40 === 'TABLE_HEADER' ||
    nd.role40 === 'TABLE_CELL'
  );
}

interface DetectedTable {
  nodeIds: Set<number>;
  rows: number[][];
  minY: number;
}

interface TableRowMeta {
  ids: number[];
  cells: Array<{ ids: number[]; x0: number; x1: number }>;
  cy: number;
  minY: number;
  maxY: number;
  explicitCount: number;
  domTableCount: number;
  hasHeadingOrLongProse: boolean;
  isTightToolbar: boolean;
}

function detect2DTables(nodeIds: number[], world: CycladeWorld): DetectedTable[] {
  if (nodeIds.length < 4) return [];

  const byY = [...nodeIds].sort((a, b) => world.nodes[a].atom.docRect[1] - world.nodes[b].atom.docRect[1]);
  const rawRows: Array<{ ids: number[]; cy: number; minY: number; maxY: number; hasDomTable: boolean }> = [];
  for (const id of byY) {
    const nd = world.nodes[id];
    const r = nd.atom.docRect;
    const cy = r[1] + r[3] * 0.5;
    const idDomTable = isDomTableNode(nd);
    const last = rawRows[rawRows.length - 1];
    // Ne jamais fusionner dans une même ligne un nœud empilé verticalement sous une cellule existante de la MÊME colonne X
    // (ex. cellule `rowspan=2` à gauche face à 2 lignes empilées dans la colonne de droite).
    const stackedBelowSameCol = Boolean(
      last &&
        last.ids.some((eid) => {
          const er = world.nodes[eid].atom.docRect;
          const xOverlap = Math.min(er[0] + er[2], r[0] + r[2]) - Math.max(er[0], r[0]);
          return xOverlap > 4 && r[1] >= er[1] + er[3] * 0.5;
        }),
    );
    const cyMatch = Boolean(
      last &&
        !stackedBelowSameCol &&
        Math.abs(cy - last.cy) <= Math.max(13, Math.min(r[3], last.maxY - last.minY) * 0.65),
    );
    // Cellules HTML/ARIA multi-lignes (`<td>`/`<th>` réels, jamais une simple prédiction neurale isolée) :
    // une cellule courte alignée en haut face à une cellule wrappée (`h <= 240px`) partage son bandeau Y sans chevauchement en X.
    const explicitMultiLineMatch = Boolean(
      last &&
        !cyMatch &&
        !stackedBelowSameCol &&
        (idDomTable || last.hasDomTable) &&
        Math.max(last.maxY, r[1] + r[3]) - Math.min(last.minY, r[1]) <= 240 &&
        Math.min(last.maxY, r[1] + r[3]) - Math.max(last.minY, r[1]) >=
          Math.min(r[3], last.maxY - last.minY) * 0.6 &&
        last.ids.every((eid) => {
          const er = world.nodes[eid].atom.docRect;
          return Math.min(er[0] + er[2], r[0] + r[2]) - Math.max(er[0], r[0]) <= 4;
        }),
    );
    if (last && (cyMatch || explicitMultiLineMatch)) {
      last.ids.push(id);
      last.minY = Math.min(last.minY, r[1]);
      last.maxY = Math.max(last.maxY, r[1] + r[3]);
      last.cy = (last.minY + last.maxY) * 0.5;
      if (idDomTable) last.hasDomTable = true;
    } else {
      rawRows.push({ ids: [id], cy, minY: r[1], maxY: r[1] + r[3], hasDomTable: idDomTable });
    }
  }

  // Construire les cellules visuelles (fusion des fragments collés `dx <= 14px`) pour chaque ligne
  const allRows: TableRowMeta[] = rawRows.map((row) => {
    row.ids.sort((a, b) => world.nodes[a].atom.docRect[0] - world.nodes[b].atom.docRect[0]);
    const cells: Array<{ ids: number[]; x0: number; x1: number }> = [];
    let explicitCount = 0;
    let domTableCount = 0;
    let hasHeadingOrLongProse = false;
    for (const id of row.ids) {
      const nd = world.nodes[id];
      const r = nd.atom.docRect;
      if (isExplicitTableNode(nd)) explicitCount++;
      if (isDomTableNode(nd)) domTableCount++;
      if (
        nd.role40 === 'HEADING_MAIN' ||
        nd.role40 === 'HEADING_SECTION' ||
        /^H[1-3]$/.test(nd.atom.tag) ||
        (!nd.interactive && nd.atom.texte.trim().length > 150)
      ) {
        hasHeadingOrLongProse = true;
      }
      const lastC = cells[cells.length - 1];
      if (lastC && r[0] - lastC.x1 <= 14 && !isExplicitTableNode(nd)) {
        lastC.ids.push(id);
        lastC.x1 = Math.max(lastC.x1, r[0] + r[2]);
      } else {
        cells.push({ ids: [id], x0: r[0], x1: r[0] + r[2] });
      }
    }
    let maxGap = 0;
    for (let k = 1; k < cells.length; k++) {
      maxGap = Math.max(maxGap, cells[k].x0 - cells[k - 1].x1);
    }
    const isTightToolbar = explicitCount === 0 && cells.length >= 4 && maxGap < 24;
    // Si une ligne tabulaire (≥ 3 cellules alignées à gauche) a un seul bloc intrus loin à droite (`gap >= 120px`, ex. titre/article d'une sidebar droite courte sous le fold), l'écarter pour ne pas casser la table !
    if (cells.length >= 4 && !isTightToolbar) {
      const lastCell = cells[cells.length - 1];
      const prevCell = cells[cells.length - 2];
      const lastIsOutlier = lastCell.ids.some((id) => {
        const nd = world.nodes[id];
        return (
          nd.role40 === 'HEADING_MAIN' ||
          nd.role40 === 'HEADING_SECTION' ||
          /^H[1-3]$/.test(nd.atom.tag) ||
          (!nd.interactive && nd.atom.texte.trim().length > 100)
        );
      });
      if (lastIsOutlier && lastCell.x0 - prevCell.x1 >= 120) {
        const removedSet = new Set(lastCell.ids);
        cells.pop();
        row.ids = row.ids.filter((id) => !removedSet.has(id));
        // Recalculer `hasHeadingOrLongProse` et `maxGap` sur la ligne nettoyée
        hasHeadingOrLongProse = row.ids.some((id) => {
          const nd = world.nodes[id];
          return (
            nd.role40 === 'HEADING_MAIN' ||
            nd.role40 === 'HEADING_SECTION' ||
            /^H[1-3]$/.test(nd.atom.tag) ||
            (!nd.interactive && nd.atom.texte.trim().length > 150)
          );
        });
        maxGap = 0;
        for (let k = 1; k < cells.length; k++) {
          maxGap = Math.max(maxGap, cells[k].x0 - cells[k - 1].x1);
        }
      }
    }
    // Ne jamais souder un axe de graphique SVG (`<tspan>`/`<text>`) avec un bloc HTML séparé par un grand vide de graphe !
    const hasSvgText = row.ids.some((id) => world.nodes[id].atom.tag === 'TSPAN' || world.nodes[id].atom.tag === 'TEXT');
    const hasHtmlBlock = row.ids.some((id) => world.nodes[id].atom.tag !== 'TSPAN' && world.nodes[id].atom.tag !== 'TEXT');
    const isChartAxisGap =
      explicitCount === 0 &&
      ((hasSvgText && hasHtmlBlock && maxGap >= 160) || (cells.length === 2 && maxGap >= world.viewport.width * 0.44));
    // Écarter les grilles de cartes multi-colonnes (ex. 4 boutons "Add to basket" ou 4 prix côte à côte sur une grille e-commerce) :
    // une vraie table horizontale ne répète pas ≥ 3 fois le même CTA/prix identique dans une même ligne sans balises `TD`/`TH`.
    const isCardGridRow =
      explicitCount === 0 &&
      cells.length >= 3 &&
      (() => {
        let ctaCols = 0;
        let priceCols = 0;
        for (const c of cells) {
          if (c.ids.some((id) => world.nodes[id].atom.isNativeButton || world.nodes[id].role40 === 'PRIMARY_CTA' || world.nodes[id].role40 === 'COMMIT_CTA')) ctaCols++;
          if (c.ids.some((id) => world.nodes[id].role40 === 'PRICE_VALUE')) priceCols++;
        }
        return ctaCols >= 3 || priceCols >= 3;
      })();
    return {
      ...row,
      cells,
      explicitCount,
      domTableCount,
      hasHeadingOrLongProse: hasHeadingOrLongProse || isChartAxisGap || isCardGridRow,
      isTightToolbar,
    };
  });

  const tables: DetectedTable[] = [];
  let run: TableRowMeta[] = [];

  const flushRun = () => {
    const expSum = run.reduce((acc, r) => acc + r.explicitCount, 0);
    const totalNodes = run.reduce((acc, r) => acc + r.ids.length, 0);
    const isExplicit = expSum >= totalNodes * 0.45 && run.length >= 2;
    const isAlignedListTable = run.length >= 3;
    if (isExplicit || isAlignedListTable) {
      const nodeSet = new Set<number>();
      for (const r of run) for (const id of r.ids) nodeSet.add(id);
      tables.push({
        nodeIds: nodeSet,
        rows: run.map((r) => r.ids),
        minY: run[0].minY,
      });
    }
    run = [];
  };

  for (const row of allRows) {
    const rowH = row.maxY - row.minY;
    const isRowExplicit = row.explicitCount >= Math.max(1, row.ids.length * 0.5);
    const isDomTableRow = row.domTableCount >= 1 && isRowExplicit;
    const colCnt = row.cells.length;
    const maxRowH = isDomTableRow ? 240 : 64;
    // Compter les cellules DOM `rowspan` d'une ligne antérieure du run qui couvrent verticalement `row` sans collision X
    // (maintient les lignes de continuation dans le même tableau Markdown même pour un tableau standard à 2 colonnes).
    let spanningColCount = 0;
    if (run.length > 0 && isDomTableRow && colCnt >= 1) {
      for (const prevRow of run) {
        if (prevRow.domTableCount < 1) continue;
        for (const pid of prevRow.ids) {
          const pr = world.nodes[pid].atom.docRect;
          if (pr[1] > row.minY + 4 || pr[1] + pr[3] < row.minY + 4) continue;
          const overlapsCurX = row.ids.some((rid) => {
            const rr = world.nodes[rid].atom.docRect;
            return Math.min(pr[0] + pr[2], rr[0] + rr[2]) - Math.max(pr[0], rr[0]) > 4;
          });
          if (!overlapsCurX) spanningColCount++;
        }
      }
    }
    const isSpanContinuation = isDomTableRow && spanningColCount >= 1;
    const effectiveColCnt = colCnt + spanningColCount;
    const validRow =
      effectiveColCnt >= 2 &&
      effectiveColCnt <= 10 &&
      rowH <= maxRowH &&
      (isRowExplicit || (!row.hasHeadingOrLongProse && !row.isTightToolbar));

    if (!validRow) {
      flushRun();
      continue;
    }
    if (run.length === 0) {
      if (colCnt >= 2) run.push(row);
      continue;
    }
    const prev = run[run.length - 1];
    const vGap = row.minY - prev.maxY;
    // Pour un tableau DOM réel avec `rowspan`, `prev.maxY` est tiré vers le bas par la cellule fusionnée,
    // mais les cellules de la ligne suivante commencent juste sous les cellules non-fusionnées de `prev`.
    const spanAwareVGap =
      prev.domTableCount >= 1 && row.domTableCount >= 1 && vGap < -4
        ? (() => {
            const nonSpanBottom = Math.min(
              ...prev.ids.map((id) => world.nodes[id].atom.docRect[1] + world.nodes[id].atom.docRect[3]),
            );
            const overlapsPrevCleanly = row.ids.every((rid) => {
              const rr = world.nodes[rid].atom.docRect;
              return prev.ids.every((pid) => {
                const pr = world.nodes[pid].atom.docRect;
                const xOv = Math.min(pr[0] + pr[2], rr[0] + rr[2]) - Math.max(pr[0], rr[0]);
                return xOv <= 4 || rr[1] >= pr[1] + pr[3] - 4;
              });
            });
            return overlapsPrevCleanly ? row.minY - nonSpanBottom : vGap;
          })()
        : vGap;
    const cPrev = prev.cells;
    const cCur = row.cells;
    // Pour les tableaux DOM contenant une ligne de continuation `rowspan` (moins de colonnes physiques que le tableau),
    // comparer les colonnes contre l'union des X connus du run courant afin qu'une ligne complète suivante reste dans le tableau.
    const refCells =
      prev.domTableCount >= 1 && row.domTableCount >= 1
        ? (() => {
            const seenX: Array<{ x0: number; x1: number }> = [];
            for (const r of run) {
              for (const rc of r.cells) {
                if (!seenX.some((s) => Math.abs(s.x0 - rc.x0) <= 20)) {
                  seenX.push({ x0: rc.x0, x1: rc.x1 });
                }
              }
            }
            seenX.sort((a, b) => a.x0 - b.x0);
            return seenX.length > cPrev.length ? seenX : cPrev;
          })()
        : cPrev;
    const sameColCount = Math.abs(cCur.length - refCells.length) <= 1;
    const firstAligned = Math.abs(cCur[0].x0 - refCells[0].x0) <= 36;
    const secondAligned = cCur.length >= 2 && refCells.length >= 2 && Math.abs(cCur[1].x0 - refCells[1].x0) <= 54;
    const lastLeftAligned = Math.abs(cCur[cCur.length - 1].x0 - refCells[refCells.length - 1].x0) <= 64;
    const lastRightAligned = Math.abs(cCur[cCur.length - 1].x1 - refCells[refCells.length - 1].x1) <= 44;
    // Alignement par colonnes partagées (tolère un coin supérieur gauche vide dans une ligne d'en-tête, ex. `[vide] | Starter | 2nd | 3rd | 4th` au-dessus de `LDE | David Bailey | Joseph Ossai | Tyler Baron | -`)
    let sharedXCols = 0;
    for (const cc of cCur) {
      if (refCells.some((pc) => Math.abs(cc.x0 - pc.x0) <= 32)) sharedXCols++;
    }
    const sharedColsAligned =
      (sharedXCols >= 2 && sharedXCols >= Math.min(cCur.length, refCells.length) - 1) ||
      (isSpanContinuation && sharedXCols >= 1 && sharedXCols === cCur.length);
    // Une nouvelle rangée d'en-têtes `TH` après une rangée de données `TD` commence un NOUVEAU tableau (ex. cartes de matchs ESPN)
    const prevHasDataTd = prev.ids.some((id) => world.nodes[id].atom.tag === 'TD');
    const curIsNewHeaderTh = row.ids.filter((id) => world.nodes[id].atom.tag === 'TH').length >= 2;
    const newHeaderBreak = prevHasDataTd && curIsNewHeaderTh;

    const aligned =
      !newHeaderBreak &&
      spanAwareVGap >= -4 &&
      spanAwareVGap <= 42 &&
      ((isRowExplicit && (firstAligned || sharedColsAligned)) ||
        (sameColCount && ((firstAligned && (secondAligned || lastLeftAligned || lastRightAligned)) || sharedColsAligned)));

    if (aligned) {
      run.push(row);
    } else {
      flushRun();
      if (colCnt >= 2) run.push(row);
    }
  }
  flushRun();

  return tables;
}

// ── 5. Rendu d'une Région (Tableaux + Cartes + Prose Épissée + Flux Inline) ──

function renderNodePiece(
  nd: CycladeNode,
  world: CycladeWorld,
  splicedProse: Map<number, string>,
  opts: {
    includeUrls?: boolean;
    compact?: boolean;
    suppressDelta?: boolean;
    taintedValues?: ReadonlySet<string>;
    taintedBackendIds?: ReadonlySet<number>;
  } = {},
): string {
  const a = nd.atom;
  if (nd.interactive) {
    return formatInteractiveToken(nd, world, opts);
  }
  const deltaTag = isMeaningfulDelta(nd, world, Boolean(opts.suppressDelta)) ? ` [Δ ${nd.delta8}]` : '';

  if (a.occluded || a.opticallyInvisible) return '';
  if (a.tag === 'IMG' || a.tag === 'VIDEO' || (nd.role40 === 'MEDIA_HERO_PHOTO' && Boolean(a.imgSrc) && !splicedProse.has(nd.idx))) {
    const rawAlt = sanitizePerceptualText(a.texte || '').clean.trim();
    const mediaTag = a.tag === 'VIDEO' ? 'video' : 'img';
    const mw = Math.min(a.docRect[2], a.vpRect[2] > 0 ? a.vpRect[2] : a.docRect[2]);
    const mh = Math.min(a.docRect[3], a.vpRect[3] > 0 ? a.vpRect[3] : a.docRect[3]);
    // Anti-IPI physique : une micro-image (`< 32×24 px`) ne peut jamais porter un paragraphe ou des sauts de ligne
    if (a.tag === 'IMG' && (mw < 32 || mh < 24) && (rawAlt.length > 48 || rawAlt.includes('\n'))) {
      return '';
    }
    // Préserver les retours à la ligne structurés uniquement sur de grands visuels scientifiques/tableaux (`>= 140×48 px`)
    if (rawAlt.includes('\n') && mw >= 140 && mh >= 48) {
      const altLines = rawAlt
        .split(/\r?\n/)
        .map((l) => cleanInline(l, 160))
        .filter((l) => Boolean(l) && !/^(?:#{1,3}\s|\[@)/.test(l))
        .slice(0, 12);
      if (altLines.length >= 2) {
        return `[${mediaTag}:\n  ${altLines.join('\n  ')}]${deltaTag}`;
      }
    }
    const maxAltChars = mw < 64 || mh < 48 ? 64 : mw < 140 || mh < 64 ? 120 : 240;
    const alt = cleanInline(rawAlt, maxAltChars);
    if (alt.length >= 1 && !/^(?:logo|icon|avatar|banner|image|photo|thumbnail|spacer|bullet)$/i.test(alt)) {
      return `[${mediaTag}: ${alt}]${deltaTag}`;
    }
    return '';
  }

  const txt = splicedProse.get(nd.idx) ?? cleanInline(a.texte, 800);
  if (!txt) return '';

  const isCodeToken =
    a.tag === 'CODE' ||
    a.tag === 'PRE' ||
    (txt.length <= 28 && /^[a-zA-Z_$@"'./[\]{}();:=<>+-]+$/.test(txt) && a.optique.redSalience < 0.35);
  const isRealAlert =
    !isCodeToken &&
    (a.roleAttr === 'alert' ||
      (nd.role40 === 'ALERT_ERROR' &&
        nd.roleConf >= 0.58 &&
        !(txt.length > 220 && a.optique.redSalience < 0.25)));
  const dispTxt = a.optique.strikethrough && !splicedProse.has(nd.idx) ? `~~${txt}~~` : txt;
  if (isRealAlert) return `[!ALERT] ${dispTxt}${deltaTag}`;
  if (nd.role40 === 'HEADING_MAIN' || a.tag === 'H1') return `# ${dispTxt}${deltaTag}`;
  if (nd.role40 === 'HEADING_SECTION' || /^H[2-4]$/.test(a.tag)) return `## ${dispTxt}${deltaTag}`;
  if (a.frameOrigin === 'cross-origin') return `[oopif] ${dispTxt}${deltaTag}`;
  return `${dispTxt}${deltaTag}`;
}

function isMeaningfulVisibleNode(nd: CycladeNode, world: CycladeWorld): boolean {
  const a = nd.atom;
  if (!a || a.occluded || a.opticallyInvisible || a.tag.startsWith('::')) return false;
  if (a.vpRect[2] < 2 || a.vpRect[3] < 2) return false;
  const txt = a.texte.trim();
  if (nd.interactive) {
    // Une image nue sans alt ni concept d'icône (ex. carte/illustration cliquable) ne doit pas devenir `[@id link]`
    if (a.tag === 'IMG' && !txt && !nd.iconConcept) return false;
    // Un bouton désactivé optiquement fantôme (fond transparent + sans bordure + invisible ou trigger mobile étroit désactivé sur desktop)
    if (
      a.isNativeButton &&
      a.optique.ownBgAlpha < 0.05 &&
      !a.optique.hasBorder &&
      ((a.disabled && a.optique.fg[3] < 0.05) ||
        (nd.guard.isDisabledVisual && !nd.iconConcept && a.vpRect[2] <= 26))
    ) {
      return false;
    }
    // Un fragment ponctuation isolé d'un lien fendu (ex. `)` en bout de commit GitHub) est du bruit pur
    if (a.isNativeLink && !a.isNativeButton && txt.length === 1 && /^[\s()[\]{},.;:·•|–—-]$/.test(txt)) return false;
    const lbl = world.labelOf(nd.idx);
    // Un lien vide sans texte ni icône 256-D (ex. SVG logo vide collé au texte de la marque) est du bruit
    if (a.isNativeLink && !isFormControl(nd) && !lbl && !nd.iconConcept) return false;
    return Boolean(
      isFormControl(nd) ||
        lbl.length > 0 ||
        nd.iconConcept ||
        (a.vpRect[2] >= 14 && a.vpRect[3] >= 14),
    );
  }
  if (!txt) return false;
  // Ne jamais supprimer un jeton alphanumérique court (ex. badges médicaux `IR`/`Q`, positions `LT`/`C`/`SS`, notes `A+`, chiffres `1`/`2`) !
  // Seules les micro-ponctuations décoratives isolées (`·`, `|`, `/`, `›`, `•`) classées NOISE ≥ 0.85 sont filtrées.
  if (nd.role40 === 'NOISE' && nd.roleConf >= 0.85 && txt.length <= 2 && !/[A-Za-z0-9]/.test(txt) && nd.delta8 === 'UNCHANGED') {
    return false;
  }
  return true;
}

function renderFlowRegion(
  nodeIds: number[],
  world: CycladeWorld,
  consumed: Set<number>,
  splicedProse: Map<number, string>,
  opts: {
    includeUrls?: boolean;
    compact?: boolean;
    suppressDelta?: boolean;
    taintedValues?: ReadonlySet<string>;
    taintedBackendIds?: ReadonlySet<number>;
  },
): string[] {
  const active = nodeIds.filter((i) => !consumed.has(i));
  if (!active.length) return [];

  // 1) Détecter les tableaux 2D alignés (HTML/ARIA + listes tabulaires multi-colonnes type GitHub/ESPN/Wikipedia)
  const tables = detect2DTables(active, world);
  const nodeToTable = new Map<number, DetectedTable>();
  for (const t of tables) for (const id of t.nodeIds) nodeToTable.set(id, t);

  // Ordonner les éléments non-tabulaires en 2D → 1D via XY-Cut (puis insérer chaque tableau à sa vraie position Y !)
  const nonTableIds = active.filter((i) => !nodeToTable.has(i));
  const orderedNonTable = xyCut2DTo1D(nonTableIds, world.nodes);

  // Construire une liste unifiée d'items (`node` ou `table`) triée naturellement
  type RenderItem = { kind: 'node'; id: number; y: number } | { kind: 'table'; table: DetectedTable; y: number };
  const items: RenderItem[] = orderedNonTable.map((id) => ({
    kind: 'node',
    id,
    y: world.nodes[id].atom.docRect[1],
  }));
  // Insérer chaque tableau juste avant le premier élément dont Y > table.minY
  for (const table of tables.sort((a, b) => a.minY - b.minY)) {
    const pos = items.findIndex((it) => it.y > table.minY + 4);
    const entry: RenderItem = { kind: 'table', table, y: table.minY };
    if (pos < 0) items.push(entry);
    else items.splice(pos, 0, entry);
  }

  // Détecter les cartes visuelles compactes parmi les nœuds non-tabulaires :
  // (a) boîtes CSS physiques `boiteParente`, ET
  // (b) cartes sans bordure assemblées par Cyclade-1 (`parent2d` + `edge10[SAME_ENTITY]` + `edge10[MEDIA_OF_CARD]`).
  const cardByBox = new Map<number, number[]>();
  const nonTableSet = new Set(orderedNonTable);
  for (const id of orderedNonTable) {
    const b = world.nodes[id].atom.boiteParente;
    if (b >= 0) {
      let arr = cardByBox.get(b);
      if (!arr) { arr = []; cardByBox.set(b, arr); }
      arr.push(id);
    }
  }
  const nodeToCardMembers = new Map<number, number[]>();
  const sortCardMembers = (members: number[]) =>
    members.sort((a, bb) => {
      const ra = world.nodes[a].atom.docRect;
      const rb = world.nodes[bb].atom.docRect;
      if (Math.abs(ra[1] - rb[1]) > 10) return ra[1] - rb[1];
      if (Math.abs(ra[0] - rb[0]) > 12) return ra[0] - rb[0];
      return world.nodes[bb].readingScore - world.nodes[a].readingScore;
    });

  for (const [b, members] of cardByBox.entries()) {
    if (members.length < 2 || members.length > 22) continue;
    const box = world.retina.champ.boites[b];
    if (!box) continue;
    if (box.vpRect[2] > world.viewport.width * 0.72 || box.vpRect[3] > world.viewport.height * 0.85) continue;
    const formCtrlCount = members.filter((m) => isFormControl(world.nodes[m])).length;
    if (formCtrlCount >= 3) continue;
    const hasEntitySignal = members.some((m) => {
      const r = world.nodes[m].role40;
      return r === 'CARD_LINK' || r === 'PRICE_VALUE' || r === 'RATING_BADGE' || r === 'METRIC_VALUE';
    });
    if (hasEntitySignal && members.some((m) => world.nodes[m].interactive)) {
      sortCardMembers(members);
      for (const m of members) nodeToCardMembers.set(m, members);
    }
  }

  // Cartes sans bordure via `parent2d` + `mediaOf` + `sameEntity` (pour grilles React/Tailwind sans `boiteParente`)
  // Loi de Non-Franchissement de Frontière de Carte : aucune arête neurale ne peut fusionner deux éléments
  // séparés verticalement par un autre titre/carte (`CARD_LINK`/`HEADING_*`) dans la même bande horizontale,
  // ni voler vers le bas les métadonnées de pied de la fiche précédente !
  const cardBoundaryRoots = orderedNonTable.filter((cid) => {
    const cn = world.nodes[cid];
    return cn.role40 === 'CARD_LINK' || cn.role40 === 'HEADING_SECTION' || /^H[2-4]$/.test(cn.atom.tag);
  });
  const canJoinBorderlessGroup = (rootId: number, memberId: number): boolean => {
    if (rootId === memberId) return true;
    const rNode = world.nodes[rootId];
    const mNode = world.nodes[memberId];
    if (rNode.atom.zPlane !== mNode.atom.zPlane) return false;
    const rr = rNode.atom.docRect;
    const mr = mNode.atom.docRect;
    const rCy = rr[1] + rr[3] * 0.5;
    const mCy = mr[1] + mr[3] * 0.5;
    const yLo = Math.min(rCy, mCy);
    const yHi = Math.max(rCy, mCy);
    const xOverlap = (a: readonly [number, number, number, number], b: readonly [number, number, number, number]) =>
      Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]) > -24;
    // 1) Ne jamais franchir une autre carte/titre intermédiaire entre `rootId` et `memberId`,
    //    ni voler un élément situé sur la propre ligne horizontale d'une autre carte empilée dans la même colonne !
    for (const otherId of cardBoundaryRoots) {
      if (otherId === rootId || otherId === memberId) continue;
      const oNode = world.nodes[otherId];
      if (oNode.atom.zPlane !== rNode.atom.zPlane) continue;
      const or = oNode.atom.docRect;
      const oCy = or[1] + or[3] * 0.5;
      if (oCy > yLo + 6 && oCy < yHi - 6 && (xOverlap(rr, or) || xOverlap(mr, or))) {
        return false;
      }
      const sameRowBandTol = Math.max(10, Math.min(or[3], mr[3]) * 0.65);
      if (
        Math.abs(mCy - rCy) > sameRowBandTol &&
        Math.abs(oCy - rCy) > sameRowBandTol &&
        Math.abs(oCy - mCy) <= sameRowBandTol &&
        xOverlap(rr, or)
      ) {
        return false;
      }
    }
    // 2) Ne jamais voler une métadonnée non-média située strictement au-dessus de `rootId` alors qu'une autre carte la précède directement
    const rootIsMedia = rNode.role40 === 'MEDIA_HERO_PHOTO' || rNode.atom.tag === 'IMG';
    const memberIsMedia = mNode.role40 === 'MEDIA_HERO_PHOTO' || mNode.atom.tag === 'IMG';
    if (!rootIsMedia && !memberIsMedia && mr[1] + mr[3] <= rr[1] - 1) {
      const hasPrecedingRootAboveMember = cardBoundaryRoots.some((otherId) => {
        if (otherId === rootId || otherId === memberId) return false;
        const or = world.nodes[otherId].atom.docRect;
        return or[1] + or[3] <= mr[1] + 6 && mr[1] - (or[1] + or[3]) <= 48 && xOverlap(rr, or);
      });
      if (hasPrecedingRootAboveMember) return false;
    }
    return true;
  };
  const neuralGroups = new Map<number, Set<number>>();
  const addToNeuralGroup = (rootId: number, memberId: number) => {
    if (!nonTableSet.has(rootId) || !nonTableSet.has(memberId)) return;
    if (nodeToCardMembers.has(rootId) || nodeToCardMembers.has(memberId)) return;
    if (!canJoinBorderlessGroup(rootId, memberId)) return;
    let set = neuralGroups.get(rootId);
    if (!set) {
      set = new Set([rootId]);
      neuralGroups.set(rootId, set);
    }
    set.add(memberId);
  };
  for (const id of orderedNonTable) {
    if (nodeToCardMembers.has(id)) continue;
    const nd = world.nodes[id];
    const p2d = nd.parent2d;
    if (p2d >= 0 && p2d !== id && nonTableSet.has(p2d) && world.nodes[p2d].atom.zPlane === nd.atom.zPlane) {
      const pRole = world.nodes[p2d].role40;
      if (pRole === 'CARD_LINK' || pRole === 'MEDIA_HERO_PHOTO' || pRole === 'PRICE_VALUE' || pRole === 'RATING_BADGE') {
        addToNeuralGroup(p2d, id);
      }
    }
    for (const cardDst of world.edges.mediaOf.get(id) ?? []) {
      if (cardDst !== id && nonTableSet.has(cardDst) && world.nodes[cardDst].atom.zPlane === nd.atom.zPlane) {
        addToNeuralGroup(cardDst, id);
      }
    }
  }
  for (const [rootId, set] of neuralGroups.entries()) {
    // Enrichir avec les voisins `SAME_ENTITY` proches du même plan Z (respectant la loi de non-franchissement !)
    for (const peer of world.edges.sameEntity.get(rootId) ?? []) {
      if (
        nonTableSet.has(peer) &&
        !nodeToCardMembers.has(peer) &&
        world.nodes[peer].atom.zPlane === world.nodes[rootId].atom.zPlane &&
        canJoinBorderlessGroup(rootId, peer)
      ) {
        set.add(peer);
      }
    }
    const members = [...set].filter((m) => !nodeToCardMembers.has(m));
    if (members.length < 2 || members.length > 10) continue;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let hasMainHeadOrEditor = false;
    for (const m of members) {
      const mn = world.nodes[m];
      if (mn.role40 === 'HEADING_MAIN' || mn.atom.tag === 'H1' || mn.atom.tag === 'TEXTAREA') {
        hasMainHeadOrEditor = true;
        break;
      }
      const r = mn.atom.docRect;
      if (r[0] < minX) minX = r[0];
      if (r[1] < minY) minY = r[1];
      if (r[0] + r[2] > maxX) maxX = r[0] + r[2];
      if (r[1] + r[3] > maxY) maxY = r[1] + r[3];
    }
    if (hasMainHeadOrEditor) continue;
    if (maxX - minX > world.viewport.width * 0.72 || maxY - minY > world.viewport.height * 0.55) continue;
    const hasEntitySignal = members.some((m) => {
      const r = world.nodes[m].role40;
      return r === 'CARD_LINK' || r === 'PRICE_VALUE' || r === 'RATING_BADGE' || r === 'METRIC_VALUE' || r === 'MEDIA_HERO_PHOTO';
    });
    if (hasEntitySignal && members.some((m) => world.nodes[m].interactive)) {
      sortCardMembers(members);
      for (const m of members) nodeToCardMembers.set(m, members);
    }
  }

  const lines: string[] = [];
  const used = new Set<number>();
  let inlineLine: string[] = [];
  let inlineY = -9999;
  let inlineRight = -9999;
  let inlineEndedWithKvMetric = false;
  let inlineStartedWithKvMetric = false;

  const flushInline = () => {
    if (!inlineLine.length) return;
    let joined = '';
    for (let i = 0; i < inlineLine.length; i++) {
      const part = inlineLine[i];
      if (!part) continue;
      if (joined && (part.startsWith(',') || part.startsWith('.'))) joined += part;
      else joined = joined ? `${joined} ${part}` : part;
    }
    joined = joined.trim();
    if (joined) lines.push(joined);
    inlineLine = [];
    inlineY = -9999;
    inlineRight = -9999;
    inlineEndedWithKvMetric = false;
    inlineStartedWithKvMetric = false;
  };

  for (const it of items) {
    if (it.kind === 'table') {
      flushInline();
      const parsedRows: Array<{ buckets: Array<{ ids: number[]; x0: number; x1: number; cx: number; text: string }> }> = [];
      for (const row of it.table.rows) {
        // Fusionner uniquement les éléments non-tabulaires collés dans la MÊME cellule (`dx <= 14px`) :
        // ne JAMAIS fusionner une cellule `<TD>`/`<TH>` explicite avec la cellule suivante (ex. `PK` + `Jason Sanders` sur ESPN) !
        const cellBuckets: number[][] = [];
        for (const cid of row) {
          const r = world.nodes[cid].atom.docRect;
          const lastB = cellBuckets[cellBuckets.length - 1];
          if (lastB) {
            const firstInLast = world.nodes[lastB[0]];
            const prevR = world.nodes[lastB[lastB.length - 1]].atom.docRect;
            const prevIsExplicit = isExplicitTableNode(firstInLast);
            const curIsExplicit = isExplicitTableNode(world.nodes[cid]);
            const sameParentBox =
              firstInLast.atom.boiteParente >= 0 &&
              firstInLast.atom.boiteParente === world.nodes[cid].atom.boiteParente;
            // Autoriser la fusion uniquement pour les badges courts collés à droite d'un nom (ex. `"Harrison Phillips"` + `"Q"`/`"IR"`),
            // jamais pour une cellule position (`LDT`, `RDT`, `PK`) qui précède un lien `<a>` dans la colonne suivante !
            const curIsShortSuffix =
              !world.nodes[cid].interactive &&
              world.nodes[cid].atom.texte.trim().length <= 4 &&
              firstInLast.interactive;
            if (
              (curIsShortSuffix && r[0] - (prevR[0] + prevR[2]) <= 18) ||
              (!prevIsExplicit && !curIsExplicit && r[0] - (prevR[0] + prevR[2]) <= 14 && (sameParentBox || r[0] - (prevR[0] + prevR[2]) <= 6))
            ) {
              lastB.push(cid);
              continue;
            }
          }
          cellBuckets.push([cid]);
        }
        const buckets = cellBuckets
          .map((bucket) => {
            const x0 = Math.min(...bucket.map((cid) => world.nodes[cid].atom.docRect[0]));
            const x1 = Math.max(...bucket.map((cid) => world.nodes[cid].atom.docRect[0] + world.nodes[cid].atom.docRect[2]));
            const text = bucket
              .map((cid) =>
                renderNodePiece(world.nodes[cid], world, splicedProse, {
                  includeUrls: false,
                  compact: true,
                  suppressDelta: opts.suppressDelta,
                  taintedValues: opts.taintedValues,
                  taintedBackendIds: opts.taintedBackendIds,
                }),
              )
              .filter(Boolean)
              .join(' ')
              .replace(/\|/g, '/');
            return { ids: bucket, x0, x1, cx: (x0 + x1) * 0.5, text };
          })
          .filter((b) => b.text.length > 0);
        if (buckets.length) parsedRows.push({ buckets });
      }
      if (parsedRows.length >= 2) {
        // Alignement canonique des colonnes en X : préserve les cellules vides au milieu d'une ligne creuse
        // (empêche la colonne 3 `3RD` de glisser en colonne 2 `2ND` quand une cellule est vide !).
        const colCenters: number[] = [];
        const allBucketsByX = parsedRows
          .flatMap((r) => r.buckets)
          .sort((a, b) => a.x0 - b.x0);
        for (const b of allBucketsByX) {
          // Regrouper les cellules qui commencent dans la même colonne X (tolérance 20px pour ne pas fusionner une colonne étroite `POS` avec la colonne suivante `Starter` !)
          const existing = colCenters.findIndex((cx) => Math.abs(b.x0 - cx) <= 20);
          if (existing < 0) colCenters.push(b.x0);
        }
        colCenters.sort((a, b) => a - b);
        const maxRawCols = parsedRows.reduce((m, r) => Math.max(m, r.buckets.length), 0);
        const explicitTableCells = it.table.rows.reduce(
          (acc, row) => acc + row.filter((id) => isExplicitTableNode(world.nodes[id])).length,
          0,
        );
        const totalTableCells = it.table.rows.reduce((acc, row) => acc + row.length, 0);
        const isExplicitHtmlTable = explicitTableCells >= totalTableCells * 0.45;
        const maxCanonCols = isExplicitHtmlTable ? Math.max(10, maxRawCols + 2) : maxRawCols;
        const useCanonical = colCenters.length >= maxRawCols && colCenters.length <= maxCanonCols;
        const numCols = useCanonical ? colCenters.length : maxRawCols;

        const mdRows: string[][] = parsedRows.map((row) => {
          if (!useCanonical || row.buckets.length === numCols) {
            const arr = row.buckets.map((b) => b.text);
            return arr.length < numCols ? [...arr, ...Array(numCols - arr.length).fill('')] : arr.slice(0, numCols);
          }
          const grid = Array(numCols).fill('');
          for (const b of row.buckets) {
            let bestC = 0;
            let bestDist = Infinity;
            for (let c = 0; c < numCols; c++) {
              const d = Math.abs(b.x0 - colCenters[c]);
              if (d < bestDist) { bestDist = d; bestC = c; }
            }
            grid[bestC] = grid[bestC] ? `${grid[bestC]} ${b.text}` : b.text;
          }
          return grid;
        });

        const firstIsHeader = it.table.rows[0].some(
          (id) => world.nodes[id].atom.tag === 'TH' || world.nodes[id].role40 === 'TABLE_HEADER',
        );
        if (firstIsHeader) {
          lines.push('| ' + mdRows[0].join(' | ') + ' |');
          lines.push('| ' + Array(numCols).fill('---').join(' | ') + ' |');
          for (let r = 1; r < mdRows.length; r++) lines.push('| ' + mdRows[r].join(' | ') + ' |');
        } else {
          for (const r of mdRows) lines.push('| ' + r.join(' | ') + ' |');
        }
      }
      continue;
    }

    const id = it.id;
    if (used.has(id)) continue;
    const nd = world.nodes[id];

    const cardMembers = nodeToCardMembers.get(id);
    if (cardMembers) {
      flushInline();
      const parts: string[] = [];
      const seenNorm: string[] = [];
      for (const m of cardMembers) {
        if (used.has(m)) continue;
        used.add(m);
        const mNode = world.nodes[m];
        const mNorm = normCmp(mNode.interactive ? world.labelOf(m) : mNode.atom.texte);
        if (!mNode.interactive && mNorm && seenNorm.some((s) => s.includes(mNorm))) continue;
        const piece = renderNodePiece(mNode, world, splicedProse, {
          includeUrls: opts.includeUrls,
          compact: true,
          suppressDelta: opts.suppressDelta,
          taintedValues: opts.taintedValues,
          taintedBackendIds: opts.taintedBackendIds,
        });
        if (piece) {
          parts.push(piece);
          if (mNorm) seenNorm.push(mNorm);
        }
      }
      if (parts.length) lines.push(`- ${parts.join(' · ')}`);
      continue;
    }

    used.add(id);
    const piece = renderNodePiece(nd, world, splicedProse, {
      includeUrls: opts.includeUrls,
      compact: opts.compact,
      suppressDelta: opts.suppressDelta,
      taintedValues: opts.taintedValues,
      taintedBackendIds: opts.taintedBackendIds,
    });
    if (!piece) continue;

    const isBlockHead = piece.startsWith('# ') || piece.startsWith('## ') || piece.startsWith('[!ALERT]') || piece.startsWith('[img:');
    if (isBlockHead) {
      flushInline();
      lines.push(piece);
      continue;
    }

    const r = nd.atom.docRect;
    const cy = r[1] + r[3] * 0.5;
    const curIsShortMetric = isShortMetricValueNode(nd);
    const isKvMetricTail = curIsShortMetric && inlineLine.length === 1 && !inlineStartedWithKvMetric && !inlineEndedWithKvMetric;
    const maxInlineGap = isKvMetricTail ? 420 : inlineStartedWithKvMetric && !curIsShortMetric ? 14 : 52;
    const sameHorizLine =
      inlineLine.length > 0 &&
      !inlineEndedWithKvMetric &&
      Math.abs(cy - inlineY) <= 12 &&
      r[0] >= inlineRight - 16 &&
      r[0] - inlineRight <= maxInlineGap &&
      !isFormControl(nd);

    if (sameHorizLine) {
      inlineLine.push(piece);
      if (isKvMetricTail && r[0] - inlineRight > 36) {
        inlineEndedWithKvMetric = true;
      }
      inlineRight = Math.max(inlineRight, r[0] + r[2]);
    } else {
      flushInline();
      inlineLine.push(piece);
      inlineY = cy;
      inlineRight = r[0] + r[2];
      inlineStartedWithKvMetric = curIsShortMetric;
    }
  }
  flushInline();
  return lines;
}

// ── 6. Projection Complète `CycladeWorld` (2D) → `Cyclade1DView` (1D) ──

function normalizePctHexLower(s: string): string {
  return s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
}

function replacePctHexInsensitive(haystack: string, needleNormalized: string): string {
  if (!needleNormalized) return haystack;
  const norm = normalizePctHexLower(haystack);
  let idx = norm.indexOf(needleNormalized);
  if (idx === -1) return haystack;
  let result = '';
  let cursor = 0;
  const nLen = needleNormalized.length;
  while (idx !== -1) {
    result += haystack.slice(cursor, idx) + '•••';
    cursor = idx + nLen;
    idx = norm.indexOf(needleNormalized, cursor);
  }
  result += haystack.slice(cursor);
  return result;
}

/** Scrubs all tainted secret values (raw & URI-encoded, incl. RFC 3986 strict & case-insensitive `%xx` hex) anywhere in rendered text/JSON output. */
export function redactTaintedText(text: string, taintedValues?: ReadonlySet<string>): string {
  if (!text || !taintedValues || taintedValues.size === 0) return text;
  const secrets = [...taintedValues].filter((s) => s.length >= 4).sort((a, b) => b.length - a.length);
  if (secrets.length === 0) return text;
  let out = text;
  for (const sec of secrets) {
    if (out.includes(sec)) out = out.split(sec).join('•••');
    try {
      const variants = new Set<string>();
      const enc = encodeURIComponent(sec);
      // Always compute RFC 3986 strict encoding (!'()*) even when encodeURIComponent(sec) === sec!
      const strictEnc = enc.replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
      if (enc !== sec) {
        variants.add(enc);
        if (enc.includes('%20')) variants.add(enc.replace(/%20/g, '+'));
      }
      if (strictEnc !== sec) {
        variants.add(strictEnc);
        if (strictEnc.includes('%20')) variants.add(strictEnc.replace(/%20/g, '+'));
      }
      if (/%[0-9a-fA-F]{2}/.test(sec)) {
        variants.add(sec);
      }
      for (const v of variants) {
        if (!v) continue;
        if (out.includes(v)) out = out.split(v).join('•••');
        if (v.includes('%') && out.includes('%')) {
          out = replacePctHexInsensitive(out, normalizePctHexLower(v));
        }
      }
    } catch { /* ignore */ }
  }
  return out;
}

export function projectWorldTo1D(
  world: CycladeWorld,
  opts: Project1DOptions = {},
): Cyclade1DView {
  const maxChars = Math.min(28_000, Math.max(1200, opts.maxChars ?? 12_000));
  const includeOffscreen = Boolean(opts.includeOffscreen);
  const vw = Math.max(1, world.viewport.width);
  const vh = Math.max(1, world.viewport.height);
  const docH = Math.max(vh, world.scroll.docHeight);
  const scrollY = Math.max(0, world.scroll.y);
  const scrollPctStart = Math.min(100, Math.round((scrollY / docH) * 100));
  const scrollPctEnd = Math.min(100, Math.round(((scrollY + vh) / docH) * 100));
  const screensAbove = Math.round((scrollY / vh) * 10) / 10;
  const screensBelow = Math.round((Math.max(0, docH - (scrollY + vh)) / vh) * 10) / 10;

  const rawInViewIds: number[] = [];
  const offscreenLandmarks: Array<{ y: number; text: string; priority: number }> = [];

  for (const nd of world.nodes) {
    if (!isMeaningfulVisibleNode(nd, world)) continue;
    const [vx, vy, vww, vhh] = nd.atom.vpRect;
    // Exiger une intersection réelle avec le viewport horizontal (évite la fuite de tiroirs repliés à `x = vw`, ex. `x=1280`!)
    const inVp = vy + vhh > 4 && vy < vh - 8 && vx + vww > 2 && vx < vw - 2;
    // Un calque flottant `zPlane >= 1` doit recouper réellement le viewport horizontalement (exclut les tiroirs mobiles `left: -280px` repliés hors-écran !)
    const visibleFloating =
      nd.atom.zPlane >= 1 && vx + vww > 2 && vx < vw - 2 && vy + vhh > 2 && vy < vh + 240;
    if (inVp || includeOffscreen || visibleFloating) {
      rawInViewIds.push(nd.idx);
    } else {
      const a = nd.atom;
      // Sécurité Anti-IPI hors-écran : ne jamais exposer dans `# above_fold` / `# below_fold` un nœud
      // hors-écran qui n'a pas pu être audité pixel-par-pixel (fond image/gradient transparent ou faible contraste CSS)
      // ni un `<div>`/`<span>` générique sans sémantique de repère (`<h1>..<h3>`, `<th>`, bouton/lien CTA).
      const hasBgImageFlag = Boolean(a.hasBgImage || a.imgSrc);
      const unauditedOffscreenBg =
        (hasBgImageFlag && a.optique.ownBgAlpha < 0.5) || a.optique.contrast < 2.5 || a.optique.opacity < 0.25;
      const isSemanticHeading = /^H[1-3]$/.test(a.tag) || a.roleAttr === 'heading';
      const isSemanticCta =
        (a.isNativeButton || a.isNativeLink) && (nd.role40 === 'COMMIT_CTA' || nd.role40 === 'PRIMARY_CTA');
      const isSemanticTableHead = a.tag === 'TH' || a.roleAttr === 'columnheader';
      const isHighConfPrice = nd.role40 === 'PRICE_VALUE' && nd.roleConf >= 0.70 && /[$€£¥]|\d/.test(a.texte);
      const isLandmark = !unauditedOffscreenBg && (isSemanticHeading || isSemanticCta || isSemanticTableHead || isHighConfPrice);
      const t = cleanInline(a.texte, 54);
      if (isLandmark && t.length >= 2) {
        const basePrio =
          nd.role40 === 'HEADING_MAIN' || nd.role40 === 'COMMIT_CTA' || a.tag === 'H1'
            ? 3
            : nd.role40 === 'HEADING_SECTION' || nd.role40 === 'PRIMARY_CTA' || /^H[2-3]$/.test(a.tag)
              ? 2
              : 1;
        offscreenLandmarks.push({
          y: Math.round(a.docRect[1]),
          text: t,
          priority: basePrio + Math.max(0, Math.min(10, nd.readingScore)) * 0.15,
        });
      }
    }
  }

  // Appliquer Lois 1 & 2 (absorption des doublons d'enceinte interactive + épissure inline prose ↔ liens)
  const { absorbed, splicedProseText } = apply2DEnclosureAndProseFusion(rawInViewIds, world);
  const inViewIds = rawInViewIds.filter((id) => !absorbed.has(id));
  const inViewSet = new Set(inViewIds);

  // Protéger les titres de section référencés par `edge10[TEXT_OF_SECTION]` contre toute consommation accidentelle
  const sectionHeadIds = new Set<number>();
  for (const dsts of world.edges.textOfSection.values()) {
    for (const h of dsts) sectionHeadIds.add(h);
  }

  // Consommer UNIQUEMENT les labels & erreurs dont le texte est EFFECTIVEMENT rendu sur leur contrôle visible
  // (empêche toute suppression silencieuse d'instructions ou de libellés adjacents !).
  const consumed = new Set<number>();
  let interactiveCount = 0;
  for (const id of inViewIds) {
    const nd = world.nodes[id];
    if (nd.interactive) interactiveCount++;
    if (!isFormControl(nd)) continue;
    const rawCtrlLbl = world.labelOf(id);
    if (rawCtrlLbl) {
      const ctrlMaxLen = renderedLabelMaxLen(nd);
      for (const li of world.edges.labeledBy.get(id) ?? []) {
        const lNode = world.nodes[li];
        if (!inViewSet.has(li) || !lNode || isFormControl(lNode) || sectionHeadIds.has(li)) continue;
        if (lNode.interactive && lNode.atom.tag !== 'LABEL') continue;
        if (/^H[1-6]$/.test(lNode.atom.tag)) continue;
        const lTxt = lNode.atom.texte.trim();
        const lNorm = normCmp(lTxt);
        if (lTxt.length > 0 && lTxt.length <= 80 && lNorm && coversRenderedLabelText(rawCtrlLbl, ctrlMaxLen, lNorm)) {
          consumed.add(li);
        }
      }
    }
    const errIds = world.edges.errorsOf.get(id) ?? [];
    for (const ei of errIds) {
      const eNode = world.nodes[ei];
      const eTxt = cleanInline(eNode?.atom.texte || '', 72);
      if (inViewSet.has(ei) && eNode && !eNode.interactive && eTxt.length > 0) {
        consumed.add(ei);
        break; // Seul le premier message d'erreur est rendu dans `invalid:"..."`
      }
    }
  }

  // LOI 3 : Cohérence Spatiale des Macro-Régions (Cyclade-1 `region8` + rivières verticales 2D symétriques gauche & droite)
  const overlayIds: number[] = [];
  const topBarIds: number[] = [];
  const leftRailIds: number[] = [];
  const mainIds: number[] = [];
  const rightRailIds: number[] = [];
  const footerIds: number[] = [];

  // Détecter une rivière verticale propre (gauche ou droite) même sous un sous-en-tête pleine largeur (ex. GitHub tabs, Wikipedia header, HuggingFace filters)
  const detectVerticalRailRiver = (
    side: 'left' | 'right',
    candIds: number[],
  ): { cutX: number; startY: number } | null => {
    if (vw < 900) return null;
    const baseNodes = candIds.filter((id) => {
      const a = world.nodes[id].atom;
      return a.zPlane === 0 && a.vpRect[1] >= 64 && a.vpRect[2] < vw * 0.65;
    });
    if (baseNodes.length < 8) return null;

    let best: { cutX: number; startY: number; score: number } | null = null;
    // Tester plusieurs hauteurs de départ (sous le top-bar ou sous un bandeau de titre/onglets)
    for (const startY of [64, 150, 225, 290]) {
      const sub = baseNodes.filter((id) => world.nodes[id].atom.vpRect[1] >= startY);
      if (sub.length < 8) continue;

      const xIvs = sub
        .map((id) => {
          const r = world.nodes[id].atom.vpRect;
          return { id, x0: r[0], x1: r[0] + r[2], y0: r[1], y1: r[1] + r[3] };
        })
        .sort((a, b) => a.x0 - b.x0);

      let maxEnd = xIvs[0].x1;
      for (let k = 1; k < xIvs.length; k++) {
        const cur = xIvs[k];
        const gap = cur.x0 - maxEnd;
        const cutX = (maxEnd + cur.x0) * 0.5;
        const inZone =
          side === 'left'
            ? cutX >= 140 && cutX <= vw * 0.40
            : cutX >= vw * 0.64 && cutX <= vw - 140;

        if (gap >= 14 && inZone) {
          const leftSide = xIvs.filter((it) => it.x1 <= cutX + 2);
          const rightSide = xIvs.filter((it) => it.x0 >= cutX - 2);
          const railSide = side === 'left' ? leftSide : rightSide;
          const mainSide = side === 'left' ? rightSide : leftSide;
          if (railSide.length >= 4 && mainSide.length >= 4) {
            const spanY = (arr: typeof xIvs) =>
              Math.max(...arr.map((it) => it.y1)) - Math.min(...arr.map((it) => it.y0));
            const spanX = (arr: typeof xIvs) =>
              Math.max(...arr.map((it) => it.x1)) - Math.min(...arr.map((it) => it.x0));
            const railH = spanY(railSide);
            const mainH = spanY(mainSide);
            const railW = spanX(railSide);
            const mainW = spanX(mainSide);
            // Un rail latéral est plus étroit que le contenu principal (protège les mises en page 50/50 docs+code type Stripe).
            // Règle Gestalt d'Enceinte Commune : un vrai rail latéral ne tranche JAMAIS en deux une boîte conteneur commune
            // (ex. carte de match ESPN `box=23` qui contient à la fois les équipes/scores à gauche et Gamecast à droite !),
            // ni un tableau/scoreboard de données (`TD`/`TH`/`TABLE_CELL`/`METRIC_VALUE`) classé `MAIN_STAGE` par `Cyclade-1`.
            const leftBoxCounts = new Map<number, number>();
            const rightBoxCounts = new Map<number, number>();
            for (const it of leftSide) {
              const b = world.nodes[it.id].atom.boiteParente;
              if (b >= 0) leftBoxCounts.set(b, (leftBoxCounts.get(b) ?? 0) + 1);
            }
            for (const it of rightSide) {
              const b = world.nodes[it.id].atom.boiteParente;
              if (b >= 0) rightBoxCounts.set(b, (rightBoxCounts.get(b) ?? 0) + 1);
            }
            let cutsSharedContainerBox = false;
            for (const [b, lCnt] of leftBoxCounts.entries()) {
              const rCnt = rightBoxCounts.get(b) ?? 0;
              if (lCnt >= 2 && rCnt >= 2) {
                const box = world.retina.champ.boites[b];
                if (box && box.vpRect[2] < vw * 0.88) {
                  cutsSharedContainerBox = true;
                  break;
                }
              }
            }
            const railTabularCount = railSide.filter((it) => {
              const nd = world.nodes[it.id];
              return (
                nd.atom.tag === 'TD' ||
                nd.atom.tag === 'TH' ||
                nd.role40 === 'TABLE_CELL' ||
                nd.role40 === 'TABLE_HEADER' ||
                nd.role40 === 'METRIC_VALUE'
              );
            }).length;
            const railModelVotes = railSide.filter(
              (it) => world.nodes[it.id].region8 === (side === 'left' ? 'LEFT_RAIL' : 'RIGHT_RAIL'),
            ).length;
            // Détecteur universel de colonne figée de tableau (Loi Gestalt d'Alignement de Ligne) :
            // si ≥ 65 % des lignes distinctes de `railSide` (et ≥ 4 lignes) partagent exactement la même ligne de base Y
            // (`|cy_L - cy_R| <= 5px`) avec une cellule de `mainSide` et que `Cyclade-1` ne vote pas `LEFT_RAIL`,
            // c'est une colonne gauche de tableau (ex. `POS / Starter` face à `2nd / 3rd / 4th`), JAMAIS une sidebar !
            const clusterDistinctYs = (arr: typeof xIvs): number[] => {
              const cys = arr.map((it) => (it.y0 + it.y1) * 0.5).sort((a, b) => a - b);
              const outY: number[] = [];
              for (const y of cys) {
                if (!outY.length || y - outY[outY.length - 1] > 10) outY.push(y);
              }
              return outY;
            };
            let isRowLockedTableColumn = false;
            if (side === 'left' && railModelVotes < railSide.length * 0.35) {
              const railYs = clusterDistinctYs(railSide);
              const mainYs = clusterDistinctYs(mainSide);
              if (railYs.length >= 4 && mainYs.length >= 4) {
                const matchedRows = railYs.filter((ry) => mainYs.some((my) => Math.abs(my - ry) <= 5)).length;
                if (matchedRows >= 4 && matchedRows / railYs.length >= 0.65) {
                  isRowLockedTableColumn = true;
                }
              }
            }
            const isMainDataSplit =
              cutsSharedContainerBox ||
              isRowLockedTableColumn ||
              (railTabularCount >= railSide.length * 0.25 && railModelVotes < railSide.length * 0.15);

            // Et pour `right`, ne jamais prendre la dernière colonne d'une grille multi-colonnes (ex. 4 cartes produit Amazon) pour un `RIGHT_RAIL` !
            // En revanche, si `mainSide` est un tableau (explicite `TD`/`TH` OU ≥ 5 rangées tabulaires verrouillées en Y)
            // alors que `railSide` est un panneau latéral non-tabulaire (ex. actus ESPN à droite d'un Depth Chart), c'est bien un `RIGHT_RAIL` !
            let isCardGridColumn = false;
            if (side === 'right') {
              const mainHasExplicitTable = mainSide.filter((it) => isExplicitTableNode(world.nodes[it.id])).length >= 6;
              const railHasExplicitTable = railSide.filter((it) => isExplicitTableNode(world.nodes[it.id])).length >= 2;
              const mainYs = clusterDistinctYs(mainSide);
              const railYs = clusterDistinctYs(railSide);
              // Une grille tabulaire compacte a beaucoup de rangées alignées (`≥ 5` rangées courtes dans `mainSide`) qui ne s'alignent PAS avec le panneau latéral droit
              const mainCompactRowCount = mainYs.filter((my) => {
                const inRow = mainSide.filter((it) => Math.abs((it.y0 + it.y1) * 0.5 - my) <= 6);
                return inRow.length >= 3 && inRow.every((it) => it.y1 - it.y0 <= 32);
              }).length;
              const railMatchedMainRows = railYs.filter((ry) => mainYs.some((my) => Math.abs(my - ry) <= 5)).length;
              const railIsSidebarNextToTable =
                (mainHasExplicitTable && !railHasExplicitTable) ||
                (mainCompactRowCount >= 5 && (railYs.length === 0 || railMatchedMainRows / railYs.length < 0.45));
              if (!railIsSidebarNextToTable) {
                // Compter les rivières internes dans `mainSide` de largeur de colonne comparable à `railW`
                const mSorted = [...mainSide].sort((a, b) => a.x0 - b.x0);
                let mEnd = mSorted[0]?.x1 ?? 0;
                let internalCols = 0;
                for (let j = 1; j < mSorted.length; j++) {
                  if (mSorted[j].x0 - mEnd >= 6) internalCols++;
                  if (mSorted[j].x1 > mEnd) mEnd = mSorted[j].x1;
                }
                if (internalCols >= 2 && railW >= 180) isCardGridColumn = true;
              }
            }
            if (!isMainDataSplit && !isCardGridColumn && railH >= 130 && mainH >= 130 && railW < mainW * 0.68) {
              const score = gap * 2 + Math.min(railSide.length, 30) * 3 - startY * 0.12;
              if (!best || score > best.score) {
                best = { cutX, startY, score };
              }
            }
          }
        }
        if (cur.x1 > maxEnd) maxEnd = cur.x1;
      }
    }
    if (!best) return null;
    // Remonter `startY` exactement jusqu'au bas du dernier nœud traversant `cutX` (capture `## About`, `Appearance [hide]`, `## Contents` en tête du rail !)
    let maxCrossingBottom = 64;
    for (const id of candIds) {
      const a = world.nodes[id].atom;
      if (a.zPlane !== 0) continue;
      const [x0, y0, w0, h0] = a.vpRect;
      if (y0 < 64) continue;
      if (x0 < best.cutX - 4 && x0 + w0 > best.cutX + 4 && y0 < best.startY) {
        maxCrossingBottom = Math.max(maxCrossingBottom, y0 + h0);
      }
    }
    return { cutX: best.cutX, startY: Math.min(best.startY, maxCrossingBottom + 2) };
  };

  const leftRiver = detectVerticalRailRiver('left', inViewIds);
  const rightRiver = detectVerticalRailRiver('right', inViewIds);

  for (const id of inViewIds) {
    const nd = world.nodes[id];
    const [vx, vy, vww, vhh] = nd.atom.vpRect;
    if (nd.atom.zPlane >= 1 || nd.region8 === 'OVERLAY' || nd.region8 === 'POPOVER') {
      overlayIds.push(id);
    } else if (
      nd.region8 === 'TOP_BAR' ||
      (scrollY < 40 &&
        vy >= -4 &&
        vy + vhh <= 58 &&
        vhh <= 54 &&
        nd.role40 !== 'HEADING_MAIN' &&
        nd.role40 !== 'TABLE_CELL' &&
        nd.role40 !== 'CARD_LINK' &&
        nd.atom.tag !== 'TD' &&
        !(nd.region8 === 'MAIN_STAGE' && nd.regionConf >= 0.55))
    ) {
      topBarIds.push(id);
    } else if (
      nd.region8 === 'LEFT_RAIL' ||
      (leftRiver && vy >= leftRiver.startY - 8 && vx + vww <= leftRiver.cutX + 2 && vww < vw * 0.42)
    ) {
      leftRailIds.push(id);
    } else if (
      nd.region8 === 'RIGHT_RAIL' ||
      (rightRiver && vy >= rightRiver.startY - 8 && vx >= rightRiver.cutX - 2 && vww < vw * 0.36)
    ) {
      rightRailIds.push(id);
    } else if (nd.region8 === 'BOTTOM_BAR') {
      footerIds.push(id);
    } else {
      mainIds.push(id);
    }
  }

  // ── En-tête + télémétrie + diff temporel `CrossTimeMagno` ──
  const today = new Date().toISOString().slice(0, 10);
  const scrollSummary =
    docH <= vh + 60
      ? '100% visible'
      : `${scrollPctStart}–${scrollPctEnd}% (${Math.round(scrollY)}/${Math.round(docH)}px${screensAbove >= 0.4 ? ` · ${screensAbove} screens above` : ''}${screensBelow >= 0.4 ? ` · ${screensBelow} screens below` : ' · bottom'})`;

  const out: string[] = [];
  const safeTitle = world.title ? cleanInline(world.title, 72) : '';
  const safeUrl = sanitizeDisplayUrl(world.url);
  out.push(
    `# [${world.scene12} ${world.sceneConf.toFixed(2)}] ${safeTitle ? JSON.stringify(safeTitle) : '(untitled)'} | ${safeUrl}`,
  );
  out.push(
    `# viewport: ${world.viewport.width}x${world.viewport.height} | scroll: ${scrollSummary} | today: ${today}${world.loading ? ' | LOADING' : ''}`,
  );
  if (world.pageSignals?.antiBot?.blocked) {
    const ab = world.pageSignals.antiBot;
    out.push(
      `# anti_bot: blocked (${ab.kind}: ${cleanInline(ab.reason, 80)}) — WAF/anti-bot challenge detected; do not retry blindly`,
    );
  } else if (world.pageSignals?.consentWall) {
    out.push('# consent_wall: accept_or_subscribe (no visible reject button detected)');
  }

  // Si > 45 % des nœuds visibles changent d'un coup (changement de mise en page global ou fermeture d'overlay), ne pas bruiter chaque lien avec `[Δ ...]`
  let meaningfulDeltaCount = 0;
  if (world.temporalMode) {
    for (const id of inViewIds) {
      if (isMeaningfulDelta(world.nodes[id], world, false)) meaningfulDeltaCount++;
    }
  }
  const suppressDelta = world.temporalMode && inViewIds.length >= 12 && meaningfulDeltaCount > inViewIds.length * 0.45;

  if (world.temporalMode) {
    const changed = inViewIds
      .map((id) => world.nodes[id])
      .filter((nd) => isMeaningfulDelta(nd, world, suppressDelta))
      .slice(0, 8)
      .map((nd) => `@${nd.idx}:${nd.delta8}`);
    const simPart = world.semanticSimilarity !== null ? `sim=${world.semanticSimilarity.toFixed(2)}` : '';
    if (world.noOpAction) {
      out.push(
        `# Δ t-1→t: no_visible_change (${simPart || 'sim=1.00'} — last action had no visible DOM effect)`,
      );
    } else if (changed.length || world.pageChanged) {
      out.push(
        `# Δ t-1→t: ${world.pageChanged ? 'page_changed' : 'same_page'}${simPart ? ` (${simPart})` : ''}${changed.length ? ` | ${changed.join(', ')}` : ''}`,
      );
    }
  }

  if (world.nativeWebMcp.length > 0) {
    const safeNativeNames = world.nativeWebMcp
      .map((t) => sanitizePerceptualText(String(t?.name ?? '')).clean.replace(/[\x00-\x1f\x7f\r\n]+/g, '').trim())
      .filter((nm) => SAFE_NATIVE_WEBMCP_NAME_RE.test(nm))
      .slice(0, 8);
    if (safeNativeNames.length > 0) {
      out.push(`# native_webmcp: ${safeNativeNames.join(', ')}`);
    }
  }

  // 1. OVERLAY BLOQUANT (ordered topmost zPlane / paintOrder first so stacked modals surface their active dismiss CTA first)
  if (overlayIds.length > 0) {
    const hdr = world.blockingOverlay
      ? `\n## OVERLAY (blocking — ${world.occludedCount} background elements hidden; dismiss first)`
      : `\n## OVERLAY / POPOVER`;
    out.push(hdr);
    const layerGroups = new Map<string, { zPlane: number; maxPo: number; ids: number[] }>();
    for (const oid of overlayIds) {
      const a = world.nodes[oid].atom;
      const key = `${a.zPlane}:${a.fixedRootId > 0 ? a.fixedRootId : 0}`;
      let g = layerGroups.get(key);
      if (!g) {
        g = { zPlane: a.zPlane, maxPo: a.paintOrder, ids: [] };
        layerGroups.set(key, g);
      }
      if (a.paintOrder > g.maxPo) g.maxPo = a.paintOrder;
      g.ids.push(oid);
    }
    const orderedLayers = [...layerGroups.values()].sort(
      (a, b) => b.zPlane - a.zPlane || b.maxPo - a.maxPo,
    );
    for (const layer of orderedLayers) {
      out.push(
        ...renderFlowRegion(layer.ids, world, consumed, splicedProseText, {
          includeUrls: opts.includeUrls,
          suppressDelta,
          taintedValues: opts.taintedValues,
          taintedBackendIds: opts.taintedBackendIds,
        }),
      );
    }
  } else if (world.hasScrim && world.occludedCount >= 5) {
    out.push(`\n## OVERLAY (blocking modal backdrop — ${world.occludedCount} elements occluded)`);
  }

  // 2. TOP_BAR (compact sur 1–2 lignes)
  if (topBarIds.length > 0) {
    const topOrdered = xyCut2DTo1D(topBarIds.filter((i) => !consumed.has(i)), world.nodes);
    const searchCtrls: string[] = [];
    const navItems: string[] = [];
    for (const id of topOrdered) {
      const nd = world.nodes[id];
      const piece = renderNodePiece(nd, world, splicedProseText, {
        includeUrls: false,
        compact: true,
        suppressDelta,
        taintedValues: opts.taintedValues,
        taintedBackendIds: opts.taintedBackendIds,
      });
      if (!piece) continue;
      if (isFormControl(nd)) searchCtrls.push(piece);
      else if (navItems.length < 18) navItems.push(piece);
    }
    const extraNav = Math.max(0, topOrdered.length - searchCtrls.length - navItems.length);
    const barParts: string[] = [];
    if (searchCtrls.length) barParts.push(searchCtrls.join(' '));
    if (navItems.length) barParts.push(navItems.join(' · ') + (extraNav > 0 ? ` (+${extraNav})` : ''));
    if (barParts.length) out.push(`\n## TOP_BAR\n${barParts.join(' | ')}`);
  }

  // 3. MAIN (contenu principal 2D → 1D sans perte dans le viewport)
  if (mainIds.length > 0) {
    out.push('\n## MAIN');
    if (world.blockingOverlay && world.occludedCount > 0 && (overlayIds.length > 0 || world.hasScrim)) {
      out.push(`[Note: ${world.occludedCount} elements occluded by blocking overlay above — dismiss overlay to reveal hidden content]`);
    }
    out.push(
      ...renderFlowRegion(mainIds, world, consumed, splicedProseText, {
        includeUrls: opts.includeUrls,
        suppressDelta,
        taintedValues: opts.taintedValues,
        taintedBackendIds: opts.taintedBackendIds,
      }),
    );
  } else if (world.blockingOverlay && world.occludedCount > 0 && (overlayIds.length > 0 || world.hasScrim)) {
    out.push('\n## MAIN\n[Occluded by blocking overlay above — dismiss overlay to see page content]');
  }

  // 4. LEFT_RAIL / RIGHT_RAIL (filtres & sommaires latéraux compacts — préserve 100 % des filtres cochés, plie les longues listes non cochées)
  const compactFilterRailLines = (rawLines: string[], maxUncheckedPerGroup = 5): string[] => {
    const outLines: string[] = [];
    let uncheckedRun = 0;
    let hiddenUnchecked = 0;
    const flushHidden = () => {
      if (hiddenUnchecked > 0) {
        outLines.push(`(+${hiddenUnchecked} more filters — use find("...") or scroll)`);
        hiddenUnchecked = 0;
      }
      uncheckedRun = 0;
    };
    const isUncheckedFilterLine = (ln: string) => {
      if (!ln.startsWith('[@')) return false;
      const barIdx = ln.indexOf('|');
      if (barIdx < 0) return false;
      const head = ln.slice(0, barIdx);
      const tail = ln.slice(barIdx + 1).trimStart();
      return (
        /^\[@\d+ (?:checkbox|radio)(?: |$)/.test(head) &&
        (tail.startsWith('unchecked]') || tail.startsWith('unchecked ·') || tail.startsWith('unchecked·'))
      );
    };
    for (const ln of rawLines) {
      if (isUncheckedFilterLine(ln)) {
        uncheckedRun++;
        if (uncheckedRun <= maxUncheckedPerGroup) {
          outLines.push(ln);
        } else {
          hiddenUnchecked++;
        }
      } else {
        flushHidden();
        outLines.push(ln);
      }
    }
    flushHidden();
    return outLines;
  };

  const packRailLines = (rawLines: string[], maxPacked: number, compactFilters = false): string[] => {
    const pre = compactFilters ? compactFilterRailLines(rawLines, 5) : rawLines;
    const packed: string[] = [];
    let cur = '';
    for (const ln of pre.slice(0, 60)) {
      if (ln.startsWith('#') || ln.startsWith('|') || ln.length > 72) {
        if (cur) { packed.push(cur); cur = ''; }
        packed.push(ln);
      } else if (!cur) {
        cur = ln;
      } else if (cur.length + ln.length + 3 <= 115) {
        cur += ' · ' + ln;
      } else {
        packed.push(cur);
        cur = ln;
      }
    }
    if (cur) packed.push(cur);
    if (packed.length > maxPacked) {
      return [...packed.slice(0, maxPacked), `(+${packed.length - maxPacked} more lines in rail)`];
    }
    return packed;
  };

  if (leftRailIds.length > 0) {
    const lLines = renderFlowRegion(leftRailIds, world, consumed, splicedProseText, {
      includeUrls: false,
      compact: true,
      suppressDelta,
      taintedValues: opts.taintedValues,
      taintedBackendIds: opts.taintedBackendIds,
    });
    if (lLines.length) {
      out.push('\n## LEFT_RAIL');
      out.push(...packRailLines(lLines, 16, true));
    }
  }
  if (rightRailIds.length > 0) {
    const rLines = renderFlowRegion(rightRailIds, world, consumed, splicedProseText, {
      includeUrls: false,
      compact: true,
      suppressDelta,
      taintedValues: opts.taintedValues,
      taintedBackendIds: opts.taintedBackendIds,
    });
    if (rLines.length) {
      out.push('\n## RIGHT_RAIL');
      out.push(...packRailLines(rLines, 16, true));
    }
  }

  // 5. BOTTOM_BAR
  if (footerIds.length > 0) {
    const fOrdered = xyCut2DTo1D(footerIds.filter((i) => !consumed.has(i)), world.nodes);
    const limit = scrollPctEnd >= 82 ? 20 : 8;
    const fParts: string[] = [];
    for (const id of fOrdered) {
      const piece = renderNodePiece(world.nodes[id], world, splicedProseText, {
        includeUrls: false,
        compact: true,
        suppressDelta,
        taintedValues: opts.taintedValues,
        taintedBackendIds: opts.taintedBackendIds,
      });
      if (piece) fParts.push(piece);
      if (fParts.length >= limit) break;
    }
    const rem = Math.max(0, fOrdered.length - fParts.length);
    if (fParts.length) {
      out.push(`\n## BOTTOM_BAR\n${fParts.join(' · ')}${rem > 0 ? ` (+${rem} more)` : ''}`);
    }
  }

  // 6. Radar hors-écran (`above_fold` + `below_fold` : titres, prix, CTAs, tableaux classés par saillance `readingScore`)
  const sectionBlocks: Array<{ kind: 'header' | 'overlay' | 'top' | 'main' | 'left' | 'right' | 'bottom' | 'radar'; text: string }> = [
    { kind: 'header', text: out.join('\n') },
  ];
  const radarLines: string[] = [];
  if (!includeOffscreen && offscreenLandmarks.length > 0) {
    const dedupMarks = (arr: Array<{ y: number; text: string; priority: number }>) => {
      const seenNorm: string[] = [];
      return arr.filter((l) => {
        const k = normCmp(l.text);
        if (!k || seenNorm.some((s) => s === k || (s.length >= 4 && (k.startsWith(s) || s.startsWith(k))))) {
          return false;
        }
        seenNorm.push(k);
        return true;
      });
    };
    const pickTopByReadingOrder = (arr: Array<{ y: number; text: string; priority: number }>, limit: number) => {
      if (arr.length <= limit) return arr.sort((a, b) => a.y - b.y);
      return [...arr]
        .sort((a, b) => b.priority - a.priority || a.y - b.y)
        .slice(0, limit)
        .sort((a, b) => a.y - b.y);
    };
    if (scrollY > 200) {
      const aboveAll = dedupMarks(offscreenLandmarks.filter((l) => l.y < scrollY - 20));
      const above = pickTopByReadingOrder(aboveAll, 4);
      if (above.length > 0) {
        radarLines.push(
          `# above_fold: ${above.map((l) => `[y=${l.y}] ${JSON.stringify(l.text)}`).join(' · ')}${aboveAll.length > 4 ? ` (+${aboveAll.length - 4} more)` : ''}`,
        );
      }
    }
    const belowAll = dedupMarks(offscreenLandmarks.filter((l) => l.y >= scrollY + vh - 20));
    const below = pickTopByReadingOrder(belowAll, 10);
    if (below.length > 0) {
      radarLines.push(
        `# below_fold: ${below.map((l) => `[y=${l.y}] ${JSON.stringify(l.text)}`).join(' · ')}${belowAll.length > 10 ? ` (+${belowAll.length - 10} more)` : ''}`,
      );
    }
  }
  if (radarLines.length) {
    sectionBlocks.push({ kind: 'radar', text: '\n' + radarLines.join('\n') });
  }

  let text = sectionBlocks.map((b) => b.text).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length > maxChars) {
    // Troncature prioritaire : préserver `# header`, `## OVERLAY`, `## MAIN`, `# below_fold` avant de rogner les rails/footers
    const parts = text.split(/\n(?=## )/);
    const dropOrder = ['## BOTTOM_BAR', '## RIGHT_RAIL', '## LEFT_RAIL'];
    let working = [...parts];
    for (const dropHdr of dropOrder) {
      if (working.join('\n').length <= maxChars) break;
      const idx = working.findIndex((p) => p.startsWith(dropHdr));
      if (idx >= 0) working.splice(idx, 1);
    }
    text = working.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length > maxChars) {
      text = text.slice(0, maxChars - 60).trimEnd() + `\n... [truncated at ${maxChars} chars — scroll to inspect more]`;
    }
  }

  text = redactTaintedText(text, opts.taintedValues);

  return {
    text,
    scene12: world.scene12,
    sceneConf: Math.round(world.sceneConf * 100) / 100,
    visibleNodes: inViewIds.length,
    totalNodes: world.nodes.length,
    interactiveCount,
    blockingOverlay: world.blockingOverlay,
    scrollPctStart,
    scrollPctEnd,
    screensBelow,
    screensAbove,
    tokenEstimate: Math.ceil(text.length / 4),
    ...(world.pageSignals?.antiBot ? { antiBot: world.pageSignals.antiBot } : {}),
    ...(world.pageSignals?.httpStatus !== undefined ? { httpStatus: world.pageSignals.httpStatus } : {}),
    ...(world.pageSignals?.consentWall ? { consentWall: true } : {}),
  };
}
