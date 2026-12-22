import {
  type Quat,
  type Transform,
  applyTransformDelta,
  cloneTransformList,
  cloneTransform,
  dotQuat,
  finiteNonNegative,
  isFiniteTransform,
  normalizeQuat,
  normalizeTransform,
  transformDelta
} from "../../src/math.js";
import { type Skeleton, createRestPose } from "../../src/skeleton.js";
import {
  type BlendPoseOptions,
  type JointMask,
  type Pose,
  type PoseLayer,
  type PoseValidationIssue,
  readPoseTransformOrRest,
  sanitizeBlendThreshold
} from "../../src/pose.js";

export function clonePose(pose: readonly Transform[]): Pose {
  return cloneTransformList(pose);
}

export function normalizePose(pose: readonly Transform[]): Pose {
  return pose.map((transform) => normalizeTransform(transform));
}

export function validatePose(skeleton: Skeleton, pose: readonly Transform[]): PoseValidationIssue[] {
  const issues: PoseValidationIssue[] = [];
  if (pose.length !== skeleton.joints.length) {
    issues.push({
      joint: "<pose>",
      index: -1,
      message: `pose length ${pose.length} does not match skeleton ${skeleton.joints.length}`
    });
    return issues;
  }
  for (let index = 0; index < pose.length; index += 1) {
    if (!isFinitePoseTransform(pose[index])) {
      issues.push({
        joint: skeleton.joints[index]!.name,
        index,
        message: "transform is not finite or quaternion is invalid"
      });
    }
  }
  return issues;
}

function readMaskWeight(mask: JointMask | undefined, joint: number): number {
  if (!mask) return 1;
  if (joint < 0 || joint >= mask.length) return 0;
  const value = mask[joint]!;
  return finiteNonNegative(value, 0);
}

export function blendPoses(skeleton: Skeleton, layers: PoseLayer[], options: BlendPoseOptions = {}): Pose {
  const fallbackPose = options.fallbackPose ?? skeleton.restPose;
  const jointCount = skeleton.joints.length;
  const output = createRestPose(skeleton);
  const totalWeights = new Array<number>(jointCount).fill(0);
  const rotationSums: Quat[] = Array.from({ length: jointCount }, () => [0, 0, 0, 0] as Quat);
  const translationSums = Array.from({ length: jointCount }, () => [0, 0, 0] as [number, number, number]);
  const scaleSums = Array.from({ length: jointCount }, () => [0, 0, 0] as [number, number, number]);
  // A joint with a parent blends by way of its rest rotation; one without, by the nearer way to the layers before it.
  const restSides = skeleton.joints.map((joint) => (joint.parentIndex < 0 ? null : joint.rest.rotation));
  let hasAnyLayer = false;

  for (const layer of layers) {
    const layerWeight = finiteNonNegative(layer.weight, 0);
    if (layerWeight <= 0) continue;
    hasAnyLayer = true;
    for (let joint = 0; joint < jointCount; joint += 1) {
      const poseTransform = layer.pose[joint];
      if (!poseTransform) continue;
      if (!isFiniteTransform(poseTransform)) continue;
      const maskWeight = readMaskWeight(layer.mask, joint);
      const weight = layerWeight * maskWeight;
      if (!Number.isFinite(weight) || weight <= 0) continue;
      accumulateTransform(
        rotationSums[joint]!,
        translationSums[joint]!,
        scaleSums[joint]!,
        poseTransform,
        weight,
        restSides[joint]!
      );
      totalWeights[joint] = (totalWeights[joint] ?? 0) + weight;
    }
  }

  const threshold = sanitizeBlendThreshold(options.threshold);
  for (let joint = 0; joint < jointCount; joint += 1) {
    const accumulated = totalWeights[joint]!;
    const fallbackTransform = readPoseTransformOrRest(skeleton, fallbackPose, joint);
    if (threshold > 0 && (!hasAnyLayer || accumulated < threshold)) {
      const restWeight = !hasAnyLayer ? 1 : threshold - accumulated;
      if (restWeight > 0) {
        accumulateTransform(
          rotationSums[joint]!,
          translationSums[joint]!,
          scaleSums[joint]!,
          fallbackTransform,
          restWeight,
          restSides[joint]!
        );
        totalWeights[joint] = (totalWeights[joint] ?? 0) + restWeight;
      }
    }

    const total = totalWeights[joint]!;
    if (!Number.isFinite(total) || total <= 0) {
      output[joint] = cloneTransform(fallbackTransform);
      continue;
    }
    const invTotal = 1 / total;
    output[joint] = normalizeTransform({
      translation: [
        translationSums[joint]![0] * invTotal,
        translationSums[joint]![1] * invTotal,
        translationSums[joint]![2] * invTotal
      ],
      rotation: normalizeQuat(rotationSums[joint]!, fallbackTransform.rotation),
      scale: [scaleSums[joint]![0] * invTotal, scaleSums[joint]![1] * invTotal, scaleSums[joint]![2] * invTotal]
    });
  }

  return output;
}

function accumulateTransform(
  rotationSum: Quat,
  translationSum: [number, number, number],
  scaleSum: [number, number, number],
  transform: Transform,
  weight: number,
  restSide: Quat | null
): void {
  const normalizedRotation = normalizeQuat(transform.rotation);
  const hasExistingRotation =
    Math.abs(rotationSum[0]) + Math.abs(rotationSum[1]) + Math.abs(rotationSum[2]) + Math.abs(rotationSum[3]) > 0;
  const reference =
    restSide ?? (hasExistingRotation ? normalizeQuat(rotationSum, normalizedRotation) : normalizedRotation);
  const rotation =
    dotQuat(reference, normalizedRotation) < 0
      ? ([-normalizedRotation[0], -normalizedRotation[1], -normalizedRotation[2], -normalizedRotation[3]] as Quat)
      : normalizedRotation;
  translationSum[0] += transform.translation[0] * weight;
  translationSum[1] += transform.translation[1] * weight;
  translationSum[2] += transform.translation[2] * weight;
  rotationSum[0] += rotation[0] * weight;
  rotationSum[1] += rotation[1] * weight;
  rotationSum[2] += rotation[2] * weight;
  rotationSum[3] += rotation[3] * weight;
  scaleSum[0] += transform.scale[0] * weight;
  scaleSum[1] += transform.scale[1] * weight;
  scaleSum[2] += transform.scale[2] * weight;
}

function isFinitePoseTransform(value: unknown): value is Transform {
  return typeof value === "object" && value !== null && isFiniteTransform(value as Transform);
}

export function additiveDeltaPose(restPose: readonly Transform[], samplePose: readonly Transform[]): Pose {
  if (samplePose.length > restPose.length) throw new Error("additive delta pose length mismatch");
  return restPose.map((rest, index) => transformDelta(rest, samplePose[index] ?? rest));
}

export function applyAdditivePose(
  base: readonly Transform[],
  deltaPose: readonly Transform[],
  weight: number,
  mask?: JointMask
): Pose {
  if (base.length !== deltaPose.length) throw new Error("additive pose length mismatch");
  const layerWeight = Number.isFinite(weight) ? weight : 0;
  return base.map((transform, index) => {
    const baseTransform = cloneTransform(transform);
    const delta = deltaPose[index];
    if (!delta || !isFiniteTransform(delta)) return baseTransform;
    return applyTransformDelta(baseTransform, delta, layerWeight * readMaskWeight(mask, index));
  });
}
