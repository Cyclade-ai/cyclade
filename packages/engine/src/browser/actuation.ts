import * as fs from 'node:fs';
import * as path from 'node:path';
import { mkRef } from '@cyclade/cdp-core';
import type { CycladeNode } from '../brain/world';
import {
  canonicalizeKey,
  evaluateEffectiveCommitGuard,
  evaluateFormSubmitCommitGuard,
  performClick,
  performPress,
  performScroll,
  suggestedEnablers,
  type ScrollResult,
} from '../hands/hands';
import {
  documentReadiness,
  settleAfterAction,
  waitForDocumentReady,
  waitForSpaMainContentReady,
  waitWhileBusy,
} from '../hands/stabilizer';
import { projectWorldTo1D } from '../lens/project1d';
import { controlGroups, guardNameHints, labelTargetIds, sensitiveSubmissions } from '../retina/control-identity';
import { buildSemanticAnchorFromNode } from '../webmcp/anchor-resolver';
import { defaultSubmitter, resolveLabelActionTarget } from './action-reviews';
import { AbortError, CycladeError, NavigationError, TargetNotFoundError } from './errors';
import {
  parseCellTarget,
  resolveCellControl,
  type CellExpectation,
  type RowChange,
  type RowChangeTarget,
} from './evidence';
import { verifyNativeSubmission } from './native-submission';
import {
  assertHandleEpochFresh,
  resolveFocusedTargetLive,
  revealClippedControlInInnerPane,
  assertSameRowLive,
  verifyHandleIdentityLive,
} from './node-resolver';
import { finishWithCondition, observeAfterSubmit, settleMountedOverlay } from './observe';
import { lookBeforeActing } from './optical-look';
import type { PageRuntimeHost } from './page-host';
import { assertSafeNavigationUrlWithDns } from './security';
import { validateUntil } from './text-wait';
import { computeTraceTransition } from './trace-hooks';
import {
  actionView,
  parseHandle,
  safeUrlPathname,
  type ActionOptions,
  type ClickOptions,
  type ClickResult,
  type PageActionMemory,
  type PageActionOutcome,
  type ResolveNodeOptions,
  type ScrollPageOptions,
} from './types';

