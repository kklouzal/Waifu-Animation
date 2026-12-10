import {
  EPSILON,
  type Quat,
  type Vec3,
  cloneNormalizedQuat,
  ensureShortestQuat,
  invertQuat,
  lengthVec3,
  composeMat4,
  crossVec3,
  dotVec3,
  multiplyMat4,
  multiplyQuat,
  normalizeQuat,
  normalizeVec3,
  quatFromAxisAngle,
  quatFromUnitVectors,
  rotateVec3ByQuat,
  scaleVec3,
  subVec3
} from "./math.js";
import type { AnimationClip } from "./clip-types.js";
import { type HumanoidBoneName, type Skeleton, VRM_HUMANOID_BONES, resolveHumanoidIndex } from "./skeleton.js";

export { isHumanoidBoneName } from "./skeleton.js";

export type RetargetedQuaternionTrack = {
  values: number[];
  invalidSamples: number;
};

export type RetargetingHingePlane = "sagittal" | "lateral" | "vertical" | "ambiguous" | "unsupported";

export type RetargetingRestAxisDiagnostic = {
  humanBone: HumanoidBoneName;
  joint: string;
  child?: string;
  targetRestQuaternion: Quat;
  targetChildDirection?: Vec3;
  sourceRestQuaternion?: Quat;
  sourceChildDirection?: Vec3;
  retargetedChildDirection?: Vec3;
  hingePlane: RetargetingHingePlane;
  issue?: string;
};

const DIAGNOSTIC_CHILD_BONES: Partial<Record<HumanoidBoneName, HumanoidBoneName>> = {
  hips: "spine",
  spine: "chest",
  chest: "upperChest",
  upperChest: "neck",
  neck: "head",
  leftShoulder: "leftUpperArm",
  rightShoulder: "rightUpperArm",
  leftUpperArm: "leftLowerArm",
  rightUpperArm: "rightLowerArm",
  leftLowerArm: "leftHand",
  rightLowerArm: "rightHand",
  leftHand: "leftIndexProximal",
  rightHand: "rightIndexProximal",
  leftUpperLeg: "leftLowerLeg",
  rightUpperLeg: "rightLowerLeg",
  leftLowerLeg: "leftFoot",
  rightLowerLeg: "rightFoot",
  leftFoot: "leftToes",
  rightFoot: "rightToes"
};

const DIAGNOSTIC_BONES = Object.keys(DIAGNOSTIC_CHILD_BONES) as HumanoidBoneName[];

/** Parent of each humanoid bone in the VRM humanoid hierarchy (optional bones included). */
export const HUMANOID_BONE_PARENTS: Readonly<Partial<Record<HumanoidBoneName, HumanoidBoneName>>> = (() => {
  const parents: Partial<Record<HumanoidBoneName, HumanoidBoneName>> = {
    spine: "hips",
    chest: "spine",
    upperChest: "chest",
    neck: "upperChest",
    head: "neck",
    leftEye: "head",
    rightEye: "head",
    jaw: "head"
  };
  for (const side of ["left", "right"] as const) {
    Object.assign(parents, {
      [`${side}Shoulder`]: "upperChest",
      [`${side}UpperArm`]: `${side}Shoulder`,
      [`${side}LowerArm`]: `${side}UpperArm`,
      [`${side}Hand`]: `${side}LowerArm`,
      [`${side}UpperLeg`]: "hips",
      [`${side}LowerLeg`]: `${side}UpperLeg`,
      [`${side}Foot`]: `${side}LowerLeg`,
      [`${side}Toes`]: `${side}Foot`,
      [`${side}ThumbMetacarpal`]: `${side}Hand`,
      [`${side}ThumbProximal`]: `${side}ThumbMetacarpal`,
      [`${side}ThumbDistal`]: `${side}ThumbProximal`
    });
    for (const finger of ["Index", "Middle", "Ring", "Little"]) {
      Object.assign(parents, {
        [`${side}${finger}Proximal`]: `${side}Hand`,
        [`${side}${finger}Intermediate`]: `${side}${finger}Proximal`,
        [`${side}${finger}Distal`]: `${side}${finger}Intermediate`
      });
    }
  }
  return parents;
})();

/**
 * The bone whose rest position, seen from a bone, gives that bone's rest direction, in order of preference (the
 * first one both skeletons have). Bones without an entry (hips, head, eyes, jaw, toes, distal phalanges) have no
 * direction of their own; the feet align their heading only (footHeadingOffset).
 */
