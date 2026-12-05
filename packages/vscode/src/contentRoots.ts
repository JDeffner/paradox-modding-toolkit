import * as path from "node:path";
import type { PxConfig } from "./config";

/** Pure path helpers — no `vscode` import so Node unit tests can import directly. */
export function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

export function containsPath(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

export type ContentRootPrecedence = "overlay" | "configured";

export interface ContentRootsOptions {
  /**
   * `"overlay"`: highest-priority content first (focused mod, later workspace mods,
   * later dependency parents, then vanilla game) — matches Paradox last-in-wins overlays.
   * `"configured"`: declared order (modPath, workspaceMods, parentPaths, gamePath).
   */
  precedence: ContentRootPrecedence;
  /** Optional explicit owning root placed ahead of parent and vanilla roots (e.g. Map Tools). */
  owner?: string;
  /** Exclude workspaceMods from parentPaths when resolving from an explicit owner. */
  excludeWorkspaceFromParents?: boolean;
  /** Include `cfg.gamePath` as the lowest-priority fallback (default `true`). */
  includeGame?: boolean;
}

/** Deduplicated editable mod roots (`modPath` first, then `workspaceMods`). */
export function writableRoots(cfg: Pick<PxConfig, "modPath" | "workspaceMods">): string[] {
  return [...new Set([cfg.modPath, ...(cfg.workspaceMods ?? [])].filter((root): root is string => !!root))];
}

/**
 * Deduplicated content roots in a documented, consistent order.
 * Keeps overlay resolution and ownership lookup aligned across host tools.
 */
export function contentRoots(
  cfg: Pick<PxConfig, "modPath" | "workspaceMods" | "parentPaths" | "gamePath">,
  options: ContentRootsOptions
): string[] {
  const workspace = cfg.workspaceMods ?? [];
  const parents = options.excludeWorkspaceFromParents
    ? cfg.parentPaths.filter((root) => !workspace.includes(root))
    : cfg.parentPaths;
  const game = options.includeGame === false ? [] : [cfg.gamePath];
  const raw = options.owner
    ? [options.owner, ...(options.precedence === "overlay" ? [...parents].reverse() : parents), ...game]
    : options.precedence === "overlay"
      ? [cfg.modPath, ...[...workspace].reverse(), ...[...parents].reverse(), ...game]
      : [cfg.modPath, ...workspace, ...parents, ...game];
  return [...new Set(raw.filter((root): root is string => !!root))];
}

/** Most specific configured root containing `filePath`, or `undefined`. */
export function ownerRoot(filePath: string, roots: readonly string[]): string | undefined {
  return roots.filter((root) => containsPath(root, filePath)).sort((a, b) => b.length - a.length)[0];
}
