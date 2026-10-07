import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { URI } from "vscode-uri";
import type * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import type { MeshPreviewScene, MeshSource } from "@px-lsp/protocol/meshPreview";
import { encodePng } from "@px-lsp/server/dds";
import type { PxConfig } from "../src/config";
import type { AppToHost, HostToApp } from "../src/webviews/meshPreview/messages";

const host = vi.hoisted(() => ({
  commands: new Map<string, (arg?: unknown) => Promise<void>>(),
  provider: undefined as vscode.CustomReadonlyEditorProvider | undefined,
  message: undefined as ((message: AppToHost) => void | Promise<void>) | undefined,
  disposePanel: undefined as (() => void) | undefined,
  documentChanged: undefined as ((event: { document: { uri: URI } }) => void) | undefined,
  watchers: [] as {
    change: (uri: URI) => void;
    create: (uri: URI) => void;
    remove: (uri: URI) => void;
    disposed: boolean;
    root: string;
  }[],
  posted: vi.fn(),
  executed: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  showDocument: vi.fn(),
  openDocument: vi.fn(),
  openExternal: vi.fn(),
  quickPick: vi.fn(),
  copyPath: vi.fn(),
  textDocuments: [] as { uri: URI; isDirty: boolean; save: ReturnType<typeof vi.fn> }[],
  openDialog: vi.fn(),
  saveDialog: vi.fn(),
  write: vi.fn(),
  decode: vi.fn(),
  invalidate: vi.fn(),
  registerEditor: vi.fn(),
  render: vi.fn(),
  panelCreated: vi.fn(),
  activeUri: undefined as URI | undefined,
  supported: true,
}));

function panel(): vscode.WebviewPanel {
  return {
    webview: {
      options: {},
      html: "",
      cspSource: "test-webview",
      asWebviewUri: (uri: URI) => uri.with({ scheme: "preview" }),
      postMessage: host.posted,
      onDidReceiveMessage: (listener: typeof host.message) => {
        host.message = listener;
        return { dispose() {} };
      },
    },
    onDidDispose: (listener: () => void) => {
      host.disposePanel = listener;
      return { dispose() {} };
    },
  } as unknown as vscode.WebviewPanel;
}

