import * as vscode from "vscode";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  applyParticleEdits,
  editParticleGraph,
  editParticleLayout,
  particleTemplateKey,
  particleTemplates,
  readParticleGraph,
  readParticleLayout,
  type ParticleTemplate,
  type SourceEdit,
} from "@px-lsp/server/particles/graph";
import type { PxConfig } from "./config";
import { containsPath } from "./commandTargets";
import { writableRoots } from "./contentRoots";
import { metaFor } from "./meta";
import { makeNonce } from "./webviews/nonce";
import { bundleUri, webviewSource } from "./webviews/devReload";
import { particleEditorHtml } from "./webviews/particleEditor/html";
import type { ParticleAppMessage, ParticleHostMessage } from "./webviews/particleEditor/messages";

interface Snapshot {
  revision: number;
  source: string;
  version: number;
  disk: Uint8Array | null;
  layout: string;
  layoutDocument: vscode.TextDocument | undefined;
  layoutVersion: number | undefined;
  layoutDisk: Uint8Array | null;
}
async function bytes(uri: vscode.Uri): Promise<Uint8Array | null> {
  try {
    return await vscode.workspace.fs.readFile(uri);
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === "FileNotFound") return null;
    throw error;
  }
}
const sameBytes = (a: Uint8Array | null, b: Uint8Array | null): boolean =>
  a === null || b === null ? a === b : Buffer.from(a).equals(Buffer.from(b));
