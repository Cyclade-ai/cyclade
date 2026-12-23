import type { AtomeVisuel } from '../physics-types';

export function srgbToLin(c255: number): number {
  const s = Math.max(0, Math.min(255, c255)) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function wcagContrastRgb(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const l1 = 0.2126 * srgbToLin(r1) + 0.7152 * srgbToLin(g1) + 0.0722 * srgbToLin(b1);
  const l2 = 0.2126 * srgbToLin(r2) + 0.7152 * srgbToLin(g2) + 0.0722 * srgbToLin(b2);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** True when two RGB samples are perceptually distinguishable to humans — via WCAG luminance contrast
 *  OR genuine chromaticity difference (isoluminant hue contrast), rejecting near-white/near-black ghosts
 *  such as `#f2f2f2` (1.11:1), `#eeeeee` (1.16:1), `#ececec` (1.18:1), and `#e5e5e5` (1.26:1) on `#fff`. */
export function perceptuallyContrastsRgb(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number,
  minContrast: number,
  minChromaSpan = 42,
): boolean {
  if (wcagContrastRgb(r1, g1, b1, r2, g2, b2) >= minContrast) return true;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const chromaSpan = Math.max(dr, dg, db) - Math.min(dr, dg, db);
  return chromaSpan >= minChromaSpan;
}

/** Verifies rendered visual framing (border/shadow/fill contrast) of an empty `contenteditable` box on `rgb`.
 *  Rejects imperceptible faint borders (e.g. `1px solid #eeeeee` on `#fff` [1.16:1]) while preserving
 *  legitimate form borders (`#cbd5e1` [1.48:1], `#ccc` [1.61:1], `#94a3b8` [2.57:1]) and tinted/shadowed editors. */
export function hasPerceptibleEditableFrame(
  rgb: Uint8Array,
  imgW: number,
  imgH: number,
  a: AtomeVisuel,
  vw: number,
  vh: number,
  vvOx: number,
  vvOy: number,
  sx: number,
  sy: number,
): boolean {
  const [absVx, absVy, bw, bh] = a.vpRect;
  const vx = absVx - vvOx;
  const vy = absVy - vvOy;
  const cx0 = Math.max(0, vx);
  const cy0 = Math.max(0, vy);
  const cx1 = Math.min(vw, vx + bw);
  const cy1 = Math.min(vh, vy + bh);
  const visW = cx1 - cx0;
  const visH = cy1 - cy0;
  if (visW < 10 || visH < 10) return false;

  const sampleAt = (px: number, py: number): [number, number, number] | null => {
    if (px < 0 || px >= imgW || py < 0 || py >= imgH) return null;
    const o = (py * imgW + px) * 3;
    return [rgb[o], rgb[o + 1], rgb[o + 2]];
  };

  const midX = Math.round(((cx0 + cx1) * 0.5) * sx);
  const midY = Math.round(((cy0 + cy1) * 0.5) * sy);
  const centerPx = sampleAt(midX, midY);
  if (!centerPx) return false;

  const edgeContrasts = (
    edgeXCss: number,
    edgeYCss: number,
    inDx: number,
    inDy: number,
  ): boolean => {
    const outPx = sampleAt(
      Math.round((edgeXCss - inDx * 4) * sx),
      Math.round((edgeYCss - inDy * 4) * sy),
    );
    const refPx = outPx ?? centerPx;
    if (outPx && perceptuallyContrastsRgb(centerPx[0], centerPx[1], centerPx[2], outPx[0], outPx[1], outPx[2], 1.38, 36)) {
      return true;
    }
    const maxStep = Math.max(2, Math.ceil((a.optique.borderWidth || 1) + 2));
    for (let d = -2; d <= maxStep; d++) {
      const px = Math.round((edgeXCss + inDx * d) * sx);
      const py = Math.round((edgeYCss + inDy * d) * sy);
      const cur = sampleAt(px, py);
      if (!cur) continue;
      if (
        perceptuallyContrastsRgb(cur[0], cur[1], cur[2], refPx[0], refPx[1], refPx[2], 1.38, 36) ||
        perceptuallyContrastsRgb(cur[0], cur[1], cur[2], centerPx[0], centerPx[1], centerPx[2], 1.38, 36)
      ) {
        return true;
      }
    }
    return false;
  };

  const fracs = [0.25, 0.5, 0.75];
  let visibleSides = 0;
  if (fracs.some((f) => edgeContrasts(cx0 + visW * f, cy0, 0, 1))) visibleSides++;
  if (fracs.some((f) => edgeContrasts(cx0 + visW * f, cy1 - 1, 0, -1))) visibleSides++;
  if (fracs.some((f) => edgeContrasts(cx0, cy0 + visH * f, 1, 0))) visibleSides++;
  if (fracs.some((f) => edgeContrasts(cx1 - 1, cy0 + visH * f, -1, 0))) visibleSides++;
  return visibleSides >= 2;
}
