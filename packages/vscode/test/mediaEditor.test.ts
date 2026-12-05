import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Worker } from "node:worker_threads";
import { URI } from "vscode-uri";
import type * as VSCode from "vscode";
import type { PxConfig } from "../src/config";
import type { BankInfo, BinkInfo, FontInfo } from "../src/media/formats";
import type { HostMessage, ViewMessage } from "../src/webviews/mediaPreview/messages";
import { bankFixture, binkFixture, fontFixture, fsbFixture } from "./mediaFixtures";

const host = vi.hoisted(() => ({
  trusted: true,
  decoder: "",
  player: "",
  settings: vi.fn(),
  commands: vi.fn(),
}));
vi.mock("node:fs/promises", { spy: true });
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
vi.mock("vscode", async () => ({
  Uri: (await import("vscode-uri")).URI,
  CancellationError: class CancellationError extends Error {},
  commands: { executeCommand: host.commands },
  window: { showOpenDialog: vi.fn() },
  workspace: {
    get isTrusted() {
      return host.trusted;
    },
    onDidChangeConfiguration: () => ({ dispose() {} }),
  },
}));
vi.mock("../src/machineSettings", () => ({ readMachineSetting: host.settings }));
vi.mock("../src/webviews/devReload", () => ({
  webviewSource: () => ({ root: URI.file(process.cwd()) }),
  bundleUri: () => "mediaPreview.js",
  watchBundle: () => ({ dispose() {} }),
}));
import { createMediaTools, runMediaJob } from "../src/mediaEditor";

