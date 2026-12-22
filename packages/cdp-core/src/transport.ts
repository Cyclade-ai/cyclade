/**
 * Abstraction de transport CDP duale de Cyclade :
 *   1. `ElectronCdpTransport`  — in-process via `webContents.debugger` (compagnon desktop silencieux + Peek/Takeover)
 *   2. `WebSocketCdpTransport` — WebSocket CDP pur vers Chromium headless (Data Factory, VPC, Benchmarks)
 *
 * Aucune dépendance runtime sur `electron` dans ce package.
 */

import { createHash } from 'node:crypto';
import WebSocket from 'ws';

export type CdpMessageListener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;
export type CdpDetachListener = (reason: string) => void;

/** Contrat minimal qu'un transport CDP doit satisfaire pour piloter `CdpSession`. */
export interface CdpTransport {
  readonly kind: 'electron' | 'websocket';
  attach(protocolVersion?: string): void;
  isAttached(): boolean;
  detach(): void;
  sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
  /** Opt in a single request by parameter identity. Look up the wire digest only on its original result. */
  trackResponse?(params: object): (response: unknown) => string | undefined;
  onMessage(listener: CdpMessageListener): () => void;
  onDetach(listener: CdpDetachListener): () => void;
  isDestroyed(): boolean;
  isLoadingMainFrame(): boolean;
  getURL(): string;
  focus?(): void;
  sendNativeMouseMove?(x: number, y: number): void;
}

/** Sous-ensemble duck-typé d'un `Electron.WebContents` (évite tout import dur d'Electron). */
export interface ElectronWebContentsLike {
  debugger: {
    isAttached(): boolean;
    attach(protocolVersion?: string): void;
    detach(): void;
    sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown>;
    on(event: 'message', listener: (event: unknown, method: string, params: unknown, sessionId?: string) => void): unknown;
    on(event: 'detach', listener: (event: unknown, reason: string) => void): unknown;
    removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  };
  isLoadingMainFrame(): boolean;
  isDestroyed?(): boolean;
  getURL(): string;
  focus(): void;
  sendInputEvent(event: { type: string; x: number; y: number }): void;
}

export function isCdpTransport(x: unknown): x is CdpTransport {
  return (
    typeof x === 'object' &&
    x !== null &&
    'kind' in x &&
    typeof (x as CdpTransport).sendCommand === 'function' &&
    typeof (x as CdpTransport).onMessage === 'function'
  );
}

/** Adaptateur in-process pour Electron `WebContents` (zéro latence WebSocket). */
export class ElectronCdpTransport implements CdpTransport {
  readonly kind = 'electron' as const;
  private readonly msgListeners = new Set<CdpMessageListener>();
  private readonly detachListeners = new Set<CdpDetachListener>();
  private wired = false;
  private boundOnMsg: ((_event: unknown, method: string, params: unknown, sessionId?: string) => void) | null = null;
  private boundOnDetach: ((_event: unknown, reason: string) => void) | null = null;

  constructor(readonly wc: ElectronWebContentsLike) {}

  private ensureWired(): void {
    if (this.wired) return;
    this.wired = true;
    this.boundOnMsg = (_event, method, params, sessionId) => {
      const p = (params ?? {}) as Record<string, unknown>;
      for (const l of this.msgListeners) l(method, p, sessionId);
    };
    this.boundOnDetach = (_event, reason) => {
      for (const l of this.detachListeners) l(String(reason ?? 'detached'));
    };
    this.wc.debugger.on('message', this.boundOnMsg);
    this.wc.debugger.on('detach', this.boundOnDetach);
  }

  attach(protocolVersion = '1.3'): void {
    this.wc.debugger.attach(protocolVersion);
    this.ensureWired();
  }

  isAttached(): boolean {
    try {
      return this.wc.debugger.isAttached();
    } catch {
      return false;
    }
  }

  detach(): void {
    if (this.wired && typeof this.wc.debugger.removeListener === 'function') {
      try {
        if (this.boundOnMsg) this.wc.debugger.removeListener('message', this.boundOnMsg as (...args: unknown[]) => void);
        if (this.boundOnDetach) this.wc.debugger.removeListener('detach', this.boundOnDetach as (...args: unknown[]) => void);
      } catch {
        /* ignore */
      }
      this.wired = false;
      this.boundOnMsg = null;
      this.boundOnDetach = null;
    }
    this.msgListeners.clear();
    this.detachListeners.clear();
    try {
      if (this.wc.debugger.isAttached()) this.wc.debugger.detach();
    } catch {
      /* already detached */
    }
  }

