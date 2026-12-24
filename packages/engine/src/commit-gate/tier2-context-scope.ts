import type { CycladeNode, CycladeWorld } from '../brain/world';
import { controlGroups, nativeFieldKind, sensitiveSubmissions, unrenderedFields, type ControlGroup } from '../retina/control-identity';
import {
  ACCOUNT_MANAGEMENT_URL_RE,
  CALENDAR_DAY_CELL_RE,
  CALENDAR_MONTH_OR_WEEKDAY_RE,
  COMMUNICATION_FIELD_META_RE,
  CONSENT_OR_PAY_MODAL_CUE_RE,
  CONTEXTUAL_COMMIT_RE,
  CRITICAL_COMMIT_PROSE_RE,
  CURRENCY_AMOUNT_RE,
  FILTER_OR_GUEST_PICKER_CUE_RE,
  FINANCIAL_INPUT_META_RE,
  FINANCIAL_OR_AUTH_INPUT_META_RE,
  FORM_COMMUNICATION_SUBMIT_RE,
  FREE_COOKIE_BTN_FORBIDDEN_STEM_RE,
  HARD_SPOOFED_MODAL_PROSE_RE,
  HIGH_RISK_PROSE_RE,
  MODAL_COOKIE_BTN_RE,
  NON_SHOP_TRANSACTIONAL_URL_RE,
  NUMERIC_RANGE_FILTER_INPUT_RE,
  OAUTH_OR_ACCOUNT_ACTION_URL_RE,
  OVERLAY_SENSITIVE_INPUT_META_RE,
  PAIRED_COOKIE_SIBLING_BTN_RE,
  PICKER_FORBIDDEN_PROSE_RE,
  POSTAL_OR_LOCATION_LOOKUP_RE,
  PRICE_FILTER_OPTION_RE,
  PRIVATE_TOOL_CONTEXT_RE,
  STRICT_COOKIE_CONTEXT_RE,
  TRANSACTIONAL_URL_RE,
  foldCommitText,
  hasCurrencyChargeProse,
} from './lexicon';
import type { CommitEvalContext } from './types';

const PASSWORD_FIELD_KIND = nativeFieldKind('INPUT', 'password');

/** Detects hidden/unrendered `<input type="password" hidden>` captured by Retina (`unrenderedFields`). */
export function hasUnrenderedPasswordInput(world: CycladeWorld): boolean {
  const map = world.retina?.champ ? unrenderedFields.get(world.retina.champ) : undefined;
  if (!map || map.size === 0) return false;
  for (const kind of map.values()) {
    if (kind === PASSWORD_FIELD_KIND) return true;
  }
  return false;
}

/** Visible financial or auth inputs (password/card/IBAN/amount/donation). */
export function hasFinancialOrAuthInputs(world: CycladeWorld): boolean {
  return world.nodes.some(
    (n) =>
      !n.atom.occluded &&
      !n.atom.opticallyInvisible &&
      !n.atom.scrollClippedOut &&
      n.atom.isNativeInput &&
      FINANCIAL_OR_AUTH_INPUT_META_RE.test(
        `${n.atom.domName} ${n.atom.placeholder} ${n.atom.inputType} ${n.atom.texte}`,
      ),
  );
}

/** Visible financial-only inputs (excludes bare password/login inputs). */
export function hasFinancialInputsOnly(world: CycladeWorld): boolean {
  return world.nodes.some(
    (n) =>
      !n.atom.occluded &&
      !n.atom.opticallyInvisible &&
      !n.atom.scrollClippedOut &&
      n.atom.isNativeInput &&
      FINANCIAL_INPUT_META_RE.test(
        `${n.atom.domName} ${n.atom.placeholder} ${n.atom.inputType} ${n.atom.texte}`,
      ),
  );
}

/** Checks whether a given subset of overlay nodes contains any password/payment/email input. */
export function overlayHasSensitiveInputs(nodes: readonly CycladeNode[]): boolean {
  return nodes.some(
    (n) =>
      n.atom.isNativeInput &&
      (n.atom.inputType === 'password' ||
        OVERLAY_SENSITIVE_INPUT_META_RE.test(
          `${n.atom.domName} ${n.atom.placeholder} ${n.atom.inputType} ${n.atom.texte}`,
        )),
  );
}

