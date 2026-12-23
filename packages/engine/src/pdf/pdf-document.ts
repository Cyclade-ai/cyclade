/**
 * Bounded, 100% local PDF document loader & session manager (Mozilla PDF.js via `unpdf`).
 *
 * Security & DoS invariants:
 *   - Lazy-loads `unpdf/pdfjs` on first PDF (0 ms startup / 0 RAM cost on normal HTML pages).
 *   - Hard byte cap (`MAX_PDF_BYTES = 25 MiB`), `%PDF-` magic header check (within 1024 B preamble).
 *   - `isEvalSupported: false`, `useWorkerFetch: false`, `disableFontFace: true`, `verbosity: 0`.
 *   - Every page goes through Optical Vector-Physics Anti-IPI (`pdf-anti-ipi.ts`) before text/search/layout.
 *   - Hyperlinks strictly allowlist `http:` / `https:` (never `javascript:`, `file:`, `data:`, `vbscript:`).
 *   - Password-protected, corrupted, and oversized PDFs fail cleanly into typed `PdfLoadErrorKind`.
 */

import { sanitizePerceptualText } from '../retina/physics-types';
import {
  auditPdfPageOperatorList,
  filterAndNormalizePdfItems,
  type PdfOpsTable,
  type RawPdfTextItem,
} from './pdf-anti-ipi';
import { normalizePdfLigatures, reconstructPdfLayout } from './pdf-layout';
import type {
  OpenPdfDocument,
  PdfFormField,
  PdfLink,
  PdfLoadErrorKind,
  PdfOutlineItem,
  PdfPageLayout,
  PdfPositionedItem,
  PdfSearchHit,
} from './types';

export const MAX_PDF_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_PDF_PAGES_SEARCH = 200;
export const MAX_PDF_OUTLINE_FALLBACK_PAGES = 25;
export const PDF_OPEN_TIMEOUT_MS = 15_000;
export const PDF_PAGE_TIMEOUT_MS = 10_000;
const MAX_LAYOUT_CACHE_ENTRIES = 40;

interface PdfJsViewport {
  width: number;
  height: number;
  convertToViewportPoint(x: number, y: number): [number, number];
}

interface PdfJsObjStore {
  has?(id: string): boolean;
  get?(id: string): unknown;
}

interface PdfJsPageProxy {
  view: [number, number, number, number];
  objs?: PdfJsObjStore;
  commonObjs?: PdfJsObjStore;
  getViewport(params: { scale: number }): PdfJsViewport;
  getTextContent(params?: { includeMarkedContent?: boolean }): Promise<{
    items: RawPdfTextItem[];
    styles?: Record<string, { fontFamily?: string }>;
  }>;
  getOperatorList(): Promise<{ fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown> }>;
  getAnnotations(): Promise<Array<Record<string, unknown>>>;
  cleanup?(): void;
}

interface PdfJsDocumentProxy {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfJsPageProxy>;
  getMetadata(): Promise<{ info?: Record<string, unknown> }>;
  getOutline(): Promise<Array<Record<string, unknown>> | null>;
  getDestination(id: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
}

interface PdfJsLoadingTask {
  promise: Promise<PdfJsDocumentProxy>;
  destroy(): Promise<void>;
}

interface PdfJsModule {
  OPS: PdfOpsTable;
  getDocument(params: Record<string, unknown>): PdfJsLoadingTask;
}

let cachedPdfJs: PdfJsModule | null = null;

function loadPdfJs(): PdfJsModule {
  if (cachedPdfJs) return cachedPdfJs;
  // Lazy CJS require of `unpdf/pdfjs` (pure ESM without top-level await, natively supported
  // on Node >= 20.19 / 22.12 / 24 / 26; zero eval / zero new Function for CodeQL hygiene).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('unpdf/pdfjs') as PdfJsModule;
  if (!mod || typeof mod.getDocument !== 'function' || !mod.OPS) {
    throw new Error('Failed to load unpdf/pdfjs module');
  }
  cachedPdfJs = mod;
  return mod;
}

/** Verifies PDF magic header (`%PDF-`) within the first 1,024 bytes (ISO 32000-1 §7.5.2). */
export function hasPdfMagicHeader(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, 1024);
  for (let i = 0; i <= limit - 5; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return true;
    }
  }
  return false;
}

