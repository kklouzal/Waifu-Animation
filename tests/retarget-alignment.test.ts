import type { AnimationClip, Quat, Vec3 } from "./test-api.js";
import {
  HUMANOID_BONE_PARENTS,
  Object3D,
  Vector3,
  alignedHumanoidRestPositions,
  assert,
  createHumanoidRetargetAlignment,
  createThreeAnimationClip,
  multiplyQuat,
  quatFromAxisAngle,
  rotateVec3ByQuat,
  toFloat32Array
} from "./test-api.js";
import { sampleThreeClipOnce } from "./test-helpers.js";

type Bone = keyof typeof HUMANOID_BONE_PARENTS | "hips";

/** A T-pose source: arms level along +-X, palms down, legs slightly apart, feet forward. */
function tPoseSource(): Record<string, Vec3> {
  const positions: Record<string, Vec3> = {
    hips: [0, 1, 0],
    spine: [0, 1.1, 0.01],
    chest: [0, 1.25, 0],
    upperChest: [0, 1.4, -0.02],
    neck: [0, 1.55, -0.04],
    head: [0, 1.65, -0.02]
  };
  for (const [side, s] of [
    ["left", 1],
    ["right", -1]
  ] as const) {
    Object.assign(positions, {
      [`${side}Shoulder`]: [0.04 * s, 1.52, -0.03],
      [`${side}UpperArm`]: [0.18 * s, 1.5, -0.08],
      [`${side}LowerArm`]: [0.46 * s, 1.5, -0.08],
      [`${side}Hand`]: [0.72 * s, 1.5, -0.08],
      [`${side}IndexProximal`]: [0.81 * s, 1.5, -0.05],
      [`${side}MiddleProximal`]: [0.82 * s, 1.5, -0.08],
      [`${side}LittleProximal`]: [0.8 * s, 1.5, -0.12],
      [`${side}IndexIntermediate`]: [0.86 * s, 1.5, -0.05],
      [`${side}ThumbMetacarpal`]: [0.74 * s, 1.49, -0.04],
      [`${side}ThumbProximal`]: [0.77 * s, 1.48, -0.01],
      [`${side}UpperLeg`]: [0.09 * s, 0.95, 0],
      [`${side}LowerLeg`]: [0.13 * s, 0.53, -0.01],
      [`${side}Foot`]: [0.16 * s, 0.13, -0.05],
      [`${side}Toes`]: [0.16 * s, 0.03, 0.1]
    });
  }
  return positions;
}

/**
 * An A-pose target of other proportions and scale: clavicles drooping, arms 40 deg down, palms facing forward (hand
 * rolled a quarter turn), legs together, no upperChest, fingerless right hand.
 */
function aPoseTarget(): Record<string, Vec3> {
  const positions: Record<string, Vec3> = {
    hips: [0, 0.5, 0],
    spine: [0, 0.56, 0],
    chest: [0, 0.65, 0],
    neck: [0, 0.78, 0],
    head: [0, 0.83, 0.01]
  };
  const down = (40 * Math.PI) / 180;
  for (const [side, s] of [
    ["left", 1],
    ["right", -1]
  ] as const) {
    const shoulder: Vec3 = [0.02 * s, 0.75, 0];
    const upperArm: Vec3 = [0.08 * s, 0.73, 0];
    const along = (length: number, from: Vec3): Vec3 => [
      from[0] + s * length * Math.cos(down),
      from[1] - length * Math.sin(down),
      from[2]
    ];
    const lowerArm = along(0.13, upperArm);
    const hand = along(0.12, lowerArm);
    Object.assign(positions, {
      [`${side}Shoulder`]: shoulder,
      [`${side}UpperArm`]: upperArm,
      [`${side}LowerArm`]: lowerArm,
      [`${side}Hand`]: hand,
      [`${side}UpperLeg`]: [0.05 * s, 0.48, 0],
      [`${side}LowerLeg`]: [0.05 * s, 0.27, 0.005],
      [`${side}Foot`]: [0.05 * s, 0.06, 0],
      [`${side}Toes`]: [0.05 * s, 0.01, 0.07]
    });
    if (side === "left") {
      // Palm forward: the knuckle line runs down-out-to-up instead of front-to-back.
      const knuckles = along(0.045, hand);
      Object.assign(positions, {
        leftMiddleProximal: knuckles,
        leftIndexProximal: [knuckles[0], knuckles[1] + 0.012, knuckles[2]],
        leftLittleProximal: [knuckles[0], knuckles[1] - 0.012, knuckles[2]],
        leftIndexIntermediate: [
          knuckles[0] + 0.02 * Math.cos(down),
          knuckles[1] + 0.012 - 0.02 * Math.sin(down),
          knuckles[2]
        ],
        leftThumbMetacarpal: [hand[0] + 0.005, hand[1] - 0.005, hand[2] + 0.015],
        leftThumbProximal: [hand[0] + 0.02, hand[1] - 0.02, hand[2] + 0.025]
      });
    }
  }
  return positions;
}

