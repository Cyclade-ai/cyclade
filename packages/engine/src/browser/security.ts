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

/** Matches any loopback/unspecified host alias (127/8, 0.0.0.0, localhost, *.localhost, ::1, ::, ::ffff:127.*, octal/hex 127) for strict debugger port blocking. */
function isAnyLoopbackOrUnspecifiedHost(hostname: string): boolean {
  let h = hostname.toLowerCase().trim();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  while (h.endsWith('.')) h = h.slice(0, -1);
  if (!h) return false;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '::1' ||
    h === '::' ||
    h === '0:0:0:0:0:0:0:1' ||
    h === '0:0:0:0:0:0:0:0'
  ) {
    return true;
  }
  if (/^::ffff:(?:127\.\d+\.\d+\.\d+|0\.0\.0\.0|7f[0-9a-f]{2}:[0-9a-f]{1,4}|0:0)$/.test(h)) {
    return true;
  }
  if (/^127(?:\.\d+){1,3}$/.test(h) || /^0(?:\.\d+){1,3}$/.test(h)) return true;
  if (/^(?:0177|0x7f)(?:\.|$)/i.test(h)) return true;
  return false;
}

export interface NavigationGuardOptions {
  /** Explicit loopback origins (e.g. `http://localhost:4001`) allowed for cross-port local OOPIF/subresource dev/QA. */
  allowedLoopbackOrigins?: ReadonlySet<string>;
  /** Local TCP ports that must NEVER be reached (defaults include 9222, 9229, plus the live ephemeral CDP debug port). */
  blockedLoopbackPorts?: ReadonlySet<number>;
}

const DNS_PUBLIC_SAFE_CACHE = new Map<string, number>();
const DNS_CACHE_TTL_MS = 60_000;
const DNS_CACHE_MAX_ENTRIES = 512;

function effectivePort(u: URL): number {
  if (u.port) {
    const n = Number(u.port);
    if (Number.isInteger(n) && n > 0 && n <= 65535) return n;
  }
  return u.protocol === 'https:' ? 443 : 80;
}

/**
 * Synchronously verifies that an HTTP(S) navigation or subresource URL satisfies the Anti-SSRF policy.
 * Even when `allowLocalhost` is `true`, the live CDP debugger port, cross-port loopback pivots
 * (e.g. `127.0.0.1:3000 -> 127.0.0.1:8080`), and public-to-localhost pivots (`https://evil.com -> http://127.0.0.1:3000`)
 * are blocked unless `currentUrl` is empty/`about:blank`/`data:` (initial load), shares the exact same origin,
 * or the target origin is explicitly whitelisted in `opts.allowedLoopbackOrigins` (for loopback-to-loopback dev/QA).
 */
export function assertSafeNavigationUrl(
  urlStr: string,
  currentUrl: string,
  allowLocalhost = false,
  opts?: NavigationGuardOptions,
): void {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    throw new SsrfBlockedError(urlStr, 'invalid URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new SsrfBlockedError(urlStr, `forbidden protocol "${u.protocol}" (only http/https allowed)`);
  }
  if (isAnyLoopbackOrUnspecifiedHost(u.hostname)) {
    const port = effectivePort(u);
    if (opts?.blockedLoopbackPorts?.has(port)) {
      throw new SsrfBlockedError(urlStr, `blocked local debugger port :${port}`);
    }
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
      if (isLoopbackHost(curUrl.hostname) && opts?.allowedLoopbackOrigins?.has(u.origin)) {
        return;
      }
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
  opts?: NavigationGuardOptions,
): Promise<void> {
  assertSafeNavigationUrl(urlStr, currentUrl, allowLocalhost, opts);
  const u = new URL(urlStr);
  let host = u.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  while (host.endsWith('.')) host = host.slice(0, -1);
  if (allowLocalhost && isLoopbackHost(host)) return;
  // Skip DNS check for literal IPs (already validated by `assertSafeNavigationUrl`) or same-origin private host
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) return;
  if (isPrivateHost(host)) return;
  const now = Date.now();
  const cachedExp = DNS_PUBLIC_SAFE_CACHE.get(host);
  if (cachedExp !== undefined && cachedExp > now) return;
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
          DNS_PUBLIC_SAFE_CACHE.delete(host);
          throw new SsrfBlockedError(urlStr, `DNS resolved "${host}" to private IP ${rec.address}`);
        }
      }
      if (DNS_PUBLIC_SAFE_CACHE.size >= DNS_CACHE_MAX_ENTRIES) {
        const firstKey = DNS_PUBLIC_SAFE_CACHE.keys().next().value;
        if (firstKey !== undefined) DNS_PUBLIC_SAFE_CACHE.delete(firstKey);
      }
      DNS_PUBLIC_SAFE_CACHE.set(host, now + DNS_CACHE_TTL_MS);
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
