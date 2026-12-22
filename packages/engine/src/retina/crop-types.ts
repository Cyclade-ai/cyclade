/** Leaf types for Layer 1B PNG decoding and 32×32 foveal crop slicing (breaks `foveal-crops ↔ icon-shape` cycle). */

export interface DecodedRgbImage {
  width: number;
  height: number;
  /** Packed RGB888 bytes: `[height * width * 3]`. */
  rgb: Uint8Array;
}

export interface LiveFovealCropBatch {
  /** `[numCrops * 3 * 32 * 32]` float32 in `[0..1]` (RGB CHW). */
  cropPixels: Float32Array;
  numCrops: number;
  /** `[numNodes]` int32, 1-based (`0 = NO_CROP_TOKEN`, `1..numCrops = slot`). */
  nodeToCropSlot: Int32Array;
  /** Selected node indices ordered by slot `0..numCrops-1`. */
  selectedNodeIndices: number[];
  decodeMs: number;
}
