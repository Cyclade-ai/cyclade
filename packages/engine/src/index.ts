/**
 * `@cyclade/engine` — Pure Cyclade Browser & Neural Perception SDK.
 *
 * Layered public SDK surface (low-level Retina physics/Gestalt internals live on `@cyclade/engine/retina`,
 * and internal read-only firewall helpers live on `@cyclade/engine/browser`):
 *   1. `browser` — `CycladeBrowser`, `CycladePage`, `CycladeContext`, typed errors, Anti-SSRF & passive network
 *   2. `webmcp`  — `.webmcp` v1 compiler, Ed25519 signing, Anchor 128-D Vitesse 2 replay, multi-site flows
 *   3. `brain`   — `Cyclade1OnnxEngine` (10 native heads + `Potion101JsTokenizer`) & `CycladeWorld`
 *   4. `lens`    — `projectWorldTo1D` (`Cyclade-1D` zero-pixel-bypass projection)
 *   5. `hands`   — Hardware Commit Gate (`CommitGateError`, `ActionPolicyError`) & atomic actions
 *   6. `retina`  — `captureRetinaFrame`, `sanitizePerceptualText`, Layer 1B PNG foveal crop / parity helpers
 */

export * from './browser/errors';
export type {
  CdpSessionEventMap,
  ConsoleEntry,
  CookieParam,
  DialogHandler,
  DialogRecord,
  DownloadRecord,
  HttpPolicy,
  HttpPolicyRequest,
  HttpPolicyStats,
  InterceptedRequest,
  NavigationGuard,
  NetEntry,
  PopupTargetInfo,
  RouteHandler,
  RouteMatcher,
  StorageOriginState,
  StorageState,
} from '@cyclade/cdp-core';
export {
  assertSafeNavigationUrl,
  assertSafeNavigationUrlWithDns,
  type ReadOnlyFirewallDecision,
} from './browser/security';
export * from './browser/network';
export * from './browser/browser';
export * from './webmcp';
export * from './lens';
export * from './hands';
export {
  CYCLADE1_ROLE40_NAMES,
  CYCLADE1_SCENE12_NAMES,
  CYCLADE1_STATE12_NAMES,
  CYCLADE1_DELTA8_NAMES,
  CYCLADE1_EDGE10_NAMES,
  CYCLADE1_CAUSAL8_NAMES,
  CYCLADE1_REGION8_NAMES,
  CYCLADE1_ACTION_KIND_TO_ID,
  CANONICAL_CYCLADE1_ONNX_SHA256,
  CANONICAL_ICON_PROTOTYPES_SHA256,
  DEFAULT_MODEL_VERSION,
  Cyclade1OnnxEngine,
  Potion101JsTokenizer,
  buildCropPrioritySetsFromProbe,
  buildCyclade1InputsFromGestalt,
  buildDenseNeighbors,
  buildGuardEdgeIndex,
  cosineAnchor128,
  cosineVec,
  evaluateCausalGuard,
  findBestAnchor128Match,
  findSimilarNodesByAnchor128,
  webTokenSimilarity,
  type Anchor128Match,
  type CausalGuardVerdict,
  type Cyclade1Causal8,
  type Cyclade1Delta8,
  type Cyclade1Edge10,
  type Cyclade1InferInput,
  type Cyclade1NodeTextInput,
  type Cyclade1Perception,
  type Cyclade1Region8,
  type Cyclade1Role40,
  type Cyclade1Scene12,
  type Cyclade1State12,
  type CycladeOnnxSessionOptions,
  type GuardEdgeIndex,
  type LiveDomElementProbeLite,
  type LiveDomPageProbeLite,
} from './brain/cyclade1';
export { augmentPhysicalCandidateEdges } from './brain/physical-edges';
export * from './brain/world';
export {
  VIEWPORT_AND_WEBMCP_EXPR,
  captureRetinaFrame,
  type NativeWebMcpAnnotations,
  type NativeWebMcpTool,
  type RetinaFrame,
} from './retina/capture';
export {
  sanitizePerceptualText,
  type PerceptualSecurityStats,
} from './retina/physics';
export { atomHandleIdentityFingerprint } from './retina/control-identity';
export {
  auditPixelPerceptualParityFromPng,
  compute2dStructureTensorCoherence,
  decodePngRgb,
  extractLiveFovealCropsFromPng,
  type DecodedRgbImage,
  type LiveFovealCropBatch,
} from './retina/foveal-crops';
export type {
  PdfAntiIpiReason,
  PdfAntiIpiStats,
  PdfBlock,
  PdfBlockType,
  PdfFormField,
  PdfLink,
  PdfLoadErrorKind,
  PdfOutlineItem,
  PdfPageLayout,
  PdfReadOptions,
  PdfReadResult,
  PdfSearchHit,
  PdfWorldState,
} from './pdf/types';
