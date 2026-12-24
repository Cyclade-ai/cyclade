/**
 * CYCLADE BROWSER — Couche 5 : Le Navigateur Cyclade Pur (`CycladeBrowser` & `CycladePage`).
 *
 * Architecture 100 % Cyclade pure (zéro héritage, zéro VM JS, zéro contournement DOM) :
 *   `Retina` (capture physique 2D) → `Cyclade-1` (10 têtes neurales) → `Cyclade-1D` (vision 1D) → `7 Hands` pures.
 */

import { Buffer } from 'node:buffer';
import {
  CdpSession,
  mkRef,
  redactSensitiveUrl,
  sleep,
  type CdpSessionEventMap,
  type CookieParam,
  type DialogHandler,
  type DialogRecord,
  type DownloadRecord,
  type RouteHandler,
  type RouteMatcher,
  type StorageState,
} from '@cyclade/cdp-core';
import type { Cyclade1OnnxEngine } from '../brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { isUnnamedBin } from '../commit-gate/action-reviews';
import {
  ActionPolicyError,
  CommitGateError,
  type CommitGateRequest,
  type ScrollResult,
} from '../hands/hands';
import { redactTaintedText, type Cyclade1DView, type Project1DOptions } from '../lens/project1d';
import {
  PagePdfManager,
  renderPdfPageMarkdown,
  type PdfPageLayout,
  type PdfReadOptions,
  type PdfReadResult,
} from '../pdf';
import {
  CausalTraceBuffer,
  compileTraceToWebMcp,
  type CompileTraceOptions,
  type CompileTraceResult,
} from '../webmcp/compiler';
import {
  executeWebMcpFlow,
  type FlowExecutionContext,
  type FlowExecutionResult,
} from '../webmcp/flow-runner';
import {
  executeWebMcpTool,
  type WebMcpExecutionResult,
  type WebMcpReplayContext,
} from '../webmcp/replay';
import type { WebMcpFlowDocument, WebMcpSiteDocument } from '../webmcp/schema';
import {
  dispatchClick,
  executeHover,
  executePress,
  executeRowChangeClick,
  executeScroll,
  executeSetViewport,
  executeUpload,
  validateClickArgs,
} from './actuation';
import { AbortError, CycladeError, NavigationError, SsrfBlockedError, StaleHandleError } from './errors';
import type {
  CellExpectation,
  CellQuery,
  CellReadResult,
  RowChangeTarget,
  VisibleExpectation,
} from './evidence';
import type { FieldEdit } from './fields';
import { executeFindInPage, type FindInPageResult } from './find-in-page';
import {
  executeFillFields,
  executeSelect,
  executeToggle,
  executeType,
  validateFillFieldsArgs,
} from './form-actuation';
import { executeCallNativeWebMcp } from './native-webmcp';
import { executeNavigateHistoryDelta, executeNavigateTo, executeReload } from './navigation';
import { PassiveNetworkObserver, type PassiveJsonResponse } from './network';
import { resolveWorldNode, verifyHandleIdentityLive } from './node-resolver';
import {
  executeReadCells,
  executeWaitFor,
  matchesReviewedDocument,
  observeWithPaint,
  projectLastWorld,
} from './observe';
import type { PageRuntimeHost } from './page-host';
import { assertSafeNavigationUrlWithDns, type NavigationGuardOptions } from './security';
import {
  buildNavGuardOptions,
  installPreSocketNavigationGuard,
  isSameOriginBlobPdf,
  verifyLivePopupUrls,
} from './ssrf-guard';
import { validateTextWait, type TextWaitEvidence, type TextWaitOptions } from './text-wait';
import {
  ActionMutex,
  makeSyntheticCommitVerdict,
  redactTaintedData,
  type ActionOptions,
  type ClickOptions,
  type ClickResult,
  type CycladePageOptions,
  type GotoOptions,
  type ObserveOptions,
  type PageActionMemory,
  type PageActionOutcome,
  type ResolveNodeOptions,
  type ScrollPageOptions,
  type ViewRequest,
} from './types';

/**
 * Une page vivante du Navigateur Cyclade — pilotée 100 % par `Cyclade-1` + `Cyclade-1D`.
 */
