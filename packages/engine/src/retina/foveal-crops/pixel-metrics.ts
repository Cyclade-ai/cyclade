import { paintedChevrons } from "../control-identity";
import type { AtomeVisuel, ChampPhysique } from "../physics-types";
import type { DecodedRgbImage } from "../crop-types";

export interface ScreenshotViewportTransform {
  vvOx: number;
  vvOy: number;
  vvW: number;
  vvH: number;
  sx: number;
  sy: number;
}

/**
 * Maps layout-viewport CSS coordinates into `Page.captureScreenshot` pixel space.
 * Chromium always captures the active `visualViewport` (`offsetLeft/Top`, `width/height`),
 * which equals `(0, 0, champ.vw, champ.vh)` on desktop and differs on mobile overflow/zoom.
 */
export function resolveScreenshotViewport(
  img: DecodedRgbImage,
  champ: ChampPhysique,
): ScreenshotViewportTransform {
  const vv = champ.visualViewport;
  const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  const vvW = Math.max(1, vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : champ.vw);
  const vvH = Math.max(1, vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : champ.vh);
  const rawSx = img.width / vvW;
  const rawSy = img.height / vvH;
  const isUniformScale = Math.abs(rawSx - rawSy) <= 0.06;
  const sx = isUniformScale ? rawSx : Math.max(1, Math.round(rawSx * 2) / 2);
  const sy = isUniformScale ? rawSy : sx;
  return { vvOx, vvOy, vvW, vvH, sx, sy };
}

// Compare each row to the two margins beside the sprite. A vertical
// gradient, a frame or a uniform fill alone cannot validate a button.
export function paintedControlIcon(
  img: DecodedRgbImage, atom: AtomeVisuel,
  glyph: readonly [number, number, number, number], sx: number, sy: number,
  sideMargin = 0,
  vvOx = 0,
  vvOy = 0,
): boolean {
  const [rawX, rawY, w, h] = atom.vpRect;
  const [rawGx, rawGy, gw, gh] = glyph;
  const x = rawX - vvOx;
  const y = rawY - vvOy;
  const gx = rawGx - vvOx;
  const gy = rawGy - vvOy;
  const left = Math.floor(((x + gx) / 2 - sideMargin) * sx);
  const right = Math.floor(((x + w + gx + gw) / 2 + sideMargin) * sx);
  const top = Math.floor(gy * sy), end = Math.ceil((gy + gh) * sy);
  if (!atom.inViewport || atom.occluded || atom.isClipped || y < 0 || (y + h) * sy > img.height ||
      left < 0 || right >= img.width || top < 0 || end > img.height ||
      right - left < 10 || right - left > 160 || end - top > 160) return false;
  const pixels = img.rgb;
  const start = Math.floor(gx * sx), stop = Math.ceil((gx + gw) * sx);
  if (start < left || stop > right) return false;
  const columns = atom.tag === 'BUTTON' && !sideMargin ? new Uint16Array(stop - start) : undefined;
  const sums = columns && new Uint16Array(columns.length);
  let count = 0, xmin = right, xmax = left, ymin = end, ymax = top;
  for (let py = top; py < end; py++) {
    const row = py * img.width;
    const a = 3 * (row + left), b = 3 * (row + right);
    if (Math.max(Math.abs(pixels[a] - pixels[b]), Math.abs(pixels[a+1] - pixels[b+1]),
        Math.abs(pixels[a+2] - pixels[b+2])) > 16) return false;
    for (let px = start; px < stop; px++) {
      const i = 3 * (row + px);
      if (Math.max(Math.abs(pixels[i] - pixels[a]), Math.abs(pixels[i+1] - pixels[a+1]),
          Math.abs(pixels[i+2] - pixels[a+2])) < 18) continue;
      count++;
      if (columns && sums) {
        columns[px - start]++;
        sums[px - start] += py - top;
      }
      xmin = Math.min(xmin, px); xmax = Math.max(xmax, px);
      ymin = Math.min(ymin, py); ymax = Math.max(ymax, py);
    }
  }
  if (count < 12 * sx * sy || xmax - xmin < 5 * sx || ymax - ymin < 5 * sy) return false;
  if (columns && sums) {
    // Both arms of a chevron must match a thin, symmetric V. A filled
    // triangle, horizontal rule or disconnected dots remain unnamed.
    const w = xmax - xmin + 1, h = ymax - ymin + 1;
    if (w >= 8 * sx && w >= h * 1.35 && w <= h * 2.45) {
      let up = true, down = true;
      for (let i = 0; i < w; i++) {
        const k = xmin - start + i;
        if (!columns[k] || columns[k] > Math.ceil(h * 0.4)) { up = down = false; break; }
        const y = sums[k] / columns[k] + top - ymin;
        const arm = Math.abs(2 * i / (w - 1) - 1) * (h - 1);
        const tolerance = Math.max(1.25, 0.2 * h);
        if (Math.abs(y - arm) > tolerance) up = false;
        if (Math.abs(h - 1 - y - arm) > tolerance) down = false;
      }
      if (up !== down) paintedChevrons.set(atom, up ? 'chevron-up' : 'chevron-down');
    }
  }
  return true;
}