export async function dispatchClick(
  host: PageRuntimeHost,
  target: string | number | CellExpectation,
  clickOpts?: ClickOptions,
  change?: RowChange,
): Promise<ClickResult> {
  const projection = actionView(clickOpts);
  const cell = typeof target === 'object' ? target : undefined;
  const query = typeof target === 'object' ? target.value : target;
  const t0 = Date.now();
  await host.guardPolicy('click', String(query));
  await host.ensureNavigationGuardReady();
  if (clickOpts?.signal?.aborted) throw new AbortError();
  let world = await host.ensureWorld();
  if (cell && (Date.now() - world.timestampMs > 350 || world.retina.navigationEpoch !== host.cdp.navEpoch)) {
    world = (await host.observe()).world;
  }
  if (
    change &&
    (!world.retina.documentKey ||
      world.retina.navigationEpoch !== host.cdp.navEpoch ||
      host.cdp.transport.isLoadingMainFrame() ||
      (change.open && change.open !== world.url))
  ) {
    throw new CycladeError('ROW_PRECONDITION', 'Unstable or unexpected document. No click sent.');
  }
  const resolved = cell && resolveCellControl(cell, world, host.taintedBackendIds, host.taintedSecrets, change?.before);
  if (resolved === 'precondition') {
    throw new CycladeError('ROW_PRECONDITION', 'The required starting value is not visible. No click sent.');
  }
  if (typeof resolved === 'string') {
    throw new CycladeError(
      resolved === 'missing' ? 'ROW_MISSING' : 'ROW_AMBIGUOUS',
      'Expected one visible row and one matching control in its named column.',
    );
  }
  let node = resolved ? resolved.node : (assertHandleEpochFresh(host.cdp, query, world), host.resolveNode(query, world, clickOpts));
  if (!node) {
    const revealed = await revealClippedControlInInnerPane(
      host.cdp,
      host.engine,
      query,
      world,
      (ms) => host.sleepAbortable(ms),
      () => host.observe(),
      clickOpts,
    );
    if (revealed) {
      world = revealed.world;
      node = revealed.node;
    }
  }
  if (!node) {
    host.notifyDone('click', t0, false, String(query));
    throw new TargetNotFoundError(query, 'click target not found');
  }
  if (!resolved) {
    await verifyHandleIdentityLive(host.cdp, query, world, node);
  }
  if (!resolved) ({ world, node } = await lookBeforeActing(host, world, node, resolveLabelActionTarget(world, node) ?? node));
  const label = world.labelOf(node.idx) || `@${node.idx}`;
  const verdict = evaluateEffectiveCommitGuard(world, node);

  if (node.atom.disabled || verdict.isDisabled) {
    const unlockers = suggestedEnablers(world, node.idx).map((u) => `@${u}`);
    host.notifyDone('click', t0, false, label);
    return {
      ok: false,
      clicked: `@${node.idx}`,
      label,
      method: 'blocked-disabled',
      blocked: 'disabled',
      unlockedBy: unlockers,
      world,
      view1d: host.lastView ?? projectWorldTo1D(world),
    };
  }

  await host.enforceCommitGate('click', label, node.idx, world, verdict, clickOpts?.confirmCommit, t0, clickOpts?.forbidCommit);

  const rawHref = (node.atom.href || '').trim();
  if (rawHref && !rawHref.startsWith('#') && !/^(?:mailto|tel):/i.test(rawHref)) {
    let resolvedHref = rawHref;
    try {
      resolvedHref = world.url ? new URL(rawHref, world.url).href : rawHref;
    } catch {}
    try {
      await assertSafeNavigationUrlWithDns(resolvedHref, world.url || '', Boolean(host.opts.allowLocalhost), host.navGuardOpts);
    } catch (err) {
      host.notifyDone('click', t0, false, resolvedHref);
      throw err;
    }
  }

  const urlBefore = world.url;
  const titleBefore = world.title || '';
  const pathBefore = safeUrlPathname(urlBefore);
  const appSeqBefore = host.network.appRequestSeq;
  const failuresBefore = host.network.appFailureSeq;
  const errSeqBefore = host.network.clientErrorSeq;
  const isDismissClick =
    node.causal8 === 'DISMISS_OVERLAY' ||
    node.role40 === 'OBSTACLE_EXIT' ||
    (node.atom.zPlane >= 1 && world.blockingOverlay);
  const isOverlayOpenClick =
    !isDismissClick &&
    !node.atom.isNativeInput &&
    !node.atom.isEditable &&
    (node.causal8 === 'OPEN_OVERLAY' ||
      node.role40 === 'DISCLOSURE_TOGGLE' ||
      node.role40 === 'SEARCH_INPUT' ||
      node.atom.expanded === false);
  const isNavOrAsyncViewClick =
    !isDismissClick &&
    (node.atom.isNativeLink ||
      node.causal8 === 'NAVIGATE' ||
      node.role40 === 'PAGINATION' ||
      node.role40 === 'TAB' ||
      node.role40 === 'NAV_LINK' ||
      node.role40 === 'FILTER_OPTION');
  host.lastBlockedSsrf = null;
  host.guardOriginUrl = urlBefore || '';
  const mutHttpBefore = host.network.mutatingHttpSeq ?? 0;
  host.checkAborted();
  const documentBefore = host.cdp.hardNavEpoch;
  const loadingBefore = host.cdp.transport.isLoadingMainFrame();
  const original = node;
  const verifyRow = cell
    ? async () => {
        const fresh = (await host.observe()).world;
        const current = resolveCellControl(cell, fresh, host.taintedBackendIds, host.taintedSecrets, change?.before);
        const changed = () => new CycladeError('ROW_CHANGED', 'The visible row or control changed before dispatch.');
        if (typeof current === 'string' || current.rowText !== resolved?.rowText) throw changed();
        const match = current.node;
        if (
          fresh.url !== world.url ||
          (change && (host.cdp.transport.isLoadingMainFrame() || fresh.retina.documentKey !== world.retina.documentKey)) ||
          fresh.retina.navigationEpoch !== host.cdp.navEpoch ||
          fresh.retina.navigationEpoch !== world.retina.navigationEpoch ||
          match.atom.backendId !== original.atom.backendId ||
          match.atom.href !== original.atom.href ||
          match.atom.disabled ||
          fresh.labelOf(match.idx) !== label
        ) {
          throw changed();
        }
        const guard = evaluateEffectiveCommitGuard(fresh, match);
        if (
          guard.isDisabled ||
          guard.requiresConfirmation !== verdict.requiresConfirmation ||
          guard.reason !== verdict.reason
        ) {
          throw changed();
        }
        host.checkAborted();
        if (clickOpts?.signal?.aborted) throw new AbortError();
        world = fresh;
        node = match;
      }
    : undefined;
  const verifyPress =
    clickOpts?.forbidCommit === true ||
    original.atom.tag === 'BUTTON' ||
    original.atom.tag === 'LABEL' ||
    original.atom.isSubmitButton ||
    (host.applyReviews && original.atom.isNativeButton) ||
    original.atom.isNativeLink ||
    original.atom.roleAttr === 'button' ||
    original.atom.roleAttr === 'link' ||
    sensitiveSubmissions.has(original.atom) ||
    guardNameHints.has(original.atom) ||
    labelTargetIds.has(original.atom) ||
    ((original.atom.hasListener || original.atom.cursorPointer || original.atom.isClickable) &&
      !original.atom.isNativeInput &&
      !original.atom.isNativeSelect &&
      !original.atom.isNativeCheckRadio &&
      !original.atom.isEditable) ||
    (original.atom.tag === 'INPUT' && original.atom.inputType === 'button')
      ? async () => {
          if (verifyRow) await verifyRow();
          await verifyNativeSubmission(host.cdp, original, 'click', world, clickOpts?.forbidCommit);
          // After the scroll and the hover: a long list may have recycled the row.
          if (!verifyRow) await assertSameRowLive(host.cdp, original);
          host.checkAborted();
          if (clickOpts?.signal?.aborted) throw new AbortError();
        }
      : verifyRow;
  const res = await performClick(host.cdp, world, node, verifyPress).catch((err) => {
    host.notifyDone('click', t0, false, label);
    throw err;
  });
  if (res.ok) host.lastClick = { at: performance.now(), epoch: documentBefore, backendId: node.atom.backendId };
  const openingAction: PageActionMemory = {
    kind: 'click',
    targetIdx: node.idx,
    url: urlBefore,
    activationIdx: res.ok ? node.idx : undefined,
  };
  host.pendingAction = openingAction;
  host.recordInteractedNode(node);
  await settleAfterAction(host.cdp, {
    mode: 'action',
    untilDocumentChange: documentBefore,
    predictedCausal: isNavOrAsyncViewClick && node.causal8 === 'NO_EFFECT' ? 'NAVIGATE' : node.causal8,
    watchExitAnimations: isDismissClick,
    watchOverlayMount: isOverlayOpenClick,
    getInflightRequests: () => host.network.inflightAppCount,
    getAppRequestSeq: () => host.network.appRequestSeq,
    appRequestSeqBefore: appSeqBefore,
    maxMs: clickOpts?.timeoutMs ?? (isNavOrAsyncViewClick ? 2_600 : 1_800),
  }).catch(() => {});
  if (!loadingBefore && host.cdp.hardNavEpoch === documentBefore && host.cdp.transport.isLoadingMainFrame()) {
    const deadline = t0 + (clickOpts?.timeoutMs ?? 12_000);
    while (host.cdp.hardNavEpoch === documentBefore && host.cdp.transport.isLoadingMainFrame()) {
      await host.consumeBlockedSsrf('click', t0);
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        host.notifyDone('click', t0, false, label);
        throw new NavigationError(urlBefore, 'Navigation is still pending after the click. Observe before retrying.');
      }
      await host.sleepAbortable(Math.min(remaining, 120), { epoch: documentBefore, hardOnly: true });
    }
  }
  const landedAfterClick = await host.enforceLandedUrlSafe('click', urlBefore, t0);
  const replaced = host.cdp.hardNavEpoch !== documentBefore;
  const navigated = replaced || Boolean(landedAfterClick && landedAfterClick !== urlBefore);
  if (navigated) {
    const listen = await documentReadiness(host.cdp, Math.min(3500, clickOpts?.timeoutMs ?? 3500));
    if (replaced) {
      await settleAfterAction(host.cdp, {
        mode: 'navigation',
        documentListenMs: listen,
        getInflightRequests: () => host.network.inflightAppCount,
        maxMs: clickOpts?.timeoutMs ?? 1600,
      }).catch(() => {});
    }
    await waitWhileBusy(host.cdp, clickOpts?.timeoutMs ?? 2800);
    await host.enforceLandedUrlSafe('click', urlBefore, t0);
  }
  if ((!replaced && (navigated || isNavOrAsyncViewClick)) || host.network.inflightAppCount > 0) {
    const spaWaited = await waitForSpaMainContentReady(host.cdp, {
      getInflightRequests: () => host.network.inflightAppCount,
      previousTitle: titleBefore,
      urlPathChanged: navigated && safeUrlPathname(landedAfterClick) !== pathBefore,
      shadowOpener:
        !navigated &&
        !world.blockingOverlay &&
        !node.atom.frameDepth &&
        node.atom.inShadowDom === 'open' &&
        node.atom.tag === 'BUTTON' &&
        !node.atom.href &&
        !controlGroups.get(node.atom)?.dialog &&
        host.network.appFailureSeq === failuresBefore &&
        host.network.inflightAppCount === 0,
      shadowDialog:
        !navigated &&
        !node.atom.frameDepth &&
        node.atom.inShadowDom === 'open' &&
        !!controlGroups.get(node.atom)?.dialog &&
        !world.nodes.some(
          ({ atom }) =>
            (atom.tag === 'OUTPUT' || atom.roleAttr === 'status') &&
            atom.texte &&
            atom.inViewport &&
            !atom.occluded &&
            !atom.opticallyInvisible,
        ),
      optionSelected:
        !navigated &&
        node.atom.roleAttr === 'option' &&
        !node.atom.href &&
        !node.atom.frameDepth &&
        world.nodes.some(
          ({ atom }) =>
            atom.expanded &&
            !atom.frameDepth &&
            atom.inViewport &&
            !atom.occluded &&
            !atom.opticallyInvisible &&
            (atom.tag === 'BUTTON' || atom.roleAttr === 'combobox'),
        ),
      maxMs: Math.min(2_400, clickOpts?.timeoutMs ?? 2_400),
    }).catch(() => false);
    if (spaWaited) {
      await host.enforceLandedUrlSafe('click', urlBefore, t0);
    }
  }
  let obs = navigated
    ? await observeAfterSubmit(host, 'click', urlBefore, t0, clickOpts?.timeoutMs)
    : await host.observe();
  if (!navigated && !isDismissClick) {
    obs = await settleMountedOverlay(host, world, obs, isOverlayOpenClick, openingAction);
  }
  if (host.opts.trace && !host.opts.trace.isPaused) {
    const anchor = buildSemanticAnchorFromNode(world, node.idx, { taintedValues: host.taintedSecrets });
    host.opts.trace.record({
      kind: 'click',
      url: urlBefore,
      afterUrl: obs.world.url,
      succeeded: res.ok,
      ...(change && { requiresRowCheck: true }),
      anchor,
      commit: verdict.requiresConfirmation,
      ...((host.network.mutatingHttpSeq ?? 0) > mutHttpBefore ? { mutatedHttp: true } : {}),
      ...computeTraceTransition(world, obs.world, node, host.network.clientErrorSeq > errSeqBefore),
    });
  }
  host.notifyDone('click', t0, res.ok, label);
  const result = await finishWithCondition(
    host,
    { ok: res.ok, clicked: `@${node.idx}`, label, method: res.method, ...obs },
    clickOpts,
    world,
    projection,
  );
  if (
    change &&
    (result.world.url !== world.url ||
      result.world.retina.documentKey !== world.retina.documentKey ||
      result.world.retina.navigationEpoch !== host.cdp.navEpoch ||
      host.cdp.hardNavEpoch !== documentBefore ||
      host.cdp.transport.isLoadingMainFrame())
  ) {
    throw new CycladeError('ROW_UNVERIFIED', 'The document changed after dispatch. Check without repeating the click.');
  }
  return result;
}

