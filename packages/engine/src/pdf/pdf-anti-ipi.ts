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
import { contrastRatio } from '../retina/physics/css-optics';
import { CoverTracker, type CoverGlyph } from './pdf-cover';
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
  meshOutline,
  parseShadingIR,
  pushSurface,
  resolveBackgroundGrid,
  softMaskAt,
  type SoftMask,
  transformBox,
  type Box4,
  type DecodedPdfImage,
  type Mat6,
  type PaintedSurface,
  type ParsedPdfShading,
  type PatternTile,
} from './pdf-graphics';
import { insideShape, isUprightRect, paintOver, type PaintShape } from './pdf-shapes';
import type { PdfAntiIpiReason, PdfAntiIpiStats } from './types';
import type { AuditedPdfRun, PdfAntiIpiAudit } from './pdf-filter';
export {
  filterAndNormalizePdfItems,
  type AuditedPdfRun,
  type PdfAntiIpiAudit,
  type RawPdfTextItem,
} from './pdf-filter';

export const MAX_PDF_OP_LIST_LEN = 250_000;
const MIN_VISIBLE_FONT_PT = 3.0;
const MIN_VISIBLE_HSCALE_PT = 1.5;
const MIN_VISIBLE_ALPHA = 0.08;
const MIN_WCAG_CONTRAST = 1.35;
const MIN_CLIP_DIM_PT = 1.5;

interface GState {
  ctm: Mat6;
  /** Space of the patterns: the page, or the form being drawn. */
  base: Mat6;
  /** Tiling pattern of the fill colour. */
  fillTile: PatternTile | null;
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
  /** Clips that are not upright rectangles. */
  clipShapes: readonly PaintShape[];
  charSpacing: number;
  wordSpacing: number;
  textRise: number;
  lineWidth: number;
  lineCap: number;
  lineJoin: number;
  miterLimit: number;
  dash: readonly number[] | null;
  dashPhase: number;
  blend: string;
  softMask: SoftMask | null;
}

function cloneState(s: GState): GState {
  return {
    ctm: [...s.ctm] as Mat6,
    base: s.base,
    fillTile: s.fillTile,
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
    clipShapes: s.clipShapes,
    charSpacing: s.charSpacing,
    wordSpacing: s.wordSpacing,
    textRise: s.textRise,
    lineWidth: s.lineWidth,
    lineCap: s.lineCap,
    lineJoin: s.lineJoin,
    miterLimit: s.miterLimit,
    dash: s.dash,
    dashPhase: s.dashPhase,
    blend: s.blend,
    softMask: s.softMask,
  };
}

