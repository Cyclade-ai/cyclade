import type { CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { hasActionReviews, resolveLabelActionTarget, reviewChanged } from './action-reviews';
import { CommitGateError, isLikelyCommitLabel } from '../hands/hands';
import { dialogActivation, dialogStillMatches } from '../hands/dialog-review';
import { guardNameHints, labelTargetIds, sensitiveEnter, sensitiveSubmissions } from '../retina/control-identity';
import { declaredWrites, sensitiveFormRoute, writeParameter } from '../retina/form-action';
import { renderedControlText } from '../retina/rendered-text';
import { CycladeError } from './errors';

type Activation = 'click' | 'enter' | 'space' | 'edit';

// Keep URL, parameter names and hidden values inside the isolated world.
// In particular, do not construct FormData (it can fire page listeners).
// The same predicates are used for DOMSnapshot and for the live check.
const CHECK = `function (mode, pinned, review, forbid, hydrationFallback) {
  const parameter = (${writeParameter});
  const route = (${sensitiveFormRoute});
  const _getAttr = Element.prototype.getAttribute;
  const _matches = Element.prototype.matches;
  const _closest = Element.prototype.closest;
  const _getRootNode = Node.prototype.getRootNode;
  const _getTagName = Object.getOwnPropertyDescriptor(Element.prototype, 'tagName')?.get;
  const _getParentEl = Object.getOwnPropertyDescriptor(Node.prototype, 'parentElement')?.get;
  const _getOwnerDoc = Object.getOwnPropertyDescriptor(Node.prototype, 'ownerDocument')?.get;
  const _getIsConnected = Object.getOwnPropertyDescriptor(Node.prototype, 'isConnected')?.get;
  const attr = (el, key) => { try { return el ? (_getAttr.call(el, key) ?? undefined) : undefined; } catch { return undefined; } };
  const tagOf = el => { try { return el && _getTagName ? String(_getTagName.call(el) || '').toUpperCase() : ''; } catch { return ''; } };
  const parentOf = el => { try { return el && _getParentEl ? _getParentEl.call(el) : null; } catch { return null; } };
  const ownerDocOf = el => { try { return (el && _getOwnerDoc && _getOwnerDoc.call(el)) || document; } catch { return document; } };
  const connectedOf = el => { try { return Boolean(el && _getIsConnected && _getIsConnected.call(el)); } catch { return false; } };
  const rootOf = el => { try { return (el && _getRootNode.call(el)) || document; } catch { return document; } };
  const matchesOf = (el, sel) => { try { return Boolean(el && _matches.call(el, sel)); } catch { return false; } };
  const closestOf = (el, sel) => { try { return el ? _closest.call(el, sel) : null; } catch { return null; } };
  const declared = el => (${declaredWrites})(tagOf(el), key => attr(el, key));
  const activation = el => {
    let flags = 0;
    for (let p = el, hop = 0; p && hop < 64; p = parentOf(p), hop++) {
      if (tagOf(p) !== 'FORM') flags |= declared(p);
    }
    return flags;
  };
  const submitter = el => (tagOf(el) === 'BUTTON' && el.type === 'submit') ||
    (tagOf(el) === 'INPUT' && /^(submit|image)$/.test(el.type));
  const activeElementDeep = (root) => {
    let cur = root && root.activeElement ? root.activeElement : document.activeElement;
    for (let d = 0; d < 16 && cur; d++) {
      if (cur.shadowRoot && cur.shadowRoot.activeElement) {
        cur = cur.shadowRoot.activeElement;
        continue;
      }
      const t = tagOf(cur);
      if (t === 'IFRAME' || t === 'FRAME') {
        try {
          const next = cur.contentDocument && cur.contentDocument.activeElement;
          if (next && next !== cur) { cur = next; continue; }
        } catch {}
      }
      break;
    }
    return cur;
  };
  const matchesHydratedInput = (cand, spec) => {
    if (!spec || !cand || !connectedOf(cand) || tagOf(cand) !== 'INPUT') return false;
    const t = (cand.type || 'text').toLowerCase();
    if (t === 'password') return false;
    if (spec.name && cand.name === spec.name) return true;
    return /^(?:search|text)$/.test(t) && /^(?:search|text)$/.test(spec.type || 'text');
  };
  let el = this;
  if (mode === 'enter' || mode === 'space') {
    const root = pinned && this ? rootOf(this) : document;
    el = activeElementDeep(root);
    if (pinned && el !== this) {
      // Allow benign lazy-hydration replacement (e.g. MediaWiki Vue Codex TypeaheadSearch replacing
      // an SSR <input type="search"> on focus) ONLY when activeElement is a connected matching
      // non-password <input>, and still run the full submission/POST/declared-write check on it!
      if (!matchesHydratedInput(el, hydrationFallback)) return null;
    }
  }
  // Only collect a bounded activation label + internal accessible-name hints.
  // Never pass the host's vocabulary to the renderer or return a text field value.
  const collectGuardHints = (target, renderedText) => {
    if (!target) return { hints: [], srJoined: '' };
    const hints = [];
    const seen = new Set();
    const push = (raw) => {
      if (!raw || hints.length >= 4) return;
      const clean = String(raw).replace(/\\s+/g, ' ').trim().slice(0, 256);
      if (!clean) return;
      const k = clean.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      hints.push(clean);
    };
    const lby = attr(target, 'aria-labelledby');
    if (lby) {
      const rRoot = rootOf(target);
      const chunks = [];
      for (const id of new Set(lby.trim().split(/\\s+/).filter(Boolean))) {
        try {
          const refEl = rRoot && typeof rRoot.getElementById === 'function'
            ? rRoot.getElementById(id)
            : document.getElementById(id);
          if (refEl && refEl !== target) {
            const t = String(refEl.textContent || '').replace(/\\s+/g, ' ').trim();
            if (t) chunks.push(t);
          }
        } catch {}
      }
      if (chunks.length) push(chunks.join(' '));
    }
    push(attr(target, 'aria-label'));
    if (tagOf(target) === 'INPUT' && target.type === 'image') push(attr(target, 'alt'));
    else if (tagOf(target) === 'IMG') push(attr(target, 'alt'));
    try {
      const svgs = target.querySelectorAll ? target.querySelectorAll('svg title') : [];
      for (let i = 0; i < svgs.length && i < 4; i++) push(svgs[i].textContent);
      const imgs = target.querySelectorAll ? target.querySelectorAll('img[alt]') : [];
      for (let i = 0; i < imgs.length && i < 4; i++) push(attr(imgs[i], 'alt'));
    } catch {}
    let srJoined = '';
    try {
      const tCs = typeof getComputedStyle === 'function' ? getComputedStyle(target) : null;
      if (tCs) {
        const tFs = parseFloat(tCs.fontSize || '14');
        const tTi = parseFloat(tCs.textIndent || '0');
        if (tFs < 6 || tTi <= -500) push(target.textContent);
      }
      const all = target.querySelectorAll ? target.querySelectorAll('*') : [];
      const srParts = [];
      let lastHidden = null;
      for (let i = 0; i < all.length && i < 32; i++) {
        const ch = all[i];
        if (lastHidden && lastHidden.contains(ch)) continue;
        const ct = tagOf(ch);
        if (!ct || ct === 'SVG' || ct === 'SCRIPT' || ct === 'STYLE' || ct === 'NOSCRIPT' || ct === 'TEMPLATE' || closestOf(ch, 'svg')) continue;
        const cs = typeof getComputedStyle === 'function' ? getComputedStyle(ch) : null;
        if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') continue;
        const op = parseFloat(cs.opacity || '1');
        const fs = parseFloat(cs.fontSize || '14');
        const ti = parseFloat(cs.textIndent || '0');
        const rect = ch.getBoundingClientRect ? ch.getBoundingClientRect() : null;
        const collapsed = rect && (rect.width <= 2 || rect.height <= 2) &&
          (cs.overflow === 'hidden' || cs.overflow === 'clip' || cs.overflowX === 'hidden' || cs.overflowY === 'hidden' || rect.width <= 1 || rect.height <= 1);
        const clipped = (cs.clip && cs.clip !== 'auto' && /rect\\(/i.test(cs.clip)) ||
          (cs.clipPath && cs.clipPath !== 'none' && /inset\\(\\s*(?:[5-9]\\d|100)%/i.test(cs.clipPath));
        const offscreen = rect && (rect.right <= -50 || rect.bottom <= -50);
        if (op < 0.18 || fs < 6 || ti <= -500 || collapsed || clipped || offscreen) {
          lastHidden = ch;
          const t = String(ch.textContent || '').replace(/\\s+/g, ' ').trim();
          if (t) srParts.push(t);
        }
      }
      if (srParts.length) {
        srJoined = srParts.join(' ');
        push(srJoined);
      }
    } catch {}
    if (!renderedText && target.textContent) {
      const hiddenText = String(target.textContent).replace(/\\s+/g, ' ').trim();
      if (hiddenText) push(hiddenText);
    }
    push(attr(target, 'title'));
    return { hints, srJoined };
  };
  const finish = (flags, target) => {
    if (!review) return flags;
    let text = '';
    const tTag = tagOf(target);
    if (tTag === 'INPUT' && /^(submit|button|reset)$/.test(target.type)) {
      text = target.value;
    } else if (tTag === 'INPUT' && target.type === 'image') {
      text = '';
    } else if (matchesOf(target, 'button,a,[role="button"],[role="link"]')) {
      text = (${renderedControlText})(target);
      if (text === null) return null;
    } else if (target && tTag !== 'INPUT' && tTag !== 'TEXTAREA' && tTag !== 'SELECT') {
      const r = (${renderedControlText})(target);
      text = r === null ? '' : r;
    }
    const { hints, srJoined } = collectGuardHints(target, text);
    // When innerText glues an .sr-only span directly to a single icon glyph/emoji (e.g. "Delete account×" or "Delete account 🗑"),
    // srJoined ("Delete account") is already in hints; separate the non-alphanumeric symbol so confirmed clicks never deadlock.
    if (srJoined && text) {
      const normText = text.replace(/\\s+/g, ' ').trim();
      if (normText.startsWith(srJoined) && /^[^\\p{L}\\p{N}$€£¥₩₹]{1,4}$/u.test(normText.slice(srJoined.length).trim())) {
        text = normText.slice(srJoined.length).trim();
      } else if (normText.endsWith(srJoined) && /^[^\\p{L}\\p{N}$€£¥₩₹]{1,4}$/u.test(normText.slice(0, normText.length - srJoined.length).trim())) {
        text = normText.slice(0, normText.length - srJoined.length).trim();
      }
    }
    const link = tTag === 'A' ? target.getAttribute('href') : null;
    return { flags, text: text.slice(0, 512), hints, href: typeof link === 'string' ? link.trim().slice(0, 2048) : null };
  };
  if (!el) return finish(0, null);
  if (!connectedOf(el)) return null;
  const doc = ownerDocOf(el);
  let flags = activation(el);
  // A label can activate a different control (even when forbid is false). Preserve the checks
  // for the original click target as well as those for its native button/submitter target.
  if (mode === 'click' && !submitter(el)) {
    const owner = closestOf(el, 'button,label');
    const control = tagOf(owner) === 'LABEL' ? owner.control : owner;
    if (control && control !== el) {
      const cTag = tagOf(control);
      const isBtnCtrl = submitter(control) || cTag === 'BUTTON' || (cTag === 'INPUT' && /^(button|submit|reset|image)$/i.test(control.type));
      if (isBtnCtrl) {
        flags |= activation(control);
        el = control;
      }
    }
  }
  const implicit = mode === 'enter' && tagOf(el) === 'INPUT' &&
    /^(text|search|email|url|tel|password|number|date|month|week|time|datetime-local)$/.test(el.type);
  if (!implicit && !submitter(el)) return finish(flags, el);
  const form = el.form;
  if (!form) return finish(flags, el);
  flags |= declared(form);
  const root = rootOf(el);
  let button = implicit ? null : el;
  if (implicit) {
    // form.elements omits input[type=image]. Use tree order, including
    // associated controls before or after the form and hidden submitters.
    for (const candidate of root.querySelectorAll('button,input')) {
      if (candidate.form === form && submitter(candidate)) { button = candidate; break; }
    }
    if (button) flags |= activation(button);
  }
  const method = (button && attr(button, 'formmethod')) ?? attr(form, 'method');
  if (method?.toLowerCase() !== 'post') return finish(flags, button);
  // The host can forbid native POST even when opaque field values and a
  // neutral label give the classifier no indication of the server's effect.
  if (forbid) return 'native-post';
  let hasDefaultSave = false;
  if (button && attr(button, 'name') === '_continue' && attr(button, 'formaction') === undefined) {
    for (const candidate of root.querySelectorAll('button[name="_save"],input[name="_save"]')) {
      if (candidate.form !== form || !submitter(candidate) || matchesOf(candidate, ':disabled') ||
          attr(candidate, 'formaction') !== undefined) continue;
      if ((attr(candidate, 'formmethod') ?? attr(form, 'method'))?.toLowerCase() === 'post') {
        hasDefaultSave = true;
        break;
      }
    }
  }
  if (route({method, action:attr(form, 'action'), enctype:attr(form, 'enctype')}, button ? {
    type:attr(button,'type'), formenctype:attr(button,'formenctype'),
    formaction:attr(button,'formaction'), name:attr(button,'name'), value:attr(button,'value')
  } : {}, doc.URL, doc.baseURI, parameter, hasDefaultSave)) return finish(flags | 1, button);
  for (const field of root.querySelectorAll('input[type=hidden][name],input:checked[name],select[name]')) {
    if (field.form !== form || matchesOf(field, ':disabled')) continue;
    if (tagOf(field) === 'SELECT') {
      for (const option of field.selectedOptions) {
        if (!matchesOf(option, ':disabled') && parameter(field.name, option.value)) return finish(flags | 1, button);
      }
    } else if (parameter(field.name, field.value)) return finish(flags | 1, button);
  }
  return finish(flags, button);
}`;

/** Recheck the actual activation after hover, after typing, or after focus
 * changes. A previously unseen reason for review needs a new observation.
 * Neither a stale host decision nor a generic confirmation covers it. */
export async function verifyNativeSubmission(
  cdp: CdpSession,
  node: CycladeNode | null,
  mode: Activation,
  world?: CycladeWorld,
  forbidCommit = false,
  focusFrameOverride?: { frameId?: string; frameSessionId?: string },
): Promise<void> {
  const atom = node?.atom;
  const frameId = atom?.frameId || focusFrameOverride?.frameId || cdp.getMainFrameId();
  const session = atom?.frameSessionId ?? focusFrameOverride?.frameSessionId;
  const observed = atom ? (sensitiveSubmissions.get(atom) ?? 0) |
    (mode === 'enter' ? sensitiveEnter.get(atom) ?? 0 : 0) : 0;
  const review = world && (hasActionReviews(world) || (mode !== 'edit' &&
    (atom?.isNativeButton || atom?.roleAttr === 'button' ||
      atom?.isNativeLink || atom?.roleAttr === 'link' ||
      atom?.tag === 'LABEL' ||
      (atom ? guardNameHints.has(atom) || labelTargetIds.has(atom) : false) ||
      (atom?.isClickable && !atom.isNativeInput && !atom.isNativeSelect && !atom.isNativeCheckRadio && !atom.isEditable) ||
      (mode === 'enter' && atom?.isNativeInput))));
  const dialogTarget = world && node && mode === 'click' ? (resolveLabelActionTarget(world, node) ?? node) : node;
  const dialog = world && dialogTarget && mode !== 'edit' && dialogActivation(world, dialogTarget, mode === 'enter');
  const pin = mode === 'click' || mode === 'edit' || !!observed || (!!review && !!node) || !!dialog;
  const allowHydrationFallback =
    mode === 'enter' &&
    Boolean(atom?.isNativeInput) &&
    (atom?.inputType || 'text').toLowerCase() !== 'password' &&
    !observed &&
    !(world && hasActionReviews(world)) &&
    !dialog;
  const hydrationSpec = allowHydrationFallback
    ? { type: (atom?.inputType || 'text').toLowerCase(), name: atom?.domName || '' }
    : null;
  const send = (method: string, params: Record<string, unknown>) =>
    session ? cdp.sendTo(session, method, params) : cdp.send(method, params);
  const unavailable = () => new CycladeError('SUBMISSION_CHANGED',
    'Could not verify the control. Observe the page again before retrying.');
  if (!frameId) throw unavailable();
  if (dialog && world && dialogTarget && !await dialogStillMatches(cdp, world, dialogTarget, dialog, mode === 'click')) {
    throw unavailable();
  }
  let sensitive: unknown;
  const acquireWorld = async (): Promise<number> => {
    if (typeof cdp.getOrCreateIsolatedWorld === 'function') {
      return cdp.getOrCreateIsolatedWorld('cyclade-submit', frameId, session);
    }
    const created = (await send('Page.createIsolatedWorld', {
      frameId,
      worldName: 'cyclade-submit',
    })) as { executionContextId?: number };
    return Number(created?.executionContextId || 0);
  };
  const invalidateWorld = (): void => {
    if (typeof cdp.invalidateIsolatedWorld === 'function') {
      cdp.invalidateIsolatedWorld('cyclade-submit', frameId, session);
    }
  };
  const isStaleContextErr = (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return /cannot find context|execution context|context was destroyed|unique context|no frame with given id|does not belong to the document|could not find node with given id/i.test(
      msg,
    );
  };
  const usedCachedWorld =
    typeof cdp.hasCachedIsolatedWorld === 'function'
      ? cdp.hasCachedIsolatedWorld('cyclade-submit', frameId, session)
      : typeof cdp.getOrCreateIsolatedWorld === 'function';
  const runCheckOnce = async (allowRetryOnStale: boolean): Promise<unknown> => {
    let objectId: string | undefined;
    try {
      const executionContextId = await acquireWorld();
      if (!executionContextId) throw unavailable();
      let effectivePin = pin;
      if (pin) {
        let target: { object?: { objectId?: string } } | null = null;
        try {
          target = (await send('DOM.resolveNode', {
            backendNodeId: atom?.backendId,
            executionContextId,
          })) as { object?: { objectId?: string } } | null;
        } catch (err) {
          if (allowRetryOnStale && (usedCachedWorld || isStaleContextErr(err))) throw err;
          target = null;
        }
        objectId = target?.object?.objectId;
        if (!objectId) {
          if (allowRetryOnStale && usedCachedWorld) {
            throw new Error('Stale isolated world returned empty DOM.resolveNode');
          }
          if (!allowHydrationFallback) throw unavailable();
          effectivePin = true; // CHECK will verify document.activeElement against hydrationSpec!
        }
      }
      const result = (await send('Runtime.callFunctionOn', {
        ...(objectId ? { objectId } : { executionContextId }),
        functionDeclaration: CHECK,
        arguments: [
          { value: mode },
          { value: effectivePin },
          { value: !!review },
          { value: forbidCommit === true },
          { value: hydrationSpec },
        ],
        returnByValue: true,
      })) as { result?: { value?: unknown }; exceptionDetails?: unknown };
      if (result?.exceptionDetails) throw unavailable();
      return result.result?.value;
    } finally {
      if (objectId) void send('Runtime.releaseObject', { objectId }).catch(() => {});
    }
  };
  try {
    try {
      sensitive = await runCheckOnce(true);
    } catch (err) {
      // Automatic single retry when a cached isolated world went stale (e.g. iframe reload
      // without a main-frame navEpoch bump, or Chromium "does not belong to the document").
      if (
        typeof cdp.getOrCreateIsolatedWorld === 'function' &&
        (usedCachedWorld || isStaleContextErr(err) || !(err instanceof CycladeError))
      ) {
        invalidateWorld();
        sensitive = await runCheckOnce(false);
      } else {
        throw err;
      }
    }
  } catch {
    throw unavailable();
  }
  if (sensitive === 'native-post') {
    if (!node) throw unavailable();
    throw new CommitGateError('control', node.idx, {
      ...node.guard, requiresConfirmation: true, reason: 'COMMIT_GATE(NATIVE_POST_FORBIDDEN)',
    }, 'Native form POST blocked by forbidCommit.');
  }
  if (review && world) {
    const liveHints =
      sensitive && typeof sensitive === 'object' && 'hints' in sensitive && Array.isArray((sensitive as { hints?: unknown }).hints)
        ? ((sensitive as { hints: unknown[] }).hints.filter((h): h is string => typeof h === 'string'))
        : [];
    if (!sensitive || typeof sensitive !== 'object' || !('flags' in sensitive) ||
        !('text' in sensitive) || typeof sensitive.text !== 'string' ||
        reviewChanged(world, node, mode === 'enter', sensitive.text, isLikelyCommitLabel, liveHints,
          'href' in sensitive && typeof sensitive.href === 'string' ? sensitive.href : undefined)) throw unavailable();
    sensitive = sensitive.flags;
  }
  if (typeof sensitive !== 'number' || !Number.isInteger(sensitive) || sensitive < 0 || sensitive > 31) throw unavailable();
  if (sensitive === observed) return;
  if (!node) throw unavailable();
  throw new CommitGateError('control', node.idx, {
    ...node.guard, requiresConfirmation: true, reason: 'COMMIT_GATE(FORM_ACTION_CHANGED)',
  }, 'The action changed. Observe the page again before confirming.');
}
