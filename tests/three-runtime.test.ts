import type { AnimationClip, AnimationManifestEntry } from "./test-api.js";
import {
  AnimationMixer,
  LoopOnce,
  Object3D,
  Quaternion,
  Vector3,
  WAIFU_ANIMATION_BINARY_FORMAT,
  adaptNormalizedHumanoidRotationValuesForTargetVrmMetaVersion,
  applyThreeStationarySupportResult,
  applyThreeTwoBoneIk,
  assert,
  calculateThreeBaseLoopSeamWindow,
  calculateThreeBaseLoopTransitionWeights,
  calculateThreeOverlayFade,
  calculateThreeRuntimeInfluence,
  calculateThreeRuntimeStartTime,
  buildPackedRuntimeAnimation,
  createThreeAnimationClip,
  createThreeRuntimeClipsForEntry,
  inspectClipAsset,
  isResidualRootCarrier,
  multiplyQuat,
  normalizedHumanoidDeltaFromSourceLocalSample,
  prepareThreeRuntimeAction,
  quatFromAxisAngle,
  readActiveThreeRuntimeClipSnapshots,
  readThreeRuntimeClipSnapshot,
  toFloat32Array,
  validateClip
} from "./test-api.js";
import {
  makeRuntimeActionStub,
  makeRuntimeClipDiagnosticStub,
  nodClip,
  quaternionNearlyEqual,
  sampleThreeClipOnce,
  vectorNearlyEqual
} from "./test-helpers.js";