let root: string, workerFile: string;
beforeAll(async () => {
  await fs.mkdir(path.resolve(".local/testing"), { recursive: true });
  root = await fs.mkdtemp(path.resolve(".local/testing/media-editor-"));
  workerFile = path.join(root, "dist/mediaWorker.js");
  await build({
    entryPoints: ["packages/vscode/src/media/worker.ts"],
    outfile: workerFile,
    bundle: true,
    platform: "node",
    format: "cjs",
    logLevel: "silent",
  });
  await fs.mkdir(path.join(root, "mod"));
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});
beforeEach(() => {
  vi.mocked(spawn).mockReset();
  host.trusted = true;
  host.decoder = process.execPath;
  host.player = "";
  host.commands.mockReset();
  host.settings.mockImplementation((key: string) =>
    key === "media.vgmstreamPath" ? host.decoder : host.player
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function source(name: string, bytes: Uint8Array): Promise<string> {
  const file = path.join(root, "mod", name);
  await fs.writeFile(file, bytes);
  return file;
}

describe("bundled media worker integration", () => {
  it.each([
    ["sample.bank", bankFixture(fsbFixture()), "fmod-bank"],
    ["sample.ttf", fontFixture(), "truetype"],
    ["sample.bk2", binkFixture(), "bink2"],
  ] as const)(
    "inspects %s through the real worker and returns its content hash",
    async (name, bytes, kind) => {
      const terminate = vi.spyOn(Worker.prototype, "terminate");
      const result = await runMediaJob<{ info: BankInfo | FontInfo | BinkInfo; hash: string }>(
        workerFile,
        { type: "inspect", file: await source(name, bytes) },
        new AbortController().signal
      );
      expect(result.info.kind).toBe(kind);
      expect(result.hash).toBe(digest(bytes));
      expect(terminate).toHaveBeenCalledTimes(1);
      await Promise.all(terminate.mock.results.map((r) => r.value));
    }
  );
  it("returns a useful malformed-file error and terminates the worker", async () => {
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    await expect(
      runMediaJob(
        workerFile,
        { type: "inspect", file: await source("broken.bank", Buffer.from("not a bank")) },
        new AbortController().signal
      )
    ).rejects.toThrow(/Truncated|Unsupported/);
    expect(terminate).toHaveBeenCalledTimes(1);
    await Promise.all(terminate.mock.results.map((r) => r.value));
  });
  it("rejects a changed source before attempting to start the configured decoder", async () => {
    const bytes = bankFixture(fsbFixture()),
      file = await source("stale.bank", bytes);
    const preview = await runMediaJob<{ hash: string }>(
      workerFile,
      { type: "inspect", file },
      new AbortController().signal
    );
    await fs.writeFile(file, bankFixture(fsbFixture(["changed"])));
    await expect(
      runMediaJob(
        workerFile,
        {
          type: "decode",
          expectedHash: preview.hash,
          options: {
            executable: process.execPath,
            sourcePath: file,
            bankIndex: 0,
            sampleIndex: 0,
            cacheDir: path.join(root, "cache"),
          },
        },
        new AbortController().signal
      )
    ).rejects.toThrow("bank changed");
    await expect(fs.stat(path.join(root, "cache"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("honors cancellation before creating a worker", async () => {
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    await expect(
      runMediaJob(workerFile, { type: "inspect", file: "irrelevant" }, AbortSignal.abort())
    ).rejects.toThrow();
    expect(terminate).not.toHaveBeenCalled();
  });
  it("cancels an active request and terminates its worker", async () => {
    const controller = new AbortController(),
      terminate = vi.spyOn(Worker.prototype, "terminate");
    const promise = runMediaJob(
      workerFile,
      { type: "inspect", file: await source("cancel.bank", bankFixture(fsbFixture())) },
      controller.signal
    );
    controller.abort();
    await expect(promise).rejects.toThrow();
    expect(terminate).toHaveBeenCalledTimes(1);
    await Promise.all(terminate.mock.results.map((r) => r.value));
  });
  it("reports worker startup failure instead of leaving a request pending", async () => {
    await expect(
      runMediaJob(
        path.join(root, "missing-worker.js"),
        { type: "inspect", file: "irrelevant" },
        new AbortController().signal
      )
    ).rejects.toThrow();
  });
});

function panel() {
  let receive: (message: ViewMessage) => void = () => {},
    dispose = () => {};
  const messages: HostMessage[] = [];
  const result = {
    webview: {
      options: {},
      html: "",
      cspSource: "test",
      asWebviewUri: (uri: URI) => uri,
      postMessage: (message: HostMessage) => {
        messages.push(message);
        return Promise.resolve(true);
      },
      onDidReceiveMessage: (listener: typeof receive) => {
        receive = listener;
        return { dispose() {} };
      },
    },
    onDidDispose: (listener: () => void) => {
      dispose = listener;
      return { dispose() {} };
    },
  };
  return {
    panel: result as unknown as VSCode.WebviewPanel,
    messages,
    send: (message: ViewMessage) => receive(message),
    dispose: () => dispose(),
  };
}
async function preview(file: string) {
  const result = panel();
  const tools = createMediaTools(
    {
      extensionPath: root,
      globalStorageUri: URI.file(path.join(root, "storage")),
    } as unknown as VSCode.ExtensionContext,
    () =>
      ({
        gameId: "ck3",
        modPath: path.join(root, "mod"),
        workspaceMods: [],
        parentPaths: [],
      }) as unknown as PxConfig
  );
  await tools.provider.resolveCustomEditor({ uri: URI.file(file), dispose() {} }, result.panel, {
    onCancellationRequested: () => ({ dispose() {} }),
  } as unknown as VSCode.CancellationToken);
  return { ...result, tools };
}
const waitForState = (p: ReturnType<typeof panel>) =>
  vi.waitFor(() => expect(p.messages.some((m) => m.type === "state")).toBe(true));
const waitForError = (p: ReturnType<typeof panel>, pattern: RegExp) =>
  vi.waitFor(() => expect(p.messages.some((m) => m.type === "error" && pattern.test(m.message))).toBe(true));

describe("media editor host boundary", () => {
  it("does no worker work until the webview is ready", async () => {
    const p = await preview(await source("lazy.bank", bankFixture(fsbFixture())));
    expect(p.messages).toEqual([]);
    p.send({ type: "ready" });
    await waitForState(p);
    expect(host.settings).toHaveBeenCalledWith("media.vgmstreamPath", "ck3");
    p.dispose();
  });
  it("rejects stale sample requests without publishing audio", async () => {
    const file = await source("host-stale.bank", bankFixture(fsbFixture())),
      p = await preview(file);
    p.send({ type: "ready" });
    await waitForState(p);
    await fs.writeFile(file, bankFixture(fsbFixture(["changed"])));
    p.send({ type: "sample", bank: 0, sample: 0 });
    await waitForError(p, /bank changed/);
    expect(p.messages.some((m) => m.type === "audio")).toBe(false);
    p.dispose();
  });
  it.each(["untrusted", "mod executable", "relative executable"])(
    "blocks %s at the execution boundary",
    async (scenario) => {
      const p = await preview(await source("trust.bank", bankFixture(fsbFixture())));
      p.send({ type: "ready" });
      await waitForState(p);
      if (scenario === "untrusted") host.trusted = false;
      if (scenario === "mod executable") host.decoder = await source("decoder.exe", Buffer.from("untrusted"));
      if (scenario === "relative executable") host.decoder = "vgmstream-cli.exe";
      p.send({ type: "sample", bank: 0, sample: 0 });
      await waitForError(p, /Trust this workspace|outside mod folders|absolute executable/);
      expect(p.messages.some((m) => m.type === "audio")).toBe(false);
      p.dispose();
    }
  );
  it.each(["dispose", "refresh", "cancel"] as const)(
    "does not start a stale decode after %s during executable validation",
    async (action) => {
      const p = await preview(await source("validation.bank", bankFixture(fsbFixture())));
      p.send({ type: "ready" });
      await waitForState(p);
      let release: (value: string) => void = () => {};
      const pending = new Promise<string>((resolve) => {
        release = resolve;
      });
      const realpath = vi.mocked(fs.realpath);
      realpath.mockImplementationOnce(() => pending);
      const executableStat = await fs.stat(process.execPath);
      let validated: () => void = () => {};
      const validationComplete = new Promise<void>((resolve) => {
        validated = resolve;
      });
      vi.mocked(fs.stat).mockImplementationOnce(async () => {
        validated();
        return executableStat;
      });
      const terminate = vi.spyOn(Worker.prototype, "terminate");
      p.send({ type: "sample", bank: 0, sample: 0 });
      expect(realpath).toHaveBeenCalled();
      if (action === "dispose") p.dispose();
      else p.send({ type: action });
      release(process.execPath);
      await validationComplete;
      await Promise.resolve();
      if (action === "refresh")
        await vi.waitFor(() => expect(p.messages.filter((m) => m.type === "state")).toHaveLength(2));
      expect(p.messages.some((m) => m.type === "busy" && m.message.startsWith("Decoding"))).toBe(false);
      expect(p.messages.some((m) => m.type === "audio")).toBe(false);
      if (action !== "refresh") expect(terminate).not.toHaveBeenCalled();
      p.dispose();
    }
  );
  it("routes configuration and open commands through the actual host entry points", async () => {
    const file = await source("open.ttf", fontFixture()),
      p = await preview(file);
    p.send({ type: "configureDecoder" });
    await vi.waitFor(() =>
      expect(host.commands).toHaveBeenCalledWith("px.openSettings", "media.vgmstreamPath")
    );
    const uri = URI.file(file);
    await p.tools.open(uri as unknown as VSCode.Uri);
    expect(host.commands).toHaveBeenCalledWith("vscode.openWith", uri, "px.mediaPreview");
    p.dispose();
  });
  it("does not launch an external player after disposal during executable validation", async () => {
    host.player = process.execPath;
    const p = await preview(await source("external.bk2", binkFixture()));
    let release: (value: string) => void = () => {};
    const pending = new Promise<string>((resolve) => {
      release = resolve;
    });
    vi.mocked(fs.realpath).mockImplementationOnce(() => pending);
    const executableStat = await fs.stat(process.execPath);
    let validated: () => void = () => {};
    const validationComplete = new Promise<void>((resolve) => {
      validated = resolve;
    });
    vi.mocked(fs.stat).mockImplementationOnce(async () => {
      validated();
      return executableStat;
    });
    p.send({ type: "openExternal" });
    p.dispose();
    release(process.execPath);
    await validationComplete;
    await Promise.resolve();
    expect(spawn).not.toHaveBeenCalled();
  });
});
