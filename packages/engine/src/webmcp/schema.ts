/**
 * `.webmcp` v1 — Declarative specification, zero-trust validator, Ed25519 signing, and local registry.
 *
 * Implements the 6 invariants of `docs/WEBMCP_SPEC.md`:
 *   1. 100% declarative, zero executable JavaScript (no `eval`, `new Function`, `<script`, `javascript:`).
 *   2. Zero CSS or XPath selectors (addressed purely via Cyclade-1 `SemanticAnchor` + passive JSON API contracts).
 *   3. Native symmetry with W3C WebMCP (`document.modelContext`) and MCP (`annotations`, JSON Schema).
 *   4. Zero literal secrets in files (strict sanitizer; `{{secret:alias}}` placeholders only).
 *   5. Strict origin confinement (`origins`).
 *   6. Immutability (`sha256` integrity + Ed25519 signature) with separate Vitesse 3 patch overlays (`<id>.patch.json`).
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const WEBMCP_SPEC_VERSION = '1.0' as const;
export const WEBMCP_SCHEMA_URL = 'https://www.cyclade.ai/schemas/webmcp-v1.json' as const;
export const MAX_SITE_STEPS = 100;
export const MAX_FLOW_STEPS = 100;
export const MAX_FOREACH_DEPTH = 3;
export const MAX_FLOW_DYNAMIC_STEPS = 500;

export interface WebMcpAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  /** W3C WebMCP Dec 2026: mandatory Commit Gate boundary for consequential state changes. */
  consequentialHint?: boolean;
  /** W3C WebMCP Dec 2026: marks tool output as untrusted web content requiring isolation. */
  untrustedContentHint?: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface SemanticAnchorRelativeTo {
  relation: 'SAME_ENTITY' | 'LABELS_CONTROL' | 'HEADS_GROUP' | 'CONTROLS_TARGET';
  containsText?: string;
  containsDynamic?: string;
}

/**
 * Ancre Sémantique Cyclade-1 (0 CSS, 0 XPath).
 * Survit aux refontes UI grâce à la combinaison :
 *   - vecteur `anchor128` 128-D L2-normalisé de Cyclade-1,
 *   - classe/rôle fin `role40` Cyclade-1,
 *   - label sémantique + alias + section,
 *   - effet causal `causalEffect` + relation `SAME_ENTITY`.
 */
export interface SemanticAnchor {
  /** Rôle Cyclade-1 (`role40`, ex. `COMMIT_CTA`, `SEARCH_INPUT`, `TEXT_INPUT`, `ACTION_BUTTON`). */
  role40?: string;
  /** Groupe de rôle générique optionnel (`PRIMARY_CTA`, `FORM_FIELD`, `NAV_LINK`, `ENTITY_METRIC`…). */
  roleGroup?: string;
  /** Indice de rôle canonique (`button`, `textbox`, `checkbox`, `radio`, `combobox`, `link`…). */
  roleHint?: string;
  /** Sous-type de saisie (`text`, `email`, `number`, `currency`, `date`, `search`, `password`…). */
  inputKind?: string;
  /** Effet causal attendu (`NAVIGATE`, `MUTATE_IN_PAGE`, `OPEN_OVERLAY`, `DISMISS_OVERLAY`, `COMMIT_ACTION`…). */
  causalEffect?: string;
  /** Libellé humain principal observé. */
  label: string;
  /** Variantes multilingues / synonymes acceptés. */
  aliases?: string[];
  /** Titre de section / groupe parent (arête `HEADS_GROUP` ou `region8`). */
  section?: string;
  /** Indice de région (`nav`, `main`, `left_rail`, `top_bar`, `overlay`, `bottom_bar`). */
  zoneHint?: string;
  /** Relation d'entité dynamique (ex. bouton « PDF » sur la ligne de l'année `{{input.annee}}`). */
  relativeTo?: SemanticAnchorRelativeTo;
  /** Indice d'attribut stable non-bloquant (ex. `autocomplete=email`, `name=q` — jamais hashé). */
  stableAttrHint?: string;
  /** Placeholder text hint for disambiguating sibling form inputs (`"Gare de départ"` vs `"Gare d'arrivée"`). */
  placeholderHint?: string;
  /** Reading-order ordinal (`0`-based) among same-role siblings inside the same container/region (layout-reflow invariant). */
  siblingIndex?: number;
  /** Total count of same-role siblings inside the same container/region when recorded. */
  siblingCount?: number;
  /**
   * Declarative resolution strategy:
   *  - `'semantic'` (default): full `anchor128` + label + role + margin verification.
   *  - `'dynamic_option'`: overlay/listbox-scoped matching for autocomplete suggestions & popovers.
   *  - `'dynamic_text'`: in-page dynamic text pick (e.g. calendar day `"{{input.day}}"` or popular list item).
   */
  matchMode?: 'semantic' | 'dynamic_option' | 'dynamic_text';
  /** When `true` (default for `'dynamic_option'`), deterministically selects the first reading-order match when multiple suggestions match the same query. */
  preferFirstMatch?: boolean;
  /** Empreinte vectorielle Cyclade-1 `anchor128` (128 floats L2-normalisés, arrondis 4 décimales). */
  anchor128?: number[];
  /** Empreinte visuelle d'icône Cyclade-1 `iconAlign256` (256 floats L2-normalisés) pour boutons icône sans texte. */
  iconAlign256?: number[];
}

export interface WebMcpExpectation {
  textContainsAny?: string[];
  urlMatches?: string;
  notScene?: string;
  noValidationErrors?: boolean;
}

export interface WebMcpActStep {
  id: string;
  kind: 'act';
  action: 'click' | 'fill' | 'select' | 'toggle' | 'press_enter' | 'press' | 'scroll' | 'back';
  anchor?: SemanticAnchor;
  value?: string | number | boolean;
  /** When `true`, an absent or unresolved target is safely skipped instead of aborting replay with `needs_heal`. */
  optional?: boolean;
  /** Frontière irréversible (paiement, envoi, suppression) → déclenche Commit Gate matériel. */
  commit?: boolean;
  expect?: WebMcpExpectation;
}

export interface WebMcpFillFormStep {
  id: string;
  kind: 'fill_form';
  multiWave?: boolean;
  fields: Array<{
    value: string | number | boolean;
    anchor: SemanticAnchor;
    /** Optional explicit interaction kind recorded during trace (`fill` vs `select` vs `toggle`). */
    action?: 'fill' | 'select' | 'toggle';
  }>;
  submit?: boolean;
  submitAnchor?: SemanticAnchor;
  commit?: boolean;
  expect?: WebMcpExpectation;
}

export type WebMcpRegionFilter =
  | 'MAIN'
  | 'MAIN_STAGE'
  | 'MAIN_CONTENT'
  | 'TOP_BAR'
  | 'LEFT_RAIL'
  | 'RIGHT_RAIL'
  | 'BOTTOM_BAR'
  | 'OVERLAY'
  | 'POPOVER'
  | 'PANEL';

export type WebMcpExtractAttribute = 'text' | 'href' | 'value' | 'entity';

/** Declarative per-field extraction filter (zero JS, zero CSS/XPath selectors). */
export interface WebMcpExtractFilter {
  /** Allowed Cyclade-1 `region8` region(s); `'MAIN'` and `'MAIN_CONTENT'` alias `'MAIN_STAGE'` / `<main>` content. */
  region?: WebMcpRegionFilter | WebMcpRegionFilter[];
  /** Cyclade-1 `region8` regions to exclude (e.g. `['TOP_BAR', 'BOTTOM_BAR']`). */
  excludeRegions?: WebMcpRegionFilter[];
  /** Case-insensitive substring filter on extracted node text (supports `{{input.*}}`). */
  textContains?: string;
  /** ReDoS-checked bounded regex pattern (max 128 chars) on extracted node text. */
  textPattern?: string;
  /** Case-insensitive substring exclusion(s) on extracted node text (string or array of strings). */
  excludeTextContains?: string | string[];
  /** Case-insensitive substring filter on semantic link `href` (zero CSS). */
  hrefContains?: string;
  /** ReDoS-checked bounded regex pattern (max 128 chars) on semantic link `href`. */
  hrefPattern?: string;
  /** Minimum extracted text length (drops tiny counter/icon tokens). */
  minTextLength?: number;
  /** Maximum number of items returned after deduplication (reading order preserved). */
  limit?: number;
  /** Alias for `limit`. */
  maxItems?: number;
  /** Attribute to extract from matched semantic nodes (`'text'` default; `'entity'` returns `{ text, href?, role40, region8 }`). */
  extract?: WebMcpExtractAttribute;
  /** Minimum expected item count; triggers fidelity warning (or failure when `required: true`). */
  minItems?: number;
  /** When `true`, failing empty or `minItems` checks fails execution (`ok: false`) instead of silent `ok: true`. */
  required?: boolean;
}

export interface WebMcpExtractSource {
  kind: 'amont' | 'semantic' | 'page_meta';
  /** Path inside passive JSON API collections (e.g. `collections[0].items` or a JSON field key). */
  amontField?: string;
  role40?: string;
  roleGroup?: string;
  label?: string;
  /** When `true`, extract all visible matching semantic nodes as an array. */
  all?: boolean;
  metaKey?: 'url' | 'title' | 'scene';
  /** Declarative region filter (zero CSS); `'MAIN'` and `'MAIN_CONTENT'` alias `'MAIN_STAGE'` / `<main>`. */
  region?: WebMcpRegionFilter | WebMcpRegionFilter[];
  /** Declarative excluded regions (e.g. `['TOP_BAR', 'BOTTOM_BAR']`). */
  excludeRegions?: WebMcpRegionFilter[];
  /** Case-insensitive substring filter on extracted text (supports `{{input.*}}`). */
  textContains?: string;
  /** ReDoS-checked bounded regex filter on extracted text (max 128 chars). */
  textPattern?: string;
  /** Case-insensitive substring exclusion(s) on extracted text (string or array of strings). */
  excludeTextContains?: string | string[];
  /** Case-insensitive substring filter on semantic link `href`. */
  hrefContains?: string;
  /** ReDoS-checked bounded regex filter on semantic link `href` (max 128 chars). */
  hrefPattern?: string;
  /** Minimum extracted text length. */
  minTextLength?: number;
  /** Maximum number of items returned (reading order preserved). */
  limit?: number;
  /** Alias for `limit`. */
  maxItems?: number;
  /** What semantic attribute to emit (default `'text'`). */
  extract?: WebMcpExtractAttribute;
}

export interface WebMcpExtractStep {
  id: string;
  kind: 'extract';
  fields: Record<
    string,
    {
      sources: WebMcpExtractSource[];
      parseAs?: 'string' | 'number' | 'boolean' | 'array' | 'object';
      /** Multi-page pagination accumulation strategy (default `'replace'`; `'append'` concatenates arrays across extract steps). */
      merge?: 'replace' | 'append';
      minItems?: number;
      required?: boolean;
    }
  >;
}

export interface WebMcpNavigateStep {
  id: string;
  kind: 'navigate';
  /** Declarative origin-confined URL (supports `{{input.*}}`, forbids `{{secret:*}}`). */
  url: string;
  expect?: WebMcpExpectation;
}

export interface WebMcpWaitStep {
  id: string;
  kind: 'wait';
  ms: number;
}

export interface WebMcpDismissObstaclesStep {
  id: string;
  kind: 'dismiss_obstacles';
  prefer?: 'reject' | 'close';
  /** Optional observed dismiss-button anchor hint (tried non-fatally when an obstacle is present). */
  anchor?: SemanticAnchor;
}

