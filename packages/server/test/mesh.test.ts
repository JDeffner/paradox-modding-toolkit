import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { devPath } from "../../../scripts/devPaths";
import { decodeMesh, MeshDecodeError } from "../src/mesh";

// Independent fixture description: @@b@; depth '[' tokens + NUL name;
// properties '!' + one-byte name length + name + i/f/s + LE int count.
const ascii = (text: string): number[] => Array.from(text, (character) => character.charCodeAt(0));
function int(value: number): number[] {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  return Array.from(bytes);
}
function property(name: string, type: "i" | "f" | "s", value: number[] | string): number[] {
  const header = [33, name.length, ...ascii(name), ...ascii(type)];
  if (typeof value === "string") return [...header, ...int(1), ...int(value.length + 1), ...ascii(value), 0];
  const bytes = new Uint8Array(value.length * 4);
  const view = new DataView(bytes.buffer);
  value.forEach((number, index) => {
    if (type === "f") view.setFloat32(index * 4, number, true);
    else view.setInt32(index * 4, number, true);
  });
  return [...header, ...int(value.length), ...bytes];
}
const object = (depth: number, name: string): number[] => [
  ...Array<number>(depth).fill(91),
  ...ascii(name),
  0,
];
const positions = [0, 0, 0, 2, 0, 0, 0, 3, -1];
function mesh(
  options: { indices?: number[]; positions?: number[]; extras?: number[]; tail?: number[] } = {}
): Uint8Array {
  return new Uint8Array([
    ...ascii("@@b@"),
    ...property("pdxasset", "i", [1, 0]),
    ...object(1, "object"),
    ...property("lodperc", "f", [0, 64]),
    ...object(2, "triangle"),
    ...property("lod", "i", [0]),
    ...object(3, "mesh"),
    ...property("p", "f", options.positions ?? positions),
    ...property("tri", "i", options.indices ?? [0, 2, 1]),
    ...(options.extras ?? []),
    ...(options.tail ?? []),
  ]);
}

