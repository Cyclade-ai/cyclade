/**
 * Public and internal TypeScript contracts for Cyclade's native PDF engine.
 *
 * 100% local (Mozilla PDF.js via `unpdf`), zero cloud calls, zero native binaries,
 * with optical vector-physics Anti-IPI filtering and 2D layout / table reconstruction.
 */

export type PdfBlockType = 'heading' | 'paragraph' | 'table' | 'list';
export type PdfColumn = 'full' | 'col1' | 'col2' | 'col3';

/** Positioned text fragment in top-left page coordinates (`[0..pageW, 0..pageH]`). */
export interface PdfPositionedItem {
  str: string;
  /** Left X in viewport points (origin top-left). */
  x: number;
  /** Top Y in viewport points (origin top-left). */
  y: number;
  /** Width in viewport points. */
  w: number;
  /** Font height in viewport points. */
  h: number;
  /** Optional bold font signal derived from PDF font family metadata. */
  bold?: boolean;
}

export interface PdfBlock {
  type: PdfBlockType;
  /** Heading level (1–3) when `type === 'heading'`, otherwise 0. */
  level: number;
  text: string;
  /** Populated when `type === 'table'`: `[headers, ...dataRows]`. */
  rows?: string[][];
  /** Populated when `type === 'list'`: individual list items. */
  items?: string[];
  /** Bounding box in page percentage `[x%, y%, w%, h%]` (origin top-left). */
  rect: [number, number, number, number];
  column: PdfColumn;
}

export interface PdfLink {
  /** Visible link label resolved from overlapping text (or sanitized URL fallback). */
  label: string;
  /** Strictly `http:` or `https:` URL (never `javascript:`, `file:`, or `data:`). */
  url: string;
}

export interface PdfFormField {
  name: string;
  fieldType: string;
  value: string;
}

export interface PdfOutlineItem {
  title: string;
  /** 1-based page number when resolvable, otherwise `null`. */
  page: number | null;
  level: number;
}

export type PdfAntiIpiReason =
  | 'invisible_tr3'
  | 'alpha_zero'
  | 'micro_font'
  | 'clipped_offpage'
  | 'low_contrast'
  /** Painted over by a later shape, image or annotation. */
  | 'covered'
  /** In an optional content group (a layer) that is switched off. */
  | 'layer_off';

export interface PdfAntiIpiStats {
  totalRuns: number;
  keptRuns: number;
  filteredRuns: number;
  byReason: Partial<Record<PdfAntiIpiReason, number>>;
  hasLargeImage: boolean;
  suppressedInvisibleOcr: number;
  /** Runs of an invisible OCR layer that the host asked to read. */
  admittedInvisibleOcr?: number;
  /** Pictures and shapes that stand out from white paper. */
  drawings?: number;
  unicodeStripped: number;
  opListTruncated: boolean;
}

export interface PdfPageLayout {
  pageNumber: number;
  width: number;
  height: number;
  columns: 1 | 2 | 3;
  blocks: PdfBlock[];
  links: PdfLink[];
  fields: PdfFormField[];
  scannedPage: boolean;
  /** Form fields left out of `fields`. */
  moreFields?: number;
  antiIpi: PdfAntiIpiStats;
}

export interface PdfSearchHit {
  /** 1-based PDF page number. */
  page: number;
  snippet: string;
}

export type PdfLoadErrorKind = 'password_required' | 'invalid_pdf' | 'too_large' | 'fetch_failed';

export interface PdfReadOptions {
  /** 1-based page number to read (defaults to current active page or 1). */
  page?: number;
  /** Optional list of 1-based page numbers to read (capped at 20). */
  pages?: number[];
  /** Include full table of contents / outline. */
  outline?: boolean;
  /** Search query across document pages (case-insensitive, Anti-IPI filtered). */
  query?: string;
  /**
   * SDK-only opt-in (NEVER exposed to MCP): allow reading invisible `3 Tr` OCR text
   * on pages that contain zero directly painted text and a full-page raster image.
   * Defaults to `false` (strict Anti-IPI).
   */
  allowInvisibleOcr?: boolean;
}

export interface PdfReadResult {
  ok: boolean;
  url: string;
  title: string | null;
  numPages: number;
  activePage: number;
  embedded: boolean;
  error?: PdfLoadErrorKind;
  errorMessage?: string;
  layout?: PdfPageLayout;
  pages?: Array<{ page: number; text: string; layout: PdfPageLayout }>;
  text: string;
  outline?: PdfOutlineItem[];
  hits?: PdfSearchHit[];
  antiIpiFilteredCount: number;
}

/** Snapshot attached to `CycladeWorld.pdf` for deterministic `Cyclade-1D` rendering. */
export interface PdfWorldState {
  url: string;
  embedded: boolean;
  title: string | null;
  numPages: number;
  activePage: number;
  error?: PdfLoadErrorKind;
  errorMessage?: string;
  layout?: PdfPageLayout;
  outline: PdfOutlineItem[];
  /** Number of bookmarks in the file. */
  outlineTotal?: number;
  showFullOutline?: boolean;
  antiIpiFilteredCount: number;
}

export interface OpenPdfDocument {
  readonly url: string;
  readonly embedded: boolean;
  readonly numPages: number;
  readonly title: string | null;
  readonly byteLength: number;
  activePage: number;
  getPageLayout(pageNum: number, opts?: { allowInvisibleOcr?: boolean }): Promise<PdfPageLayout | null>;
  getOutline(capPages?: number): Promise<PdfOutlineItem[]>;
  getOutlinePreview(): Promise<{ items: PdfOutlineItem[]; total: number }>;
  search(query: string, opts?: { maxPages?: number; allowInvisibleOcr?: boolean }): Promise<PdfSearchHit[]>;
  close(): Promise<void>;
}
