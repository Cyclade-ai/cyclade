/**
 * Thin `CdpSession` facade — transport lifecycle, isolated-world caching with
 * event-driven eviction (`Runtime.executionContextDestroyed`,
 * `Runtime.executionContextsCleared`, `Page.frameNavigated`), and delegation
 * to the 5 focused `cdp/` sub-modules.
 */

import type { ContactNodeState, NodeRef } from '@cyclade/shared-types';
import {
  ElectronCdpTransport,
  isCdpTransport,
  type CdpTransport,
  type ElectronWebContentsLike,
} from './transport';
import {
  bringIntoView as bringIntoViewImpl,
  readControlContactState as readControlContactStateImpl,
} from './cdp/dom-eval';
import {
  backendChainAt as backendChainAtImpl,
  callOnNode as callOnNodeImpl,
} from './cdp/frames-oopif';
import {
  clickNode as clickNodeImpl,
  pressKey as pressKeyImpl,
  setFileInput as setFileInputImpl,
  typeTextNode as typeTextNodeImpl,
  wheelScroll as wheelScrollImpl,
} from './cdp/input-dispatch';
import {
  buildStorageHydrationScript,
  compileRouteMatcher,
  enableCdpDomains,
  exportStorageOrigins as exportStorageOriginsImpl,
  handleCdpEvent,
  SANS_SONDE_RE,
  syncFetchInterception as syncFetchInterceptionImpl,
} from './cdp/lifecycle';
import {
  mutationEpoch as mutationEpochImpl,
  navigatePage as navigatePageImpl,
  waitForChangeDom as waitForChangeDomImpl,
  waitSettledDom as waitSettledDomImpl,
} from './cdp/navigation';
import {
  CHROME_PDF_VIEWER_EXT_PREFIX,
  OOPIF_PROBE_MS,
  type CdpHost,
  type CdpNetworkTap,
  type CdpSend,
  type CdpSessionEventMap,
  type ConsoleEntry,
  type CookieParam,
  type DialogHandler,
  type DialogRecord,
  type DownloadRecord,
  type NavigationGuard,
  type NetEntry,
  type OopifOwnerEntry,
  type RouteEntry,
  type RouteHandler,
  type RouteMatcher,
  type StorageOriginState,
  type StorageState,
  type TabEvent,
} from './cdp/types';

export {
  BlockedClickError,
  CHROME_PDF_VIEWER_EXT_PREFIX,
  FieldFocusError,
  HORS_DE_LA_PAGE,
  PANNEAU_FERME,
  mkRef,
  modificateursCdp,
  pointDrifted,
  sanitizeDownloadFilename,
  hasObfuscatedDownloadFilename,
  sleep,
  type CdpNetworkTap,
  type CdpSend,
  type CdpSessionEventMap,
  type ConsoleEntry,
  type CookieParam,
  type DialogHandler,
  type DialogRecord,
  type DownloadRecord,
  type InterceptedRequest,
  type NavigationGuard,
  type NetEntry,
  type Perceivable,
  type RouteHandler,
  type RouteMatcher,
  type StorageOriginState,
  type StorageState,
  type TabEvent,
} from './cdp/types';

export class CdpSession {
  readonly transport: CdpTransport;
  private unsubMsg: (() => void) | null = null;
  private unsubDetach: (() => void) | null = null;
  acceptDialogs = false;
  private dialogHandler: DialogHandler | null = null;
  dialogTimeoutMs = 5000;
  dialogs: DialogRecord[] = [];
  private readonly consumedDialogs = new WeakSet<DialogRecord>();
  console: ConsoleEntry[] = [];
  network: NetEntry[] = [];
  downloads: DownloadRecord[] = [];
  downloadSeq = 0;
  tabEvents: TabEvent[] = [];
  private readonly eventListeners = new Map<keyof CdpSessionEventMap, Set<(payload: unknown) => void>>();
  private readonly routes: RouteEntry[] = [];
  private navigationGuard: NavigationGuard | null = null;
  private socketSsrfProtection: { blockedUrlPatterns: string[]; guardScript: string } | null = null;
  private socketGuardScriptId: string | null = null;
  private handleProxyAuth = false;
  private ignoreHttpsErrors = false;
  private fetchEnabled = false;
  private fetchMode: 'off' | 'auth' | 'doc' | 'all' = 'off';
  private closeEmitted = false;
  private readonly consumedDownloads = new WeakSet<DownloadRecord>();
  private readonly surfacedDownloadState = new Map<string, string>();
  private readonly pendingStorageOrigins = new Map<string, StorageOriginState>();
  private storageHydrationScriptId: string | null = null;
  lastMainDocStatus: number | null = null;
  lastMainDocError: string | null = null;
  mainFrameMimeType = '';
  private readonly childFrameMimes = new Map<string, string>();
  private readonly pdfViewerOopifSessions = new Set<string>();
  private readonly netById = new Map<string, NetEntry>();
  navEpoch = 0;
  hardNavEpoch = 0;
  lastUrl = '';
  lastWindowOpenUrl = '';
  private mainFrameId: string | null = null;
  private networkTap: CdpNetworkTap | null = null;
  private readonly oopif = new Map<string, string>();
  private readonly oopifOwnerCache = new Map<string, OopifOwnerEntry>();
  private readonly deadOopifSessions = new Set<string>();
  private readonly isolatedWorlds = new Map<string, number>();
  private readonly isolatedWorldPending = new Map<string, Promise<number>>();
  private isolatedWorldEpoch = 0;
  private runtimeWanted = false;
  private detached = false;
  private readonly enVol = new Set<() => void>();
  private readonly pendingDownloadCancels = new Set<() => void>();
  private vivante = false;
  private muetteDepuis = 0;
  private sonde: Promise<boolean> | null = null;
  private closed = false;
  private reattaching: Promise<void> | null = null;

