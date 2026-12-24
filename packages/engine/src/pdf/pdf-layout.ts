/**
 * 2D PDF Layout, Multi-Column (1–3 cols), Native Table & Cyclade-1D Renderer.
 *
 * Pure deterministic function (`PdfPositionedItem[]` -> `PdfPageLayout` -> compact Markdown):
 *   - Normalizes PDF ligatures and joins soft-hyphenated word wraps cleanly.
 *   - Detects 1, 2, or 3 text columns separated by clean vertical gutters while keeping
 *     full-width titles/banners/footers in their proper vertical band order.
 *   - Reconstructs aligned multi-column tabular rows into Markdown tables (`| A | B | C |`).
 *   - Distinguishes headings (by relative size, bold standalone lines, or numbered section titles),
 *     bullet/numbered list items, and flowing paragraphs.
 */

import { redactTaintedText, sanitizeDisplayUrl } from '../lens/control-format';
import { findGutters, type Gutter } from './pdf-gutters';
import type {
  PdfAntiIpiStats,
  PdfBlock,
  PdfColumn,
  PdfFormField,
  PdfLink,
  PdfOutlineItem,
  PdfPageLayout,
  PdfPositionedItem,
} from './types';

interface LayoutLine {
  items: PdfPositionedItem[];
  text: string;
  minX: number;
  maxX: number;
  topY: number;
  bottomY: number;
  size: number;
  bold: boolean;
  column: PdfColumn;
  heading: boolean;
  level: number;
  isListItem: boolean;
}

const BULLET_LINE_RE = /^(?:[•●▪■◦‣⁃–—*-]\s+|\(?[a-z0-9]{1,3}[.)]\s+)/u;
// Require a Title-Case word (at least 1 uppercase + >=2 lowercase letters) and realistic section
// numbering (1..29 top-level or multi-level X.Y) so price/unit cells like "49 EUR", "500 GB",
// or "2026 Q1" are NEVER mistaken for numbered section headings!
const NUMBERED_HEADING_RE =
  /^(?:(?:[1-9]|1\d|2\d)(?:\.\d{1,2}){0,3}\.?|[IVXLCDM]{1,5}\.)\s+[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]{2,}/u;

export function normalizePdfLigatures(s: string): string {
  return s
    .replace(/\uFB00/g, 'ff')
    .replace(/\uFB01/g, 'fi')
    .replace(/\uFB02/g, 'fl')
    .replace(/\uFB03/g, 'ffi')
    .replace(/\uFB04/g, 'ffl')
    .replace(/\uFB05/g, 'st')
    .replace(/\uFB06/g, 'st');
}

function modeInt(nums: number[]): number {
  const counts = new Map<number, number>();
  let best = nums[0] ?? 10;
  let bestCount = 0;
  for (let i = 0; i < nums.length; i++) {
    const n = nums[i];
    const c = (counts.get(n) ?? 0) + 1;
    counts.set(n, c);
    // On tie (e.g. 1 heading + 1 body line), prefer the smaller font size as body size
    if (c > bestCount || (c === bestCount && n < best)) {
      bestCount = c;
      best = n;
    }
  }
  return best;
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function joinLineItems(items: PdfPositionedItem[], bodySize: number): string {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let out = '';
  let prevEnd: number | null = null;
  for (let i = 0; i < sorted.length; i++) {
    const it = sorted[i];
    if (prevEnd !== null) {
      const gap = it.x - prevEnd;
      const alreadySpaced = /\s$/.test(out) || /^\s/.test(it.str);
      if (!alreadySpaced && gap > Math.max(1.5, bodySize * 0.24)) {
        out += ' ';
      }
    }
    out += it.str;
    prevEnd = it.x + it.w;
  }
  return normalizePdfLigatures(out).replace(/\s+/g, ' ').trim();
}

function joinParagraphLines(lines: string[]): string {
  if (lines.length <= 1) return lines[0] ?? '';
  let acc = lines[0];
  for (let i = 1; i < lines.length; i++) {
    const next = lines[i];
    // De-hyphenate clean lowercase line-break hyphens (e.g. "trans-" + "former" -> "transformer"),
    // while keeping multi-hyphen compounds ("English-" + "to-German" -> "English-to-German") intact.
    if (/[a-zà-öø-ÿ]{2}-$/.test(acc) && /^[a-zà-öø-ÿ]{2,}/.test(next) && !/^[a-zà-öø-ÿ]+-/.test(next)) {
      acc = acc.slice(0, -1) + next;
    } else if (/[a-zà-öø-ÿ]{2}-$/.test(acc) && /^[a-zà-öø-ÿ]+-/.test(next)) {
      acc = acc + next;
    } else {
      acc += ' ' + next;
    }
  }
  return acc;
}

interface HorizontalRowBand {
  topY: number;
  bottomY: number;
  cells: LayoutLine[];
}

/** Twelve signs without a space: a line of Chinese or Japanese text, not the cell of a table. */
const CJK_LINE_RE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}，。、；：（）]{12,}/u;

/**
 * Detects aligned multi-column table runs among horizontal row bands.
 * A table requires >= 2 consecutive rows, each with >= 2 separated cells whose
 * column x-starts cluster consistently across rows (invoices, specs, financial grids).
 */
