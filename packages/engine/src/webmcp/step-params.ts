/**
 * Declarative `.webmcp` v1 parameterization (`{{input.*}}` / `{{secret:*}}`) and extract synthesis.
 */

import { redactSensitiveUrl } from '@cyclade/cdp-core';
import { foldLabel as foldCmp } from '../labels';
import { isMainContentRegion, matchesRegionName } from '../shared/regions';
import { matchesExtractRoleGroup } from './anchor-learn';
import { isSensitiveFieldLabel, sanitizeSecretValue } from './schema-regex';
import type {
  SemanticAnchor,
  WebMcpExtractFilter,
  WebMcpExtractSource,
  WebMcpExtractStep,
  WebMcpStep,
} from './schema-types';
import { slugifyParamKey, type CompileTraceOptions, type RecordedTraceEntry } from './trace-reduce';

export const MULTI_ROLE_GROUPS = new Set(['ENTITY_METRIC', 'FORM_FIELD', 'PRIMARY_CTA', 'SECONDARY_ACTION']);
export const SHORT_NUMERIC_DAY_RE = /^\d{1,2}$/;
const PRICE_OR_METRIC_RE = /(?:€|\$|£|¥|\b(?:eur|usd|gbp|km|mi|results?|resultats?|avis|reviews?)\b|%)/i;
const PLURAL_COLLECTION_KEY_RE =
  /^(?:items|results|creators|listings|hotels|products|offers|cards|reviews|articles|posts|entries|records|rows|profiles|users|companies|jobs|flights|events|places|matches|tracks|videos|books|stories|deals|creators_list|repos|repositories|trains|trips|routes|tickets|packages|issues|commits|prs|pull_requests|branches|releases|messages|emails|orders|invoices|contacts|tasks|notes|files|channels|comments|locations|stations|tools|skills)$/i;
const PRICE_KEY_RE = /^(?:(?:[a-z0-9]+_)?(?:price|prices|prix|tarif|tarifs|cost|costs|amount|amounts|montant|montants))$/i;
const PLURAL_PRICE_KEY_RE = /^(?:(?:[a-z0-9]+_)?(?:prices|prix|tarifs|costs|amounts|montants))$/i;
const RATING_KEY_RE = /^(?:(?:[a-z0-9]+_)?(?:rating|ratings|note|notes|score|scores|stars|etoiles))$/i;
const PLURAL_RATING_KEY_RE = /^(?:(?:[a-z0-9]+_)?(?:ratings|notes|scores|stars|etoiles))$/i;

