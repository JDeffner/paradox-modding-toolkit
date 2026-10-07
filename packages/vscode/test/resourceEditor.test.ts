import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import { URI } from "vscode-uri";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { PxConfig } from "../src/config";
import type * as vscode from "vscode";
import { inspectResource, PreviewRevision } from "../src/resourceInspection";
import { devPath } from "../../../scripts/devPaths";

const host = vi.hoisted(() => ({
  messages: [] as Record<string, unknown>[],
  receive: undefined as ((message: unknown) => Promise<void>) | undefined,
  change: undefined as ((event: { document: unknown }) => void) | undefined,
  dispose: undefined as (() => void) | undefined,
  document: undefined as unknown,
  textDocuments: [] as unknown[],
  open: vi.fn(async () => host.document),
  watched: [] as { dispose: ReturnType<typeof vi.fn> }[],
  create: vi.fn(),
  error: vi.fn(),
  command: vi.fn(),
  show: vi.fn(),
  optionUpdates: 0,
  recreateOnOptions: false,
  restarted: undefined as Promise<void> | undefined,
}));
vi.mock("vscode", () => ({
  Uri: { file: (file: string) => URI.file(file) },
  ViewColumn: { Active: 1 },
  Range: class {
    constructor(..._values: unknown[]) {}
  },
  RelativePattern: class {
    constructor(..._values: unknown[]) {}
  },
  commands: { executeCommand: host.command },
  window: { createWebviewPanel: host.create, showErrorMessage: host.error, showTextDocument: host.show },
  workspace: {
    openTextDocument: host.open,
    get textDocuments() {
      return host.textDocuments;
    },
    onDidCloseTextDocument: () => ({ dispose: vi.fn() }),
    onDidChangeTextDocument: (handler: typeof host.change) => {
      host.change = handler;
      return { dispose: vi.fn() };
    },
    createFileSystemWatcher: () => {
      const watcher = {
        dispose: vi.fn(),
        onDidChange: () => ({ dispose: vi.fn() }),
        onDidCreate: () => ({ dispose: vi.fn() }),
        onDidDelete: () => ({ dispose: vi.fn() }),
      };
      host.watched.push(watcher);
      return watcher;
    },
  },
}));
vi.mock("../src/webviews/resourcePreview/html", () => ({
  resourcePreviewHtml: () => "<html>Resource Inspection</html>",
}));
vi.mock("../src/webviews/devReload", () => ({
  webviewSource: () => ({ root: URI.file("bundle") }),
  bundleUri: () => "bundle.js",
  watchBundle: () => ({ dispose: vi.fn() }),
}));
vi.mock("../src/webviews/guiEditor/textureCache", () => ({
  THUMBNAIL_MAX_DIM: 256,
  GuiTextureCache: class {
    cacheDir = "cache";
    invalidateFile() {}
    async resolveFileAsync(file: string) {
      return file;
    }
  },
}));
vi.mock("../src/webviews/guiEditor/decodePool", () => ({ decodePoolAvailable: () => false }));
import { checkedResource, createResourceTools } from "../src/resourceEditor";

const scratch = path.resolve(".local/testing/resource-editor");
await fs.mkdir(scratch, { recursive: true });
const root = await fs.mkdtemp(path.join(scratch, "suite-"));
const mod = path.join(root, "mod"),
  game = path.join(root, "game");
const source = path.join(mod, "fonts/fonts.font");
await fs.mkdir(path.dirname(source), { recursive: true });
await fs.mkdir(game, { recursive: true });
await fs.writeFile(source, 'fontfiles = { name = "Disk" }');
const config = () =>
  ({
    gameId: "ck3",
    modPath: mod,
    gamePath: game,
    parentPaths: [],
    workspaceMods: [],
  }) as unknown as PxConfig;
const context = () =>
  ({ subscriptions: [], globalStorageUri: URI.file(root) }) as unknown as vscode.ExtensionContext;
