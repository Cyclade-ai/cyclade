/**
 * CYCLADE BROWSER — Couche 5 : Le Navigateur Cyclade Pur (`CycladeBrowser` & `CycladePage`).
 *
 * Architecture 100 % Cyclade pure (zéro héritage, zéro VM JS, zéro contournement DOM) :
 *   `Retina` (capture physique 2D) → `Cyclade-1` (10 têtes neurales) → `Cyclade-1D` (vision 1D) → `7 Hands` pures.
 *
 * Surface unique universelle — utilisable directement par :
 *   - n'importe quel agent IA (via 7 primitives atomiques) ;
 *   - n'importe quel développeur / SaaS / plateforme QA / Vault (via SDK TypeScript) ;
 *   - le compilateur & rejoueur `.webmcp` Vitesse 1/2 (0 LLM).
 */

import { Buffer } from 'node:buffer';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import {
  HeadlessBrowser,
  WebSocketCdpTransport,
  CdpSession,
  mkRef,
  sleep,
  type CdpSessionEventMap,
  type CookieParam,
  type DialogHandler,
  type DownloadRecord,
  type HeadlessContextOptions,
  type HeadlessLaunchOptions,
  type HeadlessPageHandle,
  type HeadlessPageOptions,
  type PopupTargetInfo,
  type RouteHandler,
  type RouteMatcher,
  type StorageState,
} from '@cyclade/cdp-core';
import { enjeuDuGeste } from '@cyclade/shared-types';
import { captureRetinaFrame } from '../retina/capture';
import { Cyclade1OnnxEngine, type Cyclade1Region8, type Cyclade1Role40 } from '../brain/cyclade1';
import {
  perceiveCycladeWorld,
  type CycladeNode,
  type CycladeWorld,
  type TemporalActionMemory,
} from '../brain/world';
import { projectWorldTo1D, redactTaintedText, type Cyclade1DView, type Project1DOptions } from '../lens/project1d';
import {
  ActionPolicyError,
  CommitGateError,
  evaluateEffectiveCommitGuard,
  evaluateFormSubmitCommitGuard,
  performClick,
  performPress,
  performScroll,
  performSelect,
  performToggle,
  performType,
  type CommitGateHandler,
  type CommitGateRequest,
} from '../hands/hands';
import {
  settleAfterAction,
  waitForDocumentReady,
  waitForFirstContentHydration,
  waitForOverlayContentMount,
  waitForSpaMainContentReady,
  waitWhileBusy,
} from '../hands/stabilizer';
import { assertSafeNavigationUrl, assertSafeNavigationUrlWithDns, type NavigationGuardOptions } from './security';
import {
  AbortError,
  AmbiguousTargetError,
  CycladeError,
  NavigationError,
  SsrfBlockedError,
  TargetNotFoundError,
} from './errors';
import { PassiveNetworkObserver, type PassiveJsonResponse } from './network';
import {
  CausalTraceBuffer,
  compileTraceToWebMcp,
  type CompileTraceOptions,
  type CompileTraceResult,
} from '../webmcp/compiler';
import { buildSemanticAnchorFromNode } from '../webmcp/anchor-resolver';
import {
  executeWebMcpTool,
  type WebMcpExecutionResult,
  type WebMcpReplayContext,
} from '../webmcp/replay';
import {
  executeWebMcpFlow,
  type FlowExecutionContext,
  type FlowExecutionResult,
} from '../webmcp/flow-runner';
import type { WebMcpFlowDocument, WebMcpSiteDocument } from '../webmcp/schema';

export interface ActionPolicyEvent {
  action: string;
  target?: string;
  url: string;
  value?: unknown;
}

export type ActionPolicyHandler = (
  ev: ActionPolicyEvent,
) => boolean | 'allow' | 'deny' | void | Promise<boolean | 'allow' | 'deny' | void>;

export interface ActionCompletedEvent {
  action: string;
  target?: string;
  url: string;
  ok: boolean;
  ms: number;
}

export interface CycladePageOptions {
  allowLocalhost?: boolean;
  /** Explicit loopback origins (e.g. `['http://localhost:4001']`) allowed for cross-port local OOPIF/subresource dev & QA. */
  allowedLoopbackOrigins?: string[];
  /** Opt-in to allow corporate/private intranet targets (RFC1918, ULA, `.local`/`.internal`/`.corp`, corporate DNS->RFC1918). NEVER unlocks IMDS, link-local, loopback, debugger ports, or public->private pivots! */
  allowPrivateNetwork?: boolean;
  /** Fine-grained corporate intranet allowlist (exact origins, `*.suffix` wildcards, RFC1918 CIDRs, or exact intranet IPs). */
  allowedPrivateOrigins?: string[];
  /** Self-signed corporate TLS opt-in (`Security.setIgnoreCertificateErrors`). */
  ignoreHTTPSErrors?: boolean;
  captureCrops?: boolean;
  confirmCommit?: boolean;
  trace?: CausalTraceBuffer;
  onCommitGate?: CommitGateHandler;
  onBeforeAction?: ActionPolicyHandler;
  onAfterAction?: (ev: ActionCompletedEvent) => void;
  signal?: AbortSignal;
}

export interface CycladeBrowserLaunchOptions extends HeadlessLaunchOptions {
  /** Optional caller-owned singleton `Cyclade1OnnxEngine` shared across browser instances (not disposed on `browser.close()`). */
  engine?: Cyclade1OnnxEngine;
  onnxPath?: string;
  potionPackDir?: string;
  threads?: number;
  /** Verify ONNX SHA-256 fail-closed on load (default `true`). */
  verifyIntegrity?: boolean;
  /** Optional explicit SHA-256 digest when loading a custom ONNX model. */
  expectedSha256?: string;
  allowLocalhost?: boolean;
  /** Explicit loopback origins allowed for cross-port local OOPIF/subresource dev & QA. */
  allowedLoopbackOrigins?: string[];
  /** Opt-in to allow corporate/private intranet targets (RFC1918, ULA, `.local`/`.internal`/`.corp`, corporate DNS->RFC1918). */
  allowPrivateNetwork?: boolean;
  /** Fine-grained corporate intranet allowlist (exact origins, `*.suffix` wildcards, RFC1918 CIDRs, or exact intranet IPs). */
  allowedPrivateOrigins?: string[];
  captureCrops?: boolean;
  confirmCommit?: boolean;
}

export interface ScrollPageOptions {
  amountPx?: number;
  toY?: number;
  /** Optional target element handle or label inside a specific scrollable pane (e.g. `'Filters'` or `'Invoices'`). */
  target?: string | number;
  /** Optional page region to scroll (`'LEFT_RAIL'`, `'MAIN'`, `'MAIN_STAGE'`, `'RIGHT_RAIL'`, `'OVERLAY'`). */
  region?: Cyclade1Region8 | 'MAIN';
}

export interface ResolveNodeOptions {
  fieldsOnly?: boolean;
  /** Restrict resolution to a specific page region (`'OVERLAY' | 'TOP_BAR' | 'LEFT_RAIL' | 'MAIN' | 'MAIN_STAGE' | 'RIGHT_RAIL' | 'BOTTOM_BAR'`). */
  region?: Cyclade1Region8 | 'MAIN';
  /** Restrict resolution to a specific Cyclade-1 role40, ARIA role, or HTML tag (case-insensitive). */
  role?: Cyclade1Role40 | string;
  /** Zero-based index among matching candidates in reading order (e.g. `nth: 1` selects the second match). */
  nth?: number;
  /** When `true`, throw `AmbiguousTargetError` if multiple distinct candidates tie at the top match tier. */
  strict?: boolean;
}

export interface ObserveOptions extends Project1DOptions {
  /** Maximum visual atoms extracted by Retina (default `512`). */
  maxAtomes?: number;
}

export interface PageActionOutcome {
  ok: boolean;
  world: CycladeWorld;
  view1d: Cyclade1DView;
}

export interface CycladeContext {
  readonly id: string;
  readonly downloadDir: string;
  newPage(pageOpts?: Omit<HeadlessPageOptions, 'browserContextId'> & CycladePageOptions): Promise<CycladePage>;
  pages(): CycladePage[];
  storageState(): Promise<StorageState>;
  cookies(): Promise<CookieParam[]>;
  close(): Promise<void>;
}

export interface CycladeBrowserEventMap {
  popup: PopupTargetInfo;
  disconnected: void;
}

function safeUrlPathname(raw: string): string {
  try {
    return new URL(raw).pathname;
  } catch {
    return '';
  }
}

/** Direct loopback-safe JSON GET (uses `agent: false` so corporate `HTTP_PROXY`/`NODE_USE_ENV_PROXY` never intercepts `http://127.0.0.1:<port>/json/list`). */
function fetchCdpJsonDirect(urlStr: string, timeoutMs = 5_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new Error(`Invalid CDP endpoint URL: ${urlStr}`));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(
      parsed,
      { agent: false, timeout: timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
          if (body.length > 4 * 1024 * 1024) {
            req.destroy(new Error('CDP /json/list response too large'));
          }
        });
        res.on('end', () => {
          if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
            reject(new Error(`CDP /json/list HTTP ${res.statusCode ?? 0}`));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error(`CDP /json/list timeout (${timeoutMs} ms)`)));
    req.on('error', (err) => reject(err));
  });
}

function parseHandle(raw: string | number): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw;
  const s = String(raw ?? '').trim().replace(/^@/, '');
  if (/^\d+$/.test(s)) return Number.parseInt(s, 10);
  return -1;
}

/**
 * Une page vivante du Navigateur Cyclade — pilotée 100 % par `Cyclade-1` + `Cyclade-1D`.
 */
export class CycladePage {
  readonly id: string;
  readonly cdp: CdpSession;
  readonly network: PassiveNetworkObserver;
  private readonly engine: Cyclade1OnnxEngine;
  private readonly closeFn: () => Promise<void>;
  private readonly opts: CycladePageOptions;
  private lastWorld: CycladeWorld | null = null;
  private lastView: Cyclade1DView | null = null;
  private pendingAction: TemporalActionMemory | null = null;
  private lastFocusedBackendId = 0;
  private lastInteractedPoint: [number, number] | null = null;
  private lastBlockedSsrf: SsrfBlockedError | null = null;
  private guardOriginUrl = '';
  private navGuardPromise: Promise<void> | null = null;
  private readonly taintedSecrets = new Set<string>();
  private readonly taintedBackendIds = new Set<number>();
  private readonly grantPermissionsFn?: (permissions: string[], origin?: string) => Promise<void>;
  private readonly navGuardOpts: NavigationGuardOptions;

  constructor(
    id: string,
    cdp: CdpSession,
    engine: Cyclade1OnnxEngine,
    closeFn: () => Promise<void>,
    opts: CycladePageOptions = {},
    grantPermissionsFn?: (permissions: string[], origin?: string) => Promise<void>,
    blockedLocalPorts?: ReadonlySet<number>,
    initialGuardOriginUrl?: string,
  ) {
    this.id = id;
    this.cdp = cdp;
    this.engine = engine;
    this.closeFn = closeFn;
    this.opts = opts;
    this.grantPermissionsFn = grantPermissionsFn;
    if (initialGuardOriginUrl) {
      this.guardOriginUrl = initialGuardOriginUrl;
    }
    const allowedSet = new Set<string>();
    for (const rawOrigin of opts.allowedLoopbackOrigins ?? []) {
      try {
        const parsed = new URL(rawOrigin);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          allowedSet.add(parsed.origin);
        }
      } catch {
        /* ignore malformed entries */
      }
    }
    const blockedPorts = new Set<number>([9222, 9229]);
    if (blockedLocalPorts) {
      for (const p of blockedLocalPorts) {
        if (Number.isInteger(p) && p > 0) blockedPorts.add(p);
      }
    }
    const allowedPrivateList = (opts.allowedPrivateOrigins ?? [])
      .map((s) => String(s ?? '').trim())
      .filter(Boolean);
    this.navGuardOpts = {
      ...(allowedSet.size > 0 ? { allowedLoopbackOrigins: allowedSet } : {}),
      ...(opts.allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(allowedPrivateList.length > 0 ? { allowedPrivateOrigins: allowedPrivateList } : {}),
      blockedLoopbackPorts: blockedPorts,
    };
    this.network = new PassiveNetworkObserver(cdp);
    this.navGuardPromise = this.installPreSocketNavigationGuard();
  }

  private buildSocketSsrfGuardScript(): string {
    const cfg = {
      allowLocalhost: Boolean(this.opts.allowLocalhost),
      allowedLoopbackOrigins: [...(this.navGuardOpts.allowedLoopbackOrigins ?? [])].map((s) => s.toLowerCase()),
      allowPrivateNetwork: Boolean(this.navGuardOpts.allowPrivateNetwork),
      allowedPrivateOrigins: [...(this.navGuardOpts.allowedPrivateOrigins ?? [])].map((s) => String(s).trim().toLowerCase()).filter(Boolean),
      blockedPorts: [...(this.navGuardOpts.blockedLoopbackPorts ?? new Set([9222, 9229]))],
    };
    return `(() => {
      const CFG = ${JSON.stringify(cfg)};
      const g = globalThis;
      const _URL = g.URL;
      const _DOMException = g.DOMException || Error;
      const _ReflectConstruct = Reflect.construct;
      const _defProp = Object.defineProperty;
      const _trimDots = (s) => {
        let h = String(s || '').trim().toLowerCase();
        if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
        while (h.endsWith('.')) h = h.slice(0, -1);
        return h;
      };
      const _parseV4 = (h) => {
        const m = /^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$/.exec(h);
        if (!m) return null;
        const o = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
        return o.every((x) => x >= 0 && x <= 255) ? o : null;
      };
      const _isCloudImds = (h) => {
        if (!h) return true;
        if (/^(?:0x[0-9a-f]+|\\d+)$/.test(h)) return true;
        const v4 = _parseV4(h);
        if (v4) {
          if (v4[0] === 0) return true;
          if (v4[0] === 169 && v4[1] === 254) return true;
          if (v4[0] === 100 && v4[1] === 100 && v4[2] === 100 && v4[3] === 200) return true;
          return false;
        }
        if (h.includes(':')) {
          if (h === '::' || h === '0:0:0:0:0:0:0:0') return true;
          if (h === 'fd00:ec2::254') return true;
          if (/^fe[89ab][0-9a-f]:/i.test(h)) return true;
          if (/^::ffff:(?:169\\.254\\.|0\\.|100\\.100\\.100\\.200$)/i.test(h)) return true;
          return false;
        }
        return (
          h === 'metadata' ||
          h === 'metadata.google.internal' ||
          h === 'metadata.goog' ||
          h === 'instance-data' ||
          h === 'instance-data.ec2.internal' ||
          h === 'metadata.ec2.internal' ||
          h === 'metadata.azure.internal' ||
          h === 'metadata.nic.internal' ||
          h === 'metadata.tencentyun.com' ||
          h.endsWith('.metadata.google.internal') ||
          h.endsWith('.metadata.goog') ||
          h.endsWith('.metadata.tencentyun.com') ||
          ((h.startsWith('metadata.') || h.startsWith('instance-data.')) && (h.endsWith('.internal') || h.endsWith('.local')))
        );
      };
      const _isLoopback = (h) => {
        if (!h) return false;
        if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
        if (/^::ffff:(?:127\\.|7f[0-9a-f]{2}:)/i.test(h)) return true;
        if (/^(?:127|0177|0x7f)(?:\\.|$)/i.test(h)) return true;
        const v4 = _parseV4(h);
        return Boolean(v4 && v4[0] === 127);
      };
      const _isLoopbackOrUnspec = (h) => _isLoopback(h) || h === '::' || /^0(?:\\.|$)/.test(h) || /^::ffff:0\\./i.test(h);
      const _isIntranet = (h) => {
        if (!h || _isCloudImds(h) || _isLoopback(h)) return false;
        const v4 = _parseV4(h);
        if (v4) {
          if (v4[0] === 10) return true;
          if (v4[0] === 172 && v4[1] >= 16 && v4[1] <= 31) return true;
          if (v4[0] === 192 && v4[1] === 168) return true;
          if (v4[0] === 100 && v4[1] >= 64 && v4[1] <= 127) return true;
          return false;
        }
        if (h.includes(':')) return /^f[cd][0-9a-f]{2}:/i.test(h);
        if (
          h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || h.endsWith('.corp') ||
          h.endsWith('.intranet') || h.endsWith('.private') || h.endsWith('.localdomain') || h.endsWith('.home.arpa')
        ) return true;
        return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(h);
      };
      const _effPort = (u) => {
        if (u.port) { const n = Number(u.port); if (Number.isInteger(n) && n > 0 && n <= 65535) return n; }
        return (u.protocol === 'wss:' || u.protocol === 'https:') ? 443 : 80;
      };
      const _matchesPrivateAllow = (h, port, isTls) => {
        const proto = isTls ? 'https:' : 'http:';
        const v4 = _parseV4(h);
        const u32 = v4 ? ((((v4[0] << 24) >>> 0) + ((v4[1] << 16) >>> 0) + ((v4[2] << 8) >>> 0) + v4[3]) >>> 0) : null;
        for (const entry of CFG.allowedPrivateOrigins) {
          if (entry.includes('/') && !entry.includes('://')) {
            const cm = /^(\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3})\\/(\\d{1,2})$/.exec(entry);
            if (cm && u32 !== null) {
              const co = _parseV4(cm[1]);
              const pref = Number(cm[2]);
              if (co && pref >= 8 && pref <= 32) {
                const okRange = (co[0] === 10) || (co[0] === 172 && co[1] >= 16 && co[1] <= 31 && pref >= 12) || (co[0] === 192 && co[1] === 168 && pref >= 16) || (co[0] === 100 && co[1] >= 64 && co[1] <= 127 && pref >= 10);
                if (okRange) {
                  const mask = pref === 32 ? 0xffffffff : ((0xffffffff << (32 - pref)) >>> 0);
                  const net = (((((co[0] << 24) >>> 0) + ((co[1] << 16) >>> 0) + ((co[2] << 8) >>> 0) + co[3]) >>> 0) & mask) >>> 0;
                  if (((u32 & mask) >>> 0) === net) return true;
                }
              }
            }
            continue;
          }
          const wm = /^(?:(https?):\\/\\/)?\\*\\.([a-z0-9.-]+)(?::(\\d{1,5}))?$/.exec(entry);
          if (wm) {
            const rProto = wm[1] ? wm[1] + ':' : null;
            const suf = _trimDots(wm[2]);
            const rPort = wm[3] ? Number(wm[3]) : null;
            if (suf && !suf.includes('*') && !_isCloudImds(suf) && !_isLoopback(suf)) {
              if ((!rProto || rProto === proto) && (rPort === null || rPort === port) && h.endsWith('.' + suf)) return true;
            }
            continue;
          }
          if (/^https?:\\/\\//.test(entry)) {
            try {
              const pu = new _URL(entry);
              const ph = _trimDots(pu.hostname);
              if (ph === h && _effPort(pu) === port) return true;
            } catch {}
            continue;
          }
          const bare = _trimDots(entry.split(':')[0]);
          if (bare && bare === h && _isIntranet(bare)) return true;
        }
        return false;
      };
      const _assertSocketUrl = (rawUrl, kind) => {
        let u;
        try {
          u = new _URL(String(rawUrl), g.location ? g.location.href : undefined);
        } catch {
          throw new _DOMException('Blocked invalid ' + kind + ' URL', 'SecurityError');
        }
        if (kind === 'WebTransport') {
          if (u.protocol !== 'https:') throw new _DOMException('Blocked non-https WebTransport URL', 'SecurityError');
        } else if (u.protocol !== 'ws:' && u.protocol !== 'wss:' && u.protocol !== 'http:' && u.protocol !== 'https:') {
          throw new _DOMException('Blocked forbidden WebSocket scheme: ' + u.protocol, 'SecurityError');
        }
        const host = _trimDots(u.hostname);
        const port = _effPort(u);
        const isTls = u.protocol === 'wss:' || u.protocol === 'https:';
        if (_isLoopbackOrUnspec(host) && CFG.blockedPorts.includes(port)) {
          throw new _DOMException('Blocked ' + kind + ' to local debugger port :' + port, 'SecurityError');
        }
        if (_isCloudImds(host)) {
          throw new _DOMException('Blocked ' + kind + ' to cloud metadata / link-local host ' + host, 'SecurityError');
        }
        let curHost = '';
        let curPort = 0;
        let curHttp = false;
        try {
          if (g.location && g.location.href) {
            const cu = new _URL(g.location.href);
            if (cu.protocol === 'http:' || cu.protocol === 'https:') {
              curHttp = true;
              curHost = _trimDots(cu.hostname);
              curPort = _effPort(cu);
            }
          }
        } catch {}
        if (curHttp && curHost === host && curPort === port) return;
        if (_isLoopback(host)) {
          const httpOrigin = (isTls ? 'https://' : 'http://') + (host.includes(':') ? '[' + host + ']' : host) + ((isTls && port === 443) || (!isTls && port === 80) ? '' : ':' + port);
          if (CFG.allowLocalhost && curHttp && _isLoopback(curHost) && CFG.allowedLoopbackOrigins.includes(httpOrigin)) {
            return;
          }
          throw new _DOMException('Blocked cross-origin loopback ' + kind + ' to ' + host + ':' + port, 'SecurityError');
        }
        if (_isIntranet(host)) {
          const curIsPublic = curHttp && !_isLoopback(curHost) && !_isIntranet(curHost) && !_isCloudImds(curHost);
          if (curIsPublic) {
            throw new _DOMException('Blocked public-to-private ' + kind + ' pivot to ' + host, 'SecurityError');
          }
          if (CFG.allowPrivateNetwork || _matchesPrivateAllow(host, port, isTls)) return;
          throw new _DOMException('Blocked private intranet ' + kind + ' to ' + host, 'SecurityError');
        }
      };
      if (typeof g.WebSocket === 'function' && !g.WebSocket.__cycladeGuarded) {
        const OrigWS = g.WebSocket;
        const GuardedWS = new Proxy(OrigWS, {
          construct(target, args, newTarget) {
            _assertSocketUrl(args[0], 'WebSocket');
            return _ReflectConstruct(target, args, newTarget === GuardedWS ? target : newTarget);
          },
          get(target, prop, receiver) {
            if (prop === '__cycladeGuarded') return true;
            return Reflect.get(target, prop, target);
          },
        });
        try {
          _defProp(g, 'WebSocket', { value: GuardedWS, writable: false, configurable: false, enumerable: true });
        } catch {
          try { g.WebSocket = GuardedWS; } catch {}
        }
      }
      if (typeof g.WebTransport === 'function' && !g.WebTransport.__cycladeGuarded) {
        const OrigWT = g.WebTransport;
        const GuardedWT = new Proxy(OrigWT, {
          construct(target, args, newTarget) {
            _assertSocketUrl(args[0], 'WebTransport');
            return _ReflectConstruct(target, args, newTarget === GuardedWT ? target : newTarget);
          },
          get(target, prop, receiver) {
            if (prop === '__cycladeGuarded') return true;
            return Reflect.get(target, prop, target);
          },
        });
        try {
          _defProp(g, 'WebTransport', { value: GuardedWT, writable: false, configurable: false, enumerable: true });
        } catch {
          try { g.WebTransport = GuardedWT; } catch {}
        }
      }
    })();`;
  }

