import * as http from 'node:http';
import * as https from 'node:https';
import type {
  CookieParam,
  HeadlessLaunchOptions,
  HeadlessPageOptions,
  PopupTargetInfo,
  StorageState,
} from '@cyclade/cdp-core';
import type { Cyclade1OnnxEngine, Cyclade1Region8, Cyclade1Role40 } from '../brain/cyclade1';
import type { CycladeWorld, TemporalActionMemory } from '../brain/world';
import type { Cyclade1DView, Project1DOptions } from '../lens/project1d';
import { redactSecretsInValue } from '../security/redact';
import type { CommitGateHandler, CommitGateRequest } from '../hands/hands';
import { foldedLabels } from '../retina/control-identity';
import type { prepareFieldPaint } from '../retina/capture';
import type { CausalTraceBuffer } from '../webmcp/compiler';
import type { ActionReview } from './action-reviews';
import { AbortError } from './errors';
import type { TextWaitEvidence, UntilOptions } from './text-wait';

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
  /** Read the invisible OCR layer of scanned PDF pages in views (default `false`). The text is marked as unverified. */
  allowInvisibleOcr?: boolean;
  /** Show the unpainted name of a textless icon, marked `unverified` (default `false`). A site can write anything there. */
  showUnverifiedIconNames?: boolean;
  confirmCommit?: boolean;
  trace?: CausalTraceBuffer;
  onCommitGate?: CommitGateHandler;
  onBeforeAction?: ActionPolicyHandler;
  onAfterAction?: (ev: ActionCompletedEvent) => void;
  signal?: AbortSignal;
}

export interface CycladeBrowserLaunchOptions extends HeadlessLaunchOptions {
  /** Request host approval for these controls on matching top-level origins. */
  reviewActions?: readonly ActionReview[];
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
  /** Read the invisible OCR layer of scanned PDF pages in views (default `false`). The text is marked as unverified. */
  allowInvisibleOcr?: boolean;
  /** Show the unpainted name of a textless icon, marked `unverified` (default `false`). A site can write anything there. */
  showUnverifiedIconNames?: boolean;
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
  /** Reuse unchanged computations from this page's last observation (default true). */
  incremental?: boolean;
  /** Maximum visual atoms extracted by Retina (default `512`). */
  maxAtomes?: number;
  /** Jump to a 1-based page number when observing a main-frame or embedded PDF. */
  pdfPage?: number;
  /** Include the full PDF table of contents / outline in the 1D view. */
  pdfOutline?: boolean;
}

export type ViewRequest = Pick<Project1DOptions, 'focus' | 'maxChars'>;
export type ActionOptions = UntilOptions & ViewRequest;

// A keyboard activation can identify a submitter for review without inventing
// a pointer target in the model's temporal inputs.
export type PageActionMemory = TemporalActionMemory & { activationIdx?: number };

export interface ClickOptions extends ActionOptions, Omit<ResolveNodeOptions, 'fieldsOnly'> {
  confirmCommit?: boolean;
  forbidCommit?: boolean;
  timeoutMs?: number;
  /** Cancel a pending row check before dispatch or while waiting for the result. */
  signal?: AbortSignal;
}

export interface PageActionOutcome {
  ok: boolean;
  /** Present only when a condition was checked. On timeout, the gesture already ran. */
  until?: TextWaitEvidence;
  world: CycladeWorld;
  view1d: Cyclade1DView;
}

export type ClickResult = PageActionOutcome & {
  clicked: string;
  label: string;
  method: string;
  blocked?: string;
  unlockedBy?: string[];
};

export type GotoOptions = { timeoutMs?: number; trustedEntry?: boolean } & UntilOptions &
  Pick<Project1DOptions, 'focus' | 'maxChars'>;

export type FieldPaint = Awaited<ReturnType<typeof prepareFieldPaint>>;

export interface CycladeBrowserEventMap {
  popup: PopupTargetInfo;
  disconnected: void;
}

export interface CycladeContextLike<TPage> {
  readonly id: string;
  readonly downloadDir: string;
  newPage(pageOpts?: Omit<HeadlessPageOptions, 'browserContextId'> & CycladePageOptions): Promise<TPage>;
  pages(): TPage[];
  storageState(): Promise<StorageState>;
  cookies(): Promise<CookieParam[]>;
  close(): Promise<void>;
}

