import type { AnimationClip, AnimationTrack } from "./clip-types.js";
import { clamp, invertQuat, multiplyQuat, normalizeQuat, slerpQuat, type Quat } from "./math.js";

export type LoopSeamOptions = {
  /** Seconds before the end over which the seam is spread (capped at a third of the clip). Default 1. */
  window?: number;
};

const IDENTITY: Quat = [0, 0, 0, 1];

/**
 * Makes a looping clip end exactly on its first pose. Captured loops rarely close: the last frame
 * can differ from the first by tens of degrees, which snaps on every wrap. The end-to-start
 * difference of each rotation and translation track is spread over the final `window` seconds
 * with a smoothstep, so motion stays continuous (position and velocity) through the wrap and the
 * rest of the clip is untouched. Rotations are corrected in each track's own value space, so the
 * result retargets exactly like the original. Returns a new clip; the input is not modified.
 */
export function blendLoopSeam(clip: AnimationClip, options: LoopSeamOptions = {}): AnimationClip {
  const duration = clip.duration;
  if (!(duration > 0)) return clip;
  const window = clamp(options.window ?? 1, 0, duration / 3);
  if (!(window > 0)) return clip;
  return { ...clip, tracks: clip.tracks.map((track) => blendTrackSeam(track, window)) };
}

function blendTrackSeam(track: AnimationTrack, window: number): AnimationTrack {
  const { times, values } = track;
  const count = times.length;
  if (count < 2) return track;
  // The wrap goes from the last key straight to the first, so the last key must land on it.
  const end = times[count - 1]!;
  const span = Math.min(window, end);
  const weight = (time: number) => {
    const t = span > 0 ? clamp((time - (end - span)) / span, 0, 1) : 1;
    return t * t * (3 - 2 * t);
  };
  const isRotation = track.property === "rotation" || track.property === "quaternion";
  const isTranslation = track.property === "translation" || track.property === "position";
  if (!isRotation && !isTranslation) return track;
  const stride = isRotation ? 4 : 3;
  if (values.length !== count * stride) return track;
  const last = (count - 1) * stride;
  const out = new Float32Array(values);
  if (isRotation) {
    const first: Quat = [values[0]!, values[1]!, values[2]!, values[3]!];
    const end: Quat = [values[last]!, values[last + 1]!, values[last + 2]!, values[last + 3]!];
    // Correction that carries the end pose onto the start pose, applied progressively.
    const seam = normalizeQuat(multiplyQuat(first, invertQuat(end)));
    for (let key = 0; key < count; key += 1) {
      const w = weight(times[key]!);
      if (w <= 0) continue;
      const offset = key * stride;
      const value: Quat = [out[offset]!, out[offset + 1]!, out[offset + 2]!, out[offset + 3]!];
      let corrected = normalizeQuat(multiplyQuat(slerpQuat(IDENTITY, seam, w), value));
      // Keep sign continuity with the previous key so interpolation takes the short path.
      if (key > 0) {
        const previous = (key - 1) * stride;
        const dot =
          corrected[0] * out[previous]! +
          corrected[1] * out[previous + 1]! +
          corrected[2] * out[previous + 2]! +
          corrected[3] * out[previous + 3]!;
        if (dot < 0) corrected = [-corrected[0], -corrected[1], -corrected[2], -corrected[3]];
      }
      out.set(corrected, offset);
    }
  } else {
    const delta = [values[0]! - values[last]!, values[1]! - values[last + 1]!, values[2]! - values[last + 2]!];
    for (let key = 0; key < count; key += 1) {
      const w = weight(times[key]!);
      if (w <= 0) continue;
      const offset = key * stride;
      for (let axis = 0; axis < 3; axis += 1) out[offset + axis] = out[offset + axis]! + delta[axis]! * w;
    }
  }
  return { ...track, values: out };
}
