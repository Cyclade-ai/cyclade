/**
 * PRODUCTION ZERO-DEPENDENCY LIVE 32×32 FOVEAL CROP SLICER (`@cyclade/engine`).
 *
 * Thin facade over `crop-types.ts` and `foveal-crops/{png-decode,pixel-metrics,audit-controls,pixel-audit}.ts`.
 */

export type { DecodedRgbImage, LiveFovealCropBatch } from "./crop-types";
export {
  compute2dStructureTensorCoherence,
  decodePngRgb,
  selectPhysicalFovealNodes,
  sliceFovealCropsFromRgb,
} from "./foveal-crops/png-decode";
export {
  auditPixelPerceptualParityFromPng,
  auditPixelPerceptualParityOnRgb,
  extractLiveFovealCropsFromPng,
} from "./foveal-crops/pixel-audit";