/** Extracts an initial 1-based `#page=N` hint from a PDF URL fragment, if present. */
export function parsePdfPageFragment(url: string): number {
  try {
    const hash = new URL(url).hash.replace(/^#/, '');
    if (!hash) return 1;
    const m = /(?:^|&)page=(\d{1,5})(?:&|$)/i.exec(hash);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 1) return n;
    }
  } catch {
    /* ignore malformed URL */
  }
  return 1;
}

export class PdfOpenError extends Error {
  readonly kind: PdfLoadErrorKind;
  constructor(kind: PdfLoadErrorKind, message: string) {
    super(message);
    this.name = 'PdfOpenError';
    this.kind = kind;
  }
}

function sanitizeSafePdfUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    // Strip embedded URL credentials before returning to SDK or 1D callers
    u.username = '';
    u.password = '';
    return u.href;
  } catch {
    return null;
  }
}

function isVisiblePdfAnnotation(
  a: Record<string, unknown>,
  convertToViewportPoint: (x: number, y: number) => [number, number],
  viewportW: number,
  viewportH: number,
): boolean {
  // ISO 32000-1 Table 165: Invisible (1), Hidden (2), NoView (32)
  const flags = Number(a.annotationFlags) || 0;
  if (Boolean(a.hidden) || (flags & (1 | 2 | 32)) !== 0) return false;
  if (!Array.isArray(a.rect) || a.rect.length < 4) return false;
  const r = a.rect.slice(0, 4).map(Number);
  if (!r.every(Number.isFinite)) return false;
  const p1 = convertToViewportPoint(r[0], r[1]);
  const p2 = convertToViewportPoint(r[2], r[3]);
  const vx0 = Math.min(p1[0], p2[0]);
  const vy0 = Math.min(p1[1], p2[1]);
  const vx1 = Math.max(p1[0], p2[0]);
  const vy1 = Math.max(p1[1], p2[1]);
  if (vx1 - vx0 < 2 || vy1 - vy0 < 2) return false;
  if (vx1 <= 0 || vx0 >= viewportW || vy1 <= 0 || vy0 >= viewportH) return false;
  return true;
}

function extractPageAnnotations(
  annots: Array<Record<string, unknown>>,
  items: PdfPositionedItem[],
  convertToViewportPoint: (x: number, y: number) => [number, number],
  viewportW: number,
  viewportH: number,
): { links: PdfLink[]; fields: PdfFormField[] } {
  const links: PdfLink[] = [];
  const seenUrls = new Set<string>();
  const fields: PdfFormField[] = [];
  const seenFields = new Set<string>();

  for (let i = 0; i < annots.length; i++) {
    const a = annots[i];
    if (!a || typeof a !== 'object') continue;
    const subtype = String(a.subtype || '');

    if (subtype === 'Link' && links.length < 30) {
      if (!isVisiblePdfAnnotation(a, convertToViewportPoint, viewportW, viewportH)) continue;
      const safeUrl = sanitizeSafePdfUrl(a.url ?? a.unsafeUrl);
      if (!safeUrl || seenUrls.has(safeUrl)) continue;
      seenUrls.add(safeUrl);

      // Resolve link label from visible Anti-IPI-approved text overlapping the link rect
      let label = '';
      if (Array.isArray(a.rect) && a.rect.length >= 4) {
        const r = a.rect.map(Number);
        if (r.every(Number.isFinite)) {
          const p1 = convertToViewportPoint(r[0], r[1]);
          const p2 = convertToViewportPoint(r[2], r[3]);
          const lx0 = Math.min(p1[0], p2[0]) - 2;
          const ly0 = Math.min(p1[1], p2[1]) - 2;
          const lx1 = Math.max(p1[0], p2[0]) + 2;
          const ly1 = Math.max(p1[1], p2[1]) + 2;
          const overlapping = items.filter((it) => {
            const cx = it.x + it.w * 0.5;
            const cy = it.y + it.h * 0.5;
            return cx >= lx0 && cx <= lx1 && cy >= ly0 && cy <= ly1;
          });
          if (overlapping.length > 0) {
            label = normalizePdfLigatures(overlapping.map((it) => it.str).join(' '))
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 120);
          }
        }
      }
      links.push({ label: label || safeUrl, url: safeUrl });
    } else if (subtype === 'Widget' && fields.length < 32) {
      if (!isVisiblePdfAnnotation(a, convertToViewportPoint, viewportW, viewportH)) continue;
      const rawName = String(a.alternativeText || a.fieldName || '').trim();
      if (!rawName) continue;
      const cleanName = sanitizePerceptualText(rawName).clean.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (!cleanName || seenFields.has(cleanName)) continue;
      seenFields.add(cleanName);
      const fieldType = sanitizePerceptualText(String(a.fieldType || 'Tx')).clean.replace(/\s+/g, '').slice(0, 24) || 'Tx';
      const isPassword = Boolean(a.password) || Boolean(a.fieldFlags && (Number(a.fieldFlags) & 8192) !== 0);
      let rawVal = '';
      if (isPassword) {
        rawVal = '[masked]';
      } else if (a.checkBox || a.radioButton) {
        rawVal = a.fieldValue && a.fieldValue !== 'Off' ? 'checked' : 'unchecked';
      } else if (typeof a.fieldValue === 'string') {
        rawVal = sanitizePerceptualText(a.fieldValue).clean.replace(/\s+/g, ' ').trim().slice(0, 120);
      }
      fields.push({ name: cleanName, fieldType, value: rawVal });
    }
  }
  return { links, fields };
}

