/**
 * CYCLADE WEBMCP — Vitesse 1 & Vitesse 2 declarative replay engine (0 LLM tokens).
 */

import { isDeepStrictEqual } from 'node:util';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { AbortError, SsrfBlockedError } from '../browser/errors';
import { assertSafeNavigationUrl, type NavigationGuardOptions } from '../browser/security';
import { redactSensitiveUrl } from '@cyclade/cdp-core';
import { ActionPolicyError, CommitGateError, evaluateEffectiveCommitGuard } from '../commit-gate';
import { canonicalizeKey } from '../hands/keyboard';
import { sensitiveSubmissions } from '../retina/control-identity';
import {
  FORBIDDEN_PROTO_KEYS,
  expandSecretVariants,
  redactExpandedSecretsInString,
  redactExpandedSecretsInValue,
} from '../security/redact';
import { isInOverlay } from '../shared/regions';
import type { AnchorResolutionResult } from './anchor-learn';
import { resolveSemanticAnchor } from './anchor-score';
import { runExtractStep, verifyStepExpectation } from './replay-extract';
import {
  evaluateReplayControlGuard,
  findObstacleDismissNode,
  safeEvaluateFormSubmitCommitGuard,
  tryNativeWebMcpFastPath,
} from './replay-native';
import {
  bindWebMcpAnchor,
  createReplayResultFactory,
  extractSecretAlias,
  findForbiddenSecretInAnchorRelativeTo,
  getWorldAntiBot,
  hasSecretPlaceholder,
  interpolateTemplate,
  interpolateUrlTemplate,
  resolveSecrets,
  validateSchemaInputs,
  type WebMcpExecutionResult,
  type WebMcpReplayContext,
  type WebMcpStepTrace,
} from './replay-types';
import { computeWebMcpIntegrity, verifyWebMcpPatchOverlay, verifyWebMcpSignature } from './schema-crypto';
import { isUrlConfinedToOrigins } from './schema-regex';
import type { SemanticAnchor, WebMcpPatchOverlay, WebMcpSiteDocument, WebMcpStep } from './schema-types';
import { controlChangeExpectationError } from './schema-validate';

function actionOutcomeOf(res: unknown): { failed: boolean; blocked?: string; unlockedBy?: string[] } {
  const o = res as { ok?: boolean; blocked?: string; unlockedBy?: string[] } | null | undefined;
  return {
    failed: o?.ok === false,
    ...(o?.blocked ? { blocked: o.blocked } : {}),
    ...(Array.isArray(o?.unlockedBy) ? { unlockedBy: o.unlockedBy } : {}),
  };
}

function hasEmptyBlockingOverlay(w: CycladeWorld): boolean {
  return (
    Boolean(w.blockingOverlay) &&
    !w.nodes.some((nd) => !nd.atom.occluded && nd.interactive && isInOverlay(nd))
  );
}

function isFatalObstacleError(err: unknown): boolean {
  if (
    err instanceof CommitGateError ||
    err instanceof ActionPolicyError ||
    err instanceof SsrfBlockedError ||
    err instanceof AbortError
  ) {
    return true;
  }
  if (err instanceof Error) {
    return /domain confinement violated|SSRF|Commit Gate|Action policy blocked/i.test(err.message);
  }
  return false;
}