export class CycladePage {
  readonly id: string;
  readonly cdp: CdpSession;
  readonly network: PassiveNetworkObserver;
  private readonly pdfManager = new PagePdfManager();
  private readonly engine: Cyclade1OnnxEngine;
  private readonly closeFn: () => Promise<void>;
  private readonly opts: CycladePageOptions;
  private readonly actionMutex = new ActionMutex();
  private lastWorld: CycladeWorld | null = null;
  private lastView: Cyclade1DView | null = null;
  private lastMasks?: Pick<Project1DOptions, 'taintedValues' | 'taintedBackendIds'>;
  private lastTarget?: number;
  private lastProof?: number;
  private pendingAction: PageActionMemory | null = null;
  private lastFocusedBackendId = 0;
  private lastClick: { at: number; epoch: number; backendId: number } | null = null;
  private lastInteractedPoint: [number, number] | null = null;
  private lastBlockedSsrf: SsrfBlockedError | null = null;
  private changingRow = false;
  private editingFields = false;
  private guardOriginUrl = '';
  private navGuardPromise: Promise<void> | null = null;
  private readonly taintedSecrets = new Set<string>();
  private readonly taintedBackendIds = new Set<number>();
  private readonly grantPermissionsFn?: (permissions: string[], origin?: string) => Promise<void>;
  private readonly navGuardOpts: NavigationGuardOptions;
  private readonly host: PageRuntimeHost;

