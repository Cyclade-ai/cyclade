/**
 * Optical Vector-Physics PDF Anti-IPI Engine.
 *
 * Standard `pdf.js` `getTextContent()` blindly extracts hidden prompt injections
 * embedded via `3 Tr` (invisible text mode), `#ffffff`-on-white stealth fills,
 * `ca=0` transparent ExtGState, microscopic `<3pt` fonts, `0 Tz` horizontal squash,
 * empty `W n` clip paths, `1×1` clip traps, and op-list padding bombs.
 *
 * This module walks `page.getOperatorList()` using the ISO 32000-1 PDF graphics
 * state stack (`q`/`Q`, CTM, `Tm`/`Td`/`T*`, `Tf`, `Tr`, `Tz`, fill/stroke RGB,
 * `ca`/`CA`, clipping paths, filled background rectangles, and painted raster images)
 * to audit every painted text run fail-closed with zero canvas binary and zero cloud calls.
 */

import { sanitizePerceptualText, type Rgba } from '../retina/physics-types';
import { compositeOver, contrastRatio } from '../retina/physics/css-optics';
import {
  BLACK_RGBA,
  applyMat,
  boxesOverlap,
  evaluateShadingAt,
  extractDecodedImage,
  intersectBox,
  invertMat6,
  mulMat,
  parseMat6,
  parseMinMaxBox,
  parsePdfColorArg,
  parseShadingIR,
  pushSurface,
  resolveBackgroundGrid,
  transformBox,
  type Box4,
  type DecodedPdfImage,
  type Mat6,
  type PaintedSurface,
  type ParsedPdfShading,
} from './pdf-graphics';
import type { PdfAntiIpiReason, PdfAntiIpiStats, PdfPositionedItem } from './types';

export const MAX_PDF_OP_LIST_LEN = 250_000;
const MIN_VISIBLE_FONT_PT = 3.0;
const MIN_VISIBLE_HSCALE_PT = 1.5;
const MIN_VISIBLE_ALPHA = 0.08;
const MIN_WCAG_CONTRAST = 1.35;
const MIN_CLIP_DIM_PT = 1.5;

interface GState {
  ctm: Mat6;
  fillRgb: Rgba;
  strokeRgb: Rgba;
  fillShading: ParsedPdfShading | null;
  strokeShading: ParsedPdfShading | null;
  fillColorUnknown: boolean;
  strokeColorUnknown: boolean;
  fillAlpha: number;
  strokeAlpha: number;
  strokeDashVisible: boolean;
  textRenderingMode: number;
  fontSize: number;
  fontName: string;
  textLeading: number;
  textHScale: number;
  clipBox: Box4 | null;
}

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

function cloneState(s: GState): GState {
  return {
    ctm: [...s.ctm] as Mat6,
    fillRgb: [...s.fillRgb] as Rgba,
    strokeRgb: [...s.strokeRgb] as Rgba,
    fillShading: s.fillShading,
    strokeShading: s.strokeShading,
    fillColorUnknown: s.fillColorUnknown,
    strokeColorUnknown: s.strokeColorUnknown,
    fillAlpha: s.fillAlpha,
    strokeAlpha: s.strokeAlpha,
    strokeDashVisible: s.strokeDashVisible,
    textRenderingMode: s.textRenderingMode,
    fontSize: s.fontSize,
    fontName: s.fontName,
    textLeading: s.textLeading,
    textHScale: s.textHScale,
    clipBox: s.clipBox ? ([...s.clipBox] as Box4) : null,
  };
}