vi.mock("vscode", async () => {
  const { URI } = await import("vscode-uri");
  const disposable = { dispose() {} };
  class Position {
    constructor(
      public line: number,
      public character: number
    ) {}
  }
  return {
    Uri: URI,
    Position,
    Range: class {
      constructor(
        public start: Position,
        public end: Position
      ) {}
    },
    RelativePattern: class {
      constructor(
        public base: string,
        public pattern: string
      ) {}
    },
    CancellationTokenSource: class {
      token = { isCancellationRequested: false };
      cancel() {
        this.token.isCancellationRequested = true;
      }
      dispose() {}
    },
    ViewColumn: { Active: 1 },
    env: { openExternal: host.openExternal, clipboard: { writeText: host.copyPath } },
    commands: {
      registerCommand: (name: string, listener: (arg?: unknown) => Promise<void>) => {
        host.commands.set(name, listener);
        return disposable;
      },
      executeCommand: host.executed,
    },
    window: {
      get activeTextEditor() {
        return host.activeUri ? { document: { uri: host.activeUri } } : undefined;
      },
      registerCustomEditorProvider: (
        name: string,
        provider: vscode.CustomReadonlyEditorProvider,
        options: unknown
      ) => {
        host.provider = provider;
        host.registerEditor(name, options);
        return disposable;
      },
      createWebviewPanel: (...args: unknown[]) => {
        host.panelCreated(...args);
        return panel();
      },
      showOpenDialog: host.openDialog,
      showQuickPick: host.quickPick,
      showSaveDialog: host.saveDialog,
      showErrorMessage: host.error,
      showInformationMessage: host.info,
      showTextDocument: host.showDocument,
    },
    workspace: {
      get textDocuments() {
        return host.textDocuments;
      },
      onDidChangeConfiguration: () => disposable,
      onDidChangeTextDocument: (listener: typeof host.documentChanged) => {
        host.documentChanged = listener;
        return disposable;
      },
      createFileSystemWatcher: (pattern: { base: string }) => {
        const entry = {
          change: (_uri: URI) => {},
          create: (_uri: URI) => {},
          remove: (_uri: URI) => {},
          disposed: false,
          root: pattern.base,
        };
        host.watchers.push(entry);
        return {
          dispose: () => {
            entry.disposed = true;
          },
          onDidChange: (callback: (uri: URI) => void) => {
            entry.change = callback;
            return disposable;
          },
          onDidCreate: (callback: (uri: URI) => void) => {
            entry.create = callback;
            return disposable;
          },
          onDidDelete: (callback: (uri: URI) => void) => {
            entry.remove = callback;
            return disposable;
          },
        };
      },
      openTextDocument: host.openDocument,
      fs: { writeFile: host.write },
    },
  };
});
vi.mock("../src/commandTargets", () => ({
  targetUri: (arg?: unknown) => {
    if (arg === undefined) return host.activeUri;
    if (arg instanceof URI) return arg;
    if (!arg || typeof arg !== "object") return undefined;
    const target = arg as { uri?: unknown; pxLoc?: { file?: unknown } };
    if (typeof target.uri === "string") return URI.parse(target.uri);
    if (typeof target.pxLoc?.file === "string") return URI.file(target.pxLoc.file);
    return undefined;
  },
  containsPath: (root: string, file: string) => {
    const rel = path.relative(root, file);
    return !rel || (!rel.startsWith("..") && !path.isAbsolute(rel));
  },
  samePath: (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase(),
}));
vi.mock("../src/meta", () => ({ metaFor: () => ({ name: "Test game", meshPreview: host.supported }) }));
vi.mock("../src/webviews/devReload", () => ({
  webviewSource: () => ({ root: URI.file("/bundle"), watch: false }),
  bundleUri: () => "preview:/bundle/meshPreview.js",
  watchBundle: () => ({ dispose() {} }),
}));
vi.mock("../src/webviews/meshPreview/html", () => ({
  meshPreviewHtml: (...args: unknown[]) => {
    host.render(...args);
    return "mesh html";
  },
}));
vi.mock("../src/webviews/guiEditor/textureCache", () => ({
  GuiTextureCache: class {
    cacheDir = "/texture-cache";
    resolveFileAsync = host.decode;
    invalidateFile = host.invalidate;
  },
}));

import { registerMeshPreview } from "../src/meshEditor";

let root: string;
let asset: URI;
let cfg: PxConfig;
let client: LanguageClient | undefined;
let request: ReturnType<typeof vi.fn>;
let context: vscode.ExtensionContext;

function scene(name = "test"): MeshPreviewScene {
  const source: MeshSource = { uri: asset.toString(), line: 3, character: 2, name };
  return {
    name,
    mesh: { reference: "gfx/test.mesh", fsPath: path.join(root, "test.mesh"), origin: "mod" },
    source,
    scale: 1,
    parts: [
      {
        id: "part",
        name: "body",
        lod: 0,
        positions: [0, 0, 0],
        indices: [0],
        uvs: [],
        textures: [{ slot: "diffuse", reference: "diffuse.dds", fsPath: path.join(root, "diffuse.dds") }],
        warnings: [],
        source,
      },
    ],
    skeletons: [],
    locators: [],
    attachments: [],
    warnings: [],
    dependencies: [asset.toString(), URI.file(path.join(root, "test.mesh")).toString()],
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 15; i++) await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}
async function send(message: AppToHost): Promise<void> {
  const pending = host.message!(message);
  if (message.type === "savePng" || message.type === "openFile") await pending;
  await settle();
}
async function open(uri = asset): Promise<vscode.WebviewPanel> {
  const document = await host.provider!.openCustomDocument(
    uri as unknown as vscode.Uri,
    {} as never,
    {} as never
  );
  const view = panel();
  await host.provider!.resolveCustomEditor(document, view, {
    onCancellationRequested: () => ({ dispose() {} }),
  } as never);
  return view;
}
function messages(type: HostToApp["type"]): HostToApp[] {
  return host.posted.mock.calls
    .map(([message]) => message as HostToApp)
    .filter((message) => message.type === type);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  vi.clearAllMocks();
  host.commands.clear();
  host.watchers = [];
  host.activeUri = undefined;
  host.textDocuments = [];
  host.openExternal.mockResolvedValue(true);
  host.quickPick.mockReset();
  host.supported = true;
  await fs.mkdir(path.join(process.cwd(), ".local/testing"), { recursive: true });
  root = await fs.mkdtemp(path.join(process.cwd(), ".local/testing/mesh-host-"));
  asset = URI.file(path.join(root, "test.asset"));
  await fs.writeFile(asset.fsPath, "pdxmesh = {}");
  cfg = { gameId: "test", gamePath: null, modPath: root, parentPaths: [] } as unknown as PxConfig;
  context = { subscriptions: [], globalStorageUri: URI.file(root) } as unknown as vscode.ExtensionContext;
  request = vi
    .fn()
    .mockImplementation(async (method: string) =>
      method.endsWith("meshUsages") ? { sources: [] } : { scene: scene() }
    );
  client = { isRunning: () => true, sendRequest: request } as unknown as LanguageClient;
  host.posted.mockResolvedValue(true);
  host.decode.mockResolvedValue(path.join(root, "decoded.png"));
  host.openDocument.mockImplementation(async (uri: URI) => ({
    uri,
    validatePosition: (position: unknown) => position,
  }));
  registerMeshPreview(
    context,
    () => client,
    () => cfg
  );
});
afterEach(async () => {
  host.disposePanel?.();
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

it("registers a readonly mesh editor and opens binary files without text documents", async () => {
  const mesh = URI.file(path.join(root, "test.mesh"));
  await host.commands.get("px.openMeshPreview")!(mesh);
  expect(host.executed).toHaveBeenCalledWith("vscode.openWith", mesh, "px.meshPreview");
  expect(host.openDocument).not.toHaveBeenCalled();
  expect(host.registerEditor).toHaveBeenCalledWith(
    "px.meshPreview",
    expect.objectContaining({ supportsMultipleEditorsPerDocument: true })
  );
  await open(mesh);
  expect(request).not.toHaveBeenCalled();
});

function pickFile(uri: URI): void {
  host.quickPick.mockImplementationOnce((items: { uri: URI }[]) =>
    items.find((item) => item.uri.toString() === uri.toString())
  );
}
function pickAction(action: string): void {
  host.quickPick.mockImplementationOnce((items: { action: string }[]) =>
    items.find((item) => item.action === action)
  );
}

it("offers the resolved model separately from the original asset and deduplicates its source", async () => {
  await open();
  await send({ type: "ready" });
  const mesh = URI.file(scene().mesh.fsPath!);
  pickFile(mesh);
  pickAction("reveal");
  await send({ type: "openFile", side: "current" });
  const [files, options] = host.quickPick.mock.calls[0];
  expect(files).toHaveLength(2);
  expect(files).toEqual([
    expect.objectContaining({
      label: "test.asset",
      description: "Original file, Source",
      detail: asset.fsPath,
    }),
    expect.objectContaining({ label: "test.mesh", description: "Model (mod)", detail: mesh.fsPath }),
  ]);
  expect(options.title).toBe("Choose file to open or edit");
  const [actions, actionOptions] = host.quickPick.mock.calls[1];
  expect(actionOptions.title).toBe("test.mesh");
  expect(actions[0]).toMatchObject({
    label: "Reveal file for import",
    detail: expect.stringContaining("Import the matching model before its animation"),
  });
  expect(host.executed).toHaveBeenCalledWith("revealFileInOS", mesh);
  expect(host.openExternal).not.toHaveBeenCalled();
});

it("offers only the active animation alongside its matching model and asset", async () => {
  const anim = URI.file(path.join(root, "idle.anim"));
  const otherAnim = URI.file(path.join(root, "other.anim"));
  const loaded = scene();
  loaded.animations = [
    { id: "idle", kind: "animation", resource: { reference: "idle.anim", fsPath: anim.fsPath } },
    { id: "other", kind: "animation", resource: { reference: "other.anim", fsPath: otherAnim.fsPath } },
  ];
  loaded.animation = { id: "idle", fps: 30, frameCount: 1, tracks: [] };
  request.mockResolvedValue({ scene: loaded });
  await open(anim);
  await send({ type: "ready" });
  pickFile(anim);
  pickAction("copy");
  await send({ type: "openFile", side: "current" });
  const files = host.quickPick.mock.calls[0][0] as { detail: string; description: string }[];
  expect(files.map((file) => file.detail)).toEqual([
    anim.fsPath,
    URI.file(loaded.mesh.fsPath!).fsPath,
    asset.fsPath,
  ]);
  expect(files[0].description).toContain("Active animation");
  expect(files.some((file) => file.detail === otherAnim.fsPath)).toBe(false);
  expect(host.copyPath).toHaveBeenCalledExactlyOnceWith(anim.fsPath);
});

it("offers only the selected texture and puts its default app action first", async () => {
  const loaded = scene();
  loaded.parts[0].textures.push({
    slot: "normal",
    reference: "normal.dds",
    fsPath: path.join(root, "normal.dds"),
  });
  request.mockResolvedValue({ scene: loaded });
  await open();
  await send({ type: "ready" });
  const texture = URI.file(loaded.parts[0].textures[0].fsPath!);
  pickFile(texture);
  pickAction("external");
  await send({ type: "openFile", side: "current", partId: "part", slot: "diffuse" });
  expect(host.quickPick.mock.calls[0][0]).toHaveLength(3);
  expect(host.quickPick.mock.calls[0][0].map((file: { detail: string }) => file.detail)).not.toContain(
    path.join(root, "normal.dds")
  );
  expect(host.quickPick.mock.calls[1][0][0]).toMatchObject({
    label: "Open with system default app",
    detail: expect.stringContaining("Requires a default app associated"),
  });
  expect(host.openExternal).toHaveBeenCalledTimes(1);
  expect(host.openExternal.mock.calls[0][0].toString()).toBe(texture.toString());
});

it("offers a selected particle texture without requiring a mesh part", async () => {
  const loaded = scene();
  loaded.particles = {
    name: "effect",
    source: loaded.source!,
    maxParticles: 10,
    nodes: [],
    emitters: [],
    modifiers: [],
    warnings: [],
    textures: [{ slot: "texture:1", reference: "spark.dds", fsPath: path.join(root, "spark.dds") }],
  };
  request.mockResolvedValue({ scene: loaded });
  await open();
  await send({ type: "ready" });
  const texture = URI.file(loaded.particles.textures[0].fsPath!);
  pickFile(texture);
  pickAction("copy");
  await send({ type: "openFile", side: "current", slot: "texture:1" });
  expect(host.copyPath).toHaveBeenCalledExactlyOnceWith(texture.fsPath);
});

it.each(["asset", "particle2"])("edits .%s source through the existing dirty document", async (extension) => {
  const uri = URI.file(path.join(root, `source.${extension}`));
  const document = { uri, isDirty: true, save: vi.fn(), getText: () => "unsaved edits" };
  host.textDocuments = [document];
  host.openDocument.mockResolvedValueOnce(document);
  await open(uri);
  pickAction("edit");
  await send({ type: "openFile", side: "current" });
  expect(host.quickPick).toHaveBeenCalledTimes(1);
  const actions = host.quickPick.mock.calls[0][0];
  expect(actions[0].label).toBe("Edit source in VS Code");
  if (extension === "particle2")
    expect(actions[0].detail).toContain("in-game Particle Editor and its Open action");
  expect(host.openDocument).toHaveBeenCalledExactlyOnceWith(uri);
  expect(host.showDocument).toHaveBeenCalledExactlyOnceWith(document);
  expect(document.getText()).toBe("unsaved edits");
  expect(document.isDirty).toBe(true);
  expect(document.save).not.toHaveBeenCalled();
  expect(host.write).not.toHaveBeenCalled();
});

it("ignores caller paths and gives a saved-file notice for dirty external source opens", async () => {
  const document = { uri: asset, isDirty: true, save: vi.fn() };
  host.textDocuments = [document];
  await open();
  pickAction("external");
  await send({
    type: "openFile",
    side: "current",
    uri: "file:///forged.asset",
    path: "/forged.asset",
  } as AppToHost);
  expect(host.openExternal).toHaveBeenCalledExactlyOnceWith(asset);
  expect(host.info).toHaveBeenCalledWith(expect.stringContaining("saved file"));
  expect(document.save).not.toHaveBeenCalled();
  expect(host.write).not.toHaveBeenCalled();
});

it.each([false, new Error("Association unavailable")])(
  "reports failed default-app opens (%s)",
  async (result) => {
    if (result instanceof Error) host.openExternal.mockRejectedValueOnce(result);
    else host.openExternal.mockResolvedValueOnce(result);
    await open();
    pickAction("external");
    await send({ type: "openFile", side: "current" });
    expect(host.error).toHaveBeenCalledWith(
      expect.stringContaining("app that supports the .asset format"),
      "Reveal file"
    );
    if (result instanceof Error)
      expect(host.error).toHaveBeenCalledWith(expect.stringContaining(result.message), "Reveal file");
    expect(host.info).not.toHaveBeenCalled();
    expect(host.executed).not.toHaveBeenCalledWith("revealFileInOS", expect.anything());
  }
);

it.each([false, new Error("Association unavailable")])(
  "reveals the chosen model after failed opening (%s)",
  async (result) => {
    if (result instanceof Error) host.openExternal.mockRejectedValueOnce(result);
    else host.openExternal.mockResolvedValueOnce(result);
    host.error.mockResolvedValueOnce("Reveal file");
    await open();
    await send({ type: "ready" });
    const mesh = URI.file(scene().mesh.fsPath!);
    pickFile(mesh);
    pickAction("external");
    await send({ type: "openFile", side: "current" });
    expect(host.openExternal).toHaveBeenCalledTimes(1);
    const openedUri = host.openExternal.mock.calls[0][0] as URI;
    expect(openedUri.toString()).toBe(mesh.toString());
    expect(host.executed).toHaveBeenCalledWith("revealFileInOS", openedUri);
  }
);

it("opens only the fixed importer setup URL for binary files", async () => {
  const mesh = URI.file(path.join(root, "test.mesh"));
  await open(mesh);
  pickAction("setup");
  await send({ type: "openFile", side: "current" });
  expect(host.openExternal).toHaveBeenCalledExactlyOnceWith(
    URI.parse("https://github.com/ross-g/io_pdx_mesh#installation")
  );
});

it("stops on cancelled file or action pickers", async () => {
  await open();
  await send({ type: "ready" });
  await send({ type: "openFile", side: "current" });
  expect(host.quickPick).toHaveBeenCalledTimes(1);
  pickFile(asset);
  await send({ type: "openFile", side: "current" });
  expect(host.quickPick).toHaveBeenCalledTimes(3);
  expect(host.openDocument).not.toHaveBeenCalled();
  expect(host.openExternal).not.toHaveBeenCalled();
  expect(host.copyPath).not.toHaveBeenCalled();
});

it("rejects forged sides, texture selections, and non-local files", async () => {
  await open();
  await send({ type: "ready" });
  for (const message of [
    { type: "openFile", side: "forged" },
    { type: "openFile", side: "current", partId: "forged", slot: "diffuse" },
    { type: "openFile", side: "current", partId: "part", slot: "forged" },
    { type: "openFile", side: "current", partId: "part" },
  ])
    await send(message as AppToHost);
  expect(host.quickPick).not.toHaveBeenCalled();
  await open(URI.parse("https://example.invalid/model.mesh"));
  await send({ type: "openFile", side: "current" });
  expect(host.quickPick).not.toHaveBeenCalled();
  expect(host.openExternal).not.toHaveBeenCalled();
});

it.each(["file", "action"])(
  "copies the displayed texture when the preview refreshes during the %s picker",
  async (picker) => {
    await open();
    await send({ type: "ready" });
    const texture = URI.file(scene().parts[0].textures[0].fsPath!);
    const pending = deferred<unknown>();
    if (picker === "action") pickFile(texture);
    host.quickPick.mockReturnValueOnce(pending.promise);
    if (picker === "file") pickAction("copy");
    const received = host.message!({
      type: "openFile",
      side: "current",
      partId: "part",
      slot: "diffuse",
    });
    await settle();
    const displayedItems = host.quickPick.mock.calls.at(-1)![0] as {
      uri?: URI;
      action?: string;
    }[];
    const selected = displayedItems.find((item) =>
      picker === "file" ? item.uri?.toString() === texture.toString() : item.action === "copy"
    );
    expect(selected).toBeDefined();
    const changed = scene();
    changed.parts[0].textures[0].fsPath = path.join(root, "replacement.dds");
    request.mockResolvedValue({ scene: changed });
    await send({ type: "refresh" });
    pending.resolve(selected);
    await received;
    expect(host.quickPick).toHaveBeenCalledTimes(2);
    expect(host.copyPath).toHaveBeenCalledExactlyOnceWith(texture.fsPath);
    expect(host.openExternal).not.toHaveBeenCalled();
  }
);

it("opens asset panels, offers a picker, and gates unsupported game profiles", async () => {
  host.openDialog.mockResolvedValue([asset]);
  await host.commands.get("px.openMeshPreview")!();
  expect(host.panelCreated).toHaveBeenCalled();
  expect(host.openDocument).not.toHaveBeenCalled();
  host.supported = false;
  host.panelCreated.mockClear();
  await host.commands.get("px.openMeshPreview")!(asset);
  expect(host.panelCreated).not.toHaveBeenCalled();
  expect(host.info).toHaveBeenCalledWith(expect.stringContaining("not supported"));
});

it("opens animations and particles with the readonly editor and rejects unrelated explicit targets", async () => {
  for (const extension of ["anim", "particle2"]) {
    const uri = URI.file(path.join(root, `test.${extension}`));
    await host.commands.get("px.openMeshPreview")!({ uri: uri.toString() });
    expect(host.executed).toHaveBeenCalledWith(
      "vscode.openWith",
      URI.parse(uri.toString()),
      "px.meshPreview"
    );
  }
  host.executed.mockClear();
  host.activeUri = asset;
  for (const arg of [
    { uri: "https://example.com/test.mesh" },
    { uri: URI.file(path.join(root, "test.txt")).toString() },
    {},
  ]) {
    await host.commands.get("px.openMeshPreview")!(arg);
  }
  expect(host.executed).not.toHaveBeenCalled();
  expect(host.panelCreated).not.toHaveBeenCalled();
  expect(host.openDialog).not.toHaveBeenCalled();
});

it("keeps a named asset selection from hover and tree command targets", async () => {
  for (const arg of [
    { uri: asset.toString(), name: "body", animation: "idle" },
    { pxLoc: { file: asset.fsPath, line: 3 }, pxKey: "body" },
  ]) {
    await host.commands.get("px.openMeshPreview")!(arg);
    await send({ type: "ready" });
    expect(request.mock.calls.at(-1)![1]).toMatchObject({ uri: asset.toString(), name: "body" });
    if ("animation" in arg) expect(request.mock.calls.at(-1)![1]).toHaveProperty("animation", "idle");
    expect(host.panelCreated.mock.calls.at(-1)![1]).toBe("3D: test.asset");
    expect(messages("choices")).toHaveLength(0);
    host.disposePanel!();
  }
});

it("selects only an issued animation owner and forwards its exact model and clip", async () => {
  const anim = URI.file(path.join(root, "idle.anim"));
  const source = scene().source!;
  request.mockResolvedValueOnce({ choices: [{ name: "test", kind: "pdxmesh", source, animation: "idle" }] });
  await open(anim);
  await send({ type: "ready" });
  for (const message of [
    {
      type: "choose",
      name: "test",
      meshUri: URI.file(path.join(root, "other.asset")).toString(),
      animation: "idle",
    },
    { type: "choose", name: "test", meshUri: source.uri, animation: "other" },
    { type: "choose", name: "test", animation: "idle" },
  ] as const)
    await send(message);
  expect(request).toHaveBeenCalledTimes(1);
  await send({ type: "choose", name: "test", meshUri: source.uri, animation: "idle" });
  expect(request).toHaveBeenLastCalledWith(
    "paradox/meshPreview",
    { uri: anim.toString(), name: "test", meshUri: source.uri, animation: "idle" },
    expect.anything()
  );
});

it("uses a native model picker for unowned animations and rejects injected or nonlocal files", async () => {
  const anim = URI.file(path.join(root, "idle.anim"));
  const model = URI.file(path.join(root, "body.mesh"));
  request.mockResolvedValue({ error: "Choose a model", meshRequired: true, choices: [] });
  await open(anim);
  await send({ type: "ready" });
  expect(messages("error").at(-1)).toMatchObject({ meshRequired: true, message: "Choose a model" });
  host.openDialog.mockResolvedValueOnce([URI.parse("https://example.com/body.mesh")]);
  await send({ type: "chooseMesh" });
  expect(request).toHaveBeenCalledTimes(1);
  host.openDialog.mockResolvedValueOnce([model]);
  await send({ type: "chooseMesh" });
  expect(request).toHaveBeenLastCalledWith(
    "paradox/meshPreview",
    { uri: anim.toString(), meshUri: model.toString() },
    expect.anything()
  );
  expect(host.openDialog.mock.calls.at(-1)![0]).toMatchObject({
    filters: { "Paradox models": ["mesh", "asset"] },
  });
});

it("ignores a native model selection if the preview changed while its picker was open", async () => {
  const anim = URI.file(path.join(root, "idle.anim"));
  request.mockResolvedValue({ error: "Choose a model", meshRequired: true });
  await open(anim);
  await send({ type: "ready" });
  const picked = deferred<URI[]>();
  host.openDialog.mockReturnValueOnce(picked.promise);
  await send({ type: "chooseMesh" });
  await send({ type: "refresh" });
  picked.resolve([URI.file(path.join(root, "body.mesh"))]);
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls.at(-1)![1]).not.toHaveProperty("meshUri");
});

it("retains selected animation on dependency reload and requests the same vanilla clip", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const anim = URI.file(path.join(root, "idle.anim"));
  const loaded = scene();
  loaded.animations = [
    {
      id: "idle",
      kind: "animation",
      resource: { reference: "idle.anim", fsPath: anim.fsPath },
      source: { ...loaded.source!, name: "idle" },
    },
  ];
  loaded.animation = { id: "idle", fps: 30, frameCount: 1, tracks: [] };
  request.mockResolvedValue({ scene: loaded });
  await open();
  await send({ type: "ready" });
  await send({ type: "animation", id: "forged" });
  expect(request).toHaveBeenCalledTimes(1);
  await send({ type: "animation", id: "idle" });
  await send({ type: "compare", enabled: true });
  expect(request).toHaveBeenLastCalledWith(
    "paradox/meshPreview",
    { uri: asset.toString(), name: "test", animation: "idle", vanilla: true },
    expect.anything()
  );
  const watcher = host.watchers.find((entry) => !entry.disposed && entry.root === path.dirname(anim.fsPath))!;
  watcher.change(anim);
  await vi.advanceTimersByTimeAsync(150);
  await settle();
  expect(request.mock.calls.at(-2)![1]).toMatchObject({ animation: "idle" });
  await send({ type: "openSource", source: loaded.animations[0].source! });
  expect(host.openDocument).toHaveBeenCalled();
  await send({ type: "animation", id: undefined });
  expect(request.mock.calls.at(-2)![1]).not.toHaveProperty("animation");
});

