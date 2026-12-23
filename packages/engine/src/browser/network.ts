/**
 * CYCLADE BROWSER — Observateur Réseau Passif (Requêtes en vol & JSON API).
 *
 * Zéro scraping DOM : s'abonne au tap réseau CDP (`onRequest`, `onResponse`, `onFinished`, `onFailed`) pour :
 *   1. Compter exactement les requêtes XHR/Fetch applicatives en vol jusqu'à `Network.loadingFinished` ;
 *   2. Capturer passivement les réponses JSON structurées dès la fin du corps (`onFinished`), sans race condition.
 */

import { Buffer } from 'node:buffer';
import type { CdpSession } from '@cyclade/cdp-core';

export interface PassiveJsonResponse {
  url: string;
  method: string;
  status: number;
  data: unknown;
  capturedAt: number;
}

const TELEMETRY_HOST =
  /(?:^|\.)(?:google-analytics\.com|googletagmanager\.com|doubleclick\.net|segment\.io|mixpanel\.com|amplitude\.com|hotjar\.com|datadoghq\.com|sentry\.io|clarity\.ms|newrelic\.com|optimizely\.com|googlesyndication\.com)$/;

// Paths and query values can contain customer or product names. In particular
// a failed validation must remain visible even if the value says "amplitude".
function isTelemetry(url: string) {
  try {
    const {hostname, pathname} = new URL(url);
    return TELEMETRY_HOST.test(hostname) ||
      (/(?:^|\.)facebook\.com$/.test(hostname) && /^\/tr(?:\/|$)/.test(pathname));
  } catch {
    return false;
  }
}

const STATIC_NON_APP_TYPES = new Set([
  'image',
  'font',
  'stylesheet',
  'media',
  'manifest',
  'ping',
  'texttrack',
  'cspviolationreport',
  'preflight',
  'websocket',
  'eventsource',
]);

interface TrackedReq {
  url: string;
  method: string;
  resourceType: string;
  isApp: boolean;
  ts: number;
  status?: number;
  mime?: string;
}

export class PassiveNetworkObserver {
  private readonly inflight = new Map<string, TrackedReq>();
  // Keep the 24-entry history without retaining entire JS object graphs per idle tab.
  private readonly responses: Array<Omit<PassiveJsonResponse, 'data'> & { raw: Buffer }> = [];
  private generation = 0;
  private readonly maxResponses = 24;
  private readonly maxInflight = 200;
  private readonly maxConcurrentBodyFetches = 4;
  private activeBodyFetches = 0;
  private _appRequestSeq = 0;
  private _mutatingHttpSeq = 0;
  private _appFinishedAt = 0;
  private _clientErrorSeq = 0;
  private _appFailureSeq = 0;
  private readonly idleWaiters = new Set<(idle: boolean) => void>();
  private detached = false;

