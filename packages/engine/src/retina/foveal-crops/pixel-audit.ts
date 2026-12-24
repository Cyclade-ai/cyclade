import { Buffer } from "node:buffer";
import {
  checkTitles,
  dialogQuestions,
  paintedCrosses,
  paintedHeadings,
  pendingButtonCaptions,
  tileCaptions,
} from "../control-identity";
import { attestCaption, needsCaptionAudit } from "../rendered-text";
import { hasOwnInk, hasPaintedOpaqueIcon } from "../icon-shape";
import type { AtomeVisuel, ChampPhysique } from "../physics-types";
import type { DecodedRgbImage, LiveFovealCropBatch } from "../crop-types";
import { auditSpecialControlAtom } from "./audit-controls";
import { restoreCssWords, setCssWordsAside } from "./css-words";
import { foregroundContrastsRenderedPatch, paintedControlIcon, resolveScreenshotViewport } from "./pixel-metrics";
import {
  compute2dStructureTensorCoherence,
  decodeScreenshot,
  sliceFovealCropsFromRgb,
} from "./png-decode";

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
  return auditPixels(img, champ, opts);
}

function auditPixels(
  img: DecodedRgbImage, champ: ChampPhysique, opts: { minLumaSpread?: number }, verified?: WeakSet<AtomeVisuel>,
): number {
  const verifiedVisibleBids = new Set<number>();
  const minSpread = opts.minLumaSpread ?? 14;
  const minChroma = 24;
  const imgW = img.width;
  const imgH = img.height;
  const { vvOx, vvOy, vvW: vw, vvH: vh, sx, sy } = resolveScreenshotViewport(img, champ);
  const rgb = img.rgb;

  if (!champ.security) {
    champ.security = { strippedHiddenNodes: 0, unicodeStrippedNodes: 0, pixelAuditedNodes: 0, reasons: {} };
  }

  const aside = setCssWordsAside(champ);
  let strippedNow = 0;
  const strippedByRgbBids = new Set<number>();
  const deferredExternalLabelAtoms: Array<typeof champ.atomes[number]> = [];
  const deferredNativeInputLabels: Array<typeof champ.atomes[number]> = [];
  const deferredImageInputLabels: Array<typeof champ.atomes[number]> = [];
  const pendingChecks: AtomeVisuel[] = [];
  let checkCaptions: Map<number, AtomeVisuel | null> | undefined;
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
    if (t?.tag === 'LABEL' && t.isNativeCheckRadio && t.inViewport && !t.occluded) {
      const title = checkTitles.get(t);
      if (title !== undefined) {
        pendingChecks.push(t);
        if (title !== null) (checkCaptions ??= new Map()).set(title, null);
      }
    }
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
    const [rawBx, rawBy, bwB, bhB] = b.vpRect;
    const bx = rawBx - vvOx;
    const by = rawBy - vvOy;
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
    if (!a || a.occluded) continue;
    const pending = a.tag === 'BUTTON' ? pendingButtonCaptions.get(a) : undefined;
    if (a.opticallyInvisible && !pending) continue;
    const special = auditSpecialControlAtom(a, pending, {
      img,
      champ,
      security: champ.security,
      rgb,
      imgW,
      imgH,
      vw,
      vh,
      vvOx,
      vvOy,
      sx,
      sy,
      minSpread,
      minChroma,
      strippedByRgbBids,
      deferredExternalLabelAtoms,
      deferredNativeInputLabels,
      deferredImageInputLabels,
    });
    strippedNow += special.stripped;
    if (special.handled) continue;
    const txt = (pending?.text ?? a.texte ?? "").trim();
    const [absVx, absVy, rawBw, rawBh] = pending?.rect ?? a.vpRect;
    const rawVx = absVx - vvOx;
    const rawVy = absVy - vvOy;
    const edgeClipped = rawVx < 0 || rawVx + rawBw > vw || rawVy < 0 || rawVy + rawBh > vh;
    const floatingNearViewport =
      a.zPlane >= 1 && rawVx + rawBw > 2 && rawVx < vw - 2 && rawVy + rawBh > 2 && rawVy < vh + 240;
    const failClosedUnaudited = () => {
      a.opticallyInvisible = true;
      a.texte = '';
      strippedByRgbBids.add(a.backendId);
      strippedNow += 1;
      champ.security!.strippedHiddenNodes += 1;
      const reason = a.zPlane >= 1 ? 'offscreen_unaudited_overlay' : 'edge_clipped_unaudited';
      champ.security!.reasons[reason] = (champ.security!.reasons[reason] ?? 0) + 1;
    };
    // Auditer la boîte d'intersection rognée au visualViewport `[max(0,vx)..min(vw,vx+bw)]` : ferme totalement le bypass 1px bord d'écran (`left: -1px` / `width: 1281px`) !
    const clipX0 = Math.max(0, rawVx);
    const clipY0 = Math.max(0, rawVy);
    const clipX1 = Math.min(vw, rawVx + rawBw);
    const clipY1 = Math.min(vh, rawVy + rawBh);
    const vx = clipX0;
    const vy = clipY0;
    const bw = clipX1 - clipX0;
    const bh = clipY1 - clipY0;
    if (bw < 6 || bh < 8) {
      // Un calque flottant `zPlane >= 1` ou un sliver rogné en bord d'écran non auditable en pixels → refuser par défaut !
      if (txt.length >= 4 && ((edgeClipped && a.inViewport) || floatingNearViewport)) {
        failClosedUnaudited();
      } else if (a.externalLabelBids && a.externalLabelBids.length > 0 && txt.length >= 4) {
        deferredExternalLabelAtoms.push(a);
      }
      continue;
    }
    // Contrôle graphique sans texte interne dont le libellé provient exclusivement d'un `<label>` / `aria-labelledby`
    // externe (ex. poignée `role="slider"` 20×20) : on diffère en passe 2 sous liste blanche stricte (`verifiedVisibleBids`)
    // afin que TOUT `<label>` source soit prouvé visible à l'écran (bloque aussi un `<label>` hors-écran camouflé !).
    if (a.externalLabelBids && a.externalLabelBids.length > 0) {
      if (txt.length >= 4) deferredExternalLabelAtoms.push(a);
      continue;
    }
    const shortCaption = txt.length < 4;
    if (shortCaption) {
      // One glyph cannot meet the multi-letter stroke count. Compare its
      // own ink against both sides of the surrounding row instead.
      if ((txt === '☐' || txt === '☑') && !a.childCount && a.cursorPointer &&
          (a.tag === 'DIV' || a.tag === 'SPAN') && bw <= 40 && bh <= 40 &&
          paintedControlIcon(img, a, a.vpRect, sx, sy, 2, vvOx, vvOy)) verified?.add(a);
      if (txt.length >= 1 && a.optique.contrast >= 2.0) verifiedVisibleBids.add(a.backendId);
      // Short labels such as "Vue" keep their original treatment for
      // inference. A rendered result still needs evidence of painted ink.
      if (!needsCaptionAudit(a) && !checkCaptions?.has(a.backendId)) continue;
    }
    if (bw < 10) {
      if (txt.length >= 4 && ((edgeClipped && a.inViewport) || floatingNearViewport)) {
        failClosedUnaudited();
      }
      continue;
    }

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
    if (spanW < 6 || spanH < 4) {
      if (txt.length >= 4 && ((edgeClipped && a.inViewport) || floatingNearViewport)) {
        failClosedUnaudited();
      }
      continue;
    }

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
    // Padding can make a single line of text look like a tall block. A 2px
    // stride then misses the first or last stroke depending on scroll phase.
    // Bound the extra work and leave the general block sampler unchanged.
    const compactCell = !!a.tableCell && spanW * spanH <= 16_384 && nonSpaceLen <= 12 &&
      (a.tag === 'TD' || a.tag === 'TH' || a.roleAttr === 'cell' || a.roleAttr === 'gridcell');
    const stepY = compactCell ? 1 : Math.max(1, Math.min(3, Math.floor(spanH / 28)));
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
    // At a stride of two, even two full lines of small type can supply
    // fewer samples than minStackRows. Inspect the missing rows only on
    // compact plain controls. Keep the original stride for wide strokes.
    const denseStack = allowStackedMultiLine && stepY > 1 && spanW * spanH <= 16_384 &&
      (a.isNativeLink || a.tag === 'BUTTON') && !a.childCount && !a.hasBgImage &&
      !a.ariaLabelOnly && !a.isClipped && !a.textMasked && !a.occluded &&
      a.optique.uniformDirectTextColor && a.optique.opacity === 1 &&
      a.optique.contrast >= 4.5 && a.optique.fgRaw?.[3] === 1 && a.optique.fontSize >= 11;
    const stackInk = denseStack ? a.optique.fgRaw : undefined;
    const stackPatterns = stackInk ? new Set<number>() : undefined;
    let denseRows = 0, denseTransitions = 0;
    let firstDenseY = imgH;

    let rowsWithStrokes = 0;
    let maxRowTransitions = 0;
    let minEdgeX = imgW;
    let maxEdgeX = -1;
    let minEdgeY = imgH;
    let maxEdgeY = -1;
    const checkJoinedStrokes = compactCell && minVertSpanPx >= 5 && !a.hasBgImage &&
      a.optique.uniformDirectTextColor && a.optique.contrast >= 4.5;
    // At the edge of a right-aligned caption the last transition may fall
    // inside the inset. Keep the full-width requirement on the other rows.
    const formLabel = a.tag === 'LABEL' && a.inForm && !!a.forAttr && !a.childCount &&
      !a.hasListener && !a.roleAttr && !a.occluded && !a.frameDepth && !a.inShadowDom &&
      !shortCaption && nonSpaceLen <= 8 && spanW * spanH <= 16_384 &&
      minVertSpanPx >= 5 && a.optique.contrast >= 4.5;
    let denseLabelRows = 0, firstLabelY = imgH, lastLabelY = -1;
    let wideRows = 0, wideTransitions = 0;
    let prevLeft = imgW, prevRight = -1;
    let hasAscender = false;

    let stackRows = 0;
    let stackTotalTrans = 0;
    let minStackY = imgH;
    let maxStackY = -1;
    let glyphVisible = false;

    for (let y = y0; y < y1; y += denseStack ? 1 : stepY) {
      const rowOff = y * imgW * 3;
      let rowTransitions = 0;
      let pattern = 0, inkEdges = 0;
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
          if (stackInk) {
            pattern = Math.imul(pattern, 31) + x;
            if ((Math.abs(r - stackInk[0]) <= 48 && Math.abs(g - stackInk[1]) <= 48 && Math.abs(b - stackInk[2]) <= 48) ||
                (Math.abs(r0 - stackInk[0]) <= 48 && Math.abs(g0 - stackInk[1]) <= 48 && Math.abs(b0 - stackInk[2]) <= 48)) {
              inkEdges++;
            }
          }
          lastEdgeX = x;
          if (x < rowMinX) rowMinX = x;
          if (x > rowMaxX) rowMaxX = x;
        }
      }

      const rowSpanX = rowMaxX - rowMinX;
      if (stackPatterns) {
        if (inkEdges >= 2 && rowTransitions >= 4 && rowSpanX >= minStackSpanPx) {
          stackPatterns.add(pattern);
          denseRows++;
          denseTransitions += rowTransitions;
          firstDenseY = Math.min(firstDenseY, y);
          // Repeated vertical bars alone do not attest a wrapped caption.
          if (stackPatterns.size >= 3 && denseRows >= minStackRows &&
              denseTransitions >= minStackTotalTrans && y - firstDenseY >= minStackVertPx) {
            glyphVisible = true;
            break;
          }
        }
        if ((y - y0) % stepY !== 0) continue;
      }
      if (rowTransitions > maxRowTransitions) maxRowTransitions = rowTransitions;
      const wide = rowTransitions >= minRowTransitions && rowSpanX >= minStrokeSpanPx;
      if (formLabel && rowTransitions >= minRowTransitions * 2 &&
          rowSpanX >= minStrokeSpanPx - 1) {
        denseLabelRows++;
        if (y < firstLabelY) firstLabelY = y;
        lastLabelY = y;
      }
      // Some connected scripts have a wide, dense baseline with much narrower
      // strokes above AND below. The whole run must span minVertSpanPx,
      // including two adjacent narrower lines with multiple edges inside
      // the text bounds (within one sample offset). Require twice the usual
      // transition density in the core. Never count an isolated dot or gap.
      if (checkJoinedStrokes) {
        if (wide) {
          if (!wideRows) hasAscender = prevRight > prevLeft &&
            prevLeft >= rowMinX - deltaOffset && prevRight <= rowMaxX + deltaOffset;
          wideRows++;
          wideTransitions += rowTransitions;
        } else {
          const narrow = rowTransitions >= minRowTransitions;
          if (hasAscender && wideRows + 1 >= minVertSpanPx &&
              wideTransitions >= minVertSpanPx * minRowTransitions * 2 && narrow &&
              rowMinX >= minEdgeX - deltaOffset && rowMaxX <= maxEdgeX + deltaOffset) {
            glyphVisible = true;
            break;
          }
          wideRows = wideTransitions = 0;
          prevLeft = narrow ? rowMinX : imgW;
          prevRight = narrow ? rowMaxX : -1;
        }
      }
      if (wide) {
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

    // Joined letters can have a wide baseline and narrower ascenders.
    // For compact submitters and leaf links, check the actual foreground
    // ink before the usual structure-tensor and vertical-edge checks. Keep
    // the full horizontal evidence and require a taller run of ink.
    // On small native buttons the browser's grey fill can be close to the
    // page colour. Require direct text, an opaque background and a dense
    // full-width row. The additional ink test below checks both axes.
    // At most one edge pair can straddle the sample boundary. Allow one
    // missing edge for captions narrower than four sample intervals.
    const requiredEdges = minRowTransitions * 2 - (minStrokeSpanPx < cooldownPx * 4 ? 1 : 0);
    const directButton = a.tag === 'BUTTON' && a.isSubmitButton && !a.childCount &&
      !glyphVisible && rowsWithStrokes >= 1 && maxRowTransitions >= requiredEdges;
    const submitter = a.inForm && a.optique.ownBgAlpha === 1 && a.optique.contrast >= 4.5 &&
      ((a.tag === 'INPUT' && a.inputType === 'submit' && a.optique.isSolidFill) || directButton);
    // A dense connected baseline may fall one pixel short on the vertical
    // axis. Require actual ink in several more rows on the same plain
    // background. Transparent links also undergo the rendered patch test.
    const directLink = !glyphVisible && a.tag === 'A' && a.isNativeLink && !a.childCount &&
      (a.optique.ownBgAlpha === 0 || a.optique.ownBgAlpha === 1) && a.optique.contrast >= 3.5 &&
      minVertSpanPx >= 5 && maxEdgeY - minEdgeY === minVertSpanPx - 1 &&
      rowsWithStrokes >= minStrokeRows + 2 && maxRowTransitions >= minRowTransitions * 2 + 1;
    // Only reconsider a narrow miss when enough dense rows reach the
    // edge. Apply the same foreground, background and variation checks
    // as for compact links, including the repeated-stripe rejection.
    const directLabel = formLabel && (glyphVisible || (
      rowsWithStrokes >= 2 && maxEdgeX - minEdgeX >= minStrokeSpanPx &&
      denseLabelRows >= minStrokeRows + 3 && lastLabelY - firstLabelY >= minVertSpanPx + 2 &&
      (minEdgeX <= x0 + deltaOffset || maxEdgeX >= x1 - deltaOffset)));
    if ((submitter || directLink || directLabel) &&
        !a.ariaLabelOnly && !a.hasBgImage && !a.isClipped && !a.textMasked &&
        nonSpaceLen <= 8 && spanW * spanH <= 16384 &&
        a.optique.opacity === 1 && a.optique.uniformDirectTextColor &&
        a.optique.fgRaw?.[3] === 1 && a.optique.fontSize >= 11 &&
        (glyphVisible || directButton || directLabel || (rowsWithStrokes >= minStrokeRows + 1 && maxEdgeY - minEdgeY >= minVertSpanPx - 1 &&
         maxEdgeX - minEdgeX >= minStrokeSpanPx && maxRowTransitions >= minRowTransitions * 2))) {
      const fg = a.optique.fgRaw;
      const bg = a.optique.bg;
      let first = imgH, last = -1, inkRows = 0, ink = 0, paper = 0;
      let firstPattern = 0, varied = false;
      const patterns = !glyphVisible && (directButton || directLink || directLabel) ? new Set<number>() : undefined;
      for (let y = y0; y < y1; y++) {
        let hits = 0, pattern = 0;
        for (let x = x0; x < x1; x++) {
          const p = (y * imgW + x) * 3;
          if (Math.abs(rgb[p] - fg[0]) <= 48 && Math.abs(rgb[p + 1] - fg[1]) <= 48 &&
              Math.abs(rgb[p + 2] - fg[2]) <= 48) {
            hits++;
            pattern = Math.imul(pattern, 31) + x;
          }
          else if (Math.abs(rgb[p] - bg[0]) <= 12 && Math.abs(rgb[p + 1] - bg[1]) <= 12 &&
                   Math.abs(rgb[p + 2] - bg[2]) <= 12) paper++;
        }
        if (hits < 2) continue;
        patterns?.add(pattern);
        if (inkRows === 0) firstPattern = pattern;
        else if (pattern !== firstPattern) varied = true;
        ink += hits;
        inkRows++;
        first = Math.min(first, y);
        last = y;
      }
      // The top and bottom edges of a short band of identical stripes can
      // otherwise supply vertical edges despite there being no glyphs.
      if (inkRows >= 5 && !varied) glyphVisible = false;
      else if (directLink || (directLabel && !glyphVisible)) {
        glyphVisible = (patterns?.size ?? 0) >= minStrokeRows + 3 &&
          inkRows >= minStrokeRows + 3 && last - first >= minVertSpanPx + 3 &&
          ink >= minRowTransitions * 8 && paper >= spanW * spanH * 0.8;
      } else if (!glyphVisible) {
        glyphVisible = varied && (!patterns || patterns.size >= minStrokeRows + 2) &&
          inkRows >= minStrokeRows + 2 && last - first >= minVertSpanPx + 2 &&
          ink >= minRowTransitions * 6 && paper >= spanW * spanH * 0.6;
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

    if (pending && (!glyphVisible || !a.optique.fgRaw ||
        !foregroundContrastsRenderedPatch(rgb, imgW, x0, y0, x1, y1, a.optique.fgRaw, a.optique.opacity))) continue;
    if (glyphVisible) {
      attestCaption(a);
      if (checkCaptions?.has(a.backendId) && !a.frameDepth && a.inViewport && !a.ariaLabelOnly && a.texte) {
        checkCaptions.set(a.backendId, a);
      }
      if (a.tag === 'P' || a.tag === 'DIV') {
        const prompt = dialogQuestions.get(a);
        if (prompt) prompt.painted = true;
      }
    }
    if (shortCaption) continue;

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
        const [absTx, absTy, tw, th] = t.vpRect;
        const tx = absTx - vvOx;
        const ty = absTy - vvOy;
        const ix = Math.max(0, Math.min(vx + bw, tx + tw) - Math.max(vx, tx));
        const iy = Math.max(0, Math.min(vy + bh, ty + th) - Math.max(vy, ty));
        if (ix * iy >= aArea * 0.25) {
          glyphVisible = true;
          break;
        }
      }
    }

    if (glyphVisible) {
      if (pending) {
        a.texte = pending.text;
        a.opticallyInvisible = false;
      }
      verifiedVisibleBids.add(a.backendId);
      if (a.tag === 'LABEL' || tileCaptions.has(a)) verified?.add(a);
      if (/^(?:H[1-6]|LEGEND)$/.test(a.tag) || a.roleAttr === 'heading') paintedHeadings.add(a);
    } else {
      a.texte = '';
      const keepPaintedIconBtn =
        !pending &&
        (a.isNativeButton || a.isSubmitButton || a.roleAttr === 'button' || (a.isNativeLink && a.optique.ownBgAlpha < 0.95)) &&
        !a.isEditable &&
        (a.optique.ownBgAlpha >= 0.95 || hasOwnInk(img, a, vx * sx, vy * sy, bw * sx, bh * sy, Math.max(1, (sx + sy) * 0.5))) &&
        a.optique.opacity >= 0.9 &&
        !a.pointerNone &&
        (a.optique.ownBgAlpha < 0.95 || hasPaintedOpaqueIcon(
          img,
          a,
          Math.round(vx * sx),
          Math.round(vy * sy),
          Math.round(bw * sx),
          Math.round(bh * sy),
          Math.max(1, (sx + sy) * 0.5),
        ));
      if (!keepPaintedIconBtn) a.opticallyInvisible = true;
      strippedByRgbBids.add(a.backendId);
      strippedNow += 1;
      champ.security.strippedHiddenNodes += 1;
      champ.security.reasons.low_contrast_pixel = (champ.security.reasons.low_contrast_pixel ?? 0) + 1;
    }
  }

  // Verify a compact checkbox frame and any separate caption on the same
  // image. Missing pixels leave it hidden, including when there is no title.
  for (const a of pendingChecks) {
    const title = checkTitles.get(a);
    if (title === undefined) continue;
    const text = title === null ? undefined : checkCaptions?.get(title);
    if (title !== null && (!text || text.opticallyInvisible || text.frameId !== a.frameId)) continue;
    const [absX, absY, w, h] = a.vpRect;
    const x = absX - vvOx;
    const y = absY - vvOy;
    const edge = (px: number, py: number, dx: number, dy: number) => {
      const sample = (offset: number) => {
        const col = Math.floor((px + dx * offset) * sx), row = Math.floor((py + dy * offset) * sy);
        if (row < 0 || row >= imgH || col < 0 || col >= imgW) return;
        const p = 3 * (row * imgW + col);
        return rgb[p] * 0.2126 + rgb[p + 1] * 0.7152 + rgb[p + 2] * 0.0722;
      };
      const outside = sample(-3);
      return outside !== undefined && [-0.5, 0.5, 1.5, 2.5].some(d =>
        Math.abs((sample(d) ?? outside) - outside) >= minSpread);
    };
    // At least three sides must contrast with the local background. A
    // single adjacent divider is insufficient evidence of a checkbox.
    const sides = [
      edge(x, y + h / 2, 1, 0), edge(x + w, y + h / 2, -1, 0),
      edge(x + w / 2, y, 0, 1), edge(x + w / 2, y + h, 0, -1),
    ];
    if (sides.filter(Boolean).length < 3) continue;
    if (title !== null && text) {
      a.texte = text.texte;
      a.externalLabelBids = [title];
    }
    a.opticallyInvisible = false;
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
  // Passe 2c : un `<input type="image">` visuellement peint ne conserve son libellé `<label>` / `aria-labelledby`
  // externe que si TOUS ses labels sources sont vérifiés optiquement visibles dans le viewport (strict allowlist),
  // sans jamais masquer l'image elle-même.
  for (const a of deferredImageInputLabels) {
    if (!a.externalLabelBids || !a.externalLabelBids.every((bid) => verifiedVisibleBids.has(bid))) {
      a.texte = '';
      strippedNow += 1;
      champ.security.strippedHiddenNodes += 1;
      champ.security.reasons.low_contrast_pixel = (champ.security.reasons.low_contrast_pixel ?? 0) + 1;
    }
  }
  restoreCssWords(img, champ, aside);
  return strippedNow;
}

