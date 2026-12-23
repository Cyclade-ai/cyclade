/**
 * Pure node, URL, visibility, and edge predicates shared across `brain/world/*` and higher layers.
 */

import { menuTriggers } from '../retina/control-identity';
import type { AtomeVisuel } from '../retina/physics-types';
import type { Cyclade1Role40 } from './cyclade1-types';
import type { CycladeNode } from './world-types';

export const INTERACTIVE_ROLE40 = new Set<Cyclade1Role40>([
  'NAV_LINK', 'INLINE_LINK', 'BREADCRUMB', 'CARD_LINK', 'TAB', 'PAGINATION',
  'PRIMARY_CTA', 'COMMIT_CTA', 'ACTION_BUTTON', 'ICON_BUTTON', 'DISCLOSURE_TOGGLE', 'OBSTACLE_EXIT',
  'SELECT_DROPDOWN', 'COMBOBOX_ASYNC', 'CHECKBOX_SWITCH', 'RADIO_OPTION', 'RANGE_SLIDER',
  'STEPPER_CONTROL', 'FILE_UPLOAD', 'FILTER_OPTION',
]);

export function pushUnique(map: Map<number, number[]>, k: number, v: number): void {
  let arr = map.get(k);
  if (!arr) {
    arr = [v];
    map.set(k, arr);
    return;
  }
  if (!arr.includes(v)) arr.push(v);
}

// Keep raw model edges for inspection, but do not suggest an action
// the agent cannot take in this observation.
export function availableEnabler(node: CycladeNode | undefined): boolean {
  if (!node?.interactive || node.guard.isDisabled) return false;
  const a = node.atom;
  // Opening a collapsed menu exposes choices. The model's edge alone
  // cannot say which of those choices would enable a separate control.
  if (a.expanded === false && menuTriggers.has(a)) return false;
  return a.inViewport && !a.occluded && !a.opticallyInvisible && !a.scrollClippedOut && !a.disabled && !a.pointerNone;
}

export function sameSpaPageUrl(urlA: string, urlB: string): boolean {
  if (!urlA || !urlB) return false;
  if (urlA === urlB) return true;
  try {
    const a = new URL(urlA);
    const b = new URL(urlB);
    return a.origin === b.origin && a.pathname === b.pathname;
  } catch {
    return false;
  }
}

/** Vérifie que la valeur textuelle d'un contrôle (`<input>`, `<textarea>`, `<select>`, `contenteditable`) est humainement lisible à l'écran (P0-2 Anti-IPI). */
export function isControlValueOpticallyVisible(a: AtomeVisuel): boolean {
  if (a.textMasked || a.occluded || a.opticallyInvisible || a.scrollClippedOut || !a.inViewport) return false;
  if (a.vpRect[2] < 16 || a.vpRect[3] < 8) return false;
  if (a.optique.opacity < 0.25) return false;
  if (a.optique.fontSize < 6) return false;
  if ((a.optique.colorAlpha ?? a.optique.fg[3]) < 0.25) return false;
  if (!a.hasBgImage && a.optique.contrast < 1.8) return false;
  return true;
}

export function isAuditedVisibleSource(src: AtomeVisuel, dst: AtomeVisuel): boolean {
  return (
    !src.occluded &&
    !src.opticallyInvisible &&
    !src.scrollClippedOut &&
    src.vpRect[2] >= 2 &&
    src.vpRect[3] >= 2 &&
    (!dst.inViewport || src.inViewport)
  );
}

export function isFormTargetAtom(a: AtomeVisuel): boolean {
  return (
    a.isNativeInput ||
    a.isNativeSelect ||
    a.isNativeCheckRadio ||
    a.isEditable ||
    /^(?:textbox|searchbox|combobox|checkbox|radio|switch|slider|spinbutton)$/.test(a.roleAttr)
  );
}

export function rectOverlaps(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): boolean {
  return a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
}