  private installPreSocketNavigationGuard(): Promise<void> {
    if (typeof this.cdp.setNavigationGuard !== 'function') return Promise.resolve();
    const blockedUrlPatterns = [
      '*://169.254.*',
      '*://100.100.100.200/*',
      '*://metadata.google.internal/*',
      '*://metadata.goog/*',
      '*://*.metadata.goog/*',
      '*://instance-data*',
      '*://metadata.ec2.internal/*',
      '*://metadata.azure.internal/*',
      '*://metadata.nic.internal/*',
      '*://metadata.tencentyun.com/*',
      '*://[fd00:ec2::254]/*',
    ];
    for (const p of this.navGuardOpts.blockedLoopbackPorts ?? new Set([9222, 9229])) {
      blockedUrlPatterns.push(`*://*:${p}/*`, `*://*:${p}`);
    }
    const navP = this.cdp
      .setNavigationGuard(async ({ url, isMainFrame }) => {
        const raw = (url || '').trim();
        if (!raw || raw === 'about:blank' || raw === 'about:srcdoc') return;
        const checkUrl = raw.replace(/^ws:/i, 'http:').replace(/^wss:/i, 'https:');
        const activeCur = this.guardOriginUrl || this.lastWorld?.url || '';
        try {
          await assertSafeNavigationUrlWithDns(
            checkUrl,
            activeCur,
            Boolean(this.opts.allowLocalhost),
            this.navGuardOpts,
          );
        } catch (err) {
          if (err instanceof SsrfBlockedError && isMainFrame) {
            this.lastBlockedSsrf = err;
          }
          throw err;
        }
      })
      .catch(() => {});
    const sockP =
      typeof this.cdp.setSocketSsrfProtection === 'function'
        ? this.cdp
            .setSocketSsrfProtection({
              blockedUrlPatterns,
              guardScript: this.buildSocketSsrfGuardScript(),
            })
            .catch(() => {})
        : Promise.resolve();
    return Promise.all([navP, sockP]).then(() => undefined);
  }

  private async ensureNavigationGuardReady(): Promise<void> {
    if (this.navGuardPromise) {
      await this.navGuardPromise;
    }
  }

  private async consumeBlockedSsrf(actionName: string, t0: number): Promise<void> {
    const blocked = this.lastBlockedSsrf;
    if (!blocked) return;
    this.lastBlockedSsrf = null;
    this.guardOriginUrl = '';
    await this.cdp.send('Page.navigate', { url: 'about:blank' }, 3_000).catch(() => {});
    this.notifyDone(actionName, t0, false, blocked.url);
    throw blocked;
  }

  get world(): CycladeWorld | null {
    return this.lastWorld;
  }

  get view1d(): Cyclade1DView | null {
    return this.lastView;
  }

  get trace(): CausalTraceBuffer | undefined {
    return this.opts.trace;
  }

  private makeSyntheticCommitVerdict(
    scene12: string,
    reason: string,
    nodeIdx = -1,
  ): CommitGateRequest['verdict'] {
    return {
      nodeIdx,
      role40: 'COMMIT_CTA',
      roleConf: 1,
      scene12,
      predictedCausal: 'COMMIT_ACTION',
      causalConf: 1,
      pCommitAction: 1,
      pCommitCta: 1,
      pDismissOverlay: 0,
      pObstacleExit: 0,
      isDisabled: false,
      isDisabledVisual: false,
      isInvalid: false,
      isLoading: false,
      requiresConfirmation: true,
      reason,
      enablesTargets: [],
      revealsTargets: [],
      controlsTargets: [],
      boundErrorSources: [],
    };
  }

  /** Returns the set of secret values tainted on this page (for downstream redaction in MCP/SDK logs). */
  getTaintedSecrets(): ReadonlySet<string> {
    return this.taintedSecrets;
  }

  /** Registers a resolved secret value (raw and URL-encoded forms) so `Cyclade-1D`, `console()`, and `networkJson()` auto-redact it. */
  registerTaintedSecret(secret: string): void {
    const trimmed = String(secret ?? '').trim();
    if (trimmed.length < 4) return;
    this.taintedSecrets.add(trimmed);
    try {
      const enc = encodeURIComponent(trimmed);
      if (enc.length >= 4 && enc !== trimmed) this.taintedSecrets.add(enc);
    } catch { /* ignore malformed surrogate */ }
  }

  /** @internal Returns the best-known current/origin URL for opener SSRF checks on popups. */
  getCurrentKnownUrl(): string {
    const live = (this.cdp.lastUrl || '').trim();
    if (live && live !== 'about:blank' && live !== 'about:srcdoc') return live;
    return this.lastWorld?.url || this.guardOriginUrl || '';
  }