/** Vérifie la parité perceptuelle directement à partir d'un screenshot PNG base64/Buffer. */
export function auditPixelPerceptualParityFromPng(
  pngInput: string | Uint8Array,
  champ: ChampPhysique,
  opts: { minLumaSpread?: number } = {},
): number {
  const buf = typeof pngInput === 'string' ? Buffer.from(pngInput, 'base64') : pngInput;
  const decoded = decodeScreenshot(buf, false);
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
    /** Prepare the final node indices after the visibility check and before selecting crops. */
    prepareAfterAudit?: (verified: WeakSet<AtomeVisuel>) => Parameters<typeof sliceFovealCropsFromRgb>[2];
  } = {},
): LiveFovealCropBatch | null {
  const t0 = Date.now();
  const buf = typeof pngInput === 'string' ? Buffer.from(pngInput, 'base64') : pngInput;
  const decoded = decodeScreenshot(buf, false);
  if (!decoded) return null;
  let selection: Parameters<typeof sliceFovealCropsFromRgb>[2] = opts;
  if (opts.auditPerceptualParity !== false) {
    const verified = opts.prepareAfterAudit ? new WeakSet<AtomeVisuel>() : undefined;
    auditPixels(decoded, champ, {}, verified);
    if (verified && opts.prepareAfterAudit) selection = { ...opts, ...opts.prepareAfterAudit(verified) };
  }
  const batch = sliceFovealCropsFromRgb(decoded, champ, selection);
  batch.decodeMs = Date.now() - t0;
  return batch;
}

