import { sleep, type CdpSession } from '@cyclade/cdp-core';

export interface ClosedShadowScrollableHint {
  backendId: number;
  frameSessionId?: string;
  vpRect: readonly [number, number, number, number];
}

export interface PerformScrollOptions {
  /** When `true`, prioritize scrolling the pane containing `anchorPoint` BEFORE scrolling outer `window`. */
  explicitTarget?: boolean;
  /** When `true`, prioritize scrolling a scrollable container inside an active elevated modal/drawer BEFORE scrolling outer `window`. */
  preferOverlay?: boolean;
}

export interface ScrollResult {
  scrollY: number;
  docHeight: number;
  /** True when the selected scroll surface actually moved by at least the movement threshold. */
  moved: boolean;
  scrollScope: 'document' | 'pane' | 'fixed-overlay';
}

export async function performScroll(
  cdp: CdpSession,
  direction: 'down' | 'up' | 'top' | 'bottom',
  viewportHeight: number,
  amountPx?: number,
  toY?: number,
  anchorPoint?: [number, number] | null,
  closedShadowScrollables?: readonly ClosedShadowScrollableHint[],
  scrollOpts?: PerformScrollOptions,
): Promise<ScrollResult> {
  const explicitAmount =
    typeof amountPx === 'number' && Number.isFinite(amountPx) ? Math.max(0, Math.round(amountPx)) : null;
  const fallbackStep = explicitAmount ?? Math.max(120, Math.round(viewportHeight * 0.85));
  const hasToY = typeof toY === 'number' && Number.isFinite(toY);
  const movementThreshold = explicitAmount !== null && !hasToY && (direction === 'up' || direction === 'down') ? 1 : 2;
  const rawToY = hasToY ? Math.max(0, Math.round(toY!)) : 0;
  const hasAnchor =
    Array.isArray(anchorPoint) &&
    anchorPoint.length === 2 &&
    Number.isFinite(anchorPoint[0]) &&
    Number.isFinite(anchorPoint[1]);
  const ax = hasAnchor ? anchorPoint![0] : -1;
  const ay = hasAnchor ? anchorPoint![1] : -1;
  const explicitTarget = Boolean(scrollOpts?.explicitTarget && hasAnchor);
  const preferOverlay = Boolean(scrollOpts?.preferOverlay);

  const expr = `(() => {
    const beforeY = window.scrollY || 0;
    const vh = window.innerHeight || ${Math.max(200, Math.round(viewportHeight))};
    const vw = window.innerWidth || 1280;
    const docH = Math.max(document.documentElement.scrollHeight || 0, document.body?.scrollHeight || 0);
    const hasToY = ${JSON.stringify(hasToY)};
    const dir = ${JSON.stringify(direction)};
    const explicitAmount = ${JSON.stringify(explicitAmount)};
    const rawToY = ${rawToY};
    const hasAnchor = ${JSON.stringify(hasAnchor)};
    const ax = ${ax};
    const ay = ${ay};
    const explicitTarget = ${JSON.stringify(explicitTarget)};
    const preferOverlay = ${JSON.stringify(preferOverlay)};
    let topObstruction = 0;
    let bottomObstruction = 0;
    const stickyEls = document.querySelectorAll('header, nav, footer, aside, [role="banner"], div, section');
    const maxScan = Math.min(stickyEls.length, 600);
    for (let i = 0; i < maxScan; i++) {
      const el = stickyEls[i];
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.1) continue;
      const r = el.getBoundingClientRect();
      if (r.width < vw * 0.45 || r.height < 20 || r.height > vh * 0.40) continue;
      if (r.top >= -8 && r.top <= vh * 0.35 && r.bottom <= vh * 0.45) {
        if (r.bottom > topObstruction) topObstruction = r.bottom;
      } else if (r.bottom >= vh - 8 && r.bottom <= vh + 8 && r.top >= vh * 0.65) {
        const bh = vh - r.top;
        if (bh > bottomObstruction) bottomObstruction = bh;
      }
    }
    topObstruction = Math.min(Math.round(vh * 0.45), Math.max(0, Math.round(topObstruction)));
    bottomObstruction = Math.min(Math.round(vh * 0.30), Math.max(0, Math.round(bottomObstruction)));
    const effectiveVisibleH = Math.max(200, vh - topObstruction - bottomObstruction);
    const step = explicitAmount !== null
      ? explicitAmount
      : Math.min(${fallbackStep}, Math.max(180, Math.round(effectiveVisibleH * 0.82)));
    const targetY = hasToY ? Math.max(0, Math.round(rawToY - Math.max(80, topObstruction + 32))) : 0;

    const canMoveEl = (el) =>
      dir === 'up' || dir === 'top'
        ? el.scrollTop > 4
        : el.scrollTop + el.clientHeight < el.scrollHeight - 4;
    const scrollContainer = (el) => {
      const prevTop = el.scrollTop || 0;
      if (hasToY) el.scrollTo({ top: rawToY, behavior: 'instant' });
      else if (dir === 'top') el.scrollTo({ top: 0, behavior: 'instant' });
      else if (dir === 'bottom') el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
      else if (dir === 'up') el.scrollBy({ top: -step, behavior: 'instant' });
      else el.scrollBy({ top: step, behavior: 'instant' });
      const nextTop = el.scrollTop || 0;
      return [Math.round(nextTop), Math.round(el.scrollHeight), Math.abs(nextTop - prevTop) >= ${movementThreshold}, 'pane'];
    };
    const collectScrollablePanes = () => {
      const cands = [];
      const visitedRoots = new Set();
      const skipLeafTags = new Set([
        'SVG','PATH','G','RECT','CIRCLE','LINE','POLYGON','POLYLINE','USE','DEFS','SYMBOL',
        'SCRIPT','STYLE','LINK','META','NOSCRIPT','BR','HR','IMG','PICTURE','SOURCE','OPTION',
        'HEAD','TITLE','INPUT','LABEL','SPAN','A','B','I','EM','STRONG','SMALL','P',
        'H1','H2','H3','H4','H5','H6','TD','TH','TR','BUTTON',
      ]);
      const collect = (root, depth) => {
        if (!root || depth > 6 || visitedRoots.has(root)) return;
        visitedRoots.add(root);
        const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
        const maxWalk = Math.min(all.length, 15000);
        for (let i = 0; i < maxWalk; i++) {
          const el = all[i];
          if (el.shadowRoot) collect(el.shadowRoot, depth + 1);
          if (skipLeafTags.has(el.tagName)) continue;
          if (el.scrollHeight <= el.clientHeight + 24) continue;
          const cs = getComputedStyle(el);
          if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll' && cs.overflowY !== 'overlay') continue;
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 140 || r.height < Math.min(180, window.innerHeight * 0.25)) continue;
          if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) continue;
          let fixedAnc = cs.position === 'fixed';
          if (!fixedAnc) {
            let cur = el.parentElement;
            for (let d = 0; cur && d < 10; d++) {
              if (getComputedStyle(cur).position === 'fixed') { fixedAnc = true; break; }
              cur = cur.parentElement;
            }
          }
          const inOverlay = Boolean(
            fixedAnc ||
            (el.closest && el.closest('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')),
          );
          cands.push({ el, r, area: r.width * r.height, movable: canMoveEl(el), inOverlay });
        }
      };
      collect(document, 0);
      return cands;
    };

    if (explicitTarget || (preferOverlay && !hasToY)) {
      const cands = collectScrollablePanes();
      if (explicitTarget && cands.length > 0) {
        const hitContaining = cands
          .filter((c) => ax >= c.r.left && ax <= c.r.right && ay >= c.r.top && ay <= c.r.bottom)
          .sort((a, b) => (b.movable ? 1 : 0) - (a.movable ? 1 : 0) || a.area - b.area);
        if (hitContaining.length > 0) return scrollContainer(hitContaining[0].el);
        const hitSameCol = cands
          .filter((c) => ax >= c.r.left - 16 && ax <= c.r.right + 16)
          .sort((a, b) => (b.movable ? 1 : 0) - (a.movable ? 1 : 0) || Math.abs(a.r.top - ay) - Math.abs(b.r.top - ay) || b.area - a.area);
        if (hitSameCol.length > 0) return scrollContainer(hitSameCol[0].el);
      }
      if (preferOverlay && !hasToY) {
        const overlayCands = cands.filter((c) => c.inOverlay);
        const movableOverlay = overlayCands.filter((c) => c.movable);
        const chosenOverlay = (movableOverlay.length > 0 ? movableOverlay : overlayCands)
          .slice()
          .sort((a, b) => b.area - a.area)[0];
        if (chosenOverlay) return scrollContainer(chosenOverlay.el);
        let hasUnscrollableFixedModal = false;
        for (const d of document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) {
          const cs = getComputedStyle(d);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) continue;
          const dr = d.getBoundingClientRect();
          if (dr.width < 120 || dr.height < 80) continue;
          let cur = d;
          for (let k = 0; cur && k < 8; k++) {
            if (getComputedStyle(cur).position === 'fixed') { hasUnscrollableFixedModal = true; break; }
            cur = cur.parentElement;
          }
          if (hasUnscrollableFixedModal) break;
        }
        if (hasUnscrollableFixedModal) {
          return [Math.round(beforeY), Math.round(docH), false, 'fixed-overlay'];
        }
      }
    }

    if (hasToY) window.scrollTo({ top: targetY, left: window.scrollX || 0, behavior: 'instant' });
    else if (dir === 'top') window.scrollTo({ top: 0, left: window.scrollX || 0, behavior: 'instant' });
    else if (dir === 'bottom') window.scrollTo({ top: docH, left: window.scrollX || 0, behavior: 'instant' });
    else if (dir === 'up') window.scrollBy({ top: -step, left: 0, behavior: 'instant' });
    else window.scrollBy({ top: step, left: 0, behavior: 'instant' });

    const afterY = window.scrollY || 0;
    const htmlOv = getComputedStyle(document.documentElement).overflowY;
    const bodyOv = document.body ? getComputedStyle(document.body).overflowY : '';
    const rootLocked = htmlOv === 'hidden' || htmlOv === 'clip' || bodyOv === 'hidden' || bodyOv === 'clip';
    const windowCantScroll =
      Math.abs(afterY - beforeY) < ${movementThreshold} &&
      !hasToY &&
      (docH <= window.innerHeight + 24 || rootLocked || beforeY === 0);
    if (windowCantScroll) {
      const cands = collectScrollablePanes();
      if (cands.length > 0) {
        let ae = document.activeElement;
        let aeDepth = 0;
        while (ae && ae.shadowRoot && ae.shadowRoot.activeElement && aeDepth < 12) {
          ae = ae.shadowRoot.activeElement;
          aeDepth++;
        }
        const containsAcrossShadow = (ancestor, node) => {
          let cur = node;
          for (let d = 0; cur && d < 24; d++) {
            if (cur === ancestor) return true;
            cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
          }
          return false;
        };
        const hasRealActive = Boolean(ae && ae !== document.body && ae !== document.documentElement);
        const pickFrom = (pool) => {
          if (pool.length === 0) return null;
          if (hasAnchor) {
            const containing = pool
              .filter((c) => ax >= c.r.left && ax <= c.r.right && ay >= c.r.top && ay <= c.r.bottom)
              .sort((a, b) => a.area - b.area);
            if (containing.length > 0) {
              const hit = containing[0];
              const isNarrowSideRail = !explicitTarget && !hit.inOverlay && hit.r.width <= vw * 0.28;
              if (isNarrowSideRail) {
                const dominantMain = pool
                  .filter(
                    (c) =>
                      c.el !== hit.el &&
                      !c.inOverlay &&
                      c.r.width >= vw * 0.50 &&
                      c.area >= hit.area * 2,
                  )
                  .sort((a, b) => b.area - a.area)[0];
                if (dominantMain) return dominantMain.el;
              }
              return hit.el;
            }
            const sameCol = pool
              .filter((c) => ax >= c.r.left && ax <= c.r.right && c.r.bottom >= ay - 16)
              .sort((a, b) => Math.abs(a.r.top - ay) - Math.abs(b.r.top - ay) || b.area - a.area);
            if (sameCol.length > 0) return sameCol[0].el;
          }
          if (hasRealActive) {
            const activeAnc = pool
              .filter((c) => containsAcrossShadow(c.el, ae))
              .sort((a, b) => a.area - b.area);
            if (activeAnc.length > 0) return activeAnc[0].el;
          }
          return pool.slice().sort((a, b) => b.area - a.area)[0].el;
        };
        const movablePool = cands.filter((c) => c.movable);
        const bestEl = pickFrom(movablePool) || pickFrom(cands);
        if (bestEl) return scrollContainer(bestEl);
      }
    }
    return [Math.round(afterY), Math.round(docH), Math.abs(afterY - beforeY) >= ${movementThreshold}, 'document'];
  })()`;

  const r = (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true }).catch(() => null)) as {
    result?: { value?: [number, number, boolean, ScrollResult['scrollScope']] };
  } | null;
  const v = r?.result?.value;
  let scrollY = Number(v?.[0] ?? 0);
  let docHeight = Number(v?.[1] ?? viewportHeight);
  let moved = Boolean(v?.[2]);
  let scrollScope = v?.[3] ?? 'document';

  if (
    !moved &&
    scrollScope === 'document' &&
    !hasToY &&
    Array.isArray(closedShadowScrollables) &&
    closedShadowScrollables.length > 0
  ) {
    const ordered = [...closedShadowScrollables]
      .filter(
        (c) =>
          c.backendId > 0 &&
          c.vpRect[2] >= 120 &&
          c.vpRect[3] >= 100 &&
          (!explicitTarget ||
            (ax >= c.vpRect[0] &&
              ax <= c.vpRect[0] + c.vpRect[2] &&
              ay >= c.vpRect[1] &&
              ay <= c.vpRect[1] + c.vpRect[3])),
      )
      .sort((a, b) => {
        const aHit =
          hasAnchor &&
          ax >= a.vpRect[0] &&
          ax <= a.vpRect[0] + a.vpRect[2] &&
          ay >= a.vpRect[1] &&
          ay <= a.vpRect[1] + a.vpRect[3];
        const bHit =
          hasAnchor &&
          ax >= b.vpRect[0] &&
          ax <= b.vpRect[0] + b.vpRect[2] &&
          ay >= b.vpRect[1] &&
          ay <= b.vpRect[1] + b.vpRect[3];
        if (aHit !== bHit) return aHit ? -1 : 1;
        return b.vpRect[2] * b.vpRect[3] - a.vpRect[2] * a.vpRect[3];
      });
    const stepPx = explicitAmount ?? Math.max(180, Math.round(viewportHeight * 0.78));
    for (const cand of ordered.slice(0, 4)) {
      const sendFn = cand.frameSessionId
        ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(cand.frameSessionId!, m, p, 1_500)
        : (m: string, p?: Record<string, unknown>) => cdp.send(m, p, 1_500);
      const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: cand.backendId }).catch(() => null)) as {
        object?: { objectId?: string };
      } | null;
      const oid = resolved?.object?.objectId;
      if (!oid) continue;
      let csVal: { moved: boolean; scrollTop: number; scrollHeight: number } | null | undefined;
      try {
        const csRes = (await sendFn('Runtime.callFunctionOn', {
          objectId: oid,
          arguments: [{ value: direction }, { value: stepPx }],
          functionDeclaration: `function(dir, step) {
          if (!this || this.scrollHeight <= this.clientHeight + 8) return null;
          const prev = this.scrollTop || 0;
          if (dir === 'top') this.scrollTo({ top: 0, behavior: 'instant' });
          else if (dir === 'bottom') this.scrollTo({ top: this.scrollHeight, behavior: 'instant' });
          else if (dir === 'up') this.scrollBy({ top: -step, behavior: 'instant' });
          else this.scrollBy({ top: step, behavior: 'instant' });
          const next = this.scrollTop || 0;
          return { moved: Math.abs(next - prev) >= ${movementThreshold}, scrollTop: Math.round(next), scrollHeight: Math.round(this.scrollHeight) };
        }`,
          returnByValue: true,
        }).catch(() => null)) as { result?: { value?: { moved: boolean; scrollTop: number; scrollHeight: number } | null } } | null;
        csVal = csRes?.result?.value;
      } finally {
        void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
      }
      if (csVal && (csVal.moved || explicitTarget)) {
        moved = csVal.moved;
        scrollScope = 'pane';
        scrollY = csVal.scrollTop;
        docHeight = csVal.scrollHeight;
        break;
      }
    }
  }

  await sleep(45);
  return { scrollY, docHeight, moved, scrollScope };
}
