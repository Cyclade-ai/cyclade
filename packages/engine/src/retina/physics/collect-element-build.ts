import { decoderNoteCss } from "@cyclade/shared-types";
import type { ButtonCaption } from "../control-identity";
import { sanitizePerceptualText, type MediaKind, type Rect, type TableCellGeometry } from "../physics-types";
import {
  BG_IMAGE_TAGS,
  CARD_TOOLTIP_NOT_DROPDOWN_RE,
  CHEVRON_GLYPH_RE,
  CLICK_ATTRS,
  DROPDOWN_CUE_RE,
  DROPDOWN_DISCLOSURE_RE,
  DROPDOWN_TESTID_RE,
  EDITORIAL_HEADING_TAGS,
  INLINE_TEXT_TAGS,
  INTERACTIVE_TAGS,
  NATIVE_BTN_INPUT_TYPES,
  NATIVE_CHECK_TYPES,
  NATIVE_INPUT_TAGS,
  PROSE_BLOCK_TAGS,
  PROSE_CELL_TAGS,
  PROSE_STOP_TAGS,
  SCROLL_VALUES,
  choisirMeilleurSrcset,
  classifierMediaKind,
  contrastRatio,
  estUrlImagePlaceholder,
  extraireBgImageUrl,
  intersectRect,
  pxNum,
  rectArea,
  rectContains,
} from "./css-optics";
import type { DocFullState } from "./doc-helpers";
import { collectElementGuardHints } from "./guard-hints";
import { resolveTableCellText } from "./inline-table-cell";
import type { RawOptics } from "./raw-types";

export interface CollectPreResult {
  ni: number;
  tag: string;
  bid: number;
  attrs: Record<string, string>;
  inputType: string;
  earlyForm: number | undefined;
  attached: boolean;
  isSubmitButton: boolean;
  roleAttr: string;
  tableCell: TableCellGeometry | undefined;
  disp: string;
  op: number;
  clsAttr: string;
  hasPopup: string;
  isDropdownCheckHack: boolean;
  selfHideReason: string | null;
  clipInfo: { hidden: boolean; clipped: boolean; visibleRect?: Rect };
  position: string;
  fixedRootId: number;
  docRect: Rect;
  frameClipped: boolean;
  scrollClippedOut: boolean;
  paintClipVpRect?: Rect;
  fixedOrSticky: boolean;
  globalPo: number;
  vpRect: Rect;
  pIdx: number;
  optique: RawOptics;
}

