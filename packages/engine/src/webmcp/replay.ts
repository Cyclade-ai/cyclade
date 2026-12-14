/**
 * CYCLADE WEBMCP — Moteur d'Exécution Vitesse 1 & Vitesse 2 (0 token LLM) sur `CycladePage`.
 *
 * Exécute un outil déclaratif `.webmcp` directement sur le cœur pur `CycladePage` :
 *   - Vitesse 1A : `document.modelContext` W3C natif (~150 ms) ;
 *   - Vitesse 2  : rejeu sémantique `Cyclade-1` (`anchor128` + `Hands` + Commit Gate matériel, 0 LLM) ;
 *   - Vitesse 3  : si une ancre tombe sous le seuil de confiance/marge, retourne un `HealRequest` (zéro clic deviné).
 */

import { enjeuDuGeste } from '@cyclade/shared-types';
import type { CycladePage } from '../browser/browser';
import type { CycladeWorld } from '../brain/world';
import { CommitGateError, evaluateEffectiveCommitGuard, evaluateFormSubmitCommitGuard } from '../hands/hands';
import { matchesRoleGroup, resolveSemanticAnchor, type HealRequest } from './anchor-resolver';
import {
  computeWebMcpIntegrity,
  isUrlConfinedToOrigins,
  verifyWebMcpPatchOverlay,
  verifyWebMcpSignature,
  type SemanticAnchor,
  type WebMcpExtractStep,
  type WebMcpPatchOverlay,
  type WebMcpSiteDocument,
  type WebMcpStep,
} from './schema';
import { assertSafeNavigationUrl } from '../browser/security';

export interface WebMcpReplayContext {
  page: CycladePage;
  confirmCommit?: boolean;
  allowLocalhost?: boolean;
  /** Verify SHA-256 `doc.integrity` fail-closed (default `true`; pass `false` explicitly for unsigned in-memory fixtures). */
  verifyIntegrity?: boolean;
  /** Optional trusted Ed25519 publisher public keys (PEM); when non-empty, require a valid signature. */
  trustedPublicKeys?: string[];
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
  untrustedContent?: boolean;
  warnings?: string[];
  error?: string;
}

function interpolateTemplate(
  raw: unknown,
  args: Record<string, unknown>,
  secrets: Record<string, string>,
): unknown {
  if (typeof raw !== 'string') return raw;
  const fullRe = /^\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}$/;
  const fm = fullRe.exec(raw.trim());
  if (fm) {
    if (fm[1] === 'secret') return secrets[fm[2]] ?? '';
    return args[fm[2]] ?? '';
  }
  return raw.replace(/\{\{\s*(input|secret)[.:]([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, kind, key) => {
    const v = kind === 'secret' ? secrets[key] : args[key];
    return v === undefined || v === null ? '' : String(v);
  });
}

async function resolveSecrets(
  steps: WebMcpStep[],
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
  scan(steps);
  const out: Record<string, string> = {};
  for (const a of aliases) {
    const v = resolver ? await resolver(a) : null;
    if (v === null || v === undefined) {
      throw new Error(`Required secret "{{secret:${a}}}" not found in local secret resolver.`);
    }
    out[a] = v;
  }
  return out;
}

const FORBIDDEN_PATH_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function getByDotPath(root: unknown, fieldPath: string): unknown {
  if (!fieldPath) return root;
  const segments = fieldPath
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean);
  let cur: unknown = root;
  for (const seg of segments) {
    if (cur === null || cur === undefined || FORBIDDEN_PATH_KEYS.has(seg)) return undefined;
    if (Array.isArray(cur) && /^\d+$/.test(seg)) {
      cur = cur[Number(seg)];
    } else if (typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, seg)) {
      cur = (cur as Record<string, unknown>)[seg];
    } else {
      return undefined;
    }
  }
  return cur;
}

function parseExtractedValue(raw: unknown, parseAs?: 'string' | 'number' | 'boolean' | 'array' | 'object'): unknown {
  if (parseAs === 'number') {
    if (typeof raw === 'number') return raw;
    const m = /-?\d+(?:[.,]\d+)?/.exec(String(raw ?? '').replace(/[\s\u00a0]/g, ''));
    return m ? Number(m[0].replace(',', '.')) : null;
  }
  if (parseAs === 'boolean') return Boolean(raw);
  if (parseAs === 'array') return Array.isArray(raw) ? raw : raw != null && raw !== '' ? [raw] : [];
  if (parseAs === 'object') return typeof raw === 'object' && raw !== null ? raw : { value: raw };
  if (parseAs === 'string') {
    if (typeof raw === 'string') return raw;
    if (raw === null || raw === undefined) return '';
    if (typeof raw === 'object') return JSON.stringify(raw);
    return String(raw);
  }
  // When parseAs is omitted, preserve structured JSON objects/arrays instead of coercing to "[object Object]"
  if (raw !== null && typeof raw === 'object') return raw;
  return typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
}