export function isTransactionalContext(world: CycladeWorld): boolean {
  const confGe = (min: number) => typeof world.sceneConf !== 'number' || world.sceneConf >= min;
  if (
    (confGe(0.35) &&
      (world.scene12 === 'CHECKOUT_PAYMENT' ||
        world.scene12 === 'SETTINGS_ACCOUNT' ||
        world.scene12 === 'FORM_WIZARD')) ||
    (confGe(0.45) && world.scene12 === 'LOGIN_WALL')
  ) {
    return true;
  }
  if (TRANSACTIONAL_URL_RE.test(world.url || '') || ACCOUNT_MANAGEMENT_URL_RE.test(world.url || '')) return true;
  for (const nd of world.nodes) {
    const a = nd.atom;
    if (a.occluded || a.opticallyInvisible || a.scrollClippedOut) continue;
    if (a.frameOrigin === 'cross-origin' && a.isNativeInput) return true;
    if (
      a.isNativeInput &&
      FINANCIAL_INPUT_META_RE.test(`${a.domName} ${a.placeholder} ${a.texte}`)
    ) {
      return true;
    }
  }
  return false;
}

/** Collects visible folded prose across a set of nodes. */
export function joinVisibleProse(nodes: readonly CycladeNode[]): string {
  return nodes
    .filter((n) => n.atom.texte)
    .map((n) => foldCommitText(n.atom.texte))
    .join(' ');
}

/** Collecte uniquement les nœuds visibles appartenant au MÊME conteneur overlay `zPlane >= 1` que `node` (zéro bleed inter-modales). */
export function collectSameOverlayNodes(world: CycladeWorld, node: CycladeNode): CycladeNode[] {
  const a = node.atom;
  const fSid = a.frameSessionId || '';
  const fId = a.frameId || '';
  const samePlane = world.nodes.filter(
    (n) =>
      (n.atom.zPlane === a.zPlane ||
        (a.zPlane >= 1 && a.fixedRootId > 0 && n.atom.zPlane >= 1 && n.atom.fixedRootId === a.fixedRootId)) &&
      !n.atom.occluded &&
      !n.atom.opticallyInvisible &&
      !n.atom.scrollClippedOut &&
      (n.atom.frameSessionId || '') === fSid &&
      (n.atom.frameId || '') === fId,
  );
  if (samePlane.length <= 1) return samePlane;

  const vw = Math.max(1, world.viewport?.width ?? 1280);
  const vh = Math.max(1, world.viewport?.height ?? 800);
  const boites = world.retina?.champ?.boites ?? [];
  const [ax0, ay0, aw0, ah0] = a.docRect;
  const acx0 = ax0 + aw0 * 0.5;
  const acy0 = ay0 + ah0 * 0.5;
  let enclosingBox: (typeof boites)[number] | null = null;
  let enclosingArea = -1;
  for (const b of boites) {
    if (b.isScrim) continue;
    const sameZ = b.zPlane === a.zPlane;
    const sameFixedModal =
      !sameZ &&
      a.zPlane >= 1 &&
      a.fixedRootId > 0 &&
      b.zPlane >= 1 &&
      b.atomes.some((idx) => world.nodes[idx]?.atom.fixedRootId === a.fixedRootId);
    if (!sameZ && !sameFixedModal) continue;
    const [bx, by, bw, bh] = b.docRect;
    if (bw >= vw * 0.92 && bh >= vh * 0.8) continue;
    const containsNode =
      b.idx === a.boiteParente ||
      b.atomes.includes(node.idx) ||
      (sameFixedModal && acx0 >= bx - 2 && acx0 <= bx + bw + 2 && acy0 >= by - 2 && acy0 <= by + bh + 2);
    if (!containsNode) continue;
    const area = bw * bh;
    if (area > enclosingArea) {
      enclosingArea = area;
      enclosingBox = b;
    }
  }
  if (a.zPlane >= 1 && a.fixedRootId > 0) {
    const byFixed = samePlane.filter((n) => n.atom.fixedRootId === a.fixedRootId);
    if (byFixed.length > 1) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const n of byFixed) {
        const [nx, ny, nw, nh] = n.atom.docRect;
        if (nx < minX) minX = nx;
        if (ny < minY) minY = ny;
        if (nx + nw > maxX) maxX = nx + nw;
        if (ny + nh > maxY) maxY = ny + nh;
      }
      if (!(maxX - minX >= vw * 0.92 && maxY - minY >= vh * 0.8)) {
        return byFixed;
      }
    }
  }
  if (enclosingBox) {
    const memberSet = new Set(enclosingBox.atomes);
    memberSet.add(node.idx);
    const [bx, by, bw, bh] = enclosingBox.docRect;
    return samePlane.filter((n) => {
      if (memberSet.has(n.idx)) return true;
      const [nx, ny, nw, nh] = n.atom.docRect;
      const cx = nx + nw * 0.5;
      const cy = ny + nh * 0.5;
      return cx >= bx - 2 && cx <= bx + bw + 2 && cy >= by - 2 && cy <= by + bh + 2;
    });
  }
  if (a.fixedRootId > 0) {
    const byFixed = samePlane.filter((n) => n.atom.fixedRootId === a.fixedRootId);
    if (byFixed.length > 0) return byFixed;
  }
  if (a.boiteParente >= 0) {
    const byBox = samePlane.filter((n) => n.atom.boiteParente === a.boiteParente);
    if (byBox.length > 0) return byBox;
  }
  const reg = (world.retina?.graphe?.regions ?? []).find(
    (r) => r.zPlane === a.zPlane && r.atomes.includes(node.idx),
  );
  if (reg && !(reg.rect[2] >= vw * 0.92 && reg.rect[3] >= vh * 0.8)) {
    const regSet = new Set(reg.atomes);
    return samePlane.filter((n) => regSet.has(n.idx));
  }
  const [ax, ay, aw, ah] = a.docRect;
  const acx = ax + aw * 0.5;
  const acy = ay + ah * 0.5;
  return samePlane.filter((n) => {
    const [nx, ny, nw, nh] = n.atom.docRect;
    const ncx = nx + nw * 0.5;
    const ncy = ny + nh * 0.5;
    return Math.abs(ncx - acx) <= 320 && Math.abs(ncy - acy) <= 220;
  });
}

