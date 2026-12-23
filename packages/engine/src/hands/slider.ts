import { sleep, type CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode } from '../brain/world';
import { performPress } from './keyboard';

export async function setRangeSliderViaNativeProtocol(
  cdp: CdpSession,
  backendId: number,
  sessionId: string | null,
  targetText: string,
): Promise<{ ok: boolean; value: string; method: string } | null> {
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);
  const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = resolved?.object?.objectId;
  if (!oid) return null;

  let r: { result?: { value?: { ok: boolean; value: string; method: string } | null } } | null = null;
  let evalThrew = false;
  try {
    r = (await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      arguments: [{ value: targetText }],
      awaitPromise: true,
      functionDeclaration: `async function(rawTarget) {
      const el = this;
      if (!el || el.tagName !== 'INPUT' || String(el.type || '').toLowerCase() !== 'range') return null;
      const numOf = (s) => {
        const cleaned = String(s ?? '').replace(/,/g, '');
        const m = cleaned.match(/-?\\d+(?:\\.\\d+)?/);
        return m ? parseFloat(m[0]) : NaN;
      };
      const want = numOf(rawTarget);
      if (!Number.isFinite(want)) return { ok: false, value: el.getAttribute('aria-valuetext') || el.value, method: 'range-nan' };

      const min = Number.isFinite(parseFloat(el.min)) ? parseFloat(el.min) : 0;
      const max = Number.isFinite(parseFloat(el.max)) ? parseFloat(el.max) : 100;
      const stepRaw = parseFloat(el.step);
      const step = Number.isFinite(stepRaw) && stepRaw > 0 ? stepRaw : 1;
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');

      const thumbPoint = (v) => {
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 100, height: 20 };
        const ratio = max > min ? Math.max(0, Math.min(1, (v - min) / (max - min))) : 0.5;
        return {
          clientX: Math.round(rect.left + rect.width * ratio),
          clientY: Math.round(rect.top + rect.height * 0.5),
        };
      };

      const firePointer = (type, pt, buttons) => {
        try {
          if (typeof PointerEvent === 'function') {
            el.dispatchEvent(new PointerEvent(type, {
              bubbles: true, cancelable: true, composed: true,
              pointerId: 1, pointerType: 'mouse', isPrimary: true,
              button: 0, buttons, clientX: pt.clientX, clientY: pt.clientY,
            }));
          }
        } catch {}
      };
      const fireMouse = (type, pt, buttons) => {
        try {
          el.dispatchEvent(new MouseEvent(type, {
            bubbles: true, cancelable: true, composed: true,
            button: 0, buttons, clientX: pt.clientX, clientY: pt.clientY,
          }));
        } catch {}
      };

      const applyRaw = (v, fireChange) => {
        const clamped = Math.max(min, Math.min(max, v));
        const snapped = el.step === 'any' ? clamped : min + Math.round((clamped - min) / step) * step;
        const sVal = String(Number(snapped.toFixed(6)));
        const prev = el.value;
        if (desc && desc.set) desc.set.call(el, sVal); else el.value = sVal;
        const tr = el._valueTracker;
        if (tr && typeof tr.setValue === 'function') tr.setValue(prev);
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        if (fireChange) el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        return snapped;
      };

      const commitRelease = async (snapped) => {
        const pt = thumbPoint(snapped);
        await new Promise((res) => {
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => requestAnimationFrame(res));
          } else {
            setTimeout(res, 24);
          }
        });
        firePointer('pointerup', pt, 0);
        fireMouse('mouseup', pt, 0);
        try { el.dispatchEvent(new Event('touchend', { bubbles: true, composed: true })); } catch {}
      };

      try { el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
      try { el.focus(); } catch {}
      const startPt = thumbPoint(Number.isFinite(parseFloat(el.value)) ? parseFloat(el.value) : min);
      firePointer('pointerdown', startPt, 1);
      fireMouse('mousedown', startPt, 1);

      const vtBefore = el.getAttribute('aria-valuetext');
      const vtNumBefore = numOf(vtBefore);
      const rawNumBefore = parseFloat(el.value);
      const looksIndexed =
        vtBefore !== null &&
        Number.isFinite(vtNumBefore) &&
        Number.isFinite(rawNumBefore) &&
        (Math.abs(vtNumBefore - rawNumBefore) >= 1 || /[$€£¥%]/.test(vtBefore));

      if (looksIndexed && max > min) {
        const vMin = (applyRaw(min, false), numOf(el.getAttribute('aria-valuetext')));
        const vMax = (applyRaw(max, false), numOf(el.getAttribute('aria-valuetext')));
        if (Number.isFinite(vMin) && Number.isFinite(vMax) && vMax !== vMin) {
          const asc = vMax > vMin;
          let lo = min;
          let hi = max;
          let bestIdx = min;
          let bestDiff = Infinity;
          for (let iter = 0; iter < 14; iter++) {
            const mid = min + Math.round(((lo + hi) * 0.5 - min) / step) * step;
            applyRaw(mid, false);
            const cur = numOf(el.getAttribute('aria-valuetext'));
            if (Number.isFinite(cur)) {
              const diff = Math.abs(cur - want);
              if (diff < bestDiff) { bestDiff = diff; bestIdx = mid; }
              if (diff < 0.01) break;
              if ((asc && cur < want) || (!asc && cur > want)) lo = Math.min(max, mid + step);
              else hi = Math.max(min, mid - step);
            } else {
              break;
            }
            if (lo > hi) break;
          }
          const finalSnap = applyRaw(bestIdx, true);
          await commitRelease(finalSnap);
          const curVt = numOf(el.getAttribute('aria-valuetext'));
          const ok = Number.isFinite(curVt) && Math.abs(curVt - want) < 1e-6;
          return {
            ok,
            value: el.getAttribute('aria-valuetext') || el.value,
            method: ok ? 'range-valuetext-bsearch' : 'slider-unverified',
          };
        }
      }

      const finalSnap = applyRaw(want, true);
      await commitRelease(finalSnap);
      const actual = el.valueAsNumber;
      const ok = el.isConnected && Number.isFinite(actual) && Math.abs(actual - want) < 1e-6;
      return {
        ok,
        value: el.getAttribute('aria-valuetext') || el.value,
        method: ok ? 'range-native' : 'slider-unverified',
      };
    }`,
      returnByValue: true,
    }).catch(() => { evalThrew = true; return null; })) as { result?: { value?: { ok: boolean; value: string; method: string } | null } } | null;
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }

  if (evalThrew) return { ok: false, value: '', method: 'slider-unverified' };
  return r?.result?.value ?? null;
}

