/**
 * Consolidated per-observation evidence stores (`AtomEvidence` + `FrameEvidence`).
 *
 * Replaces 34 scattered global `WeakMap`/`WeakSet` side-channels across `control-identity`,
 * `modal-scope`, and `rendered-text` with exactly TWO weak stores keyed by `AtomeVisuel`
 * and `ChampPhysique`. Never exposes DOM identifiers to serialized atoms, model tokens, or 1D views.
 */

import type { AtomeVisuel, ChampPhysique, Rect } from './physics-types';

export interface ControlGroup {
  parent?: ControlGroup;
  legend: boolean;
  dialog?: number;
}

export interface ButtonCaption {
  text: string;
  rect: [number, number, number, number];
}

export interface ShadowLabelRequest {
  candidates: readonly number[];
  refs?: readonly string[];
}

export interface RenderedCaptionEvidence {
  text: string;
  kind: 'heading' | 'combobox' | 'option' | 'tab' | 'button' | 'link' | 'run';
  painted: boolean;
}

export interface CssWords {
  text: string;
  rect: Rect;
  color: readonly number[];
}

/** Per-atom internal evidence attached strictly for the lifetime of one captured `AtomeVisuel`. */
export interface AtomEvidence {
  // Boolean flags (replaces 11 WeakSets)
  pageNavigation?: true;
  paintedHeadings?: true;
  menuTriggers?: true;
  unnamedGraphicControls?: true;
  isolatedSprites?: true;
  foreignTextOverlap?: true;
  symbolActions?: true;
  dimmedActions?: true;
  rowChecks?: true;
  tileCaptions?: true;
  paintedCrosses?: true;
  singleTextTool?: true;
  simpleLabelTargets?: true;
  hiddenInputValues?: true;

  // Typed fields (replaces 20 atom WeakMaps + rendered-text captions)
  remountAnchor?: string;
  enclosingLink?: { anchor: number; destination: number };
  controlGroup?: ControlGroup;
  dialogQuestion?: { group: ControlGroup; painted: boolean };
  buttonGlyph?: readonly [number, number, number, number];
  toolbarGlyph?: readonly [number, number, number, number];
  paintedChevron?: 'chevron-up' | 'chevron-down';
  tileCheck?: number | null;
  tileWrapper?: number;
  checkTitle?: number | null;
  choiceName?: string;
  pendingButtonCaption?: ButtonCaption;
  pendingShadowLabel?: ShadowLabelRequest;
  pickerLabelBids?: readonly number[];
  pickerOwner?: number;
  sensitiveSubmission?: number;
  sensitiveEnter?: number;
  defaultSubmitterId?: number;
  foldedLabel?: string;
  renderedCaption?: RenderedCaptionEvidence;
  /** Strictly internal accessible names (aria-label/title/alt/svg-title/sr-only/aria-labelledby) for Commit Gate & TOCTOU only — NEVER exposed to 1D, model, or errors. */
  guardNameHints?: readonly string[];
  formActionAttr?: string;
  ariaLabelAttr?: string;
  rawHrefAttr?: string;
  rawHrefHash?: string;
  rawTextHash?: string;
  rowContext?: import("./physics/row-context").RowContext;
  fieldLabel?: readonly string[];
  domText?: string;
  /** The words of the text that come from CSS, with their own box. */
  cssWords?: readonly CssWords[];
  manualLink?: true;
  inlineInLink?: true;
  /** Backend node ID of the native button/submitter activated by a `<label for>` or wrapping `<label>` (Commit Gate & TOCTOU propagation). */
  labelTargetBackendId?: number;
  /** Painted viewport clip rect after progressive ancestor overflow + self `clip-path: inset()` clamping (for accurate occlusion). */
  paintClipVpRect?: readonly [number, number, number, number];
}

/** Per-frame internal evidence attached strictly for the lifetime of one captured `ChampPhysique`. */
export interface FrameEvidence {
  unrenderedFields?: ReadonlyMap<number, number>;
  modalScope?: ReadonlySet<number>;
}

