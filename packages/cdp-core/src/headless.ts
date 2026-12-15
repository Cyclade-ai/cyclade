/**
 * Lanceur Chromium Headless pur (WebSocket CDP, zéro Electron).
 *
 * Sert simultanément :
 *   - à la Data Factory Cyclade-1 (ferme headless CPU haute cadence),
 *   - aux benchmarks SOTA (WebArena-Verified, Online-Mind2Web, 6 écosystèmes),
 *   - au déploiement serveur / VPC souverain,
 *   - aux vues `PoolShadow` en mode headless sans Electron.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { WebSocketCdpTransport } from './transport';
import { CdpSession, type DownloadRecord, type StorageState } from './cdp';

export interface HeadlessLaunchOptions {
  /** Chemin explicite du binaire Chrome/Chromium (défaut : détection auto OS). */
  executablePath?: string;
  /** Profil utilisateur persistant (si absent : profil temporaire nettoyé à `close()`). */
  userDataDir?: string;
  /** Mode headless (défaut `true` → `--headless=new`). */
  headless?: boolean;
  /** Initial viewport size of created pages (default `1280×800`). */
  viewport?: { width: number; height: number };
  /** Browser locale (e.g. `en-US`, `fr-FR`) applied via `--lang` and CDP `Emulation.setLocaleOverride`. */
  locale?: string;
  /** IANA timezone (e.g. `America/New_York`, `Europe/Paris`) applied via CDP `Emulation.setTimezoneOverride`. */
  timezoneId?: string;
  /** Default geolocation applied via CDP `Emulation.setGeolocationOverride`. */
  geolocation?: { latitude: number; longitude: number; accuracy?: number };
  /** Global proxy server (`http://...`, `socks5://...`) with optional credentials & bypass list. */
  proxy?: { server: string; username?: string; password?: string; bypass?: string };
  /** Dossier de capture des téléchargements headless (défaut : dossier temporaire dédié). */
  downloadDir?: string;
  /** Ignorer les erreurs de certificat TLS (environnement QA / staging). */
  ignoreHTTPSErrors?: boolean;
  /** Arguments Chromium additionnels. */
  extraArgs?: string[];
  /** Timeout de démarrage en ms (défaut 15 000 ms). */
  launchTimeoutMs?: number;
}

export interface HeadlessPageOptions {
  url?: string;
  width?: number;
  height?: number;
  browserContextId?: string;
  userAgent?: string;
  locale?: string;
  timezoneId?: string;
  geolocation?: { latitude: number; longitude: number; accuracy?: number };
  extraHTTPHeaders?: Record<string, string>;
  storageState?: StorageState;
  ignoreHTTPSErrors?: boolean;
  captureConsole?: boolean;
}

export interface HeadlessContextOptions {
  /** Proxy isolé propre à ce contexte multi-compte (`http://...` ou `socks5://...`). */
  proxyServer?: string;
  proxyBypassList?: string;
  /** Dossier de téléchargements isolé pour ce contexte. */
  downloadDir?: string;
  userAgent?: string;
  locale?: string;
  timezoneId?: string;
  geolocation?: { latitude: number; longitude: number; accuracy?: number };
  extraHTTPHeaders?: Record<string, string>;
  storageState?: StorageState;
  ignoreHTTPSErrors?: boolean;
}

export interface HeadlessPageHandle {
  readonly targetId: string;
  readonly browserContextId?: string;
  readonly transport: WebSocketCdpTransport;
  readonly cdp: CdpSession;
  close(): Promise<void>;
}

/** Contexte navigateur 100 % isolé (cookies, localStorage, IndexedDB, proxy, téléchargements) dans 1 seul Chromium. */
export interface HeadlessContextHandle {
  readonly browserContextId: string;
  readonly downloadDir: string;
  newPage(opts?: Omit<HeadlessPageOptions, 'browserContextId'>): Promise<HeadlessPageHandle>;
  dispose(): Promise<void>;
}

export interface PopupTargetInfo {
  targetId: string;
  url: string;
  openerId?: string;
  browserContextId?: string;
}

/** Interface compatible `VueShadowBrute` pour brancher `PoolShadow` en headless pur. */
export interface HeadlessShadowView {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  sendCdp(method: string, params?: Record<string, unknown>): Promise<unknown>;
  onCdp(handler: (method: string, params: Record<string, unknown>) => void): () => void;
  setSize(w: number, h: number): void;
  destroy(): void;
}

export type BrowserBrand = 'chrome' | 'edge' | 'brave' | 'chromium';

export interface FindChromiumBinaryOptions {
  platform?: string;
  env?: Record<string, string | undefined>;
  existsSync?: (candidatePath: string) => boolean;
  whereLookup?: (names: readonly string[]) => string | null;
}

const UNSUPPORTED_BROWSER_BASE_RE =
  /^(?:firefox|librewolf|waterfox|zen(?:-browser)?|floorp|palemoon|seamonkey|safari|epiphany|gnome-web|webkit)(?:[._-].*)?$/i;
const UNSUPPORTED_BROWSER_PATH_RE =
  /(?:^|[\\/])(?:firefox|mozilla\s+firefox|librewolf|waterfox|zen(?:\s+browser)?|safari)(?:\.app)?(?:[\\/]|$)/i;

