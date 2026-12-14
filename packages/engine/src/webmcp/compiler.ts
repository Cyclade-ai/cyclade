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
import { VALID_WEBMCP_EXTRACT_ROLES } from './anchor-resolver';
import {
  WEBMCP_SCHEMA_URL,
  WEBMCP_SPEC_VERSION,
  computeWebMcpIntegrity,
  isSensitiveFieldLabel,
  sanitizeSecretValue,
  validateWebMcpDocument,
  type SemanticAnchor,
  type WebMcpActStep,
  type WebMcpDismissObstaclesStep,
  type WebMcpExtractFilter,
  type WebMcpExtractSource,
  type WebMcpExtractStep,
  type WebMcpFillFormStep,
  type WebMcpSiteDocument,
  type WebMcpStep,
  type WebMcpToolDefinition,
  type WebMcpToolFastPaths,
} from './schema';

export interface RecordedTraceEntry {
  ts: number;
  kind:
    | 'goto'
    | 'click'
    | 'fill'
    | 'fill_form'
    | 'search'
    | 'press'
    | 'back'
    | 'wait'
    | 'dismiss_obstacle'
    | 'extract'
    | 'webmcp_native';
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
    action?: 'fill' | 'select' | 'toggle';
  }>;
  /** Valeur simple (`fill`, `search`, `select`, `toggle`). */
  value?: string | number | boolean;
  /** Keyboard key pressed (`kind === 'press'`, e.g. `'/'`, `'Enter'`, `'Escape'`). */
  key?: string;
  /** Wait duration in milliseconds (`kind === 'wait'`). */
  durationMs?: number;
  /** Optional alias for `durationMs` (`kind === 'wait'`). */
  ms?: number;
  /** Vrai si Cyclade-1 (`COMMIT_ACTION` / `COMMIT_CTA`) ou soumission irréversible détectée. */
  commit?: boolean;
  /** Preuve observée après l'action (texte / URL / deltas). */
  afterUrl?: string;
  afterTextHint?: string;
  /** Causal telemetry recorded by `browser.ts` (`CrossTimeMagno` / overlay transitions). */
  openedOverlay?: boolean;
  revealedNodesCount?: number;
  unlockedControl?: boolean;
  noOp?: boolean;
  wasBlockingOverlay?: boolean;
  targetInOverlay?: boolean;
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
  private pauseDepth = 0;

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  /** Temporarily suppresses recording (ref-counted — used by `.webmcp` replay so runs never pollute live traces). */
  pause(): void {
    this.pauseDepth++;
  }

  /** Resumes recording after a matching `pause()`. */
  resume(): void {
    if (this.pauseDepth > 0) this.pauseDepth--;
  }

  get isPaused(): boolean {
    return this.pauseDepth > 0;
  }

  record(entry: Omit<RecordedTraceEntry, 'ts' | 'origin'> & { ts?: number; origin?: string }): void {
    if (this.pauseDepth > 0) return;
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
  /** Declarative per-output-key extraction filters (region, excludeRegions, textContains, textPattern, hrefContains, limit, minItems, required). */
  extractFilters?: Record<string, WebMcpExtractFilter>;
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
  stepsPreview?: Array<{ id: string; kind: string; summary: string }>;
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

function foldCmp(s: string): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9€$£¥%+.]+/g, ' ')
    .trim();
}

const MULTI_ROLE_GROUPS = new Set(['ENTITY_METRIC', 'FORM_FIELD', 'PRIMARY_CTA', 'SECONDARY_ACTION']);

const CMP_REJECT_PHRASE_RE =
  /\b(?:continuer\s+sans\s+accepter|continue\s+without\s+accepting|tout\s+refuser|refuser\s+tout|refuser\s+(?:les\s+)?cookies?|reject\s+all|decline\s+all|deny\s+all|only\s+essential|necessary\s+(?:cookies?\s+)?only|essential\s+(?:cookies?\s+)?only|alle\s+ablehnen|rechazar\s+todo|rifiuta\s+tutto|refuser\s+et\s+fermer|continuer\s+sans\s+cookies?)\b/i;

