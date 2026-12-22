/**
 * Contrats de nœuds et d'identité partagés par tout le moteur Cyclade.
 * Zéro dépendance Chromium, zéro dépendance Electron.
 */

declare const NODE_REF: unique symbol;
/** Handle de nœud opaque, frappé et re-résolu par l'adapter CDP. */
export type NodeRef = { readonly [NODE_REF]: true };

declare const SURFACE_ID: unique symbol;
/** Identifiant opaque d'une surface de rendu (frame principal, OOPIF, fenêtre). */
export type SurfaceId = { readonly [SURFACE_ID]: true };

/** Rectangle géométrique 2D en pixels CSS. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Perceivable =
  | 'visible'
  | 'displayNone'
  | 'visibilityHidden'
  | 'opacity0'
  | 'proxied'
  | 'ariaHidden'
  | 'inert'
  | 'offscreen'
  | 'covered';

export interface Affordances {
  click: boolean;
  typeText: boolean;
  toggle: boolean;
  select: boolean;
  focus: boolean;
  drag: boolean;
}

export const noAffordances = (): Affordances => ({
  click: false,
  typeText: false,
  toggle: false,
  select: false,
  focus: false,
  drag: false,
});

export interface RichState {
  checked: boolean | null;
  selected: boolean | null;
  expanded: boolean | null;
  pressed: boolean | null;
  disabled: boolean;
  required: boolean;
  invalid: boolean;
  readonly: boolean;
  busy: boolean;
  focused: boolean;
  multiselectable: boolean;
}

export const defaultRichState = (): RichState => ({
  checked: null,
  selected: null,
  expanded: null,
  pressed: null,
  disabled: false,
  required: false,
  invalid: false,
  readonly: false,
  busy: false,
  focused: false,
  multiselectable: false,
});

/** Nœud d'arbre unifié projeté depuis le champ perceptuel Cyclade-1. */
export interface RichNode {
  id: number;
  backendId: number;
  ref?: NodeRef;
  role: string;
  name: string;
  href?: string;
  value: string | null;
  inputType?: string;
  textStyle?: { bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean } | null;
  placeholder?: string | null;
  hint?: string;
  domName?: string;
  domId?: string;
  state: RichState;
  perceivable: Perceivable;
  affordances: Affordances;
  live: string | null;
  level: number | null;
  rect: [number, number, number, number] | null;
  occluded?: boolean;
  voulue?: boolean;
  calque?: number;
  sessionId?: string | null;
  vw?: number;
  vh?: number;
  scrollX?: number;
  scrollY?: number;
  rowContext?: string;
  colHeader?: string;
  children: RichNode[];
}

/** État de contact DOM lu directement sur un nœud par `cdp.readControlContactState` (zéro AXTree). */
export interface ContactNodeState {
  connected: boolean;
  tag: string;
  inputType: string;
  role: string;
  domName: string;
  domId: string;
  value: string;
  selectedValue: string;
  selectedText: string;
  checked: boolean | null;
  /** Partial selection is neither checked nor unchecked. */
  indeterminate?: boolean;
  selected: boolean | null;
  expanded: boolean | null;
  pressed: boolean | null;
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
  invalid: boolean;
  validationMessage: string;
  isContentEditable: boolean;
  focused: boolean;
  ariaValuenow: string;
  ariaValuetext: string;
  computedName: string;
  textContent: string;
}