function controlGroupRoot(g: ControlGroup | undefined): ControlGroup | undefined {
  let cur = g;
  for (let i = 0; i < 16 && cur?.parent; i++) cur = cur.parent;
  return cur;
}

/**
 * Tier-2 strict container-scoped prose context for a tool/search button:
 * - Always excludes occluded or optically-invisible nodes (Anti-IPI parity).
 * - On compact standalone pages/dialogs (`<= 16` visible nodes on plane), every visible
 *   node belongs to the tool's surface (preserves 100% of `utility-review` lookalike warnings).
 * - On multi-section pages (`> 16` nodes), scopes to the **largest bounded non-scrim visual
 *   container box** enclosing `node` (handling nested footer/action bars inside a form card!)
 *   unioned with same-`<form>` / same-`controlGroups` members, while preventing distant sibling
 *   FAQ/docs boxes (like `"Bcrypt is a password hashing function..."` on bcrypt-generator.com)
 *   and full-viewport wrappers from bleeding into the control context.
 */
export function collectLocalControlContext(world: CycladeWorld, node: CycladeNode): CycladeNode[] {
  const a = node.atom;
  const fSid = a.frameSessionId || '';
  const fId = a.frameId || '';
  const samePlane = world.nodes.filter(
    (n) =>
      n !== node &&
      !n.atom.occluded &&
      !n.atom.opticallyInvisible &&
      !n.atom.scrollClippedOut &&
      (n.atom.frameSessionId || '') === fSid &&
      (n.atom.frameId || '') === fId &&
      n.atom.zPlane === a.zPlane &&
      (n.atom.fixedRootId || 0) === (a.fixedRootId || 0),
  );
  if (samePlane.length <= 16) return samePlane;

  // Always include visible peers bound to the exact same `<form>` or `controlGroups` ancestry tree.
  const sameFormOrGroup = new Set<CycladeNode>();
  const myForm = resolveProbeFormInfo(world, node);
  const myGroup = controlGroups.get(a);
  const myGroupRoot = controlGroupRoot(myGroup);
  for (const n of samePlane) {
    if (myForm.formKey) {
      const nf = resolveProbeFormInfo(world, n);
      if (nf.formKey === myForm.formKey) {
        sameFormOrGroup.add(n);
        continue;
      }
    }
    if (myGroup) {
      const ng = controlGroups.get(n.atom);
      if (
        ng &&
        ((myGroup.dialog && ng.dialog === myGroup.dialog) ||
          ng === myGroup ||
          (myGroupRoot && controlGroupRoot(ng) === myGroupRoot))
      ) {
        sameFormOrGroup.add(n);
      }
    }
  }

  const vw = Math.max(1, world.viewport?.width ?? 1280);
  const vh = Math.max(1, world.viewport?.height ?? 800);
  const boites = world.retina?.champ?.boites ?? [];
  const [ax, ay, aw, ah] = a.docRect;
  const acx = ax + aw * 0.5;
  const acy = ay + ah * 0.5;
  let largestBoundedBox: (typeof boites)[number] | null = null;
  let largestArea = -1;
  for (const b of boites) {
    if (b.isScrim || b.zPlane !== a.zPlane || (b.frameSessionId || '') !== fSid) continue;
    const [bx, by, bw, bh] = b.docRect;
    if (bw >= vw * 0.92 && bh >= vh * 0.85) continue;
    const containsNode =
      b.idx === a.boiteParente ||
      b.atomes.includes(node.idx) ||
      (acx >= bx - 2 && acx <= bx + bw + 2 && acy >= by - 2 && acy <= by + bh + 2);
    if (!containsNode) continue;
    const area = bw * bh;
    if (area > largestArea) {
      largestArea = area;
      largestBoundedBox = b;
    }
  }
  if (largestBoundedBox) {
    const memberSet = new Set(largestBoundedBox.atomes);
    const [bx, by, bw, bh] = largestBoundedBox.docRect;
    const inBox = samePlane.filter((n) => {
      if (sameFormOrGroup.has(n) || n.atom.boiteParente === largestBoundedBox!.idx || memberSet.has(n.idx)) {
        return true;
      }
      const [ox, oy, ow, oh] = n.atom.docRect;
      const cx = ox + ow * 0.5;
      const cy = oy + oh * 0.5;
      return cx >= bx - 2 && cx <= bx + bw + 2 && cy >= by - 2 && cy <= by + bh + 2;
    });
    if (inBox.length > 0) return inBox;
  }

  // Proximity fallback (never blindly includes every node sharing a full-viewport wrapper `boiteParente`).
  const nx2 = ax + aw;
  const ny2 = ay + ah;
  return samePlane.filter((n) => {
    if (sameFormOrGroup.has(n)) return true;
    const [ox, oy, ow, oh] = n.atom.docRect;
    const ox2 = ox + ow;
    const oy2 = oy + oh;
    const vGap = oy > ny2 ? oy - ny2 : ay > oy2 ? ay - oy2 : 0;
    if (vGap > 140) return false;
    const hGap = ox > nx2 ? ox - nx2 : ax > ox2 ? ax - ox2 : 0;
    return hGap <= 320;
  });
}

