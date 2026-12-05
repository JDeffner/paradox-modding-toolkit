import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";
import { sanitizeStringList } from "@px-lsp/protocol/suppression";
import { readTexturePreviewBackground, type TexturePreviewBackground } from "@px-lsp/protocol/texturePreview";
import { sanitizeCalendar, type CalendarSetting } from "@px-lsp/protocol/calendar";
import { looksLikeModDir as looksLikeMod } from "./modProjects/core";
import { findGameFolder } from "./steamDetect";
import { ck3Meta } from "@px-lsp/server/games/ck3/meta";
import type { GameMeta } from "@px-lsp/server/games/profile";
import { detectGameId, GAME_METAS } from "./gameDetect";
import { inspectMachineSetting, readMachineSetting } from "./machineSettings";
import type { MachineSettingKey } from "@px-lsp/protocol/machineSettings";
import { readProjectSettings } from "@px-lsp/protocol/projectSettingsFile";
import { getProjectSetting, type ProjectSettingKey } from "@px-lsp/protocol/projectSettings";

export interface PxConfig {
  /** Active game profile id: `px.gameId`, or auto-detected from the mod's
   * descriptor shape ("ck3" | "vic3" | "eu5"). */
  gameId: string;
  /** Path to `Crusader Kings III/game`, or null if unset/invalid. */
  gamePath: string | null;
  /** Folder holding script_docs logs, or null if it cannot be found. */
  logsPath: string | null;
  /** ck3-tiger binary, or null (diagnostics disabled). */
  tigerPath: string | null;
  /** Mod folder; defaults to the first workspace folder that looks like a mod
   * (containers of mods expand to their child mods). */
  modPath: string | null;
  /** Parent/dependency mod roots: `px.parentMods` plus any additional
   * workspace mod (see workspaceMods). Load order, base first. */
  parentPaths: string[];
  /** Every mod root that comes from the workspace itself (folders that look
   * like mods, plus child mods of container folders), minus modPath. These are
   * the mods the user is EDITING — per-file features (tiger runs, loc writes,
   * reference indexing) treat them like the mod, unlike px.parentMods
   * dependencies which are read-only context. */
  workspaceMods: string[];
  /** `px.excludedMods`: workspace mod roots skipped entirely (sanitized). */
  excludedMods: string[];
  locLanguage: string;
  indexAssets: boolean;
  indexGroups?: Partial<Record<"script" | "localization" | "gui" | "assets", boolean>>;
  indexExclude?: string[];
  scopeInlayHints: boolean;
  hoverDetail: "compact" | "standard" | "full";
  completionMode: "minimal" | "examples" | "names";
  texturePreviewBackground: TexturePreviewBackground;
  /** `px.calendar`: custom era calendar for date display, or undefined. */
  calendar: CalendarSetting | undefined;
  tigerRunOn: "save" | "manual";
  enableForWorkspace: boolean;
  /** Diagnostic codes (ours + tiger keys) to suppress everywhere. */
  diagnosticsIgnore: string[];
  /** Glob patterns matched against workspace-relative paths to suppress. */
  diagnosticsIgnorePatterns: string[];
  /** When false (default) tiger/our diagnostics skip files under the game path. */
  diagnosticsVanilla: boolean;
  /** `px.diagnostics.requireDescriptor`: error when a mod folder has no descriptor. */
  requireDescriptor: boolean;
  /** `px.trace.perf`: server-side wall clock into the output channel. */
  tracePerf: boolean;
  /** True when this workspace actually holds content of the ACTIVE game (a mod
   * or a game install) and the extension is enabled — the gate for all visible
   * UI (status bar, sidebar views, palette commands). Despite the legacy name
   * this is game-agnostic: `looksLikeMod` accepts a `.metadata/` descriptor and
   * `gameDataDir` accepts any Jomini install layout, so a Vic3 or EU5 workspace
   * lights the same UI up. Anything that really is CK3-only gates on
   * profile capability helpers instead (see px.guiEditorSupported). The machine-scope
   * px.gamePath setting deliberately does NOT count: it is set once per
   * machine and would light the extension up in every window. */
  isCk3Workspace: boolean;
  /** Human-readable problems found while validating paths. */
  warnings: string[];
}

