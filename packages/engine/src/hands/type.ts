import { FieldFocusError, mkRef, sleep, type CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode } from '../brain/world';
import { valueMatches } from './input-value';
import { performPress } from './keyboard';
import { replaceNumber } from './number';
import { setAriaSliderValue, setRangeSliderViaNativeProtocol } from './slider';

async function setInputViaNativeProtocol(
  cdp: CdpSession,
  backendId: number,
  sessionId: string | null,
  text: string,
  blur: boolean,
): Promise<string | null> {
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);
  const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = resolved?.object?.objectId;
  if (!oid) return null;

  try {
    await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      arguments: [{ value: text }, { value: blur }],
      functionDeclaration: `function(val, doBlur) {
      const raw = this;
      const root = (raw && raw.getRootNode && raw.getRootNode()) || document;
      const byId = (id) => (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);
      const el = (raw && raw.tagName === 'LABEL' && raw.control) ? raw.control
        : (raw && raw.tagName === 'LABEL' && raw.getAttribute('for') && byId(raw.getAttribute('for'))) ? byId(raw.getAttribute('for'))
        : raw;
      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
      try { el.focus(); } catch {}
      if (el.isContentEditable) {
        try {
          const r = document.createRange();
          r.selectNodeContents(el);
          const s = getSelection();
          s.removeAllRanges();
          s.addRange(r);
          document.execCommand('insertText', false, val);
        } catch {
          el.textContent = val;
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, cancelable: true, data: val, inputType: val ? 'insertText' : 'deleteContentBackward' }));
      } else {
        const prev = el.value;
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (desc && desc.set) desc.set.call(el, val); else el.value = val;
        const tracker = el._valueTracker;
        if (tracker && typeof tracker.setValue === 'function') tracker.setValue(prev);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, cancelable: true, data: val, inputType: val ? 'insertText' : 'deleteContentBackward' }));
        el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      }
      if (doBlur) { try { el.blur(); } catch {} }
    }`,
      returnByValue: true,
    }).catch(() => {});
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }

  await sleep(20);
  const st = await cdp.readControlContactState(mkRef(backendId, sessionId));
  return st?.value ?? null;
}

async function setVirtualEditorValue(
  cdp: CdpSession,
  backendId: number,
  sessionId: string | null,
  text: string,
  blur: boolean,
): Promise<{ ok: boolean; value: string; method: string } | null> {
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);
  const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = resolved?.object?.objectId;
  if (!oid) return null;

  type VirtualEditorProbe = {
    result?: {
      value?:
        | { kind: 'done'; ok: boolean; value: string; method: string }
        | { kind: 'kbd' }
        | null;
    };
  } | null;
  let probe: VirtualEditorProbe = null;
  try {
    probe = (await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      arguments: [{ value: text }, { value: blur }],
      functionDeclaration: `function(val, doBlur) {
      const el = this;
      if (!el) return null;
      const cm5 = el.closest && el.closest('.CodeMirror');
      if (cm5 && cm5.CodeMirror && typeof cm5.CodeMirror.setValue === 'function') {
        try { cm5.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
        try { cm5.CodeMirror.focus(); } catch {}
        cm5.CodeMirror.setValue(val);
        if (doBlur && typeof cm5.CodeMirror.getInputField === 'function') {
          try { cm5.CodeMirror.getInputField().blur(); } catch {}
        }
        const cur = typeof cm5.CodeMirror.getValue === 'function' ? String(cm5.CodeMirror.getValue()) : null;
        return { kind: 'done', ok: cur !== null, value: cur ?? '', method: 'virtual-editor-cm5' };
      }
      const aceHost = el.closest && el.closest('.ace_editor');
      if (aceHost && aceHost.env && aceHost.env.editor && typeof aceHost.env.editor.setValue === 'function') {
        try { aceHost.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
        try { aceHost.env.editor.focus(); } catch {}
        aceHost.env.editor.setValue(val, -1);
        const cur = typeof aceHost.env.editor.getValue === 'function' ? String(aceHost.env.editor.getValue()) : null;
        return { kind: 'done', ok: cur !== null, value: cur ?? '', method: 'virtual-editor-ace' };
      }
      const virtHost = (el.tagName === 'TEXTAREA' && cm5) || (el.closest && el.closest('.cm-editor, .monaco-editor'));
      const rSelf = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      const isClippedTa = el.tagName === 'TEXTAREA' && rSelf && (rSelf.width <= 4 || rSelf.height <= 4);
      if (virtHost || isClippedTa) {
        const host = virtHost || el.parentElement || el;
        try { host.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
        const hr = host.getBoundingClientRect();
        const root = el.getRootNode();
        const surface = root.elementFromPoint(hr.left + Math.min(hr.width * 0.5, 160), hr.top + Math.min(hr.height * 0.5, 80));
        if (!surface || !host.contains(surface) || (surface !== el && surface.closest('button,a,input,select,[role=button]'))) {
          return { kind: 'done', ok: false, value: '', method: 'virtual-editor-covered' };
        }
        try { el.focus({ preventScroll: true }); } catch {}
        return { kind: 'kbd' };
      }
      return null;
    }`,
      returnByValue: true,
    }).catch(() => null)) as VirtualEditorProbe;
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }

  const res = probe?.result?.value;
  if (!res) return null;
  if (res.kind === 'done') {
    if (!res.ok && res.method === 'virtual-editor-covered') {
      return { ok: false, value: res.value, method: 'virtual-editor-covered' };
    }
    await sleep(30);
    const ok = res.ok && valueMatches(text, res.value, false);
    return { ok, value: res.value, method: ok ? res.method : 'type-unverified' };
  }

  const focused = async () => (await cdp.readControlContactState(mkRef(backendId, sessionId)))?.focused;
  const lost = { ok: false, value: '', method: 'virtual-editor-focus-lost' };
  if (!(await focused())) return lost;
  await performPress(cdp, 'Control+a', sessionId);
  await performPress(cdp, 'Meta+a', sessionId);
  if (!(await focused())) return lost;
  await performPress(cdp, 'Backspace', sessionId);
  if (!(await focused())) return { ok: false, value: '', method: 'type-unverified' };
  if (text.length > 0) await sendFn('Input.insertText', { text });
  await sleep(35);
  const state = await cdp.readControlContactState(mkRef(backendId, sessionId));
  const value = state?.value ?? null;
  const ok = valueMatches(text, value, false);
  return { ok, value: value ?? '', method: ok ? 'virtual-editor-kbd' : 'type-unverified' };
}

