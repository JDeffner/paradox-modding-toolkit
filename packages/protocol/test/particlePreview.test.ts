import { expect, it } from "vitest";
import { sampleParticlePreview, type ParticleNode, type ParticlePreviewEffect } from "../src/particlePreview";

const source = { uri: "file:///test.particle2", line: 0, character: 0, name: "test" };
function fixture(): ParticlePreviewEffect {
  const nodes: ParticleNode[] = [];
  const outputNames: Record<number, string> = { 6: "texture", 10: "effect_flags", 14: "age", 20: "quotient" };
  const value = (id: number, data: number | boolean | number[], kind = "values:Float") =>
    nodes.push({ id, kind, data: { value: data }, inputs: {}, source });
  const node = (id: number, kind: string, inputs: Record<string, number>, data: ParticleNode["data"] = {}) =>
    nodes.push({
      id,
      kind,
      data,
      source,
      inputs: Object.fromEntries(
        Object.entries(inputs).map(([pin, number]) => [
          pin,
          { node: number, output: outputNames[number] ?? "value" },
        ])
      ),
    });
  value(0, 2);
  value(1, 3);
  value(2, [1, 2, 3], "values:ConstantVector3");
  value(3, [0, 1, 0], "values:ConstantVector3");
  value(4, 1);
  value(5, [1, 0.5, 0.25, 1], "values:Color");
  node(6, "gfx:Texture", {}, { textureIndex: 0 });
  value(7, true, "values:Bool");
  value(8, false, "values:Bool");
  value(9, 7, "values:Int32");
  value(11, [0, 0, 0], "values:ConstantVector3");
  node(10, "particle:EffectFlags", { billboard: 7, emissive: 7, billboard_axis: 11 });
  value(12, 1.25);
  node(13, "particle:GetUserData", {}, { userDataId: "usr:Lifetime" });
  node(14, "particle:GetAge", {});
  node(15, "math:GreaterThanF", { op1: 14, op2: 13 });
  node(16, "particle:Kill", { condition: 15 });
  value(18, 8, "values:Int32");
  node(17, "values:Vector2i", { x: 18, y: 18 });
  node(20, "math:DivF", { dividend: 14, divisor: 13 });
  node(21, "particle:HasTag", { tag: 9 });
  node(22, "particle:SetFlipbookTime", { time: 20, condition: 21 });
  node(30, "particle:Emitter", {
    rate: 0,
    size: 1,
    position: 2,
    direction: 3,
    speed: 4,
    color: 5,
    texture: 6,
    effect_flags: 10,
    tag: 9,
    "usr:Lifetime": 12,
    flipbook_dimensions: 17,
  });
  return {
    name: "fixture",
    source,
    maxParticles: 3,
    nodes,
    emitters: [30],
    modifiers: [16, 22],
    textures: [{ slot: "particle:6", reference: "texture.dds", fsPath: "/texture.dds" }],
    warnings: [],
  };
}

it("replays sourced emission, motion, lifetime and flipbook values deterministically when seeking", () => {
  const effect = fixture();
  const atOne = sampleParticlePreview(effect, 1);
  expect(atOne.warnings).toEqual([]);
  expect(atOne.particles).toHaveLength(2);
  expect(atOne.particles[0]).toMatchObject({
    id: "30:0",
    position: [1, 2.5, 3],
    size: [3, 3],
    color: [1, 0.5, 0.25, 1],
    columns: 8,
    rows: 8,
    frame: 25,
    billboard: true,
    textureIndex: 0,
  });
  const atTwo = sampleParticlePreview(effect, 2);
  expect(atTwo.particles.map((particle) => particle.id)).toEqual(["30:1", "30:2", "30:3"]);
  expect(sampleParticlePreview(effect, 1)).toEqual(atOne);
  expect(sampleParticlePreview(effect, 0).particles).toEqual([]);
});

it("retains a persistent max-one emitter and keeps birth random samples stable", () => {
  const effect = fixture();
  effect.maxParticles = 1;
  effect.modifiers = [];
  effect.nodes.push({
    id: 40,
    kind: "math:randomF",
    data: {},
    inputs: { limit1: { node: 4, output: "value" }, limit2: { node: 1, output: "value" } },
    source,
  });
  effect.nodes.find((node) => node.id === 30)!.inputs.size = { node: 40, output: "value" };
  const first = sampleParticlePreview(effect, 1).particles[0];
  const later = sampleParticlePreview(effect, 4).particles[0];
  expect(first.id).toBe("30:0");
  expect(later.id).toBe(first.id);
  expect(later.size).toEqual(first.size);
  expect(first.size[0]).toBeGreaterThanOrEqual(1);
  expect(first.size[0]).toBeLessThan(3);
});

