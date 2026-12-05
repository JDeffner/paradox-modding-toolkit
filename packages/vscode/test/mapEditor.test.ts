import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { URI } from "vscode-uri";
import type * as VSCode from "vscode";
import type { PxConfig } from "../src/config";

const host = vi.hoisted(() => ({
  documents: new Map<
    string,
    {
      uri: unknown;
      text: string;
      version: number;
      isDirty: boolean;
      getText(): string;
      positionAt(offset: number): number;
      save: ReturnType<typeof vi.fn>;
    }
  >(),
  apply: vi.fn(),
  error: vi.fn(async () => undefined),
}));
vi.mock("vscode", async () => ({
  Uri: (await import("vscode-uri")).URI,
  Range: class {
    constructor(
      public start: number,
      public end: number
    ) {}
  },
  WorkspaceEdit: class {
    edits: unknown[] = [];
    replace(uri: unknown, range: unknown, text: string) {
      this.edits.push({ uri, range, text });
    }
  },
  workspace: {
    isTrusted: true,
    openTextDocument: async (uri: URI) => host.documents.get(uri.fsPath),
    asRelativePath: (uri: URI) => path.basename(uri.fsPath),
    onDidChangeTextDocument: () => ({ dispose() {} }),
    onDidSaveTextDocument: () => ({ dispose() {} }),
    applyEdit: host.apply,
  },
  window: { showErrorMessage: host.error },
}));
vi.mock("../src/webviews/devReload", () => ({
  webviewSource: () => ({ root: URI.file(process.cwd()) }),
  bundleUri: () => "mapEditor.js",
}));
vi.mock("../src/gameDetect", async () => ({
  GAME_METAS: { ck3: (await import("../../server/src/games/ck3/meta")).ck3Meta },
}));
import { createMapTools } from "../src/mapEditor";

