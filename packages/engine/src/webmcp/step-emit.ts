/**
 * Declarative `.webmcp` v1 step emission and document assembly.
 */

import { foldLabel as foldCmp, normalizeLabel } from '../labels';
import { FORBIDDEN_PROTO_KEYS } from '../security/redact';
import { VALID_WEBMCP_EXTRACT_ROLES } from './anchor-learn';
import { computeWebMcpIntegrity } from './schema-crypto';
import { isLikelyCommitLabel } from '../commit-gate';
import { isSensitiveFieldLabel } from './schema-regex';
import {
  WEBMCP_SCHEMA_URL,
  WEBMCP_SPEC_VERSION,
  type SemanticAnchor,
  type WebMcpActStep,
  type WebMcpDismissObstaclesStep,
  type WebMcpExtractSource,
  type WebMcpExtractStep,
  type WebMcpFillFormStep,
  type WebMcpNavigateStep,
  type WebMcpSiteDocument,
  type WebMcpStep,
  type WebMcpToolDefinition,
  type WebMcpToolFastPaths,
} from './schema-types';
import { validateWebMcpDocument } from './schema-validate';
import {
  MULTI_ROLE_GROUPS,
  SHORT_NUMERIC_DAY_RE,
  applyExtractFilterToSource,
  dropUrlSecrets,
  collectReferencedInputKeys,
  inferJsonSchemaType,
  matchClickLabelToParam,
  parameterizeUrlTemplate,
  parameterizeValue,
  substituteParamInText,
  summarizeStepPreview,
  synthesizeExtractStep,
} from './step-params';
import {
  classifyObstacleClick,
  deriveSiteIdFromOrigin,
  normalizeToolName,
  reduceTraceEntries,
  type CompileTraceOptions,
  type CompileTraceResult,
  type RecordedTraceEntry,
} from './trace-reduce';

