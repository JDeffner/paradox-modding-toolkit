import * as vscode from "vscode";
import * as path from "node:path";
import { createRequire } from "node:module";
import type { LanguageClient } from "vscode-languageclient/node";
import type { PxConfig } from "./config";
import { targetUri } from "./commandTargets";
import { metaFor } from "./meta";
import { LazyTool } from "./lazyTool";

interface DisposableTool {
  dispose?(): void;
}

export function refreshFileToolContexts(config: PxConfig): void {
  const meta = metaFor(config.gameId);
  const tools = meta.fileTools;
  void vscode.commands.executeCommand("setContext", "px.meshPreviewSupported", !!meta.meshPreview);
  void vscode.commands.executeCommand("setContext", "px.mapToolsSupported", !!tools?.map);
  void vscode.commands.executeCommand("setContext", "px.particleToolsSupported", !!tools?.particle);
  void vscode.commands.executeCommand("setContext", "px.resourceToolsSupported", !!tools);
}

/** Separate entry bundles keep optional tool code out of extension activation. */
export function registerFileTools(
  context: vscode.ExtensionContext,
  getClient: () => LanguageClient | undefined,
  getConfig: () => PxConfig,
  report: (message: string) => void
): void {
  const requireTool = createRequire(__filename);
  const moduleAt = (name: string) => path.join(context.extensionPath, "dist", "tools", `${name}.js`);
  let disposed = false;
  const track = <T extends DisposableTool>(tool: T): T => {
    if (disposed) tool.dispose?.();
    else if (tool.dispose) context.subscriptions.push({ dispose: () => tool.dispose?.() });
    return tool;
  };
  const mesh = new LazyTool(async () => {
    const module = requireTool(moduleAt("mesh")) as typeof import("./meshEditor");
    return track(module.createMeshTools(context, getClient, getConfig));
  });
  const map = new LazyTool(async () => {
    const module = requireTool(moduleAt("map")) as typeof import("./mapEditor");
    return track(module.createMapTools(context, getConfig));
  });
  const particles = new LazyTool(async () => {
    const module = requireTool(moduleAt("particles")) as typeof import("./particleEditor");
    return track(module.createParticleTools(context, getConfig));
  });
  const media = new LazyTool(async () => {
    const module = requireTool(moduleAt("media")) as typeof import("./mediaEditor");
    return track(module.createMediaTools(context, getConfig));
  });
  const resources = new LazyTool(async () => {
    const module = requireTool(moduleAt("resources")) as typeof import("./resourceEditor");
    return track(module.createResourceTools(context, getConfig));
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
  refreshFileToolContexts(getConfig());
  context.subscriptions.push(
    new vscode.Disposable(() => {
      disposed = true;
    }),
    vscode.window.registerCustomEditorProvider(
      "px.meshPreview",
      {
        openCustomDocument: async (uri) => ({ uri, dispose() {} }),
        resolveCustomEditor: async (document, panel, token) => {
          const tool = await mesh.load();
          if (!disposed && !token.isCancellationRequested)
            await tool.provider.resolveCustomEditor(document, panel, token);
        },
      } satisfies vscode.CustomReadonlyEditorProvider,
      { webviewOptions: { retainContextWhenHidden: true }, supportsMultipleEditorsPerDocument: true }
    ),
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
    vscode.commands.registerCommand("px.openMeshPreview", (arg?: unknown) =>
      handle(async () => (await mesh.load()).open(arg))
    ),
    vscode.commands.registerCommand("px.map.open", (arg?: unknown) =>
      handle(async () => (await map.load()).open(targetUri(arg)))
    ),
    vscode.commands.registerCommand("px.openParticleEditor", (arg?: unknown) =>
      handle(async () => (await particles.load()).open(targetUri(arg)))
    ),
    vscode.commands.registerCommand("px.openMediaPreview", (arg?: unknown) =>
      handle(async () => (await media.load()).open(targetUri(arg)))
    ),
    vscode.commands.registerCommand("px.openResourcePreview", (arg?: unknown) =>
      handle(async () => (await resources.load()).open(targetUri(arg)))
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