export async function executeRowChangeClick(
  host: PageRuntimeHost,
  cell: CellExpectation,
  change: RowChange,
  opts: ClickOptions,
): Promise<ClickResult> {
  if (change.open) {
    const previous = host.cdp.hardNavEpoch;
    const { result: opened } = await host.navigateToInternal(change.open, { timeoutMs: opts.timeoutMs });
    if (opts.signal?.aborted) throw new AbortError();
    if (
      !opened.ok ||
      opened.url !== change.open ||
      opened.httpStatus === undefined ||
      opened.httpStatus < 200 ||
      opened.httpStatus >= 300 ||
      host.cdp.hardNavEpoch === previous
    ) {
      throw new CycladeError('ROW_PRECONDITION', 'The requested page was not loaded. No click sent.');
    }
  }
  return dispatchClick(host, cell, opts, change);
}

export function validateClickArgs(
  target: string | number | CellExpectation | RowChangeTarget,
  clickOpts?: ClickOptions,
): { cell?: CellExpectation; change?: RowChange; opts?: ClickOptions } {
  if (clickOpts?.until !== undefined) validateUntil(clickOpts.until, clickOpts.untilTimeoutMs);
  if (clickOpts?.signal?.aborted) throw new AbortError();
  if (typeof target !== 'object') return {};
  const { cell, change } = parseCellTarget(target);
  if (clickOpts?.nth !== undefined || clickOpts?.role || clickOpts?.region) {
    throw new TypeError('A cell target cannot be combined with nth, role or region.');
  }
  if (!change) return { cell };
  if (actionView(clickOpts)) throw new TypeError('A row change cannot request an action view.');
  if (clickOpts?.until !== undefined) throw new TypeError('A row change already defines its result.');
  validateUntil(change.after, clickOpts?.untilTimeoutMs);
  return { cell, change, opts: { ...clickOpts, forbidCommit: true, until: change.after } };
}

