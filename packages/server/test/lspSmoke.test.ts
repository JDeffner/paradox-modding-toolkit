/**
 * End-to-end LSP smoke test: fork the PACKAGED server bundle (dist/server.js)
 * over node IPC exactly like the VS Code client does (TransportKind.ipc →
 * --node-ipc), drive the real protocol — initialize with ParadoxInitOptions,
 * didOpen, completion + resolve, hover, definition, semantic tokens, the
 * paradox/scopeAt and paradox/guiTree requests — and assert sane answers.
 *
 * This is the closest headless stand-in for a live VS Code pass: it exercises
 * the exact client↔server wiring (bundle, transport, init options, custom
 * notifications) that unit tests bypass. Skipped when dist/server.js has not
 * been built (`npm run compile`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fork, type ChildProcess } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { URI } from "vscode-uri";
import { encodeDds } from "../src/dds";
import {
  meshPreviewRequest,
  meshUsagesRequest,
  type MeshPreviewResult,
  type MeshUsagesResult,
} from "@px-lsp/protocol/meshPreview";
import type {
  CodeAction,
  CompletionList,
  Hover,
  Location,
  SignatureHelp,
  TextDocumentEdit,
  TextEdit,
  WorkspaceEdit,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  createMessageConnection,
  IPCMessageReader,
  IPCMessageWriter,
  type MessageConnection,
} from "vscode-jsonrpc/node";
import {
  dependenciesRequest,
  configChangedNotification,
  dynastyTreeRequest,
  type DynastyTreeParams,
  type DynastyTreeResult,
  exampleWikiRequest,
  exampleWikiEntryRequest,
  type ExampleWikiDetail,
  type ExampleWikiIndex,
  guiDependenciesRequest,
  guiLayoutRequest,
  guiSourceEditRequest,
  guiTreeRequest,
  indexStatsRequest,
  definitionFormRequest,
  definitionEditRequest,
  locTextRequest,
  lookupLocRequest,
  modFileChangedNotification,
  type LocEntryInfo,
  type LocTextResult,
  modifierFormatsRequest,
  type DefinitionForm,
  type DefinitionEditResult,
  guiVocabularyRequest,
  guiWidgetEditRequest,
  guiWidgetInfoRequest,
  scopeAtRequest,
  snippetsRequest,
  snippetCatalogueRequest,
  type SnippetCatalogueResult,
  type SnippetsResult,
  statusNotification,
  type DependenciesResult,
  type GuiDependenciesResult,
  type GuiSourceEditResult,
  type GuiTextEdit,
  type GuiWidgetInfo,
  type ScopeAtResult,
  type StatusPayload,
} from "@px-lsp/protocol/protocol";

/** Apply a guiSourceEdit batch the way a host would: end-first, same text. */
function applyEdits(text: string, edits: GuiTextEdit[]): string {
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    text = text.slice(0, edit.start) + edit.newText + text.slice(edit.end);
  }
  return text;
}

const SERVER = path.join(__dirname, "..", "dist", "server.js");
const WIKIDOCS = path.join(__dirname, "..", "data", "ck3", "wikidocs");
const hasServer = fs.existsSync(SERVER);
// A silent skip here makes a "full suite green" omit the entire wire-level
// smoke, so the skip announces itself. Raw stderr, not console.warn: vitest
// swallows console output from files whose every test is skipped.
if (!hasServer) {
  process.stderr.write(
    `\nlspSmoke: SKIPPING every wire-level smoke test, ${SERVER} is not built. Run \`pnpm run compile\` first.\n`
  );
}
// Read from disk, not imported: this must catch a bundle whose inlined version
// drifted from the manifest the package publishes.
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version;

const EFFECTS_TXT = `# Gives gold to the character.
my_smoke_effect = {
	add_gold = 10
}
`;

const EVENTS_TXT = `namespace = smoke

smoke.1 = {
	type = character_event
	title = smoke.1.t
	immediate = {
		my_smoke_effect = yes
		my_parent_effect = yes
	}
	option = {
		name = smoke.1.a
	}
}

smoke.2 = {
	type = character_event
	immediate = {
		save_scope_as = smoke_actor
		capital_province = {
			change_development_level = 1
		}
		trigger_event = smoke.1
	}
}

# Can the character pay the toll?
scripted_trigger smoke_can_pay_trigger = {
	gold >= 5
}

smoke.3 = {
	type = character_event
	trigger = {
		smoke_can_pay_trigger = yes
		has_variable = smoke_toll
	}
	immediate = {
		set_variable = { name = smoke_toll value = 5 }
	}
}
# Nothing fires this and it fires nothing: the graph's default leaves it out.
smoke.3 = {
	type = character_event
	title = smoke.3.t
}

`;

// Parent-mod fixture (submod workflow): indexed via settings.parentPaths.
const PARENT_EFFECTS_TXT = `# Parent framework effect.
my_parent_effect = {
	add_prestige = 5
}
`;

// The parent is ALSO a workspace mod here (multi-mod workspace): its own
// references must be indexed, so find-references spans both mods.
const PARENT_EVENTS_TXT = `namespace = psmoke

psmoke.1 = {
	immediate = {
		my_smoke_effect = yes
	}
}
`;

// Dependency-parent fixture: a read-only parent that is NOT a workspace mod,
// so it only reaches the harvests through settings.parentPaths.
const DEP_MACRO_TXT = `macro = {
	description = "Smoke macro from a dependency parent."
	definition = "PxSmokeParentMacro(Value)"
	replace_with = "EqualTo_int32(Value, '(int32)0')"
}
`;

// A mod trait, so paradox/definitionForm has one to list and to load.
const TRAITS_TXT = `px_smoke_bold = {
	category = personality
	martial = 2
}
`;

/** A second trait, written by paradox/definitionEdit's upsertBlock. */
const MEEK_BLOCK = `px_smoke_meek = {
	category = personality
}`;

const GUI_TXT = `widget = {
	name = "smoke_root"
	flowcontainer = {
		name = "inner"
	}
}
`;

const ASSET_TXT = `pdxmesh = {
  name = "smoke_asset_mesh_a"
  file = "smoke.mesh"
}
entity = {
  name = "smoke_asset_entity"
  pdxmesh = "smoke_asset_mesh_a"
}
`;