export async function runThreeRuntimeTests(): Promise<void> {
  runRawRigParentRestConjugationTest();
  runFloat32PlaybackWindowDurationTest();
  const headBone = new Object3D();
  headBone.name = "normalizedHead";
  const threeClip = createThreeAnimationClip(nodClip, {
    resolveBone: (humanBone) => (humanBone === "head" ? headBone : null)
  });
  assert.equal(threeClip.name, "nod");
  assert.equal(threeClip.tracks.length, 1);
  assert.equal(threeClip.tracks[0]!.name, `${headBone.uuid}.quaternion`);
  const nonFiniteDurationClip = createThreeAnimationClip(
    { ...nodClip, id: "non-finite-duration", duration: Number.NaN },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? headBone : null)
    }
  );
  assert.equal(
    Number.isFinite(nonFiniteDurationClip.duration),
    true,
    "Three clip creation should not emit non-finite durations"
  );
  const staticThreeRoot = new Object3D();
  const staticThreeBone = new Object3D();
  staticThreeBone.name = "staticHead";
  staticThreeRoot.add(staticThreeBone);
  const staticThreeRotation = quatFromAxisAngle([0, 1, 0], Math.PI / 4);
  const staticThreeClip = createThreeAnimationClip(
    {
      id: "static-one-key-three",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          times: toFloat32Array([0]),
          values: toFloat32Array(staticThreeRotation)
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? staticThreeBone : null)
    }
  );
  assert.equal(staticThreeClip.tracks.length, 1, "Three binding should preserve valid single-key static pose tracks");
  assert.deepEqual(
    Array.from(staticThreeClip.tracks[0]!.times),
    [0, 1],
    "single-key Three tracks should be held across the runtime clip window"
  );
  sampleThreeClipOnce(staticThreeRoot, staticThreeClip, 0.5);
  assert.ok(
    quaternionNearlyEqual(staticThreeBone.quaternion.toArray(), staticThreeRotation, 1e-5),
    "single-key Three tracks should sample as static local rotations through AnimationMixer"
  );

  const canonicalVrm0SourceValues = [0.1, 0.2, 0.3, 0.9273618495, -0.4, 0.5, -0.1, 0.7615773106];
  const pixivOfficialVrm0Rule = canonicalVrm0SourceValues.map((value, index) => (index % 2 === 0 ? -value : value));
  assert.deepEqual(
    adaptNormalizedHumanoidRotationValuesForTargetVrmMetaVersion(canonicalVrm0SourceValues, "0"),
    pixivOfficialVrm0Rule,
    "VRM0 target normalized-humanoid rotations must match Pixiv's official quaternion X/Z sign adaptation"
  );
  assert.deepEqual(
    adaptNormalizedHumanoidRotationValuesForTargetVrmMetaVersion(canonicalVrm0SourceValues, "1"),
    canonicalVrm0SourceValues,
    "VRM1 target normalized-humanoid rotations must not receive the VRM0 sign adaptation"
  );
  const canonicalVrm0Bone = new Object3D();
  const canonicalVrm0Clip = createThreeAnimationClip(
    {
      id: "canonical-vrm0-target-adaptation",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          rotationSpace: "normalized-humanoid-delta",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array(canonicalVrm0SourceValues)
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? canonicalVrm0Bone : null),
      targetVrmMetaVersion: "0"
    }
  );
  const canonicalVrm0ActualValues = Array.from(canonicalVrm0Clip.tracks[0]!.values);
  assert.ok(
    canonicalVrm0ActualValues.every((value, index) => Math.abs(value - pixivOfficialVrm0Rule[index]!) < 1e-6),
    "Three binding should adapt canonical normalized-delta tracks for VRM0 targets without rebaking assets"
  );
  // A three-bone spine (no upperChest) keeps the source's upper-spine bend: the upperChest delta composes onto chest.
  const spineChest = quatFromAxisAngle([1, 0, 0], 0.2);
  const spineUpperChest = [quatFromAxisAngle([0, 0, 1], 0.1), quatFromAxisAngle([0, 0, 1], 0.4)];
  const spineFoldBones = new Map(["spine", "chest", "neck"].map((name) => [name, new Object3D()]));
  const spineFoldClip = (resolve: (humanBone: string) => Object3D | null) =>
    createThreeAnimationClip(
      {
        id: "missing-upper-chest",
        duration: 1,
        tracks: [
          {
            humanBone: "chest",
            property: "quaternion",
            rotationSpace: "normalized-humanoid-delta",
            times: toFloat32Array([0, 1]),
            values: toFloat32Array([...spineChest, ...spineChest])
          },
          {
            humanBone: "upperChest",
            property: "quaternion",
            rotationSpace: "normalized-humanoid-delta",
            times: toFloat32Array([0, 0.5]),
            values: toFloat32Array([...spineUpperChest[0]!, ...spineUpperChest[1]!])
          }
        ]
      },
      { resolveBone: resolve }
    );
  const foldedSpine = spineFoldClip((humanBone) => spineFoldBones.get(humanBone) ?? null);
  assert.equal(foldedSpine.tracks.length, 1, "a missing upperChest leaves one chest track");
  assert.deepEqual(
    Array.from(foldedSpine.tracks[0]!.times),
    [0, 0.5, 1],
    "the folded chest keys at both tracks' key times"
  );
  const foldedValues = Array.from(foldedSpine.tracks[0]!.values);
  assert.ok(
    quaternionNearlyEqual(foldedValues.slice(0, 4), multiplyQuat(spineChest, spineUpperChest[0]!), 1e-6),
    "chest takes chest * upperChest"
  );
  assert.ok(
    quaternionNearlyEqual(foldedValues.slice(8, 12), multiplyQuat(spineChest, spineUpperChest[1]!), 1e-6),
    "upperChest holds its last key after its track ends"
  );
  const withUpperChest = new Map([...spineFoldBones, ["upperChest", new Object3D()]]);
  assert.equal(
    spineFoldClip((humanBone) => withUpperChest.get(humanBone) ?? null).tracks.length,
    2,
    "rigs with an upperChest keep both tracks"
  );

  const targetRestNormalizedDelta = quatFromAxisAngle([1, 0, 0], Math.PI / 2);
  const targetRestNormalizedDeltaBone = new Object3D();
  targetRestNormalizedDeltaBone.name = "targetRestNormalizedDeltaHead";
  targetRestNormalizedDeltaBone.quaternion.fromArray(targetRestNormalizedDelta);
  const targetRestNormalizedDeltaClip = createThreeAnimationClip(
    {
      id: "normalized-delta-target-rest",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          rotationSpace: "normalized-humanoid-delta",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([0, 0, 0, 1, 0, 0, 0, 1])
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? targetRestNormalizedDeltaBone : null)
    }
  );
  assert.ok(
    quaternionNearlyEqual(
      Array.from(targetRestNormalizedDeltaClip.tracks[0]!.values).slice(0, 4),
      targetRestNormalizedDelta,
      1e-5
    ),
    "Three binding should apply normalized humanoid deltas on top of the resolved target rest when no explicit rest callback is supplied"
  );
  const explicitRestNormalizedDeltaClip = createThreeAnimationClip(
    {
      id: "normalized-delta-explicit-target-rest",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          rotationSpace: "normalized-humanoid-delta",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([0, 0, 0, 1, 0, 0, 0, 1])
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? targetRestNormalizedDeltaBone : null),
      targetRestQuaternion: () => [0, 0, 0, 1]
    }
  );
  assert.ok(
    quaternionNearlyEqual(
      Array.from(explicitRestNormalizedDeltaClip.tracks[0]!.values).slice(0, 4),
      [0, 0, 0, 1],
      1e-5
    ),
    "explicit target rest should override live bone pose for normalized humanoid delta tracks"
  );
  const targetRestVrm0Clip = createThreeAnimationClip(
    {
      id: "normalized-delta-vrm0-target-rest",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          rotationSpace: "normalized-humanoid-delta",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array(canonicalVrm0SourceValues)
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? targetRestNormalizedDeltaBone : null),
      targetRestQuaternion: () => targetRestNormalizedDelta,
      targetVrmMetaVersion: "0"
    }
  );
  const targetRestVrm0Expected = multiplyQuat(
    [pixivOfficialVrm0Rule[0]!, pixivOfficialVrm0Rule[1]!, pixivOfficialVrm0Rule[2]!, pixivOfficialVrm0Rule[3]!],
    targetRestNormalizedDelta
  );
  assert.ok(
    quaternionNearlyEqual(Array.from(targetRestVrm0Clip.tracks[0]!.values).slice(0, 4), targetRestVrm0Expected, 1e-5),
    "VRM0 sign adaptation should be applied before normalized deltas are composed with target rest"
  );

  const malformedNormalizedDeltaWarnings: string[] = [];
  const malformedNormalizedDeltaClip = createThreeAnimationClip(
    {
      id: "malformed-normalized-delta",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          rotationSpace: "normalized-humanoid-delta",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([Number.NaN, 0, 0, 1, 0, 0, 0, -2])
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? headBone : null),
      targetRestQuaternion: () => [0, 0, 0, 1],
      logger: {
        warn: (...parts: unknown[]) => {
          malformedNormalizedDeltaWarnings.push(parts.map(String).join(" "));
        }
      }
    }
  );
  assert.equal(
    malformedNormalizedDeltaWarnings.some((message) =>
      message.includes("invalid retargeted quaternion samples repaired")
    ),
    true,
    "Three binding should report repaired malformed normalized humanoid delta samples"
  );
  assert.deepEqual(
    Array.from(malformedNormalizedDeltaClip.tracks[0]!.values),
    [0, 0, 0, 1, -0, -0, -0, 1],
    "normalized humanoid delta tracks should repair invalid quaternions and keep equivalent samples in the shortest hemisphere"
  );

  const rotationSpaceWarnings: string[] = [];
  const invalidRotationSpaceClip = createThreeAnimationClip(
    {
      id: "invalid-rotation-space",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          rotationSpace: "model" as unknown as NonNullable<AnimationClip["tracks"][number]["rotationSpace"]>,
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([0, 0, 0, 1, 0, 0, 0, 1])
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? headBone : null),
      logger: {
        warn: (...parts: unknown[]) => {
          rotationSpaceWarnings.push(parts.map(String).join(" "));
        }
      }
    }
  );
  assert.equal(invalidRotationSpaceClip.tracks.length, 0, "invalid rotationSpace tracks should be skipped");
  assert.equal(
    rotationSpaceWarnings.some((message) => message.includes("invalid rotationSpace track skipped")),
    true,
    "Three binding should diagnose invalid rotationSpace tracks"
  );

  const duplicateTrackWarnings: string[] = [];
  const duplicateTargetClip = createThreeAnimationClip(
    {
      id: "duplicate-target-channel",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([0, 0, 0, 1, 0, 0, 0, 1])
        },
        {
          joint: "aliasHead",
          property: "rotation",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([0, 0, 0, 1, 0, 0, 0, 1])
        }
      ]
    },
    {
      resolveBone: (bone) => (bone === "head" || bone === "aliasHead" ? headBone : null),
      logger: {
        warn: (...parts: unknown[]) => {
          duplicateTrackWarnings.push(parts.map(String).join(" "));
        }
      }
    }
  );
  assert.equal(duplicateTargetClip.tracks.length, 1, "duplicate resolved runtime target tracks should be skipped");
  assert.equal(
    duplicateTrackWarnings.some((message) => message.includes("duplicate runtime track skipped")),
    true,
    "Three binding should diagnose duplicate resolved runtime target tracks"
  );

  const missingBoneWarnings: string[] = [];
  const missingBoneClip = createThreeAnimationClip(
    {
      id: "missing-bone-diagnostic",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([0, 0, 0, 1, 0, 0, 0, 1])
        }
      ]
    },
    {
      resolveBone: () => null,
      logger: {
        warn: (...parts: unknown[]) => {
          missingBoneWarnings.push(parts.map(String).join(" "));
        }
      }
    }
  );
  assert.equal(missingBoneClip.tracks.length, 0, "tracks for missing runtime bones should be skipped");
  assert.equal(
    missingBoneWarnings.some((message) => message.includes("animation track skipped: missing bone")),
    true,
    "Three binding should report missing runtime bones"
  );

  const officialNormalizedDelta = (
    parentWorldRest: readonly number[],
    sourceLocalSample: readonly number[],
    sourceLocalRest: readonly number[]
  ): number[] => {
    const parent = new Quaternion().fromArray(parentWorldRest).normalize();
    const parentInverse = parent.clone().invert();
    const sample = new Quaternion().fromArray(sourceLocalSample).normalize();
    const restInverse = new Quaternion().fromArray(sourceLocalRest).normalize().invert();
    return parent.clone().multiply(sample).multiply(restInverse).multiply(parentInverse).normalize().toArray();
  };
  const oracleBones = [
    "hips",
    "spine",
    "leftUpperArm",
    "rightUpperArm",
    "leftLowerArm",
    "rightLowerArm",
    "leftUpperLeg",
    "rightUpperLeg",
    "leftLowerLeg",
    "rightLowerLeg",
    "leftFoot",
    "rightFoot"
  ];
  const oracleParent = quatFromAxisAngle([0.31, 0.87, -0.22], 0.64);
  const oracleRest = quatFromAxisAngle([0.12, -0.28, 0.95], -0.37);
  const hingeThirty = quatFromAxisAngle([1, 0, 0], Math.PI / 6);
  const twistPreserved = quatFromAxisAngle([0, 1, 0], -Math.PI / 7);
  for (const bone of oracleBones) {
    const sample = new Quaternion()
      .fromArray(hingeThirty)
      .multiply(new Quaternion().fromArray(twistPreserved))
      .toArray();
    assert.ok(
      quaternionNearlyEqual(
        normalizedHumanoidDeltaFromSourceLocalSample(oracleParent, sample, oracleRest),
        officialNormalizedDelta(oracleParent, sample, oracleRest),
        1e-6
      ),
      `${bone} canonical bake must match Pixiv helper order P*S*R^-1*P^-1 and preserve hinge+twist`
    );
  }
  assert.ok(
    quaternionNearlyEqual(
      normalizedHumanoidDeltaFromSourceLocalSample(oracleParent, oracleRest, oracleRest),
      [0, 0, 0, 1],
      1e-6
    ),
    "identity rest samples should bake to identity normalized deltas"
  );
  const symmetricLeft = normalizedHumanoidDeltaFromSourceLocalSample(oracleParent, hingeThirty, [0, 0, 0, 1]);
  const symmetricRight = normalizedHumanoidDeltaFromSourceLocalSample(
    [-oracleParent[0], oracleParent[1], -oracleParent[2], oracleParent[3]],
    [-hingeThirty[0], hingeThirty[1], -hingeThirty[2], hingeThirty[3]],
    [0, 0, 0, 1]
  );
  assert.ok(
    Math.abs(symmetricLeft[0] + symmetricRight[0]) < 1e-6 &&
      Math.abs(symmetricLeft[1] - symmetricRight[1]) < 1e-6 &&
      Math.abs(symmetricLeft[2] + symmetricRight[2]) < 1e-6 &&
      Math.abs(symmetricLeft[3] - symmetricRight[3]) < 1e-6,
    "mirrored normalized-delta inputs should preserve VRM-style X/Z quaternion symmetry"
  );

  const invalidThreeTrackWarnings: string[] = [];
  const invalidThreeTimeClip = createThreeAnimationClip(
    {
      id: "invalid-three-time",
      duration: 1,
      tracks: [
        {
          humanBone: "head",
          property: "quaternion",
          times: toFloat32Array([0, Number.NaN]),
          values: toFloat32Array([0, 0, 0, 1, 0, 0, 0, 1])
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "head" ? headBone : null),
      logger: {
        warn: (...parts: unknown[]) => {
          invalidThreeTrackWarnings.push(parts.map(String).join(" "));
        }
      }
    }
  );
  assert.equal(
    invalidThreeTimeClip.tracks.length,
    0,
    "Three binding should skip tracks with non-finite keyframe times"
  );
  assert.ok(
    invalidThreeTrackWarnings.some((message) => message.includes("invalid animation track skipped")),
    "Three binding should report skipped malformed keyframe tracks"
  );

  const duplicateRoot = new Object3D();
  const duplicateWrongBone = new Object3D();
  duplicateWrongBone.name = "duplicateHead";
  const duplicateTargetBone = new Object3D();
  duplicateTargetBone.name = "duplicateHead";
  duplicateRoot.add(duplicateWrongBone);
  duplicateRoot.add(duplicateTargetBone);
  const duplicateBoundClip = createThreeAnimationClip(nodClip, {
    resolveBone: (humanBone) => (humanBone === "head" ? duplicateTargetBone : null)
  });
  const duplicateMixer = new AnimationMixer(duplicateRoot);
  const duplicateAction = duplicateMixer.clipAction(duplicateBoundClip);
  duplicateAction.setLoop(LoopOnce, 1);
  duplicateAction.play();
  duplicateMixer.setTime(0.5);
  assert.ok(
    Math.abs(duplicateWrongBone.quaternion.x) < 1e-6,
    "uuid binding should not animate the first same-named node"
  );
  assert.ok(Math.abs(duplicateTargetBone.quaternion.x) > 0.1, "uuid binding should animate the resolved target bone");

  const supportParent = new Object3D();
  supportParent.position.set(3, 0.5, -2);
  supportParent.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  supportParent.scale.set(1.5, 1, 0.75);
  const supportRoot = new Object3D();
  supportRoot.position.set(0.25, 0.1, -0.2);
  supportParent.add(supportRoot);
  supportParent.updateMatrixWorld(true);
  const supportBefore = new Vector3();
  supportRoot.getWorldPosition(supportBefore);
  const supportApplied = applyThreeStationarySupportResult(
    { rootOffset: [0.12, 0, -0.04] },
    { root: supportRoot, influence: 1, maxOffset: 1 }
  );
  const supportAfter = new Vector3();
  supportRoot.getWorldPosition(supportAfter);
  assert.equal(supportApplied.applied, true, "stationary support root offset should report an applied correction");
  assert.ok(
    vectorNearlyEqual(
      [supportAfter.x - supportBefore.x, supportAfter.y - supportBefore.y, supportAfter.z - supportBefore.z],
      [0.12, 0, -0.04],
      1e-6
    ),
    "stationary support root offsets should be applied in world space even when the root has a transformed parent"
  );

  const staleParent = new Object3D();
  const staleRoot = new Object3D();
  staleParent.add(staleRoot);
  staleParent.updateMatrixWorld(true);
  staleParent.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
  const overrideSupport = applyThreeStationarySupportResult(
    { rootOffset: [0.5, 0, 0.5] },
    { root: staleRoot, targetOffset: [0.05, 0, -0.01], currentOffset: [0.01, 0, 0.02], influence: 1, maxOffset: 1 }
  );
  const expectedOverrideLocalDelta = new Vector3(0.04, 0, -0.03).applyQuaternion(
    staleParent.quaternion.clone().invert()
  );
  assert.ok(
    vectorNearlyEqual(staleRoot.position.toArray(), expectedOverrideLocalDelta.toArray(), 1e-6),
    "stationary support conversion should refresh stale parent matrices before converting world offsets to root-local position deltas"
  );
  assert.ok(
    vectorNearlyEqual(overrideSupport.offset, [0.05, 0, -0.01], 1e-6) &&
      vectorNearlyEqual(overrideSupport.delta, [0.04, 0, -0.03], 1e-6),
    "explicit targetOffset should override the solver rootOffset while currentOffset remains world-space state"
  );

  const root = new Object3D();
  const mixer = new AnimationMixer(root);
  const runtimeClips = createThreeRuntimeClipsForEntry(
    { id: "nod", label: "Nod", url: "/nod.waifuanim.bin", format: WAIFU_ANIMATION_BINARY_FORMAT, loop: true },
    mixer,
    threeClip
  );
  assert.equal(runtimeClips.length, 2);
  assert.equal(runtimeClips[0]!.lane, "base");
  assert.equal(runtimeClips[1]!.instance, 1);

  const hipsTranslationRuntimeRoot = new Object3D();
  const hipsTranslationBone = new Object3D();
  hipsTranslationBone.name = "hips";
  hipsTranslationRuntimeRoot.add(hipsTranslationBone);
  const hipsTranslationSourceClip: AnimationClip = {
    id: "hips-translation-source",
    duration: 1,
    loop: true,
    tracks: [
      {
        humanBone: "hips",
        property: "translation",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([0, 0, 0, 0, 0.25, 0])
      }
    ]
  };
  const preservedHipsTranslationClip = createThreeAnimationClip(hipsTranslationSourceClip, {
    resolveBone: (humanBone) => (humanBone === "hips" ? hipsTranslationBone : null)
  });
  createThreeRuntimeClipsForEntry(
    {
      id: "preserved-hips-translation",
      label: "Preserved Hips Translation",
      url: "/preserved-hips-translation.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true,
      source: { rootMotion: { policy: "preserved" } }
    },
    new AnimationMixer(hipsTranslationRuntimeRoot),
    preservedHipsTranslationClip
  );
  assert.equal(
    preservedHipsTranslationClip.tracks.some((track) => track.name === `${hipsTranslationBone.uuid}.position`),
    true,
    "preserved root-motion runtime clips should keep hips position tracks for the Three mixer"
  );
  const metadataPreservedHipsTranslationClip = createThreeAnimationClip(
    {
      ...hipsTranslationSourceClip,
      id: "metadata-preserved-hips-translation",
      metadata: { rootMotionPolicy: "preserved" }
    },
    {
      resolveBone: (humanBone) => (humanBone === "hips" ? hipsTranslationBone : null)
    }
  );
  createThreeRuntimeClipsForEntry(
    {
      id: "metadata-preserved-hips-translation",
      label: "Metadata Preserved Hips Translation",
      url: "/metadata-preserved-hips-translation.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true
    },
    new AnimationMixer(hipsTranslationRuntimeRoot),
    metadataPreservedHipsTranslationClip
  );
  assert.equal(
    metadataPreservedHipsTranslationClip.tracks.some((track) => track.name === `${hipsTranslationBone.uuid}.position`),
    true,
    "clip metadata rootMotionPolicy=preserved should survive Three binding and keep hips position tracks"
  );
  const strippedHipsTranslationClip = createThreeAnimationClip(hipsTranslationSourceClip, {
    resolveBone: (humanBone) => (humanBone === "hips" ? hipsTranslationBone : null)
  });
  const strippedHipsRuntimeClips = createThreeRuntimeClipsForEntry(
    {
      id: "stripped-hips-translation",
      label: "Stripped Hips Translation",
      url: "/stripped-hips-translation.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true,
      source: { rootMotion: { policy: "stripped-to-in-place" } }
    },
    new AnimationMixer(hipsTranslationRuntimeRoot),
    strippedHipsTranslationClip
  );
  assert.equal(
    strippedHipsTranslationClip.duration,
    1,
    "runtime root-translation stripping should preserve the playback duration even when no tracks remain"
  );
  assert.deepEqual(
    strippedHipsRuntimeClips.map((clip) => clip.duration),
    [1, 1],
    "stripped in-place base clip instances should keep the source playback duration for mixer scheduling"
  );
  assert.equal(
    strippedHipsTranslationClip.tracks.some((track) => track.name === `${hipsTranslationBone.uuid}.position`),
    false,
    "stripped-to-in-place runtime clips should still remove root carrier position tracks"
  );
  const verticalTransitionClip = createThreeAnimationClip(hipsTranslationSourceClip, {
    resolveBone: (humanBone) => (humanBone === "hips" ? hipsTranslationBone : null)
  });
  createThreeRuntimeClipsForEntry(
    {
      id: "vertical-transition-hips-y",
      label: "Vertical Transition Hips Y",
      url: "/vertical-transition-hips-y.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: false,
      source: {
        rootMotion: {
          policy: "stripped-to-in-place",
          provenance: "preserved-in-clip",
          owner: "director-xz",
          carrier: "hips",
          units: "meters-target-rest-offset",
          bakeMode: "reference",
          extractedAxes: ["x", "z"],
          preservedAxes: ["y"],
          support: "vertical-transition"
        }
      }
    },
    new AnimationMixer(hipsTranslationRuntimeRoot),
    verticalTransitionClip
  );
  assert.equal(
    verticalTransitionClip.tracks.some((track) => track.name === `${hipsTranslationBone.uuid}.position`),
    true,
    "non-looping vertical-transition runtime clips should retain the explicitly owned hips Y track"
  );

  const residualCarrierRuntimeRoot = new Object3D();
  const residualCarrierHips = new Object3D();
  residualCarrierHips.name = "hips";
  residualCarrierRuntimeRoot.add(residualCarrierHips);
  const residualCarrierSourceClip: AnimationClip = {
    id: "residual-carrier-source",
    duration: 1,
    loop: true,
    tracks: [
      {
        humanBone: "hips",
        property: "translation",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([0, 0, 0, 0.01, 0, 0])
      },
      {
        humanBone: "hips",
        property: "rotation",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([0, 0, 0, 1, 0, 0.0998, 0, 0.995])
      }
    ]
  };
  const residualRootMotion = {
    policy: "stripped-to-in-place",
    provenance: "preserved-in-clip",
    owner: "none",
    carrier: "hips",
    units: "meters-target-rest-offset",
    bakeMode: "remove-linear-trajectory",
    extractedAxes: ["x", "z"],
    preservedAxes: ["y"],
    support: "contact-aware-stationary"
  } as const;
  const hipsQuaternionTrack = `${residualCarrierHips.uuid}.quaternion`;
  const residualCarrierClip = createThreeAnimationClip(residualCarrierSourceClip, {
    resolveBone: (humanBone) => (humanBone === "hips" ? residualCarrierHips : null)
  });
  createThreeRuntimeClipsForEntry(
    {
      id: "residual-carrier",
      label: "Residual Carrier",
      url: "/residual-carrier.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true,
      source: { rootMotion: residualRootMotion }
    },
    new AnimationMixer(residualCarrierRuntimeRoot),
    residualCarrierClip
  );
  assert.equal(
    residualCarrierClip.tracks.some((track) => track.name === hipsQuaternionTrack),
    true,
    "a residual stationary pelvis carrier should keep its hips rotation under stripped-to-in-place, as the validator allows"
  );
  const bareStrippedClip = createThreeAnimationClip(residualCarrierSourceClip, {
    resolveBone: (humanBone) => (humanBone === "hips" ? residualCarrierHips : null)
  });
  createThreeRuntimeClipsForEntry(
    {
      id: "bare-stripped-carrier",
      label: "Bare Stripped Carrier",
      url: "/bare-stripped-carrier.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true,
      source: { rootMotion: { policy: "stripped-to-in-place" } }
    },
    new AnimationMixer(residualCarrierRuntimeRoot),
    bareStrippedClip
  );
  assert.equal(
    bareStrippedClip.tracks.some((track) => track.name === hipsQuaternionTrack),
    false,
    "a stripped clip without a residual carrier contract should still lose its root carrier rotation"
  );

  // Validator/runtime parity: for every root-motion contract, a moving hips carrier the validator accepts under
  // stripped-to-in-place is exactly the carrier the runtime keeps (both channels), and a rejected one is removed.
  const residualBase = {
    policy: "stripped-to-in-place",
    owner: "none",
    carrier: "hips",
    units: "meters-target-rest-offset",
    bakeMode: "remove-linear-trajectory",
    support: "contact-aware-stationary"
  };
  const verticalBase = {
    policy: "stripped-to-in-place",
    owner: "director-xz",
    carrier: "hips",
    units: "meters-target-rest-offset",
    bakeMode: "reference",
    support: "vertical-transition",
    extractedAxes: ["x", "z"],
    preservedAxes: ["y"]
  };
  const parityVariants: Array<[string, Record<string, unknown>]> = [
    ["stationary residual", residualBase],
    ["director-owned residual", { ...residualBase, owner: "director-xz", support: "director-locomotion" }],
    ["vertical transition", verticalBase],
    ["vertical transition with extra extracted axis", { ...verticalBase, extractedAxes: ["x", "y", "z"] }],
    ["unowned locomotion residual", { ...residualBase, support: "director-locomotion" }],
    ["reference bake without vertical support", { ...residualBase, bakeMode: "reference" }],
    ["centimeter units", { ...residualBase, units: "centimeters" }],
    ["non-hips carrier", { ...residualBase, carrier: "root" }],
    ["bare policy", { policy: "stripped-to-in-place" }]
  ];
  const paritySourceClip: AnimationClip = {
    ...residualCarrierSourceClip,
    tracks: [
      residualCarrierSourceClip.tracks[0]!,
      {
        humanBone: "hips",
        property: "rotation",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([...quatFromAxisAngle([0, 1, 0], 0), ...quatFromAxisAngle([0, 1, 0], 0.2)])
      }
    ]
  };
  const parityPositionTrack = `${residualCarrierHips.uuid}.position`;
  for (const [label, rootMotion] of parityVariants) {
    const entry = {
      id: `parity-${label}`,
      label,
      url: `/parity.waifuanim.bin`,
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true,
      source: { rootMotion }
    } as AnimationManifestEntry;
    const accepted = inspectClipAsset(entry, paritySourceClip).accepted;
    assert.equal(isResidualRootCarrier(entry), accepted, `${label}: the shared residual predicate decides validation`);
    const runtimeClip = createThreeAnimationClip(paritySourceClip, {
      resolveBone: (humanBone) => (humanBone === "hips" ? residualCarrierHips : null)
    });
    createThreeRuntimeClipsForEntry(entry, new AnimationMixer(residualCarrierRuntimeRoot), runtimeClip);
    const names = runtimeClip.tracks.map((track) => track.name);
    assert.equal(names.includes(hipsQuaternionTrack), accepted, `${label}: runtime keeps hips rotation iff validated`);
    assert.equal(
      names.includes(parityPositionTrack),
      accepted,
      `${label}: runtime keeps hips translation iff validated`
    );
  }

  // Overlays leave the pelvis to the base lane, like the legs: an overlay pelvis over base legs swings planted feet.
  const overlayRoot = new Object3D();
  const overlayHips = new Object3D();
  const overlaySpine = new Object3D();
  overlayHips.name = "hips";
  overlaySpine.name = "spine";
  overlayRoot.add(overlayHips);
  overlayHips.add(overlaySpine);
  const overlaySourceClip: AnimationClip = {
    ...paritySourceClip,
    loop: false,
    tracks: [
      ...paritySourceClip.tracks,
      {
        humanBone: "spine",
        property: "rotation",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([...quatFromAxisAngle([0, 1, 0], 0), ...quatFromAxisAngle([0, 1, 0], 0.3)])
      }
    ]
  };
  const overlayBones = (humanBone: string) =>
    humanBone === "hips" ? overlayHips : humanBone === "spine" ? overlaySpine : null;
  const residualOverlayClip = createThreeAnimationClip(overlaySourceClip, { resolveBone: overlayBones });
  const [residualOverlay] = createThreeRuntimeClipsForEntry(
    {
      id: "residual-overlay",
      label: "Residual Overlay",
      url: "/residual-overlay.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: false,
      source: { rootMotion: residualBase }
    },
    new AnimationMixer(overlayRoot),
    residualOverlayClip
  );
  assert.equal(residualOverlay?.lane, "overlay");
  assert.deepEqual(
    residualOverlayClip.tracks.map((track) => track.name),
    [`${overlaySpine.uuid}.quaternion`],
    "an upper-body overlay keeps its spine but leaves the residual pelvis carrier (both channels) to the base lane"
  );
  const verticalOverlayClip = createThreeAnimationClip(overlaySourceClip, { resolveBone: overlayBones });
  createThreeRuntimeClipsForEntry(
    {
      id: "vertical-overlay",
      label: "Vertical Overlay",
      url: "/vertical-overlay.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: false,
      source: { rootMotion: verticalBase }
    },
    new AnimationMixer(overlayRoot),
    verticalOverlayClip
  );
  assert.equal(
    verticalOverlayClip.tracks.length,
    3,
    "a vertical-transition overlay owns the whole body, pelvis included (its legs travel with it)"
  );

  const baseOneShotClip = createThreeAnimationClip(residualCarrierSourceClip, {
    resolveBone: (humanBone) => (humanBone === "hips" ? residualCarrierHips : null)
  });
  const baseOneShot = createThreeRuntimeClipsForEntry(
    {
      id: "base-one-shot",
      label: "Base One Shot",
      url: "/base-one-shot.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: false,
      source: { rootMotion: residualRootMotion }
    },
    new AnimationMixer(residualCarrierRuntimeRoot),
    baseOneShotClip,
    { oneShotLane: "base" }
  );
  assert.deepEqual(
    baseOneShot.map((clip) => [clip.lane, clip.instance]),
    [["base", 0]],
    "a one-shot requested in the base lane should be a single base instance"
  );
  assert.equal(
    baseOneShotClip.tracks.some((track) => track.name === hipsQuaternionTrack),
    true,
    "a base-lane one-shot should keep the whole body, pelvis included, instead of the upper-body overlay mask"
  );

  const namedRootCarrierRuntimeRoot = new Object3D();
  const rootTranslationBone = new Object3D();
  rootTranslationBone.name = "root";
  const pelvisTranslationBone = new Object3D();
  pelvisTranslationBone.name = "pelvis";
  namedRootCarrierRuntimeRoot.add(rootTranslationBone);
  namedRootCarrierRuntimeRoot.add(pelvisTranslationBone);
  const namedRootCarrierSourceClip: AnimationClip = {
    id: "named-root-carrier-translation-source",
    duration: 1,
    loop: true,
    tracks: [
      {
        joint: "root",
        property: "translation",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([0, 0, 0, 0.25, 0, 0])
      },
      {
        joint: "pelvis",
        property: "position",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([0, 0, 0, 0, 0, 0.25])
      }
    ]
  };
  const strippedNamedRootCarrierClip = createThreeAnimationClip(namedRootCarrierSourceClip, {
    resolveBone: (bone) => {
      if (bone === "root") return rootTranslationBone;
      if (bone === "pelvis") return pelvisTranslationBone;
      return null;
    }
  });
  assert.equal(
    strippedNamedRootCarrierClip.tracks.some(
      (track) =>
        track.name === `${rootTranslationBone.uuid}.position` || track.name === `${pelvisTranslationBone.uuid}.position`
    ),
    true,
    "root carrier fixture should bind root and pelvis position tracks before runtime policy stripping"
  );
  createThreeRuntimeClipsForEntry(
    {
      id: "stripped-named-root-carrier-translation",
      label: "Stripped Named Root Carrier Translation",
      url: "/stripped-named-root-carrier-translation.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true,
      source: { rootMotion: { policy: "stripped-to-in-place" } }
    },
    new AnimationMixer(namedRootCarrierRuntimeRoot),
    strippedNamedRootCarrierClip
  );
  assert.equal(
    strippedNamedRootCarrierClip.tracks.some(
      (track) =>
        track.name === `${rootTranslationBone.uuid}.position` || track.name === `${pelvisTranslationBone.uuid}.position`
    ),
    false,
    "stripped-to-in-place runtime clips should remove root and pelvis position tracks after UUID binding"
  );

  const channelPolicyRuntimeRoot = new Object3D();
  const channelPolicyRootBone = new Object3D();
  channelPolicyRootBone.name = "root";
  channelPolicyRuntimeRoot.add(channelPolicyRootBone);
  const channelPolicySourceClip: AnimationClip = {
    id: "channel-policy-root-motion-source",
    duration: 1,
    loop: true,
    metadata: {
      rootMotionPolicy: "stripped-to-in-place",
      rootMotionTranslationPolicy: "preserved",
      rootMotionYawPolicy: "stripped-to-in-place"
    },
    tracks: [
      {
        joint: "root",
        property: "translation",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([0, 0, 0, 1, 0, 0])
      },
      {
        joint: "root",
        property: "rotation",
        times: toFloat32Array([0, 1]),
        values: toFloat32Array([0, 0, 0, 1, ...quatFromAxisAngle([0, 1, 0], Math.PI / 2)])
      }
    ]
  };
  const metadataChannelPolicyClip = createThreeAnimationClip(channelPolicySourceClip, {
    resolveBone: (bone) => (bone === "root" ? channelPolicyRootBone : null)
  });
  createThreeRuntimeClipsForEntry(
    {
      id: "metadata-channel-policy-root-motion",
      label: "Metadata Channel Policy Root Motion",
      url: "/metadata-channel-policy-root-motion.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true
    },
    new AnimationMixer(channelPolicyRuntimeRoot),
    metadataChannelPolicyClip
  );
  assert.equal(
    metadataChannelPolicyClip.tracks.some((track) => track.name === `${channelPolicyRootBone.uuid}.position`),
    true,
    "clip metadata rootMotionTranslationPolicy=preserved should keep root carrier position despite a stripped overall policy"
  );
  assert.equal(
    metadataChannelPolicyClip.tracks.some((track) => track.name === `${channelPolicyRootBone.uuid}.quaternion`),
    false,
    "clip metadata rootMotionYawPolicy=stripped-to-in-place should remove root carrier yaw tracks for the Three mixer"
  );

  const manifestChannelPolicyClip = createThreeAnimationClip(channelPolicySourceClip, {
    resolveBone: (bone) => (bone === "root" ? channelPolicyRootBone : null)
  });
  createThreeRuntimeClipsForEntry(
    {
      id: "manifest-channel-policy-root-motion",
      label: "Manifest Channel Policy Root Motion",
      url: "/manifest-channel-policy-root-motion.waifuanim.bin",
      format: WAIFU_ANIMATION_BINARY_FORMAT,
      loop: true,
      source: {
        rootMotion: {
          policy: "stripped-to-in-place",
          translationPolicy: "stripped-to-in-place",
          yawPolicy: "preserved"
        }
      }
    },
    new AnimationMixer(channelPolicyRuntimeRoot),
    manifestChannelPolicyClip
  );
  assert.equal(
    manifestChannelPolicyClip.tracks.some((track) => track.name === `${channelPolicyRootBone.uuid}.position`),
    false,
    "manifest source.rootMotion.translationPolicy should override clip metadata and strip root carrier position"
  );
  assert.equal(
    manifestChannelPolicyClip.tracks.some((track) => track.name === `${channelPolicyRootBone.uuid}.quaternion`),
    true,
    "manifest source.rootMotion.yawPolicy=preserved should keep root carrier yaw even when clip metadata says stripped"
  );

  assert.equal(calculateThreeRuntimeStartTime(-1, { startTime: 4 }), 0);
  assert.equal(calculateThreeRuntimeStartTime(2, { startTime: -0.25 }), 0);
  assert.equal(calculateThreeRuntimeStartTime(2, { startTime: 2.25 }), 0.25);
  assert.equal(
    calculateThreeRuntimeStartTime(4, { matchPhaseFrom: { action: { time: 1.5 }, duration: 3 }, random: () => 0.9 }),
    2
  );
  assert.equal(calculateThreeRuntimeStartTime(4, { random: () => 0.25 }), 1);
  assert.equal(calculateThreeRuntimeStartTime(4, { random: () => Number.NaN }), 0);
  assert.equal(calculateThreeRuntimeStartTime(4, { randomizeBaseTime: false }), 0);

  const preparedBaseAction = makeRuntimeActionStub(0.75);
  const preparedBaseClip = makeRuntimeClipDiagnosticStub({
    id: "prepared-base",
    label: "Prepared Base",
    lane: "base",
    weight: 0,
    targetWeight: 0,
    time: 0,
    duration: 4,
    scheduled: false,
    running: false,
    action: preparedBaseAction
  });
  const preparedStartTime = prepareThreeRuntimeAction(preparedBaseClip, {
    matchPhaseFrom: { action: { time: 1.5 }, duration: 3 },
    weight: 2,
    timeScale: Number.NaN
  });
  assert.equal(preparedStartTime, 2);
  assert.equal(preparedBaseAction.time, 2);
  assert.equal(preparedBaseAction.enabled, true);
  assert.equal(preparedBaseAction.paused, false);
  assert.equal(preparedBaseAction.effectiveWeight, 1);
  assert.equal(preparedBaseAction.effectiveTimeScale, 1);
  assert.equal(preparedBaseAction.resetCount, 1);
  assert.equal(preparedBaseAction.playCount, 1);
  assert.equal(preparedBaseAction.stopFadingCount, 1);
  assert.equal(preparedBaseAction.stopWarpingCount, 1);

  const preparedOverlayAction = makeRuntimeActionStub(0);
  const preparedOverlayClip = makeRuntimeClipDiagnosticStub({
    id: "prepared-overlay",
    label: "Prepared Overlay",
    lane: "overlay",
    weight: 0,
    targetWeight: 0,
    time: 0,
    duration: 1,
    scheduled: false,
    running: false,
    action: preparedOverlayAction
  });
  assert.equal(prepareThreeRuntimeAction(preparedOverlayClip, { startTime: 0.8, weight: -1, timeScale: 1.25 }), 0);
  assert.equal(preparedOverlayAction.time, 0);
  assert.equal(preparedOverlayAction.effectiveWeight, 0);
  assert.equal(preparedOverlayAction.effectiveTimeScale, 1.25);

  assert.equal(calculateThreeBaseLoopSeamWindow(Number.NaN), 0.32);
  assert.equal(calculateThreeBaseLoopSeamWindow(2), 0.36);
  assert.equal(calculateThreeBaseLoopSeamWindow(10), 0.72);
  assert.equal(
    calculateThreeBaseLoopSeamWindow(2, { min: Number.NaN, max: Number.NaN }),
    0.36,
    "base loop seam helper should sanitize non-finite bounds"
  );
  const transitionWeights = calculateThreeBaseLoopTransitionWeights({
    elapsed: 0.5,
    duration: 1,
    fromWeight: 0.8,
    toWeight: 0.5
  });
  assert.ok(Math.abs(transitionWeights.progress - 0.5) < 1e-6);
  assert.ok(Math.abs(transitionWeights.fromWeight - 0.4) < 1e-6);
  assert.ok(Math.abs(transitionWeights.toWeight - 0.25) < 1e-6);
  assert.equal(
    calculateThreeBaseLoopTransitionWeights({ elapsed: Number.NaN, duration: -1, fromWeight: 1, toWeight: 1 }).progress,
    0
  );
  assert.equal(
    calculateThreeBaseLoopTransitionWeights({ elapsed: 2, duration: 1, fromWeight: 1, toWeight: 1 }).complete,
    true
  );

  const overlayFadeIn = calculateThreeOverlayFade({
    time: 0.25,
    duration: 2,
    currentWeight: 0,
    targetWeight: 0.8,
    deltaSeconds: Math.log(2) / 6.5
  });
  assert.equal(overlayFadeIn.fadingOut, false);
  assert.equal(overlayFadeIn.targetWeight, 0.8);
  assert.ok(Math.abs(overlayFadeIn.nextWeight - 0.4) < 1e-6);
  const overlayFadeOut = calculateThreeOverlayFade({
    time: 1.7,
    duration: 2,
    currentWeight: 0.5,
    targetWeight: 0.8,
    deltaSeconds: Math.log(2) / 5.5
  });
  assert.equal(overlayFadeOut.fadeOutWindow, 0.42);
  assert.equal(overlayFadeOut.fadingOut, true);
  assert.equal(overlayFadeOut.targetWeight, 0);
  // Fade-out follows smoothstep(time left / window): 0.3 s left of 0.42 s, from a full step last frame.
  const fadeOutLeft = 0.3 / 0.42;
  assert.ok(Math.abs(overlayFadeOut.nextWeight - 0.5 * fadeOutLeft * fadeOutLeft * (3 - 2 * fadeOutLeft)) < 1e-6);
  // Scaled playback: with the action's time scale the fade stays on its curve (paused holds it).
  let scaledWeight = 0.6;
  for (let scaledTime = 1.59; scaledTime < 2; scaledTime += 1.1 / 60) {
    scaledWeight = calculateThreeOverlayFade({
      time: scaledTime,
      duration: 2,
      currentWeight: scaledWeight,
      targetWeight: 0.8,
      deltaSeconds: 1 / 60,
      timeScale: 1.1
    }).nextWeight;
    const left = Math.min(1, (2 - scaledTime) / 0.42);
    assert.ok(Math.abs(scaledWeight - 0.6 * left * left * (3 - 2 * left)) < 1e-9, "time-scaled fade follows its curve");
  }
  assert.equal(
    calculateThreeOverlayFade({
      time: 1.8,
      duration: 2,
      currentWeight: 0.3,
      targetWeight: 0.8,
      deltaSeconds: 1 / 60,
      timeScale: 0
    }).nextWeight,
    0.3,
    "paused overlay holds its fade"
  );
  const overlayFadeSanitizedBounds = calculateThreeOverlayFade({
    time: 1.7,
    duration: 2,
    currentWeight: 0.5,
    targetWeight: 0.8,
    deltaSeconds: 0,
    minWindow: Number.NaN,
    maxWindow: Number.NaN
  });
  assert.equal(
    overlayFadeSanitizedBounds.fadeOutWindow,
    0.42,
    "overlay fade helper should sanitize non-finite window bounds"
  );
  assert.equal(overlayFadeSanitizedBounds.fadingOut, true);
  assert.equal(
    calculateThreeOverlayFade({ time: 2, duration: 2, currentWeight: 0.005, targetWeight: 1, deltaSeconds: 0 })
      .shouldStop,
    true
  );

  const diagnosticBase = makeRuntimeClipDiagnosticStub({
    id: "bad-base",
    label: "Bad Base",
    lane: "base",
    weight: Number.POSITIVE_INFINITY,
    targetWeight: Number.NaN,
    time: Number.NaN,
    duration: Number.NEGATIVE_INFINITY,
    scheduled: true,
    running: true,
    instance: Number.NaN,
    states: ["idle"]
  });
  const diagnosticOverlay = makeRuntimeClipDiagnosticStub({
    id: "overlay",
    label: "Overlay",
    lane: "overlay",
    weight: 0.4,
    targetWeight: 2,
    time: 0.25,
    duration: 1.2,
    scheduled: false,
    running: false,
    gestures: ["wave"],
    source: { library: "test" }
  });
  const diagnosticDebug = makeRuntimeClipDiagnosticStub({
    id: "debug",
    label: "Debug",
    lane: "debug",
    weight: 0.65,
    targetWeight: 1,
    time: Number.POSITIVE_INFINITY,
    duration: 2,
    scheduled: false,
    running: true
  });
  const diagnosticSnapshot = readThreeRuntimeClipSnapshot(diagnosticBase, { loop: "seamed-once" });
  assert.equal(diagnosticSnapshot.weight, 0);
  assert.equal(diagnosticSnapshot.targetWeight, 0);
  assert.equal(diagnosticSnapshot.time, 0);
  assert.equal(diagnosticSnapshot.duration, 0);
  assert.equal(diagnosticSnapshot.instance, 0);
  assert.equal(diagnosticSnapshot.loop, "seamed-once");
  assert.deepEqual(diagnosticSnapshot.states, ["idle"]);
  diagnosticSnapshot.states.push("mutated");
  assert.deepEqual(
    diagnosticBase.states,
    ["idle"],
    "snapshot metadata arrays should be detached from manifest metadata"
  );

  const activeSnapshots = readActiveThreeRuntimeClipSnapshots([diagnosticBase, diagnosticOverlay, diagnosticDebug], {
    debugLoop: "loop"
  });
  assert.deepEqual(
    activeSnapshots.map((clip) => [clip.sourceId, clip.lane, clip.loop]),
    [
      ["bad-base", "base", "seamed-once"],
      ["overlay", "overlay", "once"],
      ["debug", "debug", "loop"]
    ]
  );
  assert.equal(activeSnapshots[1]!.targetWeight, 1);
  assert.equal(activeSnapshots[1]!.source?.library, "test");
  assert.equal(activeSnapshots[2]!.time, 0);

  assert.deepEqual(calculateThreeRuntimeInfluence([diagnosticBase, diagnosticOverlay], { debugWeight: 0.8 }), {
    base: 0,
    overlay: 0.8,
    debug: 0.8
  });
  assert.deepEqual(
    calculateThreeRuntimeInfluence([diagnosticOverlay, diagnosticDebug], { includeDebugAsOverlay: false }),
    { base: 0, overlay: 0.4, debug: 0.65 }
  );

  // World-space two-bone IK on live bones under a rotated, offset parent: the end bone reaches the
  // target, bone lengths are kept, and the knee stays on the pole side.
  const legRoot = new Object3D();
  legRoot.position.set(0.3, 1, -0.2);
  legRoot.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), 0.9);
  const hipBone = new Object3D();
  const kneeBone = new Object3D();
  const ankleBone = new Object3D();
  legRoot.add(hipBone);
  hipBone.add(kneeBone);
  kneeBone.add(ankleBone);
  kneeBone.position.set(0, -0.45, 0.02);
  ankleBone.position.set(0, -0.45, -0.02);
  legRoot.updateMatrixWorld(true);
  const hipWorld = hipBone.getWorldPosition(new Vector3());
  const ankleBefore = ankleBone.getWorldPosition(new Vector3());
  const legTarget = ankleBefore.clone().add(new Vector3(0.06, 0.1, -0.04));
  const legPole = kneeBone.getWorldPosition(new Vector3()).sub(hipWorld);
  assert.equal(
    applyThreeTwoBoneIk(hipBone, kneeBone, ankleBone, { target: legTarget.toArray(), pole: legPole.toArray() }),
    true
  );
  const kneeAfter = kneeBone.getWorldPosition(new Vector3());
  assert.ok(ankleBone.getWorldPosition(new Vector3()).distanceTo(legTarget) < 1e-4, "two-bone IK reaches the target");
  assert.ok(Math.abs(kneeAfter.distanceTo(hipWorld) - Math.hypot(0.45, 0.02)) < 1e-5, "upper length kept");
  assert.ok(kneeAfter.clone().sub(hipWorld).dot(legPole) > 0, "knee bends toward the pole");
  assert.equal(
    applyThreeTwoBoneIk(hipBone, kneeBone, ankleBone, { target: legTarget.toArray() }),
    false,
    "solved chain needs no correction"
  );
}