describe("binary PDX mesh decoder", () => {
  it("preserves geometry, native winding, material slots and sparse UV channels", () => {
    const bytes = mesh({
      extras: [
        ...property("n", "f", [0, 0, 1, 0, 0, 1, 0, 0, 1]),
        ...property("ta", "f", [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]),
        ...property("u1", "f", [0, 0, 1, 0, 0, 1]),
        ...property("future_field", "i", [13]),
        ...object(4, "aabb"),
        ...property("min", "f", [-4, -4, -4]),
        ...property("max", "f", [4, 4, 4]),
        ...object(4, "material"),
        ...property("shader", "s", "standard"),
        ...property("diff", "s", "test.dds"),
        ...property("__proto__", "s", "safe.dds"),
        ...property("roughness", "f", [0.5]),
      ],
    });
    const result = decodeMesh(bytes);
    expect(result.version).toEqual([1, 0]);
    expect(result.lodPercentages).toEqual([0, 64]);
    expect(result.bounds).toEqual({ min: [0, 0, -1], max: [2, 3, 0] });
    const part = result.shapes[0].parts[0];
    expect(part.positions).toBeInstanceOf(Float32Array);
    expect(Array.from(part.positions)).toEqual(positions);
    expect(Array.from(part.indices)).toEqual([0, 2, 1]);
    expect(part.normals?.length).toBe(9);
    expect(part.tangents?.length).toBe(12);
    expect(part.uvs.map((channel) => Array.from(channel))).toEqual([[], [0, 0, 1, 0, 0, 1]]);
    expect(part.declaredBounds?.min).toEqual([-4, -4, -4]);
    expect(part.material?.shader).toBe("standard");
    expect(part.material?.textures.diff).toBe("test.dds");
    expect(part.material?.textures.__proto__).toBe("safe.dds");
    expect(part.material?.properties.roughness).toEqual([0.5]);
  });

  it("supports repeated parts and shape LODs, bones, padded skin arrays and locators", () => {
    const result = decodeMesh(
      mesh({
        extras: [
          ...object(4, "skin"),
          ...property("bones", "i", [1]),
          ...property("ix", "i", [1, -1, -1, -1, 1, -1, -1, -1, 1, -1, -1, -1]),
          ...property("w", "f", [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
          ...object(3, "mesh"),
          ...property("p", "f", positions),
          ...property("tri", "i", [0, 1, 2]),
          ...object(3, "skeleton"),
          ...object(4, "root"),
          ...property("ix", "i", [0]),
          ...property("tx", "f", [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]),
          ...object(4, "child"),
          ...property("ix", "i", [1]),
          ...property("pa", "i", [0]),
          ...object(2, "low"),
          ...property("lod", "i", [1]),
          ...object(3, "mesh"),
          ...property("p", "f", positions),
          ...property("tri", "i", [0, 1, 2]),
          ...object(1, "locator"),
          ...object(2, "attach"),
          ...property("p", "f", [1, 2, 3]),
          ...property("q", "f", [0, 0, 0, 1]),
          ...property("pa", "s", "child"),
          ...property("tx", "f", [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]),
        ],
      })
    );
    expect(result.shapes.map((shape) => [shape.name, shape.lod, shape.parts.length])).toEqual([
      ["triangle", 0, 2],
      ["low", 1, 1],
    ]);
    expect(result.shapes[0].parts[1].name).toBe("triangle:1");
    expect(result.shapes[0].parts[0].skin).toMatchObject({ influences: 1, stride: 4 });
    expect(result.shapes[0].skeleton[1]).toMatchObject({ name: "child", index: 1, parent: 0 });
    expect(result.locators[0]).toMatchObject({
      name: "attach",
      parent: "child",
      position: [1, 2, 3],
      rotation: [0, 0, 0, 1],
    });
    expect(result.locators[0].transform).toHaveLength(16);
  });

  it("reads a Uint8Array slice without reading its surrounding buffer", () => {
    const bytes = mesh();
    const wrapped = new Uint8Array(bytes.length + 8);
    wrapped.set(bytes, 3);
    expect(decodeMesh(wrapped.subarray(3, 3 + bytes.length)).shapes[0].parts[0].indices[1]).toBe(2);
  });

  it("rejects unsupported headers and every truncation inside a required record", () => {
    expect(() => decodeMesh(new Uint8Array(ascii("@@t@")))).toThrow(/Unsupported mesh header/);
    const bytes = mesh();
    for (let length = 0; length < bytes.length; length++) {
      expect(() => decodeMesh(bytes.subarray(0, length)), `length ${length}`).toThrow(MeshDecodeError);
    }
  });

  it.each([
    { indices: [0, 1, 3], error: /outside 3 vertices/ },
    { indices: [0, -1, 2], error: /outside 3 vertices/ },
    { indices: [0, 1], error: /complete triangles/ },
    { positions: [0, 1], error: /complete vertices/ },
    { positions: [0, 0, Infinity], error: /Non-finite/ },
    { extras: property("u0", "f", [0, 1]), error: /UV channel/ },
    { extras: property("n", "f", [0, 1]), error: /Normal count/ },
    { extras: property("p", "f", positions), error: /Duplicate mesh property/ },
    { tail: [33, 1, 120, 105, ...int(-1)], error: /Negative mesh property count/ },
    { tail: [33, 1, 120, 105, ...int(0x7fffffff)], error: /Truncated mesh record/ },
    { tail: [33, 1, 120, 115, ...int(2)], error: /Unsupported mesh string array/ },
    { tail: [33, 1, 120, 122, ...int(1)], error: /Unsupported mesh property type/ },
    { tail: object(5, "skipped"), error: /skips a hierarchy level/ },
    { tail: object(33, "deep"), error: /supported depth/ },
    { tail: [...object(4, "material"), 33, 1, 120, 115, ...int(1), ...int(-1)], error: /Truncated/ },
    {
      extras: [
        ...object(4, "skin"),
        ...property("bones", "i", [1]),
        ...property("ix", "i", [-1, -1, -1]),
        ...property("w", "f", [1, 1, 1]),
      ],
      error: /Invalid bone weight/,
    },
    {
      tail: [
        ...object(3, "skeleton"),
        ...object(4, "bone"),
        ...property("ix", "i", [0]),
        ...property("pa", "i", [0]),
      ],
      error: /Cyclic skeleton/,
    },
    {
      tail: [
        ...object(3, "skeleton"),
        ...object(4, "bone"),
        ...property("ix", "i", [0]),
        ...property("pa", "i", [1]),
      ],
      error: /Missing parent bone/,
    },
  ])("reports invalid data with byte offsets ($error)", ({ error, ...options }) => {
    expect(() => decodeMesh(mesh(options))).toThrow(error);
    try {
      decodeMesh(mesh(options));
    } catch (caught) {
      expect(caught).toBeInstanceOf(MeshDecodeError);
      expect((caught as MeshDecodeError).offset).toBeGreaterThanOrEqual(4);
    }
  });
});

const game = devPath("gamePath", "ck3");
describe.skipIf(!game)("installed CK3 mesh corpus (requires games.ck3.gamePath)", () => {
  const read = (relative: string) =>
    decodeMesh(new Uint8Array(fs.readFileSync(path.join(game!, "gfx/models", relative))));

  it("decodes the installed debug cube with measured topology and textures", () => {
    const decoded = read("debug/test_cube.mesh");
    const part = decoded.shapes[0].parts[0];
    expect(decoded.shapes[0].name).toBe("pCubeShape1");
    expect(part.positions.length / 3).toBe(36);
    expect(part.indices.length / 3).toBe(18);
    expect(part.material?.textures.diff).toBe("test_diffuse.dds");
    expect(part.material?.shader).toBe("standard");
  });

  it("decodes the installed cart's materials, three LODs, bones and locator", () => {
    const decoded = read("vehicles/travel_cart_01.mesh");
    expect(decoded.lodPercentages).toEqual([0, 64, 32]);
    expect(new Set(decoded.shapes.map((shape) => shape.lod))).toEqual(new Set([0, 1, 2]));
    expect(decoded.shapes[0].parts).toHaveLength(2);
    expect(decoded.shapes[0].skeleton.map((bone) => bone.name)).toEqual([
      "root",
      "body",
      "wheels_front",
      "wheels_back",
    ]);
    expect(decoded.shapes[0].parts[0].skin).toMatchObject({ influences: 1, stride: 4 });
    expect(decoded.locators[0]).toMatchObject({ name: "loc_vfx", parent: "body" });
    expect(decoded.locators[0].transform).toHaveLength(16);
  });

  it("decodes a portrait head with two UV sets and four active skin influences", () => {
    const decoded = read("portraits/female_head/female_head.mesh");
    const part = decoded.shapes[0].parts[0];
    expect(part.positions.length / 3).toBe(2770);
    expect(part.uvs).toHaveLength(2);
    expect(part.skin).toMatchObject({ influences: 4, stride: 4 });
    expect(decoded.shapes[0].skeleton.length).toBeGreaterThan(50);
  });
});
