import { nativeFieldKind } from "../control-identity";
import { declaredWrites, sensitiveFormRoute, writeParameter } from "../form-action";
import type { Rect } from "../physics-types";
import {
  BG_IMAGE_TAGS,
  DROPDOWN_CUE_RE,
  DROPDOWN_TESTID_RE,
  IGNORED_TAGS,
  INTERACTIVE_TAGS,
  NATIVE_CHECK_TYPES,
  colorDelta,
  extraireBgImageUrl,
  intersectRect,
  pxNum,
  rectArea,
} from "./css-optics";
import type { DocFullState } from "./doc-helpers";
import type { HiddenInput } from "./raw-types";
import { finishCollectElement } from "./collect-element-build";

export function collectDocumentElements(d: DocFullState): void {
  const {
    state,
    docsArr,
    docIdx,
    strings,
    ctx,
    doc,
    docKey,
    strAt,
    poScale,
    nodes,
    nodeType,
    nodeName,
    backendIds,
    attrsArr,
    hasLiveInputChecked,
    checkedSet,
    selectedSet,
    hasLiveSelection,
    inputValues,
    contentDocByNi,
    tagOf,
    parentOf,
    shadowOf,
    shadowScopeOf,
    directTextByParent,
    niToBox,
    niRect,
    niPaint,
    niLayoutText,
    docDpr,
    styleAt,
    childrenByParent,
    orderedChildrenByParent,
    effOpacity,
    effBg,
    fixedRootOf,
    perceptualHideReason,
    parseAttrs,
    formOwner,
    nearestForm,
    computePaintClipRect,
    checkAncestorOverflowClip,
    hiddenInputsById,
    hiddenInputByParent,
    isInsideClosedDetails,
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
    childFramesToWalk,
    clippedLinkInfo,
    trackCell,
    opticsFor,
  } = d;
  const { vw, vh, scrollX, scrollY, vpArea, boites, unrendered, oopifByOwner, visitedOopifs, recordHidden, snapshotRgba } = state;

  const collectElement = (ni: number): void => {
    if (nodeType[ni] !== 1) return;
    const tag = tagOf(ni);
    if (!tag || IGNORED_TAGS.has(tag) || tag === 'HTML' || tag === 'BODY') return;
    const bid = typeof backendIds[ni] === 'number' ? (backendIds[ni] as number) : 0;
    if (bid <= 0) return;

    const attrs = parseAttrs(ni);
    const inputType = (attrs.type || '').toLowerCase();
    // Only submitters and inputs need early evidence. Delay ancestor walks
    // for other elements until after table sampling and visibility checks.
    const earlyForm = tag === 'BUTTON' || tag === 'INPUT' ? nearestForm(ni) : undefined;
    const attached = Boolean(attrs.form && attrs.form.trim());
    const isSubmitButton =
      (tag === 'INPUT' && (inputType === 'submit' || inputType === 'image')) ||
      (tag === 'BUTTON' && (inputType === 'submit' ||
        ((earlyForm !== -1 || attached) && inputType !== 'button' && inputType !== 'reset')));
    // Include hidden default submitters and wrappers such as a table row.
    // A form itself listens for submission, not every click in its subtree.
    if (tag !== 'FORM' && Array.isArray(attrsArr[ni]) && (attrsArr[ni] as unknown[]).length) {
      const flags = declaredWrites(tag, key => attrs[key]);
      if (flags) declarations.set(ni, flags);
    }
    if (earlyForm !== undefined && (earlyForm >= 0 || attached) && (isSubmitButton || tag === 'INPUT')) {
      const owner = formOwner(ni, attrs.form, earlyForm);
      if (owner >= 0 && isSubmitButton) {
        // The first button is the implicit submitter even if it overrides
        // POST with GET. Do not mix the values of sibling buttons.
        if (!defaultSubmissions.has(owner)) defaultSubmissions.set(owner, ni);
        const form = parseAttrs(owner);
        const flags = declaredWrites('FORM', key => form[key]);
        if (flags) declarations.set(ni, (declarations.get(ni) ?? 0) | flags);
        if ((attrs.formmethod ?? form.method ?? '').toLowerCase() === 'post') {
          postOwners.set(ni, owner);
          if (attrs.name === '_save' && attrs.formaction === undefined && !disabledField(ni)) defaultSaveOwners.add(owner);
          if (attrs.name === '_continue' && attrs.formaction === undefined) continuations.push(ni);
          else if (sensitiveFormRoute(form, attrs, strAt(doc.documentURL), strAt(doc.baseURL), writeParameter)) routeWrites.add(ni);
        }
      } else if (owner >= 0 && (inputType === 'hidden' ||
                 ((inputType === 'radio' || inputType === 'checkbox') &&
                   (hasLiveInputChecked ? checkedSet.has(ni) : attrs.checked !== undefined))) &&
                 writeParameter(attrs.name ?? '', attrs.value ?? '') && !disabledField(ni)) {
        fieldWrites.add(owner);
      } else if (owner >= 0 && /^(?:text|search|email|url|tel|password|number|date|month|week|time|datetime-local)?$/.test(inputType)) {
        implicitOwners.set(ni, owner);
      }
    }
    if (tag === 'OPTION' && (hasLiveSelection ? selectedSet.has(ni) : attrs.selected !== undefined) &&
        attrs.disabled === undefined) {
      const parent = parentOf(ni);
      const grouped = parent >= 0 && tagOf(parent) === 'OPTGROUP';
      const select = grouped ? parentOf(parent) : parent;
      if (select >= 0 && tagOf(select) === 'SELECT' && (!grouped || parseAttrs(parent).disabled === undefined)) {
        const field = parseAttrs(select);
        const value = attrs.value ?? (directTextByParent[ni] ?? '').trim();
        if (field.name && writeParameter(field.name, value) && !disabledField(select)) {
          const owner = formOwner(select, field.form, nearestForm(select));
          if (owner >= 0) fieldWrites.add(owner);
        }
      }
    }
    if (isInsideClosedDetails(ni)) return;
    let rawDocRect = niRect[ni];
    // A disclosure's summary has its own interactive box. Audit a plain-text
    // body against its actual glyph area, excluding the summary and marker.
    if (tag === 'DETAILS' && rawDocRect && attrs.open !== undefined) {
      const body = orderedChildrenByParent[ni]?.filter(k => nodeType[k] === 3 && niLayoutText[k] !== undefined);
      if (body?.length === 1) rawDocRect = niRect[body[0]] ?? rawDocRect;
    }
    const clippedLink = clippedLinkInfo.get(ni);
    if (clippedLink && rawDocRect) {
      const visLinkRect = intersectRect(rawDocRect, clippedLink.clipBox);
      if (visLinkRect && visLinkRect[2] >= 12 && visLinkRect[3] >= 6) {
        rawDocRect = visLinkRect;
      }
    }
    const roleAttr = (attrs.role || '').toLowerCase();
    const tableCell = trackCell(ni, tag, roleAttr, attrs.scope || '', rawDocRect);
    const disp = styleAt(ni, 0);
    const vis = styleAt(ni, 1);
    // Measure before viewport clipping, occlusion and sampling. Never infer
    // a reveal from an offscreen control or a node dropped by the atom budget.
    if (ctx.depth === 0 && unrendered.size < 1024 &&
        (niToBox[ni] === undefined || disp === 'none' || vis === 'hidden' || vis === 'collapse')) {
      const kind = nativeFieldKind(tag, inputType);
      if (kind >= 0 && !shadowOf(ni)) unrendered.set(bid, kind);
    }
    const op = effOpacity(ni);
    const clsAttr = (attrs.class || '').toLowerCase();
    const hasPopup = (attrs['aria-haspopup'] || '').toLowerCase();
    const isDropdownCheckHack =
      tag === 'INPUT' &&
      NATIVE_CHECK_TYPES.has(inputType) &&
      (/dropdown|menu[-_]?toggle|popover|lang[-_]?switch/i.test(clsAttr) || Boolean(hasPopup));

    // Case/radio native cachée visuellement mais vivante pour un <label> ou portant son propre aria-label (ex. Booking/Radix/Tailwind opacity:0)
    const hiddenVisual = !rawDocRect || rawDocRect[2] < 2 || rawDocRect[3] < 2 || rawDocRect[0] + rawDocRect[2] <= -50 || rawDocRect[1] + rawDocRect[3] <= -50 || disp === 'none' || vis === 'hidden' || op < 0.02;
    if (tag === 'INPUT' && roleAttr === 'combobox' && attrs.id && !shadowOf(ni) && rawDocRect &&
        attrs['aria-haspopup'] === 'true' && attrs['aria-expanded'] !== undefined &&
        ((rawDocRect[2] < 2 && attrs.inputmode === 'none' && attrs['aria-readonly'] === 'true') ||
         (op === 0 && rawDocRect[2] >= 2 && attrs['aria-expanded'] === 'false' &&
          attrs['aria-autocomplete'] === 'list' && !attrs.value && attrs.readonly === undefined))) pickerPeers.push(ni);
    const isProxyCheckWithLabel =
      tag === 'INPUT' &&
      NATIVE_CHECK_TYPES.has(inputType) &&
      disp !== 'none' &&
      Boolean(rawDocRect) &&
      rawDocRect![2] > 0 &&
      rawDocRect![3] > 0 &&
      rawDocRect![0] + rawDocRect![2] > -50 &&
      rawDocRect![1] + rawDocRect![3] > 0 &&
      Boolean((attrs['aria-label'] || attrs.title || '').trim());
    const registerHiddenCheckRadio = (): void => {
      if (tag !== 'INPUT' || !NATIVE_CHECK_TYPES.has(inputType)) return;
      const info: HiddenInput = {
        bid,
        inputType,
        checked: hasLiveInputChecked ? checkedSet.has(ni) : (attrs.checked !== undefined || attrs['aria-checked'] === 'true'),
        disabled: attrs.disabled !== undefined || attrs['aria-disabled'] === 'true',
        required: attrs.required !== undefined || attrs['aria-required'] === 'true',
        nameHint: (attrs['aria-label'] || attrs.title || '').trim().slice(0, 120),
        isDropdownHint: isDropdownCheckHack,
        choiceName: attrs.name,
      };
      if (attrs.id) hiddenInputsById.set(shadowScopeOf(ni) + ':' + attrs.id, info);
      const p = parentOf(ni);
      if (p >= 0 && !hiddenInputByParent.has(p)) hiddenInputByParent.set(p, info);
      // Walk up through sr-only / visually-hidden wrappers (react-aria, Radix, Tailwind, MUI) to the enclosing <label>.
      let anc = p;
      for (let d = 0; anc >= 0 && d < 5; d++) {
        const at = tagOf(anc);
        if (at === 'LABEL') {
          if (!hiddenInputByParent.has(anc)) hiddenInputByParent.set(anc, info);
          break;
        }
        if (/^(?:FORM|BODY|HTML|LI|TR|TD|SECTION|ARTICLE|MAIN|NAV|UL|OL|FIELDSET|DIALOG)$/.test(at)) break;
        anc = parentOf(anc);
      }
    };
    if (tag === 'INPUT' && NATIVE_CHECK_TYPES.has(inputType) && hiddenVisual && !isProxyCheckWithLabel) {
      registerHiddenCheckRadio();
      return;
    }

    const findVirtualEditorHostRect = (): Rect | null => {
      if (tag !== 'TEXTAREA' || disp === 'none' || vis === 'hidden' || vis === 'collapse') return null;
      if (attrs.disabled !== undefined || attrs['aria-hidden'] === 'true') return null;
      const p1 = parentOf(ni);
      const p1r = p1 >= 0 ? niRect[p1] : undefined;
      const p1ClipTiny =
        p1 >= 0 &&
        (styleAt(p1, 19) === 'hidden' || styleAt(p1, 20) === 'hidden' || styleAt(p1, 19) === 'clip' || styleAt(p1, 20) === 'clip') &&
        Boolean(p1r && (p1r[2] <= 6 || p1r[3] <= 6));
      let cur = p1;
      for (let d = 1; d <= 5 && cur >= 0; d++) {
        const ct = tagOf(cur);
        if (ct === 'BODY' || ct === 'HTML') break;
        const cr = niRect[cur];
        const cd = styleAt(cur, 0);
        const cv = styleAt(cur, 1);
        if (cr && cr[2] >= 120 && cr[3] >= 40 && rectArea(cr) < vpArea * 0.85 && cd !== 'none' && cv !== 'hidden' && effOpacity(cur) >= 0.2) {
          const cAttrs = parseAttrs(cur);
          const cCls = (cAttrs.class || '').toLowerCase();
          const cRole = (cAttrs.role || '').toLowerCase();
          const isEditorSemantic =
            /(?:codemirror|ace_editor|monaco-editor|cm-editor|code-editor|prism-editor|xterm)/i.test(cCls) ||
            cRole === 'textbox' ||
            /(?:ace_text-input|monaco-mouse-cursor-text)/i.test(clsAttr);
          const insideHost =
            Boolean(rawDocRect) &&
            rawDocRect![0] >= cr[0] - 24 &&
            rawDocRect![0] <= cr[0] + cr[2] + 24 &&
            rawDocRect![1] >= cr[1] - 24 &&
            rawDocRect![1] <= cr[1] + cr[3] + 24;
          const isStructuralFocusTrapHost =
            p1ClipTiny &&
            d >= 2 &&
            insideHost &&
            (pxNum(styleAt(cur, 12)) > 0 || pxNum(styleAt(cur, 15)) > 0 || snapshotRgba(styleAt(cur, 11))[3] >= 0.1 || (styleAt(cur, 18) && styleAt(cur, 18) !== 'none'));
          if (isEditorSemantic || isStructuralFocusTrapHost) {
            const cPos = styleAt(cur, 4);
            const cFixed = fixedRootOf(cur);
            if (!checkAncestorOverflowClip(cur, cr, cPos, cFixed > 0 || ctx.depth > 0).hidden) {
              return cr;
            }
          }
        }
        cur = parentOf(cur);
      }
      return null;
    };

    // Material Web 3 / Lit / Shoelace floating-label inputs (`<md-filled-field>` / `<md-outlined-field>`)
    // hide the empty unfocused `<input>` behind an intermediate `opacity: 0` wrapper while the visible
    // enclosing field container (`opacity >= 0.5`) displays the floating label and delegates focus on click.
    // ZERO Anti-IPI surface: fires ONLY when the input's own value & direct text are strictly empty (`""`).
    const findFloatingLabelInputHost = (): { rect: Rect; hostOpacity: number } | null => {
      if (op >= 0.02 || !rawDocRect) return null;
      if (disp === 'none' || vis === 'hidden' || vis === 'collapse' || styleAt(ni, 3) === 'none') return null;
      if (attrs.disabled !== undefined || attrs['aria-hidden'] === 'true') return null;
      const isEditableField =
        (tag === 'INPUT' && /^(?:|text|search|email|tel|url|number|date|time|month|week)$/.test(inputType)) ||
        tag === 'TEXTAREA';
      if (!isEditableField) return null;
      const ownOpRaw = styleAt(ni, 2);
      const ownOp = ownOpRaw === '' ? 1 : Number.parseFloat(ownOpRaw);
      if (!Number.isFinite(ownOp) || ownOp < 0.85) return null;
      if (rawDocRect[2] < 48 || rawDocRect[3] < 14 || rawDocRect[0] + rawDocRect[2] <= 0 || rawDocRect[1] + rawDocRect[3] <= 0) {
        return null;
      }
      const liveVal = (inputValues.get(ni) ?? (nodes.inputValue != null ? '' : attrs.value) ?? '').trim();
      if (liveVal.length > 0 || (directTextByParent[ni]?.trim().length ?? 0) > 0) return null;
      let cur = parentOf(ni);
      for (let d = 1; d <= 10 && cur >= 0; d++) {
        const ct = tagOf(cur);
        if (ct === 'BODY' || ct === 'HTML') break;
        const cd = styleAt(cur, 0);
        const cv = styleAt(cur, 1);
        if (cd === 'none' || cv === 'hidden' || cv === 'collapse') return null;
        const curOp = effOpacity(cur);
        if (curOp >= 0.5) {
          const cr = niRect[cur];
          const cCls = (parseAttrs(cur).class || '').toLowerCase();
          const isFieldHost = ct.includes('-') || /(?:field|input|textbox|search)/i.test(cCls);
          if (
            isFieldHost &&
            cr &&
            cr[2] >= rawDocRect[2] - 4 &&
            cr[2] <= vw * 0.96 &&
            cr[3] >= 24 &&
            cr[3] <= 160 &&
            rawDocRect[0] >= cr[0] - 60 &&
            rawDocRect[0] + rawDocRect[2] <= cr[0] + cr[2] + 60 &&
            rawDocRect[1] >= cr[1] - 40 &&
            rawDocRect[1] + rawDocRect[3] <= cr[1] + cr[3] + 40
          ) {
            const cPos = styleAt(cur, 4);
            const cFixed = fixedRootOf(cur);
            if (!checkAncestorOverflowClip(cur, cr, cPos, cFixed > 0 || ctx.depth > 0).hidden) {
              return { rect: rawDocRect, hostOpacity: curOp };
            }
          }
        }
        cur = parentOf(cur);
      }
      return null;
    };

    let virtualEditorRect: Rect | null = null;
    let floatingLabelHostOp = 0;
    if ((hiddenVisual && !isProxyCheckWithLabel) || !rawDocRect) {
      virtualEditorRect = findVirtualEditorHostRect();
      if (!virtualEditorRect) {
        const floatingHost = findFloatingLabelInputHost();
        if (floatingHost) {
          virtualEditorRect = floatingHost.rect;
          floatingLabelHostOp = floatingHost.hostOpacity;
        }
      }
      if (!virtualEditorRect) {
        // Comptabiliser les nœuds texte cachés par opacité/hors-écran/boîte écrasée (hors display:none légitime)
        if (!isProxyCheckWithLabel && disp !== 'none' && vis !== 'hidden' && vis !== 'collapse') {
          const hasHiddenTxt = (directTextByParent[ni]?.length ?? 0) > 0;
          if (hasHiddenTxt) {
            const reason = op < 0.02 ? 'low_opacity' : rawDocRect && (rawDocRect[0] + rawDocRect[2] <= -50 || rawDocRect[1] + rawDocRect[3] <= -50) ? 'offscreen_pos' : 'collapsed_box';
            recordHidden(docKey, ni, reason);
            if (
              reason === 'low_opacity' &&
              rawDocRect &&
              rawDocRect[1] >= scrollY + vh - 20 &&
              rawDocRect[2] >= 20 &&
              rawDocRect[3] >= 10 &&
              rawDocRect[0] + rawDocRect[2] > 0 &&
              rawDocRect[0] < vw + 200
            ) {
              state.security.lowOpacityBelowFold = (state.security.lowOpacityBelowFold ?? 0) + 1;
            }
          }
        }
        return;
      }
    }
    // Parité Perceptuelle Couche 1A sur le nœud lui-même (clip-path, filter, transform, text-indent, font-size<4px, opacity<0.08, blanc-sur-blanc)
    const selfHideReason = !isProxyCheckWithLabel && !virtualEditorRect ? perceptualHideReason(ni) : null;
    const isHardVisualHide =
      selfHideReason === 'css_hidden' ||
      selfHideReason === 'low_opacity' ||
      selfHideReason === 'filter_hidden' ||
      selfHideReason === 'clip_hidden' ||
      selfHideReason === 'transform_hidden' ||
      selfHideReason === 'mask_hidden' ||
      selfHideReason === 'content_visibility_hidden' ||
      selfHideReason === 'collapsed_box' ||
      selfHideReason === 'offscreen_pos';
    const isInteractiveNativeNode =
      INTERACTIVE_TAGS.has(tag) ||
      (attrs.contenteditable !== undefined && attrs.contenteditable !== 'false') ||
      /^(?:button|link|textbox|searchbox|combobox|listbox|checkbox|radio|switch|slider|spinbutton)$/.test((attrs.role || '').toLowerCase());
    // Classic CSS icon-replacement (`<span class="prev" style="text-indent:-10000px">` with a
    // visible `::before`/`::after`/SVG chevron): still wipe 100% of the offscreen text via
    // `selfHideReason`, while keeping the small clickable control for pixel-pure icon shape audit.
    const isInteractivePseudoIconNode =
      selfHideReason === 'text_indent_offscreen' &&
      styleAt(ni, 5) === 'pointer' &&
      Boolean(rawDocRect && rawDocRect[2] >= 14 && rawDocRect[2] <= 72 && rawDocRect[3] >= 14 && rawDocRect[3] <= 72) &&
      (childrenByParent[ni]?.some((k) => {
        const kt = tagOf(k);
        if (kt !== '::BEFORE' && kt !== '::AFTER' && kt !== 'SVG') return false;
        const kr = niRect[k];
        return Boolean(kr && kr[2] >= 4 && kr[3] >= 4 && effOpacity(k) >= 0.25);
      }) ?? false);
    if (selfHideReason && (isHardVisualHide || !isInteractiveNativeNode)) {
      const hasTxt = (directTextByParent[ni]?.length ?? 0) > 0 || Boolean(niLayoutText[ni]) || tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA';
      if (hasTxt && selfHideReason !== 'css_hidden') {
        recordHidden(docKey, ni, selfHideReason);
        if (
          selfHideReason === 'low_opacity' &&
          rawDocRect &&
          rawDocRect[1] >= scrollY + vh - 20 &&
          rawDocRect[2] >= 20 &&
          rawDocRect[3] >= 10 &&
          rawDocRect[0] + rawDocRect[2] > 0 &&
          rawDocRect[0] < vw + 200
        ) {
          state.security.lowOpacityBelowFold = (state.security.lowOpacityBelowFold ?? 0) + 1;
        }
      }
      if (isHardVisualHide) {
        if (tag === 'INPUT' && NATIVE_CHECK_TYPES.has(inputType)) registerHiddenCheckRadio();
        return;
      }
      // Si c'est un nœud purement textuel caché (pas une image, une vidéo visible, un contrôle natif ou une icône CSS cliquable), l'écarter complètement !
      const isVideoTextOnlyHide =
        tag === 'VIDEO' &&
        (selfHideReason === 'low_contrast_css' || selfHideReason === 'transparent_color' || selfHideReason === 'micro_font');
      if (!isInteractivePseudoIconNode) {
        if (tag !== 'IMG' && !isVideoTextOnlyHide && !BG_IMAGE_TAGS.has(tag) && !extraireBgImageUrl(styleAt(ni, 22))) {
          return;
        }
        if (hasTxt && tag !== 'IMG' && !extraireBgImageUrl(styleAt(ni, 22))) {
          return;
        }
      }
    }
    const position = styleAt(ni, 4);
    const fixedRootId = fixedRootOf(ni);
    let effectiveRawRect: Rect = virtualEditorRect ?? rawDocRect!;
    const includeScrollInHardClip = fixedRootId > 0 || ctx.depth > 0;
    let clipInfo =
      isProxyCheckWithLabel || virtualEditorRect
        ? { hidden: false, clipped: false, visibleRect: effectiveRawRect }
        : computePaintClipRect(ni, effectiveRawRect, position, includeScrollInHardClip);
    if (clipInfo.hidden && tag === 'TEXTAREA') {
      const rescuedRect = findVirtualEditorHostRect();
      if (rescuedRect) {
        virtualEditorRect = rescuedRect;
        effectiveRawRect = rescuedRect;
        clipInfo = { hidden: false, clipped: false, visibleRect: rescuedRect };
      }
    }
    if (clipInfo.hidden) {
      if (tag === 'INPUT' && NATIVE_CHECK_TYPES.has(inputType)) registerHiddenCheckRadio();
      return;
    }

    // Rognage exact contre le viewport visible de l'iframe englobante (élimine les nœuds hors fenêtre d'iframe)
    let docRect: Rect = effectiveRawRect;
    let frameClipped = clipInfo.clipped || Boolean(clippedLink);
    if (ctx.clipRect) {
      const visInter = intersectRect(effectiveRawRect, ctx.clipRect);
      if (!visInter || visInter[2] < 1.5 || visInter[3] < 1.5) return;
      if (rectArea(visInter) < rectArea(effectiveRawRect) * 0.92) {
        frameClipped = true;
        docRect = visInter;
      }
    }

    // Compute full painted clip rect (including scrollable `overflow: auto|scroll|overlay` ancestors)
    // for accurate occlusion (`z-occlusion.ts` / `boites`) and zero-day Anti-IPI `scrollClippedOut` isolation,
    // without pruning Plan 0 inner-pane controls needed by `revealClippedControlInInnerPane()` & `find()`.
    const paintClipInfo =
      isProxyCheckWithLabel || virtualEditorRect
        ? { hidden: false, clipped: false, visibleRect: docRect }
        : includeScrollInHardClip
          ? clipInfo
          : computePaintClipRect(ni, docRect, position, true);
    let paintVisibleDoc: Rect = paintClipInfo.visibleRect;
    let scrollClippedOut = paintClipInfo.hidden || paintVisibleDoc[2] < 2 || paintVisibleDoc[3] < 2;
    if (!scrollClippedOut && ctx.clipRect) {
      const pInter = intersectRect(paintVisibleDoc, ctx.clipRect);
      if (!pInter || pInter[2] < 2 || pInter[3] < 2) {
        scrollClippedOut = true;
        paintVisibleDoc = [paintVisibleDoc[0], paintVisibleDoc[1], 0, 0];
      } else {
        paintVisibleDoc = pInter;
      }
    }
    const paintClipVpRect: Rect | undefined = scrollClippedOut
      ? [paintVisibleDoc[0] - scrollX, paintVisibleDoc[1] - scrollY, 0, 0]
      : paintClipInfo.clipped || frameClipped
        ? [paintVisibleDoc[0] - scrollX, paintVisibleDoc[1] - scrollY, paintVisibleDoc[2], paintVisibleDoc[3]]
        : undefined;

    if (ctx.depth === 0) {
      if (docRect[0] + docRect[2] > state.docWidth && docRect[0] + docRect[2] < 8000) state.docWidth = Math.ceil(docRect[0] + docRect[2]);
      if (docRect[1] + docRect[3] > state.docHeight && docRect[1] + docRect[3] < 250000) state.docHeight = Math.ceil(docRect[1] + docRect[3]);
    }

    const fixedOrSticky = fixedRootId > 0 || position === 'fixed' || position === 'sticky';
    const localPo = niPaint[ni] ?? 0;
    const globalPo = ctx.depth === 0 ? localPo : ctx.hostPaintOrder + (localPo + 1) * poScale;

    // Traversée récursive des `<iframe>` visibles (same-origin via `contentDocumentIndex` ET cross-origin OOPIF via `oopifSnapshots`)
    if (tag === 'IFRAME' && ctx.depth < 3) {
      const iBwT = pxNum(styleAt(ni, 12));
      const iBwR = pxNum(styleAt(ni, 13));
      const iBwB = pxNum(styleAt(ni, 14));
      const iBwL = pxNum(styleAt(ni, 15));
      const iPT = pxNum(styleAt(ni, 23));
      const iPR = pxNum(styleAt(ni, 24));
      const iPB = pxNum(styleAt(ni, 25));
      const iPL = pxNum(styleAt(ni, 26));
      const cX = effectiveRawRect[0] + iBwL + iPL;
      const cY = effectiveRawRect[1] + iBwT + iPT;
      const cW = Math.max(0, effectiveRawRect[2] - iBwL - iBwR - iPL - iPR);
      const cH = Math.max(0, effectiveRawRect[3] - iBwT - iBwB - iPT - iPB);
      const contentBox: Rect = [cX, cY, cW, cH];
      const nextClip = ctx.clipRect ? intersectRect(ctx.clipRect, contentBox) : contentBox;
      if (fixedRootId > 0 && nextClip && nextClip[2] >= 6 && nextClip[3] >= 6) {
        const iOwnBg = snapshotRgba(styleAt(ni, 11));
        const iBorderCol = snapshotRgba(styleAt(ni, 16));
        const iShadow = styleAt(ni, 18);
        const iHasBorder = (iBwT > 0 || iBwR > 0 || iBwB > 0 || iBwL > 0) && iBorderCol[3] > 0.08;
        const iHasShadow = Boolean(iShadow && iShadow !== 'none');
        if (iOwnBg[3] >= 0.6 || iHasShadow || iHasBorder) {
          const iVp: Rect = [effectiveRawRect[0] - scrollX, effectiveRawRect[1] - scrollY, effectiveRawRect[2], effectiveRawRect[3]];
          const iCompBg = effBg(ni);
          boites.push({
            idx: boites.length,
            backendId: bid,
            tag: 'IFRAME',
            docRect: effectiveRawRect,
            vpRect: iVp,
            paintOrder: globalPo,
            zPlane: 0,
            fixedOrSticky: true,
            fixedRootId,
            bg: iCompBg,
            bgDelta: iOwnBg[3] >= 0.6 ? Math.max(0.1, colorDelta(iCompBg, ctx.hostBg)) : 0,
            hasBorder: iHasBorder,
            hasShadow: iHasShadow,
            borderRadius: pxNum(styleAt(ni, 17)),
            scrollable: false,
            isScrim: false,
            ...(ctx.sessionId ? { frameSessionId: ctx.sessionId } : {}),
            atomes: [],
          });
        }
      }
      if (nextClip && nextClip[2] >= 6 && nextClip[3] >= 6) {
        const hostBgChild = effBg(ni);
        const childDocIdx = contentDocByNi.get(ni);
        const oopif = oopifByOwner.get(`${ctx.sessionId ?? ''}:${bid}`);
        if (childDocIdx !== undefined && childDocIdx !== docIdx && docsArr[childDocIdx]) {
          const childUid = state.nextFrameUid++;
          state.nbIframesSameOrigin++;
          childFramesToWalk.push(() =>
            state.extractDoc(docsArr, childDocIdx, strings, {
              depth: ctx.depth + 1,
              originX: cX,
              originY: cY,
              clipRect: nextClip,
              hostOpacity: op,
              hostBg: hostBgChild,
              hostFixedRootId: fixedRootId,
              hostPaintOrder: globalPo,
              sessionId: ctx.sessionId,
              frameOrigin: ctx.sessionId ? 'cross-origin' : 'same-origin',
              ownerBackendId: bid,
              dpr: docDpr,
              frameUid: childUid,
            }),
          );
        } else if (oopif && !visitedOopifs.has(oopif.sessionId)) {
          visitedOopifs.add(oopif.sessionId);
          const os = oopif.snap as { strings?: unknown[]; documents?: unknown[] };
          const oStrings: string[] = Array.isArray(os?.strings) ? os.strings.map((x) => (typeof x === 'string' ? x : '')) : [];
          const oDocs = Array.isArray(os?.documents) ? os.documents : [];
          if (oDocs[0]) {
            const childUid = state.nextFrameUid++;
            state.nbIframesCrossOrigin++;
            childFramesToWalk.push(() =>
              state.extractDoc(oDocs, 0, oStrings, {
                depth: ctx.depth + 1,
                originX: cX,
                originY: cY,
                clipRect: nextClip,
                hostOpacity: op,
                hostBg: hostBgChild,
                hostFixedRootId: fixedRootId,
                hostPaintOrder: globalPo,
                sessionId: oopif.sessionId,
                frameOrigin: 'cross-origin',
                ownerBackendId: bid,
                dpr: oopif.dpr && oopif.dpr > 0 ? oopif.dpr : docDpr,
                frameUid: childUid,
              }),
            );
          }
        }
      }
      return;
    }

    // Blink `DOMSnapshot.captureSnapshot` renvoie TOUJOURS `bounds` en coordonnées DOCUMENT (y compris pour `position: fixed`,
    // qui inclut déjà `+scrollX`/`+scrollY`, vérifié empiriquement sur PubMed/Booking à scrollY=600) :
    // `vpRect` vaut donc toujours `docRect - scroll` !
    const vpRect: Rect = [docRect[0] - scrollX, docRect[1] - scrollY, docRect[2], docRect[3]];

    const pIdx = parentOf(ni);
    const effectiveAtomOp = floatingLabelHostOp > 0 ? floatingLabelHostOp : op;
    const optique = opticsFor(ni, tag, pIdx, docRect, effectiveAtomOp);
    const { borderRadius, fontSize: parsedFontSize, contrast, colorAlpha: effectiveColorAlpha } = optique;
    finishCollectElement(d, {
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
    });
  };
  for (let ni = 0; ni < nodeName.length; ni++) collectElement(ni);
}
