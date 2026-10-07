import * as THREE from "three";
import {
  matchAnimationBone,
  type MeshAnimationClip,
  type MeshPreviewScene,
} from "@px-lsp/protocol/meshPreview";

const reflection = new THREE.Matrix4().makeScale(1, 1, -1);

export function displayMatrix(source: THREE.Matrix4): THREE.Matrix4 {
  return reflection.clone().multiply(source).multiply(reflection);
}

export function inverseBindMatrix(values: number[]): THREE.Matrix4 {
  return new THREE.Matrix4().set(
    values[0],
    values[3],
    values[6],
    values[9],
    values[1],
    values[4],
    values[7],
    values[10],
    values[2],
    values[5],
    values[8],
    values[11],
    0,
    0,
    0,
    1
  );
}

export function clipDuration(clip: MeshAnimationClip): number {
  return Math.max(0, (clip.frameCount - 1) / clip.fps);
}

/** Skeletons keep file indices separate from Three's packed bone indices. */
export class MeshRig {
  readonly group = new THREE.Group();
  readonly skeleton: THREE.Skeleton;
  readonly slots = new Map<number, number>();
  readonly byName = new Map<string, THREE.Bone>();
  private readonly bindLocal = new Map<THREE.Bone, THREE.Matrix4>();

  constructor(definition: MeshPreviewScene["skeletons"][number]) {
    const bones = definition.bones.map((definition, slot) => {
      const bone = new THREE.Bone();
      bone.name = definition.name;
      bone.matrixAutoUpdate = false;
      this.slots.set(definition.index, slot);
      this.byName.set(definition.name, bone);
      return bone;
    });
    const inverses = definition.bones.map((bone) => {
      if (!bone.inverseBindTransform) throw new Error(`Bone '${bone.name}' has no bind transform.`);
      return displayMatrix(inverseBindMatrix(bone.inverseBindTransform));
    });
    for (const [slot, definitionBone] of definition.bones.entries()) {
      const bone = bones[slot];
      const parentSlot =
        definitionBone.parent === undefined ? undefined : this.slots.get(definitionBone.parent);
      const world = inverses[slot].clone().invert();
      bone.matrix.copy(parentSlot === undefined ? world : inverses[parentSlot].clone().multiply(world));
      this.bindLocal.set(bone, bone.matrix.clone());
      (parentSlot === undefined ? this.group : bones[parentSlot]).add(bone);
    }
    this.skeleton = new THREE.Skeleton(bones, inverses);
    this.group.updateMatrixWorld(true);
  }

  pose(clip: MeshAnimationClip | undefined, seconds: number, sceneBoneNames = [...this.byName.keys()]): void {
    for (const [bone, matrix] of this.bindLocal) bone.matrix.copy(matrix);
    if (clip) {
      const frame = Math.max(0, Math.min(clip.frameCount - 1, seconds * clip.fps));
      const first = Math.floor(frame);
      const next = Math.min(clip.frameCount - 1, first + 1);
      const fraction = frame - first;
      for (const track of clip.tracks) {
        const match = matchAnimationBone(track.name, sceneBoneNames);
        if (match.error) throw new Error(match.error);
        if (!match.name) continue;
        const bone = this.byName.get(match.name);
        if (!bone) continue;
        const vector = (constant: number[], samples?: number[]): THREE.Vector3 => {
          if (!samples) return new THREE.Vector3().fromArray(constant);
          return new THREE.Vector3()
            .fromArray(samples, first * 3)
            .lerp(new THREE.Vector3().fromArray(samples, next * 3), fraction);
        };
        const rotation = track.rotations
          ? new THREE.Quaternion()
              .fromArray(track.rotations, first * 4)
              .normalize()
              .slerp(new THREE.Quaternion().fromArray(track.rotations, next * 4).normalize(), fraction)
          : new THREE.Quaternion().fromArray(track.rotation).normalize();
        bone.matrix.copy(
          displayMatrix(
            new THREE.Matrix4().compose(
              vector(track.translation, track.translations),
              rotation,
              vector(track.scale, track.scales)
            )
          )
        );
      }
    }
    this.group.updateWorldMatrix(true, true);
    this.skeleton.update();
  }

  attributes(skin: NonNullable<MeshPreviewScene["parts"][number]["skin"]>): {
    indices: THREE.Uint16BufferAttribute;
    weights: THREE.Float32BufferAttribute;
  } {
    const count = skin.weights.length / skin.stride;
    const indices = new Uint16Array(count * 4);
    const weights = new Float32Array(count * 4);
    for (let vertex = 0; vertex < count; vertex++) {
      let sum = 0;
      for (let influence = 0; influence < skin.stride; influence++) {
        const source = vertex * skin.stride + influence;
        const target = vertex * 4 + influence;
        const weight = Math.max(0, skin.weights[source]);
        if (!weight) continue;
        const slot = this.slots.get(skin.boneIndices[source]);
        if (slot === undefined) throw new Error(`Skin references missing bone ${skin.boneIndices[source]}.`);
        indices[target] = slot;
        weights[target] = weight;
        sum += weight;
      }
      if (sum <= 0) throw new Error("A skinned vertex has no positive bone weights.");
      for (let influence = 0; influence < 4; influence++) weights[vertex * 4 + influence] /= sum;
    }
    return {
      indices: new THREE.Uint16BufferAttribute(indices, 4),
      weights: new THREE.Float32BufferAttribute(weights, 4),
    };
  }

  dispose(): void {
    this.group.removeFromParent();
    this.skeleton.dispose();
  }
}