it("keeps the mesh usable when an animation selection is removed", async () => {
  const loaded = scene();
  loaded.animations = [{ id: "idle", kind: "animation", resource: { reference: "idle.anim" } }];
  request.mockResolvedValue({ scene: loaded });
  await open();
  await send({ type: "ready" });
  await send({ type: "animation", id: "idle" });
  request.mockResolvedValue({ scene: scene() });
  await send({ type: "refresh" });
  expect(messages("scene").at(-1)).toMatchObject({
    scene: { warnings: [{ kind: "missing", message: expect.stringContaining("no longer available") }] },
  });
  expect(messages("error")).toHaveLength(0);
  await send({ type: "refresh" });
  expect(request.mock.calls.at(-1)![1]).not.toHaveProperty("animation");
});

it("hydrates particle textures and only opens issued texture slots and graph sources", async () => {
  const loaded = scene();
  const source = { ...loaded.source!, name: "particle effect" };
  loaded.parts = [];
  loaded.particles = {
    name: "effect",
    source,
    maxParticles: 10,
    nodes: [],
    emitters: [],
    modifiers: [],
    warnings: [],
    textures: [{ slot: "texture:1", reference: "spark.dds", fsPath: path.join(root, "spark.dds") }],
  };
  request.mockResolvedValue({ scene: loaded });
  await open(URI.file(path.join(root, "effect.particle2")));
  await send({ type: "ready" });
  expect(host.decode).toHaveBeenCalledWith(path.join(root, "spark.dds"), 2048);
  expect(messages("scene").at(-1)).toMatchObject({
    scene: { particles: { textures: [{ imageUri: expect.stringContaining("preview:") }] } },
  });
  host.executed.mockClear();
  await send({ type: "openTexture", particle: true, slot: "forged", side: "current" });
  await send({ type: "openTexture", particle: true, partId: "part", slot: "texture:1", side: "current" });
  expect(host.executed).not.toHaveBeenCalled();
  await send({ type: "openTexture", particle: true, slot: "texture:1", side: "current" });
  expect(host.executed).toHaveBeenCalledWith(
    "vscode.openWith",
    URI.file(path.join(root, "spark.dds")),
    "px.ddsPreview"
  );
  await send({ type: "openSource", source });
  expect(host.openDocument).toHaveBeenCalledWith(URI.parse(source.uri));
  await send({ type: "refresh" });
  expect(host.invalidate).toHaveBeenCalledWith(path.join(root, "spark.dds"));
});

