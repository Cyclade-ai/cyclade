import type { CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { hasActionReviews, reviewChanged } from './action-reviews';
import { CommitGateError, isLikelyCommitLabel } from '../hands/hands';
import { dialogActivation, dialogStillMatches } from '../hands/dialog-review';
import { sensitiveEnter, sensitiveSubmissions } from '../retina/control-identity';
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
  // Only collect a bounded activation label. Never pass the host's
  // vocabulary to the renderer or return a text field value.
  const finish = (flags, target) => {
    if (!review) return flags;
    let text = '';
    if (tagOf(target) === 'INPUT' && /^(submit|button|reset)$/.test(target.type)) {
      text = target.value;
    } else if (matchesOf(target, 'button,a,[role="button"],[role="link"]')) {
      text = (${renderedControlText})(target);
      if (text === null) return null;
    }
    return { flags, text: text.slice(0, 512) };
  };
  if (!el) return finish(0, null);
  if (!connectedOf(el)) return null;
  const doc = ownerDocOf(el);
  let flags = activation(el);
  // A label can activate a different control. Preserve the checks for the
  // original click target as well as those for its native submitter.
  if (forbid && mode === 'click' && !submitter(el)) {
    const owner = closestOf(el, 'button,label');
    const control = tagOf(owner) === 'LABEL' ? owner.control : owner;
    if (submitter(control)) {
      flags |= activation(control);
      el = control;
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
      (mode === 'enter' && atom?.isNativeInput))));
  const dialog = world && node && mode !== 'edit' && dialogActivation(world, node, mode === 'enter');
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
  if (dialog && world && node && !await dialogStillMatches(cdp, world, node, dialog, mode === 'click')) {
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
    if (!sensitive || typeof sensitive !== 'object' || !('flags' in sensitive) ||
        !('text' in sensitive) || typeof sensitive.text !== 'string' ||
        reviewChanged(world, node, mode === 'enter', sensitive.text, isLikelyCommitLabel)) throw unavailable();
    sensitive = sensitive.flags;
  }
  if (typeof sensitive !== 'number' || !Number.isInteger(sensitive) || sensitive < 0 || sensitive > 31) throw unavailable();
  if (sensitive === observed) return;
  if (!node) throw unavailable();
  throw new CommitGateError('control', node.idx, {
    ...node.guard, requiresConfirmation: true, reason: 'COMMIT_GATE(FORM_ACTION_CHANGED)',
  }, 'The action changed. Observe the page again before confirming.');
}