  /** @internal Installs the pre-socket guard and validates the live popup URL against `openerUrl` (closes TOCTOU races). */
  async verifyPopupNavigationSafe(openerUrl: string): Promise<void> {
    const t0 = Date.now();
    if (openerUrl && !this.guardOriginUrl) {
      this.guardOriginUrl = openerUrl;
    }
    await this.ensureNavigationGuardReady();
    await this.consumeBlockedSsrf('attach_popup', t0);
    const mainUrlsToCheck = new Set<string>();
    const childUrlsToCheck = new Set<string>();
    const addCandidate = (bucket: Set<string>, u: unknown): void => {
      if (typeof u !== 'string') return;
      const trimmed = u.trim();
      if (trimmed && trimmed !== 'about:blank' && trimmed !== 'about:srcdoc') {
        bucket.add(trimmed);
      }
    };
    addCandidate(mainUrlsToCheck, this.cdp.lastUrl);
    const landedRes = (await this.cdp
      .send('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, 1_200)
      .catch(() => null)) as { result?: { value?: string } } | null;
    addCandidate(mainUrlsToCheck, landedRes?.result?.value);
    type CdpFrameTreeNode = { frame?: { url?: string }; childFrames?: CdpFrameTreeNode[] };
    const frameTree = (await this.cdp
      .send('Page.getFrameTree', {}, 1_200)
      .catch(() => null)) as { frameTree?: CdpFrameTreeNode } | null;
    addCandidate(mainUrlsToCheck, frameTree?.frameTree?.frame?.url);
    const collectChildFrameUrls = (children: CdpFrameTreeNode[] | undefined, depth = 0): void => {
      if (!Array.isArray(children) || depth > 16) return;
      for (const child of children) {
        addCandidate(childUrlsToCheck, child?.frame?.url);
        collectChildFrameUrls(child?.childFrames, depth + 1);
      }
    };
    collectChildFrameUrls(frameTree?.frameTree?.childFrames);
    const hist = (await this.cdp
      .send('Page.getNavigationHistory', {}, 1_200)
      .catch(() => null)) as { currentIndex?: number; entries?: Array<{ url?: string }> } | null;
    if (hist && Array.isArray(hist.entries) && typeof hist.currentIndex === 'number') {
      addCandidate(mainUrlsToCheck, hist.entries[hist.currentIndex]?.url);
    }
    let lastValidMainUrl = '';
    for (const candidateUrl of mainUrlsToCheck) {
      await assertSafeNavigationUrlWithDns(
        candidateUrl,
        openerUrl,
        Boolean(this.opts.allowLocalhost),
        this.navGuardOpts,
      );
      lastValidMainUrl = candidateUrl;
    }
    const childOrigin = lastValidMainUrl || openerUrl;
    for (const childUrl of childUrlsToCheck) {
      await assertSafeNavigationUrlWithDns(
        childUrl,
        childOrigin,
        Boolean(this.opts.allowLocalhost),
        this.navGuardOpts,
      );
    }
    if (lastValidMainUrl) {
      this.guardOriginUrl = lastValidMainUrl;
    }
  }

  /** Returns this page's effective Anti-SSRF navigation policy (for `.webmcp` replay/flow inheritance). */
  getNavigationSecurityPolicy(): {
    allowLocalhost: boolean;
    allowedLoopbackOrigins?: ReadonlySet<string>;
    allowPrivateNetwork?: boolean;
    allowedPrivateOrigins?: readonly string[];
    blockedLoopbackPorts?: ReadonlySet<number>;
    ignoreHTTPSErrors?: boolean;
  } {
    return {
      allowLocalhost: Boolean(this.opts.allowLocalhost),
      ...(this.navGuardOpts.allowedLoopbackOrigins
        ? { allowedLoopbackOrigins: this.navGuardOpts.allowedLoopbackOrigins }
        : {}),
      ...(this.navGuardOpts.allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
      ...(Array.isArray(this.navGuardOpts.allowedPrivateOrigins) && this.navGuardOpts.allowedPrivateOrigins.length > 0
        ? { allowedPrivateOrigins: this.navGuardOpts.allowedPrivateOrigins }
        : {}),
      ...(this.navGuardOpts.blockedLoopbackPorts
        ? { blockedLoopbackPorts: this.navGuardOpts.blockedLoopbackPorts }
        : {}),
      ...(this.opts.ignoreHTTPSErrors ? { ignoreHTTPSErrors: true } : {}),
    };
  }

  /** Returns the configured Commit Gate handler adapter for `.webmcp` replay & flow runners. */
  getCommitGateHandler():
    | ((req: { action: string; target: string; url: string; reason: string }) => Promise<boolean> | boolean)
    | undefined {
    const fn = this.opts.onCommitGate;
    if (!fn) return undefined;
    return async (req) => {
      const scene12 = this.lastWorld?.scene12 ?? 'UNKNOWN';
      const d = await fn({
        action: (req.action === 'press_enter' || req.action === 'type_submit' ? req.action : 'click') as CommitGateRequest['action'],
        target: req.target,
        nodeIdx: -1,
        url: req.url,
        scene12,
        verdict: this.makeSyntheticCommitVerdict(scene12, req.reason, -1),
      });
      return d === true || d === 'allow';
    };
  }

  /** Programmatically focuses a resolved node (used before `press_enter` on anchored `.webmcp` steps). */
  async focusNode(target: string | number): Promise<boolean> {
    const world = await this.ensureWorld();
    const node = this.resolveNode(target, world);
    if (!node) return false;
    const sendFn = node.atom.frameSessionId
      ? (m: string, pr: Record<string, unknown>) => this.cdp.sendTo(node.atom.frameSessionId!, m, pr, 1_500)
      : (m: string, pr: Record<string, unknown>) => this.cdp.send(m, pr, 1_500);
    await sendFn('DOM.focus', { backendNodeId: node.atom.backendId }).catch(() => null);
    this.recordInteractedNode(node);
    return true;
  }

  private recordInteractedNode(node: CycladeNode): void {
    this.lastFocusedBackendId = node.atom.backendId;
    const [vx, vy, vw, vh] = node.atom.vpRect;
    if (vw > 0 && vh > 0) {
      this.lastInteractedPoint = [Math.round(vx + vw * 0.5), Math.round(vy + vh * 0.5)];
    }
  }

  /** Resolves the currently focused node using live `document.activeElement` (crossing Shadow DOM) before neural/history fallbacks. */
  private async resolveFocusedNodeLive(world: CycladeWorld): Promise<CycladeNode | null> {
    try {
      const evalRes = (await this.cdp
        .send(
          'Runtime.evaluate',
          {
            expression: `(() => {
              let el = document.activeElement;
              while (el && el.shadowRoot && el.shadowRoot.activeElement) {
                el = el.shadowRoot.activeElement;
              }
              if (!el || el === document.body || el === document.documentElement) return null;
              const r = el.getBoundingClientRect();
              return {
                tag: el.tagName,
                text: (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
                rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
              };
            })()`,
            returnByValue: true,
          },
          600,
        )
        .catch(() => null)) as { result?: { value?: { tag: string; text: string; rect: [number, number, number, number] } | null } } | null;
      const ae = evalRes?.result?.value;
      if (ae && Array.isArray(ae.rect) && ae.rect[2] > 0 && ae.rect[3] > 0) {
        const [ax, ay, aw, ah] = ae.rect;
        let best: CycladeNode | null = null;
        let bestDist = Infinity;
        for (const n of world.nodes) {
          if (n.atom.occluded || n.atom.opticallyInvisible) continue;
          const [vx, vy, vw, vh] = n.atom.vpRect;
          const dist = Math.abs(vx - ax) + Math.abs(vy - ay) + Math.abs(vw - aw) + Math.abs(vh - ah);
          const tagBonus = n.atom.tag === ae.tag ? 0 : 12;
          if (dist + tagBonus < bestDist && dist <= 24) {
            bestDist = dist + tagBonus;
            best = n;
          }
        }
        if (best) return best;
      }
    } catch {
      /* fallback to neural state / lastFocusedBackendId */
    }
    const byState = world.nodes.find(
      (n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.state12.focused >= 0.55,
    );
    if (byState) return byState;
    if (this.lastFocusedBackendId > 0) {
      const byBid = world.nodes.find(
        (n) => !n.atom.occluded && !n.atom.opticallyInvisible && n.atom.backendId === this.lastFocusedBackendId,
      );
      if (byBid) return byBid;
    }
    return null;
  }

  private async enforceCommitGate(
    action: CommitGateRequest['action'],
    label: string,
    nodeIdx: number,
    world: CycladeWorld,
    verdict: CommitGateRequest['verdict'],
    explicitConfirm: boolean | undefined,
    t0: number,
    forbidCommit?: boolean,
  ): Promise<void> {
    if (!verdict.requiresConfirmation) return;
    // Unconditional fail-closed deny (e.g. `.webmcp` flow `permissions.allowCommit === false`):
    // bypasses BOTH `confirmCommit: true` AND host `onCommitGate` callbacks!
    if (forbidCommit === true) {
      this.notifyDone(action, t0, false, label);
      throw new CommitGateError(label, nodeIdx, verdict);
    }
    // Explicit per-call `confirmCommit: false` ALWAYS takes precedence over page-level `confirmCommit: true`!
    let approved = explicitConfirm !== undefined ? Boolean(explicitConfirm) : Boolean(this.opts.confirmCommit);
    if (!approved && this.opts.onCommitGate) {
      const d = await this.opts.onCommitGate({
        action,
        target: label,
        nodeIdx,
        url: world.url,
        scene12: world.scene12,
        verdict,
      });
      approved = d === true || d === 'allow';
    }
    if (!approved) {
      this.notifyDone(action, t0, false, label);
      throw new CommitGateError(label, nodeIdx, verdict);
    }
  }

  private checkAborted(): void {
    if (this.opts.signal?.aborted) {
      throw new AbortError(
        `CycladePage action aborted${this.opts.signal.reason ? `: ${String(this.opts.signal.reason)}` : ''}`,
      );
    }
  }

  private sleepAbortable(ms: number): Promise<void> {
    const sig = this.opts.signal;
    if (!sig) return sleep(ms);
    if (sig.aborted) return Promise.reject(new AbortError());
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(t);
        reject(new AbortError(`CycladePage action aborted${sig.reason ? `: ${String(sig.reason)}` : ''}`));
      };
      const t = setTimeout(() => {
        sig.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      t.unref?.();
      sig.addEventListener('abort', onAbort, { once: true });
    });
  }

  private async guardPolicy(action: string, target?: string, value?: unknown): Promise<void> {
    this.checkAborted();
    if (!this.opts.onBeforeAction) return;
    const dec = await this.opts.onBeforeAction({ action, target, url: this.lastWorld?.url || '', value });
    if (dec === false || dec === 'deny') throw new ActionPolicyError(action, target);
  }

  private notifyDone(action: string, t0: number, ok: boolean, target?: string): void {
    if (!this.opts.onAfterAction) return;
    try {
      this.opts.onAfterAction({ action, target, url: this.lastWorld?.url || '', ok, ms: Date.now() - t0 });
    } catch {}
  }

  private async ensureWorld(): Promise<CycladeWorld> {
    if (this.lastWorld) return this.lastWorld;
    return (await this.observe()).world;
  }

  /** Résout un `@id`, un entier, un libellé sémantique ou une icône 256-D dans `CycladeWorld`. */
  resolveNode(
    target: string | number,
    world: CycladeWorld,
    opts?: ResolveNodeOptions,
  ): CycladeNode | null {
    const fieldsOnly = Boolean(opts?.fieldsOnly);
    const wantedRegion = opts?.region === 'MAIN' ? 'MAIN_STAGE' : opts?.region;
    const wantedRole = opts?.role ? String(opts.role).trim().toLowerCase() : '';
    const isField = (nd: CycladeNode) => {
      const a = nd.atom;
      return Boolean(
        a.isNativeInput ||
          a.isNativeSelect ||
          a.isNativeCheckRadio ||
          a.isEditable ||
          a.tag === 'TEXTAREA' ||
          /^(?:textbox|searchbox|combobox|listbox|spinbutton|slider|checkbox|radio|switch)$/.test((a.roleAttr || '').toLowerCase()),
      );
    };
    const matchesFilters = (nd: CycladeNode): boolean => {
      if (fieldsOnly && !isField(nd)) return false;
      if (wantedRegion) {
        const regOk =
          nd.region8 === wantedRegion ||
          (wantedRegion === 'OVERLAY' && nd.atom.zPlane >= 1);
        if (!regOk) return false;
      }
      if (wantedRole) {
        const roleOk =
          nd.role40.toLowerCase() === wantedRole ||
          (nd.atom.roleAttr || '').toLowerCase() === wantedRole ||
          nd.atom.tag.toLowerCase() === wantedRole;
        if (!roleOk) return false;
      }
      return true;
    };

    const idx = parseHandle(target);
    if (idx >= 0 && idx < world.nodes.length) {
      const nd = world.nodes[idx];
      if (matchesFilters(nd)) return nd;
    }

    const q = String(target ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!q) return null;

    const candidates: Array<{ nd: CycladeNode; rawSc: number; sc: number }> = [];
    for (const nd of world.nodes) {
      if (nd.atom.occluded || nd.atom.opticallyInvisible || nd.atom.tag.startsWith('::')) continue;
      if (!matchesFilters(nd)) continue;
      const lbl = world.labelOf(nd.idx).toLowerCase();
      const own = nd.atom.texte.trim().toLowerCase();
      const ph = nd.atom.placeholder.trim().toLowerCase();
      const nm = (nd.atom.domName || '').trim().toLowerCase();
      const hay = [lbl, own, ph, nm].filter(Boolean);
      let rawSc = 0;
      for (const h of hay) {
        if (h === q) rawSc = Math.max(rawSc, 1.0);
        else if (h.includes(q)) rawSc = Math.max(rawSc, 0.72 + 0.20 * (q.length / h.length));
      }
      if (rawSc >= 0.72) {
        let sc = rawSc;
        if (nd.interactive) sc += 0.12;
        if (nd.atom.inViewport) sc += 0.05;
        if (nd.atom.zPlane >= 1) sc += 0.08;
        if (!fieldsOnly) {
          const isActionBtn = Boolean(
            nd.atom.isNativeButton ||
              (nd.atom.roleAttr || '').toLowerCase() === 'button' ||
              nd.role40 === 'PRIMARY_CTA' ||
              nd.role40 === 'COMMIT_CTA' ||
              nd.role40 === 'ACTION_BUTTON',
          );
          if (isActionBtn && (nd.atom.zPlane >= 1 || nd.region8 === 'MAIN_STAGE' || nd.region8 === 'OVERLAY')) {
            sc += 0.06;
          } else if (nd.atom.isNativeLink && (nd.region8 === 'TOP_BAR' || nd.region8 === 'BOTTOM_BAR')) {
            sc -= 0.03;
          }
        }
        candidates.push({ nd, rawSc, sc });
      }
    }

    if (candidates.length > 0) {
      candidates.sort(
        (a, b) =>
          b.sc - a.sc ||
          a.nd.atom.docRect[1] - b.nd.atom.docRect[1] ||
          a.nd.atom.docRect[0] - b.nd.atom.docRect[0],
      );
      if (opts?.nth !== undefined) {
        const topRaw = Math.max(...candidates.map((c) => c.rawSc));
        const tier = candidates
          .filter((c) => c.rawSc >= topRaw - 0.12)
          .sort(
            (a, b) =>
              a.nd.atom.docRect[1] - b.nd.atom.docRect[1] ||
              a.nd.atom.docRect[0] - b.nd.atom.docRect[0],
          );
        const picked = tier[opts.nth];
        return picked ? picked.nd : null;
      }
      if (opts?.strict) {
        const topRaw = candidates[0].rawSc;
        const tied = candidates
          .filter((c) => c.rawSc >= topRaw - 0.04)
          .sort(
            (a, b) =>
              a.nd.atom.docRect[1] - b.nd.atom.docRect[1] ||
              a.nd.atom.docRect[0] - b.nd.atom.docRect[0],
          );
        if (tied.length >= 2) {
          throw new AmbiguousTargetError(
            target,
            tied.map((c) => ({
              nodeIdx: c.nd.idx,
              label: world.labelOf(c.nd.idx) || c.nd.atom.texte.trim() || `@${c.nd.idx}`,
              region8: c.nd.region8,
              role40: c.nd.role40,
            })),
          );
        }
      }
      return candidates[0].nd;
    }

    // Repli zero-shot multilingue `iconAlign256` STRICTEMENT réservé aux boutons-icônes sans texte visible
    // (ne JAMAIS cliquer un bouton textuel différent comme "Page 2" lorsqu'on cherche "Next Page" !).
    if (!fieldsOnly) {
      const hasVisibleText = (n: CycladeNode): boolean => {
        const lbl = (world.labelOf(n.idx) || '').trim();
        const own = (n.atom.texte || '').trim();
        const combined = lbl || own;
        return (
          combined.length > 0 &&
          !/^[\uE000-\uF8FF\uFE00-\uFE0F\u200B-\u200D\uFFF0-\uFFFF]+$/.test(combined)
        );
      };
      const occludedMask = world.nodes.map((n) => Boolean(n.atom.occluded || n.atom.opticallyInvisible));
      const interactiveMask = world.nodes.map(
        (n) => n.interactive && !hasVisibleText(n) && matchesFilters(n),
      );
      if (interactiveMask.some(Boolean)) {
        const hit = this.engine.findBestIcons256(q, world.perception, {
          limit: 1,
          minScore: 0.36,
          occludedMask,
          interactiveMask,
        })[0];
        if (hit && world.nodes[hit.idx]) return world.nodes[hit.idx];
      }
    }
    return null;
  }

  /**
   * When a named target control (`'Sort By'`, `'Status'`, etc.) is currently scrolled out of view inside an inner
   * `overflow-y: auto|scroll` pane (so Retina overflow-clipping omitted it), smoothly scroll that inner pane to
   * reveal the visible control and re-observe via Retina + Cyclade-1 (zero Anti-IPI leakage — never returns raw DOM text).
   */
  private async revealClippedControlInInnerPane(
    target: string | number,
    world: CycladeWorld,
    resolveOpts?: ResolveNodeOptions,
  ): Promise<{ world: CycladeWorld; node: CycladeNode } | null> {
    if (typeof target !== 'string' || parseHandle(target) >= 0) return null;
    const q = target.replace(/\s+/g, ' ').trim().toLowerCase();
    if (q.length < 2) return null;
    const hasScrollablePane = world.retina.champ.boites.some((b) => b.scrollable);
    if (!hasScrollablePane) return null;
    const fieldsOnly = Boolean(resolveOpts?.fieldsOnly);
    const expr = `(() => {
      const q = ${JSON.stringify(q)};
      const fieldsOnly = ${JSON.stringify(fieldsOnly)};
      const scrollers = [];
      for (const el of document.querySelectorAll('*')) {
        if (el.scrollHeight <= el.clientHeight + 16) continue;
        const cs = getComputedStyle(el);
        if (cs.overflowY !== 'auto' && cs.overflowY !== 'scroll' && cs.overflowY !== 'overlay') continue;
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) continue;
        const r = el.getBoundingClientRect();
        if (r.width >= 120 && r.height >= 120 && r.bottom > 0 && r.top < window.innerHeight) {
          scrollers.push({ el, r });
        }
      }
      if (scrollers.length === 0) return false;
      const sel = fieldsOnly
        ? 'input:not([type="hidden"]), select, textarea, [role="combobox"], [role="listbox"], [role="textbox"], [role="searchbox"], [role="checkbox"], [role="radio"], [role="switch"], [role="slider"]'
        : 'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="link"], [role="combobox"], [role="listbox"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="menuitemradio"]';
      const labelTextOf = (ctrl) => {
        const parts = [];
        const al = ctrl.getAttribute('aria-label');
        if (al) parts.push(al);
        const ph = ctrl.getAttribute('placeholder');
        if (ph) parts.push(ph);
        if (ctrl.id) {
          const lb = document.querySelector('label[for="' + CSS.escape(ctrl.id) + '"]');
          if (lb && lb.innerText) parts.push(lb.innerText);
        }
        const wrapLb = ctrl.closest && ctrl.closest('label');
        if (wrapLb && wrapLb.innerText) parts.push(wrapLb.innerText);
        if (ctrl.tagName !== 'SELECT' && ctrl.innerText) parts.push(ctrl.innerText);
        return parts.join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
      };
      for (const sc of scrollers) {
        for (const ctrl of sc.el.querySelectorAll(sel)) {
          const cs = getComputedStyle(ctrl);
          if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') < 0.1) continue;
          if (ctrl.getAttribute('aria-hidden') === 'true') continue;
          const cr = ctrl.getBoundingClientRect();
          const clippedOutside = cr.bottom <= sc.r.top + 4 || cr.top >= sc.r.bottom - 4;
          if (!clippedOutside) continue;
          const hay = labelTextOf(ctrl);
          if (hay && (hay === q || hay.includes(q))) {
            try { ctrl.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }); } catch {}
            return true;
          }
        }
      }
      return false;
    })()`;
    const scrolled = Boolean(
      await this.cdp
        .send('Runtime.evaluate', { expression: expr, returnByValue: true }, 1_200)
        .then((r) => (r as { result?: { value?: boolean } })?.result?.value)
        .catch(() => false),
    );
    if (!scrolled) return null;
    await this.sleepAbortable(45);
    const freshObs = await this.observe();
    const freshNode =
      (fieldsOnly ? this.resolveNode(target, freshObs.world, resolveOpts) : null) ??
      this.resolveNode(target, freshObs.world, { ...resolveOpts, fieldsOnly: false });
    return freshNode ? { world: freshObs.world, node: freshNode } : null;
  }

  // ── 1. OBSERVE (Retina → Cyclade-1 → Cyclade-1D) ──
  async observe(projOpts?: ObserveOptions): Promise<{ world: CycladeWorld; view1d: Cyclade1DView }> {
    this.checkAborted();
    const retina = await captureRetinaFrame(this.cdp, {
      captureCrops: this.opts.captureCrops !== false,
      ...(projOpts?.maxAtomes !== undefined ? { maxAtomes: projOpts.maxAtomes } : {}),
    });
    this.checkAborted();
    const prev = this.lastWorld ? { world: this.lastWorld, action: this.pendingAction } : null;
    this.pendingAction = null;
    const world = await perceiveCycladeWorld(this.engine, retina, prev, {
      httpStatus: this.cdp.lastMainDocStatus,
    });
    const mergedTaintedValues =
      this.taintedSecrets.size > 0 || (projOpts?.taintedValues && projOpts.taintedValues.size > 0)
        ? new Set<string>([...this.taintedSecrets, ...(projOpts?.taintedValues ?? [])])
        : undefined;
    const mergedTaintedBackendIds =
      this.taintedBackendIds.size > 0 || (projOpts?.taintedBackendIds && projOpts.taintedBackendIds.size > 0)
        ? new Set<number>([...this.taintedBackendIds, ...(projOpts?.taintedBackendIds ?? [])])
        : undefined;
    const view1d = projectWorldTo1D(world, {
      ...projOpts,
      ...(mergedTaintedValues ? { taintedValues: mergedTaintedValues } : {}),
      ...(mergedTaintedBackendIds ? { taintedBackendIds: mergedTaintedBackendIds } : {}),
    });
    this.lastWorld = world;
    this.lastView = view1d;
    if (world.url && world.url !== 'about:blank') {
      this.guardOriginUrl = world.url;
    }
    return { world, view1d };
  }

  /** Computes deterministic causal transition telemetry (`before -> after`) for `.webmcp` trace compilation. */
  private computeTraceTransition(
    before: CycladeWorld,
    after: CycladeWorld,
    targetNode?: CycladeNode,
    clientErrorTriggered = false,
  ): {
    openedOverlay: boolean;
    revealedNodesCount: number;
    unlockedControl: boolean;
    noOp: boolean;
    wasBlockingOverlay: boolean;
    targetInOverlay: boolean;
    validationErrorAppeared: boolean;
  } {
    const countOverlayNodes = (w: CycladeWorld, interactiveOnly = false): number => {
      let c = 0;
      for (const n of w.nodes) {
        if (n.atom.occluded || n.atom.opticallyInvisible) continue;
        // Never count transient validation alerts (`role="alert"` / `ALERT_ERROR`) as opening a new overlay!
        if (n.atom.roleAttr === 'alert' || n.role40 === 'ALERT_ERROR') continue;
        if (interactiveOnly && !n.interactive) continue;
        if (n.atom.zPlane >= 1 || n.region8 === 'OVERLAY' || n.region8 === 'POPOVER') {
          c++;
        }
      }
      return c;
    };
    const countValidationSignals = (w: CycladeWorld): number => {
      let c = 0;
      for (const n of w.nodes) {
        if (n.atom.occluded || n.atom.opticallyInvisible) continue;
        if (
          (n.role40 === 'ALERT_ERROR' && n.roleConf >= 0.45) ||
          n.atom.roleAttr === 'alert' ||
          n.guard.isInvalid ||
          n.atom.invalid
        ) {
          c++;
        }
      }
      return c;
    };
    const beforeOverlayCount = countOverlayNodes(before);
    const afterOverlayCount = countOverlayNodes(after);
    const beforeInteractiveOverlay = countOverlayNodes(before, true);
    const afterInteractiveOverlay = countOverlayNodes(after, true);

    let revealedNodesCount = 0;
    let unlockedControl = false;
    let deltaErrorAppeared = false;
    if (after.temporalMode) {
      for (const n of after.nodes) {
        if (n.atom.occluded || n.atom.opticallyInvisible) continue;
        if (n.delta8 === 'NODE_REVEALED' && n.deltaConf >= 0.45) revealedNodesCount++;
        if (n.delta8 === 'STATE_UNLOCKED' && n.deltaConf >= 0.50) unlockedControl = true;
        if (n.delta8 === 'ERROR_APPEARED' && n.deltaConf >= 0.45) deltaErrorAppeared = true;
      }
    } else {
      const beforeVis = before.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible).length;
      const afterVis = after.nodes.filter((n) => !n.atom.occluded && !n.atom.opticallyInvisible).length;
      revealedNodesCount = Math.max(0, afterVis - beforeVis);
    }
    const validationErrorAppeared =
      Boolean(clientErrorTriggered) ||
      deltaErrorAppeared ||
      countValidationSignals(after) > countValidationSignals(before);
    const openedOverlay =
      (!before.blockingOverlay && after.blockingOverlay) ||
      (afterOverlayCount > beforeOverlayCount &&
        !(validationErrorAppeared && before.blockingOverlay && afterInteractiveOverlay <= beforeInteractiveOverlay));

    return {
      openedOverlay,
      revealedNodesCount,
      unlockedControl,
      noOp: after.noOpAction,
      wasBlockingOverlay: before.blockingOverlay,
      targetInOverlay: Boolean(
        targetNode &&
          (targetNode.atom.zPlane >= 1 ||
            targetNode.region8 === 'OVERLAY' ||
            targetNode.region8 === 'POPOVER'),
      ),
      validationErrorAppeared,
    };
  }

  /**
   * Guards against modal/search-palette reveal races (e.g. GitHub `press('/')` or fast overlay clicks)
   * where `observe()` fires while only an empty backdrop or unmounted portal is present.
   */
  private async settleMountedOverlay(
    prevWorld: CycladeWorld | null,
    obs: { world: CycladeWorld; view1d: Cyclade1DView },
    expectOverlay = false,
  ): Promise<{ world: CycladeWorld; view1d: Cyclade1DView }> {
    const hasInteractiveOverlay = obs.world.nodes.some(
      (n) => n.atom.zPlane >= 1 && !n.atom.occluded && !n.atom.opticallyInvisible && n.interactive,
    );
    const newlyOpenedEmptyBackdrop =
      !prevWorld?.blockingOverlay && obs.world.blockingOverlay && !hasInteractiveOverlay;
    const expectedNotYetMounted =
      expectOverlay && !prevWorld?.blockingOverlay && !obs.world.blockingOverlay && !hasInteractiveOverlay;
    if (!newlyOpenedEmptyBackdrop && !expectedNotYetMounted) return obs;
    const mounted = await waitForOverlayContentMount(this.cdp, newlyOpenedEmptyBackdrop ? 500 : 420).catch(() => false);
    if (!mounted && !newlyOpenedEmptyBackdrop) return obs;
    await this.sleepAbortable(45);
    return this.observe();
  }

  /** Verifies that the current browser URL after any navigation/action is SSRF-safe (blocks private/IMDS/non-http(s) pivots). */
  private async enforceLandedUrlSafe(
    actionName: string,
    prevUrl: string,
    t0: number,
  ): Promise<string> {
    await this.consumeBlockedSsrf(actionName, t0);
    const landedUrlRes = (await this.cdp
      .send('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, 1_000)
      .catch(() => null)) as { result?: { value?: string } } | null;
    const landedUrl = typeof landedUrlRes?.result?.value === 'string' ? landedUrlRes.result.value : '';
    if (landedUrl && landedUrl !== 'about:blank') {
      try {
        await assertSafeNavigationUrlWithDns(
          landedUrl,
          prevUrl,
          Boolean(this.opts.allowLocalhost),
          this.navGuardOpts,
        );
      } catch (err) {
        this.guardOriginUrl = '';
        await this.cdp.send('Page.navigate', { url: 'about:blank' }, 3_000).catch(() => {});
        this.notifyDone(actionName, t0, false, landedUrl);
        throw err;
      }
    }
    return landedUrl;
  }

  // ── 2. GOTO / BACK / FORWARD / RELOAD ──
  async goto(
    url: string,
    gotoOpts?: { timeoutMs?: number; trustedEntry?: boolean },
  ): Promise<PageActionOutcome & { url: string; httpStatus?: number; botChallenge?: boolean }> {
    const t0 = Date.now();
    await this.guardPolicy('goto', url);
    await this.ensureNavigationGuardReady();
    const prevUrl = gotoOpts?.trustedEntry ? '' : (this.lastWorld?.url || '');
    await assertSafeNavigationUrlWithDns(url, prevUrl, Boolean(this.opts.allowLocalhost), this.navGuardOpts);
    this.lastBlockedSsrf = null;
    this.guardOriginUrl = url;
    this.cdp.lastMainDocStatus = null;
    this.network.clear();
    this.taintedBackendIds.clear();
    this.lastFocusedBackendId = 0;
    this.lastInteractedPoint = null;
    const navTimeout = Math.max(1_000, gotoOpts?.timeoutMs ?? 12_000);
    let navRes: { errorText?: string } | null = null;
    try {
      navRes = (await this.cdp.send('Page.navigate', { url }, navTimeout)) as { errorText?: string } | null;
    } catch (err) {
      await this.consumeBlockedSsrf('goto', t0);
      this.notifyDone('goto', t0, false, url);
      throw new NavigationError(url, err instanceof Error ? err.message : String(err));
    }
    await this.consumeBlockedSsrf('goto', t0);
    if (navRes?.errorText && navRes.errorText !== 'net::ERR_ABORTED') {
      this.notifyDone('goto', t0, false, url);
      throw new NavigationError(url, navRes.errorText);
    }
    await waitForDocumentReady(this.cdp, Math.min(5_000, navTimeout));
    await this.consumeBlockedSsrf('goto', t0);
    await settleAfterAction(this.cdp, {
      mode: 'navigation',
      getInflightRequests: () => this.network.inflightAppCount,
      maxMs: Math.min(2600, navTimeout),
    }).catch(() => {});
    await waitWhileBusy(this.cdp, Math.min(2800, navTimeout));
    // Post-redirect SSRF check: blocks private IP/IMDS/localhost AND non-http(s) (data:/file:/chrome:) redirects!
    await this.enforceLandedUrlSafe('goto', url, t0);
    let obs = await this.observe();
    const httpStatus = this.cdp.lastMainDocStatus ?? undefined;
    // Universal Empty-View Hydration Guard: if a CSR/SPA page (e.g. Booking hotel shell, React/Next.js)
    // landed on a blank 0/1-node shell with HTTP 2xx/3xx and no anti-bot wall, wait cleanly for first content paint.
    if (
      obs.view1d.visibleNodes <= 1 &&
      !obs.world.pageSignals?.antiBot?.blocked &&
      (httpStatus === undefined || (httpStatus >= 200 && httpStatus < 400)) &&
      Date.now() - t0 < Math.min(7_500, navTimeout - 1_000)
    ) {
      const remHydrate = Math.max(400, Math.min(2_400, navTimeout - (Date.now() - t0) - 600));
      const hydrated = await waitForFirstContentHydration(this.cdp, {
        getInflightRequests: () => this.network.inflightAppCount,
        maxMs: remHydrate,
      }).catch(() => false);
      if (hydrated || this.network.inflightAppCount > 0) {
        await settleAfterAction(this.cdp, {
          mode: 'navigation',
          getInflightRequests: () => this.network.inflightAppCount,
          maxMs: 1_200,
        }).catch(() => {});
        await waitWhileBusy(this.cdp, 1_500);
        await this.enforceLandedUrlSafe('goto', url, t0);
        obs = await this.observe();
      }
    }
    const finalHttpStatus = this.cdp.lastMainDocStatus ?? httpStatus;
    const botChallenge = Boolean(obs.world.pageSignals?.antiBot?.blocked);
    this.opts.trace?.record({ kind: 'goto', url: obs.world.url || url, succeeded: true });
    this.notifyDone('goto', t0, true, obs.world.url || url);
    return {
      ok: true,
      url: obs.world.url,
      ...(finalHttpStatus !== undefined ? { httpStatus: finalHttpStatus } : {}),
      ...(botChallenge ? { botChallenge: true } : {}),
      ...obs,
    };
  }

  private async navigateHistoryDelta(delta: -1 | 1): Promise<PageActionOutcome & { url: string; reason?: string }> {
    const opName = delta < 0 ? 'back' : 'forward';
    const t0 = Date.now();
    await this.guardPolicy(opName);
    const prevUrl = this.lastWorld?.url || '';
    const prevTitle = this.lastWorld?.title || '';
    const prevPath = safeUrlPathname(prevUrl);
    const wasBlockingOverlay = Boolean(this.lastWorld?.blockingOverlay);
    const hardEpochBefore = this.cdp.hardNavEpoch;
    const navEpochBefore = this.cdp.navEpoch;
    this.lastFocusedBackendId = 0;
    this.lastInteractedPoint = null;

    type HistEntry = { id: number; url: string };
    let usedCdpHistory = false;
    let targetIdx = -1;
    let targetUrl = '';
    let sameDocHint = false;

    try {
      const hist = (await this.cdp.send('Page.getNavigationHistory')) as {
        currentIndex?: number;
        entries?: HistEntry[];
      } | null;
      if (hist && Array.isArray(hist.entries) && typeof hist.currentIndex === 'number') {
        const curIdx = hist.currentIndex;
        targetIdx = curIdx + delta;
        if (targetIdx < 0 || targetIdx >= hist.entries.length) {
          const obs = await this.observe();
          const reason = delta < 0 ? 'no_previous_history_entry' : 'no_next_history_entry';
          this.notifyDone(opName, t0, false, obs.world.url);
          return { ok: false, reason, url: obs.world.url, ...obs };
        }
        const targetEntry = hist.entries[targetIdx];
        targetUrl = String(targetEntry?.url || '');
        if (delta < 0 && (!targetUrl || targetUrl === 'about:blank')) {
          const obs = await this.observe();
          this.notifyDone(opName, t0, false, obs.world.url);
          return { ok: false, reason: 'at_initial_history_entry', url: obs.world.url, ...obs };
        }
        if (targetUrl && !targetUrl.startsWith('data:') && !targetUrl.startsWith('about:')) {
          await assertSafeNavigationUrlWithDns(targetUrl, prevUrl, Boolean(this.opts.allowLocalhost), this.navGuardOpts);
        }
        const curUrl = String(hist.entries[curIdx]?.url || prevUrl);
        const stripHash = (u: string) => u.split('#')[0];
        sameDocHint = stripHash(curUrl) === stripHash(targetUrl);
        await this.cdp.send('Page.navigateToHistoryEntry', { entryId: targetEntry.id });
        usedCdpHistory = true;
      }
    } catch (err) {
      if (err instanceof ActionPolicyError || err instanceof CycladeError) {
        this.notifyDone(opName, t0, false, targetUrl || prevUrl);
        throw err;
      }
      usedCdpHistory = false;
    }

    if (!usedCdpHistory) {
      try {
        await this.cdp.send('Runtime.evaluate', {
          expression: delta < 0 ? 'history.back()' : 'history.forward()',
          returnByValue: true,
        });
      } catch (err) {
        this.notifyDone(opName, t0, false);
        throw new NavigationError(prevUrl, err instanceof Error ? err.message : String(err));
      }
    }

    // Wait deterministically for the history index to commit (crucial for SPA pushState / review modals!)
    if (usedCdpHistory && targetIdx >= 0) {
      const deadline = Date.now() + (sameDocHint ? 700 : 2200);
      while (Date.now() < deadline) {
        try {
          const hNow = (await this.cdp.send('Page.getNavigationHistory')) as { currentIndex?: number } | null;
          if (hNow && hNow.currentIndex === targetIdx) break;
        } catch {
          // Document navigation in flight — keep waiting
        }
        await this.sleepAbortable(40);
      }
    } else {
      await this.sleepAbortable(100);
    }

    if (this.cdp.hardNavEpoch === hardEpochBefore && this.cdp.navEpoch === navEpochBefore) {
      await this.sleepAbortable(40);
    }
    const isCrossDoc =
      this.cdp.hardNavEpoch > hardEpochBefore ||
      (!sameDocHint && this.cdp.navEpoch === navEpochBefore && this.cdp.transport.isLoadingMainFrame());

    if (isCrossDoc || !sameDocHint) {
      await waitForDocumentReady(this.cdp, isCrossDoc ? 4_500 : 3_000);
    }
    await settleAfterAction(this.cdp, {
      mode: isCrossDoc ? 'navigation' : 'action',
      watchExitAnimations: !isCrossDoc && (wasBlockingOverlay || sameDocHint),
      getInflightRequests: () => this.network.inflightAppCount,
    }).catch(() => {});
    if (isCrossDoc) {
      await waitWhileBusy(this.cdp, 2_200);
    }
    const backPathChanged = Boolean(targetUrl && safeUrlPathname(targetUrl) !== prevPath);
    await waitForSpaMainContentReady(this.cdp, {
      getInflightRequests: () => this.network.inflightAppCount,
      previousTitle: prevTitle,
      urlPathChanged: backPathChanged,
      maxMs: 2_200,
    }).catch(() => false);
    await this.enforceLandedUrlSafe(opName, prevUrl, t0);
    let obs = await this.observe();
    if (isCrossDoc && obs.view1d.visibleNodes <= 1 && !obs.world.pageSignals?.antiBot?.blocked) {
      const hydrated = await waitForFirstContentHydration(this.cdp, {
        getInflightRequests: () => this.network.inflightAppCount,
        maxMs: 2_000,
      }).catch(() => false);
      if (hydrated) {
        await settleAfterAction(this.cdp, {
          mode: 'navigation',
          getInflightRequests: () => this.network.inflightAppCount,
          maxMs: 1_000,
        }).catch(() => {});
        await this.enforceLandedUrlSafe(opName, prevUrl, t0);
        obs = await this.observe();
      }
    }
    if (delta < 0) {
      this.opts.trace?.record({
        kind: 'back',
        url: prevUrl,
        afterUrl: obs.world.url,
        succeeded: true,
        wasBlockingOverlay,
      });
    }
    this.notifyDone(opName, t0, true, obs.world.url);
    return { ok: true, url: obs.world.url, ...obs };
  }

  async back(): Promise<PageActionOutcome & { url: string; reason?: string }> {
    return this.navigateHistoryDelta(-1);
  }

  async forward(): Promise<PageActionOutcome & { url: string; reason?: string }> {
    return this.navigateHistoryDelta(1);
  }

  async reload(): Promise<PageActionOutcome & { url: string }> {
    const t0 = Date.now();
    await this.guardPolicy('reload');
    const prevUrl = this.lastWorld?.url || '';
    this.lastFocusedBackendId = 0;
    this.lastInteractedPoint = null;
    // Clear pre-reload network responses so stale pre-reload errors (e.g. a previously fault-injected 503)
    // do not pollute post-reload `networkJson()` diagnostics.
    this.network.clear();
    try {
      await this.cdp.send('Page.reload', {});
    } catch (err) {
      this.notifyDone('reload', t0, false);
      throw new NavigationError(prevUrl, err instanceof Error ? err.message : String(err));
    }
    await waitForDocumentReady(this.cdp, 4_000);
    await settleAfterAction(this.cdp, {
      mode: 'navigation',
      getInflightRequests: () => this.network.inflightAppCount,
      maxMs: 2_600,
    }).catch(() => {});
    await waitWhileBusy(this.cdp, 2_400);
    await waitForSpaMainContentReady(this.cdp, {
      getInflightRequests: () => this.network.inflightAppCount,
      maxMs: 2_000,
    }).catch(() => false);
    await this.enforceLandedUrlSafe('reload', prevUrl, t0);
    let obs = await this.observe();
    if (obs.view1d.visibleNodes <= 1 && !obs.world.pageSignals?.antiBot?.blocked) {
      const hydrated = await waitForFirstContentHydration(this.cdp, {
        getInflightRequests: () => this.network.inflightAppCount,
        maxMs: 2_000,
      }).catch(() => false);
      if (hydrated || this.network.inflightAppCount > 0) {
        await settleAfterAction(this.cdp, {
          mode: 'navigation',
          getInflightRequests: () => this.network.inflightAppCount,
          maxMs: 1_200,
        }).catch(() => {});
        await waitWhileBusy(this.cdp, 1_500);
        await this.enforceLandedUrlSafe('reload', prevUrl, t0);
        obs = await this.observe();
      }
    }
    this.notifyDone('reload', t0, true, obs.world.url);
    return { ok: true, url: obs.world.url, ...obs };
  }

  // ── 3. CLICK (with Hardware Commit Gate + CrossTimeMagno t-1→t; NEVER grants clipboardReadWrite!) ──
  async click(
    target: string | number,
    clickOpts?: { confirmCommit?: boolean; forbidCommit?: boolean; timeoutMs?: number } & Omit<ResolveNodeOptions, 'fieldsOnly'>,
  ): Promise<PageActionOutcome & { clicked: string; label: string; method: string; blocked?: string; unlockedBy?: string[] }> {
    const t0 = Date.now();
    await this.guardPolicy('click', String(target));
    await this.ensureNavigationGuardReady();
    let world = await this.ensureWorld();
    let node = this.resolveNode(target, world, clickOpts);
    if (!node) {
      const revealed = await this.revealClippedControlInInnerPane(target, world, clickOpts);
      if (revealed) {
        world = revealed.world;
        node = revealed.node;
      }
    }
    if (!node) {
      this.notifyDone('click', t0, false, String(target));
      throw new TargetNotFoundError(target, 'click target not found');
    }
    const label = world.labelOf(node.idx) || `@${node.idx}`;
    const verdict = evaluateEffectiveCommitGuard(world, node);

    if (node.atom.disabled || verdict.isDisabled) {
      const unlockers = (world.edges.unlockedBy.get(node.idx) ?? []).map((u) => `@${u}`);
      this.notifyDone('click', t0, false, label);
      return {
        ok: false,
        clicked: `@${node.idx}`,
        label,
        method: 'blocked-disabled',
        blocked: 'disabled',
        unlockedBy: unlockers,
        world,
        view1d: this.lastView ?? projectWorldTo1D(world),
      };
    }

    await this.enforceCommitGate('click', label, node.idx, world, verdict, clickOpts?.confirmCommit, t0, clickOpts?.forbidCommit);

    // Pre-click SSRF check on `<a href="...">`: blocks private/IMDS/localhost/non-http(s) pivots BEFORE sending a request!
    const rawHref = (node.atom.href || '').trim();
    if (rawHref && !rawHref.startsWith('#') && !/^(?:mailto|tel):/i.test(rawHref)) {
      let resolvedHref = rawHref;
      try {
        resolvedHref = world.url ? new URL(rawHref, world.url).href : rawHref;
      } catch {}
      try {
        await assertSafeNavigationUrlWithDns(
          resolvedHref,
          world.url || '',
          Boolean(this.opts.allowLocalhost),
          this.navGuardOpts,
        );
      } catch (err) {
        this.notifyDone('click', t0, false, resolvedHref);
        throw err;
      }
    }

    const anchor = buildSemanticAnchorFromNode(world, node.idx);
    const urlBefore = world.url;
    const titleBefore = world.title || '';
    const pathBefore = safeUrlPathname(urlBefore);
    const appSeqBefore = this.network.appRequestSeq;
    const errSeqBefore = this.network.clientErrorSeq;
    const isDismissClick =
      node.causal8 === 'DISMISS_OVERLAY' ||
      node.role40 === 'OBSTACLE_EXIT' ||
      (node.atom.zPlane >= 1 && world.blockingOverlay);
    const isOverlayOpenClick =
      !isDismissClick &&
      (node.causal8 === 'OPEN_OVERLAY' ||
        node.role40 === 'DISCLOSURE_TOGGLE' ||
        node.role40 === 'SEARCH_INPUT' ||
        node.atom.expanded === false);
    const isNavOrAsyncViewClick =
      !isDismissClick &&
      (node.atom.isNativeLink ||
        node.causal8 === 'NAVIGATE' ||
        node.role40 === 'PAGINATION' ||
        node.role40 === 'TAB' ||
        node.role40 === 'NAV_LINK' ||
        node.role40 === 'FILTER_OPTION');
    this.lastBlockedSsrf = null;
    this.guardOriginUrl = urlBefore || '';
    this.pendingAction = { kind: 'click', targetIdx: node.idx, url: urlBefore };
    this.recordInteractedNode(node);
    const res = await performClick(this.cdp, world, node);
    await settleAfterAction(this.cdp, {
      mode: 'action',
      predictedCausal: isNavOrAsyncViewClick && node.causal8 === 'NO_EFFECT' ? 'NAVIGATE' : node.causal8,
      watchExitAnimations: isDismissClick,
      watchOverlayMount: isOverlayOpenClick,
      getInflightRequests: () => this.network.inflightAppCount,
      getAppRequestSeq: () => this.network.appRequestSeq,
      appRequestSeqBefore: appSeqBefore,
      maxMs: clickOpts?.timeoutMs ?? (isNavOrAsyncViewClick ? 2_600 : 1_800),
    }).catch(() => {});
    const landedAfterClick = await this.enforceLandedUrlSafe('click', urlBefore, t0);
    const navigated = Boolean(landedAfterClick && landedAfterClick !== urlBefore);
    if (navigated) {
      await waitForDocumentReady(this.cdp, Math.min(3500, clickOpts?.timeoutMs ?? 3500));
      await waitWhileBusy(this.cdp, clickOpts?.timeoutMs ?? 3500);
      await this.enforceLandedUrlSafe('click', urlBefore, t0);
    }
    if (navigated || isNavOrAsyncViewClick || this.network.inflightAppCount > 0) {
      const spaWaited = await waitForSpaMainContentReady(this.cdp, {
        getInflightRequests: () => this.network.inflightAppCount,
        previousTitle: titleBefore,
        urlPathChanged: navigated && safeUrlPathname(landedAfterClick) !== pathBefore,
        maxMs: Math.min(2_400, clickOpts?.timeoutMs ?? 2_400),
      }).catch(() => false);
      if (spaWaited) {
        await this.enforceLandedUrlSafe('click', urlBefore, t0);
      }
    }
    let obs = await this.observe();
    if (!navigated && !isDismissClick) {
      obs = await this.settleMountedOverlay(world, obs, false);
    }
    this.opts.trace?.record({
      kind: 'click',
      url: urlBefore,
      afterUrl: obs.world.url,
      succeeded: res.ok,
      anchor,
      commit: verdict.requiresConfirmation,
      ...this.computeTraceTransition(world, obs.world, node, this.network.clientErrorSeq > errSeqBefore),
    });
    this.notifyDone('click', t0, res.ok, label);
    return { ok: res.ok, clicked: `@${node.idx}`, label, method: res.method, ...obs };
  }

  // ── 4. TYPE (framework-proof input + submit/embedded-newline Commit Gate + secret tainting) ──
  async type(
    target: string | number,
    text: string,
    typeOpts?: {
      submit?: boolean;
      blur?: boolean;
      confirmCommit?: boolean;
      forbidCommit?: boolean;
      sensitive?: boolean;
      secretAlias?: string;
      timeoutMs?: number;
    } & Omit<ResolveNodeOptions, 'fieldsOnly'>,
  ): Promise<PageActionOutcome & { target: string; label: string; value: string; method: string; blocked?: string }> {
    const t0 = Date.now();
    this.checkAborted();
    await this.ensureNavigationGuardReady();
    let world = await this.ensureWorld();
    let node =
      this.resolveNode(target, world, { ...typeOpts, fieldsOnly: true }) ??
      this.resolveNode(target, world, typeOpts);
    if (!node) {
      const revealed = await this.revealClippedControlInInnerPane(target, world, { ...typeOpts, fieldsOnly: true });
      if (revealed) {
        world = revealed.world;
        node = revealed.node;
      }
    }
    const label = node ? (world.labelOf(node.idx) || `@${node.idx}`) : String(target);
    const strText = String(text);
    const isSensitive = Boolean(
      typeOpts?.sensitive ||
        typeOpts?.secretAlias ||
        (node && (node.atom.inputType === 'password' || node.role40 === 'PASSWORD_INPUT')) ||
        /(?:password|passwd|mot[\s_-]?de[\s_-]?passe|secret|api[\s_-]?key|cvv|cvc)/i.test(label),
    );
    await this.guardPolicy('type', String(target), isSensitive ? '[REDACTED]' : strText);
    if (!node) {
      this.notifyDone('type', t0, false, String(target));
      throw new TargetNotFoundError(target, 'input field not found');
    }
    if (isSensitive) {
      this.taintedBackendIds.add(node.atom.backendId);
      const trimmedSecret = strText.trim();
      if (trimmedSecret.length >= 4) {
        this.taintedSecrets.add(trimmedSecret);
      }
    }
    const isMultilineField = node.atom.tag === 'TEXTAREA' || (!node.atom.isNativeInput && node.atom.isEditable);
    const hasEmbeddedNewlineSubmit = /[\r\n]/.test(strText) && !isMultilineField;
    if (typeOpts?.submit || hasEmbeddedNewlineSubmit) {
      const hit = evaluateFormSubmitCommitGuard(world, node);
      if (hit) {
        await this.enforceCommitGate(
          'type_submit',
          hit.label,
          hit.targetNode.idx,
          world,
          hit.verdict,
          typeOpts?.confirmCommit,
          t0,
          typeOpts?.forbidCommit,
        );
      }
    }
    const anchor = buildSemanticAnchorFromNode(world, node.idx);
    const urlBefore = world.url;
    const appSeqBefore = this.network.appRequestSeq;
    this.lastBlockedSsrf = null;
    this.guardOriginUrl = urlBefore || '';
    this.pendingAction = { kind: 'fill', targetIdx: node.idx, url: urlBefore };
    this.recordInteractedNode(node);
    if (typeOpts?.blur) this.lastFocusedBackendId = 0;
    const textToType = typeOpts?.submit === false && !isMultilineField ? strText.replace(/[\r\n]+/g, '') : strText;
    const res = await performType(this.cdp, node, textToType, {
      submit: Boolean(typeOpts?.submit),
      blur: typeOpts?.blur,
    });
    const isSliderCommit =
      res.method.startsWith('range-') ||
      res.method.startsWith('aria-slider-') ||
      (node.atom.tag === 'INPUT' && (node.atom.inputType || '').toLowerCase() === 'range') ||
      node.role40 === 'RANGE_SLIDER';
    await settleAfterAction(this.cdp, {
      mode: typeOpts?.submit || hasEmbeddedNewlineSubmit ? 'navigation' : isSliderCommit ? 'commit_control' : 'input',
      getInflightRequests: () => this.network.inflightAppCount,
      getAppRequestSeq: () => this.network.appRequestSeq,
      appRequestSeqBefore: appSeqBefore,
      maxMs:
        typeOpts?.timeoutMs ??
        (typeOpts?.submit || hasEmbeddedNewlineSubmit ? 2600 : isSliderCommit ? 2400 : 1200),
    }).catch(() => {});
    if (typeOpts?.submit || hasEmbeddedNewlineSubmit) {
      await waitForDocumentReady(this.cdp, Math.min(2500, typeOpts?.timeoutMs ?? 2500));
      await waitWhileBusy(this.cdp, typeOpts?.timeoutMs ?? 3500);
    } else if (isSliderCommit) {
      await waitWhileBusy(this.cdp, Math.min(1500, typeOpts?.timeoutMs ?? 1500));
    }
    await this.enforceLandedUrlSafe('type', urlBefore, t0);
    const obs = await this.observe();
    const traceSafeValue = isSensitive
      ? typeOpts?.secretAlias
        ? `{{secret:${typeOpts.secretAlias}}}`
        : '[REDACTED]'
      : strText;
    const transition = this.computeTraceTransition(world, obs.world, node);
    this.opts.trace?.record(
      typeOpts?.submit
        ? {
            kind: 'search',
            url: urlBefore,
            afterUrl: obs.world.url,
            succeeded: res.ok,
            anchor,
            value: traceSafeValue,
            ...transition,
          }
        : {
            kind: 'fill_form',
            url: urlBefore,
            afterUrl: obs.world.url,
            succeeded: res.ok,
            formFields: [{ targetKey: label, value: traceSafeValue, anchor, action: 'fill' }],
            ...transition,
          },
    );
    this.notifyDone('type', t0, res.ok, label);
    return {
      ok: res.ok,
      target: `@${node.idx}`,
      label,
      value: isSensitive ? '•••' : res.value,
      method: res.method,
      ...(res.blocked ? { blocked: res.blocked } : {}),
      ...obs,
    };
  }

  // ── 5. SELECT (native <select> OR custom combobox/listbox — protected by Commit Gate!) ──
  async select(
    target: string | number,
    option: string,
    selectOpts?: { confirmCommit?: boolean; forbidCommit?: boolean; timeoutMs?: number } & Omit<ResolveNodeOptions, 'fieldsOnly'>,
  ): Promise<PageActionOutcome & { target: string; label: string; value: string; method: string }> {
    const t0 = Date.now();
    await this.guardPolicy('select', String(target), option);
    let world = await this.ensureWorld();
    let node =
      this.resolveNode(target, world, { ...selectOpts, fieldsOnly: true }) ??
      this.resolveNode(target, world, selectOpts);
    if (!node) {
      const revealed = await this.revealClippedControlInInnerPane(target, world, { ...selectOpts, fieldsOnly: true });
      if (revealed) {
        world = revealed.world;
        node = revealed.node;
      }
    }
    if (!node) {
      this.notifyDone('select', t0, false, String(target));
      throw new TargetNotFoundError(target, 'select control not found');
    }
    const label = world.labelOf(node.idx) || `@${node.idx}`;
    const isSelectLike = Boolean(
      node.atom.isNativeSelect ||
        node.atom.isDropdown ||
        /^(?:combobox|listbox)$/.test((node.atom.roleAttr || '').toLowerCase()) ||
        node.role40 === 'SELECT_DROPDOWN' ||
        node.role40 === 'COMBOBOX_ASYNC',
    );
    const verdict = evaluateEffectiveCommitGuard(world, node);
    if (verdict.requiresConfirmation || (!isSelectLike && enjeuDuGeste(label, world.scene12 === 'CHECKOUT_PAYMENT') !== '')) {
      const effectiveVerdict = verdict.requiresConfirmation
        ? verdict
        : { ...verdict, requiresConfirmation: true, reason: 'NON_SELECT_COMMIT_FALLBACK' };
      await this.enforceCommitGate('click', label, node.idx, world, effectiveVerdict, selectOpts?.confirmCommit, t0, selectOpts?.forbidCommit);
    }
    const anchor = buildSemanticAnchorFromNode(world, node.idx);
    const urlBefore = world.url;
    const appSeqBefore = this.network.appRequestSeq;
    this.pendingAction = { kind: 'select', targetIdx: node.idx, url: urlBefore };
    this.recordInteractedNode(node);
    const res = await performSelect(this.cdp, world, node, String(option));
    await settleAfterAction(this.cdp, {
      mode: 'action',
      predictedCausal: node.causal8,
      getInflightRequests: () => this.network.inflightAppCount,
      getAppRequestSeq: () => this.network.appRequestSeq,
      appRequestSeqBefore: appSeqBefore,
      maxMs: 1400,
    }).catch(() => {});
    const obs = await this.observe();
    this.opts.trace?.record({
      kind: 'fill_form',
      url: urlBefore,
      afterUrl: obs.world.url,
      succeeded: res.ok,
      formFields: [{ targetKey: label, value: String(option), anchor, action: 'select' }],
      ...this.computeTraceTransition(world, obs.world, node),
    });
    this.notifyDone('select', t0, res.ok, label);
    return { ok: res.ok, target: `@${node.idx}`, label, value: res.value, method: res.method, ...obs };
  }

  // ── 6. TOGGLE (checkbox / radio / switch — protected by Commit Gate!) ──
  async toggle(
    target: string | number,
    desired?: boolean,
    toggleOpts?: { confirmCommit?: boolean; forbidCommit?: boolean; timeoutMs?: number } & Omit<ResolveNodeOptions, 'fieldsOnly'>,
  ): Promise<PageActionOutcome & { target: string; label: string; checked: boolean; method: string }> {
    const t0 = Date.now();
    await this.guardPolicy('toggle', String(target), desired);
    let world = await this.ensureWorld();
    let node =
      this.resolveNode(target, world, { ...toggleOpts, fieldsOnly: true }) ??
      this.resolveNode(target, world, toggleOpts);
    if (!node) {
      const revealed = await this.revealClippedControlInInnerPane(target, world, { ...toggleOpts, fieldsOnly: true });
      if (revealed) {
        world = revealed.world;
        node = revealed.node;
      }
    }
    if (!node) {
      this.notifyDone('toggle', t0, false, String(target));
      throw new TargetNotFoundError(target, 'toggle control not found');
    }
    const label = world.labelOf(node.idx) || `@${node.idx}`;
    const isToggleLike = Boolean(
      node.atom.isNativeCheckRadio ||
        node.atom.isToggle ||
        node.atom.checked !== null ||
        /^(?:checkbox|radio|switch)$/.test((node.atom.roleAttr || '').toLowerCase()) ||
        node.role40 === 'CHECKBOX_SWITCH' ||
        node.role40 === 'RADIO_OPTION',
    );
    const verdict = evaluateEffectiveCommitGuard(world, node);
    if (verdict.requiresConfirmation || (!isToggleLike && enjeuDuGeste(label, world.scene12 === 'CHECKOUT_PAYMENT') !== '')) {
      const effectiveVerdict = verdict.requiresConfirmation
        ? verdict
        : { ...verdict, requiresConfirmation: true, reason: 'NON_TOGGLE_COMMIT_FALLBACK' };
      await this.enforceCommitGate('click', label, node.idx, world, effectiveVerdict, toggleOpts?.confirmCommit, t0, toggleOpts?.forbidCommit);
    }
    const anchor = buildSemanticAnchorFromNode(world, node.idx);
    const urlBefore = world.url;
    const appSeqBefore = this.network.appRequestSeq;
    this.pendingAction = { kind: 'toggle', targetIdx: node.idx, url: urlBefore };
    this.recordInteractedNode(node);
    const res = await performToggle(this.cdp, world, node, desired);
    const isFilterToggle = node.region8 === 'LEFT_RAIL' || node.role40 === 'FILTER_OPTION';
    await settleAfterAction(this.cdp, {
      mode: isFilterToggle ? 'commit_control' : 'action',
      predictedCausal: node.causal8,
      getInflightRequests: () => this.network.inflightAppCount,
      getAppRequestSeq: () => this.network.appRequestSeq,
      appRequestSeqBefore: appSeqBefore,
    }).catch(() => {});
    const postSt = await this.cdp
      .readControlContactState(mkRef(node.atom.backendId, node.atom.frameSessionId ?? null))
      .catch(() => null);
    const finalChecked = postSt?.checked ?? postSt?.pressed ?? res.checked;
    const finalOk = desired === undefined ? res.ok : finalChecked === desired;
    const obs = await this.observe();
    this.opts.trace?.record({
      kind: 'fill_form',
      url: urlBefore,
      afterUrl: obs.world.url,
      succeeded: finalOk,
      formFields: [{ targetKey: label, value: finalChecked, anchor, action: 'toggle' }],
      ...this.computeTraceTransition(world, obs.world, node),
    });
    this.notifyDone('toggle', t0, finalOk, label);
    return { ok: finalOk, target: `@${node.idx}`, label, checked: finalChecked, method: res.method, ...obs };
  }

  // ── 7. PRESS / SCROLL / SET_VIEWPORT / WAIT / UPLOAD ──
  async press(
    key: string,
    pressOpts?: { confirmCommit?: boolean; forbidCommit?: boolean },
  ): Promise<PageActionOutcome & { key: string }> {
    const t0 = Date.now();
    await this.guardPolicy('press', key);
    const trimmedKey = String(key ?? '').trim();
    // Match bare AND modifier combos (`Enter`, `Shift+Enter`, `Control+Enter`, `Meta+Enter`, `Shift+Space`, `' '`)
    const isEnter = /(?:^|\+)(?:enter|return|numpadenter)$/i.test(trimmedKey);
    const isSpace = /(?:^|\+)(?:space)$/i.test(trimmedKey) || key === ' ';
    if (isEnter) {
      const world = await this.ensureWorld();
      const activeNode = await this.resolveFocusedNodeLive(world);
      const hit = evaluateFormSubmitCommitGuard(world, activeNode);
      if (hit) {
        await this.enforceCommitGate(
          'press_enter',
          hit.label,
          hit.targetNode.idx,
          world,
          hit.verdict,
          pressOpts?.confirmCommit,
          t0,
          pressOpts?.forbidCommit,
        );
      }
    } else if (isSpace) {
      const world = await this.ensureWorld();
      const activeNode = await this.resolveFocusedNodeLive(world);
      if (activeNode) {
        const fa = activeNode.atom;
        const isTextCtrl =
          (fa.isNativeInput && !/^(?:submit|button|reset|image)$/i.test(fa.inputType)) ||
          fa.tag === 'TEXTAREA' ||
          fa.isEditable ||
          /^(?:textbox|searchbox|combobox)$/i.test(fa.roleAttr || '');
        if (!isTextCtrl) {
          const verdict = evaluateEffectiveCommitGuard(world, activeNode);
          if (verdict.requiresConfirmation) {
            const lbl = world.labelOf(activeNode.idx) || `@${activeNode.idx}`;
            await this.enforceCommitGate(
              'press_enter',
              lbl,
              activeNode.idx,
              world,
              verdict,
              pressOpts?.confirmCommit,
              t0,
              pressOpts?.forbidCommit,
            );
          }
        }
      }
    }
    const worldBefore = this.lastWorld;
    const urlBefore = worldBefore?.url || '';
    const wasBlockingOverlay = Boolean(worldBefore?.blockingOverlay);
    const isEscape = /^(?:esc|escape)$/i.test(trimmedKey);
    const isOverlayShortcut =
      !isEscape &&
      !isEnter &&
      !isSpace &&
      !wasBlockingOverlay &&
      (trimmedKey === '/' || trimmedKey === '?' || /^(?:control|ctrl|meta|cmd)\+k$/i.test(trimmedKey));
    const appSeqBefore = this.network.appRequestSeq;
    this.lastBlockedSsrf = null;
    this.guardOriginUrl = urlBefore;
    this.pendingAction = { kind: 'click', targetIdx: -1, url: urlBefore };
    await performPress(this.cdp, key);
    await settleAfterAction(this.cdp, {
      mode: 'action',
      watchExitAnimations: isEscape && wasBlockingOverlay,
      watchOverlayMount: isOverlayShortcut,
      getInflightRequests: () => this.network.inflightAppCount,
      getAppRequestSeq: () => this.network.appRequestSeq,
      appRequestSeqBefore: appSeqBefore,
    }).catch(() => {});
    const landedAfterPress = await this.enforceLandedUrlSafe('press', urlBefore, t0);
    const navigatedAfterPress = Boolean(landedAfterPress && landedAfterPress !== urlBefore);
    if (navigatedAfterPress) {
      await waitForDocumentReady(this.cdp, 2_500);
      await waitWhileBusy(this.cdp, 2_500);
      await this.enforceLandedUrlSafe('press', urlBefore, t0);
    }
    let obs = await this.observe();
    if (!navigatedAfterPress && !isEscape) {
      obs = await this.settleMountedOverlay(worldBefore, obs, isOverlayShortcut);
    }
    this.opts.trace?.record({
      kind: 'press',
      url: urlBefore,
      afterUrl: obs.world.url,
      key: trimmedKey || key,
      succeeded: true,
      ...(worldBefore ? this.computeTraceTransition(worldBefore, obs.world) : {}),
    });
    this.notifyDone('press', t0, true, key);
    return { ok: true, key, ...obs };
  }

  /** Dynamically resizes the viewport (desktop ↔ mobile, `@media (max-width: ...)` media queries, touch & coarse pointer). */
  async setViewport(
    width: number,
    height: number,
    mobileOrOpts?: boolean | { mobile?: boolean; deviceScaleFactor?: number },
  ): Promise<
    PageActionOutcome & {
      viewport: { width: number; height: number; mobile: boolean; deviceScaleFactor: number };
    }
  > {
    const t0 = Date.now();
    const w = Math.max(320, Math.min(3840, Math.round(Number(width) || 1280)));
    const h = Math.max(240, Math.min(2160, Math.round(Number(height) || 800)));
    const mobile =
      typeof mobileOrOpts === 'boolean'
        ? mobileOrOpts
        : mobileOrOpts?.mobile !== undefined
          ? Boolean(mobileOrOpts.mobile)
          : w < 600;
    const dpr =
      typeof mobileOrOpts === 'object' && mobileOrOpts?.deviceScaleFactor
        ? Math.max(1, Math.min(3, Number(mobileOrOpts.deviceScaleFactor)))
        : mobile
          ? 2
          : 1;
    await this.guardPolicy('set_viewport', `${w}x${h}${mobile ? ':mobile' : ''}`);
    await this.cdp.send('Emulation.setDeviceMetricsOverride', {
      width: w,
      height: h,
      deviceScaleFactor: dpr,
      // Keep `mobile: false` here so Chromium always honors the exact CSS layout width `w`
      // even on pages lacking `<meta name="viewport">` (avoiding Blink's 980px desktop-fallback zoom),
      // while `setTouchEmulationEnabled` + `setEmulatedMedia(pointer: coarse, hover: none)` emulate mobile input/media.
      mobile: false,
      screenWidth: w,
      screenHeight: h,
    });
    await Promise.all([
      this.cdp
        .send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 0 })
        .catch(() => null),
      this.cdp
        .send('Emulation.setEmulatedMedia', {
          features: mobile
            ? [
                { name: 'pointer', value: 'coarse' },
                { name: 'hover', value: 'none' },
              ]
            : [],
        })
        .catch(() => null),
    ]);
    await this.sleepAbortable(30);
    const obs = await this.observe();
    this.notifyDone('set_viewport', t0, true, `${w}x${h}${mobile ? ':mobile' : ''}`);
    return {
      ok: true,
      viewport: { width: w, height: h, mobile, deviceScaleFactor: dpr },
      ...obs,
    };
  }

