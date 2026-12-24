import { Buffer } from "node:buffer";
import * as zlib from "node:zlib";
import { binOutlines, iconShapes, looksLikeBin, measureIconShape } from "../icon-shape";
import type { AtomeVisuel, ChampPhysique } from "../physics-types";
import type { DecodedRgbImage, LiveFovealCropBatch } from "../crop-types";
import { resolveScreenshotViewport } from "./pixel-metrics";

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
  return decodeScreenshot(pngBuf, true);
}

export function decodeScreenshot(pngBuf: Uint8Array, tightOutput: boolean): DecodedRgbImage | null {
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

  const stride = width * bpp;
  const expectedBytes = height * (stride + 1);
  let raw: Buffer;
  try {
    // One allocation for usual viewports, without trusting arbitrary dimensions
    // for the initial allocation. The extra byte avoids a full-chunk flush.
    raw = zlib.inflateSync(compressed, {
      maxOutputLength: expectedBytes,
      chunkSize: Math.min(16 * 1024 * 1024, Math.max(64, expectedBytes + 1)),
    });
  } catch {
    return null;
  }
  if (raw.length !== expectedBytes) return null;

  // Drop the filter byte while reconstructing each row. Output always starts
  // y+1 bytes behind input. Read a complete group before writing over it.
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const words = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const src = row + y + 1;
    const filter = bytes[src - 1];
    if (filter === 0 || (filter === 2 && y === 0)) {
      bytes.copyWithin(row, src, src + stride);
    } else if (filter === 2) {
      // Chrome's fast RGB screenshots normally use Up. Four independent
      // additions mod 256: mask bit 7 to prevent carries across byte lanes,
      // then restore the XOR of those high bits. Rows may be unaligned.
      let i = 0;
      for (; i + 4 <= stride; i += 4) {
        const a = words.getUint32(src + i, true);
        const b = words.getUint32(row - stride + i, true);
        const low = (a & 0x7f7f7f7f) + (b & 0x7f7f7f7f);
        words.setUint32(row + i, low ^ ((a ^ b) & 0x80808080), true);
      }
      for (; i < stride; i++) bytes[row + i] = bytes[src + i] + bytes[row - stride + i];
    } else if (filter === 1 || filter === 3 || filter === 4) {
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? bytes[row + i - bpp] : 0;
        const up = y > 0 ? bytes[row + i - stride] : 0;
        const upperLeft = y > 0 && i >= bpp ? bytes[row + i - stride - bpp] : 0;
        const prediction = filter === 1 ? left : filter === 3 ? (left + up) >> 1 : paethPredictor(left, up, upperLeft);
        bytes[row + i] = bytes[src + i] + prediction;
      }
    } else {
      return null;
    }
  }

  if (colorType === 2) {
    // Only the internal audit/crop path may borrow the inflater's backing
    // storage. Public callers own exactly the requested RGB bytes.
    const pixels = bytes.subarray(0, width * height * 3);
    return { width, height, rgb: tightOutput ? pixels.slice() : pixels };
  }
  const rgb = new Uint8Array(width * height * 3);
  let out = 0;
  for (let i = 0; i < height * stride; i += bpp) {
    if (colorType === 6) {
      rgb[out++] = bytes[i];
      rgb[out++] = bytes[i + 1];
      rgb[out++] = bytes[i + 2];
    } else if (colorType === 3 && palette) {
      const pi = bytes[i] * 3;
      rgb[out++] = palette[pi] ?? 0;
      rgb[out++] = palette[pi + 1] ?? 0;
      rgb[out++] = palette[pi + 2] ?? 0;
    } else {
      const gray = bytes[i];
      rgb[out++] = gray;
      rgb[out++] = gray;
      rgb[out++] = gray;
    }
  }
  return { width, height, rgb };
}

