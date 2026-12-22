import type { MediaKind, Rect, Rgba } from "../physics-types";

export function extractCssFuncArgs(raw: string, fnName: string): string | null {
  const prefix = `${fnName}(`;
  if (!raw.startsWith(prefix)) return null;
  const end = raw.indexOf(')', prefix.length);
  if (end < 0) return null;
  const inner = raw.slice(prefix.length, end).trim();
  return inner.length > 0 ? inner : null;
}

export function extractCssRgbaStops(css: string): string[] {
  const out: string[] = [];
  let idx = 0;
  while (idx < css.length) {
    const pRgb = css.indexOf('rgb(', idx);
    const pRgba = css.indexOf('rgba(', idx);
    const start = pRgb < 0 ? pRgba : pRgba < 0 ? pRgb : Math.min(pRgb, pRgba);
    if (start < 0) break;
    const end = css.indexOf(')', start);
    if (end < 0) break;
    if (end > start + 4) out.push(css.slice(start, end + 1));
    idx = end + 1;
  }
  return out;
}

export function isCssClipHidden(clipPath: string, clip: string): boolean {
  const cp = (clipPath || '').trim().toLowerCase();
  if (cp && cp !== 'none') {
    const cm = /^circle\(\s*([+-]?\d+(?:\.\d+)?)(px|%|em|rem)?/.exec(cp);
    if (cm) {
      const r = Number.parseFloat(cm[1]);
      if (Number.isFinite(r) && (r <= 0 || (cm[2] === '%' ? r <= 0.5 : r <= 1.5))) return true;
    }
    const em = /^ellipse\(\s*([+-]?\d+(?:\.\d+)?)(px|%|em|rem)?\s+([+-]?\d+(?:\.\d+)?)(px|%|em|rem)?/.exec(cp);
    if (em) {
      const rx = Number.parseFloat(em[1]);
      const ry = Number.parseFloat(em[3]);
      if ((Number.isFinite(rx) && rx <= 1.5) || (Number.isFinite(ry) && ry <= 1.5)) return true;
    }
    const insetArgs = extractCssFuncArgs(cp, 'inset');
    if (insetArgs) {
      const argsPart = insetArgs.split(/\bround\b/)[0].trim();
      const toks = argsPart.split(/\s+/).filter(Boolean);
      const pcts = toks.map((t) => (t.endsWith('%') ? Number.parseFloat(t) : null));
      if (toks.length === 1 && pcts[0] !== null && pcts[0] >= 49.5) return true;
      if (toks.length === 2) {
        if ((pcts[0] !== null && pcts[0] >= 49.5) || (pcts[1] !== null && pcts[1] >= 49.5)) return true;
      }
      if (toks.length >= 3) {
        const tP = pcts[0] ?? 0;
        const rP = pcts[1] ?? 0;
        const bP = pcts[2] ?? tP;
        const lP = toks.length >= 4 ? (pcts[3] ?? rP) : rP;
        if (tP + bP >= 95 || lP + rP >= 95) return true;
      }
      if (pcts.some((p) => p !== null && p >= 95)) return true;
    }
    const polyArgs = extractCssFuncArgs(cp, 'polygon');
    if (polyArgs) {
      let body = polyArgs;
      if (/^(?:nonzero|evenodd)\s*,/.test(body)) {
        body = body.slice(body.indexOf(',') + 1).trim();
      }
      const pts = body.split(',').map((s) => s.trim().split(/\s+/));
      if (pts.length >= 2) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        let ok = true;
        for (const pair of pts) {
          if (pair.length < 2) { ok = false; break; }
          const x = Number.parseFloat(pair[0]);
          const y = Number.parseFloat(pair[1]);
          if (!Number.isFinite(x) || !Number.isFinite(y)) { ok = false; break; }
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        if (ok && (maxX - minX <= 2 || maxY - minY <= 2)) return true;
      }
    }
    const rectArgs = extractCssFuncArgs(cp, 'rect');
    if (rectArgs) {
      const nums = rectArgs.match(/-?\d+(?:\.\d+)?/g);
      if (nums && nums.length >= 4) {
        const [t, r, b, l] = nums.map(Number);
        if (Math.abs(r - l) <= 2 || Math.abs(b - t) <= 2) return true;
      }
    }
    const xywhArgs = extractCssFuncArgs(cp, 'xywh');
    if (xywhArgs) {
      const nums = xywhArgs.match(/-?\d+(?:\.\d+)?/g);
      if (nums && nums.length >= 4) {
        const w = Number(nums[2]);
        const h = Number(nums[3]);
        if (w <= 2 || h <= 2) return true;
      }
    }
  }
  const cl = (clip || '').trim().toLowerCase();
  if (cl && cl !== 'auto' && cl.startsWith('rect(')) {
    const nums = cl.match(/-?\d+(?:\.\d+)?/g);
    if (nums && nums.length >= 4) {
      const [t, r, b, l] = nums.map(Number);
      if (Math.abs(r - l) <= 2 || Math.abs(b - t) <= 2) return true;
    }
  }
  return false;
}

export function isCssFilterHidden(filter: string): boolean {
  const f = (filter || '').trim().toLowerCase();
  if (!f || f === 'none') return false;
  const opM = /\bopacity\(\s*([+-]?\d+(?:\.\d+)?)(%?)\s*\)/.exec(f);
  if (opM) {
    const v = Number.parseFloat(opM[1]);
    if (Number.isFinite(v) && (opM[2] === '%' ? v < 8 : v < 0.08)) return true;
  }
  const ctM = /\bcontrast\(\s*([+-]?\d+(?:\.\d+)?)(%?)\s*\)/.exec(f);
  if (ctM) {
    const v = Number.parseFloat(ctM[1]);
    if (Number.isFinite(v) && (ctM[2] === '%' ? v < 8 : v < 0.08)) return true;
  }
  const blM = /\bblur\(\s*([+-]?\d+(?:\.\d+)?)px\s*\)/.exec(f);
  if (blM) {
    const v = Number.parseFloat(blM[1]);
    if (Number.isFinite(v) && v >= 8) return true;
  }
  return false;
}

export function isCssTransformHidden(transform: string): boolean {
  const tr = (transform || '').trim().toLowerCase();
  if (!tr || tr === 'none') return false;
  const m2Args = extractCssFuncArgs(tr, 'matrix');
  if (m2Args) {
    const n = m2Args.split(',').map((s) => Number.parseFloat(s.trim()));
    if (n.length >= 4 && n.every((v) => Number.isFinite(v))) {
      const sx = Math.hypot(n[0], n[1]);
      const sy = Math.hypot(n[2], n[3]);
      if (sx < 0.08 || sy < 0.08) return true;
    }
  }
  const m3Args = extractCssFuncArgs(tr, 'matrix3d');
  if (m3Args) {
    const n = m3Args.split(',').map((s) => Number.parseFloat(s.trim()));
    if (n.length >= 16 && n.every((v) => Number.isFinite(v))) {
      const sx = Math.hypot(n[0], n[1], n[2]);
      const sy = Math.hypot(n[4], n[5], n[6]);
      const area2d = Math.abs(n[0] * n[5] - n[1] * n[4]);
      if (sx < 0.08 || sy < 0.08 || area2d < 0.01) return true;
    }
  }
  return false;
}

export function isCssMaskHidden(maskImg: string): boolean {
  const m = (maskImg || '').trim().toLowerCase();
  if (!m || m === 'none') return false;
  if (/gradient\(\s*(?:rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)|transparent)\s*,\s*(?:rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)|transparent)\s*\)/.test(m)) {
    return true;
  }
  return false;
}

