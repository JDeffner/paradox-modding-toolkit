import { afterAll, afterEach, describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { URI } from "vscode-uri";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { ParadoxSettings } from "@px-lsp/protocol/protocol";
import { ck3Profile } from "../src/games/ck3";
import { vic3Profile } from "../src/games/vic3";
import { setActiveProfile } from "../src/games/active";
import { lexResource } from "../src/features/resourceLexer";
import {
  provideResourceCompletion,
  provideResourceDefinition,
  provideResourceFolding,
  provideResourceFormatting,
  provideResourceHover,
  provideResourceLinks,
  provideResourceSymbols,
  resolveResourcePath,
} from "../src/features/resourceLanguage";
import { devPath } from "../../../scripts/devPaths";

const scratch = path.resolve(".local/testing/resource-language");
fs.mkdirSync(scratch, { recursive: true });
const root = fs.mkdtempSync(path.join(scratch, "suite-"));
const mod = path.join(root, "mod");
const game = path.join(root, "game");
const settings = { modPath: mod, gamePath: game, parentPaths: [] } as unknown as ParadoxSettings;
let serial = 0;
function document(text: string, relative = "gfx/FX/test.shader", language = "paradox-shader") {
  const marker = text.indexOf("|");
  const doc = TextDocument.create(
    URI.file(path.join(mod, `${++serial}`, relative)).toString(),
    language,
    1,
    text.replace("|", "")
  );
  return { doc, position: doc.positionAt(marker < 0 ? 0 : marker) };
}
function write(relative: string, content = "", contentRoot = mod) {
  const file = path.join(contentRoot, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return file;
}
afterEach(() => setActiveProfile(ck3Profile));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("mixed shader text", () => {
  it("outlines declarations and folds HLSL without parsing quoted/comment delimiters", () => {
    const { doc } = document(
      'Includes = { "constants.fxh" }\nPixelShader = {\n Code [[\n float4 Main(float2 uv) {\n // } Fake {\n return float4(uv, 0, 1);\n }\n ]]\n}\nEffect Standard {\n PixelShader = "Main"\n}\n/* Effect Fake { } */'
    );
    expect(provideResourceSymbols(doc).map((symbol) => symbol.name)).toEqual([
      "Includes",
      "PixelShader",
      "Main",
      "Standard",
    ]);
    expect(provideResourceFolding(doc).length).toBeGreaterThan(1);
    expect(provideResourceFormatting(doc, { tabSize: 2, insertSpaces: true })).toEqual([]);
  });
  it("does not invent declarations or links inside malformed strings and comments", () => {
    for (const text of ['/* Effect Hidden {\n file = "gfx/a.dds"', '"unterminated Effect Hidden {']) {
      const { doc } = document(text);
      expect(provideResourceSymbols(doc)).toEqual([]);
      expect(provideResourceLinks(doc, settings)).toEqual([]);
      expect(lexResource(text, true)[0].closed).toBe(false);
    }
  });
  it("resolves existing root paths with mod overrides and excludes comment links", () => {
    write("gfx/shared.dds", "vanilla", game);
    const override = write("gfx/shared.dds", "mod");
    const { doc, position } = document('Texture = "gfx/sha|red.dds"\n// Texture = "gfx/shared.dds"');
    expect(provideResourceDefinition(doc, position, settings)[0].uri).toBe(URI.file(override).toString());
    expect(provideResourceLinks(doc, settings)).toHaveLength(1);
    expect(provideResourceHover(doc, position, settings)).not.toBeNull();
    expect(resolveResourcePath(settings, doc, "../outside.dds")).toBeNull();
    expect(resolveResourcePath(settings, doc, "C:/outside.dds")).toBeNull();
  });
  it("completes local include files and uses the correct source range", () => {
    const { doc, position } = document('Includes = { "cons|" }');
    const relative = path.relative(mod, path.dirname(URI.parse(doc.uri).fsPath));
    write(path.join(relative, "constants.fxh"));
    const result = provideResourceCompletion(doc, position, settings);
    expect(result.items.map((item) => item.label)).toContain("constants.fxh");
    const edit = result.items.find((item) => item.label === "constants.fxh")!.textEdit!;
    expect(edit).toMatchObject({
      newText: "constants.fxh",
      range: { start: { line: 0, character: 14 }, end: position },
    });
  });
});

describe("resource configuration", () => {
  it("links list values in font configurations and map references without indexing them", () => {
    const font = write("fonts/Open_Sans/example.ttf");
    const { doc } = document(
      'fontfiles = { name = "Example" group = { files = { "fonts/Open_Sans/example.ttf" } } }',
      "fonts/fonts.font",
      "paradox-resource"
    );
    expect(provideResourceLinks(doc, settings)[0].target).toBe(URI.file(font).toString());
    expect(provideResourceSymbols(doc).length).toBeGreaterThan(0);
    const map = document(
      'heightmap_file = "map_data/packed_heightmap.png"',
      "map_data/heightmap.heightmap",
      "paradox-resource"
    );
    const image = write("map_data/packed_heightmap.png");
    expect(provideResourceLinks(map.doc, settings)[0].target).toBe(URI.file(image).toString());
  });
  it("provides only document-derived names and no gameplay completions", () => {
    const { doc, position } = document(
      "node = { max_particles = 5 }\nma|",
      "gfx/particles/test.particle2",
      "paradox-resource"
    );
    expect(provideResourceCompletion(doc, position, settings).items.map((item) => item.label)).toEqual([
      "max_particles",
      "ma",
    ]);
  });
  it("keeps unsupported profiles honest", () => {
    setActiveProfile(vic3Profile);
    const { doc, position } = document('Effect A {\n file = "gfx/a.dds"\n}');
    expect(provideResourceSymbols(doc)).toEqual([]);
    expect(provideResourceCompletion(doc, position, settings).items).toEqual([]);
    expect(provideResourceFolding(doc)).toEqual([]);
  });
  it("navigates each modifierpack field to the corresponding group's child without a background index", () => {
    const file = write(
      "gfx/portraits/portrait_modifiers/test.txt",
      "animations = { usage = none fat_additive = { dna_modifiers = {} } }\nanimations_props = { artifact_axe_equipped_prop = { dna_modifiers = {} } }"
    );
    write("gfx/portraits/portrait_animations/test.txt", "fat_additive = {}\nartifact_axe_equipped_prop = {}");
    for (const [field, value, line] of [
      ["animations", "fat_additive", 0],
      ["animations_props", "artifact_axe_equipped_prop", 1],
    ] as const) {
      const { doc, position } = document(
        `one_handed_axe = { portrait_modifier = { trigger = { exists = this } ${field} = ${value.slice(0, 3)}|${value.slice(3)} } }`,
        "gfx/portraits/portrait_animations/test.modifierpack",
        "paradox-ck3"
      );
      expect(provideResourceDefinition(doc, position, settings)).toEqual([
        {
          uri: URI.file(file).toString(),
          range: { start: { line, character: 0 }, end: { line, character: 0 } },
        },
      ]);
      const live = TextDocument.create(
        URI.file(file).toString(),
        "paradox-ck3",
        2,
        `\n\n${field} = { ${value} = {} }`
      );
      expect(provideResourceDefinition(doc, position, settings, () => live)[0].range.start.line).toBe(2);
    }
    const wrong = document(
      "portrait_modifier = { animations = artifact_axe_eq|uipped_prop }",
      "gfx/portraits/test.modifierpack",
      "paradox-ck3"
    );
    expect(provideResourceDefinition(wrong.doc, wrong.position, settings)).toEqual([]);
  });
});

const installedGame = devPath("gamePath", "ck3");
it.skipIf(!installedGame)("resolves installed modifierpack members to their declared groups", () => {
  const file = path.join(installedGame!, "gfx/portraits/portrait_animations/animations.modifierpack");
  const text = fs.readFileSync(file, "utf8");
  const doc = TextDocument.create(URI.file(file).toString(), "paradox-ck3", 1, text);
  for (const [value, relative] of [
    ["fat_additive", "gfx/portraits/portrait_modifiers/00_animation_expressions.txt"],
    ["artifact_axe_equipped_prop", "gfx/portraits/portrait_modifiers/00_animation_props.txt"],
  ]) {
    const target = provideResourceDefinition(doc, doc.positionAt(text.indexOf(value) + 2), {
      ...settings,
      modPath: null,
      gamePath: installedGame!,
    });
    expect(target[0].uri).toBe(URI.file(path.join(installedGame!, relative)).toString());
    const line = fs.readFileSync(path.join(installedGame!, relative), "utf8").split("\n")[
      target[0].range.start.line
    ];
    expect(line.trim()).toMatch(new RegExp(`^${value}\\s*=\\s*\\{`));
  }
});
it.skipIf(!installedGame)("reads real shader/font/map/particle shapes through the feature APIs", () => {
  for (const relative of [
    "gfx/FX/pdxmesh.shader",
    "fonts/fonts.font",
    "map_data/heightmap.heightmap",
    "gfx/particles/weapon_impact_1.particle2",
  ]) {
    const file = path.join(installedGame!, relative);
    const doc = TextDocument.create(
      URI.file(file).toString(),
      relative.endsWith(".shader") ? "paradox-shader" : "paradox-resource",
      1,
      fs.readFileSync(file, "utf8")
    );
    expect(provideResourceSymbols(doc).length).toBeGreaterThan(0);
    const links = provideResourceLinks(doc, { ...settings, gamePath: installedGame! });
    if (!relative.endsWith(".particle2")) expect(links.length).toBeGreaterThan(0);
  }
});
