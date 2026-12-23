/**
 * CYCLADE WEBMCP — Replay types, template/secret interpolation, anchor binding, and result builders.
 */

import type { CycladeWorld } from '../brain/world';
import { FORBIDDEN_PROTO_KEYS } from '../security/redact';
import type { HealRequest } from './anchor-learn';
import type { SemanticAnchor, WebMcpPatchOverlay, WebMcpStep } from './schema-types';
import { constrainAnchorPatch } from './schema-validate';

/** Structural page contract satisfied by `CycladePage` (breaks `browser <-> webmcp` cycle). */
export interface WebMcpReplayPage {
  readonly world?: CycladeWorld | null | undefined;
  readonly trace?: { pause?: () => void; resume?: () => void } | undefined;
  observe(): Promise<{ world: CycladeWorld }>;
  goto(url: string, opts?: { trustedEntry?: boolean }): Promise<{ world: CycladeWorld }>;
  click(
    target: string | number,
    opts?: { confirmCommit?: boolean; forbidCommit?: boolean },
  ): Promise<{ world: CycladeWorld; ok?: boolean; blocked?: string; unlockedBy?: string[] }>;
  type(
    target: string | number,
    text: string,
    opts?: { confirmCommit?: boolean; forbidCommit?: boolean; sensitive?: boolean; secretAlias?: string },
  ): Promise<{ world: CycladeWorld; ok?: boolean; blocked?: string }>;
  select(
    target: string | number,
    option: string,
    opts?: { confirmCommit?: boolean; forbidCommit?: boolean },
  ): Promise<{ world: CycladeWorld; ok?: boolean }>;
  toggle(
    target: string | number,
    desired?: boolean,
    opts?: { confirmCommit?: boolean; forbidCommit?: boolean },
  ): Promise<{ world: CycladeWorld; ok?: boolean }>;
  press(
    key: string,
    opts?: { confirmCommit?: boolean; forbidCommit?: boolean },
  ): Promise<{ world: CycladeWorld; ok?: boolean }>;
  scroll(direction?: 'down' | 'up' | 'top' | 'bottom', amountPx?: number, toY?: number): Promise<{ world: CycladeWorld }>;
  wait?(ms: number): Promise<{ world: CycladeWorld }>;
  back?(): Promise<{ world: CycladeWorld }>;
  focusNode(target: string | number, expectedValue?: string): Promise<boolean>;
  networkJson(limit?: number): Array<{ data: unknown }>;
  callNativeWebMcp(
    name: string,
    args?: Record<string, unknown>,
    opts?: { confirmCommit?: boolean; forbidCommit?: boolean },
  ): Promise<{ ok: boolean; result?: unknown; error?: string; untrustedContent?: boolean }>;
  getCommitGateHandler?():
    | ((req: { action: string; target: string; url: string; reason: string }) => Promise<boolean> | boolean)
    | undefined;
  getNavigationSecurityPolicy?(): {
    allowLocalhost?: boolean;
    allowedLoopbackOrigins?: ReadonlySet<string>;
    allowPrivateNetwork?: boolean;
    allowedPrivateOrigins?: readonly string[];
    blockedLoopbackPorts?: ReadonlySet<number>;
    ignoreHTTPSErrors?: boolean;
  };
  registerTaintedSecret?(secret: string): void;
  consumeDialogs?(): Array<{ dialogType: string; message: string; accepted: boolean; promptText?: string }>;
  close?(): Promise<void>;
}