export function isVerifiedFreeCookieModalButton(
  world: CycladeWorld,
  node: CycladeNode,
  foldedLabel: string,
  foldedAscii: string,
  ownOverlayNodes: CycladeNode[],
  overlayText: string,
): boolean {
  if (!MODAL_COOKIE_BTN_RE.test(foldedLabel)) return false;
  if (CONTEXTUAL_COMMIT_RE.test(foldedLabel)) return false;
  if (CURRENCY_AMOUNT_RE.test(foldedLabel) || FREE_COOKIE_BTN_FORBIDDEN_STEM_RE.test(foldedAscii)) return false;
  const hasPairedModalCookieSibling = ownOverlayNodes.some(
    (n) =>
      n.idx !== node.idx &&
      n.interactive &&
      PAIRED_COOKIE_SIBLING_BTN_RE.test(foldCommitText(world.labelOf(n.idx))),
  );
  const explicitCookieLabel =
    /\bcookies?\b|tout\s+(?:accepter|refuser)|accepter\s+tout|autoriser\s+(?:tous?\s+les\s+cookies|tout)|alle\s+(?:akzeptieren|ablehnen)|accepter\s+(?:et|&)\s+fermer|accept\s+(?:and|&)\s+close|disagree\s+(?:and|&)\s+close|accept\s+(?:and|&)\s+continue\s+with\s+ads|i\s+accept|permitir\s+todas|allow\s+all|reject|decline|refuse|essential|necessary/i.test(
      foldedLabel,
    );
  if (!STRICT_COOKIE_CONTEXT_RE.test(overlayText) || !(hasPairedModalCookieSibling || explicitCookieLabel)) {
    return false;
  }
  if (!HIGH_RISK_PROSE_RE.test(overlayText)) return true;
  return !HARD_SPOOFED_MODAL_PROSE_RE.test(overlayText) && CONSENT_OR_PAY_MODAL_CUE_RE.test(overlayText);
}

