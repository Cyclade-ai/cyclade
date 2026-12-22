import { sleep, type CdpSession } from '@cyclade/cdp-core';
import type { Cyclade1Causal8 } from '../brain/cyclade1';
import type { FieldTasks } from '../browser/field-tasks';

export type SettleMode = 'navigation' | 'action' | 'input' | 'commit_control';

export interface SettleOptions {
  mode: SettleMode;
  /** Conséquence causale prédite par `Cyclade-1` (`causal8`) pour adapter la fenêtre d'attente. */
  predictedCausal?: Cyclade1Causal8;
  getInflightRequests?: () => number;
  /** Monotonic counter of XHR/Fetch/Document app requests (for detecting debounced async fetches after slider/filter commits). */
  getAppRequestSeq?: () => number;
  appRequestSeqBefore?: number;
  /** Field sequences re-audit the entire form before sending another edit. */
  fieldGroup?: {
    objectId?: string;
    settleMs?: number;
    tasks?: FieldTasks;
    lastReply?: () => number;
    waitForIdle: (timeoutMs: number) => Promise<boolean>;
  };
  /** Wait for active CSS exit animations/transitions (e.g. CMP fade-out or review drawer close) before observing. */
  watchExitAnimations?: boolean;
  /** Extend initial listen window for shortcut/overlay-opening actions whose modal mounts asynchronously. */
  watchOverlayMount?: boolean;
  quietMs?: number;
  maxMs?: number;
  /** Minimum initial listen window (ms) before concluding an in-page action produced no delayed mutations. */
  minListenMs?: number;
  /** Initial listen window for a document whose load and paint were just verified. */
  documentListenMs?: number;
  /** The caller will verify load and landing in the new document itself. */
  untilDocumentChange?: number;
}

export interface SettleResult {
  domMutated: boolean;
  networkSettled: boolean;
  elapsedMs: number;
  /** Last request covered by the grouped edit's complete observation window. */
  observedRequestSeq?: number;
}

// The two frame callbacks and the observation window start together. Never
// turn a throttled frame, lost execution context or busy deadline into proof.
const FIELD_REPLY_GRACE_MS = 180;
const FORM_QUIET = `(delay, budget, moving, scheduled, fallback) => new Promise(resolve => {
  const started = fallback ? performance.now() : 0;
  let rechecking = false;
  let mutated = false, painted = false, listened = false, quiet = true, done = false;
  let own = 0;
  const schedule = (fn, ms) => { own++; return setTimeout(fn, ms); };
  let frame, silence;
  const finish = success => {
    if (done || (success && !(painted && listened && quiet))) return;
    if (success && moving && moving()) {
      mutated = true;
      painted = false;
      frame = requestAnimationFrame(() => {painted = true; finish(true);});
      return;
    }
    // On a busy renderer both timers can become runnable together. Only
    // the successful quiet timer may request one fresh pair of frames.
    // A real timeout, motion or a mutation never earns this extra window.
    if (success && fallback) {
      const late = performance.now() - started - budget;
      if (late > 0) {
        const left = ${FIELD_REPLY_GRACE_MS} - late;
        if (mutated || left <= 0) success = false;
        else if (!rechecking) {
          rechecking = true;
          painted = false;
          clearTimeout(deadline);
          deadline = schedule(() => finish(false), left);
          frame = requestAnimationFrame(() => {
            frame = requestAnimationFrame(() => {painted = true; finish(true);});
          });
          return;
        }
      }
    }
    done = true;
    clearTimeout(deadline);
    clearTimeout(windowTimer);
    clearTimeout(silence);
    cancelAnimationFrame(frame);
    watch.disconnect();
    const state = success ? (mutated ? 'changed' : 'stable') : 'busy';
    resolve(success && scheduled ? {state, ...scheduled(own)} : state);
  };
  const watch = new MutationObserver(records => {
    if (records.every(r => r.target.id === '__cyclade_cursor__')) return;
    mutated = true;
    quiet = false;
    clearTimeout(silence);
    silence = schedule(() => {quiet = true; finish(true);}, 45);
  });
  const options = {subtree:true, childList:true, attributes:true, characterData:true};
  watch.observe(document, options);
  let roots = 0;
  for (const el of document.querySelectorAll('*')) {
    if (!el.shadowRoot) continue;
    watch.observe(el.shadowRoot, options);
    if (++roots === 15) break;
  }
  let deadline = schedule(() => finish(false), budget);
  const windowTimer = schedule(() => {listened = true; finish(true);}, delay);
  frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {painted = true; finish(true);});
  });
})`;