/** Per-page FIFO serial lock for mutating browser actions (abort-aware, zero-overhead when uncontended). */
export class ActionMutex {
  private locked = false;
  private closedReason: string | null = null;
  private readonly waiters: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    cleanup?: () => void;
  }> = [];

  async run<T>(fn: () => Promise<T>, signals?: ReadonlyArray<AbortSignal | undefined>): Promise<T> {
    await this.acquire(signals);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  private acquire(signals?: ReadonlyArray<AbortSignal | undefined>): Promise<void> {
    if (this.closedReason !== null) {
      return Promise.reject(new AbortError(this.closedReason));
    }
    const activeSignals = (signals ?? []).filter((s): s is AbortSignal => Boolean(s));
    for (const sig of activeSignals) {
      if (sig.aborted) {
        return Promise.reject(
          new AbortError(`CycladePage action aborted${sig.reason ? `: ${String(sig.reason)}` : ''}`),
        );
      }
    }
    if (!this.locked) {
      this.locked = true;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry: { resolve: () => void; reject: (err: Error) => void; cleanup?: () => void } = {
        resolve,
        reject,
      };
      if (activeSignals.length > 0) {
        const onAbort = () => {
          const idx = this.waiters.indexOf(entry);
          if (idx >= 0) this.waiters.splice(idx, 1);
          entry.cleanup?.();
          const abortedSig = activeSignals.find((s) => s.aborted);
          reject(
            new AbortError(
              `CycladePage action aborted${abortedSig?.reason ? `: ${String(abortedSig.reason)}` : ''}`,
            ),
          );
        };
        entry.cleanup = () => {
          for (const sig of activeSignals) sig.removeEventListener('abort', onAbort);
        };
        for (const sig of activeSignals) sig.addEventListener('abort', onAbort, { once: true });
      }
      this.waiters.push(entry);
    });
  }

  private release(): void {
    if (this.closedReason !== null) {
      this.locked = false;
      return;
    }
    const next = this.waiters.shift();
    if (next) {
      next.cleanup?.();
      next.resolve();
    } else {
      this.locked = false;
    }
  }

  cancelAll(reason: string): void {
    this.closedReason = reason;
    while (this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      next.cleanup?.();
      next.reject(new AbortError(reason));
    }
  }
}

// JS callers can pass launch options to page APIs despite the TS types.
export function assertLaunchPolicyOnly(opts: object): void {
  if ('reviewActions' in opts && opts.reviewActions !== undefined) {
    throw new TypeError('Set reviewActions on CycladeBrowser.launch() for the entire browser.');
  }
  if ('httpPolicy' in opts && opts.httpPolicy !== undefined) {
    throw new TypeError('Set httpPolicy on CycladeBrowser.launch() for the entire browser.');
  }
}

// Never carry an @index across observations, even inside a single wait.
export function currentTarget(world: CycladeWorld, previous?: CycladeWorld, index?: number): number | undefined {
  if (
    index === undefined ||
    !previous?.retina.documentKey ||
    previous.retina.documentKey !== world.retina.documentKey ||
    previous.retina.navigationEpoch !== world.retina.navigationEpoch
  ) {
    return;
  }
  const old = previous.nodes[index]?.atom;
  if (!old || old.backendId <= 0) return;
  return world.nodes.find(
    ({ atom }) =>
      atom.backendId === old.backendId &&
      atom.frameId === old.frameId &&
      atom.frameSessionId === old.frameSessionId &&
      atom.frameOwnerBackendId === old.frameOwnerBackendId,
  )?.idx;
}

/** Snapshot and validate before any gesture. A topic never enters the page or the action trace. */
export function actionView(options?: ActionOptions): ViewRequest | undefined {
  const { focus, maxChars } = options ?? {};
  if (focus === undefined && maxChars === undefined) return;
  if (focus !== undefined && (typeof focus !== 'string' || !focus.trim() || focus.length > 160)) {
    throw new TypeError('Expected a focus of 1–160 characters.');
  }
  if (maxChars !== undefined && (!Number.isInteger(maxChars) || maxChars < 1200 || maxChars > 28000)) {
    throw new TypeError('Expected maxChars between 1200 and 28000.');
  }
  if (options?.until !== undefined && typeof options.until !== 'string') {
    throw new TypeError('Structured verification cannot be combined with a focused action view.');
  }
  return { focus, maxChars: maxChars ?? 1200 };
}

// Compaction happens after the pixel audit. A single projected field can
// represent two painted surfaces and must not trigger a second hydration pass.
export function hasRenderedContent({ world, view1d }: Pick<PageActionOutcome, 'world' | 'view1d'>): boolean {
  return (
    view1d.visibleNodes > 1 ||
    (view1d.visibleNodes === 1 &&
      world.nodes.some(
        (n) =>
          n.interactive &&
          n.atom.inViewport &&
          !n.atom.occluded &&
          !n.atom.opticallyInvisible &&
          foldedLabels.has(n.atom),
      ))
  );
}

export function safeUrlPathname(raw: string): string {
  try {
    return new URL(raw).pathname;
  } catch {
    return '';
  }
}

export function parseHandle(raw: string | number): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw;
  const handle = typeof raw === 'string' && /^@(\d+)$/.exec(raw.trim());
  if (handle) return Number(handle[1]);
  return -1;
}

/** Direct loopback-safe JSON GET (uses `agent: false` so corporate `HTTP_PROXY`/`NODE_USE_ENV_PROXY` never intercepts `http://127.0.0.1:<port>/json/list`). */
export function fetchCdpJsonDirect(urlStr: string, timeoutMs = 5_000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new Error(`Invalid CDP endpoint URL: ${urlStr}`));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.get(parsed, { agent: false, timeout: timeoutMs }, (res) => {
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
    });
    req.on('timeout', () => req.destroy(new Error(`CDP /json/list timeout (${timeoutMs} ms)`)));
    req.on('error', (err) => reject(err));
  });
}

export function makeSyntheticCommitVerdict(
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

export function redactTaintedData(val: unknown, taintedSecrets: ReadonlySet<string>, depth = 0): unknown {
  if (taintedSecrets.size === 0 || val === null || val === undefined) return val;
  if (depth >= 12) return '[REDACTED_DEPTH_LIMIT]';
  return redactSecretsInValue(val, taintedSecrets, { minLength: 4, maxDepth: Math.max(0, 12 - depth) });
}
