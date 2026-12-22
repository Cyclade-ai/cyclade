/**
 * `.webmcp` v1 — SHA-256 canonical integrity & Ed25519 publisher/overlay cryptography.
 */

import * as crypto from 'node:crypto';
import type { WebMcpDocument, WebMcpPatchOverlay } from './schema-types';

function stableStringify(val: unknown): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map((v) => stableStringify(v)).join(',') + ']';
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

function normalizePemInput(pem: string): string {
  return typeof pem === 'string' && pem.charCodeAt(0) === 0xfeff ? pem.slice(1) : pem;
}

export function computeWebMcpIntegrity(doc: WebMcpDocument): string {
  const clone = { ...doc } as Record<string, unknown>;
  delete clone.integrity;
  delete clone.signature;
  const canonical = stableStringify(clone);
  return 'sha256:' + crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** Génère une paire de clés Ed25519 (PEM) pour signer et publier des `.webmcp` (0 dépendance). */
export function generateWebMcpKeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/** Signe cryptographiquement (Ed25519 + SHA-256) un document `.webmcp` avant publication dans un registre/marketplace. */
export function signWebMcpDocument<T extends WebMcpDocument>(
  doc: T,
  privateKeyPem: string,
  meta?: string | { publisher?: string; keyId?: string },
): T {
  const normMeta = typeof meta === 'string' ? { publisher: meta } : meta;
  const integrity = computeWebMcpIntegrity(doc);
  const signedAt = new Date().toISOString();
  const payload = stableStringify({
    id: doc.id,
    version: doc.version,
    integrity,
    publisher: normMeta?.publisher ?? '',
    keyId: normMeta?.keyId ?? '',
    signedAt,
  });
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), normalizePemInput(privateKeyPem)).toString('base64');
  return {
    ...doc,
    integrity,
    signature: {
      alg: 'Ed25519',
      ...(normMeta?.publisher ? { publisher: normMeta.publisher } : {}),
      ...(normMeta?.keyId ? { keyId: normMeta.keyId } : {}),
      signedAt,
      sig,
    },
  };
}

/** Vérifie l'intégrité SHA-256 ET la signature éditeur Ed25519 d'un document `.webmcp`. */
export function verifyWebMcpSignature(
  doc: WebMcpDocument,
  publicKeyPem: string,
): { valid: boolean; integrityOk: boolean; signatureOk: boolean; publisher?: string; reason?: string } {
  const expectedIntegrity = computeWebMcpIntegrity(doc);
  const integrityOk = doc.integrity === expectedIntegrity;
  if (!integrityOk) {
    return { valid: false, integrityOk: false, signatureOk: false, reason: 'integrity_mismatch' };
  }
  const s = doc.signature;
  if (!s || s.alg !== 'Ed25519' || !s.sig) {
    return { valid: false, integrityOk: true, signatureOk: false, reason: 'missing_signature' };
  }
  try {
    const payload = stableStringify({
      id: doc.id,
      version: doc.version,
      integrity: expectedIntegrity,
      publisher: s.publisher ?? '',
      keyId: s.keyId ?? '',
      signedAt: s.signedAt,
    });
    const ok = crypto.verify(
      null,
      Buffer.from(payload, 'utf8'),
      normalizePemInput(publicKeyPem),
      Buffer.from(s.sig, 'base64'),
    );
    return {
      valid: ok,
      integrityOk: true,
      signatureOk: ok,
      ...(s.publisher ? { publisher: s.publisher } : {}),
      ...(!ok ? { reason: 'invalid_signature' } : {}),
    };
  } catch (err) {
    return {
      valid: false,
      integrityOk: true,
      signatureOk: false,
      reason: err instanceof Error ? err.message : 'verify_error',
    };
  }
}

/** Signs a Vitesse 3 `.patch.json` overlay with Ed25519 so pinned-key hosts can safely accept audited overlays. */
export function signWebMcpPatchOverlay(
  overlay: WebMcpPatchOverlay,
  privateKeyPem: string,
  meta?: string | { publisher?: string; keyId?: string },
): WebMcpPatchOverlay {
  const normMeta = typeof meta === 'string' ? { publisher: meta } : meta;
  const signedAt = new Date().toISOString();
  const payload = stableStringify({
    targetId: overlay.targetId,
    targetIntegrity: overlay.targetIntegrity ?? '',
    anchorPatches: overlay.anchorPatches,
    publisher: normMeta?.publisher ?? '',
    keyId: normMeta?.keyId ?? '',
    signedAt,
  });
  const sig = crypto.sign(null, Buffer.from(payload, 'utf8'), normalizePemInput(privateKeyPem)).toString('base64');
  return {
    ...overlay,
    signature: {
      alg: 'Ed25519',
      ...(normMeta?.publisher ? { publisher: normMeta.publisher } : {}),
      ...(normMeta?.keyId ? { keyId: normMeta.keyId } : {}),
      signedAt,
      sig,
    },
  };
}

/** Verifies an Ed25519 signature on a Vitesse 3 `.patch.json` overlay. */
export function verifyWebMcpPatchOverlay(
  overlay: WebMcpPatchOverlay,
  publicKeyPem: string,
): { valid: boolean; publisher?: string; reason?: string } {
  const s = overlay?.signature;
  if (!s || s.alg !== 'Ed25519' || !s.sig) {
    return { valid: false, reason: 'missing_overlay_signature' };
  }
  try {
    const payload = stableStringify({
      targetId: overlay.targetId,
      targetIntegrity: overlay.targetIntegrity ?? '',
      anchorPatches: overlay.anchorPatches,
      publisher: s.publisher ?? '',
      keyId: s.keyId ?? '',
      signedAt: s.signedAt,
    });
    const ok = crypto.verify(
      null,
      Buffer.from(payload, 'utf8'),
      normalizePemInput(publicKeyPem),
      Buffer.from(s.sig, 'base64'),
    );
    return {
      valid: ok,
      ...(s.publisher ? { publisher: s.publisher } : {}),
      ...(!ok ? { reason: 'invalid_overlay_signature' } : {}),
    };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : 'verify_overlay_error' };
  }
}
