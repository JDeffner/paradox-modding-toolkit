import { child, MAX_BYTES, MAX_STRING, MeshDecodeError, Reader, type Node } from "./binary";
export { MeshDecodeError } from "./binary";
export { decodeAnimation, type DecodedAnimation, type AnimationTrack } from "./animation";

/**
 * Read-only binary PDX mesh decoder. Format reference: ross-g's IO PDX MESH,
 * https://github.com/ross-g/io_pdx_mesh/blob/master/pdx_data.py (GPL-3.0).
 * Independently implemented against its documented records and installed game files.
 * Geometry stays in the file's native coordinates, winding and UV convention.
 */
export interface MeshBounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface MeshMaterial {
  shader?: string;
  textures: Record<string, string>;
  properties: Record<string, string | number[]>;
}

export interface MeshSkin {
  /** Recorded maximum active influences; arrays can have additional unused slots. */
  influences: number;
  stride: number;
  boneIndices: Int32Array;
  weights: Float32Array;
}

export interface MeshPart {
  name: string;
  positions: Float32Array;
  normals?: Float32Array;
  tangents?: Float32Array;
  /** Channel index is preserved; absent channels are empty arrays. */
  uvs: Float32Array[];
  indices: Uint32Array;
  material?: MeshMaterial;
  skin?: MeshSkin;
  bounds: MeshBounds;
  declaredBounds?: MeshBounds;
  boundingSphere?: number[];
}

export interface MeshBone {
  name: string;
  index: number;
  parent?: number;
  /** Column-major 3 by 4 inverse world-space matrix, translation at indices 9..11. */
  inverseBindTransform?: number[];
}

export interface MeshShape {
  name: string;
  lod: number;
  parts: MeshPart[];
  skeleton: MeshBone[];
}

export interface MeshLocator {
  name: string;
  parent?: string;
  position?: number[];
  rotation?: number[];
  /** Column-major 4 by 4 matrix. The upstream importer applies the parent bind transform when pa exists. */
  transform?: number[];
}

export interface DecodedMesh {
  /** Raw pdxasset values; their version semantics are not formally documented. */
  version: number[];
  shapes: MeshShape[];
  lodPercentages: number[];
  lodDistances: number[];
  locators: MeshLocator[];
  bounds: MeshBounds;
}

function boundsOf(positions: Float32Array): MeshBounds {
  const bounds: MeshBounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3;
    bounds.min[axis] = Math.min(bounds.min[axis], positions[i]);
    bounds.max[axis] = Math.max(bounds.max[axis], positions[i]);
  }
  return bounds;
}

function materialOf(reader: Reader, node: Node): MeshMaterial {
  const textures: Record<string, string> = Object.create(null) as Record<string, string>;
  const properties: Record<string, string | number[]> = Object.create(null) as Record<
    string,
    string | number[]
  >;
  for (const [key, property] of node.properties) {
    if (property.type === "s") {
      properties[key] = property.string!;
      if (key !== "shader") textures[key] = property.string!;
    } else {
      if (property.count > MAX_STRING)
        reader.fail("Material property exceeds the preview limit", property.offset);
      properties[key] = Array.from(reader.numbers(node, key, property.type)!);
    }
  }
  return { shader: reader.string(node, "shader"), textures, properties };
}

function partOf(reader: Reader, node: Node, name: string): MeshPart {
  const positions = reader.floats(node, "p", true)!;
  if (!positions.length || positions.length % 3)
    reader.fail("Positions must contain complete vertices", node.offset);
  const vertexCount = positions.length / 3;
  const triangles = reader.ints(node, "tri", true)!;
  if (!triangles.length || triangles.length % 3)
    reader.fail("Indices must contain complete triangles", node.offset);
  for (let i = 0; i < triangles.length; i++) {
    if (triangles[i] < 0 || triangles[i] >= vertexCount) {
      reader.fail(
        `Triangle index ${triangles[i]} is outside ${vertexCount} vertices`,
        node.properties.get("tri")!.offset + i * 4
      );
    }
  }
  // Reuse the bounded integer allocation, with no second copy for unsigned indices.
  const indices = new Uint32Array(triangles.buffer);
  const normals = reader.floats(node, "n");
  const tangents = reader.floats(node, "ta");
  if (normals && normals.length !== positions.length)
    reader.fail("Normal count does not match vertices", node.offset);
  if (tangents && tangents.length !== vertexCount * 4)
    reader.fail("Tangent count does not match vertices", node.offset);
  const uvs: Float32Array[] = [];
  for (let channel = 0; channel < 4; channel++) {
    const uv = reader.floats(node, `u${channel}`);
    if (!uv) continue;
    if (uv.length !== vertexCount * 2)
      reader.fail(`UV channel ${channel} does not match vertices`, node.offset);
    while (uvs.length < channel) uvs.push(new Float32Array());
    uvs.push(uv);
  }
  const part: MeshPart = { name, positions, normals, tangents, uvs, indices, bounds: boundsOf(positions) };
  const material = child(reader, node, "material");
  if (material) part.material = materialOf(reader, material);
  const aabb = child(reader, node, "aabb");
  if (aabb) {
    const min = reader.vector(aabb, "min", 3);
    const max = reader.vector(aabb, "max", 3);
    if (!min || !max || min.some((value, axis) => value > max[axis]))
      reader.fail("Invalid mesh bounding box", aabb.offset);
    part.declaredBounds = { min: min as MeshBounds["min"], max: max as MeshBounds["max"] };
  }
  part.boundingSphere = reader.vector(node, "boundingsphere", 4);
  if (part.boundingSphere && part.boundingSphere[3] < 0)
    reader.fail("Negative bounding sphere radius", node.offset);
  const skin = child(reader, node, "skin");
  if (skin) {
    const influences = reader.scalar(skin, "bones", true)!;
    const boneIndices = reader.ints(skin, "ix", true)!;
    const weights = reader.floats(skin, "w", true)!;
    const stride = boneIndices.length / vertexCount;
    if (
      !Number.isInteger(stride) ||
      stride < 1 ||
      stride > 4 ||
      influences < 1 ||
      influences > stride ||
      weights.length !== boneIndices.length
    ) {
      reader.fail("Skin arrays do not match vertices or influence count", skin.offset);
    }
    for (let i = 0; i < weights.length; i++) {
      // Installed portrait files contain tiny negative roundoff weights. Preserve
      // authored weights; finite values and valid referenced indices suffice here.
      if (boneIndices[i] < -1 || (weights[i] > 0 && boneIndices[i] < 0))
        reader.fail("Invalid bone weight or index", skin.offset);
    }
    part.skin = { influences, stride, boneIndices, weights };
  }
  return part;
}

