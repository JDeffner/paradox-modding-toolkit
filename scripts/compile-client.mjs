import { build, context } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { liveWebviewHelper } from "./live-webview-config.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const extensionRoot = join(root, "packages", "vscode");
const live = process.argv.includes("--live");
const common = {
  absWorkingDir: extensionRoot,
  bundle: true,
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node18",
  loader: { ".css": "text" },
  define: { __WEBVIEW_DEV__: String(live) },
  ...(live ? { alias: { "@webview-dev/helper": liveWebviewHelper() } } : {}),
};

// Independent host bundles share the live-preview connection, tab icons and decoder pool.
function sharedRuntime(relative) {
  return {
    name: "shared-webview-runtime",
    setup(build) {
      build.onResolve({ filter: /(?:^|\/)(?:devReload|tabIcons|decodePool)$/ }, () => ({
        path: relative,
        external: true,
      }));
    },
  };
}
const builds = [
  { ...common, entryPoints: ["src/webviewRuntime.ts"], outfile: "dist/webviewRuntime.js" },
  {
    ...common,
    entryPoints: ["src/extension.ts"],
    outfile: "dist/extension.js",
    plugins: [sharedRuntime("./webviewRuntime.js")],
  },
  {
    ...common,
    entryPoints: {
      mesh: "src/meshEditor.ts",
      map: "src/mapEditor.ts",
      particles: "src/particleEditor.ts",
      media: "src/mediaEditor.ts",
      resources: "src/resourceEditor.ts",
    },
    outdir: "dist/tools",
    plugins: [sharedRuntime("../webviewRuntime.js")],
  },
  {
    ...common,
    entryPoints: {
      steamBridge: "src/steam/bridge.ts",
      ddsWorker: "src/webviews/guiEditor/decodeWorker.ts",
      migrationWorker: "../server/src/migrations/node/worker.ts",
      mediaWorker: "src/media/worker.ts",
    },
    outdir: "dist",
  },
];

if (process.argv.includes("--watch")) {
  for (const options of builds) {
    const ctx = await context(options);
    await ctx.watch();
  }
} else {
  for (const options of builds) await build(options);
}
