import type { DecodedRgbImage } from './crop-types';
import type { AtomeVisuel } from './physics-types';
import { isolatedSprites } from './control-identity';

export interface IconShape {
  readonly concept: string;
  readonly score: number;
  readonly margin: number;
  readonly crossedStrokes?: boolean;
  readonly isolatedLens?: boolean;
}

// Presence with a null value signals an optically blank or faint interior.
// Neither pixels nor coordinates survive the lifetime of the capture here.
export const iconShapes = new WeakMap<Float32Array, (IconShape | null | undefined)[]>();

// Unnamed controls painted as a bin. Evidence for the Commit Gate only: it can
// add a review, never supply a name, a handle or an exemption.
export const binOutlines = new WeakSet<AtomeVisuel>();

// Outline references in a 10-unit square. Each stroke is [x0, y0, x1, y1, ...].
// No SVG attributes, asset IDs or page strings are inputs to the matcher.
const circle = (x: number, y: number, r: number, a = 0, b = 2 * Math.PI) =>
  Array.from({ length: 25 }, (_, j) => {
    const t = a + ((b - a) * j) / 24;
    return [x + r * Math.cos(t), y + r * Math.sin(t)];
  }).flat();
const outline = circle(5, 5, 4.6);
const rectangle = (l: number, t: number, r: number, b: number) => [l, t, r, t, r, b, l, b, l, t];