const FOVEAL_PRICE_RE = /(?:[€$£¥₹₩]|CHF|EUR|USD|CAD|AUD|GBP|JPY)\s*\d|\d[\d\s.,]*\s*(?:[€$£¥₹₩]|CHF|EUR|USD|€\/mois|\/mo|\/yr|円)/i;
const FOVEAL_RATING_RE = /(?:[★⭐☆]|(?:\b\d[.,]\d\s*(?:\/\s*(?:5|10)\b|★))|\(\s*\d{1,5}\s*(?:avis|reviews?|bewertungen|reseñas|件)?\s*\))/i;
const FOVEAL_COUNTER_RE = /\b\d[\d\s.,]*\s*(?:résultats?|results?|ergebnisse|resultados|件|produits?|items?|articles?|annonces?|hotels?|hôtels?|offers?|offres?)\b/i;

/** Pure physical/geometric priority selector for up to `maxCrops` visible non-occluded nodes (train↔prod aligned). */
export function selectPhysicalFovealNodes(
  atomes: readonly AtomeVisuel[],
  vw: number,
  vh: number,
  opts: {
    maxCrops?: number;
    maxSemanticNonInteractive?: number;
    iconOnlySet?: ReadonlySet<number>;
    invalidSet?: ReadonlySet<number>;
    visDisabledSet?: ReadonlySet<number>;
    submitSet?: ReadonlySet<number>;
    vvOx?: number;
    vvOy?: number;
  } = {},
): Array<{ nodeIdx: number; vpRect: [number, number, number, number]; priority: number }> {
  const vvOx = opts.vvOx ?? 0;
  const vvOy = opts.vvOy ?? 0;
  const maxCrops = Math.max(1, Math.min(96, opts.maxCrops ?? 80));
  const maxSemantic = Math.max(0, Math.min(maxCrops, opts.maxSemanticNonInteractive ?? 24));
  const cands: Array<{
    nodeIdx: number;
    vpRect: [number, number, number, number];
    priority: number;
    isSemanticNonInter: boolean;
  }> = [];
  let tdCount = 0;

  for (let i = 0; i < atomes.length; i++) {
    const a = atomes[i];
    if (!a || a.tag.startsWith('::')) continue;
    if (a.occluded || a.occludedRatio >= 0.5) continue;
    if (a.optique.opacity < 0.08) continue;

    const [rawX, rawY, w, h] = a.vpRect;
    const x = rawX - vvOx;
    const y = rawY - vvOy;
    if (w < 6 || h < 6 || x + w <= 2 || y + h <= 2 || x >= vw - 2 || y >= vh - 2) continue;
    const cx0 = Math.max(0, Math.round(x));
    const cy0 = Math.max(0, Math.round(y));
    const cw = Math.max(4, Math.round(Math.min(vw, x + w) - cx0));
    const ch = Math.max(4, Math.round(Math.min(vh, y + h) - cy0));
    if (cw < 4 || ch < 4) continue;

    const tag = a.tag.toUpperCase();
    const txt = a.texte.trim();
    const isNativeCtrl =
      a.isNativeInput ||
      a.isNativeSelect ||
      a.isNativeCheckRadio ||
      a.isEditable ||
      a.inputType === 'radio' ||
      a.inputType === 'checkbox';
    // Tag-agnostic icon-only detection: captures clickable <div/span/svg/i/button/a> icons!
    const isIconOnly =
      Boolean(opts.iconOnlySet?.has(i)) ||
      ((a.isClickable || a.cursorPointer || a.roleAttr === 'button') &&
        txt.length === 0 &&
        cw >= 12 &&
        ch >= 12 &&
        cw <= 96 &&
        ch <= 96);
    const isStyledLinkCta =
      a.isNativeLink &&
      (a.optique.isSolidFill || a.optique.accentSalience >= 0.25) &&
      !a.imgSrc &&
      cw >= 36 &&
      cw <= 360 &&
      ch >= 24 &&
      ch <= 84 &&
      txt.length >= 1 &&
      txt.length <= 28;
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
      (a.optique.redSalience >= 0.45 && txt.length >= 6);
    const isInteractiveAny = isNativeCtrl || isBtnOrCta || isIconOnly || a.isClickable || a.isNativeLink || a.cursorPointer;

    let priority = 0;
    let isSemanticNonInter = false;
    const isGiantPromo = !isNativeCtrl && !isBtnOrCta && cw > 450 && ch > 140;

    if (a.zPlane >= 1 && isInteractiveAny) {
      priority = 98;
    } else if (a.roleAttr === 'alert' || (a.optique.redSalience >= 0.45 && txt.length >= 6 && !isInteractiveAny)) {
      priority = 93;
      isSemanticNonInter = !isInteractiveAny;
    } else if (isBtnOrCta) {
      priority = 90 + (a.isSubmitButton || opts.submitSet?.has(i) ? 4 : 0);
    } else if (isIconOnly) {
      priority = 87;
    } else if (isInvalidOrAlert) {
      priority = 85;
    } else if (isNativeCtrl) {
      priority = 82;
    } else if (!isInteractiveAny && (tag === 'TH' || a.roleAttr === 'columnheader' || a.roleAttr === 'rowheader')) {
      priority = 81;
      isSemanticNonInter = true;
    } else if (!isInteractiveAny && txt.length > 0 && txt.length <= 42 && (FOVEAL_PRICE_RE.test(txt) || FOVEAL_RATING_RE.test(txt) || FOVEAL_COUNTER_RE.test(txt) || a.hasRatingCue)) {
      priority = 79;
      isSemanticNonInter = true;
    } else if (!isInteractiveAny && (tag === 'TD' || a.roleAttr === 'cell' || a.roleAttr === 'gridcell') && txt.length > 0 && tdCount < 10) {
      tdCount += 1;
      priority = 76;
      isSemanticNonInter = true;
    } else if (!isInteractiveAny && tag === 'LABEL' && txt.length > 0) {
      priority = 75;
      isSemanticNonInter = true;
    } else if (!isInteractiveAny && (tag === 'H1' || tag === 'H2') && txt.length > 0) {
      priority = tag === 'H1' ? 74 : 68;
      isSemanticNonInter = true;
    } else if (isInteractiveAny) {
      priority = isGiantPromo ? 20 : 52 + (a.optique.isSolidFill ? 6 : 0) + (a.optique.hasBorder ? 4 : 0);
    } else {
      continue;
    }

    cands.push({ nodeIdx: i, vpRect: [cx0, cy0, cw, ch], priority, isSemanticNonInter });
  }

  cands.sort((a, b) => b.priority - a.priority || a.nodeIdx - b.nodeIdx);
  const selected: Array<{ nodeIdx: number; vpRect: [number, number, number, number]; priority: number }> = [];
  let semUsed = 0;
  for (const c of cands) {
    if (selected.length >= maxCrops) break;
    if (c.isSemanticNonInter) {
      if (semUsed >= maxSemantic) continue;
      semUsed += 1;
    }
    selected.push({ nodeIdx: c.nodeIdx, vpRect: c.vpRect, priority: c.priority });
  }
  return selected;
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
  const { vvOx, vvOy, vvW, vvH, sx, sy } = resolveScreenshotViewport(img, champ);
  // Outside the crop budget below: the last bins of a long list need the same review.
  for (const a of champ.atomes) {
    if (!a.inViewport || a.texte?.trim()) continue;
    const [bx, by, bw, bh] = a.vpRect;
    if (looksLikeBin(img, a, Math.round((bx - vvOx) * sx), Math.round((by - vvOy) * sy),
      Math.round(bw * sx), Math.round(bh * sy), Math.max(1, (sx + sy) * 0.5))) binOutlines.add(a);
  }
  const selected = selectPhysicalFovealNodes(champ.atomes, vvW, vvH, { ...opts, vvOx, vvOy });
  if (selected.length === 0) {
    return {
      cropPixels: new Float32Array(3 * 32 * 32),
      numCrops: 0,
      nodeToCropSlot,
      selectedNodeIndices: [],
      decodeMs: Date.now() - t0,
    };
  }

  const m = selected.length;
  const cropPixels = new Float32Array(m * 3 * 32 * 32);
  const shapes = new Array<ReturnType<typeof measureIconShape>>(m);
  iconShapes.set(cropPixels, shapes);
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
    const dpr = Math.max(1, (sx + sy) * 0.5);
    shapes[slot] = measureIconShape(img, champ.atomes[nodeIdx],
      Math.round(vpRect[0] * sx), Math.round(vpRect[1] * sy), Math.round(rawW), Math.round(rawH), dpr);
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
