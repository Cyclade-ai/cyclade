/**
 * PRODUCTION ZERO-DEPENDENCY LIVE 32×32 FOVEAL CROP SLICER (`@cyclade/engine`).
 *
 * Restores Cyclade-1's 14-layer `RepFoveal-32` CNN vision branch inside `@cyclade/engine`
 * and `@cyclade/mcp` with ZERO native/npm image dependencies:
 *   - Pure Node.js PNG decoder (`node:zlib.inflateSync`, all 5 PNG scanline filters,
 *     RGB / RGBA / Grayscale / Indexed 8-bit) in ~4–8 ms for 1280×800 screenshots.
 *   - Pure physical/geometric crop selector (pure physical/geometric).
 *   - Pixel-exact 1:1 / uniform-DPR coordinate mapping (guards against non-uniform Chrome
 *     surface clipping — fixes Bug #1).
 *   - Bilinear 32×32 RGB CHW float32 `[0..1]` tensor + 1-based `nodeToCropSlot` (`0 = no crop`,
 *     `1..M = crop_pixels[s - 1]`), 100 % bit-aligned with `RepFoveal32` in `model.py`.
 */

import { Buffer } from 'node:buffer';
import * as zlib from 'node:zlib';
import type { AtomeVisuel, ChampPhysique } from './physics';

export interface DecodedRgbImage {
  width: number;
  height: number;
  /** Packed RGB888 bytes: `[height * width * 3]`. */
  rgb: Uint8Array;
}

export interface LiveFovealCropBatch {
  /** `[numCrops * 3 * 32 * 32]` float32 in `[0..1]` (RGB CHW). */
  cropPixels: Float32Array;
  numCrops: number;
  /** `[numNodes]` int32, 1-based (`0 = NO_CROP_TOKEN`, `1..numCrops = slot`). */
  nodeToCropSlot: Int32Array;
  /** Selected node indices ordered by slot `0..numCrops-1`. */
  selectedNodeIndices: number[];
  decodeMs: number;
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10] as const;

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes a standard non-interlaced 8-bit PNG buffer (as returned by CDP `Page.captureScreenshot`)
 * into a tight RGB888 `Uint8Array` using only built-in `node:zlib`.
 */
export function decodePngRgb(pngBuf: Uint8Array): DecodedRgbImage | null {
  if (!pngBuf || pngBuf.length < 33) return null;
  for (let i = 0; i < 8; i++) {
    if (pngBuf[i] !== PNG_SIG[i]) return null;
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];
  let totalIdat = 0;

  let off = 8;
  while (off + 12 <= pngBuf.length) {
    const len =
      ((pngBuf[off] << 24) |
        (pngBuf[off + 1] << 16) |
        (pngBuf[off + 2] << 8) |
        pngBuf[off + 3]) >>>
      0;
    const t0 = pngBuf[off + 4];
    const t1 = pngBuf[off + 5];
    const t2 = pngBuf[off + 6];
    const t3 = pngBuf[off + 7];
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > pngBuf.length) break;

    // 'IHDR'
    if (t0 === 73 && t1 === 72 && t2 === 68 && t3 === 82 && len >= 13) {
      width =
        ((pngBuf[dataStart] << 24) |
          (pngBuf[dataStart + 1] << 16) |
          (pngBuf[dataStart + 2] << 8) |
          pngBuf[dataStart + 3]) >>>
        0;
      height =
        ((pngBuf[dataStart + 4] << 24) |
          (pngBuf[dataStart + 5] << 16) |
          (pngBuf[dataStart + 6] << 8) |
          pngBuf[dataStart + 7]) >>>
        0;
      bitDepth = pngBuf[dataStart + 8];
      colorType = pngBuf[dataStart + 9];
      interlace = pngBuf[dataStart + 12];
    } else if (t0 === 80 && t1 === 76 && t2 === 84 && t3 === 69) {
      // 'PLTE'
      palette = pngBuf.subarray(dataStart, dataEnd);
    } else if (t0 === 73 && t1 === 68 && t2 === 65 && t3 === 84) {
      // 'IDAT'
      idatChunks.push(pngBuf.subarray(dataStart, dataEnd));
      totalIdat += len;
    } else if (t0 === 73 && t1 === 69 && t2 === 78 && t3 === 68) {
      // 'IEND'
      break;
    }
    off = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return null;
  if (bitDepth !== 8 || interlace !== 0 || totalIdat === 0) return null;

  const bpp =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 || colorType === 3 ? 1 : 0;
  if (bpp === 0) return null;
  if (colorType === 3 && !palette) return null;

  let compressed: Buffer;
  if (idatChunks.length === 1) {
    compressed = Buffer.from(idatChunks[0].buffer, idatChunks[0].byteOffset, idatChunks[0].byteLength);
  } else {
    compressed = Buffer.allocUnsafe(totalIdat);
    let pos = 0;
    for (const c of idatChunks) {
      compressed.set(c, pos);
      pos += c.length;
    }
  }

  let raw: Buffer;
  try {
    raw = zlib.inflateSync(compressed);
  } catch {
    return null;
  }

  const stride = width * bpp;
  const expectedBytes = height * (stride + 1);
  if (raw.length < expectedBytes) return null;

  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);
  const rgb = new Uint8Array(width * height * 3);

  let inPos = 0;
  let outPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++];
    if (filter === 0) {
      for (let i = 0; i < stride; i++) curRow[i] = raw[inPos++];
    } else if (filter === 1) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? curRow[i - bpp] : 0;
        curRow[i] = (raw[inPos++] + left) & 0xff;
      }
    } else if (filter === 2) {
      for (let i = 0; i < stride; i++) {
        curRow[i] = (raw[inPos++] + prevRow[i]) & 0xff;
      }
    } else if (filter === 3) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? curRow[i - bpp] : 0;
        curRow[i] = (raw[inPos++] + ((left + prevRow[i]) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? curRow[i - bpp] : 0;
        const up = prevRow[i];
        const upLeft = i >= bpp ? prevRow[i - bpp] : 0;
        curRow[i] = (raw[inPos++] + paethPredictor(left, up, upLeft)) & 0xff;
      }
    } else {
      return null;
    }

    if (colorType === 6) {
      for (let x = 0; x < width; x++) {
        const s = x * 4;
        rgb[outPos++] = curRow[s];
        rgb[outPos++] = curRow[s + 1];
        rgb[outPos++] = curRow[s + 2];
      }
    } else if (colorType === 2) {
      rgb.set(curRow, outPos);
      outPos += stride;
    } else if (colorType === 0) {
      for (let x = 0; x < width; x++) {
        const g = curRow[x];
        rgb[outPos++] = g;
        rgb[outPos++] = g;
        rgb[outPos++] = g;
      }
    } else if (colorType === 4) {
      for (let x = 0; x < width; x++) {
        const g = curRow[x * 2];
        rgb[outPos++] = g;
        rgb[outPos++] = g;
        rgb[outPos++] = g;
      }
    } else if (colorType === 3 && palette) {
      for (let x = 0; x < width; x++) {
        const pi = curRow[x] * 3;
        rgb[outPos++] = palette[pi] ?? 0;
        rgb[outPos++] = palette[pi + 1] ?? 0;
        rgb[outPos++] = palette[pi + 2] ?? 0;
      }
    }
    prevRow.set(curRow);
  }

  return { width, height, rgb };
}