const HUMANOID_DIRECTION_CHILDREN: Readonly<Partial<Record<HumanoidBoneName, readonly HumanoidBoneName[]>>> = (() => {
  const children: Partial<Record<HumanoidBoneName, readonly HumanoidBoneName[]>> = {
    spine: ["chest", "upperChest", "neck"],
    chest: ["upperChest", "neck"],
    upperChest: ["neck"],
    neck: ["head"]
  };
  for (const side of ["left", "right"] as const) {
    Object.assign(children, {
      [`${side}Shoulder`]: [`${side}UpperArm`],
      [`${side}UpperArm`]: [`${side}LowerArm`],
      [`${side}LowerArm`]: [`${side}Hand`],
      [`${side}Hand`]: [`${side}MiddleProximal`, `${side}IndexProximal`, `${side}RingProximal`],
      [`${side}UpperLeg`]: [`${side}LowerLeg`],
      [`${side}LowerLeg`]: [`${side}Foot`],
      [`${side}ThumbMetacarpal`]: [`${side}ThumbProximal`],
      [`${side}ThumbProximal`]: [`${side}ThumbDistal`]
    });
    for (const finger of ["Index", "Middle", "Ring", "Little"]) {
      Object.assign(children, {
        [`${side}${finger}Proximal`]: [`${side}${finger}Intermediate`],
        [`${side}${finger}Intermediate`]: [`${side}${finger}Distal`]
      });
    }
  }
  return children;
})();

/** Twist reference across a bone (the palm's knuckle line), aligned about the bone axis after its swing. */
const HUMANOID_TWIST_REFERENCES: Readonly<
  Partial<Record<HumanoidBoneName, readonly [HumanoidBoneName, HumanoidBoneName]>>
> = {
  leftHand: ["leftIndexProximal", "leftLittleProximal"],
  rightHand: ["rightIndexProximal", "rightLittleProximal"]
};

/** Rest positions of humanoid bones in one character frame (any unit; +Y up, the character facing +Z). */
export type HumanoidRestPositions = Partial<Record<HumanoidBoneName, ArrayLike<number>>>;

export type HumanoidRetargetAlignmentOptions = {
  /**
   * Rotation from the source character frame into the target's delta frame. VRM 0.x targets face -Z, and their
   * normalized-humanoid deltas are adapted by a half turn about +Y (see createThreeAnimationClip); pass
   * `targetVrmMetaVersion: "0"` for that, or nothing for targets that face +Z.
   */
  targetVrmMetaVersion?: string;
};

/**
 * Rest-direction alignment of a target rig to a source skeleton. `offsets[bone]` is the character-space rotation
 * taking the target bone's rest frame onto the source bone's: its rest direction (towards its direction child) onto
 * the source's by the shortest arc, then the hands' knuckle line onto the source's about that axis. Standing rests share
 * more than directions: the hips and head are upright and face forward in both, so they keep the identity offset;
 * the feet stand flat on the floor in both, so only their heading (towards the toes, in the floor plane) is aligned
 * and the sole keeps the target's rest pitch and roll (footwear, ankle placement), identity without toes; the
 * clavicles take the source's elevation only, their front-back sweep being where the rig's arm socket is. Any other
 * bone without a direction of its own (toes, distal phalanges, a fingerless hand) keeps its parent's offset, i.e.
 * its rest pose relative to its parent. Applying a source normalized-humanoid delta `d` as
 * `inverse(offset[parent]) * d * offset[bone]` makes every other bone point where the source bone points, with the
 * source's twist about it.
 */
export type HumanoidRetargetAlignment = {
  readonly offsets: Readonly<Partial<Record<HumanoidBoneName, Quat>>>;
  /** Nearest ancestor present in the target, per target bone (absent for the hips or a rootless bone). */
  readonly parents: Readonly<Partial<Record<HumanoidBoneName, HumanoidBoneName>>>;
  /** Source rest positions in the target's delta frame. */
  readonly sourceRestPositions: Readonly<Partial<Record<HumanoidBoneName, Vec3>>>;
  /** Target rest positions the offsets were computed from. */
  readonly targetRestPositions: Readonly<Partial<Record<HumanoidBoneName, Vec3>>>;
};

const VRM0_FRAME: Quat = [0, 1, 0, 0];

