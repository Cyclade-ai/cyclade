import { normalizePunctuation, sanitizePerceptualText, type Rect } from "../physics-types";
import {
  EDITORIAL_HEADING_TAGS,
  IGNORED_TAGS,
  INLINE_TEXT_TAGS,
  INTERACTIVE_TAGS,
  PROSE_BLOCK_TAGS,
  PROSE_STOP_TAGS,
  SCROLL_VALUES,
  extractCssFuncArgs,
  intersectRect,
  pxNum,
  rectArea,
} from "./css-optics";
import type { DocBaseState } from "./doc-state";

export function attachSubtreeAndDomHelpers(d: DocBaseState) {
  const {
    state,
    docKey,
    strAt,
    nodeType,
    nodeName,
    nodeValue,
    backendIds,
    directTextByParent,
    orderedChildrenByParent,
    childrenByParent,
    niToBox,
    niRect,
    tagOf,
    parentOf,
    shadowScopeOf,
    styleAt,
    effOpacity,
    perceptualHideReason,
    parseAttrs,
    regularText,
    interactiveText,
    slots,
  } = d;
  const { recordHidden, recordUnicodeStrip } = state;
  const MAX_SUBTREE_DEPTH = 12;
  const clippedCellLabels = new Set<number>();
  const subtreeText = (ni: number, depth = 0, insideVisibleInteractive = false): string => {
    if (depth > MAX_SUBTREE_DEPTH || clippedCellLabels.has(ni)) return '';
    const textCache = insideVisibleInteractive ? interactiveText : regularText;
    const cached = textCache[ni];
    if (cached !== undefined) return cached;

    const hideReason = perceptualHideReason(ni);
    const allowShortSrOnly =
      insideVisibleInteractive &&
      depth > 0 &&
      (hideReason === 'clip_hidden' || hideReason === 'collapsed_box' || hideReason === 'offscreen_pos');

    if (hideReason && !allowShortSrOnly) {
      if (hideReason !== 'css_hidden') {
        // Ne comptabilise que les nœuds contenant réellement du texte caché (ignore les wrappers décoratifs vides)
        const hasOwnText = (directTextByParent[ni]?.length ?? 0) > 0;
        if (hasOwnText) recordHidden(docKey, ni, hideReason);
      }
      textCache[ni] = '';
      return '';
    }

    // A single text child is the common case for data cells. There are no
    // piece boundaries to reconstruct. Preserve clipping, glyph stripping,
    // punctuation, depth limits and the special rules for hidden labels.
    const ordered = orderedChildrenByParent[ni];
    if (ordered?.length === 1 && nodeType[ordered[0]] === 3 && !allowShortSrOnly) {
      const child = ordered[0];
      const t = tagOf(ni);
      if (t !== 'DETAILS' && (niToBox[ni] !== undefined || niToBox[child] !== undefined ||
        (depth === 0 && t === 'OPTION'))) {
        const san = sanitizePerceptualText(strAt(nodeValue[child]));
        if (san.stripped) recordUnicodeStrip(docKey, ni);
        const text = san.clean.replace(/\s+/g, ' ').trim();
        const res = normalizePunctuation(text);
        if (depth <= 4) textCache[ni] = res;
        return res;
      }
    }

    const parentDisp = styleAt(ni, 0);
    const parentIsFlexOrGrid = parentDisp.includes('flex') || parentDisp.includes('grid');
    type TextPiece = { raw: string; isInline: boolean; rect?: Rect; fontSize?: number };
    const pieces: TextPiece[] = [];
    const elemKids = childrenByParent[ni];
    const t = tagOf(ni);
    const rSelf = niRect[ni];
    const selfVisibleInteractive =
      insideVisibleInteractive ||
      ((INTERACTIVE_TAGS.has(t) || t === 'BUTTON' || t === 'A') &&
        Boolean(rSelf && rSelf[2] >= 12 && rSelf[3] >= 12) &&
        effOpacity(ni) >= 0.15);
    const kidsAllInline =
      Boolean(elemKids && elemKids.length > 0 && elemKids.length <= 256) &&
      elemKids!.every((k) => {
        const kt = tagOf(k);
        return INLINE_TEXT_TAGS.has(kt) || kt.startsWith('MJX-');
      });
    const maxElemKids = kidsAllInline
      ? 256
      : (PROSE_BLOCK_TAGS.has(t) || EDITORIAL_HEADING_TAGS.has(t) || t === 'PRE' || t === 'CODE' ? 96 : 24);
    const walkElems = !elemKids || elemKids.length <= maxElemKids;
    const collapsedDetails = t === 'DETAILS' && parseAttrs(ni).open === undefined;
    let hitDepthCap = false;
    if (ordered) {
      for (const k of ordered) {
        if (collapsedDetails && tagOf(k) !== 'SUMMARY') continue;
        if (nodeType[k] === 3) {
          // Blink omits the layout of display:none descendants entirely,
          // including their computed style. This matters for ordinary cells
          // and prose too. display:contents has rendered text without a box
          // on the wrapper. A directly requested selected OPTION can lack both.
          if (niToBox[ni] === undefined && niToBox[k] === undefined && !(depth === 0 && t === 'OPTION')) continue;
          const san = sanitizePerceptualText(strAt(nodeValue[k]));
          if (san.stripped) recordUnicodeStrip(docKey, ni);
          const raw = san.clean.replace(/\s+/g, ' ');
          if (raw) pieces.push({ raw, isInline: !parentIsFlexOrGrid });
        } else if (walkElems) {
          const ktTag = tagOf(k);
          if (t === 'LI' && ktTag.startsWith('::')) continue;
          if (ktTag === 'BR') {
            pieces.push({ raw: ' ', isInline: false });
            continue;
          }
          if (IGNORED_TAGS.has(ktTag) || ktTag === 'SELECT' || ktTag === 'TEXTAREA') {
            const kr = niRect[k];
            if (kr && kr[2] >= 4 && kr[3] >= 4) pieces.push({ raw: ' ', isInline: false });
            continue;
          }
          if (depth + 1 > MAX_SUBTREE_DEPTH) {
            hitDepthCap = true;
            continue;
          }
          const childDisp = styleAt(k, 0);
          const childIsInline =
            !parentIsFlexOrGrid &&
            (childDisp === 'inline' || (!childDisp && INLINE_TEXT_TAGS.has(ktTag)));
          const kt = subtreeText(k, depth + 1, selfVisibleInteractive);
          if (kt) {
            // Preserve whether child element's inner DOM starts/ends with whitespace
            const childOrdered = orderedChildrenByParent[k];
            let leadingSp = false;
            let trailingSp = false;
            if (childOrdered && childOrdered.length > 0) {
              const firstK = childOrdered[0];
              const lastK = childOrdered[childOrdered.length - 1];
              if (nodeType[firstK] === 3 && /^\s/.test(strAt(nodeValue[firstK]))) leadingSp = true;
              if (nodeType[lastK] === 3 && /\s$/.test(strAt(nodeValue[lastK]))) trailingSp = true;
            }
            const rawChild = `${leadingSp ? ' ' : ''}${kt}${trailingSp ? ' ' : ''}`;
            const childFs = pxNum(styleAt(k, 6));
            pieces.push({
              raw: rawChild,
              isInline: childIsInline,
              rect: niRect[k],
              ...(childFs > 0 ? { fontSize: childFs } : {}),
            });
          } else {
            const kr = niRect[k];
            if (kr && kr[2] >= 4 && kr[3] >= 4) pieces.push({ raw: ' ', isInline: false });
          }
        }
      }
    }
    let acc = '';
    let prevPiece: TextPiece | null = null;
    for (let pi = 0; pi < pieces.length; pi++) {
      const p = pieces[pi];
      if (!acc) {
        acc = p.raw;
        prevPiece = p;
        continue;
      }
      // Universal optical superscript-price decimal separator: when an integer whole-price span (`24`, 28px)
      // is immediately followed by a smaller raised 2-digit fractional span (`99`, 13px superscript) next to
      // a visible currency symbol (`€`/`$`/`£`/...) and the site hid the decimal glyph visually, restore `,`/`.`
      // purely from visible typography (zero reads of hidden DOM text, 100% Anti-IPI immune).
      const pTrim = p.raw.trim();
      let insertedSuperscriptSep = false;
      if (
        p.isInline &&
        prevPiece?.isInline &&
        prevPiece.rect &&
        p.rect &&
        prevPiece.fontSize &&
        p.fontSize &&
        /^\d{2}$/.test(pTrim) &&
        /\d$/.test(acc) &&
        !/\d[.,]\d{1,2}$/.test(acc) &&
        p.fontSize <= prevPiece.fontSize * 0.75 &&
        p.rect[1] + p.rect[3] <= prevPiece.rect[1] + prevPiece.rect[3] - Math.max(3, prevPiece.rect[3] * 0.18)
      ) {
        const dxSup = p.rect[0] - (prevPiece.rect[0] + prevPiece.rect[2]);
        if (dxSup >= -4 && dxSup <= 14) {
          const prefixCur = /([$€£¥₩₹])[\d\s.,]{0,24}\d$/.exec(acc.slice(-32))?.[1] ?? '';
          let nextNonEmpty = '';
          for (let pj = pi + 1; pj < pieces.length; pj++) {
            const nt = pieces[pj].raw.trim();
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
        prevPiece = p;
        continue;
      }
      const alreadyHasSpace = /\s$/.test(acc) || /^\s/.test(p.raw);
      if (alreadyHasSpace) {
        acc += p.raw;
      } else if (!p.isInline || (prevPiece && !prevPiece.isInline)) {
        acc += ' ' + p.raw;
      } else if (prevPiece?.rect && p.rect) {
        const dx = p.rect[0] - (prevPiece.rect[0] + prevPiece.rect[2]);
        const dy = Math.abs(p.rect[1] - prevPiece.rect[1]);
        const minH = Math.min(prevPiece.rect[3], p.rect[3]);
        if (dx >= 3 || dy >= Math.max(6, minH * 0.6)) {
          acc += ' ' + p.raw;
        } else {
          acc += p.raw;
        }
      } else {
        // Adjacent inline text/span nodes with zero whitespace in the DOM (e.g. React `créateur{n>1?'s':''}`)
        acc += p.raw;
      }
      prevPiece = p;
    }
    // Linear O(N) whitespace + punctuation normalization (zero regex backtracking)
    const res = normalizePunctuation(acc.trim().replace(/\s+/g, ' '));

    // Exception accessibilité stricte : un `.sr-only` dans un bouton visible n'est autorisé QUE s'il est court (≤ 48 car., sans prose multi-phrases)
    if (allowShortSrOnly) {
      if (res.length > 48 || /[.!?]\s+\S/.test(res)) {
        if (res.length > 0) recordHidden(docKey, ni, 'sr_only_prose_hidden');
        textCache[ni] = '';
        return '';
      }
    }
    if (!hitDepthCap && depth <= 4) {
      textCache[ni] = res;
    }
    return res;
  };

  // Pré-calcul mémorisé des contextes ancêtres : <main>/<article>, breadcrumb, et rognage `overflow: hidden|clip`
  const mainCtxMemo = slots<boolean>();
  const isInsideMainContent = (ni: number): boolean => {
    const c = mainCtxMemo[ni];
    if (c !== undefined) return c;
    mainCtxMemo[ni] = false;
    const t = tagOf(ni);
    if (t === 'NAV' || t === 'HEADER' || t === 'FOOTER' || t === 'ASIDE') return false;
    if (t === 'MAIN' || t === 'ARTICLE') { mainCtxMemo[ni] = true; return true; }
    const p = parentOf(ni);
    const res = p >= 0 ? isInsideMainContent(p) : false;
    mainCtxMemo[ni] = res;
    return res;
  };

  const formCtxMemo = slots<number>();
  // Build this index only for submitters outside their form. A document can
  // reuse form IDs across distinct shadow roots and across frames.
  let formOwners: Map<string, number> | undefined;
  const formOwner = (ni: number, ref: string | undefined, ancestor: number) => {
    if (ref === undefined) return ancestor >= 0 && shadowScopeOf(ancestor) === shadowScopeOf(ni) ? ancestor : -1;
    if (!ref) return -1;
    if (!formOwners) {
      formOwners = new Map();
      for (let i = 0; i < backendIds.length; i++) {
        if (tagOf(i) !== 'FORM') continue;
        const id = parseAttrs(i).id;
        if (!id) continue;
        const key = shadowScopeOf(i) + ':' + id;
        if (!formOwners.has(key)) formOwners.set(key, i);
      }
    }
    return formOwners.get(shadowScopeOf(ni) + ':' + ref) ?? -1;
  };
  const nearestForm = (ni: number): number => {
    const c = formCtxMemo[ni];
    if (c !== undefined) return c;
    formCtxMemo[ni] = -1;
    const t = tagOf(ni);
    const p = parentOf(ni);
    const res = t === 'FORM' ? ni : t === 'BODY' || t === 'HTML' || p < 0 ? -1 : nearestForm(p);
    formCtxMemo[ni] = res;
    return res;
  };

  const breadcrumbMemo = slots<boolean>();
  const isInsideBreadcrumb = (ni: number): boolean => {
    const c = breadcrumbMemo[ni];
    if (c !== undefined) return c;
    breadcrumbMemo[ni] = false;
    const a = parseAttrs(ni);
    const hint = `${a['aria-label'] || ''} ${a.class || ''} ${a.id || ''} ${a.itemprop || ''}`.toLowerCase();
    if (/breadcrumb|ariane/.test(hint)) { breadcrumbMemo[ni] = true; return true; }
    const p = parentOf(ni);
    const res = p >= 0 ? isInsideBreadcrumb(p) : false;
    breadcrumbMemo[ni] = res;
    return res;
  };

  // CSS positioning overrides the DOM parent chain for overflow. Transforms and
  // containment can establish a containing block even for fixed descendants.
  const containingBlocks = new Int8Array(nodeName.length);
  const establishesFixedBlock = (ni: number): boolean => {
    if (containingBlocks[ni]) return containingBlocks[ni] > 0;
    const nonDefault = (index: number) => {
      const value = styleAt(ni, index);
      return !!value && value !== 'none';
    };
    const result = nonDefault(33) || nonDefault(30) || nonDefault(40) || nonDefault(41) ||
      nonDefault(42) || nonDefault(43) || nonDefault(44) || styleAt(ni, 45) === 'preserve-3d' ||
      styleAt(ni, 35) === 'auto' || /\b(layout|paint|strict|content)\b/.test(styleAt(ni, 38)) ||
      /(?:^|,\s*)(?:transform|translate|rotate|scale|filter|backdrop-filter|perspective|contain)(?:,|$)/.test(styleAt(ni, 39));
    containingBlocks[ni] = result ? 1 : -1;
    return result;
  };
  // Cache paint containment once per ancestor. A nonnegative inset cannot
  // extend beyond the box. Negative insets and arbitrary paths can.
  const paintClips = new Int8Array(nodeName.length);
  const clipsToBox = (ni: number): boolean => {
    if (paintClips[ni]) return paintClips[ni] > 0;
    const path = styleAt(ni, 27);
    const inset = path.startsWith('inset(') && extractCssFuncArgs(path, 'inset');
    const bounded = !!inset && inset.split(/\bround\b/)[0].trim().split(/\s+/)
      .every(v => /^\d+(?:\.\d+)?(?:px|%)?$/.test(v));
    const result = bounded || /\b(paint|strict|content)\b/.test(styleAt(ni, 38));
    paintClips[ni] = result ? 1 : -1;
    return result;
  };

  /** Parses positive CSS `clip-path: inset(t [r [b [l]]] [round ...])` into inward pixel shrinks `[top, right, bottom, left]`. */
  const parsePositiveInsetShrink = (path: string, boxW: number, boxH: number): [number, number, number, number] | null => {
    if (!path || !path.startsWith('inset(')) return null;
    const raw = extractCssFuncArgs(path, 'inset');
    if (!raw) return null;
    const toks = raw.split(/\bround\b/i)[0].trim().split(/\s+/).filter(Boolean);
    if (toks.length < 1 || toks.length > 4) return null;
    const parseLen = (tok: string, basis: number): number | null => {
      const m = /^(\d+(?:\.\d+)?)(px|%)?$/.exec(tok);
      if (!m) return null;
      const num = Number.parseFloat(m[1]);
      if (!Number.isFinite(num) || num < 0) return null;
      if (m[2] === '%') return (num / 100) * basis;
      return num;
    };
    const [sT, sR, sB, sL] =
      toks.length === 1
        ? [toks[0], toks[0], toks[0], toks[0]]
        : toks.length === 2
          ? [toks[0], toks[1], toks[0], toks[1]]
          : toks.length === 3
            ? [toks[0], toks[1], toks[2], toks[1]]
            : [toks[0], toks[1], toks[2], toks[3]];
    const top = parseLen(sT, boxH);
    const right = parseLen(sR, boxW);
    const bottom = parseLen(sB, boxH);
    const left = parseLen(sL, boxW);
    if (top === null || right === null || bottom === null || left === null) return null;
    if (top === 0 && right === 0 && bottom === 0 && left === 0) return null;
    return [top, right, bottom, left];
  };

  // CSS 2.2 section 11.1.1: intervening overflow clips also exclude the *contents*
  // of an out-of-flow descendant. Resume clipping at its containing block.
  // Progressively clamps `[x1, y1, x2, y2]` through self `clip-path: inset()` and all clipping ancestors.
  const clipVisits = new Uint32Array(nodeName.length);
  let clipPass = 0;
  const computePaintClipRect = (
    ni: number,
    rect: Rect,
    pos: string,
    includeScrollable: boolean,
    strictContainment = false,
  ): { hidden: boolean; clipped: boolean; visibleRect: Rect } => {
    let x1 = rect[0];
    let y1 = rect[1];
    let x2 = rect[0] + rect[2];
    let y2 = rect[1] + rect[3];
    let clipped = false;
    const origArea = rectArea(rect);

    const selfInset = parsePositiveInsetShrink(styleAt(ni, 27), rect[2], rect[3]);
    if (selfInset) {
      x1 += selfInset[3];
      y1 += selfInset[0];
      x2 -= selfInset[1];
      y2 -= selfInset[2];
      if (x2 - x1 < 1.5 || y2 - y1 < 1.5) {
        return { hidden: true, clipped: true, visibleRect: [x1, y1, 0, 0] };
      }
      clipped = true;
    }
    let cur = parentOf(ni);
    let seeking = pos === 'absolute' || pos === 'fixed' ? pos : '';
    const pass = ++clipPass;
    for (let d = 0; d < 64 && cur >= 0; d++) {
      if (clipVisits[cur] === pass) break;
      clipVisits[cur] = pass;
      const ct = tagOf(cur);
      if (ct === 'BODY' || ct === 'HTML') break;
      const cPos = styleAt(cur, 4);
      if (seeking && ((seeking === 'absolute' && cPos && cPos !== 'static') || establishesFixedBlock(cur))) {
        seeking = '';
      }
      // A real paint clip applies independently of the overflow chain.
      const paintClip = clipsToBox(cur);
      if (!seeking || paintClip) {
        const ox = styleAt(cur, 19);
        const oy = styleAt(cur, 20);
        const clipX =
          paintClip ||
          ox === 'hidden' ||
          ox === 'clip' ||
          (includeScrollable && (ox === 'auto' || ox === 'scroll' || ox === 'overlay'));
        const clipY =
          paintClip ||
          oy === 'hidden' ||
          oy === 'clip' ||
          (includeScrollable && (oy === 'auto' || oy === 'scroll' || oy === 'overlay'));
        if (clipX || clipY) {
          const cr = niRect[cur];
          if (cr) {
            if ((clipX && cr[2] <= 2) || (clipY && cr[3] <= 2)) {
              return { hidden: true, clipped: true, visibleRect: [x1, y1, 0, 0] };
            }
            if (cr[2] > 2 && cr[3] > 2) {
              let cx1 = cr[0];
              let cy1 = cr[1];
              let cx2 = cr[0] + cr[2];
              let cy2 = cr[1] + cr[3];
              const ancInset = parsePositiveInsetShrink(styleAt(cur, 27), cr[2], cr[3]);
              if (ancInset) {
                cx1 += ancInset[3];
                cy1 += ancInset[0];
                cx2 -= ancInset[1];
                cy2 -= ancInset[2];
              }
              if (clipX) {
                x1 = Math.max(x1, cx1);
                x2 = Math.min(x2, cx2);
              }
              if (clipY) {
                y1 = Math.max(y1, cy1);
                y2 = Math.min(y2, cy2);
              }
              if (x2 - x1 < 1.5 || y2 - y1 < 1.5) {
                return { hidden: true, clipped: true, visibleRect: [x1, y1, 0, 0] };
              }
              if (strictContainment) {
                if (
                  (clipX && (rect[0] < cx1 - 1 || rect[0] + rect[2] > cx2 + 1)) ||
                  (clipY && (rect[1] < cy1 - 1 || rect[1] + rect[3] > cy2 + 1))
                ) {
                  clipped = true;
                }
              }
            }
          }
        }
      }
      if (!seeking && (cPos === 'absolute' || cPos === 'fixed')) seeking = cPos;
      cur = parentOf(cur);
    }
    const visW = Math.max(0, x2 - x1);
    const visH = Math.max(0, y2 - y1);
    if (!strictContainment && origArea > 0 && visW * visH < origArea * 0.92) clipped = true;
    return { hidden: false, clipped, visibleRect: [x1, y1, visW, visH] };
  };
  const checkAncestorOverflowClip = (
    ni: number,
    rect: Rect,
    pos: string,
    clipScrollable: boolean,
    strictContainment = false,
  ): { hidden: boolean; clipped: boolean; visibleRect: Rect } =>
    computePaintClipRect(ni, rect, pos, clipScrollable, strictContainment);

  // Compte rapide des liens <a> enfants directs/proches d'un bloc éditorial + détection petite icône SVG chevron à droite (zéro-ARIA)
  const countChildLinks = (ni: number): number => {
    const kids = childrenByParent[ni];
    if (!kids) return 0;
    let cnt = 0;
    for (const k of kids) {
      if (tagOf(k) === 'A') cnt++;
      else {
        const gk = childrenByParent[k];
        if (gk && gk.length <= 6) {
          for (const g of gk) if (tagOf(g) === 'A') cnt++;
        }
      }
    }
    return cnt;
  };
  const hasRightSmallIconChild = (ni: number, rect: Rect): boolean => {
    if (rect[2] < 36 || rect[3] > 68) return false;
    const kids = childrenByParent[ni];
    if (!kids || kids.length === 0 || kids.length > 8) return false;
    const rightZone = rect[0] + rect[2] * 0.55;
    for (const k of kids) {
      const kt = tagOf(k);
      if (kt === 'SVG' || kt === 'I' || kt === 'SPAN') {
        const kr = niRect[k];
        if (kr && kr[2] >= 6 && kr[2] <= 24 && kr[3] >= 6 && kr[3] <= 24 && kr[0] >= rightZone) {
          if (kt === 'SVG' || !(directTextByParent[k]?.length)) return true;
        }
      }
    }
    return false;
  };

  return {
    ...d,
    MAX_SUBTREE_DEPTH,
    clippedCellLabels,
    subtreeText,
    isInsideMainContent,
    formOwner,
    nearestForm,
    isInsideBreadcrumb,
    establishesFixedBlock,
    clipsToBox,
    computePaintClipRect,
    checkAncestorOverflowClip,
    countChildLinks,
    hasRightSmallIconChild,
  };
}

export type DocMidState = ReturnType<typeof attachSubtreeAndDomHelpers>;
