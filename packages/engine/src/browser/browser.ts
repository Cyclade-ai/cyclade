/**
 * CYCLADE BROWSER — Couche 5 : Façade publique (`CycladeBrowser`, `CycladePage`, `CycladeContext`).
 */

export { defineActionReviews, type ActionReview } from './action-reviews';
export type {
  CellExpectation,
  CellQuery,
  CellReadResult,
  EvidenceChecks,
  EvidenceField,
  RowChangeTarget,
  VisibleExpectation,
} from './evidence';
export type { FieldEdit } from './fields';
export { CycladePage } from './page';
export { CycladeBrowser, type CycladeContext } from './tabs';
export {
  validateTextWait,
  validateUntil,
  type TextWaitEvidence,
  type TextWaitOptions,
  type UntilOptions,
} from './text-wait';
export type {
  ActionCompletedEvent,
  ActionPolicyEvent,
  ActionPolicyHandler,
  ClickOptions,
  CycladeBrowserEventMap,
  CycladeBrowserLaunchOptions,
  CycladePageOptions,
  ObserveOptions,
  PageActionOutcome,
  ResolveNodeOptions,
  ScrollPageOptions,
} from './types';
