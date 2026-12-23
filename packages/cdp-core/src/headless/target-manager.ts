import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { WebSocketCdpTransport } from '../transport';
import { CdpSession, hasObfuscatedDownloadFilename, sanitizeDownloadFilename, type CookieParam, type DownloadRecord } from '../cdp';
import { installHttpPolicy, type HttpPolicyStats } from '../http-policy';
import {
  detectBrowserBrand,
  findChromiumBinary,
  parseDevToolsActivePortContent,
  shouldAddLinuxNoSandbox,
  type HeadlessContextHandle,
  type HeadlessContextOptions,
  type HeadlessLaunchOptions,
  type HeadlessPageHandle,
  type HeadlessPageOptions,
  type PopupTargetInfo,
} from './launcher';
import {
  ACTIVE_CHROME_PIDS,
  ACTIVE_HEADLESS_BROWSERS,
  ACTIVE_TEMP_DIRS,
  EXTRA_DIRS_FILE,
  disarmReaper,
  ensureProcessCleanupHooks,
  isPidAlive,
  killProcessTree,
  rmDirSyncRobust,
  scanLiveCycladeChromeProcesses,
  spawnPosixReaper,
  writeOwnerMeta,
  type ReaperHandle,
} from './profile';

/** Instance Chromium headless pilotée exclusivement via WebSocket CDP. */
export class HeadlessBrowser {
  private policyStats?: HttpPolicyStats;

