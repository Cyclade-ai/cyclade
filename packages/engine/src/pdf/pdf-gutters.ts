import type { PdfPositionedItem } from './types';

/** A vertical empty strip shared by consecutive lines, with text on both sides. */
export interface Gutter {
  x0: number;
  x1: number;
  top: number;
  bottom: number;
}

/** Lines that must share the strip. Word gaps of justified text do not line up that long. */
const MIN_ROWS = 5;
const MAX_ROWS = 400;
/** A column holds sentences. A bullet, a section number or a page number does not make one. */
const MIN_COLUMN_PT = 60;

/**
 * Finds the gutters of tight columns. The distance between two words says
 * little: 8 points separate two columns here and two justified words there.
 * The same empty strip on five lines in a row does tell them apart.
 */
export function findGutters(items: readonly PdfPositionedItem[], bodySize: number): Gutter[] {
  const rowTol = Math.max(2, bodySize * 0.58);
  const minGap = Math.max(4.5, bodySize * 0.45);
  const rows: { y: number; bottom: number; spans: [number, number][] }[] = [];
  for (const it of [...items].sort((a, b) => a.y - b.y)) {
    const row = rows[rows.length - 1];
    if (row && it.y - row.y <= rowTol) {
      row.spans.push([it.x, it.x + it.w]);
      row.bottom = Math.max(row.bottom, it.y + it.h);
    } else if (rows.length < MAX_ROWS) rows.push({ y: it.y, bottom: it.y + it.h, spans: [[it.x, it.x + it.w]] });
  }
  for (const row of rows) row.spans.sort((a, b) => a[0] - b[0]);

  /** The widest part of `[x0, x1]` that the row leaves empty, and whether text stands on both sides. */
  const freeIn = (row: (typeof rows)[number], x0: number, x1: number) => {
    let best: [number, number] | null = null;
    let from = x0;
    const keep = (to: number) => {
      if (to - from >= minGap && (!best || to - from > best[1] - best[0])) best = [from, to];
    };
    for (const [a, b] of row.spans) {
      if (b <= from || a >= x1) continue;
      keep(a);
      from = Math.max(from, b);
    }
    keep(x1);
    const strip = best as [number, number] | null;
    if (!strip) return null;
    const mid = (strip[0] + strip[1]) / 2;
    return { strip, both: row.spans.some((s) => s[1] <= mid) && row.spans.some((s) => s[0] >= mid) };
  };

  /** Width of the unbroken text next to the strip, on its narrower side. */
  const columnWidth = (row: (typeof rows)[number], x0: number, x1: number): number => {
    let left = x0;
    for (let i = row.spans.length - 1; i >= 0; i--) {
      const [a, b] = row.spans[i];
      if (b <= x0 + 1 && left - b < (left === x0 ? Infinity : minGap)) left = Math.min(left, a);
    }
    let right = x1;
    for (const [a, b] of row.spans) if (a >= x1 - 1 && a - right < (right === x1 ? Infinity : minGap)) right = Math.max(right, b);
    return Math.min(x0 - left, right - x1);
  };

  const found: Gutter[] = [];
  for (let r = 0; r < rows.length; r++) {
    let end = rows[r].spans[0][1];
    for (const [a, b] of rows[r].spans) {
      const gap: [number, number] = [end, a];
      end = Math.max(end, b);
      if (gap[1] - gap[0] < minGap) continue;
      const mid = (gap[0] + gap[1]) / 2;
      if (found.some((g) => mid > g.x0 - 1 && mid < g.x1 + 1 && rows[r].y >= g.top && rows[r].y <= g.bottom)) continue;
      let strip = gap;
      const both = [r];
      for (let k = r + 1; k < rows.length; k++) {
        if (rows[k].y - rows[k - 1].bottom > bodySize * 3) break;
        const free = freeIn(rows[k], strip[0], strip[1]);
        if (!free) break;
        strip = free.strip;
        if (free.both) both.push(k);
      }
      if (both.length < MIN_ROWS) continue;
      const widths = both.map((k) => columnWidth(rows[k], strip[0], strip[1])).sort((m, n) => m - n);
      if (widths[widths.length >> 1] < MIN_COLUMN_PT) continue;
      found.push({ x0: strip[0], x1: strip[1], top: rows[r].y, bottom: rows[both[both.length - 1]].y });
    }
  }
  return found;
}
