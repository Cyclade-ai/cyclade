/**
 * CYCLADE MODEL PULL — Download & cryptographic SHA-256 verification of `Cyclade-1` ONNX INT8
 * and the `potion101_32k` runtime vocabulary pack from Hugging Face (or compatible mirrors).
 *
 * Security invariants:
 *   - Fails CLOSED by default when no pinned/manifest SHA-256 digest is available (`--allow-unverified`
 *     required to explicitly opt out). Self-asserted HTTP ETag headers are checked for transport
 *     corruption but NEVER treated as cryptographic trust proof.
 *   - `HF_TOKEN` is ONLY sent over `https://` to official Hugging Face hosts (`huggingface.co`,
 *     `*.huggingface.co`, `*.hf.co`) — never over cleartext `http://` or arbitrary custom endpoints.
 *   - Strict relative-path traversal validation (`assertSafeRelPath`) blocks `\0`, leading/trailing `/`,
 *     and any `.` / `..` / empty segment.
 *   - Atomic `.tmp` writes with `chmod 0o644` before rename; corrupt temps are always unlinked.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const DEFAULT_HF_REPO = 'cyclade-ai/cyclade-1';
export const DEFAULT_HF_ENDPOINT = 'https://huggingface.co';
export const DEFAULT_HF_REVISION = 'v1.1.0';

export const DEFAULT_MODEL_ARTIFACTS = [
  { relPath: 'cyclade-1-int8.onnx', required: true },
  { relPath: 'icon_prototypes.json', required: false },
  { relPath: 'potion101_32k/potion101_vocab.json', required: true },
  { relPath: 'potion101_32k/potion101_32k.safetensors', required: false },
];

function safeChmodSync(filePath, mode) {
  if (process.platform === 'win32') return;
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    /* ignore non-POSIX filesystem permission errors */
  }
}

/** Rename with bounded retry on Windows Defender / AV `EPERM`/`EBUSY` transient file locks. */
async function renameRobust(srcPath, destPath) {
  const maxAttempts = process.platform === 'win32' ? 6 : 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      fs.renameSync(srcPath, destPath);
      return;
    } catch (err) {
      const code = err && typeof err === 'object' ? err.code : '';
      const transient = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (!transient || attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, 80 * attempt));
    }
  }
}

/** Compute hex SHA-256 digest of a local file via streaming (low memory). */
export async function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', resolve);
    stream.on('error', reject);
  });
  return hash.digest('hex');
}

const WINDOWS_RESERVED_SEGMENT_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

function trimSurroundingQuotes(str) {
  let start = 0;
  let end = str.length;
  while (start < end && str[start] === '"') start++;
  while (end > start && str[end - 1] === '"') end--;
  return str.slice(start, end);
}

/** Extract a 64-hex SHA-256 from explicit SHA-256 headers (ignoring opaque CDN/Xet ETags). */
export function extractSha256FromHeaders(headers) {
  if (!headers || typeof headers.get !== 'function') return null;
  for (const key of ['x-linked-etag', 'x-checksum-sha256']) {
    const raw = headers.get(key);
    if (!raw) continue;
    const withoutWeak = raw.startsWith('W/') || raw.startsWith('w/') ? raw.slice(2) : raw;
    const cleaned = trimSurroundingQuotes(withoutWeak.trim()).trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(cleaned)) return cleaned;
  }
  return null;
}

/** Only attach `HF_TOKEN` over HTTPS to official Hugging Face hosts (never cleartext or third-party mirrors). */
export function isTrustedHfTokenTarget(urlStr) {
  try {
    const u = new URL(urlStr);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname.toLowerCase();
    return h === 'huggingface.co' || h.endsWith('.huggingface.co') || h === 'hf.co' || h.endsWith('.hf.co');
  } catch {
    return false;
  }
}

