import {
  buttonGlyphs,
  hiddenInputValues,
  isolatedSprites,
  paintedCrosses,
  toolbarGlyphs,
  unnamedGraphicControls,
  type ButtonCaption,
} from "../control-identity";
import {
  hasCleanIconRim,
  hasPaintedOpaqueIcon,
  hasPaintedTransparentIcon,
  iconForeground,
  measureIconShape,
  supportedShape,
} from "../icon-shape";
import type { AtomeVisuel, ChampPhysique, PerceptualSecurityStats } from "../physics-types";
import type { DecodedRgbImage } from "../crop-types";
import { foregroundContrastsRenderedPatch, paintedControlIcon } from "./pixel-metrics";
import { compute2dStructureTensorCoherence } from "./png-decode";

export interface SpecialControlAuditCtx {
  img: DecodedRgbImage;
  champ: ChampPhysique;
  security: PerceptualSecurityStats;
  rgb: Uint8Array;
  imgW: number;
  imgH: number;
  vw: number;
  vh: number;
  vvOx: number;
  vvOy: number;
  sx: number;
  sy: number;
  minSpread: number;
  minChroma: number;
  strippedByRgbBids: Set<number>;
  deferredExternalLabelAtoms: AtomeVisuel[];
  deferredNativeInputLabels: AtomeVisuel[];
}