/** Saisie adaptative framework-proof (CDP keys + CodeMirror/Ace/Monaco + React/Vue + contenteditable + sliders). */
export async function performType(
  cdp: CdpSession,
  node: CycladeNode,
  text: string,
  opts: {
    submit?: boolean;
    blur?: boolean;
    onKeysSent?: () => void;
    beforeSubmit?: () => Promise<void>;
    getAppRequestSeq?: () => number;
  } = {},
): Promise<{ ok: boolean; value: string; method: string; blocked?: string }> {
  const a = node.atom;
  const sessionId = a.frameSessionId ?? null;
  const ref = mkRef(a.backendId, sessionId);
  const ra = (a.roleAttr || '').toLowerCase();
  const isComboboxOrSearch =
    ra === 'combobox' ||
    ra === 'searchbox' ||
    (a.inputType || '').toLowerCase() === 'search' ||
    node.role40 === 'COMBOBOX_ASYNC' ||
    node.role40 === 'SEARCH_INPUT';
  const doBlur = opts.submit || isComboboxOrSearch ? false : opts.blur !== false;
  const submit = async () => {
    await opts.beforeSubmit?.();
    await performPress(cdp, 'Enter', sessionId);
  };

  const beforeSt = await cdp.readControlContactState(ref);
  if (!beforeSt?.connected) return { ok: false, value: '', method: 'field-detached', blocked: 'field_detached' };
  if (beforeSt?.disabled) return { ok: false, value: beforeSt.value, method: 'disabled', blocked: 'disabled' };
  if (beforeSt?.readOnly) return { ok: false, value: beforeSt.value, method: 'readonly', blocked: 'readonly' };

  const safeText = a.tag === 'INPUT' ? text.replace(/[\r\n]+/g, '') : text;

  if (a.inputType === 'number' || beforeSt.inputType === 'number') {
    const fail = (blocked: string) => ({ ok: false, value: '', method: 'cdp-number', blocked });
    if (
      a.tag !== 'INPUT' ||
      !a.isNativeInput ||
      a.inputType !== 'number' ||
      beforeSt.tag !== 'INPUT' ||
      beforeSt.inputType !== 'number'
    ) {
      return fail('field_changed');
    }
    const status = await replaceNumber(cdp, node, beforeSt.value, text, doBlur, !!opts.submit);
    if (status !== 'ok') {
      if (status === 'edit_unverified' || status === 'value_changed') {
        return { ok: false, value: '', method: 'type-unverified', blocked: status };
      }
      return fail(status);
    }
    opts.onKeysSent?.();
    await sleep(30);
    const current = await cdp.readControlContactState(ref).catch(() => null);
    if (!current?.connected || current.inputType !== 'number' || current.value !== text) {
      return { ok: false, value: '', method: 'type-unverified', blocked: 'value_changed' };
    }
    if (opts.submit) {
      if (!current.focused || current.readOnly || current.disabled) return fail('field_changed');
      await submit();
    }
    return { ok: true, value: text, method: opts.submit ? 'cdp-number+Enter' : 'cdp-number' };
  }

  if (a.tag === 'INPUT' && (a.inputType || '').toLowerCase() === 'range') {
    const rRes = await setRangeSliderViaNativeProtocol(cdp, a.backendId, sessionId, safeText);
    if (rRes) {
      if (rRes.ok && opts.submit) {
        await submit();
        rRes.method += '+Enter';
      }
      return rRes;
    }
  }

  if (ra === 'slider' || (node.role40 === 'RANGE_SLIDER' && a.tag !== 'INPUT')) {
    const sRes = await setAriaSliderValue(cdp, node, safeText);
    if (sRes) {
      if (sRes.ok && opts.submit) {
        await submit();
        sRes.method += '+Enter';
      }
      return sRes;
    }
  }

  if (a.tag === 'TEXTAREA' || (a.tag !== 'INPUT' && a.isEditable && beforeSt.isContentEditable)) {
    const vRes = await setVirtualEditorValue(cdp, a.backendId, sessionId, safeText, doBlur);
    if (vRes) {
      if (vRes.ok && opts.submit) {
        await submit();
        vRes.method += '+Enter';
      }
      return vRes;
    }
  }

  const native =
    (a.tag === 'INPUT' || a.tag === 'TEXTAREA') &&
    a.isNativeInput &&
    a.tag === beforeSt.tag &&
    !/^(?:button|submit|image|file|reset|radio|checkbox|hidden|range)$/i.test(beforeSt.inputType);
  if (!native && !(a.isEditable && beforeSt.isContentEditable)) {
    return { ok: false, value: '', method: 'not-editable', blocked: 'not_editable' };
  }
  const seqBeforeKeys = opts.getAppRequestSeq?.() ?? 0;
  let typedRes: { preBlurValue: string | null } | undefined;
  try {
    typedRes = await cdp.typeTextNode(ref, safeText, { blur: doBlur, strictOcclusion: true });
  } catch (error) {
    if (!(error instanceof FieldFocusError)) throw error;
    return { ok: false, value: '', method: 'cdp-keys', blocked: 'focus_changed' };
  }
  opts.onKeysSent?.();
  await sleep(30);
  const st1 = await cdp.readControlContactState(ref);
  const allowFormatting = a.inputType !== 'password' && node.role40 !== 'PASSWORD_INPUT';
  const matches = (value: string | null) => valueMatches(safeText, value, allowFormatting);
  let finalVal = st1?.value ?? null;
  let method = 'cdp-keys';

  if (safeText && !matches(finalVal) && isComboboxOrSearch && !sessionId) {
    const ae = (await cdp
      .send(
        'Runtime.evaluate',
        {
          expression: `(() => {
            let el = document.activeElement;
            let depth = 0;
            while (el && el.shadowRoot && el.shadowRoot.activeElement && depth < 12) {
              el = el.shadowRoot.activeElement;
              depth++;
            }
            if (!el) return null;
            const v = typeof el.value === 'string' ? el.value : (el.isContentEditable ? (el.innerText || '') : '');
            return { tag: el.tagName, val: String(v || '') };
          })()`,
          returnByValue: true,
        },
        1500,
      )
      .catch(() => null)) as { result?: { value?: { tag: string; val: string } | null } } | null;
    const activeVal = ae?.result?.value?.val ?? '';
    if (matches(activeVal)) {
      finalVal = activeVal;
      method = 'cdp-keys-spawned-input';
    }
  }

  const appSeqAdvanced = opts.getAppRequestSeq ? opts.getAppRequestSeq() !== seqBeforeKeys : false;
  const changedBeforeBlur =
    typedRes?.preBlurValue !== null &&
    typedRes?.preBlurValue !== undefined &&
    typedRes.preBlurValue !== beforeSt.value;
  if (!matches(finalVal)) {
    // Only invoke the native-protocol fallback when the field stayed completely unchanged
    // both before and after blur (`finalVal === beforeSt.value && !changedBeforeBlur`) AND no app XHR/fetch
    // fired during `typeTextNode` (prevents double server POST AND double synchronous blur-commit!).
    if (finalVal === beforeSt.value && !changedBeforeBlur && !appSeqAdvanced) {
      const after2 = await setInputViaNativeProtocol(cdp, a.backendId, sessionId, safeText, doBlur);
      if (after2 !== null) {
        finalVal = after2;
        method = 'native-protocol';
      }
    } else {
      method = 'type-unverified';
    }
  }

  if (!matches(finalVal)) return { ok: false, value: finalVal ?? '', method: 'type-unverified' };
  if (opts.submit) {
    if (isComboboxOrSearch) await sleep(65);
    await submit();
    method += '+Enter';
  }

  return { ok: true, value: finalVal ?? '', method };
}