  constructor(target: CdpTransport | ElectronWebContentsLike) {
    this.transport = isCdpTransport(target) ? target : new ElectronCdpTransport(target);
  }

  get runtimeIsWanted(): boolean {
    return this.runtimeWanted;
  }

  setNetworkTap(tap: CdpNetworkTap | null): void {
    this.networkTap = tap;
  }

  dispatchMouse(type: string, x: number, y: number, extra: Record<string, unknown> = {}): Promise<unknown> {
    const timeoutMs = this.dialogHandler ? Math.max(15_000, this.dialogTimeoutMs + 5_000) : undefined;
    return this.send('Input.dispatchMouseEvent', { type, x, y, ...extra }, timeoutMs);
  }

  private get gone(): boolean {
    if (this.closed) return true;
    try {
      return this.transport.isDestroyed();
    } catch {
      return true;
    }
  }

  private get host(): CdpHost {
    return this as unknown as CdpHost;
  }

  attach(): void {
    if (!this.transport.isAttached()) this.transport.attach('1.3');
    this.detached = false;
    this.unsubMsg?.();
    this.unsubDetach?.();
    this.unsubMsg = this.transport.onMessage((method, params, sessionId) => {
      handleCdpEvent(this.host, method, params, sessionId);
    });
    this.unsubDetach = this.transport.onDetach((raison) => {
      if (process.env.CYCLADE_DEBUG_CDP) {
        console.log(`[cdp ${String(Date.now() % 1_000_000).padStart(6, '0')}] DÉTACHÉ (${raison})`);
      }
      this.detached = true;
      this.vivante = false;
      this.mainFrameId = null;
      this.mainFrameMimeType = '';
      this.childFrameMimes.clear();
      this.pdfViewerOopifSessions.clear();
      this.oopif.clear();
      this.clearAllIsolatedWorlds();
      const orphelines = [...this.enVol];
      this.enVol.clear();
      for (const lacher of orphelines) lacher();
      if (!this.closeEmitted) {
        this.closeEmitted = true;
        this.emit('close', undefined);
      }
    });
  }

  private repond(): Promise<boolean> {
    if (this.vivante) return Promise.resolve(true);
    const charge = (): boolean => {
      try {
        return !this.gone && this.transport.isLoadingMainFrame();
      } catch {
        return false;
      }
    };
    if (!charge() && Date.now() - this.muetteDepuis < 600) return Promise.resolve(false);
    this.sonde ??= new Promise<boolean>((res) => {
      const t0 = Date.now();
      let fini = false;
      let minuteur: NodeJS.Timeout | undefined;
      const finir = (ok: boolean): void => {
        if (fini) return;
        fini = true;
        if (minuteur) clearTimeout(minuteur);
        res(ok);
      };
      this.transport
        .sendCommand('Runtime.evaluate', { expression: '1', returnByValue: true })
        .then(
          () => finir(true),
          () => finir(true),
        );
      const guetter = (): void => {
        if (this.gone) return finir(false);
        if (Date.now() - t0 >= (charge() ? 15_000 : 1_500)) {
          if (process.env.CYCLADE_DEBUG_CDP) {
            console.log(
              `[cdp ${String(Date.now() % 1_000_000).padStart(6, '0')}] page muette (${Date.now() - t0} ms, ${charge() ? 'chargement sans fin' : 'ne charge pas'})`,
            );
          }
          return finir(false);
        }
        minuteur = setTimeout(guetter, 120);
      };
      minuteur = setTimeout(guetter, 120);
    })
      .then((ok) => {
        if (ok) {
          this.vivante = true;
          this.muetteDepuis = 0;
        } else {
          this.muetteDepuis = Date.now();
        }
        return ok;
      })
      .finally(() => {
        this.sonde = null;
      });
    return this.sonde;
  }

  on<K extends keyof CdpSessionEventMap>(event: K, listener: (payload: CdpSessionEventMap[K]) => void): () => void {
    let set = this.eventListeners.get(event);
    if (!set) {
      set = new Set();
      this.eventListeners.set(event, set);
    }
    const wrapped = listener as (payload: unknown) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  private emit<K extends keyof CdpSessionEventMap>(event: K, payload: CdpSessionEventMap[K]): void {
    const set = this.eventListeners.get(event);
    if (!set || set.size === 0) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch {
        /* un listener externe ne doit jamais casser le flux CDP */
      }
    }
  }

