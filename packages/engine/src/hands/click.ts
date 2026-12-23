import { mkRef, sleep, type CdpSession } from '@cyclade/cdp-core';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { waitForDialogMotion } from './dialog-review';

/** Stabilise brièvement un nœud dans le viewport puis exécute un clic CDP vérifié (Shadow + OOPIF natifs). */
export async function performClick(
  cdp: CdpSession,
  world: CycladeWorld,
  node: CycladeNode,
  beforePress?: () => Promise<void>,
): Promise<{ ok: boolean; method: string }> {
  const a = node.atom;
  if (a.backendId > 0) {
    const ref = mkRef(a.backendId, a.frameSessionId ?? null);
    await waitForDialogMotion(cdp, a);
    await cdp.clickNode(ref, 'direct', beforePress);
    if (!beforePress && a.tag === 'LABEL' && a.isNativeCheckRadio && a.checked !== null && !a.disabled) {
      const wasChecked = a.checked ? 'true' : 'false';
      await cdp
        .callOnNode(
          a.backendId,
          `function() {
            const c = this && this.tagName === 'LABEL' ? this.control : null;
            if (!c || c.disabled || (c.type !== 'checkbox' && c.type !== 'radio')) return false;
            if (Boolean(c.checked) === ${wasChecked}) {
              c.click();
              return true;
            }
            return false;
          }`,
          a.frameSessionId ?? null,
        )
        .catch(() => false);
    }
    return { ok: true, method: 'cdp-clickNode' };
  }

  if (beforePress) throw new Error('Scoped click requires a live control.');
  const vv = world.visualViewport;
  const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  const vw = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : world.viewport.width;
  const vh = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : world.viewport.height;
  let [vx, vy, nw, nh] = a.vpRect;
  vx -= vvOx;
  vy -= vvOy;
  const [dx, dy] = a.docRect;
  if (vy < 4 || vy + nh > vh - 4) {
    const targetY = Math.max(0, Math.round(dy - vh * 0.35));
    await cdp.send('Runtime.evaluate', { expression: `window.scrollTo(0, ${targetY})`, returnByValue: true }).catch(() => null);
    await sleep(55);
    const syRes = (await cdp
      .send('Runtime.evaluate', {
        expression: '(()=>{const v=window.visualViewport;return [window.scrollX||0,window.scrollY||0,v?v.offsetLeft||0:0,v?v.offsetTop||0:0]})()',
        returnByValue: true,
      })
      .catch(() => null)) as { result?: { value?: number[] } } | null;
    const [sxNow, syNow, oxNow, oyNow] = Array.isArray(syRes?.result?.value) ? syRes.result.value : [0, 0, 0, 0];
    vx = dx - sxNow - oxNow;
    vy = dy - syNow - oyNow;
  }
  const cx = Math.max(2, Math.min(vw - 2, Math.round(vx + nw * 0.5)));
  const cy = Math.max(2, Math.min(vh - 2, Math.round(vy + nh * 0.5)));
  await cdp.dispatchMouse('mouseMoved', cx, cy, { button: 'none', clickCount: 0 });
  await cdp.dispatchMouse('mousePressed', cx, cy, { button: 'left', buttons: 1, clickCount: 1 });
  await sleep(20);
  await cdp.dispatchMouse('mouseReleased', cx, cy, { button: 'left', buttons: 0, clickCount: 1 });
  return { ok: true, method: `cdp-mouse(${cx},${cy})` };
}

export async function performToggle(
  cdp: CdpSession,
  world: CycladeWorld,
  node: CycladeNode,
  desired?: boolean,
  beforePress?: () => Promise<void>,
  skipPostRead = false,
): Promise<{ ok: boolean; checked: boolean; method: string; previous?: boolean | null }> {
  const ref = mkRef(node.atom.backendId, node.atom.frameSessionId ?? null);
  const before = await cdp.readControlContactState(ref);
  const cur = before?.checked ?? before?.pressed ?? Boolean(node.atom.checked);
  if (desired !== undefined && (before?.indeterminate || (!before && node.atom.indeterminate))) {
    return { ok: false, checked: cur, method: 'toggle-mixed' };
  }
  if (desired !== undefined && cur === desired && (before?.checked != null || before?.pressed != null)) {
    return { ok: true, checked: cur, method: 'already-set' };
  }
  if (before?.disabled || node.atom.disabled) return { ok: false, checked: cur, method: 'disabled' };
  const changed = new Error('Toggle state changed before dispatch.');
  let method = 'toggle-changed';
  try {
    await performClick(cdp, world, node, async () => {
      await beforePress?.();
      const live = await cdp.readControlContactState(ref);
      if (desired !== undefined && live?.indeterminate) {
        method = 'toggle-mixed';
        throw changed;
      }
      if (
        !live ||
        live.disabled ||
        !!live.indeterminate !== !!before?.indeterminate ||
        (live.checked ?? live.pressed) !== (before?.checked ?? before?.pressed)
      ) {
        throw changed;
      }
    });
  } catch (error) {
    if (error !== changed) throw error;
    return { ok: false, checked: cur, method };
  }
  const previous = before?.indeterminate ? null : cur;
  if (skipPostRead) {
    return { ok: true, checked: desired ?? !cur, method: 'toggle-click', previous };
  }
  await sleep(30);
  const after = await cdp.readControlContactState(ref);
  const now = after?.checked ?? after?.pressed;
  if (now == null) return { ok: false, checked: cur, method: 'toggle-unverified', previous };
  const ok = desired === undefined ? now !== previous : now === desired;
  return {
    ok,
    checked: now,
    method: ok ? 'toggle-click' : 'toggle-unverified',
    previous,
  };
}