const ARBITRARY_DELTAS: Record<string, Quat> = {
  spine: quatFromAxisAngle([1, 0, 0.2], 0.2),
  chest: quatFromAxisAngle([0, 1, 0], 0.15),
  upperChest: quatFromAxisAngle([0.3, 0, 1], 0.25),
  neck: quatFromAxisAngle([1, 0.2, 0], -0.3),
  head: quatFromAxisAngle([0, 1, 0], 0.4),
  leftShoulder: quatFromAxisAngle([0, 0, 1], 0.2),
  leftUpperArm: quatFromAxisAngle([0.2, 0.5, -1], 1.1),
  leftLowerArm: quatFromAxisAngle([0, 1, 0], 1.3),
  leftHand: quatFromAxisAngle([1, 0.4, 0.2], 0.6),
  leftIndexProximal: quatFromAxisAngle([0, 0, 1], -0.7),
  leftThumbMetacarpal: quatFromAxisAngle([0.3, 1, 0], 0.5),
  rightShoulder: quatFromAxisAngle([0, 1, 0.3], -0.25),
  rightUpperArm: quatFromAxisAngle([0, 0, 1], -1.2),
  rightLowerArm: quatFromAxisAngle([0, 1, 0], -0.9),
  rightHand: quatFromAxisAngle([1, 0, 0], 0.5),
  leftUpperLeg: quatFromAxisAngle([1, 0, 0.1], -0.8),
  leftLowerLeg: quatFromAxisAngle([1, 0, 0], 1.2),
  leftFoot: quatFromAxisAngle([1, 0.3, 0], -0.4),
  rightUpperLeg: quatFromAxisAngle([0, 0.2, 1], -0.3),
  rightLowerLeg: quatFromAxisAngle([1, 0, 0], 0.4),
  rightFoot: quatFromAxisAngle([0, 1, 0], 0.3)
};

/** Source bone positions posed by world-aligned normalized deltas: world delta = parent world delta * delta. */
function poseSource(rest: Record<string, Vec3>, deltas: Record<string, Quat>): Record<string, Vec3> {
  const world: Record<string, Quat> = {};
  const posed: Record<string, Vec3> = {};
  for (const bone of Object.keys(HUMANOID_ORDER)) {
    if (!rest[bone]) continue;
    const parent = sourceParent(bone, rest);
    const parentWorld = parent ? world[parent]! : ([0, 0, 0, 1] as Quat);
    world[bone] = multiplyQuat(parentWorld, deltas[bone] ?? [0, 0, 0, 1]);
    if (!parent) {
      posed[bone] = rest[bone]!;
      continue;
    }
    const offset = rotateVec3ByQuat(parentWorld, sub(rest[bone], rest[parent]!));
    posed[bone] = add(posed[parent]!, offset);
  }
  return posed;
}

