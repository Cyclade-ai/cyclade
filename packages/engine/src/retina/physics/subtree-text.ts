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
import { intersectionArea, rectContains } from "./css-optics";
import type { CssWords } from "../evidence-store";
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
    niPaint,
    tagOf,
    parentOf,
    shadowScopeOf,
    styleAt,
    effOpacity,
    perceptualHideReason,
    parseAttrs,
    generatedText,
    regularText,
    interactiveText,
    slots,
  } = d;
  const { recordHidden, recordUnicodeStrip } = state;
  const MAX_SUBTREE_DEPTH = 12;
  const clippedCellLabels = new Set<number>();

  // Words written in CSS ("12,50 €" in ::after) are on screen but not in the
  // DOM. Only the view needs them: live checks compare with `innerText`.
  // A label names its field for the caller, so its text stays the DOM text.
  const withGenerated = new Set<number>();
  const visibleGenerated = new Map<number, string>();
  const generatedPaths = new Map<number, number[]>();
  let generated = false;
  let generatedCache: (string | undefined)[] = [];
  /** The box of a CSS text without its padding, which can be the only space before the next word. */
  const textBox = (k: number): Rect | undefined => {
    const box = niRect[k];
    if (!box) return undefined;
    const left = pxNum(styleAt(k, 26));
    return [box[0] + left, box[1], Math.max(0, box[2] - left - pxNum(styleAt(k, 24))), box[3]];
  };
  /** The CSS words that `displayedText(ni)` holds. */
  const cssWordsOf = (ni: number): CssWords[] =>
    [...visibleGenerated].filter(([k]) => generatedPaths.get(k)?.includes(ni)).map(([k, text]) => ({
      text, rect: textBox(k)!, color: state.snapshotRgba(styleAt(k, 31) || styleAt(k, 10)),
    }));
  /** The text of `ni` with its visible CSS text, or undefined without any. */
  let aroundTables = false;
  /** The text of a box without that of the tables it holds: the cells say their own words. */
  const textAroundTables = (ni: number): string => {
    generatedCache = [];
    aroundTables = true;
    try {
      return subtreeText(ni);
    } finally {
      aroundTables = false;
    }
  };
  const displayedText = (ni: number): string | undefined => {
    if (!withGenerated.has(ni)) return undefined;
    generated = true;
    generatedCache = [];
    try {
      return subtreeText(ni);
    } finally {
      generated = false;
    }
  };

  const subtreeText = (ni: number, depth = 0, insideVisibleInteractive = false): string => {
    if (depth > MAX_SUBTREE_DEPTH || clippedCellLabels.has(ni)) return '';
    const textCache = generated || aroundTables ? generatedCache : insideVisibleInteractive ? interactiveText : regularText;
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
    let ordered = orderedChildrenByParent[ni];
    if (generated && withGenerated.has(ni)) {
      // Blink may list a pseudo-element out of its painted order.
      const kids = [...new Set([...(ordered ?? []), ...(childrenByParent[ni] ?? []).filter((k) => visibleGenerated.has(k))])];
      const rank = (k: number) => (!visibleGenerated.has(k) ? 1 : tagOf(k) === '::BEFORE' ? 0 : 2);
      ordered = kids.sort((a, b) => rank(a) - rank(b));
    }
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
          if (raw) pieces.push({ raw, isInline: !parentIsFlexOrGrid, ...(generated ? { rect: niRect[k] } : {}) });
        } else if (walkElems) {
          const ktTag = tagOf(k);
          const css = generated ? visibleGenerated.get(k) : undefined;
          if (css !== undefined) {
            pieces.push({ raw: css, isInline: !parentIsFlexOrGrid && styleAt(k, 0) === 'inline', rect: textBox(k) });
            continue;
          }
          if (aroundTables && ktTag === 'TABLE') {
            pieces.push({ raw: ' ', isInline: false });
            continue;
          }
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
            // `<span>&nbsp;</span>` is a space, however thin.
            const only = orderedChildrenByParent[k]?.length === 1 ? orderedChildrenByParent[k]![0] : -1;
            const isSpace = kr && kr[2] >= 1 && only >= 0 && nodeType[only] === 3 && /^\s+$/.test(strAt(nodeValue[only]));
            if (isSpace || (kr && kr[2] >= 4 && kr[3] >= 4)) pieces.push({ raw: ' ', isInline: false });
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

  // What can lie over a text: an opaque box, or a picture. Backgrounds made of an image are left to the pixels.
  const covers: number[] = [];
  // Over the cells of a table, only what is laid there: a panel, a frozen column, a sticky header.
  const panels: number[] = [];
  /** Its background fills its whole box: nothing blends, cuts, turns or fades it. */
  const isSolid = (k: number): boolean => {
    if (/%/.test(styleAt(k, 17)) || pxNum(styleAt(k, 17)) > 24) return false;
    for (let up = k; up >= 0; up = parentOf(up)) {
      if (!/^(?:|normal)$/.test(styleAt(up, 32))) return false;
      if ([27, 30, 34, 61, 62].some((i) => !/^(?:|none)$/.test(styleAt(up, i)))) return false;
      if (!/^(?:|none|matrix\(1, 0, 0, 1, .*)$/.test(styleAt(up, 33))) return false;
    }
    return true;
  };
  for (let k = 0; k < niRect.length; k++) {
    if (nodeType[k] !== 1 || !niRect[k]) continue;
    const alpha = state.snapshotRgba(styleAt(k, 11))[3];
    if (alpha * effOpacity(k) >= 0.9 && (rectArea(niRect[k]!) >= 40_000 || /^(?:absolute|fixed|sticky)$/.test(styleAt(k, 4))) && isSolid(k)) panels.push(k);
    if (generatedText.size && (alpha >= 0.5 || /^(?:IMG|CANVAS|IFRAME|VIDEO)$/.test(tagOf(k)))) covers.push(k);
  }
  const isCovered = (k: number, box: Rect, over = covers, enough?: (seen: Rect) => boolean): boolean =>
    over.some((c) => {
      const area = box[2] * box[3] * 0.4;
      if (c === k || (niPaint[c] ?? -1) <= (niPaint[k] ?? niPaint[parentOf(k)] ?? Infinity) || intersectionArea(niRect[c]!, box) < area) return false;
      if ((styleAt(c, 27) || 'none') !== 'none' || effOpacity(c) < 0.5 || perceptualHideReason(c) !== null) return false;
      const { hidden, visibleRect } = computePaintClipRect(c, niRect[c]!, styleAt(c, 4), true);
      if (hidden || intersectionArea(visibleRect, box) < area || (enough && !enough(visibleRect))) return false;
      for (let up = parentOf(k); up >= 0; up = parentOf(up)) if (up === c) return false;
      return true;
    });

  for (const [k, raw] of generatedText) {
    const clean = sanitizePerceptualText(raw).clean;
    const text = clean.trim();
    const box = niRect[k];
    // Counters, bullets, quotes and icon glyphs carry no words.
    if (text.length > 80 || !(/\p{L}{2}/u.test(text) || /\p{N}/u.test(text) || /^[%‰°\p{Sc}]$/u.test(text)) || /^[\p{N}.)\s]+$/u.test(text)) continue;
    if (/\p{Co}/u.test(text) || !box || box[2] < 4 || box[3] < 6) continue;
    // An icon font draws the word "expand_more" as one sign, far narrower than its letters.
    const em = pxNum(styleAt(k, 6));
    if (em > 0 && text.length >= 3 && (box[2] * box[3] < text.length * em * em * 0.25 ||
      (/^[a-z_\d]+$/.test(text) && Math.abs(box[2] - em) < em * 0.05 && Math.abs(box[3] - em) < em * 0.05))) continue;
    if (effOpacity(k) < 0.4 || perceptualHideReason(k) !== null) continue;
    const position = styleAt(k, 4);
    // A label placed beside the value of its cell, on narrow tables. Elsewhere such a text is a decoration or a tooltip.
    const cell = parentOf(k);
    if (position === 'fixed' || (position === 'absolute' && !(/^(?:TD|TH)$/.test(tagOf(cell)) && styleAt(cell, 4) === 'relative' && niRect[cell] &&
      rectContains(niRect[cell]!, box, 1) && !(orderedChildrenByParent[cell] ?? []).some((o) => o !== k && niRect[o] && intersectionArea(niRect[o]!, box) > 0)))) continue;
    // Its own box can cut the words or push them out. The reported box does not say so.
    if (/^(?:hidden|clip)$/.test(styleAt(k, 19)) || /^(?:hidden|clip)$/.test(styleAt(k, 20)) || Math.abs(pxNum(styleAt(k, 29))) > em * 3) continue;
    // Cut by `overflow`, an ellipsis, a line clamp or the edge of the page.
    const { hidden, visibleRect } = computePaintClipRect(k, box, position, false);
    if (hidden || visibleRect[2] < box[2] * 0.85 || visibleRect[3] < box[3] * 0.7 || box[0] + box[2] / 2 > state.vw) continue;
    const path: number[] = [];
    let ni = parentOf(k);
    for (; ni >= 0 && path.length < 6 && !/^(?:LABEL|BUTTON|BODY)$/.test(tagOf(ni)); ni = parentOf(ni)) path.push(ni);
    if (/^(?:LABEL|BUTTON)$/.test(tagOf(ni)) || path.some((p) => /^(?:button|tab|option|menuitem)$/.test(parseAttrs(p).role ?? ''))) continue;
    if (isCovered(k, box)) continue;
    visibleGenerated.set(k, clean);
    generatedPaths.set(k, path);
    for (const p of path) withGenerated.add(p);
  }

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
  /** Whether `ni` shows words of its own: not those of its links, controls and headings, nor those outside its box. */
  // "Dear all, here is the order. <table>": the box says its own words, the cells say theirs.
  const tableHolders = new Set<number>();
  for (let k = 0; k < nodeType.length; k++) {
    if (tagOf(k) === 'TABLE') for (let up = parentOf(k); up >= 0 && !tableHolders.has(up); up = parentOf(up)) tableHolders.add(up);
  }
  const holdsTable = (ni: number): boolean => tableHolders.has(ni) && !/^(?:TABLE|TBODY|TR|TD|TH)$/.test(tagOf(ni));
  /** What `over` leaves of a text is less than its first word on one side, than its last word on the other, and than a line. */
  const leavesNoWord = (k: number, seen: Rect, over: Rect): boolean => {
    const whole = niRect[k]!;
    const em = pxNum(styleAt(parentOf(k), 6)) || 16;
    const text = strAt(nodeValue[k]).trim();
    // "$7 145" is one number.
    const words = text.replace(/(\d)\s(?=\d{3})/g, '$1.').split(/\s+/);
    const oneLine = whole[3] < em * 1.9;
    const sign = oneLine ? whole[2] / text.length : em * 0.5;
    // The word at the edge of a cut text, or of a line in the middle of a text, is not known: two signs at most.
    const limit = (word: string, cut: boolean) => (oneLine && !cut ? word.length * 0.9 : 2) * sign;
    const right = (rect: Rect) => rect[0] + rect[2], bottom = (rect: Rect) => rect[1] + rect[3];
    return (
      over[0] - seen[0] <= limit(words[0]!, seen[0] > whole[0] + 1) &&
      right(seen) - right(over) <= limit(words[words.length - 1]!, right(seen) < right(whole) - 1) &&
      over[1] - seen[1] <= em * 0.5 &&
      bottom(seen) - bottom(over) <= em * 0.5
    );
  };
  /** Every word of a cell lies under a panel. The place of the words counts, not that of the cell. */
  const liesUnderPanel = (ni: number): boolean => {
    if (!panels.length || !niRect[ni]) return false;
    const words: number[] = [];
    let unknown = false;
    const collect = (parent: number, depth: number): void => {
      for (const k of orderedChildrenByParent[parent] ?? []) {
        if (words.length > 40) return;
        if (nodeType[k] === 3) {
          if (!niRect[parent] || !strAt(nodeValue[k]).trim()) continue;
          // Words of unknown place are taken as visible.
          if (!niRect[k]) unknown = true;
          else words.push(k);
        } else if (depth < 8) collect(k, depth + 1);
      }
    };
    collect(ni, 0);
    if (unknown || !words.length || words.length > 40) return false;
    if (computePaintClipRect(ni, niRect[ni]!, styleAt(ni, 4), true).hidden) return false;
    return words.every((k) => {
      // What the scroll area of the table cuts is not on screen either.
      const { hidden, visibleRect } = computePaintClipRect(k, niRect[k]!, 'static', true);
      return hidden || isCovered(k, visibleRect, panels, (over) => leavesNoWord(k, visibleRect, over));
    });
  };
  const hasOwnWords = (ni: number): boolean => {
    const box = niRect[ni];
    if (!box) return false;
    const says = (k: number) => /[\p{L}\p{N}]/u.test(directTextByParent[k] ?? '');
    const inside = (k: number): boolean => {
      const rect = niRect[k];
      const seen = rect && intersectRect(box, rect);
      return Boolean(rect && seen && rectArea(seen) >= rectArea(rect) * 0.9);
    };
    let budget = 60;
    const search = (parent: number, depth: number): boolean =>
      (childrenByParent[parent] ?? []).some((k) => {
        const tag = tagOf(k);
        if (budget-- <= 0 || perceptualHideReason(k)) return false;
        // A paragraph as large as its box can be dropped as a duplicate of that box.
        if (PROSE_BLOCK_TAGS.has(tag)) return depth === 0 && says(k) && inside(k);
        if (tag === 'A' || !(INLINE_TEXT_TAGS.has(tag) || tag === 'DIV') || parseAttrs(k).role) return false;
        return (says(k) && inside(k)) || (depth < 3 && search(k, depth + 1));
      });
    return says(ni) || search(ni, 0);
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
    hasOwnWords,
    liesUnderPanel,
    holdsTable,
    textAroundTables,
    displayedText,
    cssWordsOf,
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