  setDialogHandler(
    handler: 'accept' | 'dismiss' | DialogHandler | null,
    opts?: { timeoutMs?: number },
  ): void {
    if (handler === 'accept') {
      this.acceptDialogs = true;
      this.dialogHandler = null;
      this.dialogTimeoutMs = 5000;
    } else if (handler === 'dismiss' || handler === null) {
      this.acceptDialogs = false;
      this.dialogHandler = null;
      this.dialogTimeoutMs = 5000;
    } else {
      // Fail-closed baseline whenever a custom handler is attached so timeouts/errors never auto-accept.
      this.acceptDialogs = false;
      this.dialogHandler = handler;
      const rawMs = typeof opts?.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 5000;
      this.dialogTimeoutMs = Math.min(180_000, Math.max(500, Math.round(rawMs)));
    }
  }

  /** Returns native JS dialogs observed since the last call (marks each record consumed). */
  consumeDialogs(): DialogRecord[] {
    const out: DialogRecord[] = [];
    for (const rec of this.dialogs) {
      if (this.consumedDialogs.has(rec)) continue;
      this.consumedDialogs.add(rec);
      out.push({ ...rec });
    }
    return out;
  }

  recordDownload(rec: DownloadRecord): void {
    const idx = this.downloads.findIndex(
      (d) => (rec.guid && d.guid === rec.guid) || (d.path && rec.path && d.path === rec.path),
    );
    if (idx >= 0) this.downloads[idx] = rec;
    else {
      this.downloadSeq += 1;
      this.downloads.push(rec);
      if (this.downloads.length > 200) this.downloads.shift();
    }
    if (rec.state === 'completed' || rec.state === 'interrupted' || rec.state === 'cancelled') {
      this.emit('download', rec);
    }
  }

  /** Returns downloads newly observed or whose state transitioned since the last consume call. */
  consumeDownloads(): DownloadRecord[] {
    const out: DownloadRecord[] = [];
    for (const rec of this.downloads) {
      const key = rec.guid || rec.path || `${rec.at}:${rec.filename}`;
      if (this.surfacedDownloadState.get(key) === rec.state) continue;
      this.surfacedDownloadState.set(key, rec.state);
      if (this.surfacedDownloadState.size > 400) {
        const oldest = this.surfacedDownloadState.keys().next().value;
        if (oldest !== undefined) this.surfacedDownloadState.delete(oldest);
      }
      out.push({ ...rec });
    }
    return out;
  }

  getMainFrameId(): string | null {
    return this.mainFrameId;
  }

  getMainFrameMimeType(): string {
    return this.mainFrameMimeType;
  }

  hasEmbeddedPdf(): boolean {
    for (const mime of this.childFrameMimes.values()) {
      if (mime === 'application/pdf' || mime.startsWith('application/pdf;')) return true;
    }
    const mainIsPdf =
      this.mainFrameMimeType === 'application/pdf' || this.mainFrameMimeType.startsWith('application/pdf;');
    return !mainIsPdf && this.pdfViewerOopifSessions.size > 0;
  }

  private ingestFrameTreeMimes(
    node: { frame?: { id?: string; parentId?: string; mimeType?: string }; childFrames?: unknown[] } | undefined,
  ): void {
    if (!node) return;
    const f = node.frame;
    if (f) {
      const mime = typeof f.mimeType === 'string' ? f.mimeType.toLowerCase() : '';
      if (!f.parentId) {
        if (mime && !this.mainFrameMimeType) this.mainFrameMimeType = mime;
      } else if (f.id && mime) {
        this.childFrameMimes.set(f.id, mime);
      }
    }
    if (Array.isArray(node.childFrames)) {
      for (const child of node.childFrames) {
        this.ingestFrameTreeMimes(
          child as { frame?: { id?: string; parentId?: string; mimeType?: string }; childFrames?: unknown[] },
        );
      }
    }
  }

  /**
   * Returns event-tracked main/child frame MIME telemetry with zero extra CDP overhead.
   * Only falls back lazily to `Page.getFrameTree` when the main frame MIME is still unknown.
   */
  async resolveFrameMimes(): Promise<{ mainMime: string; hasEmbeddedPdf: boolean }> {
    if (!this.mainFrameMimeType && !this.gone && !this.detached && this.vivante) {
      const epoch = this.hardNavEpoch;
      try {
        const tree = (await this.cdpRace(
          this.transport.sendCommand('Page.getFrameTree', {}),
          'Page.getFrameTree',
          800,
          true,
        )) as { frameTree?: { frame?: { id?: string; parentId?: string; mimeType?: string }; childFrames?: unknown[] } };
        if (!this.gone && !this.detached && this.hardNavEpoch === epoch && tree?.frameTree) {
          this.ingestFrameTreeMimes(tree.frameTree);
        }
      } catch {
        /* non-fatal fallback */
      }
    }
    return { mainMime: this.mainFrameMimeType, hasEmbeddedPdf: this.hasEmbeddedPdf() };
  }