export async function settleFieldGroup(
  cdp: CdpSession,
  opts: SettleOptions,
  group: NonNullable<SettleOptions['fieldGroup']>,
): Promise<SettleResult> {
  const started = performance.now();
  const budget = opts.maxMs ?? 1200;
  const epoch = cdp.navEpoch;
  const seq = () => opts.getAppRequestSeq?.() ?? 0;
  const before = opts.appRequestSeqBefore ?? seq();
  const remaining = () => Math.ceil(budget - (performance.now() - started));
  let domMutated = false;
  let extension = 0;
  let flexible = false;
  let following = false;
  let fallback = false;
  let detect = group.settleMs === undefined && Boolean(group.objectId);
  const result = (networkSettled: boolean) => ({
    domMutated, networkSettled, elapsedMs: Math.round(performance.now() - started),
  });
  while (remaining() > 0) {
    if (!(await group.waitForIdle(remaining())) || cdp.navEpoch !== epoch) break;
    if (opts.getInflightRequests?.()) {
      await sleep(Math.min(25, Math.max(1, remaining())));
      continue;
    }
    const observed = seq();
    // A site with silent debounced validation may need a longer window.
    // Restart it on a new app request, always inside the original deadline.
    if (flexible) extension = Math.min(extension, Math.max(0, remaining() - 100));
    const delay = Math.max(observed > before ? 60 : 50, group.settleMs ?? extension);
    const limit = Math.min(Math.max(420, delay + 120), remaining());
    if (limit <= delay) break;
    const options = { awaitPromise: true, returnByValue: true };
    const probe = detect || following ? 'this.scheduled' : 'null';
    const pending = group.objectId
      ? cdp.send('Runtime.callFunctionOn', {
          ...options, objectId: group.objectId,
          functionDeclaration: `function(){return (${FORM_QUIET})(${delay},${limit},this.moving,${probe},${fallback})}`,
        }, limit + 300)
      : cdp.send('Runtime.evaluate', {
          ...options, expression: `(${FORM_QUIET})(${delay},${limit})`,
        }, limit + 300);
    type Sample = { state: string; first: number; last: number; gap: boolean; possible: boolean };
    const response = await pending.catch(() => null) as { result?: { value?: string | Sample } } | null;
    const value = response?.result?.value;
    const sample = typeof value === 'object' && value !== null ? value : undefined;
    const state = sample?.state ?? value;
    const due = sample && group.tasks ? await group.tasks.stop(sample) : undefined;
    if (cdp.navEpoch !== epoch) break;
    // When another context owns tracing, the fallback deliberately spends
    // nearly the whole budget in Chromium. Allow one late renderer reply
    // for that final observation only. Never extend a task or restart the
    // deadline on a request, a busy frame, or lost tracing evidence.
    const left = remaining();
    if (left <= 0 && !(fallback && left >= -FIELD_REPLY_GRACE_MS && value === 'stable' &&
        seq() === observed && !opts.getInflightRequests?.())) break;
    fallback = false;
    if (due === Infinity) break;
    if (state !== 'stable' && state !== 'changed') break;
    domMutated ||= state === 'changed';
    // Re-check the application after a delayed callback. A second callback
    // can post a third one or cancel a long timer. A callback near the
    // deadline is still pending, even when only a few ms are left.
    if (due && group.tasks) {
      if (remaining() <= 110) break;
      following = await group.tasks.resume();
      detect = false;
      // Another tab may own the recorder now. Leave the full bounded
      // window for a cascade, or decline if the known delay cannot fit.
      if (!following && due + 55 >= remaining()) break;
      fallback = !following;
      extension = remaining() - 55;
      if (following) extension = Math.min(extension, Math.max(due + 60, due < 50 ? 400 : 100));
      if (extension < 50) break;
      domMutated = true;
      continue;
    }
    following = false;
    if (detect && due === null) {
      if (remaining() <= 110) break;
      detect = false;
      fallback = true;
      extension = remaining() - 55;
      domMutated = true;
      continue;
    }
    // When the browser recorder is unavailable, keep the bounded fallback.
    if (detect && sample && (sample.gap || sample.possible)) {
      detect = false;
      // Include time already spent on rendering, requests and busy signals.
      // Keep at least 400 ms for a callback queued by a late response.
      extension = Math.max(400, Math.ceil(800 - (performance.now() - started)));
      // An unused library can mention postTask. Do not spend the entire
      // deadline on that hint after a slow reply. Reserve two more frames
      // and the usual quiet check, even when the extension no longer fits.
      flexible = !sample.gap;
      domMutated = true;
      continue;
    }
    // A follow-up fetch can start AND finish within one observation.
    // Acknowledge only a full quiet window after the final response.
    if (seq() === observed && !opts.getInflightRequests?.()) {
      return { ...result(true), observedRequestSeq: observed };
    }
    // A request starting during the extension may itself schedule a
    // delayed write. Keep a bounded tail after its reply, within the
    // original budget. A burst cannot reset the deadline.
    if (extension) {
      const reply = group.lastReply?.();
      const elapsed = reply && reply >= started ? performance.now() - reply : 0;
      extension = Math.max(0, Math.ceil(400 - elapsed));
      flexible = true;
    }
  }
  return result(false);
}