export async function executeWebMcpTool(
  doc: WebMcpSiteDocument,
  toolName: string,
  rawArgs: Record<string, unknown>,
  ctx: WebMcpReplayContext,
): Promise<WebMcpExecutionResult> {
  const t0 = Date.now();
  const steps: WebMcpStepTrace[] = [];
  const outputs: Record<string, unknown> = {};
  const warnings: string[] = [];
  const result = createReplayResultFactory(doc.id, toolName, outputs, steps, t0);

  const tool = doc.tools.find((t) => t.name === toolName);
  if (!tool) {
    return result.fail('error', '', { error: `Tool "${toolName}" not found in ${doc.id}.webmcp` });
  }

  if (ctx.verifyIntegrity !== false) {
    if (!doc.integrity || doc.integrity !== computeWebMcpIntegrity(doc)) {
      return result.fail('error', '', {
        error: `Refused to execute "${doc.id}/${toolName}": missing or mismatched SHA-256 integrity hash`,
      });
    }
  }
  if (ctx.trustedPublicKeys && ctx.trustedPublicKeys.length > 0) {
    const sigOk = ctx.trustedPublicKeys.some((pk) => verifyWebMcpSignature(doc, pk).valid);
    if (!sigOk) {
      return result.fail('error', '', {
        error: `Refused to execute "${doc.id}/${toolName}": missing or untrusted Ed25519 signature`,
      });
    }
  }

  let activeOverlay: WebMcpPatchOverlay | null = null;
  if (ctx.patchOverlay) {
    const ov = ctx.patchOverlay;
    const integrityMatches = Boolean(doc.integrity && ov.targetIntegrity && ov.targetIntegrity === doc.integrity);
    if (ov.targetId !== doc.id || !integrityMatches) {
      return result.fail('error', '', {
        error: `Refused to apply patch overlay for "${doc.id}/${toolName}": targetId or targetIntegrity mismatch`,
      });
    }
    if (ctx.trustedPublicKeys && ctx.trustedPublicKeys.length > 0) {
      const ovSigOk = ctx.trustedPublicKeys.some((pk) => verifyWebMcpPatchOverlay(ov, pk).valid);
      if (!ovSigOk) {
        return result.fail('error', '', {
          error: `Refused to apply unsigned or untrusted patch overlay for "${doc.id}/${toolName}" under pinned trustedPublicKeys`,
        });
      }
    }
    activeOverlay = ov;
  }

  const inputValidation = validateSchemaInputs(
    tool.inputSchema as Record<string, unknown> | undefined,
    rawArgs,
    `${doc.id}/${toolName}`,
  );
  if (!inputValidation.ok) {
    return result.fail('error', '', { error: inputValidation.error });
  }
  const args = inputValidation.args;
  const requiredInputKeys = inputValidation.requiredKeys;

  const page = ctx.page;
  const pageNavPolicy = typeof page.getNavigationSecurityPolicy === 'function' ? page.getNavigationSecurityPolicy() : undefined;
  const allowLocalhost = ctx.allowLocalhost !== undefined ? Boolean(ctx.allowLocalhost) : Boolean(pageNavPolicy?.allowLocalhost);
  const effectiveAllowPrivateNetwork =
    ctx.allowPrivateNetwork !== undefined ? Boolean(ctx.allowPrivateNetwork) : Boolean(pageNavPolicy?.allowPrivateNetwork);
  const effectiveAllowedPrivateOrigins =
    ctx.allowedPrivateOrigins !== undefined ? ctx.allowedPrivateOrigins : pageNavPolicy?.allowedPrivateOrigins;
  const effectiveNavGuardOpts: NavigationGuardOptions | undefined =
    pageNavPolicy || effectiveAllowPrivateNetwork || effectiveAllowedPrivateOrigins
      ? {
          ...(pageNavPolicy?.allowedLoopbackOrigins ? { allowedLoopbackOrigins: pageNavPolicy.allowedLoopbackOrigins } : {}),
          ...(pageNavPolicy?.blockedLoopbackPorts ? { blockedLoopbackPorts: pageNavPolicy.blockedLoopbackPorts } : {}),
          ...(effectiveAllowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
          ...(effectiveAllowedPrivateOrigins ? { allowedPrivateOrigins: effectiveAllowedPrivateOrigins } : {}),
        }
      : undefined;

  const checkOrigin = (urlStr: string, isTrustedEntry = false) => {
    if (!isUrlConfinedToOrigins(urlStr, doc.origins)) {
      throw new Error(`.webmcp domain confinement violated: "${redactSensitiveUrl(urlStr)}" is outside [${doc.origins.join(', ')}]`);
    }
    assertSafeNavigationUrl(urlStr, isTrustedEntry ? '' : page.world?.url || '', allowLocalhost, effectiveNavGuardOpts);
  };

  const checkMidChainOrigin = (prevUrl: string, nextUrl: string | undefined) => {
    if (!nextUrl || nextUrl === prevUrl || !/^https?:\/\//i.test(nextUrl)) return;
    if (!isUrlConfinedToOrigins(nextUrl, doc.origins)) {
      throw new Error(
        `.webmcp domain confinement violated: mid-chain navigation to "${redactSensitiveUrl(nextUrl)}" escaped [${doc.origins.join(', ')}]`,
      );
    }
    assertSafeNavigationUrl(nextUrl, prevUrl, allowLocalhost, effectiveNavGuardOpts);
  };

  const commitForbidden = ctx.allowCommit === false;
  const commitActionOpts = (approved: boolean) => ({
    confirmCommit: approved,
    ...(commitForbidden ? { forbidCommit: true } : {}),
  });
  const checkCommitApproval = async (
    action: string,
    targetLabel: string,
    reason: string,
    urlNow: string,
  ): Promise<boolean> => {
    if (commitForbidden) return false;
    if (ctx.confirmCommit) return true;
    const handler = ctx.onCommitGate ?? page.getCommitGateHandler?.();
    if (typeof handler === 'function') {
      try {
        const d: unknown = await handler({ action, target: targetLabel, url: urlNow, reason });
        return d === true || d === 'allow';
      } catch {
        return false;
      }
    }
    return false;
  };

  const clampedMinScore =
    typeof ctx.minScore === 'number' && Number.isFinite(ctx.minScore)
      ? Math.min(0.98, Math.max(0.55, ctx.minScore))
      : undefined;
  const clampedMinMargin =
    typeof ctx.minMargin === 'number' && Number.isFinite(ctx.minMargin)
      ? Math.min(0.4, Math.max(0.04, ctx.minMargin))
      : undefined;

  let lastFocusRect: readonly [number, number, number, number] | null = null;
  const anchorOpts = (anchor: SemanticAnchor, isTemplatedLabel = false) => ({
    ...(clampedMinScore !== undefined ? { minScore: clampedMinScore } : {}),
    ...(clampedMinMargin !== undefined ? { minMargin: clampedMinMargin } : {}),
    ...(anchor.iconAlign256?.length === 256 ? { iconQueryVec256: new Float32Array(anchor.iconAlign256) } : {}),
    ...(isTemplatedLabel ? { isTemplatedLabel: true } : {}),
    ...(lastFocusRect ? { lastFocusRect } : {}),
  });

  // Resolve fragment entry steps & pre-flight step/secret checks BEFORE resolving any secrets
  let effectiveSteps: WebMcpStep[] = tool.steps;
  if (tool.entry.kind === 'fragment') {
    const frag = doc.fragments?.[tool.entry.fragment];
    if (!frag || !Array.isArray(frag.steps)) {
      return result.fail('error', page.world?.url || '', {
        error: `Fragment "${tool.entry.fragment}" referenced by tool "${toolName}" not found in ${doc.id}.webmcp`,
      });
    }
    effectiveSteps = [...frag.steps, ...tool.steps];
  }
  if (effectiveSteps.length > 150) {
    return result.fail('error', '', {
      error: `Refused to execute "${doc.id}/${toolName}": expanded step count (${effectiveSteps.length}) exceeds maximum 150`,
    });
  }
  if (tool.entry.kind === 'url' && hasSecretPlaceholder(tool.entry.url)) {
    return result.fail('error', '', {
      error: `Refused to execute "${doc.id}/${toolName}": {{secret:*}} placeholders are forbidden in entry.url`,
    });
  }
  const forbiddenNavSecretStep = effectiveSteps.find((st) => st.kind === 'navigate' && hasSecretPlaceholder(st.url));
  if (forbiddenNavSecretStep) {
    return result.fail('error', '', {
      error: `Refused to execute "${doc.id}/${toolName}": {{secret:*}} placeholders are forbidden in navigate step "${forbiddenNavSecretStep.id}".url`,
    });
  }
  const forbiddenRelSecret = findForbiddenSecretInAnchorRelativeTo(effectiveSteps);
  if (forbiddenRelSecret) {
    return result.fail('error', '', {
      error: `Refused to execute "${doc.id}/${toolName}": {{secret:*}} placeholders are forbidden in ${forbiddenRelSecret}`,
    });
  }

  const formatReplayDialogWarning = (
    dialogs: Array<{ dialogType: string; accepted: boolean }>,
  ): string | null => {
    if (!dialogs.length) return null;
    const counts = new Map<string, number>();
    for (const d of dialogs) {
      const kind = d.dialogType === 'confirm' || d.dialogType === 'prompt' || d.dialogType === 'alert' || d.dialogType === 'beforeunload'
        ? d.dialogType
        : 'dialog';
      const outcome = kind === 'alert' ? 'acknowledged' : d.accepted ? 'accepted' : 'dismissed';
      const label = `${kind} (${outcome})`;
      counts.set(label, (counts.get(label) ?? 0) + 1);
    }
    const parts = Array.from(counts.entries()).map(([label, n]) => (n > 1 ? `${n}x ${label}` : label));
    return `Native JS dialog(s) triggered during replay: ${parts.join(', ')}`;
  };

  let secretVariants: string[] = [];
  const finalizeResult = (res: WebMcpExecutionResult): WebMcpExecutionResult => {
    const replayDialogs = typeof page.consumeDialogs === 'function' ? page.consumeDialogs() : [];
    const dialogWarn = formatReplayDialogWarning(replayDialogs);
    const mergedWarnings = dialogWarn
      ? [...(res.warnings ?? []), dialogWarn]
      : res.warnings;
    const baseRes: WebMcpExecutionResult =
      mergedWarnings && mergedWarnings.length > 0 ? { ...res, warnings: mergedWarnings } : res;
    if (secretVariants.length === 0) return baseRes;
    return {
      ...baseRes,
      url: redactExpandedSecretsInString(baseRes.url, secretVariants),
      outputs: redactExpandedSecretsInValue(baseRes.outputs, secretVariants) as Record<string, unknown>,
      steps: baseRes.steps.map((s) => ({ ...s, note: redactExpandedSecretsInString(s.note, secretVariants) })),
      ...(baseRes.warnings ? { warnings: baseRes.warnings.map((w) => redactExpandedSecretsInString(w, secretVariants)) } : {}),
      ...(baseRes.healRequest
        ? { healRequest: redactExpandedSecretsInValue(baseRes.healRequest, secretVariants) as WebMcpExecutionResult['healRequest'] }
        : {}),
      ...(baseRes.commitGate
        ? { commitGate: redactExpandedSecretsInValue(baseRes.commitGate, secretVariants) as WebMcpExecutionResult['commitGate'] }
        : {}),
      ...(baseRes.antiBot
        ? { antiBot: redactExpandedSecretsInValue(baseRes.antiBot, secretVariants) as WebMcpExecutionResult['antiBot'] }
        : {}),
      ...(baseRes.error !== undefined ? { error: redactExpandedSecretsInString(baseRes.error, secretVariants) } : {}),
    };
  };

  const commitBlocked = (stepId: string, label: string, reason: string, url: string, message?: string) => {
    const msg = message ?? `Commit Gate blocked "${label}" (${reason})`;
    return result.fail('commit_gate_blocked', url, {
      commitGate: { stepId, label, reason, message: msg },
      error: msg,
    });
  };

  // Pause live trace recording during replay so `.webmcp` execution NEVER pollutes `CausalTraceBuffer`!
  // Also drain any pre-existing unconsumed dialogs so only dialogs triggered by THIS replay are reported.
  if (typeof page.consumeDialogs === 'function') page.consumeDialogs();
  const traceBuf = page.trace;
  traceBuf?.pause?.();
  try {
    const rawRes = await (async (): Promise<WebMcpExecutionResult> => {
      let requiresControlChange = false;
      for (const step of effectiveSteps) {
        const invalid = controlChangeExpectationError(step);
        if (invalid) throw new Error(`Step "${step.id}" expect.controlChange: ${invalid}`);
        if (step.kind === 'act' && step.expect?.controlChange) requiresControlChange = true;
      }

      // 1) Verify entry URL templates & origin confinement BEFORE resolving ANY step secrets!
      let targetEntryUrl: string | null = null;
      let preObserved: { world: CycladeWorld } | null = null;
      if (tool.entry.kind === 'url') {
        targetEntryUrl = interpolateUrlTemplate(tool.entry.url, args, {}, requiredInputKeys);
        checkOrigin(targetEntryUrl, true);
      } else {
        preObserved = await page.observe();
        if (!preObserved.world.url) {
          throw new Error(`.webmcp domain confinement violated: current page has no verifiable origin for "${doc.id}/${toolName}"`);
        }
        checkOrigin(preObserved.world.url);
      }
      for (const step of effectiveSteps) {
        if (step.kind === 'navigate') {
          interpolateUrlTemplate(step.url, args, {}, requiredInputKeys);
        }
      }

      const secrets = await resolveSecrets([requiresControlChange ? undefined : tool.fastPaths, effectiveSteps], ctx.resolveSecret);
      secretVariants = expandSecretVariants(secrets, 1);
      if (typeof page.registerTaintedSecret === 'function') {
        for (const rawSecret of Object.values(secrets)) {
          if (typeof rawSecret === 'string' && rawSecret.length > 0) {
            page.registerTaintedSecret(rawSecret);
          }
        }
      }

      let obs: { world: CycladeWorld };
      if (targetEntryUrl !== null) {
        obs = await page.goto(targetEntryUrl, { trustedEntry: true });
        if (obs.world.url) checkOrigin(obs.world.url);
      } else {
        obs = preObserved!;
      }

      const entryAntiBot = getWorldAntiBot(obs.world);
      if (entryAntiBot) {
        return result.fail('error', obs.world.url, {
          antiBot: entryAntiBot,
          error: `Access blocked by anti-bot/WAF challenge (${entryAntiBot.reason})`,
        });
      }

      if (doc.auth?.mode === 'session' && obs.world.scene12 === 'LOGIN_WALL') {
        return result.fail('needs_login', obs.world.url, {
          error: 'Session not authenticated (LOGIN_WALL detected by Cyclade-1).',
        });
      }

      // 1B) Auto-dismiss blocking overlays & fixed consent banners when `doc.obstacles.autoDismiss` is active
      if (doc.obstacles?.autoDismiss && effectiveSteps[0]?.kind !== 'dismiss_obstacles') {
        const tObs = Date.now();
        const prefer = doc.obstacles.prefer ?? 'reject';
        const exitNode = findObstacleDismissNode(obs.world, prefer);
        if (exitNode) {
          const prevObsUrl = obs.world.url || '';
          try {
            obs = await page.click(exitNode.idx, commitActionOpts(false));
            checkMidChainOrigin(prevObsUrl, obs.world.url);
            steps.push({
              stepId: 'auto_dismiss_obstacles',
              kind: 'dismiss_obstacles',
              ok: true,
              speed: 2,
              note: `auto-dismissed @${exitNode.idx} (${prefer})`,
              elapsedMs: Date.now() - tObs,
            });
          } catch (err) {
            if (isFatalObstacleError(err)) throw err;
            steps.push({
              stepId: 'auto_dismiss_obstacles',
              kind: 'dismiss_obstacles',
              ok: true,
              speed: 2,
              skipped: true,
              note: `auto-dismiss click non-fatal (${err instanceof Error ? err.message.slice(0, 80) : 'error'})`,
              elapsedMs: Date.now() - tObs,
            });
            obs = await page.observe();
            checkMidChainOrigin(prevObsUrl, obs.world.url);
          }
        }
      }

      // 1C) Vitesse 1A — W3C WebMCP native fast-path
      if (!requiresControlChange) {
        const nativeOutcome = await tryNativeWebMcpFastPath({
          tool,
          world: obs.world,
          page,
          args,
          secrets,
          outputs,
          steps,
          commitForbidden,
          confirmCommit: ctx.confirmCommit,
          checkOrigin,
          checkCommitApproval,
          commitActionOpts,
          result,
        });
        if (nativeOutcome) return nativeOutcome;
      }

      // 2) Exécution des étapes déclaratives Vitesse 2 (0 LLM)
      let prevStepMayMountOverlay = false;
      let prevStepChangedView = false;
      let midChainDismissCount = 0;

      const tryMidChainObstacleDismiss = async (anchor: SemanticAnchor): Promise<boolean> => {
        if (
          !doc.obstacles?.autoDismiss ||
          midChainDismissCount >= 3 ||
          !obs.world.blockingOverlay ||
          anchor.zoneHint === 'overlay' ||
          anchor.matchMode === 'dynamic_option'
        ) {
          return false;
        }
        const prefer = doc.obstacles.prefer ?? 'reject';
        const exitNode = findObstacleDismissNode(obs.world, prefer);
        if (!exitNode) return false;
        const tObs = Date.now();
        const prevObsUrl = obs.world.url || '';
        const prevObsWorld = obs.world;
        midChainDismissCount++;
        try {
          obs = await page.click(exitNode.idx, commitActionOpts(false));
          checkMidChainOrigin(prevObsUrl, obs.world.url);
          steps.push({
            stepId: `auto_dismiss_mid_chain_${midChainDismissCount}`,
            kind: 'dismiss_obstacles',
            ok: true,
            speed: 2,
            note: `mid-chain auto-dismissed @${exitNode.idx} (${prefer})`,
            elapsedMs: Date.now() - tObs,
          });
          return true;
        } catch (err) {
          if (isFatalObstacleError(err)) throw err;
          steps.push({
            stepId: `auto_dismiss_mid_chain_${midChainDismissCount}`,
            kind: 'dismiss_obstacles',
            ok: true,
            speed: 2,
            skipped: true,
            note: `mid-chain auto-dismiss non-fatal (${err instanceof Error ? err.message.slice(0, 80) : 'error'})`,
            elapsedMs: Date.now() - tObs,
          });
          obs = await page.observe();
          checkMidChainOrigin(prevObsUrl, obs.world.url);
          return obs.world !== prevObsWorld;
        }
      };

      const resolveAnchorResilient = async (anchor: SemanticAnchor, isTemplatedLabel: boolean, allowViewSettle: boolean) => {
        let r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
        if (!r.resolved || r.nodeIdx < 0) {
          if (await tryMidChainObstacleDismiss(anchor)) {
            r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
          }
        }
        const isDynamicOption =
          anchor.matchMode === 'dynamic_option' ||
          (isTemplatedLabel && (anchor.zoneHint === 'overlay' || anchor.roleHint === 'option'));
        const mayWaitOverlay =
          prevStepMayMountOverlay || anchor.zoneHint === 'overlay' || hasEmptyBlockingOverlay(obs.world);
        const effectiveMinScore = clampedMinScore ?? 0.78;
        const missingAfterViewChange =
          allowViewSettle && prevStepChangedView && (r.candidates.length === 0 || r.score < effectiveMinScore);
        if ((!r.resolved || r.nodeIdx < 0) && (isDynamicOption || mayWaitOverlay || missingAfterViewChange) && typeof page.wait === 'function') {
          const retryMs = isDynamicOption || missingAfterViewChange ? 350 : 300;
          for (let attempt = 0; attempt < 2 && (!r.resolved || r.nodeIdx < 0); attempt++) {
            obs = await page.wait(retryMs);
            if (await tryMidChainObstacleDismiss(anchor)) {
              r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
              if (r.resolved && r.nodeIdx >= 0) break;
            }
            r = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplatedLabel));
          }
        }
        return r;
      };

      /** Shared click executor with disabled-control wait/retry & Commit Gate re-evaluation. */
      const clickWithDisabledRetry = async (
        stepId: string,
        anchor: SemanticAnchor,
        isTemplated: boolean,
        initialRes: AnchorResolutionResult,
        initialApproved: boolean,
      ): Promise<{ resolved: AnchorResolutionResult; blockedRes?: WebMcpExecutionResult }> => {
        let curRes = initialRes;
        let approved = initialApproved;
        obs = await page.click(curRes.nodeIdx, commitActionOpts(approved));
        if (actionOutcomeOf(obs).blocked === 'disabled' && typeof page.wait === 'function') {
          for (let retry = 0; retry < 2 && actionOutcomeOf(obs).blocked === 'disabled'; retry++) {
            obs = await page.wait(350);
            const reRes = resolveSemanticAnchor(anchor, obs.world, anchorOpts(anchor, isTemplated));
            if (!reRes.resolved || reRes.nodeIdx < 0) break;
            const reNode = obs.world.nodes[reRes.nodeIdx];
            if (reNode.atom.disabled) continue;
            const reGuard = evaluateEffectiveCommitGuard(obs.world, reNode);
            if (reGuard.requiresConfirmation && !approved) {
              approved = await checkCommitApproval('click', anchor.label, reGuard.reason, obs.world.url);
              if (!approved) {
                return { resolved: curRes, blockedRes: commitBlocked(stepId, anchor.label, reGuard.reason, obs.world.url) };
              }
            }
            curRes = reRes;
            obs = await page.click(curRes.nodeIdx, commitActionOpts(approved));
          }
        }
        lastFocusRect = null;
        return { resolved: curRes };
      };

      type FilledControl = { anchor: SemanticAnchor; source: CycladeNode['atom']; url: string; value: string };
      let filled: FilledControl | undefined;

      for (const step of effectiveSteps) {
        const precedingFill: FilledControl | undefined = filled;
        filled = undefined;
        const tStep = Date.now();
        const patch = activeOverlay?.anchorPatches?.[`${toolName}:${step.id}`];

        if (step.kind === 'navigate') {
          const prevUrl = obs.world.url || '';
          const navUrl = interpolateUrlTemplate(step.url, args, {}, requiredInputKeys);
          checkOrigin(navUrl, false);
          obs = await page.goto(navUrl);
          checkMidChainOrigin(prevUrl, obs.world.url);
          const navAntiBot = getWorldAntiBot(obs.world);
          if (navAntiBot) {
            return result.fail('error', obs.world.url, {
              antiBot: navAntiBot,
              error: `Access blocked by anti-bot/WAF challenge (${navAntiBot.reason})`,
            });
          }
          const navExp = verifyStepExpectation(step.expect, obs.world);
          if (!navExp.ok) return result.fail(navExp.status ?? 'error', obs.world.url, { error: navExp.reason });
          prevStepMayMountOverlay = false;
          prevStepChangedView = true;
          lastFocusRect = null;
          steps.push({ stepId: step.id, kind: 'navigate', ok: true, speed: 2, note: `navigate ${navUrl}`, elapsedMs: Date.now() - tStep });
          continue;
        }

        if (step.kind === 'wait') {
          const prevUrl = obs.world.url || '';
          const boundedMs = Math.min(10_000, Math.max(0, Number(step.ms) || 0));
          obs = typeof page.wait === 'function' ? await page.wait(boundedMs) : await page.observe();
          checkMidChainOrigin(prevUrl, obs.world.url);
          prevStepMayMountOverlay = false;
          prevStepChangedView = false;
          steps.push({ stepId: step.id, kind: 'wait', ok: true, speed: 2, note: `wait ${boundedMs}ms`, elapsedMs: Date.now() - tStep });
          continue;
        }

        if (step.kind === 'dismiss_obstacles') {
          prevStepMayMountOverlay = false;
          prevStepChangedView = false;
          const prefer = step.prefer ?? doc.obstacles?.prefer ?? 'reject';
          const hintAnchor = step.anchor ? bindWebMcpAnchor(step.anchor, patch, args).anchor : undefined;
          const exitNode = findObstacleDismissNode(obs.world, prefer, hintAnchor);
          if (exitNode) {
            const prevUrl = obs.world.url || '';
            try {
              obs = await page.click(exitNode.idx, commitActionOpts(false));
              checkMidChainOrigin(prevUrl, obs.world.url);
              steps.push({ stepId: step.id, kind: 'dismiss_obstacles', ok: true, speed: 2, note: `dismissed @${exitNode.idx} (${prefer})`, elapsedMs: Date.now() - tStep });
            } catch (err) {
              if (isFatalObstacleError(err)) throw err;
              steps.push({
                stepId: step.id,
                kind: 'dismiss_obstacles',
                ok: true,
                speed: 2,
                skipped: true,
                note: `dismiss_obstacles non-fatal (${err instanceof Error ? err.message.slice(0, 80) : 'error'})`,
                elapsedMs: Date.now() - tStep,
              });
              obs = await page.observe();
              checkMidChainOrigin(prevUrl, obs.world.url);
            }
          } else if (obs.world.blockingOverlay) {
            const prevUrl = obs.world.url || '';
            try {
              obs = await page.press('Escape', commitActionOpts(false));
              checkMidChainOrigin(prevUrl, obs.world.url);
              steps.push({ stepId: step.id, kind: 'dismiss_obstacles', ok: true, speed: 2, note: 'pressed Escape on blocking overlay', elapsedMs: Date.now() - tStep });
            } catch (err) {
              if (isFatalObstacleError(err)) throw err;
              steps.push({
                stepId: step.id,
                kind: 'dismiss_obstacles',
                ok: true,
                speed: 2,
                skipped: true,
                note: `dismiss_obstacles Escape non-fatal (${err instanceof Error ? err.message.slice(0, 80) : 'error'})`,
                elapsedMs: Date.now() - tStep,
              });
              obs = await page.observe();
              checkMidChainOrigin(prevUrl, obs.world.url);
            }
          } else {
            steps.push({ stepId: step.id, kind: 'dismiss_obstacles', ok: true, speed: 2, skipped: true, note: 'no obstacle present (skipped)', elapsedMs: Date.now() - tStep });
          }
          continue;
        }

        if (step.kind === 'act') {
          if (step.action === 'back') {
            const prevUrl = obs.world.url || '';
            obs = typeof page.back === 'function' ? await page.back() : await page.observe();
            checkMidChainOrigin(prevUrl, obs.world.url);
            const backExp = verifyStepExpectation(step.expect, obs.world);
            if (!backExp.ok) return result.fail(backExp.status ?? 'error', obs.world.url, { error: backExp.reason });
            prevStepMayMountOverlay = false;
            prevStepChangedView = true;
            lastFocusRect = null;
            steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, note: 'back', elapsedMs: Date.now() - tStep });
            continue;
          }
          if (step.action === 'scroll') {
            const valStr = String(step.value ?? 'down').toLowerCase();
            const dir = valStr === 'up' || valStr === 'top' || valStr === 'bottom' || valStr === 'down' ? valStr : 'down';
            const numY = typeof step.value === 'number' && Number.isFinite(step.value) ? step.value : undefined;
            obs = await page.scroll(dir, undefined, numY);
            prevStepMayMountOverlay = false;
            prevStepChangedView = false;
            steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, note: `scroll ${numY !== undefined ? `y=${numY}` : dir}`, elapsedMs: Date.now() - tStep });
            continue;
          }
          if ((step.action === 'press_enter' || step.action === 'press') && !step.anchor) {
            const prevUrl = obs.world.url || '';
            const rawKey =
              step.action === 'press_enter'
                ? 'Enter'
                : String(step.value !== undefined ? interpolateTemplate(step.value, args, {}) : 'Enter') || 'Enter';
            const { isEnter: isEnterKey, isSpace: isSpaceKey } = canonicalizeKey(rawKey);
            const formHit = isEnterKey ? safeEvaluateFormSubmitCommitGuard(obs.world, null) : null;
            let spaceHit: { label: string; reason: string } | null = null;
            if (isSpaceKey) {
              const focusedNode = obs.world.nodes.find((nd) => !nd.atom.occluded && (nd.state12?.focused ?? 0) >= 0.5);
              if (focusedNode) {
                const fa = focusedNode.atom;
                const isTextCtrl =
                  (fa.isNativeInput && !/^(?:submit|button|reset|image)$/i.test(fa.inputType)) ||
                  fa.tag === 'TEXTAREA' ||
                  fa.isEditable ||
                  /^(?:textbox|searchbox|combobox)$/i.test(fa.roleAttr || '');
                if (!isTextCtrl || sensitiveSubmissions.has(fa)) {
                  const sv = evaluateEffectiveCommitGuard(obs.world, focusedNode);
                  if (sv.requiresConfirmation) {
                    spaceHit = { label: obs.world.labelOf(focusedNode.idx) || `@${focusedNode.idx}`, reason: sv.reason };
                  }
                }
              }
            }
            let approved = Boolean(!commitForbidden && ctx.confirmCommit);
            if ((step.commit || formHit?.verdict.requiresConfirmation || spaceHit) && !approved) {
              const lbl = formHit?.label || spaceHit?.label || rawKey;
              const reason = formHit?.verdict.reason || spaceHit?.reason || 'STEP_COMMIT';
              approved = await checkCommitApproval(step.action, lbl, reason, obs.world.url);
              if (!approved) return commitBlocked(step.id, lbl, reason, obs.world.url);
            }
            try {
              obs = await page.press(rawKey, commitActionOpts(approved));
            } catch (e) {
              if (e instanceof CommitGateError) return commitBlocked(step.id, e.target, e.verdict.reason, obs.world.url, e.message);
              throw e;
            }
            checkMidChainOrigin(prevUrl, obs.world.url);
            const expRes = verifyStepExpectation(step.expect, obs.world);
            if (!expRes.ok) {
              steps.push({ stepId: step.id, kind: 'act', ok: false, speed: 2, note: expRes.reason ?? 'Expectation failed', elapsedMs: Date.now() - tStep });
              return result.fail(expRes.status ?? 'error', obs.world.url, { error: expRes.reason });
            }
            prevStepMayMountOverlay = !isEnterKey && !/^(?:escape|esc|tab|arrow)/i.test(rawKey);
            prevStepChangedView = isEnterKey;
            steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, note: `press ${rawKey}`, elapsedMs: Date.now() - tStep });
            continue;
          }
          if (!step.anchor) {
            throw new Error(`Step "${step.id}" (${step.action}) is missing an anchor`);
          }
          const { anchor, isTemplatedLabel } = bindWebMcpAnchor(step.anchor, patch, args);
          const paired =
            (step.action === 'press_enter' || step.action === 'press') &&
            precedingFill &&
            isDeepStrictEqual(precedingFill.anchor, step.anchor)
              ? precedingFill
              : undefined;
          let r: AnchorResolutionResult;
          if (paired) {
            const { source } = paired;
            const target = obs.world.nodes.find(
              ({ atom }) =>
                atom.backendId === source.backendId &&
                atom.frameId === source.frameId &&
                atom.frameSessionId === source.frameSessionId,
            );
            if (!target || obs.world.url !== paired.url) {
              throw new Error('The filled control or its document changed. Key not sent.');
            }
            r = resolveSemanticAnchor(anchor, obs.world, {
              ...anchorOpts(anchor, isTemplatedLabel),
              requiredNodeIdx: target.idx,
              filledSource: source,
            });
          } else {
            r = await resolveAnchorResilient(anchor, isTemplatedLabel, true);
          }

          if (!r.resolved || r.nodeIdx < 0) {
            if (step.optional) {
              steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, skipped: true, note: `optional "${anchor.label}" absent — skipped`, elapsedMs: Date.now() - tStep });
              continue;
            }
            const stepAntiBot = getWorldAntiBot(obs.world);
            if (stepAntiBot) {
              return result.fail('error', obs.world.url, {
                antiBot: stepAntiBot,
                error: `Access blocked by anti-bot/WAF challenge (${stepAntiBot.reason})`,
              });
            }
            return result.fail('needs_heal', obs.world.url, {
              healRequest: r.healRequest ? { ...r.healRequest, stepId: step.id, patchKey: `${toolName}:${step.id}` } : undefined,
              error: r.healRequest?.reason || `Unresolved anchor: ${anchor.label}`,
            });
          }
          const node = obs.world.nodes[r.nodeIdx];
          const worldBeforeAct = obs.world;
          const isSecretVal = hasSecretPlaceholder(step.value);
          if (isSecretVal && obs.world.url) checkOrigin(obs.world.url);
          const val = step.value !== undefined ? interpolateTemplate(step.value, args, secrets) : undefined;
          const pressKeyStr = step.action === 'press' ? String(val ?? 'Enter') : '';
          const canonicalPress = step.action === 'press' ? canonicalizeKey(pressKeyStr) : null;
          const isEnterLikePress = step.action === 'press_enter' || Boolean(canonicalPress?.isEnter);
          const isNewlineFillSubmit = step.action === 'fill' && typeof val === 'string' && /[\r\n]/.test(val);
          const { guard, guardLabel } = evaluateReplayControlGuard(obs.world, node, anchor.label, {
            isSelectAction: step.action === 'select',
            isToggleAction: step.action === 'toggle',
            checkFormSubmit: isEnterLikePress || isNewlineFillSubmit,
          });
          let stepApproved = Boolean(!commitForbidden && ctx.confirmCommit);
          if ((step.commit || guard.requiresConfirmation) && !stepApproved) {
            const blockReason = step.commit ? 'STEP_COMMIT' : guard.reason;
            stepApproved = await checkCommitApproval(
              step.action,
              guardLabel,
              blockReason,
              obs.world.url,
            );
            if (!stepApproved) return commitBlocked(step.id, guardLabel, blockReason, obs.world.url);
          }
          const prevUrlBeforeAct = worldBeforeAct.url || '';
          try {
            if (step.action === 'fill') {
              lastFocusRect = node.atom.docRect;
              obs = await page.type(r.nodeIdx, String(val ?? ''), {
                ...commitActionOpts(stepApproved),
                ...(isSecretVal ? { sensitive: true, secretAlias: extractSecretAlias(step.value) } : {}),
              });
            } else if (step.action === 'select') {
              lastFocusRect = node.atom.docRect;
              obs = await page.select(r.nodeIdx, String(val ?? ''), commitActionOpts(stepApproved));
            } else if (step.action === 'toggle') {
              obs = await page.toggle(r.nodeIdx, val === undefined ? undefined : Boolean(val), commitActionOpts(stepApproved));
            } else if (step.action === 'press_enter' || step.action === 'press') {
              if (!(await page.focusNode(r.nodeIdx, paired?.value))) {
                throw new Error('Unable to verify the focused control or its value. Key not sent.');
              }
              obs = await page.press(step.action === 'press_enter' ? 'Enter' : String(val ?? 'Enter'), commitActionOpts(stepApproved));
              if (step.action === 'press_enter') lastFocusRect = null;
            } else {
              const clickOutcome = await clickWithDisabledRetry(step.id, anchor, isTemplatedLabel, r, stepApproved);
              r = clickOutcome.resolved;
              if (clickOutcome.blockedRes) return clickOutcome.blockedRes;
            }
          } catch (e) {
            if (e instanceof CommitGateError) return commitBlocked(step.id, e.target, e.verdict.reason, obs.world.url, e.message);
            throw e;
          }
          const actOutcome = actionOutcomeOf(obs);
          if (actOutcome.failed) {
            const hint = actOutcome.blocked
              ? `${actOutcome.blocked}${actOutcome.unlockedBy?.length ? ` (unlockedBy: ${actOutcome.unlockedBy.join(', ')})` : ''}`
              : 'action returned ok=false';
            steps.push({ stepId: step.id, kind: 'act', ok: false, speed: 2, score: r.score, margin: r.margin, note: `${step.action} @${r.nodeIdx} failed: ${hint}`, elapsedMs: Date.now() - tStep });
            return result.fail('error', obs.world.url, { error: `Step "${step.id}" (${step.action} "${anchor.label}") failed: ${hint}` });
          }
          checkMidChainOrigin(prevUrlBeforeAct, obs.world.url);
          const expRes = verifyStepExpectation(step.expect, obs.world);
          if (!expRes.ok) {
            steps.push({ stepId: step.id, kind: 'act', ok: false, speed: 2, note: expRes.reason ?? 'Expectation failed', elapsedMs: Date.now() - tStep });
            return result.fail(expRes.status ?? 'error', obs.world.url, { error: expRes.reason });
          }
          prevStepMayMountOverlay =
            step.action === 'click'
              ? Boolean(
                  anchor.causalEffect === 'OPEN_OVERLAY' ||
                    anchor.causalEffect === 'REVEALS_FIELDS' ||
                    anchor.causalEffect === 'UNLOCKS_CONTROLS' ||
                    anchor.role40 === 'DISCLOSURE_TOGGLE' ||
                    anchor.role40 === 'ICON_BUTTON' ||
                    anchor.role40 === 'SEARCH_INPUT' ||
                    anchor.stableAttrHint?.startsWith('haspopup=') ||
                    node.causal8 === 'OPEN_OVERLAY' ||
                    node.causal8 === 'REVEALS_FIELDS' ||
                    node.role40 === 'DISCLOSURE_TOGGLE' ||
                    (node.atom.hasPopup && node.atom.hasPopup !== 'false') ||
                    (!worldBeforeAct.blockingOverlay && obs.world.blockingOverlay) ||
                    hasEmptyBlockingOverlay(obs.world),
                )
              : step.action === 'press' && !canonicalPress?.isEscape && !/^(?:tab|arrow)/i.test(canonicalPress?.mainKey ?? '');
          prevStepChangedView = step.action === 'click' || isEnterLikePress;
          if (step.action === 'fill') {
            filled = { anchor: step.anchor, source: node.atom, url: prevUrlBeforeAct, value: String(val ?? '') };
          }
          steps.push({ stepId: step.id, kind: 'act', ok: true, speed: 2, score: r.score, margin: r.margin, note: `${step.action} @${r.nodeIdx}`, elapsedMs: Date.now() - tStep });
          continue;
        }

        if (step.kind === 'fill_form') {
          const prevUrlBeforeForm = obs.world.url || '';
          if (step.fields.some((f) => hasSecretPlaceholder(f.value)) && obs.world.url) checkOrigin(obs.world.url);
          let formBaseApproved = Boolean(!commitForbidden && ctx.confirmCommit);
          if (step.commit && !formBaseApproved) {
            const submitLbl = step.submitAnchor?.label || step.id;
            formBaseApproved = await checkCommitApproval('fill_form', submitLbl, 'STEP_COMMIT', obs.world.url);
            if (!formBaseApproved) {
              return commitBlocked(step.id, submitLbl, 'STEP_COMMIT', obs.world.url, `Commit Gate blocked fill_form "${submitLbl}"`);
            }
          }
          let minFieldScore = Infinity;
          let minFieldMargin = Infinity;
          for (let fi = 0; fi < step.fields.length; fi++) {
            const f = step.fields[fi];
            const fieldPatch =
              activeOverlay?.anchorPatches?.[`${toolName}:${step.id}:${fi}`] ??
              (step.fields.length === 1 && !step.submitAnchor ? patch : undefined);
            const { anchor, isTemplatedLabel } = bindWebMcpAnchor(f.anchor, fieldPatch, args);
            const r = await resolveAnchorResilient(anchor, isTemplatedLabel, fi === 0);
            if (!r.resolved || r.nodeIdx < 0) {
              return result.fail('needs_heal', obs.world.url, {
                healRequest: r.healRequest ? { ...r.healRequest, stepId: step.id, fieldIndex: fi, patchKey: `${toolName}:${step.id}:${fi}` } : undefined,
                error: r.healRequest?.reason || `Unresolved field: ${anchor.label}`,
              });
            }
            if (r.score < minFieldScore) minFieldScore = r.score;
            if (r.margin < minFieldMargin) minFieldMargin = r.margin;
            const isFieldSecret = hasSecretPlaceholder(f.value);
            if (isFieldSecret && obs.world.url) checkOrigin(obs.world.url);
            const val = interpolateTemplate(f.value, args, secrets);
            const nd = obs.world.nodes[r.nodeIdx];
            const explicitAction = f.action;
            const useToggle =
              explicitAction === 'toggle' || (!explicitAction && (nd.atom.isNativeCheckRadio || typeof val === 'boolean'));
            const useSelect =
              !useToggle &&
              (explicitAction === 'select' ||
                (!explicitAction && (nd.atom.isNativeSelect || (!nd.atom.isNativeInput && !nd.atom.isEditable && nd.role40 === 'SELECT_DROPDOWN'))));
            const fieldHasNewlineSubmit = !useToggle && !useSelect && typeof val === 'string' && /[\r\n]/.test(val);
            const { guard: fieldEffectiveGuard, guardLabel: fGuardLbl } = evaluateReplayControlGuard(obs.world, nd, anchor.label, {
              isSelectAction: useSelect,
              isToggleAction: useToggle,
              checkFormSubmit: fieldHasNewlineSubmit,
            });
            // Keep `formBaseApproved` immutable across fields so approving one field NEVER bleeds into later fields or `submitAnchor`!
            let fieldApproved = formBaseApproved;
            if (fieldEffectiveGuard.requiresConfirmation && !fieldApproved) {
              const fGuardReason = commitForbidden ? 'FLOW_ALLOW_COMMIT_FALSE' : fieldEffectiveGuard.reason;
              fieldApproved = await checkCommitApproval(
                useToggle ? 'toggle' : useSelect ? 'select' : 'fill_form',
                fGuardLbl,
                fGuardReason,
                obs.world.url,
              );
              if (!fieldApproved) return commitBlocked(step.id, fGuardLbl, fGuardReason, obs.world.url);
            }
            lastFocusRect = nd.atom.docRect;
            try {
              if (useToggle) {
                obs = await page.toggle(r.nodeIdx, Boolean(val), commitActionOpts(fieldApproved));
              } else if (useSelect) {
                obs = await page.select(r.nodeIdx, String(val ?? ''), commitActionOpts(fieldApproved));
              } else {
                obs = await page.type(r.nodeIdx, String(val ?? ''), {
                  ...commitActionOpts(fieldApproved),
                  ...(isFieldSecret ? { sensitive: true, secretAlias: extractSecretAlias(f.value) } : {}),
                });
              }
            } catch (e) {
              if (e instanceof CommitGateError) return commitBlocked(step.id, e.target, e.verdict.reason, obs.world.url, e.message);
              throw e;
            }
            const fieldOutcome = actionOutcomeOf(obs);
            if (fieldOutcome.failed) {
              const hint = fieldOutcome.blocked || 'field interaction returned ok=false';
              steps.push({ stepId: step.id, kind: 'fill_form', ok: false, speed: 2, note: `field[${fi}] "${anchor.label}" failed: ${hint}`, elapsedMs: Date.now() - tStep });
              return result.fail('error', obs.world.url, { error: `Step "${step.id}" field "${anchor.label}" failed: ${hint}` });
            }
          }
          if (step.submit && step.submitAnchor) {
            const submitPatch = activeOverlay?.anchorPatches?.[`${toolName}:${step.id}:submit`] ?? patch;
            const { anchor: sAnchor, isTemplatedLabel: sTemplated } = bindWebMcpAnchor(step.submitAnchor, submitPatch, args);
            const sr = resolveSemanticAnchor(sAnchor, obs.world, anchorOpts(sAnchor, sTemplated));
            if (!sr.resolved || sr.nodeIdx < 0) {
              return result.fail('needs_heal', obs.world.url, {
                healRequest: sr.healRequest ? { ...sr.healRequest, stepId: step.id, patchKey: `${toolName}:${step.id}:submit` } : undefined,
                error: sr.healRequest?.reason || `Unresolved submit button: ${sAnchor.label}`,
              });
            }
            const sNode = obs.world.nodes[sr.nodeIdx];
            const sGuard = evaluateEffectiveCommitGuard(obs.world, sNode);
            let submitApproved = formBaseApproved;
            if ((step.commit || sGuard.requiresConfirmation) && !submitApproved) {
              const submitBlockReason = step.commit ? 'STEP_COMMIT' : sGuard.reason;
              submitApproved = await checkCommitApproval('click', sAnchor.label, submitBlockReason, obs.world.url);
              if (!submitApproved) return commitBlocked(step.id, sAnchor.label, submitBlockReason, obs.world.url);
            }
            try {
              const submitClick = await clickWithDisabledRetry(step.id, sAnchor, sTemplated, sr, submitApproved);
              if (submitClick.blockedRes) return submitClick.blockedRes;
            } catch (e) {
              if (e instanceof CommitGateError) return commitBlocked(step.id, e.target, e.verdict.reason, obs.world.url, e.message);
              throw e;
            }
            const subOutcome = actionOutcomeOf(obs);
            if (subOutcome.failed) {
              const hint = subOutcome.blocked
                ? `${subOutcome.blocked}${subOutcome.unlockedBy?.length ? ` (unlockedBy: ${subOutcome.unlockedBy.join(', ')})` : ''}`
                : 'submit returned ok=false';
              steps.push({ stepId: step.id, kind: 'fill_form', ok: false, speed: 2, note: `submit "${sAnchor.label}" failed: ${hint}`, elapsedMs: Date.now() - tStep });
              return result.fail('error', obs.world.url, { error: `Step "${step.id}" submit "${sAnchor.label}" failed: ${hint}` });
            }
          }
          checkMidChainOrigin(prevUrlBeforeForm, obs.world.url);
          const formExp = verifyStepExpectation(step.expect, obs.world);
          if (!formExp.ok) return result.fail(formExp.status ?? 'error', obs.world.url, { error: formExp.reason });
          prevStepMayMountOverlay = false;
          prevStepChangedView = Boolean(step.submit && step.submitAnchor);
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
          prevStepMayMountOverlay = false;
          prevStepChangedView = false;
          const extAntiBot = getWorldAntiBot(obs.world);
          if (extAntiBot) {
            return result.fail('error', obs.world.url, {
              antiBot: extAntiBot,
              error: `Access blocked by anti-bot/WAF challenge before extract (${extAntiBot.reason})`,
            });
          }
          const { outputs: extracted, emptyFields, extractWarnings, failedRequiredFields, incompleteFields } = runExtractStep(
            step,
            obs.world,
            page,
            args,
          );
          for (const [fk, fv] of Object.entries(extracted)) {
            if (FORBIDDEN_PROTO_KEYS.has(fk)) continue;
            if (step.fields[fk]?.merge === 'append') {
              const existingVal = Object.prototype.hasOwnProperty.call(outputs, fk) ? outputs[fk] : undefined;
              const prevArr = Array.isArray(existingVal)
                ? (existingVal as unknown[])
                : existingVal !== undefined && existingVal !== ''
                  ? [existingVal]
                  : [];
              const nextArr = Array.isArray(fv) ? fv : fv !== undefined && fv !== '' ? [fv] : [];
              outputs[fk] = [...prevArr, ...nextArr];
            } else {
              outputs[fk] = fv;
            }
          }
          if (emptyFields.length > 0) {
            warnings.push(`extract step "${step.id}" matched 0 values for field(s): ${emptyFields.join(', ')}`);
          }
          for (const w of extractWarnings) warnings.push(w);
          if (failedRequiredFields.length > 0) {
            steps.push({ stepId: step.id, kind: 'extract', ok: false, speed: 2, note: `required extract failed: ${failedRequiredFields.join(', ')}`, elapsedMs: Date.now() - tStep });
            return result.fail('error', obs.world.url, {
              warnings,
              error: `Required extract field(s) unsatisfied: ${failedRequiredFields.join(', ')}`,
            });
          }
          if (incompleteFields.length > 0) {
            steps.push({
              stepId: step.id,
              kind: 'extract',
              ok: false,
              speed: 2,
              note: `incomplete extract: ${incompleteFields.join(', ')}`,
              elapsedMs: Date.now() - tStep,
            });
            return result.fail('error', obs.world.url, {
              warnings,
              error: `Incomplete extract in step "${step.id}": ${incompleteFields.join(', ')} (set required: false on optional fields).`,
            });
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

      return result.ok(obs.world.url, { warnings });
    })();
    return finalizeResult(rawRes);
  } catch (err) {
    if (err instanceof CommitGateError) {
      return finalizeResult(
        result.fail('commit_gate_blocked', page.world?.url || '', {
          commitGate: {
            stepId: 'commit_gate',
            label: err.target,
            reason: err.verdict.reason,
            message: err.message,
          },
          error: err.message,
        }),
      );
    }
    return finalizeResult(
      result.fail('error', page.world?.url || '', { error: err instanceof Error ? err.message : String(err) }),
    );
  } finally {
    traceBuf?.resume?.();
  }
}