  /**
   * Resolves all frames currently hosting an `application/pdf` document (main frame,
   * same-origin child `<iframe>`/`<embed>`/`<object>` frames, and cross-origin OOPIFs),
   * while excluding Chrome's internal PDF viewer UI extension.
   */
  async resolvePdfFrames(): Promise<Array<{ frameId: string; url: string; sessionId?: string; main: boolean }>> {
    if (this.gone || this.detached || !this.vivante) return [];
    const results: Array<{ frameId: string; url: string; sessionId?: string; main: boolean }> = [];
    const seen = new Set<string>();
    const isPdfMime = (m: unknown): boolean => {
      if (typeof m !== 'string') return false;
      const low = m.toLowerCase();
      return low === 'application/pdf' || low.startsWith('application/pdf;');
    };
    const walk = (
      node: {
        frame?: { id?: string; parentId?: string; url?: string; urlFragment?: string; mimeType?: string };
        childFrames?: unknown[];
      } | undefined,
      sessionId?: string,
    ): void => {
      if (!node) return;
      const f = node.frame;
      if (f?.id && f.url && isPdfMime(f.mimeType) && !f.url.startsWith(CHROME_PDF_VIEWER_EXT_PREFIX)) {
        const key = `${sessionId ?? ''}:${f.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          const frag = typeof f.urlFragment === 'string' && f.urlFragment.startsWith('#') ? f.urlFragment : '';
          results.push({
            frameId: f.id,
            url: f.url + frag,
            ...(sessionId ? { sessionId } : {}),
            main: !sessionId && !f.parentId,
          });
        }
      }
      if (Array.isArray(node.childFrames)) {
        for (const c of node.childFrames) {
          walk(c as { frame?: { id?: string; parentId?: string; url?: string; mimeType?: string }; childFrames?: unknown[] }, sessionId);
        }
      }
    };

    try {
      const tree = (await this.cdpRace(
        this.transport.sendCommand('Page.getFrameTree', {}),
        'Page.getFrameTree',
        1200,
        true,
      )) as { frameTree?: { frame?: { id?: string; parentId?: string; url?: string; mimeType?: string }; childFrames?: unknown[] } };
      if (tree?.frameTree) {
        this.ingestFrameTreeMimes(tree.frameTree);
        walk(tree.frameTree);
      }
    } catch {
      /* non-fatal */
    }

    // Check non-extension OOPIF sessions for cross-origin embedded PDFs when none found in main tree
    const oopifs = this.oopifSessions();
    if (results.length === 0 && oopifs.length > 0) {
      for (const { sessionId: sid } of oopifs) {
        if (this.pdfViewerOopifSessions.has(sid)) continue;
        try {
          const tree = (await this.sendTo(sid, 'Page.getFrameTree', {}, 700)) as {
            frameTree?: { frame?: { id?: string; parentId?: string; url?: string; mimeType?: string }; childFrames?: unknown[] };
          };
          if (tree?.frameTree) walk(tree.frameTree, sid);
        } catch {
          /* ignore transient OOPIF detach */
        }
      }
    }
    return results;
  }

  private async readInitialFrame(): Promise<void> {
    if (this.mainFrameId || this.gone || this.detached || !this.vivante) return;
    const epoch = this.hardNavEpoch;
    try {
      const tree = (await this.cdpRace(
        this.transport.sendCommand('Page.getFrameTree', {}),
        'Page.getFrameTree',
        1200,
        true,
      )) as { frameTree?: { frame?: { id?: string; parentId?: string; mimeType?: string }; childFrames?: unknown[] } };
      const frame = tree?.frameTree?.frame;
      if (
        !this.gone &&
        !this.detached &&
        !this.mainFrameId &&
        this.hardNavEpoch === epoch &&
        frame &&
        !frame.parentId &&
        typeof frame.id === 'string' &&
        frame.id.trim()
      ) {
        this.mainFrameId = frame.id;
        this.ingestFrameTreeMimes(tree.frameTree);
      }
    } catch {
      // Without a verified root, protected actions still wait for frameNavigated.
    }
  }

  /**
   * Returns a cached isolated-world `executionContextId` for `(sessionId, frameId, worldName)`
   * or creates one on demand (coalescing concurrent calls and guarding against in-flight eviction races).
   * Evicted automatically on `Page.frameNavigated`, `Page.frameDetached`,
   * `Runtime.executionContextDestroyed`, `Runtime.executionContextsCleared`, and detach/crash.
   */
  async getOrCreateIsolatedWorld(
    worldName: string,
    frameId?: string | null,
    sessionId?: string | null,
  ): Promise<number> {
    if (this.closed || this.detached || (sessionId && this.deadOopifSessions.has(sessionId))) {
      throw new Error(`Cannot create isolated world "${worldName}" on closed/detached target`);
    }
    const fid = frameId || this.mainFrameId;
    if (!fid) throw new Error('No frameId available for isolated world');
    const key = `${sessionId || ''}\0${fid}\0${worldName}`;
    const cached = this.isolatedWorlds.get(key);
    if (typeof cached === 'number' && cached > 0) return cached;
    const inflight = this.isolatedWorldPending.get(key);
    if (inflight) return inflight;
    const startEpoch = this.isolatedWorldEpoch;
    const creation = (async (): Promise<number> => {
      const res = (await this.via(sessionId)('Page.createIsolatedWorld', {
        frameId: fid,
        worldName,
      })) as { executionContextId?: number };
      const cid = res?.executionContextId;
      if (typeof cid !== 'number' || cid <= 0) {
        throw new Error(`Failed to create isolated world "${worldName}"`);
      }
      if (
        this.isolatedWorldEpoch === startEpoch &&
        !this.closed &&
        !this.detached &&
        !(sessionId && this.deadOopifSessions.has(sessionId))
      ) {
        this.isolatedWorlds.set(key, cid);
      }
      return cid;
    })();
    this.isolatedWorldPending.set(key, creation);
    try {
      return await creation;
    } finally {
      if (this.isolatedWorldPending.get(key) === creation) {
        this.isolatedWorldPending.delete(key);
      }
    }
  }

  /** Returns true when a cached isolated world currently exists for `(sessionId, frameId, worldName)`. */
  hasCachedIsolatedWorld(worldName: string, frameId?: string | null, sessionId?: string | null): boolean {
    const fid = frameId || this.mainFrameId;
    if (!fid) return false;
    const cached = this.isolatedWorlds.get(`${sessionId || ''}\0${fid}\0${worldName}`);
    return typeof cached === 'number' && cached > 0;
  }

  /** Explicitly invalidates a cached isolated world (e.g. before single stale-context retry). */
  invalidateIsolatedWorld(worldName: string, frameId?: string | null, sessionId?: string | null): void {
    const fid = frameId || this.mainFrameId;
    if (!fid) return;
    const key = `${sessionId || ''}\0${fid}\0${worldName}`;
    this.isolatedWorldEpoch += 1;
    this.isolatedWorlds.delete(key);
    this.isolatedWorldPending.delete(key);
  }

  private evictIsolatedWorldByContextId(contextId: number, sessionId?: string): void {
    this.isolatedWorldEpoch += 1;
    const prefix = `${sessionId || ''}\0`;
    for (const [k, v] of this.isolatedWorlds) {
      if (v === contextId && k.startsWith(prefix)) {
        this.isolatedWorlds.delete(k);
        this.isolatedWorldPending.delete(k);
      }
    }
  }

  private evictIsolatedWorldsForSession(sessionId?: string, frameId?: string): void {
    this.isolatedWorldEpoch += 1;
    const prefix = frameId ? `${sessionId || ''}\0${frameId}\0` : `${sessionId || ''}\0`;
    for (const k of this.isolatedWorlds.keys()) {
      if (k.startsWith(prefix)) this.isolatedWorlds.delete(k);
    }
    for (const k of this.isolatedWorldPending.keys()) {
      if (k.startsWith(prefix)) this.isolatedWorldPending.delete(k);
    }
  }

  private clearAllIsolatedWorlds(): void {
    this.isolatedWorldEpoch += 1;
    this.isolatedWorlds.clear();
    this.isolatedWorldPending.clear();
  }

  async setIgnoreHTTPSErrors(enabled: boolean): Promise<void> {
    this.ignoreHttpsErrors = Boolean(enabled);
    await this.send('Security.setIgnoreCertificateErrors', { ignore: this.ignoreHttpsErrors }).catch(() => {});
    for (const sid of this.oopif.keys()) {
      void this.sendTo(sid, 'Security.setIgnoreCertificateErrors', { ignore: this.ignoreHttpsErrors }, OOPIF_PROBE_MS).catch(() => {});
    }
  }

  getIgnoreHTTPSErrors(): boolean {
    return this.ignoreHttpsErrors;
  }

  async setSocketSsrfProtection(
    config: { blockedUrlPatterns: string[]; guardScript: string } | null,
  ): Promise<void> {
    this.socketSsrfProtection = config;
    if (this.socketGuardScriptId) {
      const prevId = this.socketGuardScriptId;
      this.socketGuardScriptId = null;
      await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prevId }).catch(() => {});
    }
    if (!config) {
      await this.send('Network.setBlockedURLs', { urls: [] }).catch(() => {});
      for (const sid of this.oopif.keys()) {
        void this.sendTo(sid, 'Network.setBlockedURLs', { urls: [] }, OOPIF_PROBE_MS).catch(() => {});
      }
      return;
    }
    const urls = config.blockedUrlPatterns;
    await this.send('Network.enable', {}).catch(() => {});
    await this.send('Network.setBlockedURLs', { urls }).catch(() => {});
    if (config.guardScript) {
      const added = (await this.send('Page.addScriptToEvaluateOnNewDocument', {
        source: config.guardScript,
      }).catch(() => null)) as { identifier?: string } | null;
      if (added?.identifier) this.socketGuardScriptId = added.identifier;
      await this.send('Runtime.evaluate', { expression: config.guardScript, silent: true }, 1_500).catch(() => {});
    }
    for (const sid of this.oopif.keys()) {
      void this.sendTo(sid, 'Network.enable', {}, OOPIF_PROBE_MS)
        .then(() => this.sendTo(sid, 'Network.setBlockedURLs', { urls }, OOPIF_PROBE_MS))
        .catch(() => {});
      if (config.guardScript) {
        void this.sendTo(sid, 'Page.addScriptToEvaluateOnNewDocument', { source: config.guardScript }, OOPIF_PROBE_MS).catch(() => {});
        void this.sendTo(sid, 'Runtime.evaluate', { expression: config.guardScript, silent: true }, OOPIF_PROBE_MS).catch(() => {});
      }
    }
  }

  waitForDownload(timeoutMs = 15_000): Promise<DownloadRecord> {
    const startedAt = Date.now();
    for (let i = this.downloads.length - 1; i >= 0; i--) {
      const existing = this.downloads[i];
      if (existing.state === 'completed' && !this.consumedDownloads.has(existing) && existing.at >= startedAt - 2_500) {
        this.consumedDownloads.add(existing);
        return Promise.resolve(existing);
      }
    }
    if (this.gone || this.detached) {
      return Promise.reject(new Error('waitForDownload: tab closed before download completed'));
    }
    return new Promise<DownloadRecord>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      let unsubDownload: (() => void) | null = null;
      let unsubClose: (() => void) | null = null;
      const cleanup = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
          timer = undefined;
        }
        unsubDownload?.();
        unsubDownload = null;
        unsubClose?.();
        unsubClose = null;
        this.pendingDownloadCancels.delete(onClose);
      };
      const onClose = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('waitForDownload: tab closed before download completed'));
      };
      this.pendingDownloadCancels.add(onClose);
      // Keep the timeout timer ref'd while waiting so isolated callers/tests on Node 22
      // do not exit the event loop early; cleanup() clears it on every settlement path.
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`waitForDownload: no download completed within ${timeoutMs}ms`));
      }, timeoutMs);
      unsubDownload = this.on('download', (dl) => {
        if (settled) return;
        if (dl.at >= startedAt - 2_500 && dl.state === 'completed' && !this.consumedDownloads.has(dl)) {
          settled = true;
          this.consumedDownloads.add(dl);
          cleanup();
          resolve(dl);
        }
      });
      unsubClose = this.on('close', onClose);
    });
  }

  async setNavigationGuard(guard: NavigationGuard | null): Promise<void> {
    this.navigationGuard = guard;
    await syncFetchInterceptionImpl(this.host).catch(() => {});
  }

  async setHandleProxyAuth(enabled: boolean): Promise<void> {
    this.handleProxyAuth = enabled;
    await syncFetchInterceptionImpl(this.host).catch(() => {});
  }

  async route(matcher: RouteMatcher, handler: RouteHandler): Promise<() => Promise<void>> {
    const entry: RouteEntry = { matcher, test: compileRouteMatcher(matcher), handler };
    this.routes.push(entry);
    try {
      await syncFetchInterceptionImpl(this.host);
    } catch (err) {
      const idx = this.routes.indexOf(entry);
      if (idx >= 0) this.routes.splice(idx, 1);
      throw err;
    }
    return async () => {
      const idx = this.routes.indexOf(entry);
      if (idx >= 0) this.routes.splice(idx, 1);
      await syncFetchInterceptionImpl(this.host).catch(() => {});
    };
  }

  async unroute(matcher?: RouteMatcher): Promise<void> {
    if (matcher === undefined) {
      this.routes.length = 0;
    } else {
      for (let i = this.routes.length - 1; i >= 0; i--) {
        if (this.routes[i].matcher === matcher) this.routes.splice(i, 1);
      }
    }
    await syncFetchInterceptionImpl(this.host).catch(() => {});
  }

  async getCookies(urls?: string[]): Promise<CookieParam[]> {
    const res = (await this.send('Network.getCookies', urls?.length ? { urls } : {})) as {
      cookies?: CookieParam[];
    };
    return Array.isArray(res?.cookies) ? res.cookies : [];
  }

  async setCookies(cookies: CookieParam[]): Promise<void> {
    if (!Array.isArray(cookies) || cookies.length === 0) return;
    await this.send('Network.setCookies', { cookies });
  }

  async clearCookies(): Promise<void> {
    await this.send('Network.clearBrowserCookies', {});
  }

  async exportStorageState(): Promise<StorageState> {
    return { cookies: await this.getCookies(), origins: await this.exportStorageOrigins() };
  }

  exportStorageOrigins(): Promise<StorageOriginState[]> {
    return exportStorageOriginsImpl(this.host);
  }

  private async syncStorageHydrationScript(): Promise<void> {
    if (this.storageHydrationScriptId) {
      const prevId = this.storageHydrationScriptId;
      this.storageHydrationScriptId = null;
      await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prevId }).catch(() => {});
    }
    if (this.pendingStorageOrigins.size === 0) return;
    const source = buildStorageHydrationScript([...this.pendingStorageOrigins.values()]);
    const res = (await this.send('Page.addScriptToEvaluateOnNewDocument', { source })) as {
      identifier?: string;
    } | null;
    if (res?.identifier) this.storageHydrationScriptId = res.identifier;
  }

  async importStorageState(state: StorageState): Promise<void> {
    if (Array.isArray(state.cookies) && state.cookies.length > 0) {
      await this.setCookies(state.cookies);
    }
    if (Array.isArray(state.origins) && state.origins.length > 0) {
      for (const o of state.origins) {
        if (o && typeof o.origin === 'string' && o.origin) {
          this.pendingStorageOrigins.set(o.origin, o);
        }
      }
      const immediateExpr = buildStorageHydrationScript([...this.pendingStorageOrigins.values()]);
      const evalRes = (await this.send('Runtime.evaluate', { expression: immediateExpr, returnByValue: true }).catch(
        () => null,
      )) as { result?: { value?: string | null } } | null;
      const hydratedOrigin = typeof evalRes?.result?.value === 'string' ? evalRes.result.value : '';
      if (hydratedOrigin) this.pendingStorageOrigins.delete(hydratedOrigin);
      await this.syncStorageHydrationScript();
    }
  }

  async setUserAgent(userAgent: string, opts?: { acceptLanguage?: string; platform?: string }): Promise<void> {
    const cleanAcceptLang = opts?.acceptLanguage
      ? opts.acceptLanguage
          .split(',')
          .map((part) => part.split(';')[0].trim())
          .filter(Boolean)
          .join(',')
      : undefined;
    await this.send('Network.setUserAgentOverride', {
      userAgent,
      ...(cleanAcceptLang ? { acceptLanguage: cleanAcceptLang } : {}),
      ...(opts?.platform ? { platform: opts.platform } : {}),
    });
  }

  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<void> {
    await this.send('Network.setExtraHTTPHeaders', { headers });
  }

  async setGeolocation(coords: { latitude: number; longitude: number; accuracy?: number } | null): Promise<void> {
    if (!coords) {
      await this.send('Emulation.clearGeolocationOverride', {});
    } else {
      await this.send('Emulation.setGeolocationOverride', {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracy: coords.accuracy ?? 20,
      });
    }
  }

  async setTimezone(timezoneId: string): Promise<void> {
    await this.send('Emulation.setTimezoneOverride', { timezoneId });
  }

  async setLocale(locale: string): Promise<void> {
    await this.send('Emulation.setLocaleOverride', { locale });
  }

  detach(): void {
    this.closed = true;
    this.detached = true;
    this.clearAllIsolatedWorlds();
    this.unsubMsg?.();
    this.unsubMsg = null;
    this.unsubDetach?.();
    this.unsubDetach = null;
    const downloadCancels = [...this.pendingDownloadCancels];
    this.pendingDownloadCancels.clear();
    for (const cancel of downloadCancels) cancel();
    try {
      if (this.transport.isAttached()) this.transport.detach();
    } catch {
      /* already detached */
    }
    if (!this.closeEmitted) {
      this.closeEmitted = true;
      this.emit('close', undefined);
    }
  }

  private async reattach(): Promise<void> {
    if (this.gone) throw new Error('Tab closed');
    this.clearAllIsolatedWorlds();
    this.transport.attach('1.3');
    this.detached = false;
    await this.enableDomains();
  }

  enableDomains(): Promise<void> {
    return enableCdpDomains(this.host);
  }

  async ensureRuntime(): Promise<void> {
    if (this.runtimeWanted) return;
    this.runtimeWanted = true;
    await this.send('Runtime.enable', {}).catch(() => {});
    for (const sid of this.oopif.keys()) this.sendTo(sid, 'Runtime.enable', {}).catch(() => {});
  }

  oopifSessions(): Array<{ sessionId: string; frameId: string }> {
    return [...this.oopif].map(([sessionId, frameId]) => ({ sessionId, frameId }));
  }

  sendTo(sessionId: string, method: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
    if (this.gone) return Promise.reject(new Error("l'onglet est fermé — plus rien à piloter ici"));
    const effTimeout =
      timeoutMs === undefined && this.dialogHandler && method.startsWith('Input.dispatch')
        ? Math.max(15_000, this.dialogTimeoutMs + 5_000)
        : timeoutMs;
    return this.cdpRace(this.transport.sendCommand(method, params, sessionId), `${method}@oopif`, effTimeout);
  }

  private cdpRace<T>(p: Promise<T>, label: string, timeoutMs = 15_000, principale = false): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    let lacher: (() => void) | null = null;
    if (process.env.CYCLADE_DEBUG_CDP) {
      const t0 = Date.now();
      const h = (): string => String(Date.now() % 1_000_000).padStart(6, '0');
      void p.then(
        () => {
          const d = Date.now() - t0;
          if (d > 400) console.log(`[cdp ${h()}] ← ${label} (${d} ms)`);
        },
        (e) =>
          console.log(`[cdp ${h()}] ✗ ${label} (${Date.now() - t0} ms) ${String((e as Error)?.message ?? e).slice(0, 90)}`),
      );
    }
    return Promise.race<T>([
      p,
      ...(principale
        ? [
            new Promise<never>((_, rej) => {
              lacher = () =>
                rej(new Error(`CDP ${label} timed out — the page changed process during the command (unresponsive page?)`));
              this.enVol.add(lacher);
            }),
          ]
        : []),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          if (process.env.CYCLADE_DEBUG_CDP) {
            console.log(`[cdp ${String(Date.now() % 1_000_000).padStart(6, '0')}] timeout: ${label} (${timeoutMs} ms)`);
          }
          rej(new Error(`CDP ${label} timed out after ${Math.round(timeoutMs / 1000)}s (unresponsive page?)`));
        }, timeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => {
      clearTimeout(timer);
      if (lacher) this.enVol.delete(lacher);
    });
  }

  send: CdpSend = async (method, params = {}, timeoutMs) => {
    if (this.gone) throw new Error("l'onglet est fermé — plus rien à piloter ici");
    if (this.detached && !this.reattaching) {
      this.reattaching = this.reattach().finally(() => {
        this.reattaching = null;
      });
      try {
        await this.reattaching;
      } catch {
        throw new Error('CDP session detached (is DevTools open on the target page?) — unable to reattach');
      }
    }
    const libre = SANS_SONDE_RE.test(method);
    if (!libre && !this.vivante && !(await this.repond())) {
      let vide = false;
      try {
        const u = this.transport.getURL();
        vide = !u || u === 'about:blank';
      } catch {
        /* onglet en cours de fermeture */
      }
      throw new Error(
        vide
          ? `CDP ${method}: tab is empty — no page is loaded; navigate to a URL first (page.goto(url))`
          : `CDP ${method}: page is unresponsive — still loading or frozen`,
      );
    }
    const effTimeout =
      timeoutMs === undefined && this.dialogHandler && method.startsWith('Input.dispatch')
        ? Math.max(15_000, this.dialogTimeoutMs + 5_000)
        : timeoutMs;
    const p = this.cdpRace(this.transport.sendCommand(method, params), method, effTimeout, true);
    p.then(
      () => {
        if (!libre) this.vivante = true;
      },
      (e) => {
        if (/(?:timed out|délai (?:de \d+ s )?dépassé)/i.test(String((e as Error)?.message ?? e))) {
          this.vivante = false;
        }
      },
    );
    if (/^Page\.(navigate|reload|stopLoading)$/.test(method)) this.muetteDepuis = 0;
    return p;
  };

  private via(sess?: string | null): CdpSend {
    return sess ? (m, p = {}) => this.sendTo(sess, m, p) : this.send;
  }

  clearEvidence(): void {
    this.dialogs = [];
    this.console = [];
    this.network = [];
    this.netById.clear();
  }

  async evaluate(expression: string): Promise<unknown> {
    const r = (await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })) as {
      result?: { value?: unknown };
    };
    return r?.result?.value ?? null;
  }

  private async evalAwait(expression: string, timeoutMs?: number): Promise<unknown> {
    const r = (await this.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      timeoutMs,
    )) as { result?: { value?: unknown } };
    return r?.result?.value ?? null;
  }

  // ── Delegations to focused cdp/ domain modules ──
  navigate(url: string): Promise<void> {
    return navigatePageImpl(this.host, url);
  }
  waitSettled(quietMs: number, maxMs: number): Promise<void> {
    return waitSettledDomImpl(this.host, quietMs, maxMs);
  }
  mutationEpoch(): Promise<number> {
    return mutationEpochImpl(this.host);
  }
  waitForChange(maxMs: number): Promise<boolean> {
    return waitForChangeDomImpl(this.host, maxMs);
  }
  callOnNode(backend: number, functionDeclaration: string, sess?: string | null): Promise<unknown> {
    return callOnNodeImpl(this.host, backend, functionDeclaration, sess);
  }
  backendChainAt(x: number, y: number, maxHops = 8): Promise<number[]> {
    return backendChainAtImpl(this.host, x, y, maxHops);
  }
  bringIntoView(backend: number, sess?: string | null): Promise<[number, number] | null> {
    return bringIntoViewImpl(this.host, backend, sess);
  }
  readControlContactState(ref: NodeRef): Promise<ContactNodeState | null> {
    return readControlContactStateImpl(this.host, ref);
  }
  clickNode(
    ref: NodeRef,
    etape: 'direct' | 'libelle' | 'panneau' = 'direct',
    beforePress?: () => Promise<void>,
  ): Promise<void> {
    return clickNodeImpl(this.host, ref, etape, beforePress);
  }
  typeTextNode(
    ref: NodeRef,
    text: string,
    opts: { blur?: boolean; strictOcclusion?: boolean } = {},
  ): Promise<{ preBlurValue: string | null }> {
    return typeTextNodeImpl(this.host, ref, text, opts);
  }
  pressKey(key: string, sessionId?: string | null): Promise<void> {
    return pressKeyImpl(this.host, key, sessionId);
  }
  setFileInput(ref: NodeRef, paths: string[]): Promise<void> {
    return setFileInputImpl(this.host, ref, paths);
  }
  wheel(x: number, y: number, dy: number): Promise<void> {
    return wheelScrollImpl(this.host, x, y, dy);
  }
}
