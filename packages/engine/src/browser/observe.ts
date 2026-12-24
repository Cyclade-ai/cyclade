import { noteUnverifiedIconNames } from '../lens/unverified-names';
import { createHash } from 'node:crypto';
import { mkRef } from '@cyclade/cdp-core';
import { perceiveCycladeWorld, type CycladeWorld } from '../brain/world';
import { linkDialogReview } from '../hands/dialog-review';
import {
  settleAfterAction,
  waitForFirstContentHydration,
  waitForOverlayContentMount,
} from '../hands/stabilizer';
import { projectWorldTo1D, type Cyclade1DView } from '../lens/project1d';
import { captureForNavigation } from '../retina/capture';
import { AbortError } from './errors';
import {
  parseCellQuery,
  projectCells,
  validateExpectation,
  type CellQuery,
  type CellReadResult,
  type VisibleExpectation,
} from './evidence';
import type { PageRuntimeHost } from './page-host';
import { pausePrediction, type TablePrediction } from './table-prediction';
import {
  awaitCondition,
  includesText,
  validateUntil,
  visibleTextNode,
  type TextWaitEvidence,
  type TextWaitOptions,
  type UntilOptions,
} from './text-wait';
import {
  actionView,
  currentTarget,
  hasRenderedContent,
  type FieldPaint,
  type ObserveOptions,
  type PageActionMemory,
  type PageActionOutcome,
  type ViewRequest,
} from './types';

export async function observeWithPaint(
  host: PageRuntimeHost,
  paint: FieldPaint,
  projOpts?: ObserveOptions,
  table?: TablePrediction,
  opening?: { world: CycladeWorld; action: PageActionMemory },
): Promise<{ world: CycladeWorld; view1d: Cyclade1DView }> {
  host.checkAborted();
  const retina = await captureForNavigation(
    host.cdp,
    {
      captureCrops: host.opts.captureCrops !== false,
      previousGraph: projOpts?.incremental === false ? undefined : host.lastWorld?.retina.graphe ?? null,
      ...(projOpts?.maxAtomes !== undefined ? { maxAtomes: projOpts.maxAtomes } : {}),
    },
    paint,
    undefined,
    table?.ticket,
  );
  host.checkAborted();
  const prev = opening ?? (host.lastWorld ? { world: host.lastWorld, action: host.pendingAction } : null);
  host.pendingAction = null;
  const frameMimes =
    typeof host.cdp.resolveFrameMimes === 'function'
      ? await host.cdp.resolveFrameMimes().catch(() => ({ mainMime: '', hasEmbeddedPdf: false }))
      : { mainMime: '', hasEmbeddedPdf: false };
  const mainPdf = frameMimes.mainMime === 'application/pdf' || frameMimes.mainMime.startsWith('application/pdf;');
  const embeddedPdf = !mainPdf && frameMimes.hasEmbeddedPdf;
  const pdfState = await host.pdfManager
    .syncForObservation(host.cdp, host.navGuardOpts, mainPdf, embeddedPdf, {
      pageUrl: retina.url,
      allowLocalhost: Boolean(host.opts.allowLocalhost),
      ...(host.opts.allowInvisibleOcr ? { allowInvisibleOcr: true } : {}),
      ...(projOpts?.pdfPage !== undefined ? { pdfPage: projOpts.pdfPage } : {}),
      ...(projOpts?.pdfOutline ? { pdfOutline: true } : {}),
    })
    .catch(() => undefined);
  const world = await perceiveCycladeWorld(host.engine, retina, prev, {
    httpStatus: host.cdp.lastMainDocStatus,
    incremental: projOpts?.incremental !== false,
    ...(mainPdf || embeddedPdf ? { pdf: { mainPdf, embeddedPdf } } : {}),
    ...(pdfState ? { pdfState } : {}),
    prepared: table?.documentKey === retina.documentKey ? table : undefined,
  });
  if (table && !world.perception.reused) pausePrediction(host.cdp);
  host.applyReviews?.(world);
  if (host.opts.showUnverifiedIconNames) noteUnverifiedIconNames(world);
  if (prev) linkDialogReview(world, prev.world, prev.action?.activationIdx);
  const mergedTaintedValues =
    host.taintedSecrets.size > 0 || (projOpts?.taintedValues && projOpts.taintedValues.size > 0)
      ? new Set<string>([...host.taintedSecrets, ...(projOpts?.taintedValues ?? [])])
      : undefined;
  const mergedTaintedBackendIds =
    host.taintedBackendIds.size > 0 || (projOpts?.taintedBackendIds && projOpts.taintedBackendIds.size > 0)
      ? new Set<number>([...host.taintedBackendIds, ...(projOpts?.taintedBackendIds ?? [])])
      : undefined;
  const view1d = projectWorldTo1D(world, {
    ...projOpts,
    ...(mergedTaintedValues ? { taintedValues: mergedTaintedValues } : {}),
    ...(mergedTaintedBackendIds ? { taintedBackendIds: mergedTaintedBackendIds } : {}),
  });
  host.lastWorld = world;
  host.lastView = view1d;
  // These are copies made for this observation, never the caller's mutable sets.
  host.lastMasks =
    mergedTaintedValues || mergedTaintedBackendIds
      ? { taintedValues: mergedTaintedValues, taintedBackendIds: mergedTaintedBackendIds }
      : undefined;
  host.lastProof = undefined;
  host.lastTarget = currentTarget(world, prev?.world, prev?.action?.targetIdx);
  if (world.url && world.url !== 'about:blank') {
    host.guardOriginUrl = world.url;
  }
  return { world, view1d };
}

