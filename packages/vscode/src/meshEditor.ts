import * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import type { LanguageClient } from "vscode-languageclient/node";
import {
  meshPreviewRequest,
  meshUsagesRequest,
  type MeshPreviewResult,
  type MeshPreviewScene,
  type MeshSource,
  type MeshUsagesResult,
} from "@px-lsp/protocol/meshPreview";
import type { PxConfig } from "./config";
import { containsPath, samePath, targetUri } from "./commandTargets";
import { metaFor } from "./meta";
import { GuiTextureCache } from "./webviews/guiEditor/textureCache";
import { meshPreviewHtml } from "./webviews/meshPreview/html";
import type { AppToHost, HostToApp, MeshSide } from "./webviews/meshPreview/messages";
import { bundleUri, watchBundle, webviewSource } from "./webviews/devReload";
import { makeNonce } from "./webviews/nonce";

type GetClient = () => LanguageClient | undefined;
type GetConfig = () => PxConfig;
const VIEW_TYPE = "px.meshPreview";
const MAX_PNG_BYTES = 32 * 1024 * 1024;
const PREVIEW_FILE = /\.(mesh|anim|asset|particle2)$/i;

function previewSelection(arg: unknown): { name?: string; animation?: string } {
  if (!arg || typeof arg !== "object" || arg instanceof vscode.Uri) return {};
  const target = arg as { name?: unknown; animation?: unknown; pxKey?: unknown };
  return {
    ...(typeof target.name === "string"
      ? { name: target.name }
      : typeof target.pxKey === "string"
        ? { name: target.pxKey }
        : {}),
    ...(typeof target.animation === "string" ? { animation: target.animation } : {}),
  };
}

class MeshDocument implements vscode.CustomDocument {
  constructor(public readonly uri: vscode.Uri) {}
  dispose(): void {}
}

/** The binary document stays read-only. All decoding is requested from the server. */
export class MeshPreviewProvider implements vscode.CustomReadonlyEditorProvider<MeshDocument> {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly getClient: GetClient,
    private readonly getConfig: GetConfig
  ) {}

  async openCustomDocument(uri: vscode.Uri): Promise<MeshDocument> {
    return new MeshDocument(uri);
  }

  async resolveCustomEditor(
    document: MeshDocument,
    panel: vscode.WebviewPanel,
    token: vscode.CancellationToken
  ): Promise<void> {
    new MeshPreviewHost(this.context, document.uri, panel, this.getClient, this.getConfig, token);
  }
}

export function createMeshTools(
  context: vscode.ExtensionContext,
  getClient: GetClient,
  getConfig: GetConfig
): {
  provider: vscode.CustomReadonlyEditorProvider<MeshDocument>;
  open(arg?: unknown): Promise<void>;
  dispose(): void;
} {
  return {
    provider: new MeshPreviewProvider(context, getClient, getConfig),
    async open(arg?: unknown): Promise<void> {
      try {
        const cfg = getConfig();
        if (!metaFor(cfg.gameId).meshPreview) {
          void vscode.window.showInformationMessage(
            `3D preview is not supported for ${metaFor(cfg.gameId).name}.`
          );
          return;
        }
        let uri = targetUri(arg);
        if (arg === undefined && (!uri || !PREVIEW_FILE.test(uri.path))) {
          uri = (
            await vscode.window.showOpenDialog({
              title: "Choose a 3D file",
              canSelectMany: false,
              filters: { "Paradox 3D files": ["mesh", "anim", "asset", "particle2"] },
            })
          )?.[0];
        }
        if (!uri) return;
        if (uri.scheme !== "file" || !PREVIEW_FILE.test(uri.path)) {
          void vscode.window.showInformationMessage(
            "Choose a local .mesh, .anim, .asset or .particle2 file."
          );
          return;
        }
        const selection = previewSelection(arg);
        if (!/\.asset$/i.test(uri.path) && !selection.name && !selection.animation) {
          await vscode.commands.executeCommand("vscode.openWith", uri, VIEW_TYPE);
        } else {
          const panel = vscode.window.createWebviewPanel(
            VIEW_TYPE,
            `3D: ${path.basename(uri.fsPath)}`,
            vscode.ViewColumn.Active,
            { enableScripts: true, retainContextWhenHidden: true }
          );
          new MeshPreviewHost(context, uri, panel, getClient, getConfig, undefined, selection);
        }
      } catch (error) {
        void vscode.window.showErrorMessage(`3D preview: ${errorText(error)}`);
      }
    },
    dispose() {},
  };
}