/** Validate relative artifact path to prevent directory traversal, Windows drive/ADS injection, and reserved device names. */
export function assertSafeRelPath(relPath) {
  const raw = String(relPath || '');
  if (!raw || raw.includes('\0') || raw.includes(':')) {
    throw new Error(`Unsafe artifact relative path: "${relPath}"`);
  }
  const slashNorm = raw.replace(/\\/g, '/');
  if (slashNorm.startsWith('/') || slashNorm.endsWith('/')) {
    throw new Error(`Unsafe artifact relative path: "${relPath}"`);
  }
  const parts = slashNorm.split('/');
  if (
    parts.some(
      (seg) =>
        !seg ||
        seg === '.' ||
        seg === '..' ||
        seg.endsWith('.') ||
        seg.endsWith(' ') ||
        WINDOWS_RESERVED_SEGMENT_RE.test(seg),
    )
  ) {
    throw new Error(`Unsafe artifact relative path: "${relPath}"`);
  }
  const norm = path.posix.normalize(slashNorm);
  if (!norm || norm === '.' || norm === '..' || norm.startsWith('/') || norm.startsWith('../') || norm.includes('/../')) {
    throw new Error(`Unsafe artifact relative path: "${relPath}"`);
  }
  return norm;
}

function resolveContainedArtifactPath(baseDir, relPath) {
  const safeRel = assertSafeRelPath(relPath);
  const root = path.resolve(baseDir);
  const dest = path.resolve(root, safeRel);
  const rel = path.relative(root, dest);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Artifact path escapes destination directory: "${relPath}"`);
  }
  return dest;
}

export function buildArtifactUrl({ endpoint = DEFAULT_HF_ENDPOINT, repo = DEFAULT_HF_REPO, revision = DEFAULT_HF_REVISION, relPath }) {
  const safeRel = assertSafeRelPath(relPath);
  let base = endpoint;
  while (base.endsWith('/')) base = base.slice(0, -1);
  const encPath = safeRel.split('/').map(encodeURIComponent).join('/');
  return `${base}/${repo}/resolve/${encodeURIComponent(revision)}/${encPath}`;
}

/**
 * Download a single file atomically to `destPath` with fail-closed SHA-256 verification.
 * Requires `expectedSha256` unless `allowUnverified: true` is explicitly specified.
 */
export async function downloadAndVerifyFile(url, destPath, opts = {}) {
  const {
    expectedSha256 = '',
    token = '',
    force = false,
    allowUnverified = false,
    timeoutMs = 120_000,
  } = opts;
  const wantHash = expectedSha256 ? expectedSha256.trim().toLowerCase() : '';
  if (wantHash && !/^[0-9a-f]{64}$/.test(wantHash)) {
    throw new Error(`Invalid SHA-256 hex digest: "${expectedSha256}"`);
  }
  if (!wantHash && !allowUnverified) {
    throw new Error(
      `Refusing unverified download for ${path.basename(destPath)}: provide --manifest / --sha256, or pass --allow-unverified explicitly.`,
    );
  }

  if (!force && fs.existsSync(destPath)) {
    const localSha = await sha256File(destPath);
    if (!wantHash || localSha === wantHash) {
      return {
        status: 'cached',
        path: destPath,
        sha256: localSha,
        verified: Boolean(wantHash),
        verifiedBy: wantHash ? 'manifest_or_flag' : 'none',
        bytes: fs.statSync(destPath).size,
      };
    }
  }

  const headers = { 'user-agent': 'cyclade-cli/1.2' };
  if (token && isTrustedHfTokenTarget(url)) {
    headers.authorization = `Bearer ${token}`;
  }

  const resp = await fetch(url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (resp.status === 404) {
    return { status: 'not_found', path: destPath, url, httpStatus: 404 };
  }
  if (!resp.ok || !resp.body) {
    throw new Error(`HTTP ${resp.status} while downloading ${url}`);
  }

  const headerSha = extractSha256FromHeaders(resp.headers);

  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
  const hash = crypto.createHash('sha256');
  let bytes = 0;

  try {
    const nodeStream = Readable.fromWeb(resp.body);
    nodeStream.on('data', (chunk) => {
      bytes += chunk.length;
      hash.update(chunk);
    });
    await pipeline(nodeStream, fs.createWriteStream(tmpPath, { mode: 0o644 }));

    const actualSha = hash.digest('hex');
    if (wantHash && actualSha !== wantHash) {
      throw new Error(
        `SHA-256 mismatch for ${path.basename(destPath)}: expected ${wantHash}, got ${actualSha}`,
      );
    }
    if (!wantHash && headerSha && actualSha !== headerSha) {
      throw new Error(
        `Transport SHA-256 mismatch for ${path.basename(destPath)}: server header ${headerSha}, got ${actualSha}`,
      );
    }

    safeChmodSync(tmpPath, 0o644);
    await renameRobust(tmpPath, destPath);
    return {
      status: 'downloaded',
      path: destPath,
      url,
      sha256: actualSha,
      verified: Boolean(wantHash),
      verifiedBy: wantHash ? 'manifest_or_flag' : 'unverified',
      bytes,
    };
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch {}
    throw err;
  }
}

/**
 * Load an artifact manifest JSON (`{ files: [{ path, sha256, required? }] }`) from a local path or URL.
 */
async function loadArtifactManifest(manifestSource, token = '') {
  if (!manifestSource) return null;
  let raw;
  if (/^https?:\/\//i.test(manifestSource)) {
    const headers = { 'user-agent': 'cyclade-cli/1.2' };
    if (token && isTrustedHfTokenTarget(manifestSource)) {
      headers.authorization = `Bearer ${token}`;
    }
    const resp = await fetch(manifestSource, { headers, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
    if (resp.status === 404) return null;
    if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching manifest ${manifestSource}`);
    raw = await resp.json();
  } else {
    raw = JSON.parse(fs.readFileSync(manifestSource, 'utf8').replace(/^\uFEFF/, ''));
  }
  if (!raw || !Array.isArray(raw.files)) {
    throw new Error('Invalid manifest format: expected { files: [{ path, sha256?, required? }] }');
  }
  return {
    raw,
    files: raw.files.map((f) => ({
      relPath: assertSafeRelPath(f.path || f.relPath),
      sha256: f.sha256 ? String(f.sha256).trim().toLowerCase() : '',
      required: f.required !== false,
    })),
  };
}