export async function executePress(
  host: PageRuntimeHost,
  key: string,
  pressOpts?: { confirmCommit?: boolean; forbidCommit?: boolean } & ActionOptions,
): Promise<PageActionOutcome & { key: string }> {
  if (pressOpts?.until !== undefined) validateUntil(pressOpts.until, pressOpts.untilTimeoutMs);
  const projection = actionView(pressOpts);
  const t0 = Date.now();
  await host.guardPolicy('press', key);
  const trimmedKey = String(key ?? '').trim();
  const { isEnter, isSpace, isEscape } = canonicalizeKey(key);
  let activeNode: CycladeNode | null = null;
  let focusedFrame: { frameId?: string; frameSessionId?: string } | undefined;
  let activationIdx: number | undefined;
  let pressCommitTriggered = false;
  if (isEnter) {
    let world = await host.ensureWorld();
    const resolvedFocus = await resolveFocusedTargetLive(host.cdp, world, host.lastFocusedBackendId);
    activeNode = resolvedFocus.node;
    focusedFrame = resolvedFocus.focusedFrame;
    if (activeNode) {
      const activated = defaultSubmitter(world, activeNode) ?? activeNode;
      ({ world, node: activeNode } = await lookBeforeActing(host, world, activeNode, activated));
      activationIdx = (defaultSubmitter(world, activeNode) ?? activeNode).idx;
    }
    if (activeNode) await assertSameRowLive(host.cdp, activeNode);
    const hit = evaluateFormSubmitCommitGuard(world, activeNode);
    if (hit) {
      pressCommitTriggered = true;
      await host.enforceCommitGate(
        'press_enter',
        hit.label,
        hit.targetNode.idx,
        world,
        hit.verdict,
        pressOpts?.confirmCommit,
        t0,
        pressOpts?.forbidCommit,
      );
    }
    await verifyNativeSubmission(host.cdp, activeNode, 'enter', world, pressOpts?.forbidCommit, focusedFrame);
  } else if (isSpace) {
    let world = await host.ensureWorld();
    const resolvedFocus = await resolveFocusedTargetLive(host.cdp, world, host.lastFocusedBackendId);
    activeNode = resolvedFocus.node;
    focusedFrame = resolvedFocus.focusedFrame;
    if (activeNode) {
      ({ world, node: activeNode } = await lookBeforeActing(host, world, activeNode));
      await assertSameRowLive(host.cdp, activeNode);
      activationIdx = activeNode.idx;
      const fa = activeNode.atom;
      const isTextCtrl =
        (fa.isNativeInput && !/^(?:submit|button|reset|image)$/i.test(fa.inputType)) ||
        fa.tag === 'TEXTAREA' ||
        fa.isEditable ||
        /^(?:textbox|searchbox|combobox)$/i.test(fa.roleAttr || '');
      if (!isTextCtrl || sensitiveSubmissions.has(fa)) {
        const verdict = evaluateEffectiveCommitGuard(world, activeNode);
        if (verdict.requiresConfirmation) {
          pressCommitTriggered = true;
          const lbl = world.labelOf(activeNode.idx) || `@${activeNode.idx}`;
          await host.enforceCommitGate(
            'press_enter',
            lbl,
            activeNode.idx,
            world,
            verdict,
            pressOpts?.confirmCommit,
            t0,
            pressOpts?.forbidCommit,
          );
        }
      }
    }
    await verifyNativeSubmission(host.cdp, activeNode, 'space', world, pressOpts?.forbidCommit, focusedFrame);
  } else if (typeof host.cdp.oopifSessions === 'function' && host.cdp.oopifSessions().length > 0 && host.lastWorld) {
    const resolvedFocus = await resolveFocusedTargetLive(host.cdp, host.lastWorld, host.lastFocusedBackendId);
    activeNode = resolvedFocus.node;
    focusedFrame = resolvedFocus.focusedFrame;
  }
  const worldBefore = host.lastWorld;
  const urlBefore = worldBefore?.url || '';
  const wasBlockingOverlay = Boolean(worldBefore?.blockingOverlay);
  const isOverlayShortcut =
    !isEscape &&
    !isEnter &&
    !isSpace &&
    !wasBlockingOverlay &&
    (trimmedKey === '/' || trimmedKey === '?' || /^(?:control|ctrl|meta|cmd)\+k$/i.test(trimmedKey));
  const appSeqBefore = host.network.appRequestSeq;
  const mutHttpBefore = host.network.mutatingHttpSeq ?? 0;
  host.lastBlockedSsrf = null;
  host.guardOriginUrl = urlBefore;
  const openingAction: PageActionMemory = { kind: 'click', targetIdx: -1, url: urlBefore, activationIdx };
  host.pendingAction = openingAction;
  await performPress(host.cdp, key, activeNode?.atom.frameSessionId ?? focusedFrame?.frameSessionId ?? null);
  await settleAfterAction(host.cdp, {
    mode: 'action',
    watchExitAnimations: isEscape && wasBlockingOverlay,
    watchOverlayMount: isOverlayShortcut,
    getInflightRequests: () => host.network.inflightAppCount,
    getAppRequestSeq: () => host.network.appRequestSeq,
    appRequestSeqBefore: appSeqBefore,
  }).catch(() => {});
  const landedAfterPress = await host.enforceLandedUrlSafe('press', urlBefore, t0);
  const navigatedAfterPress = Boolean(landedAfterPress && landedAfterPress !== urlBefore);
  if (navigatedAfterPress) {
    await waitForDocumentReady(host.cdp, 2_500);
    await waitWhileBusy(host.cdp, 2_500);
    await host.enforceLandedUrlSafe('press', urlBefore, t0);
  }
  let obs = await host.observe();
  if (!navigatedAfterPress && !isEscape) {
    obs = await settleMountedOverlay(host, worldBefore, obs, isOverlayShortcut, openingAction);
  }
  host.opts.trace?.record({
    kind: 'press',
    url: urlBefore,
    afterUrl: obs.world.url,
    key: trimmedKey || key,
    succeeded: true,
    ...(pressCommitTriggered ? { commit: true } : {}),
    ...((host.network.mutatingHttpSeq ?? 0) > mutHttpBefore ? { mutatedHttp: true } : {}),
    ...(worldBefore ? computeTraceTransition(worldBefore, obs.world) : {}),
  });
  host.notifyDone('press', t0, true, key);
  return finishWithCondition(host, { ok: true, key, ...obs }, pressOpts, worldBefore, projection);
}

