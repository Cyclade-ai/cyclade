/**
 * Zero-Trust Anti-SSRF Network Guard: blocks web agents from pivoting to private/loopback/link-local/
 * metadata IP ranges (127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, ::1, fe80::/10,
 * fc00::/7, NAT64 64:ff9b::/96, IPv4-mapped/translated ::ffff:*, trailing-dot hostnames, cross-port pivots).
 */

/**
 * Self-contained, zero-external-reference classifier factory used identically on Node
 * and serialized via `.toString()` into Chromium's WebSocket/WebTransport guard.
 * Explicit string-keyed return properties keep the serialized output 100% immune to
 * bundler/minifier identifier mangling (`esbuild --bundle --minify`, `tsx`, `webpack`, etc.).
 */
function createHostClassifiers() {
  /** Parse POSIX / WHATWG loose IPv4 (1-to-4 dotted parts with decimal, 0-prefixed octal, or 0x-prefixed hex) into canonical 4 octets, or null if not an IPv4 literal. */
  function parseLooseIPv4(raw: string): [number, number, number, number] | null {
    const parts = raw.split('.');
    if (parts.length < 1 || parts.length > 4) return null;
    const nums: number[] = [];
    for (const part of parts) {
      if (!part) return null;
      let val: number;
      if (/^0x[0-9a-f]+$/i.test(part)) {
        val = parseInt(part.slice(2), 16);
      } else if (/^0[0-7]+$/.test(part)) {
        val = parseInt(part, 8);
      } else if (/^\d+$/.test(part)) {
        val = parseInt(part, 10);
      } else {
        return null;
      }
      if (!Number.isSafeInteger(val) || val < 0) return null;
      nums.push(val);
    }
    const last = nums[nums.length - 1];
    const maxLast = 256 ** (5 - nums.length) - 1;
    if (last > maxLast) return null;
    for (let i = 0; i < nums.length - 1; i++) {
      if (nums[i] > 255) return null;
    }
    let packed = last;
    for (let i = 0; i < nums.length - 1; i++) {
      packed += nums[i] * 256 ** (3 - i);
    }
    return [
      (packed >>> 24) & 255,
      (packed >>> 16) & 255,
      (packed >>> 8) & 255,
      packed & 255,
    ];
  }

  function isPrivateIPv4Octets(p: [number, number, number, number]): boolean {
    const [a, b, c] = p;
    if (a === 0) return true; // 0.0.0.0/8 ("this" network)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud IMDS)
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2 (RFC 5737)
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3 (RFC 5737)
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
    if (a >= 224) return true; // multicast & reserved 224.0.0.0/4+
    return false;
  }

  function isPrivateIPv4(ip: string): boolean {
    const octets = parseLooseIPv4(ip);
    if (!octets) return true;
    return isPrivateIPv4Octets(octets);
  }

  function parseIPv6Part(s: string): number[] | null {
    if (!s) return [];
    const segs = s.split(':');
    const out: number[] = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      out.push(parseInt(seg, 16));
    }
    return out;
  }

  /** Expand an IPv6 literal (with optional embedded dotted IPv4) into 8 16-bit groups, or null if invalid. */
  function expandIPv6(raw: string): number[] | null {
    let h = raw.toLowerCase().trim();
    const zoneIdx = h.indexOf('%');
    if (zoneIdx >= 0) h = h.slice(0, zoneIdx);
    const v4Match = h.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
    if (v4Match) {
      const octs = v4Match[2].split('.').map(Number);
      if (octs.length !== 4 || octs.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
      const hi = ((octs[0] << 8) | octs[1]).toString(16);
      const lo = ((octs[2] << 8) | octs[3]).toString(16);
      h = `${v4Match[1]}${hi}:${lo}`;
    }
    const halves = h.split('::');
    if (halves.length > 2) return null;
    const left = parseIPv6Part(halves[0]);
    if (!left) return null;
    if (halves.length === 1) {
      return left.length === 8 ? left : null;
    }
    const right = parseIPv6Part(halves[1]);
    if (!right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  function isPrivateIPv6(ip: string): boolean {
    const g = expandIPv6(ip);
    if (!g) return true; // malformed IPv6 -> fail closed
    const allZeroExceptLast = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    if (allZeroExceptLast && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && (g[5] === 0 || g[5] === 0xffff)) {
      const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
      return isPrivateIPv4(v4);
    }
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
      const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
      return isPrivateIPv4(v4);
    }
    if (g[0] === 0x0064 && g[1] === 0xff9b) {
      if (g[2] === 0x0001) return true;
      if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
        const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
        return isPrivateIPv4(v4);
      }
      return true;
    }
    if (g[0] === 0x2002) {
      const v4 = `${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`;
      if (isPrivateIPv4(v4)) return true;
    }
    if (g[0] === 0x2001 && (g[1] === 0x0000 || g[1] === 0x0db8)) return true;
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    if ((g[0] & 0xff00) === 0xff00) return true;
    return false;
  }

  function isCloudMetadataIPv4Octets(p: [number, number, number, number]): boolean {
    const [a, b, c, d] = p;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b === 100 && c === 100 && d === 200) return true;
    if (a === 0) return true;
    if (a >= 224) return true;
    return false;
  }

  function isLoopbackIPv4Octets(p: [number, number, number, number]): boolean {
    return p[0] === 127;
  }

  function isIntranetIPv4Octets(p: [number, number, number, number]): boolean {
    if (isCloudMetadataIPv4Octets(p) || isLoopbackIPv4Octets(p)) return false;
    const [a, b] = p;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  function extractEmbeddedIPv4FromIPv6(g: number[]): [number, number, number, number] | null {
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && (g[5] === 0 || g[5] === 0xffff)) {
      if (g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return null;
      return [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
    }
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
      return [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
    }
    if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      return [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255];
    }
    if (g[0] === 0x2002) {
      return [g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255];
    }
    return null;
  }

  function isCloudMetadataIp(ip: string): boolean {
    let s = String(ip || '').trim().toLowerCase();
    if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
    if (!s) return true;
    const v4 = parseLooseIPv4(s);
    if (v4) return isCloudMetadataIPv4Octets(v4);
    if (s.includes(':')) {
      const g = expandIPv6(s);
      if (!g) return true;
      if (g.every((x) => x === 0)) return true;
      if ((g[0] & 0xffc0) === 0xfe80) return true;
      if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 0x0254) {
        return true;
      }
      if ((g[0] & 0xff00) === 0xff00) return true;
      const emb = extractEmbeddedIPv4FromIPv6(g);
      if (emb && isCloudMetadataIPv4Octets(emb)) return true;
      return false;
    }
    return false;
  }

  function isCloudMetadataHost(host: string): boolean {
    let h = String(host || '').trim().toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
    while (h.endsWith('.')) h = h.slice(0, -1);
    if (!h) return true;
    if (parseLooseIPv4(h) !== null || h.includes(':')) return isCloudMetadataIp(h);
    if (/^(?:0x[0-9a-f]+|\d+)$/.test(h)) {
      const v4 = parseLooseIPv4(h);
      return v4 ? isCloudMetadataIPv4Octets(v4) : true;
    }
    return (
      h === 'metadata' ||
      h === 'metadata.google.internal' ||
      h === 'metadata.goog' ||
      h === 'instance-data' ||
      h === 'instance-data.ec2.internal' ||
      h === 'metadata.ec2.internal' ||
      h === 'metadata.azure.internal' ||
      h === 'metadata.nic.internal' ||
      h === 'metadata.tencentyun.com' ||
      h.endsWith('.metadata.google.internal') ||
      h.endsWith('.metadata.goog') ||
      h.endsWith('.metadata.tencentyun.com') ||
      ((h.startsWith('metadata.') || h.startsWith('instance-data.')) &&
        (h.endsWith('.internal') || h.endsWith('.local')))
    );
  }

  function isLoopbackIp(ip: string): boolean {
    let s = String(ip || '').trim().toLowerCase();
    if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
    const v4 = parseLooseIPv4(s);
    if (v4) return isLoopbackIPv4Octets(v4);
    if (s.includes(':')) {
      const g = expandIPv6(s);
      if (!g) return false;
      if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1) {
        return true;
      }
      const emb = extractEmbeddedIPv4FromIPv6(g);
      return emb ? isLoopbackIPv4Octets(emb) : false;
    }
    return false;
  }

  function isLoopbackHostName(host: string): boolean {
    let h = String(host || '').trim().toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
    while (h.endsWith('.')) h = h.slice(0, -1);
    if (!h) return false;
    if (h === 'localhost' || h.endsWith('.localhost')) return true;
    return isLoopbackIp(h);
  }

  function isIntranetIp(ip: string): boolean {
    let s = String(ip || '').trim().toLowerCase();
    if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
    if (!s || isCloudMetadataIp(s) || isLoopbackIp(s)) return false;
    const v4 = parseLooseIPv4(s);
    if (v4) return isIntranetIPv4Octets(v4);
    if (s.includes(':')) {
      const g = expandIPv6(s);
      if (!g) return false;
      if ((g[0] & 0xfe00) === 0xfc00) return true;
      // RFC 8215 local-use NAT64 prefix 64:ff9b:1::/48
      if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return true;
      const emb = extractEmbeddedIPv4FromIPv6(g);
      return emb ? isIntranetIPv4Octets(emb) : false;
    }
    return false;
  }

  function isIntranetHost(host: string): boolean {
    let h = String(host || '').trim().toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
    while (h.endsWith('.')) h = h.slice(0, -1);
    if (!h || isCloudMetadataHost(h) || isLoopbackHostName(h)) return false;
    if (parseLooseIPv4(h) !== null || h.includes(':')) return isIntranetIp(h);
    if (
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.endsWith('.lan') ||
      h.endsWith('.corp') ||
      h.endsWith('.home.arpa') ||
      h.endsWith('.intranet') ||
      h.endsWith('.private') ||
      h.endsWith('.localdomain')
    ) {
      return true;
    }
    return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(h);
  }

  function isPrivateIpAddress(ip: string): boolean {
    let s = String(ip || '').trim().toLowerCase();
    if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) return isPrivateIPv4(s);
    if (s.includes(':')) return isPrivateIPv6(s);
    return true;
  }

  function isPrivateHost(host: string): boolean {
    let h = String(host || '').trim().toLowerCase();
    if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
    while (h.endsWith('.')) h = h.slice(0, -1);
    if (!h) return true;
    if (parseLooseIPv4(h) !== null) return isPrivateIPv4(h);
    if (/^(?:0x[0-9a-f]+|\d+)$/.test(h)) return true;
    if (h.includes(':')) return isPrivateIPv6(h);
    return isCloudMetadataHost(h) || isLoopbackHostName(h) || isIntranetHost(h);
  }

  return {
    'parseLooseIPv4': parseLooseIPv4,
    'isCloudMetadataIp': isCloudMetadataIp,
    'isCloudMetadataHost': isCloudMetadataHost,
    'isLoopbackIp': isLoopbackIp,
    'isLoopbackHostName': isLoopbackHostName,
    'isIntranetIp': isIntranetIp,
    'isIntranetHost': isIntranetHost,
    'isPrivateIpAddress': isPrivateIpAddress,
    'isPrivateHost': isPrivateHost,
  };
}