it("loads only after ready, decodes textures, and refreshes with messages while retaining HTML", async () => {
  const view = await open();
  await send({ type: "ready" });
  expect(host.decode).toHaveBeenCalledWith(path.join(root, "diffuse.dds"), 2048);
  const loaded = messages("scene")[0];
  expect(loaded).toMatchObject({
    type: "scene",
    side: "current",
    scene: { parts: [{ textures: [{ imageUri: expect.stringContaining("preview:") }] }] },
  });
  await send({ type: "refresh" });
  expect(host.invalidate).toHaveBeenCalledWith(path.join(root, "diffuse.dds"));
  expect(messages("scene")).toHaveLength(2);
  expect(host.render).toHaveBeenCalledTimes(1);
  expect(view.webview.options.localResourceRoots).toHaveLength(2);
});

it("reports server startup and decoding failures honestly, and can recover on refresh", async () => {
  client = undefined;
  await open();
  await send({ type: "ready" });
  expect(messages("error")[0]).toMatchObject({
    side: "current",
    message: expect.stringContaining("not ready"),
  });
  client = { isRunning: () => true, sendRequest: request } as unknown as LanguageClient;
  host.decode.mockResolvedValue(null);
  await send({ type: "refresh" });
  expect(messages("scene")[0]).toMatchObject({
    scene: {
      parts: [
        {
          textures: [{ error: expect.stringContaining("could not be decoded") }],
          warnings: [{ kind: "unsupported" }],
        },
      ],
    },
  });
});