/** Detects the Chromium browser brand from an executable path (`chrome`, `edge`, `brave`, or `chromium`). */
export function detectBrowserBrand(binPath: string): BrowserBrand {
  const norm = String(binPath || '').trim().replace(/^["']|["']$/g, '');
  const parts = norm.split(/[\\/]/);
  const base = (parts[parts.length - 1] || '').toLowerCase().replace(/\.exe$/i, '');
  const fullLow = norm.toLowerCase();
  if (base === 'msedge' || base.includes('microsoft edge') || base.includes('edge') || fullLow.includes('microsoft edge') || fullLow.includes('\\edge\\')) {
    return 'edge';
  }
  if (base.includes('brave') || fullLow.includes('brave-browser') || fullLow.includes('brave browser')) {
    return 'brave';
  }
  if (base.includes('chromium') || fullLow.includes('chromium')) {
    return 'chromium';
  }
  return 'chrome';
}

function assertChromiumCompatibleBinary(binPath: string, sourceLabel?: string): void {
  const norm = String(binPath || '').trim().replace(/^["']|["']$/g, '');
  const parts = norm.split(/[\\/]/);
  const base = (parts[parts.length - 1] || '').toLowerCase().replace(/\.exe$/i, '');
  if (UNSUPPORTED_BROWSER_BASE_RE.test(base) || UNSUPPORTED_BROWSER_PATH_RE.test(norm)) {
    throw new Error(
      `Unsupported browser "${norm}"${sourceLabel ? ` (${sourceLabel})` : ''}: Cyclade requires a Chromium-based browser with full CDP support (Google Chrome, Microsoft Edge, Chromium, or Brave). Firefox and Safari are not supported.`,
    );
  }
}

function defaultWindowsWhereLookup(names: readonly string[]): string | null {
  for (const name of names) {
    try {
      const out = execFileSync('where.exe', [name], {
        encoding: 'utf8',
        timeout: 2_000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const line of out.split(/\r?\n/)) {
        const hit = line.trim();
        if (hit && fs.existsSync(hit)) return hit;
      }
    } catch { /* not found on PATH */ }
  }
  return null;
}

/** Builds platform-ordered Chromium candidate paths (supports Windows `%PROGRAMFILES%`, `%PROGRAMFILES(X86)%`, `%LOCALAPPDATA%` Chrome/Edge64/Edge86/Chromium/Brave). */
export function getCandidateChromiumBinaries(
  platform: string = process.platform,
  env: Record<string, string | undefined> = process.env,
): string[] {
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
  }
  if (platform === 'linux') {
    return [
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge',
      '/usr/bin/microsoft-edge-stable',
      '/usr/bin/brave-browser',
      '/snap/bin/chromium',
    ];
  }
  if (platform === 'win32') {
    const pf = env.PROGRAMFILES || env.ProgramFiles || 'C:\\Program Files';
    const pf86 = env['PROGRAMFILES(X86)'] || env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = env.LOCALAPPDATA || env.LocalAppData || '';
    const trimTrailingPathSeps = (s: string): string => {
      let end = s.length;
      while (end > 0 && (s[end - 1] === '/' || s[end - 1] === '\\')) end--;
      return s.slice(0, end);
    };
    const winJoin = (root: string, rel: string) => `${trimTrailingPathSeps(root)}\\${rel}`;
    const raw: string[] = [
      winJoin(pf, 'Google\\Chrome\\Application\\chrome.exe'),
      winJoin(pf86, 'Google\\Chrome\\Application\\chrome.exe'),
      ...(localApp ? [winJoin(localApp, 'Google\\Chrome\\Application\\chrome.exe')] : []),
      winJoin(pf, 'Microsoft\\Edge\\Application\\msedge.exe'),
      winJoin(pf86, 'Microsoft\\Edge\\Application\\msedge.exe'),
      ...(localApp ? [winJoin(localApp, 'Microsoft\\Edge\\Application\\msedge.exe')] : []),
      ...(localApp ? [winJoin(localApp, 'Chromium\\Application\\chrome.exe')] : []),
      winJoin(pf, 'Chromium\\Application\\chrome.exe'),
      winJoin(pf, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
      winJoin(pf86, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'),
      ...(localApp ? [winJoin(localApp, 'BraveSoftware\\Brave-Browser\\Application\\brave.exe')] : []),
    ];
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const p of raw) {
      const key = p.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(p);
      }
    }
    return deduped;
  }
  return [];
}

export function findChromiumBinary(explicitPath?: string, opts?: FindChromiumBinaryOptions): string {
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const exists = opts?.existsSync ?? fs.existsSync;
  const configuredSource = explicitPath
    ? { label: 'executablePath', value: explicitPath }
    : env.CYCLADE_CHROMIUM_PATH
      ? { label: 'CYCLADE_CHROMIUM_PATH', value: env.CYCLADE_CHROMIUM_PATH }
      : env.CYCLADE_CHROME_PATH
        ? { label: 'CYCLADE_CHROME_PATH', value: env.CYCLADE_CHROME_PATH }
        : env.CHROME_PATH
          ? { label: 'CHROME_PATH', value: env.CHROME_PATH }
          : null;
  if (configuredSource) {
    assertChromiumCompatibleBinary(configuredSource.value, configuredSource.label);
    if (!exists(configuredSource.value)) {
      throw new Error(
        `Configured Chromium binary (${configuredSource.label}="${configuredSource.value}") does not exist.`,
      );
    }
    return configuredSource.value;
  }
  const list = getCandidateChromiumBinaries(platform, env);
  for (const candidate of list) {
    if (exists(candidate)) return candidate;
  }
  if (platform === 'win32') {
    const lookup = opts?.whereLookup ?? defaultWindowsWhereLookup;
    const found = lookup(['chrome.exe', 'msedge.exe', 'brave.exe', 'chromium.exe']);
    if (found) {
      assertChromiumCompatibleBinary(found, 'PATH');
      return found;
    }
  }
  throw new Error(
    `No Chromium-based browser (Chrome, Edge, Chromium, or Brave) detected (platform=${platform}). Set CYCLADE_CHROMIUM_PATH or install Chrome/Edge (Firefox/Safari are not supported).`,
  );
}

/** Parses Chromium's `DevToolsActivePort` file (`<port>\n<wsPath>`) into a loopback WebSocket URL (used for dual discovery on Windows/Edge). */
export function parseDevToolsActivePortContent(content: string): string | null {
  const lines = String(content || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return null;
  if (!/^\d{1,5}$/.test(lines[0])) return null;
  const port = Number(lines[0]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const wsPath = lines[1];
  if (!wsPath.startsWith('/devtools/')) return null;
  return `ws://127.0.0.1:${port}${wsPath}`;
}

/** Global zombie-process registry so SIGTERM/SIGINT/SIGHUP/process exit never orphan Chromium or `/tmp/cyclade-*`. */
const ACTIVE_HEADLESS_BROWSERS = new Set<{ cleanupSync: () => void }>();
const ACTIVE_CHROME_PIDS = new Set<number>();
const ACTIVE_TEMP_DIRS = new Set<string>();
let processCleanupHooksRegistered = false;

const OWNER_META_FILE = '.cyclade-owner.json';
const EXTRA_DIRS_FILE = '.cyclade-extra-dirs';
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

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

function killProcessTree(pid: number | undefined, signal: NodeJS.Signals): void {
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

function rmDirSyncRobust(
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

function writeOwnerMeta(dir: string | null, kind: string, chromePid = 0): void {
  if (!dir) return;
  try {
    fs.writeFileSync(
      path.join(dir, OWNER_META_FILE),
      JSON.stringify({ ownerPid: process.pid, chromePid, startedAt: Date.now(), kind }),
      'utf8',
    );
  } catch { /* ignore */ }
}

function spawnPosixReaper(
  chromePid: number | undefined,
  tempDir: string | null,
  tempDlDir: string | null,
  extraDirsFile: string | null,
): ChildProcess | null {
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

function disarmReaper(reaper: ChildProcess | null): void {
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

function scanLiveCycladeChromeProcesses(): LiveChromeEntry[] {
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

function ensureProcessCleanupHooks(): void {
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

function shouldAddLinuxNoSandbox(extraArgs?: string[]): boolean {
  if (process.platform !== 'linux') return false;
  if (extraArgs?.some((a) => a === '--no-sandbox')) return false;
  try {
    if (typeof process.getuid === 'function' && process.getuid() === 0) return true;
  } catch { /* ignore */ }
  if (process.env.CI || process.env.CONTAINER) return true;
  try {
    if (fs.existsSync('/.dockerenv')) return true;
  } catch { /* ignore */ }
  return false;
}

/** Instance Chromium headless pilotée exclusivement via WebSocket CDP. */
export class HeadlessBrowser {
  private readonly proc: ChildProcess;
  private readonly browserTransport: WebSocketCdpTransport;
  private readonly debugPort: number;
  private readonly tempProfileDir: string | null;
  private readonly tempDownloadDir: string | null;
  readonly downloadDir: string;
  private readonly defaultViewport: { width: number; height: number };
  private readonly ignoreHTTPSErrors: boolean;
  private readonly defaultLocale?: string;
  private readonly defaultTimezoneId?: string;
  private readonly defaultGeolocation?: { latitude: number; longitude: number; accuracy?: number };
  private readonly proxyAuth?: { username: string; password: string };
  private readonly defaultUserAgent?: string;
  private readonly openTransports = new Set<WebSocketCdpTransport>();
  private readonly pagesByTarget = new Map<string, { cdp: CdpSession; browserContextId?: string }>();
  private readonly contextDownloadDirs = new Map<string, string>();
  private readonly contextIgnoreHttpsErrors = new Map<string, boolean>();
  private readonly tempContextDownloadDirs = new Set<string>();
  private readonly activeDownloads = new Map<string, { guid: string; filename: string; url: string; dir: string; targetId?: string; browserContextId?: string; at: number }>();
  private readonly popupListeners = new Set<(info: PopupTargetInfo) => void>();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly cleanupHandle: { cleanupSync: () => void };
  private readonly reaper: ChildProcess | null;
  private readonly extraDirsFile: string | null;
  private readonly liveBrowserPid: number | undefined;
  private readonly launcherHandedOff: boolean;
  private closed = false;
  private cleanedUp = false;

  private constructor(
    proc: ChildProcess,
    browserTransport: WebSocketCdpTransport,
    debugPort: number,
    tempProfileDir: string | null,
    tempDownloadDir: string | null,
    downloadDir: string,
    defaultViewport: { width: number; height: number },
    ignoreHTTPSErrors: boolean,
    defaultLocale?: string,
    defaultTimezoneId?: string,
    defaultGeolocation?: { latitude: number; longitude: number; accuracy?: number },
    proxyAuth?: { username: string; password: string },
    defaultUserAgent?: string,
    reaper: ChildProcess | null = null,
    extraDirsFile: string | null = null,
    liveBrowserPid?: number,
    launcherHandedOff = false,
  ) {
    this.proc = proc;
    this.browserTransport = browserTransport;
    this.debugPort = debugPort;
    this.tempProfileDir = tempProfileDir;
    this.tempDownloadDir = tempDownloadDir;
    this.downloadDir = downloadDir;
    this.defaultViewport = defaultViewport;
    this.ignoreHTTPSErrors = ignoreHTTPSErrors;
    this.defaultLocale = defaultLocale;
    this.defaultTimezoneId = defaultTimezoneId;
    this.defaultGeolocation = defaultGeolocation;
    this.proxyAuth = proxyAuth;
    this.defaultUserAgent = defaultUserAgent;
    this.reaper = reaper;
    this.extraDirsFile = extraDirsFile;
    this.liveBrowserPid = liveBrowserPid ?? proc.pid;
    this.launcherHandedOff = launcherHandedOff;

    ensureProcessCleanupHooks();
    if (typeof this.proc.pid === 'number' && this.proc.pid > 1) ACTIVE_CHROME_PIDS.add(this.proc.pid);
    if (typeof this.liveBrowserPid === 'number' && this.liveBrowserPid > 1) ACTIVE_CHROME_PIDS.add(this.liveBrowserPid);
    if (this.tempProfileDir) ACTIVE_TEMP_DIRS.add(path.resolve(this.tempProfileDir));
    if (this.tempDownloadDir) ACTIVE_TEMP_DIRS.add(path.resolve(this.tempDownloadDir));

    this.cleanupHandle = {
      cleanupSync: () => {
        if (this.cleanedUp) return;
        this.cleanedUp = true;
        disarmReaper(this.reaper);
        if (typeof this.proc.pid === 'number') ACTIVE_CHROME_PIDS.delete(this.proc.pid);
        if (typeof this.liveBrowserPid === 'number') ACTIVE_CHROME_PIDS.delete(this.liveBrowserPid);
        try {
          if (this.launcherHandedOff && typeof this.liveBrowserPid === 'number' && this.liveBrowserPid > 1) {
            killProcessTree(this.liveBrowserPid, 'SIGKILL');
          } else if (this.proc.exitCode === null && !this.proc.killed) {
            killProcessTree(this.proc.pid, 'SIGKILL');
          }
        } catch { /* ignore */ }
        for (const d of [this.tempProfileDir, this.tempDownloadDir, ...this.tempContextDownloadDirs]) {
          if (!d) continue;
          ACTIVE_TEMP_DIRS.delete(path.resolve(d));
          rmDirSyncRobust(d, 4, 25);
        }
        this.tempContextDownloadDirs.clear();
        this.contextIgnoreHttpsErrors.clear();
        ACTIVE_HEADLESS_BROWSERS.delete(this.cleanupHandle);
      },
    };
    ACTIVE_HEADLESS_BROWSERS.add(this.cleanupHandle);

    if (!this.launcherHandedOff) {
      this.proc.once('exit', () => {
        const wasOpen = !this.closed;
        this.closed = true;
        disarmReaper(this.reaper);
        if (typeof this.proc.pid === 'number') ACTIVE_CHROME_PIDS.delete(this.proc.pid);
        if (typeof this.liveBrowserPid === 'number') ACTIVE_CHROME_PIDS.delete(this.liveBrowserPid);
        // Always clean up temporary profile/download directories even on unexpected SIGKILL/OOM exit
        for (const d of [this.tempProfileDir, this.tempDownloadDir, ...this.tempContextDownloadDirs]) {
          if (!d) continue;
          ACTIVE_TEMP_DIRS.delete(path.resolve(d));
          rmDirSyncRobust(d, 5, 35);
        }
        this.tempContextDownloadDirs.clear();
        this.contextIgnoreHttpsErrors.clear();
        this.cleanedUp = true;
        ACTIVE_HEADLESS_BROWSERS.delete(this.cleanupHandle);
        if (wasOpen) {
          for (const fn of [...this.disconnectListeners]) {
            try { fn(); } catch { /* ignore */ }
          }
        }
      });
    }

    // Listen for downloads (`Browser.downloadWillBegin` / `downloadProgress`) and popups (`Target.targetCreated`)
    this.browserTransport.onMessage((method, p) => {
      if (method === 'Browser.downloadWillBegin') {
        const now = Date.now();
        // Evict stale/abandoned active downloads (>10 min or >200 entries) so long-running sessions stay bounded.
        if (this.activeDownloads.size > 0) {
          for (const [k, v] of this.activeDownloads.entries()) {
            if (now - v.at > 600_000 || this.activeDownloads.size >= 200) {
              this.activeDownloads.delete(k);
            }
          }
        }
        const guid = String(p.guid ?? '');
        const filename = path.basename(String(p.suggestedFilename || `download-${now}`));
        const url = String(p.url ?? '');
        const frameId = typeof p.frameId === 'string' ? p.frameId : undefined;
        // Strict cross-context isolation: match by targetId OR page's live `mainFrameId` before safe default-context fallback.
        let pageEntry = frameId ? this.pagesByTarget.get(frameId) : undefined;
        if (!pageEntry && frameId) {
          for (const entry of this.pagesByTarget.values()) {
            if (entry.cdp.getMainFrameId() === frameId) {
              pageEntry = entry;
              break;
            }
          }
        }
        if (!pageEntry && this.contextDownloadDirs.size === 0 && this.pagesByTarget.size > 0) {
          const defaultPages = [...this.pagesByTarget.values()].filter((e) => !e.browserContextId);
          if (defaultPages.length === this.pagesByTarget.size) {
            pageEntry = defaultPages[defaultPages.length - 1];
          }
        }
        const dir = (pageEntry?.browserContextId && this.contextDownloadDirs.get(pageEntry.browserContextId)) || this.downloadDir;
        if (guid) {
          this.activeDownloads.set(guid, {
            guid,
            filename,
            url,
            dir,
            targetId: frameId,
            browserContextId: pageEntry?.browserContextId,
            at: now,
          });
        }
      } else if (method === 'Browser.downloadProgress') {
        const guid = String(p.guid ?? '');
        const state = String(p.state ?? 'inProgress');
        const info = this.activeDownloads.get(guid);
        if (!info) return;
        const bytes = Number(p.receivedBytes ?? 0);
        if (state === 'completed' || state === 'canceled') {
          this.activeDownloads.delete(guid);
          const guidPath = path.join(info.dir, guid);
          const namedPath = path.join(info.dir, info.filename);
          let finalPath = fs.existsSync(guidPath) ? guidPath : namedPath;
          if (state === 'completed' && fs.existsSync(guidPath) && guidPath !== namedPath) {
            try {
              const targetPath = fs.existsSync(namedPath)
                ? path.join(info.dir, `${Date.now()}-${info.filename}`)
                : namedPath;
              fs.renameSync(guidPath, targetPath);
              finalPath = targetPath;
            } catch { /* keep guidPath if rename fails */ }
          }
          const rec: DownloadRecord = {
            filename: info.filename,
            path: finalPath,
            bytes: fs.existsSync(finalPath) ? fs.statSync(finalPath).size : bytes,
            state: state === 'completed' ? 'completed' : 'cancelled',
            mime: '',
            at: info.at,
            site: info.url,
          };
          let targetPage = info.targetId ? this.pagesByTarget.get(info.targetId) : undefined;
          if (!targetPage && info.targetId) {
            for (const entry of this.pagesByTarget.values()) {
              if (entry.cdp.getMainFrameId() === info.targetId) {
                targetPage = entry;
                break;
              }
            }
          }
          if (!targetPage && info.browserContextId) {
            // Only match a page within the SAME isolated browserContextId
            targetPage = [...this.pagesByTarget.values()].find((e) => e.browserContextId === info.browserContextId);
          } else if (!targetPage && this.contextDownloadDirs.size === 0) {
            const defaultPages = [...this.pagesByTarget.values()].filter((e) => !e.browserContextId);
            if (defaultPages.length === this.pagesByTarget.size) {
              targetPage = defaultPages[defaultPages.length - 1];
            }
          }
          targetPage?.cdp.recordDownload(rec);
        }
      } else if (method === 'Target.targetCreated') {
        const ti = p.targetInfo as { targetId?: string; type?: string; url?: string; openerId?: string; browserContextId?: string } | undefined;
        if (ti?.type === 'page' && ti.targetId && ti.openerId && !this.pagesByTarget.has(ti.targetId)) {
          const popupInfo: PopupTargetInfo = {
            targetId: ti.targetId,
            url: ti.url || 'about:blank',
            openerId: ti.openerId,
            browserContextId: ti.browserContextId,
          };
          for (const fn of this.popupListeners) {
            try { fn(popupInfo); } catch { /* non bloquant */ }
          }
        }
      }
    });
  }

  static async launch(opts: HeadlessLaunchOptions = {}): Promise<HeadlessBrowser> {
    const bin = findChromiumBinary(opts.executablePath);
    ensureProcessCleanupHooks();
    const tempDir = opts.userDataDir ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-chrome-'));
    const profileDir = opts.userDataDir ?? tempDir!;
    if (tempDir) {
      ACTIVE_TEMP_DIRS.add(path.resolve(tempDir));
      writeOwnerMeta(tempDir, 'profile', 0);
    }
    // Disable Chromium's speculative TCP preconnect (`NETWORK_PREDICTION_NEVER = 2`) on fresh profiles so
    // blocked cross-port/private iframes & subresources NEVER emit speculative TCP SYNs (zero port-scan oracle!).
    try {
      const prefPath = path.join(profileDir, 'Default', 'Preferences');
      if (!fs.existsSync(prefPath)) {
        fs.mkdirSync(path.dirname(prefPath), { recursive: true });
        fs.writeFileSync(prefPath, JSON.stringify({ net: { network_prediction_options: 2 } }), 'utf8');
      }
    } catch { /* non-fatal on read-only custom userDataDir */ }
    const tempDlDir = opts.downloadDir ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-dl-'));
    const downloadDir = opts.downloadDir ?? tempDlDir!;
    if (tempDlDir) {
      ACTIVE_TEMP_DIRS.add(path.resolve(tempDlDir));
      writeOwnerMeta(tempDlDir, 'download', 0);
    }
    fs.mkdirSync(downloadDir, { recursive: true });
    const vp = opts.viewport ?? { width: 1280, height: 800 };
    const headless = opts.headless ?? true;
    const timeoutMs = opts.launchTimeoutMs ?? 15_000;

    const cleanLocale = opts.locale ? String(opts.locale).replace(/[\r\n\0]/g, '').trim() : undefined;
    const cleanTimezone = opts.timezoneId ? String(opts.timezoneId).replace(/[\r\n\0]/g, '').trim() : undefined;
    const proxyAuth =
      opts.proxy && (opts.proxy.username !== undefined || opts.proxy.password !== undefined)
        ? { username: String(opts.proxy.username ?? ''), password: String(opts.proxy.password ?? '') }
        : undefined;

    const userExtraArgs = opts.extraArgs ?? [];
    const hasCustomGpuFlag = userExtraArgs.some((a) =>
      /^--(?:disable-gpu|use-gl=|use-angle=|enable-unsafe-swiftshader)/.test(a),
    );
    const gpuArgs = hasCustomGpuFlag
      ? []
      : headless
        ? ['--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader']
        : [];

    const brand = detectBrowserBrand(bin);
    const activePortPath = path.join(profileDir, 'DevToolsActivePort');
    try { if (fs.existsSync(activePortPath)) fs.unlinkSync(activePortPath); } catch { /* ignore stale DevToolsActivePort */ }

    const disabledFeatures = [
      'Translate',
      'BackForwardCache',
      'AcceptCHFrame',
      'OptimizationHints',
      'OptimizationGuideModelDownloading',
      'OptimizationHintsFetching',
      'OptimizationTargetPrediction',
      'MediaRouter',
      'AutofillServerCommunication',
      'InterestFeedContentSuggestions',
      'CertificateTransparencyComponentUpdater',
      ...(brand === 'edge'
        ? ['msEdgeSidebarV2', 'msHubApps', 'msUndersideButton', 'msImplicitSignIn', 'msAutoImportOnFirstRun']
        : []),
    ];

    const args = [
      ...(headless ? ['--headless=new'] : []),
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${profileDir}`,
      `--window-size=${vp.width},${vp.height}`,
      ...(cleanLocale ? [`--lang=${cleanLocale}`] : []),
      ...(opts.proxy?.server ? [`--proxy-server=${opts.proxy.server}`] : []),
      ...(opts.proxy?.bypass ? [`--proxy-bypass-list=${opts.proxy.bypass}`] : []),
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-blink-features=AutomationControlled',
      `--disable-features=${disabledFeatures.join(',')}`,
      '--disable-component-update',
      '--disable-extensions',
      '--disable-sync',
      '--disable-default-apps',
      '--disable-domain-reliability',
      '--disable-client-side-phishing-detection',
      '--no-pings',
      '--metrics-recording-only',
      '--disk-cache-size=16777216',
      '--media-cache-size=8388608',
      '--disable-popup-blocking',
      ...gpuArgs,
      '--disable-background-networking',
      '--renderer-process-limit=6',
      ...(brand === 'edge' ? ['--disable-background-mode', '--no-service-autorun'] : []),
      ...(process.platform === 'linux' ? ['--disable-dev-shm-usage', '--password-store=basic'] : []),
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      ...(process.platform === 'win32' ? ['--enable-logging=stderr', '--v=0'] : []),
      ...(shouldAddLinuxNoSandbox(userExtraArgs) ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
      ...userExtraArgs,
      'about:blank',
    ];

    const proc = spawn(bin, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    if (typeof proc.pid === 'number' && proc.pid > 1) {
      ACTIVE_CHROME_PIDS.add(proc.pid);
      writeOwnerMeta(tempDir, 'profile', proc.pid);
      writeOwnerMeta(tempDlDir, 'download', proc.pid);
    }
    const extraDirsBase = tempDir ?? tempDlDir;
    const extraDirsFile = extraDirsBase ? path.join(extraDirsBase, EXTRA_DIRS_FILE) : null;
    const reaper = spawnPosixReaper(proc.pid, tempDir, tempDlDir, extraDirsFile);

    let launchCleaned = false;
    const cleanupOnLaunchError = (): void => {
      if (launchCleaned) return;
      launchCleaned = true;
      ACTIVE_HEADLESS_BROWSERS.delete(provisionalHandle);
      disarmReaper(reaper);
      if (typeof proc.pid === 'number') ACTIVE_CHROME_PIDS.delete(proc.pid);
      try { if (proc.exitCode === null && !proc.killed) killProcessTree(proc.pid, 'SIGKILL'); } catch { /* ignore */ }
      try { proc.stderr?.destroy(); } catch { /* ignore */ }
      if (tempDir) {
        ACTIVE_TEMP_DIRS.delete(path.resolve(tempDir));
        rmDirSyncRobust(tempDir, 4, 25);
      }
      if (tempDlDir) {
        ACTIVE_TEMP_DIRS.delete(path.resolve(tempDlDir));
        rmDirSyncRobust(tempDlDir, 4, 25);
      }
    };
    const provisionalHandle = { cleanupSync: cleanupOnLaunchError };
    ACTIVE_HEADLESS_BROWSERS.add(provisionalHandle);

    let wsBrowserUrl: string;
    let launcherHandedOff = false;
    try {
      wsBrowserUrl = await new Promise<string>((resolve, reject) => {
        let buf = '';
        let done = false;
        let handoffTimer: ReturnType<typeof setTimeout> | null = null;
        const finishOk = (wsUrl: string): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearInterval(portPoller);
          if (handoffTimer) clearTimeout(handoffTimer);
          resolve(wsUrl);
        };
        const finishErr = (err: Error): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearInterval(portPoller);
          if (handoffTimer) clearTimeout(handoffTimer);
          reject(err);
        };
        const pollActivePort = (): void => {
          if (done) return;
          try {
            if (!fs.existsSync(activePortPath)) return;
            const wsUrl = parseDevToolsActivePortContent(fs.readFileSync(activePortPath, 'utf8'));
            if (wsUrl) finishOk(wsUrl);
          } catch { /* file still being written */ }
        };
        const timer = setTimeout(() => {
          killProcessTree(proc.pid, 'SIGKILL');
          finishErr(new Error(`Headless Chromium (${brand}) launch timed out (${timeoutMs} ms). stderr:\n${buf.slice(-800)}`));
        }, timeoutMs);
        timer.unref?.();
        const portPoller = setInterval(pollActivePort, 60);
        portPoller.unref?.();

        proc.stderr?.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          const m = /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[^\s]+)/.exec(buf);
          if (m) finishOk(m[1]);
        });

        proc.once('error', (err) => {
          finishErr(new Error(`Failed to spawn Chromium (${brand}: "${bin}"): ${err.message}`));
        });

        proc.once('exit', (code, signal) => {
          if (done) return;
          // On Windows, Edge/Chrome launcher may exit(0) after handing off to a child browser process that writes DevToolsActivePort.
          if (process.platform === 'win32' && code === 0 && !signal) {
            launcherHandedOff = true;
            pollActivePort();
            if (done) return;
            handoffTimer = setTimeout(() => {
              pollActivePort();
              finishErr(
                new Error(`Chromium (${brand}) exited prematurely (code=${code}, signal=${signal}). stderr:\n${buf.slice(-800)}`),
              );
            }, 800);
            handoffTimer.unref?.();
            return;
          }
          pollActivePort();
          if (done) return;
          finishErr(
            new Error(`Chromium (${brand}) exited prematurely (code=${code}, signal=${signal}). stderr:\n${buf.slice(-800)}`),
          );
        });
      });
    } catch (err) {
      cleanupOnLaunchError();
      throw err;
    }

    // When Windows launcher exits(0) during Edge/Chrome handoff, resolve the live browser PID owning `profileDir`
    // so `cleanupSync()` / `close()` always reaps the handed-off browser process cleanly.
    let resolvedBrowserPid: number | undefined = proc.pid;
    if (launcherHandedOff || proc.exitCode !== null) {
      launcherHandedOff = true;
      try {
        const normTargetDir = path.resolve(profileDir).toLowerCase();
        const liveEntries = scanLiveCycladeChromeProcesses();
        const matched =
          liveEntries.find((e) => !e.isHelper && path.resolve(e.profileDir).toLowerCase() === normTargetDir) ??
          liveEntries.find((e) => path.resolve(e.profileDir).toLowerCase() === normTargetDir);
        if (matched && matched.pid > 1) {
          resolvedBrowserPid = matched.pid;
          ACTIVE_CHROME_PIDS.add(resolvedBrowserPid);
          writeOwnerMeta(tempDir, 'profile', resolvedBrowserPid);
          writeOwnerMeta(tempDlDir, 'download', resolvedBrowserPid);
        }
      } catch { /* best-effort handoff PID resolution */ }
    }

    const portMatch = /:(\d+)\//.exec(wsBrowserUrl);
    const port = portMatch ? Number(portMatch[1]) : 0;
    let browserTransport: WebSocketCdpTransport;
    try {
      browserTransport = await WebSocketCdpTransport.connect(wsBrowserUrl);
      browserTransport.attach();
      await browserTransport
        .sendCommand('Browser.setDownloadBehavior', {
          behavior: 'allowAndName',
          downloadPath: downloadDir,
          eventsEnabled: true,
        })
        .catch(() => {});
      await browserTransport.sendCommand('Target.setDiscoverTargets', { discover: true }).catch(() => {});
      const ver = (await browserTransport.sendCommand('Browser.getVersion').catch(() => null)) as { userAgent?: string } | null;
      const defaultUa = ver?.userAgent ? ver.userAgent.replace(/HeadlessChrome\//g, 'Chrome/') : undefined;
      const inst = new HeadlessBrowser(
        proc,
        browserTransport,
        port,
        tempDir,
        tempDlDir,
        downloadDir,
        vp,
        Boolean(opts.ignoreHTTPSErrors),
        cleanLocale,
        cleanTimezone,
        opts.geolocation,
        proxyAuth,
        defaultUa,
        reaper,
        extraDirsFile,
        resolvedBrowserPid,
        launcherHandedOff,
      );
      ACTIVE_HEADLESS_BROWSERS.delete(provisionalHandle);
      return inst;
    } catch (err) {
      cleanupOnLaunchError();
      throw err;
    }
  }

  /** Grants browser permissions (e.g. `['geolocation']`) for the default or isolated BrowserContext. */
  async grantPermissions(
    permissions: string[],
    opts?: { origin?: string; browserContextId?: string },
  ): Promise<void> {
    if (this.closed || !Array.isArray(permissions) || permissions.length === 0) return;
    await this.browserTransport
      .sendCommand('Browser.grantPermissions', {
        permissions,
        ...(opts?.origin ? { origin: opts.origin } : {}),
        ...(opts?.browserContextId ? { browserContextId: opts.browserContextId } : {}),
      })
      .catch(() => {});
  }

  /** Returns the browser-level default viewport dimensions configured at launch. */
  getDefaultViewport(): { width: number; height: number } {
    return { ...this.defaultViewport };
  }

  /** Returns the live local TCP port bound by Chromium's `--remote-debugging-port`. */
  get cdpPort(): number {
    return this.debugPort;
  }

  /** Returns the effective `ignoreHTTPSErrors` policy for a `browserContextId` (or the default browser context). */
  getContextIgnoreHTTPSErrors(browserContextId?: string): boolean {
    if (browserContextId && this.contextIgnoreHttpsErrors.has(browserContextId)) {
      return Boolean(this.contextIgnoreHttpsErrors.get(browserContextId));
    }
    return this.ignoreHTTPSErrors;
  }

  /** Applies default/per-page locale, timezone, geolocation, and proxy-only Fetch auth to a page session. */
  private async applyPageEmulation(
    transport: WebSocketCdpTransport,
    cdp: CdpSession,
    opts: Pick<HeadlessPageOptions, 'userAgent' | 'locale' | 'timezoneId' | 'geolocation' | 'browserContextId'> = {},
  ): Promise<void> {
    const locale = opts.locale ?? this.defaultLocale;
    const timezoneId = opts.timezoneId ?? this.defaultTimezoneId;
    const geolocation = opts.geolocation ?? this.defaultGeolocation;
    const acceptLanguage = locale
      ? locale.includes('-')
        ? `${locale},${locale.split('-')[0]}`
        : locale
      : undefined;
    const uaToApply = opts.userAgent ?? (locale ? this.defaultUserAgent : undefined);
    if (uaToApply) await cdp.setUserAgent(uaToApply, { acceptLanguage }).catch(() => {});
    if (locale) await cdp.setLocale(locale).catch(() => {});
    if (timezoneId) await cdp.setTimezone(timezoneId).catch(() => {});
    if (geolocation) {
      await this.grantPermissions(['geolocation'], { browserContextId: opts.browserContextId });
      await cdp.setGeolocation(geolocation).catch(() => {});
    }
    if (this.proxyAuth) {
      const { username, password } = this.proxyAuth;
      transport.onMessage((method, params, sid) => {
        if (method !== 'Fetch.authRequired') return;
        const reqId = String(params.requestId ?? '');
        if (!reqId) return;
        const challenge = params.authChallenge as { source?: string } | undefined;
        // Only supply proxy credentials to actual Proxy challenges (never leak proxy creds to origin Basic Auth!)
        const authChallengeResponse =
          challenge?.source === 'Proxy'
            ? { response: 'ProvideCredentials', username, password }
            : { response: 'Default' };
        const sendAuth = sid
          ? cdp.sendTo(sid, 'Fetch.continueWithAuth', { requestId: reqId, authChallengeResponse })
          : cdp.send('Fetch.continueWithAuth', { requestId: reqId, authChallengeResponse });
        sendAuth.catch(() => {});
      });
      await cdp.setHandleProxyAuth(true);
    }
  }

  /** S'abonne à toute nouvelle fenêtre/onglet (`window.open` / `target="_blank"`) ouverte par un site. */
  onPopup(listener: (info: PopupTargetInfo) => void): () => void {
    this.popupListeners.add(listener);
    return () => { this.popupListeners.delete(listener); };
  }

  /** Subscribe to unexpected Chromium exit or browser close. */
  onDisconnected(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => { this.disconnectListeners.delete(listener); };
  }

  /** Closes a Chromium target by ID (e.g. an unsafe popup target rejected prior to attachment). */
  async closeTarget(targetId: string): Promise<void> {
    if (this.closed || !targetId) return;
    this.pagesByTarget.delete(targetId);
    await this.browserTransport.sendCommand('Target.closeTarget', { targetId }, undefined, 2_000).catch(() => {});
  }

  /** Attaches a `HeadlessPageHandle` to an existing popup/target (`targetId`). */
  async attachPage(targetId: string, browserContextId?: string): Promise<HeadlessPageHandle> {
    if (this.closed) throw new Error('HeadlessBrowser is already closed');
    const pageWsUrl = `ws://127.0.0.1:${this.debugPort}/devtools/page/${targetId}`;
    let transport: WebSocketCdpTransport | null = null;
    let cdp: CdpSession | null = null;
    try {
      transport = await WebSocketCdpTransport.connect(pageWsUrl, 'about:blank');
      this.openTransports.add(transport);
      cdp = new CdpSession(transport);
      cdp.attach();
      this.pagesByTarget.set(targetId, { cdp, browserContextId });
      await cdp.enableDomains();
      const effectiveIgnoreHttps = this.getContextIgnoreHTTPSErrors(browserContextId);
      await cdp.setIgnoreHTTPSErrors(effectiveIgnoreHttps).catch(() => {});
      await this.applyPageEmulation(transport, cdp, { browserContextId });
    } catch (err) {
      this.pagesByTarget.delete(targetId);
      if (transport) {
        this.openTransports.delete(transport);
        try { cdp?.detach(); } catch { /* ignore */ }
        try { transport.detach(); } catch { /* ignore */ }
      }
      throw err;
    }
    const close = async (): Promise<void> => {
      this.pagesByTarget.delete(targetId);
      this.openTransports.delete(transport!);
      cdp!.detach();
      await this.browserTransport.sendCommand('Target.closeTarget', { targetId }, undefined, 2_500).catch(() => {});
    };
    return { targetId, browserContextId, transport, cdp, close };
  }

  /**
   * Crée un `BrowserContext` 100 % isolé (cookies, localStorage, IndexedDB, proxy, téléchargements)
   * dans le même processus Chromium — fondation indispensable pour Multi-Account, Vault & QA parallèle.
   */
  async createContext(ctxOpts: HeadlessContextOptions = {}): Promise<HeadlessContextHandle> {
    if (this.closed) throw new Error('HeadlessBrowser déjà fermé');
    const created = (await this.browserTransport.sendCommand('Target.createBrowserContext', {
      disposeOnDetach: true,
      ...(ctxOpts.proxyServer ? { proxyServer: ctxOpts.proxyServer } : {}),
      ...(ctxOpts.proxyBypassList ? { proxyBypassList: ctxOpts.proxyBypassList } : {}),
    })) as { browserContextId: string };
    const browserContextId = created.browserContextId;
    const tempCtxDl = ctxOpts.downloadDir ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-ctx-dl-'));
    const dlDir = ctxOpts.downloadDir ?? tempCtxDl!;
    if (tempCtxDl) {
      this.tempContextDownloadDirs.add(tempCtxDl);
      ACTIVE_TEMP_DIRS.add(path.resolve(tempCtxDl));
      writeOwnerMeta(tempCtxDl, 'context-download-dir', this.proc.pid ?? 0);
      if (this.extraDirsFile) {
        try { fs.appendFileSync(this.extraDirsFile, `${tempCtxDl}\n`, 'utf8'); } catch { /* ignore */ }
      }
    }
    fs.mkdirSync(dlDir, { recursive: true });
    this.contextDownloadDirs.set(browserContextId, dlDir);
    const ctxIgnoreHttps =
      ctxOpts.ignoreHTTPSErrors !== undefined ? Boolean(ctxOpts.ignoreHTTPSErrors) : this.ignoreHTTPSErrors;
    this.contextIgnoreHttpsErrors.set(browserContextId, ctxIgnoreHttps);
    await this.browserTransport
      .sendCommand('Browser.setDownloadBehavior', {
        behavior: 'allowAndName',
        browserContextId,
        downloadPath: dlDir,
        eventsEnabled: true,
      })
      .catch(() => {});

    const ctxPages = new Set<HeadlessPageHandle>();
    let storageApplied = false;

    return {
      browserContextId,
      downloadDir: dlDir,
      newPage: async (pageOpts = {}) => {
        const merged: HeadlessPageOptions = {
          userAgent: ctxOpts.userAgent,
          locale: ctxOpts.locale,
          timezoneId: ctxOpts.timezoneId,
          geolocation: ctxOpts.geolocation,
          extraHTTPHeaders: ctxOpts.extraHTTPHeaders,
          ignoreHTTPSErrors: ctxIgnoreHttps,
          ...pageOpts,
          browserContextId,
          storageState: pageOpts.storageState ?? (!storageApplied ? ctxOpts.storageState : undefined),
        };
        if (merged.storageState) storageApplied = true;
        const h = await this.newPage(merged);
        ctxPages.add(h);
        return h;
      },
      dispose: async () => {
        for (const p of ctxPages) await p.close().catch(() => {});
        ctxPages.clear();
        this.contextDownloadDirs.delete(browserContextId);
        this.contextIgnoreHttpsErrors.delete(browserContextId);
        await this.browserTransport
          .sendCommand('Target.disposeBrowserContext', { browserContextId }, undefined, 3_000)
          .catch(() => {});
        if (tempCtxDl) {
          this.tempContextDownloadDirs.delete(tempCtxDl);
          ACTIVE_TEMP_DIRS.delete(path.resolve(tempCtxDl));
          rmDirSyncRobust(tempCtxDl, 4, 25);
        }
      },
    };
  }

  /** Creates an isolated page and returns a ready-to-use `CdpSession`. */
  async newPage(opts: HeadlessPageOptions = {}): Promise<HeadlessPageHandle> {
    if (this.closed) throw new Error('HeadlessBrowser is already closed');
    const width = opts.width ?? this.defaultViewport.width;
    const height = opts.height ?? this.defaultViewport.height;
    let effectiveContextId = opts.browserContextId;
    let autoIsolatedContextId: string | undefined;
    const effectiveIgnoreHttps =
      opts.ignoreHTTPSErrors !== undefined
        ? Boolean(opts.ignoreHTTPSErrors)
        : this.getContextIgnoreHTTPSErrors(effectiveContextId);

    // Chromium scopes `Security.setIgnoreCertificateErrors` per BrowserContext (`StoragePartition`).
    // When `newPage({ ignoreHTTPSErrors })` differs from the default context's policy, isolate that page
    // inside an auto-disposed BrowserContext so it NEVER poisons concurrent or future default-context pages!
    if (!effectiveContextId && opts.ignoreHTTPSErrors !== undefined && effectiveIgnoreHttps !== this.ignoreHTTPSErrors) {
      const isoCtx = (await this.browserTransport.sendCommand('Target.createBrowserContext', {
        disposeOnDetach: true,
      })) as { browserContextId: string };
      autoIsolatedContextId = isoCtx.browserContextId;
      effectiveContextId = autoIsolatedContextId;
      this.contextIgnoreHttpsErrors.set(autoIsolatedContextId, effectiveIgnoreHttps);
      this.contextDownloadDirs.set(autoIsolatedContextId, this.downloadDir);
      await this.browserTransport
        .sendCommand('Browser.setDownloadBehavior', {
          behavior: 'allowAndName',
          browserContextId: autoIsolatedContextId,
          downloadPath: this.downloadDir,
          eventsEnabled: true,
        })
        .catch(() => {});
    }

    const disposeAutoContext = async (): Promise<void> => {
      if (!autoIsolatedContextId) return;
      const cid = autoIsolatedContextId;
      autoIsolatedContextId = undefined;
      this.contextIgnoreHttpsErrors.delete(cid);
      this.contextDownloadDirs.delete(cid);
      await this.browserTransport
        .sendCommand('Target.disposeBrowserContext', { browserContextId: cid }, undefined, 2_500)
        .catch(() => {});
    };

    let targetId = '';
    let transport: WebSocketCdpTransport | null = null;
    let cdp: CdpSession | null = null;
    try {
      const created = (await this.browserTransport.sendCommand('Target.createTarget', {
        url: 'about:blank',
        ...(effectiveContextId ? { browserContextId: effectiveContextId } : {}),
      })) as { targetId: string };
      targetId = created.targetId;
      const pageWsUrl = `ws://127.0.0.1:${this.debugPort}/devtools/page/${targetId}`;
      transport = await WebSocketCdpTransport.connect(pageWsUrl, 'about:blank');
      this.openTransports.add(transport);
      cdp = new CdpSession(transport);
      cdp.attach();
      this.pagesByTarget.set(targetId, { cdp, browserContextId: effectiveContextId });
      await cdp.enableDomains();
      if (opts.captureConsole) await cdp.ensureRuntime().catch(() => {});
      await cdp.setIgnoreHTTPSErrors(effectiveIgnoreHttps).catch(() => {});
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      }).catch(() => {});
      await this.applyPageEmulation(transport, cdp, { ...opts, browserContextId: effectiveContextId });
      if (opts.extraHTTPHeaders) await cdp.setExtraHTTPHeaders(opts.extraHTTPHeaders).catch(() => {});
      if (opts.storageState) await cdp.importStorageState(opts.storageState).catch(() => {});

      if (opts.url && opts.url !== 'about:blank') {
        await cdp.navigate(opts.url);
      }
    } catch (err) {
      if (targetId) this.pagesByTarget.delete(targetId);
      if (transport) {
        this.openTransports.delete(transport);
        try { cdp?.detach(); } catch { /* ignore */ }
        try { transport.detach(); } catch { /* ignore */ }
      }
      if (targetId) {
        await this.browserTransport.sendCommand('Target.closeTarget', { targetId }, undefined, 2_000).catch(() => {});
      }
      await disposeAutoContext();
      throw err;
    }

    const close = async (): Promise<void> => {
      this.pagesByTarget.delete(targetId);
      this.openTransports.delete(transport!);
      cdp!.detach();
      await this.browserTransport.sendCommand('Target.closeTarget', { targetId }, undefined, 2_500).catch(() => {});
      await disposeAutoContext();
    };
    return { targetId, browserContextId: effectiveContextId, transport, cdp, close };
  }

  /**
   * Fabrique une vue Shadow lecture-seule branchable directement dans `PoolShadow`
   * (partage le profil/cookies du navigateur sans Electron).
   */
  createShadowViewFactory(): (opts: { width: number; height: number }) => Promise<HeadlessShadowView> {
    return async ({ width, height }) => {
      if (this.closed) throw new Error('HeadlessBrowser déjà fermé');
      const created = (await this.browserTransport.sendCommand('Target.createTarget', {
        url: 'about:blank',
      })) as { targetId: string };
      const targetId = created.targetId;
      const pageWsUrl = `ws://127.0.0.1:${this.debugPort}/devtools/page/${targetId}`;
      const transport = await WebSocketCdpTransport.connect(pageWsUrl, 'about:blank');
      this.openTransports.add(transport);
      transport.attach();
      await transport.sendCommand('Page.enable', {}).catch(() => {});
      await transport.sendCommand('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      }).catch(() => {});

      let destroyed = false;
      let latestTitle = '';

      const waitLoad = (timeoutMs = 15_000): Promise<void> =>
        new Promise<void>((resolve) => {
          let done = false;
          const finish = (): void => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            unsub();
            resolve();
          };
          const timer = setTimeout(finish, timeoutMs);
          timer.unref?.();
          const unsub = transport.onMessage((method) => {
            if (method === 'Page.loadEventFired' || method === 'Page.frameStoppedLoading') {
              finish();
            }
          });
        });

      const view: HeadlessShadowView = {
        loadURL: async (url: string) => {
          if (destroyed) throw new Error('Vue Shadow détruite');
          const loaded = waitLoad(15_000);
          await transport.sendCommand('Page.navigate', { url });
          await loaded;
          try {
            const evalRes = (await transport.sendCommand('Runtime.evaluate', {
              expression: 'document.title || ""',
              returnByValue: true,
            })) as { result?: { value?: string } };
            latestTitle = String(evalRes?.result?.value ?? '');
            transport.setObservedTitle(latestTitle);
          } catch {
            /* ignore */
          }
        },
        getURL: () => transport.getURL(),
        getTitle: () => latestTitle || transport.getTitle(),
        sendCdp: (method, params) => transport.sendCommand(method, params ?? {}),
        onCdp: (handler) => transport.onMessage((method, params) => handler(method, params)),
        setSize: (w, h) => {
          void transport
            .sendCommand('Emulation.setDeviceMetricsOverride', {
              width: w,
              height: h,
              deviceScaleFactor: 1,
              mobile: false,
            })
            .catch(() => {});
        },
        destroy: () => {
          if (destroyed) return;
          destroyed = true;
          this.openTransports.delete(transport);
          transport.detach();
          void this.browserTransport.sendCommand('Target.closeTarget', { targetId }).catch(() => {});
        },
      };
      return view;
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    // Keep `this.cleanupHandle` registered until Chrome process tree is dead AND temp dirs are removed,
    // so an outer `process.exit()` timeout never bypasses `cleanupAllHeadlessSync()`!
    try {
      for (const t of this.openTransports) {
        try { t.detach(); } catch { /* ignore */ }
      }
      this.openTransports.clear();
      try {
        await this.browserTransport.sendCommand('Browser.close', {}, undefined, 800).catch(() => {});
      } catch {
        /* ignore */
      }
      this.browserTransport.detach();
      try { this.proc.stderr?.destroy(); } catch { /* ignore */ }
      if (this.launcherHandedOff && typeof this.liveBrowserPid === 'number' && this.liveBrowserPid > 1) {
        killProcessTree(this.liveBrowserPid, 'SIGTERM');
        const deadline = Date.now() + 700;
        while (Date.now() < deadline && isPidAlive(this.liveBrowserPid)) {
          await new Promise<void>((r) => {
            const t = setTimeout(r, 60);
            t.unref?.();
          });
        }
        if (isPidAlive(this.liveBrowserPid)) {
          killProcessTree(this.liveBrowserPid, 'SIGKILL');
        }
      } else {
        await new Promise<void>((resolve) => {
          if (this.proc.exitCode !== null || this.proc.killed) {
            resolve();
            return;
          }
          let settled = false;
          const finish = (): void => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            clearTimeout(hardTimer);
            resolve();
          };
          let hardTimer: ReturnType<typeof setTimeout> | undefined;
          const killTimer = setTimeout(() => {
            killProcessTree(this.proc.pid, 'SIGKILL');
            hardTimer = setTimeout(finish, 400);
            hardTimer.unref?.();
          }, 700);
          killTimer.unref?.();
          this.proc.once('exit', finish);
          killProcessTree(this.proc.pid, 'SIGTERM');
        });
      }
      this.proc.unref?.();
    } finally {
      disarmReaper(this.reaper);
      if (typeof this.proc.pid === 'number') ACTIVE_CHROME_PIDS.delete(this.proc.pid);
      if (typeof this.liveBrowserPid === 'number') ACTIVE_CHROME_PIDS.delete(this.liveBrowserPid);
      for (const dir of [this.tempProfileDir, this.tempDownloadDir, ...this.tempContextDownloadDirs]) {
        if (!dir) continue;
        ACTIVE_TEMP_DIRS.delete(path.resolve(dir));
        rmDirSyncRobust(dir, 5, 40);
      }
      this.tempContextDownloadDirs.clear();
      this.contextDownloadDirs.clear();
      this.contextIgnoreHttpsErrors.clear();
      this.cleanedUp = true;
      ACTIVE_HEADLESS_BROWSERS.delete(this.cleanupHandle);
      for (const fn of [...this.disconnectListeners]) {
        try { fn(); } catch { /* ignore */ }
      }
      this.disconnectListeners.clear();
    }
  }
}
