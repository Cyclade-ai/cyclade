import {
  dimmedActions,
  hiddenInputValues,
  separateCards,
  symbolActions,
  toolbarGlyphs,
} from "../../retina/control-identity";
import { modalScope } from "../../retina/modal-scope";
import { sanitizePerceptualText } from "../../retina/physics-types";
import type { RetinaFrame } from "../../retina/capture-probes";
import type { LiveDomPageProbeLite } from "../../retina/live-probe";
import { nativeConstraint, type ValidationIssue } from "../../shared/validation-constraints";
import { observeControlChanges } from "../control-changes";
import {
  CYCLADE1_CAUSAL8_NAMES,
  CYCLADE1_DELTA8_NAMES,
  CYCLADE1_REGION8_NAMES,
  CYCLADE1_ROLE40_NAMES,
  CYCLADE1_SCENE12_NAMES,
  type Cyclade1Delta8,
  type Cyclade1Perception,
} from "../cyclade1-types";
import type { Cyclade1OnnxEngine } from "../cyclade1/engine";
import { buildCyclade1InputsFromGestalt } from "../cyclade1/graph-inputs";
import {
  buildGuardEdgeIndex,
  evaluateCausalGuard,
  findBestAnchor128Match,
  findSimilarNodesByAnchor128,
  webTokenSimilarity,
} from "../cyclade1/similarity-guard";
import { checkIconSuggestions } from "../icon-evidence";
import {
  INTERACTIVE_ROLE40,
  isControlValueOpticallyVisible,
  sameSpaPageUrl,
} from "../node-predicates";
import { alignProbes } from "../probe-alignment";
import type {
  CycladeNode,
  CycladeNodeState12,
  CycladeWorld,
  TemporalActionMemory,
} from "../world-types";
import type { PdfWorldState } from "../../pdf/types";
import { detectPageSignals } from "./page-signals";
import { buildWorldEdgesAndLabels } from "./world-edges";

