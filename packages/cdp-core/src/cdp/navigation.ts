import {
  NAV_COMPLETE_GRACE_MS,
  NAV_TIMEOUT_MS,
  OOPIF_PROBE_MS,
  sleep,
  type CdpHost,
} from './types';

async function evaluateCourt(host: CdpHost, expression: string, ms = 1200): Promise<unknown> {
  let minuteur: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      host.evaluate(expression),
      new Promise<undefined>((r) => {
        minuteur = setTimeout(() => r(undefined), ms);
      }),
    ]);
  } finally {
    if (minuteur) clearTimeout(minuteur);
  }
}

export async function navigatePage(host: CdpHost, url: string): Promise<void> {
  host.clearEvidence();
  host.lastUrl = url;
  await host.send('Page.navigate', { url });
  const deadline = Date.now() + NAV_TIMEOUT_MS;
  let reached = '';
  for (;;) {
    if (Date.now() > deadline) {
      throw new Error(`navigate ${url}: le document n'est jamais devenu interactif (réseau bloqué ?)`);
    }
    try {
      const rs = await evaluateCourt(host, 'document.readyState');
      if (rs === 'interactive' || rs === 'complete') {
        reached = String(rs);
        break;
      }
    } catch {
      // contexte détruit pendant la navigation — on réessaie
    }
    await sleep(40);
  }
  if (reached !== 'complete') {
    const graceEnd = Math.min(deadline, Date.now() + NAV_COMPLETE_GRACE_MS);
    while (Date.now() < graceEnd) {
      try {
        if ((await evaluateCourt(host, 'document.readyState')) === 'complete') break;
      } catch {
        /* contexte détruit */
      }
      await sleep(80);
    }
  }
  await waitSettledDom(host, 150, 3000).catch(() => {});
}

export async function waitSettledDom(host: CdpHost, quietMs: number, maxMs: number): Promise<void> {
  const expr =
    `new Promise(r=>{let t;const d=()=>{try{o.disconnect()}catch(e){}r(true)};` +
    `const reset=()=>{clearTimeout(t);t=setTimeout(d,${quietMs})};` +
    `const own=(n)=>n&&((n.id==='__cyclade_cursor__')||(n.closest&&n.closest('#__cyclade_cursor__')));` +
    `const o=new MutationObserver((ms)=>{for(const m of ms){if(!own(m.target)){reset();return;}}});` +
    `o.observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});` +
    `reset();setTimeout(d,${maxMs})})`;
  let minuteur: NodeJS.Timeout | null = null;
  try {
    await Promise.race([
      host.evalAwait(expr),
      new Promise<void>((r) => {
        minuteur = setTimeout(r, maxMs + 600);
      }),
    ]);
  } finally {
    if (minuteur) clearTimeout(minuteur);
  }
}

async function evalInSession(
  host: CdpHost,
  sessionId: string,
  expression: string,
  plafondMs = OOPIF_PROBE_MS,
): Promise<unknown> {
  try {
    const r = (await host.sendTo(sessionId, 'Runtime.evaluate', { expression, returnByValue: true }, plafondMs)) as {
      result?: { value?: unknown };
    };
    return r?.result?.value ?? null;
  } catch {
    return null;
  }
}

export async function mutationEpoch(host: CdpHost): Promise<number> {
  const main = await host.evaluate('window.__cycladeME || 0');
  if (typeof main !== 'number') return -1;
  let sum = main;
  for (const { sessionId } of host.oopifSessions()) {
    const v = await evalInSession(host, sessionId, 'window.__cycladeME || 0');
    if (typeof v === 'number') sum += v;
  }
  return sum;
}

export async function waitForChangeDom(host: CdpHost, maxMs: number): Promise<boolean> {
  const epoch0 = host.navEpoch;
  if (host.oopifSessions().length > 0) {
    const base = await mutationEpoch(host);
    const deadline = Date.now() + maxMs;
    for (;;) {
      if (host.navEpoch !== epoch0) return true;
      const now = await mutationEpoch(host);
      if (now >= 0 && base >= 0 && now !== base) return true;
      if (Date.now() >= deadline) return false;
      await sleep(120);
    }
  }
  const expr =
    `new Promise(r=>{const ours=(t)=>{const qc=document.getElementById('__cyclade_cursor__');return qc&&(t===qc||qc.contains(t))};` +
    `const o=new MutationObserver((muts)=>{for(const m of muts){if(!ours(m.target)){try{o.disconnect()}catch(e){}r(true);return}}});` +
    `o.observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});` +
    `setTimeout(()=>{try{o.disconnect()}catch(e){}r(false)},${maxMs})})`;
  const moved = await host.evalAwait(expr, maxMs + 200).catch(() => null);
  if (host.navEpoch !== epoch0) return true;
  return moved === true;
}
