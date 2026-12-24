/**
 * Optical PDF text-item filter and viewport normalizer.
 *
 * Cross-checks every `page.getTextContent()` item fail-closed against the
 * operator-list `PdfAntiIpiAudit` runs (blocking op-list truncation bombs,
 * overlaid same-coordinate text, and hidden regions while salvaging visible
 * fragments of partially covered lines) and projects surviving items into
 * top-left viewport coordinates.
 */

import { sanitizePerceptualText } from '../retina/physics-types';
import { boxesOverlap, type Box4 } from './pdf-graphics';
import type { PdfAntiIpiReason, PdfAntiIpiStats, PdfPositionedItem } from './types';

export interface AuditedPdfRun {
  text: string;
  /** User-space bounding box `[minX, minY, maxX, maxY]` of this painted text run. */
  box: Box4;
  ux: number;
  uy: number;
  uw: number;
  uh: number;
  visible: boolean;
  reason?: PdfAntiIpiReason;
}

export interface PdfAntiIpiAudit {
  runs: AuditedPdfRun[];
  stats: PdfAntiIpiStats;
}

const MIN_VISIBLE_FONT_PT = 3.0;

export function normAuditText(s: string): string {
  return s
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\uFB05/g, 'st')
    .replace(/\uFB06/g, 'st')
    .replace(/\s+/g, '')
    .toLowerCase();
}

export interface RawPdfTextItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  fontName?: string;
}

/**
 * Filters `page.getTextContent()` items using the optical `PdfAntiIpiAudit` (fail-closed,
 * including on truncated op-lists and overlaid same-coordinate attacks) and maps surviving
 * items into top-left viewport coordinates via `convertToViewportPoint`.
 */
