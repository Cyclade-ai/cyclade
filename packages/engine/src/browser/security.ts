/**
 * CYCLADE BROWSER — Zero-Trust Network Security (Anti-SSRF + DNS Guard + Read-Only Firewall).
 */

import * as dns from 'node:dns';
import {
  allowedTarget,
  isCloudMetadataHost,
  isCloudMetadataIp,
  isIntranetHost,
  isIntranetIp,
  isLoopbackHostName,
  isLoopbackIp,
  isPrivateHost,
  isPrivateIpAddress,
  parseLooseIPv4,
} from '@cyclade/cdp-core';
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

function normalizeHost(hostname: string): string {
  let h = String(hostname || '').toLowerCase().trim();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  while (h.endsWith('.')) h = h.slice(0, -1);
  return h;
}

function isLoopbackHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/** Matches any loopback/unspecified host alias (127/8, 0.0.0.0/8, localhost, *.localhost, ::1, ::, IPv4-mapped/NAT64/6to4 embeddings) for strict debugger port blocking. */
function isAnyLoopbackOrUnspecifiedHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  if (!h) return false;
  if (isLoopbackHostName(h)) return true;
  const v4 = parseLooseIPv4(h);
  if (v4) return v4[0] === 0;
  if (h.includes(':')) {
    if (h === '::' || h === '0:0:0:0:0:0:0:0') return true;
    // Cloud metadata covers ::, fe80::, and embedded 0.0.0.0/8 (::ffff:0:*, 64:ff9b::0.*, etc.)
    return isCloudMetadataIp(h);
  }
  return false;
}

export interface NavigationGuardOptions {
  /** Explicit loopback origins (e.g. `http://localhost:4001`) allowed for cross-port local OOPIF/subresource dev/QA. */
  allowedLoopbackOrigins?: ReadonlySet<string>;
  /** Local TCP ports that must NEVER be reached (defaults include 9222, 9229, plus the live ephemeral CDP debug port). */
  blockedLoopbackPorts?: ReadonlySet<number>;
  /** Opt-in to allow corporate/private intranet targets (RFC1918, ULA, `.local`/`.internal`/`.corp`, single-label hosts, corporate DNS->RFC1918). NEVER unlocks IMDS, link-local, loopback, debugger ports, or public->private pivots! */
  allowPrivateNetwork?: boolean;
  /** Fine-grained corporate intranet allowlist: exact origins (`https://erp.corp.local:8443`), wildcard suffixes (`*.corp.local`, `https://*.internal.acme.com`), RFC1918 IPv4 CIDRs (`10.0.0.0/8`, `192.168.1.0/24`), or exact RFC1918/ULA IPs. */
  allowedPrivateOrigins?: readonly string[] | ReadonlySet<string>;
  /** Optional DNS lookup override (for deterministic unit tests of corporate DNS -> RFC1918 / IMDS resolution). */
  dnsLookup?: (host: string) => Promise<Array<{ address: string }>>;
}

/** ONLY caches hostnames whose DNS records resolved 100% to genuinely public IP addresses via TTL-aware DNS (capped <= 5s to prevent DNS rebinding). */
const DNS_PUBLIC_SAFE_CACHE = new Map<string, number>();
/** Separate cache tracking hostnames whose DNS resolved 100% to authorized corporate intranet RFC1918/ULA IPs (used strictly for public-vs-intranet origin anti-pivot checks). */
const DNS_PRIVATE_HOST_CACHE = new Map<string, number>();
type DnsLookupFn = (host: string) => Promise<Array<{ address: string }>>;
type DnsResolveOutcome =
  | { records: Array<{ address: string }>; cacheableTtlMs: number }
  | 'timeout'
  | 'transient'
  | 'not_found';
/** Singleflight map coalescing concurrent in-flight DNS lookups per host (prevents resolver congestion / 4s timeout bursts on heavy pages like GitHub; GitHub Issue #7, thanks @jameswagar). */
const DNS_IN_FLIGHT = new Map<string, Promise<DnsResolveOutcome>>();
const CUSTOM_DNS_IN_FLIGHT = new WeakMap<DnsLookupFn, Map<string, Promise<DnsResolveOutcome>>>();
const DNS_PUBLIC_CACHE_MAX_TTL_MS = 5_000;
const DNS_PRIVATE_CACHE_TTL_MS = 60_000;
const DNS_RESOLUTION_TIMEOUT_MS = 4_000;
const DNS_PER_TRY_TIMEOUT_MS = 1_200;
const DNS_PER_QUERY_TRIES = 2;
const DNS_MAX_CONCURRENT_LOOKUPS = 16;
const DNS_MAX_CONCURRENT_OS_LOOKUPS = 4;
const DNS_CACHE_MAX_ENTRIES = 512;