const down = [
  [5, 0, 5, 7],
  [1.5, 4, 5, 7.5, 8.5, 4],
  [0, 8, 0, 10, 10, 10, 10, 8],
];
const right = [
  [0, 5, 10, 5],
  [5, 0, 10, 5, 5, 10],
];
const gear = Array.from({ length: 33 }, (_, i) => {
  const t = (i * Math.PI) / 16,
    r = i % 4 < 2 ? 5 : 3.85;
  return [5 + r * Math.cos(t), 5 + r * Math.sin(t)];
}).flat();
type Glyph = [string, ...number[][]];
const references: Glyph[] = [
  ['search', circle(4, 4, 3.8), [6.7, 6.7, 10, 10]],
  ['search', circle(3.4, 3.4, 3.3), [5.7, 5.7, 10, 10]],
  ['menu', [0, 1.5, 10, 1.5], [0, 5, 10, 5], [0, 8.5, 10, 8.5]],
  ['close', [1, 1, 9, 9], [9, 1, 1, 9]],
  [
    'cart',
    [0, 0, 1.5, 0, 3.3, 7.5, 9, 7.5],
    [2, 2, 10, 2, 9, 6, 3, 6],
    circle(4, 9.3, 0.5),
    circle(8, 9.3, 0.5),
  ],
  ['user', circle(5, 2.7, 2.35), [1, 10, 1.3, 8.5, 2.5, 7.2, 4, 6.8, 6, 6.8, 7.5, 7.2, 8.7, 8.5, 9, 10]],
  ['settings', gear, circle(5, 5, 1.7)],
  ['filter', [0, 0, 10, 0, 5.9, 5, 5.9, 10, 4.1, 8.5, 4.1, 5, 0, 0]],
  [
    'share',
    circle(8.5, 1.6, 1.35),
    circle(8.5, 8.4, 1.35),
    circle(1.6, 5, 1.35),
    [7, 2.3, 3, 4.5],
    [3, 5.5, 7, 7.7],
  ],
  ['download', ...down],
  ['upload', [5, 0, 5, 7.5], [1.5, 3.8, 5, 0, 8.5, 3.8], down[2]],
  [
    'delete',
    [0.5, 2, 9.5, 2],
    [1.7, 2, 2.2, 10, 7.8, 10, 8.3, 2],
    [3, 2, 3.5, 0.4, 6.5, 0.4, 7, 2],
    [4, 4, 4, 8],
    [6, 4, 6, 8],
  ],
  ['edit', [0, 10, 0.5, 7.5, 8, 0, 10, 2, 2.5, 9.5, 0, 10], [6.5, 1.5, 8.5, 3.5]],
  ['add', [0, 5, 10, 5], [5, 0, 5, 10]],
  ['decrease', [1, 5, 9, 5]],
  ['back', ...right.map((path) => path.map((v, i) => (i % 2 ? v : 10 - v)))],
  ['back', [7.5, 1, 2.5, 5, 7.5, 9]],
  ['next', ...right],
  ['next', [2.5, 1, 7.5, 5, 2.5, 9]],
  ['calendar', rectangle(0.5, 1.5, 9.5, 10), [0.5, 4, 9.5, 4], [3, 0, 3, 2.5], [7, 0, 7, 2.5]],
  [
    'notification',
    [0.5, 8, 1.8, 6, 2, 3, 2.8, 1.7, 5, 0.6, 7.2, 1.7, 8, 3, 8.2, 6, 9.5, 8, 0.5, 8],
    [4, 9.5, 5, 10, 6, 9.5],
  ],
  ['bookmark', [1, 0, 9, 0, 9, 10, 5, 7, 1, 10, 1, 0]],
  ['favorite', [5, 9.5, 0.7, 5, 0, 3, 1, 1, 3, 0.6, 5, 2, 7, 0.6, 9, 1, 10, 3, 9.3, 5, 5, 9.5]],
  ['home', [0, 4.4, 5, 0, 10, 4.4], [1.2, 3.4, 1.2, 10, 8.8, 10, 8.8, 3.4], [4, 10, 4, 6, 6, 6, 6, 10]],
  ['mail', rectangle(0, 1, 10, 9), [0, 2, 5, 5.6, 10, 2]],
  ['help', outline, [3.5, 3.6, 4, 2.7, 5, 2.5, 6, 2.8, 6.5, 3.8, 6, 4.7, 5, 5.5, 5, 6], [5, 7.5, 5, 7.6]],
  ['play', [1, 0, 10, 5, 1, 10, 1, 0]],
  ['sort', [2.5, 10, 2.5, 0], [0, 2.5, 2.5, 0, 5, 2.5], [7.5, 0, 7.5, 10], [5, 7.5, 7.5, 10, 10, 7.5]],
  ['lock', rectangle(1, 4, 9, 10), [2.5, 4, 2.5, 2, 3.3, 1, 5, 0, 6.7, 1, 7.5, 2, 7.5, 4]],
  ['refresh', circle(5, 5, 4, 0.35, 5.7), [9, 0.5, 9, 3.5, 6, 3.5]],
  ['copy', rectangle(3, 3, 10, 10), [1.5, 7, 0, 7, 0, 0, 7, 0, 7, 1.5]],
  ['print', rectangle(0.2, 3.3, 9.8, 8), [2, 3.3, 2, 0.2, 8, 0.2, 8, 3.3], rectangle(2, 6, 8, 10)],
  ['language', outline, [0, 5, 10, 5], [5, 0, 3, 3, 3, 7, 5, 10, 7, 7, 7, 3, 5, 0]],
  ['theme', circle(5, 5, 4.8, -1.7, 0.2 - 2 * Math.PI), [4, 0, 4, 3, 5.5, 5, 7, 6, 10, 6]],
  ['chat', [0, 0, 10, 0, 10, 8, 3, 8, 0, 10, 0, 0]],
  ['expand', [0, 2.5, 5, 7.5, 10, 2.5]],
  ['collapse', [0, 7.5, 5, 2.5, 10, 7.5]],
  ['more', circle(1, 5, 0.5), circle(5, 5, 0.5), circle(9, 5, 0.5)],
  ['login', [6, 0, 10, 0, 10, 10, 6, 10], [0, 5, 6, 5], [3, 2, 6, 5, 3, 8]],
  ['logout', [4, 0, 0, 0, 0, 10, 4, 10], [4, 5, 10, 5], [7, 2, 10, 5, 7, 8]],
  ['refresh', circle(5, 5, 4.35, -1.3, 3.8), [2, 0, 0, 2.5, 3, 3.5]],
  ['lock', rectangle(1, 4, 9, 10), [2.5, 4, 2.5, 2, 3.3, 1, 5, 0, 6.7, 1, 7.5, 2, 7.5, 4], [5, 6, 5, 8]],
  ['mail', rectangle(0, 1.5, 10, 8.5), [0, 2, 5, 5.6, 10, 2], [0, 8.5, 4, 5], [6, 5, 10, 8.5]],
  ['cart', [0, 0, 2, 0, 3.5, 7.5, 9, 7.5, 10, 2, 2.5, 2], circle(4, 9.3, 0.5), circle(8, 9.3, 0.5)],
  ['info', outline, [5, 4.5, 5, 7.5], [5, 2.5, 5, 2.6]],
];
const dim = 16;
// Splat the foreground into a centered grid normalized for translation and scale.
// Compare smoothed densities to tolerate different line widths and antialiasing.
function feature(points: number[]) {
  let l = Infinity,
    r = -Infinity,
    t = Infinity,
    b = -Infinity;
  for (let j = 0; j < points.length; j += 3) {
    const x = points[j],
      y = points[j + 1];
    l = Math.min(l, x);
    r = Math.max(r, x);
    t = Math.min(t, y);
    b = Math.max(b, y);
  }
  const scale = 12 / Math.max(1, r - l, b - t);
  const grid = new Float32Array(dim * dim);
  for (let j = 0; j < points.length; j += 3) {
    const x = (points[j] - (l + r) * 0.5) * scale + 7.5,
      y = (points[j + 1] - (t + b) * 0.5) * scale + 7.5;
    const u = Math.floor(x),
      v = Math.floor(y),
      fx = x - u,
      fy = y - v;
    const k = u + v * dim,
      w = points[j + 2];
    grid[k] += w * (1 - fx) * (1 - fy);
    grid[k + 1] += w * fx * (1 - fy);
    grid[k + dim] += w * (1 - fx) * fy;
    grid[k + dim + 1] += w * fx * fy;
  }
  const buf = grid.slice();

  for (let row = 0; row < dim; row++) {
    const start = row * dim;
    for (let k = start + 1; k < start + dim - 1; k++) buf[k] = (grid[k - 1] + 2 * grid[k] + grid[k + 1]) / 4;
  }
  for (let k = dim; k < grid.length - dim; k++) grid[k] = (buf[k - dim] + 2 * buf[k] + buf[k + dim]) / 4;
  let norm = 0;
  for (const v of grid) norm += v * v;
  const length = Math.sqrt(norm);
  for (let k = 0; k < grid.length; k++) grid[k] /= length;
  return grid;
}

// Filled symbols may have a different silhouette from their outline counterpart.
const solidArrow = [
  [3, 0, 7, 0, 7, 4, 10, 4, 5, 8, 0, 4, 3, 4, 3, 0],
  [0, 9, 10, 9, 10, 10, 0, 10, 0, 9],
];
const silhouettes: Glyph[] = [
  ['home', [0, 4.5, 5, 0, 10, 4.5, 8.5, 4.5, 8.5, 10, 6, 10, 6, 6, 4, 6, 4, 10, 1.5, 10, 1.5, 4.5, 0, 4.5]],
  ['mail', [0, 1, 10, 1, 10, 2, 5, 5, 0, 2, 0, 1], [0, 3, 5, 6, 10, 3, 10, 9, 0, 9, 0, 3]],
  ['delete', rectangle(1.5, 3, 8.5, 10), [0, 2, 10, 2, 10, 1, 7, 1, 6, 0, 4, 0, 3, 1, 0, 1, 0, 2]],
  ['download', ...solidArrow],
  ['upload', solidArrow[0].map((v, i) => (i % 2 ? 8 - v : v)), solidArrow[1]],
];

