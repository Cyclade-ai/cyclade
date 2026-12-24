import { sleep, type CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { performScroll } from '../hands/hands';
import { isOneTimeCode, normalizeLabel } from '../labels';
import { visibleCodeLines } from '../lens/code-lines';
import { projectWorldTo1D, redactTaintedText, type Cyclade1DView } from '../lens/project1d';
import type { PagePdfManager } from '../pdf/pdf-cdp-fetch';
import type { ObserveOptions, PageActionOutcome } from './types';

export interface FindInPageHost {
  readonly opts?: { allowInvisibleOcr?: boolean };
  cdp: CdpSession;
  lastView: Cyclade1DView | null;
  pdfManager?: PagePdfManager;
  taintedSecrets: ReadonlySet<string>;
  taintedBackendIds: ReadonlySet<number>;
  guardPolicy: (action: string, target?: string, value?: unknown) => Promise<void>;
  ensureWorld: () => Promise<CycladeWorld>;
  observe: (projOpts?: ObserveOptions) => Promise<{ world: CycladeWorld; view1d: Cyclade1DView }>;
  notifyDone: (action: string, t0: number, ok: boolean, target?: string) => void;
}

export type FindInPageResult = PageActionOutcome & {
  query: string;
  totalMatches: number;
  currentMatch: number;
  matches: Array<{ y: number; text: string; page?: number }>;
  occludedByOverlay?: boolean;
  occludedCount?: number;
  lowOpacityBelowFold?: number;
};

/**
 * Recherche `Cmd+F` native sur les atomes optiquement visibles du `CycladeWorld` (0 fuite prompt-injection).
 * Saute directement à l'occurrence demandée (1-indexed) et retourne la vue `Cyclade-1D` fraîche + liste des `[y=...]`.
 */
export async function executeFindInPage(
  host: FindInPageHost,
  query: string,
  occurrence = 1,
): Promise<FindInPageResult> {
  const t0 = Date.now();
  const q = String(query ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  await host.guardPolicy('find', q);
  const world = await host.ensureWorld();
  if (!q) {
    const obs = await host.observe();
    return { ok: false, query: q, totalMatches: 0, currentMatch: 0, matches: [], ...obs };
  }

  // Native PDF search (main-frame PDF + embedded fallback): searches up to 200 Anti-IPI-filtered pages
  // and jumps straight to the requested occurrence's page.
  const searchPdfDoc = async (): Promise<FindInPageResult | null> => {
    const doc = host.pdfManager?.getActiveDoc();
    if (!doc) return null;
    const hits = await doc.search(q, { allowInvisibleOcr: host.opts?.allowInvisibleOcr });
    const fallbackView = () =>
      host.lastView ??
      projectWorldTo1D(world, {
        taintedValues: host.taintedSecrets,
        taintedBackendIds: host.taintedBackendIds,
      });
    if (hits.length === 0) {
      host.notifyDone('find', t0, false, q);
      return {
        ok: false,
        query: q,
        totalMatches: 0,
        currentMatch: 0,
        matches: [],
        world,
        view1d: fallbackView(),
      };
    }
    const idx = Math.max(1, Math.round(occurrence || 1));
    if (idx > hits.length) {
      host.notifyDone('find', t0, false, q);
      return {
        ok: false,
        query: q,
        totalMatches: hits.length,
        currentMatch: 0,
        matches: [],
        world,
        view1d: fallbackView(),
      };
    }
    const targetHit = hits[idx - 1];
    doc.activePage = targetHit.page;
    const obs = await host.observe({ pdfPage: targetHit.page });
    const publicMatches = hits.slice(0, 12).map((h) => ({
      y: h.page,
      page: h.page,
      text: `p.${h.page}: ${redactTaintedText(h.snippet, host.taintedSecrets)}`,
    }));
    host.notifyDone('find', t0, true, `${q} (pdf p.${targetHit.page}, ${idx}/${hits.length})`);
    return {
      ok: true,
      query: q,
      totalMatches: hits.length,
      currentMatch: idx,
      matches: publicMatches,
      occludedByOverlay: false,
      ...obs,
    };
  };

  if (world.pdf && !world.pdf.embedded) {
    const pdfRes = await searchPdfDoc();
    if (pdfRes) return pdfRes;
  }
  const qLow = normalizeLabel(q);
  let indexed: CycladeWorld | undefined;
  let codeLines: ReturnType<typeof visibleCodeLines>;
  const dedupHay = (parts: string[]): string => {
    const seen: string[] = [];
    for (const rawP of parts) {
      const clean = rawP.replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      const lowP = clean.toLowerCase();
      if (seen.some((s) => s.toLowerCase().includes(lowP))) continue;
      seen.push(clean);
    }
    return seen.join(' ').trim();
  };
  const searchText = (nd: CycladeNode, w: CycladeWorld) => {
    const a = nd.atom;
    if (
      host.taintedBackendIds.has(a.backendId) ||
      a.textMasked ||
      a.inputType === 'password' ||
      (a.isNativeInput && isOneTimeCode(w.labelOf(nd.idx), a.autocomplete))
    ) {
      return '';
    }
    if (a.preBlockId) {
      if (indexed !== w) {
        indexed = w;
        codeLines = visibleCodeLines(w, host.taintedBackendIds);
      }
      const line = codeLines.get(nd.idx);
      if (line) return redactTaintedText(line.text, host.taintedSecrets);
    }
    return redactTaintedText(
      dedupHay([w.labelOf(nd.idx), a.texte, nd.valueOpticallyHidden ? '' : a.valeur, a.placeholder]),
      host.taintedSecrets,
    );
  };
  const words = qLow.split(/\s+/).filter((w) => w.length >= 2);
  const rawHits: Array<{
    x: number;
    y: number;
    text: string;
    score: number;
    backendId: number;
    frameSessionId?: string;
    needsVerify?: boolean;
  }> = [];

  for (const nd of world.nodes) {
    const a = nd.atom;
    if (a.occluded || a.opticallyInvisible || a.tag.startsWith('::')) continue;
    if (a.docRect[2] < 2 || a.docRect[3] < 2) continue;
    const hay = searchText(nd, world);
    if (!hay) continue;
    const low = normalizeLabel(hay);
    let score = 0;
    if (low === qLow) score = 3;
    else if (low.includes(qLow)) score = 2;
    else if (words.length >= 2 && words.every((w) => low.includes(w))) score = 1;
    if (score > 0) {
      const unauditedOrClipped = !a.inViewport && (Boolean(a.hasBgImage) || Boolean(a.scrollClippedOut));
      rawHits.push({
        x: Math.round(a.docRect[0]),
        y: Math.round(a.docRect[1]),
        text: unauditedOrClipped ? '' : hay.slice(0, 90),
        score,
        backendId: a.backendId,
        ...(a.frameSessionId ? { frameSessionId: a.frameSessionId } : {}),
        ...(!a.inViewport || a.scrollClippedOut ? { needsVerify: true } : {}),
      });
    }
  }

  rawHits.sort((a, b) => b.score - a.score || a.y - b.y || a.x - b.x);
  const fullMatches: Array<{
    x: number;
    y: number;
    text: string;
    backendId: number;
    frameSessionId?: string;
    domMatchIdx?: number;
    needsVerify?: boolean;
    exact?: boolean;
  }> = [];
  for (const h of rawHits) {
    if (!fullMatches.some((m) => Math.abs(m.y - h.y) < 24 && Math.abs(m.x - h.x) < 260)) {
      fullMatches.push({
        x: h.x,
        y: h.y,
        text: h.text,
        exact: h.score === 3 && !!h.text,
        backendId: h.backendId,
        frameSessionId: h.frameSessionId,
        needsVerify: h.needsVerify,
      });
    }
  }

  const vh = world.viewport.height || 800;
  const vwNow = world.viewport.width || 1280;
  let topStickyObs = 0;
  for (const b of world.retina.champ.boites) {
    if (!b.fixedOrSticky || b.isScrim || b.vpRect[2] < vwNow * 0.45) continue;
    if (b.vpRect[1] <= 340 && b.vpRect[3] <= vh * 0.45) {
      topStickyObs = Math.max(topStickyObs, Math.min(Math.round(vh * 0.45), Math.round(b.vpRect[1] + b.vpRect[3])));
    }
  }
  const buildStickySafeScrollSnippet = (elVar: string): string => `
    ${elVar}.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    if (${topStickyObs} >= 80) {
      const afterTop = ${elVar}.getBoundingClientRect().top;
      if (afterTop < ${topStickyObs + 16}) {
        const delta = ${topStickyObs + 24} - afterTop;
        let sc = ${elVar}.assignedSlot || ${elVar}.parentElement || (${elVar}.getRootNode && ${elVar}.getRootNode().host) || null;
        let nudged = false;
        while (sc && sc !== document.body && sc !== document.documentElement) {
          const oy = getComputedStyle(sc).overflowY;
          if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && sc.scrollHeight > sc.clientHeight + 8 && sc.scrollTop > 0) {
            sc.scrollTop = Math.max(0, sc.scrollTop - delta);
            nudged = true;
            break;
          }
          sc = sc.assignedSlot || sc.parentElement || (sc.getRootNode && sc.getRootNode().host) || null;
        }
        if (!nudged && window.scrollY > 0) {
          window.scrollBy({ top: -delta, left: 0, behavior: 'instant' });
        }
      }
    }
  `;
  const hasScrollableBox = world.retina.champ.boites.some((b) => b.scrollable);
  const buildDomWalkerBody = (scrollMatchIdx: number | null) => `(() => {
    const q = ${JSON.stringify(qLow)};
    const words = ${JSON.stringify(words)};
    const dotted = ${/^[a-z_$][a-z0-9_$]*(?:[.][a-z_$][a-z0-9_$]*)+$/i.test(qLow) && qLow.length <= 120};
    const scrollIdx = ${scrollMatchIdx === null ? 'null' : scrollMatchIdx};
    const out = [];
    let scrolledTarget = false;
    const walkRoot = (root, depth) => {
      if (!root || depth > 6 || out.length >= 40 || scrolledTarget) return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      let node;
      while ((node = walker.nextNode()) && out.length < 40 && !scrolledTarget) {
        if (node.nodeType === 1) {
          if (node.shadowRoot) walkRoot(node.shadowRoot, depth + 1);
          continue;
        }
        const raw = (node.nodeValue || '').replace(/\\s+/g, ' ').trim();
        if (!raw.length) continue;
        const low = raw.normalize('NFC').toLowerCase();
        let hit = low.includes(q) || (words.length >= 2 && words.every((w) => low.includes(w)));
        if (!hit && dotted && q.startsWith(low) && node.parentElement?.tagName === 'SPAN' &&
            node.parentElement.closest('pre')) {
          let token = node.parentElement;
          let candidate = low;
          for (let j = 0; j < 8 && q.startsWith(candidate); j++) {
            token = token.nextSibling;
            if (!token || token.nodeName !== 'SPAN' || token.childNodes.length !== 1 ||
                token.firstChild.nodeType !== 3) break;
            const style = getComputedStyle(token);
            if (!token.getClientRects().length || style.visibility !== 'visible' ||
                parseFloat(style.opacity) < 0.25 || style.color === 'rgba(0, 0, 0, 0)') break;
            candidate += token.firstChild.nodeValue.slice(0, 120).toLowerCase();
            if (candidate.startsWith(q)) { hit = true; break; }
          }
        }
        if (!hit) continue;
        const el = node.parentElement;
        if (!el) continue;
        let hidden = false;
        let sawFixed = false;
        let cur = el;
        for (let d = 0; cur && d < 18; d++) {
          if (cur.nodeType === 1) {
            const cs = getComputedStyle(cur);
            if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || parseFloat(cs.opacity || '1') < 0.08) { hidden = true; break; }
            if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(100%)' || cs.clipPath === 'inset(50%)') { hidden = true; break; }
            const ti = parseFloat(cs.textIndent || '0');
            if (Number.isFinite(ti) && ti <= -500) { hidden = true; break; }
            const isRoot = cur === document.body || cur === document.documentElement;
            const isFixedBlock = !isRoot && (
              cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none' ||
              (cs.backdropFilter && cs.backdropFilter !== 'none') ||
              /\\b(layout|paint|strict|content)\\b/.test(cs.contain || '')
            );
            if (!isRoot && (!sawFixed || isFixedBlock)) {
              const cr = cur.getBoundingClientRect();
              const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay';
              const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip' || cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay';
              if ((clipsX && cr.width <= 2) || (clipsY && cr.height <= 2)) { hidden = true; break; }
            }
            if (cs.position === 'fixed') sawFixed = true;
          }
          cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
        }
        if (hidden) continue;
        const s = getComputedStyle(el);
        if (parseFloat(s.fontSize || '12') < 6) continue;
        if (s.color === 'rgba(0, 0, 0, 0)' || s.color === 'transparent') continue;
        if (s.color && s.backgroundColor && s.color === s.backgroundColor) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.left + r.width < 0) continue;
        const x = Math.round(r.left + window.scrollX);
        const y = Math.round(r.top + window.scrollY);
        if (!out.some((m) => Math.abs(m.y - y) < 28 && Math.abs(m.x - x) < 260)) {
          const idxNow = out.length;
          if (scrollIdx !== null && idxNow === scrollIdx) {
            try { ${buildStickySafeScrollSnippet('el')} scrolledTarget = true; return; } catch { return; }
          }
          out.push({ x, y, text: '', domMatchIdx: idxNow });
        }
      }
    };
    walkRoot(document.body || document.documentElement, 0);
    if (scrollIdx !== null) return scrolledTarget;
    return out.sort((a, b) => a.y - b.y || a.x - b.x);
  })()`;

  if (fullMatches.length === 0 || world.nodes.length >= 512 || occurrence > fullMatches.length || hasScrollableBox) {
    const extra = (await host.cdp
      .send('Runtime.evaluate', { expression: buildDomWalkerBody(null), returnByValue: true })
      .catch(() => null)) as { result?: { value?: Array<{ x: number; y: number; text: string; domMatchIdx: number }> } } | null;
    if (Array.isArray(extra?.result?.value)) {
      for (const h of extra.result.value) {
        if (!fullMatches.some((m) => Math.abs(m.y - h.y) < 28 && Math.abs(m.x - h.x) < 260)) {
          fullMatches.push({ x: h.x, y: h.y, text: '', backendId: 0, domMatchIdx: h.domMatchIdx, needsVerify: true });
        }
      }
    }
  }

  const hasClosedShadow = world.nodes.some((n) => n.atom.inShadowDom === 'closed');
  if (fullMatches.length === 0 || (hasClosedShadow && hasScrollableBox)) {
    const runCdpSearch = async (searchQuery: string): Promise<void> => {
      await host.cdp.send('DOM.getDocument', { depth: 0, pierce: true }, 1_500).catch(() => null);
      const searchRes = (await host.cdp
        .send('DOM.performSearch', { query: searchQuery, includeUserAgentShadowDOM: false }, 2_000)
        .catch(() => null)) as { searchId?: string; resultCount?: number } | null;
      const searchId = searchRes?.searchId;
      const count = Math.min(24, Math.max(0, Number(searchRes?.resultCount ?? 0)));
      if (!searchId || count === 0) {
        if (searchId) await host.cdp.send('DOM.discardSearchResults', { searchId }).catch(() => {});
        return;
      }
      try {
        const got = (await host.cdp
          .send('DOM.getSearchResults', { searchId, fromIndex: 0, toIndex: count }, 2_000)
          .catch(() => null)) as { nodeIds?: number[] } | null;
        for (const nodeId of got?.nodeIds ?? []) {
          if (!nodeId || nodeId <= 0) continue;
          const desc = (await host.cdp
            .send('DOM.describeNode', { nodeId }, 1_000)
            .catch(() => null)) as { node?: { backendNodeId?: number } } | null;
          const backendId = Number(desc?.node?.backendNodeId ?? 0);
          if (backendId <= 0) continue;
          const resolved = (await host.cdp
            .send('DOM.resolveNode', { nodeId }, 1_000)
            .catch(() => null)) as { object?: { objectId?: string } } | null;
          const oid = resolved?.object?.objectId;
          if (!oid) continue;
          let chk: { result?: { value?: { x: number; y: number } | null } } | null = null;
          try {
            chk = (await host.cdp
              .send(
                'Runtime.callFunctionOn',
                {
                  objectId: oid,
                  functionDeclaration: `function() {
                  try {
                    const q = ${JSON.stringify(qLow)};
                    const words = ${JSON.stringify(words)};
                    const el = this && this.nodeType === 3 ? this.parentElement : this;
                    if (!el || el.nodeType !== 1) return null;
                    const raw = ((this && this.nodeType === 3 ? this.nodeValue : el.textContent) || '').replace(/\\s+/g, ' ').trim();
                    const low = raw.normalize('NFC').toLowerCase();
                    if (!low.includes(q) && !(words.length >= 2 && words.every((w) => low.includes(w)))) return null;
                    let cur = el;
                    let sawFixed = false;
                    for (let d = 0; cur && d < 18; d++) {
                      if (cur.nodeType === 1) {
                        const cs = getComputedStyle(cur);
                        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || parseFloat(cs.opacity || '1') < 0.08) return null;
                        if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(100%)' || cs.clipPath === 'inset(50%)') return null;
                        const ti = parseFloat(cs.textIndent || '0');
                        if (Number.isFinite(ti) && ti <= -500) return null;
                        const isRoot = cur === document.body || cur === document.documentElement;
                        if (!isRoot && !sawFixed) {
                          const cr = cur.getBoundingClientRect();
                          const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.overflowX === 'auto' || cs.overflowX === 'scroll' || cs.overflowX === 'overlay';
                          const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip' || cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowY === 'overlay';
                          if ((clipsX && cr.width <= 2) || (clipsY && cr.height <= 2)) return null;
                        }
                        if (cs.position === 'fixed') sawFixed = true;
                      }
                      cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
                    }
                    const s = getComputedStyle(el);
                    if (parseFloat(s.fontSize || '12') < 6) return null;
                    if (s.color === 'rgba(0, 0, 0, 0)' || s.color === 'transparent') return null;
                    if (s.color && s.backgroundColor && s.color === s.backgroundColor) return null;
                    const r = el.getBoundingClientRect();
                    if (r.width < 4 || r.height < 4 || r.left + r.width < 0) return null;
                    return { x: Math.round(r.left + window.scrollX), y: Math.round(r.top + window.scrollY) };
                  } catch { return null; }
                }`,
                  returnByValue: true,
                },
                1_200,
              )
              .catch(() => null)) as { result?: { value?: { x: number; y: number } | null } } | null;
          } finally {
            void host.cdp.send('Runtime.releaseObject', { objectId: oid }, 500).catch(() => {});
          }
          const pos = chk?.result?.value;
          if (pos && !fullMatches.some((m) => Math.abs(m.y - pos.y) < 28 && Math.abs(m.x - pos.x) < 260)) {
            fullMatches.push({ x: pos.x, y: pos.y, text: '', backendId, needsVerify: true });
          }
        }
      } finally {
        await host.cdp.send('DOM.discardSearchResults', { searchId }).catch(() => {});
      }
    };
    await runCdpSearch(q);
    if (fullMatches.length === 0 && words.length >= 2) {
      const longestWord = [...words].sort((a, b) => b.length - a.length)[0];
      if (longestWord && longestWord !== qLow) await runCdpSearch(longestWord);
    }
  }

  fullMatches.sort((a, b) => Number(!!b.exact) - Number(!!a.exact) || a.y - b.y || a.x - b.x);
  if (fullMatches.length === 0) {
    // Fallback to embedded PDF search when the host HTML DOM has 0 matches
    if (world.pdf?.embedded && host.pdfManager?.getActiveDoc()) {
      const embRes = await searchPdfDoc();
      if (embRes && embRes.ok) return embRes;
    }
    const obs = { world, view1d: host.lastView ?? (await host.observe()).view1d };
    const overlayOcc = world.occludedByOverlayCount ?? 0;
    const occludedByOverlay = Boolean(world.blockingOverlay || overlayOcc > 0);
    const lowOpacityBelowFold = world.security?.lowOpacityBelowFold ?? world.retina.champ.security?.lowOpacityBelowFold ?? 0;
    host.notifyDone('find', t0, false, q);
    return {
      ok: false,
      query: q,
      totalMatches: 0,
      currentMatch: 0,
      matches: [],
      occludedByOverlay,
      ...(occludedByOverlay ? { occludedCount: overlayOcc || world.occludedCount } : {}),
      ...(lowOpacityBelowFold > 0 ? { lowOpacityBelowFold } : {}),
      ...obs,
    };
  }

  const idx = Math.max(1, Math.round(occurrence || 1));
  if (idx > fullMatches.length) {
    host.notifyDone('find', t0, false, q);
    return {
      ok: false,
      query: q,
      totalMatches: fullMatches.length,
      currentMatch: 0,
      matches: [],
      world,
      view1d:
        host.lastView ??
        projectWorldTo1D(world, {
          taintedValues: host.taintedSecrets,
          taintedBackendIds: host.taintedBackendIds,
        }),
    };
  }
  const target = fullMatches[idx - 1];
  let scrolledViaNode = false;
  if (target.backendId > 0) {
    const sendFn = target.frameSessionId
      ? (m: string, pr: Record<string, unknown>) => host.cdp.sendTo(target.frameSessionId!, m, pr, 1500)
      : (m: string, pr: Record<string, unknown>) => host.cdp.send(m, pr, 1500);
    const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: target.backendId }).catch(() => null)) as {
      object?: { objectId?: string };
    } | null;
    const oid = resolved?.object?.objectId;
    if (oid) {
      let resScroll: { result?: { value?: boolean } } | null = null;
      try {
        resScroll = (await sendFn('Runtime.callFunctionOn', {
          objectId: oid,
          functionDeclaration: `function() { try { const __el = (this && this.nodeType === 3) ? this.parentElement : this; if (!__el || typeof __el.scrollIntoView !== 'function') return false; ${buildStickySafeScrollSnippet('__el')} return true; } catch { return false; } }`,
          returnByValue: true,
        }).catch(() => null)) as { result?: { value?: boolean } } | null;
      } finally {
        void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
      }
      if (resScroll?.result?.value) {
        scrolledViaNode = true;
        await sleep(45);
      }
    }
  } else if (target.domMatchIdx !== undefined) {
    const resDomScroll = (await host.cdp
      .send('Runtime.evaluate', { expression: buildDomWalkerBody(target.domMatchIdx), returnByValue: true })
      .catch(() => null)) as { result?: { value?: boolean } } | null;
    if (resDomScroll?.result?.value) {
      scrolledViaNode = true;
      await sleep(45);
    }
  }
  if (!scrolledViaNode) {
    await performScroll(host.cdp, 'down', vh, undefined, Math.max(0, target.y));
  }
  const requiresPostScrollVerify = target.backendId === 0 || Boolean(target.needsVerify);
  // Anti-IPI: never pass an unverified `focus: q` before Layer 1B RGB proves the hit is visible,
  // so a failed camouflaged/offscreen find() query can never be echoed into `view1d.text`.
  const obs = await host.observe(
    requiresPostScrollVerify ? { maxChars: 12_000 } : { focus: q, maxChars: 12_000 },
  );

  if (requiresPostScrollVerify) {
    const verifiedNode = obs.world.nodes.find((nd) => {
      const a = nd.atom;
      if (a.occluded || a.opticallyInvisible || a.scrollClippedOut || a.tag.startsWith('::')) return false;
      if (!a.inViewport) return false;
      const hay = normalizeLabel(searchText(nd, obs.world));
      if (!hay) return false;
      return hay.includes(qLow) || (words.length >= 2 && words.every((w) => hay.includes(w)));
    });
    if (!verifiedNode) {
      const overlayOcc = obs.world.occludedByOverlayCount ?? 0;
      const occludedByOverlay = Boolean(obs.world.blockingOverlay || overlayOcc > 0);
      const lowOpacityBelowFold =
        obs.world.security?.lowOpacityBelowFold ?? obs.world.retina.champ.security?.lowOpacityBelowFold ?? 0;
      host.notifyDone('find', t0, false, q);
      return {
        ok: false,
        query: q,
        totalMatches: 0,
        currentMatch: 0,
        matches: [],
        occludedByOverlay,
        ...(occludedByOverlay ? { occludedCount: overlayOcc || obs.world.occludedCount } : {}),
        ...(lowOpacityBelowFold > 0 ? { lowOpacityBelowFold } : {}),
        ...obs,
      };
    }
    if (!target.text) {
      target.text = searchText(verifiedNode, obs.world).slice(0, 90);
    }
    const focusedView = projectWorldTo1D(obs.world, {
      focus: q,
      maxChars: 12_000,
      taintedValues: host.taintedSecrets,
      taintedBackendIds: host.taintedBackendIds,
    });
    obs.view1d = focusedView;
    host.lastView = focusedView;
  }

  const publicMatches = fullMatches.slice(0, 12).map(({ y, text }) => ({ y, text }));
  host.notifyDone('find', t0, true, `${q} (${idx}/${fullMatches.length})`);
  return {
    ok: true,
    query: q,
    totalMatches: fullMatches.length,
    currentMatch: idx,
    matches: publicMatches,
    occludedByOverlay: false,
    ...obs,
  };
}
