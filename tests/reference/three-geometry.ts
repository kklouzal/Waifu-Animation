import type { BufferGeometry } from "three";
import { BufferAttribute, Float32BufferAttribute, InterleavedBufferAttribute } from "three";
import { finiteOr } from "../../src/numeric-helpers.js";
import { skinVertices } from "./skinning.js";
import { type SkinningJob, type SkinningNumericArray, type SkinningResult } from "../../src/skinning.js";
import { type ThreeSkinningAttributeNames } from "../../src/three-geometry.js";

type ThreeSkinningJobFields = Omit<
  SkinningJob,
  "positions" | "normals" | "tangents" | "outPositions" | "outNormals" | "outTangents"
>;

type ThreeSkinningBufferGeometryOptions = ThreeSkinningJobFields & {
  /** Optional bind/rest geometry to read from while writing skinned output into the target geometry. */
  sourceGeometry?: BufferGeometry;
  /** Geometry that receives skinned attributes. Defaults to the geometry passed to the helper. */
  targetGeometry?: BufferGeometry;
  attributeNames?: ThreeSkinningAttributeNames;
  includeNormals?: boolean;
  includeTangents?: boolean;
  markNeedsUpdate?: boolean;
  updateBounds?: boolean;
};

type ThreeSkinningBufferGeometryResult = SkinningResult & {
  geometry: BufferGeometry;
  attributes: {
    position: BufferAttribute;
    normal?: BufferAttribute;
    tangent?: BufferAttribute;
  };
};

const DEFAULT_THREE_SKINNING_ATTRIBUTE_NAMES = {
  position: "position",
  normal: "normal",
  tangent: "tangent"
} as const;
const MAX_THREE_ATTRIBUTE_COMPONENTS = 16_777_216;

export function skinThreeBufferGeometry(
  geometry: BufferGeometry,
  options: ThreeSkinningBufferGeometryOptions = {}
): ThreeSkinningBufferGeometryResult {
  const sourceGeometry = options.sourceGeometry ?? geometry;
  const targetGeometry = options.targetGeometry ?? geometry;
  const names = resolveThreeSkinningAttributeNames(options.attributeNames);
  const sourcePosition = requireThreeVec3Attribute(sourceGeometry, names.position, "source position");
  const sourceNormal = getThreeVec3Attribute(sourceGeometry, names.normal);
  const includeNormals = options.includeNormals ?? sourceNormal !== undefined;
  const sourceTangent = getThreeVec3Attribute(sourceGeometry, names.tangent);
  const includeTangents = (options.includeTangents ?? sourceTangent !== undefined) && includeNormals;
  const resolvedVertexCount = resolveThreeSkinningVertexCount(options.vertexCount, sourcePosition.count);
  const targetPosition = ensureThreeFloatVecAttribute(targetGeometry, names.position, resolvedVertexCount, 3);
  const targetNormal =
    includeNormals && sourceNormal
      ? ensureThreeFloatVecAttribute(targetGeometry, names.normal, resolvedVertexCount, 3)
      : undefined;
  const tangentItemSize = Math.max(
    3,
    sourceTangent?.itemSize ?? 4,
    getThreeVec3Attribute(targetGeometry, names.tangent)?.itemSize ?? 0
  );
  const targetTangent =
    includeTangents && sourceTangent
      ? ensureThreeFloatVecAttribute(targetGeometry, names.tangent, resolvedVertexCount, tangentItemSize)
      : undefined;
  const {
    sourceGeometry: _sourceGeometry,
    targetGeometry: _targetGeometry,
    attributeNames: _attributeNames,
    includeNormals: _includeNormals,
    includeTangents: _includeTangents,
    markNeedsUpdate,
    updateBounds,
    ...skinningFields
  } = options;
  const skinningJob: SkinningJob = {
    ...skinningFields,
    vertexCount: skinningFields.vertexCount ?? resolvedVertexCount,
    positions: threeAttributeSkinningInput(sourcePosition),
    outPositions: threeAttributeSkinningOutput(targetPosition)
  };

  if (sourceNormal && targetNormal) {
    skinningJob.normals = threeAttributeSkinningInput(sourceNormal);
    skinningJob.outNormals = threeAttributeSkinningOutput(targetNormal);
  }
  if (sourceTangent && targetTangent && skinningJob.normals) {
    skinningJob.tangents = threeAttributeSkinningInput(sourceTangent);
    skinningJob.outTangents = threeAttributeSkinningOutput(targetTangent);
  }

  const result = skinVertices(skinningJob);
  if (sourceTangent && targetTangent) copyThreeAttributeRemainder(sourceTangent, targetTangent, resolvedVertexCount, 3);
  markThreeAttributeUpdated(targetPosition, markNeedsUpdate);
  if (targetNormal) markThreeAttributeUpdated(targetNormal, markNeedsUpdate);
  if (targetTangent) markThreeAttributeUpdated(targetTangent, markNeedsUpdate);
  if (updateBounds ?? true) {
    targetGeometry.computeBoundingBox();
    targetGeometry.computeBoundingSphere();
  }

  const attributes: ThreeSkinningBufferGeometryResult["attributes"] = { position: targetPosition };
  if (targetNormal) attributes.normal = targetNormal;
  if (targetTangent) attributes.tangent = targetTangent;
  return { ...result, geometry: targetGeometry, attributes };
}

