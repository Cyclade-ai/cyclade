/**
 * Pure PDF Graphics Math, Spatial Shading Evaluation & Per-Point Raster Pixel Sampling
 * for Cyclade's Optical Vector-Physics PDF Anti-IPI Engine.
 */

import type { Rgba } from '../retina/physics-types';
import { parseRgba } from '../retina/physics/css-optics';
import { applyMat, insideShape, paintOver, shapeCost, type Box4, type Mat6, type PaintShape } from './pdf-shapes';

export { applyMat, type Box4, type Mat6 };

/** A soft mask: what its group paints decides the opacity of the content. */
export interface SoftMask {
  surfaces: PaintedSurface[];
  luminosity: boolean;
  backdrop: number;
  unknown: boolean;
}

export const MAX_SURFACES = 4096;

export interface DecodedPdfImage {
  width: number;
  height: number;
  kind: number;
  data: ArrayLike<number>;
  /** Stencil: a 0 bit paints the current colour, a 1 bit paints nothing. */
  mask?: boolean;
  /** Part of an atlas that this drawing uses, in pixels: x, y, width, height. */
  crop?: [number, number, number, number];
}

export interface ShadingStop {
  t: number;
  rgba: Rgba;
}

export interface ParsedPdfShading {
  kind: 'axial' | 'radial' | 'ramp';
  stops: ShadingStop[];
  p0?: [number, number];
  p1?: [number, number];
  r0?: number;
  r1?: number;
  /** Part of the plane that the gradient may paint, in its own space. */
  bbox?: Box4 | null;
  invPatMat?: Mat6 | null;
}

/** A tiling pattern: what one tile paints, repeated every step. */
export interface PatternTile {
  paints: SoftMask;
  inv: Mat6;
  box: Box4;
  stepX: number;
  stepY: number;
}

export interface PaintedSurface {
  box: Box4;
  kind: 'fill' | 'shading' | 'image' | 'tile';
  tile?: PatternTile;
  rgba?: Rgba;
  shading?: ParsedPdfShading;
  alpha?: number;
  imgData?: DecodedPdfImage | null;
  invCtm?: Mat6 | null;
  /** Exact outlines (path and clips) that the point must be inside of. */
  shapes?: readonly PaintShape[];
  masks?: readonly SoftMask[];
  blend?: string;
}

export interface BackgroundGridCell {
  px: number;
  py: number;
  fx: number;
  bg: Rgba;
  unknownImage: boolean;
}

export const WHITE_RGBA: Rgba = [255, 255, 255, 1];
export const BLACK_RGBA: Rgba = [0, 0, 0, 1];

export function mulMat(m1: Mat6, m2: Mat6): Mat6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

export function invertMat6(m: Mat6): Mat6 | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  return [
    m[3] * inv,
    -m[1] * inv,
    -m[2] * inv,
    m[0] * inv,
    (m[2] * m[5] - m[3] * m[4]) * inv,
    (m[1] * m[4] - m[0] * m[5]) * inv,
  ];
}

export function transformBox(m: Mat6, b: Box4): Box4 {
  const p1 = applyMat(m, b[0], b[1]);
  const p2 = applyMat(m, b[2], b[1]);
  const p3 = applyMat(m, b[2], b[3]);
  const p4 = applyMat(m, b[0], b[3]);
  return [
    Math.min(p1[0], p2[0], p3[0], p4[0]),
    Math.min(p1[1], p2[1], p3[1], p4[1]),
    Math.max(p1[0], p2[0], p3[0], p4[0]),
    Math.max(p1[1], p2[1], p3[1], p4[1]),
  ];
}

export function intersectBox(a: Box4, b: Box4): Box4 | null {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[2], b[2]);
  const y1 = Math.min(a[3], b[3]);
  if (x1 <= x0 || y1 <= y0) return null;
  return [x0, y0, x1, y1];
}