export function projectLastWorld(
  host: PageRuntimeHost,
  options: ViewRequest = {},
  reserveChars = 0,
): Cyclade1DView | null {
  const world = host.lastWorld;
  if (!world || world.retina.navigationEpoch !== host.cdp.navEpoch) return null;
  const request = actionView(options);
  const reserve =
    Number.isFinite(reserveChars) && reserveChars > 0 ? Math.min(400, Math.floor(reserveChars)) : 0;
  const view = projectWorldTo1D(
    world,
    {
      ...request,
      ...(reserve > 0 ? { reserveChars: reserve } : {}),
      taintedValues: new Set([...host.taintedSecrets, ...(host.lastMasks?.taintedValues ?? [])]),
      taintedBackendIds: new Set([...host.taintedBackendIds, ...(host.lastMasks?.taintedBackendIds ?? [])]),
    },
    { target: host.lastTarget, proof: host.lastProof },
  );
  // A compact reply may omit an indivisible row. Never drop the visible
  // evidence that was just used to satisfy an explicit condition.
  if (host.lastProof !== undefined && !includesText(view, world.nodes[host.lastProof].atom.texte)) return null;
  return view;
}

/** One fresh main-frame observation. No scrolling, guessing or partial values. */
export async function executeReadCells(
  host: PageRuntimeHost,
  query: CellQuery,
  gotoFn: (url: string) => Promise<PageActionOutcome & { url: string; httpStatus?: number }>,
  opts: { open?: string } = {},
): Promise<CellReadResult> {
  const request = parseCellQuery(query);
  const { open } = opts;
  let world: CycladeWorld;
  if ('open' in opts) {
    validateExpectation({ url: open });
    const url = new URL(open!).href;
    const epoch = host.cdp.hardNavEpoch;
    const loaded = await gotoFn(url);
    if (
      !loaded.ok ||
      loaded.url !== url ||
      loaded.httpStatus === undefined ||
      loaded.httpStatus < 200 ||
      loaded.httpStatus >= 300 ||
      host.cdp.hardNavEpoch === epoch
    ) {
      return { ok: false, reason: 'blocked' };
    }
    world = loaded.world;
  } else {
    world = (await host.observe()).world;
  }
  if (
    world !== host.lastWorld ||
    !world.retina.documentKey ||
    world.retina.navigationEpoch !== host.cdp.navEpoch ||
    host.cdp.transport.isLoadingMainFrame()
  ) {
    return { ok: false, reason: 'unstable' };
  }
  return projectCells(request, world, host.taintedBackendIds, host.taintedSecrets);
}

/**
 * Guards against modal/search-palette/drawer reveal races (e.g. GitHub `press('/')` or header menu clicks)
 * where `observe()` fires while only an empty backdrop or unmounted portal is present.
 */