export function finishCollectElement(d: DocFullState, pre: CollectPreResult): void {
  const {
    state,
    ctx,
    docKey,
    strAt,
    frameId,
    frameScrollX,
    frameScrollY,
    nodes,
    nodeType,
    nodeName,
    nodeValue,
    backendIds,
    clickableSet,
    hasLiveInputChecked,
    checkedSet,
    selectedSet,
    hasLiveSelection,
    textareaValues,
    inputValues,
    getTextBoxes,
    tagOf,
    parentOf,
    shadowOf,
    shadowScopeOf,
    childCounts,
    directTextByParent,
    niToBox,
    niRect,
    niFrags,
    niLayoutText,
    niStack,
    docDpr,
    styleAt,
    childrenByParent,
    orderedChildrenByParent,
    effOpacity,
    hasBgImageAncestor,
    perceptualHideReason,
    clippedCellLabels,
    clippedLinkInfo,
    subtreeText,
    parseAttrs,
    isInsideMainContent,
    formOwner,
    nearestForm,
    isInsideBreadcrumb,
    countChildLinks,
    hasRightSmallIconChild,
    hiddenInputsById,
    hiddenInputByParent,
    resolveVisualSwatchColorName,
    pictureSrcByNi,
    videoSrcByNi,
    findAncestorAnchorHref,
    groupOf,
    raws,
    disjointClippedDirectCells,
    pickerPeers,
    getRepeatedIds,
  } = d;
  const { vw, vh, scrollX, scrollY, listeners, anchors, recordHidden, recordUnicodeStrip, snapshotRgba } = state;
  const {
    ni,
    tag,
    bid,
    attrs,
    inputType,
    earlyForm,
    attached,
    isSubmitButton,
    roleAttr,
    tableCell,
    disp,
    op,
    clsAttr,
    hasPopup,
    isDropdownCheckHack,
    selfHideReason,
    clipInfo,
    position,
    fixedRootId,
    docRect,
    frameClipped,
    scrollClippedOut,
    paintClipVpRect,
    fixedOrSticky,
    globalPo,
    vpRect,
    pIdx,
    optique,
  } = pre;
  const { borderRadius, fontSize: parsedFontSize, contrast, colorAlpha: effectiveColorAlpha } = optique;

    const clickAttr = Object.keys(attrs).some((k) => CLICK_ATTRS.has(k) || k.startsWith('data-action') || k.startsWith('@click'));
    const editable = attrs.contenteditable !== undefined && attrs.contenteditable !== 'false';
    const extractChildNumericRating = (rootNi: number): string => {
      if (tag !== 'LABEL' && roleAttr !== 'radio' && roleAttr !== 'checkbox' && roleAttr !== 'option') return '';
      const queue: Array<[number, number]> = [[rootNi, 0]];
      while (queue.length > 0) {
        const [cur, depth] = queue.shift()!;
        if (depth > 3) continue;
        for (const k of childrenByParent[cur] ?? []) {
          const ka = parseAttrs(k);
          const kRole = (ka.role || '').toLowerCase();
          const kCls = ka.class || '';
          const rawNow = ka['aria-valuenow'] ?? ka['data-rating'] ?? ka['data-score'] ?? '';
          const rawMax = ka['aria-valuemax'] ?? '5';
          if (
            rawNow &&
            /^\d+(?:\.\d+)?$/.test(rawNow.trim()) &&
            /^\d+(?:\.\d+)?$/.test(rawMax.trim()) &&
            (kRole === 'slider' || kRole === 'img' || kRole === 'meter' || /\b(?:rate|rating|stars?)\b/i.test(kCls))
          ) {
            const now = Number(rawNow.trim());
            const max = Number(rawMax.trim());
            const kr = niRect[k];
            if (
              Number.isFinite(now) &&
              Number.isFinite(max) &&
              max >= 1 &&
              max <= 10 &&
              now >= 0 &&
              now <= max &&
              kr &&
              kr[2] >= 16 &&
              kr[3] >= 8 &&
              effOpacity(k) >= 0.25
            ) {
              return `${now}/${max} ★`;
            }
          }
          if (depth < 3) queue.push([k, depth + 1]);
        }
      }
      return '';
    };
    const cssNote = (!attrs['aria-label'] && !attrs.title && !attrs.alt)
      ? (decoderNoteCss(attrs.class || '', attrs['data-rating'] || attrs['data-score'] || attrs['data-stars'] || attrs['data-star-rating']) ||
          extractChildNumericRating(ni))
      : '';
    const rawDataPh = (attrs['data-placeholder'] || '').trim();
    const dataPlaceholder = rawDataPh && !/^(?:true|false)$/i.test(rawDataPh) ? rawDataPh : '';
    const rawNameHint = (attrs['aria-label'] || attrs.placeholder || dataPlaceholder || attrs.title || attrs.alt || cssNote || '').trim();
    const sanHint = sanitizePerceptualText(rawNameHint);
    if (sanHint.stripped) recordUnicodeStrip(docKey, ni);
    // Vidéo HTML5 visible avec source média réelle (`src`/`poster`/`<source>`) et description `aria-label` (ex. Apple Music `<video role="img" aria-label="...">`)
    // Anti-IPI : un `<video>` vide (sans source), invisible (`op < 0.2`) ou miniature (`< 64×64`) reste bloqué en `hidden_aria_prose`,
    // et la Couche 1B RGB vérifie en outre que la surface vidéo rendue n'est pas un rectangle vierge uniforme (`pixel_blank_media`).
    const videoSrc =
      tag === 'VIDEO'
        ? (attrs.src || attrs['data-src'] || videoSrcByNi.get(ni) || '').trim()
        : '';
    const isValidVideoMedia =
      tag === 'VIDEO' &&
      Boolean(videoSrc) &&
      !/^javascript:/i.test(videoSrc) &&
      !estUrlImagePlaceholder(videoSrc) &&
      docRect[2] >= 64 &&
      docRect[3] >= 64 &&
      op >= 0.2 &&
      sanHint.clean.trim().length >= 2;
    // Neutralise l'abus d'`aria-label`, `title` ou `data-placeholder` fleuve sur un élément non-interactif (vecteur prompt injection caché)
    const isInteractiveRole = /^(button|link|textbox|searchbox|combobox|listbox|option|checkbox|radio|switch|tab|slider|spinbutton|menuitem|menuitemcheckbox|menuitemradio|treeitem|gridcell)$/.test(roleAttr);
    const isTinyImgAltAbuse =
      tag === 'IMG' &&
      (docRect[2] < 32 || docRect[3] < 32) &&
      (sanHint.clean.length > 48 || /[\r\n]/.test(sanHint.clean) || /[.!?]\s+\S/.test(sanHint.clean));
    const isAriaProseAbuse =
      isTinyImgAltAbuse ||
      ((editable || tag === 'INPUT' || tag === 'SELECT' || tag === 'LABEL') &&
        Boolean(attrs['aria-label'] || attrs.title || dataPlaceholder) &&
        (sanHint.clean.length > 64 || /[\r\n]/.test(sanHint.clean) || /[.!?]\s+\S/.test(sanHint.clean))) ||
      (!INTERACTIVE_TAGS.has(tag) &&
        !isInteractiveRole &&
        tag !== 'IMG' &&
        tag !== 'SVG' &&
        !isValidVideoMedia &&
        Boolean(attrs['aria-label'] || attrs.title || dataPlaceholder) &&
        (sanHint.clean.length > 64 || /[.!?]\s+\S/.test(sanHint.clean)));
    if (isAriaProseAbuse) recordHidden(docKey, ni, 'hidden_aria_prose');
    const tableCellText = resolveTableCellText(d, ni, tag, selfHideReason, docRect);
    if (disjointClippedDirectCells.has(ni) && (!tableCellText.handled || !tableCellText.text)) {
      clippedCellLabels.add(ni);
      if (tableCell && tableCell.cell === ni) tableCell.clippedText = true;
    }
    const clippedLink = clippedLinkInfo.get(ni);
    const nameHintLimit = tag === 'IMG' ? (docRect[2] >= 48 && docRect[3] >= 48 ? 400 : 40) : 400;
    const cleanedHint = tag === 'IMG' ? sanHint.clean.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() : sanHint.clean;
    const nameHint = isAriaProseAbuse || clippedCellLabels.has(ni) || clippedLink ? '' : cleanedHint.slice(0, nameHintLimit);
    const hrefRaw = (attrs.href || '').trim();
    let href = hrefRaw && !hrefRaw.startsWith('#') && !/^javascript:/i.test(hrefRaw) ? hrefRaw.slice(0, 300) : '';

    // Vision Image intelligente : lazy-load (data-src/data-lazy-src/data-original) > meilleur srcset > <picture><source> > src > CSS background-image
    let imgSrc = '';
    if (tag === 'IMG') {
      const picFallback = pIdx >= 0 && tagOf(pIdx) === 'PICTURE' ? (pictureSrcByNi.get(pIdx) ?? '') : '';
      const rawCands = [
        attrs['data-src'],
        attrs['data-lazy-src'],
        attrs['data-original'],
        attrs['data-url'],
        choisirMeilleurSrcset(attrs['data-srcset'] || ''),
        choisirMeilleurSrcset(attrs.srcset || ''),
        picFallback,
        attrs.src,
      ];
      for (const c of rawCands) {
        if (c && !estUrlImagePlaceholder(c)) {
          imgSrc = c.trim().slice(0, 600);
          break;
        }
      }
      if (!imgSrc && attrs.src && !/^javascript:/i.test(attrs.src) && !/^data:image\/gif/i.test(attrs.src) && attrs.src.length < 600) {
        imgSrc = attrs.src.trim();
      }
      // Si l'<img> est dans un <a href="...">, hériter du href pour appariement carte↔photo exact à 100 %
      if (!href) {
        const ancHref = findAncestorAnchorHref(ni);
        if (ancHref) href = ancHref;
      }
    } else if (isValidVideoMedia) {
      imgSrc = videoSrc.slice(0, 600);
    } else if (BG_IMAGE_TAGS.has(tag) && docRect[2] >= 56 && docRect[3] >= 56 && docRect[2] < vw * 0.96) {
      const bgUrl = extraireBgImageUrl(styleAt(ni, 22));
      if (bgUrl) imgSrc = bgUrl.slice(0, 600);
    }
    const mediaKind: MediaKind | undefined = imgSrc ? classifierMediaKind(imgSrc, nameHint, docRect, borderRadius) : undefined;

    const isBtnInput = tag === 'INPUT' && NATIVE_BTN_INPUT_TYPES.has(inputType);
    // Sparse CDP value tables omit cleared fields. Do not recover the
    // document's initial value once the browser supplies live values.
    const liveInput = tag === 'INPUT' && !isBtnInput && !NATIVE_CHECK_TYPES.has(inputType) && nodes.inputValue != null;
    let rawVal = (inputValues.get(ni) ?? (liveInput ? '' : attrs.value) ?? '').slice(0, 200);
    // Pour `<select>`, DOMSnapshot ne remplit pas `inputValue` : on lit l'option réellement sélectionnée (`selectedSet`).
    if (tag === 'SELECT') {
      // HTML "selected" is a default. An empty live selection is also valid.
      // Preserve the legacy fallback only for snapshots without live state.
      let firstOptTxt: string | undefined;
      const pickOpt = (curNi: number): string | undefined => {
        for (const k of childrenByParent[curNi] ?? []) {
          const kt = tagOf(k);
          if (kt === 'OPTION') {
            if (hasLiveSelection && !selectedSet.has(k)) continue;
            const ka = parseAttrs(k);
            const lbl = (ka.label || subtreeText(k) || '').trim();
            if (hasLiveSelection || ka.selected !== undefined) return lbl;
            firstOptTxt ??= lbl;
          } else if (kt === 'OPTGROUP') {
            const sub = pickOpt(k);
            if (sub !== undefined) return sub;
          }
        }
      };
      rawVal = (pickOpt(ni) ?? firstOptTxt ?? '').slice(0, 200);
    } else if (tag === 'TEXTAREA') {
      rawVal = (textareaValues.get(ni) ?? inputValues.get(ni) ?? (nodes.textValue != null ? '' : subtreeText(ni))).slice(0, 200);
    } else if ((roleAttr === 'slider' || roleAttr === 'spinbutton') && !rawVal) {
      rawVal = (attrs['aria-valuetext'] || attrs['aria-valuenow'] || '').slice(0, 200);
    }
    const sanVal = sanitizePerceptualText(rawVal);
    if (sanVal.stripped) recordUnicodeStrip(docKey, ni);
    // Layer 1A optical Anti-IPI guard on `<input>` / `<textarea>` text values (white-on-white, color:transparent, font-size:0px, etc.)
    const isTextValueControl =
      (tag === 'INPUT' && !isBtnInput && !NATIVE_CHECK_TYPES.has(inputType) && inputType !== 'range' && inputType !== 'color' && inputType !== 'file' && inputType !== 'hidden' && inputType !== 'password') ||
      tag === 'TEXTAREA';
    const isInputValOpticallyHidden =
      isTextValueControl &&
      sanVal.clean.trim().length > 0 &&
      (Boolean(selfHideReason) ||
        parsedFontSize < 6 ||
        effectiveColorAlpha < 0.20 ||
        op * effectiveColorAlpha < 0.20 ||
        (!hasBgImageAncestor(ni) && contrast < 1.65));
    if (isInputValOpticallyHidden) recordHidden(docKey, ni, 'hidden_input_value');
    // A native button paints its contents. Its value is form data, which
    // may contain a private operation key unrelated to the visible label.
    const valeur = tag === 'BUTTON' || isBtnInput || isInputValOpticallyHidden ? '' : sanVal.clean.slice(0, 200);
    const rawPh = (attrs.placeholder || dataPlaceholder || attrs['aria-placeholder'] || '').trim();
    const sanPh = sanitizePerceptualText(rawPh);
    if (sanPh.stripped) recordUnicodeStrip(docKey, ni);
    const placeholder = sanPh.clean.replace(/[\r\n]+/g, ' ').slice(0, 80);

    const rawDirectTxt = directTextByParent[ni]?.replace(/\s+/g, ' ').trim() ?? '';
    const sanDirect = sanitizePerceptualText(rawDirectTxt);
    if (sanDirect.stripped) recordUnicodeStrip(docKey, ni);
    const directTxt = selfHideReason ? '' : sanDirect.clean;
    // A native button can paint its fill on an absolutely positioned
    // ::before. Never infer text visibility from that layer alone. Retain
    // only a single rendered text run, not the icon or the DOM subtree.
    let buttonCaption: ButtonCaption | undefined;
    if (tag === 'BUTTON' && selfHideReason === 'low_contrast_css' && ctx.depth === 0 &&
        !frameClipped && !editable && !clippedCellLabels.has(ni) && !hasBgImageAncestor(ni) &&
        !nameHint && !sanDirect.stripped && sanDirect.clean.length >= 4 && sanDirect.clean.length <= 64 &&
        op >= 0.4 && optique.ownBgAlpha < 0.05 && styleAt(ni, 4) === 'relative' &&
        styleAt(ni, 21) !== 'auto' && vpRect[0] >= 0 && vpRect[1] >= 0 &&
        vpRect[0] + vpRect[2] <= vw && vpRect[1] + vpRect[3] <= vh) {
      const before = childrenByParent[ni]?.find(k => tagOf(k) === '::BEFORE');
      const runs = orderedChildrenByParent[ni]?.filter(k => nodeType[k] === 3 && niLayoutText[k]?.trim());
      const run = runs?.length === 1 ? runs[0] : undefined;
      const layer = before === undefined ? undefined : niRect[before];
      const box = run === undefined ? undefined : niRect[run];
      if (before !== undefined && layer && run !== undefined && box && !niFrags[run] &&
          styleAt(before, 4) === 'absolute' && styleAt(before, 1) === 'visible' &&
          Number(styleAt(before, 21)) < 0 && Number(styleAt(before, 2)) >= 0.95 &&
          styleAt(before, 22) === 'none' && layer.every((v, j) => Math.abs(v - docRect[j]) <= 1) &&
          box[2] >= 12 && box[2] <= 560 && box[3] >= 9 && box[3] <= 72 && rectContains(docRect, box, 0) &&
          niLayoutText[run]?.replace(/\s+/gu, ' ').trim() === rawDirectTxt &&
          contrastRatio(snapshotRgba(styleAt(before, 11)), optique.fgRaw) >= 3 &&
          snapshotRgba(styleAt(before, 11))[3] >= 0.95) {
        buttonCaption = { text: sanDirect.clean, rect: [box[0] - scrollX, box[1] - scrollY, box[2], box[3]] };
      }
    }
    const isInteractiveTag =
      INTERACTIVE_TAGS.has(tag) ||
      roleAttr === 'button' ||
      roleAttr === 'link' ||
      roleAttr === 'checkbox' ||
      roleAttr === 'radio' ||
      roleAttr === 'option' ||
      roleAttr === 'tab' ||
      roleAttr === 'menuitem' ||
      roleAttr === 'menuitemradio' ||
      roleAttr === 'menuitemcheckbox' ||
      roleAttr === 'treeitem';
    // Inline-rich `<li>` items (`childCount > 3`) are handled strictly by `resolveTableCellText`
    // (with interactive-widget exclusion, `display:contents` flattening, `::first-letter` delegation,
    // and zero-slack overflow containment), so rejected `<li>` items never fall back into `subtreeText`.
    const isEditorialTag = PROSE_BLOCK_TAGS.has(tag) || EDITORIAL_HEADING_TAGS.has(tag);
    const rawLayoutTxt = selfHideReason ? '' : (niLayoutText[ni] || '');
    const sanLayout = sanitizePerceptualText(rawLayoutTxt);
    if (sanLayout.stripped) recordUnicodeStrip(docKey, ni);
    // Visibly-painted CSS `::before` / `::after` generated label text on empty interactive/pointer controls
    // (e.g. `<div class="view-all-filters"><a></a></div>` with `a::before { content: "Show More +"; }`).
    // Anti-IPI: every pseudo-element child MUST pass Layer 1A `perceptualHideReason(k) === null`, `effOpacity >= 0.4`,
    // non-collapsed rect, non-PUA alphanumeric/CJK label (`<= 48` chars, zero multi-sentence prose), AND still goes
    // through Layer 1B RGB pixel verification on the rendered screenshot!
    const extractVisiblePseudoText = (): string => {
      if (selfHideReason) return '';
      if (!(isInteractiveTag || styleAt(ni, 5) === 'pointer')) return '';
      const kids = childrenByParent[ni];
      if (!kids || kids.length === 0) return '';
      const parts: string[] = [];
      for (const k of kids) {
        const kt = tagOf(k);
        if (kt !== '::BEFORE' && kt !== '::AFTER') continue;
        const kr = niRect[k];
        if (!kr || kr[2] < 6 || kr[3] < 8) continue;
        if (effOpacity(k) < 0.4) continue;
        if (perceptualHideReason(k) !== null) continue;
        const kRaw = (niLayoutText[k] || '').replace(/\s+/g, ' ').trim();
        if (!kRaw || kRaw.length > 48) continue;
        const kSan = sanitizePerceptualText(kRaw);
        if (kSan.stripped) recordUnicodeStrip(docKey, k);
        const kClean = kSan.clean.trim();
        if (!kClean || kClean.length > 48) continue;
        if (/^[\uE000-\uF8FF\uFE00-\uFE0F\u200B-\u200D\uFFF0-\uFFFF\s\p{P}\p{S}]+$/u.test(kClean)) continue;
        if (!/[\p{L}\p{N}]{2}/u.test(kClean)) continue;
        if (/[.!?]\s+\S/.test(kClean)) continue;
        parts.push(kClean);
      }
      return parts.join(' ').trim();
    };
    // For native `<select>`, NEVER concatenate every `<option>` via `subtreeText(ni)` into `atom.texte`!
    // The active selected option is already extracted into `valeur`, and its accessible label lives in `<label>` / `aria-label`.
    // For inline-rich `<td>`/`<th>`, `collectVisibleInlineCellText(ni)` is authoritative and NEVER falls back to
    // unclipped `directTxt` / `sanLayout.clean`; for cells containing interactive widgets, emit only geometry-checked direct text.
    const rawText = tag === 'DETAILS'
      ? (attrs.open !== undefined ? directTxt : '')
      : tag === 'SELECT' || tag === 'TEXTAREA'
        ? ''
        : tableCellText.handled
          ? tableCellText.text
          : (isInteractiveTag || isEditorialTag || childCounts[ni] <= 3 ? (subtreeText(ni) || directTxt) : directTxt) ||
            sanLayout.clean ||
            (isBtnInput ? rawVal.trim() : '') ||
            extractVisiblePseudoText();
    // Si la classe CSS porte une note explicite (ex. `<p class="star-rating Four">`), ne pas la masquer par des glyphes icône PUA sans chiffre !
    let text = clippedCellLabels.has(ni) ? '' : (cssNote && !/\d/.test(rawText)) ? cssNote : rawText;
    if (clippedLink && text) {
      const visInter = intersectRect(clippedLink.glyphs, clippedLink.clipBox);
      const totalW = clippedLink.glyphs[2];
      const visW = visInter ? visInter[2] : 0;
      if (visW < 12 || totalW <= 0) {
        text = '';
      } else if (visW < totalW - 1) {
        // Conservative proportional prefix for snapshot-only mode; live Chromium capture refines
        // this to exact painted glyphs via Range.getBoundingClientRect without leaking off-box text.
        const ratio = Math.max(0, Math.min(1, (visW - 14) / totalW));
        const keepChars = Math.max(1, Math.floor(text.length * ratio * 0.88));
        if (keepChars < text.length) {
          text = text.slice(0, keepChars).trimEnd() + '…';
        }
      }
    }

    const checked = tag === 'INPUT' && NATIVE_CHECK_TYPES.has(inputType)
      ? (hasLiveInputChecked ? checkedSet.has(ni) : (attrs.checked !== undefined || attrs['aria-checked'] === 'true'))
      : (roleAttr === 'checkbox' || roleAttr === 'radio' || roleAttr === 'switch' || roleAttr === 'menuitemcheckbox' || roleAttr === 'menuitemradio')
        ? (attrs['aria-checked'] === 'true')
        : null;
    const dataState = (attrs['data-state'] || '').toLowerCase();
    const selected =
      selectedSet.has(ni) ||
      attrs['aria-selected'] === 'true' ||
      attrs['aria-current'] === 'true' ||
      attrs['aria-current'] === 'page' ||
      attrs['aria-current'] === 'step' ||
      attrs['aria-current'] === 'location' ||
      attrs['aria-pressed'] === 'true' ||
      ((tag === 'BUTTON' || roleAttr === 'button') && attrs['aria-checked'] === 'true') ||
      dataState === 'on' ||
      dataState === 'active' ||
      dataState === 'checked' ||
      dataState === 'selected' ||
      attrs['data-active'] === 'true' ||
      attrs['data-selected'] === 'true' ||
      attrs['data-pressed'] === 'true' ||
      attrs['data-checked'] === 'true';
    // A summary's disclosure state belongs to the enclosing details element.
    const expanded = tag === 'SUMMARY' && pIdx >= 0 && tagOf(pIdx) === 'DETAILS'
      ? parseAttrs(pIdx).open !== undefined
      : attrs['aria-expanded'] === 'true' ? true : attrs['aria-expanded'] === 'false' ? false : null;
    const disabled = attrs.disabled !== undefined || attrs['aria-disabled'] === 'true';
    const required = attrs.required !== undefined || attrs['aria-required'] === 'true';
    const invalid = attrs['aria-invalid'] === 'true';
    const invalidExplicit =
      attrs['aria-invalid'] === 'true'
        ? true
        : attrs['aria-invalid'] === 'false'
          ? false
          : undefined;

    const cursorPointer = styleAt(ni, 5) === 'pointer';
    const pointerNone = styleAt(ni, 3) === 'none';
    const ox = styleAt(ni, 19), oy = styleAt(ni, 20);
    const scrollable = SCROLL_VALUES.has(ox) || SCROLL_VALUES.has(oy);
    const hasListener = (ctx.depth === 0 && Boolean(listeners?.has(bid))) || clickAttr;
    const isClickable =
      clickableSet.has(ni) ||
      hasListener ||
      cursorPointer ||
      INTERACTIVE_TAGS.has(tag) ||
      roleAttr === 'button' ||
      roleAttr === 'link' ||
      roleAttr === 'option' ||
      roleAttr === 'checkbox' ||
      roleAttr === 'radio' ||
      roleAttr === 'tab' ||
      roleAttr === 'slider' ||
      roleAttr === 'switch' ||
      roleAttr === 'spinbutton' ||
      roleAttr === 'menuitem' ||
      roleAttr === 'menuitemradio' ||
      roleAttr === 'menuitemcheckbox' ||
      roleAttr === 'treeitem';

    // Détection fine des sous-types physiques (lien-texte dans prose vs nav, dropdown vs bouton, bascule, onglet, lien-image pur)
    const lblComb = (text || nameHint).trim();

    // Collect strictly internal accessible names for Commit Gate escalation & TOCTOU verification
    // BEFORE any Anti-IPI prose stripping (`isAriaProseAbuse`/`isTinyImgAltAbuse`) or glyph wipes.
    // NEVER exposed into `atom.texte`, `world.labelOf()`, `Cyclade-1D`, model tokens, or error text.
    const rawGuardHints =
      isClickable || INTERACTIVE_TAGS.has(tag) || isInteractiveRole
        ? collectElementGuardHints(d, ni, tag, inputType, attrs, selfHideReason)
        : undefined;
    const isTab = roleAttr === 'tab' || (attrs['aria-selected'] !== undefined && tag !== 'SELECT' && tag !== 'OPTION' && roleAttr !== 'option');

    const isBtnLike = tag === 'BUTTON' || roleAttr === 'button' || (tag === 'A' && roleAttr === 'button');
    const testId = (attrs['data-testid'] || attrs['data-test'] || '').toLowerCase();
    const isCardTooltipBadge = CARD_TOOLTIP_NOT_DROPDOWN_RE.test(lblComb) || (roleAttr === 'img' && !lblComb);
    // Un conteneur <div>/<span> vide et non-cliquable portant `role="combobox"` (ex. wrapper autour d'un <input> sur Unsplash)
    // n'est PAS lui-même un contrôle dropdown actionnable !
    const isEmptyWrapperDiv = (tag === 'DIV' || tag === 'SPAN') && !lblComb && !editable && !cursorPointer && !hasListener && !clickableSet.has(ni);
    let isDropdown = false;
    if (
      !isCardTooltipBadge &&
      !isEmptyWrapperDiv &&
      (tag === 'SELECT' ||
        roleAttr === 'combobox' ||
        roleAttr === 'listbox' ||
        hasPopup === 'listbox' ||
        hasPopup === 'menu' ||
        hasPopup === 'true' ||
        hasPopup === 'grid' ||
        hasPopup === 'tree' ||
        isDropdownCheckHack ||
        (tag === 'LABEL' && /dropdown[-_]?label|menu[-_]?toggle/i.test(clsAttr)))
    ) {
      isDropdown = true;
    } else if (!isCardTooltipBadge && isBtnLike && expanded !== null) {
      if (!DROPDOWN_DISCLOSURE_RE.test(lblComb)) {
        if (docRect[1] < 240 || DROPDOWN_CUE_RE.test(lblComb) || DROPDOWN_TESTID_RE.test(testId) || Boolean(hasPopup)) {
          isDropdown = true;
        }
      }
    } else if (!isCardTooltipBadge && isBtnLike && (DROPDOWN_TESTID_RE.test(testId) || DROPDOWN_CUE_RE.test(lblComb))) {
      if (!DROPDOWN_DISCLOSURE_RE.test(lblComb)) isDropdown = true;
    }

    const isToggle =
      !isDropdown &&
      (roleAttr === 'switch' ||
        attrs['aria-pressed'] !== undefined ||
        (expanded !== null && (isBtnLike || tag === 'SUMMARY')));

    // Lien inline dans un paragraphe de prose (`<p><a>`) : jamais un bouton solide/bordé, ni dans <nav>/<header>/<footer>
    let isInlineProseLink = false;
    let proseParentBid = 0;
    let parentTextRatio = 1;
    if (
      tag === 'A' &&
      Boolean(href) &&
      !isDropdown &&
      !isTab &&
      !optique.isSolidFill &&
      !optique.hasBorder &&
      !optique.hasShadow &&
      text.length >= 1 &&
      docRect[3] <= Math.max(46, optique.fontSize * 2.8)
    ) {
      let cur = pIdx;
      let proseBlock = -1;
      let hitStop = false;
      for (let d = 0; d < 4 && cur >= 0; d++) {
        const pt = tagOf(cur);
        if (PROSE_STOP_TAGS.has(pt)) { hitStop = true; break; }
        if (proseBlock < 0 && (PROSE_BLOCK_TAGS.has(pt) || PROSE_CELL_TAGS.has(pt))) {
          proseBlock = cur;
        }
        cur = parentOf(cur);
      }
      // Vérifier aussi jusqu'à 4 niveaux au-dessus du bloc qu'on n'est pas dans NAV/HEADER/FOOTER
      if (!hitStop && proseBlock >= 0) {
        let anc = parentOf(proseBlock);
        for (let d = 0; d < 5 && anc >= 0; d++) {
          const at = tagOf(anc);
          if (at === 'NAV' || at === 'HEADER' || at === 'FOOTER') { hitStop = true; break; }
          anc = parentOf(anc);
        }
      }
      if (!hitStop && proseBlock >= 0) {
        const blockTag = tagOf(proseBlock);
        const blockTxt = subtreeText(proseBlock);
        const minSurround = PROSE_BLOCK_TAGS.has(blockTag) ? 24 : 44;
        if (blockTxt.length > 0) parentTextRatio = Math.min(1, text.length / blockTxt.length);
        if (blockTxt.length >= text.length + minSurround && text.length < blockTxt.length * 0.65) {
          isInlineProseLink = true;
          const pBid = typeof backendIds[proseBlock] === 'number' ? (backendIds[proseBlock] as number) : 0;
          if (pBid > 0) proseParentBid = pBid;
        }
      }
    }

    // Lien image pure (`<a><img/></a>` sans texte propre)
    let isImgLinkOnly = false;
    if (tag === 'A' && !text) {
      const kids = childrenByParent[ni];
      if (kids && kids.some((k) => tagOf(k) === 'IMG' || tagOf(k) === 'PICTURE')) {
        isImgLinkOnly = true;
      }
    }

    // Bloc de prose éditoriale (`<p>`, `<blockquote>`, `<figcaption>`, ou `<li>`/`<dd>` de prose hors nav/header/footer)
    const childLinkCount = (PROSE_BLOCK_TAGS.has(tag) || EDITORIAL_HEADING_TAGS.has(tag) || tag === 'LI' || tag === 'DD')
      ? countChildLinks(ni)
      : 0;
    const isMainContent = isInsideMainContent(ni);
    const isBreadcrumb = tag === 'A' && isInsideBreadcrumb(ni);
    const isInlineRichList = tag === 'LI' && tableCellText.handled && tableCellText.text.length > 0;
    const isProseBlock =
      !isInteractiveTag &&
      !isDropdown &&
      !isToggle &&
      text.length >= 28 &&
      (PROSE_BLOCK_TAGS.has(tag) || isInlineRichList || ((tag === 'LI' || tag === 'DD') && text.length >= 60 && (isMainContent || directTxt.length >= 20))) &&
      !isInsideBreadcrumb(ni);
    const hasChevronCue =
      (isClickable || isBtnLike || tag === 'SELECT' || roleAttr === 'combobox') &&
      (CHEVRON_GLYPH_RE.test(lblComb) || hasRightSmallIconChild(ni, docRect));
    const hasRatingCue =
      !optique.strikethrough &&
      docRect[2] <= 260 &&
      docRect[3] <= 56 &&
      (childCounts[ni] ?? 0) <= 5 &&
      (
        Boolean(cssNote) ||
        Boolean(attrs['data-rating'] || attrs['data-score'] || attrs['data-stars'] || attrs['data-star-rating']) ||
        attrs.itemprop === 'ratingValue' ||
        attrs.itemprop === 'ratingCount' ||
        /(?:star[-_]?rating|review[-_]?score|rating[-_]?stars?|imdb[-_]?rating|aggregateRating|ratingValue|rating[-_]?badge|rating[-_]?value|rating[-_]?count|review[-_]?count|out\s+of\s+(?:5|10)|sur\s+(?:5|10)|\b\d(?:[.,]\d)?\s*(?:stars?|[ée]toiles?|sterne|estrellas))/i.test(
          `${clsAttr} ${testId} ${nameHint}`
        )
      );
    const clickPoint: [number, number] = [
      Math.round((docRect[0] + docRect[2] * 0.5) * 10) / 10,
      Math.round((docRect[1] + docRect[3] * 0.5) * 10) / 10,
    ];

    const formIdx = earlyForm ?? nearestForm(ni);
    const inForm = formIdx >= 0 || attached;
    // Only ordinary native controls in the main document qualify for a
    // tentative replacement match. Require independent, untruncated evidence.
    if (ctx.depth === 0 && !shadowOf(ni) && bid > 0 && attrs.form === undefined &&
        (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') &&
        attrs.id && attrs.id.length <= 80 && attrs.id === attrs.id.trim() &&
        (tag === 'BUTTON' ? text.trim() && text.length <= 160 : attrs.name?.trim()) &&
        (!attrs.name || (attrs.name.length <= 64 && attrs.name === attrs.name.trim()))) {
      const parent = backendIds[pIdx];
      const form = formIdx >= 0 ? backendIds[formIdx] : 0;
      const repeatedIds = getRepeatedIds();
      if (typeof parent === 'number' && parent > 0 && typeof form === 'number' &&
          (formIdx < 0 || form > 0) && !repeatedIds.has(attrs.id)) {
        const labels = [attrs['aria-label'], attrs['aria-labelledby'], attrs.placeholder];
        if (labels.every(v => !v || v.length <= 160)) {
          anchors.set(bid, JSON.stringify([parent, form, attrs.id, attrs.name, roleAttr,
            tag === 'BUTTON' ? text : null, ...labels]));
        }
      }
    }

    let preBlockId: number | undefined, preLineId: number | undefined;
    if (tag === 'SPAN' && directTxt && !childrenByParent[ni]?.length) {
      let up = pIdx;
      // Some highlighters wrap each line in a DIV. Keep the nearest such
      // wrapper as the grouping boundary, even for side-by-side columns.
      let line = -1;
      for (let d = 0; d < 6 && up >= 0; d++, up = parentOf(up)) {
        const ancestor = tagOf(up);
        if (ancestor === 'PRE') {
          const id = backendIds[up];
          if (typeof id === 'number' && id > 0) {
            preBlockId = id;
            const lineId = line >= 0 ? backendIds[line] : undefined;
            if (typeof lineId === 'number' && lineId > 0) preLineId = lineId;
          }
          break;
        }
        if (ancestor === 'DIV' && line < 0) {
          line = up;
          continue;
        }
        if (ancestor !== 'SPAN' && ancestor !== 'CODE') break;
      }
    }
    // A uniform intermediate shape avoids building temporary objects for
    // every optional attribute on every cell. Public atoms stay sparse.
    raws.push({
      ni,
      buttonCaption,
      selectionScore: NaN,
      menuTrigger: (tag === 'A' || tag === 'BUTTON' || roleAttr === 'button') &&
        (hasPopup === 'menu' || hasPopup === 'true' || attrs['data-toggle'] === 'dropdown' ||
          attrs['data-bs-toggle'] === 'dropdown'),
      group: !tableCell && vpRect[1] < vh && vpRect[1] + vpRect[3] > 0 &&
        (isClickable || /^(?:H[1-6]|LEGEND|INPUT|SELECT|TEXTAREA)$/.test(tag) || roleAttr === 'heading')
        ? groupOf(parentOf(ni)) : undefined,
      bid,
      tag,
      preBlockId,
      preLineId,
      tableCell,
      inputType,
      choiceName: tag === 'INPUT' && inputType === 'radio' ? attrs.name : undefined,
      roleAttr,
      text: text.slice(0, 2400),
      nameHint,
      ...(rawGuardHints ? { guardNameHints: rawGuardHints } : {}),
      valeur,
      placeholder,
      href,
      imgSrc,
      hasBgImage: hasBgImageAncestor(ni) ? true : undefined,
      mediaKind,
      hasPopup,
      isDropdown,
      isInlineProseLink,
      isToggle,
      isTab,
      isImgLinkOnly,
      isProseBlock,
      proseParentBid,
      parentTextRatio,
      childLinkCount,
      hasChevronCue,
      hasRatingCue,
      isBreadcrumb,
      isMainContent,
      isClipped: frameClipped,
      ...(scrollClippedOut ? { scrollClippedOut: true } : {}),
      ...(paintClipVpRect ? { paintClipVpRect } : {}),
      ...(clippedLink ? { clippedLinkBox: clippedLink.clipBox } : {}),
      hasBackdropBlur: /\bblur\(\s*(?:[2-9]|\d{2,})(?:\.\d+)?px\s*\)/i.test(styleAt(ni, 41)) ? true : undefined,
      clickPoint,
      forAttr: attrs.for || '',
      idAttr: attrs.id || '',
      errorMessageAttr: attrs['aria-errormessage'] ? attrs['aria-errormessage'].trim().slice(0, 256) : undefined,
      labelledByAttr: attrs['aria-labelledby'] ? attrs['aria-labelledby'].trim().slice(0, 120) : undefined,
      domName: attrs.name ? attrs.name.trim().slice(0, 64) : undefined,
      testId: testId ? testId.slice(0, 64) : undefined,
      autocomplete: attrs.autocomplete ? attrs.autocomplete.trim().slice(0, 40) : undefined,
      textMasked: selfHideReason === 'text_masked',
      inputMode: attrs.inputmode ? attrs.inputmode.trim().slice(0, 24) : undefined,
      minAttr: attrs.min ?? attrs['aria-valuemin'] ? String(attrs.min ?? attrs['aria-valuemin']).trim().slice(0, 24) : undefined,
      maxAttr: attrs.max ?? attrs['aria-valuemax'] ? String(attrs.max ?? attrs['aria-valuemax']).trim().slice(0, 24) : undefined,
      numberList: tag === 'INPUT' && inputType === 'number' && Boolean(attrs.list?.trim()),
      stepAttr: attrs.step ? attrs.step.trim().slice(0, 24) : undefined,
      ariaValuetext: attrs['aria-valuetext'] ? attrs['aria-valuetext'].trim().slice(0, 64) : undefined,
      ariaValuenow: attrs['aria-valuenow'] ? attrs['aria-valuenow'].trim().slice(0, 24) : undefined,
      ariaPressed: attrs['aria-pressed'] === 'true' ? true : attrs['aria-pressed'] === 'false' ? false : undefined,
      symbolAction: tag === 'A' && (!attrs.href || attrs.href.trim() === '#') &&
        isClickable && !editable && /^\p{Extended_Pictographic}\uFE0F?$/u.test(text.trim()),
      dimmedAction: tag === 'A' && isClickable && !cursorPointer && !disabled &&
        op > 0.05 && op < 0.95 && /(?:^|\s)(?:disabled|is-disabled|btn-disabled)(?:\s|$)/i.test(attrs.class || ''),
      clickAttr,
      editable,
      disabled,
      required,
      invalid,
      invalidExplicit,
      checked,
      ...((attrs['aria-checked'] === 'mixed' || attrs['aria-pressed'] === 'mixed') ? { indeterminate: true } : {}),
      selected,
      expanded,
      docRect,
      vpRect,
      paintOrder: globalPo,
      stackingContext: niStack.has(ni),
      fixedOrSticky,
      fixedRootId,
      position,
      cursorPointer,
      pointerNone,
      scrollable,
      optique,
      isClickable,
      hasListener,
      parentIdx: pIdx,
      childCount: childCounts[ni] ?? 0,
      frameUid: ctx.frameUid,
      frameDepth: ctx.depth,
      frameId,
      frameSessionId: ctx.sessionId,
      frameOrigin: ctx.frameOrigin,
      frameOwnerBackendId: ctx.ownerBackendId,
      frameOriginX: ctx.originX,
      frameOriginY: ctx.originY,
      inShadowDom: shadowOf(ni) ? shadowOf(ni) as 'open' | 'closed' : undefined,
      shadowScope: shadowScopeOf(ni),
      inForm,
      isSubmitButton,
    });

    // Syntax highlighters (Prism.js, Highlight.js on DevDocs/MDN/GitHub) mix `<span class="token">`
    // elements with bare `#text` identifier children directly inside `<pre>` / `<code>` / line `<div>`.
    // Emit each optically visible bare `#text` line box as a `preBlockId` leaf atom so `code-lines.ts`
    // reconstructs complete code lines (`reduce(callbackFn, initialValue)`) without bypassing optical Anti-IPI.
    if (
      (tag === 'PRE' || tag === 'CODE' || tag === 'DIV') &&
      (childCounts[ni] ?? 0) > 0 &&
      directTxt.length > 0 &&
      !selfHideReason &&
      !clipInfo.hidden &&
      !isClickable
    ) {
      let hostPreBid = tag === 'PRE' ? bid : 0;
      let hostLineId = tag === 'DIV' ? bid : undefined;
      if (!hostPreBid) {
        let up = pIdx;
        for (let d = 0; d < 3 && up >= 0; d++, up = parentOf(up)) {
          const anc = tagOf(up);
          if (anc === 'PRE') {
            const id = backendIds[up];
            if (typeof id === 'number' && id > 0) hostPreBid = id;
            break;
          }
          if (anc === 'DIV' && hostLineId === undefined) {
            const id = backendIds[up];
            if (typeof id === 'number' && id > 0) hostLineId = id;
            continue;
          }
          if (anc !== 'CODE' && anc !== 'SPAN') break;
        }
      }
      if (hostPreBid > 0) {
        const orderedKids = orderedChildrenByParent[ni] ?? [];
        for (const k of orderedKids) {
          if (nodeType[k] !== 3) continue;
          const kBi = niToBox[k];
          const kBid = typeof backendIds[k] === 'number' ? (backendIds[k] as number) : 0;
          if (kBi === undefined || kBid <= 0) continue;
          const rawNodeVal = strAt(nodeValue[k]);
          if (!rawNodeVal || !rawNodeVal.trim()) continue;
          const tbs = getTextBoxes(kBi);
          const slices: Array<{ rect: Rect; rawSlice: string }> = [];
          if (tbs && tbs.length > 0) {
            for (const tb of tbs) {
              const s = rawNodeVal.slice(tb.start, tb.start + tb.len);
              if (!s.trim()) continue;
              const rx = ctx.originX + (Number(tb.bounds[0]) || 0) / docDpr - frameScrollX;
              const ry = ctx.originY + (Number(tb.bounds[1]) || 0) / docDpr - frameScrollY;
              const rw = (Number(tb.bounds[2]) || 0) / docDpr;
              const rh = (Number(tb.bounds[3]) || 0) / docDpr;
              slices.push({ rect: [rx, ry, rw, rh], rawSlice: s });
            }
          } else {
            const kr = niRect[k];
            if (kr && kr[2] >= 2 && kr[3] >= 2 && kr[3] <= optique.fontSize * 1.8) {
              slices.push({ rect: kr, rawSlice: rawNodeVal });
            }
          }
          for (const { rect: rawR, rawSlice } of slices) {
            const san = sanitizePerceptualText(rawSlice);
            if (san.stripped) recordUnicodeStrip(docKey, ni);
            const cleaned = san.clean;
            const leadMatch = cleaned.match(/^[ \t]+/);
            const leadChars = leadMatch ? leadMatch[0].length : 0;
            const trimmed = cleaned.trim();
            if (!trimmed) continue;
            const charW = cleaned.length > 0 ? rawR[2] / cleaned.length : 0;
            let sDoc: Rect = [
              rawR[0] + leadChars * charW,
              rawR[1],
              Math.max(2, trimmed.length * charW),
              rawR[3],
            ];
            let sClipped = frameClipped;
            if (ctx.clipRect) {
              const inter = intersectRect(sDoc, ctx.clipRect);
              if (!inter || inter[2] < 1.5 || inter[3] < 1.5) continue;
              if (rectArea(inter) < rectArea(sDoc) * 0.92) {
                sClipped = true;
                sDoc = inter;
              }
            }
            const sVp: Rect = [sDoc[0] - scrollX, sDoc[1] - scrollY, sDoc[2], sDoc[3]];
            raws.push({
              ni: k,
              selectionScore: NaN,
              menuTrigger: false,
              bid: kBid,
              tag: 'SPAN',
              preBlockId: hostPreBid,
              preLineId: hostLineId,
              inputType: '',
              roleAttr: '',
              text: trimmed.slice(0, 800),
              nameHint: '',
              valeur: '',
              placeholder: '',
              href: '',
              imgSrc: '',
              hasBgImage: hasBgImageAncestor(ni) ? true : undefined,
              mediaKind: undefined,
              hasPopup: '',
              isDropdown: false,
              isInlineProseLink: false,
              isToggle: false,
              isTab: false,
              isImgLinkOnly: false,
              isProseBlock: false,
              proseParentBid: 0,
              parentTextRatio: 1,
              childLinkCount: 0,
              hasChevronCue: false,
              hasRatingCue: false,
              isBreadcrumb: false,
              isMainContent,
              isClipped: sClipped,
              clickPoint: [
                Math.round((sDoc[0] + sDoc[2] * 0.5) * 10) / 10,
                Math.round((sDoc[1] + sDoc[3] * 0.5) * 10) / 10,
              ],
              forAttr: '',
              idAttr: '',
              textMasked: false,
              numberList: false,
              symbolAction: false,
              dimmedAction: false,
              clickAttr: false,
              editable: false,
              disabled: false,
              required: false,
              invalid: false,
              checked: null,
              selected: false,
              expanded: null,
              docRect: sDoc,
              vpRect: sVp,
              paintOrder: globalPo,
              stackingContext: false,
              fixedOrSticky,
              fixedRootId,
              position,
              cursorPointer: false,
              pointerNone,
              scrollable: false,
              optique,
              isClickable: false,
              hasListener: false,
              parentIdx: ni,
              childCount: 0,
              frameUid: ctx.frameUid,
              frameDepth: ctx.depth,
              frameId,
              frameSessionId: ctx.sessionId,
              frameOrigin: ctx.frameOrigin,
              frameOwnerBackendId: ctx.ownerBackendId,
              frameOriginX: ctx.originX,
              frameOriginY: ctx.originY,
              inShadowDom: shadowOf(ni) ? (shadowOf(ni) as 'open' | 'closed') : undefined,
              shadowScope: shadowScopeOf(ni),
              inForm: false,
              isSubmitButton: false,
            });
          }
        }
      }
    }
}