const HOST_CLASSIFIERS = createHostClassifiers();

/** Parse POSIX / WHATWG loose IPv4 (1-to-4 dotted parts with decimal, 0-prefixed octal, or 0x-prefixed hex) into canonical 4 octets, or null if not an IPv4 literal. */
export const parseLooseIPv4 = HOST_CLASSIFIERS.parseLooseIPv4;
/** Tier-0 NEVER-ALLOW check: returns `true` for cloud IMDS endpoints (`169.254.0.0/16`, `100.100.100.200`, `fe80::/10`, `fd00:ec2::254`, `0.0.0.0/8`, `::`, multicast/reserved, and all IPv4-mapped/NAT64/6to4 embeddings). */
export const isCloudMetadataIp = HOST_CLASSIFIERS.isCloudMetadataIp;
/** Tier-0 NEVER-ALLOW hostname/IP check for cloud IMDS, link-local, unspecified, and reserved addresses. */
export const isCloudMetadataHost = HOST_CLASSIFIERS.isCloudMetadataHost;
/** Tier-1 Loopback check (`127/8`, `::1`, and embedded IPv6 forms). */
export const isLoopbackIp = HOST_CLASSIFIERS.isLoopbackIp;
/** Tier-1 Loopback hostname/IP check (`localhost`, `*.localhost`, `127/8`, `::1`, octal/hex/int loopback). */
export const isLoopbackHostName = HOST_CLASSIFIERS.isLoopbackHostName;
/** Tier-2 Corporate Intranet IP check (RFC1918, ULA `fc00::/7` excl. `fd00:ec2::254`, CGNAT excl. `100.100.100.200`, NAT64 `64:ff9b:1::/48`; NEVER IMDS or loopback). */
export const isIntranetIp = HOST_CLASSIFIERS.isIntranetIp;
/** Tier-2 Corporate Intranet hostname/IP check (RFC1918, ULA, `.local`/`.internal`/`.corp`/`.lan`/`.home.arpa`/`.intranet`/`.private`, single-label hosts; NEVER IMDS or loopback). */
export const isIntranetHost = HOST_CLASSIFIERS.isIntranetHost;
/** Check whether a raw IPv4 or IPv6 address (e.g. from DNS lookup) belongs to a private/non-public range. */
export const isPrivateIpAddress = HOST_CLASSIFIERS.isPrivateIpAddress;
export const isPrivateHost = HOST_CLASSIFIERS.isPrivateHost;

