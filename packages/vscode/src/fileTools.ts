import * as vscode from "vscode";
import * as path from "node:path";
import { createRequire } from "node:module";
import type { PxConfig } from "./config";
import { containsPath, targetUri } from "./commandTargets";
import { metaFor } from "./meta";
import { LazyTool } from "./lazyTool";

export function refreshFileToolContexts(config: PxConfig): void {
  const tools = metaFor(config.gameId).fileTools;
  void vscode.commands.executeCommand("setContext", "px.mapToolsSupported", !!tools?.map);
  void vscode.commands.executeCommand("setContext", "px.particleToolsSupported", !!tools?.particle);
  void vscode.commands.executeCommand("setContext", "px.resourceToolsSupported", !!tools);
}

/** Separate entry bundles keep optional tool code out of extension activation. */
export function registerFileTools(
  context: vscode.ExtensionContext,
  getConfig: () => PxConfig,
  report: (message: string) => void
): void {
  const requireTool = createRequire(__filename);
  const moduleAt = (name: string) => path.join(context.extensionPath, "dist", "tools", `${name}.js`);
  let disposed = false;
  const map = new LazyTool(async () => {
    const module = requireTool(moduleAt("map")) as typeof import("./mapEditor");
    const tool = module.createMapTools(context, getConfig);
    if (disposed) tool.dispose();
    else context.subscriptions.push(tool);
    return tool;
  });
  const particles = new LazyTool(async () => {
    const module = requireTool(moduleAt("particles")) as typeof import("./particleEditor");
    return { module, provider: new module.ParticleEditorProvider(context, getConfig) };
  });
  const media = new LazyTool(async () => {
    const module = requireTool(moduleAt("media")) as typeof import("./mediaEditor");
    return module.createMediaTools(context, getConfig);
  });
  const resources = new LazyTool(async () => {
    const module = requireTool(moduleAt("resources")) as typeof import("./resourceEditor");
    return module.createResourceTools(context, getConfig);
  });
  const handle = async (operation: () => Promise<unknown>): Promise<void> => {
    try {
      await operation();
    } catch (error) {
      if (error instanceof vscode.CancellationError) return;
      const message = error instanceof Error ? error.message : String(error);
      report(`File tools: ${message}`);
      await vscode.window.showErrorMessage(message);
    }
  };
  const options = {
    webviewOptions: { retainContextWhenHidden: false },
    supportsMultipleEditorsPerDocument: true,
  };
  context.subscriptions.push(
    new vscode.Disposable(() => {
      disposed = true;
    }),
    vscode.window.registerCustomEditorProvider(
      "px.mapTable",
      {
        resolveCustomTextEditor: async (document, panel, token) => {
          const tool = await map.load();
          if (!disposed && !token.isCancellationRequested)
            await tool.provider.resolveCustomTextEditor(document, panel, token);
        },
      } satisfies vscode.CustomTextEditorProvider,
      options
    ),
    vscode.window.registerCustomEditorProvider(
      "px.particleEditor",
      {
        resolveCustomTextEditor: async (document, panel, token) => {
          const tool = await particles.load();
          if (!disposed && !token.isCancellationRequested)
            await tool.provider.resolveCustomTextEditor(document, panel, token);
        },
      } satisfies vscode.CustomTextEditorProvider,
      options
    ),
    vscode.window.registerCustomEditorProvider(
      "px.mediaPreview",
      {
        openCustomDocument: async (uri) => ({ uri, dispose() {} }),
        resolveCustomEditor: async (document, panel, token) => {
          const tool = await media.load();
          if (!disposed && !token.isCancellationRequested)
            await tool.provider.resolveCustomEditor(document, panel, token);
        },
      } satisfies vscode.CustomReadonlyEditorProvider,
      options
    ),
    vscode.commands.registerCommand("px.map.open", (arg?: unknown) =>
      handle(async () => (await map.load()).open(targetUri(arg)))
    ),
    vscode.commands.registerCommand("px.openParticleEditor", (arg?: unknown) =>
      handle(async () => (await particles.load()).module.openParticleEditor(targetUri(arg)))
    ),
    vscode.commands.registerCommand("px.openMediaPreview", (arg?: unknown) =>
      handle(async () => (await media.load()).open(targetUri(arg)))
    ),
    vscode.commands.registerCommand("px.openResourcePreview", (arg?: unknown) =>
      handle(async () => (await resources.load()).open(targetUri(arg)))
    ),
    vscode.commands.registerCommand("px.indexing.exclude", (arg?: unknown) =>
      handle(async () => {
        const uri = targetUri(arg);
        if (!uri || uri.scheme !== "file") throw new Error("Select a file or folder in the Explorer.");
        const cfg = getConfig();
        const roots = [cfg.modPath, ...cfg.workspaceMods, ...cfg.parentPaths, cfg.gamePath].filter(
          (root): root is string => !!root
        );
        const root = roots
          .filter((candidate) => containsPath(candidate, uri.fsPath))
          .sort((a, b) => b.length - a.length)[0];
        if (!root) throw new Error("The selected path is outside the configured content folders.");
        const relative = path.relative(root, uri.fsPath).split(path.sep).join("/");
        const isFolder = ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0;
        const pattern = isFolder ? `${relative ? relative + "/" : ""}**` : relative;
        // Exact Explorer selections escape pattern syntax by refusing ambiguous names.
        if (/[?*]/.test(relative))
          throw new Error("This path contains pattern characters. Add its exclusion in Toolkit Settings.");
        const settings = vscode.workspace.getConfiguration("px");
        const current = settings.get<string[]>("indexing.exclude") ?? [];
        if (!current.includes(pattern))
          await settings.update(
            "indexing.exclude",
            [...current, pattern],
            vscode.ConfigurationTarget.Workspace
          );
        const action = await vscode.window.showInformationMessage(
          `Background indexing excludes ${pattern}. Open files still work.`,
          "Settings"
        );
        if (action) await vscode.commands.executeCommand("px.openSettings", "indexing.exclude");
      })
    )
  );
  const preload = () => {
    if (disposed) return;
    const config = vscode.workspace.getConfiguration("px");
    for (const [name, tool] of Object.entries({ map, particles, media, resources })) {
      if (!config.get<boolean>(`preload.${name}`)) continue;
      void tool.load().catch((error: unknown) => {
        const message = `Could not preload ${name}: ${error instanceof Error ? error.message : String(error)}`;
        report(message);
        if (!disposed) void vscode.window.showWarningMessage(message);
      });
    }
  };
  const timer = setTimeout(preload, 5000);
  context.subscriptions.push(
    new vscode.Disposable(() => clearTimeout(timer)),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("px.preload")) preload();
    })
  );
}