/** Bones upright and facing forward in every standing rest: the character frame itself. */
const SHARED_FRAME_BONES: ReadonlySet<HumanoidBoneName> = new Set(["hips", "head"]);

export function createHumanoidRetargetAlignment(
  source: HumanoidRestPositions,
  target: HumanoidRestPositions,
  options: HumanoidRetargetAlignmentOptions = {}
): HumanoidRetargetAlignment {
  const frame = options.targetVrmMetaVersion === "0" ? VRM0_FRAME : null;
  const sourcePositions: Partial<Record<HumanoidBoneName, Vec3>> = {};
  const targetPositions: Partial<Record<HumanoidBoneName, Vec3>> = {};
  for (const bone of VRM_HUMANOID_BONES) {
    const sourcePosition = readRestPosition(source, bone, "source");
    if (sourcePosition) sourcePositions[bone] = frame ? rotateVec3ByQuat(frame, sourcePosition) : sourcePosition;
    const targetPosition = readRestPosition(target, bone, "target");
    if (targetPosition) targetPositions[bone] = targetPosition;
  }
  const offsets: Partial<Record<HumanoidBoneName, Quat>> = {};
  const parents: Partial<Record<HumanoidBoneName, HumanoidBoneName>> = {};
  // VRM_HUMANOID_BONES lists every parent before its children.
  for (const bone of VRM_HUMANOID_BONES) {
    if (!targetPositions[bone]) continue;
    const parent = nearestPresentAncestor(bone, targetPositions);
    if (parent) parents[bone] = parent;
    const inherited = parent ? offsets[parent]! : ([0, 0, 0, 1] as Quat);
    offsets[bone] = SHARED_FRAME_BONES.has(bone)
      ? [0, 0, 0, 1]
      : bone === "leftFoot" || bone === "rightFoot"
        ? footHeadingOffset(bone, sourcePositions, targetPositions)
        : bone === "leftShoulder" || bone === "rightShoulder"
          ? (shoulderElevationOffset(bone, sourcePositions, targetPositions) ?? inherited)
          : (restDirectionOffset(bone, sourcePositions, targetPositions) ?? inherited);
  }
  return { offsets, parents, sourceRestPositions: sourcePositions, targetRestPositions: targetPositions };
}

/**
 * Target rest positions posed by the alignment (every bone in its source rest direction, bone lengths kept): what
 * the target looks like when the source stands in its rest pose. Root (hips) position unchanged.
 */
export function alignedHumanoidRestPositions(
  alignment: HumanoidRetargetAlignment
): Partial<Record<HumanoidBoneName, Vec3>> {
  const target = alignment.targetRestPositions;
  const posed: Partial<Record<HumanoidBoneName, Vec3>> = {};
  for (const bone of VRM_HUMANOID_BONES) {
    const position = target[bone];
    if (!position) continue;
    const parent = alignment.parents[bone];
    if (!parent) {
      posed[bone] = position;
      continue;
    }
    const moved = rotateVec3ByQuat(alignment.offsets[parent]!, subVec3(position, target[parent]!));
    const from = posed[parent]!;
    posed[bone] = [from[0] + moved[0], from[1] + moved[1], from[2] + moved[2]];
  }
  return posed;
}

/**
 * `[inverse(offset[parent]), offset[bone]]` for an aligned target bone: a source normalized-humanoid delta `d` becomes
 * `first * d * second`. Null for a bone the alignment does not cover (absent from the target).
 */
export function humanoidRetargetAlignmentFactors(
  alignment: HumanoidRetargetAlignment,
  humanBone: string
): [Quat, Quat] | null {
  const offset = alignment.offsets[humanBone as HumanoidBoneName];
  if (!offset) return null;
  const parent = alignment.parents[humanBone as HumanoidBoneName];
  const parentOffset = parent ? alignment.offsets[parent] : undefined;
  return [parentOffset ? invertQuat(parentOffset) : [0, 0, 0, 1], offset];
}

function readRestPosition(positions: HumanoidRestPositions, bone: HumanoidBoneName, label: string): Vec3 | undefined {
  const value = positions[bone];
  if (!value) return undefined;
  const position: Vec3 = [Number(value[0]), Number(value[1]), Number(value[2])];
  if (value.length !== 3 || !position.every(Number.isFinite)) {
    throw new Error(`${label} rest position of ${bone} is not a finite 3-vector`);
  }
  return position;
}