type ThreeReadableAttribute = BufferAttribute | InterleavedBufferAttribute;

function resolveThreeSkinningAttributeNames(
  names: ThreeSkinningAttributeNames | undefined
): Required<ThreeSkinningAttributeNames> {
  return {
    position: names?.position ?? DEFAULT_THREE_SKINNING_ATTRIBUTE_NAMES.position,
    normal: names?.normal ?? DEFAULT_THREE_SKINNING_ATTRIBUTE_NAMES.normal,
    tangent: names?.tangent ?? DEFAULT_THREE_SKINNING_ATTRIBUTE_NAMES.tangent
  };
}

function getThreeReadableAttribute(
  geometry: BufferGeometry | undefined,
  name: string
): ThreeReadableAttribute | undefined {
  const attribute = geometry?.getAttribute(name);
  return attribute instanceof BufferAttribute || attribute instanceof InterleavedBufferAttribute
    ? attribute
    : undefined;
}

function getThreeBufferAttribute(geometry: BufferGeometry | undefined, name: string): BufferAttribute | undefined {
  const attribute = getThreeReadableAttribute(geometry, name);
  return attribute instanceof BufferAttribute ? attribute : undefined;
}

function getThreeVec3Attribute(geometry: BufferGeometry | undefined, name: string): ThreeReadableAttribute | undefined {
  const attribute = getThreeReadableAttribute(geometry, name);
  return attribute && Number.isSafeInteger(attribute.itemSize) && attribute.itemSize >= 3 ? attribute : undefined;
}

function requireThreeVec3Attribute(geometry: BufferGeometry, name: string, label: string): ThreeReadableAttribute {
  const attribute = getThreeVec3Attribute(geometry, name);
  if (!attribute)
    throw new Error(
      `three skinning ${label} attribute '${name}' must be a BufferAttribute or InterleavedBufferAttribute with itemSize >= 3`
    );
  return attribute;
}

function ensureThreeFloatVecAttribute(
  geometry: BufferGeometry,
  name: string,
  vertexCount: number,
  preferredItemSize: number
): BufferAttribute {
  const existing = getThreeBufferAttribute(geometry, name);
  const readableExisting = getThreeReadableAttribute(geometry, name);
  const itemSize = Math.max(3, preferredItemSize, readableExisting?.itemSize ?? 0);
  const requiredLength = vertexCount * itemSize;
  if (
    !Number.isSafeInteger(itemSize) ||
    !Number.isSafeInteger(requiredLength) ||
    requiredLength > MAX_THREE_ATTRIBUTE_COMPONENTS
  ) {
    throw new RangeError("three skinning attribute range exceeds safe array bounds");
  }
  if (
    existing &&
    existing.array instanceof Float32Array &&
    existing.itemSize >= itemSize &&
    existing.count >= vertexCount
  )
    return existing;
  const attribute = new Float32BufferAttribute(new Float32Array(requiredLength), itemSize);
  geometry.setAttribute(name, attribute);
  return attribute;
}