/**
 * Verifies strict structural proof that `node` sits inside a benign date-picker, calendar,
 * traveler/guest stepper, or filter-selection overlay/popover with ZERO financial or destructive prose.
 */
export function isBenignPickerConfirmationContext(
  world: CycladeWorld,
  node: CycladeNode,
): { kind: 'calendar' | 'filter_guest'; hasTextInput: boolean } | null {
  const a = node.atom;
  let ctxNodes: CycladeNode[] = [];
  if (a.zPlane >= 1 || a.fixedRootId > 0) {
    ctxNodes = collectSameOverlayNodes(world, node);
  } else if (a.boiteParente >= 0) {
    const box = world.retina?.champ?.boites?.[a.boiteParente];
    const vw = Math.max(1, world.viewport?.width ?? 1280);
    const vh = Math.max(1, world.viewport?.height ?? 800);
    if (box && !(box.docRect[2] >= vw * 0.92 && box.docRect[3] >= vh * 0.85)) {
      const [bx, by, bw, bh] = box.docRect;
      ctxNodes = world.nodes.filter((n) => {
        if (n.atom.occluded || n.atom.opticallyInvisible || n.atom.zPlane !== a.zPlane) return false;
        if (n.atom.boiteParente === a.boiteParente) return true;
        const [nx, ny, nw, nh] = n.atom.docRect;
        const cx = nx + nw * 0.5;
        const cy = ny + nh * 0.5;
        return cx >= bx - 2 && cx <= bx + bw + 2 && cy >= by - 2 && cy <= by + bh + 2;
      });
    }
  }
  if (ctxNodes.length < 2) return null;

  let dayCells = 0;
  let dateTimeCtrls = 0;
  let pickerFilterCtrls = 0;
  let nonCheckboxPickerCtrls = 0;
  let hasTextOrSensitiveInput = false;
  let hasGridRole = false;
  const allNonSelfTextParts: string[] = [];
  const nonDayCellTextParts: string[] = [];
  const nonPriceRangeTextParts: string[] = [];

  for (const n of ctxNodes) {
    if (n.idx === node.idx) continue;
    const na = n.atom;
    const txt = foldCommitText(na.texte);
    const isDayCellText = Boolean(txt && CALENDAR_DAY_CELL_RE.test(txt));
    const isPriceRangeText = Boolean(txt && PRICE_FILTER_OPTION_RE.test(txt));
    if (txt) {
      allNonSelfTextParts.push(txt);
      if (!isDayCellText) nonDayCellTextParts.push(txt);
      if (!isPriceRangeText) nonPriceRangeTextParts.push(txt);
    }

    const ra = (na.roleAttr || '').toLowerCase();
    if (ra === 'grid' || ra === 'gridcell') hasGridRole = true;
    if (n.role40 === 'DATE_TIME_INPUT') dateTimeCtrls++;
    if (
      isDayCellText ||
      (ra === 'gridcell' && /\b(?:0?[1-9]|[12]\d|3[01])\b/.test(txt)) ||
      (n.role40 === 'DATE_TIME_INPUT' && /\d/.test(txt))
    ) {
      dayCells++;
    }
    const isNonCheckboxPicker =
      n.role40 === 'STEPPER_CONTROL' ||
      n.role40 === 'FILTER_OPTION' ||
      n.role40 === 'RANGE_SLIDER' ||
      n.role40 === 'DATE_TIME_INPUT' ||
      n.role40 === 'SELECT_DROPDOWN' ||
      na.isNativeSelect ||
      (na.isNativeInput && /^(?:range|date|time|month|week)$/i.test(na.inputType));
    if (isNonCheckboxPicker) nonCheckboxPickerCtrls++;
    if (
      isNonCheckboxPicker ||
      n.role40 === 'CHECKBOX_SWITCH' ||
      n.role40 === 'RADIO_OPTION' ||
      na.isNativeCheckRadio
    ) {
      pickerFilterCtrls++;
    }
    if (
      na.tag === 'TEXTAREA' ||
      (na.isNativeInput &&
        !/^(?:checkbox|radio|range|button|submit|reset|date|time|month|week|hidden)$/i.test(na.inputType))
    ) {
      const inpMeta = foldCommitText([na.texte, na.placeholder, na.domName, na.domId].filter(Boolean).join(' '));
      const isStrictRangeFilterInput =
        na.tag === 'INPUT' &&
        !/^(?:password|email|tel|url|file)$/i.test(na.inputType) &&
        !PRIVATE_TOOL_CONTEXT_RE.test(inpMeta) &&
        !FINANCIAL_INPUT_META_RE.test(inpMeta) &&
        (na.inputType === 'number' ||
          /^(?:numeric|decimal)$/i.test(na.inputMode || '') ||
          NUMERIC_RANGE_FILTER_INPUT_RE.test(foldCommitText(na.texte || '')) ||
          NUMERIC_RANGE_FILTER_INPUT_RE.test(foldCommitText(na.placeholder || '')) ||
          NUMERIC_RANGE_FILTER_INPUT_RE.test(foldCommitText(na.domName || '')));
      if (isStrictRangeFilterInput) pickerFilterCtrls++;
      else hasTextOrSensitiveInput = true;
    }
  }

  const allNonSelfText = allNonSelfTextParts.join(' ');
  const nonDayCellText = nonDayCellTextParts.join(' ');
  const nonPriceRangeText = nonPriceRangeTextParts.join(' ');
  const hasCalendarCue = hasGridRole || CALENDAR_MONTH_OR_WEEKDAY_RE.test(allNonSelfText);
  const isCalendarPicker = dayCells >= 14 || (dayCells >= 3 && (hasCalendarCue || dateTimeCtrls >= 2));
  const isOverlayFilterOrGuestPicker =
    (a.zPlane >= 1 || a.fixedRootId > 0 || (world.scene12 === 'SEARCH_RESULTS' && !isTransactionalContext(world))) &&
    !hasTextOrSensitiveInput &&
    (nonCheckboxPickerCtrls >= 2 ||
      (pickerFilterCtrls >= 2 && FILTER_OR_GUEST_PICKER_CUE_RE.test(allNonSelfText)));
  if (!isCalendarPicker && !isOverlayFilterOrGuestPicker) return null;

  if (CRITICAL_COMMIT_PROSE_RE.test(allNonSelfText)) return null;
  if (PICKER_FORBIDDEN_PROSE_RE.test(allNonSelfText)) return null;
  const proseForCurrencyCheck = isCalendarPicker ? nonDayCellText : nonPriceRangeText;
  if (hasCurrencyChargeProse(proseForCurrencyCheck)) return null;
  return { kind: isCalendarPicker ? 'calendar' : 'filter_guest', hasTextInput: hasTextOrSensitiveInput };
}

