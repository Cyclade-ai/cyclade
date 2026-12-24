/**
 * CYCLADE WEBMCP — Declarative extraction (`amont` / `semantic` / `page_meta`) and post-step expectations.
 */

import { misalignedItem, missedListLinks } from './list-alignment';
import { isInformationalRegion } from '../brain/control-changes';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { normalizeLabel } from '../labels';
import { redactSensitiveUrl } from '@cyclade/cdp-core';
import { FORBIDDEN_PROTO_KEYS } from '../security/redact';
import { matchesRegionName } from '../shared/regions';
import { matchesExtractRoleGroup } from './anchor-learn';
import { resolveSemanticAnchor } from './anchor-score';
import { parseStrictLocalizedNumber } from './expr';
import { interpolateTemplate, type WebMcpReplayPage } from './replay-types';
import { validateSafeDeclarativeRegex } from './schema-regex';
import type { WebMcpExpectation, WebMcpExtractSource, WebMcpExtractStep, WebMcpRegionFilter } from './schema-types';

function getByDotPath(root: unknown, fieldPath: string): unknown {
  if (!fieldPath) return root;
  const segments = fieldPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === null || cur === undefined || FORBIDDEN_PROTO_KEYS.has(seg)) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(seg)) {
      cur = cur[Number(seg)];
    } else if (typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, seg)) {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

function isNonEmptyExtractVal(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return false;
  if (Array.isArray(v) && v.length === 0) return false;
  return true;
}

function parseExtractedValue(raw: unknown, parseAs?: 'string' | 'number' | 'boolean' | 'array' | 'object'): unknown {
  if (parseAs === 'number') {
    return parseStrictLocalizedNumber(raw);
  }
  if (parseAs === 'boolean') {
    if (raw === undefined || raw === null || raw === '') return null;
    return Boolean(raw);
  }
  if (parseAs === 'array') return Array.isArray(raw) ? raw : raw != null && raw !== '' ? [raw] : [];
  if (parseAs === 'object') {
    if (raw === undefined || raw === null || raw === '') return null;
    return typeof raw === 'object' ? raw : { value: raw };
  }
  if (parseAs === 'string') {
    if (typeof raw === 'string') return raw;
    if (raw === null || raw === undefined) return '';
    if (typeof raw === 'object') return JSON.stringify(raw);
    return String(raw);
  }
  if (raw !== null && typeof raw === 'object') return raw;
  return typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
}

function normExtractCmp(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function rectEnclosesTol(
  outer: readonly [number, number, number, number],
  inner: readonly [number, number, number, number],
  tol = 8,
): boolean {
  return (
    inner[0] >= outer[0] - tol &&
    inner[1] >= outer[1] - tol &&
    inner[0] + inner[2] <= outer[0] + outer[2] + tol &&
    inner[1] + inner[3] <= outer[1] + outer[3] + tol
  );
}

const NEVER_FOLLOW_VALUE_ROLES = new Set([
  'CARD_LINK',
  'NAV_LINK',
  'INLINE_LINK',
  'HEADING_MAIN',
  'HEADING_SECTION',
  'TAB',
  'BREADCRUMB',
  'PAGINATION',
  'PRIMARY_CTA',
  'COMMIT_CTA',
  'ACTION_BUTTON',
  'ICON_BUTTON',
  'FILTER_OPTION',
  'METRIC_VALUE',
  'PRICE_VALUE',
  'RATING_BADGE',
  'RESULT_COUNTER',
  'TABLE_CELL',
  'PROSE_BLOCK',
]);

const LABEL_KEY_VALUE_ROLES = new Set(['FIELD_LABEL', 'TABLE_HEADER']);
const CONTENT_COLLECTION_ROLES = new Set([
  'CARD_LINK',
  'HEADING_MAIN',
  'HEADING_SECTION',
  'PROSE_BLOCK',
  'TABLE_CELL',
]);
const NO_TEXT_DEDUP_ROLES = new Set([
  'PRICE_VALUE',
  'METRIC_VALUE',
  'RATING_BADGE',
  'TABLE_CELL',
  'PROSE_BLOCK',
  'ENTITY_METRIC',
]);
const GRID_COLUMN_RECOVERY_ROLES = new Set([
  'CARD_LINK',
  'PRICE_VALUE',
  'METRIC_VALUE',
  'RATING_BADGE',
  'HEADING_SECTION',
]);
const BARE_METRIC_TOKEN_RE = /^(?:[★☆]\s*)?\d+(?:[.,\s]\d+)?\s*[kKmMbB%]?$/;
const BARE_PRICE_PREFIX_RE = /^(?:[àa]\s+partir\s+de|from|d[eè]s)\s+/i;

function isFakeBarePriceCardLink(nd: CycladeNode, txt: string, href: string): boolean {
  if (nd.atom.isNativeLink || href) return false;
  const t = txt.trim();
  if (!t || t.length > 64) return false;
  const stripped = t.replace(BARE_PRICE_PREFIX_RE, '').trim();
  return parseStrictLocalizedNumber(stripped) !== null;
}

function sortReadingOrderNodes(nodes: CycladeNode[]): CycladeNode[] {
  if (nodes.length <= 1) return [...nodes];
  const byY = [...nodes].sort(
    (a, b) => a.atom.docRect[1] - b.atom.docRect[1] || a.atom.docRect[0] - b.atom.docRect[0] || a.idx - b.idx,
  );
  const rows: Array<{ top: number; bot: number; sumCy: number; sumH: number; items: CycladeNode[] }> = [];
  for (const nd of byY) {
    const r = nd.atom.docRect;
    const cy = r[1] + r[3] * 0.5;
    const last = rows[rows.length - 1];
    if (last) {
      const avgCy = last.sumCy / last.items.length;
      const avgH = last.sumH / last.items.length;
      const vOverlap = Math.min(last.bot, r[1] + r[3]) - Math.max(last.top, r[1]);
      if (vOverlap > 0 || Math.abs(cy - avgCy) <= Math.max(24, avgH * 0.6)) {
        last.items.push(nd);
        last.top = Math.min(last.top, r[1]);
        last.bot = Math.max(last.bot, r[1] + r[3]);
        last.sumCy += cy;
        last.sumH += r[3];
        continue;
      }
    }
    rows.push({ top: r[1], bot: r[1] + r[3], sumCy: cy, sumH: r[3], items: [nd] });
  }
  const out: CycladeNode[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.atom.docRect[0] - b.atom.docRect[0] || a.idx - b.idx);
    out.push(...row.items);
  }
  return out;
}

function computeScreensBelow(world: CycladeWorld): { scrollY: number; screensBelow: number } {
  const vpH =
    world.visualViewport?.height && world.visualViewport.height > 0
      ? world.visualViewport.height
      : (world.viewport?.height ?? 0);
  const docH = world.scroll?.docHeight ?? 0;
  const scrollY = Math.max(0, world.scroll?.y ?? 0);
  if (vpH <= 0 || docH <= 0) return { scrollY, screensBelow: 0 };
  const vvOy =
    world.visualViewport && Number.isFinite(world.visualViewport.offsetTop) ? world.visualViewport.offsetTop : 0;
  const visBotDoc = Math.max(0, scrollY + vvOy) + vpH;
  let maxDocBottom = Math.max(vpH, docH);
  for (const nd of world.nodes) {
    const a = nd.atom;
    if (!a || a.occluded || a.opticallyInvisible || a.scrollClippedOut) continue;
    const bottom = a.docRect[1] + a.docRect[3];
    if (bottom > maxDocBottom) maxDocBottom = Math.ceil(bottom);
  }
  const screensBelow = Math.round((Math.max(0, maxDocBottom - visBotDoc) / vpH) * 10) / 10;
  return { scrollY, screensBelow };
}

function assignCardSiblings(
  keptNodes: CycladeNode[],
  world: CycladeWorld,
): { pricesByCardIdx: Map<number, string>; ratingsByCardIdx: Map<number, string> } {
  const pricesByCardIdx = new Map<number, string>();
  const ratingsByCardIdx = new Map<number, string>();
  if (keptNodes.length === 0) return { pricesByCardIdx, ratingsByCardIdx };

  const keptByIdx = new Map<number, CycladeNode>();
  for (const k of keptNodes) keptByIdx.set(k.idx, k);

  const sameEntityMap = world.edges?.sameEntity;
  const linkedOwner = (candIdx: number): CycladeNode | null => {
    if (!sameEntityMap) return null;
    for (const [aIdx, peers] of sameEntityMap.entries()) {
      if (aIdx === candIdx) {
        for (const p of peers) {
          const hit = keptByIdx.get(p);
          if (hit) return hit;
        }
      } else if (keptByIdx.has(aIdx) && peers.includes(candIdx)) {
        return keptByIdx.get(aIdx)!;
      }
    }
    return null;
  };

  const assignRole = (role: 'PRICE_VALUE' | 'RATING_BADGE', outMap: Map<number, string>) => {
    const bestDistByCard = new Map<number, number>();
    for (const cand of world.nodes) {
      const ca = cand.atom;
      if (!ca || ca.occluded || ca.opticallyInvisible || ca.scrollClippedOut) continue;
      if (cand.role40 !== role) continue;
      if (cand.region8 === 'TOP_BAR' || cand.region8 === 'BOTTOM_BAR') continue;
      const txt = ca.texte.trim();
      if (!txt) continue;

      let owner = linkedOwner(cand.idx);
      let ownerDist = 0;
      if (!owner) {
        const cr = ca.docRect;
        const cCx = cr[0] + cr[2] * 0.5;
        const cCy = cr[1] + cr[3] * 0.5;
        let bestCard: CycladeNode | null = null;
        let bestDist = Infinity;
        for (const card of keptNodes) {
          if (card.atom.zPlane !== ca.zPlane) continue;
          const kr = card.atom.docRect;
          const kCx = kr[0] + kr[2] * 0.5;
          const kCy = kr[1] + kr[3] * 0.5;
          const dy = cCy - kCy;
          if (dy < -80 || dy > 280) continue;
          const hOverlap = Math.min(kr[0] + kr[2], cr[0] + cr[2]) - Math.max(kr[0], cr[0]);
          const dx = Math.abs(cCx - kCx);
          if (hOverlap <= 0 && dx > Math.max(220, kr[2] * 1.1)) continue;
          // Prefer prices/ratings in the same column just below the card title
          const dist = Math.hypot(dx * 1.4, dy < 0 ? Math.abs(dy) * 1.8 : dy);
          if (dist < bestDist) {
            bestDist = dist;
            bestCard = card;
          }
        }
        owner = bestCard;
        ownerDist = bestDist;
      }

      if (owner) {
        const prevDist = bestDistByCard.get(owner.idx);
        if (prevDist === undefined || ownerDist < prevDist) {
          bestDistByCard.set(owner.idx, ownerDist);
          outMap.set(owner.idx, txt);
        }
      }
    }
  };

  assignRole('PRICE_VALUE', pricesByCardIdx);
  assignRole('RATING_BADGE', ratingsByCardIdx);
  return { pricesByCardIdx, ratingsByCardIdx };
}

function isPrimaryEntityNode(nd: CycladeNode): boolean {
  return Boolean(
    NEVER_FOLLOW_VALUE_ROLES.has(nd.role40) ||
      nd.atom.isNativeLink ||
      nd.atom.isNativeButton ||
      /^H[1-6]$/.test(nd.atom.tag),
  );
}

function extractNodePrimaryText(
  nd: CycladeNode,
  world: CycladeWorld,
  src: WebMcpExtractSource,
  isArrayMode: boolean,
): string {
  const own = nd.atom.texte.trim();
  const explicitRoleTarget = Boolean(src.role40 || src.roleGroup);
  const allowFollowValueOf =
    !explicitRoleTarget && !isPrimaryEntityNode(nd) && (isArrayMode ? LABEL_KEY_VALUE_ROLES.has(nd.role40) : true);
  if (allowFollowValueOf) {
    const valDst = world.edges.valueOf.get(nd.idx)?.[0];
    if (valDst !== undefined) {
      const dstNode = world.nodes[valDst];
      if (dstNode && !dstNode.atom.occluded && !dstNode.atom.opticallyInvisible && !dstNode.atom.scrollClippedOut) {
        const dstTxt = dstNode.atom.texte.trim();
        if (dstTxt) return dstTxt;
      }
    }
  }
  return own;
}

export function compileOptionalSafeRegex(pattern: string | undefined): RegExp | null {
  if (!pattern) return null;
  if (!validateSafeDeclarativeRegex(pattern).valid) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function recoverSingleResultTitleNode(
  world: CycladeWorld,
  src: WebMcpExtractSource,
  extractAttr: string,
  isArrayMode: boolean,
  allowedRegions: WebMcpRegionFilter[] | null,
  excludedRegions: WebMcpRegionFilter[] | null,
  wantLbl: string,
  matchesNonRegionFilters: (nd: CycladeNode, t: string, href: string, ignoreTopBarExclusion?: boolean) => boolean,
): CycladeNode | null {
  const wantsMainContent = Boolean(
    allowedRegions && allowedRegions.some((rg) => rg === 'MAIN_CONTENT' || rg === 'MAIN'),
  );
  const leftRailExcluded = Boolean(excludedRegions && excludedRegions.includes('LEFT_RAIL'));
  const visiblePrices = world.nodes.filter((nd) => {
    const a = nd.atom;
    if (!a || a.occluded || a.opticallyInvisible || a.scrollClippedOut) return false;
    if (nd.role40 !== 'PRICE_VALUE') return false;
    if (nd.region8 === 'TOP_BAR' || nd.region8 === 'BOTTOM_BAR') return false;
    if (excludedRegions && excludedRegions.some((rg) => matchesRegionName(nd, rg))) return false;
    if (allowedRegions && !allowedRegions.some((rg) => matchesRegionName(nd, rg))) {
      if (!(wantsMainContent && !leftRailExcluded && nd.region8 === 'LEFT_RAIL')) return false;
    }
    return a.texte.trim().length > 0;
  });
  const isSinglePriceCluster =
    visiblePrices.length === 1 ||
    (visiblePrices.length === 2 &&
      Math.abs(visiblePrices[0].atom.docRect[1] - visiblePrices[1].atom.docRect[1]) <= 80 &&
      Math.abs(visiblePrices[0].atom.docRect[0] - visiblePrices[1].atom.docRect[0]) <= 220);
  if (!isSinglePriceCluster) return null;

  const anchorPrice = visiblePrices[0];
  const pr = anchorPrice.atom.docRect;
  const pCx = pr[0] + pr[2] * 0.5;
  const pCy = pr[1] + pr[3] * 0.5;
  const sameEntity = world.edges?.sameEntity;
  let bestCand: CycladeNode | null = null;
  let bestScore = Infinity;

  for (const cand of world.nodes) {
    const a = cand.atom;
    if (!a || a.occluded || a.opticallyInvisible || a.scrollClippedOut) continue;
    if (a.isNativeButton || a.isNativeInput || a.isNativeSelect) continue;
    if (
      cand.role40 === 'PRIMARY_CTA' ||
      cand.role40 === 'COMMIT_CTA' ||
      cand.role40 === 'ACTION_BUTTON' ||
      cand.role40 === 'PRICE_VALUE' ||
      cand.role40 === 'BREADCRUMB' ||
      cand.role40 === 'PAGINATION'
    ) {
      continue;
    }
    const isEligibleLink =
      a.isNativeLink &&
      (cand.role40 === 'NAV_LINK' ||
        cand.role40 === 'INLINE_LINK' ||
        cand.role40 === 'HEADING_SECTION' ||
        cand.role40 === 'HEADING_MAIN');
    const isEligibleHeading =
      extractAttr !== 'href' &&
      (cand.role40 === 'HEADING_MAIN' || cand.role40 === 'HEADING_SECTION' || /^H[1-4]$/.test(a.tag));
    if (!isEligibleLink && !isEligibleHeading) continue;
    if (cand.region8 === 'BOTTOM_BAR') continue;
    if (a.zPlane !== anchorPrice.atom.zPlane) continue;

    const t = extractNodePrimaryText(cand, world, src, isArrayMode);
    const href = (a.href || '').trim();
    if (!t && extractAttr !== 'href') continue;
    if (isFakeBarePriceCardLink(cand, t, href)) continue;
    if (wantLbl && !t.toLowerCase().includes(wantLbl) && !world.labelOf(cand.idx).toLowerCase().includes(wantLbl)) {
      continue;
    }
    if (!matchesNonRegionFilters(cand, t, href, true)) continue;

    const isGraphLinked = Boolean(
      sameEntity &&
        (sameEntity.get(cand.idx)?.includes(anchorPrice.idx) ||
          sameEntity.get(anchorPrice.idx)?.includes(cand.idx)),
    );
    const cr = a.docRect;
    const cCx = cr[0] + cr[2] * 0.5;
    const cCy = cr[1] + cr[3] * 0.5;
    const dx = Math.abs(cCx - pCx);
    const dy = pCy - cCy; // positive when title is above price
    const hGap = Math.max(0, pr[0] - (cr[0] + cr[2]), cr[0] - (pr[0] + pr[2]));
    const hOverlap = Math.min(cr[0] + cr[2], pr[0] + pr[2]) - Math.max(cr[0], pr[0]);
    const tightlyCoLocatedWithPrice =
      isGraphLinked ||
      (Math.abs(dy) <= 60 && hGap <= 140) ||
      (hOverlap > 0 && dy >= -20 && dy <= 72);

    const sameCardBox =
      a.boiteParente > 0 && a.boiteParente === anchorPrice.atom.boiteParente;

    // Never cross out of `<main>` into header/nav/sidebar chrome (`<header><nav><a href="/cart">Panier</a>`),
    // regardless of whether Cyclade-1 assigned that nav link to TOP_BAR or LEFT_RAIL.
    if (anchorPrice.atom.isMainContent && !a.isMainContent) continue;

    // On compact single-result pages near y≈150px, Cyclade-1 can classify the single card link as TOP_BAR
    // while classifying its adjacent price as MAIN_STAGE. Allow TOP_BAR ONLY for non-NAV_LINK candidates
    // inside the same parent card container (or sameEntity edge) as the verified MAIN_STAGE price, never
    // grabbing header/nav links like `/cart` or `/`.
    if (cand.region8 === 'TOP_BAR') {
      if (
        cand.role40 === 'NAV_LINK' ||
        !(isGraphLinked || (sameCardBox && tightlyCoLocatedWithPrice)) ||
        href === '/' ||
        /^https?:\/\/[^/]+\/?$/i.test(href)
      ) {
        continue;
      }
    } else {
      if (excludedRegions && excludedRegions.some((rg) => matchesRegionName(cand, rg))) continue;
      if (allowedRegions && !allowedRegions.some((rg) => matchesRegionName(cand, rg))) {
        if (!(wantsMainContent && !leftRailExcluded && cand.region8 === 'LEFT_RAIL')) continue;
        if (cand.role40 === 'NAV_LINK' && !isGraphLinked && !sameCardBox) continue;
      }
    }

    const maxDx = isEligibleHeading ? 360 : 280;
    const maxDy = isEligibleHeading ? 320 : 220;
    if (!isGraphLinked && (dx > maxDx || dy < -100 || dy > maxDy)) continue;
    const baseDist = isGraphLinked ? 0 : Math.hypot(dx, Math.abs(dy));
    const score = baseDist + (isEligibleLink ? 0 : 40) + (cand.region8 === 'TOP_BAR' ? 25 : 0);
    if (score < bestScore) {
      bestScore = score;
      bestCand = cand;
    }
  }
  return bestCand;
}

export function runExtractStep(
  step: WebMcpExtractStep,
  world: CycladeWorld,
  page: WebMcpReplayPage,
  args: Record<string, unknown>,
): {
  outputs: Record<string, unknown>;
  emptyFields: string[];
  extractWarnings: string[];
  failedRequiredFields: string[];
  incompleteFields: string[];
} {
  const out: Record<string, unknown> = {};
  const emptyFields: string[] = [];
  const extractWarnings: string[] = [];
  const failedRequiredFields: string[] = [];
  const incompleteFields: string[] = [];
  const arrayFieldMeta: Array<{ fieldName: string; length: number; cap: number; isArrayMode: boolean }> = [];
  const listNodes = new Map<string, { role: string; nodes: CycladeNode[]; texts: string[] }>();
  const fieldMeta: Array<{
    fieldName: string;
    isEmpty: boolean;
    isArrayMode: boolean;
    isMetaOnly: boolean;
    required: boolean | undefined;
    merge: 'replace' | 'append' | undefined;
    sources: WebMcpExtractSource[];
    hasEmptyStructuredText: boolean;
  }> = [];

  for (const [fieldName, spec] of Object.entries(step.fields)) {
    if (FORBIDDEN_PROTO_KEYS.has(fieldName)) continue;
    let val: unknown = undefined;
    let fieldCap = Infinity;
    let fieldArrayMode = spec.parseAs === 'array';
    for (const src of spec.sources) {
      let srcCap = Infinity;
      let srcArrayMode = spec.parseAs === 'array';
      if (src.kind === 'page_meta') {
        if (src.metaKey === 'url') val = world.url;
        else if (src.metaKey === 'title') val = world.title;
        else if (src.metaKey === 'scene') val = world.scene12;
      } else if (src.kind === 'amont') {
        const recent = page.networkJson(12);
        if (src.amontField) {
          for (let i = recent.length - 1; i >= 0; i--) {
            const hit = getByDotPath(recent[i].data, src.amontField);
            if (isNonEmptyExtractVal(hit)) {
              val = hit;
              break;
            }
          }
        } else if (recent.length > 0 && isNonEmptyExtractVal(recent[recent.length - 1].data)) {
          val = recent[recent.length - 1].data;
        }
      } else if (src.kind === 'semantic') {
        const wantTextContains = src.textContains
          ? String(interpolateTemplate(src.textContains, args, {})).trim().toLowerCase()
          : '';
        const wantExcludeTexts: string[] = Array.isArray(src.excludeTextContains)
          ? src.excludeTextContains
              .map((ex) => String(interpolateTemplate(ex, args, {})).trim().toLowerCase())
              .filter(Boolean)
          : src.excludeTextContains
            ? [String(interpolateTemplate(src.excludeTextContains, args, {})).trim().toLowerCase()].filter(Boolean)
            : [];
        const wantHrefContains = src.hrefContains
          ? String(interpolateTemplate(src.hrefContains, args, {})).trim().toLowerCase()
          : '';
        const textRe = compileOptionalSafeRegex(src.textPattern);
        const hrefRe = compileOptionalSafeRegex(src.hrefPattern);
        const allowedRegions: WebMcpRegionFilter[] | null =
          src.region !== undefined ? (Array.isArray(src.region) ? src.region : [src.region]) : null;
        const excludedRegions: WebMcpRegionFilter[] | null =
          Array.isArray(src.excludeRegions) && src.excludeRegions.length > 0 ? src.excludeRegions : null;
        const maxItems = src.limit ?? src.maxItems;
        if (maxItems !== undefined) srcCap = maxItems;
        const minLen = src.minTextLength ?? 0;
        const extractAttr = src.extract ?? 'text';
        const MAX_REGEX_INPUT_CHARS = 4096;

        const matchesNonRegionFilters = (
          nd: CycladeNode,
          t: string,
          href: string,
          ignoreTopBarExclusion = false,
        ): boolean => {
          if (
            excludedRegions &&
            excludedRegions.some((rg) => !(ignoreTopBarExclusion && rg === 'TOP_BAR') && matchesRegionName(nd, rg))
          ) {
            return false;
          }
          if (minLen > 0 && t.length < minLen) return false;
          const lowerT = t.toLowerCase();
          if (wantTextContains && !lowerT.includes(wantTextContains)) return false;
          if (wantExcludeTexts.length > 0 && wantExcludeTexts.some((ex) => lowerT.includes(ex))) return false;
          if (textRe && !textRe.test(t.slice(0, MAX_REGEX_INPUT_CHARS))) return false;
          if (wantHrefContains && !href.toLowerCase().includes(wantHrefContains)) return false;
          if (hrefRe && !hrefRe.test(href.slice(0, MAX_REGEX_INPUT_CHARS))) return false;
          if (extractAttr === 'href' && !href) return false;
          return true;
        };

        const matchesSemanticFilters = (nd: CycladeNode, t: string, href: string): boolean => {
          if (allowedRegions && !allowedRegions.some((rg) => matchesRegionName(nd, rg))) return false;
          return matchesNonRegionFilters(nd, t, href);
        };

        const formatExtractedNode = (
          nd: CycladeNode,
          txt: string,
          href: string,
          cardInfo?: { price?: string; rating?: string },
        ): unknown => {
          if (extractAttr === 'href') return href;
          if (extractAttr === 'value') return (nd.liveValue || nd.atom.valeur || txt).trim();
          if (extractAttr === 'entity') {
            return { text: txt, ...(href ? { href } : {}), role40: nd.role40, region8: nd.region8 };
          }
          if (extractAttr === 'card') {
            const pNum = cardInfo?.price ? parseStrictLocalizedNumber(cardInfo.price) : null;
            return {
              text: txt,
              ...(href ? { href } : {}),
              ...(cardInfo?.price ? { price: cardInfo.price } : {}),
              ...(pNum !== null ? { priceNumber: pNum } : {}),
              ...(cardInfo?.rating ? { rating: cardInfo.rating } : {}),
              role40: nd.role40,
              region8: nd.region8,
            };
          }
          return txt;
        };

        if (spec.parseAs === 'array' || src.all || extractAttr === 'card') {
          srcArrayMode = true;
          const wantLbl = (src.label || '').trim().toLowerCase();
          const matchesNodeBasics = (nd: CycladeNode, allowRegionCheck: boolean): boolean => {
            if (nd.atom.occluded || nd.atom.opticallyInvisible || nd.atom.scrollClippedOut) return false;
            const t = extractNodePrimaryText(nd, world, src, true);
            if (!t && extractAttr !== 'href') return false;
            if (src.role40 && nd.role40 !== src.role40) return false;
            if (src.roleGroup && !matchesExtractRoleGroup(nd.role40, src.roleGroup)) return false;
            if (wantLbl && !t.toLowerCase().includes(wantLbl) && !world.labelOf(nd.idx).toLowerCase().includes(wantLbl)) {
              return false;
            }
            const href = (nd.atom.href || '').trim();
            if (src.role40 === 'CARD_LINK' && isFakeBarePriceCardLink(nd, t, href)) return false;
            return allowRegionCheck ? matchesSemanticFilters(nd, t, href) : matchesNonRegionFilters(nd, t, href);
          };

          let rawMatched = world.nodes.filter((nd) => matchesNodeBasics(nd, true));

          // Column-1 LEFT_RAIL recovery Y-aligned with MAIN_STAGE product grid (preserves region: "MAIN_CONTENT")
          const wantsMainContent = Boolean(
            allowedRegions && allowedRegions.some((rg) => rg === 'MAIN_CONTENT' || rg === 'MAIN'),
          );
          const leftRailExcluded = Boolean(excludedRegions && excludedRegions.includes('LEFT_RAIL'));
          if (wantsMainContent && !leftRailExcluded && rawMatched.length > 0) {
            const mainStagePeers = rawMatched.filter((nd) => nd.region8 === 'MAIN_STAGE');
            if (mainStagePeers.length > 0) {
              const matchedIdxSet = new Set(rawMatched.map((nd) => nd.idx));
              const recovered: CycladeNode[] = [];
              for (const cand of world.nodes) {
                if (matchedIdxSet.has(cand.idx)) continue;
                if (cand.region8 !== 'LEFT_RAIL') continue;
                if (!GRID_COLUMN_RECOVERY_ROLES.has(cand.role40)) continue;
                if (!matchesNodeBasics(cand, false)) continue;
                const cr = cand.atom.docRect;
                const cCy = cr[1] + cr[3] * 0.5;
                const isGridCol1 = mainStagePeers.some((peer) => {
                  if (peer.role40 !== cand.role40 || peer.atom.zPlane !== cand.atom.zPlane) return false;
                  const pr = peer.atom.docRect;
                  if (cr[0] >= pr[0] - 20) return false;
                  const pCy = pr[1] + pr[3] * 0.5;
                  const vOverlap = Math.min(cr[1] + cr[3], pr[1] + pr[3]) - Math.max(cr[1], pr[1]);
                  const yAligned = vOverlap > 0 || Math.abs(cCy - pCy) <= Math.max(48, Math.max(cr[3], pr[3]) * 0.75);
                  if (!yAligned) return false;
                  const wRatio = pr[2] > 0 ? cr[2] / pr[2] : 1;
                  const minRatio = cand.role40 === 'CARD_LINK' || cand.role40 === 'HEADING_SECTION' ? 0.45 : 0.3;
                  const maxRatio = cand.role40 === 'CARD_LINK' || cand.role40 === 'HEADING_SECTION' ? 2.2 : 3.0;
                  return wRatio >= minRatio && wRatio <= maxRatio;
                });
                if (isGridCol1) {
                  recovered.push(cand);
                  matchedIdxSet.add(cand.idx);
                }
              }
              if (recovered.length > 0) {
                rawMatched = sortReadingOrderNodes([...rawMatched, ...recovered]);
              }
            }
          }

          if (src.role40 === 'CARD_LINK') {
            const missed = missedListLinks(world, rawMatched, (nd) => {
              const text = extractNodePrimaryText(nd, world, src, true);
              return Boolean(text) && !nd.atom.occluded && !nd.atom.opticallyInvisible && !nd.atom.scrollClippedOut &&
                (!wantLbl || text.toLowerCase().includes(wantLbl)) && matchesSemanticFilters(nd, text, (nd.atom.href || '').trim());
            });
            if (missed.length > 0) rawMatched = sortReadingOrderNodes([...rawMatched, ...missed]);
          }

          // Single-result fallback: when CARD_LINK yields 0 matches, recover a co-located link or main-content heading near a unique PRICE_VALUE
          if (rawMatched.length === 0 && src.role40 === 'CARD_LINK') {
            const bestLink = recoverSingleResultTitleNode(
              world,
              src,
              extractAttr,
              true,
              allowedRegions,
              excludedRegions,
              wantLbl,
              matchesNonRegionFilters,
            );
            if (bestLink) rawMatched = [bestLink];
          }

          const targetRoleName = src.role40 || src.roleGroup || '';
          if (rawMatched.length > 0 && !allowedRegions && !excludedRegions && CONTENT_COLLECTION_ROLES.has(targetRoleName)) {
            const nonChrome = rawMatched.filter((nd) => nd.region8 !== 'TOP_BAR' && nd.region8 !== 'BOTTOM_BAR');
            if (nonChrome.length > 0) {
              rawMatched = nonChrome;
            } else {
              extractWarnings.push(
                `extract field "${fieldName}" (${targetRoleName}) matched only TOP_BAR/BOTTOM_BAR chrome elements — add region/hrefContains filters if unintended.`,
              );
            }
          }

          if (rawMatched.length > 0) {
            const textOfNode = (nd: CycladeNode): string => extractNodePrimaryText(nd, world, src, true);
            const areaOf = (r: readonly [number, number, number, number]) => Math.max(0, r[2]) * Math.max(0, r[3]);
            const droppedIdx = new Set<number>();
            for (let i = 0; i < rawMatched.length; i++) {
              const outer = rawMatched[i];
              const outerArea = areaOf(outer.atom.docRect);
              const outerNorm = normExtractCmp(textOfNode(outer));
              const outerHref = (outer.atom.href || '').trim();
              for (let j = 0; j < rawMatched.length; j++) {
                if (i === j || droppedIdx.has(rawMatched[j].idx)) continue;
                const inner = rawMatched[j];
                if (inner.atom.zPlane !== outer.atom.zPlane) continue;
                const innerArea = areaOf(inner.atom.docRect);
                if (innerArea > outerArea * 1.05) continue;
                const innerNorm = normExtractCmp(textOfNode(inner));
                const innerHref = (inner.atom.href || '').trim();
                const enclosed = rectEnclosesTol(outer.atom.docRect, inner.atom.docRect, 8);
                const sameCardHref =
                  Boolean(outerHref && innerHref && outerHref === innerHref) &&
                  (outerNorm.length > innerNorm.length || (outerNorm.length === innerNorm.length && outer.idx < inner.idx));
                if (
                  (enclosed &&
                    outerNorm.length >= innerNorm.length &&
                    (outerNorm.includes(innerNorm) || Boolean(outerHref && innerHref && outerHref === innerHref)) &&
                    (outerArea > innerArea * 1.02 || outerNorm.length > innerNorm.length || outer.idx < inner.idx)) ||
                  sameCardHref
                ) {
                  droppedIdx.add(inner.idx);
                }
              }
            }

            const skipTextDedupForSource = Boolean(
              (src.role40 && NO_TEXT_DEDUP_ROLES.has(src.role40)) ||
                (src.roleGroup && NO_TEXT_DEDUP_ROLES.has(src.roleGroup)),
            );
            const keptNodes: CycladeNode[] = [];
            const keptPayloads: Array<{ nd: CycladeNode; txt: string; href: string }> = [];
            const seenHref = new Set<string>();
            const seenNorm = new Set<string>();
            for (const nd of rawMatched) {
              if (droppedIdx.has(nd.idx)) continue;
              const txt = textOfNode(nd);
              const href = (nd.atom.href || '').trim();
              if (extractAttr === 'href') {
                const hk = href.toLowerCase();
                if (!hk || seenHref.has(hk)) continue;
                seenHref.add(hk);
              } else if (skipTextDedupForSource || NO_TEXT_DEDUP_ROLES.has(nd.role40)) {
                // Never deduplicate identical values on PRICE_VALUE / METRIC_VALUE / RATING_BADGE / TABLE_CELL / PROSE_BLOCK!
                if (!txt) continue;
              } else if (href) {
                const hk = href.toLowerCase();
                if (seenHref.has(hk)) continue;
                seenHref.add(hk);
              } else {
                const tk = normExtractCmp(txt);
                if (!tk || seenNorm.has(tk)) continue;
                seenNorm.add(tk);
              }
              keptNodes.push(nd);
              keptPayloads.push({ nd, txt, href });
              if (maxItems && keptNodes.length >= maxItems) break;
            }

            if (spec.sources.length === 1) listNodes.set(fieldName, { role: targetRoleName, nodes: keptNodes, texts: keptPayloads.map((p) => p.txt) });
            const cardSiblings = extractAttr === 'card' ? assignCardSiblings(keptNodes, world) : null;
            const dedupedItems: unknown[] = keptPayloads.map(({ nd, txt, href }) =>
              formatExtractedNode(
                nd,
                txt,
                href,
                cardSiblings
                  ? {
                      price: cardSiblings.pricesByCardIdx.get(nd.idx),
                      rating: cardSiblings.ratingsByCardIdx.get(nd.idx),
                    }
                  : undefined,
              ),
            );

            if (dedupedItems.length > 0) {
              val = dedupedItems;
              if (
                extractAttr === 'text' &&
                (src.role40 === 'CARD_LINK' ||
                  src.roleGroup === 'CARD_LINK' ||
                  src.role40 === 'HEADING_MAIN' ||
                  src.role40 === 'HEADING_SECTION')
              ) {
                const metricLikeCount = dedupedItems.filter(
                  (it) => typeof it === 'string' && BARE_METRIC_TOKEN_RE.test(it.trim()),
                ).length;
                if (dedupedItems.length >= 2 && metricLikeCount / dedupedItems.length >= 0.5) {
                  extractWarnings.push(
                    `extract field "${fieldName}" yielded ${metricLikeCount}/${dedupedItems.length} bare numeric/metric tokens — verify role40/region/hrefContains filters.`,
                  );
                }
              }
              if (!allowedRegions && !excludedRegions && keptNodes.length >= 4) {
                const chromeCount = keptNodes.filter((nd) => nd.region8 === 'TOP_BAR' || nd.region8 === 'BOTTOM_BAR').length;
                if (chromeCount / keptNodes.length >= 0.4) {
                  extractWarnings.push(
                    `extract field "${fieldName}" includes ${chromeCount}/${keptNodes.length} TOP_BAR/BOTTOM_BAR chrome items — consider region:"MAIN_CONTENT" or excludeRegions:["TOP_BAR","BOTTOM_BAR"].`,
                  );
                }
              }
            }
          }
        } else {
          const r = resolveSemanticAnchor(
            {
              label: src.label || fieldName,
              ...(src.role40 ? { role40: src.role40 } : {}),
              ...(src.roleGroup ? { roleGroup: src.roleGroup } : {}),
            },
            world,
            { minScore: 0.55, minMargin: 0.05 },
          );
          if (r.resolved && r.nodeIdx >= 0) {
            const nd = world.nodes[r.nodeIdx];
            if (!nd.atom.scrollClippedOut) {
              const txt = extractNodePrimaryText(nd, world, src, false);
              const href = (nd.atom.href || '').trim();
              if (
                (txt || extractAttr === 'href') &&
                !(src.role40 === 'CARD_LINK' && isFakeBarePriceCardLink(nd, txt, href)) &&
                matchesSemanticFilters(nd, txt, href)
              ) {
                val = formatExtractedNode(nd, txt, href);
              }
            }
          }
          if (val === undefined) {
            const hasExplicitFilters = Boolean(
              allowedRegions ||
                excludedRegions ||
                minLen > 0 ||
                wantTextContains ||
                wantExcludeTexts.length > 0 ||
                textRe ||
                wantHrefContains ||
                hrefRe,
            );
            const wantLbl = (src.label || '').trim().toLowerCase();
            if (hasExplicitFilters || src.role40 || src.roleGroup) {
              const filteredHits = world.nodes.filter((nd) => {
                if (nd.atom.occluded || nd.atom.opticallyInvisible || nd.atom.scrollClippedOut) return false;
                if (src.role40 && nd.role40 !== src.role40) return false;
                if (src.roleGroup && !matchesExtractRoleGroup(nd.role40, src.roleGroup)) return false;
                const txt = extractNodePrimaryText(nd, world, src, false);
                const href = (nd.atom.href || '').trim();
                if (!txt && extractAttr !== 'href') return false;
                if (src.role40 === 'CARD_LINK' && isFakeBarePriceCardLink(nd, txt, href)) return false;
                if (
                  wantLbl &&
                  !txt.toLowerCase().includes(wantLbl) &&
                  !nd.atom.texte.toLowerCase().includes(wantLbl) &&
                  !world.labelOf(nd.idx).toLowerCase().includes(wantLbl)
                ) {
                  return false;
                }
                return matchesSemanticFilters(nd, txt, href);
              });
              if (filteredHits.length > 0) {
                const hit = filteredHits[0];
                const txt = extractNodePrimaryText(hit, world, src, false);
                const href = (hit.atom.href || '').trim();
                val = formatExtractedNode(hit, txt, href);
              } else if (src.role40 === 'CARD_LINK') {
                const bestCand = recoverSingleResultTitleNode(
                  world,
                  src,
                  extractAttr,
                  false,
                  allowedRegions,
                  excludedRegions,
                  wantLbl,
                  matchesNonRegionFilters,
                );
                if (bestCand) {
                  const txt = extractNodePrimaryText(bestCand, world, src, false);
                  const href = (bestCand.atom.href || '').trim();
                  val = formatExtractedNode(bestCand, txt, href);
                }
              }
            }
          }
        }
      }
      if (isNonEmptyExtractVal(val)) {
        fieldCap = srcCap;
        fieldArrayMode = srcArrayMode || Array.isArray(val);
        break;
      }
    }

    const matchedRaw = val !== undefined;
    const parsedVal = parseExtractedValue(val, spec.parseAs);
    out[fieldName] = parsedVal;
    const isEmpty =
      !matchedRaw ||
      parsedVal === undefined ||
      parsedVal === null ||
      parsedVal === '' ||
      (Array.isArray(parsedVal) && parsedVal.length === 0);
    if (isEmpty) emptyFields.push(fieldName);
    const hasEmptyStructuredText =
      Array.isArray(parsedVal) &&
      parsedVal.some(
        (it) =>
          typeof it === 'object' &&
          it !== null &&
          Object.prototype.hasOwnProperty.call(it, 'text') &&
          !String((it as Record<string, unknown>).text || '').trim(),
      );
    const isMetaOnly = spec.sources.length > 0 && spec.sources.every((s) => s.kind === 'page_meta');
    fieldMeta.push({
      fieldName,
      isEmpty,
      isArrayMode: fieldArrayMode,
      isMetaOnly,
      required: spec.required,
      merge: spec.merge,
      sources: spec.sources,
      hasEmptyStructuredText,
    });
    const itemCount = Array.isArray(parsedVal) ? parsedVal.length : isEmpty ? 0 : 1;
    if (Array.isArray(parsedVal)) {
      arrayFieldMeta.push({ fieldName, length: parsedVal.length, cap: fieldCap, isArrayMode: fieldArrayMode });
    }
    if (spec.minItems !== undefined && itemCount < spec.minItems) {
      extractWarnings.push(`extract field "${fieldName}" returned ${itemCount} item(s), below minItems=${spec.minItems}.`);
      if (spec.required) failedRequiredFields.push(`${fieldName} (${itemCount} < minItems=${spec.minItems})`);
    } else if (isEmpty && spec.required) {
      failedRequiredFields.push(`${fieldName} (empty)`);
    }
  }

  // Fail-closed incomplete extraction detection (honors explicit `required: false` and naturally optional
  // alert/badge/rating roles as opt-out unless `required: true`):
  // catches partial multi-field drift (e.g. 4 prices, 0 names), empty scalar product outputs,
  // structured card/entity records with empty text, and empty CARD_LINK/PRICE_VALUE arrays when sibling items are visible.
  const OPTIONAL_BY_NATURE_ROLES = new Set([
    'ALERT_ERROR',
    'TOAST_NOTIFICATION',
    'RATING_BADGE',
    'STATUS_BADGE',
    'EMPTY_STATE',
    'BADGE',
  ]);
  const isOptionalByNature = (sources: WebMcpExtractSource[]): boolean =>
    sources.length > 0 &&
    sources.every(
      (s) =>
        s.kind === 'semantic' &&
        Boolean(
          (s.role40 && OPTIONAL_BY_NATURE_ROLES.has(s.role40)) ||
            (s.roleGroup && OPTIONAL_BY_NATURE_ROLES.has(s.roleGroup)),
        ),
    );
  const hasNonEmptyDataField = fieldMeta.some((f) => !f.isMetaOnly && !f.isEmpty);
  let mainVisiblePriceCount = -1;
  let mainVisibleCardCount = -1;
  const countMainVisibleRole = (role: 'PRICE_VALUE' | 'CARD_LINK'): number => {
    let cnt = 0;
    for (const nd of world.nodes) {
      const a = nd.atom;
      if (!a || a.occluded || a.opticallyInvisible || a.scrollClippedOut) continue;
      if (nd.region8 === 'TOP_BAR' || nd.region8 === 'BOTTOM_BAR') continue;
      if (nd.role40 === role && a.texte.trim().length > 0) cnt++;
    }
    return cnt;
  };
  for (const fm of fieldMeta) {
    if (fm.required === false || fm.isMetaOnly) continue;
    if (fm.required !== true && isOptionalByNature(fm.sources)) continue;
    if (fm.hasEmptyStructuredText) {
      incompleteFields.push(`${fm.fieldName} (empty text in extracted item)`);
      continue;
    }
    if (!fm.isEmpty) continue;
    if (fm.merge === 'append') continue;
    if (hasNonEmptyDataField) {
      incompleteFields.push(`${fm.fieldName} (empty while sibling field extracted data)`);
      continue;
    }
    if (!fm.isArrayMode) {
      incompleteFields.push(`${fm.fieldName} (empty scalar)`);
      continue;
    }
    const wantsCardOrHeading = fm.sources.some(
      (s) =>
        s.kind === 'semantic' &&
        (s.role40 === 'CARD_LINK' || s.roleGroup === 'CARD_LINK' || s.role40 === 'HEADING_SECTION'),
    );
    const wantsPrice = fm.sources.some(
      (s) => s.kind === 'semantic' && (s.role40 === 'PRICE_VALUE' || s.roleGroup === 'PRICE_VALUE'),
    );
    if (wantsCardOrHeading) {
      if (mainVisiblePriceCount < 0) mainVisiblePriceCount = countMainVisibleRole('PRICE_VALUE');
      if (mainVisiblePriceCount > 0) {
        incompleteFields.push(`${fm.fieldName} (0 matches despite ${mainVisiblePriceCount} visible price(s))`);
      }
    } else if (wantsPrice) {
      if (mainVisibleCardCount < 0) mainVisibleCardCount = countMainVisibleRole('CARD_LINK');
      if (mainVisibleCardCount > 0) {
        incompleteFields.push(`${fm.fieldName} (0 matches despite ${mainVisibleCardCount} visible card(s))`);
      }
    }
  }

  // Parallel array length mismatch warning across sibling non-empty arrays sharing the same cap
  const nonEmptyArrays = arrayFieldMeta.filter((m) => m.length > 0);
  if (nonEmptyArrays.length >= 2) {
    const byCap = new Map<number, typeof nonEmptyArrays>();
    for (const m of nonEmptyArrays) {
      const grp = byCap.get(m.cap) ?? [];
      grp.push(m);
      byCap.set(m.cap, grp);
    }
    for (const grp of byCap.values()) {
      if (grp.length < 2) continue;
      const distinctLens = new Set(grp.map((m) => m.length));
      if (distinctLens.size > 1) {
        const desc = grp.map((m) => `${m.fieldName}=${m.length}`).join(', ');
        extractWarnings.push(
          `Parallel array length mismatch (${desc}) — some cards may be missing values or filtered separately; consider extract: "card" for card-grouped output.`,
        );
      }
    }
  }

  // Two lists of one length can still be out of step: a title is missing here, a price there.
  for (const [titles, a] of listNodes) {
    if (!/^(?:CARD_LINK|HEADING_SECTION)$/.test(a.role)) continue;
    for (const [values, b] of listNodes) {
      if (!/^(?:PRICE_VALUE|RATING_BADGE|STATUS_BADGE|METRIC_VALUE)$/.test(b.role)) continue;
      const at = misalignedItem(a.nodes, b.nodes);
      if (at < 0) continue;
      extractWarnings.push(
        `Fields "${titles}" and "${values}" do not line up item by item: "${values}" number ${at + 1} is not next to "${a.texts[at].slice(0, 60)}" on the page. Do not pair them by position; use extract: "card" for card-grouped output.`,
      );
    }
  }

  // Scroll-reveal lowOpacityBelowFold warning
  const lowOpBelow = world.security?.lowOpacityBelowFold ?? world.retina?.champ?.security?.lowOpacityBelowFold ?? 0;
  if (lowOpBelow > 0 && (emptyFields.length > 0 || arrayFieldMeta.length > 0)) {
    extractWarnings.push(
      `Page has ${lowOpBelow} lowOpacityBelowFold element(s) hidden by scroll-reveal animation — scroll before extract to capture below-the-fold content.`,
    );
  }

  // Unscrolled multi-screen array extraction warning (e.g. 4 visible products out of 8 when screensBelow >= 0.5)
  const { scrollY, screensBelow } = computeScreensBelow(world);
  if (scrollY <= 40 && screensBelow >= 0.5) {
    const uncappedArrays = arrayFieldMeta.filter((m) => m.isArrayMode && m.length > 0 && m.length < m.cap);
    if (uncappedArrays.length > 0) {
      const names = uncappedArrays.map((m) => `${m.fieldName}(${m.length})`).join(', ');
      extractWarnings.push(
        `Extracted array field(s) [${names}] on an unscrolled multi-screen page (${screensBelow.toFixed(1)} screens below) — additional items below the fold were not captured; scroll or paginate to extract the full list.`,
      );
    }
  }

  return { outputs: out, emptyFields, extractWarnings, failedRequiredFields, incompleteFields };
}

export function verifyStepExpectation(
  expect: WebMcpExpectation | undefined,
  world: CycladeWorld,
): { ok: boolean; status?: 'needs_login' | 'error'; reason?: string } {
  if (!expect) return { ok: true };
  if (expect.notScene && world.scene12 === expect.notScene) {
    return {
      ok: false,
      status: expect.notScene === 'LOGIN_WALL' ? 'needs_login' : 'error',
      reason: `Expectation failed: page landed on forbidden scene "${expect.notScene}"`,
    };
  }
  if (expect.urlMatches) {
    const re = compileOptionalSafeRegex(expect.urlMatches);
    const urlForMatch = String(world.url || '').slice(0, 4096);
    const matched = re ? re.test(urlForMatch) : urlForMatch.includes(expect.urlMatches);
    if (!matched) {
      return {
        ok: false,
        status: 'error',
        reason: `Expectation failed: URL "${redactSensitiveUrl(String(world.url || ''))}" did not match "${expect.urlMatches}"`,
      };
    }
  }
  if (Array.isArray(expect.textContainsAny) && expect.textContainsAny.length > 0) {
    const visibleHay = world.nodes
      .filter((nd) => !nd.atom.occluded && !nd.atom.opticallyInvisible && !nd.atom.scrollClippedOut && nd.atom.texte)
      .map((nd) => nd.atom.texte)
      .join('\n')
      .toLowerCase();
    const hit = expect.textContainsAny.some((needle) => needle && visibleHay.includes(needle.toLowerCase()));
    if (!hit) {
      return {
        ok: false,
        status: 'error',
        reason: `Expectation failed: none of [${expect.textContainsAny.join(', ')}] appeared on page`,
      };
    }
  }
  if (expect.controlChange) {
    const { kind, label } = expect.controlChange;
    const expectedLabel = normalizeLabel(label);
    const matches = world.nodes.filter(
      (nd) =>
        nd.interactive &&
        nd.atom.inViewport &&
        !nd.atom.occluded &&
        !nd.atom.opticallyInvisible &&
        !nd.atom.tag.startsWith('::') &&
        normalizeLabel(world.labelOf(nd.idx)) === expectedLabel,
    );
    if (
      matches.length !== 1 ||
      world.controlChangeSource === 'observation' ||
      !world.controlChanges?.some((c) => c.kind === kind && c.nodeIdx === matches[0].idx)
    ) {
      const detail = matches.length > 1 ? 'ambiguous label' : matches.length === 0 ? 'control absent' : 'change not observed';
      return { ok: false, status: 'error', reason: `Expectation failed: ${kind} (${detail})` };
    }
  }
  if (expect.noValidationErrors) {
    const invalidNode = world.nodes.find(
      (nd) =>
        !nd.atom.occluded &&
        !nd.atom.opticallyInvisible &&
        (nd.atom.invalid || (!isInformationalRegion(nd) && (nd.guard?.isInvalid || nd.role40 === 'ALERT_ERROR'))),
    );
    if (invalidNode) {
      return {
        ok: false,
        status: 'error',
        reason: `Expectation failed: validation error present at @${invalidNode.idx}${invalidNode.validationIssue ? ` (${invalidNode.validationIssue})` : ''}`,
      };
    }
  }
  return { ok: true };
}
