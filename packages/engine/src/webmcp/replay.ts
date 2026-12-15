/**
 * CYCLADE WEBMCP — Moteur d'Exécution Vitesse 1 & Vitesse 2 (0 token LLM) sur `CycladePage`.
 *
 * Exécute un outil déclaratif `.webmcp` directement sur le cœur pur `CycladePage` :
 *   - Vitesse 1A : `document.modelContext` W3C natif (~150 ms) ;
 *   - Vitesse 2  : rejeu sémantique `Cyclade-1` (`anchor128` + `Hands` + Commit Gate matériel, 0 LLM) ;
 *   - Vitesse 3  : si une ancre tombe sous le seuil de confiance/marge, retourne un `HealRequest` (zéro clic deviné).
 */

import { enjeuDuGeste } from '@cyclade/shared-types';
import type { CycladePage } from '../browser/browser';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { CommitGateError, evaluateEffectiveCommitGuard, evaluateFormSubmitCommitGuard } from '../hands/hands';
import {
  matchesExtractRoleGroup,
  resolveSemanticAnchor,
  type HealRequest,
} from './anchor-resolver';
import {
  computeWebMcpIntegrity,
  isUrlConfinedToOrigins,
  validateSafeDeclarativeRegex,
  verifyWebMcpPatchOverlay,
  verifyWebMcpSignature,
  type SemanticAnchor,
  type WebMcpExpectation,
  type WebMcpExtractSource,
  type WebMcpExtractStep,
  type WebMcpPatchOverlay,
  type WebMcpRegionFilter,
  type WebMcpSiteDocument,
  type WebMcpStep,
} from './schema';
import { assertSafeNavigationUrl, type NavigationGuardOptions } from '../browser/security';

export interface WebMcpReplayContext {
  page: CycladePage;
  confirmCommit?: boolean;
  /** When `false` (e.g. a flow declaring `permissions.allowCommit: false`), unconditionally blocks all Commit Gates without invoking `onCommitGate` or honoring `confirmCommit`. */
  allowCommit?: boolean;
  allowLocalhost?: boolean;
  /** Opt-in to allow corporate/private intranet targets (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  allowPrivateNetwork?: boolean;
  /** Fine-grained corporate intranet allowlist (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  allowedPrivateOrigins?: readonly string[];
  /** Self-signed corporate TLS opt-in (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  ignoreHTTPSErrors?: boolean;
  /** Verify SHA-256 `doc.integrity` fail-closed (default `true`; pass `false` explicitly for unsigned in-memory fixtures). */
  verifyIntegrity?: boolean;
  /** Optional trusted Ed25519 publisher public keys (PEM); when non-empty, require a valid signature. */
  trustedPublicKeys?: string[];
  /** Optional anchor confidence threshold override (safely clamped to `[0.55, 0.98]`, default `0.78`). */
  minScore?: number;
  /** Optional anchor disambiguation margin override (safely clamped to `[0.04, 0.40]`, default `0.15`). */
  minMargin?: number;
  onCommitGate?: (req: {
    action: string;
    target: string;
    url: string;
    reason: string;
  }) => Promise<boolean> | boolean;
  resolveSecret?: (alias: string) => Promise<string | null> | string | null;
  patchOverlay?: WebMcpPatchOverlay | null;
}

export interface WebMcpStepTrace {
  stepId: string;
  kind: string;
  ok: boolean;
  speed?: 1 | 2;
  score?: number;
  margin?: number;
  skipped?: boolean;
  note: string;
  elapsedMs: number;
}

export interface WebMcpExecutionResult {
  ok: boolean;
  status: 'ok' | 'needs_heal' | 'needs_login' | 'commit_gate_blocked' | 'error';
  speed: 1 | 2;
  siteId: string;
  toolName: string;
  outputs: Record<string, unknown>;
  steps: WebMcpStepTrace[];
  elapsedMs: number;
  llmTokens: 0;
  url: string;
  healRequest?: HealRequest & { stepId: string; fieldIndex?: number; patchKey?: string };
  commitGate?: { stepId: string; label: string; reason: string; message: string };
  antiBot?: { blocked: boolean; kind?: string; reason: string };
  untrustedContent?: boolean;
  warnings?: string[];
  error?: string;
}

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function safeOwnProp<T>(obj: Record<string, T>, key: string): T | undefined {
  if (FORBIDDEN_PATH_KEYS.has(key)) return undefined;
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

function interpolateTemplate(
  raw: unknown,
  args: Record<string, unknown>,
  secrets: Record<string, string>,
): unknown {
  if (typeof raw !== 'string') return raw;
  const fullRe = /^\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}$/;
  const fm = fullRe.exec(raw.trim());
  if (fm) {
    if (fm[1] === 'secret') return safeOwnProp(secrets, fm[2]) ?? '';
    return safeOwnProp(args, fm[2]) ?? '';
  }
  return raw.replace(/\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, kind, key) => {
    const v = kind === 'secret' ? safeOwnProp(secrets, key) : safeOwnProp(args, key);
    return v === undefined || v === null ? '' : String(v);
  });
}

function interpolateUrlTemplate(
  rawUrl: string,
  args: Record<string, unknown>,
  secrets: Record<string, string>,
): string {
  const fullRe = /^\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}$/;
  if (fullRe.test(rawUrl.trim())) {
    return String(interpolateTemplate(rawUrl, args, secrets));
  }
  return rawUrl.replace(/\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, kind, key) => {
    const v = kind === 'secret' ? safeOwnProp(secrets, key) : safeOwnProp(args, key);
    if (v === undefined || v === null) return '';
    return encodeURIComponent(String(v));
  });
}

async function resolveSecrets(
  roots: unknown[],
  resolver?: (alias: string) => Promise<string | null> | string | null,
): Promise<Record<string, string>> {
  const aliases = new Set<string>();
  const scan = (v: unknown) => {
    if (typeof v === 'string') {
      const re = /\{\{\s*secret[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(v)) !== null) aliases.add(m[1]);
    } else if (Array.isArray(v)) {
      for (const x of v) scan(x);
    } else if (v && typeof v === 'object') {
      for (const x of Object.values(v as Record<string, unknown>)) scan(x);
    }
  };
  for (const r of roots) scan(r);
  const out: Record<string, string> = Object.create(null);
  for (const a of aliases) {
    if (FORBIDDEN_PATH_KEYS.has(a)) continue;
    const v = resolver ? await resolver(a) : null;
    if (v === null || v === undefined) {
      throw new Error(`Required secret "{{secret:${a}}}" not found in local secret resolver.`);
    }
    out[a] = v;
  }
  return out;
}

function getByDotPath(root: unknown, fieldPath: string): unknown {
  if (!fieldPath) return root;
  const segments = fieldPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === null || cur === undefined || FORBIDDEN_PATH_KEYS.has(seg)) return undefined;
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
  // When parseAs is omitted, preserve structured JSON objects/arrays instead of coercing to "[object Object]"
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

/**
 * Extracts visible text from a node without EVER letting a noisy `valueOf` edge hijack
 * primary labels on links, cards, headings, buttons, or explicit role-targeted nodes!
 * Follows `valueOf` strictly on explicit label-key nodes (`FIELD_LABEL`/`TABLE_HEADER`) in label-lookup mode.
 */
function extractNodePrimaryText(
  nd: CycladeNode,
  world: CycladeWorld,
  src: WebMcpExtractSource,
  isArrayMode: boolean,
): string {
  const own = nd.atom.texte.trim();
  const explicitRoleTarget = Boolean(src.role40 || src.roleGroup);
  const allowFollowValueOf =
    !explicitRoleTarget &&
    !isPrimaryEntityNode(nd) &&
    (isArrayMode ? LABEL_KEY_VALUE_ROLES.has(nd.role40) : true);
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

function matchesRegionFilter(nd: CycladeNode, region: WebMcpRegionFilter): boolean {
  if (region === 'MAIN_CONTENT' || region === 'MAIN') {
    return (
      nd.region8 === 'MAIN_STAGE' ||
      (nd.atom.isMainContent === true && nd.region8 !== 'TOP_BAR' && nd.region8 !== 'BOTTOM_BAR')
    );
  }
  return nd.region8 === region;
}

function compileOptionalSafeRegex(pattern: string | undefined): RegExp | null {
  if (!pattern) return null;
  if (!validateSafeDeclarativeRegex(pattern).valid) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

function runExtractStep(
  step: WebMcpExtractStep,
  world: CycladeWorld,
  page: CycladePage,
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
    if (FORBIDDEN_PATH_KEYS.has(fieldName)) continue;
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
          if (allowedRegions && !allowedRegions.some((rg) => matchesRegionFilter(nd, rg))) return false;
          if (excludedRegions && excludedRegions.some((rg) => matchesRegionFilter(nd, rg))) return false;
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
            return {
              text: txt,
              ...(href ? { href } : {}),
              role40: nd.role40,
              region8: nd.region8,
            };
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

          // Default chrome exclusion for content-collection roles when neither `region` nor `excludeRegions` was pinned
          const targetRoleName = src.role40 || src.roleGroup || '';
          if (
            rawMatched.length > 0 &&
            !allowedRegions &&
            !excludedRegions &&
            CONTENT_COLLECTION_ROLES.has(targetRoleName)
          ) {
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
              // Honest runtime fidelity checks (never return noisy chrome or bare metric hijacks silently!)
              if (
                extractAttr === 'text' &&
                (src.role40 === 'CARD_LINK' || src.roleGroup === 'CARD_LINK' || src.role40 === 'HEADING_MAIN' || src.role40 === 'HEADING_SECTION')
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
          // Filtered scalar fallback: honors ALL declarative filters even when siblings share the same label
          // (e.g. "Status: Draft" vs "Status: Published 2026" with `textContains: "Published"`).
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
      parsedVal === undefined ||
      parsedVal === null ||
      parsedVal === '' ||
      (Array.isArray(parsedVal) && parsedVal.length === 0);
    if (isEmpty) {
      emptyFields.push(fieldName);
    }
    const itemCount = Array.isArray(parsedVal) ? parsedVal.length : isEmpty ? 0 : 1;
    if (spec.minItems !== undefined && itemCount < spec.minItems) {
      extractWarnings.push(
        `extract field "${fieldName}" returned ${itemCount} item(s), below minItems=${spec.minItems}.`,
      );
      if (spec.required) failedRequiredFields.push(`${fieldName} (${itemCount} < minItems=${spec.minItems})`);
    } else if (isEmpty && spec.required) {
      failedRequiredFields.push(`${fieldName} (empty)`);
    }
  }
  return { outputs: out, emptyFields, extractWarnings, failedRequiredFields };
}

function normalizePctHexLower(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '%' && i + 2 < s.length && /[0-9a-fA-F]/.test(s[i + 1]) && /[0-9a-fA-F]/.test(s[i + 2])) {
      out += '%' + s[i + 1].toLowerCase() + s[i + 2].toLowerCase();
      i += 2;
    } else {
      out += s[i];
    }
  }
  return out;
}

function replacePctHexInsensitive(text: string, needleLowerPct: string): string {
  const norm = normalizePctHexLower(text);
  let idx = norm.indexOf(needleLowerPct);
  if (idx < 0) return text;
  let res = '';
  let pos = 0;
  while (idx >= 0) {
    res += text.slice(pos, idx) + '•••';
    pos = idx + needleLowerPct.length;
    idx = norm.indexOf(needleLowerPct, pos);
  }
  res += text.slice(pos);
  return res;
}

function redactReplaySecretsInString(text: string, secretValues: readonly string[]): string {
  if (!text || secretValues.length === 0) return text;
  let out = text;
  for (const s of secretValues) {
    if (!s) continue;
    if (s.includes('%')) {
      out = replacePctHexInsensitive(out, normalizePctHexLower(s));
    } else if (out.includes(s)) {
      out = out.split(s).join('•••');
    }
  }
  return out;
}

const FORBIDDEN_REDACT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function redactReplaySecretsInValue(val: unknown, secretValues: readonly string[], depth = 0): unknown {
  if (secretValues.length === 0) return val;
  if (depth >= 12) return '[REDACTED_DEPTH_LIMIT]';
  if (typeof val === 'string') return redactReplaySecretsInString(val, secretValues);
  if (Array.isArray(val)) return val.map((el) => redactReplaySecretsInValue(el, secretValues, depth + 1));
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (FORBIDDEN_REDACT_KEYS.has(k)) continue;
      const safeKey = redactReplaySecretsInString(k, secretValues);
      if (FORBIDDEN_REDACT_KEYS.has(safeKey)) continue;
      out[safeKey] = redactReplaySecretsInValue(v, secretValues, depth + 1);
    }
    return out;
  }
  return val;
}