/** Pilote universellement un curseur ARIA personnalisé (`role="slider"`) via `cdp.dispatchMouse` + clavier OOPIF-safe. */
export async function setAriaSliderValue(
  cdp: CdpSession,
  node: CycladeNode,
  targetText: string,
): Promise<{ ok: boolean; value: string; method: string } | null> {
  const a = node.atom;
  const sessionId = a.frameSessionId ?? null;
  const sendFn = sessionId
    ? (m: string, p?: Record<string, unknown>) => cdp.sendTo(sessionId, m, p)
    : (m: string, p?: Record<string, unknown>) => cdp.send(m, p);

  const cleaned = String(targetText ?? '').replace(/,/g, '');
  const mNum = cleaned.match(/-?\d+(?:\.\d+)?/);
  if (!mNum) return null;
  const wantRaw = parseFloat(mNum[0]);
  if (!Number.isFinite(wantRaw)) return null;

  const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: a.backendId }).catch(() => null)) as {
    object?: { objectId?: string };
  } | null;
  const oid = resolved?.object?.objectId;
  if (!oid) return null;

  try {
    const readState = async () => {
      const r = (await sendFn('Runtime.callFunctionOn', {
        objectId: oid,
        functionDeclaration: `function() {
        const el = this;
        if (!el) return null;
        const num = (v, fb) => { const n = parseFloat(String(v ?? '')); return Number.isFinite(n) ? n : fb; };
        const min = num(el.getAttribute('aria-valuemin'), 0);
        const max = num(el.getAttribute('aria-valuemax'), 100);
        const rawNow = el.getAttribute('aria-valuenow');
        const vt = el.getAttribute('aria-valuetext') || '';
        let now = parseFloat(String(rawNow ?? ''));
        if (!Number.isFinite(now)) {
          const mm = vt.replace(/,/g, '').match(/-?\\d+(?:\\.\\d+)?/);
          now = mm ? parseFloat(mm[0]) : min;
        }
        const sr = el.getBoundingClientRect();
        const orient = String(el.getAttribute('aria-orientation') || 'horizontal').toLowerCase();
        let trackEl = null;
        let p = el.parentElement;
        for (let depth = 0; p && p !== document.body && p !== document.documentElement && depth < 6; depth++, p = p.parentElement) {
          const pr = p.getBoundingClientRect();
          if (orient === 'vertical') {
            if (pr.height >= Math.max(80, sr.height * 2.5) && pr.height <= 900 && pr.width <= 180) { trackEl = p; break; }
          } else {
            if (pr.width >= Math.max(80, sr.width * 2.5) && pr.width <= 960 && pr.height <= 180) { trackEl = p; break; }
          }
        }
        if (!trackEl) {
          trackEl = (el.closest && el.closest('[data-part="control"], [data-part="track"], [role="group"], .noUi-target, .rc-slider, .MuiSlider-root')) || el.parentElement;
        }
        const tr = trackEl ? trackEl.getBoundingClientRect() : sr;
        const vv = window === window.top ? window.visualViewport : null;
        const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
        const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
        return {
          min, max, now,
          str: vt || String(rawNow ?? now),
          orientation: orient,
          thumb: [sr.left + sr.width * 0.5 - vvOx, sr.top + sr.height * 0.5 - vvOy],
          track: [tr.left - vvOx, tr.top - vvOy, tr.width, tr.height],
        };
      }`,
        returnByValue: true,
      }).catch(() => null)) as {
        result?: {
          value?: {
            min: number;
            max: number;
            now: number;
            str: string;
            orientation: string;
            thumb: [number, number];
            track: [number, number, number, number];
          } | null;
        };
      } | null;
      return r?.result?.value ?? null;
    };

    await sendFn('Runtime.callFunctionOn', {
      objectId: oid,
      functionDeclaration: `function() { try { this.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); this.focus(); } catch {} }`,
      returnByValue: true,
    }).catch(() => null);
    await sendFn('DOM.focus', { backendNodeId: a.backendId }).catch(() => null);

    const st0 = await readState();
    if (!st0) return null;
    if (wantRaw < st0.min || wantRaw > st0.max) return { ok: false, value: st0.str, method: 'aria-slider-out-of-range' };
    const want = wantRaw;

    if (Math.abs(st0.now - want) < 1e-6) {
      return { ok: true, value: st0.str, method: 'aria-slider-already-set' };
    }

    let cur = st0.now;
    let curStr = st0.str;
    let usedDrag = false;
    const isVert = st0.orientation === 'vertical';
    const trackLen = isVert ? st0.track[3] : st0.track[2];

    // Step 1: drag thumb via unified `cdp.dispatchMouse`
    if (!sessionId && trackLen >= 40 && st0.max > st0.min) {
      const ratio = Math.max(0, Math.min(1, (want - st0.min) / (st0.max - st0.min)));
      const sx = Math.round(st0.thumb[0]);
      const sy = Math.round(st0.thumb[1]);
      const tx = Math.round(isVert ? sx : st0.track[0] + st0.track[2] * ratio);
      const ty = Math.round(isVert ? st0.track[1] + st0.track[3] * (1 - ratio) : sy);
      if (sx > 0 && sy > 0 && (Math.abs(tx - sx) >= 2 || Math.abs(ty - sy) >= 2)) {
        await cdp.dispatchMouse('mouseMoved', sx, sy, { button: 'none', clickCount: 0 }).catch(() => null);
        await cdp.dispatchMouse('mousePressed', sx, sy, { button: 'left', buttons: 1, clickCount: 1 }).catch(() => null);
        const steps = 6;
        for (let s = 1; s <= steps; s++) {
          const ix = Math.round(sx + ((tx - sx) * s) / steps);
          const iy = Math.round(sy + ((ty - sy) * s) / steps);
          await cdp.dispatchMouse('mouseMoved', ix, iy, { button: 'left', buttons: 1, clickCount: 0 }).catch(() => null);
          await sleep(10);
        }
        await cdp.dispatchMouse('mouseReleased', tx, ty, { button: 'left', buttons: 0, clickCount: 1 }).catch(() => null);
        await sleep(35);
        const stDrag = await readState();
        if (stDrag && Math.abs(stDrag.now - cur) > 1e-6) {
          cur = stDrag.now;
          curStr = stDrag.str;
          usedDrag = true;
        }
      }
    }

    // Step 2: bounded keyboard fine adjustment (OOPIF-routed via sessionId)
    if (Math.abs(cur - want) >= 1e-6) {
      await sendFn('DOM.focus', { backendNodeId: a.backendId }).catch(() => null);
      if (want <= st0.min && !usedDrag) {
        await performPress(cdp, 'Home', sessionId);
        const st = await readState();
        if (st) { cur = st.now; curStr = st.str; }
      } else if (want >= st0.max && !usedDrag) {
        await performPress(cdp, 'End', sessionId);
        const st = await readState();
        if (st) { cur = st.now; curStr = st.str; }
      } else {
        const span = Math.max(1, st0.max - st0.min);
        const incKey = isVert ? 'ArrowUp' : 'ArrowRight';
        const decKey = isVert ? 'ArrowDown' : 'ArrowLeft';
        let noImprove = 0;
        for (let i = 0; i < 24; i++) {
          const diff = want - cur;
          const distBefore = Math.abs(diff);
          if (distBefore < 1e-6) break;
          const bigJump = distBefore >= Math.max(10, span * 0.14);
          const key = diff > 0 ? (bigJump ? 'PageUp' : incKey) : (bigJump ? 'PageDown' : decKey);
          await performPress(cdp, key, sessionId);
          let st = await readState();
          if (!st) break;
          if (Math.abs(st.now - cur) < 1e-6 && bigJump) {
            await performPress(cdp, diff > 0 ? incKey : decKey, sessionId);
            st = await readState();
            if (!st) break;
          }
          const distAfter = Math.abs(want - st.now);
          const moved = Math.abs(st.now - cur) > 1e-6;
          cur = st.now;
          curStr = st.str;
          if (!moved || distAfter >= distBefore) {
            noImprove++;
            if (noImprove >= 2) break;
          } else {
            noImprove = 0;
          }
          if ((diff > 0 && cur > want && !bigJump) || (diff < 0 && cur < want && !bigJump)) break;
        }
      }
    }

    const ok = Math.abs(cur - want) < 1e-6;
    return {
      ok,
      value: curStr,
      method: ok ? (usedDrag ? 'aria-slider-drag+keys' : 'aria-slider-keys') : 'slider-unverified',
    };
  } finally {
    void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
  }
}