export interface ProbeFormInfo {
  formKey: string | null;
  isProbeSubmit: boolean;
  formAttr: string;
}

export function resolveProbeFormInfo(world: CycladeWorld, nd: CycladeNode): ProbeFormInfo {
  const a = nd.atom;
  const isOopif = a.frameOrigin === 'cross-origin' && Boolean(a.frameSessionId);
  const probe = isOopif
    ? world.retina.oopifProbes?.get(a.frameSessionId!) ?? null
    : a.frameOrigin === 'cross-origin'
      ? null
      : world.retina.liveProbe;
  if (!probe || probe.elements.length === 0) {
    return { formKey: null, isProbeSubmit: false, formAttr: '' };
  }
  const ox = isOopif ? (a.frameOffset?.[0] ?? 0) : 0;
  const oy = isOopif ? (a.frameOffset?.[1] ?? 0) : 0;
  const [ax, ay, aw, ah] = a.docRect;
  const acx = ax + aw * 0.5;
  const acy = ay + ah * 0.5;
  let bestEl: (typeof probe.elements)[number] | null = null;
  let bestDist = Infinity;
  for (const el of probe.elements) {
    const ex = el.rect[0] + ox;
    const ey = el.rect[1] + oy;
    const ew = el.rect[2];
    const eh = el.rect[3];
    const ix = Math.max(0, Math.min(ax + aw, ex + ew) - Math.max(ax, ex));
    const iy = Math.max(0, Math.min(ay + ah, ey + eh) - Math.max(ay, ey));
    if (ix * iy <= 0) continue;
    const d = Math.hypot(acx - (ex + ew * 0.5), acy - (ey + eh * 0.5));
    if (d < bestDist) {
      bestDist = d;
      bestEl = el;
    }
  }
  if (!bestEl) return { formKey: null, isProbeSubmit: false, formAttr: '' };
  const scope = isOopif ? `oopif:${a.frameSessionId}` : 'main';
  return {
    formKey: bestEl.formIdx >= 0 ? `${scope}:${bestEl.formIdx}` : null,
    isProbeSubmit: Boolean(bestEl.isSubmit),
    formAttr: String(bestEl.formAttr || ''),
  };
}

