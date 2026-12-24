/**
 * Exact geometry of painted PDF paths, clips and soft masks. A bounding box is
 * enough to guess a background, not to decide that a later paint hides a text:
 * the frame of a table surrounds its cells without covering them.
 */

export type Box4 = [number, number, number, number]; // [minX, minY, maxX, maxY] in PDF user space
export type Mat6 = [number, number, number, number, number, number];

export function applyMat(m: Mat6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export interface PaintShape {
  /** PDF.js drawing operations: 0 move, 1 line, 2 cubic, 3 quadratic, 4 close. */
  path?: ArrayLike<number>;
  ctm?: Mat6;
  evenOdd?: boolean;
  /** Half width of a stroked line, in the units of `path`: a scaled page can make it wide one way and thin the other. */
  stroke?: number;
  /** For a stroke, from page space back to the space of `path`. */
  inv?: Mat6;
  /** Ends of a stroked line: 0 cut flat, 1 round, 2 square (ISO 32000-1 §8.4.3.3). */
  cap?: number;
  /** Bends: 0 pointed up to `miter`, 1 round, 2 cut (§8.4.3.4). */
  join?: number;
  miter?: number;
  /** Painted and empty lengths in turn, an even count, and where the line enters them (§8.4.3.6). */
  dash?: readonly number[];
  phase?: number;
  /** Clip made of text: the boxes of its runs. */
  boxes?: readonly Box4[];
  index?: ShapeIndex;
}

/** Segments of an outline, sorted in horizontal bands: a point only meets the segments at its height. */
interface ShapeIndex {
  /** `[x0, y0, x1, y1]` for each segment. */
  segs: Float64Array;
  /** For a stroke, the segment that follows each one (-1: the line stops), and whether a line starts there. */
  next: Int32Array;
  starts: Uint8Array;
  /** For a stroke, length of the line before each segment. */
  before: Float64Array;
  y0: number;
  perPt: number;
  bands: Uint32Array[];
}

const CURVE_STEPS = 8;

function flatten(shape: PaintShape): Float64Array[] {
  const p = shape.path!;
  const m = (shape.stroke === undefined && shape.ctm) || [1, 0, 0, 1, 0, 0];
  const lines: Float64Array[] = [];
  let cur: number[] = [];
  let x = 0;
  let y = 0;
  const add = (px: number, py: number) => cur.push(...applyMat(m, px, py));
  const end = () => {
    if (cur.length >= 4) lines.push(Float64Array.from(cur));
    cur = [];
  };
  for (let i = 0; i < p.length; ) {
    const op = p[i++];
    if (op === 0) {
      end();
      add((x = p[i]), (y = p[i + 1]));
      i += 2;
    } else if (op === 1) {
      add((x = p[i]), (y = p[i + 1]));
      i += 2;
    } else if (op === 2 || op === 3) {
      const cubic = op === 2;
      const [ax, ay] = [p[i], p[i + 1]];
      const [bx, by] = cubic ? [p[i + 2], p[i + 3]] : [ax, ay];
      const at = cubic ? i + 4 : i + 2;
      const [ex, ey] = [p[at], p[at + 1]];
      for (let s = 1; s <= CURVE_STEPS; s++) {
        const t = s / CURVE_STEPS;
        const u = 1 - t;
        if (cubic) {
          add(u * u * u * x + 3 * u * u * t * ax + 3 * u * t * t * bx + t * t * t * ex,
            u * u * u * y + 3 * u * u * t * ay + 3 * u * t * t * by + t * t * t * ey);
        } else add(u * u * x + 2 * u * t * ax + t * t * ex, u * u * y + 2 * u * t * ay + t * t * ey);
      }
      x = ex;
      y = ey;
      i = at + 2;
    } else if (op === 4) {
      if (cur.length >= 4) cur.push(cur[0], cur[1]);
    } else break;
  }
  end();
  return lines;
}

function indexOf(shape: PaintShape): ShapeIndex {
  if (shape.index) return shape.index;
  const pad = shape.stroke ?? 0;
  const pads: number[] = [];
  const before: number[] = [];
  const out: number[] = [];
  const next: number[] = [];
  const starts: number[] = [];
  let lo = Infinity;
  let hi = -Infinity;
  for (const line of flatten(shape)) {
    const n = line.length;
    const first = next.length;
    let length = 0;
    for (let i = 0; i < n; i += 2) {
      const last = i + 2 >= n;
      if (last && shape.stroke !== undefined) break;
      const y1 = last ? line[1] : line[i + 3];
      // A segment without length has no direction. A whole line without length is a dot.
      if (shape.stroke !== undefined && line[i] === line[i + 2] && line[i + 1] === y1 && (next.length > first || i + 4 < n)) continue;
      out.push(line[i], line[i + 1], last ? line[0] : line[i + 2], y1);
      starts.push(next.length === first ? 1 : 0);
      next.push(next.length + 1);
      before.push(length);
      if (shape.stroke !== undefined) length += Math.hypot(line[i + 2] - line[i], y1 - line[i + 1]);
    }
    if (next.length > first) {
      const closed = next.length - first > 1 && line[0] === line[n - 2] && line[1] === line[n - 1];
      next[next.length - 1] = closed ? first : -1;
      if (closed) starts[first] = 0;
    }
  }
  const segs = Float64Array.from(out);
  const count = segs.length >> 2;
  for (let s = 0; s < count; s++) {
    // A pointed bend reaches further than the line is wide.
    pads.push(pad && next[s] >= 0 && !shape.join ? pad * miterOf(segs, s, next[s], shape.miter ?? 10) : pad * (shape.cap === 2 ? Math.SQRT2 : 1));
    lo = Math.min(lo, segs[4 * s + 1] - pads[s], segs[4 * s + 3] - pads[s]);
    hi = Math.max(hi, segs[4 * s + 1] + pads[s], segs[4 * s + 3] + pads[s]);
  }
  let size = count > 32 ? Math.min(1024, count >> 2) : 1;
  const range = (s: number, perPt: number): [number, number] => {
    const [a, b] = [segs[4 * s + 1], segs[4 * s + 3]];
    const at = (y: number) => Math.max(0, Math.min(size - 1, Math.floor((y - lo) * perPt)));
    return [at(Math.min(a, b) - pads[s]), at(Math.max(a, b) + pads[s])];
  };
  for (;;) {
    const perPt = size / Math.max(1e-6, hi - lo);
    let entries = 0;
    for (let s = 0; s < count && size > 1; s++) {
      const [a, b] = range(s, perPt);
      entries += b - a + 1;
    }
    // Long segments would fill every band: use fewer bands.
    if (entries > 8 * count) {
      size = Math.max(1, size >> 2);
      continue;
    }
    const lists: number[][] = Array.from({ length: size }, () => []);
    for (let s = 0; s < count; s++) {
      const [a, b] = range(s, perPt);
      for (let k = a; k <= b; k++) lists[k].push(s);
    }
    return (shape.index = { segs, next: Int32Array.from(next), starts: Uint8Array.from(starts), before: Float64Array.from(before), y0: lo, perPt, bands: lists.map((l) => Uint32Array.from(l)) });
  }
}

/** Length of the point of a bend, in half widths. 1: the bend is cut. */
function miterOf(segs: Float64Array, s: number, n: number, limit: number): number {
  const [ux, uy, vx, vy] = [segs[4 * s + 2] - segs[4 * s], segs[4 * s + 3] - segs[4 * s + 1], segs[4 * n + 2] - segs[4 * n], segs[4 * n + 3] - segs[4 * n + 1]];
  const cos = (ux * vx + uy * vy) / Math.max(1e-12, Math.hypot(ux, uy) * Math.hypot(vx, vy));
  const reach = 1 / Math.sqrt(Math.max(1e-12, (1 + cos) / 2));
  return reach <= limit ? reach : 1;
}

/** Whether a dashed line is painted at `d` along it, `across` away from its axis. */
function dashed(shape: PaintShape, d: number, across: number): boolean {
  const { dash, phase = 0, stroke = 0, cap = 0 } = shape;
  const total = dash?.reduce((a, b) => a + b, 0) ?? 0;
  if (!dash || total <= 0) return true;
  let at = (((d + phase) % total) + total) % total;
  for (let i = 0; i < dash.length; i += 2) {
    if (at <= dash[i]) return true;
    at -= dash[i];
    if (at < dash[i + 1]) {
      const gap = Math.min(at, dash[i + 1] - at);
      return cap === 2 ? gap <= stroke : cap === 1 && Math.hypot(gap, across) <= stroke;
    }
    at -= dash[i + 1];
  }
  return true;
}

function bandAt(index: ShapeIndex, py: number): Uint32Array | undefined {
  const k = Math.floor((py - index.y0) * index.perPt);
  return index.bands[index.bands.length === 1 ? 0 : k === index.bands.length ? k - 1 : k];
}

/** Segments tested by one `insideShape` call at this height, to bound hostile files. */
export function shapeCost(shape: PaintShape, px: number, py: number): number {
  if (shape.inv) py = applyMat(shape.inv, px, py)[1];
  return shape.path ? bandAt(indexOf(shape), py)?.length ?? 0 : shape.boxes?.length ?? 1;
}

export function insideShape(shape: PaintShape, px: number, py: number): boolean {
  if (shape.boxes) return shape.boxes.some((b) => px >= b[0] && px <= b[2] && py >= b[1] && py <= b[3]);
  if (!shape.path) return true;
  if (shape.inv) [px, py] = applyMat(shape.inv, px, py);
  const index = indexOf(shape);
  const { segs, next, starts, before } = index;
  let winding = 0;
  let crossings = 0;
  for (const s of bandAt(index, py) ?? []) {
    const x0 = segs[4 * s];
    const y0 = segs[4 * s + 1];
    const x1 = segs[4 * s + 2];
    const y1 = segs[4 * s + 3];
    if (shape.stroke !== undefined) {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      const cap = shape.cap ?? 0;
      const [ax, ay] = [px - x0, py - y0];
      if (len === 0) {
        if (cap === 1 ? Math.hypot(ax, ay) <= shape.stroke : cap === 2 && Math.max(Math.abs(ax), Math.abs(ay)) <= shape.stroke) return true;
        continue;
      }
      const along = (ax * dx + ay * dy) / len;
      const across = Math.abs(ax * dy - ay * dx) / len;
      if (across > shape.stroke) continue;
      if (along >= 0 && along <= len) {
        if (dashed(shape, before[s] + along, across)) return true;
        continue;
      }
      // Past an end: the cap of the line, or the outer side of its bend with the next segment.
      const past = along < 0 ? -along : along - len;
      const n = next[s];
      if (!dashed(shape, before[s] + (along < 0 ? 0 : len), across)) continue;
      if (along < 0 ? starts[s] === 1 : n < 0) {
        if (cap === 2 ? past <= shape.stroke : cap === 1 && Math.hypot(across, past) <= shape.stroke) return true;
      } else if (along > len) {
        const [vx, vy] = [segs[4 * n + 2] - segs[4 * n], segs[4 * n + 3] - segs[4 * n + 1]];
        const [qx, qy] = [px - segs[4 * n], py - segs[4 * n + 1]];
        const size = Math.hypot(vx, vy);
        if (!size || qx * vx + qy * vy > 0) continue;
        if (shape.join === 1) {
          if (Math.hypot(across, past) <= shape.stroke) return true;
          continue;
        }
        if (Math.abs(qx * vy - qy * vx) / size > shape.stroke) continue;
        if (!shape.join && miterOf(segs, s, n, shape.miter ?? 10) > 1) return true;
        // Cut bend: the triangle between the outer corners of the two segments.
        const cos = (dx * vx + dy * vy) / (len * size);
        const [mx, my] = [dx / len - vx / size, dy / len - vy / size];
        const m = Math.hypot(mx, my);
        if (m > 1e-9 && (qx * mx + qy * my) / m <= shape.stroke * Math.sqrt(Math.max(0, (1 + cos) / 2))) return true;
      }
    } else if (y0 > py !== y1 > py && px < ((x1 - x0) * (py - y0)) / (y1 - y0) + x0) {
      crossings++;
      winding += y1 > y0 ? 1 : -1;
    }
  }
  return shape.stroke === undefined && (shape.evenOdd ? crossings % 2 === 1 : winding !== 0);
}

/** An upright rectangle is its own bounding box. */
export function isUprightRect(path: ArrayLike<number>, m: Mat6): boolean {
  if (path.length !== 13 || path[0] !== 0 || path[3] !== 1 || path[6] !== 1 || path[9] !== 1 || path[12] !== 4) return false;
  if (!((m[1] === 0 && m[2] === 0) || (m[0] === 0 && m[3] === 0))) return false;
  const flat = (a: number, b: number) => Math.abs(path[a] - path[b]) < 1e-3;
  return (flat(2, 5) && flat(4, 7) && flat(8, 11) && flat(10, 1)) || (flat(1, 4) && flat(5, 8) && flat(7, 10) && flat(11, 2));
}

/** One channel of a separable blend mode (ISO 32000-1 §11.3.5), from 0 to 1. */
function blendChannel(mode: string, b: number, s: number): number {
  switch (mode) {
    case 'multiply': return b * s;
    case 'screen': return b + s - b * s;
    case 'darken': return Math.min(b, s);
    case 'lighten': return Math.max(b, s);
    case 'difference': return Math.abs(b - s);
    case 'exclusion': return b + s - 2 * b * s;
    case 'overlay': return blendChannel('hard-light', s, b);
    case 'hard-light': return s <= 0.5 ? b * 2 * s : b + 2 * s - 1 - b * (2 * s - 1);
    case 'color-dodge': return b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s));
    case 'color-burn': return b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s);
    case 'soft-light':
      return s <= 0.5
        ? b - (1 - 2 * s) * b * (1 - b)
        : b + (2 * s - 1) * ((b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b)) - b);
    // Colour only: the backdrop keeps its lightness, so a text stays readable.
    case 'hue': case 'saturation': case 'color': return b;
    default: return s;
  }
}

/** Paints `src` over an opaque colour with the given blend mode. */
export function paintOver(src: ArrayLike<number>, under: ArrayLike<number>, mode?: string): [number, number, number, number] {
  const a = src[3];
  const mix = (i: number) => {
    const s = mode && mode !== 'source-over' ? 255 * blendChannel(mode, under[i] / 255, src[i] / 255) : src[i];
    return s * a + under[i] * (1 - a);
  };
  return [mix(0), mix(1), mix(2), 1];
}
