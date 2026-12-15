/**
 * CYCLADE HANDS — Stabilisateur Physique Post-Action (DOM + Shadow DOM + Réseau).
 *
 * Attend proprement la convergence réelle après une action (debounce SPA, navigation,
 * requêtes XHR/Fetch en vol, indicateurs `aria-busy` / `progressbar`) sans délais
 * aveugles excessifs.
 */

import { sleep, type CdpSession } from '@cyclade/cdp-core';
import type { Cyclade1Causal8 } from '../brain/cyclade1';

export type SettleMode = 'navigation' | 'action' | 'input' | 'commit_control';

export interface SettleOptions {
  mode: SettleMode;
  /** Conséquence causale prédite par `Cyclade-1` (`causal8`) pour adapter la fenêtre d'attente. */
  predictedCausal?: Cyclade1Causal8;
  getInflightRequests?: () => number;
  /** Monotonic counter of XHR/Fetch/Document app requests (for detecting debounced async fetches after slider/filter commits). */
  getAppRequestSeq?: () => number;
  appRequestSeqBefore?: number;
  /** Wait for active CSS exit animations/transitions (e.g. CMP fade-out or review drawer close) before observing. */
  watchExitAnimations?: boolean;
  /** Extend initial listen window for shortcut/overlay-opening actions whose modal mounts asynchronously. */
  watchOverlayMount?: boolean;
  quietMs?: number;
  maxMs?: number;
}

export interface SettleResult {
  domMutated: boolean;
  networkSettled: boolean;
  elapsedMs: number;
}

export async function waitForDocumentReady(cdp: CdpSession, maxMs = 4500): Promise<void> {
  const t0 = Date.now();
  const deadline = t0 + maxMs;
  // Keep empty-shell grace short here so Shadow DOM pages (whose content is invisible to `body.innerText`)
  // do not stall `goto()`; true empty CSR shells (`visibleNodes <= 1`) are still handled for up to 2.4s by
  // `waitForFirstContentHydration()` in `browser.ts` after Retina pierces both Open & Closed Shadow DOM.
  const emptyHydrationGraceMs = Math.min(maxMs, 240);
  let lastUrl = '';
  let stable = 0;
  while (Date.now() < deadline) {
    const rem = Math.max(300, Math.min(1500, deadline - Date.now()));
    const r = (await cdp
      .send(
        'Runtime.evaluate',
        {
          expression: `(() => {
            const hasOpenShadow = Array.from(document.querySelectorAll('*')).slice(0, 64).some((e) => e.shadowRoot && e.shadowRoot.childNodes.length > 0);
            return [document.readyState, (document.title || "").trim().length, location.href, (document.body?.innerText || "").trim().length, document.querySelectorAll("a,button,input,textarea,select,img,h1,h2,h3,main,article,table,canvas,svg,[role=dialog],[role=button]").length + (hasOpenShadow ? 1 : 0)];
          })()`,
          returnByValue: true,
        },
        rem,
      )
      .catch(() => null)) as { result?: { value?: [string, number, string, number, number] } } | null;
    const val = r?.result?.value;
    if (Array.isArray(val)) {
      const [readyState, titleLen, href, bodyTextLen, contentElCount] = val;
      const hasPaintedContent = bodyTextLen > 0 || contentElCount > 0;
      const emptyShellReady = !hasPaintedContent && Date.now() - t0 >= emptyHydrationGraceMs;
      if (readyState === 'complete' && (hasPaintedContent || emptyShellReady) && (titleLen > 0 || hasPaintedContent || emptyShellReady || Date.now() + 600 > deadline)) {
        if (href === lastUrl) {
          stable++;
          if (stable >= 2) return;
        } else {
          lastUrl = href;
          stable = 1;
        }
        await sleep(45);
        continue;
      }
    }
    await sleep(75);
  }
}