export function auditSpecialControlAtom(
  a: AtomeVisuel,
  pending: ButtonCaption | undefined,
  ctx: SpecialControlAuditCtx,
): { handled: boolean; stripped: number } {
  const {
    img,
    champ,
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
  } = ctx;
  champ.security = ctx.security;
  let strippedNow = 0;
  for (let _once = 0; _once < 1; _once++) {
    const toolbar = toolbarGlyphs.get(a);
    if (toolbar) {
      if (!paintedControlIcon(img, a, toolbar, sx, sy, 0, vvOx, vvOy)) a.opticallyInvisible = true;
      strippedByRgbBids.add(a.backendId);
      strippedNow++;
      champ.security.strippedHiddenNodes++;
      champ.security.reasons.unpainted_icon_label = (champ.security.reasons.unpainted_icon_label ?? 0) + 1;
      continue;
    }
    const glyph = a.tag === 'BUTTON' ? buttonGlyphs.get(a) : undefined;
    if (glyph) {
      const [rawX, rawY, w, h] = a.vpRect;
      const x = rawX - vvOx;
      const y = rawY - vvOy;
      const gx0 = glyph[0] - vvOx;
      const gy0 = glyph[1] - vvOy;
      const left = Math.round(x * sx), top = Math.round(y * sy);
      const dpr = Math.max(1, (sx + sy) * 0.5);
      const ink = a.inViewport && !a.pointerNone && a.optique.opacity >= 0.95 &&
        iconForeground(img, a, left, top, Math.round(w * sx), Math.round(h * sy), dpr);
      // Reject surrounding paint or a short edge masquerading as an icon.
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      if (ink) {
        for (let k = 0; k < ink.length; k += 3) {
          const px = (ink[k] + left + 0.5) / sx, py = (ink[k + 1] + top + 0.5) / sy;
          x0 = Math.min(x0, px); x1 = Math.max(x1, px);
          y0 = Math.min(y0, py); y1 = Math.max(y1, py);
        }
      }
      const glyphInsideBtn =
        gx0 >= x - 2 && gy0 >= y - 2 && gx0 + glyph[2] <= x + w + 2 && gy0 + glyph[3] <= y + h + 2;
      const bwPx = Math.round(w * sx);
      const bhPx = Math.round(h * sy);
      const opaqueGlyphOk =
        a.inViewport &&
        !a.pointerNone &&
        a.optique.opacity >= 0.95 &&
        a.optique.ownBgAlpha >= 0.95 &&
        glyphInsideBtn &&
        hasPaintedOpaqueIcon(img, a, left, top, bwPx, bhPx, dpr);
      if (
        !opaqueGlyphOk &&
        (!ink ||
          x1 - x0 < 5 ||
          y1 - y0 < 5 ||
          x0 < gx0 - 1 ||
          y0 < gy0 - 1 ||
          x1 > gx0 + glyph[2] + 1 ||
          y1 > gy0 + glyph[3] + 1)
      ) {
        a.opticallyInvisible = true;
      }
      strippedByRgbBids.add(a.backendId);
      strippedNow++;
      champ.security.strippedHiddenNodes++;
      champ.security.reasons.unpainted_icon_label = (champ.security.reasons.unpainted_icon_label ?? 0) + 1;
      continue;
    }
    const txt = (pending?.text ?? a.texte ?? '').trim();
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
      const [absVx, absVy, rbw, rbh] = a.vpRect;
      const rvx = absVx - vvOx;
      const rvy = absVy - vvOy;
      const inputFloatingNearVp =
        a.zPlane >= 1 && rvx + rbw > 2 && rvx < vw - 2 && rvy + rbh > 2 && rvy < vh + 240;
      const auditInputTextKind: 'value' | 'placeholder' | null =
        a.isNativeInput &&
        (a.inViewport || inputFloatingNearVp) &&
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
        const inputEdgeClipped = rvx < 0 || rvx + rbw > vw || rvy < 0 || rvy + rbh > vh;
        const cx0 = Math.max(0, rvx);
        const cy0 = Math.max(0, rvy);
        const cx1 = Math.min(vw, rvx + rbw);
        const cy1 = Math.min(vh, rvy + rbh);
        const vbw = cx1 - cx0;
        const vbh = cy1 - cy0;
        const stripUnauditedInputSliver = () => {
          if (auditInputTextKind === 'value') {
            if (a.texte && a.texte.trim() === valStr) a.texte = '';
            a.valeur = '';
            a.placeholder = '';
            hiddenInputValues.add(a);
            ctx.security.reasons.hidden_input_value_pixel = (ctx.security.reasons.hidden_input_value_pixel ?? 0) + 1;
          } else {
            if (a.texte && a.texte.trim() === phStr) a.texte = '';
            a.placeholder = '';
            ctx.security.reasons.hidden_input_placeholder_pixel = (ctx.security.reasons.hidden_input_placeholder_pixel ?? 0) + 1;
          }
          strippedNow += 1;
          ctx.security.strippedHiddenNodes += 1;
        };
        if (a.inViewport && vbw >= 14 && vbh >= 10) {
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
                hiddenInputValues.add(a);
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
          } else if (inputEdgeClipped || inputFloatingNearVp) {
            stripUnauditedInputSliver();
          }
        } else if ((a.inViewport && inputEdgeClipped) || inputFloatingNearVp) {
          stripUnauditedInputSliver();
        }
      }
      continue;
    }
    // Discard the unpainted name. A transparent sprite also needs a verified
    // backing, an isolated layout box and a recognizable shape. A transparent
    // SVG/icon button (`ownBgAlpha < 0.95`) with a graphic child and clean
    // uniform rim is kept visible ONLY when its rendered pixels corroborate a
    // canonical icon shape (`supportedShape`), still stripping all unpainted text.
    if (unnamedGraphicControls.has(a) && a.ariaLabelOnly && a.inViewport && !a.isEditable) {
      a.texte = '';
      const [rawX, rawY, w, h] = a.vpRect;
      const x = rawX - vvOx;
      const y = rawY - vvOy;
      const box: [number, number, number, number] = [Math.round(x * sx), Math.round(y * sy), Math.round(w * sx), Math.round(h * sy)];
      const dpr = Math.max(1, (sx + sy) * 0.5);
      const sprite = isolatedSprites.has(a);
      const needsShapeCheck = sprite || a.optique.ownBgAlpha < 0.95;
      const shape = needsShapeCheck ? measureIconShape(img, a, ...box, dpr) : undefined;
      const transparentSvgOk =
        !sprite &&
        a.optique.ownBgAlpha < 0.95 &&
        a.childCount > 0 &&
        !a.hasBgImage &&
        ((hasCleanIconRim(img, ...box, dpr) && Boolean(shape && supportedShape(shape))) ||
          hasPaintedTransparentIcon(img, ...box, Boolean(a.optique.hasBorder), dpr));
      // CSS background-image sprite toggle switch (e.g. `<div role="button" aria-pressed="true">`
      // with a 70×31 track/knob sprite): still strips unpainted `aria-label` unconditionally, and
      // stays visible ONLY when rendered interior pixels prove strong luminance contrast (p90-p10 >= 45).
      let paintedBgToggleOk = false;
      if (
        !sprite &&
        (a.hasBgImage || a.roleAttr === 'switch') &&
        (a.ariaPressed !== undefined || a.roleAttr === 'switch') &&
        w >= 20 &&
        w <= 120 &&
        h >= 12 &&
        h <= 64
      ) {
        const [bx, by, bwPx, bhPx] = box;
        const padX = Math.max(2, Math.round(bwPx * 0.08));
        const padY = Math.max(2, Math.round(bhPx * 0.12));
        const x0 = Math.max(0, bx + padX);
        const y0 = Math.max(0, by + padY);
        const x1 = Math.min(imgW, bx + bwPx - padX);
        const y1 = Math.min(imgH, by + bhPx - padY);
        if (x1 - x0 >= 8 && y1 - y0 >= 6) {
          const lumas: number[] = [];
          const sxStep = Math.max(1, Math.floor((x1 - x0) / 14));
          const syStep = Math.max(1, Math.floor((y1 - y0) / 8));
          for (let py = y0; py < y1; py += syStep) {
            const row = py * imgW;
            for (let px = x0; px < x1; px += sxStep) {
              const o = (row + px) * 3;
              lumas.push((rgb[o] * 54 + rgb[o + 1] * 183 + rgb[o + 2] * 19) >> 8);
            }
          }
          if (lumas.length >= 16) {
            lumas.sort((u, v) => u - v);
            const p10 = lumas[Math.floor(lumas.length * 0.10)];
            const p90 = lumas[Math.floor(lumas.length * 0.90)];
            paintedBgToggleOk = p90 - p10 >= 45;
          }
        }
      }
      if (a.optique.opacity < 0.9 || a.pointerNone ||
          (sprite ? !shape || !supportedShape(shape) :
            a.optique.ownBgAlpha >= 0.95
              ? !(iconForeground(img, a, ...box, dpr) || hasPaintedOpaqueIcon(img, a, ...box, dpr))
              : (!transparentSvgOk && !paintedBgToggleOk))) {
        a.opticallyInvisible = true;
      } else if (shape && shape.crossedStrokes) paintedCrosses.add(a);
      strippedByRgbBids.add(a.backendId);
      strippedNow++;
      champ.security.strippedHiddenNodes++;
      champ.security.reasons.unpainted_icon_label = (champ.security.reasons.unpainted_icon_label ?? 0) + 1;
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
    const isCompactNumericSliderThumb =
      a.roleAttr === 'slider' &&
      a.vpRect[2] <= 44 &&
      a.vpRect[3] <= 44 &&
      txt.length <= 24 &&
      /^[$€£¥₩₹+\-\d.,%\s/kKmM]+$/.test(txt);
    if (a.roleAttr === 'slider' && (txt.length === 0 || a.ariaLabelOnly || isCompactNumericSliderThumb)) {
      const [absSvx, absSvy, sbw, sbh] = a.vpRect;
      const svx = absSvx - vvOx;
      const svy = absSvy - vvOy;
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
          // White-fill slider knobs with a crisp dark border/outline or grip bars (noUiSlider, MUI, Radix,
          // Bootstrap, SFCC) share a white interior with the white page background, so check rendered luminance
          // spread across the full thumb bounding box `[sx0..sx1, sy0..sy1]` (camouflaged white-on-white stays flat).
          if (!thumbContrastsSurround) {
            const bx0 = Math.max(0, Math.min(imgW - 1, Math.floor(sx0 * sx)));
            const by0 = Math.max(0, Math.min(imgH - 1, Math.floor(sy0 * sy)));
            const bx1 = Math.max(bx0 + 1, Math.min(imgW, Math.ceil(sx1 * sx)));
            const by1 = Math.max(by0 + 1, Math.min(imgH, Math.ceil(sy1 * sy)));
            const bStepX = Math.max(1, Math.floor((bx1 - bx0) / 10));
            const bStepY = Math.max(1, Math.floor((by1 - by0) / 10));
            let contrastingPx = 0;
            const bLumas: number[] = [];
            for (let py = by0; py < by1; py += bStepY) {
              const rOff = py * imgW;
              for (let px = bx0; px < bx1; px += bStepX) {
                const o = (rOff + px) * 3;
                const dR = Math.abs(rgb[o] - medR);
                const dG = Math.abs(rgb[o + 1] - medG);
                const dB = Math.abs(rgb[o + 2] - medB);
                const lum = (rgb[o] * 54 + rgb[o + 1] * 183 + rgb[o + 2] * 19) >> 8;
                bLumas.push(lum);
                if (Math.abs(lum - medL) >= minSpread || dR >= minChroma || dG >= minChroma || dB >= minChroma) {
                  contrastingPx++;
                }
              }
            }
            if (bLumas.length >= 16 && contrastingPx >= 6) {
              bLumas.sort((u, v) => u - v);
              const bp05 = bLumas[Math.floor(bLumas.length * 0.05)];
              const bp95 = bLumas[Math.floor(bLumas.length * 0.95)];
              if (bp95 - bp05 >= 40) thumbContrastsSurround = true;
            }
          }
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
        const [absVx, absVy, bw, bh] = a.vpRect;
        const vx = absVx - vvOx;
        const vy = absVy - vvOy;
        const imgEdgeClipped = vx < 0 || vx + bw > vw || vy < 0 || vy + bh > vh;
        const imgFloatingNearVp =
          a.zPlane >= 1 && vx + bw > 2 && vx < vw - 2 && vy + bh > 2 && vy < vh + 240;
        const cx0 = Math.max(0, vx);
        const cy0 = Math.max(0, vy);
        const cx1 = Math.min(vw, vx + bw);
        const cy1 = Math.min(vh, vy + bh);
        const visW = cx1 - cx0;
        const visH = cy1 - cy0;
        const stripUnauditedImgSliver = () => {
          a.opticallyInvisible = true;
          a.texte = '';
          strippedNow += 1;
          ctx.security.strippedHiddenNodes += 1;
          const reason = a.zPlane >= 1 && !a.inViewport ? 'offscreen_unaudited_overlay' : 'edge_clipped_unaudited';
          ctx.security.reasons[reason] = (ctx.security.reasons[reason] ?? 0) + 1;
        };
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
                champ.security.strippedHiddenNodes += 1;
                champ.security.reasons['pixel_blank_media'] = (champ.security.reasons['pixel_blank_media'] ?? 0) + 1;
              }
            }
          } else if (imgEdgeClipped || imgFloatingNearVp) {
            stripUnauditedImgSliver();
          }
        } else if ((a.inViewport && imgEdgeClipped) || imgFloatingNearVp) {
          stripUnauditedImgSliver();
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
        const [absVx, absVy, bw, bh] = a.vpRect;
        const vx = absVx - vvOx;
        const vy = absVy - vvOy;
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
          champ.security.strippedHiddenNodes += 1;
          const reason = a.inViewport ? 'pixel_blank_media' : 'offscreen_unaudited_video';
          champ.security.reasons[reason] = (champ.security.reasons[reason] ?? 0) + 1;
        }
      }
      continue;
    }
    return { handled: false, stripped: strippedNow };
  }
  return { handled: true, stripped: strippedNow };
}