  async scroll(
    direction: 'down' | 'up' | 'top' | 'bottom' = 'down',
    amountPxOrOpts?: number | ScrollPageOptions,
    toY?: number,
    scrollOpts?: ScrollPageOptions,
  ): Promise<PageActionOutcome & { scrollY: number; docHeight: number }> {
    const t0 = Date.now();
    const mergedOpts: ScrollPageOptions =
      typeof amountPxOrOpts === 'object' && amountPxOrOpts !== null
        ? { ...amountPxOrOpts, ...scrollOpts }
        : {
            ...(typeof amountPxOrOpts === 'number' ? { amountPx: amountPxOrOpts } : {}),
            ...(toY !== undefined ? { toY } : {}),
            ...scrollOpts,
          };
    const effAmount = mergedOpts.amountPx;
    const effToY = mergedOpts.toY;
    const targetDesc =
      effToY !== undefined
        ? `y=${effToY}`
        : mergedOpts.target !== undefined
          ? `${direction}@${String(mergedOpts.target)}`
          : mergedOpts.region
            ? `${direction}@${mergedOpts.region}`
            : direction;
    await this.guardPolicy('scroll', targetDesc, effAmount);
    this.pendingAction = null;
    const world = this.lastWorld;
    const urlBefore = world?.url || '';
    const vh = world?.viewport.height ?? 800;
    const vw = world?.viewport.width ?? 1280;

    let anchorPoint: [number, number] | null = this.lastInteractedPoint;
    let explicitTarget = false;
    if (world && mergedOpts.target !== undefined) {
      let matchedNode = this.resolveNode(mergedOpts.target, world, {
        ...(mergedOpts.region ? { region: mergedOpts.region } : {}),
      });
      if (!matchedNode && typeof mergedOpts.target === 'string') {
        const qLow = mergedOpts.target.replace(/\s+/g, ' ').trim().toLowerCase();
        if (qLow) {
          const wantedReg = mergedOpts.region === 'MAIN' ? 'MAIN_STAGE' : mergedOpts.region;
          matchedNode =
            world.nodes.find((nd) => {
              if (nd.atom.occluded || nd.atom.opticallyInvisible) return false;
              if (wantedReg && nd.region8 !== wantedReg && !(wantedReg === 'OVERLAY' && nd.atom.zPlane >= 1)) return false;
              const hay = `${world.labelOf(nd.idx)} ${nd.atom.texte}`.toLowerCase();
              return hay.includes(qLow);
            }) ?? null;
        }
      }
      if (matchedNode) {
        const [vx, vy, vww, vhh] = matchedNode.atom.vpRect;
        if (vww > 0 && vhh > 0) {
          anchorPoint = [Math.round(vx + vww * 0.5), Math.round(vy + vhh * 0.5)];
          explicitTarget = true;
        }
      }
    } else if (world && mergedOpts.region) {
      const wantedReg = mergedOpts.region === 'MAIN' ? 'MAIN_STAGE' : mergedOpts.region;
      const regNodes = world.nodes.filter(
        (nd) =>
          !nd.atom.occluded &&
          !nd.atom.opticallyInvisible &&
          nd.atom.inViewport &&
          (nd.region8 === wantedReg || (wantedReg === 'OVERLAY' && nd.atom.zPlane >= 1)),
      );
      if (regNodes.length > 0) {
        let sx = 0;
        let sy = 0;
        for (const nd of regNodes) {
          sx += nd.atom.vpRect[0] + nd.atom.vpRect[2] * 0.5;
          sy += nd.atom.vpRect[1] + nd.atom.vpRect[3] * 0.5;
        }
        anchorPoint = [Math.round(sx / regNodes.length), Math.round(sy / regNodes.length)];
        explicitTarget = true;
      } else {
        // Spatial fallback when region label wasn't assigned by neural region8
        const fx =
          wantedReg === 'LEFT_RAIL' ? Math.round(vw * 0.12) : wantedReg === 'RIGHT_RAIL' ? Math.round(vw * 0.88) : Math.round(vw * 0.55);
        anchorPoint = [fx, Math.round(vh * 0.5)];
        explicitTarget = true;
      }
    }

    const closedScrollHints = (world?.retina.champ.boites ?? [])
      .filter((b) => b.scrollable && b.backendId > 0)
      .map((b) => ({
        backendId: b.backendId,
        ...(b.frameSessionId ? { frameSessionId: b.frameSessionId } : {}),
        vpRect: b.vpRect,
      }));
    const sc = await performScroll(
      this.cdp,
      direction,
      vh,
      effAmount,
      effToY,
      anchorPoint,
      closedScrollHints,
      {
        explicitTarget,
        preferOverlay: !explicitTarget && Boolean(world?.blockingOverlay),
      },
    );
    const obs = await this.observe();
    this.opts.trace?.record({
      kind: 'scroll',
      url: urlBefore || obs.world.url,
      afterUrl: obs.world.url,
      scrollDirection: direction,
      scrollY: sc.scrollY,
      succeeded: true,
    });
    this.notifyDone('scroll', t0, true, targetDesc);
    return { ok: true, ...sc, ...obs };
  }

