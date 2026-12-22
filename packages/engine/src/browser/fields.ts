import { randomUUID } from 'node:crypto';
import type { CdpSession } from '@cyclade/cdp-core';
import { isControlValueOpticallyVisible, type CycladeNode, type CycladeWorld } from '../brain/world';
import { evaluateEffectiveCommitGuard } from '../commit-gate';
import { isOneTimeCode } from '../labels';
import { redactTaintedText } from '../lens/project1d';
import { foldedLabels } from '../retina/control-identity';
import { declaredWrites } from '../retina/form-action';
import { renderedControlText } from '../retina/rendered-text';
import { detectLiteralSecret, isSensitiveFieldLabel } from '../webmcp/schema';
import { CycladeError } from './errors';

/** Exact visible label and public single-line values. An empty from denotes an empty input. */
export interface FieldEdit {
  label: string;
  from: string;
  to: string;
}

const normalize = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim();

function confidential(label: string, autocomplete = ''): boolean {
  return (
    isSensitiveFieldLabel(label) ||
    isOneTimeCode(label, autocomplete) ||
    /\b(?:pin|otp|passcode|cc|card|carte|password|security code|identifiant)\b/i.test(label) ||
    /(?:^|\s)(?:cc-\S+|current-password|new-password|username|webauthn)(?:$|\s)/i.test(autocomplete)
  );
}

/** Copy before yielding. Never put a caller's string into a diagnostic. */
export function parseFieldEdits(fields: readonly FieldEdit[]): FieldEdit[] {
  const invalid = () =>
    new TypeError('Expected 2–8 distinct public text or number fields with label, from and to.');
  if (!Array.isArray(fields) || fields.length < 2 || fields.length > 8) throw invalid();
  const labels = new Set<string>();
  const result: FieldEdit[] = [];
  for (const field of fields) {
    if (
      !field ||
      typeof field !== 'object' ||
      Array.isArray(field) ||
      Object.keys(field).sort().join() !== 'from,label,to'
    )
      throw invalid();
    const { label, from, to } = field;
    if (
      [label, from, to].some(
        (s) =>
          typeof s !== 'string' ||
          s.length > 96 ||
          /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s) ||
          s !== normalize(s) ||
          detectLiteralSecret(s) ||
          s.includes('{{'),
      ) ||
      !label ||
      confidential(label) ||
      labels.has(label) ||
      !to ||
      from === to
    )
      throw invalid();
    labels.add(label);
    result.push({ label, from, to });
  }
  return result;
}

