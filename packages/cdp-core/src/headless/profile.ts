import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Minimal structural handle for the POSIX reaper child process (keeps `@types/node` out of public `.d.ts`). */
export interface ReaperHandle {
  readonly pid?: number;
  readonly stdin: {
    end(chunk?: string): unknown;
    destroy(): unknown;
  } | null;
}

/** Global zombie-process registry so SIGTERM/SIGINT/SIGHUP/process exit never orphan Chromium or `/tmp/cyclade-*`. */
export const ACTIVE_HEADLESS_BROWSERS = new Set<{ cleanupSync: () => void }>();
export const ACTIVE_CHROME_PIDS = new Set<number>();
export const ACTIVE_TEMP_DIRS = new Set<string>();
let processCleanupHooksRegistered = false;

const OWNER_META_FILE = '.cyclade-owner.json';
export const EXTRA_DIRS_FILE = '.cyclade-extra-dirs';
const TEMP_DIR_PREFIXES = [
  { prefix: 'cyclade-chrome-', kind: 'profile' as const },
  { prefix: 'cyclade-dl-', kind: 'download' as const },
  { prefix: 'cyclade-ctx-dl-', kind: 'download' as const },
  { prefix: 'cyclade-peek-', kind: 'peek' as const },
  { prefix: 'prof_cyc_', kind: 'legacy_profile' as const },
] as const;

/**
 * POSIX kernel-pipe-EOF reaper: sleeps in `read(0)` (0% CPU, ~1 MB RSS, 0 polling).
 * On graceful close, Node writes `DISARM\n` to stdin so the reaper exits cleanly with 0 side effects.
 * If the parent Node process dies abruptly via uncatchable `SIGKILL` / OOM, the OS kernel closes
 * stdin with EOF (without `DISARM`), triggering immediate termination of Chrome's entire process
 * group and recursive removal of Cyclade-owned temp profile/download dirs (avoiding `kill -0 $PPID`,
 * which falsely reports alive while a `SIGKILL`'d parent briefly sits in POSIX zombie state).
 */
const POSIX_REAPER_SCRIPT =
  'IFS= read -r line; ' +
  '[ "$line" = "DISARM" ] && exit 0; ' +
  'kill -TERM -- "-$2" 2>/dev/null || kill -TERM "$2" 2>/dev/null || true; ' +
  'sleep 0.2; ' +
  'kill -KILL -- "-$2" 2>/dev/null || kill -KILL "$2" 2>/dev/null || true; ' +
  'sleep 0.15; ' +
  'if [ -n "$5" ] && [ -f "$5" ]; then ' +
  '  while IFS= read -r d; do [ -n "$d" ] && [ -d "$d" ] && rm -rf -- "$d" 2>/dev/null || true; done < "$5"; ' +
  'fi; ' +
  '[ -n "$3" ] && [ -d "$3" ] && rm -rf -- "$3" 2>/dev/null || true; ' +
  '[ -n "$4" ] && [ -d "$4" ] && rm -rf -- "$4" 2>/dev/null || true; ' +
  'if [ -n "$3" ] && [ -d "$3" ]; then sleep 0.15; rm -rf -- "$3" 2>/dev/null || true; fi';

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

export function killProcessTree(pid: number | undefined, signal: 'SIGTERM' | 'SIGKILL'): void {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: 3_000,
        windowsHide: true,
      });
      return;
    } catch { /* fallback below */ }
    try { process.kill(pid, signal); } catch { /* ignore */ }
    return;
  }
  try { process.kill(-pid, signal); } catch { /* ignore ESRCH/EPERM */ }
  try { process.kill(pid, signal); } catch { /* ignore ESRCH/EPERM */ }
}

export function rmDirSyncRobust(
  dir: string | null | undefined,
  maxRetries = process.platform === 'win32' ? 12 : 4,
  retryDelay = process.platform === 'win32' ? 80 : 25,
): boolean {
  if (!dir) return true;
  const effectiveRetries = process.platform === 'win32' ? Math.max(maxRetries, 12) : maxRetries;
  const effectiveDelay = process.platform === 'win32' ? Math.max(retryDelay, 80) : retryDelay;
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: effectiveRetries, retryDelay: effectiveDelay });
  } catch { /* ignore */ }
  try {
    return !fs.existsSync(dir);
  } catch {
    return true;
  }
}