it("refreshes dirty asset documents and external file dependencies with a debounce", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const external = path.join(root, "game", "external.mesh");
  request.mockResolvedValue({ scene: { ...scene(), dependencies: [URI.file(external).toString()] } });
  await open();
  await send({ type: "ready" });
  host.documentChanged!({ document: { uri: asset } });
  host.documentChanged!({ document: { uri: asset } });
  await vi.advanceTimersByTimeAsync(150);
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  const watcher = host.watchers.find(
    (entry) => !entry.disposed && entry.root.toLowerCase() === path.dirname(external).toLowerCase()
  );
  expect(watcher).toBeDefined();
  watcher!.change(URI.file(external));
  await vi.advanceTimersByTimeAsync(150);
  await settle();
  expect(request).toHaveBeenCalledTimes(3);
});

it("recovers an asset preview when a failed mesh reload is followed by recreating its binary", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const mesh = URI.file(scene().mesh.fsPath!);
  await fs.writeFile(mesh.fsPath, "mesh bytes");
  await open();
  await send({ type: "ready" });
  const activeWatcher = () =>
    host.watchers.find(
      (entry) => !entry.disposed && entry.root.toLowerCase() === path.dirname(mesh.fsPath).toLowerCase()
    )!;
  request.mockResolvedValueOnce({ error: "Mesh file is missing during export" });
  await fs.unlink(mesh.fsPath);
  activeWatcher().remove(mesh);
  await vi.advanceTimersByTimeAsync(150);
  await settle();
  expect(messages("error")).toContainEqual({
    type: "error",
    side: "current",
    message: "Mesh file is missing during export",
  });
  expect(request).toHaveBeenCalledTimes(2);
  await send({ type: "openSource", source: scene().source! });
  expect(host.openDocument).not.toHaveBeenCalled();

  await fs.writeFile(mesh.fsPath, "re-exported mesh bytes");
  activeWatcher().create(mesh);
  await vi.advanceTimersByTimeAsync(150);
  await settle();
  expect(request).toHaveBeenCalledTimes(3);
  expect(messages("scene")).toHaveLength(2);
  expect(host.render).toHaveBeenCalledTimes(1);
});

