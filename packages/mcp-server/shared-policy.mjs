import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const cdpCorePkg = require('@cyclade/cdp-core');

export function readUtf8StripBom(filePath) {
  const s = fs.readFileSync(filePath, 'utf8');
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function isTruthyEnv(val) {
  return /^(?:1|true|yes|on)$/i.test(String(val ?? '').trim());
}

export function parsePrivateOriginsList(raw) {
  if (Array.isArray(raw)) {
    const out = raw.map((s) => String(s || '').trim()).filter(Boolean);
    return out.length > 0 ? out : undefined;
  }
  const str = String(raw || '').trim();
  if (!str) return undefined;
  const out = str.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  return out.length > 0 ? out : undefined;
}

/**
 * Strict loopback URL check (uses `@cyclade/cdp-core` `isLoopbackHostName` when available):
 * matches `localhost`, `*.localhost`, `127.0.0.0/8`, `::1` — NEVER `0.0.0.0`.
 */
export function isLoopbackUrl(urlStr) {
  try {
    const h = new URL(String(urlStr || '')).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (typeof cdpCorePkg.isLoopbackHostName === 'function') {
      return cdpCorePkg.isLoopbackHostName(h);
    }
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h);
  } catch {
    return false;
  }
}

/** Loopback-like URL check for user-facing SSRF hints (includes `0.0.0.0`). */
export function isLoopbackLikeUrl(urlStr) {
  try {
    const h = new URL(String(urlStr || '')).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return h === '0.0.0.0' || isLoopbackUrl(urlStr);
  } catch {
    return false;
  }
}

const STRICT_PRIVATE_OR_LOOPBACK_IPV4_RE =
  /^(?:127\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|10\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|192\.168\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)|172\.(?:1[6-9]|2\d|3[01])\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d))$/;

const LINK_LOCAL_OR_IMDS_HOST_RE =
  /^(?:169\.254\.\d{1,3}\.\d{1,3}|100\.100\.100\.200|fe[89ab][0-9a-f]:|fd00:ec2:|metadata\.google\.internal$|metadata$|instance-data$)/i;

const CGNAT_IPV4_RE = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;

/** Private, intranet, or loopback host check used to restrict `--ignore-https-errors` hints to non-public, non-IMDS targets. */
export function isPrivateOrIntranetUrl(urlStr) {
  try {
    const h = new URL(String(urlStr || '')).hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!h) return false;
    // Never suggest TLS bypass for Tier-0 IMDS, link-local, or CGNAT addresses.
    if (
      LINK_LOCAL_OR_IMDS_HOST_RE.test(h) ||
      CGNAT_IPV4_RE.test(h) ||
      (typeof cdpCorePkg.isCloudMetadataHost === 'function' && cdpCorePkg.isCloudMetadataHost(h)) ||
      (typeof cdpCorePkg.isCloudMetadataIp === 'function' && cdpCorePkg.isCloudMetadataIp(h))
    ) {
      return false;
    }
    if (typeof cdpCorePkg.isLoopbackHostName === 'function' && cdpCorePkg.isLoopbackHostName(h)) return true;
    if (typeof cdpCorePkg.isIntranetHost === 'function' && cdpCorePkg.isIntranetHost(h)) return true;
    if (typeof cdpCorePkg.isPrivateHost === 'function') {
      return cdpCorePkg.isPrivateHost(h);
    }
    return (
      h === 'localhost' ||
      h.endsWith('.localhost') ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.endsWith('.corp') ||
      !h.includes('.') ||
      STRICT_PRIVATE_OR_LOOPBACK_IPV4_RE.test(h)
    );
  } catch {
    return false;
  }
}

/**
 * Formats a security-appropriate TLS diagnostic hint.
 * Only suggests `--ignore-https-errors` for untrusted/self-signed CA errors on private/intranet/loopback hosts;
 * NEVER recommends bypassing TLS on public hosts, IMDS/link-local, or expired/revoked/wrong-domain certificates.
 */
