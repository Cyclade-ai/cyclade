/**
 * `.webmcp` v1 — Core declarative types & constants (`docs/WEBMCP_SPEC.md`).
 */

import type { ControlChange } from '../brain/control-changes';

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
  relation: 'SAME_ENTITY' | 'SAME_ROW' | 'LABELS_CONTROL' | 'HEADS_GROUP' | 'CONTROLS_TARGET';
  containsText?: string;
  containsDynamic?: string;
  /** Visible heading of the record identifier column, for SAME_ROW only. */
  column?: string;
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
  /** Required act steps only. Exact, unique post-action control label. */
  controlChange?: { kind: ControlChange['kind']; label: string };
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

export type WebMcpExtractAttribute = 'text' | 'href' | 'value' | 'entity' | 'card';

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