export function isTextIndentOffscreen(textIndent: string): boolean {
  if (!textIndent) return false;
  const v = Number.parseFloat(textIndent);
  return Number.isFinite(v) && Math.abs(v) >= 500;
}

export const BLANC: Rgba = [255, 255, 255, 1];
export const NOIR: Rgba = [0, 0, 0, 1];

function parseCssChannel(tok: string, maxVal: number): number {
  const t = tok.trim();
  if (!t || t === 'none') return 0;
  if (t.endsWith('%')) return (Number.parseFloat(t) || 0) * 0.01 * maxVal;
  return Number.parseFloat(t) || 0;
}

function parseCssAlpha(tok: string | undefined): number {
  if (!tok) return 1;
  const t = tok.trim();
  if (!t || t === 'none') return 0;
  const v = t.endsWith('%') ? (Number.parseFloat(t) || 0) * 0.01 : Number.parseFloat(t);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
}

function parseCssAngleDeg(tok: string): number {
  const t = tok.trim().toLowerCase();
  if (!t || t === 'none') return 0;
  const v = Number.parseFloat(t) || 0;
  if (t.endsWith('rad')) return (v * 180) / Math.PI;
  if (t.endsWith('turn')) return v * 360;
  if (t.endsWith('grad')) return v * 0.9;
  return v;
}