export async function executeSetViewport(
  host: PageRuntimeHost,
  width: number,
  height: number,
  mobileOrOpts?: boolean | { mobile?: boolean; deviceScaleFactor?: number },
): Promise<
  PageActionOutcome & {
    viewport: { width: number; height: number; mobile: boolean; deviceScaleFactor: number };
  }
> {
  const t0 = Date.now();
  const w = Math.max(320, Math.min(3840, Math.round(Number(width) || 1280)));
  const h = Math.max(240, Math.min(2160, Math.round(Number(height) || 800)));
  const mobile =
    typeof mobileOrOpts === 'boolean'
      ? mobileOrOpts
      : mobileOrOpts?.mobile !== undefined
        ? Boolean(mobileOrOpts.mobile)
        : w < 600;
  const dpr =
    typeof mobileOrOpts === 'object' && mobileOrOpts?.deviceScaleFactor
      ? Math.max(1, Math.min(3, Number(mobileOrOpts.deviceScaleFactor)))
      : mobile
        ? 2
        : 1;
  await host.guardPolicy('set_viewport', `${w}x${h}${mobile ? ':mobile' : ''}`);
  await host.cdp.send('Emulation.setDeviceMetricsOverride', {
    width: w,
    height: h,
    deviceScaleFactor: dpr,
    // Keep `mobile: false` here so Chromium always honors the exact CSS layout width `w`
    // even on pages lacking `<meta name="viewport">`, while touch + media features emulate mobile.
    mobile: false,
    screenWidth: w,
    screenHeight: h,
  });
  await Promise.all([
    host.cdp
      .send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 0 })
      .catch(() => null),
    host.cdp
      .send('Emulation.setEmulatedMedia', {
        features: mobile
          ? [
              { name: 'pointer', value: 'coarse' },
              { name: 'hover', value: 'none' },
            ]
          : [],
      })
      .catch(() => null),
  ]);
  await host.sleepAbortable(30);
  const obs = await host.observe();
  host.notifyDone('set_viewport', t0, true, `${w}x${h}${mobile ? ':mobile' : ''}`);
  return {
    ok: true,
    viewport: { width: w, height: h, mobile, deviceScaleFactor: dpr },
    ...obs,
  };
}

