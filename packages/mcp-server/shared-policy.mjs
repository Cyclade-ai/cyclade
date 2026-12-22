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
  if (!opts.ignoreHTTPSErrors && /ERR_CERT_|CERT_AUTHORITY|SELF_SIGNED|certificate/i.test(text)) {
    console.error('Hint: self-signed corporate TLS certificate detected — pass --ignore-https-errors (or set CYCLADE_IGNORE_HTTPS_ERRORS=1) to trust it.');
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
