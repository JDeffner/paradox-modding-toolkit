import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { MeshRig, clipDuration } from "../src/webviews/meshPreview/app/animation";
import { matchAnimationBone, type MeshAnimationClip } from "@px-lsp/protocol/meshPreview";

const inverse = (x: number, y: number, z: number): number[] => [1, 0, 0, 0, 1, 0, 0, 0, 1, -x, -y, -z];
function fixture(): { rig: MeshRig; mesh: THREE.SkinnedMesh; root: THREE.Group } {
  const rig = new MeshRig({
    name: "model",
    bones: [
      { name: "root", index: 4, inverseBindTransform: inverse(1, 0, 0) },
      { name: "child", index: 9, parent: 4, inverseBindTransform: inverse(1, 2, 0) },
    ],
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([1, 3, 0], 3));
  const attributes = rig.attributes({ skeleton: 0, stride: 2, boneIndices: [9, -1], weights: [1, 0] });
  geometry.setAttribute("skinIndex", attributes.indices);
  geometry.setAttribute("skinWeight", attributes.weights);
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial());
  mesh.bind(rig.skeleton, new THREE.Matrix4());
  const root = new THREE.Group();
  root.add(mesh, rig.group);
  root.updateMatrixWorld(true);
  return { rig, mesh, root };
}
const clip: MeshAnimationClip = {
  id: "move",
  fps: 2.5,
  frameCount: 3,
  tracks: [
    {
      name: "export:root",
      translation: [1, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      translations: [1, 0, 0, 1, 0, 2, 1, 0, 4],
    },
  ],
};

describe("skeletal playback", () => {
  it("keeps the bind pose with sparse file indices and applies local parent movement", () => {
    const { rig, mesh, root } = fixture();
    rig.pose(undefined, 0);
    expect(mesh.getVertexPosition(0, new THREE.Vector3()).toArray()).toEqual([1, 3, 0]);
    rig.pose(clip, 0.2);
    root.updateMatrixWorld(true);
    expect(mesh.getVertexPosition(0, new THREE.Vector3()).toArray()).toEqual([1, 3, -1]);
    rig.pose(undefined, 0);
    root.updateMatrixWorld(true);
    expect(mesh.getVertexPosition(0, new THREE.Vector3()).toArray()).toEqual([1, 3, 0]);
  });
  it("preserves fractional sample rates, clamps the end and does not apply model scale twice", () => {
    const { rig, mesh, root } = fixture();
    root.scale.setScalar(3);
    root.updateMatrixWorld(true);
    rig.pose(clip, 50);
    root.updateMatrixWorld(true);
    expect(clipDuration(clip)).toBe(0.8);
    const point = mesh.getVertexPosition(0, new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
    expect(point.x).toBeCloseTo(3);
    expect(point.y).toBeCloseTo(9);
    expect(point.z).toBeCloseTo(-12);
  });
  it("interpolates quaternion rotations along the shortest arc", () => {
    const { rig, mesh, root } = fixture();
    const rotation: MeshAnimationClip = {
      id: "rotate",
      fps: 1,
      frameCount: 2,
      tracks: [
        {
          name: "child",
          translation: [0, 2, 0],
          rotation: [0, 0, 0, 1],
          scale: [1, 1, 1],
          rotations: [0, 0, 0, 1, 0, 0, 1, 0],
        },
      ],
    };
    rig.pose(rotation, 0.5);
    root.updateMatrixWorld(true);
    const point = mesh.getVertexPosition(0, new THREE.Vector3());
    expect(point.x).toBeCloseTo(0);
    expect(point.y).toBeCloseTo(2);
  });
  it("uses exact names before namespace suffixes and reports ambiguous matches", () => {
    expect(matchAnimationBone("A:root", ["A:root", "B:root"])).toEqual({ name: "A:root" });
    expect(matchAnimationBone("export:root", ["root"])).toEqual({ name: "root" });
    expect(matchAnimationBone("root", ["A:root", "B:root"]).error).toBeDefined();
    expect(matchAnimationBone("missing", ["root"])).toEqual({});
  });
  it("rejects missing weighted bones rather than deforming against another bone", () => {
    const { rig } = fixture();
    expect(() => rig.attributes({ skeleton: 0, stride: 1, boneIndices: [2], weights: [1] })).toThrow(
      "missing bone 2"
    );
    expect(() => rig.attributes({ skeleton: 0, stride: 1, boneIndices: [4], weights: [0] })).toThrow(
      "positive bone weights"
    );
  });
  it("does not rematch an exact track to another skeleton's namespaced bone", () => {
    const a = new MeshRig({
      name: "a",
      bones: [{ name: "A:root", index: 0, inverseBindTransform: inverse(0, 0, 0) }],
    });
    const b = new MeshRig({
      name: "b",
      bones: [{ name: "B:root", index: 0, inverseBindTransform: inverse(0, 0, 0) }],
    });
    const movement: MeshAnimationClip = {
      id: "a-only",
      fps: 1,
      frameCount: 1,
      tracks: [{ name: "A:root", translation: [4, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }],
    };
    const allNames = ["A:root", "B:root"];
    a.pose(movement, 0, allNames);
    b.pose(movement, 0, allNames);
    expect(a.byName.get("A:root")!.matrixWorld.elements[12]).toBe(4);
    expect(b.byName.get("B:root")!.matrixWorld.elements[12]).toBe(0);
  });
});
