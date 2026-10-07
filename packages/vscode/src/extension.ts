/**
 * Client entry point: starts the Paradox language server and keeps for itself only
 * what must live in the editor process — language-mode switching, tiger process
 * management and downloads, setup/Steam detection, the status bar, and commands
 * that touch the VS Code UI. All parsing/indexing/analysis lives in the server.
 */
import * as vscode from "vscode";
import * as os from "os";
import * as path from "path";
import { createHash } from "node:crypto";
import { sanitizeStringList } from "@px-lsp/protocol/suppression";
import {
  CloseAction,
  LanguageClient,
  State,
  TransportKind,
  type ErrorHandler,
  type LanguageClientOptions,
  type ServerOptions,
} from "vscode-languageclient/node";
import {
  configForTarget,
  configForLocalizationTarget,
  targetDocument,
  targetPosition,
  targetUri,
  writableRoot,
  registerTargetContexts,
  registerVanillaTargetContexts,
  samePath,
  containsPath,
  templatesForFolder,
  CREATOR_COMMANDS,
  type DefinitionTarget,
} from "./commandTargets";
import {
  modRootFor,
  allWorkspaceModCandidates,
  readConfig,
  referenceGamePaths,
  type PxConfig,
} from "./config";
import { migrateLegacyMachineSettings, readMachineSetting, writeMachineSetting } from "./machineSettings";
import { migrateProjectStorage, type StorageUpgradeReport } from "./storageUpgrade";
import { findStrayCalendar } from "./calendarSettingsCheck";
import { writeCalendarFile } from "@px-lsp/protocol/calendarFile";
import { EventGraphWriters } from "./eventGraphWriters";
import { ensureFileAssociations, wireLanguageDetection } from "./languageMode";
import { isScriptLang, PARADOX_SCRIPT_LANGS } from "./langIds";
import { findDownloadedTiger, tigerFlavorFor } from "./tigerDownload";
import {
  coaDesignerSupported,
  creatorSupported,
  flagBuilderSupported,
  guiEditorSupported,
  metaFor,
} from "./meta";
import { GAME_METAS } from "./gameDetect";
import { downloadTigerCommand, maybeNudgeSetup, runSetup, selectGameFolder, type SetupDeps } from "./setup";
import { registerOnboarding } from "./onboarding";
import { StartupNotices } from "./notifications";
import { PxStatusBar } from "./statusBar";
import { TigerRunner } from "./tiger/runner";
import {
  editLocalizationCommand,
  registerLocalizationContext,
  prepareLocalizationWrite,
  locTargetFile,
  openLocalizationSideBySide,
  replaceLocLineValue,
  upsertNewModLoc,
  writeLocSmart,
  type LocLookup,
} from "./locCommands";
import { LocFileDefinitionProvider, LocReferenceTracker, jumpToScriptReference } from "./locNavigation";
import { configureLocalizationDefaults } from "./localizationDefaults";
import { importVanillaFile, importVanillaFolder } from "./vanillaImport";
import { registerSimulateEventLens } from "./eventLens";
import { createTranslationCommand } from "./translation";
import { createTranslationModCommand } from "./translationMod";
import { openInfoDocsCommand, openVanillaExamplesCommand, updateInfoDocContext } from "./infoDocs";
import { FocusMod, registerPxViews } from "./views";
import { registerCompatch } from "./compatch/view";
import { registerCompatchValidation } from "./compatch/validation";
import { registerMigrations } from "./compatch/migrations";
import { registerCompatibilityPatches } from "./compatch/patches";
import { experimentalFeaturesEnabled, requireExperimentalFeatures } from "./experimental";
import { addDependencyModCommand } from "./dependencyMods";
import { registerDashboardView, hiddenRows, PROJECT_GROUPS } from "./webviews/dashboard/view";
import { SettingsPanel } from "./webviews/settings/panel";
import { actionGroups } from "./webviews/dashboard/actions";
import { EventGraphPanel, type EventGraphActions } from "./webviews/eventGraph/panel";
import { ExampleWikiPanel, parseExampleWikiTarget } from "./webviews/exampleWiki/panel";
import { WikiPanel, CREDITS_ARTICLE, IMAGE_GUIDELINES_ARTICLE, type WikiDeps } from "./webviews/wiki/panel";
import { EventSimPanel } from "./webviews/eventSim/panel";
import { GuiTreePanel } from "./webviews/guiTree/panel";
import { GuiEditorPanel } from "./webviews/guiEditor/panel";
import { declareCalendarCommand, generateCalendarLocCommand, insertDateCommand } from "./calendarInsert";
import { setTabIconRoot } from "./webviews/tabIcons";
import { initializeWebviewDevelopment } from "./webviews/devReload";
import { FlagBuilderPanel } from "./webviews/flagBuilder/panel";
import { CoaDesignerPanel } from "./webviews/coaDesigner/panel";
import { TraditionCreatorPanel } from "./webviews/traditionCreator/panel";
import { TraitCreatorPanel } from "./webviews/traitCreator/panel";
import { createCoatOfArmsCommand } from "./webviews/flagBuilder/create";
import { coaTargetArg } from "./webviews/flagBuilder/target";
import { DynastyTreePanel } from "./webviews/dynastyTree/panel";
import { CultureCreatorPanel } from "./webviews/cultureCreator/panel";
import { LegacyCreatorPanel } from "./webviews/legacyCreator/panel";
import { readModName } from "@px-lsp/protocol/modName";
import { canonicalConfigPath, indexConfigWatchPatterns, resolveConfigPath } from "@px-lsp/protocol/configDir";
import { hasDesignerFiles, type FlagRoot } from "./webviews/flagBuilder/database";
import { DdsPreviewProvider } from "./ddsEditor";
import { registerMeshPreview } from "./meshEditor";
import { refreshFileToolContexts, registerFileTools } from "./fileTools";
import { registerDefinitionContext } from "./definitionContext";
import { convertImagesCommand } from "./imageConvert";
import { buildModReport, modReportCommand } from "./modReport";
import { generateTigerConfCommand } from "./tiger/conf";
import { ErrorLogWatcher } from "./errorLog";
import { launchGame, registerGameRun } from "./gameRun";
import { DEBUG_ARGS } from "./gameRunPresets";
import { serverHeapMb } from "./serverHeap";
import { planWatchRoots } from "./watchRoots";
import { bigWorkspaceWarning, measureWorkspace } from "./bigWorkspace";
import { reduceEditorLoadCommand } from "./reduceEditorLoad";
import { translateNextCommand } from "./translationLoop";
import { newContentCommand } from "./scaffold/command";
import { insertSnippetCommand } from "./insertSnippet";
import { exportSnippetsCommand } from "./exportSnippets";
import { createModCommand, moveModCommand } from "./modProjects/command";
import { registerDescriptorMod } from "./descriptorMod";
import { registerWorkshop } from "./steam/workshop";
import { registerBBCodeSupport } from "./bbcodeSupport";
import { registerEncodingFix } from "./encodingFix";
import { WorkshopPanel } from "./webviews/workshop/panel";
import * as fs from "fs";
import {
  allClientCommandIds,
  configChangedNotification,
  indexStatsRequest,
  locTextRequest,
  type LocTextParams,
  type LocTextResult,
  lookupLocRequest,
  modFileChangedNotification,
  progressNotification,
  reloadDocsRequest,
  statusNotification,
  type ParadoxInitOptions,
  type ParadoxSettings,
  type ProgressPayload,
  type StatusPayload,
  type LocEntryInfo,
  type LookupLocParams,
  type ReloadDocsResult,
  eventBannerRequest,
  eventDetailRequest,
  eventGraphRequest,
  definitionEditRequest,
  definitionFormRequest,
  modifierFormatsRequest,
  type ModifierFormatsParams,
  type ModifierFormatsResult,
  type DefinitionEditParams,
  type DefinitionEditResult,
  type DefinitionForm,
  type DefinitionFormParams,
  exampleWikiRequest,
  exampleWikiEntryRequest,
  type ExampleWikiDetail,
  type ExampleWikiEntryParams,
  type ExampleWikiIndex,
  type ExampleWikiContext,
  dynastyTreeRequest,
  eventVocabularyRequest,
  guiTreeRequest,
  guiLayoutRequest,
  type DynastyTreeResult,
  type EventDetail,
  type EventBannerParams,
  type EventBannerResult,
  type EventDetailParams,
  type EventGraph,
  type EventGraphParams,
  eventValueOptionsRequest,
  type EventValueOptionsParams,
  type EventValueOptionsResult,
  type EventVocabularyParams,
  type EventVocabularyResult,
  type GuiTree,
  type GuiTreeParams,
  type GuiLayoutParams,
  type GuiLayoutResult,
  guiSourceEditRequest,
  type GuiSourceEditParams,
  type GuiSourceEditResult,
  guiWidgetInfoRequest,
  type GuiWidgetInfo,
  type GuiWidgetInfoParams,
  guiVocabularyRequest,
  type GuiVocabularyParams,
  type GuiVocabularyResult,
  guiDependenciesRequest,
  type GuiDependenciesParams,
  type GuiDependenciesResult,
  guiPreviewRequest,
  type GuiPreviewParams,
  type GuiPreviewResult,
  guiSaveValuesRequest,
  type GuiSaveValuesParams,
  type GuiSaveValuesResult,
  dependenciesRequest,
  type DependenciesParams,
  type DependenciesResult,
} from "@px-lsp/protocol/protocol";
import type { IndexStats } from "@px-lsp/protocol/types";

const LOC_SELECTOR: vscode.DocumentSelector = { language: "paradox-loc", scheme: "file" };

let output: vscode.LogOutputChannel;
let cfg: PxConfig;
let client: LanguageClient | undefined;

