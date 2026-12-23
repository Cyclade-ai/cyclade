import type { CdpSession } from '@cyclade/cdp-core';
import type { Cyclade1OnnxEngine } from '../brain/cyclade1';
import { alternateIconMatch } from '../brain/icon-evidence';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { matchesNumbers, normalizeLabel } from '../labels';
import { AmbiguousTargetError } from './errors';
import { parseHandle, type ResolveNodeOptions } from './types';

/** Résout un `@id`, un entier, un libellé sémantique ou une icône 256-D dans `CycladeWorld`. */
export function resolveWorldNode(
  engine: Cyclade1OnnxEngine,
  target: string | number,
  world: CycladeWorld,
  opts?: ResolveNodeOptions,
): CycladeNode | null {
  const fieldsOnly = Boolean(opts?.fieldsOnly);
  const wantedRegion = opts?.region === 'MAIN' ? 'MAIN_STAGE' : opts?.region;
  const wantedRole = opts?.role ? String(opts.role).trim().toLowerCase() : '';
  const isField = (nd: CycladeNode) => {
    const a = nd.atom;
    return Boolean(
      a.isNativeInput ||
        a.isNativeSelect ||
        a.hasPopup === 'listbox' ||
        a.isNativeCheckRadio ||
        a.isEditable ||
        a.tag === 'TEXTAREA' ||
        /^(?:textbox|searchbox|combobox|listbox|spinbutton|slider|checkbox|radio|switch)$/.test(
          (a.roleAttr || '').toLowerCase(),
        ),
    );
  };
  const matchesFilters = (nd: CycladeNode): boolean => {
    if (nd.atom.occluded || nd.atom.opticallyInvisible || nd.atom.scrollClippedOut || nd.atom.tag.startsWith('::')) return false;
    if (fieldsOnly && !isField(nd)) return false;
    if (wantedRegion) {
      const regOk = nd.region8 === wantedRegion || (wantedRegion === 'OVERLAY' && nd.atom.zPlane >= 1);
      if (!regOk) return false;
    }
    if (wantedRole) {
      const roleOk =
        nd.role40.toLowerCase() === wantedRole ||
        (nd.atom.roleAttr || '').toLowerCase() === wantedRole ||
        nd.atom.tag.toLowerCase() === wantedRole;
      if (!roleOk) return false;
    }
    return true;
  };

  const idx = parseHandle(target);
  if (idx >= 0 || typeof target === 'number') {
    const nd = world.nodes[idx];
    return nd && matchesFilters(nd) ? nd : null;
  }

  const q = normalizeLabel(target);
  if (!q) return null;
  const numeric = /^\p{N}+$/u.test(q);
  type Candidate = { nd: CycladeNode; rawSc: number; sc: number };
  const visualOrder = (a: Candidate, b: Candidate) =>
    a.nd.atom.docRect[1] - b.nd.atom.docRect[1] || a.nd.atom.docRect[0] - b.nd.atom.docRect[0];
  const choose = (pool: Candidate[]) => {
    if (!pool.length) return null;
    const best = pool.reduce((a, b) => (b.sc > a.sc || (b.sc === a.sc && visualOrder(b, a) < 0) ? b : a));
    if (opts?.nth === undefined && !opts?.strict) return best.nd;
    const top = pool.reduce((v, c) => Math.max(v, c.rawSc), 0);
    const tied = pool.filter((c) => c.rawSc >= top - 0.04);
    // A label and the control it activates are one choice, even if both are clickable.
    const fields = tied.filter((c) => isField(c.nd) && c.nd.atom.tag !== 'LABEL');
    const tier = tied
      .filter(
        ({ nd }) =>
          nd.atom.tag !== 'LABEL' ||
          !fields.some(
            ({ nd: field }) =>
              field.atom.frameId === nd.atom.frameId &&
              field.atom.frameSessionId === nd.atom.frameSessionId &&
              (nd.atom.forAttr
                ? nd.atom.forAttr === field.atom.domId
                : field.atom.externalLabelBids?.includes(nd.atom.backendId)),
          ),
      )
      .sort(visualOrder);
    if (opts.nth !== undefined) return tier[opts.nth]?.nd ?? null;
    if (tier.length > 1) {
      throw new AmbiguousTargetError(
        target,
        tier.map(({ nd }) => ({
          nodeIdx: nd.idx,
          label: world.labelOf(nd.idx) || nd.atom.texte.trim() || '@' + nd.idx,
          region8: nd.region8,
          role40: nd.role40,
        })),
      );
    }
    return tier[0]?.nd ?? null;
  };

  const candidates: Candidate[] = [];
  for (const nd of world.nodes) {
    if (!matchesFilters(nd)) continue;
    // Matching a phrase inside a document must never select the entire
    // surrounding editor for replacement. Keep explicit field names.
    const editor = fieldsOnly && !nd.atom.isNativeInput && (nd.atom.isEditable || nd.atom.roleAttr === 'textbox');
    const label = world.labelOf(nd.idx);
    const unnamedButton =
      !label &&
      !nd.atom.texte.trim() &&
      (nd.iconConcept || nd.atom.isNativeButton || nd.atom.isNativeLink || nd.atom.roleAttr === 'button');
    const hay = [
      editor && label === nd.atom.texte && !nd.atom.ariaLabelOnly ? '' : label,
      editor ? '' : nd.atom.texte,
      nd.atom.placeholder,
      unnamedButton ? '' : nd.atom.domName || '',
    ]
      .filter(Boolean)
      .map(normalizeLabel);
    let rawSc = 0;
    for (const h of hay) {
      if (h === q) rawSc = Math.max(rawSc, 1.0);
      else if (!numeric && h.includes(q) && matchesNumbers(q, h)) {
        rawSc = Math.max(rawSc, 0.72 + 0.20 * (q.length / h.length));
      }
    }
    if (rawSc >= 0.72) {
      let sc = rawSc;
      if (nd.interactive) sc += 0.12;
      if (nd.atom.inViewport) sc += 0.05;
      if (nd.atom.zPlane >= 1) sc += 0.08;
      if (!fieldsOnly) {
        const isActionBtn = Boolean(
          nd.atom.isNativeButton ||
            (nd.atom.roleAttr || '').toLowerCase() === 'button' ||
            nd.role40 === 'PRIMARY_CTA' ||
            nd.role40 === 'COMMIT_CTA' ||
            nd.role40 === 'ACTION_BUTTON',
        );
        if (isActionBtn && (nd.atom.zPlane >= 1 || nd.region8 === 'MAIN_STAGE' || nd.region8 === 'OVERLAY')) {
          sc += 0.06;
        } else if (rawSc < 1.0 && nd.atom.isNativeLink && (nd.region8 === 'TOP_BAR' || nd.region8 === 'BOTTOM_BAR')) {
          // Only demote TOP_BAR/BOTTOM_BAR nav links on fuzzy/partial matches; never penalize exact label matches.
          sc -= 0.03;
        }
      }
      candidates.push({ nd, rawSc, sc });
    }
  }

  if (candidates.length > 0) {
    const exact = candidates.filter((c) => c.rawSc === 1 && c.nd.interactive);
    return choose(exact.length ? exact : candidates);
  }

  // A predicted concept cannot compete with a real label. Never turn
  // a weak duplicate into a unique match just by dropping its low score.
  if (!fieldsOnly && !numeric) {
    const icons = world.nodes.filter(
      (n) => n.interactive && n.atom.inViewport && matchesFilters(n) && !world.labelOf(n.idx) && !n.atom.texte.trim(),
    );
    // SDK callers can also pass a precomputed world with embeddings only.
    // Preserve its ranked, masked, nth-aware search. A live negative vote
    // must never fall back to this path, even if the primary score is high.
    if (icons.length && icons.every((n) => n.iconConsistent === undefined && !n.iconConcept)) {
      const allowed = new Set(icons);
      const hits = engine.findBestIcons256(q, world.perception, {
        limit: 20,
        minScore: 0.45,
        interactiveMask: world.nodes.map((n) => allowed.has(n)),
      });
      return choose(hits.map(({ idx: i, score }) => ({ nd: world.nodes[i], rawSc: score, sc: score })));
    }
    if (!icons.some((n) => n.iconConsistent || n.iconShapeMatch)) return null;
    const concept = engine.iconQueryConcept(q);
    if (!concept) return null;
    const proposed = icons.filter((n) => n.iconConcept === concept || n.iconShapeMatch === concept);
    if (proposed.length !== 1 || (opts?.nth ?? 0) !== 0) return null;
    const match = proposed[0];
    if (!(match.iconConsistent && match.iconConcept === concept) && match.iconShapeMatch !== concept) return null;
    if (concept === q) return proposed[0];
    const eligible = new Set(icons);
    const top = engine.findBestIcons256(q, world.perception, {
      limit: 2,
      minScore: 0.32,
      interactiveMask: world.nodes.map((n) => eligible.has(n)),
    });
    if (top[0]?.score >= 0.36 && (!top[1] || top[0].score - top[1].score > 0.04)) {
      return top[0].idx === match.idx ? match : null;
    }
    if (alternateIconMatch(engine, world.perception, q, match, eligible, top)) return match;
  }
  return null;
}

