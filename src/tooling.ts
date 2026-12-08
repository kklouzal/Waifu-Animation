// Offline authoring entry point ("waifu-animation/tooling") for asset converters and diagnostic scripts.
// These are TypeScript numeric paths intended for build-time tooling; the runtime package root stays WASM-only.
export { extractRawRootMotion } from "./motion.js";
export type {
  ExtractRawRootMotionOptions,
  ExtractRootMotionOptions,
  ExtractedRootMotion,
  MotionCarrier,
  MotionExtractionAxisMask,
  MotionExtractionReference,
  MotionRotationExtractionMode,
  MotionRotationExtractionOptions,
  MotionSampleOptions,
  MotionTracks,
  MotionTranslationBakeMode,
  MotionTranslationExtractionOptions,
  RawRootMotionExtractionResult
} from "./motion.js";
export { sampleTrack } from "./clip-sampling.js";
export type { SampleOptions, SampleRepairDiagnostic } from "./clip.js";