/**
 * The Documents folder can be redirected away from %USERPROFILE%\Documents
 * (OneDrive, or a plain move to another drive), so ask the shell via the
 * registry first and fall back to the conventional location.
 */
function windowsDocumentsFolder(): string {
  try {
    const out = execFileSync(
      "reg",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders",
        "/v",
        "Personal",
      ],
      { encoding: "utf8", windowsHide: true }
    );
    const m = /Personal\s+REG_(?:EXPAND_)?SZ\s+(.+)/.exec(out);
    if (m) {
      const expanded = m[1].trim().replace(/%([^%]+)%/g, (_, name) => process.env[name] ?? `%${name}%`);
      if (fs.existsSync(expanded)) return expanded;
    }
  } catch {
    // reg query unavailable or failed; use the conventional path.
  }
  return path.join(os.homedir(), "Documents");
}

/** Every place `Documents/Paradox Interactive/<game>/<subdir>` can live on this
 * platform, most likely first. `subdir` may be several levels ("a/b"). */
function docsSubdirCandidates(docsFolderName: string, steamAppId: number, subdir: string): string[] {
  const suffix = ["Paradox Interactive", docsFolderName, ...subdir.split("/")];
  const candidates: string[] = [];
  if (process.platform === "win32") {
    candidates.push(path.join(windowsDocumentsFolder(), ...suffix));
  } else if (process.platform === "darwin") {
    candidates.push(path.join(os.homedir(), "Documents", ...suffix));
  } else {
    candidates.push(path.join(os.homedir(), ".local", "share", ...suffix));
    // Steam Proton prefix (documented fallback; the setting covers exotic setups).
    candidates.push(
      path.join(
        os.homedir(),
        `.steam/steam/steamapps/compatdata/${steamAppId}/pfx/drive_c/users/steamuser/Documents`,
        ...suffix
      )
    );
  }
  return candidates;
}

function defaultLogsPath(
  docsFolderName: string,
  steamAppId: number,
  scriptDocsSubdir = "logs"
): string | null {
  return (
    docsSubdirCandidates(docsFolderName, steamAppId, scriptDocsSubdir).find((c) => fs.existsSync(c)) ?? null
  );
}

/**
 * A folder under the game's user directory, whether or not it exists yet: the
 * first candidate that does, else the most likely one. Unlike `defaultLogsPath`
 * this never returns null for a folder the game creates on first run, which is
 * what lets the error.log watcher wait for a log that is not there yet.
 */
export function gameDocsSubdir(meta: GameMeta, subdir: string): string | null {
  const candidates = docsSubdirCandidates(meta.docsFolderName, meta.steamAppId, subdir);
  return candidates.find((c) => fs.existsSync(c)) ?? candidates[0] ?? null;
}

/** Reference browsing may use another game's personal paths, never legacy workspace paths. */
export function referenceGamePaths(
  meta: GameMeta,
  workspace: Pick<PxConfig, "gameId" | "gamePath" | "logsPath">
): { gamePath: string | null; logsPath: string | null } {
  if (meta.id === workspace.gameId) return { gamePath: workspace.gamePath, logsPath: workspace.logsPath };
  const personal = (key: "gamePath" | "logsPath"): string | null => {
    for (const scope of ["folder", "workspace", "default"] as const) {
      const setting = inspectMachineSetting<string>(key, meta.id, scope);
      if (setting.error) throw new Error(setting.error);
      if (setting.ownValue !== undefined) return setting.ownValue.trim() || null;
    }
    return null;
  };
  const install = personal("gamePath") ?? findGameFolder(meta.name);
  return {
    gamePath: install ? (gameDataDir(install) ?? install) : null,
    logsPath:
      personal("logsPath") ?? defaultLogsPath(meta.docsFolderName, meta.steamAppId, meta.scriptDocsSubdir),
  };
}