export function registerMeshPreview(
  context: vscode.ExtensionContext,
  getClient: GetClient,
  getConfig: GetConfig
): void {
  const tools = createMeshTools(context, getClient, getConfig);
  const updateSupport = () => {
    void vscode.commands.executeCommand(
      "setContext",
      "px.meshPreviewSupported",
      !!metaFor(getConfig().gameId).meshPreview
    );
  };
  updateSupport();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(updateSupport),
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, tools.provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.commands.registerCommand("px.openMeshPreview", (arg?: unknown) => tools.open(arg))
  );
}

class MeshPreviewHost {
  private readonly disposables: vscode.Disposable[] = [];
  private watchers: vscode.Disposable[] = [];
  private readonly textures: GuiTextureCache;
  private scenes: Partial<Record<MeshSide, MeshPreviewScene>> = {};
  /** Failed reloads keep these files watched so a re-export can recover automatically. */
  private readonly sceneDependencies: Partial<Record<MeshSide, string[]>> = {};
  private choices: NonNullable<MeshPreviewResult["choices"]> = [];
  private usages: MeshSource[] = [];
  private readonly requests: Partial<Record<MeshSide, vscode.CancellationTokenSource>> = {};
  private readonly revisions: Record<MeshSide, number> = { current: 0, vanilla: 0 };
  private dependencies = new Set<string>();
  private selectedName: string | undefined;
  private selectedKind: string | undefined;
  private selectedAnimation: string | undefined;
  private selectedMeshUri: string | undefined;
  private compare = false;
  private ready = false;
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    context: vscode.ExtensionContext,
    private readonly uri: vscode.Uri,
    private readonly panel: vscode.WebviewPanel,
    private readonly getClient: GetClient,
    private readonly getConfig: GetConfig,
    token?: vscode.CancellationToken,
    selection: { name?: string; animation?: string } = {}
  ) {
    this.selectedName = selection.name;
    this.selectedAnimation = selection.animation;
    panel.title = `3D: ${path.basename(uri.fsPath)}`;
    const cfg = getConfig();
    this.textures = new GuiTextureCache(context.globalStorageUri.fsPath, cfg);
    const source = webviewSource(context);
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [source.root, vscode.Uri.file(this.textures.cacheDir)],
    };
    const render = () => {
      this.ready = false;
      this.invalidate("current");
      this.invalidate("vanilla");
      panel.webview.html = meshPreviewHtml({
        nonce: makeNonce(),
        scriptSrc: bundleUri(panel.webview, source, "meshPreview"),
        cspSource: panel.webview.cspSource,
      });
    };
    this.disposables.push(
      panel.webview.onDidReceiveMessage((message: AppToHost) => {
        return this.receive(message).catch((error: unknown) => {
          if (!this.disposed) void vscode.window.showErrorMessage(`3D preview: ${errorText(error)}`);
        });
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (this.dependencies.has(fileKey(event.document.uri))) this.scheduleRefresh();
      }),
      vscode.workspace.onDidChangeConfiguration(() => this.scheduleRefresh()),
      watchBundle(source, "meshPreview", panel, render),
      panel.onDidDispose(() => this.dispose())
    );
    if (token) this.disposables.push(token.onCancellationRequested(() => this.dispose()));
    this.watchDependencies();
    render();
  }

  private post(message: HostToApp): Thenable<boolean> | undefined {
    if (!this.disposed && this.ready) return this.panel.webview.postMessage(message);
    return undefined;
  }

  private client(): LanguageClient {
    if (!metaFor(this.getConfig().gameId).meshPreview)
      throw new Error("3D preview is not supported for the active game.");
    const client = this.getClient();
    if (!client?.isRunning())
      throw new Error("The language server is not ready. Start it, then refresh the 3D preview.");
    return client;
  }

  private invalidate(side: MeshSide): number {
    this.requests[side]?.cancel();
    this.requests[side]?.dispose();
    delete this.requests[side];
    return ++this.revisions[side];
  }

  private scheduleRefresh(): void {
    this.invalidate("current");
    this.invalidate("vanilla");
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), 150);
  }

  private async refresh(manual = false): Promise<void> {
    clearTimeout(this.timer);
    this.invalidate("current");
    this.invalidate("vanilla");
    this.usages = [];
    if (manual) {
      try {
        const files = Object.values(this.scenes).flatMap((scene) =>
          sceneTextures(scene).flatMap(({ texture }) => (texture.fsPath ? [texture.fsPath] : []))
        );
        for (const file of new Set(files)) this.textures.invalidateFile(file);
      } catch (error) {
        await this.post({
          type: "error",
          side: "current",
          message: `Texture refresh failed: ${errorText(error)}`,
        });
        return;
      }
    }
    if (!this.ready || this.disposed) return;
    await Promise.all([
      this.load("current"),
      ...(this.compare && this.canCompareSelection() ? [this.load("vanilla")] : []),
    ]);
  }

  private canCompareSelection(): boolean {
    return (
      /\.(mesh|particle2)$/i.test(this.uri.path) || this.selectedName !== undefined || !!this.selectedMeshUri
    );
  }

  private async load(side: MeshSide): Promise<void> {
    const revision = this.invalidate(side);
    const token = new vscode.CancellationTokenSource();
    this.requests[side] = token;
    const current = () =>
      !this.disposed &&
      this.ready &&
      revision === this.revisions[side] &&
      (side === "current" || this.compare);
    await this.post({ type: "loading", side });
    try {
      const result = await this.client().sendRequest<MeshPreviewResult>(
        meshPreviewRequest,
        {
          uri: this.uri.toString(),
          ...(this.selectedName === undefined ? {} : { name: this.selectedName }),
          ...(this.selectedKind === undefined ? {} : { kind: this.selectedKind }),
          ...(this.selectedAnimation === undefined ? {} : { animation: this.selectedAnimation }),
          ...(this.selectedMeshUri === undefined ? {} : { meshUri: this.selectedMeshUri }),
          ...(side === "vanilla" ? { vanilla: true } : {}),
        },
        token.token
      );
      if (!current()) return;
      if (result.dependencies) {
        this.sceneDependencies[side] = [
          ...new Set([...(this.sceneDependencies[side] ?? []), ...result.dependencies]),
        ];
      }
      if (result.meshRequired) {
        if (side === "current") this.choices = result.choices ?? [];
        delete this.scenes[side];
        this.watchDependencies();
        if (side === "current" && this.choices.length)
          await this.post({ type: "choices", choices: this.choices });
        await this.post({
          type: "error",
          side,
          message: result.error ?? "Choose a model for this animation.",
          meshRequired: true,
        });
        return;
      }
      if (side === "current" && result.choices && !result.scene) {
        this.choices = result.choices;
        this.selectedName = undefined;
        this.selectedKind = undefined;
        this.selectedMeshUri = undefined;
        delete this.scenes.current;
        this.sceneDependencies.current = result.dependencies ?? [];
        this.invalidate("vanilla");
        delete this.scenes.vanilla;
        delete this.sceneDependencies.vanilla;
        this.watchDependencies();
        await this.post({ type: "choices", choices: result.choices });
        if (this.compare)
          await this.post({
            type: "error",
            side: "vanilla",
            message: "Choose an asset definition before comparing with vanilla.",
          });
        if (result.error) throw new Error(result.error);
        return;
      }
      if (result.error) throw new Error(result.error);
      if (result.choices?.length && !result.scene)
        throw new Error("Choose a current asset definition before comparing with vanilla.");
      if (!result.scene) throw new Error("The server returned no 3D scene.");
      const scene = structuredClone(result.scene);
      await Promise.all(
        sceneTextures(scene).map(async ({ texture, warnings }) => {
          if (!texture.fsPath) return;
          try {
            const png = await this.textures.resolveFileAsync(texture.fsPath, 2048);
            if (png) texture.imageUri = this.panel.webview.asWebviewUri(vscode.Uri.file(png)).toString();
            else texture.error = "Texture could not be decoded for preview";
          } catch (error) {
            texture.error = `Texture could not be decoded for preview: ${errorText(error)}`;
          }
          if (texture.error) {
            warnings.push({ kind: "unsupported", message: `${texture.slot}: ${texture.error}` });
          }
        })
      );
      if (!current()) return;
      this.scenes[side] = scene;
      if (side === "current") {
        if (
          this.selectedAnimation &&
          !scene.animations?.some((animation) => animation.id === this.selectedAnimation) &&
          scene.animation?.id !== this.selectedAnimation
        ) {
          scene.warnings.push({
            kind: "missing",
            message: `Animation '${this.selectedAnimation}' is no longer available. Choose another animation.`,
          });
          this.selectedAnimation = undefined;
        } else if (/\.anim$/i.test(this.uri.path) && scene.animation) {
          this.selectedAnimation = scene.animation.id;
        }
      }
      this.sceneDependencies[side] = sceneDependencyUris(scene);
      const autoSelected =
        side === "current" &&
        this.selectedName === undefined &&
        !!scene.source?.name &&
        /\.(asset|anim)$/i.test(this.uri.path);
      if (side === "current" && scene.source?.name && /\.(asset|anim)$/i.test(this.uri.path))
        this.selectedName = scene.source.name;
      if (
        side === "current" &&
        /\.anim$/i.test(this.uri.path) &&
        !this.selectedMeshUri &&
        scene.source &&
        /\.asset$/i.test(vscode.Uri.parse(scene.source.uri).path)
      )
        this.selectedMeshUri = scene.source.uri;
      this.watchDependencies();
      await this.post({ type: "scene", scene, side });
      if (current() && autoSelected && this.compare) await this.load("vanilla");
    } catch (error) {
      if (current()) {
        delete this.scenes[side];
        this.watchDependencies();
        await this.post({ type: "error", side, message: errorText(error) });
      }
    } finally {
      if (this.requests[side] === token) delete this.requests[side];
      token.dispose();
    }
  }

  private async receive(message: AppToHost): Promise<void> {
    if (this.disposed || !message || typeof message !== "object") return;
    switch (message.type) {
      case "ready":
        this.ready = true;
        await this.refresh();
        break;
      case "refresh":
        await this.refresh(true);
        break;
      case "choose":
        if (
          typeof message.name !== "string" ||
          (message.kind !== undefined && typeof message.kind !== "string") ||
          !this.choices.some(
            (choice) =>
              choice.name === message.name &&
              (message.kind === undefined || choice.kind === message.kind) &&
              choice.animation === message.animation &&
              (/\.anim$/i.test(this.uri.path)
                ? choice.source.uri === message.meshUri
                : message.meshUri === undefined)
          )
        )
          return;
        this.selectedName = message.name;
        this.selectedKind = message.kind;
        this.selectedMeshUri = message.meshUri;
        this.selectedAnimation = message.animation ?? this.selectedAnimation;
        this.scenes = {};
        delete this.sceneDependencies.current;
        delete this.sceneDependencies.vanilla;
        this.watchDependencies();
        await this.refresh();
        break;
      case "animation":
        if (
          message.id !== undefined &&
          (typeof message.id !== "string" ||
            !this.scenes.current?.animations?.some((animation) => animation.id === message.id))
        )
          return;
        if (!this.scenes.current) return;
        this.selectedAnimation = message.id;
        await this.refresh();
        break;
      case "chooseMesh": {
        if (!/\.anim$/i.test(this.uri.path)) return;
        const revision = this.revisions.current;
        const uri = (
          await vscode.window.showOpenDialog({
            title: "Choose a model for this animation",
            canSelectMany: false,
            filters: { "Paradox models": ["mesh", "asset"] },
          })
        )?.[0];
        if (!uri || this.disposed || revision !== this.revisions.current) return;
        if (uri.scheme !== "file" || !/\.(mesh|asset)$/i.test(uri.path)) {
          void vscode.window.showInformationMessage("Choose a local .mesh or .asset file.");
          return;
        }
        this.selectedMeshUri = uri.toString();
        this.selectedName = undefined;
        this.selectedKind = undefined;
        this.choices = [];
        this.scenes = {};
        delete this.sceneDependencies.current;
        delete this.sceneDependencies.vanilla;
        this.watchDependencies();
        await this.refresh();
        break;
      }
      case "compare":
        if (typeof message.enabled !== "boolean") return;
        this.compare = message.enabled;
        this.invalidate("vanilla");
        delete this.scenes.vanilla;
        delete this.sceneDependencies.vanilla;
        this.watchDependencies();
        if (this.compare && this.canCompareSelection()) await this.load("vanilla");
        break;
      case "openFile":
        await this.openFile(message);
        break;
      case "openSource": {
        const source = this.sources().find((source) => sameSource(source, message.source));
        if (source) await this.openSource(source);
        break;
      }
      case "openTexture": {
        if (!validSide(message.side)) return;
        if (message.particle !== undefined && message.particle !== true) return;
        if (message.particle && message.partId !== undefined) return;
        const scene = this.scenes[message.side];
        const texture = (
          message.particle
            ? scene?.particles?.textures
            : scene?.parts.find((part) => part.id === message.partId)?.textures
        )?.find((texture) => texture.slot === message.slot);
        if (texture?.fsPath) {
          const uri = vscode.Uri.file(texture.fsPath);
          await vscode.commands.executeCommand(
            /\.dds$/i.test(uri.path) ? "vscode.openWith" : "vscode.open",
            uri,
            ...(/\.dds$/i.test(uri.path) ? ["px.ddsPreview"] : [])
          );
        }
        break;
      }
      case "usages": {
        if (!validSide(message.side) || !this.scenes[message.side]) return;
        const revision = this.revisions[message.side];
        const result = await this.client().sendRequest<MeshUsagesResult>(meshUsagesRequest, {
          uri: this.uri.toString(),
          name: this.selectedName,
          vanilla: message.side === "vanilla",
        });
        if (this.disposed || revision !== this.revisions[message.side]) return;
        this.usages = result.sources;
        await this.post({ type: "usages", result });
        break;
      }
      case "savePng":
        await this.savePng(message.dataUrl);
        break;
    }
  }

  private sources(): MeshSource[] {
    return [
      ...this.choices.map((choice) => choice.source),
      ...this.usages,
      ...Object.values(this.scenes).flatMap((scene) => [
        ...(scene.source ? [scene.source] : []),
        ...(scene.animations ?? []).flatMap((animation) => (animation.source ? [animation.source] : [])),
        ...(scene.particles ? [scene.particles.source] : []),
        ...(scene.particles?.nodes.map((node) => node.source) ?? []),
        ...scene.parts.flatMap((part) => (part.source ? [part.source] : [])),
        ...scene.attachments.flatMap((attachment) => (attachment.source ? [attachment.source] : [])),
      ]),
    ];
  }

  private async openFile(message: Extract<AppToHost, { type: "openFile" }>): Promise<void> {
    if (!validSide(message.side)) return;
    const scene = this.scenes[message.side];
    if (message.partId !== undefined && typeof message.partId !== "string") return;
    if (message.slot !== undefined && typeof message.slot !== "string") return;
    if (message.partId !== undefined && message.slot === undefined) return;
    const texture =
      message.slot === undefined
        ? undefined
        : (message.partId === undefined
            ? scene?.particles?.textures
            : scene?.parts.find((part) => part.id === message.partId)?.textures
          )?.find((texture) => texture.slot === message.slot);
    if (message.slot !== undefined && !texture) return;

    const files: (vscode.QuickPickItem & { uri: vscode.Uri })[] = [];
    const add = (uri: vscode.Uri, role: string, origin?: string) => {
      if (uri.scheme !== "file") return;
      const description = `${role}${origin ? ` (${origin})` : ""}`;
      const existing = files.find((file) => samePath(file.uri.fsPath, uri.fsPath));
      if (existing) existing.description += `, ${description}`;
      else files.push({ label: path.basename(uri.fsPath), description, detail: uri.fsPath, uri });
    };
    add(this.uri, "Original file");
    if (scene?.mesh.fsPath) {
      add(vscode.Uri.file(scene.mesh.fsPath), scene.particles ? "Effect" : "Model", scene.mesh.origin);
    }
    if (scene?.source) add(vscode.Uri.parse(scene.source.uri), "Source");
    const animation = scene?.animations?.find((animation) => animation.id === scene.animation?.id);
    if (animation?.resource.fsPath) {
      add(vscode.Uri.file(animation.resource.fsPath), "Active animation", animation.resource.origin);
    }
    if (texture?.fsPath) add(vscode.Uri.file(texture.fsPath), `Texture: ${texture.slot}`, texture.origin);
    if (!files.length) return;
    const file =
      files.length === 1
        ? files[0]
        : await vscode.window.showQuickPick(files, {
            title: "Choose file to open or edit",
            matchOnDescription: true,
            matchOnDetail: true,
          });
    if (!file || !files.includes(file) || this.disposed) return;

    type Action = vscode.QuickPickItem & { action: "edit" | "reveal" | "copy" | "external" | "setup" };
    const actions: Action[] = [];
    const binary = /\.(mesh|anim)$/i.test(file.uri.path);
    if (/\.(asset|particle2)$/i.test(file.uri.path)) {
      actions.push({
        label: "Edit source in VS Code",
        detail: /\.particle2$/i.test(file.uri.path)
          ? "Edit the text. For graphical editing, use the in-game Particle Editor and its Open action."
          : "Edit model, material and animation definitions.",
        action: "edit",
      });
    }
    const reveal: Action = {
      label: binary ? "Reveal file for import" : "Reveal file",
      ...(binary
        ? { detail: "Use io_pdx_mesh in Blender or Maya. Import the matching model before its animation." }
        : {}),
      action: "reveal",
    };
    const external: Action = {
      label: "Open with system default app",
      detail: "Requires a default app associated with this file type that supports its actual format.",
      action: "external",
    };
    if (/\.dds$/i.test(file.uri.path)) actions.push(external, reveal);
    else actions.push(reveal, external);
    actions.push({ label: "Copy file path", action: "copy" });
    if (binary) actions.push({ label: "Blender / Maya importer setup", action: "setup" });
    const action = await vscode.window.showQuickPick(actions, { title: file.label, matchOnDetail: true });
    if (!action || !actions.includes(action) || this.disposed) return;
    switch (action.action) {
      case "edit":
        await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file.uri));
        break;
      case "reveal":
        await vscode.commands.executeCommand("revealFileInOS", file.uri);
        break;
      case "copy":
        await vscode.env.clipboard.writeText(file.uri.fsPath);
        break;
      case "external":
        await this.openExternal(file.uri);
        break;
      case "setup":
        if (
          !(await vscode.env.openExternal(
            vscode.Uri.parse("https://github.com/ross-g/io_pdx_mesh#installation")
          ))
        ) {
          void vscode.window.showErrorMessage("Could not open the Blender / Maya importer setup page.");
        }
        break;
    }
  }

  private async openExternal(uri: vscode.Uri): Promise<void> {
    let failure = `Could not open ${path.basename(uri.fsPath)} in its default app. Choose an app that supports the ${path.extname(uri.path)} format, then use Open with in your file manager to set it as the default.`;
    let opened = false;
    try {
      opened = await vscode.env.openExternal(uri);
    } catch (error) {
      failure += ` ${errorText(error)}`;
    }
    if (!opened) {
      if ((await vscode.window.showErrorMessage(failure, "Reveal file")) === "Reveal file") {
        await vscode.commands.executeCommand("revealFileInOS", uri);
      }
      return;
    }
    if (
      vscode.workspace.textDocuments.some(
        (document) => document.isDirty && samePath(document.uri.fsPath, uri.fsPath)
      )
    ) {
      void vscode.window.showInformationMessage(
        "The external app opens the saved file. Your unsaved edits remain in VS Code."
      );
    }
  }

  private async openSource(source: MeshSource): Promise<void> {
    const uri = vscode.Uri.parse(source.uri);
    if (uri.scheme !== "file") return;
    if (/\.mesh$/i.test(uri.path)) {
      await vscode.commands.executeCommand("vscode.openWith", uri, VIEW_TYPE);
      return;
    }
    const document = await vscode.workspace.openTextDocument(uri);
    const position = document.validatePosition(new vscode.Position(source.line, source.character));
    await vscode.window.showTextDocument(document, {
      selection: new vscode.Range(position, position),
      preview: true,
    });
  }

  private watchDependencies(): void {
    if (this.disposed) return;
    const uris = [this.uri.toString(), ...this.sources().map((source) => source.uri)];
    uris.push(...Object.values(this.sceneDependencies).flat());
    const files = uris.map((uri) => vscode.Uri.parse(uri)).filter((uri) => uri.scheme === "file");
    this.dependencies = new Set(files.map(fileKey));
    this.watchers.forEach((watcher) => watcher.dispose());
    this.watchers = [];
    for (const folder of new Set(files.map((uri) => path.dirname(uri.fsPath)))) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, "*"));
      const changed = (uri: vscode.Uri) => {
        if (this.dependencies.has(fileKey(uri))) {
          try {
            this.textures.invalidateFile(uri.fsPath);
            this.scheduleRefresh();
          } catch (error) {
            void vscode.window.showErrorMessage(`3D preview texture refresh: ${errorText(error)}`);
          }
        }
      };
      this.watchers.push(
        watcher,
        watcher.onDidChange(changed),
        watcher.onDidCreate(changed),
        watcher.onDidDelete(changed)
      );
    }
  }

  private async savePng(dataUrl: string): Promise<void> {
    const png = screenshotPng(dataUrl);
    const target = await vscode.window.showSaveDialog({
      title: "Save 3D screenshot",
      defaultUri: this.uri.with({ path: this.uri.path.replace(PREVIEW_FILE, ".png") }),
      filters: { "PNG image": ["png"] },
    });
    if (!target || this.disposed) return;
    if (target.scheme !== "file" || !/\.png$/i.test(target.path))
      throw new Error("Choose a local .png output file.");
    const canonicalTarget = await realOutputPath(target.fsPath);
    const cfg = this.getConfig();
    for (const root of [cfg.gamePath, ...cfg.parentPaths]) {
      if (root && containsPath(await fs.realpath(root), canonicalTarget))
        throw new Error("Screenshots cannot overwrite game or reference files. Choose a different folder.");
    }
    for (const dependency of this.dependencies) {
      const uri = vscode.Uri.parse(dependency);
      if (samePath(uri.fsPath, target.fsPath))
        throw new Error("Screenshots cannot overwrite a preview input file.");
      try {
        if (samePath(await fs.realpath(uri.fsPath), canonicalTarget))
          throw new Error("Screenshots cannot overwrite a preview input file.");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    await vscode.workspace.fs.writeFile(target, png);
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.timer);
    this.invalidate("current");
    this.invalidate("vanilla");
    [...this.watchers, ...this.disposables].forEach((item) => item.dispose());
    this.watchers = [];
  }
}

