/**
 * `.webmcp` v1 — Zero-Trust structural validator for site docs, flow docs, and Vitesse 3 patch overlays.
 */

import { CONTROL_CHANGE_KINDS } from '../brain/control-changes';
import { computeWebMcpIntegrity, verifyWebMcpSignature } from './schema-crypto';
import {
  FORBIDDEN_CODE_PATTERNS,
  FORBIDDEN_KEYS,
  SAFE_PATCH_KEY_RE,
  detectLiteralSecret,
  isValidOriginString,
  isValidSiteId,
  validateSafeDeclarativeRegex,
} from './schema-regex';
import {
  MAX_FLOW_STEPS,
  MAX_FOREACH_DEPTH,
  MAX_SITE_STEPS,
  VALID_WEBMCP_REGIONS,
  WEBMCP_SPEC_VERSION,
  type SemanticAnchor,
  type SemanticAnchorRelativeTo,
  type ValidationOptions,
  type ValidationResult,
  type WebMcpDocument,
  type WebMcpExpectation,
  type WebMcpRegionFilter,
  type WebMcpSiteDocument,
} from './schema-types';

const VALID_WEBMCP_REGIONS_LIST = [...VALID_WEBMCP_REGIONS].join(', ');
const VALID_ANCHOR_MATCH_MODES = new Set(['semantic', 'dynamic_option', 'dynamic_text']);
const VALID_EXTRACT_ATTRS = new Set(['text', 'href', 'value', 'entity', 'card']);

export function webMcpPatchTarget(
  doc: WebMcpSiteDocument,
  patchKey: string,
): { anchor: SemanticAnchor; commit: boolean } | undefined {
  if (!SAFE_PATCH_KEY_RE.test(patchKey)) return;
  const [name, id, suffix] = patchKey.split(':');
  const tool = doc.tools.find((t) => t.name === name);
  if (!tool) return;
  const fragment = tool.entry.kind === 'fragment' ? doc.fragments?.[tool.entry.fragment]?.steps : undefined;
  const matches = [...(fragment ?? []), ...tool.steps].filter((step) => step.id === id);
  if (matches.length !== 1) return;
  const step = matches[0];
  if (step.kind === 'fill_form') {
    // Keep the legacy unsuffixed key only when replay has an unambiguous default.
    const submit = suffix === 'submit' || (suffix === undefined && !!step.submitAnchor);
    const field = suffix === undefined && step.fields.length === 1 ? '0' : suffix;
    const anchor = submit
      ? step.submitAnchor
      : field && /^(?:0|[1-9]\d*)$/.test(field)
        ? step.fields[Number(field)]?.anchor
        : undefined;
    if (anchor) return { anchor, commit: submit && !!step.commit };
  } else if (suffix === undefined && (step.kind === 'act' || step.kind === 'dismiss_obstacles') && step.anchor) {
    return { anchor: step.anchor, commit: step.kind === 'act' && !!step.commit };
  }
}

