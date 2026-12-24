import {
  CdpSession,
  HeadlessBrowser,
  WebSocketCdpTransport,
  sleep,
  type CookieParam,
  type HeadlessContextOptions,
  type HeadlessPageHandle,
  type HeadlessPageOptions,
  type HttpPolicyStats,
  type PopupTargetInfo,
  type StorageState,
} from '@cyclade/cdp-core';
import { Cyclade1OnnxEngine, DEFAULT_MODEL_VERSION } from '../brain/cyclade1';
import type { CycladeWorld } from '../brain/world';
import { compileActionReviews } from './action-reviews';
import { CycladeError } from './errors';
import { FieldTaskQueue } from './field-tasks';
import { CycladePage } from './page';
import { assertSafeNavigationUrlWithDns } from './security';
import { buildNavGuardOptions } from './ssrf-guard';
import {
  assertLaunchPolicyOnly,
  fetchCdpJsonDirect,
  type CycladeBrowserEventMap,
  type CycladeBrowserLaunchOptions,
  type CycladePageOptions,
} from './types';

export interface CycladeContext {
  readonly id: string;
  readonly downloadDir: string;
  newPage(pageOpts?: Omit<HeadlessPageOptions, 'browserContextId'> & CycladePageOptions): Promise<CycladePage>;
  pages(): CycladePage[];
  storageState(): Promise<StorageState>;
  cookies(): Promise<CookieParam[]>;
  close(): Promise<void>;
}

function loadEnginePromise(opts: {
  engine?: Cyclade1OnnxEngine;
  onnxPath?: string;
  potionPackDir?: string;
  threads?: number;
  verifyIntegrity?: boolean;
  expectedSha256?: string;
}): Promise<Cyclade1OnnxEngine> {
  if (opts.engine) return Promise.resolve(opts.engine);
  const onnxPath = opts.onnxPath || Cyclade1OnnxEngine.resolveDefaultModelPath();
  if (!onnxPath) {
    const home = process.env.CYCLADE_HOME?.trim() || '~/.cyclade';
    throw new CycladeError(
      'INTERNAL_ERROR',
      `Cyclade-1 ONNX model not found (${home}/models/${DEFAULT_MODEL_VERSION}/cyclade-1-int8.onnx or CYCLADE1_ONNX_PATH). Run \`npx @cyclade/mcp pull\`.`,
    );
  }
  const potionPackDir = opts.potionPackDir ?? Cyclade1OnnxEngine.resolveDefaultPotionPackDir() ?? undefined;
  return Cyclade1OnnxEngine.load({
    onnxPath,
    potionPackDir,
    threads: opts.threads,
    verifyIntegrity: opts.verifyIntegrity,
    expectedSha256: opts.expectedSha256,
  });
}

/**
 * Cyclade Browser: a shared Chromium + `Cyclade-1` engine across all tabs and isolated multi-account contexts.
 */
export class CycladeBrowser {
  /** HTTP(S) decisions across this browser, including popups and workers. Null when disabled. */
  get httpPolicyStats(): HttpPolicyStats | null {
    return this.headless?.httpPolicyStats ?? null;
  }

  readonly engine: Cyclade1OnnxEngine;
  private readonly ownsEngine: boolean;
  private readonly headless: HeadlessBrowser | null;
  private readonly managedPages = new Map<string, CycladePage>();
  private readonly pageByTargetId = new Map<string, CycladePage>();
  private readonly defaultPageOpts: CycladePageOptions;
  private readonly fieldTasks?: FieldTaskQueue;
  private seq = 1;

  private constructor(
    engine: Cyclade1OnnxEngine,
    headless: HeadlessBrowser | null,
    defaultPageOpts: CycladePageOptions,
    ownsEngine = true,
    temporaryHeadless = false,
    private readonly applyReviews?: (world: CycladeWorld) => void,
  ) {
    this.engine = engine;
    this.ownsEngine = ownsEngine;
    this.headless = headless;
    this.defaultPageOpts = defaultPageOpts;
    if (temporaryHeadless) this.fieldTasks = new FieldTaskQueue();
  }

