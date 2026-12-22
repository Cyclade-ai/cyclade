/**
 * CYCLADE WEBMCP — SemanticAnchor facade re-exporting role groups, live builder, and scorer.
 */

export {
  VALID_WEBMCP_EXTRACT_ROLES,
  VALID_WEBMCP_ROLE_GROUPS,
  matchesExtractRoleGroup,
  matchesRoleGroup,
  type AnchorCandidateScore,
  type AnchorResolutionResult,
  type HealRequest,
} from './anchor-learn';
export { buildSemanticAnchorFromNode } from './anchor-build';
export { resolveSemanticAnchor } from './anchor-score';
