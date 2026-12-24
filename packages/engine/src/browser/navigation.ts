import type { DownloadRecord } from '@cyclade/cdp-core';
import { ActionPolicyError } from '../hands/hands';
import {
  documentReadiness,
  settleAfterAction,
  waitForFirstContentHydration,
  waitForOverlayAnimationSettle,
  waitForSpaMainContentReady,
  waitWhileBusy,
} from '../hands/stabilizer';
import { prepareFieldPaint } from '../retina/capture';
import { AbortError, CycladeError, NavigationError } from './errors';
import { recordsFieldTasks } from './field-tasks';
import { fieldContext } from './fields';
import { finishWithCondition } from './observe';
import type { PageRuntimeHost } from './page-host';
import { assertSafeNavigationUrlWithDns } from './security';
import { considerPrediction, pausePrediction, prepareTablePrediction } from './table-prediction';
import { validateUntil } from './text-wait';
import {
  hasRenderedContent,
  safeUrlPathname,
  type FieldPaint,
  type GotoOptions,
  type PageActionOutcome,
} from './types';

// Only for a known form. Overlap the expensive pixels with the last part
// of hydration. Never move a live read, authorization or edit ahead of it.
async function prepareOpeningPaint(
  host: PageRuntimeHost,
  url: string,
  listenMs: number,
  t0: number,
): Promise<{ sequence: number; paint: NonNullable<FieldPaint> } | null> {
  if (listenMs < 75 || host.opts.captureCrops === false) return null;
  const epoch = host.cdp.navEpoch;
  await host.sleepAbortable(listenMs - 65, { epoch });
  const status = host.cdp.lastMainDocStatus;
  if (
    epoch !== host.cdp.navEpoch ||
    !status ||
    status < 200 ||
    status >= 300 ||
    host.cdp.lastUrl !== url ||
    host.cdp.transport.isLoadingMainFrame() ||
    host.network.inflightAppCount ||
    (await host.enforceLandedUrlSafe('goto', url, t0)) !== url
  ) {
    return null;
  }
  const sequence = host.network.appRequestSeq;
  const context = await fieldContext(host.cdp).catch(() => null);
  if (!context || host.cdp.navEpoch !== epoch) return null;
  const paint = await prepareFieldPaint(host.cdp, context);
  return (
    paint && {
      sequence,
      paint: (current: unknown) =>
        sequence === host.network.appRequestSeq && !host.network.inflightAppCount
          ? paint(current)
          : Promise.resolve(null),
    }
  );
}