export function filterAndNormalizePdfItems(
  rawItems: readonly RawPdfTextItem[],
  styles: Record<string, { fontFamily?: string }> | undefined,
  audit: PdfAntiIpiAudit,
  convertToViewportPoint: (x: number, y: number) => [number, number],
  viewportW: number,
  viewportH: number,
  opts: { allowInvisibleOcr?: boolean } = {},
): { items: PdfPositionedItem[]; stats: PdfAntiIpiStats } {
  const stats: PdfAntiIpiStats = {
    ...audit.stats,
    byReason: { ...audit.stats.byReason },
  };
  const allowOcrBypass = Boolean(opts.allowInvisibleOcr) && audit.stats.suppressedInvisibleOcr > 0;

  // Fail-closed: if the page's operator list produced ZERO visible runs (including op-list padding bombs
  // or pages containing exclusively hidden text), admit ZERO items from `getTextContent()`.
  const visibleRuns = audit.runs.filter((r) => r.visible || (allowOcrBypass && r.reason === 'invisible_tr3'));
  if (visibleRuns.length === 0) {
    return { items: [], stats };
  }

  if (allowOcrBypass) stats.admittedInvisibleOcr = audit.stats.suppressedInvisibleOcr;
  const visibleNorms = visibleRuns.map((r) => normAuditText(r.text));
  const items: PdfPositionedItem[] = [];
  const coveredRuns = audit.runs.filter((r) => r.reason === 'covered');
  const salvaged = new Set<AuditedPdfRun>();

  /** Adds a text, moved from bottom-left page coordinates to the top-left viewport. */
  const place = (
    str: string, ux: number, uy: number, along: [number, number], up: [number, number], uh: number, bold: boolean,
  ): void => {
    const corners = [[0, 0], along, up, [along[0] + up[0], along[1] + up[1]]].map(([dx, dy]) => convertToViewportPoint(ux + dx, uy + dy));
    const vx = Math.min(...corners.map((c) => c[0]));
    const vy = Math.min(...corners.map((c) => c[1]));
    const vw = Math.max(...corners.map((c) => c[0])) - vx;
    const vh = Math.max(...corners.map((c) => c[1])) - vy;
    if (vx + vw < -2 || vx > viewportW + 2 || vy + vh < -2 || vy > viewportH + 2) return;
    // Use the true font height `uh`: the bbox of a vertical margin stamp would make it a fake H1.
    items.push({ str, x: Math.max(0, vx), y: Math.max(0, vy), w: vw, h: uh, ...(bold ? { bold: true } : {}) });
  };

  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];
    if (typeof it.str !== 'string' || !it.str.trim() || !Array.isArray(it.transform) || it.transform.length < 6) {
      continue;
    }
    const san = sanitizePerceptualText(it.str);
    if (san.stripped) stats.unicodeStripped++;
    const clean = san.clean;
    if (!clean.trim()) continue;

    const tr = it.transform;
    const ux = Number(tr[4]) || 0;
    const uy = Number(tr[5]) || 0;
    const tr0 = Number(tr[0]) || 0;
    const tr1 = Number(tr[1]) || 0;
    const tr2 = Number(tr[2]) || 0;
    const tr3 = Number(tr[3]) || 0;
    const lenX = Math.hypot(tr0, tr1);
    const lenY = Math.hypot(tr2, tr3);
    const uh = typeof it.height === 'number' && it.height > 0 ? it.height : lenY || lenX;
    const uw = typeof it.width === 'number' && Number.isFinite(it.width) ? Math.max(0, it.width) : 0;

    // Hard font-height & zero-horizontal-scale (`0 Tz`) gate
    if (uh < MIN_VISIBLE_FONT_PT || (uw <= 0.4 && clean.trim().length >= 2)) {
      continue;
    }

    // Build true 4-corner item bbox in user-space (rotation-safe!)
    const bx = lenX > 1e-6 ? (tr0 / lenX) * Math.max(uw, 1) : Math.max(uw, 1);
    const by = lenX > 1e-6 ? (tr1 / lenX) * Math.max(uw, 1) : 0;
    const ax = lenY > 1e-6 ? (tr2 / lenY) * uh : 0;
    const ay = lenY > 1e-6 ? (tr3 / lenY) * uh : uh;
    const itemUserBox: Box4 = [
      Math.min(ux, ux + bx, ux + ax, ux + bx + ax),
      Math.min(uy, uy + by, uy + ay, uy + by + ay),
      Math.max(ux, ux + bx, ux + ax, ux + bx + ax),
      Math.max(uy, uy + by, uy + ay, uy + by + ay),
    ];

    // Strict optical verification: EVERY `getTextContent()` item MUST be covered by nearby
    // visible `operatorList` runs whose combined text CONTAINS `normClean` (never the reverse!).
    // This closes BOTH op-list truncation padding bombs AND overlaid invisible text sharing a visible word!
    const normClean = normAuditText(clean);
    if (!normClean) continue;
    const tol = Math.max(4, uh * 0.75);
    const isPainted = (norm: string): boolean => {
      let joined = '';
      for (let vi = 0; vi < visibleRuns.length; vi++) {
        if (!boxesOverlap(visibleRuns[vi].box, itemUserBox, tol)) continue;
        const vn = visibleNorms[vi];
        if (!vn) continue;
        if (vn.includes(norm)) return true;
        joined += vn;
      }
      return joined.includes(norm);
    };
    const fontFamily = it.fontName ? styles?.[it.fontName]?.fontFamily ?? '' : '';
    const bold = /bold|black|heavy|semibold|demibold/i.test(`${it.fontName ?? ''} ${fontFamily}`);
    if (isPainted(normClean)) {
      place(clean, ux, uy, [bx, by], [ax, ay], uh, bold);
      continue;
    }
    // A later paint or a clip hides a part of this line: keep the rest of it.
    const base2 = Math.max(1e-6, bx * bx + by * by);
    const onLine = (r: AuditedPdfRun): boolean => boxesOverlap(r.box, itemUserBox, 0) &&
      Math.abs((r.ux - ux) * by - (r.uy - uy) * bx) / Math.sqrt(base2) <= uh * 0.5;
    const hidden = coveredRuns.filter(onLine);
    if (!hidden.length) continue;
    // Often only the last dots of a table label are cut. The rest may share its run with the cell before.
    let rest = clean.trimEnd();
    let width = 1;
    for (const r of [...hidden].reverse()) {
      const end = sanitizePerceptualText(r.text).clean.trim();
      if (!end || !rest.endsWith(end)) continue;
      rest = rest.slice(0, -end.length).trimEnd();
      width = Math.min(width, ((r.ux - ux) * bx + (r.uy - uy) * by) / base2);
    }
    const normRest = normAuditText(rest);
    if (normRest && normRest !== normClean && width > 0 && isPainted(normRest)) {
      for (const r of visibleRuns) if (onLine(r) && normRest.includes(normAuditText(sanitizePerceptualText(r.text).clean))) salvaged.add(r);
      place(rest, ux, uy, [bx * width, by * width], [ax, ay], uh, bold);
    }
    const near = visibleRuns.filter(onLine);
    for (const r of near) {
      const text = sanitizePerceptualText(r.text).clean;
      const norm = normAuditText(text);
      if (!norm || salvaged.has(r) || !normClean.includes(norm)) continue;
      salvaged.add(r);
      const scale = r.uw / Math.sqrt(base2);
      // Same baseline as the line, to the last digit: rows are sorted on it.
      const along = ((r.ux - ux) * bx + (r.uy - uy) * by) / base2;
      place(text.trim(), ux + along * bx, uy + along * by, [bx * scale, by * scale], [ax, ay], uh, bold);
    }
  }

  return { items, stats };
}