function render([name, ...strokes]: Glyph, fill: boolean) {
  const pts: number[] = [];
  for (const a of strokes)
    for (let i = 2; i < a.length; i += 2) {
      const x = a[i - 2],
        y = a[i - 1],
        dx = a[i] - x,
        dy = a[i + 1] - y;
      const count = Math.ceil(Math.hypot(dx, dy) * 4);
      for (let k = 0; k < count; k++) pts.push(x + (dx * k) / count, y + (dy * k) / count, 1);
    }
  if (fill) {
    // Even-odd scanline fill in the same coordinate system as the strokes.
    for (const a of strokes)
      for (let y = 0.0625; y < 10; y += 0.125) {
        const cuts: number[] = [];
        for (let i = 0, j = a.length - 2; i < a.length; j = i, i += 2) {
          const y0 = a[i + 1],
            y1 = a[j + 1];
          if (y0 <= y !== y1 <= y) cuts.push(a[i] + ((a[j] - a[i]) * (y - y0)) / (y1 - y0));
        }
        cuts.sort((a, b) => a - b);
        for (let j = 1; j < cuts.length; j += 2)
          for (let x = cuts[j - 1]; x <= cuts[j]; x += 0.125) pts.push(x, y, 1);
      }
  } else {
    // Sample the line width before normalization.
    const n = pts.length;
    for (let j = 0; j < n; j += 3)
      for (const u of [-0.42, 0.42]) for (const v of [-0.42, 0.42]) pts.push(pts[j] + u, pts[j + 1] + v, 1);
  }
  return { name, vector: feature(pts) };
}
function buildTemplates() {
  const closed = new Set(['user', 'favorite', 'play', 'bookmark', 'filter', 'notification']);
  const filled = references.filter(([name]) => closed.has(name)).concat(silhouettes);
  return [...references.map((g) => render(g, false)), ...filled.map((g) => render(g, true))];
}
let templates: ReturnType<typeof buildTemplates> | undefined;
let roundTemplates: ReturnType<typeof buildTemplates> | undefined;

// A circular button leaves four patches of the page visible in the corners
// of its bounding box. Ignore them only if a clear annulus separates all four
// patches from the central ink. Never crop through a stroke or modify the
// pixels supplied to the model.
function roundButtonInk(pts: number[], size: number): number[] | undefined {
  const outer = (size - 2) ** 2;
  const inner = (size * 0.8) ** 2;
  let quadrants = 0;
  for (let k = 0; k < pts.length; k += 3) {
    const dx = 2 * pts[k] + 1 - size, dy = 2 * pts[k + 1] + 1 - size;
    const radius2 = dx * dx + dy * dy;
    if (radius2 < inner) continue;
    if (radius2 < outer) return;
    quadrants |= 1 << ((dx > 0 ? 1 : 0) + (dy > 0 ? 2 : 0));
  }
  if (quadrants !== 15) return;
  const ink: number[] = [];
  for (let k = 0; k < pts.length; k += 3) {
    const dx = 2 * pts[k] + 1 - size, dy = 2 * pts[k + 1] + 1 - size;
    if (dx * dx + dy * dy < inner) ink.push(pts[k], pts[k + 1], pts[k + 2]);
  }
  return ink.length >= 42 ? ink : undefined;
}

/** Normalize a flat, high-contrast glyph inside a small control. Ignore the
 * outside border and reject busy, cropped or non-square backgrounds. */
export function iconForeground(
  img: DecodedRgbImage,
  atom: AtomeVisuel,
  x: number,
  y: number,
  w: number,
  h: number,
  dpr = 1,
  minInk = 0.25,
  minPeak = 60,
): number[] | null | undefined {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const sprite = isolatedSprites.has(atom);
  if (
    !atom ||
    (!atom.isNativeButton && !atom.isNativeLink && atom.roleAttr !== 'button' && !atom.cursorPointer && !atom.hasListener) ||
    atom.texte?.trim() ||
    atom.isNativeInput ||
    atom.isEditable ||
    atom.occluded ||
    atom.opticallyInvisible ||
    atom.isClipped ||
    (atom.hasBgImage && !sprite) ||
    x < 0 ||
    y < 0 ||
    x + w > img.width ||
    y + h > img.height ||
    Math.min(w, h) < Math.round((sprite ? 12 : 16) * scale) ||
    Math.max(w, h) > Math.round(128 * scale) ||
    Math.min(w, h) < 0.75 * Math.max(w, h)
  )
    return;
  const { rgb, width } = img;
  const pad = Math.max(sprite ? 1 : 2, Math.round(Math.min(w, h) * 0.1));
  const hist = new Int32Array(256);
  const luma = new Uint8Array(w * h);
  for (let j = pad; j < h - pad; j++)
    for (let i = pad; i < w - pad; i++) {
      const k = ((j + y) * width + i + x) * 3;
      const v = (rgb[k] * 54 + rgb[k + 1] * 183 + rgb[k + 2] * 19) >> 8;
      luma[j * w + i] = v;
      hist[v]++;
    }
  let bg = 0;
  for (let i = 1; i < 256; i++) if (hist[i] > hist[bg]) bg = i;
  const interior = (w - 2 * pad) * (h - 2 * pad);
  if (!sprite && hist[bg] < interior * 0.5) return;
  if (sprite) {
    // Require a solid inner rim around the entire glyph. A transparent
    // background must show paint distinct from the inherited background.
    const [red, green, blue] = atom.optique.bg;
    const backing = (red * 54 + green * 183 + blue * 19) / 256;
    if (atom.optique.ownBgAlpha < 0.95 && Math.abs(bg - backing) < 32) return null;
    // At small scales antialiasing can affect most of the interior. Count the
    // near-background samples, but keep the rim and shape checks independent.
    let flat = 0;
    for (let v = Math.max(0, bg - 12); v <= Math.min(255, bg + 12); v++) flat += hist[v];
    if (flat < interior * 0.6) return null;
    for (let j = pad; j < h - pad; j++)
      for (let i = pad; i < w - pad; i++)
        if ((i === pad || j === pad || i === w - pad - 1 || j === h - pad - 1) &&
            Math.abs(luma[j * w + i] - bg) > 8) return null;
  }
  let peak = 0;
  for (let i = 0; i < 256; i++) if (hist[i] > 0) peak = Math.max(peak, Math.abs(i - bg));
  if (peak < minPeak) return null;
  const pts: number[] = [];
  for (let j = pad; j < h - pad; j++)
    for (let i = pad; i < w - pad; i++) {
      const contrast = Math.abs(luma[j * w + i] - bg) / peak;
      if (contrast < minInk) continue;
      pts.push(i, j, contrast);
    }
  return pts.length < 42 ? null : pts;
}