function sharedCapacityFixture(): ParticlePreviewEffect {
  const effect = fixture();
  effect.maxParticles = 1;
  effect.modifiers = [];
  effect.nodes.find((node) => node.id === 0)!.data.value = 1;
  effect.nodes.push({ id: 40, kind: "values:Float", data: { value: 2 }, inputs: {}, source });
  const first = effect.nodes.find((node) => node.id === 30)!;
  effect.nodes.push({
    ...first,
    id: 31,
    inputs: { ...first.inputs, rate: { node: 40, output: "value" } },
  });
  effect.emitters = [30, 31];
  return effect;
}

it("allocates shared capacity to the earliest birth regardless of emitter order", () => {
  const effect = sharedCapacityFixture();
  const original = sampleParticlePreview(effect, 2);
  expect(original.warnings).toEqual([]);
  expect(original.particles.map((particle) => particle.id)).toEqual(["31:0"]);
  effect.emitters.reverse();
  expect(sampleParticlePreview(effect, 2)).toEqual(original);
});

it("releases shared capacity after expiry for a different emitter's next birth", () => {
  const effect = sharedCapacityFixture();
  effect.modifiers = [16];
  effect.nodes.find((node) => node.id === 12)!.data.value = 0.3;
  expect(sampleParticlePreview(effect, 0.6).particles.map((particle) => particle.id)).toEqual(["31:0"]);
  expect(sampleParticlePreview(effect, 0.9).particles).toEqual([]);
  const afterExpiry = sampleParticlePreview(effect, 1.1);
  expect(afterExpiry.warnings).toEqual([]);
  expect(afterExpiry.particles.map((particle) => particle.id)).toEqual(["30:0"]);
  effect.emitters.reverse();
  expect(sampleParticlePreview(effect, 1.1)).toEqual(afterExpiry);
});

it("does not let a failed emitter retain shared occupancy", () => {
  const effect = sharedCapacityFixture();
  effect.modifiers = [22];
  delete effect.nodes.find((node) => node.id === 31)!.inputs.flipbook_dimensions;
  const result = sampleParticlePreview(effect, 2);
  expect(result.particles.map((particle) => particle.id)).toEqual(["30:0"]);
  expect(result.warnings).toHaveLength(1);
  expect(result.warnings[0].message).toContain("Emitter 31: Flipbook time has no declared dimensions");
});

it("converts HSVA and its components through the shared Color value", () => {
  const effect = fixture();
  effect.modifiers = [];
  const value = (id: number, number: number) =>
    effect.nodes.push({ id, kind: "values:Float", data: { value: number }, inputs: {}, source });
  value(50, 0);
  value(51, 1);
  effect.nodes.push({
    id: 52,
    kind: "gfx:HSVA",
    data: {},
    inputs: {
      hue: { node: 50, output: "value" },
      saturation: { node: 51, output: "value" },
      value: { node: 51, output: "value" },
      α: { node: 51, output: "value" },
    },
    source,
  });
  effect.nodes.find((node) => node.id === 30)!.inputs.color = { node: 52, output: "hsva" };
  expect(sampleParticlePreview(effect, 1).particles[0].color).toEqual([1, 0, 0, 1]);
});

it("does not substitute values for unsupported emitter inputs or malformed expressions", () => {
  const effect = fixture();
  effect.nodes.find((node) => node.id === 0)!.kind = "common:compound";
  const failed = sampleParticlePreview(effect, 1);
  expect(failed.particles).toEqual([]);
  expect(failed.warnings[0].message).toContain("Unsupported node 0");
  effect.nodes.find((node) => node.id === 0)!.kind = "values:Float";
  effect.nodes.find((node) => node.id === 0)!.data.value = Infinity;
  expect(sampleParticlePreview(effect, 1).particles).toEqual([]);
});

it("bounds playback and pathological emission without returning a fabricated effect", () => {
  const effect = fixture();
  expect(sampleParticlePreview(effect, -1).warnings[0].message).toContain("times");
  expect(sampleParticlePreview(effect, 61).particles).toEqual([]);
  effect.nodes.find((node) => node.id === 0)!.data.value = 1e9;
  const result = sampleParticlePreview(effect, 1);
  expect(result.particles).toEqual([]);
  expect(result.warnings[0].message).toContain("preview limit");
});