/** A local repair may change the control, never the record or a required input binding. */
export function constrainAnchorPatch(original: SemanticAnchor, patch: Partial<SemanticAnchor>): Partial<SemanticAnchor> {
  const safe = { ...patch };
  // Do not store a live row id over {{input.id}}, or let a pre-existing overlay do so at replay.
  if (original.relativeTo || /\{\{\s*input[.:]/.test(original.label)) delete safe.relativeTo;
  const keys = (value: string) =>
    Array.from(value.matchAll(/\{\{\s*input[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g), (m) => m[1])
      .sort()
      .join('|');
  const bindings = keys(original.label ?? '');
  if (bindings && safe.label !== undefined && keys(safe.label) !== bindings) {
    throw new Error('A repair must retain the input placeholders of the target label.');
  }
  if (bindings || original.aliases?.some((alias) => keys(alias))) delete safe.aliases;
  return safe;
}

export function scanZeroTrustValue(node: unknown, trail: string, depth: number, errors: string[]): void {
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

export function validateAnchorFields(anchor: unknown, trail: string, errors: string[]): void {
  if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) return;
  const a = anchor as Record<string, unknown>;
  const rel = a.relativeTo as SemanticAnchorRelativeTo | undefined;
  if (
    rel?.column !== undefined &&
    (rel.relation !== 'SAME_ROW' ||
      typeof rel.column !== 'string' ||
      !rel.column.trim() ||
      rel.column.length > 64 ||
      /[{}]/.test(rel.column))
  ) {
    errors.push(`${trail}.relativeTo.column: expected a literal SAME_ROW header of 1–64 characters`);
  }
  if (rel?.relation === 'SAME_ROW') {
    const value = rel.containsDynamic ?? rel.containsText;
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > 160 ||
      (rel.containsDynamic !== undefined && rel.containsText !== undefined) ||
      (rel.containsText !== undefined && value.includes('{{'))
    ) {
      errors.push(`${trail}.relativeTo: SAME_ROW requires one exact visible key in containsText or containsDynamic`);
    }
  }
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

/** Shared by document validation and direct SDK replay before any actions run. */
export function controlChangeExpectationError(step: unknown): string | undefined {
  const st = step as { kind?: string; action?: string; optional?: boolean; expect?: WebMcpExpectation };
  const expected = st?.expect?.controlChange;
  if (expected === undefined) return;
  if (st.kind !== 'act' || st.optional || !['click', 'fill', 'select', 'toggle', 'press_enter', 'press'].includes(st.action ?? '')) {
    return 'requires a non-optional click, fill, select, toggle or key press';
  }
  if (!expected || !CONTROL_CHANGE_KINDS.includes(expected.kind)) return 'unknown control change kind';
  if (typeof expected.label !== 'string' || !expected.label.trim() || expected.label.length > 120 || expected.label.includes('{{')) {
    return 'requires a literal control label of 1–120 characters';
  }
  if (Object.keys(expected).some((key) => key !== 'kind' && key !== 'label')) return 'only kind and label are supported';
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
    errors.push(`${trail}.extract: invalid attribute "${String(s.extract)}" (expected "text", "href", "value", "entity", or "card")`);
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

const VALID_SITE_STEP_KINDS = new Set(['act', 'fill_form', 'extract', 'navigate', 'wait', 'dismiss_obstacles']);
const VALID_ACT_ACTIONS = new Set(['click', 'fill', 'select', 'toggle', 'press_enter', 'press', 'scroll', 'back']);
const VALID_FLOW_KINDS = new Set(['call', 'fanout', 'transform', 'gate', 'forEach']);
const MISTYPED_ARG_KEYS = ['input', 'with'] as const;

function validateSiteSteps(stepList: unknown[], ownerLabel: string, errors: string[]): void {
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
    const changeError = controlChangeExpectationError(st);
    if (changeError) errors.push(`${sTrail}.expect.controlChange: ${changeError}`);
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
}

function validateSiteDocumentBody(doc: Record<string, unknown>, errors: string[]): void {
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
        validateSiteSteps(fv.steps, `Fragment "${fragName}"`, errors);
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
        validateSiteSteps(t.steps, `Tool "${tLabel}"`, errors);
      }
    }
  }
}

function validateFlowDocumentBody(doc: Record<string, unknown>, errors: string[]): void {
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
          const mistyped = typeof rObj.siteId === 'string' ? 'siteId' : typeof rObj.site === 'string' ? 'site' : null;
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
    return;
  }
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
      if (typeof st.id !== 'string' || !st.id.trim() || st.id !== st.id.trim()) {
        errors.push(`${trail}[${i}].id must be a non-empty string without leading or trailing whitespace`);
      } else if (FORBIDDEN_KEYS.has(st.id)) {
        errors.push(`${trail}[${i}].id: forbidden step id "${st.id}"`);
      } else if (seenFlowStepIds.has(st.id)) {
        errors.push(`${trail}[${i}].id: duplicate flow step id "${st.id}"`);
      } else {
        seenFlowStepIds.add(st.id);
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

  if (doc.kind === 'site') {
    validateSiteDocumentBody(doc, errors);
  } else if (doc.kind === 'flow') {
    validateFlowDocumentBody(doc, errors);
  }

  // Structural validation of Ed25519 signature envelope whenever present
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
