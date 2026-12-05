import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { inspectBank, MAX_MEDIA_BYTES, MediaFormatError } from "./formats";

export interface DecodeBankSampleOptions {
  /** Absolute executable path from explicit user configuration, never mod content. */
  executable: string;
  sourcePath: string;
  bankIndex: number;
  /** Zero-based sample index. The CLI receives its one-based equivalent. */
  sampleIndex: number;
  /** Extension-owned storage, not a game or mod directory. */
  cacheDir: string;
  signal?: AbortSignal;
  /** Preview hash checked against the exact bytes passed to the decoder. */
  expectedHash?: string;
  timeoutMs?: number;
}
const MAX_WAV_BYTES = 128 * 1024 * 1024;

function validateWav(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (
    bytes.length < 44 ||
    bytes.length > MAX_WAV_BYTES ||
    tag(0) !== "RIFF" ||
    tag(8) !== "WAVE" ||
    view.getUint32(4, true) + 8 !== bytes.length
  )
    throw new MediaFormatError("Decoder did not produce a complete WAV file.");
  let format = false,
    data = false;
  for (let at = 12; at < bytes.length;) {
    if (at + 8 > bytes.length) throw new MediaFormatError("Truncated decoded WAV chunk.");
    const size = view.getUint32(at + 4, true),
      end = at + 8 + size;
    if (end > bytes.length || end + (size & 1) > bytes.length)
      throw new MediaFormatError("Invalid decoded WAV chunk size.");
    if (tag(at) === "fmt ") {
      if (
        size < 16 ||
        view.getUint16(at + 8, true) !== 1 ||
        view.getUint16(at + 22, true) !== 16 ||
        !view.getUint16(at + 10, true) ||
        !view.getUint32(at + 12, true)
      )
        throw new MediaFormatError("Decoder output must be PCM16 WAV.");
      format = true;
    }
    if (tag(at) === "data") data = size > 0;
    at = end + (size & 1);
  }
  if (!format || !data)
    throw new MediaFormatError("Decoder WAV is missing audio data or format information.");
}

async function readBounded(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit)
      throw new MediaFormatError("Media input exceeds the supported size or is not a file.");
    // A concurrently growing source cannot make readFile allocate beyond the limit.
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) throw new MediaFormatError("Media input changed during inspection.");
      offset += read.bytesRead;
    }
    const final = await file.stat();
    if (final.size !== info.size || final.mtimeMs !== info.mtimeMs)
      throw new MediaFormatError("Media input changed during inspection.");
    return bytes;
  } finally {
    await file.close();
  }
}

export async function decodeBankSample(options: DecodeBankSampleOptions): Promise<string> {
  options.signal?.throwIfAborted();
  if (!isAbsolute(options.executable) || /\.(cmd|bat|ps1)$/i.test(options.executable))
    throw new Error("Configure an absolute path to the vgmstream executable.");
  const executable = await realpath(options.executable),
    exeInfo = await stat(executable);
  if (!exeInfo.isFile()) throw new Error("The configured vgmstream executable is not a file.");
  const timeout = options.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 120_000)
    throw new Error("Decoder timeout must be between 1 and 120000 milliseconds.");
  const bytes = await readBounded(options.sourcePath, MAX_MEDIA_BYTES);
  if (
    options.expectedHash !== undefined &&
    createHash("sha256").update(bytes).digest("hex") !== options.expectedHash
  )
    throw new MediaFormatError("The bank changed. Refresh before loading a sample.");
  const info = inspectBank(bytes);
  if (!Number.isInteger(options.bankIndex) || options.bankIndex < 0 || !info.banks[options.bankIndex])
    throw new MediaFormatError("Invalid embedded bank index.");
  const bank = info.banks[options.bankIndex];
  if (!Number.isInteger(options.sampleIndex) || options.sampleIndex < 0 || !bank.samples[options.sampleIndex])
    throw new MediaFormatError("Invalid bank sample index.");
  const sample = bank.samples[options.sampleIndex];
  if (sample.sampleCount * sample.channels * 2 + 4096 > MAX_WAV_BYTES)
    throw new MediaFormatError("Decoded sample exceeds the 128 MiB playback limit.");
  const fsb = bytes.subarray(bank.offset, bank.offset + bank.byteLength);
  const key = createHash("sha256")
    .update(fsb)
    .update(JSON.stringify([executable, exeInfo.size, exeInfo.mtimeMs, options.sampleIndex]))
    .digest("hex");
  await mkdir(options.cacheDir, { recursive: true });
  const output = join(options.cacheDir, `${key}.wav`);
  try {
    validateWav(await readBounded(output, MAX_WAV_BYTES));
    options.signal?.throwIfAborted();
    return output;
  } catch (error) {
    if (error instanceof MediaFormatError) {
      await rm(output, { force: true });
    } else if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
  options.signal?.throwIfAborted();
  const temporary = await mkdtemp(join(options.cacheDir, "decode-"));
  try {
    const input = join(temporary, "sample.fsb"),
      wav = join(temporary, "sample.wav");
    await writeFile(input, fsb, { flag: "wx" });
    options.signal?.throwIfAborted();
    // -p emits PCM16 WAV; -i prevents the default repeated playback of loops.
    // Arguments are fixed CLI options and extension-owned paths, with no shell.
    const child = spawn(executable, ["-p", "-i", "-s", String(options.sampleIndex + 1), input], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      cwd: temporary,
    });
    let stderr = "",
      count = 0,
      failure: Error | undefined;
    const stop = (error: Error) => {
      failure ??= error;
      child.kill();
    };
    const onAbort = () => stop(new Error("Audio decode cancelled."));
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    const timer = setTimeout(() => stop(new Error("Audio decoder timed out.")), timeout);
    child.stderr.on("data", (data: Buffer) => {
      if (stderr.length < 8192) stderr += data.toString("utf8").slice(0, 8192 - stderr.length);
    });
    const closed = new Promise<void>((resolve, reject) => {
      child.once("error", (error) => {
        failure ??= error;
      });
      child.once("close", (code) => {
        if (failure) reject(failure);
        else if (code !== 0)
          reject(new Error(`Audio decoder failed (${code}): ${stderr.trim() || "no diagnostic output"}`));
        else resolve();
      });
    });
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        count += chunk.length;
        if (count > MAX_WAV_BYTES) {
          const error = new Error("Decoder output exceeds the 128 MiB limit.");
          stop(error);
          callback(error);
        } else callback(null, chunk);
      },
    });
    try {
      // Settle both paths before cleanup, including spawn failure and cancellation.
      const results = await Promise.allSettled([
        closed,
        pipeline(child.stdout, bounded, createWriteStream(wav, { flags: "wx" })).catch((error: Error) => {
          stop(error);
          throw error;
        }),
      ]);
      for (const result of results) if (result.status === "rejected") throw result.reason;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
    options.signal?.throwIfAborted();
    validateWav(await readBounded(wav, MAX_WAV_BYTES));
    try {
      await rename(wav, output);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST" || code === "EPERM" || code === "EBUSY") {
        // Another concurrent decode or audio reader already holds a valid cached copy.
        validateWav(await readBounded(output, MAX_WAV_BYTES));
        return output;
      }
      throw error;
    }
    return output;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
