import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs/promises";
import { createHash } from "crypto";
import type { PxConfig } from "./config";
import { containsPath } from "./commandTargets";
import { contentRoots, ownerRoot, writableRoots } from "./contentRoots";
import { metaFor } from "./meta";
import {
  assertMapRevision,
  parseMapCsv,
  planMapCsvEdit,
  type MapCsvEdit,
  type MapCsvSchema,
} from "@px-lsp/server/map/csv";
import { bundleUri, webviewSource } from "./webviews/devReload";
import { makeNonce } from "./webviews/nonce";
import { mapEditorHtml } from "./webviews/mapEditor/html";

const MAX_IMAGE_BYTES = 160 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 180_000_000;
async function fingerprint(uri: vscode.Uri): Promise<string> {
  const stat = await fs.stat(uri.fsPath);
  if (stat.size > 8 * 1024 * 1024) throw new Error("Map tables are limited to 8 MiB.");
  return createHash("sha256")
    .update(await fs.readFile(uri.fsPath))
    .digest("hex");
}

async function safeRealpath(file: string): Promise<string | undefined> {
  try {
    return await fs.realpath(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function ownsMapFile(realFile: string, config: PxConfig): Promise<boolean> {
  if (config.gamePath) {
    const game = await safeRealpath(config.gamePath);
    if (game && containsPath(game, realFile)) return false;
  }
  for (const root of writableRoots(config)) {
    const realRoot = await safeRealpath(root);
    if (realRoot && containsPath(realRoot, realFile)) return true;
  }
  return false;
}

const authorizationKey = (config: PxConfig): string =>
  JSON.stringify([config.gameId, config.gamePath, config.modPath, config.workspaceMods]);

/** Created on first use. No startup scans and no image decoding in the host. */
export function createMapTools(
  context: vscode.ExtensionContext,
  getConfig: () => PxConfig
): {
  provider: vscode.CustomTextEditorProvider;
  open(uri?: vscode.Uri): Promise<void>;
  dispose(): void;
} {
  const panels = new Set<vscode.WebviewPanel>();
  async function resolve(
    document: vscode.TextDocument | undefined,
    panel: vscode.WebviewPanel,
    requested?: vscode.Uri
  ): Promise<void> {
    const config = getConfig();
    const profile = metaFor(config.gameId).fileTools?.map;
    if (!profile) throw new Error("Map tools are not verified for this game. Open the source file as text.");
    const candidates = contentRoots(config, { precedence: "configured" });
    const selected = document?.uri ?? requested;
    const owner = selected ? ownerRoot(selected.fsPath, candidates) : (config.modPath ?? config.gamePath);
    if (!owner) throw new Error("Open a file inside a configured mod or game folder first.");
    const roots = contentRoots(config, {
      precedence: "overlay",
      owner,
      excludeWorkspaceFromParents: true,
    });
    async function find(relative: string): Promise<vscode.Uri | undefined> {
      if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes(".."))
        throw new Error("Map references must stay inside their content folder.");
      for (const root of roots) {
        const file = path.resolve(root, relative);
        try {
          const [realRoot, realFile] = await Promise.all([fs.realpath(root), fs.realpath(file)]);
          if (!containsPath(realRoot, realFile))
            throw new Error("Map resource resolves outside its content folder.");
          return vscode.Uri.file(file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      return undefined;
    }
    const references = {
      definition: profile.definitionPath,
      adjacency: profile.adjacencyPath,
      provinces: profile.provincesPath,
    };
    const configUri = await find(profile.configPaths[0]);
    let mapConfigDoc: vscode.TextDocument | undefined;
    let mapConfigText = "";
    let mapConfigDisk: string | undefined;
    let mapConfigInvalidated = false;
    const parseMapReferences = (text: string) => {
      const next = {
        definition: profile.definitionPath,
        adjacency: profile.adjacencyPath,
        provinces: profile.provincesPath,
      };
      for (const [key, name] of [
        ["definition", "definitions"],
        ["adjacency", "adjacencies"],
        ["provinces", "provinces"],
      ] as const) {
        const match = new RegExp(`^\\s*${name}\\s*=\\s*"([^"\\r\\n]+)"`, "m").exec(text);
        if (match) next[key] = path.posix.join(path.posix.dirname(profile.configPaths[0]), match[1]);
      }
      return next;
    };
    if (configUri) {
      if ((await fs.stat(configUri.fsPath)).size > 1024 * 1024)
        throw new Error("Map configuration exceeds the 1 MiB limit. Open it as text.");
      mapConfigDoc = await vscode.workspace.openTextDocument(configUri);
      mapConfigText = mapConfigDoc.getText();
      mapConfigDisk = await fingerprint(configUri);
      Object.assign(references, parseMapReferences(mapConfigText));
    }
    const tables = new Map<
      string,
      { doc: vscode.TextDocument; schema: MapCsvSchema; disk: string; writable: boolean; realPath: string }
    >();
    for (const kind of ["definition", "adjacency"] as const) {
      const relative = references[kind];
      const uri =
        document &&
        containsPath(owner, document.uri.fsPath) &&
        path.relative(owner, document.uri.fsPath).replaceAll("\\", "/") === relative
          ? document.uri
          : await find(relative);
      if (!uri) continue;
      const doc =
        document?.uri.toString() === uri.toString() ? document : await vscode.workspace.openTextDocument(uri);
      const role = profile.csvRoles[kind === "definition" ? profile.definitionPath : profile.adjacencyPath];
      const realFile = await fs.realpath(uri.fsPath);
      const writable = await ownsMapFile(realFile, config);
      tables.set(kind, {
        doc,
        schema: { ...role, kind, adjacencyTypes: profile.adjacencyTypes },
        disk: await fingerprint(uri),
        writable,
        realPath: realFile,
      });
    }
    if (document && ![...tables.values()].some((table) => table.doc === document))
      throw new Error(
        "This CSV is not the definition or adjacency table selected by the map configuration. Open it as text."
      );
    const source = webviewSource(context);
    const layers: { label: string; uri: string; width: number; height: number; provinces: boolean }[] = [];
    const resources: vscode.Uri[] = [source.root];
    const warnings: string[] = [];
    let packedPath = profile.packedHeightmapPath;
    const topology = /^\s*topology\s*=\s*"([^"\r\n]+)"/m.exec(mapConfigText);
    const heightConfigPath = topology
      ? path.posix.join(path.posix.dirname(profile.configPaths[0]), topology[1])
      : profile.configPaths[1];
    const heightConfigUri = heightConfigPath ? await find(heightConfigPath) : undefined;
    if (heightConfigUri) {
      if ((await fs.stat(heightConfigUri.fsPath)).size > 1024 * 1024)
        throw new Error("Heightmap configuration exceeds the 1 MiB limit. Open it as text.");
      const heightConfigText = (await vscode.workspace.openTextDocument(heightConfigUri)).getText();
      const packed = /^\s*heightmap_file\s*=\s*"([^"\r\n]+)"/m.exec(heightConfigText);
      if (packed) packedPath = packed[1];
    }
    const packedHeightmap = await find(packedPath);
    for (const layer of profile.layers) {
      const override = layer.configKey
        ? new RegExp(`^\\s*${layer.configKey}\\s*=\\s*"([^"\\r\\n]+)"`, "m").exec(mapConfigText)
        : undefined;
      const relative = override
        ? path.posix.join(path.posix.dirname(profile.configPaths[0]), override[1])
        : layer.path;
      const uri = await find(relative);
      if (
        relative === profile.sourceHeightmapPath &&
        uri &&
        packedHeightmap &&
        roots.findIndex((root) => path.relative(path.resolve(root, relative), uri.fsPath) === "") >
          roots.findIndex(
            (root) => path.relative(path.resolve(root, packedPath), packedHeightmap.fsPath) === ""
          )
      ) {
        warnings.push(
          "Source heightmap unavailable: this mod overrides packed terrain without a matching source image. Packed heightmaps are not reconstructed."
        );
        continue;
      }
      if (!uri) {
        warnings.push(
          `${layer.label}: source image is unavailable. Packed heightmaps are not reconstructed.`
        );
        continue;
      }
      const handle = await fs.open(uri.fsPath, "r");
      try {
        const stat = await handle.stat();
        const bytes = Buffer.alloc(24);
        await handle.read(bytes, 0, 24, 0);
        if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
          throw new Error("Expected a PNG image.");
        const width = bytes.readUInt32BE(16),
          height = bytes.readUInt32BE(20);
        if (!width || !height || width * height > MAX_IMAGE_PIXELS || stat.size > MAX_IMAGE_BYTES)
          throw new Error("Image exceeds the 180 million pixel or 160 MiB limit.");
        const directory = vscode.Uri.file(path.dirname(uri.fsPath));
        if (!resources.some((root) => root.toString() === directory.toString())) resources.push(directory);
        layers.push({
          label: layer.label,
          uri: panel.webview.asWebviewUri(uri).toString(),
          width,
          height,
          provinces: layer.path === profile.provincesPath,
        });
      } catch (error) {
        warnings.push(`${layer.label}: ${String(error)}`);
      } finally {
        await handle.close();
      }
    }
    let disposed = false;
    let busy = false;
    let active = [...tables].find(([, table]) => table.doc === document)?.[0] ?? "definition";
    let page = 0;
    let filter = "";
    let provinceFilter: string | undefined;
    const send = (message: unknown): void => {
      if (!disposed) void panel.webview.postMessage(message);
    };
    const publish = (): void => {
      const table = tables.get(active);
      if (!table) {
        send({ type: "error", message: "This map has no table for this view." });
        return;
      }
      const parsed = parseMapCsv(table.doc.getText(), table.schema);
      const rows = parsed.rows.filter((row) =>
        provinceFilter
          ? active === "definition"
            ? row.cells[0] === provinceFilter
            : [0, 1, 3].some((index) => row.cells[index] === provinceFilter)
          : !filter || row.cells.some((cell) => cell.toLowerCase().includes(filter.toLowerCase()))
      );
      page = Math.max(0, Math.min(page, Math.max(0, Math.ceil(rows.length / 80) - 1)));
      send({
        type: "table",
        kind: active,
        version: table.doc.version,
        name: path.basename(table.doc.uri.fsPath),
        source: vscode.workspace.asRelativePath(table.doc.uri),
        columns: table.schema.columns,
        writable: table.writable,
        dirty: table.doc.isDirty,
        rows: rows.slice(page * 80, (page + 1) * 80),
        page,
        total: rows.length,
        types: profile.adjacencyTypes,
        defaults: table.schema.defaults ?? [],
      });
      const definitions = tables.get("definition");
      if (definitions)
        send({
          type: "definitions",
          rows: parseMapCsv(definitions.doc.getText(), definitions.schema).rows.map((row) =>
            row.cells.slice(0, 5)
          ),
        });
    };
    const update = (): void => {
      try {
        publish();
      } catch (error) {
        send({ type: "error", message: error instanceof Error ? error.message : String(error) });
      }
    };
    const subscriptions = [
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (mapConfigDoc && event.document === mapConfigDoc) {
          const next = parseMapReferences(event.document.getText());
          if (next.definition !== references.definition || next.adjacency !== references.adjacency) {
            mapConfigInvalidated = true;
            send({
              type: "error",
              message: "The map configuration changed selected tables. Reopen Map Tools before editing.",
            });
          }
          return;
        }
        if ([...tables.values()].some((table) => table.doc === event.document)) update();
      }),
      vscode.workspace.onDidSaveTextDocument((saved) => {
        for (const table of tables.values())
          if (saved === table.doc)
            void fingerprint(saved.uri).then(
              (disk) => {
                table.disk = disk;
                update();
              },
              (error: unknown) => send({ type: "error", message: String(error) })
            );
      }),
      panel.webview.onDidReceiveMessage(async (message: unknown) => {
        if (!message || typeof message !== "object" || !("type" in message)) return;
        const m = message as Record<string, unknown>;
        try {
          if (m.type === "ready") {
            send({ type: "map", layers, warnings, tables: [...tables.keys()] });
            update();
            return;
          }
          if (m.type === "table" && typeof m.kind === "string" && tables.has(m.kind)) {
            active = m.kind;
            page = 0;
            filter = "";
            provinceFilter = undefined;
            update();
            return;
          }
          if (m.type === "page" && Number.isInteger(m.page)) {
            page = m.page as number;
            update();
            return;
          }
          if (m.type === "filter" && typeof m.value === "string") {
            filter = m.value.slice(0, 200);
            provinceFilter = undefined;
            page = 0;
            update();
            return;
          }
          if (m.type === "province" && typeof m.id === "string" && /^\d+$/.test(m.id)) {
            provinceFilter = m.id;
            page = 0;
            update();
            return;
          }
          const table = tables.get(active);
          if (!table) return;
          if (m.type === "source") {
            await vscode.window.showTextDocument(table.doc);
            return;
          }
          if (m.type !== "edit" && m.type !== "save") return;
          if (m.kind !== active)
            throw new Error("The selected table changed. Review the table and try again.");
          if (busy) throw new Error("An edit is still being applied. Try again.");
          busy = true;
          try {
            assertMapRevision(table.doc.version, m.version);
            if (mapConfigInvalidated)
              throw new Error(
                "The map configuration changed selected tables. Reopen Map Tools before editing."
              );
            const currentConfigUri = await find(profile.configPaths[0]);
            if (currentConfigUri?.toString() !== configUri?.toString()) {
              mapConfigInvalidated = true;
              throw new Error(
                "The map configuration changed selected tables. Reopen Map Tools before editing."
              );
            }
            if (configUri) {
              const liveConfig = mapConfigDoc?.getText();
              const nextRefs = liveConfig ? parseMapReferences(liveConfig) : undefined;
              if (
                (nextRefs &&
                  (nextRefs.definition !== references.definition ||
                    nextRefs.adjacency !== references.adjacency)) ||
                (mapConfigDisk !== undefined && (await fingerprint(configUri)) !== mapConfigDisk)
              ) {
                mapConfigInvalidated = true;
                throw new Error(
                  "The map configuration changed selected tables. Reopen Map Tools before editing."
                );
              }
            }
            if ((await fs.realpath(table.doc.uri.fsPath)) !== table.realPath)
              throw new Error("The table path changed. Reopen Map Tools before editing.");
            if ((await fingerprint(table.doc.uri)) !== table.disk)
              throw new Error(
                "The file changed on disk. Resolve the external change in the text editor, then reopen Map Tools."
              );
            const currentConfig = getConfig();
            const authorizedConfig = authorizationKey(currentConfig);
            if (currentConfig.gameId !== config.gameId || !metaFor(currentConfig.gameId).fileTools?.map)
              throw new Error("The game profile changed. Reopen Map Tools before editing.");
            table.writable = await ownsMapFile(table.realPath, currentConfig);
            if (!table.writable || !vscode.workspace.isTrusted)
              throw new Error("This table is read-only. Edit an owned mod in a trusted workspace.");
            if (authorizationKey(getConfig()) !== authorizedConfig)
              throw new Error("The content folders changed. Reopen Map Tools before editing.");
            assertMapRevision(table.doc.version, m.version);
            if (m.type === "save") {
              if (!(await table.doc.save())) throw new Error("The table could not be saved.");
            } else {
              const edit = decodeEdit(m.edit);
              const change = planMapCsvEdit(table.doc.getText(), table.schema, edit);
              const workspaceEdit = new vscode.WorkspaceEdit();
              workspaceEdit.replace(
                table.doc.uri,
                new vscode.Range(table.doc.positionAt(change.start), table.doc.positionAt(change.end)),
                change.text
              );
              if (!(await vscode.workspace.applyEdit(workspaceEdit)))
                throw new Error("VS Code rejected the edit.");
            }
          } finally {
            busy = false;
          }
          update();
        } catch (error) {
          send({ type: "error", message: error instanceof Error ? error.message : String(error) });
          update();
        }
      }),
    ];
    panels.add(panel);
    panel.onDidDispose(() => {
      disposed = true;
      panels.delete(panel);
      subscriptions.forEach((item) => item.dispose());
    });
    panel.webview.options = { enableScripts: true, localResourceRoots: resources };
    panel.webview.html = mapEditorHtml(
      bundleUri(panel.webview, source, "mapEditor"),
      makeNonce(),
      panel.webview.cspSource
    );
  }
  const provider: vscode.CustomTextEditorProvider = {
    async resolveCustomTextEditor(document, panel) {
      try {
        await resolve(document, panel);
      } catch (error) {
        void vscode.window.showErrorMessage(String(error), "Open as Text").then((action) => {
          if (action) void vscode.window.showTextDocument(document);
        });
        panel.dispose();
      }
    },
  };
  return {
    provider,
    async open(uri) {
      if (!metaFor(getConfig().gameId).fileTools?.map) {
        void vscode.window.showInformationMessage("Map tools are not verified for this game.");
        return;
      }
      const panel = vscode.window.createWebviewPanel("px.map", "Map Tools", vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: false,
      });
      try {
        await resolve(undefined, panel, uri);
      } catch (error) {
        panel.dispose();
        void vscode.window.showErrorMessage(String(error));
      }
    },
    dispose() {
      for (const panel of panels) panel.dispose();
    },
  };
}

function decodeEdit(value: unknown): MapCsvEdit {
  if (!value || typeof value !== "object") throw new Error("Invalid table edit.");
  const edit = value as Record<string, unknown>;
  if (
    edit.type === "add" &&
    Array.isArray(edit.cells) &&
    edit.cells.length <= 100 &&
    edit.cells.every((cell) => typeof cell === "string" && cell.length < 10000)
  )
    return { type: "add", cells: edit.cells as string[] };
  if (edit.type === "delete" && Number.isInteger(edit.line))
    return { type: "delete", line: edit.line as number };
  if (
    edit.type === "cell" &&
    Number.isInteger(edit.line) &&
    Number.isInteger(edit.column) &&
    typeof edit.value === "string" &&
    edit.value.length < 10000
  )
    return { type: "cell", line: edit.line as number, column: edit.column as number, value: edit.value };
  throw new Error("Invalid table edit.");
}
