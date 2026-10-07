import * as vscode from "vscode";
import * as fs from "fs/promises";
import * as path from "path";
import type { PxConfig } from "./config";
import { GAME_METAS } from "./gameDetect";
import { resolveProfile } from "@px-lsp/server/games/registry";
import { parseScript } from "@px-lsp/server/parser";
import { inspectResource, PreviewRevision, type InspectedReference } from "./resourceInspection";
import { resourcePreviewHtml } from "./webviews/resourcePreview/html";
import type { AppToHost, HostToApp, ResourceRow } from "./webviews/resourcePreview/messages";
import { bundleUri, watchBundle, webviewSource } from "./webviews/devReload";
import { makeNonce } from "./webviews/nonce";
import { GuiTextureCache, THUMBNAIL_MAX_DIM } from "./webviews/guiEditor/textureCache";
import { decodePoolAvailable } from "./webviews/guiEditor/decodePool";

const MAX_SOURCE = 2 * 1024 * 1024;
const TEXTURE = /\.(dds|png|jpg|jpeg|tga|bmp)$/i;
const MEDIA = /\.(ttf|otf|wav|ogg|mp3|bank|bk2)$/i;
const MESH = /\.(mesh|anim|asset)$/i;
const inside = (root: string, file: string): boolean => {
  const relative = path.relative(root, file);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};

