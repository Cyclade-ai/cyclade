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
  readonly world?: CycladeWorld | null;
  readonly trace?: { pause?: () => void; resume?: () => void };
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
  close?(): Promise<void>;
}

export interface WebMcpReplayContext {
  page: WebMcpReplayPage;
  confirmCommit?: boolean;
  /** When `false` (e.g. a flow declaring `permissions.allowCommit: false`), unconditionally blocks all Commit Gates without invoking `onCommitGate` or honoring `confirmCommit`. */
  allowCommit?: boolean;
  allowLocalhost?: boolean;
  /** Opt-in to allow corporate/private intranet targets (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  allowPrivateNetwork?: boolean;
  /** Fine-grained corporate intranet allowlist (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  allowedPrivateOrigins?: readonly string[];
  /** Self-signed corporate TLS opt-in (inherited from `page.getNavigationSecurityPolicy()` when omitted). */
  ignoreHTTPSErrors?: boolean;
  /** Verify SHA-256 `doc.integrity` fail-closed (default `true`; pass `false` explicitly for unsigned in-memory fixtures). */
  verifyIntegrity?: boolean;
  /** Optional trusted Ed25519 publisher public keys (PEM); when non-empty, require a valid signature. */
  trustedPublicKeys?: string[];
  /** Optional anchor confidence threshold override (safely clamped to `[0.55, 0.98]`, default `0.78`). */
  minScore?: number;
  /** Optional anchor disambiguation margin override (safely clamped to `[0.04, 0.40]`, default `0.15`). */
  minMargin?: number;
  onCommitGate?: (req: {
    action: string;
    target: string;
    url: string;
    reason: string;
  }) => Promise<boolean> | boolean;
  resolveSecret?: (alias: string) => Promise<string | null> | string | null;
  patchOverlay?: WebMcpPatchOverlay | null;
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
): string {
  const fullRe = /^\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}$/;
  if (fullRe.test(rawUrl.trim())) {
    return String(interpolateTemplate(rawUrl, args, secrets));
  }
  return rawUrl.replace(/\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, kind, key) => {
    const v = kind === 'secret' ? safeOwnProp(secrets, key) : safeOwnProp(args, key);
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
  const merged: SemanticAnchor = patch ? { ...anchor, ...constrainAnchorPatch(anchor, patch) } : { ...anchor };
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
