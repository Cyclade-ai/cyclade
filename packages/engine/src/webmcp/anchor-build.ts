/**
 * CYCLADE WEBMCP — Live `CycladeNode -> SemanticAnchor` builder (with `anchor128` & `iconAlign256`).
 */

import type { CycladeWorld } from '../brain/world';
import { foldLabel as fold, normalizeLabel } from '../labels';
import { TypeArete } from '../retina/gestalt';
import { isInOverlay } from '../shared/regions';
import {
  computeSiblingOrdinals,
  findSpatialFieldLabel,
  indexedCheckHint,
  isHeadingLikeParentNode,
  learnSameEntityRelativeTo,
  radioGroupHint,
  sanitizePhysicalNativeRole,
} from './anchor-learn';
import { learnRow, linkedRecordTitle } from './row-anchor';
import { detectLiteralSecret } from './schema-regex';
import type { SemanticAnchor } from './schema-types';

function l2NormalizeRounded(src: ArrayLike<number>, offset: number, dim: number): number[] | undefined {
  let norm2 = 0;
  for (let d = 0; d < dim; d++) norm2 += src[offset + d] * src[offset + d];
  const inv = norm2 > 1e-12 ? 1 / Math.sqrt(norm2) : 0;
  if (inv <= 0) return undefined;
  const out = new Array<number>(dim);
  for (let d = 0; d < dim; d++) out[d] = Math.round(src[offset + d] * inv * 10000) / 10000;
  return out;
}