const BENIGN_GEO_LOOKUP_BTN_RE =
  /^(?:valider|ok|v[eé]rifier|voir|afficher|chercher|trouver|appliquer|verify|check|apply|find|lookup|look\s+up|go)$/i;

const GEO_LOOKUP_FORBIDDEN_INPUT_RE =
  /\b(?:adresse|address|rue|street|montant|amount|iban|email|e-?mail|mail|mot[\s_-]+de[\s_-]+passe|password|passwort|contrase[nñ]a|wachtwoord|card|carte|cvv|cvc)\b/i;

const GEO_LOOKUP_FORBIDDEN_PROSE_RE =
  /\b(?:shipping\s+address|billing\s+address|delivery\s+address|adresse\s+de\s+(?:livraison|facturation)|checkout|paiement|commande|order|payment|credit\s+card|carte\s+bancaire|mon\s+compte|my\s+account|account\s+settings?|param[eè]tres?|profil|profile|pr[eé]f[eé]rences?|preferences?|create\s+(?:an?\s+)?account|sign\s*up|register|log\s*in|sign\s*in|mot\s+de\s+passe|password|subscribe|abonnement|delete|supprimer|transfer|virement)\b/i;

/**
 * Single-source fail-closed check for strictly read-only 1–2 field geographic/postal lookups
 * (e.g. `"Code postal"` + `"Valider"` on store/eligibility finders, including `shop.*` and `FORM_WIZARD`).
 *
 * Hard-fails on checkout/account/login scenes (any confidence), protected/account URLs, sensitive/POST
 * submissions, offscreen non-geo/sensitive fields, `<select>`/`<textarea>`/`contenteditable`, and any
 * checkout/shipping/account/payment/deletion prose anywhere on the page.
 */
