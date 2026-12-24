import {
  EPSILON,
  type Quat,
  cloneTransform,
  clamp,
  ensureShortestQuat,
  euclideanModulo,
  hasFiniteComponents,
  lerpVec3,
  normalizeQuat,
  quatLength,
  slerpQuat
} from "./math.js";
import {
  defaultTrackSample,
  normalizedTrackProperty,
  pushRotationSampleRepairDiagnostic,
  readTrackTargetKey,
  repairVec3Sample,
  resolveTrackJointIndex,
  retargetSampledRotation,
  rotationSampleFallback,
  trackStride,
  type AnimationClip,
  type AnimationTrack,
  type NormalizedTrackProperty,
  type SampleOptions,
  type SampleRatioOptions,
  type SampleRepairDiagnostic,
  type TrackProperty
} from "./clip-internal.js";
import { type Pose, readPoseTransformOrRest } from "./pose.js";
import { type Skeleton, createRestPose, isHumanoidBoneName } from "./skeleton.js";

export type AnimationTrackStats = {
  track: number;
  property: TrackProperty;
  normalizedProperty: NormalizedTrackProperty | null;
  keyCount: number;
  valueCount: number;
  stride: 3 | 4 | null;
  firstTime: number | null;
  lastTime: number | null;
  joint?: string;
  humanBone?: string;
  jointIndex?: number;
};

export type AnimationClipStats = {
  id: string;
  name: string;
  duration: number;
  loop: boolean;
  trackCount: number;
  jointCount: number;
  soaTrackCount: number;
  timepointCount: number;
  translationTrackCount: number;
  rotationTrackCount: number;
  scaleTrackCount: number;
  translationKeyCount: number;
  rotationKeyCount: number;
  scaleKeyCount: number;
  totalKeyCount: number;
  perTrack: AnimationTrackStats[];
};

export function toFloat32Array(values: ArrayLike<number>): Float32Array {
  return values instanceof Float32Array ? values : Float32Array.from(values);
}

export function sanitizeQuaternionTrackValues(values: ArrayLike<number>): Float32Array {
  if (values.length % 4 !== 0) throw new Error("quaternion track values must be a multiple of 4");
  const output = new Float32Array(values.length);
  let previous: Quat = [0, 0, 0, 1];
  for (let i = 0; i < values.length; i += 4) {
    let current = normalizeQuat([values[i] ?? 0, values[i + 1] ?? 0, values[i + 2] ?? 0, values[i + 3] ?? 1]);
    if (i > 0) current = ensureShortestQuat(previous, current);
    output.set(current, i);
    previous = current;
  }
  return output;
}

export function sampleClipToPose(
  skeleton: Skeleton,
  clip: AnimationClip,
  timeSeconds: number,
  options: SampleOptions = {}
): Pose {
  return sampleClipToPoseAtResolvedTime(
    skeleton,
    clip,
    sampleTime(clip, timeSeconds, options.loop ?? clip.loop ?? false),
    options
  );
}

export function getAnimationClipStats(clip: AnimationClip, skeleton?: Skeleton): AnimationClipStats {
  const perTrack: AnimationTrackStats[] = [];
  const joints = new Set<string>();
  const timepoints = new Set<number>();
  let translationTrackCount = 0;
  let rotationTrackCount = 0;
  let scaleTrackCount = 0;
  let translationKeyCount = 0;
  let rotationKeyCount = 0;
  let scaleKeyCount = 0;

  for (let trackIndex = 0; trackIndex < clip.tracks.length; trackIndex += 1) {
    const track = clip.tracks[trackIndex]!;
    const property = normalizedTrackProperty(track.property);
    const stride = property ? trackStride(property) : null;
    const keyCount = track.times.length;
    const jointIndex = skeleton ? resolveTrackJointIndex(skeleton, track) : -1;
    const target = readTrackTargetKey(track, skeleton, jointIndex);
    if (target) joints.add(target);
    for (let i = 0; i < track.times.length; i += 1) {
      const time = track.times[i]!;
      if (Number.isFinite(time)) timepoints.add(time);
    }
    if (property === "translation") {
      translationTrackCount += 1;
      translationKeyCount += keyCount;
    } else if (property === "rotation") {
      rotationTrackCount += 1;
      rotationKeyCount += keyCount;
    } else if (property === "scale") {
      scaleTrackCount += 1;
      scaleKeyCount += keyCount;
    }
    perTrack.push({
      track: trackIndex,
      property: track.property,
      normalizedProperty: property,
      keyCount,
      valueCount: track.values.length,
      stride,
      firstTime: keyCount > 0 && Number.isFinite(track.times[0]) ? track.times[0]! : null,
      lastTime: keyCount > 0 && Number.isFinite(track.times[keyCount - 1]) ? track.times[keyCount - 1]! : null,
      ...(track.joint !== undefined ? { joint: track.joint } : {}),
      ...(track.humanBone !== undefined ? { humanBone: track.humanBone } : {}),
      ...(jointIndex >= 0 ? { jointIndex } : {})
    });
  }

  const jointCount = joints.size;
  return {
    id: clip.id,
    name: clip.name ?? "",
    duration: Number.isFinite(clip.duration) ? clip.duration : 0,
    loop: clip.loop ?? false,
    trackCount: clip.tracks.length,
    jointCount,
    soaTrackCount: Math.ceil(jointCount / 4),
    timepointCount: timepoints.size,
    translationTrackCount,
    rotationTrackCount,
    scaleTrackCount,
    translationKeyCount,
    rotationKeyCount,
    scaleKeyCount,
    totalKeyCount: translationKeyCount + rotationKeyCount + scaleKeyCount,
    perTrack
  };
}