/** Resolve every name before looking at values. A duplicate with a different value still counts. */
export function visibleFields(
  world: CycladeWorld,
  edits: readonly FieldEdit[],
  done: number,
  masked: ReadonlySet<number>,
  secrets: ReadonlySet<string>,
  original?: readonly CycladeNode[],
): CycladeNode[] {
  const stop = () => fieldInterruption('perception');
  if (
    world.blockingOverlay ||
    world.pageSignals?.antiBot?.blocked ||
    (world.pageSignals?.httpStatus ?? 0) >= 400
  )
    throw stop();
  const fields = new Map<string, CycladeNode | null>();
  const labels = new Map<number, CycladeNode>();
  for (const n of world.nodes) {
    const a = n.atom;
    if (
      a.frameDepth ||
      a.frameSessionId ||
      a.frameOwnerBackendId ||
      !a.inViewport ||
      a.occluded ||
      a.opticallyInvisible
    )
      continue;
    if (a.tag === 'LABEL') labels.set(a.backendId, n);
    if (!a.isNativeInput && !a.isNativeSelect && !a.isEditable) continue;
    const label = normalize(world.labelOf(n.idx));
    fields.set(label, fields.has(label) ? null : n);
  }
  return edits.map(({ label, from, to }, i) => {
    const n = fields.get(label);
    if (!n) throw stop();
    const a = n.atom;
    const expected = i < done ? to : from;
    const [x, y, w, h] = a.vpRect;
    if (
      !n.interactive ||
      a.tag !== 'INPUT' ||
      !a.isNativeInput ||
      !/^(?:text|number)?$/.test(a.inputType) ||
      a.inShadowDom === 'closed' ||
      a.isClipped ||
      a.roleAttr ||
      a.hasPopup ||
      a.pointerNone ||
      a.disabled ||
      a.hasBgImage ||
      a.backendId <= 0 ||
      masked.has(a.backendId) ||
      n.role40 === 'PASSWORD_INPUT' ||
      confidential([label, a.domId, a.domName, a.placeholder].join(' '), a.autocomplete) ||
      [label, from, to].some((s) => redactTaintedText(s, secrets) !== s) ||
      a.externalLabelBids?.length !== 1 ||
      n.valueOpticallyHidden ||
      !isControlValueOpticallyVisible(a) ||
      x < 0 ||
      y < 0 ||
      x + w > world.viewport.width ||
      y + h > world.viewport.height ||
      a.valeur !== expected ||
      (n.liveValue != null && n.liveValue !== expected) ||
      (a.inputType === 'number' && !/^-?\d+(?:\.\d+)?$/.test(to))
    )
      throw stop();
    const src = labels.get(a.externalLabelBids[0])?.atom;
    if (
      foldedLabels.get(a) !== label &&
      (!src || src.isClipped || src.ariaLabelOnly || normalize(src.texte) !== label)
    )
      throw stop();
    const first = original?.[i].atom;
    if (
      first &&
      (a.backendId !== first.backendId ||
        a.inShadowDom !== first.inShadowDom ||
        a.inputType !== first.inputType ||
        a.externalLabelBids[0] !== first.externalLabelBids?.[0] ||
        a.domId !== first.domId ||
        a.domName !== first.domName)
    )
      throw stop();
    const guard = evaluateEffectiveCommitGuard(world, n);
    if (guard.isDisabled || guard.requiresConfirmation) throw stop();
    return n;
  });
}

