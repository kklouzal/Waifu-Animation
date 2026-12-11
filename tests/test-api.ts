export { default as assert } from "node:assert/strict";
export {
  AnimationMixer,
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  InstancedMesh,
  LoopOnce,
  MeshBasicMaterial,
  Object3D,
  Quaternion,
  Vector3
} from "three";
export type { AnimationAction } from "three";
export * from "../src/index.js";

// Scalar numeric references for differential tests: test-only implementations under ./reference, plus
// internal src scalar paths (offline clip sampling, Three-adapter IK) that the package root does not export.
export { clonePose, blendPoses, additiveDeltaPose, applyAdditivePose } from "./reference/pose.js";
export { localToModelPose, updateLocalToModelPoseRange } from "./reference/skeleton.js";
export {
  samplePackedRuntimeAnimationToPose,
  samplePackedRuntimeAnimationToPoseAtRatio
} from "./reference/packed-runtime.js";

export { AnimationRuntime as ReferenceAnimationRuntime } from "./reference/runtime.js";

export { buildSkinningMatrixPalette, skinVertices } from "./reference/skinning.js";

export {
  AnimationSamplingContext,
  sampleClipToPoseAtRatio,
  sampleClipToPoseWithContext
} from "./reference/clip-sampling.js";
export { sampleClipToPose, sampleTime, sampleTrack } from "../src/clip-sampling.js";
export {
  createHumanoidLookAtAimChain,
  modelCorrectionToLocalPostCorrection,
  solveAimIk,
  solveTwoBoneIk,
  solveTwoBoneIkCorrections,
  solveTwoBoneIkModel
} from "../src/ik-core.js";

export * from "../src/motion.js";