/** Construit une `SemanticAnchor` riche (incluant `anchor128` 128-D) depuis un nœud live `CycladeWorld`. */
export function buildSemanticAnchorFromNode(
  world: CycladeWorld,
  nodeIdx: number,
  extra?: { aliases?: string[]; relativeTo?: SemanticAnchor['relativeTo']; taintedValues?: ReadonlySet<string> },
): SemanticAnchor {
  const nd = world.nodes[nodeIdx];
  const a = nd?.atom;

  let role40: string = nd?.role40 ?? 'ACTION_BUTTON';
  const causalEffect: string = nd?.causal8 ?? 'NO_EFFECT';
  const anchor128 = nd && nd.anchor128.length === 128 ? l2NormalizeRounded(nd.anchor128, 0, 128) : undefined;
  const iconBuf = world.perception?.iconAlign256;
  const iconAlign256 =
    nd &&
    iconBuf &&
    iconBuf.length >= (nodeIdx + 1) * 256 &&
    (role40 === 'ICON_BUTTON' || role40 === 'OBSTACLE_EXIT' || (!a?.texte.trim() && nd.interactive))
      ? l2NormalizeRounded(iconBuf, nodeIdx * 256, 256)
      : undefined;

  role40 = sanitizePhysicalNativeRole(a, role40);

  const isCtrl = Boolean(
    a && (a.isNativeInput || a.isNativeSelect || a.isNativeCheckRadio || a.isEditable || a.tag === 'TEXTAREA'),
  );
  const normPh = a?.placeholder ? fold(a.placeholder) : '';
  let sharedPlaceholder = false;
  if (isCtrl && normPh) {
    let phCount = 0;
    for (const other of world.nodes) {
      if (!other.atom || other.atom.occluded) continue;
      if (other.atom.placeholder && fold(other.atom.placeholder) === normPh) {
        phCount++;
        if (phCount >= 2) {
          sharedPlaceholder = true;
          break;
        }
      }
    }
  }
  const explicitAriaLabel =
    a?.ariaLabelOnly && a.texte.trim() && (!sharedPlaceholder || fold(a.texte) !== normPh)
      ? a.texte.trim()
      : '';
  let linkedFieldLabel = '';
  if (isCtrl) {
    for (const srcIdx of world.edges.labeledBy.get(nodeIdx) ?? []) {
      const srcNd = world.nodes[srcIdx];
      const srcAtom = srcNd?.atom;
      if (!srcAtom || srcAtom.occluded || srcAtom.opticallyInvisible) continue;
      if (/^H[12]$/.test(srcAtom.tag) || srcNd.role40 === 'HEADING_MAIN') continue;
      const t = srcAtom.texte.trim();
      if (t.length >= 1 && t.length <= 80 && (!sharedPlaceholder || fold(t) !== normPh)) {
        linkedFieldLabel = t;
        break;
      }
    }
  }
  const worldLbl = (world.labelOf(nodeIdx) || '').trim();
  const normVal = a ? fold(a.valeur || nd?.liveValue || '') : '';
  const worldLblDistinct = Boolean(
    worldLbl && fold(worldLbl) !== normPh && (!normVal || fold(worldLbl) !== normVal),
  );
  const spatialField = isCtrl
    ? findSpatialFieldLabel(world, nodeIdx, sharedPlaceholder ? normPh || undefined : undefined)
    : null;

  let rawLabel = '';
  if (isCtrl && a) {
    if ((a.tag === 'LABEL' || a.isNativeCheckRadio) && a.texte.trim() && (!sharedPlaceholder || fold(a.texte) !== normPh)) {
      rawLabel = a.texte.trim();
    } else if (explicitAriaLabel) {
      rawLabel = explicitAriaLabel;
    } else if (linkedFieldLabel) {
      rawLabel = linkedFieldLabel;
    } else if (worldLblDistinct) {
      rawLabel = worldLbl;
    } else if (spatialField && (sharedPlaceholder || !normPh || spatialField.isFieldLabelRole)) {
      rawLabel = spatialField.text;
    } else {
      rawLabel = worldLbl || a.placeholder || a.domName || a.tag || 'control';
    }
  } else {
    rawLabel =
      (a?.ariaLabelOnly && a.texte.trim()) ||
      worldLbl ||
      a?.placeholder ||
      a?.domName ||
      a?.tag ||
      'control';
  }

  const label = rawLabel.replace(/\s+/g, ' ').trim().slice(0, 100);
  const roleHint = a?.roleAttr
    ? a.roleAttr.toLowerCase()
    : a?.isNativeButton
      ? 'button'
      : a?.isNativeLink
        ? 'link'
        : a?.isNativeSelect
          ? 'select'
          : a?.isNativeCheckRadio
            ? a.inputType || 'checkbox'
            : a?.isNativeInput || a?.isEditable
              ? 'textbox'
              : undefined;

  const cleanAuto = (a?.autocomplete || '').trim().toLowerCase();
  const hasSemanticAuto = Boolean(cleanAuto && cleanAuto !== 'off' && cleanAuto !== 'on' && cleanAuto !== 'nope' && cleanAuto.length <= 32);
  const cleanName = (a?.domName || '').trim();
  const looksHashedName = /(?:[0-9a-f]{8,}|^:r\d+:$|^mui-\d+$|^react-select-\d+)/i.test(cleanName);
  const specificInputType =
    a?.inputType && a.isNativeInput && !/^(?:text|button|submit)$/i.test(a.inputType) ? a.inputType : '';
  const groupHint =
    a?.tag === 'LABEL' && roleHint === 'radio' && label && normalizeLabel(a.texte) === normalizeLabel(label)
      ? radioGroupHint(a)
      : undefined;
  const stableAttrHint =
    groupHint ??
    (hasSemanticAuto
      ? `autocomplete=${cleanAuto}`
      : cleanName && !looksHashedName
        ? `name=${cleanName}`
        : specificInputType
          ? `type=${specificInputType}`
          : a?.hasPopup && a.hasPopup !== 'false'
            ? `haspopup=${a.hasPopup}`
            : undefined);

  const placeholderHint =
    a?.placeholder && a.placeholder.trim().length >= 2 && fold(a.placeholder) !== fold(label)
      ? a.placeholder.replace(/\s+/g, ' ').trim().slice(0, 80)
      : undefined;

  const zoneHint =
    nd && isInOverlay(nd)
      ? 'overlay'
      : nd?.region8 === 'PANEL'
        ? 'panel'
        : nd?.region8 === 'TOP_BAR'
          ? 'top_bar'
          : nd?.region8 === 'LEFT_RAIL'
            ? 'left_rail'
            : nd?.region8 === 'RIGHT_RAIL'
              ? 'right_rail'
              : nd?.region8 === 'BOTTOM_BAR'
                ? 'bottom_bar'
                : nd?.region8 === 'MAIN_STAGE'
                  ? 'main'
                  : undefined;

  let section: string | undefined;
  const headedSrc = world.edges.headedBy.get(nodeIdx)?.[0];
  if (headedSrc !== undefined && world.nodes[headedSrc]?.atom.texte.trim()) {
    section = world.nodes[headedSrc].atom.texte.replace(/\s+/g, ' ').trim().slice(0, 64);
  }
  if (!section && world.retina?.graphe?.aretes) {
    for (const e of world.retina.graphe.aretes) {
      if (e.type === TypeArete.VISUAL_HEAD && e.dst === nodeIdx && e.src !== nodeIdx) {
        const srcNd = world.nodes[e.src];
        const t = srcNd && !srcNd.atom.occluded ? srcNd.atom.texte.replace(/\s+/g, ' ').trim() : '';
        if (t && t.length <= 64 && fold(t) !== fold(label)) {
          section = t;
          break;
        }
      }
    }
  }
  if (!section && nd && nd.parent2d >= 0 && nd.parent2d < world.nodes.length && nd.parent2d !== nodeIdx) {
    const pNd = world.nodes[nd.parent2d];
    const pTxt = isHeadingLikeParentNode(pNd) ? pNd.atom.texte.replace(/\s+/g, ' ').trim() : '';
    if (pTxt && pTxt.length >= 2 && pTxt.length <= 64 && fold(pTxt) !== fold(label)) {
      section = pTxt;
    }
  }

  let autoRelativeTo = !extra?.relativeTo && nd && a?.tableCell ? learnRow(world, nd, extra?.taintedValues) : undefined;
  if (
    !extra?.relativeTo &&
    !autoRelativeTo &&
    nd?.paintedCheckLabel !== undefined &&
    worldLbl &&
    worldLbl.length <= 100 &&
    !/[{}|]/.test(worldLbl) &&
    !detectLiteralSecret(worldLbl) &&
    ![...(extra?.taintedValues ?? [])].some((v) => v && worldLbl.includes(v))
  ) {
    autoRelativeTo = { relation: 'LABELS_CONTROL', containsText: worldLbl };
  }
  const fLabel = fold(label);
  if (!extra?.relativeTo && !autoRelativeTo && !isCtrl) {
    autoRelativeTo = learnSameEntityRelativeTo(world, nodeIdx, role40, fLabel, extra?.taintedValues);
  }

  const sibOrdinal = computeSiblingOrdinals(world).get(nodeIdx);
  const checkHint =
    !extra?.relativeTo && !autoRelativeTo && !stableAttrHint && a?.tag === 'LABEL' && roleHint === 'checkbox' && label === a.tag
      ? indexedCheckHint(a)
      : undefined;
  const title = checkHint && nd ? linkedRecordTitle(world, nd) : undefined;
  const useTitle = title && ![...(extra?.taintedValues ?? [])].some((v) => v && title.includes(v));

  return {
    role40,
    label: useTitle ? title : label,
    ...(extra?.aliases?.length ? { aliases: extra.aliases } : {}),
    ...(roleHint ? { roleHint } : {}),
    ...(a?.inputType && a.isNativeInput ? { inputKind: a.inputType } : {}),
    ...(causalEffect !== 'NO_EFFECT' ? { causalEffect } : {}),
    ...(section && nd?.paintedCheckLabel === undefined ? { section } : {}),
    ...(zoneHint ? { zoneHint } : {}),
    ...(extra?.relativeTo ? { relativeTo: extra.relativeTo } : autoRelativeTo ? { relativeTo: autoRelativeTo } : {}),
    ...(useTitle ? { stableAttrHint: checkHint } : stableAttrHint ? { stableAttrHint } : {}),
    ...(placeholderHint ? { placeholderHint } : {}),
    ...(sibOrdinal ? { siblingIndex: sibOrdinal.index, siblingCount: sibOrdinal.count } : {}),
    ...(anchor128 ? { anchor128 } : {}),
    ...(iconAlign256 ? { iconAlign256 } : {}),
  };
}