export async function executeScroll(
  host: PageRuntimeHost,
  direction: 'down' | 'up' | 'top' | 'bottom' = 'down',
  amountPxOrOpts?: number | ScrollPageOptions,
  toY?: number,
  scrollOpts?: ScrollPageOptions,
): Promise<PageActionOutcome & ScrollResult> {
  const t0 = Date.now();
  const mergedOpts: ScrollPageOptions =
    typeof amountPxOrOpts === 'object' && amountPxOrOpts !== null
      ? { ...amountPxOrOpts, ...scrollOpts }
      : {
          ...(typeof amountPxOrOpts === 'number' ? { amountPx: amountPxOrOpts } : {}),
          ...(toY !== undefined ? { toY } : {}),
          ...scrollOpts,
        };
  const effAmount = mergedOpts.amountPx;
  const effToY = mergedOpts.toY;
  const targetDesc =
    effToY !== undefined
      ? `y=${effToY}`
      : mergedOpts.target !== undefined
        ? `${direction}@${String(mergedOpts.target)}`
        : mergedOpts.region
          ? `${direction}@${mergedOpts.region}`
          : direction;
  await host.guardPolicy('scroll', targetDesc, effAmount);
  host.pendingAction = null;
  const world = mergedOpts.target !== undefined ? await host.ensureWorld() : host.lastWorld;
  const urlBefore = world?.url || '';
  const vh = world?.viewport.height ?? 800;
  const vw = world?.viewport.width ?? 1280;

  // Main-frame PDF pagination: scroll(down/up/top/bottom) and `toY` flip pages cleanly from the cached OpenPdfDocument
  if (world?.pdf && !world.pdf.embedded && mergedOpts.target === undefined && mergedOpts.region === undefined) {
    const turned =
      effToY !== undefined
        ? host.pdfManager.jumpToPage(Math.floor(Math.max(0, effToY) / Math.max(1, vh)) + 1)
        : host.pdfManager.turnPage(
            direction,
            effAmount !== undefined && effAmount > 0
              ? Math.max(1, Math.min(20, Math.round(effAmount / Math.max(1, vh * 0.85))))
              : 1,
          );
    if (turned) {
      const obs = await host.observe({ pdfPage: turned.page });
      const pdfScroll: ScrollResult = {
        scrollY: (turned.page - 1) * vh,
        docHeight: turned.numPages * vh,
        moved: turned.moved,
        scrollScope: 'document',
      };
      host.opts.trace?.record({
        kind: 'scroll',
        url: urlBefore || obs.world.url,
        afterUrl: obs.world.url,
        scrollDirection: direction,
        scrollY: pdfScroll.scrollY,
        succeeded: true,
      });
      host.notifyDone('scroll', t0, true, `${direction} (pdf p.${turned.page}/${turned.numPages})`);
      return { ok: true, ...pdfScroll, ...obs };
    }
  }

  let anchorPoint: [number, number] | null = host.lastInteractedPoint;
  let explicitTarget = false;
  if (world && mergedOpts.target !== undefined) {
    assertHandleEpochFresh(host.cdp, mergedOpts.target, world);
    const matchedNode = host.resolveNode(mergedOpts.target, world, {
      strict: true,
      ...(mergedOpts.region ? { region: mergedOpts.region } : {}),
    });
    if (matchedNode) {
      await verifyHandleIdentityLive(host.cdp, mergedOpts.target, world, matchedNode);
      const [vx, vy, vww, vhh] = matchedNode.atom.vpRect;
      if (vww > 0 && vhh > 0) {
        anchorPoint = [Math.round(vx + vww * 0.5), Math.round(vy + vhh * 0.5)];
        explicitTarget = true;
      }
    } else {
      // Allow an explicit `@id` handle whose element scrolled out of its own inner scrollable pane
      // (`scrollClippedOut`) to still target that visible scrollable pane (e.g. `scroll('top', { target: '@5' })`).
      const hIdx = parseHandle(mergedOpts.target);
      const clipped = hIdx >= 0 ? world.nodes[hIdx] : undefined;
      if (
        clipped &&
        clipped.atom.scrollClippedOut &&
        !clipped.atom.occluded &&
        !clipped.atom.opticallyInvisible &&
        !clipped.atom.tag.startsWith('::')
      ) {
        const cx = clipped.atom.vpRect[0] + clipped.atom.vpRect[2] * 0.5;
        const paneBoxes = world.retina.champ.boites
          .filter(
            (b) =>
              b.scrollable &&
              b.vpRect[2] >= 40 &&
              b.vpRect[3] >= 40 &&
              b.vpRect[1] + b.vpRect[3] > 0 &&
              b.vpRect[1] < vh &&
              cx >= b.vpRect[0] - 4 &&
              cx <= b.vpRect[0] + b.vpRect[2] + 4,
          )
          .sort((a, b) => a.vpRect[2] * a.vpRect[3] - b.vpRect[2] * b.vpRect[3]);
        const box = paneBoxes[0];
        if (box) {
          anchorPoint = [
            Math.round(box.vpRect[0] + box.vpRect[2] * 0.5),
            Math.round(Math.max(4, Math.min(vh - 4, box.vpRect[1] + box.vpRect[3] * 0.5))),
          ];
          explicitTarget = true;
        }
      }
      if (!explicitTarget) throw new TargetNotFoundError(mergedOpts.target, 'scroll target not found');
    }
  } else if (world && mergedOpts.region) {
    const wantedReg = mergedOpts.region === 'MAIN' ? 'MAIN_STAGE' : mergedOpts.region;
    const regNodes = world.nodes.filter(
      (nd) =>
        !nd.atom.occluded &&
        !nd.atom.opticallyInvisible &&
        nd.atom.inViewport &&
        (nd.region8 === wantedReg || (wantedReg === 'OVERLAY' && nd.atom.zPlane >= 1)),
    );
    if (regNodes.length > 0) {
      let sx = 0;
      let sy = 0;
      for (const nd of regNodes) {
        sx += nd.atom.vpRect[0] + nd.atom.vpRect[2] * 0.5;
        sy += nd.atom.vpRect[1] + nd.atom.vpRect[3] * 0.5;
      }
      anchorPoint = [Math.round(sx / regNodes.length), Math.round(sy / regNodes.length)];
      explicitTarget = true;
    } else {
      const fx =
        wantedReg === 'LEFT_RAIL'
          ? Math.round(vw * 0.12)
          : wantedReg === 'RIGHT_RAIL'
            ? Math.round(vw * 0.88)
            : Math.round(vw * 0.55);
      anchorPoint = [fx, Math.round(vh * 0.5)];
      explicitTarget = true;
    }
  }

  const closedScrollHints = (world?.retina.champ.boites ?? [])
    .filter((b) => b.scrollable && b.backendId > 0)
    .map((b) => ({
      backendId: b.backendId,
      ...(b.frameSessionId ? { frameSessionId: b.frameSessionId } : {}),
      vpRect: b.vpRect,
    }));
  const sc = await performScroll(host.cdp, direction, vh, effAmount, effToY, anchorPoint, closedScrollHints, {
    explicitTarget,
    preferOverlay: !explicitTarget && Boolean(world?.blockingOverlay),
  });
  const obs = await host.observe();
  host.opts.trace?.record({
    kind: 'scroll',
    url: urlBefore || obs.world.url,
    afterUrl: obs.world.url,
    scrollDirection: direction,
    scrollY: sc.scrollY,
    succeeded: true,
  });
  host.notifyDone('scroll', t0, true, targetDesc);
  return { ok: true, ...sc, ...obs };
}