function nearestPresentAncestor(
  bone: HumanoidBoneName,
  present: Partial<Record<HumanoidBoneName, Vec3>>
): HumanoidBoneName | undefined {
  for (let parent = HUMANOID_BONE_PARENTS[bone]; parent; parent = HUMANOID_BONE_PARENTS[parent]) {
    if (present[parent]) return parent;
  }
  return undefined;
}

function restDirectionOffset(
  bone: HumanoidBoneName,
  source: Partial<Record<HumanoidBoneName, Vec3>>,
  target: Partial<Record<HumanoidBoneName, Vec3>>
): Quat | undefined {
  const child = HUMANOID_DIRECTION_CHILDREN[bone]?.find((candidate) => source[candidate] && target[candidate]);
  const sourceDirection = child && source[bone] ? unitDirection(source[bone], source[child]!) : undefined;
  const targetDirection = child && target[bone] ? unitDirection(target[bone], target[child]!) : undefined;
  if (!sourceDirection || !targetDirection) return undefined;
  if (dotVec3(sourceDirection, targetDirection) < -0.999) {
    throw new Error(`${bone} rest direction opposes the source's; the humanoid mapping is likely wrong`);
  }
  const swing = quatFromUnitVectors(targetDirection, sourceDirection);
  const reference = HUMANOID_TWIST_REFERENCES[bone];
  if (!reference) return swing;
  const [from, to] = reference;
  if (!source[from] || !source[to] || !target[from] || !target[to]) return swing;
  const sourceAcross = perpendicularUnit(subVec3(source[to], source[from]), sourceDirection);
  const targetAcross = perpendicularUnit(rotateVec3ByQuat(swing, subVec3(target[to], target[from])), sourceDirection);
  if (!sourceAcross || !targetAcross) return swing;
  const twist = Math.atan2(
    dotVec3(crossVec3(targetAcross, sourceAcross), sourceDirection),
    dotVec3(targetAcross, sourceAcross)
  );
  return normalizeQuat(multiplyQuat(quatFromAxisAngle(sourceDirection, twist), swing));
}

/**
 * Rotation about the forward axis taking the target clavicle's elevation (its direction in the frontal plane) onto the
 * source's. Its front-back sweep is rig anatomy, where the mesh's arm socket sits: aiming it like the source's
 * (retracted ~26 deg) would pull the shoulder joint in and back and narrow the shoulders.
 */
function shoulderElevationOffset(
  bone: "leftShoulder" | "rightShoulder",
  source: Partial<Record<HumanoidBoneName, Vec3>>,
  target: Partial<Record<HumanoidBoneName, Vec3>>
): Quat | undefined {
  const arm = bone === "leftShoulder" ? "leftUpperArm" : "rightUpperArm";
  const frontal = (positions: Partial<Record<HumanoidBoneName, Vec3>>) => {
    const from = positions[bone];
    const to = positions[arm];
    return from && to ? perpendicularUnit(subVec3(to, from), [0, 0, 1]) : undefined;
  };
  const sourceFrontal = frontal(source);
  const targetFrontal = frontal(target);
  if (!sourceFrontal || !targetFrontal) return undefined;
  const roll = Math.atan2(
    dotVec3(crossVec3(targetFrontal, sourceFrontal), [0, 0, 1]),
    dotVec3(targetFrontal, sourceFrontal)
  );
  return quatFromAxisAngle([0, 0, 1], roll);
}

/** Rotation about +Y taking the target foot's heading (towards its toes, floor plane) onto the source's. */
function footHeadingOffset(
  bone: "leftFoot" | "rightFoot",
  source: Partial<Record<HumanoidBoneName, Vec3>>,
  target: Partial<Record<HumanoidBoneName, Vec3>>
): Quat {
  const toes = bone === "leftFoot" ? "leftToes" : "rightToes";
  const heading = (positions: Partial<Record<HumanoidBoneName, Vec3>>) => {
    const from = positions[bone];
    const to = positions[toes];
    return from && to ? perpendicularUnit(subVec3(to, from), [0, 1, 0]) : undefined;
  };
  const sourceHeading = heading(source);
  const targetHeading = heading(target);
  if (!sourceHeading || !targetHeading) return [0, 0, 0, 1];
  const yaw = Math.atan2(
    dotVec3(crossVec3(targetHeading, sourceHeading), [0, 1, 0]),
    dotVec3(targetHeading, sourceHeading)
  );
  return quatFromAxisAngle([0, 1, 0], yaw);
}

