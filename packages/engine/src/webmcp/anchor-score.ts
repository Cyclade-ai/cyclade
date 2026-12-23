/**
 * CYCLADE WEBMCP — SemanticAnchor scoring & resolution (`SemanticAnchor -> CycladeNode`, ~1 ms CPU).
 */

import { cosineAnchor128, cosineVec } from '../brain/cyclade1';
import type { CycladeWorld } from '../brain/world';
import { foldLabel as fold, normalizeLabel } from '../labels';
import { TypeArete } from '../retina/gestalt';
import type { AtomeVisuel } from '../retina/physics';
import { isInOverlay } from '../shared/regions';
import {
  formatHealTopCandidates,
  relativeMatcher,
  resolveDynamicAnchor,
  unresolvedResult,
} from './anchor-dynamic';
import {
  CALENDAR_DAY_RE,
  ROLE_GROUP_COMPAT,
  choiceHint,
  compareCalendarMonthOrder,
  computeSiblingOrdinals,
  findSpatialFieldLabel,
  indexedCheckHint,
  isCalendarDayGridPlane,
  isHeadingLikeParentNode,
  matchesRoleHint,
  nativeChoice,
  radioGroupHint,
  sanitizePhysicalNativeRole,
  textSimilarity,
  visiblePeer,
  type AnchorCandidateScore,
  type AnchorResolutionResult,
} from './anchor-learn';
import { linkedRecordTitle, locateRow } from './row-anchor';
import type { SemanticAnchor } from './schema-types';

/** Clickable non-commit row action roles that Cyclade-1 may interchange across identical table rows (e.g. `<a href>` styled as a button). */
const ROW_CLICK_ACTION_ROLES: ReadonlySet<string> = new Set([
  'ACTION_BUTTON',
  'PRIMARY_CTA',
  'INLINE_LINK',
  'NAV_LINK',
  'CARD_LINK',
  'ICON_BUTTON',
  'DISCLOSURE_TOGGLE',
  'FILTER_OPTION',
  'FILTER_GROUP',
]);