export async function executeUpload(
  host: PageRuntimeHost,
  target: string | number,
  filePath: string | string[],
): Promise<PageActionOutcome & { target: string; file: string; files?: string[] }> {
  const t0 = Date.now();
  const rawList = Array.isArray(filePath) ? filePath : [filePath];
  if (rawList.length === 0) {
    throw new CycladeError('INTERNAL_ERROR', 'Upload requires at least one file path');
  }
  await host.guardPolicy('upload', String(target), rawList.length === 1 ? rawList[0] : rawList);
  const resolvedPaths: string[] = [];
  for (const fp of rawList) {
    const resolved = path.resolve(fp);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new CycladeError('INTERNAL_ERROR', `Upload file not found: "${fp}"`, { filePath: fp });
    }
    resolvedPaths.push(resolved);
  }
  const world = await host.ensureWorld();
  assertHandleEpochFresh(host.cdp, target, world);
  const node =
    host.resolveNode(target, world, { fieldsOnly: true, strict: true }) ??
    host.resolveNode(target, world, { strict: true });
  if (!node || node.atom.disabled) throw new TargetNotFoundError(target, 'upload target not available');
  await verifyHandleIdentityLive(host.cdp, target, world, node);

  const fileSessionId = node.atom.frameSessionId ?? null;
  const targetHandle = `@${node.idx}`;
  let fileBackendId = 0;
  if (node.atom.tag === 'INPUT' && node.atom.inputType === 'file') {
    fileBackendId = node.atom.backendId;
  } else {
    const send = (method: string, params: Record<string, unknown>) =>
      fileSessionId ? host.cdp.sendTo(fileSessionId, method, params, 2_000) : host.cdp.send(method, params, 2_000);
    const resolved = (await send('DOM.resolveNode', { backendNodeId: node.atom.backendId }).catch(() => null)) as {
      object?: { objectId?: string };
    } | null;
    const trigger = resolved?.object?.objectId;
    if (trigger) {
      let input: string | undefined;
      try {
        const found = (await send('Runtime.callFunctionOn', {
          objectId: trigger,
          functionDeclaration: `function() {
            const isFile = el => el && el.matches('input[type="file"]:enabled');
            const label = this.closest('label');
            if (label && label.control) return isFile(label.control) ? label.control : null;
            const ref = this.getAttribute('aria-controls');
            const root = ref ? this.getRootNode().getElementById(ref) : this;
            if (!root || isFile(root)) return root;
            const files = [];
            const visit = scope => {
              files.push(...scope.querySelectorAll('input[type="file"]'));
              if (scope.shadowRoot) visit(scope.shadowRoot);
              for (const el of scope.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
            };
            visit(root);
            return files.length === 1 && isFile(files[0]) ? files[0] : null;
          }`,
          returnByValue: false,
        }).catch(() => null)) as { result?: { objectId?: string } } | null;
        input = found?.result?.objectId;
        if (input) {
          const desc = (await send('DOM.describeNode', { objectId: input }).catch(() => null)) as {
            node?: { backendNodeId?: number };
          } | null;
          fileBackendId = desc?.node?.backendNodeId ?? 0;
        }
      } finally {
        for (const objectId of [trigger, input]) {
          if (objectId) void send('Runtime.releaseObject', { objectId }).catch(() => {});
        }
      }
    }
  }
  if (fileBackendId <= 0) throw new TargetNotFoundError(target, 'no associated file input');
  host.pendingAction = { kind: 'fill', targetIdx: node.idx, url: world.url };
  await host.cdp.setFileInput(mkRef(fileBackendId, fileSessionId), resolvedPaths);
  await settleAfterAction(host.cdp, {
    mode: 'action',
    getInflightRequests: () => host.network.inflightAppCount,
  }).catch(() => {});
  const obs = await host.observe();
  const basenames = resolvedPaths.map((p) => path.basename(p));
  host.opts.trace?.record({
    kind: 'upload',
    url: world.url,
    afterUrl: obs.world.url,
    uploadFiles: basenames,
    succeeded: true,
  });
  host.notifyDone('upload', t0, true, basenames.join(', '));
  return {
    ok: true,
    target: targetHandle,
    file: basenames[0],
    ...(basenames.length > 1 ? { files: basenames } : {}),
    ...obs,
  };
}