const CMP_CONSENT_PHRASE_RE =
  /\b(?:accept(?:er)?\s+(?:all\s+|tous\s+les\s+)?cookies?|tout\s+accepter|accepter\s+et\s+fermer|accept\s+all|allow\s+all\s+cookies?|i\s+agree\s+to\s+cookies?|manage\s+cookies?|cookie\s+settings?|param[eé]trer\s+les\s+cookies?|fermer\s+la\s+banni[eè]re)\b/i;

const PURE_DISMISS_PHRASE_RE =
  /^(?:fermer|close|dismiss|×|✕|x|non\s+merci|no\s+thanks?|not\s+now|plus\s+tard|skip|passer|ignorer|refuser|reject|decline|got\s+it|compris|j['’]ai\s+compris)$/i;

const PICKER_OR_FORM_CTA_RE =
  /\b(?:confirmer|confirm|valider|validate|rechercher|search|appliquer|apply|choisir|choose|select|submit|envoyer|suivant|next|save|enregistrer|ok)\b/i;

const SHORT_NUMERIC_DAY_RE = /^\d{1,2}$/;
const PRICE_OR_METRIC_RE = /(?:€|\$|£|¥|\b(?:eur|usd|gbp|km|mi|results?|resultats?|avis|reviews?)\b|%)/i;

function classifyObstacleClick(
  entry: RecordedTraceEntry,
  sampleInputs: Record<string, string | number | boolean>,
  lastFilledRaw: string | null,
): { isObstacle: boolean; prefer: 'reject' | 'close' } {
  const anchor = entry.anchor;
  if (!anchor || entry.commit) return { isObstacle: false, prefer: 'reject' };
  if (entry.openedOverlay || anchor.causalEffect === 'OPEN_OVERLAY') return { isObstacle: false, prefer: 'reject' };
  const rh = (anchor.roleHint || '').toLowerCase();
  if (rh === 'option' || rh === 'gridcell' || rh === 'combobox' || rh === 'textbox' || rh === 'searchbox') {
    return { isObstacle: false, prefer: 'reject' };
  }

  const label = (anchor.label || '').trim();
  const fLabel = foldCmp(label);
  if (!fLabel) return { isObstacle: false, prefer: 'reject' };

  // Never misclassify clicks matching a sampleInput or last typed autocomplete query as an obstacle!
  if (lastFilledRaw && lastFilledRaw.trim().length >= 2) {
    const fl = foldCmp(lastFilledRaw);
    if (fl && (fLabel === fl || fLabel.startsWith(fl + ' ') || ` ${fLabel} `.includes(` ${fl} `))) {
      return { isObstacle: false, prefer: 'reject' };
    }
  }
  for (const sv of Object.values(sampleInputs)) {
    const fsv = foldCmp(String(sv));
    if (!fsv) continue;
    if (fLabel === fsv || (fsv.length >= 3 && (fLabel.startsWith(fsv + ' ') || ` ${fLabel} `.includes(` ${fsv} `)))) {
      return { isObstacle: false, prefer: 'reject' };
    }
  }

  if (CMP_REJECT_PHRASE_RE.test(label)) {
    return { isObstacle: true, prefer: 'reject' };
  }
  if (CMP_CONSENT_PHRASE_RE.test(label)) {
    return { isObstacle: true, prefer: 'reject' };
  }
  if (anchor.role40 === 'OBSTACLE_EXIT' && !PICKER_OR_FORM_CTA_RE.test(label)) {
    const prefer: 'reject' | 'close' = /\b(?:refus|reject|declin|deny|sans\s+accepter|without\s+accept)/i.test(label)
      ? 'reject'
      : 'close';
    return { isObstacle: true, prefer };
  }
  if (
    (anchor.causalEffect === 'DISMISS_OVERLAY' || entry.wasBlockingOverlay === true) &&
    PURE_DISMISS_PHRASE_RE.test(label) &&
    !PICKER_OR_FORM_CTA_RE.test(label)
  ) {
    const prefer: 'reject' | 'close' = /\b(?:refus|reject|declin)/i.test(label) ? 'reject' : 'close';
    return { isObstacle: true, prefer };
  }
  return { isObstacle: false, prefer: 'reject' };
}

function matchClickLabelToParam(
  label: string,
  anchor: SemanticAnchor,
  entry: RecordedTraceEntry,
  sampleInputs: Record<string, string | number | boolean>,
  lastFilled: { key: string; rawVal: string; url: string } | null,
  matchedKeys: Set<string>,
): { key: string; matchMode: 'dynamic_option' | 'dynamic_text'; preferFirstMatch: boolean } | null {
  const fLabel = foldCmp(label);
  if (!fLabel) return null;
  const isOverlayOrOption = Boolean(
    entry.targetInOverlay ||
      anchor.zoneHint === 'overlay' ||
      /^(?:option|menuitem|gridcell|listitem)$/i.test(anchor.roleHint || '') ||
      anchor.role40 === 'FILTER_OPTION',
  );

  // 1. Exact folded match against explicit sampleInputs (e.g. popular list click "Lyon" or calendar day "23")
  for (const [k, sampleVal] of Object.entries(sampleInputs)) {
    if (isSensitiveFieldLabel(k)) continue;
    const fsv = foldCmp(String(sampleVal));
    if (!fsv) continue;
    if (fLabel === fsv) {
      matchedKeys.add(k);
      const isShortNum = SHORT_NUMERIC_DAY_RE.test(fsv);
      return {
        key: k,
        matchMode: isShortNum ? 'dynamic_text' : isOverlayOrOption ? 'dynamic_option' : 'dynamic_text',
        preferFirstMatch: isOverlayOrOption || !isShortNum,
      };
    }
  }

  // 2. Autocomplete suggestion immediately following a fill on the same URL (e.g. typed "Paris" -> clicked "Paris Gare de Lyon")
  if (lastFilled && lastFilled.rawVal.trim().length >= 2) {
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
      matchedKeys.add(lastFilled.key);
      return { key: lastFilled.key, matchMode: 'dynamic_option', preferFirstMatch: true };
    }
  }

  // 3. Overlay / option prefix or word match against any non-numeric sampleInput (len >= 3)
  if (isOverlayOrOption) {
    for (const [k, sampleVal] of Object.entries(sampleInputs)) {
      if (isSensitiveFieldLabel(k)) continue;
      const fsv = foldCmp(String(sampleVal));
      if (!fsv) continue;
      if (SHORT_NUMERIC_DAY_RE.test(fsv)) {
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

  return null;
}

function parameterizeUrlTemplate(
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

function collectReferencedInputKeys(node: unknown, out = new Set<string>()): Set<string> {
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

function applyExtractFilterToSource(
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

function parameterizeValue(
  raw: string | number | boolean,
  fieldHint: string,
  sampleInputs: Record<string, string | number | boolean>,
  matchedKeys: Set<string>,
  autoParams?: Map<string, { defaultVal: string | number | boolean; label: string }>,
): { value: string | number | boolean; paramKey?: string } {
  const rawStr = String(raw);
  const rawTrimmedLower = rawStr.trim().toLowerCase();
  // 1. Exact or case-insensitive trimmed match against sampleInputs -> `{{input.<key>}}`
  for (const [k, sampleVal] of Object.entries(sampleInputs)) {
    if (isSensitiveFieldLabel(k)) continue;
    const sv = String(sampleVal);
    if (sv.length > 0 && (rawStr === sv || rawTrimmedLower === sv.trim().toLowerCase())) {
      matchedKeys.add(k);
      return { value: `{{input.${k}}}`, paramKey: k };
    }
  }
  // 2. Purge absolue des secrets littéraux et des placeholders déjà souillés (`[REDACTED]`, `{{secret:*}}`)
  if (typeof raw === 'string') {
    if (rawStr === '[REDACTED]') {
      const alias = slugifyParamKey(fieldHint, 'secret');
      return { value: `{{secret:${alias}}}` };
    }
    if (/^\{\{\s*secret[.:]/.test(rawStr)) {
      return { value: rawStr };
    }
    const sanitized = sanitizeSecretValue(raw, fieldHint);
    if (sanitized !== raw) return { value: sanitized };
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
    return { value: `{{input.${key}}}`, paramKey: key };
  }
  return { value: raw };
}

function inferJsonSchemaType(v: unknown): string {
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  if (typeof v === 'boolean') return 'boolean';
  return 'string';
}

function sameFillTarget(a: SemanticAnchor | undefined, b: SemanticAnchor | undefined): boolean {
  if (!a || !b) return false;
  return (
    foldCmp(a.label) === foldCmp(b.label) &&
    (a.role40 || '') === (b.role40 || '') &&
    (a.stableAttrHint || '') === (b.stableAttrHint || '') &&
    (a.siblingIndex ?? -1) === (b.siblingIndex ?? -1)
  );
}

function summarizeStepPreview(st: WebMcpStep): { id: string; kind: string; summary: string } {
  if (st.kind === 'dismiss_obstacles') {
    return { id: st.id, kind: st.kind, summary: `dismiss_obstacles (prefer=${st.prefer ?? 'reject'}, optional)` };
  }
  if (st.kind === 'wait') {
    return { id: st.id, kind: st.kind, summary: `wait ${st.ms}ms` };
  }
  if (st.kind === 'extract') {
    return { id: st.id, kind: st.kind, summary: `extract [${Object.keys(st.fields).join(', ')}]` };
  }
  if (st.kind === 'fill_form') {
    const flds = st.fields.map((f) => `${f.anchor.label}=${String(f.value)}`).join(', ');
    return { id: st.id, kind: st.kind, summary: `fill_form (${flds})${st.submit ? ' + submit' : ''}` };
  }
  const modeTag = st.anchor?.matchMode && st.anchor.matchMode !== 'semantic' ? ` [${st.anchor.matchMode}]` : '';
  const optTag = st.optional ? ' [optional]' : '';
  const target = st.anchor?.label ? ` "${st.anchor.label}"` : st.value !== undefined ? ` "${String(st.value)}"` : '';
  return { id: st.id, kind: st.kind, summary: `${st.action}${target}${modeTag}${optTag}` };
}

export function compileTraceToWebMcp(
  traceEntries: RecordedTraceEntry[],
  opts: CompileTraceOptions,
): CompileTraceResult {
  if (!opts || typeof opts.name !== 'string' || !opts.name.trim()) {
    throw new Error('compileTraceToWebMcp requires a non-empty `name` option (e.g. "search_catalog").');
  }
  const toolName = normalizeToolName(opts.name);

  // Fail-closed validation of `opts.extractRoles` & inline `outputKeys` role specs (`key:ROLE`)
  const normalizedOutputKeys: string[] = [];
  const effectiveExtractRoles: Record<string, string> = {};
  if (opts.extractRoles) {
    for (const [k, rawRole] of Object.entries(opts.extractRoles)) {
      const role = typeof rawRole === 'string' ? rawRole.trim() : '';
      if (!role || !VALID_WEBMCP_EXTRACT_ROLES.has(role)) {
        throw new Error(
          `Invalid extractRoles["${k}"]: "${String(rawRole)}" is not a valid Cyclade-1 role40 or roleGroup. ` +
            `Valid examples: CARD_LINK, PRICE_VALUE, METRIC_VALUE, RATING_BADGE, HEADING_MAIN, HEADING_SECTION, PROSE_BLOCK, TABLE_CELL, NAV_LINK, INLINE_LINK, ENTITY_METRIC, FORM_FIELD.`,
        );
      }
      effectiveExtractRoles[k] = role;
    }
  }
  if (opts.outputKeys && opts.outputKeys.length > 0) {
    for (const rawKey of opts.outputKeys) {
      const colonIdx = rawKey.indexOf(':');
      if (colonIdx > 0) {
        const k = rawKey.slice(0, colonIdx).trim();
        const roleSpec = rawKey.slice(colonIdx + 1).trim();
        if (k) {
          normalizedOutputKeys.push(k);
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
        const k = rawKey.trim();
        if (k) normalizedOutputKeys.push(k);
      }
    }
  }
  const sampleInputs = opts.sampleInputs ?? {};
  const matchedInputKeys = new Set<string>();
  const autoParams = new Map<string, { defaultVal: string | number | boolean; label: string }>();

  // 1. Causal Session Scoping & Dead-Branch Pruning
  // Retain the sequence starting at the LAST `goto` that has follow-up actions.
  let startIdx = 0;
  for (let i = traceEntries.length - 1; i >= 0; i--) {
    if (traceEntries[i].succeeded && traceEntries[i].kind === 'goto') {
      const hasFollowUp = traceEntries
        .slice(i + 1)
        .some((x) => x.succeeded && x.kind !== 'dismiss_obstacle' && x.kind !== 'goto' && x.kind !== 'back');
      if (hasFollowUp) {
        startIdx = i;
        break;
      }
    }
  }
  const scopedEntries = traceEntries.slice(startIdx);
  let prunedSteps = startIdx;
  const rawValid: RecordedTraceEntry[] = [];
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
    rawValid.push(e);
  }

  // Cancel out exploratory branches undone by `back()` (when returning to the exact prior URL)
  const backPruned: RecordedTraceEntry[] = [];
  for (const e of rawValid) {
    if (e.kind === 'back') {
      const landed = e.afterUrl || e.url;
      let rewindIdx = -1;
      for (let j = backPruned.length - 1; j >= 0; j--) {
        const prev = backPruned[j];
        if (prev.url === landed && prev.afterUrl && prev.afterUrl !== landed) {
          rewindIdx = j;
          break;
        }
      }
      if (rewindIdx >= 0) {
        prunedSteps += backPruned.length - rewindIdx + 1;
        backPruned.splice(rewindIdx);
      } else {
        prunedSteps++;
      }
      continue;
    }
    backPruned.push(e);
  }

  if (backPruned.length === 0) {
    throw new Error('Cannot compile .webmcp: no verified successful actions found in trace.');
  }

  // Scope trace to the primary origin unless explicitly merging multi-origin into an existing site
  const primaryOrigin =
    backPruned.find((e) => e.kind === 'goto' && e.origin && /^https?:\/\//i.test(e.origin))?.origin ||
    backPruned.find((e) => e.origin && /^https?:\/\//i.test(e.origin))?.origin ||
    '';
  const originScopedEntries =
    primaryOrigin && !opts.allowOriginMerge
      ? backPruned.filter((e) => !e.origin || e.origin.toLowerCase() === primaryOrigin.toLowerCase())
      : backPruned;
  const candidateEntries = originScopedEntries.length > 0 ? originScopedEntries : backPruned;
  prunedSteps += backPruned.length - candidateEntries.length;

  // Backward Causal Dependency Analysis:
  // Any click/press that opens an overlay/modal/palette, triggers NODE_REVEALED / STATE_UNLOCKED,
  // targets a disclosure/tab/trigger, OR immediately precedes an overlay/option/revealed target on the same URL
  // is marked CAUSALLY REQUIRED and is NEVER pruned!
  const causallyRequired = new Set<number>();
  for (let i = 0; i < candidateEntries.length; i++) {
    const e = candidateEntries[i];
    if (
      e.openedOverlay === true ||
      (e.revealedNodesCount ?? 0) > 0 ||
      e.unlockedControl === true ||
      e.commit === true ||
      e.anchor?.causalEffect === 'OPEN_OVERLAY' ||
      e.anchor?.causalEffect === 'REVEALS_FIELDS' ||
      e.anchor?.causalEffect === 'UNLOCKS_CONTROLS' ||
      e.anchor?.role40 === 'DISCLOSURE_TOGGLE' ||
      e.anchor?.role40 === 'TAB' ||
      (e.kind === 'press' && Boolean(e.key))
    ) {
      causallyRequired.add(i);
    }
    const targetsOverlay = Boolean(
      e.targetInOverlay ||
        e.anchor?.zoneHint === 'overlay' ||
        e.anchor?.roleHint === 'option' ||
        e.anchor?.roleHint === 'gridcell',
    );
    if (targetsOverlay) {
      for (let j = i - 1; j >= 0; j--) {
        const prev = candidateEntries[j];
        if (prev.kind === 'goto') break;
        if (prev.url && e.url && prev.url !== e.url) break;
        if (prev.kind === 'click' || prev.kind === 'press') {
          causallyRequired.add(j);
          break;
        }
      }
    }
    // Preserve submit/navigation clicks immediately preceding an interstitial/async wait
    if (
      e.kind === 'wait' &&
      ((Number(e.durationMs ?? e.ms) || 0) >= 200 || Boolean(e.afterUrl && e.url && e.afterUrl !== e.url))
    ) {
      for (let j = i - 1; j >= 0; j--) {
        const prev = candidateEntries[j];
        if (prev.kind === 'goto') break;
        if (prev.kind === 'wait') continue;
        if (prev.kind === 'click' || prev.kind === 'press') {
          causallyRequired.add(j);
        }
        break;
      }
    }
  }

  // Filter strictly verified no-op clicks (ONLY when `noOp === true` AND NOT causally required)
  // and collapse consecutive redundant fills on the exact same input control.
  const effectiveEntries: RecordedTraceEntry[] = [];
  for (let i = 0; i < candidateEntries.length; i++) {
    const e = candidateEntries[i];
    if (
      (e.kind === 'click' || e.kind === 'press') &&
      e.noOp === true &&
      !causallyRequired.has(i) &&
      (!e.afterUrl || e.afterUrl === e.url)
    ) {
      prunedSteps++;
      continue;
    }
    const prev = effectiveEntries[effectiveEntries.length - 1];
    if (
      prev &&
      e.kind === 'fill_form' &&
      prev.kind === 'fill_form' &&
      !e.anchor &&
      !prev.anchor &&
      e.formFields?.length === 1 &&
      prev.formFields?.length === 1 &&
      e.url === prev.url &&
      sameFillTarget(prev.formFields[0].anchor, e.formFields[0].anchor)
    ) {
      effectiveEntries[effectiveEntries.length - 1] = e;
      prunedSteps++;
      continue;
    }
    if (
      prev &&
      e.kind === 'fill' &&
      prev.kind === 'fill' &&
      e.url === prev.url &&
      sameFillTarget(prev.anchor, e.anchor)
    ) {
      effectiveEntries[effectiveEntries.length - 1] = e;
      prunedSteps++;
      continue;
    }
    effectiveEntries.push(e);
  }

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

  // Entry URL = first successful `goto` (or first observed URL), parameterized if matching `sampleInputs`
  const firstGoto = effectiveEntries.find((e) => e.kind === 'goto' && e.url);
  const rawEntryUrl = firstGoto?.url || effectiveEntries[0].url;
  const entryUrl = parameterizeUrlTemplate(rawEntryUrl, sampleInputs, matchedInputKeys);

  // 2. Build declarative `.webmcp` steps + detect `fastPaths`, CMP obstacles, dynamic picks & `commit`
  const steps: WebMcpStep[] = [];
  const fastPaths: WebMcpToolFastPaths = { nativeWebMcp: null, amontApi: null };
  let hasCommitGate = false;
  let stepCounter = 1;
  let preferredObstacleMode: 'reject' | 'close' = 'reject';
  let lastFilledParam: { key: string; rawVal: string; url: string } | null = null;

  const willSynthesizeExtract =
    Boolean(opts.outputKeys && opts.outputKeys.length > 0) && !effectiveEntries.some((x) => x.kind === 'extract');

  for (let ei = 0; ei < effectiveEntries.length; ei++) {
    const e = effectiveEntries[ei];
    if (e.kind === 'goto') continue;

    if (e.kind === 'wait') {
      const rawMs = e.durationMs ?? e.ms;
      const numericMs = Number(rawMs);
      if (!Number.isFinite(numericMs) || numericMs < 50) {
        prunedSteps++;
        continue;
      }
      const prevStep = steps[steps.length - 1];
      const hasLaterAction = effectiveEntries
        .slice(ei + 1)
        .some((x) => x.kind !== 'goto' && x.kind !== 'wait');
      const observedRedirect = Boolean(e.afterUrl && e.url && e.afterUrl !== e.url);
      const followsInteraction = Boolean(
        prevStep && prevStep.kind !== 'extract' && prevStep.kind !== 'dismiss_obstacles',
      );
      // Prune trailing waits after extraction or idle waits with no interaction/redirect/extraction target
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
      steps.push({
        id: `step_${stepCounter++}_wait`,
        kind: 'wait',
        ms: boundedMs,
      });
      continue;
    }

    if (e.kind === 'webmcp_native' && e.nativeWebMcpTool) {
      fastPaths.nativeWebMcp = { toolName: e.nativeWebMcpTool.toolName };
      continue;
    }

    if (e.kind === 'press' && e.key) {
      if (e.commit) hasCommitGate = true;
      const isEnter = /^(?:enter|return|numpadenter)$/i.test(e.key.trim());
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
      // Detect CMP / cookie banner / modal obstacle dismiss clicks -> non-fatal `dismiss_obstacles`
      const obsCheck = classifyObstacleClick(e, sampleInputs, lastFilledParam?.rawVal ?? null);
      if (obsCheck.isObstacle) {
        sawObstacle = true;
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

      // Link dynamic autocomplete suggestion clicks / calendar days / popular picks to `{{input.*}}`
      let clickAnchor: SemanticAnchor = { ...e.anchor };
      const dynMatch = matchClickLabelToParam(
        e.anchor.label || '',
        e.anchor,
        e,
        sampleInputs,
        lastFilledParam,
        matchedInputKeys,
      );
      if (dynMatch) {
        const { anchor128: _staleEmbed, ...restAnchor } = clickAnchor;
        void _staleEmbed;
        clickAnchor = {
          ...restAnchor,
          label: `{{input.${dynMatch.key}}}`,
          matchMode: dynMatch.matchMode,
          preferFirstMatch: dynMatch.preferFirstMatch,
          ...(dynMatch.matchMode === 'dynamic_option' && !restAnchor.zoneHint ? { zoneHint: 'overlay' } : {}),
        };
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
      // Clear lastFilledParam after completing an autocomplete selection so it doesn't bleed into unrelated later clicks
      if (dynMatch && lastFilledParam && dynMatch.key === lastFilledParam.key) {
        lastFilledParam = null;
      }
      continue;
    }

    if ((e.kind === 'fill' || e.kind === 'search') && e.anchor) {
      const p = parameterizeValue(
        e.value ?? '',
        e.kind === 'search' ? (e.anchor.label || 'query') : e.anchor.label,
        sampleInputs,
        matchedInputKeys,
        autoParams,
      );
      if (p.paramKey) {
        lastFilledParam = { key: p.paramKey, rawVal: String(e.value ?? ''), url: e.url };
      }
      const step: WebMcpActStep = {
        id: `step_${stepCounter++}_${e.kind}`,
        kind: 'act',
        action: 'fill',
        anchor: e.anchor,
        value: p.value,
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
      const fields = e.formFields.map((f) => {
        const p = parameterizeValue(f.value, f.anchor.label || f.targetKey, sampleInputs, matchedInputKeys, autoParams);
        if (p.paramKey) {
          lastFilledParam = { key: p.paramKey, rawVal: String(f.value ?? ''), url: e.url };
        }
        return {
          anchor: f.anchor,
          value: p.value,
          ...(f.action ? { action: f.action } : {}),
        };
      });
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
        const fFilter = opts.extractFilters?.[k];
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
            applyExtractFilterToSource({ kind: 'semantic', label: k }, fFilter),
          ],
          parseAs: inferredParseAs,
          ...(fFilter?.minItems !== undefined ? { minItems: fFilter.minItems } : {}),
          ...(fFilter?.required !== undefined ? { required: fFilter.required } : {}),
        };
      }
      steps.push({
        id: `step_${stepCounter++}_extract`,
        kind: 'extract',
        fields,
      });
    }
  }

  // Grounded declarative `extract` synthesis when `opts.outputKeys` is provided
  const compileWarnings: string[] = [];
  const PLURAL_COLLECTION_KEY_RE =
    /^(?:items|results|creators|listings|hotels|products|offers|cards|reviews|articles|posts|entries|records|rows|profiles|users|companies|jobs|flights|events|places|matches|tracks|videos|books|stories|deals|creators_list|repos|repositories|trains|trips|routes|tickets|packages|issues|commits|prs|pull_requests|branches|releases|messages|emails|orders|invoices|contacts|tasks|notes|files|channels|comments|locations|stations|tools|skills)$/i;
  const synthesizedArrayKeys = new Set<string>();
  if (normalizedOutputKeys.length > 0 && !steps.some((s) => s.kind === 'extract')) {
    const synthFields: WebMcpExtractStep['fields'] = {};
    const lw = opts.lastWorld ?? null;
    const lwVisible = lw
      ? lw.nodes.filter((nd) => !nd.atom.occluded && !nd.atom.opticallyInvisible && nd.atom.texte.trim().length > 0)
      : [];
    const lwMain = lwVisible.filter(
      (nd) =>
        nd.region8 === 'MAIN_STAGE' ||
        (nd.atom.isMainContent === true && nd.region8 !== 'TOP_BAR' && nd.region8 !== 'BOTTOM_BAR'),
    );
    const lwMainCardCount = lwMain.filter((nd) => nd.role40 === 'CARD_LINK').length;
    const lwTotalCardCount = lwVisible.filter((nd) => nd.role40 === 'CARD_LINK').length;

    // If Cyclade-1 tagged repeating main-content links with a different link role (e.g. INLINE_LINK inside <main><article>),
    // detect the dominant link role40 in MAIN_CONTENT so inferred collection extractors stay 100% grounded!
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
      return bestCount >= 2 ? bestRole : 'CARD_LINK';
    };

    const matchesExactWordInWorld = (key: string): boolean => {
      const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const wordRe = new RegExp(`(?:^|\\b)${esc}(?:\\b|$)`, 'i');
      return lwVisible.some((nd) => wordRe.test(nd.atom.texte) || wordRe.test(lw ? lw.labelOf(nd.idx) : ''));
    };

    for (const k of normalizedOutputKeys) {
      const explicitRole = effectiveExtractRoles[k];
      const fFilter = opts.extractFilters?.[k];
      const hasCollectionFilter = Boolean(fFilter && (fFilter.limit || fFilter.maxItems || fFilter.hrefContains || fFilter.hrefPattern));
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
          ...(!fFilter?.region && !fFilter?.excludeRegions && (explicitRole === 'CARD_LINK' || explicitRole === 'HEADING_MAIN' || explicitRole === 'HEADING_SECTION')
            ? { region: 'MAIN_CONTENT', excludeRegions: ['TOP_BAR', 'BOTTOM_BAR'] }
            : {}),
          all: true,
        };
        synthFields[k] = {
          sources: [
            { kind: 'amont', amontField: k },
            applyExtractFilterToSource(baseSem, fFilter),
          ],
          parseAs: 'array',
          ...(fFilter?.minItems !== undefined ? { minItems: fFilter.minItems } : {}),
          ...(fFilter?.required !== undefined ? { required: fFilter.required } : {}),
        };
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
        const mergedSem = applyExtractFilterToSource(baseSem, fFilter);
        synthFields[k] = {
          sources: [{ kind: 'amont', amontField: k }, mergedSem],
          parseAs: 'array',
          ...(fFilter?.minItems !== undefined ? { minItems: fFilter.minItems } : {}),
          ...(fFilter?.required !== undefined ? { required: fFilter.required } : {}),
        };
        if (lw && lwMain.filter((nd) => nd.role40 === inferredRole).length === 0) {
          compileWarnings.push(
            `Output key "${k}" inferred ${inferredRole} in MAIN_CONTENT, which matched 0 nodes on the current page; verify via webmcp_run or pass extract_roles/extract_filters.`,
          );
        }
      } else {
        const baseSem = applyExtractFilterToSource({ kind: 'semantic', label: k }, fFilter);
        synthFields[k] = {
          sources: [{ kind: 'amont', amontField: k }, baseSem],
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
    steps.push({
      id: `step_${stepCounter++}_extract`,
      kind: 'extract',
      fields: synthFields,
    });
  }

  // 3. Hard Invariant: Emit ONLY genuinely referenced `{{input.*}}` parameters into `inputSchema` (ZERO dead params!)
  const referencedInputs = collectReferencedInputKeys({
    entry: { kind: 'url', url: entryUrl },
    steps,
    fastPaths,
  });

  const inputProperties: Record<string, Record<string, unknown>> = {};
  const requiredInputs: string[] = [];
  for (const [k, v] of Object.entries(sampleInputs)) {
    if (isSensitiveFieldLabel(k)) continue; // Secrets pass through {{secret:alias}}, never plaintext inputSchema
    if (!referencedInputs.has(k)) {
      compileWarnings.push(
        `Unused sampleInput "${k}" did not match any traced input, option click, or URL parameter — omitted from inputSchema.`,
      );
      continue;
    }
    inputProperties[k] = {
      type: inferJsonSchemaType(v),
      description: `Parameter "${k}"`,
    };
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
  // Also include any `{{input.<k>}}` referenced in explicit extractFilters (e.g. textContains: "{{input.query}}")
  for (const k of referencedInputs) {
    if (inputProperties[k] || isSensitiveFieldLabel(k)) continue;
    inputProperties[k] = {
      type: 'string',
      description: `Parameter "${k}"`,
    };
    requiredInputs.push(k);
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
        prefer: preferredObstacleMode,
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
    parameterizedInputs: [...referencedInputs],
    hasCommitGate,
    enrichedExisting,
    stepsPreview: steps.map(summarizeStepPreview),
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