export interface DnsTtlRecord {
  address: string;
  ttl?: number;
}

export interface DnsResolverLike {
  resolve4(host: string, options: { ttl: true }): Promise<DnsTtlRecord[]>;
  resolve6(host: string, options: { ttl: true }): Promise<DnsTtlRecord[]>;
  cancel(): void;
}

export interface DnsConcurrencyLimiter {
  acquire(timeoutMs: number): Promise<(() => void) | null>;
}

export interface DnsResolutionDeps {
  createResolver?: () => DnsResolverLike;
  osLookup?: (host: string) => Promise<Array<{ address: string }>>;
  timeoutMs?: number;
  limiter?: DnsConcurrencyLimiter;
  osLimiter?: DnsConcurrencyLimiter;
}

/**
 * Bounded async concurrency limiter with deadline-aware waiter cancellation.
 * Prevents heavy pages with dozens of distinct third-party hostnames from flooding
 * the local stub resolver with simultaneous UDP queries and leaking slots on timeout.
 */
export function createDnsConcurrencyLimiter(maxConcurrent = DNS_MAX_CONCURRENT_LOOKUPS): DnsConcurrencyLimiter {
  const limit = Math.max(1, Math.floor(maxConcurrent));
  let active = 0;
  type Waiter = {
    settled: boolean;
    timer: ReturnType<typeof setTimeout>;
    resolve: (release: (() => void) | null) => void;
  };
  const queue: Waiter[] = [];

  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      while (queue.length > 0) {
        const next = queue.shift()!;
        if (next.settled) continue;
        next.settled = true;
        clearTimeout(next.timer);
        next.resolve(makeRelease());
        return;
      }
      active = Math.max(0, active - 1);
    };
  };

  return {
    acquire(timeoutMs: number): Promise<(() => void) | null> {
      if (active < limit) {
        active++;
        return Promise.resolve(makeRelease());
      }
      const boundedWait = Math.max(0, timeoutMs);
      if (boundedWait === 0) return Promise.resolve(null);
      return new Promise<(() => void) | null>((resolve) => {
        const waiter: Waiter = {
          settled: false,
          timer: setTimeout(() => {
            if (waiter.settled) return;
            waiter.settled = true;
            const idx = queue.indexOf(waiter);
            if (idx >= 0) queue.splice(idx, 1);
            resolve(null);
          }, boundedWait),
          resolve,
        };
        queue.push(waiter);
      });
    },
  };
}

const DEFAULT_DNS_LIMITER = createDnsConcurrencyLimiter(DNS_MAX_CONCURRENT_LOOKUPS);
const DEFAULT_OS_LOOKUP_LIMITER = createDnsConcurrencyLimiter(DNS_MAX_CONCURRENT_OS_LOOKUPS);

function setBoundedCache(cache: Map<string, number>, key: string, exp: number): void {
  if (cache.size >= DNS_CACHE_MAX_ENTRIES && !cache.has(key)) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, exp);
}

function isKnownPrivateDnsHost(host: string): boolean {
  const exp = DNS_PRIVATE_HOST_CACHE.get(normalizeHost(host));
  return exp !== undefined && exp > Date.now();
}

function effectivePort(u: URL): number {
  if (u.port) {
    const n = Number(u.port);
    if (Number.isInteger(n) && n > 0 && n <= 65535) return n;
  }
  return u.protocol === 'https:' ? 443 : 80;
}

function ipv4ToUint32(o: [number, number, number, number]): number {
  return (((o[0] << 24) >>> 0) + ((o[1] << 16) >>> 0) + ((o[2] << 8) >>> 0) + (o[3] >>> 0)) >>> 0;
}

interface SafeIpv4Cidr {
  network: number;
  mask: number;
}

/** Parses an IPv4 CIDR strictly confined within RFC1918 (`10/8`, `172.16/12`, `192.168/16`) or CGNAT (`100.64/10`), rejecting broad/public/IMDS/loopback CIDRs (`0.0.0.0/0`, `169.254.0.0/16`, `127.0.0.0/8`, etc.). */
function parseSafeIntranetCidr(raw: string): SafeIpv4Cidr | null {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/(\d{1,2})$/.exec(raw.trim());
  if (!m) return null;
  const octets = parseLooseIPv4(m[1]);
  const prefix = Number(m[2]);
  if (!octets || !Number.isInteger(prefix) || prefix < 8 || prefix > 32) return null;
  const [a, b] = octets;
  const in10 = a === 10 && prefix >= 8;
  const in172 = a === 172 && b >= 16 && b <= 31 && prefix >= 12;
  const in192 = a === 192 && b === 168 && prefix >= 16;
  const in100 = a === 100 && b >= 64 && b <= 127 && prefix >= 10;
  if (!in10 && !in172 && !in192 && !in100) return null;
  const mask = prefix === 32 ? 0xffffffff : ((0xffffffff << (32 - prefix)) >>> 0);
  const network = (ipv4ToUint32(octets) & mask) >>> 0;
  return { network, mask };
}

