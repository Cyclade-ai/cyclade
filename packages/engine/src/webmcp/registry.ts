/**
 * `.webmcp` v1 — Persistent local registry (`~/.cyclade/webmcp/`) & Vitesse 3 patch overlays.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { computeWebMcpIntegrity, signWebMcpPatchOverlay } from './schema-crypto';
import {
  FORBIDDEN_KEYS,
  SAFE_PATCH_KEY_RE,
  canonicalMcpToolName,
  isUrlConfinedToOrigins,
  isValidSiteId,
} from './schema-regex';
import {
  WEBMCP_SCHEMA_URL,
  type RegisteredWebMcpTool,
  type SemanticAnchor,
  type WebMcpFlowDocument,
  type WebMcpPatchOverlay,
  type WebMcpSiteDocument,
} from './schema-types';
import {
  constrainAnchorPatch,
  scanZeroTrustValue,
  validateAnchorFields,
  validateWebMcpDocument,
  validateWebMcpPatchOverlay,
  webMcpPatchTarget,
} from './schema-validate';

function stripUtf8Bom(raw: string): string {
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
}

function readJsonFileUtf8<T = unknown>(filePath: string): T {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(stripUtf8Bom(raw)) as T;
}

function assertPathInsideDir(baseDir: string, targetPath: string, label: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refused to access ${label} outside "${resolvedBase}" (path traversal blocked)`);
  }
  try {
    const lst = fs.lstatSync(resolvedTarget);
    if (lst.isSymbolicLink()) {
      const realBase = fs.realpathSync(resolvedBase);
      const realTarget = fs.realpathSync(resolvedTarget);
      const realRel = path.relative(realBase, realTarget);
      if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        throw new Error(`Refused to follow symlink ${label} escaping "${resolvedBase}" (symlink traversal blocked)`);
      }
    }
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ENOENT') throw err;
  }
  return resolvedTarget;
}

function isSymlinkEntrySafeFile(baseDir: string, fp: string): { ok: boolean; skip?: boolean; error?: string } {
  let lst: fs.Stats;
  try {
    lst = fs.lstatSync(fp);
  } catch {
    return { ok: false, skip: true };
  }
  if (lst.isSymbolicLink()) {
    try {
      const realBase = fs.realpathSync(baseDir);
      const realFp = fs.realpathSync(fp);
      const rel = path.relative(realBase, realFp);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        return {
          ok: false,
          error: `Refused to load symlink "${path.basename(fp)}" escaping "${baseDir}" (symlink traversal blocked)`,
        };
      }
      if (!fs.statSync(realFp).isFile()) return { ok: false, skip: true };
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: `Refused to load broken or unreadable symlink "${path.basename(fp)}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  if (!lst.isFile()) return { ok: false, skip: true };
  return { ok: true };
}

function sleepSyncMs(ms: number): void {
  try {
    const arr = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(arr, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* bounded fallback */
    }
  }
}

function isWinLockErr(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
}

function assertNotSymlink(filePath: string): void {
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      throw new Error(`Refused to write through symlink "${filePath}" (symlink protection)`);
    }
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ENOENT') throw err;
  }
}

function writeFileAtomicRobust(filePath: string, content: string): void {
  assertNotSymlink(filePath);
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const maxAttempts = process.platform === 'win32' ? 8 : 3;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        assertNotSymlink(filePath);
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        if (!isWinLockErr(err) || attempt === maxAttempts - 1) break;
        sleepSyncMs(35 * (attempt + 1));
      }
    }
    // Windows fallback when antivirus/indexer briefly blocks atomic rename over existing target (refuses symlinks!)
    if (lastErr && isWinLockErr(lastErr)) {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          assertNotSymlink(filePath);
          fs.writeFileSync(filePath, content, 'utf8');
          return;
        } catch (err) {
          lastErr = err;
          if (!isWinLockErr(err) || attempt === 3) break;
          sleepSyncMs(40 * (attempt + 1));
        }
      }
    }
    if (lastErr) throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      /* ignore temp cleanup errors */
    }
  }
}

function unlinkRobust(filePath: string): void {
  const maxAttempts = process.platform === 'win32' ? 8 : 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      return;
    } catch (err) {
      if (!isWinLockErr(err) || attempt === maxAttempts - 1) throw err;
      sleepSyncMs(35 * (attempt + 1));
    }
  }
}

