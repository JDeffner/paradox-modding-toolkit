import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { URI } from "vscode-uri";
import type { ParadoxSettings } from "@px-lsp/protocol/protocol";
import { DefinitionIndex, scanRoot } from "../src/index/indexer";
import { ReferenceIndex } from "../src/index/references";
import { computeMeshPreview, computeMeshUsages, type MeshSceneDependencies } from "../src/mesh/scene";

// Minimal documented binary records, independently assembled from the wire format.
function mesh(
  texture = "embedded.dds",
  width = 1,
  bones: string[] = [],
  skinBone = 0,
  missingBind?: number
): Uint8Array {
  const bytes: number[] = Array.from(Buffer.from("@@b@"));
  const object = (depth: number, name: string) =>
    bytes.push(...Array<number>(depth).fill(91), ...Buffer.from(name), 0);
  const prop = (name: string, type: "s" | "f" | "i", values: string | number[]) => {
    bytes.push(33, name.length, ...Buffer.from(name), type.charCodeAt(0));
    const data = typeof values === "string" ? Buffer.from(values + "\0") : Buffer.alloc(values.length * 4);
    if (Array.isArray(values))
      values.forEach((n, i) => (type === "f" ? data.writeFloatLE(n, i * 4) : data.writeInt32LE(n, i * 4)));
    const count = Buffer.alloc(4);
    count.writeInt32LE(typeof values === "string" ? 1 : values.length);
    bytes.push(...count);
    if (typeof values === "string") {
      count.writeInt32LE(data.length);
      bytes.push(...count);
    }
    bytes.push(...data);
  };
  prop("pdxasset", "i", [1, 0]);
  object(1, "object");
  object(2, "triangle");
  object(3, "mesh");
  prop("p", "f", [0, 0, 0, width, 0, 0, 0, 1, 0]);
  prop("tri", "i", [0, 2, 1]);
  object(4, "material");
  prop("shader", "s", "standard");
  prop("diff", "s", texture);
  if (bones.length) {
    object(4, "skin");
    prop("bones", "i", [1]);
    prop("ix", "i", [skinBone, skinBone, skinBone]);
    prop("w", "f", [1, 1, 1]);
  }
  object(3, "mesh");
  prop("p", "f", [0, 0, 0, width, 0, 0, 0, 1, 0]);
  prop("tri", "i", [0, 2, 1]);
  object(4, "material");
  prop("shader", "s", "standard");
  prop("diff", "s", texture);
  if (bones.length) {
    object(4, "skin");
    prop("bones", "i", [1]);
    prop("ix", "i", [skinBone, skinBone, skinBone]);
    prop("w", "f", [1, 1, 1]);
    object(3, "skeleton");
    bones.forEach((name, index) => {
      object(4, name);
      prop("ix", "i", [index]);
      if (index !== missingBind) prop("tx", "f", [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
    });
  }
  return Uint8Array.from(bytes);
}

function animation(names = ["root"]): Uint8Array {
  const bytes = [...Buffer.from("@@b@")];
  const object = (depth: number, name: string) =>
    bytes.push(...Array<number>(depth).fill(91), ...Buffer.from(name), 0);
  const prop = (name: string, type: "s" | "f" | "i", values: string | number[]) => {
    bytes.push(33, name.length, ...Buffer.from(name), type.charCodeAt(0));
    const data = typeof values === "string" ? Buffer.from(values + "\0") : Buffer.alloc(values.length * 4);
    if (Array.isArray(values))
      values.forEach((value, i) =>
        type === "f" ? data.writeFloatLE(value, i * 4) : data.writeInt32LE(value, i * 4)
      );
    const count = Buffer.alloc(4);
    count.writeInt32LE(typeof values === "string" ? 1 : values.length);
    bytes.push(...count);
    if (typeof values === "string") {
      count.writeInt32LE(data.length);
      bytes.push(...count);
    }
    bytes.push(...data);
  };
  prop("pdxasset", "i", [1, 0]);
  object(1, "info");
  prop("fps", "f", [30]);
  prop("sa", "i", [2]);
  prop("j", "i", [names.length]);
  for (const name of names) {
    object(2, name);
    prop("sa", "s", "t");
    prop("t", "f", [0, 0, 0]);
    prop("q", "f", [0, 0, 0, 1]);
    prop("s", "f", [1]);
  }
  object(1, "samples");
  prop("t", "f", [...names.flatMap(() => [0, 0, 0]), ...names.flatMap(() => [2, 0, 0])]);
  return Uint8Array.from(bytes);
}

describe("mesh scene resolution", () => {
  let root: string;
  let mod: string;
  let game: string;
  let deps: MeshSceneDependencies;
  const write = (rootDir: string, rel: string, text: string | Uint8Array) => {
    const file = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const uri = (file: string) => URI.file(file).toString();
  const asset = (name = "test_mesh", extra = "") =>
    `pdxmesh = { name = "${name}" file = "test.mesh" ${extra} }`;
  const index = (file: string, name: string, container: string, origin: "mod" | "vanilla" = "mod") =>
    deps.index.addAll([{ file, name, kind: "asset", container, source: origin, line: 0 }]);

  beforeEach(() => {
    const scratch = path.resolve(".local/testing");
    fs.mkdirSync(scratch, { recursive: true });
    root = fs.mkdtempSync(path.join(scratch, "mesh-scene-"));
    mod = path.join(root, "mod");
    game = path.join(root, "game");
    const settings: ParadoxSettings = {
      gamePath: game,
      modPath: mod,
      logsPath: null,
      parentPaths: [],
      locLanguage: "english",
      scopeInlayHints: false,
      diagnosticsIgnore: [],
      diagnosticsIgnorePatterns: [],
      diagnosticsVanilla: false,
    };
    deps = { settings, index: new DefinitionIndex(), refIndex: new ReferenceIndex() };
    write(game, "gfx/models/test.mesh", mesh());
    write(game, "gfx/models/embedded.dds", "texture fixture");
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("loads only the selected ordinary clip and exports skin linked to its skeleton", async () => {
    write(mod, "gfx/models/test.mesh", mesh("embedded.dds", 1, ["root"]));
    write(mod, "gfx/models/walk.anim", animation(["rig:root"]));
    write(mod, "gfx/models/broken.anim", "bad binary");
    const file = write(
      mod,
      "gfx/models/animated.asset",
      asset(
        "animated",
        'animation = { id = "walk" type = "walk.anim" } animation = { id = "broken" type = "broken.anim" } additive_animation = { id = "height" type = "walk.anim" }'
      )
    );
    const initial = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(initial.error).toBeUndefined();
    expect(initial.scene?.animations?.map((clip) => clip.id)).toEqual(["walk", "broken", "height"]);
    expect(initial.scene?.parts[0].skin).toEqual({
      skeleton: 0,
      stride: 1,
      boneIndices: [0, 0, 0],
      weights: [1, 1, 1],
    });
    expect(initial.scene?.animation).toBeUndefined();
    expect(
      initial.scene?.parts
        .flatMap((part) => part.warnings)
        .some((warning) => warning.message.includes("Stored pose"))
    ).toBe(false);
    const selected = await computeMeshPreview({ uri: uri(file), animation: "walk" }, deps);
    expect(selected.error).toBeUndefined();
    expect(selected.scene?.animation).toMatchObject({ id: "walk", fps: 30, frameCount: 2 });
    expect(selected.scene?.animation?.tracks[0].translations).toEqual([0, 0, 0, 2, 0, 0]);
    expect(selected.scene?.dependencies).toContain(uri(path.join(mod, "gfx/models/walk.anim")));
    expect(selected.scene?.parts[0].warnings.some((w) => w.message.includes("Stored pose"))).toBe(false);
    const additive = await computeMeshPreview({ uri: uri(file), animation: "height" }, deps);
    expect(additive.scene?.animation).toBeUndefined();
    expect(additive.scene?.warnings.some((w) => w.message.includes("Additive animation"))).toBe(true);
    const malformed = await computeMeshPreview({ uri: uri(file), animation: "broken" }, deps);
    expect(malformed.scene?.animation).toBeUndefined();
    expect(malformed.scene?.warnings.some((w) => w.message.includes("header"))).toBe(true);
  });

  it("discovers raw-mesh adjacent animation owners using current dirty sources with indexing disabled", async () => {
    deps.settings.indexAssets = false;
    const meshFile = write(mod, "gfx/models/test.mesh", mesh("embedded.dds", 1, ["root"]));
    const assetFile = write(mod, "gfx/models/near.asset", asset());
    deps.openAssets = () => [
      {
        uri: uri(assetFile),
        text: asset("dirty_animated", 'animation = { id = "fresh" type = "new.anim" }'),
      },
    ];
    const initial = await computeMeshPreview({ uri: uri(meshFile) }, deps);
    expect(initial.scene?.animations?.[0]).toMatchObject({
      id: "fresh",
      resource: { error: "Missing resource: new.anim" },
    });
    expect(initial.scene?.dependencies).toContain(uri(path.join(mod, "gfx/models/new.anim")));
    const missingSelection = await computeMeshPreview({ uri: uri(meshFile), animation: "fresh" }, deps);
    expect(missingSelection.scene?.parts).toHaveLength(2);
    expect(missingSelection.scene?.animation).toBeUndefined();
    expect(
      missingSelection.scene?.warnings.some((warning) => warning.message.includes("Missing resource"))
    ).toBe(true);
    write(mod, "gfx/models/new.anim", animation());
    expect(
      (await computeMeshPreview({ uri: uri(meshFile), animation: "fresh" }, deps)).scene?.animation?.id
    ).toBe("fresh");
  });

  it("offers disambiguated direct animation owners and accepts an explicit unowned model", async () => {
    write(mod, "gfx/models/test.mesh", mesh("embedded.dds", 1, ["root"]));
    const animationFile = write(mod, "gfx/models/shared.anim", animation());
    const file = write(
      mod,
      "gfx/models/owners.asset",
      asset("first", 'animation = { id = "clip_a" type = "shared.anim" }') +
        asset("second", 'animation = { id = "clip_b" type = "shared.anim" }')
    );
    index(file, "first", "pdxmesh");
    index(file, "second", "pdxmesh");
    const choices = await computeMeshPreview({ uri: uri(animationFile) }, deps);
    expect(choices.choices?.map((c) => [c.name, c.animation])).toEqual([
      ["first", "clip_a"],
      ["second", "clip_b"],
    ]);
    const chosen = await computeMeshPreview(
      { uri: uri(animationFile), meshUri: uri(file), name: "second", animation: "clip_b" },
      deps
    );
    expect(chosen.scene?.animation?.id).toBe("clip_b");
    const orphan = write(mod, "elsewhere/orphan.anim", animation());
    const missing = await computeMeshPreview({ uri: uri(orphan) }, deps);
    expect(missing.meshRequired).toBe(true);
    expect(missing.error).toContain("compatible");
    const fallback = await computeMeshPreview({ uri: uri(orphan), meshUri: uri(file), name: "first" }, deps);
    expect(fallback.scene?.animation?.id).toBe("orphan");
  });

  it("reports incompatible or ambiguous bone matching and invalid skin references", async () => {
    const file = write(
      mod,
      "gfx/models/model.asset",
      asset("animated", 'animation = { id = "clip" type = "clip.anim" }')
    );
    const meshFile = write(mod, "gfx/models/test.mesh", mesh("embedded.dds", 1, ["root"]));
    write(mod, "gfx/models/clip.anim", animation(["other"]));
    expect(
      (await computeMeshPreview({ uri: uri(file), animation: "clip" }, deps)).scene?.warnings.some((w) =>
        w.message.includes("no bones")
      )
    ).toBe(true);
    write(mod, "gfx/models/clip.anim", animation(["root", "root"]));
    expect(
      (await computeMeshPreview({ uri: uri(file), animation: "clip" }, deps)).scene?.warnings.some((w) =>
        w.message.includes("Several animation tracks")
      )
    ).toBe(true);
    write(mod, "gfx/models/clip.anim", animation());
    fs.writeFileSync(meshFile, mesh("embedded.dds", 1, ["a:root", "b:root"]));
    expect(
      (await computeMeshPreview({ uri: uri(file), animation: "clip" }, deps)).scene?.warnings.some((w) =>
        w.message.includes("several bones")
      )
    ).toBe(true);
    fs.writeFileSync(meshFile, mesh("embedded.dds", 1, ["root", "unmatched"], 0, 1));
    const missingBind = await computeMeshPreview({ uri: uri(file), animation: "clip" }, deps);
    expect(missingBind.scene?.animation).toBeUndefined();
    expect(missingBind.scene?.animations?.[0].id).toBe("clip");
    expect(
      missingBind.scene?.warnings.some((warning) => warning.message.includes("inverse bind transforms"))
    ).toBe(true);
    fs.writeFileSync(meshFile, mesh("embedded.dds", 1, ["root"], 99));
    expect((await computeMeshPreview({ uri: uri(file) }, deps)).error).toContain("missing bone 99");
  });

  it("selects animation files from mod overlays and a true vanilla baseline", async () => {
    const model = asset("animated", 'animation = { id = "clip" type = "clip.anim" }');
    const modFile = write(mod, "gfx/models/model.asset", model);
    write(game, "gfx/models/model.asset", model);
    write(mod, "gfx/models/test.mesh", mesh("embedded.dds", 1, ["root"]));
    write(game, "gfx/models/test.mesh", mesh("embedded.dds", 1, ["root"]));
    write(mod, "gfx/models/clip.anim", animation(["mod:root"]));
    write(game, "gfx/models/clip.anim", animation(["vanilla:root"]));
    const current = await computeMeshPreview({ uri: uri(modFile), animation: "clip" }, deps);
    expect(current.scene?.animation?.tracks[0].name).toBe("mod:root");
    const vanilla = await computeMeshPreview({ uri: uri(modFile), animation: "clip", vanilla: true }, deps);
    expect(vanilla.scene?.animation?.tracks[0].name).toBe("vanilla:root");
    expect(vanilla.scene?.animations?.[0].resource.origin).toBe("vanilla");
    const directBaseline = await computeMeshPreview(
      { uri: uri(path.join(mod, "gfx/models/clip.anim")), vanilla: true },
      deps
    );
    expect(directBaseline.scene?.animation?.tracks[0].name).toBe("vanilla:root");
    expect(directBaseline.scene?.dependencies.every((dependency) => !dependency.startsWith(uri(mod)))).toBe(
      true
    );
  });

  it("resolves imported animation sets with dirty overlay sources and their own resource paths", async () => {
    const model = asset("importer", 'import = { type = skeletal_animation_set name = "shared" }');
    const modelFile = write(mod, "gfx/models/model.asset", model);
    write(game, "gfx/models/model.asset", model);
    write(mod, "gfx/models/test.mesh", mesh("embedded.dds", 1, ["root"]));
    write(game, "gfx/models/test.mesh", mesh("embedded.dds", 1, ["root"]));
    const setFile = write(mod, "gfx/animations/set.asset", 'skeletal_animation_set = { name = "shared" }');
    const vanillaSet = write(
      game,
      "gfx/animations/set.asset",
      'skeletal_animation_set = { name = "shared" animation = { id = "base" type = "base.anim" } }'
    );
    index(setFile, "shared", "skeletal_animation_set");
    index(vanillaSet, "shared", "skeletal_animation_set", "vanilla");
    index(modelFile, "importer", "pdxmesh");
    index(path.join(game, "gfx/models/model.asset"), "importer", "pdxmesh", "vanilla");
    const clipFile = write(mod, "gfx/animations/current.anim", animation(["dirty:root"]));
    write(game, "gfx/animations/base.anim", animation(["base:root"]));
    deps.openAssets = () => [
      {
        uri: uri(setFile),
        text: 'skeletal_animation_set = { name = "shared" animation = { id = "current" type = "current.anim" } }',
      },
    ];
    const current = await computeMeshPreview({ uri: uri(modelFile), animation: "current" }, deps);
    expect(current.scene?.animation?.tracks[0].name).toBe("dirty:root");
    expect(current.scene?.animations?.[0]).toMatchObject({
      source: { uri: uri(setFile) },
      resource: { fsPath: clipFile, origin: "mod" },
    });
    expect(current.scene?.dependencies).toContain(uri(setFile));
    const direct = await computeMeshPreview({ uri: uri(clipFile) }, deps);
    expect(direct.scene?.animation?.id).toBe("current");
    deps.refIndex.addAll([
      {
        name: "irrelevant_selected_name",
        file: setFile,
        kinds: ["asset"],
        line: 99,
        startChar: 0,
        endChar: 5,
      },
    ]);
    const usages = await computeMeshUsages({ uri: uri(clipFile), name: "irrelevant_selected_name" }, deps);
    expect(usages.sources).toEqual([expect.objectContaining({ uri: uri(modelFile), name: "importer" })]);
    const vanilla = await computeMeshPreview({ uri: uri(modelFile), animation: "base", vanilla: true }, deps);
    expect(vanilla.scene?.animation?.tracks[0].name).toBe("base:root");
    expect(vanilla.scene?.animations?.[0].source?.uri).toBe(uri(vanillaSet));
  });

  it("keeps the mesh usable when imported sets are missing or cyclic", async () => {
    const file = write(
      mod,
      "gfx/models/model.asset",
      asset("importer", 'import = { type = skeletal_animation_set name = "absent" }')
    );
    const missing = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(missing.scene?.parts).toHaveLength(2);
    expect(
      missing.scene?.warnings.some((warning) =>
        warning.message.includes("Cannot resolve animation set 'absent'")
      )
    ).toBe(true);
    deps.openAssets = () => [
      {
        uri: uri(file),
        text:
          asset("importer", 'import = { type = skeletal_animation_set name = "cycle" }') +
          'skeletal_animation_set = { name = "cycle" import = { type = skeletal_animation_set name = "cycle" } animation = { id = "available" type = "available.anim" } }',
      },
    ];
    const cycle = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(cycle.scene?.parts).toHaveLength(2);
    expect(cycle.scene?.animations?.[0].id).toBe("available");
    expect(cycle.scene?.warnings.some((warning) => warning.message.includes("Cyclic animation import"))).toBe(
      true
    );
  });

  it("previews raw geometry with indexing disabled and material/resource provenance", async () => {
    deps.settings.indexAssets = false;
    const file = write(mod, "gfx/models/test.mesh", mesh());
    write(mod, "gfx/models/embedded.dds", "override");
    const result = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(result.error).toBeUndefined();
    expect(result.scene?.parts[0]).toMatchObject({
      positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
      indices: [0, 2, 1],
      shader: "standard",
    });
    expect(result.scene?.parts[0].textures[0]).toMatchObject({ slot: "diffuse", origin: "mod" });
    expect(result.scene?.parts[0].warnings[0].kind).toBe("approximation");
    const usages = await computeMeshUsages({ uri: uri(file) }, deps);
    expect(usages.limitation).toContain("disabled");
  });

  it("returns named choices and uses current unsaved text without parse-cache reuse", async () => {
    const file = write(
      mod,
      "gfx/models/test.asset",
      asset() + '\nentity = { name = "unit" pdxmesh = "test_mesh" }'
    );
    deps.openAssets = () => [
      {
        uri: uri(file),
        text:
          asset("dirty_mesh", "scale = 2") +
          '\nentity = { name = "dirty_unit" pdxmesh = "dirty_mesh" scale = 3 }',
      },
    ];
    const choices = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(choices.choices?.map((c) => c.name)).toEqual(["dirty_mesh", "dirty_unit"]);
    const selected = await computeMeshPreview({ uri: uri(file), name: "dirty_unit" }, deps);
    expect(selected.scene?.scale).toBe(6);
    expect(selected.scene?.source?.name).toBe("dirty_unit");
    deps.openAssets = () => [{ uri: uri(file), text: asset("dirty_mesh", "scale = 5") }];
    expect((await computeMeshPreview({ uri: uri(file) }, deps)).scene?.scale).toBe(5);
  });

  it("resolves unsaved referenced asset definitions and exact part material overrides", async () => {
    const entityFile = write(
      mod,
      "gfx/models/unit.asset",
      'entity = { name = "unit" pdxmesh = "fresh_mesh" }'
    );
    const meshFile = write(mod, "gfx/models/model.asset", asset("old_mesh"));
    const dirty = asset(
      "fresh_mesh",
      'meshsettings = { name = "triangle" index = 1 texture_diffuse = "override.dds" shader = "new_shader" }'
    );
    deps.openAssets = () => [{ uri: uri(meshFile), text: dirty }];
    write(mod, "gfx/models/override.dds", "override");
    const preview = await computeMeshPreview({ uri: uri(entityFile) }, deps);
    expect(preview.error).toBeUndefined();
    expect(preview.scene?.parts[0].textures[0].reference).toBe("embedded.dds");
    expect(preview.scene?.parts[1].textures).toHaveLength(1);
    expect(preview.scene?.parts[1].textures[0]).toMatchObject({
      reference: "override.dds",
      origin: "mod",
      slot: "diffuse",
    });
    expect(preview.scene?.parts[1].shader).toBe("new_shader");
    expect(preview.scene?.parts[1].source?.uri).toBe(uri(meshFile));
    expect(preview.scene?.dependencies).toContain(uri(meshFile));
  });

  it("returns current choices when an unsaved rename makes the selected name stale", async () => {
    const file = write(mod, "gfx/models/renamed.asset", asset("original"));
    expect((await computeMeshPreview({ uri: uri(file), name: "original" }, deps)).scene?.name).toBe(
      "original"
    );
    deps.openAssets = () => [{ uri: uri(file), text: asset("renamed") }];
    const stale = await computeMeshPreview({ uri: uri(file), name: "original" }, deps);
    expect(stale.scene).toBeUndefined();
    expect(stale.error).toContain("No definition named 'original'");
    expect(stale.choices?.map((choice) => choice.name)).toEqual(["renamed"]);
    expect(stale.choices?.[0].source.uri).toBe(uri(file));
    expect((await computeMeshPreview({ uri: uri(file), name: "renamed" }, deps)).scene?.name).toBe("renamed");
    deps.openAssets = () => [{ uri: uri(file), text: "" }];
    const removed = await computeMeshPreview({ uri: uri(file), name: "original" }, deps);
    expect(removed.scene).toBeUndefined();
    expect(removed.error).toContain("No definition named 'original'");
    expect(removed.choices).toEqual([]);
  });

  it("resolves indexed overlays and does not reintroduce renamed dirty definitions", async () => {
    const entity = write(mod, "gfx/models/unit.asset", 'entity = { name = "unit" pdxmesh = "named" }');
    const vanilla = write(game, "gfx/models/model.asset", asset("named", "scale = 1"));
    const override = write(mod, "gfx/models/model.asset", asset("named", "scale = 7"));
    index(vanilla, "named", "pdxmesh", "vanilla");
    index(override, "named", "pdxmesh");
    expect((await computeMeshPreview({ uri: uri(entity) }, deps)).scene?.scale).toBe(7);
    deps.openAssets = () => [{ uri: uri(override), text: asset("renamed") }];
    expect((await computeMeshPreview({ uri: uri(entity) }, deps)).error).toContain(
      "Cannot resolve pdxmesh 'named'"
    );
  });

  it("resolves an entity's mesh through the mod database ahead of its same-file vanilla definition", async () => {
    const vanillaFile = write(
      game,
      "gfx/models/00_local.asset",
      asset("named", "scale = 1") + '\nentity = { name = "unit" pdxmesh = "named" }'
    );
    const modFile = write(
      mod,
      "gfx/models/99_override.asset",
      asset("named", "scale = 5").replace("test.mesh", "override.mesh")
    );
    write(mod, "gfx/models/override.mesh", mesh("embedded.dds", 7));
    index(vanillaFile, "named", "pdxmesh", "vanilla");
    index(vanillaFile, "unit", "entity", "vanilla");
    index(modFile, "named", "pdxmesh");
    const current = await computeMeshPreview({ uri: uri(vanillaFile), name: "unit" }, deps);
    expect(current.scene?.scale).toBe(5);
    expect(current.scene?.parts[0].positions[3]).toBe(7);
    expect(current.scene?.parts[0].source?.uri).toBe(uri(modFile));
    expect(current.scene?.source?.uri).toBe(uri(vanillaFile));
    const baseline = await computeMeshPreview({ uri: uri(vanillaFile), name: "unit", vanilla: true }, deps);
    expect(baseline.scene?.scale).toBe(1);
    expect(baseline.scene?.parts[0].positions[3]).toBe(1);
    const explicit = await computeMeshPreview({ uri: uri(vanillaFile), name: "named" }, deps);
    expect(explicit.scene?.scale).toBe(1);
    expect(explicit.scene?.parts[0].source?.uri).toBe(uri(vanillaFile));
  });

  it("uses the later same-root filename ahead of an entity's local mesh definition", async () => {
    const localFile = write(
      mod,
      "gfx/models/00_local.asset",
      asset("named", "scale = 1") + '\nentity = { name = "unit" pdxmesh = "named" }'
    );
    const laterFile = write(mod, "gfx/models/99_override.asset", asset("named", "scale = 8"));
    deps.index.addAll(scanRoot(mod, "mod", { locLanguage: "english" }));
    expect(deps.index.lookupAll("named").map((def) => def.file)).toEqual([localFile, laterFile]);
    const preview = await computeMeshPreview({ uri: uri(localFile), name: "unit" }, deps);
    expect(preview.scene?.scale).toBe(8);
    expect(preview.scene?.parts[0].source?.uri).toBe(uri(laterFile));
    expect((await computeMeshPreview({ uri: uri(localFile), name: "named" }, deps)).scene?.scale).toBe(1);
  });

  it("layers entity meshsettings over mesh materials with the entity's own source and paths", async () => {
    const meshFile = write(
      mod,
      "gfx/models/model.asset",
      asset(
        "named",
        'meshsettings = { name = "triangle" index = 1 shader = "mesh_shader" texture_diffuse = "mesh.dds" }'
      )
    );
    index(meshFile, "named", "pdxmesh");
    const entityFile = write(
      mod,
      "gfx/entities/unit.asset",
      'entity = { name = "unit" pdxmesh = "named" meshsettings = { name = "triangle" index = 1 texture_diffuse = "entity.dds" } }'
    );
    write(mod, "gfx/entities/entity.dds", "entity material");
    const result = await computeMeshPreview({ uri: uri(entityFile) }, deps);
    expect(result.error).toBeUndefined();
    expect(result.scene?.parts[1].shader).toBe("mesh_shader");
    expect(result.scene?.parts[1].id).toBe("triangle:0:1");
    expect(result.scene?.parts[1].source?.uri).toBe(uri(entityFile));
    expect(result.scene?.parts[1].textures[0]).toMatchObject({
      reference: "entity.dds",
      fsPath: path.join(mod, "gfx/entities/entity.dds"),
    });
  });

  it("uses same-file scalar variables and reports unknown names and cycles", async () => {
    const file = write(
      mod,
      "gfx/models/variables.asset",
      '@material = "local.dds"\n@alias = @material\n@size = 3\n' +
        asset(
          "variable_mesh",
          'scale = @size meshsettings = { name = "triangle" index = 0 texture_diffuse = @alias }'
        )
    );
    write(mod, "gfx/models/local.dds", "local material");
    const result = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(result.scene?.scale).toBe(3);
    expect(result.scene?.parts[0].textures[0].reference).toBe("local.dds");
    deps.openAssets = () => [{ uri: uri(file), text: asset("variable_mesh", "scale = @missing") }];
    expect((await computeMeshPreview({ uri: uri(file) }, deps)).error).toContain(
      "Unresolved asset variable '@missing'"
    );
    deps.openAssets = () => [
      { uri: uri(file), text: "@a = @b\n@b = @a\n" + asset("variable_mesh", "scale = @a") },
    ];
    expect((await computeMeshPreview({ uri: uri(file) }, deps)).error).toContain("Cyclic asset variable");
  });

  it("compares a true vanilla asset including baseline geometry, materials and source scale", async () => {
    const modFile = write(
      mod,
      "gfx/models/test.asset",
      asset(
        "named",
        'scale = 9 meshsettings = { name = "triangle" index = 0 texture_diffuse = "mod.dds" shader = "mod_shader" }'
      )
    );
    write(mod, "gfx/models/test.mesh", mesh("mod.dds", 7));
    write(mod, "gfx/models/mod.dds", "mod");
    write(
      game,
      "gfx/models/test.asset",
      asset(
        "named",
        'scale = 2 meshsettings = { name = "triangle" index = 0 texture_diffuse = "base.dds" shader = "base_shader" }'
      )
    );
    write(game, "gfx/models/base.dds", "base");
    deps.openAssets = () => [{ uri: uri(modFile), text: asset("named", "scale = 99") }];
    const preview = await computeMeshPreview({ uri: uri(modFile), name: "named", vanilla: true }, deps);
    expect(preview.scene?.scale).toBe(2);
    expect(preview.scene?.parts[0].positions[3]).toBe(1);
    expect(preview.scene?.parts[0].shader).toBe("base_shader");
    expect(preview.scene?.parts[0].textures[0]).toMatchObject({ reference: "base.dds", origin: "vanilla" });
    expect(preview.scene?.dependencies.every((dep) => !dep.startsWith(uri(mod)))).toBe(true);
    const raw = await computeMeshPreview(
      { uri: uri(path.join(mod, "gfx/models/test.mesh")), vanilla: true },
      deps
    );
    expect(raw.scene?.parts[0].positions[3]).toBe(1);
  });

  it("reports missing files separately from shader approximation and malformed binaries", async () => {
    const file = write(mod, "gfx/models/test.asset", asset());
    fs.unlinkSync(path.join(game, "gfx/models/test.mesh"));
    const missing = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(missing.error).toContain("Missing resource");
    expect(missing.dependencies).toContain(uri(file));
    expect(missing.dependencies).toContain(uri(path.join(mod, "gfx/models/test.mesh")));
    expect(missing.dependencies).toContain(uri(path.join(game, "gfx/models/test.mesh")));
    write(mod, "gfx/models/test.mesh", "bad binary");
    expect((await computeMeshPreview({ uri: uri(file) }, deps)).error).toMatch(/header|signature/i);
    write(mod, "gfx/models/test.mesh", mesh("absent.dds"));
    const preview = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(preview.scene?.parts[0].warnings.map((w) => w.kind)).toEqual(["approximation", "missing"]);
    expect(preview.scene?.dependencies).toContain(uri(path.join(mod, "gfx/models/absent.dds")));
    expect((await computeMeshPreview({ uri: "https://example.com/test.mesh" }, deps)).error).toContain(
      "file URI"
    );
  });

  it("lists attachment sources and explicit assembly limits without placing geometry", async () => {
    const file = write(
      mod,
      "gfx/models/test.asset",
      asset() +
        '\nentity = { name = "attachment" }\nentity = { name = "unit" pdxmesh = "test_mesh" attach = { hand = "attachment" absent = "unknown" } }'
    );
    const preview = await computeMeshPreview({ uri: uri(file), name: "unit" }, deps);
    expect(preview.scene?.attachments.map((a) => a.status)).toEqual(["not rendered", "missing"]);
    expect(preview.scene?.attachments[0].source?.name).toBe("attachment");
    expect(preview.scene?.warnings.some((w) => w.message.includes("Full entity assembly"))).toBe(true);
    expect(preview.scene?.parts).toHaveLength(2);
  });

  it("finds binary-path usage through indexed asset text and names through the reference index", async () => {
    const file = write(mod, "gfx/models/test.asset", asset());
    index(file, "test_mesh", "pdxmesh");
    const raw = await computeMeshUsages({ uri: uri(path.join(game, "gfx/models/test.mesh")) }, deps);
    expect(raw.sources).toHaveLength(1);
    expect(raw.sources[0].name).toBe("test_mesh");
    deps.refIndex.addAll([{ name: "unit", file, kinds: ["asset"], line: 4, startChar: 3, endChar: 7 }]);
    const named = await computeMeshUsages({ uri: uri(file), name: "unit" }, deps);
    expect(named.sources[0]).toMatchObject({ line: 4, character: 3, name: "unit" });
    expect(named.limitation).toContain("vanilla");
  });

  it("previews dirty particle sources with overlay textures and an independent vanilla baseline", async () => {
    const particle = (texture: string) =>
      `max_particles = 10 graph = { nodes = { pdxns:gfx:Texture = { id = 1 node = { texture_file = "${texture}" } inputs = {} } } }`;
    const file = write(mod, "gfx/particles/flame.particle2", "malformed disk source");
    write(game, "gfx/particles/flame.particle2", particle("base.dds"));
    write(game, "gfx/particles/base.dds", "baseline texture");
    write(game, "gfx/particles/current.dds", "vanilla texture");
    const override = write(mod, "gfx/particles/current.dds", "mod texture");
    deps.readText = async (requested) =>
      requested.toLowerCase() === file.toLowerCase()
        ? particle("current.dds")
        : fs.promises.readFile(requested, "utf8");
    const current = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(current.error).toBeUndefined();
    expect(current.scene?.parts).toEqual([]);
    expect(current.scene?.particles?.textures[0]).toMatchObject({
      reference: "current.dds",
      fsPath: override,
      origin: "mod",
    });
    expect(current.scene?.dependencies).toContain(uri(override));
    const baseline = await computeMeshPreview({ uri: uri(file), vanilla: true }, deps);
    expect(baseline.scene?.particles?.textures[0]).toMatchObject({
      reference: "base.dds",
      origin: "vanilla",
    });
    expect(baseline.scene?.dependencies.every((dependency) => !dependency.startsWith(uri(mod)))).toBe(true);
    deps.readText = async () => particle("exported.dds");
    const missing = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(missing.scene?.particles?.textures[0].error).toContain("Missing resource");
    expect(missing.scene?.dependencies).toContain(uri(path.join(mod, "gfx/particles/exported.dds")));
    deps.readText = async () => "max_particles = 10 graph = {";
    const malformed = await computeMeshPreview({ uri: uri(file) }, deps);
    expect(malformed.error).toContain("Malformed particle source");
    expect(malformed.dependencies).toContain(uri(file));
  });

  it("finds particle event usages from effective dirty entity sources and the vanilla baseline", async () => {
    const particleFile = write(mod, "gfx/particles/flame.particle2", "particle source");
    write(game, "gfx/particles/flame.particle2", "baseline particle source");
    const entityFile = write(mod, "gfx/entities/effect.asset", 'entity = { name = "unit" }');
    const baselineEntity = write(
      game,
      "gfx/entities/effect.asset",
      'entity = { name = "unit" state = { name = "idle" event = { particle = "flame" } } }'
    );
    index(entityFile, "unit", "entity");
    index(baselineEntity, "unit", "entity", "vanilla");
    deps.openAssets = () => [
      {
        uri: uri(entityFile),
        text: 'entity = { name = "unit"\n state = { name = "idle"\n event = { particle = "flame" }\n start_event = { particle = "flame" } }\n particle = "flame" }',
      },
    ];
    deps.refIndex.addAll([
      { name: "wrong_resource_type", file: entityFile, kinds: ["asset"], line: 99, startChar: 0, endChar: 5 },
    ]);
    const current = await computeMeshUsages({ uri: uri(particleFile), name: "wrong_resource_type" }, deps);
    expect(current.sources.map((entry) => [entry.uri, entry.name, entry.line])).toEqual([
      [uri(entityFile), "unit", 2],
      [uri(entityFile), "unit", 3],
    ]);
    const baseline = await computeMeshUsages({ uri: uri(particleFile), vanilla: true }, deps);
    expect(baseline.sources).toEqual([expect.objectContaining({ uri: uri(baselineEntity), name: "unit" })]);
    deps.settings.indexAssets = false;
    const limited = await computeMeshUsages({ uri: uri(particleFile) }, deps);
    expect(limited.sources).toHaveLength(2);
    expect(limited.limitation).toContain("Asset indexing is disabled");
    expect(limited.limitation).not.toContain("Select a named asset");
  });

  it("disambiguates same-name pdxmesh and entity definitions by kind and respects indexing policy", async () => {
    const meshA = write(mod, "gfx/models/a.mesh", Buffer.from(mesh("a.dds")));
    const meshB = write(mod, "gfx/models/b.mesh", Buffer.from(mesh("b.dds")));
    const asset = write(
      mod,
      "gfx/models/shared.asset",
      'pdxmesh = { name = "shared" file = "a.mesh" }\n' +
        'pdxmesh = { name = "other" file = "b.mesh" }\n' +
        'entity = { name = "shared" pdxmesh = "other" }\n'
    );
    const initial = await computeMeshPreview({ uri: uri(asset) }, deps);
    expect(initial.choices?.map((c) => `${c.name}:${c.kind}`)).toEqual([
      "shared:pdxmesh",
      "other:pdxmesh",
      "shared:entity",
    ]);
    const asMesh = await computeMeshPreview({ uri: uri(asset), name: "shared", kind: "pdxmesh" }, deps);
    expect(asMesh.scene?.mesh.fsPath).toBe(meshA);
    const asEntity = await computeMeshPreview({ uri: uri(asset), name: "shared", kind: "entity" }, deps);
    expect(asEntity.scene?.mesh.fsPath).toBe(meshB);

    deps.settings.indexGroups = { assets: false };
    const disabledGroup = await computeMeshUsages({ uri: uri(meshA) }, deps);
    expect(disabledGroup.limitation).toContain("Asset indexing is disabled");
    deps.settings.indexGroups = undefined;
    deps.settings.indexExclude = ["gfx/**"];
    const excluded = await computeMeshUsages({ uri: uri(meshA) }, deps);
    expect(excluded.limitation).toContain("excludes some paths");
  });
});
