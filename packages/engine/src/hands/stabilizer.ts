/**
 * CYCLADE HANDS — Stabilisateur Physique Post-Action (DOM + Shadow DOM + Réseau).
 *
 * Attend proprement la convergence réelle après une action (debounce SPA, navigation,
 * requêtes XHR/Fetch en vol, indicateurs `aria-busy` / `progressbar`) sans délais
 * aveugles excessifs.
 */

import { sleep, type CdpSession } from '@cyclade/cdp-core';
import type { Cyclade1Causal8 } from '../brain/cyclade1';
import { settleFieldGroup, type SettleMode, type SettleOptions, type SettleResult } from './field-stabilizer';

export type { SettleMode, SettleOptions, SettleResult };

export async function waitForDocumentReady(cdp: CdpSession, maxMs = 4500): Promise<void> {
  await documentReadiness(cdp, maxMs);
}

/** Return the remaining observation window. Never reuse timing across documents. */
export async function documentReadiness(cdp: CdpSession, maxMs: number, onStableTable?: () => void): Promise<number> {
  const t0 = Date.now();
  const deadline = t0 + maxMs;
  // Keep empty-shell grace short here so Shadow DOM pages (whose content is invisible to `body.innerText`)
  // do not stall `goto()`; true empty CSR shells (`visibleNodes <= 1`) are still handled for up to 2.4s by
  // `waitForFirstContentHydration()` in `browser.ts` after Retina pierces both Open & Closed Shadow DOM.
  const emptyHydrationGraceMs = Math.min(maxMs, 240);
  while (Date.now() < deadline) {
    const epoch = cdp.hardNavEpoch;
    const elapsed = Date.now() - t0;
    const allowInteractivePopulated = elapsed >= 1100;
    const rem = Math.max(300, Math.min(allowInteractivePopulated ? 900 : 1100, deadline - Date.now()));
    const r = (await cdp
      .send(
        'Runtime.evaluate',
        {
          expression: `(async () => {
            // Wait in the renderer. A redirect destroys this context, so a
            // successful pair of samples must refer to the same document.
            if (document.readyState !== 'complete' && !(${allowInteractivePopulated} && document.readyState === 'interactive')) await new Promise(resolve => {
              const finish = () => {
                clearTimeout(timer);
                removeEventListener('load', finish);
                resolve();
              };
              const timer = setTimeout(finish, ${Math.max(1, rem - 150)});
              addEventListener('load', finish);
            });
            const isComplete = document.readyState === 'complete';
            if (!isComplete && !(${allowInteractivePopulated} && document.readyState === 'interactive')) return null;
            const href = location.href;
            let changed = false;
            let painted = false;
            const watch = new MutationObserver(() => { changed = true; });
            watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
            await new Promise(resolve => {
              const timer = setTimeout(resolve, 50);
              requestAnimationFrame(() => requestAnimationFrame(() => {
                painted = true;
                clearTimeout(timer);
                resolve();
              }));
            });
            watch.disconnect();
            if (location.href !== href || (!isComplete && document.readyState !== 'interactive' && document.readyState !== 'complete')) return null;
            const content = !!document.querySelector("a,button,input,textarea,select,img,h1,h2,h3,main,article,table,canvas,svg,[role=dialog],[role=button]") ||
              !!document.body?.innerText.trim() || Array.from(document.querySelectorAll('*')).slice(0,64).some(e=>e.shadowRoot?.childNodes.length);
            const nav = performance.getEntriesByType('navigation')[0];
            const age = nav?.domContentLoadedEventEnd ? performance.now() - nav.domContentLoadedEventEnd : 0;
            const dynamic = !!document.querySelector('script,iframe,frame,object,embed,[onload],meta[http-equiv="refresh" i]');
            const populated = document.links.length >= 4 &&
              !!document.querySelector('main,article,h1,[role="main"],nav') &&
              !document.querySelector('[aria-busy="true"],[data-loading="true"],[role="progressbar"],body[onload],meta[http-equiv="refresh" i]') &&
              (document.body?.innerText.trim().length || 0) >= 240;
            if (!isComplete && !populated) return null;
            const stable = painted && !changed && !document.querySelector('iframe,frame,object,embed') &&
              document.fonts?.status !== 'loading' && !document.getAnimations?.().some(a =>
                a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().activeDuration));
            const table = ${!!onStableTable} && dynamic && !populated && stable &&
              !!document.querySelector('table,[role=grid],[role=table]');
            return { content, dynamic, age, href, populated, stable, table };
          })()`,
          awaitPromise: true,
          returnByValue: true,
        },
        rem,
      )
      .catch(() => null)) as { result?: { value?: {
        content: boolean; dynamic: boolean; age: number; href: string; populated: boolean; stable: boolean; table: boolean;
      } } } | null;
    const val = r?.result?.value;
    if (val && (epoch === cdp.hardNavEpoch || (val.href && val.href === cdp.lastUrl))) {
      if (val.content === true) {
        if (val.dynamic === false || val.populated === true) return val.stable === true ? 0 : 40;
        if (val.table === true) onStableTable?.();
        // Loading late assets can already cover the initial hydration window.
        // A real mutation still starts the full DOM quiet timer below.
        return Math.max(75, 210 - Math.min(135, Math.max(0, Number(val.age) || 0)));
      }
      if (Date.now() - t0 >= emptyHydrationGraceMs) return 180;
    }
    await sleep(20);
  }
  return 180;
}