function matchesIpv4Cidr(ip: string, cidr: SafeIpv4Cidr): boolean {
  const octets = parseLooseIPv4(ip);
  if (!octets) return false;
  return ((ipv4ToUint32(octets) & cidr.mask) >>> 0) === cidr.network;
}

function iterPrivateEntries(raw?: readonly string[] | ReadonlySet<string>): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = String(item ?? '').trim();
    if (trimmed) out.push(trimmed);
  }
  return out;
}

/** Matches a parsed HTTP(S) URL against fine-grained `allowedPrivateOrigins` entries (exact origins, strict dot-boundary `*.suffix`, RFC1918 CIDRs, or exact intranet IPs). Always assumes Tier-0 IMDS & Tier-1 loopback were rejected first! */
function matchesAllowedPrivateOrigin(u: URL, rawList?: readonly string[] | ReadonlySet<string>): boolean {
  const entries = iterPrivateEntries(rawList);
  if (entries.length === 0) return false;
  const targetHost = normalizeHost(u.hostname);
  if (!targetHost || isCloudMetadataHost(targetHost) || isLoopbackHostName(targetHost)) return false;
  const targetPort = effectivePort(u);
  const targetProto = u.protocol;

  for (const entry of entries) {
    // 1. IPv4 CIDR (e.g. `10.0.0.0/8`, `192.168.1.0/24`)
    if (entry.includes('/') && !entry.includes('://')) {
      const cidr = parseSafeIntranetCidr(entry);
      if (cidr && matchesIpv4Cidr(targetHost, cidr)) return true;
      continue;
    }
    // 2. Wildcard suffix (`*.corp.local`, `https://*.internal.acme.com`, `https://*.corp.local:8443`)
    const wildMatch = /^(?:(https?):\/\/)?\*\.([a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(entry);
    if (wildMatch) {
      const ruleProto = wildMatch[1] ? `${wildMatch[1].toLowerCase()}:` : null;
      const suffix = normalizeHost(wildMatch[2]);
      const rulePort = wildMatch[3] ? Number(wildMatch[3]) : null;
      if (!suffix || suffix.length < 2 || suffix.includes('*') || isCloudMetadataHost(suffix) || isLoopbackHostName(suffix)) {
        continue;
      }
      if (ruleProto && targetProto !== ruleProto) continue;
      if (rulePort !== null && targetPort !== rulePort) continue;
      // Strict dot-boundary match: `erp.corp.local` matches `*.corp.local`, while `evilcorp.local` and `corp.local.evil.com` do NOT!
      if (targetHost.endsWith(`.${suffix}`)) return true;
      continue;
    }
    // 3. Exact origin (`https://erp.corp.local:8443`, `http://192.168.1.50:8080`, `http://erp:8080`)
    if (/^https?:\/\//i.test(entry)) {
      try {
        const parsed = new URL(entry);
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) continue;
        const pHost = normalizeHost(parsed.hostname);
        if (!pHost || isCloudMetadataHost(pHost) || isLoopbackHostName(pHost)) continue;
        if (parsed.protocol === targetProto && pHost === targetHost && effectivePort(parsed) === targetPort) {
          return true;
        }
      } catch { /* ignore malformed entry */ }
      continue;
    }
    // 4. Exact RFC1918/ULA IP or intranet hostname (optional `:port`)
    const bareHost = normalizeHost(entry.startsWith('[') ? entry.replace(/\]:\d+$/, ']') : entry.replace(/:\d+$/, ''));
    const portMatch = entry.startsWith('[') ? /\]:(\d{1,5})$/.exec(entry) : /:(\d{1,5})$/.exec(entry);
    const rulePort = portMatch ? Number(portMatch[1]) : null;
    if (!bareHost || isCloudMetadataHost(bareHost) || isLoopbackHostName(bareHost)) continue;
    if (rulePort !== null && targetPort !== rulePort) continue;
    if (bareHost === targetHost && (isIntranetIp(bareHost) || isIntranetHost(bareHost))) return true;
  }
  return false;
}