/**
 * Waits (bounded by `maxMs`) for running CSS exit transitions/animations on overlays/dialogs/drawers
 * so `observe()` does not capture a half-faded CMP banner or closing review drawer.
 * Exits in < 5ms when no relevant animations are running.
 */
export async function waitForExitAnimations(cdp: CdpSession, maxMs = 550): Promise<void> {
  const cap = Math.max(80, Math.min(900, maxMs));
  const expr = `new Promise((resolve) => {
    try {
      if (typeof document.getAnimations !== 'function') return resolve(false);
      const anims = document.getAnimations().filter((a) => {
        if (!a || a.playState !== 'running') return false;
        const timing = a.effect && typeof a.effect.getComputedTiming === 'function' ? a.effect.getComputedTiming() : null;
        if (!timing || !Number.isFinite(timing.activeDuration) || timing.iterations === Infinity) return false;
        const dur = Number(timing.activeDuration || 0);
        if (dur <= 0 || dur > 1200) return false;
        const target = a.effect && a.effect.target;
        if (!target || target.nodeType !== 1) return false;
        if (target.id === '__cyclade_cursor__') return false;
        const cs = getComputedStyle(target);
        const isOverlayish =
          cs.position === 'fixed' ||
          cs.position === 'sticky' ||
          target.getAttribute('role') === 'dialog' ||
          target.getAttribute('role') === 'alertdialog' ||
          target.getAttribute('aria-modal') === 'true' ||
          Boolean(target.closest && target.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]'));
        return isOverlayish;
      });
      if (anims.length === 0) return resolve(false);
      let done = false;
      const fin = () => { if (!done) { done = true; clearTimeout(t); resolve(true); } };
      const t = setTimeout(fin, ${cap});
      Promise.allSettled(anims.map((a) => a.finished)).then(fin, fin);
    } catch {
      resolve(false);
    }
  })`;
  await cdp
    .send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, cap + 350)
    .catch(() => null);
}

/**
 * Waits for first contentful DOM hydration on an empty CSR shell (`<div id="app"></div>`),
 * returning immediately once visible content appears and settles (or when `maxMs` elapses).
 */
export async function waitForFirstContentHydration(
  cdp: CdpSession,
  opts: { getInflightRequests?: () => number; maxMs?: number } = {},
): Promise<boolean> {
  const maxMs = Math.max(400, Math.min(3500, opts.maxMs ?? 2400));
  const t0 = Date.now();
  const expr = `new Promise((resolve) => {
    let done = false;
    const hasContent = () => {
      const txt = (document.body?.innerText || '').trim();
      if (txt.length >= 16) return true;
      const els = document.querySelectorAll('a,button,input,textarea,select,h1,h2,h3,main,article,table,img[alt]');
      let vis = 0;
      for (let i = 0; i < els.length && vis < 3; i++) {
        const r = els[i].getBoundingClientRect();
        if (r.width >= 4 && r.height >= 4) vis++;
      }
      return vis >= 2;
    };
    if (hasContent()) return resolve(true);
    let qTimer = null;
    const fin = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(qTimer);
      clearTimeout(hTimer);
      try { obs.disconnect(); } catch {}
      resolve(ok);
    };
    const obs = new MutationObserver(() => {
      if (hasContent()) {
        clearTimeout(qTimer);
        qTimer = setTimeout(() => fin(true), 90);
      }
    });
    try { obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true }); } catch {}
    const hTimer = setTimeout(() => fin(hasContent()), ${maxMs});
  })`;
  const hydrated = Boolean(
    await cdp
      .send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, maxMs + 500)
      .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
      .catch(() => false),
  );
  const inflight = () => opts.getInflightRequests?.() ?? 0;
  while (Date.now() - t0 < maxMs + 600 && inflight() > 0) {
    await sleep(35);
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
          const b = document.querySelector('[aria-busy="true"], [role="progressbar"], .turbo-progress-bar');
          const vis = Boolean(b && b.getBoundingClientRect().width > 2 && getComputedStyle(b).display !== 'none');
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
      await sleep(340);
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
    await sleep(300);
  }
}

