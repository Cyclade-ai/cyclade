import { sanitizePerceptualText, type Rect } from "../physics-types";
import {
  CLICK_ATTRS,
  IGNORED_TAGS,
  INLINE_TEXT_TAGS,
  INTERACTIVE_TAGS,
  intersectRect,
  rectArea,
} from "./css-optics";
import type { DocFullState } from "./doc-helpers";

export interface TableCellTextResult {
  handled: boolean;
  text: string;
}

/**
 * Cellule de tableau HTML riche en balises inline purement typographiques (`<code>`, `<strong>`, `<a>` lien de prose…) :
 * n'agrège STRICTEMENT que les fragments réellement rendus et optiquement visibles (anti-IPI `display:none`/`opacity:0`),
 * en ignorant les pseudo-éléments CSS (`::BEFORE`/`::AFTER`) et en rejetant les blocs CSS (`display:block|flex|grid`)
 * ainsi que les widgets interactifs (`role="button"`, `onclick`, `cursor:pointer`).
 */
export function resolveTableCellText(
  d: DocFullState,
  ni: number,
  tag: string,
  selfHideReason: string | null,
  docRect: Rect,
): TableCellTextResult {
  if (tag !== 'TD' && tag !== 'TH') return { handled: false, text: '' };

  const {
    state,
    ctx,
    docKey,
    strAt,
    nodeType,
    nodeValue,
    backendIds,
    clickableSet,
    tagOf,
    directTextByParent,
    niToBox,
    niRect,
    niFrags,
    hasRenderedElemDescendant,
    styleAt,
    childrenByParent,
    orderedChildrenByParent,
    fixedRootOf,
    perceptualHideReason,
    parseAttrs,
    checkAncestorOverflowClip,
    inlineRichTableCellNis,
  } = d;
  const { vpArea, listeners, recordHidden, recordUnicodeStrip, snapshotRgba } = state;

  const isInteractiveInlineWidget = (k: number, kt: string): boolean => {
    const ka = parseAttrs(k);
    const kRole = (ka.role || '').toLowerCase();
    if (ka.contenteditable !== undefined && ka.contenteditable !== 'false') return true;
    const kHasClickAttr = Object.keys(ka).some(
      (ak) => CLICK_ATTRS.has(ak) || ak.startsWith('data-action') || ak.startsWith('@click'),
    );
    const kBid = Number(backendIds[k] ?? 0);
    const kHasListener = (ctx.depth === 0 && kBid > 0 && Boolean(listeners?.has(kBid))) || kHasClickAttr;
    if (kt === 'A') {
      if (kRole && kRole !== 'link') return true;
      if (kHasListener) return true;
      const kHref = (ka.href || '').trim();
      if (!kHref || kHref.startsWith('#') || /^javascript:/i.test(kHref)) return true;
      const kBg = snapshotRgba(styleAt(k, 11));
      if (styleAt(k, 0) === 'inline-block' && kBg[3] >= 0.7) return true;
      return false;
    }
    if (/^(?:button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|combobox|textbox|searchbox|slider|spinbutton)$/.test(kRole)) {
      return true;
    }
    if (kHasListener || clickableSet.has(k) || styleAt(k, 5) === 'pointer') return true;
    return false;
  };

  const isInlineOnlySubtree = (rootNi: number, maxDepth = 3): boolean => {
    const kids = childrenByParent[rootNi];
    if (!kids || kids.length === 0) return true;
    if (maxDepth <= 0) return false;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      const kt = tagOf(k);
      if (kt.startsWith('::')) continue;
      // Un enfant sans boîte de layout (`display:none`) sera ignoré par la collecte visible, pas de rejet du parent sain
      if (niToBox[k] === undefined) continue;
      if (!INLINE_TEXT_TAGS.has(kt)) return false;
      const kDisp = styleAt(k, 0);
      if (kDisp && kDisp !== 'inline' && kDisp !== 'inline-block' && kDisp !== 'contents') return false;
      if (isInteractiveInlineWidget(k, kt)) return false;
      if (!isInlineOnlySubtree(k, maxDepth - 1)) return false;
    }
    return true;
  };

  const isTextNodeGeometryVisible = (textNi: number, rootClipScrollable: boolean): boolean => {
    if (niToBox[textNi] === undefined) return true;
    const ownFrags = niFrags[textNi];
    const singleRect = niRect[textNi];
    const frags = ownFrags ?? (singleRect ? [singleRect] : undefined);
    if (!frags || frags.length === 0) return false;
    for (let fi = 0; fi < frags.length; fi++) {
      const fr = frags[fi];
      if (fr[2] <= 0 || fr[3] <= 0) continue;
      // A `#text` node is always in normal flow inside its parent `rootNi`: start at `'static'` so
      // `rootNi`'s own `overflow:hidden` clips it even when `rootNi` itself is `position:fixed|absolute`,
      // after which `checkAncestorOverflowClip` transitions to `rootNi`'s position for outer ancestors.
      if (checkAncestorOverflowClip(textNi, fr, 'static', rootClipScrollable).hidden) continue;
      if (ctx.clipRect) {
        const visInter = intersectRect(fr, ctx.clipRect);
        if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) continue;
      }
      return true;
    }
    return false;
  };

  const collectVisibleDirectText = (rootNi: number): string => {
    if (niToBox[rootNi] === undefined || perceptualHideReason(rootNi)) return '';
    const rBox = niRect[rootNi];
    if (!rBox || rBox[2] <= 0 || rBox[3] <= 0) return '';
    const rootClipScrollable = fixedRootOf(rootNi) > 0 || ctx.depth > 0;
    const ordered = orderedChildrenByParent[rootNi];
    if (!ordered || ordered.length === 0) return '';
    const parts: string[] = [];
    for (let i = 0; i < ordered.length; i++) {
      const k = ordered[i];
      if (nodeType[k] !== 3) continue;
      const san = sanitizePerceptualText(strAt(nodeValue[k]));
      if (san.stripped) recordUnicodeStrip(docKey, rootNi);
      const raw = san.clean.replace(/\s+/g, ' ');
      if (raw && (raw.trim().length === 0 || isTextNodeGeometryVisible(k, rootClipScrollable))) {
        parts.push(raw);
      }
    }
    return parts.join('').replace(/\s+/g, ' ').trim();
  };

  const collectVisibleInlineCellText = (rootNi: number, depth = 0): string => {
    if (depth > 4) return '';
    if (niToBox[rootNi] === undefined) return '';
    const hideR = perceptualHideReason(rootNi);
    if (hideR) {
      if (hideR !== 'css_hidden' && (directTextByParent[rootNi]?.length ?? 0) > 0) {
        recordHidden(docKey, rootNi, hideR);
      }
      return '';
    }
    const rBox = niRect[rootNi];
    if (!rBox || rBox[2] <= 0 || rBox[3] <= 0) return '';
    const rootPos = styleAt(rootNi, 4);
    const rootFixed = fixedRootOf(rootNi);
    const rootClipScrollable = rootFixed > 0 || ctx.depth > 0;
    if (depth > 0) {
      if (checkAncestorOverflowClip(rootNi, rBox, rootPos, rootClipScrollable).hidden) return '';
      if (ctx.clipRect) {
        const visInter = intersectRect(rBox, ctx.clipRect);
        if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) return '';
      }
    }
    const ordered = orderedChildrenByParent[rootNi];
    if (!ordered || ordered.length === 0) return '';
    const parts: string[] = [];
    for (let i = 0; i < ordered.length; i++) {
      const k = ordered[i];
      if (nodeType[k] === 3) {
        const san = sanitizePerceptualText(strAt(nodeValue[k]));
        if (san.stripped) recordUnicodeStrip(docKey, rootNi);
        const raw = san.clean.replace(/\s+/g, ' ');
        if (raw && (raw.trim().length === 0 || isTextNodeGeometryVisible(k, rootClipScrollable))) {
          parts.push(raw);
        }
      } else if (nodeType[k] === 1) {
        const kt = tagOf(k);
        if (kt.startsWith('::')) continue;
        if (kt === 'BR') {
          parts.push(' ');
          continue;
        }
        if (IGNORED_TAGS.has(kt)) continue;
        // Anti-IPI strict : un descendant absent du layout Blink (`display:none`) n'est JAMAIS lu !
        if (niToBox[k] === undefined) continue;
        const sub = collectVisibleInlineCellText(k, depth + 1);
        if (sub) parts.push(sub);
      }
    }
    const joined = parts.join('');
    return depth === 0 ? joined.replace(/\s+/g, ' ').trim() : joined;
  };

  const hasInteractiveSubtreeWidget = (rootNi: number, maxDepth = 12, budget = { left: 64 }): boolean => {
    if (!hasRenderedElemDescendant.has(rootNi)) return false;
    const kids = childrenByParent[rootNi];
    if (!kids || kids.length === 0) return false;
    // Fail-closed whenever depth or visit budget cannot finish scanning all rendered descendants
    if (maxDepth <= 0 || budget.left <= 0) return true;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      const kt = tagOf(k);
      if (kt.startsWith('::') || IGNORED_TAGS.has(kt)) continue;
      // Skip entire `display:none` subtrees (no box AND no rendered descendants) in O(1) without spending budget,
      // while still descending through `display:contents` wrappers that host rendered descendants.
      const kHasBox = niToBox[k] !== undefined;
      const kHasRenderedKids = hasRenderedElemDescendant.has(k);
      if (!kHasBox && !kHasRenderedKids) continue;
      if (budget.left <= 0) return true;
      budget.left--;
      if (kHasBox && ((INTERACTIVE_TAGS.has(kt) && kt !== 'A') || isInteractiveInlineWidget(k, kt))) {
        return true;
      }
      if (kHasRenderedKids && hasInteractiveSubtreeWidget(k, maxDepth - 1, budget)) return true;
    }
    return false;
  };

  const cellHasInteractiveWidget = hasInteractiveSubtreeWidget(ni);
  const nonPseudoDirectElemCount = (childrenByParent[ni] ?? []).filter((k) => !tagOf(k).startsWith('::')).length;
  const isInlineRichTableCell =
    !selfHideReason &&
    !cellHasInteractiveWidget &&
    docRect[3] <= 260 &&
    rectArea(docRect) < vpArea * 0.45 &&
    nonPseudoDirectElemCount <= 32 &&
    isInlineOnlySubtree(ni);
  if (isInlineRichTableCell) inlineRichTableCellNis.add(ni);
  if (isInlineRichTableCell) {
    return { handled: true, text: collectVisibleInlineCellText(ni) };
  }
  if (cellHasInteractiveWidget) {
    return { handled: true, text: collectVisibleDirectText(ni) };
  }
  return { handled: false, text: '' };
}