let root: string;
let document: ReturnType<typeof makeDocument>;
let tool: ReturnType<typeof createMapTools>;
function makeDocument(file: string, text: string) {
  const document = {
    uri: URI.file(file),
    text,
    version: 2,
    isDirty: true,
    getText() {
      return this.text;
    },
    positionAt(offset: number) {
      return offset;
    },
    save: vi.fn(async () => true),
  };
  host.documents.set(file, document);
  return document;
}
function panel() {
  let receive: (message: unknown) => Promise<void> = async () => {};
  const messages: Record<string, unknown>[] = [];
  const panel = {
    webview: {
      options: {},
      html: "",
      cspSource: "test",
      asWebviewUri: (uri: URI) => uri,
      postMessage: (message: Record<string, unknown>) => {
        messages.push(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: (listener: typeof receive) => {
        receive = listener;
        return { dispose() {} };
      },
    },
    onDidDispose: () => ({ dispose() {} }),
    dispose() {},
  };
  return {
    panel: panel as unknown as VSCode.WebviewPanel,
    messages,
    send: (message: unknown) => receive(message),
  };
}
beforeEach(async () => {
  const base = path.resolve(".local/testing");
  await fs.mkdir(base, { recursive: true });
  root = await fs.mkdtemp(path.join(base, "map-editor-"));
  await fs.mkdir(path.join(root, "map_data"));
  const file = path.join(root, "map_data", "definition.csv");
  await fs.writeFile(file, "0;0;0;0;x;x;\r\n1;42;3;128;DISK;x;\r\n");
  document = makeDocument(file, "0;0;0;0;x;x;\r\n1;42;3;128;UNSAVED;x;\r\n");
  host.apply.mockReset();
  host.apply.mockResolvedValue(true);
  host.error.mockClear();
  tool = createMapTools(
    {} as VSCode.ExtensionContext,
    () =>
      ({
        gameId: "ck3",
        modPath: root,
        gamePath: null,
        parentPaths: [],
        workspaceMods: [],
      }) as unknown as PxConfig
  );
});
afterEach(async () => {
  tool.dispose();
  host.documents.clear();
  await fs.rm(root, { recursive: true, force: true });
});

describe("map table host writer", () => {
  it("authorizes only the containing directories of validated map images", async () => {
    const imageDirectory = path.join(root, "map_data");
    const pngHeader = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(pngHeader);
    pngHeader.writeUInt32BE(16, 16);
    pngHeader.writeUInt32BE(16, 20);
    for (const name of ["provinces.png", "rivers.png", "heightmap.png"])
      await fs.writeFile(path.join(imageDirectory, name), pngHeader);
    const view = panel();
    await tool.provider.resolveCustomTextEditor(
      document as unknown as VSCode.TextDocument,
      view.panel,
      {} as VSCode.CancellationToken
    );
    await view.send({ type: "ready" });
    expect(view.messages.find((message) => message.type === "map")?.layers).toHaveLength(3);
    const roots = view.panel.webview.options.localResourceRoots!;
    expect(roots).toHaveLength(2);
    expect(path.relative(process.cwd(), roots[0].fsPath)).toBe("");
    expect(path.relative(imageDirectory, roots[1].fsPath)).toBe("");
    expect(path.relative(root, roots[1].fsPath)).toBe("map_data");
  });
  it("rechecks current ownership and profile for edits and saves in an open panel", async () => {
    let config = {
      gameId: "ck3",
      modPath: null,
      gamePath: null,
      parentPaths: [root],
      workspaceMods: [root],
    } as unknown as PxConfig;
    tool = createMapTools({} as VSCode.ExtensionContext, () => config);
    const view = panel();
    await tool.provider.resolveCustomTextEditor(
      document as unknown as VSCode.TextDocument,
      view.panel,
      {} as VSCode.CancellationToken
    );
    const edit = {
      type: "edit",
      kind: "definition",
      version: 2,
      edit: { type: "cell", line: 1, column: 4, value: "EDITED" },
    };
    await view.send(edit);
    expect(host.apply).toHaveBeenCalledOnce();
    host.apply.mockClear();

    config = { ...config, workspaceMods: [] };
    await view.send(edit);
    await view.send({ type: "save", kind: "definition", version: 2 });
    expect(host.apply).not.toHaveBeenCalled();
    expect(document.save).not.toHaveBeenCalled();
    expect(view.messages).toContainEqual(
      expect.objectContaining({ type: "error", message: expect.stringContaining("read-only") })
    );

    config = { ...config, workspaceMods: [root], gamePath: root };
    await view.send(edit);
    expect(host.apply).not.toHaveBeenCalled();

    config = { ...config, gamePath: null, gameId: "vic3" };
    await view.send(edit);
    await view.send({ type: "save", kind: "definition", version: 2 });
    expect(host.apply).not.toHaveBeenCalled();
    expect(document.save).not.toHaveBeenCalled();
    expect(view.messages).toContainEqual(
      expect.objectContaining({ type: "error", message: expect.stringContaining("game profile changed") })
    );
  });
  it("does not use a vanilla source heightmap for a mod's packed terrain override", async () => {
    const vanilla = path.join(root, "vanilla");
    await fs.mkdir(path.join(vanilla, "map_data"), { recursive: true });
    const pngHeader = Buffer.alloc(24);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(pngHeader);
    pngHeader.writeUInt32BE(16, 16);
    pngHeader.writeUInt32BE(16, 20);
    await fs.writeFile(path.join(vanilla, "map_data", "heightmap.png"), pngHeader);
    await fs.writeFile(path.join(root, "map_data", "packed_heightmap.png"), pngHeader);
    tool = createMapTools(
      {} as VSCode.ExtensionContext,
      () =>
        ({
          gameId: "ck3",
          modPath: root,
          gamePath: vanilla,
          parentPaths: [],
          workspaceMods: [],
        }) as unknown as PxConfig
    );
    const view = panel();
    await tool.provider.resolveCustomTextEditor(
      document as unknown as VSCode.TextDocument,
      view.panel,
      {} as VSCode.CancellationToken
    );
    await view.send({ type: "ready" });
    const map = view.messages.find((message) => message.type === "map");
    expect(map?.layers).toEqual([]);
    expect(map?.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("overrides packed terrain")])
    );
  });
  it("reads unsaved text and applies only a guarded native document edit", async () => {
    const view = panel();
    await tool.provider.resolveCustomTextEditor(
      document as unknown as VSCode.TextDocument,
      view.panel,
      {} as VSCode.CancellationToken
    );
    await view.send({ type: "ready" });
    expect(view.messages.find((message) => message.type === "table")?.rows).toEqual(
      expect.arrayContaining([expect.objectContaining({ cells: expect.arrayContaining(["UNSAVED"]) })])
    );
    await view.send({
      type: "edit",
      kind: "definition",
      version: 2,
      edit: { type: "cell", line: 1, column: 4, value: "EDITED" },
    });
    expect(host.apply).toHaveBeenCalledOnce();
    const edit = host.apply.mock.calls[0][0].edits[0];
    expect(document.text.slice(edit.range.start, edit.range.end)).toBe("UNSAVED");
    expect(edit.text).toBe("EDITED");
    expect(await fs.readFile(document.uri.fsPath, "utf8")).toContain("DISK");
  });
  it("rejects stale versions, switched tables, and external disk changes", async () => {
    const view = panel();
    await tool.provider.resolveCustomTextEditor(
      document as unknown as VSCode.TextDocument,
      view.panel,
      {} as VSCode.CancellationToken
    );
    const message = {
      type: "edit",
      kind: "definition",
      version: 1,
      edit: { type: "cell", line: 1, column: 4, value: "EDITED" },
    };
    await view.send(message);
    expect(view.messages).toContainEqual(
      expect.objectContaining({ type: "error", message: expect.stringContaining("changed") })
    );
    await view.send({ ...message, version: 2, kind: "adjacency" });
    await fs.appendFile(document.uri.fsPath, "# External edit\r\n");
    await view.send({ ...message, version: 2 });
    expect(view.messages).toContainEqual(
      expect.objectContaining({ type: "error", message: expect.stringContaining("changed on disk") })
    );
    expect(host.apply).not.toHaveBeenCalled();
  });
  it("reports rejected document edits and failed saves", async () => {
    const view = panel();
    await tool.provider.resolveCustomTextEditor(
      document as unknown as VSCode.TextDocument,
      view.panel,
      {} as VSCode.CancellationToken
    );
    host.apply.mockResolvedValue(false);
    await view.send({
      type: "edit",
      kind: "definition",
      version: 2,
      edit: { type: "cell", line: 1, column: 4, value: "EDITED" },
    });
    document.save.mockResolvedValue(false);
    await view.send({ type: "save", kind: "definition", version: 2 });
    expect(view.messages).toContainEqual({ type: "error", message: "VS Code rejected the edit." });
    expect(view.messages).toContainEqual({ type: "error", message: "The table could not be saved." });
  });
  it("keeps vanilla read-only even if configured as a workspace mod", async () => {
    tool = createMapTools(
      {} as VSCode.ExtensionContext,
      () =>
        ({
          gameId: "ck3",
          modPath: root,
          gamePath: root,
          parentPaths: [],
          workspaceMods: [],
        }) as unknown as PxConfig
    );
    const view = panel();
    await tool.provider.resolveCustomTextEditor(
      document as unknown as VSCode.TextDocument,
      view.panel,
      {} as VSCode.CancellationToken
    );
    await view.send({ type: "edit", kind: "definition", version: 2, edit: { type: "delete", line: 1 } });
    expect(view.messages).toContainEqual(
      expect.objectContaining({ type: "error", message: expect.stringContaining("read-only") })
    );
    expect(host.apply).not.toHaveBeenCalled();
  });
  it("rejects edits when default.map changes the selected table", async () => {
    const view = panel();
    await tool.provider.resolveCustomTextEditor(
      document as unknown as VSCode.TextDocument,
      view.panel,
      {} as VSCode.CancellationToken
    );
    await fs.writeFile(
      path.join(root, "map_data/default.map"),
      'definitions = "other_definition.csv"\nadjacencies = "adjacencies.csv"\nprovinces = "provinces.png"\n'
    );
    await view.send({
      type: "edit",
      kind: "definition",
      version: 2,
      edit: { type: "cell", line: 1, column: 4, value: "EDITED" },
    });
    expect(view.messages).toContainEqual(
      expect.objectContaining({
        type: "error",
        message: expect.stringContaining("map configuration changed"),
      })
    );
    expect(host.apply).not.toHaveBeenCalled();
  });
});