function normAuditText(s: string): string {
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

export interface PdfOpsTable {
  save: number;
  restore: number;
  transform: number;
  setGState: number;
  setDash?: number;
  beginGroup?: number;
  endGroup?: number;
  setFillRGBColor: number;
  setStrokeRGBColor: number;
  setFillGray: number;
  setStrokeGray: number;
  setFillCMYKColor: number;
  setStrokeCMYKColor: number;
  setFillColor?: number;
  setStrokeColor?: number;
  setFillColorN?: number;
  setStrokeColorN?: number;
  setFillTransparent?: number;
  setStrokeTransparent?: number;
  shadingFill?: number;
  setTextRenderingMode: number;
  setFont: number;
  setLeading: number;
  setHScale: number;
  beginText: number;
  endText: number;
  moveText: number;
  setLeadingMoveText: number;
  setTextMatrix: number;
  nextLine: number;
  showText: number;
  showSpacedText: number;
  nextLineShowText: number;
  nextLineSetSpacingShowText: number;
  constructPath: number;
  fill: number;
  eoFill: number;
  fillStroke: number;
  eoFillStroke: number;
  closeFillStroke?: number;
  closeEOFillStroke?: number;
  clip: number;
  eoClip: number;
  paintImageXObject: number;
  paintInlineImageXObject: number;
  paintImageMaskXObject: number;
  paintImageXObjectRepeat: number;
  paintFormXObjectBegin: number;
  paintFormXObjectEnd: number;
}

/**
 * Walks a PDF page's `operatorList` to classify every painted text run's real visual
 * visibility against page bounds, active clip rects, graphics-state alpha/transparency groups,
 * dash patterns, font scale (signed X/Y axes + `Tz`), painted background fills/shadings,
 * and decoded raster image pixels.
 */
export function auditPdfPageOperatorList(
  opList: { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> },
  OPS: PdfOpsTable,
  pageViewBox: Box4,
  resolveObj?: (id: string) => unknown,
): PdfAntiIpiAudit {
  const pageBox: Box4 = [
    Math.min(pageViewBox[0], pageViewBox[2]),
    Math.min(pageViewBox[1], pageViewBox[3]),
    Math.max(pageViewBox[0], pageViewBox[2]),
    Math.max(pageViewBox[1], pageViewBox[3]),
  ];
  const pageArea = Math.max(1, (pageBox[2] - pageBox[0]) * (pageBox[3] - pageBox[1]));

  const stack: GState[] = [];
  const groupStack: Array<{ groupAlpha: number; fillAlpha: number; strokeAlpha: number }> = [];
  let groupAlpha = 1;
  let st: GState = {
    ctm: [1, 0, 0, 1, 0, 0],
    fillRgb: [...BLACK_RGBA] as Rgba,
    strokeRgb: [...BLACK_RGBA] as Rgba,
    fillShading: null,
    strokeShading: null,
    fillColorUnknown: false,
    strokeColorUnknown: false,
    fillAlpha: 1,
    strokeAlpha: 1,
    strokeDashVisible: true,
    textRenderingMode: 0,
    fontSize: 12,
    fontName: '',
    textLeading: 0,
    textHScale: 1,
    clipBox: [...pageBox] as Box4,
  };

  let textMatrix: Mat6 = [1, 0, 0, 1, 0, 0];
  let textLineMatrix: Mat6 = [1, 0, 0, 1, 0, 0];
  let pendingClip = false;
  let hasLargeImage = false;
  const surfaces: PaintedSurface[] = [];
  const runs: AuditedPdfRun[] = [];
  const byReason: Partial<Record<PdfAntiIpiReason, number>> = {};

  const totalOps = opList.fnArray.length;
  const opLimit = Math.min(totalOps, MAX_PDF_OP_LIST_LEN);
  const opListTruncated = totalOps > MAX_PDF_OP_LIST_LEN;

  const isFillOp = (op: number): boolean =>
    op === OPS.fill ||
    op === OPS.eoFill ||
    op === OPS.fillStroke ||
    op === OPS.eoFillStroke ||
    (OPS.closeFillStroke !== undefined && op === OPS.closeFillStroke) ||
    (OPS.closeEOFillStroke !== undefined && op === OPS.closeEOFillStroke);

  const recordRun = (glyphs: unknown): void => {
    if (!Array.isArray(glyphs) || glyphs.length === 0) return;
    let rawText = '';
    let advanceUnits = 0;
    for (let gi = 0; gi < glyphs.length; gi++) {
      const g = glyphs[gi];
      if (typeof g === 'number') {
        advanceUnits -= g;
      } else if (g && typeof g === 'object') {
        const go = g as { unicode?: string; width?: number; isSpace?: boolean };
        if (typeof go.unicode === 'string') rawText += go.unicode;
        else if (go.isSpace) rawText += ' ';
        if (typeof go.width === 'number' && Number.isFinite(go.width)) advanceUnits += go.width;
      }
    }
    const M = mulMat(st.ctm, textMatrix);
    const signedFs = st.fontSize; // Preserve sign for negative Tf advance & vertical orientation!
    const fs = Math.abs(signedFs); // NEVER default 0 Tf to 12!
    const scaleX = Math.hypot(M[0], M[1]);
    const scaleY = Math.hypot(M[2], M[3]);
    const effY = scaleY * fs;
    const effX = scaleX * fs * Math.abs(st.textHScale);
    const dxLocal = (advanceUnits / 1000) * signedFs * st.textHScale;
    const effW = Math.max(0, Math.abs(dxLocal) * scaleX);
    const ux = M[4];
    const uy = M[5];
    textMatrix = mulMat(textMatrix, [1, 0, 0, 1, dxLocal, 0]);

    if (!rawText.trim()) return;

    // Full 4-corner bounding box in page user-space (handles 0°/90°/180°/270° rotated & negative-Tf text accurately)
    const runWLocal = Math.abs(dxLocal) > 1e-6 ? dxLocal : signedFs * st.textHScale * 0.5;
    const c1 = applyMat(M, 0, -signedFs * 0.2);
    const c2 = applyMat(M, runWLocal, -signedFs * 0.2);
    const c3 = applyMat(M, runWLocal, signedFs * 0.9);
    const c4 = applyMat(M, 0, signedFs * 0.9);
    const runBox: Box4 = [
      Math.min(c1[0], c2[0], c3[0], c4[0]),
      Math.min(c1[1], c2[1], c3[1], c4[1]),
      Math.max(c1[0], c2[0], c3[0], c4[0]),
      Math.max(c1[1], c2[1], c3[1], c4[1]),
    ];

    const tr = st.textRenderingMode;
    let reason: PdfAntiIpiReason | undefined;

    // 1. Check micro-font / zero-scale / single-axis squash FIRST (even before Tr 3 so allowInvisibleOcr can't bypass!)
    if (effY < MIN_VISIBLE_FONT_PT || effX < MIN_VISIBLE_HSCALE_PT) {
      reason = 'micro_font';
    } else {
      // 2. Check page bounds & active clipping rect BEFORE Tr 3 (blocks 3 Tr inside 1x1 or empty clip traps!)
      const clipTarget = st.clipBox ?? pageBox;
      const clipped = intersectBox(runBox, clipTarget);
      const clipW = clipTarget[2] - clipTarget[0];
      const clipH = clipTarget[3] - clipTarget[1];
      if (!clipped || clipW < MIN_CLIP_DIM_PT || clipH < MIN_CLIP_DIM_PT) {
        reason = 'clipped_offpage';
      } else if (tr === 3 || tr === 7) {
        // 3. Invisible rendering mode (`3 Tr`) or clip-only (`7 Tr`)
        reason = 'invisible_tr3';
      } else {
        // 4. Effective transparency-group alpha, dash pattern, unknown pattern & 9-point spatial WCAG contrast audit
        const effFillAlpha = st.fillAlpha * groupAlpha * (st.fillShading ? 1 : st.fillRgb[3]);
        const effStrokeAlpha = st.strokeAlpha * groupAlpha * (st.strokeShading ? 1 : st.strokeRgb[3]);
        const usesFill = tr === 0 || tr === 2 || tr === 4 || tr === 6;
        const usesStroke = tr === 1 || tr === 2 || tr === 5 || tr === 6;
        const fillVisibleAlpha = usesFill && effFillAlpha >= MIN_VISIBLE_ALPHA && !st.fillColorUnknown;
        const strokeVisibleAlpha =
          usesStroke && effStrokeAlpha >= MIN_VISIBLE_ALPHA && st.strokeDashVisible && !st.strokeColorUnknown;
        if (!fillVisibleAlpha && !strokeVisibleAlpha) {
          reason = (usesFill && st.fillColorUnknown) || (usesStroke && st.strokeColorUnknown) ? 'low_contrast' : 'alpha_zero';
        } else {
          const grid = resolveBackgroundGrid(surfaces, runBox);
          let visiblePts = 0;
          for (let gi = 0; gi < grid.length; gi++) {
            const cell = grid[gi];
            if (cell.unknownImage) {
              visiblePts++;
              continue;
            }
            let ptCr = 0;
            if (fillVisibleAlpha) {
              const baseFill = st.fillShading
                ? evaluateShadingAt(st.fillShading, cell.px, cell.py, cell.fx)
                : st.fillRgb;
              const compFill = compositeOver([baseFill[0], baseFill[1], baseFill[2], effFillAlpha], cell.bg);
              ptCr = Math.max(ptCr, contrastRatio(compFill, cell.bg));
            }
            if (strokeVisibleAlpha) {
              const baseStroke = st.strokeShading
                ? evaluateShadingAt(st.strokeShading, cell.px, cell.py, cell.fx)
                : st.strokeRgb;
              const compStroke = compositeOver([baseStroke[0], baseStroke[1], baseStroke[2], effStrokeAlpha], cell.bg);
              ptCr = Math.max(ptCr, contrastRatio(compStroke, cell.bg));
            }
            if (ptCr >= MIN_WCAG_CONTRAST) visiblePts++;
          }
          // Require >= 2/3 majority (>= 10/15 spatial sample points) to pass contrast —
          // closes 1%-dark gradient strips and 25%-50%-dark raster image border spoofing!
          if (visiblePts < 10) {
            reason = 'low_contrast';
          }
        }
      }
    }

    if (reason) {
      byReason[reason] = (byReason[reason] ?? 0) + 1;
      runs.push({ text: rawText, box: runBox, ux, uy, uw: effW, uh: effY, visible: false, reason });
    } else {
      runs.push({ text: rawText, box: runBox, ux, uy, uw: effW, uh: effY, visible: true });
    }
  };

  for (let i = 0; i < opLimit; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];

    if (fn === OPS.save) {
      if (stack.length < 128) stack.push(cloneState(st));
    } else if (fn === OPS.restore) {
      if (stack.length > 0) st = stack.pop()!;
      pendingClip = false;
    } else if (fn === OPS.transform) {
      const m = parseMat6(args);
      if (m) st.ctm = mulMat(st.ctm, m);
    } else if (OPS.beginGroup !== undefined && fn === OPS.beginGroup) {
      // ISO 32000-1 §11.4.5: outer `ca` composites the entire transparency group onto its backdrop;
      // inside the offscreen group buffer, local `ca`/`CA` reset to 1 so opacity is never double-squared!
      if (groupStack.length < 64) {
        groupStack.push({ groupAlpha, fillAlpha: st.fillAlpha, strokeAlpha: st.strokeAlpha });
      }
      groupAlpha = Math.max(0, Math.min(1, groupAlpha * st.fillAlpha));
      st.fillAlpha = 1;
      st.strokeAlpha = 1;
    } else if (OPS.endGroup !== undefined && fn === OPS.endGroup) {
      const prevGrp = groupStack.pop();
      if (prevGrp) {
        groupAlpha = prevGrp.groupAlpha;
        st.fillAlpha = prevGrp.fillAlpha;
        st.strokeAlpha = prevGrp.strokeAlpha;
      }
    } else if (OPS.setDash !== undefined && fn === OPS.setDash) {
      const dashArr =
        Array.isArray(args) && Array.isArray(args[0])
          ? (args[0] as unknown[]).map(Number).filter((n) => Number.isFinite(n) && n >= 0)
          : [];
      if (dashArr.length === 0) {
        st.strokeDashVisible = true;
      } else {
        const eff = dashArr.length % 2 === 1 ? [...dashArr, ...dashArr] : dashArr;
        let onSum = 0;
        let totalSum = 0;
        for (let di = 0; di < eff.length; di++) {
          totalSum += eff[di];
          if (di % 2 === 0) onSum += eff[di];
        }
        st.strokeDashVisible = !(totalSum > 0 && (onSum <= 0.05 || (onSum < 0.5 && onSum / totalSum < 0.01)));
      }
    } else if (fn === OPS.paintFormXObjectBegin) {
      if (stack.length < 128) stack.push(cloneState(st));
      if (Array.isArray(args)) {
        const m = parseMat6(args[0]);
        if (m) st.ctm = mulMat(st.ctm, m);
        const bbox = parseMinMaxBox(args[1]);
        if (bbox) {
          const tb = transformBox(st.ctm, bbox);
          st.clipBox = st.clipBox ? intersectBox(st.clipBox, tb) ?? [0, 0, 0, 0] : tb;
        }
      }
    } else if (fn === OPS.paintFormXObjectEnd) {
      if (stack.length > 0) st = stack.pop()!;
      pendingClip = false;
    } else if (
      fn === OPS.setFillRGBColor ||
      fn === OPS.setFillGray ||
      (OPS.setFillColor !== undefined && fn === OPS.setFillColor)
    ) {
      const c = parsePdfColorArg(args);
      if (c) {
        st.fillRgb = c;
        st.fillShading = null;
        st.fillColorUnknown = false;
      }
    } else if (
      fn === OPS.setStrokeRGBColor ||
      fn === OPS.setStrokeGray ||
      (OPS.setStrokeColor !== undefined && fn === OPS.setStrokeColor)
    ) {
      const c = parsePdfColorArg(args);
      if (c) {
        st.strokeRgb = c;
        st.strokeShading = null;
        st.strokeColorUnknown = false;
      }
    } else if (fn === OPS.setFillCMYKColor && Array.isArray(args) && args.length >= 4) {
      const [c, m, y, k] = args.map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
      st.fillRgb = [
        Math.round(255 * (1 - c) * (1 - k)),
        Math.round(255 * (1 - m) * (1 - k)),
        Math.round(255 * (1 - y) * (1 - k)),
        1,
      ];
      st.fillShading = null;
      st.fillColorUnknown = false;
    } else if (fn === OPS.setStrokeCMYKColor && Array.isArray(args) && args.length >= 4) {
      const [c, m, y, k] = args.map((v) => Math.max(0, Math.min(1, Number(v) || 0)));
      st.strokeRgb = [
        Math.round(255 * (1 - c) * (1 - k)),
        Math.round(255 * (1 - m) * (1 - k)),
        Math.round(255 * (1 - y) * (1 - k)),
        1,
      ];
      st.strokeShading = null;
      st.strokeColorUnknown = false;
    } else if (OPS.setFillTransparent !== undefined && fn === OPS.setFillTransparent) {
      st.fillRgb = [0, 0, 0, 0];
      st.fillShading = null;
      st.fillColorUnknown = false;
    } else if (OPS.setStrokeTransparent !== undefined && fn === OPS.setStrokeTransparent) {
      st.strokeRgb = [0, 0, 0, 0];
      st.strokeShading = null;
      st.strokeColorUnknown = false;
    } else if (OPS.setFillColorN !== undefined && fn === OPS.setFillColorN) {
      const patId =
        Array.isArray(args) && typeof args[1] === 'string'
          ? args[1]
          : Array.isArray(args) && typeof args[0] === 'string'
            ? args[0]
            : null;
      const patMat = Array.isArray(args) ? parseMat6(args[2]) : null;
      const shading = patId && resolveObj ? parseShadingIR(resolveObj(patId), patMat) : null;
      if (shading) {
        st.fillShading = shading;
        st.fillColorUnknown = false;
      } else {
        st.fillShading = null;
        st.fillColorUnknown = true;
      }
    } else if (OPS.setStrokeColorN !== undefined && fn === OPS.setStrokeColorN) {
      const patId =
        Array.isArray(args) && typeof args[1] === 'string'
          ? args[1]
          : Array.isArray(args) && typeof args[0] === 'string'
            ? args[0]
            : null;
      const patMat = Array.isArray(args) ? parseMat6(args[2]) : null;
      const shading = patId && resolveObj ? parseShadingIR(resolveObj(patId), patMat) : null;
      if (shading) {
        st.strokeShading = shading;
        st.strokeColorUnknown = false;
      } else {
        st.strokeShading = null;
        st.strokeColorUnknown = true;
      }
    } else if (OPS.shadingFill !== undefined && fn === OPS.shadingFill) {
      const effFillAlpha = st.fillAlpha * groupAlpha;
      const shId = Array.isArray(args) && typeof args[0] === 'string' ? args[0] : null;
      const shading = shId && resolveObj ? parseShadingIR(resolveObj(shId), st.ctm) : null;
      if (shading && effFillAlpha >= 0.05) {
        const effBox = st.clipBox ?? pageBox;
        if (effBox[2] - effBox[0] >= 2 && effBox[3] - effBox[1] >= 2) {
          pushSurface(surfaces, { box: effBox, kind: 'shading', shading, alpha: effFillAlpha });
        }
      }
    } else if (fn === OPS.setGState && Array.isArray(args) && Array.isArray(args[0])) {
      for (const pair of args[0] as unknown[]) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const [k, v] = pair;
        if (k === 'ca' && typeof v === 'number' && Number.isFinite(v)) st.fillAlpha = Math.max(0, Math.min(1, v));
        else if (k === 'CA' && typeof v === 'number' && Number.isFinite(v)) st.strokeAlpha = Math.max(0, Math.min(1, v));
        else if (k === 'Font' && Array.isArray(v) && typeof v[1] === 'number') st.fontSize = v[1];
      }
    } else if (fn === OPS.setTextRenderingMode && Array.isArray(args) && typeof args[0] === 'number') {
      st.textRenderingMode = args[0];
    } else if (fn === OPS.setFont && Array.isArray(args)) {
      if (typeof args[0] === 'string') st.fontName = args[0];
      if (typeof args[1] === 'number' && Number.isFinite(args[1])) st.fontSize = args[1];
    } else if (fn === OPS.setLeading && Array.isArray(args) && typeof args[0] === 'number') {
      st.textLeading = args[0];
    } else if (fn === OPS.setHScale && Array.isArray(args) && typeof args[0] === 'number') {
      st.textHScale = args[0] / 100;
    } else if (fn === OPS.beginText) {
      textMatrix = [1, 0, 0, 1, 0, 0];
      textLineMatrix = [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.endText) {
      textMatrix = [1, 0, 0, 1, 0, 0];
      textLineMatrix = [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.setTextMatrix) {
      const m = parseMat6(Array.isArray(args) && args.length === 1 ? args[0] : args);
      if (m) {
        textMatrix = m;
        textLineMatrix = [...m] as Mat6;
      }
    } else if (fn === OPS.moveText && Array.isArray(args) && args.length >= 2) {
      textLineMatrix = mulMat(textLineMatrix, [1, 0, 0, 1, Number(args[0]) || 0, Number(args[1]) || 0]);
      textMatrix = [...textLineMatrix] as Mat6;
    } else if (fn === OPS.setLeadingMoveText && Array.isArray(args) && args.length >= 2) {
      const ty = Number(args[1]) || 0;
      st.textLeading = -ty;
      textLineMatrix = mulMat(textLineMatrix, [1, 0, 0, 1, Number(args[0]) || 0, ty]);
      textMatrix = [...textLineMatrix] as Mat6;
    } else if (fn === OPS.nextLine) {
      textLineMatrix = mulMat(textLineMatrix, [1, 0, 0, 1, 0, -st.textLeading]);
      textMatrix = [...textLineMatrix] as Mat6;
    } else if (fn === OPS.clip || fn === OPS.eoClip) {
      pendingClip = true;
    } else if (fn === OPS.constructPath && Array.isArray(args)) {
      const subOp = typeof args[0] === 'number' ? args[0] : -1;
      const rawBox = parseMinMaxBox(args[2]);
      if (rawBox) {
        const box = transformBox(st.ctm, rawBox);
        if (pendingClip) {
          st.clipBox = st.clipBox ? intersectBox(st.clipBox, box) ?? [0, 0, 0, 0] : box;
          pendingClip = false;
        }
        const effFillAlpha = st.fillAlpha * groupAlpha;
        if (isFillOp(subOp) && effFillAlpha >= 0.05) {
          const effBox = st.clipBox ? intersectBox(box, st.clipBox) : box;
          if (effBox && effBox[2] - effBox[0] >= 2 && effBox[3] - effBox[1] >= 2) {
            if (st.fillShading) {
              pushSurface(surfaces, {
                box: effBox,
                kind: 'shading',
                shading: st.fillShading,
                alpha: effFillAlpha,
              });
            } else if (!st.fillColorUnknown && st.fillRgb[3] > 0) {
              pushSurface(surfaces, {
                box: effBox,
                kind: 'fill',
                rgba: [st.fillRgb[0], st.fillRgb[1], st.fillRgb[2], effFillAlpha * st.fillRgb[3]],
              });
            }
          }
        }
      } else {
        // Empty clipping path (`W n` with no path geometry) clips EVERYTHING out fail-closed!
        if (pendingClip) {
          st.clipBox = [0, 0, 0, 0];
          pendingClip = false;
        }
      }
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageXObjectRepeat
    ) {
      // Only treat genuinely visible raster images (`effFillAlpha >= MIN_VISIBLE_ALPHA`) as image surfaces,
      // and bind decoded pixel buffers from `page.objs` / inline image args for real contrast sampling!
      const effFillAlpha = st.fillAlpha * groupAlpha;
      if (effFillAlpha >= MIN_VISIBLE_ALPHA) {
        const imgBox = transformBox(st.ctm, [0, 0, 1, 1]);
        const effBox = intersectBox(imgBox, st.clipBox ?? pageBox);
        if (effBox) {
          const area = (effBox[2] - effBox[0]) * (effBox[3] - effBox[1]);
          if (area >= pageArea * 0.45) hasLargeImage = true;
          let imgData: DecodedPdfImage | null = null;
          if (fn === OPS.paintInlineImageXObject && Array.isArray(args)) {
            imgData = extractDecodedImage(args[0]);
          } else if (Array.isArray(args) && typeof args[0] === 'string' && resolveObj) {
            imgData = extractDecodedImage(resolveObj(args[0]));
          }
          pushSurface(surfaces, {
            box: effBox,
            kind: 'image',
            alpha: effFillAlpha,
            imgData,
            invCtm: imgData ? invertMat6(st.ctm) : null,
          });
        }
      }
    } else if (fn === OPS.paintImageMaskXObject) {
      // 1-bit stencil mask is painted in `st.fillRgb`, not an arbitrary photo background
      const effFillAlpha = st.fillAlpha * groupAlpha;
      if (effFillAlpha >= 0.05 && !st.fillColorUnknown && st.fillRgb[3] > 0) {
        const imgBox = transformBox(st.ctm, [0, 0, 1, 1]);
        const effBox = intersectBox(imgBox, st.clipBox ?? pageBox);
        if (effBox && effBox[2] - effBox[0] >= 2 && effBox[3] - effBox[1] >= 2) {
          pushSurface(surfaces, {
            box: effBox,
            kind: 'fill',
            rgba: [st.fillRgb[0], st.fillRgb[1], st.fillRgb[2], effFillAlpha * st.fillRgb[3]],
          });
        }
      }
    } else if (fn === OPS.showText || fn === OPS.showSpacedText) {
      if (Array.isArray(args)) recordRun(args[0]);
    } else if (fn === OPS.nextLineShowText) {
      textLineMatrix = mulMat(textLineMatrix, [1, 0, 0, 1, 0, -st.textLeading]);
      textMatrix = [...textLineMatrix] as Mat6;
      if (Array.isArray(args)) recordRun(args[0]);
    } else if (fn === OPS.nextLineSetSpacingShowText) {
      textLineMatrix = mulMat(textLineMatrix, [1, 0, 0, 1, 0, -st.textLeading]);
      textMatrix = [...textLineMatrix] as Mat6;
      if (Array.isArray(args)) recordRun(args[2] ?? args[0]);
    }
  }

  let keptRuns = 0;
  let filteredRuns = 0;
  for (const r of runs) {
    if (r.visible) keptRuns++;
    else filteredRuns++;
  }

  return {
    runs,
    stats: {
      totalRuns: runs.length,
      keptRuns,
      filteredRuns,
      byReason,
      hasLargeImage,
      suppressedInvisibleOcr: hasLargeImage && keptRuns === 0 ? (byReason.invisible_tr3 ?? 0) : 0,
      unicodeStripped: 0,
      opListTruncated,
    },
  };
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
  const allowOcrBypass = Boolean(opts.allowInvisibleOcr) && audit.stats.hasLargeImage && audit.stats.keptRuns === 0;

  // Fail-closed: if the page's operator list produced ZERO visible runs (including op-list padding bombs
  // or pages containing exclusively hidden text), admit ZERO items from `getTextContent()`.
  const visibleRuns = audit.runs.filter((r) => r.visible || (allowOcrBypass && r.reason === 'invisible_tr3'));
  if (visibleRuns.length === 0) {
    return { items: [], stats };
  }

  const visibleNorms = visibleRuns.map((r) => normAuditText(r.text));
  const items: PdfPositionedItem[] = [];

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
    let exactRunMatch = false;
    let combinedVisible = '';
    for (let vi = 0; vi < visibleRuns.length; vi++) {
      if (!boxesOverlap(visibleRuns[vi].box, itemUserBox, tol)) continue;
      const vn = visibleNorms[vi];
      if (!vn) continue;
      if (vn.includes(normClean)) {
        exactRunMatch = true;
        break;
      }
      combinedVisible += vn;
    }
    if (!exactRunMatch && !combinedVisible.includes(normClean)) {
      continue;
    }

    // Transform bottom-left PDF user coordinates into top-left viewport coordinates
    const c1 = convertToViewportPoint(ux, uy);
    const c2 = convertToViewportPoint(ux + bx, uy + by);
    const c3 = convertToViewportPoint(ux + ax, uy + ay);
    const c4 = convertToViewportPoint(ux + bx + ax, uy + by + ay);
    const vx = Math.min(c1[0], c2[0], c3[0], c4[0]);
    const vy = Math.min(c1[1], c2[1], c3[1], c4[1]);
    const vx2 = Math.max(c1[0], c2[0], c3[0], c4[0]);
    const vy2 = Math.max(c1[1], c2[1], c3[1], c4[1]);
    const vw = vx2 - vx;
    const vh = vy2 - vy;

    if (vx + vw < -2 || vx > viewportW + 2 || vy + vh < -2 || vy > viewportH + 2) {
      continue;
    }

    const fontFamily = it.fontName ? styles?.[it.fontName]?.fontFamily ?? '' : '';
    const bold = /bold|black|heavy|semibold|demibold/i.test(`${it.fontName ?? ''} ${fontFamily}`);

    items.push({
      str: clean,
      x: Math.max(0, vx),
      y: Math.max(0, vy),
      w: vw,
      // Use true font height `uh` (NOT rotated bbox height `vy2 - vy`, which turns vertical margin stamps into fake H1s!)
      h: uh,
      ...(bold ? { bold: true } : {}),
    });
  }

  return { items, stats };
}
