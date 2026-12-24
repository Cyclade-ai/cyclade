import type { ButtonCaption, ControlGroup, ShadowLabelRequest } from "../control-identity";
import type { CssWords } from "../evidence-store";
import type {
  AtomeVisuel,
  BoiteVisuelle,
  MediaKind,
  OopifSnapshotInput,
  OptiqueAtome,
  OptionsPhysique,
  PerceptualSecurityStats,
  Rect,
  Rgba,
  TableCellGeometry,
} from "../physics-types";

export interface ClippedLinkMeta {
  /** Tightest ancestor clipping container rect in document coordinates. */
  clipBox: Rect;
}

/** Side-table of horizontally clipped table-cell link atoms needing live Range prefix refinement. */
export const clippedLinkMeta = new WeakMap<AtomeVisuel, ClippedLinkMeta>();

export type RawOptics = OptiqueAtome & { colorAlpha: number; fgRaw: Rgba };

export interface RawNodeInfo {
  symbolAction?: boolean;
  rowContext?: import("./row-context").RowContext;
  /** Raw text of the labels of a field, painted or not. Handle checks only. */
  fieldLabel?: readonly string[];
  /** `text` without the words that CSS adds. Set only when they differ. */
  domText?: string;
  cssWords?: readonly CssWords[];
  /** A link to a page of a manual, resolved against the document address. */
  manualLink?: true;
  /** Text inside a link, which is the control that acts. */
  inlineInLink?: true;
  dimmedAction?: boolean;
  graphicOnly?: boolean;
  isolatedSprite?: boolean;
  foreignTextOverlap?: boolean;
  buttonGlyph?: Rect;
  toolbarGlyph?: Rect;
  tileCaption?: boolean;
  tileWrapper?: number;
  tileCheck?: number | null;
  checkTitle?: number | null;
  buttonCaption?: ButtonCaption;
  selectionScore: number;
  ni: number;
  group?: ControlGroup;
  choiceName?: string;
  menuTrigger: boolean;
  bid: number;
  tag: string;
  inputType: string;
  roleAttr: string;
  text: string;
  nameHint: string;
  /** Strictly internal accessible names for Commit Gate escalation & TOCTOU — never rendered to 1D. */
  guardNameHints?: string[];
  formActionAttr?: string;
  ariaLabelAttr?: string;
  rawHrefAttr?: string;
  rawHrefHash?: string;
  rawTextHash?: string;
  valeur: string;
  placeholder: string;
  href: string;
  imgSrc: string;
  hasBgImage?: boolean;
  mediaKind?: MediaKind;
  hasPopup: string;
  isDropdown: boolean;
  isInlineProseLink: boolean;
  isToggle: boolean;
  isTab: boolean;
  isImgLinkOnly: boolean;
  isProseBlock: boolean;
  proseParentBid: number;
  parentTextRatio: number;
  childLinkCount: number;
  hasChevronCue: boolean;
  hasRatingCue: boolean;
  isBreadcrumb: boolean;
  isMainContent: boolean;
  isClipped: boolean;
  scrollClippedOut?: boolean;
  paintClipVpRect?: Rect;
  clippedLinkBox?: Rect;
  clickPoint: [number, number];
  forAttr: string;
  idAttr: string;
  clickAttr: boolean;
  editable: boolean;
  disabled: boolean;
  required: boolean;
  /** `true` si `aria-invalid="true"`; `false` si `aria-invalid="false"` explicite; `undefined` sinon. */
  invalidExplicit?: boolean;
  invalid: boolean;
  checked: boolean | null;
  indeterminate?: boolean;
  selected: boolean;
  expanded: boolean | null;
  docRect: Rect;
  vpRect: Rect;
  paintOrder: number;
  stackingContext: boolean;
  fixedOrSticky: boolean;
  fixedRootId: number;
  position: string;
  cursorPointer: boolean;
  pointerNone: boolean;
  scrollable: boolean;
  hasBackdropBlur?: boolean;
  optique: RawOptics;
  isClickable: boolean;
  hasListener: boolean;
  parentIdx: number;
  childCount: number;
  ownWords?: boolean;
  frameUid: number;
  frameDepth: number;
  frameId: string;
  frameSessionId: string | null;
  frameOrigin: 'main' | 'same-origin' | 'cross-origin';
  frameOwnerBackendId: number;
  frameOriginX: number;
  frameOriginY: number;
  inShadowDom?: 'open' | 'closed';
  shadowScope: number;
  pendingLabels?: ShadowLabelRequest;
  pickerLabels?: number[];
  pickerOwner?: number;
  tableCell?: TableCellGeometry;
  preBlockId?: number;
  preLineId?: number;
  labelledByAttr?: string;
  errorMessageAttr?: string;
  externalLabelBids?: number[];
  /** aria-errormessage references in the same document and shadow root. */
  externalErrorBids?: number[];
  inForm: boolean;
  isSubmitButton: boolean;
  sensitiveSubmission?: number;
  sensitiveEnter?: number;
  defaultSubmitterId?: number;
  labelTargetBackendId?: number;
  domName?: string;
  testId?: string;
  autocomplete?: string;
  textMasked?: boolean;
  inputMode?: string;
  minAttr?: string;
  maxAttr?: string;
  stepAttr?: string;
  /** A number input declares a suggestion list. No option values or identifiers. */
  numberList?: boolean;
  ariaValuetext?: string;
  ariaValuenow?: string;
  ariaPressed?: boolean | null;
}