/** Exécute `Cyclade-1` sur une `RetinaFrame` et assemble le `CycladeWorld` pur à 10 têtes. */
export async function perceiveCycladeWorld(
  engine: Cyclade1OnnxEngine,
  retina: RetinaFrame,
  prev?: { world: CycladeWorld; action?: TemporalActionMemory | null } | null,
  opts?: {
    httpStatus?: number | null;
    incremental?: boolean;
    pdf?: { mainPdf?: boolean; embeddedPdf?: boolean };
    pdfState?: PdfWorldState;
    prepared?: { prediction: Cyclade1Perception; captureMs: number; documentKey: string };
  },
): Promise<CycladeWorld> {
  const inp = buildCyclade1InputsFromGestalt(
    retina.champ,
    retina.graphe,
    retina.tensors,
    retina.url,
    {
      liveProbe: retina.liveProbe,
      oopifProbes: retina.oopifProbes,
      cropBatch: retina.cropBatch,
    },
  );

  const sameDocument = prev?.world && retina.documentKey !== null &&
    prev.world.retina.documentKey === retina.documentKey;
  const sameView = Boolean(sameDocument && retina.documentKey && prev &&
    prev.world.url === retina.url && retina.navigationEpoch != null &&
    retina.navigationEpoch === prev.world.retina.navigationEpoch);
  const samePageAction =
    sameDocument && prev &&
    prev.action &&
    sameSpaPageUrl(prev.world.url, retina.url) &&
    sameSpaPageUrl(prev.action.url, retina.url);
  if (samePageAction && prev?.world && prev.action) {
    inp.prevH = prev.world.perception.hTemporal;
    inp.prevNumNodes = prev.world.perception.numNodes;
    inp.prevActionKind = prev.action.kind;
    inp.prevTargetIdx = prev.action.targetIdx;
  }

  // Never reuse a post-action prediction for a passive read. The live world,
  // validation, control guards and temporal comparisons are always rebuilt.
  const prior = sameDocument && prev && !prev.action && !prev.world.temporalMode && prev.world.url === retina.url
    ? prev.world.perception : null;
  const prepared = opts?.incremental && !prev?.action && opts.prepared?.documentKey === retina.documentKey
    ? opts.prepared : undefined;
  const perc = await engine.infer(inp, opts?.incremental && !prev?.action ? prepared?.prediction ?? prior : undefined);
  const semSim = prev?.world ? webTokenSimilarity(prev.world.perception.webTokens, perc.webTokens) : null;

  const n = Math.min(retina.champ.atomes.length, perc.numNodes);
  // Gate `LOGIN_WALL` on the presence of a visible, unoccluded, enabled password input so
  // logged-out content pages with header "Sign in" links never misclassify as `LOGIN_WALL`
  // (GitHub Issue #7, thanks @jameswagar).
  let hasVisibleEnabledPasswordInput = false;
  for (let i = 0; i < n; i++) {
    const a = retina.champ.atomes[i];
    if (
      a.tag === 'INPUT' &&
      a.inputType === 'password' &&
      a.inViewport &&
      !a.occluded &&
      !a.opticallyInvisible &&
      !a.disabled
    ) {
      hasVisibleEnabledPasswordInput = true;
      break;
    }
  }

  let bestS = 5;
  let bestSP = -1;
  for (let s = 0; s < 12; s++) {
    if (CYCLADE1_SCENE12_NAMES[s] === 'LOGIN_WALL' && !hasVisibleEnabledPasswordInput) continue;
    if (perc.scene12Probs[s] > bestSP) {
      bestSP = perc.scene12Probs[s];
      bestS = s;
    }
  }
  const scene12 = CYCLADE1_SCENE12_NAMES[bestS] ?? 'HOME_PORTAL';
  const nodes: CycladeNode[] = new Array(n);
  const guardEdgeIndex = buildGuardEdgeIndex(perc, scene12);
  let occludedCount = 0;
  let loading = false;
  const activeModalScope = modalScope.get(retina.champ);
  let visibleDialogZ1 = Boolean(activeModalScope);

  // Synchroniser la valeur live JS (`el.value`) et l'audit optique CSS (`isTextHidden`) depuis `liveProbe`/`oopifProbes`
  // via l'aligneur canonique `alignProbes` (préserve l'isolation same-origin iframe + sous-iframe OOPIF).
  const liveValueByAtom = new Map<number, string>();
  const textHiddenByAtom = new Set<number>();
  const nativeIssues = new Map<number, ValidationIssue>();
  const validityChecked = new Set<number>();
  const domInvalidByAtom = new Map<number, boolean>();
  const alignedProbes = alignProbes(retina.champ, retina.liveProbe, retina.oopifProbes);
  const invalidFormKeysBySession = new Map<string, Set<string>>();
  const indexInvalidForms = (probe: LiveDomPageProbeLite | null | undefined, sid: string) => {
    if (!probe || probe.elements.length === 0) return;
    let keys = invalidFormKeysBySession.get(sid);
    for (const el of probe.elements) {
      if (!el.isInvalid) continue;
      const fk = el.formAttr ? `attr:${el.formAttr}` : typeof el.formIdx === 'number' && el.formIdx >= 0 ? `idx:${el.formIdx}` : '';
      if (!fk) continue;
      if (!keys) { keys = new Set(); invalidFormKeysBySession.set(sid, keys); }
      keys.add(fk);
    }
  };
  indexInvalidForms(retina.liveProbe, '');
  if (retina.oopifProbes) {
    for (const [sid, oProbe] of retina.oopifProbes.entries()) indexInvalidForms(oProbe, sid);
  }
  for (let bestIdx = 0; bestIdx < n; bestIdx++) {
    const contact = retina.champ.atomes[bestIdx];
    const pixelHiddenVal = hiddenInputValues.has(contact);
    if (pixelHiddenVal) {
      textHiddenByAtom.add(bestIdx);
    }
    const el = alignedProbes.matchedProbe[bestIdx];
    if (!el) continue;
    const rawLv = el.liveValue;
    const hiddenFlag = el.isTextHidden === true || pixelHiddenVal;
    const hasValidityInfo = Boolean(el.isInvalid || el.constraint || (Array.isArray(el.f32) && el.f32[8] === 1));
    if (!rawLv && !hiddenFlag && !hasValidityInfo && !el.indeterminate) continue;
    if (el.tag && el.tag !== contact.tag) continue;
    if (contact.tag === 'INPUT' && el.inputType && contact.inputType && el.inputType !== contact.inputType) continue;
    if (!contact.isNativeInput && contact.tag !== 'TEXTAREA' && !contact.isEditable && !contact.isNativeSelect && !contact.isNativeCheckRadio) continue;
    if (el.indeterminate && contact.isNativeCheckRadio) {
      contact.indeterminate = true;
      contact.checked = null;
    }
    const issue = nativeConstraint(el.constraint);
    if (issue) nativeIssues.set(bestIdx, issue);
    if (el.f32?.[8] === 1) validityChecked.add(bestIdx);
    const invalidFormKeys = invalidFormKeysBySession.get(contact.frameSessionId || '');
    if (issue || el.isInvalid) {
      domInvalidByAtom.set(bestIdx, true);
    } else if (el.f32?.[10] === 1 && el.f32[0] === 0) {
      // A pristine required field is :invalid before any validation has been shown.
      domInvalidByAtom.set(bestIdx, false);
    } else if (Array.isArray(el.f32) && el.f32[8] === 1 && el.f32[9] === 1 && (el.f32[21] ?? 0) < 0.35) {
      const fk = el.formAttr ? `attr:${el.formAttr}` : typeof el.formIdx === 'number' && el.formIdx >= 0 ? `idx:${el.formIdx}` : '';
      const hasInvalidSibling = Boolean(fk && invalidFormKeys?.has(fk));
      const isConstrainedValid =
        el.f32[5] === 1 ||
        /^(?:email|url|number|tel|date|time|datetime-local|month|week)$/.test(el.inputType || '');
      if (hasInvalidSibling || isConstrainedValid || el.f32[0] === 0) {
        domInvalidByAtom.set(bestIdx, false);
      }
    }
    if (hiddenFlag) {
      textHiddenByAtom.add(bestIdx);
      liveValueByAtom.delete(bestIdx);
      continue;
    }
    if (contact.inputType === 'password') continue;
    if (!isControlValueOpticallyVisible(contact) || contact.vpRect[2] < 24 || contact.vpRect[3] < 12) continue;
    if (!(contact.isNativeInput || contact.tag === 'TEXTAREA')) continue;
    if (!liveValueByAtom.has(bestIdx) && rawLv) {
      const cleanLv = sanitizePerceptualText(rawLv).clean.slice(0, 180);
      if (cleanLv) liveValueByAtom.set(bestIdx, cleanLv);
    }
  }

  for (let i = 0; i < n; i++) {
    const atom = retina.champ.atomes[i];
    if (activeModalScope && activeModalScope.size > 0) {
      const inModal =
        (!atom.frameDepth && !atom.frameSessionId && activeModalScope.has(atom.backendId)) ||
        (atom.frameOwnerBackendId !== undefined &&
          atom.frameOwnerBackendId > 0 &&
          activeModalScope.has(atom.frameOwnerBackendId));
      if (!inModal && !atom.occluded) {
        atom.occluded = true;
        atom.occludedRatio = 1;
        atom.zPlane = 0;
      } else if (inModal && atom.zPlane < 1) {
        atom.zPlane = 1;
      }
    }
    if (atom.occluded) occludedCount++;
    if (atom.zPlane >= 1 && !atom.occluded && (atom.roleAttr === 'dialog' || atom.roleAttr === 'alertdialog')) {
      visibleDialogZ1 = true;
    }

    let br = 0;
    let brp = -1;
    const rOff = i * 40;
    for (let k = 0; k < 40; k++) {
      const v = perc.role40Probs[rOff + k];
      if (v > brp) { brp = v; br = k; }
    }
    const role40 = CYCLADE1_ROLE40_NAMES[br];

    let bg = 4;
    let bgp = -1;
    const regOff = i * 8;
    for (let k = 0; k < 8; k++) {
      const v = perc.region8Probs[regOff + k];
      if (v > bgp) { bgp = v; bg = k; }
    }
    const region8 = CYCLADE1_REGION8_NAMES[bg];

    let bc = 0;
    let bcp = -1;
    const cOff = i * 8;
    for (let k = 0; k < 8; k++) {
      const v = perc.causal8Probs[cOff + k];
      if (v > bcp) { bcp = v; bc = k; }
    }
    const causal8 = CYCLADE1_CAUSAL8_NAMES[bc];

    let bd = 0;
    let bdp = -1;
    const dOff = i * 8;
    for (let k = 0; k < 8; k++) {
      const v = perc.delta8Probs[dOff + k];
      if (v > bdp) { bdp = v; bd = k; }
    }
    const delta8: Cyclade1Delta8 = perc.temporalMode ? CYCLADE1_DELTA8_NAMES[bd] : 'UNCHANGED';
    const deltaConf = perc.temporalMode ? bdp : 1;

    const stOff = i * 12;
    const state12: CycladeNodeState12 = {
      filled: perc.state12Probs[stOff + 0],
      dirty: perc.state12Probs[stOff + 1],
      valid: perc.state12Probs[stOff + 2],
      invalid: perc.state12Probs[stOff + 3],
      disabledDom: perc.state12Probs[stOff + 4],
      disabledVisual: perc.state12Probs[stOff + 5],
      selected: perc.state12Probs[stOff + 6],
      checked: perc.state12Probs[stOff + 7],
      expanded: perc.state12Probs[stOff + 8],
      focused: perc.state12Probs[stOff + 9],
      required: perc.state12Probs[stOff + 10],
      loading: perc.state12Probs[stOff + 11],
    };
    if (!atom.occluded && atom.inViewport && state12.loading >= 0.65) loading = true;

    const interactive = Boolean(
      atom.isNativeButton ||
        atom.isNativeLink ||
        atom.isNativeInput ||
        atom.isNativeSelect ||
        atom.isNativeCheckRadio ||
        atom.isEditable ||
        atom.isClickable ||
        atom.cursorPointer ||
        atom.hasListener ||
        atom.roleAttr === 'menuitem' ||
        atom.roleAttr === 'menuitemradio' ||
        atom.roleAttr === 'menuitemcheckbox' ||
        atom.roleAttr === 'option' ||
        atom.roleAttr === 'treeitem' ||
        /^(?:textbox|searchbox|spinbutton|combobox)$/.test(atom.roleAttr) ||
        // A description can name a control or link without offering
        // that action. Keep the model's role and guard, but require a
        // separate signal before offering a handle on descriptive text.
        (brp >= 0.55 && INTERACTIVE_ROLE40.has(role40) &&
          (!/^(?:DD|DT|P|FIGCAPTION|CAPTION|LEGEND|OUTPUT)$/.test(atom.tag) ||
            atom.roleAttr === 'listbox' || atom.roleAttr === 'gridcell' || atom.isDropdown ||
            (atom.hasPopup && atom.hasPopup !== 'false'))),
    );

    let iconConcept: string | undefined;
    let iconScore: number | undefined;
    const rawTxt = atom.texte.trim();
    // Préserver tout texte ou opérateur lisible (`-`, `+`, `×`, `÷`, `=`, `?`, `✓`, etc.) :
    // `iconAlign256` ne classifie QUE les boutons véritablement sans texte (ou glyphes PUA d'icon-fonts).
    const hasMeaningfulVisibleText =
      rawTxt.length > 0 &&
      !/^[\uE000-\uF8FF\uFE00-\uFE0F\u200B-\u200D\uFFF0-\uFFFF]+$/.test(rawTxt);
    if (
      !atom.occluded &&
      !hasMeaningfulVisibleText &&
      (role40 === 'ICON_BUTTON' || role40 === 'OBSTACLE_EXIT' || (interactive && atom.vpRect[2] <= 72 && atom.vpRect[3] <= 72))
    ) {
      const ic = engine.classifyIcon256(perc, i, 0.34);
      if (ic) {
        iconConcept = ic.concept;
        iconScore = ic.score;
      }
    }

    const domInvalid: boolean | undefined =
      atom.invalidExplicit !== undefined
        ? atom.invalidExplicit
        : domInvalidByAtom.has(i)
          ? domInvalidByAtom.get(i)
          : undefined;
    const validationIssue = domInvalid === true
      ? nativeIssues.get(i) ?? (atom.invalidExplicit ? 'ariaInvalid' : undefined)
      : undefined;
    const guard = evaluateCausalGuard(perc, i, guardEdgeIndex, {
      disabled: atom.disabled,
      invalid: domInvalid,
    })!;
    if (dimmedActions.has(atom) || toolbarGlyphs.has(atom) || symbolActions.has(atom)) {
      if (dimmedActions.has(atom) || atom.pointerNone || atom.opticallyInvisible || atom.occluded) {
        guard.isDisabled = guard.isDisabledVisual = true;
        guard.reason = 'visually_disabled';
      } else if (!guard.isDisabled && !guard.requiresConfirmation) {
        guard.requiresConfirmation = true;
        guard.reason = 'COMMIT_GATE(UNNAMED_TOOLBAR_ACTION)';
      }
    }
    nodes[i] = {
      idx: i,
      atom,
      role40,
      roleConf: brp,
      region8,
      regionConf: bgp,
      parent2d: perc.parent2dPred[i],
      readingScore: perc.readingScore[i],
      causal8,
      causalConf: bcp,
      state12,
      delta8,
      deltaConf,
      ...(validationIssue ? { validationIssue } : {}),
      ...(validityChecked.has(i) || atom.invalidExplicit !== undefined ? { validationChecked: true } : {}),
      ...(iconConcept ? { iconConcept, iconScore } : {}),
      ...(!hasMeaningfulVisibleText && interactive ? { iconConsistent: false } : {}),
      ...(liveValueByAtom.has(i) ? { liveValue: liveValueByAtom.get(i) } : {}),
      ...(textHiddenByAtom.has(i) ? { valueOpticallyHidden: true } : {}),
      anchor128: perc.anchor128.subarray(i * 128, (i + 1) * 128),
      guard,
      interactive,
    };
  }

  // Keep the raw perception intact for reuse. A visual group must not join
  // content belonging to two different, visible, enclosing product links.
  for (const node of nodes) {
    if (node.parent2d >= 0 && separateCards(nodes, node.idx, node.parent2d)) node.parent2d = -1;
  }

  const { edges, hasScrim, blockingOverlay, occludedByZ1Count, labelOf } = buildWorldEdgesAndLabels({
    retina,
    perc,
    nodes,
    n,
    visibleDialogZ1,
    alignedProbes,
    guardEdgeIndex,
    domInvalidByAtom,
  });

  const pageChanged =
    !sameDocument || !prev?.world ||
    !sameSpaPageUrl(prev.world.url, retina.url) ||
    prev.world.blockingOverlay !== blockingOverlay ||
    Math.abs(retina.scroll.y - prev.world.scroll.y) >= 40 ||
    (semSim !== null && semSim < 0.985);

  const iconCheckMs = await checkIconSuggestions(engine, inp, perc, prior, nodes, labelOf);

  const pageSignals = detectPageSignals(retina.title, nodes, opts?.httpStatus, opts?.pdf);

  // Détection sémantique + physique stricte de stagnation / no-op (`webTokens` + `delta8` + parité complète des attributs rendus)
  const { changes: controlChanges, hints: remountedControlChanges } = observeControlChanges(
    prev && (samePageAction || (!prev.action && sameView)) ? prev.world.nodes : undefined, nodes, sameView, labelOf,
    prev?.world.retina, retina,
  );
  const hasChanges = controlChanges.length > 0 || remountedControlChanges.length > 0;
  let noOpAction = false;
  if (!hasChanges && samePageAction && prev?.world && semSim !== null && semSim >= 0.996) {
    const titleUnchanged = (retina.title || '') === (prev.world.title || '');
    const loadingUnchanged = Boolean(loading) === Boolean(prev.world.loading);
    const overlayUnchanged = blockingOverlay === prev.world.blockingOverlay;
    const vvNow = retina.visualViewport;
    const vvPrev = prev.world.visualViewport;
    const scrollUnchanged =
      Math.abs(retina.scroll.y - prev.world.scroll.y) < 4 &&
      Math.abs(retina.scroll.x - prev.world.scroll.x) < 4 &&
      Math.abs(retina.scroll.docHeight - prev.world.scroll.docHeight) < 8 &&
      Math.abs((vvNow?.offsetTop ?? 0) - (vvPrev?.offsetTop ?? 0)) < 4 &&
      Math.abs((vvNow?.offsetLeft ?? 0) - (vvPrev?.offsetLeft ?? 0)) < 4 &&
      Math.abs((vvNow?.scale ?? 1) - (vvPrev?.scale ?? 1)) < 0.02;
    const occUnchanged = occludedCount === prev.world.occludedCount;
    const countUnchanged = n === prev.world.nodes.length;
    const signalsUnchanged =
      (pageSignals?.httpStatus ?? 0) === (prev.world.pageSignals?.httpStatus ?? 0) &&
      Boolean(pageSignals?.antiBot?.blocked) === Boolean(prev.world.pageSignals?.antiBot?.blocked) &&
      Boolean(pageSignals?.consentWall) === Boolean(prev.world.pageSignals?.consentWall) &&
      Boolean(pageSignals?.pdfDocument) === Boolean(prev.world.pageSignals?.pdfDocument) &&
      Boolean(pageSignals?.embeddedPdf) === Boolean(prev.world.pageSignals?.embeddedPdf) &&
      (opts?.pdfState?.activePage ?? 0) === (prev.world.pdf?.activePage ?? 0) &&
      Boolean(opts?.pdfState?.showFullOutline) === Boolean(prev.world.pdf?.showFullOutline) &&
      (opts?.pdfState?.url ?? '') === (prev.world.pdf?.url ?? '') &&
      retina.nativeWebMcp.length === prev.world.nativeWebMcp.length;
    let anyDelta = false;
    let anyCtrlChanged = false;
    if (titleUnchanged && loadingUnchanged && overlayUnchanged && scrollUnchanged && occUnchanged && countUnchanged && signalsUnchanged) {
      for (let i = 0; i < n; i++) {
        const nd = nodes[i];
        const pNode = prev.world.nodes[i];
        if (
          !pNode ||
          nd.atom.backendId !== pNode.atom.backendId ||
          nd.atom.tag !== pNode.atom.tag ||
          nd.atom.roleAttr !== pNode.atom.roleAttr ||
          nd.atom.inputType !== pNode.atom.inputType ||
          nd.atom.zPlane !== pNode.atom.zPlane ||
          nd.atom.fixedRootId !== pNode.atom.fixedRootId ||
          nd.atom.occluded !== pNode.atom.occluded ||
          nd.atom.opticallyInvisible !== pNode.atom.opticallyInvisible ||
          nd.atom.inViewport !== pNode.atom.inViewport ||
          nd.interactive !== pNode.interactive ||
          nd.valueOpticallyHidden !== pNode.valueOpticallyHidden ||
          nd.atom.ariaLabelOnly !== pNode.atom.ariaLabelOnly ||
          nd.atom.valeur !== pNode.atom.valeur ||
          nd.liveValue !== pNode.liveValue ||
          nd.atom.texte !== pNode.atom.texte ||
          nd.atom.placeholder !== pNode.atom.placeholder ||
          nd.atom.ariaValuenow !== pNode.atom.ariaValuenow ||
          nd.atom.ariaValuetext !== pNode.atom.ariaValuetext ||
          nd.atom.ariaPressed !== pNode.atom.ariaPressed ||
          nd.atom.href !== pNode.atom.href ||
          nd.atom.imgSrc !== pNode.atom.imgSrc ||
          nd.atom.optique.strikethrough !== pNode.atom.optique.strikethrough ||
          nd.atom.disabled !== pNode.atom.disabled ||
          nd.atom.checked !== pNode.atom.checked ||
          nd.atom.indeterminate !== pNode.atom.indeterminate ||
          nd.atom.expanded !== pNode.atom.expanded ||
          nd.atom.selected !== pNode.atom.selected ||
          nd.atom.required !== pNode.atom.required ||
          nd.atom.invalid !== pNode.atom.invalid ||
          nd.atom.invalidExplicit !== pNode.atom.invalidExplicit ||
          nd.guard.requiresConfirmation !== pNode.guard.requiresConfirmation ||
          nd.guard.isInvalid !== pNode.guard.isInvalid ||
          nd.guard.isDisabled !== pNode.guard.isDisabled ||
          nd.guard.isLoading !== pNode.guard.isLoading ||
          Math.abs(nd.atom.vpRect[0] - pNode.atom.vpRect[0]) > 2 ||
          Math.abs(nd.atom.vpRect[1] - pNode.atom.vpRect[1]) > 2 ||
          Math.abs(nd.atom.vpRect[2] - pNode.atom.vpRect[2]) > 2 ||
          Math.abs(nd.atom.vpRect[3] - pNode.atom.vpRect[3]) > 2
        ) {
          anyCtrlChanged = true;
          break;
        }
        if (!nd.atom.occluded && nd.delta8 !== 'UNCHANGED' && nd.deltaConf >= 0.55) {
          anyDelta = true;
          break;
        }
      }
      if (!anyDelta && !anyCtrlChanged) {
        noOpAction = true;
      }
    }
  }

  const occludedMask = nodes.map(nd => Boolean(nd.atom.occluded || nd.atom.opticallyInvisible));
  return {
    url: retina.url,
    title: retina.title,
    viewport: retina.viewport,
    deviceViewport: retina.deviceViewport,
    ...(retina.visualViewport ? { visualViewport: retina.visualViewport } : {}),
    scroll: retina.scroll,
    dpr: retina.dpr,
    scene12,
    sceneConf: bestSP,
    nodes,
    edges,
    perception: perc,
    retina,
    temporalMode: perc.temporalMode,
    semanticSimilarity: semSim !== null ? Math.round(semSim * 10000) / 10000 : null,
    pageChanged,
    noOpAction,
    ...(controlChanges.length ? { controlChanges } : {}),
    ...(remountedControlChanges.length ? { remountedControlChanges } : {}),
    ...(hasChanges ? { controlChangeSource: samePageAction ? 'action' : 'observation' } as const : {}),
    potionLoaded: engine.potionLoaded,
    hasScrim,
    occludedCount,
    occludedByOverlayCount: occludedByZ1Count,
    blockingOverlay,
    loading,
    security: retina.champ.security,
    ...(pageSignals ? { pageSignals } : {}),
    ...(opts?.pdfState ? { pdf: opts.pdfState } : {}),
    nativeWebMcp: retina.nativeWebMcp,
    // Include work overlapped with navigation, even on a tensor mismatch.
    inferMs: perc.inferMs + iconCheckMs + (prepared?.prediction.inferMs ?? 0),
    captureMs: retina.captureMs + (prepared?.captureMs ?? 0),
    timestampMs: Date.now(),
    labelOf,
    matchAnchor128: (vec128, minSim = 0.72) => {
      return findBestAnchor128Match(vec128, perc, { minSimilarity: minSim, occludedMask });
    },
    similarTo: (idx, opts) => {
      return findSimilarNodesByAnchor128(idx, perc, { ...opts, occludedMask });
    },
  };
}