  constructor(
    id: string,
    cdp: CdpSession,
    engine: Cyclade1OnnxEngine,
    closeFn: () => Promise<void>,
    opts: CycladePageOptions = {},
    grantPermissionsFn?: (permissions: string[], origin?: string) => Promise<void>,
    blockedLocalPorts?: ReadonlySet<number>,
    initialGuardOriginUrl?: string,
    private readonly applyReviews?: (world: CycladeWorld) => void,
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
    this.navGuardOpts = buildNavGuardOptions(opts, blockedLocalPorts);
    this.network = new PassiveNetworkObserver(cdp);
    this.navGuardPromise = installPreSocketNavigationGuard(
      this.cdp,
      this.opts,
      this.navGuardOpts,
      () => this.guardOriginUrl || this.lastWorld?.url || '',
      (err) => {
        this.lastBlockedSsrf = err;
      },
    );
    const self = this;
    this.host = {
      get cdp() { return self.cdp; },
      get engine() { return self.engine; },
      get network() { return self.network; },
      get pdfManager() { return self.pdfManager; },
      get opts() { return self.opts; },
      get navGuardOpts() { return self.navGuardOpts; },
      get taintedSecrets() { return self.taintedSecrets; },
      get taintedBackendIds() { return self.taintedBackendIds; },
      get applyReviews() { return self.applyReviews; },
      get lastWorld() { return self.lastWorld; },
      set lastWorld(v) { self.lastWorld = v; },
      get lastView() { return self.lastView; },
      set lastView(v) { self.lastView = v; },
      get lastMasks() { return self.lastMasks; },
      set lastMasks(v) { self.lastMasks = v; },
      get lastTarget() { return self.lastTarget; },
      set lastTarget(v) { self.lastTarget = v; },
      get lastProof() { return self.lastProof; },
      set lastProof(v) { self.lastProof = v; },
      get pendingAction() { return self.pendingAction; },
      set pendingAction(v) { self.pendingAction = v; },
      get lastFocusedBackendId() { return self.lastFocusedBackendId; },
      set lastFocusedBackendId(v) { self.lastFocusedBackendId = v; },
      get lastClick() { return self.lastClick; },
      set lastClick(v) { self.lastClick = v; },
      get lastInteractedPoint() { return self.lastInteractedPoint; },
      set lastInteractedPoint(v) { self.lastInteractedPoint = v; },
      get lastBlockedSsrf() { return self.lastBlockedSsrf; },
      set lastBlockedSsrf(v) { self.lastBlockedSsrf = v; },
      get changingRow() { return self.changingRow; },
      set changingRow(v) { self.changingRow = v; },
      get editingFields() { return self.editingFields; },
      set editingFields(v) { self.editingFields = v; },
      get guardOriginUrl() { return self.guardOriginUrl; },
      set guardOriginUrl(v) { self.guardOriginUrl = v; },
      checkAborted: () => self.checkAborted(),
      sleepAbortable: (ms, nav) => self.sleepAbortable(ms, nav),
      ensureNavigationGuardReady: () => self.ensureNavigationGuardReady(),
      consumeBlockedSsrf: (actionName, t0) => self.consumeBlockedSsrf(actionName, t0),
      enforceLandedUrlSafe: (actionName, prevUrl, t0) => self.enforceLandedUrlSafe(actionName, prevUrl, t0),
      guardPolicy: (action, target, value) => self.guardPolicy(action, target, value),
      notifyDone: (action, t0, ok, target) => self.notifyDone(action, t0, ok, target),
      recordInteractedNode: (node) => self.recordInteractedNode(node),
      resolveNode: (target, world, rOpts) => self.resolveNode(target, world, rOpts),
      ensureWorld: () => self.ensureWorld(),
      observe: (projOpts) => self.observe(projOpts),
      observeWithPaint: (paint, projOpts, table, opening) =>
        observeWithPaint(self.host, paint, projOpts, table, opening),
      projectLast: (options, reserveChars) => self.projectLast(options, reserveChars),
      navigateToInternal: (url, gotoOpts, openingForm) =>
        executeNavigateTo(self.host, url, gotoOpts, openingForm),
      enforceCommitGate: (action, label, nodeIdx, world, verdict, explicitConfirm, t0, forbidCommit) =>
        self.enforceCommitGate(action, label, nodeIdx, world, verdict, explicitConfirm, t0, forbidCommit),
    };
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

  private findLatestFailedDocumentError(fallbackUrl: string): { url: string; error: string } {
    const net = this.cdp.network;
    const mainFid = this.cdp.getMainFrameId();
    for (let i = net.length - 1; i >= 0; i--) {
      const e = net[i];
      if (
        e.resourceType === 'document' &&
        (!mainFid || !e.frameId || e.frameId === mainFid) &&
        e.error &&
        e.error !== 'net::ERR_ABORTED'
      ) {
        return { url: e.url || fallbackUrl, error: e.error };
      }
    }
    return {
      url: fallbackUrl,
      error: this.cdp.lastMainDocError || 'navigation failed (chrome-error page)',
    };
  }

  private async enforceLandedUrlSafe(actionName: string, prevUrl: string, t0: number): Promise<string> {
    await this.consumeBlockedSsrf(actionName, t0);
    const landedUrlRes = (await this.cdp
      .send('Runtime.evaluate', { expression: 'location.href', returnByValue: true }, 1_000)
      .catch(() => null)) as { result?: { value?: string } } | null;
    const landedUrl = typeof landedUrlRes?.result?.value === 'string' ? landedUrlRes.result.value : '';
    if (landedUrl && landedUrl.startsWith('chrome-error://')) {
      const failed = this.findLatestFailedDocumentError(prevUrl || this.cdp.lastUrl || landedUrl);
      this.guardOriginUrl = '';
      await this.cdp.send('Page.navigate', { url: 'about:blank' }, 3_000).catch(() => {});
      this.notifyDone(actionName, t0, false, failed.url);
      throw new NavigationError(failed.url, failed.error);
    }
    if (landedUrl && landedUrl !== 'about:blank') {
      // Allow post-action (click/press/type, NEVER direct goto) same-origin `blob:` navigation
      // strictly when the main frame's Chromium MIME type is passive `application/pdf`.
      let allowedSameOriginBlobPdf = false;
      if (actionName !== 'goto' && landedUrl.startsWith('blob:') && prevUrl) {
        const ft = (await this.cdp.send('Page.getFrameTree', {}, 1_500).catch(() => null)) as {
          frameTree?: { frame?: { url?: string; mimeType?: string } };
        } | null;
        const mainFrame = ft?.frameTree?.frame;
        const blobOrigin = await isSameOriginBlobPdf(
          landedUrl,
          prevUrl,
          mainFrame?.url,
          mainFrame?.mimeType,
          Boolean(this.opts.allowLocalhost),
          this.navGuardOpts,
        );
        if (blobOrigin) {
          allowedSameOriginBlobPdf = true;
          this.guardOriginUrl = blobOrigin;
        }
      }
      if (!allowedSameOriginBlobPdf) {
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
    }
    return landedUrl;
  }

  get world(): CycladeWorld | null {
    return this.lastWorld;
  }

  get view1d(): Cyclade1DView | null {
    return this.lastView;
  }

  /** Reformat the last observation locally, without another capture, prediction or gesture. */
  projectLast(options: ViewRequest = {}, reserveChars = 0): Cyclade1DView | null {
    return projectLastWorld(this.host, options, reserveChars);
  }

  get trace(): CausalTraceBuffer | undefined {
    return this.opts.trace;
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
    } catch {
      /* ignore malformed surrogate */
    }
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
    const lastValidMainUrl = await verifyLivePopupUrls(this.cdp, openerUrl, this.opts, this.navGuardOpts);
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
        action: (req.action === 'press_enter' || req.action === 'type_submit'
          ? req.action
          : 'click') as CommitGateRequest['action'],
        target: req.target,
        nodeIdx: -1,
        url: req.url,
        scene12,
        verdict: makeSyntheticCommitVerdict(scene12, req.reason, -1),
      });
      return d === true || d === 'allow';
    };
  }

  /** Programmatically focuses a resolved node (used before `press_enter` on anchored `.webmcp` steps). */
  async focusNode(target: string | number, expectedValue?: string): Promise<boolean> {
    return this.actionMutex.run(async () => {
      const world = await this.ensureWorld();
      const node = this.resolveNode(target, world);
      if (!node || node.atom.disabled || node.atom.opticallyInvisible || node.atom.occluded) return false;
      try {
        await verifyHandleIdentityLive(this.cdp, target, world, node);
      } catch (err) {
        if (err instanceof StaleHandleError) return false;
        throw err;
      }
      const sendFn = node.atom.frameSessionId
        ? (m: string, pr: Record<string, unknown>) => this.cdp.sendTo(node.atom.frameSessionId!, m, pr, 1_500)
        : (m: string, pr: Record<string, unknown>) => this.cdp.send(m, pr, 1_500);
      try {
        await sendFn('DOM.focus', { backendNodeId: node.atom.backendId });
      } catch {
        return false;
      }
      const state = await this.cdp
        .readControlContactState(mkRef(node.atom.backendId, node.atom.frameSessionId ?? null))
        .catch(() => null);
      if (!state?.connected || state.disabled || !state.focused) return false;
      if (expectedValue !== undefined && state.value !== expectedValue) return false;
      this.recordInteractedNode(node);
      return true;
    }, [this.opts.signal]);
  }

  private recordInteractedNode(node: CycladeNode): void {
    this.lastFocusedBackendId = node.atom.backendId;
    const [vx, vy, vw, vh] = node.atom.vpRect;
    if (vw > 0 && vh > 0) {
      this.lastInteractedPoint = [Math.round(vx + vw * 0.5), Math.round(vy + vh * 0.5)];
    }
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
    const subject = world.nodes[nodeIdx];
    // An icon has no caption to show. Tell the host what it was recognized as.
    if (subject && /^@\d+$/.test(label) && isUnnamedBin(subject)) label = `unnamed trash icon ${label}`;
    if (forbidCommit === true) {
      this.notifyDone(action, t0, false, label);
      throw new CommitGateError(label, nodeIdx, verdict);
    }
    let approved = explicitConfirm !== undefined ? Boolean(explicitConfirm) : Boolean(this.opts.confirmCommit);
    if (!approved && this.opts.onCommitGate) {
      const d = await this.opts.onCommitGate({
        action,
        target: label,
        nodeIdx,
        url: world.url,
        scene12: world.scene12,
        verdict,
        ...(action === 'click' && explicitConfirm !== false && verdict.reason === 'UTILITY_HOST_REVIEW'
          ? { matchesReviewedDocument: (sha256: string) => matchesReviewedDocument(this.host, world, nodeIdx, sha256) }
          : {}),
      });
      this.checkAborted();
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

  private sleepAbortable(ms: number, navigation?: { epoch: number; hardOnly?: boolean }): Promise<void> {
    const sig = this.opts.signal;
    if (!sig && !navigation) return sleep(ms);
    if (sig?.aborted) return Promise.reject(new AbortError());
    if (navigation && (navigation.hardOnly ? this.cdp.hardNavEpoch : this.cdp.navEpoch) !== navigation.epoch) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      let unsubscribe: (() => void) | undefined;
      const finish = () => {
        clearTimeout(t);
        unsubscribe?.();
        sig?.removeEventListener('abort', finish);
        if (sig?.aborted) {
          reject(new AbortError(`CycladePage action aborted${sig.reason ? `: ${String(sig.reason)}` : ''}`));
        } else {
          resolve();
        }
      };
      const t = setTimeout(finish, ms);
      if (sig) t.unref?.();
      sig?.addEventListener('abort', finish, { once: true });
      if (navigation) {
        unsubscribe = this.cdp.on('navigation', ({ hard }) => {
          if (hard || !navigation.hardOnly) finish();
        });
      }
    });
  }

  private async guardPolicy(action: string, target?: string, value?: unknown): Promise<void> {
    this.checkAborted();
    if (!this.opts.onBeforeAction) return;
    const dec = await this.opts.onBeforeAction({ action, target, url: this.lastWorld?.url || '', value });
    this.checkAborted();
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
  resolveNode(target: string | number, world: CycladeWorld, opts?: ResolveNodeOptions): CycladeNode | null {
    return resolveWorldNode(this.engine, target, world, opts);
  }

  // ── 1. OBSERVE / READ_CELLS ──
  async observe(projOpts?: ObserveOptions): Promise<{ world: CycladeWorld; view1d: Cyclade1DView }> {
    return observeWithPaint(this.host, null, projOpts);
  }

  /** One fresh main-frame observation. No scrolling, guessing or partial values. */
  async readCells(query: CellQuery, opts: { open?: string } = {}): Promise<CellReadResult> {
    return executeReadCells(this.host, query, (url) => this.goto(url), opts);
  }

  // ── 2. GOTO / BACK / FORWARD / RELOAD (serialized via per-page ActionMutex) ──
  async goto(
    url: string,
    gotoOpts?: GotoOptions,
  ): Promise<PageActionOutcome & { url: string; httpStatus?: number; botChallenge?: boolean; download?: DownloadRecord }> {
    return this.actionMutex.run(
      async () => (await executeNavigateTo(this.host, url, gotoOpts)).result,
      [this.opts.signal],
    );
  }

  async back(): Promise<PageActionOutcome & { url: string; reason?: string }> {
    return this.actionMutex.run(() => executeNavigateHistoryDelta(this.host, -1), [this.opts.signal]);
  }

  async forward(): Promise<PageActionOutcome & { url: string; reason?: string }> {
    return this.actionMutex.run(() => executeNavigateHistoryDelta(this.host, 1), [this.opts.signal]);
  }

  async reload(): Promise<PageActionOutcome & { url: string }> {
    return this.actionMutex.run(() => executeReload(this.host), [this.opts.signal]);
  }

  // ── 3. CLICK / FILL_FIELDS / TYPE / SELECT / TOGGLE / PRESS / SCROLL / FIND / UPLOAD / HOVER ──
  async click(
    target: string | number | CellExpectation | RowChangeTarget,
    clickOpts?: ClickOptions,
  ): Promise<ClickResult> {
    if (this.changingRow) throw new CycladeError('ROW_BUSY', 'Another row change is pending on this page.');
    if (this.editingFields) throw new CycladeError('FIELDS_BUSY', 'A form edit is already running.');
    const validated = validateClickArgs(target, clickOpts);
    if (!validated.change) {
      const clickTarget = validated.cell ?? (target as string | number);
      return this.actionMutex.run(
        () => dispatchClick(this.host, clickTarget, clickOpts),
        [this.opts.signal, clickOpts?.signal],
      );
    }
    this.changingRow = true;
    try {
      return await this.actionMutex.run(
        () => executeRowChangeClick(this.host, validated.cell!, validated.change!, validated.opts!),
        [this.opts.signal, clickOpts?.signal],
      );
    } finally {
      this.changingRow = false;
    }
  }

  /** Optionally open an exact URL, then check the same document and every field after each edit. */
  async fillFields(
    fields: readonly FieldEdit[],
    opts: { open?: string; settleMs?: number; signal?: AbortSignal } = {},
  ): Promise<PageActionOutcome & { verified: number; invalid: number[] }> {
    const validated = validateFillFieldsArgs(fields, opts);
    if (this.changingRow) throw new CycladeError('ROW_BUSY', 'Another row change is pending on this page.');
    if (this.editingFields) throw new CycladeError('FIELDS_BUSY', 'A form edit is already running.');
    this.editingFields = true;
    try {
      return await this.actionMutex.run(
        () => executeFillFields(this.host, validated.edits, validated.url, validated.settleMs, validated.signal),
        [this.opts.signal, validated.signal],
      );
    } finally {
      this.editingFields = false;
    }
  }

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
    } & ActionOptions &
      Omit<ResolveNodeOptions, 'fieldsOnly'>,
  ): Promise<PageActionOutcome & { target: string; label: string; value: string; method: string; blocked?: string }> {
    return this.actionMutex.run(() => executeType(this.host, target, text, typeOpts), [this.opts.signal]);
  }

  async select(
    target: string | number,
    option: string,
    selectOpts?: { confirmCommit?: boolean; forbidCommit?: boolean; timeoutMs?: number } & ActionOptions &
      Omit<ResolveNodeOptions, 'fieldsOnly'>,
  ): Promise<PageActionOutcome & { target: string; label: string; value: string; method: string }> {
    return this.actionMutex.run(() => executeSelect(this.host, target, option, selectOpts), [this.opts.signal]);
  }

  async toggle(
    target: string | number,
    desired?: boolean,
    toggleOpts?: { confirmCommit?: boolean; forbidCommit?: boolean; timeoutMs?: number } & ActionOptions &
      Omit<ResolveNodeOptions, 'fieldsOnly'>,
  ): Promise<PageActionOutcome & { target: string; label: string; checked: boolean; method: string }> {
    return this.actionMutex.run(() => executeToggle(this.host, target, desired, toggleOpts), [this.opts.signal]);
  }

  async press(
    key: string,
    pressOpts?: { confirmCommit?: boolean; forbidCommit?: boolean } & ActionOptions,
  ): Promise<PageActionOutcome & { key: string }> {
    return this.actionMutex.run(() => executePress(this.host, key, pressOpts), [this.opts.signal]);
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
    return this.actionMutex.run(() => executeSetViewport(this.host, width, height, mobileOrOpts), [this.opts.signal]);
  }

  async scroll(
    direction: 'down' | 'up' | 'top' | 'bottom' = 'down',
    amountPxOrOpts?: number | ScrollPageOptions,
    toY?: number,
    scrollOpts?: ScrollPageOptions,
  ): Promise<PageActionOutcome & ScrollResult> {
    return this.actionMutex.run(
      () => executeScroll(this.host, direction, amountPxOrOpts, toY, scrollOpts),
      [this.opts.signal],
    );
  }

  async find(query: string, occurrence = 1): Promise<FindInPageResult> {
    return this.actionMutex.run(
      () =>
        executeFindInPage(
          {
            cdp: this.cdp,
            lastView: this.lastView,
            pdfManager: this.pdfManager,
            taintedSecrets: this.taintedSecrets,
            taintedBackendIds: this.taintedBackendIds,
            guardPolicy: (a, t, v) => this.guardPolicy(a, t, v),
            ensureWorld: () => this.ensureWorld(),
            observe: (o) => this.observe(o),
            notifyDone: (a, t0, ok, t) => this.notifyDone(a, t0, ok, t),
          },
          query,
          occurrence,
        ),
      [this.opts.signal],
    );
  }

  /** Wait for one visible text node. The condition never reaches the page or the action trace. */
  async waitForText(text: string, opts: TextWaitOptions = {}): Promise<PageActionOutcome & { until: TextWaitEvidence }> {
    validateTextWait(text, opts.timeoutMs);
    return this.waitFor(text, opts);
  }

  /** Verify one or several conditions together, without repeating a gesture. */
  async waitFor(
    condition: string | VisibleExpectation,
    opts: TextWaitOptions = {},
  ): Promise<PageActionOutcome & { until: TextWaitEvidence }> {
    return executeWaitFor(this.host, condition, opts);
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
    return this.actionMutex.run(() => executeUpload(this.host, target, filePath), [this.opts.signal]);
  }

  // ── Platform Primitives ──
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
    return this.actionMutex.run(() => executeHover(this.host, target, hoverOpts), [this.opts.signal]);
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

  /**
   * Reads the currently open main-frame or embedded PDF document using Cyclade's optical
   * Anti-IPI PDF engine (zero extra network requests on cached PDFs, SSRF-safe on `no-store`).
   */
  async readPdf(opts: PdfReadOptions = {}): Promise<PdfReadResult> {
    return this.actionMutex.run(async () => {
      this.checkAborted();
      const allowInvisibleOcr = opts.allowInvisibleOcr ?? this.opts.allowInvisibleOcr;
      const frameMimes = await this.cdp.resolveFrameMimes().catch(() => ({ mainMime: '', hasEmbeddedPdf: false }));
      const mainPdf = frameMimes.mainMime === 'application/pdf' || frameMimes.mainMime.startsWith('application/pdf;');
      const embeddedPdf = !mainPdf && frameMimes.hasEmbeddedPdf;
      const st = await this.pdfManager.syncForObservation(this.cdp, this.navGuardOpts, mainPdf, embeddedPdf, {
        allowLocalhost: Boolean(this.opts.allowLocalhost),
        ...(opts.page !== undefined ? { pdfPage: opts.page } : {}),
        ...(opts.outline ? { pdfOutline: true } : {}),
        ...(allowInvisibleOcr ? { allowInvisibleOcr: true } : {}),
      });
      const doc = this.pdfManager.getActiveDoc();
      const redactStr = (s: string): string => redactTaintedText(s, this.taintedSecrets);
      const redactLayout = (lay: PdfPageLayout): PdfPageLayout =>
        this.taintedSecrets.size === 0
          ? lay
          : {
              ...lay,
              blocks: lay.blocks.map((b) => ({
                ...b,
                text: redactStr(b.text),
                ...(b.rows ? { rows: b.rows.map((r) => r.map(redactStr)) } : {}),
                ...(b.items ? { items: b.items.map(redactStr) } : {}),
              })),
              links: lay.links.map((l) => ({ label: redactStr(l.label), url: redactStr(l.url) })),
              fields: lay.fields.map((f) => ({ ...f, name: redactStr(f.name), value: redactStr(f.value) })),
            };
      if (!st || st.error || !doc) {
        return {
          ok: false,
          url: redactStr(st?.url ?? this.lastWorld?.url ?? ''),
          title: null,
          numPages: 0,
          activePage: 1,
          embedded: st?.embedded ?? false,
          error: st?.error ?? 'fetch_failed',
          errorMessage: redactStr(st?.errorMessage ?? 'No PDF document is currently open on this page.'),
          text: '',
          antiIpiFilteredCount: 0,
        };
      }
      const rawOutline = opts.outline ? await doc.getOutline() : st.outline;
      const outline = rawOutline.map((o) => ({ ...o, title: redactStr(o.title) }));
      const rawHits = opts.query ? await doc.search(opts.query, { allowInvisibleOcr }) : undefined;
      const hits = rawHits?.map((h) => ({ ...h, snippet: redactStr(h.snippet) }));
      const safeUrl = redactStr(doc.url);
      const safeTitle = doc.title ? redactStr(doc.title) : null;
      if (Array.isArray(opts.pages) && opts.pages.length > 0) {
        const wanted = [...new Set(opts.pages.filter((p) => Number.isInteger(p) && p >= 1 && p <= doc.numPages))].slice(0, 20);
        const pageList: Array<{ page: number; text: string; layout: PdfPageLayout }> = [];
        let filteredTotal = 0;
        for (const p of wanted) {
          const lay = await doc.getPageLayout(p, { allowInvisibleOcr });
          if (lay) {
            filteredTotal += lay.antiIpi.filteredRuns;
            pageList.push({
              page: p,
              layout: redactLayout(lay),
              text: renderPdfPageMarkdown(lay, doc.numPages, { taintedValues: this.taintedSecrets }),
            });
          }
        }
        return {
          ok: true,
          url: safeUrl,
          title: safeTitle,
          numPages: doc.numPages,
          activePage: doc.activePage,
          embedded: doc.embedded,
          pages: pageList,
          text: pageList.map((p) => `## PDF PAGE ${p.page}/${doc.numPages}\n${p.text}`).join('\n\n'),
          ...(outline ? { outline } : {}),
          ...(hits ? { hits } : {}),
          antiIpiFilteredCount: filteredTotal,
        };
      }
      const lay = st.layout ?? (await doc.getPageLayout(doc.activePage, { allowInvisibleOcr })) ?? undefined;
      const text = lay
        ? renderPdfPageMarkdown(lay, doc.numPages, {
            taintedValues: this.taintedSecrets,
            outline,
            showFullOutline: opts.outline,
          })
        : '';
      return {
        ok: true,
        url: safeUrl,
        title: safeTitle,
        numPages: doc.numPages,
        activePage: doc.activePage,
        embedded: doc.embedded,
        ...(lay ? { layout: redactLayout(lay) } : {}),
        text,
        ...(outline ? { outline } : {}),
        ...(hits ? { hits } : {}),
        antiIpiFilteredCount: lay?.antiIpi.filteredRuns ?? 0,
      };
    }, [this.opts.signal]);
  }

  networkJson(
    limit = 12,
    opts?: { includeErrors?: boolean; onlyErrors?: boolean; urlContains?: string; maxBodyChars?: number },
  ): PassiveJsonResponse[] {
    const scrubUrlSecrets = (rawUrl: string): string => {
      const tainted = this.taintedSecrets.size > 0 ? redactTaintedText(rawUrl, this.taintedSecrets) : rawUrl;
      return redactSensitiveUrl(tainted);
    };
    const sliced = this.network
      .allResponses(opts, limit, scrubUrlSecrets)
      .map((e) => (this.taintedSecrets.size > 0 ? { ...e, data: redactTaintedData(e.data, this.taintedSecrets) } : e));
    const maxBody =
      typeof opts?.maxBodyChars === 'number' && Number.isFinite(opts.maxBodyChars) && opts.maxBodyChars > 0
        ? Math.round(opts.maxBodyChars)
        : 0;
    if (!maxBody) return sliced;
    return sliced.map((entry) => {
      let raw = '';
      try {
        raw = JSON.stringify(entry.data);
      } catch {
        raw = String(entry.data ?? '');
      }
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

  /** Consumes downloads newly started or transitioned in state since the last call. */
  consumeDownloads(): DownloadRecord[] {
    const raw = this.cdp.consumeDownloads();
    if (this.taintedSecrets.size === 0) return raw;
    return raw.map((rec) => ({
      ...rec,
      filename: redactTaintedText(rec.filename, this.taintedSecrets),
      ...(rec.site ? { site: redactTaintedText(rec.site, this.taintedSecrets) } : {}),
    }));
  }

  setDialogHandler(
    handler: 'accept' | 'dismiss' | DialogHandler | null,
    opts?: { timeoutMs?: number },
  ): void {
    this.cdp.setDialogHandler(handler, opts);
  }

  /** Consumes native JS dialogs observed since the last call (messages redacted for tainted secrets, SDK host use). */
  consumeDialogs(): DialogRecord[] {
    const raw = this.cdp.consumeDialogs();
    if (this.taintedSecrets.size === 0) return raw;
    return raw.map((rec) => ({
      ...rec,
      message: redactTaintedText(rec.message, this.taintedSecrets),
      ...(rec.promptText !== undefined ? { promptText: redactTaintedText(rec.promptText, this.taintedSecrets) } : {}),
    }));
  }

  console() {
    if (this.taintedSecrets.size === 0) return [...this.cdp.console];
    return this.cdp.console.map((entry) => ({
      ...entry,
      text: redactTaintedText(entry.text, this.taintedSecrets),
      ...(entry.url ? { url: redactTaintedText(entry.url, this.taintedSecrets) } : {}),
    }));
  }

  async enableConsole(): Promise<void> {
    await this.cdp.ensureRuntime();
  }

  async callNativeWebMcp(
    name: string,
    args: Record<string, unknown> = {},
    callOpts?: { confirmCommit?: boolean; forbidCommit?: boolean },
  ): Promise<{ ok: boolean; result?: unknown; error?: string; untrustedContent?: boolean }> {
    return this.actionMutex.run(
      () =>
        executeCallNativeWebMcp(
          {
            cdp: this.cdp,
            lastWorld: this.lastWorld,
            taintedSecrets: this.taintedSecrets,
            network: this.network,
            trace: this.opts.trace,
            guardPolicy: (a, t, v) => this.guardPolicy(a, t, v),
            enforceCommitGate: (a, l, i, w, v, c, t0, f) => this.enforceCommitGate(a, l, i, w, v, c, t0, f),
            notifyDone: (a, t0, ok, t) => this.notifyDone(a, t0, ok, t),
          },
          name,
          args,
          callOpts,
        ),
      [this.opts.signal],
    );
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
    const effectiveConfirm = flowCtx.confirmCommit !== undefined ? flowCtx.confirmCommit : this.opts.confirmCommit;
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
    this.actionMutex.cancelAll('CycladePage closed');
    await this.pdfManager.close().catch(() => {});
    this.taintedSecrets.clear();
    this.taintedBackendIds.clear();
    this.network.detach();
    this.lastWorld = null;
    this.lastView = null;
    this.lastMasks = undefined;
    this.lastTarget = this.lastProof = undefined;
    this.pendingAction = null;
    await this.closeFn();
  }
}