// Runtime handles stay inside a single named isolated world. Page listeners
// still run, but cannot override native getters, event dispatch or the setter.
// The only candidates are the identities already chosen by Retina. Additional
// labels can veto the operation, never nominate a replacement.
const BIND_FIELDS = String.raw`function(url, spec, automatic, native, externalTasks, ...refs) {
  const declared = ${declaredWrites};
  const caption = ${renderedControlText};
  const clean = s => s.normalize('NFC').replace(/\s+/gu,' ').trim();
  const names = new Set(spec.map(s => s.label));
  const entry = window.navigation?.currentEntry?.id;
  const targets = spec.map((s, i) => {
    const input = refs[2*i];
    const label = refs[2*i+1];
    // At each boundary Chromium retargets focus and hit tests to the host.
    // Pin the entire chain, including any outer component around the field.
    const path = [input];
    let root = input.getRootNode();
    while (root instanceof ShadowRoot) {
      path.push(root.host);
      root = root.host.getRootNode();
    }
    return { input, label, owner: input.form, path, s };
  });
  const hasShadow = spec.some(s => s.shadow);
  const locked = ':disabled,[inert],[hidden],[aria-disabled="true" i],[aria-readonly="true" i],[aria-hidden="true" i]';
  // closest() stops at the current tree. A slot can put the field under a
  // busy or inert panel that is not an ancestor of its host in the DOM.
  const inside = (el, selector) => {
    if (!hasShadow) return el.closest(selector);
    const seen = new Set();
    for (let node = el; node; node = node.assignedSlot || node.parentElement || node.getRootNode().host) {
      if (seen.has(node) || node.matches(selector)) return true;
      seen.add(node);
    }
    return false;
  };
  const inReach = ({input, label, path, s}, x, y) => {
    if (s.shadow !== (path.length > 1) || label.getRootNode() !== input.getRootNode() ||
        inside(input, locked)) return false;
    for (const [i, el] of path.entries()) {
      const root = el.getRootNode();
      const host = path[i+1];
      if (host ? !(root instanceof ShadowRoot && root.mode === 'open' && root.host === host)
               : root !== document) return false;
      if ((i && el.matches('[disabled],[readonly]')) ||
          declared(el.tagName, key => el.getAttribute(key) ?? undefined) ||
          root.elementFromPoint(x,y) !== el) return false;
    }
    return true;
  };
  // A debounced validator can be busy without an active request or a DOM
  // mutation. A form owner may be outside the input's ancestor chain.
  const pending = '[aria-busy="true" i],[data-loading="true" i]';
  const busy = ({ input, label, owner }) =>
    inside(input, pending) || inside(label, pending) || (owner && inside(owner, pending));
  const visible = el => {
    const c = getComputedStyle(el);
    if (c.visibility !== 'visible' || c.webkitTextSecurity !== 'none' ||
        +c.opacity < 0.25 || parseFloat(c.fontSize) < 6 ||
        c.color === 'rgba(0, 0, 0, 0)' || c.webkitTextFillColor === 'rgba(0, 0, 0, 0)') return false;
    return el.checkVisibility?.({ checkOpacity:true, checkVisibilityCSS:true }) ?? el.getClientRects().length > 0;
  };
  // Re-scan on each check. Focus handlers can create a new component with
  // the same visible label, even outside the original fields' subtrees.
  function* labels() {
    if (!hasShadow) return yield* document.getElementsByTagName('label');
    const scopes = [document];
    for (const scope of scopes) {
      const tree = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT);
      for (let el; (el = tree.nextNode());) {
        if (el.shadowRoot instanceof ShadowRoot) scopes.push(el.shadowRoot);
        if (el instanceof HTMLLabelElement) yield el;
      }
    }
  }
  const valid = done => {
    if (location.href !== url || entry !== window.navigation?.currentEntry?.id) return false;
    for (const [i, target] of targets.entries()) {
      const {input: el, label, owner, s} = target;
      if (!(el instanceof HTMLInputElement) || !el.isConnected || el.form !== owner || busy(target) ||
          el.type !== s.type || el.id !== s.id || el.name !== s.name || el.autocomplete !== s.autocomplete ||
          el.value !== (i < done ? s.to : s.from) || el.readOnly || el.validity.badInput || el.list ||
          inside(label, '[inert],[hidden],[aria-hidden="true" i]') ||
          el.labels?.length !== 1 || el.labels[0] !== label || clean(caption(label) ?? '') !== s.label ||
          (el.maxLength >= 0 && s.to.length > el.maxLength) || !visible(el) || !visible(label)) return false;
      const r = el.getBoundingClientRect();
      if (r.x < 0 || r.y < 0 || r.width < 16 || r.height < 8 || r.right > innerWidth || r.bottom > innerHeight ||
          !inReach(target, r.x+r.width/2,r.y+r.height/2)) return false;
    }
    for (const label of labels()) {
      if (targets.some(t => t.label === label) || !label.control) continue;
      const text = caption(label);
      if (text !== null && !names.has(clean(text))) continue;
      const r = label.control.getBoundingClientRect();
      if (r.width && r.height && r.right > 0 && r.bottom > 0 && r.x < innerWidth && r.y < innerHeight &&
          visible(label) && visible(label.control)) return false;
    }
    return true;
  };
  // Chromium uses a document-wide sequence for each of timers and frames.
  // This is an implementation detail. Only use gaps to add observation time.
  // Cancel just our markers. Never inspect a callback or patch the page.
  const timerMarker = (scope = window) => {
    const id = scope.setTimeout(() => {}, 1000);
    scope.clearTimeout(id);
    return id;
  };
  // Delayed scheduler tasks have no timer ID. A local declaration is a
  // positive hint only. Never fetch, evaluate or return a script.
  const taskHint = () => {
    if (typeof globalThis.scheduler?.postTask !== 'function') return false;
    let remaining = 262144, visited = 0;
    const mentionsTask = value => {
      if (!value || value.length > remaining) return false;
      remaining -= value.length;
      return value.includes('postTask');
    };
    const controls = new Set(targets.flatMap(({path, owner}) => [...path, owner]));
    for (const control of controls) {
      if (!control) continue;
      for (const event of ['focus','focusin','beforeinput','input','change','blur','focusout']) {
        if (mentionsTask(control.getAttribute('on' + event))) return true;
      }
    }
    for (const script of document.scripts) {
      if (++visited > 64) break;
      if (script.hasAttribute('src') || !script.firstChild) continue;
      if (script.type && !/^(?:module|(?:text|application)\/(?:java|ecma)script)$/i.test(script.type.trim())) continue;
      const source = script.firstChild;
      if (source.nodeType !== Node.TEXT_NODE || source.length > remaining) continue;
      if (mentionsTask(source.data)) return true;
    }
    return false;
  };
  const delayedTasks = automatic && !native && (externalTasks || taskHint());
  // Same-origin frames have independent timer sequences. Compare only
  // markers in the same live document, without touching inaccessible frames.
  const childTimers = () => {
    const samples = [], queue = [window];
    let remaining = 8;
    for (const parent of queue) {
      for (let i = 0; i < parent.length; i++) {
        if (!remaining--) return samples;
        try {
          const child = parent[i];
          const doc = child.document;
          samples.push({child, doc, id: timerMarker(child)});
          queue.push(child);
        } catch {}
      }
    }
    return samples;
  };
  const frameMarker = () => {
    const id = requestAnimationFrame(() => {});
    cancelAnimationFrame(id);
    return id;
  };
  let startTimer, children;
  let frameQueued = false;
  const step = function(done) {
    // A preflight veto is also followed by a quiet-window check. Give it
    // fresh markers so it cannot inherit another edit's pending timers.
    if (automatic && done < targets.length) {
      startTimer = timerMarker();
      children = childTimers();
    }
    if (!valid(done)) return false;
    if (done === targets.length) return targets.map(({input}) =>
      !input.validity.valid || input.getAttribute('aria-invalid') === 'true');
    const {input, path, s} = targets[done];
    const focused = () => path.every(el => el.getRootNode().activeElement === el);
    const ready = () => focused() && valid(done);
    const frame = automatic && frameMarker();
    input.focus({preventScroll:true});
    const init = {inputType:'insertReplacementText',data:s.to,bubbles:true,composed:true};
    if (!ready() || !input.dispatchEvent(new InputEvent('beforeinput',{...init,cancelable:true})) || !ready()) return false;
    input.value = s.to;
    if (input.value !== s.to) return false;
    input.dispatchEvent(new InputEvent('input',init));
    if (!input.isConnected || input.value !== s.to) return false;
    input.dispatchEvent(new Event('change',{bubbles:true}));
    if (focused()) input.blur();
    // Sample frames only during the gesture. An unrelated animation loop
    // should not slow down every field while we wait for the next paint.
    if (automatic) frameQueued = frameMarker() !== frame + 1;
    return input.isConnected && input.value === s.to;
  };
  step.scheduled = own => {
    const before = startTimer;
    // Test the isolated world's scheduler without invoking site code. Some
    // Chromium builds expose postTask but omit its timeline events.
    const schedulerProbe = native && typeof globalThis.scheduler?.postTask === 'function';
    if (schedulerProbe) {
      const controller = new AbortController();
      scheduler.postTask(() => {}, {signal: controller.signal, delay: 1}).catch(() => {});
      controller.abort();
    }
    startTimer = timerMarker();
    const gap = frameQueued || startTimer !== before + own + 1 || children.some(({child, doc, id}) => {
      try { return child.document !== doc || timerMarker(child) !== id + 1; }
      catch { return true; }
    });
    frameQueued = false;
    return {first:before, last:startTimer, gap, possible:delayedTasks, schedulerProbe};
  };
  // This method stays in the isolated world. A floating label may still be
  // moving after blur, without any DOM mutations or application requests.
  const active = a => a.pending || a.playState === 'running';
  step.moving = () => targets.some(t => busy(t) ||
    t.input.getAnimations().some(active) || t.label.getAnimations({subtree:true}).some(active));
  return step;
}`;

