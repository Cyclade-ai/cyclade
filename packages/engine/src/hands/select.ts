import type { CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { selectFromList } from './combobox';
import { performType } from './type';

const PICK_OPTION = String.raw`(options, want, caption = o => o.innerText, allowPartial = true) => {
  const clean = s => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const stripSym = s => clean(s).replace(/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D•·‣⁃\-–—\s]+/u, '');
  const fold = s => clean(s).toLowerCase().normalize('NFD')
    .replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, '$1').normalize('NFC');
  const label = o => o.tagName === 'OPTION' ? o.label : caption(o);
  const value = o => o.tagName === 'OPTION' ? o.value : o.getAttribute('data-value') ?? o.getAttribute('value');
  const w = clean(want);
  if (!w) return null;
  const choices = options.map(o => ({o, name:clean(label(o)), bare:stripSym(label(o)), key:value(o)}));
  let hits = choices.filter(c => c.name === w || c.bare === w || c.key === w);
  const q = fold(w);
  if (!hits.length) hits = choices.filter(c => fold(c.name) === q || fold(c.bare) === q || fold(c.key) === q);
  if (!hits.length && allowPartial && !/\p{N}/u.test(q)) hits = choices.filter(c => fold(c.name).includes(q));
  if (!hits.length) return null;
  if (hits.length !== 1 || hits[0].o.closest(':disabled,[disabled],[aria-disabled="true" i],[inert]')) return false;
  return hits[0].o;
}`;

/** Sélection d'option sur `<select>` natif, `<select>` Shadow DOM recouvert, OU combobox/listbox personnalisé. */
export async function performSelect(
  cdp: CdpSession,
  _world: CycladeWorld,
  node: CycladeNode,
  option: string,
  beforePress?: () => Promise<void>,
  getAppRequestSeq?: () => number,
): Promise<{ ok: boolean; value: string; method: string }> {
  const a = node.atom;
  const sessionId = a.frameSessionId ?? null;
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);

  if (!option.trim() || a.disabled) return { ok: false, value: '', method: 'select-unavailable' };
  const native = a.tag === 'SELECT' || a.isNativeSelect;
  if (!native) {
    const shadowTarget = (await sendFn('DOM.resolveNode', { backendNodeId: a.backendId }).catch(() => null)) as {
      object?: { objectId?: string };
    } | null;
    const shadowOid = shadowTarget?.object?.objectId;
    if (shadowOid) {
      try {
        let shadowEvalThrew = false;
        const shadowRes = (await sendFn('Runtime.callFunctionOn', {
          objectId: shadowOid,
          arguments: [{ value: option }],
          awaitPromise: true,
          functionDeclaration: `async function(want) {
          const pick = ${PICK_OPTION};
          const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
          if (!this || !this.isConnected) return null;
          const r0 = this.getBoundingClientRect();
          const a0 = r0.width * r0.height;
          if (!a0) return null;
          const overlaps = (el) => {
            const r = el.getBoundingClientRect();
            const area = r.width * r.height;
            if (!area || r.width < 20 || r.height < 14 || area > 4 * a0) return false;
            const ix = Math.max(0, Math.min(r.right, r0.right) - Math.max(r.left, r0.left));
            const iy = Math.max(0, Math.min(r.bottom, r0.bottom) - Math.max(r.top, r0.top));
            return ix * iy >= 0.5 * Math.min(area, a0);
          };
          const roots = [];
          if (this.shadowRoot) roots.push(this.shadowRoot);
          let cur = this.parentElement || (this.getRootNode && this.getRootNode().host) || null;
          for (let i = 0; i < 3 && cur; i++) {
            roots.push(cur);
            if (cur.shadowRoot) roots.push(cur.shadowRoot);
            cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
          }
          let sel = null;
          for (const rt of roots) {
            for (const cand of rt.querySelectorAll('select')) {
              if (cand.isConnected && overlaps(cand)) { sel = cand; break; }
            }
            if (sel) break;
          }
          if (!sel) return null;
          if (sel.closest(':disabled,[disabled],[aria-disabled="true" i],[aria-busy="true" i],[inert]')) return { found: true, ok: false, val: '' };
          const hit = pick(Array.from(sel.options), want);
          if (!hit) return { found: true, ok: false, val: sel.value };
          if (hit.selected) return { found: true, ok: true, val: hit.label.trim() || hit.value };
          if (sel.multiple && sel.selectedOptions.length) return { found: true, ok: false, val: '' };
          const label = hit.label, key = hit.value, prev = sel.value;
          sel.selectedIndex = hit.index;
          const tr = sel._valueTracker;
          if (tr && typeof tr.setValue === 'function') tr.setValue(prev);
          sel.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          sel.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          await wait(35);
          const ok = sel.isConnected && sel.options[sel.selectedIndex] === hit && hit.label === label && hit.value === key;
          return { found: true, dispatched: true, ok, val: ok ? hit.label.trim() || hit.value : sel.value };
        }`,
          returnByValue: true,
        }).catch(() => { shadowEvalThrew = true; return null; })) as { exceptionDetails?: unknown; result?: { value?: { found: boolean; dispatched?: boolean; ok: boolean; val: string } | null } } | null;
        if (shadowEvalThrew || shadowRes?.exceptionDetails) {
          return { ok: false, value: '', method: 'select-unverified' };
        }
        const picked = shadowRes?.result?.value;
        if (picked?.found) {
          return {
            ok: !!picked.ok,
            value: picked.val ?? '',
            method: picked.dispatched && !picked.ok ? 'select-unverified' : 'shadow-native-select',
          };
        }
      } finally {
        void sendFn('Runtime.releaseObject', { objectId: shadowOid }).catch(() => {});
      }
    }
    return selectFromList(
      cdp,
      node,
      option,
      PICK_OPTION,
      () => performType(cdp, node, option, { blur: false, getAppRequestSeq }),
      beforePress,
    );
  }

  const method = 'native-select';
  const target = (await sendFn('DOM.resolveNode', { backendNodeId: a.backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = target?.object?.objectId;
  if (!oid) return { ok: false, value: '', method };
  try {
    let pickEvalThrew = false;
    const pickRes = (await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      arguments: [{ value: option }],
      awaitPromise: true,
      functionDeclaration: `async function(want) {
      const pick = ${PICK_OPTION};
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      if (this.tagName !== 'SELECT' || !this.isConnected ||
          this.closest(':disabled,[disabled],[aria-disabled="true" i],[aria-busy="true" i],[inert]')) return { ok:false, val:'' };
      const hit = pick(Array.from(this.options), want);
      if (!hit) return { ok: false, val: this.value };
      if (hit.selected) return { ok: true, val: hit.label.trim() || hit.value };
      if (this.multiple && this.selectedOptions.length) return { ok: false, val: '' };
      const label = hit.label, key = hit.value;
      const prev = this.value;
      this.selectedIndex = hit.index;
      const tr = this._valueTracker;
      if (tr && typeof tr.setValue === 'function') tr.setValue(prev);
      this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      await wait(35);
      const ok = this.isConnected && this.options[this.selectedIndex] === hit && hit.label === label && hit.value === key;
      return { dispatched: true, ok, val: ok ? hit.label.trim() || hit.value : this.value };
    }`,
      returnByValue: true,
    }).catch(() => { pickEvalThrew = true; return null; })) as { exceptionDetails?: unknown; result?: { value?: { dispatched?: boolean; ok: boolean; val: string } } } | null;
    if (pickEvalThrew || pickRes?.exceptionDetails) return { ok: false, value: '', method: 'select-unverified' };
    const picked = pickRes?.result?.value;
    return {
      ok: !!picked?.ok,
      value: picked?.val ?? '',
      method: picked?.dispatched && !picked.ok ? 'select-unverified' : method,
    };
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }
}