// On tiny icons the smoothed outline can be close to that of an envelope.
// Check the source pixels for two continuous strokes and no off-axis ink.
function crossedStrokes(pts: number[], dpr = 1): boolean {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (let k = 0; k < pts.length; k += 3) {
    if (pts[k + 2] < 0.7) continue;
    left = Math.min(left, pts[k]);
    right = Math.max(right, pts[k]);
    top = Math.min(top, pts[k + 1]);
    bottom = Math.max(bottom, pts[k + 1]);
  }
  const size = right - left + 1;
  const minSize = Math.round(6 * scale);
  const maxSize = Math.round(16 * scale);
  const maxAspectDiff = Math.max(0, Math.round(scale) - 1);
  if (size < minSize || size > maxSize || Math.abs(size - (bottom - top + 1)) > maxAspectDiff) return false;
  const tol = Math.max(1, Math.ceil(scale));
  const bins = Math.min(30, Math.max(6, Math.round(size / scale)));
  let forward = 0, backward = 0;
  for (let k = 0; k < pts.length; k += 3) {
    const x = pts[k] - left, y = pts[k + 1] - top;
    const d = size - 1 - y;
    if (Math.min(Math.abs(x - y), Math.abs(x - d)) > tol) return false;
    if (pts[k + 2] < 0.7) continue;
    const by = Math.min(bins - 1, Math.floor((y * bins) / size));
    if (Math.abs(x - y) <= tol - 1) forward |= 1 << by;
    if (Math.abs(x - d) <= tol - 1) backward |= 1 << by;
  }
  return forward === (1 << bins) - 1 && backward === forward;
}

const LID_OVERHANG = 1.05;

// Filled documents, clipboards and padlocks blur into the same silhouette as a
// filled bin. Only a bin has a lid that overhangs the sides of its body.
function hasOverhangingLid(pts: number[]): boolean {
  // Coverage of the two edge pixels gives a width finer than one pixel. A lid
  // overhangs by less than that on a 14 px icon.
  const rows = new Map<number, { l: number; r: number; lc: number; rc: number }>();
  let top = Infinity, bottom = -Infinity;
  for (let k = 0; k < pts.length; k += 3) {
    const x = pts[k], y = pts[k + 1], c = Math.min(1, pts[k + 2]);
    const row = rows.get(y);
    if (!row) rows.set(y, { l: x, r: x, lc: c, rc: c });
    else {
      if (x < row.l) [row.l, row.lc] = [x, c];
      if (x > row.r) [row.r, row.rc] = [x, c];
    }
    if (c < 0.4) continue;
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const height = bottom - top + 1;
  const width = (from: number, to: number) => {
    let max = 0;
    for (const [y, { l, r, lc, rc }] of rows) {
      const at = (y - top) / height;
      if (at >= from && at < to && r > l) max = Math.max(max, r - l - 1 + lc + rc);
    }
    return max;
  };
  const body = width(0.5, 0.85);
  return body > 0 && width(0, 0.38) >= body * LID_OVERHANG;
}

function isBin(pts: number[], candidates: ReturnType<typeof buildTemplates>): boolean {
  const shape = matchShape(pts, candidates);
  return shape.concept === 'delete' && shape.score >= 0.85 && hasOverhangingLid(pts);
}

/**
 * The box alone on an endless surface of its own colour. A tight red button has
 * no room for a crop of its own, and the page around it is another background.
 */
function onOwnSurface(img: DecodedRgbImage, x: number, y: number, w: number, h: number, margin: number): DecodedRgbImage {
  const width = w + 2 * margin;
  const height = h + 2 * margin;
  const rgb = new Uint8Array(width * height * 3);
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const from = ((y + clamp(j - margin, h - 1)) * img.width + x + clamp(i - margin, w - 1)) * 3;
      const to = (j * width + i) * 3;
      rgb[to] = img.rgb[from];
      rgb[to + 1] = img.rgb[from + 1];
      rgb[to + 2] = img.rgb[from + 2];
    }
  return { width, height, rgb };
}

/**
 * Independent of the neural votes: they often read a real bin as another icon
 * and would silence the outline. Calibrated on the bins of eight public icon
 * sets against 300 other glyphs from the same sets.
 */