export type WebMcpStep =
  | WebMcpActStep
  | WebMcpFillFormStep
  | WebMcpExtractStep
  | WebMcpNavigateStep
  | WebMcpWaitStep
  | WebMcpDismissObstaclesStep;

export interface WebMcpToolFastPaths {
  /** Native W3C `document.modelContext` tool fast-path (Speed 1, ~150 ms). */
  nativeWebMcp?: {
    toolName: string;
    argMap?: Record<string, string>;
  } | null;
  /** Observed read-only passive JSON GET API route fast-path (Speed 1, ~200 ms). */
  amontApi?: {
    method: 'GET';
    urlTemplate: string;
    collectionIndex?: number;
  } | null;
}

export interface WebMcpToolDefinition {
  name: string;
  title?: string;
  description: string;
  requiresAuth?: boolean;
  annotations: WebMcpAnnotations;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  fastPaths?: WebMcpToolFastPaths;
  entry:
    | { kind: 'url'; url: string }
    | { kind: 'fragment'; fragment: string }
    | { kind: 'current' };
  steps: WebMcpStep[];
}

export interface WebMcpAuthConfig {
  mode: 'none' | 'session';
  loginUrl?: string;
  loggedInCheck?: {
    urlMatches?: string;
    notScene?: string;
  };
}

export interface WebMcpPublisherSignature {
  alg: 'Ed25519';
  publisher?: string;
  keyId?: string;
  signedAt: string;
  sig: string;
}

export interface WebMcpSiteDocument {
  $schema?: string;
  specVersion: typeof WEBMCP_SPEC_VERSION;
  kind: 'site';
  id: string;
  version: string;
  title: string;
  origins: string[];
  obstacles?: {
    autoDismiss?: boolean;
    prefer?: 'reject' | 'close';
  };
  auth?: WebMcpAuthConfig;
  fragments?: Record<string, { steps: WebMcpStep[] }>;
  tools: WebMcpToolDefinition[];
  resources?: Array<{
    uri: string;
    title: string;
    mimeType?: string;
    backedByTool: string;
    defaultArgs?: Record<string, unknown>;
  }>;
  compilation?: {
    compilerVersion: string;
    modelVersion: string;
    certifiedByDryRun?: boolean;
    compiledAt: string;
  };
  integrity?: string;
  signature?: WebMcpPublisherSignature;
}

export interface WebMcpFlowStepBase {
  id: string;
  when?: string;
}

export interface WebMcpFlowCallStep extends WebMcpFlowStepBase {
  kind: 'call';
  call: string;
  args?: Record<string, unknown>;
}

export interface WebMcpFlowFanoutStep extends WebMcpFlowStepBase {
  kind: 'fanout';
  maxConcurrency?: number;
  continueOnError?: boolean;
  branches: Record<string, { call: string; args?: Record<string, unknown> }>;
}

export interface WebMcpFlowTransformStep extends WebMcpFlowStepBase {
  kind: 'transform';
  expr: string;
}

export interface WebMcpFlowGateStep extends WebMcpFlowStepBase {
  kind: 'gate';
  summary: string;
  previewExpr?: string;
  /** Schema alias for `previewExpr`. */
  preview?: string;
}

export interface WebMcpFlowForEachStep extends WebMcpFlowStepBase {
  kind: 'forEach';
  over: string;
  as?: string;
  maxItems?: number;
  steps?: WebMcpFlowStep[];
  /** Legacy alias for `steps` (retained for backward compatibility). */
  do?: WebMcpFlowStep[];
}

export type WebMcpFlowStep =
  | WebMcpFlowCallStep
  | WebMcpFlowFanoutStep
  | WebMcpFlowTransformStep
  | WebMcpFlowGateStep
  | WebMcpFlowForEachStep;

export interface WebMcpFlowDocument {
  $schema?: string;
  specVersion?: typeof WEBMCP_SPEC_VERSION;
  webmcpVersion?: typeof WEBMCP_SPEC_VERSION;
  kind: 'flow';
  id: string;
  version: string;
  name: string;
  title?: string;
  description: string;
  annotations?: WebMcpAnnotations;
  uses?: Record<string, { id: string; version?: string }>;
  bundledSites?: Record<string, WebMcpSiteDocument>;
  permissions?: {
    dataFlow?: Array<{ from: string; to: string; fields: string[] }>;
    allowCommit?: boolean;
  };
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  steps: WebMcpFlowStep[];
  outputs?: Record<string, string>;
  integrity?: string;
  signature?: WebMcpPublisherSignature;
}

export type WebMcpDocument = WebMcpSiteDocument | WebMcpFlowDocument;

/** Patch overlay local (Vitesse 3) : ne modifie jamais le `.webmcp` original ni sa signature. */
export interface WebMcpPatchOverlay {
  targetId: string;
  targetIntegrity?: string;
  updatedAt: string;
  /** Remplacements d'ancres sémantiques indexés par `<toolName>:<stepId>` (ou `<toolName>:<stepId>:<fieldIdx>`). */
  anchorPatches: Record<string, Partial<SemanticAnchor>>;
  /** Optional Ed25519 signature required when executing under pinned `trustedPublicKeys`. */
  signature?: WebMcpPublisherSignature;
}

// ── Validateur Zero-Trust & Sanitizer de secrets ───────────────────────────

const FORBIDDEN_KEYS = new Set([
  'selector',
  'cssSelector',
  'css_selector',
  'xpath',
  'xPath',
  'script',
  'js',
  'javascript',
  'code',
  'eval',
  'fn',
  'handler',
  '__proto__',
  'prototype',
  'constructor',
]);

const FORBIDDEN_CODE_PATTERNS: RegExp[] = [
  /\bjavascript\s*:/i,
  /<\s*script\b/i,
  /\beval\s*\(/i,
  /\bnew\s+Function\s*\(/i,
  /\bdocument\.querySelector/i,
  /\bwindow\.location\s*=/i,
];

const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'openai/anthropic_api_key', re: /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: 'stripe_secret_key', re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/ },
  { name: 'stripe_webhook_secret', re: /\bwhsec_[A-Za-z0-9]{20,}\b/ },
  { name: 'github_token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: 'gitlab_token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'npm_token', re: /\bnpm_[A-Za-z0-9]{30,}\b/ },
  { name: 'slack_token', re: /\bxox[baprs]-[A-Za-z0-9-]{14,}\b/ },
  { name: 'aws_access_key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'sendgrid_api_key', re: /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/ },
  { name: 'bearer_jwt', re: /\bBearer\s+[A-Za-z0-9._-]{24,}\b/i },
  { name: 'jwt_raw', re: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/ },
  { name: 'private_key_pem', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'payment_card_pan', re: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2})[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{3,4}\b/ },
];

const SECRET_FIELD_HINT_RE = /(?:password|mot[_\s-]?de[_\s-]?passe|passwd|secret|api[_\s-]?key|token|cvv|cvc|card[_\s-]?number|iban|ssn)/i;

export function detectLiteralSecret(value: string): string | null {
  if (!value) return null;
  // Strip legitimate `{{secret:...}}` / `{{input....}}` placeholders BEFORE scanning so co-locating
  // a placeholder with a literal secret (`"{{secret:ok}} sk-ant-..."`) can NEVER bypass detection!
  const stripped = value.replace(/\{\{\s*(?:secret|input)[.:][a-zA-Z0-9_.-]+\s*\}\}/g, ' ').trim();
  if (!stripped) return null;
  for (const pat of SECRET_PATTERNS) {
    if (pat.re.test(stripped)) return pat.name;
  }
  return null;
}

export function isSensitiveFieldLabel(label: string): boolean {
  return SECRET_FIELD_HINT_RE.test(label || '');
}

export function sanitizeSecretValue(value: string, fieldHint = ''): string {
  const hit = detectLiteralSecret(value);
  if (hit) {
    const alias = (fieldHint || hit).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_|_$/g, '') || 'secret';
    return `{{secret:${alias}}}`;
  }
  if (fieldHint && isSensitiveFieldLabel(fieldHint) && value.trim().length > 0 && !value.startsWith('{{')) {
    const alias = fieldHint.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_|_$/g, '') || 'credential';
    return `{{secret:${alias}}}`;
  }
  return value;
}

export function computeWebMcpIntegrity(doc: WebMcpDocument): string {
  const clone = { ...doc } as Record<string, unknown>;
  delete clone.integrity;
  delete clone.signature;
  const canonical = stableStringify(clone);
  return 'sha256:' + crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** Génère une paire de clés Ed25519 (PEM) pour signer et publier des `.webmcp` (0 dépendance). */
export function generateWebMcpKeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

function normalizePemInput(pem: string): string {
  return typeof pem === 'string' && pem.charCodeAt(0) === 0xfeff ? pem.slice(1) : pem;
}

/** Signe cryptographiquement (Ed25519 + SHA-256) un document `.webmcp` avant publication dans un registre/marketplace. */
export function signWebMcpDocument<T extends WebMcpDocument>(
  doc: T,
  privateKeyPem: string,
  meta?: string | { publisher?: string; keyId?: string },
): T {
  const normMeta = typeof meta === 'string' ? { publisher: meta } : meta;
  const integrity = computeWebMcpIntegrity(doc);
  const signedAt = new Date().toISOString();
  const payload = stableStringify({
    id: doc.id,
    version: doc.version,
    integrity,
    publisher: normMeta?.publisher ?? '',
    keyId: normMeta?.keyId ?? '',
    signedAt,
  });
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), normalizePemInput(privateKeyPem)).toString('base64');
  return {
    ...doc,
    integrity,
    signature: {
      alg: 'Ed25519',
      ...(normMeta?.publisher ? { publisher: normMeta.publisher } : {}),
      ...(normMeta?.keyId ? { keyId: normMeta.keyId } : {}),
      signedAt,
      sig,
    },
  };
}

/** Vérifie l'intégrité SHA-256 ET la signature éditeur Ed25519 d'un document `.webmcp`. */
export function verifyWebMcpSignature(
  doc: WebMcpDocument,
  publicKeyPem: string,
): { valid: boolean; integrityOk: boolean; signatureOk: boolean; publisher?: string; reason?: string } {
  const expectedIntegrity = computeWebMcpIntegrity(doc);
  const integrityOk = doc.integrity === expectedIntegrity;
  if (!integrityOk) {
    return { valid: false, integrityOk: false, signatureOk: false, reason: 'integrity_mismatch' };
  }
  const s = doc.signature;
  if (!s || s.alg !== 'Ed25519' || !s.sig) {
    return { valid: false, integrityOk: true, signatureOk: false, reason: 'missing_signature' };
  }
  try {
    const payload = stableStringify({
      id: doc.id,
      version: doc.version,
      integrity: expectedIntegrity,
      publisher: s.publisher ?? '',
      keyId: s.keyId ?? '',
      signedAt: s.signedAt,
    });
    const ok = crypto.verify(
      null,
      Buffer.from(payload, 'utf8'),
      normalizePemInput(publicKeyPem),
      Buffer.from(s.sig, 'base64'),
    );
    return {
      valid: ok,
      integrityOk: true,
      signatureOk: ok,
      ...(s.publisher ? { publisher: s.publisher } : {}),
      ...(!ok ? { reason: 'invalid_signature' } : {}),
    };
  } catch (err) {
    return {
      valid: false,
      integrityOk: true,
      signatureOk: false,
      reason: err instanceof Error ? err.message : 'verify_error',
    };
  }
}