  static async launch(opts: CycladeBrowserLaunchOptions = {}): Promise<CycladeBrowser> {
    const applyReviews = opts.reviewActions === undefined ? undefined : compileActionReviews(opts.reviewActions);
    const ownsEngine = !opts.engine;
    const enginePromise = loadEnginePromise(opts);
    const [engineRes, headlessRes] = await Promise.allSettled([
      enginePromise,
      HeadlessBrowser.launch({
        httpPolicy: opts.httpPolicy,
        headless: opts.headless ?? true,
        userDataDir: opts.userDataDir,
        viewport: opts.viewport ?? { width: 1280, height: 800 },
        locale: opts.locale,
        timezoneId: opts.timezoneId,
        geolocation: opts.geolocation,
        proxy: opts.proxy,
        downloadDir: opts.downloadDir,
        ignoreHTTPSErrors: opts.ignoreHTTPSErrors,
        executablePath: opts.executablePath,
        extraArgs: opts.extraArgs,
        launchTimeoutMs: opts.launchTimeoutMs,
      }),
    ]);
    if (engineRes.status === 'rejected' || headlessRes.status === 'rejected') {
      if (headlessRes.status === 'fulfilled') {
        await headlessRes.value.close().catch(() => {});
      }
      if (engineRes.status === 'fulfilled' && ownsEngine) {
        await (engineRes.value as unknown as { dispose?: () => Promise<void> }).dispose?.().catch(() => {});
      }
      throw engineRes.status === 'rejected' ? engineRes.reason : (headlessRes as PromiseRejectedResult).reason;
    }
    const engine = engineRes.value;
    const headless = headlessRes.value;
    if (opts.httpPolicy !== undefined && !headless.httpPolicyStats) {
      await headless.close().catch(() => {});
      if (ownsEngine) await engine.dispose().catch(() => {});
      throw new Error('The installed CDP driver did not enable the HTTP policy.');
    }
    return new CycladeBrowser(
      engine,
      headless,
      {
        allowLocalhost: opts.allowLocalhost,
        allowedLoopbackOrigins: opts.allowedLoopbackOrigins,
        allowPrivateNetwork: opts.allowPrivateNetwork,
        allowedPrivateOrigins: opts.allowedPrivateOrigins,
        ignoreHTTPSErrors: opts.ignoreHTTPSErrors,
        captureCrops: opts.captureCrops,
        allowInvisibleOcr: opts.allowInvisibleOcr,
        showUnverifiedIconNames: opts.showUnverifiedIconNames,
        confirmCommit: opts.confirmCommit,
      },
      ownsEngine,
      opts.headless !== false && !opts.userDataDir,
      applyReviews,
    );
  }

  /** Attaches `Cyclade-1` directly to a remote Chromium CDP tab (`--remote-debugging-port`). */
  static async connectPage(
    cdpHttpOrWsUrl: string,
    opts: {
      engine?: Cyclade1OnnxEngine;
      onnxPath?: string;
      potionPackDir?: string;
      threads?: number;
      verifyIntegrity?: boolean;
      expectedSha256?: string;
      locale?: string;
      timezoneId?: string;
      geolocation?: { latitude: number; longitude: number; accuracy?: number };
    } & CycladePageOptions = {},
  ): Promise<{ browser: CycladeBrowser; page: CycladePage }> {
    assertLaunchPolicyOnly(opts);
    const ownsEngine = !opts.engine;
    const enginePromise = loadEnginePromise(opts);
    let wsUrl = cdpHttpOrWsUrl;
    const connect = async () => {
      if (!/^https?:\/\//i.test(wsUrl)) return WebSocketCdpTransport.connect(wsUrl);
      const listUrl = `${wsUrl.replace(/\/$/, '')}/json/list`;
      const targets = (await fetchCdpJsonDirect(listUrl)) as Array<{
        type?: string;
        webSocketDebuggerUrl?: string;
        url?: string;
      }>;
      const pg = Array.isArray(targets) ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) : undefined;
      if (!pg?.webSocketDebuggerUrl) {
        throw new CycladeError('INTERNAL_ERROR', `No CDP page target found at ${cdpHttpOrWsUrl}`);
      }
      wsUrl = pg.webSocketDebuggerUrl;
      return WebSocketCdpTransport.connect(wsUrl);
    };
    const [engineRes, transportRes] = await Promise.allSettled([enginePromise, connect()]);
    if (engineRes.status === 'rejected' || transportRes.status === 'rejected') {
      if (transportRes.status === 'fulfilled') {
        try {
          transportRes.value.detach();
        } catch {
          /* ignore */
        }
      }
      if (engineRes.status === 'fulfilled' && ownsEngine) {
        await (engineRes.value as unknown as { dispose?: () => Promise<void> }).dispose?.().catch(() => {});
      }
      throw engineRes.status === 'rejected' ? engineRes.reason : (transportRes as PromiseRejectedResult).reason;
    }
    const engine = engineRes.value;
    const transport = transportRes.value;
    const cdp = new CdpSession(transport);
    cdp.attach();
    await cdp.enableDomains();
    await cdp.setIgnoreHTTPSErrors(Boolean(opts.ignoreHTTPSErrors)).catch(() => {});
    if (opts.locale) await cdp.setLocale(opts.locale).catch(() => {});
    if (opts.timezoneId) await cdp.setTimezone(opts.timezoneId).catch(() => {});
    if (opts.geolocation) await cdp.setGeolocation(opts.geolocation).catch(() => {});
    await sleep(25);
    const remoteBlockedPorts = new Set<number>([9222, 9229]);
    try {
      const pNum = Number(new URL(wsUrl).port);
      if (Number.isInteger(pNum) && pNum > 0) remoteBlockedPorts.add(pNum);
    } catch {
      /* ignore */
    }
    const browser = new CycladeBrowser(engine, null, opts, ownsEngine);
    const id = `tab_${browser.seq++}`;
    const page = new CycladePage(
      id,
      cdp,
      engine,
      async () => {
        browser.managedPages.delete(id);
        transport.detach();
      },
      opts,
      undefined,
      remoteBlockedPorts,
    );
    browser.managedPages.set(id, page);
    return { browser, page };
  }

