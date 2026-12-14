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
  action: 'click' | 'fill' | 'select' | 'toggle' | 'press_enter' | 'scroll';
  anchor?: SemanticAnchor;
  value?: string | number | boolean;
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
  }>;
  submit?: boolean;
  submitAnchor?: SemanticAnchor;
  commit?: boolean;
  expect?: WebMcpExpectation;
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
}

export interface WebMcpExtractStep {
  id: string;
  kind: 'extract';
  fields: Record<
    string,
    {
      sources: WebMcpExtractSource[];
      parseAs?: 'string' | 'number' | 'boolean' | 'array' | 'object';
    }
  >;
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
}

export type WebMcpStep =
  | WebMcpActStep
  | WebMcpFillFormStep
  | WebMcpExtractStep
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
  uses?: Record<string, { id: string; version: string }>;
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
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKeyPem).toString('base64');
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
    const ok = crypto.verify(null, Buffer.from(payload, 'utf8'), publicKeyPem, Buffer.from(s.sig, 'base64'));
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
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKeyPem).toString('base64');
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
    const ok = crypto.verify(null, Buffer.from(payload, 'utf8'), publicKeyPem, Buffer.from(s.sig, 'base64'));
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
  if (typeof doc.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,80}$/.test(doc.id)) {
    errors.push(`Invalid id: "${String(doc.id)}" (expected ^[a-z0-9][a-z0-9._-]{1,80}$)`);
  }
  if (typeof doc.version !== 'string' || !/^\d+\.\d+\.\d+/.test(doc.version)) {
    errors.push(`Invalid semver version: "${String(doc.version)}"`);
  }

  // Recursive Zero-Trust walk: zero JS, zero CSS/XPath selectors, zero literal secrets
  const walk = (node: unknown, trail: string, depth: number): void => {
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
      for (let i = 0; i < node.length; i++) walk(node[i], `${trail}[${i}]`, depth + 1);
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (FORBIDDEN_KEYS.has(k)) {
          errors.push(`Forbidden key "${k}" at ${trail}.${k} (zero CSS/XPath selectors or executable JS allowed)`);
          continue;
        }
        walk(v, `${trail}.${k}`, depth + 1);
      }
    }
  };
  walk(doc, '$', 0);

  const VALID_SITE_STEP_KINDS = new Set(['act', 'fill_form', 'extract', 'wait', 'dismiss_obstacles']);
  const VALID_ACT_ACTIONS = new Set(['click', 'fill', 'select', 'toggle', 'press_enter', 'scroll']);

  if (doc.kind === 'site') {
    if (!Array.isArray(doc.origins) || doc.origins.length === 0) {
      errors.push('kind="site" requires at least one origin in origins[]');
    } else {
      for (const o of doc.origins) {
        if (typeof o !== 'string' || !/^https?:\/\/[^/\s]+$/i.test(o)) {
          errors.push(`Invalid origin: "${String(o)}" (expected https://host[:port])`);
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
          for (let si = 0; si < t.steps.length; si++) {
            const st = t.steps[si] as Record<string, unknown> | null;
            const sTrail = `Tool "${tLabel}" steps[${si}]`;
            if (!st || typeof st !== 'object' || Array.isArray(st)) {
              errors.push(`${sTrail}: must be an object`);
              continue;
            }
            if (typeof st.kind !== 'string' || !VALID_SITE_STEP_KINDS.has(st.kind)) {
              errors.push(`${sTrail}: invalid step kind "${String(st.kind)}"`);
              continue;
            }
            if (st.kind === 'act') {
              if (typeof st.action !== 'string' || !VALID_ACT_ACTIONS.has(st.action)) {
                errors.push(`${sTrail}: invalid act action "${String(st.action)}"`);
              }
            } else if (st.kind === 'fill_form') {
              if (!Array.isArray(st.fields) || st.fields.length === 0) {
                errors.push(`${sTrail}: fill_form requires a non-empty fields[] array`);
              }
            } else if (st.kind === 'extract') {
              if (!st.fields || typeof st.fields !== 'object' || Array.isArray(st.fields)) {
                errors.push(`${sTrail}: extract requires a fields object`);
              }
            }
          }
        }
      }
    }
  } else if (doc.kind === 'flow') {
    const hasUses = Boolean(doc.uses && typeof doc.uses === 'object' && Object.keys(doc.uses as object).length > 0);
    const hasBundled = Boolean(doc.bundledSites && typeof doc.bundledSites === 'object' && Object.keys(doc.bundledSites as object).length > 0);
    if (!hasUses && !hasBundled) {
      errors.push('kind="flow" requires at least one entry in uses or bundledSites');
    }
    if (!Array.isArray(doc.steps) || doc.steps.length === 0) {
      errors.push('kind="flow" requires at least one step in steps[]');
    } else {
      const VALID_FLOW_KINDS = new Set(['call', 'fanout', 'transform', 'gate', 'forEach']);
      const checkFlowSteps = (arr: unknown[], trail: string) => {
        for (let i = 0; i < arr.length; i++) {
          const st = arr[i] as Record<string, unknown> | null;
          if (!st || typeof st !== 'object' || Array.isArray(st)) {
            errors.push(`${trail}[${i}] must be a step object`);
            continue;
          }
          if (typeof st.kind !== 'string' || !VALID_FLOW_KINDS.has(st.kind)) {
            errors.push(`${trail}[${i}] invalid flow step kind "${String(st.kind)}"`);
            continue;
          }
          if (st.kind === 'call') {
            if (typeof st.call !== 'string' || !/^[a-zA-Z0-9_-]+\.[a-z0-9_]+$/.test(st.call.trim())) {
              errors.push(`${trail}[${i}] call step requires "call" in "siteAlias.toolName" format (got "${String(st.call)}")`);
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
                if (!bv || typeof bv !== 'object' || typeof bv.call !== 'string' || !bv.call.includes('.')) {
                  errors.push(`${trail}[${i}].branches.${bName} requires "call" in "siteAlias.toolName" format`);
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
              checkFlowSteps(bodyArr, `${trail}[${i}].${Array.isArray(st.steps) ? 'steps' : 'do'}`);
            }
          }
        }
      };
      checkFlowSteps(doc.steps as unknown[], '$.steps');
    }
  }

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

/** Nom canonique MCP 2026 (`c_<site>_<tool>`, max 64 chars `^[a-z0-9_]+$`). */
export function canonicalMcpToolName(siteId: string, toolName: string): string {
  const s = siteId.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const t = toolName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  const full = `c_${s}_${t}`;
  return full.length <= 64 ? full : full.slice(0, 64).replace(/_+$/, '');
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
        try {
          const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
          const check = validateWebMcpDocument(parsed, {
            requireIntegrity: !allowUnsigned,
            ...(trustedPublicKeys?.length ? { trustedPublicKeys } : {}),
          });
          if (!check.valid) {
            errors.push({ file: fp, errors: check.errors });
            continue;
          }
          if (parsed.kind === 'site') {
            const existing = this.sites.get(parsed.id);
            if (existing) {
              errors.push({
                file: fp,
                errors: [`Duplicate site id "${parsed.id}" (already loaded from ${path.basename(existing.filePath)})`],
              });
              continue;
            }
            this.sites.set(parsed.id, { filePath: fp, doc: parsed as WebMcpSiteDocument });
          } else if (parsed.kind === 'flow') {
            const existingFlow = this.flows.get(parsed.id);
            if (existingFlow) {
              errors.push({
                file: fp,
                errors: [`Duplicate flow id "${parsed.id}" (already loaded from ${path.basename(existingFlow.filePath)})`],
              });
              continue;
            }
            this.flows.set(parsed.id, { filePath: fp, doc: parsed as WebMcpFlowDocument });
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
        try {
          const patch = JSON.parse(fs.readFileSync(fp, 'utf8')) as WebMcpPatchOverlay;
          if (patch?.targetId && patch.anchorPatches && typeof patch.anchorPatches === 'object') {
            this.patches.set(patch.targetId, patch);
          }
        } catch {
          // ignore corrupted overlay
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
      if (doc.origins.some((o) => o.toLowerCase() === origin)) return doc;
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
    this.ensureDirs();
    const filePath = path.join(this.webmcpDir, `${doc.id}.webmcp`);
    const existing = this.sites.get(doc.id)?.doc ?? (fs.existsSync(filePath)
      ? (() => { try { return JSON.parse(fs.readFileSync(filePath, 'utf8')) as WebMcpSiteDocument; } catch { return null; } })()
      : null);
    if (existing) {
      if (existing.signature && !opts?.allowOverwriteSigned) {
        throw new Error(`Refused to overwrite Ed25519-signed .webmcp document "${doc.id}" without explicit host approval`);
      }
      if (!opts?.allowOriginMerge) {
        const existingOrigins = new Set((existing.origins ?? []).map((o) => o.toLowerCase()));
        const addedOrigin = doc.origins.find((o) => !existingOrigins.has(o.toLowerCase()));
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
    fs.writeFileSync(filePath, JSON.stringify(withIntegrity, null, 2) + '\n', 'utf8');
    this.sites.set(doc.id, { filePath, doc: withIntegrity });
    return { filePath, doc: withIntegrity };
  }

  /** Saves a local Vitesse 3 patch overlay without altering the signed `.webmcp` document. */
  saveAnchorPatch(siteId: string, patchKey: string, patchAnchor: Partial<SemanticAnchor>): WebMcpPatchOverlay {
    if (typeof siteId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,80}$/.test(siteId)) {
      throw new Error(`Invalid siteId "${String(siteId)}" for patch overlay (path traversal blocked)`);
    }
    this.ensureDirs();
    const existing = this.patches.get(siteId) ?? {
      targetId: siteId,
      targetIntegrity: this.sites.get(siteId)?.doc.integrity,
      updatedAt: new Date().toISOString(),
      anchorPatches: {},
    };
    const updated: WebMcpPatchOverlay = {
      ...existing,
      updatedAt: new Date().toISOString(),
      anchorPatches: {
        ...existing.anchorPatches,
        [patchKey]: patchAnchor,
      },
    };
    const fp = path.join(this.overlaysDir, `${siteId}.patch.json`);
    fs.writeFileSync(fp, JSON.stringify(updated, null, 2) + '\n', 'utf8');
    this.patches.set(siteId, updated);
    return updated;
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
      if (wantOrigin && !doc.origins.some((o) => o.toLowerCase() === wantOrigin)) continue;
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