function setSource(text: string, file = source) {
  const document = TextDocument.create(URI.file(file).toString(), "paradox-resource", 1, text);
  Object.defineProperty(document, "uri", { value: URI.file(file) });
  host.document = Object.assign(document, { isDirty: true });
  return document;
}
function latest() {
  return host.messages.filter((message) => message.type === "inspection").at(-1)!;
}
beforeEach(() => {
  host.messages = [];
  host.watched = [];
  host.receive = undefined;
  host.change = undefined;
  host.dispose = undefined;
  host.textDocuments = [];
  host.open.mockClear();
  host.error.mockReset();
  host.command.mockReset();
  host.show.mockReset();
  host.create.mockReset();
  host.optionUpdates = 0;
  host.recreateOnOptions = false;
  host.restarted = undefined;
  host.create.mockImplementation(() => {
    let options = {},
      html = "";
    return {
      webview: {
        cspSource: "local",
        get options() {
          return options;
        },
        set options(value: unknown) {
          options = value as Record<string, unknown>;
          host.optionUpdates++;
          if (html && host.recreateOnOptions) {
            host.recreateOnOptions = false;
            host.restarted = host.receive!({ type: "ready" });
          }
        },
        get html() {
          return html;
        },
        set html(value: string) {
          html = value;
        },
        asWebviewUri: (uri: URI) => uri,
        postMessage: async (message: Record<string, unknown>) => {
          host.messages.push(message);
          return true;
        },
        onDidReceiveMessage: (handler: typeof host.receive) => {
          host.receive = handler;
          return { dispose: vi.fn() };
        },
      },
      onDidDispose: (handler: () => void) => {
        host.dispose = handler;
      },
      dispose: () => host.dispose?.(),
    };
  });
});
afterAll(async () => {
  host.dispose?.();
  await fs.rm(root, { recursive: true, force: true });
});

describe("resource inspection source model", () => {
  it("shows font groups/languages, preserves unknown fields, and finds list references", () => {
    const result = inspectResource(
      'fontfiles = { name = "Specimen" custom = 5.25 group = { languages = { "l_english" "l_german" } files = { "fonts/a.ttf" "fonts/b.otf" } } }',
      false
    );
    expect(result.references.map((reference) => reference.value)).toEqual(["fonts/a.ttf", "fonts/b.otf"]);
    expect(result.properties).toContainEqual(
      expect.objectContaining({ name: "fontfiles / group / languages", value: "l_english l_german" })
    );
    expect(result.properties).toContainEqual(
      expect.objectContaining({ name: "fontfiles / custom", value: "5.25" })
    );
  });
  it("uses lexical shader declarations and does not claim commented effects or mathematical members as resources", () => {
    const result = inspectResource(
      'Includes = { "common.fxh" }\n// Effect Hidden {}\nEffect Visible { PixelShader = "Main" }\nfloat x = input.Position / 2.0; /* gfx/hidden.dds */',
      true
    );
    expect(result.properties).toContainEqual(expect.objectContaining({ name: "Effect", value: "Visible" }));
    expect(result.references.map((reference) => reference.value)).toEqual(["common.fxh"]);
    expect(result.warnings[0]).toContain("does not compile or render");
  });
  it("invalidates stale responses after refresh and disposal", () => {
    const revision = new PreviewRevision(),
      first = revision.next(),
      second = revision.next();
    expect(revision.current(first)).toBe(false);
    expect(revision.current(second)).toBe(true);
    revision.dispose();
    expect(revision.current(second)).toBe(false);
  });
  it("retains the reference field when both groups use the same member name", () => {
    const result = inspectResource(
      "portrait_modifier = { animations = shared animations_props = shared }",
      false,
      ["animations", "animations_props"]
    );
    expect(result.references).toEqual([
      { value: "shared", line: 0, kind: "animation", field: "animations" },
      { value: "shared", line: 0, kind: "animation", field: "animations_props" },
    ]);
  });
});