const SHADOW_ROOTS_SNIPPET = `(() => {
  const roots = [document];
  try {
    const queue = [document];
    for (let q = 0; q < queue.length && roots.length < 16; q++) {
      const all = queue[q].querySelectorAll('*');
      for (let i = 0; i < all.length && roots.length < 16; i++) {
        const sr = all[i].shadowRoot;
        if (sr) { roots.push(sr); queue.push(sr); }
      }
    }
  } catch {}
  return roots;
})()`;

function attachShadowObserversExpr(callbackName: string, observeOptionsJson: string): string {
  return `(() => {
    const obs = [];
    const roots = ${SHADOW_ROOTS_SNIPPET};
    for (const root of roots) {
      const target = root === document ? document.documentElement : root;
      if (!target) continue;
      try {
        const o = new MutationObserver(${callbackName});
        o.observe(target, ${observeOptionsJson});
        obs.push(o);
      } catch {}
    }
    return {
      roots,
      disconnect: () => { for (const o of obs) { try { o.disconnect(); } catch {} } },
    };
  })()`;
}

export interface OverlayAnimationOptions {
  maxMs?: number;
  maxDurationMs?: number;
  includeSticky?: boolean;
  postSettleMs?: number;
}

/**
 * Unified Shadow-aware CSS animation/transition waiter for fixed/dialog/modal overlays.
 * Traverses `document` and up to 15 open `shadowRoot`s. Returns `true` only when a running
 * finite overlay animation was actually detected and awaited (< 5ms on static pages).
 */
export async function waitForOverlayAnimations(
  cdp: CdpSession,
  opts: OverlayAnimationOptions = {},
): Promise<boolean> {
  const cap = Math.max(80, Math.min(1300, opts.maxMs ?? 550));
  const maxDur = Math.max(200, opts.maxDurationMs ?? 1200);
  const includeSticky = Boolean(opts.includeSticky);
  const postSettleMs = Math.max(0, opts.postSettleMs ?? 0);
  const expr = `new Promise((resolve) => {
    try {
      const roots = ${SHADOW_ROOTS_SNIPPET};
      const anims = [];
      for (const root of roots) {
        if (typeof root.getAnimations !== 'function') continue;
        for (const a of root.getAnimations()) {
          if (!a || a.playState !== 'running') continue;
          const timing = a.effect && typeof a.effect.getComputedTiming === 'function' ? a.effect.getComputedTiming() : null;
          if (!timing || !Number.isFinite(timing.activeDuration) || timing.iterations === Infinity) continue;
          const dur = Number(timing.activeDuration || 0);
          if (dur <= 0 || dur > ${maxDur}) continue;
          const tgt = a.effect && a.effect.target;
          if (!tgt || tgt.nodeType !== 1) continue;
          const cs = getComputedStyle(tgt);
          const isOv =
            cs.position === 'fixed' ||
            (${includeSticky} && cs.position === 'sticky') ||
            tgt.getAttribute('role') === 'dialog' ||
            tgt.getAttribute('role') === 'alertdialog' ||
            tgt.getAttribute('aria-modal') === 'true' ||
            Boolean(tgt.closest && tgt.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]'));
          if (!isOv) continue;
          anims.push(a);
        }
      }
      if (anims.length === 0) return resolve(false);
      let done = false;
      const fin = () => { if (!done) { done = true; clearTimeout(t); resolve(true); } };
      const t = setTimeout(fin, ${cap});
      const finish = ${postSettleMs > 0 ? `() => setTimeout(fin, ${postSettleMs})` : 'fin'};
      Promise.allSettled(anims.map((a) => a.finished)).then(finish, finish);
    } catch {
      resolve(false);
    }
  })`;
  return Boolean(
    await cdp
      .send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, cap + 350)
      .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
      .catch(() => false),
  );
}

/**
 * Waits (bounded by `maxMs`) for running CSS exit transitions/animations on overlays/dialogs/drawers
 * so `observe()` does not capture a half-faded CMP banner or closing review drawer.
 */
export async function waitForExitAnimations(cdp: CdpSession, maxMs = 550): Promise<void> {
  await waitForOverlayAnimations(cdp, {
    maxMs: Math.max(80, Math.min(900, maxMs)),
    maxDurationMs: 1200,
    includeSticky: true,
    postSettleMs: 0,
  });
}

/**
 * Waits for first contentful DOM hydration on an empty CSR shell (`<div id="app"></div>` or Shadow DOM host),
 * returning immediately once visible content appears and settles (or when `maxMs` elapses).
 */