function threeAttributeSkinningInput(attribute: ThreeReadableAttribute): {
  data: SkinningNumericArray;
  offset: number;
  stride: number;
} {
  if (attribute instanceof BufferAttribute && attribute.array instanceof Float32Array && !attribute.normalized) {
    return { data: attribute.array, offset: 0, stride: attribute.itemSize };
  }
  if (
    attribute instanceof InterleavedBufferAttribute &&
    attribute.data.array instanceof Float32Array &&
    !attribute.normalized
  ) {
    return { data: attribute.data.array, offset: attribute.offset, stride: attribute.data.stride };
  }
  const data = flattenThreeAttribute(attribute);
  return { data, offset: 0, stride: attribute.itemSize };
}

function threeAttributeSkinningOutput(attribute: BufferAttribute): {
  data: Float32Array;
  offset: number;
  stride: number;
} {
  if (!(attribute.array instanceof Float32Array))
    throw new Error("three skinning output attributes must use Float32Array buffers");
  return { data: attribute.array, offset: 0, stride: attribute.itemSize };
}

function copyThreeAttributeRemainder(
  source: ThreeReadableAttribute,
  target: BufferAttribute,
  vertexCount: number,
  startComponent: number
): void {
  if (!(target.array instanceof Float32Array)) return;
  const componentCount = Math.min(source.itemSize, target.itemSize);
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    const targetBase = vertex * target.itemSize;
    for (let component = startComponent; component < componentCount; component += 1) {
      target.array[targetBase + component] = finiteOr(
        readThreeAttributeComponent(source, vertex, component),
        component === 3 ? 1 : 0
      );
    }
  }
}

function markThreeAttributeUpdated(attribute: BufferAttribute, markNeedsUpdate: boolean | undefined): void {
  if (markNeedsUpdate ?? true) attribute.needsUpdate = true;
}

function resolveThreeSkinningVertexCount(value: number | undefined, fallback: number): number {
  const available = sanitizeThreeAttributeCount(fallback);
  if (value === undefined) return available;
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, available) : 0;
}

function readThreeAttributeComponent(
  attribute: ThreeReadableAttribute,
  vertex: number,
  component: number
): number | undefined {
  if (vertex < 0 || vertex >= attribute.count || component < 0 || component >= attribute.itemSize) return undefined;
  if (component === 0) return attribute.getX(vertex);
  if (component === 1) return attribute.getY(vertex);
  if (component === 2) return attribute.getZ(vertex);
  if (component === 3) return attribute.getW(vertex);
  return attribute.getComponent(vertex, component);
}

function flattenThreeAttribute(attribute: ThreeReadableAttribute): Float32Array {
  const count = sanitizeThreeAttributeCount(attribute.count);
  const itemSize = Number.isSafeInteger(attribute.itemSize) && attribute.itemSize >= 3 ? attribute.itemSize : 3;
  const requiredLength = count * itemSize;
  if (!Number.isSafeInteger(requiredLength) || requiredLength > MAX_THREE_ATTRIBUTE_COMPONENTS) {
    throw new RangeError("three attribute range exceeds safe array bounds");
  }
  const data = new Float32Array(requiredLength);
  for (let vertex = 0; vertex < count; vertex += 1) {
    const base = vertex * itemSize;
    for (let component = 0; component < itemSize; component += 1) {
      data[base + component] = finiteOr(
        readThreeAttributeComponent(attribute, vertex, component),
        component === 3 ? 1 : 0
      );
    }
  }
  return data;
}

function sanitizeThreeAttributeCount(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number.isSafeInteger(value) && value >= 0 ? value : Math.max(0, Math.floor(value));
}