function linearToSrgb255(c: number): number {
  const clamped = Math.max(0, Math.min(1, c));
  const enc = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(enc * 255)));
}

function oklabToSrgbRgba(L: number, a: number, b: number, alpha: number): Rgba {
  // Exact Björn Ottosson Oklab → LMS → linear sRGB → sRGB conversion (CSS Color Level 4)
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const rLin = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return [linearToSrgb255(rLin), linearToSrgb255(gLin), linearToSrgb255(bLin), alpha];
}

function labD50ToSrgbRgba(L: number, a: number, b: number, alpha: number): Rgba {
  // CIE Lab (D50) → XYZ D50 → Bradford → XYZ D65 → linear sRGB → sRGB (CSS Color Level 4)
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const eps = 216 / 24389;
  const kappa = 24389 / 27;
  const xr = fx * fx * fx > eps ? fx * fx * fx : (116 * fx - 16) / kappa;
  const yr = L > kappa * eps ? fy * fy * fy : L / kappa;
  const zr = fz * fz * fz > eps ? fz * fz * fz : (116 * fz - 16) / kappa;
  const X50 = xr * 0.96422;
  const Y50 = yr * 1.0;
  const Z50 = zr * 0.82521;
  // Bradford D50 → D65
  const X65 = 0.9555766 * X50 - 0.0230393 * Y50 + 0.0631636 * Z50;
  const Y65 = -0.0282895 * X50 + 1.0099416 * Y50 + 0.0210077 * Z50;
  const Z65 = 0.0122982 * X50 - 0.0204830 * Y50 + 1.3299098 * Z50;
  const rLin = 3.2404542 * X65 - 1.5371385 * Y65 - 0.4985314 * Z65;
  const gLin = -0.9692660 * X65 + 1.8760108 * Y65 + 0.0415560 * Z65;
  const bLin = 0.0556434 * X65 - 0.2040259 * Y65 + 1.0572252 * Z65;
  return [linearToSrgb255(rLin), linearToSrgb255(gLin), linearToSrgb255(bLin), alpha];
}

function splitCssColorArgs(inner: string, expectedComps = 3): { comps: string[]; alphaTok?: string } {
  const slashIdx = inner.indexOf('/');
  const main = (slashIdx >= 0 ? inner.slice(0, slashIdx) : inner).trim();
  const alphaTok = slashIdx >= 0 ? inner.slice(slashIdx + 1).trim() : undefined;
  const comps = main.includes(',')
    ? main.split(',').map((s) => s.trim()).filter(Boolean)
    : main.split(/\s+/).filter(Boolean);
  if (!alphaTok && comps.length >= expectedComps + 1) {
    return { comps: comps.slice(0, expectedComps), alphaTok: comps[expectedComps] };
  }
  return { comps, alphaTok };
}

/**
 * Parse TOUTE couleur CSS Color Level 4 moderne (`rgb/rgba`, `hsl/hsla`, `hwb`,
 * `oklch`, `oklab`, `lab`, `lch`, `color(srgb|srgb-linear|display-p3|...)`, `#hex`, `transparent`).
 * Retourne `null` si la syntaxe est inconnue/composite (ex. `color-mix(...)`) afin que
 * l'appelant ne confonde JAMAIS une couleur moderne opaque avec `transparent` (`alpha = 0`) !
 */
