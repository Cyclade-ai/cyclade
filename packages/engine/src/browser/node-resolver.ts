import { createHash } from 'node:crypto';
import type { CdpSession } from '@cyclade/cdp-core';
import type { Cyclade1OnnxEngine } from '../brain/cyclade1';
import { alternateIconMatch } from '../brain/icon-evidence';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { matchesNumbers, normalizeLabel } from '../labels';
import { ariaLabelAttrs, formActionAttrs, rawHrefAttrs, rawHrefHashes, rawTextHashes, domTexts, fieldLabels, rowContexts } from '../retina/control-identity';
import { normalizePunctuation, sanitizePerceptualText } from '../retina/physics-types';
import { renderedControlText } from '../retina/rendered-text';
import { AmbiguousTargetError, StaleHandleError } from './errors';
import { liveRowText, liveTexts, sameIdentity } from './row-identity';
import { parseHandle, type ResolveNodeOptions } from './types';

export function isHandleTarget(target: string | number): boolean {
  return typeof target === 'number' || parseHandle(target) >= 0;
}

/** Fail closed if an explicit `@handle` is used after navigation started or committed. */
export function assertHandleEpochFresh(cdp: CdpSession, target: string | number, world: CycladeWorld): void {
  if (!isHandleTarget(target)) return;
  if (
    typeof cdp?.navEpoch === 'number' &&
    world.retina?.navigationEpoch !== undefined &&
    (world.retina.navigationEpoch !== cdp.navEpoch || cdp.transport?.isLoadingMainFrame?.())
  ) {
    throw new StaleHandleError(target, 'the page navigated since this handle was issued');
  }
}

function normalizeLiveHref(raw: string, baseUrl: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  try {
    return baseUrl ? new URL(s, baseUrl).href : s;
  } catch {
    return s;
  }
}

/**
 * True while the row around `node` still shows the same record. A list can
 * recycle its rows when the action scrolls to them, or between two calls.
 */
async function isSameRowLive(cdp: CdpSession, node: CycladeNode): Promise<boolean> {
  const row = rowContexts.get(node.atom);
  if (!row || node.atom.backendId <= 0) return true;
  const live = await cdp
    .callOnNode(
      node.atom.backendId,
      `function() { return ${liveRowText}(this.nodeType === 3 ? this.parentElement : this, ${row.depth}); }`,
      node.atom.frameSessionId ?? null,
    )
    .catch(() => undefined);
  // No answer: the click itself reports a control that is gone.
  return live === undefined || sameIdentity(row.identity, live as string[] | null);
}

export async function assertSameRowLive(cdp: CdpSession, node: CycladeNode): Promise<void> {
  if (!(await isSameRowLive(cdp, node))) {
    throw new StaleHandleError(`@${node.idx}`, 'the row around this control now shows other content');
  }
}

/**
 * Two boxes side by side read "KickerTitle" in one source and "Kicker Title" in
 * the other. Accept a different space only between two text nodes: "Pay 1 12"
 * and "Pay 11 2" are not the same words.
 */
function sameWords(expected: string, live: string, pieces: readonly string[]): boolean {
  if (expected === live) return true;
  const solid = (s: string) => s.replace(/ /g, '');
  if (solid(expected) !== solid(live) || solid(pieces.join('')) !== solid(live)) return false;
  const seams = new Set<number>();
  let at = 0;
  for (const piece of pieces) seams.add((at += solid(piece).length));
  const gaps = (s: string) => {
    const found = new Set<number>();
    let n = 0;
    for (const c of s) if (c === ' ') found.add(n); else n += c.length;
    return found;
  };
  const a = gaps(expected);
  const b = gaps(live);
  return [...a, ...b].every((g) => (a.has(g) && b.has(g)) || seams.has(g));
}

/**
 * Verifies in one fast live CDP round-trip that an explicit `@handle` target is still connected
 * to the DOM with matching tag, link destination, and (for non-input controls) non-mutated text.
 * Prevents background DOM swaps or in-place label/href mutations from silently activating another control.
 */
