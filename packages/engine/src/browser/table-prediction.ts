import type { CdpSession } from '@cyclade/cdp-core';
import { captureForNavigation } from '../retina/capture';
import { buildCyclade1InputsFromGestalt, type Cyclade1OnnxEngine } from '../brain/cyclade1';

// Extra work should never queue up behind another page. All launches in
// this JS process share a single speculative slot. A miss takes the usual
// path and never shortens the application's hydration window.
let preparing = false;
const cooldown = new WeakMap<Cyclade1OnnxEngine, number>();
const pageCooldown = new WeakMap<CdpSession, number>();
export function considerPrediction(cdp: CdpSession, engine: Cyclade1OnnxEngine) {
  if (
    preparing ||
    !engine.supportsObservationReuse ||
    (engine.intraOpNumThreads ?? 1) <= 1 ||
    process.env.CYCLADE_TABLE_PREVIEW === '0'
  )
    return false;
  const now = performance.now();
  return now >= (cooldown.get(engine) ?? 0) && now >= (pageCooldown.get(cdp) ?? 0);
}

// A busy page that routinely changes during hydration should pay for one
// capture. Never let a failure on this page change another account's result.
export function pausePrediction(cdp: CdpSession) {
  pageCooldown.set(cdp, performance.now() + 30_000);
}

const READY = `(() => {
  const size = document.getElementsByTagName('*').length;
  return document.readyState === 'complete' && size >= 200 && size <= 4500 &&
    !document.querySelector('iframe,frame,object,embed,[aria-busy=true],[data-loading=true],[role=progressbar]') &&
    document.querySelectorAll('td,[role=gridcell],[role=cell]').length >= 128 &&
    document.fonts.status === 'loaded' && !document.getAnimations().length;
})()`;

/** Keep the candidate private. The final capture, including all pixels,
 * input values and controls, is always acquired again after settling. */
export async function prepareTablePrediction(
  cdp: CdpSession,
  engine: Cyclade1OnnxEngine,
  url: string,
  budget: number,
  valid: () => boolean,
) {
  const start = performance.now();
  const frameId = cdp.getMainFrameId();
  if (!frameId || budget < 130 || !considerPrediction(cdp, engine) || !valid()) return;
  preparing = true;
  try {
    const { executionContextId } = (await cdp.send(
      'Page.createIsolatedWorld',
      {
        frameId,
        worldName: 'cyclade-table',
      },
      100,
    )) as { executionContextId?: number };
    if (!executionContextId || !valid()) return;
    const check = (await cdp.send(
      'Runtime.evaluate',
      {
        contextId: executionContextId,
        expression: READY,
        returnByValue: true,
      },
      100,
    )) as { result?: { value?: boolean } };
    if (check.result?.value !== true || !valid() || performance.now() - start > budget / 8) return;
    const ticket = {};
    const frame = await captureForNavigation(cdp, {}, null, executionContextId, ticket);
    if (
      !valid() ||
      frame.url !== url ||
      !frame.documentKey ||
      frame.navigationEpoch !== cdp.navEpoch ||
      !frame.cropBatch ||
      performance.now() - start > budget - 55
    ) {
      pausePrediction(cdp);
      return;
    }
    const input = buildCyclade1InputsFromGestalt(frame.champ, frame.graphe, frame.tensors, frame.url, {
      liveProbe: frame.liveProbe,
      cropBatch: frame.cropBatch,
    });
    const prediction = await engine.infer(input, null);
    if (!valid()) {
      pausePrediction(cdp);
      return;
    }
    return { prediction, documentKey: frame.documentKey, captureMs: frame.captureMs, ticket };
  } catch {
    // Includes document replacement and a Chromium that lacks isolated worlds.
    pausePrediction(cdp);
    return;
  } finally {
    if (performance.now() - start > budget) cooldown.set(engine, performance.now() + 30_000);
    preparing = false;
  }
}
export type TablePrediction = Awaited<ReturnType<typeof prepareTablePrediction>>;