function log(msg: string): void {
  output.appendLine(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
}

function toSettings(c: PxConfig): ParadoxSettings {
  const native = vscode.workspace.getConfiguration("px");
  return {
    gameId: c.gameId,
    gamePath: c.gamePath,
    logsPath: c.logsPath,
    modPath: c.modPath,
    parentPaths: c.parentPaths,
    workspaceMods: c.workspaceMods,
    locLanguage: c.locLanguage,
    indexAssets: c.indexAssets,
    indexGroups: c.indexGroups,
    indexExclude: c.indexExclude,
    scopeInlayHints: c.scopeInlayHints,
    completionMode: c.completionMode,
    texturePreviewBackground: c.texturePreviewBackground,
    calendar: c.calendar,
    // Project rules are resolved per owning mod by the server, never used as sibling defaults.
    diagnosticsIgnore: sanitizeStringList(native.get("diagnostics.ignore")),
    diagnosticsIgnorePatterns: sanitizeStringList(native.get("diagnostics.ignorePatterns")),
    diagnosticsVanilla: c.diagnosticsVanilla,
    tracePerf: c.tracePerf,
  };
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  setTabIconRoot(context.extensionUri);
  output = vscode.window.createOutputChannel("Paradox Modding Toolkit", { log: true });
  context.subscriptions.push(output);
  await initializeWebviewDevelopment(context, log);

  const storageDir = context.globalStorageUri.fsPath;

  // Effective tiger: explicit setting wins, else the copy we downloaded
  // ourselves (per-game flavor). Games with no tiger (EU5) have no flavor and
  // stay at tigerPath=null, which switches every tiger surface off.
  const resolveConfig = () => {
    const c = readConfig();
    const flavor = tigerFlavorFor(c.gameId);
    if (!flavor) c.tigerPath = null;
    else if (!c.tigerPath) c.tigerPath = findDownloadedTiger(storageDir, flavor);
    refreshFileToolContexts(c);
    return c;
  };

  cfg = resolveConfig();
  registerOnboarding(context, log);
  const startupNotices = new StartupNotices(context, log);
  let upgradingStorage: Promise<StorageUpgradeReport> | undefined;
  const upgradeStorage = (): Promise<StorageUpgradeReport> => {
    if (upgradingStorage) return upgradingStorage;
    upgradingStorage = (async () => {
      if (!vscode.workspace.isTrusted)
        throw new Error("Trust this workspace before upgrading toolkit settings.");
      const roots = [
        ...new Set([cfg.modPath, ...cfg.workspaceMods].filter((root): root is string => !!root)),
      ];
      const report = await migrateProjectStorage(roots.map((modPath) => ({ ...cfg, modPath })));
      const personal = await migrateLegacyMachineSettings(cfg.gameId);
      for (const key of ["imported", "conflicts", "errors", "removed"] as const)
        report[key].push(...personal[key]);
      report.noOp = !report.copied.length && !report.imported.length && !report.removed.length;
      log(
        `Settings upgrade: ${report.copied.length} files copied, ${report.imported.length} settings imported, ${report.removed.length} old scoped values removed.`
      );
      for (const key of ["copied", "imported", "removed", "conflicts", "errors"] as const)
        for (const detail of report[key]) log(`Settings upgrade ${key}: ${detail}`);
      cfg = resolveConfig();
      return report;
    })().finally(() => {
      upgradingStorage = undefined;
    });
    return upgradingStorage;
  };
  if (vscode.workspace.isTrusted && cfg.isCk3Workspace) {
    try {
      const report = await upgradeStorage();
      if (!report.noOp || report.conflicts.length || report.errors.length) {
        const issues = report.conflicts.length + report.errors.length;
        startupNotices.add({
          key: `px.storageUpgrade.v1.${createHash("sha256").update(JSON.stringify(report)).digest("hex").slice(0, 16)}`,
          scope: "workspace",
          essential: !!issues,
          message: issues
            ? `Toolkit settings upgrade: ${issues} items need attention. Existing files and conflicting values were kept. Open the upgrade report for details.`
            : "Toolkit settings upgraded. Shared mod rules and personal paths now use separate storage. Legacy files were kept for recovery.",
          label: "Show settings upgrade report",
          run: () => output?.show(true),
        });
      }
    } catch (error) {
      startupNotices.add({
        message: `Toolkit settings upgrade failed: ${String(error)}. Existing settings remain available.`,
        essential: true,
      });
    }
  }
  if (cfg.warnings.length > 0) {
    // Fail soft: features degrade, extension still activates.
    startupNotices.add({
      message: `Paradox Modding Toolkit: ${cfg.warnings.join(". ")}`,
      essential: true,
    });
  }
  // One-time honesty note for EU5: the schema is community-sourced and not
  // yet verified against a live install.
  if (cfg.gameId === "eu5") {
    startupNotices.add({
      key: "px.eu5Notice",
      label: "Open EU5 Support Guide",
      command: "px.openWiki",
      message:
        "EU5 support is community-sourced (folder mappings imported from cwtools-eu5-config) and not yet " +
        "verified against a live install. Wrong or missing mappings degrade navigation, never diagnostics. " +
        "Please report gaps; a .px-toolkit/schema.json overlay in your mod can correct them.",
    });
  }
  log(
    `activated. gamePath=${cfg.gamePath ?? "(none)"} logsPath=${cfg.logsPath ?? "(none)"} ` +
      `modPath=${cfg.modPath ?? "(none)"} workspaceMods=${cfg.workspaceMods.length} ` +
      `parents=${cfg.parentPaths.length} tigerPath=${cfg.tigerPath ?? "(none)"}`
  );

  // §C3: a workspace big enough to cost gigabytes per window says so once, and
  // names the two settings that make it cheaper. Always logged, notified once
  // per workspace so it cannot become noise.
  if (cfg.isCk3Workspace) {
    const bigWorkspace = bigWorkspaceWarning(measureWorkspace(cfg), cfg.tigerRunOn);
    if (bigWorkspace) {
      startupNotices.add({
        message: `Paradox Modding Toolkit: ${bigWorkspace}`,
        key: "px.bigWorkspaceNotice",
        scope: "workspace",
        label: "Reduce Workspace Load",
        run: async () => {
          const choice = await vscode.window.showQuickPick(
            ["Exclude Mods...", "Reduce VS Code Load", "Settings"],
            { title: "Paradox: Workspace Performance" }
          );
          if (choice === "Exclude Mods...") await vscode.commands.executeCommand("px.excludeMods");
          else if (choice === "Reduce VS Code Load")
            await vscode.commands.executeCommand("px.reduceEditorLoad");
          else if (choice === "Settings")
            await vscode.commands.executeCommand("px.openSettings", "excludedMods");
        },
      });
    }
  }

  // A px.calendar declared in a mod's (or mod project's) own .vscode while the
  // OPENED folder has none: VS Code ignores that file, so every calendar
  // feature silently does nothing. The setting is window-scoped; say so once
  // per workspace and offer to move the calendar into the mod itself
  // (`.px-toolkit/calendar.json`), which is read wherever the mod is opened.
  if (cfg.isCk3Workspace && !cfg.calendar && !context.workspaceState.get<boolean>("px.strayCalendarNotice")) {
    const stray = findStrayCalendar(
      [...(cfg.modPath ? [cfg.modPath] : []), ...cfg.workspaceMods],
      (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
      metaFor(cfg.gameId)
    );
    if (stray) {
      const actions = stray.calendar ? ["Move Into Mod", "Open Settings File"] : ["Open Settings File"];
      startupNotices.add({
        key: "px.strayCalendarNotice",
        scope: "workspace",
        label: "Fix Calendar Location",
        message:
          `Paradox Modding Toolkit: ${path.basename(path.dirname(path.dirname(stray.file)))} declares ` +
          "px.calendar in its own .vscode/settings.json, but VS Code only reads that file when the " +
          `folder itself is opened. Declare the calendar in the mod instead: ${metaFor(cfg.gameId).configDirName}/calendar.json ` +
          "travels with the mod and is read wherever it is opened.",
        run: async () => {
          const choice = await vscode.window.showQuickPick(actions, { title: "Paradox: Calendar Location" });
          if (choice === "Move Into Mod" && stray.calendar) {
            const file = writeCalendarFile(stray.modRoot, metaFor(cfg.gameId), stray.calendar);
            notifyModFileChanged(file);
            await vscode.window.showTextDocument(vscode.Uri.file(file));
          } else if (choice === "Open Settings File") {
            await vscode.window.showTextDocument(vscode.Uri.file(stray.file));
          }
        },
      });
    }
  }

  // Multi-mod workspaces: mod-targeted commands act on the mod that owns the
  // active editor's file, falling back to the primary mod folder.
  const cfgForActive = (): PxConfig => {
    const file = vscode.window.activeTextEditor?.document.uri.fsPath;
    const root = file ? modRootFor(file, cfg) : null;
    return root && root !== cfg.modPath ? { ...cfg, modPath: root } : cfg;
  };

  const reapplyLanguages = wireLanguageDetection(context, () => cfg);
  void ensureFileAssociations(cfg);

  const statusBar = new PxStatusBar();
  context.subscriptions.push(statusBar);
  let lastServerStatus: StatusPayload = {
    tokens: 0,
    tokensFromScriptDocs: false,
    tokensFromBundledDumps: false,
    definitions: 0,
    indexing: true,
  };
  let dashboard: ReturnType<typeof registerDashboardView> | undefined = undefined;
  const updateStatus = () => {
    // The visible surface (status bar, sidebar views, palette commands) follows
    // the workspace: present in mod/game workspaces, absent elsewhere. Both change
    // handlers below run through here, so this tracks folder/setting changes.
    statusBar.setVisible(cfg.isCk3Workspace);
    void vscode.commands.executeCommand("setContext", "px.isCk3Workspace", cfg.isCk3Workspace);
    // Context keys for anything a `when` clause may want to gate on later.
    void vscode.commands.executeCommand(
      "setContext",
      "px.eventGraphSupported",
      metaFor(cfg.gameId).eventNamespaces
    );
    void vscode.commands.executeCommand("setContext", "px.hasTiger", metaFor(cfg.gameId).tiger !== undefined);
    void vscode.commands.executeCommand(
      "setContext",
      "px.compatchSemanticSupported",
      metaFor(cfg.gameId).compatch !== null
    );
    void vscode.commands.executeCommand(
      "setContext",
      "px.compatchCompositionSupported",
      !!metaFor(cfg.gameId).compatchComposition
    );
    void vscode.commands.executeCommand(
      "setContext",
      "px.guiEditorSupported",
      guiEditorSupported(cfg.gameId)
    );
    void vscode.commands.executeCommand(
      "setContext",
      "px.flagBuilderSupported",
      flagBuilderSupported(cfg.gameId)
    );
    void vscode.commands.executeCommand(
      "setContext",
      "px.coaDesignerSupported",
      coaDesignerSupported(cfg.gameId)
    );
    // One key per creator kind ANY profile lists, set to whether the active
    // game lists it. Walking the union rather than the active game's rows is
    // what clears a key again when the workspace switches game; setting only
    // the active ones would leave a CK3 palette entry visible in a Vic3
    // workspace for the rest of the session.
    const activeCreators = new Set((metaFor(cfg.gameId).creators ?? []).map((c) => c.kind));
    const allCreators = new Set(
      Object.values(GAME_METAS).flatMap((meta) => (meta.creators ?? []).map((c) => c.kind))
    );
    for (const kind of allCreators) {
      void vscode.commands.executeCommand("setContext", `px.creator.${kind}`, activeCreators.has(kind));
    }
    statusBar.update({
      tokens: lastServerStatus.tokens,
      tokensFromScriptDocs: lastServerStatus.tokensFromScriptDocs,
      tokensFromBundledDumps: lastServerStatus.tokensFromBundledDumps ?? false,
      definitions: lastServerStatus.definitions,
      tokensWikiOnly: lastServerStatus.tokensWikiOnly,
      dataTypesSource: lastServerStatus.dataTypesSource,
      dataTypesCommand: metaFor(cfg.gameId).dataTypesCommand ?? "DumpDataTypes",
      indexing: lastServerStatus.indexing,
      gameOk: cfg.gamePath !== null,
      modOk: cfg.isCk3Workspace && cfg.modPath !== null,
      tigerOk: cfg.tigerPath !== null,
      tigerName: metaFor(cfg.gameId).tiger?.binaryName ?? null,
    });
    dashboard?.refresh();
  };
  updateStatus();

  // Baselines are per mod (multi-mod workspaces): each run suppresses the
  // baseline of the mod it validates, not one global file.
  const baselineFileFor = (root: string | null) =>
    root ? resolveConfigPath(root, metaFor(cfg.gameId), "tiger-baseline.json") : null;
  let tigerUnusedOnce = false;
  const tigerExtraArgs = (modRoot: string): string[] => {
    const args: string[] = [];
    const bl = baselineFileFor(modRoot);
    if (context.workspaceState.get<boolean>("px.tigerBaselineEnabled") && bl && fs.existsSync(bl)) {
      args.push("--suppress", bl);
    }
    if (tigerUnusedOnce) {
      args.push("--unused");
      tigerUnusedOnce = false;
    }
    return args;
  };
  const tiger = new TigerRunner(() => cfg, log, tigerExtraArgs);
  tiger.refreshStatus();
  // Games with no tiger (EU5) get a clear no-op instead of a broken command.
  // TigerRunner.run / createBaseline and generateTigerConfCommand say it
  // themselves; this covers the commands that only toggle state.
  const requireTiger = (): boolean => {
    const meta = metaFor(cfg.gameId);
    if (meta.tiger) return true;
    void vscode.window.showInformationMessage(
      `Paradox Modding Toolkit: no tiger validator exists for ${meta.name} yet — tiger commands do nothing here.`
    );
    return false;
  };
  // Same gate, same wording, for every door into the Flag Builder: opening it
  // and creating a coat of arms are the same feature.
  const requireFlagBuilder = (): boolean => {
    if (flagBuilderSupported(cfg.gameId)) return true;
    void vscode.window.showInformationMessage(
      `Paradox Modding Toolkit: the Flag Builder has no coat-of-arms format for ${metaFor(cfg.gameId).name} yet.`
    );
    return false;
  };
  // What both coat-of-arms panels need: game first, then dependency mods, then
  // the workspace's own mods, which is the load order, so a mod's arms of the
  // same name win like they do in the game.
  const coaPanelOptions = (): {
    meta: ReturnType<typeof metaFor>;
    cfg: PxConfig;
    roots: FlagRoot[];
    mods: { label: string; path: string }[];
    gameMissing: boolean;
  } => {
    const roots: FlagRoot[] = [];
    if (cfg.gamePath) roots.push({ label: "game", path: cfg.gamePath });
    for (const p of [...cfg.parentPaths, ...cfg.workspaceMods, ...(cfg.modPath ? [cfg.modPath] : [])]) {
      if (!roots.some((r) => r.path === p)) roots.push({ label: readModName(p), path: p });
    }
    const mods = [...(cfg.modPath ? [cfg.modPath] : []), ...cfg.workspaceMods]
      .filter((p, i, all) => all.indexOf(p) === i)
      .map((p) => ({ label: readModName(p), path: p }));
    return {
      meta: metaFor(cfg.gameId),
      cfg: cfgForActive(),
      roots,
      mods,
      gameMissing: cfg.gamePath === null,
    };
  };
  /** The Coat of Arms Designer names its preview frames after heritages. */
  const coaFrameLocText = (params: LocTextParams): Promise<LocTextResult> =>
    lc.sendRequest<LocTextResult>(locTextRequest, params);
  const coaDesignerAvailable = (roots: FlagRoot[]): boolean =>
    coaDesignerSupported(cfg.gameId) && hasDesignerFiles(roots, metaFor(cfg.gameId).stageRoots);

  context.subscriptions.push(tiger);
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument((doc) => tiger.onDidSaveDocument(doc)));

  // descriptor.mod: completion/hover/diagnostics + missing-descriptor error.
  const descriptorFeature = registerDescriptorMod(context, () => cfg, log);
  context.subscriptions.push(descriptorFeature);

  // ---- language server -----------------------------------------------------

  const serverModule = context.asAbsolutePath(path.join("dist", "server.js"));
  const heapArg = `--max-old-space-size=${serverHeapMb(os.totalmem())}`;
  /**
   * The index scan reads file batches with up to 16 reads in flight, but every
   * fs.promises.readFile runs on libuv's thread pool, which defaults to FOUR.
   * The scan was therefore never allowed more than four outstanding disk
   * requests however many it issued, and a cold index build is latency-bound,
   * not bandwidth-bound: measured on a game + 5 Workshop mods workspace
   * (87,250 files) with an evicted page cache, time to indexed was 142.9 s at
   * the default pool and 71.8 s at 16. Warm it changes nothing, because the
   * reads are served from RAM.
   *
   * The client merges this over process.env, so nothing inherited is lost.
   */
  const serverEnv = { UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE ?? "16" };
  const serverOptions: ServerOptions = {
    run: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: [heapArg], env: serverEnv },
    },
    debug: {
      module: serverModule,
      transport: TransportKind.ipc,
      options: { execArgv: ["--nolazy", "--inspect=6009", heapArg], env: serverEnv },
    },
  };
  // dataDir/wikidocsDir are deliberately NOT sent: the server derives
  // data/<gameId>/ next to its bundle (identical folder in this vsix), which
  // keeps the bundled wiki/freqs profile-correct even when the game changes.
  const initOptions: ParadoxInitOptions = {
    storageDir,
    // This client registers every px.* command, renders the sanitized hover
    // HTML, navigates `file:` links in hover markdown, and runs its own tuned
    // file watcher (pushing paradox/modFileChanged). Clients declaring less get
    // plain markdown, plain provenance labels, WorkspaceEdits instead of
    // command actions, and a server-side watcher.
    client: {
      hoverHtml: true,
      hoverIcons: true,
      commands: allClientCommandIds,
      ownFileWatcher: true,
      fileLinks: true,
    },
    settings: toSettings(cfg),
  };
  // Server deaths were invisible: the client restarts silently up to five
  // times and then stops, leaving every LSP-backed feature dead while TextMate
  // highlighting keeps working. Log both halves (error and close) and delegate
  // the actual decision to the default handler, so behaviour is unchanged.
  let defaultErrorHandler: ErrorHandler | undefined;
  const fallback = (): ErrorHandler => (defaultErrorHandler ??= lc.createDefaultErrorHandler());
  const errorHandler: ErrorHandler = {
    error: (error, message, count) => {
      log(
        `language server error (#${count ?? 1}): ${error.message}${message ? ` on ${message.jsonrpc}` : ""}`
      );
      return fallback().error(error, message, count);
    },
    closed: async () => {
      const result = await fallback().closed();
      log(
        `language server connection closed (the server process exited); ` +
          `action=${CloseAction[result.action]}`
      );
      return result;
    },
  };
  const clientOptions: LanguageClientOptions = {
    errorHandler,
    documentSelector: [
      // Every per-game script id, not just the generic one: the server treats
      // them all as the script language (packages/server/src/documents.ts).
      ...PARADOX_SCRIPT_LANGS.map((language) => ({ language, scheme: "file" })),
      // Preview uses dirty particle source even when the user chose another language.
      { scheme: "file", pattern: "**/*.particle2" },
      { language: "paradox-loc", scheme: "file" },
      { language: "paradox-gui", scheme: "file" },
      { language: "paradox-resource", scheme: "file" },
      { language: "paradox-shader", scheme: "file" },
      // Descriptor and format-doc files are jomini script too. They reach the
      // server for folding and the outline only — every other handler keys off
      // the script ids / `paradox-gui` / `paradox-loc` and returns nothing for
      // them, validation included.
      { language: "paradox-mod", scheme: "file" },
      { language: "paradox-info", scheme: "file" },
    ],
    initializationOptions: initOptions,
    outputChannel: output,
    progressOnInitialization: true,
    // Hover cards (§D) emit sanitized `<span style="color:var(--vscode-*)">` for
    // kind badges and scope pills. Opt in to the HTML subset; content degrades to
    // plain markdown on clients that strip it (client.js sanitizes, default off).
    markdown: { supportHtml: true },
    middleware: {
      // Hover markdown arrives untrusted, which strips command: links. Trust
      // exactly the commands our cards emit.
      provideHover: async (document, position, token, next) => {
        const hover = await next(document, position, token);
        if (hover) {
          for (const content of hover.contents) {
            if (content instanceof vscode.MarkdownString) {
              content.isTrusted = {
                enabledCommands: ["px.showReferences", "px.showExamplesWiki", "px.openMeshPreview"],
              };
              // Theme icons must be enabled per MarkdownString: the
              // `markdown: { supportHtml: true }` client option above does NOT
              // cover them. Without this the kind badges arrive as the literal
              // text `$(symbol-method)`, which is why the server gates them on
              // the `hoverIcons` capability we declare in initOptions.
              content.supportThemeIcons = true;
            }
          }
        }
        return hover;
      },
    },
  };
  const lc = new LanguageClient("px", "Paradox Modding Toolkit", serverOptions, clientOptions);
  client = lc;
  // Every start/stop transition is logged, so a restart loop is visible in the
  // output channel next to the server's own FATAL line.
  lc.onDidChangeState((e) => log(`language server: ${State[e.oldState]} -> ${State[e.newState]}`));

  lc.onNotification(statusNotification, (payload: StatusPayload) => {
    lastServerStatus = payload;
    updateStatus();
    SettingsPanel.refresh();
  });

  lc.onNotification(progressNotification, (payload: ProgressPayload) => {
    statusBar.setPhase(payload.phase, payload.state, payload.detail);
  });

  await lc.start();
  context.subscriptions.push({ dispose: () => void lc.stop() });

  const lookupLoc: LocLookup = (key, language) =>
    lc.sendRequest<LocEntryInfo[]>(lookupLocRequest, { key, language } satisfies LookupLocParams);

  // ---- mod file watching (forwarded to the server) --------------------------

  let modWatchers: vscode.FileSystemWatcher[] = [];
  const notifyModFileChanged = (fsPath: string) => {
    void lc.sendNotification(modFileChangedNotification, { fsPath });
    if (["project.json", "calendar.json"].includes(path.basename(fsPath))) {
      const oldRoots = watchedRoots(cfg);
      cfg = resolveConfig();
      if (watchedRoots(cfg) !== oldRoots) {
        wireModWatcher();
        reapplyLanguages();
      }
      tiger.refreshStatus();
      updateInfoDocContext(cfg);
      updateStatus();
      descriptorFeature.refresh();
      SettingsPanel.refresh();
      void lc.sendNotification(configChangedNotification, toSettings(cfg));
    }
  };
  // One watcher per DISTINCT TOP-LEVEL root (§B5): the mod plus every parent
  // mod, so edits in a parent (multi-mod / compat-patch workspaces) re-index
  // too, minus the nested and under-the-game roots whose recursive watcher
  // would only report the same file a second time.
  const wireModWatcher = () => {
    for (const w of modWatchers) w.dispose();
    modWatchers = [];
    const watchRoots = planWatchRoots([cfg.modPath, ...cfg.parentPaths], cfg.gamePath);
    log(`watching ${watchRoots.length} root(s) for mod file changes`);
    for (const root of watchRoots) {
      // .mod included so origin labels (descriptor name= in hovers) stay fresh.
      // calendar.json: the mod's display calendar (.px-toolkit/calendar.json),
      // which the server caches per mod until the file changes.
      for (const glob of [
        "**/*.{txt,yml,gui,mod}",
        "**/gfx/**/*.asset",
        "**/calendar.json",
        ...indexConfigWatchPatterns(metaFor(cfg.gameId)),
      ]) {
        const w = vscode.workspace.createFileSystemWatcher(
          new vscode.RelativePattern(vscode.Uri.file(root), glob)
        );
        w.onDidChange((uri) => notifyModFileChanged(uri.fsPath));
        w.onDidCreate((uri) => notifyModFileChanged(uri.fsPath));
        w.onDidDelete((uri) => notifyModFileChanged(uri.fsPath));
        modWatchers.push(w);
      }
    }
  };
  wireModWatcher();
  context.subscriptions.push({ dispose: () => modWatchers.forEach((w) => w.dispose()) });

  const watchedRoots = (c: PxConfig) => [c.gameId, c.modPath ?? "", ...c.parentPaths].join(";");

  // Recompute config-dependent state when settings change.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("px")) return;
      const oldRoots = watchedRoots(cfg);
      cfg = resolveConfig();
      WikiPanel.refresh(metaFor(cfg.gameId));
      tiger.resetErrorNotice();
      tiger.refreshStatus();
      updateStatus();
      updateInfoDocContext(cfg);
      if (watchedRoots(cfg) !== oldRoots) {
        wireModWatcher();
        reapplyLanguages();
      }
      descriptorFeature.refresh();
      void lc.sendNotification(configChangedNotification, toSettings(cfg));
      // Re-run tiger so changed diagnostics suppression settings take effect.
      if (e.affectsConfiguration("px.diagnostics")) tiger.run(false);
    })
  );

  // Adding/removing workspace folders changes the parent-mod set (and possibly
  // the default modPath): recompute, rewire, re-run language detection.
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      cfg = resolveConfig();
      WikiPanel.refresh(metaFor(cfg.gameId));
      updateStatus();
      // Same trigger the PX item's visibility uses: a folder change can turn
      // the workspace into (or out of) a mod workspace, and tiger's gate
      // must follow.
      tiger.refreshStatus();
      updateInfoDocContext(cfg);
      wireModWatcher();
      reapplyLanguages();
      descriptorFeature.refresh();
      void lc.sendNotification(configChangedNotification, toSettings(cfg));
    })
  );

  // ---- client-side providers -------------------------------------------------

  registerEncodingFix(context, () => cfg);
  const tracker = new LocReferenceTracker();
  tracker.wire(context);
  context.subscriptions.push(
    vscode.languages.registerDefinitionProvider(
      LOC_SELECTOR,
      new LocFileDefinitionProvider(tracker, () => cfg)
    ),
    registerSimulateEventLens(() => cfg.isCk3Workspace)
  );

  // Title button "Open .info Reference" shows only when the active file maps to
  // a game folder that has a relevant _*.info doc.
  updateInfoDocContext(cfg);
  context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => updateInfoDocContext(cfg)));

  // ---- commands ---------------------------------------------------------------

  const localizationConfig = (arg?: unknown) =>
    configForLocalizationTarget(cfg, typeof arg === "string" ? undefined : arg, focus.current());
  const focusedConfig = async (): Promise<PxConfig> => {
    if (!focus.current()) await vscode.commands.executeCommand("px.pickFocusMod");
    return { ...cfg, modPath: focus.current() };
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("px.migrateToolkitStorage", async () => {
      const report = await upgradeStorage();
      updateStatus();
      wireModWatcher();
      descriptorFeature.refresh();
      SettingsPanel.refresh();
      void lc.sendNotification(configChangedNotification, toSettings(cfg));
      const issues = report.conflicts.length + report.errors.length;
      const text = issues
        ? `Settings upgrade finished with ${issues} items needing attention. Existing values were kept.`
        : report.noOp
          ? "Toolkit settings already use the current storage format."
          : "Toolkit settings upgraded. Legacy files were kept for recovery.";
      const show = issues ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
      if ((await show(text, "Show upgrade report")) === "Show upgrade report") output?.show(true);
      return report;
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void vscode.commands.executeCommand("px.migrateToolkitStorage");
    }),
    vscode.commands.registerCommand("px.reloadScriptDocs", async () => {
      const result = await lc.sendRequest<ReloadDocsResult>(reloadDocsRequest, { force: true });
      void vscode.window.showInformationMessage(
        `Paradox Modding Toolkit: reloaded script docs and data types (${result.tokens} engine tokens).`
      );
    }),
    vscode.commands.registerCommand("px.dumpIndexStats", async () => {
      const stats = await lc.sendRequest<IndexStats>(indexStatsRequest);
      log(`index stats: ${JSON.stringify(stats, null, 2)}`);
      output.show(true);
    }),
    vscode.commands.registerCommand("px.runTiger", (arg?: unknown) => {
      const root = configForTarget(cfg, arg).modPath;
      if (root) tiger.run(true, root);
    }),
    vscode.commands.registerCommand("px.insertSnippet", () =>
      insertSnippetCommand((method, params) => lc.sendRequest(method, params))
    ),
    vscode.commands.registerCommand("px.exportSnippets", () =>
      exportSnippetsCommand(context.globalStorageUri, (method, params) => lc.sendRequest(method, params))
    ),
    // Target of the "N references" hover link: open the references peek for
    // the hovered site (the LSP reference provider supplies the locations).
    vscode.commands.registerCommand(
      "px.showReferences",
      async (uriStr: string, line: number, character: number) => {
        const uri = vscode.Uri.parse(uriStr);
        const position = new vscode.Position(line, character);
        const locations =
          (await vscode.commands.executeCommand<vscode.Location[]>(
            "vscode.executeReferenceProvider",
            uri,
            position
          )) ?? [];
        await vscode.commands.executeCommand("editor.action.showReferences", uri, position, locations);
      }
    ),
    ...["px.editLocalization", "px.createLocalization", "px.overrideLocalization"].map((command) =>
      vscode.commands.registerCommand(command, (arg?: unknown) =>
        editLocalizationCommand(lookupLoc, localizationConfig(arg), notifyModFileChanged, arg)
      )
    ),
    vscode.commands.registerCommand("px.configureLocalizationDefaults", async (arg?: unknown) => {
      const target = arg === undefined ? await focusedConfig() : configForTarget(cfg, arg);
      return configureLocalizationDefaults(target);
    }),
    vscode.commands.registerCommand("px.addVanillaFile", async (arg?: unknown) =>
      importVanillaFile(await focusedConfig(), arg)
    ),
    vscode.commands.registerCommand("px.addVanillaDirectory", async (arg?: unknown) =>
      importVanillaFolder(await focusedConfig(), arg)
    ),
    vscode.commands.registerCommand("px.openLocalizationSideBySide", (arg?: unknown) =>
      openLocalizationSideBySide(lookupLoc, arg, localizationConfig(arg))
    ),
    vscode.commands.registerCommand("px.jumpToScriptReference", (arg?: unknown) =>
      jumpToScriptReference(tracker, configForTarget(cfg, arg), arg)
    ),
    vscode.commands.registerCommand("px.declareCalendar", (arg?: unknown) =>
      declareCalendarCommand(arg ? configForTarget(cfg, arg) : cfgForActive())
    ),
    vscode.commands.registerCommand("px.insertDate", () => insertDateCommand(cfgForActive())),
    vscode.commands.registerCommand("px.generateCalendarLoc", () =>
      generateCalendarLocCommand(cfgForActive())
    ),
    vscode.commands.registerCommand("px.createTranslation", (arg?: unknown) =>
      createTranslationCommand(
        configForTarget(cfg, arg ?? (focus.current() ? { modRoot: focus.current() } : undefined)),
        log
      )
    ),
    vscode.commands.registerCommand("px.createTranslationMod", () => createTranslationModCommand(cfg, log)),
    vscode.commands.registerCommand("px.openInfoDocs", (uri?: vscode.Uri) => openInfoDocsCommand(cfg, uri)),
    vscode.commands.registerCommand("px.openVanillaExamples", (uri?: vscode.Uri) =>
      openVanillaExamplesCommand(uri)
    ),
    vscode.commands.registerCommand("px.convertImages", (arg?: vscode.Uri, multi?: vscode.Uri[]) =>
      convertImagesCommand("images", arg, multi)
    ),
    vscode.commands.registerCommand("px.convertDdsToImage", (arg?: vscode.Uri, multi?: vscode.Uri[]) =>
      convertImagesCommand("fromDds", arg, multi)
    ),
    vscode.commands.registerCommand("px.openDdsPreview", (arg?: vscode.Uri) => {
      const uri = arg ?? vscode.window.activeTextEditor?.document.uri;
      if (uri) return vscode.commands.executeCommand("vscode.openWith", uri, "px.ddsPreview");
    }),
    vscode.commands.registerCommand("px.convertToDds", (arg?: vscode.Uri, multi?: vscode.Uri[]) =>
      convertImagesCommand("toDds", arg, multi)
    ),
    // The guidelines are one page of the Wiki now, so the palette entry opens
    // the hub there instead of a panel of its own.
    vscode.commands.registerCommand("px.imageGuidelines", () =>
      WikiPanel.show(context, metaFor(cfg.gameId), wikiDeps(), IMAGE_GUIDELINES_ARTICLE)
    ),
    DdsPreviewProvider.register(context)
  );
  registerMeshPreview(
    context,
    () => client,
    () => cfg
  );
  registerFileTools(context, () => cfg, log);

  // ---- overview suite --------------------------------------------------------

  // Created here (not with the watcher commands below) because the Project
  // webview shows the watcher switch and the focus mod.
  const errorLog = new ErrorLogWatcher(() => cfg, log);
  context.subscriptions.push(errorLog);
  const fetchCreatorForm = async (
    params: DefinitionFormParams,
    arg?: unknown
  ): Promise<DefinitionForm | null> => {
    const selected = arg as DefinitionTarget | undefined;
    const form = await lc.sendRequest<DefinitionForm | null>(definitionFormRequest, {
      ...params,
      ...(params.name && params.name === definitionName(arg) && arg !== undefined && typeof arg !== "string"
        ? { file: targetUri(arg)?.fsPath }
        : {}),
    });
    const destination = selected?.destination;
    const root = configForTarget(cfg, arg).modPath;
    if (form && destination && root && containsPath(path.join(root, form.folder), destination))
      return { ...form, folder: path.relative(root, destination).replace(/\\/g, "/") };
    return form;
  };
  const creatorFolders = async () =>
    (
      await Promise.all(
        (metaFor(cfg.gameId).creators ?? [])
          .filter((c) => CREATOR_COMMANDS[c.kind])
          .map(async (creator) => {
            const form = await lc.sendRequest<DefinitionForm | null>(definitionFormRequest, {
              kind: creator.kind,
              modRoot: cfg.modPath,
            });
            return form ? { kind: creator.kind, folder: form.folder } : null;
          })
      )
    ).filter((entry): entry is { kind: string; folder: string } => entry !== null);
  registerTargetContexts(
    context,
    () => cfg,
    async () => (await creatorFolders()).map((entry) => entry.folder)
  );
  registerDefinitionContext(context);
  const focus = new FocusMod(context.workspaceState, () => cfg);
  const views = registerPxViews(context, lc, () => cfg, focus);
  registerVanillaTargetContexts(context, () => cfg);
  const refreshLocalizationContext = registerLocalizationContext(context, lookupLoc, () =>
    localizationConfig()
  );
  context.subscriptions.push(focus.onDidPin(refreshLocalizationContext));
  registerCompatch(context, () => cfg);
  registerCompatchValidation(context, () => cfg);
  registerMigrations(context, () => cfg);
  registerCompatibilityPatches(context, () => cfg);
  context.subscriptions.push(
    vscode.commands.registerCommand("px.updateThisMod", (arg?: unknown) => {
      requireExperimentalFeatures();
      const modRoot = configForTarget(cfg, arg).modPath;
      if (modRoot) return vscode.commands.executeCommand("px.updateModForGame", { modRoot });
    }),
    ...(
      ["px.focusThisMod", "px.includeThisMod", "px.excludeThisMod", "px.addThisModAsDependency"] as const
    ).map((id) =>
      vscode.commands.registerCommand(id, async (arg?: unknown) => {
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

  // Hoisted: the Wiki commands above are registered before `views` exists, but
  // they only call this once the user opens the panel.
  function wikiDeps(): WikiDeps {
    return {
      modReport: () => buildModReport(lc, views.focusRoot()),
      gamePath: (meta) => {
        return referenceGamePaths(meta, cfg).gamePath;
      },
    };
  }
  dashboard = registerDashboardView(context, {
    getCfg: () => cfg,
    focus,
    errorLog,
    workspaceState: context.workspaceState,
  });
  context.subscriptions.push(
    // A wrapper, because a menu contribution cannot pass the filter query to
    // the built-in command. The `@ext:` query filters the Shortcuts UI to this
    // extension; if a VS Code build ever shows an empty list, "px." is the
    // fallback query.
    // The toolkit's community server: the Project panel's Info group and the
    // palette both land here. Permanent invite, so it never needs a refresh.
    vscode.commands.registerCommand("px.openDiscord", () =>
      vscode.env.openExternal(vscode.Uri.parse("https://discord.gg/DfEJ2H9hj4"))
    ),
    vscode.commands.registerCommand("px.openKeybindings", () =>
      vscode.commands.executeCommand("workbench.action.openGlobalKeybindings", "@ext:jdeffner.px-toolkit")
    ),
    vscode.commands.registerCommand("px.openSettings", (key?: string) => {
      SettingsPanel.show(context, { getCfg: () => cfg, getStatus: () => lastServerStatus }, key);
    }),
    // Since VS Code 1.135 the settings editor opens as a modal overlay whenever
    // workbench.editor.useModal is not "off" (default "some"); the preferences
    // service decides that before any command argument is read, and the group id
    // that would override it is stripped from the command's options. Merging the
    // modal part back into the main window is the only command-level route to a
    // normal tab, and the move carries the search query in the editor view state.
    vscode.commands.registerCommand("px.openNativeSettings", async () => {
      const command =
        vscode.workspace.workspaceFolders?.length || vscode.workspace.workspaceFile
          ? "workbench.action.openWorkspaceSettings"
          : "workbench.action.openSettings";
      await vscode.commands.executeCommand(command, {
        query: "@ext:jdeffner.px-toolkit",
      });
      // Undefined on builds before 1.135, where neither the setting nor the
      // move command exists.
      const useModal = vscode.workspace.getConfiguration("workbench.editor").get<string>("useModal");
      if (useModal !== undefined && useModal !== "off")
        await vscode.commands.executeCommand("workbench.action.moveModalEditorToMain");
    }),
    // Checked = visible, so the setting stores the INVERSE of the picks. The
    // catalog is the panel's own row list for the active game, which is why it
    // is built with the live problem count. Global scope: panel taste is
    // personal, not per project. The config listener refreshes the panel.
    vscode.commands.registerCommand("px.customizeSidebar", async () => {
      type Item = vscode.QuickPickItem & { command: string };
      const hidden = new Set(hiddenRows());
      const items: Item[] = [
        ...actionGroups(metaFor(cfg.gameId), errorLog.problemCount, experimentalFeaturesEnabled())
          .filter((g) => PROJECT_GROUPS.includes(g.label))
          .flatMap((g) =>
            g.items.map((it) => ({
              label: `${g.label}: ${it.label}`,
              description: it.command,
              picked: !hidden.has(it.command),
              command: it.command,
            }))
          ),
      ];
      const picked = await vscode.window.showQuickPick(items, {
        canPickMany: true,
        title: "Customize the Project panel rows",
        placeHolder: "Checked rows show in the Project panel; unchecked ones are hidden",
      });
      if (!picked) return;
      const visible = new Set(picked.map((i) => i.command));
      const next = items.filter((i) => !visible.has(i.command)).map((i) => i.command);
      // Ids for rows this game never shows (another game's tiger rows) are
      // kept, so switching games back restores what was hidden there.
      const unknown = hiddenRows().filter((id) => !items.some((i) => i.command === id));
      await vscode.workspace
        .getConfiguration("px")
        .update("sidebar.hidden", [...next, ...unknown], vscode.ConfigurationTarget.Global);
    })
  );
  // Event-graph fetches carry the focus mod (unless a call already scoped it),
  // so the graph shows the mod the sidebar shows.
  const fetchGraph = (params: EventGraphParams) =>
    lc.sendRequest<EventGraph>(eventGraphRequest, { modRoot: views.focusRoot(), ...params });
  const fetchEventDetail = (id: string, file?: string) =>
    lc.sendRequest<EventDetail | null>(eventDetailRequest, { id, file } satisfies EventDetailParams);
  // Inspector actions: loc writes reuse the BOM-correct edit machinery; the
  // option scaffold inserts before the event's closing brace and creates loc.
  const graphActions = (modRoot: string | null): EventGraphActions => {
    const actionCfg = { ...cfg, modPath: modRoot };
    const writers = new EventGraphWriters();
    return {
      fetchDetail: fetchEventDetail,
      // The dropdowns in the graph inspector offer only what the server knows:
      // the profile's structure table, the schema's reference fields resolved
      // through the index, and the script_docs tokens.
      fetchVocabulary: () =>
        lc.sendRequest<EventVocabularyResult>(eventVocabularyRequest, {
          modRoot,
        } satisfies EventVocabularyParams),
      // A nested row's value resolved to the set it belongs to (a secret, a
      // trait…), so the inspector can offer the honest dropdown the static
      // key-name vocabulary cannot.
      fetchValueOptions: (value: string) =>
        lc.sendRequest<EventValueOptionsResult | null>(eventValueOptionsRequest, {
          value,
          modRoot,
        } satisfies EventValueOptionsParams),
      fetchBanner: (theme: string) =>
        lc.sendRequest<EventBannerResult>(eventBannerRequest, { theme } satisfies EventBannerParams),
      textureRoots: () => ({ gamePath: actionCfg.gamePath, modPath: actionCfg.modPath }),
      notifyChanged: notifyModFileChanged,
      async editLoc(key: string, value: string, file?: string, line?: number): Promise<void> {
        if (
          file !== undefined &&
          line !== undefined &&
          writableRoot(vscode.Uri.file(file), actionCfg) === modRoot
        ) {
          if (!(await replaceLocLineValue(file, line, key, value)))
            throw new Error(`Localization key ${key} is no longer in the file`);
          notifyModFileChanged(file);
          return;
        }
        if (!actionCfg.modPath) throw new Error("no mod folder configured");
        // Vanilla-only keys go to the replace override; new keys to the mod's
        // sibling loc file — never new keys into localization/replace.
        const target = await writeLocSmart(actionCfg, lookupLoc, key, value);
        notifyModFileChanged(target);
      },
      async addOption(id: string, file: string, _endLine: number, count: number): Promise<void> {
        // The loc key belongs to the mod that owns the event file (multi-mod).
        const owner = modRootFor(file, actionCfg);
        const locCfg = owner && owner !== actionCfg.modPath ? { ...actionCfg, modPath: owner } : actionCfg;
        await writers.addOption(id, file, count, async (optionKey) => {
          notifyModFileChanged(file);
          if (locCfg.modPath) {
            const locFile = await upsertNewModLoc(locCfg, optionKey, "New option");
            notifyModFileChanged(locFile);
          }
        });
      },
      async createEvent(
        id: string,
        file: string | null,
        type: string,
        title: string,
        desc: string,
        options: number
      ): Promise<void> {
        if (!/^[A-Za-z0-9_-]+\.\d+$/.test(id)) throw new Error("Use an event id in namespace.number format");
        const ns = id.split(".")[0];
        let target = file;
        if (!target) {
          if (!actionCfg.modPath) throw new Error("no mod folder configured");
          target = path.join(actionCfg.modPath, "events", `${ns}_events.txt`);
        }
        const owner = modRootFor(target, actionCfg);
        const locCfg = owner && owner !== actionCfg.modPath ? { ...actionCfg, modPath: owner } : actionCfg;
        await writers.createEvent(id, target, type, title, desc, options, async (key, value) => {
          notifyModFileChanged(target);
          if (locCfg.modPath) notifyModFileChanged(await upsertNewModLoc(locCfg, key, value));
        });
      },
    };
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("px.refreshViews", () => views.refreshAll()),
    // Reads the FOCUSED mod's declared dependencies, so in a multi-mod
    // workspace the picker flags the right mod's parents.
    vscode.commands.registerCommand("px.addDependencyMod", () =>
      addDependencyModCommand(cfg, views.focusRoot())
    ),
    vscode.commands.registerCommand("px.reduceEditorLoad", () => reduceEditorLoadCommand()),
    vscode.commands.registerCommand("px.showDependencies", async (arg?: unknown) => {
      const target = await targetPosition(arg);
      if (!target) return;
      const params: DependenciesParams = { uri: target.document.uri.toString(), position: target.position };
      const result = await lc.sendRequest<DependenciesResult>(dependenciesRequest, params);
      views.showDependencies(result);
      await vscode.commands.executeCommand("px.dependencies.focus");
      if (!result.def) void vscode.window.showInformationMessage("No indexed definition at this location.");
    }),
    vscode.commands.registerCommand("px.simulateEvent", async (arg?: unknown) => {
      if (!metaFor(cfg.gameId).eventNamespaces) return;
      const selected = arg as DefinitionTarget | undefined;
      let id = typeof arg === "string" && arg ? arg : (selected?.pxKey ?? selected?.pxDefinitionId);
      let file = id && typeof arg !== "string" ? targetUri(arg)?.fsPath : undefined;
      if (!id) {
        const target = await targetPosition(arg);
        if (target) {
          const result = await lc.sendRequest<DependenciesResult>(dependenciesRequest, {
            uri: target.document.uri.toString(),
            position: target.position,
          } satisfies DependenciesParams);
          if (result.def?.kind === "event") {
            id = result.def.name;
            file = result.def.file;
          }
        }
        if (!id && arg === undefined) id = (await resolveEventIdAtCursor(lc)) ?? undefined;
      }
      if (!id) return;
      EventSimPanel.show(
        file
          ? (eventId) =>
              lc.sendRequest<EventDetail | null>(eventDetailRequest, {
                id: eventId,
                ...(eventId === id ? { file } : {}),
              })
          : fetchEventDetail,
        id
      );
    }),
    vscode.commands.registerCommand("px.showEventGraph", async (arg?: unknown) => {
      if (!metaFor(cfg.gameId).eventNamespaces) return;
      if (arg === undefined) {
        const params = seedGraphParams(cfg);
        EventGraphPanel.show(context, fetchGraph, params, graphActions(params.modRoot ?? views.focusRoot()));
        return;
      }
      const explicit = arg as DefinitionTarget;
      if (typeof explicit?.modRoot === "string" && !explicit.pxLoc && !explicit.pxSourceFile) {
        const root = writableRoot(vscode.Uri.file(explicit.modRoot), cfg);
        if (root) EventGraphPanel.show(context, fetchGraph, { modRoot: root }, graphActions(root));
        return;
      }
      const doc = await targetDocument(arg);
      if (!doc) return;
      const selected = arg as DefinitionTarget;
      const root = selected.pxKey ?? selected.pxDefinitionId;
      const namespace = /(?:^|\n)\s*namespace\s*=\s*([A-Za-z0-9_-]+)/.exec(doc.getText())?.[1];
      const modRoot = writableRoot(doc.uri, cfg);
      if (!modRoot) {
        const choice = await vscode.window.showInformationMessage(
          "Event Graph shows indexed workspace mods. This source belongs to game data or a read-only dependency.",
          "Open Source"
        );
        if (choice === "Open Source") await vscode.window.showTextDocument(doc);
        return;
      }
      EventGraphPanel.show(
        context,
        fetchGraph,
        { modRoot, ...(root ? { root } : namespace ? { namespace } : {}), connectedOnly: false },
        {
          ...graphActions(modRoot),
          fetchDetail: (id, file) =>
            lc.sendRequest<EventDetail | null>(eventDetailRequest, {
              id,
              file: file ?? (id === root ? doc.uri.fsPath : undefined),
            }),
        }
      );
    }),
    // The argument is optional: the palette entry opens the hub, the Problems
    // view's "Explain Code" names the diagnostic article it wants.
    vscode.commands.registerCommand("px.openWiki", (arg?: unknown) => {
      WikiPanel.show(context, metaFor(cfg.gameId), wikiDeps(), typeof arg === "string" && arg ? arg : null);
    }),
    // The Credits are a wiki page; the Project panel's Info row keeps the command.
    vscode.commands.registerCommand("px.openCredits", () => {
      WikiPanel.show(context, metaFor(cfg.gameId), wikiDeps(), CREDITS_ARTICLE);
    }),
    // The argument is optional: the palette entry and the Project panel open
    // the catalog, a hover link names the article it wants.
    vscode.commands.registerCommand("px.showExamplesWiki", (arg?: unknown) => {
      const selected =
        typeof arg === "object" && arg !== null ? (arg as { gameId?: unknown }).gameId : undefined;
      if (
        typeof arg === "object" &&
        arg !== null &&
        Object.hasOwn(arg, "gameId") &&
        (typeof selected !== "string" || !Object.hasOwn(GAME_METAS, selected))
      ) {
        void vscode.window.showErrorMessage("Examples Wiki: the requested reference game is not supported.");
        return;
      }
      const meta =
        typeof selected === "string" && Object.hasOwn(GAME_METAS, selected)
          ? GAME_METAS[selected]
          : metaFor(cfg.gameId);
      const reference: ExampleWikiContext | undefined =
        meta.id !== cfg.gameId
          ? { gameId: meta.id, ...referenceGamePaths(meta, cfg), locLanguage: cfg.locLanguage }
          : undefined;
      ExampleWikiPanel.show(
        context,
        {
          gameId: meta.id,
          gameName: meta.name,
          shortName: meta.shortName,
          contextKey: JSON.stringify(reference ?? [cfg.gameId, cfg.gamePath, cfg.logsPath, cfg.locLanguage]),
          fetchIndex: (refresh) =>
            lc.sendRequest<ExampleWikiIndex>(
              exampleWikiRequest,
              reference ? { context: reference, refresh } : null
            ),
          fetchEntry: (params: ExampleWikiEntryParams) =>
            lc.sendRequest<ExampleWikiDetail | null>(exampleWikiEntryRequest, {
              ...params,
              ...(reference ? { context: reference } : {}),
            }),
        },
        parseExampleWikiTarget(arg)
      );
    }),
    vscode.commands.registerCommand("px.showGuiTree", async (arg?: unknown) => {
      const document = await targetDocument(arg, ".gui");
      if (!document) return;
      GuiTreePanel.show(
        (uri, text) =>
          lc.sendRequest<GuiTree>(guiTreeRequest, { uri: uri.toString(), text } satisfies GuiTreeParams),
        document
      );
    }),
    vscode.commands.registerCommand("px.guiTreeToggleParents", () => GuiTreePanel.toggleParents()),
    vscode.commands.registerCommand("px.openGuiEditor", async (arg?: unknown) => {
      // The editor draws real pixels, so it needs the game's own measured text
      // metrics; without them every text box would be sized by another game's
      // font. The .gui LANGUAGE features (completion, hovers, diagnostics, the
      // widget tree) need no calibration and stay on for every game.
      if (!guiEditorSupported(cfg.gameId)) {
        const meta = metaFor(cfg.gameId);
        void vscode.window.showInformationMessage(
          `Paradox Modding Toolkit: the GUI editor is not calibrated for ${meta.name} yet, ` +
            `so its canvas would place widgets wrongly. ` +
            `.gui editing and the GUI Widget Tree work for ${meta.name}.`
        );
        return;
      }
      const document = await targetDocument(arg, ".gui");
      if (!document) return;
      if (!writableRoot(document.uri, cfg)) {
        const choice = await vscode.window.showInformationMessage(
          "The GUI editor writes to a workspace mod. Use the Widget Tree to inspect this read-only source.",
          "Show Widget Tree"
        );
        if (choice) await vscode.commands.executeCommand("px.showGuiTree", document.uri);
        return;
      }
      GuiEditorPanel.show(
        context,
        (uri, text, visibility, textOptions) =>
          lc.sendRequest<GuiLayoutResult>(guiLayoutRequest, {
            uri: uri.toString(),
            text,
            visibility,
            loc: textOptions.loc,
            previewValues: textOptions.previewValues,
          } satisfies GuiLayoutParams),
        (uri, text, line, placement) =>
          lc.sendRequest<GuiWidgetInfo | null>(guiWidgetInfoRequest, {
            uri: uri.toString(),
            text,
            line,
            placement,
          } satisfies GuiWidgetInfoParams),
        (uri, text, request) =>
          lc.sendRequest<GuiSourceEditResult | null>(guiSourceEditRequest, {
            uri: uri.toString(),
            text,
            ...request,
          } satisfies GuiSourceEditParams),
        (uri, text) =>
          lc.sendRequest<GuiVocabularyResult>(guiVocabularyRequest, {
            uri: uri.toString(),
            text,
          } satisfies GuiVocabularyParams),
        (uri, text, line) =>
          lc.sendRequest<GuiDependenciesResult>(guiDependenciesRequest, {
            uri: uri.toString(),
            text,
            line,
          } satisfies GuiDependenciesParams),
        (uri, text, entries) =>
          lc.sendRequest<GuiPreviewResult>(guiPreviewRequest, {
            uri: uri.toString(),
            text,
            entries,
          } satisfies GuiPreviewParams),
        (file) =>
          lc.sendRequest<GuiSaveValuesResult>(guiSaveValuesRequest, {
            path: file,
          } satisfies GuiSaveValuesParams),
        // A mod's own key wins over the game's, which is the order lookupLoc answers in.
        async (key) => (await lookupLoc(key)).find((e) => e.value !== undefined)?.value,
        document,
        { gamePath: cfg.gamePath, modPath: writableRoot(document.uri, cfg) },
        metaFor(cfg.gameId)
      );
    }),
    // The argument is optional: the palette entry and the Project panel open a
    // blank form, an "edit this trait" caller names the definition.
    vscode.commands.registerCommand("px.createTrait", (arg?: unknown) => {
      const meta = metaFor(cfg.gameId);
      if (!creatorSupported(cfg.gameId, "trait")) {
        void vscode.window.showInformationMessage(
          `Paradox Modding Toolkit: no Trait Creator has been built for ${meta.name} yet.`
        );
        return;
      }
      const named = definitionName(arg);
      TraitCreatorPanel.show(context, {
        cfg: configForTarget(cfg, typeof arg === "string" ? undefined : arg),
        meta,
        actions: {
          fetchForm: (params) => fetchCreatorForm(params, arg),
          editDefinition: (params) => lc.sendRequest<DefinitionEditResult>(definitionEditRequest, params),
          fetchModifierFormats: (params) =>
            lc.sendRequest<ModifierFormatsResult | null>(modifierFormatsRequest, params),
        },
        lookupLoc,
        ...(named ? { name: named } : {}),
      });
    }),
    // Same shape as px.createTrait: the palette entry and the Project panel
    // open a blank form, and a caller that means one tradition names it (the
    // Culture Creator's tradition rows are the caller this is for).
    vscode.commands.registerCommand("px.createTradition", (arg?: unknown) => {
      const meta = metaFor(cfg.gameId);
      if (!creatorSupported(cfg.gameId, "culture_tradition")) {
        void vscode.window.showInformationMessage(
          `Paradox Modding Toolkit: no Tradition Creator has been built for ${meta.name} yet.`
        );
        return;
      }
      const named = definitionName(arg);
      TraditionCreatorPanel.show(context, {
        cfg: configForTarget(cfg, typeof arg === "string" ? undefined : arg),
        meta,
        actions: {
          fetchForm: (params) => fetchCreatorForm(params, arg),
          editDefinition: (params) => lc.sendRequest<DefinitionEditResult>(definitionEditRequest, params),
          fetchModifierFormats: (params) =>
            lc.sendRequest<ModifierFormatsResult | null>(modifierFormatsRequest, params),
          fetchLocText: (params) => lc.sendRequest<LocTextResult>(locTextRequest, params),
        },
        lookupLoc,
        ...(named ? { name: named } : {}),
      });
    }),
    // `arg` is the optional target ({ name, label }): the Dynasty Tree and
    // "New Coat of Arms…" open the panel straight on the arms they mean. Which
    // panel that is comes from the profile plus what is on disk: CK3 gets the
    // designer rebuilt from its own designer files, every other game the Flag
    // Builder, and so does CK3 when those files are not there to read.
    vscode.commands.registerCommand("px.openFlagBuilder", (arg?: unknown) => {
      if (!requireFlagBuilder()) return;
      const options = { ...coaPanelOptions(), target: coaTargetArg(arg) };
      if (coaDesignerAvailable(options.roots))
        CoaDesignerPanel.show(context, { ...options, fetchLocText: coaFrameLocText });
      else FlagBuilderPanel.show(context, options);
    }),
    // The designer by name, for a keybinding or another extension that wants
    // it whatever the routing above would pick.
    vscode.commands.registerCommand("px.openCoaDesigner", (arg?: unknown) => {
      const options = { ...coaPanelOptions(), target: coaTargetArg(arg) };
      if (!coaDesignerAvailable(options.roots)) {
        void vscode.window.showInformationMessage(
          `Paradox Modding Toolkit: ${metaFor(cfg.gameId).name} ships no Coat of Arms designer files to build the designer from.`
        );
        return;
      }
      CoaDesignerPanel.show(context, { ...options, fetchLocText: coaFrameLocText });
    }),
    vscode.commands.registerCommand("px.createCoatOfArms", () => {
      if (!requireFlagBuilder()) return;
      void createCoatOfArmsCommand(lc, views.focusRoot());
    }),
    // The argument is optional: the palette entry opens the picker, a deep link
    // names the dynasty it wants.
    vscode.commands.registerCommand("px.openDynastyTree", (arg?: unknown) => {
      const meta = metaFor(cfg.gameId);
      // Same host-side gate as the other creators: the profile lists the ones
      // built against that game's own files. The server's `supported: false`
      // still covers a client that gets here another way.
      if (!creatorSupported(cfg.gameId, "dynasty_tree")) {
        void vscode.window.showInformationMessage(
          `Paradox Modding Toolkit: no Dynasty Tree has been built for ${meta.name} yet.`
        );
        return;
      }
      const mods = [...(cfg.modPath ? [cfg.modPath] : []), ...cfg.workspaceMods]
        .filter((p, i, all) => all.indexOf(p) === i)
        .map((p) => ({ label: readModName(p), path: p }));
      // Nothing to write into, or nothing to read: say which, in the words the
      // setup flow uses, instead of opening a panel that cannot do anything.
      const problems: string[] = [];
      if (mods.length === 0)
        problems.push(
          "No mod folder found. Open your mod folder (the one with the mod's descriptor) as a workspace folder."
        );
      if (!cfg.gamePath)
        problems.push(
          `No game folder set, so only your own dynasties are listed. Set px.gamePath to .../steamapps/common/${meta.name}/game`
        );
      DynastyTreePanel.show(
        context,
        {
          fetchTree: (params) => lc.sendRequest<DynastyTreeResult>(dynastyTreeRequest, params),
          fetchOptions: (params) =>
            lc.sendRequest<EventValueOptionsResult | null>(eventValueOptionsRequest, params),
          editDefinition: (params) => lc.sendRequest<DefinitionEditResult>(definitionEditRequest, params),
          writeLoc: (key, value) => writeLocSmart(cfg, lookupLoc, key, value),
          locTarget: (key) => locTargetFile(cfg, lookupLoc, key),
          prepareLoc: (key, modRoot) =>
            prepareLocalizationWrite({ ...cfg, modPath: modRoot ?? views.focusRoot() }, lookupLoc, key),
          fetchForm: (params) => fetchCreatorForm(params, arg),
          fetchModifierFormats: (params) =>
            lc.sendRequest<ModifierFormatsResult | null>(modifierFormatsRequest, params),
          lookupLoc,
          fetchLocText: (params) => lc.sendRequest<LocTextResult>(locTextRequest, params),
        },
        {
          cfg: configForTarget(cfg, typeof arg === "string" ? undefined : arg),
          meta,
          mods,
          modRoot: views.focusRoot(),
          setupProblem: problems.join(" ") || undefined,
        },
        typeof arg === "object" && arg !== null && typeof (arg as { dynasty?: unknown }).dynasty === "string"
          ? (arg as { dynasty: string }).dynasty
          : undefined
      );
    }),
    // A creator row of the Create group. The profile decides which games have
    // one (GameMeta.creators); a game with no culture folder gets an honest
    // "nothing to write" from the form request rather than an empty panel.
    vscode.commands.registerCommand("px.createCulture", (arg?: unknown) => {
      const active = configForTarget(cfg, typeof arg === "string" ? undefined : arg);
      if (!metaFor(active.gameId).creators?.some((c) => c.kind === "culture")) {
        void vscode.window.showInformationMessage(
          `Paradox Modding Toolkit: the Culture Creator is not built for ${metaFor(active.gameId).name} yet.`
        );
        return;
      }
      CultureCreatorPanel.show(
        context,
        active,
        {
          fetchForm: (params: DefinitionFormParams) => fetchCreatorForm(params, arg),
          applyEdits: (params: DefinitionEditParams) =>
            lc.sendRequest<DefinitionEditResult>(definitionEditRequest, params),
          lookupLoc,
        },
        definitionName(arg)
      );
    }),
    // The optional argument opens an existing track (a Project-panel row, a
    // future context menu); with none the panel starts on a fresh one.
    vscode.commands.registerCommand("px.createDynastyLegacy", (arg?: unknown) => {
      const active = configForTarget(cfg, typeof arg === "string" ? undefined : arg);
      const meta = metaFor(active.gameId);
      if (!creatorSupported(active.gameId, "dynasty_legacy")) {
        void vscode.window.showInformationMessage(
          `Paradox Modding Toolkit: ${meta.name} has no dynasty legacies, so there is no legacy creator for it.`
        );
        return;
      }
      LegacyCreatorPanel.show(
        context,
        {
          cfg: active,
          meta,
          actions: {
            fetchForm: (params: DefinitionFormParams) => fetchCreatorForm(params, arg),
            applyEdits: (params: DefinitionEditParams) =>
              lc.sendRequest<DefinitionEditResult>(definitionEditRequest, params),
            fetchModifierFormats: (params: ModifierFormatsParams) =>
              lc.sendRequest<ModifierFormatsResult | null>(modifierFormatsRequest, params),
            lookupLoc,
          },
        },
        definitionName(arg)
      );
    }),
    vscode.commands.registerCommand("px.modReport", () => modReportCommand(lc, views.focusRoot())),
    vscode.commands.registerCommand("px.tigerGenerateConf", () => generateTigerConfCommand(cfgForActive())),
    vscode.commands.registerCommand("px.tigerCreateBaseline", async () => {
      // The baseline belongs to the mod of the active editor (multi-mod).
      const root = cfgForActive().modPath;
      const bl = root ? canonicalConfigPath(root, metaFor(cfg.gameId), "tiger-baseline.json") : null;
      if (!bl) {
        void vscode.window.showWarningMessage(
          "Paradox Modding Toolkit: no mod folder found. Open your mod folder (the one with the mod's descriptor) as a workspace folder."
        );
        return;
      }
      const count = await tiger.createBaseline(bl);
      if (count !== null) {
        await context.workspaceState.update("px.tigerBaselineEnabled", true);
        void vscode.window.showInformationMessage(
          `Paradox Modding Toolkit: baseline saved (${count} current reports suppressed). Tiger now shows new problems only.`
        );
        tiger.run(false);
      }
    }),
    vscode.commands.registerCommand("px.tigerToggleBaseline", async () => {
      if (!requireTiger()) return;
      const enabled = !context.workspaceState.get<boolean>("px.tigerBaselineEnabled");
      await context.workspaceState.update("px.tigerBaselineEnabled", enabled);
      // The filter only bites when a baseline snapshot exists for the mod;
      // claiming "problems are filtered" without one would be a lie.
      const bl = baselineFileFor(cfgForActive().modPath);
      if (enabled && (!bl || !fs.existsSync(bl))) {
        void vscode.window
          .showInformationMessage(
            "Paradox Modding Toolkit: tiger baseline is ON, but this mod has no baseline snapshot yet — " +
              "all problems are still shown. Create one to snapshot today's problems.",
            "Create Baseline"
          )
          .then((choice) => {
            if (choice) void vscode.commands.executeCommand("px.tigerCreateBaseline");
          });
        return;
      }
      void vscode.window.showInformationMessage(
        enabled
          ? "Paradox Modding Toolkit: tiger baseline ON — only problems newer than the baseline are shown."
          : "Paradox Modding Toolkit: tiger baseline OFF — all problems are shown."
      );
      tiger.run(false);
    }),
    vscode.commands.registerCommand("px.tigerUnused", () => {
      if (!requireTiger()) return;
      tigerUnusedOnce = true;
      tiger.run(true);
    })
  );

  // ---- workflow accelerators ---------------------------------------------------

  // Steam Workshop (px.openWorkshopPage; publishing lives in the panel).
  registerWorkshop(context, { cfg: () => cfg, focusRoot: () => views.focusRoot(), log });
  registerBBCodeSupport(context);

  context.subscriptions.push(
    vscode.commands.registerCommand("px.openWorkshopManager", (arg?: unknown) => {
      // Workspace mods only: listing the projects folder or the game's mod
      // folder here confused which mod was about to be uploaded. A mod
      // outside the workspace is picked through the panel's own entry.
      const mods = [...(cfg.modPath ? [cfg.modPath] : []), ...cfg.workspaceMods]
        .filter((p, i, all) => all.indexOf(p) === i)
        .map((p) => ({ label: readModName(p), path: p }));
      WorkshopPanel.show(context, {
        gamePath: cfg.gamePath,
        meta: metaFor(cfg.gameId),
        mods,
        active: arg === undefined ? (views.focusRoot() ?? cfg.modPath) : configForTarget(cfg, arg).modPath,
        log,
      });
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("px.watchErrorLog", () => errorLog.toggle()),
    vscode.commands.registerCommand("px.clearGameProblems", () => errorLog.clear()),
    vscode.commands.registerCommand("px.launchGame", () => launchGame(cfgForActive(), errorLog, DEBUG_ARGS)),
    vscode.commands.registerCommand("px.translateNext", async (arg?: unknown) => {
      const uri = targetUri(arg);
      const target = configForTarget(cfg, arg);
      if (arg !== undefined && (!uri || uri.scheme !== "file" || !/_l_[a-z_]+\.yml$/i.test(uri.path))) return;
      await translateNextCommand(
        lc,
        target,
        notifyModFileChanged,
        arg === undefined ? undefined : uri?.fsPath
      );
    }),
    vscode.commands.registerCommand("px.newContent", async (arg?: unknown) => {
      const target = configForTarget(cfg, arg);
      const uri = targetUri(arg);
      if (arg !== undefined && (!uri || !target.modPath)) return;
      if (arg !== undefined && uri && target.modPath && !samePath(uri.fsPath, target.modPath)) {
        const creators = (await creatorFolders()).filter((entry) =>
          containsPath(path.join(target.modPath!, entry.folder), uri.fsPath)
        );
        if (creators.length && !templatesForFolder(target, uri.fsPath).length) {
          const creator =
            creators.length === 1
              ? creators[0]
              : (
                  await vscode.window.showQuickPick(
                    creators.map((entry) => ({ entry, label: entry.kind.replace(/_/g, " ") })),
                    { title: "New Mod Content" }
                  )
                )?.entry;
          if (creator)
            await vscode.commands.executeCommand(CREATOR_COMMANDS[creator.kind], {
              modRoot: target.modPath,
              destination: uri.fsPath,
            });
          return;
        }
      }
      return newContentCommand(
        target,
        notifyModFileChanged,
        arg === undefined || !uri ? undefined : uri.fsPath
      );
    }),
    vscode.commands.registerCommand("px.createMod", () => createModCommand(cfg, log)),
    vscode.commands.registerCommand("px.moveMod", () => moveModCommand(cfgForActive(), log))
  );
  registerGameRun(context, cfgForActive, errorLog);

  // ---- onboarding ---------------------------------------------------------------

  const setupDeps: SetupDeps = {
    storageDir,
    getConfig: () => cfg,
    refresh: async () => {
      cfg = resolveConfig();
      tiger.resetErrorNotice();
      tiger.refreshStatus();
      updateStatus();
      await lc.sendNotification(configChangedNotification, toSettings(cfg));
      const result = await lc.sendRequest<ReloadDocsResult>(reloadDocsRequest, { force: true });
      return result.status ?? lastServerStatus;
    },
    log,
    showOutput: () => output.show(true),
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("px.setup", () => runSetup(setupDeps)),
    vscode.commands.registerCommand("px.selectGameFolder", () => selectGameFolder(setupDeps)),
    vscode.commands.registerCommand("px.downloadTiger", () => downloadTigerCommand(setupDeps, false))
  );
  maybeNudgeSetup(context, cfg, startupNotices);
  void startupNotices.show();
}

/**
 * The event id to simulate: the definition under the cursor, resolved exactly
 * the way Show Dependencies resolves one (server-side, from the indexed word).
 * When that is not an event the user is asked, pre-filled with the word under
 * the cursor when it is shaped like an id.
 */
/**
 * Where to open the event graph from. In order: the id the cursor sits ON, the
 * definition the cursor sits INSIDE (the common case, since you are editing an
 * event body and not its id line), then the file's namespace.
 *
 * The enclosing definition is read from the text rather than from the index: a
 * top-level `name = {` at column zero is exactly what the indexer calls a
 * definition in these folders, and this way the command answers without a round
 * trip to a server that may still be indexing.
 */
function seedGraphParams(cfg: PxConfig): EventGraphParams {
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isScriptLang(editor.document.languageId)) return {};
  // The graph shows the mod the file belongs to, focus pin or no focus pin:
  // launching it from an AGOT file and getting "nothing indexed" because the
  // focus was pinned elsewhere reads as a bug, not as a filter.
  const owner = modRootFor(editor.document.uri.fsPath, cfg);
  const scoped = (p: EventGraphParams): EventGraphParams => (owner ? { ...p, modRoot: owner } : p);
  const fsPath = editor.document.uri.fsPath.replace(/\\/g, "/").toLowerCase();
  const named = /\/(on_action|decisions)\//.test(fsPath);
  const range = editor.document.getWordRangeAtPosition(editor.selection.active, /[A-Za-z0-9_.-]+/);
  const word = range ? editor.document.getText(range) : "";
  if (/^[A-Za-z0-9_-]+\.\d+$/.test(word)) return scoped({ root: word });
  if (named && /^[A-Za-z0-9_-]{3,}$/.test(word)) return scoped({ root: word });

  for (let line = editor.selection.active.line; line >= 0; line--) {
    const match = /^([A-Za-z][A-Za-z0-9_.-]*)\s*=\s*\{/.exec(editor.document.lineAt(line).text);
    if (!match) continue;
    if (/^[A-Za-z0-9_-]+\.\d+$/.test(match[1]) || named) return scoped({ root: match[1] });
    break;
  }
  const ns = /(?:^|\n)\s*namespace\s*=\s*([A-Za-z0-9_-]+)/.exec(editor.document.getText());
  return scoped(ns ? { namespace: ns[1] } : {});
}

/** The definition a creator command was opened on, or nothing. The argument
 *  comes off a command link or a panel row, so it is validated, not trusted. */
function definitionName(arg: unknown): string | undefined {
  if (typeof arg === "string") return /^[A-Za-z_][\w.-]*$/.test(arg) ? arg : undefined;
  if (typeof arg !== "object" || arg === null) return undefined;
  const name = (arg as { name?: unknown; pxKey?: unknown }).name ?? (arg as { pxKey?: unknown }).pxKey;
  return typeof name === "string" && /^[A-Za-z_][\w.-]*$/.test(name) ? name : undefined;
}

async function resolveEventIdAtCursor(lc: LanguageClient): Promise<string | undefined> {
  const editor = vscode.window.activeTextEditor;
  let word = "";
  if (editor && isScriptLang(editor.document.languageId)) {
    const params: DependenciesParams = {
      uri: editor.document.uri.toString(),
      position: {
        line: editor.selection.active.line,
        character: editor.selection.active.character,
      },
    };
    const result = await lc.sendRequest<DependenciesResult>(dependenciesRequest, params);
    if (result.def?.kind === "event") return result.def.name;
    const range = editor.document.getWordRangeAtPosition(editor.selection.active, /[A-Za-z0-9_.-]+/);
    if (range) word = editor.document.getText(range);
  }
  const typed = await vscode.window.showInputBox({
    title: "Simulate Event",
    prompt: "Event id to walk through",
    placeHolder: "namespace.123",
    value: /^[A-Za-z][A-Za-z0-9_-]*\.\d+$/.test(word) ? word : "",
  });
  return typed?.trim() || undefined;
}

export function deactivate(): Thenable<void> | undefined {
  return client?.stop();
}