export interface FrameExtractCtx {
  depth: number;
  originX: number;
  originY: number;
  clipRect: Rect | null;
  hostOpacity: number;
  hostBg: Rgba;
  hostFixedRootId: number;
  hostPaintOrder: number;
  sessionId: string | null;
  frameOrigin: 'main' | 'same-origin' | 'cross-origin';
  ownerBackendId: number;
  dpr: number;
  frameUid: number;
}

export interface HiddenInput {
  bid: number;
  inputType: string;
  checked: boolean;
  disabled: boolean;
  required: boolean;
  nameHint: string;
  isDropdownHint: boolean;
  choiceName?: string;
}

export interface TableContext {
  table: number;
  row: number;
  inHead?: boolean;
  sticky?: boolean;
  hasData?: boolean;
  unscoped?: TableCellGeometry[];
  cell?: TableCellGeometry;
  stickyHeaderBottom?: number;
}

export interface SharedExtractState {
  t0: number;
  vw: number;
  vh: number;
  dpr: number;
  scrollX: number;
  scrollY: number;
  maxAtomes: number;
  vpArea: number;
  listeners: ReadonlySet<number> | undefined;
  opts: OptionsPhysique;
  mainDocs: unknown[];
  toolButtonId: number;
  boites: BoiteVisuelle[];
  scrim: BoiteVisuelle | null;
  preCandidates: RawNodeInfo[];
  anchors: Map<number, string>;
  unrendered: Map<number, number>;
  simpleTargets: Set<number>;
  hasSticky: boolean;
  foreignNavigation: ((ni: number, boxId: number) => boolean) | undefined;
  registerMainCaption: ((a: AtomeVisuel, ni: number) => void) | undefined;
  indexCardLinks: ((atoms: AtomeVisuel[], selected: RawNodeInfo[]) => void) | undefined;
  indexNavigation: ((atoms: AtomeVisuel[], selected: RawNodeInfo[]) => void) | undefined;
  docWidth: number;
  docHeight: number;
  rootPageBg: Rgba;
  nextFrameUid: number;
  nbDocuments: number;
  nbIframesSameOrigin: number;
  nbIframesCrossOrigin: number;
  security: PerceptualSecurityStats;
  oopifByOwner: Map<string, OopifSnapshotInput>;
  visitedDocs: Set<string>;
  visitedOopifs: Set<string>;
  recordHidden: (docKeyLocal: string, niLocal: number, reason: string) => void;
  recordUnicodeStrip: (docKeyLocal: string, niLocal: number) => void;
  snapshotColor: (raw: string) => Rgba | null;
  snapshotRgba: (raw: string) => Rgba;
  extractDoc: (docsArr: unknown[], docIdx: number, strings: string[], ctx: FrameExtractCtx) => void;
}
