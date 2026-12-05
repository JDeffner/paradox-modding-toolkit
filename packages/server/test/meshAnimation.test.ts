import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";
import { devPath } from "../../../scripts/devPaths";
import { decodeAnimation, decodeMesh, MeshDecodeError } from "../src/mesh";

// Independent PDX specification fixture: @@b@; '[' depth + NUL object name;
// '!' + name length byte + name + i/f/s + LE count; strings also have a LE byte length.
const text = (value: string): number[] => Array.from(value, (character) => character.charCodeAt(0));
function int(value: number): number[] {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  return Array.from(bytes);
}
function property(name: string, kind: "i" | "f" | "s", values: number[] | string): number[] {
  const prefix = [33, name.length, ...text(name), ...text(kind)];
  if (typeof values === "string")
    return [...prefix, ...int(1), ...int(values.length + 1), ...text(values), 0];
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, index) => {
    if (kind === "f") view.setFloat32(index * 4, value, true);
    else view.setInt32(index * 4, value, true);
  });
  return [...prefix, ...int(values.length), ...bytes];
}
const object = (depth: number, name: string): number[] => [
  ...Array<number>(depth).fill(91),
  ...text(name),
  0,
];
interface Fixture {
  fps?: number;
  frames?: number;
  bones?: number;
  mask?: string;
  rotation?: number[];
  scale?: number[];
  translations?: number[];
  rotations?: number[];
  scales?: number[];
  extra?: number[];
}
function animation(options: Fixture = {}): Uint8Array {
  return new Uint8Array([
    ...text("@@b@"),
    ...property("pdxasset", "i", [1, 0]),
    ...object(1, "info"),
    ...property("fps", "f", [options.fps ?? 29.5]),
    ...property("sa", "i", [options.frames ?? 2]),
    ...property("j", "i", [options.bones ?? 2]),
    ...object(2, "rig:root"),
    ...property("sa", "s", options.mask ?? "tqs"),
    ...property("t", "f", [10, 20, 30]),
    ...property("q", "f", options.rotation ?? [0, 0, 0, 1]),
    ...property("s", "f", options.scale ?? [2]),
    ...object(2, "child"),
    ...property("sa", "s", "t"),
    ...property("t", "f", [1, 2, 3]),
    ...property("q", "f", [0, 0, 1, 0]),
    ...property("s", "f", [3]),
    ...object(1, "samples"),
    ...property("t", "f", options.translations ?? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
    ...property("q", "f", options.rotations ?? [0, 0, 0, 1, 0, 1, 0, 0]),
    ...property("s", "f", options.scales ?? [2, 4]),
    ...(options.extra ?? []),
  ]);
}

describe("binary PDX animation decoder", () => {
  it("deinterleaves frame-major tracks without changing local transforms or namespaces", () => {
    const result = decodeAnimation(animation());
    expect(result.fps).toBe(29.5);
    expect(result.frameCount).toBe(2);
    const [root, child] = result.tracks;
    expect(root.name).toBe("rig:root");
    expect(root.translation).toEqual([10, 20, 30]);
    expect(root.rotation).toEqual([0, 0, 0, 1]);
    expect(root.scale).toEqual([2, 2, 2]);
    expect(Array.from(root.translations!)).toEqual([1, 2, 3, 7, 8, 9]);
    expect(Array.from(child.translations!)).toEqual([4, 5, 6, 10, 11, 12]);
    expect(Array.from(root.rotations!)).toEqual([0, 0, 0, 1, 0, 1, 0, 0]);
    expect(Array.from(root.scales!)).toEqual([2, 2, 2, 4, 4, 4]);
    expect(child.rotation).toEqual([0, 0, 1, 0]);
    expect(child.rotations).toBeUndefined();
    expect(child.scales).toBeUndefined();
  });

  it("preserves non-uniform sampled scales", () => {
    const result = decodeAnimation(animation({ scale: [1, 2, 3], scales: [2, 3, 4, 5, 6, 7] }));
    expect(result.tracks[0].scale).toEqual([1, 2, 3]);
    expect(Array.from(result.tracks[0].scales!)).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it("reads offset Uint8Array views", () => {
    const fixture = animation();
    const bytes = new Uint8Array(fixture.length + 9);
    bytes.set(fixture, 5);
    expect(decodeAnimation(bytes.subarray(5, 5 + fixture.length)).fps).toBe(29.5);
  });

  it("rejects truncated records and unsupported headers with useful offsets", () => {
    const fixture = animation();
    for (let length = 0; length < fixture.length; length++) {
      expect(() => decodeAnimation(fixture.subarray(0, length)), `length ${length}`).toThrow(MeshDecodeError);
    }
    expect(() => decodeAnimation(new Uint8Array(text("@@t@")))).toThrow(/Unsupported animation header/);
  });

  it("decodes sparse clips with many static tracks quickly and preserves sample order", () => {
    const trackCount = 2000;
    const frameCount = 5000;
    const activeIndex = 1337;
    const samples: number[] = [];
    for (let f = 0; f < frameCount; f++) samples.push(f, f * 2, f * 3);
    const maskBones: number[] = [];
    for (let i = 0; i < trackCount; i++) {
      maskBones.push(
        ...object(2, `b${i}`),
        ...property("sa", "s", i === activeIndex ? "t" : ""),
        ...property("t", "f", [0, 0, 0]),
        ...property("q", "f", [0, 0, 0, 1]),
        ...property("s", "f", [1])
      );
    }
    const sparse = new Uint8Array([
      ...text("@@b@"),
      ...property("pdxasset", "i", [1, 0]),
      ...object(1, "info"),
      ...property("fps", "f", [30]),
      ...property("sa", "i", [frameCount]),
      ...property("j", "i", [trackCount]),
      ...maskBones,
      ...object(1, "samples"),
      ...property("t", "f", samples),
    ]);
    const started = performance.now();
    const decoded = decodeAnimation(sparse);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(decoded.tracks).toHaveLength(trackCount);
    expect(decoded.tracks[activeIndex].translations?.[0]).toBe(0);
    expect(decoded.tracks[activeIndex].translations?.[(frameCount - 1) * 3 + 2]).toBe((frameCount - 1) * 3);
    expect(decoded.tracks[0].translations).toBeUndefined();
  });

  it.each([
    { fps: 0, error: /FPS must be positive/ },
    { fps: Infinity, error: /Non-finite/ },
    { frames: 0, error: /frame count/ },
    { frames: 100_001, error: /frame count/ },
    { bones: 3, error: /bone count/ },
    { bones: 5000, error: /bone count/ },
    { mask: "tt", error: /channel mask/ },
    { mask: "x", error: /channel mask/ },
    { rotation: [0, 0, 0, 0], error: /quaternion/ },
    { rotation: [0, 0, 0], error: /must have 4/ },
    { scale: [1, 2], error: /one or three/ },
    { translations: [1, 2, 3], error: /sample count/ },
    { translations: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, NaN, 12], error: /Non-finite animation 't'/ },
    { rotations: [0, 0, 0, 0, 0, 1, 0, 0], error: /quaternion/ },
    { scales: [1, Infinity], error: /Non-finite animation 's'/ },
    { extra: [33, 1, 120, 102, ...int(0x7fffffff)], error: /Truncated/ },
  ])("rejects malformed animation data ($error)", ({ error, ...options }) => {
    expect(() => decodeAnimation(animation(options))).toThrow(error);
    try {
      decodeAnimation(animation(options));
    } catch (caught) {
      expect(caught).toBeInstanceOf(MeshDecodeError);
      expect((caught as MeshDecodeError).offset).toBeGreaterThanOrEqual(4);
    }
  });
});

const game = devPath("gamePath", "ck3");
describe.skipIf(!game)("installed CK3 animations (requires games.ck3.gamePath)", () => {
  const read = (relative: string) =>
    new Uint8Array(fs.readFileSync(path.join(game!, "gfx/models", relative)));
  const leaf = (name: string) => name.split(":").at(-1)!;

  it("decodes the cart's fractional FPS, three moving tracks and static root", () => {
    const result = decodeAnimation(read("vehicles/travel_cart_01_moving.anim"));
    expect(result.fps).toBeCloseTo(30.096775, 5);
    expect(result.frameCount).toBe(311);
    expect(result.tracks.map((track) => track.name)).toEqual(["root", "body", "wheels_front", "wheels_back"]);
    expect(result.tracks[0].translations).toBeUndefined();
    expect(result.tracks[1].translations).toHaveLength(311 * 3);
    expect(result.tracks[1].rotations).toHaveLength(311 * 4);
    expect(Array.from(result.tracks[1].translations!.subarray(0, 3))).toEqual(result.tracks[1].translation);
  });

  it("decodes the character's sampled and default channels with 134 namespace-qualified tracks", () => {
    const result = decodeAnimation(read("portraits/female_body/female_body_idle_1.anim"));
    expect(result.fps).toBeCloseTo(30.124481, 5);
    expect(result.frameCount).toBe(242);
    expect(result.tracks).toHaveLength(134);
    expect(result.tracks.filter((track) => track.translations)).toHaveLength(85);
    expect(result.tracks.filter((track) => track.rotations)).toHaveLength(66);
    expect(result.tracks.filter((track) => track.scales)).toHaveLength(0);
    expect(result.tracks[0].name).toBe("female_body_rig_01:ground_joint");
    const mesh = decodeMesh(read("portraits/female_body/female_body.mesh"));
    expect(new Set(result.tracks.map((track) => leaf(track.name)))).toEqual(
      new Set(mesh.shapes[0].skeleton.map((bone) => leaf(bone.name)))
    );
  });

  it("decodes active scale channels in the horse chariot without merging duplicate leaf names", () => {
    const result = decodeAnimation(read("vehicles/chariot_w_horses_happy.anim"));
    expect(result.fps).toBe(30.75);
    expect(result.frameCount).toBe(41);
    expect(result.tracks.filter((track) => track.scales)).toHaveLength(18);
    expect(result.tracks.find((track) => track.scales)?.scales).toHaveLength(41 * 3);
    // Shipped data repeats some full bone names; records remain separate tracks.
    expect(result.tracks).toHaveLength(134);
    expect(
      result.tracks.filter(
        (track) =>
          track.name ===
          "chariot_export:horse_animation_gallop_race_gallop_lance1:horse_rig_01:bn_r_phalanges"
      )
    ).toHaveLength(2);
    expect(new Set(result.tracks.map((track) => leaf(track.name))).size).toBeLessThan(134);
  });
});