export interface WebMcpReplayContext {
  page: WebMcpReplayPage;
  confirmCommit?: boolean | undefined;
  /** When `false` (e.g. a flow declaring `permissions.allowCommit: false`), unconditionally blocks all Commit Gates without invoking `onCommitGate` or honoring `confirmCommit`. */
  allowCommit?: boolean | undefined;
  allowLocalhost?: boolean | undefined;
  /** Opt-in to allow corporate/private intranet targets (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  allowPrivateNetwork?: boolean | undefined;
  /** Fine-grained corporate intranet allowlist (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  allowedPrivateOrigins?: readonly string[] | undefined;
  /** Self-signed corporate TLS opt-in (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  ignoreHTTPSErrors?: boolean | undefined;
  /** Verify SHA-256 `doc.integrity` fail-closed (default `true`; pass `false` explicitly for unsigned in-memory fixtures). */
  verifyIntegrity?: boolean | undefined;
  /** Optional trusted Ed25519 publisher public keys (PEM); when non-empty, require a valid signature. */
  trustedPublicKeys?: string[] | undefined;
  /** Optional anchor confidence threshold override (safely clamped to `[0.55, 0.98]`, default `0.78`). */
  minScore?: number | undefined;
  /** Optional anchor disambiguation margin override (safely clamped to `[0.04, 0.40]`, default `0.15`). */
  minMargin?: number | undefined;
  onCommitGate?:
    | ((req: {
        action: string;
        target: string;
        url: string;
        reason: string;
      }) => Promise<boolean> | boolean)
    | undefined;
  resolveSecret?: ((alias: string) => Promise<string | null> | string | null) | undefined;
  patchOverlay?: WebMcpPatchOverlay | null | undefined;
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

export interface ReplayResultFactory {
  ok: (
    url: string,
    extra?: Partial<Pick<WebMcpExecutionResult, 'speed' | 'untrustedContent' | 'warnings'>>,
  ) => WebMcpExecutionResult;
  fail: (
    status: Exclude<WebMcpExecutionResult['status'], 'ok'>,
    url: string,
    extra?: Partial<
      Pick<WebMcpExecutionResult, 'speed' | 'error' | 'healRequest' | 'commitGate' | 'antiBot' | 'warnings'>
    >,
  ) => WebMcpExecutionResult;
}

export function createReplayResultFactory(
  siteId: string,
  toolName: string,
  outputs: Record<string, unknown>,
  steps: WebMcpStepTrace[],
  t0: number,
): ReplayResultFactory {
  return {
    ok(url, extra) {
      return {
        ok: true,
        status: 'ok',
        speed: extra?.speed ?? 2,
        siteId,
        toolName,
        outputs,
        steps,
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url,
        ...(extra?.untrustedContent ? { untrustedContent: true } : {}),
        ...(extra?.warnings && extra.warnings.length > 0 ? { warnings: extra.warnings } : {}),
      };
    },
    fail(status, url, extra) {
      return {
        ok: false,
        status,
        speed: extra?.speed ?? 2,
        siteId,
        toolName,
        outputs,
        steps,
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url,
        ...(extra?.healRequest ? { healRequest: extra.healRequest } : {}),
        ...(extra?.commitGate ? { commitGate: extra.commitGate } : {}),
        ...(extra?.antiBot ? { antiBot: extra.antiBot } : {}),
        ...(extra?.warnings && extra.warnings.length > 0 ? { warnings: extra.warnings } : {}),
        ...(extra?.error !== undefined ? { error: extra.error } : {}),
      };
    },
  };
}

export function safeOwnProp<T>(obj: Record<string, T>, key: string): T | undefined {
  if (FORBIDDEN_PROTO_KEYS.has(key)) return undefined;
  return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
}

export function hasSecretPlaceholder(raw: unknown): boolean {
  return typeof raw === 'string' && /\{\{\s*secret[.:][a-zA-Z0-9_.-]+\s*\}\}/.test(raw);
}

export function extractSecretAlias(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const m = /\{\{\s*secret[.:]([a-zA-Z0-9_.-]+)\s*\}\}/.exec(raw);
  return m ? m[1] : undefined;
}

export function interpolateTemplate(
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

export function interpolateUrlTemplate(
  rawUrl: string,
  args: Record<string, unknown>,
  secrets: Record<string, string>,
  requiredInputKeys?: ReadonlySet<string>,
): string {
  const fullRe = /^\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}$/;
  const fm = fullRe.exec(rawUrl.trim());
  if (fm) {
    const [, kind, key] = fm;
    if (kind === 'input' && requiredInputKeys?.has(key)) {
      const v = safeOwnProp(args, key);
      if (v === undefined || v === null || !String(v).trim()) {
        throw new Error(`Missing required input: ${key}`);
      }
    }
    return String(interpolateTemplate(rawUrl, args, secrets));
  }
  return rawUrl.replace(/\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, kind, key) => {
    const v = kind === 'secret' ? safeOwnProp(secrets, key) : safeOwnProp(args, key);
    if (kind === 'input' && requiredInputKeys?.has(key)) {
      if (v === undefined || v === null || !String(v).trim()) {
        throw new Error(`Missing required input: ${key}`);
      }
    }
    if (v === undefined || v === null) return '';
    return encodeURIComponent(String(v));
  });
}

