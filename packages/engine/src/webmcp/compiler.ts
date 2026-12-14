/**
 * Declarative `CausalTraceBuffer -> .webmcp v1` compiler (`docs/WEBMCP_SPEC.md`).
 *
 * Records each verified interaction performed on a `CycladePage` and compiles it into
 * a 100% declarative `.webmcp` v1 skill:
 *   1. Dead-Branch Pruning: strips failed retries and auto-handled cookie banners (`obstacles: { autoDismiss: true }`).
 *   2. Automatic parameterization & secret purging: replaces `sampleInputs` with `{{input.<key>}}` and scrubs passwords into `{{secret:<alias>}}`.
 *   3. Speed 1 fast-path detection (`document.modelContext` native tools or observed read-only JSON GET routes).
 *   4. Commit boundary inference (Cyclade-1 `COMMIT_ACTION` / `COMMIT_CTA` or mutating HTTP requests).
 *   5. Incremental site enrichment (merges new tools into an existing `kind: "site"` document).
 */

import type { CycladeWorld } from '../brain/world';
import {
  WEBMCP_SCHEMA_URL,
  WEBMCP_SPEC_VERSION,
  computeWebMcpIntegrity,
  isSensitiveFieldLabel,
  sanitizeSecretValue,
  validateWebMcpDocument,
  type SemanticAnchor,
  type WebMcpActStep,
  type WebMcpExtractStep,
  type WebMcpFillFormStep,
  type WebMcpSiteDocument,
  type WebMcpStep,
  type WebMcpToolDefinition,
  type WebMcpToolFastPaths,
} from './schema';

export interface RecordedTraceEntry {
  ts: number;
  kind: 'goto' | 'click' | 'fill' | 'fill_form' | 'search' | 'dismiss_obstacle' | 'extract' | 'webmcp_native';
  url: string;
  origin: string;
  succeeded: boolean;
  /** Cible / ancre sémantique enrichie (avec vecteur Cyclade-1 `anchor128`). */
  anchor?: SemanticAnchor;
  /** Champs d'un `fill_form` multi-vagues. */
  formFields?: Array<{
    targetKey: string;
    value: string | number | boolean;
    anchor: SemanticAnchor;
  }>;
  /** Valeur simple (`fill`, `search`, `select`, `toggle`). */
  value?: string | number | boolean;
  /** Vrai si Cyclade-1 (`COMMIT_ACTION` / `COMMIT_CTA`) ou soumission irréversible détectée. */
  commit?: boolean;
  /** Preuve observée après l'action (texte / URL / deltas). */
  afterUrl?: string;
  afterTextHint?: string;
  /** Observed Speed 1 fast-path (W3C `document.modelContext` tool or passive read-only JSON GET endpoint). */
  nativeWebMcpTool?: { toolName: string; args?: Record<string, unknown> };
  amontGetEndpoint?: string;
  extractKeys?: string[];
  extractSample?: Record<string, unknown>;
}