  constructor(private readonly cdp: CdpSession) {
    if (typeof this.cdp.setNetworkTap === 'function') {
      this.cdp.setNetworkTap({
        onRequest: (requestId, url, method, _postData, resourceType) => {
          if (this.detached || !url || isTelemetry(url)) return;
          if (this.inflight.size >= this.maxInflight) {
            const now = Date.now();
            for (const [id, r] of this.inflight.entries()) {
              if (now - r.ts > 15_000 || this.inflight.size >= this.maxInflight) {
                this.discard(id, r);
                if (this.inflight.size < this.maxInflight) break;
              }
            }
          }
          const rType = String(resourceType || '').toLowerCase();
          // Chromium requests the tab icon as Other just after load. It cannot
          // hydrate page content. A fetch/XHR to the same URL is still an app
          // request and must keep the barrier closed.
          const tabIcon = rType === 'other' && method === 'GET' && /\/favicon\.ico(?:[?#]|$)/i.test(url);
          const isApp = !tabIcon && !STATIC_NON_APP_TYPES.has(rType);
          if (isApp) {
            this._appRequestSeq += 1;
            const upperMethod = String(method || 'GET').toUpperCase();
            if (
              upperMethod === 'POST' ||
              upperMethod === 'PUT' ||
              upperMethod === 'PATCH' ||
              upperMethod === 'DELETE'
            ) {
              this._mutatingHttpSeq += 1;
            }
          }
          this.inflight.set(requestId, { url, method, resourceType: rType, isApp, ts: Date.now() });
        },
        onResponse: (requestId, status, mime) => {
          if (this.detached) return;
          const rec = this.inflight.get(requestId);
          if (!rec) return;
          rec.status = status;
          rec.mime = (mime || '').toLowerCase();
          if (rec.isApp && status >= 400) this._appFailureSeq++;
          if (rec.isApp && status >= 400 && status < 500) {
            this._clientErrorSeq += 1;
          }
        },
        onFinished: (requestId) => {
          const rec = this.inflight.get(requestId);
          this.inflight.delete(requestId);
          if (this.detached || !rec) return;
          if (rec.isApp) {
            this._appFinishedAt = performance.now();
            this.notifyIdle();
          }
          const status = rec.status ?? 0;
          const mime = rec.mime ?? '';
          if (!mime.includes('json') || status < 200 || status >= 600) return;
          if (this.activeBodyFetches >= this.maxConcurrentBodyFetches) return;
          const generation = this.generation;
          this.activeBodyFetches += 1;
          void this.cdp
            .send('Network.getResponseBody', { requestId }, 3_000)
            .then((r) => {
              if (this.detached || generation !== this.generation) return;
              const body = (r as { body?: string; base64Encoded?: boolean } | null)?.body;
              if (!body || body.length > 512_000) return;
              const raw = (r as { base64Encoded?: boolean }).base64Encoded
                ? Buffer.from(body, 'base64').toString('utf8')
                : body;
              JSON.parse(raw); // A 200 HTML error page with a JSON MIME type must never enter history.
              this.responses.push({ url: rec.url, method: rec.method, status, raw: Buffer.from(raw), capturedAt: Date.now() });
              if (this.responses.length > this.maxResponses) this.responses.shift();
            })
            .catch(() => {})
            .finally(() => {
              this.activeBodyFetches = Math.max(0, this.activeBodyFetches - 1);
            });
        },
        onFailed: (requestId) => {
          if (!this.detached && this.inflight.get(requestId)?.isApp) this._appFailureSeq++;
          this.inflight.delete(requestId);
          this.notifyIdle();
        },
        onNavigation: () => {
          this.inflight.clear();
          this.cancelWaiters();
        },
      });
    }
  }

  private discard(id: string, request: TrackedReq) {
    this.inflight.delete(id);
    // Dropping the only evidence of a pending response cannot authorize
    // another edit. Never manufacture a successful idle signal on eviction.
    if (request.isApp) {
      this._appFailureSeq++;
      this.cancelWaiters();
    }
  }

  private cancelWaiters() {
    for (const finish of this.idleWaiters) finish(false);
  }

  private notifyIdle() {
    if (!this.idleWaiters.size || this.inflightAppCount) return;
    for (const finish of this.idleWaiters) finish(true);
  }

  /** One-shot notification for a grouped edit. A new burst is detected by
   * appRequestSeq, even when it finishes before the renderer replies. */
  waitForAppIdle(timeoutMs: number): Promise<boolean> {
    if (this.detached || timeoutMs <= 0) return Promise.resolve(false);
    if (!this.inflightAppCount) return Promise.resolve(true);
    return new Promise(resolve => {
      const finish = (idle: boolean) => {
        this.idleWaiters.delete(finish);
        clearTimeout(timer);
        resolve(idle);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.idleWaiters.add(finish);
    });
  }

  /** Monotonic sequence counter of non-telemetry XHR/Fetch/Document app requests observed on this page. */
  get appRequestSeq(): number {
    return this._appRequestSeq;
  }

  /** Monotonic sequence counter of non-telemetry mutating HTTP (`POST`/`PUT`/`PATCH`/`DELETE`) app requests. */
  get mutatingHttpSeq(): number {
    return this._mutatingHttpSeq;
  }

  /** Monotonic time of the latest completed application response, in ms. */
  get appFinishedAt(): number {
    return this._appFinishedAt;
  }

  /** Monotonic sequence counter of HTTP 4xx client/validation error responses observed on app requests. */
  get clientErrorSeq(): number {
    return this._clientErrorSeq;
  }

  /** A change vetoes a grouped edit. Do not infer which field triggered a failure. */
  get appFailureSeq(): number {
    return this._appFailureSeq;
  }

  /** Count of all non-telemetry requests currently in flight. */
  get inflightCount(): number {
    const now = Date.now();
    for (const [id, r] of this.inflight.entries()) {
      if (now - r.ts > 15_000) this.discard(id, r);
    }
    return this.inflight.size;
  }

  /** Count of in-flight application requests (XHR/Fetch/Document/Other — excludes static tiles/images/fonts/CSS/SSE). */
  get inflightAppCount(): number {
    const now = Date.now();
    let count = 0;
    for (const [id, r] of this.inflight.entries()) {
      if (now - r.ts > 15_000) {
        this.discard(id, r);
        continue;
      }
      if (r.isApp) count += 1;
    }
    return count;
  }

  /** Apply URL redaction before filtering and parse only the selected bodies. */
  allResponses(
    opts?: { includeErrors?: boolean; onlyErrors?: boolean; urlContains?: string },
    limit = this.maxResponses,
    safeUrl: (url: string) => string = url => url,
  ): PassiveJsonResponse[] {
    const filter = opts?.urlContains?.trim().toLowerCase();
    return this.responses
      .filter(r => opts?.onlyErrors ? r.status >= 400 : opts?.includeErrors !== false || r.status < 300)
      .map(r => ({ ...r, url: safeUrl(r.url) }))
      .filter(r => !filter || r.url.toLowerCase().includes(filter))
      .slice(-Math.max(1, limit))
      .map(({ raw, ...entry }) => ({ ...entry, data: JSON.parse(raw.toString('utf8')) }));
  }

  recentJson(
    limit = 12,
    opts?: { includeErrors?: boolean; onlyErrors?: boolean; urlContains?: string; maxBodyChars?: number },
  ): PassiveJsonResponse[] {
    const sliced = this.allResponses(opts, limit);
    const maxBody = typeof opts?.maxBodyChars === 'number' && Number.isFinite(opts.maxBodyChars) && opts.maxBodyChars > 0
      ? Math.round(opts.maxBodyChars)
      : 0;
    if (!maxBody) return sliced;
    return sliced.map((entry) => {
      let raw = '';
      try { raw = JSON.stringify(entry.data); } catch { raw = String(entry.data ?? ''); }
      if (raw.length <= maxBody) return entry;
      return {
        ...entry,
        data: {
          _truncated: true,
          originalBytes: Buffer.byteLength(raw, 'utf8'),
          preview: raw.slice(0, maxBody),
        },
      };
    });
  }

  clear(): void {
    this.generation++;
    this.responses.length = 0;
  }

  detach(): void {
    this.detached = true;
    this.cancelWaiters();
    this.inflight.clear();
    this.responses.length = 0;
    if (typeof this.cdp.setNetworkTap === 'function') {
      this.cdp.setNetworkTap(null);
    }
  }
}