export function parseCssColorOrNull(raw: string): Rgba | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'none') return null;
  if (s === 'transparent') return [0, 0, 0, 0];

  // #rgb / #rgba / #rrggbb / #rrggbbaa
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      const r = Number.parseInt(h[0] + h[0], 16);
      const g = Number.parseInt(h[1] + h[1], 16);
      const b = Number.parseInt(h[2] + h[2], 16);
      const a = h.length === 4 ? Number.parseInt(h[3] + h[3], 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b, a];
    } else if (h.length === 6 || h.length === 8) {
      const r = Number.parseInt(h.slice(0, 2), 16);
      const g = Number.parseInt(h.slice(2, 4), 16);
      const b = Number.parseInt(h.slice(4, 6), 16);
      const a = h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return [r, g, b, a];
    }
    return null;
  }

  const fnMatch = /^([a-z0-9-]+)\((.+)\)$/i.exec(s);
  if (!fnMatch) return null;
  const fn = fnMatch[1];
  const inner = fnMatch[2].trim();

  if (fn === 'rgb' || fn === 'rgba') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const r = Math.max(0, Math.min(255, parseCssChannel(comps[0], 255)));
    const g = Math.max(0, Math.min(255, parseCssChannel(comps[1], 255)));
    const b = Math.max(0, Math.min(255, parseCssChannel(comps[2], 255)));
    return [r, g, b, parseCssAlpha(alphaTok)];
  }

  if (fn === 'oklch') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const L = Math.max(0, Math.min(1, parseCssChannel(comps[0], 1)));
    const C = Math.max(0, parseCssChannel(comps[1], 0.4));
    const H = (parseCssAngleDeg(comps[2]) * Math.PI) / 180;
    return oklabToSrgbRgba(L, C * Math.cos(H), C * Math.sin(H), parseCssAlpha(alphaTok));
  }

  if (fn === 'oklab') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const L = Math.max(0, Math.min(1, parseCssChannel(comps[0], 1)));
    const a = parseCssChannel(comps[1], 0.4);
    const b = parseCssChannel(comps[2], 0.4);
    return oklabToSrgbRgba(L, a, b, parseCssAlpha(alphaTok));
  }

  if (fn === 'lab') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const L = Math.max(0, Math.min(100, parseCssChannel(comps[0], 100)));
    const a = parseCssChannel(comps[1], 125);
    const b = parseCssChannel(comps[2], 125);
    return labD50ToSrgbRgba(L, a, b, parseCssAlpha(alphaTok));
  }

  if (fn === 'lch') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const L = Math.max(0, Math.min(100, parseCssChannel(comps[0], 100)));
    const C = Math.max(0, parseCssChannel(comps[1], 150));
    const H = (parseCssAngleDeg(comps[2]) * Math.PI) / 180;
    return labD50ToSrgbRgba(L, C * Math.cos(H), C * Math.sin(H), parseCssAlpha(alphaTok));
  }

  if (fn === 'hsl' || fn === 'hsla') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const h = ((parseCssAngleDeg(comps[0]) % 360) + 360) % 360;
    const sat = Math.max(0, Math.min(1, parseCssChannel(comps[1], 1)));
    const lig = Math.max(0, Math.min(1, parseCssChannel(comps[2], 1)));
    const c = (1 - Math.abs(2 * lig - 1)) * sat;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = lig - c / 2;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255), parseCssAlpha(alphaTok)];
  }

  if (fn === 'hwb') {
    const { comps, alphaTok } = splitCssColorArgs(inner);
    if (comps.length < 3) return null;
    const h = ((parseCssAngleDeg(comps[0]) % 360) + 360) % 360;
    let w = Math.max(0, Math.min(1, parseCssChannel(comps[1], 1)));
    let bk = Math.max(0, Math.min(1, parseCssChannel(comps[2], 1)));
    if (w + bk > 1) { const sum = w + bk; w /= sum; bk /= sum; }
    const x = 1 - Math.abs(((h / 60) % 2) - 1);
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = 1; g = x; }
    else if (h < 120) { r = x; g = 1; }
    else if (h < 180) { g = 1; b = x; }
    else if (h < 240) { g = x; b = 1; }
    else if (h < 300) { r = x; b = 1; }
    else { r = 1; b = x; }
    const f = 1 - w - bk;
    return [Math.round((r * f + w) * 255), Math.round((g * f + w) * 255), Math.round((b * f + w) * 255), parseCssAlpha(alphaTok)];
  }

  if (fn === 'color') {
    const { comps, alphaTok } = splitCssColorArgs(inner, 4);
    if (comps.length < 4) return null;
    const space = comps[0];
    const c1 = parseCssChannel(comps[1], 1);
    const c2 = parseCssChannel(comps[2], 1);
    const c3 = parseCssChannel(comps[3], 1);
    const a = parseCssAlpha(alphaTok);
    if (space === 'srgb' || space === 'display-p3' || space === 'a98-rgb' || space === 'prophoto-rgb' || space === 'rec2020') {
      if (space === 'display-p3') {
        const toLin = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
        const rP = toLin(c1), gP = toLin(c2), bP = toLin(c3);
        const rLin = 1.2249401 * rP - 0.2249404 * gP;
        const gLin = -0.0420569 * rP + 1.0420571 * gP;
        const bLin = -0.0196376 * rP - 0.0786361 * gP + 1.0982735 * bP;
        return [linearToSrgb255(rLin), linearToSrgb255(gLin), linearToSrgb255(bLin), a];
      }
      return [Math.max(0, Math.min(255, Math.round(c1 * 255))), Math.max(0, Math.min(255, Math.round(c2 * 255))), Math.max(0, Math.min(255, Math.round(c3 * 255))), a];
    }
    if (space === 'srgb-linear') {
      return [linearToSrgb255(c1), linearToSrgb255(c2), linearToSrgb255(c3), a];
    }
    return null;
  }

  return null;
}

