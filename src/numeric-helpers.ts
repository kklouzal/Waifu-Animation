export type NumericArray = ArrayLike<number>;
type Mat4 = Float32Array;
type Vec3 = [number, number, number];

type FiniteMat4Options = {
  requireIntegerLength?: boolean;
};

type CloneFiniteMat4Options = FiniteMat4Options & {
  fallback?: NumericArray | undefined;
};

const IDENTITY_MAT4_VALUES = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as const;

export function cloneFiniteMat4(matrix: NumericArray | undefined, options: CloneFiniteMat4Options = {}): Mat4 {
  if (isFiniteMat4(matrix, options)) return cloneMat4(matrix);
  if (isFiniteMat4(options.fallback, options)) return cloneMat4(options.fallback);
  return new Float32Array(IDENTITY_MAT4_VALUES);
}

export function cloneRequiredFiniteMat4(matrix: NumericArray | undefined, label: string): Mat4 {
  if (!matrix || matrix.length !== 16) throw new Error(`${label} must contain 16 values`);
  for (let index = 0; index < 16; index += 1) {
    if (!Number.isFinite(matrix[index])) throw new Error(`${label} values must be finite`);
  }
  return cloneMat4(matrix);
}

export function isFiniteMat4(
  matrix: NumericArray | undefined,
  options: FiniteMat4Options = {}
): matrix is NumericArray {
  if (!matrix || matrix.length < 16) return false;
  if (options.requireIntegerLength === true && !Number.isInteger(matrix.length)) return false;
  for (let index = 0; index < 16; index += 1) {
    if (!Number.isFinite(matrix[index])) return false;
  }
  return true;
}

export function cloneFiniteVec3(value: NumericArray | undefined, fallback: Vec3): Vec3 {
  const x = value?.[0];
  const y = value?.[1];
  const z = value?.[2];
  return [
    Number.isFinite(x) ? x! : fallback[0],
    Number.isFinite(y) ? y! : fallback[1],
    Number.isFinite(z) ? z! : fallback[2]
  ];
}

export function mat4Translation(matrix: NumericArray): Vec3 {
  return [finiteMat4Value(matrix, 12, 0), finiteMat4Value(matrix, 13, 0), finiteMat4Value(matrix, 14, 0)];
}

export function finiteMat4Value(matrix: NumericArray, index: number, fallback: number): number {
  const value = matrix[index];
  return Number.isFinite(value) ? value! : fallback;
}

export function finiteOr(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? value! : fallback;
}

export function finitePositive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Returns `value` when it is a positive safe integer, otherwise `fallback` unchanged. */
export function safePositiveIntegerOr(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value! > 0 ? value! : fallback;
}

/** Returns `value` when it is a non-negative safe integer, otherwise `fallback` unchanged. */
export function safeNonNegativeIntegerOr(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value! >= 0 ? value! : fallback;
}

/** Returns `value` when it is a positive safe integer, otherwise `fallback` floored and raised to at least 1. */
export function sanitizeSafePositiveInteger(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value! > 0 ? value! : Math.max(1, Math.floor(fallback));
}

/** Returns `value` when it is a non-negative safe integer, otherwise `fallback` floored and raised to at least 0. */
export function sanitizeSafeNonNegativeInteger(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value! >= 0 ? value! : Math.max(0, Math.floor(fallback));
}

/** Wraps a yaw angle to [-PI, PI); non-finite input maps to 0 and -0 is normalized to 0. */
export function wrapYaw(value: number): number {
  if (!Number.isFinite(value)) return 0;
  let yaw = ((((value + Math.PI) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) - Math.PI;
  if (Object.is(yaw, -0)) yaw = 0;
  return yaw;
}

/** Sums two clock values after clamping each to a finite non-negative number; saturates at Number.MAX_VALUE. */
export function addFiniteNonNegativeTime(a: number, b: number): number {
  const left = Number.isFinite(a) ? Math.max(0, a) : 0;
  const right = Number.isFinite(b) ? Math.max(0, b) : 0;
  const sum = left + right;
  return Number.isFinite(sum) ? sum : Number.MAX_VALUE;
}

function cloneMat4(matrix: NumericArray): Mat4 {
  return new Float32Array(Array.from({ length: 16 }, (_, index) => matrix[index]!));
}
