/**
 * CYCLADE WEBMCP — Declarative extraction (`amont` / `semantic` / `page_meta`) and post-step expectations.
 */

import { isInformationalRegion } from '../brain/control-changes';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { normalizeLabel } from '../labels';
import { FORBIDDEN_PROTO_KEYS } from '../security/redact';
import { matchesRegionName } from '../shared/regions';
import { matchesExtractRoleGroup } from './anchor-learn';
import { resolveSemanticAnchor } from './anchor-score';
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

function parseExtractedValue(raw: unknown, parseAs?: 'string' | 'number' | 'boolean' | 'array' | 'object'): unknown {
  if (parseAs === 'number') {
    if (typeof raw === 'number') return raw;
    const m = /-?\d+(?:[.,]\d+)?/.exec(String(raw ?? '').replace(/[\s\u00a0]/g, ''));
    return m ? Number(m[0].replace(',', '.')) : null;
  }
  if (parseAs === 'boolean') return Boolean(raw);
  if (parseAs === 'array') return Array.isArray(raw) ? raw : raw != null && raw !== '' ? [raw] : [];
  if (parseAs === 'object') return typeof raw === 'object' && raw !== null ? raw : { value: raw };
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
const BARE_METRIC_TOKEN_RE = /^(?:[★☆]\s*)?\d+(?:[.,\s]\d+)?\s*[kKmMbB%]?$/;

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
      if (dstNode && !dstNode.atom.occluded && !dstNode.atom.opticallyInvisible) {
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
} {
  const out: Record<string, unknown> = {};
  const emptyFields: string[] = [];
  const extractWarnings: string[] = [];
  const failedRequiredFields: string[] = [];

  for (const [fieldName, spec] of Object.entries(step.fields)) {
    if (FORBIDDEN_PROTO_KEYS.has(fieldName)) continue;
    let val: unknown = undefined;
    for (const src of spec.sources) {
      if (src.kind === 'page_meta') {
        if (src.metaKey === 'url') val = world.url;
        else if (src.metaKey === 'title') val = world.title;
        else if (src.metaKey === 'scene') val = world.scene12;
      } else if (src.kind === 'amont') {
        const recent = page.networkJson(12);
        if (src.amontField) {
          for (let i = recent.length - 1; i >= 0; i--) {
            const hit = getByDotPath(recent[i].data, src.amontField);
            if (hit !== undefined && hit !== '') {
              val = hit;
              break;
            }
          }
        } else if (recent.length > 0) {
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
        const minLen = src.minTextLength ?? 0;
        const extractAttr = src.extract ?? 'text';
        const MAX_REGEX_INPUT_CHARS = 4096;

        const matchesSemanticFilters = (nd: CycladeNode, t: string, href: string): boolean => {
          if (allowedRegions && !allowedRegions.some((rg) => matchesRegionName(nd, rg))) return false;
          if (excludedRegions && excludedRegions.some((rg) => matchesRegionName(nd, rg))) return false;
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

        const formatExtractedNode = (nd: CycladeNode, txt: string, href: string): unknown => {
          if (extractAttr === 'href') return href;
          if (extractAttr === 'value') return (nd.liveValue || nd.atom.valeur || txt).trim();
          if (extractAttr === 'entity') {
            return { text: txt, ...(href ? { href } : {}), role40: nd.role40, region8: nd.region8 };
          }
          return txt;
        };

        if (spec.parseAs === 'array' || src.all) {
          const wantLbl = (src.label || '').trim().toLowerCase();
          let rawMatched = world.nodes.filter((nd) => {
            if (nd.atom.occluded || nd.atom.opticallyInvisible) return false;
            const t = extractNodePrimaryText(nd, world, src, true);
            if (!t && extractAttr !== 'href') return false;
            if (src.role40 && nd.role40 !== src.role40) return false;
            if (src.roleGroup && !matchesExtractRoleGroup(nd.role40, src.roleGroup)) return false;
            if (wantLbl && !t.toLowerCase().includes(wantLbl) && !world.labelOf(nd.idx).toLowerCase().includes(wantLbl)) {
              return false;
            }
            const href = (nd.atom.href || '').trim();
            return matchesSemanticFilters(nd, t, href);
          });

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

            const dedupedItems: unknown[] = [];
            const keptNodes: CycladeNode[] = [];
            const seenNorm = new Set<string>();
            for (const nd of rawMatched) {
              if (droppedIdx.has(nd.idx)) continue;
              const txt = textOfNode(nd);
              const href = (nd.atom.href || '').trim();
              const dedupKey = extractAttr === 'href' ? href.toLowerCase() : normExtractCmp(txt);
              if (!dedupKey || seenNorm.has(dedupKey)) continue;
              seenNorm.add(dedupKey);
              keptNodes.push(nd);
              dedupedItems.push(formatExtractedNode(nd, txt, href));
              if (maxItems && dedupedItems.length >= maxItems) break;
            }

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
            const txt = extractNodePrimaryText(nd, world, src, false);
            const href = (nd.atom.href || '').trim();
            if ((txt || extractAttr === 'href') && matchesSemanticFilters(nd, txt, href)) {
              val = formatExtractedNode(nd, txt, href);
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
                if (nd.atom.occluded || nd.atom.opticallyInvisible) return false;
                if (src.role40 && nd.role40 !== src.role40) return false;
                if (src.roleGroup && !matchesExtractRoleGroup(nd.role40, src.roleGroup)) return false;
                const txt = extractNodePrimaryText(nd, world, src, false);
                const href = (nd.atom.href || '').trim();
                if (!txt && extractAttr !== 'href') return false;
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
              }
            }
          }
        }
      }
      if (val !== undefined && val !== '') break;
    }

    const parsedVal = parseExtractedValue(val, spec.parseAs);
    out[fieldName] = parsedVal;
    const isEmpty =
      parsedVal === undefined || parsedVal === null || parsedVal === '' || (Array.isArray(parsedVal) && parsedVal.length === 0);
    if (isEmpty) emptyFields.push(fieldName);
    const itemCount = Array.isArray(parsedVal) ? parsedVal.length : isEmpty ? 0 : 1;
    if (spec.minItems !== undefined && itemCount < spec.minItems) {
      extractWarnings.push(`extract field "${fieldName}" returned ${itemCount} item(s), below minItems=${spec.minItems}.`);
      if (spec.required) failedRequiredFields.push(`${fieldName} (${itemCount} < minItems=${spec.minItems})`);
    } else if (isEmpty && spec.required) {
      failedRequiredFields.push(`${fieldName} (empty)`);
    }
  }
  return { outputs: out, emptyFields, extractWarnings, failedRequiredFields };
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
        reason: `Expectation failed: URL "${world.url}" did not match "${expect.urlMatches}"`,
      };
    }
  }
  if (Array.isArray(expect.textContainsAny) && expect.textContainsAny.length > 0) {
    const visibleHay = world.nodes
      .filter((nd) => !nd.atom.occluded && !nd.atom.opticallyInvisible && nd.atom.texte)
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