export type TrackSampleOptions = {
  diagnostics?: SampleRepairDiagnostic[];
  diagnosticContext?: Pick<SampleRepairDiagnostic, "track" | "joint" | "index">;
};

export type TrackSampler = (
  track: AnimationTrack,
  trackIndex: number,
  timeSeconds: number,
  options: TrackSampleOptions
) => number[];

export function sampleClipToPoseAtResolvedTime(
  skeleton: Skeleton,
  clip: AnimationClip,
  time: number,
  options: SampleOptions | SampleRatioOptions = {},
  trackSampler: TrackSampler = (track, _trackIndex, sampledTime, sampleOptions) =>
    sampleTrack(track, sampledTime, sampleOptions)
): Pose {
  const restPose = options.restPose ?? createRestPose(skeleton);
  const output = Array.from({ length: skeleton.joints.length }, (_, joint) =>
    cloneTransform(readPoseTransformOrRest(skeleton, restPose, joint))
  );
  for (let trackIndex = 0; trackIndex < clip.tracks.length; trackIndex += 1) {
    const track = clip.tracks[trackIndex]!;
    if (!isSampleableTrackTarget(track)) continue;
    const jointIndex = resolveTrackJointIndex(skeleton, track);
    if (jointIndex < 0) continue;
    const property = normalizedTrackProperty(track.property);
    if (!property) {
      if (options.skipUnsupportedTracks) continue;
      throw new Error(`unsupported animation track property ${String(track.property)}`);
    }
    const diagnosticContext = {
      track: trackIndex,
      joint: skeleton.joints[jointIndex]?.name ?? String(track.joint ?? track.humanBone ?? ""),
      index: jointIndex
    };
    const sampled = options.diagnostics
      ? trackSampler(track, trackIndex, time, { diagnostics: options.diagnostics, diagnosticContext })
      : trackSampler(track, trackIndex, time, { diagnosticContext });
    const restTransform = readPoseTransformOrRest(skeleton, restPose, jointIndex);
    const transform = cloneTransform(output[jointIndex]);
    if (property === "translation") transform.translation = sampled as [number, number, number];
    if (property === "scale") transform.scale = sampled as [number, number, number];
    if (property === "rotation") {
      transform.rotation = retargetSampledRotation(
        track,
        restTransform.rotation,
        sampled as Quat,
        jointIndex,
        options,
        diagnosticContext
      );
    }
    output[jointIndex] = transform;
  }
  return output;
}

function isSampleableTrackTarget(track: AnimationTrack): boolean {
  const hasJoint = track.joint !== undefined;
  const hasHumanBone = track.humanBone !== undefined;
  if (hasJoint === hasHumanBone) return false;
  if (hasJoint) return typeof track.joint === "string" && track.joint.length > 0;
  return typeof track.humanBone === "string" && track.humanBone.length > 0 && isHumanoidBoneName(track.humanBone);
}