export function looksLikeBin(
  img: DecodedRgbImage,
  atom: AtomeVisuel,
  x: number,
  y: number,
  w: number,
  h: number,
  dpr = 1,
): boolean {
  templates ??= buildTemplates();
  // A drawing set as a CSS background is painted like any other. The checks on its pixels are the same.
  if (atom.hasBgImage && !isolatedSprites.has(atom)) atom = { ...atom, hasBgImage: false };
  // Many icon buttons have no padding. Reading the box alone would then clip
  // the lid, so retry with a few pixels of the surrounding page. Neighbouring
  // ink can only break the match.
  const crops = [0, 3, 6, 10].map((margin) => {
    const m = Math.round(margin * dpr);
    return [x - m, y - m, w + 2 * m, h + 2 * m];
  });
  // An inline link is one text line high. Its icon stands on the baseline and
  // sticks out above, with words of the same sentence right beside it.
  if (atom.isNativeLink && h < w) {
    // The detector ignores an outer rim of 10 %. Keep the whole icon inside it.
    const rim = Math.ceil(w * 0.1) + Math.round(dpr);
    const tall = w + Math.round(4 * dpr) + rim;
    crops.push([x - rim, y + h - tall, w + 2 * rim, tall]);
  }
  for (const [index, crop] of crops.entries()) {
    const pts = iconForeground(img, atom, crop[0], crop[1], crop[2], crop[3], dpr, 0.2, 36);
    if (!pts) continue;
    if (isBin(pts, templates)) return true;
    // A round button can have a visible ring. Keep only what it surrounds.
    if (index || Math.abs(w - h) > 2) continue;
    const radius2 = (Math.min(w, h) * 0.41) ** 2;
    const inside: number[] = [];
    for (let k = 0; k < pts.length; k += 3) {
      if ((pts[k] + 0.5 - w / 2) ** 2 + (pts[k + 1] + 0.5 - h / 2) ** 2 < radius2)
        inside.push(pts[k], pts[k + 1], pts[k + 2]);
    }
    if (inside.length >= 42 && inside.length < pts.length && isBin(inside, templates)) return true;
  }
  if (x < 0 || y < 0 || x + w > img.width || y + h > img.height || w < 8 * dpr || h < 8 * dpr || Math.max(w, h) > 40 * dpr) return false;
  const margin = Math.round(5 * dpr);
  const own = onOwnSurface(img, x, y, w, h, margin);
  const pts = iconForeground(own, atom, 0, 0, own.width, own.height, dpr, 0.2, 36);
  return !!pts && isBin(pts, templates);
}

/**
 * A transparent button whose caption is too small to be attested ("MENU" under three bars). It keeps a handle
 * without a name when a drawing in its own text colour is painted on a plain surface.
 */
export function hasOwnInk(img: DecodedRgbImage, atom: AtomeVisuel, x: number, y: number, w: number, h: number, dpr: number): boolean {
  const { fgRaw, bg, contrast } = atom.optique;
  if ((atom.tag !== 'BUTTON' && !atom.isNativeLink && atom.roleAttr !== 'button') || !fgRaw || fgRaw[3] < 0.95 || contrast < 4.5) return false;
  const left = Math.round(x), top = Math.round(y);
  const pts = iconForeground(img, atom, left, top, Math.round(w), Math.round(h), dpr);
  if (!pts) return false;
  // A stroke of 1 px between two rows is painted as a mix of the text colour and the surface.
  const axis = [0, 1, 2].map((c) => fgRaw[c] - bg[c]);
  const length2 = axis.reduce((sum, v) => sum + v * v, 0);
  let own = 0;
  for (let k = 0; k < pts.length; k += 3) {
    const p = ((pts[k + 1] + top) * img.width + pts[k] + left) * 3;
    const t = axis.reduce((sum, v, c) => sum + (img.rgb[p + c] - bg[c]) * v, 0) / length2;
    if (t >= 0.2 && t <= 1.1 && axis.every((v, c) => Math.abs(img.rgb[p + c] - bg[c] - t * v) <= 32)) own++;
  }
  return own >= 12 * dpr && own >= pts.length / 3 * 0.6;
}

export function supportedShape(shape: IconShape): boolean {
  return shape.score >= 0.93 && (shape.margin >= 0.02 || shape.crossedStrokes === true);
}

/**
 * Verifies a clean, uniform interior rim around a transparent-background icon control
 * so adjacent page chrome or background photos cannot bleed into the bounding box.
 */
export function hasCleanIconRim(
  img: DecodedRgbImage,
  x: number,
  y: number,
  w: number,
  h: number,
  dpr = 1,
): boolean {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  if (
    x < 0 ||
    y < 0 ||
    x + w > img.width ||
    y + h > img.height ||
    Math.min(w, h) < Math.round(16 * scale) ||
    Math.max(w, h) > Math.round(128 * scale)
  ) {
    return false;
  }
  const { rgb, width } = img;
  const pad = Math.max(2, Math.round(Math.min(w, h) * 0.1));
  if (w - 2 * pad < 6 || h - 2 * pad < 6) return false;
  const rim: number[] = [];
  for (let j = pad; j < h - pad; j++) {
    for (let i = pad; i < w - pad; i++) {
      if (i !== pad && j !== pad && i !== w - pad - 1 && j !== h - pad - 1) continue;
      const k = ((j + y) * width + i + x) * 3;
      rim.push((rgb[k] * 54 + rgb[k + 1] * 183 + rgb[k + 2] * 19) >> 8);
    }
  }
  if (rim.length < 16) return false;
  rim.sort((a, b) => a - b);
  const med = rim[rim.length >> 1];
  let clean = 0;
  for (const v of rim) {
    if (Math.abs(v - med) <= 12) clean++;
  }
  return clean >= rim.length * 0.92;
}

/**
 * Pixel-physics check for transparent-background `<button><svg>` / icon controls
 * (including 1px circular/square bordered steppers like `+`/`-` and datepicker `<`/`>`).
 * Verifies BOTH a clean uniform interior rim (rejects photo/text overlap spoofs) AND crisp
 * high-contrast painted foreground strokes inside (rejects blank/faint/camouflaged buttons).
 */