const smokeProperty = (name: string, type: "i" | "f" | "s", values: number[] | string) => {
  const header = Buffer.from([33, name.length, ...Buffer.from(name), type.charCodeAt(0)]);
  if (typeof values === "string") {
    const data = Buffer.from(values + "\0");
    const counts = Buffer.alloc(8);
    counts.writeInt32LE(1);
    counts.writeInt32LE(data.length, 4);
    return Buffer.concat([header, counts, data]);
  }
  const data = Buffer.alloc(4 + values.length * 4);
  data.writeInt32LE(values.length);
  values.forEach((value, i) =>
    type === "f" ? data.writeFloatLE(value, 4 + i * 4) : data.writeInt32LE(value, 4 + i * 4)
  );
  return Buffer.concat([header, data]);
};
const SMOKE_MESH = (() => {
  return Buffer.concat([
    Buffer.from("@@b@"),
    smokeProperty("pdxasset", "i", [1, 0]),
    Buffer.from("[object\0[[triangle\0[[[mesh\0"),
    smokeProperty("p", "f", [0, 0, 0, 1, 0, 0, 0, 1, 0]),
    smokeProperty("tri", "i", [0, 2, 1]),
  ]);
})();
const SMOKE_SKINNED_MESH = Buffer.concat([
  SMOKE_MESH,
  Buffer.from("[[[[skin\0"),
  smokeProperty("bones", "i", [1]),
  smokeProperty("ix", "i", [0, 0, 0]),
  smokeProperty("w", "f", [1, 1, 1]),
  Buffer.from("[[[skeleton\0[[[[root\0"),
  smokeProperty("ix", "i", [0]),
  smokeProperty("tx", "f", [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
]);
const SMOKE_ANIMATION = Buffer.concat([
  Buffer.from("@@b@"),
  smokeProperty("pdxasset", "i", [1, 0]),
  Buffer.from("[info\0"),
  smokeProperty("fps", "f", [30]),
  smokeProperty("sa", "i", [2]),
  smokeProperty("j", "i", [1]),
  Buffer.from("[[root\0"),
  smokeProperty("sa", "s", "t"),
  smokeProperty("t", "f", [0, 0, 0]),
  smokeProperty("q", "f", [0, 0, 0, 1]),
  smokeProperty("s", "f", [1]),
  Buffer.from("[samples\0"),
  smokeProperty("t", "f", [0, 0, 0, 1, 0, 0]),
]);

// The one door .gui has into script, plus the loc keys a panel names: the
// subject of paradox/guiDependencies and of `dependencies` with `guiUses`.
const SGUI_TXT = `smoke_open_gui = {
	scope = character
	effect = {
		trigger_event = smoke.1
		smoke_gui_effect = yes
	}
}
`;

// Its own file, and its own effect: the chain hop must be visible on the wire
// without changing my_smoke_effect's reference count, which other smokes pin.
const GUI_EFFECT_TXT = `smoke_gui_effect = {
	trigger_event = smoke.2
}
`;

const GUI_PANEL_TXT = `window = {
	name = "smoke_panel"
	widget = {
		name = "smoke_open_button"
		onclick = "[GetScriptedGui('smoke_open_gui').Execute(GuiScope.SetRoot(GetPlayer.MakeScope).End)]"
		text = "smoke.1.t"
		tooltip = "smoke_absent_tip"
	}
}
`;

const CLOC_TXT = `SmokeCustom = {
	type = character
	text = {
		localization_key = smoke_custom_a
	}
}
`;

// Dynasty tree fixture: one dynasty, one house, three characters, in the
// shapes the vanilla files use (a dated block carries the birth).
const DYNASTIES_TXT = `9000001 = {
\tname = "dynn_Smoke"
\tculture = "anglo_saxon"
}
`;

const HOUSES_TXT = `house_smoke = {
\tname = "dynn_Smoke"
\tdynasty = 9000001
}
`;

const CHARACTERS_TXT = `9000010 = {
\tname = "Smoky"
\tdna = "smoky_dna"
\tdynasty_house = house_smoke
\tmartial = 8
\tlearning = 3
\t1000.1.1 = {
\t\tbirth = yes
\t}
\t1020.2.2 = {
\t\tadd_spouse = 9000011
\t}
\t1060.1.1 = {
\t\tdeath = { death_reason = death_natural_causes }
\t}
}
9000011 = {
\tname = "Smokina"
\tfemale = yes
\tdynasty = 9000002
\t1002.1.1 = {
\t\tbirth = yes
\t}
}
9000012 = {
\tname = "Smokelet"
\tdynasty_house = house_smoke
\tfather = 9000010
\tmother = 9000011
\t1025.1.1 = {
\t\tbirth = yes
\t}
}
`;

const LOC_YML =
  "﻿l_english:\n" +
  ' smoke.1.t:0 "Smoke"\n' +
  ' smoke.1.a:0 "OK"\n' +
  " smoke.1.desc:0 \"Hi [ROOT.Char.Custom2('SmokeCustom', scope:host)]\"\n" +
  ' smoke.1.macro:0 "[PxSmokeParentMac"\n' +
  // paradox/locText's subject: a value shaped like the games' own parameter
  // sentences. Appended, because two tests above index LOC_YML by line.
  ' trait_px_smoke_bold:0 "Bold"\n' +
  " smoke.param:0 \"The [GetTrait('px_smoke_bold').GetName( GetNullCharacter )] trait is more common\"\n";

function toUri(p: string): string {
  return "file:///" + p.replace(/\\/g, "/").replace(/^\//, "");
}

describe.skipIf(!hasServer)("LSP smoke over node IPC (the client's transport)", () => {
  let child: ChildProcess;
  let conn: MessageConnection;
  let modDir: string;
  let assetFile: string;
  let parentDir: string;
  let depDir: string;
  let eventsFile: string;
  let traitsFile: string;
  let eventsUri: string;
  let locFile: string;
  let locUri: string;
  let guiPanelFile: string;
  let initResult: { serverInfo?: { name: string; version: string } };
  const statuses: StatusPayload[] = [];
  const logMessages: string[] = [];
  const diagnosticsByUri = new Map<string, Array<{ code?: string | number }>>();

  async function waitForIndexBuild(start: number): Promise<void> {
    // The notification write does not wait for applySettings. A request on the
    // same connection drains its preceding statuses before we inspect them.
    await conn.sendRequest(indexStatsRequest);
    // An older completion must not satisfy the wait while a newer build runs.
    await expect
      .poll(() => statuses.slice(start).some((s) => s.indexing) && statuses.at(-1)?.indexing === false, {
        timeout: 20_000,
      })
      .toBe(true);
  }

  beforeAll(async () => {
    modDir = fs.mkdtempSync(path.join(os.tmpdir(), "ck3-smoke-"));
    parentDir = fs.mkdtempSync(path.join(os.tmpdir(), "ck3-smoke-parent-"));
    depDir = fs.mkdtempSync(path.join(os.tmpdir(), "ck3-smoke-dep-"));
    const fxIn = (root: string, rel: string, content: string) => {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
      return full;
    };
    const fx = (rel: string, content: string) => fxIn(modDir, rel, content);
    assetFile = fx("gfx/models/smoke.asset", ASSET_TXT);
    const smokeMesh = fx("gfx/models/smoke.mesh", "");
    fs.writeFileSync(smokeMesh, SMOKE_MESH);
    fx(
      "gfx/models/animated.asset",
      'pdxmesh = { name = "smoke_animated_mesh" file = "animated.mesh" animation = { id = "walk" type = "animated.anim" } import = { type = skeletal_animation_set name = "smoke_shared_set" } }\nskeletal_animation_set = { name = "smoke_shared_set" animation = { id = "imported" type = "imported.anim" } }'
    );
    fs.writeFileSync(fx("gfx/models/animated.mesh", ""), SMOKE_SKINNED_MESH);
    fs.writeFileSync(fx("gfx/models/animated.anim", ""), SMOKE_ANIMATION);
    fs.writeFileSync(fx("gfx/models/imported.anim", ""), SMOKE_ANIMATION);
    fx(
      "gfx/particles/smoke.particle2",
      'max_particles = 10 graph = { nodes = { pdxns:gfx:Texture = { id = 1 node = { texture_file = "absent.dds" } inputs = {} } } }'
    );
    fxIn(parentDir, "common/scripted_effects/parent_effects.txt", PARENT_EFFECTS_TXT);
    fxIn(parentDir, "events/parent_events.txt", PARENT_EVENTS_TXT);
    fxIn(depDir, "data_binding/px_smoke_macros.txt", DEP_MACRO_TXT);
    fx("common/scripted_effects/smoke_effects.txt", EFFECTS_TXT);
    traitsFile = fx("common/traits/px_smoke_traits.txt", TRAITS_TXT);
    eventsFile = fx("events/smoke_events.txt", EVENTS_TXT);
    fx("common/customizable_localization/smoke_cloc.txt", CLOC_TXT);
    fx("common/scripted_guis/smoke_sguis.txt", SGUI_TXT);
    fx("common/scripted_effects/smoke_gui_effects.txt", GUI_EFFECT_TXT);
    guiPanelFile = fx("gui/smoke_panel.gui", GUI_PANEL_TXT);
    fx("common/dynasties/smoke_dynasties.txt", DYNASTIES_TXT);
    fx("common/dynasty_houses/smoke_houses.txt", HOUSES_TXT);
    fx("history/characters/smoke_characters.txt", CHARACTERS_TXT);
    locFile = fx("localization/english/smoke_l_english.yml", LOC_YML);
    eventsUri = toUri(eventsFile);
    locUri = toUri(locFile);

    child = fork(SERVER, ["--node-ipc"], { stdio: ["ignore", "pipe", "pipe", "ipc"], silent: true });
    conn = createMessageConnection(new IPCMessageReader(child), new IPCMessageWriter(child));
    conn.onNotification(statusNotification, (p: StatusPayload) => {
      statuses.push(p);
    });
    conn.onNotification("window/logMessage", (p: { message: string }) => {
      logMessages.push(p.message);
    });
    conn.onNotification(
      "textDocument/publishDiagnostics",
      (p: { uri: string; diagnostics: Array<{ code?: string | number }> }) => {
        diagnosticsByUri.set(p.uri, p.diagnostics);
      }
    );
    conn.onNotification(() => undefined); // swallow diagnostics etc.
    conn.onRequest("window/workDoneProgress/create", () => null);
    conn.listen();

    const init = await conn.sendRequest("initialize", {
      processId: process.pid,
      rootUri: toUri(modDir),
      workspaceFolders: [{ uri: toUri(modDir), name: "smoke" }],
      // The real thing the VSCode client sends: snippetSupport is a STANDARD
      // LSP capability, so the server must read it from here and not from the
      // paradox initializationOptions.
      capabilities: {
        workspace: { workspaceEdit: { documentChanges: true } },
        textDocument: {
          completion: {
            completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"] },
          },
        },
      },
      initializationOptions: {
        storageDir: fs.mkdtempSync(path.join(os.tmpdir(), "ck3-smoke-storage-")),
        wikidocsDir: WIKIDOCS,
        // This suite simulates the VSCode client, which registers the px.*
        // commands and renders rich hover markup (PROTOCOL.md §Initialization).
        clientCommands: true,
        settings: {
          gamePath: null, // vanilla scan skipped: keep the smoke fast
          logsPath: null,
          modPath: modDir,
          parentPaths: [parentDir, depDir],
          workspaceMods: [parentDir],
          locLanguage: "english",
          scopeInlayHints: false,
          diagnosticsIgnore: [],
          diagnosticsIgnorePatterns: [],
          diagnosticsVanilla: false,
        },
      },
    });
    initResult = init as typeof initResult;
    expect(
      (init as { capabilities: { completionProvider: { resolveProvider: boolean } } }).capabilities
        .completionProvider.resolveProvider
    ).toBe(true);
    await conn.sendNotification("initialized", {});

    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri: eventsUri, languageId: "paradox", version: 1, text: EVENTS_TXT },
    });

    // Wait until the mod and parent-mod indexes picked up the fixture definitions.
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const latest = statuses[statuses.length - 1];
      if (latest && !latest.indexing && latest.definitions >= 5) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 30_000);

  afterAll(async () => {
    try {
      await conn.sendRequest("shutdown");
      void conn.sendNotification("exit");
    } catch {
      /* server may already be gone */
    }
    await new Promise((r) => setTimeout(r, 200));
    if (child && !child.killed) child.kill();
    fs.rmSync(modDir, { recursive: true, force: true });
    fs.rmSync(parentDir, { recursive: true, force: true });
    fs.rmSync(depDir, { recursive: true, force: true });
  });

  it.each([
    [
      "common/religion/religion_types",
      "faith",
      "px_nested_religion = { faiths = { NAME = {} } }",
      "faith = faith:",
    ],
    ["common/laws", "law", "px_nested_group = { NAME = {} }", "add_realm_law = "],
  ])(
    "indexes unsaved %s children over the wire and removes them on close",
    async (folder, kind, template, field) => {
      const name = `px_nested_${kind}`;
      const uri = toUri(path.join(modDir, folder, "px_nested.txt"));
      const useUri = toUri(path.join(modDir, "events", `px_nested_${kind}.txt`));
      const prefix = `namespace = nested\nnested.1 = { immediate = { ${field}`;
      const useText = `${prefix}${name} } }`;
      const position = { line: 1, character: prefix.split("\n")[1].length + 2 };
      const complete = () =>
        conn.sendRequest<CompletionList>("textDocument/completion", {
          textDocument: { uri: useUri },
          position: { ...position, character: position.character - 2 },
        });
      try {
        for (const [docUri, text] of [
          [uri, template.replace("NAME", name)],
          [useUri, useText],
        ]) {
          await conn.sendNotification("textDocument/didOpen", {
            textDocument: { uri: docUri, text, version: 1, languageId: "paradox-ck3" },
          });
        }
        expect((await complete()).items.map((item) => item.label)).toContain(name);
        const target = await conn.sendRequest<Location[]>("textDocument/definition", {
          textDocument: { uri: useUri },
          position,
        });
        expect(target.map((location) => decodeURIComponent(location.uri).toLowerCase())).toEqual([
          decodeURIComponent(uri).toLowerCase(),
        ]);
        await expect(
          conn.sendRequest("textDocument/prepareRename", { textDocument: { uri: useUri }, position })
        ).rejects.toThrow(/not all indirect reference forms/);
        await conn.sendNotification("textDocument/didChange", {
          textDocument: { uri, version: 2 },
          contentChanges: [{ text: template.replace("NAME", `${name}_changed`) }],
        });
        const changed = (await complete()).items.map((item) => item.label);
        expect(changed).toContain(`${name}_changed`);
        expect(changed).not.toContain(name);
        await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
        expect((await complete()).items.map((item) => item.label)).not.toContain(`${name}_changed`);
      } finally {
        for (const docUri of [uri, useUri])
          await conn.sendNotification("textDocument/didClose", { textDocument: { uri: docUri } });
      }
    }
  );

  it("resolves modifierpack fields to group members over IPC and preserves unsaved candidate text", async () => {
    const folder = path.join(modDir, "gfx/portraits/portrait_modifiers");
    fs.mkdirSync(folder, { recursive: true });
    const candidate = path.join(folder, "px_resource_modifiers.txt");
    const candidateUri = toUri(candidate);
    fs.writeFileSync(
      candidate,
      "animations = { fat_additive = {} }\nanimations_props = { artifact_axe_equipped_prop = {} }"
    );
    const packUri = toUri(path.join(modDir, "gfx/portraits/portrait_animations/px_resource.modifierpack"));
    const text =
      "pack = { portrait_modifier = {\n trigger = { smoke_can_pay_trigger = yes }\n animations = fat_additive\n animations_props = artifact_axe_equipped_prop\n} }";
    try {
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri: packUri, languageId: "paradox-ck3", version: 1, text },
      });
      const definition = (line: number, character: number) =>
        conn.sendRequest<Location[]>("textDocument/definition", {
          textDocument: { uri: packUri },
          position: { line, character },
        });
      for (const [line, character, targetLine] of [
        [2, 18, 0],
        [3, 25, 1],
      ]) {
        const target = await definition(line, character);
        expect(target).toHaveLength(1);
        expect(URI.parse(target[0].uri).fsPath.toLowerCase()).toBe(candidate.toLowerCase());
        expect(target[0].range).toEqual({
          start: { line: targetLine, character: 0 },
          end: { line: targetLine, character: 0 },
        });
      }
      expect((await definition(1, 20)).map((target) => URI.parse(target.uri).fsPath.toLowerCase())).toContain(
        URI.parse(eventsUri).fsPath.toLowerCase()
      );
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri: candidateUri,
          languageId: "paradox-ck3",
          version: 1,
          text: "animations = {\n\n fat_additive = {}\n}",
        },
      });
      expect((await definition(2, 18))[0].range.start.line).toBe(2);
      expect(await definition(3, 25)).toEqual([]);
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: candidateUri } });
      expect((await definition(2, 18))[0].range.start.line).toBe(0);
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: packUri } });
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: candidateUri } });
      fs.unlinkSync(candidate);
    }
  });

  it.each([
    ["faith", "faith = faith:", "faith_details = { religion = smoke_religion }"],
    ["rite", "set_character_rite = rite:", "faith = smoke_faith"],
    ["tenet", "has_tenet = ", "visible = yes"],
  ])("indexes Crozier %s definitions over IPC, including unsaved updates", async (kind, field, body) => {
    const name = `px_crozier_${kind}`;
    const uri = toUri(path.join(modDir, "common/religion", `${kind}_types`, "px_crozier.txt"));
    const useUri = toUri(path.join(modDir, "events", `px_crozier_${kind}.txt`));
    const prefix = `namespace = crozier\ncrozier.1 = { immediate = { ${field}`;
    const position = { line: 1, character: prefix.split("\n")[1].length };
    try {
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri, version: 1, languageId: "paradox-ck3", text: `${name} = { ${body} }` },
      });
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri: useUri, version: 1, languageId: "paradox-ck3", text: `${prefix}${name} } }` },
      });
      const complete = () =>
        conn.sendRequest<CompletionList>("textDocument/completion", {
          textDocument: { uri: useUri },
          position,
        });
      expect((await complete()).items.map((item) => item.label)).toContain(name);
      const locations = await conn.sendRequest<Location[]>("textDocument/definition", {
        textDocument: { uri: useUri },
        position: { ...position, character: position.character + 2 },
      });
      expect(locations.map((location) => decodeURIComponent(location.uri).toLowerCase())).toEqual([
        decodeURIComponent(uri).toLowerCase(),
      ]);
      await conn.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: `${name}_changed = { ${body} }` }],
      });
      const updated = (await complete()).items.map((item) => item.label);
      expect(updated).toContain(`${name}_changed`);
      expect(updated).not.toContain(name);
    } finally {
      for (const opened of [uri, useUri])
        await conn.sendNotification("textDocument/didClose", { textDocument: { uri: opened } });
    }
  });

  it("separates same-name kinds and refreshes unsaved script definitions and references", async () => {
    const files: string[] = [];
    const opened: string[] = [];
    const write = async (root: string, rel: string, text: string) => {
      const file = path.join(root, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "\uFEFF" + text);
      files.push(file);
      await conn.sendNotification("workspace/didChangeWatchedFiles", {
        changes: [{ uri: toUri(file), type: 1 }],
      });
      return toUri(file);
    };
    const open = async (uri: string, text: string, languageId = "paradox-ck3") => {
      opened.push(uri);
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri, text, languageId, version: 1 },
      });
    };
    const change = (uri: string, text: string, version: number) =>
      conn.sendNotification("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    const symbol = "px_wire_shared";
    const body = `${symbol} = { always = yes }`;
    try {
      const trigger = await write(modDir, "common/scripted_triggers/px_wire.txt", body);
      const gui = await write(
        modDir,
        "common/scripted_guis/px_wire.txt",
        `${symbol} = { scope = character }`
      );
      await write(depDir, "common/traits/px_wire.txt", "shrewd = { martial = 1 }");
      await write(
        modDir,
        "localization/english/px_wire_l_english.yml",
        'l_english:\n shrewd:0 "Mod translation"'
      );
      const eventText = `namespace = wire\nwire.1 = {\n trigger = { ${symbol} = yes }\n immediate = { random_list = { 10 = { add_trait = shre } } }\n}`;
      const event = await write(modDir, "events/px_wire.txt", eventText);
      await open(event, eventText);
      const request = <T>(method: string, line: number, character: number, extra = {}) =>
        conn.sendRequest<T>(method, {
          textDocument: { uri: event },
          position: { line, character },
          ...extra,
        });
      const complete = () =>
        request<CompletionList>("textDocument/completion", 3, eventText.split("\n")[3].indexOf("shre") + 4);
      expect((await complete()).items.map((i) => i.label)).toContain("shrewd");
      expect(
        (await request<Location[]>("textDocument/definition", 2, 17)).map((l) =>
          decodeURIComponent(l.uri).toLowerCase()
        )
      ).toEqual([decodeURIComponent(trigger).toLowerCase()]);
      const guiText = `window = { onclick = "[GetScriptedGui('${symbol}').Execute(GuiScope.End)]" }`;
      const guiUri = await write(modDir, "gui/px_wire.gui", guiText);
      await open(guiUri, guiText, "paradox-gui");
      const guiDefs = await conn.sendRequest<Location[]>("textDocument/definition", {
        textDocument: { uri: guiUri },
        position: { line: 0, character: guiText.indexOf(symbol) + 3 },
      });
      expect(guiDefs.map((l) => decodeURIComponent(l.uri).toLowerCase())).toEqual([
        decodeURIComponent(gui).toLowerCase(),
      ]);
      const symbols = await conn.sendRequest<Array<{ name: string }>>("workspace/symbol", { query: symbol });
      expect(symbols.filter((s) => s.name === symbol)).toHaveLength(2);

      await open(trigger, body);
      const rename = () =>
        conn.sendRequest<WorkspaceEdit>("textDocument/rename", {
          textDocument: { uri: trigger },
          position: { line: 0, character: 4 },
          newName: "px_wire_renamed",
        });
      const edit = (await rename()).documentChanges as TextDocumentEdit[];
      expect(edit.map((e) => decodeURIComponent(e.textDocument.uri).toLowerCase()).sort()).toEqual(
        [event, trigger].map((u) => decodeURIComponent(u).toLowerCase()).sort()
      );
      expect(edit.every((e) => e.textDocument.version === 1)).toBe(true);
      const changed = eventText.replace(`${symbol} = yes`, "px_wire_unrelated = yes");
      await change(event, changed, 2);
      expect(
        ((await rename()).documentChanges as TextDocumentEdit[]).map((e) =>
          decodeURIComponent(e.textDocument.uri).toLowerCase()
        )
      ).toEqual([decodeURIComponent(trigger).toLowerCase()]);
      expect(fs.readFileSync(path.join(modDir, "events/px_wire.txt"), "utf8")).toContain(symbol);

      const trait = await write(modDir, "common/traits/px_wire_unsaved.txt", "shrewd_saved = { }");
      await open(trait, "shrewd_saved = { }");
      await change(trait, "shrewd_unsaved = { }", 2);
      const names = (await complete()).items.map((i) => i.label);
      expect(names).toContain("shrewd_unsaved");
      expect(names).not.toContain("shrewd_saved");
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: trait } });
      opened.splice(opened.indexOf(trait), 1);
      const restored = (await complete()).items.map((i) => i.label);
      expect(restored).toContain("shrewd_saved");
      expect(restored).not.toContain("shrewd_unsaved");
    } finally {
      for (const uri of opened)
        await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      for (const file of files) {
        fs.unlinkSync(file);
        await conn.sendNotification("workspace/didChangeWatchedFiles", {
          changes: [{ uri: toUri(file), type: 3 }],
        });
      }
      await conn.sendRequest("workspace/symbol", { query: "px_wire" });
    }
  });

  it("invalidates lazy parent references on edit, creation and deletion", async () => {
    const file = path.join(depDir, "events", "px_lazy.txt");
    const second = path.join(depDir, "events", "px_lazy_new.txt");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const name = "smoke_can_pay_trigger";
    const text = `lazy.1 = {\n trigger = { ${name} = yes }\n}`;
    const notify = (file: string, type: number) =>
      conn.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: toUri(file), type }] });
    const refs = () =>
      conn.sendRequest<Location[]>("textDocument/references", {
        textDocument: { uri: eventsUri },
        position: { line: 26, character: 21 },
        context: { includeDeclaration: false },
      });
    try {
      fs.writeFileSync(file, text);
      await notify(file, 1);
      expect(
        (await refs())
          .filter(
            (l) => decodeURIComponent(l.uri).toLowerCase() === decodeURIComponent(toUri(file)).toLowerCase()
          )
          .map((l) => l.range.start.line)
      ).toEqual([1]);
      fs.writeFileSync(file, "# moved\n" + text);
      await notify(file, 2);
      expect(
        (await refs())
          .filter(
            (l) => decodeURIComponent(l.uri).toLowerCase() === decodeURIComponent(toUri(file)).toLowerCase()
          )
          .map((l) => l.range.start.line)
      ).toEqual([2]);
      fs.writeFileSync(second, text);
      await notify(second, 1);
      expect(
        (await refs()).some(
          (l) => decodeURIComponent(l.uri).toLowerCase() === decodeURIComponent(toUri(second)).toLowerCase()
        )
      ).toBe(true);
      fs.unlinkSync(file);
      await notify(file, 3);
      expect(
        (await refs()).some(
          (l) => decodeURIComponent(l.uri).toLowerCase() === decodeURIComponent(toUri(file)).toLowerCase()
        )
      ).toBe(false);
    } finally {
      for (const f of [file, second]) {
        if (fs.existsSync(f)) fs.unlinkSync(f);
        await notify(f, 3);
      }
    }
  });

  it("initialize announces serverInfo (PROTOCOL.md §Initialization)", () => {
    expect(initResult.serverInfo).toEqual({ name: "px-lsp", version: PKG_VERSION });
  });

  it("reported status and indexed the fixture mod and parent mod", () => {
    const latest = statuses[statuses.length - 1];
    expect(latest).toBeDefined();
    expect(latest.tokens).toBeGreaterThan(500); // bundled wiki tokens loaded
    expect(latest.definitions).toBeGreaterThanOrEqual(5); // 2 effects + event + 2 loc keys
  });

  it("reports both loaded dump sources and refreshes them through reloadDocs", async () => {
    const logs = path.join(modDir, "source-test-logs");
    fs.mkdirSync(logs);
    const settings = {
      gamePath: null,
      logsPath: null as string | null,
      modPath: modDir,
      parentPaths: [parentDir, depDir],
      workspaceMods: [parentDir],
      locLanguage: "english",
      scopeInlayHints: false,
      diagnosticsIgnore: [],
      diagnosticsIgnorePatterns: [],
      diagnosticsVanilla: false,
    };
    const reload = () =>
      conn.sendRequest("paradox/reloadDocs", { force: true }) as Promise<{
        tokens: number;
        status: StatusPayload;
      }>;
    try {
      const bundled = (await reload()).status;
      expect(bundled.dataTypesSource).toBe("bundled");
      expect(bundled.tokensFromBundledDumps).toBe(true);
      // An empty directory must not be reported as a generated dump.
      await conn.sendNotification("paradox/configChanged", { ...settings, logsPath: logs });
      expect((await reload()).status.dataTypesSource).toBe("bundled");
      fs.writeFileSync(
        path.join(logs, "data_types.log"),
        "SourceProbe\nDefinition type: Global promote\nReturn type: Character\n"
      );
      const mixed = (await reload()).status;
      expect(mixed.dataTypesSource).toBe("generated");
      expect(mixed.tokensFromBundledDumps).toBe(true);
      for (const name of ["effects.log", "triggers.log", "event_targets.log", "modifiers.log"])
        fs.copyFileSync(path.join(WIKIDOCS, "..", "script_docs", name), path.join(logs, name));
      const generated = (await reload()).status;
      expect(generated.dataTypesSource).toBe("generated");
      expect(generated.tokensFromScriptDocs).toBe(true);
      expect(generated.tokensFromBundledDumps).toBe(false);
      expect(statuses.at(-1)).toEqual(generated);
    } finally {
      const start = statuses.length;
      await conn.sendNotification("paradox/configChanged", settings);
      await reload();
      await waitForIndexBuild(start);
      fs.rmSync(logs, { recursive: true, force: true });
    }
  });

  it("previews meshes and asset selections over the wire, including dirty sources and failures", async () => {
    const uri = toUri(assetFile);
    const choices = (await conn.sendRequest(meshPreviewRequest, { uri })) as MeshPreviewResult;
    expect(choices.choices?.map((c) => c.name)).toEqual(["smoke_asset_mesh_a", "smoke_asset_entity"]);
    const raw = (await conn.sendRequest(meshPreviewRequest, {
      uri: toUri(path.join(modDir, "gfx/models/smoke.mesh")),
    })) as MeshPreviewResult;
    expect(raw.scene?.parts[0].indices).toEqual([0, 2, 1]);
    const entity = (await conn.sendRequest(meshPreviewRequest, {
      uri,
      name: "smoke_asset_entity",
    })) as MeshPreviewResult;
    expect(entity.scene?.source?.name).toBe("smoke_asset_entity");
    const usages = (await conn.sendRequest(meshUsagesRequest, {
      uri: toUri(path.join(modDir, "gfx/models/smoke.mesh")),
    })) as MeshUsagesResult;
    expect(usages.sources.map((s) => s.name)).toContain("smoke_asset_mesh_a");
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "paradox",
        version: 1,
        text: 'pdxmesh = { name = "dirty_mesh" file = "smoke.mesh" scale = 4 }',
      },
    });
    try {
      const dirty = (await conn.sendRequest(meshPreviewRequest, { uri })) as MeshPreviewResult;
      expect(dirty.scene?.name).toBe("dirty_mesh");
      expect(dirty.scene?.scale).toBe(4);
      await conn.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: 'pdxmesh = { name = "dirty_mesh" file = "missing.mesh" }' }],
      });
      const missing = (await conn.sendRequest(meshPreviewRequest, { uri })) as MeshPreviewResult;
      expect(missing.error).toContain("Missing resource");
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
    const invalid = (await conn.sendRequest(meshPreviewRequest, {
      uri: "https://example.com/model.mesh",
    })) as MeshPreviewResult;
    expect(invalid.error).toContain("file URI");
  });

  it("loads selected animation and skin over the wire and resolves direct animation owners", async () => {
    const uri = toUri(path.join(modDir, "gfx/models/animated.asset"));
    const metadata = (await conn.sendRequest(meshPreviewRequest, { uri })) as MeshPreviewResult;
    expect(metadata.scene?.animations?.map((clip) => clip.id)).toContain("walk");
    expect(metadata.scene?.animations?.map((clip) => clip.id)).toContain("imported");
    expect(metadata.scene?.animation).toBeUndefined();
    const selected = (await conn.sendRequest(meshPreviewRequest, {
      uri,
      animation: "walk",
    })) as MeshPreviewResult;
    expect(selected.error).toBeUndefined();
    expect(selected.scene?.animation).toMatchObject({ id: "walk", fps: 30, frameCount: 2 });
    expect(selected.scene?.parts[0].skin?.boneIndices).toEqual([0, 0, 0]);
    const imported = (await conn.sendRequest(meshPreviewRequest, {
      uri,
      animation: "imported",
    })) as MeshPreviewResult;
    expect(imported.scene?.animation?.id).toBe("imported");
    const direct = (await conn.sendRequest(meshPreviewRequest, {
      uri: toUri(path.join(modDir, "gfx/models/animated.anim")),
    })) as MeshPreviewResult;
    expect(direct.scene?.animation?.id).toBe("walk");
    const unknown = (await conn.sendRequest(meshPreviewRequest, {
      uri,
      animation: "absent",
    })) as MeshPreviewResult;
    expect(unknown.scene?.animation).toBeUndefined();
    expect(unknown.scene?.warnings.some((w) => w.message.includes("No animation named"))).toBe(true);
  });

  it("returns standalone particle graphs and reports dirty malformed sources over the wire", async () => {
    const uri = toUri(path.join(modDir, "gfx/particles/smoke.particle2"));
    const result = (await conn.sendRequest(meshPreviewRequest, { uri })) as MeshPreviewResult;
    expect(result.error).toBeUndefined();
    expect(result.scene?.parts).toEqual([]);
    expect(result.scene?.particles?.maxParticles).toBe(10);
    expect(result.scene?.particles?.textures[0].error).toContain("Missing resource");
    expect(result.scene?.dependencies).toContain(
      URI.file(path.join(modDir, "gfx/particles/absent.dds")).toString()
    );
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox", version: 1, text: "max_particles = 10 graph = {" },
    });
    try {
      const malformed = (await conn.sendRequest(meshPreviewRequest, { uri })) as MeshPreviewResult;
      expect(malformed.error).toContain("Malformed particle source");
      expect(malformed.dependencies).toContain(
        URI.file(path.join(modDir, "gfx/particles/smoke.particle2")).toString()
      );
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
  });

  it("indexes assets, navigates names and files, and handles standard watcher create/edit/delete", async () => {
    const uri = toUri(assetFile);
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox", version: 1, text: ASSET_TXT },
    });
    const request = (method: string, line: number, character: number) =>
      conn.sendRequest(method, {
        textDocument: { uri },
        position: { line, character },
        context: { includeDeclaration: false },
      });
    const defs = (await request("textDocument/definition", 6, 17)) as Array<{
      uri: string;
      range: { start: { line: number } };
    }>;
    expect(defs[0].range.start.line).toBe(1);
    const mesh = (await request("textDocument/definition", 2, 13)) as Array<{ uri: string }>;
    expect(mesh[0].uri).toContain("smoke.mesh");
    const completion = (await request("textDocument/completion", 6, 8)) as {
      items: Array<{ label: string }>;
    };
    expect(completion.items.map((i) => i.label)).toContain("pdxmesh");
    const values = (await request("textDocument/completion", 6, 16)) as { items: Array<{ label: string }> };
    expect(values.items.map((i) => i.label)).toContain("smoke_asset_mesh_a");
    const hover = await request("textDocument/hover", 6, 5);
    expect(JSON.stringify(hover)).toContain("References a pdxmesh declaration");
    const refs = (await request("textDocument/references", 1, 14)) as unknown[];
    expect(refs).toHaveLength(1);
    const symbols = (await conn.sendRequest("textDocument/documentSymbol", {
      textDocument: { uri },
    })) as Array<{ name: string }>;
    expect(symbols.map((s) => s.name)).toEqual(["smoke_asset_mesh_a", "smoke_asset_entity"]);

    const extra = path.join(modDir, "gfx/models/extra.asset");
    const extraUri = toUri(extra);
    const notify = (type: number) =>
      conn.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri: extraUri, type }] });
    const search = (query: string) => conn.sendRequest("workspace/symbol", { query }) as Promise<unknown[]>;
    fs.writeFileSync(extra, 'entity = { name = "smoke_new_asset" pdxmesh = "smoke_asset_mesh_a" }');
    await notify(1);
    expect(await search("smoke_new_asset")).toHaveLength(1);
    expect(await request("textDocument/references", 1, 14)).toHaveLength(2);
    fs.writeFileSync(extra, 'entity = { name = "smoke_changed_asset" pdxmesh = "different_mesh" }');
    await notify(2);
    expect(await search("smoke_new_asset")).toHaveLength(0);
    expect(await search("smoke_changed_asset")).toHaveLength(1);
    expect(await request("textDocument/references", 1, 14)).toHaveLength(1);
    fs.unlinkSync(extra);
    await notify(3);
    expect(await search("smoke_changed_asset")).toHaveLength(0);
  });

  it("toggles asset indexing live across roots, watcher updates and vanilla caches", async () => {
    const game = path.join(depDir, "fake-game");
    const files = [
      path.join(parentDir, "gfx/models/workspace.asset"),
      path.join(depDir, "gfx/models/dependency.asset"),
      path.join(game, "gfx/models/vanilla.asset"),
    ];
    for (const [i, file] of files.entries()) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `entity = { name = "toggle_asset_${i}" pdxmesh = "smoke_asset_mesh_a" }`);
    }
    const configure = async (indexAssets?: boolean, gamePath: string | null = game) => {
      const start = statuses.length;
      await conn.sendNotification(configChangedNotification, {
        gamePath,
        logsPath: null,
        modPath: modDir,
        parentPaths: [parentDir, depDir],
        workspaceMods: [parentDir],
        locLanguage: "english",
        scopeInlayHints: false,
        diagnosticsIgnore: [],
        diagnosticsIgnorePatterns: [],
        diagnosticsVanilla: false,
        ...(indexAssets === undefined ? {} : { indexAssets }),
      });
      await waitForIndexBuild(start);
    };
    const symbols = (query: string) => conn.sendRequest("workspace/symbol", { query });
    const references = () =>
      conn.sendRequest("textDocument/references", {
        textDocument: { uri: toUri(assetFile) },
        position: { line: 1, character: 14 },
        context: { includeDeclaration: false },
      });
    try {
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri: toUri(assetFile), languageId: "paradox", version: 1, text: ASSET_TXT },
      });
      // Enabled builds the vanilla cache and populates lazy reference results.
      await configure(true);
      expect(await symbols("toggle_asset_")).toHaveLength(3);
      expect(await references()).toHaveLength(4);
      await configure(false);
      expect(await symbols("toggle_asset_")).toHaveLength(0);
      // Disabling background indexing keeps the current open buffer available.
      expect(await symbols("smoke_asset_mesh_a")).toHaveLength(1);
      expect(await references()).toHaveLength(1);
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: toUri(assetFile) } });
      expect(await symbols("smoke_asset_mesh_a")).toHaveLength(0);
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri: toUri(assetFile),
          languageId: "paradox",
          version: 1,
          text: ASSET_TXT.replaceAll("smoke_asset_mesh_a", "smoke_asset_mesh_buffer"),
        },
      });
      expect(await symbols("smoke_asset_mesh_buffer")).toHaveLength(1);
      expect(await symbols("smoke_asset_mesh_a")).toHaveLength(0);
      expect(await references()).toHaveLength(1);
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: toUri(assetFile) } });
      expect(await symbols("smoke_asset_mesh_buffer")).toHaveLength(0);
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri: toUri(assetFile), languageId: "paradox", version: 1, text: ASSET_TXT },
      });
      fs.writeFileSync(files[0], 'entity = { name = "toggle_asset_edited" pdxmesh = "smoke_asset_mesh_a" }');
      await conn.sendNotification("workspace/didChangeWatchedFiles", {
        changes: [{ uri: toUri(files[0]), type: 2 }],
      });
      expect(await symbols("toggle_asset_edited")).toHaveLength(0);
      // Omitting the setting restores its default and reuses the enabled cache.
      await configure();
      expect(await symbols("toggle_asset_")).toHaveLength(3);
      expect(await symbols("toggle_asset_edited")).toHaveLength(1);
      expect(await references()).toHaveLength(4);
      // Now reuse the disabled cache too; enabled definitions must not leak.
      await configure(false);
      expect(await symbols("toggle_asset_")).toHaveLength(0);
      expect(await references()).toHaveLength(1);
      expect(await symbols("my_smoke_effect")).toHaveLength(1);
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: toUri(assetFile) } });
      for (const file of files) fs.unlinkSync(file);
      await configure(undefined, null);
    }
  }, 60_000);

  it("completion inside immediate: CompletionList with the mod effect and engine effects", async () => {
    // Position: inside the immediate block (line 5 = "\t\tmy_smoke_effect = yes"; use start of line 6 area).
    const result = (await conn.sendRequest("textDocument/completion", {
      textDocument: { uri: eventsUri },
      position: { line: 6, character: 2 },
    })) as {
      isIncomplete: boolean;
      items: Array<{ label: string; documentation?: unknown; data?: unknown }>;
    };
    expect(Array.isArray(result.items)).toBe(true);
    const labels = result.items.map((i) => i.label);
    expect(labels).toContain("my_smoke_effect");
    expect(labels).toContain("save_scope_as");
    expect(labels).not.toContain("has_trait"); // trigger, not valid in an effect block

    // Lazy docs: inline documentation absent, resolve fills it from the PdxDoc comment.
    const item = result.items.find((i) => i.label === "my_smoke_effect")!;
    expect(item.documentation).toBeUndefined();
    const resolved = (await conn.sendRequest("completionItem/resolve", item)) as {
      documentation?: { value?: string } | string;
    };
    const doc =
      typeof resolved.documentation === "string" ? resolved.documentation : resolved.documentation?.value;
    expect(doc).toContain("Gives gold");
  });

  // The VSCode path takes its capabilities from the real client, while every
  // module-level test takes them from the all-on module default: a regression
  // that silenced snippets or hover links for VSCode would be invisible there.
  // This is the tripwire.
  it("VSCode path: completion still carries snippets, hover still carries file links", async () => {
    const uri = toUri(path.join(modDir, "events", "smoke_snippets.txt"));
    const text = "namespace = snip\n\nsnip.1 = {\n\ttype = character_event\n\timmediate = {\n\t\t\n\t}\n}\n";
    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox", version: 1, text },
    });
    const result = (await conn.sendRequest("textDocument/completion", {
      textDocument: { uri },
      position: { line: 5, character: 2 },
    })) as { items: Array<{ label: string; insertText?: string; insertTextFormat?: number }> };
    const effect = result.items.find((i) => i.label === "my_smoke_effect")!;
    expect(effect.insertText).toBe("my_smoke_effect = $0");
    expect(effect.insertTextFormat).toBe(2); // InsertTextFormat.Snippet
    expect(effect).toHaveProperty("kind", 15); // CompletionItemKind.Snippet
    const resolved = (await conn.sendRequest("completionItem/resolve", effect)) as {
      insertText: string;
      documentation: { kind: string; value: string };
    };
    expect(resolved.documentation.kind).toBe("markdown");
    expect(resolved.documentation.value).toContain("**Insertion preview**");
    expect(resolved.documentation.value).toContain("my_smoke_effect = <value>");
    expect(resolved.documentation.value).toContain("Gives gold");
    expect(resolved.insertText).toBe(effect.insertText);

    const hover = (await conn.sendRequest("textDocument/hover", {
      textDocument: { uri: eventsUri },
      position: { line: 6, character: 4 },
    })) as { contents: { value: string } };
    expect(hover.contents.value).toContain("](file:");
  });

  it("exports the full generated catalogue without a cursor or open document", async () => {
    const catalogue = await conn.sendRequest<SnippetCatalogueResult>(snippetCatalogueRequest, {});
    expect(catalogue.indexing).toBe(false);
    expect(catalogue.gameId).toBe("ck3");
    expect(catalogue.entries.filter((entry) => entry.category === "Engine").length).toBeGreaterThan(60);
    expect(catalogue.entries.some((entry) => entry.category === "Definitions")).toBe(true);
    const effect = catalogue.entries.find(
      (entry) => entry.id === "scripted:scripted_effect:my_smoke_effect"
    )!;
    expect(effect.variants[0].snippet).toBe("my_smoke_effect = $0");
    expect(effect.variants[0].preview).toContain("Insertion preview");
    expect(new Set(catalogue.entries.map((entry) => entry.id)).size).toBe(catalogue.entries.length);
  });

  it("changes completion mode over the wire without rebuilding the index", async () => {
    const uri = toUri(path.join(modDir, "events", "smoke_completion_mode.txt"));
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox", version: 1, text: "e.1 = { immediate = { my_smoke_ } }" },
    });
    const start = statuses.length;
    for (const method of [configChangedNotification, "workspace/didChangeConfiguration"]) {
      for (const [completionMode, expected] of [
        ["examples", "my_smoke_effect = ${1|yes,no|}"],
        ["names", undefined],
        ["minimal", "my_smoke_effect = $0"],
      ] as const) {
        const settings = {
          gamePath: null,
          logsPath: null,
          modPath: modDir,
          parentPaths: [parentDir, depDir],
          workspaceMods: [parentDir],
          locLanguage: "english",
          scopeInlayHints: false,
          diagnosticsIgnore: [],
          diagnosticsIgnorePatterns: [],
          diagnosticsVanilla: false,
          completionMode,
        };
        await conn.sendNotification(
          method,
          method === configChangedNotification ? settings : { settings: { pxLsp: { completionMode } } }
        );
        const result = (await conn.sendRequest("textDocument/completion", {
          textDocument: { uri },
          position: { line: 0, character: 29 },
        })) as { items: Array<{ label: string; insertText?: string }> };
        expect(result.items.find((item) => item.label === "my_smoke_effect")?.insertText).toBe(expected);
      }
    }
    expect(statuses.slice(start).some((status) => status.indexing)).toBe(false);
  });

  it.each([configChangedNotification, "workspace/didChangeConfiguration"])(
    "changes texture hover backgrounds through %s without rebuilding the index",
    async (method) => {
      const file = path.join(modDir, "gfx/models/background.dds");
      fs.writeFileSync(file, encodeDds(1, 1, new Uint8Array(4), "bgra8"));
      const uri = toUri(path.join(modDir, "events/texture_preview.txt"));
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId: "paradox", version: 1, text: 'icon = "gfx/models/background.dds"' },
      });
      const start = statuses.length;
      const previews: string[] = [];
      for (const texturePreviewBackground of ["checkerboard", "dark", "light", "#376694", "checkerboard"]) {
        const settings = {
          gamePath: null,
          logsPath: null,
          modPath: modDir,
          parentPaths: [parentDir, depDir],
          workspaceMods: [parentDir],
          locLanguage: "english",
          scopeInlayHints: false,
          diagnosticsIgnore: [],
          diagnosticsIgnorePatterns: [],
          diagnosticsVanilla: false,
          texturePreviewBackground,
        };
        await conn.sendNotification(
          method,
          method === configChangedNotification
            ? settings
            : { settings: { pxLsp: { texturePreviewBackground } } }
        );
        const hover = (await conn.sendRequest("textDocument/hover", {
          textDocument: { uri },
          position: { line: 0, character: 18 },
        })) as { contents: { value: string } };
        const image = /data:image\/png;base64,[A-Za-z0-9+/=]+/.exec(hover.contents.value)?.[0];
        expect(image).toBeDefined();
        previews.push(image!);
      }
      expect(new Set(previews).size).toBe(4);
      expect(previews[4]).toBe(previews[0]);
      expect(statuses.slice(start).some((status) => status.indexing)).toBe(false);
    }
  );

  it("hover on the scripted effect shows its card with a references link", async () => {
    // "my_smoke_effect" on line 6, character 4.
    const hover = (await conn.sendRequest("textDocument/hover", {
      textDocument: { uri: eventsUri },
      position: { line: 6, character: 4 },
    })) as { contents: { value: string } } | null;
    expect(hover).not.toBeNull();
    expect(hover!.contents.value).toContain("my_smoke_effect");
    expect(hover!.contents.value).toContain("Gives gold");
    // Call sites in both workspace mods count, and the count links to the
    // references view via the trusted command.
    expect(hover!.contents.value).toContain("2 references");
    expect(hover!.contents.value).toContain("command:px.showReferences");
  });

  it("F12 in a loc value jumps from Custom2('X') to the custom loc definition", async () => {
    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri: locUri, languageId: "paradox-loc", version: 1, text: LOC_YML },
    });
    const line = 3; // the smoke.1.desc line
    const character = LOC_YML.split("\n")[line].indexOf("SmokeCustom") + 3;
    const defs = (await conn.sendRequest("textDocument/definition", {
      textDocument: { uri: locUri },
      position: { line, character },
    })) as Array<{ uri: string; range: { start: { line: number } } }>;
    expect(defs.length).toBeGreaterThan(0);
    expect(defs[0].uri).toContain("smoke_cloc.txt");
    expect(defs[0].range.start.line).toBe(0);
  });

  it("keeps localization symbols fresh across ranged edits and a full replacement", async () => {
    const uri = toUri(path.join(modDir, "localization", "english", "incremental_l_english.yml"));
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "paradox-loc",
        version: 1,
        text: 'l_english:\n a:0 "one"\n b:0 "two"\n',
      },
    });
    const symbols = () =>
      conn.sendRequest<
        Array<{
          name: string;
          children: Array<{
            name: string;
            detail: string;
            selectionRange: { start: { line: number; character: number } };
          }>;
        }>
      >("textDocument/documentSymbol", { textDocument: { uri } });
    expect((await symbols())[0].children).toHaveLength(2);
    await conn.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [
        { range: { start: { line: 1, character: 6 }, end: { line: 1, character: 9 } }, text: "🌍" },
        { range: { start: { line: 2, character: 1 }, end: { line: 2, character: 2 } }, text: "renamed" },
      ],
    });
    expect((await symbols())[0].children).toMatchObject([
      { name: "a", detail: "🌍" },
      { name: "renamed", detail: "two", selectionRange: { start: { line: 2, character: 1 } } },
    ]);
    await conn.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 3 },
      contentChanges: [{ text: 'l_french:\n c:0 "trois"' }],
    });
    expect((await symbols())[0]).toMatchObject({
      name: "l_french",
      children: [{ name: "c", detail: "trois" }],
    });
    await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
  });

  it("go-to-definition jumps to the scripted effect", async () => {
    const defs = (await conn.sendRequest("textDocument/definition", {
      textDocument: { uri: eventsUri },
      position: { line: 6, character: 4 },
    })) as Array<{ uri: string; range: { start: { line: number } } }>;
    expect(defs.length).toBeGreaterThan(0);
    expect(defs[0].uri).toContain("smoke_effects.txt");
    expect(defs[0].range.start.line).toBe(1);
  });

  it("go-to-definition resolves an effect defined in the parent mod", async () => {
    // "my_parent_effect" on line 7.
    const defs = (await conn.sendRequest("textDocument/definition", {
      textDocument: { uri: eventsUri },
      position: { line: 7, character: 4 },
    })) as Array<{ uri: string; range: { start: { line: number } } }>;
    expect(defs.length).toBeGreaterThan(0);
    expect(defs[0].uri).toContain("parent_effects.txt");
    expect(defs[0].range.start.line).toBe(1);
  });

  it("navigates an inline scripted_trigger declared in the same event file (#5)", async () => {
    // "smoke_can_pay_trigger = yes" call site on line 33; declaration on line 26.
    const defs = (await conn.sendRequest("textDocument/definition", {
      textDocument: { uri: eventsUri },
      position: { line: 33, character: 4 },
    })) as Array<{ uri: string; range: { start: { line: number } } }>;
    expect(defs.length).toBeGreaterThan(0);
    expect(defs[0].uri).toContain("smoke_events.txt");
    expect(defs[0].range.start.line).toBe(26);

    const hover = (await conn.sendRequest("textDocument/hover", {
      textDocument: { uri: eventsUri },
      position: { line: 33, character: 4 },
    })) as { contents: { value: string } } | null;
    expect(hover).not.toBeNull();
    expect(hover!.contents.value).toContain("smoke_can_pay_trigger");
    expect(hover!.contents.value).toContain("pay the toll");

    // Find-references from the declaration line reaches the call site.
    const refs = (await conn.sendRequest("textDocument/references", {
      textDocument: { uri: eventsUri },
      position: { line: 26, character: 20 },
      context: { includeDeclaration: false },
    })) as Array<{ uri: string; range: { start: { line: number } } }>;
    expect(refs.some((r) => r.uri.includes("smoke_events.txt") && r.range.start.line === 33)).toBe(true);
  });

  it("@name constants: hover, completion, definition and inlay hints answer from the open file", async () => {
    const text = [
      "namespace = smoke_const",
      "@px_smoke_days = 1825",
      "@px_smoke_half = @[px_smoke_days / 2]",
      "smoke_const.1 = {",
      "	immediate = {",
      "		add_gold = @px_smoke_half",
      "		add_prestige = @px_",
      "	}",
      "}",
    ].join("\n");
    const uri = toUri(path.join(modDir, "events", "smoke_constants.txt"));
    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox", version: 1, text },
    });
    const hover = (await conn.sendRequest("textDocument/hover", {
      textDocument: { uri },
      position: { line: 5, character: 20 },
    })) as { contents: { value: string } } | null;
    expect(hover!.contents.value).toContain("@px_smoke_half");
    expect(hover!.contents.value).toContain("= @[px_smoke_days / 2] → 912.5");

    const completion = (await conn.sendRequest("textDocument/completion", {
      textDocument: { uri },
      position: { line: 6, character: 21 },
    })) as { items: Array<{ label: string; detail?: string }> };
    expect(completion.items.map((i) => i.label)).toEqual(["@px_smoke_days", "@px_smoke_half"]);
    expect(completion.items[0].detail).toBe("= 1825");

    const defs = (await conn.sendRequest("textDocument/definition", {
      textDocument: { uri },
      position: { line: 5, character: 20 },
    })) as Array<{ uri: string; range: { start: { line: number } } }>;
    expect(defs).toHaveLength(1);
    expect(defs[0].range.start.line).toBe(2);

    const hints = (await conn.sendRequest("textDocument/inlayHint", {
      textDocument: { uri },
      range: { start: { line: 0, character: 0 }, end: { line: 8, character: 0 } },
    })) as Array<{ position: { line: number }; label: string }>;
    expect(hints.filter((h) => h.position.line === 5).map((h) => h.label)).toEqual(["= 912.5"]);
  });

  it("completion offers the parent-mod effect", async () => {
    const result = (await conn.sendRequest("textDocument/completion", {
      textDocument: { uri: eventsUri },
      position: { line: 6, character: 2 },
    })) as { items: Array<{ label: string }> };
    expect(result.items.map((i) => i.label)).toContain("my_parent_effect");
  });

  // The dependency parent is not a workspace mod, so this passes only while
  // the macro harvest carries the parent layer between game and mod.
  it("completion offers a data_binding macro from a dependency parent", async () => {
    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri: locUri, languageId: "paradox-loc", version: 1, text: LOC_YML },
    });
    const line = 4; // the smoke.1.macro line
    const result = (await conn.sendRequest("textDocument/completion", {
      textDocument: { uri: locUri },
      // Cursor right after the "PxSmokeParentMac" prefix, inside the [ … ].
      position: { line, character: LOC_YML.split("\n")[line].indexOf('Mac"') + 3 },
    })) as { items: Array<{ label: string }> };
    expect(result.items.map((i) => i.label)).toContain("PxSmokeParentMacro");
  });

  it("find-references spans every workspace mod", async () => {
    // "my_smoke_effect" on line 6: used in the mod's own event AND in the
    // second workspace mod's event.
    const refs = (await conn.sendRequest("textDocument/references", {
      textDocument: { uri: eventsUri },
      position: { line: 6, character: 4 },
      context: { includeDeclaration: false },
    })) as Array<{ uri: string }>;
    expect(refs.some((r) => r.uri.includes("smoke_events.txt"))).toBe(true);
    expect(refs.some((r) => r.uri.includes("parent_events.txt"))).toBe(true);
  });

  it("semantic tokens expose script roles and embedded GUI/localization expressions", async () => {
    const legend = (
      initResult as {
        capabilities: {
          semanticTokensProvider: { legend: { tokenTypes: string[]; tokenModifiers: string[] } };
        };
      }
    ).capabilities.semanticTokensProvider.legend;
    expect(legend.tokenModifiers).toEqual(
      expect.arrayContaining(["declaration", "pxEffect", "pxTrigger", "pxScope"])
    );
    const read = async (uri: string, text: string) => {
      const tokens = (await conn.sendRequest("textDocument/semanticTokens/full", {
        textDocument: { uri },
      })) as { data: number[] };
      let line = 0,
        character = 0;
      const decoded: { text: string; type: string; modifiers: string[] }[] = [];
      for (let i = 0; i < tokens.data.length; i += 5) {
        line += tokens.data[i];
        character = tokens.data[i] === 0 ? character + tokens.data[i + 1] : tokens.data[i + 1];
        decoded.push({
          text: text.split("\n")[line].slice(character, character + tokens.data[i + 2]),
          type: legend.tokenTypes[tokens.data[i + 3]],
          modifiers: legend.tokenModifiers.filter((_, bit) => tokens.data[i + 4] & (1 << bit)),
        });
      }
      return decoded;
    };
    const script = await read(eventsUri, EVENTS_TXT);
    expect(script).toContainEqual({ text: "smoke.1", type: "event", modifiers: ["declaration", "px"] });
    expect(script).toContainEqual({ text: "my_smoke_effect", type: "macro", modifiers: ["px", "pxEffect"] });
    for (const languageId of ["paradox-gui", "paradox-loc"]) {
      const text =
        languageId === "paradox-gui"
          ? 'widget = { text = "[Character.GetName]" }\n'
          : '\uFEFFl_english:\n smoke_tokens:0 "[Character.GetName]"\n';
      const uri = `file:///semantic-${languageId}.${languageId === "paradox-gui" ? "gui" : "yml"}`;
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text },
      });
      const spans = await read(uri, text);
      expect(spans).toContainEqual({ text: "Character", type: "type", modifiers: ["defaultLibrary", "px"] });
      expect(spans).toContainEqual({
        text: "GetName",
        type: "function",
        modifiers: ["defaultLibrary", "px"],
      });
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
  });

  it("documentColor + colorPresentation round-trip over the wire (issue #11)", async () => {
    expect((initResult as { capabilities: { colorProvider?: boolean } }).capabilities.colorProvider).toBe(
      true
    );
    const uri = "file:///smoke-colors.txt";
    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox", version: 1, text: "color = hsv { 0.6 0.5 0.7 }\n" },
    });
    const colors = (await conn.sendRequest("textDocument/documentColor", {
      textDocument: { uri },
    })) as Array<{
      range: unknown;
      color: { red: number; green: number; blue: number; alpha: number };
    }>;
    expect(colors).toHaveLength(1);
    expect(Math.round(colors[0].color.blue * 255)).toBe(179);
    const presentations = (await conn.sendRequest("textDocument/colorPresentation", {
      textDocument: { uri },
      color: colors[0].color,
      range: colors[0].range,
    })) as Array<{ label: string }>;
    // The author's notation leads; the other formats follow.
    expect(presentations[0].label).toBe("hsv { 0.6 0.5 0.7 }");
    expect(presentations.map((p) => p.label)).toContain("rgb { 89 125 179 }");
  });

  it("paradox/eventDetail answers with loc, options and refs", async () => {
    const detail = (await conn.sendRequest("paradox/eventDetail", { id: "smoke.1" })) as {
      id: string;
      sourceHash?: string;
      title?: { key: string; text?: string };
      options: Array<{ name?: { key: string } }>;
      refs: Array<{ kind: string; name: string }>;
      endLine: number;
    } | null;
    expect(detail).not.toBeNull();
    expect(typeof detail!.sourceHash).toBe("string");
    expect(detail!.sourceHash).not.toBe("");
    expect(detail!.title?.key).toBe("smoke.1.t");
    expect(detail!.title?.text).toBe("Smoke");
    expect(detail!.options).toHaveLength(1);
    expect(detail!.options[0].name?.key).toBe("smoke.1.a");
    expect(detail!.refs.some((r) => r.kind === "scripted_effect" && r.name === "my_smoke_effect")).toBe(true);
  });

  it("paradox/eventDetail respects an exact source selector over the wire", async () => {
    expect(await conn.sendRequest("paradox/eventDetail", { id: "smoke.1", file: eventsUri })).toMatchObject({
      file: eventsFile,
    });
    expect(await conn.sendRequest("paradox/eventDetail", { id: "smoke.1", file: traitsFile })).toBeNull();
  });

  it("paradox/eventDetail carries rendered blocks and step-into targets", async () => {
    const detail = (await conn.sendRequest("paradox/eventDetail", { id: "smoke.2" })) as {
      sections: Array<{
        name: string;
        lines: Array<{ depth: number; text: string; line: number }>;
        totalLines: number;
        targets: Array<{ via: string; name: string; kind: string; defLine?: number }>;
      }>;
    } | null;
    const immediate = detail!.sections.find((s) => s.name === "immediate")!;
    expect(immediate.totalLines).toBe(immediate.lines.length);
    expect(immediate.lines.map((l) => `${l.depth}:${l.text}`)).toContain("1:change_development_level = 1");
    expect(immediate.targets).toHaveLength(1);
    expect(immediate.targets[0]).toMatchObject({
      via: "trigger_event",
      name: "smoke.1",
      kind: "event",
      file: eventsFile,
      defLine: 2,
    });
  });

  it("paradox/dynastyTree answers the picker list and one dynasty's family", async () => {
    const list = (await conn.sendRequest(
      dynastyTreeRequest,
      {} satisfies DynastyTreeParams
    )) as DynastyTreeResult;
    expect(list.supported).toBe(true);
    const smoke = list.dynasties.find((d) => d.id === "9000001");
    expect(smoke).toMatchObject({ nameKey: "dynn_Smoke", source: "mod", characterCount: 2, houseCount: 1 });
    expect(list.nextCharacterId).toBe("9000013");

    const tree = (await conn.sendRequest(dynastyTreeRequest, {
      dynasty: "9000001",
    } satisfies DynastyTreeParams)) as DynastyTreeResult;
    expect(tree.houses?.map((h) => h.id)).toEqual(["house_smoke"]);
    const father = tree.characters?.find((c) => c.id === "9000010");
    expect(father).toMatchObject({ name: "Smoky", birth: "1000.1.1", spouses: ["9000011"] });
    // The portrait name without the quotes the file wrote, and only the skills
    // the block actually sets.
    expect(father?.deathReason).toBe("death_natural_causes");
    expect(father?.death).toBe("1060.1.1");
    expect(father?.dna).toBe("smoky_dna");
    expect(father?.skills).toEqual({ martial: 8, learning: 3 });
    expect(tree.characters?.find((c) => c.id === "9000012")?.skills).toBeUndefined();
    // The wife belongs to another dynasty: drawn, but not counted as a member.
    expect(tree.characters?.find((c) => c.id === "9000011")?.external).toBe(true);
    expect(tree.characters?.find((c) => c.id === "9000012")?.mother).toBe("9000011");
  });

  it("paradox/eventGraph carries the query-box catalog, not just the selected nodes", async () => {
    const graph = (await conn.sendRequest("paradox/eventGraph", { root: "smoke.1" })) as {
      nodes: Array<{ id: string }>;
      suggestions?: { ids: string[]; namespaces: string[] };
    };
    // The root selects one chain; the catalog still lists the mod's vocabulary.
    expect(graph.suggestions?.ids).toContain("smoke.1");
    expect(graph.suggestions?.ids).toContain("smoke.2");
    expect(graph.suggestions?.namespaces).toContain("smoke");
    expect(graph.suggestions?.namespaces).toContain("psmoke");
  });

  it("paradox/eventGraph leaves unconnected definitions out unless asked for them", async () => {
    const ids = async (params: object) => {
      const graph = (await conn.sendRequest("paradox/eventGraph", params)) as {
        nodes: Array<{ id: string }>;
      };
      return graph.nodes.map((n) => n.id);
    };
    expect(await ids({ namespace: "smoke" })).not.toContain("smoke.3");
    expect(await ids({ namespace: "smoke", connectedOnly: false })).toContain("smoke.3");
    // The queried root stays even when nothing links to it.
    expect(await ids({ root: "smoke.3" })).toContain("smoke.3");
  });

  it("paradox/exampleWiki answers the searchable catalog", async () => {
    const index = (await conn.sendRequest(exampleWikiRequest, null)) as ExampleWikiIndex;
    expect(index.entries.length).toBeGreaterThan(50);
    expect(index.entries.some((e) => e.kind === "trigger")).toBe(true);
    expect(index.entries.some((e) => e.kind === "effect")).toBe(true);
    // Rows are ordered by how often the game itself writes the name.
    expect(index.entries[0].count).toBeGreaterThan(0);
    expect(index.sources.join(" ")).toContain("Set the game folder");
  });

  it("paradox/exampleWiki browses request-local game references without changing workspace data", async () => {
    const base = path.resolve(".local/testing");
    fs.mkdirSync(base, { recursive: true });
    const referenceRoot = fs.mkdtempSync(path.join(base, "wiki-switch-smoke-"));
    try {
      const current = (await conn.sendRequest(exampleWikiRequest, null)) as ExampleWikiIndex;
      expect(current.entries.some((entry) => entry.name === "smoke_toll")).toBe(true);
      for (const gameId of ["vic3", "eu5"]) {
        const gamePath = path.join(referenceRoot, gameId, "game");
        const logsPath = path.join(referenceRoot, gameId, "logs");
        fs.mkdirSync(path.join(gamePath, "common/scripted_effects"), { recursive: true });
        fs.mkdirSync(logsPath, { recursive: true });
        const name = `wiki_switch_${gameId}_effect`;
        const doc = `Request-local ${gameId} reference sentinel.`;
        fs.writeFileSync(
          path.join(logsPath, "effects.log"),
          `## ${name}\n${doc}\n\n**Supported Scopes**: country\n`
        );
        const source = path.join(gamePath, "common/scripted_effects/reference.txt");
        fs.writeFileSync(source, `reference = { ${name} = yes }\n`);
        const context = { gameId, gamePath, logsPath };
        const index = (await conn.sendRequest(exampleWikiRequest, {
          context,
          refresh: true,
        })) as ExampleWikiIndex;
        expect(index.entries.some((entry) => entry.name === name && entry.kind === "effect")).toBe(true);
        expect(index.gameId).toBe(gameId);
        expect(index.entries.some((entry) => entry.name === "add_gold" || entry.name === "smoke_toll")).toBe(
          false
        );
        const detail = (await conn.sendRequest(exampleWikiEntryRequest, {
          name,
          kind: "effect",
          context,
        })) as ExampleWikiDetail;
        expect(detail.doc).toContain(doc);
        expect(detail.examples.some((site) => site.file === source)).toBe(true);
        expect(
          await conn.sendRequest(exampleWikiEntryRequest, { name: "smoke_toll", kind: "variable", context })
        ).toBeNull();
        expect((await conn.sendRequest(exampleWikiRequest, null)) as ExampleWikiIndex).toEqual(current);
      }
      await expect(
        conn.sendRequest(exampleWikiRequest, { context: { gameId: "missing-game" } })
      ).rejects.toThrow("not supported");
      expect((await conn.sendRequest(exampleWikiRequest, null)) as ExampleWikiIndex).toEqual(current);
    } finally {
      fs.rmSync(referenceRoot, { recursive: true, force: true });
    }
  });

  it("paradox/exampleWikiEntry round-trips one catalog row and refuses an unknown name", async () => {
    const index = (await conn.sendRequest(exampleWikiRequest, null)) as ExampleWikiIndex;
    const row = index.entries.find((e) => e.kind === "effect");
    expect(row).toBeDefined();
    const detail = (await conn.sendRequest(exampleWikiEntryRequest, {
      name: row!.name,
      kind: row!.kind,
    })) as ExampleWikiDetail;
    expect(detail.name).toBe(row!.name);
    expect(detail.kind).toBe("effect");
    expect(detail.provenance).not.toBe("");
    // No game folder in this run, so the sites are honestly empty and say why.
    expect(detail.examples).toEqual([]);
    expect(detail.examplesNote).toContain("game folder");
    const missing = await conn.sendRequest(exampleWikiEntryRequest, {
      name: "px_no_such_name_at_all",
      kind: "effect",
    });
    expect(missing).toBeNull();
  });

  it("paradox/exampleWiki carries the script grammar the game documents nowhere", async () => {
    const index = (await conn.sendRequest(exampleWikiRequest, null)) as ExampleWikiIndex;
    // `not` never gets a row of its own: one keyword, one article.
    expect(index.entries.some((e) => e.name === "NOT" && e.kind === "keyword")).toBe(true);
    expect(index.entries.some((e) => e.name === "not" && e.kind === "keyword")).toBe(false);
    expect(index.entries.some((e) => e.name === "prev" && e.kind === "scope_word")).toBe(true);
    for (const kind of ["keyword", "scope_word"] as const) {
      const name = kind === "keyword" ? "limit" : "prev";
      const detail = (await conn.sendRequest(exampleWikiEntryRequest, { name, kind })) as ExampleWikiDetail;
      expect(detail.name).toBe(name);
      expect(detail.doc).not.toBe("");
      // The article says out loud that the description is the toolkit's own.
      expect(detail.provenance).toContain("Written by the toolkit");
    }
    expect(await conn.sendRequest(exampleWikiEntryRequest, { name: "add_gold", kind: "keyword" })).toBeNull();
  });

  it("paradox/exampleWiki carries the mod's own variables, with inline context", async () => {
    const index = (await conn.sendRequest(exampleWikiRequest, null)) as ExampleWikiIndex;
    const row = index.entries.find((e) => e.name === "smoke_toll" && e.kind === "variable");
    expect(row).toBeDefined();
    const detail = (await conn.sendRequest(exampleWikiEntryRequest, {
      name: "smoke_toll",
      kind: "variable",
    })) as ExampleWikiDetail;
    // Set once in smoke.3's immediate, read once in its trigger.
    expect(detail.valueType).toBe("value");
    expect(detail.containers).toEqual(["smoke.3"]);
    const set = detail.examples.find((e) => e.label === "set");
    expect(set?.text).toBe("set_variable = { name = smoke_toll value = 5 }");
    expect(set?.context?.length).toBeGreaterThan(1);
    expect(set?.contextStart).toBeLessThanOrEqual(set!.line);
    expect(detail.examples.some((e) => e.label === "read")).toBe(true);
  });

  it("paradox/dependencies resolves a definition's dependents and dependencies", async () => {
    const result = (await conn.sendRequest("paradox/dependencies", { name: "smoke.1" })) as {
      def: { name: string; kind: string } | null;
      dependents: Array<{ kind: string; items: Array<{ name: string }> }>;
      dependencies: Array<{ kind: string; items: Array<{ name: string }> }>;
    };
    expect(result.def).toMatchObject({ name: "smoke.1", kind: "event" });
    // smoke.1's immediate calls the mod and parent scripted effects.
    const effects = result.dependencies.find((g) => g.kind === "scripted_effect");
    expect(effects).toBeDefined();
    expect(effects!.items.map((i) => i.name).sort()).toContain("my_smoke_effect");
  });

  it("paradox/scopeAt reports the chain and the file's saved scopes", async () => {
    // Line 19 sits inside smoke.2's `capital_province = { … }` block, two
    // levels below the event's declared character root.
    const result = (await conn.sendRequest(scopeAtRequest, {
      uri: eventsUri,
      position: { line: 19, character: 4 },
    })) as ScopeAtResult | null;
    expect(result).not.toBeNull();
    expect(result!.scopes).toEqual(["province"]);
    expect(result!.chain[0]).toEqual({ scopes: ["character"] });
    expect(result!.chain[result!.chain.length - 1]).toEqual({
      entryKeyword: "capital_province",
      scopes: ["province"],
    });
    expect(result!.savedScopes).toContainEqual({ name: "smoke_actor", scopes: ["character"] });
  });

  it("paradox/scopeAt answers null for a document that is not open script", async () => {
    const result = await conn.sendRequest(scopeAtRequest, {
      uri: toUri(path.join(modDir, "events", "not_open.txt")),
      position: { line: 0, character: 0 },
    });
    expect(result).toBeNull();
  });

  it("paradox/guiTree answers for gui text", async () => {
    const tree = (await conn.sendRequest(guiTreeRequest, {
      uri: "file:///smoke.gui",
      text: GUI_TXT,
    })) as { nodes: Array<{ key: string; name?: string; children: unknown[] }>; count: number };
    expect(tree.count).toBe(2);
    expect(tree.nodes[0].key).toBe("widget");
    expect(tree.nodes[0].name).toBe("smoke_root");
  });

  it("paradox/guiLayout lays out gui text with measured rects", async () => {
    const result = (await conn.sendRequest(guiLayoutRequest, {
      uri: "file:///smoke.gui",
      text: `widget = {
	name = "smoke_root"
	size = { 200 100 }
	background = { texture = "gfx/interface/colors/white.dds" color = { 0.2 0.2 0.2 1 } }
	hbox = {
		icon = { size = { 40 40 } texture = "gfx/interface/colors/white.dds" }
	}
}`,
    })) as import("@px-lsp/protocol/protocol").GuiLayoutResult;
    expect(result.nodeCount).toBe(3);
    expect(result.nodes[0].rect).toEqual({ x: 0, y: 0, w: 200, h: 100 });
    expect(result.nodes[0].line).toBe(0);
    // hbox fills the widget; the lone icon centers via space-around.
    expect(result.nodes[0].children[0].rect).toEqual({ x: 0, y: 0, w: 200, h: 100 });
    expect(result.nodes[0].children[0].children[0].rect).toEqual({ x: 80, y: 30, w: 40, h: 40 });
    expect(result.textures).toEqual(["gfx/interface/colors/white.dds"]);
  });

  it("paradox/guiSourceEdit applies a property batch and refuses a box child's position", async () => {
    const text =
      'widget = {\n\tname = "smoke_root"\n\tvbox = {\n\t\tname = "smoke_box"\n\t\twidget = {\n\t\t\tname = "smoke_child"\n\t\t}\n\t}\n}\n';
    const set = (await conn.sendRequest(guiSourceEditRequest, {
      uri: "file:///smoke.gui",
      text,
      op: {
        kind: "setProperties",
        line: 0,
        properties: [
          { key: "size", value: "{ 320 200 }" },
          { key: "alpha", value: "0.5" },
        ],
      },
    })) as GuiSourceEditResult;
    expect(set.refused).toBeUndefined();
    const applied = applyEdits(text, set.edits!);
    expect(applied).toContain("\tsize = { 320 200 }\n\talpha = 0.5\n}\n");
    expect(applied).toContain('\t\t\tname = "smoke_child"\n'); // untouched

    // The vbox owns its child's slot, so the drag is refused WITH a reason
    // rather than writing a property the game drops.
    const refused = (await conn.sendRequest(guiSourceEditRequest, {
      uri: "file:///smoke.gui",
      text,
      op: { kind: "setProperties", line: 4, properties: [{ key: "position", value: "{ 5 5 }" }] },
    })) as GuiSourceEditResult;
    expect(refused.edits).toBeUndefined();
    expect(refused.refused).toContain("places its children itself");
  });

  it("paradox/guiVocabulary answers with harvested widget names and their properties", async () => {
    const text = 'widget = {\n\tname = "smoke_vocab_root"\n\ticon = { size = { 20 20 } }\n}\n';
    const result = (await conn.sendRequest(guiVocabularyRequest, {
      uri: "file:///smoke_vocab.gui",
      text,
    })) as import("@px-lsp/protocol/protocol").GuiVocabularyResult;

    // The harvest reaches the wire: names ranked by vanilla usage, capped, with
    // the real count beside them.
    expect(result.entries.length).toBeGreaterThan(10);
    expect(result.entries.every((e) => e.name.length > 0)).toBe(true);
    expect(result.total).toBeGreaterThanOrEqual(result.entries.length);

    // The property half, scoped to the two types this document names: an
    // inspector completing `texture` on an icon is completing a harvested name.
    expect(Object.keys(result.properties!).sort()).toEqual(["icon", "widget"]);
    expect(result.properties!.icon).toContain("texture");
    expect(result.commonProperties!.length).toBeGreaterThan(10);
  });

  it("open -> guiLayout -> guiSourceEdit: a drag commits base + delta and the layout moves by it", async () => {
    // The GUI editor's whole write path over the wire, on an ANCHORED widget:
    // the one shape where the rect and the `position` disagree, so a host that
    // committed the canvas coordinate instead of base + delta fails here.
    const uri = "file:///smoke_editor.gui";
    const text =
      'widget = {\n\tname = "smoke_editor_frame"\n\tsize = { 300 200 }\n\twidget = {\n\t\tname = "smoke_editor_child"\n\t\tparentanchor = bottom|right\n\t\tposition = { -30 -30 }\n\t\tsize = { 20 20 }\n\t}\n}\n';
    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox-gui", version: 1, text },
    });

    const before = (await conn.sendRequest(guiLayoutRequest, {
      uri,
      text,
    })) as import("@px-lsp/protocol/protocol").GuiLayoutResult;
    const child = before.nodes[0].children[0];
    expect(child.rect).toEqual({ x: 250, y: 150, w: 20, h: 20 });
    expect(child.srcPosition).toEqual([-30, -30]);
    expect(child.editable).toBe(true);

    // Dragged 10 right and 5 down: source position plus the delta.
    const result = (await conn.sendRequest(guiSourceEditRequest, {
      uri,
      text,
      op: {
        kind: "setProperties",
        line: child.line!,
        properties: [{ key: "position", value: "{ -20 -25 }" }],
      },
    })) as GuiSourceEditResult;
    expect(result.refused).toBeUndefined();

    const applied = applyEdits(text, result.edits!);
    expect(applied).toBe(text.replace("position = { -30 -30 }", "position = { -20 -25 }"));

    const after = (await conn.sendRequest(guiLayoutRequest, {
      uri,
      text: applied,
    })) as import("@px-lsp/protocol/protocol").GuiLayoutResult;
    expect(after.nodes[0].children[0].rect).toEqual({ x: 260, y: 155, w: 20, h: 20 });
  });

  it("paradox/guiSourceEdit round-trips a block through blockText and insertRaw", async () => {
    const text =
      'window = {\n\tname = "smoke_paste_root"\n\t# the child\n\twidget = {\n\t\tname = "smoke_copy_me"\n\t}\n}\n';
    const copied = (await conn.sendRequest(guiSourceEditRequest, {
      uri: "file:///smoke.gui",
      text,
      op: { kind: "blockText", line: 3 },
    })) as GuiSourceEditResult;
    expect(copied.blockText).toBe('\t# the child\n\twidget = {\n\t\tname = "smoke_copy_me"\n\t}\n');

    const pasted = (await conn.sendRequest(guiSourceEditRequest, {
      uri: "file:///smoke.gui",
      text,
      op: { kind: "insertRaw", line: 0, fragment: copied.blockText! },
    })) as GuiSourceEditResult;
    expect(applyEdits(text, pasted.edits!)).toBe(text.replace(/\}\n$/, copied.blockText! + "}\n"));
  });

  it("paradox/guiSourceEdit answers a BATCH as one edit set with a verdict per op", async () => {
    // What a multi-selection drag sends: several ops against one text, one
    // edit set back, one undo step on the host's side. The box child's move is
    // refused on its own and the two free widgets still move.
    const text =
      "window = {\n" +
      '\tname = "smoke_batch_root"\n' +
      "\tsize = { 400 300 }\n" +
      '\twidget = { name = "smoke_free_a" position = { 0 0 } size = { 10 10 } }\n' +
      '\twidget = { name = "smoke_free_b" position = { 40 40 } size = { 10 10 } }\n' +
      "\tvbox = {\n" +
      '\t\twidget = { name = "smoke_boxed" position = { 5 5 } size = { 10 10 } }\n' +
      "\t}\n" +
      "}\n";
    const move = (line: number, value: string) => ({
      kind: "setProperties" as const,
      line,
      properties: [{ key: "position", value }],
    });
    const batch = (await conn.sendRequest(guiSourceEditRequest, {
      uri: "file:///smoke_batch.gui",
      text,
      ops: [move(3, "{ 5 5 }"), move(6, "{ 9 9 }"), move(4, "{ 45 45 }")],
    })) as GuiSourceEditResult;
    expect(batch.refused).toBeUndefined();
    expect(batch.results).toHaveLength(3);
    expect(batch.results![1].refused).toContain("places its children itself");
    expect(batch.results![1].edits).toEqual([]);
    expect(applyEdits(text, batch.edits!)).toBe(
      text
        .replace("position = { 0 0 }", "position = { 5 5 }")
        .replace("position = { 40 40 }", "position = { 45 45 }")
    );

    // One shape or the other: a request carrying both cannot say which it meant.
    const both = (await conn.sendRequest(guiSourceEditRequest, {
      uri: "file:///smoke_batch.gui",
      text,
      op: move(3, "{ 1 1 }"),
      ops: [move(3, "{ 2 2 }")],
    })) as GuiSourceEditResult | null;
    expect(both).toBeNull();
  });

  it("paradox/definitionForm answers the trait form from the schema, harvest and index", async () => {
    const form = (await conn.sendRequest(definitionFormRequest, {
      kind: "trait",
      name: "px_smoke_bold",
    })) as DefinitionForm | null;
    expect(form).not.toBeNull();
    expect(form!.folder).toBe("common/traits");
    expect(form!.locPatterns).toEqual(["trait_$", "trait_$_desc"]);
    expect(form!.iconFolder).toBe("gfx/interface/icons/traits");
    expect(form!.keys.map((k) => k.key)).toContain("category");
    expect(form!.keys.find((k) => k.key === "opposites")?.refKinds).toEqual(["trait"]);
    expect(form!.existing.map((d) => d.name)).toContain("px_smoke_bold");
    expect(form!.existing.find((d) => d.name === "px_smoke_bold")?.file).toBe(traitsFile);
    expect(form!.current?.source).toBe("mod");
    expect(form!.current?.text).toBe(TRAITS_TXT.trimEnd());
    // A kind this game's schema has no folder for is null, not an invented shape.
    expect(await conn.sendRequest(definitionFormRequest, { kind: "not_a_kind" })).toBeNull();
  });

  it("paradox/definitionForm respects an exact source selector over the wire", async () => {
    expect(
      await conn.sendRequest(definitionFormRequest, {
        kind: "trait",
        name: "px_smoke_bold",
        file: toUri(traitsFile),
      })
    ).toMatchObject({ current: { file: traitsFile } });
    const form = await conn.sendRequest<DefinitionForm>(definitionFormRequest, {
      kind: "trait",
      name: "px_smoke_bold",
      file: eventsFile,
    });
    expect(form.current).toBeUndefined();
  });

  it("paradox/snippets answers with the measured event skeleton and its blocks", async () => {
    const result = (await conn.sendRequest(snippetsRequest, {
      uri: eventsUri,
      position: { line: 0, character: 0 },
    })) as SnippetsResult;
    const definition = result.snippets.find((s) => s.form === "definition")!;
    expect(definition.id).toBe("event");
    expect(definition.label).toBe("new event");
    expect(definition.detail).toMatch(/^skeleton measured over [\d,]+ vanilla definitions$/);
    // The document declares `namespace = smoke`, so the insert reuses it and
    // writes no second header line.
    expect(definition.snippet).toContain("smoke.${1:1} = {");
    expect(definition.snippet).not.toContain("namespace =");
    expect(definition.plain).not.toContain("${");
    // The kind's child blocks, measured over the game's own option blocks.
    expect(result.snippets.some((s) => s.form === "block" && s.id === "event.option")).toBe(true);

    // A document the server does not have open is an empty list, not an error.
    const none = (await conn.sendRequest(snippetsRequest, {
      uri: toUri(path.join(modDir, "events", "never_opened.txt")),
      position: { line: 0, character: 0 },
    })) as SnippetsResult;
    expect(none.snippets).toEqual([]);
  });

  it("paradox/modifierFormats needs the game's own format files to answer", async () => {
    // This suite runs with gamePath null (the vanilla scan is skipped to keep
    // the smoke fast), and the print rules live in the game folder. Null is the
    // answer, not an invented label per modifier.
    expect(await conn.sendRequest(modifierFormatsRequest, {})).toBeNull();
  });

  it("paradox/locText renders a value the way the player reads it", async () => {
    // The mod's own trait and its loc key are all the chain needs: the schema
    // says a trait's name lives under `trait_$`, the index says
    // `px_smoke_bold` IS a trait, and the loc index has the word.
    const result = (await conn.sendRequest(locTextRequest, {
      keys: ["smoke.param", "smoke.1.t", "px_absent"],
    })) as LocTextResult;
    expect(result.values["smoke.param"]).toEqual({
      raw: "The [GetTrait('px_smoke_bold').GetName( GetNullCharacter )] trait is more common",
      text: "The Bold trait is more common",
      resolved: true,
    });
    // A value with nothing to resolve comes back as itself, and a key the loc
    // index does not have is absent rather than an empty string.
    expect(result.values["smoke.1.t"].text).toBe("Smoke");
    expect(result.values.px_absent).toBeUndefined();
  });

  it("localization lookups flush pending disk and unsaved document changes", async () => {
    const file = path.join(modDir, "localization", "english", "fresh_l_english.yml");
    const uri = toUri(file);
    fs.writeFileSync(file, '\uFEFFl_english:\n fresh_key:0 "Before"\n', "utf8");
    await conn.sendNotification(modFileChangedNotification, { fsPath: file });
    expect(await conn.sendRequest(lookupLocRequest, { key: "fresh_key" })).toEqual([
      { file, line: 1, source: "mod", value: "Before" },
    ]);
    const changed = '\uFEFFl_english:\n other_key:0 "Other"\n fresh_key:0 "On disk"\n';
    fs.writeFileSync(file, changed, "utf8");
    await conn.sendNotification(modFileChangedNotification, { fsPath: file });
    const disk = await conn.sendRequest<LocEntryInfo[]>(lookupLocRequest, { key: "fresh_key" });
    expect(disk[0]).toMatchObject({ line: 2, value: "On disk" });
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox-loc", version: 1, text: changed },
    });
    await conn.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [{ text: changed.replace('"On disk"', '"Unsaved"') }],
    });
    const unsaved = await conn.sendRequest<LocEntryInfo[]>(lookupLocRequest, { key: "fresh_key" });
    expect(unsaved[0]).toMatchObject({ line: 2, value: "Unsaved" });
    await conn.sendNotification(modFileChangedNotification, { fsPath: file });
    const stillUnsaved = await conn.sendRequest<LocEntryInfo[]>(lookupLocRequest, { key: "fresh_key" });
    expect(stillUnsaved[0]).toMatchObject({ line: 2, value: "Unsaved" });
    await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
    const closed = await conn.sendRequest<LocEntryInfo[]>(lookupLocRequest, { key: "fresh_key" });
    expect(closed[0]).toMatchObject({ line: 2, value: "On disk" });
  });

  it("lookupLoc honors an explicit language without changing the configured index", async () => {
    const directory = path.join(modDir, "localization", "german");
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, "requested_l_german.yml");
    fs.writeFileSync(file, '\uFEFFl_german:\n smoke.1.t:0 "Deutsch"\n');
    const english = await conn.sendRequest<LocEntryInfo[]>(lookupLocRequest, { key: "smoke.1.t" });
    expect(english[0].value).toBe("Smoke");
    expect(await conn.sendRequest(lookupLocRequest, { key: "smoke.1.t", language: "german" })).toEqual([
      { file, line: 1, source: "mod", value: "Deutsch" },
    ]);
    expect(await conn.sendRequest(lookupLocRequest, { key: "smoke.1.t", language: "../english" })).toEqual(
      []
    );
    expect(await conn.sendRequest(lookupLocRequest, { key: "smoke.1.t", language: "custom_absent" })).toEqual(
      []
    );
    expect(await conn.sendRequest(lookupLocRequest, { key: "smoke.1.t" })).toEqual(english);
  });

  it("paradox/definitionEdit round-trips a property change and an appended block", async () => {
    const edit = (await conn.sendRequest(definitionEditRequest, {
      uri: toUri(traitsFile),
      text: TRAITS_TXT,
      ops: [
        { op: "setProperties", name: "px_smoke_bold", properties: [{ key: "martial", value: "3" }] },
        { op: "upsertBlock", name: "px_smoke_meek", text: MEEK_BLOCK },
      ],
    })) as DefinitionEditResult;
    expect(edit.ops).toEqual([{}, {}]);
    expect(applyEdits(TRAITS_TXT, edit.edits)).toBe(
      TRAITS_TXT.replace("martial = 2", "martial = 3") + "\n" + MEEK_BLOCK + "\n"
    );

    // A refusal is an answer, per op, and it never throws.
    const refused = (await conn.sendRequest(definitionEditRequest, {
      uri: toUri(traitsFile),
      text: TRAITS_TXT,
      ops: [{ op: "setProperties", name: "px_absent", properties: [{ key: "martial", value: "1" }] }],
    })) as DefinitionEditResult;
    expect(refused.edits).toEqual([]);
    expect(refused.ops[0].refused).toContain("px_absent");
  });

  it("paradox/guiWidgetInfo reports a widget's properties with their origins", async () => {
    const text =
      'types PxSmokeTypes {\n\ttype px_smoke_card = widget { size = { 100 50 } }\n}\n\npx_smoke_card = {\n\tname = "smoke_card"\n\tposition = { 10 10 }\n}\n';
    const info = (await conn.sendRequest(guiWidgetInfoRequest, {
      uri: "file:///smoke.gui",
      text,
      line: 4,
    })) as import("@px-lsp/protocol/protocol").GuiWidgetInfo | null;
    expect(info).not.toBeNull();
    expect(info!.name).toBe("smoke_card");
    expect(info!.typeChain).toEqual(["widget"]);
    const size = info!.properties.find((p) => p.key === "size")!;
    expect(size.value).toBe("{ 100 50 }");
    expect(size.origin).toEqual([{ kind: "type", name: "px_smoke_card" }]);
    expect(info!.properties.find((p) => p.key === "position")!.origin).toEqual([]);

    // A line spliced in from elsewhere has no widget of its own here.
    expect(
      await conn.sendRequest(guiWidgetInfoRequest, { uri: "file:///smoke.gui", text, line: 3 })
    ).toBeNull();
  });

  it("paradox/guiLayout reports stage timings and the conditional-visibility checks", async () => {
    const text =
      'vbox = {\n\twidget = { name = "a" size = { 40 30 } }\n' +
      '\twidget = { name = "b" size = { 40 30 } visible = "[GetPlayer.IsAI]" }\n}\n';
    const shown = (await conn.sendRequest(guiLayoutRequest, {
      uri: "file:///smoke_vis.gui",
      text,
    })) as import("@px-lsp/protocol/protocol").GuiLayoutResult;
    expect(shown.visibilityChecks).toEqual([{ key: "[GetPlayer.IsAI]", count: 1, hidden: false }]);
    expect(shown.nodes[0].children[1].rect.h).toBe(30);
    for (const ms of [
      shown.timings.parseMs,
      shown.timings.defsMs,
      shown.timings.layoutMs,
      shown.timings.totalMs,
    ]) {
      expect(Number.isFinite(ms)).toBe(true);
      expect(ms).toBeGreaterThanOrEqual(0);
    }

    const hidden = (await conn.sendRequest(guiLayoutRequest, {
      uri: "file:///smoke_vis.gui",
      text,
      visibility: { mode: "evaluate", checks: { "[GetPlayer.IsAI]": false } },
    })) as import("@px-lsp/protocol/protocol").GuiLayoutResult;
    expect(hidden.nodes[0].children[1].rect.h).toBe(0);
    expect(hidden.visibilityChecks[0].hidden).toBe(true);
  });

  it("paradox/guiWidgetInfo answers the placement question only when asked", async () => {
    const text =
      'widget = {\n\tname = "smoke_frame"\n\tsize = { 300 200 }\n\twidget = {\n\t\tname = "smoke_anchored"\n' +
      "\t\tparentanchor = bottom|right\n\t\tposition = { -30 -30 }\n\t\tsize = { 20 20 }\n\t}\n}\n";
    const plain = (await conn.sendRequest(guiWidgetInfoRequest, {
      uri: "file:///smoke_place.gui",
      text,
      line: 3,
    })) as GuiWidgetInfo;
    expect(plain.placement).toBeUndefined();
    expect(plain.textures).toEqual([]);

    const explained = (await conn.sendRequest(guiWidgetInfoRequest, {
      uri: "file:///smoke_place.gui",
      text,
      line: 3,
      placement: true,
    })) as GuiWidgetInfo;
    const placement = explained.placement!;
    expect(placement.rect).toEqual({ x: 250, y: 150, w: 20, h: 20 });
    expect(placement.terms.map((t) => t.kind)).toEqual([
      "parentOrigin",
      "parentanchor",
      "widgetanchor",
      "position",
    ]);
    expect(placement.terms.reduce((n, t) => n + t.dx, 0)).toBe(placement.rect.x);
  });

  it("paradox/guiWidgetInfo names the value a local property overrides", async () => {
    const text =
      "template SmokeDeco { alpha = 0.25 }\n" + "widget = {\n\tusing = SmokeDeco\n\talpha = 0.9\n}\n";
    const info = (await conn.sendRequest(guiWidgetInfoRequest, {
      uri: "file:///smoke_override.gui",
      text,
      line: 1,
    })) as GuiWidgetInfo;
    const alpha = info.properties.find((p) => p.key === "alpha")!;
    expect(alpha.value).toBe("0.9");
    expect(alpha.overrides).toEqual([{ value: "0.25", origin: [{ kind: "template", name: "SmokeDeco" }] }]);
  });

  it("paradox/guiDependencies walks the widget's scripted_gui and loc keys", async () => {
    const result = (await conn.sendRequest(guiDependenciesRequest, {
      uri: toUri(guiPanelFile),
      text: GUI_PANEL_TXT,
      line: 2,
    })) as GuiDependenciesResult;
    expect(result.widget).toEqual({ key: "widget", name: "smoke_open_button", line: 2 });
    const [row] = result.scriptedGuis;
    expect(row.name).toBe("smoke_open_gui");
    expect(row.line).toBe(0);
    // The mod's own gui tree fed the store, so the count is tree-wide.
    expect(row.uses).toBe(1);
    // `trigger_event = smoke.1` sits in the scripted_gui's own effect block;
    // smoke.2 is one scripted-effect hop past it.
    expect(row.chains).toEqual([
      expect.objectContaining({ name: "smoke.1", kind: "event", via: [] }),
      expect.objectContaining({ name: "smoke.2", kind: "event", via: ["smoke_gui_effect"] }),
    ]);
    expect(result.locKeys).toEqual([
      expect.objectContaining({ key: "smoke.1.t", prop: "text", missing: false }),
      expect.objectContaining({ key: "smoke_absent_tip", prop: "tooltip", missing: true }),
    ]);
  });

  it("paradox/dependencies carries the reverse gui path only when guiUses is asked for", async () => {
    const plain = (await conn.sendRequest(dependenciesRequest, {
      name: "smoke.1",
      kind: "event",
    })) as DependenciesResult;
    expect(plain.guiUses).toBeUndefined();

    const withGui = (await conn.sendRequest(dependenciesRequest, {
      name: "smoke.1",
      kind: "event",
      guiUses: true,
    })) as DependenciesResult;
    expect(withGui.guiUses).toEqual([
      { file: guiPanelFile, line: 4, scriptedGui: "smoke_open_gui", via: [] },
    ]);
  });

  it("paradox/guiWidgetEdit produces an applicable position edit", async () => {
    const text = `widget = {\n\ticon = {\n\t\tposition = { 30 20 }\n\t\tsize = { 40 40 }\n\t}\n}`;
    const edit = (await conn.sendRequest(guiWidgetEditRequest, {
      uri: "file:///smoke.gui",
      text,
      line: 1,
      property: "position",
      values: [55, -5],
    })) as { start: number; end: number; newText: string } | null;
    expect(edit).not.toBeNull();
    const applied = text.slice(0, edit!.start) + edit!.newText + text.slice(edit!.end);
    expect(applied).toContain("position = { 55 -5 }");
    expect(applied).toContain("size = { 40 40 }");
  });
  it("keeps excluded and unsaved-only define/format sources fresh through open, edit and close", async () => {
    const files: string[] = [];
    const opened = new Set<string>();
    const write = (root: string, relative: string, text: string) => {
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      files.push(file);
      return file;
    };
    const define = (value: number) => `NPolicy = { VALUE = ${value} }`;
    const formats = (color: string, override = false, transient = false) =>
      `textformatting = { format = { name = PolicyTag format = "color:{${color}}" override = ${override ? "yes" : "no"} } ${transient ? 'format = { name = PolicyTransient format = "italic" }' : ""} }`;
    write(depDir, "common/defines/00_policy_base.txt", define(10));
    write(depDir, "gui/00_policy_base.gui", formats("0,1,0"));
    const excludedDefine = write(modDir, "common/defines/aa_policy_excluded.txt", define(20));
    const excludedFormat = write(modDir, "gui/aa_policy_excluded.gui", formats("1,0,0", true, true));
    const newDefine = path.join(modDir, "common/defines/zz_policy_unsaved.txt");
    const newFormat = path.join(modDir, "gui/zz_policy_unsaved.gui");
    const defineProbe = path.join(modDir, "events/policy_engine_probe.txt");
    const locProbe = path.join(modDir, "localization/english/policy_engine_probe_l_english.yml");
    const defineText = "add = define:NPolicy|VALUE";
    const locText = 'l_english:\n policy_engine_probe:0 "#PolicyTag #PolicyTransient"';
    const open = async (file: string, languageId: string, text: string) => {
      const uri = toUri(file);
      opened.add(uri);
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text },
      });
    };
    const close = async (file: string) => {
      const uri = toUri(file);
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      opened.delete(uri);
    };
    const change = (file: string, version: number, text: string) =>
      conn.sendNotification("textDocument/didChange", {
        textDocument: { uri: toUri(file), version },
        contentChanges: [{ text }],
      });
    const definitionValue = async () => {
      const result = await conn.sendRequest("textDocument/hover", {
        textDocument: { uri: toUri(defineProbe) },
        position: { line: 0, character: defineText.indexOf("VALUE") + 2 },
      });
      return JSON.stringify(result);
    };
    const tagColor = async () =>
      JSON.stringify(
        await conn.sendRequest("textDocument/hover", {
          textDocument: { uri: toUri(locProbe) },
          position: { line: 1, character: locText.split("\n")[1].indexOf("#PolicyTag") + 2 },
        })
      );
    const tags = async () => {
      const result = await conn.sendRequest<CompletionList>("textDocument/completion", {
        textDocument: { uri: toUri(locProbe) },
        position: {
          line: 1,
          character: locText.split("\n")[1].indexOf("#PolicyTransient") + "#Policy".length,
        },
      });
      return result.items.map((item) => item.label);
    };
    const configure = async (indexExclude: string[]) => {
      const start = statuses.length;
      await conn.sendNotification(configChangedNotification, {
        gameId: "ck3",
        gamePath: null,
        logsPath: null,
        modPath: modDir,
        parentPaths: [parentDir, depDir],
        workspaceMods: [parentDir],
        locLanguage: "english",
        scopeInlayHints: false,
        diagnosticsIgnore: [],
        diagnosticsIgnorePatterns: [],
        diagnosticsVanilla: false,
        indexExclude,
      });
      await waitForIndexBuild(start);
    };
    try {
      await configure(["**/aa_policy_excluded.*"]);
      await open(defineProbe, "paradox", defineText);
      await open(locProbe, "paradox-loc", locText);
      expect(await definitionValue()).toContain("= 10");
      expect(await tagColor()).toContain("rgb(0, 255, 0)");
      expect(await tags()).not.toContain("PolicyTransient");
      await open(excludedDefine, "paradox", define(21));
      await open(excludedFormat, "paradox-gui", formats("1,0,0", true, true));
      expect(await definitionValue()).toContain("= 21");
      const constants = await conn.sendRequest<CompletionList>("textDocument/completion", {
        textDocument: { uri: toUri(defineProbe) },
        position: { line: 0, character: defineText.indexOf("VALUE") },
      });
      expect(constants.items.map((item) => item.label)).toContain("VALUE");
      expect(await tagColor()).toContain("rgb(255, 0, 0)");
      expect(await tags()).toContain("PolicyTransient");
      await change(excludedDefine, 2, define(22));
      await change(excludedFormat, 2, formats("0,0,1", true, true));
      expect(await definitionValue()).toContain("= 22");
      expect(await tagColor()).toContain("rgb(0, 0, 255)");
      await open(newDefine, "paradox", define(30));
      await open(newFormat, "paradox-gui", formats("1,1,1", true));
      expect(await definitionValue()).toContain("= 30");
      expect(await tagColor()).toContain("rgb(255, 255, 255)");
      await change(newDefine, 2, define(31));
      await change(newFormat, 2, formats("0,0,0", true));
      expect(await definitionValue()).toContain("= 31");
      expect(await tagColor()).toContain("rgb(0, 0, 0)");
      await close(newDefine);
      await close(newFormat);
      expect(await definitionValue()).toContain("= 22");
      expect(await tagColor()).toContain("rgb(0, 0, 255)");
      await change(excludedFormat, 3, 'window = { name = "policy_plain" }');
      expect(await tags()).not.toContain("PolicyTransient");
      expect(await tagColor()).toContain("rgb(0, 255, 0)");
      await close(excludedDefine);
      await close(excludedFormat);
      expect(await definitionValue()).toContain("= 10");
      const includedDefine = write(modDir, "common/defines/bb_policy_disk.txt", define(40));
      const includedFormat = write(modDir, "gui/bb_policy_disk.gui", formats("1,0,0", true));
      await open(includedDefine, "paradox", define(41));
      await open(includedFormat, "paradox-gui", formats("0,0,1", true));
      expect(await definitionValue()).toContain("= 41");
      expect(await tagColor()).toContain("rgb(0, 0, 255)");
      await close(includedDefine);
      await close(includedFormat);
      expect(await definitionValue()).toContain("= 40");
      expect(await tagColor()).toContain("rgb(255, 0, 0)");
      const normalGui = path.join(modDir, "gui/policy_plain.gui");
      const harvests = logMessages.filter((message) => message.includes("harvested defines:")).length;
      await open(normalGui, "paradox-gui", 'window = { name = "policy_plain" }');
      await conn.sendRequest("workspace/symbol", { query: "policy_plain" });
      expect(logMessages.filter((message) => message.includes("harvested defines:")).length).toBe(harvests);
      await close(normalGui);
    } finally {
      for (const uri of opened)
        await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      for (const file of files) fs.rmSync(file, { force: true });
      await configure([]);
    }
  });

  it("serves excluded resource files on demand through bundled LSP features", async () => {
    const file = path.join(modDir, "gfx/particles/policy_wire.particle2");
    const uri = toUri(file);
    const target = path.join(modDir, "gfx/policy_wire.dds");
    const text = 'node = {\n max_particles = 5\n texture_file = "gfx/policy_wire.dds"\n}\n';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "disk_only = {}\n");
    fs.writeFileSync(target, "");
    const configure = async (indexExclude: string[]) => {
      const start = statuses.length;
      await conn.sendNotification(configChangedNotification, {
        gameId: "ck3",
        gamePath: null,
        logsPath: null,
        modPath: modDir,
        parentPaths: [parentDir, depDir],
        workspaceMods: [parentDir],
        locLanguage: "english",
        scopeInlayHints: false,
        diagnosticsIgnore: [],
        diagnosticsIgnorePatterns: [],
        diagnosticsVanilla: false,
        indexExclude,
      });
      await waitForIndexBuild(start);
    };
    try {
      await configure(["gfx/particles/policy_wire.particle2"]);
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId: "paradox-resource", version: 1, text },
      });
      const completion = await conn.sendRequest<CompletionList>("textDocument/completion", {
        textDocument: { uri },
        position: { line: 1, character: 3 },
      });
      expect(completion.items.map((item) => item.label)).toContain("max_particles");
      expect(completion.items.map((item) => item.label)).not.toContain("add_gold");
      const position = { line: 2, character: 23 };
      const definition = await conn.sendRequest<Location[]>("textDocument/definition", {
        textDocument: { uri },
        position,
      });
      expect(definition.map((location) => location.uri)).toEqual([URI.file(target).toString()]);
      const links = await conn.sendRequest<Array<{ target: string }>>("textDocument/documentLink", {
        textDocument: { uri },
      });
      expect(links.map((link) => link.target)).toEqual([URI.file(target).toString()]);
      const symbols = await conn.sendRequest<Array<{ name: string }>>("textDocument/documentSymbol", {
        textDocument: { uri },
      });
      expect(symbols.map((symbol) => symbol.name)).toEqual(["node"]);
      expect(await conn.sendRequest("textDocument/foldingRange", { textDocument: { uri } })).not.toEqual([]);
      expect(await conn.sendRequest("workspace/symbol", { query: "disk_only" })).toEqual([]);
      expect(await conn.sendRequest("workspace/symbol", { query: "policy_wire" })).toEqual([]);
      await conn.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: 'texture_file = "gfx/policy_wi"' }],
      });
      const paths = await conn.sendRequest<CompletionList>("textDocument/completion", {
        textDocument: { uri },
        position: { line: 0, character: 28 },
      });
      expect(paths.items.find((item) => item.label === "policy_wire.dds")?.textEdit).toMatchObject({
        newText: "policy_wire.dds",
      });
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      fs.rmSync(file, { force: true });
      fs.rmSync(target, { force: true });
      await configure([]);
    }
  });

  it("opens mixed shaders with links, outlines and folds without Jomini diagnostics or formatting", async () => {
    const file = path.join(modDir, "gfx/FX/policy_wire.shader");
    const include = path.join(modDir, "gfx/FX/policy_wire.fxh");
    const uri = toUri(file);
    fs.mkdirSync(path.dirname(include), { recursive: true });
    fs.writeFileSync(include, "float4 helper() { return 0; }\n");
    const text =
      'Includes = { "policy_wire.fxh" }\nPixelShader = {\n Code [[\n float4 Main(float2 uv) {\n // } Fake {\n return float4(uv, 0, 1);\n }\n ]]\n}\nEffect Standard {\n PixelShader = "Main"\n}\n/* Effect Fake { } */';
    try {
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri, languageId: "paradox-shader", version: 1, text },
      });
      const symbols = await conn.sendRequest<Array<{ name: string }>>("textDocument/documentSymbol", {
        textDocument: { uri },
      });
      expect(symbols.map((symbol) => symbol.name)).toEqual(["Includes", "PixelShader", "Main", "Standard"]);
      expect(diagnosticsByUri.get(uri) ?? []).toEqual([]);
      const folds = await conn.sendRequest<unknown[]>("textDocument/foldingRange", { textDocument: { uri } });
      expect(folds.length).toBeGreaterThan(1);
      expect(
        await conn.sendRequest("textDocument/formatting", {
          textDocument: { uri },
          options: { tabSize: 2, insertSpaces: true },
        })
      ).toEqual([]);
      const links = await conn.sendRequest<Array<{ target: string }>>("textDocument/documentLink", {
        textDocument: { uri },
      });
      expect(links.map((link) => link.target)).toEqual([URI.file(include).toString()]);
      const definition = await conn.sendRequest<Location[]>("textDocument/definition", {
        textDocument: { uri },
        position: { line: 0, character: 20 },
      });
      expect(definition.map((location) => location.uri)).toEqual([URI.file(include).toString()]);
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      fs.rmSync(include, { force: true });
    }
  });

  it("returns honest empty resource and shader features for an unsupported GameProfile", async () => {
    const shader = toUri(path.join(modDir, "gfx/FX/policy_unsupported.shader"));
    const resource = toUri(path.join(modDir, "gfx/particles/policy_unsupported.particle2"));
    const configure = async (gameId: string) => {
      const start = statuses.length;
      await conn.sendNotification(configChangedNotification, {
        gameId,
        gamePath: null,
        logsPath: null,
        modPath: modDir,
        parentPaths: [parentDir, depDir],
        workspaceMods: [parentDir],
        locLanguage: "english",
        scopeInlayHints: false,
        diagnosticsIgnore: [],
        diagnosticsIgnorePatterns: [],
        diagnosticsVanilla: false,
      });
      await waitForIndexBuild(start);
    };
    try {
      await configure("vic3");
      for (const [uri, languageId, text] of [
        [shader, "paradox-shader", 'Effect Standard {\n file = "gfx/policy_wire.dds"\n}'],
        [resource, "paradox-resource", "node = {\n max_particles = 5\n}\n"],
      ]) {
        await conn.sendNotification("textDocument/didOpen", {
          textDocument: { uri, languageId, version: 1, text },
        });
        const completion = await conn.sendRequest<CompletionList>("textDocument/completion", {
          textDocument: { uri },
          position: { line: 1, character: 3 },
        });
        expect(completion.items).toEqual([]);
        for (const method of [
          "textDocument/documentSymbol",
          "textDocument/foldingRange",
          "textDocument/documentLink",
        ]) {
          expect(await conn.sendRequest(method, { textDocument: { uri } })).toEqual([]);
        }
        expect(
          await conn.sendRequest("textDocument/definition", {
            textDocument: { uri },
            position: { line: 0, character: 2 },
          })
        ).toEqual([]);
        expect(
          await conn.sendRequest("textDocument/formatting", {
            textDocument: { uri },
            options: { tabSize: 2, insertSpaces: true },
          })
        ).toEqual([]);
      }
    } finally {
      for (const uri of [shader, resource])
        await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      await configure("ck3");
    }
  });

  it("keeps excluded open buffers transient, reports coverage and refreshes configuration", async () => {
    const file = path.join(modDir, "common/scripted_effects/policy_excluded.txt");
    const uri = toUri(file);
    fs.writeFileSync(file, "policy_disk_effect = {}\n");
    const baseSettings = {
      gamePath: null,
      logsPath: null,
      modPath: modDir,
      parentPaths: [parentDir, depDir],
      workspaceMods: [parentDir],
      locLanguage: "english",
      scopeInlayHints: false,
      diagnosticsIgnore: [],
      diagnosticsIgnorePatterns: [],
      diagnosticsVanilla: false,
    };
    const symbols = (query: string) =>
      conn.sendRequest<Array<{ name: string }>>("workspace/symbol", { query });
    const configure = async (extra: object) => {
      const start = statuses.length;
      await conn.sendNotification(configChangedNotification, { ...baseSettings, ...extra });
      await waitForIndexBuild(start);
    };
    let restored = false;
    try {
      await configure({ indexExclude: ["**/policy_excluded.txt"] });
      expect(statuses.at(-1)?.indexCoverage).toBe("limited");
      expect(statuses.at(-1)?.indexCoverageMessage).toContain("References and workspace symbols");
      expect(logMessages.some((message) => message.includes("Limited workspace index"))).toBe(true);
      expect(await symbols("policy_disk_effect")).toEqual([]);
      await conn.sendNotification(modFileChangedNotification, { fsPath: file });
      expect(await symbols("policy_disk_effect")).toEqual([]);
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: "paradox",
          version: 1,
          text: "policy_buffer_effect = {\n policy_buffer_effect = yes\n}\nbroken = {",
        },
      });
      expect(
        (await symbols("policy_buffer_effect")).some((symbol) => symbol.name === "policy_buffer_effect")
      ).toBe(true);
      expect(await symbols("policy_disk_effect")).toEqual([]);
      await expect.poll(() => diagnosticsByUri.get(uri)?.length ?? 0).toBeGreaterThan(0);
      await expect(
        conn.sendRequest("textDocument/rename", {
          textDocument: { uri },
          position: { line: 0, character: 4 },
          newName: "new_effect",
        })
      ).rejects.toThrow("complete index");
      const refs = await conn.sendRequest<Location[]>("textDocument/references", {
        textDocument: { uri },
        position: { line: 0, character: 4 },
        context: { includeDeclaration: false },
      });
      expect(refs.some((ref) => ref.range.start.line === 1)).toBe(true);
      await conn.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: 2 },
        contentChanges: [{ text: "policy_changed_effect = {}\n" }],
      });
      expect(
        (await symbols("policy_changed_effect")).some((symbol) => symbol.name === "policy_changed_effect")
      ).toBe(true);
      expect(await symbols("policy_buffer_effect")).toEqual([]);
      await configure({ indexGroups: { script: false } });
      expect(
        (await symbols("policy_changed_effect")).some((symbol) => symbol.name === "policy_changed_effect")
      ).toBe(true);
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      expect(await symbols("policy_changed_effect")).toEqual([]);
      expect(await symbols("policy_disk_effect")).toEqual([]);
      await configure({});
      restored = true;
      expect(statuses.at(-1)?.indexCoverage).toBe("full");
      expect(
        (await symbols("policy_disk_effect")).some((symbol) => symbol.name === "policy_disk_effect")
      ).toBe(true);
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      fs.rmSync(file, { force: true });
      await conn.sendNotification(modFileChangedNotification, { fsPath: file });
      if (!restored) await configure({});
      await conn.sendRequest(indexStatsRequest);
    }
  });

  it("preserves read-only vanilla ownership and unsaved references for excluded open files", async () => {
    const vanillaDir = fs.mkdtempSync(path.join(process.cwd(), ".local/testing/index-vanilla-"));
    const file = path.join(vanillaDir, "common/scripted_effects/policy_vanilla.txt");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "policy_vanilla_disk = { my_smoke_effect = yes }\n");
    const uri = toUri(file);
    const restore = {
      gamePath: null,
      logsPath: null,
      modPath: modDir,
      parentPaths: [parentDir, depDir],
      workspaceMods: [parentDir],
      locLanguage: "english",
      scopeInlayHints: false,
      diagnosticsIgnore: [],
      diagnosticsIgnorePatterns: [],
      diagnosticsVanilla: false,
    };
    const configure = async (settings: object) => {
      const start = statuses.length;
      await conn.sendNotification(configChangedNotification, settings);
      await waitForIndexBuild(start);
    };
    try {
      await configure({ ...restore, gamePath: vanillaDir, indexExclude: ["**/policy_vanilla.txt"] });
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: "paradox",
          version: 1,
          text: "policy_vanilla_buffer = {\n policy_vanilla_buffer = yes\n}",
        },
      });
      const hover = await conn.sendRequest<Hover>("textDocument/hover", {
        textDocument: { uri },
        position: { line: 0, character: 4 },
      });
      expect(JSON.stringify(hover)).toContain("vanilla");
      const refs = await conn.sendRequest<Location[]>("textDocument/references", {
        textDocument: { uri },
        position: { line: 0, character: 4 },
        context: { includeDeclaration: false },
      });
      expect(
        refs.filter(
          (ref) => decodeURIComponent(ref.uri).toLowerCase() === decodeURIComponent(uri).toLowerCase()
        )
      ).toHaveLength(1);
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      expect(await conn.sendRequest("workspace/symbol", { query: "policy_vanilla_buffer" })).toEqual([]);
      expect(await conn.sendRequest("workspace/symbol", { query: "policy_vanilla_disk" })).toEqual([]);
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
      await configure(restore);
      fs.rmSync(vanillaDir, { recursive: true, force: true });
    }
  });
});

