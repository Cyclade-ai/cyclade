import { randomUUID } from "node:crypto";
import type { CdpSession } from "@cyclade/cdp-core";
import { modalScope } from "./modal-scope";
import { clippedLinkMeta } from "./physics";
import { sanitizePerceptualText, type ChampPhysique } from "./physics-types";

export async function resolveClippedLinkText(cdp: CdpSession, champ: ChampPhysique): Promise<void> {
  const links = champ.atomes
    .filter((a) => clippedLinkMeta.has(a) && a.inViewport && !a.occluded && !a.frameDepth && !a.frameSessionId && a.backendId > 0)
    .slice(0, 48);
  if (!links.length) return;
  const frameId = cdp.getMainFrameId();
  if (!frameId) return;
  const objectGroup = 'cyclade-clipped-links-' + randomUUID();
  try {
    const { executionContextId } = (await cdp.send(
      'Page.createIsolatedWorld',
      { frameId, worldName: 'cyclade-clipped-links' },
      500,
    )) as { executionContextId: number };
    const refs = await Promise.all(
      links.map(async ({ backendId }) => {
        const node = (await cdp
          .send('DOM.resolveNode', { backendNodeId: backendId, executionContextId, objectGroup }, 500)
          .catch(() => null)) as { object?: { objectId?: string } } | null;
        return node?.object?.objectId ? { objectId: node.object.objectId } : { value: null };
      }),
    );
    const reply = (await cdp.send(
      'Runtime.callFunctionOn',
      {
        executionContextId,
        objectGroup,
        returnByValue: true,
        arguments: refs,
        functionDeclaration: `function(...nodes) {
          return nodes.map((el) => {
            if (!el || !el.isConnected || el.nodeType !== 1) return null;
            let clipLeft = -1e9, clipRight = 1e9;
            let hasEllipsis = false;
            let cur = el;
            for (let d = 0; cur && d < 12; d++, cur = cur.parentElement) {
              const cs = getComputedStyle(cur);
              if (cs.overflowX === 'hidden' || cs.overflowX === 'clip') {
                const r = cur.getBoundingClientRect();
                if (r.width <= 2 || r.height <= 2) return { text: '', truncated: true };
                if (r.left > clipLeft) clipLeft = r.left;
                if (r.right < clipRight) clipRight = r.right;
                if (cs.textOverflow === 'ellipsis') hasEllipsis = true;
              }
              const tag = cur.tagName;
              const role = (cur.getAttribute && cur.getAttribute('role')) || '';
              if (tag === 'TD' || tag === 'TH' || tag === 'BODY' || /^(?:cell|gridcell|rowheader|columnheader)$/i.test(role)) break;
            }
            if (!(clipRight > clipLeft + 8) || clipRight > 1e8) return null;
            const fs = parseFloat(getComputedStyle(el).fontSize || '14') || 14;
            const limitRight = clipRight - (hasEllipsis ? Math.max(8, fs * 0.75) : 1);
            if (limitRight <= clipLeft + 4) return { text: '', truncated: true };
            const range = document.createRange();
            const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            let out = '';
            let truncated = false;
            let tn;
            while ((tn = tw.nextNode())) {
              const data = tn.data || '';
              if (!data) continue;
              const p = tn.parentElement;
              if (p) {
                const pcs = getComputedStyle(p);
                if (pcs.display === 'none' || pcs.visibility === 'hidden' || parseFloat(pcs.opacity || '1') < 0.18) continue;
              }
              range.selectNodeContents(tn);
              const r = range.getBoundingClientRect();
              if (r.width <= 0 || r.height <= 0) continue;
              if (r.right <= clipLeft + 1) continue;
              if (r.left >= limitRight) { truncated = true; break; }
              if (r.right <= limitRight) {
                out += data;
                continue;
              }
              let lo = 0, hi = data.length;
              while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                range.setStart(tn, 0);
                range.setEnd(tn, mid);
                const mr = range.getBoundingClientRect();
                if (mr.right <= limitRight) lo = mid;
                else hi = mid - 1;
              }
              out += data.slice(0, lo);
              truncated = true;
              break;
            }
            return { text: out.replace(/\\s+/g, ' ').trim(), truncated };
          });
        }`,
      },
      600,
    )) as { result?: { value?: Array<{ text: string; truncated: boolean } | null> } };
    const results = reply.result?.value;
    if (!Array.isArray(results) || results.length !== links.length) return;
    for (let i = 0; i < links.length; i++) {
      const res = results[i];
      if (!res || typeof res.text !== 'string') continue;
      const clean = sanitizePerceptualText(res.text).clean.trim();
      if (!clean) {
        links[i].texte = '';
        links[i].opticallyInvisible = true;
      } else {
        links[i].texte = res.truncated ? `${clean}…` : clean;
      }
    }
  } catch {
    // Keep conservative proportional prefix on lost context.
  } finally {
    await cdp.send('Runtime.releaseObjectGroup', { objectGroup }, 500).catch(() => {});
  }
}

