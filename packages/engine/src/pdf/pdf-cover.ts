/**
 * Texts hidden by what the page paints AFTER them: a white box over an
 * instruction, a black box over a "redacted" name, an image, a thick line, an
 * annotation. Each glyph keeps nine sample points with its own colour and its
 * background. Every later paint is applied to both. When they become alike, the
 * glyph has left the page.
 */
import type { Rgba } from '../retina/physics-types';
import { contrastRatio } from '../retina/physics/css-optics';
import { surfaceColorAt, surfaceCost, type Box4, type PaintedSurface } from './pdf-graphics';
import { paintOver } from './pdf-shapes';

export interface CoverGlyph {
  text: string;
  /** Nine `[x, y]` pairs in page space. */
  points: number[];
  /** Baseline start, and width, in page space. */
  x: number;
  y: number;
  w: number;
}

interface TrackedRun {
  id: number;
  box: Box4;
  glyphs: CoverGlyph[];
  /** Colours of the text and of its background, on the 5 × 3 grid of the box. */
  fg: Rgba[];
  bg: Rgba[];
  cells?: { fg: Rgba; bg: Rgba; lost: boolean }[];
  seen: number;
}

const POINTS = 9;
const STRIP = 24;
const MAX_STRIPS = 512;
/** Work allowed per page. Beyond it, a paint hides every text it touches. */
const MAX_WORK = 40_000_000;

export class CoverTracker {
  private strips = new Map<number, TrackedRun[]>();
  private runs = new Map<number, TrackedRun>();
  private work = 0;
  private stamp = 0;

  constructor(private readonly page: Box4, private readonly minContrast: number) {}

  private range(box: Box4): [number, number] {
    const at = (y: number) => Math.max(0, Math.min(MAX_STRIPS - 1, Math.floor((y - this.page[1]) / STRIP)));
    return [at(box[1]), at(box[3])];
  }

  track(id: number, box: Box4, glyphs: CoverGlyph[], fg: Rgba[], bg: Rgba[]): void {
    const run: TrackedRun = { id, box, glyphs, fg, bg, seen: 0 };
    this.runs.set(id, run);
    const [a, b] = this.range(box);
    for (let s = a; s <= b; s++) {
      const list = this.strips.get(s);
      if (list) list.push(run);
      else this.strips.set(s, [run]);
    }
  }

  paint(s: PaintedSurface): void {
    if (!this.runs.size) return;
    const stamp = ++this.stamp;
    const [a, b] = this.range(s.box);
    for (let k = a; k <= b; k++) {
      const list = this.strips.get(k);
      if (!list) continue;
      this.work += list.length >> 3;
      for (const run of list) {
        if (run.seen === stamp) continue;
        run.seen = stamp;
        const r = run.box;
        if (s.box[0] >= r[2] || s.box[2] <= r[0] || s.box[1] >= r[3] || s.box[3] <= r[1]) continue;
        this.apply(run, s);
      }
    }
  }

  private cellsOf(run: TrackedRun): NonNullable<TrackedRun['cells']> {
    const { box, glyphs } = run;
    return (run.cells ??= glyphs.flatMap((g) =>
      Array.from({ length: POINTS }, (_, p) => {
        const cell = (v: number, lo: number, hi: number, n: number) =>
          Math.max(0, Math.min(n - 1, Math.floor(((v - lo) / Math.max(1e-6, hi - lo)) * n)));
        const at = cell(g.points[2 * p], box[0], box[2], 5) * 3 + cell(g.points[2 * p + 1], box[1], box[3], 3);
        return { fg: run.fg[at], bg: run.bg[at], lost: false };
      })));
  }

  /** Marks the parts of a run that the active clip cuts off. */
  clip(id: number, inside: (x: number, y: number) => boolean): void {
    const run = this.runs.get(id);
    if (!run) return;
    this.cellsOf(run).forEach((cell, c) => {
      const pts = run.glyphs[(c / POINTS) | 0].points;
      if (!inside(pts[2 * (c % POINTS)], pts[2 * (c % POINTS) + 1])) cell.lost = true;
    });
  }

  private apply(run: TrackedRun, s: PaintedSurface): void {
    const { box, glyphs } = run;
    const cells = this.cellsOf(run);
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c];
      if (cell.lost) continue;
      const pts = glyphs[(c / POINTS) | 0].points;
      const x = pts[2 * (c % POINTS)];
      const y = pts[2 * (c % POINTS) + 1];
      if (x < s.box[0] || x > s.box[2] || y < s.box[1] || y > s.box[3]) continue;
      this.work += surfaceCost(s, x, y);
      const color = this.work > MAX_WORK ? 'unknown' : surfaceColorAt(s, x, y, (x - box[0]) / Math.max(1e-6, box[2] - box[0]));
      if (!color) continue;
      // An image that cannot be decoded is still painted over the text.
      if (color === 'unknown') {
        cell.lost = true;
        continue;
      }
      cell.fg = paintOver(color, cell.fg, s.blend);
      cell.bg = paintOver(color, cell.bg, s.blend);
      cell.lost = contrastRatio(cell.fg, cell.bg) < this.minContrast;
    }
  }

  /** For each glyph of the run, true when most of it is covered. Undefined: nothing is. */
  covered(id: number): boolean[] | undefined {
    const run = this.runs.get(id);
    if (!run?.cells) return undefined;
    const out = run.glyphs.map((_, g) => {
      let lost = 0;
      for (let p = 0; p < POINTS; p++) if (run.cells![g * POINTS + p].lost) lost++;
      return lost * 2 > POINTS;
    });
    // A space has no ink: it goes with the letter before it.
    run.glyphs.forEach((g, i) => {
      if (!g.text.trim()) out[i] = i > 0 ? out[i - 1] : false;
    });
    return out.includes(true) ? out : undefined;
  }
}