/**
 * The capability object (initializationOptions.client, PROTOCOL.md
 * §Initialization) over the same wire. It declares hover HTML WITHOUT any
 * command: a combination the deprecated `clientCommands: true` boolean above
 * cannot express, so this proves the capabilities are read and gated
 * independently rather than as one "is this VSCode" switch.
 */
describe.skipIf(!hasServer)("LSP smoke: client capability object", () => {
  let child: ChildProcess;
  let conn: MessageConnection;
  let modDir: string;
  let eventsUri: string;
  const statuses: StatusPayload[] = [];

  beforeAll(async () => {
    modDir = fs.mkdtempSync(path.join(os.tmpdir(), "ck3-smoke-caps-"));
    const fx = (rel: string, content: string) => {
      const full = path.join(modDir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
      return full;
    };
    fx("common/scripted_effects/smoke_effects.txt", EFFECTS_TXT);
    eventsUri = toUri(fx("events/smoke_events.txt", EVENTS_TXT));

    child = fork(SERVER, ["--node-ipc"], { stdio: ["ignore", "pipe", "pipe", "ipc"], silent: true });
    conn = createMessageConnection(new IPCMessageReader(child), new IPCMessageWriter(child));
    conn.onNotification(statusNotification, (p: StatusPayload) => {
      statuses.push(p);
    });
    conn.onNotification(() => undefined);
    conn.onRequest("window/workDoneProgress/create", () => null);
    conn.listen();

    await conn.sendRequest("initialize", {
      processId: process.pid,
      rootUri: toUri(modDir),
      workspaceFolders: [{ uri: toUri(modDir), name: "caps" }],
      capabilities: {
        workspace: { workspaceEdit: { documentChanges: true, resourceOperations: ["create"] } },
        textDocument: {
          completion: { completionItem: { documentationFormat: ["plaintext"] } },
          codeAction: { disabledSupport: true },
        },
      },
      initializationOptions: {
        storageDir: fs.mkdtempSync(path.join(os.tmpdir(), "ck3-smoke-caps-storage-")),
        wikidocsDir: WIKIDOCS,
        client: { hoverHtml: true, commands: [] },
        settings: {
          gamePath: null,
          logsPath: null,
          modPath: modDir,
          parentPaths: [],
          locLanguage: "english",
          scopeInlayHints: false,
          diagnosticsIgnore: [],
          diagnosticsIgnorePatterns: [],
          diagnosticsVanilla: false,
        },
      },
    });
    await conn.sendNotification("initialized", {});
    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri: eventsUri, languageId: "paradox", version: 1, text: EVENTS_TXT },
    });

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const latest = statuses[statuses.length - 1];
      if (latest && !latest.indexing && latest.definitions >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 30_000);

  afterAll(async () => {
    try {
      await conn.sendRequest("shutdown");
      void conn.sendNotification("exit");
    } catch {
      /* server may already be gone */
    }
    await new Promise((r) => setTimeout(r, 200));
    if (child && !child.killed) child.kill();
    fs.rmSync(modDir, { recursive: true, force: true });
  });

  it("hoverHtml without commands or fileLinks: spans stay, dead links and counts go", async () => {
    const hover = (await conn.sendRequest("textDocument/hover", {
      textDocument: { uri: eventsUri },
      position: { line: 6, character: 4 },
    })) as { contents: { value: string } } | null;
    expect(hover).not.toBeNull();
    const md = hover!.contents.value;
    expect(md).toContain("my_smoke_effect");
    expect(md).toContain("<span"); // client.hoverHtml
    expect(md).not.toContain("command:"); // client.commands is empty
    // A count nobody can click, and a link nobody can follow, both drop; the
    // provenance stays as a readable label.
    expect(md).not.toMatch(/reference/);
    expect(md).not.toContain("](file:");
    expect(md).toContain("smoke_effects.txt:2");
  });

  it("no snippetSupport declared: completion never ships `${`", async () => {
    const uri = toUri(path.join(modDir, "events", "caps_snippets.txt"));
    const text = "namespace = caps\n\ncaps.1 = {\n\ttype = character_event\n\timmediate = {\n\t\t\n\t}\n}\n";
    void conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox", version: 1, text },
    });
    const result = (await conn.sendRequest("textDocument/completion", {
      textDocument: { uri },
      position: { line: 5, character: 2 },
    })) as { items: Array<{ label: string; insertText?: string; insertTextFormat?: number }> };
    expect(result.items.find((i) => i.label === "my_smoke_effect")!.insertText).toBe("my_smoke_effect = ");
    const resolved = await conn.sendRequest<{ documentation: { kind: string; value: string } }>(
      "completionItem/resolve",
      result.items.find((i) => i.label === "my_smoke_effect")!
    );
    expect(resolved.documentation.kind).toBe("plaintext");
    expect(resolved.documentation.value).toContain("Insertion preview\n\nmy_smoke_effect = <value>");
    expect(resolved.documentation.value).toContain("Gives gold");
    expect(resolved.documentation.value).not.toMatch(/```|\*\*/);
    for (const item of result.items) {
      expect(item.insertTextFormat, item.label).toBeUndefined();
      expect(item.insertText ?? "", item.label).not.toContain("${");
    }
  });

  it("plain-text editor capabilities do not change Markdown catalogue exports", async () => {
    const catalogue = await conn.sendRequest<SnippetCatalogueResult>(snippetCatalogueRequest, {});
    expect(catalogue.entries.length).toBeGreaterThan(0);
    expect(
      catalogue.entries.every((entry) =>
        entry.variants.every((variant) => variant.preview.startsWith("**Insertion preview**"))
      )
    ).toBe(true);
  });

  it("multiline GUI completion, hover and signature help retain later-line expression context over the wire", async () => {
    const uri = toUri(path.join(modDir, "gui", "multiline.gui"));
    const text = 'widget = { text = "[ObjectsEqual(\n Character.GetName,\n GetPlayer()\n)]" }';
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox-gui", version: 1, text },
    });
    try {
      const hover = await conn.sendRequest<Hover>("textDocument/hover", {
        textDocument: { uri },
        position: { line: 1, character: 14 },
      });
      expect((hover.contents as { value: string }).value).toContain("Character.GetName");
      expect(hover.range).toEqual({ start: { line: 1, character: 11 }, end: { line: 1, character: 18 } });
      const result = await conn.sendRequest<CompletionList>("textDocument/completion", {
        textDocument: { uri },
        position: { line: 1, character: 12 },
      });
      expect(result.items.find((item) => item.label === "GetName")?.textEdit).toMatchObject({
        range: { start: { line: 1, character: 11 }, end: { line: 1, character: 12 } },
        newText: "GetName",
      });
      const help = await conn.sendRequest<SignatureHelp>("textDocument/signatureHelp", {
        textDocument: { uri },
        position: { line: 2, character: 1 },
      });
      expect(help.signatures[0].label).toContain("ObjectsEqual(");
      expect(help.activeParameter).toBe(1);
    } finally {
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
  });

  it("bare localization actions use current buffers, per-mod defaults and versioned edits over the wire", async () => {
    const uri = toUri(path.join(modDir, "events", "adaptive_loc.txt"));
    const targetUri = toUri(path.join(modDir, "localization", "german", "adaptive_l_german.yml"));
    const configUri = toUri(path.join(modDir, ".px-toolkit", "localization.json"));
    const text =
      '\uFEFFl_german:\r\n # unsaved comment\r\n adaptive_decision_desc:8 "unsaved value" # keep\r\n unrelated:2 "keep"\r\n';
    const target = TextDocument.create(targetUri, "paradox-localization", 12, text);
    const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } };
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "paradox",
        version: 1,
        text: "namespace = adaptive\nadaptive.1 = { title = adaptive_decision_title }\n",
      },
    });
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri: targetUri, languageId: target.languageId, version: target.version, text },
    });
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri: configUri,
        languageId: "json",
        version: 1,
        text: JSON.stringify({
          language: "german",
          newKeyFile: "localization/german/adaptive_l_german.yml",
          entryVersion: "preserve",
        }),
      },
    });
    const request = (key: string) =>
      conn.sendRequest<CodeAction[]>("textDocument/codeAction", {
        textDocument: { uri },
        range,
        context: {
          diagnostics: [
            { range, message: "Missing localization", code: "missing-required-loc", data: { key } },
          ],
        },
      });
    try {
      const [action] = await request("adaptive_decision_title");
      expect(action.command).toBeUndefined();
      expect(action.disabled).toBeUndefined();
      expect(action.edit!.documentChanges).toHaveLength(1);
      const change = action.edit!.documentChanges![0] as TextDocumentEdit;
      expect(change.textDocument).toEqual({ uri: targetUri, version: 12 });
      const updated = TextDocument.applyEdits(target, change.edits as TextEdit[]);
      expect(updated).toContain(' adaptive_decision_title:8 ""\r\n');
      expect(updated).toContain(' adaptive_decision_desc:8 "unsaved value" # keep\r\n');
      expect(updated).toContain(' unrelated:2 "keep"\r\n');
      expect(updated).toContain("# unsaved comment");
      expect(fs.existsSync(path.join(modDir, "localization", "german", "adaptive_l_german.yml"))).toBe(false);
      expect(await request("adaptive_decision_desc")).toEqual([]);

      await conn.sendNotification("textDocument/didChange", {
        textDocument: { uri: configUri, version: 2 },
        contentChanges: [{ text: "invalid defaults" }],
      });
      const [disabled] = await request("adaptive_decision_title");
      expect(disabled.disabled).toBeDefined();
      expect(disabled.edit).toBeUndefined();
    } finally {
      for (const closeUri of [uri, targetUri, configUri]) {
        await conn.sendNotification("textDocument/didClose", { textDocument: { uri: closeUri } });
      }
    }
  });

  it("textDocument/formatting honors the client's indentation options", async () => {
    const uri = "file:///formatting-options.txt";
    const text = "root = {\n    child = {\n        value = 1\n    }\n}\n";
    await conn.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "paradox", version: 1, text },
    });
    expect(
      await conn.sendRequest("textDocument/formatting", {
        textDocument: { uri },
        options: { insertSpaces: true, tabSize: 4 },
      })
    ).toEqual([]);
  });

  it("renames localization declarations over the wire and drops transient non-active-language loc keys on close", async () => {
    const key = "px_loc_rename_title";
    const renamed = "px_loc_renamed_title";
    const loc = path.join(modDir, "localization/english/px_rename_l_english.yml");
    const usage = path.join(modDir, "common/decisions/px_loc_rename.txt");
    const german = path.join(modDir, "localization/german/px_transient_l_german.yml");
    const locUri = toUri(loc);
    const germanUri = toUri(german);
    const localization = `l_english:\r\n ${key}:7 "Keep title" # keep\r\n`;
    const script = `px_loc_probe = {\r\n title = ${key}\r\n}\r\n`;
    const germanText = `l_german:\n px_german_only_transient_key:0 "Nur Deutsch"\n`;
    const files: string[] = [];
    const write = async (file: string, text: string) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "\uFEFF" + text);
      files.push(file);
      await conn.sendNotification("workspace/didChangeWatchedFiles", {
        changes: [{ uri: toUri(file), type: 1 }],
      });
    };
    try {
      await write(loc, localization);
      await write(usage, script);
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri: locUri, languageId: "paradox-loc", version: 4, text: localization },
      });
      const params = { textDocument: { uri: locUri }, position: { line: 1, character: 2 } };
      expect(await conn.sendRequest("textDocument/prepareRename", params)).toEqual({
        start: { line: 1, character: 1 },
        end: { line: 1, character: 1 + key.length },
      });
      const result = await conn.sendRequest<WorkspaceEdit>("textDocument/rename", {
        ...params,
        newName: renamed,
      });
      const edits = result.documentChanges as TextDocumentEdit[];
      expect(edits.map((e) => decodeURIComponent(e.textDocument.uri).toLowerCase()).sort()).toEqual(
        [locUri, toUri(usage)].map((u) => decodeURIComponent(u).toLowerCase()).sort()
      );
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: locUri } });

      // Non-active-language loc file: indexed while open, cleaned up completely on close.
      await write(german, germanText);
      await conn.sendNotification("textDocument/didOpen", {
        textDocument: { uri: germanUri, languageId: "paradox-loc", version: 1, text: germanText },
      });
      const whileOpen = await conn.sendRequest<{ name: string }[]>("workspace/symbol", {
        query: "px_german_only_transient_key",
      });
      expect(whileOpen.some((s) => s.name === "px_german_only_transient_key")).toBe(true);
      await conn.sendNotification("textDocument/didClose", { textDocument: { uri: germanUri } });
      const afterClose = await conn.sendRequest<{ name: string }[]>("workspace/symbol", {
        query: "px_german_only_transient_key",
      });
      expect(afterClose.some((s) => s.name === "px_german_only_transient_key")).toBe(false);
    } finally {
      for (const file of files) {
        fs.rmSync(file, { force: true });
        await conn.sendNotification("workspace/didChangeWatchedFiles", {
          changes: [{ uri: toUri(file), type: 3 }],
        });
      }
    }
  });
});