function unitDirection(from: Vec3, to: Vec3): Vec3 | undefined {
  const direction = subVec3(to, from);
  return lengthVec3(direction) > EPSILON ? normalizeVec3(direction) : undefined;
}

function perpendicularUnit(value: Vec3, axis: Vec3): Vec3 | undefined {
  const perpendicular = subVec3(value, scaleVec3(axis, dotVec3(value, axis)));
  return lengthVec3(perpendicular) > EPSILON ? normalizeVec3(perpendicular) : undefined;
}

export function normalizedHumanoidDeltaFromSourceLocalSample(
  parentWorldRest: Quat,
  sourceLocalSample: Quat,
  sourceLocalRest: Quat
): Quat {
  const parent = cloneNormalizedQuat(parentWorldRest);
  const sample = cloneNormalizedQuat(sourceLocalSample, sourceLocalRest);
  const rest = cloneNormalizedQuat(sourceLocalRest);
  return normalizeQuat(multiplyQuat(multiplyQuat(multiplyQuat(parent, sample), invertQuat(rest)), invertQuat(parent)));
}

export function retargetQuaternionSample(
  sourceRest: Quat,
  targetRest: Quat,
  sourceSample: Quat,
  humanBone?: string,
  sourceBasis?: ArrayLike<number>,
  sourceRestChildDirection?: ArrayLike<number>,
  targetRestChildDirection?: ArrayLike<number>
): Quat {
  void humanBone;
  void sourceRestChildDirection;
  void targetRestChildDirection;
  const srcRest = normalizeQuat(sourceRest);
  const dstRest = normalizeQuat(targetRest);
  const srcSample = normalizeQuat(sourceSample, srcRest);
  let sourceDelta = multiplyQuat(srcSample, invertQuat(srcRest));
  if (sourceBasis) {
    const basis = cloneNormalizedQuat(sourceBasis);
    sourceDelta = multiplyQuat(multiplyQuat(basis, sourceDelta), invertQuat(basis));
  }
  return normalizeQuat(multiplyQuat(sourceDelta, dstRest));
}

export function retargetQuaternionTrackValues(
  values: readonly number[],
  sourceRest: ArrayLike<number> | undefined,
  targetRest: ArrayLike<number>,
  humanBone?: string,
  sourceBasis?: ArrayLike<number> | null,
  sourceRestChildDirection?: ArrayLike<number> | null,
  targetRestChildDirection?: ArrayLike<number> | null
): RetargetedQuaternionTrack {
  if (values.length % 4 !== 0) throw new Error("quaternion values must be a multiple of 4");
  const output: number[] = [];
  const srcRest = sourceRest ? cloneNormalizedQuat(sourceRest) : null;
  const dstRest = cloneNormalizedQuat(targetRest);
  let invalidSamples = 0;
  let previous: Quat = [0, 0, 0, 1];
  for (let i = 0; i < values.length; i += 4) {
    const rawSample: Quat = [values[i] ?? 0, values[i + 1] ?? 0, values[i + 2] ?? 0, values[i + 3] ?? 1];
    if (isMalformedQuaternionSample(rawSample)) invalidSamples += 1;
    const sample = normalizeQuat(rawSample, srcRest ?? undefined);
    let retargeted = srcRest
      ? retargetQuaternionSample(
          srcRest,
          dstRest,
          sample,
          humanBone,
          sourceBasis ?? undefined,
          sourceRestChildDirection ?? undefined,
          targetRestChildDirection ?? undefined
        )
      : sample;
    if (!retargeted.every(Number.isFinite)) {
      invalidSamples += 1;
      retargeted = previous;
    }
    if (i > 0) retargeted = ensureShortestQuat(previous, retargeted);
    output.push(...retargeted);
    previous = retargeted;
  }
  return { values: output, invalidSamples };
}