export function boxesOverlap(a: Box4, b: Box4, tol: number): boolean {
  return a[0] <= b[2] + tol && a[2] >= b[0] - tol && a[1] <= b[3] + tol && a[3] >= b[1] - tol;
}

export function parsePdfColorArg(args: unknown): Rgba | null {
  if (!Array.isArray(args) || args.length === 0) return null;
  if (typeof args[0] === 'string') {
    const parsed = parseRgba(args[0]);
    if (parsed[3] > 0) return [parsed[0], parsed[1], parsed[2], 1];
    return null;
  }
  if (
    args.length >= 4 &&
    typeof args[0] === 'number' &&
    typeof args[1] === 'number' &&
    typeof args[2] === 'number' &&
    typeof args[3] === 'number'
  ) {
    const [c, m, y, k] = args.slice(0, 4).map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
    return [
      Math.round(255 * (1 - c) * (1 - k)),
      Math.round(255 * (1 - m) * (1 - k)),
      Math.round(255 * (1 - y) * (1 - k)),
      1,
    ];
  }
  if (args.length >= 3 && typeof args[0] === 'number' && typeof args[1] === 'number' && typeof args[2] === 'number') {
    const scale = args[0] <= 1 && args[1] <= 1 && args[2] <= 1 ? 255 : 1;
    return [
      Math.max(0, Math.min(255, Math.round(args[0] * scale))),
      Math.max(0, Math.min(255, Math.round(args[1] * scale))),
      Math.max(0, Math.min(255, Math.round(args[2] * scale))),
      1,
    ];
  }
  if (args.length === 1 && typeof args[0] === 'number') {
    const g = Math.max(0, Math.min(255, Math.round(args[0] <= 1 ? args[0] * 255 : args[0])));
    return [g, g, g, 1];
  }
  return null;
}

function parsePt2(raw: unknown): [number, number] | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const arr = raw as ArrayLike<number>;
  if (typeof arr.length === 'number' && arr.length >= 2) {
    const x = Number(arr[0]);
    const y = Number(arr[1]);
    if (Number.isFinite(x) && Number.isFinite(y)) return [x, y];
  }
  return undefined;
}

export function parseShadingIR(obj: unknown, patMat?: Mat6 | null): ParsedPdfShading | null {
  if (!Array.isArray(obj) || obj.length === 0) return null;
  // pdf.js RadialAxial shading IR: ["RadialAxial", "axial"|"radial", bbox, [[t, "#rrggbb"], ...], p0, p1, r0, r1]
  if (obj[0] === 'RadialAxial' && Array.isArray(obj[3])) {
    const stops: ShadingStop[] = [];
    for (const stop of obj[3] as unknown[]) {
      if (Array.isArray(stop) && typeof stop[0] === 'number' && Number.isFinite(stop[0]) && typeof stop[1] === 'string') {
        const parsed = parseRgba(stop[1]);
        // PDF.js ends a gradient that does not extend with a "transparent" stop.
        const clear = stop[1] === 'transparent';
        if (parsed[3] > 0 || clear) {
          stops.push({ t: Math.max(0, Math.min(1, stop[0])), rgba: [parsed[0], parsed[1], parsed[2], clear ? 0 : 1] });
        }
      }
    }
    if (!stops.some((stop) => stop.rgba[3] > 0)) return null;
    const bbox = parseMinMaxBox(obj[2]);
    stops.sort((a, b) => a.t - b.t);
    const p0 = parsePt2(obj[4]);
    const p1 = parsePt2(obj[5]);
    const invPatMat = patMat ? invertMat6(patMat) : null;
    if (obj[1] === 'axial' && p0 && p1 && invPatMat) {
      return { kind: 'axial', stops, p0, p1, bbox, invPatMat };
    }
    if (obj[1] === 'radial' && p0 && p1 && invPatMat) {
      const r0 = typeof obj[6] === 'number' && Number.isFinite(obj[6]) ? obj[6] : 0;
      const r1 = typeof obj[7] === 'number' && Number.isFinite(obj[7]) ? obj[7] : 1;
      return { kind: 'radial', stops, p0, p1, r0, r1, bbox, invPatMat };
    }
    return { kind: 'ramp', stops };
  }
  // Bounded fallback scan for Mesh or other shading IR color strings
  const raw: Rgba[] = [];
  const queue: unknown[] = [obj];
  let visited = 0;
  while (queue.length > 0 && visited < 256 && raw.length < 24) {
    visited++;
    const cur = queue.shift();
    if (typeof cur === 'string' && (cur.startsWith('#') || cur.startsWith('rgb'))) {
      const parsed = parseRgba(cur);
      if (parsed[3] > 0) raw.push([parsed[0], parsed[1], parsed[2], 1]);
    } else if (Array.isArray(cur)) {
      for (let i = 0; i < Math.min(cur.length, 32); i++) queue.push(cur[i]);
    }
  }
  if (raw.length === 0) return null;
  const stops: ShadingStop[] = raw.map((rgba, idx) => ({
    t: raw.length === 1 ? 0 : idx / (raw.length - 1),
    rgba,
  }));
  return { kind: 'ramp', stops };
}