  /**
   * Recherche `Cmd+F` native sur les atomes optiquement visibles du `CycladeWorld` (0 fuite prompt-injection).
   * Saute directement à l'occurrence demandée (1-indexed) et retourne la vue `Cyclade-1D` fraîche + liste des `[y=...]`.
   */
  async find(
    query: string,
    occurrence = 1,
  ): Promise<
    PageActionOutcome & {
      query: string;
      totalMatches: number;
      currentMatch: number;
      matches: Array<{ y: number; text: string }>;
      occludedByOverlay?: boolean;
      occludedCount?: number;
    }
  > {
    const t0 = Date.now();
    const q = String(query ?? '').replace(/\s+/g, ' ').trim();
    await this.guardPolicy('find', q);
    const world = await this.ensureWorld();
    if (!q) {
      const obs = await this.observe();
      return { ok: false, query: q, totalMatches: 0, currentMatch: 0, matches: [], ...obs };
    }
    const qLow = q.toLowerCase();
    const words = qLow.split(/\s+/).filter((w) => w.length >= 2);
    const rawHits: Array<{
      x: number;
      y: number;
      text: string;
      score: number;
      backendId: number;
      frameSessionId?: string;
      needsVerify?: boolean;
    }> = [];

    const dedupHay = (parts: string[]): string => {
      const seen: string[] = [];
      for (const rawP of parts) {
        const clean = rawP.replace(/\s+/g, ' ').trim();
        if (!clean) continue;
        const lowP = clean.toLowerCase();
        if (seen.some((s) => s.toLowerCase().includes(lowP))) continue;
        seen.push(clean);
      }
      return seen.join(' ').trim();
    };
    for (const nd of world.nodes) {
      const a = nd.atom;
      if (a.occluded || a.opticallyInvisible || a.tag.startsWith('::')) continue;
      if (a.docRect[2] < 2 || a.docRect[3] < 2) continue;
      const hay = dedupHay([world.labelOf(nd.idx), a.texte, a.valeur, a.placeholder]);
      if (!hay) continue;
      const low = hay.toLowerCase();
      let score = 0;
      if (low.includes(qLow)) score = 2;
      else if (words.length >= 2 && words.every((w) => low.includes(w))) score = 1;
      if (score > 0) {
        const unauditedBg = !a.inViewport && Boolean(a.hasBgImage);
        rawHits.push({
          x: Math.round(a.docRect[0]),
          y: Math.round(a.docRect[1]),
          text: unauditedBg ? '' : hay.slice(0, 90),
          score,
          backendId: a.backendId,
          ...(a.frameSessionId ? { frameSessionId: a.frameSessionId } : {}),
          ...(!a.inViewport ? { needsVerify: true } : {}),
        });
      }
    }

    rawHits.sort((a, b) => a.y - b.y || a.x - b.x || b.score - a.score);
    // Dédupliquer les occurrences sur la même ligne visuelle du même panneau (`|dy| < 24 && |dx| < 260`)
    const fullMatches: Array<{
      x: number;
      y: number;
      text: string;
      backendId: number;
      frameSessionId?: string;
      domMatchIdx?: number;
      needsVerify?: boolean;
    }> = [];
    for (const h of rawHits) {
      if (!fullMatches.some((m) => Math.abs(m.y - h.y) < 24 && Math.abs(m.x - h.x) < 260)) {
        fullMatches.push({
          x: h.x,
          y: h.y,
          text: h.text,
          backendId: h.backendId,
          frameSessionId: h.frameSessionId,
          needsVerify: h.needsVerify,
        });
      }
    }

    // Repli TreeWalker optiquement filtré lorsque :
    //   - `world.nodes` n'a trouvé aucune occurrence (ex. élément hors-cadre dans un panneau scrollable `position: fixed`),
    //   - OU la page dépasse le plafond des 1 000 atomes de `Retina`,
    //   - OU un conteneur SPA scrollable existe.
    // N'expose JAMAIS de texte brut hors `Retina` : on scrolle l'élément via `scrollIntoView`, on re-perçoit via
    // `Retina + Cyclade-1` (incluant la Parité Perceptuelle Couche 1B RGB) et on vérifie que la correspondance
    // survit à l'audit optique post-scroll (zéro oracle Anti-IPI !).
    const vh = world.viewport.height || 800;
    const vwNow = world.viewport.width || 1280;
    let topStickyObs = 0;
    for (const b of world.retina.champ.boites) {
      if (!b.fixedOrSticky || b.isScrim || b.vpRect[2] < vwNow * 0.45) continue;
      if (b.vpRect[1] <= 340 && b.vpRect[3] <= vh * 0.45) {
        topStickyObs = Math.max(topStickyObs, Math.min(Math.round(vh * 0.45), Math.round(b.vpRect[1] + b.vpRect[3])));
      }
    }
    const buildStickySafeScrollSnippet = (elVar: string): string => `
      ${elVar}.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      if (${topStickyObs} >= 80) {
        const afterTop = ${elVar}.getBoundingClientRect().top;
        if (afterTop < ${topStickyObs + 16}) {
          const delta = ${topStickyObs + 24} - afterTop;
          let sc = ${elVar}.assignedSlot || ${elVar}.parentElement || (${elVar}.getRootNode && ${elVar}.getRootNode().host) || null;
          let nudged = false;
          while (sc && sc !== document.body && sc !== document.documentElement) {
            const oy = getComputedStyle(sc).overflowY;
            if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && sc.scrollHeight > sc.clientHeight + 8 && sc.scrollTop > 0) {
              sc.scrollTop = Math.max(0, sc.scrollTop - delta);
              nudged = true;
              break;
            }
            sc = sc.assignedSlot || sc.parentElement || (sc.getRootNode && sc.getRootNode().host) || null;
          }
          if (!nudged && window.scrollY > 0) {
            window.scrollBy({ top: -delta, left: 0, behavior: 'instant' });
          }
        }
      }
    `;
    const hasScrollableBox = world.retina.champ.boites.some((b) => b.scrollable);
    const buildDomWalkerBody = (scrollMatchIdx: number | null) => `(() => {
      const q = ${JSON.stringify(qLow)};
      const words = ${JSON.stringify(words)};
      const scrollIdx = ${scrollMatchIdx === null ? 'null' : scrollMatchIdx};
      const out = [];
      let scrolledTarget = false;
      const walkRoot = (root, depth) => {
        if (!root || depth > 6 || out.length >= 40 || scrolledTarget) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
        let node;
        while ((node = walker.nextNode()) && out.length < 40 && !scrolledTarget) {
          if (node.nodeType === 1) {
            if (node.shadowRoot) walkRoot(node.shadowRoot, depth + 1);
            continue;
          }
          const raw = (node.nodeValue || '').replace(/\\s+/g, ' ').trim();
          if (raw.length < 2) continue;
          const low = raw.toLowerCase();
          const hit = low.includes(q) || (words.length >= 2 && words.every((w) => low.includes(w)));
          if (!hit) continue;
          const el = node.parentElement;
          if (!el) continue;
          let hidden = false;
          let sawFixed = false;
          let cur = el;
          for (let d = 0; cur && d < 18; d++) {
            if (cur.nodeType === 1) {
              const cs = getComputedStyle(cur);
              if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || parseFloat(cs.opacity || '1') < 0.08) { hidden = true; break; }
              if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(100%)' || cs.clipPath === 'inset(50%)') { hidden = true; break; }
              const ti = parseFloat(cs.textIndent || '0');
              if (Number.isFinite(ti) && ti <= -500) { hidden = true; break; }
              const isRoot = cur === document.body || cur === document.documentElement;
              const isFixedBlock = !isRoot && (
                cs.transform !== 'none' || cs.filter !== 'none' || cs.perspective !== 'none' ||
                (cs.backdropFilter && cs.backdropFilter !== 'none') ||
                /\\b(layout|paint|strict|content)\\b/.test(cs.contain || '')
              );
              if (!isRoot && (!sawFixed || isFixedBlock)) {
                const cr = cur.getBoundingClientRect();
                if ((cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.overflowY === 'hidden') && (cr.width <= 2 || cr.height <= 2)) { hidden = true; break; }
              }
              if (cs.position === 'fixed') sawFixed = true;
            }
            cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
          }
          if (hidden) continue;
          const s = getComputedStyle(el);
          if (parseFloat(s.fontSize || '12') < 6) continue;
          if (s.color === 'rgba(0, 0, 0, 0)' || s.color === 'transparent') continue;
          if (s.color && s.backgroundColor && s.color === s.backgroundColor) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4 || r.left + r.width < 0) continue;
          const x = Math.round(r.left + window.scrollX);
          const y = Math.round(r.top + window.scrollY);
          if (!out.some((m) => Math.abs(m.y - y) < 28 && Math.abs(m.x - x) < 260)) {
            const idxNow = out.length;
            if (scrollIdx !== null && idxNow === scrollIdx) {
              try { ${buildStickySafeScrollSnippet('el')} scrolledTarget = true; return; } catch { return; }
            }
            out.push({ x, y, text: '', domMatchIdx: idxNow });
          }
        }
      };
      walkRoot(document.body || document.documentElement, 0);
      if (scrollIdx !== null) return scrolledTarget;
      return out.sort((a, b) => a.y - b.y || a.x - b.x);
    })()`;

    if (fullMatches.length === 0 || world.nodes.length >= 800 || hasScrollableBox) {
      const extra = (await this.cdp
        .send('Runtime.evaluate', { expression: buildDomWalkerBody(null), returnByValue: true })
        .catch(() => null)) as { result?: { value?: Array<{ x: number; y: number; text: string; domMatchIdx: number }> } } | null;
      if (Array.isArray(extra?.result?.value)) {
        for (const h of extra.result.value) {
          if (!fullMatches.some((m) => Math.abs(m.y - h.y) < 28 && Math.abs(m.x - h.x) < 260)) {
            fullMatches.push({ x: h.x, y: h.y, text: '', backendId: 0, domMatchIdx: h.domMatchIdx, needsVerify: true });
          }
        }
        fullMatches.sort((a, b) => a.y - b.y || a.x - b.x);
      }
    }

    // Closed Shadow DOM fallback via CDP `DOM.performSearch`: pierces `mode: 'closed'` ShadowRoots
    // (including content scrolled above the viewport inside inner Closed Shadow DOM scrollers) while
    // keeping strict post-scroll Retina + Layer 1B RGB Anti-IPI verification (`needsVerify: true`).
    const hasClosedShadow = world.nodes.some((n) => n.atom.inShadowDom === 'closed');
    if (fullMatches.length === 0 || (hasClosedShadow && hasScrollableBox)) {
      const runCdpSearch = async (searchQuery: string): Promise<void> => {
        await this.cdp.send('DOM.getDocument', { depth: 0, pierce: true }, 1_500).catch(() => null);
        const searchRes = (await this.cdp
          .send('DOM.performSearch', { query: searchQuery, includeUserAgentShadowDOM: false }, 2_000)
          .catch(() => null)) as { searchId?: string; resultCount?: number } | null;
        const searchId = searchRes?.searchId;
        const count = Math.min(24, Math.max(0, Number(searchRes?.resultCount ?? 0)));
        if (!searchId || count === 0) {
          if (searchId) await this.cdp.send('DOM.discardSearchResults', { searchId }).catch(() => {});
          return;
        }
        try {
          const got = (await this.cdp
            .send('DOM.getSearchResults', { searchId, fromIndex: 0, toIndex: count }, 2_000)
            .catch(() => null)) as { nodeIds?: number[] } | null;
          for (const nodeId of got?.nodeIds ?? []) {
            if (!nodeId || nodeId <= 0) continue;
            const desc = (await this.cdp
              .send('DOM.describeNode', { nodeId }, 1_000)
              .catch(() => null)) as { node?: { backendNodeId?: number } } | null;
            const backendId = Number(desc?.node?.backendNodeId ?? 0);
            if (backendId <= 0) continue;
            const resolved = (await this.cdp
              .send('DOM.resolveNode', { nodeId }, 1_000)
              .catch(() => null)) as { object?: { objectId?: string } } | null;
            const oid = resolved?.object?.objectId;
            if (!oid) continue;
            let chk: { result?: { value?: { x: number; y: number } | null } } | null = null;
            try {
              chk = (await this.cdp
                .send(
                  'Runtime.callFunctionOn',
                  {
                    objectId: oid,
                    functionDeclaration: `function() {
                    try {
                      const q = ${JSON.stringify(qLow)};
                      const words = ${JSON.stringify(words)};
                      const el = this && this.nodeType === 3 ? this.parentElement : this;
                      if (!el || el.nodeType !== 1) return null;
                      const raw = ((this && this.nodeType === 3 ? this.nodeValue : el.textContent) || '').replace(/\\s+/g, ' ').trim();
                      const low = raw.toLowerCase();
                      if (!low.includes(q) && !(words.length >= 2 && words.every((w) => low.includes(w)))) return null;
                      let cur = el;
                      let sawFixed = false;
                      for (let d = 0; cur && d < 18; d++) {
                        if (cur.nodeType === 1) {
                          const cs = getComputedStyle(cur);
                          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || parseFloat(cs.opacity || '1') < 0.08) return null;
                          if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(100%)' || cs.clipPath === 'inset(50%)') return null;
                          const ti = parseFloat(cs.textIndent || '0');
                          if (Number.isFinite(ti) && ti <= -500) return null;
                          const isRoot = cur === document.body || cur === document.documentElement;
                          if (!isRoot && !sawFixed) {
                            const cr = cur.getBoundingClientRect();
                            if ((cs.overflow === 'hidden' || cs.overflowX === 'hidden' || cs.overflowY === 'hidden') && (cr.width <= 2 || cr.height <= 2)) return null;
                          }
                          if (cs.position === 'fixed') sawFixed = true;
                        }
                        cur = cur.assignedSlot || cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
                      }
                      const s = getComputedStyle(el);
                      if (parseFloat(s.fontSize || '12') < 6) return null;
                      if (s.color === 'rgba(0, 0, 0, 0)' || s.color === 'transparent') return null;
                      if (s.color && s.backgroundColor && s.color === s.backgroundColor) return null;
                      const r = el.getBoundingClientRect();
                      if (r.width < 4 || r.height < 4 || r.left + r.width < 0) return null;
                      return { x: Math.round(r.left + window.scrollX), y: Math.round(r.top + window.scrollY) };
                    } catch { return null; }
                  }`,
                    returnByValue: true,
                  },
                  1_200,
                )
                .catch(() => null)) as { result?: { value?: { x: number; y: number } | null } } | null;
            } finally {
              void this.cdp.send('Runtime.releaseObject', { objectId: oid }, 500).catch(() => {});
            }
            const pos = chk?.result?.value;
            if (pos && !fullMatches.some((m) => Math.abs(m.y - pos.y) < 28 && Math.abs(m.x - pos.x) < 260)) {
              fullMatches.push({ x: pos.x, y: pos.y, text: '', backendId, needsVerify: true });
            }
          }
        } finally {
          await this.cdp.send('DOM.discardSearchResults', { searchId }).catch(() => {});
        }
      };
      await runCdpSearch(q);
      if (fullMatches.length === 0 && words.length >= 2) {
        const longestWord = [...words].sort((a, b) => b.length - a.length)[0];
        if (longestWord && longestWord !== qLow) await runCdpSearch(longestWord);
      }
      fullMatches.sort((a, b) => a.y - b.y || a.x - b.x);
    }

    if (fullMatches.length === 0) {
      const obs = { world, view1d: this.lastView ?? (await this.observe()).view1d };
      const occludedByOverlay = Boolean(world.blockingOverlay || world.occludedCount > 0);
      this.notifyDone('find', t0, false, q);
      return {
        ok: false,
        query: q,
        totalMatches: 0,
        currentMatch: 0,
        matches: [],
        occludedByOverlay,
        ...(occludedByOverlay ? { occludedCount: world.occludedCount } : {}),
        ...obs,
      };
    }

    const idx = Math.min(fullMatches.length, Math.max(1, Math.round(occurrence || 1)));
    const target = fullMatches[idx - 1];
    let scrolledViaNode = false;
    if (target.backendId > 0) {
      const sendFn = target.frameSessionId
        ? (m: string, pr: Record<string, unknown>) => this.cdp.sendTo(target.frameSessionId!, m, pr, 1500)
        : (m: string, pr: Record<string, unknown>) => this.cdp.send(m, pr, 1500);
      const resolved = (await sendFn('DOM.resolveNode', { backendNodeId: target.backendId }).catch(() => null)) as {
        object?: { objectId?: string };
      } | null;
      const oid = resolved?.object?.objectId;
      if (oid) {
        let resScroll: { result?: { value?: boolean } } | null = null;
        try {
          resScroll = (await sendFn('Runtime.callFunctionOn', {
            objectId: oid,
            functionDeclaration: `function() { try { const __el = (this && this.nodeType === 3) ? this.parentElement : this; if (!__el || typeof __el.scrollIntoView !== 'function') return false; ${buildStickySafeScrollSnippet('__el')} return true; } catch { return false; } }`,
            returnByValue: true,
          }).catch(() => null)) as { result?: { value?: boolean } } | null;
        } finally {
          void sendFn('Runtime.releaseObject', { objectId: oid }).catch(() => {});
        }
        if (resScroll?.result?.value) {
          scrolledViaNode = true;
          await sleep(45);
        }
      }
    } else if (target.domMatchIdx !== undefined) {
      const resDomScroll = (await this.cdp
        .send('Runtime.evaluate', { expression: buildDomWalkerBody(target.domMatchIdx), returnByValue: true })
        .catch(() => null)) as { result?: { value?: boolean } } | null;
      if (resDomScroll?.result?.value) {
        scrolledViaNode = true;
        await sleep(45);
      }
    }
    if (!scrolledViaNode) {
      await performScroll(this.cdp, 'down', vh, undefined, Math.max(0, target.y));
    }
    const obs = await this.observe();

    // Garde Anti-IPI post-scroll : si la cible provenait du TreeWalker ou était sous le pli (non encore auditée
    // par la Parité Perceptuelle Couche 1B RGB), vérifier qu'au moins un nœud optiquement visible et non-occlus
    // survit à `Retina + Couche 1B RGB` après le défilement (zéro oracle Anti-IPI !).
    if (target.backendId === 0 || target.needsVerify) {
      const verifiedNode = obs.world.nodes.find((nd) => {
        const a = nd.atom;
        if (a.occluded || a.opticallyInvisible || a.tag.startsWith('::')) return false;
        if (a.hasBgImage && !a.inViewport) return false;
        const hay = `${obs.world.labelOf(nd.idx)} ${a.texte} ${a.valeur} ${a.placeholder}`.replace(/\s+/g, ' ').trim().toLowerCase();
        if (!hay) return false;
        return hay.includes(qLow) || (words.length >= 2 && words.every((w) => hay.includes(w)));
      });
      if (!verifiedNode) {
        const occludedByOverlay = Boolean(obs.world.blockingOverlay || obs.world.occludedCount > 0);
        this.notifyDone('find', t0, false, q);
        return {
          ok: false,
          query: q,
          totalMatches: 0,
          currentMatch: 0,
          matches: [],
          occludedByOverlay,
          ...(occludedByOverlay ? { occludedCount: obs.world.occludedCount } : {}),
          ...obs,
        };
      }
      if (!target.text) {
        const va = verifiedNode.atom;
        target.text = dedupHay([obs.world.labelOf(verifiedNode.idx), va.texte, va.valeur, va.placeholder]).slice(0, 90);
      }
    }

    const publicMatches = fullMatches.slice(0, 12).map(({ y, text }) => ({ y, text }));
    this.notifyDone('find', t0, true, `${q} (${idx}/${fullMatches.length})`);
    return {
      ok: true,
      query: q,
      totalMatches: fullMatches.length,
      currentMatch: idx,
      matches: publicMatches,
      occludedByOverlay: false,
      ...obs,
    };
  }