export async function settleMountedOverlay(
  host: PageRuntimeHost,
  prevWorld: CycladeWorld | null,
  obs: { world: CycladeWorld; view1d: Cyclade1DView },
  expectOverlay: boolean,
  action: PageActionMemory,
): Promise<{ world: CycladeWorld; view1d: Cyclade1DView }> {
  const hasInteractiveOverlay = obs.world.nodes.some(
    (n) => n.atom.zPlane >= 1 && !n.atom.occluded && !n.atom.opticallyInvisible && n.interactive,
  );
  const newlyOpenedEmptyBackdrop =
    !prevWorld?.blockingOverlay && obs.world.blockingOverlay && !hasInteractiveOverlay;
  // When an overlay-opening click already visibly expanded content in-page (e.g. an inline accordion
  // revealing new controls in light DOM), avoid stalling for a modal/dialog portal.
  const clickAlreadyExpandedContent =
    action.kind === 'click' &&
    prevWorld !== null &&
    !obs.world.noOpAction &&
    obs.world.nodes.length > prevWorld.nodes.length + 1;
  const expectedNotYetMounted =
    expectOverlay &&
    !clickAlreadyExpandedContent &&
    !prevWorld?.blockingOverlay &&
    !obs.world.blockingOverlay &&
    !hasInteractiveOverlay;
  if (!newlyOpenedEmptyBackdrop && !expectedNotYetMounted) return obs;
  const mounted = await waitForOverlayContentMount(host.cdp, newlyOpenedEmptyBackdrop ? 500 : 420).catch(() => false);
  if (!mounted && !newlyOpenedEmptyBackdrop) return obs;
  await host.sleepAbortable(45);
  // Both captures belong to a single action. The backdrop is not the
  // preceding user state. Never queue that action again for later reads.
  const opening =
    prevWorld &&
    host.lastWorld === obs.world &&
    !host.pendingAction &&
    obs.world.temporalMode &&
    obs.world.retina.documentKey === prevWorld.retina.documentKey &&
    prevWorld.retina.navigationEpoch === host.cdp.navEpoch
      ? { world: prevWorld, action }
      : undefined;
  return observeWithPaint(host, null, undefined, undefined, opening);
}