/** Signs a Vitesse 3 `.patch.json` overlay with Ed25519 so pinned-key hosts can safely accept audited overlays. */
export function signWebMcpPatchOverlay(
  overlay: WebMcpPatchOverlay,
  privateKeyPem: string,
  meta?: string | { publisher?: string; keyId?: string },
): WebMcpPatchOverlay {
  const normMeta = typeof meta === 'string' ? { publisher: meta } : meta;
  const signedAt = new Date().toISOString();
  const payload = stableStringify({
    targetId: overlay.targetId,
    targetIntegrity: overlay.targetIntegrity ?? '',
    anchorPatches: overlay.anchorPatches,
    publisher: normMeta?.publisher ?? '',
    keyId: normMeta?.keyId ?? '',
    signedAt,
  });
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), normalizePemInput(privateKeyPem)).toString('base64');
  return {
    ...overlay,
    signature: {
      alg: 'Ed25519',
      ...(normMeta?.publisher ? { publisher: normMeta.publisher } : {}),
      ...(normMeta?.keyId ? { keyId: normMeta.keyId } : {}),
      signedAt,
      sig,
    },
  };
}

/** Verifies an Ed25519 signature on a Vitesse 3 `.patch.json` overlay. */
export function verifyWebMcpPatchOverlay(
  overlay: WebMcpPatchOverlay,
  publicKeyPem: string,
): { valid: boolean; publisher?: string; reason?: string } {
  const s = overlay?.signature;
  if (!s || s.alg !== 'Ed25519' || !s.sig) {
    return { valid: false, reason: 'missing_overlay_signature' };
  }
  try {
    const payload = stableStringify({
      targetId: overlay.targetId,
      targetIntegrity: overlay.targetIntegrity ?? '',
      anchorPatches: overlay.anchorPatches,
      publisher: s.publisher ?? '',
      keyId: s.keyId ?? '',
      signedAt: s.signedAt,
    });
    const ok = crypto.verify(
      null,
      Buffer.from(payload, 'utf8'),
      normalizePemInput(publicKeyPem),
      Buffer.from(s.sig, 'base64'),
    );
    return {
      valid: ok,
      ...(s.publisher ? { publisher: s.publisher } : {}),
      ...(!ok ? { reason: 'invalid_overlay_signature' } : {}),
    };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : 'verify_overlay_error' };
  }
}

function stableStringify(val: unknown): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map((v) => stableStringify(v)).join(',') + ']';
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

export const VALID_WEBMCP_REGIONS = new Set<WebMcpRegionFilter>([
  'MAIN',
  'MAIN_STAGE',
  'MAIN_CONTENT',
  'TOP_BAR',
  'LEFT_RAIL',
  'RIGHT_RAIL',
  'BOTTOM_BAR',
  'OVERLAY',
  'POPOVER',
  'PANEL',
]);

const VALID_WEBMCP_REGIONS_LIST = [...VALID_WEBMCP_REGIONS].join(', ');

const VALID_ANCHOR_MATCH_MODES = new Set(['semantic', 'dynamic_option', 'dynamic_text']);
const VALID_EXTRACT_ATTRS = new Set(['text', 'href', 'value', 'entity']);
const SAFE_SITE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,80}$/;
const WINDOWS_RESERVED_DEVICE_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const SAFE_PATCH_KEY_RE = /^[a-z0-9_]{1,48}:[a-zA-Z0-9_.-]{1,64}(?::(?:\d{1,3}|submit))?$/;
const MAX_DECLARATIVE_REGEX_REPEAT = 32;

export function isValidSiteId(raw: unknown): boolean {
  return (
    typeof raw === 'string' &&
    SAFE_SITE_ID_RE.test(raw) &&
    !raw.includes('..') &&
    !raw.endsWith('.') &&
    !WINDOWS_RESERVED_DEVICE_RE.test(raw)
  );
}

/** Validates an exact HTTP(S) origin string (`http://erp:8080`, `https://intranet.corp.local`, `http://10.0.1.5:8080`, `http://[fd00::1]:8080`), rejecting credentials, paths, queries, fragments, backslashes, and invalid URLs. */
export function isValidOriginString(raw: unknown): boolean {
  if (typeof raw !== 'string' || !/^https?:\/\/[^/\s@?#\\]+$/i.test(raw) || raw.endsWith('/')) {
    return false;
  }
  try {
    const u = new URL(raw);
    return (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      Boolean(u.hostname) &&
      !u.username &&
      !u.password &&
      !u.search &&
      !u.hash &&
      u.pathname === '/'
    );
  } catch {
    return false;
  }
}

/**
 * Strict linear-time validator for declarative regexes (`textPattern`, `hrefPattern`, `urlMatches`).
 * Guarantees bounded linear matching (ReDoS-immune):
 *   - max 128 chars, valid JS RegExp syntax;
 *   - zero lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`), zero named groups/backrefs (`(?<`, `\k`, `\1..\9`),
 *     zero hex/unicode/control/null escapes (`\x`, `\u`, `\c`, `\0`);
 *   - zero nested quantifiers (including `?` / `{0,1}` inside quantified groups) and zero quantified/optional alternations;
 *   - at most 1 non-optional alternation group per branch, ONLY when that branch has 0 variable/repeating quantifiers;
 *   - bounded `{m,n}` capped at `<= 32`, with `?` and variable `{m,n}` (`max > min`) counted against the per-branch budget (`<= 3`);
 *   - complementary char classes (`[\s\S]`, `[\d\D]`, `[\w\W]`, `[^]`) treated as wildcards (max 1 per branch);
 *   - tracks ALL active preceding quantifiers across nullable atoms (`*`, `?`, `{0,n}`): every pair must be
 *     provably disjoint (`\d+\s*`) or separated by a top-level mandatory literal character provably disjoint from both.
 */
export function validateSafeDeclarativeRegex(pattern: string): { valid: boolean; reason?: string } {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    return { valid: false, reason: 'regex pattern must be a non-empty string' };
  }
  if (pattern.length > 128) {
    return { valid: false, reason: `regex pattern length (${pattern.length}) exceeds max 128 chars` };
  }
  type AtomDesc =
    | { kind: 'none' }
    | { kind: 'dot' }
    | { kind: 'digit' }
    | { kind: 'space' }
    | { kind: 'word' }
    | { kind: 'literal'; ch: string }
    | { kind: 'charclass'; raw: string; re: RegExp | null }
    | { kind: 'group' };

  const SAFE_ESCAPED_PUNCT_RE = /^[-/\\^$*+?.()|[\]{}:,;=!@#%&~_`"'<> ]$/;

  const atomMatchesChar = (atom: AtomDesc, ch: string): boolean => {
    switch (atom.kind) {
      case 'none':
        return false;
      case 'dot':
      case 'group':
        return true;
      case 'digit':
        return ch >= '0' && ch <= '9';
      case 'space':
        return /\s/.test(ch);
      case 'word':
        return /\w/.test(ch);
      case 'literal':
        return atom.ch.toLowerCase() === ch.toLowerCase();
      case 'charclass':
        return atom.re ? atom.re.test(ch) : true;
    }
  };

  const atomsAreProvablyDisjoint = (a: AtomDesc, b: AtomDesc): boolean => {
    if (a.kind === 'none' || b.kind === 'none') return false;
    if (a.kind === 'dot' || b.kind === 'dot' || a.kind === 'group' || b.kind === 'group') return false;
    if ((a.kind === 'digit' && b.kind === 'space') || (a.kind === 'space' && b.kind === 'digit')) return true;
    if ((a.kind === 'word' && b.kind === 'space') || (a.kind === 'space' && b.kind === 'word')) return true;
    if (a.kind === 'literal' && b.kind === 'literal') return a.ch.toLowerCase() !== b.ch.toLowerCase();
    if (a.kind === 'literal') return !atomMatchesChar(b, a.ch);
    if (b.kind === 'literal') return !atomMatchesChar(a, b.ch);
    return false;
  };

  let inCharClass = false;
  let charClassStart = -1;
  let ccFlags = { s: false, S: false, d: false, D: false, w: false, W: false };
  let escaped = false;
  let alternations = 0;
  let prevWasQuant = false;
  let lastAtom: AtomDesc = { kind: 'none' };
  let activeQuants: Array<{ atom: AtomDesc; sepLiterals: string[] }> = [];
  let branchQuantCount = 0;
  let wildcardQuantCount = 0;
  let branchAltGroups = 0;
  const groupStack: Array<{ hasQuant: boolean; hasAlt: boolean }> = [];

  const pushMandatorySeparator = (litCh: string): void => {
    if (groupStack.length !== 0 || activeQuants.length === 0) return;
    for (const q of activeQuants) {
      q.sepLiterals.push(litCh);
    }
  };

  const registerVariableQuant = (): { valid: boolean; reason?: string } | null => {
    branchQuantCount++;
    if (branchQuantCount > 3) {
      return { valid: false, reason: 'too many variable/repeating quantifiers in one branch (max 3; ReDoS guard)' };
    }
    if (branchAltGroups > 0) {
      return {
        valid: false,
        reason: 'combining alternation groups with variable/repeating quantifiers in the same branch is forbidden (ReDoS guard)',
      };
    }
    if (lastAtom.kind === 'dot') {
      wildcardQuantCount++;
      if (wildcardQuantCount > 1) {
        return { valid: false, reason: 'multiple unbounded/variable wildcards (.* / .+ / [\\s\\S]*) are forbidden (ReDoS guard)' };
      }
    }
    // Check against EVERY active preceding quantifier in this branch (closes nullable-intervening attacks like `\w*\s*\w*Z`, `a+b*a+Z`)!
    for (const prev of activeQuants) {
      const pairDisjoint = atomsAreProvablyDisjoint(prev.atom, lastAtom);
      const hasDisjointLiteralSep = prev.sepLiterals.some(
        (sepCh) => !atomMatchesChar(prev.atom, sepCh) && !atomMatchesChar(lastAtom, sepCh),
      );
      if (!pairDisjoint && !hasDisjointLiteralSep) {
        return {
          valid: false,
          reason: 'adjacent or inadequately separated repeating/variable quantifiers are forbidden (ReDoS guard)',
        };
      }
    }
    activeQuants.push({ atom: lastAtom, sepLiterals: [] });
    return null;
  };

  const peekIsQuantifier = (idx: number): boolean => {
    const nxt = pattern[idx];
    return nxt === '*' || nxt === '+' || nxt === '?' || nxt === '{';
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (escaped) {
      // Reject hex, unicode, control, null, backreference, and property escapes everywhere (inside & outside `[...]`)
      if (
        (ch >= '0' && ch <= '9') ||
        ch === 'x' ||
        ch === 'u' ||
        ch === 'c' ||
        ch === 'k' ||
        ch === 'p' ||
        ch === 'P'
      ) {
        return {
          valid: false,
          reason: 'hex, unicode, control, null, property, and backreference escapes are forbidden in declarative regex patterns',
        };
      }
      if (inCharClass) {
        if (ch === 's') ccFlags.s = true;
        else if (ch === 'S') ccFlags.S = true;
        else if (ch === 'd') ccFlags.d = true;
        else if (ch === 'D') ccFlags.D = true;
        else if (ch === 'w') ccFlags.w = true;
        else if (ch === 'W') ccFlags.W = true;
      } else {
        if (ch === 'd') lastAtom = { kind: 'digit' };
        else if (ch === 's') lastAtom = { kind: 'space' };
        else if (ch === 'w') lastAtom = { kind: 'word' };
        else if (ch === 'D' || ch === 'S' || ch === 'W') {
          let ccRe: RegExp | null = null;
          try { ccRe = new RegExp(`^\\${ch}$`, 'i'); } catch { ccRe = null; }
          lastAtom = { kind: 'charclass', raw: `\\${ch}`, re: ccRe };
        } else if (ch === 'b' || ch === 'B') {
          // zero-width assertion, keep separator state
        } else if (ch === 'n' || ch === 'r' || ch === 't' || ch === 'f' || ch === 'v') {
          const wsCh = ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch === 'f' ? '\f' : '\v';
          lastAtom = { kind: 'literal', ch: wsCh };
          if (!peekIsQuantifier(i + 1)) pushMandatorySeparator(wsCh);
        } else if (SAFE_ESCAPED_PUNCT_RE.test(ch)) {
          lastAtom = { kind: 'literal', ch };
          if (!peekIsQuantifier(i + 1)) pushMandatorySeparator(ch);
        } else {
          // Unknown/opaque escape: NEVER treat as a provably disjoint separator literal!
          lastAtom = { kind: 'group' };
        }
      }
      escaped = false;
      prevWasQuant = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
        const rawCc = pattern.slice(charClassStart, i + 1);
        const isUniversalCc =
          rawCc === '[^]' ||
          (ccFlags.s && ccFlags.S) ||
          (ccFlags.d && ccFlags.D) ||
          (ccFlags.w && ccFlags.W);
        if (isUniversalCc) {
          lastAtom = { kind: 'dot' };
        } else {
          let ccRe: RegExp | null = null;
          try { ccRe = new RegExp(`^${rawCc}$`, 'i'); } catch { ccRe = null; }
          lastAtom = { kind: 'charclass', raw: rawCc, re: ccRe };
        }
      }
      prevWasQuant = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      charClassStart = i;
      ccFlags = { s: false, S: false, d: false, D: false, w: false, W: false };
      prevWasQuant = false;
      continue;
    }
    if (ch === '(') {
      if (pattern[i + 1] === '?') {
        if (pattern.slice(i, i + 3) === '(?:') {
          // Advance past `?:` so `:` NEVER acts as a literal separator!
          i += 2;
        } else {
          return {
            valid: false,
            reason: 'lookarounds, named groups, and inline modifiers are forbidden in declarative regex patterns',
          };
        }
      }
      groupStack.push({ hasQuant: false, hasAlt: false });
      prevWasQuant = false;
      continue;
    }
    if (ch === ')') {
      const closed = groupStack.pop() ?? { hasQuant: false, hasAlt: false };
      lastAtom = { kind: 'group' };
      const next = pattern[i + 1];
      let nextIsAnyQuant = next === '+' || next === '*' || next === '?';
      let nextIsRepeatingQuant = next === '+' || next === '*';
      if (!nextIsAnyQuant && next === '{') {
        const closeB = pattern.indexOf('}', i + 2);
        if (closeB > i + 2) {
          const b = pattern.slice(i + 2, closeB);
          const m = /^(\d+)(?:,(\d*))?$/.exec(b);
          if (m) {
            const minR = Number(m[1]);
            const hasComma = b.includes(',');
            const maxR = m[2] ? Number(m[2]) : hasComma ? Infinity : minR;
            nextIsAnyQuant = hasComma ? maxR > minR || maxR > 1 : maxR > 1;
            if (maxR > 1) nextIsRepeatingQuant = true;
          }
        }
      }
      if (closed.hasQuant && nextIsRepeatingQuant) {
        return { valid: false, reason: 'nested quantifiers are forbidden in declarative regex patterns' };
      }
      if (closed.hasAlt) {
        if (nextIsAnyQuant) {
          return { valid: false, reason: 'quantified or optional alternation group is forbidden in declarative regex patterns' };
        }
        branchAltGroups++;
        if (branchAltGroups > 1) {
          return { valid: false, reason: 'at most 1 alternation group is allowed per branch (ReDoS guard)' };
        }
        if (branchQuantCount > 0) {
          return {
            valid: false,
            reason: 'combining alternation groups with variable/repeating quantifiers in the same branch is forbidden (ReDoS guard)',
          };
        }
      }
      if (groupStack.length > 0) {
        if (closed.hasQuant) groupStack[groupStack.length - 1].hasQuant = true;
        if (closed.hasAlt) groupStack[groupStack.length - 1].hasAlt = true;
      }
      prevWasQuant = false;
      continue;
    }
    if (ch === '|') {
      alternations++;
      if (alternations > 16) {
        return { valid: false, reason: 'too many alternation branches (max 16)' };
      }
      if (groupStack.length > 0) {
        groupStack[groupStack.length - 1].hasAlt = true;
      } else {
        // Only reset per-branch quantifier & alternation-group budgets at top-level alternation
        activeQuants = [];
        branchQuantCount = 0;
        wildcardQuantCount = 0;
        branchAltGroups = 0;
      }
      lastAtom = { kind: 'none' };
      prevWasQuant = false;
      continue;
    }
    if (ch === '+' || ch === '*' || ch === '{') {
      if (prevWasQuant) {
        return { valid: false, reason: 'consecutive quantifiers are forbidden in declarative regex patterns' };
      }
      if (ch === '{') {
        const closeBrace = pattern.indexOf('}', i + 1);
        if (closeBrace > i + 1) {
          const body = pattern.slice(i + 1, closeBrace);
          const m = /^(\d+)(?:,(\d*))?$/.exec(body);
          if (m) {
            const minR = Number(m[1]);
            const hasComma = body.includes(',');
            const hasUnboundedUpper = hasComma && !m[2];
            const maxR = m[2] ? Number(m[2]) : hasComma ? Infinity : minR;
            if (minR > MAX_DECLARATIVE_REGEX_REPEAT || (Number.isFinite(maxR) && maxR > MAX_DECLARATIVE_REGEX_REPEAT)) {
              return {
                valid: false,
                reason: `quantifier repetition bound exceeds max ${MAX_DECLARATIVE_REGEX_REPEAT} (ReDoS guard)`,
              };
            }
            if (Number.isFinite(maxR) && maxR < minR) {
              return { valid: false, reason: 'invalid quantifier bounds (max < min)' };
            }
            // Treat ANY variable `{m,n}` (`max > min`, including `{0,1}`!) as a variable quantifier
            const isVariableRange = hasUnboundedUpper || (hasComma && maxR > minR);
            if (isVariableRange) {
              const err = registerVariableQuant();
              if (err) return err;
            }
            if (groupStack.length > 0) groupStack[groupStack.length - 1].hasQuant = true;
            prevWasQuant = true;
            i = closeBrace;
            continue;
          }
        }
        prevWasQuant = false;
        continue;
      }
      const err = registerVariableQuant();
      if (err) return err;
      if (groupStack.length > 0) groupStack[groupStack.length - 1].hasQuant = true;
      prevWasQuant = true;
      continue;
    }
    if (ch === '?') {
      // Standalone `?` (not lazy modifier after `+`/`*`/`{...}`) counts as a variable quantifier (blocks `a?^25 a^25` & `([a-z]?[a-z]?)+$`)!
      if (!prevWasQuant) {
        const err = registerVariableQuant();
        if (err) return err;
        if (groupStack.length > 0) groupStack[groupStack.length - 1].hasQuant = true;
      }
      prevWasQuant = false;
      continue;
    }
    if (ch === '.') {
      lastAtom = { kind: 'dot' };
      prevWasQuant = false;
      continue;
    }
    if (ch === '^' || ch === '$') {
      prevWasQuant = false;
      continue;
    }
    lastAtom = { kind: 'literal', ch };
    // Only a top-level (non-group), mandatory (unquantified) literal can serve as a disjoint separator!
    if (!peekIsQuantifier(i + 1)) {
      pushMandatorySeparator(ch);
    }
    prevWasQuant = false;
  }

  try {
    new RegExp(pattern, 'i');
    return { valid: true };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : 'invalid regex syntax' };
  }
}