/** Matches a DNS-resolved RFC1918/ULA IP against CIDR or exact-IP entries in `allowedPrivateOrigins`. */
function matchesAllowedPrivateIp(ip: string, rawList?: readonly string[] | ReadonlySet<string>): boolean {
  const entries = iterPrivateEntries(rawList);
  if (entries.length === 0) return false;
  const normIp = normalizeHost(ip);
  if (!normIp || isCloudMetadataIp(normIp) || isLoopbackIp(normIp) || !isIntranetIp(normIp)) return false;
  for (const entry of entries) {
    if (entry.includes('/') && !entry.includes('://')) {
      const cidr = parseSafeIntranetCidr(entry);
      if (cidr && matchesIpv4Cidr(normIp, cidr)) return true;
      continue;
    }
    const bare = normalizeHost(entry);
    if (bare && bare === normIp && isIntranetIp(bare)) return true;
  }
  return false;
}

/** Unwraps `blob:http(s)://...` to its underlying HTTP(S) origin URL so SSRF pivot checks NEVER lose origin tracking on same-origin Blob PDF pages. */
function parseEffectiveOriginUrl(rawUrl: string): URL | null {
  const s = String(rawUrl || '').trim();
  if (!s || s === 'about:blank' || s === 'about:srcdoc' || s.startsWith('data:')) return null;
  const unwrapped = s.startsWith('blob:') ? s.slice(5) : s;
  try {
    const parsed = new URL(unwrapped);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
}

/** Returns `true` when `currentUrl` is a public-internet origin (so pivoting to private/intranet targets MUST be blocked even under `allowPrivateNetwork: true`). */
function isCurrentUrlPublicInternet(currentUrl: string): boolean {
  const curUrl = parseEffectiveOriginUrl(currentUrl);
  if (!curUrl) return false;
  const curHost = normalizeHost(curUrl.hostname);
  if (!curHost) return false;
  if (isPrivateHost(curHost) || isIntranetHost(curHost) || isLoopbackHostName(curHost) || isKnownPrivateDnsHost(curHost)) {
    return false;
  }
  return true;
}

/**
 * Synchronously verifies that an HTTP(S) navigation or subresource URL satisfies the 4-tier Zero-Trust Anti-SSRF policy:
 *   - Tier 0 (IMMUTABLE): Cloud IMDS (`169.254/16`, `100.100.100.200`, `fe80::/10`, `fd00:ec2::254`, `metadata*`, `instance-data`, `0/8`, `::`) & debugger ports (`9222`, `9229`, live CDP port) are ALWAYS blocked.
 *   - Tier 1 (Loopback): `127.0.0.1` / `localhost` / `::1` require `allowLocalhost: true` (`allowPrivateNetwork` NEVER unlocks loopback!).
 *   - Tier 2 (Corporate Intranet): RFC1918 / ULA / `.local` / `.internal` / `.corp` / single-label intranet hosts require `allowPrivateNetwork: true` or matching `allowedPrivateOrigins` AND NEVER allow public-internet → private-intranet pivots!
 *   - Tier 3 (Public Internet): Allowed (DNS pre-resolution in `assertSafeNavigationUrlWithDns` verifies public IP).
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
  const host = normalizeHost(u.hostname);
  // Tier 0a: Local debugger ports (9222, 9229, live ephemeral CDP port) — ALWAYS blocked even if opts.blockedLoopbackPorts is omitted!
  if (isAnyLoopbackOrUnspecifiedHost(host)) {
    const port = effectivePort(u);
    if (port === 9222 || port === 9229 || opts?.blockedLoopbackPorts?.has(port)) {
      throw new SsrfBlockedError(urlStr, `blocked local debugger port :${port}`);
    }
  }
  // Tier 0b: Cloud IMDS / link-local / unspecified / multicast — ALWAYS blocked BEFORE any wildcard or intranet opt-in!
  if (isCloudMetadataHost(host)) {
    throw new SsrfBlockedError(urlStr, `cloud metadata / link-local host "${u.hostname}" is permanently blocked`);
  }
  // Tier 1: Loopback (`127/8`, `localhost`, `*.localhost`, `::1`) — strictly controlled by `allowLocalhost`, NEVER by `allowPrivateNetwork`
  if (isLoopbackHostName(host)) {
    const effectiveCur = parseEffectiveOriginUrl(currentUrl);
    if (allowLocalhost && isLoopbackHost(host)) {
      if (!effectiveCur) {
        return;
      }
      if (effectiveCur.origin === u.origin) return;
      if (isLoopbackHost(effectiveCur.hostname) && opts?.allowedLoopbackOrigins?.has(u.origin)) {
        return;
      }
      throw new SsrfBlockedError(
        urlStr,
        `cross-origin localhost pivot blocked (${effectiveCur.origin} -> ${u.origin})`,
      );
    }
    const gate = allowedTarget(urlStr, effectiveCur ? effectiveCur.href : currentUrl || '');
    if (!gate.ok) {
      throw new SsrfBlockedError(urlStr, gate.reason || 'loopback host blocked');
    }
    return;
  }
  // Tier 2: Corporate Intranet (RFC1918, ULA, CGNAT, `.local`/`.internal`/`.corp`/`.lan`/`.home.arpa`, single-label intranet hostnames)
  if (isIntranetHost(host)) {
    const curUrl = parseEffectiveOriginUrl(currentUrl);
    // Same-origin continuation on an already-authorized private page stays allowed
    if (curUrl && curUrl.origin === u.origin) {
      return;
    }
    // Immutable Anti-Pivot: a public-internet origin can NEVER pivot/redirect/fetch into a private intranet origin!
    if (isCurrentUrlPublicInternet(currentUrl)) {
      throw new SsrfBlockedError(
        urlStr,
        `public-to-private intranet pivot blocked (${curUrl?.origin ?? currentUrl} -> ${u.origin})`,
      );
    }
    if (opts?.allowPrivateNetwork === true || matchesAllowedPrivateOrigin(u, opts?.allowedPrivateOrigins)) {
      return;
    }
    throw new SsrfBlockedError(
      urlStr,
      `private intranet host "${u.hostname}" is blocked (enable allowPrivateNetwork / --allow-private-network or allowedPrivateOrigins for corporate intranet targets)`,
    );
  }
  // Tier 3: Public hostname / non-intranet special-use IPs (e.g. TEST-NET 192.0.2.x, 2001:db8::) — fail closed!
  const effectiveCurT3 = parseEffectiveOriginUrl(currentUrl);
  const gate = allowedTarget(urlStr, effectiveCurT3 ? effectiveCurT3.href : currentUrl || '');
  if (!gate.ok) {
    throw new SsrfBlockedError(urlStr, gate.reason || 'blocked');
  }
}

const DNS_TIMEOUT_SENTINEL = Symbol('DNS_TIMEOUT');

async function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | typeof DNS_TIMEOUT_SENTINEL> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<typeof DNS_TIMEOUT_SENTINEL>((resolve) => {
        timer = setTimeout(() => resolve(DNS_TIMEOUT_SENTINEL), timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// Strict c-ares definitive negative-answer codes (excludes ENOTIMP, ESERVFAIL, EAI_AGAIN, etc.,
// which leave the queried RR type unresolved).
const DEFINITIVE_CARES_ABSENCE_CODES = new Set([
  'ENODATA',
  'ENOTFOUND',
  'NODATA',
  'NOTFOUND',
]);

function isDnsTimeoutError(reason: unknown): boolean {
  const code = String((reason as { code?: unknown })?.code ?? '').toUpperCase();
  return code === 'ETIMEOUT' || code === 'TIMEOUT' || code === 'ECANCELLED';
}

function isDefinitiveCaresAbsenceError(reason: unknown): boolean {
  const code = String((reason as { code?: unknown })?.code ?? '').toUpperCase();
  return DEFINITIVE_CARES_ABSENCE_CODES.has(code);
}

export async function resolveDnsRecordsWithTtlUncached(
  host: string,
  customLookup?: DnsLookupFn,
  deps?: DnsResolutionDeps,
): Promise<DnsResolveOutcome> {
  const timeoutMs = deps?.timeoutMs ?? DNS_RESOLUTION_TIMEOUT_MS;
  if (customLookup) {
    try {
      const res = await raceWithTimeout(Promise.resolve().then(() => customLookup(host)), timeoutMs);
      if (res === DNS_TIMEOUT_SENTINEL) return 'timeout';
      if (!Array.isArray(res) || res.length === 0) return 'not_found';
      return { records: res, cacheableTtlMs: 0 };
    } catch (err) {
      if (isDnsTimeoutError(err)) return 'timeout';
      // Custom callbacks may wrap `dns.lookup()` where `ENOTFOUND` is ambiguous (e.g. EMFILE),
      // so any thrown lookup error fails closed; returning `[]` explicitly signals absence.
      return 'transient';
    }
  }

  const tStart = Date.now();
  const limiter = deps?.limiter ?? DEFAULT_DNS_LIMITER;
  const release = await limiter.acquire(timeoutMs);
  if (!release) return 'timeout';

  let needsOsFallback = false;
  try {
    const remainingBeforeQuery = timeoutMs - (Date.now() - tStart);
    if (remainingBeforeQuery <= 0) return 'timeout';

    // Isolate every lookup in its own bounded c-ares Resolver so:
    //   1. A single dropped UDP packet retries within DNS_PER_TRY_TIMEOUT_MS (1.2s) instead of
    //      waiting for c-ares's default 5s timeout (which exceeds the 4s fail-closed deadline).
    //   2. Any outer timeout immediately invokes `resolver.cancel()`, preventing zombie retries
    //      from saturating the local stub resolver across subsequent navigations.
    const resolver: DnsResolverLike = deps?.createResolver
      ? deps.createResolver()
      : new dns.promises.Resolver({ timeout: DNS_PER_TRY_TIMEOUT_MS, tries: DNS_PER_QUERY_TRIES });

    let allSettledDone = false;
    const p4 = Promise.resolve().then(() => resolver.resolve4(host, { ttl: true }));
    const p6 = Promise.resolve().then(() => resolver.resolve6(host, { ttl: true }));
    const settledPromise = Promise.allSettled([p4, p6]).then((res) => {
      allSettledDone = true;
      return res;
    });

    const ttlRes = await raceWithTimeout(settledPromise, remainingBeforeQuery);
    if (ttlRes === DNS_TIMEOUT_SENTINEL) {
      if (!allSettledDone) {
        try {
          resolver.cancel();
        } catch {
          /* ignore */
        }
      }
      return 'timeout';
    }

    // Dual-stack fail-closed SSRF invariant: only definitive c-ares negative answers (ENODATA /
    // ENOTFOUND) prove an address family has no records. Timeouts and inconclusive/transient
    // failures (ESERVFAIL / ENOTIMP / EAI_AGAIN / EREFUSED) MUST fail closed without caching.
    let sawTransient = false;
    for (const settled of ttlRes) {
      if (settled.status === 'rejected') {
        if (isDnsTimeoutError(settled.reason)) return 'timeout';
        if (!isDefinitiveCaresAbsenceError(settled.reason)) sawTransient = true;
      }
    }
    if (sawTransient) return 'transient';

    const records: Array<{ address: string }> = [];
    let minTtlSec = Number.POSITIVE_INFINITY;
    for (const settled of ttlRes) {
      if (settled.status === 'fulfilled' && Array.isArray(settled.value)) {
        for (const rec of settled.value) {
          if (rec && typeof rec.address === 'string' && rec.address) {
            records.push({ address: rec.address });
            if (typeof rec.ttl === 'number' && Number.isFinite(rec.ttl)) {
              if (rec.ttl < minTtlSec) minTtlSec = rec.ttl;
            } else {
              minTtlSec = 0;
            }
          }
        }
      }
    }
    if (records.length > 0) {
      const boundedTtlSec = Number.isFinite(minTtlSec) ? Math.max(0, minTtlSec) : 0;
      const cacheableTtlMs =
        boundedTtlSec <= 0 ? 0 : Math.min(boundedTtlSec * 1000, DNS_PUBLIC_CACHE_MAX_TTL_MS);
      return { records, cacheableTtlMs };
    }
    needsOsFallback = true;
  } finally {
    // Always release the c-ares slot immediately so stalled OS fallbacks never block healthy DNS queries.
    release();
  }

  if (!needsOsFallback) return 'not_found';

  // Fallback to OS resolver (`dns.promises.lookup`) for `/etc/hosts`, mDNS, or corporate search
  // suffixes — isolated in its own concurrency pool, strictly bounded by remaining deadline, NEVER cached cross-nav.
  const remainingBeforeOs = timeoutMs - (Date.now() - tStart);
  if (remainingBeforeOs <= 0) return 'timeout';
  const osLimiter = deps?.osLimiter ?? DEFAULT_OS_LOOKUP_LIMITER;
  const releaseOs = await osLimiter.acquire(remainingBeforeOs);
  if (!releaseOs) return 'timeout';

  let deferOsRelease = false;
  try {
    const remainingMs = timeoutMs - (Date.now() - tStart);
    if (remainingMs <= 0) return 'timeout';
    const osLookup =
      deps?.osLookup ?? ((h: string) => dns.promises.lookup(h, { all: true, verbatim: true }));
    const lookupPromise = Promise.resolve().then(() => osLookup(host));
    lookupPromise.catch(() => {});
    try {
      const lookupRes = await raceWithTimeout(lookupPromise, remainingMs);
      if (lookupRes === DNS_TIMEOUT_SENTINEL) {
        // `getaddrinfo` cannot be cancelled once started; hold the OS fallback slot until it settles
        // so repeated fallback timeouts cannot pile up unbounded background libuv threads.
        deferOsRelease = true;
        lookupPromise.then(
          () => releaseOs(),
          () => releaseOs(),
        );
        return 'timeout';
      }
      if (!Array.isArray(lookupRes) || lookupRes.length === 0) return 'not_found';
      return { records: lookupRes, cacheableTtlMs: 0 };
    } catch (err) {
      if (isDnsTimeoutError(err)) return 'timeout';
      // Per Node.js docs, `dns.lookup()` maps both NXDOMAIN and local system failures (e.g. EMFILE)
      // to `ENOTFOUND`, so a rejected OS lookup is never definitive proof of absence — fail closed.
      return 'transient';
    }
  } finally {
    if (!deferOsRelease) releaseOs();
  }
}

