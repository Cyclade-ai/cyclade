/**
 * COUCHE 1A — LA PHYSIQUE VISUELLE 2D (directement depuis LayoutNG & Paint Order).
 *
 * Thin facade over `physics-types.ts` and `physics/*`.
 */

export {
  KERNEL_COMPUTED_STYLES,
  normalizePunctuation,
  sanitizePerceptualText,
  type AtomeVisuel,
  type BoiteVisuelle,
  type ChampPhysique,
  type MediaKind,
  type OopifSnapshotInput,
  type OptionsPhysique,
  type OptiqueAtome,
  type PerceptualSecurityStats,
  type Rect,
  type Rgba,
} from "./physics-types";
export {
  chromaticSignals,
  colorDelta,
  compositeOver,
  contrastRatio,
  intersectRect,
  intersectionArea,
  parseCssColorOrNull,
  parseRgba,
  rectArea,
  rectContains,
  relativeLuminance,
} from "./physics/css-optics";
export { extraireChampPhysique } from "./physics/extract";
export { clippedLinkMeta, type ClippedLinkMeta } from "./physics/raw-types";