function rfc3986Encode(raw: string): string {
  return encodeURIComponent(raw).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function expandSecretVariants(secrets: Record<string, string>): string[] {
  const set = new Set<string>();
  const addEncodedVariants = (encoded: string) => {
    if (!encoded) return;
    set.add(encoded);
    const lowerHex = encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
    set.add(lowerHex);
    const plusUpper = encoded.replace(/%20/g, '+');
    if (plusUpper !== encoded) {
      set.add(plusUpper);
      set.add(plusUpper.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()));
    }
  };
  for (const raw of Object.values(secrets)) {
    if (typeof raw !== 'string' || raw.length === 0) continue;
    set.add(raw);
    try {
      addEncodedVariants(encodeURIComponent(raw));
      addEncodedVariants(rfc3986Encode(raw));
    } catch {
      // ignore invalid surrogate sequences
    }
  }
  return [...set].sort((a, b) => b.length - a.length);
}

function findForbiddenSecretInAnchorRelativeTo(steps: readonly WebMcpStep[]): string | null {
  const checkAnchor = (a: SemanticAnchor | undefined, label: string): string | null => {
    const dyn = a?.relativeTo?.containsDynamic;
    if (typeof dyn === 'string' && /\{\{\s*secret[.:][a-zA-Z0-9_.-]+\s*\}\}/.test(dyn)) {
      return `${label}.relativeTo.containsDynamic`;
    }
    return null;
  };
  for (const st of steps) {
    if (st.kind === 'act' || st.kind === 'dismiss_obstacles') {
      const hit = checkAnchor(st.anchor, st.id);
      if (hit) return hit;
    } else if (st.kind === 'fill_form') {
      for (let i = 0; i < st.fields.length; i++) {
        const hit = checkAnchor(st.fields[i]?.anchor, `${st.id}.fields[${i}]`);
        if (hit) return hit;
      }
      const subHit = checkAnchor(st.submitAnchor, `${st.id}.submitAnchor`);
      if (subHit) return subHit;
    }
  }
  return null;
}

