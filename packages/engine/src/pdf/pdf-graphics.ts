/**
 * Pure PDF Graphics Math, Spatial Shading Evaluation & Per-Point Raster Pixel Sampling
 * for Cyclade's Optical Vector-Physics PDF Anti-IPI Engine.
 */

import type { Rgba } from '../retina/physics-types';
import { compositeOver, parseRgba } from '../retina/physics/css-optics';

export const MAX_SURFACES = 4096;

export type Mat6 = [number, number, number, number, number, number];
export type Box4 = [number, number, number, number]; // [minX, minY, maxX, maxY] in PDF user space

export interface DecodedPdfImage {
  width: number;
  height: number;
  kind: number;
  data: ArrayLike<number>;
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
  invPatMat?: Mat6 | null;
}

export interface PaintedSurface {
  box: Box4;
  kind: 'fill' | 'shading' | 'image';
  rgba?: Rgba;
  shading?: ParsedPdfShading;
  alpha?: number;
  imgData?: DecodedPdfImage | null;
  invCtm?: Mat6 | null;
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

export function applyMat(m: Mat6, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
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
        if (parsed[3] > 0) {
          stops.push({ t: Math.max(0, Math.min(1, stop[0])), rgba: [parsed[0], parsed[1], parsed[2], 1] });
        }
      }
    }
    if (stops.length === 0) return null;
    stops.sort((a, b) => a.t - b.t);
    const p0 = parsePt2(obj[4]);
    const p1 = parsePt2(obj[5]);
    const invPatMat = patMat ? invertMat6(patMat) : null;
    if (obj[1] === 'axial' && p0 && p1 && invPatMat) {
      return { kind: 'axial', stops, p0, p1, invPatMat };
    }
    if (obj[1] === 'radial' && p0 && p1 && invPatMat) {
      const r0 = typeof obj[6] === 'number' && Number.isFinite(obj[6]) ? obj[6] : 0;
      const r1 = typeof obj[7] === 'number' && Number.isFinite(obj[7]) ? obj[7] : 1;
      return { kind: 'radial', stops, p0, p1, r0, r1, invPatMat };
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
    1,
  ];
}

export function evaluateShadingAt(shading: ParsedPdfShading, px: number, py: number, fallbackT: number): Rgba {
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
    const r0 = shading.r0 ?? 0;
    const r1 = shading.r1 ?? 1;
    const dist = Math.hypot(sx - shading.p0[0], sy - shading.p0[1]);
    const span = Math.abs(r1 - r0);
    const t = span > 1e-6 ? (dist - Math.min(r0, r1)) / span : fallbackT;
    return interpolateStops(shading.stops, t);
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
  const col = Math.floor(u * width);
  const row = Math.floor(v * height);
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

      if (s.kind === 'fill' && s.rgba) {
        cell.bg = compositeOver(s.rgba, cell.bg);
        if (s.rgba[3] >= 0.85) cell.unknownImage = false;
      } else if (s.kind === 'shading' && s.shading) {
        const sa = s.alpha ?? 1;
        const c = evaluateShadingAt(s.shading, cell.px, cell.py, cell.fx);
        cell.bg = compositeOver([c[0], c[1], c[2], sa], cell.bg);
        if (sa >= 0.85) cell.unknownImage = false;
      } else if (s.kind === 'image') {
        const sa = s.alpha ?? 1;
        if (s.imgData && s.invCtm) {
          const pxRgba = sampleImagePixelAt(s.imgData, s.invCtm, cell.px, cell.py, sa);
          if (pxRgba) {
            cell.bg = compositeOver(pxRgba, cell.bg);
            if (pxRgba[3] >= 0.85) cell.unknownImage = false;
            continue;
          }
        }
        // Fallback only when pixel buffer is unavailable (e.g., synthetic mock op-list) AND image is non-microscopic
        if (s.box[2] - s.box[0] >= 8 && s.box[3] - s.box[1] >= 8) {
          cell.unknownImage = true;
        }
      }
    }
  }
  return grid;
}
