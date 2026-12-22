/**
 * Leaf type contracts and canonical constants for `Cyclade-1` (`@cyclade/engine`).
 *
 * Strictly zero internal imports from `brain/` so `observation-reuse`, `icon-evidence`,
 * `world-types`, `commit-gate`, and `cyclade1/*` remain 100% acyclic.
 */

export const CYCLADE1_ROLE40_NAMES = [
  'NOISE', 'PROSE_BLOCK', 'HEADING_MAIN', 'HEADING_SECTION', 'TABLE_HEADER', 'TABLE_CELL',
  'FIELD_LABEL', 'METRIC_VALUE', 'PRICE_VALUE', 'RATING_BADGE', 'RESULT_COUNTER',
  'NAV_LINK', 'INLINE_LINK', 'BREADCRUMB', 'CARD_LINK', 'TAB', 'PAGINATION',
  'PRIMARY_CTA', 'COMMIT_CTA', 'ACTION_BUTTON', 'ICON_BUTTON', 'DISCLOSURE_TOGGLE', 'OBSTACLE_EXIT',
  'SEARCH_INPUT', 'TEXT_INPUT', 'PASSWORD_INPUT', 'NUMERIC_CURRENCY_INPUT', 'DATE_TIME_INPUT',
  'SELECT_DROPDOWN', 'COMBOBOX_ASYNC', 'CHECKBOX_SWITCH', 'RADIO_OPTION', 'RANGE_SLIDER',
  'STEPPER_CONTROL', 'FILE_UPLOAD', 'FILTER_GROUP', 'FILTER_OPTION', 'ALERT_ERROR',
  'MEDIA_HERO_PHOTO', 'MEDIA_AVATAR_LOGO',
] as const;

export const CYCLADE1_SCENE12_NAMES = [
  'SEARCH_RESULTS', 'PRODUCT_DETAIL', 'FORM_WIZARD', 'ARTICLE_DOC',
  'DASHBOARD_TABLE', 'HOME_PORTAL', 'LOGIN_WALL', 'MEDIA_GALLERY',
  'CHECKOUT_PAYMENT', 'SETTINGS_ACCOUNT', 'CALENDAR_BOOKING', 'INBOX_FEED',
] as const;

export const CYCLADE1_STATE12_NAMES = [
  'filled', 'dirty', 'valid', 'invalid', 'disabled_dom', 'disabled_visual',
  'selected', 'checked', 'expanded', 'focused', 'required', 'loading',
] as const;

export const CYCLADE1_DELTA8_NAMES = [
  'UNCHANGED', 'FIELD_FILLED', 'VALUE_REFORMATTED', 'STATE_UNLOCKED',
  'STATE_LOCKED', 'ERROR_APPEARED', 'ERROR_CLEARED', 'NODE_REVEALED',
] as const;

export const CYCLADE1_EDGE10_NAMES = [
  'HEADS_GROUP', 'LABELS_CONTROL', 'ERROR_OF_CONTROL', 'SAME_ENTITY', 'MEDIA_OF_CARD',
  'TEXT_OF_SECTION', 'VALUE_OF_LABEL', 'ENABLES_CONTROL', 'REVEALS_CONTROL', 'CONTROLS_TARGET',
] as const;

export const CYCLADE1_CAUSAL8_NAMES = [
  'NO_EFFECT', 'NAVIGATE', 'MUTATE_IN_PAGE', 'OPEN_OVERLAY',
  'DISMISS_OVERLAY', 'COMMIT_ACTION', 'UNLOCKS_CONTROLS', 'REVEALS_FIELDS',
] as const;

export const CYCLADE1_REGION8_NAMES = [
  'OVERLAY', 'POPOVER', 'TOP_BAR', 'LEFT_RAIL', 'MAIN_STAGE', 'RIGHT_RAIL', 'BOTTOM_BAR', 'PANEL',
] as const;

export type Cyclade1Role40 = (typeof CYCLADE1_ROLE40_NAMES)[number];
export type Cyclade1Scene12 = (typeof CYCLADE1_SCENE12_NAMES)[number];
export type Cyclade1State12 = (typeof CYCLADE1_STATE12_NAMES)[number];
export type Cyclade1Delta8 = (typeof CYCLADE1_DELTA8_NAMES)[number];
export type Cyclade1Region8 = (typeof CYCLADE1_REGION8_NAMES)[number];
export type Cyclade1Edge10 = (typeof CYCLADE1_EDGE10_NAMES)[number];
export type Cyclade1Causal8 = (typeof CYCLADE1_CAUSAL8_NAMES)[number];