  /** Subscribe to browser-level events (`popup`, `disconnected`). */
  on<K extends keyof CycladeBrowserEventMap>(
    event: K,
    listener: (payload: CycladeBrowserEventMap[K]) => void,
  ): () => void {
    if (!this.headless) return () => {};
    if (event === 'popup') {
      return this.headless.onPopup(listener as (info: PopupTargetInfo) => void);
    }
    return this.headless.onDisconnected(listener as () => void);
  }

  private getBlockedLocalPorts(): Set<number> {
    const s = new Set<number>([9222, 9229]);
    const livePort = this.headless?.cdpPort;
    if (typeof livePort === 'number' && Number.isInteger(livePort) && livePort > 0) {
      s.add(livePort);
    }
    return s;
  }

  /** Returns the local CDP TCP port bound by the launched Chromium instance (or `null` for remote sessions). */
  get cdpPort(): number | null {
    return this.headless ? this.headless.cdpPort : null;
  }

  private createManagedPage(
    handle: HeadlessPageHandle,
    mergedPageOpts: CycladePageOptions,
    blockedPorts: Set<number>,
    browserContextId?: string,
    openerUrl?: string,
    onDispose?: (id: string) => void,
  ): CycladePage {
    const id = `tab_${this.seq++}`;
    this.fieldTasks?.register(handle.cdp);
    const cleanup = () => {
      onDispose?.(id);
      this.managedPages.delete(id);
      this.pageByTargetId.delete(handle.targetId);
    };
    const page = new CycladePage(
      id,
      handle.cdp,
      this.engine,
      async () => {
        cleanup();
        await handle.close();
      },
      mergedPageOpts,
      (permissions, origin) =>
        this.headless!.grantPermissions(permissions, {
          ...(browserContextId ? { browserContextId } : {}),
          origin,
        }),
      blockedPorts,
      openerUrl,
      this.applyReviews,
    );
    handle.cdp.on('close', cleanup);
    this.managedPages.set(id, page);
    this.pageByTargetId.set(handle.targetId, page);
    return page;
  }

  async newPage(opts: HeadlessPageOptions & CycladePageOptions = {}): Promise<CycladePage> {
    assertLaunchPolicyOnly(opts);
    if (!this.headless) throw new CycladeError('BROWSER_CLOSED', 'newPage() requires CycladeBrowser.launch()');
    const mergedPageOpts: CycladePageOptions = { ...this.defaultPageOpts, ...opts };
    const blockedPorts = this.getBlockedLocalPorts();
    const initialUrl = opts.url && opts.url !== 'about:blank' ? opts.url : undefined;
    if (initialUrl) {
      await assertSafeNavigationUrlWithDns(
        initialUrl,
        '',
        Boolean(mergedPageOpts.allowLocalhost),
        buildNavGuardOptions(mergedPageOpts, blockedPorts),
      );
    }
    const defVp = this.headless.getDefaultViewport();
    const handle: HeadlessPageHandle = await this.headless.newPage({
      width: opts.width ?? defVp.width,
      height: opts.height ?? defVp.height,
      url: 'about:blank',
      userAgent: opts.userAgent,
      locale: opts.locale,
      timezoneId: opts.timezoneId,
      geolocation: opts.geolocation,
      extraHTTPHeaders: opts.extraHTTPHeaders,
      storageState: opts.storageState,
      ignoreHTTPSErrors: opts.ignoreHTTPSErrors,
      captureConsole: opts.captureConsole,
    });
    const page = this.createManagedPage(handle, mergedPageOpts, blockedPorts, handle.browserContextId);
    if (initialUrl) {
      try {
        await page.goto(initialUrl);
      } catch (err) {
        await page.close().catch(() => {});
        throw err;
      }
    }
    return page;
  }