export async function executeHover(
  host: PageRuntimeHost,
  target: string | number,
  hoverOpts?: Omit<ResolveNodeOptions, 'fieldsOnly'>,
): Promise<PageActionOutcome & { target: string; label: string }> {
  const t0 = Date.now();
  await host.guardPolicy('hover', String(target));
  const world = await host.ensureWorld();
  assertHandleEpochFresh(host.cdp, target, world);
  const node = host.resolveNode(target, world, hoverOpts);
  if (!node) {
    host.notifyDone('hover', t0, false, String(target));
    throw new TargetNotFoundError(target, 'hover target not found');
  }
  await verifyHandleIdentityLive(host.cdp, target, world, node);
  const label = world.labelOf(node.idx) || `@${node.idx}`;
  const [vx, vy, vw, vh] = node.atom.vpRect;
  const vv = world.visualViewport;
  const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  const vvW = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : world.viewport.width;
  const vvH = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : world.viewport.height;
  const ix0 = Math.max(vx, vvOx);
  const iy0 = Math.max(vy, vvOy);
  const ix1 = Math.min(vx + vw, vvOx + vvW);
  const iy1 = Math.min(vy + vh, vvOy + vvH);
  const rawX = ix1 > ix0 ? (ix0 + ix1) * 0.5 : vx + vw * 0.5;
  const rawY = iy1 > iy0 ? (iy0 + iy1) * 0.5 : vy + vh * 0.5;
  const x = Math.max(1, Math.min(vvW - 1, Math.round(rawX - vvOx)));
  const y = Math.max(1, Math.min(vvH - 1, Math.round(rawY - vvOy)));
  await host.cdp.dispatchMouse('mouseMoved', x, y, { button: 'none', clickCount: 0 });
  await host.sleepAbortable(60);
  const obs = await host.observe();
  host.notifyDone('hover', t0, true, label);
  return { ok: true, target: `@${node.idx}`, label, ...obs };
}