export function formatTlsErrorHint(errMsg, targetUrl = '', opts = {}) {
  const text = String(errMsg || '');
  const isSelfSignedOrCa =
    /ERR_CERT_AUTHORITY_INVALID|DEPTH_ZERO_SELF_SIGNED|SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED/i.test(text);
  const isExpired = /ERR_CERT_DATE_INVALID|CERT_HAS_EXPIRED|CERTIFICATE_EXPIRED/i.test(text);
  const isNameMismatch = /ERR_CERT_COMMON_NAME_INVALID|HOSTNAME_MISMATCH|ERR_CERT_INVALID/i.test(text);
  const isRevoked = /ERR_CERT_REVOKED|CERT_REVOKED/i.test(text);
  const isAnyTls = isSelfSignedOrCa || isExpired || isNameMismatch || isRevoked || /ERR_CERT_|ERR_SSL_|certificate/i.test(text);
  if (!isAnyTls) return '';

  // Always prefer the actual failed destination URL reported in `Navigation to "..." failed` over any caller fallback.
  const extractedUrl = /Navigation to "([^"]+)" failed/i.exec(text)?.[1] || targetUrl || '';
  if (!opts.ignoreHTTPSErrors && isSelfSignedOrCa && !isExpired && !isNameMismatch && !isRevoked && isPrivateOrIntranetUrl(extractedUrl)) {
    return opts.mcp
      ? 'Hint: untrusted/self-signed private or intranet TLS certificate — start the host MCP server with --ignore-https-errors if you trust this internal host.'
      : 'Hint: untrusted/self-signed private or intranet TLS certificate — pass --ignore-https-errors (or set CYCLADE_IGNORE_HTTPS_ERRORS=1) if you trust this internal host.';
  }
  if (isExpired) {
    return 'TLS certificate has expired or is not yet valid; connection refused for security.';
  }
  if (isNameMismatch) {
    return 'TLS certificate does not match the requested hostname; connection refused for security.';
  }
  if (isRevoked) {
    return 'TLS certificate has been revoked; connection refused for security.';
  }
  return 'TLS certificate verification failed; connection refused for security.';
}

/** High-precision secret key matcher for `network` JSON/URLs and `console` logs (never touches `country_code`, `state`, `sort_key`, `token_count`). */
export const SENSITIVE_SECRET_KEY_RE =
  /^(?:access_?token|id_?token|refresh_?token|api_?key|apikey|client_?secret|secret|password|passwd|jwt|session_?id|x-api-key|x_api_key|auth_?token)$/i;