function skeletonOf(reader: Reader, node: Node | undefined): MeshBone[] {
  if (!node) return [];
  const bones = node.children.map((bone): MeshBone => ({
    name: bone.name,
    index: reader.scalar(bone, "ix", true)!,
    parent: reader.scalar(bone, "pa"),
    inverseBindTransform: reader.vector(bone, "tx", 12),
  }));
  const byIndex = new Map<number, MeshBone>();
  for (const bone of bones) {
    if (bone.index < 0 || byIndex.has(bone.index))
      reader.fail("Invalid or duplicate bone index", node.offset);
    byIndex.set(bone.index, bone);
  }
  const finished = new Set<number>();
  for (const bone of bones) {
    const path = new Set<number>();
    let current: MeshBone | undefined = bone;
    while (current && !finished.has(current.index)) {
      if (path.has(current.index)) reader.fail("Cyclic skeleton parents", node.offset);
      path.add(current.index);
      if (current.parent === undefined) break;
      const parent = byIndex.get(current.parent);
      if (!parent) reader.fail(`Missing parent bone ${current.parent}`, node.offset);
      current = parent;
    }
    for (const index of path) finished.add(index);
  }
  return bones;
}

/** Decode binary @@b@ meshes. Throws MeshDecodeError for unsupported or malformed input. */
export function decodeMesh(bytes: Uint8Array): DecodedMesh {
  if (bytes.length > MAX_BYTES) throw new MeshDecodeError("Mesh exceeds the 128 MiB preview limit", 0);
  if (bytes.length < 4 || bytes[0] !== 64 || bytes[1] !== 64 || bytes[2] !== 98 || bytes[3] !== 64) {
    throw new MeshDecodeError("Unsupported mesh header; expected binary @@b@", 0);
  }
  const reader = new Reader(bytes);
  const root = reader.tree();
  const versionProperty = root.properties.get("pdxasset");
  if (versionProperty && (versionProperty.count < 1 || versionProperty.count > 16))
    reader.fail("Invalid pdxasset value count", versionProperty.offset);
  const version = Array.from(reader.ints(root, "pdxasset", true)!);
  const object = child(reader, root, "object") ?? reader.fail("Missing mesh object", 4);
  for (const key of ["lodperc", "loddist"]) {
    const property = object.properties.get(key);
    if (property && property.count > MAX_STRING)
      reader.fail("LOD list exceeds the preview limit", property.offset);
  }
  const shapes = object.children.map((shape): MeshShape => {
    const lod = reader.scalar(shape, "lod") ?? 0;
    if (lod < 0) reader.fail("Negative mesh LOD level", shape.offset);
    return {
      name: shape.name,
      lod,
      parts: shape.children
        .filter((node) => node.name === "mesh")
        .map((node, index) => partOf(reader, node, `${shape.name}:${index}`)),
      skeleton: skeletonOf(reader, child(reader, shape, "skeleton")),
    };
  });
  const parts = shapes.flatMap((shape) => shape.parts);
  if (!parts.length) reader.fail("Mesh contains no triangle geometry", object.offset);
  const bounds: MeshBounds = { min: [...parts[0].bounds.min], max: [...parts[0].bounds.max] };
  for (const part of parts) {
    for (let axis = 0; axis < 3; axis++) {
      bounds.min[axis] = Math.min(bounds.min[axis], part.bounds.min[axis]);
      bounds.max[axis] = Math.max(bounds.max[axis], part.bounds.max[axis]);
    }
  }
  const locators =
    child(reader, root, "locator")?.children.map((node): MeshLocator => ({
      name: node.name,
      parent: reader.string(node, "pa"),
      position: reader.vector(node, "p", 3),
      rotation: reader.vector(node, "q", 4),
      transform: reader.vector(node, "tx", 16),
    })) ?? [];
  return {
    version,
    shapes,
    lodPercentages: Array.from(reader.floats(object, "lodperc") ?? []),
    lodDistances: Array.from(reader.floats(object, "loddist") ?? []),
    locators,
    bounds,
  };
}
