import {
  ariaLabelAttrs,
  rawHrefAttrs,
  rawHrefHashes,
  rawTextHashes,
  rowContexts,
  cssWords,
  domTexts,
  fieldLabels,
  inlineInLink,
  manualLinks,
  buttonGlyphs,
  checkTitles,
  choiceNames,
  controlGroups,
  defaultSubmitterIds,
  dimmedActions,
  foreignTextOverlapControls,
  formActionAttrs,
  guardNameHints,
  isolatedSprites,
  labelTargetIds,
  menuTriggers,
  paintClipVpRects,
  pendingButtonCaptions,
  pendingShadowLabels,
  pickerLabelBids,
  pickerOwners,
  remountAnchors,
  sensitiveEnter,
  sensitiveSubmissions,
  simpleLabelTargets,
  singleTextTool,
  symbolActions,
  tileCaptions,
  tileChecks,
  tileWrappers,
  toolbarGlyphs,
  unnamedGraphicControls,
  unrenderedFields,
} from "../control-identity";
import type { AtomeVisuel, ChampPhysique } from "../physics-types";
import {
  EDITORIAL_HEADING_TAGS,
  NATIVE_BTN_INPUT_TYPES,
  NATIVE_CHECK_TYPES,
  NATIVE_INPUT_TAGS,
  rectArea,
  rectContains,
} from "./css-optics";
import { clippedLinkMeta, type RawNodeInfo, type SharedExtractState } from "./raw-types";
import { calculerOcclusion2D, decomposerPlansZ, detecterPilulesFiltresActives } from "./z-occlusion";

