/**
 * Leaf type contracts for `CycladeWorld` (`@cyclade/engine`).
 *
 * Strictly acyclic: imports only leaf types from `shared/`, `retina/`, and `brain/cyclade1-types.ts`.
 */

import type { ValidationIssue } from '../shared/validation-constraints';
import type { PdfWorldState } from '../pdf/types';
import type { AtomeVisuel, PerceptualSecurityStats, VisualViewportRect } from '../retina/physics-types';
import type { NativeWebMcpTool, RetinaFrame } from '../retina/capture-probes';
import type {
  Anchor128Match,
  CausalGuardVerdict,
  Cyclade1Causal8,
  Cyclade1Delta8,
  Cyclade1Perception,
  Cyclade1Region8,
  Cyclade1Role40,
  Cyclade1Scene12,
} from './cyclade1-types';

export const CONTROL_CHANGE_KINDS = [
  'ERROR_APPEARED',
  'ERROR_CHANGED',
  'ERROR_CLEARED',
  'STATE_LOCKED',
  'STATE_UNLOCKED',
  'CHECKED',
  'UNCHECKED',
  'EXPANDED',
  'COLLAPSED',
  'SELECTED',
  'DESELECTED',
  'FIELD_REVEALED',
] as const;

/** Value-free control transition. Handles always refer to the new frame. */
export type ControlChange =
  | { nodeIdx: number; kind: 'ERROR_APPEARED' | 'ERROR_CHANGED'; reason: ValidationIssue }
  | { nodeIdx: number; kind: Exclude<(typeof CONTROL_CHANGE_KINDS)[number], 'ERROR_APPEARED' | 'ERROR_CHANGED'> };

export interface CycladeNodeState12 {
  filled: number;
  dirty: number;
  valid: number;
  invalid: number;
  disabledDom: number;
  disabledVisual: number;
  selected: number;
  checked: number;
  expanded: number;
  focused: number;
  required: number;
  loading: number;
}

export interface CycladeNode {
  /** Handle stable `@idx` dans ce `CycladeWorld`. */
  idx: number;
  atom: AtomeVisuel;
  /** Tête 1 : rôle fin 40 classes Cyclade-1. */
  role40: Cyclade1Role40;
  roleConf: number;
  /** Tête 2 : région spatiale 2D 8 classes Cyclade-1. */
  region8: Cyclade1Region8;
  regionConf: number;
  /** Tête 3 : parent hiérarchique 2D prédit (`-1` = racine). */
  parent2d: number;
  /** Tête 4 : saillance d'ordre de lecture humain. */
  readingScore: number;
  /** Tête 5 : conséquence causale prédite en cas d'interaction. */
  causal8: Cyclade1Causal8;
  causalConf: number;
  /** Tête 6 : 12 états physiques/visuels live. */
  state12: CycladeNodeState12;
  /** Tête 7 : changement temporel `t-1 → t` (`CrossTimeMagno`). */
  delta8: Cyclade1Delta8;
  deltaConf: number;
  /** Browser-reported issue, distinct from a neural invalidity prediction. */
  validationIssue?: ValidationIssue;
  /** Explicit validity evidence was available in this frame. */
  validationChecked?: boolean;
  /** Unique visible label painted behind a transparent checkbox in this observation. */
  paintedCheckLabel?: number;
  /** Tête 8 : signification zero-shot multilingue d'icône sans texte (`iconAlign256`). */
  iconConcept?: string;
  iconScore?: number;
  /** Visual hypothesis supported by both render polarities. Never a visible label. */
  iconConsistent?: boolean;
  /** One neural vote corroborated by the visible outline. No escape privileges. */
  iconShapeMatch?: string;
  /** Tête 9 : empreinte structurelle 128-D auto-cicatrisante (`anchor128`). */
  anchor128: Float32Array;
  /** Valeur JS live auditée (`el.value`) pour un champ `<input>`/`<textarea>` visible (ex. liens de partage peuplés par JS). */
  liveValue?: string;
  /** `true` si la sonde CSS live (`getComputedStyle`) confirme que le texte du contrôle est invisible (`color:transparent`, `font-size:0`, contraste `< 1.8`). */
  valueOpticallyHidden?: boolean;
  /** Verdict complet pré-action (Commit Gate + disabled + invalid + loading + déblocage). */
  guard: CausalGuardVerdict;
  /** Est interactif (natif DOM ou rôle/affordance Cyclade-1). */
  interactive: boolean;
}