function interpolateStops(stops: ShadingStop[], tRaw: number): Rgba {
  const t = Math.max(0, Math.min(1, tRaw));
  if (stops.length === 1 || t <= stops[0].t) return stops[0].rgba;
  const last = stops[stops.length - 1];
  if (t >= last.t) return last.rgba;
  // Walk to the last stop <= t so hard split edges like `[0.01, #000], [0.01, #fff]` resolve cleanly!
  let loIdx = 0;
  for (let i = 0; i < stops.length; i++) {
    if (stops[i].t <= t) loIdx = i;
    else break;
  }
  const hiIdx = Math.min(stops.length - 1, loIdx + 1);
  const s0 = stops[loIdx];
  const s1 = stops[hiIdx];
  const span = s1.t - s0.t;
  if (span <= 1e-9) return s0.rgba;
  const f = Math.max(0, Math.min(1, (t - s0.t) / span));
  return [
    Math.round(s0.rgba[0] + (s1.rgba[0] - s0.rgba[0]) * f),
    Math.round(s0.rgba[1] + (s1.rgba[1] - s0.rgba[1]) * f),
    Math.round(s0.rgba[2] + (s1.rgba[2] - s0.rgba[2]) * f),
    s0.rgba[3] + (s1.rgba[3] - s0.rgba[3]) * f,
  ];
}

const NO_PAINT: Rgba = [255, 255, 255, 0];

/** Circle of a radial gradient that passes over the point (ISO 32000-1 §8.7.4.5.4). */
function radialAt(shading: ParsedPdfShading, sx: number, sy: number): Rgba {
  const [x0, y0] = shading.p0!;
  const r0 = shading.r0 ?? 0;
  const dr = (shading.r1 ?? 1) - r0;
  const [cx, cy] = [shading.p1![0] - x0, shading.p1![1] - y0];
  const [px, py] = [sx - x0, sy - y0];
  const a = cx * cx + cy * cy - dr * dr;
  const b = px * cx + py * cy + r0 * dr;
  const c = px * px + py * py - r0 * r0;
  let roots: number[];
  if (Math.abs(a) < 1e-9) roots = Math.abs(b) < 1e-9 ? [] : [c / (2 * b)];
  else {
    const d = b * b - a * c;
    if (d < 0) return NO_PAINT;
    roots = [(b + Math.sqrt(d)) / a, (b - Math.sqrt(d)) / a].sort((m, n) => n - m);
  }
  for (const t of roots) {
    if (r0 + t * dr < 0) continue;
    const color = interpolateStops(shading.stops, t);
    if (color[3] > 0) return color;
  }
  return NO_PAINT;
}