export async function waitForFirstContentHydration(
  cdp: CdpSession,
  opts: { getInflightRequests?: () => number; maxMs?: number } = {},
): Promise<boolean> {
  const maxMs = Math.max(100, Math.min(3500, opts.maxMs ?? 2400));
  const t0 = Date.now();
  const deadline = t0 + maxMs;
  const startNavEpoch = cdp.navEpoch;
  const startHardEpoch = cdp.hardNavEpoch;
  let hydrated = false;

  const raceBounded = async <T>(p: Promise<T>, budgetMs: number, fallback: T): Promise<T> => {
    if (budgetMs <= 0) return fallback;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        p.catch(() => fallback),
        new Promise<T>((resolve) => {
          timer = setTimeout(() => resolve(fallback), budgetMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  // Retry across client-side JS redirects / reloads (`location.replace`, `location.reload`,
  // `<meta http-equiv="refresh">`) that destroy a blank stub's execution context mid-wait,
  // strictly bounded by `deadline` (up to 6 hops so chained redirects still probe the landed doc).
  for (let attempt = 0; attempt < 6; attempt++) {
    const rem = deadline - Date.now();
    if (rem <= 60) break;
    const attemptEpoch = cdp.navEpoch;
    const jsTimeout = Math.max(20, rem - 40);
    const expr = `new Promise((resolve) => {
    let done = false;
    const hasContentIn = (root) => {
      if (root === document) {
        if ((document.body?.innerText || '').trim().length >= 16) return true;
      } else {
        let len = 0;
        for (const ch of root.children || []) {
          if (ch.tagName === 'STYLE' || ch.tagName === 'SCRIPT' || ch.tagName === 'LINK') continue;
          len += (ch.innerText || '').trim().length;
          if (len >= 16) return true;
        }
      }
      const els = root.querySelectorAll('a,button,input,textarea,select,h1,h2,h3,main,article,table,img[alt]');
      let vis = 0;
      for (let i = 0; i < els.length && vis < 3; i++) {
        const r = els[i].getBoundingClientRect();
        if (r.width >= 4 && r.height >= 4) vis++;
      }
      return vis >= 2;
    };
    const hasContent = () => ${SHADOW_ROOTS_SNIPPET}.some(hasContentIn);
    if (hasContent()) return resolve(true);
    let qTimer = null;
    const fin = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(qTimer);
      clearTimeout(hTimer);
      watcher.disconnect();
      resolve(ok);
    };
    const onMut = () => {
      if (hasContent()) {
        clearTimeout(qTimer);
        qTimer = setTimeout(() => fin(true), 90);
      }
    };
    const watcher = ${attachShadowObserversExpr('onMut', '{ childList: true, subtree: true, characterData: true, attributes: true }')};
    const hTimer = setTimeout(() => fin(hasContent()), ${jsTimeout});
  })`;
    let evalFailed = false;
    const evalPromise = cdp
      .send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, Math.max(1, rem))
      .then((r) => Boolean((r as { result?: { value?: boolean } })?.result?.value))
      .catch(() => {
        evalFailed = true;
        return false;
      });
    const res = await raceBounded(evalPromise, Math.max(1, deadline - Date.now()), false);
    if (res) {
      hydrated = true;
      break;
    }
    const loading = Boolean(cdp.transport?.isLoadingMainFrame?.());
    const navigated = cdp.navEpoch !== attemptEpoch || cdp.hardNavEpoch !== startHardEpoch || loading;
    if (!evalFailed && !navigated) break;
    const remAfter = deadline - Date.now();
    if (remAfter <= 120 || attempt >= 5) break;
    // Wait for the redirected document to settle strictly within remaining budget before re-evaluating.
    const readBudget = Math.min(remAfter - 60, 1800);
    await raceBounded(documentReadiness(cdp, readBudget), readBudget, 0);
  }

  if (
    !hydrated &&
    (cdp.navEpoch !== startNavEpoch ||
      cdp.hardNavEpoch !== startHardEpoch ||
      Boolean(cdp.transport?.isLoadingMainFrame?.()))
  ) {
    hydrated = true;
  }
  const inflight = () => opts.getInflightRequests?.() ?? 0;
  while (inflight() > 0) {
    const remDrain = deadline - Date.now();
    if (remDrain <= 0) break;
    await sleep(Math.min(35, remDrain));
  }
  return hydrated;
}

export async function waitWhileBusy(cdp: CdpSession, maxMs = 3500): Promise<void> {
  const deadline = Date.now() + maxMs;
  let sawBusy = false;
  let prevSig = -1;
  let stable = 0;
  while (Date.now() < deadline) {
    const rem = Math.max(400, Math.min(1800, deadline - Date.now()));
    const r = (await cdp
      .send(
        'Runtime.evaluate',
        {
          expression: `(() => {
          const vis = [...document.querySelectorAll('[aria-busy="true"], [role="progressbar"], .turbo-progress-bar')].some(b => {
            const r = b.getBoundingClientRect();
            if (r.width <= 2 || r.height <= 0 || getComputedStyle(b).visibility !== 'visible') return false;
            if (b.getAttribute('aria-busy') === 'true') return true;
            const value = b.getAttribute('aria-valuenow');
            const max = Number(b.getAttribute('aria-valuemax') || 100);
            return !value || !(Number(value) >= max && max > 0);
          });
          const txt = (document.body?.innerText || '').slice(0, 3000);
          const hint = /(?:^|\\n)[ \\t]*(?:computing|calculating|loading|chargement|en cours|fetching)(?: [a-zA-Z0-9_-]{1,20}){0,3}\\.{0,3}[ \\t]*(?:$|\\n)/i.test(txt);
          return { busy: vis || hint, sig: txt.length + document.querySelectorAll('img[alt]').length * 1000 };
        })()`,
          returnByValue: true,
        },
        rem,
      )
      .catch(() => null)) as { result?: { value?: { busy?: boolean; sig?: number } } } | null;
    const busy = Boolean(r?.result?.value?.busy);
    const sig = Number(r?.result?.value?.sig ?? 0);
    if (busy) {
      sawBusy = true;
      stable = 0;
      prevSig = sig;
      await sleep(100);
      continue;
    }
    if (!sawBusy) return;
    if (sig === prevSig) {
      stable++;
      if (stable >= 2) return;
    } else {
      stable = 0;
      prevSig = sig;
    }
    await sleep(100);
  }
}

/**
 * Waits (bounded by `maxMs`) for a newly triggered modal/search-palette/dialog overlay to finish
 * mounting its interactive controls (input/combobox/buttons) across light & open Shadow DOM.
 * Exits immediately when an interactive control inside an open dialog or focused input is already visible.
 */
export async function waitForOverlayContentMount(cdp: CdpSession, maxMs = 480): Promise<boolean> {
  const cap = Math.max(120, Math.min(900, maxMs));
  const expr = `new Promise((resolve) => {
    const isVis = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 8 && r.height >= 8;
    };
    const activeDeep = () => {
      let cur = document.activeElement;
      while (cur && cur.shadowRoot && cur.shadowRoot.activeElement) cur = cur.shadowRoot.activeElement;
      return cur;
    };
    const hasMountedOverlayCtrl = () => {
      const ae = activeDeep();
      if (ae && ae !== document.body && ae !== document.documentElement && isVis(ae)) {
        const t = ae.tagName;
        const ra = (ae.getAttribute('role') || '').toLowerCase();
        if (t === 'INPUT' || t === 'TEXTAREA' || ra === 'combobox' || ra === 'searchbox' || ra === 'textbox') {
          return true;
        }
      }
      for (const root of ${SHADOW_ROOTS_SNIPPET}) {
        const overlays = root.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [data-portal-root], .Overlay, [role="listbox"], [role="menu"]');
        for (const ov of overlays) {
          if (!isVis(ov)) continue;
          const ctrls = ov.querySelectorAll('input:not([type="hidden"]), textarea, select, button, a[href], [role="combobox"], [role="textbox"], [role="searchbox"], [role="option"], [role="button"], [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]');
          for (const c of ctrls) {
            if (isVis(c)) return true;
          }
        }
      }
      return false;
    };
    if (hasMountedOverlayCtrl()) return resolve(true);
    let done = false;
    let qT = null;
    const fin = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(qT);
      clearTimeout(hT);
      watcher.disconnect();
      resolve(ok);
    };
    const onMut = () => {
      if (hasMountedOverlayCtrl()) {
        clearTimeout(qT);
        qT = setTimeout(() => fin(true), 60);
      }
    };
    const watcher = ${attachShadowObserversExpr('onMut', "{ childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden', 'style', 'class', 'aria-hidden', 'aria-expanded', 'data-state'] }")};
    const hT = setTimeout(() => fin(hasMountedOverlayCtrl()), ${cap});
  })`;
  return Boolean(
    await cdp
      .send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, cap + 350)
      .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
      .catch(() => false),
  );
}

/**
 * Waits (bounded by `maxMs`) for a finite CSS entrance animation/transition on a fixed/dialog
 * overlay (e.g. cookie consent banner sliding up into the viewport) to complete so its CTA
 * buttons land inside the visible viewport on the initial observation.
 */
export async function waitForOverlayAnimationSettle(cdp: CdpSession, maxMs = 1100): Promise<boolean> {
  return waitForOverlayAnimations(cdp, {
    maxMs: Math.max(120, Math.min(1300, maxMs)),
    maxDurationMs: 2500,
    includeSticky: false,
    postSettleMs: 40,
  });
}

/**
 * Waits (bounded by `maxMs`) for an async React/Turbo/SPA transition to finish hydrating `<main>`
 * (or swapping a stale `document.title` after `history.back()`). Exits in < 5ms on already-hydrated pages.
 */
export async function waitForSpaMainContentReady(
  cdp: CdpSession,
  opts: {
    getInflightRequests?: () => number;
    previousTitle?: string;
    urlPathChanged?: boolean;
    /** A local selection may leave just the collapsed picker in a short main. */
    optionSelected?: boolean;
    /** A same-page dialog action inside an open shadow tree may leave only an output. */
    shadowDialog?: boolean;
    /** A same-page button outside a dialog may bring up a native modal in a shadow main. */
    shadowOpener?: boolean;
    maxMs?: number;
  } = {},
): Promise<boolean> {
  const maxMs = Math.max(300, Math.min(3_200, opts.maxMs ?? 2_200));
  const deadline = Date.now() + maxMs;
  const inflight = () => opts.getInflightRequests?.() ?? 0;
  const prevTitle = (opts.previousTitle || '').trim();
  const urlPathChanged = Boolean(opts.urlPathChanged);
  let waited = false;

  while (Date.now() < deadline) {
    const rem = Math.max(300, Math.min(1_000, deadline - Date.now()));
    const r = (await cdp
      .send(
        'Runtime.evaluate',
        {
          expression: `(() => {
            const busyEl = document.querySelector('[aria-busy="true"], [role="progressbar"], .turbo-progress-bar, [data-loading="true"]');
            const isBusy = Boolean(busyEl && busyEl.getBoundingClientRect().width > 2 && getComputedStyle(busyEl).display !== 'none');
            const mainEl = document.querySelector('main, [role="main"]');
            let mainEmpty = false, collapsedPicker = false, shadowResult = false, modalReady = false;
            if (mainEl) {
              const mr = mainEl.getBoundingClientRect();
              const mainVis = getComputedStyle(mainEl).display !== 'none' && mr.width > 10;
              if (mainVis) {
                const mTxt = (mainEl.innerText || '').trim();
                const mBusy = /(?:^|\\n)[ \\t]*(?:loading|chargement|fetching)(?: [a-zA-Z0-9_-]{1,20}){0,3}\\.{0,3}[ \\t]*(?:$|\\n)/i.test(mTxt.slice(0, 300));
                if (mBusy) {
                  mainEmpty = true;
                } else if (mTxt.length < 24) {
                  const ctrls = mainEl.querySelectorAll('a, button, input, textarea, select, table, article, h1, h2, h3');
                  let visCtrls = 0;
                  for (let i = 0; i < ctrls.length && visCtrls < 2; i++) {
                    const cr = ctrls[i].getBoundingClientRect();
                    if (cr.width < 4 || cr.height < 4) continue;
                    visCtrls++;
                    if (ctrls[i].matches('button[aria-expanded="false"],input[role="combobox"][aria-expanded="false"]') &&
                        getComputedStyle(ctrls[i]).visibility === 'visible') collapsedPicker = true;
                  }
                  if (visCtrls < 2) mainEmpty = true;
                  // Host innerText and light DOM queries can both miss the entire result.
                  // This only ends the hydration wait. The result still needs an observation.
                  const root = ${Boolean(opts.shadowDialog || opts.shadowOpener)} && mainEmpty && mainEl.shadowRoot;
                  if (root) {
                    const shown = el => {
                      const r = el.getBoundingClientRect();
                      return r.width > 2 && r.height > 2 && r.right > 0 && r.bottom > 0 &&
                        r.top < innerHeight && r.left < innerWidth &&
                        el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true });
                    };
                    const busy = '[aria-busy="true"], [role="progressbar"], .turbo-progress-bar, [data-loading="true"]';
                    const result = ${Boolean(opts.shadowDialog)} && root.querySelector('output, [role="status"]');
                    const blockers = 'dialog, [role="dialog"], [role="alertdialog"], ' + busy;
                    if (result && shown(result) && !Array.from(root.querySelectorAll(blockers)).some(shown)) {
                      const text = (result.innerText || '').trim();
                      shadowResult = !!text && !/^(?:loading|chargement|fetching)\\b/i.test(text);
                    }
                    // A backdrop or an unfocused shell is not evidence that the choices mounted.
                    const focus = ${Boolean(opts.shadowOpener)} && document.activeElement === mainEl && root.activeElement;
                    const modal = focus && focus.closest('dialog:modal');
                    if (modal && shown(modal) && shown(focus) &&
                        !Array.from(root.querySelectorAll('progress, ' + busy)).some(shown)) {
                      const heading = modal.querySelector('h1,h2,h3,[role="heading"]');
                      const choices = Array.from(modal.querySelectorAll('button:enabled'))
                        .filter(el => !el.closest('[inert],[aria-disabled="true"],[aria-hidden="true"]') &&
                          el.innerText.trim() && shown(el));
                      modalReady = !!heading && shown(heading) && !!heading.innerText.trim() &&
                        choices.length >= 2 && choices.includes(focus);
                    }
                  }
                }
              }
            }
            const title = (document.title || '').trim();
            return { isBusy, mainEmpty, title, collapsedPicker, shadowResult, modalReady };
          })()`,
          returnByValue: true,
        },
        rem,
      )
      .catch(() => null)) as { result?: { value?: {
        isBusy?: boolean; mainEmpty?: boolean; title?: string; collapsedPicker?: boolean; shadowResult?: boolean; modalReady?: boolean;
      } } } | null;

    const st = r?.result?.value;
    if (!st) break;
    const netPending = inflight() > 0;
    const staleTitleAfterPathChange =
      urlPathChanged && Boolean(prevTitle) && st.title === prevTitle && (netPending || !waited);
    const selectionComplete = opts.optionSelected && !urlPathChanged && !netPending &&
      st.collapsedPicker && st.title === prevTitle;
    const dialogSettled = !urlPathChanged && !netPending && (
      (opts.shadowDialog && st.shadowResult) || (opts.shadowOpener && st.modalReady && st.title === prevTitle)
    );
    if (!st.isBusy && (!st.mainEmpty || selectionComplete || dialogSettled) && !staleTitleAfterPathChange && (!waited || !netPending)) {
      return waited;
    }
    waited = true;
    await sleep(90);
  }
  return waited;
}

const FAST_IN_PAGE_CAUSAL = new Set<Cyclade1Causal8>([
  'NO_EFFECT',
  'MUTATE_IN_PAGE',
  'UNLOCKS_CONTROLS',
  'REVEALS_FIELDS',
]);

export async function settleAfterAction(
  cdp: CdpSession,
  opts: SettleOptions,
): Promise<SettleResult> {
  if (opts.mode === 'input' && opts.fieldGroup) return settleFieldGroup(cdp, opts, opts.fieldGroup);
  const t0 = Date.now();
  const inflight = () => opts.getInflightRequests?.() ?? 0;
  const appSeqNow = () => opts.getAppRequestSeq?.() ?? 0;
  const seqBefore = opts.appRequestSeqBefore ?? appSeqNow();
  if (opts.mode === 'navigation' && opts.documentListenMs === 0 && !inflight() &&
      !opts.watchExitAnimations && !opts.watchOverlayMount && opts.quietMs === undefined) {
    // Two actual paint frames with a live mutation observer have already
    // agreed in this document. Never take this path on rAF timeout.
    return { domMutated: false, networkSettled: true, elapsedMs: Date.now() - t0 };
  }
  const changedDocument = () => opts.untilDocumentChange !== undefined && cdp.hardNavEpoch !== opts.untilDocumentChange;
  const handedOff = (): SettleResult => ({ domMutated: true, networkSettled: false, elapsedMs: Date.now() - t0 });
  if (changedDocument()) return handedOff();
  const isDismissCausal = opts.predictedCausal === 'DISMISS_OVERLAY' || Boolean(opts.watchExitAnimations);
  const isOverlayOpen = opts.predictedCausal === 'OPEN_OVERLAY' || Boolean(opts.watchOverlayMount);
  const isCommitControl = opts.mode === 'commit_control';
  const isNavCausal = opts.predictedCausal === 'NAVIGATE' || opts.predictedCausal === 'COMMIT_ACTION';
  const isFastInPage =
    opts.mode === 'input' ||
    (opts.mode === 'action' && !isDismissCausal && !isOverlayOpen && opts.predictedCausal !== undefined && FAST_IN_PAGE_CAUSAL.has(opts.predictedCausal));

  const listenMs = Math.max(
    opts.minListenMs ?? 0,
    opts.mode === 'navigation'
      ? (opts.documentListenMs ?? 130)
      : isCommitControl
        ? 190
        : isOverlayOpen
          ? 140
          : isDismissCausal
            ? 100
            : isNavCausal
              ? 140
              : isFastInPage
                ? (opts.mode === 'input' ? 40 : 50)
                : 65,
  );
  const quietMs =
    opts.quietMs ??
    (opts.mode === 'navigation'
      ? 85
      : isCommitControl
        ? 70
        : isOverlayOpen
          ? 65
          : isDismissCausal
            ? 60
            : isNavCausal
              ? 75
              : isFastInPage
                ? 40
                : 50);
  const defaultMax =
    opts.mode === 'navigation'
      ? 2600
      : isCommitControl
        ? 2400
        : isOverlayOpen
          ? 1200
          : isDismissCausal
            ? 1400
            : isNavCausal
              ? 1500
              : isFastInPage
                ? 650
                : 950;
  const maxMs = Math.min(
    opts.maxMs ?? defaultMax,
    opts.mode === 'navigation' || isCommitControl || isNavCausal ? 3200 : 1800,
  );
  const hardDomMs = Math.min(
    maxMs,
    isFastInPage ? 420 : opts.mode === 'navigation' ? 1600 : isCommitControl ? 700 : isDismissCausal ? 700 : 900,
  );

  const motionBudget = opts.mode === 'action' ? Math.min(maxMs, 1_800) : hardDomMs;
  const expr = `new Promise((resolve) => {
    let mutated = false;
    let done = false;
    let qTimer = null, lTimer = null, hTimer = null, scrollTimer = null;
    let scrollFrame = null;
    let motionTimer = null;
    let motionRoots = [];
    // A backdrop can finish animating before the dialog is even mounted.
    // Listen through that handoff, before the observation consumes the
    // action's temporal context. No extra CDP round trip on a static page.
    const overlayDelay = () => {
      let delay = 0;
      try {
        for (const root of motionRoots) {
          const animations = root.getAnimations ? root.getAnimations() : [];
          for (const a of animations) {
            if (a.playState !== 'running' || !a.effect || !a.playbackRate) continue;
            const el = a.effect.target;
            if (!el || el.nodeType !== 1) continue;
            const end = a.effect.getComputedTiming().endTime;
            if (!Number.isFinite(end) || end <= 0 || end > 1200) continue;
            if (!el.closest('dialog[open],[role="dialog"],[role="alertdialog"],[aria-modal="true"]')) {
              if (getComputedStyle(el).position !== 'fixed') continue;
              const rect = el.getBoundingClientRect();
              if (rect.width < innerWidth * .8 || rect.height < innerHeight * .8) continue;
            }
            if (!a.effect.getKeyframes().some(k => 'opacity' in k || 'transform' in k ||
                'scale' in k || 'translate' in k || 'rotate' in k || 'visibility' in k)) continue;
            const left = (a.playbackRate > 0 ? end - a.currentTime : -a.currentTime) / a.playbackRate;
            if (Number.isFinite(left)) delay = Math.max(delay, left);
          }
        }
      } catch {}
      return delay;
    };
    // Smooth fragment navigation and nested panes keep moving after DOM mutations stop.
    // Wait for a quiet scroll window only when motion is observed, within the action budget.
    const onScroll = () => {
      if (done) return;
      clearTimeout(scrollTimer);
      if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
      scrollFrame = null;
      // On throttled pages two consecutive scroll events can be >95 ms
      // apart. Keep motion pending until a frame confirms the quiet period.
      scrollTimer = setTimeout(() => {
        scrollFrame = requestAnimationFrame(() => {
          scrollFrame = null;
          scrollTimer = null;
          finish();
        });
      }, 95);
    };
    let domQuiet = false;
    const finish = (forced = false) => {
      if (done || (!forced && (!domQuiet || scrollTimer !== null))) return;
      if (!forced && motionRoots.length) {
        if (motionTimer !== null) return;
        const delay = overlayDelay();
        if (delay > 0) {
          motionTimer = setTimeout(() => { motionTimer = null; finish(); }, Math.ceil(delay) + 32);
          return;
        }
      }
      done = true;
      clearTimeout(motionTimer);
      document.removeEventListener('scroll', onScroll, true);
      clearTimeout(scrollTimer);
      if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
      clearTimeout(qTimer); clearTimeout(lTimer); clearTimeout(hTimer);
      watcher.disconnect();
      resolve(mutated);
    };
    const onQuiet = () => { domQuiet = true; finish(); };
    const isNoise = (n) => {
      if (!n) return true;
      const el = n.nodeType === 1 ? n : n.parentElement;
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META' || tag === 'NOSCRIPT';
    };
    // Streaming counters and typing illustrations can update text on every
    // frame. Treat them as animation only after sustained churn in the same
    // leaf, never in controls, live regions, tables or application results.
    const changing = new WeakMap();
    const textAnimation = (r) => {
      if (!${opts.mode === 'navigation'} || r.type === 'attributes') return false;
      const el = r.type === 'characterData' ? r.target.parentElement : r.target;
      if (!el || el.nodeType !== 1 || el.childElementCount || !/^(?:DIV|SPAN)$/.test(el.tagName) ||
          el.closest('a,button,form,label,table,dialog,summary,[role],[tabindex],[contenteditable],[onclick],[aria-live],[aria-busy],[data-loading]')) return false;
      if (r.type === 'childList' && [...r.addedNodes, ...r.removedNodes].some(n => n.nodeType !== 3)) return false;
      const now = performance.now();
      const entry = changing.get(el);
      if (!entry || now - entry.last > 130) {
        changing.set(el, { start: now, last: now, count: 1 });
        return false;
      }
      entry.last = now;
      return ++entry.count >= 6 && now - entry.start > 240;
    };
    const onMut = (recs) => {
      for (const r of recs) {
        if (isNoise(r.target)) continue;
        if (textAnimation(r)) continue;
        if (r.type === 'attributes' && r.attributeName && r.attributeName.startsWith('data-') && r.attributeName !== 'data-state' && r.attributeName !== 'data-open' && r.attributeName !== 'data-active') {
          continue;
        }
        mutated = true;
        domQuiet = false;
        clearTimeout(lTimer);
        clearTimeout(qTimer);
        // A standalone busy indicator clearing is a completion signal.
        // Any accompanying change to content retains the full quiet window.
        const idle = ${opts.mode === 'navigation' && opts.quietMs === undefined} &&
          recs.length === 1 && r.type === 'attributes' && r.attributeName === 'aria-busy' &&
          r.target.getAttribute('aria-busy') !== 'true';
        qTimer = setTimeout(onQuiet, idle ? 60 : ${quietMs});
        return;
      }
    };
    if (${opts.mode === 'action'}) document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    const watcher = ${attachShadowObserversExpr('onMut', '{ childList: true, subtree: true, attributes: true, characterData: true }')};
    if (${opts.mode === 'action'}) motionRoots = watcher.roots;
    // Laisser un cycle rAF complet + fenêtre d'écoute adaptée avant résolution rapide
    requestAnimationFrame(() => {
      if (done) return;
      if (!mutated) lTimer = setTimeout(onQuiet, ${Math.max(24, listenMs - 16)});
    });
    hTimer = setTimeout(() => {
      if (scrollTimer !== null && ${motionBudget - hardDomMs} > 0) hTimer = setTimeout(() => finish(true), ${motionBudget - hardDomMs});
      else if (motionTimer !== null && ${Math.min(motionBudget, 820) - hardDomMs} > 0)
        hTimer = setTimeout(() => finish(true), ${Math.max(0, Math.min(motionBudget, 820) - hardDomMs)});
      else finish(true);
    }, ${hardDomMs});
  })`;

  // On a cross-document click Chromium can queue Runtime.evaluate behind
  // the next navigation. Do not spend the old page's entire quiet window on
  // the new page. This only races a bounded, read-only observer. The caller
  // still verifies the new load, DOM, requests, redirects and busy indicators.
  const observation = cdp
      .send(
        'Runtime.evaluate',
        { expression: expr, awaitPromise: true, returnByValue: true },
        Math.min(motionBudget + 600, 2600),
      )
      .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
      .catch(() => false);
  let unsubscribe: (() => void) | undefined;
  let domMutated: boolean;
  try {
    if (opts.untilDocumentChange === undefined) {
      domMutated = Boolean(await observation);
    } else {
      const replacement = new Promise<boolean>(resolve => {
        unsubscribe = cdp.on('navigation', ({ hard }) => { if (hard) resolve(true); });
        if (changedDocument()) resolve(true);
      });
      domMutated = Boolean(await Promise.race([observation, replacement]));
    }
  } finally {
    unsubscribe?.();
  }

  // For range sliders / filter controls, frameworks frequently debounce async fetches by 100–300ms AFTER
  // pointerup/change (even if draft UI text mutated synchronously). Poll briefly for a debounced app request
  // to start (exiting early as soon as any app request fires) without slowing normal text inputs!
  if (changedDocument()) return handedOff();
  let sawAppRequest = appSeqNow() > seqBefore || inflight() > 0;
  if (isCommitControl && !sawAppRequest) {
    const debounceEnd = Math.min(t0 + 360, t0 + maxMs);
    while (Date.now() < debounceEnd) {
      if (appSeqNow() > seqBefore || inflight() > 0) {
        sawAppRequest = true;
        break;
      }
      await sleep(30);
    }
  }

  // Attendre les requêtes applicatives en vol restantes dans le budget temps (polling fin 35 ms)
  const netBudgetMs = opts.mode === 'input' ? Math.min(Math.max(maxMs, 900), 950) : maxMs;
  let waitedForNet = sawAppRequest;
  while (Date.now() - t0 < netBudgetMs && inflight() > 0) {
    if (changedDocument()) return handedOff();
    waitedForNet = true;
    await sleep(35);
  }
  if (changedDocument()) return handedOff();
  // Catch a chained follow-up fetch (e.g. Next.js RSC -> API) right after the first response finishes
  if (waitedForNet && isCommitControl && inflight() === 0 && Date.now() - t0 < netBudgetMs - 100) {
    await sleep(65);
    while (Date.now() - t0 < netBudgetMs && inflight() > 0) {
      await sleep(35);
    }
  }

  // Si un appel XHR/Fetch vient de se terminer (ou si une fenêtre de commit vient d'en recevoir un),
  // accorder une courte fenêtre post-réseau afin que le framework SPA peigne le DOM hydraté avant `observe()`.
  let postNetMutated = false;
  if (waitedForNet && inflight() === 0 && Date.now() - t0 < netBudgetMs + 420) {
    const postQuiet = isCommitControl ? 70 : 45;
    const postHard = isCommitControl ? 420 : 240;
    const postExpr = `new Promise((resolve) => {
      let mut = false, done = false, qT = null, lT = null, hT = null;
      const fin = () => { if (done) return; done = true; clearTimeout(qT); clearTimeout(lT); clearTimeout(hT); watcher.disconnect(); resolve(mut); };
      const onMut = (recs) => {
        for (const r of recs) {
          const el = r.target && (r.target.nodeType === 1 ? r.target : r.target.parentElement);
          if (el && (el.tagName === 'SCRIPT' || el.tagName === 'STYLE')) continue;
          mut = true;
          clearTimeout(lT); clearTimeout(qT);
          qT = setTimeout(fin, ${postQuiet});
          return;
        }
      };
      const watcher = ${attachShadowObserversExpr('onMut', '{ childList: true, subtree: true, characterData: true, attributes: true }')};
      requestAnimationFrame(() => { if (!done && !mut) lT = setTimeout(fin, ${isCommitControl ? 110 : 60}); });
      hT = setTimeout(fin, ${postHard});
    })`;
    postNetMutated = Boolean(
      await cdp
        .send('Runtime.evaluate', { expression: postExpr, awaitPromise: true, returnByValue: true }, postHard + 350)
        .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
        .catch(() => false),
    );
  }

  if (isDismissCausal) {
    await waitForExitAnimations(cdp, 550);
  }

  return {
    domMutated: domMutated || postNetMutated,
    networkSettled: inflight() === 0,
    elapsedMs: Date.now() - t0,
  };
}
