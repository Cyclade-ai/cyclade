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

const TELEMETRY_RE =
  /(?:google-analytics|googletagmanager|doubleclick|facebook\.com\/tr|segment\.io|mixpanel|amplitude|hotjar|datadog|sentry\.io|clarity\.ms|newrelic|optimizely|adservice|googlesyndication)/i;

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
  private readonly responses: PassiveJsonResponse[] = [];
  private readonly maxResponses = 24;
  private readonly maxInflight = 200;
  private readonly maxConcurrentBodyFetches = 4;
  private activeBodyFetches = 0;
  private _appRequestSeq = 0;
  private _clientErrorSeq = 0;
  private detached = false;

  constructor(private readonly cdp: CdpSession) {
    if (typeof this.cdp.setNetworkTap === 'function') {
      this.cdp.setNetworkTap({
        onRequest: (requestId, url, method, _postData, resourceType) => {
          if (this.detached || !url || TELEMETRY_RE.test(url)) return;
          if (this.inflight.size >= this.maxInflight) {
            const now = Date.now();
            for (const [id, r] of this.inflight.entries()) {
              if (now - r.ts > 15_000 || this.inflight.size >= this.maxInflight) {
                this.inflight.delete(id);
                if (this.inflight.size < this.maxInflight) break;
              }
            }
          }
          const rType = String(resourceType || '').toLowerCase();
          const isApp = !STATIC_NON_APP_TYPES.has(rType);
          if (isApp) this._appRequestSeq += 1;
          this.inflight.set(requestId, { url, method, resourceType: rType, isApp, ts: Date.now() });
        },
        onResponse: (requestId, status, mime) => {
          if (this.detached) return;
          const rec = this.inflight.get(requestId);
          if (!rec) return;
          rec.status = status;
          rec.mime = (mime || '').toLowerCase();
          if (rec.isApp && status >= 400 && status < 500) {
            this._clientErrorSeq += 1;
          }
        },
        onFinished: (requestId) => {
          const rec = this.inflight.get(requestId);
          this.inflight.delete(requestId);
          if (this.detached || !rec) return;
          const status = rec.status ?? 0;
          const mime = rec.mime ?? '';
          if (!mime.includes('json') || status < 200 || status >= 600) return;
          if (this.activeBodyFetches >= this.maxConcurrentBodyFetches) return;
          this.activeBodyFetches += 1;
          void this.cdp
            .send('Network.getResponseBody', { requestId }, 3_000)
            .then((r) => {
              if (this.detached) return;
              const body = (r as { body?: string; base64Encoded?: boolean } | null)?.body;
              if (!body || body.length > 512_000) return;
              const raw = (r as { base64Encoded?: boolean }).base64Encoded
                ? Buffer.from(body, 'base64').toString('utf8')
                : body;
              const data = JSON.parse(raw);
              this.responses.push({ url: rec.url, method: rec.method, status, data, capturedAt: Date.now() });
              if (this.responses.length > this.maxResponses) this.responses.shift();
            })
            .catch(() => {})
            .finally(() => {
              this.activeBodyFetches = Math.max(0, this.activeBodyFetches - 1);
            });
        },
        onFailed: (requestId) => {
          this.inflight.delete(requestId);
        },
        onNavigation: () => {
          this.inflight.clear();
        },
      });
    }
  }

  /** Monotonic sequence counter of non-telemetry XHR/Fetch/Document app requests observed on this page. */
  get appRequestSeq(): number {
    return this._appRequestSeq;
  }

  /** Monotonic sequence counter of HTTP 4xx client/validation error responses observed on app requests. */
  get clientErrorSeq(): number {
    return this._clientErrorSeq;
  }

  /** Count of all non-telemetry requests currently in flight. */
  get inflightCount(): number {
    const now = Date.now();
    for (const [id, r] of this.inflight.entries()) {
      if (now - r.ts > 15_000) this.inflight.delete(id);
    }
    return this.inflight.size;
  }

  /** Count of in-flight application requests (XHR/Fetch/Document/Other — excludes static tiles/images/fonts/CSS/SSE). */
  get inflightAppCount(): number {
    const now = Date.now();
    let count = 0;
    for (const [id, r] of this.inflight.entries()) {
      if (now - r.ts > 15_000) {
        this.inflight.delete(id);
        continue;
      }
      if (r.isApp) count += 1;
    }
    return count;
  }

  /** Returns all captured JSON responses matching error filters without URL filtering or body truncation (used for redact-before-filter/truncate). */
  allResponses(opts?: { includeErrors?: boolean; onlyErrors?: boolean }): PassiveJsonResponse[] {
    if (opts?.onlyErrors) {
      return this.responses.filter((r) => r.status >= 400);
    }
    if (opts?.includeErrors === false) {
      return this.responses.filter((r) => r.status >= 200 && r.status < 300);
    }
    return [...this.responses];
  }

  recentJson(
    limit = 12,
    opts?: { includeErrors?: boolean; onlyErrors?: boolean; urlContains?: string; maxBodyChars?: number },
  ): PassiveJsonResponse[] {
    let list = this.allResponses(opts);
    const urlFilter = typeof opts?.urlContains === 'string' ? opts.urlContains.trim().toLowerCase() : '';
    if (urlFilter) {
      list = list.filter((r) => r.url.toLowerCase().includes(urlFilter));
    }
    const sliced = list.slice(-Math.max(1, limit));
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
    this.responses.length = 0;
  }

  detach(): void {
    this.detached = true;
    this.inflight.clear();
    this.responses.length = 0;
    if (typeof this.cdp.setNetworkTap === 'function') {
      this.cdp.setNetworkTap(null);
    }
  }
}