const INLINE_SECRET_KV_RE =
  /(^|[?&;\s,"'{])(access_?token|id_?token|refresh_?token|api_?key|apikey|client_?secret|secret|password|passwd|jwt|session_?id|x-api-key|x_api_key|auth_?token)(["']?\s*[:=]\s*)(?:"([^"\r\n]{1,512})"|'([^'\r\n]{1,512})'|([^\s&;,}"'\r\n]{1,512}))/gi;

const BEARER_TOKEN_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PROVIDER_SECRET_RE =
  /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g;

/** Redacts high-precision credential patterns (`Bearer`, 3-part JWT, `sk-`/`ghp_`/`AKIA`, and explicit secret key=value / JSON pairs) without touching benign fields. */
export function redactSensitiveString(raw) {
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

/** Redacts secret query/hash parameters and embedded credential tokens in a URL string. */
export function redactSensitiveUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
  let candidate = rawUrl;
  try {
    const u = new URL(rawUrl);
    let mutated = false;
    for (const key of [...u.searchParams.keys()]) {
      if (SENSITIVE_SECRET_KEY_RE.test(key)) {
        u.searchParams.set(key, '[REDACTED]');
        mutated = true;
      }
    }
    if (u.hash && u.hash.length > 1 && u.hash.includes('=')) {
      const hashBody = u.hash.slice(1);
      const scrubbedHash = redactSensitiveString(hashBody);
      if (scrubbedHash !== hashBody) {
        u.hash = `#${scrubbedHash}`;
        mutated = true;
      }
    }
    if (mutated) candidate = u.toString();
  } catch {
    /* relative or non-URL string: fall through to string redactor */
  }
  return redactSensitiveString(candidate);
}

/** Recursively redacts secret keys (even opaque values) and embedded secret strings in JSON payloads. */
export function redactSensitiveJson(value, seen = new WeakSet(), depth = 0) {
  if (typeof value === 'string') return redactSensitiveString(value);
  if (!value || typeof value !== 'object') return value;
  if (depth > 32) return '[TRUNCATED_DEPTH]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveJson(item, seen, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (
      SENSITIVE_SECRET_KEY_RE.test(k) &&
      ((typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v)))
    ) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = redactSensitiveJson(v, seen, depth + 1);
    }
  }
  return out;
}

export function formatMcpSsrfGuidance(errMsg) {
  const m = String(errMsg || '');
  if (/metadata|imds|169\.254|fe80:|fd00:ec2|100\.100\.100\.200|instance-data|debugger port|9222|9229|pivot/i.test(m)) {
    return 'This destination is permanently blocked by Cyclade Zero-Trust SSRF policy (cloud IMDS, debugger ports, and public-to-private pivots cannot be bypassed).';
  }
  if (/loopback|localhost|127\.|::1/i.test(m)) {
    return 'Loopback URLs are blocked by default; start the host MCP server with --allow-localhost for local development.';
  }
  return 'Private/intranet URLs are blocked by default; start the host MCP server with --allow-private-origins "<origin|*.domain|cidr>" (recommended) or --allow-private-network.';
}

export function printSsrfAndTlsHints(msg, url, opts = {}) {
  const text = String(msg || '');
  const tlsHint = formatTlsErrorHint(text, url, { ignoreHTTPSErrors: opts.ignoreHTTPSErrors, mcp: false });
  if (tlsHint) {
    console.error(tlsHint);
    return;
  }
  if (!/ssrf|loopback|private|intranet|blocked|origin|rfc1918|dns resolved/i.test(text)) return;
  if (/metadata|imds|169\.254|fe80:|fd00:ec2|100\.100\.100\.200|instance-data|debugger port|9222|9229|pivot/i.test(text)) {
    console.error('Hint: cloud metadata (IMDS), local debugger ports (9222/9229), and public-to-private pivots are permanently blocked by Zero-Trust policy.');
    return;
  }
  if (!opts.allowLocalhost && (isLoopbackLikeUrl(url) || /loopback|localhost|127\.|::1/i.test(text))) {
    console.error(`Hint: loopback URLs are blocked by default — pass --allow-localhost to ${opts.actionLabel || 'access'} localhost.`);
    return;
  }
  if (!opts.allowPrivateNetwork) {
    console.error('Hint: private/intranet URLs are blocked by default — pass --allow-private-origins "<origin|*.domain|cidr>" (recommended) or --allow-private-network.');
  }
}

export function parseAndValidateEd25519PublicKey(pemText, sourceLabel) {
  if (!pemText || !pemText.trim()) {
    throw new Error(`--trusted-webmcp-keys file is empty (${sourceLabel}; expected Ed25519 SPKI PEM public key).`);
  }
  let keyObj;
  try {
    keyObj = crypto.createPublicKey(pemText);
  } catch {
    throw new Error(`--trusted-webmcp-keys invalid PEM public key (${sourceLabel}; expected Ed25519 SPKI PEM, e.g. cyclade-ed25519.pub).`);
  }
  if (keyObj.asymmetricKeyType !== 'ed25519') {
    throw new Error(`--trusted-webmcp-keys unsupported key type "${keyObj.asymmetricKeyType || 'unknown'}" (${sourceLabel}; expected Ed25519).`);
  }
  return pemText;
}

export function loadTrustedPublicKeysFromSpec(spec, opts = {}) {
  const raw = String(spec || '').trim();
  if (!raw) return undefined;
  if (raw.startsWith('-----BEGIN')) {
    throw new Error('--trusted-webmcp-keys expects file or directory paths (e.g. ./keys/cyclade-ed25519.pub), not inline PEM strings.');
  }
  const anonymize = Boolean(opts.anonymizeLabels);
  const keys = [];
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const entryLabel = anonymize ? `entry #${i + 1}` : `"${part}"`;
    if (!fs.existsSync(part)) {
      throw new Error(`--trusted-webmcp-keys path not found (${entryLabel}).`);
    }
    const st = fs.statSync(part);
    if (st.isDirectory()) {
      let fIdx = 0;
      for (const f of fs.readdirSync(part).sort()) {
        if (!f.endsWith('.pem') && !f.endsWith('.pub')) continue;
        fIdx += 1;
        const fp = path.join(part, f);
        const label = anonymize ? `${entryLabel} file #${fIdx}` : `"${fp}"`;
        keys.push(parseAndValidateEd25519PublicKey(readUtf8StripBom(fp), label));
      }
    } else {
      keys.push(parseAndValidateEd25519PublicKey(readUtf8StripBom(part), entryLabel));
    }
  }
  if (keys.length === 0) {
    throw new Error('--trusted-webmcp-keys contained no .pem/.pub files.');
  }
  return keys;
}

export function buildCompactStepsPreview(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.map((st) => {
    if (st.kind === 'act') {
      const opt = st.optional ? ' [optional]' : '';
      const target = st.anchor?.label ? ` "${st.anchor.label}"` : '';
      const val = st.value !== undefined ? ` = ${JSON.stringify(st.value)}` : '';
      return `${st.id}: ${st.action}${target}${val}${opt}`;
    }
    if (st.kind === 'fill_form') {
      const flds = (st.fields || []).map((f) => `${f.anchor?.label || 'field'}=${JSON.stringify(f.value)}`).join(', ');
      return `${st.id}: fill_form(${flds})${st.submit ? ' + submit' : ''}`;
    }
    if (st.kind === 'extract') {
      return `${st.id}: extract(${Object.keys(st.fields || {}).join(', ')})`;
    }
    if (st.kind === 'dismiss_obstacles') {
      return `${st.id}: dismiss_obstacles(${st.prefer || 'reject'})`;
    }
    if (st.kind === 'wait') {
      return `${st.id}: wait(${st.ms}ms)`;
    }
    return `${st.id || '?'}: ${st.kind || 'step'}`;
  });
}