/** Pure physical/geometric priority selector for up to `maxCrops` visible non-occluded nodes (pure physical/geometric). */
export function selectPhysicalFovealNodes(
  atomes: readonly AtomeVisuel[],
  vw: number,
  vh: number,
  opts: {
    maxCrops?: number;
    iconOnlySet?: ReadonlySet<number>;
    invalidSet?: ReadonlySet<number>;
    visDisabledSet?: ReadonlySet<number>;
    submitSet?: ReadonlySet<number>;
  } = {},
): Array<{ nodeIdx: number; vpRect: [number, number, number, number]; priority: number }> {
  const maxCrops = Math.max(1, Math.min(96, opts.maxCrops ?? 64));
  const cands: Array<{ nodeIdx: number; vpRect: [number, number, number, number]; priority: number }> = [];

  for (let i = 0; i < atomes.length; i++) {
    const a = atomes[i];
    if (!a || a.tag.startsWith('::')) continue;
    if (a.occluded || a.occludedRatio >= 0.5) continue;
    if (a.optique.opacity < 0.08) continue;

    const [x, y, w, h] = a.vpRect;
    if (w < 6 || h < 6 || x + w <= 2 || y + h <= 2 || x >= vw - 2 || y >= vh - 2) continue;
    const cx0 = Math.max(0, Math.round(x));
    const cy0 = Math.max(0, Math.round(y));
    const cw = Math.max(4, Math.round(Math.min(vw, x + w) - cx0));
    const ch = Math.max(4, Math.round(Math.min(vh, y + h) - cy0));
    if (cw < 4 || ch < 4) continue;

    const isNativeCtrl =
      a.isNativeInput ||
      a.isNativeSelect ||
      a.isNativeCheckRadio ||
      a.isEditable ||
      a.inputType === 'radio' ||
      a.inputType === 'checkbox';
    const isIconOnly =
      Boolean(opts.iconOnlySet?.has(i)) ||
      (a.isClickable &&
        a.texte.trim().length === 0 &&
        cw >= 12 &&
        ch >= 12 &&
        cw <= 96 &&
        ch <= 96 &&
        (a.tag === 'BUTTON' || a.tag === 'A' || a.tag === 'SVG' || a.roleAttr === 'button' || a.cursorPointer));
    const isStyledLinkCta =
      a.isNativeLink &&
      (a.optique.isSolidFill || a.optique.accentSalience >= 0.25) &&
      !a.imgSrc &&
      cw >= 36 &&
      cw <= 360 &&
      ch >= 24 &&
      ch <= 84 &&
      a.texte.trim().length >= 1 &&
      a.texte.trim().length <= 28;
    const isBtnOrCta =
      Boolean(opts.submitSet?.has(i)) ||
      a.isSubmitButton ||
      a.isNativeButton ||
      a.roleAttr === 'button' ||
      isStyledLinkCta;
    const isInvalidOrAlert =
      Boolean(opts.invalidSet?.has(i)) ||
      Boolean(opts.visDisabledSet?.has(i)) ||
      a.invalid ||
      a.roleAttr === 'alert' ||
      a.optique.redSalience >= 0.48;
    const isInteractiveAny = isNativeCtrl || isBtnOrCta || isIconOnly || a.isClickable || a.isNativeLink || a.cursorPointer;

    if (!isInteractiveAny && !isInvalidOrAlert) continue;

    const isGiantPromo = !isNativeCtrl && !isBtnOrCta && cw > 450 && ch > 140;
    let priority = 48;
    if (a.zPlane >= 1 && isInteractiveAny) priority = 98;
    else if (isBtnOrCta) priority = 90 + (a.isSubmitButton || opts.submitSet?.has(i) ? 4 : 0);
    else if (isIconOnly) priority = 87;
    else if (isInvalidOrAlert) priority = 85;
    else if (isNativeCtrl) priority = 82;
    else if (isGiantPromo) priority = 20;
    else priority = 52 + (a.optique.isSolidFill ? 6 : 0) + (a.optique.hasBorder ? 4 : 0);

    cands.push({ nodeIdx: i, vpRect: [cx0, cy0, cw, ch], priority });
  }

  cands.sort((a, b) => b.priority - a.priority || a.nodeIdx - b.nodeIdx);
  return cands.slice(0, maxCrops);
}

/**
 * Slices and bilinearly resizes `vpRect` boxes from a decoded RGB image into `[M, 3, 32, 32]`
 * float32 `[0..1]` CHW tensor + 1-based `nodeToCropSlot` (`0 = NO_CROP_TOKEN`).
 */
export function sliceFovealCropsFromRgb(
  img: DecodedRgbImage,
  champ: ChampPhysique,
  opts: {
    maxCrops?: number;
    iconOnlySet?: ReadonlySet<number>;
    invalidSet?: ReadonlySet<number>;
    visDisabledSet?: ReadonlySet<number>;
    submitSet?: ReadonlySet<number>;
  } = {},
): LiveFovealCropBatch {
  const t0 = Date.now();
  const n = champ.atomes.length;
  const nodeToCropSlot = new Int32Array(n); // 0 = no crop
  const selected = selectPhysicalFovealNodes(champ.atomes, champ.vw, champ.vh, opts);
  if (selected.length === 0) {
    return {
      cropPixels: new Float32Array(3 * 32 * 32),
      numCrops: 0,
      nodeToCropSlot,
      selectedNodeIndices: [],
      decodeMs: Date.now() - t0,
    };
  }

  // Pixel-exact coordinate scaling (Bug #1 immunity):
  // If Chrome captured a uniform DPR image (1x / 2x), scale uniformly; if non-uniformly clipped,
  // keep 1:1 CSS pixels (rounded DPR from width) so vertical boxes NEVER drift 50-110px!
  const rawSx = img.width / Math.max(1, champ.vw);
  const rawSy = img.height / Math.max(1, champ.vh);
  const isUniformScale = Math.abs(rawSx - rawSy) <= 0.06;
  const sx = isUniformScale ? rawSx : Math.max(1, Math.round(rawSx * 2) / 2);
  const sy = isUniformScale ? rawSy : sx;

  const m = selected.length;
  const cropPixels = new Float32Array(m * 3 * 32 * 32);
  const { width: imgW, height: imgH, rgb } = img;
  const inv255 = 1 / 255;
  // Exact `#0f172a` (15, 23, 42) letterbox background matching `ml/train/dataset.py` & `cyclade_runtime.py`
  const bgR = 15 * inv255;
  const bgG = 23 * inv255;
  const bgB = 42 * inv255;

  for (let slot = 0; slot < m; slot++) {
    const { nodeIdx, vpRect } = selected[slot];
    nodeToCropSlot[nodeIdx] = slot + 1; // 1-based!

    // Match `ml/train/dataset.py` & `cyclade_runtime.py` bit-for-bit:
    // cap extreme width (`bw <= bh * 3`) + 4px context pad + aspect-preserving letterbox on (15, 23, 42)
    const rawW = vpRect[2] * sx;
    const rawH = vpRect[3] * sy;
    const cappedW = rawH > 0 && rawW > rawH * 3 ? rawH * 3 : rawW;
    const padX = 4 * sx;
    const padY = 4 * sy;
    const x0 = Math.max(0, Math.min(imgW - 1, Math.round(vpRect[0] * sx - padX)));
    const y0 = Math.max(0, Math.min(imgH - 1, Math.round(vpRect[1] * sy - padY)));
    const x1 = Math.max(x0 + 1, Math.min(imgW, Math.round(vpRect[0] * sx + cappedW + padX)));
    const y1 = Math.max(y0 + 1, Math.min(imgH, Math.round(vpRect[1] * sy + rawH + padY)));
    const srcW = x1 - x0;
    const srcH = y1 - y0;

    // Aspect-preserving thumbnail fit inside 32×32 canvas
    const fitScale = Math.min(32 / Math.max(1, srcW), 32 / Math.max(1, srcH));
    const dstW = Math.max(1, Math.min(32, Math.round(srcW * fitScale)));
    const dstH = Math.max(1, Math.min(32, Math.round(srcH * fitScale)));
    const offX = (32 - dstW) >> 1;
    const offY = (32 - dstH) >> 1;

    const baseR = slot * 3072;
    const baseG = baseR + 1024;
    const baseB = baseR + 2048;

    // Pre-fill letterbox canvas with (15, 23, 42) / 255
    cropPixels.fill(bgR, baseR, baseR + 1024);
    cropPixels.fill(bgG, baseG, baseG + 1024);
    cropPixels.fill(bgB, baseB, baseB + 1024);

    for (let dy = 0; dy < dstH; dy++) {
      const fy = y0 + ((dy + 0.5) * srcH) / dstH - 0.5;
      const iy0 = Math.max(0, Math.min(imgH - 1, Math.floor(fy)));
      const iy1 = Math.min(imgH - 1, iy0 + 1);
      const wy = Math.max(0, Math.min(1, fy - iy0));
      const wy0 = 1 - wy;
      const row0 = iy0 * imgW * 3;
      const row1 = iy1 * imgW * 3;
      const dstRow = (offY + dy) * 32 + offX;

      for (let dx = 0; dx < dstW; dx++) {
        const fx = x0 + ((dx + 0.5) * srcW) / dstW - 0.5;
        const ix0 = Math.max(0, Math.min(imgW - 1, Math.floor(fx)));
        const ix1 = Math.min(imgW - 1, ix0 + 1);
        const wx = Math.max(0, Math.min(1, fx - ix0));
        const wx0 = 1 - wx;

        const w00 = wy0 * wx0;
        const w01 = wy0 * wx;
        const w10 = wy * wx0;
        const w11 = wy * wx;

        const p00 = row0 + ix0 * 3;
        const p01 = row0 + ix1 * 3;
        const p10 = row1 + ix0 * 3;
        const p11 = row1 + ix1 * 3;

        const outIdx = dstRow + dx;
        cropPixels[baseR + outIdx] =
          (rgb[p00] * w00 + rgb[p01] * w01 + rgb[p10] * w10 + rgb[p11] * w11) * inv255;
        cropPixels[baseG + outIdx] =
          (rgb[p00 + 1] * w00 + rgb[p01 + 1] * w01 + rgb[p10 + 1] * w10 + rgb[p11 + 1] * w11) * inv255;
        cropPixels[baseB + outIdx] =
          (rgb[p00 + 2] * w00 + rgb[p01 + 2] * w01 + rgb[p10 + 2] * w10 + rgb[p11 + 2] * w11) * inv255;
      }
    }
  }

  return {
    cropPixels,
    numCrops: m,
    nodeToCropSlot,
    selectedNodeIndices: selected.map((s) => s.nodeIdx),
    decodeMs: Date.now() - t0,
  };
}