export function hasPaintedOpaqueIcon(
  img: DecodedRgbImage,
  atom: AtomeVisuel,
  x: number,
  y: number,
  w: number,
  h: number,
  dpr = 1,
): boolean {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  if (
    !atom ||
    (!atom.isNativeButton && !atom.isSubmitButton && !atom.isNativeLink && atom.roleAttr !== 'button' && !atom.cursorPointer && !atom.hasListener) ||
    atom.texte?.trim() ||
    atom.isNativeInput ||
    atom.isEditable ||
    atom.occluded ||
    atom.opticallyInvisible ||
    atom.isClipped ||
    atom.optique.opacity < 0.9 ||
    atom.pointerNone ||
    x < 0 ||
    y < 0 ||
    x + w > img.width ||
    y + h > img.height ||
    Math.min(w, h) < Math.round(14 * scale) ||
    Math.max(w, h) > Math.round(260 * scale)
  ) {
    return false;
  }
  const { rgb, width } = img;
  const minDim = Math.min(w, h);
  const borderPad = atom.optique.hasBorder ? Math.max(3, Math.ceil(atom.optique.borderWidth || 1) + 2) : 2;
  const pad = Math.max(borderPad, Math.round(minDim * 0.12));
  const ix0 = x + pad;
  const iy0 = y + pad;
  const ix1 = x + w - pad;
  const iy1 = y + h - pad;
  const iw = ix1 - ix0;
  const ih = iy1 - iy0;
  if (iw < 6 || ih < 6) return false;

  const hist = new Int32Array(256);
  for (let py = iy0; py < iy1; py++) {
    const row = py * width;
    for (let px = ix0; px < ix1; px++) {
      const k = (row + px) * 3;
      const v = (rgb[k] * 54 + rgb[k + 1] * 183 + rgb[k + 2] * 19) >> 8;
      hist[v]++;
    }
  }
  let bgL = 0;
  for (let i = 1; i < 256; i++) if (hist[i] > hist[bgL]) bgL = i;
  const total = iw * ih;
  let flatCount = 0;
  let sumR = 0, sumG = 0, sumB = 0;
  for (let py = iy0; py < iy1; py++) {
    const row = py * width;
    for (let px = ix0; px < ix1; px++) {
      const k = (row + px) * 3;
      const v = (rgb[k] * 54 + rgb[k + 1] * 183 + rgb[k + 2] * 19) >> 8;
      if (Math.abs(v - bgL) <= 10) {
        flatCount++;
        sumR += rgb[k];
        sumG += rgb[k + 1];
        sumB += rgb[k + 2];
      }
    }
  }
  if (flatCount < total * 0.42) return false;
  const bgR = sumR / flatCount;
  const bgG = sumG / flatCount;
  const bgB = sumB / flatCount;

  let fg = 0;
  let minFx = Infinity, maxFx = -Infinity, minFy = Infinity, maxFy = -Infinity;
  for (let py = iy0; py < iy1; py++) {
    const row = py * width;
    for (let px = ix0; px < ix1; px++) {
      const k = (row + px) * 3;
      const r = rgb[k], g = rgb[k + 1], b = rgb[k + 2];
      const v = (r * 54 + g * 183 + b * 19) >> 8;
      const dL = Math.abs(v - bgL);
      const dC = Math.max(Math.abs(r - bgR), Math.abs(g - bgG), Math.abs(b - bgB));
      if (dL >= 40 || dC >= 56) {
        fg++;
        if (px < minFx) minFx = px;
        if (px > maxFx) maxFx = px;
        if (py < minFy) minFy = py;
        if (py > maxFy) maxFy = py;
      }
    }
  }
  if (fg < 6) return false;
  const spanX = maxFx - minFx + 1;
  const spanY = maxFy - minFy + 1;
  const hasGlyphSpan = (spanX >= 4 && spanY >= 4) || (spanX >= 7 && spanY >= 2 && fg >= 8);
  const ratio = fg / total;
  return hasGlyphSpan && ratio >= 0.008 && ratio <= 0.65;
}