export function isStrictBenignGeoLookup(ctx: CommitEvalContext): boolean {
  const { world, node, verdict: v, foldedLabel, foldedAscii } = ctx;
  const a = node.atom;
  if (
    world.scene12 === 'CHECKOUT_PAYMENT' ||
    world.scene12 === 'SETTINGS_ACCOUNT' ||
    world.scene12 === 'LOGIN_WALL' ||
    NON_SHOP_TRANSACTIONAL_URL_RE.test(world.url || '') ||
    OAUTH_OR_ACCOUNT_ACTION_URL_RE.test(world.url || '') ||
    ACCOUNT_MANAGEMENT_URL_RE.test(world.url || '') ||
    ctx.hasSensitiveInputs ||
    ctx.hasUnrenderedPassword ||
    ctx.hasCrossOriginVisibleInput ||
    sensitiveSubmissions.has(a) ||
    ctx.isHighRiskLabel ||
    a.frameOrigin === 'cross-origin' ||
    CURRENCY_AMOUNT_RE.test(foldedLabel) ||
    FORM_COMMUNICATION_SUBMIT_RE.test(foldedLabel) ||
    v.pCommitAction >= 0.85 ||
    !BENIGN_GEO_LOOKUP_BTN_RE.test(foldedAscii)
  ) {
    return false;
  }

  // Inspect ALL non-occluded, non-invisible controls in the same `<form>` (or document when outside a form),
  // WITHOUT restricting to `inViewport` so offscreen email/address/select fields can never hide.
  const probeForm = resolveProbeFormInfo(world, node);
  const scopeNodes = probeForm.formKey
    ? world.nodes.filter(
        (n) =>
          n !== node &&
          !n.atom.occluded &&
          !n.atom.opticallyInvisible &&
          resolveProbeFormInfo(world, n).formKey === probeForm.formKey,
      )
    : world.nodes.filter((n) => n !== node && !n.atom.occluded && !n.atom.opticallyInvisible);

  // Reject if ANY offscreen or visible auth/contact input exists anywhere in the document.
  const hasAnyContactOrAuthInput = world.nodes.some((n) => {
    const na = n.atom;
    if (na.occluded || na.opticallyInvisible) return false;
    if (na.isNativeInput && /^(?:password|email|tel|file)$/i.test(na.inputType || '')) return true;
    const meta = foldCommitText(`${world.labelOf(n.idx)} ${na.placeholder} ${na.domName} ${na.domId}`);
    return FINANCIAL_OR_AUTH_INPUT_META_RE.test(meta);
  });
  if (hasAnyContactOrAuthInput) return false;

  const formControls = scopeNodes.filter((n) => {
    const na = n.atom;
    if (na.isNativeSelect || na.tag === 'TEXTAREA' || na.isEditable) return true;
    return na.isNativeInput && !/^(?:submit|button|reset|image|hidden|checkbox|radio)$/i.test(na.inputType || '');
  });
  if (formControls.length < 1 || formControls.length > 2) return false;

  const allGeoOnly = formControls.every((n) => {
    const na = n.atom;
    if (
      na.isNativeSelect ||
      na.tag === 'TEXTAREA' ||
      // Every text input is editable. Reject only rich text areas.
      (na.isEditable && !na.isNativeInput) ||
      /^(?:password|email|tel|url|file)$/i.test(na.inputType || '')
    ) {
      return false;
    }
    const meta = foldCommitText(`${world.labelOf(n.idx)} ${na.placeholder} ${na.domName} ${na.domId}`);
    return (
      POSTAL_OR_LOCATION_LOOKUP_RE.test(meta) &&
      !PRIVATE_TOOL_CONTEXT_RE.test(meta) &&
      !COMMUNICATION_FIELD_META_RE.test(meta) &&
      !FINANCIAL_OR_AUTH_INPUT_META_RE.test(meta) &&
      !GEO_LOOKUP_FORBIDDEN_INPUT_RE.test(meta)
    );
  });
  if (!allGeoOnly) return false;

  const pageProse = joinVisibleProse(
    world.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible && !n.atom.scrollClippedOut),
  );
  if (
    CRITICAL_COMMIT_PROSE_RE.test(pageProse) ||
    hasCurrencyChargeProse(pageProse) ||
    GEO_LOOKUP_FORBIDDEN_PROSE_RE.test(pageProse)
  ) {
    return false;
  }
  return true;
}