const HUMANOID_ORDER: Record<string, true> = Object.fromEntries(
  ["hips", ...Object.keys(HUMANOID_BONE_PARENTS)].map((bone) => [bone, true])
);

function sourceParent(bone: string, present: Record<string, unknown>): string | undefined {
  for (let parent = HUMANOID_BONE_PARENTS[bone as Bone]; parent; parent = HUMANOID_BONE_PARENTS[parent]) {
    if (present[parent]) return parent;
  }
  return undefined;
}

type TargetRig = {
  root: Object3D;
  bones: Map<string, Object3D>;
  restLocal: Map<string, Quat>;
  parentWorld: Map<string, Quat>;
};

/**
 * Builds a three hierarchy at the given rest positions. `restRotation(bone)` gives each bone's rest world rotation (a
 * raw rig's bone-axis convention); identity everywhere is a normalized rig. `frame` turns the whole rig (VRM 0.x).
 */
function buildTarget(positions: Record<string, Vec3>, restRotation: (bone: string) => Quat): TargetRig {
  const root = new Object3D();
  const bones = new Map<string, Object3D>();
  const restLocal = new Map<string, Quat>();
  const parentWorld = new Map<string, Quat>();
  const worldRotation = new Map<string, Quat>();
  for (const bone of Object.keys(HUMANOID_ORDER)) {
    if (!positions[bone]) continue;
    const parent = sourceParent(bone, positions);
    const node = new Object3D();
    node.name = bone;
    const parentRotation = parent ? worldRotation.get(parent)! : ([0, 0, 0, 1] as Quat);
    const world = restRotation(bone);
    const local = multiplyQuat(invert(parentRotation), world);
    const offset = parent ? sub(positions[bone], positions[parent]!) : positions[bone];
    node.position.fromArray(rotateVec3ByQuat(invert(parentRotation), offset));
    node.quaternion.fromArray(local);
    (parent ? bones.get(parent)! : root).add(node);
    bones.set(bone, node);
    restLocal.set(bone, local);
    parentWorld.set(bone, parentRotation);
    worldRotation.set(bone, world);
  }
  root.updateMatrixWorld(true);
  return { root, bones, restLocal, parentWorld };
}

function deltaClip(deltas: Record<string, Quat>): AnimationClip {
  return {
    id: "aligned-pose",
    duration: 1,
    tracks: Object.entries(deltas).map(([humanBone, delta]) => ({
      humanBone,
      property: "quaternion",
      rotationSpace: "normalized-humanoid-delta" as const,
      times: toFloat32Array([0, 1]),
      values: toFloat32Array([...delta, ...delta])
    }))
  };
}

function worldPosition(rig: TargetRig, bone: string): Vec3 {
  return rig.bones.get(bone)!.getWorldPosition(new Vector3()).toArray();
}