export function defaultCycladeHomeDir(): string {
  return process.env.CYCLADE_HOME
    ? path.resolve(process.env.CYCLADE_HOME)
    : path.join(os.homedir(), '.cyclade');
}

export class WebMcpRegistry {
  readonly webmcpDir: string;
  readonly overlaysDir: string;
  private readonly allowUnsigned: boolean;
  private readonly trustedPublicKeys?: string[];
  private readonly sites = new Map<string, { filePath: string; doc: WebMcpSiteDocument }>();
  private readonly flows = new Map<string, { filePath: string; doc: WebMcpFlowDocument }>();
  private readonly patches = new Map<string, WebMcpPatchOverlay>();

  constructor(opts?: {
    webmcpDir?: string;
    overlaysDir?: string;
    /** Explicit opt-in to load `.webmcp` files without a SHA-256 `integrity` hash (default `false` — fail closed). */
    allowUnsigned?: boolean;
    /** Optional list of trusted Ed25519 publisher public keys (PEM) required on loaded `.webmcp` files. */
    trustedPublicKeys?: string[];
  }) {
    const home = defaultCycladeHomeDir();
    this.webmcpDir = opts?.webmcpDir ? path.resolve(opts.webmcpDir) : path.join(home, 'webmcp');
    this.overlaysDir = opts?.overlaysDir ? path.resolve(opts.overlaysDir) : path.join(home, 'overlays');
    this.allowUnsigned = Boolean(opts?.allowUnsigned);
    this.trustedPublicKeys = opts?.trustedPublicKeys;
  }

  ensureDirs(): void {
    fs.mkdirSync(this.webmcpDir, { recursive: true });
    fs.mkdirSync(this.overlaysDir, { recursive: true });
  }

  /** Reloads all valid `.webmcp` documents (fail-closed SHA-256 integrity + duplicate ID check) and Vitesse 3 overlays from disk. */
  reload(opts?: {
    allowUnsigned?: boolean;
    trustedPublicKeys?: string[];
  }): { loadedSites: number; loadedTools: number; loadedFlows: number; errors: Array<{ file: string; errors: string[] }> } {
    this.sites.clear();
    this.flows.clear();
    this.patches.clear();
    const errors: Array<{ file: string; errors: string[] }> = [];
    const allowUnsigned = opts?.allowUnsigned ?? this.allowUnsigned;
    const trustedPublicKeys = opts?.trustedPublicKeys ?? this.trustedPublicKeys;

    if (fs.existsSync(this.webmcpDir)) {
      for (const entry of fs.readdirSync(this.webmcpDir).sort()) {
        if (!entry.endsWith('.webmcp') && !entry.endsWith('.webmcp.json')) continue;
        const fp = path.join(this.webmcpDir, entry);
        const safeCheck = isSymlinkEntrySafeFile(this.webmcpDir, fp);
        if (!safeCheck.ok) {
          if (safeCheck.error) errors.push({ file: fp, errors: [safeCheck.error] });
          continue;
        }
        try {
          const parsed = readJsonFileUtf8<Record<string, unknown>>(fp);
          const check = validateWebMcpDocument(parsed, {
            requireIntegrity: !allowUnsigned,
            ...(trustedPublicKeys?.length ? { trustedPublicKeys } : {}),
          });
          if (!check.valid) {
            errors.push({ file: fp, errors: check.errors });
            continue;
          }
          if (parsed.kind === 'site') {
            const siteDoc = parsed as unknown as WebMcpSiteDocument;
            const existing = this.sites.get(siteDoc.id);
            if (existing) {
              errors.push({
                file: fp,
                errors: [`Duplicate site id "${siteDoc.id}" (already loaded from ${path.basename(existing.filePath)})`],
              });
              continue;
            }
            this.sites.set(siteDoc.id, { filePath: fp, doc: siteDoc });
          } else if (parsed.kind === 'flow') {
            const flowDoc = parsed as unknown as WebMcpFlowDocument;
            const existingFlow = this.flows.get(flowDoc.id);
            if (existingFlow) {
              errors.push({
                file: fp,
                errors: [`Duplicate flow id "${flowDoc.id}" (already loaded from ${path.basename(existingFlow.filePath)})`],
              });
              continue;
            }
            this.flows.set(flowDoc.id, { filePath: fp, doc: flowDoc });
          }
        } catch (err) {
          errors.push({ file: fp, errors: [String(err)] });
        }
      }
    }

    if (fs.existsSync(this.overlaysDir)) {
      for (const entry of fs.readdirSync(this.overlaysDir).sort()) {
        if (!entry.endsWith('.patch.json')) continue;
        const fp = path.join(this.overlaysDir, entry);
        const safeCheck = isSymlinkEntrySafeFile(this.overlaysDir, fp);
        if (!safeCheck.ok) {
          if (safeCheck.error) errors.push({ file: fp, errors: [safeCheck.error] });
          continue;
        }
        try {
          const patch = readJsonFileUtf8<WebMcpPatchOverlay>(fp);
          const pCheck = validateWebMcpPatchOverlay(patch);
          if (!pCheck.valid) {
            errors.push({ file: fp, errors: pCheck.errors });
            continue;
          }
          const expectedFilename = `${patch.targetId}.patch.json`;
          if (entry !== expectedFilename) {
            errors.push({
              file: fp,
              errors: [`Overlay filename "${entry}" does not match targetId "${patch.targetId}" (expected "${expectedFilename}")`],
            });
            continue;
          }
          this.patches.set(patch.targetId, patch);
        } catch (err) {
          errors.push({ file: fp, errors: [err instanceof Error ? err.message : String(err)] });
        }
      }
    }

    return {
      loadedSites: this.sites.size,
      loadedTools: this.listTools().length,
      loadedFlows: this.flows.size,
      errors,
    };
  }

