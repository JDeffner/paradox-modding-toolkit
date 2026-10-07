import { runTests } from "@vscode/test-electron";
import { build } from "esbuild";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const cache = join(root, ".vscode-test");
const candidates = (await readdir(cache)).filter((name) => name.startsWith("vscode-win32-x64-archive-"));
candidates.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
const executable = process.argv[2] ?? join(cache, candidates[0] ?? "missing", "Code.exe");
const base = join(root, ".local/testing");
await mkdir(base, { recursive: true });
await mkdir(join(root, ".local/artifacts"), { recursive: true });
const scratch = await mkdtemp(join(base, "file-tools-"));
const receipt = join(root, ".local/artifacts", `${basename(scratch)}-results.json`);
const screenshotPrefix = join(root, ".local/artifacts", basename(scratch));
for (const folder of ["Mod", "logs", "user/User", "extensions"])
  await mkdir(join(scratch, folder), { recursive: true });
const pathsModule = join(scratch, "dev-paths.cjs");
await build({
  entryPoints: [join(root, "scripts/devPaths.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  define: { __dirname: JSON.stringify(join(root, "scripts")) },
  outfile: pathsModule,
});
const { devPath } = await import(pathToFileURL(pathsModule).href);
const gamePath = devPath("gamePath", "ck3");
if (!gamePath) throw new Error("File tools checks require games.ck3.gamePath.");
const originals = [];
const copy = async (relative) => {
  const source = join(gamePath, relative),
    target = join(scratch, "Mod", relative);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
  originals.push({
    file: source,
    sha256: createHash("sha256")
      .update(await readFile(source))
      .digest("hex"),
  });
  return target;
};
const fixtures = {
  definition: await copy("map_data/definition.csv"),
  adjacency: await copy("map_data/adjacencies.csv"),
  map: await copy("map_data/default.map"),
  compound: await copy("gfx/compound_nodes/radians_to_degrees.compound"),
  layout: await copy("gfx/compound_nodes/radians_to_degrees.editordata"),
  particle: await copy("gfx/particles/roco_candle.particle2"),
  resource: await copy("gfx/lines/lines.lines"),
  font: await copy("fonts/Open_Sans/OpenSans-SemiBold.ttf"),
  fontConfig: await copy("fonts/fonts.font"),
  bank: await copy("sound/banks/fp1UI.bank"),
  modifierPack: await copy("gfx/portraits/portrait_animations/animations.modifierpack"),
  bink: await copy("gfx/interface/animation/page_turn_animation_backward.bk2"),
  shader: await copy("gfx/FX/tree.shader"),
  shaderInclude: await copy("gfx/FX/utility_game.fxh"),
  modifierSource: join(gamePath, "gfx/portraits/portrait_modifiers/00_animation_expressions.txt"),
  propSource: join(gamePath, "gfx/portraits/portrait_modifiers/00_animation_props.txt"),
};
for (const file of [fixtures.modifierSource, fixtures.propSource])
  originals.push({
    file,
    sha256: createHash("sha256")
      .update(await readFile(file))
      .digest("hex"),
  });
fixtures.badBank = join(scratch, "Mod/sound/banks/truncated.bank");
await writeFile(fixtures.badBank, (await readFile(fixtures.bank)).subarray(0, 12));
// Map imagery and remaining references resolve read-only from the installed game.
await writeFile(join(scratch, "fixtures.json"), JSON.stringify(fixtures, null, 2));
await writeFile(join(scratch, "originals.json"), JSON.stringify(originals, null, 2));
await writeFile(join(scratch, "Mod/descriptor.mod"), '\uFEFFname="File tools packaged checks"\n');
const decoder = join(root, ".local/testing/media-vgmstream/r2117/vgmstream-cli.exe");
await readFile(decoder);
await writeFile(join(scratch, "decoder.json"), JSON.stringify({ path: decoder }));
await writeFile(
  join(scratch, "user/User/settings.json"),
  JSON.stringify({
    "security.workspace.trust.enabled": false,
    "extensions.autoUpdate": false,
    "extensions.autoCheckUpdates": false,
    "update.mode": "none",
    "chat.disableAIFeatures": true,
    "workbench.startupEditor": "none",
    "window.title": "PXTK File Tools Test",
    "workbench.colorTheme": "Default Dark Modern",
    "git.openRepositoryInParentFolders": "never",
    "px.notifications.startup": false,
    "px.media.vgmstreamPath": decoder,
  })
);
const workspace = join(scratch, "file-tools.code-workspace");
await writeFile(
  workspace,
  JSON.stringify(
    {
      folders: [{ path: "Mod" }],
      settings: {
        "px.gameId": "ck3",
        "px.gamePath": gamePath,
        "px.modPath": join(scratch, "Mod"),
        "px.logsPath": join(scratch, "logs"),
        "px.indexAssets": false,
        "px.tigerRunOn": "manual",
        "px.indexing.script": false,
      },
    },
    null,
    2
  )
);
const { version } = JSON.parse(await readFile(join(root, "packages/vscode/package.json"), "utf8"));
const vsix = join(root, `packages/vscode/px-toolkit-test-${version}.vsix`);
const vsixHash = createHash("sha256")
  .update(await readFile(vsix))
  .digest("hex");
new AdmZip(vsix).extractAllTo(join(scratch, "package"));
for (const name of ["map", "particles", "media", "resources"])
  await readFile(join(scratch, "package/extension/dist/tools", `${name}.js`));
const suite = join(scratch, "suite.cjs");
await build({
  entryPoints: [join(root, "scripts/file-tools-vscode-suite.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["vscode"],
  outfile: suite,
});
console.log(
  `File tools checks: ${scratch}\nReceipt: ${receipt}\nVSIX SHA256: ${vsixHash}\nCode: ${executable}`
);
delete process.env.ELECTRON_RUN_AS_NODE;
await runTests({
  vscodeExecutablePath: resolve(executable),
  extensionDevelopmentPath: join(scratch, "package/extension"),
  extensionTestsPath: suite,
  extensionTestsEnv: {
    PX_FILE_TOOLS_SCRATCH: scratch,
    PX_FILE_TOOLS_RECEIPT: receipt,
    PX_FILE_TOOLS_SCREENSHOTS: screenshotPrefix,
    PX_FILE_TOOLS_VSIX_HASH: vsixHash,
    PX_FILE_TOOLS_MODE: process.env.PX_FILE_TOOLS_MODE ?? "editors",
  },
  launchArgs: [
    workspace,
    "--profile",
    "PXTK Development",
    "--user-data-dir",
    join(scratch, "user"),
    "--extensions-dir",
    join(scratch, "extensions"),
    "--remote-debugging-port=9339",
    "--skip-welcome",
    "--skip-release-notes",
    "--disable-workspace-trust",
  ],
});
