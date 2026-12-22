import { createHash } from 'node:crypto';
import { nativeFieldKind, remountAnchors, unrenderedFields } from '../retina/control-identity';
import type { RetinaFrame } from '../retina/capture-probes';
import {
  CONSTRAINTS,
  nativeConstraint,
  type ValidationIssue,
} from '../shared/validation-constraints';
import {
  CONTROL_CHANGE_KINDS,
  type ControlChange,
  type CycladeNode,
} from './world-types';

export { CONSTRAINTS, nativeConstraint, type ValidationIssue };
export { CONTROL_CHANGE_KINDS, type ControlChange };

export function isInformationalRegion(node: CycladeNode): boolean {
  return node.atom.roleAttr === 'status' || node.atom.roleAttr === 'log';
}

type Key = number | string;
type Sample = Pick<CycladeNode['atom'], 'tag' | 'inputType' | 'disabled' | 'checked' | 'expanded' | 'selected'> &
  Pick<CycladeNode, 'idx' | 'validationIssue' | 'validationChecked'> & {
    invalid: boolean;
    anchor?: string;
  };
type Samples = Map<Key, Sample | null>;

// Keep only immutable scalar measurements. A caller editing a returned node
// cannot rewrite history, and a measurement never points to a previous world.
const measurements = new WeakMap<readonly CycladeNode[], Samples>();

function sample(nodes: readonly CycladeNode[], labelOf?: (idx: number) => string): Samples {
  const controls: Samples = new Map();
  for (const node of nodes) {
    const a = node.atom;
    if (!node.interactive || !a.inViewport || a.occluded || a.opticallyInvisible ||
        a.tag.startsWith('::') || !(a.backendId > 0)) continue;
    const key = a.frameSessionId || a.frameId
      ? JSON.stringify([a.frameSessionId, a.frameId, a.backendId]) : a.backendId;
    const candidate = remountAnchors.get(a);
    const label = candidate && labelOf?.(node.idx);
    const anchor = candidate && label && label.length <= 160 && label !== a.valeur && label !== node.liveValue
      ? createHash('sha256').update(candidate).update(label).digest('base64') : undefined;
    controls.set(key, controls.has(key) ? null : {
      idx: node.idx, tag: a.tag, inputType: a.inputType, anchor,
      disabled: a.disabled, checked: a.checked, expanded: a.expanded, selected: a.selected,
      validationIssue: node.validationIssue, validationChecked: node.validationChecked,
      invalid: Boolean(node.guard.isInvalid || a.invalid),
    });
  }
  return controls;
}

function appendChanges(a: Sample, b: Sample, changes: ControlChange[]): void {
  if (a.tag !== b.tag || a.inputType !== b.inputType) return;
  const nodeIdx = b.idx;
  if (b.validationIssue && b.validationIssue !== a.validationIssue &&
      (a.validationChecked || b.validationIssue === 'ariaInvalid')) {
    changes.push({ nodeIdx, kind: a.validationIssue ? 'ERROR_CHANGED' : 'ERROR_APPEARED', reason: b.validationIssue });
  } else if (a.validationIssue && !b.validationIssue && !b.invalid &&
             (b.validationChecked || a.validationIssue === 'ariaInvalid')) {
    changes.push({ nodeIdx, kind: 'ERROR_CLEARED' });
  }
  if (a.disabled !== b.disabled) changes.push({ nodeIdx, kind: b.disabled ? 'STATE_LOCKED' : 'STATE_UNLOCKED' });
  if (a.checked != null && b.checked != null && a.checked !== b.checked) {
    changes.push({ nodeIdx, kind: b.checked ? 'CHECKED' : 'UNCHECKED' });
  }
  if (a.expanded != null && b.expanded != null && a.expanded !== b.expanded) {
    changes.push({ nodeIdx, kind: b.expanded ? 'EXPANDED' : 'COLLAPSED' });
  }
  if (a.selected !== b.selected && a.checked === b.checked) {
    changes.push({ nodeIdx, kind: b.selected ? 'SELECTED' : 'DESELECTED' });
  }
}

function errorsFirst(a: ControlChange, b: ControlChange): number {
  return Number(b.kind.startsWith('ERROR_')) - Number(a.kind.startsWith('ERROR_'));
}

function compare(previous: Samples, current: Samples, allowRemounts: boolean,
    reveals?: { hidden: ReadonlyMap<number, number>; nodes: readonly CycladeNode[] }) {
  const changes: ControlChange[] = [];
  const hints: ControlChange[] = [];
  const removed = new Map<string, Sample | null>();
  if (allowRemounts) {
    for (const [key, a] of previous) {
      if (a?.anchor && !current.has(key)) removed.set(a.anchor, removed.has(a.anchor) ? null : a);
    }
  }
  for (const [key, b] of current) {
    if (!b) continue;
    const a = previous.get(key);
    if (a) {
      appendChanges(a, b, changes);
      continue;
    }
    if (previous.has(key)) continue;
    if (reveals && typeof key === 'number' && reveals.hidden.get(key) === nativeFieldKind(b.tag, b.inputType)) {
      const atom = reveals.nodes[b.idx].atom;
      if (!atom.frameDepth && !atom.inShadowDom && atom.optique.opacity >= 0.5 && !atom.pointerNone &&
          atom.vpRect[2] >= 2 && atom.vpRect[3] >= 2) {
        changes.push({ nodeIdx: b.idx, kind: 'FIELD_REVEALED' });
        continue;
      }
    }
    if (b.anchor) {
      const match = removed.get(b.anchor);
      if (match) appendChanges(match, b, hints);
    }
  }
  return { changes: changes.sort(errorsFirst), hints: hints.sort(errorsFirst) };
}

// Only called for the same committed document, URL and navigation epoch.
function stableViewport(a: RetinaFrame, b: RetinaFrame): boolean {
  return a.scroll.x === b.scroll.x && a.scroll.y === b.scroll.y && a.dpr === b.dpr &&
    a.viewport.width === b.viewport.width && a.viewport.height === b.viewport.height &&
    a.deviceViewport.width === b.deviceViewport.width && a.deviceViewport.height === b.deviceViewport.height;
}

/** Snapshot each new world once, including the first observation. */
export function observeControlChanges(before: readonly CycladeNode[] | undefined,
    after: readonly CycladeNode[], sameView: boolean, labelOf: (idx: number) => string,
    priorFrame?: RetinaFrame, frame?: RetinaFrame) {
  const current = sample(after, labelOf);
  measurements.set(after, current);
  if (!before) return { changes: [], hints: [] };
  const hidden = sameView && priorFrame && frame && stableViewport(priorFrame, frame)
    ? unrenderedFields.get(priorFrame.champ) : undefined;
  return compare(measurements.get(before) ?? sample(before), current, sameView, hidden ? { hidden, nodes: after } : undefined);
}

export function diffControls(before: readonly CycladeNode[], after: readonly CycladeNode[]): ControlChange[] {
  return compare(sample(before), sample(after), false).changes;
}