/** Colour of a gradient on a point. Its opacity is 0 where the gradient paints nothing. */
export function evaluateShadingAt(shading: ParsedPdfShading, px: number, py: number, fallbackT: number): Rgba {
  if (shading.bbox && shading.invPatMat) {
    const [x, y] = applyMat(shading.invPatMat, px, py);
    if (x < shading.bbox[0] || x > shading.bbox[2] || y < shading.bbox[1] || y > shading.bbox[3]) return NO_PAINT;
  }
  if (shading.kind === 'axial' && shading.p0 && shading.p1 && shading.invPatMat) {
    const [sx, sy] = applyMat(shading.invPatMat, px, py);
    const dx = shading.p1[0] - shading.p0[0];
    const dy = shading.p1[1] - shading.p0[1];
    const denom = dx * dx + dy * dy;
    const t = denom > 1e-9 ? ((sx - shading.p0[0]) * dx + (sy - shading.p0[1]) * dy) / denom : fallbackT;
    return interpolateStops(shading.stops, t);
  }
  if (shading.kind === 'radial' && shading.p0 && shading.p1 && shading.invPatMat) {
    const [sx, sy] = applyMat(shading.invPatMat, px, py);
    return radialAt(shading, sx, sy);
  }
  return interpolateStops(shading.stops, fallbackT);
}

export function extractDecodedImage(raw: unknown): DecodedPdfImage | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { width?: unknown; height?: unknown; kind?: unknown; data?: unknown };
  const width = Number(o.width);
  const height = Number(o.height);
  const kind = Number(o.kind) || 2;
  const data = o.data as ArrayLike<number> | undefined;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    !data ||
    typeof data.length !== 'number' ||
    data.length === 0
  ) {
    return null;
  }
  return { width, height, kind, data };
}

function sampleImagePixelAt(
  img: DecodedPdfImage,
  invCtm: Mat6,
  px: number,
  py: number,
  alpha: number,
): Rgba | null {
  const { width, height, kind, data } = img;
  const [uRaw, vRaw] = applyMat(invCtm, px, py);
  const u = Math.max(0, Math.min(0.999999, uRaw));
  const v = Math.max(0, Math.min(0.999999, 1 - vRaw));
  const [cx, cy, cw, ch] = img.crop ?? [0, 0, width, height];
  const col = cx + Math.floor(u * cw);
  const row = cy + Math.floor(v * ch);
  if (img.mask) {
    const byte = data[row * ((width + 7) >> 3) + (col >> 3)];
    return byte === undefined ? null : [0, 0, 0, (byte >> (7 - (col & 7))) & 1 ? 0 : alpha];
  }
  if (kind === 1) {
    // GRAYSCALE_1BPP (packed MSB-first per row)
    const rowBytes = (width + 7) >> 3;
    const idx = row * rowBytes + (col >> 3);
    if (idx >= 0 && idx < data.length) {
      const bit = (data[idx] >> (7 - (col & 7))) & 1;
      const g = bit ? 255 : 0;
      return [g, g, g, alpha];
    }
  } else if (kind === 3) {
    // RGBA_32BPP
    const idx = (row * width + col) * 4;
    if (idx >= 0 && idx + 3 < data.length) {
      return [data[idx], data[idx + 1], data[idx + 2], (data[idx + 3] / 255) * alpha];
    }
  } else if (kind === 2 || data.length >= width * height * 3) {
    // RGB_24BPP
    const idx = (row * width + col) * 3;
    if (idx >= 0 && idx + 2 < data.length) {
      return [data[idx], data[idx + 1], data[idx + 2], alpha];
    }
  } else {
    // 8-bit grayscale fallback
    const idx = row * width + col;
    if (idx >= 0 && idx < data.length) {
      const g = data[idx];
      return [g, g, g, alpha];
    }
  }
  return null;
}

export function parseMat6(raw: unknown): Mat6 | null {
  if (!raw || typeof raw !== 'object') return null;
  const arr = raw as ArrayLike<number>;
  if (typeof arr.length === 'number' && arr.length >= 6) {
    const out: Mat6 = [
      Number(arr[0]) || 0,
      Number(arr[1]) || 0,
      Number(arr[2]) || 0,
      Number(arr[3]) || 0,
      Number(arr[4]) || 0,
      Number(arr[5]) || 0,
    ];
    if (out.every(Number.isFinite)) return out;
  }
  return null;
}