/** Parse toute couleur CSS Color Level 4 (`rgb`, `oklch`, `oklab`, `lab`, `lch`, `hsl`, `hwb`, `color(srgb|display-p3)`, `#hex`) ou `transparent`. */
export function parseRgba(raw: string): Rgba {
  return parseCssColorOrNull(raw) ?? [0, 0, 0, 0];
}

/** Composition Porter-Duff `fg` sur `bg` opaque. */
export function compositeOver(fg: Rgba, bg: Rgba): Rgba {
  const a = fg[3];
  if (a >= 0.999) return [fg[0], fg[1], fg[2], 1];
  if (a <= 0.001) return [bg[0], bg[1], bg[2], bg[3]];
  const inv = 1 - a;
  const outA = a + bg[3] * inv;
  if (outA <= 0.001) return [0, 0, 0, 0];
  return [
    (fg[0] * a + bg[0] * bg[3] * inv) / outA,
    (fg[1] * a + bg[1] * bg[3] * inv) / outA,
    (fg[2] * a + bg[2] * bg[3] * inv) / outA,
    outA,
  ];
}

function srgbLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Luminance relative WCAG 2.1 ∈ [0, 1]. */
export function relativeLuminance(c: Rgba): number {
  return 0.2126 * srgbLinear(c[0]) + 0.7152 * srgbLinear(c[1]) + 0.0722 * srgbLinear(c[2]);
}

/** Ratio de contraste WCAG ∈ [1, 21]. */
export function contrastRatio(c1: Rgba, c2: Rgba): number {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

/** Distance perceptuelle pondérée (redmean) normalisée ∈ [0, 1]. */
export function colorDelta(c1: Rgba, c2: Rgba): number {
  const rmean = (c1[0] + c2[0]) * 0.5;
  const dr = c1[0] - c2[0];
  const dg = c1[1] - c2[1];
  const db = c1[2] - c2[2];
  const dist = Math.sqrt((2 + rmean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rmean) / 256) * db * db);
  return Math.min(1, dist / 765);
}

/** Conversion RGB → HSV (h ∈ [0..360), s ∈ [0..1], v ∈ [0..1]). */
function rgbToHsv(c: Rgba): [number, number, number] {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, s, max];
}