/**
 * Verify local Cyclade-1 model artifacts (SHA-256 + file sizes, zero network).
 * Fails CLOSED unless expected SHA-256 digests are provided via `--manifest`, `--sha256`,
 * or a local `<modelsDir>/manifest.json`.
 */
export async function verifyLocalModels(modelsDir, opts = {}) {
  const dir = path.resolve(modelsDir);
  const expectedByRel = new Map();
  if (opts.sha256) expectedByRel.set('cyclade-1-int8.onnx', opts.sha256.trim().toLowerCase());

  const localManifestPath = path.join(dir, 'manifest.json');
  const manifestSource = opts.manifest || (fs.existsSync(localManifestPath) ? localManifestPath : '');
  const loadedManifest = manifestSource ? await loadArtifactManifest(manifestSource) : null;
  const targets = loadedManifest ? loadedManifest.files : DEFAULT_MODEL_ARTIFACTS;
  for (const item of targets) {
    if (item.sha256) expectedByRel.set(item.relPath, item.sha256);
  }

  if (expectedByRel.size === 0) {
    return {
      ok: false,
      modelsDir: dir,
      error: 'No SHA-256 manifest or --sha256 digest available to verify local artifacts (pass --manifest <file> or --sha256 <hex>).',
      files: [],
    };
  }

  const results = [];
  let ok = true;
  for (const item of targets) {
    const full = resolveContainedArtifactPath(dir, item.relPath);
    if (!fs.existsSync(full)) {
      if (item.required) ok = false;
      results.push({ relPath: item.relPath, present: false, required: item.required, verified: false });
      continue;
    }
    const actualSha = await sha256File(full);
    const wantSha = expectedByRel.get(item.relPath) || '';
    if (item.required && !wantSha) {
      ok = false;
    }
    const match = Boolean(wantSha) && actualSha === wantSha;
    if (wantSha && !match) ok = false;
    results.push({
      relPath: item.relPath,
      present: true,
      required: item.required,
      bytes: fs.statSync(full).size,
      sha256: actualSha,
      expectedSha256: wantSha || undefined,
      verified: match,
      mismatch: Boolean(wantSha && !match),
    });
  }
  return { ok, modelsDir: dir, manifestUsed: manifestSource || undefined, files: results };
}