export function writeOwnerMeta(dir: string | null, kind: string, chromePid = 0): void {
  if (!dir) return;
  try {
    fs.writeFileSync(
      path.join(dir, OWNER_META_FILE),
      JSON.stringify({ ownerPid: process.pid, chromePid, startedAt: Date.now(), kind }),
      'utf8',
    );
  } catch { /* ignore */ }
}

export function spawnPosixReaper(
  chromePid: number | undefined,
  tempDir: string | null,
  tempDlDir: string | null,
  extraDirsFile: string | null,
): ReaperHandle | null {
  if (process.platform === 'win32' || !chromePid || chromePid <= 1) return null;
  try {
    const reaper = spawn(
      '/bin/sh',
      ['-c', POSIX_REAPER_SCRIPT, '_', String(process.pid), String(chromePid), tempDir ?? '', tempDlDir ?? '', extraDirsFile ?? ''],
      { stdio: ['pipe', 'ignore', 'ignore'], detached: true },
    );
    reaper.on('error', () => {});
    reaper.stdin?.on('error', () => {});
    reaper.unref();
    return reaper;
  } catch {
    return null;
  }
}

export function disarmReaper(reaper: ReaperHandle | null): void {
  if (!reaper) return;
  try { reaper.stdin?.end('DISARM\n'); } catch { /* ignore */ }
  killProcessTree(reaper.pid, 'SIGKILL');
  try { reaper.stdin?.destroy(); } catch { /* ignore */ }
}

/** Synchronously kills all active Cyclade headless Chromium process trees and removes their temp directories. */
export function cleanupAllHeadlessSync(): void {
  for (const entry of [...ACTIVE_HEADLESS_BROWSERS]) {
    try { entry.cleanupSync(); } catch { /* ignore */ }
  }
  ACTIVE_HEADLESS_BROWSERS.clear();
}

export interface StaleChromeDirInfo {
  path: string;
  kind: 'profile' | 'download' | 'peek' | 'legacy_profile';
  bytes: number;
  ageMs: number;
  ownerPid?: number;
  chromePid?: number;
  active: boolean;
}

export interface OrphanChromeProcessInfo {
  pid: number;
  ppid: number;
  profileDir: string;
  command: string;
}

export interface StaleChromeInspection {
  tmpDir: string;
  orphanProcesses: OrphanChromeProcessInfo[];
  staleDirs: StaleChromeDirInfo[];
  activeDirs: StaleChromeDirInfo[];
  totalStaleBytes: number;
}

export interface StaleChromeCleanupOptions {
  tmpDir?: string;
  dryRun?: boolean;
  killOrphanProcesses?: boolean;
  minAgeMs?: number;
}

export interface StaleChromeCleanupResult {
  dryRun: boolean;
  killedPids: number[];
  removedDirs: string[];
  freedBytes: number;
  skippedActiveDirs: string[];
  errors: string[];
}

function dirSizeBytesSafe(rootDir: string, maxEntries = 20_000): number {
  let total = 0;
  let seen = 0;
  const stack = [rootDir];
  while (stack.length > 0 && seen < maxEntries) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (++seen > maxEntries) break;
      const full = path.join(cur, ent.name);
      try {
        if (ent.isSymbolicLink()) continue;
        if (ent.isDirectory()) {
          stack.push(full);
        } else if (ent.isFile()) {
          total += fs.statSync(full).size;
        }
      } catch { /* ignore vanished files */ }
    }
  }
  return total;
}

function readOwnerMeta(dirPath: string): { ownerPid?: number; chromePid?: number; startedAt?: number } | null {
  try {
    const raw = fs.readFileSync(path.join(dirPath, OWNER_META_FILE), 'utf8');
    const parsed = JSON.parse(raw) as { ownerPid?: unknown; chromePid?: unknown; startedAt?: unknown };
    return {
      ...(typeof parsed.ownerPid === 'number' ? { ownerPid: parsed.ownerPid } : {}),
      ...(typeof parsed.chromePid === 'number' ? { chromePid: parsed.chromePid } : {}),
      ...(typeof parsed.startedAt === 'number' ? { startedAt: parsed.startedAt } : {}),
    };
  } catch {
    return null;
  }
}