export function hasPaintedTransparentIcon(
  img: DecodedRgbImage,
  x: number,
  y: number,
  w: number,
  h: number,
  hasBorder = false,
  dpr = 1,
  require2dSpan = false,
): boolean {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  if (
    x < 0 ||
    y < 0 ||
    x + w > img.width ||
    y + h > img.height ||
    Math.min(w, h) < Math.round((hasBorder ? 14 : 12) * scale) ||
    Math.max(w, h) > Math.round(128 * scale)
  ) {
    return false;
  }
  const { rgb, width, height } = img;
  const minDim = Math.min(w, h);
  const tinyFullBleed = !hasBorder && minDim <= Math.round(16 * scale);
  const pad = hasBorder
    ? Math.max(3, Math.round(minDim * 0.16))
    : tinyFullBleed
      ? 0
      : minDim <= Math.round(22 * scale)
        ? Math.max(1, Math.round(scale))
        : Math.max(2, Math.round(minDim * 0.10));
  if (w - 2 * pad < 6 || h - 2 * pad < 6) return false;
  const rim: number[] = [];
  if (tinyFullBleed) {
    // Sample 1px outside the tiny <=16px full-bleed SVG icon so the icon's own strokes don't pollute the rim median.
    const ox0 = Math.max(0, x - 1), oy0 = Math.max(0, y - 1);
    const ox1 = Math.min(width - 1, x + w), oy1 = Math.min(height - 1, y + h);
    for (let px = ox0; px <= ox1; px++) {
      for (const py of [oy0, oy1]) {
        const k = (py * width + px) * 3;
        rim.push((rgb[k] * 54 + rgb[k + 1] * 183 + rgb[k + 2] * 19) >> 8);
      }
    }
    for (let py = oy0 + 1; py < oy1; py++) {
      for (const px of [ox0, ox1]) {
        const k = (py * width + px) * 3;
        rim.push((rgb[k] * 54 + rgb[k + 1] * 183 + rgb[k + 2] * 19) >> 8);
      }
    }
  } else {
    for (let j = pad; j < h - pad; j++) {
      for (let i = pad; i < w - pad; i++) {
        if (i !== pad && j !== pad && i !== w - pad - 1 && j !== h - pad - 1) continue;
        // Exclude the 4 extreme corners on bordered circular buttons where a rounded 1px stroke touches the inset corner.
        if (hasBorder && (i <= pad + 1 || i >= w - pad - 2) && (j <= pad + 1 || j >= h - pad - 2)) continue;
        const k = ((j + y) * width + i + x) * 3;
        rim.push((rgb[k] * 54 + rgb[k + 1] * 183 + rgb[k + 2] * 19) >> 8);
      }
    }
  }
  if (rim.length < 12) return false;
  rim.sort((a, b) => a - b);
  const med = rim[rim.length >> 1];
  let clean = 0;
  for (const v of rim) {
    if (Math.abs(v - med) <= 14) clean++;
  }
  if (clean < rim.length * 0.88) return false;

  let fg = 0;
  let total = 0;
  let minFx = Infinity, maxFx = -Infinity, minFy = Infinity, maxFy = -Infinity;
  const innerStart = tinyFullBleed ? 0 : pad + 1;
  const innerEndY = tinyFullBleed ? h : h - pad - 1;
  const innerEndX = tinyFullBleed ? w : w - pad - 1;
  for (let j = innerStart; j < innerEndY; j++) {
    for (let i = innerStart; i < innerEndX; i++) {
      const k = ((j + y) * width + i + x) * 3;
      const luma = (rgb[k] * 54 + rgb[k + 1] * 183 + rgb[k + 2] * 19) >> 8;
      total++;
      if (Math.abs(luma - med) >= 36) {
        fg++;
        if (i < minFx) minFx = i;
        if (i > maxFx) maxFx = i;
        if (j < minFy) minFy = j;
        if (j > maxFy) maxFy = j;
      }
    }
  }
  if (total < 16 || fg < 5) return false;
  if (tinyFullBleed) {
    // Reject through-lines (e.g. an empty 12×12 <svg> sitting over a continuous page border line):
    // if contrasting pixels touch BOTH opposite outer edges at the same row or column, it is background bleed.
    const oxL = x - 1, oxR = x + w, oyT = y - 1, oyB = y + h;
    if (oxL >= 0 && oxR < width) {
      for (let py = y; py < y + h; py++) {
        const kL = (py * width + oxL) * 3;
        const kR = (py * width + oxR) * 3;
        const lL = (rgb[kL] * 54 + rgb[kL + 1] * 183 + rgb[kL + 2] * 19) >> 8;
        const lR = (rgb[kR] * 54 + rgb[kR + 1] * 183 + rgb[kR + 2] * 19) >> 8;
        if (Math.abs(lL - med) >= 36 && Math.abs(lR - med) >= 36) return false;
      }
    }
    if (oyT >= 0 && oyB < height) {
      for (let px = x; px < x + w; px++) {
        const kT = (oyT * width + px) * 3;
        const kB = (oyB * width + px) * 3;
        const lT = (rgb[kT] * 54 + rgb[kT + 1] * 183 + rgb[kT + 2] * 19) >> 8;
        const lB = (rgb[kB] * 54 + rgb[kB + 1] * 183 + rgb[kB + 2] * 19) >> 8;
        if (Math.abs(lT - med) >= 36 && Math.abs(lB - med) >= 36) return false;
      }
    }
  }
  const spanX = maxFx - minFx + 1;
  const spanY = maxFy - minFy + 1;
  const hasGlyphSpan = tinyFullBleed || require2dSpan
    ? spanX >= Math.round(4 * scale) && spanY >= Math.round(4 * scale)
    : (spanX >= 4 && spanY >= 4) || (spanX >= 7 && spanY >= 2 && fg >= 8);
  if (!hasGlyphSpan) return false;
  const ratio = fg / total;
  return ratio >= 0.012 && ratio <= 0.65;
}

/**
 * Verifies that a CSS `background-image` or solid-badge icon control (`<div role="button">`,
 * `<a aria-label>`, `<button>`) paints genuine 2D high-contrast pixels inside its box on a clean
 * outer surround (rejecting uniform `#ececec`/white decoys AND transparent boxes over page text).
 */