function scanZeroTrustValue(node: unknown, trail: string, depth: number, errors: string[]): void {
  if (node === null || node === undefined) return;
  if (depth > 24) {
    errors.push(`Maximum nesting depth (24) exceeded at ${trail}`);
    return;
  }
  if (typeof node === 'string') {
    for (const re of FORBIDDEN_CODE_PATTERNS) {
      if (re.test(node)) {
        errors.push(`Forbidden executable code pattern detected at ${trail}`);
        break;
      }
    }
    const sec = detectLiteralSecret(node);
    if (sec) {
      errors.push(`Forbidden literal secret (${sec}) detected at ${trail} — use {{secret:alias}} instead`);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) scanZeroTrustValue(node[i], `${trail}[${i}]`, depth + 1, errors);
    return;
  }
  if (typeof node === 'object') {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) {
        errors.push(`Forbidden key "${k}" at ${trail}.${k} (zero CSS/XPath selectors or executable JS allowed)`);
        continue;
      }
      scanZeroTrustValue(v, `${trail}.${k}`, depth + 1, errors);
    }
  }
}

function validateAnchorFields(anchor: unknown, trail: string, errors: string[]): void {
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) return;
  const a = anchor as Record<string, unknown>;
  if (a.matchMode !== undefined && (typeof a.matchMode !== 'string' || !VALID_ANCHOR_MATCH_MODES.has(a.matchMode))) {
    errors.push(`${trail}.matchMode: invalid value "${String(a.matchMode)}" (expected "semantic", "dynamic_option", or "dynamic_text")`);
  }
  if (a.preferFirstMatch !== undefined && typeof a.preferFirstMatch !== 'boolean') {
    errors.push(`${trail}.preferFirstMatch: must be a boolean`);
  }
  if (a.siblingIndex !== undefined && (!Number.isInteger(a.siblingIndex) || (a.siblingIndex as number) < 0)) {
    errors.push(`${trail}.siblingIndex: must be a non-negative integer`);
  }
  if (a.siblingCount !== undefined && (!Number.isInteger(a.siblingCount) || (a.siblingCount as number) < 1)) {
    errors.push(`${trail}.siblingCount: must be a positive integer`);
  }
}

function validateExpectFields(expectObj: unknown, trail: string, errors: string[]): void {
  if (!expectObj || typeof expectObj !== 'object' || Array.isArray(expectObj)) return;
  const ex = expectObj as Record<string, unknown>;
  if (ex.urlMatches !== undefined) {
    if (typeof ex.urlMatches !== 'string') {
      errors.push(`${trail}.urlMatches: must be a string`);
    } else {
      const rx = validateSafeDeclarativeRegex(ex.urlMatches);
      if (!rx.valid) errors.push(`${trail}.urlMatches: unsafe regex (${rx.reason})`);
    }
  }
}

