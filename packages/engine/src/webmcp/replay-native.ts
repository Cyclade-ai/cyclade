/**
 * CYCLADE WEBMCP — Native W3C WebMCP Speed-1 fast-path, obstacle dismissal, and shared Commit Gate helpers.
 */

import { enjeuDuGeste } from '@cyclade/shared-types';
import type { CausalGuardVerdict } from '../brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { evaluateEffectiveCommitGuard, evaluateFormSubmitCommitGuard } from '../commit-gate';
import { FORBIDDEN_PROTO_KEYS } from '../security/redact';
import {
  CONSENT_CONTEXT_RE,
  OVERLAY_ACCEPT_RE,
  OVERLAY_CLOSE_RE,
  OVERLAY_REJECT_RE,
  isSelectLikeControl,
  isToggleLikeControl,
} from '../shared/obstacles';
import { isInOverlay } from '../shared/regions';
import { resolveSemanticAnchor } from './anchor-score';
import {
  hasSecretPlaceholder,
  interpolateTemplate,
  type ReplayResultFactory,
  type WebMcpExecutionResult,
  type WebMcpReplayPage,
  type WebMcpStepTrace,
} from './replay-types';
import type { SemanticAnchor, WebMcpToolDefinition } from './schema-types';

const EMPTY_EDGE_MAP = new Map<number, number[]>();

export function safeEvaluateFormSubmitCommitGuard(world: CycladeWorld, node: CycladeNode | null) {
  const e = world.edges as Partial<CycladeWorld['edges']> | undefined;
  if (e && typeof e.enables?.get === 'function' && typeof e.controls?.get === 'function') {
    return evaluateFormSubmitCommitGuard(world, node);
  }
  const safeWorld = {
    ...world,
    edges: {
      labeledBy: e?.labeledBy ?? EMPTY_EDGE_MAP,
      errorsOf: e?.errorsOf ?? EMPTY_EDGE_MAP,
      headedBy: e?.headedBy ?? EMPTY_EDGE_MAP,
      valueOf: e?.valueOf ?? EMPTY_EDGE_MAP,
      sameEntity: e?.sameEntity ?? EMPTY_EDGE_MAP,
      mediaOf: e?.mediaOf ?? EMPTY_EDGE_MAP,
      textOfSection: e?.textOfSection ?? EMPTY_EDGE_MAP,
      enables: e?.enables ?? EMPTY_EDGE_MAP,
      unlockedBy: e?.unlockedBy ?? EMPTY_EDGE_MAP,
      reveals: e?.reveals ?? EMPTY_EDGE_MAP,
      controls: e?.controls ?? EMPTY_EDGE_MAP,
    },
  } as CycladeWorld;
  return evaluateFormSubmitCommitGuard(safeWorld, node);
}

/**
 * Shared guard evaluator for `act` and `fill_form`: layers newline/Enter submit-guard
 * and non-select/non-toggle commit fallback over `evaluateEffectiveCommitGuard`.
 */
export function evaluateReplayControlGuard(
  world: CycladeWorld,
  node: CycladeNode,
  fallbackLabel: string,
  opts: { isSelectAction: boolean; isToggleAction: boolean; checkFormSubmit: boolean },
): { guard: CausalGuardVerdict; guardLabel: string } {
  const formSubmitHit = opts.checkFormSubmit ? safeEvaluateFormSubmitCommitGuard(world, node) : null;
  const baseGuard = evaluateEffectiveCommitGuard(world, node);
  const nodeLabelForGuard = world.labelOf(node.idx) || fallbackLabel;
  const nonControlFallbackReason =
    !baseGuard.requiresConfirmation &&
    ((opts.isSelectAction && !isSelectLikeControl(node)) || (opts.isToggleAction && !isToggleLikeControl(node))) &&
    enjeuDuGeste(nodeLabelForGuard, world.scene12 === 'CHECKOUT_PAYMENT') !== ''
      ? opts.isSelectAction
        ? 'NON_SELECT_COMMIT_FALLBACK'
        : 'NON_TOGGLE_COMMIT_FALLBACK'
      : '';
  const guard = formSubmitHit?.verdict.requiresConfirmation
    ? formSubmitHit.verdict
    : nonControlFallbackReason
      ? { ...baseGuard, requiresConfirmation: true, reason: nonControlFallbackReason }
      : baseGuard;
  const guardLabel = formSubmitHit?.verdict.requiresConfirmation ? formSubmitHit.label : fallbackLabel;
  return { guard, guardLabel };
}

/** Persistent corner cookie/privacy re-open launchers (e.g. Axeptio/Didomi/OneTrust floating icon `@199`) — NEVER obstacle dismissals! */
const COOKIE_REOPEN_WIDGET_LABEL_RE =
  /\b(?:cookie\s*(?:preferences?|settings?|options?|choices?|policy|manager)|g[eé]rer\s+(?:les?\s+|mes\s+)?cookies?|param[eè]tr(?:er|es?)\s+(?:les?\s+|mes\s+)?cookies?|pr[eé]f[eé]rences?\s+(?:de\s+|des\s+)?cookies?|privacy\s*(?:settings?|preferences?|choices?)|consent\s*(?:settings?|preferences?)|gestion\s+(?:des?\s+)?cookies?|axeptio|didomi|onetrust|cookiebot|tarteaucitron|cookies?)\b/i;

