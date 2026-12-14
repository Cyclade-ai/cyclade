/**
 * CYCLADE BROWSER — Zero-Trust Network Security (Anti-SSRF + DNS Guard + Read-Only Firewall).
 */

import * as dns from 'node:dns';
import { allowedTarget, isPrivateHost, isPrivateIpAddress } from '@cyclade/cdp-core';
import { SsrfBlockedError } from './errors';

export interface ReadOnlyFirewallDecision {
  autorise: boolean;
  raison: string;
}

const GET_DANGEROUS_PATH_RE =
  /\/(?:logout|log-?out|signout|sign-?out|deconnexion|disconnect|unsubscribe|desabonner|delete|remove|cancel-?order|revoke)\b/i;
const MUTATION_URL_RE =
  /(?:\/pay\b|\/payment|\/checkout|\/order|\/book\b|\/booking|\/reserve|\/buy\b|\/purchase|\/submit|\/send\b|\/delete|\/remove|\/create\b|\/register|\/signup|\/sign-?up|\/login|\/signin|\/transfer|\/wire|\/confirm|\/publish|\/post\b|\/comment|\/cart\/add|\/basket\/add|\/logout|\/signout|\/unsubscribe|\/apply\b)/i;
const READ_ONLY_POST_PATH_RE = /(?:\/search|\/query|\/filter|\/facet|\/suggest|\/autocomplete|\/graphql|\/gql|\/rpc\/get|\/list|\/find)\b/i;

function isLoopbackHost(hostname: string): boolean {
  let h = hostname.toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/**
 * Synchronously verifies that an HTTP(S) navigation URL satisfies the Anti-SSRF policy.
 * Even when `allowLocalhost` is `true`, cross-port loopback pivots (e.g. `127.0.0.1:3000 -> 127.0.0.1:9222`)
 * and public-to-localhost pivots (`https://evil.com -> http://127.0.0.1:3000`) are blocked unless
 * `currentUrl` is empty/`about:blank`/`data:` (initial load) or shares the exact same origin.
 */
export function assertSafeNavigationUrl(urlStr: string, currentUrl: string, allowLocalhost = false): void {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    throw new SsrfBlockedError(urlStr, 'invalid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new SsrfBlockedError(urlStr, `forbidden protocol "${u.protocol}" (only http/https allowed)`);
  }
  if (allowLocalhost && isLoopbackHost(u.hostname)) {
    const cur = (currentUrl || '').trim();
    if (!cur || cur === 'about:blank' || cur.startsWith('data:')) {
      return;
    }
    let curUrl: URL | null = null;
    try {
      curUrl = new URL(cur);
    } catch {
      curUrl = null;
    }
    if (curUrl && (curUrl.protocol === 'http:' || curUrl.protocol === 'https:')) {
      if (curUrl.origin === u.origin) return;
      throw new SsrfBlockedError(
        urlStr,
        `cross-origin localhost pivot blocked (${curUrl.origin} -> ${u.origin})`,
      );
    }
    return;
  }
  // NEVER fall back `currentUrl` to `urlStr` — a fresh page has `currentUrl === ''` and must still block private IPs!
  const gate = allowedTarget(urlStr, currentUrl || '');
  if (!gate.ok) {
    throw new SsrfBlockedError(urlStr, gate.reason || 'blocked');
  }
}

/**
 * Full async Anti-SSRF check including DNS pre-resolution: blocks public domains that resolve to
 * private/loopback/metadata IP ranges (e.g. `169.254.169.254.nip.io` or internal DNS rebinding).
 */
export async function assertSafeNavigationUrlWithDns(
  urlStr: string,
  currentUrl: string,
  allowLocalhost = false,
): Promise<void> {
  assertSafeNavigationUrl(urlStr, currentUrl, allowLocalhost);
  const u = new URL(urlStr);
  let host = u.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  while (host.endsWith('.')) host = host.slice(0, -1);
  if (allowLocalhost && isLoopbackHost(host)) return;
  // Skip DNS check for literal IPs (already validated by `assertSafeNavigationUrl`) or same-origin private host
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return;
  if (isPrivateHost(host)) return;
  try {
    const records = await Promise.race([
      dns.promises.lookup(host, { all: true, verbatim: true }),
      new Promise<null>((r) => {
        const t = setTimeout(() => r(null), 2_000);
        t.unref?.();
      }),
    ]);
    if (Array.isArray(records) && records.length > 0) {
      for (const rec of records) {
        if (rec?.address && isPrivateIpAddress(rec.address)) {
          throw new SsrfBlockedError(urlStr, `DNS resolved "${host}" to private IP ${rec.address}`);
        }
      }
    }
  } catch (err) {
    if (err instanceof SsrfBlockedError) throw err;
    // DNS lookup errors (ENOTFOUND/EAI_AGAIN) are surfaced by Chromium navigation as NavigationError
  }
}

/**
 * Deny-by-default read-only network firewall (used by `ml/data-factory` and read-only Shadow mode).
 */
export function deciderRequeteShadow(
  method: string,
  url: string,
  postData?: string,
  resourceType?: string,
  originesPriveesAutorisees?: ReadonlySet<string>,
): ReadOnlyFirewallDecision {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { autorise: false, raison: 'invalid URL' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'data:' && u.protocol !== 'blob:') {
    return { autorise: false, raison: `forbidden scheme (${u.protocol})` };
  }
  if ((u.protocol === 'http:' || u.protocol === 'https:') && isPrivateHost(u.hostname)) {
    if (!originesPriveesAutorisees?.has(u.origin)) {
      return { autorise: false, raison: `unauthorized private host (${u.origin})` };
    }
  }
  const m = (method || 'GET').toUpperCase();
  if ((m === 'GET' || m === 'HEAD' || m === 'OPTIONS') && resourceType && /^(?:stylesheet|image|font|media|script|manifest)$/i.test(resourceType)) {
    return { autorise: true, raison: 'static asset' };
  }
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') {
    if (GET_DANGEROUS_PATH_RE.test(u.pathname)) {
      return { autorise: false, raison: `potentially mutating GET blocked (${u.pathname})` };
    }
    return { autorise: true, raison: 'read-only GET/HEAD' };
  }
  if (m !== 'POST') {
    return { autorise: false, raison: `mutating method blocked (${m})` };
  }
  if (MUTATION_URL_RE.test(u.pathname + u.search)) {
    return { autorise: false, raison: `high-stakes POST blocked (${u.pathname})` };
  }
  const body = String(postData || '').trim();
  // Strictly verify GraphQL POSTs: never allow bare `"operationName":` (which could be a persisted mutation or arbitrary JSON POST)!
  if (/(?:\/graphql|\/gql)\b/i.test(u.pathname) || body.startsWith('{')) {
    try {
      const parsed = JSON.parse(body) as { query?: unknown };
      if (typeof parsed?.query === 'string') {
        const q = parsed.query.trim();
        if (/\b(?:mutation|subscription)\b/i.test(q)) {
          return { autorise: false, raison: 'GraphQL mutation blocked' };
        }
        if (/^(?:query\b|\{)/.test(q)) {
          return { autorise: true, raison: 'read-only GraphQL query' };
        }
      }
    } catch {
      /* non-JSON body */
    }
  }
  if (READ_ONLY_POST_PATH_RE.test(u.pathname) && !/(?:\/graphql|\/gql)\b/i.test(u.pathname)) {
    return { autorise: true, raison: 'read-only search/facet POST' };
  }
  return { autorise: false, raison: `unverified POST blocked (${u.pathname})` };
}
