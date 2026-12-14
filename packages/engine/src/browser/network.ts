/**
 * CYCLADE BROWSER — Observateur Réseau Passif (Requêtes en vol & JSON API).
 *
 * Zéro scraping DOM : s'abonne au tap réseau CDP (`onRequest`, `onResponse`, `onFinished`, `onFailed`) pour :
 *   1. Compter exactement les requêtes XHR/Fetch applicatives en vol jusqu'à `Network.loadingFinished` ;
 *   2. Capturer passivement les réponses JSON structurées dès la fin du corps (`onFinished`), sans race condition.
 */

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

interface TrackedReq {
  url: string;
  method: string;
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
  private detached = false;

  constructor(private readonly cdp: CdpSession) {
    if (typeof this.cdp.setNetworkTap === 'function') {
      this.cdp.setNetworkTap({
        onRequest: (requestId, url, method) => {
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
          this.inflight.set(requestId, { url, method, ts: Date.now() });
        },
        onResponse: (requestId, status, mime) => {
          if (this.detached) return;
          const rec = this.inflight.get(requestId);
          if (!rec) return;
          rec.status = status;
          rec.mime = (mime || '').toLowerCase();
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

  get inflightCount(): number {
    const now = Date.now();
    for (const [id, r] of this.inflight.entries()) {
      if (now - r.ts > 15_000) this.inflight.delete(id);
    }
    return this.inflight.size;
  }

  recentJson(
    limit = 12,
    opts?: { includeErrors?: boolean; onlyErrors?: boolean },
  ): PassiveJsonResponse[] {
    let list = this.responses;
    if (opts?.onlyErrors) {
      list = list.filter((r) => r.status >= 400);
    } else if (opts?.includeErrors === false) {
      list = list.filter((r) => r.status >= 200 && r.status < 300);
    }
    return list.slice(-limit);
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
