/**
 * Single-source URL, string, and JSON secret redaction shared by `@cyclade/engine` (`page.networkJson`)
 * and `@cyclade/mcp-server` (`network`, `console`, `shared-policy.mjs`).
 *
 * High-precision by design: never mutates benign fields like `country_code`, `state`, `sort_key`,
 * `token_count`, `author`, `authority`, `tokenize`, `signature_count`, `design`, `assign`, or short `key=home`.
 */

export const SENSITIVE_SECRET_KEY_RE =
  /^(?:token|auth|auth_?header|session|jsessionid|phpsessid|aspsessionid|connect\.sid|access_?token|id_?token|refresh_?token|auth_?token|session_?token|csrf_?token|xsrf_?token|oauth_?token|bearer_?token|api_?key|apikey|api_?secret|secret_?key|private_?key|client_?secret|secret|password|passwd|jwt|session_?id|x-api-key|x_api_key|sig|signature)$/i;

const INLINE_SECRET_KV_RE =
  /(^|[?&;#!,/\s,"'{])(token|auth|auth_?header|session|jsessionid|phpsessid|aspsessionid|connect\.sid|access_?token|id_?token|refresh_?token|auth_?token|session_?token|csrf_?token|xsrf_?token|oauth_?token|bearer_?token|api_?key|apikey|api_?secret|secret_?key|private_?key|client_?secret|secret|password|passwd|jwt|session_?id|x-api-key|x_api_key|sig|signature)(["']?\s*(?:[:=]|%3[dD])\s*)(?:"([^"\r\n]{1,512})"|'([^'\r\n]{1,512})'|([^\s&;?#!,}"'\r\n]{1,512}))/gi;

const BEARER_TOKEN_RE = /\b(Bearer(?:%20|\+|\s)+)[A-Za-z0-9._~+/=%-]{16,}/gi;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PROVIDER_SECRET_RE =
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g;

function safeDecode(s: string): string {
  if (!s.includes('%') && !s.includes('+')) return s;
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

export function isHighEntropyKeyValue(val: unknown): boolean {
  return typeof val === 'string' && val.length >= 12 && /^[A-Za-z0-9._~+/=-]{12,}$/.test(val);
}

/** Redacts high-precision credential patterns (`Bearer`, 3-part JWT, `sk-`/`ghp_`/`AKIA`, and explicit secret key=value / JSON pairs). */
export function redactSensitiveString(raw: string): string {
  if (typeof raw !== 'string' || !raw) return raw;
  let out = raw.replace(BEARER_TOKEN_RE, '$1[REDACTED]');
  out = out.replace(JWT_TOKEN_RE, '[REDACTED_JWT]');
  out = out.replace(PROVIDER_SECRET_RE, '[REDACTED]');
  out = out.replace(INLINE_SECRET_KV_RE, (_m, lead, key, sep, dq, sq) => {
    if (dq !== undefined) return `${lead}${key}${sep}"[REDACTED]"`;
    if (sq !== undefined) return `${lead}${key}${sep}'[REDACTED]'`;
    return `${lead}${key}${sep}[REDACTED]`;
  });
  return out;
}

/** Scrubs key=value segments separated by `&`, `;`, or `!` (query strings, matrix path params, and SPA `#!` hash fragments). */
function scrubDelimitedKvSegment(segment: string): string {
  if (!segment || !segment.includes('=')) return segment;
  const parts = segment.split(/([&;!])/);
  let mutated = false;
  for (let i = 0; i < parts.length; i += 2) {
    const token = parts[i];
    const eq = token.indexOf('=');
    if (eq <= 0) continue;
    const rawKey = token.slice(0, eq);
    const rawVal = token.slice(eq + 1);
    if (!rawVal) continue;
    const slashIdx = rawKey.lastIndexOf('/');
    const keyPrefix = slashIdx >= 0 ? rawKey.slice(0, slashIdx + 1) : '';
    const keyPart = slashIdx >= 0 ? rawKey.slice(slashIdx + 1) : rawKey;
    const decodedKey = safeDecode(keyPart).trim();
    const decodedVal = safeDecode(rawVal).trim();
    const isSensitiveKey =
      SENSITIVE_SECRET_KEY_RE.test(decodedKey) ||
      (/^key$/i.test(decodedKey) && (isHighEntropyKeyValue(decodedVal) || isHighEntropyKeyValue(rawVal)));
    if (isSensitiveKey) {
      parts[i] = `${keyPrefix}${keyPart}=[REDACTED]`;
      mutated = true;
    } else {
      const scrubbedVal = redactSensitiveString(rawVal);
      if (scrubbedVal !== rawVal) {
        parts[i] = `${rawKey}=${scrubbedVal}`;
        mutated = true;
      }
    }
  }
  return mutated ? parts.join('') : segment;
}

/** Scrubs matrix path parameters such as `/app;jsessionid=ABC123/profile`. */
function scrubMatrixPath(pathname: string): string {
  if (!pathname || !pathname.includes(';')) return pathname;
  return pathname
    .split('/')
    .map((seg) => {
      const semi = seg.indexOf(';');
      if (semi < 0) return seg;
      return `${seg.slice(0, semi)};${scrubDelimitedKvSegment(seg.slice(semi + 1))}`;
    })
    .join('/');
}

/** Redacts secret query/hash/matrix parameters, embedded basic-auth credentials, and token strings in absolute OR relative URLs. */
export function redactSensitiveUrl(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
  let candidate = rawUrl;
  const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawUrl);
  try {
    const parsed = isAbsolute ? new URL(rawUrl) : new URL(rawUrl, 'http://cyclade.invalid');
    const cleanPath = scrubMatrixPath(parsed.pathname);
    const rawSearch = parsed.search.startsWith('?') ? parsed.search.slice(1) : '';
    const cleanSearch = rawSearch ? `?${scrubDelimitedKvSegment(rawSearch)}` : '';
    const rawHash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : '';
    let cleanHash = '';
    if (rawHash) {
      // Preserve optional leading `!` / `/` prefix in SPA hashes like `#!access_token=abc` or `#/cb?token=abc`
      const qIdx = rawHash.indexOf('?');
      if (qIdx >= 0) {
        const hashPath = scrubMatrixPath(rawHash.slice(0, qIdx));
        const hashQuery = scrubDelimitedKvSegment(rawHash.slice(qIdx + 1));
        cleanHash = `#${hashPath}?${hashQuery}`;
      } else {
        cleanHash = `#${scrubDelimitedKvSegment(rawHash)}`;
      }
    }
    if (isAbsolute) {
      let auth = '';
      if (parsed.username || parsed.password) {
        const u = parsed.username ? '[REDACTED]' : '';
        const p = parsed.password ? '[REDACTED]' : '';
        auth = p ? `${u}:${p}@` : `${u}@`;
      }
      candidate = `${parsed.protocol}//${auth}${parsed.host}${cleanPath}${cleanSearch}${cleanHash}`;
    } else {
      const hadLeadingSlash = rawUrl.startsWith('/');
      const relPath = hadLeadingSlash ? cleanPath : cleanPath.replace(/^\//, '');
      candidate = `${relPath}${cleanSearch}${cleanHash}`;
    }
  } catch {
    /* malformed string: fall through to string redactor */
  }
  return redactSensitiveString(candidate);
}

/** Recursively redacts secret keys (plus high-entropy `key` strings) and embedded secret strings in JSON payloads. */
export function redactSensitiveJson(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (typeof value === 'string') return redactSensitiveString(value);
  if (!value || typeof value !== 'object') return value;
  if (depth > 32) return '[TRUNCATED_DEPTH]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveJson(item, seen, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const redactDirect =
      (SENSITIVE_SECRET_KEY_RE.test(k) &&
        ((typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v)))) ||
      (/^key$/i.test(k) && isHighEntropyKeyValue(v));
    out[k] = redactDirect ? '[REDACTED]' : redactSensitiveJson(v, seen, depth + 1);
  }
  return out;
}
