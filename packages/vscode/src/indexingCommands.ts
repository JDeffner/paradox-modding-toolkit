import * as vscode from "vscode";
import * as path from "node:path";
import type { PxConfig } from "./config";
import { targetUri } from "./commandTargets";
import { contentRoots, ownerRoot } from "./contentRoots";

/** Registers indexing-policy commands independently from optional file tools. */
export function registerIndexingCommands(
  context: vscode.ExtensionContext,
  getConfig: () => PxConfig,
  report: (message: string) => void
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("px.indexing.exclude", async (arg?: unknown) => {
      try {
        const uri = targetUri(arg);
        if (!uri || uri.scheme !== "file") throw new Error("Select a file or folder in the Explorer.");
        const cfg = getConfig();
        const roots = contentRoots(cfg, { precedence: "configured" });
        const root = ownerRoot(uri.fsPath, roots);
        if (!root) throw new Error("The selected path is outside the configured content folders.");
        const relative = path.relative(root, uri.fsPath).split(path.sep).join("/");
        const isFolder = ((await vscode.workspace.fs.stat(uri)).type & vscode.FileType.Directory) !== 0;
        const pattern = isFolder ? `${relative ? relative + "/" : ""}**` : relative;
        // Exact Explorer selections escape pattern syntax by refusing ambiguous names.
        if (/[?*]/.test(relative))
          throw new Error("This path contains pattern characters. Add its exclusion in Toolkit Settings.");
        const settings = vscode.workspace.getConfiguration("px");
        const inspected = settings.inspect<string[]>("indexing.exclude");
        const hasWorkspace = (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
        const target = hasWorkspace
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.Global;
        const current =
          (hasWorkspace ? inspected?.workspaceValue : inspected?.globalValue) ??
          (hasWorkspace ? [] : (settings.get<string[]>("indexing.exclude") ?? []));
        if (!current.includes(pattern))
          await settings.update("indexing.exclude", [...current, pattern], target);
        const action = await vscode.window.showInformationMessage(
          `Background indexing excludes ${pattern}. Open files still work.`,
          "Settings"
        );
        if (action) await vscode.commands.executeCommand("px.openSettings", "indexing.exclude");
      } catch (error) {
        if (error instanceof vscode.CancellationError) return;
        const message = error instanceof Error ? error.message : String(error);
        report(`Indexing: ${message}`);
        await vscode.window.showErrorMessage(message);
      }
    })
  );
}