/**
 * Waits (bounded by `maxMs`) for a newly triggered modal/search-palette/dialog overlay to finish
 * mounting its interactive controls (input/combobox/buttons) instead of returning an empty backdrop.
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
    const hasMountedOverlayCtrl = () => {
      const ae = document.activeElement;
      if (ae && ae !== document.body && ae !== document.documentElement && isVis(ae)) {
        const t = ae.tagName;
        const ra = (ae.getAttribute('role') || '').toLowerCase();
        if (t === 'INPUT' || t === 'TEXTAREA' || ra === 'combobox' || ra === 'searchbox' || ra === 'textbox') {
          return true;
        }
      }
      const overlays = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [data-portal-root], .Overlay, [role="listbox"]');
      for (const ov of overlays) {
        if (!isVis(ov)) continue;
        const ctrls = ov.querySelectorAll('input:not([type="hidden"]), textarea, select, button, a[href], [role="combobox"], [role="textbox"], [role="searchbox"], [role="option"], [role="button"]');
        for (const c of ctrls) {
          if (isVis(c)) return true;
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
      try { obs.disconnect(); } catch {}
      resolve(ok);
    };
    const obs = new MutationObserver(() => {
      if (hasMountedOverlayCtrl()) {
        clearTimeout(qT);
        qT = setTimeout(() => fin(true), 60);
      }
    });
    try { obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden', 'style', 'class', 'aria-hidden', 'aria-expanded', 'data-state'] }); } catch {}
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
 * Waits (bounded by `maxMs`) for an async React/Turbo/SPA transition to finish hydrating `<main>`
 * (or swapping a stale `document.title` after `history.back()`). Exits in < 5ms on already-hydrated pages.
 */