export function sampleTime(clip: AnimationClip, timeSeconds: number, loop: boolean): number {
  if (!Number.isFinite(timeSeconds)) return 0;
  const duration = Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0;
  if (loop && duration > 0) return euclideanModulo(timeSeconds, duration);
  return clamp(timeSeconds, 0, duration);
}

export function sampleTrack(track: AnimationTrack, timeSeconds: number, options: TrackSampleOptions = {}): number[] {
  const property = normalizedTrackProperty(track.property);
  if (!property) throw new Error(`unsupported animation track property ${String(track.property)}`);
  const stride = trackStride(property);
  if (track.times.length === 0) return defaultTrackSample(property);
  if (timeSeconds <= track.times[0]!)
    return readTrackValue(track, 0, stride, property, options.diagnostics, options.diagnosticContext);
  const last = track.times.length - 1;
  if (timeSeconds >= track.times[last]!)
    return readTrackValue(track, last, stride, property, options.diagnostics, options.diagnosticContext);
  const lower = findLowerKey(track.times, timeSeconds);
  const upper = lower + 1;
  const start = track.times[lower]!;
  const end = track.times[upper]!;
  const t = end > start ? (timeSeconds - start) / (end - start) : 0;
  const a = readTrackValue(track, lower, stride, property, options.diagnostics, options.diagnosticContext);
  const b = readTrackValue(track, upper, stride, property, options.diagnostics, options.diagnosticContext);
  if (stride === 4) return slerpQuat(a as Quat, b as Quat, t);
  return lerpVec3(a as [number, number, number], b as [number, number, number], t);
}

/**
 * sampleTrack at one key of the track after the other, in order (`key` 1 and up): each key is read once, though it is
 * the end of one step and the start of the next. Times out of order are sampled one by one: the search for a key lands
 * where it lands.
 */
export function trackKeySampler(track: AnimationTrack): (key: number) => number[] {
  const property = normalizedTrackProperty(track.property);
  if (!property) throw new Error(`unsupported animation track property ${String(track.property)}`);
  const stride = trackStride(property);
  let ordered = true;
  for (let key = 1; key < track.times.length && ordered; key += 1) ordered = track.times[key]! >= track.times[key - 1]!;
  if (!ordered) return (key) => sampleTrack(track, track.times[key]!);
  let held = -1;
  let value: number[] = [];
  return (key) => {
    const { times } = track;
    const time = times[key]!;
    // The ends are read as they are; of keys at one time the first counts (findLowerKey).
    if (!(time > times[key - 1]!) || time <= times[0]! || time >= times[times.length - 1]!)
      return sampleTrack(track, time);
    const start = held === key - 1 ? value : readTrackValue(track, key - 1, stride, property);
    const end = readTrackValue(track, key, stride, property);
    held = key;
    value = end;
    // The way from one to the next ends at 1 exactly.
    if (stride === 4) return slerpQuat(start as Quat, end as Quat, 1);
    return lerpVec3(start as [number, number, number], end as [number, number, number], 1);
  };
}

export function findLowerKey(times: Float32Array, timeSeconds: number): number {
  let low = 1;
  let high = times.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (times[mid]! < timeSeconds) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

export function readTrackValue(
  track: AnimationTrack,
  keyIndex: number,
  stride: 3 | 4,
  property: NormalizedTrackProperty,
  diagnostics?: SampleRepairDiagnostic[],
  diagnosticContext?: Pick<SampleRepairDiagnostic, "track" | "joint" | "index">
): number[] {
  const offset = keyIndex * stride;
  if (stride === 4) {
    const { values } = track;
    const value: Quat = [
      values[offset] ?? 0,
      values[offset + 1] ?? 0,
      values[offset + 2] ?? 0,
      values[offset + 3] ?? 1
    ];
    pushRotationSampleRepairDiagnostic(diagnostics, diagnosticContext, track, value, keyIndex);
    const length = hasFiniteComponents(value, 4) ? quatLength(value[0], value[1], value[2], value[3]) : 0;
    if (length > EPSILON && Number.isFinite(length)) {
      return [value[0] / length, value[1] / length, value[2] / length, value[3] / length];
    }
    return normalizeQuat(value, rotationSampleFallback(track));
  }
  const fallback = defaultTrackSample(property);
  const values = fallback.map((value, index) => track.values[offset + index] ?? value);
  return repairVec3Sample(
    track,
    values as [number, number, number],
    fallback as [number, number, number],
    keyIndex,
    diagnostics,
    diagnosticContext
  );
}