/**
 * A raw (non-normalized) rig whose parent rests with a non-identity world rotation must reach
 * the same child WORLD rotation as a VRM-normalized rig: world = delta * restWorld.
 */
// A playback window whose length rounds up in float32 (6.8 - 3.4 -> 3.4000001) must still yield a clip whose
// float32 track times stay within its duration, so the clip can be rebuilt for and packed by the runtime.
function runFloat32PlaybackWindowDurationTest(): void {
  const head = new Object3D();
  const times = Array.from({ length: 301 }, (_, index) => index / 10);
  const source: AnimationClip = {
    id: "long-take",
    duration: 30,
    loop: false,
    tracks: [
      {
        humanBone: "head",
        property: "rotation",
        times: toFloat32Array(times),
        values: toFloat32Array(times.flatMap(() => [0, 0, 0, 1]))
      }
    ]
  };
  for (const [start, end] of [
    [3.4, 6.8],
    [24.4, 29.8],
    [3.25, 6.75]
  ] as const) {
    const cut = createThreeAnimationClip(source, {
      playback: { start, end },
      resolveBone: (humanBone) => (humanBone === "head" ? head : null)
    });
    const track = cut.tracks[0]!;
    const lastTime = track.times[track.times.length - 1]!;
    assert.equal(lastTime, cut.duration, `cut [${start}, ${end}] should end its tracks exactly at its duration`);
    const rebuilt: AnimationClip = {
      id: "cut",
      duration: cut.duration,
      loop: true,
      tracks: [
        {
          humanBone: "head",
          property: "rotation",
          times: track.times,
          values: track.values
        }
      ]
    };
    assert.deepEqual(validateClip(rebuilt), [], `cut [${start}, ${end}] should rebuild as a valid clip`);
    assert.doesNotThrow(() => buildPackedRuntimeAnimation(rebuilt), `cut [${start}, ${end}] should pack`);
  }
}

