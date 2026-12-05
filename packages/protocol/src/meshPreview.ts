import type { ParticlePreviewEffect } from "./particlePreview";

/** Read-only mesh inspection. Geometry remains in the source coordinate system. */
export const meshPreviewRequest = "paradox/meshPreview";
export const meshUsagesRequest = "paradox/meshUsages";

export interface MeshSource {
  uri: string;
  line: number;
  character: number;
  name: string;
}

export interface MeshResource {
  reference: string;
  fsPath?: string;
  origin?: string;
  error?: string;
}

export interface MeshTexture extends MeshResource {
  slot: string;
  /** Added by the rich client after decoding the resolved texture. */
  imageUri?: string;
}

export interface MeshPreviewPart {
  id: string;
  name: string;
  lod: number;
  positions: number[];
  normals?: number[];
  uvs: number[][];
  indices: number[];
  skin?: { skeleton: number; stride: number; boneIndices: number[]; weights: number[] };
  shader?: string;
  textures: MeshTexture[];
  source?: MeshSource;
  warnings: MeshPreviewWarning[];
}

export interface MeshPreviewWarning {
  kind: "missing" | "unsupported" | "approximation";
  message: string;
}

export interface MeshAnimationTrack {
  name: string;
  translation: number[];
  rotation: number[];
  scale: number[];
  /** Frame-major local transforms. Absent channels use their constant value above. */
  translations?: number[];
  rotations?: number[];
  scales?: number[];
}

export interface MeshAnimationClip {
  id: string;
  fps: number;
  frameCount: number;
  tracks: MeshAnimationTrack[];
}

export interface MeshAnimation {
  id: string;
  label?: string;
  kind: "animation" | "additive_animation";
  resource: MeshResource;
  source?: MeshSource;
}

/** Export namespaces may differ between the mesh and its clip. Never guess between equal leaf names. */
export function matchAnimationBone(
  name: string,
  bones: readonly string[]
): { name?: string; error?: string } {
  if (bones.includes(name)) return { name };
  const leaf = name.slice(name.lastIndexOf(":") + 1);
  const matches = bones.filter((bone) => bone.slice(bone.lastIndexOf(":") + 1) === leaf);
  if (matches.length === 1) return { name: matches[0] };
  if (matches.length > 1) return { error: `Animation track '${name}' matches several bones.` };
  return {};
}

export interface MeshPreviewScene {
  name: string;
  mesh: MeshResource;
  source?: MeshSource;
  scale: number;
  parts: MeshPreviewPart[];
  skeletons: {
    name: string;
    bones: { name: string; index: number; parent?: number; inverseBindTransform?: number[] }[];
  }[];
  locators: {
    name: string;
    parent?: string;
    position?: number[];
    rotation?: number[];
    transform?: number[];
  }[];
  attachments: { locator: string; entity: string; source?: MeshSource; status: string }[];
  warnings: MeshPreviewWarning[];
  /** Source URIs used by clients to refresh after file changes. */
  dependencies: string[];
  animations?: MeshAnimation[];
  animation?: MeshAnimationClip;
  particles?: ParticlePreviewEffect;
}

export interface MeshPreviewParams {
  uri: string;
  /** Select a named pdxmesh/entity when an asset contains several definitions. */
  name?: string;
  /** Disambiguate a same-name pdxmesh and entity in one asset file. */
  kind?: string;
  vanilla?: boolean;
  /** Animation ID in the selected mesh definition. */
  animation?: string;
  /** Explicit model for an animation file that has no indexed owner. */
  meshUri?: string;
}

export interface MeshPreviewResult {
  scene?: MeshPreviewScene;
  choices?: { name: string; kind: string; source: MeshSource; animation?: string }[];
  error?: string;
  /** Attempted source/resource URIs, including absent files, for recovery after a failed preview. */
  dependencies?: string[];
  /** An unowned animation needs an explicit model before it can be displayed. */
  meshRequired?: boolean;
}

export interface MeshUsagesResult {
  sources: MeshSource[];
  /** Explains disabled indexing or a bounded/incomplete lookup. */
  limitation?: string;
}