function validSide(side: unknown): side is MeshSide {
  return side === "current" || side === "vanilla";
}
function sceneDependencyUris(scene: MeshPreviewScene): string[] {
  const uris = [...scene.dependencies];
  if (scene.source) uris.push(scene.source.uri);
  if (scene.mesh.fsPath) uris.push(vscode.Uri.file(scene.mesh.fsPath).toString());
  for (const part of scene.parts) {
    if (part.source) uris.push(part.source.uri);
    for (const texture of part.textures) {
      if (texture.fsPath) uris.push(vscode.Uri.file(texture.fsPath).toString());
    }
  }
  for (const attachment of scene.attachments) {
    if (attachment.source) uris.push(attachment.source.uri);
  }
  for (const animation of scene.animations ?? []) {
    if (animation.source) uris.push(animation.source.uri);
    if (animation.resource.fsPath) uris.push(vscode.Uri.file(animation.resource.fsPath).toString());
  }
  if (scene.particles) {
    uris.push(scene.particles.source.uri);
    for (const texture of scene.particles.textures) {
      if (texture.fsPath) uris.push(vscode.Uri.file(texture.fsPath).toString());
    }
  }
  return uris;
}
function sceneTextures(scene: MeshPreviewScene) {
  return [
    ...scene.parts.flatMap((part) => part.textures.map((texture) => ({ texture, warnings: part.warnings }))),
    ...(scene.particles?.textures.map((texture) => ({ texture, warnings: scene.particles!.warnings })) ?? []),
  ];
}
function fileKey(uri: vscode.Uri): string {
  return vscode.Uri.file(path.resolve(uri.fsPath).toLowerCase()).toString();
}
function sameSource(a: MeshSource, b: unknown): boolean {
  if (!b || typeof b !== "object") return false;
  const source = b as MeshSource;
  return (
    a.uri === source.uri &&
    a.name === source.name &&
    a.line === source.line &&
    a.character === source.character
  );
}
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
async function realOutputPath(file: string): Promise<string> {
  try {
    return await fs.realpath(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return path.join(await fs.realpath(path.dirname(file)), path.basename(file));
  }
}
function screenshotPng(dataUrl: unknown): Uint8Array {
  if (
    typeof dataUrl !== "string" ||
    dataUrl.length > Math.ceil(MAX_PNG_BYTES / 3) * 4 + 32 ||
    !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)
  )
    throw new Error("Invalid or oversized PNG screenshot.");
  const png = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
  if (
    png.length < 45 ||
    png.length > MAX_PNG_BYTES ||
    !png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    png.readUInt32BE(8) !== 13 ||
    png.toString("ascii", 12, 16) !== "IHDR" ||
    !png.subarray(-12).equals(Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]))
  )
    throw new Error("Invalid PNG screenshot.");
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (!width || !height || width > 8192 || height > 8192 || width * height > 32 * 1024 * 1024)
    throw new Error("PNG screenshot dimensions exceed the preview limit.");
  return png;
}