export function fieldInterruption(reason: 'document' | 'contact' | 'network' | 'pending' | 'perception') {
  return new CycladeError('FIELD_CHANGED', 'Check the form before any further edit.', { reason });
}

export async function fieldContext(cdp: CdpSession) {
  const { executionContextId } = (await cdp.send('Page.createIsolatedWorld', {
    frameId: cdp.getMainFrameId(),
    worldName: 'cyclade-fields',
  })) as { executionContextId: number };
  return executionContextId;
}

// Search only completed responses already held by Chromium. A matching
// line can contain application code. Never keep it, log it or put it in a
// result. Absence of a match cannot relax the normal settling checks.
async function externalTaskHint(cdp: CdpSession, url: string): Promise<boolean> {
  const document = URL.parse(url);
  if (!document || !/^https?:$/.test(document.protocol)) return false;
  let remaining = 262144;
  const searches: Promise<boolean>[] = [];
  for (const entry of cdp.network) {
    const meta = entry.topScript;
    if (!meta || meta.epoch !== cdp.hardNavEpoch || !entry.done || entry.error ||
        entry.method !== 'GET' || entry.status !== 200 || meta.bytes <= 0 || meta.bytes > remaining ||
        !/javascript|ecmascript/i.test(entry.mime ?? '')) continue;
    const src = URL.parse(entry.url);
    if (!src || src.origin !== document.origin || src.protocol !== document.protocol) continue;
    remaining -= meta.bytes;
    searches.push(cdp.send('Network.searchInResponseBody', {
      requestId: entry.requestId, query: 'postTask', caseSensitive: true,
    }, 350).then(response => Boolean((response as { result?: unknown[] }).result?.length), () => false));
    if (searches.length === 8) break;
  }
  return (await Promise.all(searches)).some(Boolean);
}

