/**
 * CYCLADE HANDS — Couche 4 : Façade mince d'Actuation & Commit Gate.
 */

export {
  CommitGateError,
  ActionPolicyError,
  approveReviewedUtilityOnce,
  CURRENCY_AMOUNT_RE,
  isLikelyCommitLabel,
  evaluateEffectiveCommitGuard,
  evaluateFormSubmitCommitGuard,
  suggestedEnablers,
  type CommitGateRequest,
  type FormSubmitGuardHit,
  type CommitGateHandler,
} from '../commit-gate';

export { performClick, performToggle } from './click';
export { performType } from './type';
export { performSelect } from './select';
export { canonicalizeKey, performPress, type CanonicalKey } from './keyboard';
export {
  performScroll,
  type ClosedShadowScrollableHint,
  type PerformScrollOptions,
  type ScrollResult,
} from './scroll';