export interface FocusedTargetLive {
  node: CycladeNode | null;
  focusedFrame?: { frameId?: string; frameSessionId?: string };
}

function buildDeepActiveElementExpr(requireHasFocus: boolean): string {
  return `(() => {
    if (${requireHasFocus} && typeof document.hasFocus === 'function' && !document.hasFocus()) return null;
    let el = document.activeElement;
    for (let d = 0; d < 16 && el; d++) {
      if (el.shadowRoot && el.shadowRoot.activeElement) {
        el = el.shadowRoot.activeElement;
        continue;
      }
      const t = (el.tagName || '').toUpperCase();
      if (t === 'IFRAME' || t === 'FRAME') {
        try {
          const next = el.contentDocument && el.contentDocument.activeElement;
          if (next && next !== el) { el = next; continue; }
        } catch {}
      }
      break;
    }
    if (!el || el === (el.ownerDocument && el.ownerDocument.body) || el === (el.ownerDocument && el.ownerDocument.documentElement)) {
      return null;
    }
    return el;
  })()`;
}

/**
 * Resolves the currently focused node and frame using live `document.activeElement`
 * (piercing open Shadow DOM, same-origin iframes, AND cross-origin OOPIFs + nested iframes)
 * before falling back to neural state or `lastFocusedBackendId`.
 */
