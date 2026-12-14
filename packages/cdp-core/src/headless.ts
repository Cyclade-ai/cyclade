/**
 * Lanceur Chromium Headless pur (WebSocket CDP, zéro Electron).
 *
 * Sert simultanément :
 *   - à la Data Factory Cyclade-1 (ferme headless CPU haute cadence),
 *   - aux benchmarks SOTA (WebArena-Verified, Online-Mind2Web, 6 écosystèmes),
 *   - au déploiement serveur / VPC souverain,
 *   - aux vues `PoolShadow` en mode headless sans Electron.
 */

import { spawn, type ChildProcess } from 'node:child_process';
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
  /** Taille de viewport initiale des pages créées (défaut `1440×900`). */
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

const CANDIDATE_BINARIES: Record<string, string[]> = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ],
  linux: [
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/snap/bin/chromium',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
};

export function findChromiumBinary(explicitPath?: string): string {
  const configuredSource = explicitPath
    ? { label: 'executablePath', value: explicitPath }
    : process.env.CYCLADE_CHROMIUM_PATH
      ? { label: 'CYCLADE_CHROMIUM_PATH', value: process.env.CYCLADE_CHROMIUM_PATH }
      : process.env.CYCLADE_CHROME_PATH
        ? { label: 'CYCLADE_CHROME_PATH', value: process.env.CYCLADE_CHROME_PATH }
        : process.env.CHROME_PATH
          ? { label: 'CHROME_PATH', value: process.env.CHROME_PATH }
          : null;
  if (configuredSource) {
    if (!fs.existsSync(configuredSource.value)) {
      throw new Error(
        `Configured Chromium binary (${configuredSource.label}="${configuredSource.value}") does not exist.`,
      );
    }
    return configuredSource.value;
  }
  const list = CANDIDATE_BINARIES[process.platform] ?? [];
  for (const candidate of list) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `No Chrome/Chromium binary detected (platform=${process.platform}). Set CYCLADE_CHROMIUM_PATH or install Chrome/Chromium.`,
  );
}

/** Global zombie-process registry so SIGTERM/SIGINT/process exit never orphan Chromium or `/tmp/cyclade-*`. */
const ACTIVE_HEADLESS_BROWSERS = new Set<{ cleanupSync: () => void }>();
let processCleanupHooksRegistered = false;

function cleanupAllHeadlessSync(): void {
  for (const entry of [...ACTIVE_HEADLESS_BROWSERS]) {
    try { entry.cleanupSync(); } catch { /* ignore */ }
  }
  ACTIVE_HEADLESS_BROWSERS.clear();
}