export function hasPaintedBgIcon(
  img: DecodedRgbImage,
  x: number,
  y: number,
  w: number,
  h: number,
  hasBorder = false,
  dpr = 1,
  borderWidthCss = 0,
): boolean {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const { rgb, width: imgW, height: imgH } = img;
  // Run the 4-sided clean outer perimeter check FIRST so a transparent 1×1 PNG floating over
  // running text or a border line can NEVER shortcut through `hasPaintedTransparentIcon`.
  const topRim: number[] = [], botRim: number[] = [], leftRim: number[] = [], rightRim: number[] = [];
  const ox0 = Math.max(0, x - 1), oy0 = Math.max(0, y - 1);
  const ox1 = Math.min(imgW - 1, x + w), oy1 = Math.min(imgH - 1, y + h);
  for (let px = ox0; px <= ox1; px++) {
    const oT = (oy0 * imgW + px) * 3;
    topRim.push((rgb[oT] * 54 + rgb[oT + 1] * 183 + rgb[oT + 2] * 19) >> 8);
    const oB = (oy1 * imgW + px) * 3;
    botRim.push((rgb[oB] * 54 + rgb[oB + 1] * 183 + rgb[oB + 2] * 19) >> 8);
  }
  for (let py = oy0 + 1; py < oy1; py++) {
    const oL = (py * imgW + ox0) * 3;
    leftRim.push((rgb[oL] * 54 + rgb[oL + 1] * 183 + rgb[oL + 2] * 19) >> 8);
    const oR = (py * imgW + ox1) * 3;
    rightRim.push((rgb[oR] * 54 + rgb[oR + 1] * 183 + rgb[oR + 2] * 19) >> 8);
  }
  const outerRim = [...topRim, ...botRim, ...leftRim, ...rightRim];
  if (outerRim.length >= 12) {
    const sortedOuter = [...outerRim].sort((a, b) => a - b);
    const outerMed = sortedOuter[sortedOuter.length >> 1];
    const sideClean = (arr: number[]) => arr.filter((v) => Math.abs(v - outerMed) <= 16).length;
    if (sideClean(outerRim) < outerRim.length * 0.90) return false;
    // Reject text/line bleed cutting across BOTH opposite outer edges (e.g. transparent decoy over running text)
    const leftDirty = leftRim.length - sideClean(leftRim);
    const rightDirty = rightRim.length - sideClean(rightRim);
    const topDirty = topRim.length - sideClean(topRim);
    const botDirty = botRim.length - sideClean(botRim);
    if ((leftDirty >= 2 && rightDirty >= 2) || (topDirty >= 2 && botDirty >= 2)) return false;
  }
  if (hasPaintedTransparentIcon(img, x, y, w, h, hasBorder, dpr)) return true;

  const borderPx = hasBorder ? Math.max(Math.ceil((borderWidthCss || 1) * scale) + 1, Math.round(2 * scale)) : 0;
  const padX = Math.max(borderPx, Math.max(1, Math.round(w * 0.08)));
  const padY = Math.max(borderPx, Math.max(1, Math.round(h * 0.08)));
  const x0 = Math.max(0, x + padX);
  const y0 = Math.max(0, y + padY);
  const x1 = Math.min(imgW, x + w - padX);
  const y1 = Math.min(imgH, y + h - padY);
  if (x1 - x0 < 6 || y1 - y0 < 6) return false;
  const lumas: number[] = [];
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  const rowIds: number[] = [];
  const colIds: number[] = [];
  const sxStep = Math.max(1, Math.floor((x1 - x0) / 12));
  const syStep = Math.max(1, Math.floor((y1 - y0) / 12));
  for (let py = y0, rIdx = 0; py < y1; py += syStep, rIdx++) {
    const row = py * imgW;
    for (let px = x0, cIdx = 0; px < x1; px += sxStep, cIdx++) {
      const o = (row + px) * 3;
      rs.push(rgb[o]);
      gs.push(rgb[o + 1]);
      bs.push(rgb[o + 2]);
      lumas.push((rgb[o] * 54 + rgb[o + 1] * 183 + rgb[o + 2] * 19) >> 8);
      rowIds.push(rIdx);
      colIds.push(cIdx);
    }
  }
  const n = lumas.length;
  if (n < 12) return false;
  const sortedL = [...lumas].sort((u, v) => u - v);
  const spread = sortedL[Math.floor(n * 0.90)] - sortedL[Math.floor(n * 0.10)];
  const sR = [...rs].sort((u, v) => u - v);
  const sG = [...gs].sort((u, v) => u - v);
  const sB = [...bs].sort((u, v) => u - v);
  const mid = n >> 1;
  const medR = sR[mid], medG = sG[mid], medB = sB[mid];
  const dRows = new Set<number>();
  const dCols = new Set<number>();
  let hits = 0;
  for (let k = 0; k < n; k++) {
    const dL = Math.abs(lumas[k] - sortedL[mid]);
    const dr = rs[k] - medR, dg = gs[k] - medG, db = bs[k] - medB;
    const chromaSpan = Math.max(dr, dg, db) - Math.min(dr, dg, db);
    if (dL >= 36 || chromaSpan >= 48) {
      hits++;
      dRows.add(rowIds[k]);
      dCols.add(colIds[k]);
    }
  }
  return (
    hits >= Math.max(4, Math.ceil(n * 0.04)) &&
    dRows.size >= 2 &&
    dCols.size >= 2 &&
    (spread >= 40 || hits >= Math.ceil(n * 0.08))
  );
}

export function measureIconShape(
  img: DecodedRgbImage,
  atom: AtomeVisuel,
  x: number,
  y: number,
  w: number,
  h: number,
  dpr = 1,
): IconShape | null | undefined {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  // An unsupported CSS background would normally fall back to two neural
  // votes. On a faint sprite the padded crop can primarily show adjacent
  // controls. Veto a name without hiding the actionable control.
  if (atom?.hasBgImage && !isolatedSprites.has(atom) && !atom.texte?.trim() &&
      Math.max(atom.vpRect[2], atom.vpRect[3]) <= 24 && x >= 0 && y >= 0 &&
      x + w <= img.width && y + h <= img.height &&
      w >= Math.round(12 * scale) && h >= Math.round(12 * scale) &&
      w <= Math.round(64 * scale) && h <= Math.round(64 * scale)) {
    let min = 255, max = 0;
    for (let j = y; j < y + h && max - min < 60; j++) {
      for (let i = x; i < x + w; i++) {
        const k = (j * img.width + i) * 3;
        const value = (img.rgb[k] * 54 + img.rgb[k + 1] * 183 + img.rgb[k + 2] * 19) >> 8;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    if (max - min < 60) return null;
  }
  const pts = iconForeground(img, atom, x, y, w, h, scale);
  if (!pts) return pts;
  const sprite = isolatedSprites.has(atom);
  templates ??= buildTemplates();
  const shape = matchShape(pts, templates);
  if (shape.concept === 'close' && sprite && crossedStrokes(pts, scale))
    return { ...shape, crossedStrokes: true };
  if (sprite || w !== h || supportedShape(shape)) return shape;
  const ink = roundButtonInk(pts, w);
  if (!ink) return shape;
  // Circular controls can fit a wider lens with a shorter handle.
  roundTemplates ??= [...templates, render(['search', circle(4.25, 4.25, 4.25), [7.25, 7.25, 10, 10]], false)];
  const center = matchShape(ink, roundTemplates);
  // Only a lens is eligible for recovery. A plus or a chevron in a
  // circular button can also mean unsubscribe or collapse a panel.
  return center.concept === 'search' && supportedShape(center)
    ? { ...center, isolatedLens: true }
    : shape;
}

function matchShape(pts: number[], candidates: ReturnType<typeof buildTemplates>): IconShape {
  const f = feature(pts);
  let first = -1,
    second = -1,
    concept = '';
  // Combine variants of a concept before finding the runner-up.
  for (const { name, vector } of candidates) {
    let sim = 0;
    for (let i = 0; i < f.length; i++) sim += vector[i] * f[i];
    if (sim > first) {
      if (concept !== name) second = first;
      first = sim;
      concept = name;
    } else if (name !== concept && sim > second) second = sim;
  }
  return { concept, score: first, margin: first - second };
}