function mergeAnchorPatch(
  anchor: SemanticAnchor,
  patch: Partial<SemanticAnchor> | undefined,
  args: Record<string, unknown>,
): { anchor: SemanticAnchor; isTemplatedLabel: boolean } {
  const merged: SemanticAnchor = patch ? { ...anchor, ...patch } : { ...anchor };
  const isTemplatedLabel = Boolean(merged.label && /\{\{\s*input[.:]/.test(merged.label));
  // Never interpolate `{{secret:*}}` into anchor labels, aliases, or relativeTo matchers!
  if (merged.label && merged.label.includes('{{')) {
    merged.label = String(interpolateTemplate(merged.label, args, {}));
  }
  if (Array.isArray(merged.aliases) && merged.aliases.some((a) => a.includes('{{'))) {
    merged.aliases = merged.aliases.map((a) => String(interpolateTemplate(a, args, {})));
  }
  if (merged.relativeTo?.containsDynamic) {
    merged.relativeTo = {
      ...merged.relativeTo,
      containsDynamic: String(interpolateTemplate(merged.relativeTo.containsDynamic, args, {})),
    };
  }
  return { anchor: merged, isTemplatedLabel };
}

const OBSTACLE_REJECT_RE =
  /\b(?:continuer\s+sans\s+accepter|continue\s+without\s+accepting|tout\s+refuser|refuser\s+tout|refuser\s+(?:les\s+)?cookies?|refuser|reject\s+all|reject|decline\s+all|decline|deny\s+all|deny|only\s+essential|necessary\s+(?:cookies?\s+)?only|essential\s+only|alle\s+ablehnen|ablehnen|rechazar|rifiuta)\b/i;
const OBSTACLE_CLOSE_RE =
  /^(?:fermer|close|dismiss|×|✕|x|non\s+merci|no\s+thanks?|not\s+now|plus\s+tard|skip|passer|ignorer)$/i;
const OBSTACLE_ACCEPT_RE =
  /\b(?:tout\s+accepter|accepter\s+et\s+fermer|accept\s+all|accept\s+cookies?|allow\s+all|j['’]accepte|i\s+accept|i\s+agree)\b/i;
const CONSENT_CONTEXT_RE = /\b(?:cookie|cookies|consent|consentement|rgpd|gdpr|traceurs?|vie\s+priv[eé]e|privacy)\b/i;

/**
 * Privacy-respecting, Commit-Gate-safe obstacle/CMP dismiss target finder.
 * Works on both `zPlane >= 1` modals AND non-scrim fixed consent banners; returns `null` cleanly when no obstacle exists.
 */
function findObstacleDismissNode(
  world: CycladeWorld,
  prefer: 'reject' | 'close',
  hintAnchor?: SemanticAnchor,
): CycladeNode | null {
  const hasConsentCopy = world.nodes.some(
    (nd) =>
      !nd.atom.occluded &&
      (nd.atom.zPlane >= 1 || nd.atom.fixedOrSticky || nd.region8 === 'OVERLAY' || nd.region8 === 'POPOVER' || nd.region8 === 'BOTTOM_BAR') &&
      CONSENT_CONTEXT_RE.test(nd.atom.texte || ''),
  );
  const hasObstacleSurface = Boolean(
    world.blockingOverlay ||
      hasConsentCopy ||
      world.nodes.some((nd) => !nd.atom.occluded && nd.role40 === 'OBSTACLE_EXIT'),
  );
  if (!hasObstacleSurface) return null;

  if (hintAnchor) {
    const r = resolveSemanticAnchor(hintAnchor, world, { minScore: 0.72, minMargin: 0.08 });
    if (r.resolved && r.nodeIdx >= 0) {
      const nd = world.nodes[r.nodeIdx];
      if (nd && !nd.atom.occluded && !evaluateEffectiveCommitGuard(world, nd).requiresConfirmation) {
        return nd;
      }
    }
  }

  let bestNode: CycladeNode | null = null;
  let bestScore = -1;
  for (const nd of world.nodes) {
    const a = nd.atom;
    if (a.occluded || a.opticallyInvisible || !nd.interactive) continue;
    const onOverlayOrBanner =
      a.zPlane >= 1 ||
      nd.region8 === 'OVERLAY' ||
      nd.region8 === 'POPOVER' ||
      (hasConsentCopy && (a.fixedOrSticky || nd.region8 === 'BOTTOM_BAR'));
    if (!onOverlayOrBanner) continue;
    if (evaluateEffectiveCommitGuard(world, nd).requiresConfirmation) continue;

    const lbl = (world.labelOf(nd.idx) || a.texte || '').trim();
    const isReject = OBSTACLE_REJECT_RE.test(lbl);
    const isClose = OBSTACLE_CLOSE_RE.test(lbl);
    const isAccept = OBSTACLE_ACCEPT_RE.test(lbl);
    const isNeuralExit = nd.role40 === 'OBSTACLE_EXIT' || nd.causal8 === 'DISMISS_OVERLAY';

    if (prefer === 'reject' && isAccept && !isReject) continue;
    if (!isReject && !isClose && !isNeuralExit) continue;

    let sc = 0;
    if (prefer === 'reject') {
      if (isReject) sc += 10;
      else if (isClose) sc += 5;
      else if (nd.role40 === 'OBSTACLE_EXIT') sc += 3;
      else if (nd.causal8 === 'DISMISS_OVERLAY' && hasConsentCopy) sc += 2;
    } else {
      if (isClose) sc += 10;
      else if (isReject) sc += 7;
      else if (nd.role40 === 'OBSTACLE_EXIT') sc += 4;
      else if (nd.causal8 === 'DISMISS_OVERLAY') sc += 2;
    }
    if (a.zPlane >= 1) sc += 1;
    if (sc > bestScore) {
      bestScore = sc;
      bestNode = nd;
    }
  }
  return bestScore > 0 ? bestNode : null;
}

const EMPTY_EDGE_MAP = new Map<number, number[]>();

function safeEvaluateFormSubmitCommitGuard(world: CycladeWorld, node: CycladeNode | null) {
  const e = world.edges as Partial<CycladeWorld['edges']> | undefined;
  if (e && typeof e.enables?.get === 'function' && typeof e.controls?.get === 'function') {
    return evaluateFormSubmitCommitGuard(world, node);
  }
  const safeWorld = {
    ...world,
    edges: {
      labeledBy: e?.labeledBy ?? EMPTY_EDGE_MAP,
      errorsOf: e?.errorsOf ?? EMPTY_EDGE_MAP,
      headedBy: e?.headedBy ?? EMPTY_EDGE_MAP,
      valueOf: e?.valueOf ?? EMPTY_EDGE_MAP,
      sameEntity: e?.sameEntity ?? EMPTY_EDGE_MAP,
      mediaOf: e?.mediaOf ?? EMPTY_EDGE_MAP,
      textOfSection: e?.textOfSection ?? EMPTY_EDGE_MAP,
      enables: e?.enables ?? EMPTY_EDGE_MAP,
      unlockedBy: e?.unlockedBy ?? EMPTY_EDGE_MAP,
      reveals: e?.reveals ?? EMPTY_EDGE_MAP,
      controls: e?.controls ?? EMPTY_EDGE_MAP,
    },
  } as CycladeWorld;
  return evaluateFormSubmitCommitGuard(safeWorld, node);
}

function getWorldAntiBot(world: CycladeWorld): { blocked: boolean; kind?: string; reason: string } | null {
  const sig = (world as CycladeWorld & { pageSignals?: { antiBot?: { blocked: boolean; kind?: string; reason?: string } } })
    .pageSignals?.antiBot;
  if (sig?.blocked) {
    return { blocked: true, ...(sig.kind ? { kind: sig.kind } : {}), reason: sig.reason || 'WAF / anti-bot challenge' };
  }
  return null;
}

function verifyStepExpectation(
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
  if (expect.noValidationErrors) {
    const invalidNode = world.nodes.find(
      (nd) => !nd.atom.occluded && !nd.atom.opticallyInvisible && (nd.guard?.isInvalid || nd.role40 === 'ALERT_ERROR'),
    );
    if (invalidNode) {
      return {
        ok: false,
        status: 'error',
        reason: `Expectation failed: validation error present ("${(invalidNode.atom.texte || world.labelOf(invalidNode.idx)).slice(0, 80)}")`,
      };
    }
  }
  return { ok: true };
}

export async function executeWebMcpTool(
  doc: WebMcpSiteDocument,
  toolName: string,
  rawArgs: Record<string, unknown>,
  ctx: WebMcpReplayContext,
): Promise<WebMcpExecutionResult> {
  const t0 = Date.now();
  const tool = doc.tools.find((t) => t.name === toolName);
  if (!tool) {
    return {
      ok: false,
      status: 'error',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs: {},
      steps: [],
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: '',
      error: `Tool "${toolName}" not found in ${doc.id}.webmcp`,
    };
  }

  // Fail-closed SHA-256 integrity & Ed25519 signature verification (default ON unless verifyIntegrity: false)
  if (ctx.verifyIntegrity !== false) {
    if (!doc.integrity || doc.integrity !== computeWebMcpIntegrity(doc)) {
      return {
        ok: false,
        status: 'error',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs: {},
        steps: [],
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: '',
        error: `Refused to execute "${doc.id}/${toolName}": missing or mismatched SHA-256 integrity hash`,
      };
    }
  }
  if (ctx.trustedPublicKeys && ctx.trustedPublicKeys.length > 0) {
    const sigOk = ctx.trustedPublicKeys.some((pk) => verifyWebMcpSignature(doc, pk).valid);
    if (!sigOk) {
      return {
        ok: false,
        status: 'error',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs: {},
        steps: [],
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: '',
        error: `Refused to execute "${doc.id}/${toolName}": missing or untrusted Ed25519 signature`,
      };
    }
  }

  // Validate Vitesse 3 `.patch.json` overlay binding (`targetId` + `targetIntegrity === doc.integrity`)
  // and require a valid Ed25519 overlay signature whenever pinned `trustedPublicKeys` are configured.
  let activeOverlay: WebMcpPatchOverlay | null = null;
  if (ctx.patchOverlay) {
    const ov = ctx.patchOverlay;
    const integrityMatches = Boolean(doc.integrity && ov.targetIntegrity && ov.targetIntegrity === doc.integrity);
    if (ov.targetId !== doc.id || !integrityMatches) {
      return {
        ok: false,
        status: 'error',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs: {},
        steps: [],
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: '',
        error: `Refused to apply patch overlay for "${doc.id}/${toolName}": targetId or targetIntegrity mismatch`,
      };
    }
    if (ctx.trustedPublicKeys && ctx.trustedPublicKeys.length > 0) {
      const ovSigOk = ctx.trustedPublicKeys.some((pk) => verifyWebMcpPatchOverlay(ov, pk).valid);
      if (!ovSigOk) {
        return {
          ok: false,
          status: 'error',
          speed: 2,
          siteId: doc.id,
          toolName,
          outputs: {},
          steps: [],
          elapsedMs: Date.now() - t0,
          llmTokens: 0,
          url: '',
          error: `Refused to apply unsigned or untrusted patch overlay for "${doc.id}/${toolName}" under pinned trustedPublicKeys`,
        };
      }
    }
    activeOverlay = ov;
  }

  const args: Record<string, unknown> = {};
  if (rawArgs && typeof rawArgs === 'object') {
    for (const [rk, rv] of Object.entries(rawArgs)) {
      if (FORBIDDEN_PATH_KEYS.has(rk)) continue;
      args[rk] = rv;
    }
  }
  const schemaProps = (tool.inputSchema as { properties?: Record<string, { default?: unknown }> } | undefined)?.properties;
  if (schemaProps && typeof schemaProps === 'object') {
    for (const [pk, pv] of Object.entries(schemaProps)) {
      if (FORBIDDEN_PATH_KEYS.has(pk)) continue;
      if (!Object.prototype.hasOwnProperty.call(args, pk) && pv && pv.default !== undefined) {
        args[pk] = pv.default;
      }
    }
  }

  const page = ctx.page;
  const pageNavPolicy = (
    typeof page.getNavigationSecurityPolicy === 'function' ? page.getNavigationSecurityPolicy() : undefined
  ) as
    | (NavigationGuardOptions & {
        allowLocalhost?: boolean;
        ignoreHTTPSErrors?: boolean;
      })
    | undefined;
  const allowLocalhost =
    ctx.allowLocalhost !== undefined ? Boolean(ctx.allowLocalhost) : Boolean(pageNavPolicy?.allowLocalhost);
  const effectiveAllowPrivateNetwork =
    ctx.allowPrivateNetwork !== undefined
      ? Boolean(ctx.allowPrivateNetwork)
      : Boolean(pageNavPolicy?.allowPrivateNetwork);
  const effectiveAllowedPrivateOrigins =
    ctx.allowedPrivateOrigins !== undefined
      ? ctx.allowedPrivateOrigins
      : pageNavPolicy?.allowedPrivateOrigins;
  const effectiveNavGuardOpts: NavigationGuardOptions | undefined =
    pageNavPolicy || effectiveAllowPrivateNetwork || effectiveAllowedPrivateOrigins
      ? {
          ...(pageNavPolicy?.allowedLoopbackOrigins
            ? { allowedLoopbackOrigins: pageNavPolicy.allowedLoopbackOrigins }
            : {}),
          ...(pageNavPolicy?.blockedLoopbackPorts
            ? { blockedLoopbackPorts: pageNavPolicy.blockedLoopbackPorts }
            : {}),
          ...(effectiveAllowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
          ...(effectiveAllowedPrivateOrigins ? { allowedPrivateOrigins: effectiveAllowedPrivateOrigins } : {}),
        }
      : undefined;
  const steps: WebMcpStepTrace[] = [];
  const outputs: Record<string, unknown> = {};
  const warnings: string[] = [];

  const checkOrigin = (urlStr: string, isTrustedEntry = false) => {
    if (!isUrlConfinedToOrigins(urlStr, doc.origins)) {
      throw new Error(`.webmcp domain confinement violated: "${urlStr}" is outside [${doc.origins.join(', ')}]`);
    }
    assertSafeNavigationUrl(
      urlStr,
      isTrustedEntry ? '' : (page.world?.url || ''),
      allowLocalhost,
      effectiveNavGuardOpts,
    );
  };

  const checkMidChainOrigin = (prevUrl: string, nextUrl: string | undefined) => {
    if (!nextUrl || nextUrl === prevUrl || !/^https?:\/\//i.test(nextUrl)) return;
    if (!isUrlConfinedToOrigins(nextUrl, doc.origins)) {
      throw new Error(
        `.webmcp domain confinement violated: mid-chain navigation to "${nextUrl}" escaped [${doc.origins.join(', ')}]`,
      );
    }
    assertSafeNavigationUrl(nextUrl, prevUrl, allowLocalhost, effectiveNavGuardOpts);
  };

  const hasSecretPlaceholder = (raw: unknown): boolean =>
    typeof raw === 'string' && /\{\{\s*secret[.:][a-zA-Z0-9_.-]+\s*\}\}/.test(raw);
  const extractSecretAlias = (raw: unknown): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    const m = /\{\{\s*secret[.:]([a-zA-Z0-9_.-]+)\s*\}\}/.exec(raw);
    return m ? m[1] : undefined;
  };

  const commitForbidden = ctx.allowCommit === false;
  const commitActionOpts = (approved: boolean) => ({
    confirmCommit: approved,
    ...(commitForbidden ? { forbidCommit: true } : {}),
  });
  const checkCommitApproval = async (
    action: string,
    targetLabel: string,
    reason: string,
    urlNow: string,
  ): Promise<boolean> => {
    if (commitForbidden) return false;
    if (ctx.confirmCommit) return true;
    const handler = ctx.onCommitGate ?? page.getCommitGateHandler?.();
    if (typeof handler === 'function') {
      try {
        return Boolean(await handler({ action, target: targetLabel, url: urlNow, reason }));
      } catch {
        return false;
      }
    }
    return false;
  };

  const hasEmptyBlockingOverlay = (w: CycladeWorld): boolean =>
    Boolean(w.blockingOverlay) &&
    !w.nodes.some(
      (nd) =>
        !nd.atom.occluded &&
        nd.interactive &&
        (nd.atom.zPlane >= 1 || nd.region8 === 'OVERLAY' || nd.region8 === 'POPOVER'),
    );

  const clampedMinScore =
    typeof ctx.minScore === 'number' && Number.isFinite(ctx.minScore)
      ? Math.min(0.98, Math.max(0.55, ctx.minScore))
      : undefined;
  const clampedMinMargin =
    typeof ctx.minMargin === 'number' && Number.isFinite(ctx.minMargin)
      ? Math.min(0.40, Math.max(0.04, ctx.minMargin))
      : undefined;

  let lastFocusRect: readonly [number, number, number, number] | null = null;
  const anchorOpts = (anchor: SemanticAnchor, isTemplatedLabel = false) => ({
    ...(clampedMinScore !== undefined ? { minScore: clampedMinScore } : {}),
    ...(clampedMinMargin !== undefined ? { minMargin: clampedMinMargin } : {}),
    ...(anchor.iconAlign256?.length === 256 ? { iconQueryVec256: new Float32Array(anchor.iconAlign256) } : {}),
    ...(isTemplatedLabel ? { isTemplatedLabel: true } : {}),
    ...(lastFocusRect ? { lastFocusRect } : {}),
  });

  // Resolve fragment entry steps if `entry.kind === 'fragment'`
  let effectiveSteps: WebMcpStep[] = tool.steps;
  if (tool.entry.kind === 'fragment') {
    const frag = doc.fragments?.[tool.entry.fragment];
    if (!frag || !Array.isArray(frag.steps)) {
      return {
        ok: false,
        status: 'error',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs,
        steps,
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: page.world?.url || '',
        error: `Fragment "${tool.entry.fragment}" referenced by tool "${toolName}" not found in ${doc.id}.webmcp`,
      };
    }
    effectiveSteps = [...frag.steps, ...tool.steps];
  }
  if (effectiveSteps.length > 150) {
    return {
      ok: false,
      status: 'error',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs,
      steps,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: '',
      error: `Refused to execute "${doc.id}/${toolName}": expanded step count (${effectiveSteps.length}) exceeds maximum 150`,
    };
  }

  // Reject `{{secret:*}}` in `entry.url`, `navigate` step URLs, or `anchor.relativeTo.containsDynamic` BEFORE resolving any secrets
  if (tool.entry.kind === 'url' && hasSecretPlaceholder(tool.entry.url)) {
    return {
      ok: false,
      status: 'error',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs,
      steps,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: '',
      error: `Refused to execute "${doc.id}/${toolName}": {{secret:*}} placeholders are forbidden in entry.url`,
    };
  }
  const forbiddenNavSecretStep = effectiveSteps.find((st) => st.kind === 'navigate' && hasSecretPlaceholder(st.url));
  if (forbiddenNavSecretStep) {
    return {
      ok: false,
      status: 'error',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs,
      steps,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: '',
      error: `Refused to execute "${doc.id}/${toolName}": {{secret:*}} placeholders are forbidden in navigate step "${forbiddenNavSecretStep.id}".url`,
    };
  }
  const forbiddenRelSecret = findForbiddenSecretInAnchorRelativeTo(effectiveSteps);
  if (forbiddenRelSecret) {
    return {
      ok: false,
      status: 'error',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs,
      steps,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: '',
      error: `Refused to execute "${doc.id}/${toolName}": {{secret:*}} placeholders are forbidden in ${forbiddenRelSecret}`,
    };
  }

  let secretVariants: string[] = [];
  const finalizeResult = (res: WebMcpExecutionResult): WebMcpExecutionResult => {
    if (secretVariants.length === 0) return res;
    return {
      ...res,
      url: redactReplaySecretsInString(res.url, secretVariants),
      outputs: redactReplaySecretsInValue(res.outputs, secretVariants) as Record<string, unknown>,
      steps: res.steps.map((s) => ({ ...s, note: redactReplaySecretsInString(s.note, secretVariants) })),
      ...(res.warnings ? { warnings: res.warnings.map((w) => redactReplaySecretsInString(w, secretVariants)) } : {}),
      ...(res.healRequest
        ? { healRequest: redactReplaySecretsInValue(res.healRequest, secretVariants) as WebMcpExecutionResult['healRequest'] }
        : {}),
      ...(res.commitGate
        ? { commitGate: redactReplaySecretsInValue(res.commitGate, secretVariants) as WebMcpExecutionResult['commitGate'] }
        : {}),
      ...(res.antiBot
        ? { antiBot: redactReplaySecretsInValue(res.antiBot, secretVariants) as WebMcpExecutionResult['antiBot'] }
        : {}),
      ...(res.error !== undefined ? { error: redactReplaySecretsInString(res.error, secretVariants) } : {}),
    };
  };

  // Pause live trace recording during replay so `.webmcp` execution NEVER pollutes `CausalTraceBuffer`!
  const traceBuf = (page as { trace?: { pause?: () => void; resume?: () => void } }).trace;
  traceBuf?.pause?.();
  try {
    const rawRes = await (async (): Promise<WebMcpExecutionResult> => {
    // 1) Verify entry origin confinement BEFORE resolving ANY step secrets!
    let targetEntryUrl: string | null = null;
    let preObserved: { world: CycladeWorld } | null = null;
    if (tool.entry.kind === 'url') {
      targetEntryUrl = interpolateUrlTemplate(tool.entry.url, args, {});
      checkOrigin(targetEntryUrl, true);
    } else {
      // For `entry.kind === 'current' | 'fragment'`, observe & verify live origin BEFORE resolving secrets
      preObserved = await page.observe();
      if (!preObserved.world.url) {
        throw new Error(`.webmcp domain confinement violated: current page has no verifiable origin for "${doc.id}/${toolName}"`);
      }
      checkOrigin(preObserved.world.url);
    }

    const secrets = await resolveSecrets([tool.fastPaths, effectiveSteps], ctx.resolveSecret);
    secretVariants = expandSecretVariants(secrets);
    const registerTainted = (page as { registerTaintedSecret?: (s: string) => void }).registerTaintedSecret;
    if (typeof registerTainted === 'function') {
      for (const rawSecret of Object.values(secrets)) {
        if (typeof rawSecret === 'string' && rawSecret.length > 0) {
          registerTainted.call(page, rawSecret);
        }
      }
    }

    // Navigate to target entry URL (and re-verify post-redirect origin confinement!)
    let obs: { world: CycladeWorld };
    if (targetEntryUrl !== null) {
      obs = await page.goto(targetEntryUrl, { trustedEntry: true });
      if (obs.world.url) checkOrigin(obs.world.url);
    } else {
      obs = preObserved!;
    }

    const entryAntiBot = getWorldAntiBot(obs.world);
    if (entryAntiBot) {
      return {
        ok: false,
        status: 'error',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs,
        steps,
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: obs.world.url,
        antiBot: entryAntiBot,
        error: `Access blocked by anti-bot/WAF challenge (${entryAntiBot.reason})`,
      };
    }

    if (doc.auth?.mode === 'session' && obs.world.scene12 === 'LOGIN_WALL') {
      return {
        ok: false,
        status: 'needs_login',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs,
        steps,
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: obs.world.url,
        error: 'Session not authenticated (LOGIN_WALL detected by Cyclade-1).',
      };
    }

    // 1B) Auto-dismiss blocking overlays & fixed consent banners when `doc.obstacles.autoDismiss` is active
    if (doc.obstacles?.autoDismiss && effectiveSteps[0]?.kind !== 'dismiss_obstacles') {
      const tObs = Date.now();
      const prefer = doc.obstacles.prefer ?? 'reject';
      const exitNode = findObstacleDismissNode(obs.world, prefer);
      if (exitNode) {
        obs = await page.click(exitNode.idx, commitActionOpts(false));
        steps.push({
          stepId: 'auto_dismiss_obstacles',
          kind: 'dismiss_obstacles',
          ok: true,
          speed: 2,
          note: `auto-dismissed @${exitNode.idx} (${prefer})`,
          elapsedMs: Date.now() - tObs,
        });
      }
    }

    // 1C) Vitesse 1A — W3C WebMCP Dec 2026 native tool (`document.modelContext`, `navigator.modelContext` fallback)
    const nativeFast = tool.fastPaths?.nativeWebMcp;
    const matchedNative = nativeFast?.toolName
      ? obs.world.nativeWebMcp.find((nt) => nt.name === nativeFast.toolName)
      : undefined;
    if (nativeFast?.toolName && matchedNative) {
      const nativeStake =
        enjeuDuGeste(nativeFast.toolName, obs.world.scene12 === 'CHECKOUT_PAYMENT') ||
        enjeuDuGeste(matchedNative.description || tool.description || '', obs.world.scene12 === 'CHECKOUT_PAYMENT');
      const isConsequential = Boolean(
        tool.annotations?.consequentialHint || matchedNative.annotations?.consequentialHint,
      );
      const isDestructive = Boolean(
        tool.annotations?.destructiveHint || matchedNative.annotations?.destructiveHint,
      );
      const nativeRequiresCommit = Boolean(isConsequential || isDestructive || nativeStake !== '');
      const nativeReason = isConsequential
        ? 'WEBMCP_NATIVE_CONSEQUENTIAL'
        : isDestructive
          ? 'WEBMCP_NATIVE_DESTRUCTIVE'
          : `WEBMCP_NATIVE_${nativeStake.toUpperCase()}`;
      let nativeApproved = Boolean(!commitForbidden && ctx.confirmCommit);
      if (nativeRequiresCommit && !nativeApproved) {
        nativeApproved = await checkCommitApproval(
          'webmcp_native',
          nativeFast.toolName,
          nativeReason,
          obs.world.url,
        );
        if (!nativeApproved) {
          return {
            ok: false,
            status: 'commit_gate_blocked',
            speed: 1,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            commitGate: {
              stepId: 'native_webmcp',
              label: nativeFast.toolName,
              reason: nativeReason,
              message: `Commit Gate blocked native WebMCP tool "${nativeFast.toolName}"`,
            },
            error: `Commit Gate blocked native WebMCP tool "${nativeFast.toolName}"`,
          };
        }
      }
      const tNative = Date.now();
      const mappedArgs: Record<string, unknown> = {};
      if (nativeFast.argMap && Object.keys(nativeFast.argMap).length > 0) {
        for (const [k, tpl] of Object.entries(nativeFast.argMap)) {
          if (FORBIDDEN_PATH_KEYS.has(k)) continue;
          if (hasSecretPlaceholder(tpl) && obs.world.url) checkOrigin(obs.world.url);
          mappedArgs[k] = interpolateTemplate(tpl, args, secrets);
        }
      } else {
        Object.assign(mappedArgs, args);
      }
      const nativeRes = await page.callNativeWebMcp(nativeFast.toolName, mappedArgs, commitActionOpts(nativeApproved));
      if (nativeRes.ok) {
        const untrusted = Boolean(
          nativeRes.untrustedContent ||
            matchedNative.annotations?.untrustedContentHint ||
            tool.annotations?.untrustedContentHint,
        );
        if (nativeRes.result && typeof nativeRes.result === 'object' && !Array.isArray(nativeRes.result)) {
          for (const [nk, nv] of Object.entries(nativeRes.result as Record<string, unknown>)) {
            if (FORBIDDEN_PATH_KEYS.has(nk)) continue;
            outputs[nk] = nv;
          }
        } else {
          outputs.result = nativeRes.result;
        }
        steps.push({
          stepId: 'native_webmcp',
          kind: 'webmcp_native',
          ok: true,
          speed: 1,
          note: `document.modelContext.${nativeFast.toolName}`,
          elapsedMs: Date.now() - tNative,
        });
        return {
          ok: true,
          status: 'ok',
          speed: 1,
          siteId: doc.id,
          toolName,
          outputs,
          steps,
          elapsedMs: Date.now() - t0,
          llmTokens: 0,
          url: obs.world.url,
          ...(untrusted ? { untrustedContent: true } : {}),
        };
      }
    }

    // 2) Exécution des étapes déclaratives Vitesse 2 (0 LLM)
    let prevStepMayMountOverlay = false;
    let prevStepChangedView = false;
    let midChainDismissCount = 0;

    const tryMidChainObstacleDismiss = async (anchor: SemanticAnchor): Promise<boolean> => {
      if (
        !doc.obstacles?.autoDismiss ||
        midChainDismissCount >= 3 ||
        !obs.world.blockingOverlay ||
        anchor.zoneHint === 'overlay' ||
        anchor.matchMode === 'dynamic_option'
      ) {
        return false;
      }
      const prefer = doc.obstacles.prefer ?? 'reject';
      const exitNode = findObstacleDismissNode(obs.world, prefer);
      if (!exitNode) return false;
      const tObs = Date.now();
      const prevObsUrl = obs.world.url || '';
      obs = await page.click(exitNode.idx, commitActionOpts(false));
      checkMidChainOrigin(prevObsUrl, obs.world.url);
      midChainDismissCount++;
      steps.push({
        stepId: `auto_dismiss_mid_chain_${midChainDismissCount}`,
        kind: 'dismiss_obstacles',
        ok: true,
        speed: 2,
        note: `mid-chain auto-dismissed @${exitNode.idx} (${prefer})`,
        elapsedMs: Date.now() - tObs,
      });
      return true;
    };

    const resolveAnchorResilient = async (anchor: SemanticAnchor, isTemplatedLabel: boolean, allowViewSettle: boolean) => {
      let r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
      if (!r.resolved || r.nodeIdx < 0) {
        if (await tryMidChainObstacleDismiss(anchor)) {
          r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
        }
      }
      const isDynamicOption =
        anchor.matchMode === 'dynamic_option' ||
        (isTemplatedLabel && (anchor.zoneHint === 'overlay' || anchor.roleHint === 'option'));
      const mayWaitOverlay =
        prevStepMayMountOverlay || anchor.zoneHint === 'overlay' || hasEmptyBlockingOverlay(obs.world);
      const effectiveMinScore = clampedMinScore ?? 0.78;
      const missingAfterViewChange =
        allowViewSettle &&
        prevStepChangedView &&
        (r.candidates.length === 0 || r.score < effectiveMinScore);
      if (
        (!r.resolved || r.nodeIdx < 0) &&
        (isDynamicOption || mayWaitOverlay || missingAfterViewChange) &&
        typeof page.wait === 'function'
      ) {
        const retryMs = isDynamicOption || missingAfterViewChange ? 350 : 300;
        for (let attempt = 0; attempt < 2 && (!r.resolved || r.nodeIdx < 0); attempt++) {
          obs = await page.wait(retryMs);
          if (await tryMidChainObstacleDismiss(anchor)) {
            r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
            if (r.resolved && r.nodeIdx >= 0) break;
          }
          r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
        }
      }
      return r;
    };

    const actionOutcomeOf = (res: unknown): { failed: boolean; blocked?: string; unlockedBy?: string[] } => {
      const o = res as { ok?: boolean; blocked?: string; unlockedBy?: string[] } | null | undefined;
      return {
        failed: o?.ok === false,
        ...(o?.blocked ? { blocked: o.blocked } : {}),
        ...(Array.isArray(o?.unlockedBy) ? { unlockedBy: o.unlockedBy } : {}),
      };
    };

    for (const step of effectiveSteps) {
      const tStep = Date.now();
      const patch = activeOverlay?.anchorPatches?.[`${toolName}:${step.id}`];

      if (step.kind === 'navigate') {
        const prevUrl = obs.world.url || '';
        const navUrl = interpolateUrlTemplate(step.url, args, {});
        checkOrigin(navUrl, false);
        obs = await page.goto(navUrl);
        checkMidChainOrigin(prevUrl, obs.world.url);
        const navAntiBot = getWorldAntiBot(obs.world);
        if (navAntiBot) {
          return {
            ok: false,
            status: 'error',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            antiBot: navAntiBot,
            error: `Access blocked by anti-bot/WAF challenge (${navAntiBot.reason})`,
          };
        }
        const navExp = verifyStepExpectation(step.expect, obs.world);
        if (!navExp.ok) {
          return {
            ok: false,
            status: navExp.status ?? 'error',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            error: navExp.reason,
          };
        }
        prevStepMayMountOverlay = false;
        prevStepChangedView = true;
        lastFocusRect = null;
        steps.push({ stepId: step.id, kind: 'navigate', ok: true, speed: 2, note: `navigate ${navUrl}`, elapsedMs: Date.now() - tStep });
        continue;
      }

      if (step.kind === 'wait') {
        const prevUrl = obs.world.url || '';
        const boundedMs = Math.min(10_000, Math.max(0, Number(step.ms) || 0));
        obs = await page.wait(boundedMs);
        checkMidChainOrigin(prevUrl, obs.world.url);
        prevStepMayMountOverlay = false;
        prevStepChangedView = false;
        steps.push({ stepId: step.id, kind: 'wait', ok: true, speed: 2, note: `wait ${boundedMs}ms`, elapsedMs: Date.now() - tStep });
        continue;
      }

      if (step.kind === 'dismiss_obstacles') {
        prevStepMayMountOverlay = false;
        prevStepChangedView = false;
        const prefer = step.prefer ?? doc.obstacles?.prefer ?? 'reject';
        const hintAnchor = step.anchor ? mergeAnchorPatch(step.anchor, patch, args).anchor : undefined;
        const exitNode = findObstacleDismissNode(obs.world, prefer, hintAnchor);
        if (exitNode) {
          const prevUrl = obs.world.url || '';
          obs = await page.click(exitNode.idx, commitActionOpts(false));
          checkMidChainOrigin(prevUrl, obs.world.url);
          steps.push({
            stepId: step.id,
            kind: 'dismiss_obstacles',
            ok: true,
            speed: 2,
            note: `dismissed @${exitNode.idx} (${prefer})`,
            elapsedMs: Date.now() - tStep,
          });
        } else if (obs.world.blockingOverlay) {
          obs = await page.press('Escape', commitActionOpts(false));
          steps.push({
            stepId: step.id,
            kind: 'dismiss_obstacles',
            ok: true,
            speed: 2,
            note: 'pressed Escape on blocking overlay',
            elapsedMs: Date.now() - tStep,
          });
        } else {
          steps.push({
            stepId: step.id,
            kind: 'dismiss_obstacles',
            ok: true,
            speed: 2,
            skipped: true,
            note: 'no obstacle present (skipped)',
            elapsedMs: Date.now() - tStep,
          });
        }
        continue;
      }

      if (step.kind === 'act') {
        if (step.action === 'back') {
          const prevUrl = obs.world.url || '';
          obs = typeof page.back === 'function' ? await page.back() : await page.observe();
          checkMidChainOrigin(prevUrl, obs.world.url);
          const backExp = verifyStepExpectation(step.expect, obs.world);
          if (!backExp.ok) {
            return {
              ok: false,
              status: backExp.status ?? 'error',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              error: backExp.reason,
            };
          }
          prevStepMayMountOverlay = false;
          prevStepChangedView = true;
          lastFocusRect = null;
          steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, note: 'back', elapsedMs: Date.now() - tStep });
          continue;
        }
        if (step.action === 'scroll') {
          const valStr = String(step.value ?? 'down').toLowerCase();
          const dir =
            valStr === 'up' || valStr === 'top' || valStr === 'bottom' || valStr === 'down'
              ? valStr
              : 'down';
          const numY = typeof step.value === 'number' && Number.isFinite(step.value) ? step.value : undefined;
          obs = await page.scroll(dir, undefined, numY);
          prevStepMayMountOverlay = false;
          prevStepChangedView = false;
          steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, note: `scroll ${numY !== undefined ? `y=${numY}` : dir}`, elapsedMs: Date.now() - tStep });
          continue;
        }
        if ((step.action === 'press_enter' || step.action === 'press') && !step.anchor) {
          const prevUrl = obs.world.url || '';
          const rawKey =
            step.action === 'press_enter'
              ? 'Enter'
              : String(step.value !== undefined ? interpolateTemplate(step.value, args, {}) : 'Enter') || 'Enter';
          const trimmedKey = rawKey.trim();
          const isEnterKey = /(?:^|\+)(?:enter|return|numpadenter)$/i.test(trimmedKey);
          const isSpaceKey = /(?:^|\+)(?:space)$/i.test(trimmedKey) || rawKey === ' ';
          const formHit = isEnterKey ? safeEvaluateFormSubmitCommitGuard(obs.world, null) : null;
          let spaceHit: { label: string; reason: string } | null = null;
          if (isSpaceKey) {
            const focusedNode = obs.world.nodes.find(
              (nd) => !nd.atom.occluded && (nd.state12?.focused ?? 0) >= 0.5,
            );
            if (focusedNode) {
              const fa = focusedNode.atom;
              const isTextCtrl =
                (fa.isNativeInput && !/^(?:submit|button|reset|image)$/i.test(fa.inputType)) ||
                fa.tag === 'TEXTAREA' ||
                fa.isEditable ||
                /^(?:textbox|searchbox|combobox)$/i.test(fa.roleAttr || '');
              if (!isTextCtrl) {
                const sv = evaluateEffectiveCommitGuard(obs.world, focusedNode);
                if (sv.requiresConfirmation) {
                  spaceHit = { label: obs.world.labelOf(focusedNode.idx) || `@${focusedNode.idx}`, reason: sv.reason };
                }
              }
            }
          }
          let approved = Boolean(!commitForbidden && ctx.confirmCommit);
          if ((step.commit || formHit?.verdict.requiresConfirmation || spaceHit) && !approved) {
            const lbl = formHit?.label || spaceHit?.label || rawKey;
            const reason = formHit?.verdict.reason || spaceHit?.reason || 'STEP_COMMIT';
            approved = await checkCommitApproval(step.action, lbl, reason, obs.world.url);
            if (!approved) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: lbl, reason, message: `Commit Gate blocked "${lbl}" (${reason})` },
                error: `Commit Gate blocked "${lbl}" (${reason})`,
              };
            }
          }
          try {
            obs = await page.press(rawKey, commitActionOpts(approved));
          } catch (e) {
            if (e instanceof CommitGateError) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: e.target, reason: e.verdict.reason, message: e.message },
                error: e.message,
              };
            }
            throw e;
          }
          checkMidChainOrigin(prevUrl, obs.world.url);
          const expRes = verifyStepExpectation(step.expect, obs.world);
          if (!expRes.ok) {
            return {
              ok: false,
              status: expRes.status ?? 'error',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              error: expRes.reason,
            };
          }
          prevStepMayMountOverlay = !isEnterKey && !/^(?:escape|esc|tab|arrow)/i.test(rawKey);
          prevStepChangedView = isEnterKey;
          steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, note: `press ${rawKey}`, elapsedMs: Date.now() - tStep });
          continue;
        }
        if (!step.anchor) {
          throw new Error(`Step "${step.id}" (${step.action}) is missing an anchor`);
        }
        const { anchor, isTemplatedLabel } = mergeAnchorPatch(step.anchor, patch, args);
        let r = await resolveAnchorResilient(anchor, isTemplatedLabel, true);

        if (!r.resolved || r.nodeIdx < 0) {
          if (step.optional) {
            steps.push({
              stepId: step.id,
              kind: 'act',
              ok: true,
              speed: 2,
              skipped: true,
              note: `optional "${anchor.label}" absent — skipped`,
              elapsedMs: Date.now() - tStep,
            });
            continue;
          }
          const stepAntiBot = getWorldAntiBot(obs.world);
          if (stepAntiBot) {
            return {
              ok: false,
              status: 'error',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              antiBot: stepAntiBot,
              error: `Access blocked by anti-bot/WAF challenge (${stepAntiBot.reason})`,
            };
          }
          return {
            ok: false,
            status: 'needs_heal',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            healRequest: r.healRequest
              ? { ...r.healRequest, stepId: step.id, patchKey: `${toolName}:${step.id}` }
              : undefined,
            error: r.healRequest?.reason || `Unresolved anchor: ${anchor.label}`,
          };
        }
        const node = obs.world.nodes[r.nodeIdx];
        const worldBeforeAct = obs.world;
        const isSecretVal = hasSecretPlaceholder(step.value);
        if (isSecretVal && obs.world.url) {
          checkOrigin(obs.world.url);
        }
        const val = step.value !== undefined ? interpolateTemplate(step.value, args, secrets) : undefined;
        const pressKeyStr = step.action === 'press' ? String(val ?? 'Enter') : '';
        const isEnterLikePress =
          step.action === 'press_enter' ||
          (step.action === 'press' && /(?:^|\+)(?:enter|return|numpadenter)$/i.test(pressKeyStr.trim()));
        const isNewlineFillSubmit =
          step.action === 'fill' &&
          typeof val === 'string' &&
          /[\r\n]/.test(val);
        const formSubmitHit =
          isEnterLikePress || isNewlineFillSubmit ? safeEvaluateFormSubmitCommitGuard(obs.world, node) : null;
        const baseGuard = evaluateEffectiveCommitGuard(obs.world, node);
        const nodeLabelForGuard = obs.world.labelOf(node.idx) || anchor.label;
        const isSelectLike = Boolean(
          node.atom.isNativeSelect ||
            /^(?:combobox|listbox)$/i.test(node.atom.roleAttr || '') ||
            node.role40 === 'SELECT_DROPDOWN' ||
            node.role40 === 'COMBOBOX_ASYNC',
        );
        const isToggleLike = Boolean(
          node.atom.isNativeCheckRadio ||
            node.atom.ariaPressed !== null ||
            /^(?:checkbox|switch|radio)$/i.test(node.atom.roleAttr || '') ||
            node.role40 === 'CHECKBOX_SWITCH' ||
            node.role40 === 'RADIO_OPTION',
        );
        const nonControlFallbackReason =
          !baseGuard.requiresConfirmation &&
          ((step.action === 'select' && !isSelectLike) || (step.action === 'toggle' && !isToggleLike)) &&
          enjeuDuGeste(nodeLabelForGuard, obs.world.scene12 === 'CHECKOUT_PAYMENT') !== ''
            ? step.action === 'select'
              ? 'NON_SELECT_COMMIT_FALLBACK'
              : 'NON_TOGGLE_COMMIT_FALLBACK'
            : '';
        const guard = formSubmitHit?.verdict.requiresConfirmation
          ? formSubmitHit.verdict
          : nonControlFallbackReason
            ? { ...baseGuard, requiresConfirmation: true, reason: nonControlFallbackReason }
            : baseGuard;
        const guardLabel = formSubmitHit?.verdict.requiresConfirmation ? formSubmitHit.label : anchor.label;
        let stepApproved = Boolean(!commitForbidden && ctx.confirmCommit);
        if ((step.commit || guard.requiresConfirmation) && !stepApproved) {
          stepApproved = await checkCommitApproval(
            step.action,
            guardLabel,
            step.commit ? 'STEP_COMMIT' : guard.reason,
            obs.world.url,
          );
          if (!stepApproved) {
            return {
              ok: false,
              status: 'commit_gate_blocked',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              commitGate: { stepId: step.id, label: guardLabel, reason: guard.reason, message: `Commit Gate blocked "${guardLabel}" (${guard.reason})` },
              error: `Commit Gate blocked "${guardLabel}" (${guard.reason})`,
            };
          }
        }
        const prevUrlBeforeAct = worldBeforeAct.url || '';
        try {
          if (step.action === 'fill') {
            lastFocusRect = node.atom.docRect;
            const fillOpts = {
              ...commitActionOpts(stepApproved),
              ...(isSecretVal ? { sensitive: true, secretAlias: extractSecretAlias(step.value) } : {}),
            };
            obs = await page.type(r.nodeIdx, String(val ?? ''), fillOpts);
          } else if (step.action === 'select') {
            lastFocusRect = node.atom.docRect;
            obs = await page.select(r.nodeIdx, String(val ?? ''), commitActionOpts(stepApproved));
          } else if (step.action === 'toggle') {
            obs = await page.toggle(r.nodeIdx, val === undefined ? undefined : Boolean(val), commitActionOpts(stepApproved));
          } else if (step.action === 'press_enter') {
            await page.focusNode(r.nodeIdx).catch(() => {});
            obs = await page.press('Enter', commitActionOpts(stepApproved));
            lastFocusRect = null;
          } else if (step.action === 'press') {
            await page.focusNode(r.nodeIdx).catch(() => {});
            obs = await page.press(String(val ?? 'Enter'), commitActionOpts(stepApproved));
          } else {
            obs = await page.click(r.nodeIdx, commitActionOpts(stepApproved));
            if (actionOutcomeOf(obs).blocked === 'disabled' && typeof page.wait === 'function') {
              for (let retry = 0; retry < 2 && actionOutcomeOf(obs).blocked === 'disabled'; retry++) {
                obs = await page.wait(350);
                const reRes = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
                if (!reRes.resolved || reRes.nodeIdx < 0) break;
                const reNode = obs.world.nodes[reRes.nodeIdx];
                if (reNode.atom.disabled) continue;
                const reGuard = evaluateEffectiveCommitGuard(obs.world, reNode);
                if (reGuard.requiresConfirmation && !stepApproved) {
                  stepApproved = await checkCommitApproval('click', anchor.label, reGuard.reason, obs.world.url);
                  if (!stepApproved) {
                    return {
                      ok: false,
                      status: 'commit_gate_blocked',
                      speed: 2,
                      siteId: doc.id,
                      toolName,
                      outputs,
                      steps,
                      elapsedMs: Date.now() - t0,
                      llmTokens: 0,
                      url: obs.world.url,
                      commitGate: { stepId: step.id, label: anchor.label, reason: reGuard.reason, message: `Commit Gate blocked "${anchor.label}" (${reGuard.reason})` },
                      error: `Commit Gate blocked "${anchor.label}" (${reGuard.reason})`,
                    };
                  }
                }
                r = reRes;
                obs = await page.click(r.nodeIdx, commitActionOpts(stepApproved));
              }
            }
            lastFocusRect = null;
          }
        } catch (e) {
          if (e instanceof CommitGateError) {
            return {
              ok: false,
              status: 'commit_gate_blocked',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              commitGate: { stepId: step.id, label: e.target, reason: e.verdict.reason, message: e.message },
              error: e.message,
            };
          }
          throw e;
        }
        const actOutcome = actionOutcomeOf(obs);
        if (actOutcome.failed) {
          const hint = actOutcome.blocked
            ? `${actOutcome.blocked}${actOutcome.unlockedBy?.length ? ` (unlockedBy: ${actOutcome.unlockedBy.join(', ')})` : ''}`
            : 'action returned ok=false';
          steps.push({
            stepId: step.id,
            kind: 'act',
            ok: false,
            speed: 2,
            score: r.score,
            margin: r.margin,
            note: `${step.action} @${r.nodeIdx} failed: ${hint}`,
            elapsedMs: Date.now() - tStep,
          });
          return {
            ok: false,
            status: 'error',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            error: `Step "${step.id}" (${step.action} "${anchor.label}") failed: ${hint}`,
          };
        }
        checkMidChainOrigin(prevUrlBeforeAct, obs.world.url);
        const expRes = verifyStepExpectation(step.expect, obs.world);
        if (!expRes.ok) {
          return {
            ok: false,
            status: expRes.status ?? 'error',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            error: expRes.reason,
          };
        }
        prevStepMayMountOverlay =
          step.action === 'click'
            ? Boolean(
                anchor.causalEffect === 'OPEN_OVERLAY' ||
                  anchor.causalEffect === 'REVEALS_FIELDS' ||
                  anchor.causalEffect === 'UNLOCKS_CONTROLS' ||
                  anchor.role40 === 'DISCLOSURE_TOGGLE' ||
                  anchor.role40 === 'ICON_BUTTON' ||
                  anchor.role40 === 'SEARCH_INPUT' ||
                  anchor.stableAttrHint?.startsWith('haspopup=') ||
                  node.causal8 === 'OPEN_OVERLAY' ||
                  node.causal8 === 'REVEALS_FIELDS' ||
                  node.role40 === 'DISCLOSURE_TOGGLE' ||
                  (node.atom.hasPopup && node.atom.hasPopup !== 'false') ||
                  (!worldBeforeAct.blockingOverlay && obs.world.blockingOverlay) ||
                  hasEmptyBlockingOverlay(obs.world),
              )
            : step.action === 'press' && !/^(?:escape|esc|tab|arrow)/i.test(String(val ?? ''));
        prevStepChangedView = step.action === 'click' || isEnterLikePress;
        steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, score: r.score, margin: r.margin, note: `${step.action} @${r.nodeIdx}`, elapsedMs: Date.now() - tStep });
        continue;
      }

      if (step.kind === 'fill_form') {
        const prevUrlBeforeForm = obs.world.url || '';
        // Re-verify post-redirect origin before injecting any secrets in fill_form fields!
        if (step.fields.some((f) => hasSecretPlaceholder(f.value)) && obs.world.url) {
          checkOrigin(obs.world.url);
        }
        let formBaseApproved = Boolean(!commitForbidden && ctx.confirmCommit);
        if (step.commit && !formBaseApproved) {
          const submitLbl = step.submitAnchor?.label || step.id;
          formBaseApproved = await checkCommitApproval('fill_form', submitLbl, 'STEP_COMMIT', obs.world.url);
          if (!formBaseApproved) {
            return {
              ok: false,
              status: 'commit_gate_blocked',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              commitGate: { stepId: step.id, label: submitLbl, reason: 'STEP_COMMIT', message: `Commit Gate blocked fill_form "${submitLbl}"` },
              error: `Commit Gate blocked fill_form "${submitLbl}"`,
            };
          }
        }
        let minFieldScore = Infinity;
        let minFieldMargin = Infinity;
        for (let fi = 0; fi < step.fields.length; fi++) {
          const f = step.fields[fi];
          const fieldPatch =
            activeOverlay?.anchorPatches?.[`${toolName}:${step.id}:${fi}`] ??
            (step.fields.length === 1 && !step.submitAnchor ? patch : undefined);
          const { anchor, isTemplatedLabel } = mergeAnchorPatch(f.anchor, fieldPatch, args);
          const r = await resolveAnchorResilient(anchor, isTemplatedLabel, fi === 0);
          if (!r.resolved || r.nodeIdx < 0) {
            return {
              ok: false,
              status: 'needs_heal',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              healRequest: r.healRequest
                ? { ...r.healRequest, stepId: step.id, fieldIndex: fi, patchKey: `${toolName}:${step.id}:${fi}` }
                : undefined,
              error: r.healRequest?.reason || `Unresolved field: ${anchor.label}`,
            };
          }
          if (r.score < minFieldScore) minFieldScore = r.score;
          if (r.margin < minFieldMargin) minFieldMargin = r.margin;
          const isFieldSecret = hasSecretPlaceholder(f.value);
          if (isFieldSecret && obs.world.url) checkOrigin(obs.world.url);
          const val = interpolateTemplate(f.value, args, secrets);
          const nd = obs.world.nodes[r.nodeIdx];
          const explicitAction = f.action;
          const useToggle =
            explicitAction === 'toggle' ||
            (!explicitAction && (nd.atom.isNativeCheckRadio || typeof val === 'boolean'));
          // Only invoke `page.select()` for genuine native `<select>` or non-input dropdowns (NEVER hijack `<input type="text">` async comboboxes!)
          const useSelect =
            !useToggle &&
            (explicitAction === 'select' ||
              (!explicitAction &&
                (nd.atom.isNativeSelect ||
                  (!nd.atom.isNativeInput && !nd.atom.isEditable && nd.role40 === 'SELECT_DROPDOWN'))));
          const fieldHasNewlineSubmit =
            !useToggle && !useSelect && typeof val === 'string' && /[\r\n]/.test(val);
          const fieldSubmitHit = fieldHasNewlineSubmit ? safeEvaluateFormSubmitCommitGuard(obs.world, nd) : null;
          const fieldBaseGuard = evaluateEffectiveCommitGuard(obs.world, nd);
          const fieldLabelForGuard = obs.world.labelOf(nd.idx) || anchor.label;
          const isFieldSelectLike = Boolean(
            nd.atom.isNativeSelect ||
              /^(?:combobox|listbox)$/i.test(nd.atom.roleAttr || '') ||
              nd.role40 === 'SELECT_DROPDOWN' ||
              nd.role40 === 'COMBOBOX_ASYNC',
          );
          const isFieldToggleLike = Boolean(
            nd.atom.isNativeCheckRadio ||
              nd.atom.ariaPressed !== null ||
              /^(?:checkbox|switch|radio)$/i.test(nd.atom.roleAttr || '') ||
              nd.role40 === 'CHECKBOX_SWITCH' ||
              nd.role40 === 'RADIO_OPTION',
          );
          const fieldNonControlFallbackReason =
            !fieldBaseGuard.requiresConfirmation &&
            ((useSelect && !isFieldSelectLike) || (useToggle && !isFieldToggleLike)) &&
            enjeuDuGeste(fieldLabelForGuard, obs.world.scene12 === 'CHECKOUT_PAYMENT') !== ''
              ? useSelect
                ? 'NON_SELECT_COMMIT_FALLBACK'
                : 'NON_TOGGLE_COMMIT_FALLBACK'
              : '';
          const fieldEffectiveGuard = fieldSubmitHit?.verdict.requiresConfirmation
            ? fieldSubmitHit.verdict
            : fieldNonControlFallbackReason
              ? { ...fieldBaseGuard, requiresConfirmation: true, reason: fieldNonControlFallbackReason }
              : fieldBaseGuard;
          // Keep `formBaseApproved` immutable across fields so approving one field NEVER bleeds into later fields or `submitAnchor`!
          let fieldApproved = formBaseApproved;
          if (fieldEffectiveGuard.requiresConfirmation && !fieldApproved) {
            const fGuardLbl = fieldSubmitHit?.verdict.requiresConfirmation ? fieldSubmitHit.label : anchor.label;
            const fGuardReason = commitForbidden ? 'FLOW_ALLOW_COMMIT_FALSE' : fieldEffectiveGuard.reason;
            fieldApproved = await checkCommitApproval(
              useToggle ? 'toggle' : useSelect ? 'select' : 'fill_form',
              fGuardLbl,
              fGuardReason,
              obs.world.url,
            );
            if (!fieldApproved) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: fGuardLbl, reason: fGuardReason, message: `Commit Gate blocked "${fGuardLbl}" (${fGuardReason})` },
                error: `Commit Gate blocked "${fGuardLbl}" (${fGuardReason})`,
              };
            }
          }
          lastFocusRect = nd.atom.docRect;
          try {
            if (useToggle) {
              obs = await page.toggle(r.nodeIdx, Boolean(val), commitActionOpts(fieldApproved));
            } else if (useSelect) {
              obs = await page.select(r.nodeIdx, String(val ?? ''), commitActionOpts(fieldApproved));
            } else {
              const fieldTypeOpts = {
                ...commitActionOpts(fieldApproved),
                ...(isFieldSecret ? { sensitive: true, secretAlias: extractSecretAlias(f.value) } : {}),
              };
              obs = await page.type(r.nodeIdx, String(val ?? ''), fieldTypeOpts);
            }
          } catch (e) {
            if (e instanceof CommitGateError) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: e.target, reason: e.verdict.reason, message: e.message },
                error: e.message,
              };
            }
            throw e;
          }
          const fieldOutcome = actionOutcomeOf(obs);
          if (fieldOutcome.failed) {
            const hint = fieldOutcome.blocked || 'field interaction returned ok=false';
            steps.push({
              stepId: step.id,
              kind: 'fill_form',
              ok: false,
              speed: 2,
              note: `field[${fi}] "${anchor.label}" failed: ${hint}`,
              elapsedMs: Date.now() - tStep,
            });
            return {
              ok: false,
              status: 'error',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              error: `Step "${step.id}" field "${anchor.label}" failed: ${hint}`,
            };
          }
        }
        if (step.submit && step.submitAnchor) {
          const submitPatch = activeOverlay?.anchorPatches?.[`${toolName}:${step.id}:submit`] ?? patch;
          const { anchor: sAnchor, isTemplatedLabel: sTemplated } = mergeAnchorPatch(step.submitAnchor, submitPatch, args);
          let sr = resolveSemanticAnchor(sAnchor, obs.world, anchorOpts(sAnchor, sTemplated));
          if (!sr.resolved || sr.nodeIdx < 0) {
            return {
              ok: false,
              status: 'needs_heal',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              healRequest: sr.healRequest
                ? { ...sr.healRequest, stepId: step.id, patchKey: `${toolName}:${step.id}:submit` }
                : undefined,
              error: sr.healRequest?.reason || `Unresolved submit button: ${sAnchor.label}`,
            };
          }
          const sNode = obs.world.nodes[sr.nodeIdx];
          const sGuard = evaluateEffectiveCommitGuard(obs.world, sNode);
          let submitApproved = formBaseApproved;
          if ((step.commit || sGuard.requiresConfirmation) && !submitApproved) {
            submitApproved = await checkCommitApproval('click', sAnchor.label, step.commit ? 'STEP_COMMIT' : sGuard.reason, obs.world.url);
            if (!submitApproved) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: sAnchor.label, reason: sGuard.reason, message: `Commit Gate blocked "${sAnchor.label}" (${sGuard.reason})` },
                error: `Commit Gate blocked "${sAnchor.label}" (${sGuard.reason})`,
              };
            }
          }
          try {
            obs = await page.click(sr.nodeIdx, commitActionOpts(submitApproved));
            if (actionOutcomeOf(obs).blocked === 'disabled' && typeof page.wait === 'function') {
              for (let retry = 0; retry < 2 && actionOutcomeOf(obs).blocked === 'disabled'; retry++) {
                obs = await page.wait(350);
                const reSr = resolveSemanticAnchor(sAnchor, obs.world, anchorOpts(sAnchor, sTemplated));
                if (!reSr.resolved || reSr.nodeIdx < 0) break;
                const reNode = obs.world.nodes[reSr.nodeIdx];
                if (reNode.atom.disabled) continue;
                const reGuard = evaluateEffectiveCommitGuard(obs.world, reNode);
                if (reGuard.requiresConfirmation && !submitApproved) {
                  submitApproved = await checkCommitApproval('click', sAnchor.label, reGuard.reason, obs.world.url);
                  if (!submitApproved) {
                    return {
                      ok: false,
                      status: 'commit_gate_blocked',
                      speed: 2,
                      siteId: doc.id,
                      toolName,
                      outputs,
                      steps,
                      elapsedMs: Date.now() - t0,
                      llmTokens: 0,
                      url: obs.world.url,
                      commitGate: { stepId: step.id, label: sAnchor.label, reason: reGuard.reason, message: `Commit Gate blocked "${sAnchor.label}" (${reGuard.reason})` },
                      error: `Commit Gate blocked "${sAnchor.label}" (${reGuard.reason})`,
                    };
                  }
                }
                sr = reSr;
                obs = await page.click(sr.nodeIdx, commitActionOpts(submitApproved));
              }
            }
            lastFocusRect = null;
          } catch (e) {
            if (e instanceof CommitGateError) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: e.target, reason: e.verdict.reason, message: e.message },
                error: e.message,
              };
            }
            throw e;
          }
          const subOutcome = actionOutcomeOf(obs);
          if (subOutcome.failed) {
            const hint = subOutcome.blocked
              ? `${subOutcome.blocked}${subOutcome.unlockedBy?.length ? ` (unlockedBy: ${subOutcome.unlockedBy.join(', ')})` : ''}`
              : 'submit returned ok=false';
            steps.push({
              stepId: step.id,
              kind: 'fill_form',
              ok: false,
              speed: 2,
              note: `submit "${sAnchor.label}" failed: ${hint}`,
              elapsedMs: Date.now() - tStep,
            });
            return {
              ok: false,
              status: 'error',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              error: `Step "${step.id}" submit "${sAnchor.label}" failed: ${hint}`,
            };
          }
        }
        checkMidChainOrigin(prevUrlBeforeForm, obs.world.url);
        const formExp = verifyStepExpectation(step.expect, obs.world);
        if (!formExp.ok) {
          return {
            ok: false,
            status: formExp.status ?? 'error',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            error: formExp.reason,
          };
        }
        prevStepMayMountOverlay = false;
        prevStepChangedView = Boolean(step.submit && step.submitAnchor);
        steps.push({
          stepId: step.id,
          kind: 'fill_form',
          ok: true,
          speed: 2,
          ...(Number.isFinite(minFieldScore) ? { score: minFieldScore } : {}),
          ...(Number.isFinite(minFieldMargin) ? { margin: minFieldMargin } : {}),
          note: `${step.fields.length} field(s)`,
          elapsedMs: Date.now() - tStep,
        });
        continue;
      }

      if (step.kind === 'extract') {
        prevStepMayMountOverlay = false;
        prevStepChangedView = false;
        const extAntiBot = getWorldAntiBot(obs.world);
        if (extAntiBot) {
          return {
            ok: false,
            status: 'error',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            antiBot: extAntiBot,
            error: `Access blocked by anti-bot/WAF challenge before extract (${extAntiBot.reason})`,
          };
        }
        const { outputs: extracted, emptyFields, extractWarnings, failedRequiredFields } = runExtractStep(
          step,
          obs.world,
          page,
          args,
        );
        for (const [fk, fv] of Object.entries(extracted)) {
          if (FORBIDDEN_PATH_KEYS.has(fk)) continue;
          if (step.fields[fk]?.merge === 'append') {
            const existingVal = Object.prototype.hasOwnProperty.call(outputs, fk) ? outputs[fk] : undefined;
            const prevArr = Array.isArray(existingVal)
              ? (existingVal as unknown[])
              : existingVal !== undefined && existingVal !== ''
                ? [existingVal]
                : [];
            const nextArr = Array.isArray(fv) ? fv : fv !== undefined && fv !== '' ? [fv] : [];
            outputs[fk] = [...prevArr, ...nextArr];
          } else {
            outputs[fk] = fv;
          }
        }
        if (emptyFields.length > 0) {
          warnings.push(
            `extract step "${step.id}" matched 0 values for field(s): ${emptyFields.join(', ')}`,
          );
        }
        for (const w of extractWarnings) warnings.push(w);
        if (failedRequiredFields.length > 0) {
          steps.push({
            stepId: step.id,
            kind: 'extract',
            ok: false,
            speed: 2,
            note: `required extract failed: ${failedRequiredFields.join(', ')}`,
            elapsedMs: Date.now() - tStep,
          });
          return {
            ok: false,
            status: 'error',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            ...(warnings.length > 0 ? { warnings } : {}),
            error: `Required extract field(s) unsatisfied: ${failedRequiredFields.join(', ')}`,
          };
        }
        steps.push({
          stepId: step.id,
          kind: 'extract',
          ok: true,
          speed: 2,
          note: `keys=[${Object.keys(extracted).join(', ')}]${emptyFields.length > 0 ? ` (empty: ${emptyFields.join(', ')})` : ''}`,
          elapsedMs: Date.now() - tStep,
        });
      }
    }

    return {
      ok: true,
      status: 'ok',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs,
      steps,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: obs.world.url,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
    })();
    return finalizeResult(rawRes);
  } catch (err) {
    return finalizeResult({
      ok: false,
      status: 'error',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs,
      steps,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: page.world?.url || '',
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    traceBuf?.resume?.();
  }
}