async function canonical(file: string): Promise<string> {
  try {
    return await fs.realpath(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return path.join(await fs.realpath(path.dirname(file)), path.basename(file));
  }
}
async function canonicalRoot(root: string): Promise<string | undefined> {
  try {
    return await canonical(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
async function isReadonly(uri: vscode.Uri, cfg: PxConfig): Promise<boolean> {
  if (uri.scheme !== "file" || vscode.workspace.isTrusted === false) return true;
  const file = await canonical(uri.fsPath);
  if (cfg.gamePath) {
    const game = await canonicalRoot(cfg.gamePath);
    if (game && containsPath(game, file)) return true;
  }
  for (const root of writableRoots(cfg)) {
    const resolved = await canonicalRoot(root);
    if (resolved && containsPath(resolved, file)) return false;
  }
  for (const root of cfg.parentPaths) {
    const resolved = await canonicalRoot(root);
    if (resolved && containsPath(resolved, file)) return true;
  }
  return false;
}
function appendEdits(edit: vscode.WorkspaceEdit, document: vscode.TextDocument, changes: SourceEdit[]): void {
  for (const change of changes)
    edit.replace(
      document.uri,
      new vscode.Range(document.positionAt(change.start), document.positionAt(change.end)),
      change.text
    );
}

/** Text documents own source and undo. The webview sends small, revision-checked mutations. */
export class ParticleEditorProvider implements vscode.CustomTextEditorProvider {
  static readonly viewType = "px.particleEditor";
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly getConfig: () => PxConfig
  ) {}

  async resolveCustomTextEditor(
    document: vscode.TextDocument,
    panel: vscode.WebviewPanel,
    _token?: vscode.CancellationToken
  ): Promise<void> {
    if (!/\.(particle2|compound)$/i.test(document.uri.path))
      throw new Error("Choose a .particle2 or .compound source.");
    if (!metaFor(this.getConfig().gameId).fileTools?.particle)
      throw new Error("Particle graph editing is unavailable for this game profile.");
    const source = webviewSource(this.context);
    panel.webview.options = { enableScripts: true, localResourceRoots: [source.root] };
    panel.webview.html = particleEditorHtml(makeNonce(), bundleUri(panel.webview, source, "particleEditor"));
    const layoutUri = document.uri.with({
      path: document.uri.path.replace(/\.(particle2|compound)$/i, ".editordata"),
    });
    const templates = new Map<string, ParticleTemplate>();
    let snapshot: Snapshot | undefined;
    let revision = 0;
    let disposed = false;
    let applying = false;
    let queue = Promise.resolve();
    const post = (message: ParticleHostMessage): void => {
      if (!disposed) void panel.webview.postMessage(message);
    };
    const command = async (name: string, ...args: unknown[]): Promise<void> => {
      if (!disposed) await vscode.commands.executeCommand(name, ...args);
    };
    const collect = (text: string): void => {
      for (const template of particleTemplates(text)) {
        const previous = templates.get(template.key);
        if (previous) {
          template.inputs = [...new Set([...previous.inputs, ...template.inputs])];
          template.outputs = [...new Set([...previous.outputs, ...template.outputs])];
        }
        templates.set(template.key, template);
      }
    };
    const refresh = async (): Promise<void> => {
      if (disposed) return;
      const text = document.getText();
      const version = document.version;
      const [disk, layoutDisk] = await Promise.all([bytes(document.uri), bytes(layoutUri)]);
      if (disposed) return;
      let layoutDocument = vscode.workspace.textDocuments.find(
        (item) => item.uri.toString() === layoutUri.toString()
      );
      if (!layoutDocument && layoutDisk !== null)
        layoutDocument = await vscode.workspace.openTextDocument(layoutUri);
      const layout = layoutDocument?.getText() ?? "";
      const graph = readParticleGraph(text);
      const layoutModel = readParticleLayout(layout);
      collect(text);
      for (const node of graph.nodes) {
        const template = templates.get(particleTemplateKey(node));
        if (template) {
          node.inputs = [...new Set([...node.inputs, ...template.inputs])];
          node.outputs = [...new Set([...node.outputs, ...template.outputs])];
        }
      }
      const readonly =
        (await isReadonly(document.uri, this.getConfig())) || (await isReadonly(layoutUri, this.getConfig()));
      if (disposed) return;
      if (document.version !== version) return refresh();
      snapshot = {
        revision: ++revision,
        source: text,
        version,
        disk,
        layout,
        layoutDocument,
        layoutVersion: layoutDocument?.version,
        layoutDisk,
      };
      post({
        type: "state",
        revision,
        name: path.basename(document.uri.fsPath),
        graph,
        layout: layoutModel,
        templates: [...templates.values()].map(({ key, label }) => ({ key, label })),
        readonly,
        dirty: document.isDirty || !!layoutDocument?.isDirty,
        panel: this.context.workspaceState.get("particleEditor.panel", { width: 330, collapsed: false }),
      });
    };
    const guard = async (expected: number): Promise<Snapshot> => {
      if (!metaFor(this.getConfig().gameId).fileTools?.particle)
        throw new Error("Particle graph editing is unavailable for this game profile.");
      const captured = snapshot;
      if (!captured || captured.revision !== expected)
        throw new Error("The graph changed. Refresh before editing.");
      if (vscode.workspace.isTrusted === false)
        throw new Error("Trust this workspace before editing particle graphs.");
      if (
        (await isReadonly(document.uri, this.getConfig())) ||
        (await isReadonly(layoutUri, this.getConfig()))
      )
        throw new Error("Game and reference files are read-only. Copy this graph into your mod first.");
      const [disk, layoutDisk] = await Promise.all([bytes(document.uri), bytes(layoutUri)]);
      const layoutDocument = vscode.workspace.textDocuments.find(
        (item) => item.uri.toString() === layoutUri.toString()
      );
      if (
        document.version !== captured.version ||
        document.getText() !== captured.source ||
        layoutDocument?.version !== captured.layoutVersion ||
        (layoutDocument?.getText() ?? "") !== captured.layout ||
        !sameBytes(disk, captured.disk) ||
        !sameBytes(layoutDisk, captured.layoutDisk)
      )
        throw new Error("Source or layout changed since this view loaded. Refresh before editing.");
      return captured;
    };
    const apply = async (
      message: Extract<ParticleAppMessage, { type: "mutate" | "position" }>
    ): Promise<void> => {
      const captured = await guard(message.revision);
      if (disposed) return;
      const sourceEdits =
        message.type === "mutate"
          ? editParticleGraph(captured.source, message.mutation, [...templates.values()])
          : [];
      let layoutEdits: SourceEdit[] = [];
      if (message.type === "position") {
        if (!readParticleGraph(captured.source).nodes.some((node) => node.id === message.id))
          throw new Error("The selected node no longer exists.");
        layoutEdits = editParticleLayout(captured.layout, message.id, message.position);
      } else if (message.mutation.type === "delete")
        layoutEdits = editParticleLayout(captured.layout, message.mutation.id, null);
      else if (message.mutation.type === "duplicate" || message.mutation.type === "add") {
        const next = readParticleGraph(applyParticleEdits(captured.source, sourceEdits));
        const id = Math.max(...next.nodes.map((node) => node.id));
        const prior =
          message.mutation.type === "duplicate"
            ? readParticleLayout(captured.layout).positions[message.mutation.id]
            : undefined;
        layoutEdits = editParticleLayout(captured.layout, id, {
          x: (prior?.x ?? 0) + 48,
          y: (prior?.y ?? 0) + 48,
        });
      }
      if (!sourceEdits.length && !layoutEdits.length) {
        await refresh();
        return;
      }
      const edit = new vscode.WorkspaceEdit();
      appendEdits(edit, document, sourceEdits);
      if (layoutEdits.length) {
        // Include the source in VS Code's multi-model undo element for layout-only edits.
        // A nonempty, identical replacement changes no source bytes but keeps Undo in
        // the custom text editor attached to the companion edit (bulkTextEdits.ts).
        if (!sourceEdits.length)
          edit.replace(
            document.uri,
            new vscode.Range(document.positionAt(0), document.positionAt(1)),
            captured.source.slice(0, 1)
          );
        if (captured.layoutDocument) appendEdits(edit, captured.layoutDocument, layoutEdits);
        else {
          edit.createFile(layoutUri, { overwrite: false });
          edit.insert(
            layoutUri,
            new vscode.Position(0, 0),
            "\uFEFF" + applyParticleEdits(captured.layout, layoutEdits)
          );
        }
      }
      // Recheck after preparing both files. applyEdit also captures open-document versions.
      await guard(message.revision);
      if (disposed) return;
      applying = true;
      try {
        if (!(await vscode.workspace.applyEdit(edit)))
          throw new Error("VS Code rejected the graph edit. No success was reported.");
      } finally {
        applying = false;
      }
      await refresh();
    };
    const handle = async (message: ParticleAppMessage): Promise<void> => {
      if (disposed) return;
      switch (message.type) {
        case "ready":
        case "refresh":
          await refresh();
          break;
        case "source":
          await command("vscode.openWith", document.uri, "default", vscode.ViewColumn.Beside);
          break;
        case "preview":
          if (/\.particle2$/i.test(document.uri.path)) await command("px.openMeshPreview", document.uri);
          else
            throw new Error("Compound graphs define reusable nodes. Preview their parent .particle2 effect.");
          break;
        case "templates": {
          const gamePath = this.getConfig().gamePath;
          const selected = await vscode.window.showOpenDialog({
            title: "Load node templates from a graph",
            canSelectMany: false,
            filters: { "Particle graphs": ["particle2", "compound"] },
            defaultUri: gamePath ? vscode.Uri.file(path.join(gamePath, "gfx")) : document.uri,
          });
          if (disposed) return;
          if (selected?.[0]) {
            const templateDocument = await vscode.workspace.openTextDocument(selected[0]);
            if (disposed) return;
            collect(templateDocument.getText());
            await refresh();
          }
          break;
        }
        case "mutate":
        case "position":
          await apply(message);
          break;
        case "save": {
          await guard(snapshot?.revision ?? -1);
          if (disposed) return;
          if (!(await document.save())) throw new Error("The particle source could not be saved.");
          if (disposed) return;
          const layoutDocument = vscode.workspace.textDocuments.find(
            (item) => item.uri.toString() === layoutUri.toString()
          );
          if (layoutDocument?.isDirty && !(await layoutDocument.save()))
            throw new Error("The source was saved, but the layout could not be saved.");
          await refresh();
          break;
        }
        case "undo":
        case "redo":
          await command(message.type);
          break;
        case "panel":
          if (Number.isFinite(message.width) && typeof message.collapsed === "boolean")
            await this.context.workspaceState.update("particleEditor.panel", {
              width: message.width,
              collapsed: message.collapsed,
            });
          break;
      }
    };
    const enqueue = (work: () => Promise<void>): Promise<void> => {
      queue = queue
        .then(() => {
          if (!disposed) return work();
        })
        .catch((error: unknown) => {
          post({ type: "error", message: error instanceof Error ? error.message : String(error) });
        });
      return queue;
    };
    const listeners = [
      panel.webview.onDidReceiveMessage((message: ParticleAppMessage) => enqueue(() => handle(message))),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (
          !applying &&
          [document.uri.toString(), layoutUri.toString()].includes(event.document.uri.toString())
        )
          void enqueue(refresh);
      }),
      vscode.workspace.onDidSaveTextDocument((saved) => {
        if ([document.uri.toString(), layoutUri.toString()].includes(saved.uri.toString()))
          void enqueue(refresh);
      }),
      vscode.workspace.onWillSaveTextDocument((event) => {
        if (
          disposed ||
          event.document.uri.toString() !== document.uri.toString() ||
          !snapshot?.layoutDocument?.isDirty
        )
          return;
        // Ctrl+S and Save All must save the same companion as the webview Save action.
        event.waitUntil(
          (async () => {
            try {
              const captured = await guard(snapshot!.revision);
              if (disposed) return [];
              if (captured.layoutDocument?.isDirty && !(await captured.layoutDocument.save()))
                throw new Error(
                  "The layout could not be saved. The source save may still complete; the layout remains unsaved."
                );
              return [];
            } catch (error) {
              post({ type: "error", message: error instanceof Error ? error.message : String(error) });
              throw error;
            }
          })()
        );
      }),
    ];
    panel.onDidDispose(() => {
      disposed = true;
      listeners.forEach((listener) => listener.dispose());
    });
  }
}

export async function openParticleEditor(uri?: vscode.Uri): Promise<void> {
  const target = uri ?? vscode.window.activeTextEditor?.document.uri;
  if (!target || !/\.(particle2|compound)$/i.test(target.path)) {
    void vscode.window.showInformationMessage("Open a .particle2 or .compound file first.");
    return;
  }
  await vscode.commands.executeCommand("vscode.openWith", target, ParticleEditorProvider.viewType);
}

export function createParticleTools(
  context: vscode.ExtensionContext,
  getConfig: () => PxConfig
): {
  provider: vscode.CustomTextEditorProvider;
  open(uri?: vscode.Uri): Promise<void>;
  dispose(): void;
} {
  return {
    provider: new ParticleEditorProvider(context, getConfig),
    open: openParticleEditor,
    dispose() {},
  };
}