it("waits for the current asset selection before loading an early vanilla comparison", async () => {
  const pending = deferred<{ scene: MeshPreviewScene }>();
  request.mockReturnValueOnce(pending.promise);
  await open();
  await send({ type: "ready" });
  await send({ type: "compare", enabled: true });
  expect(request).toHaveBeenCalledTimes(1);
  pending.resolve({ scene: scene() });
  await settle();
  expect(request).toHaveBeenLastCalledWith(
    "paradox/meshPreview",
    { uri: asset.toString(), name: "test", vanilla: true },
    expect.anything()
  );
  expect(messages("scene")).toHaveLength(2);
  expect(messages("error")).toHaveLength(0);
});

it("watches failed initial mesh candidates and refreshes after the first export", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const mesh = URI.file(path.join(root, "new-model", "first.mesh"));
  request.mockResolvedValueOnce({ error: "Mesh has not been exported", dependencies: [mesh.toString()] });
  await open();
  await send({ type: "ready" });
  expect(messages("scene")).toHaveLength(0);
  expect(messages("error")).toContainEqual({
    type: "error",
    side: "current",
    message: "Mesh has not been exported",
  });
  const watcher = host.watchers.find(
    (entry) => !entry.disposed && entry.root.toLowerCase() === path.dirname(mesh.fsPath).toLowerCase()
  );
  expect(watcher).toBeDefined();
  await fs.mkdir(path.dirname(mesh.fsPath));
  await fs.writeFile(mesh.fsPath, "first export");
  watcher!.create(mesh);
  await vi.advanceTimersByTimeAsync(150);
  await settle();
  expect(request).toHaveBeenCalledTimes(2);
  expect(messages("scene")).toHaveLength(1);
});