function bumpPatchVersion(semver: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(semver);
  if (!m) return '1.0.1';
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

export function compileTraceToWebMcp(
  traceEntries: RecordedTraceEntry[],
  opts: CompileTraceOptions,
): CompileTraceResult {
  if (!opts || typeof opts.name !== 'string' || !opts.name.trim()) {
    throw new Error('compileTraceToWebMcp requires a non-empty `name` option (e.g. "search_catalog").');
  }
  const toolName = normalizeToolName(opts.name);
  if (traceEntries.some((e) => e.requiresFieldCheck)) {
    throw new Error('Cannot compile conditional field edits as unconditional writes. Keep this check in the SDK or MCP.');
  }
  if (traceEntries.some((e) => e.requiresRowCheck)) {
    throw new Error('Cannot compile a row change as an unconditional click. Keep this check in the SDK or MCP.');
  }

  const normalizedOutputKeys: string[] = [];
  const seenOutputKeys = new Set<string>();
  const addOutputKey = (raw: string) => {
    const k = raw.trim();
    if (!k || FORBIDDEN_PROTO_KEYS.has(k) || seenOutputKeys.has(k)) return;
    seenOutputKeys.add(k);
    normalizedOutputKeys.push(k);
  };
  const effectiveExtractRoles: Record<string, string> = {};
  if (opts.extractRoles) {
    for (const [k, rawRole] of Object.entries(opts.extractRoles)) {
      const cleanKey = k.trim();
      if (!cleanKey || FORBIDDEN_PROTO_KEYS.has(cleanKey)) continue;
      const role = typeof rawRole === 'string' ? rawRole.trim() : '';
      if (!role || !VALID_WEBMCP_EXTRACT_ROLES.has(role)) {
        throw new Error(
          `Invalid extractRoles["${k}"]: "${String(rawRole)}" is not a valid Cyclade-1 role40 or roleGroup. ` +
            `Valid examples: CARD_LINK, PRICE_VALUE, METRIC_VALUE, RATING_BADGE, HEADING_MAIN, HEADING_SECTION, PROSE_BLOCK, TABLE_CELL, NAV_LINK, INLINE_LINK, ENTITY_METRIC, FORM_FIELD.`,
        );
      }
      effectiveExtractRoles[cleanKey] = role;
    }
  }
  if (opts.outputKeys && opts.outputKeys.length > 0) {
    for (const rawKey of opts.outputKeys) {
      const colonIdx = rawKey.indexOf(':');
      if (colonIdx > 0) {
        const k = rawKey.slice(0, colonIdx).trim();
        const roleSpec = rawKey.slice(colonIdx + 1).trim();
        if (k) {
          addOutputKey(k);
          if (roleSpec && !effectiveExtractRoles[k]) {
            if (!VALID_WEBMCP_EXTRACT_ROLES.has(roleSpec)) {
              throw new Error(
                `Invalid extract role in outputKeys "${rawKey}": "${roleSpec}" is not a valid Cyclade-1 role40 or roleGroup. ` +
                  `Valid examples: CARD_LINK, PRICE_VALUE, METRIC_VALUE, RATING_BADGE, HEADING_MAIN, HEADING_SECTION, PROSE_BLOCK, TABLE_CELL, NAV_LINK, INLINE_LINK, ENTITY_METRIC, FORM_FIELD.`,
              );
            }
            effectiveExtractRoles[k] = roleSpec;
          }
        }
      } else {
        addOutputKey(rawKey);
      }
    }
  }
  // Derive normalizedOutputKeys from the union `outputKeys ∪ extractRoles ∪ extractFilters`.
  for (const k of Object.keys(effectiveExtractRoles)) addOutputKey(k);
  if (opts.extractFilters) {
    for (const k of Object.keys(opts.extractFilters)) addOutputKey(k);
  }
  const sampleInputs = opts.sampleInputs ?? {};
  const matchedInputKeys = new Set<string>();
  const autoParams = new Map<string, { defaultVal: string | number | boolean; label: string }>();

  const bindRecord = (anchor: SemanticAnchor): SemanticAnchor => {
    const rel = anchor.relativeTo;
    if (!rel?.containsText || rel.containsDynamic) return anchor;
    const checkLabel = rel.relation === 'LABELS_CONTROL' && /^(checkbox|radio)$/.test(anchor.roleHint ?? '');
    const normalize = rel.relation === 'SAME_ROW' || checkLabel ? normalizeLabel : foldCmp;
    const key = normalize(rel.containsText);
    if (!key) return anchor;
    const matches = Object.entries(sampleInputs).filter(
      ([param, value]) => !isSensitiveFieldLabel(param) && normalize(String(value)) === key,
    );
    if (matches.length > 1 && (rel.relation === 'SAME_ROW' || checkLabel)) {
      if (checkLabel) throw new Error('Ambiguous checkbox or radio label. Use one sample input for the label.');
      throw new Error('Ambiguous row reference. Use one sample input for the record identifier.');
    }
    const match = matches[0]?.[0];
    if (checkLabel && !match) return anchor;
    const template = match ? `{{input.${match}}}` : substituteParamInText(rel.containsText, sampleInputs, matchedInputKeys)?.templated;
    if (!template) return anchor;
    if (match) matchedInputKeys.add(match);
    return {
      ...anchor,
      relativeTo: { relation: rel.relation, ...(rel.column ? { column: rel.column } : {}), containsDynamic: template },
    };
  };

  // 1. Causal Session Scoping & Dead-Branch Pruning
  const reduced = reduceTraceEntries(traceEntries, opts.allowOriginMerge);
  const effectiveEntries = reduced.effectiveEntries;
  let prunedSteps = reduced.prunedSteps;

  const traceOrigins = new Set<string>();
  for (const e of effectiveEntries) {
    if (e.origin && /^https?:\/\//i.test(e.origin)) traceOrigins.add(e.origin);
  }
  const originsSet = new Set<string>(traceOrigins);
  if (opts.existingSite) {
    if (opts.existingSite.signature && !opts.allowOverwriteSigned) {
      throw new Error(
        `Refused to modify Ed25519-signed .webmcp document "${opts.existingSite.id}" without allowOverwriteSigned`,
      );
    }
    const existingLower = new Set(opts.existingSite.origins.map((o) => o.toLowerCase()));
    if (!opts.allowOriginMerge) {
      for (const o of traceOrigins) {
        if (!existingLower.has(o.toLowerCase())) {
          throw new Error(
            `Refused to merge foreign origin "${o}" into existing .webmcp document "${opts.existingSite.id}"`,
          );
        }
      }
    }
    for (const o of opts.existingSite.origins) originsSet.add(o);
  }
  const origins = [...originsSet];
  if (origins.length === 0) {
    throw new Error('Cannot compile .webmcp: no valid http(s) origin found.');
  }

  const firstGotoIdx = effectiveEntries.findIndex((e) => e.kind === 'goto' && e.url);
  const rawEntryUrl = (firstGotoIdx >= 0 ? effectiveEntries[firstGotoIdx].url : '') || effectiveEntries[0].url;
  const compileWarnings: string[] = [];
  const entryUrl = dropUrlSecrets(parameterizeUrlTemplate(rawEntryUrl, sampleInputs, matchedInputKeys), compileWarnings);

  // 2. Build declarative `.webmcp` steps + detect `fastPaths`, CMP obstacles, dynamic picks & `commit`
  const steps: WebMcpStep[] = [];
  const fastPaths: WebMcpToolFastPaths = { nativeWebMcp: null, amontApi: null };
  let hasCommitGate = false;
  let stepCounter = 1;
  let preferredObstacleMode: 'reject' | 'close' = 'reject';
  let lastFilledParam: { key: string; rawVal: string; url: string } | null = null;
  const filledNumericParamKeys = new Set<string>();

  const willSynthesizeExtract =
    Boolean(normalizedOutputKeys.length > 0) && !effectiveEntries.some((x) => x.kind === 'extract');

  for (let ei = 0; ei < effectiveEntries.length; ei++) {
    const e = effectiveEntries[ei];
    if (e.kind === 'goto') {
      lastFilledParam = null;
      if (ei === firstGotoIdx || !e.url) continue;
      const prevLanded = ei > 0 ? effectiveEntries[ei - 1].afterUrl || effectiveEntries[ei - 1].url : '';
      if (prevLanded && prevLanded === e.url) {
        prunedSteps++;
        continue;
      }
      const navStep: WebMcpNavigateStep = {
        id: `step_${stepCounter++}_navigate`,
        kind: 'navigate',
        url: dropUrlSecrets(parameterizeUrlTemplate(e.url, sampleInputs, matchedInputKeys), compileWarnings),
      };
      steps.push(navStep);
      continue;
    }

    if (e.kind === 'back') {
      lastFilledParam = null;
      steps.push({ id: `step_${stepCounter++}_back`, kind: 'act', action: 'back' });
      continue;
    }

    if (e.kind === 'upload') {
      prunedSteps++;
      const targetLbl = e.anchor?.label || (typeof e.value === 'string' && e.value) || 'file input';
      const filesHint = Array.isArray(e.uploadFiles) && e.uploadFiles.length > 0 ? ` (${e.uploadFiles.join(', ')})` : '';
      compileWarnings.push(
        `File upload on "${targetLbl}"${filesHint} was omitted from declarative .webmcp (local file uploads remain SDK-only via page.upload() for Zero-Trust security).`,
      );
      continue;
    }

    if (e.kind === 'scroll') {
      const hasLaterAction = effectiveEntries
        .slice(ei + 1)
        .some((x) => x.kind !== 'goto' && x.kind !== 'wait' && x.kind !== 'scroll');
      if (!hasLaterAction && !willSynthesizeExtract) {
        prunedSteps++;
        continue;
      }
      const scrollVal: string | number =
        typeof e.scrollY === 'number' && Number.isFinite(e.scrollY)
          ? Math.round(e.scrollY)
          : e.scrollDirection === 'up' || e.scrollDirection === 'top' || e.scrollDirection === 'bottom'
            ? e.scrollDirection
            : 'down';
      const prevStep = steps[steps.length - 1];
      if (prevStep && prevStep.kind === 'act' && prevStep.action === 'scroll' && prevStep.value === scrollVal) {
        prunedSteps++;
        continue;
      }
      steps.push({ id: `step_${stepCounter++}_scroll`, kind: 'act', action: 'scroll', value: scrollVal });
      continue;
    }

    if (e.kind === 'wait') {
      const rawMs = e.durationMs ?? e.ms;
      const numericMs = Number(rawMs);
      if (!Number.isFinite(numericMs) || numericMs < 50) {
        prunedSteps++;
        continue;
      }
      const prevStep = steps[steps.length - 1];
      const hasLaterAction = effectiveEntries.slice(ei + 1).some((x) => x.kind !== 'goto' && x.kind !== 'wait');
      const observedRedirect = Boolean(e.afterUrl && e.url && e.afterUrl !== e.url);
      const followsInteraction = Boolean(prevStep && prevStep.kind !== 'extract' && prevStep.kind !== 'dismiss_obstacles');
      if (prevStep?.kind === 'extract' && !hasLaterAction) {
        prunedSteps++;
        continue;
      }
      if (!hasLaterAction && !willSynthesizeExtract && !followsInteraction && !observedRedirect) {
        prunedSteps++;
        continue;
      }
      const boundedMs = Math.min(10_000, Math.max(100, Math.round(numericMs)));
      if (prevStep && prevStep.kind === 'wait') {
        prevStep.ms = Math.min(10_000, prevStep.ms + boundedMs);
        prunedSteps++;
        continue;
      }
      steps.push({ id: `step_${stepCounter++}_wait`, kind: 'wait', ms: boundedMs });
      continue;
    }

    if (e.kind === 'webmcp_native' && e.nativeWebMcpTool) {
      if (e.commit) hasCommitGate = true;
      lastFilledParam = null;
      fastPaths.nativeWebMcp = { toolName: e.nativeWebMcpTool.toolName };
      continue;
    }

    if (e.kind === 'press' && e.key) {
      if (e.commit) hasCommitGate = true;
      const isEnter = /^(?:enter|return|numpadenter)$/i.test(e.key.trim());
      if (isEnter || /^(?:esc|escape)$/i.test(e.key.trim())) lastFilledParam = null;
      const step: WebMcpActStep = {
        id: `step_${stepCounter++}_press`,
        kind: 'act',
        action: isEnter ? 'press_enter' : 'press',
        ...(!isEnter ? { value: e.key } : {}),
        ...(e.commit ? { commit: true } : {}),
      };
      steps.push(step);
      continue;
    }

    if (e.kind === 'click' && e.anchor) {
      const obsCheck = classifyObstacleClick(e, sampleInputs, lastFilledParam?.rawVal ?? null);
      if (obsCheck.isObstacle) {
        preferredObstacleMode = obsCheck.prefer;
        const prevStep = steps[steps.length - 1];
        if (prevStep && prevStep.kind === 'dismiss_obstacles') {
          prunedSteps++;
          continue;
        }
        const obsStep: WebMcpDismissObstaclesStep = {
          id: `step_${stepCounter++}_dismiss_obstacles`,
          kind: 'dismiss_obstacles',
          prefer: obsCheck.prefer,
          anchor: e.anchor,
        };
        steps.push(obsStep);
        continue;
      }

      if (e.commit) hasCommitGate = true;

      let clickAnchor = bindRecord(e.anchor);
      const dynMatch = matchClickLabelToParam(
        e.anchor.label || '',
        e.anchor,
        e,
        sampleInputs,
        lastFilledParam,
        matchedInputKeys,
        filledNumericParamKeys,
      );
      if (dynMatch) {
        const { anchor128: _staleEmbed, ...restAnchor } = clickAnchor;
        void _staleEmbed;
        const nextLabel = dynMatch.templateLabel ?? `{{input.${dynMatch.key}}}`;
        const cleanedAliases = Array.isArray(restAnchor.aliases)
          ? restAnchor.aliases.filter((al) => {
              const sv = sampleInputs[dynMatch.key];
              return sv === undefined || !foldCmp(al).includes(foldCmp(String(sv)));
            })
          : undefined;
        clickAnchor = {
          ...restAnchor,
          ...(cleanedAliases && cleanedAliases.length > 0 ? { aliases: cleanedAliases } : { aliases: undefined }),
          label: nextLabel,
          matchMode: dynMatch.matchMode,
          preferFirstMatch: dynMatch.preferFirstMatch,
          ...(dynMatch.matchMode === 'dynamic_option' && !restAnchor.zoneHint ? { zoneHint: 'overlay' } : {}),
        };
        if (clickAnchor.aliases === undefined) delete clickAnchor.aliases;
      }

      const step: WebMcpActStep = {
        id: `step_${stepCounter++}_click`,
        kind: 'act',
        action: 'click',
        anchor: clickAnchor,
        ...(e.commit ? { commit: true } : {}),
        ...(e.afterTextHint ? { expect: { textContainsAny: [e.afterTextHint.slice(0, 60)] } } : {}),
      };
      steps.push(step);
      lastFilledParam = null;
      continue;
    }

    if ((e.kind === 'fill' || e.kind === 'search') && e.anchor) {
      if (e.commit) hasCommitGate = true;
      const p = parameterizeValue(
        e.value ?? '',
        e.kind === 'search' ? e.anchor.label || 'query' : e.anchor.label,
        sampleInputs,
        matchedInputKeys,
        autoParams,
      );
      if (p.paramKey) {
        const rawStr = String(e.value ?? '');
        lastFilledParam = { key: p.paramKey, rawVal: rawStr, url: e.url };
        if (
          SHORT_NUMERIC_DAY_RE.test(foldCmp(rawStr)) &&
          e.anchor.role40 !== 'DATE_TIME_INPUT' &&
          !/date|day|jour|month|mois/i.test(p.paramKey)
        ) {
          filledNumericParamKeys.add(p.paramKey);
        }
      }
      steps.push({
        id: `step_${stepCounter++}_${e.kind}`,
        kind: 'act',
        action: 'fill',
        anchor: bindRecord(e.anchor),
        value: p.value,
        ...(e.commit && e.kind === 'fill' ? { commit: true } : {}),
      });
      if (e.kind === 'search') {
        lastFilledParam = null;
        steps.push({
          id: `step_${stepCounter++}_submit_search`,
          kind: 'act',
          action: 'press_enter',
          anchor: bindRecord(e.anchor),
          ...(e.commit ? { commit: true } : {}),
        });
      }
      continue;
    }

    if (e.kind === 'fill_form' && e.formFields && e.formFields.length > 0) {
      if (e.commit) hasCommitGate = true;
      const fields = e.formFields.map((f) => {
        const p = parameterizeValue(f.value, f.anchor.label || f.targetKey, sampleInputs, matchedInputKeys, autoParams);
        if (p.paramKey) {
          const rawStr = String(f.value ?? '');
          lastFilledParam = { key: p.paramKey, rawVal: rawStr, url: e.url };
          if (
            SHORT_NUMERIC_DAY_RE.test(foldCmp(rawStr)) &&
            f.anchor.role40 !== 'DATE_TIME_INPUT' &&
            !/date|day|jour|month|mois/i.test(p.paramKey)
          ) {
            filledNumericParamKeys.add(p.paramKey);
          }
        }
        return {
          anchor: bindRecord(f.anchor),
          value: p.value,
          ...(f.action ? { action: f.action } : {}),
        };
      });
      if (e.anchor) lastFilledParam = null;
      const step: WebMcpFillFormStep = {
        id: `step_${stepCounter++}_fill_form`,
        kind: 'fill_form',
        multiWave: true,
        fields,
        ...(e.anchor ? { submit: true, submitAnchor: bindRecord(e.anchor) } : {}),
        ...(e.commit ? { commit: true } : {}),
      };
      steps.push(step);
      continue;
    }

    if (e.kind === 'extract') {
      lastFilledParam = null;
      if (e.amontGetEndpoint && !fastPaths.amontApi) {
        fastPaths.amontApi = { method: 'GET', urlTemplate: e.amontGetEndpoint, collectionIndex: 0 };
      }
      const keys = normalizedOutputKeys.length > 0 ? normalizedOutputKeys : e.extractKeys?.length ? e.extractKeys : ['items'];
      const fields: WebMcpExtractStep['fields'] = {};
      for (const k of keys) {
        const sampleVal = e.extractSample?.[k];
        const fFilter = opts.extractFilters?.[k];
        const explicitRole = effectiveExtractRoles[k];
        const isMultiGroup = Boolean(explicitRole && MULTI_ROLE_GROUPS.has(explicitRole));
        const inferredParseAs: 'string' | 'number' | 'boolean' | 'array' | 'object' =
          explicitRole || fFilter?.extract === 'card' || fFilter?.extract === 'entity' || k === 'items' || Array.isArray(sampleVal)
            ? 'array'
            : typeof sampleVal === 'number'
              ? 'number'
              : typeof sampleVal === 'boolean'
                ? 'boolean'
                : sampleVal && typeof sampleVal === 'object'
                  ? 'object'
                  : 'string';
        const baseSem: WebMcpExtractSource = explicitRole
          ? { kind: 'semantic', ...(isMultiGroup ? { roleGroup: explicitRole } : { role40: explicitRole }), all: true }
          : { kind: 'semantic', label: k, ...(inferredParseAs === 'array' ? { all: true } : {}) };
        const semSrc = applyExtractFilterToSource(baseSem, fFilter);
        const preferSemantic = Boolean(explicitRole || (fFilter && Object.keys(fFilter).length > 0));
        fields[k] = {
          sources: preferSemantic ? [semSrc, { kind: 'amont', amontField: k }] : [{ kind: 'amont', amontField: k }, semSrc],
          parseAs: inferredParseAs,
          ...(fFilter?.minItems !== undefined ? { minItems: fFilter.minItems } : {}),
          ...(fFilter?.required !== undefined ? { required: fFilter.required } : {}),
        };
      }
      steps.push({ id: `step_${stepCounter++}_extract`, kind: 'extract', fields });
    }
  }

  let synthesizedArrayKeys = new Set<string>();
  if (normalizedOutputKeys.length > 0 && !steps.some((s) => s.kind === 'extract')) {
    const synth = synthesizeExtractStep(
      normalizedOutputKeys,
      effectiveExtractRoles,
      opts,
      `step_${stepCounter++}_extract`,
      compileWarnings,
    );
    synthesizedArrayKeys = synth.synthesizedArrayKeys;
    steps.push(synth.step);
  }

  // 3. Hard Invariant: Emit ONLY genuinely referenced `{{input.*}}` parameters into `inputSchema`
  const referencedInputs = collectReferencedInputKeys({ entry: { kind: 'url', url: entryUrl }, steps, fastPaths });

  const inputProperties: Record<string, Record<string, unknown>> = {};
  const requiredInputs: string[] = [];
  for (const [k, v] of Object.entries(sampleInputs)) {
    if (isSensitiveFieldLabel(k)) continue;
    if (!referencedInputs.has(k)) {
      compileWarnings.push(
        `Unused sampleInput "${k}" did not match any traced input, option click, or URL parameter — omitted from inputSchema.`,
      );
      continue;
    }
    inputProperties[k] = { type: inferJsonSchemaType(v), description: `Parameter "${k}"` };
    requiredInputs.push(k);
  }
  for (const [k, meta] of autoParams.entries()) {
    if (inputProperties[k] || isSensitiveFieldLabel(k) || !referencedInputs.has(k)) continue;
    inputProperties[k] = {
      type: inferJsonSchemaType(meta.defaultVal),
      description: meta.label,
      default: meta.defaultVal,
    };
  }
  for (const k of referencedInputs) {
    if (inputProperties[k] || isSensitiveFieldLabel(k)) continue;
    inputProperties[k] = { type: 'string', description: `Parameter "${k}"` };
    requiredInputs.push(k);
  }

  const inputSchema: Record<string, unknown> = {
    type: 'object',
    properties: inputProperties,
    ...(requiredInputs.length > 0 ? { required: requiredInputs } : {}),
  };

  const extractWithSample = effectiveEntries.find((e) => e.kind === 'extract' && e.extractSample);
  const outputKeys = normalizedOutputKeys.length > 0 ? normalizedOutputKeys : extractWithSample ? ['items'] : [];
  const outputSchema: Record<string, unknown> | undefined =
    outputKeys.length > 0
      ? {
          type: 'object',
          properties: Object.fromEntries(
            outputKeys.map((k) => {
              if (k === 'items' && extractWithSample?.extractSample) {
                const itemProps = Object.fromEntries(
                  Object.entries(extractWithSample.extractSample)
                    .filter(([, v]) => v !== null && v !== undefined)
                    .slice(0, 16)
                    .map(([ik, iv]) => [ik, { type: inferJsonSchemaType(iv) }]),
                );
                return [k, { type: 'array', items: { type: 'object', properties: itemProps } }];
              }
              return [
                k,
                {
                  type:
                    k === 'items' ||
                    synthesizedArrayKeys.has(k) ||
                    Boolean(effectiveExtractRoles[k]) ||
                    opts.extractFilters?.[k]?.extract === 'card' ||
                    opts.extractFilters?.[k]?.extract === 'entity'
                      ? 'array'
                      : 'string',
                },
              ];
            }),
          ),
        }
      : undefined;

  const READ_ONLY_DISCOVERY_ROLES = new Set([
    'NAV_LINK',
    'CARD_LINK',
    'INLINE_LINK',
    'TAB',
    'BREADCRUMB',
    'PAGINATION',
    'FILTER_GROUP',
    'FILTER_OPTION',
    'DISCLOSURE_TOGGLE',
    'SEARCH_INPUT',
  ]);
  const READ_ONLY_SEARCH_FILTER_BTN_RE =
    /^(?:rechercher|search|chercher|filtrer|filter|trier|sort|find|trouver|voir\s+(?:les?\s+)?r[eé]sultats?|show\s+results?|appliquer(?:\s+les?\s+filtres?)?|apply(?:\s+filters?)?)$/i;
  const isSafeSearchOrDiscoveryAnchor = (anchor?: SemanticAnchor): boolean => {
    if (!anchor) return false;
    const lbl = (anchor.label || '').trim();
    if (lbl && isLikelyCommitLabel(lbl)) return false;
    if (anchor.role40 && READ_ONLY_DISCOVERY_ROLES.has(anchor.role40)) return true;
    return Boolean(lbl && READ_ONLY_SEARCH_FILTER_BTN_RE.test(lbl));
  };
  const isReadOnlyStep = (s: WebMcpStep, idx: number): boolean => {
    if (s.kind === 'extract' || s.kind === 'wait' || s.kind === 'navigate' || s.kind === 'dismiss_obstacles') {
      return true;
    }
    if (s.kind === 'act') {
      if (s.commit) return false;
      if (s.action === 'scroll' || s.action === 'back') return true;
      if (s.action === 'fill') return s.anchor?.role40 === 'SEARCH_INPUT';
      if (s.action === 'press_enter') {
        if (s.anchor?.role40 === 'SEARCH_INPUT') return true;
        // Look back to immediately preceding non-wait step to verify Enter submits a SEARCH_INPUT only.
        for (let k = idx - 1; k >= 0; k--) {
          const prev = steps[k];
          if (prev.kind === 'wait') continue;
          if (prev.kind === 'act' && prev.action === 'fill' && prev.anchor?.role40 === 'SEARCH_INPUT') return true;
          if (
            prev.kind === 'fill_form' &&
            !prev.commit &&
            prev.fields.length > 0 &&
            prev.fields.every((f) => (!f.action || f.action === 'fill') && f.anchor.role40 === 'SEARCH_INPUT')
          ) {
            return true;
          }
          return false;
        }
        return false;
      }
      if (s.action === 'click') return isSafeSearchOrDiscoveryAnchor(s.anchor);
      return false;
    }
    if (s.kind === 'fill_form') {
      if (s.commit || s.fields.length === 0) return false;
      const allSearchFills = s.fields.every(
        (f) => (!f.action || f.action === 'fill') && f.anchor.role40 === 'SEARCH_INPUT',
      );
      if (!allSearchFills) return false;
      if (s.submitAnchor && !isSafeSearchOrDiscoveryAnchor(s.submitAnchor)) return false;
      return true;
    }
    return false;
  };
  const mutatedHttp = effectiveEntries.some((e) => Boolean(e.mutatedHttp));
  const hasNativeWebMcp = Boolean(fastPaths.nativeWebMcp) || effectiveEntries.some((e) => e.kind === 'webmcp_native');
  const readOnly =
    !hasCommitGate &&
    !mutatedHttp &&
    !hasNativeWebMcp &&
    steps.every((s, idx) => isReadOnlyStep(s, idx));
  const tool: WebMcpToolDefinition = {
    name: toolName,
    ...(opts.title ? { title: opts.title } : {}),
    description: opts.description.trim() || `Compiled tool ${toolName}`,
    requiresAuth: Boolean(opts.requiresAuth),
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: hasCommitGate,
      consequentialHint: hasCommitGate,
      idempotentHint: readOnly,
      openWorldHint: false,
    },
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    fastPaths,
    entry: { kind: 'url', url: entryUrl },
    steps,
  };

  // 4. Enrich an existing `site` OR create a new `kind: "site"` document
  let doc: WebMcpSiteDocument;
  let enrichedExisting = false;

  if (opts.existingSite) {
    enrichedExisting = true;
    const otherTools = opts.existingSite.tools.filter((t) => t.name !== tool.name);
    const nextPatch = bumpPatchVersion(opts.existingSite.version);
    const { signature: _staleSig, ...existingUnsigned } = opts.existingSite;
    void _staleSig;
    doc = {
      ...existingUnsigned,
      version: nextPatch,
      origins,
      obstacles: {
        autoDismiss: opts.existingSite.obstacles?.autoDismiss ?? true,
        prefer: opts.existingSite.obstacles?.prefer ?? preferredObstacleMode,
      },
      tools: [...otherTools, tool],
      compilation: {
        compilerVersion: 'cyclade-1.2',
        modelVersion: opts.modelVersion || 'cyclade-1.1',
        certifiedByDryRun: false,
        compiledAt: new Date().toISOString(),
      },
    };
  } else {
    const siteId = opts.siteId || deriveSiteIdFromOrigin(origins[0]);
    const hostTitle = (() => {
      try {
        return new URL(origins[0]).hostname.replace(/^www\./, '');
      } catch {
        return siteId;
      }
    })();
    doc = {
      $schema: WEBMCP_SCHEMA_URL,
      specVersion: WEBMCP_SPEC_VERSION,
      kind: 'site',
      id: siteId,
      version: '1.0.0',
      title: opts.title || hostTitle,
      origins,
      obstacles: { autoDismiss: true, prefer: preferredObstacleMode },
      tools: [tool],
      compilation: {
        compilerVersion: 'cyclade-1.2',
        modelVersion: opts.modelVersion || 'cyclade-1.1',
        certifiedByDryRun: false,
        compiledAt: new Date().toISOString(),
      },
    };
  }

  doc.integrity = computeWebMcpIntegrity(doc);
  const check = validateWebMcpDocument(doc);
  if (!check.valid) {
    throw new Error(`Zero-Trust validator rejected compiled .webmcp document: ${check.errors.join('; ')}`);
  }

  return {
    doc,
    tool,
    prunedSteps,
    parameterizedInputs: [...referencedInputs],
    hasCommitGate,
    enrichedExisting,
    stepsPreview: steps.map(summarizeStepPreview),
    ...(compileWarnings.length > 0 ? { warnings: compileWarnings } : {}),
  };
}

/** Alias de compatibilité explicite pour `compileTraceToWebMcp`. */
export const compileCausalTraceToWebMcp = compileTraceToWebMcp;
