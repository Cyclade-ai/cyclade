/**
 * SSRF-Safe CDP PDF Byte Extraction & Per-Page PDF Session Manager.
 *
 * Byte acquisition hierarchy (zero unguarded network requests!):
 *   - Tier 0 (`data:application/pdf;base64,...`): direct Node decode (0 network, <= 25 MiB cap).
 *   - Tier 1 (Cached main/child/OOPIF PDFs): AFTER scheme + `assertSafeNavigationUrlWithDns` check,
 *     `Page.getResourceContent({ frameId, url })` reads exact bytes straight from Chromium's
 *     already-fetched resource with **0 extra HTTP requests** (works behind HttpOnly auth cookies,
 *     SSO, 1-time signed URLs, and POST-to-PDF responses!).
 *   - Tier 2 (`Cache-Control: no-store` / `blob:`): streams via `Page.createIsolatedWorld` +
 *     `fetch(url, { credentials: 'include', redirect: 'error' })` with a strict 25 MiB streaming
 *     abort cap and 15s timeout.
 *
 * SECURITY INVARIANT: NEVER calls CDP `Network.loadNetworkResource` (which bypasses
 * `Fetch.requestPaused` SSRF interception on 302 redirects!).
 */

import { Buffer } from 'node:buffer';
import type { CdpSession } from '@cyclade/cdp-core';
import { assertSafeNavigationUrlWithDns, type NavigationGuardOptions } from '../browser/security';
import {
  MAX_PDF_BYTES,
  PdfOpenError,
  hasPdfMagicHeader,
  openPdfDocument,
  parsePdfPageFragment,
} from './pdf-document';
import type {
  OpenPdfDocument,
  PdfLoadErrorKind,
  PdfOutlineItem,
  PdfWorldState,
} from './types';

export interface PdfFrameDescriptor {
  frameId: string;
  url: string;
  sessionId?: string;
  main: boolean;
}

const PDF_FETCH_TIMEOUT_MS = 15_000;

export function decodeDataPdfUrl(url: string): Uint8Array {
  // Strip any `#page=N` fragment before decoding payload bytes
  const withoutFrag = url.split('#')[0];
  const m = /^data:([^,]*?)(;base64)?,([\s\S]*)$/i.exec(withoutFrag);
  if (!m) throw new PdfOpenError('invalid_pdf', 'Malformed data: PDF URL.');
  const isBase64 = Boolean(m[2]);
  const payload = m[3] ?? '';
  const estBytes = isBase64 ? Math.ceil((payload.length * 3) / 4) : payload.length;
  if (estBytes > MAX_PDF_BYTES) {
    throw new PdfOpenError('too_large', 'Inline data: PDF exceeds 25 MiB limit.');
  }
  let buf: Buffer;
  if (isBase64) {
    buf = Buffer.from(payload, 'base64');
  } else {
    let decoded: string;
    try {
      decoded = decodeURIComponent(payload);
    } catch {
      throw new PdfOpenError('invalid_pdf', 'Malformed percent-encoding in data: PDF URL.');
    }
    buf = Buffer.from(decoded, 'latin1');
  }
  if (buf.byteLength > MAX_PDF_BYTES) {
    throw new PdfOpenError('too_large', 'Inline data: PDF exceeds 25 MiB limit.');
  }
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!hasPdfMagicHeader(bytes)) {
    throw new PdfOpenError('invalid_pdf', 'data: payload does not start with %PDF-.');
  }
  return bytes;
}