/** Canonical containment applies again before each open/decode, including symlinks. */
export async function checkedResource(file: string, roots: readonly string[]): Promise<string> {
  const realFile = await fs.realpath(file);
  for (const root of roots) {
    try {
      if (inside(await fs.realpath(root), realFile)) return realFile;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error("This resource resolves outside the configured content folders.");
}

export function createResourceTools(
  context: vscode.ExtensionContext,
  getConfig: () => PxConfig
): { open(uri?: vscode.Uri): Promise<void> } {
  return {
    async open(requested) {
      let panel: vscode.WebviewPanel | undefined;
      try {
        const config = getConfig();
        const metadata = GAME_METAS[config.gameId]?.fileTools;
        if (!metadata)
          throw new Error("Resource inspection is not verified for this game. Open the source as text.");
        const uri = requested ?? vscode.window.activeTextEditor?.document.uri;
        if (
          !uri ||
          uri.scheme !== "file" ||
          !metadata.textExtensions.includes(path.extname(uri.fsPath).toLowerCase())
        )
          throw new Error("Open a supported resource text file first.");
        const roots = [
          ...new Set(
            [
              config.modPath,
              ...[...(config.workspaceMods ?? [])].reverse(),
              ...[...config.parentPaths].reverse(),
              config.gamePath,
            ].filter((root): root is string => !!root)
          ),
        ];
        await checkedResource(uri.fsPath, roots);
        const document = await vscode.workspace.openTextDocument(uri);
        const source = webviewSource(context);
        panel = vscode.window.createWebviewPanel(
          "px.resourcePreview",
          "Resource Inspection",
          vscode.ViewColumn.Active,
          { enableScripts: true }
        );
        const view = panel;
        let cache: GuiTextureCache | undefined = new GuiTextureCache(context.globalStorageUri.fsPath, {
          modPath: config.modPath,
          gamePath: config.gamePath,
        });
        const revisions = new PreviewRevision();
        let page = 0,
          timeout: ReturnType<typeof setTimeout> | undefined;
        let watched: vscode.Disposable[] = [];
        let known = new Map<string, { file: string; row: ResourceRow; directory: boolean }>();
        let latestRevision = 0;
        const animationSources = new Map<string, { version: number; definitions: Map<string, number> }>();
        let disposed = false;
        const send = (message: HostToApp) =>
          disposed ? Promise.resolve(false) : view.webview.postMessage(message);
        async function find(value: string): Promise<string | undefined> {
          const relative = value.replace(/\\/g, "/");
          if (path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative) || relative.split("/").includes(".."))
            return undefined;
          const owner = roots.find((root) => inside(root, uri!.fsPath));
          if (!owner) return undefined;
          const local = path.relative(owner, path.dirname(uri!.fsPath));
          for (const root of roots) {
            for (const folder of relative.includes("/")
              ? [root, path.join(root, local)]
              : [path.join(root, local)]) {
              const target = path.join(folder, relative);
              try {
                return await checkedResource(target, roots);
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
              }
            }
          }
          return undefined;
        }
        async function animation(
          reference: InspectedReference
        ): Promise<{ file: string; line: number } | undefined> {
          const kind = metadata!.modifierAnimationFields[Object.keys(metadata!.modifierAnimationFields)[0]];
          const folders = resolveProfile(config.gameId)
            .schema.filter((entry) => entry.kind === kind)
            .map((entry) => entry.path);
          for (const root of roots)
            for (const folder of folders) {
              let entries: string[];
              try {
                entries = (await fs.readdir(await checkedResource(path.join(root, folder), roots)))
                  .filter((file) => file.endsWith(".txt"))
                  .sort()
                  .slice(0, 30);
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
                throw error;
              }
              for (const entry of entries) {
                const file = await checkedResource(path.join(root, folder, entry), roots);
                if ((await fs.stat(file)).size > MAX_SOURCE) continue;
                const other = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
                let cached = animationSources.get(file);
                if (!cached || cached.version !== other.version) {
                  cached = { version: other.version, definitions: new Map() };
                  for (const declaration of parseScript(other.getText()).root.statements) {
                    if (declaration.kind === "assignment")
                      cached.definitions.set(
                        declaration.key.text,
                        other.positionAt(declaration.range.start).line
                      );
                  }
                  animationSources.set(file, cached);
                }
                const line = cached.definitions.get(reference.value);
                if (line !== undefined) return { file, line };
              }
            }
          return undefined;
        }
        async function refresh(): Promise<void> {
          const revision = revisions.next();
          latestRevision = revision;
          try {
            await checkedResource(uri!.fsPath, roots);
            const text = document.getText(),
              version = document.version;
            if (text.length > MAX_SOURCE)
              throw new Error("Resource source is limited to 2 MiB. Open this file as text.");
            const inspection = inspectResource(
              text,
              /\.(shader|fxh)$/i.test(uri!.fsPath),
              Object.keys(metadata!.modifierAnimationFields)
            );
            if (/\.(lines|vertical_borders)$/i.test(uri!.fsPath))
              inspection.warnings.push(
                "Texture and property inspection does not reproduce the game's line or border rendering."
              );
            const next = new Map<string, { file: string; row: ResourceRow; directory: boolean }>();
            const rows: ResourceRow[] = [];
            let more = false;
            for (const reference of inspection.references) {
              const id = `r${rows.length}`;
              const declaration = reference.kind === "animation" ? await animation(reference) : undefined;
              const file =
                declaration?.file ?? (reference.kind === "path" ? await find(reference.value) : undefined);
              const directory = file ? (await fs.stat(file)).isDirectory() : false;
              const preview: ResourceRow["preview"] = !file
                ? "missing"
                : directory
                  ? "source"
                  : TEXTURE.test(file)
                    ? "texture"
                    : MEDIA.test(file)
                      ? "media"
                      : MESH.test(file)
                        ? "mesh"
                        : "source";
              const row: ResourceRow = {
                id,
                value: reference.value,
                line: declaration?.line ?? reference.line,
                status: file
                  ? reference.kind === "animation"
                    ? "Animation definition"
                    : directory
                      ? "Resource folder"
                      : "Resolved resource"
                  : reference.kind === "animation"
                    ? "Animation definition was not found in the first 30 text files per definition folder."
                    : "Resource was not found.",
                preview,
              };
              rows.push(row);
              if (file) next.set(id, { file, row, directory });
              if (file && directory && /\.skin$/i.test(uri!.fsPath)) {
                const overlay = new Map<string, string>();
                for (const root of roots) {
                  const folder = path.join(root, reference.value);
                  try {
                    const checkedFolder = await checkedResource(folder, roots);
                    for (const entry of (await fs.readdir(checkedFolder)).filter((name) =>
                      TEXTURE.test(name)
                    )) {
                      if (!overlay.has(entry.toLowerCase()))
                        overlay.set(
                          entry.toLowerCase(),
                          await checkedResource(path.join(checkedFolder, entry), roots)
                        );
                    }
                  } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
                  }
                }
                const listed = [...overlay.keys()].sort();
                const current = listed.slice(page * 40, (page + 1) * 40);
                for (const entry of current) {
                  const asset = overlay.get(entry)!;
                  const child: ResourceRow = {
                    id: `r${rows.length}`,
                    value: `${reference.value}/${path.basename(asset)}`,
                    line: reference.line,
                    status: "Skin texture",
                    preview: "texture",
                  };
                  rows.push(child);
                  next.set(child.id, { file: asset, row: child, directory: false });
                }
                if (listed.length > 40)
                  inspection.warnings.push(
                    `Skin folder contains ${listed.length} textures. This page shows up to 40.`
                  );
                more ||= listed.length > (page + 1) * 40;
              }
            }
            if (!revisions.current(revision) || document.version !== version) return;
            known = next;
            watched.forEach((watcher) => watcher.dispose());
            watched = [];
            for (const file of new Set([uri!.fsPath, ...[...known.values()].map((entry) => entry.file)])) {
              const watcher = vscode.workspace.createFileSystemWatcher(
                new vscode.RelativePattern(path.dirname(file), path.basename(file))
              );
              watched.push(
                watcher,
                watcher.onDidChange(() => {
                  cache?.invalidateFile(file);
                  schedule();
                }),
                watcher.onDidCreate(schedule),
                watcher.onDidDelete(schedule)
              );
            }
            view.webview.options = {
              enableScripts: true,
              localResourceRoots: [
                source.root,
                vscode.Uri.file(cache!.cacheDir),
                ...[...known.values()]
                  .filter((entry) => !entry.directory && !/\.dds$/i.test(entry.file))
                  .map((entry) => vscode.Uri.file(entry.file)),
              ],
            };
            await send({
              type: "inspection",
              revision,
              title: path.basename(uri!.fsPath),
              dirty: document.isDirty,
              properties: inspection.properties,
              resources: rows,
              warnings: inspection.warnings,
              page,
              more,
            });
          } catch (error) {
            if (revisions.current(revision)) {
              known.clear();
              await send({ type: "error", message: error instanceof Error ? error.message : String(error) });
            }
          }
        }
        function schedule(): void {
          revisions.next();
          if (timeout) clearTimeout(timeout);
          timeout = setTimeout(() => {
            void refresh();
          }, 180);
        }
        const subscriptions: vscode.Disposable[] = [
          vscode.workspace.onDidChangeTextDocument((event) => {
            if (
              event.document === document ||
              [...known.values()].some((entry) => entry.file === event.document.uri.fsPath)
            )
              schedule();
          }),
          view.webview.onDidReceiveMessage(async (message: AppToHost) => {
            if (!message || typeof message !== "object") return;
            try {
              if (message.type === "ready" || message.type === "refresh") {
                if (message.type === "refresh")
                  for (const resource of known.values()) cache?.invalidateFile(resource.file);
                await refresh();
                return;
              }
              if (message.type === "source") {
                await checkedResource(uri!.fsPath, roots);
                await vscode.window.showTextDocument(document);
                return;
              }
              if (
                message.type === "page" &&
                Number.isInteger(message.page) &&
                message.page >= 0 &&
                message.page <= 10000
              ) {
                page = message.page;
                await refresh();
                return;
              }
              if (
                (message.type !== "open" && message.type !== "thumbnail") ||
                message.revision !== latestRevision ||
                !revisions.current(message.revision)
              )
                return;
              const target = known.get(message.id);
              if (!target) return;
              const file = await checkedResource(target.file, roots);
              if (message.type === "open") {
                if (target.directory)
                  await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(file));
                else if (target.row.preview === "media")
                  await vscode.commands.executeCommand("px.openMediaPreview", vscode.Uri.file(file));
                else if (target.row.preview === "mesh")
                  await vscode.commands.executeCommand("px.openMeshPreview", vscode.Uri.file(file));
                else if (target.row.preview === "texture")
                  await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(file));
                else
                  await vscode.window.showTextDocument(vscode.Uri.file(file), {
                    selection: new vscode.Range(target.row.line, 0, target.row.line, 0),
                  });
              } else if (target.row.preview === "texture" && cache) {
                if ((await fs.stat(file)).size > 16 * 1024 * 1024) {
                  await send({
                    type: "thumbnail",
                    revision: message.revision,
                    id: message.id,
                    error:
                      "Texture exceeds the 16 MiB thumbnail limit. Open the resource for its full viewer.",
                  });
                  return;
                }
                if (/\.dds$/i.test(file) && !decodePoolAvailable()) {
                  await send({
                    type: "thumbnail",
                    revision: message.revision,
                    id: message.id,
                    error: "Texture worker is unavailable. Open the resource to inspect it.",
                  });
                  return;
                }
                const image = await cache.resolveFileAsync(file, THUMBNAIL_MAX_DIM);
                if (!revisions.current(message.revision)) return;
                await send({
                  type: "thumbnail",
                  revision: message.revision,
                  id: message.id,
                  ...(image
                    ? { uri: view.webview.asWebviewUri(vscode.Uri.file(image)).toString() }
                    : { error: "Texture preview could not be decoded." }),
                });
              }
            } catch (error) {
              await send({ type: "error", message: error instanceof Error ? error.message : String(error) });
            }
          }),
          watchBundle(source, "resourcePreview", view, () => {
            view.webview.html = resourcePreviewHtml(
              bundleUri(view.webview, source, "resourcePreview"),
              makeNonce(),
              view.webview.cspSource
            );
          }),
        ];
        view.onDidDispose(() => {
          disposed = true;
          revisions.dispose();
          if (timeout) clearTimeout(timeout);
          watched.forEach((watcher) => watcher.dispose());
          subscriptions.forEach((subscription) => subscription.dispose());
          known.clear();
          animationSources.clear();
          cache = undefined;
        });
        context.subscriptions.push(view);
        view.webview.options = {
          enableScripts: true,
          localResourceRoots: [source.root, vscode.Uri.file(cache.cacheDir)],
        };
        view.webview.html = resourcePreviewHtml(
          bundleUri(view.webview, source, "resourcePreview"),
          makeNonce(),
          view.webview.cspSource
        );
      } catch (error) {
        panel?.dispose();
        void vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
