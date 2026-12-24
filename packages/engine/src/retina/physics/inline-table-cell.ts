import { normalizePunctuation, sanitizePerceptualText, type Rect } from "../physics-types";
import {
  CLICK_ATTRS,
  IGNORED_TAGS,
  INLINE_TEXT_TAGS,
  INTERACTIVE_TAGS,
  intersectRect,
  pxNum,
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
  const isTableCell = tag === 'TD' || tag === 'TH';
  const isInlineListCandidate = tag === 'LI' && (d.childCounts[ni] ?? 0) > 3;
  if (!isTableCell && !isInlineListCandidate) return { handled: false, text: '' };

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
    parentOf,
    directTextByParent,
    niToBox,
    niRect,
    niFrags,
    niLayoutText,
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

  const cellHasPointer = isTableCell && styleAt(ni, 5) === 'pointer';
  const PURE_INLINE_FMT_TAGS = new Set([
    'B', 'STRONG', 'EM', 'I', 'SPAN', 'SMALL', 'SUP', 'SUB', 'U', 'S', 'MARK', 'ABBR', 'TIME', 'CODE', 'CITE', 'Q',
  ]);
  const isInteractiveInlineWidget = (k: number, kt: string): boolean => {
    const ka = parseAttrs(k);
    const kRole = (ka.role || '').toLowerCase();
    if (ka.contenteditable !== undefined && ka.contenteditable !== 'false') return true;
    const kHasClickAttr = Object.keys(ka).some(
      (ak) => CLICK_ATTRS.has(ak) || ak.startsWith('data-action') || ak.startsWith('@click'),
    );
    const kBid = Number(backendIds[k] ?? 0);
    const kHasListener = (ctx.depth === 0 && kBid > 0 && Boolean(listeners?.has(kBid))) || kHasClickAttr;
    // A note mark in a sentence: "[1]". Its script only opens a preview.
    if (!isTableCell && kt === 'SUP' && !kRole) return false;
    if (kt === 'A') {
      if (!isTableCell && tagOf(parentOf(k)) === 'SUP' && /^#./.test(ka.href ?? '')) return false;
      if (kRole && kRole !== 'link') return true;
      if (kHasListener) return true;
      const kHref = (ka.href || '').trim();
      // "[1]" in a sentence leads to a note (`#cite_note-1`). A bare "#" is a script button.
      if (!kHref || kHref === '#' || (isTableCell && kHref.startsWith('#')) || /^javascript:/i.test(kHref)) return true;
      const kBg = snapshotRgba(styleAt(k, 11));
      if (styleAt(k, 0) === 'inline-block' && kBg[3] >= 0.7) return true;
      return false;
    }
    if (/^(?:button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|combobox|textbox|searchbox|slider|spinbutton)$/.test(kRole)) {
      return true;
    }
    // `cursor: pointer` inherits from clickable `<tr>`/`<td>` rows (e.g. maree.info): only treat as a distinct
    // widget when the child itself introduces `cursor: pointer` (not inherited from the cell), owns a listener,
    // is marked clickable by Blink (`clickableSet`, which stays false on mere inherited cursor), or is focusable (`tabindex >= 0`).
    const tabIdxRaw = ka.tabindex?.trim();
    const hasFocusableTabIndex = Boolean(tabIdxRaw && /^-?\d+$/.test(tabIdxRaw) && Number(tabIdxRaw) >= 0);
    if (kHasListener || clickableSet.has(k) || hasFocusableTabIndex) return true;
    // The cursor is inherited: <a><span>text</span></a> has one control, the link.
    const ownPointer = styleAt(k, 5) === 'pointer' && !cellHasPointer && styleAt(parentOf(k), 5) !== 'pointer';
    if (PURE_INLINE_FMT_TAGS.has(kt) && !ownPointer) {
      return false;
    }
    if (ownPointer) return true;
    return false;
  };

  const hasRenderedSubtreeContent = (rootNi: number, maxDepth = 4): boolean => {
    if (hasRenderedElemDescendant.has(rootNi)) return true;
    if (maxDepth <= 0) return false;
    const ordered = orderedChildrenByParent[rootNi];
    if (!ordered) return false;
    for (let i = 0; i < ordered.length; i++) {
      const c = ordered[i];
      if (nodeType[c] === 3) {
        if (niToBox[c] !== undefined) return true;
      } else if (nodeType[c] === 1) {
        if (niToBox[c] !== undefined) return true;
        if (hasRenderedSubtreeContent(c, maxDepth - 1)) return true;
      }
    }
    return false;
  };

  const isInlineOnlySubtree = (rootNi: number, maxDepth = 5, traverseRenderedContents = false): boolean => {
    const kids = childrenByParent[rootNi];
    if (!kids || kids.length === 0) return true;
    if (maxDepth <= 0) return false;
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      const kt = tagOf(k);
      if (kt.startsWith('::')) continue;
      // Un enfant sans boîte de layout (`display:none`) sera ignoré par la collecte visible, pas de rejet du parent sain
      if (niToBox[k] === undefined) {
        if (!traverseRenderedContents || !hasRenderedSubtreeContent(k)) continue;
        // Wrapper `display:contents` portant du contenu rendu : n'accepter que s'il est strictement inline et non-widget
        if (!INLINE_TEXT_TAGS.has(kt)) return false;
        if (isInteractiveInlineWidget(k, kt)) return false;
        if (!isInlineOnlySubtree(k, maxDepth - 1, true)) return false;
        continue;
      }
      if (!INLINE_TEXT_TAGS.has(kt)) return false;
      const kDisp = styleAt(k, 0);
      if (kDisp && kDisp !== 'inline' && kDisp !== 'inline-block' && kDisp !== 'contents') return false;
      if (isInteractiveInlineWidget(k, kt)) return false;
      if (!isInlineOnlySubtree(k, maxDepth - 1, traverseRenderedContents)) return false;
    }
    return true;
  };

  const firstLetterNi = (childrenByParent[ni] ?? []).find((k) => tagOf(k) === '::FIRST-LETTER');
  let firstLetterConsumed = false;

  const resolveDelegatedFirstLetterRect = (
    textNi: number,
    raw: string,
    rootClipScrollable: boolean,
    requireUnclipped: boolean,
  ): Rect | null => {
    if (firstLetterNi === undefined || firstLetterConsumed) return null;
    if (niToBox[textNi] === undefined) return null;
    const ownFrags = niFrags[textNi];
    const singleRect = niRect[textNi];
    const frags = ownFrags ?? (singleRect ? [singleRect] : undefined);
    // Only applies when Blink delegated the text node's entire glyph paint to `::first-letter`,
    // leaving the `#text` node with zero-area box(es).
    if (!frags || frags.some((fr) => fr[2] > 0 && fr[3] > 0)) return null;
    if (perceptualHideReason(firstLetterNi)) return null;
    const flRect = niRect[firstLetterNi];
    if (!flRect || flRect[2] <= 0 || flRect[3] <= 0) return null;
    const flText = (niLayoutText[firstLetterNi] || '').replace(/\s+/g, ' ').trim();
    const txtTrim = raw.trim();
    if (!flText || !txtTrim) return null;
    const flMatchesText =
      txtTrim.toLowerCase() === flText.toLowerCase() ||
      txtTrim.toUpperCase() === flText.toUpperCase();
    if (!flMatchesText) return null;
    const hostNi = parentOf(textNi);
    if (hostNi >= 0 && hostNi !== ni && niRect[hostNi] && !intersectRect(flRect, niRect[hostNi])) {
      return null;
    }
    const flClip = checkAncestorOverflowClip(
      firstLetterNi,
      flRect,
      styleAt(firstLetterNi, 4) || 'static',
      rootClipScrollable,
      requireUnclipped,
    );
    if (requireUnclipped) {
      if (flClip.hidden || flClip.clipped) return null;
      if (ctx.clipRect) {
        const visInter = intersectRect(flRect, ctx.clipRect);
        if (!visInter || visInter[2] < flRect[2] - 1 || visInter[3] < flRect[3] - 1) return null;
      }
    } else {
      if (flClip.hidden) return null;
      if (ctx.clipRect) {
        const visInter = intersectRect(flRect, ctx.clipRect);
        if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) return null;
      }
    }
    firstLetterConsumed = true;
    return flRect;
  };

  const isTextNodeGeometryVisible = (
    textNi: number,
    rootClipScrollable: boolean,
    requireUnclipped = false,
  ): boolean => {
    if (niToBox[textNi] === undefined) return true;
    const ownFrags = niFrags[textNi];
    const singleRect = niRect[textNi];
    const frags = ownFrags ?? (singleRect ? [singleRect] : undefined);
    if (!frags || frags.length === 0) return false;
    let sawNonEmpty = false;
    for (let fi = 0; fi < frags.length; fi++) {
      const fr = frags[fi];
      if (fr[2] <= 0 || fr[3] <= 0) continue;
      sawNonEmpty = true;
      // A `#text` node is always in normal flow inside its parent `rootNi`: start at `'static'` so
      // `rootNi`'s own `overflow:hidden` clips it even when `rootNi` itself is `position:fixed|absolute`,
      // after which `checkAncestorOverflowClip` transitions to `rootNi`'s position for outer ancestors.
      const clip = checkAncestorOverflowClip(textNi, fr, 'static', rootClipScrollable, requireUnclipped);
      if (requireUnclipped) {
        // Strict Anti-IPI for list items (not covered by table-cell clipping audit): every painted fragment
        // of the text run must be fully contained (no 92% slack) so unpainted overflow tails never leak.
        if (clip.hidden || clip.clipped) return false;
        if (ctx.clipRect) {
          const visInter = intersectRect(fr, ctx.clipRect);
          if (!visInter || visInter[2] < fr[2] - 1 || visInter[3] < fr[3] - 1) return false;
        }
      } else {
        if (clip.hidden) continue;
        if (ctx.clipRect) {
          const visInter = intersectRect(fr, ctx.clipRect);
          if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) continue;
        }
        return true;
      }
    }
    return requireUnclipped ? sawNonEmpty : false;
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
      if (nodeType[k] === 3) {
        const san = sanitizePerceptualText(strAt(nodeValue[k]));
        if (san.stripped) recordUnicodeStrip(docKey, rootNi);
        const raw = san.clean.replace(/\s+/g, ' ');
        if (raw && (raw.trim().length === 0 || isTextNodeGeometryVisible(k, rootClipScrollable))) {
          parts.push(raw);
        }
      } else if (nodeType[k] === 1) {
        const kt = tagOf(k);
        if (kt === 'BR' || (!kt.startsWith('::') && niToBox[k] !== undefined)) {
          if (parts.length > 0 && !/\s$/.test(parts[parts.length - 1])) parts.push(' ');
        }
      }
    }
    return parts.join('').replace(/\s+/g, ' ').trim();
  };

  type InlinePiece = { text: string; rect?: Rect; isInline: boolean; fontSize?: number };

  const joinInlinePieces = (
    pieces: InlinePiece[],
    useGeometrySpacing: boolean,
  ): string => {
    if (!useGeometrySpacing) return pieces.map((p) => p.text).join('');
    let acc = '';
    let prev: InlinePiece | null = null;
    for (let i = 0; i < pieces.length; i++) {
      const p = pieces[i];
      if (!acc) {
        acc = p.text;
        prev = p;
        continue;
      }
      // Match `subtree-text.ts` optical superscript-price decimal separator: when an integer whole-price span
      // is immediately followed by a smaller raised 2-digit fractional span next to a visible currency symbol,
      // preserve `,`/`.` purely from visible typography.
      const pTrim = p.text.trim();
      let insertedSuperscriptSep = false;
      if (
        p.isInline &&
        prev?.isInline &&
        prev.rect &&
        p.rect &&
        prev.fontSize &&
        p.fontSize &&
        /^\d{2}$/.test(pTrim) &&
        /\d$/.test(acc) &&
        !/\d[.,]\d{1,2}$/.test(acc) &&
        p.fontSize <= prev.fontSize * 0.75 &&
        p.rect[1] + p.rect[3] <= prev.rect[1] + prev.rect[3] - Math.max(3, prev.rect[3] * 0.18)
      ) {
        const dxSup = p.rect[0] - (prev.rect[0] + prev.rect[2]);
        if (dxSup >= -4 && dxSup <= 14) {
          const prefixCur = /([$€£¥₩₹])[\d\s.,]{0,24}\d$/.exec(acc.slice(-32))?.[1] ?? '';
          let nextNonEmpty = '';
          for (let pj = i + 1; pj < pieces.length; pj++) {
            const nt = pieces[pj].text.trim();
            if (nt) {
              nextNonEmpty = nt;
              break;
            }
          }
          const postfixCur = /^([$€£¥₩₹])/.exec(nextNonEmpty)?.[1] ?? '';
          const curSym = postfixCur || prefixCur;
          if (curSym) {
            const sep = curSym === '€' ? ',' : '.';
            acc += sep + pTrim;
            insertedSuperscriptSep = true;
          }
        }
      }
      if (insertedSuperscriptSep) {
        prev = p;
        continue;
      }
      const alreadyHasSpace = /\s$/.test(acc) || /^\s/.test(p.text);
      const startsWithClosingPunct = /^[,.;:!?)\]}»”’]/.test(p.text);
      const endsWithOpeningPunct = /[([{«“‘]$/.test(acc);
      if (alreadyHasSpace || startsWithClosingPunct || endsWithOpeningPunct) {
        acc += p.text;
      } else if (!p.isInline || (prev && !prev.isInline)) {
        // Match `subtree-text.ts` spacing for non-inline (`display: inline-block`) boxes even when
        // CSS padding makes their border boxes touch with zero outer margin gap.
        acc += ' ' + p.text;
      } else if (prev?.rect && p.rect) {
        const dx = p.rect[0] - (prev.rect[0] + prev.rect[2]);
        // Only treat as a line wrap when the next box wraps back to the left AND below
        // (prevents subscripts/superscripts like H<sub>2</sub>O from splitting into "H 2 O").
        const isLineWrap =
          p.rect[0] < prev.rect[0] + prev.rect[2] - 2 &&
          p.rect[1] >= prev.rect[1] + prev.rect[3] * 0.7;
        if (dx >= 2 || isLineWrap) {
          acc += ' ' + p.text;
        } else {
          acc += p.text;
        }
      } else {
        acc += p.text;
      }
      prev = p;
    }
    return acc;
  };

  const collectVisibleInlinePieces = (rootNi: number, depth = 0, requireUnclipped = false): InlinePiece[] => {
    if (depth > 5) return [];
    const isBoxlessContents = niToBox[rootNi] === undefined;
    if (isBoxlessContents && !(requireUnclipped && depth > 0 && hasRenderedSubtreeContent(rootNi))) {
      return [];
    }
    // On strict list items (`requireUnclipped`), also check `overflow:auto|scroll` scrollports
    // so horizontal/vertical scrollport overflow cannot admit unpainted tail text.
    const rootClipScrollable = fixedRootOf(rootNi) > 0 || ctx.depth > 0 || requireUnclipped;
    let rootClip: { hidden: boolean; clipped: boolean } = { hidden: false, clipped: false };
    if (!isBoxlessContents) {
      const hideR = perceptualHideReason(rootNi);
      if (hideR) {
        if (hideR !== 'css_hidden' && (directTextByParent[rootNi]?.length ?? 0) > 0) {
          recordHidden(docKey, rootNi, hideR);
        }
        return [];
      }
      const rBox = niRect[rootNi];
      if (!rBox || rBox[2] <= 0 || rBox[3] <= 0) return [];
      const rootPos = styleAt(rootNi, 4);
      rootClip = checkAncestorOverflowClip(rootNi, rBox, rootPos, rootClipScrollable, requireUnclipped);
      if (depth > 0) {
        // Only short-circuit when the child element is completely hidden; when `rootClip.clipped` is true
        // (e.g. clipped right padding on `<strong>` whose painted `#text` fits cleanly inside the clip),
        // descend to let per-text-node geometry decide (unboxed `#text` still fails closed below!).
        if (rootClip.hidden) return [];
        if (ctx.clipRect) {
          const visInter = intersectRect(rBox, ctx.clipRect);
          if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) return [];
        }
      }
    }
    const ordered = orderedChildrenByParent[rootNi];
    if (!ordered || ordered.length === 0) return [];
    const pieces: InlinePiece[] = [];
    for (let i = 0; i < ordered.length; i++) {
      const k = ordered[i];
      if (nodeType[k] === 3) {
        // Inside a boxless `display:contents` wrapper, ONLY read `#text` nodes that Blink actually painted!
        if (isBoxlessContents && niToBox[k] === undefined) continue;
        if (isBoxlessContents && perceptualHideReason(k)) continue;
        const san = sanitizePerceptualText(strAt(nodeValue[k]));
        if (san.stripped) recordUnicodeStrip(docKey, rootNi);
        const raw = san.clean.replace(/\s+/g, ' ');
        if (!raw) continue;
        if (raw.trim().length === 0) {
          pieces.push({ text: raw, rect: niRect[k], isInline: true });
          continue;
        }
        // When `requireUnclipped` is set and a text node has no own layout box, reject if its host element
        // is already clipped by an ancestor overflow container or `ctx.clipRect`.
        if (requireUnclipped && niToBox[k] === undefined) {
          if (rootClip.hidden || rootClip.clipped) continue;
          if (ctx.clipRect && niRect[rootNi]) {
            const visInter = intersectRect(niRect[rootNi], ctx.clipRect);
            if (!visInter || visInter[2] < niRect[rootNi][2] - 1 || visInter[3] < niRect[rootNi][3] - 1) continue;
          }
        }
        if (isTextNodeGeometryVisible(k, rootClipScrollable, requireUnclipped)) {
          pieces.push({ text: raw, rect: niRect[k], isInline: true });
        } else {
          const flRect = resolveDelegatedFirstLetterRect(k, raw, rootClipScrollable, requireUnclipped);
          if (flRect) pieces.push({ text: raw, rect: flRect, isInline: true });
        }
      } else if (nodeType[k] === 1) {
        const kt = tagOf(k);
        if (kt.startsWith('::')) continue;
        if (kt === 'BR') {
          pieces.push({ text: ' ', isInline: false });
          continue;
        }
        if (IGNORED_TAGS.has(kt)) continue;
        // Anti-IPI strict : un descendant `display:none` (ni boîte ni contenu rendu) n'est JAMAIS lu !
        const kIsBoxlessContents = niToBox[k] === undefined;
        if (kIsBoxlessContents && !(requireUnclipped && hasRenderedSubtreeContent(k))) continue;
        const subPieces = collectVisibleInlinePieces(k, depth + 1, requireUnclipped);
        if (subPieces.length === 0) continue;
        if (kIsBoxlessContents) {
          // CSS `display:contents` generates no layout box of its own: flatten its rendered child
          // pieces directly into the parent inline formatting context so each descendant keeps its
          // exact geometry and inline/inline-block spacing.
          for (let j = 0; j < subPieces.length; j++) {
            pieces.push(subPieces[j]);
          }
          continue;
        }
        const sub = joinInlinePieces(subPieces, requireUnclipped);
        if (sub) {
          const kDisp = styleAt(k, 0);
          const childIsInline = kDisp === 'inline' || (!kDisp && INLINE_TEXT_TAGS.has(kt));
          const childFs = pxNum(styleAt(k, 6));
          pieces.push({
            text: sub,
            rect: niRect[k],
            isInline: childIsInline,
            ...(childFs > 0 ? { fontSize: childFs } : {}),
          });
        }
      }
    }
    return pieces;
  };

  const collectVisibleInlineCellText = (rootNi: number, requireUnclipped = false): string => {
    firstLetterConsumed = false;
    const collapsed = joinInlinePieces(collectVisibleInlinePieces(rootNi, 0, requireUnclipped), requireUnclipped)
      .replace(/\s+/g, ' ')
      .trim();
    return requireUnclipped ? normalizePunctuation(collapsed) : collapsed;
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
  if (isInlineListCandidate) {
    const rawDirect = sanitizePerceptualText(directTextByParent[ni] || '').clean.replace(/\s+/g, ' ').trim();
    const isInlineRichListItem =
      !selfHideReason &&
      rawDirect.length >= 6 &&
      !cellHasInteractiveWidget &&
      docRect[3] <= 260 &&
      rectArea(docRect) < vpArea * 0.45 &&
      nonPseudoDirectElemCount <= 32 &&
      isInlineOnlySubtree(ni, 5, true);
    if (!isInlineRichListItem) return { handled: false, text: '' };
    const text = collectVisibleInlineCellText(ni, true);
    if (text.length > 0) inlineRichTableCellNis.add(ni);
    return { handled: true, text };
  }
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