export async function resolveFocusedTargetLive(
  cdp: CdpSession,
  world: CycladeWorld,
  lastFocusedBackendId: number,
): Promise<FocusedTargetLive> {
  let sawActiveIframeOrSubdoc = false;
  let mainOid: string | undefined;
  try {
    const evalRes = (await cdp
      .send('Runtime.evaluate', { expression: buildDeepActiveElementExpr(false), returnByValue: false }, 600)
      .catch(() => null)) as { result?: { objectId?: string; subtype?: string } } | null;
    mainOid = evalRes?.result?.objectId;
    if (mainOid && evalRes?.result?.subtype !== 'null') {
      const desc = (await cdp
        .send('DOM.describeNode', { objectId: mainOid }, 500)
        .catch(() => null)) as { node?: { nodeName?: string; backendNodeId?: number; frameId?: string } } | null;
      const nodeName = (desc?.node?.nodeName || '').toUpperCase();
      const bid = desc?.node?.backendNodeId;
      if (nodeName === 'IFRAME' || nodeName === 'FRAME') {
        sawActiveIframeOrSubdoc = true;
        const sessions = typeof cdp.oopifSessions === 'function' ? cdp.oopifSessions() : [];
        if (sessions.length > 0) {
          // Prioritize the exact OOPIF matching `ownerBid`, then fall back to `document.hasFocus()` for nested OOPIFs.
          let ownerMatchSess: string | null = null;
          if (typeof bid === 'number' && bid > 0) {
            for (const { sessionId: sessId, frameId } of sessions) {
              const own = (await cdp
                .send('DOM.getFrameOwner', { frameId }, 400)
                .catch(() => null)) as { backendNodeId?: number } | null;
              if (own?.backendNodeId === bid) {
                ownerMatchSess = sessId;
                break;
              }
            }
          }
          const ordered = ownerMatchSess
            ? [
                ...sessions.filter((s) => s.sessionId === ownerMatchSess),
                ...sessions.filter((s) => s.sessionId !== ownerMatchSess),
              ]
            : sessions;
          for (const { sessionId: sessId, frameId: oopifFrameId } of ordered) {
            const isExactOwner = sessId === ownerMatchSess;
            let oopOid: string | undefined;
            try {
              const r = (await cdp
                .sendTo(
                  sessId,
                  'Runtime.evaluate',
                  { expression: buildDeepActiveElementExpr(!isExactOwner), returnByValue: false },
                  500,
                )
                .catch(() => null)) as { result?: { objectId?: string; subtype?: string } } | null;
              oopOid = r?.result?.objectId;
              if (!oopOid || r?.result?.subtype === 'null') continue;
              const oopDesc = (await cdp
                .sendTo(sessId, 'DOM.describeNode', { objectId: oopOid }, 500)
                .catch(() => null)) as { node?: { nodeName?: string; backendNodeId?: number } } | null;
              const oopTag = (oopDesc?.node?.nodeName || '').toUpperCase();
              const oopBid = oopDesc?.node?.backendNodeId;
              if (oopTag === 'IFRAME' || oopTag === 'FRAME') {
                // Focus descended into an even deeper nested cross-origin OOPIF — keep scanning ordered sessions.
                continue;
              }
              if (typeof oopBid === 'number' && oopBid > 0) {
                const matched = world.nodes.find(
                  (n) =>
                    !n.atom.occluded &&
                    !n.atom.opticallyInvisible &&
                    n.atom.frameSessionId === sessId &&
                    n.atom.backendId === oopBid,
                );
                if (matched) {
                  return {
                    node: matched,
                    focusedFrame: { frameId: matched.atom.frameId || oopifFrameId, frameSessionId: sessId },
                  };
                }
              }
              // Focused control inside this OOPIF (or nested same-origin iframe inside it) is live even if unobserved!
              return { node: null, focusedFrame: { frameId: oopifFrameId, frameSessionId: sessId } };
            } finally {
              if (oopOid) void cdp.sendTo(sessId, 'Runtime.releaseObject', { objectId: oopOid }, 400).catch(() => {});
            }
          }
          // Even if the OOPIF's activeElement was body, route to the exact owner OOPIF frame so checks never run on main.
          if (ownerMatchSess) {
            const ownerEntry = sessions.find((s) => s.sessionId === ownerMatchSess);
            if (ownerEntry) {
              return { node: null, focusedFrame: { frameId: ownerEntry.frameId, frameSessionId: ownerEntry.sessionId } };
            }
          }
        }
      } else {
        if (typeof bid === 'number' && bid > 0) {
          const matched = world.nodes.find(
            (n) =>
              !n.atom.occluded &&
              !n.atom.opticallyInvisible &&
              !n.atom.frameSessionId &&
              n.atom.backendId === bid,
          );
          if (matched) return { node: matched };
        }
        // Inspect whether this element is in a same-origin child iframe or top document for rect fallback.
        const metaRes = (await cdp
          .send(
            'Runtime.callFunctionOn',
            {
              objectId: mainOid,
              functionDeclaration: `function() {
                const inChildDoc = this.ownerDocument !== document;
                const r = this.getBoundingClientRect();
                return {
                  inChildDoc,
                  tag: (this.tagName || '').toUpperCase(),
                  rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
                };
              }`,
              returnByValue: true,
            },
            500,
          )
          .catch(() => null)) as {
          result?: { value?: { inChildDoc: boolean; tag: string; rect: [number, number, number, number] } };
        } | null;
        const meta = metaRes?.result?.value;
        if (meta?.inChildDoc) {
          // Focused element lives inside a same-origin iframe and wasn't matched in `world.nodes`:
          // do NOT fall back to an unrelated main-frame `lastFocusedBackendId`; `CHECK` will pierce `contentDocument`.
          sawActiveIframeOrSubdoc = true;
        } else if (meta && Array.isArray(meta.rect) && meta.rect[2] > 0 && meta.rect[3] > 0) {
          const [ax, ay, aw, ah] = meta.rect;
          let best: CycladeNode | null = null;
          let bestDist = Infinity;
          for (const n of world.nodes) {
            if (n.atom.occluded || n.atom.opticallyInvisible || n.atom.frameSessionId) continue;
            const [vx, vy, vw, vh] = n.atom.vpRect;
            const dist = Math.abs(vx - ax) + Math.abs(vy - ay) + Math.abs(vw - aw) + Math.abs(vh - ah);
            const tagBonus = n.atom.tag === meta.tag ? 0 : 12;
            if (dist + tagBonus < bestDist && dist <= 24) {
              bestDist = dist + tagBonus;
              best = n;
            }
          }
          if (best) return { node: best };
        }
      }
    }
  } catch {
    /* fallback to neural state / lastFocusedBackendId */
  } finally {
    if (mainOid) void cdp.send('Runtime.releaseObject', { objectId: mainOid }, 400).catch(() => {});
  }
  if (sawActiveIframeOrSubdoc) {
    return { node: null };
  }
  const byState = world.nodes.find(
    (n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.state12.focused >= 0.55,
  );
  if (byState) return { node: byState };
  if (lastFocusedBackendId > 0) {
    const byBid = world.nodes.find(
      (n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.atom.backendId === lastFocusedBackendId,
    );
    if (byBid) return { node: byBid };
  }
  return { node: null };
}

/** Resolves the currently focused node using live `document.activeElement` (crossing Shadow DOM, iframes & OOPIFs). */
export async function resolveFocusedNodeLive(
  cdp: CdpSession,
  world: CycladeWorld,
  lastFocusedBackendId: number,
): Promise<CycladeNode | null> {
  return (await resolveFocusedTargetLive(cdp, world, lastFocusedBackendId)).node;
}

/**
 * When a named target control (`'Sort By'`, `'Status'`, etc.) is currently scrolled out of view inside an inner
 * `overflow-y: auto|scroll` pane (so Retina overflow-clipping omitted it), smoothly scroll that inner pane to
 * reveal the visible control and re-observe via Retina + Cyclade-1 (zero Anti-IPI leakage — never returns raw DOM text).
 */
export async function revealClippedControlInInnerPane(
  cdp: CdpSession,
  engine: Cyclade1OnnxEngine,
  target: string | number,
  world: CycladeWorld,
  sleepAbortable: (ms: number) => Promise<void>,
  observe: () => Promise<{ world: CycladeWorld }>,
  resolveOpts?: ResolveNodeOptions,
): Promise<{ world: CycladeWorld; node: CycladeNode } | null> {
  if (typeof target !== 'string' || parseHandle(target) >= 0) return null;
  const q = normalizeLabel(target);
  if (q.length < 2) return null;
  const hasScrollablePane = world.retina.champ.boites.some((b) => b.scrollable);
  if (!hasScrollablePane) return null;
  const fieldsOnly = Boolean(resolveOpts?.fieldsOnly);
  const expr = `(() => {
    const q = ${JSON.stringify(q)};
    const fieldsOnly = ${JSON.stringify(fieldsOnly)};
    const scrollers = [];
    for (const el of document.querySelectorAll('*')) {
      if (el.scrollHeight <= el.clientHeight + 16) continue;
      const cs = getComputedStyle(el);
      if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll' && cs.overflowY !== 'overlay') continue;
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 120 && r.height >= 120 && r.bottom > 0 && r.top < window.innerHeight) {
        scrollers.push({ el, r });
      }
    }
    if (scrollers.length === 0) return false;
    const sel = fieldsOnly
      ? 'input:not([type="hidden"]), select, textarea, [role="combobox"], [role="listbox"], [role="textbox"], [role="searchbox"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"]'
      : 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="combobox"], [role="listbox"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="menuitemradio"]';
    const labelTextOf = (ctrl) => {
      const parts = [];
      const al = ctrl.getAttribute('aria-label');
      if (al) parts.push(al);
      const ph = ctrl.getAttribute('placeholder');
      if (ph) parts.push(ph);
      if (ctrl.id) {
        const lb = document.querySelector('label[for="' + CSS.escape(ctrl.id) + '"]');
        if (lb && lb.innerText) parts.push(lb.innerText);
      }
      const wrapLb = ctrl.closest && ctrl.closest('label');
      if (wrapLb && wrapLb.innerText) parts.push(wrapLb.innerText);
      if (ctrl.tagName !== 'SELECT' && ctrl.innerText) parts.push(ctrl.innerText);
      return parts.join(' ').normalize('NFC').replace(/\\s+/g, ' ').trim().toLowerCase();
    };
    for (const sc of scrollers) {
      for (const ctrl of sc.el.querySelectorAll(sel)) {
        const cs = getComputedStyle(ctrl);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) continue;
        if (ctrl.getAttribute('aria-hidden') === 'true') continue;
        const cr = ctrl.getBoundingClientRect();
        const clippedOutside = cr.bottom <= sc.r.top + 4 || cr.top >= sc.r.bottom - 4;
        if (!clippedOutside) continue;
        const hay = labelTextOf(ctrl);
        if (hay && (hay === q || hay.includes(q))) {
          try { ctrl.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
          return true;
        }
      }
    }
    return false;
  })()`;
  const scrolled = Boolean(
    await cdp
      .send('Runtime.evaluate', { expression: expr, returnByValue: true }, 1_200)
      .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
      .catch(() => false),
  );
  if (!scrolled) return null;
  await sleepAbortable(45);
  const freshObs = await observe();
  const freshNode =
    (fieldsOnly ? resolveWorldNode(engine, target, freshObs.world, resolveOpts) : null) ??
    resolveWorldNode(engine, target, freshObs.world, { ...resolveOpts, fieldsOnly: false });
  return freshNode ? { world: freshObs.world, node: freshNode } : null;
}