/** A sign-in redirect can commit an empty HTML shell before the workspace mounts. */
export async function observeAfterSubmit(
  host: PageRuntimeHost,
  action: 'type' | 'click',
  previousUrl: string,
  start: number,
  timeoutMs?: number,
): Promise<{ world: CycladeWorld; view1d: Cyclade1DView }> {
  const obs = await host.observe();
  const budget = timeoutMs === undefined ? 2400 : Math.min(2400, timeoutMs - (Date.now() - start));
  const obscured = ({ world, view1d }: typeof obs) =>
    (world.blockingOverlay || (world.hasScrim && world.occludedCount >= 5)) && !/\[@\d+\b/.test(view1d.text);
  if (
    (hasRenderedContent(obs) && !obscured(obs)) ||
    obs.world.pageSignals?.antiBot?.blocked ||
    (host.cdp.lastMainDocStatus ?? 200) >= 400 ||
    budget < 400
  ) {
    return obs;
  }
  const hydrated = await waitForFirstContentHydration(host.cdp, {
    getInflightRequests: () => host.network.inflightAppCount,
    maxMs: budget,
  }).catch(() => false);
  if (!hydrated) return obs;
  const deadline = start + Math.min(timeoutMs ?? 7500, 7500);
  if (deadline - Date.now() >= 350) {
    await settleAfterAction(host.cdp, {
      mode: 'navigation',
      quietMs: 200,
      watchExitAnimations: true,
      getInflightRequests: () => host.network.inflightAppCount,
      maxMs: Math.min(1200, deadline - Date.now()),
    }).catch(() => {});
  }
  for (let attempt = 0; ; attempt++) {
    await host.enforceLandedUrlSafe(action, previousUrl, start);
    const next = await host.observe();
    if (
      !obscured(next) ||
      next.world.pageSignals?.antiBot?.blocked ||
      attempt >= 4 ||
      Date.now() + 180 >= deadline
    ) {
      return next;
    }
    await host.sleepAbortable(180);
  }
}

export async function executeWaitFor(
  host: PageRuntimeHost,
  condition: string | VisibleExpectation,
  opts: TextWaitOptions = {},
): Promise<PageActionOutcome & { until: TextWaitEvidence }> {
  const timeoutMs = opts.timeoutMs ?? 4000;
  validateUntil(condition, timeoutMs);
  if (opts.after?.ok === false) throw new TypeError('Cannot wait on a failed action.');
  if (opts.signal?.aborted) throw new AbortError('Text wait aborted');
  const t0 = Date.now();
  const url = host.lastWorld?.url || '';
  await host.guardPolicy('wait', String(timeoutMs));
  await host.ensureNavigationGuardReady();
  const after =
    opts.after && opts.after.world === host.lastWorld && opts.after.view1d === host.lastView
      ? opts.after
      : undefined;
  const target = after && host.lastTarget;
  const initial = after && Date.now() - after.world.timestampMs <= 350 ? after : undefined;
  const result = await awaitCondition(condition, timeoutMs, opts.signal, {
    initial,
    previous: opts.before,
    masked: host.taintedBackendIds,
    secrets: host.taintedSecrets,
    isCurrent: (world) => world.retina.navigationEpoch === host.cdp.navEpoch,
    check: () => host.checkAborted(),
    observe: async () => {
      await host.enforceLandedUrlSafe('wait', url, t0);
      // Anti-IPI: never pass an unverified `condition` string as `focus` before it matches,
      // so a missing or tainted wait query is never echoed into the timeout recovery view.
      return host.observe({
        focus: opts.focus,
        maxChars: opts.maxChars ?? (opts.focus ? 2400 : 12_000),
      });
    },
    changed: (ms) => host.cdp.waitForChange(ms).catch(() => false),
    sleep: (ms) => host.sleepAbortable(ms),
  });
  if (result.ok && result.world === host.lastWorld && typeof condition === 'string') {
    if (after && after.world !== result.world) host.lastTarget = currentTarget(result.world, after.world, target);
    host.lastProof = visibleTextNode(result.world, condition, host.taintedBackendIds, host.taintedSecrets)?.idx;
    if (!opts.focus) {
      const focusedView = projectWorldTo1D(
        result.world,
        {
          focus: condition,
          maxChars: opts.maxChars ?? 12_000,
          taintedValues: new Set([...host.taintedSecrets, ...(host.lastMasks?.taintedValues ?? [])]),
          taintedBackendIds: new Set([...host.taintedBackendIds, ...(host.lastMasks?.taintedBackendIds ?? [])]),
        },
        { target: host.lastTarget, proof: host.lastProof },
      );
      result.view1d = focusedView;
      host.lastView = focusedView;
    }
  }
  if (result.until.reads) {
    host.opts.trace?.record({
      kind: 'wait',
      url: url || result.world.url,
      afterUrl: result.world.url,
      durationMs: result.until.elapsedMs,
      succeeded: result.ok,
    });
  }
  return result;
}

export async function finishWithCondition<T extends PageActionOutcome>(
  host: PageRuntimeHost,
  outcome: T,
  options: (UntilOptions & Pick<TextWaitOptions, 'focus' | 'maxChars' | 'signal'>) | undefined,
  before: CycladeWorld | null,
  projection?: ViewRequest,
): Promise<T> {
  if (!outcome.ok) return outcome;
  if (options?.until !== undefined) {
    // Check the condition on the ordinary observation before choosing the
    // next topic. A topic must never turn a successful wait into a timeout.
    const final = await executeWaitFor(host, options.until, {
      after: outcome,
      before,
      signal: options.signal,
      timeoutMs: options.untilTimeoutMs,
      ...(!projection && { focus: options.focus, maxChars: options.maxChars }),
    });
    outcome = { ...outcome, ...final };
  }
  if (
    !projection ||
    !outcome.ok ||
    (outcome.until && outcome.until.status !== 'visible') ||
    outcome.world !== host.lastWorld ||
    outcome.view1d !== host.lastView
  ) {
    return outcome;
  }
  const view1d = host.projectLast(projection);
  if (!view1d) return outcome;
  host.lastView = view1d;
  return { ...outcome, view1d };
}

// Extra restriction for host-approved utilities. Use Chrome's document
// serialization rather than code evaluated in the page's JS environment.
export async function matchesReviewedDocument(
  host: PageRuntimeHost,
  world: CycladeWorld,
  idx: number,
  sha256: string,
): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/.test(sha256) || host.lastWorld !== world) return false;
  try {
    const url = new URL(world.url);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    ) {
      return false;
    }
    const current = (await host.cdp.send('DOM.getDocument', { depth: 1 }, 1500)) as {
      root: { children: { nodeName: string; backendNodeId: number }[] };
    };
    const root = current.root.children.find((n) => n.nodeName === 'HTML');
    if (!root) return false;
    const { outerHTML } = (await host.cdp.send('DOM.getOuterHTML', { backendNodeId: root.backendNodeId }, 1500)) as {
      outerHTML: string;
    };
    if (outerHTML.length > 131072 || createHash('sha256').update(outerHTML).digest('hex') !== sha256) return false;
    const atom = world.nodes[idx].atom;
    const state = await host.cdp.readControlContactState(mkRef(atom.backendId, null));
    if (!state?.connected || state.disabled || state.tag !== 'BUTTON' || state.inputType !== 'button') return false;
    const { frameTree } = (await host.cdp.send('Page.getFrameTree', {}, 1500)) as {
      frameTree: { frame: { url: string; urlFragment?: string }; childFrames?: unknown[] };
    };
    return (
      host.lastWorld === world &&
      frameTree.frame.url === world.url &&
      !frameTree.frame.urlFragment &&
      !frameTree.childFrames?.length
    );
  } catch {
    return false;
  }
}
