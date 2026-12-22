import type { ChampPhysique, Rect } from './physics-types';
import { frameFieldView } from './evidence-store';

// Native dialogs often have no atom of their own. The backdrop may leave
// text legible behind a modal while the browser makes that text inert.
// A mismatch between the viewport probe and snapshot grants no evidence.
export const modalScope = frameFieldView('modalScope');

export function restrictModalEvidence(champ: ChampPhysique, snapshot: unknown, rects: Rect[]): void {
  const inside = new Set<number>();
  modalScope.set(champ, inside);
  if (rects.length > 16) return;
  const nodes = (
    snapshot as { documents?: { nodes?: { backendNodeId?: number[]; parentIndex?: number[] } }[] } | null
  )?.documents?.[0]?.nodes;
  const ids = nodes?.backendNodeId,
    parents = nodes?.parentIndex;
  if (!Array.isArray(ids) || !Array.isArray(parents) || parents.length !== ids.length) return;
  const dialogs = champ.boites.filter(
    (box) =>
      box.tag === 'DIALOG' &&
      !box.frameSessionId &&
      rects.some(
        (rect) =>
          Array.isArray(rect) &&
          rect.length === 4 &&
          rect.every((n, i) => Number.isFinite(n) && Math.abs(box.vpRect[i] - n) < 1),
      ),
  );
  // The foremost matching box is in the top layer. Do not infer membership
  // from overlap, neural region labels, or the order of the page's markup.
  if (dialogs.length !== rects.length) return;
  dialogs.sort((a, b) => b.paintOrder - a.paintOrder);
  if (!dialogs.length || dialogs[0].paintOrder === dialogs[1]?.paintOrder) return;
  const root = dialogs[0].backendId;
  if (!(root > 0)) return;
  for (let i = 0; i < ids.length; i++) {
    const parent = parents[i];
    if (ids[i] === root || (parent >= 0 && parent < i && inside.has(ids[parent]))) inside.add(ids[i]);
  }
}