export function resolveSemanticAnchor(
  anchor: SemanticAnchor,
  world: CycladeWorld,
  opts: {
    minScore?: number;
    minMargin?: number;
    includeOccluded?: boolean;
    /** Restrict validation to the physical control just filled, even if a copy now scores higher. */
    requiredNodeIdx?: number;
    /** One-step continuity when typing hides a previously visible placeholder. */
    filledSource?: AtomeVisuel;
    iconQueryVec256?: Float32Array | null;
    /** Set `true` by `replay.ts` when `anchor.label` was interpolated from `{{input.*}}`. */
    isTemplatedLabel?: boolean;
    /** Document rect of the last focused/filled control (for scoping inline dropdown options). */
    lastFocusRect?: readonly [number, number, number, number] | null;
  } = {},
): AnchorResolutionResult {
  const minScore = opts.minScore ?? 0.78;
  const minMargin = opts.minMargin ?? 0.15;
  const nodes = world.nodes;
  const n = nodes.length;
  const perc = world.perception;

  const linkedLabels = new Map<number, string[]>();
  const linkedHeaders = new Map<number, string[]>();
  const pushMap = (m: Map<number, string[]>, k: number, v: string) => {
    let arr = m.get(k);
    if (!arr) {
      arr = [];
      m.set(k, arr);
    }
    if (!arr.includes(v)) arr.push(v);
  };

  for (const [dst, srcs] of world.edges.labeledBy.entries()) {
    for (const s of srcs) {
      if (!visiblePeer(world, dst, s)) continue;
      const t = nodes[s]?.atom.texte.trim();
      if (t) pushMap(linkedLabels, dst, t);
    }
  }
  for (const [dst, srcs] of world.edges.headedBy.entries()) {
    for (const s of srcs) {
      if (!visiblePeer(world, dst, s)) continue;
      const t = nodes[s]?.atom.texte.trim();
      if (t) pushMap(linkedHeaders, dst, t);
    }
  }
  for (const e of world.retina.graphe.aretes) {
    if (e.type === TypeArete.VISUAL_HEAD && visiblePeer(world, e.dst, e.src)) {
      const t = nodes[e.src]?.atom.texte.trim();
      if (t) pushMap(linkedHeaders, e.dst, t);
    }
  }

  for (let i = 0; i < n; i++) {
    const a = nodes[i].atom;
    if (!a || a.occluded || a.opticallyInvisible) continue;
    const isCtrl = a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable || a.tag === 'TEXTAREA';
    if (!isCtrl || (linkedLabels.get(i)?.length ?? 0) > 0) continue;
    if (a.ariaLabelOnly && a.texte.trim().length > 0) continue;
    if (!a.isNativeInput && a.texte.trim().length > 0) continue;
    const spatial = findSpatialFieldLabel(world, i);
    if (spatial) pushMap(linkedLabels, i, spatial.text);
  }

  const effectiveMode: 'semantic' | 'dynamic_option' | 'dynamic_text' =
    anchor.matchMode ??
    (opts.isTemplatedLabel
      ? anchor.zoneHint === 'overlay' || anchor.roleHint === 'option'
        ? 'dynamic_option'
        : 'dynamic_text'
      : 'semantic');
  const row = anchor.relativeTo?.relation === 'SAME_ROW' ? locateRow(world, anchor.relativeTo) : undefined;
  if (row && 'error' in row) {
    const reason =
      row.error === 'row_missing'
        ? 'No visible table row has the requested reference.'
        : 'Multiple visible rows have the requested reference. Refusing to choose by position.';
    return unresolvedResult(anchor, reason, { cause: row.error });
  }
  let matchesRelative = relativeMatcher(world, anchor.relativeTo);
  const rel = anchor.relativeTo;
  if (
    rel?.relation === 'LABELS_CONTROL' &&
    /^(checkbox|radio)$/.test(anchor.roleHint ?? '') &&
    (rel.containsDynamic || (rel.containsText && !rel.containsText.includes('|'))) &&
    nodes.some((nd) => nd.paintedCheckLabel !== undefined && matchesRelative?.(nd.idx))
  ) {
    const key = normalizeLabel(rel.containsDynamic ?? rel.containsText ?? '');
    const matches = nodes.filter(
      ({ atom, idx }) =>
        matchesRelative?.(idx) &&
        atom.inViewport &&
        !atom.occluded &&
        !atom.opticallyInvisible &&
        matchesRoleHint(atom, anchor.roleHint!) &&
        normalizeLabel(world.labelOf(idx)) === key,
    );
    if (!key || matches.length !== 1) {
      return unresolvedResult(anchor, 'Expected one visible matching check label.');
    }
    matchesRelative = (i) => i === matches[0].idx;
  }
  if (row) {
    const labels = new Set([anchor.label, ...(anchor.aliases ?? [])].filter(Boolean).map(normalizeLabel));
    const controls = nodes.filter(
      ({ atom, idx, interactive }) => row.matches(idx) && (anchor.roleHint ? matchesRoleHint(atom, anchor.roleHint) : interactive),
    );
    const exact = controls.filter(({ atom, idx }) =>
      [world.labelOf(idx), atom.texte, atom.placeholder, ...(linkedLabels.get(idx) ?? [])].some(
        (value) => value && labels.has(normalizeLabel(value)),
      ),
    );
    if (exact.length !== 1) {
      const reason = exact.length
        ? 'Ambiguous controls in the requested row. Refusing to choose by position.'
        : 'The row is present but its control changed. Verify the current action before repairing.';
      return unresolvedResult(anchor, reason, {
        cause: 'control_changed',
        topCandidates: (exact.length ? exact : controls).slice(0, 5).map((node) => ({
          handle: '@' + node.idx,
          score: 0,
          role40: node.role40,
          causal8: node.causal8,
          label: world.labelOf(node.idx).slice(0, 100),
          text: node.atom.texte.slice(0, 80),
        })),
      });
    }
    const idx = exact[0].idx;
    matchesRelative = (i) => i === idx;
  }
  const rowExactMatched = Boolean(row);
  const wantedChoice = choiceHint(anchor);
  let verifiedTitle: string | undefined;
  if (anchor.stableAttrHint?.startsWith('row-check=')) {
    const matches = nodes.filter(
      ({ atom }) => nativeChoice(atom) === 'CHECKBOX_SWITCH' && indexedCheckHint(atom) === anchor.stableAttrHint,
    );
    const target = matches.length === 1 ? matches[0] : undefined;
    if (target && !target.atom.disabled && (!matchesRelative || matchesRelative(target.idx))) {
      verifiedTitle = linkedRecordTitle(world, target);
    }
    if (
      !target ||
      wantedChoice !== 'CHECKBOX_SWITCH' ||
      !verifiedTitle ||
      normalizeLabel(verifiedTitle) !== normalizeLabel(anchor.label)
    ) {
      return unresolvedResult(anchor, 'Expected one active checkbox with the same visible record name.', {
        cause: 'control_changed',
      });
    }
    matchesRelative = (i) => i === target.idx;
  }
  if (anchor.stableAttrHint?.startsWith('radio-group=')) {
    const key = normalizeLabel(anchor.label);
    const matches = nodes.filter(
      ({ atom, idx }) =>
        nativeChoice(atom) === 'RADIO_OPTION' &&
        atom.inViewport &&
        !atom.occluded &&
        !atom.opticallyInvisible &&
        (!matchesRelative || matchesRelative(idx)) &&
        normalizeLabel(atom.texte) === key &&
        radioGroupHint(atom) === anchor.stableAttrHint,
    );
    if (wantedChoice !== 'RADIO_OPTION' || !key || matches.length !== 1 || matches[0].atom.disabled) {
      return unresolvedResult(anchor, 'Expected one active radio with the recorded label and group.', {
        cause: 'control_changed',
      });
    }
    matchesRelative = (i) => i === matches[0].idx;
  }
  if (effectiveMode === 'dynamic_option' || effectiveMode === 'dynamic_text') {
    return resolveDynamicAnchor(anchor, world, effectiveMode, opts, linkedLabels, matchesRelative);
  }

  const siblingOrdinals = computeSiblingOrdinals(world);
  const domNameCounts = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    const a = nodes[i].atom;
    if (!a || a.occluded || a.opticallyInvisible || a.tag.startsWith('::')) continue;
    const dn = a.domName?.trim().toLowerCase();
    if (dn) domNameCounts.set(dn, (domNameCounts.get(dn) ?? 0) + 1);
  }
  const hasAnchorVec = Boolean(anchor.anchor128 && anchor.anchor128.length === 128);
  const queryVec = hasAnchorVec ? Float32Array.from(anchor.anchor128!) : null;
  const labelTerms = [anchor.label, ...(anchor.aliases ?? [])].filter((s) => Boolean(s && s.trim()));
  const wantSection = anchor.section ? fold(anchor.section) : '';
  const wantZone = anchor.zoneHint ? anchor.zoneHint.toLowerCase() : '';
  const wantPlaceholder = anchor.placeholderHint ? anchor.placeholderHint.trim() : '';
  const hasRelative = Boolean(matchesRelative);

  const parsedStableAttr = anchor.stableAttrHint
    ? (() => {
        const eq = anchor.stableAttrHint.indexOf('=');
        if (eq <= 0) return null;
        return {
          k: anchor.stableAttrHint.slice(0, eq).trim().toLowerCase(),
          v: anchor.stableAttrHint.slice(eq + 1).trim().toLowerCase(),
        };
      })()
    : null;

  interface RawFeature {
    nodeIdx: number;
    anchor128Cos: number | null;
    labelScore: number;
    hasOwnText: boolean;
    placeholderScore: number;
    hasOwnPlaceholder: boolean;
    normRoleScore: number;
    sectionScore: number;
    hasOwnSection: boolean;
    isOverlayZone: boolean;
    isAdjacentMainRailDrift: boolean;
    relativeScore: number;
    causalScore: number;
    attrBonus: number;
    attrMatched: boolean;
    hasOwnDomName: boolean;
    siblingMatched: boolean;
    siblingMismatched: boolean;
    r40Conf: number;
    text: string;
    role40: string;
    causal8: string;
  }

  const rawFeatures: RawFeature[] = [];
  let bestRoleCompatLabelScore = 0;
  let bestRoleCompatPlaceholderScore = 0;
  let bestRoleCompatSectionScore = 0;
  let labelCompeteCount = 0;
  let anyOverlayMatch = false;
  let anyNameAttrMatched = false;

  for (let i = 0; i < n; i++) {
    if (opts.requiredNodeIdx !== undefined && i !== opts.requiredNodeIdx) continue;
    const nd = nodes[i];
    const a = nd.atom;
    if (!a || a.tag.startsWith('::')) continue;
    if (a.opticallyInvisible || (a.scrollClippedOut && !opts.includeOccluded) || (a.occluded && !opts.includeOccluded)) continue;
    if (matchesRelative && !matchesRelative(i)) continue;
    if (a.vpRect[2] < 3 || a.vpRect[3] < 3) continue;

    if (wantedChoice && a.isNativeCheckRadio && nativeChoice(a) !== wantedChoice) continue;
    const r40 = wantedChoice && a.isNativeCheckRadio ? wantedChoice : sanitizePhysicalNativeRole(a, nd.role40);
    const r40Conf = nd.roleConf;
    const c8 = nd.causal8;
    const regName = nd.region8;
    const rLow = regName.toLowerCase();
    const isOverlayZone = isInOverlay(nd);

    let anchor128Cos: number | null = null;
    if (queryVec && i < perc.numNodes) {
      anchor128Cos = Math.max(0, cosineAnchor128(queryVec, 0, perc.anchor128, i * 128));
    }

    const worldLbl = world.labelOf(i);
    const source = opts.filledSource;
    const priorPlaceholder =
      source &&
      opts.requiredNodeIdx === i &&
      source.backendId > 0 &&
      source.backendId === a.backendId &&
      source.frameId === a.frameId &&
      source.frameSessionId === a.frameSessionId &&
      source.inViewport &&
      !source.occluded &&
      !source.opticallyInvisible &&
      a.inViewport &&
      source.tag === 'INPUT' &&
      a.tag === 'INPUT' &&
      a.inputType === source.inputType &&
      /^(?:text|search|)$/.test(a.inputType) &&
      source.placeholder &&
      normalizeLabel(source.placeholder) === normalizeLabel(anchor.label) &&
      !worldLbl &&
      !a.texte &&
      !a.placeholder &&
      !linkedLabels.get(i)?.length
        ? source.placeholder
        : '';
    const cleanDomName = a.domName?.trim() || '';
    const isCheckOrRadio =
      a.isNativeCheckRadio ||
      /^(?:radio|checkbox)$/i.test(a.inputType || '') ||
      /^(?:radio|checkbox|switch)$/i.test(a.roleAttr || '');
    const hasExplicitVisibleLabel = Boolean(
      verifiedTitle ||
        a.texte.trim() ||
        (linkedLabels.get(i)?.length ?? 0) > 0 ||
        (worldLbl && worldLbl.trim() && worldLbl.trim() !== (a.placeholder || '').trim()),
    );
    const isSharedDomName = Boolean(cleanDomName && (domNameCounts.get(cleanDomName.toLowerCase()) ?? 0) >= 2);
    // Sibling radios/checkboxes (and controls with explicit visible labels or shared HTML names) share `name="..."`
    // as a group identifier, NOT as a per-control label; keep `domName` only as a fallback for truly unlabeled inputs.
    const includeDomName = Boolean(
      cleanDomName &&
        !isCheckOrRadio &&
        !hasExplicitVisibleLabel &&
        !(isSharedDomName && (a.placeholder?.trim() || a.ariaValuetext?.trim())),
    );
    const nodeTexts = [
      worldLbl,
      verifiedTitle,
      priorPlaceholder,
      a.texte,
      a.placeholder,
      a.ariaValuetext,
      includeDomName ? cleanDomName : '',
      ...(linkedLabels.get(i) ?? []),
    ].filter((s): s is string => Boolean(s && s.trim()));

    let labelScore = 0;
    for (const want of labelTerms) {
      for (const cand of nodeTexts) {
        const s = textSimilarity(want, cand);
        if (s > labelScore) labelScore = s;
      }
    }
    if (
      labelScore < 0.35 &&
      opts.iconQueryVec256 &&
      i < perc.numNodes &&
      (r40 === 'ICON_BUTTON' || r40 === 'OBSTACLE_EXIT' || (nodeTexts.length === 0 && nd.interactive))
    ) {
      const iconSim = Math.max(0, cosineVec(opts.iconQueryVec256, 0, perc.iconAlign256, i * 256, 256));
      if (iconSim > 0.25) {
        const mapped = Math.min(0.95, 0.45 + ((iconSim - 0.25) / 0.6) * 0.5);
        if (mapped > labelScore) labelScore = mapped;
      }
    }

    const hasOwnPlaceholder = Boolean(a.placeholder && a.placeholder.trim().length > 0);
    const placeholderScore = wantPlaceholder && hasOwnPlaceholder ? textSimilarity(wantPlaceholder, a.placeholder) : 0;

    let roleScore = 0;
    let roleChecks = 0;
    if (anchor.role40) {
      roleChecks++;
      if (r40 === anchor.role40) roleScore += 1.0;
      else if (ROLE_GROUP_COMPAT[anchor.role40]?.has(r40)) roleScore += 0.78;
      else if (rowExactMatched && ROW_CLICK_ACTION_ROLES.has(anchor.role40) && ROW_CLICK_ACTION_ROLES.has(r40)) {
        roleScore += 0.85;
      } else if (
        rowExactMatched &&
        Boolean(anchor.roleHint) &&
        matchesRoleHint(a, anchor.roleHint!) &&
        anchor.role40 !== 'COMMIT_CTA'
      ) {
        roleScore += 0.78;
      } else if (
        a.isNativeLink &&
        ((anchor.role40 === 'ACTION_BUTTON' && r40 === 'INLINE_LINK') ||
          (anchor.role40 === 'INLINE_LINK' && r40 === 'ACTION_BUTTON'))
      ) {
        roleScore += 0.78;
      } else if (ROLE_GROUP_COMPAT.FORM_FIELD.has(anchor.role40) && ROLE_GROUP_COMPAT.FORM_FIELD.has(r40)) roleScore += 0.85;
      else if (anchor.role40.endsWith('_INPUT') && r40.endsWith('_INPUT')) roleScore += 0.8;
    } else if (anchor.roleGroup) {
      roleChecks++;
      const compat = ROLE_GROUP_COMPAT[anchor.roleGroup];
      if (r40 === anchor.roleGroup) roleScore += 1.0;
      else if (compat?.has(r40)) roleScore += 0.92;
    }
    if (anchor.roleHint) {
      roleChecks++;
      if (matchesRoleHint(a, anchor.roleHint)) roleScore += 1.0;
    }
    if (anchor.inputKind) {
      roleChecks++;
      const it = (a.inputType || '').toLowerCase();
      if (it === anchor.inputKind.toLowerCase()) roleScore += 1.0;
      else if (anchor.inputKind === 'currency' && (r40 === 'NUMERIC_CURRENCY_INPUT' || it === 'number' || it === 'text')) roleScore += 0.8;
      else if (anchor.inputKind === 'search' && (r40 === 'SEARCH_INPUT' || it === 'search' || it === 'text')) roleScore += 0.85;
    }
    const normRoleScore = roleChecks > 0 ? roleScore / roleChecks : 0.6;

    let sectionScore = 0.5;
    let hasOwnSection = false;
    let isAdjacentMainRailDrift = false;
    if (wantSection) {
      const hdrs = [...(linkedHeaders.get(i) ?? [])];
      const p2d = nd.parent2d;
      if (p2d >= 0 && p2d < n && p2d !== i && visiblePeer(world, i, p2d)) {
        const pNd = nodes[p2d];
        const pTxt = isHeadingLikeParentNode(pNd) ? pNd.atom.texte.trim() : '';
        if (pTxt) hdrs.push(pTxt);
      }
      hasOwnSection = hdrs.length > 0;
      let bestH = 0;
      for (const h of hdrs) bestH = Math.max(bestH, textSimilarity(wantSection, h));
      sectionScore = bestH;
    } else if (wantZone) {
      const zoneMatched =
        (wantZone === 'nav' && (rLow === 'top_bar' || rLow === 'left_rail')) ||
        (wantZone === 'overlay' && isOverlayZone) ||
        (wantZone === 'panel' && (rLow === 'panel' || rLow === 'right_rail' || a.zPlane >= 1)) ||
        (wantZone === 'right_rail' && (rLow === 'right_rail' || rLow === 'panel')) ||
        (wantZone === 'left_rail' && rLow === 'left_rail') ||
        (wantZone === 'main' && (rLow === 'main_stage' || a.isMainContent)) ||
        rLow.includes(wantZone);
      sectionScore = zoneMatched ? 1.0 : 0.25;
      const isMainOrRail = (z: string) =>
        z === 'main' || z === 'main_stage' || z === 'left_rail' || z === 'right_rail' || z === 'panel';
      if (!zoneMatched && !isOverlayZone && isMainOrRail(wantZone) && isMainOrRail(rLow)) {
        isAdjacentMainRailDrift = true;
      }
    }

    const relativeScore = hasRelative ? 1 : 0;

    let causalScore = 0.5;
    if (anchor.causalEffect) {
      if (c8 === anchor.causalEffect) causalScore = 1.0;
      else if (c8 === 'COMMIT_ACTION' || anchor.causalEffect === 'COMMIT_ACTION') causalScore = 0.15;
      else if (ROLE_GROUP_COMPAT.FORM_FIELD.has(r40) || (anchor.role40 && ROLE_GROUP_COMPAT.FORM_FIELD.has(anchor.role40))) {
        causalScore = 0.55;
      } else {
        causalScore = 0.25;
      }
    }

    let attrBonus = 0;
    let attrMatched = false;
    if (parsedStableAttr && parsedStableAttr.v) {
      const { k, v } = parsedStableAttr;
      if (k === 'name' && (a.domName || '').toLowerCase() === v) {
        attrBonus = 0.09;
        attrMatched = true;
        if (normRoleScore >= 0.72) anyNameAttrMatched = true;
      } else if (k === 'autocomplete' && (a.autocomplete || '').toLowerCase() === v) {
        attrBonus = 0.09;
        attrMatched = true;
      } else if (k === 'type' && (a.inputType || '').toLowerCase() === v) {
        attrBonus = 0.05;
        attrMatched = true;
      } else if (k === 'haspopup' && (a.hasPopup || '').toLowerCase() === v) {
        attrBonus = 0.04;
        attrMatched = true;
      }
    }

    let siblingMatched = false;
    let siblingMismatched = false;
    if (anchor.siblingIndex !== undefined && !rowExactMatched) {
      const liveSib = siblingOrdinals.get(i);
      if (liveSib && liveSib.count >= 2) {
        if (liveSib.index === anchor.siblingIndex) siblingMatched = true;
        else siblingMismatched = true;
      }
    }

    if (normRoleScore >= 0.72) {
      if (labelScore > bestRoleCompatLabelScore) bestRoleCompatLabelScore = labelScore;
      if (labelScore >= 0.65) labelCompeteCount++;
      if (placeholderScore > bestRoleCompatPlaceholderScore) bestRoleCompatPlaceholderScore = placeholderScore;
      if (labelTerms.length === 0 || labelScore >= 0.6) {
        if (sectionScore > bestRoleCompatSectionScore) bestRoleCompatSectionScore = sectionScore;
        if (isOverlayZone) anyOverlayMatch = true;
      }
    }

    rawFeatures.push({
      nodeIdx: i,
      anchor128Cos,
      labelScore,
      hasOwnText: nodeTexts.length > 0,
      placeholderScore,
      hasOwnPlaceholder,
      normRoleScore,
      sectionScore,
      hasOwnSection,
      isOverlayZone,
      isAdjacentMainRailDrift,
      relativeScore,
      causalScore,
      attrBonus,
      attrMatched,
      hasOwnDomName: Boolean(a.domName && a.domName.trim().length > 0),
      siblingMatched,
      siblingMismatched,
      r40Conf,
      text: (a.texte || a.placeholder || a.domName || '').slice(0, 80),
      role40: r40,
      causal8: c8,
    });
  }

  let remoteCopies: Set<number> | undefined;
  let ambiguousSearch = false;
  if (anchor.inputKind === 'search' && parsedStableAttr?.k === 'name' && wantZone && !wantSection && !hasRelative) {
    const peers = rawFeatures.filter((f) => {
      const node = nodes[f.nodeIdx];
      return f.attrMatched && f.labelScore === 1 && f.normRoleScore === 1 && node.atom.isNativeInput && node.atom.inputType === 'search';
    });
    if (peers.length > 1) {
      const visible = peers.filter((f) => nodes[f.nodeIdx].atom.inViewport);
      const match = visible.length === 1 && visible[0].sectionScore === 1 ? visible[0] : null;
      const current = match && nodes[match.nodeIdx].atom;
      if (
        current &&
        peers.every((f) => {
          const { atom, guard } = nodes[f.nodeIdx];
          if (guard?.requiresConfirmation) return false;
          if (f === match) return true;
          const outsideMain = wantZone === 'main' && current.isMainContent && !atom.isMainContent;
          return (
            (f.sectionScore < 0.5 || outsideMain) &&
            atom.frameId === current.frameId &&
            atom.frameSessionId === current.frameSessionId &&
            atom.zPlane === current.zPlane
          );
        })
      ) {
        remoteCopies = new Set(peers.filter((f) => f !== match).map((f) => f.nodeIdx));
      } else {
        ambiguousSearch = true;
      }
    }
  }

  const candidates: AnchorCandidateScore[] = [];
  for (const f of rawFeatures) {
    if (remoteCopies?.has(f.nodeIdx)) continue;
    let disambigDelta = f.siblingMatched
      ? 0.06
      : f.siblingMismatched && (labelCompeteCount >= 2 || f.labelScore < 0.85)
        ? -0.04
        : 0;
    if (wantPlaceholder) {
      if (f.placeholderScore >= 0.75) disambigDelta += 0.06 * f.placeholderScore;
      else if (f.hasOwnPlaceholder && f.placeholderScore < 0.3 && bestRoleCompatPlaceholderScore >= 0.75) {
        disambigDelta -= 0.05;
      }
    }
    if (parsedStableAttr?.k === 'name' && anyNameAttrMatched && !f.attrMatched && f.hasOwnDomName) {
      disambigDelta -= 0.05;
    }
    if (wantSection && bestRoleCompatSectionScore >= 0.75) {
      if (f.sectionScore >= 0.75) disambigDelta += 0.08 * f.sectionScore;
      else if (f.hasOwnSection && f.sectionScore < 0.3) disambigDelta -= 0.08;
    }
    if (wantZone === 'overlay' && anyOverlayMatch) {
      disambigDelta += f.isOverlayZone ? 0.07 : -0.07;
    }

    const isUniqueExactRoleMatch =
      labelTerms.length > 0 && labelCompeteCount === 1 && f.labelScore >= 0.92 && f.normRoleScore >= 0.85;
    const sameOverlaySide = wantZone === 'overlay' ? f.isOverlayZone : !f.isOverlayZone;
    const effectiveSectionScore =
      rowExactMatched && isUniqueExactRoleMatch
        ? Math.max(f.sectionScore, 0.85)
        : isUniqueExactRoleMatch && !wantSection && f.isAdjacentMainRailDrift
          ? Math.max(f.sectionScore, 0.72)
          : isUniqueExactRoleMatch &&
              Boolean(wantSection) &&
              bestRoleCompatSectionScore < 0.3 &&
              !f.hasOwnSection &&
              sameOverlaySide &&
              f.causalScore >= 0.5
            ? Math.max(f.sectionScore, 0.5)
            : f.sectionScore;
    const effectiveCausalScore =
      rowExactMatched &&
      isUniqueExactRoleMatch &&
      anchor.causalEffect !== 'COMMIT_ACTION' &&
      f.causal8 !== 'COMMIT_ACTION'
        ? Math.max(f.causalScore, 0.5)
        : f.causalScore;

    const isContradictedSibling =
      labelTerms.length > 0 &&
      bestRoleCompatLabelScore >= 0.65 &&
      (f.labelScore < 0.4 || bestRoleCompatLabelScore - f.labelScore >= 0.35);
    const labelContraPenalty = isContradictedSibling && f.hasOwnText ? -0.07 : 0;

    const sNoEmbed =
      (hasRelative
        ? 0.32 * f.labelScore + 0.24 * f.normRoleScore + 0.24 * f.relativeScore + 0.1 * effectiveSectionScore + 0.1 * effectiveCausalScore
        : 0.42 * f.labelScore + 0.3 * f.normRoleScore + 0.14 * effectiveSectionScore + 0.14 * effectiveCausalScore) +
      f.attrBonus +
      disambigDelta +
      labelContraPenalty;

    let score: number;
    if (f.anchor128Cos !== null) {
      const sJoint =
        (hasRelative
          ? 0.35 * f.anchor128Cos + 0.22 * f.labelScore + 0.16 * f.normRoleScore + 0.17 * f.relativeScore + 0.05 * effectiveSectionScore + 0.05 * effectiveCausalScore
          : 0.42 * f.anchor128Cos + 0.26 * f.labelScore + 0.18 * f.normRoleScore + 0.07 * effectiveSectionScore + 0.07 * effectiveCausalScore) +
        f.attrBonus +
        disambigDelta +
        labelContraPenalty;
      const relOk = !hasRelative || f.relativeScore >= 0.85;
      const sSemanticRescue =
        f.labelScore >= 0.85 && f.normRoleScore >= 0.85 && relOk
          ? sNoEmbed * (f.anchor128Cos >= 0.2 ? 0.98 : 0.94)
          : 0;
      const allowEmbedRescue = !isContradictedSibling && bestRoleCompatLabelScore < 0.65;
      const sEmbedRescue =
        allowEmbedRescue && f.anchor128Cos >= 0.72 && f.normRoleScore >= 0.8 && relOk
          ? 0.62 * f.anchor128Cos + 0.24 * f.normRoleScore + 0.14 * effectiveCausalScore + f.attrBonus + disambigDelta
          : 0;
      score = Math.max(sJoint, sSemanticRescue, sEmbedRescue);
    } else {
      score = sNoEmbed;
    }
    score = Math.max(0, Math.min(1.0, score * (0.94 + 0.06 * Math.min(1, f.r40Conf))));

    if (score >= 0.25) {
      candidates.push({
        nodeIdx: f.nodeIdx,
        score: Math.round(score * 10000) / 10000,
        anchor128Cos: f.anchor128Cos !== null ? Math.round(f.anchor128Cos * 10000) / 10000 : null,
        labelScore: Math.round(f.labelScore * 1000) / 1000,
        roleScore: Math.round(f.normRoleScore * 1000) / 1000,
        sectionScore: Math.round(f.sectionScore * 1000) / 1000,
        relativeScore: Math.round(f.relativeScore * 1000) / 1000,
        causalScore: Math.round(f.causalScore * 1000) / 1000,
        text: f.text,
        role40: f.role40,
        causal8: f.causal8,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  let top = candidates[0];
  let second = candidates[1];

  const anchorDayFold = fold(anchor.label);
  let calendarDayResolved = false;
  if (top && second && CALENDAR_DAY_RE.test(anchorDayFold) && top.labelScore >= 0.9 && second.labelScore >= 0.9) {
    const topNd = nodes[top.nodeIdx];
    const secNd = nodes[second.nodeIdx];
    const bothSafeNonCommit =
      Boolean(topNd && secNd) &&
      !topNd.guard?.requiresConfirmation &&
      !secNd.guard?.requiresConfirmation &&
      top.causal8 !== 'COMMIT_ACTION' &&
      second.causal8 !== 'COMMIT_ACTION';
    if (bothSafeNonCommit && isCalendarDayGridPlane(world, topNd.atom.zPlane)) {
      const readingOrderCmp = (aIdx: number, bIdx: number): number =>
        compareCalendarMonthOrder(nodes[aIdx].atom.docRect, nodes[bIdx].atom.docRect);
      if (top.score - second.score < 0.05 && readingOrderCmp(second.nodeIdx, top.nodeIdx) < 0) {
        const topSib = siblingOrdinals.get(top.nodeIdx);
        const topExplicitSibMatch = anchor.siblingIndex !== undefined && topSib?.index === anchor.siblingIndex;
        if (!topExplicitSibMatch) {
          candidates[0] = second;
          candidates[1] = top;
          top = candidates[0];
          second = candidates[1];
        }
      }
      const calMargin = top.score - second.score;
      const topPrecedesSecond = readingOrderCmp(top.nodeIdx, second.nodeIdx) < 0;
      if (top.score >= Math.max(minScore, 0.82) && (calMargin >= 0.04 || topPrecedesSecond)) {
        calendarDayResolved = true;
      }
    }
  }

  const topScore = top?.score ?? 0;
  const secondScore = second?.score ?? 0;
  const margin = top ? topScore - secondScore : 0;

  const resolved =
    Boolean(top) &&
    !ambiguousSearch &&
    topScore >= minScore &&
    (margin >= minMargin ||
      (!second && topScore >= minScore) ||
      (opts.minMargin === undefined && topScore >= 0.94 && margin >= 0.06) ||
      (opts.minMargin === undefined && calendarDayResolved));

  if (resolved && top) {
    return {
      resolved: true,
      nodeIdx: top.nodeIdx,
      atom: nodes[top.nodeIdx]?.atom ?? null,
      score: topScore,
      secondScore,
      margin: Math.round(margin * 10000) / 10000,
      candidates: candidates.slice(0, 5),
    };
  }

  const reason = ambiguousSearch
    ? `Ambiguity detected between named search fields for "${anchor.label}" — refused to guess`
    : !top
      ? `No candidate found for anchor "${anchor.label}"`
      : topScore < minScore
        ? `Insufficient confidence (${topScore.toFixed(3)} < ${minScore}) for "${anchor.label}"`
        : `Ambiguity detected (margin ${margin.toFixed(3)} < ${minMargin} between @${top.nodeIdx} and @${second?.nodeIdx}) — refused to guess`;

  return unresolvedResult(anchor, reason, {
    score: topScore,
    secondScore,
    margin: Math.round(margin * 10000) / 10000,
    candidates: candidates.slice(0, 5),
    topCandidates: formatHealTopCandidates(world, candidates, linkedLabels),
  });
}