/**
 * Returns self-contained, bundler/minifier-proof browser JS defining the exact same IPv4/IPv6
 * host classifiers used on Node (`parseLooseIPv4`, `isCloudMetadataHost`, `isLoopbackHostName`,
 * `isIntranetHost`, `isPrivateHost`) for injection into Chromium's WebSocket/WebTransport guard.
 */
export function serializeInPageHostGuard(): string {
  return [
    'const __name = (f) => f;',
    `const __cycladeNetGuard = (${createHostClassifiers.toString()})();`,
    'const parseLooseIPv4 = __cycladeNetGuard["parseLooseIPv4"];',
    'const isCloudMetadataHost = __cycladeNetGuard["isCloudMetadataHost"];',
    'const isLoopbackHostName = __cycladeNetGuard["isLoopbackHostName"];',
    'const isIntranetHost = __cycladeNetGuard["isIntranetHost"];',
    'const isPrivateHost = __cycladeNetGuard["isPrivateHost"];',
  ].join('\n');
}

export function allowedTarget(url: string, currentPageUrl: string): { ok: boolean; reason?: string } {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return { ok: false, reason: 'invalid URL' };
  }
  if (!['http:', 'https:'].includes(target.protocol)) {
    return { ok: false, reason: `forbidden protocol ${target.protocol} (only http/https allowed)` };
  }
  if (isPrivateHost(target.hostname)) {
    let page: URL | null = null;
    if (currentPageUrl) {
      try {
        page = new URL(currentPageUrl);
      } catch {
        page = null;
      }
    }
    // Require exact origin match (scheme + host + port) so :3000 cannot pivot to :9222 CDP!
    if (!page || page.origin !== target.origin) {
      return { ok: false, reason: `private host ${target.hostname} is outside the current page origin` };
    }
  }
  return { ok: true };
}
