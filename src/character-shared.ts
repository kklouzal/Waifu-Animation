// Internal helpers shared by the character runtime modules; not part of the package root.
import type { CharacterControllerInput } from "./character-controller.js";
import { cloneVec3 } from "./math.js";

const MAX_ID_LENGTH = 160;

export function cloneControllerInput(input: CharacterControllerInput): CharacterControllerInput {
  const cloned: CharacterControllerInput = {};
  if (input.movement !== undefined) {
    const movement = input.movement;
    cloned.movement = {};
    if (movement.planarDirection !== undefined) cloned.movement.planarDirection = cloneVec3(movement.planarDirection);
    if (movement.magnitude !== undefined) cloned.movement.magnitude = movement.magnitude;
    if (movement.gait !== undefined) cloned.movement.gait = movement.gait;
    if (movement.facing !== undefined) {
      cloned.movement.facing = { ...movement.facing };
      if (movement.facing.direction !== undefined)
        cloned.movement.facing.direction = cloneVec3(movement.facing.direction);
    }
  }
  if (input.posture !== undefined) cloned.posture = { ...input.posture };
  if (input.jump !== undefined) cloned.jump = { ...input.jump };
  if (input.action !== undefined) cloned.action = { ...input.action };
  return cloned;
}

export function readSafeSequence(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0;
}

export function readBoundedId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH ? value : null;
}