  sendCommand(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<unknown> {
    return this.wc.debugger.sendCommand(method, params, sessionId);
  }

  onMessage(listener: CdpMessageListener): () => void {
    this.ensureWired();
    this.msgListeners.add(listener);
    return () => {
      this.msgListeners.delete(listener);
    };
  }

  onDetach(listener: CdpDetachListener): () => void {
    this.ensureWired();
    this.detachListeners.add(listener);
    return () => {
      this.detachListeners.delete(listener);
    };
  }

  isDestroyed(): boolean {
    try {
      return typeof this.wc.isDestroyed === 'function' && this.wc.isDestroyed();
    } catch {
      return true;
    }
  }

  isLoadingMainFrame(): boolean {
    try {
      return this.wc.isLoadingMainFrame();
    } catch {
      return false;
    }
  }

  getURL(): string {
    try {
      return this.wc.getURL();
    } catch {
      return '';
    }
  }

  focus(): void {
    try {
      this.wc.focus();
    } catch {
      /* contexte non-fenêtré */
    }
  }

  sendNativeMouseMove(x: number, y: number): void {
    try {
      this.wc.sendInputEvent({ type: 'mouseMove', x, y });
    } catch {
      /* contexte non-fenêtré */
    }
  }
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  method: string;
  receipt?: WeakMap<object, string>;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Transport WebSocket CDP pur vers une cible Page Chromium (zéro Electron).
 * Compatible 1-à-1 avec les sessions OOPIF aplaties (`sessionId`) et les gros
 * snapshots Blink (maxPayload 256 Mo).
 */
export class WebSocketCdpTransport implements CdpTransport {
  readonly kind = 'websocket' as const;
  private ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  private readonly receipts = new WeakMap<object, WeakMap<object, string>>();
  private readonly msgListeners = new Set<CdpMessageListener>();
  private readonly detachListeners = new Set<CdpDetachListener>();
  private attached = false;
  private destroyed = false;
  private detachNotified = false;
  private loadingMainFrame = false;
  private mainFrameId: string | null = null;
  private currentUrl: string;
  private currentTitle = '';

  trackResponse(params: object) {
    const receipt = new WeakMap<object, string>();
    this.receipts.set(params, receipt);
    return (response: unknown) =>
      response && typeof response === 'object' ? receipt.get(response) : undefined;
  }

  private notifyDetach(reason: string): void {
    if (this.detachNotified) return;
    this.detachNotified = true;
    for (const l of [...this.detachListeners]) {
      try { l(reason); } catch { /* ignore */ }
    }
  }

  private constructor(ws: WebSocket, initialUrl = 'about:blank') {
    this.ws = ws;
    this.currentUrl = initialUrl;
    this.attached = ws.readyState === WebSocket.OPEN;

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (p.timer !== undefined) clearTimeout(p.timer);
        if (msg.error) {
          const e = msg.error as { message?: string; code?: number; data?: string };
          p.reject(new Error(`CDP ${p.method} failed (${e.code ?? '?'}): ${e.message ?? 'unknown'}${e.data ? ` — ${e.data}` : ''}`));
        } else {
          // Hash the original Chromium bytes before releasing the WebSocket
          // buffer. Remove only the validated RPC id. An unfamiliar envelope
          // remains a normal CDP response without an optimization receipt.
          if (p.receipt && Buffer.isBuffer(raw) && msg.result && typeof msg.result === 'object') {
            const prefix = `{"id":${msg.id},`;
            const header = prefix + '"result":';
            if (raw.toString('utf8', 0, header.length) === header) {
              const digest = createHash('sha256').update(raw.subarray(prefix.length)).digest('hex');
              p.receipt.set(msg.result, digest);
            }
          }
          p.resolve(msg.result ?? {});
        }
        return;
      }
      if (typeof msg.method === 'string') {
        const method = msg.method;
        const params = (msg.params ?? {}) as Record<string, unknown>;
        const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : undefined;
        this.trackLifecycle(method, params, sessionId);
        for (const l of this.msgListeners) l(method, params, sessionId);
      }
    });

    ws.on('close', (_code, reasonBuf) => {
      const reason = reasonBuf?.toString('utf8') || 'websocket_closed';
      this.attached = false;
      this.destroyed = true;
      this.loadingMainFrame = false;
      this.rejectAllPending(new Error(`CDP WebSocket closed/fermé (${reason})`));
      this.notifyDetach(reason);
    });

