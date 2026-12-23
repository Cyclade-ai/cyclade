/**
 * Declarative `CausalTraceBuffer -> .webmcp v1` trace reducer.
 *
 * Handles session scoping, dead-branch & back() pruning, origin confinement,
 * validation-retry pruning, backward causal dependency tracking, fill coalescing,
 * and obstacle click classification.
 */

import type { CycladeWorld } from '../brain/world';
import { foldLabel as foldCmp } from '../labels';
import {
  CMP_CONSENT_PHRASE_RE,
  CMP_REJECT_PHRASE_RE,
  PICKER_OR_FORM_CTA_RE,
  PURE_DISMISS_PHRASE_RE,
} from '../shared/obstacles';
import { foldAsciiLower, trimCharLinear, trimTrailingCharLinear } from '../shared/text-norm';
import { isValidSiteId } from './schema-regex';
import type {
  SemanticAnchor,
  WebMcpExtractFilter,
  WebMcpSiteDocument,
  WebMcpToolDefinition,
} from './schema-types';

export interface RecordedTraceEntry {
  ts: number;
  kind:
    | 'goto'
    | 'click'
    | 'fill'
    | 'fill_form'
    | 'search'
    | 'press'
    | 'scroll'
    | 'upload'
    | 'back'
    | 'wait'
    | 'dismiss_obstacle'
    | 'extract'
    | 'webmcp_native';
  url: string;
  origin: string;
  succeeded: boolean;
  /** Never downgrade an in-page conditional action to a regular replay click. */
  requiresRowCheck?: true;
  requiresFieldCheck?: true;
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
  /** Scroll direction (`kind === 'scroll'`). */
  scrollDirection?: 'up' | 'down' | 'left' | 'right' | 'top' | 'bottom';
  /** Optional scroll Y offset in pixels (`kind === 'scroll'`). */
  scrollY?: number;
  /** Basename(s) recorded by trace-only `'upload'` marker (local file paths are NEVER emitted into `.webmcp`). */
  uploadFiles?: string[];
  /** Wait duration in milliseconds (`kind === 'wait'`). */
  durationMs?: number;
  /** Optional alias for `durationMs` (`kind === 'wait'`). */
  ms?: number;
  /** Vrai si Cyclade-1 (`COMMIT_ACTION` / `COMMIT_CTA`) ou soumission irréversible détectée. */
  commit?: boolean;
  /** True when a non-telemetry mutating HTTP request (`POST`/`PUT`/`PATCH`/`DELETE`) fired during this action. */
  mutatedHttp?: boolean;
  /** Preuve observée après l'action (texte / URL / deltas). */
  afterUrl?: string;
  afterTextHint?: string;
  /** Causal telemetry recorded by browser trace hooks (`CrossTimeMagno` / overlay transitions). */
  openedOverlay?: boolean;
  revealedNodesCount?: number;
  unlockedControl?: boolean;
  noOp?: boolean;
  wasBlockingOverlay?: boolean;
  targetInOverlay?: boolean;
  /** True when the action revealed a client/server validation error (`ALERT_ERROR` / `ERROR_APPEARED` / HTTP `4xx`). */
  validationErrorAppeared?: boolean;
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
      try {
        origin = new URL(entry.url).origin;
      } catch {
        origin = '';
      }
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
  /** Declarative per-output-key extraction filters. */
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

function trimLeadingNonAlnum(raw: string): string {
  let start = 0;
  while (start < raw.length) {
    const code = raw.charCodeAt(start);
    const isDigit = code >= 48 && code <= 57;
    const isLower = code >= 97 && code <= 122;
    if (isDigit || isLower) break;
    start++;
  }
  return raw.slice(start);
}

export function deriveSiteIdFromOrigin(originOrUrl: string): string {
  try {
    const rawHost = new URL(originOrUrl).hostname.toLowerCase();
    const unbracketed = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
    const withoutWww = unbracketed.startsWith('www.') ? unbracketed.slice(4) : unbracketed;
    const host = trimTrailingCharLinear(withoutWww, '.');
    if (host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1') {
      return 'local.dev';
    }
    let candidate = '';
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      candidate = `ip.${host}`;
    } else if (host.includes(':')) {
      const cleanV6 = trimCharLinear(host.replace(/[^a-z0-9]+/g, '-'), '-');
      candidate = `ipv6.${cleanV6 || 'host'}`;
    } else {
      const parts = host.split('.').filter(Boolean);
      if (parts.length >= 2) {
        candidate = parts.reverse().join('.').replace(/[^a-z0-9._-]/g, '-');
      } else {
        const cleanSingle = trimCharLinear(host.replace(/[^a-z0-9._-]/g, '-'), '.');
        candidate = isValidSiteId(cleanSingle) ? cleanSingle : `intranet.${trimLeadingNonAlnum(cleanSingle) || 'host'}`;
      }
    }
    candidate = trimTrailingCharLinear(candidate.slice(0, 80), '.');
    if (!isValidSiteId(candidate)) {
      const prefixed = trimTrailingCharLinear(`site.${trimLeadingNonAlnum(candidate) || 'host'}`.slice(0, 80), '.');
      return isValidSiteId(prefixed) ? prefixed : 'web.site';
    }
    return candidate;
  } catch {
    return 'web.site';
  }
}