/**
 * Privacy-respecting, Commit-Gate-safe obstacle/CMP dismiss target finder.
 * Works on both `zPlane >= 1` modals AND non-scrim fixed consent banners; returns `null` cleanly when no obstacle exists.
 */
export function findObstacleDismissNode(
  world: CycladeWorld,
  prefer: 'reject' | 'close',
  hintAnchor?: SemanticAnchor,
): CycladeNode | null {
  // Compute consent-banner copy strictly on real visible overlay / fixed banner copy (never ordinary footer links
  // or 1-word floating cookie-settings widgets).
  const hasConsentCopy = world.nodes.some((nd) => {
    const a = nd.atom;
    if (a.occluded || a.opticallyInvisible || a.scrollClippedOut || !a.inViewport) return false;
    if (!(isInOverlay(nd) || a.fixedOrSticky)) return false;
    const txt = (a.texte || '').trim();
    if (!txt || !CONSENT_CONTEXT_RE.test(txt)) return false;
    // A real consent banner has explanatory copy (>= 28 chars) or sits inside a genuine blocking overlay.
    return Boolean(world.blockingOverlay) || (txt.length >= 28 && !nd.interactive);
  });

  const isFloatingCookieReopenWidget = (nd: CycladeNode, lbl: string): boolean => {
    if (world.blockingOverlay) return false;
    const a = nd.atom;
    const isReject = OVERLAY_REJECT_RE.test(lbl);
    const isClose = OVERLAY_CLOSE_RE.test(lbl);
    // Explicit cookie preferences/settings launcher outside a blocking modal (never a reject/close button).
    if (!isReject && !isClose && lbl && COOKIE_REOPEN_WIDGET_LABEL_RE.test(lbl)) return true;
    // Small floating `<= 64x64` corner badge (e.g. Axeptio/Didomi/OneTrust reopen button) outside a blocking modal:
    // only allow when a genuine visible consent banner is open AND the button is an explicit reject/close glyph.
    if (a.fixedOrSticky && a.vpRect[2] <= 64 && a.vpRect[3] <= 64) {
      if (!hasConsentCopy || (!isClose && !isReject)) return true;
    }
    return false;
  };

  const isEligibleDismissCandidate = (nd: CycladeNode | undefined): nd is CycladeNode => {
    if (!nd) return false;
    const a = nd.atom;
    if (a.occluded || a.opticallyInvisible || a.scrollClippedOut || !a.inViewport || !nd.interactive) return false;
    if (nd.causal8 === 'OPEN_OVERLAY') return false;
    const lbl = (world.labelOf(nd.idx) || a.texte || '').trim();
    if (isFloatingCookieReopenWidget(nd, lbl)) return false;
    if (evaluateEffectiveCommitGuard(world, nd).requiresConfirmation) return false;
    return true;
  };

  const hasVisibleObstacleExit = world.nodes.some(
    (nd) => nd.role40 === 'OBSTACLE_EXIT' && isEligibleDismissCandidate(nd),
  );
  const hasObstacleSurface = Boolean(world.blockingOverlay || hasConsentCopy || hasVisibleObstacleExit);
  if (!hasObstacleSurface) return null;

  if (hintAnchor) {
    const r = resolveSemanticAnchor(hintAnchor, world, { minScore: 0.72, minMargin: 0.08 });
    if (r.resolved && r.nodeIdx >= 0) {
      const nd = world.nodes[r.nodeIdx];
      if (isEligibleDismissCandidate(nd)) {
        return nd;
      }
    }
  }

  let bestNode: CycladeNode | null = null;
  let bestScore = -1;
  for (const nd of world.nodes) {
    if (!isEligibleDismissCandidate(nd)) continue;
    const a = nd.atom;
    const onOverlayOrBanner = isInOverlay(nd) || (hasConsentCopy && (a.fixedOrSticky || nd.region8 === 'BOTTOM_BAR'));
    if (!onOverlayOrBanner) continue;

    const lbl = (world.labelOf(nd.idx) || a.texte || '').trim();
    const isReject = OVERLAY_REJECT_RE.test(lbl);
    const isClose = OVERLAY_CLOSE_RE.test(lbl);
    const isAccept = OVERLAY_ACCEPT_RE.test(lbl);
    const isNeuralExit = nd.role40 === 'OBSTACLE_EXIT' || nd.causal8 === 'DISMISS_OVERLAY';

    if (prefer === 'reject' && isAccept && !isReject) continue;
    if (!isReject && !isClose && !isNeuralExit) continue;

    let sc = 0;
    if (prefer === 'reject') {
      if (isReject) sc += 10;
      else if (isClose) sc += 5;
      else if (nd.role40 === 'OBSTACLE_EXIT') sc += 3;
      else if (nd.causal8 === 'DISMISS_OVERLAY' && hasConsentCopy) sc += 2;
    } else {
      if (isClose) sc += 10;
      else if (isReject) sc += 7;
      else if (nd.role40 === 'OBSTACLE_EXIT') sc += 4;
      else if (nd.causal8 === 'DISMISS_OVERLAY') sc += 2;
    }
    if (a.zPlane >= 1) sc += 1;
    if (sc > bestScore) {
      bestScore = sc;
      bestNode = nd;
    }
  }
  return bestScore > 0 ? bestNode : null;
}

