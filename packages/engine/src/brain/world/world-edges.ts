import {
  foldedLabels,
  pickerLabelBids,
  separateCards,
  tileChecks,
  toolbarGlyphs,
} from "../../retina/control-identity";
import { modalScope } from "../../retina/modal-scope";
import { sanitizePerceptualText, type AtomeVisuel } from "../../retina/physics-types";
import type { RetinaFrame } from "../../retina/capture-probes";
import type { LiveDomPageProbeLite } from "../../retina/live-probe";
import { probeCandidate, type alignProbes } from "../probe-alignment";
import { evaluateCausalGuard } from "../cyclade1/similarity-guard";
import type { Cyclade1Perception, GuardEdgeIndex } from "../cyclade1-types";
import {
  isAuditedVisibleSource,
  isControlValueOpticallyVisible,
  isFormTargetAtom,
  pushUnique,
  rectOverlaps,
} from "../node-predicates";
import type { CycladeEdgeGraph, CycladeNode } from "../world-types";

export interface WorldEdgesAndLabelsResult {
  edges: CycladeEdgeGraph;
  hasScrim: boolean;
  blockingOverlay: boolean;
  occludedByZ1Count: number;
  labelOf: (idx: number) => string;
}

export function buildWorldEdgesAndLabels(params: {
  retina: RetinaFrame;
  perc: Cyclade1Perception;
  nodes: CycladeNode[];
  n: number;
  visibleDialogZ1: boolean;
  alignedProbes: ReturnType<typeof alignProbes>;
  guardEdgeIndex: GuardEdgeIndex;
  domInvalidByAtom: Map<number, boolean>;
}): WorldEdgesAndLabelsResult {
  const { retina, perc, nodes, n, visibleDialogZ1, alignedProbes, guardEdgeIndex, domInvalidByAtom } = params;

  // Indexer les 10 types d'arêtes dirigées `edge10[0..9]` + liaisons physiques W3C
  const edges: CycladeEdgeGraph = {
    labeledBy: new Map(),
    errorsOf: new Map(),
    headedBy: new Map(),
    valueOf: new Map(),
    sameEntity: new Map(),
    mediaOf: new Map(),
    textOfSection: new Map(),
    enables: new Map(),
    unlockedBy: new Map(),
    reveals: new Map(),
    controls: new Map(),
  };


  const w3cLabeledBy = new Map<number, number[]>();

  // 1. Exact W3C `<label for>` / `aria-labelledby` sources (`externalLabelBids` + liveProbe pairs)
  //    MUST take precedence over heuristic spatial Gestalt liaisons so a `<label>` from a row above
  //    never overrides an input's explicit `<label for="id">` (e.g. Material-UI floating labels).
  const nodeIdxByFrameBid = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const at = nodes[i].atom;
    if (at.backendId > 0) nodeIdxByFrameBid.set(`${at.frameSessionId || ''}:${at.backendId}`, i);
  }
  for (let i = 0; i < n; i++) {
    const da = nodes[i].atom;
    if (nodes[i].guard.isInvalid && da.externalErrorBids) {
      for (const bid of da.externalErrorBids) {
        const s = nodeIdxByFrameBid.get(`${da.frameSessionId || ''}:${bid}`);
        if (s === undefined || s === i || nodes[s].interactive) continue;
        const src = nodes[s].atom;
        if (src.frameId !== da.frameId || !isAuditedVisibleSource(src, da) ||
            src.ariaLabelOnly || !src.texte.trim() || src.tag.startsWith('::')) continue;
        pushUnique(edges.errorsOf, i, s);
      }
    }
    if (!da.externalLabelBids || da.externalLabelBids.length === 0) continue;
    const fSid = da.frameSessionId || '';
    for (const bid of da.externalLabelBids) {
      const s = nodeIdxByFrameBid.get(`${fSid}:${bid}`);
      if (s === undefined || s === i) continue;
      if (!isAuditedVisibleSource(nodes[s].atom, da)) continue;
      pushUnique(w3cLabeledBy, i, s);
      pushUnique(edges.labeledBy, i, s);
    }
  }

  // Fusionner également les paires W3C `<label for>` / `aria-labelledby` live (Shadow DOM / Angular Material)
  // issues de `liveProbe`/`oopifProbes`, strictement filtrées par `isAuditedVisibleSource` (zéro fuite Anti-IPI).
  const syncLiveProbeLabelPairs = (
    probe: LiveDomPageProbeLite | null | undefined,
    sessionFilter: string | null,
  ) => {
    if (!probe || !probe.labelPairs || probe.labelPairs.length === 0) return;
    const needed = new Set<number>();
    for (const [sk, dk] of probe.labelPairs) { needed.add(sk); needed.add(dk); }
    const keyToAtom = new Map<number, number>();
    const oopifBase = sessionFilter !== null ? alignedProbes.oopifBases.get(sessionFilter) : undefined;
    for (const el of probe.elements) {
      if (!needed.has(el.idxKey)) continue;
      const match = probeCandidate(retina.champ, el, sessionFilter, 0.3, oopifBase);
      if (match && match.index < n) keyToAtom.set(el.idxKey, match.index);
    }
    for (const [sk, dk] of probe.labelPairs) {
      const s = keyToAtom.get(sk);
      const d = keyToAtom.get(dk);
      if (s === undefined || d === undefined || s === d) continue;
      if (!isAuditedVisibleSource(nodes[s].atom, nodes[d].atom)) continue;
      pushUnique(w3cLabeledBy, d, s);
      pushUnique(edges.labeledBy, d, s);
    }
  };
  syncLiveProbeLabelPairs(retina.liveProbe, null);
  if (retina.oopifProbes) {
    for (const [sid, oProbe] of retina.oopifProbes.entries()) syncLiveProbeLabelPairs(oProbe, sid);
  }

  // A wrapping <label> can sit right next to an unrelated input (e.g. theme and search).
  // Keep the real DOM associations separate from all geometry and inference.
  const boundLabels = new Set<number>();
  for (const sources of w3cLabeledBy.values()) {
    for (const src of sources) if (nodes[src].atom.tag === 'LABEL') boundLabels.add(src);
  }
  const canInferLabel = (src: number, dst: number, labelProb?: number): boolean => {
    const a = nodes[src].atom, b = nodes[dst].atom;
    if (foldedLabels.has(b) || tileChecks.has(b) || toolbarGlyphs.has(b) || w3cLabeledBy.has(dst) || boundLabels.has(src)) return false;
    if (a.frameId !== b.frameId || a.frameSessionId !== b.frameSessionId || a.zPlane !== b.zPlane) return false;
    if (a.ariaLabelOnly || a.tag.startsWith('::')) return false;
    // Cells of one row stacked on a narrow screen: "Price 12,50" stands above the quantity and does not name it.
    if (a.tableCell && b.tableCell && a.tableCell.row === b.tableCell.row && a.tableCell.cell !== b.tableCell.cell &&
        (a.docRect[1] + a.docRect[3] <= b.docRect[1] || b.docRect[1] + b.docRect[3] <= a.docRect[1])) return false;
    if (a.tag === 'LABEL') return !a.forAttr || a.forAttr === b.domId;
    if (/^H[1-6]$/.test(a.tag) || a.isNativeInput || a.isNativeButton || a.isNativeSelect || a.isNativeLink) return false;
    // A card or list item above a search bar is content, even when its left edge lines up.
    if (/^(LI|ARTICLE|TR)$/.test(a.tag) && nodes[src].role40 !== 'FIELD_LABEL') return false;
    if (a.tag === 'P') {
      const sRole = nodes[src].role40;
      const txt = a.texte.trim();
      const isSliderDst = b.inputType === 'range' || b.roleAttr === 'slider';
      const isNonLabelRoleOrAmount =
        sRole === 'ALERT_ERROR' ||
        sRole === 'PRICE_VALUE' ||
        sRole === 'METRIC_VALUE' ||
        sRole === 'RESULT_COUNTER' ||
        sRole === 'RATING_BADGE' ||
        sRole === 'HEADING_MAIN' ||
        a.optique.redSalience >= 0.4 ||
        /[$€£¥₩₹]\s*\d|\d\s*[$€£¥₩₹]/.test(txt);
      if (isNonLabelRoleOrAmount) return false;
      if (sRole === 'FIELD_LABEL') return true;
      const isSearchDst = b.inputType === 'search' || b.roleAttr === 'searchbox' || nodes[dst].role40 === 'SEARCH_INPUT';
      if (!isFormTarget(b) || isSearchDst) return false;
      if (sRole === 'FILTER_GROUP') return true;
      const isShortNonProse = txt.length > 0 && txt.length <= 64 && !a.isProseBlock && !/[.!?]\s+\S/.test(txt);
      if (!isShortNonProse) return false;
      if (sRole === 'HEADING_SECTION') return isSliderDst && a.optique.fontSize <= 17;
      if ((labelProb !== undefined && labelProb >= 0.75) || isSliderDst) return true;
      return false;
    }
    return true;
  };

  const isFormTarget = (a: AtomeVisuel): boolean =>
    Boolean(
      a.isNativeInput ||
        a.isNativeSelect ||
        a.isNativeCheckRadio ||
        a.isEditable ||
        a.tag === 'TEXTAREA' ||
        /^(?:textbox|searchbox|combobox|listbox|checkbox|radio|switch|slider|spinbutton)$/i.test(a.roleAttr || ''),
    );

  // 2. Neural `Cyclade-1` `edge10` predictions (ranked descending by probability per target)
  //    MUST take precedence over legacy 2D geometric Gestalt `retina.graphe.liaisons` so the
  //    trained model's `LABELS_CONTROL` and `ERROR_OF_CONTROL` predictions are never shadowed.
  const neuralHeadedByEdges: Array<{ dst: number; src: number; prob: number; ei: number }> = [];
  const neuralLabelEdges: Array<{ dst: number; src: number; prob: number; ei: number }> = [];
  const neuralErrorEdges: Array<{ dst: number; src: number; prob: number; ei: number }> = [];

  for (let ei = 0; ei < perc.numEdges; ei++) {
    const s = perc.edgeSrc[ei];
    const d = perc.edgeDst[ei];
    if (s < 0 || s >= n || d < 0 || d >= n || s === d) continue;
    const off = ei * 10;
    const sa = nodes[s].atom;
    const da = nodes[d].atom;
    const headedProb = perc.edge10Probs[off + 0];
    if (headedProb >= 0.52 && isAuditedVisibleSource(sa, da)) {
      neuralHeadedByEdges.push({ dst: d, src: s, prob: headedProb, ei });
    }
    const labelProb = perc.edge10Probs[off + 1];
    if (labelProb >= 0.52) {
      // Filtrer les arêtes neurales `LABELS_CONTROL` aberrantes ou occultées/invisibles
      const sTxt = sa.texte.trim();
      const dx = Math.abs(sa.docRect[0] - da.docRect[0]);
      const dy = Math.abs(sa.docRect[1] - da.docRect[1]);
      if (
        isAuditedVisibleSource(sa, da) &&
        canInferLabel(s, d, labelProb) &&
        sTxt.length > 0 &&
        sTxt.length <= 80 &&
        dx <= 320 &&
        dy <= 120
      ) {
        neuralLabelEdges.push({ dst: d, src: s, prob: labelProb, ei });
      }
    }
    const errorProb = perc.edge10Probs[off + 2];
    if (errorProb >= 0.58) {
      // Filtrer `ERROR_OF_CONTROL` : exiger une source optiquement visible, un contrôle cible et un signal d'erreur/alerte réel
      const sTxt = sa.texte.trim();
      const dx = Math.abs(sa.docRect[0] - da.docRect[0]);
      const dy = Math.abs(sa.docRect[1] - da.docRect[1]);
      const targetInvalid = nodes[d].guard.isInvalid;
      const targetExplicitlyValid =
        da.invalidExplicit === false || (da.invalidExplicit === undefined && domInvalidByAtom.get(d) === false);
      const sourceIsAlert =
        (nodes[s].role40 === 'ALERT_ERROR' && nodes[s].roleConf >= 0.48) ||
        sa.optique.redSalience >= 0.28 ||
        sa.roleAttr === 'alert';
      if (
        sa.frameId === da.frameId &&
        sa.frameSessionId === da.frameSessionId &&
        sa.zPlane === da.zPlane &&
        !sa.ariaLabelOnly &&
        !sa.tag.startsWith('::') &&
        isAuditedVisibleSource(sa, da) &&
        isFormTargetAtom(da) &&
        !nodes[s].interactive &&
        sa.tag !== 'LABEL' &&
        nodes[s].role40 !== 'FIELD_LABEL' &&
        sTxt.length >= 3 &&
        sTxt.length <= 160 &&
        dx <= 360 &&
        dy <= 160 &&
        (targetInvalid || (!targetExplicitlyValid && sourceIsAlert))
      ) {
        neuralErrorEdges.push({ dst: d, src: s, prob: errorProb, ei });
      }
    }
    if (perc.edge10Probs[off + 3] >= 0.50 && !separateCards(nodes, s, d)) {
      pushUnique(edges.sameEntity, s, d);
      pushUnique(edges.sameEntity, d, s);
    }
    if (perc.edge10Probs[off + 4] >= 0.52 && !separateCards(nodes, s, d)) pushUnique(edges.mediaOf, s, d);
    if (perc.edge10Probs[off + 5] >= 0.52) pushUnique(edges.textOfSection, s, d);
    if (perc.edge10Probs[off + 6] >= 0.52) {
      // `VALUE_OF_LABEL` strictly links a non-interactive key/label (e.g. "Total", "Propreté")
      // to its visible associated value — NEVER hijacking interactive CARD_LINK/NAV_LINK/CTA/headings
      // with adjacent metric/star badges (e.g. GitHub repo -> "43.2k") or distinct-href links.
      const sRole = nodes[s].role40;
      const isInteractiveOrEntitySource =
        sa.isNativeLink ||
        sa.isNativeButton ||
        sa.isNativeInput ||
        sa.isNativeSelect ||
        sa.isNativeCheckRadio ||
        /^H[1-6]$/.test(sa.tag) ||
        sRole === 'CARD_LINK' ||
        sRole === 'NAV_LINK' ||
        sRole === 'INLINE_LINK' ||
        sRole === 'BREADCRUMB' ||
        sRole === 'PRIMARY_CTA' ||
        sRole === 'COMMIT_CTA' ||
        sRole === 'ACTION_BUTTON' ||
        sRole === 'ICON_BUTTON' ||
        sRole === 'TAB' ||
        sRole === 'HEADING_MAIN';
      const distinctHref = Boolean(da.isNativeLink && da.href && (!sa.href || da.href !== sa.href));
      const dx = Math.abs(sa.docRect[0] - da.docRect[0]);
      const dy = Math.abs(sa.docRect[1] - da.docRect[1]);
      if (
        !isInteractiveOrEntitySource &&
        !distinctHref &&
        sa.zPlane === da.zPlane &&
        isAuditedVisibleSource(sa, da) &&
        isAuditedVisibleSource(da, sa) &&
        dx <= 480 &&
        dy <= 120
      ) {
        pushUnique(edges.valueOf, s, d);
      }
    }
    if (perc.edge10Probs[off + 7] >= 0.45) {
      // Never hallucinate `enables` / `unlockedBy` between sibling buttons/tabs/size pills in the same group
      // (e.g. out-of-stock sizes `XXS`/`XS` vs `S` on product pages, or active tabs in a segmented control).
      const isSiblingButtonOrTabPair =
        !sa.isNativeCheckRadio &&
        sa.checked === null &&
        !sa.isNativeInput &&
        !sa.isNativeSelect &&
        ((sa.roleAttr === 'tab' && da.roleAttr === 'tab') ||
          (sa.tag === 'BUTTON' &&
            da.tag === 'BUTTON' &&
            !sa.isSubmitButton &&
            ((sa.boiteParente >= 0 && sa.boiteParente === da.boiteParente) ||
              Math.abs(sa.docRect[1] - da.docRect[1]) <= 40)));
      if (!isSiblingButtonOrTabPair) {
        pushUnique(edges.enables, s, d);
        pushUnique(edges.unlockedBy, d, s);
      }
    }
    if (perc.edge10Probs[off + 8] >= 0.48) {
      pushUnique(edges.reveals, s, d);
      pushUnique(edges.unlockedBy, d, s);
    }
    if (perc.edge10Probs[off + 9] >= 0.48) {
      pushUnique(edges.controls, s, d);
      pushUnique(edges.unlockedBy, d, s);
    }
  }

  neuralHeadedByEdges.sort((a, b) => b.prob - a.prob || a.ei - b.ei);
  for (const e of neuralHeadedByEdges) pushUnique(edges.headedBy, e.dst, e.src);
  neuralLabelEdges.sort((a, b) => b.prob - a.prob || a.ei - b.ei);
  for (const e of neuralLabelEdges) pushUnique(edges.labeledBy, e.dst, e.src);
  neuralErrorEdges.sort((a, b) => b.prob - a.prob || a.ei - b.ei);
  for (const e of neuralErrorEdges) pushUnique(edges.errorsOf, e.dst, e.src);

  // 3. Legacy 2D Gestalt spatial liaisons (strict fallback AFTER W3C DOM and Cyclade-1 neural edges,
  //    never overriding explicit W3C bindings, mismatched `<label for="other">`, or headings `H1`–`H6`).
  for (const l of retina.graphe.liaisons) {
    if (l.sourceIdx < 0 || l.sourceIdx >= n || l.cibleIdx < 0 || l.cibleIdx >= n || l.sourceIdx === l.cibleIdx) continue;
    const sa = nodes[l.sourceIdx].atom;
    const da = nodes[l.cibleIdx].atom;
    if (!isAuditedVisibleSource(sa, da)) continue;
    if (l.kind === 'label') {
      if (canInferLabel(l.sourceIdx, l.cibleIdx) && (!nodes[l.sourceIdx].interactive || sa.tag === 'LABEL')) {
        pushUnique(edges.labeledBy, l.cibleIdx, l.sourceIdx);
      }
    } else if (l.kind === 'erreur') {
      if (
        sa.frameId === da.frameId &&
        sa.frameSessionId === da.frameSessionId &&
        sa.zPlane === da.zPlane &&
        !sa.ariaLabelOnly &&
        !sa.tag.startsWith('::') &&
        !nodes[l.sourceIdx].interactive
      ) {
        pushUnique(edges.errorsOf, l.cibleIdx, l.sourceIdx);
      }
    }
  }

  const hasScrim = retina.champ.scrim !== null || modalScope.has(retina.champ);
  const vpArea = Math.max(1, (retina.viewport.width || 1280) * (retina.viewport.height || 800));
  const z1BoxIds = new Set<number>();
  const z1OverlayBoxes: Array<readonly [number, number, number, number]> = [];
  let hasBlockingZ1Box = false;
  let allZ1BoxesAreTransientDropdown = true;
  let sawAnyZ1Box = false;
  for (const b of retina.champ.boites) {
    if (b.zPlane >= 1) {
      // Ignore click-through `pointer-events: none` / `role="status"` / `role="log"` non-blocking toasts!
      if (b.pointerNone || b.nonBlockingOverlay) continue;
      sawAnyZ1Box = true;
      const bAreaFrac = (b.vpRect[2] * b.vpRect[3]) / vpArea;
      const isTransientDropdownBox =
        !b.isScrim &&
        b.roleAttr !== 'dialog' &&
        b.roleAttr !== 'alertdialog' &&
        b.tag !== 'DIALOG' &&
        bAreaFrac <= 0.25 &&
        (Boolean(b.isAbsolutePopover) || b.roleAttr === 'listbox' || b.roleAttr === 'menu' || b.roleAttr === 'combobox');
      if (!isTransientDropdownBox) {
        allZ1BoxesAreTransientDropdown = false;
        hasBlockingZ1Box = true;
      }
      if (b.backendId > 0) z1BoxIds.add(b.backendId);
      if (b.vpRect[1] + b.vpRect[3] > 110 && b.vpRect[2] >= 180 && b.vpRect[3] >= 56) {
        z1OverlayBoxes.push(b.vpRect);
      }
    }
  }
  let hasVisibleZ1 = false;
  let z1MinX = Infinity;
  let z1MinY = Infinity;
  let z1MaxX = -Infinity;
  let z1MaxY = -Infinity;
  let z1InteractiveCount = 0;
  let z1DropdownItemCount = 0;
  for (let i = 0; i < n; i++) {
    const a = nodes[i].atom;
    if (a.pointerNone || a.roleAttr === 'status' || a.roleAttr === 'log') continue;
    if (!a.occluded && a.zPlane >= 1 && a.inViewport) {
      hasVisibleZ1 = true;
      if (nodes[i].interactive) {
        z1InteractiveCount++;
        if (
          a.roleAttr === 'option' ||
          a.roleAttr === 'menuitem' ||
          a.roleAttr === 'menuitemradio' ||
          a.roleAttr === 'menuitemcheckbox' ||
          a.tag === 'LI' ||
          a.tag === 'OPTION'
        ) {
          z1DropdownItemCount++;
        }
      }
    }
    if (!a.occluded && a.zPlane >= 1 && a.vpRect[1] + a.vpRect[3] > 110) {
      if (a.vpRect[0] < z1MinX) z1MinX = a.vpRect[0];
      if (a.vpRect[1] < z1MinY) z1MinY = a.vpRect[1];
      if (a.vpRect[0] + a.vpRect[2] > z1MaxX) z1MaxX = a.vpRect[0] + a.vpRect[2];
      if (a.vpRect[1] + a.vpRect[3] > z1MaxY) z1MaxY = a.vpRect[1] + a.vpRect[3];
    }
  }
  const hasNonHeaderOverlayBox = z1OverlayBoxes.length > 0;
  const hasNonHeaderOverlayUnion =
    Number.isFinite(z1MinX) && z1MaxX - z1MinX >= 180 && z1MaxY - z1MinY >= 56;
  const z1UnionAreaFrac = hasNonHeaderOverlayUnion ? ((z1MaxX - z1MinX) * (z1MaxY - z1MinY)) / vpArea : 0;
  const z1UnionRect: readonly [number, number, number, number] | null = hasNonHeaderOverlayUnion
    ? [z1MinX, z1MinY, z1MaxX - z1MinX, z1MaxY - z1MinY]
    : null;

  // Distinguer les éléments réellement occultés par un calque `zPlane >= 1` (y compris un CTA `position: fixed`
  // `zPlane >= 1` masqué par une bannière cookies/modale `zPlane >= 1` de paintOrder supérieur) des simples
  // chevauchements intra-plan (`zPlane === 0`).
  let occludedByZ1Count = 0;
  let occludedByZ1InVp = 0;
  for (let i = 0; i < n; i++) {
    const a = nodes[i].atom;
    if (!a.occluded) continue;
    const hitByZ1 =
      (a.occludedBy > 0 && z1BoxIds.has(a.occludedBy)) ||
      (a.zPlane === 0 &&
        a.occludedBy === 0 &&
        (z1OverlayBoxes.some((br) => rectOverlaps(a.vpRect, br)) ||
          (z1UnionRect !== null && rectOverlaps(a.vpRect, z1UnionRect))));
    if (hitByZ1) {
      occludedByZ1Count++;
      if (a.inViewport) occludedByZ1InVp++;
    }
  }
  // A compact non-modal autocomplete/suggestion dropdown (`position: absolute` listbox/menu covering <=25% vp & <12 elements,
  // with NO scrim and NO dialog) is NOT a blocking modal wall that should abort `find()` on the rest of the page!
  // Likewise, a thin bottom-edge ticker / promo / "Cookie Settings" strip (`h <= 96px`, `area <= 14%`, no scrim, no dialog,
  // no consent accept/reject buttons) is a non-blocking dock bar rather than a modal wall.
  const vh = Math.max(1, retina.viewport.height || 800);
  const isThinBottomDockBar =
    !hasScrim &&
    !visibleDialogZ1 &&
    Number.isFinite(z1MinY) &&
    z1MinY >= vh - 160 &&
    z1MaxY - z1MinY <= 160 &&
    z1UnionAreaFrac <= 0.14 &&
    !nodes.some(
      (nd) =>
        !nd.atom.occluded &&
        nd.atom.zPlane >= 1 &&
        nd.atom.inViewport &&
        nd.interactive &&
        /\b(?:accept(?:\s+all)?|reject(?:\s+all)?|i\s+accept|i\s+agree|tout\s+accepter|accepter\s+(?:tout|et\s+fermer)|tout\s+refuser|autoriser\s+tous|alle\s+akzeptieren|alle\s+ablehnen)\b/i.test(
          nd.atom.texte || '',
        ),
    );
  const isNonModalTransientDropdown =
    !hasScrim &&
    !visibleDialogZ1 &&
    occludedByZ1Count < 12 &&
    ((sawAnyZ1Box && allZ1BoxesAreTransientDropdown && !hasBlockingZ1Box) ||
      (!hasBlockingZ1Box && z1UnionAreaFrac > 0 && z1UnionAreaFrac <= 0.25 && z1InteractiveCount >= 1 && z1DropdownItemCount >= Math.ceil(z1InteractiveCount * 0.6)));
  const blockingOverlay =
    hasScrim ||
    visibleDialogZ1 ||
    (!isNonModalTransientDropdown &&
      !isThinBottomDockBar &&
      ((occludedByZ1Count >= 12 && hasVisibleZ1) ||
        (occludedByZ1InVp >= 1 && (hasNonHeaderOverlayBox || hasNonHeaderOverlayUnion))));

  const atomByFrameBid = new Map<string, AtomeVisuel>();
  for (let i = 0; i < n; i++) {
    const at = retina.champ.atomes[i];
    if (at.backendId > 0) atomByFrameBid.set(`${at.frameSessionId || ''}:${at.backendId}`, at);
  }

  const auditedOwnTextOf = (a: AtomeVisuel): string => {
    const verified = foldedLabels.get(a);
    if (verified) return sanitizePerceptualText(verified).clean.trim();
    // Parité Perceptuelle stricte : si `a.texte` provient exclusivement de `<label>`/`aria-labelledby` externes
    // (`externalLabelBids`), vérifier que chaque source est toujours visible et auditée (jamais occultée / optiquement invisible / hors écran).
    if (a.externalLabelBids && a.externalLabelBids.length > 0) {
      const fSid = a.frameSessionId || '';
      const visibleParts: string[] = [];
      for (const bid of a.externalLabelBids) {
        const src = atomByFrameBid.get(`${fSid}:${bid}`);
        if (!src || !isAuditedVisibleSource(src, a)) continue;
        const t = sanitizePerceptualText(src.texte).clean.trim();
        if (t) visibleParts.push(t);
      }
      return visibleParts.join(' ').trim();
    }
    return sanitizePerceptualText(a.texte).clean.trim();
  };

  // A custom checkbox may place a transparent native input over a painted
  // label. Its accessible name is often identical on every row. Only use a
  // unique visible label covering the same control, never a nearby row.
  const paintedChecks = new Map<number, number>();
  const sharedLabels = new Set<number>();
  const assigned = new Set<number>();
  for (const [idx, sources] of edges.labeledBy) {
    const a = nodes[idx].atom;
    if (a.tag !== 'INPUT' || !a.isNativeCheckRadio || !a.ariaLabelOnly || a.externalLabelBids?.length ||
        a.optique.opacity > 0.05 || a.pointerNone || a.occluded || !a.inViewport) continue;
    const [x,y,width,height] = a.vpRect;
    const matches = sources.filter(id => {
      const b = nodes[id].atom;
      if (b.tag !== 'LABEL' || b.ariaLabelOnly || !b.texte.trim() || b.optique.opacity < 0.5 ||
          b.frameId !== a.frameId || b.frameSessionId !== a.frameSessionId ||
          !isAuditedVisibleSource(b, a) || (b.forAttr && b.forAttr !== a.domId)) return false;
      const [left,top,w,h] = b.vpRect;
      return x + width/2 >= left && x + width/2 <= left + w &&
        Math.abs(y + height/2 - top - h/2) <= Math.min(height,h)/3;
    });
    if (matches.length !== 1) continue;
    const id = matches[0];
    if (assigned.has(id)) sharedLabels.add(id);
    assigned.add(id);
    paintedChecks.set(idx, id);
  }
  for (const [idx, id] of paintedChecks) {
    if (sharedLabels.has(id)) continue;
    const nd = nodes[idx];
    nd.paintedCheckLabel = id;
    // Recompute the full verdict so confirmation rules still apply. The
    // opacity of the unpainted input alone does not disable a native check.
    if (nd.guard.isDisabledVisual && !nd.atom.disabled) {
      nd.guard = evaluateCausalGuard(perc, idx, guardEdgeIndex, {
        disabled: false, invalid: nd.guard.isInvalid, paintedCheck: true,
      })!;
    }
  }

  const labelOf = (idx: number): string => {
    const nd = nodes[idx];
    if (!nd) return '';
    const a = nd.atom;
    const ownText = auditedOwnTextOf(a);
    if (toolbarGlyphs.has(a)) return '';
    if (tileChecks.has(a) && !ownText && !w3cLabeledBy.has(idx)) return '';
    const picker = pickerLabelBids.get(a);
    if (picker && ownText) {
      const parts = picker.map(id => atomByFrameBid.get((a.frameSessionId || '') + ':' + id));
      if (parts.every(src => src && !src.ariaLabelOnly && !src.isClipped && src.frameId === a.frameId &&
          src.texte.trim() && isAuditedVisibleSource(src, a))) {
        const name = sanitizePerceptualText(parts.map(src => src!.texte).join(' ')).clean.trim();
        if (name && name.length <= 120) return name.replace(/\s+/g, ' ');
      }
    }
    const isCtrl = a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable || a.tag === 'TEXTAREA';
    const firstValid = (ids?: number[]) => {
      if (!ids) return '';
      for (const li of ids) {
        const src = nodes[li]?.atom;
        if (!src || !isAuditedVisibleSource(src, a)) continue;
        const t = sanitizePerceptualText(src.texte).clean.trim();
        if (t.length > 0 && t.length <= 120) return t;
      }
      return '';
    };
    // An ordered aria-labelledby list is one name. A shared prefix alone
    // can identify several fields. Use only the already audited parts.
    const w3cLinked = (a.externalLabelBids?.length ?? 0) > 1 && ownText
      ? ownText : firstValid(w3cLabeledBy.get(idx));
    const neuralLinked = firstValid(edges.labeledBy.get(idx));
    let crispNeuralLabel = '';
    for (const li of edges.labeledBy.get(idx) ?? []) {
      const src = nodes[li];
      if (!src || !isAuditedVisibleSource(src.atom, a)) continue;
      if (src.role40 !== 'FIELD_LABEL' || src.roleConf < 0.48) continue;
      const t = sanitizePerceptualText(src.atom.texte).clean.trim();
      if (t.length > 0 && t.length <= 64) {
        crispNeuralLabel = t;
        break;
      }
    }
    const cleanPlaceholder = sanitizePerceptualText(a.placeholder || '').clean.trim();
    // Parité Perceptuelle stricte : ne JAMAIS repli sur `domName` (attribut HTML `name="..."` invisible à l'écran) !
    if (isCtrl) {
      const painted = nd.paintedCheckLabel;
      if (painted !== undefined) {
        const visible = auditedOwnTextOf(nodes[painted].atom);
        if (visible) return visible.replace(/\s+/g, ' ').trim();
      }
      // Un `<label>` englobant ou un checkbox/radio ayant déjà son propre libellé visible prime sur une arête neurale
      if ((a.tag === 'LABEL' || a.isNativeCheckRadio) && ownText) {
        return ownText.replace(/\s+/g, ' ').trim();
      }
      // Ne pas dupliquer le texte tapé d'un `<textarea>` / éditeur comme libellé de champ,
      // ni laisser fuiter le texte d'un champ optiquement invisible (`color:transparent`, blanc-sur-blanc, `font-size:0`).
      const ownIsHiddenCtrlText =
        !a.externalLabelBids?.length &&
        (a.tag === 'TEXTAREA' || a.isNativeInput || (a.isEditable && !a.isNativeButton)) &&
        (nd.valueOpticallyHidden === true || !isControlValueOpticallyVisible(a));
      const ownForCtrl =
        ownIsHiddenCtrlText ||
        ((a.tag === 'TEXTAREA' || (a.isEditable && !a.isNativeButton)) &&
          ownText &&
          (a.valeur || nd.liveValue) &&
          ownText === sanitizePerceptualText(a.valeur || nd.liveValue || '').clean.trim())
          ? ''
          : ownText;
      return (
        w3cLinked ||
        ownForCtrl ||
        crispNeuralLabel ||
        cleanPlaceholder ||
        neuralLinked ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim();
    }
    return (ownText || w3cLinked || neuralLinked || cleanPlaceholder || '')
      .replace(/\s+/g, ' ')
      .trim();
  };

  return { edges, hasScrim, blockingOverlay, occludedByZ1Count, labelOf };
}
