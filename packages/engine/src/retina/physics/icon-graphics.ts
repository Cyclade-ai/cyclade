import { intersectionArea, pxNum } from "./css-optics";
import type { DocFullState } from "./doc-helpers";
import type { Rect } from "../physics-types";
import type { RawNodeInfo } from "./raw-types";

/**
 * Lazily indexes visible `#text` layout runs (`DOMSnapshot` tight glyph boxes) and checks whether
 * a transparent graphic control overlaps a foreign visible text run within its same opaque paint root.
 * Prevents transparent 1×1 PNG / empty SVG decoys from borrowing underlying page text pixels while
 * preserving transparent icons inside opaque modals/cards over background text.
 */
export function createForeignTextOverlapChecker(d: DocFullState): (r: RawNodeInfo) => boolean {
  let runs: Array<{ parent: number; rect: Rect }> | null = null;
  const isDescendant = (nodeNi: number, ancNi: number): boolean => {
    for (let cur = nodeNi, hop = 0; cur >= 0 && hop < 40; cur = d.parentOf(cur), hop++) {
      if (cur === ancNi) return true;
    }
    return false;
  };
  const ensureRuns = () => {
    if (runs !== null) return runs;
    runs = [];
    for (let k = 0; k < d.niRect.length; k++) {
      if (d.nodeType[k] !== 3) continue;
      const txt = d.niLayoutText[k];
      if (!txt || !txt.trim()) continue;
      const rect = d.niRect[k];
      if (!rect || rect[2] < 2 || rect[3] < 2) continue;
      const p = d.parentOf(k);
      if (p < 0) continue;
      const pt = d.tagOf(p);
      if (pt === 'INPUT' || pt === 'TEXTAREA' || pt === 'OPTION' || pt === 'SCRIPT' || pt === 'STYLE') continue;
      if (d.perceptualHideReason(p)) continue;
      if (d.checkAncestorOverflowClip(p, rect, d.styleAt(p, 4), true).hidden) continue;
      runs.push({ parent: p, rect });
    }
    return runs;
  };
  return (r: RawNodeInfo): boolean => {
    if (r.optique.ownBgAlpha >= 0.95) return false;
    const textRuns = ensureRuns();
    if (textRuns.length === 0) return false;
    let opaqueAnc = -1;
    for (let p = d.parentOf(r.ni), hop = 0; p >= 0 && hop < 32; p = d.parentOf(p), hop++) {
      const pt = d.tagOf(p);
      if (pt === 'BODY' || pt === 'HTML') break;
      if (d.state.snapshotRgba(d.styleAt(p, 11))[3] >= 0.85) {
        opaqueAnc = p;
        break;
      }
    }
    for (const run of textRuns) {
      if (intersectionArea(run.rect, r.docRect) <= 0) continue;
      if (isDescendant(run.parent, r.ni)) continue;
      if (opaqueAnc >= 0 && !isDescendant(run.parent, opaqueAnc)) continue;
      return true;
    }
    return false;
  };
}

/** Checks whether a node carries an explicit CSS `background-image: url(...)` declaration. */
export function hasCssBgUrl(d: DocFullState, ni: number): boolean {
  const bi = d.styleAt(ni, 22);
  return Boolean(bi && bi !== 'none' && bi.includes('url('));
}

/** Checks whether a `::before` / `::after` pseudo-element has a painted icon graphic (bg/mask/border/fill/glyph). */
export function hasPaintedPseudoIcon(d: DocFullState, k: number): boolean {
  const kr = d.niRect[k];
  const validPseudoDim = Boolean(
    kr &&
      ((kr[2] >= 4 && kr[3] >= 4) ||
        (kr[2] >= 8 && kr[3] >= 2) ||
        (kr[3] >= 8 && kr[2] >= 2)),
  );
  if (!kr || !validPseudoDim || kr[2] > 64 || kr[3] > 64) return false;
  const kd = d.styleAt(k, 0);
  const kv = d.styleAt(k, 1);
  if (kd === 'none' || kv === 'hidden' || kv === 'collapse') return false;
  if (d.effOpacity(k) < 0.25) return false;
  if (hasCssBgUrl(d, k)) return true;
  const kmask = d.styleAt(k, 34);
  if (kmask && kmask !== 'none') return true;
  if (
    pxNum(d.styleAt(k, 12)) > 0 ||
    pxNum(d.styleAt(k, 13)) > 0 ||
    pxNum(d.styleAt(k, 14)) > 0 ||
    pxNum(d.styleAt(k, 15)) > 0
  ) {
    return true;
  }
  if (d.state.snapshotRgba(d.styleAt(k, 11))[3] >= 0.5) return true;
  if ((d.niLayoutText[k] || '').trim().length > 0) return true;
  return false;
}

/** Checks whether a small control owns an inline visual icon graphic (SVG, pseudo-icon, icon IMG, or CSS-painted inner span). */
export function hasVisualIconGraphic(d: DocFullState, ni: number): boolean {
  if (hasCssBgUrl(d, ni)) return true;
  const kids = d.childrenByParent[ni];
  if (!kids || kids.length === 0 || kids.length > 4) return false;
  for (const k of kids) {
    const kt = d.tagOf(k);
    if (kt === 'SVG') return true;
    if (kt === '::BEFORE' || kt === '::AFTER') {
      if (hasPaintedPseudoIcon(d, k)) return true;
    }
    if (kt === 'IMG') {
      const kr = d.niRect[k];
      if (kr && kr[2] >= 12 && kr[3] >= 12) return true;
    }
    if (kt === 'SPAN' || kt === 'I' || kt === 'DIV') {
      if (hasCssBgUrl(d, k)) return true;
      const kr = d.niRect[k];
      if (
        kr &&
        kr[2] >= 2 &&
        kr[3] >= 2 &&
        Math.max(kr[2], kr[3]) >= 6 &&
        kr[2] <= 64 &&
        kr[3] <= 64 &&
        d.effOpacity(k) >= 0.4 &&
        d.styleAt(k, 0) !== 'none' &&
        d.styleAt(k, 1) !== 'hidden' &&
        (d.state.snapshotRgba(d.styleAt(k, 11))[3] >= 0.5 ||
          pxNum(d.styleAt(k, 12)) > 0 ||
          pxNum(d.styleAt(k, 13)) > 0 ||
          pxNum(d.styleAt(k, 14)) > 0 ||
          pxNum(d.styleAt(k, 15)) > 0)
      ) {
        return true;
      }
      const gk = d.childrenByParent[k];
      if (
        gk &&
        gk.length <= 2 &&
        gk.some(
          (g) =>
            d.tagOf(g) === 'SVG' ||
            hasCssBgUrl(d, g) ||
            ((d.tagOf(g) === '::BEFORE' || d.tagOf(g) === '::AFTER') && hasPaintedPseudoIcon(d, g)),
        )
      ) {
        return true;
      }
    }
  }
  return false;
}
