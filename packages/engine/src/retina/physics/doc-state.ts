import type { BoiteVisuelle, Rect, Rgba } from "../physics-types";
import {
  INLINE_TEXT_TAGS,
  INLINE_WRAP_TAGS,
  colorDelta,
  compositeOver,
  contrastRatio,
  extractCssRgbaStops,
  intersectionArea,
  isCssClipHidden,
  isCssFilterHidden,
  isCssMaskHidden,
  isCssTransformHidden,
  isTextIndentOffscreen,
  pxNum,
  rareBoolSet,
  rareIntMap,
  rareStringMap,
  rectArea,
  rectContains,
  relativeLuminance,
} from "./css-optics";
import type { FrameExtractCtx, SharedExtractState } from "./raw-types";

export function initDocState(
  state: SharedExtractState,
  docsArr: unknown[],
  docIdx: number,
  strings: string[],
  ctx: FrameExtractCtx,
) {
  const { vw, vh, scrollX, scrollY, vpArea, boites, visitedDocs, snapshotColor, snapshotRgba } = state;
    const docKey = `${ctx.sessionId ?? 'main'}:${docIdx}`;
    if (visitedDocs.has(docKey) || ctx.depth > 3) return;
    const doc = docsArr[docIdx] as Record<string, unknown> | undefined;
    if (!doc) return;
    visitedDocs.add(docKey);
    state.nbDocuments++;

    const strAt = (idx: unknown): string => (typeof idx === 'number' && idx >= 0 && idx < strings.length ? strings[idx] : '');
    const frameId = strAt(doc.frameId);
    const frameScrollX = ctx.depth > 0 ? (Number(doc.scrollOffsetX) || 0) / ctx.dpr : 0;
    const frameScrollY = ctx.depth > 0 ? (Number(doc.scrollOffsetY) || 0) / ctx.dpr : 0;
    const poScale = ctx.depth > 0 ? Math.pow(1e-4, ctx.depth) : 1;

    const nodes = (doc.nodes ?? {}) as {
      parentIndex?: unknown[];
      nodeType?: unknown[];
      nodeName?: unknown[];
      nodeValue?: unknown[];
      backendNodeId?: unknown[];
      attributes?: unknown[];
      inputValue?: unknown;
      textValue?: unknown;
      inputChecked?: unknown;
      optionSelected?: unknown;
      isClickable?: unknown;
      contentDocumentIndex?: unknown;
      shadowRootType?: unknown;
    };
    const layout = (doc.layout ?? {}) as {
      nodeIndex?: unknown[];
      styles?: unknown[];
      bounds?: unknown[];
      text?: unknown[];
      stackingContexts?: unknown;
      paintOrders?: unknown[];
    };

    const parentIndex = Array.isArray(nodes.parentIndex) ? nodes.parentIndex : [];
    const nodeType = Array.isArray(nodes.nodeType) ? nodes.nodeType : [];
    const nodeName = Array.isArray(nodes.nodeName) ? nodes.nodeName : [];
    const nodeValue = Array.isArray(nodes.nodeValue) ? nodes.nodeValue : [];
    const backendIds = Array.isArray(nodes.backendNodeId) ? nodes.backendNodeId : [];
    const attrsArr = Array.isArray(nodes.attributes) ? nodes.attributes : [];

    const clickableSet = rareBoolSet(nodes.isClickable);
    const hasLiveInputChecked = nodes.inputChecked !== undefined && nodes.inputChecked !== null;
    const checkedSet = rareBoolSet(nodes.inputChecked);
    const selectedSet = rareBoolSet(nodes.optionSelected);
    const hasLiveSelection = nodes.optionSelected != null;
    const textareaValues = rareStringMap(nodes.textValue, strings);
    const inputValues = rareStringMap(nodes.inputValue, strings);
    const contentDocByNi = rareIntMap(nodes.contentDocumentIndex);
    const shadowTypeRaw = rareStringMap(nodes.shadowRootType, strings);

    const lNodeIndex = Array.isArray(layout.nodeIndex) ? layout.nodeIndex : [];
    const lStyles = Array.isArray(layout.styles) ? layout.styles : [];
    const lBounds = Array.isArray(layout.bounds) ? layout.bounds : [];
    const lText = Array.isArray(layout.text) ? layout.text : [];
    const lPaintOrders = Array.isArray(layout.paintOrders) ? layout.paintOrders : [];
    const stackingSet = rareBoolSet(layout.stackingContexts);
    const rawTextBoxes = (doc.textBoxes ?? {}) as {
      layoutIndex?: unknown[];
      bounds?: unknown[];
      start?: unknown[];
      length?: unknown[];
    };
    let textBoxesByLi: Map<number, Array<{ bounds: number[]; start: number; len: number }>> | null = null;
    const getTextBoxes = (li: number) => {
      if (!textBoxesByLi) {
        textBoxesByLi = new Map();
        const tbLi = Array.isArray(rawTextBoxes.layoutIndex) ? rawTextBoxes.layoutIndex : [];
        const tbB = Array.isArray(rawTextBoxes.bounds) ? rawTextBoxes.bounds : [];
        const tbS = Array.isArray(rawTextBoxes.start) ? rawTextBoxes.start : [];
        const tbL = Array.isArray(rawTextBoxes.length) ? rawTextBoxes.length : [];
        for (let ti = 0; ti < tbLi.length; ti++) {
          const idx = tbLi[ti];
          const b = tbB[ti];
          if (typeof idx !== 'number' || !Array.isArray(b) || b.length < 4) continue;
          const entry = { bounds: b as number[], start: Number(tbS[ti]) || 0, len: Number(tbL[ti]) || 0 };
          const arr = textBoxesByLi.get(idx);
          if (arr) arr.push(entry);
          else textBoxesByLi.set(idx, [entry]);
        }
      }
      return textBoxesByLi.get(li);
    };

    // DOMSnapshot assigns dense, document-local indices. Only allocate slots
    // for this frame, never index by a backend ID or persist across snapshots.
    const slots = <T>(): (T | undefined)[] => new Array(nodeName.length);
    const tags = slots<string>();
    const tagOf = (ni: number): string => tags[ni] ?? (tags[ni] = strAt(nodeName[ni]).toUpperCase());
    const parentOf = (ni: number): number => {
      const p = parentIndex[ni];
      return typeof p === 'number' && Number.isInteger(p) && p >= 0 && p < nodeName.length && p !== ni ? p : -1;
    };

    // Propagation O(N) du Shadow DOM auteur (`open` / `closed` ; ignore `user-agent`) + scope exact du ShadowRoot
    const shadowMemo = new Map<number, 'open' | 'closed' | ''>();
    const shadowScopeMemo = new Map<number, number>();
    const shadowOf = (ni: number): 'open' | 'closed' | '' => {
      if (!shadowTypeRaw.size) return '';
      const c = shadowMemo.get(ni);
      if (c !== undefined) return c;
      shadowMemo.set(ni, '');
      const own = shadowTypeRaw.get(ni);
      if (own === 'open' || own === 'closed') {
        shadowMemo.set(ni, own);
        return own;
      }
      if (own === 'user-agent') return '';
      const p = parentOf(ni);
      const res = p >= 0 ? shadowOf(p) : '';
      shadowMemo.set(ni, res);
      return res;
    };
    const shadowScopeOf = (ni: number): number => {
      if (!shadowTypeRaw.size) return -1;
      const c = shadowScopeMemo.get(ni);
      if (c !== undefined) return c;
      shadowScopeMemo.set(ni, -1);
      const own = shadowTypeRaw.get(ni);
      if (own !== 'open' && own !== 'closed') return -1;
      // Dans DOMSnapshot, `shadowRootType` est porté par CHAQUE descendant du Shadow DOM ;
      // le vrai scope d'un composant est son hôte racine (premier ancêtre hors Shadow DOM).
      const p = parentOf(ni);
      if (p < 0) return -1;
      const pOwn = shadowTypeRaw.get(p);
      const res = pOwn === 'open' || pOwn === 'closed' ? shadowScopeOf(p) : p;
      shadowScopeMemo.set(ni, res);
      return res;
    };

    // Comptage des enfants directs par nœud DOM + index ni → premier boxIndex + union des rectangles
    const childCounts = new Int32Array(backendIds.length);
    // Most elements own one text node. Append only on fragments instead of
    // allocating an array per cell and flattening it again in several passes.
    const directTextByParent = slots<string>();
    for (let ni = 0; ni < parentIndex.length; ni++) {
      const p = parentOf(ni);
      if (p >= 0 && p < childCounts.length) {
        const nt = nodeType[ni];
        if (nt === 1) {
          childCounts[p]++;
          const ct = tagOf(ni);
          const current = directTextByParent[p];
          if (current && (ct === 'BR' || !INLINE_TEXT_TAGS.has(ct))) {
            directTextByParent[p] = current + ' ';
          }
        } else if (nt === 3) {
          const txt = strAt(nodeValue[ni]).replace(/\s+/g, ' ');
          if (txt.trim().length > 0) {
            directTextByParent[p] = (directTextByParent[p] ?? '') + txt;
          } else if (txt === ' ' && directTextByParent[p]) {
            directTextByParent[p] += ' ';
          }
        }
      }
    }

    // Index ni → layout box info en coordonnées DOCUMENT PRINCIPAL (décalage iframe + scroll enfant déjà appliqués !)
    const niToBox = slots<number>();
    const niRect = slots<Rect>();
    const niFrags = slots<Rect[]>();
    const niPaint = slots<number>();
    const niLayoutText = slots<string>();
    // CSS `content` of ::before and ::after, with its outer spaces.
    const generatedText = new Map<number, string>();
    const niStack = new Set<number>();

    // Auto-calibration DPR physique Blink :
    // - En mode headful Retina/HiDPI, Blink peut renvoyer `layout.bounds` en pixels physiques (`2560×1600` vs `1280×800`, ratio ≈ 2) ;
    // - En mode headless émulé (`Emulation.setDeviceMetricsOverride` mobile `dpr=2`), Blink renvoie `layout.bounds`
    //   en pixels CSS (`390×844` vs `vw=390, vh=844`, ratio ≈ 1) malgré `window.devicePixelRatio === 2` !
    // Le `#document` (`LayoutView`) porte exactement `[0, 0, vw * blinkScale, vh * blinkScale]` → auto-calibration exacte dans les 2 sens.
    let docDpr = ctx.dpr;
    if (ctx.depth === 0 && lBounds.length > 0 && lNodeIndex.length > 0) {
      const n0 = typeof lNodeIndex[0] === 'number' ? (lNodeIndex[0] as number) : -1;
      const b0 = lBounds[0];
      if (n0 >= 0 && tagOf(n0) === '#DOCUMENT' && Array.isArray(b0) && b0.length >= 4) {
        const bw = Number(b0[2]) || 0;
        const bh = Number(b0[3]) || 0;
        if (bw > 0 && bh > 0 && vw > 0 && vh > 0) {
          const rx = bw / vw;
          const ry = bh / vh;
          if (rx >= 0.85 && ry >= 0.85 && rx <= 4.0 && ry <= 4.0 && Math.abs(rx - ry) < 0.08) {
            docDpr = (rx + ry) * 0.5;
          }
        }
      }
    }

    for (let bi = 0; bi < lNodeIndex.length; bi++) {
      const ni = typeof lNodeIndex[bi] === 'number' ? (lNodeIndex[bi] as number) : -1;
      if (!Number.isInteger(ni) || ni < 0 || ni >= nodeName.length) continue;
      if (niToBox[ni] === undefined) niToBox[ni] = bi;
      if (stackingSet.has(bi)) niStack.add(ni);
      const po = typeof lPaintOrders[bi] === 'number' ? (lPaintOrders[bi] as number) : bi;
      const prevPo = niPaint[ni];
      if (prevPo === undefined || po > prevPo) niPaint[ni] = po;
      const lt = strAt(lText[bi]).replace(/\s+/g, ' ').trim();
      if (lt) {
        const prev = niLayoutText[ni];
        niLayoutText[ni] = prev ? `${prev} ${lt}` : lt;
        if (nodeName.length && /^::(?:BEFORE|AFTER)$/.test(tagOf(ni))) {
          generatedText.set(ni, (generatedText.get(ni) ?? '') + strAt(lText[bi]).replace(/\s+/g, ' '));
        }
      }
      const bb = lBounds[bi];
      if (Array.isArray(bb) && bb.length >= 4) {
        const r: Rect = [
          ctx.originX + (Number(bb[0]) || 0) / docDpr - frameScrollX,
          ctx.originY + (Number(bb[1]) || 0) / docDpr - frameScrollY,
          (Number(bb[2]) || 0) / docDpr,
          (Number(bb[3]) || 0) / docDpr,
        ];
        const prev = niRect[ni];
        if (prev && prev[2] > 0 && prev[3] > 0 && r[2] > 0 && r[3] > 0) {
          // A single positive box is already in niRect. Preserve all original
          // fragments, in paint order, only once a second box is encountered.
          (niFrags[ni] ??= [prev]).push(r);
          const x1 = Math.min(prev[0], r[0]);
          const y1 = Math.min(prev[1], r[1]);
          const x2 = Math.max(prev[0] + prev[2], r[0] + r[2]);
          const y2 = Math.max(prev[1] + prev[3], r[1] + r[3]);
          niRect[ni] = [x1, y1, x2 - x1, y2 - y1];
        } else if (!prev || (r[2] > 0 && r[3] > 0)) {
          niRect[ni] = r;
        }
      }
    }

  // O(N) amortized: marks every DOM ancestor that has at least one rendered non-pseudo element descendant
  // so dead `display:none` subtrees (0 rendered descendants) are skipped in O(1), while `display:contents`
  // layoutless wrappers hosting rendered interactive descendants are always traversed.
  const hasRenderedElemDescendant = new Set<number>();
  for (let rni = 0; rni < nodeName.length; rni++) {
    if (niToBox[rni] === undefined) continue;
    if (nodeType[rni] !== 1 || tagOf(rni).startsWith('::')) continue;
    let p = parentOf(rni);
    while (p >= 0 && !hasRenderedElemDescendant.has(p)) {
      hasRenderedElemDescendant.add(p);
      p = parentOf(p);
    }
  }

  const styleAt = (ni: number, si: number): string => {
    const bi = niToBox[ni];
    if (bi === undefined) return '';
    const st = lStyles[bi];
    if (!Array.isArray(st)) return '';
    return strAt(st[si]);
  };

  const parseAttrs = (ni: number): Record<string, string> => {
    const raw = attrsArr[ni];
    const out: Record<string, string> = {};
    if (Array.isArray(raw)) {
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const k = strAt(raw[i]).toLowerCase();
        if (k) out[k] = strAt(raw[i + 1]);
      }
    }
    return out;
  };

  // Géométrie exacte pour les liens/spans inline cassés sur 2+ lignes (ex. Wikipedia « bassin qui / porte son nom ») :
  // Blink peut émettre plusieurs fragments sur le nœud OU sur ses enfants `#text`, ou fusionner le `LayoutInline`
  // en un rectangle englobant pleine largeur de paragraphe. On resserre sur le plus grand fragment mono-ligne réel.
  const childrenByParent = slots<number[]>();
  const orderedChildrenByParent = slots<number[]>();
  for (let ni = 0; ni < parentIndex.length; ni++) {
    const nt = nodeType[ni];
    if (nt !== 1 && nt !== 3) continue;
    const p = parentOf(ni);
    if (p >= 0) {
      (orderedChildrenByParent[p] ??= []).push(ni);
      if (nt === 1) {
        (childrenByParent[p] ??= []).push(ni);
      }
    }
  }
  // The box of an inline link is its line of text: too short for its picture, and as
  // wide as the column around a picture shown as a block. People see and click the picture.
  for (let ni = 0; ni < nodeName.length; ni++) {
    if (nodeType[ni] !== 1 || tagOf(ni) !== 'A' || styleAt(ni, 0) !== 'inline' || directTextByParent[ni]?.trim()) continue;
    let picture = ni;
    for (let depth = 0; depth < 3 && (picture === ni || tagOf(picture) === 'PICTURE' || tagOf(picture) === 'SPAN'); depth++) {
      const drawn = (childrenByParent[picture] ?? []).filter((k) => nodeType[k] === 1 && tagOf(k) !== 'SOURCE' && !tagOf(k).startsWith('::'));
      if (drawn.length !== 1 || (picture !== ni && directTextByParent[picture]?.trim())) break;
      picture = drawn[0];
    }
    const box = niRect[ni];
    const drawn = niRect[picture];
    if ((tagOf(picture) !== 'IMG' && tagOf(picture) !== 'SVG') || !drawn || drawn[2] < 2 || drawn[3] < 2) continue;
    if (!box || box[2] < 2 || box[3] < 2 || styleAt(picture, 0) === 'block' || (drawn[3] > box[3] + 1 && Math.abs(drawn[2] - box[2]) <= 2)) niRect[ni] = drawn;
  }
  for (let ni = 0; ni < nodeName.length; ni++) {
    const union = niRect[ni];
    if (!union) continue;
    if (nodeType[ni] !== 1 || !INLINE_WRAP_TAGS.has(tagOf(ni))) continue;
    // Seul un élément réellement `display: inline` de hauteur ≥ 1,9×fontSize et large (> 180 px)
    // peut être un lien/span cassé sur 2+ lignes de prose (jamais un bouton `inline-flex`/`block` paddé !).
    if (styleAt(ni, 0) !== 'inline') continue;
    const fs = pxNum(styleAt(ni, 6)) || 14;
    if (union[3] < fs * 1.9 || union[2] <= 180) continue;

    // Collecter d'abord les fragments propres, puis ceux des enfants #text si disponibles
    const ownFrags = niFrags[ni] ?? [];
    const childFrags: Rect[] = [];
    for (const tc of orderedChildrenByParent[ni] ?? []) {
      if (nodeType[tc] !== 3) continue;
      const cf = niFrags[tc];
      const single = niRect[tc];
      if (cf) childFrags.push(...cf);
      else if (single && single[2] > 0 && single[3] > 0) childFrags.push(single);
    }
    const frags = ownFrags.length >= 2 ? ownFrags : childFrags.length >= 2 ? childFrags : [];
    if (frags.length >= 2) {
      let sumArea = 0;
      let bestFrag = frags[0];
      let bestArea = -1;
      for (const f of frags) {
        const a = rectArea(f);
        sumArea += a;
        if (a > bestArea) { bestArea = a; bestFrag = f; }
      }
      if (sumArea > 0 && rectArea(union) > sumArea * 2.2) {
        niRect[ni] = bestFrag;
        continue;
      }
    }
    // Repli Blink LayoutInline mono-boîte : lien `display: inline` cassé sur 2+ lignes dont le rectangle union
    // traverse toute la largeur du paragraphe (ex. Wikipedia « bassin qui \n porte son nom »)
    if (tagOf(ni) === 'A') {
      const dtLen = directTextByParent[ni]?.replace(/\s+/g, ' ').trim().length ?? 0;
      if (dtLen >= 4 && union[3] >= fs * 2.05 && union[2] > Math.max(220, dtLen * fs * 0.72)) {
        const lineH = Math.min(union[3] * 0.55, Math.max(fs * 1.25, 18));
        const estW = Math.min(union[2] * 0.55, Math.max(64, dtLen * fs * 0.38));
        niRect[ni] = [union[0], union[1] + union[3] - lineH, estW, lineH];
      }
    }
  }

  // Propagations mémorisées le long de parentIndex : opacité effective, fond composité, calque fixe
  const opacityMemo = slots<number>();
  const effOpacity = (ni: number): number => {
    const c = opacityMemo[ni];
    if (c !== undefined) return c;
    opacityMemo[ni] = ctx.hostOpacity;
    const raw = styleAt(ni, 2);
    const own = raw === '' ? 1 : Number.isFinite(Number.parseFloat(raw)) ? Math.max(0, Math.min(1, Number.parseFloat(raw))) : 1;
    const p = parentOf(ni);
    const eff = p >= 0 ? own * effOpacity(p) : own * ctx.hostOpacity;
    opacityMemo[ni] = eff;
    return eff;
  };

  // Animated underlines often start as a 0px × 1px gradient in the text
  // color. Treating it as a solid fill hides the entire label. Keep the
  // original behavior for multilayer, computed expressions and old snapshots.
  const backgroundForContrast = (ni: number): string => {
    const image = styleAt(ni, 22);
    if (!image.includes('gradient(') || image.includes('url(')) return image;
    const size = styleAt(ni, 47);
    if (!/^(?:auto|\d+(?:\.\d+)?(?:px|%))(?: (?:auto|\d+(?:\.\d+)?(?:px|%)))?$/.test(size)) return image;
    return /(?:^| )0(?:px|%)(?: |$)/.test(size) ? 'none' : image;
  };
  const bgMemo = slots<Rgba>();
  const effBg = (ni: number): Rgba => {
    const c = bgMemo[ni];
    if (c !== undefined) return c;
    bgMemo[ni] = ctx.hostBg;
    const p = parentOf(ni);
    const pBg = p >= 0 ? effBg(p) : ctx.hostBg;
    const own = snapshotRgba(styleAt(ni, 11));
    let comp = compositeOver(own, pBg);
    // CSS Backgrounds Level 3: `background-image` always paints ABOVE `background-color`.
    const bgImg = backgroundForContrast(ni);
    if (bgImg && bgImg.includes('gradient(') && !bgImg.includes('url(')) {
      const stops = extractCssRgbaStops(bgImg);
      if (stops.length >= 2) {
        const s0 = snapshotRgba(stops[0]);
        if (s0[3] >= 0.7) {
          let uniform = true;
          let sumR = s0[0], sumG = s0[1], sumB = s0[2], minA = s0[3];
          for (let si = 1; si < stops.length; si++) {
            const sc = snapshotRgba(stops[si]);
            if (sc[3] < 0.7 || colorDelta(s0, sc) >= 0.12) { uniform = false; break; }
            sumR += sc[0]; sumG += sc[1]; sumB += sc[2];
            if (sc[3] < minA) minA = sc[3];
          }
          if (uniform) {
            const grad: Rgba = [
              Math.round(sumR / stops.length),
              Math.round(sumG / stops.length),
              Math.round(sumB / stops.length),
              minA,
            ];
            comp = compositeOver(grad, comp);
          }
        }
      }
    }
    bgMemo[ni] = comp;
    return comp;
  };

  const fixedMemo = slots<number>();
  const fixedRootOf = (ni: number): number => {
    // Spécification CSS : dans un `<iframe>` (`ctx.depth > 0`), un `position: fixed` interne est confiné
    // au cadre de l'iframe (ex. lecteur YouTube/Vimeo embarqué dans le flux) — il ne devient un calque
    // flottant global (`fixedRootId > 0`) QUE si l'iframe hôte lui-même est fixe (`ctx.hostFixedRootId > 0`) !
    if (ctx.depth > 0) return ctx.hostFixedRootId;
    const c = fixedMemo[ni];
    if (c !== undefined) return c;
    fixedMemo[ni] = 0;
    const p = parentOf(ni);
    const up = p >= 0 ? fixedRootOf(p) : 0;
    if (up) { fixedMemo[ni] = up; return up; }
    const tag = tagOf(ni);
    const pos = styleAt(ni, 4);
    if (pos === 'sticky') state.hasSticky = true;
    const bid = typeof backendIds[ni] === 'number' ? (backendIds[ni] as number) : 0;
    // Seul `position: fixed` crée un calque flottant hors flux ; `sticky` coule dans le Plan 0
    // (évite de promouvoir un sommaire Wikipedia ou un rail de filtres sticky en OVERLAY).
    const res = pos === 'fixed' && tag !== 'HTML' && tag !== 'BODY' && bid > 0 ? bid : 0;
    fixedMemo[ni] = res;
    return res;
  };

  // Fond global du document (BODY puis HTML, composité sur `ctx.hostBg`)
  let pageBg: Rgba = ctx.hostBg;
  let docSurfaceBg: Rgba = [0, 0, 0, 0];
  let bodyPo = 0;
  for (let ni = 0; ni < nodeName.length; ni++) {
    const t = tagOf(ni);
    if (t === 'BODY' || t === 'HTML') {
      if (t === 'BODY') bodyPo = niPaint[ni] ?? 0;
      const own = snapshotRgba(styleAt(ni, 11));
      if (own[3] > docSurfaceBg[3]) docSurfaceBg = own;
      if (own[3] > 0.5) { pageBg = compositeOver(own, ctx.hostBg); if (t === 'BODY') break; }
    }
  }
  if (ctx.depth === 0) state.rootPageBg = pageBg;
  // Si un iframe flottant (`position: fixed`) porte un fond opaque ou un voile/scrim sur son propre BODY/HTML
  // (ex. Sourcepoint CMP `<iframe style="position:fixed; inset:0">` avec `body { background: rgba(0,0,0,0.5) }` ou `#fff`),
  // l'enregistrer comme enceinte visuelle / scrim juste SOUS ses enfants pour calculer exactement l'occlusion de la page derrière !
  if (ctx.depth > 0 && ctx.hostFixedRootId > 0 && ctx.clipRect && docSurfaceBg[3] >= 0.15) {
    const cRect = ctx.clipRect;
    const cVp: Rect = [cRect[0] - scrollX, cRect[1] - scrollY, cRect[2], cRect[3]];
    const coversVp = intersectionArea(cVp, [0, 0, vw, vh]) / vpArea;
    const isScrim = coversVp >= 0.45 && docSurfaceBg[3] <= 0.92;
    const compSurf = compositeOver(docSurfaceBg, ctx.hostBg);
    const bSurf: BoiteVisuelle = {
      idx: boites.length,
      backendId: ctx.ownerBackendId,
      tag: 'IFRAME',
      docRect: cRect,
      vpRect: cVp,
      paintOrder: ctx.hostPaintOrder + 0.5 * poScale,
      zPlane: 0,
      fixedOrSticky: true,
      fixedRootId: ctx.hostFixedRootId,
      bg: compSurf,
      bgDelta: colorDelta(compSurf, ctx.hostBg),
      hasBorder: false,
      hasShadow: false,
      borderRadius: 0,
      scrollable: false,
      isScrim,
      ...(ctx.sessionId ? { frameSessionId: ctx.sessionId } : {}),
      atomes: [],
    };
    boites.push(bSurf);
    if (isScrim && (!state.scrim || bSurf.paintOrder > state.scrim.paintOrder)) state.scrim = bSurf;
  }

  // Texte agrégé d'un sous-arbre EN ORDRE DOM EXACT (nœuds #text et éléments inline entrelacés :
  // garantit qu'un `<p>Les <a>applications</a> couvrent…</p>` conserve l'ordre exact de lecture humaine !)
  const regularText = slots<string>();
  const interactiveText = slots<string>();
  // Détection d'ancêtre portant un `background-image` non uniforme (diffère vers la vérif pixels réels Couche 2 ;
  // un `linear-gradient` quasi-uniforme dont les stops sont à Δ < 0.12 est déjà résolu dans `effBg` en Couche 1 !)
  const isUniformGradient = (bi: string): boolean => {
    if (!bi || !bi.includes('gradient(') || bi.includes('url(')) return false;
    const stops = extractCssRgbaStops(bi);
    if (stops.length < 2) return false;
    const s0 = snapshotRgba(stops[0]);
    if (s0[3] < 0.7) return false;
    for (let si = 1; si < stops.length; si++) {
      const sc = snapshotRgba(stops[si]);
      if (sc[3] < 0.7 || colorDelta(s0, sc) >= 0.12) return false;
    }
    return true;
  };
  const bgImgAncMemo = slots<boolean>();
  const hasBgImageAncestor = (ni: number): boolean => {
    const c = bgImgAncMemo[ni];
    if (c !== undefined) return c;
    bgImgAncMemo[ni] = false;
    const bi = backgroundForContrast(ni);
    if (bi && bi !== 'none' && !isUniformGradient(bi)) { bgImgAncMemo[ni] = true; return true; }
    const p = parentOf(ni);
    const res = p >= 0 ? hasBgImageAncestor(p) : false;
    bgImgAncMemo[ni] = res;
    return res;
  };

  // Index des surfaces visibles en arrière-plan (média `IMG`/`VIDEO`/`CANVAS`/`SVG`, élément ou
  // pseudo-élément `::before`/`::after` portant un `background-image` non uniforme, ou bloc frère
  // opaque contrasté peint au-dessus de BODY) pour ne pas rejeter en Couche 1A un texte légitime
  // dans un header/hero transparent (ex. texte blanc sur photo hero `::before` ou bannière sombre) —
  // la Parité Perceptuelle Couche 1B (pixels RGB réels) reste souveraine pour tout texte visible !
  type BackdropSurface = {
    ni: number;
    rect: Rect;
    po: number;
    kind: 'media' | 'solid';
    bg?: Rgba;
  };
  const visibleBackdropSurfaces: BackdropSurface[] = [];
  for (let mi = 0; mi < nodeName.length; mi++) {
    if (nodeType[mi] !== 1) continue;
    const mr = niRect[mi];
    if (!mr || mr[2] < 48 || mr[3] < 48) continue;
    const md = styleAt(mi, 0);
    const mv = styleAt(mi, 1);
    if (md === 'none' || mv === 'hidden' || mv === 'collapse') continue;
    if (effOpacity(mi) < 0.15) continue;
    const mt = tagOf(mi);
    const po = niPaint[mi] ?? 0;
    const isMediaTag = mt === 'IMG' || mt === 'VIDEO' || mt === 'CANVAS' || mt === 'SVG';
    const bi = isMediaTag ? '' : backgroundForContrast(mi);
    const hasNonUniformBgImg = Boolean(bi && bi !== 'none' && !isUniformGradient(bi));
    if (isMediaTag || hasNonUniformBgImg) {
      visibleBackdropSurfaces.push({ ni: mi, rect: mr, po, kind: 'media' });
      continue;
    }
    if (mt !== 'HTML' && mt !== 'BODY' && po > bodyPo) {
      const ownBg = snapshotRgba(styleAt(mi, 11));
      if (ownBg[3] >= 0.45) {
        visibleBackdropSurfaces.push({ ni: mi, rect: mr, po, kind: 'solid', bg: ownBg });
      }
    }
  }
  // Plus proche ancêtre strict (sous BODY/HTML) possédant un fond opaque : aucune surface peinte
  // AVANT cet ancêtre ne peut transparaître derrière `ni` (ferme tout bypass via carte blanche sur photo).
  const opaqueAncPoMemo = slots<number>();
  const opaqueBgAncestorPo = (ni: number): number => {
    const cached = opaqueAncPoMemo[ni];
    if (cached !== undefined) return cached;
    opaqueAncPoMemo[ni] = -1;
    const p = parentOf(ni);
    if (p < 0) return -1;
    const pt = tagOf(p);
    if (pt === 'BODY' || pt === 'HTML') return -1;
    const pOwn = snapshotRgba(styleAt(p, 11));
    if (pOwn[3] >= 0.85) {
      const res = niPaint[p] ?? 0;
      opaqueAncPoMemo[ni] = res;
      return res;
    }
    const res = opaqueBgAncestorPo(p);
    opaqueAncPoMemo[ni] = res;
    return res;
  };
  const isStrictAncestor = (cand: number, node: number): boolean => {
    let cur = parentOf(node);
    for (let d = 0; cur >= 0 && d < 32; d++) {
      if (cur === cand) return true;
      cur = parentOf(cur);
    }
    return false;
  };
  const overlapsVisibleMediaBehind = (ni: number, rLocal: Rect | undefined, fgR: Rgba): boolean => {
    if (!rLocal || visibleBackdropSurfaces.length === 0) return false;
    const ownBg = snapshotRgba(styleAt(ni, 11));
    if (ownBg[3] >= 0.85) return false;
    const aArea = rectArea(rLocal);
    if (aArea <= 0) return false;
    const myPo = niPaint[ni] ?? 0;
    const minPo = opaqueBgAncestorPo(ni);
    for (let k = 0; k < visibleBackdropSurfaces.length; k++) {
      const m = visibleBackdropSurfaces[k];
      if (m.ni === ni || m.po > myPo || m.po < minPo) continue;
      if (intersectionArea(rLocal, m.rect) < aArea * 0.4) continue;
      if (m.kind === 'media') return true;
      if (m.bg && !isStrictAncestor(m.ni, ni)) {
        const compM = compositeOver(m.bg, pageBg);
        const fgOnM = compositeOver(fgR, compM);
        if (contrastRatio(fgOnM, compM) >= 1.8 && colorDelta(fgOnM, compM) >= 0.15) return true;
      }
    }
    return false;
  };

  // Propagation ancêtre des propriétés CSS non-héritées masquantes (`clip-path`, `clip`, `filter`, `transform`, `content-visibility`, `mask-image`)
  const ancHideMemo = slots<string | null>();
  const ancestorVisualHideReason = (ni: number): string | null => {
    const c = ancHideMemo[ni];
    if (c !== undefined) return c;
    ancHideMemo[ni] = null; // coupe-cycle
    let reason: string | null = null;
    if (styleAt(ni, 35) === 'hidden') reason = 'content_visibility_hidden';
    else if (isCssFilterHidden(styleAt(ni, 30))) reason = 'filter_hidden';
    else if (isCssClipHidden(styleAt(ni, 27), styleAt(ni, 28))) reason = 'clip_hidden';
    else if (isCssTransformHidden(styleAt(ni, 33))) reason = 'transform_hidden';
    else if (isCssMaskHidden(styleAt(ni, 34))) reason = 'mask_hidden';
    if (!reason) {
      const p = parentOf(ni);
      if (p >= 0 && tagOf(p) !== 'HTML') {
        reason = ancestorVisualHideReason(p);
      }
    }
    ancHideMemo[ni] = reason;
    return reason;
  };

  // Parité Perceptuelle Couche 1A : détecte si le texte d'un nœud est invisible à l'œil humain
  const computeHideReason = (ni: number): string | null => {
    const disp = styleAt(ni, 0);
    const vis = styleAt(ni, 1);
    if (disp === 'none' || vis === 'hidden' || vis === 'collapse') return 'css_hidden';
    const opLocal = effOpacity(ni);
    if (opLocal < 0.18) return 'low_opacity';
    const ancReason = ancestorVisualHideReason(ni);
    if (ancReason) return ancReason;
    const security = styleAt(ni, 46);
    if (security && security !== 'none' && (tagOf(ni) !== 'INPUT' || parseAttrs(ni).type !== 'password')) {
      return 'text_masked';
    }
    const rawFs = styleAt(ni, 6);
    if (rawFs) {
      const fs = pxNum(rawFs);
      if (fs < 6) return 'micro_font';
    }
    if (isTextIndentOffscreen(styleAt(ni, 29))) return 'text_indent_offscreen';
    const rLocal = niRect[ni];
    if (rLocal) {
      if (rLocal[0] + rLocal[2] <= -50 || rLocal[1] + rLocal[3] <= -50 || rLocal[0] >= Math.max(vw * 4, 4000)) {
        return 'offscreen_pos';
      }
      const oxL = styleAt(ni, 19);
      const oyL = styleAt(ni, 20);
      const isClipping = oxL === 'hidden' || oyL === 'hidden' || oxL === 'clip' || oyL === 'clip';
      if ((rLocal[2] <= 2 || rLocal[3] <= 2) && (isClipping || rLocal[2] <= 1 || rLocal[3] <= 1)) {
        return 'collapsed_box';
      }
    }
    const tLocal = tagOf(ni);
    const rawFill =
      tLocal === 'TEXT' || tLocal === 'TSPAN'
        ? styleAt(ni, 36) || styleAt(ni, 10)
        : styleAt(ni, 31) || styleAt(ni, 10);
    if (rawFill) {
      const fgR = snapshotColor(rawFill);
      if (fgR !== null) {
        if (fgR[3] < 0.20 || opLocal * fgR[3] < 0.20) return 'transparent_color';
        const bgC = effBg(ni);
        const blend = (styleAt(ni, 32) || '').trim().toLowerCase();
        if (blend && blend !== 'normal') {
          const bgLum = relativeLuminance(bgC);
          if ((blend === 'lighten' || blend === 'screen' || blend === 'color-dodge') && bgLum >= 0.9) {
            return 'blend_hidden';
          }
          if ((blend === 'darken' || blend === 'multiply' || blend === 'color-burn') && bgLum <= 0.05) {
            return 'blend_hidden';
          }
          if ((blend === 'difference' || blend === 'exclusion') && colorDelta(compositeOver(fgR, bgC), bgC) < 0.08) {
            return 'blend_hidden';
          }
        }
        if (!hasBgImageAncestor(ni)) {
          const fgC = compositeOver(fgR, bgC);
          if (contrastRatio(fgC, bgC) < 1.35 && colorDelta(fgC, bgC) < 0.08 && !overlapsVisibleMediaBehind(ni, rLocal, fgR)) {
            return 'low_contrast_css';
          }
        }
      }
    }
    return null;
  };

  // Both the element and each surrounding text aggregation request this
  // same CSS/geometry verdict. It is local to one immutable document snapshot.
  // Keep the contextual exceptions and the pixel audit outside the memo.
  const hideReasons = slots<string | null>();
  const perceptualHideReason = (ni: number): string | null => {
    const known = hideReasons[ni];
    if (known !== undefined) return known;
    return hideReasons[ni] = computeHideReason(ni);
  };

  return {
    state,
    docsArr,
    docIdx,
    strings,
    ctx,
    doc,
    docKey,
    strAt,
    frameId,
    frameScrollX,
    frameScrollY,
    poScale,
    nodes,
    layout,
    parentIndex,
    nodeType,
    nodeName,
    nodeValue,
    backendIds,
    attrsArr,
    clickableSet,
    hasLiveInputChecked,
    checkedSet,
    selectedSet,
    hasLiveSelection,
    textareaValues,
    inputValues,
    contentDocByNi,
    shadowTypeRaw,
    lNodeIndex,
    lStyles,
    lBounds,
    lText,
    lPaintOrders,
    stackingSet,
    getTextBoxes,
    slots,
    tagOf,
    parentOf,
    shadowOf,
    shadowScopeOf,
    childCounts,
    directTextByParent,
    niToBox,
    niRect,
    niFrags,
    niPaint,
    niLayoutText,
    niStack,
    hasRenderedElemDescendant,
    docDpr,
    styleAt,
    childrenByParent,
    orderedChildrenByParent,
    effOpacity,
    backgroundForContrast,
    effBg,
    fixedRootOf,
    pageBg,
    isUniformGradient,
    hasBgImageAncestor,
    opaqueBgAncestorPo,
    isStrictAncestor,
    overlapsVisibleMediaBehind,
    ancestorVisualHideReason,
    perceptualHideReason,
    parseAttrs,
    generatedText,
    regularText,
    interactiveText,
  };
}

export type DocBaseState = NonNullable<ReturnType<typeof initDocState>>;