export const CYCLADE1_ACTION_KIND_TO_ID: Record<string, number> = {
  none: 0,
  click: 1,
  fill: 2,
  toggle: 3,
  select: 4,
  blur: 5,
};

export const NODE_DIM = 192;
export const EDGE_DIM = 32;
export const LOCAL_K = 12;
export const TEXT_MAX_TOKENS = 16;
export const URL_MAX_TOKENS = 8;
export const D_MODEL = 384;

/** Canonical SHA-256 digest of the official Cyclade-1 INT8 ONNX model (`cyclade-1-int8.onnx`, v1.1). */
export const CANONICAL_CYCLADE1_ONNX_SHA256 =
  'f955ed86da7beebda9d4b045c9642aa721701b22315ac76e0eec554ebe8407b9';

/** Canonical SHA-256 digest of the official Cyclade-1 icon prototypes bundle (`icon_prototypes.json`, 81 concepts). */
export const CANONICAL_ICON_PROTOTYPES_SHA256 =
  '6fd4b92d8b7b3858c8bdaf3eb5605edd8c2d61781c3b50f50c60f535937da87e';

export interface Cyclade1NodeTextInput {
  text?: string;
  placeholder?: string;
  ariaLabel?: string;
  liveValue?: string;
  domName?: string;
}

export interface Cyclade1InferInput {
  numNodes: number;
  nodeFeatures192: Float32Array;
  edgeSrc: Int32Array | number[];
  edgeDst: Int32Array | number[];
  edgeFeatures32: Float32Array;
  nodes: Cyclade1NodeTextInput[];
  url?: string;
  /** Optional pre-extracted [M, 3, 32, 32] float32 in [0..1] + nodeToCropSlot [N]. */
  cropPixels?: Float32Array;
  numCrops?: number;
  nodeToCropSlot?: Int32Array | Uint8Array;
  /** Optional previous frame h_temporal [N_prev * 384] for CrossTimeMagno `t-1 -> t`! */
  prevH?: Float32Array;
  prevNumNodes?: number;
  prevActionKind?: keyof typeof CYCLADE1_ACTION_KIND_TO_ID;
  prevTargetIdx?: number;
}

export interface Cyclade1Perception {
  numNodes: number;
  numEdges: number;
  hTemporal: Float32Array;       // [N * 384]
  role40Probs: Float32Array;     // [N * 40]
  scene12Probs: Float32Array;    // [12]
  state12Probs: Float32Array;    // [N * 12]
  delta8Probs: Float32Array;     // [N * 8]
  edge10Probs: Float32Array;     // [E * 10]
  edgeSrc: Int32Array;
  edgeDst: Int32Array;
  readingScore: Float32Array;    // [N]
  parent2dPred: Int32Array;      // [N] in -1..N-1
  region8Probs: Float32Array;    // [N * 8]
  anchor128: Float32Array;       // [N * 128] L2-normalized
  causal8Probs: Float32Array;    // [N * 8]
  iconAlign256: Float32Array;    // [N * 256] L2-normalized
  webTokens: Float32Array;       // [16 * 384]
  inferMs: number;
  temporalMode: boolean;
  /** True when all static model inputs matched the preceding observation. */
  reused?: true;
}

/** Self-contained ONNX Runtime session options (keeps public `.d.ts` free of transitive `onnxruntime-node` / `Buffer` leaks). */
export interface CycladeOnnxSessionOptions {
  executionProviders?: ReadonlyArray<string | Record<string, unknown>>;
  intraOpNumThreads?: number;
  interOpNumThreads?: number;
  graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'all';
  enableCpuMemArena?: boolean;
  enableMemPattern?: boolean;
  [key: string]: unknown;
}

export interface Anchor128Match {
  idx: number;
  similarity: number;
  secondBest: number;
  margin: number;
  role40: string;
}

export interface CausalGuardVerdict {
  nodeIdx: number;
  role40: string;
  roleConf: number;
  scene12: string;
  predictedCausal: string;
  causalConf: number;
  pCommitAction: number;
  pCommitCta: number;
  pDismissOverlay: number;
  pObstacleExit: number;
  isDisabled: boolean;
  isDisabledVisual: boolean;
  isInvalid: boolean;
  isLoading: boolean;
  requiresConfirmation: boolean;
  reason: string;
  enablesTargets: number[];
  revealsTargets: number[];
  controlsTargets: number[];
  boundErrorSources: number[];
}

export interface GuardEdgeIndex {
  readonly scene12: string;
  readonly enablesBySrc: Map<number, number[]>;
  readonly revealsBySrc: Map<number, number[]>;
  readonly controlsBySrc: Map<number, number[]>;
  readonly boundErrorsByDst: Map<number, number[]>;
}