const atomEvidenceStore = new WeakMap<AtomeVisuel, AtomEvidence>();
const frameEvidenceStore = new WeakMap<ChampPhysique, FrameEvidence>();

export function getAtomEvidence(atom: AtomeVisuel): AtomEvidence | undefined {
  return atomEvidenceStore.get(atom);
}

export function getOrCreateAtomEvidence(atom: AtomeVisuel): AtomEvidence {
  let ev = atomEvidenceStore.get(atom);
  if (!ev) {
    ev = {};
    atomEvidenceStore.set(atom, ev);
  }
  return ev;
}

export function getFrameEvidence(champ: ChampPhysique): FrameEvidence | undefined {
  return frameEvidenceStore.get(champ);
}

export function getOrCreateFrameEvidence(champ: ChampPhysique): FrameEvidence {
  let ev = frameEvidenceStore.get(champ);
  if (!ev) {
    ev = {};
    frameEvidenceStore.set(champ, ev);
  }
  return ev;
}

export interface WeakFlagView<K extends object> {
  has(key: K): boolean;
  add(key: K): WeakFlagView<K>;
  delete(key: K): boolean;
}

export interface WeakFieldView<K extends object, V> {
  has(key: K): boolean;
  get(key: K): V | undefined;
  set(key: K, value: V): WeakFieldView<K, V>;
  delete(key: K): boolean;
}

type AtomFlagKey = {
  [K in keyof AtomEvidence]-?: AtomEvidence[K] extends true | undefined ? K : never;
}[keyof AtomEvidence];

type AtomFieldKey = Exclude<keyof AtomEvidence, AtomFlagKey>;

export function atomFlagView(field: AtomFlagKey): WeakFlagView<AtomeVisuel> {
  const view: WeakFlagView<AtomeVisuel> = {
    has(atom) {
      return atomEvidenceStore.get(atom)?.[field] === true;
    },
    add(atom) {
      getOrCreateAtomEvidence(atom)[field] = true;
      return view;
    },
    delete(atom) {
      const ev = atomEvidenceStore.get(atom);
      if (!ev || !ev[field]) return false;
      delete ev[field];
      return true;
    },
  };
  return view;
}

export function atomFieldView<K extends AtomFieldKey>(
  field: K,
): WeakFieldView<AtomeVisuel, Exclude<AtomEvidence[K], undefined>> {
  type V = Exclude<AtomEvidence[K], undefined>;
  const view: WeakFieldView<AtomeVisuel, V> = {
    has(atom) {
      const ev = atomEvidenceStore.get(atom);
      return ev !== undefined && Object.prototype.hasOwnProperty.call(ev, field);
    },
    get(atom) {
      return atomEvidenceStore.get(atom)?.[field] as V | undefined;
    },
    set(atom, value) {
      getOrCreateAtomEvidence(atom)[field] = value as AtomEvidence[K];
      return view;
    },
    delete(atom) {
      const ev = atomEvidenceStore.get(atom);
      if (!ev || !Object.prototype.hasOwnProperty.call(ev, field)) return false;
      delete ev[field];
      return true;
    },
  };
  return view;
}

export function frameFieldView<K extends keyof FrameEvidence>(
  field: K,
): WeakFieldView<ChampPhysique, Exclude<FrameEvidence[K], undefined>> {
  type V = Exclude<FrameEvidence[K], undefined>;
  const view: WeakFieldView<ChampPhysique, V> = {
    has(champ) {
      const ev = frameEvidenceStore.get(champ);
      return ev !== undefined && Object.prototype.hasOwnProperty.call(ev, field);
    },
    get(champ) {
      return frameEvidenceStore.get(champ)?.[field] as V | undefined;
    },
    set(champ, value) {
      getOrCreateFrameEvidence(champ)[field] = value as FrameEvidence[K];
      return view;
    },
    delete(champ) {
      const ev = frameEvidenceStore.get(champ);
      if (!ev || !Object.prototype.hasOwnProperty.call(ev, field)) return false;
      delete ev[field];
      return true;
    },
  };
  return view;
}
