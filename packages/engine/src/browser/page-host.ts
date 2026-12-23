import type { CdpSession, DownloadRecord } from '@cyclade/cdp-core';
import type { Cyclade1OnnxEngine } from '../brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import type { CommitGateRequest } from '../hands/hands';
import type { Cyclade1DView, Project1DOptions } from '../lens/project1d';
import type { PagePdfManager } from '../pdf/pdf-cdp-fetch';
import type { SsrfBlockedError } from './errors';
import type { PassiveNetworkObserver } from './network';
import type { NavigationGuardOptions } from './security';
import type {
  CycladePageOptions,
  FieldPaint,
  GotoOptions,
  ObserveOptions,
  PageActionMemory,
  PageActionOutcome,
  ResolveNodeOptions,
  ViewRequest,
} from './types';

/** Internal runtime contract shared by `observe.ts`, `navigation.ts`, and `actuation.ts` (prevents cycles with `browser.ts`). */
export interface PageRuntimeHost {
  readonly cdp: CdpSession;
  readonly engine: Cyclade1OnnxEngine;
  readonly network: PassiveNetworkObserver;
  readonly pdfManager: PagePdfManager;
  readonly opts: CycladePageOptions;
  readonly navGuardOpts: NavigationGuardOptions;
  readonly taintedSecrets: Set<string>;
  readonly taintedBackendIds: Set<number>;
  readonly applyReviews?: (world: CycladeWorld) => void;

  lastWorld: CycladeWorld | null;
  lastView: Cyclade1DView | null;
  lastMasks?: Pick<Project1DOptions, 'taintedValues' | 'taintedBackendIds'>;
  lastTarget?: number;
  lastProof?: number;
  pendingAction: PageActionMemory | null;
  lastFocusedBackendId: number;
  lastClick: { at: number; epoch: number; backendId: number } | null;
  lastInteractedPoint: [number, number] | null;
  lastBlockedSsrf: SsrfBlockedError | null;
  changingRow: boolean;
  editingFields: boolean;
  guardOriginUrl: string;

  checkAborted(): void;
  sleepAbortable(ms: number, navigation?: { epoch: number; hardOnly?: boolean }): Promise<void>;
  ensureNavigationGuardReady(): Promise<void>;
  consumeBlockedSsrf(actionName: string, t0: number): Promise<void>;
  enforceLandedUrlSafe(actionName: string, prevUrl: string, t0: number): Promise<string>;
  guardPolicy(action: string, target?: string, value?: unknown): Promise<void>;
  notifyDone(action: string, t0: number, ok: boolean, target?: string): void;
  recordInteractedNode(node: CycladeNode): void;
  resolveNode(target: string | number, world: CycladeWorld, opts?: ResolveNodeOptions): CycladeNode | null;
  ensureWorld(): Promise<CycladeWorld>;
  observe(projOpts?: ObserveOptions): Promise<{ world: CycladeWorld; view1d: Cyclade1DView }>;
  observeWithPaint(
    paint: FieldPaint,
    projOpts?: ObserveOptions,
    table?: import('./table-prediction').TablePrediction,
    opening?: { world: CycladeWorld; action: PageActionMemory },
  ): Promise<{ world: CycladeWorld; view1d: Cyclade1DView }>;
  projectLast(options?: ViewRequest, reserveChars?: number): Cyclade1DView | null;
  navigateToInternal(
    url: string,
    gotoOpts?: GotoOptions,
    openingForm?: { signal?: AbortSignal },
  ): Promise<{
    result: PageActionOutcome & { url: string; httpStatus?: number; botChallenge?: boolean; download?: DownloadRecord };
    paint: FieldPaint;
  }>;
  enforceCommitGate(
    action: CommitGateRequest['action'],
    label: string,
    nodeIdx: number,
    world: CycladeWorld,
    verdict: CommitGateRequest['verdict'],
    explicitConfirm: boolean | undefined,
    t0: number,
    forbidCommit?: boolean,
  ): Promise<void>;
}
