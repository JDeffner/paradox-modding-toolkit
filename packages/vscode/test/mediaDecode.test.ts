import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeBankSample } from "../src/media/decode";
import { bankFixture, fsbFixture, wavFixture } from "./mediaFixtures";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

describe("optional bank sample decoding", () => {
  let directory: string, source: string, cache: string;
  beforeEach(async () => {
    const artifacts = join(process.cwd(), ".local/artifacts");
    await mkdir(artifacts, { recursive: true });
    directory = await mkdtemp(join(artifacts, "media-test-"));
    source = join(directory, "input.bank");
    cache = join(directory, "cache");
    await writeFile(source, bankFixture(fsbFixture()));
    vi.mocked(spawn).mockReset();
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  function decoder(action: "success" | "failure" | "hang" | "invalid" | "startupError") {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: vi.fn(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit("close", null);
        return true;
      }),
    });
    vi.mocked(spawn).mockImplementation(() => {
      setTimeout(() => {
        if (action === "hang") return;
        if (action === "startupError") {
          child.emit("error", new Error("Cannot start decoder"));
          child.stdout.end();
          child.stderr.end();
          child.emit("close", -1);
          return;
        }
        child.stdout.end(
          action === "success" ? wavFixture() : action === "invalid" ? Buffer.from("not wav") : undefined
        );
        child.stderr.end(action === "failure" ? "Unsupported codec" : undefined);
        child.emit("close", action === "failure" ? 1 : 0);
      }, 0);
      return child as unknown as ReturnType<typeof spawn>;
    });
    return child;
  }
  const options = () => ({
    executable: process.execPath,
    sourcePath: source,
    bankIndex: 0,
    sampleIndex: 0,
    cacheDir: cache,
  });
  it("decodes one sample without shell, then reuses its validated content cache", async () => {
    decoder("success");
    const expectedHash = createHash("sha256")
      .update(await readFile(source))
      .digest("hex");
    const result = await decodeBankSample({ ...options(), expectedHash });
    expect(await readFile(result)).toEqual(wavFixture());
    expect(spawn).toHaveBeenCalledWith(
      await realpath(process.execPath),
      ["-p", "-i", "-s", "1", expect.stringContaining("sample.fsb")],
      expect.objectContaining({ shell: false, windowsHide: true })
    );
    expect(await decodeBankSample(options())).toBe(result);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(await readdir(cache)).toEqual([result.split(/[\\/]/).pop()]);
  });
  it("changes the cache identity when source content changes", async () => {
    decoder("success");
    const first = await decodeBankSample(options());
    await writeFile(source, bankFixture(fsbFixture(["changed"])));
    decoder("success");
    expect(await decodeBankSample(options())).not.toBe(first);
  });
  it.each([-1, 2, 0.5, NaN])("rejects invalid sample index %s before spawning", async (sampleIndex) => {
    await expect(decodeBankSample({ ...options(), sampleIndex })).rejects.toThrow("sample index");
    expect(spawn).not.toHaveBeenCalled();
  });
  it("rejects invalid bank index", async () => {
    await expect(decodeBankSample({ ...options(), bankIndex: 1 })).rejects.toThrow("bank index");
  });
  it("checks the preview hash against the decoder input snapshot before creating cache or process", async () => {
    const expectedHash = createHash("sha256")
      .update(await readFile(source))
      .digest("hex");
    await writeFile(source, bankFixture(fsbFixture(["changed after preview"])));
    await expect(decodeBankSample({ ...options(), expectedHash })).rejects.toThrow("bank changed");
    expect(spawn).not.toHaveBeenCalled();
    await expect(readdir(cache)).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("requires an explicitly configured absolute executable", async () => {
    await expect(decodeBankSample({ ...options(), executable: "vgmstream-cli" })).rejects.toThrow(
      "absolute path"
    );
    await expect(
      decodeBankSample({ ...options(), executable: join(directory, "missing.exe") })
    ).rejects.toThrow();
  });
  it("preserves decoder failure diagnostics and removes temporary files", async () => {
    decoder("failure");
    await expect(decodeBankSample(options())).rejects.toThrow("Unsupported codec");
    expect(await readdir(cache)).toEqual([]);
  });
  it("reports executable startup errors", async () => {
    decoder("startupError");
    await expect(decodeBankSample(options())).rejects.toThrow("Cannot start decoder");
  });
  it("rejects successful processes that do not produce WAV", async () => {
    decoder("invalid");
    await expect(decodeBankSample(options())).rejects.toThrow("complete WAV");
    expect(await readdir(cache)).toEqual([]);
  });
  it("does not start a decoder after cancellation", async () => {
    const signal = AbortSignal.abort();
    await expect(decodeBankSample({ ...options(), signal })).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });
  it("kills decoding on cancellation and clears temporary files", async () => {
    const child = decoder("hang"),
      controller = new AbortController();
    const decoding = expect(decodeBankSample({ ...options(), signal: controller.signal })).rejects.toThrow();
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
    controller.abort();
    await decoding;
    expect(child.kill).toHaveBeenCalled();
    expect(await readdir(cache)).toEqual([]);
  });
  it("kills a stalled decoder after its time limit", async () => {
    const child = decoder("hang");
    await expect(decodeBankSample({ ...options(), timeoutMs: 10 })).rejects.toThrow("timed out");
    expect(child.kill).toHaveBeenCalled();
  });
  it("re-decodes cleanly when a cached wav is corrupted", async () => {
    decoder("success");
    const cached = await decodeBankSample(options());
    await writeFile(cached, "corrupted-bytes");
    decoder("success");
    const rebuilt = await decodeBankSample(options());
    expect(rebuilt).toBe(cached);
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});