export function diagnoseRetargetingRestAxes(
  skeleton: Skeleton,
  clip?: AnimationClip,
  options: {
    sourceBasisQuaternion?: (humanBone: string, jointIndex: number) => ArrayLike<number> | null | undefined;
    bones?: readonly HumanoidBoneName[];
  } = {}
): RetargetingRestAxisDiagnostic[] {
  const restModel = localToModelPoseForAuthoring(skeleton, skeleton.restPose);
  const bones = options.bones ?? DIAGNOSTIC_BONES;
  return bones.flatMap((humanBone) => {
    const jointIndex = resolveHumanoidIndex(skeleton, humanBone);
    if (jointIndex < 0) return [];
    const joint = skeleton.joints[jointIndex]!;
    const childBone = DIAGNOSTIC_CHILD_BONES[humanBone];
    const childIndex = childBone ? resolveHumanoidIndex(skeleton, childBone) : -1;
    const targetRestQuaternion = cloneNormalizedQuat(joint.rest.rotation);
    const targetChildDirection = childIndex >= 0 ? modelDirection(restModel, jointIndex, childIndex) : undefined;
    const rotationTrack = clip?.tracks.find(
      (track) =>
        (track.humanBone ?? track.joint) === humanBone && retargetDiagnosticTrackProperty(track.property) === "rotation"
    );
    const isCanonicalNormalizedDelta = rotationTrack?.rotationSpace === "normalized-humanoid-delta";
    const sourceRestQuaternion =
      rotationTrack?.sourceRestQuaternion?.length === 4
        ? cloneNormalizedQuat(rotationTrack.sourceRestQuaternion)
        : isCanonicalNormalizedDelta
          ? cloneNormalizedQuat(targetRestQuaternion)
          : undefined;
    const sourceRestChildDirection =
      rotationTrack?.sourceRestChildDirection?.length === 3
        ? normalizeVec3([
            rotationTrack.sourceRestChildDirection[0]!,
            rotationTrack.sourceRestChildDirection[1]!,
            rotationTrack.sourceRestChildDirection[2]!
          ])
        : undefined;
    const strongestSample = rotationTrack
      ? strongestQuaternionSample(
          rotationTrack.values,
          isCanonicalNormalizedDelta ? [0, 0, 0, 1] : (sourceRestQuaternion ?? targetRestQuaternion)
        )
      : undefined;
    const sourceChildDirection =
      sourceRestChildDirection ??
      (sourceRestQuaternion && targetChildDirection
        ? rotateVec3ByQuat(sourceRestQuaternion, targetChildDirection)
        : undefined);
    const retargeted =
      isCanonicalNormalizedDelta && strongestSample
        ? normalizeQuat(multiplyQuat(strongestSample, targetRestQuaternion))
        : sourceRestQuaternion && strongestSample
          ? retargetQuaternionSample(
              sourceRestQuaternion,
              targetRestQuaternion,
              strongestSample,
              humanBone,
              options.sourceBasisQuaternion?.(humanBone, jointIndex) ?? undefined,
              sourceRestChildDirection,
              targetChildDirection
            )
          : undefined;
    const retargetedChildDirection =
      retargeted && childIndex >= 0
        ? retargetedModelDirection(skeleton, jointIndex, childIndex, retargeted)
        : undefined;
    const hingePlane = classifyHingePlane(humanBone, targetChildDirection, retargetedChildDirection);
    const issue = diagnosticIssue(
      humanBone,
      childBone,
      targetChildDirection,
      sourceRestQuaternion,
      retargetedChildDirection,
      hingePlane
    );
    return [
      {
        humanBone,
        joint: joint.name,
        ...(childIndex >= 0 ? { child: skeleton.joints[childIndex]!.name } : {}),
        targetRestQuaternion,
        ...(targetChildDirection ? { targetChildDirection } : {}),
        ...(sourceRestQuaternion ? { sourceRestQuaternion } : {}),
        ...(sourceChildDirection ? { sourceChildDirection } : {}),
        ...(retargetedChildDirection ? { retargetedChildDirection } : {}),
        hingePlane,
        ...(issue ? { issue } : {})
      }
    ];
  });
}

function isMalformedQuaternionSample(value: Quat): boolean {
  if (!value.every(Number.isFinite)) return true;
  const length = Math.hypot(value[0], value[1], value[2], value[3]);
  return !Number.isFinite(length) || length <= EPSILON;
}

function modelDirection(
  modelPose: ReturnType<typeof localToModelPoseForAuthoring>,
  parent: number,
  child: number
): Vec3 | undefined {
  const parentMatrix = modelPose[parent];
  const childMatrix = modelPose[child];
  if (!parentMatrix || !childMatrix) return undefined;
  const direction = subVec3(
    [childMatrix[12] ?? 0, childMatrix[13] ?? 0, childMatrix[14] ?? 0],
    [parentMatrix[12] ?? 0, parentMatrix[13] ?? 0, parentMatrix[14] ?? 0]
  );
  return lengthVec3(direction) > EPSILON ? normalizeVec3(direction) : undefined;
}