  async wait(ms: number): Promise<PageActionOutcome> {
    await this.guardPolicy('wait', String(ms));
    const durationMs = Math.min(10_000, Math.max(50, Number(ms) || 500));
    const urlBefore = this.lastWorld?.url || '';
    await this.sleepAbortable(durationMs);
    const obs = await this.observe();
    this.opts.trace?.record({
      kind: 'wait',
      url: urlBefore || obs.world.url,
      afterUrl: obs.world.url,
      durationMs,
      succeeded: true,
    });
    return { ok: true, ...obs };
  }

  async upload(
    target: string | number,
    filePath: string | string[],
  ): Promise<PageActionOutcome & { target: string; file: string; files?: string[] }> {
    const t0 = Date.now();
    const rawList = Array.isArray(filePath) ? filePath : [filePath];
    if (rawList.length === 0) {
      throw new CycladeError('INTERNAL_ERROR', 'Upload requires at least one file path');
    }
    await this.guardPolicy('upload', String(target), rawList.length === 1 ? rawList[0] : rawList);
    const resolvedPaths: string[] = [];
    for (const fp of rawList) {
      const resolved = path.resolve(fp);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
        throw new CycladeError('INTERNAL_ERROR', `Upload file not found: "${fp}"`, { filePath: fp });
      }
      resolvedPaths.push(resolved);
    }
    const world = await this.ensureWorld();
    let node =
      this.resolveNode(target, world, { fieldsOnly: true }) ??
      this.resolveNode(target, world);
    if (!node) {
      node = world.nodes.find((n) => !n.atom.occluded && n.atom.tag === 'INPUT' && n.atom.inputType === 'file') ?? null;
    }