export async function resolveSecrets(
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
    if (FORBIDDEN_PROTO_KEYS.has(a)) continue;
    const v = resolver ? await resolver(a) : null;
    if (v === null || v === undefined) {
      throw new Error(`Required secret "{{secret:${a}}}" not found in local secret resolver.`);
    }
    out[a] = v;
  }
  return out;
}

export function findForbiddenSecretInAnchorRelativeTo(steps: readonly WebMcpStep[]): string | null {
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

export function getWorldAntiBot(world: CycladeWorld): { blocked: boolean; kind?: string; reason: string } | null {
  const sig = (
    world as CycladeWorld & { pageSignals?: { antiBot?: { blocked: boolean; kind?: string; reason?: string } } }
  ).pageSignals?.antiBot;
  if (sig?.blocked) {
    return { blocked: true, ...(sig.kind ? { kind: sig.kind } : {}), reason: sig.reason || 'WAF / anti-bot challenge' };
  }
  return null;
}

/** Bind a proposed repair exactly as replay would, without dispatching a gesture. */
export function bindWebMcpAnchor(
  anchor: SemanticAnchor,
  patch: Partial<SemanticAnchor> | undefined,
  args: Record<string, unknown>,
): { anchor: SemanticAnchor; isTemplatedLabel: boolean } {
  const safePatch = patch ? constrainAnchorPatch(anchor, patch) : undefined;
  const merged: SemanticAnchor = safePatch ? { ...anchor, ...safePatch } : { ...anchor };
  if (safePatch) {
    const targetReplaced = Boolean(
      safePatch.label !== undefined ||
        safePatch.role40 !== undefined ||
        safePatch.roleGroup !== undefined ||
        safePatch.roleHint !== undefined ||
        safePatch.anchor128 !== undefined ||
        safePatch.iconAlign256 !== undefined,
    );
    // Normalize explicit empty-string clears from patch overlays (e.g. MCP SAME_ROW live-handle repair).
    if (merged.role40 === '') delete merged.role40;
    if (merged.roleGroup === '') delete merged.roleGroup;
    if (merged.causalEffect === '') delete merged.causalEffect;
    // When a patch re-anchors the control target without specifying causalEffect, never leak a stale
    // causalEffect (e.g. OPEN_OVERLAY) from the replaced control into sibling-row or redesigned targets.
    if (targetReplaced && !safePatch.causalEffect) {
      delete merged.causalEffect;
    }
    // Let a patch's roleGroup or changed roleHint take effect without being shadowed by stale original.role40.
    if (safePatch.roleGroup && !safePatch.role40) {
      delete merged.role40;
    }
    if (safePatch.roleHint !== undefined && safePatch.roleHint !== anchor.roleHint && !safePatch.role40) {
      delete merged.role40;
    }
    // Moving a control to a different zone without a section clears the stale original section heading.
    if (safePatch.zoneHint !== undefined && safePatch.zoneHint !== anchor.zoneHint && safePatch.section === undefined) {
      delete merged.section;
    }
    // A SAME_ROW patch verified on one row must never leak that row's sibling ordinal onto sibling rows.
    if (merged.relativeTo?.relation === 'SAME_ROW') {
      delete merged.siblingIndex;
      delete merged.siblingCount;
      if (targetReplaced && safePatch.role40 === undefined && merged.roleHint) {
        delete merged.role40;
      }
    }
  }
  const isTemplatedLabel = Boolean(merged.label && /\{\{\s*input[.:]/.test(merged.label));
  const targetText = (template: string) => {
    for (const [, key] of template.matchAll(/\{\{\s*input[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g)) {
      if (!String(safeOwnProp(args, key) ?? '').trim()) throw new Error('Missing target input: ' + key);
    }
    return String(interpolateTemplate(template, args, {}));
  };
  // Never interpolate `{{secret:*}}` into anchor labels, aliases, or relativeTo matchers!
  if (merged.label && merged.label.includes('{{')) {
    merged.label = targetText(merged.label);
  }
  if (Array.isArray(merged.aliases) && merged.aliases.some((a) => a.includes('{{'))) {
    merged.aliases = merged.aliases.map(targetText);
  }
  if (merged.relativeTo?.containsDynamic) {
    merged.relativeTo = {
      ...merged.relativeTo,
      containsDynamic: targetText(merged.relativeTo.containsDynamic),
    };
  }
  return { anchor: merged, isTemplatedLabel };
}

export type SchemaInputValidationResult =
  | { ok: true; args: Record<string, unknown>; requiredKeys: Set<string> }
  | { ok: false; error: string };

/**
 * Strict pre-flight input validation shared by `executeWebMcpTool` and `executeWebMcpFlow`:
 *   1. Strips `FORBIDDEN_PROTO_KEYS` (`__proto__`, `constructor`, `prototype`);
 *   2. Rejects unknown keys when `inputSchema.properties` is a plain object and `additionalProperties !== true`;
 *   3. Applies schema `default` values when keys are absent or `undefined`;
 *   4. Verifies all `inputSchema.required` keys immediately (accepting `0` and `false`, rejecting `undefined`, `null`, or blank strings).
 */
export function validateSchemaInputs(
  schema: Record<string, unknown> | undefined,
  rawArgs: Record<string, unknown> | undefined,
  targetLabel: string,
): SchemaInputValidationResult {
  const args: Record<string, unknown> = {};
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    for (const [rk, rv] of Object.entries(rawArgs)) {
      if (FORBIDDEN_PROTO_KEYS.has(rk)) continue;
      args[rk] = rv;
    }
  }

  const rawProps = schema && typeof schema === 'object' && !Array.isArray(schema) ? schema.properties : undefined;
  const isPlainProps = Boolean(
    rawProps &&
      typeof rawProps === 'object' &&
      !Array.isArray(rawProps) &&
      (Object.getPrototypeOf(rawProps) === Object.prototype || Object.getPrototypeOf(rawProps) === null),
  );
  const allowAdditional = Boolean(schema && typeof schema === 'object' && schema.additionalProperties === true);

  if (isPlainProps) {
    const props = rawProps as Record<string, { default?: unknown } | undefined>;
    if (!allowAdditional) {
      const unknownKeys = Object.keys(args).filter((k) => !Object.prototype.hasOwnProperty.call(props, k));
      if (unknownKeys.length > 0) {
        const allowed = Object.keys(props).filter((k) => !FORBIDDEN_PROTO_KEYS.has(k));
        return {
          ok: false,
          error: `Unknown input parameter(s) for "${targetLabel}": ${unknownKeys.join(', ')} (allowed: ${allowed.length > 0 ? allowed.join(', ') : 'none'})`,
        };
      }
    }
    for (const [pk, pv] of Object.entries(props)) {
      if (FORBIDDEN_PROTO_KEYS.has(pk)) continue;
      if ((!Object.prototype.hasOwnProperty.call(args, pk) || args[pk] === undefined) && pv && pv.default !== undefined) {
        args[pk] = pv.default;
      }
    }
  }

  const rawRequired = schema && typeof schema === 'object' && !Array.isArray(schema) ? schema.required : undefined;
  const requiredKeys = new Set<string>(
    Array.isArray(rawRequired)
      ? rawRequired.filter((k): k is string => typeof k === 'string' && !FORBIDDEN_PROTO_KEYS.has(k))
      : [],
  );

  const missingRequired: string[] = [];
  for (const rk of requiredKeys) {
    const val = Object.prototype.hasOwnProperty.call(args, rk) ? args[rk] : undefined;
    if (val === undefined || val === null || (typeof val === 'string' && val.trim().length === 0)) {
      missingRequired.push(rk);
    }
  }
  if (missingRequired.length > 0) {
    return {
      ok: false,
      error: `Missing required input: ${missingRequired.join(', ')} (for "${targetLabel}")`,
    };
  }

  return { ok: true, args, requiredKeys };
}