it("offers refreshed choices and reports errors after a selected asset definition is renamed", async () => {
  await open();
  await send({ type: "ready" });
  const source = { ...scene().source!, name: "renamed" };
  request.mockResolvedValueOnce({
    error: "Definition test no longer exists",
    choices: [{ name: "renamed", kind: "pdxmesh", source }],
    dependencies: [asset.toString()],
  });
  await send({ type: "refresh" });
  expect(messages("choices").at(-1)).toMatchObject({ choices: [{ name: "renamed" }] });
  expect(messages("error").at(-1)).toEqual({
    type: "error",
    side: "current",
    message: "Definition test no longer exists",
  });
  await send({ type: "openSource", source: scene().source! });
  expect(host.openDocument).not.toHaveBeenCalled();

  request.mockResolvedValueOnce({ choices: [{ name: "renamed", kind: "pdxmesh", source }] });
  await send({ type: "refresh" });
  expect(request).toHaveBeenLastCalledWith(
    "paradox/meshPreview",
    { uri: asset.toString() },
    expect.anything()
  );
  request.mockResolvedValueOnce({ scene: scene("renamed") });
  await send({ type: "choose", name: "renamed" });
  expect(request).toHaveBeenLastCalledWith(
    "paradox/meshPreview",
    { uri: asset.toString(), name: "renamed" },
    expect.anything()
  );
  expect(messages("scene").at(-1)).toMatchObject({ scene: { name: "renamed" } });
});

it("rejects old asynchronous results after refresh and cancels pending requests on disposal", async () => {
  const old = deferred<{ scene: MeshPreviewScene }>();
  request.mockReturnValueOnce(old.promise).mockResolvedValue({ scene: scene("new") });
  await open();
  await send({ type: "ready" });
  const token = request.mock.calls[0][2] as { isCancellationRequested: boolean };
  await send({ type: "refresh" });
  expect(token.isCancellationRequested).toBe(true);
  old.resolve({ scene: scene("old") });
  await settle();
  expect(messages("scene")).toHaveLength(1);
  expect(messages("scene")[0]).toMatchObject({ scene: { name: "new" } });
  const pending = deferred<{ scene: MeshPreviewScene }>();
  request.mockReturnValue(pending.promise);
  await send({ type: "refresh" });
  const pendingToken = request.mock.calls.at(-1)![2] as { isCancellationRequested: boolean };
  host.disposePanel!();
  expect(pendingToken.isCancellationRequested).toBe(true);
  pending.resolve({ scene: scene("disposed") });
  await settle();
  expect(messages("scene")).toHaveLength(1);
});