/**
 * Where the Coat of Arms Designer keeps its library, whether or not it exists
 * yet (the first export creates it): `px.coaLibraryDir` when set, else
 * `Documents/Paradox Interactive/<game>/px-toolkit/coat_of_arms`.
 *
 * It is OURS, not the game's: the games have no script-export folder for coats
 * of arms (their designer's Save To Disk writes a screenshot), so the library
 * sits beside the game's own user folders under a `px-toolkit` name rather than
 * inside one the game reads.
 */
export const COA_LIBRARY_SUBDIR = "px-toolkit/coat_of_arms";

export function coaLibraryDir(meta: GameMeta, resource?: vscode.Uri): string | null {
  const set = (readMachineSetting<string>("coaLibraryDir", meta.id, resource) ?? "").trim();
  return set === "" ? gameDocsSubdir(meta, COA_LIBRARY_SUBDIR) : set;
}

export function readConfig(resource?: vscode.Uri): PxConfig {
  const cfg = vscode.workspace.getConfiguration("px", resource);
  const warnings: string[] = [];
  const folders = vscode.workspace.workspaceFolders ?? [];
  const rootCandidates = folders.flatMap((folder) => expandModContainer(folder.uri.fsPath));
  const focusedRoot = resource
    ? rootCandidates.find((root) => root === resource.fsPath || isUnder(root, resource.fsPath))
    : undefined;
  const initialRoot =
    focusedRoot ||
    (cfg.get<string>("modPath") ?? "").trim() ||
    rootCandidates[0] ||
    folders[0]?.uri.fsPath ||
    null;
  const explicitGame = (cfg.get<string>("gameId") ?? "auto").trim().toLowerCase();
  const inferredGame = detectGameId(explicitGame, initialRoot);
  const preliminaryResource = resource ?? (initialRoot ? vscode.Uri.file(initialRoot) : undefined);
  const boundMod = inspectMachineSetting<string>(
    "modPath",
    inferredGame,
    "workspace",
    preliminaryResource
  ).value?.trim();
  const detectionRoot = focusedRoot || (boundMod && fs.existsSync(boundMod) ? boundMod : initialRoot);
  const machineResource = resource ?? (detectionRoot ? vscode.Uri.file(detectionRoot) : undefined);
  const modSettings = vscode.workspace.getConfiguration("px", machineResource);
  const project = detectionRoot
    ? readProjectSettings(detectionRoot, GAME_METAS[inferredGame] ?? ck3Meta)
    : undefined;
  if (project?.error) warnings.push(`Project settings: ${project.error}`);
  const projectGame = project?.settings?.gameId;
  const gameId = projectGame && Object.hasOwn(GAME_METAS, projectGame) ? projectGame : inferredGame;
  if (projectGame && !Object.hasOwn(GAME_METAS, projectGame)) {
    warnings.push(`Project game (${projectGame}) is not supported by this toolkit build.`);
  }
  if (project?.settings?.gameId && explicitGame !== "auto" && explicitGame !== gameId) {
    warnings.push(`Project game (${gameId}) overrides the personal game setting (${explicitGame}).`);
  }
  const machine = <T>(key: MachineSettingKey): T | undefined => {
    const result = inspectMachineSetting<T>(key, gameId, "workspace", machineResource);
    if (result.error && !warnings.includes(result.error)) warnings.push(result.error);
    return result.value;
  };
  const team = <T>(key: ProjectSettingKey): T | undefined =>
    ((project?.settings ? getProjectSetting(project.settings, key) : undefined) as T | undefined) ??
    modSettings.get<T>(key);

  const readPath = (key: MachineSettingKey, label: string): string | null => {
    const value = (machine<string>(key) ?? "").trim();
    if (value === "") return null;
    if (!fs.existsSync(value)) {
      warnings.push(`${label} ("px.${key}") does not exist: ${value}`);
      return null;
    }
    return value;
  };

  // A CK3 game install opened as a workspace folder can stand in for an unset
  // or invalid px.gamePath (data dir directly, or the install root resolved to
  // its game/ subfolder). Not a warning: setup.ts reports the effective path.
  let workspaceGameDir: string | null = null;
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const g = gameDataDir(folder.uri.fsPath);
    if (g) {
      workspaceGameDir = g;
      break;
    }
  }

  const explicitGamePath = readPath("gamePath", "Game path");
  let gamePath = explicitGamePath ?? workspaceGameDir;
  let logsPath = readPath("logsPath", "script_docs logs path");

  let tigerPath = readPath("tigerPath", "tiger binary path");

  let modPath = readPath("modPath", "Mod path");

  // `px.excludedMods`: workspace mods the user opted out of indexing.
  const excludedMods = sanitizeStringList(machine("excludedMods"))
    .map((p) => p.trim())
    .filter((p) => p !== "");
  const excludedKeys = new Set(excludedMods.map(normKey));
  const isExcluded = (p: string) => excludedKeys.has(normKey(p));

  // Mod roots contributed by the workspace: each folder that looks like a mod,
  // or — for a folder that HOLDS mods (the "one parent directory with 20 mod
  // folders" layout) — its direct children that look like mods. Excluded mods
  // are dropped here, so nothing downstream (indexing, tiger, views) sees them.
  const workspaceRoots: string[] = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    workspaceRoots.push(...expandModContainer(folder.uri.fsPath).filter((p) => !isExcluded(p)));
  }
  // An explicitly configured modPath may itself be such a container: expand it
  // and treat the first child as the mod so tiger/descriptor features work.
  if (modPath !== null && !looksLikeMod(modPath)) {
    const children = expandModContainer(modPath).filter((p) => !isExcluded(p));
    if (children.length > 0 && children[0].toLowerCase() !== modPath.toLowerCase()) {
      workspaceRoots.unshift(...children);
      modPath = children[0];
    }
  }
  if (modPath === null && (machine<string>("modPath") ?? "").trim() === "") {
    // Default: the first workspace mod; a non-mod folder keeps the old
    // first-folder fallback so setup warnings stay meaningful. Game installs are
    // never a mod, so they never become the default modPath.
    const firstNonGameFolder = (vscode.workspace.workspaceFolders ?? [])
      .map((f) => f.uri.fsPath)
      .find((p) => !looksLikeGameDir(p) && !isExcluded(p));
    modPath = workspaceRoots[0] ?? firstNonGameFolder ?? null;
  }

  const workspaceMods: string[] = [];
  const seenWs = new Set<string>();
  for (const p of workspaceRoots) {
    const key = p.toLowerCase();
    if (seenWs.has(key)) continue;
    if (modPath && key === modPath.toLowerCase()) continue;
    if (gamePath && key === gamePath.toLowerCase()) continue;
    seenWs.add(key);
    workspaceMods.push(p);
  }

  // Parent mods (submod / compatibility-patch workflow): the explicit setting
  // first (load order), then every additional workspace mod — open the submod
  // plus its parents as workspace folders and the whole playset resolves,
  // CW Tools style.
  const parentPaths: string[] = [];
  const seenParents = new Set<string>();
  const addParent = (p: string) => {
    const key = p.toLowerCase();
    if (seenParents.has(key)) return;
    if (modPath && key === modPath.toLowerCase()) return;
    if (gamePath && key === gamePath.toLowerCase()) return;
    seenParents.add(key);
    parentPaths.push(p);
  };
  for (const raw of sanitizeStringList(machine("parentMods"))) {
    const value = raw.trim();
    if (value === "") continue;
    if (!fs.existsSync(value)) {
      warnings.push(`Parent mod ("px.parentMods") does not exist: ${value}`);
      continue;
    }
    addParent(value);
  }
  for (const p of workspaceMods) addParent(p);

  // Game selection: `px.gameId` wins; "auto" walks the descriptor-shape
  // ladder (detectGameId). The px.* path settings describe THE ACTIVE GAME
  // and are honored for every game when set; unset paths fall back to
  // per-game auto-detection (Steam library for the install, Documents for
  // the logs). Tiger: an explicit px.tigerPath is honored everywhere; games
  // without a tiger (meta.tiger absent) skip tiger entirely downstream.
  const activeMeta = GAME_METAS[gameId] ?? ck3Meta;
  // Auto-detection only describes a workspace that IS a Paradox workspace
  // (perf round 3). `onStartupFinished` activates this extension in every
  // window, and a detected game path made the server index the whole vanilla
  // tree in a Rust or web project too: measured 253 MB of heap and ~340 ms,
  // per window, to serve nothing. Nothing there can ever ask for it either,
  // because languageMode.ts assigns no paradox language id when
  // isCk3Workspace is false. An EXPLICIT px.gamePath is still honored, so a
  // deliberate game-data-only window keeps working.
  const paradoxWorkspace =
    (cfg.get<boolean>("enableForWorkspace") ?? true) &&
    (workspaceGameDir !== null || (modPath !== null && looksLikeMod(modPath)) || workspaceRoots.length > 0);
  if (gameId !== ck3Meta.id) {
    // workspaceGameDir probes for a CK3-shaped install; never borrow it here.
    gamePath = explicitGamePath ?? (paradoxWorkspace ? findGameFolder(activeMeta.name) : null);
  } else if (gamePath === null && paradoxWorkspace) {
    // CK3 falls back to the same Steam detection the other games get; without
    // it, a mod-only workspace runs every game-data feature (GUI templates,
    // texture roots, vanilla index) with no vanilla at all.
    gamePath = findGameFolder(activeMeta.name);
  }
  if (logsPath === null && (machine<string>("logsPath") ?? "").trim() === "") {
    logsPath = defaultLogsPath(activeMeta.docsFolderName, activeMeta.steamAppId, activeMeta.scriptDocsSubdir);
  }
  if (activeMeta.tiger === undefined) tigerPath = null;

  const tigerRunOn = cfg.get<string>("tigerRunOn") === "manual" ? "manual" : "save";
  const enableForWorkspace = cfg.get<boolean>("enableForWorkspace") ?? true;
  const isCk3Workspace =
    enableForWorkspace &&
    (workspaceGameDir !== null || (modPath !== null && looksLikeMod(modPath)) || workspaceMods.length > 0);

  return {
    gameId,
    gamePath,
    logsPath,
    tigerPath,
    modPath,
    parentPaths,
    workspaceMods,
    excludedMods,
    locLanguage: (cfg.get<string>("locLanguage") ?? "english").trim().toLowerCase() || "english",
    scopeInlayHints: cfg.get<boolean>("scopeInlayHints") ?? false,
    indexAssets: cfg.get<boolean>("indexAssets") ?? true,
    indexGroups: {
      script: cfg.get<boolean>("indexing.script") ?? true,
      localization: cfg.get<boolean>("indexing.localization") ?? true,
      gui: cfg.get<boolean>("indexing.gui") ?? true,
    },
    indexExclude: sanitizeStringList(cfg.get("indexing.exclude")),
    hoverDetail: cfg.get<"compact" | "standard" | "full">("hover.detail") ?? "standard",
    completionMode: cfg.get<"minimal" | "examples" | "names">("completion.mode") ?? "minimal",
    texturePreviewBackground: readTexturePreviewBackground(cfg.get("texturePreview.background")),
    calendar: sanitizeCalendar(cfg.get("calendar")),
    tigerRunOn,
    enableForWorkspace,
    diagnosticsIgnore: sanitizeStringList(team("diagnostics.ignore")),
    diagnosticsIgnorePatterns: sanitizeStringList(team("diagnostics.ignorePatterns")),
    diagnosticsVanilla: cfg.get<boolean>("diagnostics.vanilla") ?? false,
    requireDescriptor: team<boolean>("diagnostics.requireDescriptor") ?? false,
    tracePerf: cfg.get<boolean>("trace.perf") ?? false,
    isCk3Workspace,
    warnings,
  };
}