/** Tampon de trace causale par session (enregistre uniquement les faits vérifiés). */
export class CausalTraceBuffer {
  private entries: RecordedTraceEntry[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  record(entry: Omit<RecordedTraceEntry, 'ts' | 'origin'> & { ts?: number; origin?: string }): void {
    let origin = entry.origin || '';
    if (!origin && entry.url) {
      try { origin = new URL(entry.url).origin; } catch { origin = ''; }
    }
    this.entries.push({
      ...entry,
      ts: entry.ts ?? Date.now(),
      origin,
    });
    if (this.entries.length > this.maxEntries) {
      this.entries.splice(0, this.entries.length - this.maxEntries);
    }
  }

  list(): RecordedTraceEntry[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries = [];
  }

  size(): number {
    return this.entries.length;
  }
}

export interface CompileTraceOptions {
  /** Nom canonique de l'outil (`^[a-z0-9_]{1,48}$`, ex. `search_products`, `submit_quote`). */
  name: string;
  /** Titre humain lisible. */
  title?: string;
  /** Description pour les LLM (MCP `tools/list`). */
  description: string;
  /** ID site explicite (sinon dérivé en notation inversée, ex. `fr.secourspopulaire`). */
  siteId?: string;
  /** Valeurs d'exemple passées durant la trace à paramétrer automatiquement en `{{input.<key>}}`. */
  sampleInputs?: Record<string, string | number | boolean>;
  /** Clés de sortie attendues si une étape d'extraction est présente. */
  outputKeys?: string[];
  /** Explicit roleGroup/role40 mapping per output key (e.g. `{ creators: 'CARD_LINK' }`). */
  extractRoles?: Record<string, string>;
  /** Optional last observed `CycladeWorld` to ground inferred `outputKeys` extractors against real page nodes. */
  lastWorld?: CycladeWorld | null;
  /** Si fourni, enrichit ce fichier `kind: "site"` existant au lieu d'en créer un nouveau. */
  existingSite?: WebMcpSiteDocument | null;
  /** Version du modèle neural ayant produit les ancres (`cyclade-1`). */
  modelVersion?: string;
  /** Requiert authentification session utilisateur ? */
  requiresAuth?: boolean;
  /** Explicit opt-in required to overwrite an Ed25519-signed existing `.webmcp` document. */
  allowOverwriteSigned?: boolean;
  /** Explicit opt-in required to merge new foreign origins into an existing `.webmcp` document. */
  allowOriginMerge?: boolean;
}

export interface CompileTraceResult {
  doc: WebMcpSiteDocument;
  tool: WebMcpToolDefinition;
  prunedSteps: number;
  parameterizedInputs: string[];
  hasCommitGate: boolean;
  enrichedExisting: boolean;
  warnings?: string[];
}

export function deriveSiteIdFromOrigin(originOrUrl: string): string {
  try {
    const host = new URL(originOrUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (host === '127.0.0.1' || host === 'localhost') return 'local.dev';
    const parts = host.split('.').filter(Boolean);
    if (parts.length >= 2) {
      return parts.reverse().join('.').replace(/[^a-z0-9._-]/g, '-');
    }
    return host.replace(/[^a-z0-9._-]/g, '-');
  } catch {
    return 'web.site';
  }
}

function trimUnderscores(raw: string): string {
  let s = raw;
  while (s.startsWith('_')) s = s.slice(1);
  while (s.endsWith('_')) s = s.slice(0, -1);
  return s;
}

function normalizeToolName(raw: string): string {
  const clean = trimUnderscores(
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_'),
  ).slice(0, 48);
  return clean || 'web_action';
}

function slugifyParamKey(hint: string, fallback: string): string {
  const clean = trimUnderscores(
    String(hint || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_'),
  ).slice(0, 32);
  return clean.length >= 2 ? clean : fallback;
}

function parameterizeValue(
  raw: string | number | boolean,
  fieldHint: string,
  sampleInputs: Record<string, string | number | boolean>,
  matchedKeys: Set<string>,
  autoParams?: Map<string, { defaultVal: string | number | boolean; label: string }>,
): string | number | boolean {
  const rawStr = String(raw);
  // 1. Correspondance exacte avec un sampleInput → paramétrer en `{{input.<key>}}`
  for (const [k, sampleVal] of Object.entries(sampleInputs)) {
    const sv = String(sampleVal);
    if (sv.length > 0 && rawStr === sv) {
      matchedKeys.add(k);
      return `{{input.${k}}}`;
    }
  }
  // 2. Purge absolue des secrets littéraux et des placeholders déjà souillés (`[REDACTED]`, `{{secret:*}}`)
  if (typeof raw === 'string') {
    if (rawStr === '[REDACTED]') {
      const alias = slugifyParamKey(fieldHint, 'secret');
      return `{{secret:${alias}}}`;
    }
    if (/^\{\{\s*secret[.:]/.test(rawStr)) {
      return rawStr;
    }
    const sanitized = sanitizeSecretValue(raw, fieldHint);
    if (sanitized !== raw) return sanitized;
  }
  // 3. Auto-paramétrage intelligent (lorsqu'aucun `sampleInputs` explicite n'a été passé) :
  //    expose automatiquement chaque champ rempli/cherché en `{{input.<slug>}}` avec sa valeur par défaut !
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
    return `{{input.${key}}}`;
  }
  return raw;
}

function inferJsonSchemaType(v: unknown): string {
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'string';
}

export function compileTraceToWebMcp(
  traceEntries: RecordedTraceEntry[],
  opts: CompileTraceOptions,
): CompileTraceResult {
  if (!opts || typeof opts.name !== 'string' || !opts.name.trim()) {
    throw new Error('compileTraceToWebMcp requires a non-empty `name` option (e.g. "search_catalog").');
  }
  const toolName = normalizeToolName(opts.name);
  const sampleInputs = opts.sampleInputs ?? {};
  const matchedInputKeys = new Set<string>();
  const autoParams = new Map<string, { defaultVal: string | number | boolean; label: string }>();

  // 1. Dead-Branch Pruning : ne garder que les étapes réussies et utiles (ignorer obstacles cookies auto-gérés)
  // If the trace contains multiple entry `goto` calls from earlier exploratory navigation,
  // retain only the sequence starting at the LAST `goto` that has follow-up actions.
  let startIdx = 0;
  for (let i = traceEntries.length - 1; i >= 0; i--) {
    if (traceEntries[i].succeeded && traceEntries[i].kind === 'goto') {
      const hasFollowUp = traceEntries.slice(i + 1).some((x) => x.succeeded && x.kind !== 'dismiss_obstacle' && x.kind !== 'goto');
      if (hasFollowUp) {
        startIdx = i;
        break;
      }
    }
  }
  const scopedEntries = traceEntries.slice(startIdx);
  let prunedSteps = startIdx;
  const validEntries: RecordedTraceEntry[] = [];
  let sawObstacle = false;

  for (const e of scopedEntries) {
    if (!e.succeeded) {
      prunedSteps++;
      continue;
    }
    if (e.kind === 'dismiss_obstacle') {
      sawObstacle = true;
      prunedSteps++;
      continue;
    }
    validEntries.push(e);
  }

  if (validEntries.length === 0) {
    throw new Error('Cannot compile .webmcp: no verified successful actions found in trace.');
  }

  // Scope trace to the primary origin unless explicitly merging multi-origin into an existing site
  const primaryOrigin =
    validEntries.find((e) => e.kind === 'goto' && e.origin && /^https?:\/\//i.test(e.origin))?.origin ||
    validEntries.find((e) => e.origin && /^https?:\/\//i.test(e.origin))?.origin ||
    '';
  const originScopedEntries =
    primaryOrigin && !opts.allowOriginMerge
      ? validEntries.filter((e) => !e.origin || e.origin.toLowerCase() === primaryOrigin.toLowerCase())
      : validEntries;
  const effectiveEntries = originScopedEntries.length > 0 ? originScopedEntries : validEntries;
  prunedSteps += validEntries.length - effectiveEntries.length;

  // Unique origins traversed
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

  // Entry URL = first successful `goto` (or first observed URL)
  const firstGoto = effectiveEntries.find((e) => e.kind === 'goto' && e.url);
  const entryUrl = firstGoto?.url || effectiveEntries[0].url;

  // 2. Build declarative `.webmcp` steps + detect `fastPaths` + `commit`
  const steps: WebMcpStep[] = [];
  const fastPaths: WebMcpToolFastPaths = { nativeWebMcp: null, amontApi: null };
  let hasCommitGate = false;
  let stepCounter = 1;

  for (const e of effectiveEntries) {
    if (e.kind === 'goto') {
      // Le premier goto est le point d'entrée `entry.url` ; on ignore les goto redondants identiques
      if (e.url === entryUrl && steps.length === 0) continue;
      continue;
    }

    if (e.kind === 'webmcp_native' && e.nativeWebMcpTool) {
      fastPaths.nativeWebMcp = { toolName: e.nativeWebMcpTool.toolName };
      continue;
    }

    if (e.kind === 'click' && e.anchor) {
      if (e.commit) hasCommitGate = true;
      const step: WebMcpActStep = {
        id: `step_${stepCounter++}_click`,
        kind: 'act',
        action: 'click',
        anchor: e.anchor,
        ...(e.commit ? { commit: true } : {}),
        ...(e.afterTextHint ? { expect: { textContainsAny: [e.afterTextHint.slice(0, 60)] } } : {}),
      };
      steps.push(step);
      continue;
    }

    if ((e.kind === 'fill' || e.kind === 'search') && e.anchor) {
      const val = parameterizeValue(
        e.value ?? '',
        e.kind === 'search' ? (e.anchor.label || 'query') : e.anchor.label,
        sampleInputs,
        matchedInputKeys,
        autoParams,
      );
      const step: WebMcpActStep = {
        id: `step_${stepCounter++}_${e.kind}`,
        kind: 'act',
        action: 'fill',
        anchor: e.anchor,
        value: val,
      };
      steps.push(step);
      if (e.kind === 'search') {
        steps.push({
          id: `step_${stepCounter++}_submit_search`,
          kind: 'act',
          action: 'press_enter',
          anchor: e.anchor,
        });
      }
      continue;
    }

    if (e.kind === 'fill_form' && e.formFields && e.formFields.length > 0) {
      if (e.commit) hasCommitGate = true;
      const fields = e.formFields.map((f) => ({
        anchor: f.anchor,
        value: parameterizeValue(f.value, f.anchor.label || f.targetKey, sampleInputs, matchedInputKeys, autoParams),
      }));
      const step: WebMcpFillFormStep = {
        id: `step_${stepCounter++}_fill_form`,
        kind: 'fill_form',
        multiWave: true,
        fields,
        ...(e.anchor ? { submit: true, submitAnchor: e.anchor } : {}),
        ...(e.commit ? { commit: true } : {}),
      };
      steps.push(step);
      continue;
    }

    if (e.kind === 'extract') {
      if (e.amontGetEndpoint && !fastPaths.amontApi) {
        fastPaths.amontApi = {
          method: 'GET',
          urlTemplate: e.amontGetEndpoint,
          collectionIndex: 0,
        };
      }
      const keys = opts.outputKeys?.length ? opts.outputKeys : (e.extractKeys?.length ? e.extractKeys : ['items']);
      const fields: WebMcpExtractStep['fields'] = {};
      for (const k of keys) {
        const sampleVal = e.extractSample?.[k];
        const inferredParseAs: 'string' | 'number' | 'boolean' | 'array' | 'object' =
          k === 'items' || Array.isArray(sampleVal)
            ? 'array'
            : typeof sampleVal === 'number'
              ? 'number'
              : typeof sampleVal === 'boolean'
                ? 'boolean'
                : sampleVal && typeof sampleVal === 'object'
                  ? 'object'
                  : 'string';
        fields[k] = {
          sources: [
            { kind: 'amont', amontField: k },
            { kind: 'semantic', label: k },
          ],
          parseAs: inferredParseAs,
        };
      }
      steps.push({
        id: `step_${stepCounter++}_extract`,
        kind: 'extract',
        fields,
      });
    }
  }

  // If `opts.outputKeys` was explicitly requested but no manual `extract` trace entry existed,
  // synthesize a grounded declarative `extract` step (auto-detecting repeating card lists from `lastWorld` or `extractRoles`).
  const compileWarnings: string[] = [];
  const PLURAL_COLLECTION_KEY_RE =
    /^(?:items|results|creators|listings|hotels|products|offers|cards|reviews|articles|posts|entries|records|rows|profiles|users|companies|jobs|flights|events|places|matches|tracks|videos|books|stories|deals|creators_list)$/i;
  const synthesizedArrayKeys = new Set<string>();
  const normalizedOutputKeys: string[] = [];
  const effectiveExtractRoles: Record<string, string> = { ...(opts.extractRoles ?? {}) };
  if (opts.outputKeys && opts.outputKeys.length > 0) {
    for (const rawKey of opts.outputKeys) {
      const colonIdx = rawKey.indexOf(':');
      if (colonIdx > 0) {
        const k = rawKey.slice(0, colonIdx).trim();
        const roleSpec = rawKey.slice(colonIdx + 1).trim();
        if (k) {
          normalizedOutputKeys.push(k);
          if (roleSpec && !effectiveExtractRoles[k]) effectiveExtractRoles[k] = roleSpec;
        }
      } else {
        const k = rawKey.trim();
        if (k) normalizedOutputKeys.push(k);
      }
    }
  }
  if (normalizedOutputKeys.length > 0 && !steps.some((s) => s.kind === 'extract')) {
    const synthFields: WebMcpExtractStep['fields'] = {};
    const lw = opts.lastWorld ?? null;
    const lwVisible = lw ? lw.nodes.filter((nd) => !nd.atom.occluded && !nd.atom.opticallyInvisible && nd.atom.texte.trim().length > 0) : [];
    const lwCardCount = lwVisible.filter((nd) => nd.role40 === 'CARD_LINK').length;

    for (const k of normalizedOutputKeys) {
      const explicitRole = effectiveExtractRoles[k];
      const looksCollection =
        Boolean(explicitRole) ||
        PLURAL_COLLECTION_KEY_RE.test(k) ||
        (k.length >= 4 && k.endsWith('s') && !lwVisible.some((nd) => nd.atom.texte.toLowerCase().includes(k.toLowerCase())));

      if (explicitRole) {
        synthesizedArrayKeys.add(k);
        synthFields[k] = {
          sources: [
            { kind: 'amont', amontField: k },
            { kind: 'semantic', roleGroup: explicitRole, all: true },
          ],
          parseAs: 'array',
        };
      } else if (looksCollection && (lwCardCount >= 2 || PLURAL_COLLECTION_KEY_RE.test(k))) {
        synthesizedArrayKeys.add(k);
        synthFields[k] = {
          sources: [
            { kind: 'amont', amontField: k },
            { kind: 'semantic', roleGroup: 'CARD_LINK', all: true },
          ],
          parseAs: 'array',
        };
      } else {
        synthFields[k] = {
          sources: [
            { kind: 'amont', amontField: k },
            { kind: 'semantic', label: k },
          ],
          parseAs: 'string',
        };
        if (lw && !lwVisible.some((nd) => nd.atom.texte.toLowerCase().includes(k.toLowerCase()) || lw.labelOf(nd.idx).toLowerCase().includes(k.toLowerCase()))) {
          compileWarnings.push(
            `Output key "${k}" did not match any visible label on the current page; pass extract_roles (e.g. { "${k}": "CARD_LINK" }) or refine the extract step if replay returns empty.`,
          );
        }
      }
    }
    steps.push({
      id: `step_${stepCounter++}_extract`,
      kind: 'extract',
      fields: synthFields,
    });
  }

  // 3. Générer `inputSchema` et `outputSchema` JSON Schema 2026
  const inputProperties: Record<string, Record<string, unknown>> = {};
  const requiredInputs: string[] = [];
  for (const [k, v] of Object.entries(sampleInputs)) {
    if (isSensitiveFieldLabel(k)) continue; // Les secrets passent par {{secret:alias}}, jamais par inputSchema en clair
    inputProperties[k] = {
      type: inferJsonSchemaType(v),
      description: `Parameter "${k}"`,
    };
    if (matchedInputKeys.has(k)) requiredInputs.push(k);
  }
  for (const [k, meta] of autoParams.entries()) {
    if (inputProperties[k] || isSensitiveFieldLabel(k)) continue;
    inputProperties[k] = {
      type: inferJsonSchemaType(meta.defaultVal),
      description: meta.label,
      default: meta.defaultVal,
    };
  }

  const inputSchema: Record<string, unknown> = {
    type: 'object',
    properties: inputProperties,
    ...(requiredInputs.length > 0 ? { required: requiredInputs } : {}),
  };

  const extractWithSample = effectiveEntries.find((e) => e.kind === 'extract' && e.extractSample);
  const outputKeys = normalizedOutputKeys.length > 0 ? normalizedOutputKeys : (extractWithSample ? ['items'] : []);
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
              return [k, { type: k === 'items' || synthesizedArrayKeys.has(k) ? 'array' : 'string' }];
            }),
          ),
        }
      : undefined;

  const tool: WebMcpToolDefinition = {
    name: toolName,
    ...(opts.title ? { title: opts.title } : {}),
    description: opts.description.trim() || `Compiled tool ${toolName}`,
    requiresAuth: Boolean(opts.requiresAuth),
    annotations: {
      readOnlyHint:
        !hasCommitGate &&
        steps.every(
          (s) =>
            s.kind === 'extract' ||
            s.kind === 'wait' ||
            s.kind === 'dismiss_obstacles' ||
            (s.kind === 'act' && !s.commit) ||
            (s.kind === 'fill_form' && !s.commit && !s.submit),
        ),
      destructiveHint: hasCommitGate,
      consequentialHint: hasCommitGate,
      idempotentHint: !hasCommitGate,
      openWorldHint: false,
    },
    inputSchema,
    ...(outputSchema ? { outputSchema } : {}),
    fastPaths,
    entry: { kind: 'url', url: entryUrl },
    steps,
  };

  // 4. Enrichir un `site` existant OU créer un nouveau document `kind: "site"`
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
        prefer: opts.existingSite.obstacles?.prefer ?? 'reject',
      },
      tools: [...otherTools, tool],
      compilation: {
        compilerVersion: 'cyclade-1.0',
        modelVersion: opts.modelVersion || 'cyclade-1',
        certifiedByDryRun: false,
        compiledAt: new Date().toISOString(),
      },
    };
  } else {
    const siteId = opts.siteId || deriveSiteIdFromOrigin(origins[0]);
    const hostTitle = (() => {
      try { return new URL(origins[0]).hostname.replace(/^www\./, ''); } catch { return siteId; }
    })();
    doc = {
      $schema: WEBMCP_SCHEMA_URL,
      specVersion: WEBMCP_SPEC_VERSION,
      kind: 'site',
      id: siteId,
      version: '1.0.0',
      title: opts.title || hostTitle,
      origins,
      obstacles: {
        autoDismiss: true,
        prefer: 'reject',
      },
      tools: [tool],
      compilation: {
        compilerVersion: 'cyclade-1.0',
        modelVersion: opts.modelVersion || 'cyclade-1',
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
  void sawObstacle;

  return {
    doc,
    tool,
    prunedSteps,
    parameterizedInputs: [...matchedInputKeys],
    hasCommitGate,
    enrichedExisting,
    ...(compileWarnings.length > 0 ? { warnings: compileWarnings } : {}),
  };
}

/** Alias de compatibilité explicite pour `compileTraceToWebMcp`. */
export const compileCausalTraceToWebMcp = compileTraceToWebMcp;

function bumpPatchVersion(semver: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(semver);
  if (!m) return '1.0.1';
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}