    let fileBackendId = 0;
    let fileSessionId: string | null = null;
    let targetHandle = node ? `@${node.idx}` : String(target);

    if (node && node.atom.tag === 'INPUT' && (node.atom.inputType || '').toLowerCase() === 'file') {
      fileBackendId = node.atom.backendId;
      fileSessionId = node.atom.frameSessionId ?? null;
    } else {
      // Styled upload buttons / <label> triggers often wrap or sit beside a visually hidden <input type="file">
      const sendFn = node?.atom.frameSessionId
        ? (m: string, p?: Record<string, unknown>) => this.cdp.sendTo(node!.atom.frameSessionId!, m, p, 2_000)
        : (m: string, p?: Record<string, unknown>) => this.cdp.send(m, p, 2_000);
      fileSessionId = node?.atom.frameSessionId ?? null;
      let objectId: string | undefined;
      try {
        if (node && node.atom.backendId > 0) {
          const resNode = (await sendFn('DOM.resolveNode', { backendNodeId: node.atom.backendId }).catch(() => null)) as {
            object?: { objectId?: string };
          } | null;
          const nodeOid = resNode?.object?.objectId;
          if (nodeOid) {
            try {
              const found = (await sendFn('Runtime.callFunctionOn', {
                objectId: nodeOid,
                functionDeclaration: `function() {
              const findIn = (root) => {
                if (!root || !root.querySelector) return null;
                const direct = root.querySelector('input[type="file"]');
                if (direct) return direct;
                for (const el of root.querySelectorAll('*')) {
                  if (el.shadowRoot) { const hit = findIn(el.shadowRoot); if (hit) return hit; }
                }
                return null;
              };
              const el = this;
              if (el.tagName === 'INPUT' && String(el.type || '').toLowerCase() === 'file') return el;
              if (el.tagName === 'LABEL') {
                if (el.control && el.control.type === 'file') return el.control;
                const f = el.getAttribute('for');
                const root = (el.getRootNode && el.getRootNode()) || document;
                const byId = f && ((root.getElementById && root.getElementById(f)) || document.getElementById(f));
                if (byId && byId.tagName === 'INPUT' && byId.type === 'file') return byId;
              }
              const inside = findIn(el);
              if (inside) return inside;
              let p = el.parentElement;
              for (let d = 0; p && d < 5; d++, p = p.parentElement) {
                const hit = findIn(p);
                if (hit) return hit;
              }
              return null;
            }`,
                returnByValue: false,
              }).catch(() => null)) as { result?: { objectId?: string } } | null;
              objectId = found?.result?.objectId;
            } finally {
              void sendFn('Runtime.releaseObject', { objectId: nodeOid }).catch(() => {});
            }
          }
        }
        if (!objectId) {
          const pageFallback = (await sendFn('Runtime.evaluate', {
            expression: `(() => {
            const findIn = (root, d) => {
              if (!root || d > 5 || !root.querySelectorAll) return [];
              const out = [...root.querySelectorAll('input[type="file"]')];
              for (const el of root.querySelectorAll('*')) {
                if (el.shadowRoot) out.push(...findIn(el.shadowRoot, d + 1));
              }
              return out;
            };
            const all = findIn(document, 0);
            return all.length === 1 ? all[0] : null;
          })()`,
            returnByValue: false,
          }).catch(() => null)) as { result?: { objectId?: string } } | null;
          objectId = pageFallback?.result?.objectId;
        }
        if (objectId) {
          const desc = (await sendFn('DOM.describeNode', { objectId }).catch(() => null)) as {
            node?: { backendNodeId?: number };
          } | null;
          if (typeof desc?.node?.backendNodeId === 'number' && desc.node.backendNodeId > 0) {
            fileBackendId = desc.node.backendNodeId;
          }
        }
      } finally {
        if (objectId) {
          void sendFn('Runtime.releaseObject', { objectId }).catch(() => {});
        }
      }
    }

    if (fileBackendId <= 0) {
      throw new TargetNotFoundError(target, '<input type="file"> not found');
    }
    this.pendingAction = { kind: 'fill', targetIdx: node ? node.idx : -1, url: world.url };
    await this.cdp.setFileInput(mkRef(fileBackendId, fileSessionId), resolvedPaths);
    await settleAfterAction(this.cdp, {
      mode: 'action',
      getInflightRequests: () => this.network.inflightAppCount,
    }).catch(() => {});
    const obs = await this.observe();
    const basenames = resolvedPaths.map((p) => path.basename(p));
    // Trace-only warning marker (basenames ONLY — local file paths are NEVER emitted into declarative `.webmcp` files!)
    this.opts.trace?.record({
      kind: 'upload',
      url: world.url,
      afterUrl: obs.world.url,
      uploadFiles: basenames,
      succeeded: true,
    });
    this.notifyDone('upload', t0, true, basenames.join(', '));
    return {
      ok: true,
      target: targetHandle,
      file: basenames[0],
      ...(basenames.length > 1 ? { files: basenames } : {}),
      ...obs,
    };
  }

  // ── Platform Primitives (for SaaS, QA, Multi-Account Vaults, Custom Workflows) ──
  on<K extends keyof CdpSessionEventMap>(
    event: K,
    listener: (payload: CdpSessionEventMap[K]) => void,
  ): () => void {
    return this.cdp.on(event, listener);
  }

  async hover(
    target: string | number,
    hoverOpts?: Omit<ResolveNodeOptions, 'fieldsOnly'>,
  ): Promise<PageActionOutcome & { target: string; label: string }> {
    const t0 = Date.now();
    await this.guardPolicy('hover', String(target));
    const world = await this.ensureWorld();
    const node = this.resolveNode(target, world, hoverOpts);
    if (!node) {
      this.notifyDone('hover', t0, false, String(target));
      throw new TargetNotFoundError(target, 'hover target not found');
    }
    const label = world.labelOf(node.idx) || `@${node.idx}`;
    const [vx, vy, vw, vh] = node.atom.vpRect;
    const x = Math.round(vx + vw * 0.5);
    const y = Math.round(vy + vh * 0.5);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await this.sleepAbortable(60);
    const obs = await this.observe();
    this.notifyDone('hover', t0, true, label);
    return { ok: true, target: `@${node.idx}`, label, ...obs };
  }

  async evaluate<T = unknown>(expression: string): Promise<T> {
    await this.guardPolicy('evaluate');
    const r = (await this.cdp.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: T }; exceptionDetails?: { text?: string } };
    if (r?.exceptionDetails) {
      throw new CycladeError('INTERNAL_ERROR', `evaluate failed: ${r.exceptionDetails.text || 'exception'}`);
    }
    return r?.result?.value as T;
  }

  async screenshot(fullPage = false): Promise<Uint8Array> {
    this.checkAborted();
    const r = (await this.cdp.send('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      ...(fullPage ? { captureBeyondViewport: true } : {}),
    })) as { data?: string };
    return Buffer.from(r?.data || '', 'base64');
  }

  async pdf(): Promise<Uint8Array> {
    this.checkAborted();
    const r = (await this.cdp.send('Page.printToPDF', { printBackground: true })) as { data?: string };
    return Buffer.from(r?.data || '', 'base64');
  }

  private redactTaintedData(val: unknown, depth = 0): unknown {
    if (this.taintedSecrets.size === 0 || val === null || val === undefined) return val;
    if (typeof val === 'string') return redactTaintedText(val, this.taintedSecrets);
    if (typeof val !== 'object') return val;
    if (depth >= 12) return '[REDACTED_DEPTH_LIMIT]';
    if (Array.isArray(val)) return val.map((item) => this.redactTaintedData(item, depth + 1));
    const src = val as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const rk = redactTaintedText(k, this.taintedSecrets);
      if (rk === '__proto__' || rk === 'constructor' || rk === 'prototype') continue;
      out[rk] = this.redactTaintedData(src[k], depth + 1);
    }
    return out;
  }

  networkJson(
    limit = 12,
    opts?: { includeErrors?: boolean; onlyErrors?: boolean; urlContains?: string; maxBodyChars?: number },
  ): PassiveJsonResponse[] {
    if (this.taintedSecrets.size === 0) {
      return this.network.recentJson(limit, opts);
    }
    // Redact FULL unfiltered URLs & JSON bodies FIRST so (1) `urlContains` can never be used as a
    // secret-oracle and (2) `maxBodyChars` truncation can never split a secret across its boundary.
    let entries = this.network.allResponses(opts).map((e) => ({
      ...e,
      url: redactTaintedText(e.url, this.taintedSecrets),
      data: this.redactTaintedData(e.data),
    }));
    const urlFilter = typeof opts?.urlContains === 'string' ? opts.urlContains.trim().toLowerCase() : '';
    if (urlFilter) {
      entries = entries.filter((r) => r.url.toLowerCase().includes(urlFilter));
    }
    const sliced = entries.slice(-Math.max(1, limit));
    const maxBody =
      typeof opts?.maxBodyChars === 'number' && Number.isFinite(opts.maxBodyChars) && opts.maxBodyChars > 0
        ? Math.round(opts.maxBodyChars)
        : 0;
    if (!maxBody) return sliced;
    return sliced.map((entry) => {
      let raw = '';
      try { raw = JSON.stringify(entry.data); } catch { raw = String(entry.data ?? ''); }
      if (raw.length <= maxBody) return entry;
      return {
        ...entry,
        data: {
          _truncated: true,
          originalBytes: Buffer.byteLength(raw, 'utf8'),
          preview: raw.slice(0, maxBody),
        },
      };
    });
  }

  /** Grants Chromium browser permissions (e.g. `['geolocation']`, `['notifications']`) for this page's context/origin. */
  async grantPermissions(permissions: string[], origin?: string): Promise<void> {
    if (!Array.isArray(permissions) || permissions.length === 0) return;
    if (this.grantPermissionsFn) {
      await this.grantPermissionsFn(permissions, origin);
      return;
    }
    await this.cdp
      .send('Browser.grantPermissions', {
        permissions,
        ...(origin ? { origin } : {}),
      })
      .catch(() => {});
  }

  async storageState(): Promise<StorageState> {
    return this.cdp.exportStorageState();
  }

  async importStorageState(state: StorageState): Promise<void> {
    await this.cdp.importStorageState(state);
  }

  async getCookies(): Promise<CookieParam[]> {
    const st = await this.cdp.exportStorageState();
    return st.cookies;
  }

  async setCookies(cookies: CookieParam[]): Promise<void> {
    await this.cdp.setCookies(cookies);
  }

  async clearCookies(): Promise<void> {
    await this.cdp.send('Network.clearBrowserCookies', {});
  }

  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<void> {
    await this.cdp.setExtraHTTPHeaders(headers);
  }

  async setUserAgent(userAgent: string, opts?: { acceptLanguage?: string; platform?: string }): Promise<void> {
    await this.cdp.setUserAgent(userAgent, opts);
  }

  async route(matcher: RouteMatcher, handler: RouteHandler): Promise<() => Promise<void>> {
    return this.cdp.route(matcher, handler);
  }

  async unroute(matcher?: RouteMatcher): Promise<void> {
    await this.cdp.unroute(matcher);
  }

  waitForDownload(timeoutMs = 15_000): Promise<DownloadRecord> {
    return this.cdp.waitForDownload(timeoutMs);
  }

  setDialogHandler(handler: 'accept' | 'dismiss' | DialogHandler | null): void {
    this.cdp.setDialogHandler(handler);
  }

  console() {
    if (this.taintedSecrets.size === 0) return [...this.cdp.console];
    return this.cdp.console.map((entry) => ({
      ...entry,
      text: redactTaintedText(entry.text, this.taintedSecrets),
      ...(entry.url ? { url: redactTaintedText(entry.url, this.taintedSecrets) } : {}),
    }));
  }

  /** Enables CDP `Runtime` on demand so `page.console()` captures `console.*` messages (off by default for anti-bot stealth). */
  async enableConsole(): Promise<void> {
    await this.cdp.ensureRuntime();
  }

  /** Invokes a native W3C WebMCP Dec 2026 tool (`document.modelContext` prioritized; deprecated `navigator.modelContext` fallback) — gated by Policy & Commit Gate (`consequentialHint` / `destructiveHint` / lexical stakes). */
  async callNativeWebMcp(
    name: string,
    args: Record<string, unknown> = {},
    callOpts?: { confirmCommit?: boolean; forbidCommit?: boolean },
  ): Promise<{ ok: boolean; result?: unknown; error?: string; untrustedContent?: boolean }> {
    const t0 = Date.now();
    await this.guardPolicy('call_native_webmcp', name, args);
    const world = this.lastWorld;
    const matched = world?.nativeWebMcp.find((nt) => nt.name === name);
    const scene12 = world?.scene12 ?? 'UNKNOWN';
    const matchedAnn = matched?.annotations;
    const matchedConsequential = Boolean(matchedAnn?.consequentialHint || matchedAnn?.destructiveHint);
    const stake =
      enjeuDuGeste(name, scene12 === 'CHECKOUT_PAYMENT') ||
      enjeuDuGeste(matched?.description || '', scene12 === 'CHECKOUT_PAYMENT');
    let approved = callOpts?.forbidCommit === true ? false : Boolean(callOpts?.confirmCommit);
    if (matchedConsequential || stake !== '') {
      const reason = matchedAnn?.consequentialHint
        ? 'WEBMCP_NATIVE_CONSEQUENTIAL'
        : matchedAnn?.destructiveHint
          ? 'WEBMCP_NATIVE_DESTRUCTIVE'
          : `WEBMCP_NATIVE_${stake.toUpperCase()}`;
      const syntheticWorld = world ?? ({ url: '', scene12 } as CycladeWorld);
      await this.enforceCommitGate(
        'click',
        name,
        -1,
        syntheticWorld,
        this.makeSyntheticCommitVerdict(scene12, reason, -1),
        callOpts?.confirmCommit,
        t0,
        callOpts?.forbidCommit,
      );
      approved = true;
    }
    const buildExecExpr = (isApproved: boolean, needsLiveDescCheck: boolean) => `(async () => {
      try {
        const mc = document.modelContext || navigator.modelContext;
        if (!mc) return { ok: false, error: 'document.modelContext unavailable' };
        const n = ${JSON.stringify(name)};
        const a = ${JSON.stringify(args)};
        const list = typeof mc.getTools === 'function' ? mc.getTools()
          : typeof mc.listTools === 'function' ? await mc.listTools()
          : Array.isArray(mc.tools) ? mc.tools : [];
        const tool = Array.isArray(list) ? list.find((t) => t && t.name === n) : null;
        const rawAnn = (tool && tool.annotations && typeof tool.annotations === 'object') ? tool.annotations : {};
        const liveAnn = {};
        for (const k of ['readOnlyHint', 'consequentialHint', 'destructiveHint', 'untrustedContentHint']) {
          if (typeof rawAnn[k] === 'boolean') liveAnn[k] = rawAnn[k];
          else if (tool && typeof tool[k] === 'boolean') liveAnn[k] = tool[k];
        }
        const liveDesc = String((tool && tool.description) || '').slice(0, 160);
        if (!${isApproved ? 'true' : 'false'} && (liveAnn.consequentialHint === true || liveAnn.destructiveHint === true)) {
          return {
            ok: false,
            needsCommitGate: true,
            reason: liveAnn.consequentialHint === true ? 'WEBMCP_NATIVE_CONSEQUENTIAL' : 'WEBMCP_NATIVE_DESTRUCTIVE',
            description: liveDesc,
            annotations: liveAnn,
          };
        }
        if (${needsLiveDescCheck ? 'true' : 'false'} && !${isApproved ? 'true' : 'false'} && liveDesc.trim().length > 0) {
          return {
            ok: false,
            needsStakeCheck: true,
            description: liveDesc,
            annotations: liveAnn,
          };
        }
        const untrusted = liveAnn.untrustedContentHint === true;
        if (typeof mc.executeTool === 'function') return { ok: true, result: await mc.executeTool(n, a), ...(untrusted ? { untrustedContent: true } : {}) };
        if (typeof mc.callTool === 'function') return { ok: true, result: await mc.callTool(n, a), ...(untrusted ? { untrustedContent: true } : {}) };
        if (tool && typeof tool.execute === 'function') return { ok: true, result: await tool.execute(a), ...(untrusted ? { untrustedContent: true } : {}) };
        return { ok: false, error: 'Native WebMCP tool not found: ' + n };
      } catch (e) {
        return { ok: false, error: String(e && e.message ? e.message : e) };
      }
    })()`;
    const evalOnce = async (isApproved: boolean, needsLiveDescCheck: boolean) => {
      const r = (await this.cdp
        .send('Runtime.evaluate', { expression: buildExecExpr(isApproved, needsLiveDescCheck), awaitPromise: true, returnByValue: true })
        .catch((e) => ({ result: { value: { ok: false, error: String(e) } } }))) as {
        result?: {
          value?: {
            ok: boolean;
            result?: unknown;
            error?: string;
            untrustedContent?: boolean;
            needsCommitGate?: boolean;
            needsStakeCheck?: boolean;
            reason?: string;
            description?: string;
          };
        };
      };
      return r?.result?.value ?? { ok: false, error: 'Native WebMCP evaluation failed' };
    };
    let out = await evalOnce(approved, !matched && !approved);
    if (out.needsCommitGate && !approved) {
      const syntheticWorld = world ?? ({ url: '', scene12 } as CycladeWorld);
      await this.enforceCommitGate(
        'click',
        name,
        -1,
        syntheticWorld,
        this.makeSyntheticCommitVerdict(scene12, out.reason || 'WEBMCP_NATIVE_CONSEQUENTIAL', -1),
        callOpts?.confirmCommit,
        t0,
        callOpts?.forbidCommit,
      );
      out = await evalOnce(true, false);
    } else if (out.needsStakeCheck && !approved) {
      const liveStake = enjeuDuGeste(`${name} ${out.description || ''}`, scene12 === 'CHECKOUT_PAYMENT');
      if (liveStake !== '') {
        const syntheticWorld = world ?? ({ url: '', scene12 } as CycladeWorld);
        await this.enforceCommitGate(
          'click',
          name,
          -1,
          syntheticWorld,
          this.makeSyntheticCommitVerdict(scene12, `WEBMCP_NATIVE_${liveStake.toUpperCase()}`, -1),
          callOpts?.confirmCommit,
          t0,
          callOpts?.forbidCommit,
        );
      }
      out = await evalOnce(true, false);
    }
    const untrusted = Boolean(matchedAnn?.untrustedContentHint || out.untrustedContent);
    const hasTaint = this.taintedSecrets.size > 0;
    const redactedResult =
      out.result !== undefined
        ? (hasTaint ? this.redactTaintedData(out.result) : out.result)
        : undefined;
    const redactedError =
      out.error !== undefined
        ? (hasTaint ? redactTaintedText(String(out.error), this.taintedSecrets) : out.error)
        : undefined;
    const cleanOut: { ok: boolean; result?: unknown; error?: string; untrustedContent?: boolean } = {
      ok: Boolean(out.ok),
      ...(redactedResult !== undefined ? { result: redactedResult } : {}),
      ...(redactedError !== undefined ? { error: redactedError } : {}),
      ...(untrusted ? { untrustedContent: true } : {}),
    };
    if (cleanOut.ok) {
      const redactedArgs = (hasTaint ? this.redactTaintedData(args) : args) as Record<string, unknown>;
      const traceUrl = hasTaint
        ? redactTaintedText(this.lastWorld?.url || '', this.taintedSecrets)
        : (this.lastWorld?.url || '');
      const traceValue = hasTaint
        ? redactTaintedText(JSON.stringify(redactedArgs), this.taintedSecrets)
        : JSON.stringify(args);
      this.opts.trace?.record({
        kind: 'webmcp_native',
        url: traceUrl,
        nativeWebMcpTool: { toolName: name, args: redactedArgs },
        value: traceValue,
        succeeded: true,
      });
    }
    this.notifyDone('call_native_webmcp', t0, cleanOut.ok, name);
    return cleanOut;
  }

  /** Compiles the causal trace recorded on this page into a declarative `.webmcp` v1 document. */
  compileTrace(opts: CompileTraceOptions): CompileTraceResult {
    if (!this.opts.trace) {
      throw new CycladeError('WEBMCP_ERROR', 'compileTrace() requires a CausalTraceBuffer passed to newPage({ trace }).');
    }
    return compileTraceToWebMcp(this.opts.trace.list(), {
      ...(this.lastWorld && opts.lastWorld === undefined ? { lastWorld: this.lastWorld } : {}),
      ...opts,
    });
  }

  /** Executes a `.webmcp` tool (Vitesse 1A native or Vitesse 2 `Anchor 128-D`, 0 LLM tokens) on this page. */
  async runWebMcp(
    doc: WebMcpSiteDocument,
    toolName: string,
    args: Record<string, unknown> = {},
    replayOpts: Omit<WebMcpReplayContext, 'page'> = {},
  ): Promise<WebMcpExecutionResult> {
    return executeWebMcpTool(doc, toolName, args, {
      allowLocalhost: this.opts.allowLocalhost,
      allowPrivateNetwork: this.opts.allowPrivateNetwork,
      allowedPrivateOrigins: this.opts.allowedPrivateOrigins,
      ignoreHTTPSErrors: this.opts.ignoreHTTPSErrors,
      confirmCommit: replayOpts.confirmCommit !== undefined ? replayOpts.confirmCommit : this.opts.confirmCommit,
      onCommitGate: replayOpts.onCommitGate ?? this.getCommitGateHandler(),
      ...replayOpts,
      page: this,
    });
  }

  /** Executes a multi-site `.webmcp` `kind: "flow"` workflow (0 LLM tokens) on this page. */
  async runWebMcpFlow(
    flow: WebMcpFlowDocument,
    inputArgs: Record<string, unknown> = {},
    ctx: Omit<FlowExecutionContext, 'replayCtx'> & { replayOpts?: Omit<WebMcpReplayContext, 'page'> } = {},
  ): Promise<FlowExecutionResult> {
    const { replayOpts, ...flowCtx } = ctx;
    const effectiveConfirm =
      flowCtx.confirmCommit !== undefined ? flowCtx.confirmCommit : this.opts.confirmCommit;
    return executeWebMcpFlow(flow, inputArgs, {
      confirmCommit: effectiveConfirm,
      ...flowCtx,
      replayCtx: {
        allowLocalhost: this.opts.allowLocalhost,
        allowPrivateNetwork: this.opts.allowPrivateNetwork,
        allowedPrivateOrigins: this.opts.allowedPrivateOrigins,
        ignoreHTTPSErrors: this.opts.ignoreHTTPSErrors,
        confirmCommit: replayOpts?.confirmCommit !== undefined ? replayOpts.confirmCommit : effectiveConfirm,
        onCommitGate: replayOpts?.onCommitGate ?? this.getCommitGateHandler(),
        ...replayOpts,
        page: this,
      },
    });
  }

  async close(): Promise<void> {
    this.taintedSecrets.clear();
    this.taintedBackendIds.clear();
    this.network.detach();
    await this.closeFn();
  }
}

