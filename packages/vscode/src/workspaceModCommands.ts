import * as vscode from "vscode";
import * as path from "node:path";
import { allWorkspaceModCandidates, type PxConfig } from "./config";
import { configForTarget, containsPath, samePath, targetUri, writableRoot } from "./commandTargets";
import { readMachineSetting, writeMachineSetting } from "./machineSettings";
import { requireExperimentalFeatures } from "./experimental";
import type { FocusMod } from "./views";

/** Workspace-mod Explorer context commands (focus, include/exclude, dependency, update). */
export function registerWorkspaceModCommands(
  context: vscode.ExtensionContext,
  getConfig: () => PxConfig,
  focus: FocusMod
): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("px.updateThisMod", (arg?: unknown) => {
      requireExperimentalFeatures();
      const modRoot = configForTarget(getConfig(), arg).modPath;
      if (modRoot) return vscode.commands.executeCommand("px.updateModForGame", { modRoot });
    }),
    ...(
      ["px.focusThisMod", "px.includeThisMod", "px.excludeThisMod", "px.addThisModAsDependency"] as const
    ).map((id) =>
      vscode.commands.registerCommand(id, async (arg?: unknown) => {
        const cfg = getConfig();
        const uri = targetUri(arg);
        if (!uri || uri.scheme !== "file") return;
        const root = allWorkspaceModCandidates().find((r) =>
          [r, path.join(r, "descriptor.mod"), path.join(r, ".metadata", "metadata.json")].some((p) =>
            samePath(p, uri.fsPath)
          )
        );
        if (!root || (cfg.gamePath && containsPath(cfg.gamePath, root))) return;
        if (id === "px.focusThisMod") {
          if (writableRoot(vscode.Uri.file(root), cfg)) await focus.pin(root);
          return;
        }
        if (id === "px.addThisModAsDependency") {
          const parents = readMachineSetting<string[]>("parentMods", cfg.gameId) ?? [];
          if (!parents.some((p) => samePath(p, root)))
            await writeMachineSetting("parentMods", [...parents, root], cfg.gameId, "workspace");
          const excluded = readMachineSetting<string[]>("excludedMods", cfg.gameId) ?? [];
          if (!excluded.some((p) => samePath(p, root)))
            await writeMachineSetting("excludedMods", [...excluded, root], cfg.gameId, "workspace");
        } else {
          const excluded = (readMachineSetting<string[]>("excludedMods", cfg.gameId) ?? []).filter(
            (p) => !samePath(p, root)
          );
          await writeMachineSetting(
            "excludedMods",
            id === "px.excludeThisMod" ? [...excluded, root] : excluded,
            cfg.gameId,
            "workspace"
          );
          if (id === "px.includeThisMod")
            await writeMachineSetting(
              "parentMods",
              (readMachineSetting<string[]>("parentMods", cfg.gameId) ?? []).filter(
                (p) => !samePath(p, root)
              ),
              cfg.gameId,
              "workspace"
            );
        }
      })
    )
  );
}