export interface PdfOpsTable {
  save: number;
  restore: number;
  transform: number;
  setGState: number;
  setDash?: number;
  setLineJoin?: number;
  setMiterLimit?: number;
  setLineWidth?: number;
  setLineCap?: number;
  setCharSpacing?: number;
  setWordSpacing?: number;
  setTextRise?: number;
  stroke?: number;
  closeStroke?: number;
  rawFillPath?: number;
  beginMarkedContent?: number;
  beginMarkedContentProps?: number;
  endMarkedContent?: number;
  beginAnnotation?: number;
  endAnnotation?: number;
  paintSolidColorImageMask?: number;
  paintImageMaskXObjectGroup?: number;
  paintImageMaskXObjectRepeat?: number;
  paintInlineImageXObjectGroup?: number;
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
  opts: {
    /** Whether an optional content group (a layer) is switched on. */
    isLayerVisible?: (group: unknown) => boolean;
    /** Highlight annotations: viewers multiply them with the text below. */
    highlightIds?: ReadonlySet<string>;
    /** Set when the operations draw one tile of a pattern: its paints go to `paints`. */
    tile?: { paints: SoftMask; color: Rgba | null; depth: number };
  } = {},
): PdfAntiIpiAudit {
  const pageBox: Box4 = [
    Math.min(pageViewBox[0], pageViewBox[2]),
    Math.min(pageViewBox[1], pageViewBox[3]),
    Math.max(pageViewBox[0], pageViewBox[2]),
    Math.max(pageViewBox[1], pageViewBox[3]),
  ];
  const pageArea = Math.max(1, (pageBox[2] - pageBox[0]) * (pageBox[3] - pageBox[1]));

  const stack: GState[] = [];
  const groupStack: Array<{
    groupAlpha: number; groupBlend: string; groupMasks: readonly SoftMask[]; capture: SoftMask | null; st: GState;
  }> = [];
  let groupAlpha = 1;
  let groupBlend = 'source-over';
  let groupMasks: readonly SoftMask[] = [];
  /** Set while the operations draw a soft mask instead of the page. */
  let capture: SoftMask | null = opts.tile?.paints ?? null;
  let readyMask: SoftMask | null = null;
  let annotationBlend: string | null = null;
  const layers: boolean[] = [];
  let layerVisible = true;
  const initialState = (): GState => ({
    ctm: [1, 0, 0, 1, 0, 0],
    base: [1, 0, 0, 1, 0, 0],
    fillTile: null,
    fillRgb: [...(opts.tile?.color ?? BLACK_RGBA)] as Rgba,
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
    clipShapes: [],
    charSpacing: 0,
    wordSpacing: 0,
    textRise: 0,
    lineWidth: 1,
    lineCap: 0,
    lineJoin: 0,
    miterLimit: 10,
    dash: null,
    dashPhase: 0,
    blend: 'source-over',
    softMask: null,
  });
  let st = initialState();
  const tiles = new Map<object, SoftMask>();

  let textMatrix: Mat6 = [1, 0, 0, 1, 0, 0];
  let textLineMatrix: Mat6 = [1, 0, 0, 1, 0, 0];
  let pendingClip: false | 'nonzero' | 'evenodd' = false;
  let textClip: Box4[] = [];
  let hasLargeImage = false;
  let drawings = 0;
  const surfaces: PaintedSurface[] = [];
  const runs: AuditedPdfRun[] = [];
  const byReason: Partial<Record<PdfAntiIpiReason, number>> = {};
  const covers = new CoverTracker(pageBox, MIN_WCAG_CONTRAST);
  const trackedGlyphs = new Map<number, CoverGlyph[]>();

  /** Paints a surface on the page: a background for later text, a cover for earlier text. */
  const paint = (surface: PaintedSurface, coverOnly = false): void => {
    if (!layerVisible) return;
    const blend = st.blend !== 'source-over' ? st.blend : groupBlend !== 'source-over' ? groupBlend : annotationBlend;
    const masks = st.softMask ? [...groupMasks, st.softMask] : groupMasks;
    const s: PaintedSurface = {
      ...surface,
      ...(st.clipShapes.length || surface.shapes ? { shapes: [...(surface.shapes ?? []), ...st.clipShapes] } : {}),
      ...(masks.length ? { masks } : {}),
      ...(blend ? { blend } : {}),
    };
    if (capture) {
      if (capture.surfaces.length < 512) capture.surfaces.push(s);
      else capture.unknown = true;
      return;
    }
    covers.paint(s);
    if (s.rgba ? contrastRatio(paintOver(s.rgba, [255, 255, 255, 1]), [255, 255, 255, 1]) >= 1.2 : !coverOnly) drawings++;
    if (!coverOnly && s.box[2] - s.box[0] >= 2 && s.box[3] - s.box[1] >= 2) pushSurface(surfaces, s);
  };

  const setDash = (args: unknown): void => {
    const [list, phase] = Array.isArray(args) ? args : [];
    const dash = Array.isArray(list) ? list.map(Number).filter((n) => Number.isFinite(n) && n >= 0) : [];
    const even = dash.length % 2 === 1 ? [...dash, ...dash] : dash;
    const total = even.reduce((x, y) => x + y, 0);
    const on = even.reduce((x, y, k) => (k % 2 ? x : x + y), 0);
    st.strokeDashVisible = !(total > 0 && (on <= 0.05 || (on < 0.5 && on / total < 0.01)));
    // An endless pattern is read as a full line.
    st.dash = total > 0 && even.length <= 64 ? even : null;
    st.dashPhase = Number(phase) || 0;
  };

  /** Paints an image or a stencil on the unit square of `ctm`. */
  const paintImage = (ctm: Mat6, raw: unknown, stencil: boolean, crop?: DecodedPdfImage['crop']): void => {
    const alpha = st.fillAlpha * groupAlpha;
    if (alpha < (stencil ? 0.05 : MIN_VISIBLE_ALPHA)) return;
    const effBox = intersectBox(transformBox(ctm, [0, 0, 1, 1]), st.clipBox ?? pageBox);
    if (!effBox) return;
    const img = extractDecodedImage(raw);
    const imgData = img ? { ...img, ...(stencil ? { mask: true } : {}), ...(crop ? { crop } : {}) } : null;
    const invCtm = imgData ? invertMat6(ctm) : null;
    if (!stencil) {
      if ((effBox[2] - effBox[0]) * (effBox[3] - effBox[1]) >= pageArea * 0.45 && layerVisible && !capture) hasLargeImage = true;
      paint({ box: effBox, kind: 'image', alpha, imgData, invCtm });
      return;
    }
    if (st.fillRgb[3] <= 0 && !st.fillColorUnknown) return;
    const rgba: Rgba = [st.fillRgb[0], st.fillRgb[1], st.fillRgb[2], alpha * st.fillRgb[3]];
    const flat = !st.fillColorUnknown && !st.fillShading;
    if (imgData) paint({ box: effBox, kind: 'image', alpha, imgData, invCtm, ...(flat ? { rgba } : {}) }, !flat);
    else {
      paint({ box: effBox, kind: 'image', alpha }, true);
      if (flat && layerVisible && !capture && effBox[2] - effBox[0] >= 2 && effBox[3] - effBox[1] >= 2) {
        pushSurface(surfaces, { box: effBox, kind: 'fill', rgba });
      }
    }
  };
  /** What a tiling pattern paints. PDF.js gives `['TilingPattern', color, operations, matrix, bbox, xstep, ystep]`. */
  const tileOf = (args: unknown): PatternTile | null => {
    if (!Array.isArray(args) || args[0] !== 'TilingPattern') return null;
    const ops = args[2] as { fnArray?: ArrayLike<number>; argsArray?: ArrayLike<unknown> } | null;
    const matrix = parseMat6(args[3]);
    const box = parseMinMaxBox(args[4]);
    const [stepX, stepY] = [Math.abs(Number(args[5])), Math.abs(Number(args[6]))];
    const inv = matrix && invertMat6(mulMat(st.base, matrix));
    const depth = (opts.tile?.depth ?? 0) + 1;
    if (!ops?.fnArray || !ops.argsArray || !box || !inv || !(stepX > 0) || !(stepY > 0) || depth > 3) return null;
    let paints = tiles.get(ops);
    if (!paints) {
      paints = { surfaces: [], luminosity: false, backdrop: 0, unknown: false };
      const color = args[1] == null ? null : parsePdfColorArg(Array.isArray(args[1]) ? args[1] : ArrayBuffer.isView(args[1]) ? Array.from(args[1] as Uint8Array) : [args[1]]);
      auditPdfPageOperatorList({ fnArray: ops.fnArray, argsArray: ops.argsArray }, OPS, box, resolveObj, { ...opts, tile: { paints, color, depth } });
      if (ops.fnArray.length > MAX_PDF_OP_LIST_LEN) paints.unknown = true;
      // The same pattern in another colour is another tile.
      if (!color) tiles.set(ops, paints);
    }
    return { paints, inv, box, stepX, stepY };
  };
  const objectOf = (ref: unknown): unknown => (typeof ref === 'string' ? resolveObj?.(ref) : ref);
  /** PDF.js stores the bits of a stencil in the object or behind an id. */
  const stencilOf = (ref: unknown): unknown => {
    const o = objectOf(ref) as { data?: unknown; width?: unknown; height?: unknown } | null | undefined;
    if (!o || typeof o.data !== 'string') return o;
    const inner = resolveObj?.(o.data) as { data?: unknown } | null | undefined;
    return { width: o.width, height: o.height, data: ArrayBuffer.isView(inner) ? inner : inner?.data };
  };

  const totalOps = opList.fnArray.length;
  const opLimit = Math.min(totalOps, MAX_PDF_OP_LIST_LEN);
  const opListTruncated = totalOps > MAX_PDF_OP_LIST_LEN;

  const isFillOp = (op: number): boolean =>
    op === OPS.fill ||
    op === OPS.eoFill ||
    op === OPS.fillStroke ||
    op === OPS.eoFillStroke ||
    op === OPS.closeFillStroke ||
    op === OPS.closeEOFillStroke ||
    op === OPS.rawFillPath;

  const recordRun = (glyphs: unknown): void => {
    if (!Array.isArray(glyphs) || glyphs.length === 0) return;
    let rawText = '';
    // Advance of each glyph along the baseline, in text space.
    let advance = 0;
    const cells: { text: string; from: number; to: number }[] = [];
    const font = st.fontName ? (resolveObj?.(st.fontName) as { fontMatrix?: number[] } | undefined) : undefined;
    const unit = Math.abs(Number(font?.fontMatrix?.[0])) || 0.001;
    for (let gi = 0; gi < glyphs.length; gi++) {
      const g = glyphs[gi];
      if (typeof g === 'number') {
        advance -= (g / 1000) * st.fontSize;
      } else if (g && typeof g === 'object') {
        const go = g as { unicode?: string; width?: number; isSpace?: boolean };
        const text = typeof go.unicode === 'string' ? go.unicode : go.isSpace ? ' ' : '';
        rawText += text;
        const ink = typeof go.width === 'number' && Number.isFinite(go.width) ? go.width * unit * st.fontSize : 0;
        cells.push({ text, from: advance, to: advance + ink });
        advance += ink + st.charSpacing + (go.isSpace ? st.wordSpacing : 0);
      }
    }
    const M = mulMat(mulMat(st.ctm, textMatrix), [1, 0, 0, 1, 0, st.textRise]);
    const signedFs = st.fontSize; // Preserve sign for negative Tf advance & vertical orientation!
    const fs = Math.abs(signedFs); // NEVER default 0 Tf to 12!
    const scaleX = Math.hypot(M[0], M[1]);
    const scaleY = Math.hypot(M[2], M[3]);
    const effY = scaleY * fs;
    const effX = scaleX * fs * Math.abs(st.textHScale);
    const dxLocal = advance * st.textHScale;
    const effW = Math.max(0, Math.abs(dxLocal) * scaleX);
    const ux = M[4];
    const uy = M[5];
    textMatrix = mulMat(textMatrix, [1, 0, 0, 1, dxLocal, 0]);

    if (!rawText.trim() || capture) return;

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
    let colors: { fg: Rgba[]; bg: Rgba[] } | undefined;
    if (tr >= 4) textClip.push(runBox);

    // 1. Check micro-font / zero-scale / single-axis squash FIRST (even before Tr 3 so allowInvisibleOcr can't bypass!)
    if (!layerVisible) {
      reason = 'layer_off';
    } else if (effY < MIN_VISIBLE_FONT_PT || effX < MIN_VISIBLE_HSCALE_PT) {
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
          const masks = st.softMask ? [...groupMasks, st.softMask] : groupMasks;
          colors = { fg: [], bg: [] };
          let visiblePts = 0;
          for (const cell of grid) {
            let fg: Rgba = cell.bg;
            let ptCr = 0;
            const veil = masks.reduce((a, mask) => a * softMaskAt(mask, cell.px, cell.py), 1);
            const ink = (shading: ParsedPdfShading | null, flat: Rgba, alpha: number): void => {
              const base = shading ? evaluateShadingAt(shading, cell.px, cell.py, cell.fx) : flat;
              const color = paintOver([base[0], base[1], base[2], alpha * veil * (shading ? base[3] : 1)], cell.bg);
              const cr = contrastRatio(color, cell.bg);
              if (cr > ptCr) {
                ptCr = cr;
                fg = color;
              }
            };
            if (fillVisibleAlpha) ink(st.fillShading, st.fillRgb, effFillAlpha);
            if (strokeVisibleAlpha) ink(st.strokeShading, st.strokeRgb, effStrokeAlpha);
            if (cell.unknownImage) {
              // Unknown picture below: assume the best contrast for the text.
              const light = contrastRatio(fg, [255, 255, 255, 1]) > contrastRatio(fg, [0, 0, 0, 1]);
              colors.bg.push(light ? [255, 255, 255, 1] : [0, 0, 0, 1]);
              visiblePts++;
            } else {
              colors.bg.push(cell.bg);
              if (ptCr >= MIN_WCAG_CONTRAST) visiblePts++;
            }
            colors.fg.push(fg);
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
      const id = runs.length;
      runs.push({ text: rawText, box: runBox, ux, uy, uw: effW, uh: effY, visible: true });
      if (colors) {
        // A bar of full blocks or squares is a cover, not a text.
        if (/^[\u2588\u25A0\u25AA\u25AE\u25FC\u25FE\u2B1B\s]+$/u.test(rawText)) {
          paint({ box: runBox, kind: 'fill', rgba: [colors.fg[7][0], colors.fg[7][1], colors.fg[7][2], 1] }, true);
        }
        const glyphs = cells.filter((c) => c.text).map(({ text, from, to }): CoverGlyph => {
          const x0 = from * st.textHScale;
          const x1 = (to > from ? to : from + signedFs * 0.3) * st.textHScale;
          const points: number[] = [];
          for (const fy of [0.08, 0.27, 0.46]) {
            for (const fx of [0.2, 0.5, 0.8]) points.push(...applyMat(M, x0 + (x1 - x0) * fx, signedFs * fy));
          }
          const [x, y] = applyMat(M, x0, 0);
          return { text, points, x, y, w: Math.abs(x1 - x0) * scaleX };
        });
        covers.track(id, runBox, glyphs, colors.fg, colors.bg);
        trackedGlyphs.set(id, glyphs);
        const { clipShapes, clipBox } = st;
        if (clipShapes.length || (clipBox && (clipBox[0] > runBox[0] || clipBox[1] > runBox[1] || clipBox[2] < runBox[2] || clipBox[3] < runBox[3]))) {
          covers.clip(id, (x, y) => (!clipBox || (x >= clipBox[0] && x <= clipBox[2] && y >= clipBox[1] && y <= clipBox[3])) &&
            clipShapes.every((shape) => insideShape(shape, x, y)));
        }
      }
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
      const group = (Array.isArray(args) ? args[0] : null) as {
        bbox?: unknown; matrix?: unknown; smask?: { subtype?: unknown; backdrop?: ArrayLike<number> | null } | null;
      } | null;
      if (groupStack.length < 64) groupStack.push({ groupAlpha, groupBlend, groupMasks, capture, st: cloneState(st) });
      if (group?.smask) {
        const b = group.smask.backdrop;
        capture = {
          surfaces: [],
          luminosity: group.smask.subtype !== 'Alpha',
          backdrop: b && b.length >= 3 ? 0.3 * b[0] + 0.59 * b[1] + 0.11 * b[2] : 0,
          unknown: false,
        };
        groupAlpha = 1;
        groupBlend = 'source-over';
        groupMasks = [];
      } else {
        groupAlpha = Math.max(0, Math.min(1, groupAlpha * st.fillAlpha));
        if (st.blend !== 'source-over') groupBlend = st.blend;
        if (st.softMask) groupMasks = [...groupMasks, st.softMask];
      }
      st.fillAlpha = 1;
      st.strokeAlpha = 1;
      st.blend = 'source-over';
      st.softMask = null;
      const bbox = parseMinMaxBox(group?.bbox);
      if (bbox) {
        const m = parseMat6(group?.matrix);
        const tb = transformBox(m ? mulMat(st.ctm, m) : st.ctm, bbox);
        st.clipBox = st.clipBox ? intersectBox(st.clipBox, tb) ?? [0, 0, 0, 0] : tb;
      }
    } else if (OPS.endGroup !== undefined && fn === OPS.endGroup) {
      const prevGrp = groupStack.pop();
      if (prevGrp) {
        if (capture && capture !== prevGrp.capture) readyMask = capture;
        ({ groupAlpha, groupBlend, groupMasks, capture, st } = prevGrp);
      }
    } else if (fn === OPS.beginMarkedContent || fn === OPS.beginMarkedContentProps) {
      const layer = Array.isArray(args) && args[0] === 'OC' ? opts.isLayerVisible?.(args[1]) ?? true : true;
      layers.push(layer);
      layerVisible &&= layer;
    } else if (fn === OPS.endMarkedContent) {
      layers.pop();
      layerVisible = !layers.includes(false);
    } else if (fn === OPS.beginAnnotation && Array.isArray(args)) {
      // An annotation is drawn over the finished page, from a fresh state.
      stack.length = 0;
      groupStack.length = 0;
      groupAlpha = 1;
      groupBlend = 'source-over';
      groupMasks = [];
      capture = null;
      st = initialState();
      const rect = parseMinMaxBox(args[1]);
      if (rect) st.clipBox = intersectBox(pageBox, rect) ?? [0, 0, 0, 0];
      for (const m of [parseMat6(args[2]), parseMat6(args[3])]) if (m) st.ctm = mulMat(st.ctm, m);
      annotationBlend = opts.highlightIds?.has(String(args[0])) ? 'multiply' : null;
    } else if (fn === OPS.endAnnotation) {
      stack.length = 0;
      st = initialState();
      annotationBlend = null;
    } else if (fn === OPS.setLineWidth && Array.isArray(args)) {
      st.lineWidth = Math.abs(Number(args[0])) || 0;
    } else if (OPS.setLineCap !== undefined && fn === OPS.setLineCap && Array.isArray(args)) {
      st.lineCap = Number(args[0]) || 0;
    } else if (OPS.setLineJoin !== undefined && fn === OPS.setLineJoin && Array.isArray(args)) {
      st.lineJoin = Number(args[0]) || 0;
    } else if (OPS.setMiterLimit !== undefined && fn === OPS.setMiterLimit && Array.isArray(args)) {
      st.miterLimit = Number(args[0]) || 10;
    } else if (fn === OPS.setCharSpacing && Array.isArray(args)) {
      st.charSpacing = Number(args[0]) || 0;
    } else if (fn === OPS.setWordSpacing && Array.isArray(args)) {
      st.wordSpacing = Number(args[0]) || 0;
    } else if (fn === OPS.setTextRise && Array.isArray(args)) {
      st.textRise = Number(args[0]) || 0;
    } else if (OPS.setDash !== undefined && fn === OPS.setDash) {
      setDash(args);
    } else if (fn === OPS.paintFormXObjectBegin) {
      if (stack.length < 128) stack.push(cloneState(st));
      if (Array.isArray(args)) {
        const m = parseMat6(args[0]);
        if (m) st.ctm = mulMat(st.ctm, m);
        st.base = [...st.ctm] as Mat6;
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
      const ownMat = Array.isArray(args) ? parseMat6(args[2]) : null;
      const patMat = ownMat && mulMat(st.base, ownMat);
      const shading = patId && resolveObj ? parseShadingIR(resolveObj(patId), patMat) : null;
      st.fillTile = shading ? null : tileOf(args);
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
      const ownMat = Array.isArray(args) ? parseMat6(args[2]) : null;
      const patMat = ownMat && mulMat(st.base, ownMat);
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
      if (effFillAlpha >= 0.05) {
        const box = st.clipBox ?? pageBox;
        if (shading) paint({ box, kind: 'shading', shading, alpha: effFillAlpha });
        else {
          const mesh = meshOutline(shId ? resolveObj?.(shId) : null, st.ctm);
          const part = mesh ? intersectBox(box, mesh.box) : box;
          if (part) paint({ box: part, kind: 'shading', ...(mesh?.shape ? { shapes: [mesh.shape] } : {}) }, true);
        }
      }
    } else if (fn === OPS.setGState && Array.isArray(args) && Array.isArray(args[0])) {
      for (const pair of args[0] as unknown[]) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const [k, v] = pair;
        if (k === 'ca' && typeof v === 'number' && Number.isFinite(v)) st.fillAlpha = Math.max(0, Math.min(1, v));
        else if (k === 'CA' && typeof v === 'number' && Number.isFinite(v)) st.strokeAlpha = Math.max(0, Math.min(1, v));
        else if (k === 'BM' && typeof v === 'string') st.blend = v;
        else if (k === 'SMask') st.softMask = v ? readyMask : null;
        else if (k === 'LW' && typeof v === 'number') st.lineWidth = Math.abs(v);
        else if (k === 'LC' && typeof v === 'number') st.lineCap = v;
        else if (k === 'LJ' && typeof v === 'number') st.lineJoin = v;
        else if (k === 'ML' && typeof v === 'number') st.miterLimit = v;
        else if (k === 'D' && Array.isArray(v)) setDash(v);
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
      if (textClip.length) {
        const boxes = textClip;
        textClip = [];
        const all = boxes.reduce<Box4>((a, b) =>
          [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])], [...boxes[0]] as Box4);
        st.clipBox = intersectBox(st.clipBox ?? pageBox, all) ?? [0, 0, 0, 0];
        if (st.clipShapes.length < 64) st.clipShapes = [...st.clipShapes, { boxes }];
      }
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
      pendingClip = fn === OPS.eoClip ? 'evenodd' : 'nonzero';
    } else if (fn === OPS.constructPath && Array.isArray(args)) {
      const subOp = typeof args[0] === 'number' ? args[0] : -1;
      const rawBox = parseMinMaxBox(args[2]);
      if (rawBox) {
        const box = transformBox(st.ctm, rawBox);
        const raw = Array.isArray(args[1]) ? args[1][0] : null;
        const path = raw && typeof raw === 'object' && (raw as ArrayLike<number>).length >= 6 ? (raw as ArrayLike<number>) : null;
        const outline = (extra: Partial<PaintShape>): PaintShape[] | undefined =>
          path && (extra.stroke !== undefined || !isUprightRect(path, st.ctm))
            ? [{ path, ctm: [...st.ctm] as Mat6, ...extra }] : undefined;
        const clipRule = pendingClip;
        const effFillAlpha = st.fillAlpha * groupAlpha;
        if (isFillOp(subOp) && effFillAlpha >= 0.05) {
          const effBox = st.clipBox ? intersectBox(box, st.clipBox) : box;
          const evenOdd = subOp === OPS.eoFill || subOp === OPS.eoFillStroke || subOp === OPS.closeEOFillStroke;
          const shapes = outline({ evenOdd });
          if (effBox) {
            const base = { box: effBox, ...(shapes ? { shapes } : {}) };
            if (st.fillShading) paint({ ...base, kind: 'shading', shading: st.fillShading, alpha: effFillAlpha });
            // A pattern we cannot read may still be opaque.
            else if (st.fillColorUnknown) paint({ ...base, ...(st.fillTile ? { kind: 'tile', tile: st.fillTile, alpha: effFillAlpha } : { kind: 'shading' }) }, !st.fillTile);
            else if (st.fillRgb[3] > 0) {
              paint({ ...base, kind: 'fill', rgba: [st.fillRgb[0], st.fillRgb[1], st.fillRgb[2], effFillAlpha * st.fillRgb[3]] });
            }
          }
        }
        const strokes = subOp === OPS.stroke || subOp === OPS.closeStroke || (isFillOp(subOp) && subOp !== OPS.fill &&
          subOp !== OPS.eoFill && subOp !== OPS.rawFillPath);
        const [a, b, c, d] = st.ctm;
        // The page may stretch a line more one way than the other.
        const [reachX, reachY] = [Math.hypot(a, c), Math.hypot(b, d)].map((k) => (st.lineWidth * k) / 2);
        const half = Math.min(reachX, reachY);
        const inv = strokes ? invertMat6(st.ctm) : null;
        const strokeAlpha = st.strokeAlpha * groupAlpha * st.strokeRgb[3];
        // One thin line hides nothing, but twenty side by side do.
        if (inv && Math.max(reachX, reachY) >= 0.2 && strokeAlpha >= 0.05 && st.strokeDashVisible && path && st.clipBox) {
          const point = path.length > 6 && !st.lineJoin ? Math.max(1, st.miterLimit) : Math.SQRT2;
          const wide = intersectBox([box[0] - reachX * point, box[1] - reachY * point, box[2] + reachX * point, box[3] + reachY * point], st.clipBox);
          const { lineCap: cap, lineJoin: join, miterLimit: miter, dash, dashPhase: phase } = st;
          const base = { box: wide!, shapes: outline({ stroke: st.lineWidth / 2, inv, cap, join, miter, ...(dash ? { dash, phase } : {}) }) };
          if (wide && (st.strokeColorUnknown || st.strokeShading)) paint({ ...base, kind: 'shading', shading: st.strokeShading ?? undefined, alpha: strokeAlpha }, true);
          else if (wide) paint({ ...base, kind: 'fill', rgba: [st.strokeRgb[0], st.strokeRgb[1], st.strokeRgb[2], strokeAlpha] }, half < 1);
        }
        if (clipRule) {
          st.clipBox = st.clipBox ? intersectBox(st.clipBox, box) ?? [0, 0, 0, 0] : box;
          const shapes = outline({ evenOdd: clipRule === 'evenodd' });
          if (shapes && st.clipShapes.length < 64) st.clipShapes = [...st.clipShapes, ...shapes];
          pendingClip = false;
        }
      } else {
        // Empty clipping path (`W n` with no path geometry) clips EVERYTHING out fail-closed!
        if (pendingClip) {
          st.clipBox = [0, 0, 0, 0];
          pendingClip = false;
        }
      }
    } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      paintImage(st.ctm, Array.isArray(args) ? objectOf(args[0]) : null, false);
    } else if (fn === OPS.paintImageMaskXObject) {
      paintImage(st.ctm, Array.isArray(args) ? stencilOf(args[0]) : null, true);
    } else if (fn === OPS.paintSolidColorImageMask) {
      paintImage(st.ctm, { width: 1, height: 1, data: [0] }, true);
    } else if ((fn === OPS.paintImageXObjectRepeat || fn === OPS.paintImageMaskXObjectRepeat) && Array.isArray(args)) {
      const stencil = fn === OPS.paintImageMaskXObjectRepeat;
      const raw = stencil ? stencilOf(args[0]) : objectOf(args[0]);
      const [a, b, c, d] = (stencil ? args.slice(1, 5) : [args[1], 0, 0, args[2]]).map((v) => Number(v) || 0);
      const at = ((stencil ? args[5] : args[3]) ?? []) as ArrayLike<number>;
      if (at.length) for (let k = 0; k + 1 < at.length && k < 8192; k += 2) paintImage(mulMat(st.ctm, [a, b, c, d, at[k], at[k + 1]]), raw, stencil);
      else paintImage(st.ctm, raw, stencil);
    } else if (fn === OPS.paintInlineImageXObjectGroup && Array.isArray(args) && Array.isArray(args[1])) {
      for (const e of (args[1] as { transform?: unknown; x: number; y: number; w: number; h: number }[]).slice(0, 4096)) {
        const m = parseMat6(e.transform);
        if (m) paintImage(mulMat(st.ctm, m), objectOf(args[0]), false, [e.x, e.y, e.w, e.h]);
      }
    } else if (fn === OPS.paintImageMaskXObjectGroup && Array.isArray(args) && Array.isArray(args[0])) {
      for (const e of (args[0] as { transform?: unknown }[]).slice(0, 4096)) {
        const m = parseMat6(e.transform);
        if (m) paintImage(mulMat(st.ctm, m), stencilOf(e), true);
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

  // Take out what a later paint covers. A half covered run keeps its visible part.
  for (const [id, glyphs] of trackedGlyphs) {
    const gone = covers.covered(id);
    if (!gone) continue;
    const run = runs[id];
    run.visible = false;
    run.reason = 'covered';
    byReason.covered = (byReason.covered ?? 0) + 1;
    for (let from = 0; from < glyphs.length; from++) {
      if (gone[from]) continue;
      let to = from;
      while (to + 1 < glyphs.length && !gone[to + 1]) to++;
      const part = glyphs.slice(from, to + 1);
      const text = part.map((g) => g.text).join('');
      const xs = part.flatMap((g) => g.points.filter((_, k) => k % 2 === 0));
      const ys = part.flatMap((g) => g.points.filter((_, k) => k % 2 === 1));
      const end = part[part.length - 1];
      if (text.trim()) {
        runs.push({
          text,
          box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
          ux: part[0].x,
          uy: part[0].y,
          uw: Math.hypot(end.x - part[0].x, end.y - part[0].y) + end.w,
          uh: run.uh,
          visible: true,
        });
      }
      from = to;
    }
  }

  let keptRuns = 0;
  let filteredRuns = 0;
  for (const r of runs) {
    if (r.visible) keptRuns++;
    else filteredRuns++;
  }

  const hiddenOcr = byReason.invisible_tr3 ?? 0;
  // A scan can carry a printed stamp or a page number over its picture.
  const isScan = hasLargeImage && hiddenOcr > 0 && keptRuns * 5 <= hiddenOcr;
  return {
    runs,
    stats: {
      totalRuns: runs.length,
      keptRuns,
      filteredRuns,
      byReason,
      hasLargeImage,
      drawings,
      suppressedInvisibleOcr: isScan ? hiddenOcr : 0,
      unicodeStripped: 0,
      opListTruncated,
    },
  };
}