export interface CycladeEdgeGraph {
  /** `dst -> src[]` (`LABELS_CONTROL` + Gestalt W3C `<label for>` / `aria-labelledby`). */
  labeledBy: Map<number, number[]>;
  /** `dst -> src[]` (`ERROR_OF_CONTROL` + W3C `aria-errormessage`). */
  errorsOf: Map<number, number[]>;
  /** `dst -> src[]` (`HEADS_GROUP`). */
  headedBy: Map<number, number[]>;
  /** `src -> dst[]` (`VALUE_OF_LABEL`). */
  valueOf: Map<number, number[]>;
  /** `a -> b[]` symétrique (`SAME_ENTITY`). */
  sameEntity: Map<number, number[]>;
  /** `src -> dst[]` (`MEDIA_OF_CARD`). */
  mediaOf: Map<number, number[]>;
  /** `src -> dst[]` (`TEXT_OF_SECTION` : bloc texte -> en-tête de section). */
  textOfSection: Map<number, number[]>;
  /** `src -> dst[]` (`ENABLES_CONTROL`). */
  enables: Map<number, number[]>;
  /** `dst -> src[]` inverse de `ENABLES_CONTROL` / `REVEALS_CONTROL` / `CONTROLS_TARGET`. */
  unlockedBy: Map<number, number[]>;
  /** `src -> dst[]` (`REVEALS_CONTROL`). */
  reveals: Map<number, number[]>;
  /** `src -> dst[]` (`CONTROLS_TARGET`). */
  controls: Map<number, number[]>;
}

export interface TemporalActionMemory {
  kind: 'click' | 'fill' | 'toggle' | 'select' | 'blur';
  targetIdx: number;
  url: string;
}

export interface AntiBotSignal {
  blocked: boolean;
  kind: 'http_block' | 'challenge_text' | 'captcha_iframe';
  reason: string;
}

export interface PageSignals {
  httpStatus?: number;
  antiBot?: AntiBotSignal;
  consentWall?: boolean;
  pdfDocument?: boolean;
  embeddedPdf?: boolean;
}

export interface CycladeWorld {
  readonly url: string;
  readonly title: string;
  readonly viewport: { width: number; height: number };
  readonly deviceViewport: { width: number; height: number };
  readonly visualViewport?: VisualViewportRect;
  readonly scroll: { x: number; y: number; docWidth: number; docHeight: number };
  readonly dpr: number;
  /** Tête 10 (page) : scène 12 classes Cyclade-1. */
  readonly scene12: Cyclade1Scene12;
  readonly sceneConf: number;
  readonly nodes: readonly CycladeNode[];
  readonly edges: CycladeEdgeGraph;
  readonly perception: Cyclade1Perception;
  readonly retina: RetinaFrame;
  readonly temporalMode: boolean;
  readonly semanticSimilarity: number | null;
  readonly pageChanged: boolean;
  /** `true` lorsqu'une action sur la même page n'a produit aucun changement sémantique/DOM visible (`webTokens` + `delta8`). */
  readonly noOpAction: boolean;
  /** Same browser node visible in both observations. No field values or page strings. */
  readonly controlChanges?: readonly ControlChange[];
  /** Correspondences across replaced nodes. Informational only, never proof for replay. */
  readonly remountedControlChanges?: readonly ControlChange[];
  /** Timing only. A change between observations does not prove which event caused it. */
  readonly controlChangeSource?: 'action' | 'observation';
  /** Indique si le vocabulaire multilingue Potion-101 (`potion101_32k`) était chargé lors de l'inférence. */
  readonly potionLoaded: boolean;
  readonly hasScrim: boolean;
  readonly occludedCount: number;
  /** Number of Plan-0 atoms occluded specifically by a `zPlane >= 1` overlay/scrim (excludes same-plane Plan-0 overlaps). */
  readonly occludedByOverlayCount?: number;
  readonly blockingOverlay: boolean;
  readonly loading: boolean;
  readonly security?: PerceptualSecurityStats;
  /** Deterministic observational telemetry (HTTP status, WAF/anti-bot challenge, consent-or-pay wall). Never mutates `scene12`. */
  readonly pageSignals?: PageSignals;
  /** Native PDF state (main-frame or embedded PDF), populated via optical Anti-IPI PDF engine. */
  readonly pdf?: PdfWorldState;
  readonly nativeWebMcp: readonly NativeWebMcpTool[];
  readonly inferMs: number;
  readonly captureMs: number;
  readonly timestampMs: number;

  /** Libellé humain consolidé d'un nœud (`LABELS_CONTROL` + texte + placeholder + icône 256-D + nom). */
  labelOf(idx: number): string;
  /** Résout un vecteur `anchor128` 128-D dans cette page. */
  matchAnchor128(vec128: Float32Array | readonly number[], minSim?: number): Anchor128Match | null;
  /** Trouve les nœuds structurellement équivalents à `@idx` par cosinus `anchor128`. */
  similarTo(
    idx: number,
    opts?: { minSimilarity?: number; limit?: number; sameRoleOnly?: boolean },
  ): Array<{ idx: number; similarity: number }>;
}