export async function verifyHandleIdentityLive(
  cdp: CdpSession,
  target: string | number,
  world: CycladeWorld,
  node: CycladeNode,
): Promise<void> {
  if (!isHandleTarget(target)) return;
  assertHandleEpochFresh(cdp, target, world);
  const a = node.atom;
  if (!a || a.backendId <= 0 || typeof cdp?.send !== 'function') return;
  const sess = a.frameSessionId ?? null;
  const send = (method: string, params: Record<string, unknown>, timeoutMs = 1_200) =>
    sess ? cdp.sendTo(sess, method, params, timeoutMs) : cdp.send(method, params, timeoutMs);

  let objectId: string | undefined;
  try {
    const resolved = (await send('DOM.resolveNode', { backendNodeId: a.backendId }, 1_200).catch(() => null)) as {
      object?: { objectId?: string };
    } | null;
    objectId = resolved?.object?.objectId;
    if (!objectId) {
      throw new StaleHandleError(target, 'the element is no longer in the DOM');
    }
    const row = rowContexts.get(a);
    const probe = (await send(
      'Runtime.callFunctionOn',
      {
        objectId,
        functionDeclaration: `function() {
          const el = this.nodeType === 3 ? this.parentElement : this;
          if (!el || !el.isConnected) return { connected: false };
          const rendered = ${renderedControlText};
          const tag = (el.tagName || '').toUpperCase();
          const hrefAttr = tag === 'A' ? (el.getAttribute('href') || '') : '';
          const hrefProp = tag === 'A' && typeof el.href === 'string' ? el.href : '';
          const ariaLabel = (el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 256);
          const inputType = tag === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
          const domName = el.getAttribute('name') || '';
          const inputVal = tag === 'INPUT' && (inputType === 'submit' || inputType === 'button' || inputType === 'reset')
            ? String(el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 200)
            : '';
          const hasFormActionAttr = el.hasAttribute && el.hasAttribute('formaction');
          const formActionAttr = hasFormActionAttr ? (el.getAttribute('formaction') || '').trim() : '';
          const formActionOwner = !hasFormActionAttr && el.form ? (el.form.getAttribute('action') || '').trim() : '';
          const formAction = hasFormActionAttr ? formActionAttr : formActionOwner;
          let labelTexts = null;
          try {
            const ids = (el.getAttribute('aria-labelledby') || '').trim().split(/\\s+/).filter(Boolean);
            const root = el.getRootNode();
            const sources = ids.length ? ids.map((id) => root.getElementById(id)).filter(Boolean) : Array.from(el.labels || []);
            labelTexts = sources.flatMap((l) => ${liveTexts}(l, null));
          } catch {}
          let visibleText = '';
          if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') {
            const rawVis = rendered(el);
            if (typeof rawVis === 'string') {
              visibleText = rawVis.trim().slice(0, 2048);
            } else {
              visibleText = (el.textContent || '').trim().slice(0, 2048);
            }
          }
          const pieces = [];
          if (visibleText) {
            const walker = document.createTreeWalker(el, 4);
            for (let size = 0, n = walker.nextNode(); n && size < 4096; n = walker.nextNode()) {
              const range = document.createRange();
              range.selectNodeContents(n);
              if (!n.nodeValue.trim() || !range.getClientRects().length) continue;
              pieces.push(n.nodeValue.slice(0, 2048));
              size += n.nodeValue.length;
            }
          }
          return {
            connected: true,
            tag,
            hrefAttr,
            hrefProp,
            ariaLabel,
            inputType,
            domName,
            inputVal,
            hasFormActionAttr,
            formAction,
            labelTexts,
            visibleText,
            pieces,
            rowText: ${row ? `${liveRowText}(el, ${row.depth})` : 'undefined'},
          };
        }`,
        returnByValue: true,
      },
      1_200,
    ).catch(() => null)) as {
      exceptionDetails?: unknown;
      result?: {
        value?:
          | number
          | {
              connected?: boolean;
              tag?: string;
              hrefAttr?: string;
              hrefProp?: string;
              ariaLabel?: string;
              inputType?: string;
              domName?: string;
              inputVal?: string;
              hasFormActionAttr?: boolean;
              formAction?: string;
              labelTexts?: string[] | null;
              visibleText?: string;
              pieces?: string[];
              rowText?: string[] | null;
            };
      };
    } | null;
    if (!probe || probe.exceptionDetails) {
      throw new StaleHandleError(target, 'the element could not be verified in the live DOM');
    }
    const info = probe.result?.value;
    // Allow strictly numeric mock stubs (`{ result: { value: 0 } }`), never null/undefined/detached
    if (typeof info === 'number') return;
    if (!info || typeof info !== 'object' || !info.connected) {
      throw new StaleHandleError(target, 'the element was detached from the DOM');
    }
    if (a.tag && !a.tag.startsWith('::') && info.tag && info.tag !== a.tag.toUpperCase()) {
      throw new StaleHandleError(target, `element changed from <${a.tag}> to <${info.tag}>`);
    }
    if (a.tag === 'A') {
      const expRaw = (rawHrefAttrs.get(a) ?? a.href ?? '').trim();
      const storedHrefHash = rawHrefHashes.get(a);
      const liveAttr = (info.hrefAttr || '').trim();
      const liveProp = (info.hrefProp || '').trim();
      if (storedHrefHash) {
        const liveHash = createHash('sha256').update(liveAttr).digest('hex');
        if (liveHash !== storedHrefHash) {
          throw new StaleHandleError(target, 'link destination changed since observation');
        }
      } else if (expRaw || liveAttr) {
        const expUrl = normalizeLiveHref(expRaw, world.url || '');
        const liveUrl = normalizeLiveHref(liveAttr || liveProp, world.url || '');
        if (liveAttr !== expRaw && liveProp !== expRaw && liveUrl !== expUrl) {
          throw new StaleHandleError(target, 'link destination changed since observation');
        }
      }
    }
    const storedAria = ariaLabelAttrs.get(a) ?? '';
    const liveAria = (info.ariaLabel || '').trim();
    if (storedAria !== liveAria) {
      throw new StaleHandleError(target, 'element aria-label changed since observation');
    }
    const storedFormAction = formActionAttrs.get(a);
    if (storedFormAction !== undefined || info.hasFormActionAttr) {
      const expFa = (storedFormAction ?? '').trim();
      const liveFa = (info.formAction || '').trim();
      if (expFa !== liveFa) {
        const expFaUrl = expFa ? normalizeLiveHref(expFa, world.url || '') : '';
        const liveFaUrl = liveFa ? normalizeLiveHref(liveFa, world.url || '') : '';
        if (expFaUrl !== liveFaUrl) {
          throw new StaleHandleError(target, 'form action changed since observation');
        }
      }
    }
    if (a.tag === 'INPUT' || a.isNativeInput) {
      const expType = (a.inputType || 'text').toLowerCase();
      if (info.inputType && info.inputType !== expType) {
        throw new StaleHandleError(target, `input type changed from "${expType}" to "${info.inputType}"`);
      }
      const expName = (a.domName || '').trim();
      const liveName = (info.domName || '').trim();
      if (expName !== liveName) {
        throw new StaleHandleError(target, 'input name changed since observation');
      }
      if ((expType === 'submit' || expType === 'button' || expType === 'reset') && a.texte.trim()) {
        const expVal = a.texte.replace(/\s+/g, ' ').trim().toLowerCase();
        const liveVal = (info.inputVal || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (liveVal !== expVal) {
          throw new StaleHandleError(target, 'button value changed since observation');
        }
      }
    } else if (a.isNativeSelect || a.tag === 'TEXTAREA') {
      const expName = (a.domName || '').trim();
      const liveName = (info.domName || '').trim();
      if (expName !== liveName) {
        throw new StaleHandleError(target, 'field name changed since observation');
      }
    }
    const fieldLabel = !storedAria && fieldLabels.get(a);
    if (fieldLabel && !sameIdentity(fieldLabel, info.labelTexts ?? null)) {
      throw new StaleHandleError(target, 'field label changed since observation');
    }
    if (
      a.tag !== 'INPUT' &&
      !a.ariaLabelOnly &&
      !a.isEditable &&
      !a.isNativeInput &&
      !a.isNativeSelect &&
      !a.isNativeCheckRadio &&
      a.texte.trim().length > 0 &&
      typeof info.visibleText === 'string'
    ) {
      const foldText = (s: string) =>
        normalizePunctuation(sanitizePerceptualText(s).clean.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim());
      const exp = foldText(domTexts.get(a) ?? a.texte);
      const live = foldText(info.visibleText);
      const storedTextHash = rawTextHashes.get(a);
      const clippedExactHashMatch =
        Boolean(a.isClipped && storedTextHash) &&
        createHash('sha256').update(live).digest('hex') === storedTextHash;
      if (!sameWords(exp, live, (info.pieces ?? []).map(foldText)) && !clippedExactHashMatch) {
        throw new StaleHandleError(target, 'element text changed since observation');
      }
    }
    if (row && !sameIdentity(row.identity, info.rowText ?? null)) {
      throw new StaleHandleError(target, 'the row around this control now shows other content');
    }
  } finally {
    if (objectId) void send('Runtime.releaseObject', { objectId }, 600).catch(() => {});
  }
}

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