async function assertPdfFrameUrlSafe(
  url: string,
  currentUrl: string,
  allowLocalhost: boolean,
  navGuardOpts: NavigationGuardOptions,
): Promise<void> {
  // Unwrap same-origin `blob:http(s)://...` currentUrl so same-origin checks inspect the underlying HTTP(S) origin
  let effectiveCurrentUrl = currentUrl;
  if (currentUrl.startsWith('blob:')) {
    try {
      const cu = new URL(currentUrl.slice(5));
      if (cu.protocol === 'http:' || cu.protocol === 'https:') effectiveCurrentUrl = cu.href;
    } catch {
      effectiveCurrentUrl = '';
    }
  }
  if (url.startsWith('blob:')) {
    const inner = url.slice(5);
    let innerUrl: URL;
    try {
      innerUrl = new URL(inner);
    } catch {
      throw new PdfOpenError('fetch_failed', 'Invalid blob: PDF URL.');
    }
    if (innerUrl.protocol !== 'http:' && innerUrl.protocol !== 'https:') {
      throw new PdfOpenError('fetch_failed', 'Blocked non-HTTP(S) blob: PDF origin.');
    }
    await assertSafeNavigationUrlWithDns(innerUrl.origin, effectiveCurrentUrl, allowLocalhost, navGuardOpts);
    return;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PdfOpenError('fetch_failed', 'Invalid PDF URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new PdfOpenError('fetch_failed', `Blocked PDF protocol: ${parsed.protocol}`);
  }
  await assertSafeNavigationUrlWithDns(url, effectiveCurrentUrl, allowLocalhost, navGuardOpts);
}

/**
 * Retrieves raw PDF bytes for a Chromium frame using Tier 0 (`data:`) -> SSRF/scheme guard ->
 * Tier 1 (`Page.getResourceContent`, 0 extra requests) -> Tier 2 (isolated-world streaming
 * `fetch` with `redirect: 'error'` and 25 MiB hard cap).
 */
export async function fetchPdfBytesFromFrame(
  cdp: CdpSession,
  navGuardOpts: NavigationGuardOptions,
  frame: PdfFrameDescriptor,
  allowLocalhost = false,
): Promise<Uint8Array> {
  const url = frame.url;
  if (!url) throw new PdfOpenError('fetch_failed', 'Missing PDF frame URL.');

  if (url.startsWith('data:')) {
    return decodeDataPdfUrl(url);
  }

  // Enforce strict scheme & SSRF validation BEFORE BOTH Tier 1 (cached resource read) and Tier 2!
  const currentUrl = cdp.lastUrl || '';
  await assertPdfFrameUrlSafe(url, currentUrl, allowLocalhost, navGuardOpts);

  const send = (method: string, params: Record<string, unknown>, timeoutMs = 8_000) =>
    frame.sessionId
      ? cdp.sendTo(frame.sessionId, method, params, timeoutMs)
      : cdp.send(method, params, timeoutMs);

  // Tier 1: Zero extra network requests via Chromium's cached main/frame resource content.
  // Strip any `#page=N` fragment since Chromium's resource map indexes by fragmentless URL.
  const resourceUrl = url.split('#')[0];
  try {
    const res = (await send('Page.getResourceContent', { frameId: frame.frameId, url: resourceUrl }, 10_000)) as {
      content?: string;
      base64Encoded?: boolean;
    };
    if (typeof res?.content === 'string' && res.content.length > 0) {
      const estBytes = res.base64Encoded ? Math.ceil((res.content.length * 3) / 4) : res.content.length;
      if (estBytes > MAX_PDF_BYTES) {
        throw new PdfOpenError('too_large', 'PDF exceeds 25 MiB inline reading limit.');
      }
      const buf = res.base64Encoded
        ? Buffer.from(res.content, 'base64')
        : Buffer.from(res.content, 'latin1');
      if (buf.byteLength > MAX_PDF_BYTES) {
        throw new PdfOpenError('too_large', 'PDF exceeds 25 MiB inline reading limit.');
      }
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      if (hasPdfMagicHeader(bytes)) return bytes;
    }
  } catch (err) {
    if (err instanceof PdfOpenError) throw err;
    // Expected when server sent `Cache-Control: no-store` -> fall through to SSRF-safe Tier 2
  }

  // Tier 2: SSRF-safe isolated-world streaming fetch (`redirect: 'error'`, 25 MiB cap)
  const isolated = (await send(
    'Page.createIsolatedWorld',
    { frameId: frame.frameId, worldName: '__cyclade_pdf__', grantUniversalAccess: false },
    4_000,
  )) as { executionContextId?: number };
  if (!isolated?.executionContextId) {
    throw new PdfOpenError('fetch_failed', 'Unable to create isolated world for PDF capture.');
  }

  const expr = `(async () => {
    const MAX = ${MAX_PDF_BYTES};
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), ${PDF_FETCH_TIMEOUT_MS});
    try {
      const res = await fetch(${JSON.stringify(resourceUrl)}, {
        credentials: 'include',
        redirect: 'error',
        cache: 'force-cache',
        signal: ac.signal,
      });
      if (!res.ok) return { ok: false, kind: 'fetch_failed', err: 'HTTP ' + res.status };
      const cl = Number(res.headers.get('content-length') || '0');
      if (Number.isFinite(cl) && cl > MAX) {
        try { await res.body?.cancel(); } catch {}
        return { ok: false, kind: 'too_large', err: 'PDF exceeds 25 MiB inline reading limit.' };
      }
      const chunks = [];
      let total = 0;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength) {
            total += value.byteLength;
            if (total > MAX) {
              try { await reader.cancel(); } catch {}
              return { ok: false, kind: 'too_large', err: 'PDF exceeds 25 MiB inline reading limit.' };
            }
            chunks.push(value);
          }
        }
      } else {
        const ab = new Uint8Array(await res.arrayBuffer());
        if (ab.byteLength > MAX) return { ok: false, kind: 'too_large', err: 'PDF exceeds 25 MiB inline reading limit.' };
        chunks.push(ab);
        total = ab.byteLength;
      }
      const merged = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
      let bin = '';
      for (let i = 0; i < merged.length; i += 0x8000) {
        bin += String.fromCharCode(...merged.subarray(i, i + 0x8000));
      }
      return { ok: true, b64: btoa(bin) };
    } catch (e) {
      return { ok: false, kind: 'fetch_failed', err: String(e) };
    } finally {
      clearTimeout(timer);
    }
  })()`;

  const ev = (await send(
    'Runtime.evaluate',
    {
      expression: expr,
      contextId: isolated.executionContextId,
      awaitPromise: true,
      returnByValue: true,
    },
    PDF_FETCH_TIMEOUT_MS + 3_000,
  )) as { result?: { value?: { ok?: boolean; b64?: string; kind?: PdfLoadErrorKind; err?: string } } };

  const val = ev?.result?.value;
  if (!val?.ok || typeof val.b64 !== 'string') {
    const rawErr = val?.err ?? 'Failed to read PDF bytes.';
    if (url.startsWith('blob:') && /Failed to fetch/i.test(rawErr)) {
      throw new PdfOpenError(
        'fetch_failed',
        'Blob PDF URL was revoked when the originating page unloaded (open in a new tab or embed inline).',
      );
    }
    throw new PdfOpenError(val?.kind ?? 'fetch_failed', rawErr);
  }
  const buf = Buffer.from(val.b64, 'base64');
  if (buf.byteLength > MAX_PDF_BYTES) {
    throw new PdfOpenError('too_large', 'PDF exceeds 25 MiB inline reading limit.');
  }
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (!hasPdfMagicHeader(bytes)) {
    throw new PdfOpenError('invalid_pdf', 'Fetched payload does not start with %PDF-.');
  }
  return bytes;
}

interface CachedPdfState {
  epoch: number;
  /** Fragmentless resource URL used to invalidate when an embedded iframe swaps PDFs on the same epoch. */
  resourceUrl: string;
  /** Full last-observed URL (including `#page=N`) to detect in-document hash page jumps. */
  lastFullUrl: string;
  url: string;
  embedded: boolean;
  doc: OpenPdfDocument | null;
  error?: PdfLoadErrorKind;
  errorMessage?: string;
}

/**
 * Per-`CycladePage` PDF cache & lifecycle controller.
 * Serializes concurrent syncs and automatically closes superseded PDF documents on
 * navigation (`hardNavEpoch` change), embedded iframe swaps, or page close.
 */
export class PagePdfManager {
  private state: CachedPdfState | null = null;
  private syncChain: Promise<void> = Promise.resolve();

  getActiveDoc(): OpenPdfDocument | null {
    return this.state?.doc ?? null;
  }

  getCachedState(): Readonly<CachedPdfState> | null {
    return this.state;
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.syncChain.then(fn, fn);
    this.syncChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async closeImmediate(): Promise<void> {
    const prev = this.state;
    this.state = null;
    if (prev?.doc) {
      await prev.doc.close().catch(() => {});
    }
  }

  async close(): Promise<void> {
    await this.runSerialized(() => this.closeImmediate());
  }

  async syncForObservation(
    cdp: CdpSession,
    navGuardOpts: NavigationGuardOptions,
    mainPdf: boolean,
    embeddedPdf: boolean,
    opts: { pageUrl?: string; pdfPage?: number; pdfOutline?: boolean; allowInvisibleOcr?: boolean; allowLocalhost?: boolean } = {},
  ): Promise<PdfWorldState | undefined> {
    if (!mainPdf && !embeddedPdf) {
      if (this.state) await this.close();
      return undefined;
    }

    return this.runSerialized(async () => {
      const epoch = cdp.hardNavEpoch;
      const isEmbedded = !mainPdf;

      // Resolve live PDF frame on cache miss OR embedded PDFs (where child-frame iframe swaps
      // do not bump `hardNavEpoch`!) so switched embedded PDFs are never served stale.
      let targetFrame: PdfFrameDescriptor | undefined;
      let needsReload = !this.state || this.state.epoch !== epoch || this.state.embedded !== isEmbedded;
      if (needsReload || isEmbedded) {
        const frames =
          typeof cdp.resolvePdfFrames === 'function'
            ? await cdp.resolvePdfFrames().catch(() => [] as PdfFrameDescriptor[])
            : [];
        targetFrame = mainPdf
          ? frames.find((f) => f.main) ?? frames[0]
          : frames.find((f) => !f.main) ?? frames[0];
        const liveResourceUrl = targetFrame ? targetFrame.url.split('#')[0] : '';
        if (!needsReload && this.state && liveResourceUrl && liveResourceUrl !== this.state.resourceUrl) {
          needsReload = true;
        }
      }

      if (needsReload) {
        await this.closeImmediate();
        if (!targetFrame) {
          this.state = {
            epoch,
            resourceUrl: '',
            lastFullUrl: cdp.lastUrl || '',
            url: cdp.lastUrl || '',
            embedded: isEmbedded,
            doc: null,
            error: 'fetch_failed',
            errorMessage: 'Native PDF viewer frame could not be located.',
          };
        } else {
          const liveMainUrl = (opts.pageUrl && opts.pageUrl.includes('#') ? opts.pageUrl : '') ||
            (targetFrame.url.includes('#') ? targetFrame.url : '') ||
            opts.pageUrl ||
            cdp.lastUrl ||
            targetFrame.url;
          const effectiveFullUrl = mainPdf ? liveMainUrl : targetFrame.url;
          const resourceUrl = targetFrame.url.split('#')[0];
          try {
            const bytes = await fetchPdfBytesFromFrame(cdp, navGuardOpts, targetFrame, Boolean(opts.allowLocalhost));
            const doc = await openPdfDocument(bytes, {
              url: effectiveFullUrl,
              embedded: isEmbedded,
              ...(opts.pdfPage !== undefined ? { initialPage: opts.pdfPage } : {}),
            });
            this.state = {
              epoch,
              resourceUrl,
              lastFullUrl: effectiveFullUrl,
              url: effectiveFullUrl,
              embedded: isEmbedded,
              doc,
            };
          } catch (err) {
            const kind: PdfLoadErrorKind = err instanceof PdfOpenError ? err.kind : 'fetch_failed';
            const msg = err instanceof Error ? err.message : String(err);
            this.state = {
              epoch,
              resourceUrl,
              lastFullUrl: effectiveFullUrl,
              url: effectiveFullUrl,
              embedded: isEmbedded,
              doc: null,
              error: kind,
              errorMessage: msg.slice(0, 180),
            };
          }
        }
      }

      const st = this.state;
      if (!st) return undefined;

      if (!st.doc) {
        return {
          url: st.url,
          embedded: st.embedded,
          title: null,
          numPages: 0,
          activePage: 1,
          error: st.error ?? 'fetch_failed',
          errorMessage: st.errorMessage ?? 'Unable to read PDF document.',
          outline: [],
          antiIpiFilteredCount: 0,
        };
      }

      const doc = st.doc;
      const currentMainUrl = opts.pageUrl || cdp.lastUrl || '';
      if (opts.pdfPage !== undefined && Number.isInteger(opts.pdfPage) && doc.numPages > 0) {
        doc.activePage = Math.max(1, Math.min(doc.numPages, opts.pdfPage));
      } else if (mainPdf && currentMainUrl && currentMainUrl !== st.lastFullUrl && doc.numPages > 0) {
        // Handle same-epoch hash navigation (`doc.pdf#page=1` -> `doc.pdf#page=3`)
        st.lastFullUrl = currentMainUrl;
        st.url = currentMainUrl;
        const fragPage = parsePdfPageFragment(currentMainUrl);
        if (currentMainUrl.includes('#')) {
          doc.activePage = Math.max(1, Math.min(doc.numPages, fragPage));
        }
      }

      // Parse active page first so heading-fallback `getOutline()` hits the warm `layoutCache` cleanly
      const layout = await doc
        .getPageLayout(doc.activePage, { allowInvisibleOcr: opts.allowInvisibleOcr })
        .catch(() => null);
      const { items: outline, total: outlineTotal } = await (opts.pdfOutline
        ? doc.getOutline().then((items) => ({ items, total: items.length }))
        : doc.getOutlinePreview()
      ).catch(() => ({ items: [] as PdfOutlineItem[], total: 0 }));

      return {
        url: doc.url,
        embedded: doc.embedded,
        title: doc.title,
        numPages: doc.numPages,
        activePage: doc.activePage,
        ...(layout ? { layout } : {}),
        outline,
        outlineTotal,
        ...(opts.pdfOutline ? { showFullOutline: true } : {}),
        antiIpiFilteredCount: layout?.antiIpi.filteredRuns ?? 0,
      };
    });
  }

  turnPage(
    direction: 'up' | 'down' | 'top' | 'bottom',
    steps = 1,
  ): { moved: boolean; atTop: boolean; atEnd: boolean; page: number; numPages: number } | null {
    const doc = this.state?.doc;
    if (!doc || doc.embedded || doc.numPages <= 0) return null;
    const prev = doc.activePage;
    const delta = Math.max(1, Math.min(20, Math.round(steps)));
    let next = prev;
    if (direction === 'down') next = Math.min(doc.numPages, prev + delta);
    else if (direction === 'up') next = Math.max(1, prev - delta);
    else if (direction === 'top') next = 1;
    else if (direction === 'bottom') next = doc.numPages;
    doc.activePage = next;
    return {
      moved: next !== prev,
      atTop: next <= 1,
      atEnd: next >= doc.numPages,
      page: next,
      numPages: doc.numPages,
    };
  }

  jumpToPage(
    targetPage: number,
  ): { moved: boolean; atTop: boolean; atEnd: boolean; page: number; numPages: number } | null {
    const doc = this.state?.doc;
    if (!doc || doc.embedded || doc.numPages <= 0) return null;
    const prev = doc.activePage;
    const next = Math.max(1, Math.min(doc.numPages, Math.round(targetPage)));
    doc.activePage = next;
    return {
      moved: next !== prev,
      atTop: next <= 1,
      atEnd: next >= doc.numPages,
      page: next,
      numPages: doc.numPages,
    };
  }
}