/** Trailing-separator-free lowercase key for path comparisons. */
function normKey(p: string): string {
  return path
    .normalize(p)
    .replace(/[\\/]+$/, "")
    .toLowerCase();
}

/**
 * Every workspace mod root candidate, IGNORING `px.excludedMods` — the
 * exclusion picker needs the full list so excluded mods can be re-included.
 */
export function allWorkspaceModCandidates(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    for (const p of expandModContainer(folder.uri.fsPath)) {
      const key = p.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
  }
  return out;
}

/**
 * A workspace folder as a list of mod roots: itself when it looks like a mod,
 * else its direct children that do (a folder holding many mod folders).
 */
function expandModContainer(dir: string): string[] {
  // A game install shares the mod content dirs (common/, events/, ...) but is
  // never a mod; keep it and its game/ subfolder out of the mod roots.
  if (looksLikeGameDir(dir)) return [];
  if (looksLikeMod(dir)) return [dir];
  const mods: string[] = [];
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = path.join(dir, entry.name);
      if (!isDirEntry(child, entry)) continue;
      if (looksLikeGameDir(child)) continue;
      if (looksLikeMod(child)) mods.push(child);
    }
  } catch {
    // Unreadable folder: contributes nothing.
  }
  return mods;
}

/**
 * True for a real directory AND for a symlink/junction resolving to one. A
 * Dirent reports a link as neither file nor directory, and symlinking a mod
 * into the Paradox `mod/` folder is the standard Linux workflow, so gating on
 * `isDirectory()` alone makes those mods invisible.
 */