/** Signaux chromatiques purs (zéro mot, zéro langue) : rouge / vert / couleur d'accent. */
export function chromaticSignals(fg: Rgba, bg: Rgba, ownBgAlpha: number, borderColor: Rgba, hasBorder: boolean): {
  redSalience: number;
  greenSalience: number;
  accentSalience: number;
} {
  const score = (c: Rgba, weight: number) => {
    const [h, s, v] = rgbToHsv(c);
    if (s < 0.25 || v < 0.2) return { red: 0, green: 0, accent: 0 };
    const sat = Math.min(1, (s - 0.2) / 0.65) * Math.min(1, (v - 0.15) / 0.6) * weight;
    const isRed = h <= 20 || h >= 338;
    const isGreen = h >= 85 && h <= 165;
    return {
      red: isRed ? sat : 0,
      green: isGreen ? sat : 0,
      accent: sat,
    };
  };
  const sFg = score(fg, 0.9);
  const sBg = ownBgAlpha > 0.35 ? score(bg, ownBgAlpha) : { red: 0, green: 0, accent: 0 };
  const sBd = hasBorder && borderColor[3] > 0.35 ? score(borderColor, 0.85) : { red: 0, green: 0, accent: 0 };
  return {
    redSalience: Math.min(1, Math.max(sFg.red, sBg.red, sBd.red)),
    greenSalience: Math.min(1, Math.max(sFg.green, sBg.green, sBd.green)),
    accentSalience: Math.min(1, Math.max(sBg.accent, sBd.accent * 0.8, sFg.accent * 0.6)),
  };
}

// ── Utilitaires géométriques ────────────────────────────────────────────────

export function rectArea(r: Rect): number {
  return Math.max(0, r[2]) * Math.max(0, r[3]);
}

export function intersectionArea(a: Rect, b: Rect): number {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  return x2 > x1 && y2 > y1 ? (x2 - x1) * (y2 - y1) : 0;
}

export function intersectRect(a: Rect, b: Rect): Rect | null {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  return x2 > x1 && y2 > y1 ? [x1, y1, x2 - x1, y2 - y1] : null;
}

export function rectContains(outer: Rect, inner: Rect, tol = 4): boolean {
  return (
    inner[0] >= outer[0] - tol &&
    inner[1] >= outer[1] - tol &&
    inner[0] + inner[2] <= outer[0] + outer[2] + tol &&
    inner[1] + inner[3] <= outer[1] + outer[3] + tol
  );
}

// ── Parsing colonnaire DOMSnapshot → ChampPhysique ──────────────────────────

export const NATIVE_INPUT_TAGS = new Set(['INPUT', 'TEXTAREA']);
export const NATIVE_CHECK_TYPES = new Set(['checkbox', 'radio']);
export const NATIVE_BTN_INPUT_TYPES = new Set(['submit', 'button', 'reset', 'image']);
export const CARD_TOOLTIP_NOT_DROPDOWN_RE = /(?:note de l['’][ée]tablissement|partenaire pr[ée]f[ée]r[ée]|quartier pl[ée]biscit[ée]|sauvegarder .+ dans une liste|d[ée]tails de l['’][ée]valuation|star rating|preferred partner)/i;
export const IGNORED_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'META', 'LINK', 'HEAD', 'TITLE', 'TEMPLATE', 'BR', 'HR', 'WBR', 'SOURCE', 'TRACK', 'PARAM', 'COL', 'COLGROUP']);
export const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'OPTION', 'LABEL']);
export const INLINE_WRAP_TAGS = new Set(['A', 'SPAN', 'EM', 'STRONG', 'B', 'I', 'MARK', 'SMALL', 'CODE', 'ABBR', 'CITE', 'TIME', 'Q']);
export const INLINE_TEXT_TAGS = new Set([
  'A', 'SPAN', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'CODE', 'SUP', 'SUB', 'SMALL', 'MARK',
  'ABBR', 'CITE', 'TIME', 'DATA', 'KBD', 'SAMP', 'VAR', 'Q', 'DFN', 'BDI', 'BDO', 'WBR',
  'BR', 'MATH', 'MI', 'MO', 'MN', 'MS', 'MTEXT', 'MROW', 'MSUP', 'MSUB', 'MFRAC',
]);
export const PROSE_BLOCK_TAGS = new Set(['P', 'DD', 'BLOCKQUOTE', 'FIGCAPTION']);
export const PROSE_CELL_TAGS = new Set(['LI', 'TD', 'DIV', 'ARTICLE', 'SECTION']);
export const PROSE_STOP_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BUTTON', 'FORM']);
export const EDITORIAL_HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
export const CHEVRON_GLYPH_RE = /[▾⌄▼↕⌵⏷]/;
export const BG_IMAGE_TAGS = new Set(['DIV', 'A', 'FIGURE', 'SECTION', 'SPAN', 'LI', 'ARTICLE', 'HEADER']);
export const CLICK_ATTRS = new Set(['onclick', 'onmousedown', 'onpointerdown', 'jsaction', 'ng-click', '@click', 'v-on:click', 'data-action', 'data-onclick']);
export const SCROLL_VALUES = new Set(['auto', 'scroll']);