/**
 * Coalesces concurrent in-flight DNS lookups per host so a burst of parallel
 * subresource requests (e.g. 50–120 assets on the same CDN host) shares one
 * pending lookup instead of congesting the resolver into a 4s fail-closed timeout.
 * Never caches settled outcomes across requests (`finally` always clears the slot);
 * TTL-bounded public caching remains strictly in `assertSafeNavigationUrlWithDns()`.
 */
function resolveDnsRecordsWithTtl(
  host: string,
  customLookup?: DnsLookupFn,
): Promise<DnsResolveOutcome> {
  let inFlight: Map<string, Promise<DnsResolveOutcome>>;
  if (customLookup) {
    let customMap = CUSTOM_DNS_IN_FLIGHT.get(customLookup);
    if (!customMap) {
      customMap = new Map();
      CUSTOM_DNS_IN_FLIGHT.set(customLookup, customMap);
    }
    inFlight = customMap;
  } else {
    inFlight = DNS_IN_FLIGHT;
  }
  const existing = inFlight.get(host);
  if (existing) return existing;
  const pending = resolveDnsRecordsWithTtlUncached(host, customLookup).finally(() => {
    if (inFlight.get(host) === pending) inFlight.delete(host);
  });
  if (inFlight.size < DNS_CACHE_MAX_ENTRIES) {
    inFlight.set(host, pending);
  }
  return pending;
}

