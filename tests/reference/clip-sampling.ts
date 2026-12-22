import { type Quat, clamp, lerpVec3, slerpQuat } from "../../src/math.js";
import {
  defaultTrackSample,
  normalizedTrackProperty,
  trackStride,
  type AnimationClip,
  type AnimationTrack,
  type SampleOptions,
  type SampleRatioOptions
} from "../../src/clip-internal.js";
import {
  findLowerKey,
  readTrackValue,
  sampleClipToPoseAtResolvedTime,
  sampleTime,
  sampleTrack,
  type TrackSampleOptions
} from "../../src/clip-sampling.js";
import type { Pose } from "../../src/pose.js";
import type { Skeleton } from "../../src/skeleton.js";

// Coherent-forward scalar sampling context: a differential reference for the retained WASM sampling cache.
// Stateless sampling (`sampleClipToPose`, `sampleTrack`, `sampleTime`) is shared with offline tooling in src/clip-sampling.ts.

type AnimationSamplingMode = "reset" | "coherent-forward" | "seek";

function readClipTimeRatio(clip: AnimationClip, time: number): number {
  if (!Number.isFinite(clip.duration) || clip.duration <= 0) return 0;
  return clamp(Number.isFinite(time) ? time / clip.duration : 0, 0, 1);
}

type AnimationSamplingContextSnapshot = {
  clipId: string | null;
  ratio: number;
  time: number;
  maxTracks: number;
  trackCount: number;
  sampleCount: number;
  invalidationCount: number;
  lastMode: AnimationSamplingMode;
  reusedTrackCount: number;
  advancedTrackCount: number;
  searchedTrackCount: number;
};

export function sampleClipToPoseAtRatio(
  skeleton: Skeleton,
  clip: AnimationClip,
  ratio: number,
  options: SampleRatioOptions = {}
): Pose {
  return sampleClipToPoseAtResolvedTime(skeleton, clip, sampleRatioToTime(clip, ratio), options);
}

export function sampleClipToPoseWithContext(
  skeleton: Skeleton,
  clip: AnimationClip,
  timeSeconds: number,
  context: AnimationSamplingContext,
  options: SampleOptions = {}
): Pose {
  const time = sampleTime(clip, timeSeconds, options.loop ?? clip.loop ?? false);
  context.beginSample(clip, time, readClipTimeRatio(clip, time));
  return sampleClipToPoseAtResolvedTime(
    skeleton,
    clip,
    time,
    options,
    (track, trackIndex, sampledTime, sampleOptions) =>
      context.sampleTrack(trackIndex, track, sampledTime, sampleOptions)
  );
}

function sampleRatioToTime(clip: AnimationClip, ratio: number): number {
  const duration = Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0;
  return clamp(Number.isFinite(ratio) ? ratio : 0, 0, 1) * duration;
}

export class AnimationSamplingContext {
  private lowerKeys = new Int32Array(0);
  private clip: AnimationClip | null = null;
  private signature = "";
  private invalid = true;
  private ratio = 0;
  private time = 0;
  private trackCount = 0;
  private sampleCount = 0;
  private invalidationCount = 0;
  private lastMode: AnimationSamplingMode = "reset";
  private reusedTrackCount = 0;
  private advancedTrackCount = 0;
  private searchedTrackCount = 0;

  constructor(maxTracks = 0) {
    this.resize(maxTracks);
  }

  get maxTracks(): number {
    return this.lowerKeys.length;
  }

  resize(maxTracks: number): void {
    const size = Math.max(0, Math.ceil(finiteTrackCount(maxTracks)));
    if (size === this.lowerKeys.length) return;
    this.lowerKeys = new Int32Array(size);
    this.lowerKeys.fill(-1);
    this.invalidate();
  }

  invalidate(): void {
    if (!this.invalid || this.clip !== null) this.invalidationCount += 1;
    this.invalid = true;
    this.clip = null;
    this.signature = "";
    this.lowerKeys.fill(-1);
  }

  snapshot(): AnimationSamplingContextSnapshot {
    return {
      clipId: this.clip?.id ?? null,
      ratio: this.ratio,
      time: this.time,
      maxTracks: this.maxTracks,
      trackCount: this.trackCount,
      sampleCount: this.sampleCount,
      invalidationCount: this.invalidationCount,
      lastMode: this.lastMode,
      reusedTrackCount: this.reusedTrackCount,
      advancedTrackCount: this.advancedTrackCount,
      searchedTrackCount: this.searchedTrackCount
    };
  }

