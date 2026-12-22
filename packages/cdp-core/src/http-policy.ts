import type { CdpTransport } from './transport';

/** Sent only to trusted host code. The URL can contain private query parameters. */
export interface HttpPolicyRequest {
  readonly url: string;
  readonly method: string;
  readonly resourceType: string;
  readonly redirected: boolean;
}

/** A synchronous decision for each intercepted HTTP(S) request, including redirects. */
export type HttpPolicy = 'safe-methods' | ((request: HttpPolicyRequest) => boolean);

/** Cumulative across all tabs and contexts in one browser. No request data is retained. */
export interface HttpPolicyStats {
  checked: number;
  blocked: number;
  policyErrors: number;
  commandErrors: number;
}

// Use the browser target so new tabs, frames and workers do not have to wait
// for Cyclade to attach a page. Keep page-level navigation checks and routes.
export async function installHttpPolicy(
  transport: CdpTransport,
  policy: HttpPolicy,
): Promise<HttpPolicyStats> {
  const stats = { checked: 0, blocked: 0, policyErrors: 0, commandErrors: 0 };
  const unsubscribe = transport.onMessage((event, params, session) => {
    if (session || event !== 'Fetch.requestPaused') return;
    const request = params.request as { url?: string; method?: string } | undefined;
    const { url, method } = request ?? {};
    stats.checked++;
    let allowed = false;
    try {
      if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !method || typeof method !== 'string') {
        stats.policyErrors++;
      } else if (policy === 'safe-methods') {
        allowed = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
      } else {
        const decision: unknown = policy({
          url,
          method,
          resourceType: String(params.resourceType ?? 'Other'),
          redirected: Boolean(params.redirectedRequestId),
        });
        allowed = decision === true;
        if (typeof decision !== 'boolean') {
          // A JS host returning a rejected promise must neither authorize the
          // request nor leave an unhandled rejection in the host process.
          stats.policyErrors++;
          void Promise.resolve(decision).catch(() => {});
        }
      }
    } catch {
      stats.policyErrors++;
    }
    if (!allowed) stats.blocked++;
    // A canceled navigation can invalidate a paused request. Never retry a
    // failed denial as a continuation.
    void transport
      .sendCommand(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', {
        requestId: params.requestId,
        ...(!allowed ? { errorReason: 'BlockedByClient' } : {}),
      })
      .catch(() => {
        stats.commandErrors++;
      });
  });
  try {
    await transport.sendCommand('Fetch.enable', {
      patterns: ['http://*', 'https://*'].map((urlPattern) => ({ urlPattern, requestStage: 'Request' })),
    });
    return stats;
  } catch (error) {
    unsubscribe();
    throw new Error('Chromium could not enable the browser HTTP policy.', { cause: error });
  }
}
