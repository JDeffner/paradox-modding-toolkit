import { describe, expect, it } from "vitest";
import { inspectChannel, partDimensions, renderGeometry } from "../src/webviews/meshPreview/app/geometry";
import type { MeshPreviewPart } from "@px-lsp/protocol/meshPreview";

const triangle: MeshPreviewPart = {
  id: "triangle:0",
  name: "triangle",
  lod: 0,
  positions: [0, 0, 2, 3, 0, 2, 0, 4, 2],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2],
  uvs: [[0, 0, 1, 0, 0, 1]],
  textures: [],
  warnings: [],
};

describe("mesh display conventions", () => {
  it("reflects depth while keeping triangle fronts consistent with stored normals", () => {
    const geometry = renderGeometry(triangle);
    expect([...geometry.positions]).toEqual([0, 0, -2, 3, 0, -2, 0, 4, -2]);
    expect([...geometry.normals!]).toEqual([0, 0, -1, 0, 0, -1, 0, 0, -1]);
    expect([...geometry.indices]).toEqual([0, 2, 1]);
    expect([...geometry.uv!]).toEqual([0, 1, 1, 1, 0, 0]);
    expect(triangle.indices).toEqual([0, 1, 2]);
  });
  it("reports dimensions in source model units across all parts", () => {
    expect(partDimensions([triangle, { ...triangle, positions: [-2, -1, 5] }])).toEqual([5, 5, 3]);
    expect(partDimensions([])).toEqual([0, 0, 0]);
  });
  it.each([
    ["r", 20],
    ["g", 40],
    ["b", 60],
    ["a", 80],
  ])("shows stored %s values as opaque grayscale", (channel, value) => {
    const pixels = new Uint8ClampedArray([20, 40, 60, 80]);
    inspectChannel(pixels, String(channel));
    expect([...pixels]).toEqual([value, value, value, 255]);
  });
  it("keeps RGBA values intact for ordinary texture inspection", () => {
    const pixels = new Uint8ClampedArray([20, 40, 60, 80]);
    inspectChannel(pixels, "rgba");
    expect([...pixels]).toEqual([20, 40, 60, 80]);
  });
});
