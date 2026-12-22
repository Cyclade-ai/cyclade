import type { CycladeWorld, CycladeNode } from '../brain/world';

/** Reassemble syntax highlighting from audited glyph boxes. No DOM text fallback. */
export function visibleCodeLines(world: CycladeWorld, excluded?: ReadonlySet<number>) {
  const groups = new Map<string, CycladeNode[]>();
  const lines = new Map<number, { ids: number[]; text: string }>();
  for (const n of world.nodes) {
    const a = n.atom;
    if (
      !a.preBlockId ||
      n.interactive ||
      !a.texte ||
      a.ariaLabelOnly ||
      a.externalLabelBids?.length ||
      excluded?.has(a.backendId) ||
      !a.inViewport ||
      a.isClipped ||
      a.occluded ||
      a.opticallyInvisible ||
      a.optique.strikethrough ||
      a.optique.opacity < 0.25 ||
      a.optique.fontSize < 6 ||
      a.optique.contrast < 1.8 ||
      a.hasBgImage ||
      a.tableCell ||
      a.zPlane !== 0
    )
      continue;
    const [x, y, w, h] = a.vpRect;
    if (
      w < 2 ||
      h < 2 ||
      x < 0 ||
      y < 0 ||
      x + w > world.viewport.width ||
      y + h > world.viewport.height ||
      h > 1.8 * a.optique.fontSize
    )
      continue;
    const key = JSON.stringify([a.frameSessionId, a.frameId, a.preBlockId, a.preLineId]);
    const group = groups.get(key);
    if (group) group.push(n);
    else groups.set(key, [n]);
  }
  for (const block of groups.values()) {
    if (block.length < 2 || block.length > 600) continue;
    block.sort((a, b) => a.atom.vpRect[1] - b.atom.vpRect[1] || a.atom.vpRect[0] - b.atom.vpRect[0]);
    const rowBuckets: CycladeNode[][] = [];
    for (const n of block) {
      const y = n.atom.vpRect[1];
      const tol = Math.max(3, n.atom.optique.fontSize * 0.35);
      const last = rowBuckets[rowBuckets.length - 1];
      if (last && Math.abs(y - last[0].atom.vpRect[1]) <= tol) last.push(n);
      else rowBuckets.push([n]);
    }
    for (const group of rowBuckets) {
      if (group.length < 2 || group.length > 200) continue;
      group.sort((a, b) => a.atom.vpRect[0] - b.atom.vpRect[0]);
      let text = '',
        right = 0;
      let ids: number[] = [];
      const flush = () => {
        if (ids.length > 1 && text.length <= 800) lines.set(ids[0], { ids, text });
        ids = [];
        text = '';
      };
      for (const { idx, atom } of group) {
        const [x, , w] = atom.vpRect;
        const gap = x - right;
        if (gap < -1 || gap > atom.optique.fontSize * 3.5) flush();
        if (text && (gap > 2 || text === '>>>')) text += ' ';
        text += atom.texte.trim();
        ids.push(idx);
        right = x + w;
      }
      flush();
    }
  }
  return lines;
}
