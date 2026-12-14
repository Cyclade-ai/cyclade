/**
 * Zero-Trust Anti-SSRF Network Guard: blocks web agents from pivoting to private/loopback/link-local/
 * metadata IP ranges (127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10, ::1, fe80::/10,
 * fc00::/7, NAT64 64:ff9b::/96, IPv4-mapped/translated ::ffff:*, trailing-dot hostnames, cross-port pivots).
 */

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

/** Expand an IPv6 literal (with optional embedded dotted IPv4) into 8 16-bit groups, or null if invalid. */
function expandIPv6(raw: string): number[] | null {
  let h = raw.toLowerCase().trim();
  const zoneIdx = h.indexOf('%');
  if (zoneIdx >= 0) h = h.slice(0, zoneIdx);
  // Convert trailing embedded IPv4 (e.g. ::ffff:127.0.0.1, 64:ff9b::169.254.169.254, ::ffff:0:127.0.0.1)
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
  const parsePart = (s: string): number[] | null => {
    if (!s) return [];
    const segs = s.split(':');
    const out: number[] = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      out.push(parseInt(seg, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parsePart(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateIPv6(ip: string): boolean {
  const g = expandIPv6(ip);
  if (!g) return true; // malformed IPv6 -> fail closed
  const allZeroExceptLast = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
  // :: (unspecified) & ::1 (loopback)
  if (allZeroExceptLast && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true;
  // IPv4-compatible (::a.b.c.d) & IPv4-mapped (::ffff:a.b.c.d)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && (g[5] === 0 || g[5] === 0xffff)) {
    const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
    return isPrivateIPv4(v4);
  }
  // IPv4-translated (::ffff:0:a.b.c.d -> 0:0:0:0:ffff:0:xxxx:xxxx)
  if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
    const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
    return isPrivateIPv4(v4);
  }
  // NAT64 well-known prefix 64:ff9b::/96 and local-use 64:ff9b:1::/48
  if (g[0] === 0x0064 && g[1] === 0xff9b) {
    if (g[2] === 0x0001) return true;
    if (g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
      const v4 = `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
      return isPrivateIPv4(v4);
    }
    return true;
  }
  // 6to4 (2002::/16) embedding private IPv4
  if (g[0] === 0x2002) {
    const v4 = `${g[1] >> 8}.${g[1] & 255}.${g[2] >> 8}.${g[2] & 255}`;
    if (isPrivateIPv4(v4)) return true;
  }
  // Teredo (2001:0000::/32) & Documentation (2001:db8::/32)
  if (g[0] === 0x2001 && (g[1] === 0x0000 || g[1] === 0x0db8)) return true;
  // Discard-Only Address Block 100::/64 (RFC 6666)
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
  // Link-local fe80::/10 (0xfe80..0xfebf)
  if ((g[0] & 0xffc0) === 0xfe80) return true;
  // Site-local deprecated fec0::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true;
  // Unique Local fc00::/7 (0xfc00..0xfdff)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // Multicast ff00::/8
  if ((g[0] & 0xff00) === 0xff00) return true;
  return false;
}

/** Check whether a raw IPv4 or IPv6 address (e.g. from DNS lookup) belongs to a private/non-public range. */
export function isPrivateIpAddress(ip: string): boolean {
  let s = String(ip || '').trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(s)) return isPrivateIPv4(s);
  if (s.includes(':')) return isPrivateIPv6(s);
  return true;
}

export function isPrivateHost(host: string): boolean {
  let h = String(host || '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  // Strip trailing DNS root dots (`localhost.`, `metadata.google.internal.`)
  while (h.endsWith('.')) h = h.slice(0, -1);
  if (!h) return true;
  if (parseLooseIPv4(h) !== null) return isPrivateIPv4(h);
  // Numeric integer / hex / octal IPv4 forms (e.g. 0x7f000001, 2130706433)
  if (/^(?:0x[0-9a-f]+|\d+)$/.test(h)) return true;
  if (h.includes(':')) return isPrivateIPv6(h);
  return (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h.endsWith('.lan') ||
    h.endsWith('.home.arpa') ||
    h === 'metadata' ||
    h === 'metadata.google.internal' ||
    h === 'instance-data'
  );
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