/**
 * Full async 4-tier Anti-SSRF check including DNS pre-resolution:
 *   - Always blocks DNS resolving to cloud IMDS / link-local / loopback / special-use IPs.
 *   - Rejects mixed public + private/loopback DNS responses (anti-DNS-rebinding) and fails CLOSED on DNS timeout!
 *   - Permits corporate DNS resolving 100% to RFC1918/ULA ONLY when `allowPrivateNetwork: true` or matching `allowedPrivateOrigins` AND `currentUrl` is NOT a public-internet origin!
 *   - Keeps `DNS_PUBLIC_SAFE_CACHE` strictly separated from `DNS_PRIVATE_HOST_CACHE` and TTL-capped (`<= 5s`, `0` when record TTL=0 or lookup fallback).
 */
export async function assertSafeNavigationUrlWithDns(
  urlStr: string,
  currentUrl: string,
  allowLocalhost = false,
  opts?: NavigationGuardOptions,
): Promise<void> {
  assertSafeNavigationUrl(urlStr, currentUrl, allowLocalhost, opts);
  const u = new URL(urlStr);
  const host = normalizeHost(u.hostname);
  if (allowLocalhost && isLoopbackHost(host)) return;
  // Skip DNS check for literal IPs (already validated synchronously by `assertSafeNavigationUrl`)
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || parseLooseIPv4(host) !== null || host.includes(':')) return;
  // Snapshot public-origin status BEFORE any cache read/write (prevents self-poisoning!).
  const curIsPublic = isCurrentUrlPublicInternet(currentUrl);
  const now = Date.now();
  if (!opts?.dnsLookup) {
    const cachedExp = DNS_PUBLIC_SAFE_CACHE.get(host);
    if (cachedExp !== undefined && cachedExp > now) return;
  }
  try {
    const resolved = await resolveDnsRecordsWithTtl(host, opts?.dnsLookup);
    if (resolved === 'timeout') {
      DNS_PUBLIC_SAFE_CACHE.delete(host);
      throw new SsrfBlockedError(
        urlStr,
        `DNS resolution timed out for "${host}" after ${DNS_RESOLUTION_TIMEOUT_MS}ms (fail-closed)`,
      );
    }
    if (resolved === 'transient') {
      DNS_PUBLIC_SAFE_CACHE.delete(host);
      throw new SsrfBlockedError(
        urlStr,
        `the name "${host}" could not be resolved. Check its spelling and the network connection (fail-closed)`,
      );
    }
    if (resolved === 'not_found') {
      // Immediate ENOTFOUND/NXDOMAIN/offline errors are surfaced by Chromium navigation as NavigationError.
      return;
    }
    const { records, cacheableTtlMs } = resolved;
    let sawPublicIp = false;
    let sawIntranetIp = false;
    let sawLoopbackIp = false;
    const intranetAddrs: string[] = [];

    for (const rec of records) {
      const addr = rec?.address;
      if (!addr) continue;
      // Tier 0: DNS -> IMDS / link-local / unspecified / multicast -> ALWAYS BLOCKED!
      if (isCloudMetadataIp(addr)) {
        DNS_PUBLIC_SAFE_CACHE.delete(host);
        DNS_PRIVATE_HOST_CACHE.delete(host);
        throw new SsrfBlockedError(urlStr, `DNS resolved "${host}" to permanently blocked metadata/link-local IP ${addr}`);
      }
      // Tier 1: DNS -> Loopback -> ALWAYS BLOCKED (even under allowPrivateNetwork: true!)
      if (isLoopbackIp(addr)) {
        sawLoopbackIp = true;
        DNS_PUBLIC_SAFE_CACHE.delete(host);
        DNS_PRIVATE_HOST_CACHE.delete(host);
        throw new SsrfBlockedError(urlStr, `DNS resolved "${host}" to blocked loopback IP ${addr}`);
      }
      // Tier 2: DNS -> Corporate Intranet (RFC1918 / ULA / CGNAT)
      if (isIntranetIp(addr)) {
        sawIntranetIp = true;
        intranetAddrs.push(addr);
        continue;
      }
      // Any remaining private/special-use IP (e.g. TEST-NET 192.0.2.x, 2001:db8::) -> BLOCKED!
      if (isPrivateIpAddress(addr)) {
        DNS_PUBLIC_SAFE_CACHE.delete(host);
        DNS_PRIVATE_HOST_CACHE.delete(host);
        throw new SsrfBlockedError(urlStr, `DNS resolved "${host}" to private IP ${addr}`);
      }
      sawPublicIp = true;
    }

    // Reject mixed public + private/loopback dual-record DNS responses (classic DNS rebinding / split-horizon attack!)
    if (sawPublicIp && (sawIntranetIp || sawLoopbackIp)) {
      DNS_PUBLIC_SAFE_CACHE.delete(host);
      DNS_PRIVATE_HOST_CACHE.delete(host);
      throw new SsrfBlockedError(
        urlStr,
        `DNS returned mixed public and private IP records for "${host}" (potential DNS rebinding blocked)`,
      );
    }

    if (sawIntranetIp) {
      DNS_PUBLIC_SAFE_CACHE.delete(host);
      if (curIsPublic) {
        throw new SsrfBlockedError(
          urlStr,
          `public-to-private intranet pivot blocked via DNS ("${host}" -> ${intranetAddrs[0]})`,
        );
      }
      for (const addr of intranetAddrs) {
        const allowedByPolicy =
          opts?.allowPrivateNetwork === true ||
          matchesAllowedPrivateOrigin(u, opts?.allowedPrivateOrigins) ||
          matchesAllowedPrivateIp(addr, opts?.allowedPrivateOrigins);
        if (!allowedByPolicy) {
          throw new SsrfBlockedError(
            urlStr,
            `DNS resolved "${host}" to private intranet IP ${addr} (enable allowPrivateNetwork / --allow-private-network or allowedPrivateOrigins for corporate intranet targets)`,
          );
        }
      }
      // ONLY cache in `DNS_PRIVATE_HOST_CACHE` AFTER both `curIsPublic` and `allowedByPolicy` succeed
      // and 100% of resolved IPs are verified intranet!
      setBoundedCache(DNS_PRIVATE_HOST_CACHE, host, now + DNS_PRIVATE_CACHE_TTL_MS);
    } else if (sawPublicIp && !opts?.dnsLookup) {
      DNS_PRIVATE_HOST_CACHE.delete(host);
      if (cacheableTtlMs > 0) {
        setBoundedCache(DNS_PUBLIC_SAFE_CACHE, host, now + cacheableTtlMs);
      }
    }
  } catch (err) {
    if (err instanceof SsrfBlockedError) throw err;
    DNS_PUBLIC_SAFE_CACHE.delete(host);
    throw new SsrfBlockedError(urlStr, `DNS resolution failed for "${host}" (fail-closed)`);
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
