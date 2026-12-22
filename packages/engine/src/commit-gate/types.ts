import type { CausalGuardVerdict } from '../brain/cyclade1';
import type { CycladeNode, CycladeWorld } from '../brain/world';
import { CycladeError } from '../browser/errors';

export class CommitGateError extends CycladeError {
  readonly target: string;
  readonly nodeIdx: number;
  readonly verdict: CausalGuardVerdict;

  constructor(target: string, nodeIdx: number, verdict: CausalGuardVerdict, detail?: string) {
    super(
      'COMMIT_GATE_BLOCKED',
      detail ||
        `Hardware Commit Gate: action blocked on "${target}" (@${nodeIdx}, ${verdict.reason}). Confirm explicitly with confirmCommit: true.`,
      { target, nodeIdx, reason: verdict.reason },
    );
    this.name = 'CommitGateError';
    this.target = target;
    this.nodeIdx = nodeIdx;
    this.verdict = verdict;
  }
}

export class ActionPolicyError extends CycladeError {
  readonly action: string;
  readonly target?: string;

  constructor(action: string, target?: string, detail?: string) {
    super(
      'ACTION_POLICY_BLOCKED',
      detail || `Action policy blocked: "${action}"${target ? ` on "${target}"` : ''}`,
      { action, ...(target ? { target } : {}) },
    );
    this.name = 'ActionPolicyError';
    this.action = action;
    this.target = target;
  }
}

export interface CommitGateRequest {
  action: 'click' | 'type_submit' | 'press_enter' | 'webmcp_call';
  target: string;
  nodeIdx: number;
  url: string;
  scene12: string;
  verdict: CausalGuardVerdict;
  /** Available only to the SDK host for a standalone text conversion click. */
  matchesReviewedDocument?: (sha256: string) => Promise<boolean>;
}

export interface FormSubmitGuardHit {
  verdict: CausalGuardVerdict;
  targetNode: CycladeNode;
  label: string;
}

export type CommitGateHandler = (
  req: CommitGateRequest,
) => boolean | 'allow' | 'deny' | Promise<boolean | 'allow' | 'deny'>;

/** One out-of-band approval for a host-owned tool. Never learn these values from a live page. */
export function approveReviewedUtilityOnce(
  { url, label, documentSha256 }: { url: string; label: string; documentSha256: string },
): CommitGateHandler {
  let spent = false;
  return async (request) => {
    if (
      spent ||
      request.action !== 'click' ||
      request.url !== url ||
      request.target !== label ||
      request.verdict.reason !== 'UTILITY_HOST_REVIEW' ||
      !request.matchesReviewedDocument
    ) {
      return false;
    }
    spent = true;
    return request.matchesReviewedDocument(documentSha256);
  };
}

/** Precomputed immutable evaluation context shared across Commit Gate Tiers 1–5. */
export interface CommitEvalContext {
  readonly world: CycladeWorld;
  readonly node: CycladeNode;
  readonly verdict: CausalGuardVerdict;
  readonly label: string;
  readonly foldedLabel: string;
  readonly foldedLabelGlyph: string;
  readonly foldedAscii: string;
  readonly foldedModifierAscii: string;
  readonly isBenignFaq: boolean;
  readonly isHighRiskLabel: boolean;
  readonly isStrictProtectedScene: boolean;
  readonly isSensitiveScene: boolean;
  readonly isProtectedUrl: boolean;
  readonly isTransactionalPage: boolean;
  readonly isContextualCommit: boolean;
  readonly hasSensitiveInputs: boolean;
  readonly hasUnrenderedPassword: boolean;
  readonly hasCrossOriginVisibleInput: boolean;
  readonly confGe: (min: number) => boolean;
}
