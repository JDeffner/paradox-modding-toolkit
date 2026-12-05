import { runTests } from "@vscode/test-electron";
import { build } from "esbuild";
import AdmZip from "adm-zip";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [executable] = process.argv.slice(2);
if (!executable) throw new Error("Usage: node scripts/test-mesh-vscode.mjs <Code executable>");
const root = resolve(import.meta.dirname, "..");
const base = join(root, ".local/testing");
const artifacts = join(root, ".local/artifacts");
await mkdir(base, { recursive: true });
await mkdir(artifacts, { recursive: true });
const scratch = await mkdtemp(join(base, "anim-editor-"));
const receipt = join(artifacts, `${basename(scratch)}-results.json`);
const screenshot = join(artifacts, `${basename(scratch)}-editor.png`);
for (const folder of ["Mod/gfx/models/vehicles", "logs", "user/User", "extensions"])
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
if (!gamePath) throw new Error("Mesh editor checks require games.ck3.gamePath or PX_CK3_GAME_PATH.");
const relativeFolder = "gfx/models/vehicles";
const asset = join(gamePath, relativeFolder, "travel_cart_01.asset");
const assetText = await readFile(asset, "utf8");
const meshName = /\bfile\s*=\s*"([^"]+\.mesh)"/.exec(assetText)?.[1];
if (!meshName) throw new Error("The installed travel-cart asset declares no mesh fixture.");
const names = new Set([
  basename(asset),
  meshName,
  ...[...assetText.matchAll(/\btexture_\w+\s*=\s*"([^"]+)"/g)].map((match) => match[1]),
  ...[...assetText.matchAll(/\btype\s*=\s*"([^"]+\.anim)"/g)].map((match) => match[1]),
]);
const originals = [];
for (const name of names) {
  const source = join(dirname(asset), name);
  const target = join(scratch, "Mod", relativeFolder, name);
  await copyFile(source, target);
  originals.push({
    file: source,
    sha256: createHash("sha256")
      .update(await readFile(source))
      .digest("hex"),
  });
}
const animation = /\banimation\s*=\s*\{\s*id\s*=\s*"([^"]+)"\s+type\s*=\s*"([^"]+\.anim)"/.exec(assetText);
if (!animation) throw new Error("The installed travel-cart asset declares no animation fixture.");
const particleRelative = "gfx/particles/roco_candle.particle2";
const particleText = await readFile(join(gamePath, particleRelative), "utf8");
const particleFiles = new Set([
  particleRelative,
  ...[...particleText.matchAll(/\btexture_file\s*=\s*"([^"]+)"/g)].map((match) => match[1]),
]);
for (const relative of particleFiles) {
  const source = join(gamePath, relative);
  const target = join(scratch, "Mod", relative);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
  originals.push({
    file: source,
    sha256: createHash("sha256")
      .update(await readFile(source))
      .digest("hex"),
  });
}
await writeFile(
  join(scratch, "fixtures.json"),
  JSON.stringify(
    {
      animationId: animation[1],
      animationFile: join(scratch, "Mod", relativeFolder, animation[2]),
      particleFile: join(scratch, "Mod", particleRelative),
    },
    null,
    2
  )
);
await writeFile(join(scratch, "originals.json"), JSON.stringify(originals, null, 2));
await writeFile(join(scratch, "Mod/descriptor.mod"), '\uFEFFname="Mesh editor check"\n');
await writeFile(
  join(scratch, "user/User/settings.json"),
  JSON.stringify({
    "security.workspace.trust.enabled": false,
    "extensions.autoUpdate": false,
    "extensions.autoCheckUpdates": false,
    "update.mode": "none",
    "chat.disableAIFeatures": true,
    "workbench.startupEditor": "none",
    "window.title": "PXTK Mesh Test",
    "workbench.colorTheme": "Default Dark Modern",
    "git.openRepositoryInParentFolders": "never",
    "px.notifications.startup": false,
  })
);
const workspace = join(scratch, "mesh.code-workspace");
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
const suite = join(scratch, "suite.cjs");
await build({
  entryPoints: [join(root, "scripts/mesh-vscode-suite.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["vscode"],
  outfile: suite,
});
console.log(`Mesh editor checks: ${scratch}\nReceipt: ${receipt}\nVSIX SHA256: ${vsixHash}`);
delete process.env.ELECTRON_RUN_AS_NODE;
await runTests({
  vscodeExecutablePath: resolve(executable),
  extensionDevelopmentPath: join(scratch, "package/extension"),
  extensionTestsPath: suite,
  extensionTestsEnv: {
    PX_MESH_TEST_SCRATCH: scratch,
    PX_MESH_TEST_RECEIPT: receipt,
    PX_MESH_TEST_SCREENSHOT: screenshot,
    PX_MESH_TEST_VSIX_HASH: vsixHash,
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
    ...(process.env.PX_MESH_SOFTWARE_WEBGL === "1"
      ? ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]
      : []),
  ],
});
