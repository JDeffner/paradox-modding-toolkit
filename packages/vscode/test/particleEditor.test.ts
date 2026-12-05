import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { URI } from "vscode-uri";
import type * as vscode from "vscode";
import type { PxConfig } from "../src/config";
import type { ParticleAppMessage, ParticleHostMessage } from "../src/webviews/particleEditor/messages";

interface TestDocument {
  uri: URI;
  text: string;
  version: number;
  isDirty: boolean;
  getText(): string;
  positionAt(offset: number): { line: number; character: number };
  save(): Promise<boolean>;
}
interface TestEdit {
  uri: URI;
  range: { start: { character: number }; end: { character: number } };
  text: string;
}
const host = vi.hoisted(() => ({
  trusted: true,
  message: undefined as ((message: ParticleAppMessage) => Promise<void>) | undefined,
  dispose: undefined as (() => void) | undefined,
  beforeRead: undefined as ((uri: URI) => Promise<void>) | undefined,
  change: undefined as ((event: { document: TestDocument }) => void) | undefined,
  willSave: undefined as
    ((event: { document: TestDocument; waitUntil(result: Promise<unknown>): void }) => void) | undefined,
  posted: [] as ParticleHostMessage[],
  docs: [] as TestDocument[],
  apply: vi.fn(),
  execute: vi.fn(),
  open: vi.fn(),
  dialog: vi.fn(),
}));
vi.mock("vscode", async () => {
  const { URI } = await import("vscode-uri");
  const disk = await import("node:fs/promises");
  class FileSystemError extends Error {
    code = "FileNotFound";
  }
  class Position {
    constructor(
      public line: number,
      public character: number
    ) {}
  }
  return {
    Uri: URI,
    FileSystemError,
    Position,
    Range: class {
      constructor(
        public start: Position,
        public end: Position
      ) {}
    },
    WorkspaceEdit: class {
      changes: TestEdit[] = [];
      creates: URI[] = [];
      replace(uri: URI, range: TestEdit["range"], text: string) {
        this.changes.push({ uri, range, text });
      }
      createFile(uri: URI) {
        this.creates.push(uri);
      }
      insert(uri: URI, position: Position, text: string) {
        this.replace(uri, { start: position, end: position }, text);
      }
    },
    ViewColumn: { Beside: 2 },
    commands: { executeCommand: host.execute },
    window: { showOpenDialog: host.dialog, showInformationMessage: vi.fn() },
    workspace: {
      get isTrusted() {
        return host.trusted;
      },
      get textDocuments() {
        return host.docs;
      },
      openTextDocument: host.open,
      applyEdit: host.apply,
      onDidChangeTextDocument: (callback: typeof host.change) => {
        host.change = callback;
        return { dispose() {} };
      },
      onDidSaveTextDocument: () => ({ dispose() {} }),
      onWillSaveTextDocument: (callback: typeof host.willSave) => {
        host.willSave = callback;
        return { dispose() {} };
      },
      fs: {
        readFile: async (uri: URI) => {
          await host.beforeRead?.(uri);
          try {
            return await disk.readFile(uri.fsPath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new FileSystemError();
            throw error;
          }
        },
      },
    },
  };
});
vi.mock("../src/webviews/particleEditor/html", () => ({ particleEditorHtml: () => "<html></html>" }));
vi.mock("../src/webviews/devReload", () => ({
  webviewSource: () => ({ root: URI.file("/webviews") }),
  bundleUri: () => "particleEditor.js",
}));
import { ParticleEditorProvider } from "../src/particleEditor";

let folder: string;
let config: PxConfig;
const graph =
  "max_particles=50 graph={nodes={pdxns:values:Float={id=0 node={value=1} inputs={}}}} # preserve\n";
function document(uri: URI, text: string): TestDocument {
  const doc: TestDocument = {
    uri,
    text,
    version: 1,
    isDirty: false,
    getText() {
      return this.text;
    },
    positionAt(offset) {
      return { line: 0, character: offset };
    },
    async save() {
      const pending: Promise<unknown>[] = [];
      host.willSave?.({
        document: this,
        waitUntil(result) {
          pending.push(result);
        },
      });
      await Promise.all(pending);
      await fs.writeFile(uri.fsPath, this.text);
      this.isDirty = false;
      return true;
    },
  };
  host.docs.push(doc);
  return doc;
}
async function open(
  source = graph,
  saved = source,
  file = path.join(folder, "effect.particle2")
): Promise<TestDocument> {
  const uri = URI.file(file);
  await fs.writeFile(uri.fsPath, saved);
  const doc = document(uri, source);
  doc.isDirty = source !== saved;
  const context = {
    workspaceState: { get: (_key: string, fallback: unknown) => fallback, update: vi.fn() },
  } as unknown as vscode.ExtensionContext;
  const panel = {
    webview: {
      options: {},
      html: "",
      onDidReceiveMessage: (callback: typeof host.message) => {
        host.message = callback;
        return { dispose() {} };
      },
      postMessage: (message: ParticleHostMessage) => {
        host.posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidDispose: (callback: () => void) => {
      host.dispose = callback;
      return { dispose() {} };
    },
  } as unknown as vscode.WebviewPanel;
  await new ParticleEditorProvider(context, () => config).resolveCustomTextEditor(
    doc as unknown as vscode.TextDocument,
    panel
  );
  await message({ type: "ready" });
  return doc;
}
async function message(value: ParticleAppMessage): Promise<ParticleHostMessage> {
  const count = host.posted.length;
  await host.message!(value);
  await vi.waitFor(() => expect(host.posted.length).toBeGreaterThan(count));
  return host.posted.at(-1)!;
}
function state(): Extract<ParticleHostMessage, { type: "state" }> {
  const result = [...host.posted].reverse().find((value) => value.type === "state");
  if (!result || result.type !== "state") throw new Error("No editor state");
  return result;
}
beforeEach(async () => {
  await fs.mkdir(path.resolve(".local/testing"), { recursive: true });
  folder = await fs.mkdtemp(path.resolve(".local/testing/particle-host-"));
  host.trusted = true;
  host.posted = [];
  host.docs = [];
  host.apply.mockReset();
  host.execute.mockReset();
  host.dialog.mockReset();
  host.beforeRead = undefined;
  config = {
    gameId: "ck3",
    gamePath: null,
    modPath: null,
    workspaceMods: [],
    parentPaths: [],
  } as unknown as PxConfig;
  host.open.mockImplementation(
    async (uri: URI) =>
      host.docs.find((doc) => doc.uri.toString() === uri.toString()) ??
      document(uri, await fs.readFile(uri.fsPath, "utf8"))
  );
  host.apply.mockImplementation(async (edit: { changes: TestEdit[]; creates: URI[] }) => {
    for (const uri of edit.creates) {
      await fs.writeFile(uri.fsPath, "", { flag: "wx" });
      document(uri, "");
    }
    for (const doc of host.docs) {
      const edits = edit.changes
        .filter((change) => change.uri.toString() === doc.uri.toString())
        .sort((a, b) => b.range.start.character - a.range.start.character);
      for (const change of edits)
        doc.text =
          doc.text.slice(0, change.range.start.character) +
          change.text +
          doc.text.slice(change.range.end.character);
      if (edits.length) {
        doc.version++;
        doc.isDirty = true;
        host.change?.({ document: doc });
      }
    }
    return true;
  });
});
afterEach(async () => {
  const root = path.resolve(".local/testing");
  if (!folder.startsWith(root + path.sep)) throw new Error("Unexpected test cleanup path");
  await fs.rm(folder, { recursive: true, force: true });
});
it("uses unsaved source and applies only the literal edit", async () => {
  const unsaved = graph.replace("value=1", "value=7").replace("# preserve", "# unsaved work");
  const doc = await open(unsaved, graph);
  expect(state().graph.nodes[0].properties[0].value).toBe("7");
  await message({
    type: "mutate",
    revision: state().revision,
    mutation: { type: "property", id: 0, path: [0], value: "8" },
  });
  expect(doc.text).toBe(unsaved.replace("value=7", "value=8"));
  expect(await fs.readFile(doc.uri.fsPath, "utf8")).toBe(graph);
  expect(state().dirty).toBe(true);
});
it("rejects stale document versions and stale source disk bytes", async () => {
  const doc = await open();
  const revision = state().revision;
  doc.version++;
  expect(await message({ type: "position", revision, id: 0, position: { x: 2, y: 3 } })).toMatchObject({
    type: "error",
    message: expect.stringContaining("changed"),
  });
  expect(host.apply).not.toHaveBeenCalled();
  await message({ type: "refresh" });
  await fs.writeFile(doc.uri.fsPath, graph + "# external\n");
  expect(
    await message({ type: "mutate", revision: state().revision, mutation: { type: "duplicate", id: 0 } })
  ).toMatchObject({ type: "error", message: expect.stringContaining("changed") });
  expect(host.apply).not.toHaveBeenCalled();
});
it("creates a companion and inserts the duplicate in one native workspace edit", async () => {
  const doc = await open();
  await message({ type: "mutate", revision: state().revision, mutation: { type: "duplicate", id: 0 } });
  expect(host.apply).toHaveBeenCalledTimes(1);
  expect(state().graph.nodes).toHaveLength(2);
  expect(state().layout.positions[1]).toEqual({ x: 48, y: 48 });
  expect(host.docs[1].text.startsWith("\uFEFF")).toBe(true);
  expect(doc.isDirty).toBe(true);
});
it("uses unsaved layout and rejects external layout changes", async () => {
  const uri = URI.file(path.join(folder, "effect.editordata"));
  const layout = 'NodeEditorMeta={ Nodes={ 0={Position={1 2} Name="old"} } }';
  await fs.writeFile(uri.fsPath, layout);
  const layoutDoc = document(uri, layout.replace('Name="old"', 'Name="unsaved"'));
  layoutDoc.isDirty = true;
  await open();
  await message({ type: "position", revision: state().revision, id: 0, position: { x: 20, y: 30 } });
  expect(layoutDoc.text).toContain('Name="unsaved"');
  expect(layoutDoc.text).toContain("Position={ 20 30 }");
  expect(host.apply.mock.calls[0][0].changes).toHaveLength(2);
  expect(host.docs.find((doc) => doc.uri.path.endsWith(".particle2"))!.text).toBe(graph);
  await fs.writeFile(uri.fsPath, layout + "# external");
  host.apply.mockClear();
  expect(
    await message({ type: "position", revision: state().revision, id: 0, position: { x: 5, y: 6 } })
  ).toMatchObject({ type: "error" });
  expect(host.apply).not.toHaveBeenCalled();
});
it("reports rejected workspace edits and leaves graph unchanged", async () => {
  const doc = await open();
  host.apply.mockResolvedValue(false);
  expect(
    await message({
      type: "mutate",
      revision: state().revision,
      mutation: { type: "property", id: 0, path: [0], value: "2" },
    })
  ).toMatchObject({ type: "error", message: expect.stringContaining("rejected") });
  expect(doc.text).toBe(graph);
});
it("makes game and reference source read-only", async () => {
  config.gamePath = folder;
  config.workspaceMods = [folder];
  await open();
  expect(state().readonly).toBe(true);
  expect(
    await message({ type: "position", revision: state().revision, id: 0, position: { x: 2, y: 3 } })
  ).toMatchObject({ type: "error", message: expect.stringContaining("read-only") });
  expect(host.apply).not.toHaveBeenCalled();
});
it("lets canonical workspace ownership override parent reference paths", async () => {
  const owned = path.join(folder, "secondary");
  const alias = path.join(folder, "workspace-alias");
  await fs.mkdir(owned);
  await fs.symlink(owned, alias, "junction");
  config.workspaceMods = [alias];
  config.parentPaths = [owned];
  const doc = await open(graph, graph, path.join(owned, "effect.particle2"));
  expect(state().readonly).toBe(false);
  await message({
    type: "mutate",
    revision: state().revision,
    mutation: { type: "property", id: 0, path: [0], value: "2" },
  });
  expect(doc.text).toBe(graph.replace("value=1", "value=2"));
});
it("keeps a parent reference read-only without workspace ownership", async () => {
  config.parentPaths = [folder];
  await open();
  expect(state().readonly).toBe(true);
});
it("discards actions queued behind a dialog when the panel closes", async () => {
  const doc = await open();
  const save = vi.spyOn(doc, "save");
  let release!: (value: URI[]) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  host.dialog.mockImplementation(() => {
    entered();
    return new Promise<URI[]>((resolve) => {
      release = resolve;
    });
  });
  const pending = [host.message!({ type: "templates" })];
  for (const type of ["undo", "redo", "source", "preview", "save"] as const)
    pending.push(host.message!({ type }));
  pending.push(
    host.message!({ type: "mutate", revision: state().revision, mutation: { type: "duplicate", id: 0 } })
  );
  await started;
  host.dispose!();
  release([doc.uri]);
  await Promise.all(pending);
  expect(host.execute).not.toHaveBeenCalled();
  expect(host.open).not.toHaveBeenCalled();
  expect(host.apply).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(doc.text).toBe(graph);
});
it("abandons an in-flight mutation if disposal occurs during the final snapshot check", async () => {
  const doc = await open();
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let reads = 0;
  host.beforeRead = async () => {
    if (++reads === 3) {
      entered();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
  };
  const pending = host.message!({
    type: "mutate",
    revision: state().revision,
    mutation: { type: "property", id: 0, path: [0], value: "2" },
  });
  await started;
  host.dispose!();
  release();
  await pending;
  expect(host.apply).not.toHaveBeenCalled();
  expect(doc.text).toBe(graph);
});
it("reports source save failure", async () => {
  const doc = await open();
  doc.save = async () => false;
  expect(await message({ type: "save" })).toMatchObject({
    type: "error",
    message: expect.stringContaining("could not be saved"),
  });
});
it("saves the dirty companion when native source save runs", async () => {
  const doc = await open();
  await message({ type: "position", revision: state().revision, id: 0, position: { x: 15, y: 25 } });
  await doc.save();
  const layout = await fs.readFile(path.join(folder, "effect.editordata"), "utf8");
  expect(layout).toContain("Position={ 15 25 }");
  expect(host.docs.every((entry) => !entry.isDirty)).toBe(true);
});
it("blocks edits in untrusted workspaces and tolerates missing configured roots", async () => {
  config.gamePath = path.join(folder, "nonexistent-game-root");
  host.trusted = false;
  await open();
  expect(state().readonly).toBe(true);
  expect(
    await message({
      type: "mutate",
      revision: state().revision,
      mutation: { type: "property", id: 0, path: [0], value: "2" },
    })
  ).toMatchObject({ type: "error", message: expect.stringContaining("Trust") });
  expect(host.apply).not.toHaveBeenCalled();
});