export interface LiveChromeEntry {
  pid: number;
  ppid: number;
  profileDir: string;
  isHelper: boolean;
  command: string;
}

const CHROME_EXEC_BASE_RE =
  /^(?:google[\s_-]*chrome(?:[\s_-]+(?:stable|canary|beta|dev|for[\s_-]+testing))?(?:\s+helper(?:\s*\([^)]*\))?)?|chromium(?:-browser)?(?:\s+helper(?:\s*\([^)]*\))?)?|chrome(?:-(?:headless-shell|stable|beta|canary|for-testing))?|headless[_-]shell|msedge|microsoft[\s_-]+edge(?:[\s_-]+(?:stable|canary|beta|dev))?(?:\s+helper(?:\s*\([^)]*\))?)?|brave(?:[\s_-]+browser)?(?:[\s_-]+(?:stable|canary|beta|dev|nightly))?(?:\s+helper(?:\s*\([^)]*\))?)?)(?:\.exe)?$/i;

/** Returns `true` iff a process command line invokes a real Chrome/Chromium/Edge/Brave binary (supports POSIX `/` and Windows `\` + quoted paths). */
export function isChromeExecutableCommand(command: string): boolean {
  const trimmed = String(command || '').trim();
  if (!trimmed) return false;
  let execSegment = '';
  if (trimmed.startsWith('"')) {
    const closeIdx = trimmed.indexOf('"', 1);
    if (closeIdx <= 1) return false;
    execSegment = trimmed.slice(1, closeIdx).trim();
  } else {
    execSegment = trimmed.split(/\s--/, 1)[0].trim();
  }
  if (!execSegment) return false;
  const isWinAbs = /^[a-z]:[\\/]/i.test(execSegment) || execSegment.startsWith('\\\\');
  const isPosixAbs = execSegment.startsWith('/');
  if (!isPosixAbs && !isWinAbs && /\s/.test(execSegment)) {
    return execSegment.length <= 160 && CHROME_EXEC_BASE_RE.test(execSegment);
  }
  if (!trimmed.startsWith('"') && /\s(?:\/|\\|-|[a-z]:[\\/])/i.test(execSegment)) return false;
  const lastSep = Math.max(execSegment.lastIndexOf('/'), execSegment.lastIndexOf('\\'));
  const base = (lastSep >= 0 ? execSegment.slice(lastSep + 1) : execSegment).trim();
  if (base.length > 160) return false;
  return CHROME_EXEC_BASE_RE.test(base);
}

const CYCLADE_PROFILE_MARKER_RE = /(?:cyclade-chrome-|cyclade-peek-|prof_cyc_)/i;