  /** Snapshot of browser-wide HTTP decisions, or null when the filter is off. */
  get httpPolicyStats(): HttpPolicyStats | null {
    return this.policyStats ? { ...this.policyStats } : null;
  }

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
  private popupSetup?: Promise<void>;
  private readonly popupSessions = new Map<string, string>();
  private readonly contextDownloadDirs = new Map<string, string>();
  private readonly contextIgnoreHttpsErrors = new Map<string, boolean>();
  private readonly tempContextDownloadDirs = new Set<string>();
  private readonly activeDownloads = new Map<string, { guid: string; filename: string; suspiciousFilename?: boolean; url: string; dir: string; targetId?: string; browserContextId?: string; at: number }>();
  private readonly popupListeners = new Set<(info: PopupTargetInfo) => void>();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly cleanupHandle: { cleanupSync: () => void };
  private readonly reaper: ReaperHandle | null;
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
    reaper: ReaperHandle | null = null,
    extraDirsFile: string | null = null,
    liveBrowserPid?: number,
    launcherHandedOff = false,
    private readonly separatePageWindows = false,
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
          } else if (this.proc.exitCode === null && this.proc.signalCode === null && !this.proc.killed) {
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
    this.browserTransport.onMessage((method, p, session) => {
      if (session) return;
      if (method === 'Target.attachedToTarget' && p.waitingForDebugger === true && typeof p.sessionId === 'string') {
        void this.resumeNewPage(p.sessionId, p.targetInfo as Partial<PopupTargetInfo> | undefined);
        return;
      }
      if (method === 'Target.targetDestroyed' && typeof p.targetId === 'string') {
        this.popupSessions.delete(p.targetId);
      }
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
        const rawSuggested = String(p.suggestedFilename || '');
        const suspiciousFilename = hasObfuscatedDownloadFilename(rawSuggested);
        const filename = sanitizeDownloadFilename(rawSuggested, `download-${now}`);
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
          // No isolated `newContext()` exists: all attached tabs/popups share the default browser context
          // (even when Chromium assigns a non-empty default `browserContextId` string to attached popups).
          const allPages = [...this.pagesByTarget.values()];
          pageEntry = allPages[allPages.length - 1];
        }
        const dir = (pageEntry?.browserContextId && this.contextDownloadDirs.get(pageEntry.browserContextId)) || this.downloadDir;
        if (guid) {
          this.activeDownloads.set(guid, {
            guid,
            filename,
            ...(suspiciousFilename ? { suspiciousFilename: true } : {}),
            url,
            dir,
            targetId: frameId,
            browserContextId: pageEntry?.browserContextId,
            at: now,
          });
        }
        pageEntry?.cdp.recordDownload({
          ...(guid ? { guid } : {}),
          filename,
          ...(suspiciousFilename ? { suspiciousFilename: true } : {}),
          path: path.join(dir, guid || filename),
          bytes: 0,
          state: 'progressing',
          mime: '',
          at: now,
          site: url,
        });
      } else if (method === 'Browser.downloadProgress') {
        const guid = String(p.guid ?? '');
        const state = String(p.state ?? 'inProgress');
        const info = this.activeDownloads.get(guid);
        if (!info) return;
        const bytes = Number(p.receivedBytes ?? 0);
        const resolveDownloadPage = () => {
          let targetPage = info.targetId ? this.pagesByTarget.get(info.targetId) : undefined;
          if (!targetPage && info.targetId) {
            for (const entry of this.pagesByTarget.values()) {
              if (entry.cdp.getMainFrameId() === info.targetId) {
                targetPage = entry;
                break;
              }
            }
          }
          if (!targetPage && info.browserContextId && this.contextDownloadDirs.has(info.browserContextId)) {
            targetPage = [...this.pagesByTarget.values()].find((e) => e.browserContextId === info.browserContextId);
          } else if (!targetPage && this.contextDownloadDirs.size === 0 && this.pagesByTarget.size > 0) {
            const allPages = [...this.pagesByTarget.values()];
            targetPage = allPages[allPages.length - 1];
          }
          return targetPage;
        };
        if (state === 'inProgress') {
          if (bytes > 0) {
            resolveDownloadPage()?.cdp.recordDownload({
              guid,
              filename: info.filename,
              ...(info.suspiciousFilename ? { suspiciousFilename: true } : {}),
              path: path.join(info.dir, guid),
              bytes,
              state: 'progressing',
              mime: '',
              at: info.at,
              site: info.url,
            });
          }
        } else if (state === 'completed' || state === 'canceled') {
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
            guid,
            filename: info.filename,
            ...(info.suspiciousFilename ? { suspiciousFilename: true } : {}),
            path: finalPath,
            bytes: fs.existsSync(finalPath) ? fs.statSync(finalPath).size : bytes,
            state: state === 'completed' ? 'completed' : 'cancelled',
            mime: '',
            at: info.at,
            site: info.url,
          };
          resolveDownloadPage()?.cdp.recordDownload(rec);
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
    const policy = opts.httpPolicy;
    if (policy !== undefined) {
      if (policy !== 'safe-methods' && typeof policy !== 'function') {
        throw new TypeError('httpPolicy must be "safe-methods" or a synchronous host function.');
      }
      if (opts.userDataDir !== undefined) throw new TypeError('httpPolicy requires a fresh browser profile.');
    }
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
      try { if (proc.exitCode === null && proc.signalCode === null && !proc.killed) killProcessTree(proc.pid, 'SIGKILL'); } catch { /* ignore */ }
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
      const policyStats = policy !== undefined ? await installHttpPolicy(browserTransport, policy) : undefined;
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
        headless && process.platform === 'linux',
      );
      ACTIVE_HEADLESS_BROWSERS.delete(provisionalHandle);
      if (policyStats) {
        inst.policyStats = policyStats;
        // A live page must not continue running under an apparently active
        // policy if the separate browser-level CDP connection goes away.
        browserTransport.onDetach(() => { void inst.close().catch(() => {}); });
        if (!browserTransport.isAttached()) {
          await inst.close();
          throw new Error('Chromium disconnected while installing the HTTP policy.');
        }
      }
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

  // An opt-in popup may negotiate TLS before attachPopup() gets a chance
  // to connect. Pause only page targets. A browser without an opt-in page
  // never enables auto-attach. Never set a browser-wide certificate exception.
  private preparePopupSessions(): Promise<void> {
    return this.popupSetup ??= this.browserTransport.sendCommand('Target.setAutoAttach', {
      autoAttach: true, flatten: true, waitForDebuggerOnStart: true,
      filter: [{ type: 'page' }, { exclude: true }],
    }, undefined, 3_000).then(() => {});
  }

  private async resumeNewPage(sessionId: string, info?: Partial<PopupTargetInfo>): Promise<void> {
    const opener = info?.openerId ? this.pagesByTarget.get(info.openerId) : undefined;
    try {
      if (info?.targetId && opener?.cdp.getIgnoreHTTPSErrors() &&
          (!opener.browserContextId || opener.browserContextId === info.browserContextId) &&
          this.getContextIgnoreHTTPSErrors(info.browserContextId)) {
        this.popupSessions.set(info.targetId, sessionId);
        await this.browserTransport.sendCommand('Security.setIgnoreCertificateErrors', { ignore: true }, sessionId, 1_000);
      }
    } catch {
      // The target may have closed before the first navigation.
    } finally {
      try {
        await this.browserTransport.sendCommand('Runtime.runIfWaitingForDebugger', {}, sessionId, 1_000);
      } catch {
        // Do not leave an unrelated page paused if the command timed out.
        if (info?.targetId) this.popupSessions.delete(info.targetId);
        await this.browserTransport.sendCommand('Target.detachFromTarget', { sessionId }, undefined, 1_000)
          .catch(() => { /* Target already closed. */ });
      }
    }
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
      // Hand over to the page session, including any stricter host override.
      const sessionId = this.popupSessions.get(targetId);
      if (sessionId) {
        this.popupSessions.delete(targetId);
        await this.browserTransport.sendCommand('Target.detachFromTarget', { sessionId }, undefined, 1_000);
      }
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
    const ctxPages = new Set<HeadlessPageHandle>();
    let tempCtxDl: string | null = null;
    let closing: Promise<void> | undefined;
    const dispose = () => closing ??= (async () => {
      await Promise.all([...ctxPages].map(p => p.close().catch(() => {})));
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
    })();
    const ctxIgnoreHttps = ctxOpts.ignoreHTTPSErrors ?? this.ignoreHTTPSErrors;
    let dlDir: string;
    try {
      // Install shared cookies before any concurrent tab can issue its first request.
      if (ctxOpts.storageState?.cookies.length) {
        await this.browserTransport.sendCommand('Storage.setCookies', {
          browserContextId, cookies: ctxOpts.storageState.cookies,
        });
      }
      tempCtxDl = ctxOpts.downloadDir ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'cyclade-ctx-dl-'));
      dlDir = ctxOpts.downloadDir ?? tempCtxDl!;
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
      this.contextIgnoreHttpsErrors.set(browserContextId, ctxIgnoreHttps);
      await this.browserTransport.sendCommand('Browser.setDownloadBehavior', {
        behavior: 'allowAndName', browserContextId, downloadPath: dlDir, eventsEnabled: true,
      });
    } catch (err) {
      await dispose();
      throw err;
    }

    // Only the first tab hydrates per-origin storage. Never replay it after logout.
    let pendingOrigins = ctxOpts.storageState?.origins;
    return {
      browserContextId,
      downloadDir: dlDir,
      cookies: async () => {
        if (closing) throw new Error('Browser context is closed');
        const result = await this.browserTransport.sendCommand('Storage.getCookies', { browserContextId }) as {
          cookies: CookieParam[];
        };
        return result.cookies;
      },
      newPage: async (pageOpts = {}) => {
        if (closing) throw new Error('Browser context is closed');
        const origins = pendingOrigins;
        pendingOrigins = undefined;
        const merged: HeadlessPageOptions = {
          userAgent: ctxOpts.userAgent,
          locale: ctxOpts.locale,
          timezoneId: ctxOpts.timezoneId,
          geolocation: ctxOpts.geolocation,
          extraHTTPHeaders: ctxOpts.extraHTTPHeaders,
          ignoreHTTPSErrors: ctxIgnoreHttps,
          ...pageOpts,
          browserContextId,
          storageState: pageOpts.storageState ?? (origins?.length ? { cookies: [], origins } : undefined),
        };
        const h = await this.newPage(merged).catch(err => {
          if (origins && !closing) pendingOrigins = origins;
          throw err;
        });
        if (closing) {
          await h.close().catch(() => {});
          throw new Error('Browser context closed while opening a page');
        }
        ctxPages.add(h);
        h.cdp.on('close', () => { ctxPages.delete(h); });
        return h;
      },
      dispose,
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
      if (effectiveIgnoreHttps) await this.preparePopupSessions();
      const created = (await this.browserTransport.sendCommand('Target.createTarget', {
        url: 'about:blank',
        // On Linux headless Chromium, a background tab can stall captureScreenshot
        // and lose the next mouse event even with focus emulation. Give each
        // page its own rendering surface without switching focus between jobs.
        ...(this.separatePageWindows ? { newWindow: true } : {}),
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
      if (opts.extraHTTPHeaders) await cdp.setExtraHTTPHeaders(opts.extraHTTPHeaders);
      if (opts.storageState) await cdp.importStorageState(opts.storageState);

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
      this.popupSessions.clear();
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
          await new Promise<void>((r) => setTimeout(r, 60));
        }
        if (isPidAlive(this.liveBrowserPid)) {
          killProcessTree(this.liveBrowserPid, 'SIGKILL');
        }
      } else {
        await new Promise<void>((resolve) => {
          // A host signal can reap Chromium while Browser.close is pending.
          // In that case exit has fired with signalCode and a null exitCode.
          if (this.proc.exitCode !== null || this.proc.signalCode !== null) {
            resolve();
            return;
          }
          let settled = false;
          const finish = (): void => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            clearTimeout(hardTimer);
            this.proc.off('exit', finish);
            resolve();
          };
          let hardTimer: ReturnType<typeof setTimeout> | undefined;
          const killTimer = setTimeout(() => {
            killProcessTree(this.proc.pid, 'SIGKILL');
            hardTimer = setTimeout(finish, 400);
          }, 700);
          // Keep the bounded shutdown alive even if the last socket just closed.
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