export async function executeNavigateTo(
  host: PageRuntimeHost,
  url: string,
  gotoOpts?: GotoOptions,
  openingForm?: { signal?: AbortSignal },
): Promise<{
  result: PageActionOutcome & { url: string; httpStatus?: number; botChallenge?: boolean; download?: DownloadRecord };
  paint: FieldPaint;
}> {
  if (gotoOpts?.until !== undefined) validateUntil(gotoOpts.until, gotoOpts.untilTimeoutMs);
  const t0 = Date.now();
  await host.guardPolicy('goto', url);
  await host.ensureNavigationGuardReady();
  const before = host.lastWorld;
  const prevUrl = gotoOpts?.trustedEntry ? '' : host.lastWorld?.url || '';
  await assertSafeNavigationUrlWithDns(url, prevUrl, Boolean(host.opts.allowLocalhost), host.navGuardOpts);
  if (openingForm?.signal?.aborted) throw new AbortError();
  host.lastBlockedSsrf = null;
  host.guardOriginUrl = url;
  host.cdp.lastMainDocStatus = null;
  host.cdp.lastMainDocError = null;
  const downloadSeqBefore = typeof host.cdp.downloadSeq === 'number' ? host.cdp.downloadSeq : (host.cdp.downloads?.length ?? 0);
  host.network.clear();
  host.taintedBackendIds.clear();
  host.lastFocusedBackendId = 0;
  host.lastInteractedPoint = null;
  const navTimeout = Math.max(1_000, gotoOpts?.timeoutMs ?? 12_000);
  let navRes: { errorText?: string } | null = null;
  try {
    navRes = (await host.cdp.send('Page.navigate', { url }, navTimeout)) as { errorText?: string } | null;
  } catch (err) {
    await host.cdp.send('Page.stopLoading', {}, 2_000).catch(() => {});
    await host.consumeBlockedSsrf('goto', t0);
    host.notifyDone('goto', t0, false, url);
    throw new NavigationError(url, err instanceof Error ? err.message : String(err));
  }
  await host.consumeBlockedSsrf('goto', t0);
  if (navRes?.errorText && navRes.errorText !== 'net::ERR_ABORTED') {
    host.notifyDone('goto', t0, false, url);
    throw new NavigationError(url, navRes.errorText);
  }
  if (navRes?.errorText === 'net::ERR_ABORTED' && Array.isArray(host.cdp.downloads)) {
    const hasNewDownload = () =>
      (typeof host.cdp.downloadSeq === 'number' ? host.cdp.downloadSeq : host.cdp.downloads.length) > downloadSeqBefore;
    for (let waited = 0; waited < 350 && !hasNewDownload(); waited += 25) {
      await host.sleepAbortable(25);
    }
    if (hasNewDownload() && host.cdp.downloads.length > 0) {
      for (let waited = 0; waited < 450; waited += 30) {
        const latest = host.cdp.downloads[host.cdp.downloads.length - 1];
        if (!latest || latest.state !== 'progressing') break;
        await host.sleepAbortable(30);
      }
      const triggeredDownload = { ...host.cdp.downloads[host.cdp.downloads.length - 1] };
      const projection = { focus: gotoOpts?.focus, maxChars: gotoOpts?.maxChars };
      const obs =
        host.lastWorld && host.lastView && !gotoOpts?.focus && gotoOpts?.maxChars === undefined
          ? { world: host.lastWorld, view1d: host.lastView }
          : await host.observe(projection);
      host.opts.trace?.record({ kind: 'goto', url: obs.world.url || url, succeeded: true });
      host.notifyDone('goto', t0, true, url);
      const complete = await finishWithCondition(host, { ok: true, ...obs }, gotoOpts, before);
      return {
        result: {
          url: complete.world.url || url,
          download: triggeredDownload,
          ...complete,
        },
        paint: null,
      };
    }
  }
  let table = false;
  const considerTable =
    !openingForm &&
    host.opts.captureCrops !== false &&
    !host.pendingAction &&
    recordsFieldTasks(host.cdp) &&
    considerPrediction(host.cdp, host.engine);
  const documentListenMs = await documentReadiness(
    host.cdp,
    Math.min(5_000, navTimeout),
    considerTable
      ? () => {
          table = true;
        }
      : undefined,
  );
  await host.consumeBlockedSsrf('goto', t0);
  const settling = settleAfterAction(host.cdp, {
    mode: 'navigation',
    documentListenMs,
    getInflightRequests: () => host.network.inflightAppCount,
    maxMs: Math.min(2600, navTimeout),
  }).catch(() => {});
  const epoch = host.cdp.navEpoch;
  const sequence = host.network.appRequestSeq;
  const valid = () =>
    host.cdp.navEpoch === epoch &&
    host.cdp.lastUrl === url &&
    host.cdp.lastMainDocStatus === 200 &&
    sequence === host.network.appRequestSeq &&
    !host.network.inflightAppCount &&
    !host.cdp.transport.isLoadingMainFrame() &&
    !host.cdp.oopifSessions().length &&
    !host.opts.signal?.aborted;
  const listenEnd = performance.now() + documentListenMs;
  const [settled, candidate, prediction] = await Promise.all([
    settling,
    openingForm ? prepareOpeningPaint(host, url, documentListenMs, t0) : null,
    table && valid() && documentListenMs >= 130 && (await host.enforceLandedUrlSafe('goto', url, t0)) === url
      ? prepareTablePrediction(host.cdp, host.engine, url, listenEnd - performance.now(), valid)
      : undefined,
  ]);
  await waitWhileBusy(host.cdp, Math.min(2800, navTimeout));
  // Post-redirect SSRF check: blocks private IP/IMDS/localhost AND non-http(s) (data:/file:/chrome:) redirects!
  await host.enforceLandedUrlSafe('goto', url, t0);
  const projection = { focus: gotoOpts?.focus, maxChars: gotoOpts?.maxChars };
  const paint =
    settled &&
    settled.networkSettled &&
    !settled.domMutated &&
    candidate?.sequence === host.network.appRequestSeq &&
    !host.network.inflightAppCount
      ? candidate.paint
      : null;
  const prepared = prediction && settled?.networkSettled && !settled.domMutated && valid() ? prediction : undefined;
  if (prediction && !prepared) pausePrediction(host.cdp);
  let obs = paint || prepared ? await host.observeWithPaint(paint, projection, prepared) : await host.observe(projection);
  const httpStatus = host.cdp.lastMainDocStatus ?? undefined;
  // Universal Empty-View Hydration Guard: if a CSR/SPA page landed on a blank 0/1-node shell with HTTP 2xx/3xx
  // and no anti-bot wall, wait cleanly for first content paint.
  if (
    !hasRenderedContent(obs) &&
    !obs.world.pageSignals?.pdfDocument &&
    !obs.world.pageSignals?.antiBot?.blocked &&
    (httpStatus === undefined || (httpStatus >= 200 && httpStatus < 400)) &&
    Date.now() - t0 < Math.min(7_500, navTimeout - 1_000)
  ) {
    const hydrateStartNavEpoch = host.cdp.navEpoch;
    const hydrateStartHardEpoch = host.cdp.hardNavEpoch;
    const remNav = () => navTimeout - (Date.now() - t0);
    const boundWait = async (p: Promise<unknown>, budgetMs: number): Promise<void> => {
      if (budgetMs <= 0) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          p.catch(() => {}),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, budgetMs);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const remHydrate = Math.min(3_200, Math.max(0, remNav() - 600));
    const hydrated =
      remHydrate >= 200
        ? await waitForFirstContentHydration(host.cdp, {
            getInflightRequests: () => host.network.inflightAppCount,
            maxMs: remHydrate,
          }).catch(() => false)
        : false;
    const redirected =
      host.cdp.navEpoch !== hydrateStartNavEpoch ||
      host.cdp.hardNavEpoch !== hydrateStartHardEpoch ||
      host.cdp.transport.isLoadingMainFrame();
    if (hydrated || redirected || host.network.inflightAppCount > 0) {
      if (host.cdp.transport.isLoadingMainFrame()) {
        const readBudget = Math.min(1_800, Math.max(0, remNav() - 400));
        if (readBudget >= 80) {
          await boundWait(documentReadiness(host.cdp, readBudget), readBudget);
        }
      }
      const settleBudget = Math.min(1_200, Math.max(0, remNav() - 300));
      if (settleBudget >= 80) {
        await boundWait(
          settleAfterAction(host.cdp, {
            mode: 'navigation',
            getInflightRequests: () => host.network.inflightAppCount,
            maxMs: settleBudget,
          }),
          settleBudget,
        );
      }
      const busyBudget = Math.min(1_500, Math.max(0, remNav() - 250));
      if (busyBudget >= 80) {
        await boundWait(waitWhileBusy(host.cdp, busyBudget), busyBudget);
      }
      const raceBudget = async <T>(fn: () => Promise<T>, stage: string): Promise<T> => {
        const budgetMs = remNav();
        if (budgetMs <= 0) {
          host.notifyDone('goto', t0, false, url);
          throw new NavigationError(url, `Timed out during ${stage} (${navTimeout}ms)`);
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        let timedOut = false;
        const guarded = fn().catch((err) => {
          if (timedOut) return undefined as unknown as T;
          throw err;
        });
        try {
          return await Promise.race([
            guarded,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                timedOut = true;
                host.notifyDone('goto', t0, false, url);
                reject(new NavigationError(url, `Timed out during ${stage} (${navTimeout}ms)`));
              }, budgetMs);
            }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      };
      await raceBudget(() => host.enforceLandedUrlSafe('goto', url, t0), 'post-redirect URL verification');
      obs = await raceBudget(() => host.observe(projection), 'post-hydration observe');
    }
  }
  // If a blocking consent/modal overlay was captured mid-slide-in animation, let its finite CSS entrance finish.
  if (obs.world.blockingOverlay && Date.now() - t0 < Math.min(8_000, navTimeout - 600)) {
    const vhNow = obs.world.viewport.height || 800;
    const overlayNodes = obs.world.nodes.filter(
      (n) => n.atom.zPlane >= 1 && !n.atom.occluded && !n.atom.opticallyInvisible && n.interactive,
    );
    const hasInVpOverlayBtn = overlayNodes.some((n) => n.atom.inViewport && n.atom.vpRect[1] + n.atom.vpRect[3] <= vhNow + 4);
    const hasOffBottomOverlayBtn = overlayNodes.some((n) => n.atom.vpRect[1] >= vhNow - 40);
    if (!hasInVpOverlayBtn || hasOffBottomOverlayBtn) {
      const animated = await waitForOverlayAnimationSettle(host.cdp, 1100).catch(() => false);
      if (animated) {
        obs = await host.observe(projection);
      }
    }
  }
  host.opts.trace?.record({ kind: 'goto', url: obs.world.url || url, succeeded: true });
  host.notifyDone('goto', t0, true, obs.world.url || url);
  const complete = await finishWithCondition(host, { ok: true, ...obs }, gotoOpts, before);
  const finalHttpStatus = host.cdp.lastMainDocStatus ?? httpStatus;
  const botChallenge = Boolean(complete.world.pageSignals?.antiBot?.blocked);
  const result = {
    url: complete.world.url,
    ...(finalHttpStatus !== undefined ? { httpStatus: finalHttpStatus } : {}),
    ...(botChallenge ? { botChallenge: true } : {}),
    ...complete,
  };
  return { result, paint };
}

export async function executeNavigateHistoryDelta(
  host: PageRuntimeHost,
  delta: -1 | 1,
): Promise<PageActionOutcome & { url: string; reason?: string }> {
  const opName = delta < 0 ? 'back' : 'forward';
  const t0 = Date.now();
  await host.guardPolicy(opName);
  const prevUrl = host.lastWorld?.url || '';
  const prevTitle = host.lastWorld?.title || '';
  const prevPath = safeUrlPathname(prevUrl);
  const wasBlockingOverlay = Boolean(host.lastWorld?.blockingOverlay);
  const hardEpochBefore = host.cdp.hardNavEpoch;
  const navEpochBefore = host.cdp.navEpoch;
  host.lastFocusedBackendId = 0;
  host.lastInteractedPoint = null;

  type HistEntry = { id: number; url: string };
  let usedCdpHistory = false;
  let targetIdx = -1;
  let targetUrl = '';
  let sameDocHint = false;

  try {
    const hist = (await host.cdp.send('Page.getNavigationHistory')) as {
      currentIndex?: number;
      entries?: HistEntry[];
    } | null;
    if (hist && Array.isArray(hist.entries) && typeof hist.currentIndex === 'number') {
      const curIdx = hist.currentIndex;
      targetIdx = curIdx + delta;
      if (targetIdx < 0 || targetIdx >= hist.entries.length) {
        const obs = await host.observe();
        const reason = delta < 0 ? 'no_previous_history_entry' : 'no_next_history_entry';
        host.notifyDone(opName, t0, false, obs.world.url);
        return { ok: false, reason, url: obs.world.url, ...obs };
      }
      const targetEntry = hist.entries[targetIdx];
      targetUrl = String(targetEntry?.url || '');
      if (delta < 0 && (!targetUrl || targetUrl === 'about:blank')) {
        const obs = await host.observe();
        host.notifyDone(opName, t0, false, obs.world.url);
        return { ok: false, reason: 'at_initial_history_entry', url: obs.world.url, ...obs };
      }
      if (targetUrl && !targetUrl.startsWith('data:') && !targetUrl.startsWith('about:')) {
        await assertSafeNavigationUrlWithDns(targetUrl, prevUrl, Boolean(host.opts.allowLocalhost), host.navGuardOpts);
      }
      const curUrl = String(hist.entries[curIdx]?.url || prevUrl);
      const stripHash = (u: string) => u.split('#')[0];
      sameDocHint = stripHash(curUrl) === stripHash(targetUrl);
      await host.cdp.send('Page.navigateToHistoryEntry', { entryId: targetEntry.id });
      usedCdpHistory = true;
    }
  } catch (err) {
    if (err instanceof ActionPolicyError || err instanceof CycladeError) {
      host.notifyDone(opName, t0, false, targetUrl || prevUrl);
      throw err;
    }
    usedCdpHistory = false;
  }

  if (!usedCdpHistory) {
    try {
      await host.cdp.send('Runtime.evaluate', {
        expression: delta < 0 ? 'history.back()' : 'history.forward()',
        returnByValue: true,
      });
    } catch (err) {
      host.notifyDone(opName, t0, false);
      throw new NavigationError(prevUrl, err instanceof Error ? err.message : String(err));
    }
  }

  if (usedCdpHistory && targetIdx >= 0) {
    const deadline = Date.now() + (sameDocHint ? 700 : 2200);
    while (Date.now() < deadline) {
      const epoch = host.cdp.navEpoch;
      try {
        const hNow = (await host.cdp.send('Page.getNavigationHistory')) as { currentIndex?: number } | null;
        if (hNow && hNow.currentIndex === targetIdx) break;
      } catch {
        // Document navigation in flight — keep waiting
      }
      await host.sleepAbortable(40, { epoch });
    }
  } else {
    await host.sleepAbortable(100, { epoch: navEpochBefore });
  }

  if (host.cdp.hardNavEpoch === hardEpochBefore && host.cdp.navEpoch === navEpochBefore) {
    await host.sleepAbortable(40, { epoch: navEpochBefore });
  }
  const isCrossDoc =
    host.cdp.hardNavEpoch > hardEpochBefore ||
    (!sameDocHint && host.cdp.navEpoch === navEpochBefore && host.cdp.transport.isLoadingMainFrame());

  const documentListenMs =
    isCrossDoc || !sameDocHint ? await documentReadiness(host.cdp, isCrossDoc ? 4_500 : 3_000) : undefined;
  await settleAfterAction(host.cdp, {
    mode: isCrossDoc ? 'navigation' : 'action',
    documentListenMs,
    watchExitAnimations: !isCrossDoc && (wasBlockingOverlay || sameDocHint),
    getInflightRequests: () => host.network.inflightAppCount,
  }).catch(() => {});
  if (isCrossDoc) {
    await waitWhileBusy(host.cdp, 2_200);
  }
  const backPathChanged = Boolean(targetUrl && safeUrlPathname(targetUrl) !== prevPath);
  await waitForSpaMainContentReady(host.cdp, {
    getInflightRequests: () => host.network.inflightAppCount,
    previousTitle: prevTitle,
    urlPathChanged: backPathChanged,
    maxMs: 2_200,
  }).catch(() => false);
  await host.enforceLandedUrlSafe(opName, prevUrl, t0);
  let obs = await host.observe();
  if (isCrossDoc && !hasRenderedContent(obs) && !obs.world.pageSignals?.antiBot?.blocked) {
    const hydrated = await waitForFirstContentHydration(host.cdp, {
      getInflightRequests: () => host.network.inflightAppCount,
      maxMs: 2_000,
    }).catch(() => false);
    if (hydrated) {
      await settleAfterAction(host.cdp, {
        mode: 'navigation',
        getInflightRequests: () => host.network.inflightAppCount,
        maxMs: 1_000,
      }).catch(() => {});
      await host.enforceLandedUrlSafe(opName, prevUrl, t0);
      obs = await host.observe();
    }
  }
  if (delta < 0) {
    host.opts.trace?.record({
      kind: 'back',
      url: prevUrl,
      afterUrl: obs.world.url,
      succeeded: true,
      wasBlockingOverlay,
    });
  }
  host.notifyDone(opName, t0, true, obs.world.url);
  return { ok: true, url: obs.world.url, ...obs };
}

export async function executeReload(host: PageRuntimeHost): Promise<PageActionOutcome & { url: string }> {
  const t0 = Date.now();
  await host.guardPolicy('reload');
  const prevUrl = host.lastWorld?.url || '';
  host.lastFocusedBackendId = 0;
  host.lastInteractedPoint = null;
  host.network.clear();
  const previousDocument = host.cdp.hardNavEpoch;
  try {
    await host.cdp.send('Page.reload', {});
  } catch (err) {
    await host.cdp.send('Page.stopLoading', {}, 2_000).catch(() => {});
    host.notifyDone('reload', t0, false);
    throw new NavigationError(prevUrl, err instanceof Error ? err.message : String(err));
  }
  await host.consumeBlockedSsrf('reload', t0);
  await host.sleepAbortable(4_000, { epoch: previousDocument, hardOnly: true });
  await host.consumeBlockedSsrf('reload', t0);
  if (host.cdp.hardNavEpoch === previousDocument) {
    await host.cdp.send('Page.stopLoading', {}, 2_000).catch(() => {});
    host.notifyDone('reload', t0, false);
    throw new NavigationError(prevUrl, 'Reload did not replace the previous document in time.');
  }
  const documentListenMs = await documentReadiness(host.cdp, Math.max(300, 4_000 - (Date.now() - t0)));
  await settleAfterAction(host.cdp, {
    mode: 'navigation',
    documentListenMs,
    getInflightRequests: () => host.network.inflightAppCount,
    maxMs: 2_600,
  }).catch(() => {});
  await waitWhileBusy(host.cdp, 2_400);
  await waitForSpaMainContentReady(host.cdp, {
    getInflightRequests: () => host.network.inflightAppCount,
    maxMs: 2_000,
  }).catch(() => false);
  await host.enforceLandedUrlSafe('reload', prevUrl, t0);
  let obs = await host.observe();
  if (!hasRenderedContent(obs) && !obs.world.pageSignals?.antiBot?.blocked) {
    const hydrated = await waitForFirstContentHydration(host.cdp, {
      getInflightRequests: () => host.network.inflightAppCount,
      maxMs: 2_000,
    }).catch(() => false);
    if (hydrated || host.network.inflightAppCount > 0) {
      await settleAfterAction(host.cdp, {
        mode: 'navigation',
        getInflightRequests: () => host.network.inflightAppCount,
        maxMs: 1_200,
      }).catch(() => {});
      await waitWhileBusy(host.cdp, 1_500);
      await host.enforceLandedUrlSafe('reload', prevUrl, t0);
      obs = await host.observe();
    }
  }
  host.notifyDone('reload', t0, true, obs.world.url);
  return { ok: true, url: obs.world.url, ...obs };
}