function detectTableBands(
  allLines: LayoutLine[],
  pageW: number,
  bodySize: number,
  lineHeight: number,
): { tableBlocks: Array<{ topY: number; bottomY: number; block: PdfBlock }>; consumed: Set<LayoutLine> } {
  const consumed = new Set<LayoutLine>();
  const tableBlocks: Array<{ topY: number; bottomY: number; block: PdfBlock }> = [];
  if (allLines.length < 4) return { tableBlocks, consumed };

  // Group lines into same-Y horizontal bands (tolerance = 0.55 * bodySize)
  const byY = [...allLines].sort((a, b) => a.topY - b.topY || a.minX - b.minX);
  const bands: HorizontalRowBand[] = [];
  const yTol = Math.max(2.5, bodySize * 0.55);
  // A price can sit up to 0.8 * bodySize below its label (a centered cell).
  // By chance a line of another column does too, but not twice by the same shift.
  const beside = (a: LayoutLine, b: LayoutLine): boolean => a.maxX <= b.minX || b.maxX <= a.minX;
  // Two columns of a form can keep one shift all along: "20.b. State" beside "29.c. Middle Name". Ask for a value.
  const isValue = (l: LayoutLine): boolean => /\d/.test(l.text) && (l.text.match(/\p{L}{2,}/gu)?.length ?? 0) <= 1 && !/^\d+\.\s*[a-z]\b/i.test(l.text);
  const shiftOf = (a: LayoutLine, b: LayoutLine): number => {
    const shift = Math.abs(a.topY - b.topY);
    return shift > yTol && shift <= bodySize * 0.8 && beside(a, b) && (isValue(a) || isValue(b)) ? shift : 0;
  };
  const shifts: number[] = [];
  for (let i = 0; i < byY.length; i++) {
    for (let k = i + 1; k < byY.length && byY[k].topY - byY[i].topY <= bodySize * 0.8; k++) {
      const shift = shiftOf(byY[i], byY[k]);
      if (shift) {
        shifts.push(shift);
        break;
      }
    }
  }
  const sameRow = (band: HorizontalRowBand, ln: LayoutLine): boolean => {
    if (Math.abs(ln.topY - band.topY) <= yTol) return true;
    const shift = shiftOf(band.cells[0], ln);
    // A label of two lines around its value: the row is the nearer line.
    const nearer = (o: LayoutLine): boolean =>
      o !== ln && !band.cells.includes(o) && Math.abs(o.topY - ln.topY) <= yTol && beside(o, ln) && !isValue(o);
    return shift > 0 && !byY.some(nearer) && band.cells.every((c) => beside(c, ln)) && shifts.filter((s) => Math.abs(s - shift) <= 0.3).length >= 2;
  };
  for (const ln of byY) {
    const last = bands[bands.length - 1];
    if (last && sameRow(last, ln)) {
      last.cells.push(ln);
      last.topY = Math.min(last.topY, ln.topY);
      last.bottomY = Math.max(last.bottomY, ln.bottomY);
    } else {
      bands.push({ topY: ln.topY, bottomY: ln.bottomY, cells: [ln] });
    }
  }
  for (const b of bands) b.cells.sort((a, c) => a.minX - c.minX);

  // Only consider bands that genuinely look tabular — never misclassify 2- or 3-column prose!
  const isTabularCandidate = (b: HorizontalRowBand): boolean => {
    if (b.cells.length < 2 || b.cells.length > 8) return false;
    // Reject bands containing flowing prose sentences or hyphenated line wraps
    const proseLikeCount = b.cells.filter(
      (c) =>
        CJK_LINE_RE.test(c.text) ||
        (c.text.length >= 34 && c.text.split(/\s+/).length >= 5) ||
        /[a-zà-öø-ÿ]{2}-$/.test(c.text),
    ).length;
    if (proseLikeCount >= Math.ceil(b.cells.length * 0.5)) return false;
    if (b.cells.length === 2) {
      // Two-column tables must have compact cells (not 2-column academic text)
      return b.cells.some((c) => c.text.length <= 24) && b.cells.every((c) => c.text.length <= 44);
    }
    return b.cells.some((c) => c.text.length <= 26);
  };

  let idx = 0;
  while (idx < bands.length) {
    if (!isTabularCandidate(bands[idx])) {
      idx++;
      continue;
    }
    const run: HorizontalRowBand[] = [bands[idx]];
    let j = idx + 1;
    while (j < bands.length) {
      const prev = run[run.length - 1];
      const cur = bands[j];
      const vGap = cur.topY - prev.bottomY;
      if (vGap > Math.max(lineHeight * 2.4, bodySize * 3.2)) break;
      if (!isTabularCandidate(cur)) break;
      run.push(cur);
      j++;
    }

    if (run.length >= 2) {
      // Cluster cells into canonical 1D `[x0, x1]` column intervals (handles left-, right-, and center-aligned columns!)
      // Exclude spanning cells (cells whose horizontal span overlaps 2+ distinct cells of another row)
      // when forming canonical intervals so subtotals/colspans never bridge adjacent columns.
      const allCells = run.flatMap((r) => r.cells);
      const nonSpanningCells = allCells.filter((cell) => {
        for (const row of run) {
          let overlapCount = 0;
          for (const other of row.cells) {
            if (other === cell) continue;
            if (Math.min(cell.maxX, other.maxX) - Math.max(cell.minX, other.minX) > 2) {
              overlapCount++;
              if (overlapCount >= 2) return false;
            }
          }
        }
        return true;
      });
      const intervalSource = nonSpanningCells.length >= 2 ? nonSpanningCells : allCells;
      const sortedIntervals = intervalSource
        .map((c) => [c.minX, c.maxX] as [number, number])
        .sort((a, b) => a[0] - b[0]);
      const colIntervals: Array<[number, number]> = [];
      for (const [x0, x1] of sortedIntervals) {
        const last = colIntervals[colIntervals.length - 1];
        if (!last || x0 > last[1] + 2) {
          colIntervals.push([x0, x1]);
        } else {
          last[1] = Math.max(last[1], x1);
        }
      }

      // Verify columns align cleanly (2..8 columns) and reject multi-column flowing prose
      if (colIntervals.length >= 2 && colIntervals.length <= 8) {
        const avgCellLen = allCells.reduce((acc, c) => acc + c.text.length, 0) / Math.max(1, allCells.length);
        const avgWords =
          allCells.reduce((acc, c) => acc + c.text.split(/\s+/).filter(Boolean).length, 0) / Math.max(1, allCells.length);
        // Require real tabular numeric values (not just academic citations like "[1, 2]" or numbered headings "1. Intro")
        const hasTabularNumber = allCells.some(
          (c) =>
            !NUMBERED_HEADING_RE.test(c.text) &&
            !/^\[[\d,\s-]+\]$/.test(c.text) &&
            (/(?:^|[\s$€£¥])[\d.,]+%?$/.test(c.text) || /[$€£¥%]/.test(c.text)),
        );
        const hasHeadingPairRow = run.some(
          (r) => r.cells.length === 2 && r.cells.every((c) => NUMBERED_HEADING_RE.test(c.text)),
        );
        const validTable =
          !hasHeadingPairRow &&
          (colIntervals.length >= 3
            ? hasTabularNumber || (avgWords <= 3.2 && avgCellLen <= 22)
            : (hasTabularNumber && avgCellLen <= 26) || (avgWords <= 2.4 && avgCellLen <= 18));

        if (validTable) {
          const rows: string[][] = [];
          let minX = Infinity;
          let maxX = -Infinity;
          for (const band of run) {
            const row = new Array<string>(colIntervals.length).fill('');
            for (const cell of band.cells) {
              consumed.add(cell);
              minX = Math.min(minX, cell.minX);
              maxX = Math.max(maxX, cell.maxX);
              // Assign to column interval with maximum horizontal overlap (fallback: nearest interval center)
              let bestCol = 0;
              let bestOverlap = -1;
              let bestDist = Infinity;
              const cellMid = (cell.minX + cell.maxX) * 0.5;
              for (let ci = 0; ci < colIntervals.length; ci++) {
                const [ix0, ix1] = colIntervals[ci];
                const ov = Math.min(cell.maxX, ix1) - Math.max(cell.minX, ix0);
                const dist = Math.abs(cellMid - (ix0 + ix1) * 0.5);
                if (ov > bestOverlap || (ov === bestOverlap && dist < bestDist)) {
                  bestOverlap = ov;
                  bestDist = dist;
                  bestCol = ci;
                }
              }
              row[bestCol] = row[bestCol] ? `${row[bestCol]} ${cell.text}` : cell.text;
            }
            rows.push(row);
          }
          // Prune completely empty columns
          const nonEmptyCols = colIntervals
            .map((_, ci) => ci)
            .filter((ci) => rows.some((r) => r[ci].length > 0));
          const compactRows = rows.map((r) => nonEmptyCols.map((ci) => r[ci]));
          const mdLines = compactRows.map((r, ri) => {
            const escaped = r.map((c) => c.replace(/\|/g, '\\|'));
            const line = `| ${escaped.join(' | ')} |`;
            if (ri === 0) {
              return `${line}\n| ${escaped.map(() => '---').join(' | ')} |`;
            }
            return line;
          });
          const topY = run[0].topY;
          const bottomY = run[run.length - 1].bottomY;
          tableBlocks.push({
            topY,
            bottomY,
            block: {
              type: 'table',
              level: 0,
              text: mdLines.join('\n'),
              rows: compactRows,
              rect: [(minX / pageW) * 100, 0, ((maxX - minX) / pageW) * 100, 0],
              column: 'full',
            },
          });
        }
      }
    }
    idx = j;
  }

  return { tableBlocks, consumed };
}

