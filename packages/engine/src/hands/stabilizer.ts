/**
 * CYCLADE HANDS — Stabilisateur Physique Post-Action (DOM + Shadow DOM + Réseau).
 *
 * Attend proprement la convergence réelle après une action (debounce SPA, navigation,
 * requêtes XHR/Fetch en vol, indicateurs `aria-busy` / `progressbar`) sans délais
 * aveugles excessifs.
 */

import { sleep, type CdpSession } from '@cyclade/cdp-core';
import type { Cyclade1Causal8 } from '../brain/cyclade1';

export type SettleMode = 'navigation' | 'action' | 'input';

export interface SettleOptions {
  mode: SettleMode;
  /** Conséquence causale prédite par `Cyclade-1` (`causal8`) pour adapter la fenêtre d'attente. */
  predictedCausal?: Cyclade1Causal8;
  getInflightRequests?: () => number;
  quietMs?: number;
  maxMs?: number;
}

export interface SettleResult {
  domMutated: boolean;
  networkSettled: boolean;
  elapsedMs: number;
}

export async function waitForDocumentReady(cdp: CdpSession, maxMs = 2200): Promise<void> {
  const deadline = Date.now() + maxMs;
  let lastUrl = '';
  let stable = 0;
  while (Date.now() < deadline) {
    const rem = Math.max(300, Math.min(1500, deadline - Date.now()));
    const r = (await cdp
      .send(
        'Runtime.evaluate',
        {
          expression: '[document.readyState, (document.title || "").trim().length, location.href]',
          returnByValue: true,
        },
        rem,
      )
      .catch(() => null)) as { result?: { value?: [string, number, string] } } | null;
    const val = r?.result?.value;
    if (Array.isArray(val)) {
      const [readyState, titleLen, href] = val;
      if (readyState === 'complete' && (titleLen > 0 || Date.now() + 600 > deadline)) {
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
    await sleep(90);
  }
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
          const b = document.querySelector('[aria-busy="true"], [role="progressbar"]');
          const vis = Boolean(b && b.getBoundingClientRect().width > 2 && getComputedStyle(b).display !== 'none');
          const txt = (document.body?.innerText || '').slice(0, 3000);
          const hint = /(?:^|\\n)\\s*(?:computing|calculating|loading|chargement|en cours)\\.{0,3}\\s*(?:$|\\n)/i.test(txt);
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

const FAST_IN_PAGE_CAUSAL = new Set<Cyclade1Causal8>([
  'NO_EFFECT',
  'MUTATE_IN_PAGE',
  'OPEN_OVERLAY',
  'DISMISS_OVERLAY',
  'UNLOCKS_CONTROLS',
  'REVEALS_FIELDS',
]);

export async function settleAfterAction(
  cdp: CdpSession,
  opts: SettleOptions,
): Promise<SettleResult> {
  const t0 = Date.now();
  const inflight = () => opts.getInflightRequests?.() ?? 0;
  const isNavCausal = opts.predictedCausal === 'NAVIGATE' || opts.predictedCausal === 'COMMIT_ACTION';
  const isFastInPage =
    opts.mode === 'input' ||
    (opts.mode === 'action' && opts.predictedCausal !== undefined && FAST_IN_PAGE_CAUSAL.has(opts.predictedCausal));

  const listenMs =
    opts.mode === 'navigation'
      ? 180
      : isNavCausal
        ? 140
        : isFastInPage
          ? (opts.mode === 'input' ? 50 : 60)
          : 85;
  const quietMs =
    opts.quietMs ??
    (opts.mode === 'navigation' ? 110 : isNavCausal ? 95 : isFastInPage ? 45 : 60);
  const defaultMax =
    opts.mode === 'navigation' ? 2400 : isNavCausal ? 1500 : isFastInPage ? 650 : 950;
  const maxMs = Math.min(opts.maxMs ?? defaultMax, opts.mode === 'navigation' ? 2800 : 1800);
  const hardDomMs = Math.min(maxMs, isFastInPage ? 420 : opts.mode === 'navigation' ? 1600 : 900);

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

  // Attendre les requêtes applicatives en vol restantes dans le budget temps (polling fin 35 ms)
  const netBudgetMs = opts.mode === 'input' ? Math.min(Math.max(maxMs, 900), 950) : maxMs;
  let waitedForNet = false;
  while (Date.now() - t0 < netBudgetMs && inflight() > 0) {
    waitedForNet = true;
    await sleep(35);
  }

  // Si un appel XHR/Fetch vient de se terminer, accorder une courte fenêtre post-réseau
  // (`rAF + quietMs=45ms`) afin que le framework SPA peigne le DOM hydraté avant `observe()`.
  let postNetMutated = false;
  if (waitedForNet && inflight() === 0 && Date.now() - t0 < netBudgetMs + 280) {
    const postExpr = `new Promise((resolve) => {
      let mut = false, done = false, qT = null, lT = null, hT = null;
      const obs = new MutationObserver((recs) => {
        for (const r of recs) {
          const el = r.target && (r.target.nodeType === 1 ? r.target : r.target.parentElement);
          if (el && (el.id === '__cyclade_cursor__' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE')) continue;
          mut = true;
          clearTimeout(lT); clearTimeout(qT);
          qT = setTimeout(fin, 45);
          return;
        }
      });
      const fin = () => { if (done) return; done = true; clearTimeout(qT); clearTimeout(lT); clearTimeout(hT); try { obs.disconnect(); } catch {} resolve(mut); };
      try { obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true }); } catch {}
      requestAnimationFrame(() => { if (!done && !mut) lT = setTimeout(fin, 60); });
      hT = setTimeout(fin, 240);
    })`;
    postNetMutated = Boolean(
      await cdp
        .send('Runtime.evaluate', { expression: postExpr, awaitPromise: true, returnByValue: true }, 600)
        .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
        .catch(() => false),
    );
  }

  return {
    domMutated: domMutated || postNetMutated,
    networkSettled: inflight() === 0,
    elapsedMs: Date.now() - t0,
  };
}