function isDirEntry(full: string, entry: fs.Dirent): boolean {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return fs.statSync(full).isDirectory();
  } catch {
    return false; // dangling link
  }
}

/** The workspace mod root a file belongs to (modPath first), or null. */
export function modRootFor(file: string, cfg: PxConfig): string | null {
  for (const root of [cfg.modPath, ...cfg.workspaceMods]) {
    if (root && isUnder(root, file)) return root;
  }
  return null;
}

/**
 * The `game` data folder for a CK3 install directory, or null if `dir` is not a
 * game install. Two accepted shapes: the data dir itself (`.../Crusader Kings
 * III/game`) and the install root (`.../Crusader Kings III`, resolved to its
 * game/ child). Markers verified against a real install: the data dir carries
 * the engine artifacts checksum_manifest.txt + paths.settings; the root carries
 * binaries/ alongside the game/ data folder.
 */
export function gameDataDir(dir: string): string | null {
  try {
    if (
      fs.existsSync(path.join(dir, "checksum_manifest.txt")) &&
      fs.existsSync(path.join(dir, "paths.settings"))
    ) {
      return dir;
    }
    const child = path.join(dir, "game");
    if (
      fs.existsSync(path.join(dir, "binaries")) &&
      fs.existsSync(path.join(child, "checksum_manifest.txt"))
    ) {
      return child;
    }
    return null;
  } catch {
    return null;
  }
}

/** True when `dir` is a CK3 game install (data dir or install root). */
export function looksLikeGameDir(dir: string): boolean {
  return gameDataDir(dir) !== null;
}

export function isUnder(root: string | null, file: string): boolean {
  if (!root) return false;
  const rel = path.relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}