function validateExtractSource(src: unknown, trail: string, errors: string[]): void {
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    errors.push(`${trail}: source must be an object`);
    return;
  }
  const s = src as Record<string, unknown>;
  if (s.region !== undefined) {
    const regs = Array.isArray(s.region) ? s.region : [s.region];
    if (regs.length === 0) errors.push(`${trail}.region: must not be empty`);
    for (const r of regs) {
      if (typeof r !== 'string' || !VALID_WEBMCP_REGIONS.has(r as WebMcpRegionFilter)) {
        errors.push(`${trail}.region: invalid region "${String(r)}" (valid: ${VALID_WEBMCP_REGIONS_LIST})`);
      }
    }
  }
  if (s.excludeRegions !== undefined) {
    if (!Array.isArray(s.excludeRegions)) {
      errors.push(`${trail}.excludeRegions: must be an array`);
    } else {
      for (const r of s.excludeRegions) {
        if (typeof r !== 'string' || !VALID_WEBMCP_REGIONS.has(r as WebMcpRegionFilter)) {
          errors.push(`${trail}.excludeRegions: invalid region "${String(r)}" (valid: ${VALID_WEBMCP_REGIONS_LIST})`);
        }
      }
    }
  }
  if (s.textContains !== undefined && typeof s.textContains !== 'string') {
    errors.push(`${trail}.textContains: must be a string`);
  }
  if (s.excludeTextContains !== undefined) {
    if (typeof s.excludeTextContains === 'string') {
      // valid string
    } else if (Array.isArray(s.excludeTextContains)) {
      for (let ei = 0; ei < s.excludeTextContains.length; ei++) {
        if (typeof s.excludeTextContains[ei] !== 'string') {
          errors.push(`${trail}.excludeTextContains[${ei}]: must be a string`);
        }
      }
    } else {
      errors.push(`${trail}.excludeTextContains: must be a string or string[]`);
    }
  }
  if (s.hrefContains !== undefined && typeof s.hrefContains !== 'string') {
    errors.push(`${trail}.hrefContains: must be a string`);
  }
  if (s.textPattern !== undefined) {
    const rx = validateSafeDeclarativeRegex(String(s.textPattern));
    if (!rx.valid) errors.push(`${trail}.textPattern: unsafe regex (${rx.reason})`);
  }
  if (s.hrefPattern !== undefined) {
    const rx = validateSafeDeclarativeRegex(String(s.hrefPattern));
    if (!rx.valid) errors.push(`${trail}.hrefPattern: unsafe regex (${rx.reason})`);
  }
  for (const lk of ['limit', 'maxItems'] as const) {
    if (s[lk] !== undefined) {
      const n = Number(s[lk]);
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        errors.push(`${trail}.${lk}: must be an integer between 1 and 500`);
      }
    }
  }
  if (s.minTextLength !== undefined) {
    const n = Number(s.minTextLength);
    if (!Number.isInteger(n) || n < 0 || n > 2000) {
      errors.push(`${trail}.minTextLength: must be an integer between 0 and 2000`);
    }
  }
  if (s.extract !== undefined && (typeof s.extract !== 'string' || !VALID_EXTRACT_ATTRS.has(s.extract))) {
    errors.push(`${trail}.extract: invalid attribute "${String(s.extract)}" (expected "text", "href", "value", or "entity")`);
  }
}

function validateEd25519SignatureEnvelope(sig: unknown, errors: string[]): void {
  if (sig === undefined || sig === null) return;
  const s = sig as Record<string, unknown>;
  if (typeof s !== 'object' || Array.isArray(s)) {
    errors.push('Invalid signature: expected an Ed25519 signature object');
    return;
  }
  if (s.alg !== 'Ed25519') {
    errors.push(`Invalid signature.alg "${String(s.alg)}" (expected "Ed25519")`);
  }
  if (typeof s.signedAt !== 'string' || !s.signedAt.trim()) {
    errors.push('Invalid signature.signedAt: expected non-empty ISO timestamp');
  }
  if (typeof s.sig !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(s.sig.trim())) {
    errors.push('Invalid signature.sig: expected base64-encoded Ed25519 signature');
  } else {
    const sigBytes = Buffer.from(s.sig.trim(), 'base64');
    if (sigBytes.length !== 64) {
      errors.push(`Invalid signature.sig length: expected 64 bytes for Ed25519, got ${sigBytes.length}`);
    }
  }
}

/** Zero-Trust structural validator for Vitesse 3 `.patch.json` overlay documents. */
export function validateWebMcpPatchOverlay(raw: unknown): ValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['Invalid .patch.json overlay: expected a JSON object'] };
  }
  const ov = raw as Record<string, unknown>;
  if (!isValidSiteId(ov.targetId)) {
    errors.push(`Invalid targetId: "${String(ov.targetId)}" (expected ^[a-z0-9][a-z0-9._-]{1,80}$, non-reserved)`);
  }
  if (ov.targetIntegrity !== undefined && (typeof ov.targetIntegrity !== 'string' || !ov.targetIntegrity.trim())) {
    errors.push('Invalid targetIntegrity: must be a non-empty SHA-256 integrity string when provided');
  }
  if (!ov.anchorPatches || typeof ov.anchorPatches !== 'object' || Array.isArray(ov.anchorPatches)) {
    errors.push('Invalid anchorPatches: expected a plain object mapping "<toolName>:<stepId>[:<fieldIdx>]" to anchor patches');
  } else {
    for (const [patchKey, patchVal] of Object.entries(ov.anchorPatches as Record<string, unknown>)) {
      if (!SAFE_PATCH_KEY_RE.test(patchKey) || FORBIDDEN_KEYS.has(patchKey)) {
        errors.push(`$.anchorPatches: invalid patchKey "${patchKey}" (expected "<toolName>:<stepId>[:<fieldIndex>]")`);
        continue;
      }
      if (!patchVal || typeof patchVal !== 'object' || Array.isArray(patchVal)) {
        errors.push(`$.anchorPatches.${patchKey}: patch value must be an object`);
        continue;
      }
      validateAnchorFields(patchVal, `$.anchorPatches.${patchKey}`, errors);
    }
  }
  // Full top-level + nested Zero-Trust scan (blocks selector/JS/secret injection anywhere in overlay!)
  scanZeroTrustValue(ov, '$', 0, errors);
  validateEd25519SignatureEnvelope(ov.signature, errors);
  return { valid: errors.length === 0, errors };
}