function ensureProcessCleanupHooks(): void {
  if (processCleanupHooksRegistered) return;
  processCleanupHooksRegistered = true;
  process.on('exit', cleanupAllHeadlessSync);
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
    process.on(sig, () => {
      cleanupAllHeadlessSync();
      // Only exit if no host signal handler is registered beyond ours
      if (process.listenerCount(sig) <= 1) {
        process.exit(code);
      }
    });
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
  private readonly tempContextDownloadDirs = new Set<string>();
  private readonly activeDownloads = new Map<string, { guid: string; filename: string; url: string; dir: string; targetId?: string; browserContextId?: string; at: number }>();
  private readonly popupListeners = new Set<(info: PopupTargetInfo) => void>();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly cleanupHandle: { cleanupSync: () => void };
  private closed = false;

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

    ensureProcessCleanupHooks();
    this.cleanupHandle = {
      cleanupSync: () => {
        try {
          if (this.proc.exitCode === null && !this.proc.killed) this.proc.kill('SIGKILL');
        } catch { /* ignore */ }
        for (const d of [this.tempProfileDir, this.tempDownloadDir, ...this.tempContextDownloadDirs]) {
          if (!d) continue;
          try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
        }
        this.tempContextDownloadDirs.clear();
      },
    };
    ACTIVE_HEADLESS_BROWSERS.add(this.cleanupHandle);

    this.proc.once('exit', () => {
      const wasOpen = !this.closed;
      this.closed = true;
      ACTIVE_HEADLESS_BROWSERS.delete(this.cleanupHandle);
      // Always clean up temporary profile/download directories even on unexpected SIGKILL/OOM exit
      for (const d of [this.tempProfileDir, this.tempDownloadDir, ...this.tempContextDownloadDirs]) {
        if (!d) continue;
        try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
      }
      this.tempContextDownloadDirs.clear();
      if (wasOpen) {
        for (const fn of [...this.disconnectListeners]) {
          try { fn(); } catch { /* ignore */ }
        }
      }
    });

    // Listen for downloads (`Browser.downloadWillBegin` / `downloadProgress`) and popups (`Target.targetCreated`)
    this.browserTransport.onMessage((method, p) => {
      if (method === 'Browser.downloadWillBegin') {
        const guid = String(p.guid ?? '');
        const filename = path.basename(String(p.suggestedFilename || `download-${Date.now()}`));
        const url = String(p.url ?? '');
        const frameId = typeof p.frameId === 'string' ? p.frameId : undefined;
        // Strict cross-context isolation: NEVER attribute an unknown-frame download across isolated browser contexts!
        let pageEntry = frameId ? this.pagesByTarget.get(frameId) : undefined;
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
            at: Date.now(),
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
    const tempDir = opts.userDataDir ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-chrome-'));
    const profileDir = opts.userDataDir ?? tempDir!;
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
    fs.mkdirSync(downloadDir, { recursive: true });
    const vp = opts.viewport ?? { width: 1440, height: 900 };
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

    const args = [
      ...(headless ? ['--headless=new'] : []),
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${profileDir}`,
      `--window-size=${vp.width},${vp.height}`,
      ...(cleanLocale ? [`--lang=${cleanLocale}`] : []),
      ...(opts.proxy?.server ? [`--proxy-server=${opts.proxy.server}`] : []),
      ...(opts.proxy?.bypass ? [`--proxy-bypass-list=${opts.proxy.bypass}`] : []),
      ...(opts.ignoreHTTPSErrors ? ['--ignore-certificate-errors'] : []),
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=Translate,BackForwardCache,AcceptCHFrame',
      '--disable-popup-blocking',
      ...gpuArgs,
      '--disable-dev-shm-usage',
      '--disable-background-networking',
      '--renderer-process-limit=6',
      '--password-store=basic',
      '--use-mock-keychain',
      ...(shouldAddLinuxNoSandbox(userExtraArgs) ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
      ...userExtraArgs,
      'about:blank',
    ];

    const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const cleanupOnLaunchError = (): void => {
      try { if (proc.exitCode === null && !proc.killed) proc.kill('SIGKILL'); } catch { /* ignore */ }
      try { proc.stderr?.destroy(); } catch { /* ignore */ }
      if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ } }
      if (tempDlDir) { try { fs.rmSync(tempDlDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    };

    let wsBrowserUrl: string;
    try {
      wsBrowserUrl = await new Promise<string>((resolve, reject) => {
        let buf = '';
        let done = false;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          try { proc.kill('SIGKILL'); } catch { /* ignore */ }
          reject(new Error(`Headless Chromium launch timed out (${timeoutMs} ms). stderr:\n${buf.slice(-800)}`));
        }, timeoutMs);
        timer.unref?.();

        proc.stderr?.on('data', (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          const m = /DevTools listening on (ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/[^\s]+)/.exec(buf);
          if (m && !done) {
            done = true;
            clearTimeout(timer);
            resolve(m[1]);
          }
        });

        proc.once('exit', (code, signal) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(new Error(`Chromium exited prematurely (code=${code}, signal=${signal}). stderr:\n${buf.slice(-800)}`));
        });
      });
    } catch (err) {
      cleanupOnLaunchError();
      throw err;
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
      return new HeadlessBrowser(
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
      );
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
    if (tempCtxDl) this.tempContextDownloadDirs.add(tempCtxDl);
    fs.mkdirSync(dlDir, { recursive: true });
    this.contextDownloadDirs.set(browserContextId, dlDir);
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
          ignoreHTTPSErrors: ctxOpts.ignoreHTTPSErrors,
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
        await this.browserTransport
          .sendCommand('Target.disposeBrowserContext', { browserContextId }, undefined, 3_000)
          .catch(() => {});
        if (tempCtxDl) {
          this.tempContextDownloadDirs.delete(tempCtxDl);
          try { fs.rmSync(tempCtxDl, { recursive: true, force: true }); } catch { /* ignore */ }
        }
      },
    };
  }

  /** Creates an isolated page and returns a ready-to-use `CdpSession`. */
  async newPage(opts: HeadlessPageOptions = {}): Promise<HeadlessPageHandle> {
    if (this.closed) throw new Error('HeadlessBrowser is already closed');
    const width = opts.width ?? this.defaultViewport.width;
    const height = opts.height ?? this.defaultViewport.height;
    const created = (await this.browserTransport.sendCommand('Target.createTarget', {
      url: 'about:blank',
      ...(opts.browserContextId ? { browserContextId: opts.browserContextId } : {}),
    })) as { targetId: string };
    const targetId = created.targetId;
    const pageWsUrl = `ws://127.0.0.1:${this.debugPort}/devtools/page/${targetId}`;
    let transport: WebSocketCdpTransport | null = null;
    let cdp: CdpSession | null = null;
    try {
      transport = await WebSocketCdpTransport.connect(pageWsUrl, 'about:blank');
      this.openTransports.add(transport);
      cdp = new CdpSession(transport);
      cdp.attach();
      this.pagesByTarget.set(targetId, { cdp, browserContextId: opts.browserContextId });
      await cdp.enableDomains();
      if (opts.captureConsole) await cdp.ensureRuntime().catch(() => {});
      if (opts.ignoreHTTPSErrors ?? this.ignoreHTTPSErrors) {
        await cdp.send('Security.setIgnoreCertificateErrors', { ignore: true }).catch(() => {});
      }
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      }).catch(() => {});
      await this.applyPageEmulation(transport, cdp, opts);
      if (opts.extraHTTPHeaders) await cdp.setExtraHTTPHeaders(opts.extraHTTPHeaders).catch(() => {});
      if (opts.storageState) await cdp.importStorageState(opts.storageState).catch(() => {});

      if (opts.url && opts.url !== 'about:blank') {
        await cdp.navigate(opts.url);
      }
    } catch (err) {
      this.pagesByTarget.delete(targetId);
      if (transport) {
        this.openTransports.delete(transport);
        try { cdp?.detach(); } catch { /* ignore */ }
        try { transport.detach(); } catch { /* ignore */ }
      }
      await this.browserTransport.sendCommand('Target.closeTarget', { targetId }, undefined, 2_000).catch(() => {});
      throw err;
    }

    const close = async (): Promise<void> => {
      this.pagesByTarget.delete(targetId);
      this.openTransports.delete(transport!);
      cdp!.detach();
      await this.browserTransport.sendCommand('Target.closeTarget', { targetId }, undefined, 2_500).catch(() => {});
    };
    return { targetId, browserContextId: opts.browserContextId, transport, cdp, close };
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
    ACTIVE_HEADLESS_BROWSERS.delete(this.cleanupHandle);
    for (const t of this.openTransports) {
      try { t.detach(); } catch { /* ignore */ }
    }
    this.openTransports.clear();
    try {
      await this.browserTransport.sendCommand('Browser.close', {}, undefined, 2_500).catch(() => {});
    } catch {
      /* ignore */
    }
    this.browserTransport.detach();
    try { this.proc.stderr?.destroy(); } catch { /* ignore */ }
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
        try { this.proc.kill('SIGKILL'); } catch { /* ignore */ }
        // Wait briefly for OS exit after SIGKILL before deleting tempProfileDir
        hardTimer = setTimeout(finish, 600);
        hardTimer.unref?.();
      }, 2_000);
      killTimer.unref?.();
      this.proc.once('exit', finish);
      try { this.proc.kill('SIGTERM'); } catch { /* ignore */ }
    });
    this.proc.unref?.();
    for (const dir of [this.tempProfileDir, this.tempDownloadDir, ...this.tempContextDownloadDirs]) {
      if (!dir) continue;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    this.tempContextDownloadDirs.clear();
    this.contextDownloadDirs.clear();
    for (const fn of [...this.disconnectListeners]) {
      try { fn(); } catch { /* ignore */ }
    }
    this.disconnectListeners.clear();
  }
}