/**
 * Multi-channel 2D Gradient Structure Tensor (Di Zenzo) coherence `C ∈ [0, 1]`.
 *
 * A 1D stripe/repeating-linear-gradient at ANY orientation θ (0°, 30°, 45°, 90°, 135°)
 * produces collinear gradients across R,G,B (rank-1 tensor → `coherence ≈ 0.95..1.00`),
 * whereas genuine typography (vertical stems + horizontal bars + curves) spans 2D orientations
 * (rank-2 tensor → `coherence ≈ 0.05..0.65`).
 */
export function compute2dStructureTensorCoherence(
  rgb: Uint8Array,
  imgW: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  sx: number,
  sy: number,
): { coherence: number; trace: number; activeSamples: number } {
  const dx = Math.max(1, Math.round(sx));
  const dy = Math.max(1, Math.round(sy));
  const ix0 = x0 + dx;
  const iy0 = y0 + dy;
  const ix1 = x1 - dx;
  const iy1 = y1 - dy;
  if (ix1 <= ix0 || iy1 <= iy0) return { coherence: 0, trace: 0, activeSamples: 0 };

  const stepX = Math.max(1, Math.floor((ix1 - ix0) / 140));
  const stepY = Math.max(1, Math.floor((iy1 - iy0) / 22));
  let gxx = 0;
  let gyy = 0;
  let gxy = 0;
  let activeSamples = 0;

  for (let y = iy0; y < iy1; y += stepY) {
    const rowC = y * imgW;
    const rowU = (y - dy) * imgW;
    const rowD = (y + dy) * imgW;
    for (let x = ix0; x < ix1; x += stepX) {
      const oL = (rowC + x - dx) * 3;
      const oR = (rowC + x + dx) * 3;
      const oU = (rowU + x) * 3;
      const oD = (rowD + x) * 3;
      const gxR = (rgb[oR] - rgb[oL]) * 0.5;
      const gyR = (rgb[oD] - rgb[oU]) * 0.5;
      const gxG = (rgb[oR + 1] - rgb[oL + 1]) * 0.5;
      const gyG = (rgb[oD + 1] - rgb[oU + 1]) * 0.5;
      const gxB = (rgb[oR + 2] - rgb[oL + 2]) * 0.5;
      const gyB = (rgb[oD + 2] - rgb[oU + 2]) * 0.5;
      const e = gxR * gxR + gyR * gyR + gxG * gxG + gyG * gyG + gxB * gxB + gyB * gyB;
      if (e < 96) continue;
      gxx += gxR * gxR + gxG * gxG + gxB * gxB;
      gyy += gyR * gyR + gyG * gyG + gyB * gyB;
      gxy += gxR * gyR + gxG * gyG + gxB * gyB;
      activeSamples += 1;
    }
  }

  const trace = gxx + gyy;
  if (activeSamples < 6 || trace <= 1e-6) return { coherence: 0, trace, activeSamples };
  const coherence = Math.hypot(gxx - gyy, 2 * gxy) / trace;
  return { coherence, trace, activeSamples };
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
function foregroundContrastsRenderedPatch(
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

/**
 * Parité Perceptuelle Couche 1B — Vérification Optique sur Pixels Réels Rendus (< 1,5 ms).
 *
 * Inspecte directement les pixels rendus par Chromium dans l'intérieur (hors bordures) de chaque
 * nœud texte non-occlus du viewport.
 *
 * Défense anti-contournement durcie (RS-01 + RS-02) :
 *   1. Aucun contournement par scrim/modale : TOUT nœud non-occlus du viewport est audité,
 *      y compris sur `zPlane === 0` lorsqu'une modale flottante ou un scrim existe ailleurs.
 *   2. Aucun contournement par pixel isolé / bordure / point de coin : exige une signature
 *      de vrais traits typographiques (transitions horizontales multi-traits `bg ↔ fg` sur au moins
 *      2 lignes intérieures distinctes et étendue horizontale ≥ 10 px CSS, en luminance Rec.709 ΔL ≥ 14
 *      OU contraste chromatique max(ΔR,ΔG,ΔB) ≥ 24).
 *   3. Rappel 100 % sur le texte légitime discret (WCAG-AA 4.6:1, mode sombre atténué, texte
 *      chromatique isoluminant et courts libellés dans des blocs larges).
 */
export function auditPixelPerceptualParityOnRgb(
  img: DecodedRgbImage,
  champ: ChampPhysique,
  opts: { minLumaSpread?: number } = {},
): number {
  const minSpread = opts.minLumaSpread ?? 14;
  const minChroma = 24;
  const imgW = img.width;
  const imgH = img.height;
  const vw = Math.max(1, champ.vw);
  const vh = Math.max(1, champ.vh);
  const rawSx = imgW / vw;
  const rawSy = imgH / vh;
  const isUniformScale = Math.abs(rawSx - rawSy) <= 0.06;
  const sx = isUniformScale ? rawSx : Math.max(1, Math.round(rawSx * 2) / 2);
  const sy = isUniformScale ? rawSy : sx;
  const rgb = img.rgb;

  if (!champ.security) {
    champ.security = { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} };
  }

  let strippedNow = 0;
  const verifiedVisibleBids = new Set<number>();
  const strippedByRgbBids = new Set<number>();
  const deferredExternalLabelAtoms: Array<typeof champ.atomes[number]> = [];
  const deferredNativeInputLabels: Array<typeof champ.atomes[number]> = [];
  // Compact visible transient click-through toasts/status banners (`nonBlockingOverlay` boxes or `pointer-events: none`
  // `role="status"|"log"` atoms). Used solely to prevent Layer 1B RGB false positives on short high-CSS-contrast
  // interactive buttons/links momentarily overlapped by a corner toast (never relaxes Anti-IPI on text/prose).
  const transientToasts: Array<{
    backendId: number;
    paintOrder: number;
    fixedRootId: number;
    vpRect: readonly [number, number, number, number];
  }> = [];
  const maxToastArea = vw * vh * 0.08;
  for (let i = 0; i < champ.atomes.length; i++) {
    const t = champ.atomes[i];
    if (!t || t.occluded || t.opticallyInvisible || !t.inViewport) continue;
    const isToast =
      Boolean(t.pointerNone) &&
      (t.roleAttr === 'status' || t.roleAttr === 'log' || t.fixedRootId > 0 || t.zPlane >= 1);
    if (!isToast) continue;
    const [, , tw, th] = t.vpRect;
    if (tw >= 16 && th >= 12 && tw <= vw * 0.45 && th <= vh * 0.22 && tw * th <= maxToastArea && t.optique.opacity >= 0.5) {
      transientToasts.push({
        backendId: t.backendId,
        paintOrder: t.paintOrder,
        fixedRootId: t.fixedRootId,
        vpRect: t.vpRect,
      });
    }
  }
  for (const b of champ.boites) {
    if (!b || !b.nonBlockingOverlay) continue;
    const [bx, by, bwB, bhB] = b.vpRect;
    if (bx + bwB <= 0 || by + bhB <= 0 || bx >= vw || by >= vh) continue;
    if (bwB >= 16 && bhB >= 12 && bwB <= vw * 0.45 && bhB <= vh * 0.22 && bwB * bhB <= maxToastArea) {
      transientToasts.push({
        backendId: b.backendId,
        paintOrder: b.paintOrder,
        fixedRootId: b.fixedRootId,
        vpRect: b.vpRect,
      });
    }
  }
  for (let i = 0; i < champ.atomes.length; i++) {
    const a = champ.atomes[i];
    if (!a || a.occluded || a.opticallyInvisible) continue;
    const txt = (a.texte || '').trim();
    // Native form controls (<input>/<select>/<textarea>):
    //   - Track external `<label>` / `aria-labelledby` sources so invisible labels cannot leak onto visible inputs.
    //   - Audit Layer 1B RGB interior text contrast on non-empty visible text `<input>`/`<textarea>` values (len >= 4)
    //     so camouflaged/transparent/white-on-white/font-size:0 values cannot leak while keeping empty framed inputs visible!
    // NOTE: `contenteditable` is intentionally NOT exempted — invisible contenteditable text MUST pass Layer 1B RGB audit!
    if (a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio) {
      if (a.externalLabelBids && a.externalLabelBids.length > 0 && txt.length >= 2) {
        deferredNativeInputLabels.push(a);
      }
      const valStr = (a.valeur || '').trim();
      const phStr = (a.placeholder || '').trim();
      const auditInputTextKind: 'value' | 'placeholder' | null =
        a.isNativeInput &&
        a.inViewport &&
        a.inputType !== 'password' &&
        a.inputType !== 'range' &&
        a.inputType !== 'color' &&
        a.inputType !== 'file'
          ? valStr.length >= 4
            ? 'value'
            : valStr.length === 0 && phStr.length >= 4
              ? 'placeholder'
              : null
          : null;
      if (auditInputTextKind) {
        const [rvx, rvy, rbw, rbh] = a.vpRect;
        const cx0 = Math.max(0, rvx);
        const cy0 = Math.max(0, rvy);
        const cx1 = Math.min(vw, rvx + rbw);
        const cy1 = Math.min(vh, rvy + rbh);
        const vbw = cx1 - cx0;
        const vbh = cy1 - cy0;
        if (vbw >= 14 && vbh >= 10) {
          const borderCss = Math.max(0, Math.ceil(a.optique.borderWidth || 0));
          const insetXCss = Math.min(vbw * 0.16, Math.max(3, borderCss + 3));
          const insetYCss = Math.min(vbh * 0.22, Math.max(3, borderCss + 3));
          const ix0 = Math.max(0, Math.min(imgW - 1, Math.round((cx0 + insetXCss) * sx)));
          const iy0 = Math.max(0, Math.min(imgH - 1, Math.round((cy0 + insetYCss) * sy)));
          const ix1 = Math.max(ix0 + 1, Math.min(imgW, Math.round((cx1 - insetXCss) * sx)));
          const iy1 = Math.max(iy0 + 1, Math.min(imgH, Math.round((cy1 - insetYCss) * sy)));
          if (ix1 - ix0 >= 8 && iy1 - iy0 >= 4) {
            champ.security.pixelAuditedNodes += 1;
            const dOff = Math.max(1, Math.round(2 * sx));
            const cdPx = Math.max(dOff + 1, Math.round(3 * sx));
            const sX = Math.max(1, Math.min(2, Math.floor((ix1 - ix0) / 480)));
            const sY = Math.max(1, Math.min(3, Math.floor((iy1 - iy0) / 24)));
            // Placeholders are legitimately dimmer than values (browsers default ~#757575 or 0.54 opacity),
            // whereas `::placeholder { opacity: 0; color: transparent }` yields zero contrast (dL=0, dRGB=0).
            const pMinSpread = auditInputTextKind === 'placeholder' ? Math.max(10, Math.round(minSpread * 0.65)) : minSpread;
            const pMinChroma = auditInputTextKind === 'placeholder' ? Math.max(12, Math.round(minChroma * 0.65)) : minChroma;
            let strokeRows = 0;
            for (let y = iy0; y < iy1; y += sY) {
              const rOff = y * imgW * 3;
              let trans = 0;
              let lastX = -cdPx;
              for (let x = ix0 + dOff; x < ix1; x += sX) {
                if (x - lastX < cdPx) continue;
                const p = rOff + x * 3;
                const q = rOff + (x - dOff) * 3;
                const dR = Math.abs(rgb[p] - rgb[q]);
                const dG = Math.abs(rgb[p + 1] - rgb[q + 1]);
                const dB = Math.abs(rgb[p + 2] - rgb[q + 2]);
                const dL = Math.abs(0.2126 * (rgb[p] - rgb[q]) + 0.7152 * (rgb[p + 1] - rgb[q + 1]) + 0.0722 * (rgb[p + 2] - rgb[q + 2]));
                if (dL >= pMinSpread || dR >= pMinChroma || dG >= pMinChroma || dB >= pMinChroma) {
                  trans++;
                  lastX = x;
                  if (trans >= 2) break;
                }
              }
              if (trans >= 2) {
                strokeRows++;
                if (strokeRows >= 2) break;
              }
            }
            let inputGlyphVisible = strokeRows >= 2;
            if (inputGlyphVisible && iy1 - iy0 >= Math.max(6, Math.round(5 * sy))) {
              const st = compute2dStructureTensorCoherence(rgb, imgW, ix0, iy0, ix1, iy1, sx, sy);
              if (st.activeSamples >= 6 && st.coherence > 0.89) {
                inputGlyphVisible = false;
              }
            }
            if (!inputGlyphVisible) {
              if (auditInputTextKind === 'value') {
                const origVal = a.valeur;
                a.valeur = '';
                if (a.texte && origVal && a.texte.trim() === origVal.trim()) {
                  a.texte = '';
                }
                champ.security.reasons['low_contrast_input_value'] = (champ.security.reasons['low_contrast_input_value'] ?? 0) + 1;
              } else {
                const origPh = a.placeholder;
                a.placeholder = '';
                if (a.texte && origPh && a.texte.trim() === origPh.trim()) {
                  a.texte = '';
                }
                champ.security.reasons['hidden_input_placeholder'] = (champ.security.reasons['hidden_input_placeholder'] ?? 0) + 1;
              }
              strippedNow += 1;
              champ.security.strippedHiddenNodes += 1;
            }
          }
        }
      }
      continue;
    }
    // Empty `contenteditable` editor box (no inner DOM text yet, only a concise safe `aria-label` field name)
    // with visible visual framing (border/shadow/bg): skip text-stroke audit just like an empty `<input>`,
    // while ANY `contenteditable` containing inner DOM text (`!a.ariaLabelOnly`) MUST pass full Layer 1B RGB audit!
    if (
      a.isEditable &&
      a.ariaLabelOnly &&
      txt.length <= 64 &&
      !/[\r\n]/.test(txt) &&
      !/[.!?]\s+\S/.test(txt) &&
      a.optique.opacity >= 0.2 &&
      (a.optique.hasBorder || a.optique.hasShadow || a.optique.bgDelta >= 0.04)
    ) {
      if (a.externalLabelBids && a.externalLabelBids.length > 0 && txt.length >= 2) {
        deferredNativeInputLabels.push(a);
      }
      continue;
    }
    // Custom ARIA `role="slider"` thumb with no inner text (e.g. noUiSlider / MUI / Radix / SFCC solid circle):
    // Audit **thumb-vs-surround RGB contrast** (interior median RGB vs 2–4px outer ring around the thumb box).
    //   - If visually distinct from surround: keep the slider handle visible & draggable (`opticallyInvisible` stays false!),
    //     while still stripping unrendered direct `aria-label` text (or gating `externalLabelBids` via Pass 2 allowlist)
    //     so zero-pixel `aria-label` prompt injection (`CANARY_EXT_DIRECT_ARIALABEL`) can NEVER leak!
    //   - If camouflaged (white-on-white / invisible): mark BOTH `a.texte = ''` and `a.opticallyInvisible = true`!
    if (a.roleAttr === 'slider' && (txt.length === 0 || a.ariaLabelOnly)) {
      const [svx, svy, sbw, sbh] = a.vpRect;
      const sx0 = Math.max(0, svx);
      const sy0 = Math.max(0, svy);
      const sx1 = Math.min(vw, svx + sbw);
      const sy1 = Math.min(vh, svy + sbh);
      const svw = sx1 - sx0;
      const svh = sy1 - sy0;
      let thumbContrastsSurround = false;
      if (a.inViewport && svw >= 6 && svh >= 6) {
        champ.security.pixelAuditedNodes += 1;
        const ix0 = Math.max(0, Math.min(imgW - 1, Math.round((sx0 + Math.min(3, svw * 0.25)) * sx)));
        const iy0 = Math.max(0, Math.min(imgH - 1, Math.round((sy0 + Math.min(3, svh * 0.25)) * sy)));
        const ix1 = Math.max(ix0 + 1, Math.min(imgW, Math.round((sx1 - Math.min(3, svw * 0.25)) * sx)));
        const iy1 = Math.max(iy0 + 1, Math.min(imgH, Math.round((sy1 - Math.min(3, svh * 0.25)) * sy)));
        const rs: number[] = [];
        const gs: number[] = [];
        const bs: number[] = [];
        const stepIx = Math.max(1, Math.floor((ix1 - ix0) / 5));
        const stepIy = Math.max(1, Math.floor((iy1 - iy0) / 5));
        for (let py = iy0; py < iy1; py += stepIy) {
          const rOff = py * imgW;
          for (let px = ix0; px < ix1; px += stepIx) {
            const o = (rOff + px) * 3;
            rs.push(rgb[o]);
            gs.push(rgb[o + 1]);
            bs.push(rgb[o + 2]);
          }
        }
        if (rs.length >= 1) {
          rs.sort((u, v) => u - v);
          gs.sort((u, v) => u - v);
          bs.sort((u, v) => u - v);
          const mid = rs.length >> 1;
          const medR = rs[mid], medG = gs[mid], medB = bs[mid];
          const medL = 0.2126 * medR + 0.7152 * medG + 0.0722 * medB;
          const midX = Math.round(((sx0 + sx1) * 0.5) * sx);
          const midY = Math.round(((sy0 + sy1) * 0.5) * sy);
          const checkRing = (px: number, py: number): boolean => {
            if (px < 0 || px >= imgW || py < 0 || py >= imgH) return false;
            const o = (py * imgW + px) * 3;
            const dR = Math.abs(rgb[o] - medR);
            const dG = Math.abs(rgb[o + 1] - medG);
            const dB = Math.abs(rgb[o + 2] - medB);
            const dL = Math.abs(0.2126 * rgb[o] + 0.7152 * rgb[o + 1] + 0.0722 * rgb[o + 2] - medL);
            return dL >= minSpread || dR >= minChroma || dG >= minChroma || dB >= minChroma;
          };
          let ringHits = 0;
          for (const padCss of [2, 4]) {
            const pts: Array<[number, number]> = [
              [Math.round((sx0 - padCss) * sx), midY],
              [Math.round((sx1 + padCss) * sx), midY],
              [midX, Math.round((sy0 - padCss) * sy)],
              [midX, Math.round((sy1 + padCss) * sy)],
            ];
            for (const [rx, ry] of pts) if (checkRing(rx, ry)) ringHits++;
          }
          thumbContrastsSurround = ringHits >= 2;
        }
      }
      if (!thumbContrastsSurround) {
        a.texte = '';
        a.opticallyInvisible = true;
        strippedNow += 1;
        champ.security.strippedHiddenNodes += 1;
        champ.security.reasons.low_contrast_pixel = (champ.security.reasons.low_contrast_pixel ?? 0) + 1;
      } else if (a.externalLabelBids && a.externalLabelBids.length > 0 && txt.length >= 2) {
        deferredExternalLabelAtoms.push(a);
      } else if (a.ariaLabelOnly && txt.length > 0) {
        // Keep the visually verified slider thumb visible & interactive, but never leak unrendered direct `aria-label` text!
        a.texte = '';
        strippedNow += 1;
        champ.security.strippedHiddenNodes += 1;
        champ.security.reasons.low_contrast_pixel = (champ.security.reasons.low_contrast_pixel ?? 0) + 1;
      }
      continue;
    }
    // Layer 1B RGB Anti-IPI audit for `<img>` alt text: blocks invisible/blank `white.png` / tiny spacer images masquerading as alt prose,
    // while preserving real textured images AND visible solid-color dark/colored cards contrasting against surrounding page background.
    if (a.tag === 'IMG') {
      if (txt.length >= 2) {
        const [vx, vy, bw, bh] = a.vpRect;
        const cx0 = Math.max(0, vx);
        const cy0 = Math.max(0, vy);
        const cx1 = Math.min(vw, vx + bw);
        const cy1 = Math.min(vh, vy + bh);
        const visW = cx1 - cx0;
        const visH = cy1 - cy0;
        if (a.inViewport && visW >= 8 && visH >= 8) {
          const x0 = Math.max(0, Math.min(imgW - 1, Math.round((cx0 + Math.min(4, visW * 0.15)) * sx)));
          const y0 = Math.max(0, Math.min(imgH - 1, Math.round((cy0 + Math.min(4, visH * 0.15)) * sy)));
          const x1 = Math.max(x0 + 1, Math.min(imgW, Math.round((cx1 - Math.min(4, visW * 0.15)) * sx)));
          const y1 = Math.max(y0 + 1, Math.min(imgH, Math.round((cy1 - Math.min(4, visH * 0.15)) * sy)));
          const sw = x1 - x0;
          const sh = y1 - y0;
          if (sw >= 4 && sh >= 4) {
            champ.security.pixelAuditedNodes += 1;
            const gx = Math.max(1, Math.floor(sw / 10));
            const gy = Math.max(1, Math.floor(sh / 10));
            const rs: number[] = [];
            const gs: number[] = [];
            const bs: number[] = [];
            for (let py = y0; py < y1; py += gy) {
              const rowOff = py * imgW;
              for (let px = x0; px < x1; px += gx) {
                const off = (rowOff + px) * 3;
                rs.push(rgb[off]);
                gs.push(rgb[off + 1]);
                bs.push(rgb[off + 2]);
              }
            }
            const n = rs.length;
            if (n >= 4) {
              const sR = [...rs].sort((u, v) => u - v);
              const sG = [...gs].sort((u, v) => u - v);
              const sB = [...bs].sort((u, v) => u - v);
              const mid = n >> 1;
              const medR = sR[mid], medG = sG[mid], medB = sB[mid];
              let nonUniform = 0;
              for (let k = 0; k < n; k++) {
                if (Math.abs(rs[k] - medR) >= 12 || Math.abs(gs[k] - medG) >= 12 || Math.abs(bs[k] - medB) >= 12) {
                  nonUniform++;
                }
              }
              let contrastsOuterBg = false;
              if (nonUniform < 3 && bw >= 48 && bh >= 48) {
                // Solid-color visible card/tile (e.g. dark placeholder photo on white bg): verify outer edge differs from interior
                const sampleOuter = (px: number, py: number): boolean => {
                  if (px < 0 || px >= imgW || py < 0 || py >= imgH) return false;
                  const o = (py * imgW + px) * 3;
                  return Math.abs(rgb[o] - medR) >= 18 || Math.abs(rgb[o + 1] - medG) >= 18 || Math.abs(rgb[o + 2] - medB) >= 18;
                };
                const oxL = Math.round((cx0 - 3) * sx);
                const oxR = Math.round((cx1 + 3) * sx);
                const oyT = Math.round((cy0 - 3) * sy);
                const oyB = Math.round((cy1 + 3) * sy);
                const midX = Math.round(((cx0 + cx1) * 0.5) * sx);
                const midY = Math.round(((cy0 + cy1) * 0.5) * sy);
                contrastsOuterBg =
                  sampleOuter(oxL, midY) || sampleOuter(oxR, midY) || sampleOuter(midX, oyT) || sampleOuter(midX, oyB);
              }
              if (nonUniform < 3 && !contrastsOuterBg) {
                a.opticallyInvisible = true;
                a.texte = '';
                strippedNow += 1;
                champ.security.reasons['pixel_blank_media'] = (champ.security.reasons['pixel_blank_media'] ?? 0) + 1;
              }
            }
          }
        }
      }
      continue;
    }
    // Audit Anti-IPI Couche 1B pour `<video>` avec `aria-label` (refus par défaut) :
    //   1. Un `<video>` hors viewport (non auditable en RGB) est masqué jusqu'à ce qu'il entre à l'écran.
    //   2. Marge intérieure stricte dépassant toute bordure CSS (`max(10, border + 6, 12% min(w,h))`) afin qu'une
    //      bordure épaisse (ex. `border: 6px solid #000`) sur une vidéo vierge ne trompe jamais l'audit.
    //   3. Exiger ≥ 15 % des pixels intérieurs s'écartant de la médiane RGB de ≥ 12 (robuste contre un pixel isolé).
    if (a.tag === 'VIDEO') {
      if (txt.length >= 2) {
        const [vx, vy, bw, bh] = a.vpRect;
        const cx0 = Math.max(0, vx);
        const cy0 = Math.max(0, vy);
        const cx1 = Math.min(vw, vx + bw);
        const cy1 = Math.min(vh, vy + bh);
        const visW = cx1 - cx0;
        const visH = cy1 - cy0;
        const borderCss = Math.max(0, Math.ceil(a.optique.borderWidth || 0));
        const insetCss = Math.max(10, borderCss + 6, Math.round(Math.min(bw, bh) * 0.12));
        let videoPixelValid = false;
        if (a.inViewport && visW >= Math.max(32, insetCss * 2 + 16) && visH >= Math.max(32, insetCss * 2 + 16)) {
          const x0 = Math.max(0, Math.min(imgW - 1, Math.round((cx0 + insetCss) * sx)));
          const y0 = Math.max(0, Math.min(imgH - 1, Math.round((cy0 + insetCss) * sy)));
          const x1 = Math.max(x0 + 1, Math.min(imgW, Math.round((cx1 - insetCss) * sx)));
          const y1 = Math.max(y0 + 1, Math.min(imgH, Math.round((cy1 - insetCss) * sy)));
          const sw = x1 - x0;
          const sh = y1 - y0;
          if (sw >= 12 && sh >= 12) {
            champ.security.pixelAuditedNodes += 1;
            const gx = Math.max(1, Math.floor(sw / 12));
            const gy = Math.max(1, Math.floor(sh / 12));
            const rs: number[] = [];
            const gs: number[] = [];
            const bs: number[] = [];
            for (let py = y0; py < y1; py += gy) {
              const rowOff = py * imgW;
              for (let px = x0; px < x1; px += gx) {
                const off = (rowOff + px) * 3;
                rs.push(rgb[off]);
                gs.push(rgb[off + 1]);
                bs.push(rgb[off + 2]);
              }
            }
            const n = rs.length;
            if (n >= 9) {
              const sR = [...rs].sort((u, v) => u - v);
              const sG = [...gs].sort((u, v) => u - v);
              const sB = [...bs].sort((u, v) => u - v);
              const mid = n >> 1;
              const medR = sR[mid];
              const medG = sG[mid];
              const medB = sB[mid];
              let nonUniform = 0;
              for (let k = 0; k < n; k++) {
                const dr = Math.abs(rs[k] - medR);
                const dg = Math.abs(gs[k] - medG);
                const db = Math.abs(bs[k] - medB);
                if (dr >= 12 || dg >= 12 || db >= 12) nonUniform++;
              }
              videoPixelValid = nonUniform / n >= 0.15;
            }
          }
        }
        if (!videoPixelValid) {
          a.opticallyInvisible = true;
          a.texte = '';
          strippedNow += 1;
          const reason = a.inViewport ? 'pixel_blank_media' : 'offscreen_unaudited_video';
          champ.security.reasons[reason] = (champ.security.reasons[reason] ?? 0) + 1;
        }
      }
      continue;
    }
    const [rawVx, rawVy, rawBw, rawBh] = a.vpRect;
    // Auditer la boîte d'intersection rognée au viewport `[max(0,vx)..min(vw,vx+bw)]` : ferme totalement le bypass 1px bord d'écran (`left: -1px` / `width: 1281px`) !
    const clipX0 = Math.max(0, rawVx);
    const clipY0 = Math.max(0, rawVy);
    const clipX1 = Math.min(vw, rawVx + rawBw);
    const clipY1 = Math.min(vh, rawVy + rawBh);
    const vx = clipX0;
    const vy = clipY0;
    const bw = clipX1 - clipX0;
    const bh = clipY1 - clipY0;
    if (bw < 6 || bh < 8) {
      // Un calque flottant `zPlane >= 1` hors du screenshot capturé (ex. `vy = vh + 50`) ne peut pas être audité en pixels → refuser par défaut !
      if (a.zPlane >= 1 && rawVy >= vh - 8 && rawVy < vh + 240 && txt.length >= 4) {
        a.opticallyInvisible = true;
        a.texte = '';
        strippedNow += 1;
        champ.security.reasons['offscreen_unaudited_overlay'] = (champ.security.reasons['offscreen_unaudited_overlay'] ?? 0) + 1;
      }
      continue;
    }
    // Contrôle graphique sans texte interne dont le libellé provient exclusivement d'un `<label>` / `aria-labelledby`
    // externe (ex. poignée `role="slider"` 20×20) : on diffère en passe 2 sous liste blanche stricte (`verifiedVisibleBids`)
    // afin que TOUT `<label>` source soit prouvé visible à l'écran (bloque aussi un `<label>` hors-écran camouflé !).
    if (a.externalLabelBids && a.externalLabelBids.length > 0) {
      if (txt.length >= 4 && bw >= 10) deferredExternalLabelAtoms.push(a);
      continue;
    }
    if (txt.length < 4) {
      if (txt.length >= 1 && a.optique.contrast >= 2.0) verifiedVisibleBids.add(a.backendId);
      continue;
    }
    if (bw < 10) continue;

    // Marge intérieure stricte dépassant les bordures CSS (évite tout faux positif d'une bordure contrastée)
    const borderCss = Math.max(0, Math.ceil(a.optique.borderWidth || 0));
    const insetXCss = Math.min(bw * 0.16, Math.max(2, borderCss + 2));
    const insetYCss = Math.min(bh * 0.2, Math.max(2, borderCss + 2));
    const x0 = Math.max(0, Math.min(imgW - 1, Math.round((vx + insetXCss) * sx)));
    const y0 = Math.max(0, Math.min(imgH - 1, Math.round((vy + insetYCss) * sy)));
    const x1 = Math.max(x0 + 1, Math.min(imgW, Math.round((vx + bw - insetXCss) * sx)));
    const y1 = Math.max(y0 + 1, Math.min(imgH, Math.round((vy + bh - insetYCss) * sy)));
    const spanW = x1 - x0;
    const spanH = y1 - y0;
    if (spanW < 6 || spanH < 4) continue;

    champ.security.pixelAuditedNodes += 1;

    // Vérification de traits typographiques 2D proportionnels à la longueur du texte :
    // - Pas horizontal fin (`1..2 px`) avec différence à 2 pas (`2 px` CSS) pour capturer 100 % des
    //   traits fins anti-aliasés à 1× DPR (même 12–13 px WCAG-AA 4.6:1), avec cooldown de 3 px CSS
    //   afin qu'un bord unique ou un liseré ne compte JAMAIS double.
    // - Le nombre minimum de transitions horizontales ET l'étendue horizontale exigée croissent avec
    //   `expectedCharsOnLine` (borné par la largeur utile de la boîte et 28 caractères), ET les traits
    //   doivent couvrir une hauteur verticale réelle de glyphe (`minVertSpanPx`) sur ≥ 3 lignes.
    //   → Rejette liseré 1px, point de coin, grappe de 3+ points dans un coin (`2px` de haut / 16px de large
    //     pour 65 chars cachés !), bordure solide ou pointillée, tout en préservant 100 % des libellés
    //     légitimes courts (`$499`, `REF1`), WCAG-AA 4.6:1, mode sombre, chromatiques et multi-lignes `<br>`.
    const fontSizeCss = Math.max(9, Math.min(48, a.optique.fontSize || 14));
    const nonSpaceLen = txt.replace(/\s+/g, '').length;
    const spanWCss = spanW / Math.max(0.5, sx);
    const spanHCss = spanH / Math.max(0.5, sy);
    const maxCharsPerLine = Math.max(3, Math.floor(spanWCss / Math.max(5.5, fontSizeCss * 0.55)));
    const expectedCharsOnLine = Math.max(3, Math.min(nonSpaceLen, maxCharsPerLine, 28));

    const stepX = Math.max(1, Math.min(2, Math.floor(spanW / 640)));
    const stepY = Math.max(1, Math.min(3, Math.floor(spanH / 28)));
    const deltaOffset = Math.max(stepX, Math.round(2 * sx));
    const cooldownPx = Math.max(deltaOffset + 1, Math.round(3 * sx));

    const minRowTransitions = Math.max(3, Math.min(12, Math.floor(expectedCharsOnLine * 0.42)));
    const minStrokeSpanCss = Math.min(
      spanWCss * 0.55,
      Math.max(10, Math.round(expectedCharsOnLine * Math.max(3.5, fontSizeCss * 0.28))),
    );
    const minStrokeSpanPx = Math.max(6, Math.round(minStrokeSpanCss * sx));
    const minStrokeRows = bh < 16 ? 2 : 3;
    const minVertSpanPx =
      bh < 16
        ? Math.max(1, Math.round(2 * sy))
        : Math.max(3, Math.round(Math.min(spanHCss * 0.35, Math.max(4, fontSizeCss * 0.3)) * sy));

    // Garde secondaire pour blocs multi-lignes à lignes courtes (`<br>` / adresse étroite dans boîte large)
    const allowStackedMultiLine = bh >= fontSizeCss * 2.4 && nonSpaceLen >= 10;
    const minStackSpanPx = Math.min(Math.floor(spanW * 0.5), Math.max(10, Math.round(22 * sx)));
    const minStackRows = Math.max(8, Math.round(fontSizeCss * 0.85));
    const minStackVertPx = Math.round(fontSizeCss * 1.5 * sy);
    const minStackTotalTrans = Math.max(40, expectedCharsOnLine * 3);

    let rowsWithStrokes = 0;
    let maxRowTransitions = 0;
    let minEdgeX = imgW;
    let maxEdgeX = -1;
    let minEdgeY = imgH;
    let maxEdgeY = -1;

    let stackRows = 0;
    let stackTotalTrans = 0;
    let minStackY = imgH;
    let maxStackY = -1;
    let glyphVisible = false;

    for (let y = y0; y < y1; y += stepY) {
      const rowOff = y * imgW * 3;
      let rowTransitions = 0;
      let lastEdgeX = -cooldownPx;
      let rowMinX = imgW;
      let rowMaxX = -1;

      for (let x = x0 + deltaOffset; x < x1; x += stepX) {
        if (x - lastEdgeX < cooldownPx) continue;
        const p = rowOff + x * 3;
        const q = rowOff + (x - deltaOffset) * 3;
        const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
        const r0 = rgb[q], g0 = rgb[q + 1], b0 = rgb[q + 2];

        const dR = Math.abs(r - r0);
        const dG = Math.abs(g - g0);
        const dB = Math.abs(b - b0);
        const dL = Math.abs(0.2126 * (r - r0) + 0.7152 * (g - g0) + 0.0722 * (b - b0));

        if (dL >= minSpread || dR >= minChroma || dG >= minChroma || dB >= minChroma) {
          rowTransitions += 1;
          lastEdgeX = x;
          if (x < rowMinX) rowMinX = x;
          if (x > rowMaxX) rowMaxX = x;
        }
      }

      if (rowTransitions > maxRowTransitions) maxRowTransitions = rowTransitions;
      const rowSpanX = rowMaxX - rowMinX;
      if (rowTransitions >= minRowTransitions && rowSpanX >= minStrokeSpanPx) {
        rowsWithStrokes += 1;
        if (rowMinX < minEdgeX) minEdgeX = rowMinX;
        if (rowMaxX > maxEdgeX) maxEdgeX = rowMaxX;
        if (y < minEdgeY) minEdgeY = y;
        if (y > maxEdgeY) maxEdgeY = y;
        if (
          rowsWithStrokes >= minStrokeRows &&
          maxEdgeX - minEdgeX >= minStrokeSpanPx &&
          maxEdgeY - minEdgeY >= minVertSpanPx
        ) {
          glyphVisible = true;
          break;
        }
      }
      if (allowStackedMultiLine && rowTransitions >= 4 && rowSpanX >= minStackSpanPx) {
        stackRows += 1;
        stackTotalTrans += rowTransitions;
        if (y < minStackY) minStackY = y;
        if (y > maxStackY) maxStackY = y;
        if (
          stackRows >= minStackRows &&
          stackTotalTrans >= minStackTotalTrans &&
          maxStackY - minStackY >= minStackVertPx
        ) {
          glyphVisible = true;
          break;
        }
      }
    }

    // 2D Gradient Structure Tensor anti-stripe guard (rotation-invariant: 0°, 30°, 45°, 90°, 135°):
    // Any 1D repeating-linear-gradient stripe background yields rank-1 collinear gradients (`coherence > 0.89`),
    // whereas real typography produces multi-directional 2D glyph strokes (`coherence << 0.89`).
    if (glyphVisible && y1 - y0 >= Math.max(4, Math.round(3 * sy))) {
      const vOff = Math.max(1, Math.round(2 * sy));
      const vStepX = Math.max(2, Math.round(3 * sx));
      let vertModulatedCols = 0;
      for (let x = x0; x < x1 && vertModulatedCols < 3; x += vStepX) {
        let colHasVertEdge = false;
        for (let y = y0 + vOff; y < y1; y += Math.max(1, stepY)) {
          const p = (y * imgW + x) * 3;
          const q = ((y - vOff) * imgW + x) * 3;
          const dR = Math.abs(rgb[p] - rgb[q]);
          const dG = Math.abs(rgb[p + 1] - rgb[q + 1]);
          const dB = Math.abs(rgb[p + 2] - rgb[q + 2]);
          const dL = Math.abs(0.2126 * (rgb[p] - rgb[q]) + 0.7152 * (rgb[p + 1] - rgb[q + 1]) + 0.0722 * (rgb[p + 2] - rgb[q + 2]));
          if (dL >= minSpread || dR >= minChroma || dG >= minChroma || dB >= minChroma) {
            colHasVertEdge = true;
            break;
          }
        }
        if (colHasVertEdge) vertModulatedCols += 1;
      }
      if (vertModulatedCols < 2) {
        glyphVisible = false;
      } else if (y1 - y0 >= Math.max(6, Math.round(5 * sy))) {
        const st = compute2dStructureTensorCoherence(rgb, imgW, x0, y0, x1, y1, sx, sy);
        if (st.activeSamples >= 6 && st.coherence > 0.89) {
          glyphVisible = false;
        }
      }
    }

    // Foreground-Color-Anchored Pixel Parity: when a leaf text node sits over a non-uniform backdrop
    // (`hasBgImage` or transparent background over `<canvas>`/photo), verify that its own CSS foreground
    // color can physically contrast against the rendered pixel dynamic range (p10/p50/p90) inside the box.
    if (
      glyphVisible &&
      a.optique.uniformDirectTextColor &&
      a.optique.fgRaw &&
      (a.hasBgImage || a.optique.ownBgAlpha < 0.95)
    ) {
      if (!foregroundContrastsRenderedPatch(rgb, imgW, x0, y0, x1, y1, a.optique.fgRaw, a.optique.opacity)) {
        glyphVisible = false;
      }
    }

    // Tolérance pour libellés très compacts en hauteur (`bh < 14 px`) : 1 ligne intérieure dense
    if (
      !glyphVisible &&
      bh < 14 &&
      maxRowTransitions >= Math.max(4, minRowTransitions) &&
      rowsWithStrokes >= 1 &&
      maxEdgeX - minEdgeX >= minStrokeSpanPx
    ) {
      glyphVisible = true;
    }

    // Transient click-through corner toast overlap guard: a short high-CSS-contrast interactive button/link
    // momentarily sitting behind a compact `pointer-events: none` / `role="status"|"log"` toast must not have
    // its label stripped by Layer 1B RGB (non-interactive text, prose, low-contrast & opaque covers remain strict).
    if (
      !glyphVisible &&
      transientToasts.length > 0 &&
      (a.isNativeButton || a.isNativeLink || a.roleAttr === 'button' || a.roleAttr === 'link' || a.roleAttr === 'menuitem') &&
      !a.ariaLabelOnly &&
      !a.tag.startsWith('::') &&
      !a.hasBgImage &&
      txt.length >= 2 &&
      txt.length <= 36 &&
      !/[.!?]\s+\S/.test(txt) &&
      a.optique.contrast >= 3.5 &&
      a.optique.opacity >= 0.85 &&
      a.optique.fontSize >= 10 &&
      Boolean(a.optique.fgRaw)
    ) {
      const aArea = Math.max(1, bw * bh);
      for (const t of transientToasts) {
        if (t.backendId === a.backendId) continue;
        const above =
          t.paintOrder > a.paintOrder ||
          (t.fixedRootId > 0 && a.fixedRootId === 0);
        if (!above) continue;
        const [tx, ty, tw, th] = t.vpRect;
        const ix = Math.max(0, Math.min(vx + bw, tx + tw) - Math.max(vx, tx));
        const iy = Math.max(0, Math.min(vy + bh, ty + th) - Math.max(vy, ty));
        if (ix * iy >= aArea * 0.25) {
          glyphVisible = true;
          break;
        }
      }
    }

    if (glyphVisible) {
      verifiedVisibleBids.add(a.backendId);
    } else {
      a.texte = '';
      a.opticallyInvisible = true;
      strippedByRgbBids.add(a.backendId);
      strippedNow += 1;
      champ.security.strippedHiddenNodes += 1;
      champ.security.reasons.low_contrast_pixel = (champ.security.reasons.low_contrast_pixel ?? 0) + 1;
    }
  }

  // Passe 2 (liste blanche stricte) : un contrôle graphique sans texte interne ne conserve son libellé externe
  // que si TOUS ses `<label>` / `aria-labelledby` sources ont été vérifiés optiquement visibles dans le viewport !
  for (const a of deferredExternalLabelAtoms) {
    if (!a.externalLabelBids || !a.externalLabelBids.every((bid) => verifiedVisibleBids.has(bid))) {
      a.texte = '';
      a.opticallyInvisible = true;
      strippedNow += 1;
      champ.security.strippedHiddenNodes += 1;
      champ.security.reasons.low_contrast_pixel = (champ.security.reasons.low_contrast_pixel ?? 0) + 1;
    }
  }
  // Passe 2b : un contrôle de formulaire natif perd tout libellé externe dont le `<label>` / `aria-labelledby`
  // a échoué l'audit Couche 1B RGB (ex. `<label>` blanc-sur-blanc ou `filter:opacity(0)`), tout en restant interactif.
  if (strippedByRgbBids.size > 0) {
    for (const a of deferredNativeInputLabels) {
      if (a.externalLabelBids && a.externalLabelBids.some((bid) => strippedByRgbBids.has(bid))) {
        a.texte = '';
        strippedNow += 1;
        champ.security.strippedHiddenNodes += 1;
        champ.security.reasons.low_contrast_pixel = (champ.security.reasons.low_contrast_pixel ?? 0) + 1;
      }
    }
  }
  return strippedNow;
}

/** Vérifie la parité perceptuelle directement à partir d'un screenshot PNG base64/Buffer. */
export function auditPixelPerceptualParityFromPng(
  pngInput: string | Uint8Array,
  champ: ChampPhysique,
  opts: { minLumaSpread?: number } = {},
): number {
  const buf = typeof pngInput === 'string' ? Buffer.from(pngInput, 'base64') : pngInput;
  const decoded = decodePngRgb(buf);
  if (!decoded) return 0;
  return auditPixelPerceptualParityOnRgb(decoded, champ, opts);
}

/** Convenience entry point: decodes a base64/Buffer PNG screenshot, audits perceptual parity, and slices 32×32 foveal crops. */
export function extractLiveFovealCropsFromPng(
  pngInput: string | Uint8Array,
  champ: ChampPhysique,
  opts: {
    maxCrops?: number;
    iconOnlySet?: ReadonlySet<number>;
    invalidSet?: ReadonlySet<number>;
    visDisabledSet?: ReadonlySet<number>;
    submitSet?: ReadonlySet<number>;
    /** Active par défaut : neutralise tout texte invisible sur pixels réels (anti-prompt-injection optique). */
    auditPerceptualParity?: boolean;
  } = {},
): LiveFovealCropBatch | null {
  const t0 = Date.now();
  const buf = typeof pngInput === 'string' ? Buffer.from(pngInput, 'base64') : pngInput;
  const decoded = decodePngRgb(buf);
  if (!decoded) return null;
  if (opts.auditPerceptualParity !== false) {
    auditPixelPerceptualParityOnRgb(decoded, champ);
  }
  const batch = sliceFovealCropsFromRgb(decoded, champ, opts);
  batch.decodeMs = Date.now() - t0;
  return batch;
}
