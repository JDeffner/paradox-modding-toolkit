import * as vscode from "vscode";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { spawn } from "node:child_process";
import type { PxConfig } from "./config";
import { readMachineSetting } from "./machineSettings";
import { containsPath } from "./commandTargets";
import { bundleUri, watchBundle, webviewSource } from "./webviews/devReload";
import { makeNonce } from "./webviews/nonce";
import { mediaPreviewHtml } from "./webviews/mediaPreview/html";
import type { HostMessage, MediaState, ViewMessage } from "./webviews/mediaPreview/messages";
import type { BankInfo, BinkInfo, FontInfo } from "./media/formats";
import type { MediaJob } from "./media/worker";

const VIEW = "px.mediaPreview";
const EXTENSIONS = ["bank", "bk2", "ttf", "otf", "wav", "ogg", "mp3", "mp4", "webm"];

/** A worker exists only for the current inspection or decode request. */
export function runMediaJob<T>(workerFile: string, job: MediaJob, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new vscode.CancellationError());
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, {
      workerData: job,
      resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    let complete = false;
    let stopping: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error, result?: T) => {
      if (complete) return;
      complete = true;
      signal.removeEventListener("abort", cancel);
      clearTimeout(stopping);
      clearTimeout(deadline);
      void worker.terminate();
      if (error) reject(error);
      else resolve(result as T);
    };
    const cancel = () => {
      worker.postMessage("cancel");
      stopping ??= setTimeout(() => finish(new vscode.CancellationError()), 2000);
    };
    const deadline = setTimeout(
      () => {
        worker.postMessage("cancel");
        stopping ??= setTimeout(() => finish(new Error("Media processing timed out.")), 2000);
      },
      job.type === "decode" ? 125000 : 30000
    );
    signal.addEventListener("abort", cancel, { once: true });
    worker.on("message", (message: { ok: boolean; value?: T; error?: string }) => {
      if (signal.aborted) finish(new vscode.CancellationError());
      else if (message.ok) finish(undefined, message.value);
      else finish(new Error(message.error ?? "Media processing failed."));
    });
    worker.on("error", finish);
    worker.on("exit", (code) => {
      if (!complete) finish(new Error(`Media worker exited before returning a result (${code}).`));
    });
  });
}

