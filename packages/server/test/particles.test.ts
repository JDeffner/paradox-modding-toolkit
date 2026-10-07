import { expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { URI } from "vscode-uri";
import { parseParticlePreview } from "../src/mesh/particles";
import { sampleParticlePreview } from "@px-lsp/protocol/particlePreview";
import { devPath } from "../../../scripts/devPaths";

const source = "file:///preview.particle2";
const resolve = (reference: string) => ({ reference, fsPath: `/game/${reference}`, origin: "vanilla" });
function graph(lowercase = false, extra = ""): string {
  const spelling = lowercase
    ? {
        nodes: "nodes",
        id: "id",
        node: "node",
        inputs: "inputs",
        link: "link",
        pin: "pin_id",
        linked: "linked_node",
        output: "linked_pin",
      }
    : {
        nodes: "Nodes",
        id: "Id",
        node: "Node",
        inputs: "Inputs",
        link: "Link",
        pin: "PinId",
        linked: "LinkedNode",
        output: "LinkedPin",
      };
  const node = (id: number, kind: string, data: string, inputs: Record<string, number> = {}) =>
    `pdxns:${kind}={ ${spelling.id}=${id} ${spelling.node}={${data}} ${spelling.inputs}={${Object.entries(
      inputs
    )
      .map(
        ([pin, linked]) =>
          `${spelling.link}={${spelling.pin}="${pin}" ${spelling.linked}=${linked} ${spelling.output}="${linked === 4 ? "texture" : linked === 7 ? "effect_flags" : "value"}"}`
      )
      .join(" ")}} }`;
  const values = [
    node(0, "values:Float", "value=2"),
    node(1, "values:Float", "value=3"),
    node(2, "values:ConstantVector3", "value={0 0 0}"),
    node(3, "values:Color", "value={1 1 1 1}"),
    node(4, "gfx:Texture", 'texture_file="gfx/particles/test.dds"'),
    node(5, "values:Int32", "value=1"),
    node(6, "values:Bool", "value=yes"),
    node(7, "particle:EffectFlags", "", { billboard: 6, emissive: 6, billboard_axis: 2 }),
    node(8, "particle:Emitter", "", {
      rate: 0,
      size: 1,
      position: 2,
      direction: 2,
      speed: 0,
      color: 3,
      texture: 4,
      tag: 5,
      effect_flags: 7,
    }),
  ];
  return `max_particles=10 graph={${spelling.nodes}={${values.join("\n")} ${extra}}}`;
}

it("normalizes both shipped graph spellings and keeps exact pin/user-data identifiers", () => {
  for (const lowercase of [false, true]) {
    const effect = parseParticlePreview(graph(lowercase), source, resolve);
    expect(effect.emitters).toEqual([8]);
    expect(effect.textures[0]).toMatchObject({
      reference: "gfx/particles/test.dds",
      slot: "particle:4",
      origin: "vanilla",
    });
    expect(sampleParticlePreview(effect, 1).particles).toHaveLength(2);
    expect(effect.nodes[8].source.line).toBeGreaterThan(0);
  }
});

it("rejects broken graph links, duplicate IDs, cycles and absent engine-dependent fields", () => {
  expect(() =>
    parseParticlePreview(graph().replace("LinkedNode=0 ", "LinkedNode=999 "), source, resolve)
  ).toThrow("absent node 999");
  expect(() => parseParticlePreview(graph().replace("Id=1 ", "Id=0 "), source, resolve)).toThrow("Duplicate");
  expect(() =>
    parseParticlePreview(
      graph().replace("Inputs={}", 'Inputs={Link={PinId="cycle" LinkedNode=0 LinkedPin="value"}}'),
      source,
      resolve
    )
  ).toThrow("Cyclic");
  expect(() =>
    parseParticlePreview(graph().replace('LinkedPin="texture"', 'LinkedPin="unknown"'), source, resolve)
  ).toThrow("unsupported output");
  expect(() => parseParticlePreview("max_particles=10 graph={", source, resolve)).toThrow("Malformed");
  expect(() =>
    parseParticlePreview(graph().replace("max_particles=10", "max_particles=100000"), source, resolve)
  ).toThrow("max_particles");
  const absent = graph().replace(/Link=\{PinId="rate"[^}]+\}/, "");
  const effect = parseParticlePreview(absent, source, resolve);
  expect(effect.emitters).toEqual([]);
  expect(effect.warnings[0].message).toContain("engine default");
});

it("reports critical unsupported graph paths without inventing an emitter", () => {
  const unsupported = graph().replace(
    "pdxns:values:Float={ Id=0 Node={value=2}",
    'pdxns:common:compound={ Id=0 Node={graph="Base with Variation"}'
  );
  const effect = parseParticlePreview(unsupported, source, resolve);
  expect(effect.emitters).toEqual([]);
  expect(effect.warnings.some((warning) => warning.message.includes("Base with Variation"))).toBe(true);
  expect(sampleParticlePreview(effect, 3).particles).toEqual([]);
});

it("retains missing-texture details and accepts current caller-supplied source text", () => {
  const missing = parseParticlePreview(graph(), source, (reference) => ({
    reference,
    error: "Missing resource",
  }));
  expect(missing.textures[0].error).toBe("Missing resource");
  expect(missing.emitters).toEqual([]);
  expect(missing.warnings.some((warning) => warning.kind === "missing")).toBe(true);
  const changed = parseParticlePreview(graph().replace("value=3", "value=7"), source, resolve);
  expect(sampleParticlePreview(changed, 1).particles[0].size).toEqual([7, 7]);
});

const gamePath = devPath("gamePath", "ck3");
it.skipIf(!gamePath)(
  "previews installed candle flipbook animation and reports unsupported smoke compounds",
  () => {
    const file = (relative: string) => path.join(gamePath!, "gfx/particles", relative);
    const resource = (reference: string) => ({
      reference,
      fsPath: path.join(gamePath!, reference),
      origin: "vanilla",
    });
    const candle = parseParticlePreview(
      fs.readFileSync(file("roco_candle.particle2"), "utf8"),
      URI.file(file("roco_candle.particle2")).toString(),
      resource
    );
    expect(candle.emitters).toHaveLength(1);
    expect(fs.existsSync(candle.textures[0].fsPath!)).toBe(true);
    const first = sampleParticlePreview(candle, 2);
    const later = sampleParticlePreview(candle, 2.3);
    expect(first.warnings).toEqual([]);
    expect(first.particles).toHaveLength(1);
    expect(first.particles[0]).toMatchObject({ size: [10, 10], position: [0, 2, 0], columns: 8, rows: 8 });
    expect(later.particles[0].frame).not.toBe(first.particles[0].frame);
    expect(sampleParticlePreview(candle, 2)).toEqual(first);
    const smoke = parseParticlePreview(
      fs.readFileSync(file("city/smoke_chimney.particle2"), "utf8"),
      URI.file(file("city/smoke_chimney.particle2")).toString(),
      resource
    );
    expect(smoke.warnings.some((warning) => /compound/.test(warning.message))).toBe(true);
    expect(smoke.emitters).toEqual([]);
  }
);