export function parseMinMaxBox(raw: unknown): Box4 | null {
  if (!raw || typeof raw !== 'object') return null;
  const arr = raw as ArrayLike<number>;
  if (typeof arr.length === 'number' && arr.length >= 4) {
    const x0 = Number(arr[0]);
    const y0 = Number(arr[1]);
    const x1 = Number(arr[2]);
    const y1 = Number(arr[3]);
    if (Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1)) {
      return [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    }
  }
  return null;
}

export function pushSurface(surfaces: PaintedSurface[], s: PaintedSurface): void {
  // Keep latest (topmost) painted surfaces if a hostile PDF floods >4096 tiny decoy fills
  if (surfaces.length >= MAX_SURFACES) {
    surfaces.splice(0, MAX_SURFACES >> 1);
  }
  surfaces.push(s);
}

/**
 * Evaluates exact painted backdrop colors across a 3×3 spatial grid inside `runBox`
 * (compositing fills, spatially-evaluated shadings, and exact decoded image pixels in paint order).
 * Eliminates both 1% dark-stop gradient leaks and 1-pixel/25%-dark image border leaks!
 */
export function resolveBackgroundGrid(surfaces: PaintedSurface[], runBox: Box4): BackgroundGridCell[] {
  const xFracs = [0.1, 0.3, 0.5, 0.7, 0.9];
  const yFracs = [0.25, 0.5, 0.75];
  const dx = runBox[2] - runBox[0];
  const dy = runBox[3] - runBox[1];
  const grid: BackgroundGridCell[] = [];
  for (const fx of xFracs) {
    for (const fy of yFracs) {
      grid.push({
        px: runBox[0] + dx * fx,
        py: runBox[1] + dy * fy,
        fx,
        bg: WHITE_RGBA,
        unknownImage: false,
      });
    }
  }

  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i];
    if (!intersectBox(s.box, runBox)) continue;
    for (let gi = 0; gi < grid.length; gi++) {
      const cell = grid[gi];
      if (cell.px < s.box[0] || cell.px > s.box[2] || cell.py < s.box[1] || cell.py > s.box[3]) continue;
      const color = surfaceColorAt(s, cell.px, cell.py, cell.fx);
      if (color === 'unknown') {
        // Pixel buffer unavailable: any contrast is possible on a real picture.
        if (s.box[2] - s.box[0] >= 8 && s.box[3] - s.box[1] >= 8) cell.unknownImage = true;
      } else if (color) {
        cell.bg = paintOver(color, cell.bg, s.blend);
        if (color[3] >= 0.85) cell.unknownImage = false;
      }
    }
  }
  return grid;
}

/** Opacity that a soft mask gives to one point. */
export function softMaskAt(mask: SoftMask, px: number, py: number): number {
  if (mask.unknown) return 1;
  let under: Rgba = [mask.backdrop, mask.backdrop, mask.backdrop, 1];
  let alpha = 0;
  for (const s of mask.surfaces) {
    const c = surfaceColorAt(s, px, py, 0.5);
    if (c === 'unknown') return 1;
    if (!c) continue;
    under = paintOver(c, under, s.blend);
    alpha += (1 - alpha) * c[3];
  }
  return mask.luminosity ? (0.3 * under[0] + 0.59 * under[1] + 0.11 * under[2]) / 255 : alpha;
}

/** Segments and paints to test before knowing the colour of a surface at this height. */
export function surfaceCost(s: PaintedSurface, px: number, py: number): number {
  let cost = 1 + (s.tile?.paints.surfaces.length ?? 0) * 4;
  for (const shape of s.shapes ?? []) cost += shapeCost(shape, px, py);
  return cost;
}