/**
 * Reconstructs structured reading layout (`headings`, `paragraphs`, `lists`, `tables`,
 * and 1–3 column reading order) from Anti-IPI-filtered viewport-normalized PDF items.
 */
export function reconstructPdfLayout(
  items: PdfPositionedItem[],
  pageW: number,
  pageH: number,
  pageNumber: number,
  antiIpi: PdfAntiIpiStats,
  links: PdfLink[] = [],
  fields: PdfFormField[] = [],
): PdfPageLayout {
  const plain = layoutPage(items, pageW, pageH, pageNumber, antiIpi, links, fields);
  if (plain.columns === 3) return plain;
  // Tight gutters are for the columns that a plain reading misses. The header of a form can hold
  // such a strip too: splitting its rows there would break them, and reveal no column.
  const tight = layoutPage(items, pageW, pageH, pageNumber, antiIpi, links, fields, true);
  return tight.columns > plain.columns ? tight : plain;
}

function layoutPage(
  items: PdfPositionedItem[],
  pageW: number,
  pageH: number,
  pageNumber: number,
  antiIpi: PdfAntiIpiStats,
  links: PdfLink[] = [],
  fields: PdfFormField[] = [],
  tight = false,
): PdfPageLayout {
  const safeW = Math.max(1, pageW);
  const safeH = Math.max(1, pageH);
  const good = items.filter((it) => it.str && it.str.trim() !== '' && it.h > 0);
  if (good.length === 0) {
    return {
      pageNumber,
      width: safeW,
      height: safeH,
      columns: 1,
      blocks: [],
      links,
      fields,
      scannedPage: antiIpi.hasLargeImage,
      antiIpi,
    };
  }

  const bodySize = Math.max(6, modeInt(good.map((it) => Math.round(it.h))));
  const sorted = [...good].sort((a, b) => a.y - b.y || a.x - b.x);

  // ── 1. Group fragments into horizontal lines, splitting across vertical column gutters ──
  // Keep gutter tight enough (14pt on standard body text) so 3-column brochures with 18-26pt gutters
  // never collapse across columns, while normal 3-5pt word spaces stay joined.
  const lines: LayoutLine[] = [];
  const yTol = Math.max(2, bodySize * 0.58);
  const gutter = Math.max(bodySize * 1.35, 14);
  // Tighter columns exist: split where several lines leave the same strip empty.
  const found = tight ? findGutters(good, bodySize) : [];
  const textHeight = Math.max(...good.map((it) => it.y + it.h)) - Math.min(...good.map((it) => it.y));
  /** Height that the gutters of this place cover together. Several can overlap. */
  const heightAt = (g: Gutter): number => {
    let sum = 0;
    let end = -Infinity;
    for (const o of found.filter((k) => k.x0 < g.x1 && k.x1 > g.x0).sort((a, b) => a.top - b.top)) {
      sum += Math.max(0, o.bottom - Math.max(o.top, end));
      end = Math.max(end, o.bottom);
    }
    return sum;
  };
  // A short strip is the one of a form or of a small table, not the columns of the page.
  const gutters = found.filter((g) => heightAt(g) >= textHeight * 0.2);
  const apart = (ln: LayoutLine, it: PdfPositionedItem): boolean =>
    gutters.some((g) => {
      if (it.y < g.top - yTol || it.y > g.bottom + yTol) return false;
      const mid = (g.x0 + g.x1) / 2;
      return (ln.maxX <= mid && it.x >= mid) || (it.x + it.w <= mid && ln.minX >= mid);
    });

  for (const it of sorted) {
    let host: LayoutLine | null = null;
    for (let i = lines.length - 1; i >= 0 && i >= lines.length - 6; i--) {
      const ln = lines[i];
      if (Math.abs(it.y - ln.topY) > yTol) continue;
      if (it.x >= ln.minX - gutter && it.x <= ln.maxX + gutter && !apart(ln, it)) {
        host = ln;
        break;
      }
    }
    if (host) {
      host.items.push(it);
      host.minX = Math.min(host.minX, it.x);
      host.maxX = Math.max(host.maxX, it.x + it.w);
      host.topY = (host.topY * (host.items.length - 1) + it.y) / host.items.length;
      host.bottomY = Math.max(host.bottomY, it.y + it.h);
      host.size = Math.max(host.size, it.h);
      if (it.bold) host.bold = true;
    } else {
      lines.push({
        items: [it],
        text: '',
        minX: it.x,
        maxX: it.x + it.w,
        topY: it.y,
        bottomY: it.y + it.h,
        size: it.h,
        bold: Boolean(it.bold),
        column: 'full',
        heading: false,
        level: 0,
        isListItem: false,
      });
    }
  }

  for (const ln of lines) {
    ln.text = joinLineItems(ln.items, bodySize);
    const words = ln.text.split(/\s+/).filter(Boolean).length;
    const allBold = ln.items.every((it) => it.bold);
    const bigger = ln.size >= bodySize * 1.16;
    const numbered = NUMBERED_HEADING_RE.test(ln.text) && words <= 10 && ln.text.length <= 80;
    const boldStandaloneHeading =
      allBold && !bigger && words >= 1 && words <= 8 && ln.text.length <= 64 && !/[.,:;!?]$/.test(ln.text) && !BULLET_LINE_RE.test(ln.text);
    ln.heading = bigger || numbered || boldStandaloneHeading;
    if (ln.heading) {
      const sizeLevel = bigger ? (ln.size >= bodySize * 1.8 ? 1 : ln.size >= bodySize * 1.26 ? 2 : 3) : 3;
      const numberedLevel = numbered
        ? Math.min(3, (ln.text.match(/^(\d+(?:\.\d+){0,3})/)?.[1] ?? '1').split('.').length + 1)
        : 3;
      ln.level = bigger && numbered ? Math.min(sizeLevel, numberedLevel) : bigger ? sizeLevel : numbered ? numberedLevel : 3;
    }
    ln.isListItem = !ln.heading && BULLET_LINE_RE.test(ln.text);
  }

  const nonEmptyLines = lines.filter((l) => l.text.length > 0);
  const yGaps: number[] = [];
  const ySorted = [...nonEmptyLines].sort((a, b) => a.topY - b.topY);
  for (let i = 1; i < ySorted.length; i++) {
    const dy = ySorted[i].topY - ySorted[i - 1].topY;
    if (dy > bodySize * 0.5 && dy < bodySize * 3.5) yGaps.push(dy);
  }
  const lineHeight = median(yGaps) || bodySize * 1.35;

  // ── 2. Extract tabular bands first so table rows aren't split into fake text columns ──
  const { tableBlocks, consumed } = detectTableBands(nonEmptyLines, safeW, bodySize, lineHeight);
  for (const tb of tableBlocks) {
    tb.block.rect[1] = (tb.topY / safeH) * 100;
    tb.block.rect[3] = ((tb.bottomY - tb.topY) / safeH) * 100;
  }
  const proseLines = nonEmptyLines.filter((l) => !consumed.has(l));

  // ── 3. Detect 1, 2, or 3 text columns via true empty vertical rivers (merged X-intervals) ──
  // Using merged `[minX, maxX]` intervals of narrow non-title lines prevents centered full-width
  // titles from pulling the gutter inside column 1 (a classic failure mode of minX-only clustering).
  // A page number centred under two columns stands across their gutter without closing it.
  // A wider line does too when the gutter fills a good part of the page: the title or the figure of an article.
  // Beside a short gutter, a sentence across the strip means that the columns stop there.
  // Only columns of text count for a wide line. The cells of a table or the fields of a form are narrow.
  const betweenText = (g: Gutter): boolean => {
    const beside = proseLines.filter((l) => l.topY >= g.top - yTol && l.bottomY <= g.bottom + yTol);
    const isText = (side: LayoutLine[]): boolean =>
      side.length >= 4 && side.filter((l) => l.maxX - l.minX >= safeW * 0.17).length >= side.length * 0.35;
    return isText(beside.filter((l) => l.maxX <= g.x0 + 2)) && isText(beside.filter((l) => l.minX >= g.x1 - 2));
  };
  const pageGutters = new Set(gutters.filter((g) => heightAt(g) >= textHeight * 0.3 && betweenText(g)));
  const besideGutter = (l: LayoutLine): boolean => {
    const across = gutters.filter((g) => l.minX < g.x1 && l.maxX > g.x0);
    // The same strip can be found several times. A line that one of them passes is not beside it.
    if (across.some((g) => l.bottomY > g.top && l.topY < g.bottom)) return false;
    return across.some((g) => l.maxX - l.minX < 60 || pageGutters.has(g));
  };
  const narrow = proseLines.filter(
    (l) => l.maxX - l.minX < safeW * 0.56 && !besideGutter(l) && !(l.heading && l.level === 1 && l.maxX - l.minX > safeW * 0.35),
  );
  let columns: 1 | 2 | 3 = 1;
  let splitXs: number[] = [];

  if (narrow.length >= 4) {
    // Merge overlapping X-intervals across narrow lines to reveal true vertical rivers
    const intervals = narrow
      .map((l) => [l.minX, l.maxX] as [number, number])
      .sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [x0, x1] of intervals) {
      const last = merged[merged.length - 1];
      if (!last || x0 > last[1] + 4) {
        merged.push([x0, x1]);
      } else {
        last[1] = Math.max(last[1], x1);
      }
    }
    const rivers: Array<{ mid: number; size: number }> = [];
    for (let i = 1; i < merged.length; i++) {
      const gapSize = merged[i][0] - merged[i - 1][1];
      const mid = (merged[i - 1][1] + merged[i][0]) * 0.5;
      const known = gutters.some((g) => mid > g.x0 - 1 && mid < g.x1 + 1);
      if ((known || gapSize >= Math.max(10, safeW * 0.025)) && mid > safeW * 0.2 && mid < safeW * 0.8) {
        rivers.push({ mid, size: gapSize });
      }
    }
    rivers.sort((a, b) => b.size - a.size);

    if (rivers.length >= 2) {
      const top2 = rivers.slice(0, 2).sort((a, b) => a.mid - b.mid);
      if (top2[1].mid - top2[0].mid > safeW * 0.2) {
        const c1 = narrow.filter((l) => (l.minX + l.maxX) * 0.5 < top2[0].mid).length;
        const c2 = narrow.filter((l) => {
          const cx = (l.minX + l.maxX) * 0.5;
          return cx >= top2[0].mid && cx < top2[1].mid;
        }).length;
        const c3 = narrow.filter((l) => (l.minX + l.maxX) * 0.5 >= top2[1].mid).length;
        if (c1 >= 2 && c2 >= 2 && c3 >= 2) {
          columns = 3;
          splitXs = [top2[0].mid, top2[1].mid];
        }
      }
    }
    if (columns === 1 && rivers.length >= 1) {
      const r = rivers.find((rv) => rv.mid > safeW * 0.25 && rv.mid < safeW * 0.75);
      if (r) {
        const left = narrow.filter((l) => (l.minX + l.maxX) * 0.5 < r.mid).length;
        const right = narrow.filter((l) => (l.minX + l.maxX) * 0.5 >= r.mid).length;
        if (left >= 2 && right >= 2) {
          columns = 2;
          splitXs = [r.mid];
        }
      }
    }
  }

  for (const ln of proseLines) {
    if (columns === 1) {
      ln.column = 'full';
      continue;
    }
    const crossesSplit = splitXs.some((sx) => ln.minX < sx - safeW * 0.02 && ln.maxX > sx + safeW * 0.02);
    const wide = ln.maxX - ln.minX > safeW * 0.68 || (besideGutter(ln) && splitXs.some((sx) => ln.minX < sx && ln.maxX > sx));
    if (crossesSplit || wide) {
      ln.column = 'full';
    } else {
      const cx = (ln.minX + ln.maxX) * 0.5;
      if (columns === 3) {
        ln.column = cx < splitXs[0] ? 'col1' : cx < splitXs[1] ? 'col2' : 'col3';
      } else {
        ln.column = cx < splitXs[0] ? 'col1' : 'col2';
      }
    }
  }

  // ── 4. Reading order: full-width anchors (including tables) define horizontal bands;
  //       inside each band read col1 -> col2 -> col3 top-to-bottom ──
  type Anchor =
    | { kind: 'line'; y: number; line: LayoutLine }
    | { kind: 'table'; y: number; block: PdfBlock };

  const fullAnchors: Anchor[] = [
    ...proseLines.filter((l) => l.column === 'full').map((line) => ({ kind: 'line' as const, y: line.topY, line })),
    ...tableBlocks.map((tb) => ({ kind: 'table' as const, y: tb.topY, block: tb.block })),
  ].sort((a, b) => a.y - b.y);

  const colLines = proseLines.filter((l) => l.column !== 'full');
  const colOrder: PdfColumn[] = ['col1', 'col2', 'col3'];

  const blocks: PdfBlock[] = [];
  const flushLines = (group: LayoutLine[]): void => {
    if (!group.length) return;
    // Compute local line-height inside THIS column group so inter-column Y offsets never fragment paragraphs
    const localGaps: number[] = [];
    for (let i = 1; i < group.length; i++) {
      const dy = group[i].topY - group[i - 1].topY;
      if (dy > bodySize * 0.5 && dy < bodySize * 3.5) localGaps.push(dy);
    }
    const groupLineHeight = median(localGaps) || lineHeight;
    let cur: LayoutLine[] = [];
    const emit = (): void => {
      if (!cur.length) return;
      const minX = Math.min(...cur.map((l) => l.minX));
      const maxX = Math.max(...cur.map((l) => l.maxX));
      const minY = Math.min(...cur.map((l) => l.topY));
      const maxY = Math.max(...cur.map((l) => l.bottomY));
      const rect: [number, number, number, number] = [
        (minX / safeW) * 100,
        (minY / safeH) * 100,
        ((maxX - minX) / safeW) * 100,
        ((maxY - minY) / safeH) * 100,
      ];
      if (cur[0].heading) {
        blocks.push({
          type: 'heading',
          level: cur[0].level,
          text: cur.map((l) => l.text).join(' '),
          rect,
          column: cur[0].column,
        });
      } else if (cur[0].isListItem) {
        const listItems: string[] = [];
        for (const l of cur) {
          if (l.isListItem || listItems.length === 0) listItems.push(l.text);
          else listItems[listItems.length - 1] = joinParagraphLines([listItems[listItems.length - 1], l.text]);
        }
        blocks.push({
          type: 'list',
          level: 0,
          text: listItems.join('\n'),
          items: listItems,
          rect,
          column: cur[0].column,
        });
      } else {
        blocks.push({
          type: 'paragraph',
          level: 0,
          text: joinParagraphLines(cur.map((l) => l.text)),
          rect,
          column: cur[0].column,
        });
      }
      cur = [];
    };

    for (let i = 0; i < group.length; i++) {
      const ln = group[i];
      const prev = group[i - 1];
      const sameHeading = Boolean(
        prev &&
          ln.heading &&
          prev.heading &&
          ln.level === prev.level &&
          ln.column === prev.column &&
          Math.abs(ln.topY - prev.topY) <= groupLineHeight * 1.65 &&
          ln.topY >= prev.topY,
      );
      const continueList = Boolean(
        prev &&
          (prev.isListItem || cur[0]?.isListItem) &&
          !ln.heading &&
          ln.column === prev.column &&
          Math.abs(ln.topY - prev.topY) <= groupLineHeight * 1.7 &&
          ln.topY >= prev.topY,
      );
      const breakHere =
        !prev ||
        ln.column !== prev.column ||
        ln.topY < prev.topY ||
        (!sameHeading && (ln.heading || prev.heading)) ||
        (!continueList && ln.isListItem) ||
        Math.abs(ln.topY - prev.topY) > groupLineHeight * 1.75;
      if (breakHere) emit();
      cur.push(ln);
    }
    emit();
  };

  if (columns === 1 || colLines.length === 0) {
    // Interleave full lines and table blocks cleanly by topY, while preserving local 2-column
    // side-by-side blocks (e.g., invoice Sender | Buyer flex headers) without interleaving them.
    const flushMaybeTwoColBand = (buf: LayoutLine[]): void => {
      if (buf.length < 4) {
        flushLines(buf);
        return;
      }
      let i = 0;
      while (i < buf.length) {
        if (buf[i].maxX - buf[i].minX >= safeW * 0.56) {
          const wideEnd = i + 1;
          flushLines(buf.slice(i, wideEnd));
          i = wideEnd;
          continue;
        }
        // Gather contiguous narrow lines
        let j = i;
        while (j < buf.length && buf[j].maxX - buf[j].minX < safeW * 0.56) j++;
        const sub = buf.slice(i, j);
        let handled = false;
        if (sub.length >= 4) {
          const ivs = sub.map((l) => [l.minX, l.maxX] as [number, number]).sort((a, b) => a[0] - b[0]);
          const mIvs: Array<[number, number]> = [];
          for (const [x0, x1] of ivs) {
            const last = mIvs[mIvs.length - 1];
            if (!last || x0 > last[1] + 4) mIvs.push([x0, x1]);
            else last[1] = Math.max(last[1], x1);
          }
          let bestSplit: { mid: number; size: number } | null = null;
          for (let k = 1; k < mIvs.length; k++) {
            const gap = mIvs[k][0] - mIvs[k - 1][1];
            const mid = (mIvs[k - 1][1] + mIvs[k][0]) * 0.5;
            if (gap >= Math.max(14, safeW * 0.04) && mid > safeW * 0.25 && mid < safeW * 0.75) {
              if (!bestSplit || gap > bestSplit.size) bestSplit = { mid, size: gap };
            }
          }
          if (bestSplit) {
            const leftAll = sub.filter((l) => (l.minX + l.maxX) * 0.5 < bestSplit!.mid).sort((a, b) => a.topY - b.topY);
            const rightAll = sub.filter((l) => (l.minX + l.maxX) * 0.5 >= bestSplit!.mid).sort((a, b) => a.topY - b.topY);
            const pairTol = Math.max(yTol * 2.2, lineHeight * 0.85);
            const pairedLeft = leftAll.filter((ll) => rightAll.some((rl) => Math.abs(ll.topY - rl.topY) <= pairTol));
            const pairedRight = rightAll.filter((rl) => leftAll.some((ll) => Math.abs(ll.topY - rl.topY) <= pairTol));
            if (pairedLeft.length >= 2 && pairedRight.length >= 2) {
              // Bound the 2-column region strictly to the vertical band where left & right coexist,
              // so subsequent single-column headings (e.g., `## Détail des prestations`) stay AFTER both columns!
              const rawMinY = Math.min(pairedLeft[0].topY, pairedRight[0].topY);
              const rawMaxY = Math.max(
                pairedLeft[pairedLeft.length - 1].bottomY,
                pairedRight[pairedRight.length - 1].bottomY,
              );
              const bandMinY = rawMinY - pairTol * 0.5;
              const bandMaxY = rawMaxY + 3;
              const inBand = (l: LayoutLine): boolean =>
                l.topY >= bandMinY && (l.topY <= bandMaxY || (!l.heading && l.topY <= rawMaxY + lineHeight * 1.15));
              const above = sub.filter((l) => l.topY < bandMinY).sort((a, b) => a.topY - b.topY);
              const leftBand = leftAll.filter(inBand);
              const rightBand = rightAll.filter(inBand);
              const below = sub.filter((l) => l.topY >= bandMinY && !inBand(l)).sort((a, b) => a.topY - b.topY);
              if (leftBand.length >= 2 && rightBand.length >= 2) {
                if (above.length) flushLines(above);
                flushLines(leftBand);
                flushLines(rightBand);
                if (below.length) flushLines(below);
                handled = true;
              }
            }
          }
        }
        if (!handled) flushLines(sub);
        i = j;
      }
    };

    let lineBuf: LayoutLine[] = [];
    for (const anchor of fullAnchors) {
      if (anchor.kind === 'line') {
        lineBuf.push(anchor.line);
      } else {
        flushMaybeTwoColBand(lineBuf);
        lineBuf = [];
        blocks.push(anchor.block);
      }
    }
    flushMaybeTwoColBand(lineBuf);
  } else {
    // Use half-open bands `[lo, hi)` so column lines with `topY === anchor.y` are NEVER dropped!
    let prevY = -Infinity;
    let pendingFullLines: LayoutLine[] = [];
    const emitBandCols = (lo: number, hi: number): void => {
      const band = colLines.filter((l) => l.topY >= lo && l.topY < hi);
      if (!band.length) return;
      // If a section heading in col1 starts strictly below where all other columns in this band ended
      // (e.g., `## Détail des prestations` after a side-by-side Sender | Buyer block), emit the
      // side-by-side columns first so the heading stays right above its own section/table!
      const otherCols = band.filter((l) => l.column !== 'col1');
      if (otherCols.length > 0) {
        const otherMaxBottom = Math.max(...otherCols.map((l) => l.bottomY));
        const trailingHeading = band
          .filter((l) => l.column === 'col1' && l.heading && l.topY > otherMaxBottom + 3)
          .sort((a, b) => a.topY - b.topY)[0];
        if (trailingHeading) {
          emitBandCols(lo, trailingHeading.topY);
          emitBandCols(trailingHeading.topY, hi);
          return;
        }
      }
      for (const col of colOrder) {
        const sub = band.filter((l) => l.column === col).sort((a, b) => a.topY - b.topY);
        if (sub.length) flushLines(sub);
      }
    };
    for (const anchor of fullAnchors) {
      const hasBandBefore = colLines.some((l) => l.topY >= prevY && l.topY < anchor.y);
      if (hasBandBefore) {
        flushLines(pendingFullLines);
        pendingFullLines = [];
        emitBandCols(prevY, anchor.y);
      }
      if (anchor.kind === 'line') {
        pendingFullLines.push(anchor.line);
      } else {
        flushLines(pendingFullLines);
        pendingFullLines = [];
        blocks.push(anchor.block);
      }
      prevY = anchor.y;
    }
    flushLines(pendingFullLines);
    emitBandCols(prevY, Infinity);
  }

  return {
    pageNumber,
    width: safeW,
    height: safeH,
    columns,
    blocks,
    links,
    fields,
    scannedPage: false,
    antiIpi,
  };
}