/** Returns the versioned model directory (`<baseModelsDir>/<revision>`, e.g. `~/.cyclade/models/v1.1.0`). */
export function defaultVersionedModelsDir(baseModelsDir, revision = DEFAULT_HF_REVISION) {
  const safeRev = assertSafeRelPath(revision);
  if (safeRev.includes('/')) {
    throw new Error(`Unsafe model revision segment: "${revision}"`);
  }
  return path.resolve(baseModelsDir, safeRev);
}

/**
 * Resolves the active local models directory with read-only legacy fallback:
 * checks `<baseModelsDir>/<revision>` first; if absent, checks legacy `<baseModelsDir>`
 * read-only for 100% backward compatibility with existing verified v1.2.1 installs.
 * Fresh pulls/repairs still target the versioned directory.
 */
export async function resolveModelsDirWithLegacyFallback(baseModelsDir, opts = {}) {
  const revision = opts.revision || DEFAULT_HF_REVISION;
  const legacyDir = path.resolve(baseModelsDir);
  const versionedDir = defaultVersionedModelsDir(legacyDir, revision);
  const versionedCheck = await verifyLocalModels(versionedDir, opts);
  if (versionedCheck.ok) {
    return { dir: versionedDir, check: versionedCheck, legacyFallback: false };
  }
  const hasAnyVersioned = versionedCheck.files.some((f) => f.present);
  if (!hasAnyVersioned) {
    const legacyCheck = await verifyLocalModels(legacyDir, opts);
    if (legacyCheck.ok) {
      return { dir: legacyDir, check: legacyCheck, legacyFallback: true };
    }
    const hasLegacyMismatch = legacyCheck.files.some((f) => f.mismatch);
    if (hasLegacyMismatch) {
      return { dir: versionedDir, check: versionedCheck, legacyFallback: false, legacyCheck };
    }
  }
  return { dir: versionedDir, check: versionedCheck, legacyFallback: false };
}

/**
 * Build a deterministic Hugging Face release bundle manifest (`manifest.json`)
 * with exact SHA-256 digests and byte sizes for all present artifacts in `modelsDir`.
 */
export async function buildModelManifest(modelsDir, opts = {}) {
  const dir = path.resolve(modelsDir);
  const files = [];
  for (const item of DEFAULT_MODEL_ARTIFACTS) {
    const full = resolveContainedArtifactPath(dir, item.relPath);
    if (!fs.existsSync(full)) {
      if (item.required) {
        throw new Error(`Required model artifact missing for manifest: ${full}`);
      }
      continue;
    }
    const sha256 = await sha256File(full);
    const bytes = fs.statSync(full).size;
    files.push({
      path: item.relPath,
      sha256,
      bytes,
      required: item.required,
    });
  }
  const manifest = {
    schemaVersion: 'cyclade-model-manifest-v1',
    model: opts.model || 'cyclade-1',
    license: 'Apache-2.0',
    tokenizerLicense: 'MIT (minishlab/potion-multilingual-128M)',
    generatedAt: new Date().toISOString(),
    files,
  };
  if (opts.outPath) {
    const out = path.resolve(opts.outPath);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', mode: 0o644 });
    safeChmodSync(out, 0o644);
  }
  return manifest;
}

/**
 * Pull Cyclade-1 ONNX weights + Potion-101 runtime pack into `modelsDir`.
 * Fails closed unless a manifest or `--sha256` is available, or `allowUnverified: true` is passed.
 */