export function normalizeToolName(raw: string): string {
  const clean = trimCharLinear(
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, '_'),
    '_',
  ).slice(0, 48);
  return clean || 'web_action';
}

export function slugifyParamKey(hint: string, fallback: string): string {
  const clean = trimCharLinear(
    foldAsciiLower(hint || '').replace(/[^a-z0-9]+/g, '_'),
    '_',
  ).slice(0, 32);
  return clean.length >= 2 ? clean : fallback;
}

export function classifyObstacleClick(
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

  if (CMP_REJECT_PHRASE_RE.test(label)) return { isObstacle: true, prefer: 'reject' };
  if (CMP_CONSENT_PHRASE_RE.test(label)) return { isObstacle: true, prefer: 'reject' };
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

const TEXT_FIELD_ROLE_FAMILY = new Set([
  'TEXT_INPUT',
  'SEARCH_INPUT',
  'PASSWORD_INPUT',
  'NUMERIC_CURRENCY_INPUT',
  'DATE_TIME_INPUT',
  'COMBOBOX_ASYNC',
]);
const BUTTON_CTA_ROLE_FAMILY = new Set(['ACTION_BUTTON', 'PRIMARY_CTA', 'COMMIT_CTA']);

function anchorRoleFamily(anchor: SemanticAnchor): string {
  const r = anchor.role40 || '';
  if (TEXT_FIELD_ROLE_FAMILY.has(r)) return 'TEXT_FIELD';
  if (BUTTON_CTA_ROLE_FAMILY.has(r)) return 'BUTTON_CTA';
  return r || (anchor.roleHint || '').toLowerCase();
}

function sameRecord(a: SemanticAnchor, b: SemanticAnchor): boolean {
  return (
    a.relativeTo?.relation === b.relativeTo?.relation &&
    a.relativeTo?.column === b.relativeTo?.column &&
    a.relativeTo?.containsText === b.relativeTo?.containsText &&
    a.relativeTo?.containsDynamic === b.relativeTo?.containsDynamic
  );
}

function sameFillTarget(a: SemanticAnchor | undefined, b: SemanticAnchor | undefined): boolean {
  if (!a || !b) return false;
  const la = foldCmp(a.label);
  if (!la || la !== foldCmp(b.label)) return false;
  return (
    sameRecord(a, b) &&
    anchorRoleFamily(a) === anchorRoleFamily(b) &&
    (a.roleHint || '') === (b.roleHint || '') &&
    (a.inputKind || '') === (b.inputKind || '') &&
    (a.stableAttrHint || '') === (b.stableAttrHint || '') &&
    (a.siblingIndex ?? -1) === (b.siblingIndex ?? -1)
  );
}

function getSingleFillAnchor(e: RecordedTraceEntry | undefined): SemanticAnchor | undefined {
  if (!e) return undefined;
  if (e.kind === 'fill') return e.anchor;
  if (e.kind === 'fill_form' && !e.anchor && e.formFields?.length === 1) return e.formFields[0].anchor;
  return undefined;
}

function sameClickTarget(a: RecordedTraceEntry, b: RecordedTraceEntry): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'press') return (a.key || '').toLowerCase() === (b.key || '').toLowerCase();
  if (!a.anchor || !b.anchor) return false;
  const la = foldCmp(a.anchor.label);
  if (!la || la !== foldCmp(b.anchor.label)) return false;
  return (
    sameRecord(a.anchor, b.anchor) &&
    anchorRoleFamily(a.anchor) === anchorRoleFamily(b.anchor) &&
    (a.anchor.zoneHint || '') === (b.anchor.zoneHint || '') &&
    (a.anchor.section || '') === (b.anchor.section || '')
  );
}