function srgbChannelToLinear(c255: number): number {
  const s = Math.max(0, Math.min(255, c255)) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function wcagContrastRgb(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const l1 = 0.2126 * srgbChannelToLinear(r1) + 0.7152 * srgbChannelToLinear(g1) + 0.0722 * srgbChannelToLinear(b1);
  const l2 = 0.2126 * srgbChannelToLinear(r2) + 0.7152 * srgbChannelToLinear(g2) + 0.0722 * srgbChannelToLinear(b2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Verifies whether a text element's raw CSS foreground color (`fgRaw` at `effOpacity`)
 * can achieve legible perceptual contrast against the actual rendered pixel distribution
 * (10th / 50th / 90th luminance percentiles) inside its box.
 * Closes noisy `<canvas>` / checkerboard / gradient camouflage where background texture
 * supplies high-frequency 2D edges while the text itself is invisible to humans.
 */
export function foregroundContrastsRenderedPatch(
  rgb: Uint8Array,
  imgW: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  fgRaw: readonly [number, number, number, number],
  effOpacity: number,
): boolean {
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 6 || h < 4) return true;
  const stepX = Math.max(1, Math.floor(w / 12));
  const stepY = Math.max(1, Math.floor(h / 8));
  const samples: Array<[number, number, number, number]> = [];
  for (let y = y0; y < y1; y += stepY) {
    const rOff = y * imgW;
    for (let x = x0; x < x1; x += stepX) {
      const o = (rOff + x) * 3;
      const r = rgb[o], g = rgb[o + 1], b = rgb[o + 2];
      samples.push([0.2126 * r + 0.7152 * g + 0.0722 * b, r, g, b]);
    }
  }
  if (samples.length < 6) return true;
  samples.sort((a, b) => a[0] - b[0]);
  const reps = [
    samples[Math.floor(samples.length * 0.1)],
    samples[Math.floor(samples.length * 0.5)],
    samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.9))],
  ];
  const a = Math.max(0, Math.min(1, effOpacity * fgRaw[3]));
  for (const bg of reps) {
    const cr = fgRaw[0] * a + bg[1] * (1 - a);
    const cg = fgRaw[1] * a + bg[2] * (1 - a);
    const cb = fgRaw[2] * a + bg[3] * (1 - a);
    const contrast = wcagContrastRgb(cr, cg, cb, bg[1], bg[2], bg[3]);
    const delta = Math.hypot(cr - bg[1], cg - bg[2], cb - bg[3]) / 441.67295593;
    if (contrast >= 1.50 || delta >= 0.10) return true;
  }
  return false;
}