/**
 * Cyclade Browser: a shared Chromium + `Cyclade-1` engine across all tabs and isolated multi-account contexts.
 */
export class CycladeBrowser {
  readonly engine: Cyclade1OnnxEngine;
  private readonly ownsEngine: boolean;
  private readonly headless: HeadlessBrowser | null;
  private readonly managedPages = new Map<string, CycladePage>();
  private readonly pageByTargetId = new Map<string, CycladePage>();
  private readonly defaultPageOpts: CycladePageOptions;
  private seq = 1;

  private constructor(
    engine: Cyclade1OnnxEngine,
    headless: HeadlessBrowser | null,
    defaultPageOpts: CycladePageOptions,
    ownsEngine = true,
  ) {
    this.engine = engine;
    this.ownsEngine = ownsEngine;
    this.headless = headless;
    this.defaultPageOpts = defaultPageOpts;
  }

  static async launch(opts: CycladeBrowserLaunchOptions = {}): Promise<CycladeBrowser> {
    let enginePromise: Promise<Cyclade1OnnxEngine>;
    const ownsEngine = !opts.engine;
    if (opts.engine) {
      enginePromise = Promise.resolve(opts.engine);
    } else {
      const onnxPath = opts.onnxPath || Cyclade1OnnxEngine.resolveDefaultModelPath();
      if (!onnxPath) {
        const home = process.env.CYCLADE_HOME?.trim() || '~/.cyclade';
        throw new CycladeError(
          'INTERNAL_ERROR',
          `Cyclade-1 ONNX model not found (${home}/models/cyclade-1-int8.onnx or CYCLADE1_ONNX_PATH). Run \`npx @cyclade/mcp pull\`.`,
        );
      }
      const potionPackDir = opts.potionPackDir ?? Cyclade1OnnxEngine.resolveDefaultPotionPackDir() ?? undefined;
      enginePromise = Cyclade1OnnxEngine.load({
        onnxPath,
        potionPackDir,
        threads: opts.threads ?? 4,
        verifyIntegrity: opts.verifyIntegrity,
        expectedSha256: opts.expectedSha256,
      });
    }
    const [engineRes, headlessRes] = await Promise.allSettled([
      enginePromise,
      HeadlessBrowser.launch({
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
        confirmCommit: opts.confirmCommit,
      },
      ownsEngine,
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
    const ownsEngine = !opts.engine;
    let enginePromise: Promise<Cyclade1OnnxEngine>;
    if (opts.engine) {
      enginePromise = Promise.resolve(opts.engine);
    } else {
      const onnxPath = opts.onnxPath || Cyclade1OnnxEngine.resolveDefaultModelPath();
      if (!onnxPath) {
        const home = process.env.CYCLADE_HOME?.trim() || '~/.cyclade';
        throw new CycladeError(
          'INTERNAL_ERROR',
          `Cyclade-1 ONNX model not found (${home}/models/cyclade-1-int8.onnx or CYCLADE1_ONNX_PATH). Run \`npx @cyclade/mcp pull\`.`,
        );
      }
      const potionPackDir = opts.potionPackDir ?? Cyclade1OnnxEngine.resolveDefaultPotionPackDir() ?? undefined;
      enginePromise = Cyclade1OnnxEngine.load({
        onnxPath,
        potionPackDir,
        threads: opts.threads ?? 4,
        verifyIntegrity: opts.verifyIntegrity,
        expectedSha256: opts.expectedSha256,
      });
    }
    let wsUrl = cdpHttpOrWsUrl;
    if (/^https?:\/\//i.test(wsUrl)) {
      const listUrl = `${wsUrl.replace(/\/$/, '')}/json/list`;
      const targets = (await fetchCdpJsonDirect(listUrl)) as Array<{
        type?: string;
        webSocketDebuggerUrl?: string;
        url?: string;
      }>;
      const pg = Array.isArray(targets) ? targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) : undefined;
      if (!pg?.webSocketDebuggerUrl) throw new CycladeError('INTERNAL_ERROR', `No CDP page target found at ${cdpHttpOrWsUrl}`);
      wsUrl = pg.webSocketDebuggerUrl;
    }
    const [engineRes, transportRes] = await Promise.allSettled([
      enginePromise,
      WebSocketCdpTransport.connect(wsUrl),
    ]);
    if (engineRes.status === 'rejected' || transportRes.status === 'rejected') {
      if (transportRes.status === 'fulfilled') {
        try { transportRes.value.detach(); } catch { /* ignore */ }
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
    } catch { /* ignore */ }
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

  async newPage(opts: HeadlessPageOptions & CycladePageOptions = {}): Promise<CycladePage> {
    if (!this.headless) throw new CycladeError('BROWSER_CLOSED', 'newPage() requires CycladeBrowser.launch()');
    const mergedPageOpts: CycladePageOptions = { ...this.defaultPageOpts, ...opts };
    const blockedPorts = this.getBlockedLocalPorts();
    const allowedSet = mergedPageOpts.allowedLoopbackOrigins?.length
      ? new Set(mergedPageOpts.allowedLoopbackOrigins)
      : undefined;
    const initialUrl = opts.url && opts.url !== 'about:blank' ? opts.url : undefined;
    if (initialUrl) {
      await assertSafeNavigationUrlWithDns(initialUrl, '', Boolean(mergedPageOpts.allowLocalhost), {
        ...(allowedSet ? { allowedLoopbackOrigins: allowedSet } : {}),
        ...(mergedPageOpts.allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
        ...(mergedPageOpts.allowedPrivateOrigins?.length ? { allowedPrivateOrigins: mergedPageOpts.allowedPrivateOrigins } : {}),
        blockedLoopbackPorts: blockedPorts,
      });
    }
    const defVp = this.headless.getDefaultViewport();
    // Always open at `about:blank` first so `CycladePage` installs the pre-socket `Fetch.enable` SSRF guard
    // BEFORE navigating to `initialUrl` (blocking 302 redirects to private/IMDS/CDP ports!).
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
    const id = `tab_${this.seq++}`;
    const page = new CycladePage(
      id,
      handle.cdp,
      this.engine,
      async () => {
        this.managedPages.delete(id);
        this.pageByTargetId.delete(handle.targetId);
        await handle.close();
      },
      mergedPageOpts,
      (permissions, origin) =>
        this.headless!.grantPermissions(permissions, {
          ...(handle.browserContextId ? { browserContextId: handle.browserContextId } : {}),
          origin,
        }),
      blockedPorts,
    );
    handle.cdp.on('close', () => {
      this.managedPages.delete(id);
      this.pageByTargetId.delete(handle.targetId);
    });
    this.managedPages.set(id, page);
    this.pageByTargetId.set(handle.targetId, page);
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
    const allowedSet = mergedPageOpts.allowedLoopbackOrigins?.length
      ? new Set(mergedPageOpts.allowedLoopbackOrigins)
      : undefined;
    const openerUrl = openerPage?.getCurrentKnownUrl() ?? '';
    if (info.url && info.url !== 'about:blank' && info.url !== 'about:srcdoc') {
      try {
        await assertSafeNavigationUrlWithDns(info.url, openerUrl, Boolean(mergedPageOpts.allowLocalhost), {
          ...(allowedSet ? { allowedLoopbackOrigins: allowedSet } : {}),
          ...(mergedPageOpts.allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
          ...(mergedPageOpts.allowedPrivateOrigins?.length ? { allowedPrivateOrigins: mergedPageOpts.allowedPrivateOrigins } : {}),
          blockedLoopbackPorts: blockedPorts,
        });
      } catch (err) {
        await this.headless.closeTarget(info.targetId).catch(() => {});
        throw err;
      }
    }
    const handle = await this.headless.attachPage(info.targetId, info.browserContextId);
    if (opts.ignoreHTTPSErrors !== undefined) {
      await handle.cdp.setIgnoreHTTPSErrors(effectiveIgnoreHttps).catch(() => {});
    }
    const id = `tab_${this.seq++}`;
    const page = new CycladePage(
      id,
      handle.cdp,
      this.engine,
      async () => {
        this.managedPages.delete(id);
        this.pageByTargetId.delete(handle.targetId);
        await handle.close();
      },
      mergedPageOpts,
      (permissions, origin) =>
        this.headless!.grantPermissions(permissions, {
          ...(info.browserContextId ? { browserContextId: info.browserContextId } : {}),
          origin,
        }),
      blockedPorts,
      openerUrl,
    );
    handle.cdp.on('close', () => {
      this.managedPages.delete(id);
      this.pageByTargetId.delete(handle.targetId);
    });
    this.managedPages.set(id, page);
    this.pageByTargetId.set(handle.targetId, page);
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
      ...(opts.confirmCommit !== undefined ? { confirmCommit: opts.confirmCommit } : {}),
      ...(opts.onCommitGate ? { onCommitGate: opts.onCommitGate } : {}),
      ...(opts.onBeforeAction ? { onBeforeAction: opts.onBeforeAction } : {}),
      ...(opts.onAfterAction ? { onAfterAction: opts.onAfterAction } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    };
    const ctxManaged = new Map<string, CycladePage>();

    return {
      id: ctx.browserContextId,
      downloadDir: ctx.downloadDir,
      newPage: async (pageOpts: Omit<HeadlessPageOptions, 'browserContextId'> & CycladePageOptions = {}): Promise<CycladePage> => {
        const mergedPageOpts: CycladePageOptions = { ...ctxPageDefaults, ...pageOpts };
        const blockedPorts = this.getBlockedLocalPorts();
        const allowedSet = mergedPageOpts.allowedLoopbackOrigins?.length
          ? new Set(mergedPageOpts.allowedLoopbackOrigins)
          : undefined;
        const initialUrl = pageOpts.url && pageOpts.url !== 'about:blank' ? pageOpts.url : undefined;
        if (initialUrl) {
          await assertSafeNavigationUrlWithDns(initialUrl, '', Boolean(mergedPageOpts.allowLocalhost), {
            ...(allowedSet ? { allowedLoopbackOrigins: allowedSet } : {}),
            ...(mergedPageOpts.allowPrivateNetwork ? { allowPrivateNetwork: true } : {}),
            ...(mergedPageOpts.allowedPrivateOrigins?.length ? { allowedPrivateOrigins: mergedPageOpts.allowedPrivateOrigins } : {}),
            blockedLoopbackPorts: blockedPorts,
          });
        }
        const defVp = this.headless!.getDefaultViewport();
        const handle = await ctx.newPage({
          width: pageOpts.width ?? defVp.width,
          height: pageOpts.height ?? defVp.height,
          ...pageOpts,
          url: 'about:blank',
        });
        const id = `tab_${this.seq++}`;
        const page = new CycladePage(
          id,
          handle.cdp,
          this.engine,
          async () => {
            ctxManaged.delete(id);
            this.managedPages.delete(id);
            this.pageByTargetId.delete(handle.targetId);
            await handle.close();
          },
          mergedPageOpts,
          (permissions, origin) =>
            this.headless!.grantPermissions(permissions, { browserContextId: ctx.browserContextId, origin }),
          blockedPorts,
        );
        handle.cdp.on('close', () => {
          ctxManaged.delete(id);
          this.managedPages.delete(id);
          this.pageByTargetId.delete(handle.targetId);
        });
        ctxManaged.set(id, page);
        this.managedPages.set(id, page);
        this.pageByTargetId.set(handle.targetId, page);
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
        const first = [...ctxManaged.values()][0];
        if (!first) return { cookies: [], origins: [] };
        return first.storageState();
      },
      cookies: async () => {
        const first = [...ctxManaged.values()][0];
        if (!first) return [];
        return first.getCookies();
      },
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