  /** Attaches a first-class `CycladePage` (with Anti-SSRF guard & Commit Gate) to a popup target from `on('popup')`. */
  async attachPopup(info: PopupTargetInfo, opts: CycladePageOptions = {}): Promise<CycladePage> {
    assertLaunchPolicyOnly(opts);
    if (!this.headless) throw new CycladeError('BROWSER_CLOSED', 'attachPopup() requires CycladeBrowser.launch()');
    const contextIgnoreHttps = this.headless.getContextIgnoreHTTPSErrors(info.browserContextId);
    const openerPage = info.openerId ? this.pageByTargetId.get(info.openerId) : undefined;
    const openerPolicy = openerPage?.getNavigationSecurityPolicy();
    const effectiveIgnoreHttps =
      opts.ignoreHTTPSErrors !== undefined ? Boolean(opts.ignoreHTTPSErrors) : contextIgnoreHttps;
    const mergedPageOpts: CycladePageOptions = {
      ...this.defaultPageOpts,
      ...(openerPolicy
        ? {
            allowLocalhost: openerPolicy.allowLocalhost,
            ...(openerPolicy.allowedLoopbackOrigins
              ? { allowedLoopbackOrigins: [...openerPolicy.allowedLoopbackOrigins] }
              : {}),
            ...(openerPolicy.allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
            ...(openerPolicy.allowedPrivateOrigins
              ? { allowedPrivateOrigins: [...openerPolicy.allowedPrivateOrigins] }
              : {}),
          }
        : {}),
      ...opts,
      ignoreHTTPSErrors: effectiveIgnoreHttps,
    };
    const blockedPorts = this.getBlockedLocalPorts();
    const openerUrl = openerPage?.getCurrentKnownUrl() ?? '';
    if (info.url && info.url !== 'about:blank' && info.url !== 'about:srcdoc') {
      // If a popup opens a same-origin `blob:http(s)://...` URL, verify its inner origin now and
      // let `verifyPopupNavigationSafe` below enforce `mimeType === 'application/pdf'` fail-closed!
      let precheckUrl = info.url;
      if (info.url.startsWith('blob:') && openerUrl) {
        try {
          const inner = new URL(info.url.slice(5));
          const base = new URL(openerUrl.startsWith('blob:') ? openerUrl.slice(5) : openerUrl);
          if ((inner.protocol === 'http:' || inner.protocol === 'https:') && inner.origin === base.origin) {
            precheckUrl = inner.origin;
          }
        } catch {
          /* fall through to assertSafeNavigationUrlWithDns which blocks malformed blob URLs */
        }
      }
      try {
        await assertSafeNavigationUrlWithDns(
          precheckUrl,
          openerUrl,
          Boolean(mergedPageOpts.allowLocalhost),
          buildNavGuardOptions(mergedPageOpts, blockedPorts),
        );
      } catch (err) {
        await this.headless.closeTarget(info.targetId).catch(() => {});
        throw err;
      }
    }
    const handle = await this.headless.attachPage(info.targetId, info.browserContextId);
    if (opts.ignoreHTTPSErrors !== undefined) {
      await handle.cdp.setIgnoreHTTPSErrors(effectiveIgnoreHttps).catch(() => {});
    }
    const page = this.createManagedPage(handle, mergedPageOpts, blockedPorts, info.browserContextId, openerUrl);
    try {
      await page.verifyPopupNavigationSafe(openerUrl);
    } catch (err) {
      await page.close().catch(() => {});
      throw err;
    }
    return page;
  }

  /** Creates an isolated multi-account browser context (isolated cookies, localStorage, proxy, and downloads). */
  async newContext(opts: HeadlessContextOptions & CycladePageOptions = {}): Promise<CycladeContext> {
    assertLaunchPolicyOnly(opts);
    if (!this.headless) throw new CycladeError('BROWSER_CLOSED', 'newContext() requires CycladeBrowser.launch()');
    const ctx = await this.headless.createContext(opts);
    const ctxPageDefaults: CycladePageOptions = {
      ...this.defaultPageOpts,
      ...(opts.allowLocalhost !== undefined ? { allowLocalhost: opts.allowLocalhost } : {}),
      ...(opts.allowedLoopbackOrigins !== undefined ? { allowedLoopbackOrigins: opts.allowedLoopbackOrigins } : {}),
      ...(opts.allowPrivateNetwork !== undefined ? { allowPrivateNetwork: opts.allowPrivateNetwork } : {}),
      ...(opts.allowedPrivateOrigins !== undefined ? { allowedPrivateOrigins: opts.allowedPrivateOrigins } : {}),
      ...(opts.ignoreHTTPSErrors !== undefined ? { ignoreHTTPSErrors: opts.ignoreHTTPSErrors } : {}),
      ...(opts.captureCrops !== undefined ? { captureCrops: opts.captureCrops } : {}),
      ...(opts.allowInvisibleOcr !== undefined ? { allowInvisibleOcr: opts.allowInvisibleOcr } : {}),
      ...(opts.showUnverifiedIconNames !== undefined ? { showUnverifiedIconNames: opts.showUnverifiedIconNames } : {}),
      ...(opts.confirmCommit !== undefined ? { confirmCommit: opts.confirmCommit } : {}),
      ...(opts.onCommitGate ? { onCommitGate: opts.onCommitGate } : {}),
      ...(opts.trace ? { trace: opts.trace } : {}),
      ...(opts.onBeforeAction ? { onBeforeAction: opts.onBeforeAction } : {}),
      ...(opts.onAfterAction ? { onAfterAction: opts.onAfterAction } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    };
    const ctxManaged = new Map<string, CycladePage>();

    return {
      id: ctx.browserContextId,
      downloadDir: ctx.downloadDir,
      newPage: async (
        pageOpts: Omit<HeadlessPageOptions, 'browserContextId'> & CycladePageOptions = {},
      ): Promise<CycladePage> => {
        assertLaunchPolicyOnly(pageOpts);
        const mergedPageOpts: CycladePageOptions = { ...ctxPageDefaults, ...pageOpts };
        const blockedPorts = this.getBlockedLocalPorts();
        const initialUrl = pageOpts.url && pageOpts.url !== 'about:blank' ? pageOpts.url : undefined;
        if (initialUrl) {
          await assertSafeNavigationUrlWithDns(
            initialUrl,
            '',
            Boolean(mergedPageOpts.allowLocalhost),
            buildNavGuardOptions(mergedPageOpts, blockedPorts),
          );
        }
        const defVp = this.headless!.getDefaultViewport();
        const handle = await ctx.newPage({
          width: pageOpts.width ?? defVp.width,
          height: pageOpts.height ?? defVp.height,
          ...pageOpts,
          url: 'about:blank',
        });
        const page = this.createManagedPage(
          handle,
          mergedPageOpts,
          blockedPorts,
          ctx.browserContextId,
          undefined,
          (pid) => ctxManaged.delete(pid),
        );
        ctxManaged.set(page.id, page);
        if (initialUrl) {
          try {
            await page.goto(initialUrl);
          } catch (err) {
            await page.close().catch(() => {});
            throw err;
          }
        }
        return page;
      },
      pages: () => [...ctxManaged.values()],
      storageState: async () => {
        const cookies = await ctx.cookies();
        const tabs = await Promise.all([...ctxManaged.values()].map((p) => p.cdp.exportStorageOrigins()));
        const origins = new Map<string, StorageState['origins'][number]>();
        for (const origin of tabs.flat()) {
          if (!origins.has(origin.origin)) origins.set(origin.origin, origin);
        }
        return { cookies, origins: [...origins.values()] };
      },
      cookies: ctx.cookies,
      close: async () => {
        for (const [pid, pg] of [...ctxManaged.entries()]) {
          ctxManaged.delete(pid);
          this.managedPages.delete(pid);
          await pg.close().catch(() => {});
        }
        await ctx.dispose();
      },
    };
  }

  pages(): CycladePage[] {
    return [...this.managedPages.values()];
  }

  async close(): Promise<void> {
    for (const p of [...this.managedPages.values()]) {
      await p.close().catch(() => {});
    }
    this.managedPages.clear();
    this.pageByTargetId.clear();
    if (this.headless) await this.headless.close().catch(() => {});
    if (this.ownsEngine) {
      await (this.engine as unknown as { dispose?: () => Promise<void> }).dispose?.().catch(() => {});
    }
  }
}