function runRawRigParentRestConjugationTest(): void {
  const parentRestWorld = quatFromAxisAngle([1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)], (2 * Math.PI) / 3);
  const childRestLocal = quatFromAxisAngle([0, 1, 0], 0.2);
  const delta = quatFromAxisAngle([0, 0, 1], -1.1);
  const parent = new Object3D();
  parent.quaternion.fromArray(parentRestWorld);
  const child = new Object3D();
  parent.add(child);
  const clip = createThreeAnimationClip(
    {
      id: "raw-rig-parent-rest",
      duration: 1,
      tracks: [
        {
          humanBone: "hips",
          property: "translation",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([0, 0, 0, 0.1, 0.2, 0.3])
        },
        {
          humanBone: "leftUpperArm",
          property: "quaternion",
          rotationSpace: "normalized-humanoid-delta",
          times: toFloat32Array([0, 1]),
          values: toFloat32Array([...delta, ...delta])
        }
      ]
    },
    {
      resolveBone: (humanBone) => (humanBone === "leftUpperArm" || humanBone === "hips" ? child : null),
      targetRestQuaternion: () => childRestLocal,
      targetParentRestWorldQuaternion: () => parentRestWorld
    }
  );
  const rotationTrack = clip.tracks.find((track) => track.name.endsWith(".quaternion"))!;
  child.quaternion.fromArray(Array.from(rotationTrack.values.slice(4, 8)));
  const actualWorld = child.getWorldQuaternion(new Quaternion());
  const expectedWorld = new Quaternion().fromArray(multiplyQuat(delta, multiplyQuat(parentRestWorld, childRestLocal)));
  assert.ok(
    actualWorld.angleTo(expectedWorld) < 1e-5,
    "raw-rig retarget must match the normalized child world rotation"
  );
  const positionTrack = clip.tracks.find((track) => track.name.endsWith(".position"))!;
  const local = new Vector3().fromArray(Array.from(positionTrack.values.slice(3, 6)));
  const world = local.applyQuaternion(new Quaternion().fromArray(parentRestWorld));
  assert.ok(
    world.distanceTo(new Vector3(0.1, 0.2, 0.3)) < 1e-5,
    "raw-rig root translation must be expressed in the parent rest frame"
  );
}
