import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import type { WebSocketCdpTransport } from '../transport';
import type { CdpSession, CookieParam, StorageState } from '../cdp';
import type { HttpPolicy } from '../http-policy';

export interface HeadlessLaunchOptions {
  /** Browser-wide HTTP(S) filter for a fresh profile. Only literal true permits a request in a custom policy. */
  httpPolicy?: HttpPolicy;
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
  cookies(): Promise<CookieParam[]>;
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

export function shouldAddLinuxNoSandbox(extraArgs?: string[]): boolean {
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
