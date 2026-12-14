import type { PackedRuntimeAnimation } from "./packed-runtime.js";
import type { Skeleton } from "./skeleton.js";

/**
 * Packed animations validated for a skeleton by code that owns them (the builder, a backend's prepared clips) until the
 * next asset from them takes the mark: that asset skips validating them again. Internal: the package does not export it.
 */
const validatedFor = new WeakMap<PackedRuntimeAnimation, Skeleton>();

export function markPackedAnimationValidated(animation: PackedRuntimeAnimation, skeleton: Skeleton): void {
  validatedFor.set(animation, skeleton);
}

/** Whether `animation` carries a mark for `skeleton`; the mark is consumed either way. */
export function takePackedAnimationValidation(animation: PackedRuntimeAnimation, skeleton: Skeleton): boolean {
  const marked = validatedFor.get(animation);
  validatedFor.delete(animation);
  return marked === skeleton;
}