export function createMediaTools(
  context: vscode.ExtensionContext,
  getConfig: () => PxConfig
): {
  provider: vscode.CustomReadonlyEditorProvider;
  open(uri?: vscode.Uri): Promise<void>;
  dispose(): void;
} {
  const workerFile = path.join(context.extensionPath, "dist", "mediaWorker.js");
  const configured = (key: "media.vgmstreamPath" | "media.binkPlayerPath") =>
    readMachineSetting<string>(key, getConfig().gameId) ?? "";
  const provider: vscode.CustomReadonlyEditorProvider = {
    openCustomDocument: async (uri) => ({ uri, dispose() {} }),
    async resolveCustomEditor(document, panel, token) {
      if (document.uri.scheme !== "file") throw new Error("Media previews require a local file.");
      const sourcePath = await fs.realpath(document.uri.fsPath);
      const sourceUri = vscode.Uri.file(sourcePath);
      const extension = path.extname(sourcePath).slice(1).toLowerCase();
      if (!EXTENSIONS.includes(extension)) throw new Error("This media format is not supported.");
      const source = webviewSource(context);
      const cacheDir = path.join(context.globalStorageUri.fsPath, "media-samples");
      panel.webview.options = {
        enableScripts: true,
        localResourceRoots: [
          source.root,
          vscode.Uri.file(path.dirname(sourcePath)),
          vscode.Uri.file(cacheDir),
        ],
      };
      let disposed = false;
      let revision = 0;
      let operation: AbortController | undefined;
      let info: BankInfo | BinkInfo | FontInfo | undefined;
      let hash = "";
      const post = (message: HostMessage) => {
        if (!disposed) void panel.webview.postMessage(message);
      };
      const report = (error: unknown) => {
        if (error instanceof vscode.CancellationError) {
          post({ type: "error", message: "Cancelled." });
          return;
        }
        post({ type: "error", message: error instanceof Error ? error.message : String(error) });
      };
      const begin = () => {
        operation?.abort();
        operation = new AbortController();
        return { signal: operation.signal, version: ++revision };
      };
      async function refresh() {
        const current = begin();
        info = undefined;
        hash = "";
        post({ type: "busy", message: "Reading media…" });
        try {
          const kind: MediaState["kind"] =
            extension === "bank"
              ? "bank"
              : extension === "bk2"
                ? "bink"
                : ["ttf", "otf"].includes(extension)
                  ? "font"
                  : ["mp4", "webm"].includes(extension)
                    ? "video"
                    : "audio";
          if (["bank", "bink", "font"].includes(kind)) {
            const result = await runMediaJob<{ info: BankInfo | BinkInfo | FontInfo; hash: string }>(
              workerFile,
              { type: "inspect", file: sourcePath },
              current.signal
            );
            if (disposed || current.version !== revision) return;
            info = result.info;
            hash = result.hash;
          }
          if (disposed || current.version !== revision) return;
          post({
            type: "state",
            state: {
              name: path.basename(sourcePath),
              kind,
              info,
              source: panel.webview.asWebviewUri(sourceUri).toString(),
              decoderAvailable: !!configured("media.vgmstreamPath"),
              playerAvailable: !!configured("media.binkPlayerPath"),
            },
          });
        } catch (error) {
          if (current.version === revision) report(error);
        }
      }
      async function executable(key: "media.vgmstreamPath" | "media.binkPlayerPath"): Promise<string> {
        if (!vscode.workspace.isTrusted)
          throw new Error("Trust this workspace before running an external media tool.");
        const value = configured(key);
        if (!path.isAbsolute(value)) throw new Error("Set an absolute executable path in Toolkit Settings.");
        const target = await fs.realpath(value);
        const cfg = getConfig();
        for (const root of [cfg.modPath, ...cfg.workspaceMods, ...cfg.parentPaths]) {
          if (root && containsPath(await fs.realpath(root), target))
            throw new Error("Media executables must be installed outside mod folders.");
        }
        if (!(await fs.stat(target)).isFile())
          throw new Error("The configured media executable is not a file.");
        return target;
      }
      async function message(input: ViewMessage) {
        if (!input || typeof input.type !== "string") return;
        if (input.type === "ready" || input.type === "refresh") {
          await refresh();
          return;
        }
        if (input.type === "cancel") {
          operation?.abort();
          return;
        }
        if (input.type === "configureDecoder" || input.type === "configurePlayer") {
          await vscode.commands.executeCommand(
            "px.openSettings",
            input.type === "configureDecoder" ? "media.vgmstreamPath" : "media.binkPlayerPath"
          );
          return;
        }
        if (input.type === "openExternal") {
          if (extension !== "bk2") throw new Error("External playback is only available for Bink videos.");
          const version = revision;
          const player = await executable("media.binkPlayerPath");
          if (disposed || version !== revision) return;
          // User action launches the chosen player with exactly the selected media file.
          await new Promise<void>((resolve, reject) => {
            const child = spawn(player, [sourcePath], {
              shell: false,
              stdio: "ignore",
              detached: true,
              windowsHide: false,
            });
            child.once("error", reject);
            child.once("spawn", () => {
              child.unref();
              resolve();
            });
          });
          return;
        }
        if (input.type === "sample") {
          if (
            !info ||
            !(info.kind === "fmod-bank" || info.kind === "fsb5") ||
            !Number.isInteger(input.bank) ||
            !Number.isInteger(input.sample) ||
            input.bank < 0 ||
            input.sample < 0 ||
            !info.banks[input.bank]?.samples[input.sample]
          )
            throw new Error("Select a sample from the current bank preview.");
          const sample = info.banks[input.bank].samples[input.sample];
          const expectedHash = hash;
          const current = begin();
          try {
            const decoder = await executable("media.vgmstreamPath");
            if (disposed || current.signal.aborted || current.version !== revision) return;
            post({ type: "busy", message: `Decoding ${sample.name ?? "sample"}…` });
            const output = await runMediaJob<string>(
              workerFile,
              {
                type: "decode",
                expectedHash,
                options: {
                  executable: decoder,
                  sourcePath,
                  bankIndex: input.bank,
                  sampleIndex: input.sample,
                  cacheDir,
                },
              },
              current.signal
            );
            if (disposed || current.version !== revision) return;
            post({
              type: "audio",
              source: panel.webview.asWebviewUri(vscode.Uri.file(output)).toString(),
              name: sample.name ?? `Sample ${input.sample + 1}`,
            });
          } catch (error) {
            if (current.version === revision) report(error);
          }
        }
      }
      const render = () => {
        panel.webview.html = mediaPreviewHtml({
          nonce: makeNonce(),
          scriptSrc: bundleUri(panel.webview, source, "mediaPreview"),
          cspSource: panel.webview.cspSource,
        });
      };
      const disposables = [
        panel.webview.onDidReceiveMessage((input: ViewMessage) => {
          void message(input).catch(report);
        }),
        watchBundle(source, "mediaPreview", panel, render),
        token.onCancellationRequested(() => operation?.abort()),
        vscode.workspace.onDidChangeConfiguration((event) => {
          if (event.affectsConfiguration("px.machinePaths") || event.affectsConfiguration("px.media"))
            void refresh();
        }),
      ];
      panel.onDidDispose(() => {
        disposed = true;
        revision++;
        operation?.abort();
        for (const disposable of disposables) disposable.dispose();
      });
      render();
    },
  };
  return {
    provider,
    async open(uri) {
      uri ??= vscode.window.activeTextEditor?.document.uri;
      if (!uri || !EXTENSIONS.includes(path.extname(uri.fsPath).slice(1).toLowerCase()))
        uri = (
          await vscode.window.showOpenDialog({
            title: "Open media",
            filters: { Media: EXTENSIONS },
            canSelectMany: false,
          })
        )?.[0];
      if (uri) await vscode.commands.executeCommand("vscode.openWith", uri, VIEW);
    },
    dispose() {},
  };
}