export function applyNativeModalOcclusion(
  champ: ChampPhysique,
  snap: unknown,
  modalRects: Array<[number, number, number, number]>,
): void {
  let inside = modalScope.get(champ);
  let dialogBid = 0;
  const matchingDialogs = champ.boites
    .filter(
      (box) =>
        box.tag === 'DIALOG' &&
        !box.frameSessionId &&
        modalRects.some(
          (rect) =>
            Array.isArray(rect) &&
            rect.length === 4 &&
            rect.every((n, i) => Number.isFinite(n) && Math.abs(box.vpRect[i] - n) < 4),
        ),
    )
    .sort((a, b) => b.paintOrder - a.paintOrder);
  if (matchingDialogs.length > 0) {
    dialogBid = matchingDialogs[0].backendId;
    matchingDialogs[0].zPlane = Math.max(1, matchingDialogs[0].zPlane);
  }
  if ((!inside || inside.size === 0) && dialogBid > 0) {
    const nodes = (
      snap as { documents?: { nodes?: { backendNodeId?: number[]; parentIndex?: number[] } }[] } | null
    )?.documents?.[0]?.nodes;
    const ids = nodes?.backendNodeId;
    const parents = nodes?.parentIndex;
    if (Array.isArray(ids) && Array.isArray(parents) && parents.length === ids.length) {
      const fallback = new Set<number>();
      for (let i = 0; i < ids.length; i++) {
        const parent = parents[i];
        if (ids[i] === dialogBid || (parent >= 0 && parent < i && fallback.has(ids[parent]))) {
          fallback.add(ids[i]);
        }
      }
      if (fallback.size > 0) inside = fallback;
    }
  }
  if (!inside || inside.size === 0) return;

  let occludedAny = false;
  let promotedModal = false;
  for (const a of champ.atomes) {
    const inModal =
      (!a.frameDepth && !a.frameSessionId && inside.has(a.backendId)) ||
      (a.frameOwnerBackendId !== undefined && a.frameOwnerBackendId > 0 && inside.has(a.frameOwnerBackendId));
    if (inModal) {
      if (a.zPlane < 1) {
        a.zPlane = 1;
        promotedModal = true;
      }
    } else {
      a.occluded = true;
      a.occludedRatio = 1;
      if (dialogBid > 0 && a.occludedBy === 0) a.occludedBy = dialogBid;
      a.zPlane = 0;
      occludedAny = true;
    }
  }
  if (occludedAny) {
    for (const a of champ.atomes) {
      const inModal =
        (!a.frameDepth && !a.frameSessionId && inside.has(a.backendId)) ||
        (a.frameOwnerBackendId !== undefined && a.frameOwnerBackendId > 0 && inside.has(a.frameOwnerBackendId));
      if (inModal) a.occludesOthers = true;
    }
  }
  if (promotedModal && !champ.plansZ.includes(1)) {
    champ.plansZ = [...new Set([...champ.plansZ, 1])].sort((a, b) => b - a);
  }
}
