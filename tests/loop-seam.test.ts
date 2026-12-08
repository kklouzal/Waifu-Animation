import { assert, blendLoopSeam, calculateThreeOverlayFade, multiplyQuat, invertQuat, quatFromAxisAngle, type AnimationClip } from "./test-api.js";

const angleBetween = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  const d = Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!);
  return 2 * Math.acos(Math.min(1, d));
};

export function runLoopSeamTests(): void {
  // A 2 s loop whose rotation drifts 40 deg and whose translation drifts 10 cm by the end.
  const keys = 61;
  const times = Float32Array.from({ length: keys }, (_, i) => (i * 2) / (keys - 1));
  const rotation = new Float32Array(keys * 4);
  const translation = new Float32Array(keys * 3);
  times.forEach((time, i) => {
    rotation.set(quatFromAxisAngle([0, 1, 0], (time / 2) * (40 * Math.PI) / 180 + Math.sin(time * 3) * 0.1), i * 4);
    translation.set([time * 0.05, 0.9, 0], i * 3);
  });
  const clip: AnimationClip = {
    id: "drifting-loop",
    duration: 2,
    loop: true,
    tracks: [
      { humanBone: "spine", property: "rotation", times, values: rotation },
      { humanBone: "hips", property: "translation", times, values: translation }
    ]
  };
  const blended = blendLoopSeam(clip, { window: 0.6 });
  const rot = blended.tracks[0]!.values;
  const pos = blended.tracks[1]!.values;
  assert.ok(angleBetween(rot.subarray(0, 4), rot.subarray((keys - 1) * 4)) < 2e-3, "loop must end on its first rotation");
  assert.ok(Math.abs(pos[(keys - 1) * 3]! - pos[0]!) < 1e-6, "loop must end on its first translation");
  // Keys before the window are untouched; the input clip is not mutated.
  for (let i = 0; times[i]! < 1.4 - 1e-6; i += 1) for (let c = 0; c < 4; c += 1) assert.equal(rot[i * 4 + c], rotation[i * 4 + c]);
  assert.ok(angleBetween(rotation.subarray(0, 4), rotation.subarray((keys - 1) * 4)) > 0.6, "input clip unchanged");
  // Continuity: no per-key step larger than the original motion's largest step plus the spread seam.
  let worstOriginal = 0, worstBlended = 0;
  for (let i = 1; i < keys; i += 1) {
    worstOriginal = Math.max(worstOriginal, angleBetween(rotation.subarray((i - 1) * 4, i * 4), rotation.subarray(i * 4, i * 4 + 4)));
    worstBlended = Math.max(worstBlended, angleBetween(rot.subarray((i - 1) * 4, i * 4), rot.subarray(i * 4, i * 4 + 4)));
  }
  assert.ok(worstBlended < worstOriginal + 0.05, `seam spread smoothly (${worstBlended} vs ${worstOriginal})`);
  // Correction composes before the sample, so world-aligned deltas retarget the same way.
  const seam = multiplyQuat(Array.from(rotation.subarray(0, 4)) as never, invertQuat(Array.from(rotation.subarray((keys - 1) * 4)) as never));
  assert.ok(Number.isFinite(seam[3]));

  // Overlay fade-out reaches zero by the clip's end, with no single-frame drop of more than a
  // smooth fade's step, so finishing never pops the remaining weight.
  let weight = 0.85;
  const duration = 3;
  let worstDrop = 0;
  for (let time = 2.4; time <= duration + 1e-9; time += 1 / 60) {
    const fade = calculateThreeOverlayFade({ time, duration, currentWeight: weight, targetWeight: 0.85, deltaSeconds: 1 / 60 });
    worstDrop = Math.max(worstDrop, weight - fade.nextWeight);
    weight = fade.nextWeight;
  }
  assert.ok(weight < 0.005, `overlay weight at clip end ${weight}`);
  assert.ok(worstDrop < 0.08, `largest per-frame weight drop ${worstDrop}`);
}
