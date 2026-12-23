/**
 * CYCLADE-1 ONNX INT8 RUNTIME (`@cyclade/engine`).
 *
 * Thin facade over `cyclade1-types.ts`, `cyclade1/{icon-concepts,tokenizer,graph-inputs,similarity-guard,engine}.ts`,
 * and `../retina/live-probe.ts`.
 */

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
} from "./cyclade1-types";
export { UNIVERSAL_ICON_CONCEPTS } from "./cyclade1/icon-concepts";
export { Potion101JsTokenizer } from "./cyclade1/tokenizer";
export { buildCyclade1InputsFromGestalt, buildDenseNeighbors } from "./cyclade1/graph-inputs";
export { Cyclade1OnnxEngine, DEFAULT_MODEL_VERSION } from "./cyclade1/engine";
export {
  buildGuardEdgeIndex,
  cosineAnchor128,
  cosineVec,
  evaluateCausalGuard,
  findBestAnchor128Match,
  findSimilarNodesByAnchor128,
  webTokenSimilarity,
} from "./cyclade1/similarity-guard";
export {
  LIVE_DOM_PROBE_LITE_EXPR,
  buildCropPrioritySetsFromProbe,
  type LiveDomElementProbeLite,
  type LiveDomPageProbeLite,
} from "../retina/live-probe";