/** Vitesse 1A — W3C WebMCP Dec 2026 native tool fast-path (`document.modelContext`). */
export async function tryNativeWebMcpFastPath(params: {
  tool: WebMcpToolDefinition;
  world: CycladeWorld;
  page: WebMcpReplayPage;
  args: Record<string, unknown>;
  secrets: Record<string, string>;
  outputs: Record<string, unknown>;
  steps: WebMcpStepTrace[];
  commitForbidden: boolean;
  confirmCommit?: boolean;
  checkOrigin: (urlStr: string, isTrustedEntry?: boolean) => void;
  checkCommitApproval: (action: string, targetLabel: string, reason: string, urlNow: string) => Promise<boolean>;
  commitActionOpts: (approved: boolean) => { confirmCommit: boolean; forbidCommit?: boolean };
  result: ReplayResultFactory;
}): Promise<WebMcpExecutionResult | null> {
  const { tool, world, page, args, secrets, outputs, steps, commitForbidden, confirmCommit } = params;
  const nativeFast = tool.fastPaths?.nativeWebMcp;
  const matchedNative = nativeFast?.toolName
    ? world.nativeWebMcp.find((nt) => nt.name === nativeFast.toolName)
    : undefined;
  if (!nativeFast?.toolName || !matchedNative) return null;

  const nativeStake =
    enjeuDuGeste(nativeFast.toolName, world.scene12 === 'CHECKOUT_PAYMENT') ||
    enjeuDuGeste(matchedNative.description || tool.description || '', world.scene12 === 'CHECKOUT_PAYMENT');
  const isConsequential = Boolean(tool.annotations?.consequentialHint || matchedNative.annotations?.consequentialHint);
  const isDestructive = Boolean(tool.annotations?.destructiveHint || matchedNative.annotations?.destructiveHint);
  const nativeRequiresCommit = Boolean(isConsequential || isDestructive || nativeStake !== '');
  const nativeReason = isConsequential
    ? 'WEBMCP_NATIVE_CONSEQUENTIAL'
    : isDestructive
      ? 'WEBMCP_NATIVE_DESTRUCTIVE'
      : `WEBMCP_NATIVE_${nativeStake.toUpperCase()}`;

  let nativeApproved = Boolean(!commitForbidden && confirmCommit);
  if (nativeRequiresCommit && !nativeApproved) {
    nativeApproved = await params.checkCommitApproval('webmcp_native', nativeFast.toolName, nativeReason, world.url);
    if (!nativeApproved) {
      const message = `Commit Gate blocked native WebMCP tool "${nativeFast.toolName}"`;
      return params.result.fail('commit_gate_blocked', world.url, {
        speed: 1,
        commitGate: { stepId: 'native_webmcp', label: nativeFast.toolName, reason: nativeReason, message },
        error: message,
      });
    }
  }

  const tNative = Date.now();
  const mappedArgs: Record<string, unknown> = {};
  if (nativeFast.argMap && Object.keys(nativeFast.argMap).length > 0) {
    for (const [k, tpl] of Object.entries(nativeFast.argMap)) {
      if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
      if (hasSecretPlaceholder(tpl) && world.url) params.checkOrigin(world.url);
      mappedArgs[k] = interpolateTemplate(tpl, args, secrets);
    }
  } else {
    Object.assign(mappedArgs, args);
  }

  const nativeRes = await page.callNativeWebMcp(nativeFast.toolName, mappedArgs, params.commitActionOpts(nativeApproved));
  if (!nativeRes.ok) return null;

  const untrusted = Boolean(
    nativeRes.untrustedContent ||
      matchedNative.annotations?.untrustedContentHint ||
      tool.annotations?.untrustedContentHint,
  );
  if (nativeRes.result && typeof nativeRes.result === 'object' && !Array.isArray(nativeRes.result)) {
    for (const [nk, nv] of Object.entries(nativeRes.result as Record<string, unknown>)) {
      if (FORBIDDEN_PROTO_KEYS.has(nk)) continue;
      outputs[nk] = nv;
    }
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
  return params.result.ok(world.url, { speed: 1, ...(untrusted ? { untrustedContent: true } : {}) });
}