export interface ValidationOptions {
  /** Require a valid SHA-256 `integrity` hash on the document (fail closed if missing or tampered). */
  requireIntegrity?: boolean;
  /** When non-empty, require a valid Ed25519 `signature` verified by at least one of these PEM public keys. */
  trustedPublicKeys?: string[];
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateWebMcpDocument(raw: unknown, opts?: ValidationOptions): ValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['Invalid .webmcp document: expected a JSON object'] };
  }
  const doc = raw as Record<string, unknown>;

  const specVer = doc.specVersion ?? doc.webmcpVersion;
  if (specVer !== WEBMCP_SPEC_VERSION) {
    errors.push(`specVersion must be "${WEBMCP_SPEC_VERSION}" (got: ${String(specVer)})`);
  }
  if (doc.kind !== 'site' && doc.kind !== 'flow') {
    errors.push(`kind must be "site" or "flow" (got: ${String(doc.kind)})`);
  }
  if (!isValidSiteId(doc.id)) {
    errors.push(`Invalid id: "${String(doc.id)}" (expected ^[a-z0-9][a-z0-9._-]{1,80}$, non-reserved)`);
  }
  if (typeof doc.version !== 'string' || !/^\d+\.\d+\.\d+/.test(doc.version)) {
    errors.push(`Invalid semver version: "${String(doc.version)}"`);
  }

  // Recursive Zero-Trust walk: zero JS, zero CSS/XPath selectors, zero literal secrets
  scanZeroTrustValue(doc, '$', 0, errors);

  const VALID_SITE_STEP_KINDS = new Set(['act', 'fill_form', 'extract', 'navigate', 'wait', 'dismiss_obstacles']);
  const VALID_ACT_ACTIONS = new Set(['click', 'fill', 'select', 'toggle', 'press_enter', 'press', 'scroll', 'back']);

  const validateSiteSteps = (stepList: unknown[], ownerLabel: string) => {
    if (stepList.length > MAX_SITE_STEPS) {
      errors.push(`${ownerLabel}: step count (${stepList.length}) exceeds maximum ${MAX_SITE_STEPS}`);
    }
    const seenStepIds = new Set<string>();
    for (let si = 0; si < stepList.length; si++) {
      const st = stepList[si] as Record<string, unknown> | null;
      const sTrail = `${ownerLabel} steps[${si}]`;
      if (!st || typeof st !== 'object' || Array.isArray(st)) {
        errors.push(`${sTrail}: must be an object`);
        continue;
      }
      if (st.id !== undefined) {
        if (typeof st.id !== 'string' || !st.id.trim()) {
          errors.push(`${sTrail}.id: must be a non-empty string`);
        } else if (FORBIDDEN_KEYS.has(st.id)) {
          errors.push(`${sTrail}.id: forbidden step id "${st.id}"`);
        } else if (seenStepIds.has(st.id)) {
          errors.push(`${sTrail}.id: duplicate step id "${st.id}"`);
        } else {
          seenStepIds.add(st.id);
        }
      }
      if (typeof st.kind !== 'string' || !VALID_SITE_STEP_KINDS.has(st.kind)) {
        errors.push(`${sTrail}: invalid step kind "${String(st.kind)}"`);
        continue;
      }
      if (st.kind === 'act') {
        if (typeof st.action !== 'string' || !VALID_ACT_ACTIONS.has(st.action)) {
          errors.push(`${sTrail}: invalid act action "${String(st.action)}"`);
        }
        if (st.optional !== undefined && typeof st.optional !== 'boolean') {
          errors.push(`${sTrail}: optional must be a boolean`);
        }
        validateAnchorFields(st.anchor, `${sTrail}.anchor`, errors);
        validateExpectFields(st.expect, `${sTrail}.expect`, errors);
      } else if (st.kind === 'navigate') {
        if (typeof st.url !== 'string' || !st.url.trim()) {
          errors.push(`${sTrail}: navigate step requires a non-empty "url" string`);
        } else if (/\{\{\s*secret[.:][a-zA-Z0-9_.-]+\s*\}\}/.test(st.url)) {
          errors.push(`${sTrail}.url: {{secret:*}} placeholders are forbidden in navigate step URLs`);
        }
        validateExpectFields(st.expect, `${sTrail}.expect`, errors);
      } else if (st.kind === 'fill_form') {
        if (!Array.isArray(st.fields) || st.fields.length === 0) {
          errors.push(`${sTrail}: fill_form requires a non-empty fields[] array`);
        } else {
          for (let fi = 0; fi < st.fields.length; fi++) {
            const fld = st.fields[fi] as Record<string, unknown> | null;
            if (fld && typeof fld === 'object') {
              validateAnchorFields(fld.anchor, `${sTrail}.fields[${fi}].anchor`, errors);
            }
          }
        }
        validateAnchorFields(st.submitAnchor, `${sTrail}.submitAnchor`, errors);
        validateExpectFields(st.expect, `${sTrail}.expect`, errors);
      } else if (st.kind === 'wait') {
        const msVal = Number(st.ms);
        if (!Number.isFinite(msVal) || msVal < 0 || msVal > 30_000) {
          errors.push(`${sTrail}: wait step requires numeric "ms" between 0 and 30000`);
        }
      } else if (st.kind === 'dismiss_obstacles') {
        validateAnchorFields(st.anchor, `${sTrail}.anchor`, errors);
      } else if (st.kind === 'extract') {
        if (!st.fields || typeof st.fields !== 'object' || Array.isArray(st.fields)) {
          errors.push(`${sTrail}: extract requires a fields object`);
        } else {
          for (const [fk, fv] of Object.entries(st.fields as Record<string, unknown>)) {
            const fSpec = fv as Record<string, unknown> | null;
            const fTrail = `${sTrail}.fields.${fk}`;
            if (!fSpec || typeof fSpec !== 'object' || !Array.isArray(fSpec.sources)) {
              errors.push(`${fTrail}: requires a sources[] array`);
              continue;
            }
            if (fSpec.merge !== undefined && fSpec.merge !== 'replace' && fSpec.merge !== 'append') {
              errors.push(`${fTrail}.merge: must be "replace" or "append"`);
            }
            if (fSpec.minItems !== undefined && (!Number.isInteger(fSpec.minItems) || (fSpec.minItems as number) < 0)) {
              errors.push(`${fTrail}.minItems: must be a non-negative integer`);
            }
            if (fSpec.required !== undefined && typeof fSpec.required !== 'boolean') {
              errors.push(`${fTrail}.required: must be a boolean`);
            }
            for (let srcIdx = 0; srcIdx < fSpec.sources.length; srcIdx++) {
              validateExtractSource(fSpec.sources[srcIdx], `${fTrail}.sources[${srcIdx}]`, errors);
            }
          }
        }
      }
    }
  };

  if (doc.kind === 'site') {
    if (!Array.isArray(doc.origins) || doc.origins.length === 0) {
      errors.push('kind="site" requires at least one origin in origins[]');
    } else {
      for (const o of doc.origins) {
        if (!isValidOriginString(o)) {
          errors.push(`Invalid origin: "${String(o)}" (expected http(s)://host[:port] without path, query, or credentials)`);
        }
      }
    }
    if (doc.fragments !== undefined) {
      if (!doc.fragments || typeof doc.fragments !== 'object' || Array.isArray(doc.fragments)) {
        errors.push('$.fragments: must be an object mapping fragment names to { steps: [...] }');
      } else {
        for (const [fragName, fragVal] of Object.entries(doc.fragments as Record<string, unknown>)) {
          if (!fragName.trim() || FORBIDDEN_KEYS.has(fragName)) {
            errors.push(`$.fragments.${fragName}: invalid or forbidden fragment name`);
            continue;
          }
          const fv = fragVal as Record<string, unknown> | null;
          if (!fv || typeof fv !== 'object' || Array.isArray(fv) || !Array.isArray(fv.steps)) {
            errors.push(`$.fragments.${fragName}: requires a steps[] array`);
            continue;
          }
          validateSiteSteps(fv.steps, `Fragment "${fragName}"`);
        }
      }
    }
    if (!Array.isArray(doc.tools) || doc.tools.length === 0) {
      errors.push('kind="site" requires at least one tool in tools[]');
    } else {
      for (const t of doc.tools as Array<Record<string, unknown>>) {
        const tLabel = String(t?.name ?? '<unnamed>');
        if (typeof t?.name !== 'string' || !/^[a-z0-9_]{1,48}$/.test(t.name)) {
          errors.push(`Invalid tool name: "${String(t?.name)}" (expected ^[a-z0-9_]{1,48}$)`);
        }
        if (!t?.annotations || typeof t.annotations !== 'object' || Array.isArray(t.annotations)) {
          errors.push(`Tool "${tLabel}": MCP annotations object is required`);
        }
        const entry = t?.entry as Record<string, unknown> | undefined;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          errors.push(`Tool "${tLabel}": entry object ({ kind: "url" | "fragment" | "current" }) is required`);
        } else if (entry.kind === 'url') {
          if (typeof entry.url !== 'string' || !entry.url.trim()) {
            errors.push(`Tool "${tLabel}": entry.kind="url" requires a non-empty entry.url string`);
          }
        } else if (entry.kind === 'fragment') {
          if (typeof entry.fragment !== 'string' || !entry.fragment.trim()) {
            errors.push(`Tool "${tLabel}": entry.kind="fragment" requires a non-empty entry.fragment string`);
          }
        } else if (entry.kind !== 'current') {
          errors.push(`Tool "${tLabel}": invalid entry.kind "${String(entry.kind)}" (expected "url", "fragment", or "current")`);
        }
        if (!Array.isArray(t?.steps)) {
          errors.push(`Tool "${tLabel}": steps[] is required`);
        } else {
          validateSiteSteps(t.steps, `Tool "${tLabel}"`);
        }
      }
    }
  } else if (doc.kind === 'flow') {
    const usesValidObj = Boolean(doc.uses && typeof doc.uses === 'object' && !Array.isArray(doc.uses));
    if (doc.uses !== undefined) {
      if (!usesValidObj) {
        errors.push('$.uses: must be an object mapping site aliases to { id: "<siteId>" }');
      } else {
        for (const [alias, ref] of Object.entries(doc.uses as Record<string, unknown>)) {
          if (!/^[a-zA-Z0-9_-]{1,48}$/.test(alias)) {
            errors.push(`$.uses.${alias}: invalid site alias`);
          }
          if (!ref || typeof ref !== 'object' || Array.isArray(ref)) {
            errors.push(
              `$.uses.${alias}: must be an object { id: "<siteId>" } (got ${typeof ref === 'string' ? `string "${ref}"` : Array.isArray(ref) ? 'array' : String(ref)})`,
            );
            continue;
          }
          const rObj = ref as Record<string, unknown>;
          if (!isValidSiteId(rObj.id)) {
            const mistyped =
              typeof rObj.siteId === 'string'
                ? 'siteId'
                : typeof rObj.site === 'string'
                  ? 'site'
                  : null;
            errors.push(
              mistyped
                ? `$.uses.${alias}: missing required "id" field — use "id" instead of "${mistyped}"`
                : `$.uses.${alias}.id: must be a valid site id string (expected ^[a-z0-9][a-z0-9._-]{1,80}$, non-reserved)`,
            );
          }
          if (rObj.version !== undefined && (typeof rObj.version !== 'string' || !rObj.version.trim())) {
            errors.push(`$.uses.${alias}.version: must be a non-empty version string when provided`);
          }
        }
      }
    }
    const hasUses = Boolean(usesValidObj && Object.keys(doc.uses as object).length > 0);
    const bundledValidObj = Boolean(
      doc.bundledSites && typeof doc.bundledSites === 'object' && !Array.isArray(doc.bundledSites),
    );
    if (doc.bundledSites !== undefined) {
      if (!bundledValidObj) {
        errors.push('$.bundledSites: must be an object mapping site aliases to WebMcpSiteDocument objects');
      } else {
        for (const [alias, subDoc] of Object.entries(doc.bundledSites as Record<string, unknown>)) {
          if (!/^[a-zA-Z0-9_-]{1,48}$/.test(alias)) {
            errors.push(`$.bundledSites.${alias}: invalid site alias`);
          }
          if (!subDoc || typeof subDoc !== 'object' || Array.isArray(subDoc)) {
            errors.push(`$.bundledSites.${alias}: must be a valid site document object`);
            continue;
          }
          if ((subDoc as Record<string, unknown>).kind !== 'site') {
            errors.push(`$.bundledSites.${alias}: bundled document must have kind="site"`);
            continue;
          }
          const subCheck = validateWebMcpDocument(subDoc, { requireIntegrity: false });
          if (!subCheck.valid) {
            for (const subErr of subCheck.errors) {
              errors.push(`$.bundledSites.${alias}: ${subErr}`);
            }
          }
        }
      }
    }
    const hasBundled = Boolean(bundledValidObj && Object.keys(doc.bundledSites as object).length > 0);
    if (!hasUses && !hasBundled) {
      errors.push('kind="flow" requires at least one entry in uses or bundledSites');
    }
    if (!Array.isArray(doc.steps) || doc.steps.length === 0) {
      errors.push('kind="flow" requires at least one step in steps[]');
    } else {
      const VALID_FLOW_KINDS = new Set(['call', 'fanout', 'transform', 'gate', 'forEach']);
      const MISTYPED_ARG_KEYS = ['input', 'with'] as const;
      const seenFlowStepIds = new Set<string>();
      let totalFlowSteps = 0;
      let exceededFlowCap = false;
      const checkFlowSteps = (arr: unknown[], trail: string, forEachDepth: number) => {
        for (let i = 0; i < arr.length; i++) {
          totalFlowSteps++;
          if (totalFlowSteps > MAX_FLOW_STEPS && !exceededFlowCap) {
            exceededFlowCap = true;
            errors.push(`$.steps: total flow step count exceeds maximum ${MAX_FLOW_STEPS}`);
          }
          const st = arr[i] as Record<string, unknown> | null;
          if (!st || typeof st !== 'object' || Array.isArray(st)) {
            errors.push(`${trail}[${i}] must be a step object`);
            continue;
          }
          if (st.id !== undefined) {
            if (typeof st.id !== 'string' || !st.id.trim()) {
              errors.push(`${trail}[${i}].id must be a non-empty string`);
            } else if (FORBIDDEN_KEYS.has(st.id)) {
              errors.push(`${trail}[${i}].id: forbidden step id "${st.id}"`);
            } else if (seenFlowStepIds.has(st.id)) {
              errors.push(`${trail}[${i}].id: duplicate flow step id "${st.id}"`);
            } else {
              seenFlowStepIds.add(st.id);
            }
          }
          if (typeof st.kind !== 'string' || !VALID_FLOW_KINDS.has(st.kind)) {
            errors.push(`${trail}[${i}] invalid flow step kind "${String(st.kind)}"`);
            continue;
          }
          if (st.kind === 'call') {
            if (typeof st.call !== 'string' || !/^[a-zA-Z0-9_-]+\.[a-z0-9_]+$/.test(st.call.trim())) {
              errors.push(`${trail}[${i}] call step requires "call" in "siteAlias.toolName" format (got "${String(st.call)}")`);
            }
            for (const badKey of MISTYPED_ARG_KEYS) {
              if (st[badKey] !== undefined) {
                errors.push(`${trail}[${i}] unexpected key "${badKey}" on call step — use "args" instead`);
              }
            }
            if (st.args !== undefined && (!st.args || typeof st.args !== 'object' || Array.isArray(st.args))) {
              errors.push(`${trail}[${i}].args must be an object`);
            }
          } else if (st.kind === 'fanout') {
            if (!st.branches || typeof st.branches !== 'object' || Array.isArray(st.branches)) {
              errors.push(
                `${trail}[${i}] fanout.branches must be an object keyed by branch name (e.g. { a: { call: "site.tool" } }), not an array`,
              );
            } else {
              const entries = Object.entries(st.branches as Record<string, unknown>);
              if (entries.length === 0) {
                errors.push(`${trail}[${i}] fanout.branches must contain at least one branch`);
              }
              for (const [bName, bVal] of entries) {
                const bv = bVal as Record<string, unknown> | null;
                if (!bv || typeof bv !== 'object' || Array.isArray(bv) || typeof bv.call !== 'string' || !bv.call.includes('.')) {
                  errors.push(`${trail}[${i}].branches.${bName} requires "call" in "siteAlias.toolName" format`);
                  continue;
                }
                for (const badKey of MISTYPED_ARG_KEYS) {
                  if (bv[badKey] !== undefined) {
                    errors.push(`${trail}[${i}].branches.${bName}: unexpected key "${badKey}" — use "args" instead`);
                  }
                }
                if (bv.args !== undefined && (!bv.args || typeof bv.args !== 'object' || Array.isArray(bv.args))) {
                  errors.push(`${trail}[${i}].branches.${bName}.args must be an object`);
                }
              }
            }
            if (st.maxConcurrency !== undefined) {
              const mc = Number(st.maxConcurrency);
              if (!Number.isInteger(mc) || mc < 1 || mc > 8) {
                errors.push(`${trail}[${i}] fanout.maxConcurrency must be an integer between 1 and 8`);
              }
            }
          } else if (st.kind === 'transform') {
            if (typeof st.expr !== 'string' || !st.expr.trim()) {
              errors.push(`${trail}[${i}] transform step requires a non-empty "expr" string`);
            }
          } else if (st.kind === 'forEach') {
            if (forEachDepth + 1 > MAX_FOREACH_DEPTH) {
              errors.push(`${trail}[${i}] forEach nesting depth exceeds maximum ${MAX_FOREACH_DEPTH}`);
            }
            if (typeof st.over !== 'string' || !st.over.trim()) {
              errors.push(`${trail}[${i}] forEach step requires a non-empty "over" expression`);
            }
            if (typeof st.maxItems === 'number' && st.maxItems > 50) {
              errors.push(`${trail}[${i}] forEach maxItems (${st.maxItems}) exceeds limit 50`);
            }
            const bodyArr = Array.isArray(st.steps) ? st.steps : Array.isArray(st.do) ? st.do : null;
            if (!bodyArr) {
              errors.push(`${trail}[${i}] forEach step requires a "steps" (or legacy "do") steps array`);
            } else {
              checkFlowSteps(bodyArr, `${trail}[${i}].${Array.isArray(st.steps) ? 'steps' : 'do'}`, forEachDepth + 1);
            }
          }
        }
      };
      checkFlowSteps(doc.steps as unknown[], '$.steps', 0);
    }
  }

  // Structural validation of Ed25519 signature envelope whenever present (catches malformed/truncated signatures even without trustedPublicKeys)
  validateEd25519SignatureEnvelope(doc.signature, errors);

  // Integrity & Ed25519 signature verification
  const hasIntegrity = typeof doc.integrity === 'string' && doc.integrity.trim().length > 0;
  if (hasIntegrity) {
    const expected = computeWebMcpIntegrity(doc as unknown as WebMcpDocument);
    if (doc.integrity !== expected) {
      errors.push(`Integrity mismatch: expected ${expected}, got ${String(doc.integrity)}`);
    }
  } else if (opts?.requireIntegrity) {
    errors.push('Missing required SHA-256 integrity hash (seal with "cyclade skills seal <file.webmcp>" or pass allowUnsigned)');
  }

  if (opts?.trustedPublicKeys && opts.trustedPublicKeys.length > 0) {
    const sigOk = opts.trustedPublicKeys.some((pk) => verifyWebMcpSignature(doc as unknown as WebMcpDocument, pk).valid);
    if (!sigOk) {
      errors.push('Missing or untrusted Ed25519 publisher signature');
    }
  }

  return { valid: errors.length === 0, errors };
}