export async function pullCycladeModels(opts = {}) {
  const endpoint = opts.endpoint || process.env.CYCLADE_HF_ENDPOINT || DEFAULT_HF_ENDPOINT;
  const repo = opts.repo || process.env.CYCLADE_HF_REPO || DEFAULT_HF_REPO;
  const revision = opts.revision || process.env.CYCLADE_HF_REVISION || DEFAULT_HF_REVISION;
  const token = opts.token || process.env.HF_TOKEN || process.env.HUGGING_FACE_HUB_TOKEN || '';
  const modelsDir = path.resolve(opts.dest);
  const force = Boolean(opts.force);
  const dryRun = Boolean(opts.dryRun);
  const allowUnverified = Boolean(opts.allowUnverified);

  let loadedManifest = null;
  if (opts.manifest) {
    loadedManifest = await loadArtifactManifest(opts.manifest, token);
    if (!loadedManifest) throw new Error(`Manifest not found: ${opts.manifest}`);
  } else if (!dryRun) {
    if (!opts.sha256 && !allowUnverified) {
      throw new Error(
        'Refusing unverified model download: no pinned --manifest or --sha256 provided. Supply --manifest <file>, --sha256 <hex>, or explicitly opt in with --allow-unverified.',
      );
    }
    if (allowUnverified) {
      const manifestUrl = buildArtifactUrl({ endpoint, repo, revision, relPath: 'manifest.json' });
      try {
        loadedManifest = await loadArtifactManifest(manifestUrl, token);
      } catch {
        loadedManifest = null;
      }
    }
  }

  let artifacts;
  if (loadedManifest) {
    artifacts = loadedManifest.files.map((f) => ({ ...f }));
    if (opts.sha256) {
      for (const a of artifacts) {
        if (a.relPath === 'cyclade-1-int8.onnx') a.sha256 = opts.sha256.trim().toLowerCase();
      }
    }
  } else {
    artifacts = DEFAULT_MODEL_ARTIFACTS.map((a) => ({
      ...a,
      sha256: a.relPath === 'cyclade-1-int8.onnx' && opts.sha256 ? opts.sha256.trim().toLowerCase() : '',
    }));
  }

  const plan = artifacts.map((a) => ({
    ...a,
    url: buildArtifactUrl({ endpoint, repo, revision, relPath: a.relPath }),
    destPath: resolveContainedArtifactPath(modelsDir, a.relPath),
  }));

  if (dryRun) {
    return { ok: true, dryRun: true, endpoint, repo, revision, modelsDir, files: plan };
  }

  const results = [];
  for (const item of plan) {
    const res = await downloadAndVerifyFile(item.url, item.destPath, {
      expectedSha256: item.sha256,
      token,
      force,
      allowUnverified,
    });
    if (res.status === 'not_found' && item.required) {
      throw new Error(`Required model artifact missing on remote (HTTP 404): ${item.url}`);
    }
    results.push({ relPath: item.relPath, required: item.required, ...res });
  }

  // Register 1 authentic download on Hugging Face Hub (`https://huggingface.co/docs/hub/models-download-stats`)
  // by sending a single best-effort HEAD request to `config.json` ONLY when at least one artifact was freshly downloaded
  // (never on cached no-op runs or --dry-run, and never failing pulls against mirrors that do not host config.json).
  const downloadedAny = results.some((r) => r.status === 'downloaded');
  const alreadyFetchedConfig = results.some((r) => r.relPath === 'config.json' && r.status === 'downloaded');
  if (downloadedAny && !alreadyFetchedConfig) {
    try {
      const configUrl = buildArtifactUrl({ endpoint, repo, revision, relPath: 'config.json' });
      const headHeaders = { 'user-agent': 'cyclade-cli/1.2' };
      if (token && isTrustedHfTokenTarget(configUrl)) {
        headHeaders.authorization = `Bearer ${token}`;
      }
      await fetch(configUrl, {
        method: 'HEAD',
        headers: headHeaders,
        redirect: 'follow',
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      /* best-effort stats ping only; never block model pull */
    }
  }

  // Persist verified manifest locally so `cyclade pull --verify` works offline without re-passing --manifest.
  // Skip rewriting when all files were already cached and manifest.json is already identical (supports read-only CYCLADE_HOME mounts).
  if (loadedManifest?.raw) {
    const cachedManifest = path.join(modelsDir, 'manifest.json');
    const serialized = JSON.stringify(loadedManifest.raw, null, 2) + '\n';
    const allCached = results.every((r) => r.status === 'cached');
    let alreadyIdentical = false;
    if (allCached && fs.existsSync(cachedManifest)) {
      try {
        alreadyIdentical = fs.readFileSync(cachedManifest, 'utf8') === serialized;
      } catch {
        alreadyIdentical = false;
      }
    }
    if (!alreadyIdentical) {
      fs.mkdirSync(modelsDir, { recursive: true });
      fs.writeFileSync(cachedManifest, serialized, { encoding: 'utf8', mode: 0o644 });
      safeChmodSync(cachedManifest, 0o644);
    }
  }

  return { ok: true, dryRun: false, endpoint, repo, revision, modelsDir, files: results };
}