/**
 * Renders a reconstructed PDF page into clean, token-efficient Markdown for `Cyclade-1D` / SDK.
 */
export function renderPdfPageMarkdown(
  layout: PdfPageLayout,
  numPages: number,
  opts: {
    maxChars?: number;
    taintedValues?: ReadonlySet<string>;
    embedded?: boolean;
    outline?: PdfOutlineItem[];
    showFullOutline?: boolean;
  } = {},
): string {
  const redact = (s: string): string => redactTaintedText(s, opts.taintedValues);
  const lines: string[] = [];

  if (opts.outline && opts.outline.length > 0 && !opts.embedded) {
    if (opts.showFullOutline) {
      lines.push('## OUTLINE');
      for (const item of opts.outline.slice(0, 60)) {
        const indent = '  '.repeat(Math.max(0, Math.min(3, item.level - 1)));
        const pg = item.page !== null ? ` (p.${item.page})` : '';
        lines.push(`${indent}- ${redact(item.title)}${pg}`);
      }
      if (opts.outline.length > 60) {
        lines.push(`... (+${opts.outline.length - 60} more outline entries)`);
      }
      lines.push('');
    }
  }

  if (layout.blocks.length === 0) {
    if (layout.scannedPage) {
      if (layout.antiIpi.suppressedInvisibleOcr > 0) {
        lines.push(
          `(scanned/image page ${layout.pageNumber}/${numPages} — no directly painted text; ${layout.antiIpi.suppressedInvisibleOcr} invisible OCR/Tr3 run(s) suppressed by Anti-IPI)`,
        );
      } else {
        lines.push(`(scanned/image page ${layout.pageNumber}/${numPages} — no selectable text)`);
      }
    } else if (layout.antiIpi.filteredRuns > 0) {
      lines.push(
        `(page ${layout.pageNumber}/${numPages} — no visible text; ${layout.antiIpi.filteredRuns} hidden run(s) stripped by Anti-IPI${layout.antiIpi.drawings ? `; ${layout.antiIpi.drawings} drawn shape(s) or picture(s), whose words cannot be read as text` : ''})`,
      );
    } else if (layout.antiIpi.drawings) {
      lines.push(
        `(page ${layout.pageNumber}/${numPages} has no text layer, but it is not blank: ${layout.antiIpi.drawings} drawn shape(s) or picture(s). Words drawn as shapes cannot be read as text)`,
      );
    } else {
      lines.push(`(empty page ${layout.pageNumber}/${numPages})`);
    }
  } else {
    if (layout.antiIpi.admittedInvisibleOcr) {
      lines.push('(unverified: this text comes from the invisible OCR layer of a scan and can differ from the picture)');
    } else if (layout.antiIpi.suppressedInvisibleOcr > 0) {
      lines.push(`(scanned page: only the text printed over the picture is shown; ${layout.antiIpi.suppressedInvisibleOcr} invisible OCR run(s) withheld)`);
    } else if ((layout.antiIpi.drawings ?? 0) >= 20 && layout.blocks.reduce((n, b) => n + b.text.replace(/\s+/g, '').length, 0) <= 24) {
      lines.push(`(${layout.antiIpi.drawings} drawn shape(s) or picture(s) on this page: words drawn as shapes cannot be read as text)`);
    }
    for (const b of layout.blocks) {
      const clean = redact(b.text);
      if (!clean) continue;
      if (b.type === 'heading') {
        lines.push(`${'#'.repeat(Math.max(1, Math.min(3, b.level)))} ${clean}`);
      } else {
        lines.push(clean);
      }
    }
  }

  if (layout.fields.length > 0) {
    lines.push('');
    lines.push('### FORM_FIELDS');
    for (const f of layout.fields) {
      const val = f.value ? ` = ${JSON.stringify(redact(f.value))}` : '';
      lines.push(`- ${redact(f.name)} [${f.fieldType}]${val}`);
    }
    if (layout.moreFields) lines.push(`... (+${layout.moreFields} more fields)`);
  }

  if (layout.links.length > 0) {
    lines.push('');
    lines.push('### LINKS');
    if (layout.links.length > 20) lines.push(`(first 20 of ${layout.links.length})`);
    for (const l of layout.links.slice(0, 20)) {
      const safeUrl = sanitizeDisplayUrl(redact(l.url));
      const safeLabel = redact(l.label);
      lines.push(safeLabel && safeLabel !== safeUrl ? `- ${safeLabel} -> ${safeUrl}` : `- ${safeUrl}`);
    }
  }

  let out = lines.join('\n').trim();
  if (opts.maxChars && opts.maxChars > 0 && out.length > opts.maxChars) {
    const suffix = `\n... [truncated at ${opts.maxChars} chars]`;
    if (opts.maxChars <= suffix.length + 10) {
      out = out.slice(0, opts.maxChars);
    } else {
      const cut = opts.maxChars - suffix.length;
      const slice = out.slice(0, cut);
      const lastNl = slice.lastIndexOf('\n');
      const snapped = lastNl >= Math.floor(cut * 0.65) ? slice.slice(0, lastNl) : slice;
      out = `${snapped.trimEnd()}${suffix}`;
    }
  }
  return out;
}