describe("resource inspector host", () => {
  it("keeps rendered resource actions valid without restarting the frontend when inspection completes", async () => {
    const folder = path.join(mod, "gfx/portraits/portrait_modifiers");
    await fs.mkdir(folder, { recursive: true });
    const candidate = path.join(folder, "options_lifecycle.txt");
    await fs.writeFile(candidate, "animations = {\n fat_additive = {}\n}");
    const pack = path.join(mod, "gfx/portraits/portrait_animations/options.modifierpack");
    await fs.mkdir(path.dirname(pack), { recursive: true });
    await fs.writeFile(pack, "");
    setSource("portrait_modifier = { animations = fat_additive }", pack);
    host.recreateOnOptions = true;
    try {
      await createResourceTools(context(), config).open(URI.file(pack) as unknown as vscode.Uri);
      await host.receive!({ type: "ready" });
      const message = latest();
      await host.receive!({ type: "open", revision: message.revision, id: "r0" });
      expect(host.show).toHaveBeenCalledTimes(1);
      expect((host.show.mock.calls[0][0] as URI).fsPath).toBe(URI.file(await fs.realpath(candidate)).fsPath);
      expect(host.optionUpdates).toBe(1);
      expect(host.restarted).toBeUndefined();
      await host.receive!({ type: "refresh" });
      expect(host.optionUpdates).toBe(1);
      expect(host.open).toHaveBeenCalledTimes(1);
    } finally {
      host.dispose!();
      await host.restarted;
      await fs.unlink(candidate);
    }
  });
  it("reads unsaved source, resolves a font specimen, shows missing refs and accepts only known IDs", async () => {
    await fs.writeFile(path.join(mod, "fonts/current.ttf"), "test");
    setSource(
      'fontfiles = { name = "Unsaved" group = { files = { "fonts/current.ttf" "fonts/missing.otf" } } }'
    );
    await createResourceTools(context(), config).open(URI.file(source) as unknown as vscode.Uri);
    await host.receive!({ type: "ready" });
    const message = latest();
    expect(message.dirty).toBe(true);
    expect(message.properties).toContainEqual(expect.objectContaining({ value: "Unsaved" }));
    expect(message.resources).toEqual([
      expect.objectContaining({ id: "r0", preview: "media" }),
      expect.objectContaining({ preview: "missing" }),
    ]);
    await host.receive!({ type: "open", revision: message.revision, id: "arbitrary/path" });
    expect(host.command).not.toHaveBeenCalled();
    await host.receive!({ type: "open", revision: message.revision, id: "r0" });
    expect(host.command.mock.calls[0][0]).toBe("px.openMediaPreview");
    host.dispose!();
    expect(host.watched.every((watcher) => watcher.dispose.mock.calls.length === 1)).toBe(true);
  });
  it("refreshes the document and rejects old UI resource actions", async () => {
    setSource('fontfiles = { files = { "fonts/current.ttf" } }');
    await createResourceTools(context(), config).open(URI.file(source) as unknown as vscode.Uri);
    await host.receive!({ type: "ready" });
    const old = latest();
    await host.receive!({ type: "refresh" });
    expect(latest().revision).not.toBe(old.revision);
    await host.receive!({ type: "open", revision: old.revision, id: "r0" });
    expect(host.command).not.toHaveBeenCalled();
    host.dispose!();
  });
  it("updates after unsaved edits and cancels a pending refresh on disposal", async () => {
    const document = setSource('fontfiles = { name = "Before" }');
    await createResourceTools(context(), config).open(URI.file(source) as unknown as vscode.Uri);
    await host.receive!({ type: "ready" });
    TextDocument.update(document, [{ text: 'fontfiles = { name = "After" }' }], 2);
    host.change!({ document });
    await vi.waitFor(() =>
      expect(latest().properties).toContainEqual(expect.objectContaining({ value: "After" }))
    );
    const count = host.messages.length;
    host.change!({ document });
    host.dispose!();
    await new Promise((resolve) => setTimeout(resolve, 230));
    expect(host.messages).toHaveLength(count);
  });
  it("merges skin texture overlays and shows at most 40 textures per page", async () => {
    const skin = path.join(mod, "norse.skin");
    await fs.writeFile(skin, 'folder = "gfx/interface/skins/norse"');
    const folder = "gfx/interface/skins/norse";
    await fs.mkdir(path.join(mod, folder), { recursive: true });
    await fs.mkdir(path.join(game, folder), { recursive: true });
    await fs.writeFile(path.join(mod, folder, "texture00.dds"), "mod");
    await Promise.all(
      Array.from({ length: 43 }, (_, i) =>
        fs.writeFile(path.join(game, folder, `texture${String(i).padStart(2, "0")}.dds`), "game")
      )
    );
    setSource('folder = "gfx/interface/skins/norse"', skin);
    await createResourceTools(context(), config).open(URI.file(skin) as unknown as vscode.Uri);
    await host.receive!({ type: "ready" });
    expect(
      (latest().resources as { preview: string }[]).filter((row) => row.preview === "texture")
    ).toHaveLength(40);
    expect(latest().more).toBe(true);
    await host.receive!({ type: "page", page: 1 });
    expect(
      (latest().resources as { preview: string }[]).filter((row) => row.preview === "texture")
    ).toHaveLength(3);
    expect(latest().more).toBe(false);
    host.dispose!();
  });
  it("gates unverified game profiles before opening a panel", async () => {
    setSource("name = example");
    await createResourceTools(context(), () => ({ ...config(), gameId: "vic3" })).open(
      URI.file(source) as unknown as vscode.Uri
    );
    expect(host.create).not.toHaveBeenCalled();
    expect(host.error.mock.calls[0][0]).toContain("not verified");
  });
  it("rejects resources outside canonical content roots", async () => {
    const outside = path.join(root, "outside.font");
    await fs.writeFile(outside, "outside");
    await expect(checkedResource(outside, [mod, game])).rejects.toThrow("outside the configured");
  });
  it("finds late animation declarations, keeps last-wins overlays and reads dirty candidates without opening other documents", async () => {
    const folder = "gfx/portraits/portrait_modifiers";
    await fs.mkdir(path.join(mod, folder), { recursive: true });
    await fs.mkdir(path.join(game, folder), { recursive: true });
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        fs.writeFile(path.join(mod, folder, `${String(i).padStart(2, "0")}_unused.txt`), `unused_${i} = {}`)
      )
    );
    await fs.writeFile(path.join(mod, folder, "00_first.txt"), "animations = { fat_additive = {} }\n");
    const candidate = path.join(mod, folder, "99_last.txt");
    await fs.writeFile(candidate, "disk_only = {}\n");
    await fs.writeFile(path.join(game, folder, "99_last.txt"), "animations = { fat_additive = {} }\n");
    const resource = path.join(mod, folder, "view.modifierpack");
    await fs.writeFile(resource, "");
    const sourceDocument = setSource("portrait_modifier = { animations = fat_additive }", resource);
    const dirty = Object.assign(
      TextDocument.create(
        URI.file(candidate).toString(),
        "paradox-ck3",
        1,
        "animations = {\n fat_additive = {}\n}"
      ),
      { isDirty: true }
    );
    Object.defineProperty(dirty, "uri", { value: URI.file(candidate) });
    host.textDocuments = [sourceDocument, dirty];
    await createResourceTools(context(), config).open(URI.file(resource) as unknown as vscode.Uri);
    await host.receive!({ type: "ready" });
    expect(latest().resources).toEqual([expect.objectContaining({ status: "Modifier definition", line: 1 })]);
    await host.receive!({ type: "open", revision: latest().revision, id: "r0" });
    expect((host.show.mock.calls.at(-1)![0] as URI).fsPath).toBe(
      URI.file(await fs.realpath(candidate)).fsPath
    );
    expect(host.open).toHaveBeenCalledTimes(1);
    TextDocument.update(dirty, [{ text: "other = {}" }], 2);
    host.change!({ document: dirty });
    await vi.waitFor(() => expect((latest().resources as { line: number }[])[0].line).toBe(0));
    await host.receive!({ type: "open", revision: latest().revision, id: "r0" });
    expect((host.show.mock.calls.at(-1)![0] as URI).fsPath).toBe(
      URI.file(await fs.realpath(path.join(mod, folder, "00_first.txt"))).fsPath
    );
    host.textDocuments = [sourceDocument];
    await fs.writeFile(candidate, "animations = {\n\n fat_additive = {}\n}");
    await host.receive!({ type: "refresh" });
    expect((latest().resources as { line: number }[])[0].line).toBe(2);
    expect(host.open).toHaveBeenCalledTimes(1);
    host.dispose!();
  });
  it("reports oversized animation sources instead of a false missing declaration", async () => {
    const folder = path.join(mod, "gfx/portraits/portrait_modifiers");
    await fs.mkdir(folder, { recursive: true });
    const oversized = path.join(folder, "oversized.txt");
    await fs.writeFile(oversized, " ".repeat(2 * 1024 * 1024 + 1));
    try {
      setSource("portrait_modifier = { animations = absent }");
      await createResourceTools(context(), config).open(URI.file(source) as unknown as vscode.Uri);
      await host.receive!({ type: "ready" });
      expect(host.messages.at(-1)).toMatchObject({
        type: "error",
        message: expect.stringContaining("Modifier source exceeds the 2 MiB inspection limit"),
      });
      expect(host.open).toHaveBeenCalledTimes(1);
      host.dispose!();
    } finally {
      await fs.unlink(oversized);
    }
  });
  it.skipIf(!devPath("gamePath", "ck3"))(
    "inspects real modifierpack references without opening candidate documents",
    async () => {
      const installedGame = devPath("gamePath", "ck3")!;
      const file = path.join(installedGame, "gfx/portraits/portrait_animations/animations.modifierpack");
      setSource(await fs.readFile(file, "utf8"), file);
      const installedConfig = () => ({ ...config(), modPath: null, gamePath: installedGame });
      await createResourceTools(context(), installedConfig).open(URI.file(file) as unknown as vscode.Uri);
      await host.receive!({ type: "ready" });
      const message = latest();
      expect(message).toBeDefined();
      for (const [value, relative] of [
        ["fat_additive", "gfx/portraits/portrait_modifiers/00_animation_expressions.txt"],
        ["artifact_axe_equipped_prop", "gfx/portraits/portrait_modifiers/00_animation_props.txt"],
      ]) {
        const row = (message.resources as { id: string; value: string; line: number; status: string }[]).find(
          (entry) => entry.value === value
        )!;
        expect(row.status).toBe("Modifier definition");
        expect(host.open).toHaveBeenCalledTimes(1);
        const target = path.join(installedGame, relative);
        expect((await fs.readFile(target, "utf8")).split("\n")[row.line].trim()).toMatch(
          new RegExp(`^${value}\\s*=\\s*\\{`)
        );
        await host.receive!({ type: "open", revision: message.revision, id: row.id });
        expect((host.show.mock.calls.at(-1)![0] as URI).fsPath).toBe(
          URI.file(await fs.realpath(target)).fsPath
        );
      }
      host.dispose!();
    }
  );
});