it("selects only server-provided asset choices", async () => {
  const source = scene().source!;
  request.mockResolvedValueOnce({ choices: [{ kind: "pdxmesh", name: "chosen", source }] });
  await open();
  await send({ type: "ready" });
  expect(messages("choices")).toHaveLength(1);
  await send({ type: "choose", name: "arbitrary" });
  expect(request).toHaveBeenCalledTimes(1);
  await send({ type: "choose", name: "chosen" });
  expect(request).toHaveBeenLastCalledWith(
    "paradox/meshPreview",
    { uri: asset.toString(), name: "chosen" },
    expect.anything()
  );
});

it.each(["asset", "anim"])(
  "keeps issued %s choices usable after the first successful selection",
  async (extension) => {
    const uri = URI.file(path.join(root, `selection.${extension}`));
    const choices = ["first", "second"].map((name) => ({
      name,
      kind: "pdxmesh",
      source: { ...scene().source!, name },
      ...(extension === "anim" ? { animation: `${name}-idle` } : {}),
    }));
    request.mockResolvedValueOnce({ choices });
    await open(uri);
    await send({ type: "ready" });
    for (const choice of choices) {
      request.mockResolvedValueOnce({ scene: scene(choice.name) });
      await send({
        type: "choose",
        name: choice.name,
        ...(extension === "anim" ? { meshUri: choice.source.uri, animation: choice.animation } : {}),
      });
      expect(request.mock.calls.at(-1)![1]).toMatchObject({ uri: uri.toString(), name: choice.name });
      expect(messages("scene").at(-1)).toMatchObject({ scene: { name: choice.name } });
    }
    expect(request).toHaveBeenCalledTimes(3);
    await send({ type: "choose", name: "forged" });
    expect(request).toHaveBeenCalledTimes(3);
  }
);

it("keeps comparison failures separate and cancels an in-flight vanilla side when disabled", async () => {
  await open();
  await send({ type: "ready" });
  request.mockResolvedValueOnce({ error: "No vanilla counterpart" });
  await send({ type: "compare", enabled: true });
  expect(messages("error")).toContainEqual({
    type: "error",
    side: "vanilla",
    message: "No vanilla counterpart",
  });
  const pending = deferred<{ scene: MeshPreviewScene }>();
  request.mockReturnValueOnce(pending.promise);
  await send({ type: "compare", enabled: true });
  expect(request.mock.calls.at(-1)![1]).toMatchObject({ vanilla: true, uri: asset.toString(), name: "test" });
  await send({ type: "compare", enabled: false });
  pending.resolve({ scene: scene("vanilla") });
  await settle();
  expect(messages("scene")).toHaveLength(1);
});

it("opens only listed sources and textures, including listed usage results", async () => {
  await open();
  await send({ type: "ready" });
  const source = scene().source!;
  await send({
    type: "openSource",
    source: { ...source, uri: URI.file(path.join(root, "secret.txt")).toString() },
  });
  expect(host.openDocument).not.toHaveBeenCalled();
  await send({ type: "openSource", source });
  expect(host.showDocument.mock.calls[0][0].uri.toString()).toBe(asset.toString());
  host.executed.mockClear();
  await send({ type: "openTexture", side: "current", partId: "missing", slot: "diffuse" });
  expect(host.executed).not.toHaveBeenCalled();
  await send({ type: "openTexture", side: "current", partId: "part", slot: "diffuse" });
  expect(host.executed).toHaveBeenCalledWith(
    "vscode.openWith",
    URI.file(path.join(root, "diffuse.dds")),
    "px.ddsPreview"
  );
  const usage = { ...source, uri: URI.file(path.join(root, "usage.asset")).toString(), name: "usage" };
  request.mockResolvedValueOnce({ sources: [usage], limitation: "Bounded lookup" });
  await send({ type: "usages", side: "current" });
  await send({ type: "openSource", source: usage });
  expect(host.openDocument).toHaveBeenLastCalledWith(URI.parse(usage.uri));
});

it("validates screenshots and rejects game, reference, and preview-input overwrites", async () => {
  const png = `data:image/png;base64,${Buffer.from(encodePng(1, 1, new Uint8Array([0, 0, 0, 255]))).toString("base64")}`;
  await open();
  await send({ type: "ready" });
  await send({ type: "savePng", dataUrl: "data:text/plain;base64,aGVsbG8=" });
  expect(host.saveDialog).not.toHaveBeenCalled();
  expect(host.error).toHaveBeenCalledWith(expect.stringContaining("Invalid"));
  cfg.gamePath = path.join(root, "game");
  cfg.parentPaths = [path.join(root, "reference")];
  await fs.mkdir(cfg.gamePath);
  await fs.mkdir(cfg.parentPaths[0]);
  for (const folder of [cfg.gamePath, cfg.parentPaths[0]]) {
    host.saveDialog.mockResolvedValue(URI.file(path.join(folder, "screenshot.png")));
    await send({ type: "savePng", dataUrl: png });
    expect(host.write).not.toHaveBeenCalled();
  }
  const inputPng = path.join(root, "texture.png");
  const next = scene();
  next.parts[0].textures[0].fsPath = inputPng;
  request.mockResolvedValue({ scene: next });
  await send({ type: "refresh" });
  host.saveDialog.mockResolvedValue(URI.file(inputPng));
  await send({ type: "savePng", dataUrl: png });
  expect(host.write).not.toHaveBeenCalled();
  host.saveDialog.mockResolvedValue(URI.file(path.join(root, "screenshot.png")));
  await send({ type: "savePng", dataUrl: png });
  expect(host.write).toHaveBeenCalledTimes(1);
  host.write.mockRejectedValueOnce(new Error("Disk full"));
  await send({ type: "savePng", dataUrl: png });
  expect(host.error).toHaveBeenCalledWith(expect.stringContaining("Disk full"));
});