function entryOriginLower(e: RecordedTraceEntry): string {
  if (e.origin) return e.origin.toLowerCase();
  if (e.url) {
    try {
      return new URL(e.url).origin.toLowerCase();
    } catch {
      return '';
    }
  }
  return '';
}

/**
 * Reduces a raw session trace into causally-required, origin-scoped, retry-free entries
 * ready for declarative `.webmcp` step emission.
 */
export function reduceTraceEntries(
  traceEntries: RecordedTraceEntry[],
  allowOriginMerge?: boolean,
): { effectiveEntries: RecordedTraceEntry[]; prunedSteps: number } {
  let anchorGotoIdx = -1;
  for (let i = traceEntries.length - 1; i >= 0; i--) {
    if (traceEntries[i].succeeded && traceEntries[i].kind === 'goto') {
      const hasFollowUp = traceEntries
        .slice(i + 1)
        .some((x) => x.succeeded && x.kind !== 'dismiss_obstacle' && x.kind !== 'goto' && x.kind !== 'back');
      if (hasFollowUp) {
        anchorGotoIdx = i;
        break;
      }
    }
  }
  let startIdx = Math.max(0, anchorGotoIdx);
  if (anchorGotoIdx > 0) {
    const targetOrigin = entryOriginLower(traceEntries[anchorGotoIdx]);
    if (targetOrigin) {
      let curStart = anchorGotoIdx;
      for (let i = anchorGotoIdx - 1; i >= 0; i--) {
        const prevOrigin = entryOriginLower(traceEntries[i]);
        if (prevOrigin && prevOrigin !== targetOrigin) break;
        if (traceEntries[i].succeeded && traceEntries[i].kind === 'goto') {
          const between = traceEntries.slice(i + 1, curStart);
          const hasSubstantiveBetween = between.some(
            (x) =>
              x.succeeded &&
              (x.commit === true ||
                x.kind === 'extract' ||
                x.kind === 'webmcp_native' ||
                x.kind === 'upload' ||
                (traceEntries[i].url !== traceEntries[curStart].url &&
                  x.kind !== 'dismiss_obstacle' &&
                  x.kind !== 'goto' &&
                  x.kind !== 'back' &&
                  x.kind !== 'wait')),
          );
          if (hasSubstantiveBetween) curStart = i;
          else break;
        }
      }
      startIdx = curStart;
    }
  }
  const scopedEntries = traceEntries.slice(startIdx);
  let prunedSteps = startIdx;
  const rawValid: RecordedTraceEntry[] = [];

  for (const e of scopedEntries) {
    if (!e.succeeded || e.kind === 'dismiss_obstacle') {
      prunedSteps++;
      continue;
    }
    rawValid.push(e);
  }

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
        const branchSlice = backPruned.slice(rewindIdx);
        const hasSubstantiveWork = branchSlice.some(
          (x) =>
            x.commit === true ||
            x.kind === 'extract' ||
            x.kind === 'webmcp_native' ||
            x.kind === 'upload' ||
            (x.kind === 'fill_form' && Boolean(x.anchor)),
        );
        if (!hasSubstantiveWork) {
          prunedSteps += backPruned.length - rewindIdx + 1;
          backPruned.splice(rewindIdx);
          continue;
        }
      }
      if (e.afterUrl && e.url && e.afterUrl !== e.url) {
        backPruned.push(e);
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

  const primaryOrigin =
    backPruned.find((e) => e.kind === 'goto' && e.origin && /^https?:\/\//i.test(e.origin))?.origin ||
    backPruned.find((e) => e.origin && /^https?:\/\//i.test(e.origin))?.origin ||
    '';
  const originScopedEntries =
    primaryOrigin && !allowOriginMerge
      ? backPruned.filter((e) => !e.origin || e.origin.toLowerCase() === primaryOrigin.toLowerCase())
      : backPruned;
  const candidateEntries = originScopedEntries.length > 0 ? originScopedEntries : backPruned;
  prunedSteps += backPruned.length - candidateEntries.length;

  const validationRetryIndices = new Set<number>();
  for (let i = 0; i < candidateEntries.length; i++) {
    const e = candidateEntries[i];
    const isSubmitLikeAction =
      e.kind === 'click' ||
      (e.kind === 'press' && Boolean(e.key && /^(?:enter|return|numpadenter)$/i.test(e.key.trim())));
    if (!isSubmitLikeAction) continue;
    if (e.afterUrl && e.url && e.afterUrl !== e.url) continue;
    if (
      e.openedOverlay === true ||
      e.anchor?.causalEffect === 'OPEN_OVERLAY' ||
      e.anchor?.role40 === 'DISCLOSURE_TOGGLE' ||
      e.anchor?.role40 === 'TAB' ||
      e.anchor?.role40 === 'PAGINATION'
    ) {
      continue;
    }
    let hasInterveningFill = false;
    let foundLaterSameSubmit = false;
    for (let k = i + 1; k < candidateEntries.length; k++) {
      const nxt = candidateEntries[k];
      if (nxt.kind === 'goto' || nxt.kind === 'back' || nxt.kind === 'extract') break;
      if (nxt.url && e.url && nxt.url !== e.url) break;
      if (sameClickTarget(e, nxt)) {
        if (e.validationErrorAppeared === true || hasInterveningFill) {
          foundLaterSameSubmit = true;
        }
        break;
      }
      if (nxt.kind === 'fill' || nxt.kind === 'fill_form') {
        hasInterveningFill = true;
      } else if (nxt.kind === 'click' || nxt.kind === 'press') {
        if (e.validationErrorAppeared !== true) break;
      }
    }
    if (foundLaterSameSubmit) validationRetryIndices.add(i);
  }

  const causallyRequired = new Set<number>();
  for (let i = 0; i < candidateEntries.length; i++) {
    if (validationRetryIndices.has(i)) continue;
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
        if (validationRetryIndices.has(j)) continue;
        const prev = candidateEntries[j];
        if (prev.kind === 'goto') break;
        if (prev.url && e.url && prev.url !== e.url) break;
        if (prev.kind === 'click' || prev.kind === 'press') {
          causallyRequired.add(j);
          break;
        }
      }
    }
    if (
      e.kind === 'wait' &&
      ((Number(e.durationMs ?? e.ms) || 0) >= 200 || Boolean(e.afterUrl && e.url && e.afterUrl !== e.url))
    ) {
      for (let j = i - 1; j >= 0; j--) {
        if (validationRetryIndices.has(j)) continue;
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

  const effectiveEntries: RecordedTraceEntry[] = [];
  for (let i = 0; i < candidateEntries.length; i++) {
    const e = candidateEntries[i];
    if (validationRetryIndices.has(i)) {
      prunedSteps++;
      continue;
    }
    if (
      (e.kind === 'click' || e.kind === 'press') &&
      e.noOp === true &&
      !causallyRequired.has(i) &&
      (!e.afterUrl || e.afterUrl === e.url)
    ) {
      prunedSteps++;
      continue;
    }
    let mergedEntry = e;
    const curFillAnchor = getSingleFillAnchor(mergedEntry);
    if (curFillAnchor) {
      for (let j = effectiveEntries.length - 1; j >= 0; j--) {
        const prev = effectiveEntries[j];
        if (prev.url !== mergedEntry.url) break;
        if (
          prev.kind !== 'fill' &&
          prev.kind !== 'fill_form' &&
          prev.kind !== 'wait' &&
          prev.kind !== 'scroll' &&
          prev.kind !== 'upload'
        ) {
          break;
        }
        if (prev.openedOverlay === true || (prev.kind === 'fill_form' && Boolean(prev.anchor))) {
          break;
        }
        const prevFillAnchor = getSingleFillAnchor(prev);
        if (prevFillAnchor && sameFillTarget(prevFillAnchor, curFillAnchor)) {
          if (prev.mutatedHttp || prev.commit) {
            mergedEntry = {
              ...mergedEntry,
              ...(prev.mutatedHttp ? { mutatedHttp: true } : {}),
              ...(prev.commit ? { commit: true } : {}),
            };
          }
          effectiveEntries.splice(j, 1);
          prunedSteps++;
        }
      }
    }
    effectiveEntries.push(mergedEntry);
  }

  return { effectiveEntries, prunedSteps };
}
