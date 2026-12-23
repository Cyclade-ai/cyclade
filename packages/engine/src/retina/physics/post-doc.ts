import { declaredWrites, sensitiveFormRoute, writeParameter } from "../form-action";
import { sanitizePerceptualText, type BoiteVisuelle, type Rect } from "../physics-types";
import {
  EDITORIAL_HEADING_TAGS,
  INTERACTIVE_TAGS,
  NATIVE_CHECK_TYPES,
  NATIVE_INPUT_TAGS,
  SCROLL_VALUES,
  extraireBgImageUrl,
  intersectionArea,
  isCssClipHidden,
  pxNum,
  rectArea,
} from "./css-optics";
import type { DocFullState } from "./doc-helpers";
import { buildLabelActionBinder, populateHandleIdentityAttrs, resolveLabelledByGuardHints } from "./guard-hints";
import { createForeignTextOverlapChecker, hasCssBgUrl, hasVisualIconGraphic } from "./icon-graphics";
import type { RawNodeInfo } from "./raw-types";

export function finalizeDocCandidates(d: DocFullState): void {
  const {
    state,
    ctx,
    doc,
    strAt,
    nodeType,
    nodeName,
    nodeValue,
    backendIds,
    attrsArr,
    shadowTypeRaw,
    slots,
    tagOf,
    parentOf,
    shadowOf,
    shadowScopeOf,
    childCounts,
    directTextByParent,
    niRect,
    niLayoutText,
    styleAt,
    childrenByParent,
    orderedChildrenByParent,
    effOpacity,
    hasBgImageAncestor,
    ancestorVisualHideReason,
    perceptualHideReason,
    clippedCellLabels,
    clippedLinkInnerNodes,
    parseAttrs,
    subtreeText,
    checkAncestorOverflowClip,
    hiddenInputsById,
    hiddenInputByParent,
    resolveVisualSwatchColorName,
    raws,
    inlineRichTableCellNis,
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
  } = d;
  const { vw, vh, scrollX, scrollY, vpArea, boites, preCandidates, simpleTargets, snapshotRgba } = state;

  // A save control may follow the continuation or be associated by form id.
  // Both submitters must POST to the same form action, without overrides.
  for (const ni of continuations) {
    const owner = postOwners.get(ni)!;
    if (sensitiveFormRoute(parseAttrs(owner), parseAttrs(ni), strAt(doc.documentURL), strAt(doc.baseURL),
      writeParameter, defaultSaveOwners.has(owner))) routeWrites.add(ni);
  }

  // Raccorder les <label> visibles à leur <input type="checkbox|radio"> caché
  // ET propager le texte des <label for="id">, <label> englobants ET `aria-labelledby` (W3C, isolé par ShadowRoot !)
  // aux contrôles visibles sans `aria-label` explicite (ex. Web Components Lit/Shoelace/WebAwesome/Radix/MUI).
  const labelTextByFor = new Map<string, { text: string; bid: number; candidates?: number[] }>();
  // Sibling roots in the document already have distinct scopes. Only
  // repeated IDs within a flattened scope need a live identity check.
  let shadowDuplicates: Set<string> | undefined;
  const repeatedInScope = (key: string) => {
    if (!shadowDuplicates) {
      shadowDuplicates = new Set();
      const seen = new Set<string>();
      for (const [ni, mode] of shadowTypeRaw) {
        const attrs = attrsArr[ni];
        if ((mode !== 'open' && mode !== 'closed') || !Array.isArray(attrs) || !attrs.length) continue;
        const id = parseAttrs(ni).id;
        if (!id) continue;
        const scoped = shadowScopeOf(ni) + ':' + id;
        if (seen.has(scoped)) shadowDuplicates.add(scoped);
        seen.add(scoped);
      }
    }
    return shadowDuplicates.has(key);
  };
  const labelTextByNi = new Map<number, { text: string; bid: number }>();
  const textByScopeId = new Map<string, { text: string; bid: number; candidates?: number[] }>();
  // Operation fields may come after the button or outside the form.
  // Resolve once per owner, after collecting the entire snapshot.
  // A click can bubble to a parent with a declaration. Cache the union per
  // ancestor only on documents with declarations. Stop at a shadow boundary.
  const inherited = new Map<number, number>();
  const activation = (ni: number): number => {
    if (!declarations.size) return 0;
    let p = ni;
    const chain: number[] = [];
    while (p >= 0 && nodeType[p] === 1 && !inherited.has(p)) {
      chain.push(p);
      inherited.set(p, 0);
      p = parentOf(p);
    }
    let flags = inherited.get(p) ?? 0;
    for (let i = chain.length - 1; i >= 0; i--) {
      flags |= declarations.get(chain[i]) ?? 0;
      inherited.set(chain[i], flags);
    }
    return flags;
  };
  const sensitiveButton = (ni: number) => activation(ni) |
    Number(routeWrites.has(ni) || (postOwners.has(ni) && fieldWrites.has(postOwners.get(ni)!)));
  const bindLabelActionTarget = buildLabelActionBinder(d, sensitiveButton);
  const implicitWrites = new Map<number, number>();
  for (const r of raws) {
    if (r.isSubmitButton) r.sensitiveSubmission = sensitiveButton(r.ni);
    else if (r.isClickable || r.editable) r.sensitiveSubmission = activation(r.ni);
    if (bindLabelActionTarget) bindLabelActionTarget(r);
    const owner = implicitOwners.get(r.ni);
    if (owner !== undefined) {
      if (!implicitWrites.has(owner)) {
        const first = defaultSubmissions.get(owner);
        if (first !== undefined) implicitWrites.set(owner, sensitiveButton(first));
        else {
          const form = parseAttrs(owner);
          implicitWrites.set(owner, declaredWrites('FORM', key => form[key]) |
            Number((fieldWrites.has(owner) && form.method?.toLowerCase() === 'post') ||
              sensitiveFormRoute(form, {}, strAt(doc.documentURL), strAt(doc.baseURL), writeParameter)));
        }
      }
      r.sensitiveEnter = implicitWrites.get(owner);
      const first = defaultSubmissions.get(owner);
      if (first !== undefined) {
        const id = backendIds[first];
        if (typeof id === 'number') r.defaultSubmitterId = id;
      }
    }
    const rtxt = (r.text || r.nameHint || '').trim().slice(0, 120);
    if (r.idAttr && rtxt && !r.scrollClippedOut) {
      const sk = `${r.shadowScope}:${r.idAttr}`;
      const first = textByScopeId.get(sk);
      if (!first) textByScopeId.set(sk, { text: rtxt, bid: r.bid });
      else if (r.inShadowDom) (first.candidates ??= [first.bid]).push(r.bid);
    }
    if (r.tag === 'LABEL') {
      const bound = r.forAttr ? hiddenInputsById.get(r.shadowScope + ':' + r.forAttr) : hiddenInputByParent.get(r.ni);
      if (bound) {
        r.inputType = bound.inputType;
        r.choiceName = bound.choiceName;
        r.checked = bound.checked;
        r.disabled = r.disabled || bound.disabled;
        r.required = r.required || bound.required;
        if (bound.isDropdownHint) r.isDropdown = true;
        if (!r.nameHint && bound.nameHint) r.nameHint = bound.nameHint;
        const hasOpaqueMachineHint = Boolean(r.nameHint && /^(?:gid:\/\/|urn:|https?:\/\/|#[0-9a-f]{3,8}$|[0-9a-f]{8}-[0-9a-f-]{27})/i.test(r.nameHint));
        if (!r.text && (!r.nameHint || hasOpaqueMachineHint)) {
          const swatchName = resolveVisualSwatchColorName(r.ni, hasOpaqueMachineHint);
          if (swatchName) r.nameHint = swatchName;
        }
        r.isClickable = true;
      }
      if (rtxt && !r.scrollClippedOut) {
        if (r.forAttr) {
          const fk = `${r.shadowScope}:${r.forAttr}`;
          const first = labelTextByFor.get(fk);
          if (!first) labelTextByFor.set(fk, { text: rtxt, bid: r.bid });
          else if (r.inShadowDom) (first.candidates ??= [first.bid]).push(r.bid);
        }
        labelTextByNi.set(r.ni, { text: rtxt, bid: r.bid });
      }
    }
  }
  // A composite picker may delegate all its paint to another element.
  // Attach semantics to the actual painted value. Neither hidden control
  // text nor an ARIA string alone can supply its name or current value.
  const customPickers = raws.filter(r => r.roleAttr === 'combobox' && r.hasPopup === 'listbox' &&
    r.inShadowDom === 'open' && r.tag.includes('-') && !directTextByParent[r.ni]?.trim() && parseAttrs(r.ni)['aria-controls']);
  if (pickerPeers.length || customPickers.length) {
    const bind = (value: RawNodeInfo, label: RawNodeInfo, owner: number) => {
      if (!value.text || !label.text || value.roleAttr || value.editable || value.isClipped ||
          value.pointerNone || !/^(DIV|SPAN)$/.test(value.tag)) return;
      const attrs = parseAttrs(owner);
      value.pickerOwner = backendIds[owner] as number;
      value.pickerLabels = [label.bid];
      value.roleAttr = 'combobox';
      value.isClickable = value.isDropdown = true;
      value.expanded = attrs['aria-expanded'] === 'true';
      value.disabled ||= disabledField(owner) || attrs['aria-disabled'] === 'true';
      value.sensitiveSubmission = activation(value.ni) | activation(owner);
    };
    if (pickerPeers.length) {
      const byNode = new Map<number, RawNodeInfo>();
      const names = new Map<string, RawNodeInfo | null>();
      for (const r of raws) {
        byNode.set(r.ni, r);
        if (!r.inShadowDom && r.tag === 'LABEL' && r.forAttr) {
          names.set(r.forAttr, names.has(r.forAttr) ? null : r);
        }
      }
      const repeatedIds = getRepeatedIds();
      for (const ni of pickerPeers) {
        const id = parseAttrs(ni).id;
        const name = names.get(id);
        if (!name || repeatedIds.has(id)) continue;
        const gridInput = niRect[ni]![2] >= 2;
        const child = gridInput ? parentOf(ni) : ni;
        // CDP includes generated sizing pseudo-elements in the snapshot.
        // Recheck the real children and the overlap in the live document.
        if (gridInput && (childrenByParent[child]?.some(k => k !== ni && !tagOf(k).startsWith('::')) ||
            styleAt(child, 0) !== 'grid' || styleAt(parentOf(child), 0) !== 'grid')) continue;
        const siblings = childrenByParent[parentOf(child)];
        if (siblings?.length !== 2 || siblings[1] !== child) continue;
        const value = byNode.get(siblings[0]);
        if (value && gridInput) {
          const [x,y,w,h] = value.docRect;
          const [ix,iy,,ih] = niRect[ni]!;
          if (x > ix + 4 || x+w < ix || y >= iy+ih || y+h <= iy) continue;
        }
        if (value) bind(value, name, ni);
      }
    }
    if (customPickers.length) {
      const parts = new Map(customPickers.map(r => [r.ni, [] as RawNodeInfo[]]));
      for (const item of raws) {
        if (!item.text || item.inShadowDom !== 'open' || !directTextByParent[item.ni]?.trim()) continue;
        let parent = parentOf(item.ni);
        for (let depth = 0; parent >= 0 && depth < 16; depth++, parent = parentOf(parent)) {
          const children = parts.get(parent);
          if (children) { children.push(item); break; }
        }
      }
      for (const picker of customPickers) {
        const children = parts.get(picker.ni)!;
        if (children.length !== 2) continue;
        const name = parseAttrs(picker.ni)['aria-label']?.trim();
        const labels = children.filter(r => r.text.trim() === name);
        if (labels.length === 1) bind(children.find(r => r !== labels[0])!, labels[0], picker.ni);
      }
    }
  }
  const LABELLED_ROLES = new Set(['combobox', 'textbox', 'searchbox', 'listbox', 'slider', 'switch', 'checkbox', 'radio', 'spinbutton', 'button']);
  for (const r of raws) {
    const isLabelTarget =
      r.tag === 'INPUT' || r.tag === 'SELECT' || r.tag === 'TEXTAREA' || r.tag === 'BUTTON' || LABELLED_ROLES.has(r.roleAttr);
    if (r.text && !r.inShadowDom && r.labelledByAttr && r.tag !== 'INPUT' &&
        (r.roleAttr === 'combobox' || r.hasPopup === 'listbox')) {
      // Some widgets reference both a label and themselves. The latter is
      // the selection, and must not become part of the name of the field.
      const ids = [...new Set(r.labelledByAttr.split(/\s+/))].filter(id => id && id !== r.idAttr);
      const repeatedIds = getRepeatedIds();
      if (ids.length > 0 && ids.length <= 8 && ids.every(id => !repeatedIds!.has(id))) {
        const bids = ids.map(id => textByScopeId.get(r.shadowScope + ':' + id)?.bid);
        if (bids.every((bid): bid is number => !!bid && bid !== r.bid)) r.pickerLabels = bids;
      }
    }
    if (isLabelTarget && r.errorMessageAttr) {
      // Preserve references only. The world layer checks visibility after the optical audit.
      const bids = r.errorMessageAttr.split(/\s+/)
        .map(id => textByScopeId.get(`${r.shadowScope}:${id}`)?.bid)
        .filter((bid): bid is number => bid !== undefined && bid > 0 && bid !== r.bid);
      if (bids.length) r.externalErrorBids = bids;
    }
    if (isLabelTarget && !r.text && (!r.nameHint || r.nameHint === r.placeholder)) {
      let resolved = '';
      const resolvedBids: number[] = [];
      if (r.labelledByAttr) {
        const refs = [...new Set(r.labelledByAttr.split(/\s+/).filter(Boolean))];
        const keys = refs.map(id => r.shadowScope + ':' + id);
        // An IDREF is local to the tree. Never borrow the first label
        // from the document or a sibling component with the same IDs.
        if (r.inShadowDom && (keys.some(repeatedInScope) ||
            (r.roleAttr === 'combobox' && r.inShadowDom === 'open' && ctx.depth === 0))) {
          if (ctx.depth === 0 && r.inShadowDom === 'open' && refs.length <= 8) {
            const candidates = keys.flatMap(key => {
              const label = textByScopeId.get(key);
              return label ? label.candidates?.slice(0, 128) ?? [label.bid] : [];
            });
            if (candidates.length) r.pendingLabels = { refs, candidates };
          }
          continue;
        }
        const parts: string[] = [];
        for (const key of keys) {
          const hit = textByScopeId.get(key);
          if (hit && !parts.includes(hit.text)) {
            parts.push(hit.text);
            if (hit.bid > 0) resolvedBids.push(hit.bid);
          }
        }
        if (parts.length > 0) resolved = parts.join(' ').slice(0, 120);
      }
      if (!resolved && r.idAttr) {
        // A native for= relationship cannot cross a tree boundary. Nested
        // components can share a flattened scope and reuse the same ID.
        const key = `${r.shadowScope}:${r.idAttr}`;
        const hit = labelTextByFor.get(key);
        if (hit && r.inShadowDom && (r.tag === 'INPUT' || r.tag === 'SELECT' || r.tag === 'TEXTAREA') &&
            (hit.candidates || repeatedInScope(key))) {
          if (ctx.depth === 0 && r.inShadowDom === 'open') r.pendingLabels = { candidates: hit.candidates ?? [hit.bid] };
          continue;
        } else if (hit) {
          if (ctx.depth === 0 && r.tag === 'INPUT' && !r.inShadowDom && r.idAttr.length <= 80) {
            const repeatedIds = getRepeatedIds();
            if (!repeatedIds.has(r.idAttr)) simpleTargets.add(r.bid);
          }
          resolved = hit.text;
          if (hit.bid > 0) resolvedBids.push(hit.bid);
        }
      }
      if (!resolved && r.parentIdx >= 0) {
        const hit = labelTextByNi.get(r.parentIdx);
        if (hit) {
          if (ctx.depth === 0 && r.tag === 'INPUT' && !r.inShadowDom &&
              childCounts[r.parentIdx] === 1 && parseAttrs(r.parentIdx).for === undefined) simpleTargets.add(r.bid);
          resolved = hit.text;
          if (hit.bid > 0) resolvedBids.push(hit.bid);
        }
      }
      if (resolved) {
        r.nameHint = resolved;
        if (resolvedBids.length > 0) r.externalLabelBids = resolvedBids;
      }
    }
  }

  // ── Extraction des Enceintes Visuelles (Boîtes Gestalt) + détection Scrim ──
  for (const r of raws) {
    // Exclure les pseudo-éléments CSS (`::BEFORE`, `::AFTER`, `::MARKER`) et boîtes entièrement rognées hors
    // de leur ancêtre scrollable/clippant (`scrollClippedOut`) : une boîte invisible ne doit JAMAIS devenir `scrim`/`blockingOverlay` !
    if (r.tag.startsWith('::') || r.scrollClippedOut) continue;
    const area = rectArea(r.docRect);
    if (area < 900) continue; // trop petit pour être une enceinte
    const isVisualBox = r.optique.hasBorder || r.optique.hasShadow || r.optique.bgDelta >= 0.055 || r.scrollable || r.roleAttr === 'dialog' || r.tag === 'DIALOG' || r.tag === 'FORM' || r.tag === 'FIELDSET';
    // Scrim / voile de fond :
    //   - `position: fixed|sticky` couvrant ≥ 45 % du viewport, semi-transparent (`0.15..0.92`) et ≤ 4 enfants ;
    //   - OU `position: absolute` plein-cadre (commençant près du haut `vy <= 40` et couvrant ≥ 72 % du viewport).
    const boxVisVp = r.paintClipVpRect ?? r.vpRect;
    const coversVp = intersectionArea(boxVisVp, [0, 0, vw, vh]) / vpArea;
    const effBgAlpha = r.optique.ownBgAlpha * r.optique.opacity;
    const hasTintScrim = effBgAlpha >= 0.15 && (r.childCount === 0 ? effBgAlpha <= 0.96 : effBgAlpha <= 0.92);
    const hasBlurScrim = Boolean(r.hasBackdropBlur) && r.optique.opacity >= 0.5 && effBgAlpha <= 0.96;
    const isScrim =
      (hasTintScrim || hasBlurScrim) &&
      r.childCount <= 4 &&
      ((r.fixedOrSticky && coversVp >= 0.45) || (r.position === 'absolute' && coversVp >= 0.72 && boxVisVp[1] <= 40));
    if (!isVisualBox && !isScrim) continue;
    // Éviter le wrapper pleine-page non-scrim
    if (!isScrim && r.docRect[2] >= vw * 0.98 && r.docRect[3] >= state.docHeight * 0.92 && !r.fixedOrSticky) continue;
    const b: BoiteVisuelle = {
      idx: boites.length,
      backendId: r.bid,
      tag: r.tag,
      docRect: r.docRect,
      vpRect: r.vpRect,
      ...(r.paintClipVpRect ? { paintClipVpRect: r.paintClipVpRect } : {}),
      paintOrder: r.paintOrder,
      zPlane: 0,
      fixedOrSticky: r.fixedOrSticky,
      fixedRootId: r.fixedRootId,
      bg: [...r.optique.bg],
      bgDelta: r.optique.bgDelta,
      hasBorder: r.optique.hasBorder,
      hasShadow: r.optique.hasShadow,
      borderRadius: r.optique.borderRadius,
      scrollable: r.scrollable,
      isScrim,
      ...(r.pointerNone ? { pointerNone: true } : {}),
      ...(r.roleAttr ? { roleAttr: r.roleAttr } : {}),
      ...(r.pointerNone || r.roleAttr === 'status' || r.roleAttr === 'log' ? { nonBlockingOverlay: true } : {}),
      ...(!isScrim &&
      !r.fixedOrSticky &&
      r.position === 'absolute' &&
      effBgAlpha >= 0.85 &&
      (r.optique.hasShadow || r.optique.hasBorder) &&
      rectArea(boxVisVp) >= 8000 &&
      rectArea(boxVisVp) <= vpArea * 0.85 &&
      r.tag !== 'BODY' &&
      r.tag !== 'MAIN' &&
      r.tag !== 'HEADER' &&
      r.tag !== 'NAV' &&
      r.tag !== 'FOOTER'
        ? { isAbsolutePopover: true }
        : {}),
      ...(ctx.sessionId ? { frameSessionId: ctx.sessionId } : {}),
      atomes: [],
    };
    boites.push(b);
    if (isScrim && (!state.scrim || b.paintOrder > state.scrim.paintOrder)) state.scrim = b;
  }

  // ── Sélection des Atomes Visuels (dédupliquer les wrappers muets, garder chaque unité perceptive + vraies images) ──
  const rawByNi = slots<RawNodeInfo>();
  for (const raw of raws) rawByNi[raw.ni] = raw;
  // Repeated tiles with a corner checkbox, one graphic and one caption.
  // Only record structural candidates here. The screenshot audit decides
  // whether the precise text node is usable, independently of its title.
  const tileGroups = new Map<number, Array<[number, number]>>();
  const bareCorner = (r: RawNodeInfo) => r.inputType === 'checkbox' && r.tag === 'INPUT' &&
    !r.text && !r.nameHint && !r.externalLabelBids?.length && !r.frameDepth && !r.inShadowDom &&
    !r.isClipped && !r.pointerNone && r.docRect[2] >= 8 && r.docRect[2] <= 32;
  for (const r of raws) {
    if (!bareCorner(r)) continue;
    const holder = parentOf(r.ni), tile = parentOf(holder), group = parentOf(tile);
    const kids = childrenByParent[tile];
    if (group < 0 || kids?.length !== 3 || kids[2] !== holder ||
        childrenByParent[holder]?.length !== 1 || directTextByParent[tile]?.trim()) continue;
    const [image, name] = kids;
    const rect = niRect[tile], pic = niRect[image], caption = rawByNi[name];
    if (!rect || !pic || !caption || !/^(?:DIV|SPAN|FIGCAPTION)$/.test(caption.tag) ||
        childrenByParent[name]?.length || caption.isClickable || caption.editable || caption.isClipped ||
        caption.text.length < 4 || caption.text.length > 120 || !directTextByParent[name]?.trim() ||
        caption.optique.opacity < 0.9 || !caption.optique.uniformDirectTextColor || caption.textMasked ||
        styleAt(name, 22) !== 'none' || caption.roleAttr) continue;
    const [tx, ty, tw, th] = rect;
    const [cx, cy, cw, ch] = caption.docRect;
    const [x, y, w, h] = r.docRect;
    if (tw < 48 || tw > 360 || th < 48 || th > 420 || pic[2] < 24 || pic[3] < 24 ||
        Math.abs(pic[0] + pic[2] / 2 - tx - tw / 2) > 3 || pic[1] + pic[3] > cy + 1 ||
        x < tx || x + w > tx + tw || y < ty || y + h > cy || y > ty + th / 3 ||
        !(x + w <= tx + tw / 3 || x >= tx + tw * 2 / 3) || cx < tx - 1 ||
        cx + cw > tx + tw + 1 || cy + ch > ty + th + 2 || Math.abs(cx + cw / 2 - tx - tw / 2) > 3) continue;
    const items = tileGroups.get(group) ?? [];
    items.push([r.ni, name]);
    tileGroups.set(group, items);
  }
  for (const [grid, items] of tileGroups) {
    if (items.length < 2) continue;
    for (const [id, name] of items) {
      rawByNi[name]!.tileCaption = true;
      const wrapper = rawByNi[parentOf(name)];
      if (wrapper?.isClickable && !wrapper.roleAttr && !wrapper.editable) rawByNi[name]!.tileWrapper = wrapper.bid;
      rawByNi[id]!.tileCheck = rawByNi[name]!.bid;
    }
    // A separate corner checkbox over the grid is not a label target for
    // either a nearby file or an entry in the adjacent navigation pane.
    const box = niRect[grid];
    const peers = childrenByParent[parentOf(grid)];
    if (!box || !peers || peers.length > 16) continue;
    for (const peer of peers) {
      if (peer === grid || childrenByParent[peer]?.length !== 1) continue;
      const field = rawByNi[childrenByParent[peer]![0]];
      if (!field || !bareCorner(field) || directTextByParent[peer]?.trim()) continue;
      const [x,y,w,h] = field.docRect;
      if (x >= box[0] && y >= box[1] && y + h <= box[1] + 40 &&
          x + w <= box[0] + box[2] && x >= box[0] + box[2] - 40) field.tileCheck = null;
    }
  }
  // Some toolbars use click listeners on plain boxes and one sprite sheet
  // across a row. Blink reports the clickable surface even with a default
  // cursor. Treat only a compact, aligned run as candidates for pixel audit.
  const rowsOfIcons = new Map<string, Array<[RawNodeInfo, Rect]>>();
  let iconBudget = 96;
  for (const r of raws) {
    if (!iconBudget || r.tag !== 'DIV' || !r.isClickable || r.roleAttr || r.text ||
        r.externalLabelBids?.length || r.editable || r.isClipped || r.inShadowDom || r.frameDepth ||
        r.optique.opacity < 0.9 || r.disabled || !r.nameHint || directTextByParent[r.ni]?.trim()) continue;
    const [x,y,w,h] = r.vpRect;
    if (w !== h || w < 18 || w > 56 || x < 0 || y < 0 || x + w > vw || y + h > vh) continue;
    const kids = childrenByParent[r.ni];
    if (!kids?.length || kids.length > 4 || tagOf(kids[0]) !== 'SPAN' ||
        kids.some((k,i) => i > 0 && niRect[k])) continue;
    const child = kids[0];
    const box = niRect[child];
    if (!box || childrenByParent[child]?.length || directTextByParent[child]?.trim() ||
        styleAt(child, 1) !== 'visible' || (styleAt(child, 3) === 'none') !== r.pointerNone) continue;
    const opacity = Number(styleAt(child, 2));
    if (!Number.isFinite(opacity) || (r.pointerNone ? opacity < 0.25 || opacity > 0.55 : opacity < 0.9)) continue;
    const [gx,gy,gw,gh] = box;
    if (gw < 12 || gw !== gh || gw > w - 4 || Math.abs(gx - scrollX + gw/2 - x - w/2) > 1 ||
        Math.abs(gy - scrollY + gh/2 - y - h/2) > 1) continue;
    const sheet = styleAt(child, 22);
    if (!sheet.startsWith('url(') || sheet.length > 2048) continue;
    const key = y + ':' + w + ':' + gw + ':' + sheet;
    const row = rowsOfIcons.get(key) ?? [];
    row.push([r, [gx - scrollX, gy - scrollY, gw, gh]]);
    rowsOfIcons.set(key, row);
    iconBudget--;
  }
  for (const row of rowsOfIcons.values()) {
    if (row.length < 3) continue;
    row.sort(([a],[b]) => a.vpRect[0] - b.vpRect[0]);
    let first = 0;
    for (let i = 1; i <= row.length; i++) {
      const [x,,w] = row[i-1][0].vpRect;
      const gap = i < row.length ? row[i][0].vpRect[0] - x - w : Infinity;
      if (gap >= 0 && gap <= w / 2) continue;
      if (i - first >= 3) {
        for (let j = first; j < i; j++) {
          const [item, glyph] = row[j];
          item.toolbarGlyph = glyph;
          item.graphicOnly = true;
        }
      }
      first = i;
    }
  }
  // A checkbox rendered as <label><input ...><span></span></label> may
  // have no text inside its clickable rectangle. Resolve a single explicit
  // title in the same tree. Do not copy aria strings or hidden DOM text.
  let titleIds: Map<string, number> | undefined;
  const uniqueTitleId = (scope: RawNodeInfo['shadowScope'], id: string) => {
    if (!titleIds) {
      titleIds = new Map();
      for (let i = 0; i < nodeName.length; i++) {
        if (nodeType[i] !== 1) continue;
        const key = parseAttrs(i).id;
        if (!key) continue;
        const scoped = shadowScopeOf(i) + ':' + key;
        titleIds.set(scoped, titleIds.has(scoped) ? -1 : i);
      }
    }
    return titleIds.get(scope + ':' + id);
  };
  const checkTitle = (r: RawNodeInfo): number | null | undefined => {
    const [, , w, h] = r.vpRect;
    if (r.text || r.nameHint || r.isDropdown || r.frameDepth || r.pointerNone ||
        w < 14 || h < 14 || w > 64 || h > 64 || r.optique.opacity < 0.9) return;
    // A clipped native input or transparent overlay and its adjacent
    // label can share one painted box. Require a unique association.
    if (r.forAttr) {
      if (r.inShadowDom || r.forAttr.length > 120 || r.roleAttr ||
          r.externalLabelBids?.length || Math.min(w, h) < 0.8 * Math.max(w, h)) return;
      const siblings = childrenByParent[r.parentIdx];
      if (siblings?.length !== 2 || siblings[1] !== r.ni || tagOf(siblings[0]) !== 'INPUT') return;
      const ni = siblings[0], input = parseAttrs(ni), rect = niRect[ni];
      if (!rect || Math.min(rect[2], rect[3]) <= 0 ||
          intersectionArea(r.docRect, rect) <= 0 || input.id !== r.forAttr || input.hidden !== undefined ||
          input['aria-hidden'] === 'true' || input.type?.toLowerCase() !== r.inputType ||
          uniqueTitleId(r.shadowScope, r.forAttr) !== ni) return;
      if (Math.max(rect[2], rect[3]) > 2) {
        // The native hit area must coincide with the empty, painted span
        // inside its own label. The screenshot audit still has to verify
        // the outline before the control becomes visible.
        const parts = childrenByParent[r.ni];
        if (parts?.length !== 1 || tagOf(parts[0]) !== 'SPAN' ||
            childrenByParent[parts[0]]?.some(k => !/^::(?:BEFORE|AFTER)$/.test(tagOf(k))) ||
            directTextByParent[parts[0]]?.trim() || styleAt(ni, 1) !== 'visible' ||
            effOpacity(ni) >= 0.02 || styleAt(ni, 3) === 'none' || effOpacity(parts[0]) < 0.9 ||
            styleAt(parts[0], 1) !== 'visible') return;
        const paint = niRect[parts[0]];
        if (!paint || !r.docRect.every((v, k) => Math.abs(v - rect[k]) <= 1 && Math.abs(v - paint[k]) <= 1)) return;
      }
      r.disabled ||= disabledField(ni);
      return null;
    }
    const kids = childrenByParent[r.ni];
    if (kids?.length !== 2 || tagOf(kids[0]) !== 'INPUT' || tagOf(kids[1]) !== 'SPAN') return;
    const input = parseAttrs(kids[0]);
    const id = input['aria-labelledby']?.trim();
    const box = rawByNi[kids[1]];
    // In a grid the native checkbox may have no layout box. A wrapping
    // label can be its only hit target, with an empty span doing the paint.
    // Keep the label unnamed and hidden until the screenshot confirms it.
    if (input['aria-labelledby'] === undefined && r.tableCell && !r.tableCell.columnHeader && !r.inShadowDom &&
        r.inputType === 'checkbox' && !r.roleAttr && !r.externalLabelBids?.length &&
        parseAttrs(r.ni).for === undefined && input.type?.toLowerCase() === 'checkbox' &&
        input.hidden === undefined && input['aria-hidden'] !== 'true' && !input.role &&
        !niRect[kids[0]] && box && !box.text && !box.nameHint && !box.roleAttr &&
        box.optique.opacity >= 0.9 && Math.min(w, h) >= 0.8 * Math.max(w, h) &&
        !childrenByParent[kids[1]]?.some(k => !/^::(?:BEFORE|AFTER)$/.test(tagOf(k))) &&
        r.docRect.every((v, k) => Math.abs(v - box.docRect[k]) <= 1)) {
      // A scrolled row can be painted under the header. Its surviving
      // edges alone cannot establish that its label is a usable target.
      const [x, y] = r.vpRect;
      const center: Rect = [r.docRect[0] + w / 2 - 1, r.docRect[1] + h / 2 - 1, 2, 2];
      if (x < 0 || y < 0 || x + w > vw || y + h > vh ||
          checkAncestorOverflowClip(r.ni, center, styleAt(r.ni, 4), true).clipped) return;
      r.disabled ||= disabledField(kids[0]);
      r.sensitiveSubmission = (r.sensitiveSubmission ?? 0) | activation(kids[0]) | activation(kids[1]);
      return null;
    }
    if (!id || id.length > 120 || /\s/.test(id) || input.hidden !== undefined ||
        input['aria-hidden'] === 'true' || disabledField(kids[0]) || !box || box.text || box.nameHint ||
        box.optique.opacity < 0.9 || intersectionArea(box.vpRect, r.vpRect) < 0.8 * w * h) return;
    const title = uniqueTitleId(r.shadowScope, id);
    if (title === undefined || title < 0 || !rawByNi[title]) return;
    const parts = childrenByParent[title];
    const leaf = parts?.length === 1 && tagOf(parts[0]) === 'SPAN' && !directTextByParent[title]?.trim()
      ? rawByNi[parts[0]] : rawByNi[title];
    if (!leaf?.text || leaf.text.length > 120 || leaf.shadowScope !== r.shadowScope ||
        childrenByParent[leaf.ni]?.length || leaf.isClickable || leaf.hasListener) return;
    return leaf.bid;
  };
  const isLargeMediaImageRaw = (r: RawNodeInfo): boolean =>
    r.tag === 'IMG' && Boolean(r.imgSrc) && r.docRect[2] >= 48 && r.docRect[3] >= 48 && r.mediaKind !== 'icon';
  const rawImgByParent = new Map<number, RawNodeInfo>();
  const iconLinkParents = new Set<number>();
  for (const r of raws) {
    if (r.tag === 'A' && r.isImgLinkOnly) iconLinkParents.add(r.ni);
  }
  const mergeGuardHints = (dst: RawNodeInfo, srcHints: readonly string[] | undefined) => {
    if (!srcHints || srcHints.length === 0) return;
    const cur = dst.guardNameHints ? [...dst.guardNameHints] : [];
    for (const h of srcHints) {
      if (h && !cur.some((x) => x.toLowerCase() === h.toLowerCase())) cur.push(h);
    }
    if (cur.length > 0) dst.guardNameHints = cur.slice(0, 6);
  };
  for (const r of raws) {
    if (r.tag === 'IMG' && r.imgSrc) {
      if (isLargeMediaImageRaw(r)) {
        let cur = r.parentIdx;
        for (let d = 0; d < 2 && cur >= 0; d++) {
          if (!rawImgByParent.has(cur)) rawImgByParent.set(cur, r);
          cur = parentOf(cur);
        }
      } else {
        // Small icon <img> inside an icon-only <a>: propagate its alt/title into the <a>'s internal guardNameHints
        // (for Commit Gate escalation) while the <a> itself stays the sole visible handle.
        let cur = r.parentIdx;
        for (let d = 0; d < 2 && cur >= 0; d++) {
          const parentRaw = rawByNi[cur];
          if (iconLinkParents.has(cur) && parentRaw) {
            const imgHint = (r.nameHint || '').trim();
            mergeGuardHints(parentRaw, r.guardNameHints ?? (imgHint ? [imgHint] : undefined));
            break;
          }
          cur = parentOf(cur);
        }
      }
    }
  }

  resolveLabelledByGuardHints(d);
  populateHandleIdentityAttrs(d);

  // Un atome est retenu s'il est :
  //  - un contrôle natif ou cliquable feuille / semi-feuille ;
  //  - une vraie image / photo / hero / avatar / logo visible (`isMediaImage`) ;
  //  - ou un porteur de texte direct (feuille textuelle, titre, prix, message d'erreur, compteur) ;
  //  - et non un simple conteneur qui ne fait que répéter exactement le texte de son unique enfant interactif.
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
  const isolatedSprite = (r: RawNodeInfo, contents?: Set<number>, masked = false): boolean => {
    const dimmed = masked && r.disabled && parseAttrs(r.ni).disabled !== undefined;
    if ((masked ? maskedBudget : spriteBudget) <= 0 || r.frameDepth ||
        (r.pointerNone && !dimmed) || r.optique.opacity < (dimmed ? 0.5 : 0.95) ||
        r.vpRect[0] < 0 || r.vpRect[1] < 0 || r.vpRect[0] + r.vpRect[2] > vw ||
        r.vpRect[1] + r.vpRect[3] > vh || r.optique.hasBorder || r.optique.hasShadow) return false;
    if (masked) maskedBudget--;
    else spriteBudget--;
    const parents = new Set<number>();
    for (let k = parentOf(r.ni); k >= 0; k = parentOf(k)) {
      if (parents.has(k) || hasBgImageAncestor(k)) return false;
      parents.add(k);
    }
    for (let k = 0; k < niRect.length; k++) {
      const box = niRect[k];
      if (!box || k === r.ni || intersectionArea(box, r.docRect) <= 0 || parents.has(k) || contents?.has(k)) continue;
      if (nodeType[k] === 3 && parentOf(k) === r.ni && !niLayoutText[k]) continue;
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
  const buttonGlyph = (r: RawNodeInfo): Rect | undefined => {
    const kids = childrenByParent[r.ni];
    if (kids?.length !== 2 || r.isClipped || r.externalLabelBids?.length || r.buttonCaption ||
        r.hasBgImage || r.disabled || shadowOf(r.ni) || directTextByParent[r.ni]?.trim()) return;
    const caption = kids.find(k => tagOf(k) === 'SPAN' && isCssClipHidden(styleAt(k, 27), styleAt(k, 28)));
    if (caption === undefined || childrenByParent[caption]?.length) return;
    const small = niRect[caption];
    if (!small || small[2] > 1 || small[3] > 1) return;
    const glyph = kids[0] === caption ? kids[1] : kids[0];
    const box = niRect[glyph];
    if (!box || perceptualHideReason(glyph) || hasBgImageAncestor(glyph)) return;
    const [x, y, w, h] = box;
    const [bx, by, bw, bh] = r.docRect;
    if (w < 8 || h < 8 || w > bw - 6 || h > bh - 6 ||
        Math.abs(x + w / 2 - bx - bw / 2) > 2 || Math.abs(y + h / 2 - by - bh / 2) > 2) return;
    const parts = childrenByParent[glyph] ?? [];
    if (tagOf(glyph) === 'SVG') {
      if (!parts.length || parts.length > 16 || parts.some(k =>
        !/^(?:PATH|RECT|LINE|POLYLINE|POLYGON|CIRCLE|ELLIPSE)$/.test(tagOf(k)) || childrenByParent[k]?.length)) return;
    } else if (tagOf(glyph) !== 'SPAN' || parts.length || directTextByParent[glyph]?.trim() !== '×') return;
    const content = new Set([caption, glyph, ...parts]);
    for (const k of [caption, glyph]) {
      for (const t of orderedChildrenByParent[k] ?? []) if (nodeType[t] === 3) content.add(t);
    }
    if (isolatedSprite(r, content)) return [x - scrollX, y - scrollY, w, h];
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
  const hasForeignTextOverlap = createForeignTextOverlapChecker(d);
  for (const r of raws) {
    if (clippedCellLabels.has(r.ni) || clippedLinkInnerNodes.has(r.ni)) continue;
    if (r.pointerNone && !r.text && !r.nameHint && !r.imgSrc) {
      // A split button's menu can lose pointer events while the selection is
      // empty. Keep the disabled native control as evidence of that state.
      if (r.tag !== 'BUTTON' || !r.disabled || !r.isDropdown || !r.menuTrigger) continue;
    }
    const isNativeControl = NATIVE_INPUT_TAGS.has(r.tag) || r.tag === 'SELECT' || r.tag === 'BUTTON' || r.tag === 'A' || r.tag === 'SUMMARY' || (r.tag === 'LABEL' && NATIVE_CHECK_TYPES.has(r.inputType));
    const isRoleControl =
      r.roleAttr === 'button' ||
      r.roleAttr === 'link' ||
      r.roleAttr === 'checkbox' ||
      r.roleAttr === 'radio' ||
      r.roleAttr === 'switch' ||
      r.roleAttr === 'option' ||
      r.roleAttr === 'tab' ||
      r.roleAttr === 'combobox' ||
      r.roleAttr === 'slider' ||
      r.roleAttr === 'textbox' ||
      r.roleAttr === 'searchbox' ||
      r.roleAttr === 'menuitem' ||
      r.roleAttr === 'menuitemradio' ||
      r.roleAttr === 'menuitemcheckbox' ||
      r.roleAttr === 'treeitem';
    const hasDirectText = (directTextByParent[r.ni]?.length ?? 0) > 0;
    const isEditableControl = r.editable && r.docRect[2] >= 24 && r.docRect[3] >= 16 && rectArea(r.docRect) < vpArea * 0.65;
    const isNonIconNativeInput =
      r.tag === 'LABEL' ||
      r.tag === 'SELECT' ||
      r.tag === 'TEXTAREA' ||
      NATIVE_CHECK_TYPES.has(r.inputType) ||
      (r.tag === 'INPUT' &&
        r.inputType !== 'image' &&
        r.inputType !== 'button' &&
        r.inputType !== 'submit' &&
        r.inputType !== 'reset');
    const smallControl =
      (isNativeControl || isRoleControl || r.hasListener || r.cursorPointer || r.isClickable) &&
      r.docRect[2] >= 12 && r.docRect[2] <= 96 && r.docRect[3] >= 12 && r.docRect[3] <= 96;
    const graphic = smallControl && !isNonIconNativeInput && hasVisualIconGraphic(d, r.ni);
    if (smallControl && r.tag === 'BUTTON' && r.text && r.text.length <= 52) {
      r.buttonGlyph = buttonGlyph(r);
      if (!r.buttonGlyph) {
        r.toolbarGlyph = maskedGlyph(r);
        if (r.toolbarGlyph) r.graphicOnly = true;
      }
      if (r.buttonGlyph || r.toolbarGlyph) {
        const wiped = r.text.replace(/\s+/g, ' ').trim().slice(0, 256);
        if (wiped) {
          const existing = r.guardNameHints ?? [];
          if (!existing.some((h) => h.toLowerCase() === wiped.toLowerCase())) {
            r.guardNameHints = [wiped, ...existing].slice(0, 4);
          }
        }
      }
    }
    if (!r.text && !r.externalLabelBids?.length &&
        (r.tag === 'BUTTON' || r.tag === 'A' || r.roleAttr === 'button') &&
        Math.min(r.docRect[2], r.docRect[3]) >= 12 && Math.max(r.docRect[2], r.docRect[3]) <= 24 &&
        hasCssBgUrl(d, r.ni) && isolatedSprite(r)) {
      r.isolatedSprite = true;
      r.graphicOnly = true;
    }
    const isZeroTextIconBtn = r.toolbarGlyph || smallControl &&
      (graphic ||
        ((r.tag === 'BUTTON' || r.roleAttr === 'button' || (r.tag === 'A' && (r.hasListener || r.cursorPointer || r.isClickable))) &&
          r.docRect[2] >= 20 &&
          r.docRect[3] >= 20 &&
          (r.optique.isSolidFill || r.optique.hasBorder)));
    const isUnpaintedTextlessAction =
      !r.text &&
      !r.editable &&
      !r.externalLabelBids?.length &&
      !r.buttonCaption &&
      !r.isDropdown &&
      !NATIVE_INPUT_TAGS.has(r.tag) &&
      r.tag !== 'SELECT' &&
      r.tag !== 'TEXTAREA' &&
      r.tag !== 'IMG' &&
      r.tag !== 'VIDEO' &&
      r.tag !== 'LABEL' &&
      (r.tag === 'BUTTON' || r.tag === 'A' || r.roleAttr === 'button' || r.hasListener || r.cursorPointer || r.isClickable);
    if (
      ((graphic || isZeroTextIconBtn) &&
        !r.text &&
        !r.externalLabelBids?.length &&
        (r.tag === 'BUTTON' || r.tag === 'A' || r.roleAttr === 'button' || r.cursorPointer || r.hasListener || r.isClickable)) ||
      (isUnpaintedTextlessAction && r.nameHint.length > 0)
    ) {
      r.graphicOnly = true;
    }
    if (
      r.optique.ownBgAlpha < 0.95 &&
      (r.graphicOnly || ((r.tag === 'IMG' || hasCssBgUrl(d, r.ni)) && (r.isClickable || Boolean(r.href))) || (r.tag === 'INPUT' && r.inputType === 'image')) &&
      hasForeignTextOverlap(r)
    ) {
      r.foreignTextOverlap = true;
    }
    const isVisualPillSwitch =
      (r.hasListener || r.cursorPointer || r.isClickable) &&
      r.childCount <= 2 &&
      r.docRect[2] >= 16 && r.docRect[2] <= 76 && r.docRect[3] >= 14 && r.docRect[3] <= 44 &&
      (r.optique.isSolidFill || r.optique.hasBorder) &&
      r.optique.borderRadius >= 6;
    const isCustomClickable = (r.hasListener || r.cursorPointer || r.isClickable) && r.childCount <= 4 && (r.text.length > 0 || r.nameHint.length > 0) && rectArea(r.docRect) < vpArea * 0.45;
    const isLeafText = (hasDirectText || Boolean(r.preBlockId)) && r.text.length > 0 && r.childCount <= 3;
    const isRichTableCell = inlineRichTableCellNis.has(r.ni) && r.text.length > 0;
    const isLabelWithText = r.tag === 'LABEL' && r.text.length > 0 && r.childCount <= 4;
    const isEditorialBlock = (r.isProseBlock && r.text.length >= 28) || (EDITORIAL_HEADING_TAGS.has(r.tag) && r.text.length >= 2);
    const isSemanticMetric = r.hasRatingCue || (r.nameHint.length > 0 && /★|⭐|\/5|\/10|étoiles?|stars?/i.test(r.nameHint));
    const isMediaImage = Boolean(r.imgSrc) && r.docRect[2] >= 48 && r.docRect[3] >= 48 && r.mediaKind !== 'icon';
    // Préserver aussi les images informatives compactes (formules mathématiques Wolfram/LaTeX, badges, schémas avec `alt` explicite — y compris `data:image/*` inline)
    const isInformativeImg =
      r.tag === 'IMG' &&
      r.docRect[2] >= 16 &&
      r.docRect[3] >= 12 &&
      r.optique.opacity >= 0.15 &&
      r.nameHint.trim().length >= 1 &&
      !/^(?:logo|icon|avatar|spinner|loading|spacer|pixel|bullet|arrow|chevron|close|menu|search)$/i.test(r.nameHint.trim());
    if (r.tag === 'LABEL' && NATIVE_CHECK_TYPES.has(r.inputType)) r.checkTitle = checkTitle(r);
    const isIconBtn =
      (isNativeControl || isRoleControl) &&
      (r.checkTitle !== undefined || r.buttonCaption !== undefined || r.nameHint.length > 0 ||
        r.text.length > 0 ||
        r.isDropdown ||
        r.tag === 'INPUT' ||
        r.tag === 'SELECT' ||
        r.tag === 'TEXTAREA' ||
        r.roleAttr === 'slider' ||
        r.roleAttr === 'switch' ||
        r.roleAttr === 'checkbox' ||
        r.roleAttr === 'radio' ||
        r.roleAttr === 'spinbutton' ||
        r.roleAttr === 'combobox');

    // Exclure les pseudo-éléments CSS (`::BEFORE`, `::AFTER`, `::MARKER`) : aucun contrôle DOM réel, polluent graphe & hit-test
    if (r.tag.startsWith('::')) continue;

    // Éviter le doublon d'un <a> image-seule quand son enfant <img> photo (>= 48×48) est conservé,
    // en propageant `guardNameHints` et `isClickable` (même sous `cursor:default` ou étiré > 96px) vers l'<img> survivant.
    if (r.isImgLinkOnly && rawImgByParent.has(r.ni)) {
      const childImg = rawImgByParent.get(r.ni)!;
      childImg.isClickable = true;
      if (childImg.optique.ownBgAlpha < 0.95 && hasForeignTextOverlap(childImg)) {
        childImg.foreignTextOverlap = true;
      }
      mergeGuardHints(childImg, r.guardNameHints);
      continue;
    }
    if (r.tag === 'A' && r.guardNameHints?.length && rawImgByParent.has(r.ni)) {
      mergeGuardHints(rawImgByParent.get(r.ni)!, r.guardNameHints);
    }

    if (!isIconBtn && !isCustomClickable && !isEditableControl && !isZeroTextIconBtn && !isVisualPillSwitch && !isLeafText && !isRichTableCell && !isLabelWithText && !isEditorialBlock && !isSemanticMetric && !isMediaImage && !isInformativeImg) continue;
    // Ne pas émettre une petite icône <img> (< 48×48) en doublon d'un <a> icône-seule déjà conservé (anti-fuite `alt`).
    if (r.tag === 'IMG' && !isLargeMediaImageRaw(r)) {
      const p1 = r.parentIdx;
      const p2 = p1 >= 0 ? parentOf(p1) : -1;
      if ((p1 >= 0 && iconLinkParents.has(p1)) || (p2 >= 0 && iconLinkParents.has(p2))) continue;
    }

    // Éviter le doublon d'un <span>/<b>/<i> interne à l'intérieur d'un contrôle interactif parent déjà retenu
    // (texte identique, icône/décoration sans texte, ou enfant de formatage inline dans une même cellule).
    if (!isNativeControl && !isRoleControl && !isMediaImage && r.parentIdx >= 0) {
      const p = rawByNi[r.parentIdx];
      if (p) {
        const parentIsInteractive =
          INTERACTIVE_TAGS.has(p.tag) ||
          p.roleAttr === 'button' ||
          p.roleAttr === 'link' ||
          p.hasListener ||
          p.cursorPointer ||
          p.isClickable;
        if (r.hasListener && parentIsInteractive && p.guardNameHints?.length) {
          mergeGuardHints(r, p.guardNameHints);
        }
        if (
          !r.hasListener &&
          parentIsInteractive &&
          ((p.text === r.text && r.text.length > 0) || (!r.text && !r.nameHint))
        ) {
          continue;
        }
      }
      if (
        !r.hasListener &&
        r.tableCell &&
        r.text.length > 0 &&
        /^(?:SPAN|B|STRONG|EM|I|SMALL|SUP|SUB|U|MARK|TIME|CODE|ABBR)$/.test(r.tag)
      ) {
        let dupInCellParent = false;
        let up = r.parentIdx;
        for (let hop = 0; hop < 3 && up >= 0; hop++, up = parentOf(up)) {
          const ap = rawByNi[up];
          if (!ap) continue;
          if (
            (ap.tag === 'A' || ap.tag === 'BUTTON' || ap.roleAttr === 'link' || ap.roleAttr === 'button') &&
            ap.tableCell &&
            ap.tableCell.table === r.tableCell.table &&
            ap.tableCell.row === r.tableCell.row &&
            ap.tableCell.cell === r.tableCell.cell &&
            ap.text.length >= r.text.length &&
            ap.text.replace(/\s+/g, ' ').includes(r.text.replace(/\s+/g, ' '))
          ) {
            dupInCellParent = true;
            break;
          }
          if (INTERACTIVE_TAGS.has(ap.tag) || ap.tag === 'TD' || ap.tag === 'TH') break;
        }
        if (dupInCellParent) continue;
      }
    }
    preCandidates.push(r);
  }

  for (const walkChild of childFramesToWalk) walkChild();
}
