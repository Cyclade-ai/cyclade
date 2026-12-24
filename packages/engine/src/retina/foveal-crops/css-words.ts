import { cssWords, domTexts } from '../control-identity';
import type { DecodedRgbImage } from '../crop-types';
import type { AtomeVisuel, ChampPhysique } from '../physics-types';
import type { CssWords } from '../evidence-store';
import { resolveScreenshotViewport } from './pixel-metrics';

/**
 * Words written in CSS stand beside a text of the page: "Price" (::before) and "12,50". Each is judged on its own
 * pixels. The text of the page keeps the check it always had, so a covered label cannot take the value with it, and
 * a visible value cannot vouch for a covered label.
 */
export function setCssWordsAside(champ: ChampPhysique): Map<AtomeVisuel, string> {
  const aside = new Map<AtomeVisuel, string>();
  for (const a of champ.atomes) {
    const plain = domTexts.get(a);
    if (!a?.inViewport || !plain || !a.texte || a.texte === plain || !cssWords.get(a)?.length) continue;
    aside.set(a, a.texte);
    a.texte = plain;
  }
  return aside;
}

export function restoreCssWords(img: DecodedRgbImage, champ: ChampPhysique, aside: Map<AtomeVisuel, string>): void {
  if (!aside.size) return;
  const { vvOx, vvOy, sx, sy } = resolveScreenshotViewport(img, champ);
  for (const [a, full] of aside) {
    if (a.opticallyInvisible || a.texte !== domTexts.get(a)) continue;
    // `docRect` and `vpRect` differ by the scroll position and by the frame.
    const dx = a.vpRect[0] - a.docRect[0] - vvOx, dy = a.vpRect[1] - a.docRect[1] - vvOy;
    let text = full;
    for (const w of cssWords.get(a)!) {
      if (isPainted(img, w, dx, dy, sx, sy)) continue;
      // Only the word that cannot be seen goes, when its place is certain.
      const parts = text.split(w.text);
      text = parts.length === 2 && !a.texte.includes(w.text) ? parts.map((part) => part.trim()).filter(Boolean).join(' ') : a.texte;
      if (text === a.texte) break;
    }
    a.texte = text;
  }
}

function isPainted(img: DecodedRgbImage, { text, rect, color }: CssWords, dx: number, dy: number, sx: number, sy: number): boolean {
  const x0 = Math.floor((rect[0] + dx) * sx), y0 = Math.floor((rect[1] + dy) * sy);
  const x1 = Math.ceil((rect[0] + rect[2] + dx) * sx), y1 = Math.ceil((rect[1] + rect[3] + dy) * sy);
  // Outside the picture there is nothing to judge, as for any text below the fold.
  if (x0 < 0 || y0 < 0 || x1 > img.width || y1 > img.height) return true;
  const { rgb, width } = img;
  const counts = new Map<number, number>();
  let surface = -1, most = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const p = (y * width + x) * 3;
    const key = (rgb[p] << 16) | (rgb[p + 1] << 8) | rgb[p + 2];
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    // Bold words on a gradient can have more pixels than any one colour behind them.
    if (n > most && [16, 8, 0].reduce((sum, bits, c) => sum + (((key >> bits) & 255) - color[c]) ** 2, 0) >= 40 * 40) { most = n; surface = key; }
  }
  if (surface < 0) return false;
  const back = [surface >> 16, (surface >> 8) & 255, surface & 255];
  const axis = [0, 1, 2].map((c) => color[c] - back[c]);
  const length2 = axis.reduce((sum, v) => sum + v * v, 0);
  if (length2 < 40 * 40) return false;
  // Ink is a mix of the text colour and the surface. Bars and gradients repeat the same row.
  const rows = new Set<number>();
  let ink = 0, left = x1, right = x0;
  for (let y = y0; y < y1; y++) {
    let pattern = 0, hits = 0;
    for (let x = x0; x < x1; x++) {
      const p = (y * width + x) * 3;
      const t = axis.reduce((sum, v, c) => sum + (rgb[p + c] - back[c]) * v, 0) / length2;
      if (t < 0.4 || t > 1.15 || axis.some((v, c) => Math.abs(rgb[p + c] - back[c] - t * v) > 40)) continue;
      pattern = Math.imul(pattern, 31) + x + 1;
      hits++;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
    if (hits) rows.add(pattern);
    ink += hits;
  }
  const signs = [...text.replace(/\s/g, '')].length;
  // The words must take their normal room: letters drawn over each other cannot be read.
  const room = Math.min(signs * 0.22 * rect[3], rect[2] * 0.9) * sx * 0.6;
  // "LI" and "III" are made of strokes that repeat the same row.
  const upright = /^[\sIiLlTtHJj1|]+$/.test(text);
  return rows.size >= (upright ? 1 : 3) && ink >= Math.max(5, signs * 2) * Math.min(sx, sy) && ink <= (x1 - x0) * (y1 - y0) * 0.6 && right - left >= Math.min(room, (x1 - x0) * 0.5);
}