function normExtractCmp(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function rectEnclosesTol(
  outer: readonly [number, number, number, number],
  inner: readonly [number, number, number, number],
  tol = 8,
): boolean {
  return (
    inner[0] >= outer[0] - tol &&
    inner[1] >= outer[1] - tol &&
    inner[0] + inner[2] <= outer[0] + outer[2] + tol &&
    inner[1] + inner[3] <= outer[1] + outer[3] + tol
  );
}

function runExtractStep(
  step: WebMcpExtractStep,
  world: CycladeWorld,
  page: CycladePage,
): { outputs: Record<string, unknown>; emptyFields: string[] } {
  const out: Record<string, unknown> = {};
  const emptyFields: string[] = [];
  for (const [fieldName, spec] of Object.entries(step.fields)) {
    let val: unknown = undefined;
    for (const src of spec.sources) {
      if (src.kind === 'page_meta') {
        if (src.metaKey === 'url') val = world.url;
        else if (src.metaKey === 'title') val = world.title;
        else if (src.metaKey === 'scene') val = world.scene12;
      } else if (src.kind === 'amont') {
        const recent = page.networkJson(12);
        if (src.amontField) {
          for (let i = recent.length - 1; i >= 0; i--) {
            const hit = getByDotPath(recent[i].data, src.amontField);
            if (hit !== undefined && hit !== '') {
              val = hit;
              break;
            }
          }
        } else if (recent.length > 0) {
          val = recent[recent.length - 1].data;
        }
      } else if (src.kind === 'semantic') {
        if (spec.parseAs === 'array' || src.all) {
          const wantLbl = (src.label || '').trim().toLowerCase();
          const rawMatched = world.nodes.filter((nd) => {
            if (nd.atom.occluded || nd.atom.opticallyInvisible) return false;
            const t = nd.atom.texte.trim();
            if (!t) return false;
            if (src.role40 && nd.role40 !== src.role40) return false;
            if (src.roleGroup && !matchesRoleGroup(nd.role40, src.roleGroup)) return false;
            if (wantLbl && !t.toLowerCase().includes(wantLbl) && !world.labelOf(nd.idx).toLowerCase().includes(wantLbl)) {
              return false;
            }
            return true;
          });
          if (rawMatched.length > 0) {
            // Deduplicate nested ancestor/descendant card elements (e.g. outer `<a class="card">` + inner child `<h3>`/`<span>` sharing `CARD_LINK`)
            const textOfNode = (nd: (typeof rawMatched)[number]): string => {
              const valDst = world.edges.valueOf.get(nd.idx)?.[0];
              if (valDst !== undefined && world.nodes[valDst]?.atom.texte.trim()) {
                return world.nodes[valDst].atom.texte.trim();
              }
              return nd.atom.texte.trim();
            };
            const areaOf = (r: readonly [number, number, number, number]) => Math.max(0, r[2]) * Math.max(0, r[3]);
            const droppedIdx = new Set<number>();
            for (let i = 0; i < rawMatched.length; i++) {
              const outer = rawMatched[i];
              const outerArea = areaOf(outer.atom.docRect);
              const outerNorm = normExtractCmp(textOfNode(outer));
              const outerHref = (outer.atom.href || '').trim();
              for (let j = 0; j < rawMatched.length; j++) {
                if (i === j || droppedIdx.has(rawMatched[j].idx)) continue;
                const inner = rawMatched[j];
                if (inner.atom.zPlane !== outer.atom.zPlane) continue;
                const innerArea = areaOf(inner.atom.docRect);
                if (innerArea > outerArea * 1.05) continue;
                const innerNorm = normExtractCmp(textOfNode(inner));
                const innerHref = (inner.atom.href || '').trim();
                const enclosed = rectEnclosesTol(outer.atom.docRect, inner.atom.docRect, 8);
                const sameCardHref =
                  Boolean(outerHref && innerHref && outerHref === innerHref) &&
                  (outerNorm.length > innerNorm.length || (outerNorm.length === innerNorm.length && outer.idx < inner.idx));
                if (
                  (enclosed &&
                    outerNorm.length >= innerNorm.length &&
                    (outerNorm.includes(innerNorm) || Boolean(outerHref && innerHref && outerHref === innerHref)) &&
                    (outerArea > innerArea * 1.02 || outerNorm.length > innerNorm.length || outer.idx < inner.idx)) ||
                  sameCardHref
                ) {
                  droppedIdx.add(inner.idx);
                }
              }
            }
            const deduped: string[] = [];
            const seenNorm = new Set<string>();
            for (const nd of rawMatched) {
              if (droppedIdx.has(nd.idx)) continue;
              const txt = textOfNode(nd);
              const nk = normExtractCmp(txt);
              if (!nk || seenNorm.has(nk)) continue;
              seenNorm.add(nk);
              deduped.push(txt);
            }
            if (deduped.length > 0) val = deduped;
          }
        } else {
          const r = resolveSemanticAnchor(
            {
              label: src.label || fieldName,
              ...(src.role40 ? { role40: src.role40 } : {}),
              ...(src.roleGroup ? { roleGroup: src.roleGroup } : {}),
            },
            world,
            { minScore: 0.55, minMargin: 0.05 },
          );
          if (r.resolved && r.atom) {
            let found = r.atom.texte;
            const valDst = world.edges.valueOf.get(r.nodeIdx)?.[0];
            if (valDst !== undefined && world.nodes[valDst]?.atom.texte) {
              found = world.nodes[valDst].atom.texte;
            }
            val = found;
          } else if (src.role40) {
            const hit = world.nodes.find((nd) => !nd.atom.occluded && nd.role40 === src.role40 && nd.atom.texte.trim());
            if (hit) val = hit.atom.texte;
          }
        }
      }
      if (val !== undefined && val !== '') break;
    }
    const parsedVal = parseExtractedValue(val, spec.parseAs);
    out[fieldName] = parsedVal;
    const isEmpty =
      parsedVal === undefined ||
      parsedVal === null ||
      parsedVal === '' ||
      (Array.isArray(parsedVal) && parsedVal.length === 0);
    if (isEmpty) emptyFields.push(fieldName);
  }
  return { outputs: out, emptyFields };
}

function mergeAnchorPatch(
  anchor: SemanticAnchor,
  patch: Partial<SemanticAnchor> | undefined,
  args: Record<string, unknown>,
  secrets: Record<string, string>,
): SemanticAnchor {
  const merged: SemanticAnchor = patch ? { ...anchor, ...patch } : { ...anchor };
  // Interpolate `{{input.*}}` inside label & aliases (never interpolate secrets into anchor labels!)
  if (merged.label && merged.label.includes('{{')) {
    merged.label = String(interpolateTemplate(merged.label, args, {}));
  }
  if (Array.isArray(merged.aliases) && merged.aliases.some((a) => a.includes('{{'))) {
    merged.aliases = merged.aliases.map((a) => String(interpolateTemplate(a, args, {})));
  }
  if (merged.relativeTo?.containsDynamic) {
    merged.relativeTo = {
      ...merged.relativeTo,
      containsDynamic: String(interpolateTemplate(merged.relativeTo.containsDynamic, args, secrets)),
    };
  }
  return merged;
}

export async function executeWebMcpTool(
  doc: WebMcpSiteDocument,
  toolName: string,
  rawArgs: Record<string, unknown>,
  ctx: WebMcpReplayContext,
): Promise<WebMcpExecutionResult> {
  const t0 = Date.now();
  const tool = doc.tools.find((t) => t.name === toolName);
  if (!tool) {
    return {
      ok: false,
      status: 'error',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs: {},
      steps: [],
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: '',
      error: `Tool "${toolName}" not found in ${doc.id}.webmcp`,
    };
  }

  // Fail-closed SHA-256 integrity & Ed25519 signature verification (default ON unless verifyIntegrity: false)
  if (ctx.verifyIntegrity !== false) {
    if (!doc.integrity || doc.integrity !== computeWebMcpIntegrity(doc)) {
      return {
        ok: false,
        status: 'error',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs: {},
        steps: [],
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: '',
        error: `Refused to execute "${doc.id}/${toolName}": missing or mismatched SHA-256 integrity hash`,
      };
    }
  }
  if (ctx.trustedPublicKeys && ctx.trustedPublicKeys.length > 0) {
    const sigOk = ctx.trustedPublicKeys.some((pk) => verifyWebMcpSignature(doc, pk).valid);
    if (!sigOk) {
      return {
        ok: false,
        status: 'error',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs: {},
        steps: [],
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: '',
        error: `Refused to execute "${doc.id}/${toolName}": missing or untrusted Ed25519 signature`,
      };
    }
  }

  // Validate Vitesse 3 `.patch.json` overlay binding (`targetId` + `targetIntegrity === doc.integrity`)
  // and require a valid Ed25519 overlay signature whenever pinned `trustedPublicKeys` are configured.
  let activeOverlay: WebMcpPatchOverlay | null = null;
  if (ctx.patchOverlay) {
    const ov = ctx.patchOverlay;
    const integrityMatches = Boolean(doc.integrity && ov.targetIntegrity && ov.targetIntegrity === doc.integrity);
    if (ov.targetId !== doc.id || !integrityMatches) {
      return {
        ok: false,
        status: 'error',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs: {},
        steps: [],
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: '',
        error: `Refused to apply patch overlay for "${doc.id}/${toolName}": targetId or targetIntegrity mismatch`,
      };
    }
    if (ctx.trustedPublicKeys && ctx.trustedPublicKeys.length > 0) {
      const ovSigOk = ctx.trustedPublicKeys.some((pk) => verifyWebMcpPatchOverlay(ov, pk).valid);
      if (!ovSigOk) {
        return {
          ok: false,
          status: 'error',
          speed: 2,
          siteId: doc.id,
          toolName,
          outputs: {},
          steps: [],
          elapsedMs: Date.now() - t0,
          llmTokens: 0,
          url: '',
          error: `Refused to apply unsigned or untrusted patch overlay for "${doc.id}/${toolName}" under pinned trustedPublicKeys`,
        };
      }
    }
    activeOverlay = ov;
  }

  const args: Record<string, unknown> = { ...(rawArgs || {}) };
  const schemaProps = (tool.inputSchema as { properties?: Record<string, { default?: unknown }> } | undefined)?.properties;
  if (schemaProps && typeof schemaProps === 'object') {
    for (const [pk, pv] of Object.entries(schemaProps)) {
      if (args[pk] === undefined && pv && pv.default !== undefined) args[pk] = pv.default;
    }
  }

  const page = ctx.page;
  const pageNavPolicy =
    typeof page.getNavigationSecurityPolicy === 'function' ? page.getNavigationSecurityPolicy() : undefined;
  const allowLocalhost =
    ctx.allowLocalhost !== undefined ? Boolean(ctx.allowLocalhost) : Boolean(pageNavPolicy?.allowLocalhost);
  const steps: WebMcpStepTrace[] = [];
  const outputs: Record<string, unknown> = {};
  const warnings: string[] = [];

  const checkOrigin = (urlStr: string, isTrustedEntry = false) => {
    if (!isUrlConfinedToOrigins(urlStr, doc.origins)) {
      throw new Error(`.webmcp domain confinement violated: "${urlStr}" is outside [${doc.origins.join(', ')}]`);
    }
    assertSafeNavigationUrl(urlStr, isTrustedEntry ? '' : (page.world?.url || ''), allowLocalhost, pageNavPolicy);
  };

  const hasSecretPlaceholder = (raw: unknown): boolean =>
    typeof raw === 'string' && /\{\{\s*secret[.:][a-zA-Z0-9_.-]+\s*\}\}/.test(raw);
  const extractSecretAlias = (raw: unknown): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    const m = /\{\{\s*secret[.:]([a-zA-Z0-9_.-]+)\s*\}\}/.exec(raw);
    return m ? m[1] : undefined;
  };

  const checkCommitApproval = async (
    action: string,
    targetLabel: string,
    reason: string,
    urlNow: string,
  ): Promise<boolean> => {
    if (ctx.confirmCommit) return true;
    const handler = ctx.onCommitGate ?? page.getCommitGateHandler?.();
    if (typeof handler === 'function') {
      try {
        return Boolean(await handler({ action, target: targetLabel, url: urlNow, reason }));
      } catch {
        return false;
      }
    }
    return false;
  };

  const anchorOpts = (anchor: SemanticAnchor) =>
    anchor.iconAlign256?.length === 256 ? { iconQueryVec256: new Float32Array(anchor.iconAlign256) } : {};

  try {
    const secrets = await resolveSecrets(tool.steps, ctx.resolveSecret);

    // 1) Navigate to target entry URL (and re-verify post-redirect origin confinement!)
    let obs: { world: CycladeWorld };
    if (tool.entry.kind === 'url') {
      const targetUrl = String(interpolateTemplate(tool.entry.url, args, secrets));
      checkOrigin(targetUrl, true);
      obs = await page.goto(targetUrl, { trustedEntry: true });
      if (obs.world.url) checkOrigin(obs.world.url);
    } else {
      obs = await page.observe();
      if (obs.world.url) checkOrigin(obs.world.url);
    }
    if (doc.auth?.mode === 'session' && obs.world.scene12 === 'LOGIN_WALL') {
      return {
        ok: false,
        status: 'needs_login',
        speed: 2,
        siteId: doc.id,
        toolName,
        outputs,
        steps,
        elapsedMs: Date.now() - t0,
        llmTokens: 0,
        url: obs.world.url,
        error: 'Session not authenticated (LOGIN_WALL detected by Cyclade-1).',
      };
    }

    // 1B) Auto-dismiss des obstacles bloquants (cookies/consentement) lorsque `doc.obstacles.autoDismiss` est actif
    if (
      doc.obstacles?.autoDismiss &&
      obs.world.blockingOverlay &&
      tool.steps[0]?.kind !== 'dismiss_obstacles'
    ) {
      const tObs = Date.now();
      const exitNode = obs.world.nodes.find((nd) => {
        if (nd.atom.occluded || nd.atom.zPlane < 1) return false;
        if (nd.role40 !== 'OBSTACLE_EXIT' && nd.causal8 !== 'DISMISS_OVERLAY') return false;
        return !evaluateEffectiveCommitGuard(obs.world, nd).requiresConfirmation;
      });
      if (exitNode) {
        obs = await page.click(exitNode.idx);
        steps.push({
          stepId: 'auto_dismiss_obstacles',
          kind: 'dismiss_obstacles',
          ok: true,
          speed: 2,
          note: `auto-dismissed @${exitNode.idx}`,
          elapsedMs: Date.now() - tObs,
        });
      }
    }

    // 1C) Vitesse 1A — W3C WebMCP Dec 2026 native tool (`document.modelContext`, `navigator.modelContext` fallback)
    const nativeFast = tool.fastPaths?.nativeWebMcp;
    const matchedNative = nativeFast?.toolName
      ? obs.world.nativeWebMcp.find((nt) => nt.name === nativeFast.toolName)
      : undefined;
    if (nativeFast?.toolName && matchedNative) {
      const nativeStake =
        enjeuDuGeste(nativeFast.toolName, obs.world.scene12 === 'CHECKOUT_PAYMENT') ||
        enjeuDuGeste(matchedNative.description || tool.description || '', obs.world.scene12 === 'CHECKOUT_PAYMENT');
      const isConsequential = Boolean(
        tool.annotations?.consequentialHint || matchedNative.annotations?.consequentialHint,
      );
      const isDestructive = Boolean(
        tool.annotations?.destructiveHint || matchedNative.annotations?.destructiveHint,
      );
      const nativeRequiresCommit = Boolean(isConsequential || isDestructive || nativeStake !== '');
      const nativeReason = isConsequential
        ? 'WEBMCP_NATIVE_CONSEQUENTIAL'
        : isDestructive
          ? 'WEBMCP_NATIVE_DESTRUCTIVE'
          : `WEBMCP_NATIVE_${nativeStake.toUpperCase()}`;
      let nativeApproved = Boolean(ctx.confirmCommit);
      if (nativeRequiresCommit && !nativeApproved) {
        nativeApproved = await checkCommitApproval(
          'webmcp_native',
          nativeFast.toolName,
          nativeReason,
          obs.world.url,
        );
        if (!nativeApproved) {
          return {
            ok: false,
            status: 'commit_gate_blocked',
            speed: 1,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            commitGate: {
              stepId: 'native_webmcp',
              label: nativeFast.toolName,
              reason: nativeReason,
              message: `Commit Gate blocked native WebMCP tool "${nativeFast.toolName}"`,
            },
            error: `Commit Gate blocked native WebMCP tool "${nativeFast.toolName}"`,
          };
        }
      }
      const tNative = Date.now();
      const mappedArgs: Record<string, unknown> = {};
      if (nativeFast.argMap && Object.keys(nativeFast.argMap).length > 0) {
        for (const [k, tpl] of Object.entries(nativeFast.argMap)) {
          if (hasSecretPlaceholder(tpl) && obs.world.url) checkOrigin(obs.world.url);
          mappedArgs[k] = interpolateTemplate(tpl, args, secrets);
        }
      } else {
        Object.assign(mappedArgs, args);
      }
      const nativeRes = await page.callNativeWebMcp(nativeFast.toolName, mappedArgs, { confirmCommit: nativeApproved });
      if (nativeRes.ok) {
        const untrusted = Boolean(
          nativeRes.untrustedContent ||
            matchedNative.annotations?.untrustedContentHint ||
            tool.annotations?.untrustedContentHint,
        );
        if (nativeRes.result && typeof nativeRes.result === 'object' && !Array.isArray(nativeRes.result)) {
          Object.assign(outputs, nativeRes.result as Record<string, unknown>);
        } else {
          outputs.result = nativeRes.result;
        }
        steps.push({
          stepId: 'native_webmcp',
          kind: 'webmcp_native',
          ok: true,
          speed: 1,
          note: `document.modelContext.${nativeFast.toolName}`,
          elapsedMs: Date.now() - tNative,
        });
        return {
          ok: true,
          status: 'ok',
          speed: 1,
          siteId: doc.id,
          toolName,
          outputs,
          steps,
          elapsedMs: Date.now() - t0,
          llmTokens: 0,
          url: obs.world.url,
          ...(untrusted ? { untrustedContent: true } : {}),
        };
      }
    }

    // 2) Exécution des étapes déclaratives Vitesse 2 (0 LLM)
    for (const step of tool.steps) {
      const tStep = Date.now();
      const patch = activeOverlay?.anchorPatches?.[`${toolName}:${step.id}`];

      if (step.kind === 'wait') {
        obs = await page.wait(step.ms);
        steps.push({ stepId: step.id, kind: 'wait', ok: true, speed: 2, note: `wait ${step.ms}ms`, elapsedMs: Date.now() - tStep });
        continue;
      }

      if (step.kind === 'dismiss_obstacles') {
        const exitNode = obs.world.nodes.find(
          (nd) => !nd.atom.occluded && nd.atom.zPlane >= 1 && (nd.role40 === 'OBSTACLE_EXIT' || nd.causal8 === 'DISMISS_OVERLAY'),
        );
        if (exitNode) {
          obs = await page.click(exitNode.idx);
        } else if (obs.world.blockingOverlay) {
          obs = await page.press('Escape');
        }
        steps.push({ stepId: step.id, kind: 'dismiss_obstacles', ok: true, speed: 2, note: exitNode ? `clicked @${exitNode.idx}` : 'checked', elapsedMs: Date.now() - tStep });
        continue;
      }

      if (step.kind === 'act') {
        if (step.action === 'scroll') {
          const valStr = String(step.value ?? 'down').toLowerCase();
          const dir =
            valStr === 'up' || valStr === 'top' || valStr === 'bottom' || valStr === 'down'
              ? valStr
              : 'down';
          const numY = typeof step.value === 'number' && Number.isFinite(step.value) ? step.value : undefined;
          obs = await page.scroll(dir, undefined, numY);
          steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, note: `scroll ${numY !== undefined ? `y=${numY}` : dir}`, elapsedMs: Date.now() - tStep });
          continue;
        }
        if (step.action === 'press_enter' && !step.anchor) {
          const formHit = evaluateFormSubmitCommitGuard(obs.world, null);
          let approved = Boolean(ctx.confirmCommit);
          if ((step.commit || formHit?.verdict.requiresConfirmation) && !approved) {
            const lbl = formHit?.label || 'Enter';
            const reason = formHit?.verdict.reason || 'STEP_COMMIT';
            approved = await checkCommitApproval('press_enter', lbl, reason, obs.world.url);
            if (!approved) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: lbl, reason, message: `Commit Gate blocked "${lbl}" (${reason})` },
                error: `Commit Gate blocked "${lbl}" (${reason})`,
              };
            }
          }
          obs = await page.press('Enter', { confirmCommit: approved });
          steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, note: 'press_enter', elapsedMs: Date.now() - tStep });
          continue;
        }
        if (!step.anchor) {
          throw new Error(`Step "${step.id}" (${step.action}) is missing an anchor`);
        }
        const anchor = mergeAnchorPatch(step.anchor, patch, args, secrets);
        const r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor));
        if (!r.resolved || r.nodeIdx < 0) {
          return {
            ok: false,
            status: 'needs_heal',
            speed: 2,
            siteId: doc.id,
            toolName,
            outputs,
            steps,
            elapsedMs: Date.now() - t0,
            llmTokens: 0,
            url: obs.world.url,
            healRequest: r.healRequest
              ? { ...r.healRequest, stepId: step.id, patchKey: `${toolName}:${step.id}` }
              : undefined,
            error: r.healRequest?.reason || `Unresolved anchor: ${anchor.label}`,
          };
        }
        const node = obs.world.nodes[r.nodeIdx];
        const guard =
          step.action === 'press_enter'
            ? (evaluateFormSubmitCommitGuard(obs.world, node)?.verdict ?? evaluateEffectiveCommitGuard(obs.world, node))
            : evaluateEffectiveCommitGuard(obs.world, node);
        let stepApproved = Boolean(ctx.confirmCommit);
        if ((step.commit || guard.requiresConfirmation) && !stepApproved) {
          stepApproved = await checkCommitApproval(step.action, anchor.label, step.commit ? 'STEP_COMMIT' : guard.reason, obs.world.url);
          if (!stepApproved) {
            return {
              ok: false,
              status: 'commit_gate_blocked',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              commitGate: { stepId: step.id, label: anchor.label, reason: guard.reason, message: `Commit Gate blocked "${anchor.label}" (${guard.reason})` },
              error: `Commit Gate blocked "${anchor.label}" (${guard.reason})`,
            };
          }
        }
        const isSecretVal = hasSecretPlaceholder(step.value);
        if (isSecretVal && obs.world.url) {
          checkOrigin(obs.world.url);
        }
        const val = step.value !== undefined ? interpolateTemplate(step.value, args, secrets) : undefined;
        try {
          if (step.action === 'fill') {
            obs = await page.type(r.nodeIdx, String(val ?? ''), {
              confirmCommit: stepApproved,
              ...(isSecretVal ? { sensitive: true, secretAlias: extractSecretAlias(step.value) } : {}),
            });
          } else if (step.action === 'select') {
            obs = await page.select(r.nodeIdx, String(val ?? ''), { confirmCommit: stepApproved });
          } else if (step.action === 'toggle') {
            obs = await page.toggle(r.nodeIdx, val === undefined ? undefined : Boolean(val), { confirmCommit: stepApproved });
          } else if (step.action === 'press_enter') {
            await page.focusNode(r.nodeIdx).catch(() => {});
            obs = await page.press('Enter', { confirmCommit: stepApproved });
          } else {
            obs = await page.click(r.nodeIdx, { confirmCommit: stepApproved });
          }
        } catch (e) {
          if (e instanceof CommitGateError) {
            return {
              ok: false,
              status: 'commit_gate_blocked',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              commitGate: { stepId: step.id, label: e.target, reason: e.verdict.reason, message: e.message },
              error: e.message,
            };
          }
          throw e;
        }
        steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, score: r.score, margin: r.margin, note: `${step.action} @${r.nodeIdx}`, elapsedMs: Date.now() - tStep });
        continue;
      }

      if (step.kind === 'fill_form') {
        // Re-verify post-redirect origin before injecting any secrets in fill_form fields!
        if (step.fields.some((f) => hasSecretPlaceholder(f.value)) && obs.world.url) {
          checkOrigin(obs.world.url);
        }
        let formApproved = Boolean(ctx.confirmCommit);
        if (step.commit && !formApproved) {
          const submitLbl = step.submitAnchor?.label || step.id;
          formApproved = await checkCommitApproval('fill_form', submitLbl, 'STEP_COMMIT', obs.world.url);
          if (!formApproved) {
            return {
              ok: false,
              status: 'commit_gate_blocked',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              commitGate: { stepId: step.id, label: submitLbl, reason: 'STEP_COMMIT', message: `Commit Gate blocked fill_form "${submitLbl}"` },
              error: `Commit Gate blocked fill_form "${submitLbl}"`,
            };
          }
        }
        let minFieldScore = Infinity;
        let minFieldMargin = Infinity;
        for (let fi = 0; fi < step.fields.length; fi++) {
          const f = step.fields[fi];
          const fieldPatch =
            activeOverlay?.anchorPatches?.[`${toolName}:${step.id}:${fi}`] ??
            (step.fields.length === 1 ? patch : undefined);
          const anchor = mergeAnchorPatch(f.anchor, fieldPatch, args, secrets);
          const r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor));
          if (!r.resolved || r.nodeIdx < 0) {
            return {
              ok: false,
              status: 'needs_heal',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              healRequest: r.healRequest
                ? { ...r.healRequest, stepId: step.id, fieldIndex: fi, patchKey: `${toolName}:${step.id}:${fi}` }
                : undefined,
              error: r.healRequest?.reason || `Unresolved field: ${anchor.label}`,
            };
          }
          if (r.score < minFieldScore) minFieldScore = r.score;
          if (r.margin < minFieldMargin) minFieldMargin = r.margin;
          const isFieldSecret = hasSecretPlaceholder(f.value);
          if (isFieldSecret && obs.world.url) checkOrigin(obs.world.url);
          const val = interpolateTemplate(f.value, args, secrets);
          const nd = obs.world.nodes[r.nodeIdx];
          try {
            if (nd.atom.isNativeCheckRadio || typeof val === 'boolean') {
              obs = await page.toggle(r.nodeIdx, Boolean(val), { confirmCommit: formApproved });
            } else if (nd.atom.isNativeSelect || nd.role40 === 'SELECT_DROPDOWN' || nd.role40 === 'COMBOBOX_ASYNC') {
              obs = await page.select(r.nodeIdx, String(val ?? ''), { confirmCommit: formApproved });
            } else {
              obs = await page.type(r.nodeIdx, String(val ?? ''), {
                confirmCommit: formApproved,
                ...(isFieldSecret ? { sensitive: true, secretAlias: extractSecretAlias(f.value) } : {}),
              });
            }
          } catch (e) {
            if (e instanceof CommitGateError) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: e.target, reason: e.verdict.reason, message: e.message },
                error: e.message,
              };
            }
            throw e;
          }
        }
        if (step.submit && step.submitAnchor) {
          const sAnchor = mergeAnchorPatch(step.submitAnchor, patch, args, secrets);
          const sr = resolveSemanticAnchor(sAnchor, obs.world, anchorOpts(sAnchor));
          if (!sr.resolved || sr.nodeIdx < 0) {
            return {
              ok: false,
              status: 'needs_heal',
              speed: 2,
              siteId: doc.id,
              toolName,
              outputs,
              steps,
              elapsedMs: Date.now() - t0,
              llmTokens: 0,
              url: obs.world.url,
              healRequest: sr.healRequest
                ? { ...sr.healRequest, stepId: step.id, patchKey: `${toolName}:${step.id}` }
                : undefined,
              error: sr.healRequest?.reason || `Unresolved submit button: ${sAnchor.label}`,
            };
          }
          const sNode = obs.world.nodes[sr.nodeIdx];
          const sGuard = evaluateEffectiveCommitGuard(obs.world, sNode);
          if ((step.commit || sGuard.requiresConfirmation) && !formApproved) {
            formApproved = await checkCommitApproval('click', sAnchor.label, step.commit ? 'STEP_COMMIT' : sGuard.reason, obs.world.url);
            if (!formApproved) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: sAnchor.label, reason: sGuard.reason, message: `Commit Gate blocked "${sAnchor.label}" (${sGuard.reason})` },
                error: `Commit Gate blocked "${sAnchor.label}" (${sGuard.reason})`,
              };
            }
          }
          try {
            obs = await page.click(sr.nodeIdx, { confirmCommit: formApproved });
          } catch (e) {
            if (e instanceof CommitGateError) {
              return {
                ok: false,
                status: 'commit_gate_blocked',
                speed: 2,
                siteId: doc.id,
                toolName,
                outputs,
                steps,
                elapsedMs: Date.now() - t0,
                llmTokens: 0,
                url: obs.world.url,
                commitGate: { stepId: step.id, label: e.target, reason: e.verdict.reason, message: e.message },
                error: e.message,
              };
            }
            throw e;
          }
        }
        steps.push({
          stepId: step.id,
          kind: 'fill_form',
          ok: true,
          speed: 2,
          ...(Number.isFinite(minFieldScore) ? { score: minFieldScore } : {}),
          ...(Number.isFinite(minFieldMargin) ? { margin: minFieldMargin } : {}),
          note: `${step.fields.length} field(s)`,
          elapsedMs: Date.now() - tStep,
        });
        continue;
      }

      if (step.kind === 'extract') {
        const { outputs: extracted, emptyFields } = runExtractStep(step, obs.world, page);
        Object.assign(outputs, extracted);
        if (emptyFields.length > 0) {
          warnings.push(
            `extract step "${step.id}" matched 0 values for field(s): ${emptyFields.join(', ')}`,
          );
        }
        steps.push({
          stepId: step.id,
          kind: 'extract',
          ok: true,
          speed: 2,
          note: `keys=[${Object.keys(extracted).join(', ')}]${emptyFields.length > 0 ? ` (empty: ${emptyFields.join(', ')})` : ''}`,
          elapsedMs: Date.now() - tStep,
        });
      }
    }

    return {
      ok: true,
      status: 'ok',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs,
      steps,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: obs.world.url,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      speed: 2,
      siteId: doc.id,
      toolName,
      outputs,
      steps,
      elapsedMs: Date.now() - t0,
      llmTokens: 0,
      url: page.world?.url || '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