function tileColorAt(tile: PatternTile, px: number, py: number): Rgba | 'unknown' | null {
  if (tile.paints.unknown) return 'unknown';
  const [x, y] = applyMat(tile.inv, px, py);
  const wrap = (v: number, lo: number, step: number) => lo + ((((v - lo) % step) + step) % step);
  const [x0, y0] = [wrap(x, tile.box[0], tile.stepX), wrap(y, tile.box[1], tile.stepY)];
  let out: Rgba | null = null;
  // A tile larger than its step also paints on the next ones.
  for (let j = 0; j < 4 && y0 + j * tile.stepY <= tile.box[3]; j++) {
    for (let i = 0; i < 4 && x0 + i * tile.stepX <= tile.box[2]; i++) {
      for (const s of tile.paints.surfaces) {
        const c = surfaceColorAt(s, x0 + i * tile.stepX, y0 + j * tile.stepY, 0.5);
        if (c === 'unknown') return c;
        if (!c) continue;
        const under: Rgba = out ?? [c[0], c[1], c[2], 0];
        const alpha = c[3] + under[3] * (1 - c[3]);
        const mix = (k: 0 | 1 | 2) => (c[k] * c[3] + under[k] * under[3] * (1 - c[3])) / alpha;
        out = [mix(0), mix(1), mix(2), alpha];
      }
    }
  }
  return out;
}

/** Outline of a mesh gradient: its triangles. Null when the mesh cannot be read. */
export function meshOutline(obj: unknown, ctm: Mat6): { box: Box4; shape?: PaintShape } | null {
  if (!Array.isArray(obj) || obj[0] !== 'Mesh') return null;
  const bounds = parseMinMaxBox(obj[5]);
  if (!bounds) return null;
  const box = transformBox(ctm, bounds);
  const xy = obj[2] as ArrayLike<number> | undefined;
  const points = xy && typeof xy.length === 'number' ? xy.length >> 1 : 0;
  if (typeof obj[4] !== 'number' || points < 3 || points % 3 || points > 60_000) return { box };
  const path: number[] = [];
  for (let i = 0; i < points; i++) path.push(i % 3 ? 1 : 0, xy![2 * i], xy![2 * i + 1]);
  return { box, shape: { path, ctm: [...ctm] as Mat6 } };
}

/** Colour and opacity that a surface paints on one point, null when it paints nothing there. */
export function surfaceColorAt(s: PaintedSurface, px: number, py: number, fx: number): Rgba | 'unknown' | null {
  if (px < s.box[0] || px > s.box[2] || py < s.box[1] || py > s.box[3]) return null;
  if (s.shapes) for (const shape of s.shapes) if (!insideShape(shape, px, py)) return null;
  let color: Rgba | null = null;
  if (s.kind === 'fill') color = s.rgba ?? null;
  else if (s.kind === 'tile') {
    const c = tileColorAt(s.tile!, px, py);
    if (c === 'unknown') return c;
    if (c) color = [c[0], c[1], c[2], c[3] * (s.alpha ?? 1)];
  } else if (s.kind === 'shading') {
    if (!s.shading) return 'unknown';
    const c = evaluateShadingAt(s.shading, px, py, fx);
    color = [c[0], c[1], c[2], (s.alpha ?? 1) * c[3]];
  } else {
    color = s.imgData && s.invCtm ? sampleImagePixelAt(s.imgData, s.invCtm, px, py, s.alpha ?? 1) : null;
    if (!color) return 'unknown';
    if (s.imgData!.mask) {
      if (!s.rgba) return color[3] > 0 ? 'unknown' : null;
      color = [s.rgba[0], s.rgba[1], s.rgba[2], color[3] > 0 ? s.rgba[3] : 0];
    }
  }
  if (!color || color[3] <= 0) return null;
  let alpha = color[3];
  for (const mask of s.masks ?? []) alpha *= softMaskAt(mask, px, py);
  return alpha > 0.004 ? [color[0], color[1], color[2], alpha] : null;
}