export const IMG_PLACEHOLDER_RE = /^(?:data:image\/(?:gif|svg)|javascript:|about:blank)|(?:^|\/)(?:blank|spacer|pixel|transparent|placeholder|loading|spinner|1x1|clear)\.(?:gif|png|jpg|jpeg|webp|svg)(?:[?#]|$)/i;
export const DROPDOWN_DISCLOSURE_RE = /^(?:tout\s+afficher|afficher\s+(?:plus|moins|\/|tout)|masquer|voir\s+(?:plus|moins|tout)|show\s+(?:more|less|all)|hide|expand|collapse|read\s+more|en\s+savoir\s+plus|d[ée]plier|replier|plus\s+d['’]options|moins\s+d['’]options)/i;
export const DROPDOWN_CUE_RE = /(?:^trier par\b|^sort by\b|\b\d{1,3} adultes?[ ·,]|\b\d{1,3} adults?[ ·,]|\b\d{1,3} langues?\b|\b\d{1,3} languages?\b|\b(?:langue|language|devise|currency|voyageurs?|guests?|passagers?|passengers?|choisir une langue|select (?:language|currency))\b|[▾⌄▼↕])/i;
export const DROPDOWN_TESTID_RE = /(?:dropdown|sorter|occupancy|guests|select|picker|menu-trigger|currency|language)/i;

export function estUrlImagePlaceholder(u: string): boolean {
  const s = u.trim();
  if (!s || s.length > 900) return true;
  if (IMG_PLACEHOLDER_RE.test(s)) return true;
  if (/^data:image\/[^;]+;base64,/i.test(s) && s.length < 220) return true;
  return false;
}

/** Sélectionne la meilleure URL d'un attribut `srcset` (privilégie 400w..1200w ou 2x plutôt que le premier thumbnail minuscule). */
export function choisirMeilleurSrcset(srcset: string): string {
  if (!srcset) return '';
  const entries: Array<{ url: string; score: number }> = [];
  // Découpage robuste tolérant les virgules dans les URLs CDN (ex. Cloudinary `w_400,q_auto`) :
  // sépare sur `,` suivi d'un espace et d'une nouvelle URL (`http`, `/`, `data:` ou chemin sans espace)
  const parts = srcset.split(/,\s+(?=(?:https?:\/\/|\/\/|\/|[^,\s]+\.(?:jpe?g|png|webp|avif|gif)))/i);
  for (const rawPart of parts) {
    const tokens = rawPart.trim().split(/\s+/);
    const url = (tokens[0] || '').trim();
    if (!url || estUrlImagePlaceholder(url)) continue;
    const desc = (tokens[1] || '').toLowerCase();
    let score = 500;
    if (desc.endsWith('w')) {
      const w = Number.parseInt(desc, 10) || 0;
      if (w >= 400 && w <= 1200) score = 1000 - Math.abs(w - 720) * 0.5;
      else if (w > 1200) score = 700 - Math.min(300, (w - 1200) * 0.1);
      else score = w;
    } else if (desc.endsWith('x')) {
      const d = Number.parseFloat(desc) || 1;
      score = d >= 1.5 && d <= 2.5 ? 920 : 600 + d * 100;
    }
    entries.push({ url, score });
  }
  if (!entries.length) return '';
  entries.sort((a, b) => b.score - a.score);
  return entries[0].url;
}

/** Extrait l'URL réelle d'un style CSS `background-image: url("...")` (rejette dégradés & SVG icônes). */
export function extraireBgImageUrl(raw: string): string {
  if (!raw || raw === 'none') return '';
  const low = raw.toLowerCase();
  const start = low.indexOf('url(');
  if (start < 0) return '';
  const end = raw.indexOf(')', start + 4);
  if (end < 0) return '';
  let u = raw.slice(start + 4, end).trim();
  if ((u.startsWith('"') && u.endsWith('"')) || (u.startsWith("'") && u.endsWith("'"))) {
    u = u.slice(1, -1).trim();
  }
  if (!u || estUrlImagePlaceholder(u) || /\.svg(?:[?#]|$)/i.test(u)) return '';
  return u;
}

/** Classifie la nature visuelle réelle d'une image par ses dimensions, ratio, rayon et indices d'URL/alt. */
export function classifierMediaKind(imgSrc: string, nameHint: string, rect: Rect, borderRadius: number): MediaKind {
  const w = rect[2];
  const h = rect[3];
  const minDim = Math.min(w, h);
  const maxDim = Math.max(w, h);
  const aspect = maxDim / Math.max(1, minDim);
  const urlAlt = `${imgSrc} ${nameHint}`.toLowerCase();
  const isSvg = /\.svg(?:[?#]|$)/i.test(imgSrc);

  if (w < 44 || h < 44) return 'icon';
  if (isSvg && (w < 140 || h < 100)) {
    return /\b(?:logo|brand|wordmark)\b/.test(urlAlt) || (rect[1] < 110 && aspect >= 1.8) ? 'logo' : 'icon';
  }
  if (/\b(?:icon|sprite|flag|chevron|arrow|spinner|emoji|favicon|badge[-_]?icon)\b/.test(urlAlt) && maxDim <= 96) {
    return 'icon';
  }
  if (/\b(?:logo|brand|wordmark)\b/.test(urlAlt) || (rect[1] < 110 && h <= 64 && aspect >= 2.0 && w <= 280)) {
    return 'logo';
  }
  if (
    (borderRadius >= minDim * 0.42 && w <= 110 && h <= 110 && aspect <= 1.25) ||
    (/\b(?:avatar|profile[-_]?pic|userpic|gravatar)\b/.test(urlAlt) && maxDim <= 140)
  ) {
    return 'avatar';
  }
  if ((w >= 380 && h >= 200) || (w >= 260 && h >= 240 && rect[1] < 900)) return 'hero';
  if (aspect > 5.0 && minDim < 60) return 'icon';
  return 'photo';
}

export function rareBoolSet(rb: unknown): Set<number> {
  const out = new Set<number>();
  const idx = (rb as { index?: unknown[] } | undefined)?.index;
  if (Array.isArray(idx)) for (const x of idx) if (typeof x === 'number') out.add(x);
  return out;
}

export function rareStringMap(rs: unknown, strings: string[]): Map<number, string> {
  const out = new Map<number, string>();
  const r = rs as { index?: unknown[]; value?: unknown[] } | undefined;
  if (!Array.isArray(r?.index) || !Array.isArray(r?.value)) return out;
  for (let i = 0; i < r.index.length && i < r.value.length; i++) {
    const ni = r.index[i];
    const vi = r.value[i];
    if (typeof ni === 'number' && typeof vi === 'number' && typeof strings[vi] === 'string') {
      out.set(ni, strings[vi]);
    }
  }
  return out;
}

export function rareIntMap(ri: unknown): Map<number, number> {
  const out = new Map<number, number>();
  const r = ri as { index?: unknown[]; value?: unknown[] } | undefined;
  if (!Array.isArray(r?.index) || !Array.isArray(r?.value)) return out;
  for (let i = 0; i < r.index.length && i < r.value.length; i++) {
    const ni = r.index[i];
    const vi = r.value[i];
    if (typeof ni === 'number' && typeof vi === 'number') {
      out.set(ni, vi);
    }
  }
  return out;
}

export function pxNum(s: string): number {
  if (!s || s === '0px') return 0;
  const v = Number.parseFloat(s);
  return Number.isFinite(v) ? v : 0;
}

export function parseFontWeight(s: string): number {
  if (!s) return 400;
  if (s === 'bold' || s === 'bolder') return 700;
  if (s === 'lighter') return 300;
  if (s === 'normal') return 400;
  const n = Number.parseInt(s, 10);
  return Number.isFinite(n) ? Math.max(100, Math.min(900, n)) : 400;
}

export function sameStyle(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function sameRgba(a: Rgba, b: Rgba): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}