function trimCharLinear(raw: string, ch: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && raw[start] === ch) start++;
  while (end > start && raw[end - 1] === ch) end--;
  return raw.slice(start, end);
}

function trimTrailingCharLinear(raw: string, ch: string): string {
  let end = raw.length;
  while (end > 0 && raw[end - 1] === ch) end--;
  return raw.slice(0, end);
}

/** Nom canonique MCP 2026 (`c_<site>_<tool>`, max 64 chars `^[a-z0-9_]+$`). */
export function canonicalMcpToolName(siteId: string, toolName: string): string {
  const s = trimCharLinear(siteId.toLowerCase().replace(/[^a-z0-9]+/g, '_'), '_');
  const t = trimCharLinear(toolName.toLowerCase().replace(/[^a-z0-9]+/g, '_'), '_');
  const full = `c_${s}_${t}`;
  return full.length <= 64 ? full : trimTrailingCharLinear(full.slice(0, 64), '_');
}

/** Vérifie qu'une URL respecte strictement le confinement `origins[]` d'un site `.webmcp`. */
export function isUrlConfinedToOrigins(urlStr: string, origins: string[]): boolean {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return false;
  }
  const actual = u.origin.toLowerCase();
  return origins.some((o) => {
    try {
      return new URL(o).origin.toLowerCase() === actual;
    } catch {
      return o.toLowerCase() === actual;
    }
  });
}

function stripUtf8Bom(raw: string): string {
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

function readJsonFileUtf8<T = unknown>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(stripUtf8Bom(raw)) as T;
}

function assertPathInsideDir(baseDir: string, targetPath: string, label: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refused to access ${label} outside "${resolvedBase}" (path traversal blocked)`);
  }
  try {
    const lst = fs.lstatSync(resolvedTarget);
    if (lst.isSymbolicLink()) {
      const realBase = fs.realpathSync(resolvedBase);
      const realTarget = fs.realpathSync(resolvedTarget);
      const realRel = path.relative(realBase, realTarget);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw new Error(`Refused to follow symlink ${label} escaping "${resolvedBase}" (symlink traversal blocked)`);
      }
    }
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ENOENT') throw err;
  }
  return resolvedTarget;
}

function isSymlinkEntrySafeFile(baseDir: string, fp: string): { ok: boolean; skip?: boolean; error?: string } {
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(fp);
  } catch {
    return { ok: false, skip: true };
  }
  if (lst.isSymbolicLink()) {
    try {
      const realBase = fs.realpathSync(baseDir);
      const realFp = fs.realpathSync(fp);
      const rel = path.relative(realBase, realFp);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        return {
          ok: false,
          error: `Refused to load symlink "${path.basename(fp)}" escaping "${baseDir}" (symlink traversal blocked)`,
        };
      }
      if (!fs.statSync(realFp).isFile()) return { ok: false, skip: true };
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: `Refused to load broken or unreadable symlink "${path.basename(fp)}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  if (!lst.isFile()) return { ok: false, skip: true };
  return { ok: true };
}

function sleepSyncMs(ms: number): void {
  try {
    const arr = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(arr, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* bounded fallback */
    }
  }
}

function isWinLockErr(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function assertNotSymlink(filePath: string): void {
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      throw new Error(`Refused to write through symlink "${filePath}" (symlink protection)`);
    }
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ENOENT') throw err;
  }
}

function writeFileAtomicRobust(filePath: string, content: string): void {
  assertNotSymlink(filePath);
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const maxAttempts = process.platform === 'win32' ? 8 : 3;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        assertNotSymlink(filePath);
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (!isWinLockErr(err) || attempt === maxAttempts - 1) break;
        sleepSyncMs(35 * (attempt + 1));
      }
    }
    // Windows fallback when antivirus/indexer briefly blocks atomic rename over existing target (refuses symlinks!)
    if (lastErr && isWinLockErr(lastErr)) {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          assertNotSymlink(filePath);
          fs.writeFileSync(filePath, content, 'utf8');
          return;
        } catch (err) {
          lastErr = err;
          if (!isWinLockErr(err) || attempt === 3) break;
          sleepSyncMs(40 * (attempt + 1));
        }
      }
    }
    if (lastErr) throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore temp cleanup errors */
    }
  }
}

function unlinkRobust(filePath: string): void {
  const maxAttempts = process.platform === 'win32' ? 8 : 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return;
    } catch (err) {
      if (!isWinLockErr(err) || attempt === maxAttempts - 1) throw err;
      sleepSyncMs(35 * (attempt + 1));
    }
  }
}

// ── Registre persistant `~/.cyclade/webmcp/` & Overlays Vitesse 3 ──────────

export function defaultCycladeHomeDir(): string {
  return process.env.CYCLADE_HOME
    ? path.resolve(process.env.CYCLADE_HOME)
    : path.join(os.homedir(), '.cyclade');
}

export interface RegisteredWebMcpTool {
  mcpName: string;
  ref: string;
  siteId: string;
  siteTitle: string;
  origins: string[];
  filePath: string;
  doc: WebMcpSiteDocument;
  tool: WebMcpToolDefinition;
}

export class WebMcpRegistry {
  readonly webmcpDir: string;
  readonly overlaysDir: string;
  private readonly allowUnsigned: boolean;
  private readonly trustedPublicKeys?: string[];
  private readonly sites = new Map<string, { filePath: string; doc: WebMcpSiteDocument }>();
  private readonly flows = new Map<string, { filePath: string; doc: WebMcpFlowDocument }>();
  private readonly patches = new Map<string, WebMcpPatchOverlay>();

  constructor(opts?: {
    webmcpDir?: string;
    overlaysDir?: string;
    /** Explicit opt-in to load `.webmcp` files without a SHA-256 `integrity` hash (default `false` — fail closed). */
    allowUnsigned?: boolean;
    /** Optional list of trusted Ed25519 publisher public keys (PEM) required on loaded `.webmcp` files. */
    trustedPublicKeys?: string[];
  }) {
    const home = defaultCycladeHomeDir();
    this.webmcpDir = opts?.webmcpDir ? path.resolve(opts.webmcpDir) : path.join(home, 'webmcp');
    this.overlaysDir = opts?.overlaysDir ? path.resolve(opts.overlaysDir) : path.join(home, 'overlays');
    this.allowUnsigned = Boolean(opts?.allowUnsigned);
    this.trustedPublicKeys = opts?.trustedPublicKeys;
  }

  ensureDirs(): void {
    fs.mkdirSync(this.webmcpDir, { recursive: true });
    fs.mkdirSync(this.overlaysDir, { recursive: true });
  }

  /** Reloads all valid `.webmcp` documents (fail-closed SHA-256 integrity + duplicate ID check) and Vitesse 3 overlays from disk. */
  reload(opts?: {
    allowUnsigned?: boolean;
    trustedPublicKeys?: string[];
  }): { loadedSites: number; loadedTools: number; loadedFlows: number; errors: Array<{ file: string; errors: string[] }> } {
    this.sites.clear();
    this.flows.clear();
    this.patches.clear();
    const errors: Array<{ file: string; errors: string[] }> = [];
    const allowUnsigned = opts?.allowUnsigned ?? this.allowUnsigned;
    const trustedPublicKeys = opts?.trustedPublicKeys ?? this.trustedPublicKeys;

    if (fs.existsSync(this.webmcpDir)) {
      for (const entry of fs.readdirSync(this.webmcpDir).sort()) {
        if (!entry.endsWith('.webmcp') && !entry.endsWith('.webmcp.json')) continue;
        const fp = path.join(this.webmcpDir, entry);
        const safeCheck = isSymlinkEntrySafeFile(this.webmcpDir, fp);
        if (!safeCheck.ok) {
          if (safeCheck.error) errors.push({ file: fp, errors: [safeCheck.error] });
          continue;
        }
        try {
          const parsed = readJsonFileUtf8<Record<string, unknown>>(fp);
          const check = validateWebMcpDocument(parsed, {
            requireIntegrity: !allowUnsigned,
            ...(trustedPublicKeys?.length ? { trustedPublicKeys } : {}),
          });
          if (!check.valid) {
            errors.push({ file: fp, errors: check.errors });
            continue;
          }
          if (parsed.kind === 'site') {
            const siteDoc = parsed as unknown as WebMcpSiteDocument;
            const existing = this.sites.get(siteDoc.id);
            if (existing) {
              errors.push({
                file: fp,
                errors: [`Duplicate site id "${siteDoc.id}" (already loaded from ${path.basename(existing.filePath)})`],
              });
              continue;
            }
            this.sites.set(siteDoc.id, { filePath: fp, doc: siteDoc });
          } else if (parsed.kind === 'flow') {
            const flowDoc = parsed as unknown as WebMcpFlowDocument;
            const existingFlow = this.flows.get(flowDoc.id);
            if (existingFlow) {
              errors.push({
                file: fp,
                errors: [`Duplicate flow id "${flowDoc.id}" (already loaded from ${path.basename(existingFlow.filePath)})`],
              });
              continue;
            }
            this.flows.set(flowDoc.id, { filePath: fp, doc: flowDoc });
          }
        } catch (err) {
          errors.push({ file: fp, errors: [String(err)] });
        }
      }
    }

    if (fs.existsSync(this.overlaysDir)) {
      for (const entry of fs.readdirSync(this.overlaysDir).sort()) {
        if (!entry.endsWith('.patch.json')) continue;
        const fp = path.join(this.overlaysDir, entry);
        const safeCheck = isSymlinkEntrySafeFile(this.overlaysDir, fp);
        if (!safeCheck.ok) {
          if (safeCheck.error) errors.push({ file: fp, errors: [safeCheck.error] });
          continue;
        }
        try {
          const patch = readJsonFileUtf8<WebMcpPatchOverlay>(fp);
          const pCheck = validateWebMcpPatchOverlay(patch);
          if (!pCheck.valid) {
            errors.push({ file: fp, errors: pCheck.errors });
            continue;
          }
          const expectedFilename = `${patch.targetId}.patch.json`;
          if (entry !== expectedFilename) {
            errors.push({
              file: fp,
              errors: [`Overlay filename "${entry}" does not match targetId "${patch.targetId}" (expected "${expectedFilename}")`],
            });
            continue;
          }
          this.patches.set(patch.targetId, patch);
        } catch (err) {
          errors.push({ file: fp, errors: [err instanceof Error ? err.message : String(err)] });
        }
      }
    }

    return {
      loadedSites: this.sites.size,
      loadedTools: this.listTools().length,
      loadedFlows: this.flows.size,
      errors,
    };
  }