export function selectAndBuildAtoms(state: SharedExtractState): ChampPhysique {
  const {
    t0,
    vw,
    vh,
    scrollX,
    scrollY,
    maxAtomes,
    vpArea,
    toolButtonId,
    boites,
    scrim,
    preCandidates,
    anchors,
    unrendered,
    simpleTargets,
    hasSticky,
    foreignNavigation,
    registerMainCaption,
    indexCardLinks,
    indexNavigation,
    docWidth,
    docHeight,
    rootPageBg: pageBg,
    nbDocuments,
    nbIframesSameOrigin,
    nbIframesCrossOrigin,
    security,
    opts,
  } = state;
  const vv = opts.visualViewport;
  const vvOx = vv && Number.isFinite(vv.offsetLeft) ? vv.offsetLeft : 0;
  const vvOy = vv && Number.isFinite(vv.offsetTop) ? vv.offsetTop : 0;
  const vvW = vv && Number.isFinite(vv.width) && vv.width > 0 ? vv.width : vw;
  const vvH = vv && Number.isFinite(vv.height) && vv.height > 0 ? vv.height : vh;
  const vvX1 = vvOx + vvW;
  const vvY1 = vvOy + vvH;

  // Déduplication des wrappers imbriqués de texte strictement identique au même endroit (±16 px)
  // (ex. Booking 4× « Petit-déjeuner compris » sur <div>/<label>/<span>) — garde le contrôle le plus natif et le plus serré,
  // sans jamais éliminer une <img> ou fusionner un <input type="checkbox"> avec un élément éloigné.
  const controlSpecRank = (r: RawNodeInfo): number => {
    if (r.tag === 'INPUT' || r.tag === 'SELECT' || r.tag === 'TEXTAREA') return 10;
    if (r.tag === 'BUTTON') return 9;
    if (r.tag === 'A' && r.href) return 8;
    if (r.tag === 'LABEL' && NATIVE_CHECK_TYPES.has(r.inputType)) return 7;
    if (r.isDropdown) return 7;
    if (/^(?:checkbox|radio|switch|combobox|button|link|tab|slider|option|menuitem|menuitemradio|menuitemcheckbox|treeitem)$/.test(r.roleAttr)) return 6;
    if (r.isClickable) return 4;
    return 1;
  };
  const atomCandidates: RawNodeInfo[] = [];
  // Keep the original reading order even for positioned cells. A match needs
  // either tops within 18 px or containment within 6 px. Prefix maxima let
  // us skip whole runs above the next row without assuming sorted geometry.
  type TextBucket = { indices: number[]; reach: number[] };
  const seenByNormText = new Map<string, TextBucket>();
  const reachOf = (r: RawNodeInfo) => r.docRect[1] + Math.max(18, r.docRect[3] + 6);
  for (const r of preCandidates) {
    if (r.tag === 'IMG' || (r.imgSrc && !r.text)) {
      atomCandidates.push(r);
      continue;
    }
    const normTxt = (r.text || r.nameHint).replace(/\s+/g, ' ').trim().toLowerCase();
    if (normTxt.length < 2) {
      atomCandidates.push(r);
      continue;
    }
    const bucket = seenByNormText.get(normTxt);
    let merged = false;
    if (bucket) {
      const { indices, reach } = bucket;
      const top = r.docRect[1];
      let first = 0;
      let end = indices.length;
      if (reach[end - 1] < top) first = end;
      while (first < end) {
        const mid = (first + end) >>> 1;
        if (reach[mid] < top) first = mid + 1;
        else end = mid;
      }
      for (let bi = first; bi < indices.length; bi++) {
        const outIdx = indices[bi];
        const prev = atomCandidates[outIdx];
        // A selected tile may itself become clickable. Retain the caption's
        // smaller box for its own pixel audit as well as the larger target.
        if (r.tileCaption && prev && r.parentIdx === prev.ni) continue;
        if (!prev || prev.tag === 'IMG' || prev.fixedRootId !== r.fixedRootId || prev.frameUid !== r.frameUid) continue;
        // Two adjacent cells can share a label and be less than 18 px apart.
        // Merging either the keys or their buttons would create false uniqueness.
        if (prev.tableCell?.cell !== r.tableCell?.cell) continue;
        if (r.tableCell && controlSpecRank(prev) >= 6 && controlSpecRank(r) >= 6) continue;
        // A help link inside a label is a separate action, even if its text
        // exactly matches both the parent label and the adjacent input.
        if ((r.tag === 'A' && prev.tag === 'LABEL' && r.parentIdx === prev.ni) ||
            (prev.tag === 'A' && r.externalLabelBids?.length) ||
            (r.tag === 'A' && prev.externalLabelBids?.length)) continue;
        // Never dedupe away a visible `<label>` / `aria-labelledby` source into the very control that
        // references it via `externalLabelBids` (e.g. Material-UI floating labels overlapping `<input>`),
        // so the label undergoes full zPlane/Layer 1B optical auditing and `world.labelOf()` surfaces it cleanly.
        if (
          (prev.externalLabelBids && prev.externalLabelBids.includes(r.bid)) ||
          (r.externalLabelBids && r.externalLabelBids.includes(prev.bid))
        ) {
          continue;
        }
        const nearXY = Math.abs(prev.docRect[0] - r.docRect[0]) <= 18 && Math.abs(prev.docRect[1] - r.docRect[1]) <= 18;
        const nested = rectContains(prev.docRect, r.docRect, 6) || rectContains(r.docRect, prev.docRect, 6);
        if (!nearXY && !nested) continue;
        // Deux wrappers du même texte superposés : garder le plus spécifique (ou le plus serré à spécificité égale)
        const rankPrev = controlSpecRank(prev);
        const rankCur = controlSpecRank(r);
        // A passive menu item can wrap a single scripted button with exactly
        // the same box. Keep the actual event target and its disabled state.
        // Do not discard a disabled wrapper or a separate menu action.
        const ownsMenuAction = rankCur === rankPrev && prev.roleAttr === 'menuitem' &&
          prev.childCount === 1 && !prev.hasListener && !prev.disabled &&
          r.parentIdx === prev.ni && r.roleAttr === 'button' && r.hasListener &&
          r.docRect.every((v, i) => v === prev.docRect[i]);
        const curWins = rankCur > rankPrev || ownsMenuAction ||
          (rankCur === rankPrev && rectArea(r.docRect) < rectArea(prev.docRect));
        if (curWins) {
          // Préserver les attributs utiles (checked, dropdown, rating, valeur) du perdant si le gagnant ne les a pas
          if (prev.isDropdown && !r.isDropdown) r.isDropdown = true;
          // The two texts are one: its words now belong to the box that stays.
          if (prev.ownWords) r.ownWords = true;
          if (prev.hasRatingCue && !r.hasRatingCue) r.hasRatingCue = true;
          if (prev.checked !== null && r.checked === null) r.checked = prev.checked;
          if (prev.valeur && !r.valeur) r.valeur = prev.valeur;
          atomCandidates[outIdx] = r;
          // A shorter replacement may leave a conservative upper bound.
          const next = reachOf(r);
          for (let j = bi; j < reach.length && reach[j] < next; j++) reach[j] = next;
        } else {
          if (r.isDropdown && !prev.isDropdown) prev.isDropdown = true;
          if (r.ownWords) prev.ownWords = true;
          if (r.hasRatingCue && !prev.hasRatingCue) prev.hasRatingCue = true;
          if (r.checked !== null && prev.checked === null) prev.checked = r.checked;
          if (r.valeur && !prev.valeur) prev.valeur = r.valeur;
        }
        merged = true;
        break;
      }
    }
    if (!merged) {
      const idxOut = atomCandidates.length;
      atomCandidates.push(r);
      if (bucket) {
        bucket.indices.push(idxOut);
        bucket.reach.push(Math.max(bucket.reach[bucket.reach.length - 1], reachOf(r)));
      } else {
        seenByNormText.set(normTxt, { indices: [idxOut], reach: [reachOf(r)] });
      }
    }
  }

  // Échantillonnage STRATIFIÉ PLEIN-DOCUMENT (Palier 2 — zéro « trou de serrure ») :
  // Plus aucun bandeau d'en-tête ou rail de 350 cases de filtres ne peut affamer la grille
  // centrale, les prix sous le pli, les photos produits ou la barre de pagination à y=5000 px !
  let selectedRaws = atomCandidates;
  let incompleteVisibleTable = false;
  let incompleteVisibleTables: Set<number> | undefined;
  let incompleteVisibleTableHeaders: Set<number> | undefined;
  if (atomCandidates.length > maxAtomes) {
    const PRICE_CUR_RE = /(?:€|\$|£|¥|\bCHF\b|\bEUR\b|\bUSD\b)/;
    const COUNTER_RE = /\b\d[\d\s\u00a0.,]*\s*(?:results?|r[ée]sultats?|products?|produits?|items?|annonces?|offres?|articles?|[ée]tablissements?|h[ôo]tels?|logements?|livres?|books?)\b/i;
    const PAG_HREF_RE = /(?:[?&](?:page|p|pg|offset|start|paged)=\d+|\/(?:page|pages|seite|pagina)[/_-]\d+)/i;
    const PAG_TEXT_RE = /^(?:suivant|pr[ée]c[ée]dent|next|previous|page\s+\d+|afficher\s+plus|voir\s+plus|load\s+more|show\s+more|\d{1,3})$/i;
    const HEADER_CUTOFF = Math.min(180, vh * 0.25);

    const isFormOrFilter = (r: RawNodeInfo): boolean =>
      NATIVE_INPUT_TAGS.has(r.tag) ||
      r.tag === 'SELECT' ||
      r.isDropdown ||
      r.isToggle ||
      (r.frameDepth > 0 && (r.tag === 'BUTTON' || r.tag === 'A' || r.isClickable)) ||
      (r.tag === 'LABEL' && NATIVE_CHECK_TYPES.has(r.inputType)) ||
      /^(?:checkbox|radio|switch|slider|combobox)$/i.test(r.roleAttr);

    const isOverlayOrAlert = (r: RawNodeInfo): boolean =>
      (r.fixedOrSticky && rectArea(r.docRect) < vpArea * 0.85) ||
      r.roleAttr === 'dialog' ||
      r.roleAttr === 'alertdialog' ||
      r.roleAttr === 'alert' ||
      r.optique.redSalience >= 0.45;

    const isPaginationOrCta = (r: RawNodeInfo): boolean => {
      if (!r.isClickable) return false;
      const t = (r.text || r.nameHint).trim();
      if (r.href && PAG_HREF_RE.test(r.href)) return true;
      if (r.docRect[1] >= HEADER_CUTOFF && t.length > 0 && t.length <= 32 && PAG_TEXT_RE.test(t)) return true;
      if ((r.tag === 'BUTTON' || r.roleAttr === 'button') && (r.optique.isSolidFill || r.isDropdown) && t.length > 0 && t.length <= 42) return true;
      return false;
    };

    const isKeyMedia = (r: RawNodeInfo): boolean =>
      Boolean(r.imgSrc) && (r.mediaKind === 'hero' || r.mediaKind === 'photo') && r.docRect[2] >= 60 && r.docRect[3] >= 60;

    const scoreBase = (r: RawNodeInfo): number => {
      let sc = 0;
      const t = (r.text || r.nameHint).trim();
      const visRect = r.paintClipVpRect ?? r.vpRect;
      const inVp =
        !r.scrollClippedOut &&
        visRect[1] + visRect[3] > vvOy &&
        visRect[1] < vvY1 &&
        visRect[0] + visRect[2] > vvOx &&
        visRect[0] < vvX1;
      if (inVp) sc += 1.5;
      if (r.isClickable) sc += 2.0;
      if (r.frameDepth > 0 && (r.isClickable || r.editable || NATIVE_INPUT_TAGS.has(r.tag) || r.tag === 'SELECT')) sc += 4.0;
      if (r.isDropdown) sc += 3.5;
      if (r.isToggle) sc += 2.4;
      if (r.editable || r.tag === 'INPUT' || r.tag === 'SELECT' || r.tag === 'TEXTAREA') sc += 3.0;
      if (r.optique.fontSize >= 17 || r.optique.fontWeight >= 600) sc += 1.8;
      if (r.optique.redSalience > 0.4 || r.optique.isSolidFill) sc += 1.8;
      if (t && PRICE_CUR_RE.test(t) && t.length <= 64) sc += 4.2;
      if (t && COUNTER_RE.test(t) && t.length <= 80) sc += 4.5;
      if (r.tag === 'H1' || r.tag === 'H2' || r.tag === 'H3') sc += 3.2;
      if (r.mediaKind === 'hero') sc += 4.0;
      else if (r.mediaKind === 'photo') sc += 2.6 + Math.min(1.5, Math.sqrt(rectArea(r.docRect)) / 220);
      // Légère prime à la scène principale centrale (évite que le rail gauche écrase les cartes)
      if (r.docRect[0] >= vw * 0.16 || r.docRect[2] >= vw * 0.45) sc += 1.2;
      return sc;
    };

    const picked = new Set<RawNodeInfo>();
    const takeFrom = (pool: RawNodeInfo[], limit: number) => {
      if (limit <= 0 || !pool.length || picked.size >= maxAtomes) return;
      // Most cells in a column tie. Rank the distinct scores, keeping source
      // order within each tie exactly as a stable descending sort would.
      const byScore = new Map<number, RawNodeInfo[]>();
      for (const r of pool) {
        if (picked.has(r)) continue;
        if (Number.isNaN(r.selectionScore)) r.selectionScore = scoreBase(r);
        const group = byScore.get(r.selectionScore);
        if (group) group.push(r);
        else byScore.set(r.selectionScore, [r]);
      }
      const stop = Math.min(maxAtomes, picked.size + limit);
      for (const score of [...byScore.keys()].sort((a, b) => b - a)) {
        for (const r of byScore.get(score)!) {
          picked.add(r);
          if (picked.size >= stop) return;
        }
      }
    };

    const span = Math.max(docHeight, vh, 1);
    const takeBands = (pool: RawNodeInfo[], limit: number, count: number, extra: number) => {
      const bands = Array.from({ length: count }, (): RawNodeInfo[] => []);
      const ends = bands.map((_, b) => ((b + 1) * span) / count);
      // Exact half-open boundaries. Multiplying y by count and flooring
      // would move some fractional layout coordinates into a different band.
      for (const r of pool) {
        const y = r.docRect[1];
        if (!(y >= 0 && y <= ends[count - 1] + extra)) continue;
        let b = 0;
        while (b < count - 1 && y >= ends[b]) b++;
        bands[b].push(r);
      }
      const perBand = Math.max(1, Math.floor(limit / count));
      for (const band of bands) takeFrom(band, perBand);
    };
    const takeStratum = (pool: RawNodeInfo[], limit: number) => {
      if (pool.length > limit) return takeBands(pool, limit, 4, 100);
      for (const r of pool) if (picked.size < maxAtomes) picked.add(r);
    };

    // Strate 1 : Calques flottants / modales / alertes (jusqu'à 13 %)
    takeFrom(atomCandidates.filter(isOverlayOrAlert), Math.round(maxAtomes * 0.13));
    // Reserve 35% for the viewport. Prefer the remaining visible cells to
    // offscreen rows and report any omissions before resolving exact records.
    {
      const inVpNow = atomCandidates.filter((r) => {
        if (picked.has(r) || r.scrollClippedOut) return false;
        const vr = r.paintClipVpRect ?? r.vpRect;
        return vr[1] + vr[3] > vvOy && vr[1] < vvY1 && vr[0] + vr[2] > vvOx && vr[0] < vvX1;
      });
      takeFrom(inVpNow, Math.round(maxAtomes * 0.35));
      const cells = inVpNow.filter(r => r.tableCell && !r.frameDepth && !picked.has(r));
      if (cells.length) {
        if (cells.length > maxAtomes - picked.size) {
          // Group unpicked visible cells by table ID so small visible tables can still be completed
          // without starving downstream strata (headings/pagination/media), while oversized tables
          // stay recorded per-table in `incompleteVisibleTables` (plus backward-compatible boolean).
          const byTable = new Map<number, RawNodeInfo[]>();
          for (const c of cells) {
            const tid = c.tableCell!.table;
            let list = byTable.get(tid);
            if (!list) {
              list = [];
              byTable.set(tid, list);
            }
            list.push(c);
          }
          const reserveForDownstream = Math.round(maxAtomes * 0.35);
          const sortedTables = [...byTable.entries()].sort((a, b) => a[1].length - b[1].length);
          for (const [tid, list] of sortedTables) {
            const avail = maxAtomes - reserveForDownstream - picked.size;
            if (list.length <= avail) {
              takeFrom(list, list.length);
            } else {
              incompleteVisibleTable = true;
              (incompleteVisibleTables ??= new Set<number>()).add(tid);
              if (list.some((c) => c.tableCell!.columnHeader)) {
                (incompleteVisibleTableHeaders ??= new Set<number>()).add(tid);
              }
            }
          }
        } else {
          // If a complete view is impossible keep the normal stratified sample
          // for navigation, including headings and out-of-view controls.
          takeFrom(cells, cells.length);
        }
      }
    }
    // Strate 2 : Pagination, CTA solides & dropdowns sur TOUT le document (jusqu'à 10 %)
    takeFrom(atomCandidates.filter(isPaginationOrCta), Math.round(maxAtomes * 0.10));
    // Strate 2B : Vraies photos & visuels hero stratifiés sur tout le document (jusqu'à 10 % — garantit les images de cartes/articles)
    {
      const mediaLimit = Math.round(maxAtomes * 0.10);
      const medias = atomCandidates.filter((r) => !picked.has(r) && isKeyMedia(r));
      takeStratum(medias, mediaLimit);
    }
    // Strate 2C : Blocs de prose éditoriale & Titres H1–H6 stratifiés sur le document (jusqu'à 12 % — garantit la densité d'article même avec 15 liens/paragraphe !)
    {
      const proseLimit = Math.round(maxAtomes * 0.12);
      const proses = atomCandidates.filter((r) => !picked.has(r) && (r.isProseBlock || EDITORIAL_HEADING_TAGS.has(r.tag)));
      takeStratum(proses, proseLimit);
    }
    // Strate 3 : Bandeau d'en-tête / recherche plafonné pour éviter le spam méga-menu (jusqu'à 10 %)
    takeFrom(atomCandidates.filter((r) => r.docRect[1] < HEADER_CUTOFF), Math.round(maxAtomes * 0.10));
    // Strate 4 : Contrôles natifs de formulaires, listes déroulantes & filtres sur tout le document, plafonné (jusqu'à 17 %)
    // On stratifie verticalement aussi les filtres pour garder le haut ET le bas d'une longue colonne filtres.
    {
      const formLimit = Math.round(maxAtomes * 0.17);
      const forms = atomCandidates.filter((r) => !picked.has(r) && isFormOrFilter(r));
      takeStratum(forms, formLimit);
    }
    // Strate 5 : Contenu & cartes de la scène principale stratifiés sur TOUTES les bandes verticales (0..docHeight)
    const remainingBudget = maxAtomes - picked.size;
    if (remainingBudget > 0) {
      const rest = atomCandidates.filter((r) => !picked.has(r));
      const nBands = Math.min(8, Math.max(2, Math.ceil(span / Math.max(vh, 650))));
      takeBands(rest, remainingBudget, nBands, 200);
      // Redistribuer tout reliquat vers les meilleurs candidats restants du document entier
      if (picked.size < maxAtomes) {
        takeFrom(rest, maxAtomes - picked.size);
      }
    }

    selectedRaws = [...picked].sort((a, b) => (a.docRect[1] - b.docRect[1]) || (a.docRect[0] - b.docRect[0]));
  }

  // ── Construction des AtomeVisuel ──
  const atomes: AtomeVisuel[] = selectedRaws.map((r, idx) => {
    const vpTest = r.paintClipVpRect ?? r.vpRect;
    const inViewport =
      !r.scrollClippedOut &&
      vpTest[2] >= 2 &&
      vpTest[3] >= 2 &&
      vpTest[0] + vpTest[2] > vvOx &&
      vpTest[1] + vpTest[3] > vvOy &&
      vpTest[0] < vvX1 &&
      vpTest[1] < vvY1;
    const offscreenBelow = !inViewport && !r.scrollClippedOut && r.vpRect[1] >= vvY1;
    const atom: AtomeVisuel = {
      idx,
      backendId: r.bid,
      tag: r.tag,
      inputType: r.inputType,
      roleAttr: r.roleAttr,
      texte: r.buttonGlyph || r.toolbarGlyph ? '' : (r.text || r.nameHint).trim().slice(0, 2400),
      ...(r.externalErrorBids ? { externalErrorBids: r.externalErrorBids } : {}),
      ...(r.externalLabelBids && !r.text ? { externalLabelBids: r.externalLabelBids } : {}),
      ...(!r.text && r.nameHint ? { ariaLabelOnly: true } : {}),
      valeur: r.inputType === 'password' && r.valeur ? '•••' : r.valeur,
      placeholder: r.placeholder,
      href: r.href,
      ...(r.imgSrc ? { imgSrc: r.imgSrc } : {}),
      ...(r.hasBgImage ? { hasBgImage: true } : {}),
      ...(r.mediaKind ? { mediaKind: r.mediaKind } : {}),
      ...(r.hasPopup ? { hasPopup: r.hasPopup } : {}),
      ...(r.isDropdown ? { isDropdown: true } : {}),
      ...(r.isInlineProseLink ? { isInlineProseLink: true } : {}),
      ...(r.isToggle ? { isToggle: true } : {}),
      ...(r.isTab ? { isTab: true } : {}),
      ...(r.isImgLinkOnly ? { isImgLinkOnly: true } : {}),
      ...(r.isProseBlock ? { isProseBlock: true } : {}),
      ...(r.ownWords ? { ownWords: true } : {}),
      ...(r.proseParentBid > 0 ? { proseParentBid: r.proseParentBid } : {}),
      ...(r.parentTextRatio < 1 ? { parentTextRatio: r.parentTextRatio } : {}),
      ...(r.childLinkCount > 0 ? { childLinkCount: r.childLinkCount } : {}),
      ...(r.hasChevronCue ? { hasChevronCue: true } : {}),
      ...(r.hasRatingCue ? { hasRatingCue: true } : {}),
      ...(r.isBreadcrumb ? { isBreadcrumb: true } : {}),
      ...(r.isMainContent ? { isMainContent: true } : {}),
      ...(r.isClipped ? { isClipped: true } : {}),
      ...(r.scrollClippedOut ? { scrollClippedOut: true } : {}),
      clickPoint: r.clickPoint,
      docRect: r.docRect,
      vpRect: r.vpRect,
      paintOrder: r.paintOrder,
      zPlane: 0,
      fixedOrSticky: r.fixedOrSticky,
      fixedRootId: r.fixedRootId,
      inViewport,
      offscreenBelow,
      occludedRatio: 0,
      occluded: false,
      occludedBy: 0,
      occludesOthers: false,
      // Public atoms are independently mutable, including all three colors.
      optique: { ...r.optique, fg: [...r.optique.fg], bg: [...r.optique.bg], fgRaw: [...r.optique.fgRaw] },
      cursorPointer: r.cursorPointer,
      isClickable: r.isClickable,
      hasListener: r.hasListener,
      ...(r.pointerNone ? { pointerNone: true } : {}),
      isNativeInput: NATIVE_INPUT_TAGS.has(r.tag) && !NATIVE_CHECK_TYPES.has(r.inputType) && !NATIVE_BTN_INPUT_TYPES.has(r.inputType),
      isNativeButton: r.tag === 'BUTTON' || (r.tag === 'INPUT' && NATIVE_BTN_INPUT_TYPES.has(r.inputType)),
      isNativeLink: r.tag === 'A' && Boolean(r.href || r.isClickable),
      isNativeSelect: r.tag === 'SELECT',
      isNativeCheckRadio: (r.tag === 'INPUT' || r.tag === 'LABEL') && NATIVE_CHECK_TYPES.has(r.inputType) && !r.isDropdown,
      isEditable: r.editable || (NATIVE_INPUT_TAGS.has(r.tag) && !NATIVE_CHECK_TYPES.has(r.inputType) && !NATIVE_BTN_INPUT_TYPES.has(r.inputType) && r.inputType !== 'hidden'),
      checked: r.isDropdown || r.indeterminate ? null : r.checked,
      ...(r.indeterminate ? { indeterminate: true } : {}),
      selected: r.selected,
      disabled: r.disabled,
      expanded: r.expanded,
      required: r.required,
      invalid: r.invalid,
      ...(r.invalidExplicit !== undefined ? { invalidExplicit: r.invalidExplicit } : {}),
      boiteParente: -1,
      childCount: r.childCount,
      displayId: 0,
      ...(r.frameDepth > 0
        ? {
            frameDepth: r.frameDepth,
            ...(r.frameId ? { frameId: r.frameId } : {}),
            ...(r.frameSessionId ? { frameSessionId: r.frameSessionId } : {}),
            frameOrigin: r.frameOrigin === 'cross-origin' ? 'cross-origin' : 'same-origin',
            ...(r.frameOwnerBackendId > 0 ? { frameOwnerBackendId: r.frameOwnerBackendId } : {}),
            frameOffset: [r.frameOriginX, r.frameOriginY] as [number, number],
          }
        : {}),
      ...(r.inShadowDom ? { inShadowDom: r.inShadowDom } : {}),
      ...(r.tableCell ? { tableCell: r.tableCell } : {}),
      ...(r.preBlockId ? { preBlockId: r.preBlockId } : {}),
      ...(r.preLineId ? { preLineId: r.preLineId } : {}),
      ...(r.inForm ? { inForm: true } : {}),
      ...(r.isSubmitButton ? { isSubmitButton: true } : {}),
      ...(r.domName ? { domName: r.domName } : {}),
      ...(r.idAttr ? { domId: r.idAttr.trim().slice(0, 80) } : {}),
      ...(r.forAttr ? { forAttr: r.forAttr.trim().slice(0, 80) } : {}),
      ...(r.testId ? { testId: r.testId } : {}),
      ...(r.autocomplete ? { autocomplete: r.autocomplete } : {}),
      ...(r.textMasked ? { textMasked: true } : {}),
      ...(r.inputMode ? { inputMode: r.inputMode } : {}),
      ...(r.minAttr ? { minAttr: r.minAttr } : {}),
      ...(r.maxAttr ? { maxAttr: r.maxAttr } : {}),
      ...(r.numberList ? { numberList: true } : {}),
      ...(r.stepAttr ? { stepAttr: r.stepAttr } : {}),
      ...(r.ariaValuetext ? { ariaValuetext: r.ariaValuetext } : {}),
      ...(r.ariaValuenow ? { ariaValuenow: r.ariaValuenow } : {}),
      ...(r.ariaPressed !== undefined ? { ariaPressed: r.ariaPressed } : {}),
    };
    const anchor = r.frameDepth === 0 && anchors.get(r.bid);
    if (anchor) remountAnchors.set(atom, anchor);
    if (r.sensitiveSubmission) sensitiveSubmissions.set(atom, r.sensitiveSubmission);
    if (r.sensitiveEnter) sensitiveEnter.set(atom, r.sensitiveEnter);
    if (r.defaultSubmitterId) defaultSubmitterIds.set(atom, r.defaultSubmitterId);
    if (r.labelTargetBackendId) labelTargetIds.set(atom, r.labelTargetBackendId);
    if (r.paintClipVpRect) paintClipVpRects.set(atom, r.paintClipVpRect);
    if (r.guardNameHints?.length) guardNameHints.set(atom, r.guardNameHints);
    if (r.formActionAttr !== undefined) formActionAttrs.set(atom, r.formActionAttr);
    if (r.ariaLabelAttr !== undefined) ariaLabelAttrs.set(atom, r.ariaLabelAttr);
    if (r.rawHrefAttr !== undefined) rawHrefAttrs.set(atom, r.rawHrefAttr);
    if (r.rawHrefHash !== undefined) rawHrefHashes.set(atom, r.rawHrefHash);
    if (r.rawTextHash !== undefined) rawTextHashes.set(atom, r.rawTextHash);
    if (r.rowContext) rowContexts.set(atom, r.rowContext);
    if (r.domText) domTexts.set(atom, r.domText);
    if (r.cssWords?.length) cssWords.set(atom, r.cssWords);
    if (r.fieldLabel) fieldLabels.set(atom, r.fieldLabel);
    if (r.manualLink) manualLinks.add(atom);
    if (r.inlineInLink) inlineInLink.add(atom);
    if (r.group) controlGroups.set(atom, r.group);
    if (atom.isNativeCheckRadio && r.choiceName && (atom.inputType === 'radio'
        ? /^[a-zA-Z_][a-zA-Z_.-]{0,62}$/.test(r.choiceName)
        : /^[a-zA-Z_][a-zA-Z_.-]{0,45}\[\d{1,15}\]$/.test(r.choiceName)))
      choiceNames.set(atom, r.choiceName);
    if (r.menuTrigger) menuTriggers.add(atom);
    if (r.frameDepth === 0 && simpleTargets.has(r.bid)) simpleLabelTargets.add(atom);
    if (r.clippedLinkBox) clippedLinkMeta.set(atom, { clipBox: r.clippedLinkBox });
    if (r.pendingLabels) pendingShadowLabels.set(atom, r.pendingLabels);
    if (r.pickerLabels) pickerLabelBids.set(atom, r.pickerLabels);
    if (r.pickerOwner) pickerOwners.set(atom, r.pickerOwner);
    if (r.graphicOnly) unnamedGraphicControls.add(atom);
    if (r.isolatedSprite) isolatedSprites.add(atom);
    if (r.foreignTextOverlap) foreignTextOverlapControls.add(atom);
    if (r.buttonGlyph) buttonGlyphs.set(atom, r.buttonGlyph);
    if (r.toolbarGlyph) toolbarGlyphs.set(atom, r.toolbarGlyph);
    if (r.symbolAction) symbolActions.add(atom);
    if (r.dimmedAction) dimmedActions.add(atom);
    if (r.tileCaption) {
      tileCaptions.add(atom);
      if (r.tileWrapper) tileWrappers.set(atom, r.tileWrapper);
    }
    if (r.tileCheck !== undefined) tileChecks.set(atom, r.tileCheck);
    if (r.buttonCaption && !atom.texte && !atom.externalLabelBids?.length) {
      pendingButtonCaptions.set(atom, r.buttonCaption);
      atom.opticallyInvisible = true;
    }
    if (r.checkTitle !== undefined) {
      checkTitles.set(atom, r.checkTitle);
      atom.opticallyInvisible = true;
    }
    if (inViewport && r.frameDepth === 0 && r.text && !r.pickerOwner) {
      registerMainCaption?.(atom, r.ni);
    }
    return atom;
  });

  indexCardLinks?.(atomes, selectedRaws);
  // ── Décomposition en Plans Z réels (Plan 0 = scène, Plan 1 = modale/bandeau/tiroir, Plan 2 = popover/menu) ──
  decomposerPlansZ(atomes, boites, scrim, vw, vh);
  indexNavigation?.(atomes, selectedRaws);
  if (toolButtonId > 0) {
    const btn = atomes.find(a => a.backendId === toolButtonId && a.tag === 'BUTTON' && !a.frameDepth);
    if (btn) singleTextTool.add(btn);
  }

  // Index des atomes `pointer-events: none` pour éviter qu'une image décorative transparente n'occlut la page
  const pointerNoneAtomIdx = new Set<number>();
  for (let i = 0; i < selectedRaws.length; i++) {
    if (selectedRaws[i].pointerNone) pointerNoneAtomIdx.add(i);
  }

  // ── Occlusion 2D en masse par Paint Order exact (O(N · K_occluders)) ──
  calculerOcclusion2D(atomes, boites, scrim, security, pointerNoneAtomIdx);

  // ── Rattachement de chaque atome à son enceinte visuelle la plus serrée (même plan Z) ──
  // Tri des boîtes par surface croissante : la première qui contient l'atome est la plus serrée.
  const boitesParAire = [...boites].filter((b) => !b.isScrim).sort((a, b) => rectArea(a.docRect) - rectArea(b.docRect));
  for (const a of atomes) {
    const minArea = rectArea(a.docRect) * 1.05;
    // Equal-sized siblings cannot enclose this atom. In large grids they
    // can account for almost the entire sorted list.
    let lo = 0;
    let hi = boitesParAire.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rectArea(boitesParAire[mid].docRect) <= minArea) lo = mid + 1;
      else hi = mid;
    }
    for (let j = lo; j < boitesParAire.length; j++) {
      const b = boitesParAire[j];
      if (b.zPlane !== a.zPlane) continue;
      if ((b.frameSessionId ?? '') !== (a.frameSessionId ?? '')) continue;
      if (rectContains(b.docRect, a.docRect, 4)) {
        if (hasSticky && !a.frameDepth && a.inViewport && !a.occluded && a.paintOrder > b.paintOrder &&
            foreignNavigation?.(selectedRaws[a.idx].ni, b.backendId)) continue;
        a.boiteParente = b.idx;
        b.atomes.push(a.idx);
        break;
      }
    }
  }

  // ── Détection Gestalt des pilules/filtres actifs purement visuels (sans aria-pressed/data-state) ──
  detecterPilulesFiltresActives(atomes);

  const plansSet = new Set<number>([0]);
  let nbAtomesIframe = 0;
  let nbAtomesShadowOpen = 0;
  let nbAtomesShadowClosed = 0;
  for (const a of atomes) {
    plansSet.add(a.zPlane);
    if ((a.frameDepth ?? 0) > 0) nbAtomesIframe++;
    if (a.inShadowDom === 'open') nbAtomesShadowOpen++;
    else if (a.inShadowDom === 'closed') nbAtomesShadowClosed++;
  }
  const plansZ = [...plansSet].sort((a, b) => b - a);

  const champ: ChampPhysique = {
    vw,
    vh,
    ...(vv ? { visualViewport: vv } : {}),
    scrollX,
    scrollY,
    docWidth,
    docHeight,
    pageBg,
    atomes,
    ...(incompleteVisibleTable ? { incompleteVisibleTable: true } : {}),
    ...(incompleteVisibleTables && incompleteVisibleTables.size > 0 ? { incompleteVisibleTables } : {}),
    ...(incompleteVisibleTableHeaders && incompleteVisibleTableHeaders.size > 0 ? { incompleteVisibleTableHeaders } : {}),
    boites,
    scrim,
    plansZ,
    framesStats: {
      nbDocuments,
      nbIframesSameOrigin,
      nbIframesCrossOrigin,
      nbAtomesIframe,
      nbAtomesShadowOpen,
      nbAtomesShadowClosed,
    },
    security,
    dureeMs: Date.now() - t0,
  };
  if (unrendered.size) unrenderedFields.set(champ, unrendered);
  return champ;
}