/**
 * Opens a PDF byte buffer in memory with strict Anti-IPI, DoS bounds, and lazy page caching.
 */
export async function openPdfDocument(
  bytes: Uint8Array,
  opts: { url?: string; embedded?: boolean; initialPage?: number } = {},
): Promise<OpenPdfDocument> {
  if (bytes.byteLength > MAX_PDF_BYTES) {
    throw new PdfOpenError(
      'too_large',
      `PDF size (${(bytes.byteLength / (1024 * 1024)).toFixed(1)} MiB) exceeds 25 MiB inline reading limit.`,
    );
  }
  if (bytes.byteLength < 8 || !hasPdfMagicHeader(bytes)) {
    throw new PdfOpenError('invalid_pdf', 'Payload does not start with a valid %PDF- header.');
  }

  const pdfjs = loadPdfJs();
  // Pass a fresh copy so PDF.js internal transfer never detaches a caller-owned buffer
  const dataCopy = new Uint8Array(bytes.byteLength);
  dataCopy.set(bytes);

  const task = pdfjs.getDocument({
    data: dataCopy,
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
    stopAtErrors: false,
    verbosity: 0,
  });

  let doc: PdfJsDocumentProxy;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    doc = await Promise.race([
      task.promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new PdfOpenError('invalid_pdf', 'Timed out while parsing PDF.')), PDF_OPEN_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } catch (err) {
    if (timer) clearTimeout(timer);
    await task.destroy().catch(() => {});
    if (err instanceof PdfOpenError) throw err;
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message : String(err);
    if (name === 'PasswordException' || /password/i.test(msg)) {
      throw new PdfOpenError('password_required', 'Password-protected PDF cannot be read without a password.');
    }
    throw new PdfOpenError('invalid_pdf', `Unreadable or malformed PDF: ${msg.slice(0, 140)}`);
  } finally {
    if (timer) clearTimeout(timer);
  }

  let title: string | null = null;
  try {
    const meta = await doc.getMetadata();
    const rawTitle = meta?.info?.Title;
    if (typeof rawTitle === 'string' && rawTitle.trim()) {
      const clean = normalizePdfLigatures(sanitizePerceptualText(rawTitle).clean).replace(/\s+/g, ' ').trim();
      if (clean) title = clean.slice(0, 140);
    }
  } catch {
    /* optional metadata */
  }

  const numPages = Math.max(0, doc.numPages);
  const url = opts.url ?? '';
  const requestedPage = opts.initialPage ?? parsePdfPageFragment(url);
  const initialActivePage = numPages > 0 ? Math.max(1, Math.min(numPages, requestedPage)) : 1;

  const layoutCache = new Map<string, PdfPageLayout>();
  const layoutInFlight = new Map<string, Promise<PdfPageLayout | null>>();
  const pageLocks = new Map<number, Promise<void>>();
  let outlineCache: PdfOutlineItem[] | null = null;
  let outlineInFlight: Promise<PdfOutlineItem[]> | null = null;
  let closed = false;

  const runWithPageLock = async <T>(pageNum: number, fn: () => Promise<T>): Promise<T> => {
    const prev = pageLocks.get(pageNum) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    pageLocks.set(pageNum, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (pageLocks.get(pageNum) === chained) {
        pageLocks.delete(pageNum);
      }
    }
  };

  const getPageLayout = async (
    pageNum: number,
    pageOpts: { allowInvisibleOcr?: boolean } = {},
  ): Promise<PdfPageLayout | null> => {
    if (closed || pageNum < 1 || pageNum > numPages) return null;
    const allowOcr = Boolean(pageOpts.allowInvisibleOcr);
    const cacheKey = `${pageNum}:${allowOcr ? 'ocr' : 'strict'}`;
    const hit = layoutCache.get(cacheKey);
    if (hit) return hit;

    // Singleflight coalesce identical concurrent requests (e.g. getPageLayout(1) + getOutline() fallback)
    const pending = layoutInFlight.get(cacheKey);
    if (pending) return pending;

    const work = runWithPageLock(pageNum, async (): Promise<PdfPageLayout | null> => {
      if (closed) return null;
      const recheck = layoutCache.get(cacheKey);
      if (recheck) return recheck;

      let pageTimer: ReturnType<typeof setTimeout> | null = null;
      const page = await doc.getPage(pageNum);
      try {
        const vp = page.getViewport({ scale: 1 });
        const [tc, opList, annots] = await Promise.race([
          Promise.all([
            page.getTextContent({ includeMarkedContent: false }),
            page.getOperatorList(),
            page.getAnnotations().catch(() => [] as Array<Record<string, unknown>>),
          ]),
          new Promise<never>((_resolve, reject) => {
            pageTimer = setTimeout(
              () => reject(new Error(`Timed out reading PDF page ${pageNum}`)),
              PDF_PAGE_TIMEOUT_MS,
            );
            pageTimer.unref?.();
          }),
        ]);
        const viewBox = Array.isArray(page.view) && page.view.length >= 4
          ? ([page.view[0], page.view[1], page.view[2], page.view[3]] as [number, number, number, number])
          : ([0, 0, vp.width, vp.height] as [number, number, number, number]);
        const resolveObj = (id: string): unknown => {
          try {
            if (page.objs?.has?.(id)) return page.objs.get?.(id);
            if (page.commonObjs?.has?.(id)) return page.commonObjs.get?.(id);
          } catch {
            /* best effort */
          }
          return undefined;
        };
        const audit = auditPdfPageOperatorList(opList, pdfjs.OPS, viewBox, resolveObj);
        const { items, stats } = filterAndNormalizePdfItems(
          tc.items,
          tc.styles,
          audit,
          (x, y) => vp.convertToViewportPoint(x, y),
          vp.width,
          vp.height,
          { allowInvisibleOcr: allowOcr },
        );
        const { links, fields } = extractPageAnnotations(
          annots,
          items,
          (x, y) => vp.convertToViewportPoint(x, y),
          vp.width,
          vp.height,
        );
        const layout = reconstructPdfLayout(items, vp.width, vp.height, pageNum, stats, links, fields);
        if (layoutCache.size >= MAX_LAYOUT_CACHE_ENTRIES) {
          const oldestKey = layoutCache.keys().next().value;
          if (oldestKey !== undefined) layoutCache.delete(oldestKey);
        }
        layoutCache.set(cacheKey, layout);
        return layout;
      } finally {
        if (pageTimer) clearTimeout(pageTimer);
        try {
          page.cleanup?.();
        } catch {
          /* best effort */
        }
      }
    }).finally(() => {
      if (layoutInFlight.get(cacheKey) === work) {
        layoutInFlight.delete(cacheKey);
      }
    });

    layoutInFlight.set(cacheKey, work);
    return work;
  };

  const resolveDestPage = async (dest: unknown): Promise<number | null> => {
    try {
      let arr: unknown[] | null = null;
      if (typeof dest === 'string') arr = await doc.getDestination(dest);
      else if (Array.isArray(dest)) arr = dest;
      if (!arr || arr.length === 0) return null;
      const ref = arr[0];
      if (typeof ref === 'number' && Number.isInteger(ref)) return ref + 1;
      if (ref && typeof ref === 'object') {
        const idx = await doc.getPageIndex(ref);
        if (Number.isInteger(idx) && idx >= 0) return idx + 1;
      }
    } catch {
      /* unresolved outline destination */
    }
    return null;
  };

  const getOutline = async (capPages = MAX_PDF_OUTLINE_FALLBACK_PAGES): Promise<PdfOutlineItem[]> => {
    if (closed) return [];
    if (outlineCache) return outlineCache;
    if (outlineInFlight) return outlineInFlight;

    const work = (async (): Promise<PdfOutlineItem[]> => {
      // 1. Prefer native PDF bookmarks (`doc.getOutline()`) — zero page parsing cost even on 500-page PDFs!
      try {
        const rawOutline = await doc.getOutline();
        if (Array.isArray(rawOutline) && rawOutline.length > 0) {
          const items: PdfOutlineItem[] = [];
          const walk = async (entries: Array<Record<string, unknown>>, level: number): Promise<void> => {
            for (const entry of entries) {
              if (items.length >= 80) return;
              const rawTitle = typeof entry.title === 'string' ? entry.title : '';
              const clean = normalizePdfLigatures(sanitizePerceptualText(rawTitle).clean).replace(/\s+/g, ' ').trim();
              if (clean) {
                const pg = await resolveDestPage(entry.dest);
                items.push({ title: clean.slice(0, 120), page: pg, level });
              }
              if (Array.isArray(entry.items) && entry.items.length > 0 && level < 3) {
                await walk(entry.items as Array<Record<string, unknown>>, level + 1);
              }
            }
          };
          await walk(rawOutline, 1);
          if (items.length > 0) {
            outlineCache = items;
            return items;
          }
        }
      } catch {
        /* fall back to heading synthesis */
      }

      // 2. Fallback: synthesize outline from reconstructed headings on the first `capPages` pages
      const limit = Math.min(numPages, Math.max(1, capPages));
      const synth: PdfOutlineItem[] = [];
      for (let p = 1; p <= limit && synth.length < 60; p++) {
        const lay = await getPageLayout(p);
        if (!lay) continue;
        for (const b of lay.blocks) {
          if (b.type === 'heading' && synth.length < 60) {
            synth.push({ title: b.text.slice(0, 120), page: p, level: b.level });
          }
        }
      }
      outlineCache = synth;
      return synth;
    })().finally(() => {
      if (outlineInFlight === work) outlineInFlight = null;
    });

    outlineInFlight = work;
    return work;
  };

  const search = async (
    query: string,
    searchOpts: { maxPages?: number; allowInvisibleOcr?: boolean } = {},
  ): Promise<PdfSearchHit[]> => {
    if (closed) return [];
    const q = normalizePdfLigatures(query).normalize('NFC').replace(/\s+/g, ' ').trim();
    if (!q) return [];
    const qLow = q.toLowerCase();
    const limit = Math.min(numPages, Math.max(1, searchOpts.maxPages ?? MAX_PDF_PAGES_SEARCH));
    const hits: PdfSearchHit[] = [];

    for (let p = 1; p <= limit; p++) {
      const lay = await getPageLayout(p, { allowInvisibleOcr: searchOpts.allowInvisibleOcr });
      if (!lay || lay.blocks.length === 0) continue;
      const fullText = lay.blocks.map((b) => b.text).join('\n');
      const low = fullText.normalize('NFC').toLowerCase();
      const idx = low.indexOf(qLow);
      if (idx >= 0) {
        const start = Math.max(0, idx - 55);
        const end = Math.min(fullText.length, idx + q.length + 75);
        const snippet =
          (start > 0 ? '…' : '') +
          fullText.slice(start, end).replace(/\s+/g, ' ').trim() +
          (end < fullText.length ? '…' : '');
        hits.push({ page: p, snippet });
      }
    }
    return hits;
  };

  const openDoc: OpenPdfDocument = {
    url,
    embedded: Boolean(opts.embedded),
    numPages,
    title,
    byteLength: bytes.byteLength,
    activePage: initialActivePage,
    getPageLayout,
    getOutline,
    search,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      layoutCache.clear();
      layoutInFlight.clear();
      pageLocks.clear();
      outlineCache = null;
      outlineInFlight = null;
      await task.destroy().catch(() => {});
    },
  };

  return openDoc;
}
