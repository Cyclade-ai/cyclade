import type { Rect } from '../physics-types';
import { intersectionArea, isCssClipHidden, rectContains } from './css-optics';
import type { DocFullState } from './doc-helpers';
import type { RawNodeInfo } from './raw-types';

/** Finds the one drawing of an icon button whose words are hidden. */
export function createButtonGlyphs(d: DocFullState) {
  const {
    strAt, nodeType, nodeValue, tagOf, parentOf, shadowOf, directTextByParent, niRect, niPaint, niLayoutText, styleAt, childrenByParent, orderedChildrenByParent, effOpacity, hasBgImageAncestor, ancestorVisualHideReason, parseAttrs, checkAncestorOverflowClip,
  } = d;
  const { vw, vh, scrollX, scrollY, snapshotRgba } = d.state;
  // A transparent control must not borrow a glyph from another element. Bound
  // the extra layout work independently of the size of long or virtual tables.
  let spriteBudget = 32;
  let maskedBudget = 16;
  const collapsedCaption = (k: number): boolean => {
    const box = niRect[k];
    return !!box && box[2] === 0 && box[3] === 0 && tagOf(k) === 'SPAN' && tagOf(parentOf(k)) === 'BUTTON' &&
      styleAt(k, 0) === 'block' && /^(hidden|clip)$/.test(styleAt(k, 19)) &&
      /^(hidden|clip)$/.test(styleAt(k, 20)) && !childrenByParent[k]?.length;
  };
  const isolatedSprite = (r: RawNodeInfo, contents?: Set<number>, masked = false, framed = false): boolean => {
    const dimmed = masked && r.disabled && parseAttrs(r.ni).disabled !== undefined;
    if ((masked ? maskedBudget : spriteBudget) <= 0 || r.frameDepth ||
        (r.pointerNone && !dimmed) || r.optique.opacity < (dimmed ? 0.5 : 0.95) ||
        r.vpRect[0] < 0 || r.vpRect[1] < 0 || r.vpRect[0] + r.vpRect[2] > vw ||
        r.vpRect[1] + r.vpRect[3] > vh || (!framed && (r.optique.hasBorder || r.optique.hasShadow))) return false;
    if (masked) maskedBudget--;
    else spriteBudget--;
    const parents = new Set<number>();
    // Paint order of the nearest opaque surface under the control, such as a
    // fixed header. The page that scrolls below it is not next to the icon.
    let surface = -1;
    for (let k = parentOf(r.ni); k >= 0; k = parentOf(k)) {
      if (parents.has(k) || hasBgImageAncestor(k)) return false;
      parents.add(k);
      const box = niRect[k];
      if (contents && !masked && surface < 0 && box && rectContains(box, r.docRect, 0) && effOpacity(k) >= 0.99 &&
          snapshotRgba(styleAt(k, 11))[3] >= 0.99) surface = niPaint[k] ?? -1;
    }
    for (let k = 0; k < niRect.length; k++) {
      const box = niRect[k];
      if (!box || k === r.ni || intersectionArea(box, r.docRect) <= 0 || parents.has(k) || contents?.has(k)) continue;
      if (nodeType[k] === 3 && parentOf(k) === r.ni && !niLayoutText[k]) continue;
      if (surface >= 0 && (niPaint[k] ?? Infinity) < surface) continue;
      // A scrolling pane may report content above its visible area.
      if (masked && nodeType[k] === 1 && checkAncestorOverflowClip(k, r.docRect, styleAt(k, 4), true).hidden) continue;
      // Blink reports a neighbouring screen-reader caption at its full
      // text width even when its absolute parent clips every pixel.
      if (contents && nodeType[k] === 3) {
        const p = parentOf(k), bounds = niRect[p];
        if (masked && collapsedCaption(p)) continue;
        if (bounds && bounds[2] <= 1 && bounds[3] <= 1 && intersectionArea(bounds, r.docRect) === 0 &&
            styleAt(p, 4) === 'absolute' && styleAt(p, 28) === 'rect(0px, 0px, 0px, 0px)') continue;
      }
      return false;
    }
    return true;
  };
  // A screen-reader caption can be flattened into an icon button's text.
  // Never use the clipped words as a caption. Require one isolated, centered
  // graphic and a separate pixel check before exposing even an unnamed handle.
  const SYMBOL = /^[^\p{L}\p{N}\p{Co}\s]{1,2}$/u;
  /** The bars, the drawing or the single symbol of an icon, as one box. */
  const iconParts = (nis: number[]): { box: Rect; content: number[] } | undefined => {
    const content: number[] = [];
    const boxes: Rect[] = [];
    const visit = (k: number, depth: number): boolean => {
      if (content.length >= 24 || depth > 3) return false;
      content.push(k);
      const box = niRect[k];
      if (nodeType[k] === 3) {
        const text = strAt(nodeValue[k]).trim();
        if (!text) return true;
        if (!box || !SYMBOL.test(text)) return false;
        boxes.push(box);
        return true;
      }
      // A bar is too thin for the usual checks. Its pixels are read later.
      if (styleAt(k, 1) !== 'visible' || effOpacity(k) < 0.5 || ancestorVisualHideReason(k) || hasBgImageAncestor(k)) return false;
      const parts = childrenByParent[k] ?? [];
      if (tagOf(k) === 'SVG') {
        if (!box || !parts.length || parts.length > 16 || parts.some((p) =>
          !/^(?:PATH|RECT|LINE|POLYLINE|POLYGON|CIRCLE|ELLIPSE)$/.test(tagOf(p)) || childrenByParent[p]?.length)) return false;
        boxes.push(box);
        content.push(...parts);
        return true;
      }
      if (!/^(?:SPAN|I|B|EM|DIV|::BEFORE|::AFTER)$/.test(tagOf(k))) return false;
      if (box && box[2] >= 8 && box[3] >= 1 && snapshotRgba(styleAt(k, 11))[3] >= 0.5) boxes.push(box);
      return (orderedChildrenByParent[k] ?? parts).every((p) => visit(p, depth + 1));
    };
    if (!nis.length || !nis.every((k) => visit(k, 0)) || !boxes.length) return;
    const x = Math.min(...boxes.map((q) => q[0])), y = Math.min(...boxes.map((q) => q[1]));
    const right = Math.max(...boxes.map((q) => q[0] + q[2])), bottom = Math.max(...boxes.map((q) => q[1] + q[3]));
    return { box: [x, y, right - x, bottom - y], content };
  };
  const buttonGlyph = (r: RawNodeInfo): { box: Rect; caption: string } | undefined => {
    const kids = childrenByParent[r.ni];
    if (!kids?.length || kids.length > 6 || r.isClipped || r.externalLabelBids?.length || r.buttonCaption ||
        r.hasBgImage || r.disabled || shadowOf(r.ni) === 'closed') return;
    const caption = kids.find(k => /^(?:SPAN|DIV)$/.test(tagOf(k)) && isCssClipHidden(styleAt(k, 27), styleAt(k, 28)));
    if (caption === undefined || childrenByParent[caption]?.length) return;
    const small = niRect[caption];
    if (!small || small[2] > 1 || small[3] > 1) return;
    const nodes = new Set([...(orderedChildrenByParent[r.ni] ?? []), ...kids]);
    nodes.delete(caption);
    const icon = iconParts([...nodes]);
    if (!icon) return;
    const [x, y, w, h] = icon.box;
    const [bx, by, bw, bh] = r.docRect;
    if (w < 8 || h < 8 || w > bw - 6 || h > bh - 6 ||
        // The margins of stacked bars shift the drawing by a few pixels.
        Math.abs(x + w / 2 - bx - bw / 2) > Math.max(2, bw * 0.1) ||
        Math.abs(y + h / 2 - by - bh / 2) > Math.max(2, bh * 0.1)) return;
    const content = new Set([caption, ...icon.content]);
    for (const t of orderedChildrenByParent[caption] ?? []) if (nodeType[t] === 3) content.add(t);
    if (!isolatedSprite(r, content, false, true)) return;
    const words = (orderedChildrenByParent[caption] ?? []).map((t) => (nodeType[t] === 3 ? strAt(nodeValue[t]) : '')).join('');
    return { box: [x - scrollX, y - scrollY, w, h], caption: words };
  };
  // Some icon buttons use a centered pseudo-element as their only paint.
  // Never reuse the clipped caption. The existing toolbar pixel check must
  // find an actual glyph inside the mask before the control is visible.
  const maskedGlyph = (r: RawNodeInfo): Rect | undefined => {
    const kids = childrenByParent[r.ni];
    if (kids?.length !== 2 || r.isClipped || r.externalLabelBids?.length || r.buttonCaption ||
        r.hasBgImage || shadowOf(r.ni) || directTextByParent[r.ni]?.trim() ||
        parseAttrs(r.ni).type?.toLowerCase() !== 'button') return;
    // Blink may list either pseudo-element before the real children.
    const [glyph, caption] = tagOf(kids[0]) === 'SPAN' ? [kids[1], kids[0]] : kids;
    const box = niRect[glyph];
    if (!box || !/^::(?:BEFORE|AFTER)$/.test(tagOf(glyph)) || !collapsedCaption(caption) ||
        !styleAt(glyph, 34).startsWith('url(') || styleAt(glyph, 1) !== 'visible' ||
        !(Number(styleAt(glyph, 2)) >= 0.5) || styleAt(glyph, 4) !== 'static' ||
        ancestorVisualHideReason(glyph) || childrenByParent[glyph]?.length || hasBgImageAncestor(glyph)) return;
    const [x, y, w, h] = box;
    const [bx, by, bw, bh] = r.docRect;
    if (w !== h || w < 8 || w > Math.min(bw, bh) - 6 ||
        Math.abs(x + w / 2 - bx - bw / 2) > 1 || Math.abs(y + h / 2 - by - bh / 2) > 1) return;
    if (isolatedSprite(r, new Set([glyph, caption]), true)) return [x - scrollX, y - scrollY, w, h];
  };
  return { isolatedSprite, buttonGlyph, maskedGlyph };
}