function strongestQuaternionSample(values: ArrayLike<number>, fallback: Quat): Quat | undefined {
  if (values.length < 4) return undefined;
  const rest = cloneNormalizedQuat(fallback);
  const inverseRest = invertQuat(rest);
  let strongest = cloneNormalizedQuat(values, rest);
  let strongestAngle = -1;
  for (let offset = 0; offset + 3 < values.length; offset += 4) {
    const sample = normalizeQuat(
      [values[offset] ?? 0, values[offset + 1] ?? 0, values[offset + 2] ?? 0, values[offset + 3] ?? 1],
      rest
    );
    const delta = multiplyQuat(inverseRest, sample);
    const angle = 2 * Math.acos(Math.min(1, Math.abs(delta[3])));
    if (angle > strongestAngle) {
      strongest = sample;
      strongestAngle = angle;
    }
  }
  return strongest;
}

function retargetedModelDirection(
  skeleton: Skeleton,
  jointIndex: number,
  childIndex: number,
  rotation: Quat
): Vec3 | undefined {
  const pose = skeleton.restPose.map((transform, index) =>
    index === jointIndex ? { ...transform, rotation } : transform
  );
  return modelDirection(localToModelPoseForAuthoring(skeleton, pose), jointIndex, childIndex);
}

/** Offline retarget diagnostics only. Runtime hierarchy propagation is WASM-owned. */
function localToModelPoseForAuthoring(skeleton: Skeleton, pose: Skeleton["restPose"]) {
  const out: ReturnType<typeof composeMat4>[] = [];
  for (let index = 0; index < pose.length; index += 1) {
    const local = pose[index]!;
    const matrix = composeMat4(local);
    const parent = skeleton.joints[index]!.parentIndex;
    out[index] = parent < 0 ? matrix : multiplyMat4(out[parent]!, matrix);
  }
  return out;
}

function classifyHingePlane(
  humanBone: HumanoidBoneName,
  restDirection: Vec3 | undefined,
  movedDirection: Vec3 | undefined
): RetargetingHingePlane {
  if (!restDirection) return "unsupported";
  if (!movedDirection) return isHingeBone(humanBone) ? "unsupported" : "ambiguous";
  const delta = subVec3(movedDirection, restDirection);
  const length = lengthVec3(delta);
  if (length <= 1e-4) return "ambiguous";
  const normalized = normalizeVec3(delta);
  const lateral = Math.abs(normalized[0]);
  const vertical = Math.abs(normalized[1]);
  const sagittal = Math.abs(normalized[2]);
  if (sagittal >= lateral * 1.35 && sagittal >= vertical * 1.35) return "sagittal";
  if (lateral >= sagittal * 1.35 && lateral >= vertical * 1.35) return "lateral";
  if (vertical >= sagittal * 1.35 && vertical >= lateral * 1.35) return "vertical";
  return "ambiguous";
}

function diagnosticIssue(
  humanBone: HumanoidBoneName,
  childBone: HumanoidBoneName | undefined,
  targetChildDirection: Vec3 | undefined,
  sourceRest: Quat | undefined,
  movedDirection: Vec3 | undefined,
  hingePlane: RetargetingHingePlane
): string | undefined {
  if (!childBone || !targetChildDirection) return "missing child direction; hinge plane is unsupported";
  if (!sourceRest) return "missing source rest quaternion; cannot prove source-to-target retargeting";
  if (isHingeBone(humanBone) && !movedDirection)
    return "missing representative rotation samples; hinge plane is unsupported";
  if (isHingeBone(humanBone) && hingePlane !== "sagittal")
    return `expected sagittal hinge motion but found ${hingePlane}`;
  if (hingePlane === "ambiguous") return "representative motion is too small or mixed to identify a hinge plane";
  return undefined;
}

function isHingeBone(humanBone: HumanoidBoneName): boolean {
  return (
    humanBone === "leftLowerLeg" ||
    humanBone === "rightLowerLeg" ||
    humanBone === "leftLowerArm" ||
    humanBone === "rightLowerArm"
  );
}

function retargetDiagnosticTrackProperty(property: string): "rotation" | "translation" | "scale" | null {
  if (property === "quaternion" || property === "rotation") return "rotation";
  if (property === "position" || property === "translation") return "translation";
  if (property === "scale") return "scale";
  return null;
}