    ws.on('error', (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.attached = false;
      this.destroyed = true;
      this.loadingMainFrame = false;
      this.rejectAllPending(new Error(`CDP WebSocket error: ${msg}`));
      this.notifyDetach(`error:${msg}`);
    });
  }

  /** Ouvre une connexion WebSocket CDP vers l'URL DevTools d'une page ou du navigateur. */
  static connect(wsUrl: string, initialUrl = 'about:blank', connectTimeoutMs = 10_000): Promise<WebSocketCdpTransport> {
    return new Promise<WebSocketCdpTransport>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, {
        perMessageDeflate: false,
        maxPayload: 256 * 1024 * 1024,
        // Never route local loopback CDP WebSocket connections through a corporate globalAgent/HTTP_PROXY.
        agent: false,
      });
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.terminate(); } catch { /* ignore */ }
        reject(new Error(`Timeout connexion CDP WebSocket (${connectTimeoutMs} ms) : ${wsUrl}`));
      }, connectTimeoutMs);

      ws.once('open', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(new WebSocketCdpTransport(ws, initialUrl));
      });
      ws.once('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  private trackLifecycle(method: string, params: Record<string, unknown>, sessionId?: string): void {
    if (sessionId) return; // événements OOPIF hors cadre principal
    if (method === 'Page.frameStartedLoading') {
      const fid = String(params.frameId ?? '');
      if (!this.mainFrameId || fid === this.mainFrameId) this.loadingMainFrame = true;
    } else if (method === 'Page.frameStoppedLoading') {
      const fid = String(params.frameId ?? '');
      if (!this.mainFrameId || fid === this.mainFrameId) this.loadingMainFrame = false;
    } else if (method === 'Page.loadEventFired') {
      this.loadingMainFrame = false;
    } else if (method === 'Page.frameNavigated') {
      const frame = params.frame as { id?: string; parentId?: string; url?: string } | undefined;
      if (frame && !frame.parentId) {
        if (frame.id) this.mainFrameId = frame.id;
        if (typeof frame.url === 'string') this.currentUrl = frame.url;
      }
    } else if (method === 'Page.navigatedWithinDocument') {
      const fid = String(params.frameId ?? '');
      if ((!this.mainFrameId || fid === this.mainFrameId) && typeof params.url === 'string') {
        this.currentUrl = params.url;
      }
    }
  }

  private rejectAllPending(err: Error): void {
    for (const p of this.pending.values()) {
      if (p.timer !== undefined) clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  attach(): void {
    if (this.destroyed || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error('WebSocket CDP non ouvert');
    }
    this.attached = true;
  }

  isAttached(): boolean {
    return this.attached && !this.destroyed && this.ws.readyState === WebSocket.OPEN;
  }

  detach(): void {
    this.attached = false;
    this.destroyed = true;
    this.rejectAllPending(new Error('CDP transport detached'));
    this.notifyDetach('detached');
    this.msgListeners.clear();
    this.detachListeners.clear();
    try {
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.terminate();
      }
    } catch {
      /* already closed */
    }
  }

  sendCommand(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 20_000): Promise<unknown> {
    if (this.destroyed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP WebSocket fermé avant ${method}`));
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`CDP RPC timeout (${timeoutMs} ms) : ${method}`));
      }, timeoutMs);
      timer.unref?.();
      const receipt = this.receipts.get(params);
      if (receipt) this.receipts.delete(params);
      this.pending.set(id, { resolve, reject, method, timer, receipt });
      try {
        this.ws.send(JSON.stringify(payload), (err) => {
          if (err) {
            clearTimeout(timer);
            this.pending.delete(id);
            reject(err);
          }
        });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  onMessage(listener: CdpMessageListener): () => void {
    this.msgListeners.add(listener);
    return () => {
      this.msgListeners.delete(listener);
    };
  }

  onDetach(listener: CdpDetachListener): () => void {
    this.detachListeners.add(listener);
    return () => {
      this.detachListeners.delete(listener);
    };
  }

  isDestroyed(): boolean {
    return this.destroyed || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING;
  }

  isLoadingMainFrame(): boolean {
    return this.loadingMainFrame;
  }

  getURL(): string {
    return this.currentUrl;
  }

  setObservedTitle(title: string): void {
    this.currentTitle = title;
  }

  getTitle(): string {
    return this.currentTitle;
  }
}