export function substituteParamInText(
  rawText: string,
  sampleInputs: Record<string, string | number | boolean>,
  matchedKeys: Set<string>,
): { templated: string; key: string } | null {
  if (!rawText || !rawText.trim()) return null;
  const candidates = Object.entries(sampleInputs)
    .filter(([k]) => !isSensitiveFieldLabel(k))
    .map(([k, v]) => [k, String(v).trim()] as const)
    .filter(([, sv]) => sv.length >= 4 || (sv.length >= 3 && /\d/.test(sv)))
    .sort((a, b) => b[1].length - a[1].length);
  for (const [k, sv] of candidates) {
    const esc = sv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|[\\s#:(\\[/"'])(${esc})(?=$|[\\s.,:)\\]/;"'])`, 'i');
    if (re.test(rawText)) {
      const templated = rawText.replace(re, `$1{{input.${k}}}`);
      if (templated !== rawText) {
        matchedKeys.add(k);
        return { templated, key: k };
      }
    }
  }
  return null;
}

export function matchClickLabelToParam(
  label: string,
  anchor: SemanticAnchor,
  entry: RecordedTraceEntry,
  sampleInputs: Record<string, string | number | boolean>,
  lastFilled: { key: string; rawVal: string; url: string } | null,
  matchedKeys: Set<string>,
  filledNumericKeys?: Set<string>,
): { key: string; matchMode: 'dynamic_option' | 'dynamic_text'; preferFirstMatch: boolean; templateLabel?: string } | null {
  const fLabel = foldCmp(label);
  if (!fLabel) return null;
  const isOverlayOrOption = Boolean(
    entry.targetInOverlay ||
      anchor.zoneHint === 'overlay' ||
      /^(?:option|menuitem|gridcell|listitem)$/i.test(anchor.roleHint || '') ||
      anchor.role40 === 'FILTER_OPTION',
  );
  const isPaginationOrTab = Boolean(
    anchor.role40 === 'PAGINATION' || anchor.role40 === 'BREADCRUMB' || anchor.role40 === 'TAB',
  );
  const isNavOrCommitCta = Boolean(
    entry.commit || anchor.role40 === 'COMMIT_CTA' || anchor.role40 === 'NAV_LINK' || isPaginationOrTab,
  );

  for (const [k, sampleVal] of Object.entries(sampleInputs)) {
    if (isSensitiveFieldLabel(k)) continue;
    const fsv = foldCmp(String(sampleVal));
    if (!fsv) continue;
    if (fLabel === fsv) {
      const isShortNum = SHORT_NUMERIC_DAY_RE.test(fsv);
      if (isShortNum && isPaginationOrTab && filledNumericKeys?.has(k)) continue;
      matchedKeys.add(k);
      return {
        key: k,
        matchMode: isShortNum ? 'dynamic_text' : isOverlayOrOption ? 'dynamic_option' : 'dynamic_text',
        preferFirstMatch: isOverlayOrOption || !isShortNum,
      };
    }
  }

  if (lastFilled && lastFilled.rawVal.trim().length >= 2 && !isNavOrCommitCta) {
    const samePage = !lastFilled.url || !entry.url || lastFilled.url === entry.url;
    const fTyped = foldCmp(lastFilled.rawVal);
    if (
      samePage &&
      fTyped.length >= 2 &&
      (fLabel.startsWith(fTyped + ' ') ||
        fLabel.startsWith(fTyped + '(') ||
        fLabel.startsWith(fTyped + ',') ||
        fLabel.startsWith(fTyped + '-') ||
        ` ${fLabel} `.includes(` ${fTyped} `))
    ) {
      if (!isOverlayOrOption && !fLabel.startsWith(fTyped)) {
        const sub = substituteParamInText(label, { [lastFilled.key]: lastFilled.rawVal }, matchedKeys);
        if (sub) {
          return { key: sub.key, matchMode: 'dynamic_text', preferFirstMatch: false, templateLabel: sub.templated };
        }
      }
      matchedKeys.add(lastFilled.key);
      return { key: lastFilled.key, matchMode: 'dynamic_option', preferFirstMatch: true };
    }
  }

  if (isOverlayOrOption) {
    for (const [k, sampleVal] of Object.entries(sampleInputs)) {
      if (isSensitiveFieldLabel(k)) continue;
      const fsv = foldCmp(String(sampleVal));
      if (!fsv) continue;
      if (SHORT_NUMERIC_DAY_RE.test(fsv)) {
        if (filledNumericKeys?.has(k) || isPaginationOrTab) continue;
        if (!PRICE_OR_METRIC_RE.test(label) && fLabel.length <= 28 && ` ${fLabel} `.includes(` ${fsv} `)) {
          matchedKeys.add(k);
          return { key: k, matchMode: 'dynamic_text', preferFirstMatch: true };
        }
        continue;
      }
      if (
        fsv.length >= 3 &&
        (fLabel.startsWith(fsv + ' ') ||
          fLabel.startsWith(fsv + '(') ||
          fLabel.startsWith(fsv + ',') ||
          ` ${fLabel} `.includes(` ${fsv} `))
      ) {
        matchedKeys.add(k);
        return { key: k, matchMode: 'dynamic_option', preferFirstMatch: true };
      }
    }
  }

  const sub = substituteParamInText(label, sampleInputs, matchedKeys);
  if (sub) {
    return { key: sub.key, matchMode: 'dynamic_text', preferFirstMatch: false, templateLabel: sub.templated };
  }
  return null;
}

export function parameterizeUrlTemplate(
  rawUrl: string,
  sampleInputs: Record<string, string | number | boolean>,
  matchedKeys: Set<string>,
): string {
  if (!rawUrl || Object.keys(sampleInputs).length === 0) return rawUrl;
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  const entries = [...u.searchParams.entries()];
  if (entries.length === 0) return rawUrl;
  let changed = false;
  const qsParts: string[] = [];
  for (const [pk, pv] of entries) {
    let replacedVal: string | null = null;
    for (const [k, sampleVal] of Object.entries(sampleInputs)) {
      if (isSensitiveFieldLabel(k)) continue;
      const sv = String(sampleVal);
      if (sv.length > 0 && pv.toLowerCase() === sv.toLowerCase()) {
        matchedKeys.add(k);
        replacedVal = `{{input.${k}}}`;
        changed = true;
        break;
      }
    }
    qsParts.push(`${encodeURIComponent(pk)}=${replacedVal ?? encodeURIComponent(pv)}`);
  }
  if (!changed) return rawUrl;
  return `${u.origin}${u.pathname}?${qsParts.join('&')}${u.hash}`;
}

/**
 * A compiled skill is a file that people share. Drop the parameters of an address that hold a secret of the
 * recording (`?access_token=…`): they expire, and the replay has its own session.
 */
export function dropUrlSecrets(url: string, warnings: string[]): string {
  const [, base, query = '', hash = ''] = /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(url) ?? [];
  if (base === undefined) return url;
  const hidden = (part: string): boolean => part !== '' && !part.includes('{{') && redactSensitiveUrl(part).includes('[REDACTED');
  const kept = query.split('&').filter((pair) => !hidden(`/?${pair}`));
  const origin = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(base)?.[0] ?? '';
  const host = origin.replace(/\/\/[^@]*@/, '//');
  const path = base.slice(origin.length);
  const cleanPath = hidden(path) ? redactSensitiveUrl(path) : path;
  const cleanHash = hidden(`/${hash}`) ? '' : hash;
  const clean = `${host}${cleanPath}${kept.join('&') ? `?${kept.join('&')}` : ''}${cleanHash}`;
  if (clean === url || clean === url.replace(/\?(?=#|$)/, '')) return url;
  const warning = 'An address of the recording held a secret (token, password or key). It was left out of the skill: the replay needs a page that opens without it.';
  if (!warnings.includes(warning)) warnings.push(warning);
  return clean;
}

export function collectReferencedInputKeys(node: unknown, out = new Set<string>()): Set<string> {
  if (typeof node === 'string') {
    const re = /\{\{\s*input[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(node)) !== null) out.add(m[1]);
  } else if (Array.isArray(node)) {
    for (const x of node) collectReferencedInputKeys(x, out);
  } else if (node && typeof node === 'object') {
    for (const v of Object.values(node as Record<string, unknown>)) collectReferencedInputKeys(v, out);
  }
  return out;
}

export function applyExtractFilterToSource(
  base: WebMcpExtractSource,
  filter: WebMcpExtractFilter | undefined,
): WebMcpExtractSource {
  if (!filter) return base;
  return {
    ...base,
    ...(filter.region !== undefined ? { region: filter.region } : {}),
    ...(filter.excludeRegions !== undefined ? { excludeRegions: filter.excludeRegions } : {}),
    ...(filter.textContains !== undefined ? { textContains: filter.textContains } : {}),
    ...(filter.textPattern !== undefined ? { textPattern: filter.textPattern } : {}),
    ...(filter.excludeTextContains !== undefined
      ? {
          excludeTextContains: Array.isArray(filter.excludeTextContains)
            ? [...filter.excludeTextContains]
            : filter.excludeTextContains,
        }
      : {}),
    ...(filter.hrefContains !== undefined ? { hrefContains: filter.hrefContains } : {}),
    ...(filter.hrefPattern !== undefined ? { hrefPattern: filter.hrefPattern } : {}),
    ...(filter.minTextLength !== undefined ? { minTextLength: filter.minTextLength } : {}),
    ...(filter.limit !== undefined ? { limit: filter.limit } : {}),
    ...(filter.maxItems !== undefined ? { maxItems: filter.maxItems } : {}),
    ...(filter.extract !== undefined ? { extract: filter.extract } : {}),
  };
}

export function parameterizeValue(
  raw: string | number | boolean,
  fieldHint: string,
  sampleInputs: Record<string, string | number | boolean>,
  matchedKeys: Set<string>,
  autoParams?: Map<string, { defaultVal: string | number | boolean; label: string }>,
): { value: string | number | boolean; paramKey?: string } {
  const rawStr = String(raw);
  const rawTrimmedLower = rawStr.trim().toLowerCase();
  for (const [k, sampleVal] of Object.entries(sampleInputs)) {
    if (isSensitiveFieldLabel(k)) continue;
    const sv = String(sampleVal);
    if (sv.length > 0 && (rawStr === sv || rawTrimmedLower === sv.trim().toLowerCase())) {
      matchedKeys.add(k);
      return { value: `{{input.${k}}}`, paramKey: k };
    }
  }
  if (typeof raw === 'string') {
    if (rawStr === '[REDACTED]') {
      const alias = slugifyParamKey(fieldHint, 'secret');
      return { value: `{{secret:${alias}}}` };
    }
    if (/^\{\{\s*secret[.:]/.test(rawStr)) return { value: rawStr };
    const sanitized = sanitizeSecretValue(raw, fieldHint);
    if (sanitized !== raw) return { value: sanitized };
  }
  if (
    autoParams &&
    Object.keys(sampleInputs).length === 0 &&
    !isSensitiveFieldLabel(fieldHint) &&
    rawStr.length > 0 &&
    rawStr !== '[REDACTED]' &&
    !rawStr.startsWith('{{')
  ) {
    let key = slugifyParamKey(fieldHint, 'input_value');
    if (autoParams.has(key)) {
      let n = 2;
      while (autoParams.has(`${key}_${n}`)) n++;
      key = `${key}_${n}`;
    }
    autoParams.set(key, { defaultVal: raw, label: fieldHint || key });
    matchedKeys.add(key);
    return { value: `{{input.${key}}}`, paramKey: key };
  }
  return { value: raw };
}

export function inferJsonSchemaType(v: unknown): string {
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'string';
}

export function summarizeStepPreview(st: WebMcpStep): { id: string; kind: string; summary: string } {
  if (st.kind === 'dismiss_obstacles') {
    return { id: st.id, kind: st.kind, summary: `dismiss_obstacles (prefer=${st.prefer ?? 'reject'}, optional)` };
  }
  if (st.kind === 'navigate') return { id: st.id, kind: st.kind, summary: `navigate "${st.url}"` };
  if (st.kind === 'wait') return { id: st.id, kind: st.kind, summary: `wait ${st.ms}ms` };
  if (st.kind === 'extract') return { id: st.id, kind: st.kind, summary: `extract [${Object.keys(st.fields).join(', ')}]` };
  if (st.kind === 'fill_form') {
    const flds = st.fields.map((f) => `${f.anchor.label}=${String(f.value)}`).join(', ');
    return { id: st.id, kind: st.kind, summary: `fill_form (${flds})${st.submit ? ' + submit' : ''}` };
  }
  const modeTag = st.anchor?.matchMode && st.anchor.matchMode !== 'semantic' ? ` [${st.anchor.matchMode}]` : '';
  const optTag = st.optional ? ' [optional]' : '';
  const target = st.anchor?.label ? ` "${st.anchor.label}"` : st.value !== undefined ? ` "${String(st.value)}"` : '';
  return { id: st.id, kind: st.kind, summary: `${st.action}${target}${modeTag}${optTag}` };
}

export function synthesizeExtractStep(
  normalizedOutputKeys: string[],
  effectiveExtractRoles: Record<string, string>,
  opts: CompileTraceOptions,
  stepId: string,
  compileWarnings: string[],
): { step: WebMcpExtractStep; synthesizedArrayKeys: Set<string> } {
  const synthesizedArrayKeys = new Set<string>();
  const synthFields: WebMcpExtractStep['fields'] = {};
  const lw = opts.lastWorld ?? null;
  const lwVisible = lw
    ? lw.nodes.filter((nd) => !nd.atom.occluded && !nd.atom.opticallyInvisible && nd.atom.texte.trim().length > 0)
    : [];
  const lwMain = lwVisible.filter((nd) => isMainContentRegion(nd));
  const lwMainCardCount = lwMain.filter((nd) => nd.role40 === 'CARD_LINK').length;
  const lwTotalCardCount = lwVisible.filter((nd) => nd.role40 === 'CARD_LINK').length;

  const inferMainCollectionRole = (): string => {
    if (lwMainCardCount >= 1 || lwTotalCardCount >= 1 || !lw) return 'CARD_LINK';
    const linkCounts = new Map<string, number>();
    for (const nd of lwMain) {
      if (!nd.atom.isNativeLink) continue;
      if (nd.role40 === 'PAGINATION' || nd.role40 === 'BREADCRUMB') continue;
      linkCounts.set(nd.role40, (linkCounts.get(nd.role40) ?? 0) + 1);
    }
    let bestRole = 'CARD_LINK';
    let bestCount = 0;
    for (const [r, cnt] of linkCounts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        bestRole = r;
      }
    }
    const lwMainHeadingCount = lwMain.filter((nd) => nd.role40 === 'HEADING_SECTION').length;
    if (lwMainHeadingCount >= 2 && lwMainHeadingCount >= bestCount) {
      return 'HEADING_SECTION';
    }
    return bestCount >= 2 ? bestRole : 'CARD_LINK';
  };

  const countSemanticMatchesInLastWorld = (semSrc: WebMcpExtractSource): number => {
    if (!lw) return -1;
    const allowedRegs =
      semSrc.region !== undefined ? (Array.isArray(semSrc.region) ? semSrc.region : [semSrc.region]) : null;
    const excludedRegs =
      Array.isArray(semSrc.excludeRegions) && semSrc.excludeRegions.length > 0 ? semSrc.excludeRegions : null;
    const staticTextContains =
      semSrc.textContains && !semSrc.textContains.includes('{{') ? semSrc.textContains.trim().toLowerCase() : '';
    const staticHrefContains =
      semSrc.hrefContains && !semSrc.hrefContains.includes('{{') ? semSrc.hrefContains.trim().toLowerCase() : '';
    const staticExcludeTexts: string[] = Array.isArray(semSrc.excludeTextContains)
      ? semSrc.excludeTextContains
          .filter((ex) => !ex.includes('{{'))
          .map((ex) => ex.trim().toLowerCase())
          .filter(Boolean)
      : semSrc.excludeTextContains && !semSrc.excludeTextContains.includes('{{')
        ? [semSrc.excludeTextContains.trim().toLowerCase()].filter(Boolean)
        : [];
    const minLen = semSrc.minTextLength ?? 0;
    let count = 0;
    for (const nd of lwVisible) {
      if (nd.atom.scrollClippedOut) continue;
      if (semSrc.role40 && nd.role40 !== semSrc.role40) continue;
      if (semSrc.roleGroup && !matchesExtractRoleGroup(nd.role40, semSrc.roleGroup)) continue;
      if (allowedRegs && !allowedRegs.some((rg) => matchesRegionName(nd, rg))) continue;
      if (excludedRegs && excludedRegs.some((rg) => matchesRegionName(nd, rg))) continue;
      const txt = nd.atom.texte.trim();
      if (minLen > 0 && txt.length < minLen) continue;
      const lowerT = txt.toLowerCase();
      if (staticTextContains && !lowerT.includes(staticTextContains)) continue;
      if (staticExcludeTexts.length > 0 && staticExcludeTexts.some((ex) => lowerT.includes(ex))) continue;
      const href = (nd.atom.href || '').trim().toLowerCase();
      if (staticHrefContains && !href.includes(staticHrefContains)) continue;
      count++;
    }
    return count;
  };

  const matchesExactWordInWorld = (key: string): boolean => {
    const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordRe = new RegExp(`(?:^|\\b)${esc}(?:\\b|$)`, 'i');
    return lwVisible.some((nd) => wordRe.test(nd.atom.texte) || wordRe.test(lw ? lw.labelOf(nd.idx) : ''));
  };

  for (const k of normalizedOutputKeys) {
    const explicitRole = effectiveExtractRoles[k];
    const fFilter = opts.extractFilters?.[k];
    const hasExplicitFilter = Boolean(fFilter && Object.keys(fFilter).length > 0);
    const hasCollectionFilter = Boolean(
      fFilter &&
        (fFilter.limit ||
          fFilter.maxItems ||
          fFilter.hrefContains ||
          fFilter.hrefPattern ||
          fFilter.extract === 'card' ||
          fFilter.extract === 'entity'),
    );
    const inferredSemanticRole: 'PRICE_VALUE' | 'RATING_BADGE' | undefined = !explicitRole
      ? PRICE_KEY_RE.test(k)
        ? 'PRICE_VALUE'
        : RATING_KEY_RE.test(k)
          ? 'RATING_BADGE'
          : undefined
      : undefined;
    const looksCollection =
      Boolean(explicitRole) ||
      hasCollectionFilter ||
      PLURAL_COLLECTION_KEY_RE.test(k) ||
      (k.length >= 4 && k.endsWith('s') && !matchesExactWordInWorld(k));

    if (explicitRole) {
      synthesizedArrayKeys.add(k);
      const isMultiGroup = MULTI_ROLE_GROUPS.has(explicitRole);
      const baseSem: WebMcpExtractSource = {
        kind: 'semantic',
        ...(isMultiGroup ? { roleGroup: explicitRole } : { role40: explicitRole }),
        ...(!fFilter?.region &&
        !fFilter?.excludeRegions &&
        (explicitRole === 'CARD_LINK' ||
          explicitRole === 'HEADING_MAIN' ||
          explicitRole === 'HEADING_SECTION' ||
          explicitRole === 'PRICE_VALUE' ||
          explicitRole === 'RATING_BADGE')
          ? { region: 'MAIN_CONTENT', excludeRegions: ['TOP_BAR', 'BOTTOM_BAR'] }
          : {}),
        all: true,
      };
      const semSrc = applyExtractFilterToSource(baseSem, fFilter);
      synthFields[k] = {
        // Explicit role -> prioritize semantic before amont
        sources: [semSrc, { kind: 'amont', amontField: k }],
        parseAs: 'array',
        ...(fFilter?.minItems !== undefined ? { minItems: fFilter.minItems } : {}),
        ...(fFilter?.required !== undefined ? { required: fFilter.required } : {}),
      };
      if (lw && countSemanticMatchesInLastWorld(semSrc) === 0) {
        compileWarnings.push(
          `Output key "${k}" requested role ${explicitRole}, which matched 0 visible nodes on the current page; verify via webmcp_run or adjust extract_roles/extract_filters.`,
        );
      }
    } else if (inferredSemanticRole) {
      const isPluralSemanticKey =
        inferredSemanticRole === 'PRICE_VALUE' ? PLURAL_PRICE_KEY_RE.test(k) : PLURAL_RATING_KEY_RE.test(k);
      const lwRoleCount = lw
        ? lwVisible.filter((nd) => nd.role40 === inferredSemanticRole && isMainContentRegion(nd)).length
        : 0;
      const isArray = isPluralSemanticKey || hasCollectionFilter || lwRoleCount >= 2;
      if (isArray) synthesizedArrayKeys.add(k);
      const baseSem: WebMcpExtractSource = {
        kind: 'semantic',
        role40: inferredSemanticRole,
        ...(!fFilter?.region && !fFilter?.excludeRegions
          ? { region: 'MAIN_CONTENT', excludeRegions: ['TOP_BAR', 'BOTTOM_BAR'] }
          : {}),
        ...(isArray ? { all: true } : {}),
      };
      const semSrc = applyExtractFilterToSource(baseSem, fFilter);
      synthFields[k] = {
        sources: hasExplicitFilter ? [semSrc, { kind: 'amont', amontField: k }] : [{ kind: 'amont', amontField: k }, semSrc],
        parseAs: isArray ? 'array' : 'string',
        ...(fFilter?.minItems !== undefined ? { minItems: fFilter.minItems } : {}),
        ...(fFilter?.required !== undefined ? { required: fFilter.required } : {}),
      };
      if (lw && countSemanticMatchesInLastWorld(semSrc) === 0) {
        compileWarnings.push(
          `Output key "${k}" inferred ${inferredSemanticRole}, which matched 0 visible nodes on the current page; verify via webmcp_run or pass extract_roles/extract_filters.`,
        );
      }
    } else if (looksCollection) {
      synthesizedArrayKeys.add(k);
      const inferredRole = inferMainCollectionRole();
      const baseSem: WebMcpExtractSource = {
        kind: 'semantic',
        role40: inferredRole,
        region: 'MAIN_CONTENT',
        excludeRegions: ['TOP_BAR', 'BOTTOM_BAR'],
        all: true,
      };
      const semSrc = applyExtractFilterToSource(baseSem, fFilter);
      synthFields[k] = {
        sources: hasExplicitFilter ? [semSrc, { kind: 'amont', amontField: k }] : [{ kind: 'amont', amontField: k }, semSrc],
        parseAs: 'array',
        ...(fFilter?.minItems !== undefined ? { minItems: fFilter.minItems } : {}),
        ...(fFilter?.required !== undefined ? { required: fFilter.required } : {}),
      };
      if (lw && countSemanticMatchesInLastWorld(semSrc) === 0) {
        compileWarnings.push(
          `Output key "${k}" inferred ${inferredRole} in MAIN_CONTENT, which matched 0 nodes on the current page; verify via webmcp_run or pass extract_roles/extract_filters.`,
        );
      }
    } else {
      const semSrc = applyExtractFilterToSource({ kind: 'semantic', label: k }, fFilter);
      synthFields[k] = {
        sources: hasExplicitFilter ? [semSrc, { kind: 'amont', amontField: k }] : [{ kind: 'amont', amontField: k }, semSrc],
        parseAs: 'string',
        ...(fFilter?.minItems !== undefined ? { minItems: fFilter.minItems } : {}),
        ...(fFilter?.required !== undefined ? { required: fFilter.required } : {}),
      };
      if (lw && !matchesExactWordInWorld(k)) {
        compileWarnings.push(
          `Output key "${k}" did not match any visible label on the current page; pass extract_roles (e.g. { "${k}": "CARD_LINK" }) or refine the extract step if replay returns empty.`,
        );
      }
    }
  }
  return { step: { id: stepId, kind: 'extract', fields: synthFields }, synthesizedArrayKeys };
}
