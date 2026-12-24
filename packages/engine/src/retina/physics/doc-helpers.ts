import {
  dialogQuestions,
  duplicateIds,
  enclosingLinks,
  pageNavigation,
  type ControlGroup,
} from "../control-identity";
import { cellLinkRuns, registerCaption } from "../rendered-text";
import {
  KERNEL_COMPUTED_STYLES,
  normalizePunctuation,
  type AtomeVisuel,
  type Rect,
  type Rgba,
  type TableCellGeometry,
} from "../physics-types";
import {
  NOIR,
  choisirMeilleurSrcset,
  chromaticSignals,
  colorDelta,
  compositeOver,
  contrastRatio,
  estUrlImagePlaceholder,
  intersectRect,
  parseFontWeight,
  pxNum,
  rectContains,
  sameRgba,
  sameStyle,
} from "./css-optics";
import type { HiddenInput, RawNodeInfo, RawOptics, TableContext } from "./raw-types";
import type { DocMidState } from "./subtree-text";

export function attachDocControlHelpers(d: DocMidState) {
  const {
    state,
    strings,
    ctx,
    doc,
    docKey,
    strAt,
    nodeType,
    nodeName,
    nodeValue,
    backendIds,
    attrsArr,
    shadowTypeRaw,
    lStyles,
    slots,
    tagOf,
    parentOf,
    directTextByParent,
    niToBox,
    niRect,
    niLayoutText,
    styleAt,
    childrenByParent,
    orderedChildrenByParent,
    effOpacity,
    effBg,
    pageBg,
    perceptualHideReason,
    parseAttrs,
    MAX_SUBTREE_DEPTH,
    subtreeText,
    clipsToBox,
    clippedCellLabels,
  } = d;
  const { vw, vh, scrollY, opts, mainDocs, recordHidden, snapshotRgba } = state;
  // Passe 1 : collecter les cases/radios cachées (ex. left:-9999px) liées à un <label for="id">
  // + collecter les <source srcset> enfants de <picture> et les href d'ancêtres <a> pour les <img> cliquables.
  const hiddenInputsById = new Map<string, HiddenInput>();
  const hiddenInputByParent = new Map<number, HiddenInput>();

  // HTML5 <details> without `open`: only the <details> element itself and its first
  // direct <summary> subtree are rendered by the browser; all other descendants are
  // unrendered inside the UA shadow slot even if DOMSnapshot reports non-zero bounds.
  const closedDetailsCache = new Int8Array(nodeName.length);
  const isInsideClosedDetails = (ni: number): boolean => {
    const cached = closedDetailsCache[ni];
    if (cached !== 0) return cached === 2;
    const p = parentOf(ni);
    if (p < 0 || nodeType[p] !== 1) {
      closedDetailsCache[ni] = 1;
      return false;
    }
    if (tagOf(p) === 'DETAILS' && parseAttrs(p).open === undefined) {
      const firstSummary = childrenByParent[p]?.find((k) => tagOf(k) === 'SUMMARY');
      if (ni !== firstSummary) {
        closedDetailsCache[ni] = 2;
        return true;
      }
    }
    const res = isInsideClosedDetails(p);
    closedDetailsCache[ni] = res ? 2 : 1;
    return res;
  };

  const describeSwatchRgb = (r0: number, g0: number, b0: number): string => {
    const r = Math.max(0, Math.min(255, Math.round(r0)));
    const g = Math.max(0, Math.min(255, Math.round(g0)));
    const b = Math.max(0, Math.min(255, Math.round(b0)));
    const hex = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    const d = max - min;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    let name: string;
    if (l <= 0.13) name = 'Black';
    else if (l >= 0.92 && s <= 0.25) name = 'White';
    else if (s <= 0.12) name = l >= 0.72 ? 'Light Gray' : l <= 0.35 ? 'Dark Gray' : 'Gray';
    else {
      let h = 0;
      if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
      else if (max === gn) h = ((bn - rn) / d + 2) * 60;
      else h = ((rn - gn) / d + 4) * 60;
      if (h < 15 || h >= 345) name = l < 0.32 ? 'Dark Red' : l > 0.72 ? 'Pink' : 'Red';
      else if (h < 42) name = l < 0.36 ? 'Brown' : l > 0.78 && s < 0.55 ? 'Beige' : 'Orange';
      else if (h < 68) name = l > 0.80 && s < 0.60 ? 'Cream' : l < 0.38 ? 'Olive' : 'Yellow';
      else if (h < 162) name = l < 0.30 ? 'Dark Green' : 'Green';
      else if (h < 195) name = l < 0.32 ? 'Teal' : 'Cyan';
      else if (h < 252) name = l < 0.28 ? 'Navy' : l > 0.70 ? 'Light Blue' : 'Blue';
      else if (h < 298) name = l > 0.72 ? 'Lavender' : 'Purple';
      else name = l < 0.35 ? 'Magenta' : 'Pink';
    }
    return `${name} (${hex})`;
  };

  const resolveVisualSwatchColorName = (labelNi: number, allowPlainBg: boolean): string | null => {
    const labelCls = parseAttrs(labelNi).class || '';
    const labelIsSwatch = /swatch|color[-_]?(?:chip|dot|option|circle|box|tile)/i.test(labelCls);
    const queue: Array<[number, number]> = [[labelNi, 0]];
    const seen = new Set<number>();
    while (queue.length > 0) {
      const [cur, depth] = queue.shift()!;
      if (seen.has(cur) || depth > 3) continue;
      seen.add(cur);
      const kids = childrenByParent[cur];
      if (!kids) continue;
      for (const k of kids) {
        if (nodeType[k] !== 1) continue;
        const kt = tagOf(k);
        if (kt === 'INPUT' || kt === 'SCRIPT' || kt === 'STYLE') continue;
        const ka = parseAttrs(k);
        const st = ka.style || '';
        const varRgb = st.match(/--swatch--background\s*:\s*rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i);
        if (varRgb) return describeSwatchRgb(Number(varRgb[1]), Number(varRgb[2]), Number(varRgb[3]));
        const varHex = st.match(/--swatch--background\s*:\s*#([0-9a-f]{6}|[0-9a-f]{3})\b/i);
        if (varHex) {
          const h = varHex[1].length === 3 ? varHex[1].split('').map((c) => c + c).join('') : varHex[1];
          return describeSwatchRgb(parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16));
        }
        const kIsSwatch = labelIsSwatch || /swatch|color[-_]?(?:chip|dot|option|circle|box|tile)/i.test(ka.class || '');
        const kr = niRect[k];
        if ((allowPlainBg || kIsSwatch) && kr && kr[2] >= 8 && kr[2] <= 64 && kr[3] >= 8 && kr[3] <= 64) {
          const kbg = snapshotRgba(styleAt(k, 11));
          if (kbg[3] >= 0.7) {
            return describeSwatchRgb(kbg[0], kbg[1], kbg[2]);
          }
        }
        if (depth < 3) queue.push([k, depth + 1]);
      }
    }
    return null;
  };

  // Index <picture> → meilleure URL <source srcset> + <video> → <source src> + <a> → href pour les <img> enfants
  const pictureSrcByNi = new Map<number, string>();
  const videoSrcByNi = new Map<number, string>();
  const anchorHrefByNi = new Map<number, string>();
  let simpleTool = ctx.depth === 0 && mainDocs.length === 1 && nodeName.length <= 256 &&
    !shadowTypeRaw.size && !opts.oopifSnapshots?.length;
  let textFields = 0;
  let toolButton = 0;
  for (let ni = 0; ni < nodeName.length; ni++) {
    if (nodeType[ni] !== 1) continue;
    const t = tagOf(ni);
    if (simpleTool) {
      const a = parseAttrs(ni);
      if (/^(?:FORM|DIALOG|IFRAME|FRAME|OBJECT|EMBED|SELECT|A|BASE|DETAILS)$/.test(t) ||
          /^(?:TEMPLATE|PORTAL)$/.test(t) || t.includes('-') ||
          Object.keys(a).some(k => /^(?:form|aria-|data-|hidden$|inert$|popover|contenteditable$|role$)/.test(k)) ||
          (t === 'SCRIPT' && a.src !== undefined)) {
        simpleTool = false;
      } else if (t === 'INPUT' || t === 'TEXTAREA') {
        if (++textFields !== 1 || !/^(?:text)?$/i.test(a.type ?? '') ||
            a.autocomplete || a.name || a.readonly !== undefined) simpleTool = false;
      } else if (t === 'BUTTON') {
        const id = backendIds[ni];
        if (toolButton || typeof id !== 'number' || a.type !== 'button' || a.name) simpleTool = false;
        else toolButton = id;
      }
    }
    if (t === 'SOURCE') {
      const p = parentOf(ni);
      if (p >= 0 && tagOf(p) === 'PICTURE' && !pictureSrcByNi.has(p)) {
        const a = parseAttrs(ni);
        const best = choisirMeilleurSrcset(a['data-srcset'] || a.srcset || '') || (a.src && !estUrlImagePlaceholder(a.src) ? a.src : '');
        if (best) pictureSrcByNi.set(p, best);
      } else if (p >= 0 && tagOf(p) === 'VIDEO' && !videoSrcByNi.has(p)) {
        const a = parseAttrs(ni);
        const vSrc = (a.src || a['data-src'] || '').trim();
        if (vSrc && !/^javascript:/i.test(vSrc) && !estUrlImagePlaceholder(vSrc)) {
          videoSrcByNi.set(p, vSrc.slice(0, 600));
        }
      }
    } else if (t === 'A') {
      const a = parseAttrs(ni);
      const hRaw = (a.href || '').trim();
      if (hRaw && !hRaw.startsWith('#') && !/^javascript:/i.test(hRaw)) {
        anchorHrefByNi.set(ni, hRaw.slice(0, 300));
      }
    }
  }

  if (simpleTool && textFields === 1) state.toolButtonId = toolButton;

  const findAncestorAnchorHref = (ni: number): string => {
    let cur = parentOf(ni);
    for (let depth = 0; depth < 3 && cur >= 0; depth++) {
      const h = anchorHrefByNi.get(cur);
      if (h) return h;
      cur = parentOf(cur);
    }
    return '';
  };

  // Each document (including nested frames) gets its own keys. Walk the
  // actual ancestry, never infer a group from overlapping bounding boxes.
  const groups = new Map<number, ControlGroup | undefined>();
  const groupOf = (ni: number, depth = 0): ControlGroup | undefined => {
    if (ni < 0 || depth >= 64) return undefined;
    if (groups.has(ni)) return groups.get(ni);
    const tag = tagOf(ni);
    if (tag === '#DOCUMENT-FRAGMENT' || tag === '#DOCUMENT') return undefined;
    const parent = groupOf(parentOf(ni), depth + 1);
    const role = parseAttrs(ni).role;
    const dialog = tag === 'DIALOG' || role === 'dialog' || role === 'alertdialog';
    const semantic = dialog || /^(?:FIELDSET|SECTION|ARTICLE|ASIDE|FORM)$/.test(tag) ||
      /^(?:group|radiogroup|region|tabpanel|form)$/.test(role);
    const id = backendIds[ni];
    const group: ControlGroup | undefined = semantic ? {
      parent, legend: tag === 'FIELDSET', dialog: dialog ? (typeof id === 'number' ? id : undefined) : parent?.dialog,
    } : parent;
    groups.set(ni, group);
    return group;
  };
  // An editable descendant or text inside a control must never count as a
  // separate preview. Memoize ancestors within this document only.
  const captionParents = new Map<number, boolean>();
  const captionAllowed = (ni: number, depth = 0): boolean => {
    const p = parentOf(ni);
    if (p < 0) return true;
    if (depth >= 64) return false;
    const prior = captionParents.get(p);
    if (prior !== undefined) return prior;
    const attrs = parseAttrs(p);
    const ok = attrs.contenteditable === undefined &&
      !/^(?:A|BUTTON|SELECT|TEXTAREA|INPUT|DATALIST|OPTION)$/.test(tagOf(p)) &&
      !/^(?:textbox|searchbox|spinbutton|button|link|tab|option|combobox)$/i.test(attrs.role || '') &&
      captionAllowed(p, depth + 1);
    captionParents.set(p, ok);
    return ok;
  };

  if (ctx.depth === 0) {
    // A header inside an article or a table belongs to that content. Check
    // the entire ancestry, then require a horizontal peer in the same band.
    if (anchorHrefByNi.size >= 2) state.indexNavigation = (atoms, selected) => {
      const bands = new Map<number, AtomeVisuel[]>();
      const bottom = Math.min(180, vh * 0.24);
      const roles = new Map<number, string>();
      for (const a of atoms) {
        const link = a.isNativeLink && a.href && !a.isToggle && !a.isDropdown;
        // A search box can share a rendered line with the last link of a
        // wrapped menu. Plain text inputs need a search prediction at layout.
        const searchCandidate = a.tag === 'INPUT' &&
          (a.inputType === 'search' || a.roleAttr === 'searchbox' || a.inputType === 'text');
        const control = a.tag === 'SUMMARY' || searchCandidate;
        if ((!link && !control) || a.frameDepth || a.zPlane !== 0 ||
            !a.inViewport || a.occluded || a.opticallyInvisible || a.pointerNone ||
            a.isBreadcrumb || a.isMainContent || a.tableCell || a.preBlockId ||
            a.isTab || a.isInlineProseLink ||
            (scrollY >= 40 && !a.fixedOrSticky)) continue;
        const [x, y, w, h] = a.vpRect;
        if (x + w / 2 < 0 || x + w / 2 >= vw || y < -2 || y + h > bottom || h > 90) continue;
        let owner = -1;
        let p = parentOf(selected[a.idx].ni);
        for (let depth = 0; p >= 0 && depth < 48; depth++, p = parentOf(p)) {
          const tag = tagOf(p);
          if (tag === 'FORM' && (!searchCandidate || owner >= 0)) break;
          if (/^(?:MAIN|ARTICLE|SECTION|ASIDE|FOOTER|DIALOG|TABLE|#DOCUMENT-FRAGMENT)$/.test(tag)) break;
          let role = roles.get(p);
          if (role === undefined) {
            role = parseAttrs(p).role?.trim().toLowerCase() ?? '';
            roles.set(p, role);
          }
          if (role && /^(?:main|article|complementary|contentinfo|dialog|alertdialog|tablist|menu|toolbar|tree|grid)$/.test(role)) break;
          if (tag === 'HEADER' || tag === 'NAV' || role === 'navigation' || role === 'banner') {
            const box = niRect[p];
            // A display:contents header has no box of its own. Its children
            // must still pass the same viewport and alignment tests.
            if (!box && tag === 'HEADER') owner = p;
            else if (box && box[3] <= bottom && box[2] > w && box[1] - scrollY >= -4 &&
                     box[1] - scrollY + box[3] <= bottom + 4) owner = p;
          }
        }
        if (p >= 0 || owner < 0) continue;
        const peers = bands.get(owner);
        if (peers) peers.push(a);
        else bands.set(owner, [a]);
      }
      for (const peers of bands.values()) {
        const links = peers.filter(a => a.isNativeLink);
        if (links.length < 2) continue;
        for (const a of peers) {
          const [x, y, w, h] = a.vpRect;
          // A field needs just one aligned neighbour in a multi-link
          // landmark. It cannot turn a standalone form into navigation.
          let count = a.isNativeLink || a.tag === 'INPUT' ? 1 : 0;
          for (const peer of links) {
            const [px, py, pw, ph] = peer.vpRect;
            if (peer === a || (px + pw > x + 1 && x + w > px + 1)) continue;
            if (Math.abs(y + h / 2 - py - ph / 2) > 10) continue;
            if (++count === 2) { pageNavigation.add(a); break; }
          }
        }
      }
    };
    // Keep only opaque identities for large enclosing links. A sibling link,
    // shared CSS background or overlapping rectangle is not an ancestor.
    if (anchorHrefByNi.size >= 2) state.indexCardLinks = (atoms, selected) => {
      const links = new Map<number, { anchor: number; destination: number }>();
      const destinations = new Map<string, number>();
      const base = strAt(doc.baseURL) || strAt(doc.documentURL);
      for (const a of atoms) {
        if (a.frameDepth || !a.inViewport || a.tag !== 'A' || !a.isNativeLink || a.tableCell || a.preBlockId ||
            a.fixedOrSticky || a.vpRect[2] < 64 || a.vpRect[3] < 48) continue;
        const ni = selected[a.idx].ni;
        if (!anchorHrefByNi.has(ni) || !childrenByParent[ni]?.length) continue;
        const href = parseAttrs(ni).href?.trim();
        if (!href || href.length > 2048) continue;
        let url: URL;
        try { url = new URL(href, base); } catch { continue; }
        if (!/^https?:$/.test(url.protocol) || url.username || url.password) continue;
        const key = url.origin + url.pathname;
        const destination = destinations.get(key) ?? destinations.size;
        destinations.set(key, destination);
        links.set(ni, { anchor: a.idx, destination });
      }
      if (destinations.size < 2) return;
      for (const a of atoms) {
        if (a.frameDepth || !a.inViewport || a.tableCell || a.preBlockId || a.fixedOrSticky) continue;
        let ni = selected[a.idx].ni;
        for (let depth = 0; ni >= 0 && depth < 16; depth++, ni = parentOf(ni)) {
          if (tagOf(ni) === '#DOCUMENT-FRAGMENT') break;
          if (tagOf(ni) !== 'A') continue;
          const owner = links.get(ni);
          if (owner) enclosingLinks.set(a, owner);
          break;
        }
      }
    };
    // A sticky menu may be painted over a product while both remain in plane 0.
    // Keep real enclosing boxes, including the menu's own background.
    state.foreignNavigation = (ni, boxId) => {
      let sticky = false, menu = false;
      for (let depth = 0; ni >= 0 && depth < 128; depth++, ni = parentOf(ni)) {
        if (backendIds[ni] === boxId) return false;
        if (styleAt(ni, 4) === 'sticky') sticky = true;
        if (!menu && (tagOf(ni) === 'NAV' || parseAttrs(ni).role?.toLowerCase() === 'navigation')) menu = true;
      }
      return ni < 0 && sticky && menu;
    };
    state.registerMainCaption = (a, ni) => {
      const normalizedDirect = directTextByParent[ni]
        ? normalizePunctuation(directTextByParent[ni].replace(/\s+/gu, ' ').trim())
        : undefined;
      registerCaption(a, ni, normalizedDirect, childrenByParent[ni], captionAllowed);
      if ((a.tag !== 'P' && a.tag !== 'DIV') || a.roleAttr || a.texte.length < 4 || a.texte.length > 240 ||
          !/[?？؟]$/u.test(a.texte) || a.ariaLabelOnly || a.textMasked || a.isEditable || a.isClipped ||
          childrenByParent[ni]?.length || normalizePunctuation(directTextByParent[ni]?.replace(/\s+/gu, ' ').trim() ?? '') !== a.texte ||
          parseAttrs(ni).contenteditable !== undefined) return;
      const group = groupOf(parentOf(ni));
      if (group?.dialog && captionAllowed(ni)) dialogQuestions.set(a, { group, painted: false });
    };
  }
  const raws: RawNodeInfo[] = [];
  const inlineRichTableCellNis = new Set<number>();
  const disjointClippedDirectCells = new Set<number>();
  const pickerPeers: number[] = [];
  // The default submitter can be visually hidden or later in document order.
  // Look it up before visibility filtering and keep the verdict only.
  const defaultSubmissions = new Map<number, number>();
  const postOwners = new Map<number, number>();
  const defaultSaveOwners = new Set<number>();
  const continuations: number[] = [];
  const fieldWrites = new Set<number>();
  // Only walk ancestry for an affirmative operation parameter. A disabled
  // fieldset excludes descendants except those in its first legend.
  const disabledField = (ni: number) => {
    if (parseAttrs(ni).disabled !== undefined) return true;
    for (let child = ni, p = parentOf(ni); p >= 0; child = p, p = parentOf(p)) {
      if (tagOf(p) === 'FIELDSET' && parseAttrs(p).disabled !== undefined &&
          childrenByParent[p]?.find(n => tagOf(n) === 'LEGEND') !== child) return true;
    }
    return false;
  };
  const routeWrites = new Set<number>();
  const declarations = new Map<number, number>();
  const implicitOwners = new Map<number, number>();
  let repeatedIds: Set<string> | undefined;
  const childFramesToWalk: Array<() => void> = [];

  // DOMSnapshot lists parents before children. Share one hint per cell, propagate
  // through wrappers and stop at nested tables, including layout-only tables.
  const tableContexts = slots<TableContext>();
  const clippedTableCells = new Set<number>();
  const clippedLinkInfo = new Map<number, { clipBox: Rect; glyphs: Rect }>();
  const clippedLinkInnerNodes = new Set<number>();
  // Blink reports the full text even after painting an ellipsis. Reject the
  // affected label before aggregation, including its title/ARIA fallback.
  // Do not guess the visible prefix or remove independently visible siblings.
  for (let k = 0; k < nodeType.length; k++) {
    if (nodeType[k] !== 3 || !niLayoutText[k]) continue;
    const glyphs = niRect[k];
    if (!glyphs || glyphs[2] <= 0 || glyphs[3] <= 0) continue;
    const holder = niRect[parentOf(k)];
    const srOnly = holder && holder[2] <= 2 && holder[3] <= 2 && perceptualHideReason(parentOf(k));
    let clipped = false;
    let disjointClip = false;
    let clipYHit = false;
    let tightClipBox: Rect | null = null;
    let linkNi = -1;
    let linkDepth = -1;
    let cur = parentOf(k);
    for (let depth = 0; cur >= 0 && depth <= MAX_SUBTREE_DEPTH; depth++, cur = parentOf(cur)) {
      const tag = tagOf(cur);
      if (linkNi < 0 && tag === 'A') {
        const aAttrs = parseAttrs(cur);
        const hRaw = (aAttrs.href || '').trim();
        if (hRaw && !/^javascript:/i.test(hRaw)) {
          linkNi = cur;
          linkDepth = depth;
        }
      }
      const box = niRect[cur];
      if (box) {
        const ox = styleAt(cur, 19), oy = styleAt(cur, 20);
        const cxHidden = ox === 'hidden' || ox === 'clip';
        const cyHidden = oy === 'hidden' || oy === 'clip';
        const clipX = cxHidden && (glyphs[0] < box[0] - 1 || glyphs[0] + glyphs[2] > box[0] + box[2] + 1);
        const clipY = cyHidden && (glyphs[1] < box[1] - 2 || glyphs[1] + glyphs[3] > box[1] + box[3] + 2);
        if (clipX || clipY) {
          clipped = true;
          if (clipY) clipYHit = true;
          const outX = cxHidden && (glyphs[0] + glyphs[2] <= box[0] || glyphs[0] >= box[0] + box[2]);
          const outY = cyHidden && (glyphs[1] + glyphs[3] <= box[1] || glyphs[1] >= box[1] + box[3]);
          if (outX || outY) disjointClip = true;
          const nextBox: Rect = [
            cxHidden ? box[0] : -1e9,
            cyHidden ? box[1] : -1e9,
            cxHidden ? box[2] : 2e9,
            cyHidden ? box[3] : 2e9,
          ];
          tightClipBox = tightClipBox ? intersectRect(tightClipBox, nextBox) : nextBox;
        }
      }
      if (tag === 'BODY' || tag === 'TR') break;
      const attrs = attrsArr[cur];
      if (tag !== 'TD' && tag !== 'TH' &&
          !(Array.isArray(attrs) && attrs.length && /^(?:cell|gridcell|rowheader|columnheader)$/i.test(parseAttrs(cur).role))) continue;
      // A name for screen readers is not a visible text that was cut: only its own words go, and the icon button or the
      // price beside it stays.
      if (clipped && srOnly) {
        clippedCellLabels.add(parentOf(k));
        recordHidden(docKey, parentOf(k), 'clipped_table_text');
      } else if (clipped) {
        let preservedClippedLink = false;
        if (linkNi >= 0 && !disjointClip && !clipYHit && tightClipBox) {
          const visInter = intersectRect(glyphs, tightClipBox);
          const clipBoxW = tightClipBox[2];
          const clipBoxH = Math.min(tightClipBox[3], niRect[cur]?.[3] ?? tightClipBox[3]);
          const startsInside = glyphs[0] >= tightClipBox[0] - 2 && glyphs[0] < tightClipBox[0] + clipBoxW - 8;
          if (
            visInter &&
            startsInside &&
            clipBoxW >= 24 &&
            clipBoxH >= 8 &&
            visInter[2] >= 12 &&
            visInter[3] >= 6
          ) {
            preservedClippedLink = true;
            clippedTableCells.add(cur);
            for (let n = parentOf(k), i = 0; i < linkDepth && n >= 0; i++, n = parentOf(n)) {
              clippedLinkInnerNodes.add(n);
            }
            for (let up = parentOf(linkNi), i = linkDepth + 1; i <= depth && up >= 0; i++, up = parentOf(up)) {
              clippedCellLabels.add(up);
            }
            const existing = clippedLinkInfo.get(linkNi);
            if (!existing) {
              clippedLinkInfo.set(linkNi, { clipBox: tightClipBox, glyphs });
            } else {
              const mergedClip = intersectRect(existing.clipBox, tightClipBox) ?? existing.clipBox;
              clippedLinkInfo.set(linkNi, { clipBox: mergedClip, glyphs: existing.glyphs });
            }
          }
        }
        if (!preservedClippedLink) {
          if (disjointClip) {
            for (let n = parentOf(k), i = 0; i < depth; i++, n = parentOf(n)) clippedCellLabels.add(n);
            if (depth === 0) disjointClippedDirectCells.add(cur);
          } else {
            for (let n = parentOf(k), i = 0; i <= depth; i++, n = parentOf(n)) clippedCellLabels.add(n);
          }
          recordHidden(docKey, parentOf(k), 'clipped_table_text');
        }
      }
      break;
    }
  }
  // A TD with many links can lose its own atom. Preserve only the painted
  // separators between direct links, in snapshot order. No subtree walk.
  const recordCellLinks = (cell: TableCellGeometry, rect: Rect) => {
    const ni = cell.cell;
    const children = childrenByParent[ni];
    if (!children || children.length < 2 || children.length > 32 ||
        rect[1] + rect[3] < scrollY || rect[1] >= scrollY + vh ||
        !children.every(k => tagOf(k) === 'A') || clippedCellLabels.has(ni) || clippedTableCells.has(ni) ||
        perceptualHideReason(ni) || effOpacity(ni) < 0.9 ||
        styleAt(ni, 9).includes('line-through') || styleAt(ni, 0) !== 'table-cell') return;
    const ordered = orderedChildrenByParent[ni]!;
    if (ordered.length > children.length * 2 + 1) return;
    const links: number[] = [];
    const gaps = [''];
    for (const k of ordered) {
      if (nodeType[k] === 1) {
        const bid = backendIds[k];
        if (typeof bid !== 'number' || bid <= 0 || styleAt(k, 0) !== 'inline' ||
            styleAt(k, 4) !== 'static' || !niRect[k] || !rectContains(rect, niRect[k]!, 1)) return;
        links.push(bid);
        gaps.push('');
        continue;
      }
      const gap = strAt(nodeValue[k]).replace(/\s+/gu, ' ');
      if (gaps[links.length] || !/^ ?[,|;:·•/–—+-]? ?$/u.test(gap)) return;
      if (gap.trim()) {
        const box = niRect[k];
        if (!box || box[2] < 1 || box[3] < 3 || !rectContains(rect, box, 1) ||
            niLayoutText[k] !== gap.trim() || styleAt(ni, 1) !== 'visible' ||
            snapshotRgba(styleAt(ni, 10))[3] < 0.9) return;
      }
      gaps[links.length] = gap;
    }
    if (gaps.some(gap => gap.trim())) cellLinkRuns.set(cell, { links, gaps });
  };
  const trackCell = (ni: number, tag: string, role: string, scope: string, rect?: Rect): TableCellGeometry | undefined => {
    const ignored = role === 'none' || role === 'presentation';
    if (tag === 'TABLE' || role === 'table' || role === 'grid' || role === 'treegrid') {
      if (!ignored) tableContexts[ni] = { table: ni, row: -1 };
      return;
    }
    const parent = tableContexts[parentOf(ni)];
    if (!parent) return;
    if (tag === 'TR' || role === 'row') {
      if (!ignored) tableContexts[ni] = { table: parent.table, row: ni, inHead: parent.inHead,
        sticky: parent.sticky || styleAt(ni, 4) === 'sticky' };
      return;
    }
    if (parent.row < 0) {
      tableContexts[ni] = tag === 'THEAD' ? { ...parent, inHead: true, sticky: styleAt(ni, 4) === 'sticky' } : parent;
      return;
    }
    let ctx = parent;
    if (tag === 'TD' || tag === 'TH' || role === 'cell' || role === 'gridcell' ||
        role === 'columnheader' || role === 'rowheader') {
      if (ignored || !rect || rect[2] <= 0 || rect[3] <= 0) return;
      const { table, row } = parent;
      const columnHeader = role === 'columnheader' ||
        (tag === 'TH' && role !== 'rowheader' && !/^row(group)?$/i.test(scope));
      const cell: TableCellGeometry = { table, row, cell: ni, x: rect[0], width: rect[2], y: rect[1], columnHeader };
      if (tag === 'TD' && !columnHeader) recordCellLinks(cell, rect);
      if (clippedCellLabels.has(ni) || clippedTableCells.has(ni)) cell.clippedText = true;
      if (columnHeader && (parent.sticky || styleAt(ni, 4) === 'sticky')) cell.stickyHeaderBottom = rect[1] + rect[3];
      // Django Admin and other grids use an unscoped TH for the record name next to TDs.
      // All descendants share the same cell. A later TD can refine each unscoped TH once.
      if (!parent.inHead && tag === 'TH' && !role && !scope) {
        if (parent.hasData) cell.columnHeader = false;
        else (parent.unscoped ??= []).push(cell);
      } else if (tag === 'TD' && !columnHeader && !parent.hasData) {
        parent.hasData = true;
        for (const header of parent.unscoped ?? []) header.columnHeader = false;
        parent.unscoped = undefined;
      }
      ctx = { table, row, cell };
    }
    tableContexts[ni] = ctx;
    if (!ctx.cell || !rect) return;
    // Absolutely positioned descendants (menus, tooltips) can escape the cell.
    const [x, y, w, h] = niRect[ctx.cell.cell]!;
    const cx = rect[0] + rect[2] / 2, cy = rect[1] + rect[3] / 2;
    if (cx >= x && cx <= x + w && cy >= y && cy <= y + h) return ctx.cell;
  };

  // The styles array contains document-local string indices. Compare all
  // entries and the inherited paint inputs before sharing optical arithmetic.
  // Never reuse a candidate, a visibility decision or an audited pixel.
  const lastStyle = new Map<string, {
    style: unknown[]; parent: Rgba; leaf: boolean; small: boolean; value: RawOptics;
  }>();
  const opticsFor = (ni: number, tag: string, pIdx: number, docRect: Rect, op: number): RawOptics => {
    const parentBg = pIdx >= 0 ? effBg(pIdx) : pageBg;
    const compBg = effBg(ni);
    const leaf = !childrenByParent[ni]?.length;
    const small = docRect[2] <= vw * 0.65 && docRect[3] <= 120;
    const bi = niToBox[ni];
    const style = bi === undefined ? undefined : lStyles[bi];
    const reuse = nodeName.length > 512 && Array.isArray(style) && style.length === KERNEL_COMPUTED_STYLES.length;
    if (reuse) {
      const prev = lastStyle.get(tag);
      if (prev && prev.leaf === leaf && prev.small === small && prev.value.opacity === op &&
          sameRgba(prev.parent, parentBg) && sameRgba(prev.value.bg, compBg) && sameStyle(prev.style, style)) {
        return prev.value;
      }
    }
    const ownBg = snapshotRgba(styleAt(ni, 11));
    const rawColorStr = styleAt(ni, 10);
    const textFillStr = styleAt(ni, 31);
    const fgRaw = snapshotRgba(rawColorStr);
    const textFillRgba = textFillStr ? snapshotRgba(textFillStr) : null;
    const effFgRgba = textFillRgba && textFillStr !== rawColorStr ? textFillRgba : fgRaw;
    const effectiveColorAlpha = rawColorStr || textFillStr ? effFgRgba[3] : 1;
    const fg = effectiveColorAlpha > 0.01 ? compositeOver(effFgRgba, compBg) : rawColorStr || textFillStr ? compBg : NOIR;

    const bwT = pxNum(styleAt(ni, 12));
    const bwR = pxNum(styleAt(ni, 13));
    const bwB = pxNum(styleAt(ni, 14));
    const bwL = pxNum(styleAt(ni, 15));
    const borderWidth = (bwT + bwR + bwB + bwL) / 4;
    const borderColor = snapshotRgba(styleAt(ni, 16));
    const hasBorder = (bwT > 0 || bwR > 0 || bwB > 0 || bwL > 0) && borderColor[3] > 0.08 && colorDelta(borderColor, parentBg) > 0.04;
    const borderRadius = pxNum(styleAt(ni, 17));
    const shadowRaw = styleAt(ni, 18);
    const hasShadow = Boolean(shadowRaw && shadowRaw !== 'none');
    const bgDelta = ownBg[3] > 0.05 ? colorDelta(compBg, parentBg) : 0;
    const contrast = contrastRatio(fg, compBg);
    const td = styleAt(ni, 9);
    const chroma = chromaticSignals(fg, compBg, ownBg[3], borderColor, hasBorder);
    const isSolidFill = ownBg[3] >= 0.7 && bgDelta >= 0.08 && small;
    const rawFsStr = styleAt(ni, 6);
    const parsedFontSize = rawFsStr ? pxNum(rawFsStr) : 14;

    const hasColorAlterEffect =
      (Boolean(styleAt(ni, 30)) && styleAt(ni, 30) !== 'none') ||
      (Boolean(styleAt(ni, 32)) && styleAt(ni, 32) !== 'normal');
    const optique: RawOptics = {
      fontSize: parsedFontSize,
      fontWeight: parseFontWeight(styleAt(ni, 7)),
      italic: styleAt(ni, 8) === 'italic' || styleAt(ni, 8) === 'oblique',
      strikethrough: td.includes('line-through'),
      underline: td.includes('underline'),
      fg,
      bg: compBg,
      ownBgAlpha: ownBg[3],
      bgDelta,
      contrast,
      hasBorder,
      borderWidth,
      borderRadius,
      hasShadow,
      isSolidFill,
      redSalience: chroma.redSalience,
      greenSalience: chroma.greenSalience,
      accentSalience: chroma.accentSalience,
      opacity: op,
      colorAlpha: effectiveColorAlpha,
      fgRaw: effFgRgba,
      uniformDirectTextColor: !hasColorAlterEffect && leaf,
    };

    if (reuse && lastStyle.size < 128) lastStyle.set(tag, { style, parent: parentBg, leaf, small, value: optique });
    return optique;
  };

  const getRepeatedIds = (): Set<string> => (repeatedIds ??= duplicateIds(attrsArr, strings));

  return {
    ...d,
    hiddenInputsById,
    hiddenInputByParent,
    isInsideClosedDetails,
    describeSwatchRgb,
    resolveVisualSwatchColorName,
    pictureSrcByNi,
    videoSrcByNi,
    anchorHrefByNi,
    findAncestorAnchorHref,
    groupOf,
    captionAllowed,
    raws,
    inlineRichTableCellNis,
    disjointClippedDirectCells,
    pickerPeers,
    defaultSubmissions,
    postOwners,
    defaultSaveOwners,
    continuations,
    fieldWrites,
    disabledField,
    routeWrites,
    declarations,
    implicitOwners,
    getRepeatedIds,
    childFramesToWalk,
    tableContexts,
    clippedTableCells,
    clippedLinkInfo,
    clippedLinkInnerNodes,
    recordCellLinks,
    trackCell,
    opticsFor,
  };
}

export type DocFullState = ReturnType<typeof attachDocControlHelpers>;
