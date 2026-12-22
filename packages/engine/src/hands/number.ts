import type { CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode } from '../brain/world';
import { sensitiveSubmissions } from '../retina/control-identity';
import { declaredWrites } from '../retina/form-action';

// A CDP insertText following select() is not enough. A beforeinput listener
// can redirect it to another field. Run preflight, selection and the one
// native edit synchronously, in the element's own isolated frame context.
// execCommand does not send beforeinput here. Give the app one explicit veto.
const REPLACE = `function(previous, text, blur, submit, observed) {
  const input = this;
  if (!(input instanceof HTMLInputElement)) return 'field_detached';
  const probe = document.createElement('input');
  probe.type = 'number';
  probe.value = text;
  if (probe.value !== text || (text !== '' && !Number.isFinite(probe.valueAsNumber))) return 'invalid_number';
  const root = input.getRootNode(), form = input.form, id = input.id, name = input.name;
  const url = location.href;
  const declared = (${declaredWrites});
  const ready = focused => {
    if (!input.isConnected || input.type !== 'number' || input.form !== form || input.id !== id ||
        input.name !== name || location.href !== url || input.getRootNode() !== root ||
        input.value !== previous || input.validity.badInput || input.readOnly || input.matches(':disabled') ||
        !input.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return false;
    let flags = 0;
    for (let p = input; p; p = p.parentElement) {
      if (!(p instanceof HTMLFormElement)) flags |= declared(p.tagName,k => p.getAttribute(k) ?? undefined);
    }
    if (flags !== observed) return false;
    for (let p = input; p; p = p.assignedSlot || p.parentElement || p.getRootNode().host) {
      if (p.matches('[inert],[hidden],[aria-disabled="true" i],[aria-readonly="true" i],[aria-hidden="true" i]')) return false;
    }
    const rect = input.getBoundingClientRect();
    const x = rect.x + rect.width/2, y = rect.y + rect.height/2;
    for (let el = input; el; el = el.getRootNode().host) {
      const scope = el.getRootNode();
      if (scope.elementFromPoint(x,y) !== el || (focused && scope.activeElement !== el)) return false;
    }
    return true;
  };
  if (!ready(false)) return 'field_changed';
  if (text === previous && !submit) return 'ok';
  input.focus({preventScroll:true});
  if (!ready(true)) return 'field_changed';
  if (text === previous) return 'ok';
  const event = new InputEvent('beforeinput', {
    inputType:'insertReplacementText', data:text, bubbles:true, composed:true, cancelable:true
  });
  if (!input.dispatchEvent(event)) return 'edit_cancelled';
  if (!ready(true)) return 'field_changed';
  input.select();
  if (!ready(true)) return 'field_changed';
  if (!(text === '' ? document.execCommand('delete') : document.execCommand('insertText', false, text))) return 'edit_refused';
  if (blur && input.isConnected && root.activeElement === input) input.blur();
  return input.isConnected && input.type === 'number' && input.value === text ? 'ok' : 'value_changed';
}`;

export async function replaceNumber(
  cdp: CdpSession, node: CycladeNode, previous: string, text: string, blur: boolean, submit: boolean,
): Promise<string> {
  const atom = node.atom;
  const frameId = atom.frameId || cdp.getMainFrameId();
  if (!frameId) return 'field_detached';
  const session = atom.frameSessionId;
  const send = (method: string, params: Record<string, unknown>) =>
    session ? cdp.sendTo(session, method, params) : cdp.send(method, params);
  let objectId: string | undefined;
  try {
    if (!await cdp.bringIntoView(atom.backendId, session)) return 'field_unreachable';
    const { executionContextId } = await send('Page.createIsolatedWorld', {
      frameId, worldName: 'cyclade-number',
    }) as { executionContextId: number };
    if (!executionContextId) return 'field_detached';
    const target = await send('DOM.resolveNode', {
      backendNodeId: atom.backendId, executionContextId,
    }) as { object?: { objectId?: string } };
    objectId = target.object?.objectId;
    if (!objectId) return 'field_detached';
    const result = await send('Runtime.callFunctionOn', {
      objectId, functionDeclaration: REPLACE, returnByValue: true,
      arguments: [previous,text,blur,submit,sensitiveSubmissions.get(atom) ?? 0].map(value => ({ value })),
    }) as { result?: { value?: string } };
    return result.result?.value ?? 'edit_unverified';
  } catch {
    // The edit may have happened. Never send another edit to recover.
    return 'edit_unverified';
  } finally {
    if (objectId) void send('Runtime.releaseObject', { objectId }).catch(() => {});
  }
}
