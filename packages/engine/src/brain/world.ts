/**
 * CYCLADE BRAIN — Couche 2 : Modèle du Monde Neural Pur (`CycladeWorld`).
 *
 * Thin facade over `world-types.ts`, `node-predicates.ts`, and `world/{page-signals,world-edges,perceive}.ts`.
 */

export type { ValidationIssue } from "../shared/validation-constraints";
export type {
  AntiBotSignal,
  ControlChange,
  CycladeEdgeGraph,
  CycladeNode,
  CycladeNodeState12,
  CycladeWorld,
  PageSignals,
  TemporalActionMemory,
} from "./world-types";
export { availableEnabler, isControlValueOpticallyVisible } from "./node-predicates";
export { detectPageSignals } from "./world/page-signals";
export { perceiveCycladeWorld } from "./world/perceive";