function angleDegrees(a: Vec3, b: Vec3): number {
  const dot = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b));
  return (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const invert = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

/** Bone pairs whose direction the alignment must reproduce: [bone, child in the target, child in the source]. */
const DIRECTION_PAIRS: readonly [string, string, string][] = [
  ["spine", "chest", "chest"],
  ["chest", "neck", "upperChest"],
  ["neck", "head", "head"],
  ["leftUpperArm", "leftLowerArm", "leftLowerArm"],
  ["leftLowerArm", "leftHand", "leftHand"],
  ["leftHand", "leftMiddleProximal", "leftMiddleProximal"],
  ["leftThumbMetacarpal", "leftThumbProximal", "leftThumbProximal"],
  ["leftIndexProximal", "leftIndexIntermediate", "leftIndexIntermediate"],
  ["rightUpperArm", "rightLowerArm", "rightLowerArm"],
  ["rightLowerArm", "rightHand", "rightHand"],
  ["leftUpperLeg", "leftLowerLeg", "leftLowerLeg"],
  ["leftLowerLeg", "leftFoot", "leftFoot"],
  ["rightUpperLeg", "rightLowerLeg", "rightLowerLeg"],
  ["rightLowerLeg", "rightFoot", "rightFoot"]
];

function directionErrors(
  rig: TargetRig,
  sourcePosed: Record<string, Vec3>,
  frame: Quat = [0, 0, 0, 1]
): Map<string, number> {
  const errors = new Map<string, number>();
  for (const [bone, targetChild, sourceChild] of DIRECTION_PAIRS) {
    if (!rig.bones.has(bone)) continue;
    // Without upperChest the target chest spans the source chest and upperChest: compare the posed upperChest bone,
    // whose rotation the chest now carries.
    const sourceFrom = bone === "chest" && targetChild === "neck" ? "upperChest" : bone;
    const sourceTo = bone === "chest" && targetChild === "neck" ? "neck" : sourceChild;
    const source = rotateVec3ByQuat(frame, sub(sourcePosed[sourceTo]!, sourcePosed[sourceFrom]!));
    errors.set(bone, angleDegrees(sub(worldPosition(rig, targetChild), worldPosition(rig, bone)), source));
  }
  return errors;
}

function playOnTarget(
  rig: TargetRig,
  clip: AnimationClip,
  alignment: ReturnType<typeof createHumanoidRetargetAlignment> | undefined,
  targetVrmMetaVersion?: string
): void {
  const threeClip = createThreeAnimationClip(clip, {
    resolveBone: (humanBone) => rig.bones.get(humanBone) ?? null,
    targetRestQuaternion: (humanBone) => rig.restLocal.get(humanBone) ?? null,
    targetParentRestWorldQuaternion: (humanBone) => rig.parentWorld.get(humanBone) ?? null,
    ...(targetVrmMetaVersion ? { targetVrmMetaVersion } : {}),
    ...(alignment ? { retargetAlignment: alignment } : {})
  });
  sampleThreeClipOnce(rig.root, threeClip, 0.5);
}

export function runRetargetAlignmentTests(): void {
  const source = tPoseSource();
  const target = aPoseTarget();
  const sourcePosed = poseSource(source, ARBITRARY_DELTAS);
  const clip = deltaClip(ARBITRARY_DELTAS);
  const alignment = createHumanoidRetargetAlignment(source, target);

  // Normalized rig (identity rest rotations): every bone points where the source bone points.
  const normalized = buildTarget(target, () => [0, 0, 0, 1]);
  playOnTarget(normalized, clip, alignment);
  for (const [bone, error] of directionErrors(normalized, sourcePosed)) {
    assert.ok(error < 1e-3, `aligned ${bone} points where the source bone points (error ${error.toFixed(4)} deg)`);
  }
  // The rest-relative retarget (no alignment) keeps the A-pose offsets: the test sees the difference.
  const restRelative = buildTarget(target, () => [0, 0, 0, 1]);
  playOnTarget(restRelative, clip, undefined);
  const restRelativeErrors = directionErrors(restRelative, sourcePosed);
  assert.ok(
    restRelativeErrors.get("leftUpperArm")! > 30,
    "the rest-relative A-pose upper arm is off by its rest angle"
  );
  assert.ok(restRelativeErrors.get("leftLowerArm")! > 30, "the rest-relative A-pose forearm is off by its rest angle");

  // The palm's knuckle line (across the hand axis) follows the source's: its twist, not the target's rest roll.
  const handAxis = sub(sourcePosed.leftMiddleProximal!, sourcePosed.leftHand!);
  const across = (line: Vec3): Vec3 => {
    const axis = rotateVec3ByQuat([0, 0, 0, 1], handAxis);
    const length = Math.hypot(...axis);
    const along = (line[0] * axis[0] + line[1] * axis[1] + line[2] * axis[2]) / (length * length);
    return sub(line, [axis[0] * along, axis[1] * along, axis[2] * along]);
  };
  const sourceKnuckles = across(sub(sourcePosed.leftLittleProximal!, sourcePosed.leftIndexProximal!));
  const targetKnuckles = across(
    sub(worldPosition(normalized, "leftLittleProximal"), worldPosition(normalized, "leftIndexProximal"))
  );
  assert.ok(angleDegrees(targetKnuckles, sourceKnuckles) < 1e-3, "the aligned palm faces like the source palm");
  const restRelativeKnuckles = across(
    sub(worldPosition(restRelative, "leftLittleProximal"), worldPosition(restRelative, "leftIndexProximal"))
  );
  assert.ok(angleDegrees(restRelativeKnuckles, sourceKnuckles) > 45, "the rest-relative palm keeps its rest roll");

  // Raw rigs with arbitrary bone-axis conventions get the same directions (rest rotations conjugated away).
  const raw = buildTarget(target, (bone) =>
    quatFromAxisAngle([Math.sin(bone.length), 1, Math.cos(bone.length * 3)], (bone.length % 7) * 0.4)
  );
  playOnTarget(raw, clip, alignment);
  for (const [bone, error] of directionErrors(raw, sourcePosed)) {
    assert.ok(error < 1e-3, `raw-rig ${bone} points where the source bone points (error ${error.toFixed(4)} deg)`);
  }

  // VRM 0.x targets face -Z; the alignment takes the source into that frame like the delta adaptation does.
  const halfTurn: Quat = [0, 1, 0, 0];
  const turned = Object.fromEntries(Object.entries(target).map(([bone, p]) => [bone, rotateVec3ByQuat(halfTurn, p)]));
  const vrm0 = buildTarget(turned, () => [0, 0, 0, 1]);
  playOnTarget(vrm0, clip, createHumanoidRetargetAlignment(source, turned, { targetVrmMetaVersion: "0" }), "0");
  for (const [bone, error] of directionErrors(vrm0, sourcePosed, halfTurn)) {
    assert.ok(
      error < 1e-3,
      `VRM 0.x ${bone} points where the turned source bone points (error ${error.toFixed(4)} deg)`
    );
  }

  // Bones without a direction of their own keep their parent's offset; the hips stay in the shared character frame.
  assert.deepEqual(alignment.offsets.hips, [0, 0, 0, 1], "the hips offset is identity");
  assert.deepEqual(alignment.offsets.head, [0, 0, 0, 1], "the head keeps the shared upright, forward-facing frame");
  // The clavicles take the source's elevation (A-pose rigs drop theirs) and keep their own front-back sweep.
  const clavicle = (positions: Record<string, Vec3 | undefined>) =>
    sub(positions.leftUpperArm!, positions.leftShoulder!);
  const alignedClavicle = clavicle(alignedHumanoidRestPositions(alignment));
  const elevation = (v: Vec3) => Math.atan2(v[1], Math.abs(v[0]));
  assert.ok(
    Math.abs(elevation(alignedClavicle) - elevation(clavicle(source))) < 1e-9,
    "the aligned clavicle rises like the source's"
  );
  assert.ok(
    Math.abs(alignedClavicle[2] - clavicle(target)[2]) < 1e-9,
    "the aligned clavicle keeps the target's front-back sweep (the arm socket stays where the mesh has it)"
  );
  assert.deepEqual(
    alignment.offsets.leftToes,
    alignment.offsets.leftFoot,
    "the toes keep their rest relative to the foot"
  );
  // The feet take the source's heading in the floor plane and keep their own sole pitch and roll.
  const footOffset = alignment.offsets.leftFoot!;
  assert.ok(
    Math.abs(footOffset[0]) < 1e-12 && Math.abs(footOffset[2]) < 1e-12,
    "the foot offset is a pure turn about +Y"
  );
  const heading = (positions: Record<string, Vec3 | undefined>) => {
    const toes = sub(positions.leftToes!, positions.leftFoot!);
    return Math.atan2(toes[0], toes[2]);
  };
  assert.ok(
    Math.abs(heading(alignedHumanoidRestPositions(alignment)) - heading(source)) < 1e-9,
    "the aligned rest foot heads where the source foot heads"
  );
  const pitch = (positions: Record<string, Vec3 | undefined>) => {
    const toes = sub(positions.leftToes!, positions.leftFoot!);
    return Math.atan2(-toes[1], Math.hypot(toes[0], toes[2]));
  };
  const alignedRestPositions = alignedHumanoidRestPositions(alignment);
  const alignedFootPitch = Math.atan2(
    -(alignedRestPositions.leftToes![1] - alignedRestPositions.leftFoot![1]),
    Math.hypot(
      alignedRestPositions.leftToes![0] - alignedRestPositions.leftFoot![0],
      alignedRestPositions.leftToes![2] - alignedRestPositions.leftFoot![2]
    )
  );
  assert.ok(Math.abs(alignedFootPitch - pitch(target)) < 1e-9, "the aligned rest foot keeps the target's sole pitch");
  const toeless = Object.fromEntries(Object.entries(target).filter(([bone]) => !bone.endsWith("Toes")));
  assert.deepEqual(
    createHumanoidRetargetAlignment(source, toeless).offsets.leftFoot,
    [0, 0, 0, 1],
    "a toeless foot keeps its rest frame"
  );
  assert.deepEqual(
    alignment.offsets.rightHand,
    alignment.offsets.rightLowerArm,
    "a fingerless hand follows its forearm"
  );
  assert.equal(alignment.parents.neck, "chest", "without upperChest the neck hangs from the chest");
  assert.equal(alignment.offsets.upperChest, undefined, "bones the target lacks get no offset");

  // The aligned rest pose of the target takes the source's rest directions, bone lengths kept.
  const alignedRest = alignedHumanoidRestPositions(alignment);
  const restDirection = (positions: Record<string, Vec3 | undefined>, from: string, to: string) =>
    sub(positions[to]!, positions[from]!);
  assert.ok(
    angleDegrees(
      restDirection(alignedRest, "leftUpperArm", "leftLowerArm"),
      restDirection(source, "leftUpperArm", "leftLowerArm")
    ) < 1e-3,
    "the aligned rest arm is level like the source's"
  );
  assert.ok(
    Math.abs(
      Math.hypot(...restDirection(alignedRest, "leftLowerLeg", "leftFoot")) -
        Math.hypot(...restDirection(target, "leftLowerLeg", "leftFoot"))
    ) < 1e-9,
    "the aligned rest keeps the target's bone lengths"
  );

  // A rig without shoulders keeps the source shoulder motion: it folds onto the upper arm.
  const shoulderless = Object.fromEntries(Object.entries(target).filter(([bone]) => !bone.endsWith("Shoulder")));
  const shoulderlessRig = buildTarget(shoulderless, () => [0, 0, 0, 1]);
  playOnTarget(shoulderlessRig, clip, createHumanoidRetargetAlignment(source, shoulderless));
  const shoulderlessErrors = directionErrors(shoulderlessRig, sourcePosed);
  for (const bone of ["leftUpperArm", "leftLowerArm", "rightUpperArm"]) {
    assert.ok(shoulderlessErrors.get(bone)! < 1e-3, `without shoulders the ${bone} still points like the source's`);
  }

  // A target bone pointing against the source's is a mapping error, not a pose to align.
  assert.throws(
    () =>
      createHumanoidRetargetAlignment(source, {
        ...target,
        // The forearm pointing back at the body (left/right sides swapped in the mapping).
        leftHand: [target.leftLowerArm![0] - 0.1, target.leftLowerArm![1], target.leftLowerArm![2]]
      }),
    /opposes the source/
  );
  assert.throws(() => createHumanoidRetargetAlignment({ hips: [0, Number.NaN, 0] }, target), /not a finite 3-vector/);
}