/** Pin both elements of each association. One synchronous renderer call per
 * edit checks the whole group even across reentrant focus/beforeinput events. */
export async function bindFields(cdp: CdpSession, url: string, nodes: CycladeNode[], edits: FieldEdit[], automatic: boolean, native = false) {
  const objectGroup = 'cyclade-fields-' + randomUUID();
  const release = async () => {
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});
  };
  try {
    const [executionContextId, externalTasks] = await Promise.all([
      fieldContext(cdp), automatic && !native && externalTaskHint(cdp, url),
    ]);
    const spec = nodes.map(({ atom: a }, i) => ({
      ...edits[i],
      type: a.inputType || 'text',
      shadow: a.inShadowDom === 'open',
      id: a.domId || '',
      name: a.domName || '',
      autocomplete: a.autocomplete || '',
    }));
    const ids = nodes.flatMap(({ atom: a }) => [a.backendId, a.externalLabelBids![0]]);
    // Let every resolution finish before cleanup, even when a sibling vanished.
    const refs = await Promise.all(
      ids.map(async (backendNodeId) => {
        const result = (await cdp
          .send('DOM.resolveNode', { backendNodeId, executionContextId, objectGroup })
          .catch(() => null)) as { object?: { objectId?: string } } | null;
        return { objectId: result?.object?.objectId };
      }),
    );
    if (refs.some((ref) => !ref.objectId)) throw fieldInterruption('contact');
    const bound = (await cdp.send('Runtime.callFunctionOn', {
      executionContextId,
      objectGroup,
      functionDeclaration: BIND_FIELDS,
      arguments: [{ value: url }, { value: spec }, { value: automatic }, { value: native }, { value: externalTasks }, ...refs],
    })) as { result?: { objectId?: string } };
    const objectId = bound.result?.objectId;
    if (!objectId) throw fieldInterruption('contact');
    const step = async (done: number) => {
      const response = (await cdp
        .send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: 'function(done){return this(done)}',
          arguments: [{ value: done }],
          returnByValue: true,
        })
        .catch(() => null)) as { result?: { value?: unknown } } | null;
      return response?.result?.value;
    };
    return { step, release, executionContextId, objectId };
  } catch {
    await release();
    throw fieldInterruption('contact');
  }
}
