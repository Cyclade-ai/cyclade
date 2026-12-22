/**
 * Level-0 Security Core — Prototype-pollution blocklists & RFC 3986 `%xx` secret redaction.
 *
 * Strictly acyclic (0 internal imports). Shared by 1D Lens (`minLength: 4`),
 * Browser evidence/find-in-page (`minLength: 4`), and WebMCP Replay / Flow Runner (`minLength: 1`).
 */

export const FORBIDDEN_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
]);

export const FORBIDDEN_EXPR_PROTO_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
  '__defineGetter__',
  '__defineSetter__',
]);

export function isForbiddenProtoKey(key: string): boolean {
  return FORBIDDEN_PROTO_KEYS.has(key);
}

export interface RedactOptions {
  /** Minimum raw secret length to scrub (default `4` for page taint; use `1` for replay secrets). */
  minLength?: number;
  /** Maximum object/array recursion depth before emitting `[REDACTED_DEPTH_LIMIT]` (default `12`). */
  maxDepth?: number;
}

const REDACTED_MARKER = '•••';

export function rfc3986Encode(raw: string): string {
  return encodeURIComponent(raw).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function escapeRegExpChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hexCharClass(ch: string): string {
  const lo = ch.toLowerCase();
  const hi = ch.toUpperCase();
  return lo === hi ? lo : `[${lo}${hi}]`;
}

/**
 * Builds a fixed-length, quantifier-free O(N) RegExp for a `%`-containing secret variant.
 * Matches ONLY the needle's own `%25[0-9a-fA-F]{2}` and `%[0-9a-fA-F]{2}` hex digits case-insensitively,
 * without ever mutating surrounding haystack characters (preventing `%25FACE` / `%AB` prefix collisions).
 */
function compilePctInsensitiveMatcher(needle: string): RegExp {
  let pattern = '';
  for (let i = 0; i < needle.length; ) {
    if (
      needle[i] === '%' &&
      i + 4 < needle.length &&
      needle[i + 1] === '2' &&
      needle[i + 2] === '5' &&
      /[0-9a-fA-F]/.test(needle[i + 3]) &&
      /[0-9a-fA-F]/.test(needle[i + 4])
    ) {
      pattern += `%25${hexCharClass(needle[i + 3])}${hexCharClass(needle[i + 4])}`;
      i += 5;
      continue;
    }
    if (
      needle[i] === '%' &&
      i + 2 < needle.length &&
      /[0-9a-fA-F]/.test(needle[i + 1]) &&
      /[0-9a-fA-F]/.test(needle[i + 2])
    ) {
      pattern += `%${hexCharClass(needle[i + 1])}${hexCharClass(needle[i + 2])}`;
      i += 3;
      continue;
    }
    pattern += escapeRegExpChar(needle[i]);
    i += 1;
  }
  return new RegExp(pattern, 'g');
}

/**
 * Expands raw secret values into a deduplicated, longest-first list of raw,
 * `encodeURIComponent`, RFC 3986 strict (`!'()*`), `+`-space, and double-encoded (incl. `%2B`) variants.
 */
export function expandSecretVariants(
  rawSecrets: Iterable<string> | Record<string, string> | undefined,
  minLength = 1,
): string[] {
  if (!rawSecrets) return [];
  const iter: Iterable<string> =
    typeof (rawSecrets as Iterable<string>)[Symbol.iterator] === 'function'
      ? (rawSecrets as Iterable<string>)
      : Object.values(rawSecrets as Record<string, string>);

  const variants = new Set<string>();
  const addEncodedWithDouble = (encoded: string) => {
    if (!encoded) return;
    variants.add(encoded);
    const dbl = encodeURIComponent(encoded);
    if (dbl !== encoded) variants.add(dbl);
    const dblStrict = rfc3986Encode(encoded);
    if (dblStrict !== encoded) variants.add(dblStrict);
    if (encoded.includes('%20')) {
      const plusForm = encoded.replace(/%20/g, '+');
      variants.add(plusForm);
      const dblPlus = encodeURIComponent(plusForm);
      if (dblPlus !== plusForm) variants.add(dblPlus);
      const dblPlusStrict = rfc3986Encode(plusForm);
      if (dblPlusStrict !== plusForm) variants.add(dblPlusStrict);
    }
  };

  for (const raw of iter) {
    if (typeof raw !== 'string' || raw.length < minLength) continue;
    variants.add(raw);
    try {
      const enc = encodeURIComponent(raw);
      const strictEnc = rfc3986Encode(raw);
      if (enc !== raw) addEncodedWithDouble(enc);
      if (strictEnc !== raw) addEncodedWithDouble(strictEnc);
    } catch {
      /* ignore lone surrogates */
    }
  }
  return [...variants].sort((a, b) => b.length - a.length);
}

/** Scrubs a pre-expanded list of secret variants from a string (case-insensitive ONLY on needle `%xx`/`%25xx` hex). */
export function redactExpandedSecretsInString(text: string, variants: readonly string[]): string {
  if (!text || variants.length === 0) return text;
  let out = text;
  for (const v of variants) {
    if (!v) continue;
    if (v.includes('%')) {
      if (out.includes('%')) {
        out = out.replace(compilePctInsensitiveMatcher(v), REDACTED_MARKER);
      }
    } else if (out.includes(v)) {
      out = out.split(v).join(REDACTED_MARKER);
    }
  }
  return out;
}

/** Deeply scrubs a pre-expanded list of secret variants from any JSON-like value (prototype-pollution safe). */
export function redactExpandedSecretsInValue(
  val: unknown,
  variants: readonly string[],
  depth = 0,
  maxDepth = 12,
): unknown {
  if (variants.length === 0 || val === null || val === undefined) return val;
  if (typeof val === 'string') return redactExpandedSecretsInString(val, variants);
  if (typeof val !== 'object') return val;
  if (depth >= maxDepth) return '[REDACTED_DEPTH_LIMIT]';
  if (Array.isArray(val)) {
    return val.map((el) => redactExpandedSecretsInValue(el, variants, depth + 1, maxDepth));
  }
  const src = val as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(src)) {
    if (FORBIDDEN_PROTO_KEYS.has(k)) continue;
    const safeKey = redactExpandedSecretsInString(k, variants);
    if (FORBIDDEN_PROTO_KEYS.has(safeKey)) continue;
    out[safeKey] = redactExpandedSecretsInValue(src[k], variants, depth + 1, maxDepth);
  }
  return out;
}

/** Scrubs raw, URI-encoded, RFC 3986 strict, `+`-space, and double-encoded secret variants from `text`. */
export function redactSecretsInString(
  text: string,
  secrets?: Iterable<string> | Record<string, string>,
  opts?: RedactOptions,
): string {
  if (!text || !secrets) return text;
  const variants = expandSecretVariants(secrets, opts?.minLength ?? 4);
  return redactExpandedSecretsInString(text, variants);
}

/** Deeply scrubs secret variants from any JSON-like value (`string`, `Array`, plain `Record`). */
export function redactSecretsInValue(
  val: unknown,
  secrets?: Iterable<string> | Record<string, string>,
  opts?: RedactOptions,
): unknown {
  if (!secrets || val === null || val === undefined) return val;
  const variants = expandSecretVariants(secrets, opts?.minLength ?? 4);
  return redactExpandedSecretsInValue(val, variants, 0, opts?.maxDepth ?? 12);
}