  getSite(siteId: string): WebMcpSiteDocument | null {
    return this.sites.get(siteId)?.doc ?? null;
  }

  getFlow(flowIdOrName: string): WebMcpFlowDocument | null {
    const direct = this.flows.get(flowIdOrName);
    if (direct) return direct.doc;
    const needle = flowIdOrName.trim().toLowerCase();
    for (const { doc } of this.flows.values()) {
      if (doc.id.toLowerCase() === needle || (doc.name && doc.name.toLowerCase() === needle)) return doc;
    }
    return null;
  }

  listFlows(opts?: { query?: string; limit?: number }): Array<{
    id: string;
    name: string;
    title?: string;
    description: string;
    filePath: string;
    doc: WebMcpFlowDocument;
  }> {
    const q = (opts?.query || '').trim().toLowerCase();
    const out: Array<{
      id: string;
      name: string;
      title?: string;
      description: string;
      filePath: string;
      doc: WebMcpFlowDocument;
    }> = [];
    for (const { filePath, doc } of this.flows.values()) {
      if (q) {
        const hay = `${doc.id} ${doc.name || ''} ${doc.title || ''} ${doc.description || ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push({
        id: doc.id,
        name: doc.name || doc.id,
        ...(doc.title ? { title: doc.title } : {}),
        description: doc.description || '',
        filePath,
        doc,
      });
    }
    return opts?.limit ? out.slice(0, opts.limit) : out;
  }

  findSiteByOrigin(urlOrOrigin: string): WebMcpSiteDocument | null {
    let origin = '';
    try {
      origin = new URL(urlOrOrigin).origin.toLowerCase();
    } catch {
      return null;
    }
    for (const { doc } of this.sites.values()) {
      if (isUrlConfinedToOrigins(origin, doc.origins)) return doc;
    }
    return null;
  }

  /** Saves or updates a `.webmcp` site document (strict validation + SHA-256 integrity + signed-doc overwrite protection). */
  saveSite(
    doc: WebMcpSiteDocument,
    opts?: { allowOverwriteSigned?: boolean; allowOriginMerge?: boolean },
  ): { filePath: string; doc: WebMcpSiteDocument } {
    const check = validateWebMcpDocument(doc);
    if (!check.valid) {
      throw new Error(`Refused to save invalid .webmcp document: ${check.errors.join('; ')}`);
    }
    if (!isValidSiteId(doc.id)) {
      throw new Error(`Invalid siteId "${String(doc.id)}" (path traversal or reserved filename blocked)`);
    }
    this.ensureDirs();
    const filePath = assertPathInsideDir(this.webmcpDir, path.join(this.webmcpDir, `${doc.id}.webmcp`), 'site file');
    const existing =
      this.sites.get(doc.id)?.doc ??
      (fs.existsSync(filePath)
        ? (() => {
            try {
              return readJsonFileUtf8<WebMcpSiteDocument>(filePath);
            } catch {
              return null;
            }
          })()
        : null);
    if (existing) {
      if (existing.signature && !opts?.allowOverwriteSigned) {
        throw new Error(`Refused to overwrite Ed25519-signed .webmcp document "${doc.id}" without explicit host approval`);
      }
      if (!opts?.allowOriginMerge) {
        const addedOrigin = doc.origins.find((o) => !isUrlConfinedToOrigins(o, existing.origins ?? []));
        if (addedOrigin) {
          throw new Error(`Refused to add foreign origin "${addedOrigin}" to existing .webmcp document "${doc.id}"`);
        }
      }
    }
    const withIntegrity: WebMcpSiteDocument = {
      ...doc,
      $schema: doc.$schema || WEBMCP_SCHEMA_URL,
      integrity: computeWebMcpIntegrity(doc),
    };
    writeFileAtomicRobust(filePath, JSON.stringify(withIntegrity, null, 2) + '\n');
    this.sites.set(doc.id, { filePath, doc: withIntegrity });
    return { filePath, doc: withIntegrity };
  }

  /** Saves a local Vitesse 3 patch overlay without altering the signed `.webmcp` document (Zero-Trust validated). */
  saveAnchorPatch(
    siteId: string,
    patchKey: string,
    patchAnchor: Partial<SemanticAnchor>,
    opts?: { targetIntegrity?: string; privateKeyPem?: string; publisher?: string; keyId?: string },
  ): WebMcpPatchOverlay {
    if (!isValidSiteId(siteId)) {
      throw new Error(`Invalid siteId "${String(siteId)}" for patch overlay (path traversal or reserved filename blocked)`);
    }
    if (typeof patchKey !== 'string' || !SAFE_PATCH_KEY_RE.test(patchKey) || FORBIDDEN_KEYS.has(patchKey)) {
      throw new Error(`Invalid patchKey "${String(patchKey)}" (expected "<toolName>:<stepId>[:<fieldIndex>]")`);
    }
    if (!patchAnchor || typeof patchAnchor !== 'object' || Array.isArray(patchAnchor)) {
      throw new Error('patchAnchor must be a non-null SemanticAnchor patch object');
    }
    const ztErrors: string[] = [];
    scanZeroTrustValue(patchAnchor, '$.patchAnchor', 0, ztErrors);
    validateAnchorFields(patchAnchor, '$.patchAnchor', ztErrors);
    if (ztErrors.length > 0) {
      throw new Error(`Zero-Trust validator rejected patch overlay: ${ztErrors.join('; ')}`);
    }
    this.ensureDirs();
    const resolvedIntegrity =
      opts?.targetIntegrity ??
      this.sites.get(siteId)?.doc.integrity ??
      (() => {
        const siteFp = assertPathInsideDir(this.webmcpDir, path.join(this.webmcpDir, `${siteId}.webmcp`), 'site file');
        if (!fs.existsSync(siteFp)) return undefined;
        try {
          const d = readJsonFileUtf8<WebMcpSiteDocument>(siteFp);
          return d?.integrity;
        } catch {
          return undefined;
        }
      })();
    const site = this.sites.get(siteId)?.doc;
    if (site && resolvedIntegrity === site.integrity) {
      const target = webMcpPatchTarget(site, patchKey);
      if (!target) throw new Error('Patch key does not identify a repairable anchor in this workflow.');
      patchAnchor = constrainAnchorPatch(target.anchor, patchAnchor);
      if (!Object.keys(patchAnchor).length) throw new Error('Patch contains no applicable control changes.');
    }
    // Never rebind unrelated stale patches to a new version of the site.
    const previous = this.patches.get(siteId);
    const existing = (previous?.targetIntegrity === resolvedIntegrity ? previous : undefined) ?? {
      targetId: siteId,
      targetIntegrity: resolvedIntegrity,
      updatedAt: new Date().toISOString(),
      anchorPatches: {},
    };
    const { signature: _droppedSig, ...existingUnsigned } = existing;
    void _droppedSig;
    let updated: WebMcpPatchOverlay = {
      ...existingUnsigned,
      targetId: siteId,
      ...(resolvedIntegrity
        ? { targetIntegrity: resolvedIntegrity }
        : existing.targetIntegrity
          ? { targetIntegrity: existing.targetIntegrity }
          : {}),
      updatedAt: new Date().toISOString(),
      anchorPatches: {
        ...existing.anchorPatches,
        [patchKey]: patchAnchor,
      },
    };
    if (opts?.privateKeyPem) {
      updated = signWebMcpPatchOverlay(updated, opts.privateKeyPem, {
        ...(opts.publisher ? { publisher: opts.publisher } : {}),
        ...(opts.keyId ? { keyId: opts.keyId } : {}),
      });
    }
    const fp = assertPathInsideDir(this.overlaysDir, path.join(this.overlaysDir, `${siteId}.patch.json`), 'overlay file');
    writeFileAtomicRobust(fp, JSON.stringify(updated, null, 2) + '\n');
    this.patches.set(siteId, updated);
    return updated;
  }

  /** Removes a single `patchKey` from a local Vitesse 3 overlay, or deletes the entire overlay file when `patchKey` is omitted. */
  deletePatch(siteId: string, patchKey?: string): boolean {
    if (!isValidSiteId(siteId)) {
      throw new Error(`Invalid siteId "${String(siteId)}" for deletePatch`);
    }
    const fp = assertPathInsideDir(this.overlaysDir, path.join(this.overlaysDir, `${siteId}.patch.json`), 'overlay file');
    if (!patchKey) {
      this.patches.delete(siteId);
      if (fs.existsSync(fp)) {
        unlinkRobust(fp);
        return true;
      }
      return false;
    }
    const existing =
      this.patches.get(siteId) ??
      (fs.existsSync(fp)
        ? (() => {
            try {
              return readJsonFileUtf8<WebMcpPatchOverlay>(fp);
            } catch {
              return null;
            }
          })()
        : null);
    if (!existing || !existing.anchorPatches || !Object.prototype.hasOwnProperty.call(existing.anchorPatches, patchKey)) return false;
    const nextPatches = { ...existing.anchorPatches };
    delete nextPatches[patchKey];
    if (Object.keys(nextPatches).length === 0) {
      this.patches.delete(siteId);
      if (fs.existsSync(fp)) unlinkRobust(fp);
      return true;
    }
    const { signature: _droppedSig, ...rest } = existing;
    void _droppedSig;
    const updated: WebMcpPatchOverlay = {
      ...rest,
      updatedAt: new Date().toISOString(),
      anchorPatches: nextPatches,
    };
    writeFileAtomicRobust(fp, JSON.stringify(updated, null, 2) + '\n');
    this.patches.set(siteId, updated);
    return true;
  }

  getPatch(siteId: string): WebMcpPatchOverlay | null {
    return this.patches.get(siteId) ?? null;
  }

  listSites(): WebMcpSiteDocument[] {
    return [...this.sites.values()].map((s) => s.doc);
  }

  listTools(opts?: { origin?: string; query?: string; limit?: number }): RegisteredWebMcpTool[] {
    const out: RegisteredWebMcpTool[] = [];
    const wantOrigin = opts?.origin
      ? (() => {
          try {
            return new URL(opts.origin).origin.toLowerCase();
          } catch {
            return opts.origin.toLowerCase();
          }
        })()
      : '';
    const q = (opts?.query || '').trim().toLowerCase();

    for (const { filePath, doc } of this.sites.values()) {
      if (wantOrigin && !isUrlConfinedToOrigins(wantOrigin, doc.origins)) continue;
      for (const tool of doc.tools) {
        const mcpName = canonicalMcpToolName(doc.id, tool.name);
        const ref = `${doc.id}/${tool.name}`;
        if (q) {
          const hay = `${doc.id} ${doc.title} ${tool.name} ${tool.title || ''} ${tool.description}`.toLowerCase();
          if (!hay.includes(q)) continue;
        }
        out.push({
          mcpName,
          ref,
          siteId: doc.id,
          siteTitle: doc.title,
          origins: doc.origins,
          filePath,
          doc,
          tool,
        });
      }
    }
    return opts?.limit ? out.slice(0, opts.limit) : out;
  }

  findTool(nameOrRef: string): RegisteredWebMcpTool | null {
    const needle = nameOrRef.trim().toLowerCase();
    for (const item of this.listTools()) {
      if (
        item.mcpName.toLowerCase() === needle ||
        item.ref.toLowerCase() === needle ||
        item.tool.name.toLowerCase() === needle
      ) {
        return item;
      }
    }
    return null;
  }
}