function extractCycladeProfileDirFromCommand(command: string): string {
  const quotedRe = /(?:^|\s)--user-data-dir="([^"]+)"/g;
  let pm: RegExpExecArray | null;
  while ((pm = quotedRe.exec(command)) !== null) {
    const dir = pm[1].trim();
    if (dir && CYCLADE_PROFILE_MARKER_RE.test(dir)) return dir;
  }
  const plainRe = /(?:^|\s)--user-data-dir=([^\s"']+)/g;
  while ((pm = plainRe.exec(command)) !== null) {
    const dir = pm[1].trim();
    if (dir && CYCLADE_PROFILE_MARKER_RE.test(dir)) return dir;
  }
  return '';
}

/** Parses PowerShell `Get-CimInstance Win32_Process | ConvertTo-Json -Compress` output (single object or array) into Cyclade Chromium process entries. */
export function parseWindowsProcessListJson(stdout: string): LiveChromeEntry[] {
  const clean = String(stdout || '').replace(/^\uFEFF/, '').trim();
  if (!clean) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(clean);
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const out: LiveChromeEntry[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as { ProcessId?: unknown; ParentProcessId?: unknown; Name?: unknown; CommandLine?: unknown };
    const pid = Number(rec.ProcessId);
    const ppid = Number(rec.ParentProcessId ?? 0);
    const command = typeof rec.CommandLine === 'string' ? rec.CommandLine.trim() : '';
    const name = typeof rec.Name === 'string' ? rec.Name.trim() : '';
    if (!Number.isInteger(pid) || pid <= 1 || !command) continue;
    const validBinary = isChromeExecutableCommand(command) || (name.length > 0 && name.length <= 160 && CHROME_EXEC_BASE_RE.test(name));
    if (!validBinary) continue;
    const profileDir = extractCycladeProfileDirFromCommand(command);
    if (!profileDir) continue;
    const isHelper = /--type=/.test(command);
    out.push({ pid, ppid: Number.isInteger(ppid) ? ppid : 0, profileDir, isHelper, command });
  }
  return out;
}

export function scanLiveCycladeChromeProcesses(): LiveChromeEntry[] {
  if (process.platform === 'win32') {
    try {
      const raw = execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*--user-data-dir=*' } | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
        ],
        {
          encoding: 'utf8',
          timeout: 4_000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
        },
      );
      return parseWindowsProcessListJson(raw);
    } catch {
      return [];
    }
  }
  let raw = '';
  try {
    raw = execFileSync('ps', ['-eo', 'pid=,ppid=,command='], {
      encoding: 'utf8',
      timeout: 3_000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch {
    return [];
  }
  const out: LiveChromeEntry[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const m = /^(\d+)\s+(\d+)\s+(\S.*)$/.exec(trimmed);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const command = m[3];
    if (!isChromeExecutableCommand(command)) continue;
    const profileDir = extractCycladeProfileDirFromCommand(command);
    if (!profileDir) continue;
    const isHelper = /--type=/.test(command);
    out.push({ pid, ppid, profileDir, isHelper, command });
  }
  return out;
}

/**
 * Inspects Cyclade-owned temporary Chrome profiles, download dirs, and orphaned headless Chrome
 * processes (both `cyclade-*` and legacy `prof_cyc_*`) without modifying anything.
 */
export function inspectStaleChromeResources(
  opts: { tmpDir?: string; minAgeMs?: number } = {},
): StaleChromeInspection {
  const tmpDir = path.resolve(opts.tmpDir || os.tmpdir());
  const minAgeMs = Math.max(0, opts.minAgeMs ?? 120_000);
  const now = Date.now();
  const liveProcs = scanLiveCycladeChromeProcesses();

  // Map normalized profileDir -> live root & helper processes
  const liveByDir = new Map<string, LiveChromeEntry[]>();
  for (const p of liveProcs) {
    const norm = path.resolve(p.profileDir);
    const list = liveByDir.get(norm) ?? [];
    list.push(p);
    liveByDir.set(norm, list);
  }

  const orphanProcesses: OrphanChromeProcessInfo[] = [];
  const orphanProfileDirs = new Set<string>();
  const activeProfileDirs = new Set<string>();

  for (const p of liveProcs) {
    if (p.isHelper) continue;
    const normDir = path.resolve(p.profileDir);
    if (ACTIVE_CHROME_PIDS.has(p.pid) || ACTIVE_TEMP_DIRS.has(normDir)) {
      activeProfileDirs.add(normDir);
      continue;
    }
    const meta = readOwnerMeta(normDir);
    const ownerKnownDead = meta?.ownerPid ? !isPidAlive(meta.ownerPid) : false;
    const isOrphan = p.ppid === 1 || ownerKnownDead;
    if (isOrphan) {
      orphanProcesses.push({
        pid: p.pid,
        ppid: p.ppid,
        profileDir: normDir,
        command: p.command.slice(0, 240),
      });
      orphanProfileDirs.add(normDir);
    } else {
      activeProfileDirs.add(normDir);
    }
  }

  const staleDirs: StaleChromeDirInfo[] = [];
  const activeDirs: StaleChromeDirInfo[] = [];
  let totalStaleBytes = 0;

  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(tmpDir, { withFileTypes: true });
  } catch {
    entries = [];
  }

  for (const ent of entries) {
    if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
    const matched = TEMP_DIR_PREFIXES.find((p) => ent.name.startsWith(p.prefix));
    if (!matched) continue;
    const fullPath = path.resolve(tmpDir, ent.name);
    let mtimeMs = now;
    try {
      mtimeMs = fs.statSync(fullPath).mtimeMs;
    } catch {
      continue;
    }
    const ageMs = Math.max(0, now - mtimeMs);
    const meta = readOwnerMeta(fullPath);
    const bytes = dirSizeBytesSafe(fullPath);

    const isSelfActive = ACTIVE_TEMP_DIRS.has(fullPath);
    const hasActiveChrome =
      activeProfileDirs.has(fullPath) ||
      (!orphanProfileDirs.has(fullPath) && (liveByDir.get(fullPath)?.length ?? 0) > 0);
    const hasOnlyOrphanChrome = orphanProfileDirs.has(fullPath) && !hasActiveChrome;
    const ownerAlive = meta?.ownerPid ? isPidAlive(meta.ownerPid) : false;
    const chromeAlive = meta?.chromePid ? isPidAlive(meta.chromePid) : false;

    const active =
      isSelfActive ||
      hasActiveChrome ||
      (!hasOnlyOrphanChrome && (ownerAlive || chromeAlive || (!meta && ageMs < minAgeMs)));

    const info: StaleChromeDirInfo = {
      path: fullPath,
      kind: matched.kind,
      bytes,
      ageMs,
      ...(meta?.ownerPid ? { ownerPid: meta.ownerPid } : {}),
      ...(meta?.chromePid ? { chromePid: meta.chromePid } : {}),
      active,
    };
    if (active) {
      activeDirs.push(info);
    } else {
      staleDirs.push(info);
      totalStaleBytes += bytes;
    }
  }

  return {
    tmpDir,
    orphanProcesses,
    staleDirs,
    activeDirs,
    totalStaleBytes,
  };
}

/**
 * Safely reaps confirmed orphan Cyclade headless Chrome processes and deletes stale
 * `cyclade-*` / legacy `prof_cyc_*` temporary directories without touching active sessions.
 */
export function cleanupStaleChromeResources(
  opts: StaleChromeCleanupOptions = {},
): StaleChromeCleanupResult {
  const dryRun = Boolean(opts.dryRun);
  const killOrphans = opts.killOrphanProcesses !== false;
  const inspection = inspectStaleChromeResources({
    tmpDir: opts.tmpDir,
    minAgeMs: opts.minAgeMs,
  });

  const killedPids: number[] = [];
  const removedDirs: string[] = [];
  const errors: string[] = [];
  let freedBytes = 0;

  if (killOrphans) {
    for (const proc of inspection.orphanProcesses) {
      if (!dryRun) {
        try {
          killProcessTree(proc.pid, 'SIGTERM');
          killProcessTree(proc.pid, 'SIGKILL');
          killedPids.push(proc.pid);
        } catch (err) {
          errors.push(`pid ${proc.pid}: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else {
        killedPids.push(proc.pid);
      }
    }
  }

  for (const dir of inspection.staleDirs) {
    if (!dryRun) {
      const ok = rmDirSyncRobust(dir.path, 5, 35);
      if (ok) {
        removedDirs.push(dir.path);
        freedBytes += dir.bytes;
      } else {
        errors.push(`failed to remove ${dir.path}`);
      }
    } else {
      removedDirs.push(dir.path);
      freedBytes += dir.bytes;
    }
  }

  return {
    dryRun,
    killedPids,
    removedDirs,
    freedBytes,
    skippedActiveDirs: inspection.activeDirs.map((d) => d.path),
    errors,
  };
}

export function ensureProcessCleanupHooks(): void {
  if (processCleanupHooksRegistered) return;
  processCleanupHooksRegistered = true;
  process.on('exit', cleanupAllHeadlessSync);
  const signals: ReadonlyArray<readonly [NodeJS.Signals, number]> =
    process.platform === 'win32'
      ? [
          ['SIGINT', 130],
          ['SIGTERM', 143],
          ['SIGBREAK', 131],
        ]
      : [
          ['SIGINT', 130],
          ['SIGTERM', 143],
          ['SIGHUP', 129],
          ['SIGQUIT', 131],
        ];
  for (const [sig, code] of signals) {
    try {
      process.on(sig, () => {
        cleanupAllHeadlessSync();
        // Only exit if no host signal handler is registered beyond ours
        if (process.listenerCount(sig) <= 1) {
          process.exit(code);
        }
      });
    } catch { /* ignore unsupported platform signal */ }
  }
}