  sampleTime(skeleton: Skeleton, clip: AnimationClip, timeSeconds: number, options: SampleOptions = {}): Pose {
    return sampleClipToPoseWithContext(skeleton, clip, timeSeconds, this, options);
  }

  sampleRatio(skeleton: Skeleton, clip: AnimationClip, ratio: number, options: SampleRatioOptions = {}): Pose {
    const time = sampleRatioToTime(clip, ratio);
    this.beginSample(clip, time, readClipTimeRatio(clip, time));
    return sampleClipToPoseAtResolvedTime(
      skeleton,
      clip,
      time,
      options,
      (track, trackIndex, sampledTime, sampleOptions) => this.sampleTrack(trackIndex, track, sampledTime, sampleOptions)
    );
  }

  beginSample(clip: AnimationClip, time: number, ratio: number): void {
    if (clip.tracks.length > this.maxTracks) this.resize(clip.tracks.length);
    const signature = animationSamplingSignature(clip);
    const animationChanged = this.clip !== clip || this.signature !== signature;
    const reset = this.invalid || animationChanged;
    if (animationChanged && this.clip !== null && !this.invalid) this.invalidationCount += 1;

    this.lastMode = reset ? "reset" : time < this.time ? "seek" : "coherent-forward";
    this.reusedTrackCount = 0;
    this.advancedTrackCount = 0;
    this.searchedTrackCount = 0;
    if (reset) this.lowerKeys.fill(-1);

    this.clip = clip;
    this.signature = signature;
    this.invalid = false;
    this.time = time;
    this.ratio = ratio;
    this.trackCount = clip.tracks.length;
    this.sampleCount += 1;
  }

  sampleTrack(
    trackIndex: number,
    track: AnimationTrack,
    timeSeconds: number,
    options: TrackSampleOptions = {}
  ): number[] {
    const property = normalizedTrackProperty(track.property);
    if (!property) throw new Error(`unsupported animation track property ${String(track.property)}`);
    const stride = trackStride(property);
    if (track.times.length === 0) return defaultTrackSample(property);
    if (trackIndex < 0 || trackIndex >= this.maxTracks) {
      return sampleTrack(track, timeSeconds, options);
    }
    if (timeSeconds <= track.times[0]!) {
      this.lowerKeys[trackIndex] = 0;
      return readTrackValue(track, 0, stride, property, options.diagnostics, options.diagnosticContext);
    }
    const last = track.times.length - 1;
    if (timeSeconds >= track.times[last]!) {
      this.lowerKeys[trackIndex] = Math.max(0, last - 1);
      return readTrackValue(track, last, stride, property, options.diagnostics, options.diagnosticContext);
    }

    const lower = this.resolveLowerKey(trackIndex, track.times, timeSeconds);
    const upper = lower + 1;
    const start = track.times[lower]!;
    const end = track.times[upper]!;
    const t = end > start ? (timeSeconds - start) / (end - start) : 0;
    const a = readTrackValue(track, lower, stride, property, options.diagnostics, options.diagnosticContext);
    const b = readTrackValue(track, upper, stride, property, options.diagnostics, options.diagnosticContext);
    if (stride === 4) return slerpQuat(a as Quat, b as Quat, t);
    return lerpVec3(a as [number, number, number], b as [number, number, number], t);
  }

  private resolveLowerKey(trackIndex: number, times: Float32Array, timeSeconds: number): number {
    const lastLower = times.length - 2;
    const cached = this.lowerKeys[trackIndex] ?? -1;
    if (this.lastMode === "coherent-forward" && cached >= 0 && cached <= lastLower && timeSeconds >= times[cached]!) {
      let lower = cached;
      while (lower < lastLower && timeSeconds > times[lower + 1]!) lower += 1;
      this.lowerKeys[trackIndex] = lower;
      if (lower === cached) this.reusedTrackCount += 1;
      else this.advancedTrackCount += 1;
      return lower;
    }

    this.searchedTrackCount += 1;
    const lower = findLowerKey(times, timeSeconds);
    this.lowerKeys[trackIndex] = lower;
    return lower;
  }
}

function finiteTrackCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function animationSamplingSignature(clip: AnimationClip): string {
  return [
    clip.id,
    clip.duration,
    clip.loop === true ? 1 : 0,
    clip.tracks.length,
    ...clip.tracks.map(
      (track) =>
        `${track.joint ?? ""}/${track.humanBone ?? ""}/${track.property}/${track.times.length}/${track.values.length}`
    )
  ].join("|");
}