export async function waitForSpaMainContentReady(
  cdp: CdpSession,
  opts: {
    getInflightRequests?: () => number;
    previousTitle?: string;
    urlPathChanged?: boolean;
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
            let mainEmpty = false;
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
                    if (cr.width >= 4 && cr.height >= 4) visCtrls++;
                  }
                  if (visCtrls < 2) mainEmpty = true;
                }
              }
            }
            const title = (document.title || '').trim();
            return { isBusy, mainEmpty, title };
          })()`,
          returnByValue: true,
        },
        rem,
      )
      .catch(() => null)) as { result?: { value?: { isBusy?: boolean; mainEmpty?: boolean; title?: string } } } | null;

    const st = r?.result?.value;
    if (!st) break;
    const netPending = inflight() > 0;
    const staleTitleAfterPathChange =
      urlPathChanged && Boolean(prevTitle) && st.title === prevTitle && (netPending || !waited);
    if (!st.isBusy && !st.mainEmpty && !staleTitleAfterPathChange && (!waited || !netPending)) {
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
  const t0 = Date.now();
  const inflight = () => opts.getInflightRequests?.() ?? 0;
  const appSeqNow = () => opts.getAppRequestSeq?.() ?? 0;
  const seqBefore = opts.appRequestSeqBefore ?? appSeqNow();
  const isDismissCausal = opts.predictedCausal === 'DISMISS_OVERLAY' || Boolean(opts.watchExitAnimations);
  const isOverlayOpen = opts.predictedCausal === 'OPEN_OVERLAY' || Boolean(opts.watchOverlayMount);
  const isCommitControl = opts.mode === 'commit_control';
  const isNavCausal = opts.predictedCausal === 'NAVIGATE' || opts.predictedCausal === 'COMMIT_ACTION';
  const isFastInPage =
    opts.mode === 'input' ||
    (opts.mode === 'action' && !isDismissCausal && !isOverlayOpen && opts.predictedCausal !== undefined && FAST_IN_PAGE_CAUSAL.has(opts.predictedCausal));

  const listenMs =
    opts.mode === 'navigation'
      ? 180
      : isCommitControl
        ? 220
        : isOverlayOpen
          ? 160
          : isDismissCausal
            ? 140
            : isNavCausal
              ? 140
              : isFastInPage
                ? (opts.mode === 'input' ? 50 : 60)
                : 85;
  const quietMs =
    opts.quietMs ??
    (opts.mode === 'navigation'
      ? 110
      : isCommitControl
        ? 75
        : isOverlayOpen
          ? 70
          : isDismissCausal
            ? 70
            : isNavCausal
              ? 95
              : isFastInPage
                ? 45
                : 60);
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

  const expr = `new Promise((resolve) => {
    let mutated = false;
    let done = false;
    let qTimer = null, lTimer = null, hTimer = null;
    const obs = [];
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(qTimer); clearTimeout(lTimer); clearTimeout(hTimer);
      for (const o of obs) { try { o.disconnect(); } catch {} }
      resolve(mutated);
    };
    const isNoise = (n) => {
      if (!n) return true;
      const el = n.nodeType === 1 ? n : n.parentElement;
      if (!el) return false;
      if (el.id === '__cyclade_cursor__' || (el.closest && el.closest('#__cyclade_cursor__'))) return true;
      const tag = el.tagName;
      return tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META' || tag === 'NOSCRIPT';
    };
    const onMut = (recs) => {
      for (const r of recs) {
        if (isNoise(r.target)) continue;
        if (r.type === 'attributes' && r.attributeName && r.attributeName.startsWith('data-') && r.attributeName !== 'data-state' && r.attributeName !== 'data-open' && r.attributeName !== 'data-active') {
          continue;
        }
        mutated = true;
        clearTimeout(lTimer);
        clearTimeout(qTimer);
        qTimer = setTimeout(finish, ${quietMs});
        return;
      }
    };
    const attach = (root) => {
      if (!root) return;
      try {
        const o = new MutationObserver(onMut);
        o.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
        obs.push(o);
      } catch {}
    };
    attach(document.documentElement);
    try {
      const all = document.querySelectorAll('*');
      for (let i = 0; i < all.length && obs.length < 16; i++) {
        if (all[i].shadowRoot) attach(all[i].shadowRoot);
      }
    } catch {}
    // Laisser un cycle rAF complet + fenêtre d'écoute adaptée avant résolution rapide
    requestAnimationFrame(() => {
      if (done) return;
      if (!mutated) lTimer = setTimeout(finish, ${Math.max(24, listenMs - 16)});
    });
    hTimer = setTimeout(finish, ${hardDomMs});
  })`;

  const domMutated = Boolean(
    await cdp
      .send(
        'Runtime.evaluate',
        { expression: expr, awaitPromise: true, returnByValue: true },
        Math.min(hardDomMs + 600, 2600),
      )
      .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
      .catch(() => false),
  );

  // For range sliders / filter controls, frameworks frequently debounce async fetches by 100–300ms AFTER
  // pointerup/change (even if draft UI text mutated synchronously). Poll briefly for a debounced app request
  // to start (exiting early as soon as any app request fires) without slowing normal text inputs!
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
    waitedForNet = true;
    await sleep(35);
  }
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
      const obs = new MutationObserver((recs) => {
        for (const r of recs) {
          const el = r.target && (r.target.nodeType === 1 ? r.target : r.target.parentElement);
          if (el && (el.id === '__cyclade_cursor__' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE')) continue;
          mut = true;
          clearTimeout(lT); clearTimeout(qT);
          qT = setTimeout(fin, ${postQuiet});
          return;
        }
      });
      const fin = () => { if (done) return; done = true; clearTimeout(qT); clearTimeout(lT); clearTimeout(hT); try { obs.disconnect(); } catch {} resolve(mut); };
      try { obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true }); } catch {}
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