  getSite(siteId: string): WebMcpSiteDocument | null {
    return this.sites.get(siteId)?.doc ?? null;
  }

  getFlow(flowIdOrName: string): WebMcpFlowDocument | null {
    const direct = this.flows.get(flowIdOrName);
    if (direct) return direct.doc;
    const needle = flowIdOrName.trim().toLowerCase();
    for (const { doc } of this.flows.values()) {
      if (doc.id.toLowerCase() === needle || (doc.name && doc.name.toLowerCase() === needle)) return doc;
    }
    return null;
  }

  listFlows(opts?: { query?: string; limit?: number }): Array<{
    id: string;
    name: string;
    title?: string;
    description: string;
    filePath: string;
    doc: WebMcpFlowDocument;
  }> {
    const q = (opts?.query || '').trim().toLowerCase();
    const out: Array<{
      id: string;
      name: string;
      title?: string;
      description: string;
      filePath: string;
      doc: WebMcpFlowDocument;
    }> = [];
    for (const { filePath, doc } of this.flows.values()) {
      if (q) {
        const hay = `${doc.id} ${doc.name || ''} ${doc.title || ''} ${doc.description || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({
        id: doc.id,
        name: doc.name || doc.id,
        ...(doc.title ? { title: doc.title } : {}),
        description: doc.description || '',
        filePath,
        doc,
      });
    }
    return opts?.limit ? out.slice(0, opts.limit) : out;
  }

  findSiteByOrigin(urlOrOrigin: string): WebMcpSiteDocument | null {
    let origin = '';
    try {
      origin = new URL(urlOrOrigin).origin.toLowerCase();
    } catch {
      return null;
    }
    for (const { doc } of this.sites.values()) {
      if (isUrlConfinedToOrigins(origin, doc.origins)) return doc;
    }
    return null;
  }

  /** Saves or updates a `.webmcp` site document (strict validation + SHA-256 integrity + signed-doc overwrite protection). */
  saveSite(
    doc: WebMcpSiteDocument,
    opts?: { allowOverwriteSigned?: boolean; allowOriginMerge?: boolean },
  ): { filePath: string; doc: WebMcpSiteDocument } {
    const check = validateWebMcpDocument(doc);
    if (!check.valid) {
      throw new Error(`Refused to save invalid .webmcp document: ${check.errors.join('; ')}`);
    }
    if (!isValidSiteId(doc.id)) {
      throw new Error(`Invalid siteId "${String(doc.id)}" (path traversal or reserved filename blocked)`);
    }
    this.ensureDirs();
    const filePath = assertPathInsideDir(this.webmcpDir, path.join(this.webmcpDir, `${doc.id}.webmcp`), 'site file');
    const existing = this.sites.get(doc.id)?.doc ?? (fs.existsSync(filePath)
      ? (() => { try { return readJsonFileUtf8<WebMcpSiteDocument>(filePath); } catch { return null; } })()
      : null);
    if (existing) {
      if (existing.signature && !opts?.allowOverwriteSigned) {
        throw new Error(`Refused to overwrite Ed25519-signed .webmcp document "${doc.id}" without explicit host approval`);
      }
      if (!opts?.allowOriginMerge) {
        const addedOrigin = doc.origins.find((o) => !isUrlConfinedToOrigins(o, existing.origins ?? []));
        if (addedOrigin) {
          throw new Error(`Refused to add foreign origin "${addedOrigin}" to existing .webmcp document "${doc.id}"`);
        }
      }
    }
    const withIntegrity: WebMcpSiteDocument = {
      ...doc,
      $schema: doc.$schema || WEBMCP_SCHEMA_URL,
      integrity: computeWebMcpIntegrity(doc),
    };
    writeFileAtomicRobust(filePath, JSON.stringify(withIntegrity, null, 2) + '\n');
    this.sites.set(doc.id, { filePath, doc: withIntegrity });
    return { filePath, doc: withIntegrity };
  }

  /** Saves a local Vitesse 3 patch overlay without altering the signed `.webmcp` document (Zero-Trust validated). */
  saveAnchorPatch(
    siteId: string,
    patchKey: string,
    patchAnchor: Partial<SemanticAnchor>,
    opts?: { targetIntegrity?: string; privateKeyPem?: string; publisher?: string; keyId?: string },
  ): WebMcpPatchOverlay {
    if (!isValidSiteId(siteId)) {
      throw new Error(`Invalid siteId "${String(siteId)}" for patch overlay (path traversal or reserved filename blocked)`);
    }
    if (typeof patchKey !== 'string' || !SAFE_PATCH_KEY_RE.test(patchKey) || FORBIDDEN_KEYS.has(patchKey)) {
      throw new Error(`Invalid patchKey "${String(patchKey)}" (expected "<toolName>:<stepId>[:<fieldIndex>]")`);
    }
    if (!patchAnchor || typeof patchAnchor !== 'object' || Array.isArray(patchAnchor)) {
      throw new Error('patchAnchor must be a non-null SemanticAnchor patch object');
    }
    const ztErrors: string[] = [];
    scanZeroTrustValue(patchAnchor, '$.patchAnchor', 0, ztErrors);
    validateAnchorFields(patchAnchor, '$.patchAnchor', ztErrors);
    if (ztErrors.length > 0) {
      throw new Error(`Zero-Trust validator rejected patch overlay: ${ztErrors.join('; ')}`);
    }
    this.ensureDirs();
    const resolvedIntegrity =
      opts?.targetIntegrity ??
      this.sites.get(siteId)?.doc.integrity ??
      (() => {
        const siteFp = assertPathInsideDir(this.webmcpDir, path.join(this.webmcpDir, `${siteId}.webmcp`), 'site file');
        if (!fs.existsSync(siteFp)) return undefined;
        try {
          const d = readJsonFileUtf8<WebMcpSiteDocument>(siteFp);
          return d?.integrity;
        } catch {
          return undefined;
        }
      })();
    const existing = this.patches.get(siteId) ?? {
      targetId: siteId,
      targetIntegrity: resolvedIntegrity,
      updatedAt: new Date().toISOString(),
      anchorPatches: {},
    };
    const { signature: _droppedSig, ...existingUnsigned } = existing;
    void _droppedSig;
    let updated: WebMcpPatchOverlay = {
      ...existingUnsigned,
      targetId: siteId,
      ...(resolvedIntegrity ? { targetIntegrity: resolvedIntegrity } : existing.targetIntegrity ? { targetIntegrity: existing.targetIntegrity } : {}),
      updatedAt: new Date().toISOString(),
      anchorPatches: {
        ...existing.anchorPatches,
        [patchKey]: patchAnchor,
      },
    };
    if (opts?.privateKeyPem) {
      updated = signWebMcpPatchOverlay(updated, opts.privateKeyPem, {
        ...(opts.publisher ? { publisher: opts.publisher } : {}),
        ...(opts.keyId ? { keyId: opts.keyId } : {}),
      });
    }
    const fp = assertPathInsideDir(this.overlaysDir, path.join(this.overlaysDir, `${siteId}.patch.json`), 'overlay file');
    writeFileAtomicRobust(fp, JSON.stringify(updated, null, 2) + '\n');
    this.patches.set(siteId, updated);
    return updated;
  }

  /** Removes a single `patchKey` from a local Vitesse 3 overlay, or deletes the entire overlay file when `patchKey` is omitted. */
  deletePatch(siteId: string, patchKey?: string): boolean {
    if (!isValidSiteId(siteId)) {
      throw new Error(`Invalid siteId "${String(siteId)}" for deletePatch`);
    }
    const fp = assertPathInsideDir(this.overlaysDir, path.join(this.overlaysDir, `${siteId}.patch.json`), 'overlay file');
    if (!patchKey) {
      this.patches.delete(siteId);
      if (fs.existsSync(fp)) {
        unlinkRobust(fp);
        return true;
      }
      return false;
    }
    const existing = this.patches.get(siteId) ?? (fs.existsSync(fp)
      ? (() => { try { return readJsonFileUtf8<WebMcpPatchOverlay>(fp); } catch { return null; } })()
      : null);
    if (!existing || !existing.anchorPatches || !Object.prototype.hasOwnProperty.call(existing.anchorPatches, patchKey)) return false;
    const nextPatches = { ...existing.anchorPatches };
    delete nextPatches[patchKey];
    if (Object.keys(nextPatches).length === 0) {
      this.patches.delete(siteId);
      if (fs.existsSync(fp)) unlinkRobust(fp);
      return true;
    }
    const { signature: _droppedSig, ...rest } = existing;
    void _droppedSig;
    const updated: WebMcpPatchOverlay = {
      ...rest,
      updatedAt: new Date().toISOString(),
      anchorPatches: nextPatches,
    };
    writeFileAtomicRobust(fp, JSON.stringify(updated, null, 2) + '\n');
    this.patches.set(siteId, updated);
    return true;
  }

  getPatch(siteId: string): WebMcpPatchOverlay | null {
    return this.patches.get(siteId) ?? null;
  }

  listSites(): WebMcpSiteDocument[] {
    return [...this.sites.values()].map((s) => s.doc);
  }

  listTools(opts?: { origin?: string; query?: string; limit?: number }): RegisteredWebMcpTool[] {
    const out: RegisteredWebMcpTool[] = [];
    const wantOrigin = opts?.origin
      ? (() => {
          try { return new URL(opts.origin).origin.toLowerCase(); } catch { return opts.origin.toLowerCase(); }
        })()
      : '';
    const q = (opts?.query || '').trim().toLowerCase();

    for (const { filePath, doc } of this.sites.values()) {
      if (wantOrigin && !isUrlConfinedToOrigins(wantOrigin, doc.origins)) continue;
      for (const tool of doc.tools) {
        const mcpName = canonicalMcpToolName(doc.id, tool.name);
        const ref = `${doc.id}/${tool.name}`;
        if (q) {
          const hay = `${doc.id} ${doc.title} ${tool.name} ${tool.title || ''} ${tool.description}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        out.push({
          mcpName,
          ref,
          siteId: doc.id,
          siteTitle: doc.title,
          origins: doc.origins,
          filePath,
          doc,
          tool,
        });
      }
    }
    return opts?.limit ? out.slice(0, opts.limit) : out;
  }

  findTool(nameOrRef: string): RegisteredWebMcpTool | null {
    const needle = nameOrRef.trim().toLowerCase();
    for (const item of this.listTools()) {
      if (
        item.mcpName.toLowerCase() === needle ||
        item.ref.toLowerCase() === needle ||
        item.tool.name.toLowerCase() === needle
      ) {
        return item;
      }
    }
    return null;
  }
}
