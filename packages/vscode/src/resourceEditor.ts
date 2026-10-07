import * as vscode from "vscode";
import * as fs from "fs/promises";
import * as path from "path";
import type { PxConfig } from "./config";
import { GAME_METAS } from "./gameDetect";
import { resolveProfile } from "@px-lsp/server/games/registry";
import { resourceDeclarationGroups } from "@px-lsp/server/features/resourceDeclarations";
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
const fileKey = (file: string): string =>
  process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file);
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
        const animationSources = new Map<
          string,
          { identity: string; groups: Map<string, Map<string, number>> }
        >();
        const animationAliases = new Map<string, string>();
        const animationKey = (file: string) => animationAliases.get(fileKey(file)) ?? fileKey(file);
        const animationFolders = new Set<string>();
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
          reference: InspectedReference,
          revision: number
        ): Promise<{ file: string; line: number } | undefined> {
          const current = () => {
            if (!revisions.current(revision)) throw new Error("Resource inspection was superseded.");
          };
          const target = reference.field && metadata!.modifierAnimationFields[reference.field];
          if (!target) return undefined;
          const folders = resolveProfile(config.gameId)
            .schema.filter((entry) => entry.kind === target.kind)
            .map((entry) => entry.path);
          const shadowed = new Set<string>();
          for (const root of roots) {
            let winner: { file: string; members: Map<string, number> } | undefined;
            for (const folder of folders) {
              current();
              const pending = [path.join(root, folder)];
              const visited = new Set<string>();
              const candidates: { logical: string; file: string }[] = [];
              while (pending.length) {
                current();
                const directory = pending.pop()!;
                let canonical: string;
                try {
                  canonical = await checkedResource(directory, roots);
                } catch (error) {
                  if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
                  throw error;
                }
                current();
                if (visited.has(fileKey(canonical))) continue;
                visited.add(fileKey(canonical));
                animationFolders.add(directory);
                const entries = await fs.readdir(canonical, { withFileTypes: true });
                current();
                for (const entry of entries) {
                  if (entry.name.startsWith(".")) continue;
                  const logical = path.join(directory, entry.name);
                  if (entry.isDirectory()) pending.push(logical);
                  else if (entry.isFile() && entry.name.toLowerCase().endsWith(".txt"))
                    candidates.push({ logical, file: path.join(canonical, entry.name) });
                  else if (entry.isSymbolicLink()) {
                    const linked = await checkedResource(logical, roots);
                    const stat = await fs.stat(linked);
                    current();
                    if (stat.isDirectory()) pending.push(logical);
                    else if (stat.isFile() && entry.name.toLowerCase().endsWith(".txt"))
                      candidates.push({ logical, file: linked });
                  }
                }
              }
              candidates.sort((a, b) => (a.logical < b.logical ? -1 : a.logical > b.logical ? 1 : 0));
              for (const candidate of candidates) {
                current();
                const relative = path.relative(root, candidate.logical).replace(/\\/g, "/").toLowerCase();
                if (shadowed.has(relative)) continue;
                shadowed.add(relative);
                const file = await checkedResource(candidate.file, roots);
                current();
                const key = fileKey(file);
                animationAliases.set(fileKey(candidate.logical), key);
                const dirty = vscode.workspace.textDocuments.find(
                  (open) =>
                    open.isDirty && open.uri.scheme === "file" && animationKey(open.uri.fsPath) === key
                );
                const stat = dirty ? undefined : await fs.stat(file);
                current();
                if ((stat?.size ?? Buffer.byteLength(dirty!.getText(), "utf8")) > MAX_SOURCE)
                  throw new Error(`Modifier source exceeds the 2 MiB inspection limit: ${candidate.logical}`);
                const identity = dirty ? `buffer:${dirty.version}` : `disk:${stat!.mtimeMs}:${stat!.size}`;
                let cached = animationSources.get(key);
                if (!cached || cached.identity !== identity) {
                  let text: string;
                  if (dirty) text = dirty.getText();
                  else {
                    const handle = await fs.open(file, "r");
                    try {
                      const bytes = Buffer.alloc(MAX_SOURCE + 1);
                      let length = 0;
                      while (length < bytes.length) {
                        current();
                        const read = await handle.read(bytes, length, bytes.length - length, null);
                        current();
                        if (!read.bytesRead) break;
                        length += read.bytesRead;
                      }
                      if (length > MAX_SOURCE)
                        throw new Error(
                          `Modifier source exceeds the 2 MiB inspection limit: ${candidate.logical}`
                        );
                      text = bytes.toString("utf8", 0, length);
                    } finally {
                      await handle.close();
                    }
                  }
                  current();
                  cached = { identity, groups: resourceDeclarationGroups(text) };
                  animationSources.set(key, cached);
                }
                const members = cached.groups.get(target.group);
                if (members) winner = { file, members };
              }
            }
            if (winner) {
              const line = winner.members.get(reference.value);
              return line === undefined ? undefined : { file: winner.file, line };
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
              const declaration =
                reference.kind === "animation" ? await animation(reference, revision) : undefined;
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
                    ? "Modifier definition"
                    : directory
                      ? "Resource folder"
                      : "Resolved resource"
                  : reference.kind === "animation"
                    ? "Modifier definition was not found in the configured group."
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
                  animationSources.delete(animationKey(file));
                  schedule();
                }),
                watcher.onDidCreate(schedule),
                watcher.onDidDelete(schedule)
              );
            }
            for (const folder of animationFolders) {
              const watcher = vscode.workspace.createFileSystemWatcher(
                new vscode.RelativePattern(folder, "*.txt")
              );
              const changed = (changedUri: vscode.Uri) => {
                animationSources.delete(animationKey(changedUri.fsPath));
                schedule();
              };
              watched.push(
                watcher,
                watcher.onDidChange(changed),
                watcher.onDidCreate(changed),
                watcher.onDidDelete(changed)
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
              animationAliases.has(fileKey(event.document.uri.fsPath)) ||
              animationSources.has(animationKey(event.document.uri.fsPath)) ||
              [...known.values()].some((entry) => entry.file === event.document.uri.fsPath)
            ) {
              animationSources.delete(animationKey(event.document.uri.fsPath));
              schedule();
            }
          }),
          vscode.workspace.onDidCloseTextDocument((closed) => {
            if (animationSources.delete(animationKey(closed.uri.fsPath))) schedule();
          }),
          view.webview.onDidReceiveMessage(async (message: AppToHost) => {
            if (!message || typeof message !== "object") return;
            try {
              if (message.type === "ready" || message.type === "refresh") {
                if (message.type === "refresh") animationSources.clear();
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
          animationAliases.clear();
          animationFolders.clear();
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
